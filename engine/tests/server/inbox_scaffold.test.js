import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #108: the inbox page (<entity>/inbox.html) and the scanner facts the notification needs.
// Spec: docs/ja/notify.md 「受信一覧」, attributes.md (data-t-notify, data-t-autoreply), auth.md (page protection), studio.md.
//
// Seams assumed (internal design, brief108.md):
//   scanner.scanWriteForms(...) form records also carry: notify (bool), autoreply (bool; only with notify), emailFields (names of
//     type="email" controls in document order) and order (field names in document order)
//   scanner.inboxFile(schema, { labels }) -> the HTML of <entity>/inbox.html, in the display language of Studio (#128)
//   POST /_sys/studio/scaffold/inbox?project&entity (Studio server): writes <entity>/inbox.html, never overwrites
//   studio/data/entity.html has a "Create inbox page" POST form next to the scaffold button

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const auth = require('../../server/auth.cjs');
const i18n = require('../../server/studio-i18n/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const DOCS_ATTRIBUTES = fs.readFileSync(path.resolve(__dirname, '../../../docs/en/attributes.md'), 'utf8');
const DOCUMENTED = new Set(DOCS_ATTRIBUTES.match(/data-t-[a-z-]+/g));

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => { for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); } } };
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-inbox-'));
after(() => rmDir(tmpRoot));
const write = (dir, rel, content) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };

const CONTACT_FORM = `<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-autoreply data-t-redirect="/thanks.html">
  <label for="f-name">お名前</label><input id="f-name" name="name" required>
  <label for="f-email">メールアドレス</label><input id="f-email" type="email" name="email" required>
  <label for="f-body">お問い合わせ内容</label><textarea id="f-body" name="body"></textarea>
  <label for="f-pw">パスワード</label><input id="f-pw" type="password" name="pw">
  <label for="f-up">添付</label><input id="f-up" type="file" name="upload">
  <button>送信</button></form>`;
const CONTACT_PAGE = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>連絡</title></head><body>${CONTACT_FORM}</body></html>`;

// ---------------------------------------------------------------------------------------------
// The scanner facts
// ---------------------------------------------------------------------------------------------

test('#108 scanWriteForms: notify, autoreply, emailFields and order of each form', () => {
    const html = `<html lang="ja"><body>
<form id="a" method="POST" action="/_sys/data/contacts.json" data-t-notify data-t-autoreply>
  <input name="name"><input type="email" name="email"><fieldset><input type="radio" name="kind" value="a"><input type="radio" name="kind" value="b"></fieldset>
  <textarea name="body"></textarea><input type="EMAIL" name="backup"><input type="password" name="pw"><input type="file" name="doc"><select name="pick"><option value="x">x</option></select>
</form>
<form id="b" method="POST" action="/_sys/data/contacts.json" data-t-notify><input name="name"></form>
<form id="c" method="POST" action="/_sys/data/contacts.json" data-t-autoreply><input type="email" name="email"></form>
<form id="d" method="POST" action="/_sys/data/contacts.json"><input type="email" name="email"></form>
<form id="e" method="POST" action="/_sys/data/contacts.json" data-t-notify=""><input type="text" name="mail"></form>
</body></html>`;
    const forms = scanner.scanWriteForms(html, null, null, null, { page: '/c.html' });
    assert.strictEqual(forms.length, 5);
    const [a, b, c, d, e] = forms;
    assert.strictEqual(a.notify, true);
    assert.strictEqual(a.autoreply, true);
    assert.deepStrictEqual(a.emailFields, ['email', 'backup']);
    assert.deepStrictEqual(a.order, ['name', 'email', 'kind', 'body', 'backup', 'pw', 'doc', 'pick']);
    assert.deepStrictEqual(a.secret.sort(), ['doc', 'pw']);
    assert.strictEqual(b.notify, true);
    assert.strictEqual(b.autoreply, false);
    assert.deepStrictEqual(b.emailFields, []);
    assert.deepStrictEqual(b.order, ['name']);
    assert.strictEqual(c.notify, false, 'data-t-autoreply alone is not a notify form');
    assert.strictEqual(c.autoreply, false, 'data-t-autoreply counts only together with data-t-notify');
    assert.deepStrictEqual(c.emailFields, ['email']);
    assert.strictEqual(d.notify, false);
    assert.strictEqual(d.autoreply, false);
    assert.strictEqual(e.notify, true, 'an empty attribute value is on');
    assert.deepStrictEqual(e.emailFields, [], 'type="text" is not an email field');
    // what #120 recorded stays
    assert.strictEqual(a.lang, 'ja');
    assert.strictEqual(a.page, '/c.html');
});

test('#108 scanWriteForms: the notify facts of a form in an included part', () => {
    const forms = scanner.scanWriteForms('<html lang="en"><body><div data-t-include="_parts/f.html"></div></body></html>',
        (p) => (p === '_parts/f.html' ? '<form method="POST" action="/_sys/data/leads.json" data-t-notify data-t-autoreply><input type="email" name="mail"></form>' : null),
        () => true, null, { page: '/p.html' });
    assert.strictEqual(forms.length, 1);
    assert.strictEqual(forms[0].notify, true);
    assert.strictEqual(forms[0].autoreply, true);
    assert.deepStrictEqual(forms[0].emailFields, ['mail']);
});

// ---------------------------------------------------------------------------------------------
// inboxFile
// ---------------------------------------------------------------------------------------------

const schemaOf = (entity = 'contacts') => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'scan-'));
    write(dir, 'contact.html', CONTACT_PAGE);
    const schema = scanner.scan(dir).find(s => s.entity === entity);
    assert.ok(schema, 'the entity is found');
    const form = scanner.scanWriteForms(CONTACT_PAGE, null, null, null, { page: '/contact.html' })[0];
    return { schema, labels: form.labels };
};
const inJapanese = (fn) => { i18n.choose('ja'); try { return fn(); } finally { i18n.choose('auto'); } };
const parse = (html) => new JSDOM(html).window.document;
const textOf = (el) => el.textContent.replace(/\s+/g, ' ').trim();

test('#108 inboxFile (ja): admin protection, title, error notice, source with paging, labels, delete form', () => {
    const { schema, labels } = schemaOf();
    const html = inJapanese(() => scanner.inboxFile(schema, { labels }));
    assert.strictEqual(typeof html, 'string');
    const doc = parse(html);

    assert.strictEqual(doc.documentElement.getAttribute('lang'), 'ja');
    const meta = doc.querySelector('meta[name="bracify-access"]');
    assert.ok(meta, 'a bracify-access meta');
    assert.strictEqual(meta.getAttribute('content'), 'admin');
    assert.ok(/受信一覧: contacts/.test(textOf(doc.querySelector('h1') || doc.querySelector('title'))), 'the title names the inbox and the entity');
    assert.ok(/受信一覧: contacts/.test(textOf(doc.querySelector('title'))) || /受信一覧: contacts/.test(textOf(doc.querySelector('h1'))));
    assert.ok(html.includes('{_sys.query.error}'), 'the error notice');

    const sources = Array.from(doc.querySelectorAll('[data-t-source]'));
    const src = sources.find(e => /\/_sys\/data\/contacts\.json/.test(e.getAttribute('href') || ''));
    assert.ok(src, 'a data source on the entity');
    assert.strictEqual(src.getAttribute('href'), '/_sys/data/contacts.json?_sort=received_at&_order=desc&_limit=50&_offset={_sys.query._offset}');

    const name = src.getAttribute('data-t-source');
    assert.ok(html.includes(`data-t-list="${name}"`), 'the records are listed');
    assert.ok(html.includes(`{${name}.received_at}`), 'the time it was received');
    for (const f of ['name', 'email', 'body']) assert.ok(html.includes(`{${name}.${f}}`), `field ${f}`);
    for (const label of ['お名前', 'メールアドレス', 'お問い合わせ内容']) assert.ok(html.includes(label), `label ${label}`);
    assert.ok(Array.from(doc.querySelectorAll('dl')).length >= 1, 'a <dl> per record');
    assert.ok(Array.from(doc.querySelectorAll('dt')).some(e => textOf(e) === 'お名前'));

    // password and file fields are never shown
    // a password field is never shown; a file field is (#107: a link with the file name, see uploads_settings_scaffold.test.js)
    assert.ok(!html.includes(`${name}.pw}`), 'pw is left out');
    assert.ok(!html.includes('パスワード'), 'the password label is left out');
    assert.ok(html.includes(`${name}.upload.url}`) && html.includes(`${name}.upload.name}`), 'a file field is shown as a link with its name');
    assert.ok(!html.includes(`{${name}.upload}`), 'never as the raw object');

    const del = Array.from(doc.querySelectorAll('form')).find(f => /_method=DELETE/.test(f.getAttribute('action') || ''));
    assert.ok(del, 'a delete form');
    assert.strictEqual(del.getAttribute('method').toLowerCase(), 'post');
    assert.ok((del.getAttribute('action') || '').startsWith('/_sys/data/contacts.json?'), del.getAttribute('action'));
    const idIn = del.querySelector('input[type="hidden"][name="id"]');
    assert.ok(idIn ? /\{[^}]*\.id\}/.test(idIn.getAttribute('value') || '') : /id=\{[^}]*\.id\}/.test(del.getAttribute('action')), 'the id of the record travels with the form');

    const pageLinks = Array.from(doc.querySelectorAll('a[href]')).filter(a => /_offset=/.test(a.getAttribute('href')));
    assert.ok(pageLinks.length >= 2, `previous and next links: ${pageLinks.map(a => a.getAttribute('href'))}`);
    assert.ok(pageLinks.some(a => /_sys\.query\._offset *\+ *50/.test(a.getAttribute('href'))), 'next');
    assert.ok(pageLinks.some(a => !/_sys\.query\._offset *\+ *50/.test(a.getAttribute('href'))), 'and a different link for the previous page');
});

test('#108 inboxFile (en): English title, default language en, nothing but documented attributes', () => {
    const { schema, labels } = schemaOf();
    const html = scanner.inboxFile(schema, { labels: { name: 'Name', email: 'Email', body: 'Message' } });
    const doc = parse(html);
    assert.strictEqual(doc.documentElement.getAttribute('lang'), 'en');
    assert.ok(/Inbox: contacts/.test(textOf(doc.querySelector('title')) + textOf(doc.querySelector('h1') || doc.body)));
    for (const label of ['Name', 'Email', 'Message']) assert.ok(Array.from(doc.querySelectorAll('dt')).some(e => textOf(e) === label), label);
    assert.ok(!html.includes('お名前'));

    const noLang = parse(scanner.inboxFile(schema, { labels }));
    assert.strictEqual(noLang.documentElement.getAttribute('lang'), 'en', 'default en');
    const noOpts = scanner.inboxFile(schema);
    assert.strictEqual(parse(noOpts).documentElement.getAttribute('lang'), 'en');
    assert.ok(parse(noOpts).querySelector('meta[name="bracify-access"][content="admin"]'));

    // without a label the field name is shown
    const bare = parse(scanner.inboxFile(schema, { labels: {} }));
    assert.ok(Array.from(bare.querySelectorAll('dt')).some(e => textOf(e) === 'name'));

    for (const h of [html, noOpts]) {
        for (const attr of new Set(h.match(/data-t-[a-z-]+/g) || [])) assert.ok(DOCUMENTED.has(attr), `${attr} is not documented in attributes.md`);
    }
});

test('#108 inboxFile: labels cannot inject markup or placeholders', () => {
    const { schema } = schemaOf();
    const html = scanner.inboxFile(schema, { labels: { name: '<script>alert(1)</script>', email: '価格 {yen}', body: '"><img src=x onerror=alert(1)>' } });
    assert.ok(!/<script>alert/i.test(html), 'a label is escaped');
    assert.ok(!/<img src=x/i.test(html));
    assert.ok(!html.includes('{yen}'), 'a label holding a placeholder is not printed as one');
    assert.ok(html.includes('{contacts.email}') || html.includes('.email}'), 'the value placeholder stays');
});

// ---------------------------------------------------------------------------------------------
// The Studio route and button
// ---------------------------------------------------------------------------------------------

test('#108 Studio: scaffold/inbox writes <entity>/inbox.html once; the entity page has the button', async (t) => {
    const studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    const userDir = path.join(tmpRoot, 'user-proj');
    write(userDir, 'index.html', '<html><body>hi</body></html>');
    write(userDir, 'contact.html', CONTACT_PAGE);
    write(userDir, 'other.html', '<html lang="en"><body><form method="POST" action="/_sys/data/things.json"><input name="a"></form></body></html>');
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    const base = `http://localhost:${server.port}`;
    const post = (url, fields = {}, headers = {}) => fetch(base + url, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString()
    });
    const loc = (r) => r.headers.get('location') || '';
    const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
    const INBOX = '/_sys/studio/scaffold/inbox?project=u&entity=contacts';
    const BACK = '/data/entity.html?project=u&entity=contacts';
    try {
        await registerProject(server, { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });

        await t.test('creates contacts/inbox.html from the notify form (its labels, in the display language), no other file', async () => {
            const before = fs.readdirSync(userDir).sort();
            // The page of the form is Japanese: the inbox follows the display language of Studio, not that page (#128)
            const r = await post(INBOX, { 'data-t-redirect': BACK });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(errOf(r), null, errOf(r));
            assert.ok(loc(r).startsWith(BACK), loc(r));
            const f = path.join(userDir, 'contacts', 'inbox.html');
            assert.ok(fs.existsSync(f), 'contacts/inbox.html');
            const html = fs.readFileSync(f, 'utf8');
            const doc = parse(html);
            assert.strictEqual(doc.documentElement.getAttribute('lang'), 'en');
            assert.ok(html.includes('Inbox: contacts'));
            assert.strictEqual(doc.querySelector('meta[name="bracify-access"]').getAttribute('content'), 'admin');
            assert.ok(html.includes('お名前') && html.includes('メールアドレス'));
            assert.ok(!html.includes('パスワード'), 'the password field is left out');
            assert.ok(html.includes('.upload.url}'), 'a file field is shown as a link (#107)');
            assert.ok(html.includes('_sort=received_at&_order=desc&_limit=50'));
            assert.deepStrictEqual(fs.readdirSync(userDir).filter(n => !before.includes(n)), ['contacts'], 'only the entity folder is new');
            assert.deepStrictEqual(fs.readdirSync(path.join(userDir, 'contacts')), ['inbox.html']);
        });

        await t.test('a second run is an error and the file is untouched', async () => {
            const f = path.join(userDir, 'contacts', 'inbox.html');
            fs.appendFileSync(f, '<!-- my edit -->');
            const r = await post(INBOX, { 'data-t-redirect': BACK });
            assert.strictEqual(r.status, 303);
            assert.match(errOf(r) || '', /already exists/);
            assert.ok(fs.readFileSync(f, 'utf8').endsWith('<!-- my edit -->'));
        });

        await t.test('an entity name that is not valid or not known is refused and writes nothing', async () => {
            for (const entity of ['..%2F..%2Fevil', '../evil', '_secret', 'a%20b', '', 'nothere']) {
                const r = await post(`/_sys/studio/scaffold/inbox?project=u&entity=${entity}`, { 'data-t-redirect': BACK });
                assert.strictEqual(r.status, 303, entity);
                assert.ok(errOf(r), `error for ${entity}`);
            }
            assert.ok(!fs.existsSync(path.join(tmpRoot, 'evil')) && !fs.existsSync(path.join(userDir, 'nothere')));
            const unknownProject = await post('/_sys/studio/scaffold/inbox?project=nope&entity=contacts', { 'data-t-redirect': BACK });
            assert.ok(errOf(unknownProject));
        });

        await t.test('a cross-origin POST is refused with 403', async () => {
            fs.rmSync(path.join(userDir, 'contacts'), { recursive: true, force: true });
            const r = await post(INBOX, { 'data-t-redirect': BACK }, { Origin: 'http://evil.example' });
            assert.strictEqual(r.status, 403);
            assert.ok(!fs.existsSync(path.join(userDir, 'contacts', 'inbox.html')));
            const ok = await post(INBOX, { 'data-t-redirect': BACK }, { Origin: base });
            assert.strictEqual(ok.status, 303);
            assert.ok(fs.existsSync(path.join(userDir, 'contacts', 'inbox.html')), 'the same origin works');
        });

        await t.test('GET is not a route', async () => {
            const r = await fetch(base + INBOX, { redirect: 'manual' });
            assert.ok([403, 404, 405].includes(r.status), String(r.status));
        });

        await t.test('the entity page has a "Create inbox page" POST form next to the scaffold button', async () => {
            const html = await (await fetch(base + BACK)).text();
            const doc = parse(html);
            const form = Array.from(doc.querySelectorAll('form')).find(f => /\/_sys\/studio\/scaffold\/inbox\?project=u&entity=contacts/.test(f.getAttribute('action') || ''));
            assert.ok(form, 'a form posting to scaffold/inbox for this project and entity');
            assert.strictEqual(form.getAttribute('method').toLowerCase(), 'post');
            assert.ok(/Create inbox page/.test(textOf(form) + Array.from(form.querySelectorAll('input')).map(i => i.value).join('')), 'the button text');
            const scaffold = Array.from(doc.querySelectorAll('form')).find(f => /\/_sys\/studio\/scaffold\?project=u&entity=contacts/.test(f.getAttribute('action') || ''));
            assert.ok(scaffold, 'the existing scaffold form stays');
        });

        await t.test('the route is 404 on a server without manageProjects', async () => {
            const plain = new EngineServer(0, () => { }, { sqlite3 });
            await plain.start();
            await plain.setCurrentProjectPath(studioDir);
            try {
                const r = await fetch(`http://localhost:${plain.port}${INBOX}`, { method: 'POST', redirect: 'manual' });
                assert.strictEqual(r.status, 404);
            } finally { await plain.stop(); }
        });
    } finally {
        await server.stop();
    }
});

// ---------------------------------------------------------------------------------------------
// The generated page, served
// ---------------------------------------------------------------------------------------------

const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const TOTAL = 55;
const pad = (n) => String(n).padStart(3, '0');

async function withInbox(opts, fn) {
    const { dev, adminHash = null } = opts;
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'serve-'));
    write(dir, 'contact.html', CONTACT_PAGE);
    write(dir, 'thanks.html', '<html><body>thanks</body></html>');
    write(dir, 'login.html', '<html><body><form method="POST" action="/_sys/auth/login"><input type="password" name="password"></form>LOGIN-PAGE</body></html>');
    const { schema, labels } = schemaOf();
    write(dir, 'contacts/inbox.html', scanner.inboxFile(schema, { lang: 'ja', labels }));
    const seed = Array.from({ length: TOTAL }, (_, i) => ({
        id: 'c' + (i + 1), name: 'Name-' + pad(i + 1), email: `v${i + 1}@visitor.example`, body: 'Body-' + pad(i + 1),
        received_at: new Date(Date.UTC(2026, 0, 1, 0, i + 1)).toISOString(), ...(i === TOTAL - 1 ? { pw: 'PW-STORED-MARKER', upload: 'UPLOAD-STORED-MARKER' } : {})
    }));
    // the records are not stored in time order, so the order of the page is the sort, not the insertion order
    seed.reverse();
    write(dir, '_sys/data/contacts.json', JSON.stringify(seed));
    write(dir, '_sys/settings.json', JSON.stringify({ version: 1, publicPerMinute: 100000, publicPerDay: 100000, ...(adminHash ? { adminPasswordHash: adminHash } : {}) }));
    const server = new EngineServer(0, () => { }, { sqlite3, dev, publicMinMs: 0 });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const raw = (p, o = {}) => fetch(base + p, { redirect: 'manual', ...o, headers: { Connection: 'close', ...(o.headers || {}) } });
    try { await fn({ base, dir, raw }); } finally { await server.stop(); await rmDir(dir); }
}

const names = (html) => (html.match(/Name-\d{3}/g) || []);
const unique = (arr) => Array.from(new Set(arr));
const pageLinks = (html) => Array.from(parse(html).querySelectorAll('a[href]')).map(a => a.getAttribute('href')).filter(h => /_offset=/.test(h));

test('#108 the inbox page (dev): newest first, 50 per page, labels, paging links, no password or file values', async (t) => {
    await withInbox({ dev: true }, async ({ raw }) => {
        const r = await raw('/contacts/inbox.html');
        assert.strictEqual(r.status, 200);
        const html = await r.text();
        await t.test('the first page: Name-055 down to Name-006, in that order', () => {
            const found = unique(names(html));
            assert.strictEqual(found.length, 50);
            assert.strictEqual(found[0], 'Name-055');
            assert.strictEqual(found[49], 'Name-006');
            assert.deepStrictEqual(found, Array.from({ length: 50 }, (_, i) => 'Name-' + pad(55 - i)), 'strictly descending by received_at');
            assert.ok(!html.includes('Name-005'));
        });
        await t.test('every field with its label, and the time it was received', () => {
            assert.ok(html.includes('Body-055') && html.includes('v55@visitor.example'));
            assert.ok(html.includes('お名前') && html.includes('お問い合わせ内容'));
            assert.ok(html.includes('2026-01-01T00:55:00.000Z'), 'received_at');
            assert.ok(!html.includes('{contacts.') && !html.includes('{_sys.'), 'no placeholder is left');
        });
        await t.test('a password or a file value of a record is never shown', () => {
            assert.ok(!html.includes('PW-STORED-MARKER') && !html.includes('UPLOAD-STORED-MARKER'));
        });
        await t.test('paging: only "next" on the first page, only "previous" on the last', async () => {
            const first = pageLinks(html);
            assert.strictEqual(first.length, 1, first.join(', '));
            assert.match(first[0], /_offset=50(?:&|$)/);
            const second = await (await raw('/contacts/inbox.html?_offset=50')).text();
            assert.deepStrictEqual(unique(names(second)), ['Name-005', 'Name-004', 'Name-003', 'Name-002', 'Name-001']);
            const links = pageLinks(second);
            assert.strictEqual(links.length, 1, links.join(', '));
            assert.match(links[0], /_offset=0(?:&|$)/);
        });
        await t.test('the error notice shows ?error=', async () => {
            const withError = await (await raw('/contacts/inbox.html?error=' + encodeURIComponent('Could not delete'))).text();
            assert.ok(withError.includes('Could not delete'));
            assert.ok(!html.includes('Could not delete'));
        });
    });
});

// Submits the delete form of the first record of the page like a browser would
async function submitFirstDelete(base, html, cookie) {
    const doc = parse(html);
    const form = Array.from(doc.querySelectorAll('form')).find(f => /_method=DELETE/.test(f.getAttribute('action') || ''));
    assert.ok(form, 'a delete form on the page');
    const fields = {};
    for (const i of form.querySelectorAll('input[name]')) fields[i.getAttribute('name')] = i.getAttribute('value') || '';
    const r = await fetch(new URL(form.getAttribute('action'), base + '/contacts/inbox.html').href, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Referer: base + '/contacts/inbox.html', Connection: 'close', ...(cookie ? { Cookie: cookie } : {}) },
        body: new URLSearchParams(fields).toString()
    });
    return r;
}

test('#108 the delete button of the inbox removes that record only', async () => {
    await withInbox({ dev: true }, async ({ base, raw }) => {
        const html = await (await raw('/contacts/inbox.html')).text();
        const r = await submitFirstDelete(base, html);
        assert.ok(r.status >= 300 && r.status < 400, `status ${r.status}`);
        assert.ok(!/[?&]error=/.test(r.headers.get('location') || ''), r.headers.get('location'));
        const remaining = await db.find('contacts', {});
        assert.strictEqual(remaining.length, TOTAL - 1, 'exactly one record is gone');
        assert.strictEqual((await db.find('contacts', { id: 'c55' })).length, 0, 'the first one on the page (the newest)');
        const after = await (await raw('/contacts/inbox.html')).text();
        assert.ok(!after.includes('Name-055') && after.includes('Name-054'));
    });
});

test('#108 the inbox page in production needs the admin login (page protection and the data it reads)', async (t) => {
    await withInbox({ dev: false, adminHash: HASH }, async ({ base, raw }) => {
        await t.test('anonymous visitors are sent to the login and see no record', async () => {
            const r = await raw('/contacts/inbox.html');
            assert.strictEqual(r.status, 303);
            assert.ok(!(await r.text()).includes('Name-055'));
            const data = await raw('/_sys/data/contacts.json');
            assert.strictEqual(data.status, 403, 'the data API is not readable from outside');
        });
        await t.test('the signed-in admin sees the newest first, and can delete', async () => {
            const login = await raw('/_sys/auth/login', {
                method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
                body: new URLSearchParams({ password: PASSWORD }).toString()
            });
            const cookie = ((login.headers.getSetCookie ? login.headers.getSetCookie() : []).find(c => c.startsWith('bracify_session=')) || '').split(';')[0];
            assert.ok(cookie, 'logged in');
            const r = await raw('/contacts/inbox.html', { headers: { Cookie: cookie } });
            assert.strictEqual(r.status, 200);
            const html = await r.text();
            assert.strictEqual(unique(names(html))[0], 'Name-055');
            assert.strictEqual(unique(names(html)).length, 50);
            const del = await submitFirstDelete(base, html, cookie);
            assert.ok(del.status >= 300 && del.status < 400, `status ${del.status}`);
            assert.ok(!/[?&]error=/.test(del.headers.get('location') || ''), del.headers.get('location'));
            assert.strictEqual((await db.find('contacts', { id: 'c55' })).length, 0, 'deleted');
            assert.strictEqual((await db.find('contacts', {})).length, TOTAL - 1);
        });
        await t.test('without the login the delete form is refused and nothing is deleted', async () => {
            const before = (await db.find('contacts', {})).length;
            const r = await raw('/_sys/data/contacts.json?id=c1&_method=DELETE', {
                method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: 'id=c1'
            });
            assert.ok(r.status === 401 || r.status === 303, String(r.status));
            assert.strictEqual((await db.find('contacts', {})).length, before);
        });
    });
});

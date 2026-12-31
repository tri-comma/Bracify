/**
 * The official templates of Studio (Issue #111, docs/ja/studio.md "テンプレート"): the sites that "New project" makes from
 * templates/<id>, served in development and production, rendered on file://, and exported as static sites.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { JSDOM } = require('jsdom');
const h = require('./helpers.cjs');
const { bootLocal } = require('./local-helpers.cjs');
const auth = require('../../engine/server/auth.cjs');
const i18n = require('../../engine/server/studio-i18n/index.cjs');
const StudioTemplates = require('../../engine/server/studio-templates.cjs');

const TEMPLATES = path.join(h.REPO_ROOT, 'templates');
const LANGUAGES = ['ja', 'en'];
const PAGES = {
    company: ['index.html', 'menu.html', 'contact.html', 'thanks.html', 'login.html', 'admin.html', '404.html'],
    news: ['index.html', 'news.html', 'login.html', 'admin.html', 'edit.html', '404.html'],
    register: ['index.html', 'edit.html', 'login.html', '404.html']
};
const IDS = Object.keys(PAGES);
const ADMIN_PAGES = { company: ['admin.html'], news: ['admin.html', 'edit.html'], register: ['index.html', 'edit.html'] };
const PASSWORD = 'a password for the test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let root;
let made = 0;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-templates-')); });
after(async () => { i18n.choose('auto'); await h.removeDir(root); });

const readText = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const walk = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(dir, `${rel}${e.name}/`) : [rel + e.name]));
const parse = (html) => new JSDOM(html).window.document;
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const words = (el) => Array.from(el.querySelectorAll('h1, h2, h3, td, p'), text);

/** A new project from a template, as Studio makes it. data: { entity: records } to start with instead of the samples */
function makeSite(id, language = 'en', { data = {}, password } = {}) {
    i18n.choose(language);
    const dir = path.join(root, `${id}-${language}-${++made}`);
    const files = new StudioTemplates(TEMPLATES, () => { }).files(id);
    for (const { rel, content } of [...files, { rel: 'bracify.js', content: fs.readFileSync(h.ENGINE_LIB) }]) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
    }
    for (const [entity, records] of Object.entries(data)) fs.writeFileSync(path.join(dir, '_sys', 'data', `${entity}.json`), JSON.stringify(records));
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, timeZone: 'Asia/Tokyo', ...(password ? { adminPasswordHash: auth.hashPassword(password) } : {}) }));
    return dir;
}

/** Runs fn with a server of dir: get / doc / send / submit. mode: ['--dev'] or [] (production) */
async function withServer(dir, mode, fn) {
    const server = await h.startServer(dir, mode);
    let cookie = '';
    const call = async (p, options = {}) => {
        const res = await fetch(new URL(p, server.base + '/'), { redirect: 'manual', ...options, headers: { ...(cookie ? { cookie } : {}), ...options.headers } });
        for (const c of res.headers.getSetCookie()) if (/^bracify_session=/.test(c)) cookie = c.split(';')[0];
        const location = res.headers.get('location');
        return { status: res.status, to: location === null ? null : decodeURIComponent(location), html: await res.text() };
    };
    const s = {
        server, call,
        forget: () => { cookie = ''; },
        html: async (p) => (await call(p)).html,
        doc: async (p) => {
            const r = await call(p);
            assert.strictEqual(r.status, 200, `${p}: ${r.status} ${r.to}`);
            return parse(r.html);
        },
        send: (p, fields, method = 'POST') => call(p, { method, headers: { 'content-type': 'application/x-www-form-urlencoded', referer: `${server.base}/x.html` }, body: new URLSearchParams(fields).toString() }),
        json: (p, body, method = 'POST') => call(p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        /** Sends the form of a page as a browser does. files: { field: [content, type, name] } */
        submit: async (page, selector, values = {}, files = {}) => {
            const doc = await s.doc(page);
            const form = doc.querySelector(selector);
            assert.ok(form, `${page} has no ${selector}`);
            for (const [name, value] of Object.entries(values)) {
                const field = form.querySelector(`[name="${name}"]`);
                assert.ok(field, `${page}: no field ${name}`);
                field.value = value;
                assert.strictEqual(field.value, value, `${page}: ${name} cannot be ${value}`);
            }
            const entries = Array.from(new doc.defaultView.FormData(form).entries()).filter(([, v]) => typeof v === 'string');
            if (form.enctype !== 'multipart/form-data') return s.send(form.getAttribute('action'), entries);
            const body = new FormData();
            for (const [name, value] of entries) body.append(name, value);
            for (const [name, [content, type, file]] of Object.entries(files)) body.append(name, new Blob([content], { type }), file);
            return call(form.getAttribute('action'), { method: 'POST', headers: { referer: `${server.base}/${page}` }, body });
        },
        login: async () => {
            const r = await s.submit('login.html', 'form[action="/_sys/auth/login"]', { password: PASSWORD });
            assert.ok(cookie, r.to);
            return r;
        }
    };
    try { return await fn(s); } finally { await server.stop(); }
}

const refused = (r, what = '') => assert.ok(r.status >= 400 || (r.status === 303 && /error=/.test(r.to)), `${what}: ${r.status} ${r.to}`);

/** Sends the contact form, waiting as long as the spam protection asks for */
async function sendContact(s, fields) {
    const token = await h.fetchAgedToken(`${s.server.base}/contact.html`);
    return s.send('/_sys/data/contacts.json', { ...fields, 'data-t-ts': token, 'data-t-redirect': 'thanks.html' });
}
const VISITOR = { name: 'PRIVATE-VISITOR', email: 'visitor@example.com', message: 'PRIVATE-MESSAGE\n{site.name} <b>' };

describe('templates: the files', () => {
    test('the three templates, with the pages the documentation names', () => {
        assert.deepStrictEqual(fs.readdirSync(TEMPLATES).sort(), IDS);
        for (const id of IDS) {
            assert.deepStrictEqual(fs.readdirSync(path.join(TEMPLATES, id)).sort(), ['en.json', 'ja.json', 'site', 'template.json']);
            const files = walk(path.join(TEMPLATES, id, 'site'));
            assert.deepStrictEqual(files.filter(f => f.endsWith('.html')).sort(), [...PAGES[id], '_parts/layout.html'].sort());
            for (const f of files) assert.ok(!/(^|\/)(\.|tests?\/|bracify\.js|settings\.json|secrets\.json|contacts\.json)|\.db$|\.key$/i.test(f), `${id}: ${f}`);
        }
    });

    test('the texts: the same keys in both languages, all of them used, none that would become an expression', () => {
        for (const id of IDS) {
            const site = path.join(TEMPLATES, id, 'site');
            const [ja, en] = LANGUAGES.map(l => JSON.parse(readText(TEMPLATES, id, `${l}.json`)));
            assert.deepStrictEqual(Object.keys(ja), Object.keys(en), id);
            const source = walk(site).filter(f => /\.(html|json)$/.test(f)).map(f => readText(site, f)).join('\n');
            assert.deepStrictEqual([...new Set(Array.from(source.matchAll(/\{t\.([\w.-]+)\}/g), m => m[1]))].sort(), Object.keys(ja).sort(), id);
            for (const [l, texts] of [['ja', ja], ['en', en]]) for (const [key, value] of Object.entries(texts)) {
                assert.ok(typeof value === 'string' && value.trim() && !/[{}]/.test(value), `${id} ${l} ${key}`);
                if (l === 'en') assert.ok(!/[ぁ-んァ-ヶ一-龥]/.test(value), `${id} ${key}: ${value}`);
            }
            assert.deepStrictEqual([ja.lang, en.lang], ['ja', 'en']);
            const { title, description, ...rest } = JSON.parse(readText(TEMPLATES, id, 'template.json'));
            assert.deepStrictEqual([Object.keys(title), Object.keys(description), rest], [['ja', 'en'], ['ja', 'en'], {}], id);
        }
    });

    test('nothing from other sites, no scripts of its own, and no real contact details', () => {
        for (const id of IDS) for (const f of walk(path.join(TEMPLATES, id))) {
            const source = readText(TEMPLATES, id, f);
            assert.deepStrictEqual((source.match(/(?:https?:)?\/\/[\w.-]+[^\s"']*/g) || []).filter(u => u !== 'http://www.w3.org/2000/svg'), [], `${id}/${f}`);
            for (const mail of source.match(/[\w.+-]+@[\w.-]+/g) || []) assert.match(mail, /@example\.com$/, `${id}/${f}`);
            for (const phone of source.match(/\d{2,4}-\d{3,4}-\d{4}/g) || []) assert.match(phone, /^[0-]+$/, `${id}/${f}`);
            if (!f.endsWith('.html')) continue;
            assert.ok(!/\son\w+\s*=|javascript:/i.test(source), `${id}/${f}`);
            const scripts = Array.from(parse(source).querySelectorAll('script'), e => e.outerHTML);
            assert.deepStrictEqual(scripts, f.startsWith('site/_') ? [] : ['<script src="bracify.js"></script>'], `${id}/${f}`);
            assert.ok(!/='[^']*\{t\./.test(source), `${id}/${f}: a text in a '...' attribute`);
        }
    });

    test('the pages that show what is not public are for the administrator, and only those', () => {
        for (const id of IDS) for (const page of PAGES[id]) {
            const meta = parse(readText(TEMPLATES, id, 'site', page)).querySelector('meta[name="bracify-access"]');
            assert.strictEqual(meta ? meta.content : null, ADMIN_PAGES[id].includes(page) ? 'admin' : null, `${id}/${page}`);
        }
    });

    test('every link of a page leads to a file, and the style sheets differ only in their colors', () => {
        for (const id of IDS) {
            const site = path.join(TEMPLATES, id, 'site');
            for (const f of walk(site).filter(x => x.endsWith('.html'))) {
                const doc = parse(readText(site, f));
                for (const el of doc.querySelectorAll('a[href], link[rel=stylesheet], img[src], form[method="GET"], [data-t-redirect], [data-t-include]')) {
                    const target = el.getAttribute('data-t-redirect') || el.getAttribute('data-t-include') || el.getAttribute('href') || el.getAttribute('src') || el.getAttribute('action');
                    const file = target.replace(/^\//, '').replace(/[?#].*$/, '');
                    if (file.startsWith('{')) continue; // the photo of a record
                    assert.ok(fs.existsSync(path.join(site, file)), `${id}/${f}: ${target}`);
                }
            }
        }
        const rest = (id) => readText(TEMPLATES, id, 'site', 'style.css').replace(/^:root \{[^}]*\}/, '');
        assert.ok(rest('company').length > 500);
        for (const id of IDS) assert.strictEqual(rest(id), rest('company'), id);
    });

    test('news and register: the form to add and the form to edit have the same fields', () => {
        for (const id of ['news', 'register']) {
            const doc = parse(readText(TEMPLATES, id, 'site', 'edit.html'));
            const [add, edit] = ['form:not([action*="_method"])', 'form[action$="_method=PUT"]'].map(sel => Array.from(doc.querySelector(sel).querySelectorAll('input, select, textarea')).filter(e => e.type !== 'hidden').map(e => {
                const label = doc.querySelector(`label[for="${e.id}"]`);
                return [label && text(label), e.innerHTML, ...Array.from(e.attributes).filter(a => a.name !== 'id').map(a => `${a.name}=${a.value}`)];
            }));
            assert.ok(add.length >= 4 && add.every(([label]) => label));
            assert.deepStrictEqual(add, edit, id);
            const ids = Array.from(doc.querySelectorAll('[id]'), e => e.id);
            assert.strictEqual(new Set(ids).size, ids.length, `${id}: an id is there twice`);
        }
        for (const id of IDS) assert.strictEqual(parse(readText(TEMPLATES, id, 'site', '_parts', 'layout.html')).querySelector('input, select, textarea'), null, id);
    });
});

/** What a visitor sees and can send, without the spam protection that only the server adds */
function snapshot(doc) {
    const { body } = doc;
    for (const el of body.querySelectorAll('input[name="data-t-hp"]')) (el.closest('[aria-hidden="true"]') || el).remove();
    for (const el of body.querySelectorAll('input[name="data-t-ts"], input[name="data-t-fields"], script, #bracify-disconnect-btn')) el.remove();
    return {
        text: text(body),
        fields: Array.from(body.querySelectorAll('input, select, textarea, button'), f => [f.name, f.type, f.value]),
        links: Array.from(body.querySelectorAll('a[href], img'), a => a.getAttribute('href') || a.getAttribute('src')),
        actions: Array.from(body.querySelectorAll('form'), f => f.getAttribute('action'))
    };
}
async function local(dir, page, fn) {
    const [file, query] = page.split('?');
    const b = bootLocal({ root: dir, page: file, query });
    try { await b.ready(); return await fn(b); } finally { b.cleanup(); }
}

const MORE = { company: [], news: ['edit.html?id=1', 'edit.html?id=3', 'edit.html?id=none'], register: ['index.html?q=e&category=', 'index.html?q=none', 'edit.html?id=2', 'edit.html?id=none'] };
for (const id of IDS) for (const language of LANGUAGES) {
    test(`${id} (${language}): every page is the same from the server and on file://, with nothing left unfilled`, async () => {
        const dir = makeSite(id, language);
        await withServer(dir, ['--dev'], async (s) => {
            for (const page of [...PAGES[id], ...MORE[id]]) {
                const r = await s.call(page);
                assert.strictEqual(r.status, page === '404.html' ? 404 : 200, page);
                const server = snapshot(parse(r.html));
                const { title } = parse(r.html);
                assert.ok(!/[{}]/.test(JSON.stringify([title, server.text, server.fields.flat(), server.links])), `${page}: ${server.text}`);
                assert.ok(title && server.text, page);
                assert.deepStrictEqual(await local(dir, page, async (b) => snapshot(b.doc)), server, page);
            }
        });
    });
}

describe('templates: the preview', () => {
    test('company: a message is sent, shown to the administrator and deleted; a wrong address is refused', async () => {
        await withServer(makeSite('company'), ['--dev'], async (s) => {
            assert.match((await sendContact(s, { ...VISITOR, email: 'no address' })).to, /^\/x\.html\?.*error=/);
            assert.ok((await s.html('admin.html')).includes('No messages yet.'));
            assert.strictEqual((await sendContact(s, VISITOR)).to, '/thanks.html');
            const item = (await s.doc('admin.html')).querySelector('.item');
            for (const part of [VISITOR.name, VISITOR.email, 'PRIVATE-MESSAGE', '<b>']) assert.ok(item.textContent.includes(part), part);
            await s.submit('admin.html', '.item form');
            assert.strictEqual((await s.doc('admin.html')).querySelector('.item'), null);
        });
    });

    test('company: the messages are shown 50 at a time', async () => {
        const contacts = Array.from({ length: 101 }, (_, i) => ({ id: String(i), name: `n${i}`, email: 'a@example.com', message: 'm', received_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() }));
        await withServer(makeSite('company', 'en', { data: { contacts } }), ['--dev'], async (s) => {
            const seen = [];
            let page = 'admin.html';
            for (const links of [['Next'], ['Previous', 'Next'], ['Previous']]) {
                const doc = await s.doc(page);
                const found = Array.from(doc.querySelectorAll('.pages a'));
                assert.deepStrictEqual(found.map(text), links, page);
                seen.push(doc.querySelectorAll('.item').length);
                page = found[found.length - 1].getAttribute('href');
            }
            assert.deepStrictEqual(seen, [50, 50, 1]);
        });
    });

    test('news: a post is written, published, changed and deleted; a draft is on no public page', async () => {
        await withServer(makeSite('news'), ['--dev'], async (s) => {
            const shown = async () => (await s.html('index.html')) + (await s.html('news.html'));
            const ADD = 'form[action="/_sys/data/articles.json"]', EDIT = 'form[action$="_method=PUT"]';
            assert.ok(!(await shown()).includes('A sample draft'));
            assert.strictEqual((await s.doc('edit.html')).querySelector(`${ADD} select`).value, 'draft');
            const r = await s.submit('edit.html', ADD, { title: 'NEW-POST', date: '2026-05-01', body: '## Part\n\n- one' });
            assert.strictEqual(r.to, '/admin.html?saved=1');
            assert.ok(!(await shown()).includes('NEW-POST'));
            const list = await s.doc('admin.html?saved=1');
            assert.ok(list.querySelector('.message').textContent.includes('Saved.'));
            const row = list.querySelectorAll('tr')[1];
            assert.match(text(row), /^2026\/05\/01 NEW-POST Draft$/);
            const edit = row.querySelector('a').getAttribute('href');
            await s.submit(edit, EDIT, { status: 'published' });
            const top = await s.doc('index.html');
            assert.strictEqual(text(top.querySelector('.item h3')), 'NEW-POST');
            const link = top.querySelector('.item a');
            assert.strictEqual(link.rel, 'external', 'moves to the post: the page is loaded, not swapped');
            const post = (await s.doc('news.html')).getElementById(link.getAttribute('href').split('#')[1]);
            assert.deepStrictEqual([!!post.querySelector('li'), post.querySelector('.text').textContent.includes('##')], [true, false]);
            refused(await s.submit(edit, EDIT, { title: '' }));
            assert.strictEqual((await s.submit(edit, 'form[action$="_method=DELETE"]')).to, '/admin.html?deleted=1');
            assert.ok(!(await shown()).includes('NEW-POST'));
        });
    });

    test('register: an item with a photo is added, found, changed and deleted', async () => {
        await withServer(makeSite('register'), ['--dev'], async (s) => {
            const ADD = 'form[action="/_sys/data/items.json"]', EDIT = 'form[action$="_method=PUT"]';
            const values = { name: 'NEW-ITEM', category: 'Books & more', place: 'Shelf #1', count: '1234', note: 'blue' };
            refused(await s.submit('edit.html', ADD, { ...values, count: '-1' }));
            refused(await s.submit('edit.html', ADD, values, { photo: ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml', 'a.svg'] }));
            assert.strictEqual((await s.submit('edit.html', ADD, values, { photo: [PNG, 'image/png', 'a.png'] })).to, '/index.html?saved=1');
            const found = await s.doc('index.html?q=blue&category=' + encodeURIComponent(values.category));
            const rows = Array.from(found.querySelectorAll('table tr')).slice(1);
            assert.deepStrictEqual(rows.map(text), ['NEW-ITEM Books & more Shelf #1 1,234']);
            const photo = await fetch(new URL(rows[0].querySelector('img').getAttribute('src'), s.server.base));
            assert.deepStrictEqual(Buffer.from(await photo.arrayBuffer()), PNG);
            const edit = rows[0].querySelector('a').getAttribute('href');
            const form = (await s.doc(edit)).querySelector(EDIT);
            assert.deepStrictEqual(Object.keys(values).map(k => form.querySelector(`[name=${k}]`).value), Object.values(values));
            await s.submit(edit, EDIT, { count: '5' });
            const after = (await s.doc('index.html?q=NEW-ITEM')).querySelectorAll('table tr')[1];
            assert.ok(text(after).endsWith(' 5') && after.querySelector('img'), 'the photo stays');
            assert.strictEqual((await s.submit(edit, 'form[action$="_method=DELETE"]')).to, '/index.html?deleted=1');
            assert.ok((await s.html('index.html?q=NEW-ITEM')).includes('Nothing matches.'));
        });
    });

    test('register: the pages of a long list keep the search, with and without JavaScript', async () => {
        const q = 'a&b #+"', category = 'A & B #1';
        const items = Array.from({ length: 45 }, (_, i) => ({ id: String(i), name: `${q} ${String(i).padStart(2, '0')}`, category, place: '', count: i, note: '' }));
        const dir = makeSite('register', 'en', { data: { items: [...items, { id: 'x', name: 'other', category, count: 1 }], categories: [{ id: '1', order: 1, name: category }] } });
        const query = (offset) => new URLSearchParams({ q, category, ...(offset === undefined ? {} : { _offset: offset }) }).toString();
        const names = (doc) => Array.from(doc.querySelectorAll('table a'), a => Number(text(a).slice(-2)));
        const sorted = (search) => Array.from(new URLSearchParams(search)).sort().map(([k, v]) => `${k}=${v}`);
        await withServer(dir, ['--dev'], async (s) => {
            for (const [offset, buttons, first, count] of [[undefined, ['Next'], 0, 20], [20, ['Previous', 'Next'], 20, 20], [40, ['Previous'], 40, 5]]) {
                const page = `index.html?${query(offset)}`;
                const doc = await s.doc(page);
                assert.deepStrictEqual([names(doc)[0], names(doc).length], [first, count], page);
                assert.deepStrictEqual(Array.from(doc.querySelectorAll('.pages button'), text), buttons, page);
                for (const form of doc.querySelectorAll('.pages form')) {
                    const button = form.querySelector('button');
                    const to = (offset || 0) + (text(button) === 'Next' ? 20 : -20);
                    // A browser takes the "?..." of the action away and adds the fields and the button that was pressed
                    const plain = new URLSearchParams([...new doc.defaultView.FormData(form).entries(), [button.name, button.value]]);
                    assert.deepStrictEqual(sorted(plain), sorted(query(to)), 'without JavaScript');
                    await local(dir, page, async (b) => {
                        assert.deepStrictEqual(names(b.doc), names(doc));
                        await b.submit(Array.from(b.doc.querySelectorAll('.pages form')).find(f => text(f) === text(form)));
                        assert.deepStrictEqual(sorted(b.win.location.search), sorted(query(to)), 'with JavaScript');
                        assert.strictEqual(names(b.doc)[0], to);
                        assert.strictEqual(b.doc.querySelector('.search input').value, q);
                        assert.strictEqual(b.doc.querySelector('.search select').value, category);
                    });
                }
            }
        });
    });
});

describe('templates: the published site', () => {
    const ENTITIES = { company: ['site', 'menu', 'contacts'], news: ['site', 'articles'], register: ['site', 'categories', 'items'] };
    for (const id of IDS) test(`${id}: without a password nobody gets in, and nothing can be changed`, async () => {
        const dir = makeSite(id);
        await withServer(dir, [], async (s) => {
            const before = await Promise.all(PAGES[id].map(p => s.call(p)));
            PAGES[id].forEach((page, i) => {
                const admin = ADMIN_PAGES[id].includes(page);
                assert.strictEqual(before[i].status, admin ? 303 : page === '404.html' ? 404 : 200, page);
                if (admin) assert.strictEqual(before[i].to, `/login.html?next=/${page}`);
            });
            for (const entity of ENTITIES[id]) for (const [method, tail] of [['POST', ''], ['POST', '?id=1&_method=PUT'], ['POST', '?id=1&_method=DELETE'], ['PUT', '?id=1'], ['DELETE', '?id=1']]) {
                const url = `/_sys/data/${entity}.json${tail}`, body = { id: '1', name: 'CHANGED', title: 'CHANGED' };
                // The contact form is open to everyone, with the checks of its fields and the spam protection
                refused(await s.send(url, body, method), `form ${method} ${url}`);
                refused(await s.json(url, body, method), `JSON ${method} ${url}`);
            }
            for (const password of ['', 'anything at all', PASSWORD]) refused(await s.send('/_sys/auth/login', { password }), 'login');
            for (const file of ['_sys/data/site.json', '_sys/data.db', '_sys/settings.json', '_parts/layout.html']) assert.ok((await s.call(file)).status >= 400, file);
            const now = await Promise.all(PAGES[id].map(p => s.call(p)));
            const main = (r) => (r.html ? text(parse(r.html).body) : '');
            assert.deepStrictEqual(now.map(main), before.map(main));
        });
    });

    test('company: what a visitor sends is in the source of no public page; the administrator reads it', async () => {
        await withServer(makeSite('company', 'en', { password: PASSWORD }), [], async (s) => {
            assert.strictEqual((await sendContact(s, VISITOR)).to, '/thanks.html');
            for (const page of [...PAGES.company, 'contact.html?id=1&error=x', 'admin.html?_offset=0']) assert.ok(!(await s.html(page)).includes('PRIVATE'), page);
            assert.strictEqual((await s.login()).to, '/admin.html');
            const doc = await s.doc('admin.html');
            assert.ok(words(doc).some(w => w.includes(VISITOR.name)));
            assert.ok(doc.querySelector('header a[href="admin.html"]'));
            await s.submit('admin.html', '.item form');
            assert.ok((await s.html('admin.html')).includes('No messages yet.'));
            s.forget();
            assert.ok(!(await s.doc('index.html')).querySelector('a[href="admin.html"]'));
        });
    });

    test('news: the administrator writes; a draft is in the source of no public page', async () => {
        await withServer(makeSite('news', 'en', { password: PASSWORD }), [], async (s) => {
            await s.login();
            assert.strictEqual((await s.submit('edit.html', 'form[action="/_sys/data/articles.json"]', { title: 'PRIVATE-DRAFT', date: '2026-05-01', body: 'PRIVATE' })).to, '/admin.html?saved=1');
            assert.ok((await s.html('admin.html')).includes('PRIVATE-DRAFT'));
            s.forget();
            for (const page of [...PAGES.news, 'news.html?status=draft', 'edit.html?id=3']) {
                const html = await s.html(page);
                assert.ok(!html.includes('PRIVATE') && !html.includes('A sample draft'), page);
            }
        });
    });

    test('register: the administrator adds an item, and nobody else sees the list', async () => {
        await withServer(makeSite('register', 'en', { password: PASSWORD }), [], async (s) => {
            assert.strictEqual((await s.login()).to, '/index.html');
            assert.strictEqual((await s.submit('edit.html', 'form[action="/_sys/data/items.json"]', { name: 'PRIVATE-ITEM', count: '1' })).to, '/index.html?saved=1');
            assert.ok((await s.html('index.html')).includes('PRIVATE-ITEM'));
            assert.strictEqual((await s.submit('index.html', 'header form')).to, '/index.html');
            s.forget();
            for (const page of ['', ...PAGES.register, 'index.html?q=PRIVATE']) {
                const html = await s.html(page);
                assert.ok(!html.includes('PRIVATE-ITEM') && !html.includes('Folding chairs'), page);
            }
        });
    });
});

describe('templates: the static export', () => {
    const exportSite = (dir) => {
        const out = `${dir}-static`;
        const r = spawnSync(process.execPath, [path.join(h.REPO_ROOT, 'cli', 'index.js'), dir, out], { encoding: 'utf8', timeout: 60000 });
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        return out;
    };

    test('company: the public pages, and nothing of what was sent', async () => {
        const dir = makeSite('company');
        await withServer(dir, ['--dev'], async (s) => { assert.strictEqual((await sendContact(s, VISITOR)).to, '/thanks.html'); });
        const out = exportSite(dir), files = walk(out);
        for (const f of [...PAGES.company.filter(p => p !== 'admin.html'), 'style.css', 'img/main.svg']) assert.ok(files.includes(f), f);
        assert.ok(!files.includes('admin.html'));
        for (const f of files) assert.ok(!readText(out, f).includes('PRIVATE'), f);
        assert.deepStrictEqual(Array.from(parse(readText(out, 'menu.html')).querySelectorAll('.item h2'), text), ['Coffee', 'Tea', 'Cheesecake', 'Sandwich']);
        assert.ok(readText(out, 'index.html').includes('000-000-0000'));
        for (const page of files.filter(f => f.endsWith('.html'))) assert.ok(!parse(readText(out, page)).querySelector('a[href^="admin.html"]'), page);
    });

    test('news: the published posts, and no draft', async () => {
        const dir = makeSite('news');
        await withServer(dir, ['--dev'], async (s) => {
            for (const [title, status] of [['PRIVATE-DRAFT', 'draft'], ['NEW-POST', 'published']]) await s.submit('edit.html', 'form[action="/_sys/data/articles.json"]', { title, date: '2026-05-01', body: 'x', status });
        });
        const out = exportSite(dir), files = walk(out);
        for (const f of ['index.html', 'news.html', '404.html']) assert.ok(files.includes(f), f);
        for (const f of ['admin.html', 'edit.html']) assert.ok(!files.includes(f), f);
        for (const f of files) assert.ok(!/PRIVATE-DRAFT|A sample draft/.test(readText(out, f)), f);
        const posts = parse(readText(out, 'news.html'));
        assert.deepStrictEqual(Array.from(posts.querySelectorAll('article h2'), text), ['NEW-POST', 'A spring event', 'Our site is open']);
        for (const a of parse(readText(out, 'index.html')).querySelectorAll('.item a')) assert.ok(posts.getElementById(a.getAttribute('href').split('#')[1]), a.outerHTML);
    });
});

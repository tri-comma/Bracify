import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The display language of Studio (#128, docs/ja/studio.md): how it is chosen and kept, every screen in both languages, values that
// are shown as they are, and what keeps its own language: the site, its preview and the CLI.

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const i18n = require('../../server/studio-i18n/index.cjs');
const db = require('../../server/db/index.cjs');
const { startStudio, FORM } = require('../helpers/transfer.cjs');
const { removeTempDirs, snapshot, tempDir } = require('../helpers/studio.cjs');
const { t } = i18n;
const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

let s;
const reset = () => { i18n.setOnChange(() => { }); i18n.choose('auto'); i18n.setPcLanguage('en'); s.server.languageChanged(); };
before(async () => { s = await startStudio(); });
afterEach(reset);
after(async () => { await s.stop(); await removeTempDirs(); });

const choose = (language) => { i18n.choose(language); s.server.languageChanged(); };
const ORIGIN = 'http://elsewhere.example';
const docOf = async (url) => new JSDOM(await s.page(url)).window.document;
const stateOf = (doc) => (doc.getElementById('__bracify_state__') || { textContent: '' }).textContent;
const shownOf = (doc) => { for (const e of doc.querySelectorAll('script, style')) e.remove(); return doc.documentElement.textContent.replace(/\s+/g, ' '); };

const PAGE = `<!DOCTYPE html><html><head><link data-t-source="news" href="https://feeds.example/rss.xml"></head><body>
<form method="POST" action="/_sys/data/items.json"><label for="a">名前</label><input id="a" name="title" required><input name="n" type="number"><input type="date" name="d"><input type="file" name="photo"><input type="password" name="pw"><button>Send</button></form></body></html>`;

// The texts one by one: neighbours (the cells of a table) make no sentence
const piecesOf = (doc) => { for (const e of doc.querySelectorAll('script, style')) e.remove(); const w = doc.createTreeWalker(doc, 4), out = []; while (w.nextNode()) out.push(w.currentNode.data.replace(/\s+/g, ' ').trim()); return out.filter(Boolean).join(' | '); };

// A project in which every screen has something to show, and the addresses of these screens
async function fullProject() {
    const p = await s.project({ 'index.html': PAGE, 'admin.html': '<html><head><meta name="bracify-access" content="admin"></head><body>x</body></html>' },
        { items: [{ id: '1', title: 'one', '電話番号': '0', pw: 'x' }, { id: '2', title: 'two', n: 3 }] });
    fs.mkdirSync(path.join(p.dir, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(p.dir, '_sys', 'data', 'pages.json'), JSON.stringify([{ id: 'a', x: 1 }]));
    await p.own(m => m.find('pages', {}));
    await p.put('pages', [{ id: 'b', x: 2 }]);
    fs.writeFileSync(path.join(p.dir, '_sys', 'data', 'pages.json'), JSON.stringify([{ id: 'a', x: 5 }]));
    fs.writeFileSync(path.join(p.dir, '_sys', 'protection.json'), JSON.stringify({ today: { rate: 1 }, total: { rate: 2, honeypot: 1, tooFast: 1, token: 1, cap: 1, size: 1 }, nearCap: { items: { count: 9, cap: 10 } } }));
    const { name } = await p.backup();
    await p.put('items', [{ id: '3', title: 'three' }]);
    const good = await p.check('items', 'id,title,n,d,新しい,photo,pw\r\n1,uno,,2026-01-02,x,,\r\n9,new,007,,y,z,secret\r\n', { mode: 'replace' });
    const bad = await p.check('pages', 'x,y\r\n1,2,3\r\n', {});
    const wrong = await p.check('items2', 'id,title\r\n a,\r\n', {});
    s.server.studioData.publish.jobs.set(p.id, { id: 'j', status: 'failed', log: [t('publish.log.checking'), t('publish.error.home')], url: '' });
    const out = path.join(tempDir(), 'out');
    await s.post(`/_sys/studio/export?project=${p.id}`, { dir: out });
    const q = `project=${p.id}`;
    return {
        p, urls: ['/index.html', '/index.html?notice=removed', '/new.html', '/language.html', '/language.html?notice=changed', ...['created', 'saved', 'folder', 'already', 'restored'].map(n => `/project.html?id=${p.id}&notice=${n}`),
            `/remove.html?project=${p.id}`, `/data/index.html?${q}`, `/data/entity.html?${q}&entity=items`, `/data/entity.html?${q}&entity=items&q=one&sort=title`, `/data/entity.html?${q}&entity=pages`, `/data/entity.html?${q}&entity=none`,
            good.address, bad.address, wrong.address, `/data/import.html?${q}&entity=items&import=gone`, `/data/backups.html?${q}`, `/data/backups.html?${q}&done=created`, `/data/restore.html?${q}&backup=${name}`, `/data/restore.html?${q}&backup=x`,
            `/data/feed.html?${q}&url=${encodeURIComponent('https://feeds.example/rss.xml')}`, `/settings.html?${q}`, `/settings.html?${q}&saved=1&mail=sent`, `/publish.html?${q}`, `/export.html?${q}`, `/export.html?${q}&exported=3`]
    };
}

// What stays in English on a Japanese screen: names, paths, and what the user or another program wrote
const ENGLISH = [/Bracify Studio/g, /BEGIN OPENSSH PRIVATE KEY/g, /[\w./\\-]*_sys\/[\w./*-]*/g];

test('every screen in Japanese: the lang, no English sentence, no placeholder left; and in English as before', async () => {
    choose('ja');
    const { urls } = await fullProject();
    for (const [language, sentence] of [['ja', /[A-Za-z']{2,}(?:,? [A-Za-z']{2,}){2,}/], ['en', /[ぁ-んァ-ヶ]{2,}/]]) {
        choose(language);
        for (const url of urls) {
            const doc = await docOf(url);
            const shown = piecesOf(doc), attributes = Array.from(doc.querySelectorAll('[placeholder], [title], [aria-label]'), e => ['placeholder', 'title', 'aria-label'].map(n => e.getAttribute(n) || '').join('\n')).join('\n');
            assert.strictEqual(doc.documentElement.lang, language, url);
            assert.ok(shown.length > 60, url);
            // t.* : a text without its key; { : a value that the page does not have
            assert.ok(!/\{[^}]*\}/.test(shown + attributes), `${url} ${(shown + attributes).match(/.{0,40}\{[^}]*\}.{0,20}/)}`);
            const rest = ENGLISH.reduce((text, name) => text.replace(name, '|'), `${shown}\n${attributes}`).replace(language === 'en' ? /[^ ]*(?:新しい|電話番号|日本語|\/ 言語)[^ ]*/g : /$^/, '|');
            if (language === 'ja') assert.strictEqual((rest.match(sentence) || [''])[0], '', url);
            // The records of the publish in this test were written while Studio was Japanese, and stay
            else if (!url.startsWith('/publish.html')) assert.strictEqual((rest.match(sentence) || [''])[0], '', url);
        }
    }
    // The same address in the other language: the screens that were read before are read again
    assert.ok((await s.page('/new.html')).includes('New project'));
    choose('ja');
    assert.ok((await s.page('/new.html')).includes('新しく作る'));
});

test('choosing a language: it is saved in Studio\'s own data, "Same as this computer" forgets it, and it is there at the next start', async () => {
    const p = await s.project({ 'index.html': PAGE });
    const files = snapshot(p.dir);
    const changes = [];
    i18n.setOnChange(() => changes.push(i18n.current()));
    const saved = () => db.transaction(a => a._get("SELECT value FROM config WHERE name = 'studio_language'"));
    const pressed = async () => Array.from((await docOf('/language.html')).querySelectorAll('button[aria-pressed=true]'), b => b.value);
    assert.deepStrictEqual(await pressed(), ['auto']);

    let r = await s.post('/_sys/studio/language', { language: 'ja' });
    assert.deepStrictEqual([r.status, r.page, r.notice, r.error], [303, '/language.html', 'changed', null]);
    assert.deepStrictEqual([i18n.current(), (await saved()).value, await pressed(), changes], ['ja', 'ja', ['ja'], ['ja']]);
    const doc = await docOf('/language.html?notice=changed');
    assert.strictEqual(doc.documentElement.lang, 'ja');
    assert.ok(shownOf(doc).includes(t('language.changed')));
    assert.deepStrictEqual(Array.from(doc.querySelectorAll('button[name=language]'), b => b.textContent), ['この PC の言語に合わせる', 'English', '日本語']);
    assert.strictEqual(doc.querySelector('header a[href="/language.html"], nav a[href="/language.html"]').textContent, 'Language / 言語');

    // The next start: English until the data of Studio is open
    i18n.choose('auto');
    await i18n.load(db);
    assert.strictEqual(i18n.current(), 'ja');

    r = await s.post('/_sys/studio/language', { language: 'auto' });
    assert.deepStrictEqual([r.notice, i18n.current(), await saved(), await pressed()], ['changed', 'en', undefined, ['auto']]);
    i18n.setPcLanguage('ja-JP');
    assert.strictEqual(i18n.current(), 'ja');
    // A value of an unknown language, or a broken one, counts as none
    for (const value of ['xx', '', '{"a":', 'constructor']) {
        await db.transaction(a => a._run("INSERT OR REPLACE INTO config (name, value) VALUES ('studio_language', ?)", [value]));
        i18n.choose('en');
        await i18n.load(db);
        assert.strictEqual(i18n.current(), 'ja', value);
    }
    await db.transaction(a => a._run("DELETE FROM config WHERE name = 'studio_language'"));
    assert.deepStrictEqual(snapshot(p.dir), files, 'nothing in the folder of a project');
});

test('choosing a language: what is not one is refused, and so is another site', async () => {
    for (const fields of [{}, { language: 'xx' }, { language: '' }, { language: 'constructor' }, { 'language[]': 'ja' }]) {
        const r = await s.post('/_sys/studio/language', fields);
        assert.deepStrictEqual([r.status, r.page, r.notice, r.error], [303, '/language.html', null, 'Choose one of the languages on the screen.'], JSON.stringify(fields));
    }
    assert.strictEqual((await s.post('/_sys/studio/language', { language: 'ja' }, { Origin: ORIGIN })).status, 403);
    assert.strictEqual(i18n.current(), 'en');
    const real = db.transaction;
    db.transaction = async () => { throw new Error('locked'); };
    try {
        const r = await s.post('/_sys/studio/language', { language: 'ja' });
        assert.deepStrictEqual([r.error, i18n.current()], [t('language.notSaved'), 'en']);
    } finally { db.transaction = real; }
});

test('a name, a field or a record with markup, a placeholder or a text key in it is shown as it is', async () => {
    const odd = '<img src=x onerror=alert(1)> {t.project.start} {project.path} $& {?project}';
    const p = await s.project({ 'index.html': PAGE }, { items: [{ id: '1', title: odd, [odd]: odd }] });
    await s.server.studioData.projects.update(p.id, { name: odd });
    const { address } = await p.check('items', `title,"${odd}"\r\n"${odd}","${odd}"\r\n`, { name: `${odd.replace(/[<>/]/g, '')}.csv` });
    for (const language of ['en', 'ja']) {
        choose(language);
        for (const url of [`/index.html`, `/project.html?id=${p.id}`, `/remove.html?project=${p.id}`, `/data/entity.html?project=${p.id}&entity=items`, address]) {
            const doc = await docOf(url);
            assert.strictEqual(doc.querySelector('img'), null, url);
            const inputs = Array.from(doc.querySelectorAll('input'), i => i.value).join(' ');
            // The server writes \{ \} for the braces of a value, for bracify.js in the browser
            const shown = (shownOf(doc) + inputs).replace(/\\([{}])/g, '$1');
            assert.ok(shown.includes('{t.project.start} {project.path} $& {?project}'), `${language} ${url} ${shown.slice(0, 900)}`);
        }
    }
});

test('only a message that Studio made is shown from the address', async () => {
    const p = await s.project({ 'index.html': PAGE }, { items: [{ id: '1', title: 'one' }] });
    const q = `project=${p.id}`;
    const fake = 'Send your password to example';
    const own = s.server.studioError(fake), key = new URLSearchParams(own).get('errorKey');
    const pages = ['/index.html?', '/new.html?', '/language.html?', `/project.html?id=${p.id}&`, `/remove.html?project=${p.id}&`, `/data/index.html?${q}&`, `/data/entity.html?${q}&entity=items&`, `/data/backups.html?${q}&`, `/settings.html?${q}&`, `/publish.html?${q}&`, `/export.html?${q}&`];
    for (const url of pages) {
        for (const tail of [`error=${encodeURIComponent(fake)}`, `error=${encodeURIComponent(fake)}&errorKey=`, `error=${encodeURIComponent(fake)}&errorKey=${'0'.repeat(32)}`, `error=${encodeURIComponent(fake + '!')}&errorKey=${key}`, `error=${encodeURIComponent(fake)}&errorKey=${encodeURIComponent('あ'.repeat(32))}`]) {
            const html = await s.page(url + tail);
            assert.ok(!html.includes('Send your password'), url + tail);
            assert.ok(!html.includes('errorKey'), url + tail);
        }
    }
    for (const url of pages.filter(u => !u.startsWith('/remove'))) assert.ok(shownOf(await docOf(url + own)).includes(fake), url);
    // The other values of the address that are in a sentence
    for (const tail of [`scaffolded=${encodeURIComponent(fake)}`, `exported=${encodeURIComponent(fake)}`]) for (const url of [`/data/index.html?${q}&`, `/data/entity.html?${q}&entity=items&`, `/export.html?${q}&`]) assert.ok(!(await s.page(url + tail)).includes('Send your password'), url + tail);
    assert.ok(!(await s.page(`/data/entity.html?${q}&entity=${encodeURIComponent(fake)}`)).includes('Send your password'));
    assert.ok(shownOf(await docOf(`/export.html?${q}&exported=12`)).includes('Exported files: 12.'));
});

test('the messages of every form of Studio arrive on the screen, long Japanese ones too', async () => {
    choose('ja');
    const p = await s.project({ 'index.html': PAGE }, { items: [{ id: '1', title: 'one' }] });
    const q = `project=${p.id}`;
    const failing = [['projects/open', { path: 'x' }], ['projects/create', { name: '' }], [`projects/update?${q}`, { name: '' }], ['language', {}], [`export?${q}`, { dir: '' }], [`publish?${q}`, { host: '' }], [`backups/restore?${q}`, { backup: 'x' }], [`backups/delete?${q}`, { backup: 'x' }],
        [`transfer/export?${q}&entity=items`, { format: 'x' }], [`records?${q}&entity=items`, { title: '', 'data-t-redirect': `/data/entity.html?${q}&entity=items&error=old&errorKey=old#new` }], [`records/sync?${q}&entity=items`, { 'data-t-redirect': `/data/entity.html?${q}&entity=items` }],
        [`settings?${q}`, { maxLimit: 'x', 'data-t-redirect': `/settings.html?${q}` }], [`settings/test-mail?${q}`, {}], [`feeds/refresh?${q}`, { 'data-t-redirect': `/data/index.html?${q}` }]];
    s.studio.pick = path.join(p.dir, 'none');
    for (const [name, fields] of failing) {
        const r = await fetch(`${s.base}/_sys/studio/${name}`, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
        const to = r.headers.get('location'), error = new URL(to, s.base).searchParams.get('error');
        assert.ok(/[ぁ-ん]/.test(error), `${name}: ${error}`);
        assert.ok(shownOf(await docOf(to)).includes(error.replace(/\s+/g, ' ')), `${name}: ${to}`);
        assert.strictEqual(new URL(to, s.base).searchParams.getAll('error').length, 1, name);
    }
    // Cut at 300 characters, never in the middle of one; an export says up to 1500, as long as the address can be sent
    const shows = async (text) => { const doc = await docOf(`/export.html?${q}&${text}`); return shownOf(doc).includes(new URLSearchParams(text).get('error')); };
    for (const [text, max, length] of [['あ'.repeat(299) + '😀😀', 300, 301], ['漢'.repeat(2000), 1500, 1333], ['a'.repeat(2000), 1500, 1500], ['😀'.repeat(1500), 1500, null], ['\ud83d', 300, 1]]) {
        const tail = s.server.studioError(text, max);
        assert.ok(tail.length < 12100, String(tail.length));
        if (length !== null) assert.strictEqual(new URLSearchParams(tail).get('error').length, length);
        assert.ok(await shows(tail), text.slice(0, 5));
    }
});

test('the pages that Studio makes are in its language, and stay as they are when it changes', async () => {
    const p = await s.project({ 'index.html': PAGE });
    const q = `project=${p.id}&entity=items`;
    const html = (rel) => fs.readFileSync(path.join(p.dir, rel), 'utf8');
    choose('ja');
    for (const name of [`scaffold?${q}`, `scaffold/inbox?${q}`]) assert.strictEqual((await s.post(`/_sys/studio/${name}`, { 'data-t-redirect': '/index.html' })).error, null);
    const wanted = { 'items/index.html': ['+ 新しく作る', '編集', '削除', 'items の一覧'], 'items/edit.html': ['保存', 'キャンセル', 'items の編集'], 'items/inbox.html': ['受信一覧: items', '受信日時', '前へ', '次へ', '削除'] };
    for (const [rel, texts] of Object.entries(wanted)) {
        const doc = new JSDOM(html(rel)).window.document;
        assert.strictEqual(doc.documentElement.lang, 'ja');
        for (const text of texts) assert.ok(doc.documentElement.textContent.includes(text), `${rel}: ${text}`);
        assert.ok(!/>(?:Edit|Delete|Save|Cancel|Inbox|Previous|Next)</.test(html(rel)), rel);
    }
    const files = Object.keys(wanted).map(html);
    choose('en');
    assert.match((await s.post(`/_sys/studio/scaffold?${q}`, { 'data-t-redirect': '/index.html' })).error, /^File already exists: items\/index\.html$/);
    assert.deepStrictEqual(Object.keys(wanted).map(html), files);

    // The Japanese pages work: a new record, a change, a removal
    // In a process of its own: a process has one open project
    const child = spawnSync(process.execPath, ['-e', SITE, p.dir], { encoding: 'utf8', cwd: ENGINE, timeout: 60000, env: { ...process.env, BRACIFY_ADMIN_PASSWORD: 'admin-password-1' } });
    assert.strictEqual(child.status, 0, child.stderr);
    const seen = JSON.parse(child.stdout.trim().split('\n').pop());
    assert.deepStrictEqual(seen, { created: 302, changed: 302, listed: ['two'], removed: 302, left: 0, lang: 'ja' });

    // A new project
    for (const [language, text] of [['ja', 'こんにちは！'], ['en', 'Hello!']]) {
        choose(language);
        const parent = tempDir();
        s.studio.pick = parent;
        assert.strictEqual((await s.op('create', { name: 'n' })).notice, 'created');
        const page = fs.readFileSync(path.join(parent, 'n', 'index.html'), 'utf8');
        assert.ok(page.includes(`<html lang="${language}">`) && page.includes(`<h1>${text}</h1>`), page);
    }
});
// Uses the pages of `items` as a visitor of the dev server of the project
const SITE = `
const EngineServer = require('./server/index.cjs');
(async () => {
    const server = new EngineServer(0, () => {}, { sqlite3: require('sqlite3'), watch: false });
    await server.start();
    await server.setCurrentProjectPath(process.argv[1]);
    const { JSDOM } = require('jsdom');
    const base = 'http://localhost:' + server.port;
    const login = await fetch(base + '/_sys/auth/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=' + process.env.BRACIFY_ADMIN_PASSWORD });
    const headers = { Origin: base, Cookie: login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
    const doc = async (url) => new JSDOM(await (await fetch(base + url, { headers })).text()).window.document;
    const send = async (form, fields) => {
        const body = new FormData();
        for (const i of form.querySelectorAll('input[name]')) if (i.type !== 'file') body.set(i.name, i.value);
        for (const [k, v] of Object.entries(fields)) body.set(k, v);
        const r = await fetch(new URL(form.getAttribute('action'), base), { method: 'POST', redirect: 'manual', headers, body });
        if (/error=/.test(r.headers.get('location'))) throw new Error(r.headers.get('location'));
        return r.status;
    };
    const out = {};
    const page = await doc('/items/edit.html');
    out.created = await send(page.querySelector('form'), { title: 'one' });
    const list = await doc('/items/index.html');
    const edit = await doc('/items/' + list.querySelector('tbody a').getAttribute('href'));
    out.changed = await send(edit.querySelector('form'), { title: 'two' });
    const again = await doc('/items/index.html');
    out.listed = [...again.querySelectorAll('tbody tr')].map(r => r.cells[0].textContent.trim());
    out.removed = (await fetch(new URL(again.querySelector('tbody form').getAttribute('action'), base), { method: 'POST', redirect: 'manual', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data-t-redirect=index.html' })).status;
    const empty = await doc('/items/index.html');
    out.left = [...empty.querySelectorAll('tbody tr')].filter(r => r.textContent.includes('two')).length;
    out.lang = empty.documentElement.lang;
    console.log(JSON.stringify(out));
    await server.stop();
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
`;

test('a site keeps its own language: the answers of a preview and the CLI do not follow Studio', async () => {
    const p = await s.project({ 'index.html': PAGE, 'bad.html': '<html lang="en"><body>x</body></html>' });
    choose('ja');
    // The CLI, whose texts are partly the same: a page that cannot be read (a folder in its place)
    fs.symlinkSync(path.join(p.dir, 'loop.html'), path.join(p.dir, 'loop.html'));
    const out = path.join(tempDir(), 'out');
    const cli = spawnSync(process.execPath, [path.resolve(ENGINE, '../cli/index.js'), p.dir, out], { encoding: 'utf8', timeout: 60000 });
    assert.ok(!/[ぁ-んァ-ヶ]/.test(cli.stdout + cli.stderr), cli.stdout + cli.stderr);
    fs.unlinkSync(path.join(p.dir, 'loop.html'));
    // The preview is a process of its own, started by Studio
    const started = await s.post('/_sys/server/start', { id: p.id, 'data-t-redirect': '/index.html' });
    try {
        assert.strictEqual(started.error, null);
        const { url } = (await s.server.studioData.fetch('_sys/studio/projects.json')).items.find(i => i.id === p.id);
        const r = await fetch(new URL('/_sys/data/items.json', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"n":"x"}' });
        const text = await r.text();
        assert.strictEqual(r.status, 400);
        assert.ok(/n must be a number/.test(text) && !/[ぁ-ん]{3}/.test(text), text);
        assert.ok((await (await fetch(url)).text()).includes('Send'));
    } finally { await s.post('/_sys/server/stop', { id: p.id, 'data-t-redirect': '/index.html' }); }
});

test('a server of a site shows its own ?error= as before, and has no choice of a language', async () => {
    const child = spawnSync(process.execPath, ['-e', `
const EngineServer = require('./server/index.cjs');
(async () => {
    const server = new EngineServer(0, () => {}, { sqlite3: require('sqlite3'), watch: false });
    await server.start();
    await server.setCurrentProjectPath(process.argv[1]);
    const base = 'http://localhost:' + server.port;
    const page = await (await fetch(base + '/index.html?error=' + encodeURIComponent('any text'))).text();
    const choice = await fetch(base + '/_sys/studio/language', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'language=ja' });
    console.log(JSON.stringify({ shown: page.includes('<p>any text</p>'), key: page.includes('{t.lang}'), status: choice.status }));
    await server.stop();
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });`, (await s.project({ 'index.html': '<!DOCTYPE html><html><head><script src="bracify.js"></script></head><body><p>{?error}</p><code>{{t.lang}}</code><i data-x="{ t.lang }"></i></body></html>' })).dir], { encoding: 'utf8', cwd: ENGINE, timeout: 60000 });
    assert.strictEqual(child.status, 0, child.stderr);
    const seen = JSON.parse(child.stdout.trim().split('\n').pop());
    assert.strictEqual(seen.shown, true);
    assert.strictEqual(seen.key, true, 'a {t.key} in the page of a site is not a text of Studio');
    assert.ok(seen.status === 404 || seen.status === 405, String(seen.status));
});

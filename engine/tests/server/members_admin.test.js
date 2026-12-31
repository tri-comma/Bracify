import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The list of the members (#112): /_sys/members of a published site, and "Members" in Studio.

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { ADMIN_PASSWORD, PASSWORD, withSite, writeFiles, browser: newBrowser } = require('../helpers/members.cjs');
const { startStudioServer, registerProject, makeSite, tempDir, removeTempDirs } = require('../helpers/studio.cjs');
const i18n = require('../../server/studio-i18n/index.cjs');
delete process.env.BRACIFY_ADMIN_PASSWORD;
after(removeTempDirs);
after(() => i18n.choose('auto'));

const MEMBERS = '/_sys/members';
const doc = (r) => new JSDOM(r.text).window.document;
const rows = (r) => Array.from(doc(r).querySelectorAll('tbody tr'), tr => Array.from(tr.querySelectorAll('td'), td => td.textContent.replace(/\s+/g, ' ').trim()).slice(0, 4));
const idOf = (r, i = 0) => doc(r).querySelectorAll('tbody tr')[i].querySelector('input[name=id]').value;
const adminOf = async (site) => {
    const admin = site.browser({ 'Accept-Language': 'ja-JP,ja;q=0.9,en;q=0.8' });
    assert.strictEqual((await admin.post('/_sys/auth/login', { password: ADMIN_PASSWORD, next: MEMBERS }, { from: '/index.html' })).location, MEMBERS);
    return admin;
};
const send = (b, fields, url = MEMBERS) => b.post(url, fields, { from: MEMBERS });

test('not there: no admin password, or not used and no members', async () => {
    const get = async (site) => assert.strictEqual((await site.browser().go(MEMBERS)).status, 403);
    await withSite({ admin: false }, get);
    await withSite({ members: '' }, get);
    await withSite({ members: '' }, async (site) => { site.save({ members: 'open' }); await site.browser().register(); site.save({ members: '' }); assert.strictEqual((await site.browser().go(MEMBERS)).status, 401); });
});

test('only the administrator, in dev mode too, with a login form of its own', async () => {
    for (const dev of [false, true]) await withSite({ dev }, async (site) => {
        const guest = site.browser(), member = site.browser();
        await member.register();
        for (const b of [guest, member]) for (const method of ['GET', 'POST']) {
            const r = await b.go(MEMBERS + '?q=taro', { method, body: method === 'POST' ? 'do=add&email=x@example.com&name=x&password=password-1' : undefined, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
            assert.strictEqual(r.status, 401);
            assert.ok(!r.text.includes('taro@example.com') && !r.text.includes('name="email"'));
            assert.match(r.text, /<html lang="en">[\s\S]*name="password"/);
        }
        const wrong = await guest.post('/_sys/auth/login', { password: 'wrong wrong', next: MEMBERS }, { from: MEMBERS });
        assert.strictEqual(wrong.location, '/_sys/members?login=wrong', 'never to login.html');
        assert.match((await guest.go(wrong.location)).text, /Wrong password\./);
        assert.match((await site.browser({ 'Accept-Language': 'ja' }).go(wrong.location)).text, /パスワードが違います。/);
        assert.ok(!(await guest.go(MEMBERS + '?login=XYZZY')).text.includes('XYZZY'));
        const admin = await adminOf(site), r = await admin.go(MEMBERS);
        assert.deepStrictEqual(rows(r).map(c => c.slice(0, 2)), [['Taro', 'taro@example.com']]);
        for (const [name, value] of [['x-frame-options', 'DENY'], ['cache-control', 'private, no-store'], ['x-robots-tag', 'noindex']]) assert.strictEqual(r.headers.get(name), value);
        assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
        assert.match(r.text, /<html lang="ja">/);
        assert.ok(!/data-t-|\{t\.|<script/.test(r.text.replace(/name="data-t-redirect"/g, '')), 'nothing of the engine is left');
        for (const headers of [{ Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'none' }]) assert.strictEqual((await admin.post(MEMBERS, { do: 'remove', id: idOf(r) }, { headers })).status, 403);
        assert.strictEqual(rows(await admin.go(MEMBERS)).length, 1);
        assert.ok(!site.logs.some(l => l.includes('taro')));
    });
});

test('add, stop, allow again, reset and delete on the site', async () => {
    await withSite({ members: 'closed', settings: { timeZone: 'Asia/Tokyo' }, memberOptions: { now: () => Date.parse('2026-05-01T15:30:00Z') } }, async (site) => {
        const admin = await adminOf(site), member = site.browser();
        assert.match((await admin.go(MEMBERS)).text, /会員はまだいません。/);
        const added = await send(admin, { do: 'add', email: 'Taro@example.com', name: '{members.q} <b>x</b>', password: PASSWORD, role: 'admin' });
        assert.deepStrictEqual([added.status, added.location], [303, '/_sys/members?notice=added']);
        let list = await admin.go(added.location);
        assert.match(list.text, /会員を追加しました。/);
        assert.deepStrictEqual(rows(list), [['{members.q} <b>x</b>', 'taro@example.com', '2026/05/02 00:30', '使用中']]);
        const bad = await send(admin, { do: 'add', email: 'taro@example.com', name: 'a\u200bb', password: 'BAD-PW' });
        assert.strictEqual(bad.location, '/_sys/members?problem=memberNameChars%2CmemberPassword');
        assert.match((await admin.go(bad.location)).text, /名前に使えない文字が入っています。 パスワードは 8〜1024 文字で入力してください。/);
        assert.strictEqual((await send(admin, { do: 'add', email: 'taro@example.com', name: 'x', password: PASSWORD })).query.problem, 'memberDuplicate');

        const id = idOf(list);
        await member.login();
        const sees = async () => (await member.go('/member.html')).text.includes('MEMBER-SECRET');
        assert.ok(await sees());
        assert.strictEqual((await send(admin, { do: 'stop', id })).query.notice, 'stopped');
        assert.ok(!await sees(), 'the very next request');
        assert.strictEqual((await member.login()).query.error, 'メールアドレスかパスワードが違います。');
        assert.strictEqual(rows(await admin.go(MEMBERS))[0][3], '停止中');
        await send(admin, { do: 'allow', id });
        await member.login();
        assert.ok(await sees());
        assert.strictEqual((await send(admin, { do: 'reset', id, password: 'x' })).query.problem, 'memberPassword');
        await send(admin, { do: 'reset', id, password: 'member-password-9' });
        assert.ok(!await sees());
        await member.login({ password: 'member-password-9' });
        assert.ok(await sees());
        assert.strictEqual((await send(admin, { do: 'remove', id }, MEMBERS + '?q=taro&page=2')).location, '/_sys/members?q=taro&page=2&notice=removed');
        assert.ok(!await sees());
        for (const fields of [{ do: 'remove', id }, { do: 'constructor' }, {}]) assert.strictEqual((await send(admin, fields)).query.problem, 'memberGone');
        assert.match((await admin.go(MEMBERS + '?problem=memberGone')).text, /この会員は、もういません。/);
        assert.ok(![...site.logs].some(l => /BAD-PW|member-password/.test(l)));
    });
});

test('search and pages on the site', async () => {
    await withSite({ memberOptions: { hash: async () => 'x' } }, async (site) => {
        const { members } = site.server.memberRoutes;
        for (let i = 1; i <= 51; i++) await members.add({ email: `m${i}@example.com`, name: `N${i}`, password: PASSWORD });
        const admin = await adminOf(site), first = await admin.go(MEMBERS);
        assert.strictEqual(rows(first).length, 50);
        assert.match(first.text, /51 件中 1〜50 件目/);
        const next = Array.from(doc(first).querySelectorAll('.actions a')).pop().getAttribute('href');
        assert.strictEqual(rows(await admin.go(next)).length, 1);
        const found = await admin.go(MEMBERS + '?q=M51%40');
        assert.deepStrictEqual(rows(found).map(r => r[1]), ['m51@example.com']);
        assert.strictEqual(doc(found).querySelector('tbody form').getAttribute('action'), '/_sys/members?q=M51%40');
        const none = await admin.go(MEMBERS + '?q=%7B_sys.user.role%7D%22%3E%3Cb%3E');
        assert.strictEqual(doc(none).querySelector('input[name=q]').value, '{_sys.user.role}"><b>');
        assert.ok(!site.logs.some(l => /M51|m51/.test(l)));
    });
});

test('a file that cannot be used: the page opens and says why, without the path', async () => {
    const prepare = (dir) => writeFiles(dir, { '_sys/members/accounts.db': 'broken '.repeat(300) });
    for (const members of ['', 'open']) await withSite({ members, prepare }, async (site) => {
        const admin = await adminOf(site), { text } = await admin.go(MEMBERS);
        assert.match(text, /会員のファイルが壊れています。/);
        assert.ok(!text.includes(site.dir) && !text.includes('accounts.db'));
        await send(admin, { do: 'add', email: 'a@example.com', name: 'x', password: PASSWORD });
        assert.match(fs.readFileSync(path.join(site.dir, '_sys/members/accounts.db'), 'utf8'), /^broken/);
    });
});

test('the page has the language of the visitor, not that of Studio', async () => {
    await withSite({}, async (site) => {
        const admin = site.browser({ 'Accept-Language': 'fr,ja;q=0.5' });
        await admin.admin();
        assert.match((await admin.go(MEMBERS)).text, /<html lang="en">[\s\S]*Add a member/);
        assert.strictEqual(i18n.current(), 'en');
    });
});

// --- Studio ---

const withStudio = async (fn) => {
    const log = [], studio = await startStudioServer({ log: (m) => log.push(String(m)) });
    try {
        const dir = makeSite(tempDir());
        await registerProject(studio.server, { id: 'p1', name: 'My site', path: dir });
        await fn({ studio, dir, log, b: newBrowser(studio.base), file: path.join(dir, '_sys/members/accounts.db') });
    } finally { i18n.choose('auto'); await studio.server.stop(); }
};
const SCREEN = '/members.html?project=p1';
const settingsOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, '_sys/settings.json'), 'utf8')).members; } catch (e) { return undefined; } };

test('Studio: choosing who can become a member', async () => {
    await withStudio(async ({ studio, dir, b, file }) => {
        i18n.choose('ja');
        const checked = async () => Array.from(doc(await b.go(SCREEN)).querySelectorAll('input[type=radio]')).filter(e => e.hasAttribute('checked')).map(e => e.value);
        const warned = async () => (await b.go(SCREEN)).text.includes('管理者パスワードがまだありません');
        assert.match((await b.go('/project.html?id=p1')).text, /href="members\.html\?project=p1"[^>]*>会員</);
        assert.deepStrictEqual([await checked(), await warned(), fs.existsSync(path.dirname(file))], [[''], false, false]);
        const save = (members) => studio.post('/_sys/studio/settings?project=p1', { members, 'data-t-redirect': SCREEN + '&saved=1' });
        for (const mode of ['closed', 'open']) {
            await save(mode);
            assert.deepStrictEqual([settingsOf(dir), await checked(), await warned()], [mode, [mode], true]);
        }
        assert.match((await save('anyone')).error, /会員の受け付け/);
        assert.strictEqual(settingsOf(dir), 'open');
        await studio.post('/_sys/studio/settings?project=p1', { adminPassword: ADMIN_PASSWORD });
        assert.deepStrictEqual([settingsOf(dir), await warned()], ['open', false], 'the settings screen leaves it as it is');
        await save('');
        assert.deepStrictEqual([settingsOf(dir), await checked()], [undefined, ['']]);
    });
});

test('Studio: the members of the preview', async () => {
    await withStudio(async ({ studio, dir, log, b, file }) => {
        const act = async (fields, tail = '') => { const r = await b.post('/_sys/studio/members?project=p1' + tail, fields, { from: SCREEN }); assert.strictEqual(r.status, 303); return r.location; };
        assert.strictEqual(await act({ do: 'add', email: 'taro@example.com', name: '{t} <b>', password: PASSWORD }), SCREEN + '&notice=added');
        assert.strictEqual(await act({ do: 'add', email: 'x', name: 'x', password: PASSWORD }), SCREEN + '&problem=memberEmail');
        const list = await b.go(SCREEN + '&notice=added');
        assert.deepStrictEqual(rows(list)[0].map(v => v.replace(/\\/g, '')).filter((v, i) => i !== 2), ['{t} <b>', 'taro@example.com', 'Active']);
        assert.match(list.text, /The member was added\./);
        assert.ok(!list.text.includes(PASSWORD) && !/scrypt/.test(list.text));
        assert.strictEqual(rows(await b.go(SCREEN + '&q=nobody')).length, 0);
        assert.ok(!log.some(l => /nobody|taro|member-password/.test(l)));
        // Neither the folder nor the file is held open, and the data has nothing of it
        assert.strictEqual(studio.server.studioData.membersFor(fs.realpathSync(dir)).problem, '');
        const entities = await studio.server.studioData.fetch('_sys/studio/entities.json?project=p1');
        assert.deepStrictEqual(entities.filter(e => /member|account|session/.test(e.entity)), []);
        // Neither a backup nor an export of the data has anything of the members
        fs.writeFileSync(path.join(dir, 'form.html'), '<form method="POST" action="/_sys/data/notes.json"><input name="text"></form>');
        await b.post('/_sys/studio/records?project=p1&entity=notes', { text: 'ORDINARY' }, { from: SCREEN });
        await b.post('/_sys/studio/backups?project=p1', {}, { from: SCREEN });
        const [{ password_hash: hash, device_secret: secret }] = await new Promise((ok, fail) => {
            const raw = new (require('sqlite3').Database)(file, () => raw.all('SELECT * FROM members', (e, found) => raw.close(() => (e ? fail(e) : ok(found)))));
        });
        const all = path.join(dir, '_sys/backups');
        const saved = fs.readdirSync(all, { recursive: true }).map(n => path.join(all, String(n))).filter(n => fs.statSync(n).isFile());
        const texts = [...saved.map(n => n + fs.readFileSync(n, 'latin1'))];
        assert.ok(texts.some(v => v.includes('ORDINARY')), 'the backup was made');
        for (const format of ['csv', 'json']) {
            const { text } = await b.post('/_sys/studio/transfer/export?project=p1&entity=notes', { format }, { from: SCREEN });
            assert.ok(text.includes('ORDINARY'), format);
            texts.push(text);
        }
        for (const entity of ['members', 'accounts', 'sessions']) texts.push((await b.post(`/_sys/studio/transfer/export?project=p1&entity=${entity}`, { format: 'csv' }, { from: SCREEN })).text);
        for (const word of ['taro@example.com', PASSWORD, hash, secret, 'accounts.db']) assert.ok(!texts.some(v => v.includes(word)), word);

        const id = idOf(list);
        assert.strictEqual(await act({ do: 'stop', id }, '&q=taro'), SCREEN + '&q=taro&notice=stopped');
        assert.strictEqual(await act({ do: 'remove', id }), SCREEN + '&notice=removed');
        assert.ok((await b.post('/_sys/studio/members?project=p1', { do: 'add' }, { headers: { Origin: 'https://evil.example' } })).status === 403);
        fs.writeFileSync(file, 'broken '.repeat(300));
        const broken = doc(await b.go(SCREEN));
        assert.ok(broken.body.textContent.includes('The file of the members is damaged.'));
        assert.ok(broken.body.textContent.replace(/\\\\/g, '\\').includes(path.join('_sys', 'members', 'accounts.db')), 'Studio says where it is');
        assert.ok((await b.go('/members.html?project=none')).status < 500);
    });
});

test('Studio has neither /_sys/members nor a login of members', async () => {
    await withStudio(async ({ b }) => {
        assert.strictEqual((await b.go(MEMBERS)).status, 403);
        assert.ok((await b.post('/_sys/auth/register', { email: 'a@example.com', name: 'x', password: PASSWORD })).status >= 400);
    });
});

// What a browser sends for a form as it was rendered: { url, fields } (button: the one that is pressed)
const filled = (r, selector, values = {}, button = null) => {
    const form = doc(r).querySelector(selector), fields = {};
    for (const el of form.querySelectorAll('input[name]')) fields[el.name] = el.name in values ? values[el.name] : el.value;
    const pressed = button && form.querySelector(`button[value="${button}"]`);
    if (pressed) fields[pressed.name] = pressed.value;
    return { url: form.getAttribute('action'), fields };
};
const search = (b, r, q) => { const { url, fields } = filled(r, 'form.search', { q }); return b.go(`${url}?${new URLSearchParams(fields)}`); };

test('the search form, the pages and the other forms work as they are rendered, in Studio and on the site', async () => {
    const add = async (members) => { for (let i = 1; i <= 51; i++) await members.add({ email: `m${i}@example.com`, name: `N${i}`, password: PASSWORD }); };
    const check = async (b, screen) => {
        const first = await b.go(screen);
        assert.strictEqual(rows(first).length, 50);
        const found = await search(b, first, 'm51@');
        assert.deepStrictEqual(rows(found).map(r => r[1]), ['m51@example.com']);
        assert.strictEqual(doc(found).querySelector('input[name=q]').value, 'm51@');
        assert.deepStrictEqual(rows(await search(b, found, 'm50@')).map(r => r[1]), ['m50@example.com'], 'again from the result');
        assert.strictEqual(rows(await b.go(doc(found).querySelector('form.search a').getAttribute('href'))).length, 50);
        const many = await search(b, first, 'example.com');
        const second = await b.go(Array.from(doc(many).querySelectorAll('.actions a')).pop().getAttribute('href'));
        assert.strictEqual(rows(second).length, 1);
        assert.strictEqual(doc(second).querySelector('input[name=q]').value, 'example.com');
        assert.strictEqual(rows(await b.go(doc(second).querySelector('.actions a').getAttribute('href'))).length, 50);
        // The address of the page changes nothing in what the forms send
        const odd = await b.go(`${screen}${screen.includes('?') ? '&' : '?'}q=m51%40&id=other&do=remove`);
        assert.strictEqual(idOf(odd), idOf(found));
        const stop = filled(odd, 'tbody form', {}, 'stop');
        assert.match((await b.post(stop.url, stop.fields, { from: screen })).location, /notice=stopped/);
        const more = filled(odd, 'form:has(#member-email)', { email: 'new@example.com', name: 'New', password: PASSWORD }, 'add');
        assert.match((await b.post(more.url, more.fields, { from: screen })).location, /notice=added/);
        assert.deepStrictEqual(rows(await search(b, first, 'new@')).map(r => r[1]), ['new@example.com']);
    };
    await withStudio(async ({ studio, dir, b }) => {
        studio.server.memberOptions = { hash: async () => 'x' };
        await add(studio.server.studioData.membersFor(fs.realpathSync(dir)));
        await check(b, SCREEN);
    });
    await withSite({ memberOptions: { hash: async () => 'x' } }, async (site) => {
        await add(site.server.memberRoutes.members);
        await check(await adminOf(site), MEMBERS);
    });
});

test('/_sys/members on a phone: a row is a card with the names of its columns', async () => {
    await withSite({}, async (site) => {
        await site.browser().register();
        for (const [lang, names] of [['ja', ['名前', 'メールアドレス', '登録日時', '状態', null]], ['en', ['Name', 'Email address', 'Registered', 'Status', null]]]) {
            const admin = await adminOf(site), r = await admin.go(MEMBERS, { headers: { 'Accept-Language': lang } });
            assert.deepStrictEqual(Array.from(doc(r).querySelectorAll('tbody td'), td => td.getAttribute('data-label')), names);
            assert.match(r.text, /@media \(max-width: 48rem\) \{\s*\.data-table, \.data-table tbody, \.data-table tr, \.data-table td \{ display: block; \}/);
        }
    });
});

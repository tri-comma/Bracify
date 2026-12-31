import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Members over HTTP (#112, docs/ja/members.md) on a real server in production mode, with the HTML of the docs as it is.

const require = createRequire(import.meta.url);
const { ADMIN_PASSWORD, PASSWORD, USER, ADMIN, page, withSite } = require('../helpers/members.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
delete process.env.BRACIFY_ADMIN_PASSWORD;
after(removeTempDirs);

const PROTECTED = /MEMBER-SECRET/;
const names = (b) => Array.from(b.cookies.keys()).sort();
const isMember = async (b) => PROTECTED.test((await b.go('/member.html')).text);

test('register, member page, form, name, password, logout and login again', async () => {
    await withSite({}, async ({ browser, records, dir }) => {
        const b = browser();
        const denied = await b.go('/member.html');
        assert.deepStrictEqual([denied.status, denied.location, denied.text.includes('SECRET')], [303, '/login.html?next=%2Fmember.html', false]);
        assert.ok(!fs.existsSync(path.join(dir, '_sys/members')));
        const done = await b.register({ password_confirm: PASSWORD, role: 'admin', id: 'x', disabled: '1' });
        assert.deepStrictEqual([done.status, done.location], [303, '/member.html']);
        const cookie = b.sent.find(c => c.startsWith('bracify_member='));
        assert.match(cookie, /^bracify_member=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800$/);
        assert.match(b.sent.find(c => c.startsWith('bracify_device=')), /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000$/);
        const seen = await b.go('/member.html');
        assert.match(seen.text, PROTECTED);
        assert.match(seen.text, /Taro さん/);
        assert.strictEqual(seen.headers.get('cache-control'), 'private, no-store');
        assert.match(seen.headers.get('vary'), /Cookie/);
        assert.strictEqual((await b.go('/index.html')).headers.get('cache-control'), 'private, no-store', 'a page for everyone has the name too');
        assert.notStrictEqual((await browser().go('/index.html')).headers.get('cache-control'), 'private, no-store');

        const sent = await b.post('/_sys/data/reservations.json', { date: '2026-05-01', 'data-t-redirect': '/thanks.html' }, { from: '/reserve.html' });
        assert.strictEqual(sent.location, '/thanks.html');
        assert.strictEqual((await records('reservations')).length, 1);

        assert.strictEqual((await b.post('/_sys/auth/account', { name: 'Jiro', id: 'x', email: 'x@example.com', role: 'admin', 'data-t-redirect': '/account.html?saved=1' }, { from: '/account.html' })).location, '/account.html?saved=1');
        const account = (await b.go('/account.html?saved=1')).text;
        assert.match(account, /変更しました。/);
        assert.match(account, /<input name="name" value="Jiro"/);

        const other = browser();
        await other.login();
        assert.ok(await isMember(other));
        const bad = await b.post('/_sys/auth/password', { current_password: 'wrong', password: 'member-password-2', 'data-t-redirect': '/account.html?saved=1' }, { from: '/account.html?saved=1' });
        assert.deepStrictEqual([bad.page, bad.query.error], ['/account.html', '今のパスワードが違います。']);
        assert.ok(!(await b.go(bad.location)).text.includes('変更しました。'));
        assert.strictEqual((await b.post('/_sys/auth/password', { current_password: PASSWORD, password: 'member-password-2', password_confirm: 'member-password-2', 'data-t-redirect': '/account.html?saved=1' }, { from: '/account.html' })).location, '/account.html?saved=1');
        assert.deepStrictEqual([await isMember(b), await isMember(other)], [true, false]);

        assert.strictEqual((await b.post('/_sys/auth/logout', { 'data-t-redirect': '/' })).location, '/');
        assert.deepStrictEqual([names(b), await isMember(b)], [['bracify_device'], false]);
        assert.strictEqual((await b.login()).query.error, 'メールアドレスかパスワードが違います。');
        const again = await b.login({ password: 'member-password-2', next: '/member.html?a=1' });
        assert.strictEqual(again.location, '/member.html?a=1');
        assert.ok(await isMember(b));
    });
});

test('a logout ends the login on the server, and a restart does not', async () => {
    await withSite({}, async ({ browser, server, dir }) => {
        const b = browser();
        await b.register();
        const kept = b.cookies.get('bracify_member');
        await server.setCurrentProjectPath(dir);
        assert.ok(await isMember(b));
        await b.post('/_sys/auth/logout');
        b.cookies.set('bracify_member', kept);
        assert.ok(!await isMember(b));
    });
});

test('7 days, then the login has ended', async () => {
    let now = Date.now();
    await withSite({ memberOptions: { now: () => now } }, async ({ browser }) => {
        const b = browser();
        await b.register();
        now += 7 * 24 * 3600 * 1000 - 1000;
        assert.ok(await isMember(b));
        now += 1000;
        assert.ok(!await isMember(b));
    });
});

test('not used (or a value that is none): everything is as before, an email field included', async () => {
    for (const members of ['', 'foo', 'OPEN']) await withSite({ members }, async ({ browser, dir, records, save }) => {
        const b = browser();
        assert.strictEqual((await b.register()).query.error, '会員登録は受け付けていません。');
        // The login of the administrator, whatever is in the email field
        assert.strictEqual((await b.login({ password: ADMIN_PASSWORD })).location, '/member.html');
        assert.deepStrictEqual(names(b), ['bracify_session']);
        assert.ok(await isMember(b), 'the administrator sees the pages of the members');
        const guest = browser();
        assert.strictEqual((await guest.login({ password: 'wrong wrong' })).query.error, 'Wrong password.');
        const send = await guest.post('/_sys/data/reservations.json', { date: '2026-05-01' }, { from: '/thanks.html' });
        assert.match(send.query.error, /管理者/);
        assert.strictEqual((await records('reservations')).length, 0);
        assert.ok(!fs.existsSync(path.join(dir, '_sys/members')));
        save({ members: 'open' });
    });
});

test('back to not used: nobody is logged in; used again: the login is there again', async () => {
    await withSite({}, async ({ browser, save }) => {
        const b = browser();
        await b.register();
        save({ members: undefined });
        assert.ok(!await isMember(b));
        assert.ok((await b.go('/index.html')).text.includes('href="/login.html"'));
        assert.strictEqual((await b.post('/_sys/auth/account', { name: 'X' }, { from: '/login.html' })).query.error, '会員としてログインしてください。');
        save({ members: 'closed' });
        assert.ok(await isMember(b));
        assert.strictEqual((await browser().register({ email: 'b@example.com' })).query.error, '会員登録は受け付けていません。');
    });
});

test('nobody becomes the administrator with an email field', async () => {
    for (const members of ['open', 'closed']) await withSite({ members }, async ({ browser }) => {
        const b = browser();
        for (const fields of [{ email: '' }, {}, { email: 'admin' }]) {
            assert.strictEqual((await b.login({ password: ADMIN_PASSWORD, ...fields })).query.error, 'メールアドレスかパスワードが違います。');
            assert.deepStrictEqual(names(b).filter(n => n !== 'bracify_flash'), []);
        }
        const list = await b.go('/_sys/auth/login', { method: 'POST', body: `email[]=a&password=${encodeURIComponent(ADMIN_PASSWORD)}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
        assert.ok(!list.headers.getSetCookie().some(c => c.startsWith('bracify_session')));
        assert.strictEqual((await b.admin()).status, 303);
        assert.ok(b.cookies.has('bracify_session'), 'without the field it is the administrator');
    });
});

test('one login at a time in a browser; with both cookies it is the administrator', async () => {
    await withSite({ files: { 'who.html': page('<p>{_sys.user.role}|{_sys.user.id}|{_sys.user.name}|{_sys.user.email}</p>') } }, async ({ browser }) => {
        const who = async (b) => /<p>(.*)<\/p>/.exec((await b.go('/who.html')).text)[1];
        const b = browser();
        assert.strictEqual(await who(b), '|||');
        await b.register();
        assert.match(await who(b), /^user\|[\w-]{22}\|Taro\|taro@example\.com$/);
        const member = b.cookies.get('bracify_member');
        await b.admin();
        assert.deepStrictEqual([await who(b), names(b)], ['admin|||', ['bracify_device', 'bracify_session']]);
        b.cookies.set('bracify_member', member);
        assert.strictEqual(await who(b), 'admin|||');
        b.cookies.delete('bracify_session');
        assert.strictEqual(await who(b), '|||', 'the login of before is gone');
        await b.admin();
        await b.login();
        assert.deepStrictEqual(names(b), ['bracify_device', 'bracify_member']);
    });
});

test('a member may not do what the administrator may', async () => {
    const files = {
        'admin.html': page('ADMIN-SECRET', { head: ADMIN }),
        'notes.html': page('<form method="POST" action="/_sys/data/notes.json"><input name="v"></form>'),
        'put.html': page('<form method="POST" action="/_sys/data/reservations.json?_method=PUT" data-t-access="user"><input type="hidden" name="id"><input name="date"></form><form method="POST" action="/_sys/data/reservations.json?_method=DELETE" data-t-access="user"><input type="hidden" name="id"></form>')
    };
    await withSite({ files }, async ({ browser, records, logs }) => {
        const b = browser();
        await b.register();
        assert.strictEqual((await b.go('/admin.html')).location, '/login.html?next=%2Fadmin.html');
        assert.strictEqual((await b.go('/_sys/members')).status, 401);
        await b.post('/_sys/data/reservations.json', { date: '2026-05-01' }, { from: '/reserve.html' });
        const [{ id }] = await records('reservations');
        assert.match((await b.post('/_sys/data/notes.json', { v: '1' }, { from: '/notes.html' })).query.error, /管理者/);
        for (const method of ['PUT', 'DELETE']) assert.match((await b.post(`/_sys/data/reservations.json?_method=${method}`, { id, date: '2026-06-06' }, { from: '/put.html' })).query.error, /管理者/);
        assert.deepStrictEqual((await records('reservations')).map(r => r.date), ['2026-05-01']);
        assert.strictEqual(logs.filter(l => /data-t-access="user" opens new records \(POST\) only/.test(l)).length, 2);
    });
});

test('a form for members: not without a login, and with the spam protection', async () => {
    await withSite({ settings: { publicMaxRecords: 2 } }, async ({ browser, records, save }) => {
        const guest = browser(), b = browser();
        const send = (who, fields = {}, options) => who.post('/_sys/data/reservations.json', { date: '2026-05-01', 'data-t-redirect': '/thanks.html', ...fields }, { from: '/reserve.html', ...options });
        assert.strictEqual((await send(guest)).query.error, '送るには、会員としてログインしてください。');
        await b.register();
        const without = await send(b, {}, { ts: false });
        assert.ok(without.query.error && without.page === '/reserve.html');
        assert.strictEqual((await send(b, { 'data-t-hp': 'bot' })).location, '/thanks.html');
        assert.strictEqual((await records('reservations')).length, 0);
        await send(b); await send(b);
        assert.ok((await send(b)).query.error, 'the limit of the number of records');
        assert.strictEqual((await records('reservations')).length, 2);
        save({ publicPerMinute: 1 });
        assert.ok((await send(b)).query.error);
        save({ members: undefined });
        assert.match((await send(b, {}, { from: '/thanks.html' })).query.error, /管理者/);
    });
});

test('a file that a member sent is for the administrator only', async () => {
    const files = { 'reserve.html': page('<form method="POST" enctype="multipart/form-data" action="/_sys/data/docs.json" data-t-access="user"><input type="file" name="doc"></form>', { head: USER }) };
    for (const dev of [false, true]) await withSite({ files, dev }, async ({ browser, records, base, dir }) => {
        const { tsFromHtml } = require('../helpers/protection.cjs');
        const b = browser(), guest = browser();
        await b.register();
        const who = dev ? guest : b; // in dev mode, also without a login
        const body = new FormData();
        body.set('data-t-ts', tsFromHtml((await who.go('/reserve.html')).text));
        body.set('doc', new Blob(['hello']), 'a.txt');
        const r = await who.go('/_sys/data/docs.json', { method: 'POST', body, headers: { Referer: base + '/reserve.html' } });
        assert.ok(!r.query.error && r.status < 400, r.text);
        const [{ doc }] = await records('docs');
        const meta = fs.readdirSync(path.join(dir, '_sys/uploads')).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dir, '_sys/uploads', f), 'utf8')));
        assert.deepStrictEqual(meta.map(m => m.access), ['admin']);
        if (dev) return;
        assert.strictEqual((await b.go(doc.url)).status, 404);
        const admin = browser();
        await admin.admin();
        assert.strictEqual((await admin.go(doc.url)).text, 'hello');
    });
});

test('what comes back after a refusal: the address and the name, never a password', async () => {
    await withSite({}, async ({ browser, logs }) => {
        const b = browser();
        const r = await b.register({ email: 'bad', name: 'Hanako', password: 'short-1', password_confirm: 'other-pass' });
        assert.strictEqual(r.query.error, 'メールアドレスの形式が正しくありません。パスワードは 8〜1024 文字で入力してください。確認用のパスワードが一致しません。');
        const { text } = await b.go(r.location);
        assert.match(text, /name="email"[^>]*value="bad"|value="bad"[^>]*name="email"/);
        assert.match(text, /Hanako/);
        assert.ok(!/short-1|other-pass/.test(text));
        assert.ok(!(await b.go(r.location)).text.includes('Hanako'), 'once');
        const l = await b.login({ email: 'me@example.com', password: 'secret-pass' });
        const shown = (await b.go(l.location)).text;
        assert.match(shown, /value="me@example\.com"/);
        assert.ok(!shown.includes('secret-pass'));
        assert.ok(!/short-1|other-pass|secret-pass/.test(logs.join('\n')));
        await b.register();
        assert.strictEqual((await browser().register()).query.error, 'このメールアドレスは登録済みです。');
    });
});

test('the registration has the spam protection of the forms for everyone', async () => {
    await withSite({ settings: { publicMaxRecords: 1 } }, async ({ browser, dir, save }) => {
        const b = browser();
        assert.ok((await b.register({}, { ts: false })).query.error);
        const bot = await b.register({ 'data-t-hp': 'x' });
        assert.deepStrictEqual([bot.location, names(b).includes('bracify_member'), fs.existsSync(path.join(dir, '_sys/members'))], ['/member.html', false, false]);
        assert.strictEqual((await b.register()).location, '/member.html');
        assert.ok((await browser().register({ email: 'b@example.com' })).query.error);
        save({ publicPerMinute: 1, publicMaxRecords: 100 });
        assert.ok((await browser().register({ email: 'c@example.com' })).query.error);
    });
});

test('English on an English page, and no other site', async () => {
    await withSite({ lang: 'en' }, async ({ browser, base }) => {
        const b = browser();
        assert.strictEqual((await b.register({ email: 'x', name: '' })).query.error, 'The email address is not valid. The name must be 1 to 50 characters.');
        for (const url of ['register', 'login', 'account', 'password', 'logout']) {
            for (const headers of [{ Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'none' }]) {
                assert.strictEqual((await b.post(`/_sys/auth/${url}`, { email: 'a@example.com', password: PASSWORD }, { headers })).status, 403, `${url} ${JSON.stringify(headers)}`);
            }
        }
        assert.strictEqual((await b.register({}, { headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' } })).location, '/member.html');
        for (const next of ['https://evil.example/', '//evil.example', '/\\evil.example']) {
            assert.strictEqual((await b.login({ next, 'data-t-redirect': next })).location, '/', next);
            assert.strictEqual((await browser().register({ email: `m${Math.random()}@example.com`, 'data-t-redirect': next })).location, '/', next);
        }
    });
});

const meta = (level) => `<meta name="bracify-access" content="${level}">`;
test('a protection that comes from a part chosen by the data counts, and the stronger one wins', async () => {
    const files = {
        '_parts/admin.html': ADMIN, '_parts/user.html': USER,
        '_sys/data/parts.json': JSON.stringify([{ id: 'a', admin: '_parts/admin.html', user: '_parts/user.html' }])
    };
    const dynamic = (name, head) => page(`<div data-t-list="parts"><div data-t-include="{parts.${name}}"></div></div><p>DYN-SECRET</p>`, { head: `${head}<link data-t-source="parts" href="_sys/data/parts.json">` });
    // [page, who sees it: member, guest]
    const pages = {
        'user-admin.html': [dynamic('admin', USER), false, false], 'admin-user.html': [dynamic('user', ADMIN), false, false], 'none-user.html': [dynamic('user', ''), true, false],
        'none-admin.html': [dynamic('admin', ''), false, false], 'both.html': [page('DYN-SECRET', { head: USER + ADMIN }), false, false], 'list.html': [page('DYN-SECRET', { head: meta('user, admin') }), false, false],
        'words.html': [page('DYN-SECRET', { head: meta('members User') }), true, false], 'everyone.html': [page('DYN-SECRET', { head: meta('everyone') }), true, true]
    };
    for (const [name, [html]] of Object.entries(pages)) files[name] = html;
    await withSite({ files }, async ({ browser, logs }) => {
        const member = browser(), admin = browser(), guest = browser();
        await member.register();
        await admin.admin();
        for (const [name, [, forMember, forGuest]] of Object.entries(pages)) {
            const sees = async (b) => (await b.go('/' + name)).text.includes('DYN-SECRET');
            assert.deepStrictEqual([await sees(admin), await sees(member), await sees(guest)], [true, forMember, forGuest], name);
        }
        assert.strictEqual(logs.filter(l => /bracify-access="everyone" does not protect/.test(l)).length, 1);
    });
    // The error pages
    for (const [name, [html, forMember]] of Object.entries(pages).slice(0, 3)) {
        const broken = { 'bad.html': page('x', { head: '<link data-t-source="r" href="_sys/data/none.json?_limit=1" data-t-required>' }) };
        await withSite({ files: { ...files, ...broken, '404.html': html } }, async ({ browser }) => {
            const member = browser(), guest = browser(), admin = browser();
            await member.register();
            await admin.admin();
            const sees = async (b) => (await b.go('/missing.html')).text.includes('DYN-SECRET');
            assert.deepStrictEqual([await sees(admin), await sees(member), await sees(guest)], [true, forMember, false], `404 ${name}`);
        });
    }
});

test('500.html (which has no data): a protection from a part in the address, for members and guests', async () => {
    const dynamic = (head) => page('<div data-t-include="{_sys.query.part}"></div><p>DYN-SECRET</p>', { head });
    for (const [html, part, forMember] of [[dynamic(USER), 'admin', false], [dynamic(ADMIN), 'user', false], [dynamic(''), 'user', true]]) {
        await withSite({ files: { 'parts/admin.html': ADMIN, 'parts/user.html': USER, '500.html': html } }, async ({ browser, server }) => {
            const member = browser(), guest = browser(), admin = browser();
            await member.register();
            await admin.admin();
            const { renderPage } = server;
            server.renderPage = function (req, ...rest) { if (!req.failed) { req.failed = true; throw new Error('broken'); } return renderPage.call(this, req, ...rest); };
            const sees = async (b) => { const r = await b.go(`/thanks.html?part=parts/${part}.html`); assert.strictEqual(r.status, 500); return r.text.includes('DYN-SECRET'); };
            assert.deepStrictEqual([await sees(admin), await sees(member), await sees(guest)], [true, forMember, false]);
        });
    }
});

test('a name is text: no placeholder, no tag', async () => {
    await withSite({}, async ({ browser }) => {
        const b = browser();
        await b.register({ name: '{_sys.user.email} <b>x</b>' });
        const { text } = await b.go('/member.html');
        assert.ok(!text.includes('<b>x</b>') && text.includes('&lt;b&gt;x&lt;/b&gt;'));
        assert.ok(!/taro@example\.com &lt;b/.test(text));
        assert.ok(/\\\{_sys\.user\.email\\\}/.test(text), 'the browser takes the backslashes off');
    });
});

test('_sys.user cannot be set from outside', async () => {
    await withSite({ files: { 'who.html': page('[{_sys.user.role}]') } }, async ({ browser }) => {
        for (const url of ['/who.html?_sys.user.role=admin', '/who.html?_sys[user][role]=admin', '/who.html?role=admin']) assert.match((await browser().go(url)).text, /\[\]/);
    });
});

test('the built-in login page: for members on a page of members, for the administrator else', async () => {
    const files = { 'admin.html': page('x', { head: ADMIN }), 'en.html': page('EN-SECRET', { head: USER, lang: 'en' }) };
    const open = async ({ dir, browser }) => { fs.rmSync(path.join(dir, 'login.html')); return browser(); };
    await withSite({ files }, async (site) => {
        const b = await open(site);
        const asked = await b.go('/member.html');
        assert.strictEqual(asked.status, 401);
        assert.match(asked.text, /<html lang="ja">[\s\S]*name="email"/);
        assert.match((await b.go('/en.html')).text, /<html lang="en">[\s\S]*Email address/);
        assert.ok(!(await b.go('/admin.html')).text.includes('name="email"'));
        await b.register();
        await b.post('/_sys/auth/logout');
        const wrong = await b.login({ next: '/member.html', password: 'wrong wrong' }, { from: '/member.html' });
        assert.strictEqual(wrong.page, '/member.html');
        assert.match((await b.go(wrong.location)).text, /メールアドレスかパスワードが違います。/);
        assert.strictEqual((await b.login({ next: '/member.html' }, { from: '/member.html' })).location, '/member.html');
        assert.ok(await isMember(b));
    });
    await withSite({ members: '' }, async (site) => assert.ok(!(await (await open(site)).go('/member.html')).text.includes('name="email"')));
});

const CONFIRM = {
    'ask.html': page('<form method="POST" action="/_sys/data/orders.json" data-t-access="user" data-t-confirm="/check.html" data-t-redirect="/thanks.html"><input name="item" maxlength="5"></form>'),
    'check.html': page('<p>[{_sys.form.item}]</p><form method="POST" action="/_sys/data/orders.json?_confirm=1"><button>ok</button></form>')
};
test('the confirmation page: only for the member who sent it', async () => {
    await withSite({ files: CONFIRM }, async ({ browser, records, save }) => {
        const b = browser(), send = () => b.post('/_sys/data/orders.json', { item: 'ITEM', 'data-t-confirm': '/check.html', 'data-t-redirect': '/thanks.html' }, { from: '/ask.html' });
        const finish = () => b.post('/_sys/data/orders.json?_confirm=1', {}, { from: '/check.html' });
        await b.register();
        const asked = await send();
        assert.strictEqual(asked.page, '/check.html');
        assert.match((await b.go('/check.html')).text, /ITEM/);
        const key = b.cookies.get('__bracify_confirm');

        // Another member in the same browser
        await b.register({ email: 'other@example.com' });
        assert.ok(b.cookies.has('__bracify_confirm'));
        assert.ok(!(await b.go('/check.html')).text.includes('ITEM'));
        assert.strictEqual((await finish()).query.error, '送るには、会員としてログインしてください。');
        // Logged out
        await b.post('/_sys/auth/logout');
        assert.ok(!(await b.go('/check.html')).text.includes('ITEM'));
        assert.ok((await finish()).query.error);
        assert.strictEqual((await records('orders')).length, 0);
        // The member again: the input is still there
        await b.login();
        b.cookies.set('__bracify_confirm', key);
        assert.match((await b.go('/check.html')).text, /ITEM/);
        save({ members: undefined });
        assert.match((await finish()).query.error, /管理者/);
        save({});
        assert.strictEqual((await finish()).query.error, undefined);
        assert.strictEqual((await records('orders')).length, 1);
        save({});
        await send();
        save({ publicMaxRecords: 1 });
        assert.ok((await finish()).query.error, 'the limit is judged again');
        assert.strictEqual((await records('orders')).length, 1);
    });
});

test('what a member entered is shown again to that member only', async () => {
    await withSite({ files: CONFIRM }, async ({ browser }) => {
        const b = browser(), log = (email) => b.login({ email }, { ts: false });
        await browser().register({ email: 'other@example.com' });
        await b.register();
        const refused = await b.post('/_sys/data/orders.json', { item: 'TOO-LONG' }, { from: '/ask.html' });
        assert.ok(refused.query.error);
        await log('other@example.com');
        assert.ok(!(await b.go('/ask.html')).text.includes('TOO-LONG'));
        await log('taro@example.com');
        assert.match((await b.go('/ask.html')).text, /TOO-LONG/);
    });
});

test('dev mode: pages and forms of members work without a login, with a warning', async () => {
    await withSite({ dev: true }, async ({ browser, records, logs }) => {
        const b = browser();
        assert.ok(await isMember(b));
        assert.ok(logs.some(l => /\[Access\] WARNING: .*member\.html is protected/.test(l)));
        await b.post('/_sys/data/reservations.json', { date: '2026-05-01' }, { from: '/reserve.html' });
        assert.strictEqual((await records('reservations')).length, 1);
        assert.ok(logs.some(l => /\[Access\] WARNING: POST to "reservations" without login/.test(l)));
        await b.register();
        assert.match((await b.go('/index.html')).text, /Taro さん/);
    });
});

test('a password in the address, by a form with the wrong method, is not in the log', async () => {
    await withSite({}, async ({ browser, logs }) => {
        const b = browser();
        const inner = encodeURIComponent('/login.html?password=IN-NEXT-1');
        for (const q of ['password=LOGGED-1&email=a', 'Password=LOGGED-2', 'pass%77ord=LOGGED-3', 'current_password=LOGGED-4&password_confirm=LOGGED-5', 'password[]=LOGGED-6', `next=${inner}`, '%zz=1&password=LOGGED-7']) {
            await b.go(`/login.html?${q}`);
            await b.go(`/missing.html?${q}`);
            await b.go(`/_sys/auth/login?${q}`);
            await b.go(`/_sys/data/x.json?${q}`);
        }
        await b.go('/_sys/members?q=SEARCHED-1');
        assert.deepStrictEqual(logs.filter(l => /LOGGED-|IN-NEXT-|SEARCHED-/.test(l)), []);
        assert.ok(logs.some(l => l.includes('email=a')));
    });
});

test('the password and its hash are in no page, no log and no data', async () => {
    await withSite({ files: { 'users.html': page('<form method="POST" action="/_sys/data/users.json" data-t-access="public"><input name="v"></form>') } }, async ({ browser, dir, logs, server, records }) => {
        const b = browser(), admin = browser(), seen = [];
        await b.register();
        await admin.admin();
        await b.post('/_sys/data/users.json', { v: 'plain data' }, { from: '/users.html' });
        assert.deepStrictEqual((await records('users')).map(r => r.v), ['plain data'], 'the data named users is ordinary data');
        for (const who of [b, admin]) for (const url of ['/', '/member.html', '/account.html', '/_sys/members', '/_sys/data/members.json', '/_sys/data/accounts.json', '/_sys/data/users.json', '/_sys/data/sessions.json', '/_sys/members/accounts.db', '/_sys/members/', '/%5fsys/members/accounts.db']) seen.push((await who.go(url)).text);
        const [{ password_hash: hash, device_secret: secret }] = await new Promise((ok, fail) => {
            const raw = new (require('sqlite3').Database)(path.join(dir, '_sys/members/accounts.db'), () => raw.all('SELECT * FROM members', (e, rows) => raw.close(() => (e ? fail(e) : ok(rows)))));
        });
        const db = require('../../server/db/index.cjs');
        const lists = JSON.stringify(await db.list());
        assert.ok(!/members|accounts|sessions/.test(lists), lists);
        const all = [...seen, ...logs, fs.readFileSync(path.join(dir, '_sys/data.db'), 'latin1')].join('\n');
        for (const word of [PASSWORD, hash, hash.slice(-20), secret]) assert.ok(!all.includes(word));
        assert.ok(server);
    });
});

test('members that cannot be read: nobody is logged in, the pages stay protected, and it is said', async () => {
    await withSite({}, async ({ browser, dir, logs }) => {
        const b = browser();
        await b.register();
        fs.rmSync(path.join(dir, '_sys/members/accounts.db'));
        fs.writeFileSync(path.join(dir, '_sys/members/accounts.db'), 'broken '.repeat(400));
        const denied = await b.go('/member.html');
        assert.deepStrictEqual([denied.status, denied.text.includes('SECRET')], [303, false]);
        assert.strictEqual((await b.go('/index.html')).status, 200);
        const text = '今は会員の機能を使えません。サイトの管理者に連絡してください。';
        assert.strictEqual((await b.login()).query.error, text);
        assert.strictEqual((await b.register({ email: 'n@example.com' })).query.error, text);
        assert.strictEqual((await b.post('/_sys/auth/account', { name: 'X' })).query.error, text);
        assert.strictEqual((await b.post('/_sys/data/reservations.json', { date: '2026-05-01' }, { from: '/index.html' })).query.error, text);
        assert.strictEqual(logs.filter(l => l.startsWith('[Members]')).length, 1);
    });
});

test('the files of the members are never served, wherever the data folder is', async () => {
    const FILES = ['accounts.db', 'accounts.db-wal', 'accounts.db-shm', 'accounts.db-journal'];
    const files = { 'store/members/note.txt': 'NOTE', 'store/accounts.txt': 'TEXT', 'inc.html': page('<div data-t-include="store/members/accounts.db"></div><i>END</i>') };
    // linked: the folder of the members is a link to another one of the project
    for (const linked of [false, true]) {
        let dataDir;
        const options = { files, prepare: (dir) => {
            dataDir = path.join(dir, 'alias');
            fs.symlinkSync(path.join(dir, 'store'), dataDir, 'junction');
            if (!linked) return;
            fs.renameSync(path.join(dir, 'store/members'), path.join(dir, 'other'));
            fs.symlinkSync(path.join(dir, 'other'), path.join(dir, 'store/members'), 'junction');
        } };
        await withSite(options, async ({ browser, dir, server }) => {
            server.dataDir = dataDir;
            const real = path.join(dir, linked ? 'other' : 'store/members');
            for (const f of FILES) fs.writeFileSync(path.join(real, f), 'MEMBERS-FILE');
            fs.symlinkSync(real, path.join(dir, 'link'), 'junction');
            const b = browser(), missing = await b.go('/store/members/none.db');
            assert.strictEqual(missing.status, 404);
            for (const folder of ['/store/members', '/alias/members', '/link', '/store/./members', '/store//members', '/STORE/Members', ...(linked ? ['/other'] : [])]) {
                for (const f of [...FILES, 'ACCOUNTS.DB', '%61ccounts.db']) {
                    const r = await b.go(`${folder}/${f}`);
                    assert.deepStrictEqual([r.status, r.text, r.headers.get('content-type')], [404, missing.text, missing.headers.get('content-type')], `${folder}/${f}`);
                }
            }
            const inc = (await b.go('/inc.html')).text;
            assert.match(inc, /END/);
            assert.doesNotMatch(inc, /MEMBERS-FILE/);
            assert.strictEqual((await b.go('/store/members/note.txt')).text, 'NOTE');
            assert.strictEqual((await b.go('/store/accounts.txt')).text, 'TEXT');
        });
    }
});

test('the form of the own account takes no value from the URL', async () => {
    const form = (id, action) => `<form id="${id}" method="post" action="${action}"><input name="name"></form>`;
    const files = { 'forms.html': page(`${form('a', '/_sys/auth/account')}<input id="out" name="name" form="a">${form('c', '/_sys/data/contacts.json')}`) };
    await withSite({ files }, async ({ browser }) => {
        const b = browser();
        await b.register();
        const { document: d } = new JSDOM((await b.go('/forms.html?name=FROM-URL')).text).window;
        assert.deepStrictEqual(['#a [name=name]', '#out', '#c [name=name]'].map(s => d.querySelector(s).value), ['', '', 'FROM-URL']);
        assert.doesNotMatch((await b.go('/account.html?name=FROM-URL')).text, /value="FROM-URL"/);
    });
});

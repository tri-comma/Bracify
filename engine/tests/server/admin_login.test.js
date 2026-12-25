import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #106: admin login and write protection (docs/ja/auth.md). Integration tests against a real EngineServer
// with { dev: false } on a temp project. The admin password is set by writing adminPasswordHash (auth.hashPassword)
// into <project>/_sys/settings.json; the Studio route is covered by admin_settings.test.js.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const sqlite3 = require('sqlite3').verbose();
const { fetchToken } = require('../helpers/protection.cjs');

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
const restoreEnv = () => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; };
delete process.env[ENV];
after(restoreEnv);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const OTHER_HASH = auth.hashPassword('another password 99');
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const JSON_H = { 'Content-Type': 'application/json', Accept: 'application/json' };

const form = (action, fields, extra = '') =>
    `<html><body><form method="POST" action="${action}" ${extra}>${fields}<button>go</button></form></body></html>`;

const PAGES = {
    'index.html': '<html><body><h1>home</h1></body></html>',
    'style.css': 'body{color:red}',
    'who.html': '<html><body><p id="r">[{_sys.user.role}]</p></body></html>',
    // private forms
    'form.html': form('/_sys/data/notes.json', '<input name="text" maxlength="20">'),
    // public create form with validation
    'contact.html': form('/_sys/data/contacts.json', '<input name="name" required maxlength="10">', 'data-t-access="public"'),
    // public update form (PUT only)
    'pubput.html': form('/_sys/data/pubput.json?_method=PUT', '<input type="hidden" name="id"><input name="v">', 'data-t-access="public"'),
    // public delete form (DELETE only)
    'pubdel.html': form('/_sys/data/pubdel.json?_method=DELETE', '<input type="hidden" name="id">', 'data-t-access="public"'),
    // any other value opens nothing
    'other.html': form('/_sys/data/other.json', '<input name="v">', 'data-t-access="other"'),
    'loose.html': form('/_sys/data/loose.json', '<input name="v">', 'data-t-access=" Public "'),
    // public form living in an included part
    '_parts/pubform.html': '<form method="POST" action="/_sys/data/partpub.json" data-t-access="public"><input name="v"></form>',
    'with-part.html': '<html><body><div data-t-include="_parts/pubform.html"></div></body></html>',
    // protected pages
    'admin.html': '<html><head><meta name="bracify-access" content="admin"><title>t</title></head><body><p>PAGE-SECRET</p></body></html>',
    'admin-upper.html': '<html><head><META NAME="Bracify-Access" CONTENT="Admin"></head><body><p>UPPER-SECRET</p></body></html>',
    '_parts/admin-layout.html': '<meta name="bracify-access" content="admin"><main data-t-content="main"></main>',
    'layout-admin.html': '<html><body data-t-include="_parts/admin-layout.html"><div data-t-content="main"><p>LAYOUT-SECRET</p></div></body></html>',
    '_parts/admin-meta.html': '<meta name="bracify-access" content="admin">',
    'part-admin.html': '<html><body><div data-t-include="_parts/admin-meta.html"></div><p>PART-SECRET</p></body></html>',
    'everyone.html': '<html><head><meta name="bracify-access" content="everyone"></head><body><p>EVERYONE-OK</p></body></html>',
};
const LOGIN = '<html><body><form method="POST" action="/_sys/auth/login"><input type="password" name="password"></form>CUSTOM-LOGIN</body></html>';

const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
};
const writeSettings = (dir, obj) => {
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify(obj));
};

// opts: { password (true = HASH, string = that hash, false = none), login (add login.html), files, server (EngineServer options),
//         startFirst (start() before setCurrentProjectPath, like start.cjs) }
async function withServer(opts, fn) {
    const { password = false, login = true, files = {}, server: serverOpts = {}, startFirst = false } = opts;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-admin-'));
    const all = { ...PAGES, ...(login ? { 'login.html': LOGIN } : {}), ...files };
    for (const [name, content] of Object.entries(all)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    // #124: public writes are rate limited per client; the limits are raised so that these tests are not about them
    writeSettings(dir, { version: 1, publicPerMinute: 100000, publicPerDay: 100000, ...(password ? { adminPasswordHash: password === true ? HASH : password } : {}) });
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev: false, publicMinMs: 0, ...serverOpts });
    let port;
    if (startFirst) { port = await server.start(); await server.setCurrentProjectPath(dir); }
    else { await server.setCurrentProjectPath(dir); port = await server.start(); }
    const base = `http://127.0.0.1:${port}`;
    try {
        await fn({ server, base, dir, logs, port });
    } finally {
        await server.stop();
        await rmDir(dir);
    }
}

const raw = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts, headers: { Connection: 'close', ...(opts.headers || {}) } });
const api = (base, entity, qs = '') => `${base}/_sys/data/${entity}.json${qs}`;
const jsonWrite = (base, entity, method, qs, body, headers = {}) => raw(api(base, entity, qs), {
    method, headers: { ...JSON_H, ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
});
const formWrite = (base, entity, qs, fields, headers = {}) => raw(api(base, entity, qs), {
    method: 'POST', headers: { ...FORM_H, ...headers }, body: new URLSearchParams({ 'data-t-redirect': '/thanks.html', ...fields }).toString()
});
// #124: anonymous writes to a public form carry the data-t-ts token SSR put into the form (valid for 24 hours, reusable)
const tsOf = (base) => fetchToken(base, '/contact.html');
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const accepted = (r, msg = '') => {
    assert.ok(r.status >= 200 && r.status < 400, `${msg} expected success, got ${r.status}`);
    assert.ok(!/[?&]error=/.test(loc(r)), `${msg} unexpected error: ${loc(r)}`);
};
const refusedJson = async (r, re, msg = '') => {
    assert.strictEqual(r.status, 401, `${msg} expected 401, got ${r.status}`);
    const body = await r.json();
    assert.ok(typeof body.error === 'string' && body.error, msg);
    if (re) assert.match(body.error, re, msg);
};
const refusedForm = (r, re, msg = '') => {
    assert.strictEqual(r.status, 303, `${msg} expected 303, got ${r.status}`);
    assert.match(loc(r), /^\/thanks\.html\?error=/, `${msg} ${loc(r)}`);
    if (re) assert.match(errOf(r), re, msg);
};

const login = (base, password = PASSWORD, fields = {}, headers = {}) => raw(`${base}/_sys/auth/login`, {
    method: 'POST', headers: { ...FORM_H, ...headers }, body: new URLSearchParams({ password, ...fields }).toString()
});
const setCookieOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(c => c.startsWith('bracify_session=')) || '';
const cookieOf = (r) => setCookieOf(r).split(';')[0];
const loggedIn = async (base) => {
    const r = await login(base);
    const c = cookieOf(r);
    assert.ok(c, `login failed: ${r.status} ${loc(r)}`);
    return { Cookie: c };
};
const get = (base, p, headers = {}) => raw(base + p, { headers });
const stateOf = (html) => {
    const m = html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s);
    assert.ok(m, 'state embedded');
    return JSON.parse(m[1]);
};

// ---------------------------------------------------------------------------------------------
// Write guard
// ---------------------------------------------------------------------------------------------
test('#106 write guard: no admin password set -> every protected write is refused', async (t) => {
    await withServer({ password: false }, async ({ base }) => {
        await t.test('JSON create/update/delete: 401 mentioning that no admin password is set; nothing stored', async () => {
            await db.save('notes', 'n1', { text: 'orig' });
            await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), /no admin password/i, 'POST');
            await refusedJson(await jsonWrite(base, 'notes', 'PUT', '?id=n1', { text: 'changed' }), /no admin password/i, 'PUT');
            await refusedJson(await jsonWrite(base, 'notes', 'DELETE', '?id=n1'), /no admin password/i, 'DELETE');
            const rows = await db.find('notes', {});
            assert.deepStrictEqual(rows.map(r => r.text), ['orig']);
        });

        await t.test('form post: 303 back with ?error= mentioning no admin password', async () => {
            const r = await formWrite(base, 'notes', '', { text: 'x' });
            refusedForm(r, /no admin password/i);
            const put = await formWrite(base, 'notes', '?_method=PUT&id=n1', { text: 'x' });
            refusedForm(put, /no admin password/i, 'PUT');
            const del = await formWrite(base, 'notes', '?_method=DELETE&id=n1', {});
            refusedForm(del, /no admin password/i, 'DELETE');
            assert.strictEqual((await db.find('notes', {})).length, 1);
        });

        await t.test('login is impossible without a password', async () => {
            const r = await login(base, PASSWORD, { 'data-t-redirect': '/login.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r), loc(r));
            assert.ok(!setCookieOf(r), 'no cookie');
            assert.match(errOf(r), /no admin password/i);
        });
    });
});

test('#106 write guard: password set, not logged in -> refused; logged in -> POST, PUT and DELETE work', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        await t.test('not logged in: 401 JSON asking to log in, ?error= for forms', async () => {
            await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), /log in/i, 'POST');
            refusedForm(await formWrite(base, 'notes', '', { text: 'x' }), /log in/i);
            assert.strictEqual((await db.find('notes', {})).length, 0);
        });

        await t.test('a bad or foreign cookie does not count', async () => {
            await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }, { Cookie: 'bracify_session=v1.9999999999.AAAA' }), null, 'forged');
            await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }, { Cookie: 'other=1' }), null, 'other cookie');
            assert.strictEqual((await db.find('notes', {})).length, 0);
        });

        await t.test('logged in: create (JSON and form), update, delete', async () => {
            const h = await loggedIn(base);
            accepted(await jsonWrite(base, 'notes', 'POST', '', { id: 'a1', text: 'one' }, h), 'JSON POST');
            accepted(await formWrite(base, 'notes', '', { id: 'a2', text: 'two' }, h), 'form POST');
            assert.deepStrictEqual((await db.find('notes', {})).map(r => r.id).sort(), ['a1', 'a2']);
            accepted(await jsonWrite(base, 'notes', 'PUT', '?id=a1', { text: 'uno' }, h), 'PUT');
            assert.strictEqual((await db.find('notes', { id: 'a1' }))[0].text, 'uno');
            accepted(await formWrite(base, 'notes', '?_method=PUT&id=a2', { text: 'dos' }, h), 'form PUT');
            assert.strictEqual((await db.find('notes', { id: 'a2' }))[0].text, 'dos');
            accepted(await jsonWrite(base, 'notes', 'DELETE', '?id=a1', undefined, h), 'DELETE');
            accepted(await formWrite(base, 'notes', '?_method=DELETE&id=a2', {}, h), 'form DELETE');
            assert.strictEqual((await db.find('notes', {})).length, 0);
        });

        await t.test('validation still applies to an admin write', async () => {
            const h = await loggedIn(base);
            const r = await jsonWrite(base, 'notes', 'POST', '', { text: 'x'.repeat(50) }, h);
            assert.strictEqual(r.status, 400);
        });
    });
});

test('#106 data-t-access="public": opens exactly the kind of that form, for that entity', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        await t.test('public create form: anonymous POST works; PUT and DELETE of the same entity are refused', async () => {
            const ts = await tsOf(base);
            accepted(await jsonWrite(base, 'contacts', 'POST', '', { id: 'c1', name: 'Ann', 'data-t-ts': ts }), 'POST');
            accepted(await formWrite(base, 'contacts', '', { name: 'Bob', 'data-t-ts': ts }), 'form POST');
            assert.strictEqual((await db.find('contacts', {})).length, 2);
            await refusedJson(await jsonWrite(base, 'contacts', 'PUT', '?id=c1', { name: 'Zed' }), null, 'PUT');
            refusedForm(await formWrite(base, 'contacts', '?_method=PUT&id=c1', { name: 'Zed' }));
            await refusedJson(await jsonWrite(base, 'contacts', 'DELETE', '?id=c1'), null, 'DELETE');
            refusedForm(await formWrite(base, 'contacts', '?_method=DELETE&id=c1', {}));
            const rows = await db.find('contacts', { id: 'c1' });
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(rows[0].name, 'Ann');
        });

        await t.test('public create does not open other entities', async () => {
            await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), null);
        });

        await t.test('public PUT form opens PUT only', async () => {
            await db.save('pubput', 'p1', { v: 'old' });
            const ts = await tsOf(base);
            accepted(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'new', 'data-t-ts': ts }), 'form PUT');
            assert.strictEqual((await db.find('pubput', { id: 'p1' }))[0].v, 'new');
            accepted(await jsonWrite(base, 'pubput', 'PUT', '?id=p1', { v: 'newer', 'data-t-ts': ts }), 'JSON PUT');
            await refusedJson(await jsonWrite(base, 'pubput', 'POST', '', { v: 'x' }), null, 'POST');
            await refusedJson(await jsonWrite(base, 'pubput', 'DELETE', '?id=p1'), null, 'DELETE');
            assert.strictEqual((await db.find('pubput', { id: 'p1' })).length, 1);
        });

        await t.test('public DELETE form opens DELETE only', async () => {
            await db.save('pubdel', 'd1', { v: 1 });
            await refusedJson(await jsonWrite(base, 'pubdel', 'POST', '', { v: 2 }), null, 'POST');
            await refusedJson(await jsonWrite(base, 'pubdel', 'PUT', '?id=d1', { v: 3 }), null, 'PUT');
            accepted(await formWrite(base, 'pubdel', '?_method=DELETE&id=d1', { 'data-t-ts': await tsOf(base) }), 'DELETE');
            assert.strictEqual((await db.find('pubdel', {})).length, 0);
        });

        await t.test('a public form in an included part counts', async () => {
            accepted(await jsonWrite(base, 'partpub', 'POST', '', { v: 'hi', 'data-t-ts': await tsOf(base) }), 'POST');
            assert.strictEqual((await db.find('partpub', {})).length, 1);
            await refusedJson(await jsonWrite(base, 'partpub', 'DELETE', '?id=zz'), null, 'DELETE');
        });

        await t.test('any value other than public (other) opens nothing; the value is trimmed and case-insensitive', async () => {
            await refusedJson(await jsonWrite(base, 'other', 'POST', '', { v: 'x' }), null, 'other');
            assert.strictEqual((await db.find('other', {})).length, 0);
            accepted(await jsonWrite(base, 'loose', 'POST', '', { v: 'x', 'data-t-ts': await tsOf(base) }), '" Public "');
        });

        await t.test('validation still applies to public writes', async () => {
            const ts = await tsOf(base);
            const json = await jsonWrite(base, 'contacts', 'POST', '', { name: 'x'.repeat(50), 'data-t-ts': ts });
            assert.strictEqual(json.status, 400, 'JSON: validation error, not 401');
            assert.ok(!/reload/i.test((await json.json()).error), 'the validation error, not the token one');
            const missing = await jsonWrite(base, 'contacts', 'POST', '', { 'data-t-ts': ts });
            assert.strictEqual(missing.status, 400, 'required field missing');
            const r = await formWrite(base, 'contacts', '', { name: 'x'.repeat(50), 'data-t-ts': ts });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r), loc(r));
            assert.ok(!/log in|admin password|reload/i.test(errOf(r)), 'the error is the validation one: ' + errOf(r));
            assert.ok(!(await db.find('contacts', {})).some(c => String(c.name).length > 10));
        });
    });
});

test('#106 public forms work with no admin password set (contact forms need no login)', async () => {
    await withServer({ password: false }, async ({ base }) => {
        accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'Ann', 'data-t-ts': await tsOf(base) }));
        await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), /no admin password/i);
    });
});

// ---------------------------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------------------------
test('#106 modes: dev (explicit and constructor default) allows writes and warns with [Access]; Studio never enforces', async (t) => {
    await t.test('{ dev: true }', async () => {
        await withServer({ password: true, server: { dev: true } }, async ({ base, logs }) => {
            accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), 'POST');
            accepted(await formWrite(base, 'notes', '', { text: 'y' }), 'form POST');
            assert.strictEqual((await db.find('notes', {})).length, 2);
            const warn = logs.filter(l => l.includes('[Access]'));
            assert.ok(warn.length >= 1, 'an [Access] warning is logged: ' + logs.join('\n'));
            assert.ok(warn.some(l => l.includes('notes')), 'it names the entity');
        });
    });

    await t.test('default constructor (no dev option) behaves as dev', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-admin-def-'));
        for (const [n, c] of Object.entries(PAGES)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), c); }
        const logs = [];
        const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3 });
        await server.setCurrentProjectPath(dir);
        const port = await server.start();
        try {
            accepted(await jsonWrite(`http://127.0.0.1:${port}`, 'notes', 'POST', '', { text: 'x' }));
            assert.ok(logs.some(l => l.includes('[Access]')), logs.join('\n'));
        } finally { await server.stop(); await rmDir(dir); }
    });

    await t.test('{ dev: true } with no password also writes', async () => {
        await withServer({ password: false, server: { dev: true } }, async ({ base }) => {
            accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }));
        });
    });

    await t.test('dev writes allowed by a public form do not warn', async () => {
        await withServer({ password: true, server: { dev: true } }, async ({ base, logs }) => {
            accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'Ann', 'data-t-ts': await tsOf(base) }));
            assert.ok(!logs.some(l => l.includes('[Access]') && l.includes('contacts')), logs.join('\n'));
        });
    });

    await t.test('the Studio server (manageProjects) never enforces', async () => {
        await withServer({ password: true, server: { manageProjects: true, dev: false } }, async ({ base }) => {
            // Its operations ask for no login, and its Data API takes no writes at all (#129)
            assert.strictEqual((await raw(`${base}/_sys/studio/projects/open`, { method: 'POST', headers: JSON_H, body: '{}' })).status, 303);
            assert.strictEqual((await jsonWrite(base, 'notes', 'POST', '', { text: 'x' })).status, 404);
            assert.strictEqual((await db.find('notes', {})).length, 0);
            // and the auth routes do not exist there
            const r = await login(base);
            assert.strictEqual(r.status, 404);
            assert.strictEqual((await raw(`${base}/_sys/auth/logout`, { method: 'POST' })).status, 404);
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Login / logout
// ---------------------------------------------------------------------------------------------
test('#106 login: wrong password goes back with ?error= and keeps ?next=', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        await t.test('Referer carries ?next=', async () => {
            const r = await login(base, 'nope nope nope', {}, { Referer: `${base}/login.html?next=%2Fadmin.html` });
            assert.strictEqual(r.status, 303);
            assert.match(loc(r), /^\/login\.html\?/);
            assert.ok(errOf(r), loc(r));
            assert.strictEqual(new URL(loc(r), 'http://x').searchParams.get('next'), '/admin.html');
            assert.ok(!setCookieOf(r), 'no cookie');
        });
        await t.test('data-t-redirect is used when there is no Referer', async () => {
            const r = await login(base, 'nope nope nope', { 'data-t-redirect': '/login.html' });
            assert.strictEqual(r.status, 303);
            assert.match(loc(r), /^\/login\.html\?error=/);
        });
        await t.test('an empty password is wrong too', async () => {
            const r = await login(base, '', { 'data-t-redirect': '/login.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r));
            assert.ok(!setCookieOf(r));
        });
    });
});

test('#106 login: right password sets the session cookie and redirects', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        await t.test('cookie attributes over plain HTTP', async () => {
            const r = await login(base);
            assert.strictEqual(r.status, 303);
            const c = setCookieOf(r);
            assert.match(c, /^bracify_session=v1\.\d+\.[A-Za-z0-9_-]+;/);
            assert.match(c, /;\s*HttpOnly/i);
            assert.match(c, /;\s*SameSite=Lax/i);
            assert.match(c, /;\s*Path=\/(;|$)/);
            assert.match(c, /;\s*Max-Age=604800/i);
            assert.ok(!/;\s*Secure/i.test(c), 'no Secure over plain HTTP: ' + c);
        });

        await t.test('redirect order: next, then data-t-redirect, then /', async () => {
            let r = await login(base, PASSWORD, { next: '/admin.html?x=1', 'data-t-redirect': '/dash.html' });
            assert.strictEqual(loc(r), '/admin.html?x=1');
            r = await login(base, PASSWORD, { 'data-t-redirect': '/dash.html' });
            assert.strictEqual(loc(r), '/dash.html');
            r = await login(base);
            assert.strictEqual(loc(r), '/');
            r = await login(base, PASSWORD, { next: '' , 'data-t-redirect': '/dash.html' });
            assert.strictEqual(loc(r), '/dash.html', 'empty next is ignored');
        });

        await t.test('next falls back to the Referer ?next=', async () => {
            const r = await login(base, PASSWORD, {}, { Referer: `${base}/login.html?next=${encodeURIComponent('/admin.html?x=1&y=2')}` });
            assert.strictEqual(loc(r), '/admin.html?x=1&y=2');
        });

        await t.test('unsafe next values are ignored', async () => {
            for (const next of ['//evil.com', 'https://evil.com', '/\\evil', '/\\\\evil.com', 'javascript:alert(1)', 'evil.com', '/a\r\nb', '/ok\\x']) {
                const r = await login(base, PASSWORD, { next, 'data-t-redirect': '/dash.html' });
                assert.strictEqual(r.status, 303, next);
                assert.strictEqual(loc(r), '/dash.html', `unsafe next ${JSON.stringify(next)} -> ${loc(r)}`);
                assert.ok(setCookieOf(r), 'still logged in');
            }
            const r = await login(base, PASSWORD, { next: '//evil.com' });
            assert.strictEqual(loc(r), '/');
        });
    });
});

test('#106 login: Secure cookie behind a trusted proxy only', async () => {
    await withServer({ password: true, server: { trustProxy: true } }, async ({ base }) => {
        const https = await login(base, PASSWORD, {}, { 'X-Forwarded-Proto': 'https' });
        assert.match(setCookieOf(https), /;\s*Secure/i, 'Secure when X-Forwarded-Proto: https comes from loopback');
        const http = await login(base);
        assert.ok(!/;\s*Secure/i.test(setCookieOf(http)));
    });
    await withServer({ password: true }, async ({ base }) => {
        const r = await login(base, PASSWORD, {}, { 'X-Forwarded-Proto': 'https' });
        assert.ok(!/;\s*Secure/i.test(setCookieOf(r)), 'forwarded headers are ignored without trustProxy');
    });
});

test('#106 login: a cross-origin login POST is refused with 403', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const r = await login(base, PASSWORD, {}, { Origin: 'http://evil.example' });
        assert.strictEqual(r.status, 403);
        assert.ok(!setCookieOf(r));
        const ok = await login(base, PASSWORD, {}, { Origin: base });
        assert.strictEqual(ok.status, 303);
        assert.ok(setCookieOf(ok), 'same origin works');
    });
});

test('#106 logout: clears the cookie and redirects (also when not logged in)', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const h = await loggedIn(base);
        const r = await raw(`${base}/_sys/auth/logout`, {
            method: 'POST', headers: { ...FORM_H, ...h }, body: new URLSearchParams({ 'data-t-redirect': '/bye.html' }).toString()
        });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), '/bye.html');
        const c = setCookieOf(r);
        assert.match(c, /^bracify_session=;?/, c);
        assert.match(c, /Max-Age=0/i);

        const plain = await raw(`${base}/_sys/auth/logout`, { method: 'POST', headers: FORM_H, body: '' });
        assert.strictEqual(plain.status, 303);
        assert.strictEqual(loc(plain), '/');
        const unsafe = await raw(`${base}/_sys/auth/logout`, {
            method: 'POST', headers: FORM_H, body: new URLSearchParams({ 'data-t-redirect': '//evil.com' }).toString()
        });
        assert.ok(!/evil\.com/.test(loc(unsafe)), loc(unsafe));
    });
});

test('#106 changing the password invalidates existing sessions', async () => {
    await withServer({ password: true }, async ({ base, dir }) => {
        const h = await loggedIn(base);
        assert.strictEqual((await get(base, '/admin.html', h)).status, 200);
        accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }, h));

        await sleep(60);
        writeSettings(dir, { version: 1, adminPasswordHash: OTHER_HASH });
        assert.strictEqual((await get(base, '/admin.html', h)).status, 303, 'old cookie no longer opens the page');
        await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'y' }, h), null, 'old cookie no longer writes');

        // the new password works, the old one does not
        assert.ok(!cookieOf(await login(base, PASSWORD)), 'old password refused');
        const fresh = await login(base, 'another password 99');
        assert.ok(cookieOf(fresh), 'new password accepted');

        // removing the password invalidates the new session as well
        await sleep(60);
        writeSettings(dir, { version: 1 });
        await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'z' }, { Cookie: cookieOf(fresh) }), /no admin password/i);
    });
});

test('#106 BRACIFY_ADMIN_PASSWORD overrides the file; a value shorter than 8 characters is ignored', async (t) => {
    try {
        await t.test('env password works and beats the file password', async () => {
            process.env[ENV] = 'env-secret-1';
            await withServer({ password: true }, async ({ base }) => {
                assert.ok(!cookieOf(await login(base, PASSWORD)), 'the file password is overridden');
                const r = await login(base, 'env-secret-1');
                assert.ok(cookieOf(r), 'env password logs in');
                accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }, { Cookie: cookieOf(r) }));
            });
        });
        await t.test('env password works with no file password', async () => {
            process.env[ENV] = 'env-secret-1';
            await withServer({ password: false }, async ({ base }) => {
                const r = await login(base, 'env-secret-1');
                assert.ok(cookieOf(r));
            });
        });
        await t.test('too short: ignored (the file password stays in force; without one, writes stay refused)', async () => {
            process.env[ENV] = 'short';
            await withServer({ password: true }, async ({ base }) => {
                assert.ok(!cookieOf(await login(base, 'short')), 'short env password is not a credential');
                assert.ok(cookieOf(await login(base, PASSWORD)), 'file password still works');
            });
            await withServer({ password: false }, async ({ base }) => {
                assert.ok(!cookieOf(await login(base, 'short')));
                await refusedJson(await jsonWrite(base, 'notes', 'POST', '', { text: 'x' }), /no admin password/i);
            });
        });
    } finally { restoreEnv(); delete process.env[ENV]; }
});

// ---------------------------------------------------------------------------------------------
// Page protection
// ---------------------------------------------------------------------------------------------
test('#106 page protection: <meta name="bracify-access" content="admin">', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        const cases = {
            'in the page': ['/admin.html', 'PAGE-SECRET'],
            'case-insensitive name and content': ['/admin-upper.html', 'UPPER-SECRET'],
            'only in a layout': ['/layout-admin.html', 'LAYOUT-SECRET'],
            'only in an included part': ['/part-admin.html', 'PART-SECRET'],
        };
        for (const [label, [p, secret]] of Object.entries(cases)) {
            await t.test(`${label}: anonymous -> 303 to login.html?next=..., no content`, async () => {
                const r = await get(base, p + '?x=1&y=2');
                assert.strictEqual(r.status, 303);
                assert.strictEqual(loc(r), `/login.html?next=${encodeURIComponent(p + '?x=1&y=2')}`);
                assert.ok(!(await r.text()).includes(secret), 'content must not be sent');
            });
            await t.test(`${label}: logged in -> rendered with Cache-Control no-store`, async () => {
                const h = await loggedIn(base);
                const r = await get(base, p, h);
                assert.strictEqual(r.status, 200);
                assert.ok((await r.text()).includes(secret));
                assert.match(r.headers.get('cache-control') || '', /no-store/i);
            });
        }

        await t.test('a path without a query', async () => {
            const r = await get(base, '/admin.html');
            assert.strictEqual(loc(r), '/login.html?next=%2Fadmin.html');
        });

        await t.test('another meta value or an unprotected page is untouched', async () => {
            const r = await get(base, '/everyone.html');
            assert.strictEqual(r.status, 200);
            assert.ok((await r.text()).includes('EVERYONE-OK'));
            assert.strictEqual((await get(base, '/index.html')).status, 200);
        });

        await t.test('login then follow next: the whole flow ends on the protected page', async () => {
            const first = await get(base, '/admin.html?x=1');
            const next = new URL(loc(first), base).searchParams.get('next');
            const r = await login(base, PASSWORD, { next });
            assert.strictEqual(loc(r), '/admin.html?x=1');
            const page = await get(base, loc(r), { Cookie: cookieOf(r) });
            assert.strictEqual(page.status, 200);
            assert.ok((await page.text()).includes('PAGE-SECRET'));
        });

        await t.test('static files are not protected', async () => {
            const r = await get(base, '/style.css');
            assert.strictEqual(r.status, 200);
            assert.ok((await r.text()).includes('color:red'));
        });

        await t.test('the login page itself is served', async () => {
            const r = await get(base, '/login.html');
            assert.strictEqual(r.status, 200);
            assert.ok((await r.text()).includes('CUSTOM-LOGIN'));
        });
    });
});

test('#106 page protection: without login.html the built-in login page is served with 401', async (t) => {
    await withServer({ password: true, login: false }, async ({ base }) => {
        await t.test('401, no-store, a form posting to /_sys/auth/login, no protected content', async () => {
            const r = await get(base, '/admin.html?x=1&y=2');
            assert.strictEqual(r.status, 401);
            assert.match(r.headers.get('cache-control') || '', /no-store/i);
            const html = await r.text();
            assert.ok(!html.includes('PAGE-SECRET'));
            assert.match(html, /<form\b[^>]*method="POST"[^>]*action="\/_sys\/auth\/login"|<form\b[^>]*action="\/_sys\/auth\/login"[^>]*method="POST"/i);
            assert.match(html, /<input\b[^>]*type="password"[^>]*>/i);
            assert.ok(/<input\b[^>]*name="password"[^>]*>/i.test(html));
            const next = (html.match(/<input\b[^>]*>/gi) || []).find(i => /name="next"/.test(i));
            assert.ok(next && /\/admin\.html/.test(next), 'hidden next holds the original path: ' + next);
            assert.ok(!/<script\b/i.test(html), 'no JS');
        });
        await t.test('the ?error= message is shown, escaped', async () => {
            const shown = await (await get(base, '/admin.html?error=Wrong%20password.')).text();
            assert.ok(shown.includes('Wrong password.'));
            const xss = await (await get(base, '/admin.html?error=' + encodeURIComponent('<script>alert(1)</script>'))).text();
            assert.ok(!xss.includes('<script>alert(1)</script>'), 'escaped');
        });
        await t.test('logging in from the built-in page lands on the protected page', async () => {
            const r = await login(base, PASSWORD, { next: '/admin.html' });
            assert.strictEqual(loc(r), '/admin.html');
            const page = await get(base, '/admin.html', { Cookie: cookieOf(r) });
            assert.strictEqual(page.status, 200);
            assert.ok((await page.text()).includes('PAGE-SECRET'));
        });
        await t.test('a failed login returns to the built-in page with the error', async () => {
            const r = await login(base, 'wrong wrong wrong', { next: '/admin.html' }, { Referer: `${base}/admin.html` });
            assert.strictEqual(r.status, 303);
            assert.match(loc(r), /^\/admin\.html\?/);
            assert.ok(errOf(r));
        });
    });
});

test('#106 page protection: /login.html is never protected, even with the meta in a shared layout', async () => {
    const files = {
        'login.html': '<html><body data-t-include="_parts/admin-layout.html"><div data-t-content="main"><p>LOGIN-IN-LAYOUT</p></div></body></html>'
    };
    await withServer({ password: true, files }, async ({ base }) => {
        const r = await get(base, '/login.html');
        assert.strictEqual(r.status, 200, 'no redirect loop');
        assert.ok((await r.text()).includes('LOGIN-IN-LAYOUT'));
        assert.strictEqual((await get(base, '/layout-admin.html')).status, 303);
    });
});

test('#106 page protection: no password set -> still protected (login page shown, cannot log in)', async () => {
    await withServer({ password: false, login: false }, async ({ base }) => {
        const r = await get(base, '/admin.html');
        assert.strictEqual(r.status, 401);
        assert.ok(!(await r.text()).includes('PAGE-SECRET'));
    });
});

test('#106 page protection: dev mode renders protected pages without login', async () => {
    await withServer({ password: true, server: { dev: true } }, async ({ base }) => {
        const r = await get(base, '/admin.html');
        assert.strictEqual(r.status, 200);
        assert.ok((await r.text()).includes('PAGE-SECRET'));
        assert.strictEqual((await get(base, '/layout-admin.html')).status, 200);
    });
});

// ---------------------------------------------------------------------------------------------
// _sys.user
// ---------------------------------------------------------------------------------------------
test('#106 {_sys.user.role}: admin when logged in, empty otherwise; hydration state carries user', async (t) => {
    await withServer({ password: true }, async ({ base }) => {
        await t.test('anonymous', async () => {
            const html = await (await get(base, '/who.html')).text();
            assert.ok(html.includes('<p id="r">[]</p>'), html.slice(0, 400));
            const sys = stateOf(html).sys;
            assert.ok(sys.user, 'sys.user present in the state');
            assert.ok(!sys.user.role);
        });
        await t.test('logged in', async () => {
            const h = await loggedIn(base);
            const html = await (await get(base, '/who.html', h)).text();
            assert.ok(html.includes('<p id="r">[admin]</p>'), html.slice(0, 400));
            assert.strictEqual(stateOf(html).sys.user.role, 'admin');
        });
        await t.test('after logout', async () => {
            const html = await (await get(base, '/who.html', { Cookie: 'bracify_session=' })).text();
            assert.ok(html.includes('<p id="r">[]</p>'));
        });
    });
    await withServer({ password: true, server: { dev: true } }, async ({ base }) => {
        // login and the role work the same in dev mode
        const r = await login(base);
        assert.ok(cookieOf(r));
        const html = await (await get(base, '/who.html', { Cookie: cookieOf(r) })).text();
        assert.ok(html.includes('<p id="r">[admin]</p>'));
        assert.ok((await (await get(base, '/who.html')).text()).includes('<p id="r">[]</p>'));
    });
});

// ---------------------------------------------------------------------------------------------
// Studio-only routes
// ---------------------------------------------------------------------------------------------
test('#129 /_sys/api/open-project and close-project are gone everywhere, the project list routes are on the Studio server only', async (t) => {
    const probe = async (base) => {
        const out = {};
        for (const p of ['/_sys/api/close-project', '/_sys/api/open-project', '/_sys/studio/projects/open', '/_sys/studio/projects/remove']) {
            out[p.split('/').slice(2).join('/')] = (await raw(`${base}${p}`, { method: 'POST', headers: JSON_H, body: JSON.stringify({ path: os.tmpdir() }) })).status;
        }
        return { ...out, still: (await get(base, '/index.html')).status };
    };
    const gone = { 'api/close-project': 404, 'api/open-project': 404, still: 200 };
    for (const [name, options] of [['production', undefined], ['dev', { dev: true }]]) {
        await t.test(`${name} project server: 404, project stays served`, async () => {
            await withServer({ password: true, ...(options ? { server: options } : {}) }, async ({ base, server }) => {
                assert.deepStrictEqual(await probe(base), { ...gone, 'studio/projects/open': 404, 'studio/projects/remove': 404 });
                assert.ok(server.currentProjectPath);
            });
        });
    }
    await t.test('Studio (manageProjects) server', async () => {
        await withServer({ password: true, server: { manageProjects: true } }, async ({ base, server }) => {
            assert.deepStrictEqual(await probe(base), { ...gone, 'studio/projects/open': 303, 'studio/projects/remove': 303 });
            assert.ok(server.currentProjectPath);
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Startup warning
// ---------------------------------------------------------------------------------------------
test('#106 startup: a production start with no admin password logs a warning; with one, it does not', async () => {
    // start.cjs order: start() first, then setCurrentProjectPath()
    await withServer({ password: false, startFirst: true }, async ({ logs }) => {
        assert.ok(logs.some(l => /admin password/i.test(l) && /\[Access\]|warn/i.test(l)), 'warning logged: ' + logs.join('\n'));
    });
    await withServer({ password: true, startFirst: true }, async ({ logs }) => {
        assert.ok(!logs.some(l => /no admin password/i.test(l) || (l.includes('[Access]') && /password/i.test(l))), 'no warning: ' + logs.join('\n'));
    });
    await withServer({ password: false, startFirst: true, server: { dev: true } }, async ({ logs }) => {
        assert.ok(!logs.some(l => /admin password/i.test(l) && /warn/i.test(l) && !l.includes('[Access]')), 'dev start: not the production warning');
    });
});

// ---------------------------------------------------------------------------------------------
// Rate limit (last: the limiter may be shared by every server of this process, so it uses its own client address)
// ---------------------------------------------------------------------------------------------
test('#106 rate limit: 10 failures block the address, even for the right password', async () => {
    await withServer({ password: true, server: { trustProxy: true } }, async ({ base }) => {
        const xff = { 'X-Forwarded-For': '203.0.113.77' };
        for (let i = 1; i <= 10; i++) {
            const r = await login(base, 'wrong wrong ' + i, { 'data-t-redirect': '/login.html' }, xff);
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r), `failure ${i}`);
        }
        const blocked = await login(base, PASSWORD, { 'data-t-redirect': '/login.html' }, xff);
        assert.strictEqual(blocked.status, 303);
        assert.ok(errOf(blocked), 'right password refused while blocked');
        assert.match(errOf(blocked), /too many/i);
        assert.ok(!setCookieOf(blocked), 'no cookie while blocked');

        // another address is not affected
        const other = await login(base, PASSWORD, {}, { 'X-Forwarded-For': '203.0.113.78' });
        assert.ok(setCookieOf(other), 'other address logs in');
    });
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #106 follow-up (review): clean ?next= after a failed login, async scrypt and the password length cap, rate-limit key
// and eviction, session.key next to a .gitignore.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const auth = require('../../server/auth.cjs');
const settings = require('../../server/settings.cjs');
const sqlite3 = require('sqlite3').verbose();

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const PASSWORD = 'correct horse battery';
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-follow-'));
after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { } });
let seq = 0;

// ---- unit ----
test('session.key: a .gitignore listing it is created next to it, an existing .gitignore is never modified', () => {
    const d1 = path.join(tmpRoot, 'k' + (++seq));
    auth.loadSessionKey(d1);
    assert.deepStrictEqual(fs.readFileSync(path.join(d1, '.gitignore'), 'utf8').trim().split(/\r?\n/).sort(), ['data.db', 'data.db-journal', 'data.db-shm', 'data.db-wal', 'feeds/', 'protection.json', 'secrets.json', 'session.key', 'uploads/']);
    const d2 = path.join(tmpRoot, 'k' + (++seq));
    fs.mkdirSync(d2, { recursive: true });
    fs.writeFileSync(path.join(d2, '.gitignore'), 'mine\n');
    auth.loadSessionKey(d2);
    assert.strictEqual(fs.readFileSync(path.join(d2, '.gitignore'), 'utf8'), 'mine\n');
});

test('async scrypt twins agree with the sync functions; over-long passwords never reach scrypt', async () => {
    const h = await auth.hashPasswordAsync('correct horse');
    assert.match(h, /^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
    assert.strictEqual(auth.verifyPassword('correct horse', h), true);
    assert.strictEqual(await auth.verifyPasswordAsync('correct horse', h), true);
    assert.strictEqual(await auth.verifyPasswordAsync('correct horsE', h), false);
    for (const bad of ['', null, 'scrypt$1073741824$8$1$AAAA$AAAA', undefined]) assert.strictEqual(await auth.verifyPasswordAsync('x', bad), false);
    assert.strictEqual(await auth.verifyPasswordAsync(undefined, h), false);
    const long = 'a'.repeat(auth.MAX_PASSWORD + 1);
    const hl = auth.hashPassword(long);
    assert.strictEqual(auth.verifyPassword(long, hl), false);
    assert.strictEqual(await auth.verifyPasswordAsync(long, hl), false);
    const max = 'b'.repeat(auth.MAX_PASSWORD);
    assert.strictEqual(await auth.verifyPasswordAsync(max, await auth.hashPasswordAsync(max)), true);
});

test('clientKey: IPv4 in full (also IPv4-mapped), IPv6 by its /64 prefix', () => {
    assert.strictEqual(auth.clientKey('203.0.113.7'), '203.0.113.7');
    assert.strictEqual(auth.clientKey('::ffff:203.0.113.7'), '203.0.113.7');
    assert.strictEqual(auth.clientKey('2001:db8:1:2::1'), auth.clientKey('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    assert.strictEqual(auth.clientKey('2001:DB8:1:2::1'), auth.clientKey('2001:db8:1:2::2'));
    assert.notStrictEqual(auth.clientKey('2001:db8:1:2::1'), auth.clientKey('2001:db8:1:3::1'));
    assert.notStrictEqual(auth.clientKey('203.0.113.7'), auth.clientKey('203.0.113.8'));
    assert.ok(auth.clientKey('::1'));
    assert.strictEqual(auth.clientKey(undefined), '');
});

test('rate limiter eviction: expired first, then the oldest non-blocked; an active block is never evicted; full of blocks refuses', () => {
    let t = 1000;
    const lim = auth.createRateLimiter({ now: () => t, maxEntries: 3 });
    for (let i = 0; i < 10; i++) lim.recordFailure('blocked');
    lim.recordFailure('b'); lim.recordFailure('c');
    assert.ok(lim.isBlocked('blocked'));
    lim.recordFailure('d'); // full: the oldest non-blocked (b) goes, the block stays
    assert.ok(lim.isBlocked('blocked'), 'block kept');
    for (let i = 0; i < 10; i++) lim.recordFailure('d');
    assert.ok(lim.isBlocked('d'));
    // now two blocks and one more entry; a new key evicts the plain one, then a further new key is refused
    lim.recordFailure('e');
    for (let i = 0; i < 9; i++) lim.recordFailure('e');
    assert.ok(lim.isBlocked('e'));
    assert.doesNotThrow(() => lim.recordFailure('f'));
    assert.ok(!lim.isBlocked('f'));
    for (let i = 0; i < 20; i++) lim.recordFailure('f');
    assert.ok(!lim.isBlocked('f'), 'refused to add while every slot is an active block');
    assert.ok(lim.isBlocked('blocked') && lim.isBlocked('d') && lim.isBlocked('e'));
    t += 16 * 60 * 1000; // blocks expire: slots free up
    lim.recordFailure('f');
    for (let i = 0; i < 9; i++) lim.recordFailure('f');
    assert.ok(lim.isBlocked('f'));
});

// ---- server ----
async function withServer(opts, fn) {
    const { files = {}, password = true, server: serverOpts = {} } = opts;
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'p'));
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    if (password) {
        fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
        fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, adminPasswordHash: auth.hashPassword(PASSWORD) }));
    }
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev: false, ...serverOpts });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    try { await fn({ base: `http://127.0.0.1:${port}`, dir, logs, server }); } finally { await server.stop(); }
}
const raw = (url, o = {}) => fetch(url, { redirect: 'manual', ...o, headers: { Connection: 'close', ...(o.headers || {}) } });
const login = (base, password, fields = {}, headers = {}) => raw(`${base}/_sys/auth/login`, {
    method: 'POST', headers: { ...FORM_H, ...headers }, body: new URLSearchParams({ password, ...fields }).toString()
});
const loc = (r) => r.headers.get('location') || '';
const cookieOf = (r) => (r.headers.getSetCookie().find(c => c.startsWith('bracify_session=')) || '').split(';')[0];
const ADMIN = '<html><head><meta name="bracify-access" content="admin"></head><body><p>SECRET</p></body></html>';
const LOGIN = '<html><body><form method="POST" action="/_sys/auth/login"></form>LOGIN</body></html>';
const nextOf = (u) => new URL(u, 'http://x').searchParams.get('next');

test('built-in login page: the error never ends up in next, through a failed and a successful login', async () => {
    await withServer({ files: { 'admin.html': ADMIN } }, async ({ base }) => {
        const wrong = await login(base, 'nope nope nope', { next: '/admin.html?a=1' }, { Referer: `${base}/admin.html?a=1` });
        assert.strictEqual(wrong.status, 303);
        assert.match(loc(wrong), /^\/admin\.html\?a=1&error=/);
        // following it shows the built-in page: error shown, hidden next is clean
        const page = await raw(base + loc(wrong));
        assert.strictEqual(page.status, 401);
        const html = await page.text();
        assert.ok(html.includes('Wrong password.'));
        const nextInput = html.match(/<input\b[^>]*name="next"[^>]*>/)[0];
        assert.ok(/value="\/admin\.html\?a=1"/.test(nextInput), nextInput);
        assert.ok(!/error/.test(nextInput));
        const ok = await login(base, PASSWORD, { next: '/admin.html?a=1' });
        assert.strictEqual(loc(ok), '/admin.html?a=1');
        // a next that already carries an error is cleaned
        const dirty = await login(base, PASSWORD, { next: '/admin.html?error=Wrong%20password.&a=1' });
        assert.strictEqual(loc(dirty), '/admin.html?a=1');
        const dirty2 = await login(base, PASSWORD, { next: '/admin.html?a=1&error=x' });
        assert.strictEqual(loc(dirty2), '/admin.html?a=1');
    });
});

test('login.html present: a failed login goes to login.html?next=...&error=..., not to the page the SPA left in the address bar', async () => {
    await withServer({ files: { 'admin.html': ADMIN, 'login.html': LOGIN, 'other.html': '<p>o</p>' } }, async ({ base }) => {
        // SPA case: the address bar still says /other.html (Referer) while next says where the visitor wanted to go
        const wrong = await login(base, 'nope nope nope', { next: '/admin.html' }, { Referer: `${base}/other.html` });
        assert.strictEqual(wrong.status, 303);
        assert.match(loc(wrong), /^\/login\.html\?next=%2Fadmin\.html&error=/);
        assert.strictEqual(nextOf(loc(wrong)), '/admin.html');
        // next only in the Referer's query
        const viaReferer = await login(base, 'nope nope nope', {}, { Referer: `${base}/login.html?next=%2Fadmin.html%3Fa%3D1&error=Wrong%20password.` });
        assert.strictEqual(nextOf(loc(viaReferer)), '/admin.html?a=1');
        assert.strictEqual(new URL(loc(viaReferer), 'http://x').searchParams.getAll('error').length, 1);
        // without a next the old behaviour stays
        const plain = await login(base, 'nope nope nope', { 'data-t-redirect': '/login.html' });
        assert.match(loc(plain), /^\/login\.html\?error=/);
        // the redirect to login.html of a protected page never carries an error
        const denied = await raw(base + '/admin.html?error=Wrong%20password.&b=2');
        assert.strictEqual(loc(denied), '/login.html?next=' + encodeURIComponent('/admin.html?b=2'));
    });
});

test('passwords longer than 1024 characters: wrong at login (no scrypt), refused when saving, ignored from the env', async () => {
    await withServer({ files: { 'admin.html': ADMIN } }, async ({ base }) => {
        const r = await login(base, 'a'.repeat(1025), { 'data-t-redirect': '/login.html' });
        assert.strictEqual(r.status, 303);
        assert.ok(!cookieOf(r));
        assert.match(new URL(loc(r), 'http://x').searchParams.get('error'), /wrong password/i);
    });
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'save'));
    assert.throws(() => settings.save(dir, { adminPassword: 'a'.repeat(1025) }), /at most 1024 characters/);
    assert.ok(!fs.existsSync(path.join(dir, '_sys', 'settings.json')), 'nothing saved');
    settings.save(dir, { adminPassword: 'a'.repeat(1024) });
    assert.ok(settings.adminCredential(dir));
    const logs = [];
    settings.setLogger((m) => logs.push(m));
    try {
        process.env[ENV] = 'x'.repeat(1025);
        const empty = fs.mkdtempSync(path.join(tmpRoot, 'env'));
        assert.strictEqual(settings.adminCredential(empty), null);
        assert.ok(logs.some(m => /1024/.test(m)), 'warned');
        assert.ok(!logs.some(m => m.includes('x'.repeat(50))), 'the value is never logged');
    } finally { delete process.env[ENV]; settings.setLogger(console.warn); }
});

test('rate limit: IPv6 clients of one /64 share a counter', async () => {
    await withServer({ server: { trustProxy: true } }, async ({ base }) => {
        for (let i = 0; i < 10; i++) await login(base, 'wrong ' + i, { 'data-t-redirect': '/login.html' }, { 'X-Forwarded-For': `2001:db8:77:88::${i + 1}` });
        const same = await login(base, PASSWORD, { 'data-t-redirect': '/login.html' }, { 'X-Forwarded-For': '2001:db8:77:88:aaaa::9' });
        assert.ok(!cookieOf(same), 'same /64 is blocked');
        const other = await login(base, PASSWORD, {}, { 'X-Forwarded-For': '2001:db8:77:99::1' });
        assert.ok(cookieOf(other), 'another /64 is not');
    });
});

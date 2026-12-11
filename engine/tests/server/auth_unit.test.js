import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #106: unit tests of engine/server/auth.cjs (docs/ja/auth.md, internal design: password hash, session key,
// signed cookie value, rate limiter).
//
// Seams fixed by these tests (the design brief names only hashPassword / verifyPassword / MIN_PASSWORD / loadSessionKey):
//   auth.COOKIE_NAME                                   'bracify_session'
//   auth.signSession(sessionKey, credentialId, expiresUnixSeconds) -> 'v1.<expires>.<sigBase64url>'
//   auth.verifySession(sessionKey, credentialId, value, nowMs = Date.now()) -> boolean (never throws)
//   auth.createRateLimiter({ now: () => ms })          -> { isBlocked(key), recordFailure(key), reset(key) }
//       now() is the injected clock; defaults: 10 failures within 15 minutes block the key until firstFailure + 15 min.
// sessionKey is whatever loadSessionKey() returns (Buffer or hex string); the tests only pass it back unchanged.

const require = createRequire(import.meta.url);
const auth = require('../../server/auth.cjs');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-auth-unit-'));
let seq = 0;
const freshDir = () => path.join(tmpRoot, 'd' + (++seq), 'nested');
const hexOf = (k) => (Buffer.isBuffer(k) ? k.toString('hex') : String(k));

test('hashPassword: format scrypt$16384$8$1$<salt>$<hash> with a 16-byte salt and a 32-byte key', () => {
    const h = auth.hashPassword('correct horse');
    const parts = h.split('$');
    assert.strictEqual(parts.length, 6, h);
    assert.deepStrictEqual(parts.slice(0, 4), ['scrypt', '16384', '8', '1']);
    assert.strictEqual(Buffer.from(parts[4], 'base64').length, 16, 'salt');
    assert.strictEqual(Buffer.from(parts[5], 'base64').length, 32, 'key');
    assert.ok(!h.includes('correct horse'));
});

test('hashPassword: random salt, so the same password hashes differently each time', () => {
    const a = auth.hashPassword('same password'), b = auth.hashPassword('same password');
    assert.notStrictEqual(a, b);
    assert.notStrictEqual(a.split('$')[4], b.split('$')[4]);
});

test('MIN_PASSWORD is 8', () => {
    assert.strictEqual(auth.MIN_PASSWORD, 8);
});

test('verifyPassword: true for the right password, false otherwise', () => {
    const h = auth.hashPassword('correct horse');
    assert.strictEqual(auth.verifyPassword('correct horse', h), true);
    assert.strictEqual(auth.verifyPassword('correct horsE', h), false);
    assert.strictEqual(auth.verifyPassword('', h), false);
    assert.strictEqual(auth.verifyPassword('correct horse ', h), false);
    const jp = auth.hashPassword('パスワードです12345');
    assert.strictEqual(auth.verifyPassword('パスワードです12345', jp), true);
    assert.strictEqual(auth.verifyPassword('パスワードです1234', jp), false);
});

test('verifyPassword: a malformed stored value is false and never throws', () => {
    const goodSalt = Buffer.alloc(16, 1).toString('base64'), goodKey = Buffer.alloc(32, 2).toString('base64');
    const malformed = [
        '', null, undefined, 123, {}, [], 'plain', 'scrypt', 'scrypt$', 'scrypt$16384$8$1$$', 'scrypt$16384$8$1$AAAA',
        'scrypt$x$y$z$a$b', `scrypt$16384$8$1$${goodSalt}`, 'scrypt$16384$8$1$AAAA$AAAA', 'scrypt$16384$8$1$!!!$???',
        `bcrypt$16384$8$1$${goodSalt}$${goodKey}`, `scrypt$0$8$1$${goodSalt}$${goodKey}`, `scrypt$-1$8$1$${goodSalt}$${goodKey}`,
        `scrypt$16384$8$1$${goodSalt}$${goodKey}$extra`, `scrypt$1073741824$8$1$${goodSalt}$${goodKey}`
    ];
    for (const stored of malformed) {
        let r;
        assert.doesNotThrow(() => { r = auth.verifyPassword('anything goes', stored); }, `throws for ${JSON.stringify(stored)}`);
        assert.strictEqual(r, false, `expected false for ${JSON.stringify(stored)}`);
    }
    // A non-string candidate must not throw either
    for (const pw of [undefined, null, 5, {}]) {
        assert.doesNotThrow(() => auth.verifyPassword(pw, auth.hashPassword('abcdefgh')));
        assert.strictEqual(auth.verifyPassword(pw, auth.hashPassword('abcdefgh')), false);
    }
});

test('session key: created once as 64 hex characters in <dir>/session.key (directory created), then reused', () => {
    const dir = freshDir();
    assert.ok(!fs.existsSync(dir));
    const k1 = auth.loadSessionKey(dir);
    const file = path.join(dir, 'session.key');
    assert.ok(fs.existsSync(file), 'session.key created in the given dir');
    assert.match(fs.readFileSync(file, 'utf8').trim(), /^[0-9a-f]{64}$/);
    assert.strictEqual(hexOf(k1), fs.readFileSync(file, 'utf8').trim());
    const k2 = auth.loadSessionKey(dir);
    assert.strictEqual(hexOf(k2), hexOf(k1), 'same key on the second call');
    assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), hexOf(k1), 'file not rewritten');
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'mode 0600');
});

test('session key: an existing file is used as is; another dir gets its own key', () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
    const known = 'ab'.repeat(32);
    fs.writeFileSync(path.join(dir, 'session.key'), known + '\n');
    assert.strictEqual(hexOf(auth.loadSessionKey(dir)), known);
    const other = freshDir();
    assert.notStrictEqual(hexOf(auth.loadSessionKey(other)), known);
    assert.ok(fs.existsSync(path.join(other, 'session.key')));
});

test('session cookie: name and value format', () => {
    assert.strictEqual(auth.COOKIE_NAME, 'bracify_session');
    const key = auth.loadSessionKey(freshDir());
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const v = auth.signSession(key, 'cred-1', exp);
    assert.match(v, /^v1\.\d+\.[A-Za-z0-9_-]+$/);
    assert.strictEqual(v.split('.')[1], String(exp));
});

test('session cookie: sign then verify; tampering, expiry, other credential or key are invalid', () => {
    const key = auth.loadSessionKey(freshDir());
    const now = Date.now();
    const exp = Math.floor(now / 1000) + 3600;
    const v = auth.signSession(key, 'cred-1', exp);
    assert.strictEqual(auth.verifySession(key, 'cred-1', v, now), true);

    // tampered signature
    const [ver, e, sig] = v.split('.');
    const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    assert.strictEqual(auth.verifySession(key, 'cred-1', `${ver}.${e}.${flipped}`, now), false, 'tampered sig');
    // tampered (extended) expiry keeps the old signature
    assert.strictEqual(auth.verifySession(key, 'cred-1', `${ver}.${Number(e) + 99999}.${sig}`, now), false, 'tampered expiry');
    // version prefix
    assert.strictEqual(auth.verifySession(key, 'cred-1', `v2.${e}.${sig}`, now), false, 'unknown version');

    // expiry
    assert.strictEqual(auth.verifySession(key, 'cred-1', v, (exp + 1) * 1000), false, 'expired');
    assert.strictEqual(auth.verifySession(key, 'cred-1', v, (exp - 1) * 1000), true, 'one second before the end');
    const past = auth.signSession(key, 'cred-1', Math.floor(now / 1000) - 10);
    assert.strictEqual(auth.verifySession(key, 'cred-1', past, now), false, 'signed in the past');

    // a different credential (changed or removed password) or key means invalid
    assert.strictEqual(auth.verifySession(key, 'cred-2', v, now), false, 'different credential');
    assert.strictEqual(auth.verifySession(auth.loadSessionKey(freshDir()), 'cred-1', v, now), false, 'different key');
});

test('session cookie: garbage values are invalid and never throw', () => {
    const key = auth.loadSessionKey(freshDir());
    for (const v of ['', 'v1', 'v1..', 'v1.abc.def', 'v1.1.', '...', 'x'.repeat(5000), null, undefined, 42, {}, 'v1.9999999999999.@@@@']) {
        let r;
        assert.doesNotThrow(() => { r = auth.verifySession(key, 'cred-1', v, Date.now()); }, JSON.stringify(v));
        assert.strictEqual(r, false, JSON.stringify(v));
    }
});

test('rate limiter: the 10th failure blocks, the block ends 15 minutes after the first failure', () => {
    let t = 1_000_000;
    const lim = auth.createRateLimiter({ now: () => t });
    const ip = '203.0.113.7';
    assert.ok(!lim.isBlocked(ip));
    for (let i = 1; i <= 9; i++) {
        lim.recordFailure(ip);
        assert.ok(!lim.isBlocked(ip), `not blocked after ${i} failures`);
        t += 1000;
    }
    lim.recordFailure(ip);
    assert.ok(lim.isBlocked(ip), 'blocked after the 10th failure');
    assert.ok(!lim.isBlocked('203.0.113.8'), 'other addresses are not affected');

    const first = 1_000_000;
    t = first + 15 * 60 * 1000 - 1000;
    assert.ok(lim.isBlocked(ip), 'still blocked just before 15 minutes');
    t = first + 15 * 60 * 1000 + 1;
    assert.ok(!lim.isBlocked(ip), 'block expired after 15 minutes');
    lim.recordFailure(ip);
    assert.ok(!lim.isBlocked(ip), 'counting starts over after the block');
});

test('rate limiter: reset (a successful login) clears the failures; old failures fall out of the window', () => {
    let t = 5_000_000;
    const lim = auth.createRateLimiter({ now: () => t });
    for (let i = 0; i < 9; i++) lim.recordFailure('a');
    lim.reset('a');
    for (let i = 0; i < 9; i++) lim.recordFailure('a');
    assert.ok(!lim.isBlocked('a'), '9 + reset + 9 never reaches 10');

    for (let i = 0; i < 9; i++) lim.recordFailure('b');
    t += 16 * 60 * 1000; // window passed
    for (let i = 0; i < 9; i++) lim.recordFailure('b');
    assert.ok(!lim.isBlocked('b'), 'failures older than 15 minutes are not counted');
    lim.recordFailure('b');
    assert.ok(lim.isBlocked('b'), 'and 10 inside the window block');
});

test('rate limiter: many distinct addresses neither throw nor block each other', () => {
    const lim = auth.createRateLimiter({ now: () => 9_000_000 });
    assert.doesNotThrow(() => { for (let i = 0; i < 12000; i++) lim.recordFailure('10.0.' + (i >> 8) + '.' + (i & 255) + ':' + i); });
    assert.ok(!lim.isBlocked('198.51.100.1'));
});

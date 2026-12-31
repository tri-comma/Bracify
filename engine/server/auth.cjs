const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const SYS_GITIGNORE = require('./sys-gitignore.cjs');

// Admin login (Issue #106, docs/ja/auth.md): password hashing, the session key, the signed session cookie and a
// per-address rate limiter. No dependencies besides Node's crypto.

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 1024; // longer values never reach scrypt (a wrong password / refused when saving)
const COOKIE_NAME = 'bracify_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;

// --- Password hash: scrypt$N$r$p$<saltBase64>$<keyBase64> ---
const SCRYPT_N = 16384, SCRYPT_R = 8, SCRYPT_P = 1, SALT_BYTES = 16, KEY_BYTES = 32;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const INT_RE = /^[0-9]{1,7}$/;

const formatHash = (salt, key) => ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), key.toString('base64')].join('$');

const hashPassword = (password) => {
    const salt = crypto.randomBytes(SALT_BYTES);
    return formatHash(salt, crypto.scryptSync(String(password), salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }));
};

// Async twins (the server uses these so a login or a save does not block the event loop)
const scryptAsync = (password, salt, len, opts) => new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key)));
});

const hashPasswordAsync = async (password) => {
    const salt = crypto.randomBytes(SALT_BYTES);
    return formatHash(salt, await scryptAsync(String(password), salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }));
};

// Parses a stored hash; null for anything malformed or with absurd cost parameters (a stored value must never make
// the server burn memory or time)
const parseHash = (stored) => {
    if (typeof stored !== 'string' || stored.length > 400) return null;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
    if (!INT_RE.test(parts[1]) || !INT_RE.test(parts[2]) || !INT_RE.test(parts[3])) return null;
    const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
    if (N < 1024 || N > 32768 || (N & (N - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) return null;
    if (!B64_RE.test(parts[4]) || !B64_RE.test(parts[5])) return null;
    const salt = Buffer.from(parts[4], 'base64'), key = Buffer.from(parts[5], 'base64');
    if (salt.length < 8 || salt.length > 64 || key.length < 16 || key.length > 64) return null;
    return { N, r, p, salt, key };
};

// A hash that no password matches and that takes as long to check as a real one (a login of an unknown member, #112)
const unmatchedHash = () => formatHash(crypto.randomBytes(SALT_BYTES), crypto.randomBytes(KEY_BYTES));

const isValidHash = (stored) => parseHash(stored) !== null;

const verifyPassword = (password, stored) => {
    try {
        if (typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
        const h = parseHash(stored);
        if (!h) return false;
        const got = crypto.scryptSync(password, h.salt, h.key.length, { N: h.N, r: h.r, p: h.p, maxmem: 128 * 1024 * 1024 });
        return got.length === h.key.length && crypto.timingSafeEqual(got, h.key);
    } catch (e) { return false; }
};

const verifyPasswordAsync = async (password, stored) => {
    try {
        if (typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
        const h = parseHash(stored);
        if (!h) return false;
        const got = await scryptAsync(password, h.salt, h.key.length, { N: h.N, r: h.r, p: h.p, maxmem: 128 * 1024 * 1024 });
        return got.length === h.key.length && crypto.timingSafeEqual(got, h.key);
    } catch (e) { return false; }
};

// --- Session key: 32 random bytes (hex) in <dir>/session.key, created on first use ---
const keyCache = new Map();
const HEX_KEY_RE = /^[0-9a-f]{64}$/;

// create = false (cookie verification) never writes: it returns null when there is no key yet
const loadSessionKey = (dir, create = true) => {
    const resolved = path.resolve(dir);
    if (keyCache.has(resolved)) return keyCache.get(resolved);
    const file = path.join(resolved, 'session.key');
    const read = () => {
        try {
            const text = fs.readFileSync(file, 'utf8').trim();
            return HEX_KEY_RE.test(text) ? Buffer.from(text, 'hex') : null;
        } catch (e) { return null; }
    };
    let key = read();
    if (!key && !create) return null;
    if (!key) {
        fs.mkdirSync(resolved, { recursive: true });
        const fresh = crypto.randomBytes(32);
        try {
            fs.writeFileSync(file, fresh.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
            key = fresh;
            // Keep the key out of version control: a .gitignore next to it, but never touch an existing one
            try { fs.writeFileSync(path.join(resolved, '.gitignore'), SYS_GITIGNORE, { flag: 'wx' }); } catch (e) { /* exists or not writable */ }
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            key = read();
            if (!key) { // an existing but unusable file: replace it
                fs.writeFileSync(file, fresh.toString('hex') + '\n', { mode: 0o600 });
                key = fresh;
            }
        }
    }
    keyCache.set(resolved, key);
    return key;
};

// --- Session cookie value: v1.<expiresUnixSeconds>.<base64url HMAC> ---
// The signing key is derived from the session key and the credential id (the stored hash, or "env:" + sha256 of the env
// password), so changing or removing the password invalidates every cookie.
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sign = (sessionKey, credentialId, expires) =>
    hmac(hmac(sessionKey, String(credentialId)), 'admin.' + expires).toString('base64url');

const signSession = (sessionKey, credentialId, expiresUnixSeconds) => {
    const expires = Math.floor(Number(expiresUnixSeconds));
    return `v1.${expires}.${sign(sessionKey, credentialId, expires)}`;
};

const verifySession = (sessionKey, credentialId, value, nowMs = Date.now()) => {
    try {
        if (typeof value !== 'string' || value.length > 200) return false;
        const parts = value.split('.');
        if (parts.length !== 3 || parts[0] !== 'v1') return false;
        if (!/^[0-9]{1,12}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{1,100}$/.test(parts[2])) return false;
        const expires = Number(parts[1]);
        const expected = Buffer.from(sign(sessionKey, credentialId, expires));
        const given = Buffer.from(parts[2]);
        if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
        return nowMs / 1000 < expires;
    } catch (e) { return false; }
};

// Cookie header -> value of one cookie (hand-parsed; no dependency)
const getCookie = (header, name) => {
    if (typeof header !== 'string' || !header) return '';
    for (const part of header.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
};

const cookie = (name, value, { secure = false, maxAge = SESSION_SECONDS } = {}) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}` + (secure ? '; Secure' : '');
const sessionCookie = (value, options) => cookie(COOKIE_NAME, value, options);

// --- Rate limiter: 10 failures within 15 minutes block the key until the first failure + 15 minutes ---
const createRateLimiter = (options = {}) => {
    const now = options.now || (() => Date.now());
    const maxFailures = options.maxFailures || 10;
    const windowMs = options.windowMs || 15 * 60 * 1000;
    const maxEntries = options.maxEntries || 10000;
    const map = new Map(); // key -> { failures, firstAt }
    const live = (key) => {
        const rec = map.get(key);
        if (rec && now() - rec.firstAt >= windowMs) { map.delete(key); return null; }
        return rec || null;
    };
    const sweep = () => { for (const k of Array.from(map.keys())) live(k); };
    return {
        isBlocked(key) { const rec = live(key); return !!rec && rec.failures >= maxFailures; },
        // Returns a function that takes this one failure back (the others of the key stay)
        recordFailure(key) {
            const undo = (rec) => () => { if (--rec.failures <= 0 && map.get(key) === rec) map.delete(key); };
            const rec = live(key);
            if (rec) { rec.failures++; return undo(rec); }
            if (map.size >= maxEntries) {
                sweep(); // expired entries first
                // then the oldest entries that are not blocks; an active block is never evicted
                for (const [k, r] of map) { if (map.size < maxEntries) break; if (r.failures < maxFailures) map.delete(k); }
                if (map.size >= maxEntries) return () => { }; // everything left is an active block: refuse to add
            }
            const added = { failures: 1, firstAt: now() };
            map.set(key, added);
            return undo(added);
        },
        reset(key) { map.delete(key); }
    };
};

// The rate-limit key of a client address: IPv4 (also IPv4-mapped ::ffff:a.b.c.d) in full, IPv6 as its /64 prefix
const clientKey = (ip) => {
    let a = String(ip || '').trim().split('%')[0].toLowerCase();
    const mapped = a.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return mapped[1];
    if (!a.includes(':')) return a;
    const [head, tail] = a.split('::');
    const h = head ? head.split(':') : [];
    const t = tail !== undefined && tail ? tail.split(':') : [];
    const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
    if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return a;
    return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':') + '::/64';
};

module.exports = {
    MIN_PASSWORD, MAX_PASSWORD, COOKIE_NAME, SESSION_SECONDS,
    hashPassword, verifyPassword, hashPasswordAsync, verifyPasswordAsync, unmatchedHash, isValidHash, clientKey,
    loadSessionKey, signSession, verifySession, getCookie, cookie, sessionCookie, createRateLimiter
};

import { test } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #124: engine/server/protection.cjs (docs/ja/auth.md 「誰でも送れるフォームの保護（スパム対策）」).
//   issueToken(sessionKey, nowMs) -> 'v1.<ms>.<sigBase64url>', sig = HMAC-SHA256(key, 'ts.' + ms)
//   checkToken(sessionKey, value, nowMs, { minMs = 2000, maxMs = 86400000 }) -> 'ok' | 'fast' | 'expired' | 'invalid' (never throws)
//   createSendLimiter({ now }) -> { hit(key, perMinute, perDay) -> 'ok' | 'minute' | 'day' } (now: () => ms)
//   createStats(dir, { now }) -> { refuse(reason), nearCap(entity, count, cap), read() } writing <dir>/protection.json (debounced ~1 s)

const require = createRequire(import.meta.url);
const protection = require('../../server/protection.cjs');

const KEY = crypto.randomBytes(32);
const OTHER_KEY = crypto.randomBytes(32);
const T0 = Date.UTC(2026, 11, 11, 3, 0, 0);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timeout waiting for condition');
        await sleep(25);
    }
};
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sigOf = (key, ms) => b64url(crypto.createHmac('sha256', key).update('ts.' + ms).digest());
const local = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0).getTime();
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const REASONS = ['rate', 'honeypot', 'tooFast', 'token', 'cap', 'size'];
const zero = () => Object.fromEntries(REASONS.map(r => [r, 0]));

// ---------------------------------------------------------------------------------------------
// issueToken / checkToken
// ---------------------------------------------------------------------------------------------
test('#124 issueToken: v1.<ms>.<HMAC-SHA256(key, "ts."+ms) base64url>', () => {
    const tok = protection.issueToken(KEY, T0);
    assert.match(tok, /^v1\.\d+\.[A-Za-z0-9_-]+$/);
    const [v, ms, sig] = tok.split('.');
    assert.strictEqual(v, 'v1');
    assert.strictEqual(ms, String(T0));
    assert.strictEqual(sig, sigOf(KEY, T0), 'the signature is the documented HMAC');
    assert.notStrictEqual(protection.issueToken(KEY, T0 + 1), tok);
    assert.notStrictEqual(protection.issueToken(OTHER_KEY, T0), tok, 'another key signs differently');
    assert.strictEqual(protection.issueToken(KEY, T0), tok, 'deterministic for the same key and time');
});

test('#124 checkToken: ok / fast / expired with the default window (2 s .. 24 h)', () => {
    const tok = protection.issueToken(KEY, T0);
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 2000), 'ok', 'exactly 2 s is not "under 2 s"');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 60 * 1000), 'ok');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 24 * 3600 * 1000), 'ok', 'exactly 24 h is not "over 24 h"');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 1999), 'fast');
    assert.strictEqual(protection.checkToken(KEY, tok, T0), 'fast', 'sent in the same instant');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 24 * 3600 * 1000 + 1), 'expired');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 30 * 24 * 3600 * 1000), 'expired');
});

test('#124 checkToken: minMs and maxMs options', () => {
    const tok = protection.issueToken(KEY, T0);
    assert.strictEqual(protection.checkToken(KEY, tok, T0, { minMs: 0 }), 'ok', 'minMs 0 accepts an immediate send');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 4999, { minMs: 5000 }), 'fast');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 5000, { minMs: 5000 }), 'ok');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 10000, { minMs: 0, maxMs: 10000 }), 'ok');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 10001, { minMs: 0, maxMs: 10000 }), 'expired');
    assert.strictEqual(protection.checkToken(KEY, tok, T0 + 3000, { minMs: 0, maxMs: 10000 }), 'ok');
});

test('#124 checkToken: invalid tokens (tampered, malformed, future, other key, non-strings) and it never throws', () => {
    const NOW = T0 + 10000;
    const tok = protection.issueToken(KEY, T0);
    const [v, ms, sig] = tok.split('.');
    const flip = (s) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');

    const invalid = {
        'tampered signature': `${v}.${ms}.${flip(sig)}`,
        'time changed, signature kept': `${v}.${T0 - 100000}.${sig}`,
        'time changed to look newer': `${v}.${T0 + 5000}.${sig}`,
        'another key': protection.issueToken(OTHER_KEY, T0),
        'future time with a valid signature': protection.issueToken(KEY, NOW + 3600 * 1000),
        'wrong version': `v2.${ms}.${sig}`,
        'no version': `${ms}.${sig}`,
        'extra segment': `${tok}.x`,
        'empty signature': `${v}.${ms}.`,
        'empty time': `${v}..${sig}`,
        'non-numeric time': `${v}.abc.${sig}`,
        'negative time': `${v}.-5.${sig}`,
        'exponent time': `${v}.1e3.${sig}`,
        'fraction time': `${v}.${T0}.5.${sig}`,
        'huge time': `${v}.${'9'.repeat(40)}.${sig}`,
        'hex time': `${v}.0x10.${sig}`,
        'empty string': '',
        'garbage': 'hello world',
        'only dots': '..',
        'unicode': 'v1.１２３.ｓｉｇ',
        'whitespace around a valid token': ` ${tok} `,
        'a very long string': 'v1.' + '1'.repeat(200000) + '.' + 'a'.repeat(200000),
        'prototype-ish': '__proto__',
    };
    for (const [label, value] of Object.entries(invalid)) {
        let r;
        assert.doesNotThrow(() => { r = protection.checkToken(KEY, value, NOW); }, label);
        assert.strictEqual(r, 'invalid', label);
    }

    for (const value of [undefined, null, 0, 123, NaN, true, false, {}, [], [tok], { toString: () => tok }, () => tok, Symbol('x'), 10n, Buffer.from(tok)]) {
        let r;
        assert.doesNotThrow(() => { r = protection.checkToken(KEY, value, NOW); }, String(typeof value));
        assert.strictEqual(r, 'invalid', `${typeof value} is invalid`);
    }
    // a signature check against the wrong key is invalid even when the token is old or fresh
    assert.strictEqual(protection.checkToken(OTHER_KEY, tok, NOW), 'invalid');
    assert.strictEqual(protection.checkToken(OTHER_KEY, tok, T0 + 90 * 24 * 3600 * 1000), 'invalid', 'a wrong signature is invalid, not expired');
    assert.strictEqual(protection.checkToken(KEY, tok, NOW), 'ok', 'control: the untouched token is fine');
});

// ---------------------------------------------------------------------------------------------
// Send limiter
// ---------------------------------------------------------------------------------------------
test('#124 send limiter: the minute limit (fixed window floor(ms/60000)), keys are independent', () => {
    const base = Math.floor(T0 / 60000) * 60000;
    let t = base + 59990;
    const lim = protection.createSendLimiter({ now: () => t });
    for (let i = 0; i < 5; i++) assert.strictEqual(lim.hit('a', 5, 100), 'ok', `hit ${i + 1}`);
    assert.strictEqual(lim.hit('a', 5, 100), 'minute', 'the 6th within the minute');
    assert.strictEqual(lim.hit('a', 5, 100), 'minute');
    assert.strictEqual(lim.hit('b', 5, 100), 'ok', 'another key is not affected');
    t = base + 59999;
    assert.strictEqual(lim.hit('a', 5, 100), 'minute', 'still the same window');
    t = base + 60000;
    assert.strictEqual(lim.hit('a', 5, 100), 'ok', 'a new minute window');
});

test('#124 send limiter: a lower limit is applied at once (the limits are arguments of every hit)', () => {
    let t = T0;
    const lim = protection.createSendLimiter({ now: () => t });
    assert.strictEqual(lim.hit('a', 10, 100), 'ok');
    assert.strictEqual(lim.hit('a', 10, 100), 'ok');
    assert.strictEqual(lim.hit('a', 2, 100), 'minute', 'two already counted, the limit is now 2');
    assert.strictEqual(lim.hit('a', 3, 100), 'ok', 'raised again');
});

test('#124 send limiter: the day limit, a new day, and only "ok" counts', () => {
    let t = local(2026, 12, 11, 10, 0);
    const lim = protection.createSendLimiter({ now: () => t });
    // perMinute 2, perDay 3
    assert.strictEqual(lim.hit('a', 2, 3), 'ok');
    assert.strictEqual(lim.hit('a', 2, 3), 'ok');
    assert.strictEqual(lim.hit('a', 2, 3), 'minute');
    assert.strictEqual(lim.hit('a', 2, 3), 'minute');
    t += 60 * 1000;
    assert.strictEqual(lim.hit('a', 2, 3), 'ok', 'refused attempts did not count towards the day: 3 of 3 now');
    t += 60 * 1000;
    assert.strictEqual(lim.hit('a', 2, 3), 'day', 'the day is used up');
    t += 60 * 1000;
    assert.strictEqual(lim.hit('a', 2, 3), 'day');
    assert.strictEqual(lim.hit('other', 2, 3), 'ok', 'another key has its own day');

    t = local(2026, 12, 11, 23, 59);
    assert.strictEqual(lim.hit('a', 2, 3), 'day', 'still the same local date');
    t = local(2026, 12, 12, 0, 1);
    assert.strictEqual(lim.hit('a', 2, 3), 'ok', 'a new local date starts a new day');
    assert.strictEqual(lim.hit('a', 2, 3), 'ok');
    assert.strictEqual(lim.hit('a', 2, 3), 'minute');
});

test('#124 send limiter: bounded size (many keys do not break it, expired buckets make room)', () => {
    let t = T0;
    const lim = protection.createSendLimiter({ now: () => t });
    for (let i = 0; i < 25000; i++) assert.strictEqual(lim.hit('k' + i, 5, 100), 'ok');
    assert.strictEqual(lim.hit('fresh', 1, 100), 'ok');
    assert.strictEqual(lim.hit('fresh', 1, 100), 'minute', 'a recent key is still counted after the flood');

    // two days later every old bucket is expired: a new crowd is counted normally
    t += 2 * 24 * 3600 * 1000;
    for (let i = 0; i < 10000; i++) lim.hit('n' + i, 1, 100);
    assert.strictEqual(lim.hit('n9999', 1, 100), 'minute');
    assert.strictEqual(lim.hit('n0', 1, 100), 'minute', 'expired buckets were evicted first, so the new keys all fit');
    assert.strictEqual(lim.hit('k0', 1, 100), 'ok', 'an old key starts fresh');
});

// ---------------------------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------------------------
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-prot-'));
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };
const file = (dir) => path.join(dir, 'protection.json');
const readFile = (dir) => JSON.parse(fs.readFileSync(file(dir), 'utf8'));

test('#124 stats: a fresh read() has the documented shape with zero counts', () => {
    const dir = tmp();
    try {
        const t = local(2026, 12, 11, 10, 0);
        const stats = protection.createStats(dir, { now: () => t });
        const r = stats.read();
        assert.strictEqual(r.version, 1);
        assert.match(r.since, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
        assert.ok(!Number.isNaN(Date.parse(r.since)));
        assert.deepStrictEqual(r.today, { date: ymd(t), ...zero() });
        assert.deepStrictEqual(r.total, zero());
        assert.deepStrictEqual(r.nearCap, {});
    } finally { rm(dir); }
});

test('#124 stats: refuse() counts per reason in today and total; unknown reasons are ignored', () => {
    const dir = tmp();
    try {
        const t = local(2026, 12, 11, 10, 0);
        const stats = protection.createStats(dir, { now: () => t });
        for (const [reason, n] of [['rate', 3], ['honeypot', 2], ['tooFast', 1], ['token', 4], ['cap', 5], ['size', 6]]) {
            for (let i = 0; i < n; i++) stats.refuse(reason);
        }
        assert.doesNotThrow(() => stats.refuse('bogus'));
        assert.doesNotThrow(() => stats.refuse(undefined));
        assert.doesNotThrow(() => stats.refuse('__proto__'));
        const r = stats.read();
        const want = { rate: 3, honeypot: 2, tooFast: 1, token: 4, cap: 5, size: 6 };
        assert.deepStrictEqual(r.today, { date: ymd(t), ...want });
        assert.deepStrictEqual(r.total, want);
        assert.ok(!('bogus' in r.today) && !('bogus' in r.total));
        assert.strictEqual(({}).rate, undefined, 'no prototype pollution');
    } finally { rm(dir); }
});

test('#124 stats: the today counters reset when the local date changes, the total keeps counting', () => {
    const dir = tmp();
    try {
        let t = local(2026, 12, 11, 23, 30);
        const stats = protection.createStats(dir, { now: () => t });
        stats.refuse('rate'); stats.refuse('rate'); stats.refuse('token');
        assert.strictEqual(stats.read().today.rate, 2);
        t = local(2026, 12, 11, 23, 59);
        stats.refuse('rate');
        assert.strictEqual(stats.read().today.rate, 3, 'same date');
        t = local(2026, 12, 12, 0, 5);
        stats.refuse('rate');
        const r = stats.read();
        assert.strictEqual(r.today.date, '2026-12-12');
        assert.deepStrictEqual({ ...r.today, date: undefined }, { date: undefined, ...zero(), rate: 1 }, 'today restarted');
        assert.strictEqual(r.total.rate, 4);
        assert.strictEqual(r.total.token, 1);
    } finally { rm(dir); }
});

test('#124 stats: nearCap adds an entity at 80% of the cap and removes it again below', () => {
    const dir = tmp();
    try {
        let t = local(2026, 12, 11, 10, 0);
        const stats = protection.createStats(dir, { now: () => t });
        stats.nearCap('contacts', 79, 100);
        assert.deepStrictEqual(stats.read().nearCap, {}, '79 of 100 is below 80%');
        stats.nearCap('contacts', 80, 100);
        let nc = stats.read().nearCap;
        assert.deepStrictEqual(Object.keys(nc), ['contacts']);
        assert.strictEqual(nc.contacts.count, 80);
        assert.strictEqual(nc.contacts.cap, 100);
        assert.ok(!Number.isNaN(Date.parse(nc.contacts.at)), 'at is an ISO time: ' + nc.contacts.at);
        t += 5000;
        stats.nearCap('contacts', 95, 100);
        assert.strictEqual(stats.read().nearCap.contacts.count, 95, 'the count is updated');
        stats.nearCap('orders', 100, 100);
        assert.deepStrictEqual(Object.keys(stats.read().nearCap).sort(), ['contacts', 'orders'], 'a full entity is near the cap');
        stats.nearCap('contacts', 79, 100);
        assert.deepStrictEqual(Object.keys(stats.read().nearCap), ['orders'], 'dropping below 80% removes it');
        stats.nearCap('orders', 3, 10000);
        assert.deepStrictEqual(stats.read().nearCap, {}, 'a raised cap removes it too');
        stats.nearCap('gone', 0, 100);
        assert.deepStrictEqual(stats.read().nearCap, {});
        assert.doesNotThrow(() => stats.nearCap('__proto__', 100, 100));
        assert.strictEqual(({}).count, undefined, 'no prototype pollution');
    } finally { rm(dir); }
});

test('#124 stats: protection.json is written later (debounced), atomically, in the documented shape', async () => {
    const dir = tmp();
    try {
        const t = local(2026, 12, 11, 10, 0);
        const stats = protection.createStats(dir, { now: () => t });
        stats.refuse('honeypot');
        stats.refuse('honeypot');
        stats.refuse('size');
        stats.nearCap('contacts', 8500, 10000);
        assert.ok(!fs.existsSync(file(dir)), 'not written synchronously: the write is debounced');
        await until(() => fs.existsSync(file(dir)), 5000);
        await sleep(200);
        const doc = readFile(dir);
        assert.strictEqual(doc.version, 1);
        assert.match(doc.since, /^\d{4}-\d\d-\d\dT/);
        assert.deepStrictEqual(doc.today, { date: ymd(t), ...zero(), honeypot: 2, size: 1 });
        assert.deepStrictEqual(doc.total, { ...zero(), honeypot: 2, size: 1 });
        assert.deepStrictEqual(Object.keys(doc.nearCap), ['contacts']);
        assert.strictEqual(doc.nearCap.contacts.count, 8500);
        assert.strictEqual(doc.nearCap.contacts.cap, 10000);
        assert.match(doc.nearCap.contacts.at, /^\d{4}-\d\d-\d\dT/);
        assert.deepStrictEqual(Object.keys(doc).sort(), ['nearCap', 'since', 'today', 'total', 'version']);

        // a later change is written again, and no temporary file is left behind
        stats.refuse('rate');
        await until(() => readFile(dir).total.rate === 1, 5000);
        await sleep(200);
        assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n !== '.gitignore'), ['protection.json'], 'only the final file remains (tmp file + rename)');
        // #108: one shared content for the three files that must stay out of git
        assert.deepStrictEqual(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').trim().split(/\r?\n/).sort(), ['data.db', 'data.db-journal', 'data.db-shm', 'data.db-wal', 'feeds/', 'protection.json', 'secrets.json', 'session.key', 'uploads/'], 'a .gitignore keeps the record out of git');
        assert.deepStrictEqual(stats.read(), readFile(dir), 'read() returns what the file holds');
    } finally { rm(dir); }
});

test('#124 stats: a burst of refusals does not need one write per refusal (debounce) and the file ends up complete', async () => {
    const dir = tmp();
    try {
        const stats = protection.createStats(dir, { now: () => local(2026, 12, 11, 10, 0) });
        for (let i = 0; i < 200; i++) stats.refuse('rate');
        await until(() => fs.existsSync(file(dir)) && readFile(dir).total.rate === 200, 6000);
        assert.strictEqual(readFile(dir).today.rate, 200);
    } finally { rm(dir); }
});

test('#124 stats: a new createStats on the same folder continues the counts and keeps "since"', async () => {
    const dir = tmp();
    try {
        const t = local(2026, 12, 11, 10, 0);
        const a = protection.createStats(dir, { now: () => t });
        a.refuse('token'); a.refuse('token');
        a.nearCap('contacts', 90, 100);
        await until(() => fs.existsSync(file(dir)) && readFile(dir).total.token === 2, 5000);
        const since = readFile(dir).since;

        const b = protection.createStats(dir, { now: () => t + 1000 });
        const r0 = b.read();
        assert.strictEqual(r0.since, since);
        assert.strictEqual(r0.total.token, 2, 'the total survives a restart');
        assert.strictEqual(r0.today.token, 2, 'same date: today survives too');
        assert.strictEqual(r0.nearCap.contacts.count, 90);
        b.refuse('token');
        assert.strictEqual(b.read().total.token, 3);

        // the next day: today starts again, the total goes on
        const c = protection.createStats(dir, { now: () => local(2026, 12, 14, 9, 0) });
        c.refuse('size');
        const r = c.read();
        assert.strictEqual(r.today.date, '2026-12-14');
        assert.strictEqual(r.today.token, 0);
        assert.strictEqual(r.today.size, 1);
        assert.ok(r.total.token >= 2);
    } finally { rm(dir); }
});

test('#124 stats: a missing folder is created on write; a broken or foreign protection.json is replaced, never thrown on', async () => {
    const root = tmp();
    try {
        const nested = path.join(root, 'does', 'not', 'exist');
        const a = protection.createStats(nested, { now: () => T0 });
        a.refuse('cap');
        await until(() => fs.existsSync(file(nested)), 5000);
        assert.strictEqual(readFile(nested).total.cap, 1);

        for (const junk of ['{ not json', '', '[]', 'null', '{"version":99,"total":"x"}', '{"total":{"rate":"many"},"today":5,"nearCap":[1]}']) {
            const dir = path.join(root, 'junk' + Math.abs(junk.length * 31 + junk.charCodeAt(0)));
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(file(dir), junk);
            let stats;
            assert.doesNotThrow(() => { stats = protection.createStats(dir, { now: () => T0 }); }, JSON.stringify(junk));
            assert.doesNotThrow(() => stats.refuse('rate'));
            const r = stats.read();
            assert.strictEqual(r.version, 1, JSON.stringify(junk));
            assert.strictEqual(r.total.rate, 1, JSON.stringify(junk));
            assert.strictEqual(typeof r.today.rate, 'number');
            assert.ok(r.nearCap && typeof r.nearCap === 'object' && !Array.isArray(r.nearCap));
        }
    } finally { rm(root); }
});

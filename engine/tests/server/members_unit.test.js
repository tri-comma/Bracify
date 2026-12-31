import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The members of a site (#112, docs/ja/members.md): members.cjs, without HTTP. The hash is a fast one with a counter, and the time is set.

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const auth = require('../../server/auth.cjs');
const { createMembers, normalEmail } = require('../../server/members.cjs');
const { tempDir, removeTempDirs } = require('../helpers/studio.cjs');
after(removeTempDirs);

const DAY = 24 * 60 * 60 * 1000, MINUTE = 60 * 1000;
const TARO = { email: 'taro@example.com', name: 'Taro', password: 'password-1' };

const tick = () => new Promise(r => setTimeout(r, 5));
// stop: true holds every calculation until release()
function setup(options = {}) {
    const dir = options.dir || tempDir('bracify-members-'), logs = [], held = [];
    const s = {
        dir, logs, clock: Date.parse('2026-01-01T00:00:00Z'), hashed: 0, verified: 0, active: 0, most: 0, stop: false,
        release: () => { s.stop = false; for (const go of held.splice(0)) go(); }
    };
    const work = async (fn) => {
        s.most = Math.max(s.most, ++s.active);
        if (s.stop) await new Promise(r => held.push(r));
        s.active--;
        return fn();
    };
    s.members = createMembers({
        dir, sqlite3, now: () => s.clock, logger: (m) => logs.push(m),
        hash: (p) => { s.hashed++; return work(() => `plain:${p}`); },
        verify: (p, stored) => { s.verified++; return work(() => stored === `plain:${p}`); },
        ...options
    });
    s.register = (input = {}, source = 'a', more = {}) => s.members.register({ ...TARO, ...input }, { source, cap: 1000, ...more });
    s.login = (input = {}, source = 'a') => s.members.login({ email: TARO.email, password: TARO.password, ...input }, source);
    return s;
}
const withMembers = (name, fn, options) => test(name, async () => {
    const s = setup(options);
    try { await fn(s); } finally { s.release(); await s.members.close(); }
});
const query = (dir, sql) => new Promise((ok, fail) => {
    const raw = new sqlite3.Database(path.join(dir, 'members', 'accounts.db'), () => raw.all(sql, (e, rows) => raw.close(() => (e ? fail(e) : ok(rows)))));
});
const wrong = { errors: ['memberWrong'] }, many = { errors: ['memberTooMany'] }, busy = { errors: ['memberBusy'] };

test('an address has one form', () => {
    assert.strictEqual(normalEmail('  Ｔａｒｏ＠Example.COM　'), 'taro@example.com');
    assert.strictEqual(normalEmail("a.!#$%&'*+/=?^_~-b@ex-a.co"), "a.!#$%&'*+/=?^_~-b@ex-a.co");
    for (const bad of ['', 'a', 'a@b', 'a b@example.com', 'たろう@example.com', 'a@日本.jp', 'a@example.com\nb', 'a`b@example.com', `${'a'.repeat(250)}@b.jp`, ['a@example.com'], { a: 1 }, null, undefined]) {
        assert.strictEqual(normalEmail(bad), null, JSON.stringify(bad));
    }
});

withMembers('nothing is made until somebody becomes a member', async (s) => {
    assert.deepStrictEqual([await s.members.current('x'.repeat(43)), await s.login(), (await s.members.list()).total], [null, wrong, 0]);
    assert.deepStrictEqual(await s.members.stop('x'), { errors: ['memberGone'] });
    assert.deepStrictEqual(fs.readdirSync(s.dir), []);
    const made = await s.register();
    assert.deepStrictEqual({ ...made.member, id: '' }, { id: '', name: 'Taro', email: 'taro@example.com' });
    assert.match(made.member.id, /^[\w-]{22}$/);
    const folder = path.join(s.dir, 'members');
    assert.deepStrictEqual(fs.readdirSync(folder).filter(n => !n.endsWith('-journal')).sort(), ['.gitignore', 'accounts.db']);
    assert.strictEqual(fs.readFileSync(path.join(folder, '.gitignore'), 'utf8'), '*\n');
    if (process.platform !== 'win32') assert.deepStrictEqual([fs.statSync(folder).mode & 0o777, fs.statSync(path.join(folder, 'accounts.db')).mode & 0o777], [0o700, 0o600]);
});

withMembers('what cannot be registered', async (s) => {
    const errors = async (input) => (await s.register(input)).errors;
    assert.deepStrictEqual(await errors({ email: 'x' }), ['memberEmail']);
    assert.deepStrictEqual(await errors({ name: '   ' }), ['memberNameLength']);
    assert.deepStrictEqual(await errors({ name: 'a'.repeat(51) }), ['memberNameLength']);
    for (const c of ['\n', '\u0000', '\u2028', '\u200b', '\u200d', '\u200e', '\u202e', '\u2066', '\u061c', '\ufeff', '\ud800']) assert.deepStrictEqual(await errors({ name: `a${c}b` }), ['memberNameChars'], JSON.stringify(c));
    assert.deepStrictEqual(await errors({ password: '1234567' }), ['memberPassword']);
    assert.deepStrictEqual(await errors({ password: 'a'.repeat(1025) }), ['memberPassword']);
    assert.deepStrictEqual(await errors({ password: ['password-1'] }), ['memberPassword']);
    assert.deepStrictEqual(await errors({ confirm: 'password-2' }), ['memberConfirm']);
    assert.deepStrictEqual(await errors({ email: '', name: '', password: '', confirm: 'x' }), ['memberEmail', 'memberNameLength', 'memberPassword', 'memberConfirm']);
    assert.strictEqual(s.hashed, 0);
    assert.strictEqual((await s.register({ name: ' ' + '𠮷'.repeat(50) + ' ', confirm: TARO.password })).member.name, '𠮷'.repeat(50));
});

withMembers('one address is registered once, also at the same time', async (s) => {
    const all = await Promise.all(['taro@example.com', 'TARO@example.com', ' ｔａｒｏ@example.com'].map((email, i) => s.register({ email }, `s${i}`)));
    assert.deepStrictEqual(all.map(r => (r.errors || ['ok'])[0]).sort(), ['memberDuplicate', 'memberDuplicate', 'ok']);
    assert.strictEqual((await s.members.list()).total, 1);
});

withMembers('the limit of the number of members', async (s) => {
    const all = await Promise.all([1, 2, 3].map(i => s.register({ email: `m${i}@example.com` }, `s${i}`, { cap: 2 })));
    assert.strictEqual(all.filter(r => r.member).length, 2);
    const { hashed } = s;
    assert.deepStrictEqual(await s.register({ email: 'x@example.com' }, 'a', { cap: 2 }), { errors: ['cap'] });
    assert.strictEqual(s.hashed, hashed, 'no calculation');
    assert.ok((await s.members.add({ ...TARO })).member, 'the administrator has no limit');
});

withMembers('a login lasts 7 days, and is kept as a hash only', async (s) => {
    const { token, member } = await s.register();
    assert.deepStrictEqual(await s.members.current(token), member);
    const stored = JSON.stringify([await query(s.dir, 'SELECT * FROM sessions'), await query(s.dir, 'SELECT * FROM members')]);
    assert.ok(!stored.includes(token));
    s.clock += 7 * DAY - 1;
    assert.ok(await s.members.current(token));
    s.clock += 1;
    assert.strictEqual(await s.members.current(token), null);
    for (const bad of ['', 'x', undefined, 'a'.repeat(43)]) assert.strictEqual(await s.members.current(bad), null);
});

withMembers('a new login ends the one of the same browser, and the oldest of more than 20', async (s) => {
    const first = await s.register();
    const second = await s.login({ previous: first.token });
    assert.deepStrictEqual([await s.members.current(first.token), !!await s.members.current(second.token)], [null, true]);
    const tokens = [second.token];
    for (let i = 0; i < 20; i++) { s.clock += 1000; tokens.push((await s.login({}, `s${i}`)).token); }
    assert.strictEqual(await s.members.current(tokens[0]), null);
    for (const t of tokens.slice(1)) assert.ok(await s.members.current(t));
    s.clock += 8 * DAY;
    await s.login();
    assert.strictEqual((await query(s.dir, 'SELECT * FROM sessions')).length, 1);
    await s.members.logout(tokens[20]);
});

withMembers('every failed login gives the same answer after the same work', async (s) => {
    const { member } = await s.register();
    const tries = [{ password: 'nope-nope' }, { email: 'nobody@example.com' }, { email: 'not an address' }, { email: ['taro@example.com'] }, { password: ['password-1'] }, { password: undefined }, { password: 'a'.repeat(2000) }];
    for (const input of tries) {
        const before = s.verified;
        assert.deepStrictEqual(await s.login(input, JSON.stringify(input)), wrong);
        assert.strictEqual(s.verified, before + 1, JSON.stringify(input));
    }
    await s.members.stop(member.id);
    const before = s.verified;
    assert.deepStrictEqual(await s.login({}, 'z'), wrong);
    assert.strictEqual(s.verified, before + 1);
});

test('the real calculation: a password that is too long is not the first 1024 characters of it, and is calculated', async () => {
    const lengths = [];
    const s = setup({ hash: auth.hashPasswordAsync, verify: (p, h) => { lengths.push([p.length, auth.isValidHash(h)]); return auth.verifyPasswordAsync(p, h); } });
    try {
        const password = 'b'.repeat(1024);
        await s.register({ password });
        assert.deepStrictEqual(await s.login({ password: password + 'c' }), wrong);
        assert.deepStrictEqual(await s.login({ email: 'no@example.com', password }), wrong);
        assert.ok((await s.login({ password })).token);
        assert.deepStrictEqual(lengths, [[1024, true], [1024, true], [1024, true]]);
        assert.match((await query(s.dir, 'SELECT password_hash FROM members'))[0].password_hash, /^scrypt/);
    } finally { await s.members.close(); }
});

withMembers('10 failures of a source, whatever the addresses, and a success takes back only itself', async (s) => {
    await s.register({ email: 'own@example.com' }, 'x');
    for (let i = 0; i < 9; i++) assert.deepStrictEqual(await s.login({ email: `m${i}@example.com` }), wrong);
    assert.ok((await s.login({ email: 'own@example.com' })).token, 'the own account');
    assert.deepStrictEqual(await s.login(), wrong);
    assert.deepStrictEqual(await s.login({ email: 'own@example.com' }), many);
    const { verified } = s;
    assert.deepStrictEqual(await s.login(), many);
    assert.strictEqual(s.verified, verified, 'no calculation');
    assert.ok((await s.login({ email: 'own@example.com' }, 'b')).token, 'another source');
    s.clock += 15 * MINUTE;
    assert.ok((await s.login({ email: 'own@example.com' })).token);
});

withMembers('100 failures for one address, from many sources; the owner can log in until then, and with the marked browser after it', async (s) => {
    const { device } = await s.register();
    for (let i = 0; i < 100; i++) {
        if (i % 25 === 0) assert.ok((await s.login({}, 'owner')).token, `after ${i}`);
        assert.deepStrictEqual(await s.login({ password: 'nope-nope' }, `s${Math.floor(i / 10)}`), wrong);
    }
    assert.deepStrictEqual(await s.login({}, 'owner'), many);
    assert.ok((await s.login({ device }, 'owner')).token, 'a browser that was logged in before');
    assert.deepStrictEqual(await s.login({ device: device.slice(0, -2) + (device.endsWith('AA') ? 'BB' : 'AA') }, 'owner'), many, 'a false mark');
    // Counted for addresses that nobody has too
    for (let i = 0; i < 100; i++) await s.login({ email: 'nobody@example.com' }, `t${Math.floor(i / 10)}`);
    assert.deepStrictEqual(await s.login({ email: 'nobody@example.com' }, 'u'), many);
});

withMembers('tries that a source may not make any more do not count for the address', async (s) => {
    await s.register();
    for (let i = 0; i < 150; i++) await s.login({ password: 'nope-nope' }, 'one');
    assert.ok((await s.login({}, 'owner')).token);
});

withMembers('a mark: 10 failures each, 30 together, and never more than 60 calculations of a source', async (s) => {
    const { device } = await s.register();
    const devices = [device];
    for (let i = 0; i < 4; i++) devices.push((await s.login({}, `d${i}`)).device);
    const fail = (d, source) => s.login({ device: d, password: 'nope-nope' }, source);
    for (let i = 0; i < 10; i++) assert.deepStrictEqual(await fail(devices[0], `x${i}`), wrong);
    assert.deepStrictEqual(await s.login({ device: devices[0] }, 'y'), many);
    for (const d of [1, 2]) for (let i = 0; i < 10; i++) await fail(devices[d], `z${d}${i}`);
    // 30 in all: from now on like a browser without a mark
    for (let i = 0; i < 10; i++) assert.deepStrictEqual(await fail(devices[3], 'same'), wrong);
    assert.deepStrictEqual(await fail(devices[3], 'same'), many, 'the source');

    const other = setup();
    try {
        let mark = (await other.register({}, 'flood')).device;
        for (let i = 1; i < 60; i++) { const r = await other.login({ device: mark }, 'flood'); assert.ok(r.token, String(i)); mark = r.device; }
        const { verified } = other;
        assert.deepStrictEqual(await other.login({ device: mark }, 'flood'), many);
        assert.deepStrictEqual(await other.register({ email: 'new@example.com' }, 'flood'), many);
        assert.strictEqual(other.verified, verified);
        assert.ok((await other.login({}, 'elsewhere')).token);
        other.clock += 15 * MINUTE;
        assert.ok((await other.login({ device: mark }, 'flood')).token);
    } finally { await other.members.close(); }
});

withMembers('a mark of another member is worth nothing', async (s) => {
    await s.register();
    const { device } = await s.register({ email: 'other@example.com' }, 'o');
    for (let i = 0; i < 10; i++) await s.login({ device, password: 'nope-nope' });
    assert.deepStrictEqual(await s.login({ device }), many);
});

withMembers('2 calculations at a time, 3 of one source, 20 that wait', async (s) => {
    await s.register();
    s.stop = true;
    const { verified } = s;
    const own = [1, 2, 3, 4].map(() => s.login({}, 'one'));
    assert.deepStrictEqual(await Promise.race(own), busy);
    const others = Array.from({ length: 19 }, (_, i) => s.login({}, `s${i}`));
    await tick(); await tick();
    assert.strictEqual(s.verified, verified + 2, 'two run');
    assert.deepStrictEqual(await s.login({}, 'more'), busy);
    assert.deepStrictEqual(await s.register({ email: 'new@example.com' }, 'more2'), busy);
    assert.deepStrictEqual(await s.members.add({ ...TARO, email: 'new@example.com' }), busy);
    s.release();
    assert.strictEqual((await Promise.all([...own, ...others])).filter(r => r.token).length, 22);
    assert.strictEqual(s.most, 2);
    assert.ok((await s.login({}, 'one')).token, 'nothing is left over');
});

withMembers('parallel tries cannot outrun a limit, and a busy answer is no failure', async (s) => {
    await s.register();
    let answers = [];
    for (let i = 0; i < 6; i++) answers = answers.concat(await Promise.all([1, 2, 3].map(() => s.login({ password: 'nope-nope' }))));
    assert.deepStrictEqual([answers.filter(r => r.errors[0] === 'memberWrong').length, answers.filter(r => r.errors[0] === 'memberTooMany').length], [10, 8]);
});

withMembers('the own password', async (s) => {
    const { token, device } = await s.register();
    const other = await s.login({}, 'b');
    const change = (input, t = token) => s.members.changePassword(t, { current: TARO.password, password: 'password-2', ...input }, 'a');
    assert.deepStrictEqual(await change({ password: 'short' }), { errors: ['memberPassword'] });
    assert.deepStrictEqual(await change({ confirm: 'password-3' }), { errors: ['memberConfirm'] });
    assert.deepStrictEqual(await change({ current: 'nope-nope' }), { errors: ['memberCurrent'] });
    assert.deepStrictEqual(await change({}, 'a'.repeat(43)), { errors: ['memberNeeded'] });
    const done = await change({ confirm: 'password-2' });
    assert.ok(done.device && done.device !== device);
    assert.deepStrictEqual([!!await s.members.current(token), await s.members.current(other.token)], [true, null]);
    assert.deepStrictEqual(await s.login(), wrong);
    // The mark of before is worth nothing: the failures of the source count
    for (let i = 0; i < 9; i++) await s.login({ password: 'nope-nope' });
    assert.deepStrictEqual(await s.login({ password: 'password-2', device }), many);
    assert.ok((await s.login({ password: 'password-2', device: done.device })).token);
    // Its own limit (one wrong one was above)
    for (let i = 0; i < 9; i++) assert.deepStrictEqual(await s.members.changePassword(token, { current: 'nope-nope', password: 'password-3' }, `c${i}`), { errors: ['memberCurrent'] });
    assert.deepStrictEqual(await s.members.changePassword(token, { current: 'password-2', password: 'password-3' }, 'd'), many);
});

withMembers('what changes during a calculation is not overwritten', async (s) => {
    const { token, member } = await s.register();
    const during = async (start, act) => {
        s.stop = true;
        const pending = start();
        await tick(); await tick();
        s.stop = false; // the next calculations are not held
        await act();
        s.release();
        return pending;
    };
    assert.deepStrictEqual(await during(() => s.login(), () => s.members.stop(member.id)), wrong);
    await s.members.allow(member.id);
    assert.deepStrictEqual(await during(() => s.login(), () => s.members.reset(member.id, 'password-9')), wrong);
    const { token: next } = await s.login({ password: 'password-9' });
    assert.ok(next && next !== token);
    assert.deepStrictEqual(await during(() => s.members.changePassword(next, { current: 'password-9', password: 'password-5' }, 'a'), () => s.members.reset(member.id, 'password-8')), { errors: ['memberNeeded'] });
    assert.ok((await s.login({ password: 'password-8' })).token);
});

withMembers('the name', async (s) => {
    const { token, member } = await s.register();
    assert.deepStrictEqual(await s.members.rename(token, ' '), { errors: ['memberNameLength'] });
    assert.deepStrictEqual(await s.members.rename(token, ['a']), { errors: ['memberNameLength'] });
    assert.deepStrictEqual(await s.members.rename('a'.repeat(43), 'B'), { errors: ['memberNeeded'] });
    assert.deepStrictEqual(await s.members.rename(token, ' {x} <b> '), {});
    assert.deepStrictEqual(await s.members.current(token), { ...member, name: '{x} <b>' });
});

withMembers('stop, allow again, reset and delete end the logins at once', async (s) => {
    const made = await s.members.add(TARO), { id } = made.member;
    assert.deepStrictEqual(Object.keys(made), ['member']);
    const login = async (password = TARO.password) => (await s.login({ password })).token;
    let token = await login();
    assert.deepStrictEqual(await s.members.stop(id), {});
    assert.strictEqual(await s.members.current(token), null);
    assert.strictEqual(await login(), undefined);
    await s.members.allow(id);
    assert.strictEqual(await s.members.current(token), null);
    token = await login();
    assert.deepStrictEqual(await s.members.reset(id, 'short'), { errors: ['memberPassword'] });
    assert.deepStrictEqual(await s.members.reset(id, 'password-7'), {});
    assert.strictEqual(await s.members.current(token), null);
    token = await login('password-7');
    assert.deepStrictEqual(await s.members.remove(id), {});
    assert.strictEqual(await s.members.current(token), null);
    assert.strictEqual((await query(s.dir, 'SELECT * FROM sessions')).length, 0);
    for (const act of ['stop', 'allow', 'remove']) assert.deepStrictEqual(await s.members[act](id), { errors: ['memberGone'] });
    assert.notStrictEqual((await s.members.add(TARO)).member.id, id);
});

withMembers('the list: newest first, 50 on a page, searched as text', async (s) => {
    for (let i = 1; i <= 55; i++) { s.clock += 1000; await s.members.add({ ...TARO, email: `m${i}@example.com`, name: i === 7 ? '100%_\\' : `Name ${i}` }); }
    const list = (o) => s.members.list(o);
    const first = await list();
    assert.deepStrictEqual([first.items.length, first.items[0].email, first.total, first.page, first.pages], [50, 'm55@example.com', 55, 1, 2]);
    assert.deepStrictEqual(Object.keys(first.items[0]).sort(), ['createdAt', 'email', 'id', 'isStopped', 'name']);
    const last = await list({ page: 99 });
    assert.deepStrictEqual([last.items.length, last.page, last.from], [5, 2, 51]);
    for (const [words, total] of [['M7@', 1], ['name 1', 11], ['%', 1], ['_', 1], ['\\', 1], ["'", 0], ['ｍ７@', 1]]) assert.strictEqual((await list({ words })).total, total, words);
});

test('two connections to the same file at once (Studio and the preview)', async () => {
    const site = setup(), studio = setup({ dir: site.dir, keepOpen: false });
    try {
        const all = await Promise.all([1, 2, 3, 4, 5, 6].map(i => (i % 2 ? site : studio).members.add({ ...TARO, email: `m${i}@example.com` })));
        assert.deepStrictEqual(all.map(r => r.errors), Array(6).fill(undefined));
        const same = await Promise.all([site, studio].map(s => s.members.add({ ...TARO })));
        assert.deepStrictEqual(same.map(r => (r.errors || ['ok'])[0]).sort(), ['memberDuplicate', 'ok']);
        const { token, member } = await site.login();
        await studio.members.stop(member.id);
        assert.strictEqual(await site.members.current(token), null, 'the next request of the member');
        // Deleted, then made anew by the other side
        fs.rmSync(path.join(site.dir, 'members'), { recursive: true });
        assert.strictEqual((await site.members.list()).total, 0);
        await studio.members.add(TARO);
        assert.strictEqual((await site.members.list()).total, 1);
        assert.ok((await site.login({}, 'q')).token);
    } finally { await site.members.close(); await studio.members.close(); }
});

test('a file that cannot be used is left as it is, and the reason is known', async () => {
    const newer = setup();
    await newer.register();
    await newer.members.close();
    await query(newer.dir, 'PRAGMA user_version = 2');
    const file = (dir) => path.join(dir, 'members', 'accounts.db');
    const cases = { version: fs.readFileSync(file(newer.dir)), damaged: Buffer.from('this is not a database, but a text that is long enough for a header of one'.repeat(20)), empty: Buffer.alloc(0) };
    for (const [name, content] of Object.entries(cases)) {
        const s = setup();
        fs.mkdirSync(path.join(s.dir, 'members'));
        fs.writeFileSync(file(s.dir), content);
        const no = { errors: ['memberUnavailable'] };
        try {
            assert.deepStrictEqual([await s.register(), await s.login(), await s.members.add(TARO), await s.members.stop('x'), await s.members.list()], [no, no, no, no, no], name);
            assert.strictEqual(await s.members.current('a'.repeat(43)), null);
            assert.strictEqual(s.members.problem, name === 'empty' ? 'damaged' : name);
            assert.strictEqual(s.logs.length, 1, 'said once');
            assert.ok(!s.logs[0].includes(s.dir));
            assert.ok(fs.readFileSync(file(s.dir)).equals(content));
            fs.rmSync(file(s.dir));
            assert.ok((await s.register()).member, 'usable again');
            assert.strictEqual(s.members.problem, '');
        } finally { await s.members.close(); }
    }
});

withMembers('no password and no hash is in a result or in the log', async (s) => {
    const { token, member } = await s.register();
    const said = [member, await s.members.current(token), await s.login(), await s.members.list(), await s.members.rename(token, 'x'), await s.members.reset(member.id, 'password-6'), s.logs];
    assert.ok(!/password|plain:|hash|secret/i.test(JSON.stringify(said)), JSON.stringify(said));
});

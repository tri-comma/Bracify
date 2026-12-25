import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// Issue #129: bringing over the project list of earlier versions (docs/ja/studio.md "プロジェクトの一覧の保存場所")
const require = createRequire(import.meta.url);
const H = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const migrate = require('../../server/studio-migrate.cjs');
const sqlite3 = require('sqlite3');
db.setDriver(sqlite3);
after(async () => { await db.close(); await H.removeTempDirs(); });

const P = (n, at = '2026-01-01T00:00:00.000Z') => ({ publish_host: `${n}.example.org`, publish_url: `https://${n}.example`, publish_at: at, publish_fingerprint: 'fp-' + n });

// A data.db as an earlier Studio wrote it
async function writeOld(folder, records) {
    fs.mkdirSync(path.join(folder, '_sys'), { recursive: true });
    const m = await db.openProject(folder);
    for (const r of records) await m.save('projects', r.id, r);
    await m.close();
    return path.join(folder, '_sys', 'data.db');
}
const studioLike = (dir) => {
    for (const [f, c] of [['_parts/layout.html', '<div>Bracify Studio</div>'], ['data/entity.html', '']]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
    return dir;
};

// A place with an earlier Studio, sites and a history; start() is one start of the new version
function box() {
    const root = H.tempDir('bracify-migrate-');
    const b = { root, studio: path.join(root, 'app'), data: path.join(root, 'data'), history: path.join(root, 'history.json'), base: path.join(root, 'cwd'), logs: [] };
    for (const d of [b.studio, b.data, b.base]) fs.mkdirSync(d);
    b.site = (n) => H.makeSite(path.join(root, 'sites', n), n);
    b.open = () => db.init(b.studio, { dataDir: b.data, seeds: false });
    b.start = async () => {
        await b.open();
        return migrate.importEarlierLists({ sqlite3, studioDir: b.studio, dataDir: b.data, historyFile: b.history, baseDir: b.base, logger: (m) => b.logs.push(m) });
    };
    b.now = async (records) => { await b.open(); for (const r of records) await db.save('projects', r.id, r); };
    b.list = async () => Object.fromEntries((await db.find('projects', {})).map(r => [r.id, r]));
    return b;
}

test('the earlier list comes over once, the samples stay out, and the original does not change', async () => {
    const b = box();
    const a = b.site('a');
    H.makeSite(path.join(b.base, 'rel'));
    const file = await writeOld(b.studio, [
        { id: 'studio', name: 'Bracify Studio', path: './studio', status: 'active', port: 3000 },
        { id: 'test-project', name: 'Test Project', path: './test-project', status: 'stopped', port: 3001 },
        { id: 'a', name: 'A', path: a, status: 'running', pid: 123, port: 3005, exportDir: '/x', extra: { k: 1 }, _created_at: '2026-01-01', ...P('a') },
        { id: 'rel', name: 'R', path: './rel', status: 'stopped' },
        { id: 'missing', name: 'M', path: path.join(b.root, 'nowhere') }
    ]);
    const before = H.snapshot(b.studio);
    assert.deepStrictEqual(await b.start(), { added: 3, late: false, failed: [] });
    const list = await b.list();
    assert.deepStrictEqual(Object.keys(list).sort(), ['a', 'missing', 'rel']);
    assert.deepStrictEqual(list.a, { id: 'a', name: 'A', path: a, status: 'stopped', pid: '', port: 3005, exportDir: '/x', extra: { k: 1 }, _created_at: '2026-01-01', ...P('a') });
    assert.strictEqual(list.rel.path, path.join(b.base, 'rel'));
    assert.deepStrictEqual(H.snapshot(b.studio), before);
    assert.deepStrictEqual(fs.readdirSync(b.data), ['data.db'], 'no copy is left');
    // Never read again, even when it changes: what was changed or removed since stays so
    await db.save('projects', 'a', { ...list.a, removed: true });
    await db.remove('projects', { id: 'rel' });
    await writeOld(b.studio, [{ id: 'z', name: 'Z', path: a }]);
    await b.open();
    assert.deepStrictEqual(await b.start(), { added: 0, late: false, failed: [] });
    assert.deepStrictEqual(Object.keys(await b.list()).sort(), ['a', 'missing']);
    assert.ok(fs.existsSync(file));
});

test('the samples stay when they are real: a folder that exists, a server, an export folder; never Studio\'s own folder', async () => {
    const S = { id: 'studio', name: 'S', path: './studio' }, T = { id: 'test-project', name: 'T', path: './test-project' };
    const kept = async (records, prepare = () => { }) => { const b = box(); prepare(b); await writeOld(b.studio, records); await b.start(); return Object.keys(await b.list()).sort(); };
    assert.deepStrictEqual(await kept([S, T], (b) => H.makeSite(path.join(b.base, 'test-project'))), ['test-project']);
    assert.deepStrictEqual(await kept([{ ...S, ...P('s') }, { ...T, exportDir: '/x' }]), ['studio', 'test-project']);
    assert.deepStrictEqual(await kept([{ ...S, path: '/elsewhere' }]), ['studio'], 'edited by the user');
    if (process.platform !== 'win32') {
        const own = (b) => fs.symlinkSync(b.studio, path.join(b.base, 'studio'));
        assert.deepStrictEqual(await kept([S, T], own), []);
        assert.deepStrictEqual(await kept([{ ...S, ...P('s') }], own), ['studio']);
    }
});

test('the data file of the samples is not read, also when it is left from an earlier version', async () => {
    const b = box();
    fs.mkdirSync(path.join(b.studio, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(b.studio, '_sys', 'data', 'projects.json'), '[{"id":"studio","name":"S","path":"./studio"}]');
    await b.start();
    assert.deepStrictEqual(await b.list(), {});
});

test('history: a folder becomes a project, a Studio folder gives its list, a disk that is not connected waits', async () => {
    const b = box();
    const site = b.site('site'), other = studioLike(path.join(b.root, 'old-studio')), away = path.join(b.root, 'disk');
    await writeOld(other, [{ id: 'o', name: 'O', path: b.site('o') }]);
    fs.writeFileSync(b.history, JSON.stringify([site, other, away, 5, 'relative']));
    const before = fs.readFileSync(b.history);
    assert.deepStrictEqual(await b.start(), { added: 2, late: false, failed: [] });
    const list = Object.values(await b.list());
    assert.deepStrictEqual(list.map(r => [r.name, r.path]).sort(), [['O', path.join(b.root, 'sites', 'o')], ['site', site]]);
    // Removed from the list, then restarted: it does not come back
    const id = list.find(r => r.name === 'site').id;
    await db.save('projects', id, { ...(await b.list())[id], removed: true });
    assert.strictEqual((await b.start()).added, 0);
    H.makeSite(away);
    assert.deepStrictEqual(await b.start(), { added: 1, late: true, failed: [] });
    assert.deepStrictEqual(Object.values(await b.list()).map(r => r.name).sort(), ['O', 'disk', 'site']);
    assert.strictEqual((await b.start()).added, 0);
    assert.deepStrictEqual(fs.readFileSync(b.history), before);
});

test('a history that is not JSON does not stop anything', async () => {
    const b = box();
    fs.writeFileSync(b.history, '{broken');
    assert.deepStrictEqual(await b.start(), { added: 0, late: false, failed: [] });
});

test('the same folder: which id, server and settings stay', async (t) => {
    const run = async (present, incoming) => {
        const b = box(), dir = b.site('x');
        const at = (r) => ({ ...r, path: r.path || dir });
        await b.now(present.map(at));
        await writeOld(b.studio, incoming.map(at));
        const { added } = await b.start();
        const list = Object.fromEntries(Object.entries(await b.list()).map(([k, { path: p, ...r }]) => [k, r]));
        return { added, list, logs: b.logs.join('\n') };
    };
    const now = { id: 'now', name: 'Now', port: 1, exportDir: '/now' }, old = { id: 'old', name: 'Old', port: 2, exportDir: '/old' };
    await t.test('no server on either side: skipped', async () => {
        assert.deepStrictEqual((await run([now], [old])).list, { now });
    });
    await t.test('only the present one has a server: skipped', async () => {
        assert.deepStrictEqual((await run([{ ...now, ...P('n') }], [old])).list, { now: { ...now, ...P('n') } });
    });
    await t.test('only the earlier one has a server: its id and server, the rest from the present one', async () => {
        const r = await run([now], [{ ...old, ...P('o') }]);
        assert.deepStrictEqual(r.list, { old: { ...now, id: 'old', ...P('o') } });
        assert.strictEqual(r.added, 0);
        assert.deepStrictEqual((await run([{ ...now, removed: true, removed_at: 'T' }], [{ ...old, ...P('o') }])).list, { old: { ...now, id: 'old', removed: true, removed_at: 'T', ...P('o') } });
    });
    await t.test('the same, but another project uses that id: the present one stays, and the log says so', async () => {
        const user = { id: 'old', name: 'User', path: '/another' };
        const r = await run([now, user], [{ ...old, ...P('o') }]);
        assert.deepStrictEqual(r.list, { now, old: { id: 'old', name: 'User' } });
        assert.match(r.logs, /its id is used by another project/);
    });
    await t.test('both have a server under one id: the later publish', async () => {
        const present = { ...now, id: 'old', ...P('n', '2026-02-01') };
        assert.deepStrictEqual((await run([present], [{ ...old, ...P('o', '2026-01-01') }])).list, { old: present });
        assert.deepStrictEqual((await run([present], [{ ...old, ...P('o', '2026-03-01') }])).list, { old: { ...now, id: 'old', ...P('o', '2026-03-01') } });
    });
    await t.test('both have a server under different ids: two sites, both stay; hidden when the present one is', async () => {
        const n = { ...now, ...P('n') }, o = { ...old, ...P('o') };
        const both = await run([n], [o]);
        assert.deepStrictEqual(both.list, { now: n, old: { ...o, status: 'stopped', pid: '' } });
        const hidden = { ...n, removed: true, removed_at: 'T' };
        const kept = await run([hidden], [o]);
        assert.strictEqual(kept.added, 0, 'nothing appears in the list');
        assert.deepStrictEqual(kept.list, { now: hidden, old: { ...o, status: 'stopped', pid: '', removed: true, removed_at: 'T' } });
    });
    await t.test('of a visible and a hidden record the visible one gets the server', async () => {
        const hidden = { id: 'aaa', name: 'H', removed: true };
        assert.deepStrictEqual((await run([hidden, now], [{ ...old, ...P('o') }])).list, { aaa: hidden, old: { ...now, id: 'old', ...P('o') } });
    });
    await t.test('two records of one folder in the earlier list: both come over', async () => {
        assert.deepStrictEqual(Object.keys((await run([], [{ ...old, ...P('o') }, { ...now, ...P('n') }])).list).sort(), ['now', 'old']);
    });
});

test('the same id with another folder: a new id without the server when the folder exists, else skipped', async () => {
    const b = box(), a = b.site('a'), c = b.site('c');
    await b.now([{ id: 'i', name: 'Moved', path: a, ...P('i') }, { id: 'j', name: 'J', path: a }]);
    await writeOld(b.studio, [{ id: 'i', name: 'Copy', path: c, port: 9, ...P('i') }, { id: 'j', name: 'Before', path: path.join(b.root, 'gone') }]);
    assert.strictEqual((await b.start()).added, 1);
    const list = await b.list();
    assert.strictEqual(list.i.name, 'Moved');
    assert.strictEqual(list.j.name, 'J');
    const copy = Object.values(list).find(r => r.name === 'Copy');
    assert.deepStrictEqual(copy, { id: copy.id, name: 'Copy', path: c, port: 9, status: 'stopped', pid: '' });
});

test('a list that cannot be read: reported once, tried again silently, brought over later', async () => {
    const b = box();
    const file = await writeOld(b.studio, [{ id: 'a', name: 'A', path: b.site('a') }]);
    const good = fs.readFileSync(file);
    fs.writeFileSync(file, 'not a database, only text '.repeat(100));
    const broken = fs.readFileSync(file);
    assert.deepStrictEqual(await b.start(), { added: 0, late: false, failed: [file] });
    assert.deepStrictEqual(await b.start(), { added: 0, late: false, failed: [file] }, 'asked again until the user decides');
    await migrate.skipSources([file]);
    assert.deepStrictEqual(await b.start(), { added: 0, late: false, failed: [] });
    assert.ok(b.logs.some(l => l.includes('could not read')));
    assert.ok(fs.readFileSync(file).equals(broken));
    assert.deepStrictEqual(fs.readdirSync(b.data), ['data.db']);
    fs.writeFileSync(file, good);
    assert.deepStrictEqual(await b.start(), { added: 1, late: true, failed: [] });
});

test('a list damaged in the middle is not half brought over', async () => {
    const b = box();
    const file = await writeOld(b.studio, Array.from({ length: 200 }, (_, i) => ({ id: 'p' + i, name: 'x'.repeat(200), path: '/p' + i })));
    const bytes = fs.readFileSync(file);
    bytes.fill(0xff, bytes.length - 6 * 4096, bytes.length - 4096);
    fs.writeFileSync(file, bytes);
    assert.deepStrictEqual((await b.start()).failed, [file]);
    assert.deepStrictEqual(await b.list(), {});
});

test('a Studio that was killed while it wrote: its journal is used, on the copy only', async () => {
    const b = box();
    const file = await writeOld(b.studio, Array.from({ length: 50 }, (_, i) => ({ id: 'p' + i, name: 'before', path: '/p' + i })));
    // A large change that is cut off before its commit; the tiny cache makes SQLite write to the file early
    const script = `const s=require(${JSON.stringify(require.resolve('sqlite3'))});const d=new s.Database(${JSON.stringify(file)});d.serialize(()=>{d.run('PRAGMA cache_size=1');d.run('BEGIN IMMEDIATE');d.run("UPDATE data_records SET value = replace(value,'before','after') || '${' '.repeat(3000)}'",()=>process.kill(process.pid,'SIGKILL'))})`;
    spawnSync(process.execPath, ['-e', script]);
    assert.ok(fs.existsSync(file + '-journal') && fs.statSync(file + '-journal').size > 0, 'control: a journal is left');
    const before = H.snapshot(b.studio);
    assert.deepStrictEqual(await b.start(), { added: 50, late: false, failed: [] });
    assert.ok(Object.values(await b.list()).every(r => r.name === 'before'));
    assert.deepStrictEqual(H.snapshot(b.studio), before);
});

test('an import that is cut off starts over: nothing of that source is kept', async (t) => {
    const b = box();
    await writeOld(b.studio, [{ id: 'a', name: 'A', path: b.site('a') }, { id: 'b', name: 'B', path: b.site('b') }]);
    const { transaction } = db;
    t.mock.method(db, 'transaction', (fn) => transaction((adapter) => fn(new Proxy(adapter, {
        get: (o, k) => k === '_put' ? async (e, id, v) => { if (id === 'b') throw new Error('cut off'); return o._put(e, id, v); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k]
    }))));
    await assert.rejects(b.start(), /cut off/);
    t.mock.restoreAll();
    assert.deepStrictEqual(await b.list(), {});
    assert.strictEqual((await b.start()).added, 2);
});

test('copies left by a crash are cleared at the next start, other files of the folder are not', async () => {
    const b = box();
    const left = path.join(b.data, 'import-0123456789ab');
    fs.mkdirSync(left); fs.writeFileSync(path.join(left, 'data.db'), 'x');
    const mine = path.join(b.data, 'import-mine');
    fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'data.db'), 'x'); fs.writeFileSync(path.join(b.data, 'id_ed25519'), 'key');
    await b.start();
    assert.deepStrictEqual(fs.readdirSync(b.data).sort(), ['data.db', 'id_ed25519', 'import-mine']);
});

test('a damaged new list: found by the check, kept under another name, and the earlier one comes over again', async () => {
    const b = box();
    await writeOld(b.studio, [{ id: 'a', name: 'A', path: b.site('a') }]);
    await b.start();
    await db.quickCheck();
    for (let i = 0; i < 200; i++) await db.save('projects', 'x' + i, { id: 'x' + i, name: 'x'.repeat(200) });
    await db.close();
    const file = path.join(b.data, 'data.db');
    const bytes = fs.readFileSync(file);
    bytes.fill(0xff, bytes.length - 6 * 4096, bytes.length - 4096);
    fs.writeFileSync(file, bytes);
    await assert.rejects((async () => { await b.open(); await db.quickCheck(); })(), (e) => /^SQLITE_(CORRUPT|NOTADB)/.test(e.code));
    await db.close();
    fs.writeFileSync(file + '-journal', 'j');
    const now = new Date('2026-12-25T01:02:03Z');
    const kept = migrate.setAsideDatabase(b.data, now);
    assert.strictEqual(path.basename(kept), 'data.db.broken-20261225-010203');
    assert.ok(fs.readFileSync(kept).equals(bytes));
    assert.ok(fs.existsSync(kept + '-journal') && !fs.existsSync(file) && !fs.existsSync(file + '-journal'));
    assert.strictEqual((await b.start()).added, 1);
    await db.close();
    assert.notStrictEqual(migrate.setAsideDatabase(b.data, now), kept, 'an earlier one is not written over');
    assert.ok(fs.readFileSync(kept).equals(bytes));
});

test('a damaged project in a good list is left out and noted; the others come over', async () => {
    const b = box();
    const file = await writeOld(b.studio, ['a', 'bad', 'list', 'z'].map(id => ({ id, name: id, path: '/' + id })));
    const handle = await new Promise((resolve, reject) => { const h = new sqlite3.Database(file, e => e ? reject(e) : resolve(h)); });
    const run = (sql) => new Promise((resolve, reject) => handle.run(sql, e => e ? reject(e) : resolve()));
    await run("UPDATE data_records SET value = '{\"id\":\"bad\", \"na' WHERE id = 'bad'");
    await run("UPDATE data_records SET value = '[1]' WHERE id = 'list'");
    await new Promise(r => handle.close(r));
    const before = fs.readFileSync(file);
    assert.deepStrictEqual(await b.start(), { added: 2, late: false, failed: [] });
    assert.deepStrictEqual(Object.keys(await b.list()).sort(), ['a', 'z']);
    assert.ok(b.logs.some(l => l.includes(file) && l.includes('2 damaged project(s) left out') && l.includes('bad, list')));
    const [row] = await db.transaction(adapter => adapter._all("SELECT value FROM config WHERE name = ?", ['studio_import:' + file]));
    assert.deepStrictEqual([JSON.parse(row.value).state, JSON.parse(row.value).skipped], ['done', ['bad', 'list']]);
    assert.ok(fs.readFileSync(file).equals(before));
    assert.strictEqual((await b.start()).added, 0);
});

test('history: the home folder and a whole disk are not brought over; the ones of an earlier list are', async () => {
    const b = box(), saved = process.env.HOME, home = path.join(b.root, 'users', 'me');
    const profile = process.env.USERPROFILE;
    H.makeSite(home);
    process.env.HOME = process.env.USERPROFILE = home;
    try {
        const users = path.dirname(home), site = H.makeSite(path.join(home, 'site'));
        await writeOld(b.studio, [{ id: 'h', name: 'H', path: home }]);
        fs.writeFileSync(b.history, JSON.stringify([path.parse(home).root, home, users, site]));
        assert.strictEqual((await b.start()).added, 2);
        assert.deepStrictEqual(Object.values(await b.list()).map(r => r.path).sort(), [home, site].sort());
        for (const f of [path.parse(home).root, home, users]) assert.ok(b.logs.some(l => l.includes(`${f} was not brought over`)), f);
    } finally {
        process.env.HOME = saved;
        if (profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = profile;
    }
});

test('a folder that does not answer is not taken for one that is gone: looked at again at the next start', async (t) => {
    const b = box(), away = b.site('away'), sample = H.makeSite(path.join(b.base, 'test-project'));
    await b.now([{ id: 'i', name: 'Now', path: b.site('now') }]);
    await writeOld(b.studio, [{ id: 'i', name: 'Copy', path: away }, { id: 'test-project', name: 'T', path: './test-project' }, { id: 'a', name: 'A', path: b.site('a') }]);
    const real = fs.promises.stat, held = [];
    t.mock.method(fs.promises, 'stat', (p, ...rest) => p === away || p === sample ? new Promise((_, reject) => held.push(reject)) : real.call(fs.promises, p, ...rest));
    const giveUp = async () => { for (const r of held.splice(0)) r(new Error('gone')); await new Promise(r => setTimeout(r, 20)); };
    const names = async () => Object.values(await b.list()).map(r => r.name).sort();
    assert.deepStrictEqual(await b.start(), { added: 1, late: false, failed: [] });
    assert.deepStrictEqual(await names(), ['A', 'Now']);
    assert.ok(b.logs.some(l => l.includes('did not answer') && l.includes('test-project') && / i(,|$)/.test(l)));
    await giveUp();
    // Taken out of the list meanwhile: only the ones left over are looked at
    await db.remove('projects', { id: 'a' });
    assert.strictEqual((await b.start()).added, 0);
    await giveUp();
    t.mock.restoreAll();
    assert.deepStrictEqual(await b.start(), { added: 2, late: true, failed: [] });
    assert.deepStrictEqual(await names(), ['Copy', 'Now', 'T']);
    assert.strictEqual((await b.start()).added, 0);
});

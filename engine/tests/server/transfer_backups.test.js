import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { FORM, startStudio } = require('../helpers/transfer.cjs');
const { removeTempDirs, tempDir } = require('../helpers/studio.cjs');
const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
const { StudioBackups } = require('../../server/studio-backups.cjs');
const sqlite3 = require('sqlite3');
const crypto = require('crypto');
const { JSDOM } = require('jsdom');

// Backups of the data (#131): made, listed, restored. docs/ja/data-transfer.md

let s;
test.before(async () => { s = await startStudio(); });
test.after(async () => { await s.stop(); removeTempDirs(); });

const PAGE = { 'a.html': FORM('items', '<input name="title"><input type="password" name="pw">') };
const ITEMS = { items: [{ id: '1', title: 'A', pw: 'SECRETPW' }, { id: '2', title: 'B' }], news: [{ id: 'n', text: 'N' }] };
const folder = (p) => path.join(p.dir, '_sys', 'backups');
const swap = (t, object, name, fn) => { const real = object[name]; object[name] = function (...args) { return fn.call(this, real, ...args); }; t.after(() => { object[name] = real; }); return () => { object[name] = real; }; };
const sql = (file, statements) => new Promise((resolve, reject) => { const d = new sqlite3.Database(file, () => d.exec(statements, (e) => d.close(() => (e ? reject(e) : resolve())))); });

test('make, change, restore: exactly as it was, passwords too; and back again from "Before a restore"', async () => {
    const p = await s.project(PAGE, ITEMS);
    const before = [await p.raw('items'), await p.raw('news')];
    const { name } = await p.backup();
    assert.match(name, /^\d{8}-\d{9}-manual-[0-9a-f]{4}\.db$/);
    assert.strictEqual(fs.readFileSync(path.join(folder(p), '.gitignore'), 'utf8'), '*\n');
    if (process.platform !== 'win32') assert.deepStrictEqual([fs.statSync(folder(p)).mode & 0o777, fs.statSync(path.join(folder(p), name)).mode & 0o777], [0o700, 0o600]);
    assert.strictEqual((await p.source('restore', `&backup=${name}`)).isSame, true);
    await p.importFile('items', 'id,title\n1,CHANGED', { mode: 'replace' });
    const changed = await p.raw('items');
    const r = await p.restore(name);
    assert.deepStrictEqual([r.done, r.chosen], ['restored', ['items']]);
    assert.deepStrictEqual([await p.raw('items'), await p.raw('news')], before);
    const { items } = await p.source('backups');
    assert.deepStrictEqual(items.map(i => [i.label, i.about, i.damaged]), [['Before a restore', 'items', false], ['Before an import', 'items', false], ['Made by you', '', false]]);
    await p.restore(items[0].name);
    assert.deepStrictEqual(await p.raw('items'), changed);
    for (const page of ['backups', 'restore', 'index']) assert.ok(!(await s.page(`/data/${page}.html?project=${p.id}&backup=${name}`)).includes('SECRETPW'), page);
});

test('what is chosen at first: only what the operation changed, and nothing that would lose newer records', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '3', title: 'new' }]);
    await p.put('later', [{ id: 'x', a: 1 }]);
    await p.put('news', [{ id: 'n', text: 'M' }]);
    const shown = await p.source('restore', `&backup=${name}`);
    assert.deepStrictEqual(shown.rows.map(r => [r.entity, r.now, r.after, r.lost, r.isChecked, r.onlyNow]), [['items', 3, 2, 1, false, false], ['later', 1, 0, 1, false, true], ['news', 1, 1, 0, true, false]]);
    assert.match((await p.restore(name, [])).error, /Choose at least one/);
    await p.restore(name, ['later', 'nonsense', 'news']);
    assert.deepStrictEqual([(await p.all('items')).length, await p.raw('later'), (await p.all('news'))[0].text], [3, [], 'N']);
    await p.importFile('items', 'title\nX');
    const auto = p.backups().find(b => b.includes('-import-'));
    await p.put('news', [{ id: 'n', text: 'Z' }]);
    assert.deepStrictEqual((await p.source('restore', `&backup=${auto}`)).rows.filter(r => r.isChecked).map(r => r.entity), ['items']);
});

test('the data files stay as they are, and do not take the restored data back', async () => {
    const p = await s.project({ ...PAGE, '_sys/data/news.json': [{ id: 1, text: 'one' }] });
    await p.all('news');
    const { name } = await p.backup();
    await p.importFile('news', 'id,text\n1,two', { mode: 'update' });
    const file = path.join(p.dir, '_sys', 'data', 'news.json');
    const written = fs.readFileSync(file, 'utf8');
    assert.match(written, /two/);
    await p.restore(name);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), written);
    assert.deepStrictEqual((await p.all('news')).map(r => r.text), ['one']);
    const sync = await p.source('sync', '&entity=news');
    assert.deepStrictEqual([sync.dataChanged || sync.conflict, (await p.all('news'))[0].text], [true, 'one']);
});

test('"Use the file" makes a backup first, and does nothing when it cannot', async () => {
    const p = await s.project({ 'a.html': FORM('news', '<input name="text">'), '_sys/data/news.json': [{ id: 1, text: 'one' }] });
    await p.all('news');
    await p.own(m => m.save('news', '1', { text: 'by a form' }));
    const url = `/_sys/studio/records/sync?project=${p.id}&entity=news`;
    const use = async (expect) => s.post(url, { use: 'file', expect, 'data-t-redirect': `/data/entity.html?project=${p.id}&entity=news` });
    const errorOf = (r) => r.error;
    fs.writeFileSync(folder(p), 'x');
    const { dataHash } = await p.source('sync', '&entity=news');
    assert.match(errorOf(await use(dataHash)), /^Nothing was changed, because the backup could not be made/);
    assert.strictEqual((await p.all('news'))[0].text, 'by a form');
    fs.rmSync(folder(p));
    assert.match(errorOf(await use('old')), /The data changed after this screen was shown/);
    assert.deepStrictEqual(p.backups(), []);
    assert.strictEqual(errorOf(await use(dataHash)), null);
    assert.strictEqual((await p.all('news'))[0].text, 'one');
    const [b] = p.backups();
    assert.match(b, /-file-/);
    await p.restore(b);
    assert.strictEqual((await p.all('news'))[0].text, 'by a form');
});

test('names that are not in the list: paths, links, folders and other files', async (t) => {
    const p = await s.project(PAGE, ITEMS), q = await s.project(PAGE, ITEMS);
    const { name } = await p.backup(), { name: other } = await q.backup();
    const outside = path.join(folder(q), other);
    const link = '20260101-000000000-manual-0000.db', dir = '20260101-000000001-manual-0000.db';
    fs.mkdirSync(path.join(folder(p), dir));
    let linked = true;
    try { fs.symlinkSync(outside, path.join(folder(p), link)); } catch (e) { linked = false; t.diagnostic('no links here'); }
    fs.writeFileSync(path.join(folder(p), 'notes.db'), 'x');
    assert.deepStrictEqual((await p.source('backups')).items.map(i => i.name), [name]);
    const before = await p.raw('items');
    for (const bad of [`../../../${path.basename(q.dir)}/_sys/backups/${other}`, outside, other, '../data.db', '..\\data.db', link, dir, 'notes.db', '.gitignore', '', `${name}\u0000`]) {
        assert.deepStrictEqual(await p.source('restore', `&backup=${encodeURIComponent(bad)}`), { found: false }, bad);
        const r = await s.post(p.url('backups/restore'), { backup: bad, expect: 'x', entity: 'items' });
        assert.match(r.error, /not in the list any more/, bad);
        const d = await s.post(p.url('backups/delete'), { backup: bad });
        assert.match(d.error, /not in the list any more/, bad);
    }
    assert.ok(fs.existsSync(outside) && fs.existsSync(path.join(p.dir, '_sys', 'data.db')) && (!linked || fs.lstatSync(path.join(folder(p), link))));
    assert.deepStrictEqual(await p.raw('items'), before);
    await s.post(p.url('backups/delete'), { backup: name });
    assert.deepStrictEqual((await p.source('backups')).items, []);
});

test('the folder is a link: nothing is written there', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const away = tempDir('bracify-away-');
    try { fs.symlinkSync(away, folder(p), 'dir'); } catch (e) { return t.skip('no links here'); }
    assert.match((await p.backup()).error, /is not a folder/);
    assert.deepStrictEqual(fs.readdirSync(away), []);
});

test('damaged backups and files that are something else are not restored', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    const good = fs.readFileSync(path.join(folder(p), name));
    await p.put('items', [{ id: '1', title: 'now' }]);
    const before = await p.raw('items');
    const make = async (i, content, statements) => {
        const n = `20260101-00000000${i}-manual-0000.db`, file = path.join(folder(p), n);
        fs.writeFileSync(file, content);
        if (statements) await sql(file, statements);
        return n;
    };
    const cut = Buffer.from(good); cut.fill(0xff, 4096 + 8);
    const cases = {
        'half of it': await make(0, good.subarray(0, good.length / 2)),
        'broken pages': await make(1, cut),
        'no database': await make(2, 'hello'),
        'empty': await make(3, ''),
        'another version': await make(4, good, "UPDATE backup_info SET value = '9' WHERE key = 'version'"),
        'a value that is no JSON': await make(5, good, "UPDATE data_records SET value = '{oops' WHERE entity = 'news'"),
        'JSON with a NUL at its end': await make(6, good, "UPDATE data_records SET value = value || char(0) WHERE entity = 'news'"),
        'a view for the table': await make(7, good, "CREATE TABLE x AS SELECT * FROM data_records; DROP TABLE data_records; CREATE VIEW data_records AS SELECT * FROM x"),
        'a virtual table': await make(8, good, "DROP TABLE data_records; CREATE VIRTUAL TABLE data_records USING fts5(entity, id, value)").catch(() => null),
        'the same id twice': await make(9, good, "CREATE TABLE x AS SELECT * FROM data_records; DROP TABLE data_records; ALTER TABLE x RENAME TO data_records; INSERT INTO data_records SELECT * FROM data_records")
    };
    for (const [what, n] of Object.entries(cases)) {
        if (!n) continue;
        const shown = await p.source('restore', `&backup=${n}`);
        assert.deepStrictEqual([shown.damaged, !!shown.canRestore], [true, false], what);
        const r = await s.post(p.url('backups/restore'), { backup: n, expect: '', entity: 'items' });
        assert.match(r.error, /damaged/, what);
    }
    assert.deepStrictEqual(await p.raw('items'), before);
    assert.strictEqual((await p.source('backups')).items.filter(i => i.damaged).length >= 6, true);
    assert.strictEqual((await p.restore(name, ['items'])).done, 'restored');
});

test('older data: values that are lists or null can be kept and restored; a value that is no JSON stops, and says where', async () => {
    const p = await s.project(PAGE, { items: [{ id: '1', title: 'A' }], old: [{ id: 'a', raw: '[1,2]' }, { id: 'b', raw: 'null' }, { id: 'c', raw: '"text"' }] });
    const { name } = await p.backup();
    const before = await p.raw('old');
    await p.own(m => m.projectDB._run("DELETE FROM data_records WHERE entity = 'old'"));
    await p.restore(name, ['old']);
    assert.deepStrictEqual(await p.raw('old'), before);
    assert.strictEqual((await p.importFile('items', 'title\nB')).after.isDone, true);
    assert.strictEqual((await (await p.check('old', 'x\n1')).screen()).canImport, true);
    await p.put('broken', [{ id: 'z9', raw: '{"a":SECRETVALUE' }]);
    const r = await p.importFile('items', 'title\nC');
    assert.match(r.after.notice, /the record "z9" of broken is damaged/);
    assert.ok(!r.after.notice.includes('SECRETVALUE') && !s.logs.join('\n').includes('SECRETVALUE'));
    assert.strictEqual((await p.all('items')).length, 2);
});

test('data moved from the table of an old version does not come back after a replacement or a restore', async () => {
    const p = await s.project({ 'a.html': FORM('site', '<input name="name">') });
    await p.own(async (m) => { await m.projectDB._run("CREATE TABLE kv_store (name TEXT PRIMARY KEY, data TEXT)"); await m.projectDB._run("INSERT INTO kv_store VALUES ('site', '{\"name\":\"old\"}')"); await m.projectDB._run("INSERT INTO kv_store VALUES ('list', '[1]')"); });
    assert.deepStrictEqual((await p.all('site')).map(r => r.name), ['old']);
    await p.put('site', [{ id: '2', name: 'second' }]); // one record alone would only be updated
    const names = async () => (await p.all('site')).map(r => r.name); // opens the data anew each time
    const both = await p.backup();
    assert.strictEqual((await p.importFile('site', 'id,name\n3,new', { mode: 'replace' })).after.result.text, '1 added, 0 updated, 2 removed');
    assert.deepStrictEqual([await names(), await names()], [['new'], ['new']]);
    const { name } = await p.backup();
    await p.restore(both.name, ['site']);
    assert.deepStrictEqual(await names(), ['old', 'second']);
    await p.restore(name, ['site']);
    assert.deepStrictEqual([await names(), await names()], [['new'], ['new']]);
});

test('a restore that fails, or data that changed, leaves the data as it is', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    const before = await p.raw('items');
    for (const failAt of ['COMMIT', 'INSERT INTO main.data_records', 'ATTACH']) {
        let armed = false;
        const back1 = swap(t, SQLiteAdapter.prototype, 'restoreFrom', async function (real, ...args) { armed = true; try { return await real.apply(this, args); } finally { armed = false; } });
        const fail = (key) => swap(t, SQLiteAdapter.prototype, key, async function (real, q, ...rest) { if (armed && q.startsWith(failAt)) throw new Error('SECRETDISK'); return real.call(this, q, ...rest); });
        const backs = [back1, fail('_run'), fail('_change')];
        const r = await p.restore(name);
        backs.forEach(b => b());
        assert.match(r.error, /nothing was changed/, failAt);
        assert.deepStrictEqual(await p.raw('items'), before, failAt);
    }
    assert.ok(!s.logs.join('\n').includes('SECRETDISK'));
    const back = swap(t, StudioBackups.prototype, 'create', async function (real, ...args) { const n = await real.apply(this, args); await p.put('news', [{ id: 'late' }]); return n; });
    const r = await p.restore(name);
    back();
    assert.match(r.error, /^The data may have changed after this screen was shown, so nothing was changed\. Check the numbers again\.$/);
    assert.strictEqual((await p.all('news')).length, 2);
    assert.deepStrictEqual(await p.raw('items'), before);
    fs.renameSync(folder(p), folder(p) + '-x');
    fs.mkdirSync(folder(p));
    fs.copyFileSync(path.join(folder(p) + '-x', name), path.join(folder(p), name));
    const back2 = swap(t, StudioBackups.prototype, 'rename', async () => { throw Object.assign(new Error('no'), { code: 'ENOSPC' }); });
    assert.match((await p.restore(name)).error, /^Nothing was changed, because the backup could not be made: there is not enough free space/);
    back2();
    assert.deepStrictEqual(await p.raw('items'), before);
    assert.deepStrictEqual(fs.readdirSync(folder(p)).filter(n => n.includes('partial')), []);
});

test('the data changes after the restore screen is shown: nothing is restored', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    const { expect } = await p.source('restore', `&backup=${name}`);
    await p.put('items', [{ id: '9', title: 'sent by a visitor' }]);
    const before = await p.raw('items'), backups = p.backups();
    const r = await s.post(p.url('backups/restore'), { backup: name, expect, entity: 'items' });
    assert.match(r.error, /^The data may have changed after this screen was shown, so nothing was changed\. Check the numbers again\.$/);
    assert.deepStrictEqual([await p.raw('items'), p.backups()], [before, backups]);
});

test('the fingerprints of the screens: the same while Studio runs, another value after a new start', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    const c = await p.check('items', 'title\nC');
    const both = async () => [(await p.source('restore', `&backup=${name}`)).expect, (await c.screen()).expect];
    const old = await both(), before = await p.raw('items');
    assert.deepStrictEqual(await both(), old);
    // The key is the only thing that a new start changes here
    const data = s.server.studioData, key = data.sealKey;
    assert.ok(!key.equals(new data.constructor(s.server).sealKey));
    data.sealKey = new data.constructor(s.server).sealKey;
    const now = await both();
    assert.ok(now.every((v, i) => /^[0-9a-f]{64}$/.test(v) && v !== old[i]));
    const post = (expect) => s.post(p.url('backups/restore'), { backup: name, expect, entity: 'items' });
    assert.match((await post(old[0])).error, /^The data may have changed/);
    await c.run(old[1]);
    assert.ok(!(await c.screen()).isDone);
    assert.deepStrictEqual([await p.raw('items'), p.backups()], [before, [name]]);
    // Made with the value that changes at each start
    const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
    const shown = JSON.stringify([sha(fs.readFileSync(path.join(folder(p), name))), await p.own(m => m.fingerprints())]);
    assert.ok(![old[0], now[0]].includes(sha(shown)));
    assert.strictEqual(now[0], crypto.createHmac('sha256', data.sealKey).update(shown).digest('hex'));
    await c.run(now[1]);
    assert.strictEqual((await c.screen()).isDone, true);
    assert.strictEqual((await post((await both())[0])).error, null);
});

test('the folder of the backups is a file: one reason on the restore screen, which does not blame the backup', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    const { expect } = await p.source('restore', `&backup=${name}`);
    fs.renameSync(folder(p), folder(p) + '-x');
    fs.writeFileSync(folder(p), 'x');
    const address = `/data/restore.html?project=${p.id}&backup=${name}`;
    const errors = async (url) => Array.from(new JSDOM(await s.page(url)).window.document.querySelectorAll('.message-error, .message-warning'), e => e.textContent.trim());
    assert.deepStrictEqual(await errors(address), ['The backup or the data could not be read. Go back and try again.']);
    const { error } = await s.post(p.url('backups/restore'), { backup: name, expect, entity: 'items', 'data-t-redirect': address });
    assert.ok(error);
    assert.deepStrictEqual(await errors(`${address}&error=${encodeURIComponent(error)}`), [error]);
});

test('a backup holds neither the data of an external database nor names that cannot be used', async () => {
    const p = await s.project(PAGE, { items: ITEMS.items, routed: [{ id: 'x', a: 1 }], '../bad': [{ id: 'y', a: 1 }] });
    await p.own(m => m.projectDB.saveConfig('db', [{ target_entity: 'routed', engine: 'sqlite', option: { storage: path.join(tempDir('bracify-external-'), 'x.db') } }]));
    // The other database, the way to it, and what an earlier time left of this entity in the built-in one
    const external = () => p.own(async (m) => [await m.find('routed', {}), await m.projectDB._all("SELECT name, value FROM config WHERE name NOT LIKE 'seed%' ORDER BY name"), await m.projectDB._rows('routed')]);
    await p.own(m => m.save('routed', 'e1', { a: 'outside' }));
    const { name } = await p.backup();
    const entities = await new Promise((resolve, reject) => { const d = new sqlite3.Database(path.join(folder(p), name), sqlite3.OPEN_READONLY, () => d.all('SELECT DISTINCT entity FROM data_records', (e, rows) => d.close(() => (e ? reject(e) : resolve(rows.map(r => r.entity)))))); });
    assert.deepStrictEqual(entities, ['items']);

    // Restored from a backup that does have the entity: one made before it was moved to the other database
    const old = '20260101-000000000-manual-0000.db';
    fs.copyFileSync(path.join(folder(p), name), path.join(folder(p), old));
    await sql(path.join(folder(p), old), "INSERT INTO data_records VALUES ('routed', 'e1', '{\"a\":\"old\"}')");
    await p.put('items', [{ id: '1', title: 'now' }]);
    const before = await external();
    assert.deepStrictEqual([before[0].map(r => r.a), before[1].map(c => c.name)], [['outside'], ['db']]);
    const r = await p.restore(old, ['items', 'routed']);
    assert.deepStrictEqual([r.done, r.shown.rows.filter(x => x.isExternal).map(x => x.entity)], ['restored', ['routed']]);
    assert.deepStrictEqual([(await p.all('items'))[0].title, await external()], ['A', before]);
});

test('the backup breaks after the check of the screen, or not every record is copied', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    const before = await p.raw('items');
    const back = swap(t, SQLiteAdapter.prototype, 'restoreFrom', async function (real, file, ...rest) { await sql(file, "UPDATE data_records SET value = '{oops' WHERE id = '2'"); return real.call(this, file, ...rest); });
    assert.match((await p.restore(name)).error, /nothing was changed/);
    back();
    assert.deepStrictEqual([await p.raw('items'), p.backups()], [before, [name]], 'the backup before it is not needed either');
    const back2 = swap(t, SQLiteAdapter.prototype, 'copyTo', async function (real, ...args) { return (await real.apply(this, args)) + 1; });
    assert.match((await p.backup()).error, /The backup could not be made/);
    back2();
    assert.deepStrictEqual(p.backups(), [name]);
});

test('a failure that may have changed the data keeps its backup', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'title\nX');
    const { expect } = await c.screen();
    const back = swap(t, SQLiteAdapter.prototype, 'importRecords', async () => { throw new Error('unclear'); });
    await c.run(expect);
    back();
    assert.strictEqual(p.backups().length, 1);
    assert.match((await c.screen()).notice, /it is not known whether the data was changed/);
});

test('an error after the change was committed: the backup stays, and the screen does not say that nothing was changed', async (t) => {
    const p = await s.project({ 'a.html': FORM('items', '<input name="title">'), '_sys/data/items.json': [{ id: '1', title: 'A' }] });
    const ids = async () => (await p.all('items')).map(r => r.id);
    await ids();
    // The first COMMIT of a method is done, and an error comes back all the same
    const commitThenFail = (method) => {
        let on = null, n = 0;
        const back1 = swap(t, SQLiteAdapter.prototype, method, async function (real, ...args) { on = this; try { return await real.apply(this, args); } finally { on = null; } });
        const back2 = swap(t, SQLiteAdapter.prototype, '_run', async function (real, q, ...rest) {
            const r = await real.call(this, q, ...rest);
            if (on === this && q === 'COMMIT' && ++n === 1) throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_FULL' });
            return r;
        });
        return () => { back1(); back2(); assert.strictEqual(n, 1, method); };
    };
    const unsure = (message) => { assert.match(message, /it is not known whether the data was changed\. Look at the records .* is under Backups\./); assert.doesNotMatch(message, /nothing was changed/i); };

    const c = await p.check('items', 'id,title\n2,B', { mode: 'replace' });
    const { expect } = await c.screen();
    let back = commitThenFail('importRecords');
    await c.run(expect);
    back();
    unsure((await c.screen()).notice);
    assert.deepStrictEqual([await ids(), p.backups().filter(n => n.includes('-import-')).length], [['2'], 1]);

    back = commitThenFail('restoreFrom');
    const r = await p.restore(p.backups()[0], ['items']);
    back();
    unsure(r.error);
    assert.deepStrictEqual([await ids(), p.backups().filter(n => n.includes('-restore-')).length], [['1'], 1]);

    await p.put('items', [{ id: '3', title: 'C' }]);
    const { dataHash } = await p.source('sync', '&entity=items');
    back = commitThenFail('importSeedFile');
    const f = await s.post(p.url('records/sync', 'items'), { use: 'file', expect: dataHash, 'data-t-redirect': `/data/entity.html?project=${p.id}&entity=items` });
    back();
    unsure(f.error);
    assert.deepStrictEqual([await ids(), p.backups().filter(n => n.includes('-file-')).length], [['1'], 1]);
});

test('the .gitignore of the folder: one that does not keep the backups out of Git stops them, and stays as it is', async () => {
    const p = await s.project(PAGE, ITEMS);
    const file = path.join(folder(p), '.gitignore');
    fs.mkdirSync(folder(p), { recursive: true });
    for (const text of ['*.log\n', '*\r\n', '*\n!*.db\n', '# *\n']) {
        fs.writeFileSync(file, text);
        assert.match((await p.backup()).error, /_sys\/backups\/\.gitignore in the project does not keep the backups/, text);
        assert.deepStrictEqual([fs.readFileSync(file, 'utf8'), p.backups()], [text, []]);
    }
    fs.writeFileSync(file, '# mine\n*\n');
    assert.ok((await p.backup()).name);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '# mine\n*\n');
    fs.writeFileSync(file, '');
    assert.ok((await p.backup()).name);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '*\n');
});

test('no space, and what a crash left behind', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 1, bsize: 1 }));
    assert.match((await p.backup()).error, /The backup could not be made: there is not enough free space/);
    t.mock.restoreAll();
    fs.mkdirSync(folder(p), { recursive: true });
    fs.writeFileSync(path.join(folder(p), '.20260101-000000000-import-0000.db.partial'), 'x');
    assert.ok((await p.backup()).name);
    assert.deepStrictEqual(fs.readdirSync(folder(p)).filter(n => n.includes('partial')), []);
});

test('old automatic backups go: the 20 newest and those of 30 days stay, and those made by the user', async () => {
    const p = await s.project(PAGE, ITEMS);
    const { name } = await p.backup();
    const good = path.join(folder(p), name);
    const add = (day, kind, i) => { const n = `${day}-0000000${String(i).padStart(2, '0')}-${kind}-0000.db`; fs.copyFileSync(good, path.join(folder(p), n)); return n; };
    const manual = add('20200101', 'manual', 0);
    const old = Array.from({ length: 22 }, (_, i) => add('20200102', 'import', i));
    await p.importFile('items', 'title\nX');
    assert.deepStrictEqual(old.filter(n => !p.backups().includes(n)), old.slice(0, 3), '19 old ones and the new one');
    assert.ok(p.backups().includes(manual) && p.backups().includes(name));
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    for (let i = 0; i < 25; i++) add(today, 'file', i);
    const count = p.backups().length;
    await p.restore(old[3], ['items']);
    assert.ok(p.backups().includes(old[3]), 'the one that was just used stays');
    assert.strictEqual(p.backups().filter(n => n.includes('-file-')).length, 25);
    assert.ok(p.backups().length < count);
});

test('nothing of a backup is in a static export or in what is published', async () => {
    const p = await s.project({ ...PAGE, 'index.html': '<p>x</p>' }, ITEMS);
    const { name } = await p.backup();
    const out = path.join(tempDir('bracify-out-'), 'site');
    await require('../../server/static-build.cjs').build({ inputDir: p.dir, outputDir: out, warn: () => { } });
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    assert.ok(walk(out).some(f => f.endsWith('index.html')));
    assert.deepStrictEqual(walk(out).filter(f => f.includes('backups') || f.includes(name) || fs.readFileSync(f).includes('SECRETPW')), []);
    const sent = JSON.stringify(await require('../../server/publish/publisher.cjs').projectFiles(p.dir));
    assert.ok(sent.includes('index.html') && !sent.includes('backups') && !sent.includes(name), sent);
});

test('two backups of the same minute are told apart, in the time zone of the project', async (t) => {
    const p = await s.project({ ...PAGE, '_sys/settings.json': { timeZone: 'Asia/Tokyo' } }, ITEMS);
    t.after(() => s.setClock(null));
    for (const at of ['2026-12-25T10:31:07.000Z', '2026-12-25T10:31:42.000Z']) { s.setClock(Date.parse(at)); await p.backup(); }
    const { items, countText } = await p.source('backups');
    assert.deepStrictEqual(items.map(b => b.createdText), ['2026/12/25 19:31:42', '2026/12/25 19:31:07']);
    assert.strictEqual(countText, '2 backups');
    const page = await s.page(`/data/backups.html?project=${p.id}`);
    assert.match(page, /Delete the backup of 2026\/12\/25 19:31:07\? It cannot be brought back\./);
    assert.match(await s.page(`/data/restore.html?project=${p.id}&backup=${items[1].name}`), /<h1>2026\/12\/25 19:31:07<\/h1>/);
});

test('one or more: the numbers on the restore screen', async () => {
    const photo = (c) => ({ url: `/_sys/files/${c.repeat(22)}`, name: 'a.png' });
    const p = await s.project(PAGE, { items: [{ id: '1', photo: photo('x') }] });
    const { name } = await p.backup();
    const texts = async (n) => { const r = await p.source('restore', `&backup=${n}`); return [r.rows[0].lostText, r.missingFilesText]; };
    await p.put('items', [{ id: '2' }]);
    assert.deepStrictEqual(await texts(name), ['1 record added since then will be removed', '1 uploaded file that the records of this backup name is not in _sys/uploads any more. A restore does not bring it back.']);
    await p.put('items', [{ id: '2', photo: photo('y') }]);
    const second = (await p.backup()).name;
    await p.put('items', [{ id: '3' }, { id: '4' }]);
    assert.deepStrictEqual(await texts(second), ['2 records added since then will be removed', '2 uploaded files that the records of this backup name are not in _sys/uploads any more. A restore does not bring them back.']);
});

// The last one: this server takes the place of Studio's in this process
test('uploaded files that are gone are counted; a backup is served to nobody', async () => {
    const id = 'x'.repeat(22);
    const p = await s.project(PAGE, { items: [{ id: '1', photo: { url: `/_sys/files/${id}`, name: 'a.png' } }] });
    const { name } = await p.backup();
    await p.put('items', [{ id: '1', title: 'now' }]);
    assert.strictEqual((await p.source('restore', `&backup=${name}`)).missingFiles, 1);
    fs.mkdirSync(path.join(p.dir, '_sys', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(p.dir, '_sys', 'uploads', id), 'x');
    assert.strictEqual((await p.source('restore', `&backup=${name}`)).missingFiles, 0);
    const EngineServer = require('../../server/index.cjs');
    const site = new EngineServer(0, () => { }, { sqlite3, dev: false });
    await site.setCurrentProjectPath(p.dir);
    const port = await site.start();
    try {
        for (const url of [`/_sys/backups/${name}`, `/_sys%2fbackups/${name}`, `/_SYS/backups/${name}`]) assert.ok([403, 404].includes((await fetch(`http://localhost:${port}${url}`)).status), url);
    } finally { await site.stop(); }
});

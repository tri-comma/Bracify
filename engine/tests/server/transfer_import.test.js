import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { FORM, startStudio } = require('../helpers/transfer.cjs');
const { removeTempDirs, tempDir } = require('../helpers/studio.cjs');
const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
const { StudioBackups } = require('../../server/studio-backups.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));

// Export and import on the Data screen (#131): the server. docs/ja/data-transfer.md

let s;
test.before(async () => { s = await startStudio(); });
test.after(async () => { await s.stop(); removeTempDirs(); });

const PAGE = { 'a.html': FORM('items', '<input name="title" required><input type="number" name="price">') };
const ITEMS = { items: [{ id: '1', title: 'A', price: 1 }, { id: '2', title: 'B', price: 2 }] };
const seedOf = (p) => path.join(p.dir, '_sys', 'data', 'items.json');
const swap = (t, object, name, fn) => { const real = object[name]; object[name] = function (...args) { return fn.call(this, real, ...args); }; t.after(() => { object[name] = real; }); return () => { object[name] = real; }; };

const CHANGED = /^The data, the forms of the project or the choices on this screen changed after the result was shown, so nothing was imported\. Check the result again, then press "Import"\.$/;

test('export: the files, their headers, and an unknown format', async () => {
    const p = await s.project(PAGE, { items: [{ id: '1', title: '=A', price: 1.5, note: '名前' }], none: [] });
    const csv = await p.exportFile('items');
    assert.deepStrictEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.strictEqual(csv.bytes.toString(), "\ufeffid,title,price,note,_created_at,_updated_at\r\n1,'=A,1.5,名前,,\r\n");
    assert.match(csv.headers.get('content-disposition'), /^attachment; .*items-\d{8}\.csv/);
    assert.deepStrictEqual(['content-type', 'cache-control', 'x-content-type-options'].map(h => csv.headers.get(h)), ['text/csv; charset=utf-8', 'no-store', 'nosniff']);
    const json = await p.exportFile('items', 'json');
    assert.deepStrictEqual(JSON.parse(json.bytes), [{ id: '1', title: '=A', price: 1.5, note: '名前' }]);
    assert.strictEqual((await p.exportFile('none', 'json')).bytes.toString(), '[]\n');
    assert.strictEqual((await p.exportFile('none')).status, 200);
    assert.match((await p.exportFile('items', 'xlsx')).error, /Choose CSV or JSON/);
    const refused = await fetch(s.base + p.url('transfer/export', 'items'), { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'format=csv' });
    assert.strictEqual(refused.status, 403);
});

test('export, change, import: only what changed is updated; a backup is made; the file on disk follows', async () => {
    const p = await s.project({ ...PAGE, '_sys/data/items.json': [{ id: 1, title: 'A', price: 1 }, { id: 2, title: 'B', price: 2 }] });
    const text = (await p.exportFile('items')).bytes.toString();
    const same = await p.check('items', text, { mode: 'update' });
    assert.deepStrictEqual((({ canImport, nothing, counts }) => ({ canImport, nothing, unchanged: counts.unchanged }))(await same.screen()), { canImport: false, nothing: true, unchanged: '2' });
    const r = await p.importFile('items', text.replace('B,2', 'B,20') + '3,C,3,,\r\n', { mode: 'update' });
    assert.deepStrictEqual(r.after.result, { text: '1 added, 1 updated, 1 not changed', passwordNotice: '', fileNotice: '' });
    assert.deepStrictEqual((await p.all('items')).map(x => [String(x.id), x.price, '_updated_at' in x]), [['1', 1, false], ['2', 20, true], ['3', 3, true]]);
    const inFile = () => JSON.parse(fs.readFileSync(seedOf(p), 'utf8')).map(x => [x.id, x.price]);
    assert.deepStrictEqual(inFile(), [[1, 1], [2, 20], ['3', 3]]);
    assert.strictEqual((await p.source('sync', '&entity=items')).dataChanged, false);
    assert.strictEqual(p.backups().length, 1);
    assert.match(p.backups()[0], /-import-/);
    await p.importFile('items', (await p.exportFile('items', 'json')).bytes.toString().replace('20', '21'), { name: 'a.json', mode: 'replace' });
    assert.deepStrictEqual(inFile(), [[1, 1], [2, 21], ['3', 3]], 'ids that are numbers in the file stay numbers');
});

test('a first screen never changes anything; Add skips the ids that are there', async () => {
    const p = await s.project(PAGE, ITEMS);
    const before = await p.raw('items');
    const c = await p.check('items', (await p.exportFile('items')).bytes);
    const shown = await c.screen();
    assert.deepStrictEqual([shown.allSkipped, shown.canImport, shown.counts.skipped], [true, false, '2']);
    await c.options({ mode: 'replace' });
    await c.run('made up');
    await c.run(shown.expect);
    assert.deepStrictEqual([await p.raw('items'), p.backups()], [before, []]);
    await c.cancel();
    assert.deepStrictEqual(await c.screen(), { isEnded: true });
});

test('replace: exactly the file, in its order; what goes is shown first', async () => {
    const p = await s.project(PAGE, ITEMS);
    const r = await p.importFile('items', 'id,title,price\n2,B,2\n1b,N,3', { mode: 'replace' });
    assert.deepStrictEqual([r.before.counts.removed, r.before.removedIds, r.after.result.text], ['1', '1', '1 added, 0 updated, 1 not changed, 1 removed']);
    assert.deepStrictEqual((await p.all('items')).map(x => x.id).sort(), ['1b', '2']);
    const rows = await p.own(m => m.projectDB._all("SELECT id FROM data_records WHERE entity = 'items' ORDER BY rowid"));
    assert.deepStrictEqual(rows.map(x => x.id), ['2', '1b']);
});

test('data that holds one record: the exported JSON has no id and goes back as it is', async () => {
    const p = await s.project({ 'a.html': FORM('site', '<input name="name"><input name="tel">') }, { site: [{ id: '__default__', name: 'A', tel: '01' }] });
    const json = (await p.exportFile('site', 'json')).bytes.toString();
    assert.deepStrictEqual(JSON.parse(json), { name: 'A', tel: '01' });
    const r = await p.importFile('site', json.replace('"A"', '"B"'), { name: 'site.json' });
    assert.strictEqual(r.after.isDone, true);
    assert.deepStrictEqual((await p.all('site')).map(({ _updated_at, ...x }) => x), [{ id: '__default__', name: 'B', tel: '01' }]);
    assert.match((await (await p.check('site', 'name\nX\nY')).screen()).errors[0], /one record/);
});

test('Shift_JIS, a name without an extension, and files that cannot be read', async (t) => {
    const made = [];
    swap(t, fs.promises, 'mkdtemp', async function (real, ...args) { const d = await real.apply(this, args); made.push(d); return d; });
    const p = await s.project(PAGE);
    const sjis = Buffer.concat([Buffer.from('title\n'), Buffer.from([0x96, 0xbc, 0x91, 0x4f])]);
    const c = await p.check('items', sjis);
    assert.deepStrictEqual([(await c.screen()).readAs, (await c.screen()).added[0].fields], ['SHIFT_JIS', [{ name: 'title', value: '名前' }]]);
    await c.options({ encoding: 'utf-8' });
    const wrong = await c.screen();
    assert.match(wrong.problem, /could not be read with this text encoding/);
    await c.options({ encoding: 'auto' });
    assert.strictEqual((await c.screen()).canImport, true);
    assert.strictEqual((await (await p.check('items', '[{"title":"x"}]', { name: 'data' })).screen()).isCsv, false);
    for (const [content, message] of [['', /empty/], [Buffer.from([0x50, 0x4b, 3, 4]), /Excel workbook/], [Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), /larger than 10 MB/]]) {
        const bad = await p.check('items', content);
        assert.match(bad.error, message);
        assert.strictEqual(bad.mark, null);
    }
    assert.ok(made.length >= 5);
    assert.deepStrictEqual(made.filter(d => fs.existsSync(d)), [], 'nothing stays in the temporary folder');
});

test('the data changes after the check: nothing is imported, and the numbers are shown again', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'id,title\n3,C');
    const { expect } = await c.screen();
    await p.put('items', [{ id: '9', title: 'sent by a visitor' }]);
    await c.run(expect);
    const again = await c.screen();
    assert.match(again.notice, CHANGED);
    assert.deepStrictEqual([(await p.all('items')).length, p.backups()], [3, []]);
    // Between the plan and the write: another process writes while the backup is made
    const back = swap(t, StudioBackups.prototype, 'create', async function (real, ...args) { const name = await real.apply(this, args); await p.put('items', [{ id: '10', title: 'late' }]); return name; });
    await c.run(again.expect);
    back();
    assert.match((await c.screen()).notice, CHANGED);
    assert.deepStrictEqual([(await p.all('items')).map(x => x.id).sort(), p.backups()], [['1', '10', '2', '9'], []]);
    await c.run((await c.screen()).expect);
    assert.strictEqual((await c.screen()).isDone, true);
    assert.strictEqual((await p.all('items')).length, 5);
});

test('a choice made after the check makes its fingerprint invalid (the order of dates, the columns, the mode)', async () => {
    const p = await s.project({ 'a.html': FORM('items', '<input name="title"><input type="date" name="day">') }, { items: [{ id: '1', title: 'A', day: '2026-01-01' }] });
    const c = await p.check('items', 'id,title,day\n2,B,2026/1/5', { dates: 'ymd' });
    const { expect, usesDates } = await c.screen();
    assert.strictEqual(usesDates, true);
    await c.options({ dates: 'mdy' });
    assert.match((await c.screen()).errors[0], /chosen "Date order"/);
    await c.run(expect);
    assert.strictEqual((await p.all('items')).length, 1);
    await c.options({ dates: 'ymd' });
    await c.run(expect);
    assert.deepStrictEqual((await p.all('items')).map(x => x.day), ['2026-01-01', '2026-01-05']);
});

test('the choice of columns: an old list of fields is not applied', async () => {
    const p = await s.project(PAGE, { items: [{ id: '1', title: 'A', memo: 'x' }] });
    const c = await p.check('items', 'title,text\nB,y');
    let shown = await c.screen();
    const memo = shown.columns[1].others.find(o => o.label === 'memo').value;
    await c.options({ targets: shown.targetsKey, col1: memo });
    shown = await c.screen();
    assert.deepStrictEqual(shown.added[0].fields, [{ name: 'title', value: 'B' }, { name: 'memo', value: 'y' }]);
    await c.options({ targets: 'other', col1: 'skip' });
    shown = await c.screen();
    assert.match(shown.notice, /fields of the data changed/);
    assert.strictEqual(shown.added[0].fields.length, 2);
    await c.options({ targets: shown.targetsKey, col1: 'skip', mode: 'nonsense', col0: '99999' });
    assert.deepStrictEqual((await c.screen()).added[0].fields, [{ name: 'title', value: 'B' }]);
});

test('a choice of the mode or of the columns makes the fingerprint of an earlier screen invalid', async () => {
    const p = await s.project(PAGE, ITEMS);
    const before = await p.raw('items');
    const c = await p.check('items', 'id,title,note\n1,X,n\n3,C,n');
    const add = await c.screen();
    await c.options({ mode: 'replace' });
    const replace = await c.screen();
    assert.deepStrictEqual([add.canImport, replace.canImport, replace.counts.removed], [true, true, '1']);
    await c.run(add.expect);
    assert.match((await c.screen()).notice, CHANGED);
    await c.options({ mode: 'replace', targets: replace.targetsKey, col2: 'skip' });
    assert.strictEqual((await c.screen()).canImport, true);
    await c.run(replace.expect);
    assert.match((await c.screen()).notice, CHANGED);
    assert.deepStrictEqual([await p.raw('items'), p.backups()], [before, []]);
});

test('the choices change in another tab while the screen is worked out: its numbers and its fingerprint belong together', async (t) => {
    const p = await s.project({ 'a.html': FORM('items', '<input name="title"><input type="date" name="day">') }, { items: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }] });
    const before = await p.raw('items');
    for (const [change, stay] of [[{ mode: 'replace' }, { mode: 'add' }], [{ dates: 'mdy' }, { dates: 'ymd' }], [{ col0: 'skip' }, {}]]) {
        const c = await p.check('items', 'title,day\n' + 'C,2026-01-05\n'.repeat(3000), stay);
        const first = await c.screen();
        // The change arrives when the data has been read and the plan is not made yet
        let changed = false;
        const back = swap(t, SQLiteAdapter.prototype, 'singleId', async function (real, ...args) {
            const r = await real.apply(this, args);
            if (!changed) { changed = true; await c.options('col0' in change ? { ...change, targets: first.targetsKey } : change); }
            return r;
        });
        const shown = await c.screen();
        back();
        assert.ok(changed);
        assert.deepStrictEqual([shown.counts, shown.expect, shown.modes, shown.dates, shown.columns], [first.counts, first.expect, first.modes, first.dates, first.columns]);
        await c.run(shown.expect);
        assert.match((await c.screen()).notice, CHANGED, JSON.stringify(change));
        assert.notStrictEqual((await c.screen()).expect, shown.expect);
        await c.cancel();
    }
    assert.deepStrictEqual(await p.raw('items'), before);
});

test('the text encoding changes in another tab: the earlier screen imports nothing', async () => {
    const p = await s.project({ 'a.html': FORM('m', '<input name="name">') }, { m: [{ id: '1', name: 'o' }] });
    const before = await p.raw('m');
    const c = await p.check('m', 'id,name\n1,電話', { mode: 'update', encoding: 'utf-8' });
    const shown = await c.screen();
    assert.strictEqual(shown.changes[0].fields[0].after, '電話');
    await c.options({ encoding: 'shift_jis' });
    await c.run(shown.expect);
    const now = await c.screen();
    assert.match(now.notice, CHANGED);
    assert.deepStrictEqual([await p.raw('m'), p.backups()], [before, []]);
    // Only the encoding differs: it can still be read, with other characters
    assert.deepStrictEqual([now.problem || '', now.changes[0].fields[0].after !== '電話', now.counts], ['', true, shown.counts]);
});

test('data with a password field is not written into its data file by an import', async () => {
    const p = await s.project({ 'a.html': FORM('users', '<input name="name"><input type="password" name="pw">'), '_sys/data/users.json': [{ id: '1', name: 'A' }] });
    await p.all('users');
    const file = path.join(p.dir, '_sys', 'data', 'users.json'), before = fs.readFileSync(file, 'utf8');
    assert.strictEqual((await p.source('sync', '&entity=users')).dataChanged, false);
    assert.strictEqual((await p.importFile('users', 'name\nB')).after.result.text, '1 added, 0 updated');
    assert.deepStrictEqual([fs.readFileSync(file, 'utf8'), (await p.source('sync', '&entity=users')).dataChanged], [before, true]);
});

test('the data or the file changes between the import and the writing of the file: the file is left alone', async (t) => {
    for (const what of ['a form', 'the file']) {
        const p = await s.project({ ...PAGE, '_sys/data/items.json': [{ id: 1, title: 'A', price: 1 }] });
        await p.all('items');
        const before = fs.readFileSync(seedOf(p), 'utf8');
        const edited = JSON.stringify([{ id: 1, title: 'by hand' }]);
        const c = await p.check('items', 'title\nB');
        const { expect } = await c.screen();
        let importing = false, commits = 0;
        const back1 = swap(t, SQLiteAdapter.prototype, 'importRecords', async function (real, ...args) { await this.syncSeed('items'); importing = this; try { return await real.apply(this, args); } finally { importing = false; } });
        const back2 = swap(t, SQLiteAdapter.prototype, '_run', async function (real, q, ...rest) {
            const r = await real.call(this, q, ...rest);
            if (importing === this && q === 'COMMIT' && ++commits === 1) {
                if (what === 'the file') fs.writeFileSync(seedOf(p), edited);
                else await p.put('items', [{ id: 'v', title: 'visitor' }]);
            }
            return r;
        });
        await c.run(expect);
        back1(); back2();
        assert.ok(commits >= 1);
        assert.strictEqual(fs.readFileSync(seedOf(p), 'utf8'), what === 'the file' ? edited : before, what);
        assert.match((await c.screen()).result.fileNotice, /changed at the same moment/, what);
        assert.strictEqual((await p.all('items')).some(r => r.title === 'B'), true, what);
    }
});

test('a second press while the first is writing does nothing', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'title\nnew');
    const { expect } = await c.screen();
    let calls = 0, go, arrived;
    const held = new Promise(resolve => { go = resolve; }), there = new Promise(resolve => { arrived = resolve; });
    const real = s.server.studioData.transfer.run;
    s.server.studioData.transfer.run = async function (...args) { calls++; arrived(); await held; return real.apply(this, args); };
    t.after(() => { s.server.studioData.transfer.run = real; });
    const first = c.run(expect);
    await there;
    assert.strictEqual((await c.screen()).isRunning, true);
    await c.options({ mode: 'replace' });
    await c.cancel();
    const second = c.run(expect);
    await Promise.race([second, new Promise(resolve => setTimeout(resolve, 500))]);
    assert.strictEqual(calls, 1);
    go();
    await Promise.all([first, second]);
    assert.strictEqual((await c.screen()).result.text, '1 added, 0 updated');
    assert.strictEqual((await p.all('items')).length, 3);
});

test('the content of a waiting file leaves the memory after its time, without another request', async (t) => {
    const { transfer } = s.server.studioData;
    const real = transfer.waitMs;
    t.after(() => { transfer.waitMs = real; });
    const p = await s.project(PAGE, ITEMS);
    transfer.waitMs = 150;
    const c = await p.check('items', 'title\nC');
    assert.ok(transfer.waiting.has(c.mark));
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.ok(!transfer.waiting.has(c.mark));
    assert.deepStrictEqual(await c.screen(), { isEnded: true });
});

test('a slow reader of an export: no listener stays behind', async () => {
    const { EventEmitter } = require('events');
    const { transfer } = s.server.studioData;
    const res = Object.assign(new EventEmitter(), { set() { }, end() { this.ended = true; }, write() { setImmediate(() => this.emit('drain')); return false; } });
    await transfer.send(res, { name: 'a.csv', type: 'text/csv', parts: function* () { for (let i = 0; i < 30; i++) yield 'x'.repeat(70000); } });
    assert.deepStrictEqual([res.ended, res.listenerCount('close'), res.listenerCount('drain')], [true, 0, 0]);
});

test('what the screen shows for each column is what is imported: sending it as it is changes nothing', async () => {
    const p = await s.project({ 'a.html': FORM('items', '<label>Kind<input name="meta.k"></label><label>Note<input name="note"></label><label>Tag<input name="list.0.tag"></label><input type="password" name="pw">') },
        { items: [{ id: '1', meta: { k: 'q' }, note: 'n', 'a.b': 'dot' }, { id: '2', meta: null, note: 'n' }] });
    const c = await p.check('items', 'id,Kind,Note,Tag,meta.k,a.b,password,pw,other,_x\n1,NEWKIND,m,t,NEWK,d,s,s,o,u', { mode: 'update' });
    let shown = await c.screen();
    for (let round = 0; round < 2; round++) {
        const skipped = shown.columns.filter(x => x.isLocked || x.chosen.value === 'skip').map(x => x.header);
        const names = shown.columns.filter(x => !x.isLocked && x.chosen.value !== 'skip' && x.header !== 'id').map(x => (x.chosen.value === 'new' ? x.header : x.chosen.label));
        assert.deepStrictEqual([shown.hasErrors, skipped], [false, ['password', 'pw', '_x']]);
        const changed = shown.changes[0].fields.map(f => f.name);
        for (const name of changed) assert.ok(names.includes(name), `${name} is imported, and no column shows it`);
        await c.options({ targets: shown.targetsKey, ...Object.fromEntries(shown.columns.filter(x => x.canChoose).map(x => [x.field, x.chosen.value])) });
        const again = await c.screen();
        assert.deepStrictEqual([again.columns, again.changes, again.counts], [shown.columns, shown.changes, shown.counts]);
        shown = again;
    }
});

test('pressing "Import" twice imports once', async () => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'title\nnew');
    const { expect } = await c.screen();
    for (const r of await Promise.all([c.run(expect), c.run(expect), c.run(expect)])) assert.deepStrictEqual([r.page, r.error], ['/data/import.html', null]);
    await c.run(expect);
    assert.strictEqual((await c.screen()).result.text, '1 added, 0 updated');
    assert.deepStrictEqual([(await p.all('items')).length, p.backups().length], [3, 1]);
});

test('waiting files: 30 minutes, three at a time, one for each entity, only for their project', async () => {
    const p = await s.project(PAGE, ITEMS), other = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'title\nC');
    assert.deepStrictEqual(await other.source('import', `&entity=items&import=${c.mark}`), { isEnded: true });
    assert.deepStrictEqual(await p.source('import', `&entity=news&import=${c.mark}`), { isEnded: true });
    const { expect } = await c.screen();
    await s.post(other.url('transfer/import/run', 'items', c.mark), { expect });
    await s.post(other.url('transfer/import/cancel', 'items', c.mark));
    assert.deepStrictEqual([(await p.all('items')).length, (await other.all('items')).length], [2, 2]);
    assert.strictEqual((await c.screen()).isWaiting, true);
    const start = Date.now();
    try {
        s.setClock(start + 29 * 60000);
        assert.strictEqual((await c.screen()).isWaiting, true);
        s.setClock(start + 58 * 60000);
        assert.strictEqual((await c.screen()).isWaiting, true, 'each use starts the time again');
        s.setClock(start + 89 * 60000);
        await c.run(expect);
        assert.deepStrictEqual(await c.screen(), { isEnded: true });
        assert.strictEqual((await p.all('items')).length, 2);
    } finally { s.setClock(null); }
    const marks = [];
    for (const entity of ['a', 'b', 'c', 'd', 'd']) marks.push(await p.check(entity, 'title\nC'));
    assert.deepStrictEqual(await Promise.all(marks.map(async m => !!(await m.screen()).isEnded)), [true, false, false, true, false]);
});

test('COMMIT fails: the data and the file are as before, and the file can be imported again', async (t) => {
    const p = await s.project({ ...PAGE, '_sys/data/items.json': [{ id: 1, title: 'A', price: 1 }] });
    await p.all('items');
    const file = fs.readFileSync(seedOf(p), 'utf8'), before = await p.raw('items');
    for (const failAt of ['COMMIT', 'INSERT INTO data_records']) {
        const c = await p.check('items', 'id,title\n1,X\n2,Y', { mode: 'replace' });
        let armed = false;
        const back1 = swap(t, SQLiteAdapter.prototype, 'importRecords', async function (real, ...args) { armed = true; try { return await real.apply(this, args); } finally { armed = false; } });
        const back2 = swap(t, SQLiteAdapter.prototype, '_run', async function (real, sql, ...rest) { if (armed && sql.startsWith(failAt) && !/config/.test(sql)) throw Object.assign(new Error('SECRET disk I/O error'), { code: 'SQLITE_FULL' }); return real.call(this, sql, ...rest); });
        await c.run((await c.screen()).expect);
        back1(); back2();
        const shown = await c.screen();
        assert.strictEqual(shown.notice, 'There is not enough free space on the disk. Nothing was changed.');
        assert.deepStrictEqual([await p.raw('items'), fs.readFileSync(seedOf(p), 'utf8')], [before, file]);
        assert.strictEqual((await p.source('sync', '&entity=items')).dataChanged, false);
        assert.strictEqual(shown.isWaiting, true);
        assert.deepStrictEqual(p.backups(), [], 'the backup is not needed: nothing was changed');
    }
    assert.ok(!s.logs.join('\n').includes('SECRET disk'));
});

test('the program ends in the middle: the data is the old or the new one, never a mixture, and the ids stay', () => {
    for (const [point, wanted, fileHasNew] of [['before-commit', ['A', 'B'], false], ['after-commit', ['new', 'added'], false], ['after-file', ['new', 'added'], true]]) {
        const dir = tempDir('bracify-crash-');
        fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
        fs.writeFileSync(path.join(dir, '_sys', 'data', 'items.json'), JSON.stringify([{ id: '1', title: 'A' }, { id: '2', title: 'B' }]));
        const child = spawnSync(process.execPath, [path.join(here, 'transfer_crash.cjs'), dir, point], { encoding: 'utf8' });
        assert.strictEqual(child.signal, 'SIGKILL', point + child.stderr);
        const script = `const db=require(${JSON.stringify(path.join(here, '../../server/db/index.cjs'))});db.setDriver(require('sqlite3'));db.openProject(${JSON.stringify(dir)}).then(async m=>{process.stdout.write('\\n>'+JSON.stringify(await m.find('items',{})));await m.close()})`;
        for (let i = 0; i < 2; i++) { // opened again, and again
            const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', cwd: path.join(here, '../..') }).stdout.split('\n>')[1];
            assert.deepStrictEqual(JSON.parse(out.split('\n')[0]).map(r => [r.id, r.title]), [['1', wanted[0]], ['2', wanted[1]]], point);
        }
        assert.strictEqual(fs.readFileSync(path.join(dir, '_sys', 'data', 'items.json'), 'utf8').includes('added'), fileHasNew, point);
    }
});

test('the data file cannot be written: the import is done, and the screen says so', async (t) => {
    const p = await s.project({ ...PAGE, '_sys/data/items.json': [{ id: 1, title: 'A', price: 1 }] });
    await p.all('items');
    const before = fs.readFileSync(seedOf(p), 'utf8');
    const back = swap(t, SQLiteAdapter.prototype, '_putFile', async () => ({ ok: false, error: new Error('EPERM') }));
    const r = await p.importFile('items', 'id,title\n2,Y');
    back();
    assert.match(r.after.result.fileNotice, /could not be written/);
    assert.deepStrictEqual([(await p.all('items')).length, fs.readFileSync(seedOf(p), 'utf8')], [2, before]);
    assert.strictEqual((await p.source('sync', '&entity=items')).dataChanged, true);
});

test('no backup, no import: a file is where the folder should be', async () => {
    const p = await s.project(PAGE, ITEMS);
    fs.writeFileSync(path.join(p.dir, '_sys', 'backups'), 'x'); // the tests may run as root, which may write into any folder
    const before = await p.raw('items');
    const r = await p.importFile('items', 'title\nC');
    assert.match(r.after.notice, /^Nothing was changed, because the backup could not be made: _sys\/backups in the project is not a folder/);
    assert.deepStrictEqual(await p.raw('items'), before);
    fs.rmSync(path.join(p.dir, '_sys', 'backups'));
    await r.run((await r.screen()).expect);
    assert.strictEqual((await r.screen()).isDone, true);
});

test('another process writes at the same time: every record of both is there', async () => {
    const p = await s.project(PAGE, ITEMS);
    const script = `const db=require(${JSON.stringify(path.join(here, '../../server/db/index.cjs'))});db.setDriver(require('sqlite3'));db.openProject(${JSON.stringify(p.dir)}).then(async m=>{for(let i=0;i<150;i++)await m.save('items','w'+i,{title:'w'});await m.close()})`;
    const child = spawn(process.execPath, ['-e', script], { cwd: path.join(here, '../..'), stdio: 'ignore' });
    const ended = new Promise(resolve => child.on('exit', resolve));
    const c = await p.check('items', 'title\n' + Array.from({ length: 200 }, (_, i) => `i${i}`).join('\n'));
    let done = false;
    for (let i = 0; i < 200 && !done; i++) { const shown = await c.screen(); done = shown.isDone; if (!done) await c.run(shown.expect); }
    assert.strictEqual(await ended, 0);
    if (!done) { await c.run((await c.screen()).expect); done = (await c.screen()).isDone; }
    assert.strictEqual(done, true);
    const all = await p.all('items');
    assert.deepStrictEqual([all.length, all.filter(r => r.title === 'w').length, all.filter(r => /^i\d/.test(r.title)).length], [352, 150, 200]);
});

test('the data is locked by another program for long: nothing is imported, and it can be tried again', async () => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'title\nC');
    const { expect } = await c.screen();
    await p.own(async (m) => {
        await m.projectDB._run('BEGIN IMMEDIATE');
        try { await c.run(expect); } finally { await m.projectDB._run('ROLLBACK'); }
    });
    assert.match((await c.screen()).notice, /being used by another program/);
    assert.strictEqual((await p.all('items')).length, 2);
    await c.run((await c.screen()).expect);
    assert.strictEqual((await p.all('items')).length, 3);
});

test('passwords are nowhere: not in the files, the pages, the addresses or the log', async () => {
    const p = await s.project({ 'a.html': FORM('users', '<label>Code<input name="name"></label><label>Code<input type="password" name="pw"></label><input type="password" name="auth[pin]">'), 'b.html': FORM('other', '<input name="x">') },
        { users: [{ id: '1', name: 'A', pw: 'STOREDPW', auth: { pin: 'STOREDPW', hint: 'h' } }] });
    for (const format of ['csv', 'json']) assert.ok(!(await p.exportFile('users', format)).bytes.toString().includes('STOREDPW'), format);
    const from = s.logs.length;
    for (const [content, name] of [['id,name,pw\n1,B,SENTPW', 'a.csv'], ['id,name,Code\n1,B,SENTPW', 'a.csv'], ['id,name, PW \n1,B,SENTPW', 'a.csv'], [JSON.stringify([{ id: '1', name: 'B', pw: 'SENTPW', Pw: 'SENTPW', auth: { pin: 'SENTPW' } }]), 'a.json'], ['[{"pw": SENTPW}]', 'a.json'], ['id,pw\n1,"SENTPW', 'a.csv']]) {
        const c = await p.check('users', content, { name, mode: 'update' });
        const html = await s.page(c.address);
        assert.ok(!/SENTPW|STOREDPW/.test(html), content);
        const shown = await c.screen();
        if (shown.canImport) { await c.run(shown.expect); assert.ok(!/SENTPW|STOREDPW/.test(await s.page(c.address))); }
        const [r] = await p.all('users');
        assert.deepStrictEqual([r.pw, r.auth.pin], ['STOREDPW', 'STOREDPW'], content);
        await p.put('users', [{ id: '1', name: 'A', pw: 'STOREDPW', auth: { pin: 'STOREDPW', hint: 'h' } }]);
    }
    assert.ok(!/STOREDPW|SENTPW/.test(await s.page(`/data/entity.html?project=${p.id}&entity=users&q=STORED`)));
    assert.strictEqual((await p.source('browse', '&entity=users&q=STOREDPW')).total, 0);
    assert.strictEqual((await p.source('browse', '&entity=users&sort=pw')).sort, '');
    assert.strictEqual((await p.source('browse', '&entity=users&sort=auth')).sort, '');
    assert.ok(!/STOREDPW|SENTPW/.test(s.logs.slice(from).join('\n')));
});

test('any field may be a password, or a page cannot be read: neither export nor import, nor search', async (t) => {
    const p = await s.project({ 'a.html': FORM('items', '<input type="password" name="{x}"><input name="title">') }, ITEMS);
    assert.match((await p.exportFile('items')).error, /any field may be a password/);
    assert.match((await (await p.check('items', 'title\nC')).screen()).problem, /any field may be a password/);
    const searched = await p.source('browse', '&entity=items&q=A');
    assert.deepStrictEqual([searched.total, /cannot be searched/.test(searched.notice)], [2, true]);
    const q = await s.project({ ...PAGE, 'locked.html': '<p>' }, ITEMS);
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', function (f, ...rest) { if (String(f).endsWith('locked.html')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return read.call(this, f, ...rest); });
    assert.match((await q.exportFile('items')).error, /a page of the project could not be read/);
    assert.match((await (await q.check('items', 'title\nC')).screen()).problem, /a page of the project could not be read/);
    assert.match((await q.source('browse', '&entity=items&q=A')).notice, /a page of the project could not be read/);
});

test('the log has nothing of a file, of its name, of the search or of the marks, when it works and when it fails', async (t) => {
    const p = await s.project(PAGE, ITEMS);
    const from = s.logs.length;
    const c = await p.check('items', 'title,LOGCOL\nLOGCELL,x', { name: 'LOGNAME.csv' });
    await s.page(c.address);
    await s.page(`/data/entity.html?project=${p.id}&entity=items&q=LOGWORD`);
    await s.page(`//data//entity.html?project=${p.id}&entity=items&q=LOGWORD`).catch(() => { });
    await s.page(`/data/%65ntity.html?project=${p.id}&entity=items&q=LOGWORD&LOGWORD`);
    await s.page(`/data/nosuch.html?q=LOGWORD`);
    const fails = [
        swap(t, SQLiteAdapter.prototype, 'find', async () => { throw new SyntaxError('LOGCELL LOGWORD'); }),
        swap(t, SQLiteAdapter.prototype, 'importRecords', async () => { throw new Error('LOGCELL'); }),
        swap(t, SQLiteAdapter.prototype, 'count', async () => { throw new SyntaxError('LOGCELL LOGWORD'); })
    ];
    await s.page(`/data/entity.html?project=${p.id}&entity=items&q=LOGWORD`);
    await c.run((await c.screen()).expect);
    fails.forEach(f => f());
    const back = swap(t, SQLiteAdapter.prototype, '_rows', async () => { throw new Error('LOGCELL'); });
    assert.match((await c.screen()).problem, /could not be checked/);
    back();
    await p.check('items', '[{"LOGCOL": LOGCELL}]', { name: 'LOGNAME.json' }).then(b => b.screen());
    await p.check('items', Buffer.from([0x50, 0x4b, 3, 4]), { name: 'LOGNAME.xlsx' });
    const c2 = await p.check('items', 'title\nLOGCELL', { name: 'LOGNAME.csv' });
    await c2.run((await c2.screen()).expect);
    assert.strictEqual((await c2.screen()).isDone, true);
    const log = s.logs.slice(from).join('\n');
    assert.ok(log.includes('[Studio] import/run: failed'), log);
    for (const secret of ['LOGCOL', 'LOGCELL', 'LOGNAME', 'LOGWORD', c.mark, c2.mark]) assert.ok(!log.includes(secret), `${secret}: ${log.split('\n').find(l => l.includes(secret))}`);
});

test('values with < > and { } are shown as they are', async () => {
    const p = await s.project(PAGE, { items: [{ id: '1', title: '<b>{check.expect}</b>' }] });
    const c = await p.check('items', csv([['id', 'title', '<i>{x}</i>'], ['1', '<script>alert(1)</script>{?project}', '{check.fileName}']]), { mode: 'update', name: '<u>{?entity}.csv' });
    const html = await s.page(c.address);
    const body = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/\\([{}])/g, '$1'); // the page takes the \ off in the browser
    for (const text of ['&lt;b&gt;{check.expect}&lt;/b&gt;', '&lt;script&gt;alert(1)&lt;/script&gt;{?project}', '&lt;i&gt;{x}&lt;/i&gt;', '{check.fileName}', '&lt;u&gt;{?entity}.csv']) assert.ok(body.includes(text), text);
    assert.ok(!html.includes('<script>alert(1)'));
    await c.run((await c.screen()).expect);
    const screen = await s.page(`/data/entity.html?project=${p.id}&entity=items&q=${encodeURIComponent('{?project}')}`);
    assert.ok(screen.includes('value="\\{?project\\}"') && screen.includes('&lt;script&gt;alert(1)'));
});
const csv = (rows) => rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n');

test('stored values that no form can send now: shown, exported, kept by an import, and restored as they were', async () => {
    const deep = '{"a":'.repeat(150) + '1' + '}'.repeat(150), long = `[${'0,'.repeat(1000000)}0]`;
    for (const [what, raw] of [['deep', `{"title":"A","v":${deep}}`], ['long', `{"title":"A","v":${long}}`], ['no text', '{"title":"A","v":{"toString":"x"}}']]) {
        const p = await s.project(PAGE, { items: [{ id: '1', raw }, { id: '2', title: 'B' }] });
        const stored = async () => (await p.raw('items')).find(([id]) => id === '1')[1] === raw;
        const page = await s.page(`/data/entity.html?project=${p.id}&entity=items`);
        assert.match(page, /1–2 of 2/, what);
        for (const format of ['csv', 'json']) {
            const file = await p.exportFile('items', format);
            assert.strictEqual(file.status, 200, `${what} ${format}`);
            if (format === 'json') assert.ok(JSON.stringify(JSON.parse(file.bytes).find(r => r.id === '1').v) === JSON.stringify(JSON.parse(raw).v), what);
        }
        for (const [mode, content] of [['add', 'title\nC'], ['update', 'id,title\n2,D']]) {
            assert.strictEqual((await p.importFile('items', content, { mode })).after.isDone, true, `${what} ${mode}`);
            assert.ok(await stored(), `${what} ${mode}`);
        }
        const before = await p.raw('items');
        assert.strictEqual((await p.importFile('items', 'id,title\n1,Z', { mode: 'replace' })).after.isDone, true, what);
        assert.ok(!(await stored()), what);
        const { items } = await p.source('backups');
        assert.strictEqual((await p.restore(items[0].name)).done, 'restored', what);
        assert.ok(JSON.stringify(await p.raw('items')) === JSON.stringify(before), what);
    }
});

test('data in an external database can only be exported', async () => {
    const other = tempDir('bracify-external-');
    const p = await s.project({ ...PAGE, '_sys/settings.json': {} }, ITEMS);
    await p.own(m => m.projectDB.saveConfig('db', [{ target_entity: 'items', engine: 'sqlite', option: { storage: path.join(other, 'x.db') } }]));
    const routed = await p.own(m => !m.isBuiltIn('items'));
    if (!routed) return assert.fail('the route of this test is not read');
    await p.own(m => m.save('items', 'e1', { title: 'E' }));
    assert.match((await p.exportFile('items')).bytes.toString(), /e1,E/);
    assert.match((await p.check('items', 'title\nC')).error || (await (await p.check('items', 'title\nC')).screen()).problem, /external database/);
    assert.deepStrictEqual((({ canImport, isExternal }) => [canImport, isExternal])(await p.source('browse', '&entity=items')), [false, true]);
});

test('another text encoding: "Do not import" stays, the other columns are matched again, and that is said', async () => {
    const p = await s.project(PAGE);
    const sjis = Buffer.concat([Buffer.from('title,price,'), Buffer.from([0x96, 0xbc, 0x91, 0x4f]), Buffer.from('\nA,1,KEPTOUT')]);
    const c = await p.check('items', sjis);
    const chosen = async () => (await c.screen()).columns.map(x => x.chosen.label);
    const send = async (fields) => { const { targetsKey } = await c.screen(); await c.options({ targets: targetsKey, ...fields }); return c.screen(); };
    assert.deepStrictEqual(await chosen(), ['title', 'price', 'New field']);
    // Both at once, as the form of the screen sends them
    let shown = await send({ encoding: 'shift_jis', col0: 'new', col1: '0', col2: 'skip' });
    const AGAIN = 'The text encoding changed, so the columns were matched again. Columns set to "Do not import" stay that way. Check "Goes to the field" below.';
    assert.strictEqual(shown.notice, AGAIN);
    assert.deepStrictEqual(await chosen(), ['title', 'price', 'Do not import']);
    // An encoding that cannot read it, and back
    shown = await send({ encoding: 'utf-8' });
    assert.deepStrictEqual([/could not be read with this text encoding/.test(shown.problem), shown.notice], [true, '']);
    await c.options({ encoding: 'auto' });
    shown = await c.screen();
    assert.strictEqual(shown.notice, AGAIN);
    assert.deepStrictEqual(await chosen(), ['title', 'price', 'Do not import']);
    assert.ok(!JSON.stringify(shown).includes('KEPTOUT'));
    await c.run(shown.expect);
    assert.deepStrictEqual((await p.all('items')).map(({ title, price, ...r }) => [title, price, Object.keys(r).length]), [['A', 1, 3]]);
});

test('another text encoding with other columns: everything is matched again', async () => {
    const p = await s.project(PAGE);
    const c = await p.check('items', 'title,price,ソ\nA,1,x');
    const { targetsKey } = await c.screen();
    // None of the encodings there are now changes the number of columns: as if there had been four
    s.server.studioData.transfer.waiting.get(c.mark).columnCount = 4;
    await c.options({ targets: targetsKey, encoding: 'shift_jis', col2: 'skip' });
    const shown = await c.screen();
    assert.strictEqual(shown.notice, 'The text encoding changed, and so did the columns. Choose again which of them to import.');
    assert.notStrictEqual(shown.columns[2].chosen.label, 'Do not import');
});

test('new records of data with a password: the notice is on both screens; a password is on none', async () => {
    const p = await s.project({ 'a.html': FORM('items', '<input name="title"><input type="password" name="pw">') });
    const c = await p.check('items', 'title,pw\nA,SENTPW');
    const NOTICE = /The new records have no password \(pw\), because passwords are never imported\. After the import, enter them with a form of the project\./;
    const page = async () => (await s.page(c.address)).replace(/\s+/g, ' ');
    for (const step of [() => { }, async () => c.run((await c.screen()).expect)]) {
        await step();
        assert.match(await page(), NOTICE);
        assert.ok(!(await page()).includes('SENTPW'));
    }
    const again = await p.importFile('items', (await p.exportFile('items')).bytes.toString().replace('A', 'B'), { mode: 'update' });
    assert.deepStrictEqual([again.before.warnings, again.after.result.passwordNotice], [[], '']);
});

test('the words of the check: one problem, the name of the file, what goes only without errors', async () => {
    const p = await s.project(PAGE, ITEMS);
    const c = await p.check('items', 'id,title\n1,B\n5,', { name: 'a%22b.csv', mode: 'replace' });
    const page = async () => (await s.page(c.address)).replace(/&quot;/g, '"');
    assert.match(await page(), /1 problem in the file\. Nothing can be imported until it is gone: correct the file/);
    assert.match(await page(), /File: a"b\.csv/);
    const shown = await c.screen();
    assert.deepStrictEqual([shown.hasRemoved, shown.hasCounts, shown.removedIds], [false, false, '']);
    assert.doesNotMatch(await page(), /are removed: /);
    const two = await p.check('items', 'title,price\n,1\n,2');
    assert.match(await s.page(two.address), /2 problems in the file/);
});

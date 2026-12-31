// Data files (_sys/data/*.json) kept in step with data.db (#148). Spec: docs/ja/data-api.md ("データのファイル"),
// docs/ja/studio.md (Data Manager "データのファイル", records/sync, sync.json), docs/ja/deployment.md (CLI build data).
import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const { JSDOM } = require('jsdom');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const cliPath = path.resolve(__dirname, '../../../cli/index.js');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmpRoots = [];
const mkTmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };
after(async () => {
    for (const d of tmpRoots) {
        for (let i = 0; i < 10; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await sleep(300); } }
    }
});
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};

const seedFile = (dir, entity) => path.join(dir, '_sys', 'data', `${entity}.json`);
// Writes a data file and makes sure its mtime moves (a rewrite within the same timestamp tick is still noticed by size,
// but the tests should not depend on that)
let tick = 0;
const writeSeed = (dir, entity, data, raw = false) => {
    const f = seedFile(dir, entity);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, raw ? data : JSON.stringify(data));
    const t = new Date(Date.now() + (++tick) * 2000);
    fs.utimesSync(f, t, t);
};
const readSeed = (dir, entity) => JSON.parse(fs.readFileSync(seedFile(dir, entity), 'utf8'));
// The created / updated times (#122) have their own tests: left out of what is compared here
const noTimes = ({ _created_at, _updated_at, ...rest }) => rest;
const values = (rows, k = 'v') => rows.map(r => r[k]).sort();
// seedState() without its fingerprint (dataHash)
const sync = (st) => { const { dataHash, ...rest } = st; assert.match(String(dataHash), /^[0-9a-f]{32}$/); return rest; };
const NO_FILE = { file: false, conflict: false, dataChanged: false, invalid: false, fileCount: 0, removed: 0, replaced: 0, unwritable: '' };

const opened = [];
const start = async (dir, options = {}) => {
    const a = new SQLiteAdapter({ sqlite3, projectPath: dir, ...options });
    opened.push(a);
    await a.init();
    return a;
};
after(async () => { for (const a of opened) { try { await a.close(); } catch { /* ignore */ } } });

// ---------------------------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------------------------
test('#148 an edited file replaces the data on the next read, without a restart', async () => {
    const dir = mkTmp('bracify-sync1-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    assert.deepStrictEqual(values(await a.find('list')), ['A']);
    writeSeed(dir, 'list', [{ id: 'x', v: 'B' }, { id: 'y', v: 'C' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['B', 'C']);
    assert.strictEqual(await a.count('list'), 2);
    // and after a restart
    await a.close();
    const b = await start(dir);
    assert.deepStrictEqual(values(await b.find('list')), ['B', 'C']);
    // a removed item is removed
    writeSeed(dir, 'list', [{ id: 'y', v: 'C' }]);
    assert.deepStrictEqual(values(await b.find('list')), ['C']);
});

test('#148 an object file follows edits too (the issue: {"title":"旧"} -> {"title":"新"})', async () => {
    const dir = mkTmp('bracify-sync2-');
    writeSeed(dir, 'site', { title: '旧' });
    const a = await start(dir);
    assert.strictEqual((await a.find('site'))[0].title, '旧');
    writeSeed(dir, 'site', { title: '新' });
    const rows = await a.find('site');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].title, '新');
    assert.strictEqual(rows[0].id, '__default__');
});

test('#148 a Data API write marks the entity; a later file edit is not imported (they disagree), the data is kept', async () => {
    const dir = mkTmp('bracify-sync3-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.save('list', 'sent', { v: 'FROM-FORM' });
    assert.strictEqual((await a.getConfig('seed:list')).changed, true);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'A' }], 'the file is never written by the Data API');
    writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['A', 'FROM-FORM']);
    const st = await a.seedState('list');
    assert.deepStrictEqual(sync(st), { file: true, conflict: true, dataChanged: false, invalid: false, fileCount: 1, dataCount: 2, removed: 1, replaced: 1, unwritable: '' });
    // a remove through the API marks it too
    const dir2 = mkTmp('bracify-sync3b-');
    writeSeed(dir2, 'list', [{ id: 'x', v: 'A' }, { id: 'y', v: 'B' }]);
    const b = await start(dir2);
    await b.remove('list', { id: 'y' });
    writeSeed(dir2, 'list', [{ id: 'x', v: 'Z' }]);
    assert.deepStrictEqual(values(await b.find('list')), ['A']);
});

test('#148 a write without a file never creates a state; an entity without a file is untouched', async () => {
    const dir = mkTmp('bracify-sync4-');
    const a = await start(dir);
    await a.save('contacts', null, { email: 'a@example.org' });
    assert.strictEqual(await a.getConfig('seed:contacts'), null);
    assert.deepStrictEqual(sync(await a.seedState('contacts')), { ...NO_FILE, dataCount: 1 });
});

test('#148 importSeedFile and writeSeedFile resolve a disagreement', async () => {
    const dir = mkTmp('bracify-sync5-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.save('list', 'sent', { v: 'FORM' });
    writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
    await a.importSeedFile('list');
    assert.deepStrictEqual(values(await a.find('list')), ['B']);
    assert.strictEqual((await a.seedState('list')).conflict, false);
    // and the other way
    await a.save('list', 'sent2', { v: 'FORM2' });
    writeSeed(dir, 'list', [{ id: 'x', v: 'C' }]);
    assert.strictEqual((await a.seedState('list')).conflict, true);
    await a.writeSeedFile('list');
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'B' }, { id: 'sent2', v: 'FORM2' }]);
    assert.strictEqual((await a.seedState('list')).conflict, false);
    // now in step again: a hand edit is imported
    writeSeed(dir, 'list', [{ id: 'x', v: 'D' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['D']);
});

test('#148 writeSeedFile keeps an object file an object, and writes ids into an array file', async () => {
    const dir = mkTmp('bracify-sync6-');
    writeSeed(dir, 'site', { title: 'T' });
    writeSeed(dir, 'list', [{ v: 'no id' }]);
    const a = await start(dir);
    const [site] = await a.find('site');
    await a.save('site', site.id, { title: 'T2' });
    await a.writeSeedFile('site');
    assert.deepStrictEqual(readSeed(dir, 'site'), { title: 'T2' });
    assert.ok(fs.readFileSync(seedFile(dir, 'site'), 'utf8').endsWith('}\n'));
    assert.match(fs.readFileSync(seedFile(dir, 'site'), 'utf8'), /\n  "title"/, 'indented by 2');
    await a.writeSeedFile('list');
    const list = readSeed(dir, 'list');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].v, 'no id');
    assert.ok(list[0].id && Object.keys(list[0])[0] === 'id', 'id first');
    // the written file is not imported again (same hash): the id stays
    assert.strictEqual((await a.find('list'))[0].id, list[0].id);
});

test('#148 a broken file is not imported: the data is used and nothing is lost; fixing the file imports it', async () => {
    const dir = mkTmp('bracify-sync7-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('list');
    writeSeed(dir, 'list', '[{ broken', true);
    assert.deepStrictEqual(values(await a.find('list')), ['A']);
    const st = await a.seedState('list');
    assert.strictEqual(st.invalid, true);
    await assert.rejects(a.importSeedFile('list'), /not valid JSON/);
    writeSeed(dir, 'list', [{ id: 'x', v: 'FIXED' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['FIXED']);
});

test('#148 a file created later: imported when the entity has no data, a disagreement when it has', async () => {
    const dir = mkTmp('bracify-sync8-');
    const a = await start(dir);
    writeSeed(dir, 'fresh', [{ id: '1', v: 'new' }]);
    assert.deepStrictEqual(values(await a.find('fresh')), ['new']);
    await a.save('had', '1', { v: 'existing' });
    writeSeed(dir, 'had', [{ id: '1', v: 'file' }]);
    assert.deepStrictEqual(values(await a.find('had')), ['existing']);
    assert.strictEqual((await a.seedState('had')).conflict, true);
});

test('#148 a deleted file leaves the data alone', async () => {
    const dir = mkTmp('bracify-sync9-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('list');
    fs.unlinkSync(seedFile(dir, 'list'));
    assert.deepStrictEqual(values(await a.find('list')), ['A']);
    assert.strictEqual((await a.seedState('list')).file, false);
});

test('#148 a data.db from an earlier version: same content -> in step, different -> they disagree', async () => {
    const dir = mkTmp('bracify-sync10-');
    writeSeed(dir, 'same', [{ v: 'A' }, { v: 'B' }]); // ids are random on import
    writeSeed(dir, 'diff', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('same'); await a.find('diff');
    await a.save('diff', 'x', { v: 'EDITED' });
    // back to the old markers only
    await new Promise((res, rej) => a.db.run("DELETE FROM config WHERE name LIKE 'seed:%'", (e) => e ? rej(e) : res()));
    for (const e of ['same', 'diff']) await a.saveConfig(`seed_imported:${e}`, true);
    await a.close();
    const b = await start(dir);
    assert.strictEqual((await b.seedState('same')).conflict, false);
    assert.strictEqual((await b.seedState('diff')).conflict, true);
    assert.strictEqual(await b.getConfig('seed_imported:same'), null, 'the old marker is replaced');
    // in step: a later edit is imported
    writeSeed(dir, 'same', [{ id: 'z', v: 'C' }]);
    assert.deepStrictEqual(values(await b.find('same')), ['C']);
    assert.deepStrictEqual(values(await b.find('diff')), ['EDITED']);
});

test('#148 a routed SQLite database never imports the data files', async () => {
    const dir = mkTmp('bracify-sync11-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir, { storage: path.join(dir, 'other.db'), seeds: false });
    assert.deepStrictEqual(await a.find('list'), []);
    await a.save('list', 'y', { v: 'B' });
    assert.strictEqual(await a.getConfig('seed:list'), null);
});

// ---------------------------------------------------------------------------------------------
// Review follow-up: form data, races, routes, files Studio cannot write, counts, failures
// ---------------------------------------------------------------------------------------------
const stateOf = (a, entity) => a.getConfig(`seed:${entity}`);
const tmpLeft = (dir) => fs.readdirSync(path.join(dir, '_sys', 'data')).filter(f => f.endsWith('.tmp'));

test('#148 form data never reaches the file: after a Data API write, Studio edits go to the data only (dataChanged)', async () => {
    const dir = mkTmp('bracify-sync-form-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    // a Studio edit on an entity in step stays in step
    let r = await a.studioSave('list', 'x', { v: 'A2' });
    assert.strictEqual(r.written, true);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'A2' }]);
    assert.deepStrictEqual(await stateOf(a, 'list'), { hash: (await stateOf(a, 'list')).hash, changed: false });
    // a form write, then Studio edits: never written to the file
    await a.save('list', 'form1', { v: 'PERSONAL' });
    const before = fs.readFileSync(seedFile(dir, 'list'), 'utf8');
    r = await a.studioSave('list', 'x', { v: 'A3' });
    assert.strictEqual(r.written, false);
    r = await a.studioSave('list', null, { v: 'NEW' });
    assert.strictEqual(r.written, false);
    assert.strictEqual(typeof r.id, 'string');
    await a.studioRemove('list', { id: r.id });
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'list'), 'utf8'), before, 'the file is untouched');
    assert.doesNotMatch(fs.readFileSync(seedFile(dir, 'list'), 'utf8'), /PERSONAL/);
    const st = await a.seedState('list');
    assert.strictEqual(st.dataChanged, true);
    assert.strictEqual(st.conflict, false);
    assert.deepStrictEqual(values(await a.find('list')), ['A3', 'PERSONAL']);
    // "Save to the file" writes everything, received data included, and they are in step again
    assert.strictEqual((await a.writeSeedFile('list')).written, true);
    assert.deepStrictEqual(readSeed(dir, 'list').map(i => i.v).sort(), ['A3', 'PERSONAL']);
    assert.strictEqual((await a.seedState('list')).dataChanged, false);
});

test('#148 a form write from another process between the read and the state update is never lost (BEGIN IMMEDIATE)', async () => {
    const dir = mkTmp('bracify-sync-race-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const studio = await start(dir);
    const preview = await start(dir); // the project's server: its own connection
    await studio.find('list'); await preview.find('list');
    for (const run of [(e) => studio.studioSave(e, 'x', { v: 'A2' }), (e) => studio.writeSeedFile(e)]) {
        let formSave = null;
        // The rows are read and the file is written; before the state is set, a form is sent from the other process. It
        // gets the time to finish unless the lock makes it wait.
        studio._setState = async function (...args) {
            delete studio._setState;
            formSave = preview.save('list', null, { v: 'FORM' });
            await Promise.race([formSave, sleep(300)]);
            return SQLiteAdapter.prototype._setState.apply(this, args);
        };
        try { await run('list'); } finally { delete studio._setState; }
        assert.ok(formSave, 'the form write was injected');
        await formSave;
        assert.ok(!readSeed(dir, 'list').some(i => i.v === 'FORM'), 'the form record waited for the lock, so it is not in the file');
        assert.strictEqual((await stateOf(preview, 'list')).changed, true, 'and the data is marked');
        // a later hand edit does not delete the form record
        writeSeed(dir, 'list', [{ id: 'x', v: 'HAND' }]);
        assert.ok((await preview.find('list')).some(i => i.v === 'FORM'));
        assert.strictEqual((await studio.seedState('list')).conflict, true);
        // back in step for the second round
        await studio.importSeedFile('list');
        await preview.find('list');
    }
});

test('#148 DbManager: a routed entity never imports its file, at start or later; other entities do', async () => {
    const dir = mkTmp('bracify-sync-route-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    writeSeed(dir, 'local', [{ id: 'y', v: 'L' }]);
    const other = path.join(dir, 'other.db');
    const setupDb = await start(dir, { seeds: false });
    await setupDb.saveConfig('db', [{ target_entity: 'li*', engine: 'sqlite', option: { storage: other } }]);
    await setupDb.close();
    db.setDriver(sqlite3);
    const m = await db.openProject(dir);
    try {
        assert.deepStrictEqual(await m.find('list', {}), [], 'the routed database has no data from the file');
        assert.strictEqual(await m.seedState('list'), null);
        writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
        assert.deepStrictEqual(await m.find('list', {}), []);
        // the built-in database never took the file either
        const rows = await m.projectDB._all("SELECT id FROM data_records WHERE entity = 'list'");
        assert.deepStrictEqual(rows, []);
        assert.strictEqual(await m.projectDB.getConfig('seed:list'), null);
        assert.deepStrictEqual(values(await m.find('local', {})), ['L']);
    } finally {
        await m.close();
    }
});

test('#148 Studio does not write a file with duplicate ids or non-record items (data only, with the reason)', async () => {
    const dir = mkTmp('bracify-sync-unwritable-');
    writeSeed(dir, 'dup', [{ id: 'a', v: '1' }, { id: 'a', v: '2' }, { id: 'b', v: '3' }]);
    writeSeed(dir, 'mixed', [{ id: 'a', v: 'A' }, 'text', 3]);
    const a = await start(dir);
    for (const [entity, reason] of [['dup', 'duplicateIds'], ['mixed', 'notRecords']]) {
        const before = fs.readFileSync(seedFile(dir, entity), 'utf8');
        assert.strictEqual((await a.seedState(entity)).unwritable, reason);
        const r = await a.studioSave(entity, 'a', { v: 'EDIT' });
        assert.strictEqual(r.written, false);
        assert.strictEqual(r.unwritable, reason);
        assert.strictEqual(fs.readFileSync(seedFile(dir, entity), 'utf8'), before, `${entity}: the file is untouched`);
        assert.ok(values(await a.find(entity)).includes('EDIT'), `${entity}: saved to the data`);
    }
    // fixing the file: they are asked to choose (the edit is not lost), then Studio writes again
    writeSeed(dir, 'mixed', [{ id: 'a', v: 'A' }]);
    assert.strictEqual((await a.seedState('mixed')).conflict, true);
    await a.importSeedFile('mixed');
    assert.strictEqual((await a.studioSave('mixed', 'a', { v: 'OK' })).written, true);
    assert.deepStrictEqual(readSeed(dir, 'mixed'), [{ id: 'a', v: 'OK' }]);
});

test('#148 numeric ids stay numbers in the file; new records keep their string ids', async () => {
    const dir = mkTmp('bracify-sync-numid-');
    writeSeed(dir, 'list', [{ id: 1, v: 'A' }, { id: 2, v: 'B' }, { id: '3', v: 'C' }]);
    const a = await start(dir);
    assert.strictEqual((await a.studioSave('list', '1', { v: 'A2' })).written, true);
    let file = readSeed(dir, 'list');
    assert.deepStrictEqual(file, [{ id: 1, v: 'A2' }, { id: 2, v: 'B' }, { id: '3', v: 'C' }]);
    const r = await a.studioSave('list', null, { v: 'NEW' });
    file = readSeed(dir, 'list');
    assert.strictEqual(file.length, 4);
    assert.strictEqual(file.find(i => i.v === 'NEW').id, r.id);
    assert.strictEqual(typeof r.id, 'string');
    assert.strictEqual(file.find(i => i.v === 'B').id, 2);
    assert.strictEqual((await a.seedState('list')).dataChanged, false);
});

test('#148 a single-object file: an edit writes the object, adding a record does not write it (reason shown)', async () => {
    const dir = mkTmp('bracify-sync-object-');
    writeSeed(dir, 'site', { title: 'T' });
    writeSeed(dir, 'conf', { id: 7, name: 'N' });
    const a = await start(dir);
    assert.strictEqual((await a.studioSave('site', '__default__', { title: 'T2' })).written, true);
    assert.deepStrictEqual(readSeed(dir, 'site'), { title: 'T2' });
    assert.strictEqual((await a.studioSave('conf', '7', { name: 'N2' })).written, true);
    assert.deepStrictEqual(readSeed(dir, 'conf'), { id: 7, name: 'N2' });
    const r = await a.studioSave('site', null, { title: 'SECOND' });
    assert.strictEqual(r.written, false);
    assert.strictEqual(r.unwritable, 'singleObject');
    assert.deepStrictEqual(readSeed(dir, 'site'), { title: 'T2' }, 'still the object, no "__default__" array');
    const st = await a.seedState('site');
    assert.strictEqual(st.unwritable, 'singleObject');
    assert.strictEqual(st.dataCount, 2);
});

test('#148 "Use the file" counts: id-less items are matched by content; removed and replaced', async () => {
    const dir = mkTmp('bracify-sync-count-');
    writeSeed(dir, 'list', [{ v: 'A' }, { v: 'B' }, { v: 'C' }]); // random ids on import
    const a = await start(dir);
    await a.find('list');
    await a.save('list', 'f', { v: 'F' });
    let st = await a.seedState('list');
    assert.strictEqual(st.dataChanged, true);
    assert.strictEqual(st.removed, 1, 'only the form record is not in the file');
    assert.strictEqual(st.replaced, 0);
    writeSeed(dir, 'list', [{ v: 'A' }, { v: 'B2' }, { id: 'f', v: 'F2' }]);
    st = await a.seedState('list');
    assert.strictEqual(st.conflict, true);
    assert.strictEqual(st.removed, 2, 'B and C are not in the file');
    assert.strictEqual(st.replaced, 1, 'f changes to F2');
    assert.strictEqual(st.fileCount, 3);
    assert.strictEqual(st.dataCount, 4);
});

test('#148 "Use the file" with an old fingerprint (expect) changes nothing', async () => {
    const dir = mkTmp('bracify-sync-expect-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.save('list', 'f1', { v: 'FORM' });
    writeSeed(dir, 'list', [{ id: 'x', v: 'HAND' }]);
    const shownState = await a.seedState('list');
    await a.save('list', 'f2', { v: 'FORM2' }); // sent while the screen was open
    assert.strictEqual(await a.importSeedFile('list', shownState.dataHash), false);
    assert.deepStrictEqual(values(await a.find('list')), ['A', 'FORM', 'FORM2']);
    assert.strictEqual(await a.importSeedFile('list', ''), false);
    const now = await a.seedState('list');
    assert.notStrictEqual(now.dataHash, shownState.dataHash);
    assert.strictEqual(await a.importSeedFile('list', now.dataHash), true);
    assert.deepStrictEqual(values(await a.find('list')), ['HAND']);
});

test('#148 a write that changes nothing does not mark the data', async () => {
    const dir = mkTmp('bracify-sync-noop-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }, { id: 'y', v: 'B' }]);
    const a = await start(dir);
    await a.remove('list', { id: 'nope' });
    assert.strictEqual((await stateOf(a, 'list')).changed, false, 'nothing deleted');
    await a.save('list', 'x', { id: 'x', v: 'A' });
    assert.strictEqual((await stateOf(a, 'list')).changed, false, 'the same content');
    const before = fs.readFileSync(seedFile(dir, 'list'), 'utf8');
    assert.strictEqual((await a.studioRemove('list', { id: 'nope' })).written, false);
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'list'), 'utf8'), before);
    // still in step: a hand edit is imported
    writeSeed(dir, 'list', [{ id: 'x', v: 'HAND' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['HAND']);
});

test('#148 an edit of the same size within the same mtime is noticed', async () => {
    const dir = mkTmp('bracify-sync-mtime-');
    const f = seedFile(dir, 'list');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const t = new Date(Math.floor(Date.now() / 1000) * 1000);
    fs.writeFileSync(f, JSON.stringify([{ id: 'x', v: 'A' }]));
    fs.utimesSync(f, t, t);
    const a = await start(dir);
    assert.deepStrictEqual(values(await a.find('list')), ['A']);
    const ino = fs.statSync(f).ino;
    fs.writeFileSync(f, JSON.stringify([{ id: 'x', v: 'B' }]));
    fs.utimesSync(f, t, t);
    assert.strictEqual(fs.statSync(f).ino, ino, 'same size, mtime and inode');
    assert.deepStrictEqual(values(await a.find('list')), ['B']);
});

test('#148 a hand edit just before Studio puts the file in place is kept; they disagree', async () => {
    const dir = mkTmp('bracify-sync-handrace-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('list');
    const real = fs.writeFileSync;
    fs.writeFileSync = function (file, ...rest) {
        const out = real.call(fs, file, ...rest);
        if (String(file).endsWith('.tmp')) {
            fs.writeFileSync = real;
            real.call(fs, seedFile(dir, 'list'), JSON.stringify([{ id: 'x', v: 'HAND' }])); // the user saves in an editor now
        }
        return out;
    };
    let r;
    try { r = await a.studioSave('list', 'x', { v: 'STUDIO' }); } finally { fs.writeFileSync = real; }
    assert.strictEqual(r.written, false);
    assert.strictEqual(r.raced, true);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'HAND' }], 'the hand edit is not overwritten');
    assert.deepStrictEqual(tmpLeft(dir), []);
    assert.deepStrictEqual(values(await a.find('list')), ['STUDIO']);
    assert.strictEqual((await a.seedState('list')).conflict, true);
});

test('#148 a write that fails (the file is open elsewhere) still saves the record; Save to the file writes it later', async () => {
    const dir = mkTmp('bracify-sync-fail-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('list');
    const real = fs.renameSync;
    let tries = 0;
    fs.renameSync = () => { tries++; const e = new Error('EPERM: operation not permitted'); e.code = 'EPERM'; throw e; };
    let r;
    try { r = await a.studioSave('list', 'x', { v: 'B' }); } finally { fs.renameSync = real; }
    assert.strictEqual(r.written, false);
    assert.ok(r.error && r.error.code === 'EPERM');
    assert.ok(tries > 1, 'retried');
    assert.deepStrictEqual(tmpLeft(dir), [], 'the temporary file is removed');
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'A' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['B']);
    assert.strictEqual((await a.seedState('list')).dataChanged, true);
    // the target is a directory: Save to the file fails too, and leaves nothing behind
    const dir2 = mkTmp('bracify-sync-fail2-');
    fs.mkdirSync(seedFile(dir2, 'list'), { recursive: true });
    const b = await start(dir2);
    await b.save('list', 'x', { v: 'X' });
    const w = await b.writeSeedFile('list');
    assert.strictEqual(w.written, false);
    assert.ok(w.error);
    assert.deepStrictEqual(tmpLeft(dir2), []);
    // and later it works
    assert.strictEqual((await a.writeSeedFile('list')).written, true);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'B' }]);
    assert.strictEqual((await a.seedState('list')).dataChanged, false);
});

test('#148 a deleted file made again is handled as a file created later (never replaces the data silently)', async () => {
    const dir = mkTmp('bracify-sync-recreate-');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    writeSeed(dir, 'same', [{ id: 'x', v: 'S' }]);
    const a = await start(dir);
    await a.find('list'); await a.find('same');
    fs.unlinkSync(seedFile(dir, 'list'));
    fs.unlinkSync(seedFile(dir, 'same'));
    assert.deepStrictEqual(values(await a.find('list')), ['A']);
    await a.find('same');
    assert.strictEqual((await stateOf(a, 'list')).hash, null, 'the deletion is recorded');
    writeSeed(dir, 'list', [{ id: 'x', v: 'OTHER' }]);
    assert.deepStrictEqual(values(await a.find('list')), ['A'], 'not replaced');
    assert.strictEqual((await a.seedState('list')).conflict, true);
    // the same content: in step again
    writeSeed(dir, 'same', [{ id: 'x', v: 'S' }]);
    await a.find('same');
    const st = await a.seedState('same');
    assert.strictEqual(st.conflict || st.dataChanged, false);
    // noticed by another process (a fresh adapter) too
    fs.unlinkSync(seedFile(dir, 'same'));
    const b = await start(dir);
    await b.find('same');
    writeSeed(dir, 'same', [{ id: 'x', v: 'NEW' }]);
    assert.deepStrictEqual(values(await a.find('same')), ['S']);
});

// ---------------------------------------------------------------------------------------------
// The server and the static build
// ---------------------------------------------------------------------------------------------
const PAGE = `<!DOCTYPE html><html><head><title>t</title><link data-t-source="list" href="_sys/data/list.json"></head>
<body><p data-t-list="list" class="v">{list.v}</p></body></html>`;
const shown = (html) => Array.from(html.matchAll(/<p class="v">([^<]*)<\/p>/g)).map(m => m[1]).sort();

test('#148 SSR shows an edited file without a restart, in production mode too (the issue steps)', async () => {
    const dir = mkTmp('bracify-sync-ssr-');
    fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const server = new EngineServer(0, () => { }, { sqlite3 });
    await server.start();
    try {
        await server.setCurrentProjectPath(dir);
        const get = async () => shown(await (await fetch(`http://localhost:${server.port}/index.html`)).text());
        assert.deepStrictEqual(await get(), ['A']);
        writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
        assert.deepStrictEqual(await get(), ['B']);
    } finally {
        await server.stop();
    }
});

test('#148 the CLI build uses an edited file by the same rules, and never changes data.db or the file', async () => {
    const dir = mkTmp('bracify-sync-cli-');
    fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const a = await start(dir);
    await a.find('list');
    await a.close();
    writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
    const dbBefore = fs.readFileSync(path.join(dir, '_sys', 'data.db'));
    const out = mkTmp('bracify-sync-cli-out-');
    const r = spawnSync(process.execPath, [cliPath, dir, out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(shown(fs.readFileSync(path.join(out, 'index.html'), 'utf8')), ['B']);
    assert.ok(fs.readFileSync(path.join(dir, '_sys', 'data.db')).equals(dbBefore), 'data.db unchanged');
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'B' }]);
});

// ---------------------------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------------------------
let tmpRoot, studioDir, server, base, ready = null;
const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/', ...headers },
    body: new URLSearchParams(fields).toString()
});
const loc = (r) => r.headers.get('location') || '';
const setup = () => ready || (ready = (async () => {
    tmpRoot = mkTmp('bracify-sync-studio-');
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
})());
after(async () => { if (ready) { try { await server.stop(); } catch { /* ignore */ } } });
const addProject = async (id, files = {}) => {
    const dir = path.join(tmpRoot, 'proj-' + id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
    for (const [rel, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), c); }
    await registerProject(server, { id, name: id, path: dir, port: '0', status: 'stopped' });
    return dir;
};
const projectRows = async (dir, entity) => {
    const m = await db.openProject(dir);
    try { return await m.find(entity, {}); } finally { await m.close(); }
};

test('#148 Studio create / update / delete write the whole entity to the file', async () => {
    await setup();
    const dir = await addProject('s1');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    let r = await post('/_sys/studio/records?project=s1&entity=list', { v: 'NEW' });
    assert.strictEqual(r.status, 303, loc(r));
    let file = readSeed(dir, 'list');
    assert.deepStrictEqual(file.map(f => f.v).sort(), ['A', 'NEW']);
    const newId = file.find(f => f.v === 'NEW').id;
    r = await post(`/_sys/studio/records/update?project=s1&entity=list&id=x`, { v: 'A2' });
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list').map(f => f.v).sort(), ['A2', 'NEW']);
    r = await post(`/_sys/studio/records/delete?project=s1&entity=list&id=${newId}`);
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list').map(noTimes), [{ id: 'x', v: 'A2' }]);
    // in step: a hand edit shows in Studio afterwards
    writeSeed(dir, 'list', [{ id: 'x', v: 'HAND' }]);
    assert.deepStrictEqual(values(await projectRows(dir, 'list')), ['HAND']);
});

test('#148 Studio does not write a file that does not exist, nor for an entity with a password field', async () => {
    await setup();
    const dir = await addProject('s2', {
        'users.html': '<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pass"></form>'
    });
    let r = await post('/_sys/studio/records?project=s2&entity=other', { v: 'x' });
    assert.ok(!fs.existsSync(seedFile(dir, 'other')));
    writeSeed(dir, 'users', [{ id: 'u', name: 'N' }]);
    const before = fs.readFileSync(seedFile(dir, 'users'), 'utf8');
    r = await post('/_sys/studio/records/update?project=s2&entity=users&id=u', { name: 'N2' });
    assert.strictEqual(r.status, 303, loc(r));
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'users'), 'utf8'), before, 'file untouched');
    assert.deepStrictEqual(values(await projectRows(dir, 'users'), 'name'), ['N2']);
});

test('#148 Studio: a disagreement shows on the entity screen; edits go to the data only; use=file / use=data resolve it', async () => {
    await setup();
    const dir = await addProject('s3');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }, { id: 'y', v: 'B' }]);
    // A form send (Data API on the project's DB, as the preview server would)
    const m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FORM' });
    await m.close();
    writeSeed(dir, 'list', [{ id: 'x', v: 'HAND' }]);

    let d = await server.studioData.fetch('_sys/studio/sync.json?project=s3&entity=list');
    assert.deepStrictEqual(sync(d), { file: true, password: false, conflict: true, dataChanged: false, invalid: false, isSame: false, fileCount: 1, dataCount: 3, removed: 2, replaced: 1, unwritable: '',
        fileText: '1 record', dataText: '3', removedText: '2 records that are not in the file are deleted', replacedText: '1 record changes to what the file says' });
    let page = await (await fetch(`${base}/data/entity.html?project=s3&entity=list`)).text();
    assert.match(page, /The file and the data disagree/);
    assert.match(page, /2 records that are not in the file are deleted/);
    assert.match(page, /1 record changes to what the file says/);
    assert.match(page, new RegExp(`name="expect" value="${d.dataHash}"`));
    assert.match(page, /Data received from forms goes into the file too/);
    assert.match(page, /name="use" value="file"/);
    assert.match(page, /name="use" value="data"/);

    // an edit while they disagree: data only, the hand-edited file is kept
    let r = await post('/_sys/studio/records/update?project=s3&entity=list&id=y', { v: 'B2' });
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'HAND' }]);

    d = await server.studioData.fetch('_sys/studio/sync.json?project=s3&entity=list');
    r = await post('/_sys/studio/records/sync?project=s3&entity=list', { use: 'file', expect: d.dataHash, 'data-t-redirect': '/data/entity.html?project=s3&entity=list' });
    assert.strictEqual(r.status, 303);
    assert.strictEqual(loc(r), '/data/entity.html?project=s3&entity=list');
    assert.deepStrictEqual(values(await projectRows(dir, 'list')), ['HAND']);
    d = await server.studioData.fetch('_sys/studio/sync.json?project=s3&entity=list');
    assert.strictEqual(d.conflict, false);
    page = await (await fetch(`${base}/data/entity.html?project=s3&entity=list`)).text();
    assert.doesNotMatch(page, /The file and the data disagree/);
    assert.match(page, /Kept in step with/);

    // use=data
    const m2 = await db.openProject(dir);
    await m2.save('list', 'f2', { v: 'FORM2' });
    await m2.close();
    writeSeed(dir, 'list', [{ id: 'x', v: 'HAND2' }]);
    r = await post('/_sys/studio/records/sync?project=s3&entity=list', { use: 'data' });
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list').map(f => f.v).sort(), ['FORM2', 'HAND']);
});

test('#148 records/sync refuses a bad choice, a missing file, a broken file for use=file, and a foreign Origin', async () => {
    await setup();
    const dir = await addProject('s4');
    const err = (r) => new URL(loc(r), base).searchParams.get('error') || '';
    let r = await post('/_sys/studio/records/sync?project=s4&entity=list', { use: 'both' });
    assert.match(err(r), /Use the file/);
    r = await post('/_sys/studio/records/sync?project=s4&entity=list', { use: 'file' });
    assert.match(err(r), /no data file/);
    writeSeed(dir, 'list', '{ broken', true);
    r = await post('/_sys/studio/records/sync?project=s4&entity=list', { use: 'file' });
    assert.match(err(r), /not valid JSON/);
    r = await post('/_sys/studio/records/sync?project=s4&entity=list', { use: 'data' }, { Origin: 'http://evil.example' });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'list'), 'utf8'), '{ broken');
});

test('#148 sync.json for an entity without a file', async () => {
    await setup();
    await addProject('s5');
    const d = await server.studioData.fetch('_sys/studio/sync.json?project=s5&entity=nothing');
    assert.deepStrictEqual(sync(d), { ...NO_FILE, password: false, isSame: false, dataCount: 0, fileText: '0 records', dataText: '0', removedText: '0 records that are not in the file are deleted', replacedText: '0 records change to what the file says' });
});

test('#148 Studio screen: data with form changes (dataChanged), the Save to the file warning, and no write to the file', async () => {
    await setup();
    const dir = await addProject('s6');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FROM-FORM' });
    await m.close();
    const before = fs.readFileSync(seedFile(dir, 'list'), 'utf8');
    const r = await post('/_sys/studio/records/update?project=s6&entity=list&id=x', { v: 'A2', 'data-t-redirect': '/data/entity.html?project=s6&entity=list' });
    assert.strictEqual(r.status, 303);
    assert.strictEqual(loc(r), '/data/entity.html?project=s6&entity=list');
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'list'), 'utf8'), before);
    const d = await server.studioData.fetch('_sys/studio/sync.json?project=s6&entity=list');
    assert.strictEqual(d.dataChanged, true);
    const page = await (await fetch(`${base}/data/entity.html?project=s6&entity=list`)).text();
    assert.match(page, /The data has changes that are not in the file/);
    assert.doesNotMatch(page, /The file and the data disagree/);
    assert.doesNotMatch(page, /Kept in step with/);
    assert.match(page, /Data received from forms goes into the file too/);
    assert.match(page, new RegExp(`name="expect" value="${d.dataHash}"`));
    assert.match(page, /1 record that is not in the file is deleted/);
});

test('#148 Studio screen: why a file is not written (duplicate ids, password field)', async () => {
    await setup();
    const dir = await addProject('s7', {
        'users.html': '<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pass"></form>'
    });
    writeSeed(dir, 'list', [{ id: 'a', v: '1' }, { id: 'a', v: '2' }]);
    writeSeed(dir, 'users', [{ id: 'u', name: 'N' }]);
    let d = await server.studioData.fetch('_sys/studio/sync.json?project=s7&entity=list');
    assert.match(d.unwritable, /same id/);
    let page = await (await fetch(`${base}/data/entity.html?project=s7&entity=list`)).text();
    assert.match(page, /some records in the file have the same id/);
    assert.doesNotMatch(page, /Kept in step with/);
    d = await server.studioData.fetch('_sys/studio/sync.json?project=s7&entity=users');
    assert.match(d.unwritable, /password/);
    page = await (await fetch(`${base}/data/entity.html?project=s7&entity=users`)).text();
    assert.match(page, /passwords are never written to the file/);
});

test('Save to the file never writes an entity with a password field: refused, and not offered on the screen', async () => {
    await setup();
    const dir = await addProject('s7p', {
        'users.html': '<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pass"></form>'
    });
    writeSeed(dir, 'users', [{ id: 'u', name: 'N' }]);
    // a password saved through a form (the Data API path), then an edit in Studio: the data now differs from the file
    const m = await db.openProject(dir);
    await m.save('users', 'u2', { name: 'Form user', pass: 'SECRET-VALUE' });
    await m.close();
    let r = await post('/_sys/studio/records/update?project=s7p&entity=users&id=u', { name: 'N2' });
    assert.strictEqual(r.status, 303, loc(r));
    const before = fs.readFileSync(seedFile(dir, 'users'), 'utf8');
    const d = await server.studioData.fetch('_sys/studio/sync.json?project=s7p&entity=users');
    assert.strictEqual(d.password, true);
    assert.ok(d.dataChanged || d.conflict, JSON.stringify(d));
    const page = await (await fetch(`${base}/data/entity.html?project=s7p&entity=users`)).text();
    assert.doesNotMatch(page, /name="use" value="data"/, 'Save to the file is not offered');
    assert.doesNotMatch(page, /Data received from forms goes into the file too/);
    assert.match(page, /name="use" value="file"/, 'Use the file stays');
    assert.match(page, /passwords are never written to the file/);
    // a direct request is refused, and the file is untouched
    r = await post('/_sys/studio/records/sync?project=s7p&entity=users', { use: 'data', 'data-t-redirect': '/data/entity.html?project=s7p&entity=users' });
    assert.strictEqual(r.status, 303);
    assert.match(new URL(loc(r), base).searchParams.get('error') || '', /password field/);
    assert.strictEqual(fs.readFileSync(seedFile(dir, 'users'), 'utf8'), before);
    assert.doesNotMatch(fs.readFileSync(seedFile(dir, 'users'), 'utf8'), /SECRET-VALUE/);
    // an entity without a password field still offers it
    const d2 = await server.studioData.fetch('_sys/studio/sync.json?project=s7p&entity=nothing');
    assert.strictEqual(d2.password, false);
});

// The entity screen, its text and the values of its "use" buttons
const syncScreen = async (id, entity) => {
    const d = await server.studioData.fetch(`_sys/studio/sync.json?project=${id}&entity=${entity}`);
    const html = await (await fetch(`${base}/data/entity.html?project=${id}&entity=${entity}`)).text();
    const doc = new JSDOM(html).window.document;
    return { d, text: doc.body.textContent.replace(/\s+/g, ' '), uses: Array.from(doc.querySelectorAll('input[name="use"]'), i => i.value) };
};
const USERS_PAGE = '<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pass"></form>';
const CHOICES = /The file and the data disagree|The data has changes that are not in the file|choose one|You can leave this as it is|Kept in step with/;

test('Studio screen: written data with the same content as the file offers only "Save to the file"', async () => {
    await setup();
    const dir = await addProject('same');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    // a form adds a record, and it is deleted again
    const m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FORM' });
    let s = await syncScreen('same', 'list');
    assert.deepStrictEqual([s.d.dataChanged, s.d.isSame, s.uses], [true, false, ['file', 'data']]);
    assert.match(s.text, /choose one/);
    assert.doesNotMatch(s.text, /You can leave this as it is|have the same content/);
    await m.remove('list', { id: 'f1' });
    s = await syncScreen('same', 'list');
    assert.deepStrictEqual([s.d.dataChanged, s.d.isSame, s.uses], [true, true, ['data']]);
    assert.match(s.text, /The file and the data have the same content \(_sys\/data\/list\.json\)/);
    assert.match(s.text, /Data received from forms goes into the file too/);
    assert.doesNotMatch(s.text, CHOICES);
    // both changed, to the same content
    await m.save('list', 'x', { id: 'x', v: 'B' });
    await m.close();
    writeSeed(dir, 'list', [{ id: 'x', v: 'B' }]);
    s = await syncScreen('same', 'list');
    assert.deepStrictEqual([s.d.isSame, s.uses], [true, ['data']]);
    assert.doesNotMatch(s.text, CHOICES);
    // "Save to the file" puts them in step again
    assert.strictEqual((await post('/_sys/studio/records/sync?project=same&entity=list', { use: 'data' })).status, 303);
    s = await syncScreen('same', 'list');
    assert.deepStrictEqual([s.d.conflict, s.d.dataChanged, s.d.isSame, s.uses], [false, false, false, []]);
    assert.match(s.text, /Kept in step with/);
});

test('Studio screen: a broken file, or one with duplicate ids, never counts as the same content', async () => {
    await setup();
    const dir = await addProject('notsame');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    writeSeed(dir, 'dup', [{ id: 'a', v: '1' }, { id: 'a', v: '1' }]);
    const m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FORM' });
    for (const r of await m.find('list', {})) await m.remove('list', { id: r.id });
    await m.save('dup', 'f1', { v: 'FORM' });
    await m.remove('dup', { id: 'f1' });
    await m.close();
    writeSeed(dir, 'list', '{ broken', true);
    const broken = await server.studioData.fetch('_sys/studio/sync.json?project=notsame&entity=list');
    assert.deepStrictEqual([broken.conflict, broken.invalid, broken.dataCount, broken.isSame], [true, true, 0, false]);
    const dup = await syncScreen('notsame', 'dup');
    assert.deepStrictEqual([dup.d.dataChanged, dup.d.isSame], [true, false]);
    assert.match(dup.text, /some records in the file have the same id/);
});

test('Studio screen: with a password field there is one button at most, and nothing to choose', async () => {
    await setup();
    const dir = await addProject('pwsame', { 'users.html': USERS_PAGE });
    writeSeed(dir, 'users', [{ id: 'u', name: 'N' }]);
    const m = await db.openProject(dir);
    await m.save('users', 'f1', { name: 'F', pass: 'p' });
    let s = await syncScreen('pwsame', 'users');
    assert.deepStrictEqual([s.d.dataChanged, s.d.isSame, s.uses], [true, false, ['file']]);
    assert.match(s.text, /You can leave this as it is\. Press "Use the file" only when/);
    assert.doesNotMatch(s.text, /choose one|Until you choose/);
    writeSeed(dir, 'users', [{ id: 'u', name: 'N2' }]);
    s = await syncScreen('pwsame', 'users');
    assert.deepStrictEqual([s.d.conflict, s.d.isSame, s.uses], [true, false, ['file']]);
    assert.match(s.text, /You can leave this as it is\. Press "Use the file" only when/);
    assert.doesNotMatch(s.text, /choose one|Until you choose/);
    await m.remove('users', { id: 'f1' });
    await m.save('users', 'u', { id: 'u', name: 'N2' });
    await m.close();
    s = await syncScreen('pwsame', 'users');
    assert.deepStrictEqual([s.d.isSame, s.uses], [true, []]);
    assert.ok(s.text.includes(s.d.unwritable));
    assert.doesNotMatch(s.text, CHOICES);
    assert.doesNotMatch(s.text, /have the same content/);
});

test('Studio screen in Japanese: with one button, it does not ask to choose one of two', async () => {
    await setup();
    const i18n = require('../../server/studio-i18n/index.cjs');
    const dir = await addProject('pwja', { 'users.html': USERS_PAGE });
    for (const entity of ['users', 'list']) writeSeed(dir, entity, [{ id: 'u', name: 'N' }]);
    const m = await db.openProject(dir);
    for (const entity of ['users', 'list']) await m.save(entity, 'f1', { name: 'F' });
    await m.close();
    i18n.choose('ja');
    server.languageChanged();
    try {
        const one = await syncScreen('pwja', 'users');
        assert.deepStrictEqual(one.uses, ['file']);
        assert.match(one.text, /ふだんは、このままでかまいません。/);
        assert.doesNotMatch(one.text, /どちらかを選/);
        const two = await syncScreen('pwja', 'list');
        assert.deepStrictEqual(two.uses, ['file', 'data']);
        assert.match(two.text, /どちらかを選んでください/);
    } finally {
        i18n.choose('auto');
        server.languageChanged();
    }
});

test('Studio screen: while a page cannot be read, the same content shows the reason and no button', async (t) => {
    await setup();
    const dir = await addProject('unread', { 'locked.html': '<p>x</p>' });
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    const m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FORM' });
    await m.remove('list', { id: 'f1' });
    await m.close();
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', function (p, ...rest) {
        if (String(p).endsWith('locked.html')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return read.call(this, p, ...rest);
    });
    const s = await syncScreen('unread', 'list');
    assert.deepStrictEqual([s.d.isSame, s.d.password, s.uses], [true, true, []]);
    assert.match(s.text, /because a page of the project could not be read/);
    assert.doesNotMatch(s.text, CHOICES);
});

test('Studio screen: with a password field, the reason is the password whatever the file looks like', async () => {
    await setup();
    const dir = await addProject('pwreason', { 'users.html': USERS_PAGE });
    for (const data of [[{ id: 'a', name: '1' }, { id: 'a', name: '2' }], [{ id: 'a', name: '1' }, 'text']]) {
        writeSeed(dir, 'users', data);
        const { d, text } = await syncScreen('pwreason', 'users');
        assert.match(d.unwritable, /passwords are never written to the file/);
        assert.doesNotMatch(text, /saved to the file again/);
    }
});

test('#148 Studio: Use the file with a stale or missing expect changes nothing and goes back with a note', async () => {
    await setup();
    const dir = await addProject('s8');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    let m = await db.openProject(dir);
    await m.save('list', 'f1', { v: 'FORM' });
    await m.close();
    const shownState = await server.studioData.fetch('_sys/studio/sync.json?project=s8&entity=list');
    m = await db.openProject(dir);
    await m.save('list', 'f2', { v: 'FORM2' });
    await m.close();
    for (const expect of [shownState.dataHash, undefined]) {
        const fields = { use: 'file', 'data-t-redirect': '/data/entity.html?project=s8&entity=list' };
        if (expect) fields.expect = expect;
        const r = await post('/_sys/studio/records/sync?project=s8&entity=list', fields);
        assert.strictEqual(r.status, 303);
        const u = new URL(loc(r), base);
        assert.strictEqual(u.pathname, '/data/entity.html');
        assert.match(u.searchParams.get('error') || '', /data changed after this screen was shown/);
        assert.deepStrictEqual(values(await projectRows(dir, 'list')), ['A', 'FORM', 'FORM2']);
    }
});

test('#148 Studio: a file that cannot be written still saves the record and says why', async () => {
    await setup();
    const dir = await addProject('s9');
    writeSeed(dir, 'list', [{ id: 'x', v: 'A' }]);
    await server.studioData.fetch('_sys/studio/sync.json?project=s9&entity=list');
    const real = fs.renameSync;
    fs.renameSync = () => { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; };
    let r;
    try {
        r = await post('/_sys/studio/records/update?project=s9&entity=list&id=x', { v: 'B', 'data-t-redirect': '/data/entity.html?project=s9&entity=list' });
    } finally { fs.renameSync = real; }
    assert.strictEqual(r.status, 303);
    assert.match(new URL(loc(r), base).searchParams.get('error') || '', /could not be written/);
    assert.deepStrictEqual(values(await projectRows(dir, 'list')), ['B']);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'A' }]);
    const page = await (await fetch(`${base}/data/entity.html?project=s9&entity=list`)).text();
    assert.match(page, /The data has changes that are not in the file/);
    r = await post('/_sys/studio/records/sync?project=s9&entity=list', { use: 'data' });
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list').map(noTimes), [{ id: 'x', v: 'B' }]);
});

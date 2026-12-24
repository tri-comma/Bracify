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
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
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
const values = (rows, k = 'v') => rows.map(r => r[k]).sort();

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
    assert.deepStrictEqual(st, { file: true, conflict: true, invalid: false, fileCount: 1, dataCount: 2, removed: 1 });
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
    assert.deepStrictEqual(await a.seedState('contacts'), { file: false, conflict: false, fileCount: 0, dataCount: 1, removed: 0 });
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
    const r = await post('/_sys/data/projects.json', { id, name: id, path: dir, port: '0', status: 'stopped' });
    assert.ok(r.status === 302 || r.status === 303);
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
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'A2' }]);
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
    assert.deepStrictEqual(d, { file: true, conflict: true, invalid: false, fileCount: 1, dataCount: 3, removed: 2 });
    let page = await (await fetch(`${base}/data/entity.html?project=s3&entity=list`)).text();
    assert.match(page, /The file and the data disagree/);
    assert.match(page, /deletes 2 records/);
    assert.match(page, /name="use" value="file"/);
    assert.match(page, /name="use" value="data"/);

    // an edit while they disagree: data only, the hand-edited file is kept
    let r = await post('/_sys/studio/records/update?project=s3&entity=list&id=y', { v: 'B2' });
    assert.strictEqual(r.status, 303);
    assert.deepStrictEqual(readSeed(dir, 'list'), [{ id: 'x', v: 'HAND' }]);

    r = await post('/_sys/studio/records/sync?project=s3&entity=list', { use: 'file', 'data-t-redirect': '/data/entity.html?project=s3&entity=list' });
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
    assert.deepStrictEqual(d, { file: false, conflict: false, fileCount: 0, dataCount: 0, removed: 0 });
});

// The files that Bracify makes in the data folder are never public, wherever that folder is (docs/ja/project-structure.md
// "公開されないファイル"); what the user put next to them stays public.
import { test, after } from 'node:test';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const sqlite3 = require('sqlite3');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const { projectFiles } = require('../../server/publish/publisher.cjs');
const { isDataFile } = require('../../server/public-path.cjs');

const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-data-folder-')));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const CLI = fileURLToPath(new URL('../../../cli/index.js', import.meta.url));

const ID = 'AbCdEfGhIjKlMnOpQrSt_-';
const OWN = ['data.db', 'data.db-wal', 'data.db-shm', 'data.db-journal', 'session.key', 'protection.json', 'protection.json.tmp',
    'members/accounts.db', 'members/accounts.db-wal', 'members/new-AbCdEfGh_-1.db', 'members/new-AbCdEfGh_-1.db-journal',
    `uploads/${ID}`, `uploads/${ID}.json`, `feeds/${'0a'.repeat(16)}.json`, `feeds/${'0a'.repeat(16)}.json.12.34.tmp`];
// (data.db.html...: names that only look like those of Bracify)
const USERS = ['data.db.html', 'data.db-guide.png', 'uploads/product-catalogue-2024.json', 'index.html', 'about.html', 'photo.png', 'data.json', 'members/index.html', 'members/note.txt', 'uploads/photo.png', 'uploads/news.json', 'feeds/news.json'];

const write = (dir, rel, content) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
};
const META = JSON.stringify({ version: 1, name: 'a.png', type: 'image/png', size: 8, access: 'public', entity: 'posts', field: 'file' });
const ownText = (f) => (f === `uploads/${ID}.json` ? META : 'OWN-FILE');
const PAGE = '<!DOCTYPE html><html><head><title>t</title></head><body>PAGE</body></html>';
const run = (database, sql) => new Promise((resolve, reject) => database.exec(sql, (e) => (e ? reject(e) : resolve())));
async function database(file, sql) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = await new Promise((resolve, reject) => { const x = new sqlite3.Database(file, (e) => (e ? reject(e) : resolve(x))); });
    await run(d, sql);
    await new Promise((resolve) => d.close(resolve));
}

let count = 0;
// A project with a data folder (rel, '.' for the project itself) that has every file of Bracify and files of the user
async function project(rel) {
    const dir = path.join(tmpRoot, `p${++count}`), data = path.join(dir, rel);
    fs.mkdirSync(data, { recursive: true });
    write(dir, 'index.html', PAGE);
    const dbm = await db.openProject(dir, { storage: path.join(data, 'data.db') });
    await dbm.close();
    for (const f of OWN) if (f !== 'data.db') write(data, f, f === 'session.key' ? 'ab'.repeat(32) + '\n' : ownText(f));
    for (const f of USERS) write(data, f, f.endsWith('.html') ? PAGE : 'USER-FILE');
    return { dir, data, at: (f) => path.posix.join(rel, f) };
}
const listed = (out) => fs.readdirSync(out, { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => fs.statSync(path.join(out, f)).isFile());
const expected = (at) => [...new Set(['index.html', ...USERS.map(at)])].sort();

if (!db.hasDriver()) db.setDriver(sqlite3);

for (const rel of ['store', '.', 'a/b']) {
    test(`data folder "${rel}": publishing and the static export send only the files of the user`, async () => {
        const { dir, data, at } = await project(rel);
        assert.deepStrictEqual(projectFiles(dir).sort(), expected(at));
        for (const env of [{ BRACIFY_DATA_DIR: data }, { BRACIFY_DATA_DIR: '' }]) {
            const out = path.join(tmpRoot, `out${++count}`);
            // (the made-up side files would be read with the database)
            for (const f of ['data.db-wal', 'data.db-shm', 'data.db-journal']) fs.rmSync(path.join(data, f), { force: true });
            const cli = spawnSync(process.execPath, [CLI, dir, out], { encoding: 'utf8', env: { ...process.env, ...env } });
            assert.strictEqual(cli.status, 0, cli.stderr);
            assert.deepStrictEqual(listed(out).filter(f => f !== 'bracify.js').sort(), expected(at));
        }
    });

    test(`data folder "${rel}": the server answers like for a missing file, and serves the files of the user`, async () => {
        const dir = path.join(tmpRoot, `s${++count}`), data = path.join(dir, rel);
        const at = (f) => path.posix.join(rel, f);
        write(dir, 'index.html', PAGE);
        write(dir, 'inc.html', PAGE.replace('PAGE', `<div data-t-include="${at('session.key')}"></div><i>END</i>`));
        for (const f of USERS) write(data, f, f.endsWith('.html') ? PAGE : 'USER-FILE');
        fs.symlinkSync(data, path.join(dir, 'link'), 'junction');
        const server = new EngineServer(0, () => { }, { sqlite3, dataDir: data, watch: false });
        const base = `http://127.0.0.1:${await server.start()}`;
        await server.setCurrentProjectPath(dir);
        try {
            for (const f of OWN) if (!fs.existsSync(path.join(data, f))) write(data, f, ownText(f));
            const get = async (p) => { const r = await fetch(base + p); return [r.status, Buffer.from(await r.arrayBuffer()).toString('latin1'), r.headers.get('content-type')]; };
            const missing = await get('/none.txt');
            assert.strictEqual(missing[0], 404);
            for (const f of OWN) {
                const encoded = '%' + f.charCodeAt(0).toString(16) + f.slice(1);
                for (const p of [at(f), at(encoded), at(f.toUpperCase()), `link/${f}`, `.//${at(f)}`, `${at(f)}?x=1`]) assert.deepStrictEqual(await get('/' + p), missing, p);
                assert.strictEqual((await get(`/${at(f)}/`))[0], 404, f);
            }
            // An uploaded file has its own URL, for those who may see it
            assert.deepStrictEqual((await get(`/_sys/files/${ID}`)).slice(0, 2), [200, 'OWN-FILE']);
            assert.strictEqual((await fetch(`${base}/${at('session.key')}`, { method: 'HEAD' })).status, 404);
            assert.strictEqual((await fetch(`${base}/${at('data.db')}`, { headers: { Range: 'bytes=0-9' } })).status, 404);
            for (const f of USERS) assert.deepStrictEqual([f, (await get('/' + at(f)))[0]], [f, 200]);
            assert.match((await get('/'))[1], /PAGE/);
            const inc = (await get('/inc.html'))[1];
            assert.match(inc, /END/);
            assert.doesNotMatch(inc, /abab/);
        } finally { await server.stop(); }
    });
}

test('isDataFile: links in the data folder', async (t) => {
    const { dir, data } = await project('store');
    fs.mkdirSync(path.join(dir, 'files'));
    fs.renameSync(path.join(data, 'data.db'), path.join(dir, 'files/site.bin'));
    write(dir, 'files/site.bin-wal', 'x');
    write(dir, 'files/site.txt', 'x');
    try { fs.symlinkSync(path.join(dir, 'files/site.bin'), path.join(data, 'data.db')); } catch (e) { return t.skip('no links to files here'); }
    fs.renameSync(path.join(data, 'uploads'), path.join(dir, 'pics'));
    fs.symlinkSync(path.join(dir, 'pics'), path.join(data, 'uploads'), 'junction');
    fs.symlinkSync(data, path.join(tmpRoot, 'alias'), 'junction');
    // Those who send the project out find the data folder themselves
    const users = ['files/site.txt', 'index.html', 'pics/news.json', 'pics/photo.png', 'pics/product-catalogue-2024.json', ...USERS.filter(f => !f.startsWith('uploads/')).map(f => `store/${f}`)].sort();
    assert.deepStrictEqual(projectFiles(dir).sort(), users);
    const out = path.join(tmpRoot, 'out-links');
    fs.rmSync(path.join(dir, 'files/site.bin-wal'));
    const cli = spawnSync(process.execPath, [CLI, dir, out], { encoding: 'utf8', env: { ...process.env, BRACIFY_DATA_DIR: '' } });
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.deepStrictEqual(listed(out).filter(f => f !== 'bracify.js').sort(), users);
    write(dir, 'files/site.bin-wal', 'x');
    for (const known of [data, path.join(tmpRoot, 'alias')]) {
        for (const f of ['files/site.bin', 'files/site.bin-wal', 'store/data.db', `pics/${ID}`, `pics/${ID}.json`, 'store/session.key']) assert.strictEqual(isDataFile(path.join(dir, f), known), true, f);
        for (const f of ['files/site.txt', 'pics/photo.png', 'store/photo.png', 'store/none']) assert.strictEqual(isDataFile(path.join(dir, f), known), false, f);
    }
});

test('isDataFile: a file of the site is not one because of its name, where the data folder is not known', async () => {
    const dir = path.join(tmpRoot, 'names'), unknown = path.join(dir, '_sys');
    await database(path.join(dir, 'sample/data.db'), 'CREATE TABLE animals (name TEXT)');
    const own = ['sample/data.db', 'text/data.db', 'game/session.key', 'game/protection.json', `uploads/${ID}`, `uploads/${ID}.json`, `feeds/${'0a'.repeat(16)}.json`, 'members/new-AbCdEfGh_-1.db'];
    for (const f of own.slice(1)) write(dir, f, 'text');
    for (const f of own) assert.strictEqual(isDataFile(path.join(dir, f), unknown), false, f);
    assert.deepStrictEqual(projectFiles(dir).sort(), own.slice().sort());
    // One of them is enough to tell a data folder, also when its database is damaged
    write(dir, 'text/session.key', 'ab'.repeat(32));
    assert.strictEqual(isDataFile(path.join(dir, 'text/data.db'), unknown), true);
    // The names in any case, and a copy of the database
    fs.renameSync(path.join(dir, 'text/data.db'), path.join(dir, 'text/DATA.DB'));
    fs.copyFileSync(path.join(dir, 'sample/data.db'), path.join(dir, 'text/data.db.bak'));
    for (const f of ['text/DATA.DB', 'text/data.db.bak']) assert.strictEqual(isDataFile(path.join(dir, f), unknown), true, f);
    // The data folder is the one of the data files: they are still sent
    for (const f of ['posts.json', 'protection.json']) write(dir, `_sys/data/${f}`, '[]');
    assert.ok(projectFiles(dir).includes('_sys/data/protection.json'));
    write(dir, '_sys/data/session.key', 'ab'.repeat(32));
    assert.deepStrictEqual(projectFiles(dir).filter(f => f.startsWith('_sys/')), ['_sys/data/posts.json']);
    // The tables can still be in the side file only
    write(dir, 'wal/data.db', '');
    write(dir, 'wal/data.db-wal', 'xx CREATE TABLE data_records (');
    for (const f of ['wal/data.db', 'wal/data.db-wal']) assert.strictEqual(isDataFile(path.join(dir, f), unknown), true, f);
});

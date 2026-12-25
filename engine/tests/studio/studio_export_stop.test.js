import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #129: quitting during an export, and other requests while one runs (docs/ja/deployment.md "Studio から静的サイトとして書き出す")
const require = createRequire(import.meta.url);
const H = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const staticBuild = require('../../server/static-build.cjs');

after(() => H.removeTempDirs());

const PAGES = 40;
const makeSite = (dir, text) => {
    H.makeSite(dir, text);
    for (let i = 0; i < PAGES; i++) fs.writeFileSync(path.join(dir, `p${String(i).padStart(2, '0')}.html`), `<!DOCTYPE html><html><body><p>${text} ${i}</p></body></html>`);
    return dir;
};
const filesOf = (dir) => H.snapshot(dir).filter(([, content]) => content !== null).map(([f]) => f.split(path.sep).join('/')).sort();
const record = async (id) => (await db.find('projects', { id }))[0];
const recorded = async (id) => [...(await record(id)).exportFiles.files].sort();

async function setup() {
    const root = H.tempDir(), dataDir = path.join(root, 'data');
    const s = await H.startStudioServer({ dataDir });
    const site = makeSite(path.join(root, 'site'), 'One');
    const { id } = await s.open(site);
    return { root, dataDir, s, site, id, out: path.join(root, 'out') };
}
const exportTo = (s, id, dir) => s.post(`/_sys/studio/export?project=${id}`, { dir });
// Calls fn before the nth file of the next build (late: after the check whether Studio is closing, so during that file)
const atFile = (t, nth, fn, late = false) => {
    const { build } = staticBuild;
    t.mock.method(staticBuild, 'build', (options) => {
        let n = 0;
        return build({ ...options, beforeFile: async () => {
            const now = ++n === nth;
            if (now && !late) await fn();
            await options.beforeFile();
            if (now && late) await fn();
        } });
    });
};

// The last file is the last page: the site has index.html and the pages only
for (const [when, nth, late] of [['in the middle', 10, false], ['during the last file', PAGES + 1, true]]) test(`stopped ${when} of an export: nothing is deleted, the record has exactly the files of the folder, and the folder can be used again`, { timeout: 60000 }, async (t) => {
    const { dataDir, s, site, id, out } = await setup();
    // An earlier export, one of whose pages is gone meanwhile
    fs.writeFileSync(path.join(site, 'gone.html'), '<p>gone</p>');
    assert.strictEqual((await exportTo(s, id, out)).error, null);
    const all = filesOf(out);
    assert.strictEqual(all.length, PAGES + 3);
    fs.unlinkSync(path.join(site, 'gone.html'));
    makeSite(site, 'Two');
    let stopped, saves = 0;
    const { projects } = s.server.studioData, { update } = projects;
    t.mock.method(projects, 'update', function (pid, fields) { if (fields.exportFiles) saves++; return update.call(this, pid, fields); });
    atFile(t, nth, () => { stopped = s.server.stop(); }, late);
    await exportTo(s, id, out).catch(() => { }); // the connection may be closed before the answer
    assert.ok(stopped, 'control: that file was reached');
    await stopped;
    t.mock.restoreAll();
    assert.strictEqual(saves, 1);
    assert.deepStrictEqual(filesOf(out), all);
    const isNew = (f) => fs.readFileSync(path.join(out, f), 'utf8').includes('Two');
    const pages = all.filter(f => /^p\d/.test(f));
    assert.ok(pages.some(isNew) && !pages.every(isNew), 'control: stopped before the end');

    const again = await H.startStudioServer({ dataDir });
    try {
        assert.deepStrictEqual(await recorded(id), all);
        assert.strictEqual((await exportTo(again, id, out)).error, null);
        assert.deepStrictEqual(filesOf(out), all.filter(f => f !== 'gone.html'));
        assert.ok(pages.every(isNew));
    } finally { await again.server.stop(); }
});

test('a first export that is stopped: its folder is accepted again', { timeout: 60000 }, async (t) => {
    const { dataDir, s, id, out } = await setup();
    let stopped;
    atFile(t, 10, () => { stopped = s.server.stop(); });
    await exportTo(s, id, out).catch(() => { });
    await stopped;
    t.mock.restoreAll();
    const files = filesOf(out);
    assert.ok(files.length > 0 && files.length < PAGES);
    const again = await H.startStudioServer({ dataDir });
    try {
        assert.deepStrictEqual(await recorded(id), files);
        assert.strictEqual((await exportTo(again, id, out)).error, null);
        assert.strictEqual(filesOf(out).length, PAGES + 2);
    } finally { await again.server.stop(); }
});

test('a page that does not end is not waited for, and nothing is written or recorded afterwards', { timeout: 60000 }, async (t) => {
    const { dataDir, s, id, out } = await setup();
    let release, stuck;
    const waiting = new Promise(r => { stuck = r; });
    atFile(t, 10, () => new Promise(r => { release = r; stuck(); }), true);
    const request = exportTo(s, id, out).catch(() => { });
    await waiting;
    const began = Date.now();
    await s.server.stop();
    assert.ok(Date.now() - began < 9000, `${Date.now() - began} ms`);
    const files = filesOf(out);
    const again = await H.startStudioServer({ dataDir });
    try {
        const before = (await record(id)).exportFiles;
        assert.deepStrictEqual(await recorded(id), files);
        release();
        await request;
        await new Promise(r => setTimeout(r, 300));
        assert.deepStrictEqual(filesOf(out), files);
        assert.deepStrictEqual((await record(id)).exportFiles, before);
    } finally { await again.server.stop(); }
});

test('while an export runs other requests are answered; the same folder, and an export after the stop, are refused', { timeout: 60000 }, async (t) => {
    const { root, s, id, out } = await setup();
    const { exporter, projects } = s.server.studioData;
    const other = (await s.open(H.makeSite(path.join(root, 'other')))).id;
    const BUSY = 'Another export to this folder is running. Wait until it ends.';
    try {
        // Nothing held up: answered between two files
        const running = exportTo(s, id, path.join(root, 'free'));
        while (!exporter.active.has(id)) await new Promise(r => setImmediate(r));
        await s.page('/common.css');
        assert.ok(exporter.active.has(id), 'answered during the export');
        assert.strictEqual((await running).error, null);

        const seen = {};
        atFile(t, 20, async () => {
            seen.list = await s.page('/index.html');
            seen.same = (await exportTo(s, other, out + path.sep)).error;
            if (process.platform !== 'win32') { fs.symlinkSync(out, path.join(root, 'link')); seen.link = (await exportTo(s, other, path.join(root, 'link'))).error; }
            seen.again = (await exportTo(s, id, path.join(root, 'x'))).error;
            await projects.update(id, { exportDir: path.join(root, 'chosen') }); // "Choose..."
        });
        assert.strictEqual((await exportTo(s, id, out)).error, null);
        t.mock.restoreAll();
        assert.ok(seen.list.includes('Projects'));
        assert.strictEqual(seen.same, BUSY);
        if (process.platform !== 'win32') assert.strictEqual(seen.link, BUSY);
        assert.strictEqual(seen.again, 'An export of this project is already running.');
        assert.strictEqual((await record(id)).exportDir, path.join(root, 'chosen'), 'the folder chosen meanwhile stays');
        assert.notStrictEqual((await exportTo(s, other, out)).error, BUSY, 'over when it ended');

        await exporter.stop();
        const z = path.join(root, 'z');
        assert.match((await exportTo(s, other, z)).error, /Studio was closed/);
        assert.ok(!fs.existsSync(z));
        exporter.open();
        assert.strictEqual((await exportTo(s, other, z)).error, null);
    } finally { await s.server.stop(); }
});

test('"Forget server" on a project that was removed, or is unknown, changes nothing', async () => {
    const { s, id } = await setup();
    const { projects } = s.server.studioData;
    try {
        await projects.update(id, { publish_host: 'srv.example.org', publish_fingerprint: 'fp' });
        const forget = (pid) => s.post(`/_sys/studio/publish/forget?project=${pid}`, { 'data-t-redirect': '/index.html' });
        await s.op('remove', {}, id);
        const before = await record(id);
        assert.strictEqual((await forget(id)).error, `Project not found: ${id}`);
        assert.strictEqual((await forget('none')).error, 'Project not found: none');
        assert.deepStrictEqual(await record(id), before);
        await projects.update(id, { removed: undefined });
        assert.strictEqual((await forget(id)).error, null);
        assert.strictEqual((await record(id)).publish_fingerprint, '');
    } finally { await s.server.stop(); }
});

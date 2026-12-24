// Static export from Studio (#147): the shared build (engine/server/static-build.cjs), pages only the administrator can
// see are never written out (CLI included), the export routes and their folder rules, the data source and export.html.
// Spec: docs/ja/deployment.md ("Studio から静的サイトとして書き出す", "CLI ビルド"), docs/ja/studio.md ("Export").
import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const staticBuild = require('../../server/static-build.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const cliPath = path.resolve(__dirname, '../../../cli/index.js');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
};
const write = (root, rel, content) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
};

const tmpRoots = [];
const mkTmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };

// A project with each kind of page the export screen warns about
const makeProject = (root) => {
    write(root, 'index.html', `<!DOCTYPE html><html><head><title>Home</title>
<link data-t-source="items" href="_sys/data/items.json?_sort=order">
</head><body><ul><li data-t-list="items">{items.name}</li></ul></body></html>`);
    write(root, 'contact.html', `<!DOCTYPE html><html><head><title>Contact</title></head><body>
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public"><input name="email"><button>Send</button></form>
<form method="GET" action="search.html"><input name="q"></form></body></html>`);
    write(root, 'detail.html', `<!DOCTYPE html><html><head><title>Detail</title>
<link data-t-source="item" href="_sys/data/items.json?id={?id}&_limit=1"></head><body><h1>{item.name}</h1></body></html>`);
    write(root, 'admin/inbox.html', `<!DOCTYPE html><html><head><meta name="bracify-access" content="admin"><title>Inbox</title>
<link data-t-source="contacts" href="_sys/data/contacts.json"></head><body><p data-t-list="contacts">{contacts.email}</p></body></html>`);
    // Protected through its layout (the meta is in a part)
    write(root, '_parts/admin-layout.html', `<!DOCTYPE html><html><head><meta content="ADMIN" name="Bracify-Access"><title>A</title></head><body><main data-t-content="main"></main></body></html>`);
    write(root, 'admin/dashboard.html', `<body data-t-include="_parts/admin-layout.html"><div data-t-content="main">secret dashboard</div></body>`);
    write(root, 'style.css', 'body{}');
    write(root, '_sys/data/items.json', JSON.stringify([{ id: 'a', order: 2, name: 'second' }, { id: 'b', order: 1, name: 'first' }]));
    write(root, '_sys/data/contacts.json', JSON.stringify([{ id: 'c1', email: 'SECRET-VISITOR@example.org' }]));
    return root;
};

after(async () => { for (const d of tmpRoots) await rmDir(d); });

// ---------------------------------------------------------------------------------------------
// static-build.cjs
// ---------------------------------------------------------------------------------------------
test('#147 warnings(): form, query and admin pages, in page order; other pages are not listed', async () => {
    const root = makeProject(mkTmp('bracify-exw-'));
    const w = await staticBuild.warnings(root);
    assert.deepStrictEqual(w, [
        { page: 'admin/dashboard.html', kind: 'admin' },
        { page: 'admin/inbox.html', kind: 'admin' },
        { page: 'contact.html', kind: 'form' },
        { page: 'detail.html', kind: 'query' }
    ]);
});

test('#147 build(): admin-only pages are never written out (meta in the page or in a layout); the rest is like SSR', async () => {
    const root = makeProject(mkTmp('bracify-exb-'));
    const out = mkTmp('bracify-exb-out-');
    const result = await staticBuild.build({ inputDir: root, outputDir: out });
    assert.deepStrictEqual(result.skipped.sort(), ['admin/dashboard.html', 'admin/inbox.html']);
    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(result.files.slice().sort(), ['bracify.js', 'contact.html', 'detail.html', 'index.html', 'style.css']);
    assert.ok(!fs.existsSync(path.join(out, 'admin')), 'no admin folder');
    for (const f of result.files) assert.ok(fs.existsSync(path.join(out, f)), f);
    const all = result.files.map(f => fs.readFileSync(path.join(out, f), 'utf8')).join('\n');
    assert.ok(!all.includes('SECRET-VISITOR'), 'received data never reaches the output');
    assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /first[\s\S]*second/);
    assert.ok(!fs.existsSync(path.join(root, '_sys', 'data.db')), 'the build creates no data.db');
});

test('#147 the CLI skips admin-only pages too, with a warning, and still exits 0', () => {
    const root = makeProject(mkTmp('bracify-excli-'));
    const out = mkTmp('bracify-excli-out-');
    const r = spawnSync(process.execPath, [cliPath, root, out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /Skipped \(only the administrator can see it\): admin\/inbox\.html/);
    assert.ok(!fs.existsSync(path.join(out, 'admin', 'inbox.html')));
    assert.ok(!fs.existsSync(path.join(out, 'admin', 'dashboard.html')));
    assert.ok(fs.existsSync(path.join(out, 'index.html')));
    assert.ok(fs.existsSync(path.join(out, 'bracify.js')));
});

test('#147 the CLI keeps other files of the output folder', () => {
    const root = makeProject(mkTmp('bracify-exkeep-'));
    const out = mkTmp('bracify-exkeep-out-');
    write(out, 'CNAME', 'example.org');
    const r = spawnSync(process.execPath, [cliPath, root, out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(fs.readFileSync(path.join(out, 'CNAME'), 'utf8'), 'example.org');
});

// ---------------------------------------------------------------------------------------------
// Studio routes
// ---------------------------------------------------------------------------------------------
let tmpRoot, studioDir, server, base, ready = null;
const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString()
});
const loc = (r) => r.headers.get('location') || '';
const setup = () => ready || (ready = (async () => {
    tmpRoot = mkTmp('bracify-exstudio-');
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
})());
after(async () => { if (ready) { try { await server.stop(); } catch { /* ignore */ } } });

const addProject = async (id) => {
    const dir = makeProject(path.join(tmpRoot, 'proj-' + id));
    const r = await post('/_sys/data/projects.json', { id, name: 'Proj ' + id, path: dir, port: '0', status: 'stopped' });
    assert.ok(r.status === 302 || r.status === 303, 'project registered: ' + r.status);
    return dir;
};
const record = async (id) => (await db.find('projects', { id }))[0];
const errorOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');

test('#147 export into an empty (new) folder: 303 with ?exported=<n>, files written, the record keeps the folder and the files', async () => {
    await setup();
    await addProject('e1');
    const out = path.join(tmpRoot, 'out-e1', 'nested');
    const r = await post('/_sys/studio/export?project=e1', { dir: out });
    assert.strictEqual(r.status, 303);
    assert.strictEqual(loc(r), '/export.html?project=e1&exported=5');
    assert.ok(fs.existsSync(path.join(out, 'index.html')));
    assert.ok(fs.existsSync(path.join(out, 'bracify.js')));
    assert.ok(!fs.existsSync(path.join(out, 'admin')));
    const rec = await record('e1');
    assert.strictEqual(rec.exportDir, path.resolve(out));
    assert.strictEqual(rec.exportFiles.dir, path.resolve(out));
    assert.deepStrictEqual(rec.exportFiles.files.slice().sort(), ['bracify.js', 'contact.html', 'detail.html', 'index.html', 'style.css']);
    assert.ok(!Number.isNaN(Date.parse(rec.exportFiles.at)));
});

test('#147 export uses the data edited in Studio (the project data.db)', async () => {
    await setup();
    const dir = await addProject('e2');
    // Edit through the Studio data manager
    let r = await post('/_sys/studio/records/update?project=e2&entity=items&id=b', { name: 'EDITED-IN-STUDIO', order: '1' }, { Referer: base + '/' });
    assert.strictEqual(r.status, 303);
    assert.ok(fs.existsSync(path.join(dir, '_sys', 'data.db')));
    const out = path.join(tmpRoot, 'out-e2');
    r = await post('/_sys/studio/export?project=e2', { dir: out });
    assert.strictEqual(r.status, 303, loc(r));
    assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /EDITED-IN-STUDIO/);
});

test('#147 the first export into a non-empty folder is refused and writes nothing', async () => {
    await setup();
    await addProject('e3');
    const out = path.join(tmpRoot, 'out-e3');
    write(out, 'mine.txt', 'keep');
    const r = await post('/_sys/studio/export?project=e3', { dir: out });
    assert.strictEqual(r.status, 303);
    assert.ok(loc(r).startsWith('/export.html?project=e3&error='));
    assert.match(errorOf(r), /not empty/);
    assert.deepStrictEqual(fs.readdirSync(out), ['mine.txt']);
});

test('#147 the project folder, a folder inside it, a folder containing it, a relative path, a file and an empty value are refused', async () => {
    await setup();
    const dir = await addProject('e4');
    const file = path.join(tmpRoot, 'a-file.txt');
    fs.writeFileSync(file, 'x');
    const cases = [[dir, /outside the project/], [path.join(dir, 'dist'), /outside the project/], [tmpRoot, /outside the project/],
        ['relative/out', /full path/], [file, /not a folder/], ['', /Enter the folder/], ['   ', /Enter the folder/]];
    for (const [d, re] of cases) {
        const r = await post('/_sys/studio/export?project=e4', { dir: d });
        assert.strictEqual(r.status, 303, d);
        assert.match(errorOf(r) || '', re, d);
    }
    assert.ok(!fs.existsSync(path.join(dir, 'dist')), 'nothing created inside the project');
    assert.ok(!fs.existsSync(path.join(dir, 'index.html.bak')));
});

test('#147 exporting again to the same folder replaces files, removes what the last export wrote and this one does not, keeps the rest', async () => {
    await setup();
    const dir = await addProject('e5');
    const out = path.join(tmpRoot, 'out-e5');
    write(dir, 'old/page.html', '<html><body>old page</body></html>');
    let r = await post('/_sys/studio/export?project=e5', { dir: out });
    assert.strictEqual(r.status, 303, loc(r));
    assert.ok(fs.existsSync(path.join(out, 'old', 'page.html')));
    write(out, 'CNAME', 'example.org'); // added by the user
    write(out, 'old/notes.txt', 'mine'); // added by the user, in a folder the export made
    fs.rmSync(path.join(dir, 'old'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>NEW HOME</body></html>');
    r = await post('/_sys/studio/export?project=e5', { dir: out });
    assert.strictEqual(r.status, 303, loc(r));
    assert.ok(!errorOf(r), errorOf(r));
    assert.ok(!fs.existsSync(path.join(out, 'old', 'page.html')), 'removed page is deleted');
    assert.strictEqual(fs.readFileSync(path.join(out, 'old', 'notes.txt'), 'utf8'), 'mine');
    assert.strictEqual(fs.readFileSync(path.join(out, 'CNAME'), 'utf8'), 'example.org');
    assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /NEW HOME/);

    // A folder emptied by the removal goes too
    write(dir, 'gone/a.html', '<html><body>a</body></html>');
    await post('/_sys/studio/export?project=e5', { dir: out });
    assert.ok(fs.existsSync(path.join(out, 'gone', 'a.html')));
    fs.rmSync(path.join(dir, 'gone'), { recursive: true });
    await post('/_sys/studio/export?project=e5', { dir: out });
    assert.ok(!fs.existsSync(path.join(out, 'gone')), 'empty folder removed');
});

test('#147 a previous export to another folder does not allow a non-empty new folder, and is not pruned', async () => {
    await setup();
    await addProject('e6');
    const a = path.join(tmpRoot, 'out-e6a'), b = path.join(tmpRoot, 'out-e6b');
    let r = await post('/_sys/studio/export?project=e6', { dir: a });
    assert.ok(!errorOf(r));
    write(b, 'index.html', 'someone else');
    r = await post('/_sys/studio/export?project=e6', { dir: b });
    assert.match(errorOf(r), /not empty/);
    assert.strictEqual(fs.readFileSync(path.join(b, 'index.html'), 'utf8'), 'someone else');
    assert.ok(fs.existsSync(path.join(a, 'index.html')), 'the old folder is left alone');
});

test('#147 choose: without the desktop app it says so; with it the chosen folder is stored, a cancel changes nothing', async () => {
    await setup();
    await addProject('e7');
    let r = await post('/_sys/studio/export/choose?project=e7');
    assert.strictEqual(r.status, 303);
    assert.match(errorOf(r), /desktop app/);
    const picked = path.join(tmpRoot, 'picked');
    server.setChooseFolderHandler(async () => picked);
    try {
        r = await post('/_sys/studio/export/choose?project=e7');
        assert.strictEqual(loc(r), '/export.html?project=e7');
        assert.strictEqual((await record('e7')).exportDir, path.resolve(picked));
        server.setChooseFolderHandler(async () => null);
        r = await post('/_sys/studio/export/choose?project=e7');
        assert.strictEqual(loc(r), '/export.html?project=e7');
        assert.strictEqual((await record('e7')).exportDir, path.resolve(picked));
    } finally {
        server.setChooseFolderHandler(null);
    }
});

test('#147 unknown project and a foreign Origin are refused', async () => {
    await setup();
    let r = await post('/_sys/studio/export?project=nope', { dir: path.join(tmpRoot, 'x') });
    assert.strictEqual(r.status, 303);
    assert.match(errorOf(r), /Project not found/);
    await addProject('e8');
    r = await post('/_sys/studio/export?project=e8', { dir: path.join(tmpRoot, 'out-e8') }, { Origin: 'http://evil.example' });
    assert.strictEqual(r.status, 403);
    assert.ok(!fs.existsSync(path.join(tmpRoot, 'out-e8')));
});

test('#147 data source export.json and export.html: folder, warnings with labels, last export', async () => {
    await setup();
    await addProject('e9');
    let d = await server.studioData.fetch('_sys/studio/export.json?project=e9');
    assert.strictEqual(d.dir, '');
    assert.strictEqual(d.last, null);
    assert.strictEqual(d.hasWarnings, true);
    assert.deepStrictEqual(d.warnings.map(w => `${w.page}:${w.kind}`), ['admin/dashboard.html:admin', 'admin/inbox.html:admin', 'contact.html:form', 'detail.html:query']);
    for (const w of d.warnings) assert.ok(w.label && w.label.length > 10);
    const out = path.join(tmpRoot, 'out-e9');
    await post('/_sys/studio/export?project=e9', { dir: out });
    d = await server.studioData.fetch('_sys/studio/export.json?project=e9');
    assert.strictEqual(d.dir, path.resolve(out));
    assert.strictEqual(d.last.files, 5);
    assert.strictEqual(d.last.dir, path.resolve(out));

    const page = await (await fetch(`${base}/export.html?project=e9&exported=5`)).text();
    assert.ok(page.includes(`value="${path.resolve(out)}"`), 'folder filled in');
    assert.match(page, /Exported 5 files/);
    assert.match(page, /contact\.html/);
    assert.match(page, /admin\/inbox\.html/);
    assert.match(page, /action="\/_sys\/studio\/export\?project=e9"/);
    assert.match(page, /action="\/_sys\/studio\/export\/choose\?project=e9"/);
});

test('#147 studio/project.html links to export.html?project={project.id}', () => {
    const html = fs.readFileSync(path.join(STUDIO_SRC, 'project.html'), 'utf8');
    assert.match(html, /href="\/?export\.html\?project=\{project\.id\}"/);
});

test('#147 the routes are 404 on a server that is not Studio', async () => {
    await setup();
    const plain = new EngineServer(0, () => { }, { sqlite3 });
    await plain.start();
    await plain.setCurrentProjectPath(studioDir);
    try {
        for (const p of ['/_sys/studio/export?project=e1', '/_sys/studio/export/choose?project=e1']) {
            const r = await fetch(`http://localhost:${plain.port}${p}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'dir=/tmp/x' });
            assert.strictEqual(r.status, 404, p);
        }
    } finally {
        await plain.stop();
        await server.setCurrentProjectPath(studioDir);
    }
});

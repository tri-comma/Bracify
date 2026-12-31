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
const { registerProject } = require('../helpers/studio.cjs');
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
    await registerProject(server, { id, name: 'Proj ' + id, path: dir, port: '0', status: 'stopped' });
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
    assert.match(page, /Exported files: 5\./);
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

// ---------------------------------------------------------------------------------------------
// Review follow-up (#147): rendered admin check, content hashes, kept failed pages, partial exports, symlinks, case,
// mock-data.json, plain-language errors
// ---------------------------------------------------------------------------------------------
const StudioExport = require('../../server/studio-export.cjs');
const crypto = require('crypto');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const noSymlinks = process.platform === 'win32' ? 'symlinks need extra rights on Windows' : false;
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// A page that includes an admin-only part chosen by the data (data-t-include="{cfg.part}")
const addDynamicAdmin = (root) => {
    write(root, '_parts/secret.html', '<meta name="bracify-access" content="admin"><p data-t-list="contacts">{contacts.email}</p>');
    write(root, 'dyn.html', `<!DOCTYPE html><html><head><title>Dyn</title>
<link data-t-source="cfg" href="_sys/data/cfg.json?_limit=1">
<link data-t-source="contacts" href="_sys/data/contacts.json"></head><body><div data-t-include="{cfg.part}"></div></body></html>`);
    write(root, '_sys/data/cfg.json', JSON.stringify([{ id: 'x', part: '_parts/secret.html' }]));
};

test('#112 build(): pages for members are not written, and their data is not in the output', async () => {
    const root = makeProject(mkTmp('bracify-exmem-')), user = '<meta name="bracify-access" content="user">';
    const write = (name, html) => fs.writeFileSync(path.join(root, name), html);
    write('member.html', `<html><head>${user}</head><body>MEMBER-SECRET</body></html>`);
    write('list.html', '<html><head><meta name="bracify-access" content="user, admin"></head><body>MEMBER-SECRET</body></html>');
    write('login.html', `<html><head>${user}</head><body>LOGIN [{_sys.user.role}{_sys.user.name}]</body></html>`);
    write('_member.html', user);
    fs.writeFileSync(path.join(root, '_sys/data/kinds.json'), JSON.stringify([{ id: '1', part: '_member.html' }]));
    write('dyn-member.html', '<html><head><link data-t-source="kinds" href="_sys/data/kinds.json"></head><body><div data-t-list="kinds"><div data-t-include="{kinds.part}"></div></div>MEMBER-SECRET</body></html>');
    const out = mkTmp('bracify-exmem-out-'), lines = [];
    const result = await staticBuild.build({ inputDir: root, outputDir: out, warn: (l) => lines.push(l) });
    for (const name of ['member.html', 'list.html', 'dyn-member.html']) assert.ok(result.skipped.includes(name) && !fs.existsSync(path.join(out, name)), name);
    assert.deepStrictEqual(result.skippedRendered, ['dyn-member.html']);
    assert.match(fs.readFileSync(path.join(out, 'login.html'), 'utf8'), /LOGIN \[\]/);
    assert.ok(lines.includes('Skipped (only members and the administrator can see it): member.html'));
    assert.ok(lines.includes('Skipped (only the administrator can see it): list.html'));
});

test('#147 build(): a page that is admin-only through a dynamic include is skipped after the data is applied', async () => {
    const root = makeProject(mkTmp('bracify-exdyn-'));
    addDynamicAdmin(root);
    const out = mkTmp('bracify-exdyn-out-');
    const lines = [];
    const result = await staticBuild.build({ inputDir: root, outputDir: out, warn: (l) => lines.push(l) });
    assert.ok(result.skipped.includes('dyn.html'));
    assert.deepStrictEqual(result.skippedRendered, ['dyn.html']);
    assert.ok(!fs.existsSync(path.join(out, 'dyn.html')));
    assert.ok(!result.files.includes('dyn.html'));
    assert.ok(lines.some(l => /Skipped \(only the administrator can see it\): dyn\.html/.test(l)));
    for (const f of fs.readdirSync(out)) assert.ok(!fs.readFileSync(path.join(out, f), 'utf8').includes('SECRET-VISITOR'), f);
});

test('build(): a page with an upper-case .HTML extension is a page too: an admin one is skipped and listed', async () => {
    const root = makeProject(mkTmp('bracify-exupper-'));
    write(root, 'Secret.HTML', '<!DOCTYPE html><html><head><meta name="bracify-access" content="admin"><title>S</title></head><body>{x.y}</body></html>');
    write(root, 'Open.Html', '<!DOCTYPE html><html><head><title>O</title><link data-t-source="x" href="_sys/data/x.json?_limit=1"></head><body><p>{x.y}</p></body></html>');
    write(root, '_sys/data/x.json', JSON.stringify([{ id: 'a', y: 'RENDERED' }]));
    const out = mkTmp('bracify-exupper-out-');
    const result = await staticBuild.build({ inputDir: root, outputDir: out });
    assert.ok(result.skipped.includes('Secret.HTML'), JSON.stringify(result.skipped));
    assert.ok(!fs.existsSync(path.join(out, 'Secret.HTML')));
    assert.ok(!result.files.includes('Secret.HTML'));
    // a public page with that extension is rendered like any page, not copied as it is
    assert.match(read(out, 'Open.Html'), /<p>RENDERED<\/p>/);
    const list = await staticBuild.warnings(root);
    assert.ok(list.some(w => w.page === 'Secret.HTML' && w.kind === 'admin'), JSON.stringify(list));
});

test('#147 build(): login.html at the root is exported even with an admin layout (the server never protects it)', async () => {
    const root = makeProject(mkTmp('bracify-exlogin-'));
    write(root, 'login.html', `<body data-t-include="_parts/admin-layout.html"><div data-t-content="main"><form method="POST" action="/_sys/auth/login"></form></div></body>`);
    write(root, 'sub/login.html', `<body data-t-include="_parts/admin-layout.html"><div data-t-content="main">x</div></body>`);
    const out = mkTmp('bracify-exlogin-out-');
    const result = await staticBuild.build({ inputDir: root, outputDir: out });
    assert.ok(result.files.includes('login.html'));
    assert.ok(result.skipped.includes('sub/login.html'), 'only the root login.html');
    const w = await staticBuild.warnings(root);
    assert.ok(!w.some(x => x.page === 'login.html'));
    assert.ok(w.some(x => x.page === 'sub/login.html' && x.kind === 'admin'));
});

test('#147 build(): symlinks in the project (file, folder, loop) are not exported and are warned about; the CLI too', { skip: noSymlinks }, async () => {
    const root = makeProject(mkTmp('bracify-exlnk-'));
    const outside = mkTmp('bracify-exlnk-outside-');
    write(outside, 'private.html', '<html><body>OUTSIDE-PRIVATE</body></html>');
    write(outside, 'dir/x.txt', 'OUTSIDE-DIR');
    fs.symlinkSync(path.join(outside, 'private.html'), path.join(root, 'linked.html'));
    fs.symlinkSync(path.join(outside, 'dir'), path.join(root, 'linkdir'));
    fs.symlinkSync(root, path.join(root, 'loop'));
    const out = mkTmp('bracify-exlnk-out-');
    const lines = [];
    const result = await staticBuild.build({ inputDir: root, outputDir: out, warn: (l) => lines.push(l) });
    assert.deepStrictEqual(result.links.slice().sort(), ['linkdir', 'linked.html', 'loop']);
    for (const name of ['linked.html', 'linkdir', 'loop']) assert.ok(!fs.existsSync(path.join(out, name)), name);
    assert.ok(lines.some(l => /symbolic link.*linked\.html/.test(l)));
    assert.ok(fs.existsSync(path.join(out, 'index.html')));

    const out2 = mkTmp('bracify-exlnk-cli-');
    const r = spawnSync(process.execPath, [cliPath, root, out2], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /Skipped \(a symbolic link, which is never exported\): linked\.html/);
    assert.ok(!fs.existsSync(path.join(out2, 'linked.html')));
    assert.ok(!fs.existsSync(path.join(out2, 'linkdir')));
});

test('#147 the Studio export reports a page that is admin-only through a dynamic include, and does not write it', async () => {
    await setup();
    const dir = await addProject('f1');
    addDynamicAdmin(dir);
    const out = path.join(tmpRoot, 'out-f1');
    const r = await post('/_sys/studio/export?project=f1', { dir: out });
    assert.strictEqual(r.status, 303);
    const u = new URL(loc(r), 'http://x');
    assert.strictEqual(u.searchParams.get('exported'), '5');
    assert.match(u.searchParams.get('error'), /Only the administrator or members can see these pages.*dyn\.html/);
    assert.ok(!fs.existsSync(path.join(out, 'dyn.html')));
});

test('#147 a file of the user\'s with the name of a new page is kept, the page is not written, and the reason is shown', async () => {
    await setup();
    const dir = await addProject('f2');
    const out = path.join(tmpRoot, 'out-f2');
    let r = await post('/_sys/studio/export?project=f2', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    write(out, 'news.html', 'MINE');
    write(dir, 'news.html', '<html><body>NEW PAGE</body></html>');
    r = await post('/_sys/studio/export?project=f2', { dir: out });
    assert.match(errorOf(r), /added or changed by you.*news\.html/);
    assert.strictEqual(read(out, 'news.html'), 'MINE');
    const rec = await record('f2');
    assert.ok(!rec.exportFiles.files.includes('news.html'));
    // Removing the page later does not delete the user's file either
    fs.rmSync(path.join(dir, 'news.html'));
    r = await post('/_sys/studio/export?project=f2', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    assert.strictEqual(read(out, 'news.html'), 'MINE');
});

test('#147 an exported file the user changed is kept on re-export, and not deleted when its page goes; hashes are recorded', async () => {
    await setup();
    const dir = await addProject('f3');
    const out = path.join(tmpRoot, 'out-f3');
    let r = await post('/_sys/studio/export?project=f3', { dir: out });
    let rec = await record('f3');
    assert.strictEqual(rec.exportFiles.hashes['index.html'], sha(fs.readFileSync(path.join(out, 'index.html'))));
    assert.deepStrictEqual(Object.keys(rec.exportFiles.hashes).sort(), rec.exportFiles.files.slice().sort());
    fs.writeFileSync(path.join(out, 'index.html'), 'EDITED BY ME');
    fs.writeFileSync(path.join(out, 'style.css'), 'mine{}');
    fs.writeFileSync(path.join(dir, 'contact.html'), '<html><body>NEW CONTACT</body></html>');
    r = await post('/_sys/studio/export?project=f3', { dir: out });
    assert.match(errorOf(r), /added or changed by you.*: index\.html, style\.css\./);
    assert.strictEqual(read(out, 'index.html'), 'EDITED BY ME');
    assert.match(read(out, 'contact.html'), /NEW CONTACT/, 'unchanged files are still replaced');
    fs.rmSync(path.join(dir, 'style.css'));
    r = await post('/_sys/studio/export?project=f3', { dir: out });
    assert.strictEqual(read(out, 'style.css'), 'mine{}', 'not deleted although its page is gone');
});

test('#147 a page that fails this time keeps its last copy, stays recorded with its old hash, and is listed', async () => {
    await setup();
    const dir = await addProject('f4');
    const out = path.join(tmpRoot, 'out-f4');
    await post('/_sys/studio/export?project=f4', { dir: out });
    const before = read(out, 'index.html');
    const oldHash = (await record('f4')).exportFiles.hashes['index.html'];
    fs.mkdirSync(path.join(dir, '_parts', 'broken'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><div data-t-include="_parts/broken"></div></body></html>');
    let r = await post('/_sys/studio/export?project=f4', { dir: out });
    assert.match(errorOf(r), /could not be made.*index\.html/);
    assert.strictEqual(read(out, 'index.html'), before, 'last copy kept');
    let rec = await record('f4');
    assert.ok(rec.exportFiles.files.includes('index.html'));
    assert.strictEqual(rec.exportFiles.hashes['index.html'], oldHash);
    // Fixed: replaced as an export's own file
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>FIXED</body></html>');
    r = await post('/_sys/studio/export?project=f4', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    assert.match(read(out, 'index.html'), /FIXED/);
});

test('#147 a file that cannot be written fails alone (plain reason), what was written is recorded, and a retry works', async () => {
    await setup();
    await addProject('f5');
    const out = path.join(tmpRoot, 'out-f5');
    const realRename = fs.renameSync;
    fs.renameSync = (from, to) => {
        if (path.basename(to) === 'style.css') { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; }
        return realRename(from, to);
    };
    let r;
    try { r = await post('/_sys/studio/export?project=f5', { dir: out }); } finally { fs.renameSync = realRename; }
    const u = new URL(loc(r), 'http://x');
    assert.strictEqual(u.searchParams.get('exported'), '4');
    assert.match(u.searchParams.get('error'), /could not be exported.*style\.css \(the disk is full\)/);
    assert.ok(!fs.existsSync(path.join(out, 'style.css')));
    assert.deepStrictEqual(fs.readdirSync(out).filter(f => f.includes('bracify-tmp')), [], 'no temporary file left');
    assert.ok((await record('f5')).exportFiles.files.includes('index.html'));
    r = await post('/_sys/studio/export?project=f5', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    assert.ok(fs.existsSync(path.join(out, 'style.css')));
});

test('#147 an export that stops partway records what it wrote (plain message), and the same folder works again', async () => {
    await setup();
    await addProject('f6');
    const out = path.join(tmpRoot, 'out-f6');
    const realBuild = staticBuild.build;
    staticBuild.build = async (opts) => {
        fs.mkdirSync(opts.outputDir, { recursive: true });
        assert.strictEqual(opts.writer('index.html', 'PARTIAL'), null);
        const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e;
    };
    let r;
    try { r = await post('/_sys/studio/export?project=f6', { dir: out }); } finally { staticBuild.build = realBuild; }
    assert.match(errorOf(r), /not allowed to write there.*written so far are kept and recorded/);
    assert.doesNotMatch(errorOf(r), /Internal Server Error|EACCES/);
    const rec = await record('f6');
    assert.deepStrictEqual(rec.exportFiles.files, ['index.html']);
    assert.strictEqual(rec.exportFiles.hashes['index.html'], sha('PARTIAL'));
    r = await post('/_sys/studio/export?project=f6', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    assert.match(read(out, 'index.html'), /first[\s\S]*second/, 'the partial file is replaced');
});

test('#147 a file-system error outside the build is told in plain words, not "Internal Server Error"', async () => {
    await setup();
    await addProject('f7');
    const out = path.join(tmpRoot, 'out-f7');
    const realBuild = staticBuild.build;
    staticBuild.build = async () => { const e = new Error('EROFS: read-only file system'); e.code = 'EROFS'; throw e; };
    let r;
    try { r = await post('/_sys/studio/export?project=f7', { dir: out }); } finally { staticBuild.build = realBuild; }
    assert.match(errorOf(r), /read-only/);
    assert.doesNotMatch(errorOf(r), /Internal Server Error/);
});

test('#147 symlinks inside the export folder are never followed (writes and deletes); nothing outside changes', { skip: noSymlinks }, async () => {
    await setup();
    const dir = await addProject('f8');
    write(dir, 'sub/page.html', '<html><body>SUB</body></html>');
    const out = path.join(tmpRoot, 'out-f8');
    await post('/_sys/studio/export?project=f8', { dir: out });
    const elsewhere = path.join(tmpRoot, 'elsewhere-f8');
    // The exported folder moved away and replaced by a link to it; style.css replaced by a link to an outside file
    fs.renameSync(path.join(out, 'sub'), elsewhere);
    fs.symlinkSync(elsewhere, path.join(out, 'sub'));
    const outsideCss = path.join(tmpRoot, 'outside-f8.css');
    fs.writeFileSync(outsideCss, 'OUTSIDE');
    fs.rmSync(path.join(out, 'style.css'));
    fs.symlinkSync(outsideCss, path.join(out, 'style.css'));
    const before = fs.readFileSync(path.join(elsewhere, 'page.html'), 'utf8');
    fs.writeFileSync(path.join(dir, 'sub/page.html'), '<html><body>SUB CHANGED</body></html>');
    let r = await post('/_sys/studio/export?project=f8', { dir: out });
    assert.match(errorOf(r), /link to another place: (sub\/page\.html, style\.css|style\.css, sub\/page\.html)/);
    assert.strictEqual(fs.readFileSync(path.join(elsewhere, 'page.html'), 'utf8'), before);
    assert.strictEqual(fs.readFileSync(outsideCss, 'utf8'), 'OUTSIDE');
    assert.ok(fs.lstatSync(path.join(out, 'style.css')).isSymbolicLink());
    // The page goes: its old copy (same hash, behind the link) is not deleted through the link
    fs.rmSync(path.join(dir, 'sub'), { recursive: true });
    const rec = await record('f8');
    await db.save('projects', 'f8', { ...rec, exportFiles: { ...rec.exportFiles, files: [...rec.exportFiles.files, 'sub/page.html'], hashes: { ...rec.exportFiles.hashes, 'sub/page.html': sha(before) } } });
    r = await post('/_sys/studio/export?project=f8', { dir: out });
    assert.ok(fs.existsSync(path.join(elsewhere, 'page.html')), 'nothing deleted through the link');
    assert.ok(fs.existsSync(outsideCss));
});

test('#147 a case-only rename: the new name is written and the old one goes (case-sensitive); the same file is never deleted', async () => {
    await setup();
    const dir = await addProject('f9');
    write(dir, 'About.html', '<html><body>ABOUT</body></html>');
    const out = path.join(tmpRoot, 'out-f9');
    await post('/_sys/studio/export?project=f9', { dir: out });
    assert.ok(fs.existsSync(path.join(out, 'About.html')));
    fs.renameSync(path.join(dir, 'About.html'), path.join(dir, 'about.tmp'));
    fs.renameSync(path.join(dir, 'about.tmp'), path.join(dir, 'about.html'));
    const r = await post('/_sys/studio/export?project=f9', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    const names = fs.readdirSync(out);
    assert.ok(names.includes('about.html'));
    const caseInsensitive = fs.existsSync(path.join(out, 'ABOUT.HTML'));
    if (!caseInsensitive) assert.ok(!names.includes('About.html'), 'the old name is removed');

    // prune never deletes a recorded name that is the same file on disk as a kept one (as on macOS / Windows, where
    // About.html and about.html are one file); simulated with a hard link
    const t = mkTmp('bracify-excase-');
    fs.writeFileSync(path.join(t, 'about.html'), 'X');
    fs.linkSync(path.join(t, 'about.html'), path.join(t, 'About.html'));
    new StudioExport({ server: {}, logger: () => { } }).prune(t, new Map([['About.html', sha('X')]]), new Set(['about.html']));
    assert.ok(fs.existsSync(path.join(t, 'About.html')) && fs.existsSync(path.join(t, 'about.html')));
});

test('#147 a folder whose path differs from the project only in case counts as the project, on every platform', async () => {
    await setup();
    const dir = await addProject('f10');
    for (const d of [path.join(path.dirname(dir), path.basename(dir).toUpperCase(), 'dist'), dir.toUpperCase()]) {
        const r = await post('/_sys/studio/export?project=f10', { dir: d });
        assert.match(errorOf(r) || '', /outside the project/, d);
    }
});

test('#147 the Studio export uses the project\'s mock-data.json like the CLI, and does not write it', async () => {
    await setup();
    const dir = await addProject('f11');
    write(dir, 'mock-data.json', JSON.stringify({ items: [{ id: 'm', order: 1, name: 'FROM-MOCK-DATA' }] }));
    const out = path.join(tmpRoot, 'out-f11');
    const r = await post('/_sys/studio/export?project=f11', { dir: out });
    assert.ok(!errorOf(r), errorOf(r));
    assert.match(read(out, 'index.html'), /FROM-MOCK-DATA/);
    assert.ok(!fs.existsSync(path.join(out, 'mock-data.json')));
});

test('#147 a record from before hashes were kept: its files are neither replaced nor deleted, and the screen says so', async () => {
    await setup();
    const dir = await addProject('f12');
    const out = path.join(tmpRoot, 'out-f12');
    await post('/_sys/studio/export?project=f12', { dir: out });
    const rec = await record('f12');
    const { hashes, ...oldStyle } = rec.exportFiles;
    await db.save('projects', 'f12', { ...rec, exportFiles: oldStyle });
    const before = read(out, 'index.html');
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>NEW HOME</body></html>');
    fs.rmSync(path.join(dir, 'detail.html'));
    write(dir, 'extra.html', '<html><body>EXTRA</body></html>');
    const r = await post('/_sys/studio/export?project=f12', { dir: out });
    assert.match(errorOf(r), /older version of Studio.*index\.html/);
    assert.strictEqual(read(out, 'index.html'), before, 'not replaced');
    assert.ok(fs.existsSync(path.join(out, 'detail.html')), 'not deleted');
    assert.match(read(out, 'extra.html'), /EXTRA/, 'new files are written');
    assert.ok((await record('f12')).exportFiles.hashes['extra.html']);
});

test('#147 a pasted path in quotes is accepted', async () => {
    await setup();
    await addProject('f13');
    const out = path.join(tmpRoot, 'out-f13');
    for (const q of ['"', "'"]) {
        const r = await post('/_sys/studio/export?project=f13', { dir: ` ${q}${out}${q} ` });
        assert.ok(!errorOf(r), errorOf(r));
    }
    assert.strictEqual((await record('f13')).exportDir, path.resolve(out));
    assert.ok(fs.existsSync(path.join(out, 'index.html')));
});

test('#112 the files of the members are never exported, wherever the data folder is (build, CLI and Studio)', async () => {
    await setup();
    const dir = await addProject('m1');
    write(dir, 'store/members/note.txt', 'NOTE');
    write(dir, 'store/accounts.txt', 'TEXT');
    write(dir, 'inc.html', '<!DOCTYPE html><html><body><div data-t-include="store/members/accounts.db"></div><i>END</i></body></html>');
    for (const f of ['accounts.db', 'accounts.db-wal', 'accounts.db-shm', 'accounts.db-journal']) write(dir, `store/members/${f}`, 'MEMBERS-FILE');
    const check = (out, label) => {
        const all = fs.readdirSync(out, { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => fs.statSync(path.join(out, f)).isFile());
        assert.deepStrictEqual(all.filter(f => f.startsWith('store/')).sort(), ['store/accounts.txt', 'store/members/note.txt'], label);
        assert.match(fs.readFileSync(path.join(out, 'inc.html'), 'utf8'), /END/, label);
        for (const f of all) assert.ok(!fs.readFileSync(path.join(out, f), 'utf8').includes('MEMBERS-FILE'), `${label}: ${f}`);
    };
    const r = await post('/_sys/studio/export?project=m1', { dir: path.join(tmpRoot, 'out-m1') });
    assert.ok(loc(r).includes('exported='), loc(r));
    check(path.join(tmpRoot, 'out-m1'), 'Studio');
    const cli = spawnSync(process.execPath, [cliPath, dir, path.join(tmpRoot, 'out-m2')], { encoding: 'utf8', env: { ...process.env, BRACIFY_DATA_DIR: path.join(dir, 'store') } });
    assert.strictEqual(cli.status, 0, cli.stderr);
    check(path.join(tmpRoot, 'out-m2'), 'CLI');
    // The data folder and its folder of the members are links
    fs.renameSync(path.join(dir, 'store/members'), path.join(dir, 'other'));
    fs.symlinkSync(path.join(dir, 'other'), path.join(dir, 'store/members'), 'junction');
    fs.symlinkSync(path.join(dir, 'store'), path.join(tmpRoot, 'alias'), 'junction');
    const out = path.join(tmpRoot, 'out-m3');
    await staticBuild.build({ inputDir: dir, outputDir: out, dataDir: path.join(tmpRoot, 'alias') });
    assert.deepStrictEqual(fs.readdirSync(path.join(out, 'other')), ['note.txt']);
});

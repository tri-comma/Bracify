import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// Issue #129: the project list (docs/ja/studio.md "画面と機能")
const require = createRequire(import.meta.url);
const H = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const { t: textOf } = require('../../server/studio-i18n/index.cjs');
const folders = require('../../server/studio-folders.cjs');

let s, home, root;
const savedHome = process.env.HOME;
const posix = process.platform !== 'win32';
const record = async (id) => (await db.find('projects', { id }))[0];
const PUBLISHED = { publish_host: 'srv.example.org', publish_url: 'https://site.example', publish_at: '2026-01-01T00:00:00.000Z' };

before(async () => {
    home = H.tempDir('bracify-home-');
    process.env.HOME = home; // os.homedir()
    s = await H.startStudioServer({ dataDir: path.join(home, '.bracify', 'studio') });
});
after(async () => { process.env.HOME = savedHome; await s.server.stop(); await H.removeTempDirs(); });
beforeEach(async () => {
    for (const r of await db.find('projects', {})) await db.remove('projects', { id: r.id });
    s.dialogs.length = 0; s.shown.length = 0; s.pick = null;
    root = H.tempDir();
});

test('open: registers the folder and goes to its page; the time zone is saved', async () => {
    const dir = H.makeSite(path.join(root, 'お店 & <b>'));
    const r = await s.open(dir);
    assert.deepStrictEqual([r.status, r.page, r.error, r.notice], [303, '/project.html', null, null]);
    const rec = await record(r.id);
    assert.deepStrictEqual([rec.name, rec.path, rec.port], ['お店 & <b>', dir, '']);
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '_sys', 'settings.json'), 'utf8')).timeZone);
    assert.strictEqual(s.dialogs[0].buttonLabel, 'Open');
    const html = await s.page('/index.html');
    assert.ok(html.includes('お店 &amp; &lt;b&gt;'));
    assert.ok(!html.includes('お店 & <b>'));
});

test('open: cancelled dialog changes nothing and says nothing', async () => {
    const r = await s.open(null);
    assert.deepStrictEqual([r.page, r.error, r.notice], ['/index.html', null, null]);
    assert.deepStrictEqual(await s.list(), []);
});

test('open: the same folder is never registered twice (slash, link, at the same time)', async () => {
    const dir = H.makeSite(path.join(root, 'a'));
    const first = await s.open(dir);
    const forms = [dir + path.sep, path.join(dir, '..', 'a')];
    if (posix) { fs.symlinkSync(dir, path.join(root, 'link')); forms.push(path.join(root, 'link')); }
    for (const f of forms) {
        const r = await s.open(f);
        assert.deepStrictEqual([r.id, r.notice], [first.id, 'already'], f);
    }
    const other = H.makeSite(path.join(root, 'b'));
    await Promise.all([s.server.studioData.projects.open.call({ ...bound(), askFolder: async () => other }), s.server.studioData.projects.open.call({ ...bound(), askFolder: async () => other })]);
    assert.strictEqual((await s.list()).length, 2);
});
// The operations of the list with their methods, so that one of them can be replaced for a call
const bound = () => { const p = s.server.studioData.projects; return Object.fromEntries(['exclusive', 'checkSite', 'located', 'update', 'add'].map(k => [k, p[k].bind(p)])); };

test('open: folders that are refused', async () => {
    fs.writeFileSync(path.join(root, 'file'), '');
    const cases = [[path.join(root, 'none'), textOf('folder.notFound')], [path.join(root, 'file'), textOf('folder.notFound')], [home, textOf('folder.tooWide')], [path.dirname(home), textOf('folder.tooWide')], [path.parse(home).root, textOf('folder.tooWide')],
        [s.dataDir, textOf('folder.ofStudio')], [path.dirname(s.dataDir), textOf('folder.ofStudio')], [H.STUDIO_SRC, textOf('folder.ofStudio')], [path.join(H.STUDIO_SRC, 'data'), textOf('folder.ofStudio')]];
    if (posix) { fs.symlinkSync(home, path.join(root, 'homelink')); cases.push([path.join(root, 'homelink'), textOf('folder.tooWide')]); }
    for (const [dir, text] of cases) assert.strictEqual((await s.open(dir)).error, text, dir);
    assert.deepStrictEqual(await s.list(), []);
    assert.ok(!fs.existsSync(path.join(home, '_sys')));
});

test('open: only one folder dialog at a time, the one of the export too', async () => {
    let answer;
    s.pick = () => new Promise(r => { answer = r; });
    const waiting = s.op('open');
    while (!answer) await new Promise(r => setTimeout(r, 10));
    assert.strictEqual((await s.op('open')).error, textOf('error.dialogOpen'));
    await H.registerProject(s.server, { id: 'e', name: 'e', path: root });
    assert.strictEqual((await s.post('/_sys/studio/export/choose?project=e')).error, textOf('error.dialogOpen'));
    answer(null);
    assert.strictEqual((await waiting).error, null);
    assert.strictEqual((await s.open(null)).error, null, 'usable again');
});

test('remove: not one byte of the folder changes; opening it again brings everything back', async () => {
    const dir = H.makeSite(path.join(root, 'a'));
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'x.bin'), Buffer.from([0, 1, 2, 255]));
    const { id } = await s.open(dir);
    await s.server.studioData.projects.update(id, { name: 'My shop', port: 4321, exportDir: '/x', ...PUBLISHED });
    const before = H.snapshot(dir), rec = await record(id);
    const confirm = await s.page(`/remove.html?project=${id}`);
    assert.ok(confirm.includes('The folder and its files are not deleted.') && confirm.includes('The published site stays online'));
    assert.ok(!confirm.includes('The preview will be stopped.'));
    const r = await s.op('remove', {}, id);
    assert.deepStrictEqual([r.page, r.notice, r.error], ['/index.html', 'removed', null]);
    assert.deepStrictEqual(H.snapshot(dir), before);
    assert.deepStrictEqual(await s.list(), []);
    // A page left open does nothing any more
    for (const [name, fields] of [['remove'], ['update', { name: 'x', port: '' }], ['folder'], ['show']]) assert.match((await s.op(name, fields, id)).error, /not found/, name);
    assert.match((await s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' })).error, /not found/);
    assert.match((await s.post(`/_sys/studio/export?project=${id}`, { dir: path.join(root, 'out') })).error, /not found/);
    assert.ok(!fs.existsSync(path.join(root, 'out')));
    const back = await s.open(dir);
    assert.deepStrictEqual([back.id, back.notice], [id, 'restored']);
    assert.deepStrictEqual(await record(id), rec);
    assert.deepStrictEqual(H.snapshot(dir), before);
});

test('open: of several removed records the published one comes back, then the one removed last', async () => {
    const dir = H.makeSite(path.join(root, 'a'));
    await H.registerProject(s.server, { id: 'new', name: 'n', path: dir, removed: true, removed_at: '2026-03-01' });
    await H.registerProject(s.server, { id: 'old', name: 'o', path: dir, removed: true, removed_at: '2026-01-01' });
    await H.registerProject(s.server, { id: 'pub', name: 'p', path: dir, removed: true, removed_at: '2025-01-01', ...PUBLISHED });
    assert.strictEqual((await s.open(dir)).id, 'pub');
    await db.remove('projects', { id: 'pub' });
    assert.strictEqual((await s.open(dir)).id, 'new');
    // two in the list: the one registered first
    await H.registerProject(s.server, { id: 'dup', name: 'a', path: dir });
    await s.server.studioData.projects.update('dup', { _created_at: '2020-01-01T00:00:00.000Z' });
    assert.strictEqual((await s.open(dir)).id, 'dup');
});

test('create: folder, page, engine and time zone; registered', async () => {
    s.pick = root;
    const r = await s.op('create', { name: '  私の店  ' });
    assert.deepStrictEqual([r.page, r.notice, r.error], ['/project.html', 'created', null]);
    const dir = path.join(root, '私の店');
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['_sys', 'bracify.js', 'index.html']);
    assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'bracify.js')), fs.readFileSync(require.resolve('../../lib/engine.cjs')));
    assert.deepStrictEqual([(await record(r.id)).name, (await record(r.id)).path], ['私の店', dir]);
    assert.ok(s.dialogs[0].title.includes('私の店'));
    s.pick = home;
    assert.strictEqual((await s.op('create', { name: 'in-home' })).error, null, 'the home folder is a fine place');
});

test('create: nothing that exists is changed, not even an empty folder', async () => {
    H.makeSite(path.join(root, 'full')); fs.mkdirSync(path.join(root, 'empty')); fs.writeFileSync(path.join(root, 'file'), 'x');
    const before = H.snapshot(root);
    s.pick = root;
    for (const name of ['full', 'empty', 'file']) {
        const r = await s.op('create', { name });
        assert.deepStrictEqual([r.page, r.name, r.error], ['/new.html', name, textOf('folder.exists', { name })]);
    }
    assert.deepStrictEqual(H.snapshot(root), before);
    assert.deepStrictEqual(await s.list(), []);
});

test('create: names', async () => {
    s.pick = root;
    const bad = [['', textOf('name.empty')], ['  ', textOf('name.empty')], ...['a/b', 'a\\b', 'a:b', 'a*', 'a?', 'a"', 'a<', 'a>', 'a|', '.a', 'a.', '..', 'a\tb', 'a\nb'].map(n => [n, textOf('name.characters')]),
        ...['CON', 'nul', 'Com1', 'lpt9', 'con.txt', 'AUX.tar.gz', 'prn'].map(n => [n, textOf('name.windows')]), ['a'.repeat(81), textOf('name.long')], ['あ'.repeat(67), textOf('name.long')]];
    for (const [name, text] of bad) assert.strictEqual((await s.op('create', { name })).error, text, JSON.stringify(name));
    assert.strictEqual(s.dialogs.length, 0, 'the name is checked before the dialog');
    assert.deepStrictEqual(fs.readdirSync(root), []);
    for (const name of ['a'.repeat(80), 'あ'.repeat(66), 'console', 'com10', "it's {x} & 100%"]) assert.strictEqual((await s.op('create', { name })).error, null, name);
});

test('create: places that are refused, and a cancelled dialog', async (t) => {
    const a = H.makeSite(path.join(root, 'a')); fs.mkdirSync(path.join(a, 'sub'));
    const { id } = await s.open(a);
    const make = (dir) => { s.pick = dir; return s.op('create', { name: 'n' }); };
    assert.strictEqual((await make(a)).error, textOf('folder.inside', { name: 'a' }));
    assert.strictEqual((await make(path.join(a, 'sub'))).error, textOf('folder.inside', { name: 'a' }));
    assert.strictEqual((await make(path.join(root, 'none'))).error, textOf('folder.notFound'));
    assert.strictEqual((await make(s.dataDir)).error, textOf('folder.ofStudio'));
    const cancelled = await make(null);
    assert.deepStrictEqual([cancelled.page, cancelled.name, cancelled.error], ['/new.html', 'n', null]);
    assert.ok(!fs.existsSync(path.join(a, 'n')));
    await s.op('remove', {}, id);
    assert.strictEqual((await make(path.join(a, 'sub'))).error, null, 'inside a project that was removed from the list');
    t.mock.method(fs, 'mkdirSync', () => { throw Object.assign(new Error('EACCES: secret path'), { code: 'EACCES' }); });
    assert.strictEqual((await make(root)).error, textOf('folder.notAllowed'));
});

test('create: after a failure partway only what was made is deleted', async (t) => {
    s.pick = root;
    const projects = s.server.studioData.projects;
    const target = path.join(root, 'n');
    t.mock.method(projects, 'add', async () => { throw new Error('no database'); });
    assert.strictEqual((await s.op('create', { name: 'n' })).error, textOf('error.unexpected'));
    assert.ok(!fs.existsSync(target));
    // Something another program put there meanwhile stays
    projects.add.mock.mockImplementation(async () => { fs.writeFileSync(path.join(target, 'mine.txt'), 'mine'); throw new Error('no database'); });
    await s.op('create', { name: 'n' });
    assert.deepStrictEqual(H.snapshot(target), [['mine.txt', Buffer.from('mine').toString('base64')]]);
});

test('create: a missing project of the same place refuses it, a removed one is forgotten', async () => {
    const target = path.join(root, 'n');
    await H.registerProject(s.server, { id: 'gone', name: 'Old', path: target, ...PUBLISHED });
    s.pick = root;
    assert.strictEqual((await s.op('create', { name: 'n' })).error, textOf('folder.pointsThere', { name: 'Old' }));
    assert.ok(!fs.existsSync(target));
    await s.op('remove', {}, 'gone');
    const r = await s.op('create', { name: 'n' });
    assert.strictEqual(r.error, null);
    assert.notStrictEqual(r.id, 'gone');
    assert.strictEqual(await record('gone'), undefined);
});

test('change folder: only the path changes; the files of both folders stay', async () => {
    const a = H.makeSite(path.join(root, 'a')), b = H.makeSite(path.join(root, 'b'));
    const { id } = await s.open(a);
    await s.server.studioData.projects.update(id, { name: 'N', port: 4000, exportDir: '/x', ...PUBLISHED });
    const rec = await record(id), before = H.snapshot(root);
    s.pick = null;
    assert.deepStrictEqual([(await s.op('folder', {}, id)).error, (await record(id)).path], [null, a]);
    s.pick = a;
    assert.strictEqual((await s.op('folder', {}, id)).notice, null, 'the same folder: nothing changes');
    s.pick = b;
    assert.strictEqual((await s.op('folder', {}, id)).notice, 'folder');
    assert.deepStrictEqual(await record(id), { ...rec, path: b });
    assert.deepStrictEqual(H.snapshot(root), before);
    // moved away: chosen again
    fs.renameSync(b, path.join(root, 'c'));
    assert.strictEqual((await s.list())[0].missing, true);
    const html = await s.page(`/project.html?id=${id}`);
    assert.ok(html.includes('Folder not found') && html.includes('Change folder') && !html.includes('Start preview') && !html.includes('Publish</a>'));
    s.pick = path.join(root, 'c');
    assert.strictEqual((await s.op('folder', {}, id)).notice, 'folder');
    s.pick = home;
    assert.strictEqual((await s.op('folder', {}, id)).error, textOf('folder.tooWide'));
});

test('change folder: the folder of another project is refused; a removed one goes unless it is published', async () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(n => H.makeSite(path.join(root, n)));
    const { id } = await s.open(a);
    await H.registerProject(s.server, { id: 'b', name: 'B', path: b });
    await H.registerProject(s.server, { id: 'c', name: 'C', path: c, removed: true });
    await H.registerProject(s.server, { id: 'd', name: 'D', path: d, removed: true, ...PUBLISHED });
    s.pick = b;
    assert.strictEqual((await s.op('folder', {}, id)).error, textOf('folder.usedBy', { name: 'B' }));
    s.pick = c;
    assert.strictEqual((await s.op('folder', {}, id)).notice, 'folder');
    assert.strictEqual(await record('c'), undefined);
    s.pick = d;
    assert.strictEqual((await s.op('folder', {}, id)).notice, 'folder');
    assert.ok((await record('d')).removed);
    assert.strictEqual((await s.open(d)).id, id, 'the one in the list comes first');
});

test('change folder and remove: refused while something runs, also when it began while the dialog was open', async () => {
    const a = H.makeSite(path.join(root, 'a')), b = H.makeSite(path.join(root, 'b'));
    const { id } = await s.open(a);
    const { publish, exporter } = s.server.studioData, { starting } = s.server.processManager;
    const states = [
        [() => publish.jobs.set(id, { status: 'running' }), () => publish.jobs.delete(id), textOf('work.publishingFolder'), textOf('work.publishingRemove')],
        [() => exporter.running.add(id), () => exporter.running.delete(id), textOf('work.exportingFolder'), textOf('work.exportingRemove')],
        [() => starting.set(id, Promise.resolve()), () => starting.delete(id), textOf('work.previewFolder'), null]
    ];
    for (const [on, off, folderText, removeText] of states) {
        on();
        s.pick = b; s.dialogs.length = 0;
        assert.strictEqual((await s.op('folder', {}, id)).error, folderText);
        assert.strictEqual(s.dialogs.length, 0);
        if (removeText) assert.strictEqual((await s.op('remove', {}, id)).error, removeText);
        off();
        s.pick = () => { on(); return b; };
        assert.strictEqual((await s.op('folder', {}, id)).error, folderText);
        off();
        // It began while the change was being saved: the record is put back
        const projects = s.server.studioData.projects;
        let asked = 0;
        const check = () => { if (++asked === 2) throw new Error('busy'); };
        await assert.rejects(projects.updateUnless(await record(id), { path: b, removed: true }, check), /busy/);
        assert.deepStrictEqual([(await record(id)).path, (await record(id)).removed], [a, undefined]);
    }
});

test('name and port', async () => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    assert.strictEqual((await s.op('update', { name: ' x/y ', port: ' 4000 ' }, id)).notice, 'saved');
    assert.deepStrictEqual([(await record(id)).name, (await record(id)).port], ['x/y', 4000]);
    for (const port of ['0', '65536', '-1', '1.5', '1e3', 'x']) assert.strictEqual((await s.op('update', { name: 'z', port }, id)).error, textOf('name.port'), port);
    assert.strictEqual((await s.op('update', { name: ' ', port: '' }, id)).error, textOf('name.empty'));
    assert.strictEqual((await s.op('update', { name: 'a'.repeat(101), port: '' }, id)).error, textOf('name.long'));
    assert.strictEqual((await record(id)).name, 'x/y');
    await s.op('update', { name: 'x', port: '' }, id);
    assert.strictEqual((await record(id)).port, '');
});

test('show files: index.html, or the folder without one', async () => {
    const a = H.makeSite(path.join(root, 'a'));
    const { id } = await s.open(a);
    await s.op('show', {}, id);
    fs.unlinkSync(path.join(a, 'index.html'));
    await s.op('show', {}, id);
    assert.deepStrictEqual(s.shown, [path.join(a, 'index.html'), a]);
    fs.renameSync(a, path.join(root, 'b'));
    assert.strictEqual((await s.op('show', {}, id)).error, textOf('folder.notFound'));
});

test('a name saved while a preview starts is kept; the page shows the preview; removing stops it', { timeout: 60000 }, async () => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    const start = s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' });
    while (!s.server.processManager.starting.has(id)) await new Promise(r => setTimeout(r, 5));
    await s.op('update', { name: 'Renamed', port: '' }, id);
    assert.strictEqual((await start).error, null);
    const rec = await record(id);
    assert.deepStrictEqual([rec.name, rec.status], ['Renamed', 'running']);
    assert.ok(Number(rec.port) >= 3000);
    const { pid } = s.server.processManager.get(id);
    const html = await s.page(`/project.html?id=${id}`);
    assert.ok(html.includes(`http://127.0.0.1:${rec.port}/`) && html.includes('Stop the preview to change the folder.') && !html.includes('Change folder</button>'));
    assert.strictEqual((await s.op('remove', {}, id)).notice, 'removed');
    assert.throws(() => process.kill(pid, 0), 'the preview ended');
    // removed while it starts
    await s.open(path.join(root, 'a'));
    const again = s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' });
    while (!s.server.processManager.starting.has(id)) await new Promise(r => setTimeout(r, 5));
    assert.strictEqual((await s.op('remove', {}, id)).notice, 'removed');
    await again;
    assert.strictEqual(s.server.processManager.list().length, 0);
});

test('a preview that cannot start says so without internals', async (t) => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    t.mock.method(s.server.processManager, 'doStart', async () => { throw new Error('/secret/path'); });
    assert.strictEqual((await s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' })).error, textOf('error.preview'));
});

test('a publish that ends after the removal is still recorded', async () => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    await s.op('remove', {}, id);
    await s.server.studioData.publish.saveTarget(id, PUBLISHED);
    const rec = await record(id);
    assert.deepStrictEqual([rec.publish_url, rec.removed], [PUBLISHED.publish_url, true]);
});

test('a disk that does not answer: the list still opens, and no second stat waits on it', async (t) => {
    const good = H.makeSite(path.join(root, 'good')), bad = path.join(root, 'bad');
    await s.open(good);
    await H.registerProject(s.server, { id: 'bad', name: 'Bad', path: bad });
    const real = fs.promises.stat;
    let calls = 0, answer;
    t.mock.method(fs.promises, 'stat', (p, ...rest) => p === bad ? (calls++, new Promise((r) => { answer = r; })) : real.call(fs.promises, p, ...rest));
    const began = Date.now();
    const shown = Object.fromEntries((await s.list()).map(p => [p.name, p.missing]));
    assert.deepStrictEqual(shown, { good: false, Bad: true });
    assert.ok(Date.now() - began < 3000);
    await s.list();
    assert.strictEqual(calls, 1);
    answer({ isDirectory: () => true, dev: 1n, ino: 1n });
    await new Promise(r => setTimeout(r, 20));
    await Promise.all([folders.statFolder(bad), new Promise(r => setTimeout(() => { answer({ isDirectory: () => true, dev: 1n, ino: 1n }); r(); }, 20))]);
    assert.strictEqual(calls, 2, 'asked again once it answered');
});

test('without the desktop app the folder is typed; with it a sent path is ignored', async () => {
    const dir = H.makeSite(path.join(root, 'a'));
    s.pick = null;
    await s.op('open', { path: dir });
    await s.op('create', { name: 'n', parent: root });
    assert.deepStrictEqual(await s.list(), []);
    const handlers = [s.server.chooseFolderHandler, s.server.showFolderHandler];
    s.server.chooseFolderHandler = s.server.showFolderHandler = undefined;
    try {
        assert.ok((await s.page('/index.html')).includes('name="path"'));
        assert.strictEqual((await s.op('open', { path: 'relative' })).error, textOf('folder.fullPath'));
        const r = await s.op('open', { path: `"${dir}"` });
        assert.strictEqual(r.error, null);
        assert.strictEqual((await s.op('create', { name: 'n', parent: root })).notice, 'created');
        assert.strictEqual((await s.op('show', {}, r.id)).error, textOf('error.desktopOnly'));
        assert.ok(!(await s.page(`/project.html?id=${r.id}`)).includes('Show files'));
    } finally { [s.server.chooseFolderHandler, s.server.showFolderHandler] = handlers; }
    assert.ok(!(await s.page('/index.html')).includes('name="path"'));
});

test('the screens get no server key and no export record; unknown ids say so', async () => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    await s.server.studioData.projects.update(id, { ...PUBLISHED, publish_fingerprint: 'SHA256:FP', exportFiles: { dir: '/x', files: ['SECRETFILE'] } });
    for (const p of ['/index.html', `/project.html?id=${id}`, `/remove.html?project=${id}`, `/settings.html?project=${id}`]) {
        const html = await s.page(p);
        assert.ok(html.includes('a'));
        assert.ok(!html.includes('SHA256:FP') && !html.includes('SECRETFILE'), p);
    }
    for (const p of ['/project.html', '/project.html?id=nope', '/remove.html?project=nope']) assert.ok((await s.page(p)).includes('This project is not in the list.'), p);
});

// [name, folders that do not answer, the good folder, found at the first look]
const DISKS = [
    ['one other disk', (i) => `/mnt/bracify-nas/gone${i}`, 6, '', true],
    ['many other disks', (i) => `/mnt/bracify-nas${i}/site`, 6, '', true],
    ['one other disk, the good one on a third', (i) => `/mnt/bracify-nas/gone${i}`, 6, '/mnt/bracify-usb/good', true],
    ['two other disks, the good one on a third', (i) => `/mnt/bracify-nas${i}/site`, 2, '/mnt/bracify-usb/good', false],
    ['the disk of the home folder', (i) => path.join(root, 'gone' + i), 5, '', false]
];
for (const [disk, gone, count, elsewhere, atOnce] of DISKS) test(`folders that do not answer on ${disk}: the screens and the data go on, other folders are found`, { timeout: 60000, skip: !posix }, async (t) => {
    const local = H.makeSite(path.join(root, 'good')), good = elsewhere || local;
    // Opening a pipe that nobody writes to holds a thread, as a network drive that is gone does
    const pipes = new Map(Array.from({ length: count }, (_, i) => [gone(i), path.join(root, 'pipe' + i)]));
    let nth = 0;
    for (const [folder, pipe] of pipes) { execFileSync('mkfifo', [pipe]); await H.registerProject(s.server, { id: 'gone' + nth, name: 'gone' + nth++, path: folder }); }
    await H.registerProject(s.server, { id: 'good', name: 'good', path: good }); // the last one in the list
    const real = fs.promises.stat;
    t.mock.method(fs.promises, 'stat', async (p, ...rest) => { if (pipes.has(p)) { await (await fs.promises.open(pipes.get(p), 'r')).close(); throw new Error('gone'); } return real.call(fs.promises, p === good ? local : p, ...rest); });
    const look = async () => {
        const began = Date.now();
        const html = await Promise.race([s.page('/index.html'), new Promise(r => setTimeout(r, 5000, ''))]);
        assert.ok(html, 'the screen answers');
        assert.ok(Date.now() - began < 3000);
        assert.strictEqual((await db.find('projects', {})).length, pipes.size + 1);
        const shown = Object.fromEntries((await s.list()).map(p => [p.name, p.missing]));
        for (let i = 0; i < count; i++) assert.ok(shown['gone' + i]);
        return !shown.good;
    };
    // The system gives up on the folders asked so far
    const giveUp = async () => {
        for (let i = 0; i < 10; i++) {
            for (const p of pipes.values()) try { fs.closeSync(fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); } catch (e) { /* nobody waits */ }
            await new Promise(r => setTimeout(r, 30));
        }
    };
    try {
        if (atOnce) assert.ok(await look());
        else for (let i = 0; i < 4; i++) { await look(); await giveUp(); }
        for (let i = 0; i < 2; i++) assert.ok(await look(), 'also while they hold their places');
    } finally { await giveUp(); }
});

test('a list that cannot be read is not shown as an empty one, nor a project as removed', async (t) => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    const { find } = db;
    const pages = ['/index.html', `/project.html?id=${id}`, `/remove.html?project=${id}`];
    t.mock.method(db, 'find', (entity, ...rest) => entity === 'projects' ? Promise.reject(new Error('SQLITE_IOERR /secret')) : find(entity, ...rest));
    for (const p of pages) {
        const html = await s.page(p);
        assert.ok(html.includes('The project list could not be read. See the log'), p);
        assert.ok(!html.includes('No projects yet') && !html.includes('not in the list') && !html.includes('/secret'), p);
    }
    t.mock.restoreAll();
    for (const p of pages) assert.ok(!(await s.page(p)).includes('could not be read'), p);
    await s.op('remove', {}, id);
    const [list, project] = [await s.page('/index.html'), await s.page(`/project.html?id=${id}`)];
    assert.ok(list.includes('No projects yet') && !list.includes('could not be read'));
    assert.ok(project.includes('not in the list') && !project.includes('could not be read'));
});

test('publish and export use the folder of the record they start with', async (t) => {
    const a = H.makeSite(path.join(root, 'a'), 'AAA'), b = H.makeSite(path.join(root, 'b'), 'BBB'), out = path.join(root, 'out');
    const { id } = await s.open(a);
    const { studioData } = s.server, { projects, publish } = studioData;
    // The folder is changed while the old one is being checked
    const resolve = studioData.resolveProjectPath;
    let to = b;
    t.mock.method(studioData, 'resolveProjectPath', async function (pid) { const r = await resolve.call(this, pid); if (to) { const next = to; to = null; await projects.update(pid, { path: next }); } return r; });
    assert.strictEqual((await s.post(`/_sys/studio/export?project=${id}`, { dir: out })).error, null);
    assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /BBB/);
    to = a;
    let sent;
    t.mock.method(publish, 'start', (_id, projectPath) => { sent = projectPath; return { id: 'j' }; });
    await s.post(`/_sys/studio/publish?project=${id}`, { host: 'srv.example.org', user: 'root', password: 'x' });
    assert.strictEqual(sent, a);
});

test('a port saved while the preview starts is kept', async (t) => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    let during = async () => { };
    t.mock.method(s.server.processManager, 'start', async () => { await during(); return { pid: 1, port: 3456 }; });
    const start = () => s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' });
    during = () => s.op('update', { name: 'a', port: '4567' }, id);
    assert.strictEqual((await start()).error, null);
    assert.deepStrictEqual([(await record(id)).port, (await record(id)).status], [4567, 'running']);
    during = async () => { };
    await start();
    assert.strictEqual((await record(id)).port, 3456, 'otherwise the port in use is saved');
});

test('remove: the reason instead of the button while a publish or an export runs', async () => {
    const { id } = await s.open(H.makeSite(path.join(root, 'a')));
    const { publish, exporter } = s.server.studioData, page = () => s.page(`/remove.html?project=${id}`);
    const button = `/_sys/studio/projects/remove?project=${id}`;
    publish.jobs.set(id, { status: 'running' });
    let html = await page();
    publish.jobs.delete(id);
    assert.ok(html.includes('Publishing is in progress. You can remove the project when it ends.') && !html.includes(button) && html.includes('Cancel'));
    exporter.running.add(id);
    html = await page();
    exporter.running.delete(id);
    assert.ok(html.includes('An export is in progress. You can remove the project when it ends.') && !html.includes(button));
    html = await page();
    assert.ok(html.includes(button) && !html.includes('is in progress'));
});

test('the disk of a folder', () => {
    const { volumeOf } = folders;
    for (const [folder, volume] of [['/mnt/a/x', '/mnt/a'], ['/Volumes/My Disk/x/y', '/Volumes/My Disk'], ['/media/me/usb/x', '/media/me/usb'], ['/run/media/me/usb/x', '/run/media/me/usb'], ['/home/me/x', '/'], ['/mnt', '/']]) {
        if (posix) assert.strictEqual(volumeOf(folder), volume, folder);
    }
    if (!posix) assert.deepStrictEqual(['D:\\a\\b', 'd:\\c', '\\\\nas\\share\\x'].map(volumeOf), ['d:\\', 'd:\\', '\\\\nas\\share\\']);
});

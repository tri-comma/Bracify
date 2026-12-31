import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #129: the desktop app (gui/). In #147 main.js called a method that gui/server.js did not have, and Studio could not
// start. The first tests need no screen and always run; the last ones start the real Electron.
const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUI = path.resolve(HERE, '../../../gui');
const H = require('../helpers/studio.cjs');
const SystemServer = require(path.join(GUI, 'server.js'));
const { startStudio, startProblem, startDetail } = require(path.join(GUI, 'start-studio.js'));
const { whereToOpen, isWebUrl, loadFailed } = require(path.join(GUI, 'navigation.js'));
const { openLog } = require(path.join(GUI, 'log.js'));
const { t: textOf } = require('../../server/studio-i18n/index.cjs');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; } throw new Error('timed out waiting for ' + fn); };
const cleanups = [];
after(async () => { for (const c of cleanups) await c(); await H.removeTempDirs(); });

test('every method the app calls on SystemServer exists', () => {
    const CALL = /\b(systemServer|server|SystemServer)\s*\??\.\s*(\w+)\s*(?:\?\.\s*)?\(/g;
    assert.deepStrictEqual([...'systemServer.a(); systemServer?.b(); server ?. c?.(); x.server.d'.matchAll(CALL)].map(m => m[2]), ['a', 'b', 'c'], 'control: every way of calling');
    const found = new Set();
    for (const file of ['main.js', 'start-studio.js']) {
        const source = fs.readFileSync(path.join(GUI, file), 'utf8');
        for (const m of source.matchAll(CALL)) {
            const owner = m[1] === 'SystemServer' ? SystemServer : SystemServer.prototype;
            assert.strictEqual(typeof owner[m[2]], 'function', `${file} calls ${m[0]}...), which gui/server.js does not have`);
            found.add(m[2]);
        }
    }
    for (const name of ['setChooseFolderHandler', 'setShowFolderHandler', 'openStudio', 'importEarlierLists', 'skipSources', 'start', 'stop', 'busy', 'killPreviews', 'setAsideDatabase']) assert.ok(found.has(name), `control: ${name} was looked at`);
});

const launch = (over = {}) => startStudio({
    SystemServer, studioDir: H.STUDIO_SRC, templatesDir: H.TEMPLATES_SRC, dataDir: path.join(H.tempDir(), 'home', '.bracify', 'studio'), historyFile: null, logger: () => { },
    chooseFolder: async () => null, showFolder: () => { }, askAboutEarlierList: async () => { throw new Error('asked'); }, ...over
});

test('the real server started as the app does: the project list, the data folder, nothing in the app\'s folder', async () => {
    const before = H.snapshot(H.STUDIO_SRC);
    const dataDir = path.join(H.tempDir(), '.bracify', 'studio');
    const { systemServer, url } = await launch({ dataDir });
    try {
        assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
        const r = await fetch(url);
        assert.strictEqual(r.status, 200);
        const html = await r.text();
        for (const t of ['No projects yet', 'New project', 'Open project']) assert.ok(html.includes(t), t);
        assert.ok(!html.includes('name="path"'), 'the folder dialog of the app is used');
        assert.ok((await (await fetch(new URL('/new.html', url))).text()).includes('value="company"'), 'the templates are found');
        assert.deepStrictEqual(systemServer.busy(), { publishing: false, exporting: false });
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(dataDir).mode & 0o777, 0o700);
        assert.ok(fs.existsSync(path.join(dataDir, 'data.db')));
    } finally { await systemServer.stop(); }
    assert.deepStrictEqual(H.snapshot(H.STUDIO_SRC), before);
});

test('an earlier list that cannot be read: try again, start without it, quit', async () => {
    const root = H.tempDir(), dataDir = path.join(root, 'data');
    const studioDir = path.join(root, 'studio');
    fs.cpSync(H.STUDIO_SRC, studioDir, { recursive: true });
    fs.mkdirSync(path.join(studioDir, '_sys'), { recursive: true });
    const file = path.join(studioDir, '_sys', 'data.db');
    fs.writeFileSync(file, 'x'.repeat(5000));
    const asked = [];
    const answers = ['quit', 'retry', 'skip'];
    const options = { studioDir, dataDir, askAboutEarlierList: async (files) => { asked.push(files); return answers.shift(); } };
    assert.strictEqual(await launch(options), null);
    const started = await launch(options);
    await started.systemServer.stop();
    assert.deepStrictEqual(asked, [[file], [file], [file]]);
    const again = await launch(options); // not asked any more
    await again.systemServer.stop();
    assert.strictEqual(asked.length, 3);
});

test('a start that fails is closed again, so that the next one works', async () => {
    const dataDir = path.join(H.tempDir(), 'data');
    class Failing extends SystemServer { async start() { throw Object.assign(new Error('listen'), { code: 'EADDRNOTAVAIL' }); } }
    const error = await launch({ dataDir, SystemServer: Failing }).then(() => null, e => e);
    assert.deepStrictEqual(startProblem(error), { reason: 'screen', newList: false });
    fs.writeFileSync(path.join(dataDir, 'data.db'), 'not a database '.repeat(500));
    const damaged = await launch({ dataDir }).then(() => null, e => e);
    assert.deepStrictEqual(startProblem(damaged), { reason: 'list', newList: true });
    SystemServer.setAsideDatabase(dataDir);
    const { systemServer } = await launch({ dataDir });
    await systemServer.stop();
    await assert.rejects(launch({ studioDir: path.join(dataDir, 'none') }), /screens are missing/);
});

test('a project list that cannot be opened is reported, not waited for', { timeout: 20000 }, async () => {
    const dataDir = path.join(H.tempDir(), 'data');
    fs.mkdirSync(path.join(dataDir, 'data.db'), { recursive: true });
    const result = await Promise.race([launch({ dataDir }).then(() => 'started', e => e), sleep(5000).then(() => 'no answer')]);
    assert.deepStrictEqual(startProblem(result), { reason: 'write', newList: false }, String(result));
    fs.rmdirSync(path.join(dataDir, 'data.db'));
    const { systemServer } = await launch({ dataDir });
    await systemServer.stop();
});

test('a stopped server leaves no exit listener', async () => {
    const before = process.listenerCount('exit');
    const { systemServer } = await launch();
    assert.strictEqual(process.listenerCount('exit'), before + 1);
    await systemServer.stop();
    assert.strictEqual(process.listenerCount('exit'), before);
    await systemServer.engine.setCurrentProjectPath(H.STUDIO_SRC);
    await systemServer.start(); // started again: there again, once
    assert.strictEqual(process.listenerCount('exit'), before + 1);
    await systemServer.stop();
    assert.strictEqual(process.listenerCount('exit'), before);
});

test('why Studio could not start', () => {
    const cases = { SQLITE_CORRUPT: ['list', true], SQLITE_NOTADB: ['list', true], SQLITE_BUSY: ['list', false], SQLITE_FULL: ['disk', false], ENOSPC: ['disk', false], EACCES: ['write', false], EPERM: ['write', false], EROFS: ['write', false], SQLITE_READONLY: ['write', false], SQLITE_CANTOPEN: ['write', false], OTHER: ['other', false] };
    for (const [code, [reason, newList]] of Object.entries(cases)) {
        assert.deepStrictEqual(startProblem({ code }), { reason, newList }, code);
        const detail = startDetail({ reason, newList }, { dataDir: '/d', list: '/d/data.db' });
        assert.ok(detail);
        if (reason === 'list') assert.strictEqual(detail, `The project list could not be opened: /d/data.db\n\n${newList ? textOf('gui.newListHelp') : 'Your project folders are not affected.'}`);
    }
    assert.strictEqual(startProblem(undefined).reason, 'other');
});

test('which pages stay in the window', () => {
    const own = 'http://127.0.0.1:5000';
    const cases = [['http://127.0.0.1:5000/project.html?id=1', 'stay'], ['http://127.0.0.1:5001/', 'browser'], ['http://localhost:5000/', 'browser'], ['https://127.0.0.1:5000/', 'browser'], ['https://example.com/', 'browser'],
        ['http://127.0.0.1.example.com:5000/', 'browser'], ['http://127.0.0.1.example.com:5000/', 'browser'], ['file:///etc/passwd', 'nowhere'], ['javascript:alert(1)', 'nowhere'], ['data:text/html,x', 'nowhere'], ['blob:http://127.0.0.1:5000/x', 'nowhere'], ['smb://host/x', 'nowhere'], ['', 'nowhere'], ['x', 'nowhere']];
    for (const [url, where] of cases) assert.strictEqual(whereToOpen(url, own), where, url);
    assert.deepStrictEqual(['http://a/', 'https://a/', 'file:///a', 'ms-settings:x', 'x'].map(isWebUrl), [true, true, false, false, false]);
    assert.deepStrictEqual([{ code: 'ERR_ABORTED', errno: -3 }, { code: 'ERR_CONNECTION_REFUSED', errno: -102 }, new Error('x')].map(loadFailed), [false, true, true]);
});

test('the log: one earlier file is kept, it does not grow without end, and Studio works without it', () => {
    const dir = path.join(H.tempDir(), 'a');
    openLog([dir]).write('first');
    const log = openLog([dir], 200);
    assert.strictEqual(log.file, path.join(dir, 'studio.log'));
    assert.match(fs.readFileSync(log.file + '.old', 'utf8'), /first/);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(log.file).mode & 0o777, 0o600);
    for (let i = 0; i < 50; i++) log.write('line ' + i);
    assert.ok(fs.statSync(log.file).size <= 200 && fs.statSync(log.file + '.old').size <= 200);
    assert.match(fs.readFileSync(log.file, 'utf8'), /line 49/);
    const blocked = path.join(H.tempDir(), 'file');
    fs.writeFileSync(blocked, '');
    const second = openLog([path.join(blocked, 'x'), dir]);
    assert.strictEqual(second.file, path.join(dir, 'studio.log'));
    const none = openLog([path.join(blocked, 'x')]);
    none.write('x');
    assert.strictEqual(none.file, null);
});

test('the log goes on when its file cannot be renamed', (t) => {
    const dir = path.join(H.tempDir(), 'a');
    openLog([dir]).write('earlier');
    t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('in use'), { code: 'EBUSY' }); });
    const log = openLog([dir], 400);
    assert.strictEqual(log.file, path.join(dir, 'studio.log'));
    log.write('next');
    assert.match(fs.readFileSync(log.file, 'utf8'), /earlier[\s\S]*next/);
    for (let i = 0; i < 50; i++) {
        log.write('line ' + i);
        assert.match(fs.readFileSync(log.file, 'utf8'), new RegExp(`line ${i}\n$`));
        assert.ok(fs.statSync(log.file).size <= 400);
    }
    // The file cannot be opened for a moment: recording resumes
    const { openSync } = fs;
    let fail = true;
    t.mock.method(fs, 'openSync', (...a) => { if (fail) throw new Error('no'); return openSync(...a); });
    for (let i = 0; i < 20; i++) log.write('lost ' + i);
    fail = false;
    log.write('back');
    assert.match(fs.readFileSync(log.file, 'utf8'), /back\n$/);
});

test('stopping the server while a preview starts leaves no preview', { timeout: 60000 }, async () => {
    const { systemServer, url } = await launch();
    const site = H.makeSite(path.join(H.tempDir(), 'a'));
    await H.registerProject(systemServer.engine, { id: 'a', name: 'a', path: site });
    const manager = systemServer.engine.processManager;
    const pids = [];
    const { spawnChild } = manager;
    manager.spawnChild = function (...args) { const p = spawnChild.apply(this, args); pids.push(...this.list().map(x => x.pid)); return p; };
    for (const wait of [() => manager.starting.has('a'), () => manager.processes.has('a')]) {
        manager.closed = false;
        const start = manager.start('a', site, '').then(() => 'started', () => 'refused');
        await until(wait);
        await manager.stopAll();
        assert.strictEqual(await start, 'refused');
        assert.strictEqual(manager.list().length, 0);
    }
    assert.ok(pids.length > 0);
    for (const pid of pids) await until(() => !alive(pid));
    await systemServer.stop();
    await assert.rejects(fetch(url));
});

test('a preview ends when the process that started it is killed; a server without such a parent does not', { timeout: 60000, skip: process.platform === 'win32' }, async () => {
    const site = H.makeSite(path.join(H.tempDir(), 'a'));
    const code = `const P=require(${JSON.stringify(path.resolve(HERE, '../../server/process-manager.cjs'))});new P().start('a',${JSON.stringify(site)},'').then(i=>console.log(i.pid))`;
    const parent = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = Number(await new Promise(r => parent.stdout.once('data', r)));
    assert.ok(alive(pid));
    parent.kill('SIGKILL');
    await until(() => !alive(pid));
    // Production mode under a process manager with an ipc channel: goes on
    const server = spawn(process.execPath, [path.resolve(HERE, '../../start.cjs'), site, '0'], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
    cleanups.push(() => server.kill('SIGKILL'));
    await until(async () => { const d = server.stdout.read(); return d && String(d).includes('Server ready'); });
    server.disconnect();
    await sleep(700);
    assert.ok(alive(server.pid) && server.exitCode === null);
    server.kill('SIGKILL');
});

// ---------------------------------------------------------------------------------------------
// The real Electron, in a home and user data folder of its own
// ---------------------------------------------------------------------------------------------
const needsXvfb = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const noScreen = needsXvfb && spawnSync('which', ['xvfb-run']).status !== 0 ? 'no screen and no xvfb-run here' : false;

// script: the source of a module for electron_hook.cjs. -> { home, lines(), exited, kill(signal), log() }
function electron(script, { home = H.tempDir('bs-'), lang = '' } = {}) {
    const run = path.join(home, `run-${Date.now()}.cjs`), out = run + '.out';
    fs.writeFileSync(run, script);
    fs.writeFileSync(out, '');
    const args = ['-r', path.resolve(HERE, '../helpers/electron_hook.cjs'), GUI, `--user-data-dir=${path.join(home, 'ud')}`, ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])];
    const bin = require('electron');
    const env = { ...process.env, HOME: home, USERPROFILE: home, BRACIFY_STUDIO_HOME: home, BRACIFY_TEST_RUN: run, BRACIFY_TEST_OUT: out, BRACIFY_TEST_LANG: lang };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = needsXvfb ? spawn('xvfb-run', ['-a', bin, ...args], { env, stdio: 'ignore', detached: true }) : spawn(bin, args, { env, stdio: 'ignore', detached: process.platform !== 'win32' });
    const exited = new Promise(r => child.on('exit', r));
    cleanups.push(() => { try { if (process.platform === 'win32') child.kill(); else process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* ended */ } });
    const lines = () => fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const line = (key) => until(() => { const l = lines(); const f = l.find(x => x.failed); if (f) throw new Error(f.failed); return l.find(x => key in x); }, 40000);
    return { home, exited, lines, line, log: () => fs.readFileSync(path.join(home, '.bracify', 'studio', 'studio.log'), 'utf8') };
}
const inTime = (promise, ms = 20000) => Promise.race([promise.then(() => true), sleep(ms).then(() => false)]);

test('Electron: the window shows the project list; new project, preview, links, quit', { skip: noScreen, timeout: 90000 }, async () => {
    const home = H.tempDir('bs-'), sites = path.join(home, 'sites');
    fs.mkdirSync(sites);
    const app = electron(`exports.shown = async ({ window, js, go, press, sleep, say, state }) => {
        const text = () => js('document.body.innerText');
        say({ first: await text(), url: window.webContents.getURL(), node: await js('typeof require + typeof process') });
        state.pick = ${JSON.stringify(sites)};
        await press('New project');
        await go("document.querySelector('[name=name]').value = 'My shop'; [...document.querySelectorAll('button')].find(e => e.textContent.trim().startsWith('Choose where')).click()");
        say({ created: await text() });
        await press('Start preview');
        say({ preview: await text() });
        const at = window.webContents.getURL();
        await js("[...document.querySelectorAll('a')].find(e => e.textContent.trim() === 'Open preview').click(); 1");
        await js("location.href = 'https://example.com/a'; 1"); await sleep(300);
        await js("location.href = 'file:///etc/passwd'; 1").catch(() => {}); await sleep(300);
        await press('Show files');
        say({ stayed: at.split('?')[0] === window.webContents.getURL().split('?')[0] });
        window.close();
    };`, { home });
    const first = await app.line('first');
    assert.match(first.first, /Projects[\s\S]*No projects yet/);
    assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.strictEqual(first.node, 'undefinedundefined');
    assert.match((await app.line('created')).created, /My shop[\s\S]*The project was created/);
    const url = /Running: (http:\/\/127\.0\.0\.1:\d+\/)/.exec((await app.line('preview')).preview)[1];
    assert.strictEqual((await app.line('stayed')).stayed, true);
    assert.ok(await inTime(app.exited), 'closing the window ends the app');
    await assert.rejects(fetch(url), 'the preview ended too');
    const calls = app.lines();
    assert.deepStrictEqual(calls.filter(c => c.external).map(c => c.external), [url, 'https://example.com/a']);
    assert.deepStrictEqual(calls.filter(c => c.shown).map(c => c.shown), [path.join(sites, 'My shop', 'index.html')]);
    assert.deepStrictEqual(calls.filter(c => c.box), []);
    assert.match(app.log(), /Server started/);
});

test('Electron: going to another page before the first one has loaded is no failed start', { skip: noScreen, timeout: 90000 }, async () => {
    const app = electron(`exports.created = ({ window }) => {
        const load = window.loadURL.bind(window);
        window.loadURL = (url) => { const first = load(url); load(new URL('/new.html', url).href).catch(() => {}); return first; };
    };
    exports.shown = async ({ window, js, sleep, say }) => {
        await sleep(1000);
        say({ page: window.webContents.getURL(), text: await js('document.body.innerText') });
        window.close();
    };`);
    const { page, text } = await app.line('page');
    assert.match(page, /\/new\.html$/);
    assert.match(text, /Project name/);
    assert.ok(await inTime(app.exited));
    assert.deepStrictEqual(app.lines().filter(l => l.box), []);
});

test('Electron: a damaged list; the log; a new list; a second start; quitting during an export', { skip: noScreen, timeout: 120000 }, async () => {
    const home = H.tempDir('bs-'), data = path.join(home, '.bracify', 'studio');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'data.db'), 'not a database '.repeat(500));
    const app = electron(`exports.before = ({ state }) => { state.answers = ['Show log', 'Start with a new list', 'Keep running', 'Quit']; };
    exports.shown = async ({ app, window, js, sleep, say }) => {
        const projects = require(${JSON.stringify(path.resolve(HERE, '../../server/studio-projects.cjs'))});
        projects.prototype.busy = () => ({ publishing: false, exporting: true });
        let focused = 0; window.on('show', () => focused++); app.on('second-instance', () => say({ second: true }));
        say({ first: await js('document.body.innerText') });
        while (!require('fs').existsSync(${JSON.stringify(path.join(home, 'go'))})) await sleep(50);
        window.close(); await sleep(500);
        say({ kept: !window.isDestroyed() && window.isVisible() });
        window.close();
    };`, { home });
    assert.match((await app.line('first')).first, /No projects yet/);
    const other = electron('exports.shown = async ({ say }) => say({ window: true });', { home });
    assert.ok(await inTime(other.exited), 'a second Studio ends');
    assert.deepStrictEqual(other.lines(), []);
    await app.line('second');
    fs.writeFileSync(path.join(home, 'go'), '');
    assert.strictEqual((await app.line('kept')).kept, true);
    assert.ok(await inTime(app.exited));
    const boxes = app.lines().filter(l => l.box);
    assert.deepStrictEqual(boxes.map(b => b.box), [textOf('gui.startFailed'), textOf('gui.startFailed'), textOf('gui.quitExporting'), textOf('gui.quitExporting')]);
    assert.strictEqual(boxes[0].detail.split('project folders').length, 2, 'said once');
    assert.deepStrictEqual(boxes[0].buttons, ['Try again', 'Start with a new list', 'Show log', 'Quit']);
    assert.deepStrictEqual(boxes[2].buttons, ['Keep running', 'Quit']);
    assert.deepStrictEqual(app.lines().filter(l => l.shown).map(l => l.shown), [path.join(data, 'studio.log')]);
    assert.ok(fs.readdirSync(data).some(f => f.startsWith('data.db.broken-')));
});

// The exit code of the app, or 'running' after a while
const exitOf = (app, ms = 20000) => Promise.race([app.exited, sleep(ms).then(() => 'running')]);

test('Electron: Quit ends the app after a failure with a window, and the hidden window stays hidden', { skip: noScreen, timeout: 90000 }, async () => {
    const failing = electron(`exports.created = ({ window }) => { window.loadURL = async () => { throw Object.assign(new Error('x'), { code: 'ERR_CONNECTION_REFUSED' }); }; };
    exports.before = ({ app, state, say }) => {
        const { dialog, BrowserWindow } = require('electron'), { showMessageBox } = dialog;
        dialog.showMessageBox = async (...a) => { app.emit('second-instance'); say({ visible: BrowserWindow.getAllWindows().some(w => w.isVisible()) }); return showMessageBox(...a); };
    };
    exports.shown = async ({ say }) => say({ wasShown: true });`);
    const crashing = electron(`exports.shown = async ({ window, sleep }) => { window.webContents.forcefullyCrashRenderer(); await sleep(2000); window.webContents.forcefullyCrashRenderer(); };`);
    assert.deepStrictEqual(await Promise.all([failing, crashing].map(a => exitOf(a, 40000))), [0, 0]);
    assert.deepStrictEqual(failing.lines().map(({ box, ...l }) => box || l), [{ visible: false }, textOf('gui.startFailed')]);
    assert.deepStrictEqual(crashing.lines().filter(l => l.box).map(l => l.box), [textOf('gui.startFailed')]);
});

test('Electron: quitting at any moment of the start ends cleanly', { skip: noScreen, timeout: 120000 }, async () => {
    for (const ms of [0, 30, 100, 250]) {
        const app = electron(`exports.before = ({ app, say }) => { app.whenReady().then(() => setTimeout(() => app.quit(), ${ms})); }; exports.shown = async () => { };`);
        assert.strictEqual(await exitOf(app), 0, `${ms} ms after ready`);
        assert.deepStrictEqual(app.lines().filter(l => l.box || l.failed), []);
    }
    const home = H.tempDir('bs-'), data = path.join(home, '.bracify', 'studio');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'data.db'), 'not a database '.repeat(500));
    const began = Date.now();
    const asked = electron(`exports.before = ({ app }) => { require('electron').dialog.showMessageBox = () => { setTimeout(() => app.quit(), 300); return new Promise(() => { }); }; }; exports.shown = async () => { };`, { home });
    assert.strictEqual(await exitOf(asked), 0, 'while a question of the start is shown');
    assert.ok(Date.now() - began < 9500, 'the question is not waited for');
});

test('Electron: started again while it ends: the window stays hidden and Studio opens again afterwards', { skip: noScreen, timeout: 60000 }, async () => {
    const app = electron(`exports.shown = async ({ app, window, say, sleep }) => {
        const Server = require(${JSON.stringify(path.join(GUI, 'server.js'))}), { stop } = Server.prototype;
        app.relaunch = () => say({ relaunch: true });
        Server.prototype.stop = async function () { app.emit('second-instance'); await sleep(300); say({ visible: window.isVisible() }); return stop.call(this); };
        window.close();
    };`);
    assert.strictEqual(await exitOf(app), 0);
    assert.deepStrictEqual(app.lines(), [{ visible: false }, { relaunch: true }]);
});

test('Electron: the window stops working during a publish, and while quitting is asked: only the screen starts over', { skip: noScreen, timeout: 60000 }, async () => {
    const app = electron(`let answer;
    exports.shown = async ({ app, window, js, say, sleep }) => {
        const projects = require(${JSON.stringify(path.resolve(HERE, '../../server/studio-projects.cjs'))});
        let publishing = true;
        projects.prototype.busy = () => ({ publishing, exporting: false });
        const url = window.webContents.getURL(), crash = async () => { window.webContents.forcefullyCrashRenderer(); await sleep(2500); };
        await crash(); await crash(); await crash();
        say({ same: window.webContents.getURL() === url, text: await js('document.body.innerText') });
        require('electron').dialog.showMessageBox = () => new Promise(r => { answer = r; });
        app.quit(); await sleep(200);
        await crash();
        publishing = false; // it ends while the question is open
        await crash(); await crash();
        answer({ response: 0 }); await sleep(100);
        say({ asked: await js('document.body.innerText') });
        window.close();
    };`);
    assert.strictEqual(await exitOf(app, 40000), 0);
    const [first, asked, ...rest] = app.lines();
    assert.strictEqual(first.same, true);
    assert.match(first.text, /No projects yet/);
    assert.match(asked.asked, /No projects yet/);
    assert.deepStrictEqual(rest, []);
    assert.strictEqual((app.log().match(/Server started/g) || []).length, 1, 'the server went on');
});

test('Electron: the window stops working while the first page loads', { skip: noScreen, timeout: 90000 }, async () => {
    const script = (times) => `exports.created = ({ window }) => {
        const load = window.loadURL.bind(window); let n = 0;
        window.loadURL = (url) => { const p = load(url); if (n++ < ${times}) window.webContents.forcefullyCrashRenderer(); return p; };
    };
    exports.shown = async ({ window, js, say, sleep }) => { await sleep(1000); say({ text: await js('document.body.innerText') }); window.close(); };`;
    const once = electron(script(1)), often = electron(script(100));
    assert.deepStrictEqual(await Promise.all([exitOf(once, 40000), exitOf(often, 40000)]), [0, 0]);
    assert.match(once.lines()[0].text, /No projects yet/);
    assert.deepStrictEqual(often.lines().map(l => l.box), [textOf('gui.startFailed')]);
});

test('Electron: a browser that cannot be opened is written to the log', { skip: noScreen, timeout: 60000 }, async () => {
    const app = electron(`exports.shown = async ({ window, js, sleep }) => {
        const { shell, Menu } = require('electron');
        shell.openExternal = async (url) => { throw new Error('no browser for ' + url); };
        await js("location.href = 'https://example.com/a'; 1"); await sleep(300);
        await js("window.open('https://example.com/b'); 1"); await sleep(300);
        Menu.getApplicationMenu().items.flatMap(i => i.submenu.items).find(i => i.label === ${JSON.stringify(textOf('common.documentation'))}).click();
        await sleep(100); window.close();
    };`);
    assert.strictEqual(await exitOf(app), 0);
    for (const url of ['https://example.com/a', 'https://example.com/b', textOf('common.documentationUrl')]) assert.ok(app.log().includes('no browser for ' + url), url);
});

test('Electron: a Japanese computer: the menu, the question of the start and the screens; another language changes them, also at the next start', { skip: noScreen, timeout: 120000 }, async () => {
    const home = H.tempDir('bs-'), data = path.join(home, '.bracify', 'studio');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'data.db'), 'not a database '.repeat(500));
    const look = `const menu = () => { const items = require('electron').Menu.getApplicationMenu().items.filter(i => i.role !== 'appmenu'); return { menu: items.map(i => i.label), labels: items.flatMap(i => i.submenu.items).filter(i => i.type !== 'separator').map(i => i.label) }; };`;
    const app = electron(`${look}
    exports.before = ({ state }) => { state.answers = ['新しい一覧で始める']; };
    exports.shown = async ({ window, js, press, say }) => {
        const see = async (key) => say({ [key]: { ...menu(), text: await js('document.body.innerText'), lang: await js('document.documentElement.lang') } });
        await see('first');
        await press('Language / 言語');
        await see('choices');
        await press('English');
        await see('english');
        // The menu of a Mac, made anew for another language: nothing of Electron's own menus is missing
        const { platform } = process;
        const tree = (m) => m.items.filter(i => i.type !== 'separator').map(i => (i.submenu ? [i.label, ...tree(i.submenu)] : [i.role, i.label].filter(Boolean).join(' ')));
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        await press('日本語');
        Object.defineProperty(process, 'platform', { value: platform });
        say({ mac: tree(require('electron').Menu.getApplicationMenu()) });
        await press('English');
        window.close();
    };`, { home, lang: 'ja-JP' });
    const { first } = await app.line('first'), { choices } = await app.line('choices'), { english } = await app.line('english'), { mac } = await app.line('mac');
    assert.strictEqual(await exitOf(app), 0);
    const [box] = app.lines().filter(l => l.box);
    assert.strictEqual(box.box, 'Bracify Studio を起動できませんでした。');
    assert.deepStrictEqual(box.buttons, ['もう一度試す', '新しい一覧で始める', 'ログを表示', '終了']);
    assert.match(box.detail, /[ぁ-ん]/);
    assert.deepStrictEqual(first.menu, ['編集', '表示', 'ウィンドウ', 'ヘルプ']);
    assert.ok(first.labels.length > 14 && first.labels.every(l => /[ぁ-んァ-ヶ一-龠]/.test(l)), first.labels.join());
    assert.strictEqual(first.lang, 'ja');
    assert.match(first.text, /プロジェクト/);
    assert.match(choices.text, /この PC の言語に合わせる/);
    assert.deepStrictEqual(english.menu, ['Edit', 'View', 'Window', 'Help']);
    assert.ok(english.labels.every(l => /^[A-Z][\w' ]+$/.test(l)), english.labels.join());
    assert.strictEqual(english.lang, 'en');
    assert.match(english.text, /Same as this computer/);
    assert.deepStrictEqual(mac.slice(0, 2), [
        ['Bracify Studio', 'about Bracify Studio について', 'services サービス', 'hide Bracify Studio を隠す', 'hideothers ほかを隠す', 'unhide すべてを表示', 'quit Bracify Studio を終了'],
        ['編集', 'undo 元に戻す', 'redo やり直す', 'cut 切り取り', 'copy コピー', 'paste 貼り付け', 'pasteandmatchstyle 書式なしで貼り付け', 'delete 削除', 'selectall すべて選択',
            ['自動置換', 'showsubstitutions 自動置換を表示', 'togglesmartquotes スマート引用符', 'togglesmartdashes スマートダッシュ記号', 'toggletextreplacement テキストの置き換え'],
            ['スピーチ', 'startspeaking 読み上げを開始', 'stopspeaking 読み上げを停止']]
    ]);
    assert.deepStrictEqual(mac[3], ['ウィンドウ', 'minimize 最小化', 'zoom 拡大 / 縮小', 'front すべてを手前に移動']);

    const again = electron(`${look} exports.shown = async ({ window, js, say }) => { say({ again: { ...menu(), text: await js('document.body.innerText') } }); window.close(); };`, { home, lang: 'ja-JP' });
    const { again: seen } = await again.line('again');
    assert.deepStrictEqual(seen.menu, ['Edit', 'View', 'Window', 'Help']);
    assert.match(seen.text, /No projects yet/);
    assert.strictEqual(await exitOf(again), 0);
});

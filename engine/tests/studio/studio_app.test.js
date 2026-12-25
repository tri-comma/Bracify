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
const { startStudio, startProblem } = require(path.join(GUI, 'start-studio.js'));
const { whereToOpen, isWebUrl, loadFailed } = require(path.join(GUI, 'navigation.js'));
const { openLog } = require(path.join(GUI, 'log.js'));
const TEXT = require(path.join(GUI, 'text.js'));

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; } throw new Error('timed out waiting for ' + fn); };
const cleanups = [];
after(async () => { for (const c of cleanups) await c(); await H.removeTempDirs(); });

test('every method the app calls on SystemServer exists', () => {
    const found = new Set();
    for (const file of ['main.js', 'start-studio.js']) {
        const source = fs.readFileSync(path.join(GUI, file), 'utf8');
        for (const m of source.matchAll(/\b(systemServer|server|SystemServer)\s*\.\s*(\w+)\s*\(/g)) {
            const owner = m[1] === 'SystemServer' ? SystemServer : SystemServer.prototype;
            assert.strictEqual(typeof owner[m[2]], 'function', `${file} calls ${m[0]}...), which gui/server.js does not have`);
            found.add(m[2]);
        }
    }
    for (const name of ['setChooseFolderHandler', 'setShowFolderHandler', 'openStudio', 'importEarlierLists', 'skipSources', 'start', 'stop', 'busy', 'killPreviews', 'setAsideDatabase']) assert.ok(found.has(name), `control: ${name} was looked at`);
});

const launch = (over = {}) => startStudio({
    SystemServer, studioDir: H.STUDIO_SRC, dataDir: path.join(H.tempDir(), 'home', '.bracify', 'studio'), historyFile: null, logger: () => { },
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

test('why Studio could not start', () => {
    const cases = { SQLITE_CORRUPT: ['list', true], SQLITE_NOTADB: ['list', true], SQLITE_BUSY: ['list', false], SQLITE_FULL: ['disk', false], ENOSPC: ['disk', false], EACCES: ['write', false], EPERM: ['write', false], EROFS: ['write', false], SQLITE_READONLY: ['write', false], SQLITE_CANTOPEN: ['write', false], OTHER: ['other', false] };
    for (const [code, [reason, newList]] of Object.entries(cases)) {
        assert.deepStrictEqual(startProblem({ code }), { reason, newList }, code);
        assert.ok(TEXT.START_REASONS[reason]({ dataDir: '/d', list: '/d/data.db' }));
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
function electron(script, { home = H.tempDir('bs-') } = {}) {
    const run = path.join(home, `run-${Date.now()}.cjs`), out = run + '.out';
    fs.writeFileSync(run, script);
    fs.writeFileSync(out, '');
    const args = ['-r', path.resolve(HERE, '../helpers/electron_hook.cjs'), GUI, `--user-data-dir=${path.join(home, 'ud')}`, ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])];
    const bin = require('electron');
    const env = { ...process.env, HOME: home, USERPROFILE: home, BRACIFY_STUDIO_HOME: home, BRACIFY_TEST_RUN: run, BRACIFY_TEST_OUT: out };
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
    const url = /Running: (http:\/\/localhost:\d+\/)/.exec((await app.line('preview')).preview)[1];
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
    assert.deepStrictEqual(boxes.map(b => b.box), [TEXT.START_FAILED, TEXT.START_FAILED, TEXT.QUIT_EXPORTING, TEXT.QUIT_EXPORTING]);
    assert.deepStrictEqual(boxes[0].buttons, ['Try again', 'Start with a new list', 'Show log', 'Quit']);
    assert.deepStrictEqual(boxes[2].buttons, ['Keep running', 'Quit']);
    assert.deepStrictEqual(app.lines().filter(l => l.shown).map(l => l.shown), [path.join(data, 'studio.log')]);
    assert.ok(fs.readdirSync(data).some(f => f.startsWith('data.db.broken-')));
});

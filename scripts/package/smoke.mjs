// Starts what is in a built zip and uses it (Issue #116): node scripts/package/smoke.mjs [zip]
// Node.js is not on the PATH, the folder has spaces and Japanese in its name, and the home folder is a temporary one.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { folderName, headVersion, hostTarget, isMain, layout, main, makeTemp, removeTemp, unpackZip, zipToCheck } from './common.mjs';

const SEED = 'A value from the JSON file';
const SAVED = 'A value saved by the form';
const SERVER_TIMEOUT = 30000;
const WINDOW_TIMEOUT = 60000;
const WINDOW_STAYS = 5000;

const PAGE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Smoke</title>
<link data-t-source="items" href="_sys/data/items.json">
<link data-t-source="notes" href="_sys/data/notes.json"></head>
<body><p data-t-list="items">{items.title}</p><p data-t-list="notes">{notes.body}</p>
<form method="POST" action="/_sys/data/notes.json"><input name="body"></form></body></html>
`;

// Runs inside the packaged Electron as Node.js: node probe.cjs <engine> <project> <empty folder> <home>
const PROBE = `const fs = require('fs');
const path = require('path');
const [engine, project, out, home] = process.argv.slice(2);
(async () => {
    const { publicKey } = require(path.join(engine, 'server/publish/studio-key.cjs')).ensureKey({ home });
    if (!publicKey.startsWith('ssh-ed25519 ')) throw new Error('no SSH key: ' + publicKey);
    const { files } = require(path.join(engine, 'server/publish/publisher.cjs')).engineFiles(engine, out);
    for (const f of ['package.json', 'start.cjs', 'lib/engine.cjs', 'server/index.cjs']) {
        if (!files.some(x => x.rel === f)) throw new Error('the engine to publish has no ' + f);
    }
    const site = path.join(out, 'site');
    const result = await require(path.join(engine, 'server/static-build.cjs')).build({ inputDir: project, outputDir: site });
    if (result.errors.length) throw new Error('static export: ' + JSON.stringify(result.errors));
    if (!fs.readFileSync(path.join(site, 'index.html'), 'utf8').includes(${JSON.stringify(SEED)})) throw new Error('static export: the page has no data');
    console.log('probe ok');
})().catch(e => { console.error(e); process.exit(1); });
`;

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

// Only what a program needs, nothing of the developer's own settings; the home and temp folders are ours
function cleanEnv(work, target) {
    const home = path.join(work, 'home');
    const temp = path.join(work, 't');
    const empty = path.join(work, 'path');
    for (const d of [home, temp, empty]) fs.mkdirSync(d);
    if (target.platform === 'win32') {
        const env = {};
        for (const k of ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'ProgramData', 'ProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (process.env[k]) env[k] = process.env[k];
        const appData = path.join(home, 'AppData', 'Roaming');
        const localAppData = path.join(home, 'AppData', 'Local');
        for (const d of [appData, localAppData]) fs.mkdirSync(d, { recursive: true });
        const root = process.env.SystemRoot || 'C:\\Windows';
        return { ...env, PATH: `${root}\\System32;${root}`, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, TEMP: temp, TMP: temp };
    }
    // CFFIXED_USER_HOME: macOS frameworks take the home from the account, not from HOME
    if (target.platform === 'darwin') return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, CFFIXED_USER_HOME: home, TMPDIR: process.env.TMPDIR || '/tmp', LANG: 'en_US.UTF-8' };
    return { PATH: empty, HOME: home, TMPDIR: temp, LANG: 'C.UTF-8' };
}

function assertNoNode(env, target) {
    const names = target.platform === 'win32' ? ['node.exe', 'node.cmd'] : ['node'];
    for (const d of env.PATH.split(path.delimiter)) for (const n of names) {
        if (fs.existsSync(path.join(d, n))) throw new Error(`Node.js is in ${d}, so this check cannot show that the package works without it`);
    }
}

// A program of ours: its output, and a stop() that ends it and what it started, nothing else
function start(cmd, args, options) {
    const posix = process.platform !== 'win32';
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: posix, ...options });
    const p = { output: '', ended: null };
    child.stdout.on('data', d => { p.output += d; });
    child.stderr.on('data', d => { p.output += d; });
    const closed = new Promise(resolve => {
        child.on('error', e => { p.ended = e.message; resolve(); });
        child.on('exit', (code, signal) => { p.ended = `ended (${signal || code})`; resolve(); });
    });
    const signalGroup = (signal) => { try { process.kill(-child.pid, signal); } catch { /* the group is gone */ } };
    p.stop = async () => {
        if (!child.pid) return;
        if (posix) {
            signalGroup('SIGTERM');
            await Promise.race([closed, sleep(5000, undefined, { ref: false })]);
            signalGroup('SIGKILL');
        } else if (!p.ended) {
            spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        }
        await closed;
    };
    return p;
}

async function until(what, timeout, p, test) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const value = await test();
        if (value) return value;
        if (p.ended) throw new Error(`${what}: the program ${p.ended}\n${p.output}`);
        await sleep(200);
    }
    throw new Error(`${what}: not within ${timeout / 1000} seconds\n${p.output}`);
}

async function withServer(executable, script, project, env, fn) {
    const server = start(executable, [script, project, String(await freePort()), '--dev'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, cwd: project });
    try {
        const url = await until('The site server', SERVER_TIMEOUT, server, () => server.output.match(/Server ready at (http:\/\/\S+)/)?.[1]);
        await fn(url);
    } finally {
        await server.stop();
    }
}

async function expectText(url, texts) {
    const res = await fetch(url, { signal: AbortSignal.timeout(SERVER_TIMEOUT) });
    const html = await res.text();
    if (res.status !== 200) throw new Error(`${url} answered ${res.status}\n${html}`);
    for (const t of texts) if (!html.includes(`>${t}</p>`)) throw new Error(`${url} does not show "${t}"\n${html}`);
}

async function checkEngine(executable, engine, work, env) {
    const project = path.join(work, 'my site サイト');
    fs.mkdirSync(path.join(project, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(project, 'index.html'), PAGE);
    fs.writeFileSync(path.join(project, '_sys', 'data', 'items.json'), JSON.stringify([{ id: '1', title: SEED }]));
    const script = path.join(engine, 'start.cjs');

    await withServer(executable, script, project, env, async (url) => {
        await expectText(url, [SEED]);
        const res = await fetch(`${url}_sys/data/notes.json`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ body: SAVED }) });
        const to = res.headers.get('location') || '';
        if (res.status < 300 || res.status > 399 || /error=/.test(to)) throw new Error(`The form answered ${res.status} ${to}`);
    });
    console.log('Smoke 1/4: the engine shows data from JSON');
    await withServer(executable, script, project, env, (url) => expectText(url, [SEED, SAVED]));
    console.log('Smoke 2/4: a saved form is still there after a restart');

    const probe = path.join(work, 'probe.cjs');
    const out = path.join(work, 'export');
    fs.writeFileSync(probe, PROBE);
    fs.mkdirSync(out);
    const r = spawnSync(executable, [probe, engine, project, out, env.HOME || env.USERPROFILE], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: SERVER_TIMEOUT });
    if (r.status !== 0 || !r.stdout.includes('probe ok')) throw new Error(`SSH key, publishing or static export failed (${r.signal || r.status})\n${r.stdout}${r.stderr}`);
    console.log('Smoke 3/4: SSH key, files to publish, static export');
}

const badOutput = (text) => text.match(/Uncaught Exception|Cannot find module|Failed to load URL/)?.[0];

// Chromium's list of pages, or [] while it does not answer yet
async function openPages(port) {
    try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
        return (await res.json()).filter(t => t.type === 'page' && t.url && t.title);
    } catch { return []; }
}

async function checkWindow(executable, target, work, env) {
    const port = await freePort();
    let cmd = executable;
    let args = [`--user-data-dir=${path.join(work, 'user-data')}`, `--remote-debugging-port=${port}`];
    let outerEnv = env;
    if (target.platform === 'linux') {
        // A virtual screen. The sandbox cannot be used by an unpacked app on Linux, which is why Linux is not
        // distributed: the switch is only for this check. env(1) takes Node.js off the PATH that xvfb-run needs.
        args = ['-a', '/usr/bin/env', `PATH=${env.PATH}`, executable, '--no-sandbox', ...args];
        cmd = 'xvfb-run';
        outerEnv = { ...env, PATH: process.env.PATH };
    }
    const studio = start(cmd, args, { env: outerEnv, cwd: work });
    const fine = () => {
        const bad = badOutput(studio.output);
        if (bad) throw new Error(`Studio printed "${bad}"\n${studio.output}`);
        if (studio.ended) throw new Error(`Studio ${studio.ended}\n${studio.output}`);
    };
    try {
        await until('The window of Studio', WINDOW_TIMEOUT, studio, async () => {
            const pages = await openPages(port);
            fine();
            return pages.length;
        });
        const end = Date.now() + WINDOW_STAYS;
        while (Date.now() < end) { fine(); await sleep(200); }
        if (!(await openPages(port)).length) throw new Error(`The window of Studio is gone\n${studio.output}`);
        fine();
    } finally {
        await studio.stop();
    }
    console.log('Smoke 4/4: Studio opens its window and stays open');
}

async function smoke() {
    const target = hostTarget();
    const version = headVersion();
    const zipFile = zipToCheck(target, version);
    const work = makeTemp('bracify-smoke-');
    try {
        const dir = path.join(work, 'Bracify アプリ test');
        fs.mkdirSync(dir);
        unpackZip(zipFile, dir);
        const { resources, executable } = layout(path.join(dir, folderName(version)), target);
        const env = cleanEnv(work, target);
        assertNoNode(env, target);
        await checkEngine(executable, path.join(resources, 'node_modules', '@bracify', 'engine'), work, env);
        await checkWindow(executable, target, work, env);
        console.log(`Smoke test passed: ${path.basename(zipFile)}`);
    } finally {
        removeTemp(work);
    }
}

if (isMain(import.meta.url)) await main(smoke);

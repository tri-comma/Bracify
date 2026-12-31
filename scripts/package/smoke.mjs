// Starts what is in a built zip and uses it (Issue #116): node scripts/package/smoke.mjs [zip]
// Node.js is not on the PATH, the folder has spaces and Japanese in its name, and the home folder is a temporary one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { listFiles } from './rules.mjs';
import { folderName, headVersion, hostTarget, isMain, layout, main, makeTemp, removeTemp, unpackZip, zipToCheck } from './common.mjs';

const SEED = 'A value from the JSON file';
const SAVED = 'A value saved by the form';
const SERVER_TIMEOUT = 30000;
const WINDOW_TIMEOUT = 60000;
const WINDOW_STAYS = 5000;
const QUIT_TIMEOUT = 30000;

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
    for (const f of ['package.json', 'start.cjs', 'lib/engine.cjs', 'server/index.cjs', 'server/check/worker.cjs']) {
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
    console.log('Smoke 1/6: the engine shows data from JSON');
    await withServer(executable, script, project, env, (url) => expectText(url, [SEED, SAVED]));
    console.log('Smoke 2/6: a saved form is still there after a restart');

    const probe = path.join(work, 'probe.cjs');
    const out = path.join(work, 'export');
    fs.writeFileSync(probe, PROBE);
    fs.mkdirSync(out);
    const r = spawnSync(executable, [probe, engine, project, out, env.HOME || env.USERPROFILE], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: SERVER_TIMEOUT });
    if (r.status !== 0 || !r.stdout.includes('probe ok')) throw new Error(`SSH key, publishing or static export failed (${r.signal || r.status})\n${r.stdout}${r.stderr}`);
    console.log('Smoke 3/6: SSH key, files to publish, static export');
    return project;
}

const badOutput = (text) => text.match(/Uncaught Exception|Cannot find module|Failed to load URL/)?.[0];

// Chromium's list of pages, or [] while it does not answer yet
async function openPages(port) {
    try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
        return (await res.json()).filter(t => t.type === 'page' && t.url && t.title);
    } catch { return []; }
}

// One command of the DevTools protocol; undefined when the connection ends without an answer
async function devtools(url, method, params = {}) {
    const ws = new WebSocket(url);
    let timer;
    try {
        return await new Promise((resolve) => {
            timer = setTimeout(resolve, 5000);
            ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
            ws.onerror = ws.onclose = () => resolve();
            ws.onmessage = ({ data }) => {
                const answer = JSON.parse(data);
                if (answer.id === 1) resolve(answer.result);
            };
        });
    } finally {
        clearTimeout(timer);
        ws.close();
    }
}

// The value of a JavaScript expression in the page, or undefined while the page is being replaced by the next one
async function evaluate(port, expression) {
    const [page] = await openPages(port);
    if (!page) return undefined;
    const answer = await devtools(page.webSocketDebuggerUrl, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const problem = answer?.exceptionDetails;
    if (problem) throw new Error(`In the screen of Studio: ${problem.exception?.description || problem.text}`);
    return answer?.result?.value;
}

const answers = async (url) => {
    try { await fetch(url, { signal: AbortSignal.timeout(2000) }); return true; } catch (e) { return e.name === 'TimeoutError'; }
};

// Opens the project from the list of Studio and starts its preview, as a user does. Returns the URL of the preview.
// Nothing here depends on the words of the screens.
async function startPreview(port, wait) {
    const START = 'form[action="/_sys/server/start"]';
    await wait('The project in the list of Studio', () => evaluate(port, `(() => {
        const link = document.querySelector('a[href*="project.html?id="]');
        if (link) link.click();
        return !!link;
    })()`));
    await wait('The button that starts the preview', () => evaluate(port, `(() => {
        const button = location.pathname === '/project.html' && document.readyState === 'complete' && document.querySelector('${START} button');
        if (button) button.click();
        return !!button;
    })()`));
    return wait('The preview', () => evaluate(port, `(() => {
        const error = new URLSearchParams(location.search).get('error');
        if (error) throw new Error(error);
        if (document.querySelector('${START}') || !document.querySelector('form[action="/_sys/server/stop"]')) return '';
        return [...document.querySelectorAll('a')].find(a => /^(localhost|127\\.0\\.0\\.1)$/.test(a.hostname) && a.origin !== location.origin)?.href || '';
    })()`));
}

// templates: how many templates the package has
async function checkWindow(executable, target, project, work, env, templates) {
    const port = await freePort();
    const userData = path.join(work, 'user-data');
    // The list of an earlier version, which Studio takes over: a project without the dialog that chooses a folder
    fs.mkdirSync(userData);
    fs.writeFileSync(path.join(userData, 'history.json'), JSON.stringify([project]));
    let cmd = executable;
    let args = [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`];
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
    const wait = (what, test) => until(what, WINDOW_TIMEOUT, studio, async () => { const value = await test(); fine(); return value; });
    try {
        await wait('The window of Studio', async () => (await openPages(port)).length);
        const end = Date.now() + WINDOW_STAYS;
        while (Date.now() < end) { fine(); await sleep(200); }
        if (!(await openPages(port)).length) throw new Error(`The window of Studio is gone\n${studio.output}`);
        fine();
        console.log('Smoke 4/6: Studio opens its window and stays open');

        const choices = await wait('The choices of a new project', () => evaluate(port, `fetch('/new.html').then(r => r.text())
            .then(html => new DOMParser().parseFromString(html, 'text/html').querySelectorAll('input[name=template]').length)`));
        if (!templates || choices !== templates + 1) throw new Error(`A new project can start from ${choices} choices, not from the ${templates} templates and a blank page`);

        const url = await startPreview(port, wait);
        await expectText(url, [SEED, SAVED]);
        fine();
        // Quits Studio the way its menu does, on every system
        const browser = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        await devtools(browser.webSocketDebuggerUrl, 'Browser.close');
        const limit = Date.now() + QUIT_TIMEOUT;
        while (!studio.ended && Date.now() < limit) await sleep(200);
        if (!studio.ended) throw new Error(`Studio is still running ${QUIT_TIMEOUT / 1000} seconds after it was told to quit\n${studio.output}`);
        if (studio.ended !== 'ended (0)') throw new Error(`Studio did not end normally: ${studio.ended}\n${studio.output}`);
        const gone = Date.now() + 3000;
        while (await answers(url)) {
            if (Date.now() > gone) throw new Error(`The preview ${url} is still running after Studio has ended`);
            await sleep(200);
        }
        console.log('Smoke 5/6: a preview started from the screen shows the data, and ends with Studio');
    } finally {
        await studio.stop();
    }
}

// Every file, link and folder with its content
export function snapshot(top) {
    const found = new Map();
    const skip = (rel) => { if (fs.lstatSync(path.join(top, rel)).isDirectory()) found.set(rel, 'folder'); return false; };
    for (const { rel, abs, link } of listFiles(top, skip)) {
        found.set(rel, link ? `link ${fs.readlinkSync(abs)}` : crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'));
    }
    return found;
}

export function changes(before, after) {
    return [
        ...[...after.keys()].filter(rel => !before.has(rel)).map(rel => `added: ${rel}`),
        ...[...before.keys()].filter(rel => !after.has(rel)).map(rel => `removed: ${rel}`),
        ...[...before.keys()].filter(rel => after.has(rel) && after.get(rel) !== before.get(rel)).map(rel => `changed: ${rel}`)
    ];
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
        const before = snapshot(dir);
        const env = cleanEnv(work, target);
        assertNoNode(env, target);
        const project = await checkEngine(executable, path.join(resources, 'node_modules', '@bracify', 'engine'), work, env);
        await checkWindow(executable, target, project, work, env, fs.readdirSync(path.join(resources, 'templates')).length);
        const written = changes(before, snapshot(dir));
        if (written.length) throw new Error(`Studio wrote into its own folder:\n${written.map(c => `  - ${c}`).join('\n')}`);
        console.log('Smoke 6/6: nothing was written into the unpacked folder');
        console.log(`Smoke test passed: ${path.basename(zipFile)}`);
    } finally {
        removeTemp(work);
    }
}

if (isMain(import.meta.url)) await main(smoke);

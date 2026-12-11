import { describe, test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #105 part 1: production mode (default, no file watching), --dev, PORT, BRACIFY_DATA_DIR, BRACIFY_HOST,
// BRACIFY_TRUST_PROXY of `node engine/start.cjs <project> [port] [--dev]`, and the Studio process manager's --dev.

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const START = path.resolve(__dirname, '../../start.cjs');
const PROBE = path.join(__dirname, 'start_runtime_probe.cjs');
const ProcessManager = require('../../server/process-manager.cjs');
const { fetchAgedToken } = require('../helpers/protection.cjs');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const getFreePort = () => new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-rt-'));
const children = new Set();
const managers = [];
let seq = 0;

const kill = (child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { });
    else child.kill('SIGKILL');
    setTimeout(resolve, 5000);
});

after(async () => {
    for (const m of managers) { try { await m.stopAll(); } catch { /* ignore */ } }
    await Promise.all([...children].map(kill));
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
});

const mkProject = (title = 'v1') => {
    const dir = path.join(tmpRoot, 'p' + (++seq));
    fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), `<html><body><h1 id="t">${title}</h1></body></html>`);
    // A form so that the Data API accepts writes to "notes"
    fs.writeFileSync(path.join(dir, 'form.html'),
        '<html><body><form method="POST" action="/_sys/data/notes.json"><input name="text"></form></body></html>');
    return dir;
};

// Spawns the real start script; resolves { child, port, output(), probe } once "Server ready at" appears.
async function run(args, { env = {}, script = START, waitProbe = false } = {}) {
    const childEnv = { ...process.env, ...env };
    for (const k of ['PORT', 'BRACIFY_DATA_DIR', 'BRACIFY_HOST', 'BRACIFY_TRUST_PROXY']) if (!(k in env)) delete childEnv[k];
    const child = spawn(process.execPath, [script, ...args], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.add(child);
    let out = '';
    const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for server; output:\n' + out)), 60000);
        const on = (b) => {
            out += b.toString();
            if (out.includes('Server ready at') && (!waitProbe || out.includes('PROBE '))) { clearTimeout(timer); resolve(); }
        };
        child.stdout.on('data', on);
        child.stderr.on('data', on);
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exited (${code}) before ready; output:\n${out}`)); });
    });
    await ready;
    const m = out.match(/Server ready at http:\/\/[^:\/]+:(\d+)/);
    const probeLine = out.match(/PROBE (\{.*\})/);
    return { child, port: m ? Number(m[1]) : null, output: () => out, probe: probeLine ? JSON.parse(probeLine[1]) : null };
}

const get = async (port, p, host = '127.0.0.1') => (await fetch(`http://${host}:${port}${p}`)).text();
const title = (html) => (html.match(/<h1 id="t">([^<]*)</) || [])[1];
const editPage = (dir, text) => fs.writeFileSync(path.join(dir, 'index.html'), `<html><body><h1 id="t">${text}</h1></body></html>`);

describe('start.cjs runtime', { concurrency: 4 }, () => {

test('production mode (default): an edited HTML file is not picked up', async () => {
    const dir = mkProject('v1');
    const s = await run([dir, '0']);
    const port = s.port;
    assert.strictEqual(title(await get(port, '/index.html')), 'v1');
    editPage(dir, 'v2');
    await sleep(400);
    assert.strictEqual(title(await get(port, '/index.html')), 'v1', 'production must not watch files');
    await kill(s.child);
});

test('--dev: an edited HTML file is picked up (flag may come first or last)', async () => {
    for (const order of ['last', 'first']) {
        const dir = mkProject('v1');
        const args = order === 'last' ? [dir, '0', '--dev'] : ['--dev', dir, '0'];
        const s = await run(args);
        const port = s.port;
        assert.strictEqual(title(await get(port, '/index.html')), 'v1');
        editPage(dir, 'v2');
        let seen;
        for (let i = 0; i < 30; i++) {
            seen = title(await get(port, '/index.html'));
            if (seen === 'v2') break;
            await sleep(100);
        }
        assert.strictEqual(seen, 'v2', `--dev (${order}) must pick up the edit`);
        await kill(s.child);
    }
});

test('production mode: _sys/settings.json maxLimit applies without restart', async () => {
    const dir = mkProject();
    fs.writeFileSync(path.join(dir, 'items.html'),
        '<html><head><link data-t-source="s" href="_sys/data/items.json?_limit={?_limit}"></head><body><p id="c">{s._length}</p></body></html>');
    fs.writeFileSync(path.join(dir, '_sys', 'data', 'items.json'),
        JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ id: 'k' + i, n: i }))));
    const s = await run([dir, '0']);
    const port = s.port;
    const count = async () => (await get(port, "/items.html?_limit=5000")).match(/<p id="c">(\d+)</)?.[1];
    assert.strictEqual(await count(), '10');
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, maxLimit: 3 }));
    assert.strictEqual(await count(), '3');
    await kill(s.child);
});

// Concrete ports cannot be reserved across parallel test files: retry with fresh ports when the start failed or
// the "ready" line shows another port than the one asked for.
async function runOnFreePort(makeArgs, makeEnv, tries = 4) {
    let last;
    for (let i = 0; i < tries; i++) {
        const ports = { a: await getFreePort(), b: await getFreePort() };
        try {
            const s = await run(makeArgs(ports), { env: makeEnv(ports) });
            if (s.port === ports.a) return { ...s, ports };
            await kill(s.child);
        } catch (e) { last = e; }
    }
    throw last || new Error('could not start on the requested port');
}

test('PORT env is used when no port argument is given; the argument wins', async () => {
    const dir = mkProject();
    const a = await runOnFreePort(() => [dir], (p) => ({ PORT: String(p.a) }));
    assert.strictEqual(a.port, a.ports.a);
    assert.strictEqual(title(await get(a.port, '/index.html')), 'v1');
    await kill(a.child);

    const dir2 = mkProject();
    const b = await runOnFreePort((p) => [dir2, String(p.a)], (p) => ({ PORT: String(p.b) }));
    assert.strictEqual(b.port, b.ports.a);
    assert.strictEqual(title(await get(b.port, '/index.html')), 'v1');
    await assert.rejects(fetch(`http://127.0.0.1:${b.ports.b}/`, { signal: AbortSignal.timeout(1500) }), 'PORT must be ignored when an argument is given');
    await kill(b.child);
});

test('BRACIFY_DATA_DIR: data.db goes to that folder (created if missing); seeds still come from _sys', async () => {
    const dir = mkProject();
    fs.writeFileSync(path.join(dir, '_sys', 'data', 'x.json'), JSON.stringify([{ id: 's1', name: 'seeded' }]));
    // Direct GET under /_sys is 403 by design, so the seed is checked through SSR
    fs.writeFileSync(path.join(dir, 'x.html'),
        '<html><head><link data-t-source="s" href="_sys/data/x.json?_limit=1"></head><body><p id="n">{s.name}</p></body></html>');
    // Production refuses anonymous writes (#106): a public form opens this one
    fs.writeFileSync(path.join(dir, 'notes.html'),
        '<html><body><form method="POST" action="/_sys/data/notes.json" data-t-access="public"><input name="text"></form></body></html>');
    const dataDir = path.join(tmpRoot, 'does', 'not', 'exist', 'yet');
    const s = await run([dir, '0'], { env: { BRACIFY_DATA_DIR: dataDir } });
    const port = s.port;
    const base = `http://127.0.0.1:${port}`;
    assert.ok(fs.existsSync(dataDir), 'data dir created');

    const seeded = await get(port, '/x.html');
    assert.ok(/<p id="n">seeded</.test(seeded), 'seed from project _sys imported: ' + seeded);

    // #124: a public form needs the signed time stamp SSR puts into it, older than 2 s (a child process cannot lower that)
    const ts = await fetchAgedToken(base, '/notes.html');
    const res = await fetch(`${base}/_sys/data/notes.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ text: 'hello', 'data-t-ts': ts })
    });
    assert.ok(res.status < 300, 'POST status ' + res.status + ' ' + await res.text());
    await sleep(200);
    assert.ok(fs.existsSync(path.join(dataDir, 'data.db')), 'data.db in BRACIFY_DATA_DIR');
    assert.ok(!fs.existsSync(path.join(dir, '_sys', 'data.db')), 'no data.db in the project _sys');
    await kill(s.child);
});

test('BRACIFY_HOST=127.0.0.1: listens on that address only', async () => {
    const dir = mkProject();
    const s = await run([dir, '0'], { env: { BRACIFY_HOST: '127.0.0.1' }, script: PROBE, waitProbe: true });
    const port = s.port;
    assert.strictEqual(s.probe.address, '127.0.0.1');
    assert.strictEqual(title(await get(port, '/index.html')), 'v1');
    await kill(s.child);

    // default: all addresses
    const dir2 = mkProject();
    const d = await run([dir2, '0'], { script: PROBE, waitProbe: true });
    assert.ok(['::', '0.0.0.0'].includes(d.probe.address), 'default address: ' + d.probe.address);
    await kill(d.child);
});

test('BRACIFY_TRUST_PROXY=1: forwarded headers are trusted from loopback peers only', async () => {
    const dir = mkProject();
    const on = await run([dir, '0'], { env: { BRACIFY_TRUST_PROXY: '1' }, script: PROBE, waitProbe: true });
    assert.strictEqual(on.probe.trustLoopback, true);
    assert.strictEqual(on.probe.trustLoopback6, true);
    assert.strictEqual(on.probe.trustOther, false, 'non-loopback peers must not be trusted');
    await kill(on.child);

    const dir2 = mkProject();
    const off = await run([dir2, '0'], { script: PROBE, waitProbe: true });
    assert.strictEqual(off.probe.trustLoopback, false, 'ignored without BRACIFY_TRUST_PROXY');
    assert.strictEqual(off.probe.trustOther, false);
    await kill(off.child);
});

test('process manager: spawnChild starts children with --dev (HTML edit is picked up)', async () => {
    const dir = mkProject('v1');
    const pm = new ProcessManager(() => { });
    managers.push(pm);
    // Studio's own runtime variables must not leak into its preview servers (each project keeps its own _sys/data.db)
    const leakDir = path.join(os.tmpdir(), `bracify-leak-${process.pid}-${Date.now()}`);
    const saved = process.env.BRACIFY_DATA_DIR;
    process.env.BRACIFY_DATA_DIR = leakDir;
    let info;
    try { info = await pm.start('rt', dir, await getFreePort()); }
    finally { if (saved === undefined) delete process.env.BRACIFY_DATA_DIR; else process.env.BRACIFY_DATA_DIR = saved; }
    assert.ok(pm.processes.get('rt').child.spawnargs.includes('--dev'), 'child spawned with --dev');
    assert.ok(fs.existsSync(path.join(dir, '_sys', 'data.db')), 'preview server uses the project _sys/data.db');
    assert.ok(!fs.existsSync(path.join(leakDir, 'data.db')), 'BRACIFY_DATA_DIR of Studio is not passed to the child');
    assert.strictEqual(title(await get(info.port, '/index.html', 'localhost')), 'v1');
    editPage(dir, 'v2');
    let seen;
    for (let i = 0; i < 30; i++) {
        seen = title(await get(info.port, '/index.html', 'localhost'));
        if (seen === 'v2') break;
        await sleep(100);
    }
    assert.strictEqual(seen, 'v2');
    await pm.stopAll();
});
});

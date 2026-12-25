import { test, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #129: Studio and the previews it starts open on this computer only (docs/ja/studio.md "プレビューの仕組み")
const require = createRequire(import.meta.url);
const H = require('../helpers/studio.cjs');
const ProcessManager = require('../../server/process-manager.cjs');
const START = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../start.cjs');
const LAN = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal);
const noLan = LAN ? false : 'this computer has no address of a network';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; } throw new Error('timed out waiting for ' + fn); };
const reaches = (port, host) => new Promise((resolve) => { const c = net.connect(port, host, () => { c.destroy(); resolve(true); }); c.on('error', () => resolve(false)); });
// fetch cannot set Host
const send = (port, method, url, host) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { Host: host } }, (res) => {
        let text = '';
        res.on('data', d => { text += d; if (/event-stream/.test(res.headers['content-type'])) res.destroy(); });
        res.on('close', () => resolve({ status: res.statusCode, text, headers: res.headers }));
        res.on('error', () => { });
    });
    req.on('error', reject);
    req.end();
});

let s, site, preview;
const children = new Set();
before(async () => {
    s = await H.startStudioServer();
    site = H.makeSite(path.join(H.tempDir(), 'site'), 'My page');
    const { id } = await s.open(site);
    assert.strictEqual((await s.post('/_sys/server/start', { id, 'data-t-redirect': '/index.html' })).error, null);
    preview = s.server.processManager.get(id).port;
});
after(async () => {
    for (const c of children) c.kill('SIGKILL');
    await s.server.stop();
    await H.removeTempDirs();
});

test('Studio listens on 127.0.0.1', () => assert.strictEqual(s.server.server.address().address, '127.0.0.1'));

test('neither Studio nor a preview can be reached from the network', { skip: noLan }, async () => {
    const control = net.createServer(c => c.destroy());
    await new Promise(r => control.listen(0, '0.0.0.0', r));
    assert.strictEqual(await reaches(control.address().port, LAN.address), true, 'control: the address works');
    await new Promise(r => control.close(r));
    for (const port of [s.port, preview]) {
        assert.strictEqual(await reaches(port, '127.0.0.1'), true);
        assert.strictEqual(await reaches(port, LAN.address), false);
    }
});

test('a preview answers localhost and IP addresses only', async () => {
    const paths = [['GET', '/'], ['HEAD', '/'], ['POST', '/_sys/data/x.json'], ['GET', '/_sys/dev/events'], ['GET', '/_sys/dev/reload.js'], ['GET', '/bracify.js'], ['GET', '/none.png']];
    for (const host of ['other.example', `other.example:${preview}`, `localhost.other.example:${preview}`, `127.0.0.1.other.example:${preview}`]) {
        for (const [method, url] of paths) {
            const r = await send(preview, method, url, host);
            assert.strictEqual(r.status, 403, `${host} ${method} ${url}`);
            assert.strictEqual(r.text, method === 'HEAD' ? '' : 'Forbidden');
        }
    }
    for (const host of [`localhost:${preview}`, `127.0.0.1:${preview}`]) {
        for (const url of ['/', '/_sys/dev/events', '/bracify.js']) {
            const r = await send(preview, 'GET', url, host);
            assert.strictEqual(r.status, 200, `${host} ${url}`);
            assert.strictEqual(r.headers['x-frame-options'], undefined, 'a site may use frames');
        }
    }
});

test('a preview updates itself at 127.0.0.1 and at localhost', { timeout: 30000 }, async () => {
    for (const name of ['127.0.0.1', 'localhost']) {
        const host = `${name}:${preview}`;
        const page = (await send(preview, 'GET', '/', host)).text;
        const version = /data-bracify-live="([^"]+)"/.exec(page)[1];
        const versions = [];
        const req = http.get({ host: '127.0.0.1', port: preview, path: '/_sys/dev/events', agent: false, headers: { Host: host, 'Sec-Fetch-Site': 'same-origin' } }, (res) => {
            res.on('data', d => versions.push(...[...String(d).matchAll(/data: (\S+)/g)].map(m => m[1])));
            res.on('error', () => { });
        });
        req.on('error', () => { });
        await until(() => versions.length);
        assert.strictEqual(versions[0], version);
        H.makeSite(site, 'Saved for ' + name);
        await until(() => versions.length > 1);
        const next = (await send(preview, 'GET', '/', host)).text;
        assert.ok(next.includes('Saved for ' + name) && next.includes(versions[versions.length - 1]));
        req.destroy();
    }
});

test('start.cjs: the argument of Studio decides; an ipc channel alone changes nothing', { timeout: 60000 }, async () => {
    const run = async (args, ipc) => {
        const env = { ...process.env };
        for (const k of ['PORT', 'BRACIFY_DATA_DIR', 'BRACIFY_HOST', 'BRACIFY_TRUST_PROXY']) delete env[k];
        const child = spawn(process.execPath, [START, ...args], { env, stdio: ['ignore', 'pipe', 'inherit', ...(ipc ? ['ipc'] : [])] });
        children.add(child);
        let out = '';
        child.stdout.on('data', d => { out += d; });
        const m = await until(() => /Server ready at http:\/\/([^:]+):(\d+)/.exec(out));
        return { child, name: m[1], port: Number(m[2]) };
    };
    const FLAG = '--studio-preview';
    for (const [args, ipc] of [[[site, '0', '--dev'], true], [[site, '0'], true], [[site, '0', '--dev'], false]]) {
        const { child, name, port } = await run(args, ipc);
        const what = `${args.slice(1).join(' ')} ipc: ${ipc}`;
        assert.strictEqual(name, 'localhost', what);
        assert.strictEqual((await send(port, 'GET', '/', 'my-pc.example')).status, 200, what);
        if (LAN) assert.strictEqual(await reaches(port, LAN.address), true, what);
        if (ipc) { child.disconnect(); await sleep(500); assert.strictEqual(child.exitCode, null, what); }
        child.kill('SIGKILL');
    }
    for (const [args, ipc] of [[[FLAG, site, '0', '--dev'], true], [[site, '0', FLAG], false]]) {
        const { child, name, port } = await run(args, ipc);
        const what = `${args.join(' ')} ipc: ${ipc}`;
        assert.strictEqual(name, '127.0.0.1', what);
        assert.strictEqual((await send(port, 'GET', '/', 'my-pc.example')).status, 403, what);
        if (LAN) assert.strictEqual(await reaches(port, LAN.address), false, what);
        if (ipc) { child.disconnect(); await until(() => child.exitCode !== null); }
        child.kill('SIGKILL');
    }
});

for (const address of ['0.0.0.0', '127.0.0.1', '::', '::1']) test(`a port in use on ${address} is not chosen for a preview`, async (t) => {
    const other = net.createServer();
    const failed = await new Promise((resolve) => { other.once('error', resolve); other.listen(0, address, () => resolve(null)); });
    if (failed) return t.skip(`${address} cannot be used here (${failed.code})`);
    const { port } = other.address();
    const manager = new ProcessManager();
    try {
        assert.strictEqual(await manager.isPortFree(port), false);
        assert.ok(await manager.findFreePort(port) > port);
    } finally { await new Promise(r => other.close(r)); }
    assert.strictEqual(await manager.isPortFree(port), true, 'free again');
});

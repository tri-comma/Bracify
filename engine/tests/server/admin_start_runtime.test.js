import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Issue #106: through the real start script, `node engine/start.cjs <project> 0` (production, no --dev) refuses an
// anonymous write with 401 and logs the "no admin password" warning; with --dev the same write is accepted.
// Pattern copied from start_runtime.test.js.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const START = path.resolve(__dirname, '../../start.cjs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-admin-rt-'));
const children = new Set();
let seq = 0;

const kill = (child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { });
    else child.kill('SIGKILL');
    setTimeout(resolve, 5000);
});
after(async () => {
    await Promise.all([...children].map(kill));
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
});

const mkProject = () => {
    const dir = path.join(tmpRoot, 'p' + (++seq));
    fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>hi</body></html>');
    fs.writeFileSync(path.join(dir, 'form.html'),
        '<html><body><form method="POST" action="/_sys/data/notes.json"><input name="text"></form></body></html>');
    return dir;
};

async function run(args) {
    const env = { ...process.env };
    for (const k of ['PORT', 'BRACIFY_DATA_DIR', 'BRACIFY_HOST', 'BRACIFY_TRUST_PROXY', 'BRACIFY_ADMIN_PASSWORD']) delete env[k];
    const child = spawn(process.execPath, [START, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.add(child);
    let out = '';
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for server; output:\n' + out)), 60000);
        const on = (b) => { out += b.toString(); if (out.includes('Server ready at')) { clearTimeout(timer); resolve(); } };
        child.stdout.on('data', on);
        child.stderr.on('data', on);
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exited (${code}) before ready; output:\n${out}`)); });
    });
    const m = out.match(/Server ready at http:\/\/[^:\/]+:(\d+)/);
    return { child, port: Number(m[1]), output: () => out };
}

const write = (port) => fetch(`http://127.0.0.1:${port}/_sys/data/notes.json`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ text: 'hello' })
});

test('start.cjs production (no --dev): an anonymous write is refused with 401 and the missing password is warned about', async () => {
    const s = await run([mkProject(), '0']);
    try {
        const r = await write(s.port);
        assert.strictEqual(r.status, 401);
        assert.match((await r.json()).error, /no admin password/i);
        assert.ok(/admin password/i.test(s.output()) && /\[Access\]|warn/i.test(s.output()), 'startup warning in the log:\n' + s.output());
    } finally { await kill(s.child); }
});

test('start.cjs production: with an admin password in the settings file, anonymous writes still need the login', async () => {
    const dir = mkProject();
    const require = (await import('node:module')).createRequire(import.meta.url);
    const auth = require('../../server/auth.cjs');
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, adminPasswordHash: auth.hashPassword('correct horse battery') }));
    const s = await run([dir, '0']);
    try {
        const r = await write(s.port);
        assert.strictEqual(r.status, 401);
        assert.match((await r.json()).error, /log in/i);
        const login = await fetch(`http://127.0.0.1:${s.port}/_sys/auth/login`, {
            method: 'POST', redirect: 'manual',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ password: 'correct horse battery' }).toString()
        });
        assert.strictEqual(login.status, 303);
        const cookie = login.headers.getSetCookie().find(c => c.startsWith('bracify_session=')).split(';')[0];
        const ok = await fetch(`http://127.0.0.1:${s.port}/_sys/data/notes.json`, {
            method: 'POST', redirect: 'manual',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', Cookie: cookie },
            body: JSON.stringify({ text: 'hello' })
        });
        assert.ok(ok.status >= 200 && ok.status < 400, 'logged-in write: ' + ok.status);
    } finally { await kill(s.child); }
});

test('start.cjs --dev: the same anonymous write is accepted and warned about with [Access]', async () => {
    const s = await run([mkProject(), '0', '--dev']);
    try {
        const r = await write(s.port);
        assert.ok(r.status >= 200 && r.status < 400, 'status ' + r.status);
        await sleep(100);
        assert.ok(s.output().includes('[Access]'), 'dev warning in the log:\n' + s.output());
    } finally { await kill(s.child); }
});

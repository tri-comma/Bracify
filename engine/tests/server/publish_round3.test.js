import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #105 part 2, round 3: an existing site keeps its port, crontab before Caddy, placeData fallback,
// private modes of existing files, inactivity timeout, port check failures.

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { createFakeSsh, createKeyStore } = require('../helpers/fake-ssh.cjs');
const scripts = require('../../server/publish/scripts.cjs');
const publisher = require('../../server/publish/publisher.cjs');
const sshMod = require('../../server/publish/ssh.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, '../..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const findSh = () => {
    for (const cand of ['sh', 'C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) {
        const r = spawnSync(cand, ['-c', 'echo ok'], { encoding: 'utf8' });
        if (!r.error && r.status === 0 && r.stdout.trim() === 'ok') return cand;
    }
    return null;
};
const SH = findSh();
const shOpts = SH ? {} : { skip: 'no POSIX sh available' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pub-r3-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
let n = 0;
const slash = (p) => p.replace(/\\/g, '/');
const runSh = (content, env = {}) => {
    const f = path.join(tmp, `s${n++}.sh`);
    fs.writeFileSync(f, content, 'utf8');
    return spawnSync(SH, [slash(f)], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
};

test('#105 placeData falls back when hard links are not available, and never reports kept without a data.db', shOpts, () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const d = path.join(home, '.bracify', 'sites', 'p1', 'data');
    fs.mkdirSync(d, { recursive: true });
    const bin = path.join(tmp, 'noln');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'ln'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const env = { HOME: slash(home), PATH: slash(bin) + path.delimiter + process.env.PATH };
    fs.writeFileSync(path.join(d, 'data.db.new'), 'UPLOADED');
    let r = runSh(scripts.placeData('p1'), env);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /placed/);
    assert.strictEqual(fs.readFileSync(path.join(d, 'data.db'), 'utf8'), 'UPLOADED');
    // an existing data.db is still never overwritten
    fs.writeFileSync(path.join(d, 'data.db.new'), 'SECOND');
    r = runSh(scripts.placeData('p1'), env);
    assert.match(r.stdout, /kept/);
    assert.strictEqual(fs.readFileSync(path.join(d, 'data.db'), 'utf8'), 'UPLOADED');
});

test('#105 setupDirs tightens the modes of an existing data.db and site.log', shOpts, () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const site = path.join(home, '.bracify', 'sites', 'p1');
    fs.mkdirSync(path.join(site, 'data'), { recursive: true });
    for (const f of ['data/data.db', 'data/data.db-wal', 'site.log']) fs.writeFileSync(path.join(site, f), 'x', { mode: 0o644 });
    const r = runSh(scripts.setupDirs('p1'), { HOME: slash(home) });
    assert.strictEqual(r.status, 0, r.stderr);
    if (process.platform !== 'win32') {
        for (const f of ['data/data.db', 'data/data.db-wal', 'site.log']) assert.strictEqual(fs.statSync(path.join(site, f)).mode & 0o777, 0o600, f);
    }
});

test('#105 withActivity: progress keeps a slow transfer alive, silence times it out, a closed connection fails it', async () => {
    const slow = sshMod.withActivity((touch, done) => {
        let i = 0;
        const t = setInterval(() => { touch(); if (++i === 6) { clearInterval(t); done(null); } }, 30);
    }, 100, 'put', null);
    await slow; // 180 ms in total, more than the 100 ms limit, but never silent for 100 ms
    await assert.rejects(sshMod.withActivity(() => { }, 60, 'put', null), (e) => e.userSafe === true);
    await assert.rejects(sshMod.withActivity(() => { }, 5000, 'put', Promise.resolve()), (e) => e.userSafe === true && /lost/.test(e.message));
    await assert.rejects(sshMod.withActivity((touch, done) => done(new Error('boom')), 1000, 'put', null), /boom/);
});

test('#105 studio-key waits briefly for a key that another call is still writing', () => {
    const src = fs.readFileSync(path.join(ENGINE_DIR, 'server/publish/studio-key.cjs'), 'utf8');
    assert.match(src, /EEXIST/);
    assert.match(src, /i < 20/);
});

let pn = 0;
const makeProject = async () => {
    const dir = path.join(tmp, `proj${pn++}`);
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    await new Promise((resolve, reject) => {
        const d = new sqlite3.Database(path.join(dir, '_sys', 'data.db'), (e) => {
            if (e) return reject(e);
            d.serialize(() => { d.run('CREATE TABLE t (a TEXT)'); d.close((e2) => (e2 ? reject(e2) : resolve())); });
        });
    });
    return dir;
};
const run = async ({ fakeOpts = {}, target = {} } = {}) => {
    const fake = createFakeSsh({ password: 'PW-r3', ...fakeOpts });
    const logs = [];
    let result; let error;
    try {
        result = await publisher.publish({
            target: { host: '203.0.113.10', port: 22, user: 'ubuntu', domain: '', ...target }, auth: { password: 'PW-r3' }, projectPath: await makeProject(), projectId: 'p1',
            log: (l) => logs.push(l), transport: fake.transport, keyStore: createKeyStore(), enginePath: ENGINE_DIR
        });
    } catch (e) { error = e; }
    return { fake, logs, result, error };
};
const sedRule = (port) => ({ match: 'sed -n', result: { stdout: `${port}\n` } });

test('#105 an existing site with no stored port keeps the port from its run.sh (own or free)', async () => {
    for (const state of ['own', 'free']) {
        const r = await run({ fakeOpts: { rules: [sedRule(8123), { match: 'PORTCHECK', result: { stdout: `${state}\n` } }] } });
        assert.ifError(r.error);
        assert.strictEqual(r.result.appPort, 8123, state);
        assert.strictEqual(r.result.url, 'http://203.0.113.10:8123/');
        assert.ok(!r.fake.actionExecs().some(e => /createServer/.test(e.cmd)), 'no probing');
        assert.ok(/PORT=8123/.test(r.fake.writes().find(w => /run\.sh/.test(w.remote)).content));
    }
});

test('#105 the port from run.sh is dropped when a foreign program holds it', async () => {
    const r = await run({ fakeOpts: { rules: [sedRule(8123), { match: 'PORTCHECK', result: { stdout: 'used\n' } }] } });
    assert.ifError(r.error);
    assert.strictEqual(r.result.appPort, 8080);
    assert.ok(r.fake.actionExecs().some(e => /createServer/.test(e.cmd)), 'probed from 8080');
});

test('#105 in the probe loop a port held by this site itself is usable', async () => {
    const r = await run({ fakeOpts: { rules: [{ match: 'PORTCHECK', result: { stdout: 'own\n' } }] } });
    assert.ifError(r.error);
    assert.strictEqual(r.result.appPort, 8080);
    assert.ok(!r.fake.actionExecs().some(e => /createServer/.test(e.cmd)));
});

test('#105 a failing port check means probe again, not "not used"', async () => {
    const r = await run({ fakeOpts: { rules: [{ match: 'PORTCHECK', result: { code: 1, stderr: 'boom' } }] }, target: { appPort: 8090 } });
    assert.ifError(r.error);
    assert.notStrictEqual(r.result.appPort, 8090);
    assert.ok(r.fake.actionExecs().some(e => /createServer/.test(e.cmd)));
});

test("#105 the site's @reboot line is installed before Caddy, so a rejected domain does not skip it", async () => {
    const r = await run({
        fakeOpts: { diagnose: { UID: '0' }, rules: [{ match: 'validate --config', result: { code: 1, stderr: 'ambiguous site definition\n' } }] },
        target: { user: 'root', domain: 'example.com' }
    });
    assert.ok(r.error && r.error.userSafe);
    const cron = r.fake.events.findIndex(e => e.type === 'exec' && /bracify:site:p1/.test(e.cmd) && /crontab/.test(e.cmd));
    const caddy = r.fake.events.findIndex(e => e.type === 'exec' && /validate --config/.test(e.cmd));
    assert.ok(cron >= 0 && caddy > cron, `${cron} < ${caddy}`);
    assert.ok(!r.fake.actionExecs().some(e => /bracify:svc:caddy/.test(e.cmd)), 'no Caddy @reboot for a rejected domain');
});

test('#105 with a domain, both @reboot lines are installed (site first, then Caddy)', async () => {
    const r = await run({ fakeOpts: { diagnose: { UID: '0' } }, target: { user: 'root', domain: 'example.com' } });
    assert.ifError(r.error);
    const site = r.fake.events.findIndex(e => e.type === 'exec' && /bracify:site:p1/.test(e.cmd));
    const svc = r.fake.events.findIndex(e => e.type === 'exec' && /bracify:svc:caddy/.test(e.cmd));
    assert.ok(site >= 0 && svc > site);
    // Each step says what it makes start again (the log showed the same line twice in live QA)
    assert.strictEqual(r.logs.filter(l => /Making the site start again/.test(l)).length, 1, r.logs.join('\n'));
    assert.strictEqual(r.logs.filter(l => /Making HTTPS \(Caddy\) start again/.test(l)).length, 1, r.logs.join('\n'));
    await sleep(0);
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #105 part 2, review round: crontab safety, stored-port safety, Caddy validation, private folders, timeouts,
// one publish per server, and the smaller fixes. Script tests run real sh; publisher tests use the fake transport;
// Studio tests use the publishImpl seam.

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { createFakeSsh, createKeyStore } = require('../helpers/fake-ssh.cjs');
const scripts = require('../../server/publish/scripts.cjs');
const publisher = require('../../server/publish/publisher.cjs');
const i18n = require('../../server/studio-i18n/index.cjs');
const sshMod = require('../../server/publish/ssh.cjs');
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const UserError = require('../../server/user-error.cjs');
const db = require('../../server/db/index.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, '../..');
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(25); } };

const findSh = () => {
    for (const cand of ['sh', 'C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) {
        const r = spawnSync(cand, ['-c', 'echo ok'], { encoding: 'utf8' });
        if (!r.error && r.status === 0 && r.stdout.trim() === 'ok') return cand;
    }
    return null;
};
const SH = findSh();
const shOpts = SH ? {} : { skip: 'no POSIX sh available' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pub-review-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
let n = 0;
const slash = (p) => p.replace(/\\/g, '/');
const runSh = (content, env = {}) => {
    const f = path.join(tmp, `s${n++}.sh`);
    fs.writeFileSync(f, content, 'utf8');
    return spawnSync(SH, [slash(f)], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
};
const syntaxOk = (content) => {
    const f = path.join(tmp, `s${n++}.sh`);
    fs.writeFileSync(f, content, 'utf8');
    return spawnSync(SH, ['-n', slash(f)], { encoding: 'utf8' }).status === 0;
};
const newHome = () => fs.mkdtempSync(path.join(tmp, 'home-'));

// ---------------------------------------------------------------------------------------------
// crontab: a failed read is never "an empty crontab"
// ---------------------------------------------------------------------------------------------
const cronEnv = (dir, mode) => {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'crontab'), [
        '#!/bin/sh',
        'F="$FAKE_CRON_FILE"',
        'if [ "$1" = "-l" ]; then',
        '  if [ "$CRON_MODE" = "readfail" ]; then echo "crontabs/qa/: fopen: Permission denied" >&2; exit 1; fi',
        '  if [ -f "$F" ]; then cat "$F"; else echo "no crontab for qa" >&2; exit 1; fi',
        'elif [ "$1" = "-" ]; then',
        '  if [ "$CRON_MODE" = "writefail" ]; then echo "You (qa) are not allowed to use this program (crontab)" >&2; exit 1; fi',
        '  cat > "$F"',
        'else exit 2; fi', ''].join('\n'), { mode: 0o755 });
    const file = slash(path.join(dir, 'cron.txt'));
    return { file, env: { PATH: slash(bin) + path.delimiter + process.env.PATH, FAKE_CRON_FILE: file, CRON_MODE: mode || '' } };
};
const LINE = '@reboot sh "$HOME/.bracify/sites/p1/run.sh" # bracify:site:p1';

test('#105 crontabEnsure never wipes foreign entries when crontab -l fails for another reason', shOpts, () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'cron-'));
    const { file, env } = cronEnv(dir, 'readfail');
    const foreign = '0 3 * * * /usr/local/bin/backup.sh\n';
    fs.writeFileSync(file, foreign);
    const r = runSh(scripts.crontabEnsure([LINE]), env);
    assert.notStrictEqual(r.status, 0, 'reports a problem');
    assert.match(r.stderr, /could not be read/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), foreign, 'the crontab is untouched');
});

test('#105 crontabEnsure: no crontab yet is an empty crontab; a failing crontab - changes nothing and reports', shOpts, () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'cron-'));
    let c = cronEnv(dir, '');
    let r = runSh(scripts.crontabEnsure([LINE]), c.env);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(fs.readFileSync(c.file, 'utf8').split('\n').includes(LINE));
    const before = fs.readFileSync(c.file, 'utf8');
    c = cronEnv(dir, 'writefail');
    r = runSh(scripts.crontabEnsure(['@reboot sh x # bracify:svc:caddy']), c.env);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /could not be installed/);
    assert.strictEqual(fs.readFileSync(c.file, 'utf8'), before);
});

test('#105 crontabEnsure: tags keep site and service entries apart (site:p1 is not site:p10)', shOpts, () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'cron-'));
    const { file, env } = cronEnv(dir, '');
    runSh(scripts.crontabEnsure(['@reboot a # bracify:site:p10']), env);
    runSh(scripts.crontabEnsure([LINE]), env);
    runSh(scripts.crontabEnsure([LINE]), env);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    assert.strictEqual(lines.filter(l => l.includes('bracify:site:p10')).length, 1);
    assert.strictEqual(lines.filter(l => l.endsWith('bracify:site:p1')).length, 1);
});

// ---------------------------------------------------------------------------------------------
// swap rollback, data placement, engine pruning, port check (real sh in a scratch HOME)
// ---------------------------------------------------------------------------------------------
test('#105 swapApp puts the old app back when the new one cannot be moved in', shOpts, () => {
    const home = newHome();
    const site = path.join(home, '.bracify', 'sites', 'p1');
    fs.mkdirSync(path.join(site, 'app'), { recursive: true });
    fs.writeFileSync(path.join(site, 'app', 'index.html'), 'OLD');
    const r = runSh(scripts.swapApp('p1'), { HOME: slash(home) }); // no app.new: the second mv fails
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(fs.readFileSync(path.join(site, 'app', 'index.html'), 'utf8'), 'OLD', 'the running app is still there');
    fs.mkdirSync(path.join(site, 'app.new'));
    fs.writeFileSync(path.join(site, 'app.new', 'index.html'), 'NEW');
    const ok = runSh(scripts.swapApp('p1'), { HOME: slash(home) });
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.strictEqual(fs.readFileSync(path.join(site, 'app', 'index.html'), 'utf8'), 'NEW');
    assert.strictEqual(fs.readFileSync(path.join(site, 'app.old', 'index.html'), 'utf8'), 'OLD');
});

test('#105 placeData never overwrites an existing data.db', shOpts, () => {
    const home = newHome();
    const d = path.join(home, '.bracify', 'sites', 'p1', 'data');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'data.db.new'), 'UPLOADED');
    let r = runSh(scripts.placeData('p1'), { HOME: slash(home) });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(fs.readFileSync(path.join(d, 'data.db'), 'utf8'), 'UPLOADED');
    assert.ok(!fs.existsSync(path.join(d, 'data.db.new')));
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(d, 'data.db')).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(d, 'data.db.new'), 'SECOND');
    r = runSh(scripts.placeData('p1'), { HOME: slash(home) });
    assert.strictEqual(r.status, 0);
    assert.strictEqual(fs.readFileSync(path.join(d, 'data.db'), 'utf8'), 'UPLOADED', 'kept');
    assert.ok(!fs.existsSync(path.join(d, 'data.db.new')));
});

test('#105 pruneEngines removes only unused 12-hex engine folders', shOpts, () => {
    const home = newHome();
    const e = path.join(home, '.bracify', 'engine');
    for (const name of ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc', 'dddddddddddd.new', 'notahexname12', 'abc123']) fs.mkdirSync(path.join(e, name), { recursive: true });
    const site = path.join(home, '.bracify', 'sites', 'p1');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'run.sh'), 'node "/h/.bracify/engine/aaaaaaaaaaaa/start.cjs" app\n');
    const r = runSh(scripts.pruneEngines('cccccccccccc'), { HOME: slash(home) });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(fs.readdirSync(e).sort(), ['aaaaaaaaaaaa', 'abc123', 'cccccccccccc', 'dddddddddddd.new', 'notahexname12']);
});

test('#105 setupDirs makes the site folders private; run.sh and start use umask 077', shOpts, () => {
    const home = newHome();
    const r = runSh(scripts.setupDirs('p1'), { HOME: slash(home) });
    assert.strictEqual(r.status, 0, r.stderr);
    for (const p of ['.bracify', '.bracify/sites', '.bracify/sites/p1', '.bracify/sites/p1/data']) {
        assert.ok(fs.statSync(path.join(home, p)).isDirectory(), p);
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(home, p)).mode & 0o777, 0o700, p);
    }
    assert.match(scripts.runScript('p1', 8080, { nodePath: 'node', engineDir: '/e', domain: '' }), /^umask 077$/m);
    assert.match(scripts.startOrRestart('p1'), /^umask 077$/m);
});

test('#105 portCheck prints free for a port nothing listens on', shOpts, () => {
    const home = newHome();
    const r = runSh(scripts.portCheck('p1', 59871), { HOME: slash(home) });
    assert.strictEqual(r.stdout.trim(), 'free');
});

test('#105 the new scripts are valid sh', shOpts, () => {
    for (const s of [scripts.portCheck('p1', 8080), scripts.verify(8080, 'p1'), scripts.caddyApply('p1'), scripts.caddyRemoveSite('p1'),
        scripts.caddyReload(), scripts.setupDirs('p1'), scripts.placeData('p1'), scripts.pruneEngines('abcdef012345'), scripts.installEngine('abcdef012345'),
        scripts.installNode('x86_64'), scripts.caddyInstall('x86_64'), scripts.swapApp('p1'), scripts.startOrRestart('p1'),
        scripts.crontabEnsure([LINE, '@reboot x # bracify:svc:caddy'])]) assert.ok(syntaxOk(s), s.slice(0, 80));
});

test('#105 script content: kill guard, private npm cache, Caddy kept inside ~/.bracify, timeouts', () => {
    const st = scripts.startOrRestart('p1');
    assert.ok(st.includes('alive "$S/run.pid" "$S/run.sh"') && st.includes('alive "$S/node.pid" start.cjs "$S/app"'), 'full paths are matched');
    const ie = scripts.installEngine('abcdef012345');
    assert.ok(ie.includes('npm_config_cache="$HOME/.bracify/npm-cache"') && ie.includes('npm_config_update_notifier=false') && ie.includes('npm_config_fund=false'));
    assert.ok(/timeout/.test(ie) && /timeout/.test(scripts.installNode('x86_64')) && /timeout/.test(scripts.caddyInstall('x86_64')), 'long steps use timeout when it exists');
    for (const s of [scripts.caddyReload(), scripts.caddyApply('p1'), scripts.caddyRemoveSite('p1')]) {
        assert.ok(s.includes('XDG_DATA_HOME') && s.includes('XDG_CONFIG_HOME'));
    }
    assert.ok(scripts.caddyApply('p1').includes('XDG_DATA_HOME="$HOME/.bracify/caddy/data"'));
    assert.ok(/XDG_DATA_HOME="\$CD\/data"/.test(scripts.caddyReload()), 'the Caddy loop itself exports it');
    assert.ok(scripts.CADDYFILE.includes('skip_install_trust') && scripts.CADDYFILE.includes('import sites/*.caddy'));
    const ca = scripts.caddyApply('p1');
    assert.ok(ca.includes('validate --config') && ca.includes('--adapter caddyfile') && ca.includes('sites/p1.caddy') && ca.includes('"$F.new"') && ca.includes('.bak'));
    assert.ok(scripts.verify(8123, 'p1').includes('node.pid'), "verify also checks the site's own node");
});

// ---------------------------------------------------------------------------------------------
// publisher with the fake transport
// ---------------------------------------------------------------------------------------------
const PW = 'PWMARKER-r1';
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
const run = async ({ fakeOpts = {}, target = {}, auth = { password: PW } } = {}) => {
    const fake = createFakeSsh({ password: PW, ...fakeOpts });
    const logs = [];
    let result; let error;
    try {
        result = await publisher.publish({
            target: { host: '203.0.113.10', port: 22, user: 'ubuntu', domain: '', ...target }, auth, projectPath: await makeProject(), projectId: 'p1',
            log: (l) => logs.push(l), transport: fake.transport, keyStore: createKeyStore(), enginePath: ENGINE_DIR
        });
    } catch (e) { error = e; }
    return { fake, logs, result, error };
};
const idx = (fake, pred) => fake.events.findIndex(pred);
const exec = (re) => (e) => e.type === 'exec' && re.test(e.cmd + '\n' + (e.stdin || ''));

test('#105 a crontab problem is a warning, not a failed publish', async () => {
    for (const code of [3, 4]) {
        const r = await run({ fakeOpts: { rules: [{ match: /crontab -l/, result: { code, stderr: 'The current crontab could not be read (boom)\n' } }] } });
        assert.ifError(r.error);
        assert.ok(r.logs.some(l => /Warning.*boom/.test(l) && /reboot/.test(l)), JSON.stringify(r.logs));
        assert.ok(r.fake.actionExecs().some(e => /run\.sh/.test(e.cmd) && /nohup|setsid/.test(e.cmd)), 'site is running');
    }
});

test('#105 private folders are prepared right after the diagnosis and before any upload', async () => {
    const r = await run();
    assert.ifError(r.error);
    const setup = idx(r.fake, exec(/umask 077[\s\S]*chmod 700/));
    assert.ok(setup > idx(r.fake, (e) => r.fake.isDiagnose(e)), 'after diagnosis');
    assert.ok(setup < idx(r.fake, e => e.type === 'put'), 'before the first upload');
    assert.ok(r.fake.actionExecs().some(e => /data\.db\.new/.test(e.cmd) && /ln /.test(e.cmd)), 'the snapshot is placed without clobbering');
    assert.ok(!r.fake.actionExecs().some(e => /mv -f [^\n]*data\.db\.new/.test(e.cmd)));
    assert.ok(r.fake.writes().find(w => /run\.sh/.test(w.remote)).content.includes('umask 077'));
});

test('#105 a stored port held by another program is dropped and the search starts at 8080', async () => {
    const r = await run({ fakeOpts: { rules: [{ match: 'PORTCHECK', result: { stdout: 'used\n' } }] }, target: { appPort: 8090 } });
    assert.ifError(r.error);
    assert.strictEqual(r.result.appPort, 8080);
    assert.ok(r.logs.some(l => /8090/.test(l) && /another program/.test(l)));
    assert.ok(r.fake.actionExecs().some(e => /createServer/.test(e.cmd)), 'probed again');
});

test("#105 a stored port held by this site itself is kept; verify also checks the site's node", async () => {
    const r = await run({ fakeOpts: { rules: [{ match: 'PORTCHECK', result: { stdout: 'own\n' } }] }, target: { appPort: 8090 } });
    assert.ifError(r.error);
    assert.strictEqual(r.result.appPort, 8090);
    assert.ok(r.fake.actionExecs().some(e => /127\.0\.0\.1:8090/.test(e.cmd) && /node\.pid/.test(e.cmd)));
});

test('#105 Caddy: the candidate site is validated before it is used; a rejected one stops before the reload', async () => {
    const ok = await run({ fakeOpts: { diagnose: { UID: '0' } }, target: { user: 'root', domain: 'example.com' } });
    assert.ifError(ok.error);
    const f = ok.fake;
    const write = idx(f, e => e.type === 'write' && /sites\/p1\.caddy\.new$/.test(e.remote));
    const validate = idx(f, exec(/validate --config/));
    const reload = idx(f, exec(/caddy\.log/));
    assert.ok(write >= 0 && validate > write && reload > validate, `${write} < ${validate} < ${reload}`);
    assert.ok(f.writes().some(w => /Caddyfile$/.test(w.remote) && w.content.includes('skip_install_trust')));
    assert.ok(f.writes().some(w => /sites\/p1\/domain$/.test(w.remote)), 'remembers the site has a domain');

    const bad = await run({
        fakeOpts: { diagnose: { UID: '0' }, rules: [{ match: 'validate --config', result: { code: 1, stderr: 'ambiguous site definition: example.com\n' } }] },
        target: { user: 'root', domain: 'example.com' }
    });
    assert.ok(bad.error && bad.error.userSafe, 'fails with a user message');
    assert.match(bad.error.message, /example\.com/);
    assert.ok(bad.logs.some(l => /ambiguous site definition/.test(l)));
    assert.ok(!bad.fake.actionExecs().some(e => /caddy\.log/.test(e.cmd)), 'Caddy is not reloaded with a rejected file');
    assert.ok(bad.fake.conns.every(c => c.closed));
});

test('#105 switching from a domain to no domain removes the Caddy site and says it is plain HTTP now', async () => {
    const r = await run({ fakeOpts: { existing: [/\.bracify\/sites\/p1\/domain$/] } });
    assert.ifError(r.error);
    assert.ok(r.fake.actionExecs().some(e => /caddy/.test(e.cmd) && /sites\/p1\.caddy/.test(e.cmd) && /rm -f/.test(e.cmd)), 'the stale site file is removed');
    assert.ok(r.logs.some(l => /plain HTTP/.test(l) && /8080/.test(l)));
    assert.strictEqual(r.result.url, 'http://203.0.113.10:8080/');
});

test('#105 after a successful publish, unused engine folders are removed', async () => {
    const r = await run();
    assert.ifError(r.error);
    const prune = idx(r.fake, (e) => e.type === 'exec' && /rm -rf "\$d"/.test(e.cmd));
    assert.ok(prune > idx(r.fake, exec(/127\.0\.0\.1:8080/)), 'after the site answered');
});

test('#105 snapshotDb copes with a busy database file (busyTimeout set)', () => {
    const src = fs.readFileSync(path.join(ENGINE_DIR, 'server/publish/publisher.cjs'), 'utf8');
    assert.match(src, /configure\('busyTimeout', 5000\)/);
});

test('#105 withTimeout fails on timeout and when the connection closes first', async () => {
    await assert.rejects(sshMod.withTimeout(new Promise(() => { }), 30, 'put', null), (e) => e.userSafe === true);
    await assert.rejects(sshMod.withTimeout(new Promise(() => { }), 5000, 'put', Promise.resolve()), (e) => e.userSafe === true && /lost/.test(e.message));
    assert.strictEqual(await sshMod.withTimeout(Promise.resolve(7), 50, 'x', new Promise(() => { })), 7);
});

test('#105 studio-key never overwrites an existing key and creates new ones with the wx flag', () => {
    const src = fs.readFileSync(path.join(ENGINE_DIR, 'server/publish/studio-key.cjs'), 'utf8');
    assert.match(src, /flag: 'wx'/);
    const studioKey = require('../../server/publish/studio-key.cjs');
    const home = fs.mkdtempSync(path.join(tmp, 'sk-'));
    const a = studioKey.ensureKey({ home });
    assert.strictEqual(studioKey.ensureKey({ home }).privateKey, a.privateKey);
});

// ---------------------------------------------------------------------------------------------
// Studio: same server rules, deadline, queue
// ---------------------------------------------------------------------------------------------
let studioDir, server, base, ready = null, tmpRoot;
const post = (url, fields = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
const copyDir = (src, dest) => { fs.mkdirSync(dest, { recursive: true }); for (const e of fs.readdirSync(src, { withFileTypes: true })) { const s = path.join(src, e.name), d = path.join(dest, e.name); if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d); } };
const setup = () => ready || (ready = (async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pubreview-'));
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
})());
after(async () => {
    if (!ready) return;
    if (server && server.studioData) delete server.studioData.publishImpl;
    try { await server.stop(); } catch { /* ignore */ }
    for (let i = 0; i < 10; i++) { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); return; } catch { await sleep(300); } }
});
const addProject = async (id) => {
    const dir = path.join(tmpRoot, 'proj-' + id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    await registerProject(server, { id, name: id, path: dir, port: '0', status: 'stopped' });
};
const record = async (id) => (await db.find('projects', { id }))[0];
const src = (id) => server.studioData.fetch(`_sys/studio/publish.json?project=${id}`);
const logLines = (s) => ((s && s.job && s.job.log) || []).map(l => l.line);
const impl = (fn) => { server.studioData.publishImpl = fn; };
const F = { host: 'srv.example.org', port: '22', user: 'deploy', password: 'STUDIOPW-1' };
const waitDone = (id) => until(async () => { const v = await src(id); return v && v.job && v.job.status !== 'running' ? v : null; });

test('#105 stored fingerprint and app port apply only to the same host, port AND user', async () => {
    await setup(); await addProject('u');
    const calls = [];
    impl(async (o) => { calls.push(o); return { fingerprint: 'SHA256:FPU', appPort: 8123, url: 'http://srv.example.org:8123/' }; });
    await post('/_sys/studio/publish?project=u', F);
    await waitDone('u');
    await post('/_sys/studio/publish?project=u', { ...F, password: '' });
    await until(() => calls.length === 2);
    assert.strictEqual(calls[1].target.fingerprint, 'SHA256:FPU', 'same user: stored values');
    assert.strictEqual(String(calls[1].target.appPort), '8123');
    await waitDone('u');
    await post('/_sys/studio/publish?project=u', { ...F, user: 'other' });
    await until(() => calls.length === 3);
    assert.ok(!calls[2].target.fingerprint, 'different user: no stored fingerprint');
    assert.ok(!calls[2].target.appPort, 'different user: no stored port');
});

test("#105 a failed first publish to a new server resets the old server's port, url and time", async () => {
    await setup(); await addProject('r');
    impl(async () => ({ fingerprint: 'SHA256:FPA', appPort: 8111, url: 'http://srv.example.org:8111/' }));
    await post('/_sys/studio/publish?project=r', F);
    await waitDone('r');
    assert.strictEqual(String((await record('r')).publish_app_port), '8111');
    const calls = [];
    impl(async (o) => { calls.push(o); const e = new UserError('Node failed'); e.fingerprint = 'SHA256:FPB'; throw e; });
    await post('/_sys/studio/publish?project=r', { ...F, host: 'new.example.org' });
    await until(() => calls.length === 1);
    await waitDone('r');
    await sleep(100);
    assert.ok(!calls[0].target.fingerprint && !calls[0].target.appPort, 'nothing of the old server is used');
    const rec = await record('r');
    assert.strictEqual(rec.publish_host, 'new.example.org');
    assert.strictEqual(rec.publish_fingerprint, 'SHA256:FPB');
    assert.ok(!rec.publish_app_port && !rec.publish_url && !rec.publish_at, 'old port, url and time are gone');
    const c2 = [];
    impl(async (o) => { c2.push(o); return { fingerprint: 'SHA256:FPC', appPort: 8080, url: 'http://x/' }; });
    await post('/_sys/studio/publish?project=r', { ...F, host: 'third.example.org' });
    await until(() => c2.length === 1);
    assert.ok(!c2[0].target.fingerprint && !c2[0].target.appPort);
});

test('#105 the job deadline fails a stuck job and aborts its signal', async () => {
    await setup(); await addProject('t');
    const saved = server.studioData.publish.deadlineMs;
    server.studioData.publish.deadlineMs = 150;
    let signal;
    impl(async (o) => { signal = o.signal; return new Promise(() => { }); });
    try {
        await post('/_sys/studio/publish?project=t', F);
        const s = await waitDone('t');
        assert.strictEqual(s.job.status, 'failed');
        assert.ok(logLines(s).some(l => /45 minutes/.test(l)));
        assert.strictEqual(signal.aborted, true);
    } finally { server.studioData.publish.deadlineMs = saved; }
});

test('#105 publishes to the same server run one after another; other servers are not held up', async () => {
    await setup(); await addProject('q1'); await addProject('q2'); await addProject('q3');
    let release1;
    const gate = new Promise(r => { release1 = r; });
    const order = [];
    impl(async (o) => {
        order.push(o.projectId);
        if (o.projectId === 'q1') await gate;
        return { fingerprint: 'SHA256:Q', appPort: 8080, url: 'http://x/' };
    });
    await post('/_sys/studio/publish?project=q1', F);
    await until(() => order.includes('q1'));
    await post('/_sys/studio/publish?project=q2', F);
    await post('/_sys/studio/publish?project=q3', { ...F, host: 'elsewhere.example.org' });
    await until(() => order.includes('q3'));
    await sleep(150);
    assert.ok(!order.includes('q2'), 'q2 waits for q1');
    const s2 = await src('q2');
    assert.strictEqual(s2.job.status, 'running');
    assert.ok(logLines(s2).some(l => /Waiting for another publish to the same server to finish/.test(l)));
    release1();
    await until(() => order.includes('q2'));
    assert.strictEqual((await waitDone('q2')).job.status, 'done');
});

test('#105 publish.html lets long tokens wrap (fingerprint, URL, key path)', () => {
    const html = i18n.page(fs.readFileSync(path.join(STUDIO_SRC, 'publish.html'), 'utf8')); // with the texts of the screen (#128)
    for (const marker of ['{publish.target.fingerprint}', '{publish.target.url}', '{publish.keyPath}']) {
        const at = html.indexOf(marker);
        assert.ok(at > 0, marker);
        const para = html.slice(html.lastIndexOf('<p', at), at);
        assert.ok(/overflow-wrap:\s*anywhere/.test(para), marker);
    }
});

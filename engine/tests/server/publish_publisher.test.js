import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #105 part 2: orchestration of engine/server/publish/publisher.cjs against a FAKE transport
// (engine/tests/helpers/fake-ssh.cjs; read its header comment for the exact command contract the fake understands).
//
// Interface assumed:
//   publisher.publish({ target, auth, projectPath, projectId, log, transport, keyStore, enginePath }) -> Promise<result>
//     target   = { host, port, user, domain, fingerprint?, appPort? }   (already validated; fingerprint/appPort = stored values)
//     auth     = { password?, privateKey?, passphrase? }                (all optional on an update)
//     log      = (line: string) => void                                  (one short plain-words line per step)
//     transport= { connect(opts) } with the shape of ssh.cjs connect()   (see the fake)
//     keyStore = { ensureKey() -> { privateKey, publicKey } }            (studio-key.cjs has the same ensureKey)
//     enginePath = the engine/ directory to upload
//     result   = { fingerprint, appPort, url, keyInstalled: true }
//   Errors are Error objects with userSafe === true for every refusal / failure the user can act on.
//   Connections: first publish (no target.fingerprint) connects with the given password / pasted key and
//   knownFingerprint undefined; with a stored fingerprint it connects with Studio's key first and passes
//   knownFingerprint; if that is rejected and a password / key was given, it connects again with that.
//   The publisher itself refuses when conn.fingerprint !== target.fingerprint (before running anything).
//   Remote work goes through conn.exec / put / writeFile / mkdirp only. Project and engine files are uploaded
//   one by one with put(local, remote): remote paths end `.bracify/sites/<id>/app.new/<relative path>` for the
//   project and `.bracify/engine/<dir>/<relative path>` for the engine. The local DB snapshot is put to
//   `.bracify/sites/<id>/data/data.db` (possibly with a temporary suffix).

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { createFakeSsh, createKeyStore, STUDIO_PRIVATE, STUDIO_PUBLIC_BLOB } = require('../helpers/fake-ssh.cjs');
const publisher = require('../../server/publish/publisher.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, '../..');

const PW = 'PASSWORDMARKER-Zq81';
const PRIV = '-----BEGIN OPENSSH PRIVATE KEY-----\nPASTEDPRIVATEKEYMARKER-77b3\n-----END OPENSSH PRIVATE KEY-----\n';
const PASSPHRASE = 'PASSPHRASEMARKER-k29x';
const SECRETS = [PW, 'PASTEDPRIVATEKEYMARKER-77b3', PASSPHRASE, 'STUDIOPRIVATEKEYMARKER7c1f'];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pub-pub-'));
process.on('exit', () => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });

const createDb = (file) => new Promise((resolve, reject) => {
    const d = new sqlite3.Database(file, (e) => {
        if (e) return reject(e);
        d.serialize(() => {
            d.run('CREATE TABLE notes (id TEXT, body TEXT)');
            d.run("INSERT INTO notes VALUES ('1', 'DATAMARKER-local-row')");
            d.close((e2) => e2 ? reject(e2) : resolve());
        });
    });
});

const UP_ID1 = 'AAAAAAAAAAAAAAAAAAAAAA', UP_ID2 = 'BBBBBBBBBBBBBBBBBBBBBB', UP_BYTES1 = 'UPLOADMARKER-one';
let projN = 0;
const makeProject = async ({ withDb = true, secrets = false, uploads = false } = {}) => {
    const dir = path.join(tmpRoot, `proj${projN++}`);
    const w = (rel, content = 'x') => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
    w('index.html', '<html><body>hi</body></html>');
    w('_parts/layout.html', '<div>layout</div>');
    w('css/app.css', 'body{}');
    w('.hidden/secret.txt', 'SECRET');
    w('.env', 'TOKEN=1');
    w('.git/config', 'x');
    w('node_modules/m/index.js', 'module.exports=1');
    w('sub/node_modules/m/index.js', 'module.exports=1');
    w('_sys/settings.json', '{"version":1}');
    // #108: the mail password travels with the settings (the server needs it to send mail); only when the file exists
    if (secrets) w('_sys/secrets.json', '{"version":1,"smtpPassword":"MAILPASSWORDMARKER-5d1e"}');
    w('_sys/data/items.json', '[{"id":"a"}]');
    w('_sys/data/notes.json', '[]');
    w('_sys/other.txt', 'not part of the site');
    w('_sys/data.db-wal', 'wal');
    w('_sys/data.db-shm', 'shm');
    // #107: uploaded files: <id> + <id>.json, a temp file of a send in progress, and a folder (never sent)
    if (uploads) {
        w(`_sys/uploads/${UP_ID1}`, UP_BYTES1);
        w(`_sys/uploads/${UP_ID1}.json`, '{"version":1,"name":"a.png"}');
        w(`_sys/uploads/${UP_ID2}`, 'UPLOADMARKER-two');
        w(`_sys/uploads/${UP_ID2}.json`, '{"version":1,"name":"b.pdf"}');
        w('_sys/uploads/.tmp-halfwritten', 'TMPMARKER');
        w('_sys/uploads/sub/nested.txt', 'NESTEDMARKER');
    }
    // #112: the members of the preview (never sent)
    w('_sys/members/accounts.db', 'MEMBERSMARKER');
    w('_sys/members/.gitignore', '*');
    if (withDb) await createDb(path.join(dir, '_sys', 'data.db'));
    return dir;
};

const baseTarget = (over = {}) => ({ host: '203.0.113.10', port: 22, user: 'ubuntu', domain: '', ...over });

// run publish against a fake; returns { fake, logs, result, error }
const run = async ({ fakeOpts = {}, target = baseTarget(), auth = { password: PW }, projectId = 'p1', project, keyStore = createKeyStore() } = {}) => {
    const fake = createFakeSsh({ password: PW, ...fakeOpts });
    const logs = [];
    const projectPath = project || await makeProject();
    let result; let error;
    try {
        result = await publisher.publish({
            target, auth, projectPath, projectId, log: (l) => logs.push(l),
            transport: fake.transport, keyStore, enginePath: ENGINE_DIR
        });
    } catch (e) { error = e; }
    return { fake, logs, result, error, projectPath };
};

const appRel = (e, id = 'p1') => { const m = e.remote.replace(/\\/g, '/').match(new RegExp(`\\.bracify/sites/${id}/app\\.new/(.+)$`)); return m ? m[1] : null; };
const appUploads = (fake, id) => fake.puts().map(e => appRel(e, id)).filter(Boolean).sort();
const enginePuts = (fake) => fake.puts().filter(e => /\.bracify\/engine\//.test(e.remote.replace(/\\/g, '/')));
const dataPuts = (fake, id = 'p1') => fake.puts().filter(e => new RegExp(`\\.bracify/sites/${id}/data/data\\.db`).test(e.remote.replace(/\\/g, '/')));
const idxOf = (fake, pred) => fake.events.findIndex(pred);
const lastIdxOf = (fake, pred) => { for (let i = fake.events.length - 1; i >= 0; i--) if (pred(fake.events[i])) return i; return -1; };
const isExec = (re) => (e) => e.type === 'exec' && re.test(e.cmd + '\n' + (e.stdin || ''));
const allText = (fake) => fake.texts().join('\n=====\n');
const publicKeyMentions = (fake) => fake.texts().filter(t => t.includes(STUDIO_PUBLIC_BLOB) && t.includes('authorized_keys')).length;

const EXPECTED_APP_FILES = ['_parts/layout.html', '_sys/data/items.json', '_sys/data/notes.json', '_sys/settings.json', 'css/app.css', 'index.html'];

// ---------------------------------------------------------------------------------------------
// first publish with a password
// ---------------------------------------------------------------------------------------------
test('#105 first publish with a password', async (t) => {
    const r = await run({ fakeOpts: { diagnose: { NODE: '' } } });
    assert.ifError(r.error);
    const { fake, result, logs } = r;

    await t.test('connects with the password, no known fingerprint, with the given user and port', () => {
        assert.strictEqual(fake.connects[0].password, PW);
        assert.strictEqual(fake.connects[0].host, '203.0.113.10');
        assert.strictEqual(fake.connects[0].username, 'ubuntu');
        assert.strictEqual(fake.connects[0].port, 22);
        assert.ok(!fake.connects[0].knownFingerprint);
    });

    await t.test("Studio's public key is appended to authorized_keys exactly once", () => {
        assert.strictEqual(publicKeyMentions(fake), 1);
        assert.ok(allText(fake).includes('authorized_keys'));
    });

    await t.test('Node is installed because diagnose reported none, before the engine is installed', () => {
        const nodeInstall = idxOf(fake, isExec(/nodejs\.org/));
        const npm = idxOf(fake, isExec(/npm install/));
        assert.ok(nodeInstall >= 0, 'node install command');
        assert.ok(npm > nodeInstall, 'npm install after node install');
        assert.ok(fake.actionExecs().some(e => /\.bracify\/node/.test(e.cmd)), 'node goes to ~/.bracify/node');
    });

    await t.test('engine is uploaded (no tests), then npm install runs after the upload', () => {
        const puts = enginePuts(fake).map(e => e.remote.replace(/\\/g, '/'));
        assert.ok(puts.some(p => /\/package\.json$/.test(p)), 'package.json');
        assert.ok(puts.some(p => /\/start\.cjs$/.test(p)), 'start.cjs');
        assert.ok(puts.some(p => /\/server\/index\.cjs$/.test(p)), 'server/index.cjs');
        assert.ok(puts.some(p => /\/lib\/engine\.cjs$/.test(p)), 'lib/engine.cjs');
        assert.ok(!puts.some(p => /\/tests\/|node_modules/.test(p)), 'no tests or node_modules');
        assert.ok(lastIdxOf(fake, e => e.type === 'put' && /\.bracify\/engine\//.test(e.remote)) < idxOf(fake, isExec(/npm install/)), 'upload before npm install');
    });

    await t.test('project files: only the documented set, no data.db, node_modules, dot entries or other _sys files', () => {
        assert.deepStrictEqual(appUploads(fake, 'p1'), EXPECTED_APP_FILES);
        const remotes = fake.puts().map(e => e.remote.replace(/\\/g, '/'));
        assert.ok(!remotes.some(p => /\/app\.new\/.*data\.db/.test(p)), 'no data.db in the app');
        assert.ok(!remotes.some(p => /\/members(?:\/|$)|accounts\.db/.test(p)) && !fake.puts().some(e => Buffer.isBuffer(e.content) && e.content.includes('MEMBERSMARKER')), 'the members of the preview stay here, the first time too');
        for (const name of ['members.cjs', 'member-routes.cjs', 'member-part.html', 'member-page.html']) assert.ok(remotes.some(p => p.endsWith(`/server/${name}`)), name);
    });

    await t.test('the local database is uploaded as a consistent snapshot because the server has none', () => {
        const d = dataPuts(fake);
        assert.ok(d.length >= 1, 'data.db upload');
        const up = d[0];
        assert.ok(Buffer.isBuffer(up.content), 'content captured');
        assert.strictEqual(up.content.subarray(0, 15).toString('latin1'), 'SQLite format 3', 'a real SQLite file');
        assert.ok(up.content.includes(Buffer.from('DATAMARKER-local-row')), 'carries the local rows');
        assert.notStrictEqual(path.resolve(up.local), path.resolve(r.projectPath, '_sys', 'data.db'), 'a snapshot, not the live file');
    });

    await t.test('app port 8080 is chosen and used in the URL; the result carries the fingerprint', () => {
        assert.strictEqual(result.appPort, 8080);
        assert.strictEqual(result.url, 'http://203.0.113.10:8080/');
        assert.strictEqual(result.fingerprint, fake.fingerprint);
        assert.strictEqual(result.keyInstalled, true);
        assert.ok(/PORT=['"]?8080/.test(allText(fake)), 'run.sh gets PORT=8080');
        assert.ok(allText(fake).includes('BRACIFY_DATA_DIR'), 'run.sh sets the data dir');
    });

    await t.test('the site is started detached, then verified on loopback; no HTTPS pieces without a domain', () => {
        const start = idxOf(fake, isExec(/run\.sh/) );
        const detached = fake.events.findIndex((e, i) => e.type === 'exec' && /run\.sh/.test(e.cmd) && /nohup|setsid/.test(e.cmd));
        assert.ok(detached >= 0, 'loop started with nohup/setsid');
        assert.ok(start >= 0);
        const verify = lastIdxOf(fake, isExec(/127\.0\.0\.1:8080/));
        assert.ok(verify > detached, 'verification after start');
        assert.ok(!fake.actionExecs().some(e => /caddy/i.test(e.cmd + (e.stdin || ''))), 'no Caddy without a domain');
        assert.ok(!/BRACIFY_TRUST_PROXY=['"]?1/.test(allText(fake)), 'no proxy trust without a domain');
        assert.ok(allText(fake).includes('@reboot') && allText(fake).includes('bracify:site:p1'), 'crontab @reboot line with marker');
    });

    await t.test('the log is a list of non-empty plain-word lines', () => {
        assert.ok(logs.length >= 5, `several steps are logged (${logs.length})`);
        for (const l of logs) {
            assert.strictEqual(typeof l, 'string');
            assert.ok(l.trim().length >= 3, JSON.stringify(l));
            assert.ok(!/undefined|\[object|NaN|\x1b/.test(l), JSON.stringify(l));
        }
    });

    await t.test('no secret appears in the log or in anything sent to the server', () => {
        const blob = logs.join('\n') + '\n' + allText(fake) + '\n' + JSON.stringify(fake.connects.map(c => ({ ...c, password: undefined, privateKey: undefined, passphrase: undefined })));
        for (const s of SECRETS) assert.ok(!blob.includes(s), `leaked: ${s}`);
    });

    await t.test('the connection is closed at the end', () => {
        assert.ok(fake.conns.every(c => c.closed));
    });
});

test('#105 Node is not installed when diagnose reports a version Bracify runs on; it is otherwise', async (t) => {
    await t.test('20.19 or later, 22.12 or later, 24 or later: no install', async () => {
        for (const NODE of ['v20.19.0', 'v20.20.0', 'v22.12.0', 'v22.24.0', 'v24.0.0', 'v25.1.0']) {
            const r = await run({ fakeOpts: { diagnose: { NODE } } });
            assert.ifError(r.error);
            assert.ok(!r.fake.actionExecs().some(e => /nodejs\.org/.test(e.cmd)), NODE);
        }
    });
    await t.test('any other version: install', async () => {
        for (const NODE of ['v18.19.0', 'v19.9.0', 'v8.0.0', 'v20.0.0', 'v20.18.3', 'v21.7.3', 'v22.4.1', 'v22.11.0', 'v23.11.0']) {
            const r = await run({ fakeOpts: { diagnose: { NODE } } });
            assert.ifError(r.error);
            assert.ok(r.fake.actionExecs().some(e => /nodejs\.org/.test(e.cmd)), NODE);
        }
    });
    await t.test('run.sh uses the installed node when Studio installed it', async () => {
        const r = await run({ fakeOpts: { diagnose: { NODE: '' } } });
        assert.ok(/\.bracify\/node\/bin\/node/.test(r.fake.texts().filter(x => /run\.sh/.test(x) && /PORT=/.test(x)).join('\n')), 'chosen node path in run.sh');
    });
});

test('#105 the app port is the first free one from 8080', async () => {
    const r = await run({ fakeOpts: { busyPorts: [8080, 8081] } });
    assert.ifError(r.error);
    assert.strictEqual(r.result.appPort, 8082);
    assert.strictEqual(r.result.url, 'http://203.0.113.10:8082/');
    assert.ok(/PORT=['"]?8082/.test(allText(r.fake)));
});

test('#105 no local database: nothing is uploaded as data', async () => {
    const r = await run({ project: await makeProject({ withDb: false }) });
    assert.ifError(r.error);
    assert.strictEqual(dataPuts(r.fake).length, 0);
    assert.deepStrictEqual(appUploads(r.fake, 'p1'), EXPECTED_APP_FILES);
});

test('#105 the local live database is never uploaded when the server already has data', async () => {
    const r = await run({ fakeOpts: { existing: [/\.bracify\/sites\/p1\/data\/data\.db$/] }, project: await makeProject() });
    assert.ifError(r.error);
    assert.strictEqual(dataPuts(r.fake).length, 0, 'remote data.db exists');
    assert.ok(!r.fake.puts().some(e => /data\.db/.test(e.remote)), 'no data.db anywhere');
});

// ---------------------------------------------------------------------------------------------
// update path
// ---------------------------------------------------------------------------------------------
test('#105 update: stored fingerprint + Studio key, no password', async (t) => {
    const keyStore = createKeyStore();
    const fp = 'SHA256:STOREDFPaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const r = await run({
        keyStore,
        fakeOpts: {
            fingerprint: fp, studioKeyAuthorized: true, runPidAlive: true,
            existing: [/\.bracify\/engine\/[0-9a-f]{12}(\/.*)?$/, /\.bracify\/sites\/p1\/data\/data\.db$/]
        },
        target: baseTarget({ fingerprint: fp, appPort: 8090 }),
        auth: {}
    });
    assert.ifError(r.error);
    const { fake, result } = r;

    await t.test('connects with the Studio key and passes the stored fingerprint', () => {
        assert.strictEqual(fake.connects[0].privateKey, STUDIO_PRIVATE);
        assert.ok(!fake.connects[0].password);
        assert.strictEqual(fake.connects[0].knownFingerprint, fp);
        assert.strictEqual(fake.connects.length, 1);
    });
    await t.test('no data upload, the key is not added again, the engine is not uploaded again', () => {
        assert.strictEqual(dataPuts(fake).length, 0);
        assert.strictEqual(publicKeyMentions(fake), 0);
        assert.strictEqual(enginePuts(fake).length, 0);
        assert.ok(!fake.actionExecs().some(e => /nodejs\.org/.test(e.cmd)), 'node present');
    });
    await t.test('the stored app port is reused without probing', () => {
        assert.strictEqual(result.appPort, 8090);
        assert.strictEqual(result.url, 'http://203.0.113.10:8090/');
        assert.ok(!fake.actionExecs().some(e => /createServer|\.listen\(/.test(e.cmd)), 'no port probe');
        assert.ok(/PORT=['"]?8090/.test(allText(fake)));
    });
    await t.test('the new app replaces the old and the running site is restarted', () => {
        assert.deepStrictEqual(appUploads(fake, 'p1'), EXPECTED_APP_FILES);
        const lastPut = lastIdxOf(fake, e => e.type === 'put');
        const swap = fake.events.findIndex((e, i) => i > lastPut && e.type === 'exec' && /app\.new/.test(e.cmd) && /app\.old|mv /.test(e.cmd));
        assert.ok(swap > lastPut, 'swap after all uploads');
        const restart = fake.events.findIndex((e, i) => i > swap && e.type === 'exec' && /node\.pid/.test(e.cmd) && /kill/.test(e.cmd));
        assert.ok(restart > swap, 'restart (kill node.pid so the loop starts the new app) after the swap');
        assert.ok(lastIdxOf(fake, isExec(/127\.0\.0\.1:8090/)) > restart, 'verified after restart');
    });
    await t.test('the fingerprint is returned unchanged', () => {
        assert.strictEqual(result.fingerprint, fp);
    });
    await t.test('no secrets anywhere (the Studio private key is only used for the login)', () => {
        const blob = r.logs.join('\n') + allText(fake);
        for (const s of SECRETS) assert.ok(!blob.includes(s), s);
    });
});

test('#105 update when the same engine hash exists but the site loop is not running: the loop is started', async () => {
    const fp = 'SHA256:STOREDFPbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const r = await run({
        fakeOpts: { fingerprint: fp, studioKeyAuthorized: true, runPidAlive: false, existing: [/\.bracify\/engine\/[0-9a-f]{12}(\/.*)?$/, /\.bracify\/sites\/p1\/data\/data\.db$/] },
        target: baseTarget({ fingerprint: fp, appPort: 8080 }), auth: {}
    });
    assert.ifError(r.error);
    assert.ok(r.fake.actionExecs().some(e => /run\.sh/.test(e.cmd) && /nohup|setsid/.test(e.cmd)));
});

test('#105 two publishes in a row on the same server: the second one logs in with the key the first one installed', async () => {
    const keyStore = createKeyStore();
    const fake = createFakeSsh({ password: PW, diagnose: { NODE: 'v22.12.0' } });
    const project = await makeProject();
    const first = await publisher.publish({ target: baseTarget(), auth: { password: PW }, projectPath: project, projectId: 'p1', log: () => { }, transport: fake.transport, keyStore, enginePath: ENGINE_DIR });
    const n = fake.connects.length;
    const second = await publisher.publish({ target: baseTarget({ fingerprint: first.fingerprint, appPort: first.appPort }), auth: {}, projectPath: project, projectId: 'p1', log: () => { }, transport: fake.transport, keyStore, enginePath: ENGINE_DIR });
    assert.strictEqual(fake.connects[n].privateKey, STUDIO_PRIVATE);
    assert.strictEqual(second.appPort, first.appPort);
    assert.strictEqual(publicKeyMentions(fake), 1, 'added once across both publishes');
});

test('#105 update: when the Studio key is not accepted, the given password is used (and the key is installed again)', async () => {
    const fp = 'SHA256:STOREDFPcccccccccccccccccccccccccccccccccccc';
    const r = await run({ fakeOpts: { fingerprint: fp, studioKeyAuthorized: false }, target: baseTarget({ fingerprint: fp }), auth: { password: PW } });
    assert.ifError(r.error);
    assert.strictEqual(r.fake.connects.length, 2);
    assert.strictEqual(r.fake.connects[0].privateKey, STUDIO_PRIVATE);
    assert.strictEqual(r.fake.connects[1].password, PW);
    assert.strictEqual(r.fake.connects[1].knownFingerprint, fp);
    assert.strictEqual(publicKeyMentions(r.fake), 1);
});

test('#105 update: key not accepted and no password given -> a clear refusal that runs nothing', async () => {
    const fp = 'SHA256:STOREDFPdddddddddddddddddddddddddddddddddddd';
    const r = await run({ fakeOpts: { fingerprint: fp, studioKeyAuthorized: false }, target: baseTarget({ fingerprint: fp }), auth: {} });
    assert.ok(r.error, 'rejects');
    assert.strictEqual(r.error.userSafe, true);
    assert.ok(r.error.message.length > 0);
    assert.strictEqual(r.fake.execs().length, 0);
    assert.strictEqual(r.fake.puts().length, 0);
});

test('#105 first publish with a pasted private key and passphrase uses them and never logs them', async () => {
    const r = await run({
        fakeOpts: { password: undefined, acceptedKeys: [PRIV], diagnose: { NODE: '' } },
        auth: { privateKey: PRIV, passphrase: PASSPHRASE }
    });
    assert.ifError(r.error);
    assert.strictEqual(r.fake.connects[0].privateKey, PRIV);
    assert.strictEqual(r.fake.connects[0].passphrase, PASSPHRASE);
    const blob = r.logs.join('\n') + allText(r.fake);
    for (const s of SECRETS) assert.ok(!blob.includes(s), `leaked: ${s}`);
    assert.strictEqual(publicKeyMentions(r.fake), 1);
});

test('#105 a wrong password is a clear refusal that runs nothing and does not echo the password', async () => {
    const r = await run({ auth: { password: 'WRONGPASSWORDMARKER-5521' } });
    assert.ok(r.error);
    assert.strictEqual(r.error.userSafe, true);
    assert.ok(!String(r.error.message).includes('WRONGPASSWORDMARKER-5521'));
    assert.ok(!r.logs.join('\n').includes('WRONGPASSWORDMARKER-5521'));
    assert.strictEqual(r.fake.execs().length, 0);
});

// ---------------------------------------------------------------------------------------------
// host key
// ---------------------------------------------------------------------------------------------
test('#105 a host key that differs from the stored fingerprint is refused before anything else', async () => {
    const r = await run({
        fakeOpts: { fingerprint: 'SHA256:ATTACKERFPeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', studioKeyAuthorized: true },
        target: baseTarget({ fingerprint: 'SHA256:STOREDFPfffffffffffffffffffffffffffffffffffff' }), auth: { password: PW }
    });
    assert.ok(r.error, 'rejects');
    assert.strictEqual(r.error.userSafe, true);
    assert.ok(/fingerprint|key|鍵|forget/i.test(r.error.message), r.error.message);
    assert.strictEqual(r.fake.execs().length, 0, 'no command ran');
    assert.strictEqual(r.fake.puts().length, 0);
    assert.strictEqual(r.fake.writes().length, 0);
    assert.ok(r.fake.conns.every(c => c.closed), 'connection closed');
    assert.ok(!r.logs.join('\n').includes(PW));
});

// ---------------------------------------------------------------------------------------------
// diagnosis refusals
// ---------------------------------------------------------------------------------------------
const refusals = [
    { name: 'OS is not Linux', diagnose: { OS: 'Darwin' }, message: /Darwin|Linux/ },
    { name: 'unsupported CPU', diagnose: { ARCH: 'armv7l' }, message: /armv7l|x86_64|arm64|aarch64/ },
    { name: 'musl libc', diagnose: { LIBC: 'musl' }, message: /musl/i },
    { name: 'home not writable', diagnose: { HOME_WRITABLE: '0' }, message: /.+/ },
    { name: 'neither curl nor wget', diagnose: { CURL: '', WGET: '' }, message: /curl|wget/i },
    { name: 'no tar', diagnose: { TAR: '' }, message: /tar/i },
    { name: 'a domain with a non-root user', diagnose: { UID: '1000' }, target: { domain: 'example.com' }, message: /root/i },
    { name: 'a domain while port 80 is used by something else', diagnose: { UID: '0', PORT80: 'used' }, target: { domain: 'example.com', user: 'root' }, message: /80/ },
    { name: 'a domain while port 443 is used by something else', diagnose: { UID: '0', PORT443: 'used' }, target: { domain: 'example.com', user: 'root' }, message: /443/ }
];
for (const c of refusals) {
    test(`#105 refuses, changing nothing, when ${c.name}`, async () => {
        const r = await run({ fakeOpts: { diagnose: { NODE: '', ...c.diagnose } }, target: baseTarget(c.target || {}) });
        assert.ok(r.error, 'rejects');
        assert.strictEqual(r.error.userSafe, true, 'a user-readable error');
        assert.ok(c.message.test(r.error.message), r.error.message);
        assert.strictEqual(r.fake.puts().length, 0, 'no uploads');
        assert.strictEqual(r.fake.events.filter(e => e.type === 'mkdirp').length, 0, 'no directories');
        // only the diagnosis (and, before it, adding Studio's key) may have run
        const rest = r.fake.actionExecs().filter(e => !/authorized_keys/.test(e.cmd + (e.stdin || '')));
        assert.deepStrictEqual(rest.map(e => e.cmd), [], 'nothing but diagnosis ran');
        assert.ok(!r.fake.writes().some(w => !/authorized_keys/.test(w.remote)), 'no files written');
        assert.ok(!allTextHas(r, PW));
        assert.ok(r.logs.every(l => typeof l === 'string' && l.trim().length > 0));
    });
}
function allTextHas(r, s) { return (r.logs.join('\n') + r.fake.texts().join('\n') + String(r.error && r.error.message)).includes(s); }

test('#105 a domain with root and free ports is accepted by the diagnosis', async () => {
    const r = await run({ fakeOpts: { diagnose: { UID: '0' } }, target: baseTarget({ user: 'root', domain: 'example.com' }) });
    assert.ifError(r.error);
});

test('#105 missing crontab only warns: the publish continues and no crontab edit is attempted', async () => {
    const r = await run({ fakeOpts: { diagnose: { CRONTAB: '' } } });
    assert.ifError(r.error);
    assert.ok(r.logs.some(l => /crontab|reboot|restart|再起動/i.test(l)), 'a warning line: ' + JSON.stringify(r.logs));
    assert.ok(!r.fake.texts().join('\n').includes('@reboot'), 'no @reboot line written');
    assert.ok(r.fake.actionExecs().some(e => /run\.sh/.test(e.cmd) && /nohup|setsid/.test(e.cmd)), 'site still started');
    assert.strictEqual(r.result.url, 'http://203.0.113.10:8080/');
});

// ---------------------------------------------------------------------------------------------
// domain -> Caddy
// ---------------------------------------------------------------------------------------------
test('#105 a domain as root installs Caddy, writes the site, binds the app to loopback', async (t) => {
    const r2 = await run({ fakeOpts: { diagnose: { UID: '0', NODE: 'v22.12.0' } }, target: baseTarget({ user: 'root', domain: 'example.com' }) });
    assert.ifError(r2.error);
    const { fake, result } = r2;

    await t.test('Caddy is installed from GitHub into ~/.bracify/caddy', () => {
        assert.ok(fake.actionExecs().some(e => /github\.com/.test(e.cmd) && /caddy/i.test(e.cmd) && /\.bracify\/caddy/.test(e.cmd)));
    });
    await t.test('the site proxies the domain to the app on 127.0.0.1', () => {
        const text = allText(fake);
        assert.ok(/example\.com/.test(text));
        assert.ok(/reverse_proxy\s+127\.0\.0\.1:8080/.test(text), 'reverse_proxy line');
        assert.ok(/sites\/p1\.caddy/.test(text), 'per-site file sites/<id>.caddy');
    });
    await t.test('Caddy is (re)loaded or started, and kept across reboots', () => {
        assert.ok(fake.actionExecs().some(e => /caddy/.test(e.cmd) && /(reload|run)/.test(e.cmd)));
        assert.ok(/@reboot/.test(allText(fake)) && /bracify:svc:caddy/.test(allText(fake)) && /bracify:site:p1/.test(allText(fake)), 'crontab entries');
    });
    await t.test('the app listens on loopback and trusts the proxy', () => {
        const runSh = fake.texts().filter(x => /PORT=/.test(x) && /BRACIFY_DATA_DIR/.test(x)).join('\n');
        assert.ok(/BRACIFY_HOST=['"]?127\.0\.0\.1/.test(runSh), 'BRACIFY_HOST');
        assert.ok(/BRACIFY_TRUST_PROXY=['"]?1/.test(runSh), 'BRACIFY_TRUST_PROXY');
    });
    await t.test('the URL is https://<domain>/ and the app port is still reported', () => {
        assert.strictEqual(result.url, 'https://example.com/');
        assert.strictEqual(result.appPort, 8080);
    });
});

// ---------------------------------------------------------------------------------------------
// failures after the diagnosis stop the flow and show the cause
// ---------------------------------------------------------------------------------------------
test('#105 a failing npm install stops the publish, shows the first stderr lines, and publishes nothing', async () => {
    const r = await run({
        fakeOpts: { rules: [{ match: /npm install/, result: { code: 1, stderr: 'npm ERR! network ENOTFOUNDregistry\nnpm ERR! second line\n' } }] }
    });
    assert.ok(r.error, 'rejects');
    assert.strictEqual(r.error.userSafe, true);
    assert.ok(/ENOTFOUNDregistry/.test(r.logs.join('\n') + r.error.message), 'stderr is shown');
    assert.strictEqual(appUploads(r.fake, 'p1').length, 0, 'the app is not uploaded after the failure');
    assert.ok(!r.fake.actionExecs().some(e => /run\.sh/.test(e.cmd) && /nohup|setsid/.test(e.cmd)), 'site not started');
    assert.ok(r.fake.conns.every(c => c.closed), 'connection closed after a failure');
    for (const s of SECRETS) assert.ok(!(r.logs.join('\n') + r.error.message).includes(s));
});

test('#105 a site that never answers on loopback fails the publish (no success URL)', async () => {
    const r = await run({
        fakeOpts: { rules: [{ match: (/127\.0\.0\.1:8080/), result: (cmd) => (/(curl|wget|fetch|http\.get)/.test(cmd) ? { code: 1, stderr: 'connection refused' } : { code: 0 }) }] }
    });
    assert.ok(r.error || !r.result, 'no success');
    if (r.error) assert.strictEqual(r.error.userSafe, true);
});

test('#105 every secret marker is absent from all outputs in a full domain publish as well', async () => {
    const r = await run({
        fakeOpts: { password: undefined, acceptedKeys: [PRIV], diagnose: { UID: '0', NODE: '' } },
        target: baseTarget({ user: 'root', domain: 'example.com' }),
        auth: { privateKey: PRIV, passphrase: PASSPHRASE }
    });
    assert.ifError(r.error);
    const blob = r.logs.join('\n') + allText(r.fake);
    for (const s of SECRETS) assert.ok(!blob.includes(s), s);
});

// ---------------------------------------------------------------------------------------------
// Issue #124: after the verification, the publisher reads the remote protection.json (refused sends)
//   one exec reading ~/.bracify/sites/<id>/data/protection.json (the fake answers unknown commands with code 0 and empty
//   output: empty output means "none"); the result gets `protection` (validated: numbers only, entity names
//   ^[A-Za-z0-9_-]+$, at most 50 entities) and one log line:
//   "Refused sends on the server: N in total, M today" or "No refused sends recorded on the server".
//   Whatever the file holds, the publish never fails because of it.
// ---------------------------------------------------------------------------------------------
const PROT = {
    version: 1, since: '2026-12-01T00:00:00.000Z',
    today: { date: '2026-12-11', rate: 1, honeypot: 1, tooFast: 0, token: 1, cap: 0, size: 0 },
    total: { rate: 5, honeypot: 3, tooFast: 1, token: 2, cap: 1, size: 0 },
    nearCap: { contacts: { count: 8500, cap: 10000, at: '2026-12-10T10:00:00.000Z' } }
};
const protRule = (content) => ({ match: 'protection.json', result: { code: 0, stdout: typeof content === 'string' ? content : JSON.stringify(content) } });
const protExecs = (fake) => fake.execs().filter(e => /protection\.json/.test(e.cmd + '\n' + (e.stdin || '')));
const entityCount = (p) => !p || !p.nearCap ? 0 : (Array.isArray(p.nearCap) ? p.nearCap.length : Object.keys(p.nearCap).length);
const nothingToShow = (p) => {
    if (!p) return true;
    if (typeof p !== 'object') return false;
    if (Object.keys(p).length === 0) return true;
    const sum = (o) => Object.entries(o || {}).filter(([k]) => k !== 'date').reduce((a, [, v]) => a + (Number(v) || 0), 0);
    return sum(p.total) === 0 && sum(p.today) === 0 && entityCount(p) === 0;
};

test('#124 publish reads the remote protection.json after the verification and reports it', async (t) => {
    const r = await run({ fakeOpts: { rules: [protRule(PROT)] } });
    assert.ifError(r.error);
    const { fake, result, logs } = r;

    await t.test('one read of <site>/data/protection.json, after the site was verified, changing nothing', () => {
        const execs = protExecs(fake);
        assert.strictEqual(execs.length, 1, 'a single exec');
        assert.match(execs[0].cmd, /\.bracify\/sites\/p1\/data\/protection\.json/);
        assert.ok(!/\b(rm|mv|tee|touch|chmod|sed -i)\b|>\s*[^&\/\s]/.test(execs[0].cmd.replace(/2>\s*&1|2>\s*\/dev\/null|>\s*\/dev\/null/g, '')), 'a read only: ' + execs[0].cmd);
        const readAt = fake.events.indexOf(execs[0]);
        const verify = lastIdxOf(fake, isExec(/127\.0\.0\.1:8080/));
        assert.ok(readAt > verify, 'after the verification');
        assert.ok(fake.events.slice(readAt).every(e => e.type !== 'put'), 'no upload after it');
    });

    await t.test('the result carries the validated numbers and the near-cap entity', () => {
        const p = result.protection;
        assert.ok(p && typeof p === 'object', 'result.protection');
        assert.strictEqual(p.total.rate, 5);
        assert.strictEqual(p.total.honeypot, 3);
        assert.strictEqual(p.total.tooFast, 1);
        assert.strictEqual(p.total.token, 2);
        assert.strictEqual(p.total.cap, 1);
        assert.strictEqual(p.total.size, 0);
        assert.strictEqual(p.today.rate, 1);
        assert.strictEqual(p.today.token, 1);
        const s = JSON.stringify(p);
        assert.ok(s.includes('contacts') && s.includes('8500') && s.includes('10000'), s);
        assert.strictEqual(entityCount(p), 1);
    });

    await t.test('the usual result fields are unchanged', () => {
        assert.strictEqual(result.url, 'http://203.0.113.10:8080/');
        assert.strictEqual(result.appPort, 8080);
        assert.strictEqual(result.keyInstalled, true);
    });

    await t.test('one log line with the totals (12 in total, 3 today)', () => {
        const lines = logs.filter(l => /Refused sends on the server/.test(l));
        assert.strictEqual(lines.length, 1, logs.join('\n'));
        assert.match(lines[0], /Refused sends on the server: 12 in total, 3 today/);
        assert.ok(!logs.some(l => /No refused sends recorded/.test(l)));
    });
});

test('#124 publish: an empty answer or a missing file means nothing to show', async () => {
    const r = await run();
    assert.ifError(r.error);
    assert.ok(nothingToShow(r.result.protection), JSON.stringify(r.result.protection));
    assert.ok(r.logs.some(l => /No refused sends recorded/.test(l)), r.logs.join('\n'));
    assert.ok(!r.logs.some(l => /Refused sends on the server/.test(l)));
    assert.strictEqual(protExecs(r.fake).length, 1, 'the file is still asked for');
});

test('#124 publish: an update (stored fingerprint, Studio key) reads it too', async () => {
    const fp = 'SHA256:STOREDFPaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const r = await run({
        keyStore: createKeyStore(),
        fakeOpts: {
            fingerprint: fp, studioKeyAuthorized: true, runPidAlive: true, rules: [protRule(PROT)],
            existing: [/\.bracify\/engine\/[0-9a-f]{12}(\/.*)?$/, /\.bracify\/sites\/p1\/data\/data\.db$/]
        },
        target: baseTarget({ fingerprint: fp, appPort: 8090 }), auth: {}
    });
    assert.ifError(r.error);
    assert.strictEqual(r.result.protection.total.rate, 5);
    assert.ok(r.logs.some(l => /Refused sends on the server: 12 in total, 3 today/.test(l)));
});

test('#124 publish: a file that cannot be read never fails the publish, and invalid JSON or shapes are ignored', async (t) => {
    const junk = ['{ not json', '[', '[]', 'null', '"text"', '123', 'true', '{}', '{"total":"x"}', '{"total":[1,2],"today":7,"nearCap":"z"}', '<html>not json</html>', 'x'.repeat(200000)];
    for (const content of junk) {
        await t.test(`file content ${JSON.stringify(content).slice(0, 40)}`, async () => {
            const r = await run({ fakeOpts: { rules: [protRule(content)] } });
            assert.ifError(r.error);
            assert.strictEqual(r.result.url, 'http://203.0.113.10:8080/');
            assert.ok(nothingToShow(r.result.protection), JSON.stringify(r.result.protection));
            assert.ok(!r.logs.some(l => /NaN|undefined|\[object/.test(l)), r.logs.join('\n'));
            assert.ok(!r.logs.some(l => /Refused sends on the server: [1-9]/.test(l)), 'no invented counts');
        });
    }
    await t.test('the read fails (exit code 1 with an error text)', async () => {
        const r = await run({ fakeOpts: { rules: [{ match: 'protection.json', result: { code: 1, stdout: 'partial', stderr: 'cat: Permission denied' } }] } });
        assert.ifError(r.error);
        assert.ok(nothingToShow(r.result.protection));
        assert.ok(!r.logs.some(l => /Refused sends on the server: [1-9]/.test(l)));
    });
    await t.test('the read throws (the connection drops)', async () => {
        const r = await run({ fakeOpts: { rules: [{ match: 'protection.json', result: () => { throw new Error('connection reset'); } }] } });
        assert.ifError(r.error);
        assert.strictEqual(r.result.url, 'http://203.0.113.10:8080/');
        assert.ok(nothingToShow(r.result.protection));
    });
});

test('#124 publish: hostile or odd values are dropped (numbers only, entity names validated, at most 50 entities)', async (t) => {
    await t.test('bad entity names and non-numbers never reach the result or the log', async () => {
        const evil = {
            version: 1,
            today: { date: '2026-12-11', rate: 2, honeypot: '<script>alert(1)</script>', token: 'many', cap: 0 },
            total: { rate: 4, honeypot: 1, size: { x: 1 }, tooFast: null, token: -5, cap: 1.5 },
            nearCap: {
                'ok_1': { count: 8, cap: 10, at: '2026-12-10T10:00:00.000Z' },
                '../../etc/passwd': { count: 1, cap: 2 },
                'a b': { count: 1, cap: 2 },
                '<b>x</b>': { count: 1, cap: 2 },
                'bad-count': { count: 'x-evil-count', cap: 10 },
                'bad-cap': { count: 1, cap: '<img src=x>' },
                '': { count: 1, cap: 2 },
                'semi;rm': { count: 1, cap: 2 }
            }
        };
        const r = await run({ fakeOpts: { rules: [protRule(evil)] } });
        assert.ifError(r.error);
        const s = JSON.stringify(r.result.protection || {});
        for (const bad of ['<script', '<b>', '<img', '..', 'passwd', 'a b', 'x-evil-count', 'semi;rm', 'many']) assert.ok(!s.includes(bad), `leaked ${bad}: ${s}`);
        for (const bad of ['<script', '<b>', '<img', 'passwd', 'x-evil-count']) assert.ok(!r.logs.join('\n').includes(bad), `leaked into the log: ${bad}`);
        assert.ok(r.result.protection && s.includes('ok_1'), 'a valid entity is kept');
    });

    await t.test('more than 50 entities: at most 50 are kept', async () => {
        const nearCap = {};
        for (let i = 0; i < 80; i++) nearCap['entity_' + i] = { count: 9, cap: 10, at: '2026-12-10T10:00:00.000Z' };
        const r = await run({ fakeOpts: { rules: [protRule({ ...PROT, nearCap })] } });
        assert.ifError(r.error);
        const n = entityCount(r.result.protection);
        assert.ok(n >= 1 && n <= 50, `kept ${n} entities`);
        assert.strictEqual(r.result.protection.total.rate, 5, 'the counts are kept');
    });

    await t.test('the near-cap list as an array or with extra keys does not break it', async () => {
        const r = await run({ fakeOpts: { rules: [protRule({ ...PROT, nearCap: [{ entity: 'a', count: 1, cap: 2 }], extra: { deep: [1, 2, 3] }, __proto__: { polluted: 1 } })] } });
        assert.ifError(r.error);
        assert.strictEqual(({}).polluted, undefined);
        assert.ok(!JSON.stringify(r.result.protection || {}).includes('deep'), 'unknown keys are not passed on');
    });
});

test('#124 publish: the protection read leaks no secret and the connection is still closed', async () => {
    const r = await run({ fakeOpts: { rules: [protRule(PROT)] } });
    assert.ifError(r.error);
    const blob = r.logs.join('\n') + JSON.stringify(r.result) + allText(r.fake);
    for (const s of SECRETS) assert.ok(!blob.includes(s), `leaked: ${s}`);
    assert.ok(r.fake.conns.every(c => c.closed));
});

// #108: _sys/secrets.json (the mail password) is published with _sys/settings.json, and only when it exists
test('#108 publish sends _sys/secrets.json when the project has one', async (t) => {
    const r = await run({ project: await makeProject({ secrets: true }) });
    assert.ifError(r.error);
    await t.test('it is uploaded with the other project files', () => {
        assert.deepStrictEqual(appUploads(r.fake, 'p1'), [...EXPECTED_APP_FILES, '_sys/secrets.json'].sort());
    });
    await t.test('nothing else under _sys is added (the database, other files and dot files stay out)', () => {
        const up = appUploads(r.fake, 'p1');
        for (const bad of ['_sys/other.txt', '_sys/data.db', '_sys/data.db-wal', '_sys/data.db-shm', '_sys/.gitignore', '_sys/session.key', '_sys/protection.json']) assert.ok(!up.includes(bad), bad);
    });
    await t.test('the password is not written into the log of the publish', () => {
        assert.ok(!r.logs.join('\n').includes('MAILPASSWORDMARKER'));
    });
});

test('#108 publish without _sys/secrets.json uploads no such file', async () => {
    const r = await run({ project: await makeProject() });
    assert.ifError(r.error);
    assert.deepStrictEqual(appUploads(r.fake, 'p1'), EXPECTED_APP_FILES);
    assert.ok(!appUploads(r.fake, 'p1').includes('_sys/secrets.json'));
});

test('#108 a folder named secrets.json is not sent as a file', async () => {
    const project = await makeProject();
    fs.mkdirSync(path.join(project, '_sys', 'secrets.json'), { recursive: true });
    fs.writeFileSync(path.join(project, '_sys', 'secrets.json', 'x.txt'), 'x');
    const r = await run({ project });
    assert.ifError(r.error);
    const up = appUploads(r.fake, 'p1');
    assert.ok(!up.includes('_sys/secrets.json') && !up.includes('_sys/secrets.json/x.txt'), 'only a file counts');
});

// ---------------------------------------------------------------------------------------------
// #107: uploaded files travel with the data, on the first publish only
// ---------------------------------------------------------------------------------------------
const uploadPuts = (fake, id = 'p1') => fake.puts().filter(e => new RegExp(`\\.bracify/sites/${id}/data/uploads/[^/]+$`).test(e.remote.replace(/\\/g, '/')));
const uploadName = (e) => e.remote.replace(/\\/g, '/').split('/').pop();

test('#107 first publish: the files of _sys/uploads are sent to <site>/data/uploads/ next to the first copy of the data', async (t) => {
    const r = await run({ project: await makeProject({ uploads: true }) });
    assert.ifError(r.error);
    const { fake } = r;
    await t.test('every regular file is sent flat (ids and .json), with its content; no temp file, no folder content', () => {
        const puts = uploadPuts(fake);
        assert.deepStrictEqual(puts.map(uploadName).sort(), [UP_ID1, UP_ID1 + '.json', UP_ID2, UP_ID2 + '.json'].sort());
        const byName = Object.fromEntries(puts.map(e => [uploadName(e), e]));
        assert.strictEqual(byName[UP_ID1].content.toString(), UP_BYTES1, 'the file content is what was uploaded');
        assert.strictEqual(byName[UP_ID2].content.toString(), 'UPLOADMARKER-two');
        assert.strictEqual(JSON.parse(byName[UP_ID1 + '.json'].content.toString()).name, 'a.png');
        assert.ok(!fake.puts().some(e => /\.tmp-|nested\.txt|\/sub\//.test(e.remote)), 'no .tmp-* and nothing from a sub folder');
        assert.ok(!allText(fake).includes('TMPMARKER') && !allText(fake).includes('NESTEDMARKER'));
    });
    await t.test('the folder is created before the first file goes', () => {
        const mk = idxOf(fake, e => e.type === 'mkdirp' && /\.bracify\/sites\/p1\/data\/uploads\/?$/.test(e.remote.replace(/\\/g, '/')));
        const firstPut = idxOf(fake, e => e.type === 'put' && /\/data\/uploads\//.test(e.remote.replace(/\\/g, '/')));
        assert.ok(mk >= 0, 'mkdirp of data/uploads');
        assert.ok(firstPut > mk, 'created first');
    });
    await t.test('the files are not part of the app, and the data is still sent as before', () => {
        assert.deepStrictEqual(appUploads(fake, 'p1'), EXPECTED_APP_FILES);
        assert.ok(!fake.puts().some(e => /\/app\.new\/.*uploads/.test(e.remote.replace(/\\/g, '/'))));
        assert.ok(dataPuts(fake).length >= 1, 'data.db upload');
    });
    await t.test('the server reads them from data/uploads: the run script sets the data folder to <site>/data', () => {
        assert.ok(allText(fake).includes('BRACIFY_DATA_DIR="$HOME/.bracify/sites/p1/data"'), 'BRACIFY_DATA_DIR is the data folder that holds uploads/');
    });
});

test('#107 first publish without any uploaded file sends none', async () => {
    const r = await run({ project: await makeProject() });
    assert.ifError(r.error);
    assert.strictEqual(uploadPuts(r.fake).length, 0);
    assert.ok(dataPuts(r.fake).length >= 1, 'the data goes as before');
    assert.deepStrictEqual(appUploads(r.fake, 'p1'), EXPECTED_APP_FILES);
    const empty = await makeProject();
    fs.mkdirSync(path.join(empty, '_sys', 'uploads'), { recursive: true });
    const r2 = await run({ project: empty });
    assert.ifError(r2.error);
    assert.strictEqual(uploadPuts(r2.fake).length, 0, 'an empty uploads folder sends nothing');
});

test('#107 later publishes never send the local uploads (the server\'s files are the real ones)', async () => {
    const r = await run({ fakeOpts: { existing: [/\.bracify\/sites\/p1\/data\/data\.db$/] }, project: await makeProject({ uploads: true }) });
    assert.ifError(r.error);
    assert.strictEqual(uploadPuts(r.fake).length, 0, 'no upload to data/uploads');
    // (the engine itself has a module server/uploads.cjs, so only what goes to the site is looked at)
    assert.ok(!r.fake.puts().some(e => /\.bracify\/sites\/.*uploads/.test(e.remote.replace(/\\/g, '/'))), 'no uploaded file anywhere');
    assert.ok(!allText(r.fake).includes('UPLOADMARKER'), 'the content never travels');
    assert.strictEqual(dataPuts(r.fake).length, 0, 'and no data either');
});

test('#112 the files of the members are never sent, wherever the data folder is', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'members-'));
    for (const f of ['index.html', 'accounts.txt', ...['store', '_sys'].flatMap(d => ['', '-wal', '-shm', '-journal'].map(s => `${d}/members/accounts.db${s}`)), 'store/members/note.txt']) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.writeFileSync(path.join(dir, f), 'x');
    }
    assert.deepStrictEqual(publisher.projectFiles(dir), ['accounts.txt', 'index.html', 'store/members/note.txt']);
});

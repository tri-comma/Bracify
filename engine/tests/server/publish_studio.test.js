import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #105 part 2: the Studio side of publishing (studio-key.cjs, the routes, the SSR data source and
// studio/publish.html). Spec: docs/ja/studio.md ("Publish"), docs/ja/deployment.md ("Studio から公開する").
//
// SEAM for the publisher: `server.studioData.publishImpl` (an async function). When set, the routes call it instead of
// publisher.publish; when unset they call the real publisher. It is called exactly like publisher.publish:
//     publishImpl({ target: { host, port:number, user, domain, fingerprint, appPort }, auth: { password, privateKey, passphrase },
//                   projectPath, projectId, log: (line) => void, ...anythingElse })
//   -> resolves { fingerprint, appPort, url, keyInstalled } or rejects (UserError messages are shown to the user).
//   target.fingerprint / target.appPort are the STORED values (undefined / '' when none); port defaults to 22 when the
//   field is empty; domain is lowercased; empty strings for unset auth fields are fine.
//
// Studio's own `projects` record gets (partial update, id kept): publish_host, publish_port, publish_user, publish_domain,
// publish_fingerprint, publish_app_port, publish_url, publish_at. Never a password / key / passphrase.
//
// POST /_sys/studio/publish?project=<id>: body host, port, user, password, privateKey, passphrase, domain (+ data-t-redirect).
//   invalid input / unknown project / first publish without any password or key -> 303 back (data-t-redirect or Referer) with ?error=,
//   nothing started. Valid input -> job started in the background, 303 to a location starting with /publish.html?project=<id>.
//   A job already running for that project -> no second job (still a 303 to the same page).
// POST /_sys/studio/publish/forget?project=<id>: clears publish_fingerprint, 303 back.
// Data source _sys/studio/publish.json?project=<id> (server.studioData.fetch(href) and as a data-t-source):
//   { target: { host, port, user, domain, url, at, hasFingerprint, fingerprint }, job: null | { status: 'running'|'done'|'failed',
//     running, done, failed, log: [{ line }], url }, keyPath }
//
// The studio-key module: studioKey.ensureKey({ home? }) -> { privateKey, publicKey, privatePath, publicPath }; home defaults to
// env BRACIFY_STUDIO_HOME, then os.homedir(); files at <home>/.bracify/studio/id_ed25519 (+ .pub).

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const UserError = require('../../server/user-error.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timeout waiting for condition');
        await sleep(25);
    }
};
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
};

// ---------------------------------------------------------------------------------------------
// studio-key.cjs
// ---------------------------------------------------------------------------------------------
test('#105 studio-key creates an ed25519 pair in the given home, reuses it, and protects the private file', () => {
    const studioKey = require('../../server/publish/studio-key.cjs');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-sk-'));
    try {
        const a = studioKey.ensureKey({ home });
        const dir = path.join(home, '.bracify', 'studio');
        assert.strictEqual(path.resolve(a.privatePath), path.resolve(dir, 'id_ed25519'));
        assert.strictEqual(path.resolve(a.publicPath), path.resolve(dir, 'id_ed25519.pub'));
        assert.ok(fs.existsSync(a.privatePath) && fs.existsSync(a.publicPath));
        assert.match(a.publicKey, /^ssh-ed25519 [A-Za-z0-9+/=]+( \S+)?$/);
        assert.ok(!a.publicKey.includes('\n'), 'one line');
        assert.match(a.privateKey, /BEGIN OPENSSH PRIVATE KEY/);
        assert.strictEqual(fs.readFileSync(a.privatePath, 'utf8'), a.privateKey);
        assert.strictEqual(fs.readFileSync(a.publicPath, 'utf8').trim(), a.publicKey.trim());
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(a.privatePath).mode & 0o777, 0o600, 'private key is 0600');

        const before = fs.statSync(a.privatePath).mtimeMs;
        const b = studioKey.ensureKey({ home });
        assert.strictEqual(b.publicKey, a.publicKey, 'same key on the second call');
        assert.strictEqual(b.privateKey, a.privateKey);
        assert.strictEqual(fs.statSync(a.privatePath).mtimeMs, before, 'file not rewritten');

        const other = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-sk2-'));
        try {
            const c = studioKey.ensureKey({ home: other });
            assert.notStrictEqual(c.publicKey, a.publicKey, 'a different home gets its own key');
        } finally { fs.rmSync(other, { recursive: true, force: true }); }
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('#105 studio-key honours BRACIFY_STUDIO_HOME when no home is given', () => {
    const studioKey = require('../../server/publish/studio-key.cjs');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-sk3-'));
    const saved = process.env.BRACIFY_STUDIO_HOME;
    process.env.BRACIFY_STUDIO_HOME = home;
    try {
        const k = studioKey.ensureKey();
        assert.ok(path.resolve(k.privatePath).startsWith(path.resolve(home)), k.privatePath);
        assert.ok(fs.existsSync(path.join(home, '.bracify', 'studio', 'id_ed25519')));
    } finally {
        if (saved === undefined) delete process.env.BRACIFY_STUDIO_HOME; else process.env.BRACIFY_STUDIO_HOME = saved;
        fs.rmSync(home, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------------------------------------
// Studio server fixture
// ---------------------------------------------------------------------------------------------
let tmpRoot, studioDir, server, base;
let ready = null;
const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString()
});
const registered = new Map();
const addProject = async (id) => {
    const dir = path.join(tmpRoot, 'proj-' + id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>hi</body></html>');
    await registerProject(server, { id, name: 'Proj ' + id, path: dir, port: '0', status: 'stopped' });
    registered.set(id, dir);
    return dir;
};
const setup = () => ready || (ready = (async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pubstudio-'));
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
    try { await server.stop(); } catch (e) { console.error('cleanup server.stop failed:', e.message); }
    await rmDir(tmpRoot);
});

// A controllable fake publisher
const makeImpl = ({ immediate = null } = {}) => {
    const calls = [];
    let release;
    const gate = new Promise((res, rej) => { release = { ok: res, fail: rej }; });
    const impl = async (opts) => {
        calls.push(opts);
        opts.log('FAKE-STEP-ONE connecting');
        opts.log('FAKE-STEP-TWO uploading');
        if (immediate) {
            if (immediate instanceof Error) throw immediate;
            return immediate;
        }
        return gate;
    };
    return { impl, calls, release };
};

const RESULT = { fingerprint: 'SHA256:FAKEFP-studio', appPort: 8080, url: 'https://site.example.org/', keyInstalled: true };
const PW = 'STUDIOPWMARKER-91ab';
const PRIV = '-----BEGIN OPENSSH PRIVATE KEY-----\nSTUDIOPASTEDKEYMARKER-5d\n-----END OPENSSH PRIVATE KEY-----\n';
const PASSPHRASE = 'STUDIOPASSPHRASEMARKER-0e';
const SECRETS = [PW, 'STUDIOPASTEDKEYMARKER-5d', PASSPHRASE];
const FIELDS = { host: 'srv.example.org', port: '2222', user: 'deploy', password: PW, domain: 'site.example.org' };

const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const src = (id) => server.studioData.fetch(`_sys/studio/publish.json?project=${id}`);
const record = async (id) => (await db.find('projects', { id }))[0];
const pageOf = async (id, extra = '') => (await fetch(`${base}/publish.html?project=${id}${extra}`)).text();
const logLines = (s) => ((s && s.job && s.job.log) || []).map(l => (typeof l === 'string' ? l : l.line));
const field = (html, name) => (html.match(new RegExp(`<(?:input|textarea)\\b[^>]*\\bname="${name}"[^>]*>`)) || [])[0];
const hasRefresh = (html) => /<meta[^>]*http-equiv="refresh"/i.test(html);
const hasForget = (html, id) => new RegExp(`<form[^>]*action="/?_sys/studio/publish/forget\\?project=${id}"`).test(html);
const withImpl = (impl) => { server.studioData.publishImpl = impl; };
after(() => { if (server && server.studioData) delete server.studioData.publishImpl; });

// ---------------------------------------------------------------------------------------------
// the lifecycle of one project: job, source, record, page, forget
// ---------------------------------------------------------------------------------------------
test('#105 publish job lifecycle over HTTP (fake publisher)', async (t) => {
    await setup();
    const dir = await addProject('a');
    const fake = makeImpl();
    withImpl(fake.impl);
    const URLP = '/_sys/studio/publish?project=a';

    await t.test('before any publish: form with the documented fields, no job, no refresh, no Forget button', async () => {
        const s = await src('a');
        assert.ok(s, 'source resolves');
        assert.strictEqual(s.job, null);
        assert.strictEqual(s.target.hasFingerprint, false);
        const html = await pageOf('a');
        assert.match(html, /<form[^>]*action="\/?_sys\/studio\/publish\?project=a"/);
        for (const n of ['host', 'port', 'user', 'password', 'privateKey', 'passphrase', 'domain']) assert.ok(field(html, n), `field ${n}`);
        assert.match(field(html, 'password'), /type="password"/);
        assert.match(field(html, 'passphrase'), /type="password"/);
        assert.ok(!hasRefresh(html), 'no auto-refresh without a running job');
        assert.ok(!hasForget(html, 'a'), 'Forget server only with a stored fingerprint');
    });

    await t.test('valid input starts a job and redirects 303 to the publish page', async () => {
        const r = await post(URLP, { ...FIELDS, privateKey: PRIV, passphrase: PASSPHRASE });
        assert.strictEqual(r.status, 303);
        assert.ok(loc(r).startsWith('/publish.html?project=a'), loc(r));
        assert.strictEqual(errOf(r), null);
        await until(() => fake.calls.length === 1);
        const c = fake.calls[0];
        assert.strictEqual(c.target.host, 'srv.example.org');
        assert.strictEqual(c.target.port, 2222);
        assert.strictEqual(c.target.user, 'deploy');
        assert.strictEqual(c.target.domain, 'site.example.org');
        assert.ok(!c.target.fingerprint, 'nothing stored yet');
        assert.strictEqual(c.auth.password, PW);
        assert.strictEqual(c.auth.privateKey, PRIV);
        assert.strictEqual(c.auth.passphrase, PASSPHRASE);
        assert.strictEqual(path.resolve(c.projectPath), path.resolve(dir));
        assert.strictEqual(c.projectId, 'a');
        assert.strictEqual(typeof c.log, 'function');
    });

    await t.test('while running: status running, the log so far, auto-refresh, form still there', async () => {
        const s = await until(async () => { const v = await src('a'); return v && v.job && logLines(v).length >= 2 ? v : null; });
        assert.strictEqual(s.job.status, 'running');
        assert.strictEqual(s.job.running, true);
        assert.strictEqual(s.job.done, false);
        assert.strictEqual(s.job.failed, false);
        assert.ok(logLines(s).some(l => l.includes('FAKE-STEP-ONE')));
        const html = await pageOf('a');
        assert.ok(hasRefresh(html), 'meta refresh while running');
        assert.ok(html.includes('FAKE-STEP-ONE') && html.includes('FAKE-STEP-TWO'), 'the log is shown');
    });

    await t.test('a second POST while the job runs does not start another', async () => {
        const r = await post(URLP, FIELDS);
        assert.strictEqual(r.status, 303);
        await sleep(150);
        assert.strictEqual(fake.calls.length, 1);
    });

    await t.test('success: status done, URL, target and fingerprint saved on the Studio project record, secrets not', async () => {
        fake.release.ok(RESULT);
        const s = await until(async () => { const v = await src('a'); return v && v.job && v.job.status === 'done' ? v : null; });
        assert.strictEqual(s.job.done, true);
        assert.strictEqual(s.job.running, false);
        assert.strictEqual(s.job.url, 'https://site.example.org/');
        assert.deepStrictEqual(
            { host: s.target.host, port: String(s.target.port), user: s.target.user, domain: s.target.domain, url: s.target.url, has: s.target.hasFingerprint },
            { host: 'srv.example.org', port: '2222', user: 'deploy', domain: 'site.example.org', url: 'https://site.example.org/', has: true });
        const rec = await record('a');
        assert.strictEqual(rec.publish_host, 'srv.example.org');
        assert.strictEqual(String(rec.publish_port), '2222');
        assert.strictEqual(rec.publish_user, 'deploy');
        assert.strictEqual(rec.publish_domain, 'site.example.org');
        assert.strictEqual(rec.publish_fingerprint, 'SHA256:FAKEFP-studio');
        assert.strictEqual(String(rec.publish_app_port), '8080');
        assert.strictEqual(rec.publish_url, 'https://site.example.org/');
        assert.ok(rec.publish_at, 'publish_at set');
        assert.strictEqual(rec.name, 'Proj a', 'other fields of the record are kept (partial update)');
        assert.strictEqual(path.resolve(rec.path), path.resolve(dir));
        const blob = JSON.stringify(rec) + JSON.stringify(s);
        for (const x of SECRETS) assert.ok(!blob.includes(x), `secret in record/source: ${x}`);
        assert.ok(!/"(password|privateKey|passphrase)"/.test(JSON.stringify(s)), 'no secret fields in the source');
    });

    await t.test('the page after success: URL link, no refresh, Forget form, prefilled fields without the password', async () => {
        const html = await pageOf('a');
        assert.ok(!hasRefresh(html), 'no refresh once finished');
        assert.match(html, /<a\b[^>]*href="https:\/\/site\.example\.org\/"/);
        assert.ok(hasForget(html, 'a'), 'Forget server shown');
        assert.match(field(html, 'host'), /value="srv\.example\.org"/);
        assert.match(field(html, 'port'), /value="2222"/);
        assert.match(field(html, 'user'), /value="deploy"/);
        assert.match(field(html, 'domain'), /value="site\.example\.org"/);
        assert.ok(!/value="[^"]+"/.test(field(html, 'password')), 'password never prefilled');
        assert.ok(!/value="[^"]+"/.test(field(html, 'passphrase')), 'passphrase never prefilled');
        assert.ok(html.includes('FAKE-STEP-ONE'), 'the last log stays visible');
        for (const x of SECRETS) assert.ok(!html.includes(x), `secret on the page: ${x}`);
    });

    await t.test('an update needs no password and passes the stored fingerprint and app port; a new job replaces the log', async () => {
        const second = makeImpl({ immediate: { ...RESULT } });
        withImpl(second.impl);
        const r = await post(URLP, { host: 'srv.example.org', port: '2222', user: 'deploy', domain: 'site.example.org' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(errOf(r), null);
        await until(() => second.calls.length === 1);
        const c = second.calls[0];
        assert.strictEqual(c.target.fingerprint, 'SHA256:FAKEFP-studio');
        assert.strictEqual(String(c.target.appPort), '8080');
        assert.ok(!c.auth.password);
        await until(async () => { const v = await src('a'); return v.job && v.job.status === 'done' && logLines(v).length === 2; });
    });

    await t.test('Forget server clears only the fingerprint and goes back', async () => {
        const r = await post('/_sys/studio/publish/forget?project=a', { 'data-t-redirect': '/publish.html?project=a' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), '/publish.html?project=a');
        const rec = await record('a');
        assert.ok(!rec.publish_fingerprint, 'fingerprint cleared');
        assert.strictEqual(rec.publish_host, 'srv.example.org', 'target kept');
        const s = await src('a');
        assert.strictEqual(s.target.hasFingerprint, false);
        assert.ok(!hasForget(await pageOf('a'), 'a'), 'button gone');
        // after forgetting, the next publish has no stored fingerprint and needs credentials again
        const third = makeImpl({ immediate: { ...RESULT } });
        withImpl(third.impl);
        const bad = await post(URLP, { host: 'srv.example.org', port: '2222', user: 'deploy', 'data-t-redirect': '/publish.html?project=a' });
        assert.ok(errOf(bad), 'no password/key and no fingerprint is refused');
        assert.strictEqual(third.calls.length, 0);
    });

    await t.test('the ?error= message is shown on the page', async () => {
        const html = await pageOf('a', '&' + server.studioError('Something went wrong'));
        assert.ok(html.includes('Something went wrong'));
        // Only a message that Studio made (#128)
        assert.ok(!(await pageOf('a', '&error=Something%20went%20wrong')).includes('Something went wrong'));
    });
});

// ---------------------------------------------------------------------------------------------
// input validation at the route
// ---------------------------------------------------------------------------------------------
test('#105 invalid input redirects back with ?error= and starts nothing', async (t) => {
    await setup();
    await addProject('v');
    const fake = makeImpl({ immediate: RESULT });
    withImpl(fake.impl);
    const BACK = '/publish.html?project=v';
    const ok = { host: 'srv.example.org', port: '22', user: 'root', password: PW };
    const cases = [
        { host: '' }, { host: 'bad host' }, { host: 'a;rm -rf /' }, { host: '$(id)' }, { host: '-oProxyCommand=x' },
        { port: '0' }, { port: '70000' }, { port: 'abc' }, { port: '22a' },
        { user: '' }, { user: 'Bad User' }, { user: 'a;b' },
        { domain: 'not a domain' }, { domain: 'a_b.example' }, { domain: 'http://example.com' },
        { password: '' }, // first publish without any password or key
    ];
    for (const over of cases) {
        await t.test(JSON.stringify(over), async () => {
            const r = await post(`/_sys/studio/publish?project=v`, { ...ok, ...over, 'data-t-redirect': BACK });
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith(BACK), loc(r));
            assert.ok(errOf(r), 'error message: ' + loc(r));
        });
    }
    await t.test('unknown project and missing project', async () => {
        for (const q of ['?project=nope', '']) {
            const r = await post('/_sys/studio/publish' + q, { ...ok, 'data-t-redirect': BACK });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r), q);
        }
    });
    await t.test('nothing was started, nothing was saved', async () => {
        await sleep(100);
        assert.strictEqual(fake.calls.length, 0);
        assert.strictEqual((await src('v')).job, null);
        const rec = await record('v');
        assert.ok(!rec.publish_host);
    });
    await t.test('empty port means 22, a domain is lowercased, an empty domain stays empty', async () => {
        await addProject('d');
        const f = makeImpl({ immediate: RESULT });
        withImpl(f.impl);
        const r = await post('/_sys/studio/publish?project=d', { host: 'srv.example.org', port: '', user: 'root', password: PW, domain: 'Site.Example.ORG' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(errOf(r), null);
        await until(() => f.calls.length === 1);
        assert.strictEqual(f.calls[0].target.port, 22);
        assert.strictEqual(f.calls[0].target.domain, 'site.example.org');
    });
});

// ---------------------------------------------------------------------------------------------
// failed job
// ---------------------------------------------------------------------------------------------
test('#105 a failing publish is shown as failed with its message, and saves no fingerprint', async () => {
    await setup();
    await addProject('f');
    const fake = makeImpl({ immediate: new UserError('This server uses musl, which is not supported.') });
    withImpl(fake.impl);
    const r = await post('/_sys/studio/publish?project=f', FIELDS);
    assert.strictEqual(r.status, 303);
    const s = await until(async () => { const v = await src('f'); return v && v.job && v.job.status === 'failed' ? v : null; });
    assert.strictEqual(s.job.failed, true);
    assert.strictEqual(s.job.running, false);
    assert.ok(logLines(s).some(l => l.includes('musl')), 'the reason is in the log: ' + JSON.stringify(logLines(s)));
    const rec = await record('f');
    assert.ok(!rec.publish_fingerprint);
    const html = await pageOf('f');
    assert.ok(html.includes('musl'));
    assert.ok(!hasRefresh(html));
    assert.ok(!hasForget(html, 'f'));
    assert.ok(!html.includes(PW));
    // an unexpected (non-user) error never leaks internals, and the job still ends as failed
    const odd = makeImpl({ immediate: new Error('INTERNALSECRET /home/x/stack') });
    withImpl(odd.impl);
    await post('/_sys/studio/publish?project=f', FIELDS);
    await until(() => odd.calls.length === 1);
    const s2 = await until(async () => { const v = await src('f'); return v && v.job && v.job.status === 'failed' ? v : null; });
    assert.ok(!JSON.stringify(s2).includes('INTERNALSECRET'));
    // a failed job can be retried
    const again = makeImpl({ immediate: RESULT });
    withImpl(again.impl);
    await post('/_sys/studio/publish?project=f', FIELDS);
    await until(() => again.calls.length === 1);
});

// ---------------------------------------------------------------------------------------------
// guards
// ---------------------------------------------------------------------------------------------
test('#105 cross-origin POSTs are refused with 403 and start nothing', async () => {
    await setup();
    await addProject('x');
    const fake = makeImpl({ immediate: RESULT });
    withImpl(fake.impl);
    const evil = { Origin: 'http://evil.example' };
    const r1 = await post('/_sys/studio/publish?project=x', FIELDS, evil);
    assert.strictEqual(r1.status, 403);
    const r2 = await post('/_sys/studio/publish/forget?project=x', {}, evil);
    assert.strictEqual(r2.status, 403);
    await sleep(100);
    assert.strictEqual(fake.calls.length, 0);
    const ok = await post('/_sys/studio/publish?project=x', FIELDS, { Origin: base });
    assert.strictEqual(ok.status, 303, 'same origin works');
    await until(() => fake.calls.length === 1);
});

test('#105 the data source is not readable over plain GET', async () => {
    await setup();
    const r = await fetch(`${base}/_sys/studio/publish.json?project=a`);
    assert.strictEqual(r.status, 403);
});

test('#105 the routes are 404 on a server that is not Studio (no manageProjects)', async () => {
    await setup();
    await addProject('n');
    const plain = new EngineServer(0, () => { }, { sqlite3 });
    await plain.start();
    await plain.setCurrentProjectPath(studioDir);
    try {
        for (const p of ['/_sys/studio/publish?project=n', '/_sys/studio/publish/forget?project=n']) {
            const r = await fetch(`http://localhost:${plain.port}${p}`, {
                method: 'POST', redirect: 'manual',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams(FIELDS).toString()
            });
            assert.strictEqual(r.status, 404, p);
        }
        assert.ok(!('publishImpl' in (plain.studioData || {})) || !plain.studioData);
    } finally {
        await plain.stop();
        await server.setCurrentProjectPath(studioDir);
    }
});

// ---------------------------------------------------------------------------------------------
// project.html links to the page
// ---------------------------------------------------------------------------------------------
test('#105 studio/project.html links to publish.html?project={project.id}', async () => {
    const html = fs.readFileSync(path.join(STUDIO_SRC, 'project.html'), 'utf8');
    assert.match(html, /href="\/?publish\.html\?project=\{project\.id\}"/);
    await setup();
    await addProject('l');
    const rendered = await (await fetch(`${base}/project.html?id=l`)).text();
    assert.match(rendered, /href="\/?publish\.html\?project=l"/);
});

// ---------------------------------------------------------------------------------------------
// Issue #124: the refused-sends summary the publisher read from the server
//   publishImpl may resolve { ..., protection }; the job saves it on Studio's own `projects` record as
//   `publish_protection` (an object) and the data source returns it as `protection`, so studio/publish.html can show a short
//   summary ({publish.protection...}). Without it (an older server, no file) the page shows no summary.
// ---------------------------------------------------------------------------------------------
const hasNum = (html, n) => new RegExp(`(^|[^0-9A-Za-z.])${n}([^0-9A-Za-z]|$)`).test(html.replace(/<[^>]*>/g, ' '));
const PROTECTION_RESULT = {
    version: 1, since: '2026-12-01T00:00:00.000Z',
    today: { date: '2026-12-11', rate: 83, honeypot: 0, tooFast: 0, token: 0, cap: 0, size: 0 },
    total: { rate: 646, honeypot: 0, tooFast: 0, token: 0, cap: 0, size: 0 },
    nearCap: { contacts_zz: { count: 850, cap: 1000, at: '2026-12-10T10:00:00.000Z' } }
};

test('#124 publish: the protection summary is saved on the project record and shown on the Publish page', async (t) => {
    await setup();
    await addProject('pr');
    const fake = makeImpl({ immediate: { ...RESULT, protection: PROTECTION_RESULT } });
    withImpl(fake.impl);
    const r = await post('/_sys/studio/publish?project=pr', FIELDS);
    assert.strictEqual(r.status, 303);
    const s = await until(async () => { const v = await src('pr'); return v && v.job && v.job.status === 'done' ? v : null; });

    await t.test('publish_protection is an object on the record, next to the other publish_* fields', async () => {
        const rec = await record('pr');
        assert.strictEqual(typeof rec.publish_protection, 'object');
        assert.ok(rec.publish_protection);
        assert.deepStrictEqual(rec.publish_protection, PROTECTION_RESULT);
        assert.strictEqual(rec.publish_url, RESULT.url);
        assert.ok(rec.publish_fingerprint);
    });

    await t.test('the data source returns it as `protection`', () => {
        assert.ok(s.protection, 'protection in the source');
        const j = JSON.stringify(s.protection);
        assert.ok(j.includes('646') && j.includes('83'), j);
    });

    await t.test('the Publish page shows a summary with the counts', async () => {
        const html = await pageOf('pr');
        assert.ok(hasNum(html, 646), 'the total count is shown');
        assert.ok(hasNum(html, 83), "today's count is shown");
        assert.ok(!html.includes('{publish.protection'), 'no unresolved placeholder');
        assert.ok(!/NaN|undefined|\[object/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')));
    });
});

test('#124 publish: no protection in the result -> nothing is kept or shown (also after an earlier summary)', async () => {
    await setup();
    await addProject('np');
    // the page and the source work with no summary at all
    const none = makeImpl({ immediate: RESULT });
    withImpl(none.impl);
    await post('/_sys/studio/publish?project=np', FIELDS);
    await until(async () => { const v = await src('np'); return v && v.job && v.job.status === 'done'; });
    const rec = await record('np');
    assert.ok(!rec.publish_protection || Object.keys(rec.publish_protection).length === 0, JSON.stringify(rec.publish_protection));
    const html = await pageOf('np');
    assert.ok(!hasNum(html, 646));
    assert.ok(!html.includes('{publish.protection'));

    // a summary, then a publish whose server had none: the old numbers must not stay
    const withIt = makeImpl({ immediate: { ...RESULT, protection: PROTECTION_RESULT } });
    withImpl(withIt.impl);
    await post('/_sys/studio/publish?project=np', FIELDS);
    await until(() => withIt.calls.length === 1);
    await until(async () => { const r2 = await record('np'); return r2.publish_protection && Object.keys(r2.publish_protection).length; });
    assert.ok(hasNum(await pageOf('np'), 646));
    const again = makeImpl({ immediate: RESULT });
    withImpl(again.impl);
    await post('/_sys/studio/publish?project=np', FIELDS);
    await until(() => again.calls.length === 1);
    await until(async () => { const r3 = await record('np'); return !r3.publish_protection || Object.keys(r3.publish_protection).length === 0; });
    assert.ok(!hasNum(await pageOf('np'), 646), 'the stale summary is gone');
});

test('#124 publish: a failed publish does not touch the saved summary', async () => {
    await setup();
    await addProject('pf');
    withImpl(makeImpl({ immediate: { ...RESULT, protection: PROTECTION_RESULT } }).impl);
    await post('/_sys/studio/publish?project=pf', FIELDS);
    await until(async () => { const r = await record('pf'); return r.publish_protection && Object.keys(r.publish_protection).length; });
    withImpl(makeImpl({ immediate: new UserError('The server is not reachable.') }).impl);
    await post('/_sys/studio/publish?project=pf', FIELDS);
    await until(async () => { const v = await src('pf'); return v && v.job && v.job.status === 'failed'; });
    assert.deepStrictEqual((await record('pf')).publish_protection, PROTECTION_RESULT);
});

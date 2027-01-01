import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The code of a project (#109) away from the preview: published by Studio, exported as static files, built by the CLI.
// Spec: docs/ja/hooks.md ("Studio から公開する", "動かないところ")
const require = createRequire(import.meta.url);
const { startStudioServer, tempDir, removeTempDirs, makeSite } = require('../helpers/studio.cjs');
const { withSite } = require('../helpers/private.cjs');
const { mark, marks } = require('../helpers/code.cjs');
const { createFakeSsh, createKeyStore } = require('../helpers/fake-ssh.cjs');
const publisher = require('../../server/publish/publisher.cjs');
const { runScript } = require('../../server/publish/scripts.cjs');
const { scan } = require('../../server/project-code.cjs');
const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
test.after(removeTempDirs);

let studio;
test.before(async () => { studio = await startStudioServer(); });
test.after(() => studio.server.stop());

const write = (dir, files) => { for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof text === 'string' ? text : JSON.stringify(text)); } };
async function project(files) {
    const dir = makeSite(path.join(tempDir(), 'site'));
    write(dir, files);
    return { dir, id: (await studio.open(dir)).id };
}
const PAGE = '<!DOCTYPE html><html lang="en"><head><link data-t-source="s" href="_sys/data/s.json"><script src="bracify.js"></script></head><body><i data-t-list="s">[{s.v}]</i></body></html>';
const RAN = path.join(tempDir(), 'ran');
const CODE = { '_sys/sources/s.cjs': `${mark(RAN)} module.exports = () => [{ v: 'RUN' }];`, '_sys/hooks/a.cjs': 'module.exports = { beforeWrite(r) { r.ok = true; } };', '_sys/hooks/_p.json': '{}', '_sys/hooks/orders.js': 'SECRET', '_sys/sources/x/y.cjs': 'SECRET' };
const allow = async (id, dir) => assert.strictEqual((await studio.post(`/_sys/studio/code/allow?project=${id}`, { hash: scan(dir).hash })).notice, 'allowed');

// Publishes with the real publisher and a fake server; resolves { job, fake }
async function publish(id, before = () => { }) {
    const fake = createFakeSsh({ password: 'pw' });
    const { publish: publishing } = studio.server.studioData;
    studio.server.studioData.publishImpl = async (opts) => { before(); return publisher.publish({ ...opts, transport: fake.transport, keyStore: createKeyStore(), enginePath: ENGINE }); };
    const r = await studio.post(`/_sys/studio/publish?project=${id}`, { host: 'srv.example.org', user: 'deploy', password: 'pw' });
    const job = publishing.jobs.get(id);
    while (job && job.status === 'running') await new Promise(done => setTimeout(done, 10));
    return { error: r.error, job, fake, text: fake.events.filter(e => !/\/engine\//.test(e.remote)).map(e => [e.cmd, e.stdin, e.remote, e.content].map(String).join(' ')).join('\n') };
}

test('publishing: refused before the connection while the code is not allowed', async () => {
    const { dir, id } = await project({ 'index.html': PAGE, ...CODE });
    const first = await publish(id);
    assert.ok(first.error.includes('not allowed') && !first.job && !first.fake.events.length);
    await allow(id, dir);
    write(dir, { '_sys/hooks/a.cjs': 'changed' });
    assert.ok((await publish(id)).error.includes('not allowed'));
    fs.renameSync(path.join(dir, '_sys/hooks'), path.join(dir, '_sys/Hooks'));
    assert.ok((await publish(id)).error.includes('in lower case'));
});

let sent;
test('publishing: what was allowed is sent and runs there, and only that', async () => {
    const { dir, id } = await project({ 'index.html': PAGE, ...CODE });
    await allow(id, dir);
    const { hash } = scan(dir);
    // (the file changes between the check and the sending)
    const { job, fake, text } = await publish(id, () => write(dir, { '_sys/sources/s.cjs': 'CHANGED' }));
    assert.strictEqual(job.status, 'done', job.log.join('\n'));
    assert.ok(!text.includes('SECRET') && !text.includes('CHANGED'));
    const run = fake.events.find(e => e.type === 'write' && /run\.sh/.test(e.remote)).content;
    assert.ok(run.includes(`/app" --allow-code=${hash} >>`));
    assert.deepStrictEqual(marks(RAN), []);

    // The folder as it is on the server
    const site = {};
    for (const e of fake.events) { const m = /app\.new\/(.+)$/.exec(e.remote || ''); if (m && (e.type === 'write' || e.type === 'put')) site[m[1]] = String(e.content); }
    assert.deepStrictEqual(Object.keys(site).filter(f => /hooks|sources/.test(f)).sort(), ['_sys/hooks/_p.json', '_sys/hooks/a.cjs', '_sys/hooks/orders.unused', '_sys/sources/s.cjs', '_sys/sources/x.unused']);
    sent = { site, hash };
});

test('publishing a project without code is as before', async () => {
    const { id } = await project({});
    const { job, text } = await publish(id);
    assert.strictEqual(job.status, 'done', job.log.join('\n'));
    assert.ok(!text.includes('allow-code') && !text.includes('_sys/hooks'));
    assert.throws(() => runScript('p', 8080, { engineDir: '/e', allowCode: '"; rm' }));
});

const PAGES = {
    'index.html': PAGE, 'plain.html': '<!DOCTYPE html><html><body>plain</body></html>', 'mock.html': PAGE.replace(/"s"/g, '"m"').replace('s.json', 'm.json').replace('{s.v}', '{m.v}'),
    'q.html': PAGE.replace('s.json', 's.json?id={?id}'), '500.html': PAGE, 'mock-data.json': { m: [{ v: 'MOCK' }] }, '_sys/sources/m.cjs': mark(RAN), '_sys/data/s.json': [{ id: 1, v: 'DATA' }], ...CODE
};

test('static export: pages with a custom data source are not written, and named with the reason', async () => {
    const { dir, id } = await project(PAGES);
    await allow(id, dir);
    const screen = await studio.server.studioData.fetch(`_sys/studio/export.json?project=${id}`);
    assert.deepStrictEqual(screen.warnings.filter(w => w.kind === 'code').map(w => w.page), ['index.html', 'q.html']);
    const out = path.join(tempDir(), 'out');
    const r = await studio.post(`/_sys/studio/export?project=${id}`, { dir: out });
    assert.ok(r.error.includes('custom data source') && r.error.includes('index.html') && r.error.includes('q.html') && !r.error.includes('could not be made'), r.error);
    assert.deepStrictEqual(fs.readdirSync(out).sort(), ['500.html', 'bracify.js', 'mock.html', 'plain.html']);
    assert.ok(fs.readFileSync(path.join(out, 'mock.html'), 'utf8').includes('[MOCK]'));
    assert.deepStrictEqual(marks(RAN), []);
});

test('the CLI build does the same, and ends with a failure', async () => {
    const dir = makeSite(path.join(tempDir(), 'site')), out = path.join(tempDir(), 'out');
    write(dir, PAGES);
    assert.throws(() => execFileSync(process.execPath, [path.join(ENGINE, '../cli/index.js'), dir, out], { encoding: 'utf8', stdio: 'pipe' }), (e) => e.status === 1 && /index\.html: it uses a custom data source, which only runs on a server: s/.test(e.stderr));
    assert.deepStrictEqual(fs.readdirSync(out).sort(), ['500.html', 'bracify.js', 'mock.html', 'plain.html']);
    assert.deepStrictEqual(marks(RAN), []);
});

// (last: another server of this process takes the database)
test('the published folder in production: it runs with the fingerprint, and not after a change on the server', async () => {
    const { site, hash } = sent;
    await withSite(site, { allowCode: hash, admin: true }, async ({ ask, json, login, record }) => {
        const cookie = await login();
        assert.ok((await ask('/')).body.includes('[RUN]'));
        await json('POST', '/_sys/data/a.json', { id: '1' }, cookie);
        assert.strictEqual((await record('a', '1')).ok, true);
        assert.strictEqual((await json('POST', '/_sys/data/orders.json', { id: '1' }, cookie)).status, 500);
    });
    await withSite({ ...site, '_sys/hooks/a.cjs': 'touched' }, { allowCode: hash }, async ({ ask }) => assert.ok(!(await ask('/')).body.includes('[RUN]')));
});

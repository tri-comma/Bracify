import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Names that start with "." (and mock-data.json) in the server, the CLI build, publishing over SSH and data-t-include.
// Spec: docs/ja/project-structure.md ("公開されないファイル"), docs/ja/deployment.md.
const require = createRequire(import.meta.url);
const { page, source, dom, rm, write, project, withSite } = require('../helpers/private.cjs');
const { createFakeSsh, createKeyStore } = require('../helpers/fake-ssh.cjs');
const { csr } = require('../core/helpers.cjs');
const publisher = require('../../server/publish/publisher.cjs');
const { isPublicPath, dotUnit } = require('../../server/public-path.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const engineDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.resolve(engineDir, '../cli/index.js');

const roots = [];
const make = (files) => { const d = project(files); roots.push(d); return d; };
after(() => roots.forEach(rm));

// [path, public on the server, in the build, sent over SSH]
const NAMES = [
    ['.env', 0, 0, 0], ['a/.env', 0, 0, 0], ['.git/config', 0, 0, 0], ['.htaccess', 0, 0, 0],
    ['.draft.html', 0, 0, 0], ['.hidden/p.html', 0, 0, 0], ['.hidden/deep/p.html', 0, 0, 0],
    ['.well-known/security.txt', 1, 1, 1], ['.well-known/a.html', 1, 1, 1], ['.well-known/deep/b.txt', 1, 1, 1],
    ['.well-known/.x', 0, 0, 0], ['.well-known/_x', 0, 0, 0], ['a/.well-known/x', 0, 0, 0],
    ['mock-data.json', 0, 0, 1], ['a/mock-data.json', 1, 1, 1], ['index.html', 1, 1, 1]
];
// On a file system that does not tell upper and lower case apart, .Well-Known is the .well-known folder
const SITE = Object.fromEntries(NAMES.map(([f]) => [f, f.endsWith('.html') ? page('MARK') : f.endsWith('mock-data.json') ? '{}' : 'MARK']));

test('isPublicPath and the unit a name belongs to', () => {
    for (const [f, isPublic] of NAMES) assert.strictEqual(isPublicPath(f.split('/')), !!isPublic, f);
    for (const f of ['.Well-Known/x', '.well-known', 'MOCK-DATA.JSON']) assert.strictEqual(isPublicPath(f.split('/')), false, f);
    for (const [f, unit] of [['.git/a/b', '.git'], ['a/.env', 'a/.env'], ['.well-known/.x/y', '.well-known/.x'], ['.well-known/x', null], ['a/b', null]]) assert.strictEqual(dotUnit(f.split('/')), unit, f);
});

for (const dev of [false, true]) test(`the server (${dev ? 'dev' : 'production'}) answers like for a file that is not there`, async () => {
    for (const extra of [{}, { '404.html': page('MY 404') }]) await withSite({ ...SITE, ...extra }, { dev }, async ({ ask }) => {
        const same = (r) => [r.status, r.headers.get('content-type'), r.headers.get('cache-control'), r.body.replace(/<base[^>]*>/, '')];
        for (const [f, isPublic] of NAMES) {
            const r = await ask('/' + f);
            if (isPublic) assert.strictEqual(r.status, 200, f);
            else assert.deepStrictEqual(same(r), same(await ask(f.endsWith('.html') ? '/missing.html' : '/missing.txt')), f);
        }
        for (const url of ['/%2edraft.html', '/a/%2e%2e/.draft.html', '//.draft.html', '/.hidden/', '/.well-known/']) assert.strictEqual((await ask(url)).status, 404, url);
        assert.match((await ask('/.well-known/a.html')).body, /MARK/);
        assert.strictEqual((await ask('/.well-known/security.txt')).body, 'MARK');
    });
});

test('the CLI build leaves them out, with one warning a name, and deletes nothing', () => {
    const root = make({ ...SITE, '.git/HEAD': 'x' });
    const out = make({ '.git/HEAD': 'mine' });
    const r = spawnSync(process.execPath, [cli, root, out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    for (const [f, , built] of NAMES) if (!f.startsWith('.git/')) assert.strictEqual(fs.existsSync(path.join(out, f)), !!built, f);
    const lines = r.stderr.split('\n').filter(l => l.startsWith('Not exported'));
    assert.deepStrictEqual(lines.map(l => /: (\S+?)(?:\.? |$)/.exec(l)[1]).sort(), ['.draft.html', '.env', '.git/', '.hidden/', '.htaccess', '.well-known/.x', 'a/.env', 'a/.well-known/']);
    assert.match(lines.find(l => l.includes('.htaccess')), /put it into the output folder yourself/);
    assert.match(r.stderr, /\.git\/ is in the output folder\. If an earlier version/);
    assert.strictEqual(fs.readFileSync(path.join(out, '.git/HEAD'), 'utf8'), 'mine');
});

test('publishing over SSH sends .well-known and mock-data.json, and no other name that starts with "."', async () => {
    const root = make(SITE);
    const fake = createFakeSsh({ password: 'pw' });
    await publisher.publish({
        target: { host: '203.0.113.10', port: 22, user: 'ubuntu', domain: '' }, auth: { password: 'pw' }, projectPath: root, projectId: 'p1',
        log: () => { }, transport: fake.transport, keyStore: createKeyStore(), enginePath: engineDir
    });
    const sent = fake.events.filter(e => e.type === 'put' && /\/app\.new\//.test(e.remote)).map(e => e.remote.replace(/^.*\/app\.new\//, '')).sort();
    assert.deepStrictEqual(sent, NAMES.filter(n => n[3]).map(n => n[0]).sort());
});

// [data-t-include, the value, read]
const INCLUDES = [
    ['{?p}', '.env', 0], ['{?p}', './.env', 0], ['{?p}', 'a/.env', 0], ['{?p}', 'mock-data.json', 0], ['{?p}', '_parts/h.html', 1],
    ['.parts/{?p}.html', 'a', 1], ['.parts/{?p}.html', '.x', 0], ['.parts/{?p}.html', 'b/.x', 0], ['_parts/{?p}.html', 'h', 1],
    ['.parts/a.html', '', 1], ['mock-data.json', '', 1]
];
const PARTS = Object.fromEntries(['.env', 'a/.env', 'mock-data.json', '.parts/a.html', '.parts/.x.html', '.parts/b/.x.html', '_parts/h.html'].map(f => [f, f === 'mock-data.json' ? '"READ"' : 'READ']));

test('data-t-include: a "{ }" value cannot reach them, a path the author wrote can', async () => {
    const files = { ...PARTS, '.hid/s.html': 'READ' };
    const linked = [['{?p}', 'pub/s.html', 0], ['pub/{?p}.html', 's', 1], ['pub/s.html', '', 1]];
    const rows = process.platform === 'win32' ? INCLUDES : [...INCLUDES, ...linked]; // links need extra rights on Windows
    rows.forEach(([inc, value], i) => {
        files[`q${i}.html`] = page(`<p data-t-include="${inc}">old</p>`);
        files[`s${i}.html`] = page(`<p data-t-include="${inc.replace('{?p}', '{r.p}')}">old</p>`, source('r', `inc?id=${i}&_limit=1`));
    });
    files['_sys/data/inc.json'] = rows.map(([, p], i) => ({ id: String(i), p }));
    await withSite(files, { dev: true }, async ({ dir, ask }) => {
        if (rows !== INCLUDES) fs.symlinkSync('.hid', path.join(dir, 'pub'));
        const out = make({});
        spawnSync(process.execPath, [cli, dir, out]);
        for (const [i, [inc, value, read]] of rows.entries()) {
            const texts = [(await ask(`/q${i}.html?p=${encodeURIComponent(value)}`)).body, (await ask(`/s${i}.html`)).body, fs.readFileSync(path.join(out, `s${i}.html`), 'utf8')];
            for (const t of texts) assert.strictEqual(/READ/.test(dom(t).body.textContent), !!read, `${inc} ${value}`);
        }
    });
});

test('data-t-include in the browser follows the same rule', async () => {
    for (const [inc, value, read] of [...INCLUDES, ['{?p}', '%2eenv', 0], ['{?p}', 'a/%2eenv', 0]]) {
        const c = await csr(page(`<p data-t-include="${inc}">old</p>`), { url: 'http://localhost/?p=' + encodeURIComponent(value), files: { ...PARTS, '%2eenv': 'READ', 'a/%2eenv': 'READ' } });
        try { assert.strictEqual(/READ/.test(c.document.body.textContent), !!read, `${inc} ${value}`); } finally { c.cleanup(); }
    }
});

test('forms under such names give only the names of the password fields', async () => {
    const root = make({
        '.parts/x.html': '<form method="POST" action="_sys/data/t.json" data-t-access="public"><input type="password" name="pw"><input name="n" required></form>',
        '.git/x.html': '<form method="POST" action="_sys/data/t.json"><input type="password" name="git"></form>',
        '.a/node_modules/x.html': '<form method="POST" action="_sys/data/t.json"><input type="password" name="mod"></form>'
    });
    const schema = await scanner.scanProjectWriteSchema(root, () => null);
    assert.deepStrictEqual(schema.nameForms.get('t').flatMap(f => f.passwords), ['pw']);
    assert.deepStrictEqual([schema.size, schema.publicAccess.size, schema.allForms.size], [0, 0, 0]);
    write(root, { 'a.html': page('<form method="POST" action="_sys/data/t.json"><input name="n"></form>') });
    assert.deepStrictEqual(scanner.walkHtml(root), [path.join(root, 'a.html')], 'Studio does not list them');
});

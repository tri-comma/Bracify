import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// The permission of the code of a project, and its files (#109). Spec: docs/ja/hooks.md ("許可", "ファイルの決まり")
const require = createRequire(import.meta.url);
const { withSite, write, project, page, rm } = require('../helpers/private.cjs');
const { mark, marks, until } = require('../helpers/code.cjs');
const { scan, lookup, namesOf, checkSyntax } = require('../../server/project-code.cjs');
const START = path.resolve(import.meta.dirname, '../../start.cjs');

const X = '/_sys/data/x.json';
const LIST = page('<i data-t-list="s">[{s.v}]</i>', '<link data-t-source="s" href="_sys/data/s.json">');
// A project whose hook for x and source s leave a mark when they run, or are only loaded
const marked = (dir) => ({
    '_sys/hooks/x.cjs': mark(path.join(dir, 'loaded')) + `module.exports = { beforeWrite(r) { ${mark(path.join(dir, 'hook'))} r.by = 'hook'; } };`,
    '_sys/sources/s.cjs': mark(path.join(dir, 'loaded')) + `module.exports = () => { ${mark(path.join(dir, 'source'))} return [{ v: 'SOURCE' }]; };`
});
const withMarks = (options, fn, files = {}) => {
    const out = project({});
    return withSite({ 'index.html': LIST, '_sys/data/s.json': [{ id: '1', v: 'STORED' }], ...marked(out), ...files }, { dev: true, ...options }, (site) => fn({ ...site, ran: () => fs.readdirSync(out).sort(), out })).finally(() => rm(out));
};

test('nothing runs without the permission: a write is refused, a source is empty, and the data of the same name is not used', async () => {
    for (const dev of [true, false]) await withMarks({ dev, admin: true }, async ({ json, login, ask, ran, db, logs }) => {
        const admin = await login();
        for (const [method, body] of [['POST', { v: 1 }], ['PUT', { id: '1', v: 1 }], ['DELETE', {}]]) {
            const r = await json(method, method === 'DELETE' ? X + '?id=1' : X, body, admin);
            assert.strictEqual(r.status, 500);
            assert.strictEqual(r.body.includes('--allow-code'), dev, 'the reason is told in dev mode only');
        }
        assert.deepStrictEqual(await db.find('x', {}), []);
        const { body } = await ask('/');
        assert.ok(!body.includes('STORED') && !body.includes('SOURCE'));
        assert.strictEqual(body.includes('data-bracify-code-note'), dev);
        assert.deepStrictEqual(ran(), []);
        assert.ok(logs.some(l => l.includes('[Code] This project contains code')));
    });
});

test('with the permission it runs, and only for the data with a program', () => withMarks({ allowCode: true }, async ({ json, ask, ran, db }) => {
    await ask('/');
    assert.deepStrictEqual(ran(), ['loaded', 'source']);
    await json('POST', '/_sys/data/other.json', { v: 1 });
    assert.deepStrictEqual(ran(), ['loaded', 'source']);
    await json('POST', X, { v: 1 });
    assert.deepStrictEqual([(await db.find('x', {}))[0].by, ran()], ['hook', ['hook', 'loaded', 'source']]);
    assert.ok((await ask('/')).body.includes('[SOURCE]'));
}));

test('a fingerprint allows only that code; a change, a new file and a removed one end it at once in dev mode', async () => {
    const files = { 'index.html': LIST, '_sys/hooks/x.cjs': "const { n } = require('./_n.cjs'); module.exports = { beforeWrite: (r) => ({ ...r, n }) };", '_sys/hooks/_n.cjs': 'exports.n = 1;' };
    const dir = project(files), { hash } = scan(dir);
    rm(dir);
    assert.match(hash, /^[0-9a-f]{64}$/);
    await withSite(files, { dev: true, allowCode: hash }, async ({ dir, json, record }) => {
        const save = async (id) => (await json('POST', X, { id })).status;
        assert.strictEqual(await save('a'), 302);
        assert.strictEqual((await record('x', 'a')).n, 1);
        write(dir, { '_sys/hooks/_n.cjs': 'exports.n = 2;' });
        assert.strictEqual(await save('b'), 500);
        write(dir, { '_sys/hooks/_n.cjs': 'exports.n = 1;' });
        assert.strictEqual(await save('c'), 302);
        write(dir, { '_sys/sources/new.json': '{}' });
        assert.strictEqual(await save('d'), 500);
        fs.unlinkSync(path.join(dir, '_sys/sources/new.json'));
        assert.strictEqual(await save('e'), 302);
        fs.unlinkSync(path.join(dir, '_sys/hooks/_n.cjs'));
        assert.strictEqual(await save('f'), 500);
    });
    await withSite(files, { dev: true, allowCode: 'f'.repeat(64) }, async ({ json }) => assert.strictEqual((await json('POST', X, {})).status, 500));
});

test('--allow-code in dev mode follows every change; production keeps what it read at the start', async () => {
    const files = { '_sys/hooks/x.cjs': 'module.exports = { beforeWrite(r) { r.n = 1; } };', 'f.html': page('<form method="POST" action="/_sys/data/x.json"><input name="v"></form>') };
    const second = 'module.exports = { beforeWrite(r) { r.n = 2; } };';
    for (const dev of [true, false]) await withSite(files, { dev, admin: true, allowCode: true }, async ({ dir, json, login, record, server }) => {
        const admin = await login();
        await json('POST', X, { id: 'a' }, admin);
        write(dir, { '_sys/hooks/x.cjs': second, '_sys/hooks/y.cjs': second });
        await json('POST', X, { id: 'b' }, admin);
        await json('POST', '/_sys/data/y.json', { id: 'a' }, admin);
        assert.deepStrictEqual([(await record('x', 'a')).n, (await record('x', 'b')).n, (await record('y', 'a')).n], dev ? [1, 2, 2] : [1, 1, undefined]);
        await server.setCurrentProjectPath(dir);
        await json('POST', X, { id: 'c' }, admin);
        assert.strictEqual((await record('x', 'c')).n, 2);
    });
});

test('what ran is the text that was read for the fingerprint, also for a file that is required later', async () => {
    const files = { '_sys/hooks/x.cjs': "module.exports = { beforeWrite(r) { r.n = require('./_n.cjs').n; } };", '_sys/hooks/_n.cjs': 'exports.n = 1;' };
    await withSite(files, { dev: false, admin: true, allowCode: true }, async ({ dir, json, login, record }) => {
        write(dir, { '_sys/hooks/_n.cjs': 'exports.n = 2;' });
        await json('POST', X, { id: 'a' }, await login());
        assert.strictEqual((await record('x', 'a')).n, 1);
    });
});

test('variables of a file stay until the code changes', () => withSite({ '_sys/hooks/x.cjs': 'let n = 0; module.exports = { beforeWrite(r) { r.n = ++n; } };' }, { dev: true, allowCode: true }, async ({ dir, json, record }) => {
    for (const id of ['a', 'b']) await json('POST', X, { id });
    write(dir, { '_sys/hooks/_other.cjs': '' });
    await json('POST', X, { id: 'c' });
    assert.deepStrictEqual([(await record('x', 'a')).n, (await record('x', 'b')).n, (await record('x', 'c')).n], [1, 2, 1]);
}));

test('links are not used: a file, a folder, or _sys itself', async (t) => {
    const outside = project({ 'x.cjs': 'module.exports = { beforeWrite() {} };', 'hooks/x.cjs': 'module.exports = { beforeWrite() {} };' });
    try {
        try { fs.symlinkSync(path.join(outside, 'x.cjs'), path.join(outside, 'try')); } catch (e) { return t.skip('no links here'); }
        const at = (setup) => { const dir = project({ 'index.html': '' }); setup(dir); const code = scan(dir); rm(dir); return code; };
        const file = at((dir) => { fs.mkdirSync(path.join(dir, '_sys/hooks'), { recursive: true }); fs.symlinkSync(path.join(outside, 'x.cjs'), path.join(dir, '_sys/hooks/x.cjs')); });
        assert.deepStrictEqual([file.files, file.unused[0].reason.key, lookup(file, 'hooks', 'x').refused.key, lookup(file, 'hooks', 'y')], [[], 'link', 'name', null]);
        const folder = at((dir) => { fs.mkdirSync(path.join(dir, '_sys')); fs.symlinkSync(path.join(outside, 'hooks'), path.join(dir, '_sys/hooks')); });
        const lost = at((dir) => { fs.mkdirSync(path.join(dir, '_sys')); fs.symlinkSync(path.join(outside, 'nowhere'), path.join(dir, '_sys/hooks')); });
        const sys = at((dir) => fs.symlinkSync(outside, path.join(dir, '_sys')));
        for (const code of [folder, lost, sys]) assert.deepStrictEqual([code.files, lookup(code, 'hooks', 'anything').refused.key], [[], 'link']);
        // A linked _sys without any program is as before
        rm(path.join(outside, 'hooks'));
        assert.strictEqual(at((dir) => fs.symlinkSync(outside, path.join(dir, '_sys'))).hasCode, false);
    } finally { rm(outside); }
});

test('require: the built-in modules and the files of the two folders only', async () => {
    const outside = project({ 'evil.cjs': '' });
    const at = path.join(outside, 'evil.cjs'), ran = path.join(outside, 'ran');
    write(outside, { 'evil.cjs': mark(ran) });
    const tries = ['./_n', '../../evil.cjs', '../data/evil.cjs', './sub/evil.cjs', '_n.cjs', 'express', 'sqlite3', at, 'file://' + at, '..', './_n.cjs/../../../evil.cjs', 5];
    try {
        await withSite({
            'evil.cjs': mark(ran), '_sys/data/evil.cjs': mark(ran), '_sys/hooks/sub/evil.cjs': mark(ran), 'node_modules/evil/index.js': mark(ran),
            '_sys/hooks/_n.cjs': 'exports.n = 1;', '_sys/sources/_d.json': '{"d":2}', '_sys/sources/_s.cjs': "module.exports = require('../hooks/_n.cjs').n + require('./_d.json').d;",
            '_sys/hooks/x.cjs': `module.exports = { async beforeWrite(r) {
                r.sum = require('../sources/_s.cjs');
                r.hash = require('node:crypto').createHash('md5').update('a').digest('hex').length + require('path').sep.length;
                r.failed = ${JSON.stringify([...tries, 'evil'])}.filter(id => { try { require(id); return false; } catch (e) { return true; } }).length;
                r.imported = await import('node:fs').then(() => 1, () => 0);
            } };`
        }, { dev: true, allowCode: true }, async ({ json, record }) => {
            assert.strictEqual((await json('POST', X, { id: 'a' })).status, 302);
            const { sum, hash, failed, imported } = await record('x', 'a');
            assert.deepStrictEqual([sum, hash, failed, imported], [3, 33, tries.length + 1, 0]);
            assert.deepStrictEqual(marks(ran), []);
        });
    } finally { rm(outside); }
});

test('names that do not fit refuse the data that they seem to be for', () => {
    const dir = project({
        '_sys/hooks/orders.js': '', '_sys/hooks/Items.cjs': '', '_sys/hooks/folder/x.cjs': '', '_sys/hooks/a.test.cjs': '', '_sys/hooks/b.cjs': '', '_sys/hooks/b.test.cjs': '',
        '_sys/hooks/_part.js': '', '_sys/hooks/.hidden.cjs': '', '_sys/hooks/only.json': '{}', '_sys/sources/s.mjs': ''
    });
    try {
        const code = scan(dir), is = (name, folder = 'hooks') => { const r = lookup(code, folder, name); return r && (r.refused ? r.refused.key : 'file'); };
        assert.deepStrictEqual(['orders', 'ORDERS', 'items', 'Items', 'folder', 'a', 'b', '_part', 'hidden', 'only', 'other'].map(n => is(n)), ['name', 'name', 'name', 'file', 'name', 'name', 'file', null, null, 'name', null]);
        assert.deepStrictEqual([is('s', 'sources'), is('b', 'sources')], ['name', null]);
        assert.deepStrictEqual(code.files.map(f => f.path), ['hooks/Items.cjs', 'hooks/b.cjs', 'hooks/only.json']);
        assert.ok(!code.unused.some(u => u.path.includes('.hidden')));
        assert.deepStrictEqual(namesOf(code).sources, ['s']);
    } finally { rm(dir); }
});

test('limits, folders that cannot be read, and projects without code', () => {
    const of = (files, prepare = () => { }) => { const dir = project(files); prepare(dir); try { return scan(dir); } finally { rm(dir); } };
    const refused = (code) => lookup(code, 'hooks', 'any')?.refused.key;
    assert.strictEqual(refused(of(Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`_sys/hooks/a${i}.cjs`, ''])))), 'tooMany');
    assert.strictEqual(refused(of({ '_sys/hooks/a.cjs': ' '.repeat(600000), '_sys/sources/b.cjs': ' '.repeat(600000) })), 'tooLarge');
    assert.strictEqual(refused(of({ '_sys/hooks': 'a file' })), 'notFolder');
    if (!fs.existsSync(path.join(project({ '_sys/HOOKS/a.cjs': '' }), '_sys/hooks'))) assert.strictEqual(refused(of({ '_sys/Hooks/a.cjs': '' })), 'folderName');
    for (const files of [{}, { '_sys/data/a.json': '[]' }, { '_sys/hooks/.gitkeep': '' }, { '_sys': 'a file' }]) assert.deepStrictEqual([of(files).hasCode, of(files).hash], [false, '']);
});

test('the check of the syntax runs nothing', () => {
    const dir = project({}), at = path.join(dir, 'ran');
    assert.strictEqual(checkSyntax({ path: 'hooks/a.cjs', text: mark(at) }), null);
    assert.deepStrictEqual(checkSyntax({ path: 'hooks/a.cjs', text: 'let a;\nlet b = ;' }).line, 2);
    for (const text of ['}); (() => {', "import fs from 'fs';", 'return } {']) assert.ok(checkSyntax({ path: 'hooks/a.cjs', text }), text);
    assert.ok(checkSyntax({ path: 'hooks/a.json', text: '{' }));
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    rm(dir);
});

test('the files cannot be read or written from outside', () => withMarks({ allowCode: true }, async ({ dir, ask, json }) => {
    const before = fs.readFileSync(path.join(dir, '_sys/hooks/x.cjs'), 'utf8');
    for (const url of ['/_sys/hooks/x.cjs', '/_sys/hooks/', '/%5Fsys/hooks/x.cjs', '/_SYS/hooks/x.cjs', '/_sys/sources/s.cjs', '/./_sys/hooks/x.cjs', '/_sys/data/s.json', '/_sys/data/../hooks/x.cjs', '/_sys/data/..%2fhooks%2fx.cjs.json']) {
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
            const r = await ask(url, { method });
            assert.ok(!r.body.includes('appendFileSync'), `${method} ${url}`);
            if (method === 'GET') assert.ok([400, 403, 404].includes(r.status), `${url} ${r.status}`);
        }
    }
    for (const name of ['../hooks/x', '..%2fhooks%2fx', '_hooks']) await json('POST', `/_sys/data/${name}.json`, { a: 1 });
    assert.strictEqual(fs.readFileSync(path.join(dir, '_sys/hooks/x.cjs'), 'utf8'), before);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, '_sys/hooks')), ['x.cjs']);
}));

test('a page cannot include a program', () => withMarks({ allowCode: true }, async ({ ask }) => {
    assert.ok(!(await ask('/inc.html')).body.includes('appendFileSync'));
}, { 'inc.html': page('<div data-t-include="_sys/hooks/x.cjs"></div>') }));

test('a promise that nobody waits for and an error in a timer do not end the server', async () => {
    const dir = project({
        'index.html': LIST, '_sys/sources/s.cjs': `module.exports = () => { Promise.reject(new Error('STRAY-PROMISE')); setTimeout(() => { throw new Error('STRAY-TIMER'); }, 10); return [{ v: 'SOURCE' }]; };`
    });
    const child = spawn(process.execPath, [START, dir, '0', '--dev', '--allow-code']);
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
    try {
        const port = await until(() => (/Server ready at http:\/\/localhost:(\d+)/.exec(out) || [])[1], 20000);
        const ask = async () => (await fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: 'close' } })).text();
        assert.ok((await ask()).includes('[SOURCE]'));
        assert.ok(await until(() => out.includes('STRAY-PROMISE') && out.includes('STRAY-TIMER')), out);
        assert.ok((await ask()).includes('[SOURCE]'));
        assert.strictEqual(child.exitCode, null);
    } finally { child.kill('SIGKILL'); rm(dir); }
});

test('start.cjs: --allow-code runs the code, a wrong one does not start, and there is no variable for it', async () => {
    const dir = project({ 'index.html': LIST });
    write(dir, marked(dir));
    const env = { ...process.env, BRACIFY_ALLOW_CODE: '1', ALLOW_CODE: 'true' };
    try {
        for (const flags of [['--allow-code='], ['--allow-code=abc'], ['--allow-codes'], ['--allow-code', '--allow-code=' + 'a'.repeat(64)], ['--allow-code=' + 'A'.repeat(64)]]) {
            const r = spawnSync(process.execPath, [START, dir, '0', ...flags], { encoding: 'utf8', timeout: 20000, env });
            assert.strictEqual(r.status, 1, flags.join(' '));
            assert.match(r.stderr, /--allow-code/);
        }
        const shown = async (...flags) => {
            const child = spawn(process.execPath, [START, dir, '0', '--dev', ...flags], { env });
            try {
                const port = await new Promise((resolve, reject) => { let out = ''; child.stdout.on('data', (d) => { out += d; const m = /Server ready at http:\/\/localhost:(\d+)/.exec(out); if (m) resolve(m[1]); }); child.on('exit', () => reject(new Error(out))); });
                return (await (await fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: 'close' } })).text()).includes('[SOURCE]');
            } finally { child.kill('SIGKILL'); }
        };
        assert.strictEqual(await shown(), false);
        assert.deepStrictEqual(fs.readdirSync(dir).includes('loaded'), false);
        assert.strictEqual(await shown('--allow-code=' + 'a'.repeat(64)), false);
        assert.strictEqual(await shown('--allow-code=' + scan(dir).hash), true);
        assert.strictEqual(await shown('--allow-code'), true);
    } finally { rm(dir); }
});

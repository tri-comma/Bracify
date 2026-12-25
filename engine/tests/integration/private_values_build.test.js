import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Password fields in the static build (CLI, Studio export) and what an older export left in the folder.
// Spec: docs/ja/deployment.md ("CLI ビルド", "Studio から静的サイトとして書き出す"), docs/ja/data-api.md ("パスワードの項目").
const require = createRequire(import.meta.url);
const { ADMIN, page, source, dom, rm, write, project, withSite } = require('../helpers/private.cjs');
const staticBuild = require('../../server/static-build.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, '../../../cli/index.js');
const STUDIO = path.resolve(here, '../../../studio');

const roots = [];
const make = (files = {}) => { const d = project(files); roots.push(d); return d; };
after(() => roots.forEach(rm));
const tree = (dir, at = '') => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap(e => e.isDirectory() ? tree(dir, at + e.name + '/') : [at + e.name]).sort();

const USERS = [{ id: '1', name: 'Ann', email: 'a@x', password: 'zeta', user: { pw: 'k1', n: 'x' } }, { id: '2', name: 'Bob', email: 'b@x', password: 'alpha' }];
const FORMS = page('<form method="POST" action="_sys/data/users.json"><input type="password" name="password"><input type="password" name="user[pw]"></form><form method="POST" action="_sys/data/msgs.json" data-t-notify><input type="password" name="password"><input type="file" name="photo"></form>');
const list = (query, body = '<p data-t-list="r">{r.name}[{r.password}]</p><b>{r._total}</b>') => page(body, source('r', query));
const PAGES = {
    'forms.html': FORMS, 'all.html': list('users'), 'msgs.html': list('msgs', '<p data-t-list="r">{r.name}[{r.password}][{r.photo.name}]</p>'), 'login.html': list('users').replace('<head>', '<head>' + ADMIN),
    'right.html': list('users?email=a@x&password=zeta'), 'wrong.html': list('users?email=a@x&password=z*'), 'only.html': list('users?password=zeta'), 'sort.html': list('users?_sort=password'),
    'parent.html': list('users?user=x'), 'found.html': list('users?_q=zeta')
};
const EXPECTED = { all: 'Ann[]Bob[]2', msgs: 'Ann[][]Bob[][]', right: 'Ann[]1', wrong: '0', only: '0', sort: 'Ann[]Bob[]2', parent: '0', found: '0' };
const MSGS = USERS.map(u => ({ ...u, photo: { url: '/_sys/files/AAAAAAAAAAAAAAAAAAAAAA', name: 'cat.png' } }));

for (const mock of [false, true]) test(`the build hands no password to a page (${mock ? 'mock-data.json' : 'the data of the project'})`, async () => {
    const root = make({ ...PAGES, ...(mock ? { 'mock-data.json': { r: MSGS } } : { '_sys/data/users.json': USERS, '_sys/data/msgs.json': MSGS }) });
    const out = make();
    const result = await staticBuild.build({ inputDir: root, outputDir: out });
    assert.deepStrictEqual(result.errors, []);
    for (const f of result.files) assert.doesNotMatch(fs.readFileSync(path.join(out, f), 'utf8'), /alpha/, f);
    for (const [name, text] of Object.entries(EXPECTED)) {
        const file = path.join(out, name + '.html');
        const html = fs.readFileSync(file, 'utf8');
        assert.strictEqual(dom(html).body.textContent, text, name);
        const state = dom(html).getElementById('__bracify_state__');
        assert.doesNotMatch(state ? state.textContent : '', name === 'msgs' ? /zeta|alpha|cat\.png/ : /zeta|alpha|k1/, name);
    }
});

test('mock-data.json: names without a data-t-source, a name that is not the entity, one record, and other sources', async () => {
    const root = make({
        'forms.html': FORMS, 'mock-data.json': { users: USERS, people: USERS, one: { name: 'One', password: 'x' }, text: 'plain', msgs: MSGS[0] },
        'none.html': page('<p data-t-list="users">{users.name}[{users.password}]</p>{one.name} {text} {msgs.name}[{msgs.password}]'),
        'other.html': page('<p data-t-list="people">{people.name}[{people.password}]</p>', source('people', 'users?_sort=name&_order=desc')),
        'limit.html': page('{users.name}', source('users', 'users?id=2&_limit=1'))
    });
    const out = make();
    await staticBuild.build({ inputDir: root, outputDir: out });
    const read = (f) => fs.readFileSync(path.join(out, f), 'utf8');
    assert.strictEqual(dom(read('none.html')).body.textContent, 'Ann[]Bob[]One plain Ann[]');
    assert.strictEqual(dom(read('other.html')).body.textContent, 'Bob[]Ann[]');
    assert.strictEqual(dom(read('limit.html')).body.textContent, 'Bob');
    for (const f of ['none.html', 'other.html']) assert.doesNotMatch(read(f), /zeta|alpha|k1/);
});

test('mock-data.json: a name that is not the entity has the password fields of both', async () => {
    const people = [{ id: '1', name: 'Ann', secret: 'b-one', password: 'zeta' }, { id: '2', name: 'Bob', secret: 'a-two', password: 'alpha' }];
    const show = (query, name = 'users') => page(`<p data-t-list="${name}">{${name}.name}[{${name}.password}|{${name}.secret}]</p><b>{${name}._total}</b>`, source(name, query));
    const root = make({
        'forms.html': page('<form method="POST" action="_sys/data/people.json"><input type="password" name="secret"></form><form method="POST" action="_sys/data/users.json"><input type="password" name="password"></form>'),
        'mock-data.json': { users: people, single: people[0] },
        'a.html': show('people'), 'sort.html': show('people?_sort=password'), 'sort2.html': show('people?_sort=secret'), 'if.html': show('people?password=zeta'), 'if2.html': show('people?secret=b-one'), 'gt.html': show('people?name=Ann&password:gt=a'),
        'login.html': show('people?name=Ann&password=zeta'), 'find.html': show('people?_q=zeta'), 'find2.html': show('people?_q=a-two')
    });
    const out = make();
    await staticBuild.build({ inputDir: root, outputDir: out });
    const read = (f) => fs.readFileSync(path.join(out, f + '.html'), 'utf8');
    const expected = { a: 'Ann[|]Bob[|]2', sort: 'Ann[|]Bob[|]2', sort2: 'Ann[|]Bob[|]2', if: '0', if2: '0', gt: '0', login: 'Ann[|]1', find: '0', find2: '0' };
    for (const [name, text] of Object.entries(expected)) {
        assert.strictEqual(dom(read(name)).body.textContent, text, name);
        assert.doesNotMatch(dom(read(name)).getElementById('__bracify_state__').textContent, /zeta|alpha|b-one|a-two/, name);
    }
});

test('the page state of the build is whole whatever the data hold', async () => {
    const text = "A$'B$`C$&D$$</head></script>";
    const root = make({ '_sys/data/t.json': [{ id: '1', t: text }], 'a.html': page('<p>{r.0.t}</p>', source('r', 't')), 'b.html': source('r', 't') + '<p>{r.0.t}</p>' });
    const out = make();
    await staticBuild.build({ inputDir: root, outputDir: out });
    for (const f of ['a.html', 'b.html']) {
        const d = dom(fs.readFileSync(path.join(out, f), 'utf8'));
        assert.strictEqual(JSON.parse(d.querySelector('head > #__bracify_state__').textContent).data.r[0].t, text);
        assert.strictEqual(d.body.textContent.trim(), text);
    }
});

test('the forms cannot be read (a page, a part, a folder): nothing is written or deleted, and the CLI ends with 1 and the reason', () => {
    const files = { ...PAGES, '_sys/data/users.json': USERS, 'part.html': page('<form method="POST" action="_sys/data/users.json"><div data-t-include="_parts/pw.html"></div></form>'), '_parts/pw.html': '<input type="password" name="name">', 'dir/x.html': 'x' };
    const tools = make({ 'lock.cjs': "const fs = require('fs'); for (const m of ['readFileSync', 'readdirSync']) { const real = fs[m]; fs[m] = function (p, ...a) { if (String(p).replace(/\\\\/g, '/').endsWith(process.env.LOCKED)) throw Object.assign(new Error(process.env.CODE), { code: process.env.CODE }); return real.call(this, p, ...a); }; }" });
    for (const [locked, code, reason] of [['/forms.html', 'EBUSY', 'forms.html: another program is using it (EBUSY)'], ['/_parts/pw.html', 'EACCES', '_parts/pw.html: no permission to read it (EACCES)'], ['/dir', 'EIO', 'dir: it cannot be read (EIO)']]) {
        const root = make(files), out = make({ 'old.txt': 'x' });
        const r = spawnSync(process.execPath, ['-r', path.join(tools, 'lock.cjs'), cli, root, out], { encoding: 'utf8', env: { ...process.env, LOCKED: locked, CODE: code } });
        assert.strictEqual(r.status, 1, locked);
        assert.ok(r.stderr.includes(`could not be read (${reason})`) && r.stderr.includes('Nothing was exported'), r.stderr);
        assert.ok(!r.stderr.includes(root), 'no path of this computer');
        assert.deepStrictEqual(tree(out), ['old.txt'], locked);
    }
});

// --- The Studio export ---
const OLD = ['.env', '.git/HEAD', '.git/refs/x', '.htaccess', '.nojekyll', 'a/.env', 'index.html'];
const sha = (s) => require('node:crypto').createHash('sha256').update(s).digest('hex');
const withStudio = async (fn) => {
    const files = {};
    const walk = (at) => { for (const e of fs.readdirSync(path.join(STUDIO, at), { withFileTypes: true })) { if (at === '' && e.name === '_sys') continue; if (e.isDirectory()) walk(at + e.name + '/'); else files[at + e.name] = fs.readFileSync(path.join(STUDIO, at + e.name), 'utf8'); } };
    walk('');
    await withSite(files, { manageProjects: true }, fn);
};
// A project that an earlier version exported with all of its names, and the folder it was exported to
const exported = async ({ server, db }, id, now = {}) => {
    const root = make(Object.fromEntries(OLD.map(f => [f, f === 'index.html' ? page('x') : f])));
    const out = make(Object.fromEntries(OLD.map(f => [f, f])));
    write(out, now);
    await registerProject(server, { id, name: id, path: root, port: '0', status: 'stopped' });
    const rec = (await db.find('projects', { id }))[0];
    await db.save('projects', id, { ...rec, exportDir: out, exportFiles: { dir: out, files: OLD, hashes: Object.fromEntries(OLD.map(f => [f, sha(f)])), at: '2026-01-01T00:00:00.000Z' } });
    return { root, out };
};
const run = async ({ post }, id, dir) => decodeURIComponent((await post('/_sys/studio/export?project=' + id, { dir })).headers.get('location'));
const recorded = async ({ db }, id) => (await db.find('projects', { id }))[0].exportFiles;

test('Studio shows what is not exported before the export', async () => {
    await withStudio(async (studio) => {
        const { root } = await exported(studio, 'p');
        const card = async () => { const label = Array.from(dom((await studio.ask('/export.html?project=p')).body).querySelectorAll('.section-label')).find(e => e.textContent === 'Not exported'); return label && label.parentElement; };
        const first = await card();
        assert.deepStrictEqual(Array.from(first.querySelectorAll('li'), e => e.textContent.trim()), ['.env', '.git/', '.htaccess', '.nojekyll', 'a/.env']);
        assert.match(first.textContent, /put it into the export folder yourself/);
        assert.doesNotMatch(first.outerHTML, /#ef4444/);
        rm(path.join(root, '.htaccess')); rm(path.join(root, '.nojekyll'));
        assert.doesNotMatch((await card()).textContent, /put it into the export folder/);
        for (const f of ['.env', '.git', 'a']) rm(path.join(root, f));
        assert.strictEqual(await card(), undefined);
    });
});

test('Studio deletes what an earlier version exported when all of it is unchanged, but not .htaccess and .nojekyll', async () => {
    await withStudio(async (studio) => {
        const { out } = await exported(studio, 'p');
        write(out, { 'index.html': 'index.html' });
        assert.match(await run(studio, 'p', out), /exported=2$/);
        assert.deepStrictEqual(tree(out), ['.htaccess', '.nojekyll', 'bracify.js', 'index.html']);
        assert.ok(!fs.existsSync(path.join(out, '.git')) && !fs.existsSync(path.join(out, 'a')));
        assert.deepStrictEqual((await recorded(studio, 'p')).files.sort(), ['bracify.js', 'index.html']);
        await run(studio, 'p', out);
        assert.ok(fs.existsSync(path.join(out, '.htaccess')), 'from now on a file of the user');
    });
});

test('Studio deletes nothing of a name that changed, and says so every time until it is gone', async () => {
    await withStudio(async (studio) => {
        for (const [id, now, units] of [['added', { '.git/index': 'mine' }, ['.git/']], ['changed', { '.git/HEAD': 'mine', 'a/.env': 'mine' }, ['.git/', 'a/.env']]]) {
            const { out } = await exported(studio, id, now);
            const before = tree(out).filter(f => units.some(u => f.startsWith(u)));
            for (let i = 0; i < 2; i++) {
                const said = await run(studio, id, out);
                assert.ok(units.every(u => said.includes(u)) && /check them before you upload/.test(said), said);
                assert.ok(!said.includes('.htaccess') && !/still has them: [^:]*(?<!a\/)\.env/.test(said), said);
                assert.deepStrictEqual(tree(out).filter(f => units.some(u => f.startsWith(u))), before);
                assert.ok(!fs.existsSync(path.join(out, '.env')));
                assert.strictEqual((await recorded(studio, id)).hashes['.git/HEAD'], sha('.git/HEAD'));
            }
            for (const u of units) rm(path.join(out, u));
            assert.match(await run(studio, id, out), /exported=2$/);
            assert.ok(!(await recorded(studio, id)).files.some(f => f.includes('.git') || f.includes('.env')));
        }
    });
});

test('Studio: the forms cannot be read', async (t) => {
    await withStudio(async (studio) => {
        const { root, out } = await exported(studio, 'p', { '.git/index': 'mine' });
        write(root, { 'locked.html': 'x' });
        const before = tree(out);
        const real = fs.readFileSync;
        t.mock.method(fs, 'readFileSync', function (p, ...a) { if (path.basename(String(p)) === 'locked.html') throw Object.assign(new Error('EBUSY'), { code: 'EBUSY', path: String(p) }); return real.call(this, p, ...a); });
        const said = await run(studio, 'p', out);
        assert.match(said, /locked\.html.*Nothing was exported/);
        assert.doesNotMatch(said, /files written so far/);
        assert.deepStrictEqual(tree(out), before);
        t.mock.restoreAll();
        assert.match(await run(studio, 'p', out), /\.git\//, 'still recorded');
    });
});

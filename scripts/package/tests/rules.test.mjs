import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, hostTarget, layout, zipName } from '../common.mjs';
import { CUT, allowedAtTop, allowedInResources, forbiddenName, keepPackageFile, keepRepoFile, listFiles, runtimePackages } from '../rules.mjs';

const LINUX = hostTarget('linux', 'x64');
const noWarning = (message) => assert.fail(message);

test('repository files: tests and dot files stay out, everything else gets in, also files that are new', () => {
    for (const rel of ['main.js', 'a-new-file.js', 'server/db/index.cjs', '_parts/head.html', 'latest.js', 'lib/contest/a.js', 'server/test.js']) assert.ok(keepRepoFile(rel), rel);
    for (const rel of ['tests/a.js', 'server/test/a.js', 'server/a.test.js', 'a.test.mjs', '.env', '.github/a.yml', 'server/.hidden/a.js']) assert.ok(!keepRepoFile(rel), rel);
});

test('npm package files: tests, dot files, logs, maps and keys stay out', () => {
    for (const rel of ['package.json', 'lib/index.js', 'LICENSE', 'README.md', 'lib/test.js']) assert.ok(keepPackageFile('ssh2', rel), rel);
    for (const rel of ['test/a.js', 'lib/__tests__/a.js', 'Tests/a.js', '.npmignore', '.bin/x', 'a.js.map', 'debug.log', 'a.pem', 'a.KEY', 'a.ppk']) assert.ok(!keepPackageFile('ssh2', rel), rel);
});

test('sqlite3: only what is used at run time', () => {
    for (const rel of ['lib/sqlite3.js', 'LICENSE', 'package.json', 'build/Release/node_sqlite3.node']) assert.ok(keepPackageFile('sqlite3', rel), rel);
    for (const rel of ['src/a.cc', 'deps/sqlite.tar.gz', 'binding.gyp', 'build/Release/obj/a.node', 'build/config.gypi']) assert.ok(!keepPackageFile('sqlite3', rel), rel);
});

test('names that are never allowed', () => {
    for (const rel of ['a/.env', 'a/.env.local', '.git/config', 'a/.gitignore', '.npmrc', 'a/data.db', 'a/data.db-wal', 'a.log', 'id_rsa', 'a/id_ed25519.pub', 'a.pem', 'a.key', 'session.key', 'a.ppk', 'secrets.json', 'x/tests/a.js', 'a/.DS_Store', 'a/Thumbs.db', 'a.sqlite', 'a.sqlite3', 'a.sqlite-wal']) assert.ok(forbiddenName(rel), rel);
    for (const rel of ['app/main.js', 'studio/data/a.json', 'lib/db/index.cjs', 'lib/keys.js', 'lib/id_list.js', 'locales/en.pak', 'drivers/sqlite.cjs', 'lib/sqlite3.js', 'node_sqlite3.node']) assert.strictEqual(forbiddenName(rel), null, rel);
});

test('what may be directly in the unpacked folder and in resources', () => {
    const ours = ['LICENSE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'THIRD-PARTY-NOTICES.txt'];
    // As in the packages of Electron 45
    const top = {
        win32: ['Bracify Studio.exe', 'chrome_100_percent.pak', 'd3dcompiler_47.dll', 'electron_wer.dll', 'vulkan-1.dll', 'icudtl.dat', 'locales', 'resources', 'snapshot_blob.bin', 'vk_swiftshader_icd.json'],
        darwin: ['Bracify Studio.app'],
        linux: ['bracify-studio', 'chrome-sandbox', 'chrome_crashpad_handler', 'libffmpeg.so', 'libvulkan.so.1', 'resources.pak', 'locales', 'resources', 'icudtl.dat']
    };
    for (const [platform, known] of Object.entries(top)) {
        for (const n of [...ours, ...known]) assert.ok(allowedAtTop(n, { platform }), `${platform} ${n}`);
        for (const n of ['LICENSE', 'version', 'notes.txt', 'data.json', 'gui', '.env', 'a.js', 'LICENSE.txt.bak']) assert.ok(!allowedAtTop(n, { platform }), `${platform} ${n}`);
        for (const n of ['app', 'studio', 'templates', 'node_modules']) assert.ok(allowedInResources(n, { platform }), n);
        for (const n of ['engine', 'app.asar', 'default_app.asar', 'notes.txt', 'app2']) assert.ok(!allowedInResources(n, { platform }), n);
        for (const n of ['electron.icns', 'en.lproj', 'zh_CN.lproj', 'es_419.lproj']) assert.strictEqual(allowedInResources(n, { platform }), platform === 'darwin', n);
    }
    assert.ok(!allowedAtTop('locales', { platform: 'darwin' }));
});

// A small lock file: gui needs a and socket.io, engine needs b; both socket.io and a need shared
const smallLock = () => ({
    packages: {
        'gui': { dependencies: { a: '1', 'socket.io': '1', '@x/engine': '1' } },
        'engine': { dependencies: { b: '1' }, devDependencies: { dev: '1' } },
        'node_modules/@x/engine': { link: true, resolved: 'engine' },
        'node_modules/a': { version: '1.0.0', dependencies: { shared: '1' } },
        'node_modules/b': { version: '1.0.0' },
        'gui/node_modules/b': { version: '2.0.0' },
        'node_modules/dev': { version: '1.0.0' },
        'node_modules/shared': { version: '1.0.0' },
        'node_modules/socket.io': { version: '1.0.0', dependencies: { shared: '1', 'only-socket': '1' } },
        'node_modules/only-socket': { version: '1.0.0' }
    }
});
const SMALL_CUT = { gui: ['socket.io'] };
const paths = (lock, target = LINUX, warn = noWarning, cut = SMALL_CUT) => runtimePackages(lock, target, warn, cut).map(p => p.path);

test('lock file: what is behind a cut is left out, except what something else needs', () => {
    assert.deepStrictEqual(paths(smallLock()), ['node_modules/a', 'node_modules/b', 'node_modules/shared']);
});

test('lock file: a new dependency gets in by itself, the nearest version first', () => {
    const lock = smallLock();
    lock.packages.gui.dependencies.b = '2';
    lock.packages['node_modules/a'].dependencies.added = '1';
    lock.packages['node_modules/added'] = { version: '1.0.0' };
    assert.deepStrictEqual(paths(lock), ['app/node_modules/b', 'node_modules/a', 'node_modules/added', 'node_modules/b', 'node_modules/shared']);
});

test('lock file: a cut that is not needed any more is a warning; a missing dependency stops the build', () => {
    const lock = smallLock();
    delete lock.packages.gui.dependencies['socket.io'];
    const warnings = [];
    paths(lock, LINUX, m => warnings.push(m));
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /socket\.io/);

    delete lock.packages['node_modules/shared'];
    assert.throws(() => paths(lock, LINUX, () => { }), /no "shared", which node_modules\/a needs/);
});

test('lock file: optional dependencies may be missing or for another system', () => {
    const lock = smallLock();
    lock.packages['node_modules/a'].optionalDependencies = { gone: '1', mac: '1', notwin: '1' };
    lock.packages['node_modules/mac'] = { version: '1.0.0', os: ['darwin'] };
    lock.packages['node_modules/notwin'] = { version: '1.0.0', os: ['!win32'] };
    const optional = (target) => paths(lock, target).filter(p => /mac|notwin|gone/.test(p));
    assert.deepStrictEqual(optional(LINUX), ['node_modules/notwin']);
    assert.deepStrictEqual(optional(hostTarget('darwin', 'arm64')), ['node_modules/mac', 'node_modules/notwin']);
    assert.deepStrictEqual(optional(hostTarget('win32', 'x64')), []);
});

test('the real lock file: the packages Studio needs are in, the cut ones are not', (t) => {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    for (const target of [LINUX, hostTarget('win32', 'x64'), hostTarget('darwin', 'arm64'), hostTarget('darwin', 'x64')]) {
        const names = runtimePackages(lock, target, m => t.diagnostic(m)).map(p => p.name);
        for (const n of ['express', 'jsdom', 'sqlite3', 'bindings', 'ssh2']) assert.ok(names.includes(n), n);
        for (const n of ['socket.io', 'node-gyp', 'prebuild-install', 'cpu-features', 'nan', 'electron']) assert.ok(!names.includes(n), n);
    }
});

test('gui and engine do not load a package that is cut', () => {
    const names = Object.values(CUT).flat().map(n => n.replace('.', '\\.')).join('|');
    const loads = new RegExp(`(?:require|import|from)\\s*\\(?\\s*['"\`](${names})(?:/[^'"\`]*)?['"\`]`);
    assert.match("const gyp = require('node-gyp');", loads);
    assert.match('import tar from "tar"', loads);
    assert.match("await import('nan/x.js')", loads);
    assert.doesNotMatch("require('./tar')", loads);
    for (const dir of ['gui', 'engine']) {
        const files = listFiles(path.join(ROOT, dir), rel => /(^|\/)node_modules$/.test(rel)).filter(f => keepRepoFile(f.rel) && /\.[cm]?js$/.test(f.rel));
        assert.ok(files.length > 3);
        for (const f of files) assert.doesNotMatch(fs.readFileSync(f.abs, 'utf8'), loads, `${dir}/${f.rel}`);
    }
});

test('names of the zip files, and where things are on each system', () => {
    assert.strictEqual(zipName('1.2.3', hostTarget('win32', 'x64')), 'Bracify-Studio-1.2.3-windows-x64.zip');
    assert.strictEqual(zipName('1.2.3', hostTarget('darwin', 'arm64')), 'Bracify-Studio-1.2.3-mac-apple-silicon.zip');
    assert.strictEqual(zipName('1.2.3', hostTarget('darwin', 'x64')), 'Bracify-Studio-1.2.3-mac-intel.zip');
    assert.throws(() => hostTarget('win32', 'arm64'), /No package/);
    assert.strictEqual(layout('t', hostTarget('darwin', 'x64')).resources, path.join('t', 'Bracify Studio.app', 'Contents', 'Resources'));
    assert.strictEqual(layout('t', hostTarget('win32', 'x64')).executable, path.join('t', 'Bracify Studio.exe'));
});

test('dependencies: jsdom gets parse5 8.1.1 or later, in the repository and on a server that has only the engine', () => {
    const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    for (const file of ['package.json', 'engine/package.json']) assert.strictEqual(read(file).overrides.jsdom.parse5, '^8.1.1', file);
    const found = Object.entries(read('package-lock.json').packages).filter(([key]) => key.endsWith('node_modules/parse5'));
    assert.ok(found.length);
    for (const [key, { version }] of found) {
        const [major, minor, patch] = version.split('.').map(Number);
        assert.ok(major > 8 || (major === 8 && (minor > 1 || (minor === 1 && patch >= 1))), `${key} ${version}`);
    }
});

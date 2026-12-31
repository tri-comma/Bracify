import test, { after, before } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSanitizePackageJson } from '@electron/packager';
import { exportHead, hostTarget, layout, makeTemp, readJson, removeTemp } from '../common.mjs';
import { NATIVE_FILE, keepRepoFile, listFiles, runtimePackages } from '../rules.mjs';
import { buildFolders, checkFolder, findPath, hasPrivateKey, pathNeedles } from '../check.mjs';
import { changes, snapshot } from '../smoke.mjs';

const BUILD_DIR = '/work/me/bracify';
const LINUX = hostTarget('linux', 'x64');
let work, head;
const tops = {};

function write(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

// An unpacked package with the committed files and the packages of the real lock file (only their package.json)
function makePackage(target) {
    const top = path.join(work, target.label);
    const { resources, executable } = layout(top, target);
    write(executable, 'program');
    for (const f of ['LICENSE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'THIRD-PARTY-NOTICES.txt']) write(path.join(top, f), 'license');
    for (const [from, to] of [['gui', 'app'], ['studio', 'studio'], ['templates', 'templates'], ['engine', 'node_modules/@bracify/engine']]) {
        for (const { rel, abs } of listFiles(path.join(head, from))) if (keepRepoFile(rel)) write(path.join(resources, to, rel), fs.readFileSync(abs));
    }
    const appJson = path.join(resources, 'app', 'package.json');
    write(appJson, JSON.stringify(defaultSanitizePackageJson(readJson(appJson)), null, 2));
    for (const p of runtimePackages(readJson(path.join(head, 'package-lock.json')), target)) {
        write(path.join(resources, p.path, 'package.json'), JSON.stringify({ name: p.name, version: p.version }));
    }
    write(path.join(resources, NATIVE_FILE), 'native');
    return top;
}

before(() => {
    work = makeTemp('bracify-test-');
    head = exportHead(work);
    for (const target of [LINUX, hostTarget('win32', 'x64'), hostTarget('darwin', 'arm64')]) tops[target.platform] = makePackage(target);
});
after(() => removeTemp(work));

const check = (platform = 'linux') => checkFolder(tops[platform], head, hostTarget(platform, platform === 'darwin' ? 'arm64' : 'x64'), [BUILD_DIR]);
const inResources = (rel, platform = 'linux') => path.join(layout(tops[platform], { platform }).resources, rel);

// Adds, changes or (content null) removes one file, checks, and puts everything back
function withFile(file, content, platform) {
    const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
    let made = null;
    if (content === null) fs.rmSync(file);
    else {
        made = fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
    try { return check(platform); } finally {
        if (old) fs.writeFileSync(file, old);
        else fs.rmSync(made || file, { recursive: true });
    }
}
const oneProblem = (problems, pattern) => {
    assert.strictEqual(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], pattern);
};

// Made here, so that no key is in the repository. It opens nothing.
const newKey = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });

test('the committed files and the real lock file have no problems, for every system', () => {
    for (const platform of ['linux', 'win32', 'darwin']) assert.deepStrictEqual(check(platform), [], platform);
});

test('a file that must not be there', () => {
    for (const name of ['.env', 'data.db', 'studio.log', 'id_ed25519', 'secrets.json']) {
        const problems = withFile(inResources(`node_modules/express/${name}`), 'x');
        oneProblem(problems, /express\//);
    }
    oneProblem(withFile(path.join(tops.linux, 'locales', 'tests', 'a.txt'), 'x'), /a tests folder/);
    // In our own folders it is also not a committed file
    const problems = withFile(inResources('studio/.env'), 'x');
    assert.ok(problems.some(p => /studio\/\.env is not a committed file/.test(p)) && problems.some(p => /private or repository/.test(p)));
});

test('something else directly in the unpacked folder or in resources', () => {
    for (const platform of ['linux', 'win32', 'darwin']) {
        oneProblem(withFile(path.join(tops[platform], 'notes.txt'), 'x', platform), /^notes\.txt is not known to belong here/);
        oneProblem(withFile(inResources('engine/a.js', platform), 'x', platform), /[Rr]esources\/engine is not known to belong here/);
    }
    assert.deepStrictEqual(withFile(inResources('en.lproj/a', 'darwin'), 'x', 'darwin'), []);
});

test('our files: missing, changed or added', () => {
    oneProblem(withFile(inResources('node_modules/@bracify/engine/start.cjs'), null), /engine\/start\.cjs is missing/);
    oneProblem(withFile(inResources('app/main.js'), '// other'), /app\/main\.js is not the committed file/);
    oneProblem(withFile(inResources('app/extra.js'), '// extra'), /app\/extra\.js is not a committed file/);
    const file = inResources('app/package.json');
    oneProblem(withFile(file, JSON.stringify({ ...readJson(file), name: 'other' })), /app\/package\.json is not the committed file/);
});

test('npm packages: added, missing, another version', () => {
    oneProblem(withFile(inResources('node_modules/left-pad/package.json'), '{"name":"left-pad","version":"1.0.0"}'), /not expected: .*left-pad@1\.0\.0/);
    oneProblem(withFile(inResources('node_modules/express/node_modules/left-pad/package.json'), '{"name":"left-pad","version":"1.0.0"}'), /not expected/);
    const dir = inResources('node_modules/ssh2');
    fs.renameSync(dir, path.join(work, 'aside'));
    try { oneProblem(check(), /missing: node_modules\/ssh2/); } finally { fs.renameSync(path.join(work, 'aside'), dir); }
    const other = withFile(inResources('node_modules/ssh2/package.json'), '{"name":"ssh2","version":"0.0.1"}');
    assert.strictEqual(other.length, 2, other.join('\n'));
});

test('native modules: only the one of sqlite3', () => {
    oneProblem(withFile(inResources('node_modules/ssh2/a.node'), 'x'), /only native module/);
    oneProblem(withFile(inResources(NATIVE_FILE), null), /found: none/);
});

test('the program and the licenses must be there', () => {
    oneProblem(withFile(path.join(tops.linux, 'bracify-studio'), null), /bracify-studio is missing/);
    oneProblem(withFile(path.join(tops.linux, 'THIRD-PARTY-NOTICES.txt'), null), /NOTICES\.txt is missing/);
    oneProblem(withFile(path.join(tops.linux, 'LICENSE.electron.txt'), ''), /electron\.txt is missing/);
});

test('a private key with its body is found, an example without one is not', () => {
    oneProblem(withFile(inResources('node_modules/express/readme.txt'), `text\r\n${newKey().replace(/\n/g, '\r\n')}`), /contains a private key/);
    assert.ok(hasPrivateKey(Buffer.from(`\n  ${newKey().split('\n').join('\n  ')}`)));
    const example = fs.readFileSync(path.join(head, 'studio', 'publish.html'));
    assert.ok(example.includes('PRIVATE KEY-----'), 'the example of the publish page is what this is about');
    assert.ok(!hasPrivateKey(example));
    const name = 'OPENSSH PRIVATE KEY';
    assert.ok(!hasPrivateKey(Buffer.from(`-----BEGIN ${name}-----\n...\n-----END ${name}-----\n`)));
});

test('a path of this computer is found in every way of writing it, also in binary files', () => {
    const forms = ['/work/me/bracify/gui', '\\work\\me\\bracify\\gui', JSON.stringify('\\work\\me\\bracify\\gui'), '/WORK/Me/Bracify'];
    for (const text of forms) for (const encoding of ['utf8', 'utf16le']) {
        const content = Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from(text, encoding), Buffer.from([0, 0])]);
        oneProblem(withFile(inResources(NATIVE_FILE), content), /path of this computer/);
    }
    oneProblem(withFile(path.join(tops.linux, 'THIRD-PARTY-NOTICES.txt'), `see ${BUILD_DIR}`), /path of this computer/);
    assert.deepStrictEqual(withFile(inResources(NATIVE_FILE), '/work/me/bracify2/x'), []);
    // Electron's own files are not ours
    assert.deepStrictEqual(withFile(path.join(tops.linux, 'bracify-studio'), BUILD_DIR), []);
});

test('the folders to look for: short and common homes are skipped, the real ones of the runners are not', () => {
    const find = (options, text) => findPath(Buffer.from(text), pathNeedles(buildFolders({ log: () => { }, temps: ['/tmp'], ...options })));
    const root = { root: '/root/project/bracify', home: '/root' };
    for (const text of ['run it in /root/ or /root/app', 'cd /home/user/app', 'https://example.com/root/x', '/tmp/x']) assert.strictEqual(find(root, text), null, text);
    for (const text of ['/root/project/bracify/gui/main.js', '/root/.electron-gyp/45/include', '/tmp/bracify-package-aB3xYz/npm']) assert.ok(find(root, text), text);

    const linux = { root: '/home/runner/work/Bracify/Bracify', home: '/home/runner' };
    for (const text of ['the test runner in /home/run', '/home/runners/x', '/home/user/x', 'https://github.com/actions/runner']) assert.strictEqual(find(linux, text), null, text);
    for (const text of ['/home/runner/.npm/_logs', '/home/runner/work/Bracify/Bracify/gui']) assert.ok(find(linux, text), text);

    const mac = { root: '/Users/runner/work/Bracify/Bracify', home: '/Users/runner' };
    assert.ok(find(mac, '/Users/runner/Library/x'));
    assert.strictEqual(find(mac, '/Users/someone/x'), null);

    const windows = { root: 'D:\\a\\Bracify\\Bracify', home: 'C:\\Users\\runneradmin', temps: ['C:\\Users\\RUNNER~1\\AppData\\Local\\Temp'] };
    for (const text of ['D:\\a\\Bracify\\Bracify\\gui', '"D:\\\\a\\\\Bracify\\\\Bracify"', 'd:/a/bracify/bracify/x', 'C:\\Users\\runneradmin\\.electron-gyp', 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\bracify-package-aB3xYz\\npm']) assert.ok(find(windows, text), text);
    for (const text of ['C:\\Users\\name\\x', 'D:\\a\\b']) assert.strictEqual(find(windows, text), null, text);
});

test('the real files are not taken for paths of a runner', () => {
    for (const home of ['/root', '/home/runner', '/Users/runner', 'C:\\Users\\runneradmin']) {
        const folders = buildFolders({ home, root: `${home}/work/Bracify/Bracify`, temps: ['/tmp'], log: () => { } });
        assert.deepStrictEqual(checkFolder(tops.linux, head, LINUX, folders), [], home);
    }
});

test('Windows: a path of more than 150 characters', () => {
    const base = 'resources/node_modules/express/';
    const file = (length) => path.join(tops.win32, base + 'a'.repeat(length - base.length));
    assert.deepStrictEqual(withFile(file(150), 'x', 'win32'), []);
    oneProblem(withFile(file(151), 'x', 'win32'), /longer than 150/);
    assert.deepStrictEqual(withFile(path.join(tops.linux, base + 'a'.repeat(151 - base.length)), 'x'), []);
});

test('links: inside the package only', { skip: process.platform === 'win32' && 'links need rights on Windows' }, () => {
    const link = inResources('node_modules/express/link');
    const withLink = (to) => { fs.symlinkSync(to, link); try { return check(); } finally { fs.rmSync(link); } };
    assert.deepStrictEqual(withLink('package.json'), []);
    for (const to of ['../../../..', path.join(tops.linux, 'LICENSE.txt'), 'nothing-here']) oneProblem(withLink(to), /a link that leaves/);
});

test('smoke test: what was written into the unpacked folder', () => {
    const start = snapshot(tops.linux);
    assert.deepStrictEqual(changes(start, snapshot(tops.linux)), []);
    write(path.join(tops.linux, 'new', 'a.txt'), 'x');
    const file = inResources('app/main.js');
    const old = fs.readFileSync(file);
    fs.writeFileSync(file, 'x');
    assert.deepStrictEqual(changes(start, snapshot(tops.linux)).sort(), ['added: new', 'added: new/a.txt', 'changed: resources/app/main.js']);
    fs.writeFileSync(file, old);
    fs.rmSync(path.join(tops.linux, 'new'), { recursive: true });
    assert.deepStrictEqual(changes(new Map([['a', '1']]), new Map()), ['removed: a']);
});

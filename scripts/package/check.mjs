// Checks what is really inside a built zip (Issue #116): node scripts/package/check.mjs [zip]
// One problem is enough to fail.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultSanitizePackageJson } from '@electron/packager';
import { APP_NAME, BUILD_TMP_PREFIX, ROOT, exportHead, folderName, headVersion, hostTarget, isMain, layout, main, makeTemp, readJson, removeTemp, unpackZip, zipToCheck } from './common.mjs';
import { NATIVE_FILE, allowedAtTop, allowedInResources, forbiddenName, keepRepoFile, listFiles, runtimePackages } from './rules.mjs';
import { verifySignature } from './sign.mjs';

const MAX_WINDOWS_PATH = 150;
const LICENSE_FILES = ['LICENSE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'THIRD-PARTY-NOTICES.txt'];

// A key with its body. A lone "BEGIN ... PRIVATE KEY" line is fine: the publish page shows one as an example.
export function hasPrivateKey(buffer) {
    if (!buffer.includes('PRIVATE KEY-----')) return false;
    let inKey = false;
    let body = false;
    for (const raw of buffer.toString('latin1').split('\n')) {
        const line = raw.trim();
        if (/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----$/.test(line)) { inKey = true; body = false; }
        else if (!inKey) continue;
        else if (/^-----END [A-Z0-9 ]*PRIVATE KEY-----$/.test(line)) { if (body) return true; inKey = false; }
        else if (/^[A-Za-z0-9+/=]{40,}$/.test(line)) body = true;
    }
    return false;
}

// All the ways a folder can be written in a file: with "/", "\" and "\\" (JSON), in UTF-8 and UTF-16LE
export function pathNeedles(folders) {
    const forms = new Set();
    for (const f of folders) for (const sep of ['/', '\\', '\\\\']) forms.add(f.replace(/[\\/]/g, () => sep));
    return [...forms].flatMap(folder => ['utf8', 'utf16le'].map(encoding => ({
        folder, wide: encoding === 'utf16le', bytes: Buffer.from(folder, encoding).toString('latin1').toLowerCase()
    })));
}

// The first of the folders named in the content, or null. A longer name does not count ("/work/app" in "/work/apple").
export function findPath(buffer, needles) {
    const text = buffer.toString('latin1').toLowerCase();
    for (const { folder, wide, bytes } of needles) {
        for (let i = text.indexOf(bytes); i >= 0; i = text.indexOf(bytes, i + 1)) {
            const end = i + bytes.length;
            const nameGoesOn = !/[\\/]$/.test(folder) && /[a-z0-9_]/.test(text[end] || '') && (!wide || text[end + 1] === '\0');
            if (!nameGoesOn) return folder;
        }
    }
    return null;
}

// "/root", "/app" or "/home/user" are also in the documentation of npm packages, so finding them means nothing
const COMMON_USER = /^(user|username|name|me|you)$/i;
const isCommon = (folder) => {
    const parts = folder.replace(/^[a-z]:/i, '').split(/[\\/]+/).filter(Boolean);
    return parts.length < 2 || (parts.length === 2 && COMMON_USER.test(parts[1]));
};

// Folders of this computer that must not be named in the package: where build.mjs works, the Electron headers sqlite3
// is built with, the repository, and anything in the home folder
export function buildFolders({ root = ROOT, home = os.homedir(), temps = [os.tmpdir(), fs.realpathSync.native(os.tmpdir())], log = console.log } = {}) {
    const p = /^[a-z]:|\\/i.test(home) ? path.win32 : path.posix;
    // Without its last "-", so that the random part after it is not taken for a longer name
    const folders = [...temps.map(t => p.join(t, BUILD_TMP_PREFIX.slice(0, -1))), p.join(home, '.electron-gyp')];
    for (const [folder, needle] of [[root, root], [home, home.replace(/[\\/]*$/, p.sep)]]) {
        if (isCommon(folder)) log(`Not looking for "${folder}" in the files: it is too short or too common to tell a real path from an example`);
        else folders.push(needle);
    }
    return folders;
}

function compareRepoFiles(from, to, label, problems) {
    const want = new Map(listFiles(from).filter(f => keepRepoFile(f.rel)).map(f => [f.rel, f.abs]));
    const have = new Map(fs.existsSync(to) ? listFiles(to, rel => rel === 'node_modules').map(f => [f.rel, f.abs]) : []);
    for (const [rel, abs] of want) {
        if (!have.has(rel)) { problems.push(`${label}/${rel} is missing`); continue; }
        // packager takes scripts, devDependencies and so on out of the package.json of the app
        const same = label === 'app' && rel === 'package.json'
            ? JSON.stringify(defaultSanitizePackageJson(readJson(abs))) === JSON.stringify(readJson(have.get(rel)))
            : fs.readFileSync(abs).equals(fs.readFileSync(have.get(rel)));
        if (!same) problems.push(`${label}/${rel} is not the committed file`);
    }
    for (const rel of have.keys()) if (!want.has(rel)) problems.push(`${label}/${rel} is not a committed file`);
}

// Every package in the node_modules folders, as "<path under resources> <name>@<version>"
function installedPackages(resources) {
    const out = [];
    const readModules = (rel) => {
        const dir = path.join(resources, rel);
        if (!fs.existsSync(dir)) return;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const place = `${rel}/${e.name}`;
            if (e.isDirectory() && e.name.startsWith('@')) { readModules(place); continue; }
            const file = path.join(resources, place, 'package.json');
            const pkg = fs.existsSync(file) ? readJson(file) : {};
            out.push(`${place} ${pkg.name}@${pkg.version}`);
            readModules(`${place}/node_modules`);
        }
    };
    readModules('app/node_modules');
    readModules('node_modules');
    return out;
}

function comparePackages(resources, head, target, problems) {
    const engine = readJson(path.join(head, 'engine', 'package.json'));
    const lock = readJson(path.join(head, 'package-lock.json'));
    const want = new Set(runtimePackages(lock, target, () => { }).map(p => `${p.path} ${p.name}@${p.version}`));
    want.add(`node_modules/@bracify/engine ${engine.name}@${engine.version}`);
    const have = new Set(installedPackages(resources));
    for (const p of want) if (!have.has(p)) problems.push(`npm package missing: ${p}`);
    for (const p of have) if (!want.has(p)) problems.push(`npm package not expected: ${p}`);
}

// top: the unpacked Bracify-Studio-<version> folder; head: exportHead(). Returns the problems found.
export function checkFolder(top, head, target, folders = buildFolders()) {
    const problems = [];
    const { resources, executable } = layout(top, target);
    if (!fs.existsSync(executable)) problems.push(`${path.relative(top, executable)} is missing`);
    for (const f of LICENSE_FILES) if (!fs.existsSync(path.join(top, f)) || !fs.statSync(path.join(top, f)).size) problems.push(`${f} is missing`);

    for (const [dir, allowed] of [[top, allowedAtTop], [resources, allowedInResources]]) {
        for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
            if (!allowed(name, target)) problems.push(`${path.relative(top, path.join(dir, name)).split(path.sep).join('/')} is not known to belong here`);
        }
    }

    compareRepoFiles(path.join(head, 'gui'), path.join(resources, 'app'), 'app', problems);
    compareRepoFiles(path.join(head, 'studio'), path.join(resources, 'studio'), 'studio', problems);
    compareRepoFiles(path.join(head, 'templates'), path.join(resources, 'templates'), 'templates', problems);
    compareRepoFiles(path.join(head, 'engine'), path.join(resources, 'node_modules', '@bracify', 'engine'), 'node_modules/@bracify/engine', problems);
    comparePackages(resources, head, target, problems);

    // Electron's own files name the folders of the people who built Electron, so paths are only looked for in ours
    const resourcesRel = path.relative(top, resources).split(path.sep).join('/');
    const ours = (rel) => ['app', 'studio', 'templates', 'node_modules'].some(d => rel.startsWith(`${resourcesRel}/${d}/`)) || rel === 'LICENSE.txt' || rel === 'THIRD-PARTY-NOTICES.txt';
    const needles = pathNeedles(folders);
    const root = fs.realpathSync(top) + path.sep;
    const native = [];
    for (const { rel, abs, link } of listFiles(top)) {
        const why = forbiddenName(rel);
        if (why) problems.push(`${rel}: ${why}`);
        if (target.platform === 'win32' && rel.length > MAX_WINDOWS_PATH) problems.push(`${rel}: the path is longer than ${MAX_WINDOWS_PATH} characters`);
        if (rel.endsWith('.node')) native.push(rel);
        if (link) {
            let to = null;
            try { to = fs.realpathSync(abs); } catch { /* points to nothing */ }
            if (path.isAbsolute(fs.readlinkSync(abs)) || !to?.startsWith(root)) problems.push(`${rel}: a link that leaves the package`);
            continue;
        }
        const content = fs.readFileSync(abs);
        if (hasPrivateKey(content)) problems.push(`${rel}: contains a private key`);
        const found = ours(rel) && findPath(content, needles);
        if (found) problems.push(`${rel}: contains a path of this computer (${found})`);
    }
    const expected = `${resourcesRel}/${NATIVE_FILE}`;
    if (native.length !== 1 || native[0] !== expected) problems.push(`The only native module must be ${expected}, found: ${native.join(', ') || 'none'}`);
    return problems;
}

async function check() {
    const target = hostTarget();
    const version = headVersion();
    const zipFile = zipToCheck(target, version);
    const work = makeTemp('bracify-check-');
    try {
        const head = exportHead(work);
        const dir = path.join(work, 'zip');
        fs.mkdirSync(dir);
        unpackZip(zipFile, dir);
        const names = fs.readdirSync(dir);
        if (names.length !== 1 || names[0] !== folderName(version)) throw new Error(`The zip must hold only the folder ${folderName(version)}, found: ${names.join(', ')}`);
        const top = path.join(dir, names[0]);
        const problems = checkFolder(top, head, target);
        if (target.platform === 'darwin') {
            try { verifySignature(path.join(top, `${APP_NAME}.app`)); } catch (e) { problems.push(e.message); }
        }
        if (problems.length) throw new Error(`${path.basename(zipFile)} has ${problems.length} problem(s):\n${problems.map(p => `  - ${p}`).join('\n')}`);
        console.log(`Checked ${path.basename(zipFile)}: no problems`);
    } finally {
        removeTemp(work);
    }
}

if (isMain(import.meta.url)) await main(check);

// What goes into the package (Issue #116). build.mjs and check.mjs both use these rules.
import fs from 'node:fs';
import path from 'node:path';

// Dependencies that are never used at run time. The packages behind them stay when something else needs them.
export const CUT = {
    'gui': ['socket.io'], // not loaded by gui or engine
    'node_modules/sqlite3': ['node-addon-api', 'prebuild-install', 'tar', 'node-gyp'], // build and install only
    'node_modules/ssh2': ['cpu-features', 'nan'] // an optional native part
};

// sqlite3 has its C sources and build output next to what is used at run time
const SQLITE3_FILES = /^(lib\/.+|LICENSE|package\.json|build\/Release\/node_sqlite3\.node)$/;
export const NATIVE_FILE = 'node_modules/sqlite3/build/Release/node_sqlite3.node';

const TEST_DIR = /^(tests?|__tests__)$/i;
const segments = (rel) => rel.split('/');
const inTestDir = (rel) => segments(rel).slice(0, -1).some(s => TEST_DIR.test(s));
const hasDotName = (rel) => segments(rel).some(s => s.startsWith('.'));

// What may be directly in the unpacked folder and in resources/, seen in the packages of Electron 45. Something new in a
// later Electron stops the check until a person has looked at it.
const OUR_FILES = ['LICENSE\\.txt', 'LICENSE\\.electron\\.txt', 'LICENSES\\.chromium\\.html', 'THIRD-PARTY-NOTICES\\.txt'];
const ELECTRON_FILES = ['locales', 'resources', 'icudtl\\.dat', 'vk_swiftshader_icd\\.json', '[^.]+\\.(pak|bin)'];
const names = (...list) => new RegExp(`^(${list.flat().join('|')})$`);
const TOP_NAMES = {
    win32: names(OUR_FILES, ELECTRON_FILES, 'Bracify Studio\\.exe', '[^.]+\\.dll'),
    darwin: names(OUR_FILES, 'Bracify Studio\\.app'),
    linux: names(OUR_FILES, ELECTRON_FILES, 'bracify-studio', 'chrome-sandbox', 'chrome_crashpad_handler', 'lib[^.]+\\.so(\\.\\d+)?')
};
const OUR_FOLDERS = ['app', 'studio', 'node_modules'];
const RESOURCE_NAMES = { win32: names(OUR_FOLDERS), darwin: names(OUR_FOLDERS, 'electron\\.icns', '\\w+\\.lproj'), linux: names(OUR_FOLDERS) };
export const allowedAtTop = (name, target) => TOP_NAMES[target.platform].test(name);
export const allowedInResources = (name, target) => RESOURCE_NAMES[target.platform].test(name);

// rel: the path of a file inside gui, engine or studio, with "/"
export const keepRepoFile = (rel) => !inTestDir(rel) && !hasDotName(rel) && !/\.test\.[^/]*$/.test(rel);

// rel: the path of a file inside an npm package, with "/"
export function keepPackageFile(name, rel) {
    if (name === 'sqlite3') return SQLITE3_FILES.test(rel);
    return !inTestDir(rel) && !hasDotName(rel) && !/\.(log|map|pem|key|ppk)$/i.test(rel);
}

// Why a file must never be in the package, or null. rel: the path from the unpacked folder, with "/"
export function forbiddenName(rel) {
    if (inTestDir(rel)) return 'a tests folder';
    if (segments(rel).some(s => /^\.(env|git|npmrc)/i.test(s))) return 'a private or repository file';
    const base = segments(rel).pop();
    if (/^(\.DS_Store|Thumbs\.db)$/i.test(base)) return 'a file of the file manager';
    if (/\.(db|sqlite\d*)(-.*)?$/i.test(base)) return 'a database';
    if (/\.log$/i.test(base)) return 'a log';
    if (/^id_(rsa|dsa|ecdsa|ed25519)/i.test(base) || /\.(pem|key|ppk)$/i.test(base)) return 'a key file';
    if (/^secrets\.json$/i.test(base)) return 'a secrets file';
    return null;
}

// The "os" and "cpu" fields of npm: a list of names, or of "!name"
const allows = (list, value) => !list || (!list.includes(`!${value}`) && (list.includes(value) || list.every(v => v.startsWith('!'))));

// The place of a lock entry when "from" asks for "name", the way Node.js looks for it
export function resolvePackage(packages, from, name) {
    for (let base = from; ; base = path.posix.dirname(base)) {
        if (base === '.') base = '';
        const key = path.posix.join(base, 'node_modules', name);
        if (packages[key]) return packages[key].link ? packages[key].resolved : key;
        if (!base) return null;
    }
}

const packagedPath = (key) => key.replace(/^gui\//, 'app/').replace(/^engine\//, 'node_modules/@bracify/engine/');

// The npm packages Studio needs at run time, from the dependency tree of the lock file:
// [{ key (place in the lock), path (place under resources/), name, version }]
export function runtimePackages(lock, target, warn = console.warn, cut = CUT) {
    const packages = lock.packages;
    const seen = new Set();
    const used = new Set();
    const visit = (key) => {
        if (seen.has(key)) return;
        seen.add(key);
        const p = packages[key];
        for (const name of Object.keys({ ...p.dependencies, ...p.peerDependencies, ...p.optionalDependencies })) {
            if (cut[key]?.includes(name)) { used.add(`${key} ${name}`); continue; }
            const optional = !!(p.optionalDependencies?.[name] || p.peerDependenciesMeta?.[name]?.optional);
            const found = resolvePackage(packages, key, name);
            if (!found) {
                if (optional) continue;
                throw new Error(`package-lock.json has no "${name}", which ${key} needs`);
            }
            if (optional && !(allows(packages[found].os, target.platform) && allows(packages[found].cpu, target.arch))) continue;
            visit(found);
        }
    };
    for (const root of ['gui', 'engine']) {
        if (!packages[root]) throw new Error(`package-lock.json has no "${root}"`);
        visit(root);
    }
    for (const [key, names] of Object.entries(cut)) {
        for (const name of names) if (!used.has(`${key} ${name}`)) warn(`Warning: ${key} does not depend on ${name} any more; remove it from CUT in scripts/package/rules.mjs`);
    }
    return [...seen].filter(key => key.includes('node_modules/')).sort().map(key => ({
        key, path: packagedPath(key), name: packages[key].name || key.split('node_modules/').pop(), version: packages[key].version
    }));
}

// Every file under dir as { rel, abs, link }. "skip" gets the path of a file or folder, with "/"
export function listFiles(dir, skip = () => false) {
    const out = [];
    const walk = (d, prefix) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const rel = prefix + e.name;
            const abs = path.join(d, e.name);
            if (skip(rel)) continue;
            if (e.isDirectory()) walk(abs, rel + '/');
            else out.push({ rel, abs, link: e.isSymbolicLink() });
        }
    };
    walk(dir, '');
    return out;
}

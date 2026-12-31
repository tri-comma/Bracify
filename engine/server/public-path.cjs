// Which files of a project are public (docs/ja/project-structure.md "公開されないファイル"), and finding a file inside the
// project. Shared by the server, the static build, the Studio export and publishing over SSH. The rules on names are in the
// client engine (dotNameAt, isPublicPath, mayInclude), because local mode has the same rule for data-t-include.
const fs = require('fs');
const path = require('path');
const { isSafeIncludePath, dotNameAt, isMockData, isPublicPath, mayInclude } = require('../lib/engine.cjs');
const { logText } = require('./log-text.cjs');

// Not there: a missing file, a folder where a file is needed, a link that leads nowhere (to itself), or a name too long for any
// file. Any other error means that the file could not be read.
const isMissing = (e) => !!e && ['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', 'ENAMETOOLONG'].includes(e.code);

// What counts as one thing among the names that start with ".": the path up to that name (".git", "a/.env"), or null
function dotUnit(segments) {
    const at = dotNameAt(segments);
    return at < 0 ? null : segments.slice(0, at + 1).join('/');
}

// Files for the hosting service that users put into the exported folder themselves
const isHostingFile = (unit) => /(^|\/)\.(htaccess|nojekyll)$/.test(unit);

// The page file a URL path stands for: that of a folder ("/games/") is its index.html
const pagePath = (p) => p.endsWith('/') ? p + 'index.html' : p;

// Whether a path (target) leads to the page of another one, both decoded. "/games" does to "/games/": the server redirects it.
const isSamePage = (target, page) => [pagePath(target), pagePath(target + '/')].includes(pagePath(page));

// Locates a project-relative path on disk, confined to the project both lexically and after
// following symlinks/junctions (Issues #36, #68).
// Returns { file, segments, root } (canonical path, its segments relative to the real project root, and that root),
// false when the path escapes the project, null when it does not exist. Throws when it cannot be read.
function locate(projectDir, relPath) {
    const root = path.resolve(projectDir);
    const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
    const within = (p, base) => norm(p).startsWith(norm(base + path.sep));
    // A ":" never occurs in a legitimate project path; on Windows it opens NTFS alternate data streams
    // ("page.html::$DATA" would serve the raw template), so refuse it on every platform
    if (relPath.includes(':')) return null;
    const file = path.resolve(root, relPath.replace(/^[\/\\]+/, ''));
    if (!within(file, root)) return false;
    try {
        // .native yields the true on-disk case, so case variants of a request resolve to one canonical file
        const real = fs.realpathSync.native(file);
        const realRoot = fs.realpathSync.native(root);
        if (!within(real, realRoot)) return false;
        // Canonical path (8.3 names, trailing dots/spaces, ADS resolved) for segment checks
        return { file: real, segments: path.relative(realRoot, real).split(path.sep), root: realRoot };
    } catch (e) {
        if (isMissing(e)) return null;
        throw e;
    }
}

// --- The data folder (BRACIFY_DATA_DIR, else <project>/_sys) ---
// The files that Bracify makes in it are never public, wherever it is. Everything else in it is the user's, and stays public:
// the folder may be the project itself.
//   data.db (db/drivers/sqlite.cjs), session.key (auth.cjs), protection.json (protection.cjs), members/ (members.cjs),
//   uploads/ (uploads.cjs; visitors get those files from /_sys/files/), feeds/ (feeds.cjs), with their side and temporary files
const DATA_FILES = {
    '': /^(?:data\.db(?:-(?:wal|shm|journal|mj.*))?|session\.key|protection\.json(?:\.tmp)?)$/i,
    members: /^(?:accounts\.db.*|new-[\w-]{11}\.db.*)$/i,
    uploads: /^(?:[\w-]{22}(?:\.json)?|\.tmp-.*)$/i,
    feeds: /^[0-9a-f]{32}\.json(?:\..*\.tmp)?$/i
};
// Those that are looked at when they are links: the database keeps its side files next to the file that the link leads to
const LINKABLE = ['data.db', 'session.key', 'protection.json', 'members/accounts.db'];

// A copy the user made of the database (data.db.bak): told from a page or a picture (data.db.html) by its content
const DB_COPY = /^data\.db[-.]/i;
// The metadata of an upload, told from a file of the user (uploads/product-catalogue-2024.json) by its content
const UPLOAD_META = /^[\w-]{22}\.json$/i;

// What SQLite adds to the name of a database for the files next to it
const SIDE_FILE = /^-(?:wal|shm|journal|mj.*)$/i;

const realOf = (p) => { try { return fs.realpathSync.native(p); } catch (e) { return null; } };

// The first bytes of a file, as text ('' when it cannot be read)
function headOf(file) {
    let fd;
    try {
        if (!fs.statSync(file).isFile()) return '';
        fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(65536);
        return buf.toString('latin1', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    } catch (e) { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Whether a folder is a data folder, by what is in it: the database of Bracify (its tables are in the first page), a signing key
// or the members. Studio and the static build do not always know BRACIFY_DATA_DIR, and a name alone could be a file of the site.
const isDataFolder = (dir) => ['data.db', 'data.db-wal'].some(name => /CREATE TABLE (?:data_records|"?kv_store)\b/i.test(headOf(path.join(dir, name))))
    || /^[0-9a-f]{64}\s*$/i.test(headOf(path.join(dir, 'session.key')))
    || fs.existsSync(path.join(dir, 'members', 'accounts.db'));

// The data folders inside a project, for those who send its files out: BRACIFY_DATA_DIR may be unknown there, and a link in a data
// folder can lead to any other place of the project
function dataFolders(root) {
    const out = [];
    const walk = (dir) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        if (isDataFolder(dir)) out.push(dir);
        for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') walk(path.join(dir, e.name));
    };
    walk(root);
    return out;
}

// Whether a name (in the folder sub of a data folder) is one of Bracify's; file: where it is, for the names that a user could choose
function isDataName(sub, name, file) {
    if (sub === '' && DB_COPY.test(name) && headOf(file).startsWith('SQLite format 3\0')) return true;
    if (!DATA_FILES[sub].test(name)) return false;
    if (sub !== 'uploads' || !UPLOAD_META.test(name)) return true;
    try { const meta = JSON.parse(headOf(file)); return !!meta && meta.version === 1 && 'access' in meta; } catch (e) { return false; }
}

// Whether a file is one that Bracify made in a data folder. file: a full path; dataDir: the data folder, or a list of them, as far
// as they are known. Judged by the real paths.
function isDataFile(file, dataDir) {
    const target = realOf(file);
    if (!target) return false;
    const name = path.basename(target), dir = path.dirname(target);
    const parent = path.basename(dir).toLowerCase();
    // (the members: also where nothing else is known)
    if (parent === 'members' && DATA_FILES.members.test(name) && /^accounts/i.test(name)) return true;
    for (const known of [].concat(dataDir).map(realOf).filter(Boolean)) {
        for (const sub of Object.keys(DATA_FILES)) if (isDataName(sub, name, target) && realOf(path.join(known, sub)) === dir) return true;
        for (const f of LINKABLE) {
            const real = realOf(path.join(known, f));
            if (real && (target === real || (f.endsWith('.db') && target.startsWith(real) && SIDE_FILE.test(target.slice(real.length))))) return true;
        }
    }
    if (isDataName('', name, target) && isDataFolder(dir)) return true;
    return !!parent && Object.hasOwn(DATA_FILES, parent) && isDataName(parent, name, target) && isDataFolder(path.dirname(dir));
}

// Reads an include file confined to the project (no traversal, no _sys, no symlink escape). folder: the part of the path that
// the author wrote out (literalFolder in engine.cjs), for a path with a "{ }" value.
// dataDir: see isDataFile (default: <project>/_sys).
// Returns '' for refused paths (reported with warn), null when the file does not exist. Throws when it cannot be read.
function readInclude(projectDir, includePath, folder, warn, dataDir) {
    const reject = () => {
        warn(`[Bracify] Blocked unsafe include path: ${logText(includePath)}`);
        return '';
    };
    if (!isSafeIncludePath(includePath)) return reject();
    const loc = locate(projectDir, includePath);
    if (loc === false) return reject();
    if (!loc) return null;
    if (loc.segments.some(seg => seg.toLowerCase() === '_sys')) return reject();
    if (folder !== null && folder !== undefined) {
        const written = locate(projectDir, folder);
        if (!mayInclude(written ? written.segments : [], loc.segments)) return reject();
    }
    if (isDataFile(loc.file, dataDir || path.join(projectDir, '_sys'))) return null;
    return fs.readFileSync(loc.file, 'utf-8');
}

module.exports = { isPublicPath, isMockData, dotUnit, isHostingFile, isMissing, pagePath, isSamePage, locate, isDataFile, dataFolders, readInclude };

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

// The files of the members (#112) are never public, wherever the data folder is. file: a full path; dataDir: the data folder.
// Judged by the real paths of both. A members/accounts.db of a data folder that is not known here is one too.
function isMemberFile(file, dataDir) {
    const isAccounts = (name) => /^accounts\.db/i.test(name);
    const real = (p) => { try { return fs.realpathSync.native(p); } catch (e) { return null; } };
    const target = real(file);
    if (!target) return false;
    if (isAccounts(path.basename(target)) && path.basename(path.dirname(target)).toLowerCase() === 'members') return true;
    const folder = path.join(dataDir, 'members');
    let names;
    try { names = fs.readdirSync(folder); } catch (e) { return false; }
    return names.some(name => isAccounts(name) && real(path.join(folder, name)) === target);
}

// Reads an include file confined to the project (no traversal, no _sys, no symlink escape). folder: the part of the path that
// the author wrote out (literalFolder in engine.cjs), for a path with a "{ }" value.
// dataDir: see isMemberFile (default: <project>/_sys).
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
    if (isMemberFile(loc.file, dataDir || path.join(projectDir, '_sys'))) return null;
    return fs.readFileSync(loc.file, 'utf-8');
}

module.exports = { isPublicPath, isMockData, dotUnit, isHostingFile, isMissing, pagePath, isSamePage, locate, isMemberFile, readInclude };

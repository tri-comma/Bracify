const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const UserError = require('./user-error.cjs');
const staticBuild = require('./static-build.cjs');
const TEXT = require('./studio-text.cjs');
const { dotUnit, isHostingFile } = require('./public-path.cjs');

// Studio side of exporting a project as a static site into a folder (Issue #147).
// Registered by studio-data.cjs, so it exists only on the system server (manageProjects).
//
// - POST /_sys/studio/export?project=<id>         field dir: builds into that folder (waits for the build), 303 to export.html
// - POST /_sys/studio/export/choose?project=<id>  asks the desktop app for a folder (server.chooseFolderHandler), stores it
// - data source _sys/studio/export.json?project=<id>  { dir, warnings, hasWarnings, leftOut, hasLeftOut, hasHostingFiles, last }
// Studio's own `projects` record keeps exportDir (the folder) and exportFiles ({ dir, files, hashes, at }: what the last
// export wrote, with the sha256 of each file's content, so only files still as written are ever replaced or deleted).

const KIND_LABELS = {
    form: 'A form on this page saves data (it sends to _sys/data/). On a static host, sending it saves nothing.',
    query: 'What this page shows depends on the page address (like a page for one item). That part stays empty on a static host.',
    today: 'This page uses the current date. It stays at the day of the export: export again to update it.',
    admin: 'Only the administrator can see this page. It is not exported.'
};

// File-system errors in plain words (docs/ja/concept.md: the user knows HTML, not error codes)
const FS_MESSAGES = {
    EACCES: 'Studio is not allowed to write there. Choose another folder, or allow writing to it.',
    EPERM: 'Studio is not allowed to write there. Choose another folder, or allow writing to it.',
    ENOSPC: 'The disk is full. Make some free space, then export again.',
    EROFS: 'That place cannot be written to (it is read-only). Choose another folder.',
    ENOTDIR: 'A file is in the way where a folder is needed. Move or rename that file, then export again.',
    EEXIST: 'A file is in the way where a folder is needed. Move or rename that file, then export again.'
};
const STOPPED = 'Studio was closed during the export.';
const STOP_WAIT_MS = 5000; // for the page being made when Studio is closed; quitting itself waits 10 seconds
const FS_SHORT = { EACCES: 'no permission', EPERM: 'no permission', ENOSPC: 'the disk is full', EROFS: 'read-only', ENOTDIR: 'a file is in the way', EEXIST: 'a file is in the way' };
const explain = (e) => e && e.userSafe ? e.message : (e && FS_MESSAGES[e.code]) || 'Something went wrong. See the Studio log for details.';

const pageUrl = (id, extra = '') => `/export.html?project=${encodeURIComponent(String(id || ''))}${extra}`;
// Paths that differ only in case are the same folder for the project checks, on every platform (macOS and Windows do
// not tell them apart)
const norm = (p) => p.toLowerCase();
const isWithin = (child, parent) => norm(child).startsWith(norm(parent.endsWith(path.sep) ? parent : parent + path.sep));
// The real path of p, or of its nearest existing parent with the rest joined back (for a folder that does not exist yet)
const realish = (p) => {
    const rest = [];
    let cur = p;
    for (;;) {
        try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (e) { /* not there */ }
        const up = path.dirname(cur);
        if (up === cur) return p;
        rest.push(path.basename(cur));
        cur = up;
    }
};
const lstatOf = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const sameFile = (a, b) => !!(a && b && a.ino === b.ino && a.dev === b.dev);
// The same folder: the same path, or a path that differs only in case and is the same folder on disk
const sameFolder = (a, b) => {
    if (a === b) return true;
    if (norm(a) !== norm(b)) return false;
    try { return sameFile(fs.statSync(a), fs.statSync(b)); } catch (e) { return false; }
};
const hashOf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// A relative path of a record ("a/b.html"): no absolute path, no "..", no empty segment
const safeRelative = (f) => typeof f === 'string' && f !== '' && !path.isAbsolute(f) && f.split(/[\\/]/).every(seg => seg && seg !== '.' && seg !== '..');

// The folders on the way to target/relative, never through a symlink (docs/ja/deployment.md "書き出し先のフォルダ").
// Returns null when they are all real folders (or not there yet), else the reason: 'link' | 'blocked'.
function pathProblem(target, relative) {
    let dir = target;
    for (const seg of relative.split('/').slice(0, -1)) {
        dir = path.join(dir, seg);
        const st = lstatOf(dir);
        if (!st) return null;
        if (st.isSymbolicLink()) return 'link';
        if (!st.isDirectory()) return 'blocked';
    }
    return null;
}

// What the previous export wrote into this folder: Map relative path -> content hash, or null for a record made before
// hashes were kept (such a file is never replaced or deleted: Studio cannot tell whether the user changed it)
function previousEntries(rec, target) {
    const prev = new Map();
    const ef = rec.exportFiles;
    if (!ef || typeof ef !== 'object' || typeof ef.dir !== 'string' || !Array.isArray(ef.files)) return prev;
    if (!sameFolder(path.resolve(ef.dir), target)) return prev;
    const hashes = ef.hashes && typeof ef.hashes === 'object' ? ef.hashes : {};
    for (const f of ef.files) {
        if (!safeRelative(f)) continue;
        const h = Object.prototype.hasOwnProperty.call(hashes, f) && typeof hashes[f] === 'string' ? hashes[f] : null;
        prev.set(f, h);
    }
    return prev;
}

// The hash Studio knows for the file at target/relative (st: its lstat): written by this export, or by the last one
// (under the same name, or a name that differs only in case and is the same file on disk). undefined: not Studio's.
function knownHash(target, relative, st, written, prev) {
    if (written.has(relative)) return written.get(relative);
    if (prev.has(relative)) return prev.get(relative);
    const lower = relative.toLowerCase();
    for (const map of [written, prev]) {
        for (const [k, h] of map) {
            if (k.toLowerCase() === lower && sameFile(lstatOf(path.join(target, k)), st)) return h;
        }
    }
    return undefined;
}

// The Studio export's writer for static-build: never follows a symlink, never replaces a file that is not exactly what
// an export wrote, and writes through a temporary file so a failed write leaves the old file as it was.
// Fills written (relative path -> hash of what it wrote).
function safeWriter(target, prev, written) {
    return (relative, content) => {
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
        let dir = target;
        const parts = relative.split('/');
        for (const seg of parts.slice(0, -1)) {
            dir = path.join(dir, seg);
            const st = lstatOf(dir);
            if (!st) { fs.mkdirSync(dir); continue; }
            if (st.isSymbolicLink()) return 'link';
            if (!st.isDirectory()) return 'blocked';
        }
        const dest = path.join(target, ...parts);
        const st = lstatOf(dest);
        if (st) {
            if (st.isSymbolicLink()) return 'link';
            if (!st.isFile()) return 'blocked';
            const known = knownHash(target, relative, st, written, prev);
            if (known === undefined) return 'yours';
            if (known === null) return 'unknown';
            if (known !== hashOf(fs.readFileSync(dest))) return 'yours';
        }
        const tmp = path.join(dir, `.${parts[parts.length - 1]}.${crypto.randomBytes(6).toString('hex')}.bracify-tmp`);
        try {
            fs.writeFileSync(tmp, buf, { flag: 'wx' });
            fs.renameSync(tmp, dest);
        } catch (e) {
            try { fs.unlinkSync(tmp); } catch (e2) { /* not there */ }
            throw e;
        }
        written.set(relative, hashOf(buf));
        return null;
    };
}

// The hash of target/relative when it is still exactly what was recorded (reached without a symlink), else null
function unchanged(target, relative, hash) {
    if (!hash || pathProblem(target, relative)) return null;
    const full = path.join(target, ...relative.split('/'));
    const st = lstatOf(full);
    if (!st || !st.isFile()) return null;
    return hashOf(fs.readFileSync(full)) === hash ? hash : null;
}

// The name that starts with "." a recorded file belongs to (see dotUnit), null for any other file
const unitOf = (relative) => dotUnit(relative.split('/'));

// The files and folders now in target/unit, as relative paths ("a/.env" itself when it is a file): { files, dirs }, dirs from the
// inside out. files holds everything that is not a real folder. null when nothing is there.
function contentOf(target, unit) {
    const files = [], dirs = [];
    const walk = (relative) => {
        const full = path.join(target, ...relative.split('/'));
        const st = lstatOf(full);
        if (!st) return;
        if (!st.isDirectory()) { files.push(relative); return; }
        for (const name of fs.readdirSync(full)) walk(`${relative}/${name}`);
        dirs.push(relative);
    };
    if (pathProblem(target, unit)) return null;
    walk(unit);
    return files.length || dirs.length ? { files, dirs } : null;
}

// "a, b, c and 2 more"
const listOf = (items) => items.length <= 5 ? items.join(', ') : `${items.slice(0, 5).join(', ')} and ${items.length - 5} more`;

// What the screen says about an export that wrote some files but not all (docs/ja/deployment.md); '' when all went well
function reportOf(result, leftovers) {
    const out = [];
    if (leftovers.length) out.push(`An earlier version of Bracify exported these, and the folder still has them: ${listOf(leftovers)}. They are not only what was exported, so nothing in them was deleted. They may hold passwords or keys: check them before you upload the folder.`);
    const byReason = (reason) => result.notWritten.filter(n => n.reason === reason).map(n => n.file);
    if (result.skippedRendered.length) out.push(`Only the administrator can see these pages (found once the data was filled in), so they were not exported: ${listOf(result.skippedRendered)}.`);
    if (result.skippedNoData.length) out.push(`These pages have no data to show (data-t-required), so they were not exported: ${listOf(result.skippedNoData)}.`);
    const unbuilt = result.errors.filter(e => !e.code).map(e => e.page);
    if (unbuilt.length) out.push(`These pages could not be made, so they were not written (if the last export wrote them, that copy is kept): ${listOf(unbuilt)}. See the Studio log for details.`);
    const unwritten = result.errors.filter(e => e.code).map(e => `${e.page} (${FS_SHORT[e.code] || 'could not be exported'})`);
    if (unwritten.length) out.push(`These files could not be exported (if the last export wrote them, that copy is kept): ${listOf(unwritten)}.`);
    const yours = byReason('yours');
    if (yours.length) out.push(`These files in the folder were added or changed by you, so they were kept and the new ones were not written: ${listOf(yours)}. Move or rename them, then export again.`);
    const unknown = byReason('unknown');
    if (unknown.length) out.push(`These files were exported by an older version of Studio, which cannot tell whether you changed them, so they were kept and not replaced: ${listOf(unknown)}. Delete them (or choose a new, empty folder), then export again.`);
    const link = byReason('link');
    if (link.length) out.push(`These were not written, because the way to them in the folder is a link to another place: ${listOf(link)}.`);
    const blocked = byReason('blocked');
    if (blocked.length) out.push(`These were not written, because a file or folder of the same name is in the way: ${listOf(blocked)}.`);
    if (result.links.length) out.push(`These are links to other places (symbolic links) in the project, so they were not exported: ${listOf(result.links)}.`);
    return out.join(' ');
}

class StudioExport {
    constructor(studioData) {
        this.studioData = studioData;
        this.server = studioData.server;
        this.logger = studioData.logger;
        this.running = new Set(); // project ids being exported
        this.active = new Map(); // project id -> { target, done } (done: a promise, after the record is saved)
        this.open();
    }

    // Accepts exports (again)
    open() {
        this.stopping = false;
        this.tooLate = new Promise((resolve, reject) => { this.giveUp = () => reject(new UserError(STOPPED)); });
        this.tooLate.catch(() => { });
    }

    // Ends the running exports after the page they are at; resolves when each has recorded what it wrote
    async stop() {
        this.stopping = true;
        const timer = setTimeout(this.giveUp, STOP_WAIT_MS);
        await Promise.all([...this.active.values()].map(a => a.done));
        clearTimeout(timer);
    }

    findRecord(id) {
        return this.studioData.projects.findRecord(id);
    }

    saveRecord(id, fields) {
        return this.studioData.projects.update(id, fields);
    }

    // The SSR data source
    async describe(id) {
        const rec = await this.findRecord(id);
        const projectPath = await this.studioData.resolveProjectPath(id);
        const warnings = (await staticBuild.warnings(projectPath)).map(w => ({ ...w, label: KIND_LABELS[w.kind] }));
        const leftOut = staticBuild.leftOut(projectPath).map(name => ({ name }));
        const last = rec.exportFiles && typeof rec.exportFiles === 'object' && Array.isArray(rec.exportFiles.files) ? rec.exportFiles : null;
        return {
            dir: typeof rec.exportDir === 'string' ? rec.exportDir : '',
            warnings,
            hasWarnings: warnings.length > 0,
            leftOut,
            hasLeftOut: leftOut.length > 0,
            hasHostingFiles: leftOut.some(l => isHostingFile(l.name)),
            last: last ? { dir: String(last.dir || ''), at: String(last.at || ''), files: last.files.length } : null
        };
    }

    // The folder checks (docs/ja/deployment.md "書き出し先のフォルダ"); returns the resolved folder
    checkFolder(dir, projectPath, rec) {
        if (typeof dir !== 'string' || !dir.trim()) throw new UserError('Enter the folder to export to.');
        dir = dir.trim();
        // A path copied with "Copy as path" (Windows) or from a terminal comes wrapped in quotes
        const quoted = /^(["'])(.*)\1$/s.exec(dir);
        if (quoted) dir = quoted[2].trim();
        if (!dir) throw new UserError('Enter the folder to export to.');
        if (!path.isAbsolute(dir)) throw new UserError('Enter the full path of the folder (for example /Users/me/site-export on a Mac, C:\\Users\\me\\site-export on Windows).');
        const target = path.resolve(dir);
        const realTarget = realish(target), realProject = realish(projectPath);
        if (norm(realTarget) === norm(realProject) || isWithin(realTarget, realProject) || isWithin(realProject, realTarget)) {
            throw new UserError('Choose a folder outside the project folder (not the project folder, a folder inside it, or a folder that contains it).');
        }
        if ([...this.active.values()].some(a => sameFolder(realish(a.target), realTarget))) throw new UserError('Another export to this folder is running. Wait until it ends.');
        if (fs.existsSync(target)) {
            if (!fs.statSync(target).isDirectory()) throw new UserError('That path is a file, not a folder.');
            const previous = rec.exportFiles && typeof rec.exportFiles === 'object' && typeof rec.exportFiles.dir === 'string' ? path.resolve(rec.exportFiles.dir) : null;
            const again = previous && sameFolder(previous, target);
            if (!again && fs.readdirSync(target).length) {
                throw new UserError('The folder is not empty. Choose an empty folder for the first export, so that no other files are deleted or overwritten.');
            }
        }
        return target;
    }

    // Deletes what the previous export wrote into the same folder and this one keeps no more (a removed page), then the
    // folders that became empty. Only a file still exactly as written (its hash) is deleted, never through a symlink, and
    // never one that is the same file as a kept one (a name that differs only in case, on macOS or Windows).
    // Names that start with "." are no longer exported; one that an earlier version wrote is deleted whole or not at all (a .git may
    // be in use by now). Returns those that stay, as { unit, name } (name: with a "/" at the end for a folder).
    prune(target, prev, keep) {
        const keepLower = new Map();
        for (const k of keep) {
            const lower = k.toLowerCase();
            if (!keepLower.has(lower)) keepLower.set(lower, []);
            keepLower.get(lower).push(k);
        }
        const isKept = (f) => {
            const st = lstatOf(path.join(target, ...f.split('/')));
            return (keepLower.get(f.toLowerCase()) || []).some(k => sameFile(lstatOf(path.join(target, ...k.split('/'))), st));
        };
        const dirs = new Set();
        const leftovers = [];
        for (const unit of new Set(Array.from(prev.keys(), unitOf))) {
            // .htaccess / .nojekyll: from now on a file the user looks after
            if (!unit || isHostingFile(unit)) continue;
            const content = contentOf(target, unit);
            if (!content || content.files.some(isKept)) continue;
            if (content.files.some(f => !unchanged(target, f, prev.get(f)))) {
                leftovers.push({ unit, name: unit + (content.dirs.length ? '/' : '') });
                continue;
            }
            for (const f of content.files) fs.unlinkSync(path.join(target, ...f.split('/')));
            for (const d of content.dirs) fs.rmdirSync(path.join(target, ...d.split('/')));
            const segs = unit.split('/');
            for (let i = segs.length - 1; i > 0; i--) dirs.add(segs.slice(0, i).join('/'));
        }
        for (const [f, hash] of prev) {
            if (unitOf(f) || keep.has(f) || !unchanged(target, f, hash) || isKept(f)) continue;
            const full = path.join(target, ...f.split('/'));
            try { fs.unlinkSync(full); } catch (e) { continue; }
            const segs = f.split('/');
            for (let i = segs.length - 1; i > 0; i--) dirs.add(segs.slice(0, i).join('/'));
        }
        for (const d of Array.from(dirs).sort((a, b) => b.split('/').length - a.split('/').length)) {
            if (pathProblem(target, d + '/x')) continue;
            const full = path.join(target, ...d.split('/'));
            try {
                const st = fs.lstatSync(full);
                if (st.isDirectory() && !fs.readdirSync(full).length) fs.rmdirSync(full);
            } catch (e) { /* not empty or gone */ }
        }
        return leftovers;
    }

    // Builds into target and records what was written, even when the build stops partway (so the same folder can be
    // chosen again). Returns { result, report }; throws (after recording) when the build itself failed.
    async exportTo(id, projectPath, target, rec) {
        const prev = previousEntries(rec, target);
        const written = new Map();
        let result = null, failure = null;
        const write = safeWriter(target, prev, written);
        try {
            const build = staticBuild.build({
                inputDir: projectPath,
                outputDir: target,
                // Lets other requests be answered between two files
                beforeFile: async () => {
                    await new Promise((resolve) => setImmediate(resolve));
                    if (this.stopping) throw new UserError(STOPPED);
                },
                // Nothing may be written any more once the record is about to be saved
                writer: (relative, content) => {
                    if (this.stopping) throw new UserError(STOPPED);
                    return write(relative, content);
                },
                log: () => { },
                warn: (line) => this.logger(`[Studio] export: ${line}`)
            });
            result = await Promise.race([build, this.tooLate]);
            // Finished all the same, but with files refused by the writer above: treated like one that broke off, so that
            // nothing is deleted
            if (this.stopping) throw new UserError(STOPPED);
        } catch (e) {
            failure = e;
        }
        // The record: what this export wrote, plus the files of the last export that are still as written and were not
        // written this time because they failed (a page that could not be made keeps its last copy). After a failure,
        // all of the last export's files that are still as written stay recorded, and nothing is deleted.
        // Names that start with "." of an earlier version stay recorded as they were until they are gone from the folder.
        const hashes = Object.fromEntries(written);
        const keepPrev = failure ? Array.from(prev.keys()) : result.errors.map(e => e.page);
        for (const f of keepPrev) {
            if (Object.prototype.hasOwnProperty.call(hashes, f) || !prev.has(f) || unitOf(f)) continue;
            const h = unchanged(target, f, prev.get(f));
            if (h) hashes[f] = h;
        }
        const files = new Set(Object.keys(hashes));
        let leftovers = [];
        const units = () => Array.from(new Set(Array.from(prev.keys(), unitOf))).filter(u => u && !isHostingFile(u));
        if (!failure) {
            try { leftovers = this.prune(target, prev, files); } catch (e) {
                this.logger(`[Studio] export: could not remove old files: ${e.message}`);
                leftovers = units().filter(u => lstatOf(path.join(target, ...u.split('/')))).map(unit => ({ unit, name: unit }));
            }
        }
        const stay = new Set(failure ? units() : leftovers.map(l => l.unit));
        for (const [f, hash] of prev) {
            if (!stay.has(unitOf(f))) continue;
            files.add(f);
            if (hash) hashes[f] = hash;
        }
        // Not exportDir: another folder may have been chosen meanwhile, for the next export
        await this.saveRecord(id, { exportFiles: { dir: target, files: Array.from(files), hashes, at: new Date().toISOString() } });
        if (failure) throw failure;
        return { result, report: reportOf(result, leftovers.map(l => l.name)) };
    }

    register(app) {
        const fail = (res, id, e, extra = '') => {
            this.logger(`[Studio] export error: ${e.message}`);
            res.redirect(303, pageUrl(id, extra + '&error=' + encodeURIComponent(explain(e).slice(0, 1500))));
        };

        app.post('/_sys/studio/export', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            let locked = false, building = false, done;
            try {
                if (this.stopping) throw new UserError(STOPPED);
                await this.studioData.resolveProjectPath(id);
                // From one record, read last: "Change folder" may have run during the check
                const rec = await this.findRecord(id);
                const projectPath = path.resolve(rec.path);
                if (this.running.has(id)) throw new UserError('An export of this project is already running.');
                this.running.add(id);
                locked = true;
                const target = this.checkFolder((req.body || {}).dir, projectPath, rec);
                this.active.set(id, { target, done: new Promise((resolve) => { done = resolve; }) });
                await this.saveRecord(id, { exportDir: target });
                building = true;
                const { result, report } = await this.exportTo(id, projectPath, target, rec);
                const exported = `&exported=${result.files.length}`;
                if (report) return fail(res, id, new UserError(report), exported);
                res.redirect(303, pageUrl(id, exported));
            } catch (e) {
                // A failure partway: the files written so far are recorded (exportTo), so the same folder works again
                if (building) {
                    this.logger(`[Studio] export stopped partway: ${e.message}`);
                    if (!e.nothingWritten) e = new UserError(`${explain(e)} The files written so far are kept and recorded, so you can export to the same folder again.`);
                }
                fail(res, id, e);
            } finally {
                if (locked) this.running.delete(id);
                if (done) { this.active.delete(id); done(); }
            }
        });

        app.post('/_sys/studio/export/choose', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            try {
                await this.studioData.resolveProjectPath(id);
                if (!this.studioData.projects.desktop) throw new UserError('Choosing a folder works only in the Studio desktop app. Type the folder\'s path instead.');
                const picked = await this.studioData.projects.chooseFolder(TEXT.CHOOSE_EXPORT);
                if (typeof picked === 'string' && picked) await this.saveRecord(id, { exportDir: path.resolve(picked) });
                res.redirect(303, pageUrl(id));
            } catch (e) {
                fail(res, id, e);
            }
        });
    }
}

module.exports = StudioExport;

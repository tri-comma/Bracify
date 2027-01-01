const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const UserError = require('./user-error.cjs');
const staticBuild = require('./static-build.cjs');
const { t, number } = require('./studio-i18n/index.cjs');
const { dotUnit, isHostingFile } = require('./public-path.cjs');

// Studio side of exporting a project as a static site into a folder (Issue #147).
// Registered by studio-data.cjs, so it exists only on the system server (manageProjects).
//
// - POST /_sys/studio/export?project=<id>         field dir: builds into that folder (waits for the build), 303 to export.html
// - POST /_sys/studio/export/choose?project=<id>  asks the desktop app for a folder (server.chooseFolderHandler), stores it
// - data source _sys/studio/export.json?project=<id>  { dir, warnings, hasWarnings, leftOut, hasLeftOut, hasHostingFiles, last }
// Studio's own `projects` record keeps exportDir (the folder) and exportFiles ({ dir, files, hashes, at }: what the last
// export wrote, with the sha256 of each file's content, so only files still as written are ever replaced or deleted).

// File-system errors in plain words (docs/ja/concept.md: the user knows HTML, not error codes)
const FS_KEYS = { EACCES: 'notAllowed', EPERM: 'notAllowed', ENOSPC: 'full', EROFS: 'readOnly', ENOTDIR: 'inTheWay', EEXIST: 'inTheWay' };
const STOP_WAIT_MS = 5000; // for the page being made when Studio is closed; quitting itself waits 10 seconds
const explain = (e) => e && e.userSafe ? e.message : t(e && FS_KEYS[e.code] ? `export.fs.${FS_KEYS[e.code]}` : 'export.unexpected');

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
const listOf = (items) => items.length <= 5 ? items.join(t('list.separator')) : t('export.andMore', { files: items.slice(0, 5).join(t('list.separator')), more: number(items.length - 5) });

// What the screen says about an export that wrote some files but not all (docs/ja/deployment.md); '' when all went well
function reportOf(result, leftovers) {
    const out = [];
    const say = (key, files) => out.push(t(`export.report.${key}`, { files: listOf(files) }));
    if (leftovers.length) say('leftovers', leftovers);
    const byReason = (reason) => result.notWritten.filter(n => n.reason === reason).map(n => n.file);
    if (result.skippedRendered.length) say('admin', result.skippedRendered);
    if (result.skippedNoData.length) say('noData', result.skippedNoData);
    const coded = result.errors.filter(e => e.reason === 'code').map(e => e.page);
    if (coded.length) say('code', coded);
    const unbuilt = result.errors.filter(e => !e.code && !e.reason).map(e => e.page);
    if (unbuilt.length) say('unbuilt', unbuilt);
    const unwritten = result.errors.filter(e => e.code).map(e => t('export.fileProblem', { file: e.page, problem: t(`export.short.${FS_KEYS[e.code] || 'other'}`) }));
    if (unwritten.length) say('unwritten', unwritten);
    const yours = byReason('yours');
    if (yours.length) say('yours', yours);
    const unknown = byReason('unknown');
    if (unknown.length) say('unknown', unknown);
    const link = byReason('link');
    if (link.length) say('link', link);
    const blocked = byReason('blocked');
    if (blocked.length) say('blocked', blocked);
    if (result.links.length) say('links', result.links);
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
        this.tooLate = new Promise((resolve, reject) => { this.giveUp = () => reject(new UserError(t('export.stopped'))); });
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
        const warnings = (await staticBuild.warnings(projectPath)).map(w => ({ ...w, label: t(`export.kind.${w.kind}`) }));
        const leftOut = staticBuild.leftOut(projectPath).map(name => ({ name }));
        const last = rec.exportFiles && typeof rec.exportFiles === 'object' && Array.isArray(rec.exportFiles.files) ? rec.exportFiles : null;
        return {
            dir: typeof rec.exportDir === 'string' ? rec.exportDir : '',
            warnings,
            hasWarnings: warnings.length > 0,
            leftOut,
            hasLeftOut: leftOut.length > 0,
            hasHostingFiles: leftOut.some(l => isHostingFile(l.name)),
            last: last ? { dir: String(last.dir || ''), at: String(last.at || ''), files: last.files.length, filesText: t('export.files', { n: last.files.length }) } : null
        };
    }

    // The folder checks (docs/ja/deployment.md "書き出し先のフォルダ"); returns the resolved folder
    checkFolder(dir, projectPath, rec) {
        if (typeof dir !== 'string' || !dir.trim()) throw new UserError(t('export.enterFolder'));
        dir = dir.trim();
        // A path copied with "Copy as path" (Windows) or from a terminal comes wrapped in quotes
        const quoted = /^(["'])(.*)\1$/s.exec(dir);
        if (quoted) dir = quoted[2].trim();
        if (!dir) throw new UserError(t('export.enterFolder'));
        if (!path.isAbsolute(dir)) throw new UserError(t('export.enterFullPath'));
        const target = path.resolve(dir);
        const realTarget = realish(target), realProject = realish(projectPath);
        if (norm(realTarget) === norm(realProject) || isWithin(realTarget, realProject) || isWithin(realProject, realTarget)) {
            throw new UserError(t('export.outside'));
        }
        if ([...this.active.values()].some(a => sameFolder(realish(a.target), realTarget))) throw new UserError(t('export.sameFolder'));
        if (fs.existsSync(target)) {
            if (!fs.statSync(target).isDirectory()) throw new UserError(t('export.isFile'));
            const previous = rec.exportFiles && typeof rec.exportFiles === 'object' && typeof rec.exportFiles.dir === 'string' ? path.resolve(rec.exportFiles.dir) : null;
            const again = previous && sameFolder(previous, target);
            if (!again && fs.readdirSync(target).length) {
                throw new UserError(t('export.notEmpty'));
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
                    if (this.stopping) throw new UserError(t('export.stopped'));
                },
                // Nothing may be written any more once the record is about to be saved
                writer: (relative, content) => {
                    if (this.stopping) throw new UserError(t('export.stopped'));
                    return write(relative, content);
                },
                log: () => { },
                warn: (line) => this.logger(`[Studio] export: ${line}`)
            });
            result = await Promise.race([build, this.tooLate]);
            // Finished all the same, but with files refused by the writer above: treated like one that broke off, so that
            // nothing is deleted
            if (this.stopping) throw new UserError(t('export.stopped'));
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
            res.redirect(303, pageUrl(id, `${extra}&${this.server.studioError(explain(e), 1500)}`));
        };

        app.post('/_sys/studio/export', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            let locked = false, building = false, done;
            try {
                if (this.stopping) throw new UserError(t('export.stopped'));
                await this.studioData.resolveProjectPath(id);
                // From one record, read last: "Change folder" may have run during the check
                const rec = await this.findRecord(id);
                const projectPath = path.resolve(rec.path);
                if (this.running.has(id)) throw new UserError(t('export.running'));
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
                    if (!e.nothingWritten) e = new UserError(t('export.partway', { reason: explain(e) }));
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
                if (!this.studioData.projects.desktop) throw new UserError(t('export.chooseDesktop'));
                const picked = await this.studioData.projects.chooseFolder({ title: t('choose.exportTitle'), buttonLabel: t('choose.exportButton') });
                if (typeof picked === 'string' && picked) await this.saveRecord(id, { exportDir: path.resolve(picked) });
                res.redirect(303, pageUrl(id));
            } catch (e) {
                fail(res, id, e);
            }
        });
    }
}

module.exports = StudioExport;

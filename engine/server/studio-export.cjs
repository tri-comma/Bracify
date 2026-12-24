const fs = require('fs');
const path = require('path');
const db = require('./db/index.cjs');
const UserError = require('./user-error.cjs');
const staticBuild = require('./static-build.cjs');

// Studio side of exporting a project as a static site into a folder (Issue #147).
// Registered by studio-data.cjs, so it exists only on the system server (manageProjects).
//
// - POST /_sys/studio/export?project=<id>         field dir: builds into that folder (waits for the build), 303 to export.html
// - POST /_sys/studio/export/choose?project=<id>  asks the desktop app for a folder (server.chooseFolderHandler), stores it
// - data source _sys/studio/export.json?project=<id>  { dir, warnings, hasWarnings, last }
// Studio's own `projects` record keeps exportDir (the folder) and exportFiles ({ dir, files, at }: what the last export wrote).

const KIND_LABELS = {
    form: 'A form on this page sends to _sys/data/. Sending it saves nothing on a static host.',
    query: 'Data on this page depends on the URL query ({?id} and the like). That data is not shown.',
    admin: 'Only the administrator can see this page. It is not exported.'
};

const pageUrl = (id, extra = '') => `/export.html?project=${encodeURIComponent(String(id || ''))}${extra}`;
const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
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

class StudioExport {
    constructor(studioData) {
        this.studioData = studioData;
        this.server = studioData.server;
        this.logger = studioData.logger;
        this.running = new Set(); // project ids being exported
    }

    async findRecord(id) {
        if (!id || typeof id !== 'string') throw new UserError('Project id is required');
        const record = ((await db.find('projects', { id })) || [])[0];
        if (!record) throw new UserError(`Project not found: ${id}`);
        return record;
    }

    async saveRecord(id, fields) {
        const rec = await this.findRecord(id);
        await db.save('projects', id, { ...rec, ...fields, id });
    }

    // The SSR data source
    async describe(id) {
        const rec = await this.findRecord(id);
        const projectPath = await this.studioData.resolveProjectPath(id);
        const warnings = (await staticBuild.warnings(projectPath)).map(w => ({ ...w, label: KIND_LABELS[w.kind] }));
        const last = rec.exportFiles && typeof rec.exportFiles === 'object' && Array.isArray(rec.exportFiles.files) ? rec.exportFiles : null;
        return {
            dir: typeof rec.exportDir === 'string' ? rec.exportDir : '',
            warnings,
            hasWarnings: warnings.length > 0,
            last: last ? { dir: String(last.dir || ''), at: String(last.at || ''), files: last.files.length } : null
        };
    }

    // The folder checks (docs/ja/deployment.md "書き出し先のフォルダ"); returns the resolved folder
    checkFolder(dir, projectPath, rec) {
        if (typeof dir !== 'string' || !dir.trim()) throw new UserError('Enter the folder to export to.');
        dir = dir.trim();
        if (!path.isAbsolute(dir)) throw new UserError('Enter the full path of the folder (for example /Users/me/site-export).');
        const target = path.resolve(dir);
        const realTarget = realish(target), realProject = realish(projectPath);
        if (norm(realTarget) === norm(realProject) || isWithin(realTarget, realProject) || isWithin(realProject, realTarget)) {
            throw new UserError('Choose a folder outside the project folder (not the project folder, a folder inside it, or a folder that contains it).');
        }
        if (fs.existsSync(target)) {
            if (!fs.statSync(target).isDirectory()) throw new UserError('That path is a file, not a folder.');
            const previous = rec.exportFiles && typeof rec.exportFiles === 'object' && typeof rec.exportFiles.dir === 'string' ? path.resolve(rec.exportFiles.dir) : null;
            const again = previous && norm(previous) === norm(target);
            if (!again && fs.readdirSync(target).length) {
                throw new UserError('The folder is not empty. Choose an empty folder for the first export, so that no other files are deleted or overwritten.');
            }
        }
        return target;
    }

    // Deletes what the previous export wrote into the same folder and this one did not (a removed page), then the folders
    // that became empty. Nothing else in the folder is touched.
    prune(target, previous, files) {
        if (!previous || norm(path.resolve(String(previous.dir || ''))) !== norm(target) || !Array.isArray(previous.files)) return;
        const keep = new Set(files);
        const dirs = new Set();
        for (const f of previous.files) {
            if (typeof f !== 'string' || keep.has(f)) continue;
            const full = path.resolve(target, f);
            if (!isWithin(full, target)) continue;
            try { fs.unlinkSync(full); } catch (e) { /* already gone */ }
            for (let d = path.dirname(full); isWithin(d, target); d = path.dirname(d)) dirs.add(d);
        }
        for (const d of Array.from(dirs).sort((a, b) => b.length - a.length)) {
            try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) { /* not empty or gone */ }
        }
    }

    register(app) {
        const fail = (res, id, e) => {
            this.logger(`[Studio] export error: ${e.message}`);
            res.redirect(303, pageUrl(id, '&error=' + encodeURIComponent((e.userSafe ? e.message : 'Internal Server Error').slice(0, 300))));
        };

        app.post('/_sys/studio/export', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            let locked = false;
            try {
                const projectPath = await this.studioData.resolveProjectPath(id);
                const rec = await this.findRecord(id);
                if (this.running.has(id)) throw new UserError('An export of this project is already running.');
                this.running.add(id);
                locked = true;
                const target = this.checkFolder((req.body || {}).dir, projectPath, rec);
                await this.saveRecord(id, { exportDir: target });
                const result = await staticBuild.build({
                    inputDir: projectPath,
                    outputDir: target,
                    log: () => { },
                    warn: (line) => this.logger(`[Studio] export: ${line}`)
                });
                this.prune(target, rec.exportFiles, result.files);
                await this.saveRecord(id, { exportDir: target, exportFiles: { dir: target, files: result.files, at: new Date().toISOString() } });
                if (result.errors.length) {
                    throw new UserError(`Exported, but ${result.errors.length} page(s) could not be built: ${result.errors.map(e => e.page).join(', ')}. See the Studio log.`);
                }
                res.redirect(303, pageUrl(id, `&exported=${result.files.length}`));
            } catch (e) {
                fail(res, id, e);
            } finally {
                if (locked) this.running.delete(id);
            }
        });

        app.post('/_sys/studio/export/choose', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            try {
                await this.studioData.resolveProjectPath(id);
                const choose = this.server.chooseFolderHandler;
                if (typeof choose !== 'function') throw new UserError('Choosing a folder works only in the Studio desktop app. Type the folder\'s path instead.');
                const picked = await choose();
                if (typeof picked === 'string' && picked) await this.saveRecord(id, { exportDir: path.resolve(picked) });
                res.redirect(303, pageUrl(id));
            } catch (e) {
                fail(res, id, e);
            }
        });
    }
}

module.exports = StudioExport;

const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db/index.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');
const folders = require('./studio-folders.cjs');
const StudioTemplates = require('./studio-templates.cjs');
const i18n = require('./studio-i18n/index.cjs');
const Bracify = require('../lib/engine.cjs');
const { t } = i18n;

// Studio's project list (Issue #129, docs/ja/studio.md). Registered by studio-data.cjs, so it exists only on the system
// server (manageProjects).
//
// - POST /_sys/studio/projects/open | create | folder | update | remove | show   (always 303 to a fixed Studio page)
// - data sources _sys/studio/projects.json, _sys/studio/project.json?project=<id> and _sys/studio/studio.json (what "New
//   project" can do: { desktop, templates, ... })
// A removed project keeps its record, hidden with removed / removed_at: the id decides where the published site is on the
// server, so opening the same folder again must bring back the same id.

const ENGINE_FILE = path.join(__dirname, '../lib/engine.cjs');
const MAX_NAME = 100;

const str = (v) => (typeof v === 'string' ? v : '');
const enc = (v) => encodeURIComponent(str(v));
const projectPage = (id, extra = '') => `/project.html?id=${enc(id)}${extra}`;
const byAge = (a, b) => (str(a._created_at) < str(b._created_at) ? -1 : str(a._created_at) > str(b._created_at) ? 1 : 0) || str(a.name).localeCompare(str(b.name)) || (String(a.id) < String(b.id) ? -1 : 1);
const newPage = (name, template) => `/new.html?name=${enc(name)}&template=${enc(template)}`;
const hasTarget = (rec) => !!(rec.publish_host || rec.publish_url);

// Two names of one file: macOS and Windows do not tell upper and lower case apart
const nameKey = (name) => { const n = name.normalize('NFC'); return process.platform === 'linux' ? n : n.toLowerCase(); };

const WRITE_MESSAGES = { EACCES: 'folder.notAllowed', EPERM: 'folder.notAllowed', EROFS: 'folder.notAllowed', ENOSPC: 'folder.diskFull', ENOENT: 'folder.notFound', ENAMETOOLONG: 'name.long' };

// Why a project could not be made, for the screen
const createProblem = (e) => (e && e.userSafe ? e.message : t((e && WRITE_MESSAGES[e.code]) || 'error.unexpected'));

const folderDialog = (kind, params) => ({ title: t(`choose.${kind}Title`, params), buttonLabel: t(`choose.${kind}Button`) });

// index.html of a new project
const starterPage = () => `<!DOCTYPE html>
<html lang="${i18n.current()}">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${t('scaffold.starterTitle')}</title>
    <script src="bracify.js"></script>
</head>

<body>
    <h1>${t('scaffold.starterHeading')}</h1>
    <p>${t('scaffold.starterText')}</p>
</body>

</html>
`;

// The name of a new project is the name of its folder, valid on every system so that the folder can be moved to another one
function checkFolderName(value) {
    const name = str(value).trim();
    if (!name) throw new UserError(t('name.empty'));
    if (/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) || name.startsWith('.') || name.endsWith('.')) throw new UserError(t('name.characters'));
    if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\..*)?$/i.test(name)) throw new UserError(t('name.windows'));
    if (Array.from(name).length > 80 || Buffer.byteLength(name) > 200) throw new UserError(t('name.long'));
    return name;
}

class StudioProjects {
    constructor(studioData) {
        this.studioData = studioData;
        this.server = studioData.server;
        this.logger = studioData.logger;
        this.templates = new StudioTemplates(this.server.templatesDir, this.logger);
        this.writes = Promise.resolve();
        this.registrations = Promise.resolve();
        this.dialogOpen = false;
    }

    // Whether the desktop app is there to show a folder dialog
    get desktop() {
        return typeof this.server.chooseFolderHandler === 'function';
    }

    // --- Records ---

    // The project with this id, unless it was removed from the list
    async findRecord(id) {
        if (!id || typeof id !== 'string') throw new UserError(t('error.projectId'));
        const record = ((await db.find('projects', { id })) || [])[0];
        if (!record || record.removed) throw new UserError(t('error.projectNotFound', { id }));
        return record;
    }

    // Changes some fields of a record (undefined deletes one). The record is read again and the changes run one after another:
    // a preview start waits up to 30 seconds, and saving what it read before would undo a new name. A removed record is
    // updated too, so that a publish that is just ending is never lost. fields: an object, or (record as it is now) => object.
    update(id, fields) {
        const run = async () => {
            const record = ((await db.find('projects', { id: String(id) })) || [])[0];
            if (!record) throw new UserError(t('error.projectNotFound', { id }));
            await db.save('projects', record.id, { ...record, ...(typeof fields === 'function' ? fields(record) : fields), id: record.id });
        };
        const job = this.writes.then(run, run);
        this.writes = job.catch(() => { });
        return job;
    }

    // Registers a folder; returns the id
    async add(record) {
        if (record.path) settings.ensureTimeZone(record.path);
        const now = this.server.now().toISOString();
        return db.save('projects', record.id || null, Bracify.stampCreate({ port: '', status: 'stopped', pid: '', ...record }, now));
    }

    // Every record with its folder: { rec, path, stat }
    async located() {
        const records = ((await db.find('projects', {})) || []).sort(byAge);
        return Promise.all(records.map(async (rec) => {
            const folder = str(rec.path) ? path.resolve(rec.path) : '';
            return { rec, path: folder, stat: folder ? await folders.statFolder(folder) : null };
        }));
    }

    // Finding a folder in the list and adding it must not interleave with another request doing the same
    exclusive(fn) {
        const job = this.registrations.then(fn, fn);
        this.registrations = job.catch(() => { });
        return job;
    }

    // --- Data sources ---

    view({ rec, path: folder, stat }) {
        const id = String(rec.id);
        const running = this.server.processManager.get(id);
        const starting = this.server.processManager.starting.has(id);
        const { publishing, exporting } = this.work(id);
        return {
            id,
            name: str(rec.name) || path.basename(folder) || id,
            path: folder,
            port: rec.port === undefined || rec.port === null ? '' : rec.port,
            running: !!running,
            missing: !stat,
            url: running ? `http://127.0.0.1:${running.port}/` : '',
            published: str(rec.publish_url),
            previewing: !!running || starting,
            publishing,
            exporting,
            free: !running && !starting && !publishing && !exporting,
            hasIndex: !!stat && fs.existsSync(path.join(folder, 'index.html')),
            hasAdmin: !!stat && fs.existsSync(path.join(folder, 'admin.html')),
            // Made from a template, and neither published nor exported yet: what to do next is shown
            isNew: !!stat && !!rec.template && !rec.publish_url && !rec.exportFiles,
            desktop: this.desktop
        };
    }

    async list() {
        return (await this.located()).filter(p => !p.rec.removed).map(p => this.view(p));
    }

    // For the screens: a list that cannot be read must not look like an empty one, nor a project like one that was removed
    async forScreen(id) {
        try {
            if (id !== undefined) return await this.describe(id);
            const items = await this.list();
            return { items, none: !items.length, unreadable: false };
        } catch (e) {
            if (e.userSafe) throw e;
            this.logger(`[Studio] the project list could not be read: ${e.stack || e.message}`);
            return { items: [], none: false, unreadable: true };
        }
    }

    async describe(id) {
        const rec = await this.findRecord(id);
        const folder = str(rec.path) ? path.resolve(rec.path) : '';
        const stat = folder ? await folders.statFolder(folder) : null;
        return { ...this.view({ rec, path: folder, stat }), code: stat ? await this.studioData.code.summary(rec.id, folder) : null };
    }

    // --- Work in progress ---

    work(id) {
        const job = this.studioData.publish.jobs.get(id);
        return { publishing: !!job && job.status === 'running', exporting: this.studioData.exporter.running.has(id) };
    }

    // Any publish or export of any project (asked before quitting)
    busy() {
        return {
            publishing: Array.from(this.studioData.publish.jobs.values()).some(j => j.status === 'running'),
            exporting: this.studioData.exporter.running.size > 0
        };
    }

    // what: 'Folder' (to change it) or 'Remove' (the project)
    refuseWork(id, what) {
        const { publishing, exporting } = this.work(id);
        if (publishing) throw new UserError(t(`work.publishing${what}`));
        if (exporting) throw new UserError(t(`work.exporting${what}`));
    }

    refusePreview(id) {
        if (this.server.processManager.get(id) || this.server.processManager.starting.has(id)) throw new UserError(t('work.previewFolder'));
    }

    // Saves `fields` unless `check` throws. It is asked again after the save: a preview or a publish that read the record
    // before the save has begun by then, and in that case the record is put back.
    async updateUnless(rec, fields, check) {
        check();
        await this.update(rec.id, fields);
        try { check(); } catch (e) {
            await this.update(rec.id, Object.fromEntries(Object.keys(fields).map(k => [k, rec[k]])));
            throw e;
        }
    }

    // --- Folders ---

    async chooseFolder(options) {
        if (!this.desktop) throw new UserError(t('error.desktopOnly'));
        if (this.dialogOpen) throw new UserError(t('error.dialogOpen'));
        this.dialogOpen = true;
        try {
            const picked = await this.server.chooseFolderHandler(options);
            return typeof picked === 'string' && picked ? picked : null;
        } finally { this.dialogOpen = false; }
    }

    // The folder the user chose: from the dialog, or typed when Studio is open in a browser. null when cancelled.
    async askFolder(options, typed) {
        if (this.desktop) return this.chooseFolder(options);
        const text = str(typed).trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
        if (!path.isAbsolute(text)) throw new UserError(t('folder.fullPath'));
        return text;
    }

    // The folders Studio itself uses
    async studioFolders() {
        const own = [require('./publish/studio-key.cjs').keyPaths().dir];
        if (this.server.dataDir) own.push(this.server.dataDir);
        const app = [this.server.currentProjectPath, this.server.templatesDir].filter(Boolean);
        return { data: await Promise.all(own.map(folders.look)), app: await Promise.all(app.map(folders.look)) };
    }

    async checkFolder(folder) {
        const here = await folders.look(folder);
        if (!here.stat) throw new UserError(t('folder.notFound'));
        const above = await folders.lineage(here.path);
        const own = await this.studioFolders();
        if (above.some(a => [...own.data, ...own.app].some(o => folders.same(a, o)))) throw new UserError(t('folder.ofStudio'));
        return { ...here, above, own };
    }

    // The folder of one site: a preview serves and watches everything in it
    async checkSite(folder) {
        const here = await this.checkFolder(folder);
        const home = await folders.lineage(os.homedir());
        if (folders.isDisk(here.path) || home.some(h => folders.same(h, here))) throw new UserError(t('folder.tooWide'));
        for (const o of here.own.data) {
            if ((await folders.lineage(o.path)).some(l => folders.same(l, here))) throw new UserError(t('folder.ofStudio'));
        }
        return here;
    }

    // --- Operations: each returns the page to go to ---

    async open(typed) {
        const picked = await this.askFolder(folderDialog('site'), typed);
        if (!picked) return '/index.html';
        return this.exclusive(async () => {
            const here = await this.checkSite(picked);
            const known = (await this.located()).filter(p => folders.same(p, here));
            const listed = known.find(p => !p.rec.removed);
            if (listed) {
                settings.ensureTimeZone(here.path);
                return projectPage(listed.rec.id, '&notice=already');
            }
            // A published one first: its id is what ties the folder to its site
            const removed = known.sort((a, b) => (hasTarget(b.rec) - hasTarget(a.rec)) || (str(a.rec.removed_at) < str(b.rec.removed_at) ? 1 : -1))[0];
            if (removed) {
                await this.update(removed.rec.id, { removed: undefined, removed_at: undefined });
                settings.ensureTimeZone(here.path);
                return projectPage(removed.rec.id, '&notice=restored');
            }
            const name = Array.from(path.basename(here.path)).slice(0, MAX_NAME).join('');
            return projectPage(await this.add({ name, path: here.path }));
        });
    }

    // The files a new project starts with, besides bracify.js. template: what the form sent; nothing is a blank project.
    starterFiles(template) {
        if (template === undefined || template === '') return [{ rel: 'index.html', content: starterPage() }];
        if (!this.templates.list().some(item => item.id === template)) throw new UserError(t('error.template'));
        try { return this.templates.files(template); } catch (e) {
            this.logger(`[Studio] The template "${template}" cannot be used: ${e.stack || e.message}`);
            throw new UserError(t('error.template'));
        }
    }

    async create(typedName, typedParent, template) {
        const name = checkFolderName(typedName);
        const files = this.starterFiles(template);
        const picked = await this.askFolder(folderDialog('place', { name }), typedParent);
        if (!picked) return newPage(name, template);
        return this.exclusive(async () => {
            const parent = await this.checkFolder(picked);
            const target = path.join(parent.path, name);
            const known = await this.located();
            const inside = known.find(p => !p.rec.removed && p.stat && parent.above.some(a => folders.same(a, p)));
            if (inside) throw new UserError(t('folder.inside', { name: inside.rec.name }));
            // Records of a folder that was there before
            const gone = [];
            for (const p of known) {
                if (p.stat || !p.path || nameKey(path.basename(p.path)) !== nameKey(name)) continue;
                if (p.path === target || folders.same(await folders.look(path.dirname(p.path)), parent)) gone.push(p.rec);
            }
            const pointing = gone.find(r => !r.removed);
            if (pointing) throw new UserError(t('folder.pointsThere', { name: pointing.name }));

            const id = await this.makeProject(name, target, files, template);
            // A removed record of the old folder would send the new site to the old one's server later
            for (const r of gone) await db.remove('projects', { id: r.id });
            return projectPage(id, '&notice=created');
        });
    }

    // Makes the folder and its files and registers it. Nothing that exists is written over, and after a failure only what
    // was made here is deleted, never recursively. files: [{ rel, content }]
    async makeProject(name, target, files, template) {
        const all = [...files, { rel: 'bracify.js', content: fs.readFileSync(ENGINE_FILE) }];
        try { fs.mkdirSync(target); } catch (e) {
            if (e.code === 'EEXIST') throw new UserError(t('folder.exists', { name }));
            throw e;
        }
        const made = [], madeDirs = [target];
        const makeDir = (dir) => {
            if (madeDirs.includes(dir)) return;
            makeDir(path.dirname(dir));
            fs.mkdirSync(dir);
            madeDirs.push(dir);
        };
        try {
            for (const { rel, content } of all) {
                const file = path.join(target, rel);
                makeDir(path.dirname(file));
                const fd = fs.openSync(file, 'wx');
                made.push(file);
                try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
            }
            if (settings.ensureTimeZone(target)) made.push(path.join(target, '_sys', 'settings.json'));
            return await this.add({ name, path: target, ...(template ? { template } : {}) });
        } catch (e) {
            for (const f of made) try { fs.unlinkSync(f); } catch (e2) { /* gone */ }
            for (const d of [path.join(target, '_sys'), ...madeDirs.reverse()]) try { fs.rmdirSync(d); } catch (e2) { /* not there, or not empty */ }
            if (!fs.existsSync(target)) throw e;
            this.logger(`[Studio] ${target} could not be deleted after this error: ${e.stack || e.message}`);
            throw new UserError([createProblem(e), t('new.leftOver', { path: target })].join(' '));
        }
    }

    async changeFolder(id, typed) {
        const before = await this.findRecord(id);
        const check = () => { this.refusePreview(id); this.refuseWork(id, 'Folder'); };
        check();
        const picked = await this.askFolder(folderDialog('folder', { name: before.name }), typed);
        if (!picked) return projectPage(id);
        return this.exclusive(async () => {
            const rec = await this.findRecord(id);
            const here = await this.checkSite(picked);
            const others = (await this.located()).filter(p => folders.same(p, here));
            if (others.some(p => p.rec.id === rec.id)) return projectPage(id);
            const listed = others.find(p => !p.rec.removed);
            if (listed) throw new UserError(t('folder.usedBy', { name: listed.rec.name }));
            await this.updateUnless(rec, { path: here.path }, check);
            await this.studioData.code.forget(rec.id); // the code of the other folder has to be looked at
            // A hidden record of this folder has no more use, unless it is the only way back to its published site
            for (const p of others) if (!hasTarget(p.rec)) await db.remove('projects', { id: p.rec.id });
            return projectPage(id, '&notice=folder');
        });
    }

    async edit(id, body) {
        await this.findRecord(id);
        const name = str(body.name).trim();
        if (!name) throw new UserError(t('name.empty'));
        if (Array.from(name).length > MAX_NAME) throw new UserError(t('name.long'));
        const text = str(body.port).trim();
        const port = Number(text);
        if (text && !(/^\d+$/.test(text) && port >= 1 && port <= 65535)) throw new UserError(t('name.port'));
        await this.update(id, { name, port: text ? port : '' });
        return projectPage(id, '&notice=saved');
    }

    // Only hides the record: the folder and its files are never touched
    async remove(id) {
        const rec = await this.findRecord(id);
        await this.updateUnless(rec, { removed: true, removed_at: this.server.now().toISOString() }, () => this.refuseWork(id, 'Remove'));
        await this.studioData.code.forget(rec.id);
        await this.server.processManager.stopWhenStarted(id);
        await this.update(id, { status: 'stopped', pid: '' });
        return '/index.html?notice=removed';
    }

    async show(id) {
        const rec = await this.findRecord(id);
        if (typeof this.server.showFolderHandler !== 'function') throw new UserError(t('error.desktopOnly'));
        const folder = str(rec.path) ? path.resolve(rec.path) : '';
        if (!folder || !(await folders.statFolder(folder))) throw new UserError(t('folder.notFound'));
        const page = path.join(folder, 'index.html');
        await this.server.showFolderHandler(fs.existsSync(page) ? page : folder);
    }

    register(app) {
        const route = (name, run, errorPage) => app.post(`/_sys/studio/projects/${name}`, async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = str((req.query || {}).project), body = req.body || {};
            try {
                res.redirect(303, await run(id, body));
            } catch (e) {
                this.logger(`[Studio] projects/${name} error: ${e && (e.userSafe ? e.message : e.stack || e.message)}`);
                const text = name === 'create' ? createProblem(e) : e && e.userSafe ? e.message : t('error.unexpected');
                res.redirect(303, this.server.withError(errorPage(id, body), text));
            }
        });
        route('open', (id, body) => this.open(body.path), () => '/index.html');
        route('create', (id, body) => this.create(body.name, body.parent, body.template), (id, body) => newPage(body.name, body.template));
        route('folder', (id, body) => this.changeFolder(id, body.path), (id) => projectPage(id));
        route('update', (id, body) => this.edit(id, body), (id) => projectPage(id));
        route('remove', (id) => this.remove(id), (id) => projectPage(id));
        // Back to the screen with the button
        const showPage = (id, body) => (body.from === 'check' ? `/check.html?project=${enc(id)}` : projectPage(id));
        route('show', async (id, body) => { await this.show(id); return showPage(id, body); }, showPage);
    }
}

module.exports = StudioProjects;

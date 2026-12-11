const fs = require('fs');
const path = require('path');
const db = require('./db/index.cjs');
const scanner = require('./schema-scanner.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');
const auth = require('./auth.cjs');
const StudioPublish = require('./studio-publish.cjs');

// Studio Data Manager server side (Issue #9).
// Enabled only on the system server (manageProjects). Operates on a *target project's* DB through
// a separate DB manager instance (db.openProject) so Studio's own DB is never touched.

const STUDIO_HREF = /^\/?_sys\/studio\/(entities|records|schema|settings|publish|protection)\.json(?:\?(.*))?$/;

// Plain-language names of the refusal reasons (#124); the internal keys never reach the screen
const PROTECTION_LABELS = [
    ['rate', 'Too many sends from one visitor'],
    ['honeypot', 'Caught by the hidden field'],
    ['tooFast', 'Sent too quickly after the page opened'],
    ['token', 'Page opened too long ago, or not opened at all'],
    ['cap', 'Record limit reached'],
    ['size', 'Form too large']
];

const getPath = (obj, name) => name.split('.').reduce((o, k) => (o && typeof o === 'object') ? o[k] : undefined, obj);

// Derived properties so Studio pages can render generic forms with plain data-t-if
const decorateField = (f) => ({
    ...f,
    isEnum: f.type === 'enum',
    isCheckbox: f.type === 'checkbox' || f.type === 'boolean',
    isTextarea: f.type === 'text' && f.maxlength !== null && f.maxlength > 200,
    isPlain: !(f.type === 'enum' || f.type === 'checkbox' || f.type === 'boolean' || (f.type === 'text' && f.maxlength !== null && f.maxlength > 200)),
    inputType: ({ string: 'text', unknown: 'text', object: 'text', text: 'text', enum: 'text', boolean: 'checkbox' })[f.type] || f.type
});

const displayValue = (v) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
};

const toCell = (field, record) => {
    const raw = getPath(record, field.name);
    const value = displayValue(raw);
    const d = decorateField(field);
    return {
        ...d,
        value,
        isChecked: d.isCheckbox && (raw === true || value === 'on' || value === 'true'),
        isUnchecked: d.isCheckbox && !(raw === true || value === 'on' || value === 'true'),
        options: Array.isArray(field.options) ? field.options.map(o => ({ value: o, isSelected: o === value })) : []
    };
};

class StudioData {
    constructor(server) {
        this.server = server;
        this.logger = server.logger;
        this.publish = new StudioPublish(this); // SSH publishing (#105); publishImpl may be set by tests
    }

    // { id -> project path } via Studio's own 'projects' entity
    async resolveProjectPath(id) {
        if (!id || typeof id !== 'string') throw new UserError('Project id is required');
        const records = await db.find('projects', { id });
        const record = records && records[0];
        if (!record) throw new UserError(`Project not found: ${id}`);
        if (!record.path) throw new UserError(`Project has no path: ${id}`);
        const p = path.resolve(record.path);
        if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new UserError('Project path not found');
        return p;
    }

    checkEntity(entity) {
        if (!scanner.isValidEntityName(entity)) throw new UserError('Invalid entity name');
    }

    async withProjectDb(projectId, fn) {
        const projectPath = await this.resolveProjectPath(projectId);
        const dbm = await db.openProject(projectPath);
        try {
            return await fn(dbm, projectPath);
        } finally {
            await dbm.close();
        }
    }

    // Scan HTML + existing DB data
    async loadSchemas(dbm, projectPath) {
        const first = scanner.scan(projectPath);
        const names = new Set(first.map(e => e.entity));
        try {
            for (const row of await dbm.list()) if (scanner.isValidEntityName(row.name)) names.add(row.name);
        } catch (e) { /* ignore */ }
        const records = {};
        for (const name of names) {
            try { records[name] = await dbm.find(name, {}); } catch (e) { records[name] = []; }
        }
        return scanner.scan(projectPath, { records });
    }

    async schemaFor(dbm, projectPath, entity) {
        const schemas = await this.loadSchemas(dbm, projectPath);
        return schemas.find(s => s.entity === entity) || null;
    }

    // The "Protection" card (#124): what the preview server recorded in <project>/_sys/protection.json, ready for the template.
    // Never throws: a missing project, a missing file or a broken one all give the empty state.
    async describeProtection(id) {
        const empty = { empty: true, hasNearCap: false, rows: [], nearCap: [], todaySum: 0, totalSum: 0 };
        try {
            const projectPath = await this.resolveProjectPath(id);
            const doc = JSON.parse(fs.readFileSync(path.join(projectPath, '_sys', 'protection.json'), 'utf8'));
            if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return empty;
            const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
            const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
            const today = obj(doc.today), total = obj(doc.total);
            const rows = PROTECTION_LABELS.map(([key, label]) => ({ label, today: num(today[key]), total: num(total[key]) }));
            const nearCap = Object.entries(obj(doc.nearCap))
                .filter(([name, v]) => /^[A-Za-z0-9_-]+$/.test(name) && v && typeof v === 'object' && Number.isFinite(v.count) && Number.isFinite(v.cap))
                .map(([entity, v]) => ({ entity, count: v.count, cap: v.cap }));
            const todaySum = rows.reduce((a, r) => a + r.today, 0), totalSum = rows.reduce((a, r) => a + r.total, 0);
            if (!totalSum && !todaySum && !nearCap.length) return empty;
            return { empty: false, hasNearCap: nearCap.length > 0, rows, nearCap, todaySum, totalSum };
        } catch (e) {
            return empty;
        }
    }

    // SSR data fetcher for virtual hrefs (returns undefined when href is not a studio href)
    async fetch(href) {
        const m = String(href).match(STUDIO_HREF);
        if (!m) return undefined;
        const kind = m[1];
        const q = Object.fromEntries(new URLSearchParams(m[2] || ''));
        try {
            if (kind === 'settings') return settings.describe(await this.resolveProjectPath(q.project));
            if (kind === 'publish') return await this.publish.describe(q.project);
            if (kind === 'protection') return await this.describeProtection(q.project);
            return await this.withProjectDb(q.project, async (dbm, projectPath) => {
                if (kind === 'entities') {
                    return (await this.loadSchemas(dbm, projectPath)).map(e => ({
                        ...e,
                        fieldCount: e.fields.length,
                        fileCount: e.files.length
                    }));
                }
                this.checkEntity(q.entity);
                const schema = await this.schemaFor(dbm, projectPath, q.entity);
                const fields = schema ? schema.fields : [];
                if (kind === 'schema') {
                    return schema ? { ...schema, fields: fields.map(decorateField), fieldCount: fields.length } : null;
                }
                const { project, entity, ...filters } = q;
                const records = await dbm.find(q.entity, filters);
                const rows = records.map(r => ({ ...r, cells: fields.filter(f => f.name !== 'id').map(f => toCell(f, r)) }));
                // _total: matches before _limit/_offset (same meta property as the Data API sources)
                const paged = ['_limit', '_offset'].some(k => filters[k] !== undefined && filters[k] !== '');
                const total = paged ? await dbm.count(q.entity, filters) : rows.length;
                Object.defineProperty(rows, '_total', { value: total, writable: true, configurable: true });
                if (filters._limit === '1' && rows.length === 1) {
                    return Object.defineProperty(rows[0], '_total', { value: total, writable: true, configurable: true });
                }
                return rows;
            });
        } catch (e) {
            this.logger(`[Studio] Fetch error: ${href}: ${e.message}`);
            return null;
        }
    }

    register(app) {
        const handler = (action) => async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const q = req.query || {};
            const body = req.body || {};
            const fail = (e) => {
                this.logger(`[Studio] ${action} error: ${e.message}`);
                this.server.redirectBack(req, res, e.userSafe ? e.message : 'Internal Server Error');
            };
            try {
                this.checkEntity(q.entity);
                await this.withProjectDb(q.project, async (dbm, projectPath) => {
                    const schema = await this.schemaFor(dbm, projectPath, q.entity);
                    if (!schema) throw new UserError(`Unknown entity: ${q.entity}`);

                    if (action === 'scaffold') {
                        const files = scanner.scaffoldFiles(schema);
                        const targets = Object.keys(files).map(rel => path.join(projectPath, rel));
                        for (const t of targets) {
                            if (fs.existsSync(t)) throw new UserError(`File already exists: ${path.relative(projectPath, t).split(path.sep).join('/')}`);
                        }
                        // The pages load ../bracify.js: local (file://) mode needs the engine next to the project. Copied first, never overwritten.
                        try { fs.copyFileSync(path.join(__dirname, '../lib/engine.cjs'), path.join(projectPath, 'bracify.js'), fs.constants.COPYFILE_EXCL); }
                        catch (e) { if (e.code !== 'EEXIST') throw e; }
                        fs.mkdirSync(path.join(projectPath, q.entity), { recursive: true });
                        for (const [rel, content] of Object.entries(files)) {
                            fs.writeFileSync(path.join(projectPath, rel), content, { encoding: 'utf-8', flag: 'wx' });
                        }
                        return;
                    }

                    if (action === 'delete') {
                        if (!q.id) throw new UserError('Record id is required');
                        await dbm.remove(q.entity, { id: q.id });
                        return;
                    }

                    const data = this.server.unflatten(body);
                    delete data.id;
                    // Same typing as the Data API (Issue #52): the schema is the single "form" of the entity
                    const plan = scanner.buildTypePlan([{ fields: new Map(schema.fields.map(f => [f.name, f])) }]);
                    const errors = scanner.typeErrors(plan, data);
                    // The update is partial (#123): a schema field missing from the body keeps its stored value, so it is not required
                    const checkSchema = action === 'create' ? schema : { ...schema, fields: schema.fields.filter(f => scanner.getPath(data, f.name) !== undefined) };
                    if (!errors.length) errors.push(...scanner.validateRecord(checkSchema, data));
                    if (errors.length) throw new UserError(errors.join('; '));
                    const present = Array.from(plan.keys()).filter(n => scanner.getPath(data, n) !== undefined);
                    // Checkboxes missing from the body become false (the edit form lists every schema field); others are kept
                    scanner.coerceRecord(plan, data);

                    if (action === 'create') {
                        await dbm.save(q.entity, null, data);
                    } else {
                        if (!q.id) throw new UserError('Record id is required');
                        const existing = (await dbm.find(q.entity, { id: q.id }))[0];
                        if (!existing) throw new UserError(`Record not found: ${q.id}`);
                        const next = this.server.deepMerge(existing, data);
                        delete next.id;
                        // A submitted empty number / multi value clears the field
                        for (const n of present) if (scanner.getPath(data, n) === undefined) scanner.deletePath(next, n);
                        await dbm.save(q.entity, q.id, next);
                    }
                });
                this.server.redirectBack(req, res, null);
            } catch (e) {
                fail(e);
            }
        };
        // Project settings (#118): validated and written to <project>/_sys/settings.json
        app.post('/_sys/studio/settings', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            try {
                const projectPath = await this.resolveProjectPath((req.query || {}).project);
                const body = req.body || {};
                // Only registry keys are read from the body; everything else is ignored
                const input = {};
                for (const s of settings.REGISTRY) {
                    if (Object.prototype.hasOwnProperty.call(body, s.key)) input[s.key] = body[s.key];
                }
                // Admin password (#106): the plain text goes in once, settings.save stores only its hash. The hash is never read from the body.
                if (Object.prototype.hasOwnProperty.call(body, 'adminPassword')) {
                    input.adminPassword = body.adminPassword;
                    // Hash without blocking the event loop (removal wins, so no work in that case)
                    if (typeof body.adminPassword === 'string' && body.adminPassword !== '' && !Object.prototype.hasOwnProperty.call(body, 'removeAdminPassword')) {
                        settings.checkAdminPassword(body.adminPassword);
                        input.adminHash = await auth.hashPasswordAsync(body.adminPassword);
                    }
                }
                if (Object.prototype.hasOwnProperty.call(body, 'removeAdminPassword')) input.removeAdminPassword = body.removeAdminPassword;
                settings.save(projectPath, input);
                this.server.redirectBack(req, res, null);
            } catch (e) {
                this.logger(`[Studio] settings error: ${e.message}`);
                this.server.redirectBack(req, res, e.userSafe ? e.message : 'Internal Server Error');
            }
        });
        this.publish.register(app);
        app.post('/_sys/studio/records', handler('create'));
        app.post('/_sys/studio/records/update', handler('update'));
        app.post('/_sys/studio/records/delete', handler('delete'));
        app.post('/_sys/studio/scaffold', handler('scaffold'));
    }
}

module.exports = StudioData;

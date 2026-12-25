const fs = require('fs');
const path = require('path');
const db = require('./db/index.cjs');
const scanner = require('./schema-scanner.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');
const auth = require('./auth.cjs');
const StudioPublish = require('./studio-publish.cjs');
const StudioExport = require('./studio-export.cjs');
const folders = require('./studio-folders.cjs');
const StudioProjects = require('./studio-projects.cjs');
const { Feeds } = require('./feeds.cjs');
const uploads = require('./uploads.cjs');
const Bracify = require('../lib/engine.cjs');
const { readInclude } = require('./public-path.cjs');
const { fieldNamesOf } = require('./ssr-data.cjs');
const { secretNames, searchView } = require('./secret-names.cjs');
const { logUrl } = require('./log-text.cjs');
const { StudioBackups, failureText, dataFileText, isDamage } = require('./studio-backups.cjs');
const StudioTransfer = require('./studio-transfer.cjs');
const { looksLikePassword, short, listed } = require('./transfer-plan.cjs');

// Studio Data Manager server side (Issue #9).
// Enabled only on the system server (manageProjects). Operates on a *target project's* DB through
// a separate DB manager instance (db.openProject) so Studio's own DB is never touched.

const STUDIO_HREF = /^\/?_sys\/studio\/(studio|projects|project|entities|records|schema|settings|publish|protection|export|sync|feed|browse|import|backups|restore|datafile)\.json(?:\?(.*))?$/;
const PAGE = 50; // records on a page of the Data screen
const WORDS_MAX = 200; // characters of a search: longer ones would not fit into the address of the page
const EXTRA_MAX = 200; // fields shown on the Data screen that no form can have

// Plain-language names of the refusal reasons (#124); the internal keys never reach the screen
const PROTECTION_LABELS = [
    ['rate', 'Too many sends from one visitor'],
    ['honeypot', 'Caught by the hidden field'],
    ['tooFast', 'Sent too quickly after the page opened'],
    ['token', 'Page opened too long ago, or not opened at all'],
    ['cap', 'Record limit reached'],
    ['size', 'Form too large']
];

// The data file of an entity (#148): sync.json without a file, and why Studio does not write a file (plain words, for the screen)
const NO_DATA_FILE = { file: false, password: false, conflict: false, dataChanged: false, invalid: false, fileCount: 0, dataCount: 0, removed: 0, replaced: 0, unwritable: '', dataHash: '' };
const UNWRITABLE = {
    formsUnread: 'Edits here are saved to the data only, because a page of the project could not be read, so it is not known whether this entity has a password field. Close other programs that have the files of the project open, then open this screen again.',
    duplicateIds: 'Edits here are saved to the data only, because some records in the file have the same id. Give each record its own id in the file, and edits are saved to the file again.',
    notRecords: 'Edits here are saved to the data only, because the file has items that are not records (text or numbers, for example). Remove them from the file, and edits are saved to the file again.',
    singleObject: 'Edits here are saved to the data only, because the file holds one record and the data now has more than one. "Save to the file" writes them all as a list, and edits are saved to the file again. If there should be only one record (site settings, for example), then open the file and leave only the record you need, without [ ] and without its id. If you already did, press "Use the file".',
    password: 'Edits here are saved to the data only, because this entity has a password field: passwords are never written to the file. Change the data with "Edit" or with a form on a page of the project. Changing the file instead can remove the passwords from the data.'
};
// What the screen says after an edit that could not be written to the file (the record itself is saved)
const fileNotice = (entity, r) => {
    if (!r || r.written) return null;
    if (r.error) return `Saved to the data, but _sys/data/${entity}.json could not be written (another program may have it open). Press "Save to the file" to write it later.`;
    if (r.raced) return `Saved to the data only: _sys/data/${entity}.json was changed at the same moment. Choose below which to keep.`;
    return null;
};
// The stored value with the sent one written into it. A list keeps its rows: a sent one goes into the row of the same number (an empty
// row that is not stored is not added). fields: the names of the fields; the value of a field is replaced as a whole.
// fits: what the server's listGuard returned.
const mergeShown = (stored, sent, fields, fits, base = '') => {
    if (sent === undefined) return structuredClone(stored);
    if (fields.has(base) || sent === null || typeof sent !== 'object') return sent;
    const blank = (v) => v === undefined || v === null || v === '' || v === false || (typeof v === 'object' && Object.values(v).every(blank));
    // A text where the page has inputs for its parts: they were shown empty, so it stays unless one was filled in
    if (stored !== undefined && typeof stored !== 'object' && !blank(stored) && blank(sent)) return stored;
    const list = Array.isArray(sent);
    const out = stored !== null && typeof stored === 'object' ? structuredClone(stored) : list ? [] : {};
    for (const key of Object.keys(sent)) {
        const has = Object.prototype.hasOwnProperty.call(out, key);
        if (!has && (list || Array.isArray(sent[key])) && blank(sent[key])) continue;
        if (!fits(out, key)) continue;
        out[key] = mergeShown(has ? out[key] : undefined, sent[key], fields, fits, base ? `${base}.${key}` : key);
    }
    return out;
};
// Why an entity is never written to its data file: 'password' (it has a password field, by the same judgement as the pages),
// 'formsUnread' (a page could not be read, so that is not known), or '' (it may be written)
const keptOutOfFile = async (projectPath, entity) => {
    try {
        const schema = await scanner.scanProjectWriteSchema(projectPath, (p) => readInclude(projectPath, p, null, () => { }), { warn: () => { } });
        return fieldNamesOf(schema, entity).passwords.length ? 'password' : '';
    } catch (e) { return 'formsUnread'; }
};

const getPath = (obj, name) => name.split('.').reduce((o, k) => (o && typeof o === 'object') ? o[k] : undefined, obj);

// A browser sends every line break of a <textarea> as CRLF (#126): a text sent back that differs from the stored one only in
// the kind of its line breaks is replaced by the stored one, so that a save without an edit changes nothing.
const toLf = (str) => str.replace(/\r\n?/g, '\n');
const keepLineBreaks = (sent, stored) => {
    if (!sent || !stored || typeof sent !== 'object' || typeof stored !== 'object') return;
    for (const k of Object.keys(sent)) {
        if (typeof sent[k] !== 'string') keepLineBreaks(sent[k], stored[k]);
        else if (typeof stored[k] === 'string' && toLf(sent[k]) === toLf(stored[k])) sent[k] = stored[k];
    }
};

// Derived properties so Studio pages can render generic forms with plain data-t-if
const decorateField = (f) => ({
    ...f,
    isEnum: f.type === 'enum',
    isCheckbox: f.type === 'checkbox' || f.type === 'boolean',
    isFile: f.type === 'file',
    isTextarea: scanner.isMultiline(f),
    isPlain: !(f.type === 'file' || f.type === 'enum' || f.type === 'checkbox' || f.type === 'boolean' || scanner.isMultiline(f)),
    inputType: ({ string: 'text', unknown: 'text', object: 'text', text: 'text', enum: 'text', boolean: 'checkbox' })[f.type] || f.type
});

// Whether a field holds a list or a group of values, which the inputs of the screen cannot write: it is shown only, and never written.
// raw: the stored value (undefined on "Create Record", where the kind of the field decides).
const isFixed = (field, fields, raw) => {
    if (field.type === 'file') return false; // a file is never written here either, and has its own display
    if (raw !== null && typeof raw === 'object') return true;
    return !!field.group || fields.some(f => f.name.startsWith(field.name + '.')) ||
        (field.type === 'object' && (raw === undefined || raw === null || raw === ''));
};
const NO_INPUT = { isFixed: true, isEnum: false, isCheckbox: false, isTextarea: false, isPlain: false };

const displayValue = (v) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
};

// A stored file value (#107): { url: '/_sys/files/<id>', name, ... }
// (the link goes to the Studio route that serves the project's file)
const fileLink = (raw, project) => {
    const id = uploads.idOfValue(raw);
    return id && typeof raw.name === 'string' ? { url: `/_sys/studio/files/${id}?project=${encodeURIComponent(project || '')}`, name: raw.name } : null;
};

const toCell = (field, record, project, fields) => {
    const raw = getPath(record, field.name);
    const link = field.type === 'file' ? fileLink(raw, project) : null;
    // A file is shown as a link with its name (never the raw object); Data cannot send files
    let value = link ? link.name : displayValue(raw);
    // A text with line breaks gets a <textarea> whatever the form of the site has (#126)
    const hasLines = typeof raw === 'string' && /[\r\n]/.test(raw) && ['text', 'string', 'unknown'].includes(field.type);
    const d = { ...decorateField(hasLines ? { ...field, multiline: true } : field), ...(isFixed(field, fields, raw) ? NO_INPUT : {}) };
    // An HTML parser drops the first line break of a <textarea>: one more keeps the text's own
    if (d.isTextarea && /^[\r\n]/.test(value)) value = '\n' + value;
    return {
        ...d,
        value,
        isFileLink: !!link,
        isNotFileLink: !link,
        fileUrl: link ? link.url : '',
        isChecked: d.isCheckbox && (raw === true || value === 'on' || value === 'true'),
        isUnchecked: d.isCheckbox && !(raw === true || value === 'on' || value === 'true'),
        options: Array.isArray(field.options) ? field.options.map(o => ({ value: o, isSelected: o === value })) : []
    };
};

class StudioData {
    constructor(server) {
        this.server = server;
        this.logger = server.logger;
        this.projects = new StudioProjects(this); // the project list (#129)
        this.publish = new StudioPublish(this); // SSH publishing (#105); publishImpl may be set by tests
        this.exporter = new StudioExport(this); // static export (#147)
        this.backups = new StudioBackups(this); // backups of the data (#131)
        this.transfer = new StudioTransfer(this); // its export and import (#131)
    }

    // { id -> project path } via Studio's own 'projects' entity
    async resolveProjectPath(id) {
        const record = await this.projects.findRecord(id);
        if (!record.path) throw new UserError(`Project has no path: ${id}`);
        const p = path.resolve(record.path);
        if (!(await folders.statFolder(p))) throw new UserError('Project path not found');
        return p;
    }

    // External feeds of a project (#150), sharing the preview server's cache (<project>/_sys/feeds)
    feedsFor(projectPath) {
        if (!this.feedsByPath) this.feedsByPath = new Map();
        const key = path.resolve(projectPath);
        if (!this.feedsByPath.has(key)) {
            this.feedsByPath.set(key, new Feeds({
                projectDir: key,
                cacheDir: path.join(key, '_sys', 'feeds'),
                cacheMinutes: () => settings.effective(key).feedCacheMinutes,
                logger: this.logger,
                ...(this.server.feedOptions || {})
            }));
        }
        return this.feedsByPath.get(key);
    }

    // A feed is identified by its URL (the href without the `_` conditions); only a feed of the project's HTML is
    // described (null otherwise). urlParam is the URL encoded for a query (links and forms of the Studio pages).
    async describeFeed(id, url) {
        if (typeof url !== 'string' || !url) throw new UserError('Invalid feed URL');
        const feed = this.feedsFor(await this.resolveProjectPath(id)).describe(url);
        if (!feed) return null;
        return { ...feed, urlParam: encodeURIComponent(feed.url), count: feed.items.length, hasError: !!feed.error, fetched: !!feed.fetchedAt };
    }

    checkEntity(entity) {
        if (!scanner.isValidEntityName(entity)) throw new UserError('Invalid entity name');
    }

    async withProjectDb(projectId, fn) {
        const projectPath = await this.resolveProjectPath(projectId);
        const dbm = await db.openProject(projectPath).catch(e => {
            throw Object.assign(e, isDamage(e) ? { dataFile: 'damaged' } : e.code === 'SQLITE_CANTOPEN' ? { dataFile: 'closed' } : {});
        });
        try {
            return await fn(dbm, projectPath);
        } catch (e) {
            // A damaged backup gives the same codes, so the data file itself is asked
            if (isDamage(e) && await dbm.quickCheck().then(() => false, isDamage)) e.dataFile = 'damaged';
            throw e;
        } finally {
            await dbm.close();
        }
    }

    // Throws when the data file is damaged or cannot be opened. Any other failure says nothing about the file.
    async checkDataFile(projectId) {
        await this.withProjectDb(projectId, (dbm) => dbm.quickCheck()).catch(e => { if (e.dataFile) throw e; });
    }

    // datafile.json: the state of _sys/data.db, for the message at the top of the Data screens. Never throws.
    async describeDataFile(projectId) {
        const out = { cannotOpen: false, isDamaged: false, hasBackup: false, isEmptied: false };
        try {
            await this.withProjectDb(projectId, async (dbm, projectPath) => {
                await dbm.quickCheck();
                // A kind with a data file has its records back at once, so it does not tell whether the data was moved away
                const stored = (await dbm.list()).map(r => r.name).filter(scanner.isValidEntityName);
                const names = new Set([...scanner.scan(projectPath).map(e => e.entity), ...stored]);
                const loose = Array.from(names).filter(n => dbm.isBuiltIn(n) && !fs.existsSync(path.join(projectPath, '_sys', 'data', `${n}.json`)));
                if (loose.some(n => stored.includes(n)) || (names.size && !loose.length)) return;
                out.hasBackup = await this.backups.hasUsable(projectPath);
                out.isEmptied = out.hasBackup;
            });
        } catch (e) {
            out.cannotOpen = e.dataFile === 'closed';
            out.isDamaged = e.dataFile === 'damaged';
            if (out.isDamaged) out.hasBackup = await this.resolveProjectPath(projectId).then(p => this.backups.hasUsable(p)).catch(() => false);
        }
        return out;
    }

    // Scan HTML + existing DB data
    async loadSchemas(dbm, projectPath) {
        const first = scanner.scan(projectPath);
        const names = new Set(first.map(e => e.entity));
        try {
            for (const row of await dbm.list()) if (scanner.isValidEntityName(row.name)) names.add(row.name);
        } catch (e) { /* ignore */ }
        const records = {}, unreadable = new Set();
        for (const name of names) {
            try { records[name] = await dbm.find(name, {}); } catch (e) { records[name] = []; if (isDamage(e)) unreadable.add(name); }
        }
        return scanner.scan(projectPath, { records }).map(e => ({ ...e, isUnreadable: unreadable.has(e.entity) }));
    }

    // Reads the records of this entity only (rows: those that were read already)
    async schemaFor(dbm, projectPath, entity, rows) {
        if (!rows) { try { rows = await dbm.find(entity, {}); } catch (e) { if (isDamage(e)) throw e; rows = []; } }
        return scanner.scan(projectPath, rows.length ? { records: { [entity]: rows } } : {}).find(s => s.entity === entity) || null;
    }

    keptOutOfFile(projectPath, entity) {
        return keptOutOfFile(projectPath, entity);
    }

    // One page of an entity's records for the Data screen (#131). search: the raw query string of the href.
    async browse(dbm, projectPath, search, projectId) {
        // An address without a value leaves {?q} here; braces that were typed arrive encoded
        const q = Object.fromEntries(search.split('&').filter(part => !/=\{\?[^{}]*\}$/.test(part)).flatMap(part => Array.from(new URLSearchParams('&' + part))));
        const { entity } = q, typed = (q.q || '').trim();
        const isLong = typed.length > WORDS_MAX, words = isLong ? '' : typed;
        const all = await dbm.find(entity, {});
        const schema = await this.schemaFor(dbm, projectPath, entity, all);
        const fields = (schema ? schema.fields : []).filter(f => f.name !== 'id');
        const out = { q: typed.slice(0, WORDS_MAX).replace(/[\ud800-\udbff]$/, ''), notice: isLong ? `The words to search for can have up to ${WORDS_MAX} characters. All records are shown.` : '', hasSearch: words !== '', rows: [], columns: [] };

        let known = null; // the password and file fields; null when they are not known
        try { known = fieldNamesOf(await scanner.scanProjectWriteSchema(projectPath, (p) => readInclude(projectPath, p, null, () => { }), { warn: () => { } }), entity); } catch (e) { /* not known */ }
        const names = known && known.all;
        const passwords = fields.filter(f => f.type === 'password').map(f => f.name);
        const extra = this.extraFields(all, known && [...known.passwords, ...passwords]);
        const filters = {}, options = {};
        if (words) {
            const view = names && searchView([...names, ...passwords]);
            if (view) { filters._q = words; options.view = r => extra.hide(view(r)); }
            else out.notice = names ? 'The records cannot be searched, because a form of the project has a password field whose name is only a { }: any field may be a password. All records are shown.'
                : 'The records cannot be searched, because a page of the project could not be read, so it is not known which fields are passwords. Close other programs that have the files of the project open, then search again. All records are shown.';
        }
        const secret = secretNames([...(names || []).filter(n => !fields.some(f => f.name === n && f.type === 'file')), ...passwords]);
        const sortable = [...(names ? fields.filter(f => !secret.touches(f.name)).map(f => f.name) : []), ...extra.sortable, 'id', ...Bracify.RECORD_META];
        const sort = sortable.includes(q.sort) ? q.sort : '', order = q.order === 'desc' ? 'desc' : 'asc';
        if (sort) Object.assign(filters, { _sort: sort, _order: order });

        const total = await dbm.count(entity, filters, options);
        const pages = Math.max(1, Math.ceil(total / PAGE));
        const page = Math.min(pages, Math.max(1, /^\d{1,9}$/.test(q.page || '') ? Number(q.page) : 1));
        const records = total ? await dbm.find(entity, { ...filters, _limit: String(PAGE), _offset: String((page - 1) * PAGE) }, options) : [];
        const address = (change) => {
            const now = { q: words, sort, order: sort ? order : '', page: page > 1 ? String(page) : '', ...change };
            return `/data/entity.html?${new URLSearchParams([['project', projectId], ['entity', entity], ...Object.entries(now).filter(([, v]) => v)])}`;
        };
        const column = (name, label = name) => ({
            label, canSort: sortable.includes(name), fixed: !sortable.includes(name), mark: name !== sort ? '' : order === 'desc' ? ' \u25BC' : ' \u25B2',
            href: address({ sort: name, order: name === sort && order === 'asc' ? 'desc' : 'asc', page: '' })
        });
        const number = (n) => n.toLocaleString('en-US');
        return Object.assign(out, {
            sort, order: sort ? order : '',
            columns: [column('id'), ...fields.map(f => column(f.name)), ...extra.names.map(n => column(n, short(n))), column('_created_at', 'Created'), column('_updated_at', 'Updated')],
            // Only what the screen shows: all of it is in the source of the page
            rows: this.rowsFor(records, fields, projectId, projectPath).map(({ id, cells, createdText, updatedText }, i) => ({ id, cells, extras: extra.cells(records[i], projectId), createdText, updatedText })),
            extraNotice: extra.notice(dbm.isBuiltIn(entity)), notEditable: extra.names.length ? `Not editable here: ${listed(extra.names)}. Saving keeps their values.` : '',
            isEmpty: !records.length, total,
            range: records.length ? `${number((page - 1) * PAGE + 1)}\u2013${number((page - 1) * PAGE + records.length)} of ${number(total)}` : '',
            previous: page > 1 ? address({ page: page > 2 ? String(page - 1) : '' }) : '', next: page < pages ? address({ page: String(page + 1) }) : '',
            self: address({}), clear: address({ q: '', page: '' }),
            canImport: dbm.isBuiltIn(entity), isExternal: !dbm.isBuiltIn(entity)
        });
    }

    // The fields of the records whose names no input of a form can have (電話番号): shown, not edited. Values that may be passwords are
    // neither shown nor searched. passwords: the names of the password fields, null when they are not known.
    extraFields(records, passwords) {
        const isExtra = (name) => !scanner.FIELD_NAME_RE.test(name) && !name.startsWith('_');
        const secret = passwords && secretNames(passwords);
        const known = new Map(); // name: whether it looks like a password. The same names are in every record
        const isSecretName = (name) => { if (!known.has(name)) known.set(name, looksLikePassword(name)); return known.get(name); };
        const isHidden = (name) => !secret || secret.touches(name) || isSecretName(name);
        const found = new Set();
        for (const r of records) {
            for (const name of Object.keys(r)) if (isExtra(name)) found.add(name);
            if (found.size > EXTRA_MAX) break;
        }
        const names = Array.from(found).slice(0, EXTRA_MAX), shown = names.filter(n => !isHidden(n));
        // Calls each(object, key) for the values inside this one whose names look like a password, at any depth
        const inner = (value, each) => {
            if (value === null || typeof value !== 'object') return value;
            for (const key of Object.keys(value)) { if (!Array.isArray(value) && isSecretName(key)) each(value, key); else inner(value[key], each); }
            return value;
        };
        const remove = (object, key) => { delete object[key]; };
        const mark = (object, key) => { if (displayValue(object[key]) !== '') object[key] = 'Hidden'; };
        // The fields with such a value in any record: their order would tell something about it
        const partly = new Set();
        for (const r of records) for (const name of shown) if (!partly.has(name)) inner(r[name], (object, key) => { if (displayValue(object[key]) !== '') partly.add(name); });
        return {
            names,
            sortable: shown.filter(n => !partly.has(n) && /^[\p{L}\p{N}_\- ]+$/u.test(n)), // the names that work in a path of SQLite's JSON functions
            hide: (record) => {
                for (const name of Object.keys(record)) if (isExtra(name)) { if (isHidden(name)) delete record[name]; else inner(record[name], remove); }
                return record;
            },
            cells: (record, project) => names.map(name => {
                const raw = record[name];
                if (isHidden(name)) return { value: displayValue(raw) === '' ? '' : 'Hidden', isNotFileLink: true };
                const link = fileLink(raw, project);
                return link ? { value: link.name, fileUrl: link.url, isFileLink: true } : { value: displayValue(inner(structuredClone(raw), mark)), isNotFileLink: true };
            }),
            notice: (canImport) => [
                shown.length && `These fields can be seen but not edited here, because their names have characters other than A-Z, a-z, 0-9, "_", "-" and ".": ${listed(shown)}.${canImport ? ' To change them, use "Export CSV", correct the table, and import it with "Update records with the same id".' : ''}`,
                (shown.length < names.length || partly.size > 0) && 'Values of fields whose names look like a password are not shown.',
                found.size > EXTRA_MAX && `Only the first ${EXTRA_MAX} of these fields are shown.`
            ].filter(Boolean).join(' ')
        };
    }

    // Records with what the screen shows of them. Dates are those of the target project (#122), not of Studio.
    rowsFor(records, fields, projectId, projectPath) {
        const { timeZone } = settings.effective(projectPath);
        const dateText = (value) => Bracify.resolveValue("{value | date: 'yyyy/mm/dd HH:MM'}", { value, _sys: { __timeZone: timeZone } });
        return records.map(r => ({ ...r, cells: fields.filter(f => f.name !== 'id').map(f => toCell(f, r, projectId, fields)), createdText: dateText(r._created_at), updatedText: dateText(r._updated_at) }));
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

    // The notify form of an entity (its page's language and its labels) for the inbox page (#108): the first form with
    // data-t-notify, else the first form of the entity; English and no labels without any. Includes are read from the project.
    inboxContext(projectPath, entity) {
        const root = path.resolve(projectPath);
        const resolve = (includePath) => {
            const f = path.resolve(root, String(includePath));
            if (f !== root && !f.startsWith(root + path.sep)) return null;
            try { return fs.readFileSync(f, 'utf-8'); } catch (e) { return null; }
        };
        let fallback = null;
        for (const file of scanner.walkHtml(root)) {
            let html;
            try { html = fs.readFileSync(file, 'utf-8'); } catch (e) { continue; }
            if (!/<form[\s>]/i.test(html)) continue;
            const page = '/' + path.relative(root, file).split(path.sep).join('/');
            for (const f of scanner.scanWriteForms(html, resolve, null, null, { page })) {
                if (f.entity !== entity || f.kind === 'DELETE') continue;
                if (f.notify) return { lang: f.lang, labels: f.labels };
                if (!fallback) fallback = { lang: f.lang, labels: f.labels };
            }
        }
        return fallback || { lang: 'en', labels: {} };
    }

    // SSR data fetcher for virtual hrefs (returns undefined when href is not a studio href)
    async fetch(href) {
        const m = String(href).match(STUDIO_HREF);
        if (!m) return undefined;
        const kind = m[1];
        const q = Object.fromEntries(new URLSearchParams(m[2] || ''));
        try {
            if (kind === 'studio') return { desktop: this.projects.desktop };
            if (kind === 'projects') return await this.projects.forScreen();
            if (kind === 'project') return await this.projects.forScreen(q.project || '');
            if (kind === 'settings') return settings.describe(await this.resolveProjectPath(q.project));
            if (kind === 'publish') return await this.publish.describe(q.project);
            if (kind === 'export') return await this.exporter.describe(q.project);
            if (kind === 'feed') return await this.describeFeed(q.project, q.url);
            if (kind === 'protection') return await this.describeProtection(q.project);
            if (kind === 'datafile') return await this.describeDataFile(q.project);
            if (kind === 'backups') return await this.backups.list(q.project);
            if (kind === 'restore') return await this.backups.describe(q.project, q.backup);
            if (kind === 'import') return await this.transfer.forScreen(q.project, q.entity, q.import);
            return await this.withProjectDb(q.project, async (dbm, projectPath) => {
                if (kind === 'entities') {
                    const list = (await this.loadSchemas(dbm, projectPath)).map(e => ({
                        ...e,
                        isFeed: false,
                        fieldCount: e.fields.length,
                        fileCount: e.files.length
                    }));
                    // External feeds (#150): read-only rows, one per feed URL (a name shared with an entity or another
                    // feed is still its own row)
                    const feeds = this.feedsFor(projectPath);
                    for (const { name, url } of feeds.list()) {
                        const f = feeds.describe(url);
                        list.push({ entity: name, isFeed: true, isUnreadable: false, url, urlParam: encodeURIComponent(url), count: f ? f.items.length : 0, fieldCount: 8, fileCount: 0, fields: [], files: [] });
                    }
                    return list;
                }
                this.checkEntity(q.entity);
                if (kind === 'browse') return await this.browse(dbm, projectPath, m[2] || '', q.project);
                // The data file of the entity (#148): see adapter seedState(); unwritable is the reason in plain words
                if (kind === 'sync') {
                    const st = await dbm.seedState(q.entity);
                    if (!st) return { ...NO_DATA_FILE };
                    let reason = st.unwritable;
                    // Passwords are never written to the file, "Save to the file" included: the screen does not offer it
                    const kept = st.file ? await keptOutOfFile(projectPath, q.entity) : '';
                    const password = !!kept;
                    // Before singleObject too: its text suggests "Save to the file" (#149)
                    if (password && (!reason || reason === 'singleObject')) reason = kept;
                    return { ...st, password, unwritable: reason ? UNWRITABLE[reason] : '' };
                }
                const schema = await this.schemaFor(dbm, projectPath, q.entity);
                const fields = schema ? schema.fields : [];
                if (kind === 'schema') {
                    return schema ? { ...schema, fields: fields.map(f => ({ ...decorateField(f), ...(isFixed(f, fields) ? NO_INPUT : {}) })), fieldCount: fields.length } : null;
                }
                const { timeZone } = settings.effective(projectPath);
                const filters = Bracify.sourceFilters(m[2] || '', timeZone);
                delete filters.project;
                delete filters.entity;
                const records = await dbm.find(q.entity, filters);
                const rows = this.rowsFor(records, fields, q.project, projectPath);
                // _total: matches before _limit/_offset (same meta property as the Data API sources)
                const paged = ['_limit', '_offset'].some(k => filters[k] !== undefined && filters[k] !== '');
                const total = typeof records._total === 'number' ? records._total : paged ? await dbm.count(q.entity, filters) : rows.length;
                Object.defineProperty(rows, '_total', { value: total, writable: true, configurable: true });
                if (filters._limit === '1' && rows.length === 1) {
                    return Object.defineProperty(rows[0], '_total', { value: total, writable: true, configurable: true });
                }
                return rows;
            });
        } catch (e) {
            // Neither what was searched for nor a piece of the data goes into the log (#131)
            this.logger(['browse', 'import', 'backups', 'restore'].includes(kind) ? `[Studio] Fetch error: ${logUrl(href)}` : `[Studio] Fetch error: ${href}: ${e instanceof SyntaxError ? 'a value that is not JSON' : e.message}`);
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
                this.server.redirectBack(req, res, e.userSafe ? e.message : e.dataFile ? dataFileText(e) : 'Internal Server Error');
            };
            try {
                this.checkEntity(q.entity);
                const result = await this.withProjectDb(q.project, async (dbm, projectPath) => {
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

                    // Nothing is written into a damaged data file: a page that is used twice would take records with it that can still be read (#131)
                    if (dbm.isBuiltIn(q.entity)) await dbm.quickCheck();

                    // The data file (#148): Studio's edits are written to _sys/data/<entity>.json too, in the same transaction, when
                    // the file and the data are in step and the file can be written as it is; never for an entity with a password field
                    const fileOptions = { toFile: !(await keptOutOfFile(projectPath, q.entity)) };

                    if (action === 'delete') {
                        if (!q.id) throw new UserError('Record id is required');
                        // The record's files go with it (declared file fields only, after the removal, and only what no record refers to)
                        const names = schema.fields.filter(f => f.type === 'file').map(f => f.name);
                        const doomed = [];
                        for (const r of await dbm.find(q.entity, { id: q.id })) doomed.push(...uploads.candidatesOf(r, names));
                        const result = await dbm.studioRemove(q.entity, { id: q.id }, fileOptions);
                        await uploads.releaseUnreferenced(path.join(projectPath, '_sys', 'uploads'), q.entity, doomed, () => dbm.find(q.entity, {}), names);
                        return result;
                    }

                    if (action !== 'create' && !q.id) throw new UserError('Record id is required');
                    const existing = action === 'create' ? null : (await dbm.find(q.entity, { id: q.id }))[0];
                    if (action !== 'create' && !existing) throw new UserError(`Record not found: ${q.id}`);
                    // The fields the screen only shows (lists, groups of values): nothing sent for them is used, and they are not checked
                    const fixed = new Set(schema.fields.filter(f => isFixed(f, schema.fields, existing ? getPath(existing, f.name) : undefined)).map(f => f.name));
                    const editable = schema.fields.filter(f => !fixed.has(f.name));
                    const data = this.server.unflatten(Object.fromEntries(Object.entries(body).filter(([k]) => !fixed.has(k))));
                    delete data.id;
                    // Files cannot be sent from Data (#107): a file field's value is ignored, so an update keeps the stored file
                    const fileNames = schema.fields.filter(f => f.type === 'file').map(f => f.name);
                    for (const n of fileNames) scanner.deletePath(data, n);
                    // Same typing as the Data API (Issue #52): the schema is the single "form" of the entity
                    const plan = scanner.buildTypePlan([{ fields: new Map(editable.map(f => [f.name, f])) }]);
                    const errors = scanner.typeErrors(plan, data);
                    // The update is partial (#123): a schema field missing from the body keeps its stored value, so it is not required
                    // (a file field is never checked: it cannot be sent from here)
                    const checkSchema = action === 'create' ? { ...schema, fields: editable.filter(f => f.type !== 'file') } : { ...schema, fields: editable.filter(f => scanner.getPath(data, f.name) !== undefined) };
                    if (!errors.length) errors.push(...scanner.validateRecord(checkSchema, data));
                    if (errors.length) throw new UserError(errors.join('; '));
                    const present = Array.from(plan.keys()).filter(n => scanner.getPath(data, n) !== undefined);
                    // Checkboxes missing from the body become false (the edit form lists every schema field); others are kept
                    scanner.coerceRecord(plan, data);

                    // The created / updated times (#122), as for the Data API
                    const now = this.server.now().toISOString();
                    if (action === 'create') {
                        return dbm.studioSave(q.entity, null, Bracify.stampCreate(data, now), fileOptions);
                    } else {
                        keepLineBreaks(data, existing);
                        // Only the fields on the screen are written: the other rows of a list, and the fields it does not show, stay
                        const next = mergeShown(existing, data, new Set(plan.keys()), this.server.listGuard());
                        delete next.id;
                        // A submitted empty number / multi value clears the field
                        for (const n of present) if (scanner.getPath(data, n) === undefined) scanner.deletePath(next, n);
                        // Nothing changed: neither the data nor the file is written
                        if (Bracify.sameContent(existing, next)) return null;
                        return dbm.studioSave(q.entity, q.id, Bracify.stampUpdate(existing, next, now), fileOptions);
                    }
                });
                if (result && result.error) this.logger(`[Studio] could not write _sys/data/${q.entity}.json: ${result.error.message}`);
                this.server.redirectBack(req, res, fileNotice(q.entity, result));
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
                    if (s.screen === false) continue; // not a screen setting (the webhook URL): never taken from the form
                    if (Object.prototype.hasOwnProperty.call(body, s.key)) input[s.key] = body[s.key];
                }
                // Mail password (#108): goes to _sys/secrets.json, never to settings.json
                if (Object.prototype.hasOwnProperty.call(body, 'smtpPassword')) input.smtpPassword = body.smtpPassword;
                if (Object.prototype.hasOwnProperty.call(body, 'removeSmtpPassword')) input.removeSmtpPassword = body.removeSmtpPassword;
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
        // Test mail (#108): sends with the saved settings, then goes back to the settings screen with a notice or the reason
        app.post('/_sys/studio/settings/test-mail', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            const back = (tail) => res.redirect(303, `/settings.html?project=${encodeURIComponent(String(id || ''))}${tail}`);
            const fail = (reason) => back('&mail=failed&error=' + encodeURIComponent(`Could not send the test mail: ${reason}`));
            try {
                const projectPath = await this.resolveProjectPath(id);
                const result = await this.server.notifier.sendTestMail(settings.mailConfig(projectPath));
                if (result.ok) return back('&mail=sent');
                this.logger('[Studio] test mail was not sent');
                fail(result.error);
            } catch (e) {
                this.logger('[Studio] test mail error');
                fail(e.userSafe ? e.message : 'Internal Server Error');
            }
        });
        this.projects.register(app);
        this.publish.register(app);
        this.exporter.register(app);
        this.backups.register(app);
        this.transfer.register(app);
        app.post('/_sys/studio/records', handler('create'));
        app.post('/_sys/studio/records/update', handler('update'));
        app.post('/_sys/studio/records/delete', handler('delete'));
        app.post('/_sys/studio/scaffold', handler('scaffold'));
        // Fetch a feed again now, without waiting for the cache (#150)
        app.post('/_sys/studio/feeds/refresh', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const q = req.query || {};
            try {
                if (typeof q.url !== 'string' || !q.url) throw new UserError('Invalid feed URL');
                const feeds = this.feedsFor(await this.resolveProjectPath(q.project));
                const feed = feeds.describe(q.url);
                if (!feed) throw new UserError(`Not a feed of the project: ${q.url.slice(0, 200)}`);
                const entry = await feeds.refresh(feed.url);
                this.server.redirectBack(req, res, entry.error ? `Could not fetch the feed: ${entry.error}` : null);
            } catch (e) {
                this.logger(`[Studio] feed error: ${e.message}`);
                this.server.redirectBack(req, res, e.userSafe ? e.message : 'Internal Server Error');
            }
        });
        // Resolving a disagreement between the data file and the data (#148): use=file replaces the data with the file
        // (only when the data is still as shown: expect = sync.dataHash; a backup is made first, #131), use=data rewrites the file with the data
        app.post('/_sys/studio/records/sync', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const q = req.query || {};
            const body = req.body || {};
            const use = body.use;
            try {
                this.checkEntity(q.entity);
                if (use !== 'file' && use !== 'data') throw new UserError('Choose "Use the file" or "Save to the file".');
                const notice = await this.backups.guarded(q.project, { kind: 'file', entities: [q.entity] }, async ({ dbm, projectPath, backup }) => {
                    const state = await dbm.seedState(q.entity);
                    if (!state || !state.file) throw new UserError(`There is no data file for ${q.entity}.`);
                    // An entity with a password field is never written to its file, whoever asks (the file may go to Git or be published)
                    const kept = use === 'data' ? await keptOutOfFile(projectPath, q.entity) : '';
                    if (kept === 'formsUnread') throw new UserError(`Nothing was written to _sys/data/${q.entity}.json, because a page of the project could not be read, so it is not known whether ${q.entity} has a password field. Close other programs that have the files of the project open, and try again.`);
                    if (kept) {
                        throw new UserError(`${q.entity} has a password field, so it is never written to _sys/data/${q.entity}.json. Change the data with "Edit" or with a form on a page of the project.`);
                    }
                    if (use === 'file') {
                        if (state.invalid) throw new UserError(`_sys/data/${q.entity}.json is not valid JSON. Fix the file first.`);
                        // The data changed since the screen was shown (a form, for example): nothing is changed, the screen shows it anew
                        if (state.dataHash !== body.expect) return false;
                        await backup();
                        return (await dbm.importSeedFile(q.entity, body.expect)) && null;
                    }
                    const r = await dbm.writeSeedFile(q.entity);
                    if (r && r.error) {
                        this.logger(`[Studio] could not write _sys/data/${q.entity}.json: ${r.error.message}`);
                        throw new UserError(`_sys/data/${q.entity}.json could not be written (another program may have it open). Close it and try again.`);
                    }
                    return null;
                });
                this.server.redirectBack(req, res, notice === false ? 'The data changed after this screen was shown, so nothing was changed. Check the numbers again and choose.' : null);
            } catch (e) {
                this.logger(`[Studio] sync error: ${e.refused ? 'the backup could not be made' : e.message}`);
                this.server.redirectBack(req, res, failureText(e, 'Internal Server Error'));
            }
        });
        // Inbox page (#108): <entity>/inbox.html, never overwritten. Reads the project's HTML only (no database is opened, so
        // no _sys folder appears) and needs no bracify.js copy: it is a server (SSR) page.
        app.post('/_sys/studio/scaffold/inbox', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const q = req.query || {};
            try {
                this.checkEntity(q.entity);
                const projectPath = await this.resolveProjectPath(q.project);
                const schema = scanner.scan(projectPath).find(e => e.entity === q.entity);
                if (!schema) throw new UserError(`Unknown entity: ${q.entity}`);
                const target = path.join(projectPath, q.entity, 'inbox.html');
                if (fs.existsSync(target)) throw new UserError(`File already exists: ${q.entity}/inbox.html`);
                const html = scanner.inboxFile(schema, this.inboxContext(projectPath, q.entity));
                fs.mkdirSync(path.join(projectPath, q.entity), { recursive: true });
                fs.writeFileSync(target, html, { encoding: 'utf-8', flag: 'wx' });
                this.server.redirectBack(req, res, null);
            } catch (e) {
                this.logger(`[Studio] inbox error: ${e.message}`);
                this.server.redirectBack(req, res, e.userSafe ? e.message : 'Internal Server Error');
            }
        });
    }
}

module.exports = StudioData;

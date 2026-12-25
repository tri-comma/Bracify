// Studio's export and import of an entity's data (Issue #131, docs/ja/data-transfer.md): the routes, the file that waits for "Import",
// and the data of the screen. What an import does is worked out in transfer-plan.cjs, and nothing changes before "Import".
// What is searched for, the marks of waiting files and the content of the files go into no log: only the operation and that it failed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const UserError = require('./user-error.cjs');
const scanner = require('./schema-scanner.cjs');
const settings = require('./settings.cjs');
const uploads = require('./uploads.cjs');
const Bracify = require('../lib/engine.cjs');
const { readInclude } = require('./public-path.cjs');
const format = require('./transfer-format.cjs');
const { describeEntity, allMayBePasswords, cellText, valueAt } = require('./transfer-fields.cjs');
const { MODES, DATE_ORDERS, planImport, recordsOf, short } = require('./transfer-plan.cjs');
const { failureText, dataFileText, isBusy, BUSY } = require('./studio-backups.cjs');

const fsp = fs.promises;
const TMP_PREFIX = 'bracify-import-';
const WAITING = { files: 3, ms: 30 * 60000 };
const CHANGED = 'The data, the forms of the project or the choices on this screen changed after the result was shown, so nothing was imported. Check the result again, then press "Import".';
const EXPIRED = 'This check of a file has ended. Choose the file again.';
const FORMS_UNREAD = 'a page of the project could not be read, so it is not known which fields are passwords. Close other programs that have the files of the project open, and try again.';
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const valid = (list, value) => typeof value === 'string' && list.some(([v]) => v === value);
const choicesOf = (list, value) => list.map(([v, label]) => ({ value: v, label, isSelected: v === value, isOther: v !== value }));

class StudioTransfer {
    constructor(studio) {
        this.studio = studio;
        this.waiting = new Map(); // mark -> the file, in memory only (oldest use first)
        this.waitMs = WAITING.ms;
    }

    // --- What is known about the entity ---
    async describe(projectPath, entity, records) {
        let schema;
        try { schema = await scanner.scanProjectWriteSchema(projectPath, (p) => readInclude(projectPath, p, null, () => { }), { warn: () => { } }); } catch (e) { schema = null; }
        if (!schema) return null;
        const scanned = scanner.scan(projectPath).find(e => e.entity === entity);
        const info = describeEntity({ schema, entity, scanned: scanned ? scanned.fields : [], records });
        return allMayBePasswords(info) ? { ...info, unknown: true } : info;
    }

    // All records of a built-in entity: Map(id -> { record, json }) in the order of the data, with its fingerprint
    async readStored(dbm, entity) {
        const { rows, hash } = await dbm.rawRecords(entity);
        const stored = new Map();
        for (const { id, value } of rows) {
            let record;
            try { record = { ...JSON.parse(value) }; } catch (e) { throw new UserError(`The record "${short(String(id))}" of the data is damaged in _sys/data.db and cannot be read. Nothing was changed.`); }
            stored.set(String(id), { record, json: value });
        }
        return { stored, hash };
    }

    // --- Export ---
    // Everything is read and decided before the first byte is sent: half a file is never handed over as a whole one
    async exportFile(projectId, entity, kind) {
        return this.studio.withProjectDb(projectId, async (dbm, projectPath) => {
            const records = dbm.isBuiltIn(entity) ? Array.from((await this.readStored(dbm, entity)).stored, ([id, { record }]) => ({ ...record, id })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
                : await dbm.find(entity, {});
            if (dbm.routeFailed(entity)) throw new UserError('The external database of this data could not be opened, so nothing was exported.');
            const info = await this.describe(projectPath, entity, records);
            if (!info) throw new UserError(`Nothing was exported, because ${FORMS_UNREAD}`);
            if (info.unknown) throw new UserError('Nothing was exported, because a form of the project has a password field whose name is only a { }: any field may be a password.');
            const { timeZone } = settings.effective(projectPath);
            const day = Bracify.resolveValue("{value | date: 'yyyymmdd'}", { value: this.studio.server.now().toISOString(), _sys: { __timeZone: timeZone } });
            const name = `${entity}-${day}.${kind}`;
            if (kind === 'json') {
                const single = await dbm.singleId(entity) !== null;
                return { name, type: 'application/json', parts: function* () {
                    const text = (r) => { const { id, ...rest } = info.withoutPasswords(r); return JSON.stringify(single ? rest : { id, ...rest }, null, 2); };
                    if (single) { yield text(records[0]) + '\n'; return; }
                    let first = true;
                    for (const r of records) { yield (first ? '[\n  ' : ',\n  ') + text(r).replace(/\n/g, '\n  '); first = false; }
                    yield first ? '[]\n' : '\n]\n';
                } };
            }
            const columns = [{ name: 'id', path: ['id'] }, ...info.columns, ...Bracify.RECORD_META.map(n => ({ name: n, path: [n] }))];
            return { name, type: 'text/csv; charset=utf-8', parts: function* () {
                yield '\ufeff' + format.csvLine(columns.map(c => format.guard(c.name)));
                for (const r of records) yield format.csvLine(columns.map(c => cellText(info.shownValue(c.path, valueAt(r, c.path)), c)));
            } };
        });
    }

    async send(res, { name, type, parts }) {
        res.set({ 'Content-Type': type, 'Content-Disposition': uploads.contentDisposition(name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        let block = '';
        const write = async () => {
            const more = res.write(block);
            block = '';
            if (!more && !res.destroyed) await new Promise(resolve => {
                const go = () => { res.off('drain', go); res.off('close', go); resolve(); };
                res.on('drain', go);
                res.on('close', go);
            });
            else await new Promise(resolve => setImmediate(resolve));
        };
        for (const part of parts()) {
            block += part;
            if (block.length > 65536) await write();
            if (res.destroyed) return;
        }
        res.end(block);
    }

    // --- The file that waits ---
    // Reads the file of a request into memory. It passes through a folder of its own in the system's temporary folder, removed at once.
    async readUpload(req) {
        const dir = await fsp.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
        let sent;
        try {
            sent = await uploads.parseMultipart(req, { dir, maxFiles: 1, maxFileBytes: format.LIMITS.bytes, maxFieldBytes: 10000 });
            const file = sent.files.find(f => f.field === 'file');
            if (!file) throw new UserError('Choose a file that is not empty.');
            if (file.tooBig) throw new UserError('The file is larger than 10 MB. Split it into smaller files.');
            return { bytes: await fsp.readFile(file.tmp), fileName: uploads.cleanName(file.filename).replace(/%22/g, '"'), /* a browser writes " that way */ fields: Object.fromEntries(sent.fields) };
        } catch (e) {
            if (e.code === 'TOO_LARGE') throw new UserError('The file is larger than 10 MB. Split it into smaller files.');
            throw e;
        } finally {
            if (sent) await sent.release();
            await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => { });
        }
    }

    // Folders of readUpload that a crash left
    async sweep() {
        for (const n of await fsp.readdir(os.tmpdir()).catch(() => [])) {
            if (!n.startsWith(TMP_PREFIX)) continue;
            const dir = path.join(os.tmpdir(), n);
            const st = await fsp.lstat(dir).catch(() => null);
            if (st && st.isDirectory() && Date.now() - st.mtimeMs > 3600000) await fsp.rm(dir, { recursive: true, force: true }).catch(() => { });
        }
    }

    put(item) {
        const others = () => Array.from(this.waiting).filter(([, i]) => i.state !== 'running');
        for (const [mark, i] of others()) if (this.isOver(i) || (i.projectId === item.projectId && i.entity === item.entity)) this.drop(mark);
        while (this.waiting.size >= WAITING.files && others().length) this.drop(others()[0][0]);
        const mark = crypto.randomBytes(16).toString('base64url');
        this.touch(mark, { ...item, state: 'waiting', notice: '' });
        return mark;
    }

    // Each use starts the time again. The content does not stay in memory after it, even when nothing is asked for any more.
    touch(mark, item) {
        this.drop(mark);
        item.at = this.studio.server.now().getTime();
        item.timer = setTimeout(() => { if (item.state !== 'running') this.drop(mark); }, this.waitMs);
        item.timer.unref();
        this.waiting.set(mark, item);
    }

    drop(mark) {
        const item = this.waiting.get(mark);
        if (item) clearTimeout(item.timer);
        this.waiting.delete(mark);
    }

    isOver(item) {
        return item.state !== 'running' && this.studio.server.now().getTime() - item.at > this.waitMs;
    }

    // The file of a mark, only for the project and the entity it was chosen for; null when there is none
    take(mark, projectId, entity) {
        const item = typeof mark === 'string' ? this.waiting.get(mark) : undefined;
        if (!item || item.projectId !== projectId || item.entity !== entity) return null;
        if (this.isOver(item)) { this.drop(mark); return null; }
        this.touch(mark, item);
        return item;
    }

    // { type: 'csv' or 'json', encoding, ... }: the waiting file as it is read with the encoding chosen for it
    parse({ bytes, encoding: wanted, fileName }) {
        const { text, encoding } = format.decodeText(bytes, wanted);
        const isJson = /\.json$/i.test(fileName) || (!/\.(?:csv|tsv|txt)$/i.test(fileName) && /^\s*[[{]/.test(text));
        return isJson ? { type: 'json', encoding, ...format.parseJson(text) } : { type: 'csv', encoding, ...format.parseCsv(text) };
    }

    // Read in another encoding, the columns have other names, so they are matched again. What was not to be imported stays out, unless
    // the columns themselves are others.
    changeEncoding(item, encoding) {
        item.encoding = encoding;
        item.hadChoices = item.hadChoices || item.mapping.some(Boolean);
        let header = null;
        try { header = this.parse(item).header; } catch (e) { /* the screen says what is wrong */ }
        const isOther = !!header && item.columnCount !== undefined && header.length !== item.columnCount;
        item.mapping = isOther ? [] : item.mapping.map(v => (v === 'skip' ? v : undefined));
        if (!header || !item.hadChoices) return;
        item.hadChoices = false;
        if (!item.notice) item.notice = isOther ? 'The text encoding changed, and so did the columns. Choose again which of them to import.'
            : 'The text encoding changed, so the columns were matched again. Columns set to "Do not import" stay that way. Check "Goes to the field" below.';
    }

    // --- The plan ---
    // What the import of a waiting file would do with the data as it is now, and the fingerprint of all it was made from
    // item: a copy (copyOf). Another request may change the choices while this waits or works.
    async plan(item, dbm, projectPath) {
        if (projectPath !== item.projectPath) throw new UserError(EXPIRED);
        if (!dbm.isBuiltIn(item.entity)) throw new UserError('This data is in an external database, so nothing can be imported.');
        const { entity } = item;
        const { stored, hash } = await this.readStored(dbm, entity);
        const info = await this.describe(projectPath, entity, Array.from(stored.values(), s => s.record));
        if (!info) throw new UserError(`Nothing can be imported, because ${FORMS_UNREAD}`);
        if (info.unknown) throw new UserError('Nothing can be imported, because a form of the project has a password field whose name is only a { }: any field may be a password.');
        const single = await dbm.singleId(entity) !== null;
        const file = this.parse(item);
        const plan = await planImport(file, info, stored, single, item);
        plan.isCsv = file.type === 'csv';
        plan.columnCount = plan.isCsv ? file.header.length : undefined;
        plan.readAs = file.encoding;
        plan.single = single;
        plan.dataHash = hash;
        plan.stored = stored.size;
        plan.expect = sha256(JSON.stringify([item.sha256, item.encoding, item.mode, item.dates, item.mapping, info.key, single, hash]));
        return plan;
    }

    copyOf(item) {
        return { ...item, mapping: [...(item.mapping || [])] };
    }

    // import.json: everything the screen shows. The values of columns that are not imported are not in it: the whole of it is in the
    // source of the page.
    async forScreen(projectId, entity, mark) {
        const kept = this.take(mark, projectId, entity);
        if (!kept) return { isEnded: true };
        const item = this.copyOf(kept);
        const base = { fileName: item.fileName, notice: item.notice, isWaiting: item.state === 'waiting', isRunning: item.state === 'running', isDone: item.state === 'done', result: item.result };
        if (!base.isWaiting) return base;
        const encodings = choicesOf(format.ENCODINGS, item.encoding);
        let plan;
        try {
            plan = await this.studio.withProjectDb(projectId, (dbm, projectPath) => this.plan(item, dbm, projectPath));
        } catch (e) {
            if (!e.userSafe) this.studio.logger('[Studio] import: the file could not be checked');
            return { ...base, encodings, problem: e.userSafe ? e.message : e.dataFile ? dataFileText(e) : isBusy(e) ? BUSY : 'The file could not be checked. Try again.' };
        }
        const targets = plan.targets.map((name, i) => ({ name, value: String(i) }));
        if (kept.state !== 'done') Object.assign(kept, { targets: plan.targets, columnCount: plan.columnCount });
        const used = new Set(plan.columns.map(c => c.name));
        const freeOptions = targets.filter(t => !used.has(t.name)).map(t => ({ value: t.value, label: short(t.name) }));
        const columns = plan.columns.map(c => {
            const own = targets.find(t => t.name === c.name);
            const skip = { value: 'skip', label: 'Do not import' }, fresh = { value: 'new', label: 'New field' };
            const chosen = own ? { value: own.value, label: short(own.name) } : c.isNew ? fresh : skip;
            const others = c.locked ? [] : [...[skip, ...(c.invalid ? [] : [fresh])].filter(o => o !== chosen), ...freeOptions];
            return { header: short(c.header), field: `col${c.index}`, isLocked: c.locked, isInvalid: c.invalid, canChoose: !c.locked, chosen, others };
        });
        const { counts } = plan;
        const number = (n) => n.toLocaleString('en-US');
        return {
            ...base, encodings, readAs: plan.readAs.toUpperCase(), isCsv: plan.isCsv, isSingle: plan.single, columns,
            modes: choicesOf(MODES, plan.mode), dates: plan.usesDates ? choicesOf(DATE_ORDERS, item.dates) : [], usesDates: plan.usesDates,
            targetsKey: sha256(JSON.stringify(plan.targets)),
            errors: plan.errors, hasErrors: plan.errorCount > 0, errorText: `${format.counted(plan.errorCount, 'problem')} in the file. Nothing can be imported until ${plan.errorCount === 1 ? 'it is' : 'they are'} gone`, hasMoreErrors: plan.errorCount > plan.errors.length,
            warnings: plan.warnings, hasWarnings: plan.warnings.length > 0,
            hasCounts: !plan.errorCount, counts: Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, number(n)])), hasSkipped: counts.skipped > 0, hasRemoved: !plan.errorCount && counts.removed > 0,
            changes: plan.changes, hasChanges: !plan.errorCount && plan.changes.length > 0, added: plan.added, hasAdded: !plan.errorCount && plan.added.length > 0,
            removedIds: plan.removedIds.join(', ') + (counts.removed > plan.removedIds.length ? ' ...' : ''),
            allSkipped: plan.allSkipped, nothing: !plan.errorCount && !plan.canImport && !plan.allSkipped,
            canImport: plan.canImport, expect: plan.expect
        };
    }

    // --- "Import" ---
    async run(item, expect) {
        const { projectId, entity } = item;
        const result = await this.studio.backups.guarded(projectId, { kind: 'import', entities: [entity] }, async ({ dbm, projectPath, backup, now }) => {
            const plan = await this.plan(item, dbm, projectPath);
            if (!expect || plan.expect !== expect || !plan.canImport) throw new UserError(CHANGED);
            const toFile = !(await this.studio.keptOutOfFile(projectPath, entity));
            await backup();
            const r = await dbm.importRecords(entity, { puts: recordsOf(plan, now), replace: plan.replace }, { expect: plan.dataHash, toFile });
            return r.stale ? false : { ...r, counts: plan.counts, passwordNotice: plan.passwordNotice };
        });
        if (!result) throw new UserError(CHANGED);
        const { added, updated, unchanged, skipped, removed } = result.counts;
        return {
            text: [[added, 'added'], [updated, 'updated'], [unchanged, 'not changed'], [skipped, 'skipped'], [removed, 'removed']].filter(([n], i) => n || i < 2).map(([n, what]) => `${n.toLocaleString('en-US')} ${what}`).join(', '),
            passwordNotice: result.passwordNotice,
            fileNotice: result.error || result.raced ? `The import is in the data, but _sys/data/${entity}.json could not be written${result.raced ? ', because it was changed at the same moment' : ' (another program may have it open)'}. Choose on the screen of the data which to keep.` : ''
        };
    }

    register(app) {
        this.sweep().catch(() => { });
        const { server } = this.studio;
        // Every answer is a page of Studio; what is wrong with a file is kept with the file, not put into a URL
        const route = (name, fn) => app.post(`/_sys/studio/transfer/${name}`, async (req, res) => {
            if (!server.checkOrigin(req, res)) return;
            const q = req.query || {};
            const project = String(q.project || ''), entity = String(q.entity || ''), mark = String(q.import || '');
            const address = `?project=${encodeURIComponent(project)}&entity=${encodeURIComponent(entity)}`;
            const go = (page, tail = '') => { if (!res.headersSent) res.redirect(303, `/data/${page}.html${address}${tail}`); };
            const toImport = (m = mark) => go('import', `&import=${encodeURIComponent(m)}`);
            try {
                this.studio.checkEntity(entity);
                await fn({ req, res, project, entity, mark, go, toImport, body: req.body || {}, item: mark ? this.take(mark, project, entity) : null });
            } catch (e) {
                this.studio.logger(`[Studio] ${name}: ${e.userSafe ? 'refused' : 'failed'}`);
                if (res.headersSent) return res.destroy();
                go('entity', `&error=${encodeURIComponent(failureText(e, 'This did not work. Nothing was changed.', name === 'export' ? 'exported' : 'changed'))}`);
            }
        });
        route('export', async ({ res, project, entity, body }) => {
            if (body.format !== 'csv' && body.format !== 'json') throw new UserError('Choose CSV or JSON.');
            await this.send(res, await this.exportFile(project, entity, body.format));
        });
        route('import', async ({ req, project, entity, toImport }) => {
            if (!req.is('multipart/form-data')) throw new UserError('Choose a file.');
            const { bytes, fileName, fields } = await this.readUpload(req);
            const projectPath = await this.studio.resolveProjectPath(project);
            const encoding = valid(format.ENCODINGS, fields.encoding) ? fields.encoding : 'auto';
            format.decodeText(bytes, encoding);
            await this.studio.checkDataFile(project);
            toImport(this.put({ projectId: project, projectPath, entity, bytes, sha256: sha256(bytes), fileName, encoding, mode: 'add', dates: 'ymd', mapping: [] }));
        });
        route('import/options', async ({ item, body, toImport }) => {
            if (item && item.state === 'waiting') {
                item.notice = '';
                if (body.targets === sha256(JSON.stringify(item.targets || []))) {
                    for (let i = 0; i < format.LIMITS.columns; i++) {
                        const v = body[`col${i}`];
                        if (v === 'skip' || v === 'new') item.mapping[i] = v;
                        else if (typeof v === 'string' && /^\d{1,5}$/.test(v) && item.targets[Number(v)] !== undefined) item.mapping[i] = { name: item.targets[Number(v)] };
                    }
                } else if (body.targets !== undefined) item.notice = 'The fields of the data changed after this screen was shown. Choose the columns again.';
                if (valid(format.ENCODINGS, body.encoding) && body.encoding !== item.encoding) this.changeEncoding(item, body.encoding);
                if (valid(MODES, body.mode)) item.mode = body.mode;
                if (valid(DATE_ORDERS, body.dates)) item.dates = body.dates;
            }
            toImport();
        });
        route('import/run', async ({ item, mark, body, toImport }) => {
            if (item && item.state === 'waiting') {
                // Before anything is awaited: a second press finds it running, or done
                item.state = 'running';
                item.notice = '';
                try {
                    const result = await this.run(this.copyOf(item), body.expect);
                    Object.assign(item, { state: 'done', result, bytes: null, mapping: null, targets: null });
                } catch (e) {
                    this.studio.logger(`[Studio] import/run: ${e.userSafe ? 'refused' : 'failed'}`);
                    item.notice = failureText(e, 'The import did not work, and nothing was changed. Try again.');
                    item.state = 'waiting';
                }
                this.touch(mark, item);
            }
            toImport();
        });
        route('import/cancel', async ({ item, mark, go }) => {
            if (item && item.state !== 'running') this.drop(mark);
            go('entity');
        });
    }
}

module.exports = StudioTransfer;

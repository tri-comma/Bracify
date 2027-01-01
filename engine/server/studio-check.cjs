const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const db = require('./db/index.cjs');
const { locate } = require('./public-path.cjs');
const { CodeError } = require('./project-code.cjs');
const { t, number, current } = require('./studio-i18n/index.cjs');

// Studio side of the check of the HTML (#130, docs/ja/studio.md "チェック"). Registered by studio-data.cjs, so it exists only on
// the system server (manageProjects).
//
// - data source _sys/studio/check.json?project=<id>  checks the project each time it is read; &for=publish: null while the
//   project is being published, because that screen reloads itself
// The check runs in a thread (check/worker.cjs). It only reads, and nothing of it is kept.

const WORKER = path.join(__dirname, 'check', 'worker.cjs');
const TIME_MS = 15000, DATABASE_MS = 3000, MEMORY_MB = 512, RECORDS = 5000;
const FAILED = { failed: true };
const NOTHING = { items: [], errorCount: 0, warningCount: 0, skipped: [], skippedCount: 0 };
// Rules about a name in an attribute that share their texts; the others have texts of their own
const ATTRIBUTE_RULES = new Set(['list-name', 'scope-name', 'if-name']);

// The names of the fields in data.db: { failed, isRouted (some of the data is in another database), entities: { name: { count,
// isSingle, isUnreadable, fields } } }. The file is opened for reading only: opening it like the other screens would create it and import the data files.
async function readDatabase(root, ms = DATABASE_MS) {
    const out = { failed: false, entities: {} };
    let adapter = null, timer;
    try {
        const found = locate(root, '_sys/data.db');
        if (found === null) return out;
        if (!found || !fs.statSync(found.file).isFile()) return { ...out, failed: true };
        adapter = db.reader(found.file);
        await adapter.open();
        adapter.db.configure('busyTimeout', 1000);
        timer = setTimeout(() => adapter.db.interrupt(), ms);
        await adapter._run('PRAGMA trusted_schema = OFF');
        if ((await adapter._all("SELECT 1 FROM config WHERE name = 'db'")).length) return { ...out, isRouted: true };
        for (const r of await adapter._all("SELECT entity, COUNT(*) AS n, MIN(id = '__default__') AS single, MIN(json_valid(value)) AS valid FROM data_records GROUP BY entity")) {
            out.entities[r.entity] = { count: r.n, isSingle: !!r.single, isUnreadable: !r.valid, fields: [] };
        }
        const rows = await adapter._all(`SELECT DISTINCT entity, key FROM (SELECT entity, CASE WHEN json_valid(value) THEN value ELSE '{}' END AS value FROM data_records
            WHERE entity IN (SELECT entity FROM data_records GROUP BY entity HAVING COUNT(*) <= ${RECORDS})) AS r, json_each(r.value)`);
        for (const { entity, key } of rows) out.entities[entity].fields.push(String(key));
        return out;
    } catch (e) {
        return { failed: true, entities: {} };
    } finally {
        clearTimeout(timer);
        if (adapter && adapter.db) await adapter.close().catch(() => { });
    }
}

class StudioCheck {
    constructor(studioData) {
        this.studioData = studioData;
        this.logger = studioData.logger;
        this.timeMs = TIME_MS;
        this.limits = {}; // changed by tests, like timeMs
        this.runs = new Map(); // folder -> { result, next }: promises of the check that runs and of the one after it
        this.active = new Map(); // worker -> ends it
        this.open();
    }

    // Accepts checks (again)
    open() { this.stopped = false; }

    async stop() {
        this.stopped = true;
        await Promise.all(Array.from(this.active.values(), end => end(FAILED)));
    }

    // The SSR data source. Never throws: a check that fails must not stop a publish.
    async forScreen(id, isPublish) {
        try {
            const job = isPublish && this.studioData.publish.jobs.get(id);
            if (job && job.status === 'running') return null;
            const root = await this.studioData.resolveProjectPath(id);
            return this.describe(await this.check(root, id));
        } catch (e) {
            this.logger(`[Studio] check error: ${e && e.message}`);
            return this.describe(FAILED);
        }
    }

    // One check of a folder at a time. A request during one gets the next, because files may have been saved since it began;
    // all of those that wait get the same.
    check(root, id) {
        const run = this.runs.get(root);
        if (run && run.next) return run.next;
        const start = () => {
            const mine = { next: null };
            this.runs.set(root, mine);
            mine.result = this.runOnce(root, id).finally(() => { if (!mine.next) this.runs.delete(root); });
            return mine.result;
        };
        if (!run) return start();
        run.next = run.result.then(start, start);
        return run.next;
    }

    async runOnce(root, id) {
        const until = Date.now() + this.timeMs;
        const allowed = id ? await this.studioData.code.allowed(id, root) : null;
        const database = await readDatabase(root, Math.min(DATABASE_MS, this.timeMs));
        if (this.stopped) return FAILED;
        return new Promise((resolve) => {
            const worker = new Worker(WORKER, { workerData: { root, database, allowed, limits: this.limits }, resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB } });
            let last = NOTHING;
            const end = (result) => {
                clearTimeout(timer);
                this.active.delete(worker);
                resolve(result); // the thread may take long to end
                return worker.terminate().catch(() => { });
            };
            const cut = (reason) => end({ ...last, skipped: [{ reason, file: '' }, ...last.skipped], skippedCount: last.skippedCount + 1 });
            const timer = setTimeout(() => cut('time'), Math.max(0, until - Date.now()));
            this.active.set(worker, end);
            worker.on('message', (result) => { last = result; if (result.isDone) end(result); });
            worker.on('error', (e) => {
                if (e && e.code === 'ERR_WORKER_OUT_OF_MEMORY') return cut('memory');
                this.logger(`[Studio] check error: ${e && e.message}`);
                end(FAILED);
            });
            worker.on('exit', () => end(FAILED)); // after the result, this changes nothing
        });
    }

    // --- For the screens ---

    describe(result) {
        const { items, errorCount, warningCount, skipped, skippedCount } = { ...NOTHING, ...result };
        const failed = result === FAILED, more = errorCount + warningCount - items.length;
        return {
            failed, errorCount, warningCount,
            items: items.map(i => this.describeItem(i)), hasItems: items.length > 0,
            isClean: !failed && !items.length && !skippedCount,
            summary: t('check.summary', { errors: number(errorCount), warnings: number(warningCount) }),
            errorsText: t('check.errors', { n: errorCount }), warningsText: t('check.warnings', { n: warningCount }),
            more: more ? t('check.more', { n: more }) : '',
            skipped: [...skipped.map(({ reason, file }) => ({ text: t(`check.skipped.${reason}`, { file }) })),
                ...(skippedCount > skipped.length ? [{ text: t('check.skipped.more', { n: skippedCount - skipped.length }) }] : [])],
            hasSkipped: skippedCount > 0
        };
    }

    describeItem({ rule, level, file, line, params, pages, pageCount, reason }) {
        const values = { ...params, ...(reason ? { reason: CodeError.text(current(), reason.key, reason.params) } : {}), names: (params.names || []).join(t('list.separator')) };
        const list = pages.join(t('list.separator'));
        return {
            isError: level === 'error', isWarning: level !== 'error', file, line,
            text: t(`check.${ATTRIBUTE_RULES.has(rule) ? 'attribute' : rule}.text`, values),
            ...this.fixOf(rule, values),
            pagesText: !pageCount ? '' : pageCount > pages.length ? t('check.pagesMore', { pages: list, n: pageCount }) : t('check.pages', { pages: list })
        };
    }

    // { fix, note }: what to do, and what else to know
    fixOf(rule, values) {
        const isName = rule === 'name' || ATTRIBUTE_RULES.has(rule);
        const note = rule === 'name' ? t('check.asText') : rule === 'if-name' ? t('check.spaces') : '';
        if (values.like) return { fix: t('check.like', values), note };
        if (values.inList) return { fix: t('check.inList', values), note };
        if (isName) return { fix: t('check.load'), note };
        if (rule === 'content-unmatched' && !values.names) return { fix: t('check.noContent'), note };
        return { fix: t(`check.${rule}.fix`, values), note };
    }
}

module.exports = StudioCheck;

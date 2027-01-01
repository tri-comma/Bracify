const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const BaseAdapter = require('./base.cjs');
const { RECORD_META, searchOf, matchSearch, newId } = require('../../../lib/engine.cjs');
const { isOwnerField, isCreator } = require('../../ownership.cjs');

// --- Filter building (Data API: `key=val`, `key:ne|gt|gte|lt|lte=val`) ---
const OPERATORS = { ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' };

// The record for SQLite's JSON functions, which fail on one nested more than 1000 levels deep (saved before the limit of the
// Data API): such a record counts as one without the field, so that the others can still be found and sorted
const JSON_VALUE = "CASE WHEN json_valid(value) THEN value ELSE '{}' END";

// The same without the creator that the server recorded (#113, ownership.cjs): no condition and no order may tell it, whoever asks
const WITHOUT_CREATOR = `CASE WHEN json_type(${JSON_VALUE}, '$._created_by.member') = 'text' AND json_type(${JSON_VALUE}, '$._created_by._created_at') = 'text' THEN json_remove(value, '$._created_by') ELSE ${JSON_VALUE} END`;
// A name in quotes may be `_created_by` written in another way
const valueFor = (key) => (isOwnerField(key) || /["\\]/.test(key) ? WITHOUT_CREATOR : JSON_VALUE);
// The records that a member made (isCreator in ownership.cjs)
const IS_CREATOR = ` AND json_type(${JSON_VALUE}, '$._created_by.member') = 'text' AND json_extract(${JSON_VALUE}, '$._created_by.member') = ?`
    + ` AND json_type(${JSON_VALUE}, '$._created_at') = 'text' AND json_extract(${JSON_VALUE}, '$._created_at') != ''`
    + ` AND json_type(${JSON_VALUE}, '$._created_by._created_at') = 'text' AND json_extract(${JSON_VALUE}, '$._created_by._created_at') = json_extract(${JSON_VALUE}, '$._created_at')`;

// Text form of a JSON field, comparable with a query-string value: numbers become
// '2' / '1.5', booleans 'true' / 'false' (same as String(item[key]) in the CSR filter).
const textOf = (json) => `CASE json_type(${json}, ?) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(json_extract(${json}, ?) AS TEXT) END`;

// True when an `id` filter value is empty or an unresolved placeholder like "{?}" / "{_sys.query.id}".
function isBlankIdFilter(val) {
    return val === undefined || val === null || val === '' ||
        (typeof val === 'string' && val.indexOf('{') !== -1 && val.indexOf('}') !== -1);
}

// Returns the SQL fragment (starting with " AND ") for one filter and pushes its parameters.
function buildFilter(rawKey, val, params, allowWildcard = true) {
    let key = rawKey;
    let op = '=';
    const m = /^(.*):(ne|gt|gte|lt|lte)$/.exec(rawKey);
    if (m && m[1]) { key = m[1]; op = m[2]; }
    val = String(val);

    if (key === 'id') {
        if (op === '=') { params.push(val); return ' AND id = ?'; }
        if (op === 'ne') { params.push(val); return ' AND id != ?'; }
        const num = val.trim() !== '' && isFinite(Number(val));
        params.push(num ? Number(val) : val);
        return ` AND ${num ? 'CAST(id AS REAL)' : 'id'} ${OPERATORS[op]} ?`;
    }

    const path = `$.${key}`, json = valueFor(key), text = textOf(json);
    if (op === '=') {
        if (allowWildcard && val.includes("*")) {
            params.push(path, path, val.replace(/\*/g, '%'));
            return ` AND ${text} LIKE ?`;
        }
        params.push(path, path, val);
        return ` AND ${text} = ?`;
    }
    if (op === 'ne') {
        params.push(path, path, val);
        return ` AND ${text} IS NOT ?`;
    }
    // Ordered comparison: numeric when the value is a number (numeric strings from form posts included), otherwise text.
    if (val.trim() !== '' && isFinite(Number(val))) {
        params.push(path, path, path, path, Number(val));
        return ` AND (json_type(${json}, ?) IN ('integer', 'real') OR (json_type(${json}, ?) = 'text' AND trim(json_extract(${json}, ?)) GLOB '[-0-9.]*')) AND CAST(json_extract(${json}, ?) AS REAL) ${OPERATORS[op]} ?`;
    }
    params.push(path, path, val);
    return ` AND ${text} ${OPERATORS[op]} ?`;
}

// Data files (#148)
const RACY_MS = 2000; // a look at a file within this long after its mtime also compares the content
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const hasId = (item) => item.id !== undefined && item.id !== null && item.id !== '';
// Canonical text of a value with object keys sorted and record ids left out (for comparing content)
const canon = (v) => {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => k !== 'id').sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v);
};
const canonOf = (json) => { try { return canon(JSON.parse(json)); } catch (e) { return json; } };

class SQLiteAdapter extends BaseAdapter {
    constructor(options = {}) {
        super(options);
        this.db = null;
        this.sqlite3 = options.sqlite3;
        if (this.sqlite3 && this.sqlite3.verbose) this.sqlite3 = this.sqlite3.verbose();
        this.projectPath = options.projectPath;
    }

    // Only opens the file, for reading (options.storage: a backup, #131): nothing is made in it
    async open() {
        await new Promise((resolve, reject) => {
            const opened = new this.sqlite3.Database(this.options.storage, this.sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve()));
            this.db = opened;
        }).catch(e => { this.db = null; throw e; });
    }

    async init() {
        if (this.db) await this.close();
        if (!this.sqlite3) throw new Error('sqlite3 driver not provided to SQLiteAdapter');

        const dbPath = this.options.storage || path.join(this.projectPath, '_sys', 'data.db');
        const dbDir = path.dirname(dbPath);
        if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

        await new Promise((resolve, reject) => {
            this.db = new this.sqlite3.Database(dbPath, (err) => {
                if (!err) return resolve();
                this.db = null; // closing a connection that never opened would wait forever
                reject(err);
            });
        });

        const db = this.db;
        const run = (sql, params = []) => new Promise((res, rej) => db.run(sql, params, (e) => e ? rej(e) : res()));
        const get = (sql, params = []) => new Promise((res, rej) => db.get(sql, params, (e, row) => e ? rej(e) : res(row)));

        // Main Table
        await run(`CREATE TABLE IF NOT EXISTS data_records (
            entity TEXT,
            id TEXT,
            value TEXT,
            PRIMARY KEY (entity, id)
        )`);

        // System Config Table
        await run(`CREATE TABLE IF NOT EXISTS config (
            name TEXT PRIMARY KEY,
            value TEXT
        )`);

        // Another process (Studio and the project's server each have a connection) holding the write lock makes a statement wait
        // instead of failing with SQLITE_BUSY
        this.db.configure('busyTimeout', 5000);

        // Migrate from legacy kv_store if exists: once, or a record that was replaced or restored away (#131) would come back
        const migrated = () => get("SELECT 1 AS x FROM config WHERE name = 'kv_store_migrated'");
        const legacy = await get("SELECT name FROM sqlite_master WHERE type='table' AND name='kv_store'");
        if (legacy && !(await migrated())) {
            await this._tx(async () => {
                if (await migrated()) return;
                await run(`INSERT OR IGNORE INTO data_records (entity, id, value)
                    SELECT name, '__default__', data FROM kv_store`);
                await run("INSERT INTO config (name, value) VALUES ('kv_store_migrated', 'true')");
            });
        }

        // DbManager syncs the data files itself once its routes are loaded (a routed entity never imports its file)
        if (this.options.syncSeedsOnInit !== false) await this._syncAllSeeds();

        console.log(`[DB-SQLite] Connected and initialized: ${dbPath}`);
    }

    // --- Data files (_sys/data/<entity>.json) kept in step with the database (#148, docs/ja/data-api.md "データのファイル") ---
    // config `seed:<entity>` = { hash, changed }: the sha256 of the file as last imported or written (null when unknown, or
    // when the file was deleted since), and whether the data has changes that are not in the file (Data API writes, and
    // Studio edits that could not be written to the file). A file whose hash differs from the recorded one replaces the
    // entity's data when `changed` is false; otherwise the two disagree and neither is touched until Studio resolves it
    // (importSeedFile / writeSeedFile). With no hash, the file is handled like one created later: imported when the entity
    // has no data, in step when the data has the same content, else a disagreement. Every write and its state update run
    // in one BEGIN IMMEDIATE transaction, so a write from another process cannot fall between them. The legacy
    // `seed_imported:<entity>` marker (one import, never again) is migrated by comparing the file with the data.

    // entity given: false for an entity DbManager routes to another database (seedFilter)
    seedsEnabled(entity) {
        if (this.options.seeds === false || !this.projectPath) return false;
        return entity === undefined || typeof this.seedFilter !== 'function' || this.seedFilter(entity) !== false;
    }

    seedPath(entity) {
        return path.join(this.projectPath, '_sys', 'data', `${entity}.json`);
    }

    _run(sql, params = []) {
        return new Promise((res, rej) => this.db.run(sql, params, (e) => e ? rej(e) : res()));
    }

    // Resolves the number of rows the statement changed
    _change(sql, params = []) {
        return new Promise((res, rej) => this.db.run(sql, params, function (e) { return e ? rej(e) : res(this.changes); }));
    }

    _get(sql, params = []) {
        return new Promise((res, rej) => this.db.get(sql, params, (e, row) => e ? rej(e) : res(row)));
    }

    _all(sql, params = []) {
        return new Promise((res, rej) => this.db.all(sql, params, (e, rows) => e ? rej(e) : res(rows)));
    }

    // fn inside BEGIN IMMEDIATE ... COMMIT (rolled back when it throws). The lock is SQLite's, so it holds across processes.
    // One connection cannot nest transactions, so the ones of this adapter are queued.
    _tx(fn) {
        return this._queue(() => this._transaction('BEGIN IMMEDIATE', fn));
    }

    // An error with `unchanged` is one after which the data is surely as before
    async _transaction(begin, fn) {
        await this._run(begin).catch(e => { throw Object.assign(e, { unchanged: true }); });
        try {
            const result = await fn();
            await this._run('COMMIT');
            return result;
        } catch (e) {
            await this._run('ROLLBACK').then(() => { e.unchanged = true; }, () => { });
            throw e;
        }
    }

    _queue(run) {
        const job = (this.txChain || Promise.resolve()).then(run, run);
        this.txChain = job.catch(() => { });
        return job;
    }

    async _state(entity) {
        const row = await this._get("SELECT value FROM config WHERE name = ?", [`seed:${entity}`]);
        if (!row) return null;
        try { const v = JSON.parse(row.value); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
    }

    async _setState(entity, state) {
        await this._run("INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)", [`seed:${entity}`, JSON.stringify({ hash: state.hash, changed: state.changed })]);
        await this._run("DELETE FROM config WHERE name = ?", [`seed_imported:${entity}`]);
    }

    // Inside a transaction: the data now has changes that are not in the file (no state is made for an entity without a file)
    async _markChanged(entity) {
        if (!this.seedsEnabled(entity)) return;
        const state = await this._state(entity);
        if (state) {
            if (!state.changed) await this._setState(entity, { hash: state.hash, changed: true });
        } else if (fs.existsSync(this.seedPath(entity))) {
            await this._setState(entity, { hash: null, changed: true });
        }
    }

    _hash(content) {
        return crypto.createHash('sha256').update(content).digest('hex');
    }

    // The file as { content, hash, data } (data undefined when it is not valid JSON), or null when there is none
    _readFile(entity) {
        let content;
        try { content = fs.readFileSync(this.seedPath(entity), 'utf-8'); } catch (e) { return null; }
        const hash = this._hash(content);
        let data;
        try { data = JSON.parse(content); } catch (e) { data = undefined; }
        if (data !== undefined && !(Array.isArray(data) || (data && typeof data === 'object'))) data = undefined;
        return { content, hash, data };
    }

    _rows(entity) {
        return this._all("SELECT id, value FROM data_records WHERE entity = ? ORDER BY rowid", [entity]);
    }

    // The fingerprint of the entity's data ("Use the file" sends it back as `expect`)
    _dataHash(rows) {
        const sorted = rows.map(r => [String(r.id), r.value]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        return this._hash(JSON.stringify(sorted)).slice(0, 32);
    }

    // The records a file stands for: [{ id, json }] (an array item without an id gets a new one; an object is one record)
    _recordsOf(data, content) {
        if (Array.isArray(data)) {
            return data.filter(isRecord)
                .map(item => ({ id: hasId(item) ? String(item.id) : Math.random().toString(36).substring(2, 15), json: JSON.stringify(item) }));
        }
        return [{ id: hasId(data) ? String(data.id) : '__default__', json: content }];
    }

    // Inside a transaction: replaces the entity's records with the file's, and records the file's hash
    async _replaceRecords(entity, file) {
        const records = this._recordsOf(file.data, file.content);
        await this._run("DELETE FROM data_records WHERE entity = ?", [entity]);
        for (const r of records) await this._run("INSERT OR REPLACE INTO data_records (entity, id, value) VALUES (?, ?, ?)", [entity, r.id, r.json]);
        await this._setState(entity, { hash: file.hash, changed: false });
    }

    // Order-insensitive comparison of the data with the file, ids left out (a seed item without an id got a random one)
    async _sameAsFile(entity, data) {
        const fileItems = (Array.isArray(data) ? data : [data]).filter(i => i && typeof i === 'object').map(canon).sort();
        const rows = await this._all("SELECT value FROM data_records WHERE entity = ?", [entity]);
        const dbItems = rows.map(r => canonOf(r.value)).sort();
        return fileItems.length === dbItems.length && fileItems.every((v, i) => v === dbItems[i]);
    }

    // What "Use the file" would do to the data: { removed, replaced }. A file item with an id is matched with the record of
    // that id (replaced when the content differs); an item without one gets a new id, so it is matched with a record of
    // the same content.
    _diff(file, rows) {
        const byId = new Map();
        const loose = [];
        if (Array.isArray(file.data)) {
            for (const item of file.data.filter(isRecord)) {
                if (hasId(item)) byId.set(String(item.id), canon(item)); // a repeated id: the last one is imported
                else loose.push(canon(item));
            }
        } else {
            byId.set(hasId(file.data) ? String(file.data.id) : '__default__', canon(file.data));
        }
        const kept = new Set();
        let replaced = 0;
        const rest = new Map();
        for (const r of rows) {
            const id = String(r.id);
            if (byId.has(id)) {
                kept.add(id);
                if (byId.get(id) !== canonOf(r.value)) replaced++;
            } else {
                const c = canonOf(r.value);
                if (!rest.has(c)) rest.set(c, []);
                rest.get(c).push(id);
            }
        }
        for (const c of loose) {
            const ids = rest.get(c);
            if (ids && ids.length) kept.add(ids.shift());
        }
        return { removed: rows.length - kept.size, replaced };
    }

    // The file Studio writes for the rows: { content } or { unwritable } (strict: Studio's own write-back, which never writes
    // a file whose content it would change). The shape of the file is kept: one object stays one object, an id that is a
    // number in the file stays a number; else an array of records with ids, indented by 2.
    _fileContent(file, rows, strict) {
        const data = file ? file.data : undefined;
        // An unreadable file and only the record '__default__' (an object without an id): written as one object again (#149)
        const single = isRecord(data) || (data === undefined && rows.length === 1 && String(rows[0].id) === '__default__');
        if (strict && Array.isArray(data)) {
            if (!data.every(isRecord)) return { unwritable: 'notRecords' };
            const ids = new Set();
            for (const item of data) {
                if (!hasId(item)) continue;
                if (ids.has(String(item.id))) return { unwritable: 'duplicateIds' };
                ids.add(String(item.id));
            }
        }
        const items = (Array.isArray(data) ? data : [data]).filter(isRecord);
        const numeric = new Set(items.filter(i => typeof i.id === 'number' && Number.isFinite(i.id)).map(i => String(i.id)));
        const idOf = (id) => (numeric.has(id) && String(Number(id)) === id ? Number(id) : id);
        const records = rows.map(r => {
            let v = {};
            try { v = JSON.parse(r.value); } catch (e) { /* keep empty */ }
            const { id, ...rest } = isRecord(v) ? v : {};
            return { id: idOf(String(r.id)), ...rest };
        });
        let doc;
        if (single && records.length === 1) {
            const { id, ...rest } = records[0];
            doc = id === '__default__' ? rest : { id, ...rest };
        } else if (single && strict && records.length > 1) {
            return { unwritable: 'singleObject' };
        } else {
            doc = records;
        }
        return { content: JSON.stringify(doc, null, 2) + '\n' };
    }

    // Writes the file through a temporary file. expectHash: the hash the file on disk must still have just before the
    // rename (a hand edit in between is never overwritten). { ok } | { raced } | { error }; the temporary file never stays.
    async _putFile(entity, content, expectHash) {
        const target = this.seedPath(entity);
        const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        const drop = () => { try { fs.unlinkSync(tmp); } catch (e) { /* already gone */ } };
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(tmp, content, 'utf-8');
            for (let attempt = 0; ; attempt++) {
                if (expectHash !== undefined) {
                    const now = this._readFile(entity);
                    if (!now || now.hash !== expectHash) { drop(); return { raced: true }; }
                }
                try {
                    fs.renameSync(tmp, target);
                    return { ok: true };
                } catch (e) {
                    // Windows: another program that has the file open makes the rename fail for a moment
                    if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
                    await new Promise(r => setTimeout(r, 50 * (attempt + 1)));
                }
            }
        } catch (e) {
            drop();
            return { error: e };
        }
    }

    // Brings the entity in step with its file. Cheap when the file did not change since the last look in this process: the
    // size, mtime and inode are compared, and the content too when that look was within RACY_MS of the mtime (a rewrite
    // of the same size in the same mtime tick keeps the key).
    async syncSeed(entity) {
        if (!this.db || typeof entity !== 'string' || !/^[A-Za-z0-9_-]+$/.test(entity) || !this.seedsEnabled(entity)) return;
        if (!this.seedSeen) this.seedSeen = new Map();
        let st = null;
        try { st = fs.statSync(this.seedPath(entity)); } catch (e) { st = null; }
        if (st && !st.isFile()) return;
        const key = st ? `${st.mtimeMs}:${st.size}:${st.ino}` : 'missing';
        const seen = this.seedSeen.get(entity);
        if (seen && seen.key === key) {
            if (!st || seen.at - st.mtimeMs > RACY_MS) return;
            let content = null;
            try { content = fs.readFileSync(this.seedPath(entity), 'utf-8'); } catch (e) { /* gone: synced below */ }
            if (content !== null && this._hash(content) === seen.hash) { seen.at = Date.now(); return; }
        }
        if (!this.seedLocks) this.seedLocks = new Map();
        const prev = this.seedLocks.get(entity) || Promise.resolve();
        const job = prev.then(() => (st ? this._syncSeed(entity, key) : this._fileGone(entity)))
            .catch((e) => console.error(`[DB-SQLite] Failed to read _sys/data/${entity}.json: ${e.message}`));
        this.seedLocks.set(entity, job);
        await job;
    }

    async _syncSeed(entity, key) {
        const file = this._readFile(entity);
        if (!file) return;
        const seen = { key, hash: file.hash, at: Date.now() };
        const known = await this._state(entity);
        if (known && known.hash === file.hash) { this.seedSeen.set(entity, seen); return; }
        if (file.data === undefined) {
            console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json is not valid JSON; the data in data.db is used as it is.`);
            this.seedSeen.set(entity, seen);
            return;
        }
        await this._tx(async () => {
            const state = await this._state(entity); // again, under the lock
            if (state && state.hash === file.hash) return;
            if (!state || !state.hash) {
                // Never imported here, or the file was deleted since: as a file created later
                const legacy = !state && await this._get("SELECT 1 AS x FROM config WHERE name = ?", [`seed_imported:${entity}`]);
                const hasRows = await this._get("SELECT 1 AS x FROM data_records WHERE entity = ? LIMIT 1", [entity]);
                if (!legacy && !hasRows) await this._replaceRecords(entity, file);
                else if (await this._sameAsFile(entity, file.data)) await this._setState(entity, { hash: file.hash, changed: false });
                else {
                    await this._setState(entity, { hash: null, changed: true });
                    console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json and the data in data.db disagree; the data in data.db is used. Choose which to keep on the entity's screen in Studio.`);
                }
            } else if (!state.changed) {
                await this._replaceRecords(entity, file);
            } else {
                console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json changed, but the data was also written here (forms or the Data API); the data in data.db is used. Choose which to keep on the entity's screen in Studio.`);
            }
        });
        this.seedSeen.set(entity, seen);
    }

    // The file is gone: the data stays, and the hash is forgotten, so a file made again later is handled as one created later
    async _fileGone(entity) {
        const state = await this._state(entity);
        if (state && state.hash) {
            await this._tx(async () => {
                const s = await this._state(entity);
                if (s && s.hash && !fs.existsSync(this.seedPath(entity))) await this._setState(entity, { hash: null, changed: !!s.changed });
            });
        }
        this.seedSeen.set(entity, { key: 'missing' });
    }

    // For Studio: { file, conflict, dataChanged, invalid, fileCount, dataCount, removed, replaced, unwritable, dataHash }
    // (the file as it is now). conflict: both the file and the data changed; dataChanged: only the data (the file is as
    // last imported or written). unwritable: why Studio's edits are not written to the file ('' when they are).
    async seedState(entity) {
        await this.syncSeed(entity);
        const file = this.seedsEnabled(entity) ? this._readFile(entity) : null;
        const rows = await this._rows(entity);
        const out = { file: !!file, conflict: false, dataChanged: false, invalid: false, fileCount: 0, dataCount: rows.length, removed: 0, replaced: 0, unwritable: '', dataHash: this._dataHash(rows) };
        if (!file) return out;
        const state = await this._state(entity);
        out.conflict = !!(state && state.changed && state.hash !== file.hash);
        out.dataChanged = !!(state && state.changed && state.hash === file.hash);
        out.invalid = file.data === undefined;
        if (!out.invalid) {
            out.fileCount = this._recordsOf(file.data, file.content).length;
            Object.assign(out, this._diff(file, rows));
            out.unwritable = this._fileContent(file, rows, true).unwritable || '';
        }
        return out;
    }

    // "Use the file": the data becomes the file's content. expect: the data's fingerprint as shown (seedState().dataHash);
    // when the data changed since, nothing is done and false is returned.
    async importSeedFile(entity, expect) {
        const file = this._readFile(entity);
        if (!file) throw new Error(`No data file for ${entity}`);
        if (file.data === undefined) throw new Error(`_sys/data/${entity}.json is not valid JSON`);
        const done = await this._tx(async () => {
            if (expect !== undefined && this._dataHash(await this._rows(entity)) !== expect) return false;
            await this._replaceRecords(entity, file);
            return true;
        });
        if (done && this.seedSeen) this.seedSeen.delete(entity);
        return done;
    }

    // "Save to the file": all the entity's records, received data included, written to the file. { written, error }
    async writeSeedFile(entity) {
        if (!this.seedsEnabled(entity)) return { written: false };
        await this.syncSeed(entity);
        const result = await this._tx(async () => {
            const out = this._fileContent(this._readFile(entity), await this._rows(entity), false);
            const put = await this._putFile(entity, out.content);
            if (!put.ok) return { written: false, error: put.error };
            await this._setState(entity, { hash: this._hash(out.content), changed: false });
            return { written: true };
        });
        if (this.seedSeen) this.seedSeen.delete(entity);
        return result;
    }

    // Studio's edit (#148): op() writes (with _put / _delete) and resolves whether anything changed. In the same transaction,
    // the entity's records are written to the file when the two are in step and the file can be written as it is; else
    // the data is marked as having changes that are not in the file. Resolves { written, unwritable, raced, error }.
    async _studioWrite(entity, op, options = {}) {
        await this.syncSeed(entity);
        const result = await this._tx(async () => {
            if (!(await op())) return { written: false };
            if (!this.seedsEnabled(entity)) return { written: false };
            const file = this._readFile(entity);
            const state = await this._state(entity);
            const inStep = !!(file && file.data !== undefined && state && !state.changed && state.hash === file.hash);
            if (!inStep || options.toFile === false) {
                // a hand edit since the last look (state.hash !== file.hash) becomes a disagreement here
                await this._markChanged(entity);
                return { written: false };
            }
            const out = this._fileContent(file, await this._rows(entity), true);
            if (out.unwritable) { await this._markChanged(entity); return { written: false, unwritable: out.unwritable }; }
            const put = await this._putFile(entity, out.content, file.hash);
            if (!put.ok) { await this._markChanged(entity); return { written: false, raced: !!put.raced, error: put.error }; }
            await this._setState(entity, { hash: this._hash(out.content), changed: false });
            return { written: true };
        });
        if (this.seedSeen) this.seedSeen.delete(entity);
        return result;
    }

    // Studio's create / update (options.toFile false: never to the file, e.g. an entity with a password field)
    async studioSave(entity, id, data, options = {}) {
        let savedId;
        const result = await this._studioWrite(entity, async () => {
            const r = await this._put(entity, id, data);
            savedId = r.id;
            return r.changed;
        }, options);
        return { ...result, id: savedId };
    }

    async studioRemove(entity, filters = {}, options = {}) {
        return this._studioWrite(entity, async () => (await this._delete(entity, filters)) > 0, options);
    }

    // --- Import, backup and restore (#131, docs/ja/data-transfer.md) ---

    // The fingerprint of an entity's records ({ id, value }), read one by one: a large entity does not fit into one text
    _rowsHash(rows) {
        const hash = crypto.createHash('sha256');
        const sorted = rows.map(r => [String(r.id), String(r.value)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        for (const [id, value] of sorted) hash.update(`${id.length}:${value.length}:`).update(id).update(value);
        return hash.digest('hex');
    }

    // An import. puts: [{ id, json }] in the order of the file; replace: they become all of the entity's records. expect: the
    // _rowsHash the plan was made from. { stale: true } when the data is another one now (nothing is changed).
    // The data is committed first, and the file is written in a transaction of its own: whenever it stops, the data is either the
    // old or the new one, and the file never brings the old one back (state.changed). { written, unwritable, raced, error } as _studioWrite.
    async importRecords(entity, { puts, replace }, { expect, toFile = true } = {}) {
        await this.syncSeed(entity);
        const first = await this._tx(async () => {
            if (this._rowsHash(await this._rows(entity)) !== expect) return null;
            const file = this.seedsEnabled(entity) ? this._readFile(entity) : null;
            const state = await this._state(entity);
            const inStep = !!(file && file.data !== undefined && state && !state.changed && state.hash === file.hash);
            if (replace) await this._run("DELETE FROM data_records WHERE entity = ?", [entity]);
            for (let i = 0; i < puts.length; i += 5000) {
                await this._run(`INSERT INTO data_records (entity, id, value) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true
                    ON CONFLICT (entity, id) DO UPDATE SET value = excluded.value`, [entity, JSON.stringify(puts.slice(i, i + 5000).map(p => [p.id, p.json]))]);
            }
            await this._markChanged(entity);
            return { inStep, hash: file && file.hash, rows: this._rowsHash(await this._rows(entity)) };
        });
        if (this.seedSeen) this.seedSeen.delete(entity);
        if (!first) return { stale: true };
        if (!first.inStep || !toFile) return { written: false };
        try {
            return await this._tx(async () => {
                const state = await this._state(entity), file = this._readFile(entity), rows = await this._rows(entity);
                if (!state || !state.changed || state.hash !== first.hash || !file || file.hash !== first.hash || this._rowsHash(rows) !== first.rows) return { written: false, raced: true };
                const out = this._fileContent(file, rows, true);
                if (out.unwritable) return { written: false, unwritable: out.unwritable };
                const put = await this._putFile(entity, out.content, file.hash);
                if (!put.ok) return { written: false, raced: !!put.raced, error: put.error };
                await this._setState(entity, { hash: this._hash(out.content), changed: false });
                return { written: true };
            });
        } catch (e) {
            return { written: false, error: e }; // the import itself is done
        } finally {
            if (this.seedSeen) this.seedSeen.delete(entity);
        }
    }

    // Every entity of data_records with its fingerprint and number of records, in the order of the names. filter(entity) chooses.
    async fingerprints(filter) {
        const names = (await this._all("SELECT DISTINCT entity FROM data_records")).map(r => r.entity).filter(filter).sort();
        const out = [];
        for (const entity of names) {
            const rows = await this._rows(entity);
            out.push({ entity, count: rows.length, hash: this._rowsHash(rows) });
        }
        return out;
    }

    // Copies the records of the entities filter() chooses into `file`, which is there and empty, with what `info` says about it.
    // Read in one transaction, so the copy is consistent while others write. Resolves the number of records.
    async copyTo(file, info, filter) {
        return this._queue(async () => {
            await this._run('ATTACH ? AS bk', [file]);
            try {
                return await this._transaction('BEGIN', async () => {
                    await this._run('CREATE TABLE bk.data_records (entity TEXT, id TEXT, value TEXT, PRIMARY KEY (entity, id))');
                    await this._run('CREATE TABLE bk.backup_info (key TEXT PRIMARY KEY, value TEXT)');
                    for (const [key, value] of Object.entries(info)) await this._run('INSERT INTO bk.backup_info (key, value) VALUES (?, ?)', [key, value]);
                    const names = (await this._all("SELECT DISTINCT entity FROM main.data_records")).map(r => r.entity).filter(filter);
                    return this._change('INSERT INTO bk.data_records SELECT entity, id, value FROM main.data_records WHERE entity IN (SELECT value FROM json_each(?)) ORDER BY rowid', [JSON.stringify(names)]);
                });
            } finally {
                await this._run('DETACH bk').catch(() => { });
            }
        });
    }

    // Puts the records of `entities` back from a backup, all or nothing. check(adapter, 'bk') throws when the backup is not sound;
    // current(): whether the data is still the one that was shown. false: nothing was changed, because it is not.
    async restoreFrom(file, entities, { check, current }) {
        return this._queue(async () => {
            await this._run('PRAGMA trusted_schema = OFF');
            await this._run('ATTACH ? AS bk', [file]).catch(e => { throw Object.assign(e, { unchanged: true }); }); // not possible inside a transaction
            try {
                return await this._transaction('BEGIN IMMEDIATE', async () => {
                    if (!(await current())) return false;
                    await check(this, 'bk');
                    for (const entity of entities) {
                        await this._run("DELETE FROM main.data_records WHERE entity = ?", [entity]);
                        const put = await this._change("INSERT INTO main.data_records (entity, id, value) SELECT entity, id, value FROM bk.data_records WHERE entity = ? ORDER BY rowid", [entity]);
                        const { n } = await this._get("SELECT COUNT(*) AS n FROM bk.data_records WHERE entity = ?", [entity]);
                        if (put !== n) throw new Error('restore: not every record was written');
                        await this._stateAfterRestore(entity);
                    }
                    return true;
                });
            } finally {
                await this._run('DETACH bk').catch(() => { });
                if (this.seedSeen) for (const entity of entities) this.seedSeen.delete(entity);
            }
        });
    }

    // The data file is not written by a restore. One that says something else must not replace what was restored: the data counts as
    // having changes that are not in it.
    async _stateAfterRestore(entity) {
        const file = this.seedsEnabled(entity) ? this._readFile(entity) : null;
        if (!file) return this._markChanged(entity);
        if (file.data === undefined) {
            const state = await this._state(entity);
            return this._setState(entity, { hash: state ? state.hash : null, changed: true });
        }
        await this._setState(entity, { hash: file.hash, changed: !(await this._sameAsFile(entity, file.data)) });
    }

    async _syncAllSeeds() {
        if (!this.seedsEnabled()) return;
        const dataDir = path.join(this.projectPath, '_sys', 'data');
        let files = [];
        try { files = fs.readdirSync(dataDir).filter(f => f.endsWith('.json')); } catch (e) { return; }
        for (const f of files) await this.syncSeed(f.slice(0, -5));
    }

    async close() {
        return new Promise((resolve, reject) => {
            if (!this.db) return resolve();
            this.db.close((err) => {
                if (err) reject(err);
                else { this.db = null; resolve(); }
            });
        });
    }

    // Changes when another connection (the Studio server) wrote to the database, never by this one's own writes (#132)
    async dataVersion() {
        return (await this._get('PRAGMA data_version')).data_version;
    }

    async list() {
        return new Promise((resolve, reject) => {
            if (!this.db) return resolve([]);
            this.db.all("SELECT DISTINCT entity FROM data_records", [], (err, rows) => {
                if (err) reject(err);
                else resolve(rows.map(r => ({ name: r.entity })));
            });
        });
    }

    // Splits Data API filters into reserved control parameters and data filters, and builds the shared WHERE clause.
    // Returns null when the query matches nothing (blank `id` filter).
    // literal: a `*` in a value is an ordinary character
    parseQuery(entity, filters, { literal = false } = {}) {
        const q = { limit: null, offset: null, sort: null, order: 'ASC', fields: null, sql: "WHERE entity = ?", params: [entity] };
        const dataFilters = {};
        for (const [key, val] of Object.entries(filters)) {
            // An empty/unresolved `id` filter matches nothing (never "ignored", which would return the first record).
            if (key === 'id' && isBlankIdFilter(val)) return null;
            if (key === '_q' || key === '_q_in') continue; // see _search
            if (val === undefined || val === null || val === '' || val === '{?}') continue;
            // Ignore unresolved placeholders (e.g. "{_sys.query.q}" when the URL parameter is absent),
            // consistent with the CSR filterLocalData(); otherwise they would filter out every record.
            if (typeof val === 'string' && val.indexOf('{') !== -1 && val.indexOf('}') !== -1) continue;

            if (key === '_limit') q.limit = parseInt(val, 10);
            else if (key === '_offset') q.offset = parseInt(val, 10);
            else if (key === '_sort') q.sort = val;
            else if (key === '_order') q.order = (val && val.toLowerCase() === 'desc') ? 'DESC' : 'ASC';
            else if (key === '_fields') q.fields = String(val).split(',').map(f => f.trim()).filter(Boolean);
            else dataFilters[key] = val;
        }
        for (const [key, val] of Object.entries(dataFilters)) {
            q.sql += buildFilter(key, val, q.params, !literal);
        }
        return q;
    }

    get supportsCreator() {
        return true;
    }

    // parseQuery with the condition on the creator (options.creator)
    _ownQuery(entity, filters, { creator, literal } = {}) {
        const q = this.parseQuery(entity, filters, { literal });
        if (!q || creator === undefined) return q;
        if (typeof creator !== 'string' || !creator) return null;
        q.sql += IS_CREATOR;
        q.params.push(creator);
        return q;
    }

    get supportsSearch() {
        return true;
    }

    // Keyword search (#125): the ids of the records that match `_q` and the other conditions; null without a `_q`. SQLite
    // cannot compare full and half width, so the records are read 100 at a time (by id: a rowid is used again when a data
    // file is imported meanwhile) and checked in JavaScript, letting other requests run every 10 ms.
    async _search(entity, filters, q, { view } = {}) {
        const search = searchOf(filters);
        if (!search) return null;
        if (search.none) return [];
        const ids = (await this._all("SELECT id FROM data_records " + q.sql, q.params)).map(r => r.id);
        const found = [];
        let since = Date.now();
        for (let i = 0; i < ids.length; i += 100) {
            const rows = await this._all("SELECT id, value FROM data_records WHERE entity = ? AND id IN (SELECT value FROM json_each(?))", [entity, JSON.stringify(ids.slice(i, i + 100))]);
            for (const r of rows) {
                const record = { ...JSON.parse(r.value), id: r.id };
                if (matchSearch(view ? view(record) : record, search)) found.push(r.id);
                if (Date.now() - since > 10) {
                    await new Promise(resolve => setImmediate(resolve));
                    since = Date.now();
                }
            }
        }
        return found;
    }

    // options.view: see BaseAdapter. The result of a search carries _total, the number of records found.
    async find(entity, filters = {}, options = {}) {
        await this.syncSeed(entity);
        if (!this.db) throw new Error('No DB connected');
        const q = this._ownQuery(entity, filters, options);
        if (!q) return [];
        const found = await this._search(entity, filters, q, options);
        if (found) {
            q.sql += ' AND id IN (SELECT value FROM json_each(?))';
            q.params.push(JSON.stringify(found));
        }
        const records = await this._select(q);
        return found ? Object.defineProperty(records, '_total', { value: found.length, writable: true, configurable: true }) : records;
    }

    // The records of a parsed query, sorted and cut. The order is always written out: ids (as texts) without _sort and
    // among equal values.
    _select(q) {
        return new Promise((resolve, reject) => {
            let sql = "SELECT id, value FROM data_records " + q.sql;
            const params = q.params;
            const { limit, offset, sort, order } = q;

            if (sort) {
                if (sort === 'id' || sort === 'entity') {
                    sql += ` ORDER BY ${sort} ${order}, id`;
                } else if (RECORD_META.includes(sort)) {
                    // Created / updated time (#122): records without it last in both directions, equal times in the saved order
                    sql += ` ORDER BY COALESCE(json_extract(${JSON_VALUE}, ?), '') = '', CAST(json_extract(${JSON_VALUE}, ?) AS TEXT) ${order}, rowid ${order}`;
                    params.push(`$.${sort}`, `$.${sort}`);
                } else {
                    sql += ` ORDER BY json_extract(${valueFor(sort)}, ?) ${order}, id`;
                    params.push(`$.${sort}`);
                }
            } else {
                sql += ' ORDER BY id';
            }

            const hasLimit = limit !== null && !isNaN(limit);
            const hasOffset = offset !== null && !isNaN(offset);
            if (hasLimit || hasOffset) {
                // SQLite requires LIMIT for OFFSET; -1 means "no limit" so _offset works on its own.
                sql += " LIMIT ?";
                params.push(hasLimit ? limit : -1);
                if (hasOffset) {
                    sql += " OFFSET ?";
                    params.push(offset);
                }
            }

            this.db.all(sql, params, (err, rows) => {
                if (err) return reject(err);
                resolve(rows.map(r => {
                    const rec = { ...JSON.parse(r.value), id: r.id };
                    if (!q.fields) return rec;
                    // _fields: keep the listed fields (id always); unknown names are ignored
                    const out = { id: r.id };
                    for (const f of q.fields) {
                        if (f !== 'id' && Object.prototype.hasOwnProperty.call(rec, f)) Object.defineProperty(out, f, { value: rec[f], enumerable: true, writable: true, configurable: true });
                    }
                    return out;
                }));
            });
        });
    }

    // Number of records matching the filters, ignoring _limit / _offset / _sort / _fields (Issue #54).
    async count(entity, filters = {}, options = {}) {
        await this.syncSeed(entity);
        if (!this.db) throw new Error('No DB connected');
        const q = this._ownQuery(entity, filters, options);
        if (!q) return 0;
        const found = await this._search(entity, filters, q, options);
        if (found) return found.length;
        return (await this._get("SELECT COUNT(*) AS n FROM data_records " + q.sql, q.params)).n;
    }

    // A Data API write (forms): saved to data.db only, and the data is marked as having changes that are not in the file
    // (in the same transaction, so Studio's write-back in another process never sees the record without the mark)
    async save(entity, id, data) {
        await this.syncSeed(entity);
        return this._tx(async () => {
            const r = await this._put(entity, id, data);
            if (r.changed) await this._markChanged(entity);
            return r.id;
        });
    }

    // Inside a transaction: { id, changed } (changed false when the record is stored with the same content already)
    async _put(entity, id, data) {
        if (!this.db) throw new Error('No DB connected');
        const body = data || {};
        const recordId = id || body.id || newId();
        const json = JSON.stringify(body);
        const old = await this._get("SELECT value FROM data_records WHERE entity = ? AND id = ?", [entity, recordId]);
        if (old && old.value === json) return { id: recordId, changed: false };
        // An update keeps the record's place (rowid), so Studio writes the file in the same order
        await this._run("INSERT INTO data_records (entity, id, value) VALUES (?, ?, ?) ON CONFLICT (entity, id) DO UPDATE SET value = excluded.value", [entity, recordId, json]);
        return { id: recordId, changed: true };
    }

    // Changes one record, only while it is the one of the member `creator`: change(record) gives the new one from what is stored now.
    // Never makes a record. Returns whether there was such a record.
    async updateOwn(entity, id, creator, change) {
        await this.syncSeed(entity);
        return this._tx(async () => {
            const record = await this._own(entity, id, creator);
            if (!record) return false;
            if ((await this._put(entity, record.id, change(record))).changed) await this._markChanged(entity);
            return true;
        });
    }

    async removeOwn(entity, id, creator) {
        await this.syncSeed(entity);
        return this._tx(async () => {
            if (!(await this._own(entity, id, creator))) return false;
            await this._run("DELETE FROM data_records WHERE entity = ? AND id = ?", [entity, String(id)]);
            await this._markChanged(entity);
            return true;
        });
    }

    async _own(entity, id, creator) {
        const row = await this._get("SELECT id, value FROM data_records WHERE entity = ? AND id = ?", [entity, String(id)]);
        const record = row && JSON.parse(row.value);
        return isCreator(record, creator) ? { ...record, id: row.id } : null;
    }

    // The record with exactly this id, or null
    async read(entity, id) {
        await this.syncSeed(entity);
        const row = await this._get("SELECT id, value FROM data_records WHERE entity = ? AND id = ?", [entity, String(id)]);
        return row ? { ...JSON.parse(row.value), id: row.id } : null;
    }

    // One write of an entity with a write hook (#109), together with the additions the hook asked for (ctx.data.add): all of it, or
    // nothing. write: { action: 'create' | 'update' | 'delete', entity, id, record, expect }; `expect` is the JSON of the record that
    // the hook was given as the one before. adds: [{ entity, id, field, amount, min }], done in this order. now: the time of the
    // write. Resolves { id }, or { refused: 'duplicate' | 'changed' | 'add' | 'notNumber', at (of adds) }.
    async writeTogether(write, adds, now) {
        const { action, entity, record } = write;
        // Before the transaction: syncing has transactions of its own, and they are queued behind this one
        for (const name of new Set([entity, ...adds.map(a => a.entity)])) await this.syncSeed(name);
        const refuse = (refused, at) => { throw Object.assign(new Error(refused), { refusal: { refused, at } }); };
        const rowOf = async (name, id) => {
            const row = await this._get("SELECT id, value FROM data_records WHERE entity = ? AND id = ?", [name, String(id)]);
            return row ? { id: row.id, value: JSON.parse(row.value) } : null;
        };
        try {
            return await this._tx(async () => {
                let id = write.id;
                if (action === 'create') {
                    if (id === undefined || id === null || id === '') id = newId();
                    if (await rowOf(entity, id)) refuse('duplicate');
                } else {
                    const stored = await rowOf(entity, id);
                    if (!stored || JSON.stringify({ ...stored.value, id: stored.id }) !== write.expect) refuse('changed');
                }
                for (const [at, { entity: name, id: target, field, amount, min }] of adds.entries()) {
                    const stored = await rowOf(name, target);
                    if (!stored) refuse('add', at);
                    const value = Object.prototype.hasOwnProperty.call(stored.value, field) ? stored.value[field] : undefined;
                    if (typeof value !== 'number' || !Number.isFinite(value + amount)) refuse('notNumber', at);
                    if (min !== undefined && value + amount < min) refuse('add', at);
                    await this._put(name, stored.id, { ...stored.value, [field]: value + amount, _updated_at: now });
                    await this._markChanged(name);
                }
                if (action === 'delete') await this._run("DELETE FROM data_records WHERE entity = ? AND id = ?", [entity, String(id)]);
                else id = (await this._put(entity, id, record)).id;
                await this._markChanged(entity);
                return { id };
            });
        } catch (e) {
            if (e.refusal) return e.refusal;
            throw e;
        }
    }

    async exists(entity, id) {
        await this.syncSeed(entity);
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));
            this.db.get("SELECT 1 AS x FROM data_records WHERE entity = ? AND id = ? LIMIT 1", [entity, String(id)], (err, row) => {
                if (err) reject(err);
                else resolve(!!row);
            });
        });
    }

    // One-record data (#149): the id of the only record is '__default__' (the id given to an object written without one; a
    // form or the legacy kv_store may have made it too) and the record has a field besides the id and the times Bracify
    // adds (#122). Decided by the record, so a file that is {}, broken or gone does not matter; a file that is a list does.
    async singleId(entity) {
        if (!this.seedsEnabled(entity)) return null;
        await this.syncSeed(entity);
        const rows = await this._all("SELECT id, value FROM data_records WHERE entity = ? LIMIT 2", [entity]);
        if (rows.length !== 1 || String(rows[0].id) !== '__default__') return null;
        const file = this._readFile(entity);
        if (file && Array.isArray(file.data)) return null;
        let value;
        try { value = JSON.parse(rows[0].value); } catch (e) { return null; }
        return isRecord(value) && Object.keys(value).some(k => k !== 'id' && !RECORD_META.includes(k)) ? '__default__' : null;
    }

    // A Data API delete: marks the data as changed only when records were deleted
    async remove(entity, filters = {}) {
        await this.syncSeed(entity);
        await this._tx(async () => {
            if ((await this._delete(entity, filters)) > 0) await this._markChanged(entity);
        });
    }

    // Inside a transaction: resolves the number of records deleted
    async _delete(entity, filters = {}) {
        if (!this.db) throw new Error('No DB connected');
        let sql = "DELETE FROM data_records WHERE entity = ?";
        const params = [entity];
        // Skip reserved query params (as find does) and refuse to wipe the whole entity without a data filter
        const dataFilters = Object.entries(filters || {}).filter(([key]) => !['_limit', '_offset', '_sort', '_order', '_fields'].includes(key));
        if (dataFilters.length === 0) throw new Error('remove requires at least one filter');
        for (const [key, val] of dataFilters) {
            sql += buildFilter(key, val, params, false);
        }
        return this._change(sql, params);
    }

    // System Config Methods
    async getConfig(name) {
        return new Promise((resolve, reject) => {
            if (!this.db) return resolve(null);
            this.db.get("SELECT value FROM config WHERE name = ?", [name], (err, row) => {
                if (err) reject(err);
                else resolve(row ? JSON.parse(row.value) : null);
            });
        });
    }

    async saveConfig(name, value) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));
            this.db.run("INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)", [name, JSON.stringify(value)], (err) => {
                if (err) reject(err);
                else resolve();
            });
        });
    }
}

module.exports = SQLiteAdapter;

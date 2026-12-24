const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const BaseAdapter = require('./base.cjs');

// --- Filter building (Data API: `key=val`, `key:ne|gt|gte|lt|lte=val`) ---
const OPERATORS = { ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' };

// Text form of a JSON field, comparable with a query-string value: numbers become
// '2' / '1.5', booleans 'true' / 'false' (same as String(item[key]) in the CSR filter).
const TEXT_EXPR = "CASE json_type(value, ?) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(json_extract(value, ?) AS TEXT) END";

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

    const path = `$.${key}`;
    if (op === '=') {
        if (allowWildcard && val.includes("*")) {
            params.push(path, path, val.replace(/\*/g, '%'));
            return ` AND ${TEXT_EXPR} LIKE ?`;
        }
        params.push(path, path, val);
        return ` AND ${TEXT_EXPR} = ?`;
    }
    if (op === 'ne') {
        params.push(path, path, val);
        return ` AND ${TEXT_EXPR} IS NOT ?`;
    }
    // Ordered comparison: numeric when the value is a number (numeric strings from form posts included), otherwise text.
    if (val.trim() !== '' && isFinite(Number(val))) {
        params.push(path, path, path, path, Number(val));
        return ` AND (json_type(value, ?) IN ('integer', 'real') OR (json_type(value, ?) = 'text' AND trim(json_extract(value, ?)) GLOB '[-0-9.]*')) AND CAST(json_extract(value, ?) AS REAL) ${OPERATORS[op]} ?`;
    }
    params.push(path, path, val);
    return ` AND ${TEXT_EXPR} ${OPERATORS[op]} ?`;
}

class SQLiteAdapter extends BaseAdapter {
    constructor(options = {}) {
        super(options);
        this.db = null;
        this.sqlite3 = options.sqlite3;
        if (this.sqlite3 && this.sqlite3.verbose) this.sqlite3 = this.sqlite3.verbose();
        this.projectPath = options.projectPath;
    }

    async init() {
        if (this.db) await this.close();
        if (!this.sqlite3) throw new Error('sqlite3 driver not provided to SQLiteAdapter');

        const dbPath = this.options.storage || path.join(this.projectPath, '_sys', 'data.db');
        const dbDir = path.dirname(dbPath);
        if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

        await new Promise((resolve, reject) => {
            this.db = new this.sqlite3.Database(dbPath, (err) => err ? reject(err) : resolve());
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

        // Migrate from legacy kv_store if exists
        const legacy = await get("SELECT name FROM sqlite_master WHERE type='table' AND name='kv_store'");
        if (legacy) {
            await run(`INSERT OR IGNORE INTO data_records (entity, id, value)
                    SELECT name, '__default__', data FROM kv_store`);
        }

        await this._syncAllSeeds();

        console.log(`[DB-SQLite] Connected and initialized: ${dbPath}`);
    }

    // --- Data files (_sys/data/<entity>.json) kept in step with the database (#148, docs/ja/data-api.md "データのファイル") ---
    // config `seed:<entity>` = { hash, changed }: the sha256 of the file as last imported or written (null when unknown),
    // and whether the data was written through the Data API since then. A file whose hash differs from the recorded one
    // replaces the entity's data when `changed` is false; otherwise the two disagree and neither is touched until Studio
    // resolves it (importSeedFile / writeSeedFile). The legacy `seed_imported:<entity>` marker (one import, never again)
    // is migrated by comparing the file with the data.

    seedsEnabled() {
        return this.options.seeds !== false && !!this.projectPath;
    }

    seedPath(entity) {
        return path.join(this.projectPath, '_sys', 'data', `${entity}.json`);
    }

    _run(sql, params = []) {
        return new Promise((res, rej) => this.db.run(sql, params, (e) => e ? rej(e) : res()));
    }

    _get(sql, params = []) {
        return new Promise((res, rej) => this.db.get(sql, params, (e, row) => e ? rej(e) : res(row)));
    }

    _all(sql, params = []) {
        return new Promise((res, rej) => this.db.all(sql, params, (e, rows) => e ? rej(e) : res(rows)));
    }

    async _state(entity) {
        const row = await this._get("SELECT value FROM config WHERE name = ?", [`seed:${entity}`]);
        if (!row) return null;
        try { const v = JSON.parse(row.value); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
    }

    async _setState(entity, state) {
        await this._run("INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)", [`seed:${entity}`, JSON.stringify(state)]);
        await this._run("DELETE FROM config WHERE name = ?", [`seed_imported:${entity}`]);
    }

    // The file as { content, hash, data } (data undefined when it is not valid JSON), or null when there is none
    _readFile(entity) {
        let content;
        try { content = fs.readFileSync(this.seedPath(entity), 'utf-8'); } catch (e) { return null; }
        const hash = crypto.createHash('sha256').update(content).digest('hex');
        let data;
        try { data = JSON.parse(content); } catch (e) { data = undefined; }
        if (data !== undefined && !(Array.isArray(data) || (data && typeof data === 'object'))) data = undefined;
        return { content, hash, data };
    }

    // The records a file stands for: [{ id, json }] (an array item without an id gets a new one; an object is one record)
    _recordsOf(data, content) {
        if (Array.isArray(data)) {
            return data.filter(item => item && typeof item === 'object' && !Array.isArray(item))
                .map(item => ({ id: item.id !== undefined && item.id !== null && item.id !== '' ? String(item.id) : Math.random().toString(36).substring(2, 15), json: JSON.stringify(item) }));
        }
        return [{ id: data.id !== undefined && data.id !== null && data.id !== '' ? String(data.id) : '__default__', json: content }];
    }

    // Replaces the entity's records with the file's, and records the file's hash, in one transaction
    async _replaceWithFile(entity, file) {
        const records = this._recordsOf(file.data, file.content);
        await this._run("BEGIN IMMEDIATE");
        try {
            await this._run("DELETE FROM data_records WHERE entity = ?", [entity]);
            for (const r of records) await this._run("INSERT OR REPLACE INTO data_records (entity, id, value) VALUES (?, ?, ?)", [entity, r.id, r.json]);
            await this._setState(entity, { hash: file.hash, changed: false });
            await this._run("COMMIT");
        } catch (e) {
            await this._run("ROLLBACK").catch(() => { });
            throw e;
        }
    }

    // Order-insensitive comparison of the data with the file, ids left out (a seed item without an id got a random one)
    async _sameAsFile(entity, data) {
        const canon = (v) => {
            if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
            if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => k !== 'id').sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
            return JSON.stringify(v);
        };
        const fileItems = (Array.isArray(data) ? data : [data]).filter(i => i && typeof i === 'object').map(canon).sort();
        const rows = await this._all("SELECT value FROM data_records WHERE entity = ?", [entity]);
        const dbItems = rows.map(r => { try { return canon(JSON.parse(r.value)); } catch (e) { return r.value; } }).sort();
        return fileItems.length === dbItems.length && fileItems.every((v, i) => v === dbItems[i]);
    }

    // Brings the entity in step with its file (cheap when the file did not change since the last look in this process)
    async syncSeed(entity) {
        if (!this.db || !this.seedsEnabled() || typeof entity !== 'string' || !/^[A-Za-z0-9_-]+$/.test(entity)) return;
        let st;
        try { st = fs.statSync(this.seedPath(entity)); } catch (e) { return; }
        if (!st.isFile()) return;
        const key = `${st.mtimeMs}:${st.size}:${st.ino}`;
        if (!this.seedSeen) this.seedSeen = new Map();
        if (this.seedSeen.get(entity) === key) return;
        if (!this.seedLocks) this.seedLocks = new Map();
        const prev = this.seedLocks.get(entity) || Promise.resolve();
        const job = prev.then(() => this._syncSeed(entity, key)).catch((e) => console.error(`[DB-SQLite] Failed to read _sys/data/${entity}.json: ${e.message}`));
        this.seedLocks.set(entity, job);
        await job;
    }

    async _syncSeed(entity, key) {
        if (this.seedSeen.get(entity) === key) return;
        const file = this._readFile(entity);
        if (!file) return;
        const state = await this._state(entity);
        if (state && state.hash === file.hash) { this.seedSeen.set(entity, key); return; }
        if (file.data === undefined) {
            console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json is not valid JSON; the data in data.db is used as it is.`);
            this.seedSeen.set(entity, key);
            return;
        }
        if (!state) {
            const legacy = await this._get("SELECT 1 AS x FROM config WHERE name = ?", [`seed_imported:${entity}`]);
            const hasRows = await this._get("SELECT 1 AS x FROM data_records WHERE entity = ? LIMIT 1", [entity]);
            if (!legacy && !hasRows) await this._replaceWithFile(entity, file);
            else if (await this._sameAsFile(entity, file.data)) await this._setState(entity, { hash: file.hash, changed: false });
            else {
                await this._setState(entity, { hash: null, changed: true });
                console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json and the data in data.db disagree; the data in data.db is used. Choose which to keep on the entity's screen in Studio.`);
            }
        } else if (!state.changed) {
            await this._replaceWithFile(entity, file);
        } else {
            console.warn(`[DB-SQLite] WARNING: _sys/data/${entity}.json changed, but the data was also written here (forms or the Data API); the data in data.db is used. Choose which to keep on the entity's screen in Studio.`);
        }
        this.seedSeen.set(entity, key);
    }

    // After a Data API write: the data no longer matches the file it came from
    async _markChanged(entity) {
        if (!this.seedsEnabled()) return;
        const state = await this._state(entity);
        if (state) {
            if (!state.changed) await this._setState(entity, { ...state, changed: true });
        } else if (fs.existsSync(this.seedPath(entity))) {
            await this._setState(entity, { hash: null, changed: true });
        }
    }

    // { file, conflict, fileCount, dataCount, removed } for Studio (the file as it is now)
    async seedState(entity) {
        await this.syncSeed(entity);
        const file = this.seedsEnabled() ? this._readFile(entity) : null;
        const dataRows = await this._all("SELECT id FROM data_records WHERE entity = ?", [entity]);
        if (!file) return { file: false, conflict: false, fileCount: 0, dataCount: dataRows.length, removed: 0 };
        const state = await this._state(entity);
        const conflict = !!(state && state.changed && state.hash !== file.hash);
        let fileCount = 0, removed = 0;
        if (file.data !== undefined) {
            const records = this._recordsOf(file.data, file.content);
            fileCount = records.length;
            const ids = new Set(records.map(r => r.id));
            removed = dataRows.filter(r => !ids.has(r.id)).length;
        }
        return { file: true, conflict, invalid: file.data === undefined, fileCount, dataCount: dataRows.length, removed };
    }

    // "Use the file": the data becomes the file's content
    async importSeedFile(entity) {
        const file = this._readFile(entity);
        if (!file) throw new Error(`No data file for ${entity}`);
        if (file.data === undefined) throw new Error(`_sys/data/${entity}.json is not valid JSON`);
        await this._replaceWithFile(entity, file);
        if (this.seedSeen) this.seedSeen.delete(entity);
        return true;
    }

    // "Save to the file" (and Studio's write-back): all the entity's records, as an object when the file was one
    // record written as an object, else as an array with ids; written through a temporary file
    async writeSeedFile(entity) {
        if (!this.seedsEnabled()) return false;
        const target = this.seedPath(entity);
        const current = this._readFile(entity);
        const rows = await this._all("SELECT id, value FROM data_records WHERE entity = ? ORDER BY rowid", [entity]);
        const records = rows.map(r => { let v = {}; try { v = JSON.parse(r.value); } catch (e) { /* keep empty */ } const { id, ...rest } = v || {}; return { id: r.id, ...rest }; });
        let doc;
        if (current && current.data && !Array.isArray(current.data) && records.length === 1) {
            const { id, ...rest } = records[0];
            doc = id === '__default__' ? rest : { id, ...rest };
        } else {
            doc = records;
        }
        const content = JSON.stringify(doc, null, 2) + '\n';
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, content, 'utf-8');
        fs.renameSync(tmp, target);
        await this._setState(entity, { hash: crypto.createHash('sha256').update(content).digest('hex'), changed: false });
        if (this.seedSeen) this.seedSeen.delete(entity);
        return true;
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
    parseQuery(entity, filters) {
        const q = { limit: null, offset: null, sort: null, order: 'ASC', fields: null, sql: "WHERE entity = ?", params: [entity] };
        const dataFilters = {};
        for (const [key, val] of Object.entries(filters)) {
            // An empty/unresolved `id` filter matches nothing (never "ignored", which would return the first record).
            if (key === 'id' && isBlankIdFilter(val)) return null;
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
            q.sql += buildFilter(key, val, q.params);
        }
        return q;
    }

    async find(entity, filters = {}) {
        await this.syncSeed(entity);
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));

            const q = this.parseQuery(entity, filters);
            if (!q) return resolve([]);

            let sql = "SELECT id, value FROM data_records " + q.sql;
            const params = q.params;
            const { limit, offset, sort, order } = q;

            if (sort) {
                if (sort === 'id' || sort === 'entity') {
                    sql += ` ORDER BY ${sort} ${order}`;
                } else {
                    sql += ` ORDER BY json_extract(value, ?) ${order}`;
                    params.push(`$.${sort}`);
                }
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
    async count(entity, filters = {}) {
        await this.syncSeed(entity);
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));
            const q = this.parseQuery(entity, filters);
            if (!q) return resolve(0);
            this.db.get("SELECT COUNT(*) AS n FROM data_records " + q.sql, q.params, (err, row) => {
                if (err) reject(err);
                else resolve(row ? row.n : 0);
            });
        });
    }

    async save(entity, id, data) {
        await this.syncSeed(entity);
        const savedId = await this._save(entity, id, data);
        await this._markChanged(entity);
        return savedId;
    }

    async _save(entity, id, data) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));
            const body = data || {};
            const recordId = id || body.id || Date.now().toString(36) + Math.random().toString(36).substr(2, 4);
            const json = JSON.stringify(body);

            this.db.run("INSERT OR REPLACE INTO data_records (entity, id, value) VALUES (?, ?, ?)", [entity, recordId, json], (err) => {
                if (err) reject(err);
                else resolve(recordId);
            });
        });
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

    async remove(entity, filters = {}) {
        await this.syncSeed(entity);
        await this._remove(entity, filters);
        await this._markChanged(entity);
    }

    async _remove(entity, filters = {}) {
        return new Promise((resolve, reject) => {
            if (!this.db) return reject(new Error('No DB connected'));
            let sql = "DELETE FROM data_records WHERE entity = ?";
            let params = [entity];
            // Skip reserved query params (as find does) and refuse to wipe the whole entity without a data filter
            const dataFilters = Object.entries(filters || {}).filter(([key]) => !['_limit', '_offset', '_sort', '_order', '_fields'].includes(key));
            if (dataFilters.length === 0) return reject(new Error('remove requires at least one filter'));
            for (const [key, val] of dataFilters) {
                sql += buildFilter(key, val, params, false);
            }
            this.db.run(sql, params, (err) => {
                if (err) reject(err);
                else resolve();
            });
        });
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

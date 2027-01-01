const path = require('path');
const fs = require('fs');
const SQLiteAdapter = require('./drivers/sqlite.cjs');
const { searchOf, hasSearchKey } = require('../../lib/engine.cjs');
const { isValidEntityName } = require('../schema-scanner.cjs');

// The drivers that come with Bracify: the only values of a route's `engine` that are used
const DRIVERS = new Map([['sqlite', SQLiteAdapter]]);

let sqlite3Driver = null;

const setDriver = (driver) => {
    sqlite3Driver = driver;
};
const hasDriver = () => !!sqlite3Driver;
const getDriver = () => sqlite3Driver;

/**
 * A DB manager bound to one project (project DB + routing config + routed adapters).
 * The module-level exports operate on a default singleton (the server's current project).
 * openProject() creates an independent instance for another project (Studio data manager).
 */
class DbManager {
    constructor() {
        this.projectDB = null;
        this.adapters = {}; // Cache of initialized adapters
        this.config = []; // Config entries: { target_entity, engine, option }
    }

    async loadConfig() {
        this.config = [];

        // 1. Try DB config table ('db')
        try {
            const dbConfig = await this.projectDB.getConfig('db');
            if (dbConfig && Array.isArray(dbConfig)) {
                console.log('[DB-Manager] Loading config from DB (config table)');
                this.config = dbConfig;
            }
        } catch (e) {
            // Table/Record might not exist
        }

        // Process env vars in config
        const processOption = (opt) => {
            if (!opt || typeof opt !== 'object') return opt;
            const newOpt = { ...opt };
            for (const [k, v] of Object.entries(newOpt)) {
                if (typeof v === 'string') {
                    newOpt[k] = v.replace(/\$\{(.+?)\}/g, (match, name) => process.env[name] || match);
                } else if (typeof v === 'object') {
                    newOpt[k] = processOption(v);
                }
            }
            return newOpt;
        };

        this.config = this.config.map(c => ({
            ...c,
            option: processOption(c.option)
        }));
    }

    // The route of an entity (null: the built-in database). Priority: 1. exact match, 2. longest pattern match
    // (wildcard *), 3. definition order.
    routeFor(entity) {
        let bestRoute = null;
        let maxPatternLength = -1;

        for (let i = 0; i < this.config.length; i++) {
            const route = this.config[i];
            const pattern = route.target_entity;
            if (typeof pattern !== 'string') continue;

            if (pattern === entity) {
                // Exact match - highest priority
                bestRoute = route;
                break;
            }

            if (pattern.includes('*')) {
                const regexStr = '^' + pattern.replace(/\*/g, '.*') + '$';
                const regex = new RegExp(regexStr);
                if (regex.test(entity)) {
                    const patternLength = pattern.replace(/\*/g, '').length;
                    // Ties: the route defined earlier wins (we iterate forward)
                    if (patternLength > maxPatternLength) {
                        maxPatternLength = patternLength;
                        bestRoute = route;
                    }
                }
            }
        }
        // A sqlite route with no storage of its own is the built-in database
        if (bestRoute && bestRoute.engine === 'sqlite' && !bestRoute.option?.storage) return null;
        return bestRoute;
    }

    // Whether the database an entity is routed to could not be opened, so that the built-in one answered instead (#127). For an
    // entity that was just read: a database not used yet counts as not opened.
    routeFailed(entity) {
        const route = this.routeFor(entity);
        return !!route && !this.adapters[JSON.stringify(route)];
    }

    async getAdapterForEntity(entity) {
        const projectDB = this.projectDB;
        if (!projectDB) throw new Error('DB not initialized');

        // Security: Block invalid entity names
        if (!/^[a-zA-Z0-9_-]+$/.test(entity)) {
            throw new Error(`Invalid entity name: ${entity}`);
        }

        const route = this.routeFor(entity);

        // Default to projectDB if no route
        if (!route) {
            return projectDB;
        }

        // Handle routed engines (MySQL, PostgreSQL, or different SQLite files)
        const key = JSON.stringify(route);
        if (!this.adapters[key]) {
            try {
                const DriverClass = DRIVERS.get(route.engine);
                if (!DriverClass) throw new Error('not one of the drivers that come with Bracify');

                const adapterOpts = {
                    sqlite3: sqlite3Driver,
                    projectPath: projectDB.projectPath,
                    ...route.option,
                    // Data files (_sys/data/*.json) belong to the built-in database only (#148)
                    seeds: false
                };
                const adapter = new DriverClass(adapterOpts);
                await adapter.init();
                this.adapters[key] = adapter;
            } catch (e) {
                console.error(`[DB-Manager] Failed to load driver for ${route.engine}:`, e.message);
                return projectDB;
            }
        }
        return this.adapters[key];
    }

    // options.dataDir (BRACIFY_DATA_DIR): folder for data.db instead of <project>/_sys; seeds and settings stay in the project.
    // options.storage: the database file itself (':memory:' for one that is never written to disk; the CLI build)
    // options.seeds === false: the data files are not read (Studio's own database: they would bring back an old project list)
    async init(projectPath, options = {}) {
        await this.close();

        // Initialize Project DB (Permanent SQLite anchor)
        const adapterOpts = { sqlite3: sqlite3Driver, projectPath };
        if (options && options.storage) adapterOpts.storage = options.storage;
        else if (options && options.dataDir) adapterOpts.storage = path.join(path.resolve(options.dataDir), 'data.db');
        // The data files are synced only once the routes are known: a routed entity never imports its file (#148)
        if (options && options.seeds === false) adapterOpts.seeds = false;
        this.projectDB = new SQLiteAdapter({ ...adapterOpts, syncSeedsOnInit: false });
        this.projectDB.seedFilter = (entity) => !this.routeFor(entity);
        await this.projectDB.init();

        // Load dynamic configuration
        await this.loadConfig();
        await this.projectDB._syncAllSeeds();
    }

    // fn(adapter) inside one transaction of the built-in database (Studio's import of an earlier project list, #129)
    transaction(fn) {
        return this.projectDB._tx(() => fn(this.projectDB));
    }

    // Throws when the built-in database is damaged: opening it succeeds while only pages that were not read are broken
    async quickCheck() {
        const rows = await this.projectDB._all('PRAGMA quick_check');
        const result = rows.map(r => Object.values(r)[0]);
        if (result.length !== 1 || result[0] !== 'ok') throw Object.assign(new Error(`Damaged database: ${result.slice(0, 3).join('; ')}`), { code: 'SQLITE_CORRUPT' });
    }

    async close() {
        if (this.projectDB) await this.projectDB.close();
        this.projectDB = null;
        for (const adapter of Object.values(this.adapters)) {
            await adapter.close();
        }
        // Clear cache
        for (const k of Object.keys(this.adapters)) delete this.adapters[k];
    }

    // A number that changes when another process wrote to the built-in database (#132); null when it cannot be told
    async dataVersion() {
        try { return await this.projectDB.dataVersion(); } catch (e) { return null; }
    }

    async list() {
        return this.projectDB.list();
    }

    // Keyword search (#125) with a driver that does not have it: refused, never ignored (that would give every record)
    checkSearch(adapter, entity, filters) {
        if (adapter.supportsSearch || !filters) return filters;
        if (searchOf(filters)) throw new Error(`Keyword search (_q) is not supported by the database of "${entity}"`);
        const { _q, _q_in, ...rest } = filters;
        return rest;
    }

    // Records of one member (options.creator, #113) from a driver that cannot tell them: none, never all of them
    canTellCreator(adapter, entity) {
        if (adapter.supportsCreator) return true;
        console.warn(`[DB-Manager] The database of "${entity}" cannot tell who made a record, so only the administrator gets this data and can change it`);
        return false;
    }

    // Whether the records of an entity can have a creator
    async supportsCreator(entity) {
        return this.canTellCreator(await this.getAdapterForEntity(entity), entity);
    }

    async find(entity, filters, options) {
        const adapter = await this.getAdapterForEntity(entity);
        if (options && options.creator !== undefined && !this.canTellCreator(adapter, entity)) return [];
        return adapter.find(entity, this.checkSearch(adapter, entity, filters), options);
    }

    async count(entity, filters, options) {
        const adapter = await this.getAdapterForEntity(entity);
        if (options && options.creator !== undefined && !this.canTellCreator(adapter, entity)) return 0;
        return adapter.count(entity, this.checkSearch(adapter, entity, filters), options);
    }

    async save(entity, id, data) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter.save(entity, id, data);
    }

    // Changes / deletes one record of the member `creator` (see the SQLite driver); false when there is none
    async updateOwn(entity, id, creator, change) {
        const adapter = await this.getAdapterForEntity(entity);
        return this.canTellCreator(adapter, entity) && adapter.updateOwn(entity, id, creator, change);
    }

    async removeOwn(entity, id, creator) {
        const adapter = await this.getAdapterForEntity(entity);
        return this.canTellCreator(adapter, entity) && adapter.removeOwn(entity, id, creator);
    }

    // For the project's own code (#109): the record with exactly this id, or null
    async read(entity, id) {
        return (await this.getAdapterForEntity(entity)).read(entity, id);
    }

    // A write with a hook and its additions as one operation (see the SQLite driver): the built-in database only
    async writeTogether(write, adds, now) {
        if (![write.entity, ...adds.map(a => a.entity)].every(e => this.isBuiltIn(e))) throw new Error('Not in the built-in database');
        return this.projectDB.writeTogether(write, adds, now);
    }

    async exists(entity, id) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter.exists(entity, id);
    }

    // One-record data (#149): only for entities stored in the built-in SQLite; null for routed ones
    async singleId(entity) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter === this.projectDB ? adapter.singleId(entity) : null;
    }

    // Never by a search (#125): without its `_q` a delete would reach more records
    async remove(entity, filters) {
        if (hasSearchKey(filters)) throw new Error('Records cannot be deleted by a search (_q)');
        const adapter = await this.getAdapterForEntity(entity);
        return adapter.remove(entity, filters);
    }

    // Data files (#148): only for entities stored in the built-in SQLite; null / false for routed ones
    async seedState(entity) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter === this.projectDB ? adapter.seedState(entity) : null;
    }

    async writeSeedFile(entity) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter === this.projectDB ? adapter.writeSeedFile(entity) : { written: false };
    }

    async importSeedFile(entity, expect) {
        const adapter = await this.getAdapterForEntity(entity);
        return adapter === this.projectDB ? adapter.importSeedFile(entity, expect) : false;
    }

    // Studio's edits: written to the data file too when it is in step (#148); { id, written, unwritable, raced, error }
    async studioSave(entity, id, data, options) {
        const adapter = await this.getAdapterForEntity(entity);
        if (adapter === this.projectDB) return adapter.studioSave(entity, id, data, options);
        return { id: await adapter.save(entity, id, data), written: false };
    }

    async studioRemove(entity, filters, options) {
        if (hasSearchKey(filters)) throw new Error('Records cannot be deleted by a search (_q)');
        const adapter = await this.getAdapterForEntity(entity);
        if (adapter === this.projectDB) return adapter.studioRemove(entity, filters, options);
        await adapter.remove(entity, filters);
        return { written: false };
    }

    // --- Import, backup and restore (#131): the records in the built-in database only ---
    isBuiltIn(entity) {
        return !this.routeFor(entity);
    }

    // [{ id, value }] in the order of the data, with the fingerprint that importRecords expects
    async rawRecords(entity) {
        await this.projectDB.syncSeed(entity);
        const rows = await this.projectDB._rows(entity);
        return { rows, hash: this.projectDB._rowsHash(rows) };
    }

    async importRecords(entity, records, options) {
        if (!this.isBuiltIn(entity)) throw new Error('Not in the built-in database');
        return this.projectDB.importRecords(entity, records, options);
    }

    // The entities a backup holds: read by some screen, and not routed to another database
    async fingerprints() {
        return this.projectDB.fingerprints((entity) => isValidEntityName(entity) && this.isBuiltIn(entity));
    }

    async copyTo(file, info) {
        return this.projectDB.copyTo(file, info, (entity) => isValidEntityName(entity) && this.isBuiltIn(entity));
    }

    async restoreFrom(file, entities, options) {
        if (!entities.every(e => this.isBuiltIn(e))) throw new Error('Not in the built-in database');
        return this.projectDB.restoreFrom(file, entities, options);
    }

    async get(name) {
        const adapter = await this.getAdapterForEntity(name);
        return adapter.get(name);
    }

    async put(name, data) {
        const adapter = await this.getAdapterForEntity(name);
        return adapter.put(name, data);
    }
}

const current = new DbManager();

// Open a separate, independent DB for another project (does not touch the singleton). options as for init().
// The caller must close() it after use.
const openProject = async (projectPath, options = {}) => {
    if (!projectPath || !fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
        throw new Error(`Project path not found: ${projectPath}`);
    }
    const manager = new DbManager();
    try {
        await manager.init(path.resolve(projectPath), options);
    } catch (e) {
        // A file that opened and then turned out to be no database: Windows cannot move it while it is open
        await manager.close().catch(() => { });
        throw e;
    }
    return manager;
};

// An adapter for reading one database file, a backup (#131): open() it, then close() it
const reader = (file) => new SQLiteAdapter({ sqlite3: sqlite3Driver, storage: file, seeds: false });

const init = (projectPath, options) => current.init(projectPath, options);
const close = () => current.close();
const list = () => current.list();
const dataVersion = () => current.dataVersion();
const find = (entity, filters, options) => current.find(entity, filters, options);
const count = (entity, filters, options) => current.count(entity, filters, options);
const save = (entity, id, data) => current.save(entity, id, data);
const supportsCreator = (entity) => current.supportsCreator(entity);
const updateOwn = (entity, id, creator, change) => current.updateOwn(entity, id, creator, change);
const removeOwn = (entity, id, creator) => current.removeOwn(entity, id, creator);
const read = (entity, id) => current.read(entity, id);
const writeTogether = (write, adds, now) => current.writeTogether(write, adds, now);
const isBuiltIn = (entity) => current.isBuiltIn(entity);
const exists = (entity, id) => current.exists(entity, id);
const singleId = (entity) => current.singleId(entity);
const seedState = (entity) => current.seedState(entity);
const routeFailed = (entity) => current.routeFailed(entity);
const remove = (entity, filters) => current.remove(entity, filters);
const get = (name) => current.get(name);
const put = (name, data) => current.put(name, data);
const transaction = (fn) => current.transaction(fn);
const quickCheck = () => current.quickCheck();

module.exports = { setDriver, hasDriver, getDriver, init, close, list, dataVersion, get, put, find, count, save, supportsCreator, updateOwn, removeOwn, read, writeTogether, isBuiltIn, exists, singleId, seedState, routeFailed, remove, openProject, reader, transaction, quickCheck };

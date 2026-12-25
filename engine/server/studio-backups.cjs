// Backups of a project's data (Issue #131, docs/ja/data-transfer.md): <project>/_sys/backups, one SQLite file each. They hold
// passwords and personal data as they are, so they stay where neither the web, nor a publication, an export or Git takes them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db/index.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');
const uploads = require('./uploads.cjs');
const { counted } = require('./transfer-format.cjs');
const Bracify = require('../lib/engine.cjs');
const { isValidEntityName } = require('./schema-scanner.cjs');

const fsp = fs.promises;
const NAME = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(\d{3})-(manual|import|file|restore)-[0-9a-f]{4}\.db$/;
const KINDS = { manual: 'Made by you', import: 'Before an import', file: 'Before using the file', restore: 'Before a restore' };
const VERSION = '1';
// Backups made automatically: the newest ones, and those of the last days, stay
const KEEP = { newest: 20, days: 30 };
const BUSY = 'The data is being used by another program, so nothing was changed. Try again.';
const STALE = 'The data changed after this screen was shown, so nothing was changed. Check the numbers again.';
const UNSURE = 'Something went wrong, and it is not known whether the data was changed. Look at the records before you try again. The data as it was before is under Backups.';
const NO_BACKUP = 'Nothing was changed, because the backup could not be made';

const sizeText = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const isBusy = (e) => !!e && ['SQLITE_BUSY', 'SQLITE_LOCKED'].includes(e.code);
const isDamage = (e) => !!e && ['SQLITE_NOTADB', 'SQLITE_CORRUPT'].includes(e.code);
const noSpace = (e) => !!e && ['ENOSPC', 'EDQUOT', 'SQLITE_FULL'].includes(e.code);
// Why nothing was done when the data file cannot be used (dataFile: see StudioData.withProjectDb). done: 'changed' or 'exported'
const dataFileText = (e, done = 'changed') => `Nothing was ${done}, because ${e.dataFile === 'damaged' ? 'the data file of this project (_sys/data.db) is damaged. Do not delete your backups.' : 'the data of this project (_sys/data.db) cannot be opened right now.'} The Data screen says what you can do.`;
// What the screen says about a failure. other: when nothing was changed, for a reason that is not known
const failureText = (e, other, done) => (e.userSafe ? e.message : e.unsure ? UNSURE : e.dataFile ? dataFileText(e, done) : isBusy(e) ? BUSY : noSpace(e) ? 'There is not enough free space on the disk. Nothing was changed.' : other);
const rowProblem = (row) => Object.assign(new Error('A record that cannot be read'), { row });

// Whether a backup is sound; throws when it is not. db: an adapter that has it attached as `schema`, or opened it as 'main'.
// The file may come from somebody else's folder. Every value is read the way the site reads it: SQLite's own check lets more through.
async function checkBackup(adapter, schema) {
    const result = await adapter._all(`PRAGMA ${schema}.quick_check`);
    if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') throw new Error('Damaged backup');
    await checkTables(adapter, schema);
    if (await adapter._get(`SELECT 1 AS x FROM ${schema}.data_records GROUP BY entity, id HAVING COUNT(*) > 1 LIMIT 1`)) throw new Error('A backup with the same record twice');
    let bad = null;
    await new Promise((resolve, reject) => adapter.db.each(`SELECT entity, id, value, typeof(entity) AS te, typeof(id) AS ti FROM ${schema}.data_records ORDER BY rowid`, (e, row) => {
        // An exception here would end the program
        if (e || bad) { bad = bad || e; return; }
        try {
            if (row.te !== 'text' || row.ti !== 'text' || !isValidEntityName(row.entity)) throw new Error('name');
            JSON.parse(row.value);
        } catch (e2) { bad = rowProblem({ entity: String(row.entity), id: String(row.id) }); }
    }, (e) => (e ? reject(e) : resolve())));
    if (bad) throw bad;
}
async function checkTables(adapter, schema) {
    for (const table of ['data_records', 'backup_info']) {
        const found = await adapter._get(`SELECT type, sql FROM ${schema}.sqlite_master WHERE name = ?`, [table]);
        if (!found || found.type !== 'table' || /^\s*CREATE\s+VIRTUAL/i.test(found.sql)) throw new Error('Not a backup');
    }
    const version = await adapter._get(`SELECT value FROM ${schema}.backup_info WHERE key = 'version'`);
    if (!version || version.value !== VERSION) throw new Error('A backup of another version');
}

const sha256Of = (file) => new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', c => hash.update(c)).on('end', () => resolve(hash.digest('hex')));
});

class StudioBackups {
    constructor(studio) {
        this.studio = studio;
        this.queues = new Map(); // project path -> the last operation
    }

    // Imports, restores and changes of the backups of one project, one after another
    serial(projectPath, fn) {
        const job = (this.queues.get(projectPath) || Promise.resolve()).then(fn, fn);
        const settled = job.catch(() => { }).then(() => { if (this.queues.get(projectPath) === settled) this.queues.delete(projectPath); });
        this.queues.set(projectPath, settled);
        return job;
    }

    dir(projectPath) {
        return path.join(projectPath, '_sys', 'backups');
    }

    // The folder, or null when there is none. A link would take the backups (and their passwords) to another place.
    async folder(projectPath) {
        const dir = this.dir(projectPath);
        const st = await fsp.lstat(dir).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
        if (st && !st.isDirectory()) throw new UserError('_sys/backups in the project is not a folder. Rename or remove it, and try again.');
        return st ? dir : null;
    }

    // fn(adapter) with a backup opened for reading
    async open(file, fn) {
        const adapter = db.reader(file);
        await adapter.open();
        try {
            await adapter._run('PRAGMA trusted_schema = OFF');
            return await fn(adapter);
        } finally { await adapter.close().catch(() => { }); }
    }

    // --- The list ---
    // The names are only those of regular files of the folder: a name that is sent is compared with them, never made into a path.
    async names(projectPath) {
        const dir = await this.folder(projectPath);
        if (!dir) return [];
        const found = [];
        for (const name of (await fsp.readdir(dir)).filter(n => NAME.test(n)).sort().reverse()) {
            const st = await fsp.lstat(path.join(dir, name)).catch(() => null);
            if (st && st.isFile()) found.push({ name, file: path.join(dir, name), size: st.size });
        }
        return found;
    }

    async find(projectPath, name) {
        const found = (await this.names(projectPath)).find(b => b.name === name);
        if (!found) throw new UserError('This backup is not in the list any more.');
        return found;
    }

    // What a backup says about itself: { damaged, kind, label, createdText, entities }
    async about(projectPath, { name, file }) {
        const { timeZone } = settings.effective(projectPath);
        const [, y, mo, d, h, mi, s, ms, kind] = NAME.exec(name);
        const about = { kind, label: KINDS[kind], entities: [], damaged: false, hasRecords: false };
        let created = `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`;
        try {
            await this.open(file, async (a) => {
                await checkTables(a, 'main');
                const info = Object.fromEntries((await a._all('SELECT key, value FROM backup_info')).map(r => [r.key, r.value]));
                if (typeof info.created_at === 'string' && !isNaN(Date.parse(info.created_at))) created = info.created_at;
                const entities = info.entities ? JSON.parse(info.entities) : [];
                if (kind !== 'manual' && Array.isArray(entities)) about.entities = entities.filter(isValidEntityName);
                about.hasRecords = !!(await a._get('SELECT 1 AS x FROM data_records LIMIT 1'));
            });
        } catch (e) { about.damaged = true; }
        about.createdText = Bracify.resolveValue("{value | date: 'yyyy/mm/dd HH:MM:SS'}", { value: created, _sys: { __timeZone: timeZone } });
        return about;
    }

    // backups.json
    async list(projectId) {
        const projectPath = await this.studio.resolveProjectPath(projectId);
        const items = [];
        let total = 0;
        for (const b of await this.names(projectPath)) {
            const about = await this.about(projectPath, b);
            total += b.size;
            items.push({ name: b.name, sizeText: sizeText(b.size), createdText: about.createdText, label: about.label, about: about.entities.join(', '), damaged: about.damaged });
        }
        return { items, isEmpty: !items.length, countText: counted(items.length, 'backup'), totalText: sizeText(total) };
    }

    // Whether there is a backup to go back to when the data is gone. Those made before a restore do not count: somebody who tries the
    // steps of the screen again has made one of the empty data.
    async hasUsable(projectPath) {
        for (const b of await this.names(projectPath)) {
            if (NAME.exec(b.name)[8] === 'restore') continue;
            const about = await this.about(projectPath, b);
            if (!about.damaged && about.hasRecords) return true;
        }
        return false;
    }

    // --- Making one ---
    // The records of the built-in database, copied into a new file that is checked before it gets its name. Throws a UserError with
    // the reason when that is not possible: what was going to follow must not be done then. Resolves the name.
    async create(dbm, projectPath, { kind, entities = [], now = new Date() }) {
        const refuse = (why) => Object.assign(new UserError(kind === 'manual' ? `The backup could not be made: ${why}` : `${NO_BACKUP}: ${why}`), { refused: true });
        let partial = null;
        try {
            const dataFile = path.join(projectPath, '_sys', 'data.db');
            await this.checkSpace(projectPath, dataFile, refuse);
            await fsp.mkdir(this.dir(projectPath), { recursive: true, mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
            const dir = await this.folder(projectPath);
            await this.keepFromGit(path.join(dir, '.gitignore'));
            // What a crash left: one backup is made at a time, so none of these is in use
            for (const n of await fsp.readdir(dir)) if (/^\..*\.partial(?:-journal)?$/.test(n)) await fsp.rm(path.join(dir, n), { force: true });

            const stamp = now.toISOString().replace(/[-:.Z]/g, '').replace('T', '-');
            const name = `${stamp}-${kind}-${crypto.randomBytes(2).toString('hex')}.db`;
            partial = path.join(dir, `.${name}.partial`);
            await (await fsp.open(partial, 'wx', 0o600)).close();
            const info = { version: VERSION, created_at: now.toISOString(), kind, ...(kind === 'manual' ? {} : { entities: JSON.stringify(entities) }) };
            const copied = await dbm.copyTo(partial, info);
            await this.open(partial, async (a) => {
                await checkBackup(a, 'main');
                if ((await a._get('SELECT COUNT(*) AS n FROM data_records')).n !== copied) throw new Error('Not every record was copied');
            });
            const handle = await fsp.open(partial, 'r+');
            try { await handle.sync(); } finally { await handle.close(); }
            await this.rename(partial, path.join(dir, name));
            partial = null;
            return name;
        } catch (e) {
            if (partial) for (const f of [partial, `${partial}-journal`]) await fsp.rm(f, { force: true }).catch(() => { });
            if (e.refused || isDamage(e)) throw e;
            if (e.userSafe) throw refuse(e.message);
            if (e.row) throw refuse(`the record "${e.row.id.slice(0, 100)}" of ${e.row.entity.slice(0, 100)} is damaged in _sys/data.db and cannot be read, so it could not be put back later.`);
            if (noSpace(e)) throw refuse('there is not enough free space on the disk.');
            if (isBusy(e)) throw refuse('the data is being used by another program. Try again.');
            throw refuse('the folder _sys/backups of the project could not be written. Check that you may write to it, and try again.');
        }
    }

    // Git must take none of the backups. A file with something else in it is the user's: it is not changed, and no backup is made.
    async keepFromGit(file) {
        const st = await fsp.lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
        const lines = st && st.isFile() ? (await fsp.readFile(file, 'utf8')).split('\n').map(l => l.replace(/ +$/, '')) : [];
        if (!st || (st.isFile() && lines.every(l => !l.trim()))) return fsp.writeFile(file, '*\n');
        if (!lines.includes('*') || lines.some(l => l.startsWith('!'))) throw new UserError('the file _sys/backups/.gitignore in the project does not keep the backups, which hold passwords and personal data, out of Git. Remove it, and try again.');
    }

    async checkSpace(projectPath, dataFile, refuse) {
        let size = 0, free = Infinity;
        for (const f of [dataFile, `${dataFile}-wal`]) size += await fsp.stat(f).then(s => s.size, () => 0);
        try { const s = await fsp.statfs(projectPath); free = s.bavail * s.bsize; } catch (e) { return; /* not known on this system */ }
        if (free < size * 2) throw refuse('there is not enough free space on the disk.');
    }

    async rename(from, to) {
        for (let attempt = 0; ; attempt++) {
            try { return await fsp.rename(from, to); } catch (e) {
                // Windows: a virus scanner that has the new file open makes the rename fail for a moment
                if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
                await new Promise(r => setTimeout(r, 50 * (attempt + 1)));
            }
        }
    }

    async drop(projectPath, name) {
        await fsp.rm(path.join(this.dir(projectPath), name), { force: true }).catch(() => { });
    }

    // After an operation is done: removes old automatic backups, never those in `keep`. A failure only leaves them there.
    async prune(projectPath, keep, now = new Date()) {
        try {
            const oldest = new Date(now.getTime() - KEEP.days * 86400000).toISOString().replace(/[-:.Z]/g, '').replace('T', '-');
            const automatic = (await this.names(projectPath)).filter(b => NAME.exec(b.name)[8] !== 'manual');
            for (const b of automatic.slice(KEEP.newest)) if (b.name < oldest && !keep.includes(b.name)) await fsp.rm(b.file, { force: true });
        } catch (e) { this.studio.logger('[Studio] Old backups could not be removed'); }
    }

    // fn({ dbm, projectPath, backup }) as one operation of the project; `backup` makes the automatic backup before the data changes, and
    // the old ones go when fn is done. The backup is not needed when nothing was changed: fn resolves false, or fails and that is sure.
    // Any other failure after the backup has `unsure`: the change may be there. Nothing is started while the data file is damaged.
    async guarded(projectId, { kind, entities }, fn) {
        const projectPath = await this.studio.resolveProjectPath(projectId);
        let name = null;
        return this.serial(projectPath, () => this.studio.withProjectDb(projectId, async (dbm) => {
            await dbm.quickCheck();
            const now = this.studio.server.now();
            const backup = async (more = {}) => { name = await this.create(dbm, projectPath, { kind, entities, now, ...more }); };
            const result = await fn({ dbm, projectPath, now, backup }).catch(async (e) => {
                if (name && (e.unchanged || e.userSafe)) { await this.drop(projectPath, name); name = null; }
                else if (name) await this.prune(projectPath, [name], now);
                throw e;
            });
            if (name && result === false) { await this.drop(projectPath, name); name = null; }
            else if (name) await this.prune(projectPath, [name, result && result.used], now);
            return result;
        }).catch(e => { throw name ? Object.assign(e, { unsure: true }) : e; }));
    }

    // --- Restoring ---
    // What a restore would do, and the fingerprint of it
    async inspect(dbm, projectPath, backup) {
        const about = await this.about(projectPath, backup);
        const out = { name: backup.name, createdText: about.createdText, label: about.label, damaged: about.damaged, rows: [], missingFiles: 0, canRestore: false, expect: '' };
        if (out.damaged) return out;
        const now = new Map((await dbm.fingerprints()).map(f => [f.entity, f]));
        const files = new Set();
        try {
            await this.open(backup.file, async (a) => {
                await checkBackup(a, 'main');
                const saved = new Map((await a.fingerprints(() => true)).map(f => [f.entity, f]));
                for (const entity of Array.from(new Set([...now.keys(), ...saved.keys()])).sort()) {
                    const row = { entity, now: now.has(entity) ? now.get(entity).count : 0, after: saved.has(entity) ? saved.get(entity).count : 0, note: '', lost: 0, isExternal: !dbm.isBuiltIn(entity), isSame: false, checked: false };
                    for (const { value } of saved.has(entity) ? await a._rows(entity) : []) for (const id of uploads.collectIds(JSON.parse(value))) files.add(id);
                    row.isSame = !row.isExternal && now.has(entity) && saved.has(entity) && now.get(entity).hash === saved.get(entity).hash;
                    if (!row.isExternal && !row.isSame) {
                        const kept = new Set((saved.has(entity) ? await a._all('SELECT id FROM data_records WHERE entity = ?', [entity]) : []).map(r => r.id));
                        row.lost = (await dbm.rawRecords(entity)).rows.filter(r => !kept.has(String(r.id))).length;
                        row.checked = about.kind === 'manual' ? row.lost === 0 : about.entities.includes(entity);
                    }
                    row.lostText = row.lost ? `${counted(row.lost, 'record')} added since then will be removed` : '';
                    row.canChoose = !row.isExternal && !row.isSame;
                    row.isChecked = row.canChoose && row.checked;
                    row.isUnchecked = row.canChoose && !row.checked;
                    row.onlyNow = row.canChoose && !saved.has(entity);
                    out.rows.push(row);
                }
            });
        } catch (e) {
            if (isBusy(e)) throw e;
            if (isDamage(e)) await dbm.quickCheck(); // the same code when it is the data that is damaged, not the backup
            return { ...out, rows: [], damaged: true };
        }
        const dir = path.join(projectPath, '_sys', 'uploads');
        for (const id of files) if (!(await fsp.stat(path.join(dir, id)).then(s => s.isFile(), () => false))) out.missingFiles++;
        if (out.missingFiles) out.missingFilesText = `${counted(out.missingFiles, 'uploaded file')} that the records of this backup name ${out.missingFiles === 1 ? 'is' : 'are'} not in _sys/uploads any more. A restore does not bring ${out.missingFiles === 1 ? 'it' : 'them'} back.`;
        out.canRestore = out.rows.some(r => r.canChoose);
        out.isSame = !out.canRestore;
        out.expect = crypto.createHash('sha256').update(JSON.stringify([await sha256Of(backup.file), Array.from(now.values())])).digest('hex');
        return out;
    }

    // restore.json
    async describe(projectId, name) {
        return this.studio.withProjectDb(projectId, async (dbm, projectPath) => {
            const found = (await this.names(projectPath)).find(b => b.name === name);
            return found ? { found: true, ...(await this.inspect(dbm, projectPath, found)) } : { found: false };
        });
    }

    async restore(projectId, name, wanted, expect) {
        const result = await this.guarded(projectId, { kind: 'restore' }, async ({ dbm, projectPath, backup }) => {
            const from = await this.find(projectPath, name);
            const shown = await this.inspect(dbm, projectPath, from);
            if (shown.damaged) throw new UserError('This backup is damaged, so it cannot be restored. Nothing was changed.');
            if (!expect || shown.expect !== expect) throw new UserError(STALE);
            const entities = shown.rows.filter(r => r.canChoose && wanted.includes(r.entity)).map(r => r.entity);
            if (!entities.length) throw new UserError('Choose at least one kind of data to restore.');
            const before = JSON.stringify(await dbm.fingerprints());
            await backup({ entities });
            // Attaching a file that is not there would make an empty one
            if (!(await fsp.lstat(from.file)).isFile()) throw new UserError('This backup is not in the list any more.');
            const done = await dbm.restoreFrom(from.file, entities, { check: checkBackup, current: async () => JSON.stringify(await dbm.fingerprints()) === before });
            return done && { used: from.name };
        });
        if (!result) throw new UserError(STALE);
    }

    async remove(projectId, name) {
        const projectPath = await this.studio.resolveProjectPath(projectId);
        await this.serial(projectPath, async () => {
            await this.studio.checkDataFile(projectId);
            const { file } = await this.find(projectPath, name);
            await fsp.rm(file, { maxRetries: 3, retryDelay: 50 }).catch(() => { throw new UserError('The backup could not be deleted (another program may have it open). Try again.'); });
        });
    }

    register(app) {
        const route = (url, what, page, run) => app.post(url, async (req, res) => {
            if (!this.studio.server.checkOrigin(req, res)) return;
            const id = String((req.query || {}).project || ''), body = req.body || {};
            const to = (name, tail) => res.redirect(303, `/data/${name}.html?project=${encodeURIComponent(id)}${tail}`);
            try {
                to('backups', await run(id, body));
            } catch (e) {
                // The message may hold a piece of the data
                this.studio.logger(`[Studio] ${what}: ${e.userSafe ? 'refused' : 'failed'}`);
                const back = page === 'restore' ? `&backup=${encodeURIComponent(String(body.backup || ''))}` : '';
                to(page, `${back}&error=${encodeURIComponent(failureText(e, 'This did not work, and nothing was changed. Try again.'))}`);
            }
        });
        const text = (v) => (typeof v === 'string' ? v : '');
        route('/_sys/studio/backups', 'backup', 'backups', async (id) => {
            const projectPath = await this.studio.resolveProjectPath(id);
            await this.serial(projectPath, () => this.studio.withProjectDb(id, async (dbm) => { await dbm.quickCheck(); await this.create(dbm, projectPath, { kind: 'manual', now: this.studio.server.now() }); }));
            return '&done=created';
        });
        route('/_sys/studio/backups/restore', 'restore', 'restore', async (id, body) => {
            const wanted = body.entity && typeof body.entity === 'object' ? Object.values(body.entity) : [body.entity];
            await this.restore(id, text(body.backup), wanted, text(body.expect));
            return '&done=restored';
        });
        route('/_sys/studio/backups/delete', 'delete backup', 'backups', async (id, body) => {
            await this.remove(id, text(body.backup));
            return '&done=deleted';
        });
    }
}

module.exports = { StudioBackups, failureText, dataFileText, isBusy, isDamage, BUSY, STALE };

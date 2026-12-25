const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const db = require('./db/index.cjs');
const folders = require('./studio-folders.cjs');

// Bringing over the project list of earlier versions (Issue #129, docs/ja/studio.md "プロジェクトの一覧の保存場所"): the
// data.db in the app's own studio folder, and the folders of the Launcher's history.json (a project each, or a Studio
// folder with a data.db of its own). Runs at every start, before the server listens. The originals are only read.
//
// config `studio_import:<source>` = { state, at }: 'done' is never read again, 'failed' was reported to the user once and
// is tried again silently. It is written in the same transaction as the projects of that source, so a source is brought
// over completely or not at all. A single project that is damaged is left out, and `skipped` keeps its id.
// 'partly': all but the projects of `pending` (ids) came over; whether those belong in the list depends on a folder that did
// not answer. They are looked at again at every start.

const KEY = 'studio_import:';
const SIDES = ['-journal', '-wal', '-shm'];
const TEMP = /^import-[0-9a-f]{12}$/;
// The two sample entries earlier versions put in every list
const SAMPLES = { studio: './studio', 'test-project': './test-project' };
const PUBLISH_FIELD = /^publish_/;

const str = (v) => (typeof v === 'string' ? v : '');
const hasTarget = (rec) => !!(rec.publish_host || rec.publish_url);
const publishOf = (rec) => Object.fromEntries(Object.entries(rec).filter(([k]) => PUBLISH_FIELD.test(k)));
const withoutPublish = (rec) => Object.fromEntries(Object.entries(rec).filter(([k]) => !PUBLISH_FIELD.test(k)));
const newId = () => crypto.randomBytes(8).toString('hex');

// Size and time of a file, '' when it is not there
const mark = (file) => { try { const st = fs.statSync(file); return `${st.size}:${st.mtimeMs}`; } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };

// Only the names this module writes: never a recursive delete in the user's home
function dropTemp(dir) {
    for (const f of ['data.db', ...SIDES.map(s => 'data.db' + s)]) try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* not there */ }
    try { fs.rmdirSync(dir); } catch (e) { /* not empty */ }
}

const openCopy = (sqlite3, file) => new Promise((resolve, reject) => {
    const handle = new sqlite3.Database(file, sqlite3.OPEN_READWRITE, (e) => e ? reject(e) : resolve(handle));
});
const all = (handle, sql, params = []) => new Promise((resolve, reject) => handle.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));

// The `projects` records of another data.db: { records, skipped } (skipped: ids of the rows that are not a record). A copy is opened, together with the journal a killed Studio leaves behind:
// SQLite needs to write to finish with that journal, and the original must stay as it is.
async function readProjects(sqlite3, file, dataDir) {
    const temp = path.join(dataDir, `import-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(temp, { mode: 0o700 });
    try {
        const files = [file, ...SIDES.map(s => file + s)];
        const before = files.map(mark);
        files.forEach((f, i) => { if (before[i]) fs.copyFileSync(f, path.join(temp, 'data.db' + (i ? SIDES[i - 1] : ''))); });
        if (files.map(mark).join() !== before.join()) throw new Error('The file changed while it was read (is an earlier Studio running?)');
        const handle = await openCopy(sqlite3, path.join(temp, 'data.db'));
        try {
            const check = await all(handle, 'PRAGMA quick_check');
            if (check.length !== 1 || Object.values(check[0])[0] !== 'ok') throw new Error('The file is damaged');
            if (!(await all(handle, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'data_records'")).length) return { records: [], skipped: [] };
            const rows = await all(handle, "SELECT id, value FROM data_records WHERE entity = 'projects' ORDER BY rowid");
            const records = [], skipped = [];
            for (const r of rows) {
                let value = null;
                try { value = JSON.parse(r.value); } catch (e) { /* damaged */ }
                if (value && typeof value === 'object' && !Array.isArray(value)) records.push({ ...value, id: String(r.id) });
                else skipped.push(String(r.id));
            }
            return { records, skipped };
        } finally { await new Promise((resolve) => handle.close(() => resolve())); }
    } finally { dropTemp(temp); }
}

// Adds the records of one source to the list, in one transaction with its 'done' mark. Returns how many were added.
async function addSource({ source, incoming, skipped, baseDir, studioDir, log }) {
    const locate = async (rec) => {
        const folder = str(rec.path) ? path.resolve(baseDir, rec.path) : '';
        return { rec: { ...rec, path: folder }, path: folder, stat: folder ? await folders.statFolder(folder) : null };
    };
    const own = await folders.look(studioDir);
    const items = [], pending = [];
    for (const raw of incoming) {
        const item = await locate(raw);
        const sample = Object.prototype.hasOwnProperty.call(SAMPLES, raw.id) && SAMPLES[raw.id] === raw.path;
        if (sample && !hasTarget(raw) && !raw.exportDir && (!item.stat || folders.same(item, own))) {
            if (item.stat === undefined) pending.push(raw.id);
            continue;
        }
        item.rec = { ...item.rec, status: 'stopped', pid: '' };
        items.push(item);
    }
    const present = await Promise.all(((await db.find('projects', {})) || []).map(locate));
    const ids = new Set(present.map(p => p.rec.id));

    return db.transaction(async (adapter) => {
        let added = 0;
        const put = (rec) => adapter._put('projects', rec.id, rec);
        const add = async (rec) => { ids.add(rec.id); await put(rec); if (!rec.removed) added++; };
        for (const item of items) {
            const rec = item.rec;
            // The one in the list before a hidden one
            const sameFolder = present.filter(p => folders.same(p, item)).sort((a, b) => !!a.rec.removed - !!b.rec.removed);
            if (sameFolder.length) {
                if (!hasTarget(rec)) continue;
                const twin = sameFolder.find(p => p.rec.id === rec.id);
                const plain = twin && !hasTarget(twin.rec) ? twin : !twin && sameFolder.find(p => !hasTarget(p.rec));
                if (plain) {
                    // The id decides where the published site is on the server, so it comes with the target
                    if (plain !== twin && ids.has(rec.id)) { log(`"${str(rec.name)}" (${item.path}): its id is used by another project, so its server was not brought over`); continue; }
                    const oldId = plain.rec.id;
                    plain.rec = { ...plain.rec, ...publishOf(rec), id: rec.id };
                    if (oldId !== rec.id) { await adapter._delete('projects', { id: oldId }); ids.delete(oldId); ids.add(rec.id); }
                    await put(plain.rec);
                } else if (twin) {
                    if (str(rec.publish_at) > str(twin.rec.publish_at)) { twin.rec = { ...withoutPublish(twin.rec), ...publishOf(rec) }; await put(twin.rec); }
                } else if (ids.has(rec.id)) {
                    log(`"${str(rec.name)}" (${item.path}): its id is used by another project, so its server was not brought over`);
                } else {
                    // Two published sites of one folder: both stay
                    const hidden = sameFolder.find(p => p.rec.removed);
                    const visible = sameFolder.some(p => !p.rec.removed);
                    await add(hidden && !visible ? { ...rec, removed: true, removed_at: hidden.rec.removed_at } : rec);
                }
            } else if (ids.has(rec.id)) {
                if (item.stat === undefined) { pending.push(rec.id); continue; }
                if (!item.stat) { log(`"${str(rec.name)}" (${item.path}) was not brought over: the project has another folder now`); continue; }
                const id = newId();
                log(`"${str(rec.name)}" (${item.path}) was added with a new id: its id is used by another project`);
                await add({ ...withoutPublish(rec), id });
            } else {
                await add(rec);
            }
        }
        if (pending.length) log(`${source}: the folder did not answer, looked at again at the next start: ${pending.join(', ')}`);
        await setState(adapter, source, pending.length ? 'partly' : 'done', { ...(skipped.length ? { skipped } : {}), ...(pending.length ? { pending } : {}) });
        return added;
    });
}

const setState = (adapter, source, state, more = {}) => adapter._run('INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)', [KEY + source, JSON.stringify({ state, at: new Date().toISOString(), ...more })]);

const readStates = async () => {
    const rows = await db.transaction((adapter) => adapter._all("SELECT name, value FROM config WHERE substr(name, 1, ?) = ?", [KEY.length, KEY]));
    return new Map(rows.map(r => { try { return [r.name.slice(KEY.length), JSON.parse(r.value) || {}]; } catch (e) { return [r.name.slice(KEY.length), {}]; } }));
};

const isStudioFolder = (folder) => {
    try { return fs.existsSync(path.join(folder, 'data', 'entity.html')) && fs.readFileSync(path.join(folder, '_parts', 'layout.html'), 'utf8').includes('Bracify Studio'); } catch (e) { return false; }
};

function readHistory(file, log) {
    if (!file) return [];
    let list;
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        if (e.code !== 'ENOENT') log(`The Launcher's history could not be read: ${file}: ${e.message}`);
        return [];
    }
    return Array.isArray(list) ? list.filter(p => typeof p === 'string' && path.isAbsolute(p)).slice(0, 10) : [];
}

// -> { added, late, failed }: failed are the sources that could not be read and that the user was not told about yet;
// late: projects appeared after the first start, which the list screen says once.
// options: sqlite3, studioDir (the app's own studio folder), dataDir, historyFile, baseDir (relative paths), logger
async function importEarlierLists({ sqlite3, studioDir, dataDir, historyFile, baseDir = process.cwd(), logger = () => { } }) {
    const log = (m) => logger(`[Studio] earlier project list: ${m}`);
    for (const name of fs.readdirSync(dataDir)) if (TEMP.test(name)) dropTemp(path.join(dataDir, name));

    const states = await readStates();
    const first = states.size === 0;
    const failed = [];
    let added = 0;
    const seen = new Set();
    const bring = async (source, read) => {
        const { state, pending } = states.get(source) || {};
        if (seen.has(source) || state === 'done') return;
        seen.add(source);
        let records, skipped;
        try { ({ records, skipped = [] } = await read()); } catch (e) {
            // Not a fault of that file
            if (e.code === 'ENOSPC' || e.code === 'EROFS') throw e;
            log(`could not read ${source}: ${e.message}`);
            if (state !== 'failed' && state !== 'partly') failed.push(source);
            return;
        }
        if (state === 'partly') records = records.filter(r => pending.includes(r.id));
        if (skipped.length) log(`${source}: ${skipped.length} damaged project(s) left out, still in that file: ${skipped.join(', ')}`);
        const n = await addSource({ source, incoming: records, skipped, baseDir, studioDir, log });
        log(`${source}: ${n} added`);
        added += n;
    };
    const database = async (folder) => {
        const file = path.join(path.resolve(folder), '_sys', 'data.db');
        let there = true; // a file that cannot even be looked at is reported like one that cannot be read
        try { fs.statSync(file); } catch (e) { there = e.code !== 'ENOENT' && e.code !== 'ENOTDIR'; }
        if (there) await bring(file, () => readProjects(sqlite3, file, dataDir));
    };

    const home = await folders.lineage(os.homedir());
    await database(studioDir);
    for (const folder of readHistory(historyFile, log)) {
        const source = path.resolve(folder);
        if ((states.get(source) || {}).state === 'done') continue;
        // On a disk that is not connected, perhaps: looked at again at the next start
        const here = await folders.look(source);
        if (!here.stat) continue;
        if (folders.isDisk(source) || home.some(h => folders.same(h, here))) {
            log(`${source} was not brought over: it is a whole disk or the home folder, not the folder of one site`);
            await bring(source, async () => ({ records: [] }));
        } else if (isStudioFolder(source)) await database(source);
        else await bring(source, async () => ({ records: [{ id: newId(), name: path.basename(source) || source, path: source, port: '' }] }));
    }
    return { added, late: added > 0 && !first, failed };
}

// "Start without it": the next starts try again without asking
const skipSources = (sources) => db.transaction(async (adapter) => { for (const s of sources) await setState(adapter, s, 'failed'); });

// "Start with a new list": the damaged file is kept under another name. Returns that name.
function setAsideDatabase(dataDir, now = new Date()) {
    const file = path.join(dataDir, 'data.db');
    const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    let kept = `${file}.broken-${stamp}`;
    for (let i = 2; fs.existsSync(kept); i++) kept = `${file}.broken-${stamp}-${i}`;
    fs.renameSync(file, kept);
    for (const s of SIDES) if (fs.existsSync(file + s)) fs.renameSync(file + s, kept + s);
    return kept;
}

module.exports = { importEarlierLists, skipSources, setAsideDatabase };

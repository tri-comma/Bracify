// A Studio server with a project, for the tests of export, import and backups (#131)
const fs = require('fs');
const path = require('path');
const { startStudioServer, registerProject, tempDir } = require('./studio.cjs');
const db = require('../../server/db/index.cjs');

const FORM = (entity, inputs) => `<!DOCTYPE html><html><body><form method="POST" action="/_sys/data/${entity}.json">${inputs}</form></body></html>`;

// Starts Studio. logs: every line it logs, the console's too (from now on, until stop()).
async function startStudio() {
    const logs = [];
    const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    for (const k of Object.keys(real)) console[k] = (...a) => { logs.push(a.map(String).join(' ')); };
    const studio = await startStudioServer({ log: (line) => logs.push(String(line)) });
    let n = 0, clock = null;
    studio.server.now = () => new Date(clock === null ? Date.now() : clock);

    // files: { 'a.html': text }; records: { entity: [{ id, ... }] } saved as they are
    const project = async (files = {}, records = {}) => {
        const dir = tempDir('bracify-transfer-');
        for (const [name, text] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), typeof text === 'string' ? text : JSON.stringify(text));
        }
        const id = `p${++n}`;
        await registerProject(studio.server, { id, name: id, path: dir });
        const own = async (fn) => { const m = await db.openProject(dir); try { return await fn(m); } finally { await m.close(); } };
        const put = (entity, rows) => own(async (m) => { for (const { id: rid, ...r } of rows) await m.projectDB._run('INSERT OR REPLACE INTO data_records (entity, id, value) VALUES (?, ?, ?)', [entity, rid, typeof r.raw === 'string' ? r.raw : JSON.stringify(r)]); });
        for (const [entity, rows] of Object.entries(records)) await put(entity, rows);
        const raw = (entity) => own(async (m) => (await m.projectDB._rows(entity)).map(r => [r.id, r.value]));
        const url = (route, entity, mark) => `/_sys/studio/${route}?project=${id}${entity ? `&entity=${entity}` : ''}${mark ? `&import=${mark}` : ''}`;
        const p = {
            id, dir, own, put, raw, url,
            all: async (entity) => (await raw(entity)).map(([rid, v]) => ({ id: rid, ...JSON.parse(v) })),
            backups: () => { try { return fs.readdirSync(path.join(dir, '_sys', 'backups')).filter(f => f !== '.gitignore').sort(); } catch (e) { return []; } },
            source: (name, query = '') => studio.server.studioData.fetch(`_sys/studio/${name}.json?project=${id}${query}`),
            exportFile: async (entity, format = 'csv') => {
                const r = await fetch(studio.base + url('transfer/export', entity), { method: 'POST', redirect: 'manual', headers: { Connection: 'close' }, body: new URLSearchParams({ format }) });
                return { status: r.status, headers: r.headers, error: r.status === 303 ? new URL(r.headers.get('location'), studio.base).searchParams.get('error') : null, bytes: Buffer.from(await r.arrayBuffer()) };
            },
            // Chooses a file. Returns the mark, and functions for the check that follows.
            check: async (entity, content, { name = 'a.csv', encoding = 'auto', ...options } = {}) => {
                const form = new FormData();
                form.set('encoding', encoding);
                form.set('file', new Blob([content]), name);
                const r = await fetch(studio.base + url('transfer/import', entity), { method: 'POST', redirect: 'manual', headers: { Connection: 'close' }, body: form });
                const to = new URL(r.headers.get('location'), studio.base);
                const mark = to.searchParams.get('import');
                const c = {
                    mark, error: to.searchParams.get('error'), page: to.pathname, address: to.pathname + to.search,
                    screen: () => p.source('import', `&entity=${entity}&import=${mark}`),
                    options: (fields) => studio.post(url('transfer/import/options', entity, mark), fields),
                    run: (expect) => studio.post(url('transfer/import/run', entity, mark), { expect }),
                    cancel: () => studio.post(url('transfer/import/cancel', entity, mark))
                };
                if (Object.keys(options).length) await c.options(options);
                return c;
            },
            // Imports a file as the user would: check, options, Import. Returns the screen before and after.
            importFile: async (entity, content, options) => {
                const c = await p.check(entity, content, options);
                if (!c.mark) return c;
                const before = await c.screen();
                await c.run(before.expect);
                return { ...c, before, after: await c.screen() };
            },
            backup: async () => { const had = p.backups(); const r = await studio.post(url('backups')); return { ...r, name: p.backups().find(b => !had.includes(b)) }; },
            // Restores a backup. entities: those to choose, else the ones the screen has chosen
            restore: async (name, entities) => {
                const shown = await p.source('restore', `&backup=${encodeURIComponent(name)}`);
                const chosen = entities || shown.rows.filter(r => r.isChecked).map(r => r.entity);
                const r = await fetch(studio.base + url('backups/restore'), { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams([['backup', name], ['expect', shown.expect || ''], ...chosen.map(e => ['entity', e])]).toString() });
                const to = new URL(r.headers.get('location'), studio.base);
                return { shown, chosen, page: to.pathname, done: to.searchParams.get('done'), error: to.searchParams.get('error') };
            }
        };
        return p;
    };
    return {
        ...studio, studio, logs, project,
        setClock: (ms) => { clock = ms; },
        stop: async () => { try { await studio.server.stop(); } finally { Object.assign(console, real); } }
    };
}

module.exports = { FORM, startStudio };

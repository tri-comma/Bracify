import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { FORM, startStudio } = require('../helpers/transfer.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { JSDOM } = require('jsdom');

// The data file (_sys/data.db) is damaged or cannot be opened (#131): what the screens say, what still works, and how the data comes
// back. docs/ja/data-transfer.md "データのファイルが開けないとき"

let s;
test.before(async () => { s = await startStudio(); });
test.after(async () => { await s.stop(); removeTempDirs(); });

const FILES = { 'a.html': FORM('many', '<input name="name">') + FORM('contacts', '<input name="name"><input type="password" name="pw"><input type="number" name="n">') };
const MANY = Array.from({ length: 300 }, (_, i) => ({ id: `m${String(i).padStart(4, '0')}`, name: 'M'.repeat(300) + i }));
const contacts = (from, n) => Array.from({ length: n }, (_, i) => ({ id: `c${String(from + i).padStart(4, '0')}`, name: `お客様${from + i}`, pw: `P${from + i}`, n: i }));
const fileOf = (p) => path.join(p.dir, '_sys', 'data.db');
const plain = (rows) => Object.fromEntries(rows.map(({ _created_at, _updated_at, ...r }) => [r.id, r]));

// How the data file is broken
const DAMAGE = {
    whole: (p) => fs.writeFileSync(fileOf(p), 'not a database'.repeat(1000)),
    folder: (p) => { fs.rmSync(fileOf(p)); fs.mkdirSync(fileOf(p)); },
    // One page that holds records of `many` only
    page: (p) => {
        const all = fs.readFileSync(fileOf(p)), size = all.readUInt16BE(16);
        const at = Array.from({ length: all.length / size }, (_, i) => i).find(i => i > 1 && all[i * size] === 13 && all.subarray(i * size, (i + 1) * size).includes('MMMM') && !all.subarray(i * size, (i + 1) * size).includes('contacts'));
        assert.ok(at);
        fs.writeFileSync(fileOf(p), all.fill(0xff, at * size, at * size + 200));
    }
};
const text = (e) => e.textContent.replace(/\s+/g, ' ').trim();
const screens = async (p, backup) => Object.fromEntries(await Promise.all(Object.entries({
    index: 'index.html?', many: 'entity.html?entity=many&', contacts: 'entity.html?entity=contacts&', backups: 'backups.html?', restore: `restore.html?backup=${backup}&`
}).map(async ([name, address]) => [name, new JSDOM(await s.page(`/data/${address}project=${p.id}`)).window.document])));
const buttons = (doc) => Array.from(doc.querySelectorAll('button, a.btn-secondary, summary'), text);
const errorOf = (r) => r.error;
const BACK = { 'data-t-redirect': '/data/entity.html' };
const writes = (p, entity) => {
    const id = entity === 'many' ? 'm0001' : 'c0001';
    return [
        () => s.post(p.url('records', entity), { name: 'n', ...BACK }),
        () => s.post(`${p.url('records/update', entity)}&id=${id}`, { name: 'n', ...BACK }),
        () => s.post(`${p.url('records/delete', entity)}&id=${id}`, BACK),
        ...['file', 'data'].map(use => () => s.post(p.url('records/sync', entity), { use, expect: 'x', ...BACK }))
    ];
};
const state = async (p) => Object.entries(await p.source('datafile')).filter(([, v]) => v).map(([k]) => k).join();

const CLOSED = 'The data of this project cannot be opened right now.', DAMAGED = 'The data file of this project is damaged.';
const NO = { closed: 'because the data of this project (_sys/data.db) cannot be opened right now. The Data screen says what you can do.', damaged: 'because the data file of this project (_sys/data.db) is damaged. Do not delete your backups. The Data screen says what you can do.' };

for (const [how, kind] of [['whole', 'damaged'], ['page', 'damaged'], ['folder', 'closed']]) {
    test(`${how}: every screen says it, nothing that writes is offered or done, no backup goes`, async () => {
        const p = await s.project(FILES, { many: MANY, contacts: contacts(0, 5) });
        const { name } = await p.backup();
        const waiting = await p.check('contacts', 'name\nX');
        const shown = await waiting.screen();
        const old = await p.source('restore', `&backup=${name}`);
        DAMAGE[how](p);
        const before = how === 'folder' ? null : fs.readFileSync(fileOf(p));
        assert.strictEqual(await state(p), kind === 'closed' ? 'cannotOpen' : 'isDamaged,hasBackup');
        for (const [screen, doc] of Object.entries(await screens(p, name))) {
            const page = text(doc.body);
            assert.deepStrictEqual([page.includes(CLOSED), page.includes(DAMAGED)], [kind === 'closed', kind === 'damaged'], screen);
            assert.strictEqual(/move the file data\.db/.test(page), kind === 'damaged', screen);
            assert.match(page, /do not delete any backup/, screen);
            assert.doesNotMatch(page, /No entities found|could not be read|The backup could not|No records\./, screen);
            assert.doesNotMatch(buttons(doc).join('|'), /Check the file|Create a backup|Restore|Delete|Edit|Save|Use the file|^Create$|\|Create(?:\||$)/, screen);
            assert.strictEqual(/Export/.test(buttons(doc).join()), how === 'page' && screen === 'contacts', screen);
        }
        const no = `Nothing was changed, ${NO[kind]}`;
        assert.strictEqual(errorOf(await s.post(p.url('backups'))), no);
        assert.strictEqual(errorOf(await s.post(p.url('backups/delete'), { backup: name })), no);
        assert.strictEqual(errorOf(await s.post(p.url('backups/restore'), { backup: name, expect: old.expect, entity: 'contacts' })), no);
        assert.strictEqual((await p.check('contacts', 'name\nY')).error, no);
        await waiting.run(shown.expect);
        assert.strictEqual((await waiting.screen()).notice, no);
        assert.strictEqual((await p.exportFile('many')).error, `Nothing was exported, ${NO[kind]}`);
        // From a screen that was opened before: also for a kind that can still be read
        for (const entity of ['many', 'contacts']) for (const post of writes(p, entity)) assert.strictEqual(errorOf(await post()), no, entity);
        if (how === 'page') assert.strictEqual(JSON.parse((await p.exportFile('contacts', 'json')).bytes).length, 5);
        else assert.strictEqual((await p.exportFile('contacts')).status, 303);
        assert.deepStrictEqual(p.backups(), [name]);
        if (before) assert.ok(fs.readFileSync(fileOf(p)).equals(before), 'the damaged file is as it was');
        if (process.platform === 'linux') {
            const open = fs.readdirSync('/proc/self/fd').filter(f => { try { return fs.readlinkSync(`/proc/self/fd/${f}`).startsWith(fileOf(p)); } catch (e) { return false; } });
            assert.deepStrictEqual(open, [], 'no connection stays open: Windows could not move the file');
        }
    });
}

test('one damaged page: only the kind it belongs to cannot be read, and that is not "0 records"', async () => {
    const p = await s.project(FILES, { many: MANY, contacts: contacts(0, 5) });
    DAMAGE.page(p);
    assert.deepStrictEqual((await p.source('entities')).map(e => [e.entity, e.count, e.isUnreadable]).sort(), [['contacts', 5, false], ['many', 0, true]]);
    const { index, many, contacts: list } = await screens(p, 'x');
    assert.deepStrictEqual(Array.from(index.querySelectorAll('tbody tr'), r => text(r.cells[2])).sort(), ['5', 'Cannot be read']);
    assert.match(text(many.body), /These records cannot be read\./);
    assert.match(text(list.body), /1–5 of 5/);
    assert.match(text(list.body), /お客様4/);
    assert.ok(list.querySelector('form.search'));
});

test('damage that no reading meets: still nothing is written, and no backup is made of it', async () => {
    const p = await s.project(FILES, { contacts: contacts(0, 5) });
    const { name } = await p.backup();
    await p.put('contacts', contacts(5, 1));
    const { expect } = await p.source('restore', `&backup=${name}`);
    const c = await p.check('contacts', 'name\nX');
    const shown = await c.screen();
    const all = fs.readFileSync(fileOf(p));
    all.writeUInt32BE(5, 36); // the number of unused pages: there are none
    fs.writeFileSync(fileOf(p), all);
    assert.strictEqual(await state(p), 'isDamaged,hasBackup');
    assert.strictEqual((await p.source('browse', '&entity=contacts')).total, 6);
    const no = `Nothing was changed, ${NO.damaged}`;
    assert.strictEqual(errorOf(await s.post(p.url('backups'))), no);
    assert.strictEqual(errorOf(await s.post(p.url('backups/restore'), { backup: name, expect, entity: 'contacts' })), no);
    await c.run(shown.expect);
    assert.strictEqual((await c.screen()).notice, no);
    for (const post of writes(p, 'contacts')) assert.strictEqual(errorOf(await post()), no);
    assert.deepStrictEqual(p.backups(), [name]);
    assert.ok(fs.readFileSync(fileOf(p)).equals(all));
});

test('a damaged file without a backup that can be used: no steps that move it', async () => {
    const p = await s.project(FILES, { contacts: contacts(0, 2) });
    const { name } = await p.backup();
    const folder = path.join(p.dir, '_sys', 'backups'), bytes = fs.readFileSync(path.join(folder, name));
    const empty = await (async () => { const q = await s.project(FILES); return fs.readFileSync(path.join(q.dir, '_sys', 'backups', (await q.backup()).name)); })();
    DAMAGE.whole(p);
    for (const [what, files] of [['none', {}], ['damaged', { [name]: 'x' }], ['made before a restore', { [name.replace('manual', 'restore')]: bytes }], ['no records', { [name]: empty }]]) {
        fs.rmSync(folder, { recursive: true });
        fs.mkdirSync(folder);
        for (const [n, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, n), content);
        assert.strictEqual(await state(p), 'isDamaged', what);
        const page = text((await screens(p, name)).index.body);
        assert.match(page, /there is no backup that can be used\. Do not move or delete any file of the project\./, what);
        assert.doesNotMatch(page, /move the file data\.db/, what);
    }
});

test('a damaged backup says nothing about the data', async () => {
    const p = await s.project(FILES, { many: MANY, contacts: contacts(0, 5) });
    const { name } = await p.backup();
    const file = path.join(p.dir, '_sys', 'backups', name), all = fs.readFileSync(file), size = all.readUInt16BE(16);
    await p.put('contacts', contacts(5, 1));
    for (let i = 3; i < all.length / size; i++) all.fill(0xff, i * size, i * size + 100);
    fs.writeFileSync(file, all);
    assert.deepStrictEqual([await state(p), (await p.source('restore', `&backup=${name}`)).damaged], ['', true]);
    const page = text((await screens(p, name)).restore.body);
    assert.match(page, /Damaged: this backup cannot be restored/);
    assert.ok(!page.includes(DAMAGED));
    const r = await s.post(p.url('backups/restore'), { backup: name, expect: 'x', entity: 'contacts' });
    assert.match(errorOf(r), /^This backup is damaged/);
    // SQLite gives the same code for the backup, so the code alone does not mean the data
    const failure = Object.assign(new Error('x'), { code: 'SQLITE_CORRUPT' });
    await assert.rejects(s.server.studioData.withProjectDb(p.id, async () => { throw failure; }), (e) => e === failure && e.dataFile === undefined);
    // When it is not known whether the data was changed, that comes first
    const { failureText } = require('../../server/studio-backups.cjs');
    assert.match(failureText({ dataFile: 'damaged', unsure: true }, ''), /it is not known whether the data was changed/);
});

test('other failures do not say that the file is damaged, and "No entities found." is only for none', async (t) => {
    const p = await s.project({ 'a.html': '<!DOCTYPE html><p>x</p>' });
    assert.strictEqual(await state(p), '');
    const page = async () => text((await screens(p, 'x')).index.body);
    assert.match(await page(), /No entities found\./);
    assert.doesNotMatch(await page(), /Data file|damaged|[Rr]estore/);
    const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
    const real = SQLiteAdapter.prototype.init;
    t.after(() => { SQLiteAdapter.prototype.init = real; });
    for (const code of ['SQLITE_IOERR', 'SQLITE_BUSY']) {
        SQLiteAdapter.prototype.init = async function (...a) { if (this.projectPath === p.dir) throw Object.assign(new Error(code), { code }); return real.apply(this, a); };
        assert.strictEqual(await state(p), '');
        assert.match(await page(), /The data could not be read\. Try again\./);
        assert.doesNotMatch(await page(), /No entities found|damaged|cannot be opened/);
    }
});

test('the steps of the screen, done as they are written: every record comes back, passwords and later ones too', async () => {
    const p = await s.project({ ...FILES, '_sys/data/news.json': [{ id: '1', t: 'from the file' }] }, { many: MANY, contacts: contacts(0, 5) });
    await p.source('browse', '&entity=news');
    const { name } = await p.backup();
    await p.put('contacts', contacts(5, 3).map(({ pw, ...r }) => r));
    const truth = { many: plain(await p.all('many')), contacts: plain(await p.all('contacts')) };
    DAMAGE.page(p);
    const steps = Array.from((await screens(p, name)).index.querySelectorAll('ol li'), text);
    assert.strictEqual(steps[2], 'Open Studio again. No records are shown yet, except those of data files (_sys/data/*.json). Before you start the preview, go to "Backups", press "Restore..." at the newest backup from before the problem, check every kind of data, and press "Restore". The data files do not change; if one was newer than the backup, press "Use the file" on the screen of that data afterwards.');
    // 1
    const saved = (await p.exportFile('contacts', 'json')).bytes;
    // 2
    const away = path.join(p.dir, 'away');
    fs.mkdirSync(away);
    for (const f of fs.readdirSync(path.join(p.dir, '_sys'))) if (f === 'data.db' || f.startsWith('data.db-')) fs.renameSync(path.join(p.dir, '_sys', f), path.join(away, f));
    // 3
    assert.strictEqual(await state(p), '');
    const { index, backups } = await screens(p, name);
    assert.deepStrictEqual(Array.from(index.querySelectorAll('tbody tr'), r => [text(r.cells[0]), text(r.cells[2])]).sort(), [['contacts', '0'], ['many', '0'], ['news', '1']]);
    assert.ok(buttons(backups).includes('Restore...'));
    const r = await p.restore(name, ['contacts', 'many', 'news']);
    assert.strictEqual(r.done, 'restored');
    assert.strictEqual(await state(p), '');
    // 4
    const back = await p.importFile('contacts', saved, { name: 'c.json', mode: 'update' });
    assert.deepStrictEqual([back.before.counts.added, back.after.isDone], ['3', true]);
    assert.deepStrictEqual({ many: plain(await p.all('many')), contacts: plain(await p.all('contacts')) }, truth);
});

test('the data file is not damaged: no message, whether or not there are records or backups', async () => {
    const seeded = { ...FILES, '_sys/data/contacts.json': [{ id: '1', name: 'x' }] };
    const gone = (p) => fs.rmSync(fileOf(p));
    const clear = async (p) => { for (const { id } of await p.all('contacts')) await s.post(`${p.url('records/delete', 'contacts')}&id=${id}`); };
    for (const [what, files, records, then] of [
        ['after an import', FILES, {}, (p) => p.importFile('many', 'name\nX')],
        ['only a backup', FILES, { contacts: contacts(0, 1) }],
        ['no record in one kind, a data file for the other', seeded, {}],
        ['every record was deleted', FILES, { contacts: contacts(0, 2) }, clear],
        ['every kind has a data file', { '_sys/data/news.json': [{ id: '1', t: 'x' }] }, {}],
        ['moved away', FILES, { contacts: contacts(0, 2) }, gone]
    ]) {
        const p = await s.project(files, records);
        await p.source('entities');
        await p.backup();
        if (then) await then(p);
        assert.deepStrictEqual(await p.source('datafile'), { cannotOpen: false, isDamaged: false, hasBackup: false }, what);
        const page = new JSDOM(await s.page(`/data/index.html?project=${p.id}`)).window.document;
        assert.doesNotMatch(text(page.body), /Data file|damaged|[Rr]estore/, what);
        if (/deleted|moved/.test(what)) assert.deepStrictEqual(await p.all('contacts'), [], what);
    }
});

// "Edit" on Studio's Data screen and a choice whose stored value is empty or no choice: it is shown, and kept unless another is chosen.
// Spec: docs/ja/studio.md (Data Manager).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const db = require('../../server/db/index.cjs');
const { write } = require('../helpers/private.cjs');
const { registerProject, tempDir, removeTempDirs, startStudioServer } = require('../helpers/studio.cjs');

const select = (name, options, attrs = '') => `<select name="${name}"${attrs}>${options.map(o => `<option value="${o}">${o}</option>`).join('')}</select>`;
const FORM = `<!DOCTYPE html><html><body><form method="POST" action="/_sys/data/books.json"><input name="title">${select('state', ['new', 'old'], ' required')}${select('rank', ['1', '2', '3'])}
<label><input type="radio" name="size" value="S">S</label><label><input type="radio" name="size" value="L">L</label>
<input name="items.0.name">${select('items.0.kind', ['a', 'b'])}<input name="items.1.name">${select('items.1.kind', ['a', 'b'])}${select('meta.lang', ['ja', 'en'])}<button>Save</button></form></body></html>`;
const TIMES = { _created_at: '2026-01-01T00:00:00.000Z', _updated_at: '2026-01-01T00:00:00.000Z' };
// What state, rank and the rest of a record are, by its id
const RECORDS = {
    choice: { state: 'old', rank: '2', size: 'L' },
    other: { state: 'lost {x} \\', rank: '9', size: 'XL' },
    empty: { state: '', rank: '', size: '' },
    nil: { state: null, rank: null, size: null },
    none: {},
    typed: { state: true, rank: 3, size: 0 },
    lines: { state: 'a\nb\r\nc', rank: 7, size: '1' }
};

let studio, dir;
const unesc = (s) => s.replace(/\\([\\{}])/g, '$1'); // what the client engine does on the page
const inDb = async (fn) => { const dbm = await db.openProject(dir); try { return await fn(dbm); } finally { await dbm.close(); } };
const stored = (id) => inDb(async (dbm) => (await dbm.find('books', { id }))[0]);
const put = (record) => inDb((dbm) => dbm.save('books', record.id, { title: 'T', ...TIMES, ...record }));
const formOf = async (id) => {
    const doc = new JSDOM(await studio.page('/data/entity.html?project=k&entity=books')).window.document;
    return Array.from(doc.querySelectorAll('form[action*="/records/update"]')).find(f => f.getAttribute('action').endsWith(`&id=${id}`));
};
// What a browser sends when nothing but edits was changed
const sent = (form, edits) => ({
    ...Object.fromEntries(Array.from(form.querySelectorAll('[name]')).filter(c => !['radio', 'checkbox'].includes(c.type) || c.checked).map(c => [c.name, unesc(c.value).replace(/\r\n?|\n/g, '\r\n')])), ...edits
});
const save = async (id, edits = {}) => {
    const form = await formOf(id);
    return studio.post(form.getAttribute('action'), sent(form, edits));
};
const optionsOf = (form, name) => Array.from(form.querySelectorAll(`select[name="${name}"] option`), o => (o.selected ? '*' : '') + unesc(o.value));

before(async () => {
    dir = write(tempDir(), { 'index.html': FORM });
    studio = await startStudioServer();
    await registerProject(studio.server, { id: 'k', name: 'K', path: dir, port: '0', status: 'stopped' });
});
beforeEach(async () => { for (const [id, record] of Object.entries(RECORDS)) await put({ id, ...record }); });
after(async () => { await studio.server.stop(); await removeTempDirs(); });

test('the screen shows the stored value, selected, with the choices', async () => {
    const shown = {};
    for (const id of Object.keys(RECORDS)) { const form = await formOf(id); shown[id] = [optionsOf(form, 'state'), optionsOf(form, 'rank')]; }
    const RANKS = ['1', '2', '3'], EMPTY = [['*', 'new', 'old'], ['*', ...RANKS]];
    // The page writes the selected one first
    assert.deepStrictEqual(shown, {
        choice: [['*old', 'new'], ['*2', '1', '3']], other: [['*lost {x} \\', 'new', 'old'], ['*9', ...RANKS]], empty: EMPTY, nil: EMPTY, none: EMPTY,
        typed: [['*true', 'new', 'old'], ['*3', '1', '2']], lines: [['*a\nb\nc', 'new', 'old'], ['*7', ...RANKS]]
    });
});

test('saving another field keeps the value and its type; saving nothing writes nothing', async () => {
    for (const id of Object.keys(RECORDS)) {
        const before = await stored(id);
        assert.strictEqual((await save(id)).error, null, id);
        assert.deepStrictEqual(await stored(id), before, id);
        assert.strictEqual((await save(id, { title: 'New' })).error, null, id);
        const { _updated_at: time, ...record } = await stored(id), { _updated_at: old, ...was } = before;
        assert.deepStrictEqual(record, { ...was, title: 'New' }, id);
        assert.notStrictEqual(time, old);
    }
});

test('another choice is saved; a value that is neither stored nor a choice is refused', async () => {
    assert.strictEqual((await save('other', { state: 'new', rank: '1' })).error, null);
    const { state, rank, size } = await stored('other');
    assert.deepStrictEqual([state, rank, size], ['new', '1', 'XL']);
    // Not the stored value any more
    for (const edits of [{ state: 'lost {x} \\' }, { state: '' }, { rank: '9' }]) assert.ok((await save('other', { title: 'No', ...edits })).error, JSON.stringify(edits));
    assert.strictEqual((await stored('other')).title, 'T');
    // Changed by someone else after the screen was opened
    const form = await formOf('empty');
    await put({ id: 'empty', state: 'old', rank: '2' });
    assert.ok((await studio.post(form.getAttribute('action'), sent(form))).error);
    assert.strictEqual((await stored('empty')).state, 'old');
});

test('a radio button that was not pressed changes nothing; a value that is sent is saved', async () => {
    const form = await formOf('typed');
    assert.ok(!('size' in sent(form)));
    assert.strictEqual((await save('typed', { size: '0' })).error, null);
    assert.strictEqual((await stored('typed')).size, 0);
    assert.strictEqual((await save('typed', { size: 'L' })).error, null);
    assert.strictEqual((await stored('typed')).size, 'L');
});

test('fields inside of a list and of a group', async () => {
    const ITEMS = {
        list: { items: [{ name: 'A', kind: 'z', more: 1 }, { name: 'B', kind: null }, { name: 'C', kind: 'a' }], meta: { lang: 'fr' } },
        short: { items: [{ name: 'A' }] },
        bare: {}
    };
    for (const [id, record] of Object.entries(ITEMS)) {
        await put({ id, state: 'old', ...record });
        const before = await stored(id);
        assert.strictEqual((await save(id)).error, null, id);
        assert.deepStrictEqual(await stored(id), before, id);
    }
    assert.deepStrictEqual(optionsOf(await formOf('list'), 'items.0.kind'), ['*z', 'a', 'b']);
    // Only the second row is sent with a change: the rows stay where they are
    const form = await formOf('list');
    const fields = Object.fromEntries(Object.entries(sent(form)).filter(([name]) => !name.endsWith('.name')));
    assert.strictEqual((await studio.post(form.getAttribute('action'), { ...fields, 'items.1.kind': 'b' })).error, null);
    const { items, meta } = await stored('list');
    assert.deepStrictEqual([items, meta], [[{ name: 'A', kind: 'z', more: 1 }, { name: 'B', kind: 'b' }, { name: 'C', kind: 'a' }], { lang: 'fr' }]);
    assert.strictEqual((await save('bare', { 'meta.lang': 'en' })).error, null);
    const bare = await stored('bare');
    assert.deepStrictEqual([bare.items, bare.meta], [undefined, { lang: 'en' }]);
});

test('"Create Record" still checks the choices', async () => {
    const create = (fields) => studio.post('/_sys/studio/records?project=k&entity=books', { 'data-t-redirect': '/data/entity.html', title: 'N', ...fields });
    for (const state of ['lost {x} \\', '']) assert.ok((await create({ state })).error, state);
    assert.strictEqual((await create({ state: 'new' })).error, null);
});

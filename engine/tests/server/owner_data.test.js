import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The creator of a record outside the pages (#113): the forms, the database, export, import, backups, the Data screen of Studio and
// the static export. Spec: docs/ja/data-api.md ("作成者（_created_by）と _mine"), docs/ja/data-transfer.md, docs/ja/deployment.md.

const require = createRequire(import.meta.url);
const { FORM, startStudio } = require('../helpers/transfer.cjs');
const { page, source, dom, project: files } = require('../helpers/private.cjs');
const { removeTempDirs, tempDir } = require('../helpers/studio.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const ownership = require('../../server/ownership.cjs');
const { readInclude } = require('../../server/public-path.cjs');
const staticBuild = require('../../server/static-build.cjs');
const db = require('../../server/db/index.cjs');

let s;
before(async () => { s = await startStudio(); });
after(async () => { await s.stop(); removeTempDirs(); });

const AT = '2026-01-01T00:00:00.000Z';
const by = (member, at = AT) => ({ member, _created_at: at });
const OWNER = '<form method="POST" action="/_sys/data/items.json?_method=PUT" data-t-access="owner"><input name="id"><input name="title"></form>';
const scan = (dir, warn = () => { }) => scanner.scanProjectWriteSchema(dir, (p) => readInclude(dir, p, null, () => { }), { warn });

test('the fields of a send: names in every form, and what is no field', () => {
    const scope = ownership.fieldScope([{ scope: ['title', 'tags[]', 'meta[a]', 'meta.b.c', 'rows[][name]', 'items.0.name', '題名', '_created_by', '_mine.x'] }, { scope: ['more'] }]);
    const limit = (body) => scope.limit(body);
    assert.deepStrictEqual(limit({ id: 'x', title: 't', more: 1, 題名: 'j', other: 'o' }), { body: { title: 't', more: 1, 題名: 'j' }, left: ['other'] });
    assert.deepStrictEqual(limit({ meta: { a: 1, b: { c: 2, d: 3 }, e: 4 }, tags: ['a', 'b'] }).body, { meta: { a: 1, b: { c: 2 } }, tags: ['a', 'b'] });
    assert.deepStrictEqual(limit({ rows: [{ name: 'a', price: 1 }, { price: 2 }], items: [{ name: 'b' }] }).body, { rows: [{ name: 'a' }, {}], items: [{ name: 'b' }] });
    assert.deepStrictEqual(limit({ tags: [{ z: 1 }], rows: [{ price: 1 }, { price: 2 }], title: 't' }), { body: { title: 't' }, left: ['tags.0', 'rows.0.price', 'rows.1.price'] });
    assert.deepStrictEqual(limit({ tags: [] }).body, { tags: [] });
    assert.deepStrictEqual(limit({ meta: null, title: { a: 1 }, 'meta.e': 1, 'meta[z]': 1, _created_by: 1, _mine: { x: 1 }, constructor: 1 }).body, {});
    assert.deepStrictEqual(Object.keys(limit(JSON.parse('{"__proto__":{"title":1},"title":"x"}')).body), ['title']);
    assert.deepStrictEqual(['title', 'tags', 'meta.a', 'meta', 'items.5.name', 'items', 'none', 'constructor'].map(scope.has), [true, true, true, false, true, false, false, false]);
    assert.deepStrictEqual(ownership.fieldScope([]).limit({ title: 'x' }).body, {});
});

test('the creator of a record: only what the server wrote', () => {
    const ok = { _created_at: AT, _created_by: by('m') };
    assert.strictEqual(ownership.creatorOf(ok), 'm');
    for (const r of [null, [], {}, { _created_by: by('m') }, { ...ok, _created_at: 'other' }, { _created_at: '', _created_by: by('m', '') }, { ...ok, _created_by: 'm' }, { ...ok, _created_by: { member: 5, _created_at: AT } }, { ...ok, _created_by: { member: 'm' } }, Object.create(ok)]) assert.strictEqual(ownership.creatorOf(r), '');
    assert.deepStrictEqual([ownership.isCreator(ok, ''), ownership.isCreator(ok, undefined), ownership.isCreator({}, '')], [false, false, false]);
    for (const name of ['_created_by', '_created_by.member', '_created_by[member]', '_mine', '_MINE', '[_created_by]']) assert.strictEqual(ownership.isOwnerField(name), true, name);
    for (const name of ['_created_at', 'created_by', 'x._created_by', '_mines']) assert.strictEqual(ownership.isOwnerField(name), false, name);
});

test('what the forms declare', async () => {
    const lines = [];
    const dir = files({
        'a.html': page(OWNER + '<form method="POST" action="/_sys/data/items.json?_method=DELETE" data-t-access="public"></form><form method="POST" action="/_sys/data/items.json" data-t-access="public"><input name="a"><input name="off" disabled><fieldset disabled><input name="off2"></fieldset><input name="other" form="x"></form>'),
        'b.html': page('<div data-t-include="_parts/p.txt"></div><div data-t-include="_parts/{?x}.txt"></div>', source('r', 'notes', ' data-t-read="Owner"')), '_parts/p.txt': source('r', 'texts', ' data-t-read="admin"'),
        'c.html': page('<form action="/_sys/data/notes.json" data-t-read="admin"></form><p data-t-read="owner"></p>', source('r', 'odd', ' data-t-read="x"') + '<link data-t-source="f" href="https://example.com/a.json" data-t-read="owner">')
    });
    const schema = await scan(dir, (l) => lines.push(l));
    assert.deepStrictEqual(Object.fromEntries(schema.readAccess), { notes: 'admin', texts: 'admin', odd: 'admin' });
    assert.deepStrictEqual([[...schema.publicAccess.get('items')], [...schema.ownerAccess.get('items')]], [['POST'], ['PUT']]);
    assert.deepStrictEqual(schema.allForms.get('items').map(f => f.scope), [['title'], [], ['a']]);
    for (const re of [/"odd" is not known/, /has no effect here/, /"notes" has both/, /does not open DELETE of "items"/]) assert.ok(lines.some(l => re.test(l)), String(re));
    assert.deepStrictEqual(['items', 'notes', 'none'].map(e => ownership.isRecorded(schema, e)), [true, true, false]);
    const reach = (level, viewer, more = {}) => ownership.accessOf({ readAccess: new Map([['e', level]]), ...more }, 'e', { viewer }).reach;
    assert.deepStrictEqual([['owner', null], ['owner', { memberId: 'm' }], ['owner', { isAdmin: true }], ['admin', { memberId: 'm' }], ['admin', { isAdmin: true }], ['', null]].map(a => reach(...a)), ['none', 'own', 'all', 'none', 'all', 'all']);
});

test('the database: find, count, update and delete of one member', async () => {
    const p = await s.project({ 'a.html': page(OWNER) }, {
        items: [
            { id: '1', title: 'a', _created_at: AT, _created_by: by('m') }, { id: '2', title: 'b', _created_at: AT, _created_by: by('n') }, { id: '3', title: 'c', _created_at: AT, _created_by: by('m', 'x') },
            { id: '4', title: 'd', _created_by: by('m') }, { id: '5', title: 'e', _created_at: AT, _created_by: { member: 'm' } }, { id: '6', title: 'f', _created_at: AT }, { id: '7', raw: '{broken' }, { id: '8', title: 'a', _created_at: AT, _created_by: by('m') }
        ]
    });
    await p.own(async (m) => {
        const ids = async (filters, creator) => (await m.find('items', filters, { creator })).map(r => r.id);
        assert.deepStrictEqual([await ids({}, 'm'), await ids({}, 'n'), await ids({}, 'x'), await ids({}, ''), await ids({}, 5), await ids({ id: '2' }, 'm')], [['1', '8'], ['2'], [], [], [], []]);
        assert.deepStrictEqual([await m.count('items', {}, { creator: 'm' }), await m.count('items', { title: 'b' }, { creator: 'm' }), await m.count('items', { _q: 'a' }, { creator: 'm' }), await m.count('items', {}, { creator: '' })], [2, 0, 2, 0]);
        assert.deepStrictEqual(await ids({ _limit: '1', _offset: '1' }, 'm'), ['8']);
        for (const id of ['2', '3', '4', '5', '6', 'none']) {
            assert.strictEqual(await m.updateOwn('items', id, 'm', () => { throw new Error('not called'); }), false, id);
            assert.strictEqual(await m.removeOwn('items', id, 'm'), false, id);
        }
        assert.strictEqual(await m.updateOwn('items', '1', 'm', (r) => ({ ...r, title: 'new' })), true);
        assert.strictEqual(await m.removeOwn('items', '8', 'm'), true);
        assert.deepStrictEqual((await m.find('items', { id: '1' }))[0].title, 'new');
        assert.strictEqual(await m.exists('items', '8'), false);
        assert.strictEqual(await m.supportsCreator('items'), true);
    });
});

const FILES = { 'a.html': FORM('items', '<input name="title" required><input name="n">') };
const DECLARED = { 'a.html': FORM('items', '<input name="title" required><input name="n">').replace('</body>', OWNER + '</body>') };
const ROWS = () => ({ items: [{ id: '1', title: 'A', _created_at: AT, _updated_at: AT, _created_by: by('maker-one') }, { id: '2', title: 'B', _created_at: AT, _updated_at: AT }] });

for (const [name, forms] of [['declared', DECLARED], ['the declaration was taken away', FILES]]) test(`export and import: the creator is not in a file, and a file cannot make one (${name})`, async () => {
    const p = await s.project(forms, ROWS());
    for (const format of ['csv', 'json']) assert.doesNotMatch((await p.exportFile('items', format)).bytes.toString(), /_created_by|maker-one|_mine/, format);
    const stored = async () => Object.fromEntries((await p.all('items')).map(r => [r.id, r]));
    const csv = `id,title,_created_at,_created_by.member,_created_by._created_at\r\n1,A2,${AT},evil,${AT}\r\n2,B2,${AT},evil,${AT}\r\n3,C,${AT},evil,${AT}\r\n`;
    const json = JSON.stringify(['1', '2', '3'].map(id => ({ id, title: 'J' + id, _created_at: AT, _created_by: by('evil'), ...(forms === DECLARED && { _mine: true }) })));
    for (const [file, options] of [[csv, { mode: 'update' }], [json, { name: 'a.json', mode: 'update' }], [json, { name: 'a.json', mode: 'replace' }], [csv, { mode: 'replace' }]]) {
        const { before, after: done } = await p.importFile('items', file, options);
        assert.ok(done, JSON.stringify(before));
        const now = await stored();
        assert.match(now['1'].title, /^(A2|J1)$/, JSON.stringify(before));
        assert.deepStrictEqual(now['1']._created_by, by('maker-one'));
        assert.deepStrictEqual(['2', '3'].map(id => ownership.creatorOf(now[id])), ['', '']);
        if (forms === DECLARED) assert.ok(!('_created_by' in now['3']) && !('_mine' in now['3']));
    }
});

test('a backup and the data file keep the creator', async () => {
    const p = await s.project(DECLARED, ROWS());
    const { name } = await p.backup();
    await p.own((m) => m.remove('items', { id: '1' }));
    await p.restore(name);
    assert.deepStrictEqual((await p.all('items')).find(r => r.id === '1')._created_by, by('maker-one'));

    const file = path.join(p.dir, '_sys/data/items.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([{ id: '1', title: 'A', _created_at: AT, _created_by: by('maker-one') }]));
    const q = await s.project({ ...DECLARED, '_sys/data/items.json': fs.readFileSync(file, 'utf8') });
    assert.strictEqual((await s.studio.post(`/_sys/studio/records/update?project=${q.id}&entity=items&id=1`, { title: 'New' })).error ?? null, null);
    const [row] = await q.all('items');
    assert.deepStrictEqual([row.title, row._created_by], ['New', by('maker-one')], 'an edit in Studio');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(q.dir, '_sys/data/items.json'), 'utf8')).map(r => [r.title, r._created_by]), [['New', by('maker-one')]]);
    for (const address of ['index.html?', 'entity.html?entity=items&', 'edit.html?entity=items&id=1&']) assert.doesNotMatch(await s.page(`/data/${address}project=${q.id}`), /maker-one|_created_by/, address);
});

test('the static export: no records of data-t-read, no creator, _mine is false', async () => {
    // (a name of mock-data.json is that of the source)
    const show = (name, query = '', attrs = '') => page(`<p data-t-list="${name}">[{${name}.title}:{${name}._mine}]</p><b>{${name}._total}</b>{${name}._created_by.member}`, source(name, name + query, attrs));
    const pages = {
        'forms.html': page(OWNER + '<form method="POST" action="_sys/data/own.json" data-t-access="user" data-t-read="owner"><input name="title"></form>'), 'items.html': show('items'), 'mine.html': show('items', '?_mine=true'),
        'own.html': show('own'), 'adm.html': show('adm', '', ' data-t-read="admin"'), 'req.html': page('REQ', source('own', 'own', ' data-t-required')), 'plain.html': show('plain')
    };
    const rows = [{ id: '1', title: 'secret1', _created_at: AT, _created_by: by('maker-one') }, { id: '2', title: 'secret2' }];
    const data = { own: rows, adm: rows, items: rows.map(r => ({ ...r, title: 'open' })), plain: [{ id: '1', title: 'p', _mine: 'own' }, { id: '2', title: 'q', _created_by: by('maker-one') }] };
    for (const mock of [false, true]) {
        const dir = files({ ...pages, ...(mock ? { 'mock-data.json': data } : Object.fromEntries(Object.entries(data).map(([k, v]) => [`_sys/data/${k}.json`, v]))) });
        const out = tempDir(), lines = [];
        const result = await staticBuild.build({ inputDir: dir, outputDir: out, warn: (l) => lines.push(l) });
        const at = (name) => fs.readFileSync(path.join(out, name + '.html'), 'utf8');
        const text = (name) => dom(at(name)).body.textContent.trim();
        const label = mock ? 'mock-data.json' : 'data';
        assert.deepStrictEqual([text('items'), text('own'), text('adm')], ['[open:false][open:false]2', '0', '0'], label);
        for (const f of result.files.filter(n => n.endsWith('.html'))) assert.doesNotMatch(fs.readFileSync(path.join(out, f), 'utf8'), /secret|maker-one/, `${label} ${f}`);
        assert.strictEqual(text('mine'), '0', label);
        assert.match(text('plain'), /\[p:own\]/, 'data without a declaration');
        assert.strictEqual(lines.filter(l => /the data of "own" is not exported/.test(l)).length, 1, label);
        assert.deepStrictEqual((await staticBuild.warnings(dir)).filter(w => w.kind === 'read').map(w => w.page), ['adm.html', 'own.html', 'req.html']);
    }
});

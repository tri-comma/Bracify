// Studio's "Data" screen and a <select> whose choices come from data (#130): {categories.id} is never offered or saved as a value.
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const db = require('../../server/db/index.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const { registerProject, tempDir, removeTempDirs, startStudioServer } = require('../helpers/studio.cjs');

const FORM = (select) => `<form method="POST" action="/_sys/data/books.json"><input name="title"><select name="state"><option value="new">New</option><option value="old">Old</option></select>${select}<button>Save</button></form>`;
const PAGE = `<!DOCTYPE html><html><head><link data-t-source="categories" href="_sys/data/categories.json"></head><body>
${FORM('<select name="category_id"><option value="">-</option><option data-t-list="categories" value="{categories.id}">{categories.name}</option></select><select name="tags" multiple><option data-t-list="categories" value="{categories.id}">x</option></select>')}</body></html>`;
const FIXED = `<!DOCTYPE html><html><body>${FORM('<select name="category_id"><option value="c1">1</option></select>')}</body></html>`;
const ENTITY = '?project=u&entity=books';

let dir, studio;
const file = () => JSON.parse(fs.readFileSync(path.join(dir, '_sys/data/books.json'), 'utf8'));
const stored = async (filters) => {
    const dbm = await db.openProject(dir);
    try { return (await dbm.find('books', filters))[0]; } finally { await dbm.close(); }
};
const forms = async (part) => Array.from(new JSDOM(await studio.page(`/data/entity.html${ENTITY}`)).window.document.querySelectorAll('form')).filter(f => (f.getAttribute('action') || '').includes(part));
// What a browser sends
const sent = (form, edits) => ({ ...Object.fromEntries(Array.from(form.querySelectorAll('[name]'), c => [c.name, c.value])), ...edits });

before(async () => {
    dir = tempDir();
    fs.mkdirSync(path.join(dir, '_sys/data'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys/data/books.json'), JSON.stringify([{ id: 'b1', title: 'A', state: 'old', category_id: 'c1', tags: ['c1', 'c2'] }]));
    fs.writeFileSync(path.join(dir, 'a.html'), PAGE);
    fs.writeFileSync(path.join(dir, 'b.html'), FIXED);
    studio = await startStudioServer();
    await registerProject(studio.server, { id: 'u', name: 'U', path: dir, port: '0', status: 'stopped' });
});
after(async () => { await studio.server.stop(); await removeTempDirs(); });

test('the choices of a <select> made from data are not known; those of the others are', () => {
    // In either order of the files: the fixed choices of the other form are not all of them
    for (const [a, b] of [[PAGE, FIXED], [FIXED, PAGE]]) {
        fs.writeFileSync(path.join(dir, 'a.html'), a);
        fs.writeFileSync(path.join(dir, 'b.html'), b);
        const f = Object.fromEntries(scanner.scan(dir).find(e => e.entity === 'books').fields.map(x => [x.name, x]));
        assert.deepStrictEqual([f.category_id.type, f.category_id.options], ['text', null]);
        assert.deepStrictEqual([f.state.type, f.state.options], ['enum', ['new', 'old']]);
        assert.strictEqual(f.tags.group, true);
    }
});

test('the screen shows the value of the record, and saving another field keeps it', async () => {
    const [form] = await forms('/records/update');
    const input = form.querySelector('[name="category_id"]');
    assert.deepStrictEqual([input.tagName, input.value], ['INPUT', 'c1']);
    assert.strictEqual(form.querySelector('[name="state"]').tagName, 'SELECT');
    assert.strictEqual(form.querySelector('[name="tags"]'), null, 'several values are only shown');
    let r = await studio.post(form.getAttribute('action'), sent(form, { title: 'B' }));
    assert.strictEqual(r.error, null);
    for (const rec of [await stored({ id: 'b1' }), file()[0]]) assert.deepStrictEqual([rec.title, rec.state, rec.category_id, rec.tags], ['B', 'old', 'c1', ['c1', 'c2']]);
    // A value that only the data has is taken; the fixed choices are still checked
    r = await studio.post(form.getAttribute('action'), sent(form, { category_id: 'c2' }));
    assert.deepStrictEqual([r.error, (await stored({ id: 'b1' })).category_id], [null, 'c2']);
    r = await studio.post(form.getAttribute('action'), sent(form, { state: 'x' }));
    assert.ok(r.error);
});

test('a new record, and the pages Studio makes', async () => {
    const form = (await forms('/_sys/studio/records?'))[0];
    const input = form.querySelector('[name="category_id"]');
    assert.deepStrictEqual([input.tagName, input.value], ['INPUT', '']);
    await studio.post(form.getAttribute('action'), sent(form, { title: 'New', state: 'new' }));
    assert.ok(!JSON.stringify(await stored({ title: 'New' })).includes('{categories'));
    const pages = scanner.scaffoldFiles(scanner.scan(dir).find(e => e.entity === 'books'));
    for (const html of Object.values(pages)) assert.ok(!html.includes('{categories'));
});

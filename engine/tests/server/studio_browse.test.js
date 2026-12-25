import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { FORM, startStudio } = require('../helpers/transfer.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { JSDOM } = require('jsdom');

// The Data screens (#131): search, order and pages of the records, and the screens of import and backups. docs/ja/data-transfer.md

let s, p;
const PAGE = { 'a.html': FORM('items', '<input name="title"><input type="number" name="price"><input type="password" name="pw">') };
const docOf = async (url) => new JSDOM(await s.page(url)).window.document;
const text = (e) => e && e.textContent.replace(/\s+/g, ' ').trim();
const cellsOf = (doc, n) => Array.from(doc.querySelectorAll('tbody tr')).filter(r => r.querySelector('details')).map(r => text(r.cells[n]));
test.before(async () => {
    s = await startStudio();
    p = await s.project(PAGE, { items: Array.from({ length: 120 }, (_, i) => ({ id: `r${String(i).padStart(3, '0')}`, title: i % 2 ? `odd ${i}` : `even & ${i}`, price: 200 - i, pw: 'HIDDEN' })) });
});
test.after(async () => { await s.stop(); removeTempDirs(); });
const at = (q = '') => `/data/entity.html?project=${p.id}&entity=items${q}`;
const link = (doc, label) => { const a = Array.from(doc.querySelectorAll('a')).find(e => text(e) === label); return a ? a.getAttribute('href') : null; };

test('50 records a page; Previous and Next', async () => {
    const first = await docOf(at());
    assert.match(text(first.body), /1–50 of 120/);
    assert.deepStrictEqual([cellsOf(first, 0).length, cellsOf(first, 0)[0], link(first, 'Previous')], [50, 'r000', null]);
    const third = await docOf(link(await docOf(link(first, 'Next')), 'Next'));
    assert.match(text(third.body), /101–120 of 120/);
    assert.deepStrictEqual([cellsOf(third, 0)[0], link(third, 'Next')], ['r100', null]);
    for (const [page, range] of [['0', '1–50'], ['-1', '1–50'], ['x', '1–50'], ['2.5', '1–50'], ['99999999999', '1–50'], ['999', '101–120']]) assert.match((await p.source('browse', `&entity=items&page=${page}`)).range, new RegExp('^' + range), page);
});

test('the search and the order stay on every link and after saving', async () => {
    const doc = await docOf(at('&q=even%20%26'));
    assert.match(text(doc.body), /1–50 of 60/);
    assert.strictEqual(doc.querySelector('[name=q]').value, 'even &');
    const byPrice = Array.from(doc.querySelectorAll('th a')).find(a => /^price/.test(text(a))).getAttribute('href');
    const sorted = await docOf(byPrice);
    assert.deepStrictEqual(cellsOf(sorted, 2).slice(0, 2), ['82', '84'], 'numbers in the order of numbers');
    assert.match(text(Array.from(sorted.querySelectorAll('th a')).find(a => /^price/.test(text(a)))), /▲$/);
    const down = await docOf(Array.from(sorted.querySelectorAll('th a')).find(a => /^price/.test(text(a))).getAttribute('href'));
    assert.strictEqual(cellsOf(down, 2)[0], '200');
    const page2 = await docOf(link(down, 'Next'));
    assert.strictEqual(cellsOf(page2, 0).length, 10);
    const back = page2.querySelector('form[action*="records/delete"] [name=data-t-redirect]').value;
    const u = new URL(back, 'http://x');
    assert.deepStrictEqual(['q', 'sort', 'order', 'page'].map(n => u.searchParams.get(n)), ['even &', 'price', 'desc', '2']);
    const form = page2.querySelector('form.search');
    assert.deepStrictEqual(Array.from(form.elements).filter(e => e.name).map(e => [e.name, e.value]), [['project', p.id], ['entity', 'items'], ['sort', 'price'], ['order', 'desc'], ['q', 'even &']]);
    assert.strictEqual(text(await docOf(at('&q=nothing')).then(d => d.body)).includes('No records with these words.'), true);
});

test('passwords are neither searched nor sorted; other names in the address do nothing', async () => {
    assert.strictEqual((await p.source('browse', '&entity=items&q=HIDDEN')).total, 0);
    const doc = await docOf(at('&sort=pw&pw=HIDDEN&title=odd&_limit=1'));
    assert.match(text(doc.body), /1–50 of 120/);
    assert.ok(!Array.from(doc.querySelectorAll('th a')).some(a => /pw/.test(text(a))));
});

test('a search for braces, and an address without a value', async () => {
    const q = await s.project(PAGE, { items: [{ id: '1', title: '{?q}' }, { id: '2', title: 'x' }] });
    assert.strictEqual((await p.source('browse', '&entity=items&q={?q}&sort={?sort}&page={?page}')).total, 120);
    assert.deepStrictEqual((await q.source('browse', `&entity=items&q=${encodeURIComponent('{?q}')}`)).rows.map(r => r.id), ['1']);
});

test('the last record of the last page is deleted: the page before is shown', async () => {
    const q = await s.project(PAGE, { items: Array.from({ length: 51 }, (_, i) => ({ id: `r${String(i).padStart(2, '0')}`, title: 'x' })) });
    const doc = await docOf(`/data/entity.html?project=${q.id}&entity=items&page=2`);
    const form = doc.querySelector('form[action*="records/delete"]');
    const r = await fetch(s.base + form.getAttribute('action'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Connection: 'close' }, body: new URLSearchParams({ 'data-t-redirect': form.querySelector('[name=data-t-redirect]').value }) });
    const after = new JSDOM(await r.text()).window.document;
    assert.match(text(after.body), /1–50 of 50/);
});

test('the screens work by their forms alone: check, choose, import, back up, restore, delete', async () => {
    const q = await s.project(PAGE, { items: [{ id: '1', title: 'A', price: 1 }] });
    // What a browser sends for a form, with some fields changed
    const send = async (doc, label, change = {}) => {
        const button = Array.from(doc.querySelectorAll('button')).find(b => text(b) === label);
        assert.ok(button, label);
        const body = new URLSearchParams();
        for (const e of button.form.elements) if (e.name && e.type !== 'submit' && !(e.type === 'checkbox' && !e.checked)) body.append(e.name, e.name in change ? change[e.name] : e.value);
        const r = await fetch(new URL(button.form.getAttribute('action'), s.base), { method: 'POST', body, headers: { Connection: 'close' } });
        const page = new JSDOM(await r.text(), { url: r.url }).window.document;
        page.address = r.url;
        return page;
    };
    const { address } = await q.check('items', 'id,title,extra\n1,B,x\n2,C,y');
    let doc = await docOf(address);
    assert.match(text(doc.body), /Added ?1 Changed ?0 .*Skipped \(the id is in the data already\) ?1/);
    doc = await send(doc, 'Update the preview', { mode: 'update', col2: 'skip' });
    assert.match(text(doc.body), /Added ?1 Changed ?1 Not changed ?0/);
    assert.match(text(doc.body), /title: A → B/);
    doc = await send(doc, 'Import');
    assert.match(text(doc.body), /Imported: 1 added, 1 updated\./);
    assert.deepStrictEqual((await q.all('items')).map(r => [r.id, r.title, r.price, r.extra]), [['1', 'B', 1, undefined], ['2', 'C', undefined, undefined]]);
    doc = await docOf(link(doc, 'Backups'));
    assert.match(text(doc.body), /Before an import: items/);
    doc = await docOf(link(doc, 'Restore...'));
    assert.match(text(doc.body), /1 records added since then will be removed/);
    doc = await send(doc, 'Restore');
    assert.match(text(doc.body), /The data was restored\./);
    assert.deepStrictEqual((await q.all('items')).map(r => r.title), ['A']);
    doc = await send(doc, 'Create a backup');
    assert.match(text(doc.body), /The backup was made\./);
    assert.match(text(doc.body), /3 backup\(s\)/);
    doc = await send(doc, 'Delete');
    assert.match(text(doc.body), /2 backup\(s\)/);
    const { address: again } = await q.check('items', 'title\nZ');
    doc = await send(await docOf(again), 'Cancel');
    assert.ok(doc.address.includes('/data/entity.html'));
    assert.match(text((await docOf(again)).body), /This check of a file has ended/);
});

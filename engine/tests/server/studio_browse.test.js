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
    assert.deepStrictEqual([cellsOf(first, 1).length, cellsOf(first, 1)[0], link(first, 'Previous')], [50, 'r000', null]);
    const third = await docOf(link(await docOf(link(first, 'Next')), 'Next'));
    assert.match(text(third.body), /101–120 of 120/);
    assert.deepStrictEqual([cellsOf(third, 1)[0], link(third, 'Next')], ['r100', null]);
    for (const [page, range] of [['0', '1–50'], ['-1', '1–50'], ['x', '1–50'], ['2.5', '1–50'], ['99999999999', '1–50'], ['999', '101–120']]) assert.match((await p.source('browse', `&entity=items&page=${page}`)).range, new RegExp('^' + range), page);
});

test('the search and the order stay on every link and after saving', async () => {
    const doc = await docOf(at('&q=even%20%26'));
    assert.match(text(doc.body), /1–50 of 60/);
    assert.strictEqual(doc.querySelector('[name=q]').value, 'even &');
    const byPrice = Array.from(doc.querySelectorAll('th a')).find(a => /^price/.test(text(a))).getAttribute('href');
    const sorted = await docOf(byPrice);
    assert.deepStrictEqual(cellsOf(sorted, 3).slice(0, 2), ['82', '84'], 'numbers in the order of numbers');
    assert.match(text(Array.from(sorted.querySelectorAll('th a')).find(a => /^price/.test(text(a)))), /▲$/);
    const down = await docOf(Array.from(sorted.querySelectorAll('th a')).find(a => /^price/.test(text(a))).getAttribute('href'));
    assert.strictEqual(cellsOf(down, 3)[0], '200');
    const page2 = await docOf(link(down, 'Next'));
    assert.strictEqual(cellsOf(page2, 1).length, 10);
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
    assert.match(text(doc.body), /1 record added since then will be removed/);
    doc = await send(doc, 'Restore');
    assert.match(text(doc.body), /The data was restored\./);
    assert.deepStrictEqual((await q.all('items')).map(r => r.title), ['A']);
    doc = await send(doc, 'Create a backup');
    assert.match(text(doc.body), /The backup was made\./);
    assert.match(text(doc.body), /3 backups, /);
    doc = await send(doc, 'Delete this backup');
    assert.match(text(doc.body), /2 backups, /);
    const { address: again } = await q.check('items', 'title\nZ');
    doc = await send(await docOf(again), 'Cancel');
    assert.ok(doc.address.includes('/data/entity.html'));
    assert.match(text((await docOf(again)).body), /This check of a file has ended/);
});

test('the words of a search: up to 200 characters; longer ones are not searched for, and that is said', async () => {
    const q = await s.project(PAGE, { items: [{ id: '1', title: 'あ'.repeat(200) }, { id: '2', title: 'あ'.repeat(201) }, { id: '3', title: 'x' }] });
    const find = (words) => q.source('browse', `&entity=items&q=${encodeURIComponent(words)}`);
    assert.deepStrictEqual((await find(' ' + 'あ'.repeat(200) + ' ')).rows.map(r => r.id), ['1', '2']);
    for (const words of ['あ'.repeat(201), 'あ'.repeat(3000), 'a'.repeat(199) + '\u{1F600}b']) {
        const b = await find(words);
        assert.deepStrictEqual([b.total, b.hasSearch, b.notice], [3, false, 'The words to search for can have up to 200 characters. All records are shown.']);
        assert.ok(b.q.length <= 200 && b.q.isWellFormed() && words.startsWith(b.q), b.q);
        assert.ok(![b.self, b.clear, ...b.columns.map(c => c.href)].some(h => /[?&]q=/.test(h)), 'no link searches for a part of the words');
    }
    const address = `/data/entity.html?project=${q.id}&entity=items&q=${encodeURIComponent('漢'.repeat(200))}`;
    const r = await fetch(s.base + address, { headers: { Referer: s.base + address, Connection: 'close' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(new JSDOM(await r.text()).window.document.querySelector('[name=q]').maxLength, 200);
});

// Fields whose names no input of a form can have (電話番号)
const LIST = { 'a.html': FORM('members', '<input name="name"><input type="password" name="pw">') };
const browse = (q, more = '') => q.source('browse', `&entity=members${more}`);
const extrasOf = (b) => b.rows.map(r => r.extras.map(e => e.value));
const labels = (b) => b.columns.map(c => c.label);

test('a list with Japanese names: imported, seen, kept by "Edit", and changed with a table', async () => {
    const q = await s.project(LIST);
    await q.importFile('members', 'id,name,電話番号,備考\n1,A,090-1,メモ\n2,B,090-2,');
    const b = await browse(q);
    assert.deepStrictEqual(labels(b), ['id', 'name', 'pw', '電話番号', '備考', 'Created', 'Updated']);
    assert.deepStrictEqual(extrasOf(b), [['090-1', 'メモ'], ['090-2', '']]);
    const doc = await docOf(`/data/entity.html?project=${q.id}&entity=members`);
    assert.match(text(doc.body), /These fields can be seen but not edited here, because their names have characters other than A-Z, a-z, 0-9, "_", "-" and "\.": 電話番号, 備考\. To change them, use "Export CSV", correct the table, and import it with "Update records with the same id"\./);
    assert.match(text(doc.querySelector('details')), /Not editable here: 電話番号, 備考\. Saving keeps their values\./);
    assert.strictEqual(doc.querySelectorAll('details input[name="電話番号"]').length, 0);
    assert.ok(!text(Array.from(doc.querySelectorAll('.card')).find(c => /^Schema/.test(text(c)))).includes('電話番号'));
    await s.post(q.url('records/update', 'members') + '&id=1', { name: 'A2' });
    const first = (await q.all('members'))[0];
    assert.deepStrictEqual([first.name, first.電話番号, first.備考], ['A2', '090-1', 'メモ']);
    assert.strictEqual((await browse(q, `&q=${encodeURIComponent('メモ')}`)).total, 1);
    assert.deepStrictEqual((await browse(q, `&sort=${encodeURIComponent('電話番号')}&order=desc`)).rows.map(r => r.id), ['2', '1']);
    await q.importFile('members', (await q.exportFile('members')).bytes.toString().replace('090-2', '090-9'), { mode: 'update' });
    assert.deepStrictEqual(extrasOf(await browse(q)), [['090-1', 'メモ'], ['090-9', '']]);
});

test('names and values that may be passwords are in no part of the page, and are not found', async () => {
    const html = FORM('members', '<input name="name"><input type="password" name="暗証"><input type="password" name="鍵">');
    const file = { url: `/_sys/files/${'a'.repeat(22)}`, name: '写真.png' };
    const record = { id: '1', name: 'n', 暗証: 'SECRET1', 鍵: 'SECRET7', 暗証番号: 'SECRET2', 連絡先: { 暗証番号: 'SECRET3', list: [{ password: 'SECRET4', tel: '03' }] }, '{秘密}': 'SECRET5', 写真: file, 一覧: [{ パスワード: 'SECRET6' }, 'ok'] };
    const q = await s.project({ 'a.html': html }, { members: [record, { id: '2', name: 'm', 暗証番号: '' }] });
    const b = await browse(q);
    assert.deepStrictEqual(labels(b), ['id', 'name', '暗証', '鍵', '暗証番号', '連絡先', '{秘密}', '写真', '一覧', 'Created', 'Updated']);
    assert.deepStrictEqual(extrasOf(b), [['Hidden', 'Hidden', 'Hidden', '{"暗証番号":"Hidden","list":[{"password":"Hidden","tel":"03"}]}', 'Hidden', '写真.png', '[{"パスワード":"Hidden"},"ok"]'], ['', '', '', '', '', '', '']]);
    assert.strictEqual(b.rows[0].extras[5].fileUrl, `/_sys/studio/files/${'a'.repeat(22)}?project=${q.id}`);
    assert.match(b.extraNotice, /Values of fields whose names look like a password are not shown\.$/);
    assert.ok(!/暗証|鍵|秘密/.test(b.extraNotice));
    const address = `/data/entity.html?project=${q.id}&entity=members`;
    assert.ok(!/SECRET/.test(await s.page(address)));
    for (let i = 1; i < 8; i++) {
        const found = await browse(q, `&q=SECRET${i}`);
        assert.deepStrictEqual([found.total, found.notice], [0, ''], `SECRET${i}`);
    }
    assert.strictEqual((await browse(q, '&q=03')).total, 1);
    assert.strictEqual((await browse(q, '&q=Hidden')).total, 0);
    for (const name of ['暗証', '鍵', '暗証番号', '{秘密}', '連絡先', '一覧']) {
        const c = b.columns.find(x => x.label === name);
        assert.deepStrictEqual([c.canSort, (await browse(q, `&sort=${encodeURIComponent(name)}`)).sort], [false, ''], name);
    }
});

test('a value that is hidden in part: said on the screen, and its order cannot be asked for', async () => {
    const plain = { 'a.html': FORM('members', '<input name="name">') };
    const of = (...values) => values.map((v, i) => ({ id: String(i + 1), 連絡先: v, 備考: `b${3 - i}` }));
    const q = await s.project(plain, { members: of('1', { 暗証番号: '9' }, '5') });
    const sorted = (p, name) => browse(p, `&sort=${encodeURIComponent(name)}`).then(b => [b.sort, b.rows.map(r => r.id).join('')]);
    const none = (await browse(q)).rows.map(r => r.id).join('');
    const b = await browse(q);
    assert.deepStrictEqual(extrasOf(b).map(r => r[0]), ['1', '{"暗証番号":"Hidden"}', '5']);
    assert.match(b.extraNotice, /Values of fields whose names look like a password are not shown\.$/);
    assert.deepStrictEqual([await sorted(q, '連絡先'), await sorted(q, '備考')], [['', none], ['備考', '321']]);
    // Nothing is hidden: no notice, and the order works
    const open = await s.project(plain, { members: of({ passenger: '山田' }, { 電話: '1' }, { 暗証番号: '' }) });
    const o = await browse(open);
    assert.deepStrictEqual(extrasOf(o).map(r => r[0]), ['{"passenger":"山田"}', '{"電話":"1"}', '{"暗証番号":""}']);
    assert.doesNotMatch(o.extraNotice, /password/);
    assert.strictEqual((await sorted(open, '連絡先'))[0], '連絡先');
    // On a page that does not show the record, too
    const long = await s.project(plain, { members: Array.from({ length: 60 }, (_, i) => ({ id: String(i), 連絡先: i === 59 ? { 暗証番号: '9' } : 'x' })) });
    assert.strictEqual((await sorted(long, '連絡先'))[0], '');
});

test('names of passwords in full-width letters and half-width kana are hidden too', async () => {
    const names = ['ﾊﾟｽﾜｰﾄﾞ', 'ＰＡＳＳ１', 'ログインPW', 'ログインＰＷ', '会員pass'];
    const q = await s.project({ 'a.html': FORM('members', '<input name="name">') }, { members: [{ id: '1', name: 'n', ...Object.fromEntries(names.map(n => [n, 'SECRET'])), 乗客passenger: 'ok' }] });
    const b = await browse(q);
    assert.deepStrictEqual(extrasOf(b), [[...names.map(() => 'Hidden'), 'ok']]);
    assert.ok(!(await s.page(`/data/entity.html?project=${q.id}&entity=members`)).includes('SECRET'));
    assert.strictEqual((await browse(q, '&q=SECRET')).total, 0);
});

test('the forms cannot be read: no value of such a field is shown', async (t) => {
    const q = await s.project(LIST, { members: [{ id: '1', name: 'n', 電話番号: 'VALUE' }] });
    const scanner = require('../../server/schema-scanner.cjs');
    const real = scanner.scanProjectWriteSchema;
    t.after(() => { scanner.scanProjectWriteSchema = real; });
    scanner.scanProjectWriteSchema = async () => { throw new Error('unreadable'); };
    const b = await browse(q);
    assert.deepStrictEqual(extrasOf(b), [['Hidden']]);
    assert.ok(!JSON.stringify(b).includes('VALUE'));
});

test('odd names, many names, and no such names', async () => {
    const plain = { 'a.html': FORM('members', '<input name="name">') };
    const q = await s.project(plain, { members: [{ id: '1', name: 'n', 'a"b': 'v1', '番.号': 'v2', '{x}': 'v3', '<script>alert(1)</script>': 'v4', '備考 1': 'v5', _印: 'v6' }] });
    const b = await browse(q);
    assert.deepStrictEqual(extrasOf(b), [['v1', 'v2', 'v3', 'v4', 'v5']]);
    assert.deepStrictEqual(b.columns.filter(c => c.canSort).map(c => c.label), ['id', 'name', '備考 1', 'Created', 'Updated']);
    const page = await s.page(`/data/entity.html?project=${q.id}&entity=members`);
    assert.ok(!page.includes('<script>alert(1)'));
    assert.match(text(new JSDOM(page).window.document.querySelector('table.records')), /1 n v1v2v3v4v5/);
    const wide = await s.project(plain, { members: [{ id: '1', ...Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`項目${i}`, `v${i}`])) }] });
    const w = await browse(wide);
    assert.strictEqual(w.rows[0].extras.length, 200);
    assert.match(w.extraNotice, /項目0, .*項目19 \.\.\..*Only the first 200 of these fields are shown\.$/);
    assert.strictEqual((await browse(wide, '&q=v204')).total, 1);
    const none = await s.project(plain, { members: [{ id: '1', name: 'n', extra: 'x' }] });
    const n = await browse(none);
    assert.deepStrictEqual([labels(n), n.extraNotice, n.notEditable, extrasOf(n)], [['id', 'name', 'extra', 'Created', 'Updated'], '', '', [[]]]);
});

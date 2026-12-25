import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';

// Which password belongs to which row when an update replaces a list, and what is refused instead of losing one.
// Spec: docs/ja/data-api.md ("パスワードの項目"). Every case that is saved also checks another field with the value that was sent.
const require = createRequire(import.meta.url);
const fs = require('fs'); // the module object that the server uses (mocked below)
const { page, source, dom, withSite } = require('../helpers/private.cjs');
const { secretNames } = require('../../server/secret-names.cjs');
const { refusal } = require('../../server/messages.cjs');

const T = '_sys/data/t.json';
const REFUSED = 'refused';
const A = { n: 'A', pw: 'a' }, B = { n: 'B', pw: 'b' }, C = { n: 'C', pw: 'c' };
const n = (name) => ({ n: name });
const id = (i, item) => ({ id: i, ...item });
const g = (t, ...m) => ({ t, m });

// What the server does with an update, without the server
const update = (names, stored, sent, shown = []) => {
    const s = secretNames(names);
    const body = s.dropBlank(structuredClone(sent), new Set(shown), stored);
    const merged = s.refillLists(structuredClone(stored), { ...structuredClone(stored), ...body });
    return merged ? JSON.parse(JSON.stringify(merged)) : REFUSED;
};
const check = (cases, names) => {
    for (const [what, stored, sent, expected, shown] of cases) {
        const want = expected === REFUSED ? REFUSED : { title: 'T2', m: expected };
        assert.deepStrictEqual(update(names, { title: 'T', m: stored }, { title: 'T2', m: sent }, shown), want, what);
    }
};

const ROWS = [
    ['swapped', [A, B], [n('B'), n('A')], [B, A]],
    ['one deleted', [A, B], [n('B')], [B]],
    ['two deleted', [A, B, C], [n('B')], [B]],
    ['all deleted', [A, B], [], []],
    ['one added at the end', [A, B], [n('A'), n('B'), n('C')], [A, B, n('C')]],
    ['one added in front', [A, B], [n('C'), n('A'), n('B')], [n('C'), A, B]],
    ['one edited', [A, B], [n('X'), n('B')], [{ n: 'X', pw: 'a' }, B]],
    ['the only one edited', [A], [n('X')], [{ n: 'X', pw: 'a' }]],
    ['moved and deleted', [A, B, C], [n('C'), n('A')], [C, A]],
    ['moved and added', [A, B], [n('B'), n('N'), n('A')], [B, n('N'), A]],
    ['another one at the same place: an edit', [A, B], [n('A'), n('N')], [A, { n: 'N', pw: 'b' }]],
    ['swapped and edited', [A, B], [n('X'), n('A')], REFUSED],
    ['deleted and edited', [A, B], [n('X')], REFUSED],
    ['added and edited', [A, B], [n('A'), n('X'), n('C')], REFUSED],
    ['two edited', [A, B], [n('X'), n('Y')], REFUSED],
    ['the first deleted, one added', [A, B], [n('B'), n('N')], REFUSED],
    ['swapped and edited, typed again', [A, B], [{ n: 'X', pw: 'new' }, n('A')], [{ n: 'X', pw: 'new' }, A]],
    ['deleted and edited, typed again', [A, B], [{ n: 'X', pw: 'new' }], [{ n: 'X', pw: 'new' }]],
    ['deleted, one added with a password', [A, B], [n('B'), { n: 'N', pw: 'new' }], [B, { n: 'N', pw: 'new' }]]
];

test('a list without ids: the password stays with its row, or nothing is saved', () => check(ROWS, ['m.0.pw']));

test('a list without ids: rows without a password, with the same content, or with nothing but a password', () => check([
    ['no password to lose', [n('A'), B], [n('B'), n('X')], [B, n('X')]],
    ['no password at all', [n('A'), n('B')], [n('X')], [n('X')]],
    ['the same content twice, both stay', [A, { n: 'A', pw: '2' }], [n('A'), n('A')], [A, { n: 'A', pw: '2' }]],
    ['the same content twice, one deleted', [A, { n: 'A', pw: '2' }], [n('A')], REFUSED],
    ['the same content twice, one edited', [A, { n: 'A', pw: '2' }], [n('X'), n('A')], [{ n: 'X', pw: 'a' }, { n: 'A', pw: '2' }]],
    ['only passwords, one deleted', [{ pw: '1' }, { pw: '2' }], [{ pw: '' }], REFUSED],
    ['only passwords, one typed', [{ pw: '1' }, { pw: '2' }], [{ pw: '' }, { pw: 'z' }], [{ pw: '1' }, { pw: 'z' }]],
    ['only passwords, one added', [{ pw: '1' }], [{ pw: '' }, { pw: 'z' }], [{ pw: '1' }, { pw: 'z' }]],
    // eslint-disable-next-line no-sparse-arrays
    ['an entry that is no row after the stored ones', [A, B, null], [n('A'), n('X')], REFUSED],
    ['a position that was not sent', [A, B], [, n('X')], REFUSED],
    ['shown and emptied', [A, B], [{ n: 'A', pw: '' }, B], [{ n: 'A', pw: '' }, B], ['m.0.pw', 'm.1.pw']],
    ['shown, edited and moved', [A, B], [{ n: 'X', pw: 'b' }, A], [{ n: 'X', pw: 'b' }, A], ['m.0.pw', 'm.1.pw']]
], ['m.0.pw']));

test('a list with ids', () => check([
    ['swapped and edited', [id('1', A), id('2', B)], [id('2', n('X')), id('1', n('A'))], [id('2', { n: 'X', pw: 'b' }), id('1', A)]],
    ['deleted, edited and added', [id('1', A), id('2', B)], [id('2', n('X')), id('3', n('N'))], [id('2', { n: 'X', pw: 'b' }), id('3', n('N'))]],
    ['a number is the same as its text', [id(1, A), id(2, B)], [id('2', n('X')), id('1', n('Y'))], [id('2', { n: 'X', pw: 'b' }), id('1', { n: 'Y', pw: 'a' })]],
    ['another id is another row', [id('1', A)], [id('9', n('A'))], [id('9', n('A'))]],
    ['no id sent: deleted and edited', [id('1', A), id('2', B)], [n('X')], REFUSED],
    ['a new row without an id', [id('1', A)], [id('1', n('A')), n('N')], [id('1', A), n('N')]],
    ['one deleted, a new row without an id', [id('1', A), id('2', B)], [id('1', n('A')), n('N')], [id('1', A), n('N')]],
    ['one deleted, a new row with an empty id', [id('1', A), id('2', B)], [id('1', n('A')), id('', n('N'))], [id('1', A), id('', n('N'))]],
    ['one deleted, two new rows without an id', [id('1', A), id('2', B)], [id('1', n('A')), n('N'), n('M')], [id('1', A), n('N'), n('M')]],
    ['ids given to stored rows', [A, B], [id('1', n('A')), id('2', n('B'))], [id('1', A), id('2', B)]],
    ['ids given to stored rows, one edited', [A, B], [id('1', n('A')), id('2', n('X'))], [id('1', A), id('2', { n: 'X', pw: 'b' })]],
    ['the same id twice', [id('1', A), id('2', B)], [id('2', n('A')), id('2', n('B'))], REFUSED]
], ['m.0.pw']));

test('a row that was emptied and is filled in again needs its own password', () => {
    const E = { n: '', kind: 'x', ok: true, pw: 'b' }, plain = { n: 'A', kind: 'x', ok: false, pw: 'a' };
    const cases = [
        ['left empty', [{ ...plain, pw: '' }, { ...E, pw: '' }], [plain, E]],
        ['the other row edited', [{ ...plain, n: 'X', pw: '' }, { ...E, pw: '' }], [{ ...plain, n: 'X' }, E]],
        ['only the choices changed', [{ ...plain, pw: '' }, { ...E, kind: 'y', pw: '' }], [plain, { ...E, kind: 'y' }]],
        ['filled in', [{ ...plain, pw: '' }, { ...E, n: 'N', pw: '' }], REFUSED],
        ['filled in with a password', [{ ...plain, pw: '' }, { ...E, n: 'N', pw: 'new' }], [plain, { ...E, n: 'N', pw: 'new' }]]
    ];
    for (const kinds of [{ choices: ['m.0.kind', 'm.0.ok'] }, { mixed: ['m.0.kind', 'm.0.ok'] }]) for (const ids of [false, true]) {
        const rows = (list) => ids && list !== REFUSED ? list.map((r, i) => id(String(i + 1), r)) : list;
        for (const [what, sent, expected] of cases) {
            const s = secretNames(['m.0.pw']), stored = { title: 'T', m: rows([plain, E]) };
            const body = s.dropBlank({ title: 'T2', m: structuredClone(rows(sent)) }, new Set(), stored);
            const got = s.refillLists(stored, { ...structuredClone(stored), ...body }, kinds);
            assert.deepStrictEqual(got || REFUSED, expected === REFUSED ? REFUSED : { title: 'T2', m: rows(expected) }, `${what}, ids: ${ids}`);
        }
    }
    check([['a field that was never saved', [{ pw: 'a' }], [n('N')], [{ n: 'N', pw: 'a' }]]], ['m.0.pw']);
});

test('an emptied row in a form with a <select>; saving after a refusal drops the earlier message', async () => {
    const row = (i) => `<input name="m.${i}.n"><select name="m.${i}.kind"><option>x</option><option>y</option></select><input type="password" name="m.${i}.pw">`;
    const edit = page(`<form data-t-scope="r" method="POST" action="/${T}?_method=PUT"><input type="hidden" name="id"><input name="title">${row(0)}${row(1)}</form>`, source('r', 't?id=1&_limit=1'));
    const stored = { id: '1', title: 'T', m: [{ n: 'A', kind: 'x', pw: 'a' }, { n: 'B', kind: 'y', pw: 'b' }] };
    // The same inputs in other forms: outside the form, or of another kind
    const outside = page(`<form id="f" method="POST" action="/${T}"><input name="title"></form><select form="f" name="m.0.kind"><option>x</option></select><textarea form="f" name="m.0.n"></textarea>`);
    const typed = page(`<form method="POST" action="/${T}"><input name="m.0.kind"><select name="m.0.n"><option>A</option></select></form>`);
    for (const other of [null, outside, typed]) await withSite({ 'edit.html': edit, ...(other ? { '.old/add.html': other } : {}), [T]: [stored] }, { dev: true }, async ({ submit, record }) => {
        const url = '/edit.html?tab=2';
        assert.strictEqual((await submit(url, { 'm.1.n': '' })).status, 302);
        assert.deepStrictEqual((await record('t')).m[1], { n: '', kind: 'y', pw: 'b' });
        const refused = await submit(url, { 'm.1.n': 'N', title: 'T2' });
        assert.strictEqual(refused.status, 303);
        const back = refused.headers.get('location');
        assert.match(back, /[?&]error=/);
        assert.strictEqual((await record('t')).title, 'T');
        const saved = await submit(back, { 'm.1.n': 'N', 'm.1.pw': 'new', title: 'T2' });
        assert.strictEqual(saved.headers.get('location'), url);
        const { title, m } = await record('t');
        assert.deepStrictEqual({ title, m }, { title: 'T2', m: [stored.m[0], { n: 'N', kind: 'y', pw: 'new' }] });
    });
});

test('the content of rows is compared as a form sends it', () => {
    // stored: the other fields of row A as they are saved; sent: the same row, as a form sends it after the rows were swapped
    const same = (what, stored, sent, other = {}) => check([[what, [{ ...A, ...stored }, B], [{ n: 'B', ...other }, { n: 'A', ...sent }], [{ ...B, ...other }, { ...A, ...sent }]]], ['m.0.pw']);
    same('a field that is not sent', { memo: 'x' }, {});
    same('null is empty', { x: null }, { x: '' });
    same('false is empty', { x: false }, { x: '' });
    same('an empty list is empty', { x: [] }, { x: '' });
    same('a number is its text', { x: 5 }, { x: '5' });
    same('true is a checked box', { x: true }, { x: 'on' });
    same('line breaks', { x: 'a\nb' }, { x: 'a\r\nb' });
    same('a list of one value', { x: ['v'] }, { x: 'v' });
    same('a field inside that is not stored', { u: { q: 1 } }, { u: { q: '1', r: '' } }, { u: { q: '', r: '' } });
    check([['something else is another row', [{ ...A, x: '1' }, B], [n('B'), { n: 'A', x: '2' }], REFUSED]], ['m.0.pw']);
});

test('rows with several passwords: a row that is not known needs all of them typed', () => {
    // Two rows are stored and one is sent with another name, so it can be either of them
    const either = (what, names, first, second, sent, saved) => check([[what, [{ n: 'A', ...first }, { n: 'B', ...second }], [{ n: 'X', ...sent }], saved ? [{ n: 'X', ...sent }] : REFUSED]], names);
    const two = ['m.0.pw', 'm.0.p2'], group = ['m.0.u.pw'], pins = ['m.0.pins.0'];
    either('one of two', two, { pw: 'a' }, { p2: 'b' }, { pw: 'x' }, false);
    either('both', two, { pw: 'a' }, { p2: 'b' }, { pw: 'x', p2: 'y' }, true);
    either('an empty one is not needed', two, { pw: 'a', p2: '' }, { pw: 'b' }, { pw: 'x' }, true);
    either('null removes', two, { pw: 'a' }, { pw: 'b' }, { pw: null }, true);
    either('in a group, not sent', group, { u: { pw: 'a' } }, { u: { pw: 'b' } }, { u: { k: 1 } }, false);
    either('in a group, no group sent', group, { u: { pw: 'a' } }, { u: { pw: 'b' } }, {}, false);
    either('in a group, typed', group, { u: { pw: 'a' } }, { u: { pw: 'b' } }, { u: { pw: 'x' } }, true);
    either('in a group, null removes it', group, { u: { pw: 'a' } }, { u: { pw: 'b' } }, { u: null }, true);
    either('a list of passwords, typed', pins, { pins: ['1', '2'] }, { pins: ['3'] }, { pins: ['8', '9'] }, true);
    either('a list of passwords, too short', pins, { pins: ['1', '2'] }, { pins: ['3'] }, { pins: ['8'] }, false);
    either('a password that is a group, one key not sent', two, { pw: { a: '1', b: '2' } }, { pw: { a: '3' } }, { pw: { a: 'x' } }, false);
    either('a password that is a group, all keys sent', two, { pw: { a: '1', b: '2' } }, { pw: { a: '3' } }, { pw: { a: 'x', b: 'y' } }, true);
    const gap = (last) => Object.assign([], { 1: last });
    either('a list of passwords, one position not sent', pins, { pins: ['1', '2'] }, { pins: ['3', '4'] }, { pins: gap('9') }, false);
    either('nothing stored at that position', pins, { pins: [null, '2'] }, { pins: [null, '4'] }, { pins: [null, '9'] }, true);
    assert.deepStrictEqual(update(pins, { m: [{ n: 'A', pins: [null, '2'] }, { n: 'B', pins: [null, '4'] }] }, { m: [{ n: 'X', pins: gap('9') }] }), { m: [{ n: 'X', pins: [null, '9'] }] });
    const inner = Object.assign(['x'], { length: 2 });
    assert.deepStrictEqual(update(pins, { m: [{ n: 'A', pins: [['1', null]] }, { n: 'B', pins: [['2', null]] }] }, { m: [{ n: 'X', pins: [inner] }] }), { m: [{ n: 'X', pins: [['x', null]] }] });
    either('something else stored in one of the rows', pins, { pins: [['1', null]] }, { pins: 'z' }, { pins: [inner] }, false);
});

test('lists in lists, and something else in the place of a list or a group', () => {
    const cases = [
        ['a row inside edited', { g: [g('x', A, B)] }, { g: [g('x', n('A'), n('X'))] }, { g: [g('x', A, { n: 'X', pw: 'b' })] }],
        ['one row edited in each of two lists', { g: [g('x', A), g('y', B)] }, { g: [g('x', n('P')), g('y', n('Q'))] }, { g: [g('x', { n: 'P', pw: 'a' }), g('y', { n: 'Q', pw: 'b' })] }],
        ['a row inside deleted, one edited', { g: [g('x', A, B)] }, { g: [g('x', n('X'))] }, REFUSED],
        ['swapped outside, edited inside', { g: [g('x', A), g('y', B)] }, { g: [g('y', n('Q')), g('x', n('A'))] }, { g: [g('y', { n: 'Q', pw: 'b' }), g('x', A)] }],
        ['swapped outside and edited inside, nothing else to tell them', { g: [{ m: [A] }, { m: [B] }] }, { g: [{ m: [n('X')] }, { m: [n('A')] }] }, REFUSED],
        ['all the rows inside deleted', { g: [g('x', A), g('y', B)] }, { g: [g('x', n('A')), g('y')] }, { g: [g('x', A), g('y')] }]
    ];
    for (const [what, stored, sent, expected] of cases) assert.deepStrictEqual(update(['g.0.m.0.pw'], stored, sent), expected, what);

    const user = { user: { pw: 'u', k: 1 } };
    assert.strictEqual(update(['m.0.pw'], { m: [A, B] }, { m: { 0: n('A') } }), REFUSED);
    assert.strictEqual(update(['m.0.pw'], { m: [A] }, { m: 'x' }), REFUSED);
    assert.deepStrictEqual(update(['m.0.pw'], { m: [A] }, { m: null }), { m: null });
    assert.strictEqual(update(['user.pw'], user, { user: 'x' }), REFUSED);
    assert.deepStrictEqual(update(['user.pw'], user, { user: null }), { user: null });
    assert.deepStrictEqual(update(['user.pw'], { user: { k: 1 } }, { user: 'x' }), { user: 'x' }, 'no password in it');
});

test('every way to send up to four rows: a password never goes to another row and is never lost', () => {
    const stored = [A, B, C];
    let saved = 0, refused = 0;
    const go = (rows, left) => {
        if (left) { for (const x of ['A', 'B', 'C', 'X', 'Y']) go([...rows, x], left - 1); return; }
        const got = update(['m.0.pw'], { m: stored }, { m: rows.map(n) });
        if (got === REFUSED) { refused++; return; }
        saved++;
        // One row with another name, and the other two at their places: that row was edited
        const edited = rows.length === 3 && rows.filter((x, i) => x === stored[i].n).length === 2;
        for (const [i, row] of got.m.entries()) {
            const own = stored.find(s => s.n === row.n);
            if (row.pw) assert.ok((own && own.pw === row.pw) || (edited && stored[i].pw === row.pw), rows.join());
        }
        const lost = stored.some(s => !got.m.some(row => row.pw === s.pw));
        assert.ok(!lost || !got.m.some(row => !row.pw && !stored.some(s => s.n === row.n)), rows.join());
    };
    for (let k = 0; k <= 4; k++) go([], k);
    assert.deepStrictEqual([saved, refused], [94, 687]);
});

// --- Through the server ---
const row = (i) => `<input name="m.${i}.n"><input type="password" name="m.${i}.pw">`;
const EDIT = (attrs = '', rows = [0, 1, 2]) => page(`<form data-t-scope="r" method="POST" action="${T}?_method=PUT" enctype="multipart/form-data" ${attrs}><input type="hidden" name="id"><input name="title">${rows.map(row).join('')}<input type="file" name="photo"></form>`, source('r', 't?id=1&_limit=1'));
const STORED = (m) => ({ id: '1', title: 'T', m });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a form and JSON follow the same rules', async () => {
    for (const [what, stored, sent, expected] of ROWS.filter(([, , rows]) => rows.length)) {
        await withSite({ 'edit.html': EDIT(), [T]: [STORED(stored)] }, { dev: true }, async ({ submit, json, record, db }) => {
            const change = { title: 'T2', photo: undefined };
            for (const i of [0, 1, 2]) { change[`m.${i}.n`] = sent[i] && sent[i].n; change[`m.${i}.pw`] = sent[i] && (sent[i].pw || ''); }
            const check = async (r, status) => {
                assert.strictEqual(r.status, expected === REFUSED ? status : 302, what);
                const { title, m } = await record('t');
                assert.deepStrictEqual({ title, m }, expected === REFUSED ? { title: 'T', m: stored } : { title: 'T2', m: expected }, what);
            };
            await check(await submit('/edit.html', change), 303);
            await db.save('t', '1', STORED(stored));
            const r = await json('PUT', '/' + T + '?id=1', { title: 'T2', m: sent });
            await check(r, 400);
            if (expected === REFUSED) assert.deepStrictEqual(Object.keys(JSON.parse(r.body)), ['error'], what);
        });
    }
});

test('a refused update changes neither the record nor its files, and says what to do; a visitor may update a list', async () => {
    const files = { 'edit.html': EDIT('data-t-access="public"'), [T]: [STORED([A, B])] };
    await withSite(files, { dev: false }, async ({ dir, ask, base, record, submit }) => {
        const token = dom((await ask('/edit.html')).body);
        const send = (fields, name) => {
            const body = new FormData();
            for (const el of token.querySelectorAll('form input[type=hidden]')) body.append(el.name, el.value);
            for (const [k, v] of Object.entries(fields)) body.append(k, v);
            body.append('photo', new Blob([PNG], { type: 'image/png' }), name);
            return ask('/' + T + '?_method=PUT', { method: 'POST', body, headers: { Origin: base, Referer: base + '/edit.html' } });
        };
        const kept = { 'm.0.n': 'A', 'm.0.pw': '', 'm.1.n': 'B', 'm.1.pw': '' };
        assert.strictEqual((await send({ title: 'T2', ...kept }, 'one.png')).status, 302);
        const before = await record('t');
        const uploads = path.join(dir, '_sys', 'uploads');
        const list = () => fs.readdirSync(uploads).sort().map(f => [f, fs.statSync(path.join(uploads, f)).mtimeMs]);
        const stored = list();
        assert.ok(stored.length);
        assert.strictEqual(before.title, 'T2');
        assert.strictEqual(before.photo.name, 'one.png');

        const r = await send({ title: 'T3', 'm.0.n': 'X', 'm.0.pw': '', 'm.1.n': 'A', 'm.1.pw': '' }, 'two.png');
        assert.strictEqual(r.status, 303);
        assert.ok(decodeURIComponent(r.headers.get('location').replace(/\+/g, ' ')).includes(refusal('en', 'passwordList')), r.headers.get('location'));
        assert.deepStrictEqual(await record('t'), before, '_updated_at too');
        // The file that was being received is removed just after the answer
        for (let i = 0; i < 100 && list().length !== stored.length; i++) await new Promise(done => setTimeout(done, 50));
        assert.deepStrictEqual(list(), stored, 'no file added, none removed');

        const last = await submit('/edit.html', { title: 'T4', photo: undefined, 'm.0.n': 'B', 'm.1.n': 'A', 'm.2.n': undefined, 'm.2.pw': undefined });
        assert.strictEqual(last.status, 302);
        const after = await record('t');
        assert.deepStrictEqual([after.title, after.m, after.photo], ['T4', [B, A], before.photo]);
    });
});

test('the text of the refusal', () => {
    assert.strictEqual(refusal('ja', 'passwordList'), 'どの行のパスワードを残すか分からないため、保存しませんでした。並べ替え・追加・削除と、内容の変更は、1 つずつ分けて保存してください。変更した行と足した行のパスワードを入れて保存することもできます。');
    assert.strictEqual(refusal('en', 'passwordList'), 'Nothing was saved, because it is not clear which row each password belongs to. Reorder, add, remove and edit rows in separate saves, or enter the passwords of the changed and added rows.');
});

test('while the forms cannot be read: a list or a group is not replaced, the rest can be saved', async (t) => {
    const list = STORED([A, B]);
    await withSite({ 'edit.html': EDIT(), 'locked.html': page(''), [T]: [{ ...list, user: { k: 1 } }] }, { dev: true }, async ({ json, record, server }) => {
        const read = fs.readFileSync;
        t.mock.method(fs, 'readFileSync', function (p, ...rest) {
            if (String(p).endsWith('locked.html')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
            return read.call(this, p, ...rest);
        });
        server.invalidateWriteSchema();
        const put = async (body) => (await json('PUT', '/' + T + '?id=1', body)).status;
        assert.strictEqual(await put({ title: 'X', m: [n('A')] }), 500);
        assert.strictEqual(await put({ title: 'X', user: 'x' }), 500);
        assert.strictEqual((await record('t')).title, 'T');
        assert.strictEqual(await put({ title: 'T2', m: [A, B] }), 302, 'the same list');
        assert.deepStrictEqual([(await record('t')).title, (await record('t')).m], ['T2', [A, B]]);
    });
});

test('a list of 1000 rows with an input each is shown and saved in a few seconds', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ n: 'n' + i, pw: 'p' + i }));
    const files = { 'edit.html': EDIT('', many.map((_, i) => i)), [T]: [STORED(many)] };
    await withSite(files, { dev: true }, async ({ ask, json, record }) => {
        const timed = async (what, limit, fn) => { const from = Date.now(); const r = await fn(); assert.ok(Date.now() - from < limit, `${what}: ${Date.now() - from} ms`); return r; };
        assert.strictEqual((await timed('shown', 20000, () => ask('/edit.html'))).status, 200);
        for (const [what, rows] of [['same order', many], ['reversed', [...many].reverse()], ['the same content', many]]) {
            const r = await timed(what, 5000, () => json('PUT', '/' + T + '?id=1', { title: what, m: rows.map(x => n(x.n)) }));
            assert.strictEqual(r.status, 302, what);
            assert.deepStrictEqual([(await record('t')).title, (await record('t')).m], [what, rows]);
        }
    });
});

test('a long list where every row changed is compared in one pass', async () => {
    const rows = (count, make) => Array.from({ length: count }, (_, i) => make(i));
    const quick = (what, names, stored, sent, expected) => {
        const from = Date.now();
        assert.deepStrictEqual(update(names, { m: stored }, { m: sent }), expected === REFUSED ? REFUSED : { m: expected }, what);
        assert.ok(Date.now() - from < 3000, `${what}: ${Date.now() - from} ms`);
    };
    const N = 10000;
    const typed = rows(N, (i) => ({ n: 'b' + i, pw: 'q' + i }));
    quick('all changed, all typed', ['m.0.pw'], rows(N, (i) => ({ n: 'a' + i, pw: 'p' + i })), typed, typed);
    quick('all changed, one not typed', ['m.0.pw'], rows(N, (i) => ({ n: 'a' + i, pw: 'p' + i })), [...typed.slice(1), n('X')], REFUSED);
    quick('the same content, one deleted', ['m.0.pw'], rows(N, () => A), rows(N - 1, () => n('A')), REFUSED);
    quick('the same content, one deleted, all typed', ['m.0.pw'], rows(N, () => A), rows(N - 1, () => ({ n: 'A', pw: 'q' })), rows(N - 1, () => ({ n: 'A', pw: 'q' })));
    quick('one id on every row', ['m.0.pw'], rows(N, (i) => id(i, A)), rows(N, () => ({ id: 'z', n: 'A', pw: 'q' })), rows(N, () => ({ id: 'z', n: 'A', pw: 'q' })));
    quick('in a list in a list', ['g.0.m.0.pw', 'm.0.g.0.pw'], [{ t: 'x', g: rows(N, (i) => ({ n: 'a' + i, pw: 'p' })) }], [{ t: 'y', g: typed }], [{ t: 'y', g: typed }]);

    // Every row holds other ones of 13 passwords
    const some = (i) => Object.fromEntries(rows(13, (k) => ['p' + k, 'p']).filter((_, k) => (i + 1) >> k & 1));
    const all = rows(5000, (i) => ({ n: 'b' + i, ...Object.fromEntries(rows(13, (k) => ['p' + k, 'q'])) }));
    quick('other passwords in every row', ['m.0.p{i}'], rows(5000, (i) => ({ n: 'a' + i, ...some(i) })), all, all);

    const files = { 'edit.html': EDIT(), [T]: [STORED(rows(3000, (i) => ({ n: 'a' + i, pw: 'p' + i })))] };
    await withSite(files, { dev: true }, async ({ json, record }) => {
        const from = Date.now();
        assert.strictEqual((await json('PUT', '/' + T + '?id=1', { title: 'T2', m: typed.slice(0, 3000) })).status, 302);
        assert.ok(Date.now() - from < 5000, `through the server: ${Date.now() - from} ms`);
        const { title, m } = await record('t');
        assert.deepStrictEqual({ title, m }, { title: 'T2', m: typed.slice(0, 3000) });
    });
});

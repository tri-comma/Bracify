import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const scanner = require('../../server/schema-scanner.cjs');
const { parseCsv, parseJson, guard, csvLine } = require('../../server/transfer-format.cjs');
const { describeEntity, cellText, valueAt } = require('../../server/transfer-fields.cjs');
const { planImport, recordsOf, looksLikePassword } = require('../../server/transfer-plan.cjs');
const { tempDir, removeTempDirs } = require('../helpers/studio.cjs');
const { FORM } = require('../helpers/transfer.cjs');
const { readInclude } = require('../../server/public-path.cjs');

// Import of data (#131): what an import would do, worked out before anything is written. docs/ja/data-transfer.md

test.after(removeTempDirs);
const NOW = new Date('2026-12-25T00:00:00.000Z');

// inputs: the form of the entity; records: the stored ones ({ id, ... })
async function entityOf(inputs, records = []) {
    const dir = tempDir('bracify-plan-');
    fs.writeFileSync(path.join(dir, 'a.html'), FORM('items', inputs));
    const schema = await scanner.scanProjectWriteSchema(dir, (p) => readInclude(dir, p, null, () => { }), { warn: () => { } });
    const stored = new Map(records.map(({ id, ...r }) => [id, { record: r, json: JSON.stringify(r) }]));
    const info = describeEntity({ schema, entity: 'items', scanned: scanner.scan(dir).find(e => e.entity === 'items').fields, records: Array.from(stored.values(), s => s.record) });
    const csv = () => {
        const columns = [{ name: 'id', path: ['id'] }, ...info.columns, { name: '_created_at', path: ['_created_at'] }, { name: '_updated_at', path: ['_updated_at'] }];
        return csvLine(columns.map(c => guard(c.name))) + records.map(r => csvLine(columns.map(c => cellText(info.shownValue(c.path, valueAt(r, c.path)), c)))).join('');
    };
    const plan = async (text, options = {}, single = false) => {
        const file = /^\s*[[{]/.test(text) ? { type: 'json', ...parseJson(text) } : { type: 'csv', ...parseCsv(text) };
        const p = await planImport(file, info, stored, single, { mode: 'add', dates: 'ymd', mapping: [], ...options });
        return Object.assign(p, { records: p.errorCount ? null : recordsOf(p, NOW).map(({ id, json }) => ({ id, ...JSON.parse(json) })) });
    };
    return { info, csv, plan };
}
const LOST = /^These fields get no values from the file, so their values are removed from every record: price$/m;
const INPUTS = '<label>商品名 <input name="title" required maxlength="10"></label><input type="number" name="price" min="0"><input type="date" name="day"><input type="time" name="at"><input type="datetime-local" name="when"><input type="checkbox" name="ok"><select name="tags" multiple><option>red</option><option>blue</option></select><input name="meta.isbn"><textarea name="body"></textarea>';
const one = async (cell, name, options, before) => {
    const e = await entityOf(INPUTS, before ? [{ id: '1', title: 'A', ...before }] : []);
    const p = await e.plan(csvLine(['id', 'title', name]) + csvLine(['1', 'A', cell]), { mode: 'update', ...options });
    return p.errorCount ? p.errors : p.records.length ? valueAt(p.records[0], name.split('.')) : 'unchanged';
};

test('a CSV that was exported and not touched changes nothing, whatever the values are', async () => {
    const values = ['A', '=1+1', "'=1", "'", '007', '1.10', '1-2-3', '2026-12', 'true', 'a\r\nb', 'a\nb', 'a\rb', '"q", x', ' space ', '', '\t', '09012345678', '1E10', '{title}', '<script>', '😀'];
    const records = [
        ...values.map((v, i) => ({ id: `t${i}`, title: v, meta: { isbn: v }, extra: v, _created_at: '2026-01-01T00:00:00.000Z', _updated_at: '2026-01-02T00:00:00.000Z' })),
        { id: 'n1', title: 'n', price: 123456789012, ok: true, tags: ['red', 'blue'], day: '2026-01-05', at: '09:30', when: '2026-01-05T09:30' },
        { id: 'n2', title: 'n', price: -0.1, ok: false, tags: [], extra: null, _own: 'x' },
        { id: 'n3', title: 'n', price: '12a', ok: 'on', tags: 'red', day: 'soon', extra: { a: { b: [1, { c: null }] } } }, // older data, before a form was changed
        { id: 'n4', title: 5, price: 1e21, extra: 5, meta: 'text' }, { id: 'n5', extra: true, meta: {} }, { id: '007', title: 'x' }, { id: "'=x", title: 'x', 'a.b': 1 }
    ];
    const e = await entityOf(INPUTS, records);
    for (const mode of ['update', 'replace']) {
        for (const end of ['\r\n', '\n']) {
            const p = await e.plan(e.csv().split('\r\n').join(end), { mode });
            assert.deepStrictEqual(p.errors, [], mode);
            assert.deepStrictEqual(p.counts, { added: 0, updated: 0, unchanged: records.length, skipped: 0, removed: 0 }, mode + JSON.stringify([end, p.changes]));
            assert.strictEqual(p.canImport, false);
        }
    }
    const json = JSON.stringify(records);
    assert.strictEqual((await e.plan(json, { mode: 'replace' })).counts.unchanged, records.length);
    // Into empty data, a JSON gives the same records
    const empty = await entityOf('<input name="other">');
    const sent = records.filter(r => r.price !== 1e21); // a whole number that JSON cannot hold exactly
    const fresh = await empty.plan(JSON.stringify(sent));
    assert.deepStrictEqual(fresh.errors, []);
    assert.deepStrictEqual(fresh.records.map(({ _created_at, _updated_at, ...r }) => r), sent.map(({ _created_at, _updated_at, ...r }) => r));
    assert.deepStrictEqual([fresh.records[0]._created_at, fresh.records[0]._updated_at, fresh.records.at(-1)._created_at], ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', NOW.toISOString()]);
});

test('values: numbers, checkboxes, lists, dates and times', async () => {
    for (const [cell, value] of [['1200', 1200], ['-0', 0], ['1,200', 1200], ['1,200.5', 1200.5], ["'123456789012", 123456789012], [' 5 ', 5], ['1e3', ['Row 2: price has lost digits in the spreadsheet (such as 4.90123E+12). Export the data again, and leave this column as it is: "1e3"']],
        ['12a', ['Row 2: price must be a number: "12a"']], ['1,2', ['Row 2: price must be a number: "1,2"']], ['0x10', ['Row 2: price must be a number: "0x10"']], ['99999999999999999999', ['Row 2: price is a number that is too large: "99999999999999999999"']]]) assert.deepStrictEqual(await one(cell, 'price'), value, cell);
    assert.match((await one('-1', 'price'))[0], /^Row 2: price .*"-1"$/);
    assert.match((await one('1'.repeat(1000000), 'price'))[0], /must be a number: "1{100}\.\.\."$/);
    for (const [cell, value] of [['TRUE', true], ['true', true], ['1', true], ['FALSE', false], ['0', false]]) assert.strictEqual(await one(cell, 'ok'), value, cell);
    assert.match((await one('maybe', 'ok'))[0], /ok/);
    for (const [cell, value] of [['["red","blue"]', ['red', 'blue']], ['red', ['red']]]) assert.deepStrictEqual(await one(cell, 'tags'), value, cell);
    assert.match((await one('green', 'tags'))[0], /tags/);
    assert.match((await one('["red"', 'tags'))[0], /must be one value or a list/);
    for (const [cell, order, value] of [['2026/1/5', 'ymd', '2026-01-05'], ['1/5/2026', 'mdy', '2026-01-05'], ['1/5/2026', 'dmy', '2026-05-01'], ['2026-01-05', 'mdy', '2026-01-05'], ["'2026-01-05", 'ymd', '2026-01-05']]) assert.strictEqual(await one(cell, 'day', { dates: order }), value, cell + order);
    for (const [cell, order] of [['1/5/2026', 'ymd'], ['12/25/2026', 'dmy'], ['30/2/2026', 'ymd'], ['soon', 'ymd']]) assert.match((await one(cell, 'day', { dates: order }))[0], /^Row 2: day is not a date in the chosen "Date order"/, cell + order);
    for (const [cell, order] of [['2026/2/30', 'ymd'], ['2/30/2026', 'mdy'], ['30/2/2026', 'dmy'], ['2026-02-30', 'dmy']]) assert.deepStrictEqual(await one(cell, 'day', { dates: order }), [`Row 2: day is not a day that exists: "${cell}"`], order);
    assert.match((await one('2026/2/30 9:30', 'when'))[0], /when is not a day that exists/);
    assert.match((await one('2026/2/3 99:30', 'when'))[0], /when is not a date and time in the chosen/);
    for (const [cell, value] of [['9:30', '09:30'], ['09:30:00', '09:30'], ['9:30 PM', '21:30'], ['12:05 am', '00:05']]) assert.strictEqual(await one(cell, 'at'), value, cell);
    assert.match((await one('25:00', 'at'))[0], /is not a time/);
    assert.strictEqual(await one('1/5/2026 9:30', 'when', { dates: 'mdy' }), '2026-01-05T09:30');
    for (const cell of ['#####', '#NAME?', '#REF!']) assert.match((await one(cell, 'body'))[0], /broken by the spreadsheet/);
    assert.match((await one('x'.repeat(32767), 'body'))[0], /32,767 characters/);
    assert.strictEqual((await one('x'.repeat(30000), 'body')).length, 30000);
    assert.strictEqual(await one('901234', 'meta.isbn'), '901234');
});

test('empty cells: no value when added, removed when updated; the forms check what changes', async () => {
    assert.strictEqual(await one('', 'price'), undefined);
    assert.strictEqual(await one('', 'price', {}, { price: 5 }), undefined);
    assert.strictEqual(await one('', 'body', {}, { body: 'x' }), '');
    assert.strictEqual(await one('', 'ok', {}, { ok: true }), false);
    const e = await entityOf(INPUTS, [{ id: '1', title: 'A', price: 1 }, { id: '2', title: 'much longer than ten', price: 1 }]);
    assert.match((await e.plan('id,title\n1,', { mode: 'update' })).errors[0], /^Row 2: .*required/i);
    assert.match((await e.plan('id,title\n1,12345678901x', { mode: 'update' })).errors[0], /^Row 2: .*10/);
    assert.deepStrictEqual((await e.plan('id,price\n2,2', { mode: 'update' })).counts.updated, 1, 'a value that broke a rule before and is not touched is no error');
    const many = await e.plan('title\n' + ',\n'.repeat(0) + Array.from({ length: 60 }, () => 'toolongtoolong').join('\n'));
    assert.deepStrictEqual([many.errors.length, many.errorCount, many.canImport, many.records], [50, 60, false, null]);
});

test('the modes: add, update, replace; ids and times', async () => {
    const T = '2026-01-01T00:00:00.000Z';
    const e = await entityOf(INPUTS, [{ id: '1', title: 'A', price: 1, _created_at: T, _updated_at: T }, { id: '2', title: 'B', price: 2 }]);
    const add = await e.plan('id,title\n1,X\n3,C\n,D');
    assert.deepStrictEqual(add.counts, { added: 2, updated: 0, unchanged: 0, skipped: 1, removed: 0 });
    assert.deepStrictEqual(add.records.map(r => [r.title, r._created_at]), [['C', NOW.toISOString()], ['D', NOW.toISOString()]]);
    assert.match(add.records[1].id, /^[0-9a-z]{12,}$/);
    const all = await e.plan(e.csv());
    assert.deepStrictEqual([all.allSkipped, all.canImport], [true, false]);
    const update = await e.plan('id,title,_created_at,_updated_at\n1,X,2020-01-01T00:00:00.000Z,\n3,C,2020-01-01T00:00:00.000Z,yesterday', { mode: 'update' });
    assert.deepStrictEqual(update.records, [{ id: '1', title: 'X', price: 1, _created_at: T, _updated_at: NOW.toISOString() }, { id: '3', title: 'C', _created_at: '2020-01-01T00:00:00.000Z', _updated_at: NOW.toISOString() }]);
    assert.match(update.warnings.join(), /Row 3: the time in _updated_at cannot be read/);
    assert.deepStrictEqual(update.changes, [{ id: '1', fields: [{ name: 'title', before: 'A', after: 'X' }] }]);
    const replace = await e.plan('id,title\n2,B\n1,A', { mode: 'replace' });
    assert.deepStrictEqual(replace.records.map(r => [r.id, r.price]), [['2', undefined], ['1', undefined]], 'the order of the file; the column that is not in it goes');
    assert.match(replace.warnings.join('\n'), LOST);
    assert.match((await e.plan('id,title,price\n2,B,3\n1,A,4', { mode: 'replace', mapping: [undefined, undefined, 'skip'] })).warnings.join('\n'), LOST);
    assert.match((await e.plan('[{"id":"2","title":"B"},{"id":"1","title":"A"}]', { mode: 'replace' })).warnings.join('\n'), LOST);
    assert.deepStrictEqual([(await e.plan('id,title,price\n2,B,2', { mode: 'replace' })).removedIds], [['1']]);
    for (const text of ['title\nA', 'id,title\n,A']) assert.match((await e.plan(text, { mode: 'update' })).errors[0], /has no id/, text);
    for (const [id, message] of [['1', /same as in row 2/], [' 5', /space/], ['a{x}', /\{ and \}/], ['x'.repeat(201), /longer than 200/], ['1E+15', /cannot be read/], ['a\u0001', /character/], ['__default__', /one record/]]) assert.match((await e.plan(csvLine(['id', 'title']) + csvLine(['1', 'Z']) + csvLine([id, 'Y']), { mode: 'update' })).errors[0] || '', message, id);
    for (const text of ['id,title\n', '[]']) for (const mode of ['add', 'replace']) assert.match((await e.plan(text, { mode })).errors[0], /no records/);
});

test('columns: names, labels, choices, and what cannot be used', async () => {
    const e = await entityOf(INPUTS, [{ id: '1', title: 'A' }]);
    const go = async (header, options) => (await e.plan(header + '\n' + header.split(',').map((_, i) => i || 'A').join(','), options));
    const names = async (header, mapping = []) => (await go(header, { mapping })).columns.map(c => c.name);
    assert.deepStrictEqual(await names('商品名,PRICE, day '), ['title', 'price', 'day']);
    assert.deepStrictEqual(await names('title,memo'), ['title', 'memo']);
    assert.deepStrictEqual(await names('title,memo', [undefined, 'skip']), ['title', null]);
    assert.deepStrictEqual(await names('memo,x', [{ name: 'title' }]), ['title', 'x']);
    assert.deepStrictEqual(await names('title,Password'), ['title', null], 'a name like that of a password is not imported at first');
    const chosen = await go('title,Password', { mapping: [undefined, 'new'] });
    assert.match(chosen.warnings.join('\n'), /Password: no form of the project has a password field with this name, so the values would be saved, exported and shown like any other text\./);
    assert.doesNotMatch(chosen.warnings.join('\n'), /Hidden/);
    const HIDDEN = /^暗証番号: no form of the project has a password field with this name, so the values would be saved and exported like any other text\. The Data screen shows them as "Hidden"\.$/m;
    const both = (await go('title,Password,暗証番号', { mapping: [undefined, 'new', 'new'] })).warnings.join('\n');
    assert.match(both, HIDDEN);
    assert.match(both, /^Password: no form.*shown like any other text\.$/m);
    assert.match((await e.plan('[{"title":"A","暗証番号":"1"}]')).warnings.join('\n'), HIDDEN);
    assert.deepStrictEqual(await names('title,ﾊﾟｽﾜｰﾄﾞ,ログインPW,passenger'), ['title', null, null, 'passenger']);
    for (const bad of ['__proto__', 'constructor', 'a.__proto__.b', 'prototype', '_secret', 'a..b', 'x'.repeat(201)]) assert.deepStrictEqual(await names(`title,${bad}`, [undefined, 'new']), ['title', null], bad);
    const twice = await go('title,title'), same = await go('title,商品名');
    assert.deepStrictEqual([twice.errors, twice.errorCount, twice.canImport], [['The column "title" is in the file twice.'], 1, false]);
    assert.deepStrictEqual([same.errors, same.errorCount, same.canImport], [['The columns "title" and "商品名" both go to "title". Choose "Do not import" for one of them.'], 1, false]);
    assert.match((await go('title,meta,meta.isbn')).errors.join(), /one is a part of the other/);
    assert.match((await e.plan('title,\nA,x')).errors.join(), /Column 2 has no name/);
    assert.match((await e.plan('[{"title":"A","__proto__":{"x":1}}]')).errors.join(), /"__proto__", which cannot be used/);
    assert.match((await e.plan('[{"title":"A","meta":{"constructor":1}}]')).errors.join(), /"constructor", which cannot be used/);
    assert.match((await e.plan('[{"title":"A","n":12345678901234567890}]')).errors.join(), /too many digits/);
    assert.strictEqual({}.x, undefined);
});

test('which names look like a password', () => {
    for (const name of ['password', 'Password2', 'userPassword', 'PASSWD', 'passcode', 'passphrase', 'pwd', 'login_pwd', 'pass', 'PASS1', 'user_pass', 'userPass', 'loginpass', 'passhash', 'passHint', 'passport pass',
        'pw', 'PW', 'pw2', 'user_pw', 'loginpw', 'userPw', 'pwHash', 'ログインPW', '会員pw', 'PW（予備）', 'ＰＷ', 'ログインＰＷ', 'ＰＡＳＳ１', 'ｐａｓｓｗｏｒｄ',
        'パスワード', 'ﾊﾟｽﾜｰﾄﾞ', '旧ﾊﾟｽﾜｰﾄﾞ', 'パスワード'.normalize('NFD'), 'パスコード', '暗証番号', '秘密の答え']) assert.strictEqual(looksLikePassword(name), true, name);
    for (const name of ['passenger', 'passengers', 'Passenger1', '乗客passenger', 'passage', 'passport', 'passportNo', 'passive', 'passion', 'passing', 'passed', 'compass', 'Compass', 'encompass', 'bypass', 'overpass', 'underpass', 'surpass', 'trespass',
        'upward', 'UPWARD', 'shipwreck', 'power', 'PWR', 'name', 'パス', 'バスパス', '電話番号', 'ﾃﾞﾝﾜ', '']) assert.strictEqual(looksLikePassword(name), false, name);
});

test('passwords and files are never read; the stored ones stay', async () => {
    const inputs = '<label>名前 <input name="name"></label><label>Code <input type="password" name="pw"></label><label>Code <input name="code"></label><input type="password" name="staff.0.pin"><input type="file" name="photo"><input name="note">';
    const photo = { url: `/_sys/files/${'a'.repeat(22)}`, name: 'p.png', type: 'image/png', size: 1 };
    const e = await entityOf(inputs, [{ id: '1', name: 'A', pw: 'OLDPW', staff: [{ n: 'x', pin: 'OLDPIN' }], photo }]);
    assert.ok(!/OLDPW|OLDPIN|,pw/.test(e.csv()), e.csv());
    for (const header of ['pw', 'PW', ' pw ', 'Code', 'photo', 'staff.0.pin']) {
        const p = await e.plan(csvLine(['id', 'name', header]) + csvLine(['1', 'B', 'NEWPW']), { mode: 'update', mapping: [undefined, undefined, 'new'] });
        assert.strictEqual(p.columns[2].locked, true, header);
        assert.ok(!JSON.stringify({ ...p, puts: 0 }).includes('NEWPW'), header);
        assert.deepStrictEqual([p.records[0].pw, p.records[0].staff[0].pin, p.records[0].name], ['OLDPW', 'OLDPIN', 'B'], header);
    }
    for (const mode of ['update', 'replace']) {
        const p = await e.plan(JSON.stringify([{ id: '1', name: 'B', pw: 'NEWPW', Pw: 'NEWPW', staff: [{ n: 'x', pin: 'NEWPW' }], photo: { url: `/_sys/files/${'b'.repeat(22)}`, name: 'x' } }, { id: '2', name: 'C', pw: 'NEWPW' }]), { mode });
        assert.deepStrictEqual(p.errors, [], mode);
        assert.ok(!JSON.stringify(p).includes('NEWPW'), mode);
        assert.ok(!/OLDPW|OLDPIN/.test(JSON.stringify({ ...p, puts: 0, records: 0 })), mode);
        assert.deepStrictEqual([p.records[0].pw, p.records[0].staff, p.records[0].photo, p.records[1].pw], ['OLDPW', [{ n: 'x', pin: 'OLDPIN' }], photo, undefined], mode);
        assert.match(p.warnings.join('\n'), /^Passwords are not imported: pw, Pw, staff\.pin\. The stored ones stay\.\nFiles are not imported: photo\. The stored ones stay\. Add new ones with a form of the project\.$/m);
    }
    const two = await entityOf(inputs, [{ id: '1', name: 'A', staff: [{ n: 'x', pin: 'P1' }, { n: 'y', pin: 'P2' }] }]);
    const lost = await two.plan(JSON.stringify([{ id: '1', name: 'A', staff: [{ n: 'z' }, { n: 'w' }] }]), { mode: 'update' });
    assert.match(lost.errors.join(), /^Record 1: a stored password or file would be lost/, 'it is not known whose password it was');
    const gone = await e.plan('id,name\n5,X', { mode: 'replace' });
    assert.match(gone.warnings.join('\n'), /The passwords of 1 record that is not in the file are removed with it\.\n1 uploaded file of the removed records stays/);
});

test('data that holds one record takes a file with one record, with or without an id', async () => {
    const e = await entityOf('<input name="site"><input name="tel">', [{ id: '__default__', site: 'A', tel: '1' }]);
    for (const text of ['{"site":"B"}', '[{"site":"B"}]', 'site\nB', 'id,site\n__default__,B', 'id,site\n,B']) {
        const p = await e.plan(text, { mode: 'add' }, true);
        assert.deepStrictEqual(p.records.map(({ _updated_at, ...r }) => r), [{ id: '__default__', site: 'B', tel: '1' }], text);
    }
    assert.match((await e.plan('site\nB\nC', {}, true)).errors[0], /must hold one record too/);
    assert.match((await e.plan('id,site\n7,B', {}, true)).errors[0], /Leave the id empty/);
    const list = await entityOf('<input name="site">', [{ id: '1', site: 'A' }]);
    assert.match((await list.plan('{"site":"B"}')).errors[0], /one record without \[ \]/);
    const empty = await entityOf('<input name="site">');
    assert.deepStrictEqual((await empty.plan('{"site":"B"}')).records.map(r => r.id), ['__default__']);
});

test('what a spreadsheet may have broken is pointed out', async () => {
    const e = await entityOf('<input name="code">', [{ id: '1', code: '0123' }]);
    assert.match((await e.plan('id,code\n1,123', { mode: 'update' })).warnings.join(), /Row 2: code may have lost the 0 at its start/);
    assert.match((await e.plan('id,code\n1,1.23E+11', { mode: 'update' })).warnings.join(), /Row 2: code may have lost digits/);
});

test('a group with a stored password in it cannot become null', async () => {
    const e = await entityOf('<input name="title"><input name="who.name"><input type="password" name="who.pw"><input name="m.0.n"><input type="password" name="m.0.in.pw">',
        [{ id: '1', title: 'A', who: { name: 'N', pw: 'P1' }, m: [{ n: 'x', in: { pw: 'P2' } }] }]);
    const base = { id: '1', title: 'Z', who: { name: 'N' }, m: [{ n: 'x', in: {} }] };
    for (const mode of ['update', 'replace']) {
        for (const change of [{ who: null }, { m: [{ n: 'x', in: null }] }]) assert.match((await e.plan(JSON.stringify([{ ...base, ...change }]), { mode })).errors.join(), /a stored password or file would be lost/, mode + JSON.stringify(change));
        const { records: [r] } = await e.plan(JSON.stringify([base]), { mode });
        assert.deepStrictEqual([r.title, r.who.pw, r.m[0].in.pw], ['Z', 'P1', 'P2'], mode);
    }
});

test('the name of a field comes before the label of a password or a file; a password is still never read', async () => {
    const photo = { url: `/_sys/files/${'a'.repeat(22)}`, name: 'cv.pdf' };
    const e = await entityOf('<label>Resume<input type="file" name="cv"></label><textarea name="resume"></textarea><label>note<input type="password" name="pw"></label><input name="note"><label>PIN<input type="password" name="PIN2"></label>', [{ id: '1', cv: photo, resume: 'old', pw: 'OLDPW', note: 'n' }]);
    const p = await e.plan(e.csv().replace('old', 'new'), { mode: 'update' });
    assert.deepStrictEqual([p.records[0].resume, p.records[0].cv, p.records[0].pw], ['new', photo, 'OLDPW']);
    const same = await e.plan(e.csv(), { mode: 'replace' });
    assert.deepStrictEqual([same.counts.unchanged, same.warnings.join().includes('removed from every record')], [1, false]);
    const read = await e.plan('id,note,pw,Resume,PIN,cv\n1,x,SENT,SENT,SENT,SENT', { mode: 'update', mapping: [undefined, undefined, 'new', 'new', { name: 'note' }, 'new'] });
    assert.deepStrictEqual(read.columns.map(c => c.locked), [false, false, true, true, true, true]);
    assert.ok(!JSON.stringify(read).includes('SENT'));
    assert.deepStrictEqual([read.records[0].note, read.records[0].pw], ['x', 'OLDPW']);
});

test('the ids 05 and \'05 are two records', async () => {
    const e = await entityOf('<input name="title">', [{ id: '05', title: 'A' }, { id: "'05", title: 'B' }]);
    assert.deepStrictEqual((await e.plan(e.csv(), { mode: 'update' })).counts.unchanged, 2);
    assert.deepStrictEqual((await e.plan("id,title\n''05,X", { mode: 'update' })).records.map(r => [r.id, r.title]), [["'05", 'X']]);
    assert.deepStrictEqual((await e.plan("id,title\n'05,X", { mode: 'update' })).records.map(r => [r.id, r.title]), [['05', 'X']]);
    assert.deepStrictEqual((await e.plan('id,title\n05,X', { mode: 'update' })).records.map(r => [r.id, r.title]), [['05', 'X']]);
});

test('decimal places that cannot be kept are pointed out', async () => {
    const e = await entityOf('<input type="number" name="n">');
    const warned = async (n) => (await e.plan(csvLine(['n']) + csvLine([n]))).warnings.join().includes('Row 2: n has more digits than can be kept, so the last ones change.');
    for (const n of ['12345678901234.5678', '0.12345678901234567890', "'0.300000000000000001"]) assert.strictEqual(await warned(n), true, n);
    for (const n of ['1.50', '-0.10', '1,200.50', "'0.30000000000000004", "'1.5e-7", '5.', '.5', '0', '0.000', '100', '-12.340']) assert.strictEqual(await warned(n), false, n);
    // The longest number that is accepted (100 characters), with zeros at the end and with zeros in the middle
    assert.strictEqual(await warned(`0.1${'0'.repeat(97)}`), false);
    assert.strictEqual(await warned(`0.1${'0'.repeat(96)}1`), true);
});

test('"Add new records": a record that is skipped is not checked, but its id is', async () => {
    const e = await entityOf(INPUTS, [{ id: '1', title: 'A' }]);
    const p = await e.plan('id,title,price\n1,much longer than ten,x\n2,B,5');
    assert.deepStrictEqual([p.errors, p.counts.skipped, p.counts.added], [[], 1, 1]);
    assert.match((await e.plan('id,title\n1,A\n1,B')).errors.join(), /^Row 3: the id "1" is the same as in row 2/);
    assert.match((await e.plan('id,title,price\n1,A,1\n2,B,x')).errors.join(), /^Row 3: price must be a number/);
});

test('"Not imported" is only said about values that are there, and that are not the stored ones', async () => {
    const inputs = '<input name="name"><input type="password" name="pw"><input type="file" name="photo"><input type="file" name="docs" multiple><input type="file" name="list.0.pic">';
    const file = (c, name) => ({ url: `/_sys/files/${c.repeat(22)}`, name, type: 'image/png', size: 1 });
    const record = { id: '1', name: 'A', pw: 'OLDPW', photo: file('a', '=p.png'), docs: [file('b', 'x.pdf'), file('c', 'y.pdf')], list: [{ pic: file('d', 'z.png') }] };
    const e = await entityOf(inputs, [record, { id: '2', name: 'B' }]);
    const about = (p) => p.warnings.filter(w => /not imported/.test(w));
    const { pw, ...exported } = record;
    for (const mode of ['update', 'replace']) {
        assert.deepStrictEqual(about(await e.plan(e.csv().replace('B', 'C'), { mode })), [], mode);
        assert.deepStrictEqual(about(await e.plan(JSON.stringify([{ ...exported, name: 'C' }, { id: '2', pw: '', photo: null }]), { mode })), [], mode);
    }
    const files = (names) => [`Files are not imported: ${names}. The stored ones stay. Add new ones with a form of the project.`];
    assert.deepStrictEqual(about(await e.plan(e.csv().replace('p.png', 'q.png'), { mode: 'update' })), files('photo'));
    assert.deepStrictEqual(about(await e.plan('id,photo\n2,p.png', { mode: 'update' })), files('photo'));
    assert.deepStrictEqual(about(await e.plan(JSON.stringify([{ ...exported, list: [{ pic: file('e', 'z.png') }] }]), { mode: 'update' })), files('list.pic'));
    // A password is not compared: that would tell whether it is right
    for (const sent of ['OLDPW', 'NEWPW']) {
        const p = await e.plan(`id,pw\n1,${sent}\n2,`, { mode: 'update' });
        assert.deepStrictEqual(about(p), ['Passwords are not imported: pw. The stored ones stay.']);
        assert.ok(!JSON.stringify({ ...p, puts: 0, records: 0 }).includes(sent));
    }
    assert.deepStrictEqual(about(await e.plan('id,pw\n1,\n2,', { mode: 'update' })), []);
    assert.deepStrictEqual(about(await e.plan('id,name,pw,photo\n1,X,NEW,q.png\n3,Y,,', { mode: 'add' })), [], 'a record that is skipped does not count');
});

test('new records have no password: said whenever there are any, whether or not the file has the column', async () => {
    const inputs = '<input name="name"><input type="password" name="pw">';
    const e = await entityOf(inputs, [{ id: '1', name: 'A', pw: 'OLDPW' }]);
    const notice = 'The new records have no password (pw), because passwords are never imported. After the import, enter them with a form of the project.';
    for (const [text, options, wanted] of [['name\nB', {}, notice], ['name,pw\nB,X', {}, notice], ['[{"name":"B"}]', {}, notice], ['id,name\n1,C\n2,D', { mode: 'update' }, notice], ['id,name\n2,D', { mode: 'replace' }, notice],
        ['id,name\n1,C', { mode: 'update' }, ''], ['id,name\n1,C', {}, ''], ['id,name\n ,C\n2 ,D', {}, '']]) {
        const p = await e.plan(text, options);
        assert.strictEqual(p.passwordNotice, wanted, text);
        assert.strictEqual(p.warnings.includes(notice), wanted !== '', text);
    }
    assert.strictEqual((await (await entityOf('<input name="name">')).plan('name\nB')).passwordNotice, '');
});

test('with errors in the file, nothing is said about what "Replace all records" removes', async () => {
    const photo = { url: `/_sys/files/${'a'.repeat(22)}`, name: 'p.png' };
    const e = await entityOf('<input name="title" required><input type="number" name="price"><input type="password" name="pw"><input type="file" name="photo">', Array.from({ length: 5 }, (_, i) => ({ id: `gone${i}`, title: 'A', price: 1, pw: 'P', photo })));
    const bad = await e.plan('id,title\ngone0,B\ngone1,\nnew,C', { mode: 'replace' });
    assert.deepStrictEqual([bad.errorCount, bad.counts.removed, bad.removedIds, bad.warnings, bad.canImport], [1, 0, [], [], false]);
    const good = await e.plan('id,title\ngone0,B\ngone1,B\nnew,C', { mode: 'replace' });
    assert.deepStrictEqual([good.counts.removed, good.removedIds], [3, ['gone2', 'gone3', 'gone4']]);
    assert.match(good.warnings.join('\n'), /The passwords of 3 records that are not in the file are removed with them\.\n3 uploaded files of the removed records stay .*\nThese fields get no values from the file, so their values are removed from every record: price$/m);
});

test('new fields whose names no input can have: the Data screen shows them only, and that is said', async () => {
    const e = await entityOf('<input name="name">', [{ id: '1', name: 'A', 備考: 'x' }]);
    const about = async (text, options) => (await e.plan(text, options)).warnings.filter(w => /Data screen will show/.test(w));
    const wanted = (names, first) => [`The Data screen will show ${names} but cannot edit them, because their names have characters other than A-Z, a-z, 0-9, "_", "-" and ".". To edit them there, first make a form for this data in which the input has a name such as tel and the label ${first}, then choose this file again.`];
    assert.deepStrictEqual(await about('name,電話番号,備考,住所.番地,住所.市\nB,1,2,3,4'), wanted('電話番号, 住所', '電話番号'));
    assert.deepStrictEqual(await about('[{"name":"B","電話番号":1,"備考":2}]'), wanted('電話番号', '電話番号'));
    assert.deepStrictEqual(await about('name,tel,暗証番号\nB,1,2'), []);
    assert.deepStrictEqual(await about('name,電話番号\nB,1', { mapping: [undefined, 'skip'] }), []);
    assert.deepStrictEqual((await e.plan('name,電話番号\nB,1')).records[0].電話番号, '1', 'the value is imported');
});

import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { risky, guard, unguard, guardNumber, csvLine, parseCsv, parseJson, decodeText, inspect, LIMITS } = require('../../server/transfer-format.cjs');

// Export and import of data (#131): the text of the files. docs/ja/data-transfer.md

const rows = (text) => { const r = parseCsv(text); return [r.header, ...r.rows.map(x => x.cells)]; };
const refused = (fn, message) => assert.throws(fn, (e) => { assert.ok(e.userSafe, e.stack); assert.match(e.message, message); return true; });

test('the "\'" goes to what a spreadsheet would run or rewrite, and to nothing else', () => {
    for (const v of ['=1+1', '+81', '-x', '@a', ' =1', '\t=1', '\r=1', '\nx', '＝1', '09012345678', '1.10', '1-2-3', '3/4', '1 3/4', '2026-12', '2026-12-25', '2026/1/5', '09:30', '9:30 pm', 'true', 'FALSE',
        '1E10', '1,200', '¥100', '￥100', '50%', '(5)', '123456789012', '007', '１２３', 'Jan 5', '5-Dec', '12月25日', '令和8年1月5日', "'=1", "'007"]) {
        assert.ok(risky(v), v);
        assert.strictEqual(guard(v), "'" + v);
    }
    for (const v of ['普通の文章です。', '100-0001', '090-1234-5678', '東京都千代田区1-2-3', '42', '4.5', '0', '12345678901', 'a=b', "it's", "'quoted'", 'true story', '', 'May I?', '1番']) {
        assert.ok(!risky(v), v);
        assert.strictEqual(guard(v), v);
    }
    assert.deepStrictEqual([100, -5, 0.1, 12345678901, 123456789012, 1e21, 1.5e-7, 0.1 + 0.2].map(guardNumber), ['100', '-5', '0.1', '12345678901', "'123456789012", "'1e+21", "'1.5e-7", "'0.30000000000000004"]);
});

test('every text comes back as it was, through the "\'" and through a CSV', () => {
    const parts = ["'", "'", '=', '-', '+', '0', '1', '2', '9', '.', ',', '/', ':', 'e', 'E', 'T', '%', '(', ')', '¥', '１', '＝', '\r', '\n', '\t', ' ', 'a', 'p', 'm', 'true', 'Jan', '"', 'あ', ';', '年', '月'];
    let seed = 131;
    const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
    const all = [];
    for (let i = 0; i < 60000; i++) {
        let s = '';
        for (let k = 1 + next(8); k > 0; k--) s += parts[next(parts.length)];
        assert.strictEqual(unguard(guard(s)), s);
        assert.ok(!/^\s*[=+\-@]|^[\t\r\n]/.test(guard(s)), JSON.stringify(s));
        all.push(s);
    }
    const back = parseCsv(csvLine(['n', 'v']) + all.slice(0, 50000).map((s, i) => csvLine([String(i), guard(s)])).join(''));
    assert.deepStrictEqual(back.rows.map(r => unguard(r.cells[1])), all.slice(0, 50000));
});

test('CSV: quotes, line breaks, separators, empty rows and row numbers', () => {
    assert.deepStrictEqual(rows('a,b\r\n1,"x,""y""\r\nz"\r\n'), [['a', 'b'], ['1', 'x,"y"\r\nz']]);
    for (const end of ['\n', '\r', '\r\n']) assert.deepStrictEqual(rows(['a,b', '1,2', '3,'].join(end)), [['a', 'b'], ['1', '2'], ['3', '']]);
    assert.deepStrictEqual(rows('a;b\n1,5;2'), [['a', 'b'], ['1,5', '2']]);
    assert.deepStrictEqual(rows('a\tb\n1,5\t2'), [['a', 'b'], ['1,5', '2']]);
    assert.deepStrictEqual(rows('a,b,,\n1,2,,\n,,,\n3,4,,'), [['a', 'b'], ['1', '2'], ['3', '4']]); // columns and rows with nothing in them
    assert.deepStrictEqual(rows('a,b\n1'), [['a', 'b'], ['1', '']]);
    assert.deepStrictEqual(parseCsv('a\n\n1\n,\n2').rows.map(r => r.line), [3, 5]);
    assert.deepStrictEqual(parseCsv("'=x,b\n1,2").header, ['=x', 'b']);
    assert.deepStrictEqual(rows('a,\n1,2'), [['a', ''], ['1', '2']]); // a value without a name: the plan refuses it
    refused(() => parseCsv('a,b\n1,2,3'), /^Row 2 has more cells than the first row/);
    refused(() => parseCsv('a,b\n1,"SECRET'), /^Row 2: a cell starts with a quotation mark \("\) that is never closed\.[^S]*Save/);
    refused(() => parseCsv('a\n"b"c'), /^Row 2: there is text after/);
    refused(() => parseCsv('\r\n\r\n'), /empty/);
    refused(() => parseCsv(Array.from({ length: LIMITS.columns + 1 }, (_, i) => `c${i}`).join(',')), /more than 200 columns/);
    refused(() => parseCsv('a\n' + '1\n'.repeat(LIMITS.records + 1)), /more than 50,000 records/);
    assert.strictEqual(parseCsv('a\n' + '1\n'.repeat(LIMITS.records)).rows.length, LIMITS.records);
    // Exactly the limit, without the header and the rows with nothing in them, and one row more
    const wide = (records, last = '1') => 'c,'.repeat(99) + 'c\n' + `\n${','.repeat(99)}\n`.repeat(50) + ('1,'.repeat(99) + last + '\n').repeat(records);
    for (const last of ['1', '']) {
        assert.strictEqual(parseCsv(wide(10000, last)).rows.length, 10000);
        refused(() => parseCsv(wide(10001, last)), /more than 1,000,000 cells/);
    }
    assert.strictEqual(parseCsv(wide(10000).replace(/\n/g, ',,,\n')).rows.length, 10000, 'empty columns at the end are no cells');
    refused(() => parseCsv('a,b\n' + ','.repeat(1000001)), /more than 200 columns/);
});

test('JSON: the shapes, the limits, and errors without a piece of the file', () => {
    assert.deepStrictEqual(parseJson('[{"a":1},{}]'), { single: false, rows: [{ line: 1, record: { a: 1 } }, { line: 2, record: {} }] });
    assert.strictEqual(parseJson('{"a":1}').single, true);
    for (const text of ['[{"a": SECRET}]', '[{"a":"SECRET}]', '[{"a":1}\nSECRET', 'SECRET at position 3', '', '{"SECRET"}']) {
        assert.throws(() => parseJson(text), (e) => e.userSafe && /^The file is not valid JSON/.test(e.message) && !e.message.includes('SECRET'), text);
    }
    refused(() => parseJson('[1]'), /Record 1 is not a record/);
    refused(() => parseJson('"a"'), /list of records/);
    refused(() => parseJson('[[]]'), /Record 1 is not a record/);
    refused(() => parseJson('[{"a":' + '['.repeat(60) + ']'.repeat(60) + '}]'), /nested more than 50 deep/);
    refused(() => parseJson('['.repeat(1000000)), /nested more than 50 deep/);
    refused(() => parseJson(JSON.stringify([Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`f${i}`, 1]))])), /more than 200 fields/);
    refused(() => parseJson('[' + '{},'.repeat(50000) + '{}]'), /more than 50,000 records/);
    assert.strictEqual(parseJson('[' + '{},'.repeat(49999) + '{}]').rows.length, 50000);
    const record = JSON.stringify(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${i}`, 1])));
    assert.strictEqual(parseJson('[' + `${record},`.repeat(9999) + record + ']').rows.length, 10000);
    refused(() => parseJson('[' + `${record},`.repeat(10000) + '{"a":1}]'), /more than 1,000,000 cells/);
    assert.strictEqual(inspect(JSON.parse('{"a":[{"__proto__":{"x":1}}]}')).unsafe, '__proto__');
    assert.strictEqual(inspect(JSON.parse('{"a":1e999}')).infinite, true);
    assert.deepStrictEqual(inspect(JSON.parse('{"a":[12345678901234567890]}')).large, [[['a', '0'], 12345678901234567000]]);
});

test('text encodings: UTF-8, Shift_JIS and UTF-16, and what is no text', () => {
    const sjis = Buffer.from([0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x61]); // 名前,a
    assert.deepStrictEqual(decodeText(sjis), { text: '名前,a', encoding: 'shift_jis' });
    assert.deepStrictEqual(decodeText(Buffer.from('\ufeff名前')), { text: '名前', encoding: 'utf-8' });
    assert.deepStrictEqual(decodeText(Buffer.from('名前')), { text: '名前', encoding: 'utf-8' });
    assert.deepStrictEqual(decodeText(Buffer.from('\ufeff名前', 'utf16le')), { text: '名前', encoding: 'utf-16le' });
    assert.strictEqual(decodeText(Buffer.from('名前'), 'shift_jis').encoding, 'shift_jis');
    refused(() => decodeText(sjis, 'utf-8'), /could not be read with this text encoding/);
    refused(() => decodeText(Buffer.from([0x50, 0x4b, 3, 4, 0])), /Excel workbook/);
    refused(() => decodeText(Buffer.from([0xff, 0x00, 0x81])), /could not be read as text/);
    refused(() => decodeText(Buffer.from('a\u0000b')), /could not be read as text/);
});

test('long runs of one character do not take a time that grows with the square of their length', () => {
    const time = (fn) => { let best = Infinity; for (let i = 0; i < 3; i++) { const t = process.hrtime.bigint(); fn(); best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e6); } return best; };
    for (const [head, unit] of [['1', ' '], ['1.', ' '], ['1:', ' '], ['', ' '], ['', '1'], ['', ','], ['', '-'], ['', "'"], ['', '"'], ['1 ', '1 '], ['', '￥']]) {
        const make = (n) => head + unit.repeat(n / unit.length) + 'x';
        const small = make(500000), large = make(1000000);
        for (const [what, fn] of [['risky', risky], ['guard', guard], ['csv', (s) => { try { parseCsv('a\n' + s); } catch (e) { if (!e.userSafe) throw e; } }]]) {
            const b = time(() => fn(large));
            if (b < 100) continue; // linear beyond doubt: the square of a million would take minutes
            const a = time(() => fn(small));
            assert.ok(b < a * 3.5, `${what} ${JSON.stringify(head + unit)}: ${a} -> ${b} ms`);
        }
    }
});

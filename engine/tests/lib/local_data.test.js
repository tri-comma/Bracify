import { describe, test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';

// The rules of a form saved in local mode (#56) that need no browser: reading the pairs of a form like the server (qs), and changing
// only the characters of one record in the text of a data file. Spec: docs/ja/local-mode.md「フォームの保存」
const require = createRequire(import.meta.url);
const qs = require('qs');
const { JSDOM } = require('jsdom');
const { forms, localData } = require('../../lib/engine.cjs');

const NOW = '2027-01-02T03:04:05.000Z';
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e; } return null; };
const controls = (html) => { const form = new JSDOM(`<form>${html}</form>`).window.document.forms[0]; return forms.readFields(form, Array.from(form.querySelectorAll('input, select, textarea'))); };

// Like a send of a form with these fields
const send = (text, kind, fields = {}, { query = {}, html = '', isNotify = false, files = [] } = {}) => localData.change(text, localData.prepare({
    kind, query, body: forms.parsePairs(Object.entries(fields).flatMap(([k, v]) => [].concat(v).map(x => [k, x]))), form: controls(html), fileNames: new Set(files), isNotify
}), NOW);

describe('parsePairs: what the server reads from the same form', () => {
    const body = (pairs) => qs.parse(new URLSearchParams(pairs).toString(), { allowPrototypes: true, arrayLimit: Math.max(100, pairs.length), depth: 32, parameterLimit: 1000, strictDepth: true });
    const pairsOf = (text) => text.split('&').map(p => { const at = p.lastIndexOf('='); return [p.slice(0, at), p.slice(at + 1)]; });

    for (const text of ['a=1', 'a=1&a=2', 'a=1&b=2&a=3', 'a=', 'a[]=1', 'a[]=1&a[]=2', 'a[]=', 'a[b]=1', 'a[b]=1&c=2&a[d]=3', 'a[b][c]=1&a[b][d]=2', 'a[b]=1&a[b]=2',
        'a[b][]=1&a[b][]=2', 'a[1]=x', 'a[2]=x&a[0]=y', 'a[0][x]=1&a[1][x]=2', 'a[3][x]=1&a[1][y]=2&a[3][y]=3', 'a[0][]=1&a[0][]=2', 'a[0]=1&a[0]=2', 'a[10]=x&a[9]=y&a[2]=z',
        'a[99]=1', 'a[01]=x', 'a[-1]=x', 'a[ 1]=x', 'a[toString]=1', 'a[length]=2', 'a[hasOwnProperty]=1', 'hasOwnProperty=1', 'toString[a]=1', 'a.b=1', 'a.b[c]=1', 'a.0.b=1&a.1.b=2',
        'a[b.c]=1', 'a]=1', 'a b[c d]= x + y ', '日本[語]=値', '1=a&0=b', '__proto__=1&b=2', 'b[__proto__][x]=1&c=3']) {
        test(text, () => {
            const expected = body(pairsOf(text));
            if (text.startsWith('b[__proto__]')) delete expected.b; // (an empty group: nothing was sent in it)
            assert.deepStrictEqual(forms.parsePairs(pairsOf(text)), expected);
        });
    }
    test('a list of more than 100 rows', () => {
        const pairs = Array.from({ length: 150 }, (_, i) => [`rows[${149 - i}][name]`, String(i)]);
        assert.deepStrictEqual(forms.parsePairs(pairs), body(pairs));
    });
    test('random forms', () => {
        let seed = 7;
        const pick = (list) => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
        let read = 0;
        for (let i = 0; i < 4000; i++) {
            const pairs = Array.from({ length: pick([1, 2, 3, 4, 5]) }, (_, n) => [pick(['a', 'b']) + Array.from({ length: pick([0, 1, 2, 3]) }, () => `[${pick(['', '0', '1', '2', 'x', 'y'])}]`).join(''), String(n)]);
            let mine;
            try { mine = forms.parsePairs(pairs); } catch (e) { assert.strictEqual(e.code, 'badName'); continue; }
            read++;
            assert.deepStrictEqual(mine, body(pairs), JSON.stringify(pairs));
        }
        assert.ok(read > 500, String(read));
    });
    for (const text of ['a=1&a[b]=2', 'a[b]=1&a=2', 'a=1&a[]=2', 'a[]=1&a=2', 'a[]=1&a[0]=2', 'a[0]=1&a[b]=2', 'a[2024]=1', 'a[100]=1', 'a[][x]=1', 'a[][]=1', 'a[b].c=1', 'a[b]c=1', 'a[b=1', 'a[=1', '[a]=1', '[]=1', 'a[b]]=1', 'a[[b]]=1', `a${'[b]'.repeat(33)}=1`]) {
        test('refused: ' + text.slice(0, 30), () => assert.strictEqual(codeOf(() => forms.parsePairs(pairsOf(text))), 'badName'));
    }
    test('the names of a prototype are left out', () => {
        assert.deepStrictEqual(forms.parsePairs([['constructor[prototype][x]', '1'], ['a[__proto__]', '1'], ['b', '2']]), { b: '2' });
        assert.strictEqual({}.x, undefined);
    });
    test('the limits: 1000 fields, 100 KB as it is sent', () => {
        const many = (n) => Array.from({ length: n }, (_, i) => ['f' + i, '']);
        assert.deepStrictEqual([forms.isTooLarge(many(1000)), forms.isTooLarge(many(1001))], [false, true]);
        assert.deepStrictEqual([forms.isTooLarge([['a', 'x'.repeat(102398)]]), forms.isTooLarge([['a', 'x'.repeat(102399)]])], [false, true]);
        // あ is 9 characters urlencoded, and 3 bytes in multipart
        assert.deepStrictEqual([forms.isTooLarge([['a', 'あ'.repeat(20000)]]), forms.isTooLarge([['a', 'あ'.repeat(20000)]], true)], [true, false]);
    });
});

describe('only the changed record is rewritten', () => {
    const BIG = `[\n  {\n    "id": 1,\n    "n": 12345678901234567890,\n    "n": 1.0,\n    "s": "a\\u3042 } ] , \\" {"\n  },\n\n  { "id": "2",   "title" : "b" },\n  {\n    "id": "3",\n    "title": "c",\n    "tags": ["x", "y"]\n  }\n]\n\n`;

    test('POST: at the end, in the style of the last record', () => {
        const out = send(BIG, 'POST', { title: 'd', id: '4' });
        const head = BIG.slice(0, BIG.lastIndexOf('}') + 1);
        assert.strictEqual(out, head + `,\n  {\n    "id": "4",\n    "title": "d",\n    "_created_at": "${NOW}",\n    "_updated_at": "${NOW}"\n  }\n]\n\n`);
    });
    test('PUT: on one line when it was on one line, its unsent fields and order stay', () => {
        const out = send(BIG, 'PUT', { title: 'B', id: '2' });
        assert.strictEqual(out, BIG.replace('{ "id": "2",   "title" : "b" }', `{ "id": "2", "title": "B", "_updated_at": "${NOW}" }`));
    });
    test('PUT: with the same indentation; the type of a stored id stays', () => {
        const text = '[\n\t{\n\t\t"title": "a",\n\t\t"id": 5,\n\t\t"x": null\n\t},\n\t{"id":6}\n]';
        assert.strictEqual(send(text, 'PUT', { title: 'b' }, { query: { id: '5' } }), `[\n\t{\n\t\t"title": "b",\n\t\t"id": 5,\n\t\t"x": null,\n\t\t"_updated_at": "${NOW}"\n\t},\n\t{"id":6}\n]`);
        assert.strictEqual(send(text, 'PUT', { title: 'b', id: '6' }), text.replace('{"id":6}', `{"id":6,"title":"b","_updated_at":"${NOW}"}`));
    });
    test('the spaces after the colons are kept on one line', () => {
        assert.strictEqual(send('[{"id": "1", "a": {"b": []}}]', 'PUT', { id: '1', 't.0': 'x: {\n y' }), `[{"id": "1", "a": {"b": []}, "t": ["x: {\\n y"], "_updated_at": "${NOW}"}]`);
    });
    test('DELETE: first, middle, last, several and all', () => {
        const text = '[\r\n  {"id":"1","g":"a"},\r\n  {"id":"2","g":"b"},\r\n  {"id":"3","g":"a"},\r\n  {"id":"4","g":"b"}\r\n]\r\n';
        const line = (...ids) => '[\r\n' + ids.map(i => `  {"id":"${i}","g":"${'ba'[i % 2]}"}`).join(',\r\n') + '\r\n]\r\n';
        const del = (query) => send(text, 'DELETE', {}, { query });
        assert.strictEqual(text, line(1, 2, 3, 4));
        assert.strictEqual(del({ id: '1' }), line(2, 3, 4));
        assert.strictEqual(del({ id: '2' }), line(1, 3, 4));
        assert.strictEqual(del({ id: '4' }), line(1, 2, 3));
        assert.strictEqual(del({ g: 'a' }), line(2, 4));
        assert.strictEqual(del({ g: 'b' }), line(1, 3));
        assert.strictEqual(del({ g: 'b', id: '4' }), line(1, 2, 3));
        assert.strictEqual(del({ 'id:gte': '2' }), line(1));
        assert.strictEqual(del({ 'id:gt': '0' }), '[]\r\n');
        assert.strictEqual(send(BIG, 'DELETE', {}, { query: { id: '2' } }), BIG.replace(',\n\n  { "id": "2",   "title" : "b" }', ''));
    });
    test('CRLF and an empty list', () => {
        const rec = `{\n    "id": "1",\n    "t": "x\\r\\ny",\n    "_created_at": "${NOW}",\n    "_updated_at": "${NOW}"\n  }`;
        assert.strictEqual(send('[]', 'POST', { id: '1', t: 'x\r\ny' }), `[\n  ${rec}\n]`);
        assert.strictEqual(send(' [\r\n]\r\n', 'POST', { id: '1', t: 'x\r\ny' }), ` [\r\n  ${rec.replace(/\n/g, '\r\n')}\r\n]\r\n`);
        assert.strictEqual(send('[\r\n  {\r\n    "id": "0"\r\n  }\r\n]\r\n', 'POST', { id: '1', t: 'x\r\ny' }), `[\r\n  {\r\n    "id": "0"\r\n  },\r\n  ${rec.replace(/\n/g, '\r\n')}\r\n]\r\n`);
    });
    test('without a file: the same form as Studio writes; a delete does nothing', () => {
        assert.strictEqual(send(null, 'POST', { id: '1' }), JSON.stringify([{ id: '1', _created_at: NOW, _updated_at: NOW }], null, 2) + '\n');
        assert.strictEqual(send(null, 'PUT', { id: '9', t: 'x' }), JSON.stringify([{ id: '9', t: 'x', _created_at: NOW, _updated_at: NOW }], null, 2) + '\n');
        assert.strictEqual(send(null, 'DELETE', {}, { query: { id: '1' } }), null);
    });
    test('many random changes: the other records keep their characters', () => {
        let seed = 3;
        const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
        const styles = [(r) => JSON.stringify(r), (r) => JSON.stringify(r, null, 2).replace(/\n/g, '\n  '), (r) => `{ "id": "${r.id}",  "v" :"${r.v}" }`];
        for (let round = 0; round < 300; round++) {
            const items = Array.from({ length: rnd(6) }, (_, i) => styles[rnd(3)]({ id: String(i), v: ['"', '\\', '},{', '[', 'あ\n'][rnd(5)].replace(/["\\\n]/g, round % 2 ? '_' : '') }));
            const text = '[' + items.join(rnd(2) ? ',\n' : ' , ') + ']';
            const id = String(rnd(7)), kind = ['POST', 'PUT', 'DELETE'][rnd(3)];
            let out;
            try { out = send(text, kind, kind === 'DELETE' ? {} : { id, v: 'new' }, { query: kind === 'DELETE' ? { id } : {} }); } catch (e) { assert.strictEqual(e.code, 'duplicateId'); continue; }
            if (out === null) continue;
            for (const [i, item] of items.entries()) if (String(i) !== id) assert.ok(out.includes(item), out);
            const ids = JSON.parse(out).map(r => r.id), before = items.map((_, i) => String(i));
            assert.deepStrictEqual(ids, kind === 'DELETE' ? before.filter(x => x !== id) : before.includes(id) ? before : [...before, id]);
        }
    });
});

describe('the rules of a save', () => {
    const LIST = '[{"id":"1","a":"x"},{"a":"no id"},{"id":2,"a":"y"}]';
    const refused = (code, ...args) => assert.strictEqual(codeOf(() => send(...args)), code, JSON.stringify(args));

    test('new ids: made like the server, an empty one counts as none', () => {
        for (const fields of [{ a: 'z' }, { a: 'z', id: '' }]) {
            const [, , , r] = JSON.parse(send(LIST, 'POST', fields));
            assert.match(r.id, /^[a-z0-9]{10,}$/);
            assert.deepStrictEqual(Object.keys(r), ['id', 'a', '_created_at', '_updated_at']);
        }
        assert.strictEqual(JSON.parse(send(LIST, 'POST', { a: 'z' }, { isNotify: true }))[3].received_at, NOW);
    });
    test('refusals by id', () => {
        refused('duplicateId', LIST, 'POST', { id: '2' });
        refused('duplicateId', LIST, 'POST', {}, { query: { id: '1' } });
        refused('badId', LIST, 'POST', { id: ['1', '2'] });
        refused('badId', LIST, 'PUT', { 'id.x': '1' });
        refused('putNoId', LIST, 'PUT', { a: 'z' });
        refused('putNoId', null, 'PUT', { a: 'z', id: '' });
        const twice = '[{"id":"1"},{"id":1},{"id":"3"}]';
        refused('duplicateInFile', twice, 'PUT', { id: '1', a: 'z' });
        refused('duplicateInFile', twice, 'DELETE', {}, { query: { id: '1' } });
        assert.ok(send(twice, 'PUT', { id: '3', a: 'z' }));
    });
    test('an update of an id that is not there makes the record', () => {
        assert.deepStrictEqual(JSON.parse(send(LIST, 'PUT', { id: '7', a: 'z' }))[3], { id: '7', a: 'z', _created_at: NOW, _updated_at: NOW });
    });
    test('?id= comes before the id of the form, and the stored id stays', () => {
        assert.deepStrictEqual(JSON.parse(send(LIST, 'PUT', { id: '1', a: 'z' }, { query: { id: '2' } }))[2], { id: 2, a: 'z', _updated_at: NOW });
    });
    test('an update that changes nothing writes nothing', () => assert.strictEqual(send(LIST, 'PUT', { id: '1', a: 'x' }), null));
    test('data-t-fields: unchecked is false, emptied goes away, a file and the id stay', () => {
        const text = '[{"id":"1","on":true,"n":5,"tags":["a"],"file":{"url":"u"},"keep":{"x":1,"y":2},"_created_at":"c","_created_by":{"member":"m"}}]';
        const html = '<input type="checkbox" name="on"><input type="number" name="n"><input type="checkbox" name="tags" value="a"><input type="checkbox" name="tags" value="b"><input type="file" name="file"><input name="keep.x">';
        const out = JSON.parse(send(text, 'PUT', { id: '1', n: '', 'keep.x': '3', '_created_by.member': 'z', 'data-t-fields': 'on,n,tags,file,id,keep.x' }, { html, files: ['file'] }));
        assert.deepStrictEqual(out, [{ id: '1', on: false, file: { url: 'u' }, keep: { x: '3', y: 2 }, _created_at: 'c', _created_by: { member: 'm' }, _updated_at: NOW }]);
    });
    test('deletes', () => {
        refused('deleteNoFilter', LIST, 'DELETE');
        refused('deleteNoFilter', LIST, 'DELETE', {}, { query: { _limit: '1', _sort: 'a' } });
        refused('deleteSearch', LIST, 'DELETE', {}, { query: { _q: 'x', id: '1' } });
        for (const id of ['', '{id}', '9', 'undefined', 'null']) assert.strictEqual(send(LIST, 'DELETE', {}, { query: { id } }), null, id);
        assert.strictEqual(send(LIST, 'DELETE', {}, { query: { a: '*' } }), null); // no wildcard
        assert.strictEqual(send(LIST, 'DELETE', {}, { query: { a: 'no id' } }), '[{"id":"1","a":"x"},{"id":2,"a":"y"}]');
        assert.strictEqual(send(LIST, 'DELETE', {}, { query: { id: '1', a: 'y' } }), null);
    });
    test('one-record data: updated only', () => {
        const site = '{\n  "name": "a",\n  "big": {"x": 1}\n}\n';
        for (const fields of [{ name: 'b' }, { name: 'b', id: '5' }]) {
            assert.deepStrictEqual(JSON.parse(send(site, 'PUT', fields)), { name: 'b', big: { x: 1 }, _updated_at: NOW });
        }
        assert.ok(send(site, 'PUT', { name: 'b' }).endsWith('\n}\n'));
        refused('oneRecord', site, 'POST', { name: 'b' });
        refused('oneRecord', site, 'DELETE', {}, { query: { name: 'a' } });
        const withId = '{"id":"s","name":"a"}';
        assert.ok(send(withId, 'PUT', { id: 's', name: 'b' }));
        refused('oneRecord', withId, 'PUT', { id: 't', name: 'b' });
        refused('putNoId', withId, 'PUT', { name: 'b' });
        refused('putNoId', '{}', 'PUT', { name: 'b' });
    });
    test('a record that would change by being written back is refused, others are not looked at', () => {
        const rec = (v) => `[{"id":"1","v":${v}},{"id":"2","w":12345678901234567890,"w":1}]`;
        for (const v of ['12345678901234567890', '1e999', '0.1234567890123456789', '[1,{"a":1,"a":1}]', '9007199254740993']) refused('lossy', rec(v), 'PUT', { id: '1', a: 'z' });
        for (const v of ['1.0', '1e3', '-0.50', '1E-7', '1e21', '123456789012345680000', '0', '-0', '0.1', '"12345678901234567890 : 1e999"', '5e-324', '[":",{"a:b":1}]', '100']) assert.ok(send(rec(v), 'PUT', { id: '1', a: 'z' }), v);
        refused('lossy', rec('1'), 'PUT', { id: '2', a: 'z' });
        assert.ok(send(rec('12345678901234567890'), 'DELETE', {}, { query: { id: '1' } }));
    });
    test('files that are not read', () => {
        const bytes = (...list) => new Uint8Array(Buffer.concat(list.map(x => Buffer.from(x))));
        const read = (b) => codeOf(() => localData.decode(b));
        assert.strictEqual(read(bytes('')), 'empty');
        assert.strictEqual(read(bytes(' \r\n')), 'empty');
        assert.strictEqual(read(bytes([0xEF, 0xBB, 0xBF], '[]')), 'encoding');
        assert.strictEqual(read(bytes('[{"a":"', [0x82, 0xA0], '"}]')), 'encoding'); // Shift_JIS
        assert.strictEqual(read(bytes([0xFF, 0xFE], Buffer.from('[]', 'utf16le'))), 'encoding');
        for (const text of ['{', '[{"id":1},]', '// x\n[]', 'x']) refused('json', text, 'POST', { a: '1' });
        for (const text of ['1', '"x"', 'null', '[1]', '[null]', '[[]]', '[{}, 2]']) refused('shape', text, 'POST', { a: '1' });
    });
    test('the input is checked and typed by the form', () => {
        const html = '<label>題名 <input name="title" required maxlength="3"></label><input type="number" name="n"><input type="checkbox" name="on"><input type="file" name="doc" required>';
        assert.deepStrictEqual(JSON.parse(send('[]', 'POST', { id: 'i', title: 'abc', n: ' 5 ', doc: 'x' }, { html }))[0], { id: 'i', title: 'abc', n: 5, doc: 'x', on: false, _created_at: NOW, _updated_at: NOW });
        let errors;
        try { send('[]', 'POST', { title: '', n: 'x' }, { html, files: ['doc'] }); } catch (e) { errors = e.errors; }
        assert.deepStrictEqual(errors.map(e => [e.field, e.code]), [['n', 'number']]);
        try { send('[]', 'POST', { title: '' }, { html, files: ['doc'] }); } catch (e) { errors = e.errors; }
        assert.deepStrictEqual(errors.map(e => [e.field, e.code]), [['title', 'required'], ['doc', 'fileRequired']]);
        refused('tooDeep', '[]', 'POST', { [Array(102).fill('a').join('.')]: '1' });
        refused('numberTooLarge', '[]', 'POST', { 'a.9999999': '1' });
    });
});

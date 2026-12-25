import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// An object with fields named toString / valueOf cannot be turned into a text or a number by JavaScript. It is shown and
// compared like any other object, and the rest of the page is rendered.

const require = createRequire(import.meta.url);
const Bracify = require('../../lib/engine.cjs');
const { processHTML } = require('../../server/renderer.cjs');
const { buildFormLabels } = require('../../server/confirm.cjs');
const { getPath, setPath, validateRecordErrors } = require('../../server/schema-scanner.cjs');

const PLAIN = { a: 1 };
const VALUES = { toString: { toString: 1 }, both: { toString: 'x', valueOf: 2 }, nested: { a: { toString: 1 } }, list: [{ toString: 1 }] };
const body = async (html, data) => new JSDOM(await processHTML(`<html><body>${html}<i id="end">end</i></body></html>`, data, async () => null, async () => null)).window.document.body;

const TEMPLATES = [
    '<p>{v}</p>', '<p title="{v}">x</p>', '<a href="{v}">x</a>', '<img srcset="{v}">',
    ...['uppercase', 'lowercase', 'truncate: 3', 'number', 'currency', 'date', "default: 'x'", "ternary: 'a', 'b'", 'lines', 'markdown'].map(p => `<p>{v|${p}}</p>`),
    '<p>{v * 2}</p>', '<p>{v + 1}</p>',
    '<p data-t-if="v">x</p>', '<p data-t-if="v=1">x</p>', '<p data-t-if="v:ne=1">x</p>', '<p data-t-if="v:gt=1">x</p>', '<p data-t-if="v:lt=a">x</p>',
    '<div data-t-scope="r"><input name="v"><textarea name="v"></textarea><select name="v"><option value="1">1</option></select><input type="radio" name="v" value="1"><input type="checkbox" name="v"></div>'
];

for (const [name, v] of Object.entries(VALUES)) {
    const like = Array.isArray(v) ? [PLAIN] : PLAIN;
    test(`${name}: every place of a page shows it like any other object`, async () => {
        for (const t of TEMPLATES) {
            const [got, expected] = [await body(t, { v, r: { v } }), await body(t, { v: like, r: { v: like } })];
            assert.strictEqual(got.innerHTML, expected.innerHTML, t);
            assert.ok(got.querySelector('#end'), t);
        }
    });
}

test('the json pipe writes its fields', async () => {
    const text = (await body('<pre>{v|json}</pre>', { v: VALUES.both })).querySelector('pre').textContent;
    assert.deepStrictEqual(JSON.parse(text.replace(/\\([\\{}])/g, '$1')), VALUES.both); // (braces are served escaped)
});

test('a relation whose id is such a value finds nothing, and the other records do', async () => {
    const data = { books: [{ id: 1, author_id: { toString: 1 } }, { id: 2, author_id: 7 }], authors: [{ id: { toString: 1 }, name: 'X' }, { id: 7, name: 'Seven' }] };
    const rows = (await body('<p data-t-list="books">{books.id}: {books.author.name}</p>', data)).querySelectorAll('p');
    assert.strictEqual(rows[1].textContent, '2: Seven');
});

test('conditions, sorting and search in JavaScript', () => {
    const rows = () => [{ id: 1, v: { toString: 1 } }, { id: 2, v: 'b' }, { id: 3, v: 'a' }];
    const ids = (q) => [].concat(Bracify.filterLocalData(rows(), 'x.json?' + q)).map(r => r.id);
    assert.deepStrictEqual(ids('v=a'), [3]);
    assert.deepStrictEqual(ids('v:ne=a'), [1, 2]);
    assert.deepStrictEqual(ids('_sort=v'), [3, 2, 1]);
    assert.deepStrictEqual(ids('_q=b'), [2]);
});

test('a value nested very deeply is shown like any other list', async () => {
    const deep = JSON.parse('['.repeat(5000) + ']'.repeat(5000));
    for (const t of ['<p>{v|uppercase}</p>', '<p data-t-if="v=1">x</p>', '<p>{v|json}</p>']) assert.ok((await body(t, { v: deep })).querySelector('#end'), t);
});

test('half of a surrogate pair becomes U+FFFD in the address of a data source, a whole pair stays', () => {
    const href = (v) => Bracify.resolveSourceHref('_sys/data/a.json?q={v}', { v });
    assert.strictEqual(href('a\ud800b\udc00'), '_sys/data/a.json?q=a%EF%BF%BDb%EF%BF%BD');
    assert.strictEqual(href('\u{1F600}'), '_sys/data/a.json?q=%F0%9F%98%80');
});

test('half of a surrogate pair in a textarea: the page is rendered', async () => {
    assert.ok((await body('<div data-t-scope="r"><textarea name="v"></textarea></div>', { r: { v: 'a\udc00\udc00' } })).querySelector('#end'));
});

test('the texts of the confirmation page, and the validation', () => {
    const form = { fields: new Map([['kind', {}], ['many', { group: true }]]), choices: { kind: { kind: 'select', map: { a: 'A' } }, many: { kind: 'checkbox', map: { a: 'A' } } } };
    const labels = buildFormLabels({ m: { toString: 1 }, kind: { toString: 1 }, many: ['a', { toString: 1 }] }, form, 'en', setPath, getPath);
    assert.deepStrictEqual(labels, { m: { toString: '1' }, kind: '[object Object]', many: 'A, [object Object]' });
    assert.deepStrictEqual(validateRecordErrors({ fields: [{ name: 'v', type: 'object' }] }, { v: { toString: 1 } }), []);
});

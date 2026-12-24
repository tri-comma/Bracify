import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #125: the rules of the keyword search (_q / _q_in) and of the local conditions and sorting.
// Spec: docs/ja/data-api.md (キーワード検索), docs/ja/system-variables.md (_sort の並び方).

const require = createRequire(import.meta.url);
const B = require('../../lib/engine.cjs');
const { idOfValue } = require('../../server/uploads.cjs');

const enc = encodeURIComponent;
const FILE = { url: '/_sys/files/' + 'A'.repeat(22), name: 'photo.png', size: 5, type: 'image/png' };
const matches = (record, q, qIn, fields) => {
    const search = B.searchOf({ _q: q, _q_in: qIn, _fields: fields });
    return search === null ? null : B.matchSearch(record, search);
};
const local = (rows, query, options) => B.filterLocalData(structuredClone(rows), '_sys/data/r.json?' + query, false, options);
const ids = (r) => r.map(x => x.id);

test('#125 _q: every word, in any field and any order; nothing across two values', () => {
    const r = { id: 'r1', title: 'Web design', body: 'for beginners', tags: ['red', 'blue'] };
    for (const q of ['web', 'beginners web', 'web\u3000beginners', '\tweb\n beginners ', 'esig', 'web web', 'red blue', 'design for']) assert.strictEqual(matches(r, q), true, q);
    for (const q of ['web cooking', 'designfor', 'redblue', 'design for x']) assert.strictEqual(matches(r, q), false, q);
    assert.strictEqual(matches({ title: 'ab', body: 'cd' }, 'bc'), false, 'the end of one value and the start of the next');
    assert.strictEqual(matches({ tags: ['ab', 'cd'] }, 'b,c', 'tags'), false);
});

test('#125 _q: width and case count as the same, other differences do not', () => {
    const same = [['ＡＢＣ１', 'abc1'], ['ｶﾞ', 'ガ'], ['カ\u3099', 'ガ'], ['e\u0301', 'é'], ['É', 'é'], ['㈱', '(株)'], ['Straße', 'STRASSE'], ['ΟΔΟΣ', 'οδος'], ['ı', 'i']];
    for (const [a, b] of same) { assert.strictEqual(matches({ t: `x${a}x` }, b), true, a); assert.strictEqual(matches({ t: `x${b}x` }, a), true, b); }
    for (const [a, b] of [['が', 'ガ'], ['é', 'e'], ['İ', 'i'], ['〜', '～'], ['髙', '高']]) assert.strictEqual(matches({ t: a }, b), false, `${a} ${b}`);
    for (const c of ['*', '%', '_', ':', ',', '"', '-', '{', '}', '\\', '.', '(']) {
        assert.strictEqual(matches({ t: `a${c}b` }, c), true, c);
        assert.strictEqual(matches({ t: 'ab' }, c), false, c);
    }
});

test('#125 _q: blank means no search; the limits give nothing instead of a shorter search', () => {
    for (const q of [undefined, null, '', ' ', '\u3000\t']) assert.strictEqual(B.searchOf({ _q: q, _q_in: 'title' }), null);
    const text = 'x'.repeat(201);
    assert.strictEqual(matches({ t: text }, text.slice(1)), true, '200 characters');
    assert.strictEqual(matches({ t: text }, '  ' + text.slice(1) + '  '), true, 'spaces around do not count');
    assert.deepStrictEqual(B.searchOf({ _q: text }), { none: true });
    assert.strictEqual(matches({ t: text }, text), false, '201 characters');
    const names = (n) => Array.from({ length: n }, (_, i) => 'f' + i).join(',');
    assert.strictEqual(matches({ f49: 'x' }, 'x', names(50)), true);
    assert.strictEqual(matches({ f49: 'x' }, 'x', names(50) + ',f0, f1 ,'), true, 'repeated names count once');
    assert.strictEqual(matches({ f49: 'x' }, 'x', names(51)), false);
    assert.strictEqual(matches({ t: Array.from({ length: 100 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('') }, Array.from({ length: 100 }, (_, i) => String.fromCharCode(0x4e00 + i)).join(' ')), true, '100 words');
});

test('#125 _q_in: which values are looked at', () => {
    const r = {
        id: 'rec77', title: 'Title', year: 2026, on: true, none: null, meta: { isbn: 'X1', n: 42, deep: { a: 'inner' } }, tags: ['red', 7],
        list: [{ name: 'item' }], photo: FILE, 'a.b': 'flat', _created_at: '2026-01-01T00:00:00.000Z', _updated_at: '2026-01-01T00:00:00.000Z'
    };
    const cases = [
        ['title', undefined, true], ['title', '', true], ['title', ' , ', true], ['title', ' title , meta ', true], ['title', 'title meta', false],
        ['x1', undefined, true], ['x1', 'meta.isbn', true], ['x1', 'meta', true], ['inner', 'meta', true], ['x1', 'title', false],
        ['red', 'tags', true], ['red', undefined, true], ['item', undefined, true], ['item', 'list', true], ['item', 'list.name', false], ['red', 'tags.0', false],
        ['202', 'title,year', true], ['202', undefined, false], ['42', undefined, false], ['42', 'meta', true], ['7', 'tags', true],
        ['rec77', undefined, false], ['rec77', 'id', true], ['rec77', 'title,id', true],
        ['true', undefined, false], ['true', 'on', false], ['null', 'none', false],
        ['photo', undefined, false], ['photo', 'photo', false], ['photo', 'photo.name', false], ['5', 'photo.size', false], ['_sys', undefined, false],
        ['2026', '_created_at', false], ['2026', undefined, false], ['T00', '_updated_at,_created_at', false],
        ['flat', undefined, true], ['flat', 'a.b', false],
        ['title', 'nothere', false], ['title', 'nothere,title', true],
        ['function', 'constructor', false], ['object', 'toString', false], ['title', '__proto__', false]
    ];
    for (const [q, qIn, expected] of cases) assert.strictEqual(matches(r, q, qIn), expected, `${q} in ${qIn}`);
    assert.strictEqual(matches({ id: 5, title: 'a' }, '5', 'id'), true, 'a number id is text too');
    assert.strictEqual(matches({ meta: { _created_at: 'word' } }, 'word'), false);
    // The same decision as uploads.cjs
    for (const v of [FILE, { url: 'https://ex.org/word' }, { url: '/_sys/files/short' }, { url: FILE.url + '?x' }, { url: 3 }]) {
        assert.strictEqual(matches({ f: { ...v, note: 'word' } }, 'word'), idOfValue(v) === null, JSON.stringify(v));
    }
    for (const bad of [null, 'title', 3, ['title']]) assert.strictEqual(matches(bad, 'title'), false);
});

test('#125 without _q_in, only what _fields hands to the page is looked at', () => {
    const r = { id: 'word', title: 'T', m: { isbn: 'hidden' }, 'm.isbn': 'dotted', email: 'me@example.test', year: 2026, tags: ['red'] };
    assert.strictEqual(matches(r, 'example', undefined, 'title'), false);
    assert.strictEqual(matches(r, 'example', 'email', 'title'), true, 'a name in _q_in is looked at anyway');
    assert.strictEqual(matches(r, 'red', '', ' title , tags,year'), true);
    assert.strictEqual(matches(r, '2026', '', 'title,year'), false);
    assert.strictEqual(matches(r, 'word', '', 'id,title'), false);
    assert.strictEqual(matches(r, 'hidden', '', 'title,m.isbn'), false);
    assert.strictEqual(matches(r, 'T', '', ','), false, 'no name: only the id is handed over');
    for (const f of ['', '{?f}']) assert.strictEqual(matches(r, 'example', '', f), true, `_fields=${f} is ignored`);
});

test('#125 values are looked at 8 levels deep', () => {
    const nest = (n) => { let v = 'word'; for (let i = 0; i < n - 1; i++) v = { a: v }; return { a: v }; }; // the text is at level n
    for (const qIn of [undefined, 'a', 'a.a.a']) {
        assert.strictEqual(matches(nest(8), 'word', qIn), true, `8 ${qIn}`);
        assert.strictEqual(matches(nest(9), 'word', qIn), false, `9 ${qIn}`);
    }
    const path = (n) => Array(n).fill('a').join('.');
    assert.strictEqual(matches(nest(8), 'word', path(8)), true);
    assert.strictEqual(matches(nest(9), 'word', path(9)), false);
    assert.strictEqual(matches({ a: [[[[[[['word']]]]]]] }, 'word'), true);
    assert.strictEqual(matches({ a: [[[[[[[['word']]]]]]]] }, 'word'), false);
});

test('#125 sourceFilters: an unresolved placeholder is left out, braces a visitor typed are text', () => {
    const f = (s) => B.sourceFilters(s);
    assert.deepStrictEqual(f('?_q={?q}&_q_in={?in}&title={?t}'), { title: '{?t}' });
    assert.deepStrictEqual(f('?_q=%7Bx%7D&_q_in=a%7Bb%7D'), { _q: '{x}', _q_in: 'a{b}' });
    assert.deepStrictEqual(f('_q=a+b%26c%3Dd%23%25'), { _q: 'a b&c=d#%' });
    assert.deepStrictEqual(f('?_q=a&_q=b'), { _q: 'b' });
    assert.deepStrictEqual(f('?_q=a&_q={?q}'), {}, 'the last one counts, as for any other condition');
    assert.deepStrictEqual(f('?_q={?q}&_q=a'), { _q: 'a' });
    assert.deepStrictEqual(f('?_q=a{'), { _q: 'a{' });
    assert.deepStrictEqual(f('?a=1&?b=2&&c'), Object.fromEntries(new URLSearchParams('?a=1&?b=2&&c')), 'other parameters are read as before');
    assert.deepStrictEqual(f(''), {});
    const href = (q) => B.resolveSourceHref('_sys/data/r.json?_q={?q}&_limit=9', { _sys: { query: q } });
    const rows = [{ id: '1', t: 'a{b}c' }, { id: '2', t: 'other & more' }];
    const run = (q) => ids(B.filterLocalData(rows, href(q)));
    assert.deepStrictEqual(run({}), ['1', '2']);
    assert.deepStrictEqual(run({ q: '' }), ['1', '2']);
    assert.deepStrictEqual(run({ q: '{b}' }), ['1']);
    assert.deepStrictEqual(run({ q: '{x}' }), [], 'not every record');
    assert.deepStrictEqual(run({ q: '& more' }), ['2']);
    assert.deepStrictEqual(run({ q: 'x&_q=other' }), [], 'one value, whatever is typed');
});

test('#125 hasSearchKey', () => {
    for (const k of ['_q', '_q_in', '_q[]', '_q_in[]', '_q:ne', '_q_in:gt', '_q[a]']) assert.strictEqual(B.hasSearchKey({ id: '1', [k]: '' }), true, k);
    for (const k of ['q', '_qx', '_q_into', 'a_q', '_limit', '_Q']) assert.strictEqual(B.hasSearchKey({ [k]: 'x' }), false, k);
    assert.strictEqual(B.hasSearchKey(undefined), false);
});

test('#125 filterLocalData: search with other conditions, _total and paging in the order of the file', () => {
    const rows = [{ id: '3', t: 'web a', n: 1 }, { id: '1', t: 'WEB b', n: 2 }, { id: '2', t: 'other', n: 2 }, { id: '10', t: 'ｗｅｂ c', n: 2 }];
    assert.deepStrictEqual(ids(local(rows, '_q=web')), ['3', '1', '10']);
    const page = local(rows, '_q=web&_limit=1&_offset=1&_fields=n&_q_in=t');
    assert.deepStrictEqual({ ...page }, { id: '1', n: 2 }, '_limit=1 is one record');
    assert.strictEqual(page._total, 3);
    assert.deepStrictEqual(ids(local(rows, 'n=2&_q=web&_sort=id&_order=desc')), ['10', '1']);
    assert.strictEqual(local(rows, `_q=${'x'.repeat(201)}`)._total, 0);
    assert.deepStrictEqual(ids(local(rows, '_q_in=t')), ['3', '1', '2', '10']);
});

test('#125 local conditions: the rules of the server', () => {
    const rows = [
        { id: '1', t: 'Apple', tags: ['red'], meta: { isbn: 'X1' }, 'a.b': 'flat', e: null, _note: 'x' },
        { id: 'a*', t: 'a_b%', x: '😀' }, { id: '2', t: 'é𠮷', x: '～' }
    ];
    const cases = {
        't=a*': ['1', 'a*'], 't=*P*e': ['1'], 't=É*': [], 't=é_*': ['2'], 't=*': ['1', 'a*', '2'], 't=A_ple': [], 't=A_ple*': ['1'], 'id=a*': ['a*'], 'id=*': [], 'missing=*': [],
        'tags=red': [], [`tags=${enc('["red"]')}`]: ['1'], 'tags=*red*': ['1'], 'meta.isbn=X1': ['1'], 'meta.isbn:ne=X1': ['a*', '2'], 'a.b=flat': [],
        'e=null': [], 'missing=undefined': [], 'e:ne=x': ['1', 'a*', '2'], '_note=x': ['1'], '_limt=5': [], [`x:gt=${enc('\uFF00')}`]: ['a*', '2'], [`x:gt=${enc('～')}`]: ['a*']
    };
    for (const [q, expected] of Object.entries(cases)) assert.deepStrictEqual(ids(local(rows, q)), expected, q);
    for (const q of ['id=', 'id={x}']) { assert.deepStrictEqual(local(rows, q), []); assert.strictEqual(local(rows, q)._total, 0); }
    // Items that are not records match no condition
    assert.deepStrictEqual(ids(local([null, 'x', { id: '1' }, [1]], 't:ne=x')), ['1']);
    assert.strictEqual(local([null, 'x', { id: '1' }], '_sort=t').length, 3);
});

test('#125 local: an error while filtering gives nothing, not every record', () => {
    const r = local([null, { id: '1' }], '_sort=_created_at'); // null has no _created_at to read
    assert.deepStrictEqual(r, []);
    assert.strictEqual(r._total, 0);
});

test('#125 local `*` cannot be made to hang', () => {
    const start = Date.now();
    assert.deepStrictEqual(local([{ id: '1', t: 'a'.repeat(3000) }], 't=' + '*a'.repeat(60) + '*b'), []);
    assert.ok(Date.now() - start < 3000);
});

test('#125 local sorting: no value, numbers, texts; upper case first; equal values keep the order of the file', () => {
    const rows = [{ id: '10', v: 'banana' }, { id: '2', v: 5 }, { id: '1' }, { id: '7', v: 'Apple' }, { id: '6', v: true }, { id: '5', v: null }, { id: '4', v: 'Cherry' }, { id: '3', v: -1 }, { id: '8', v: 1 }];
    assert.deepStrictEqual(ids(local(rows, '_sort=v')), ['1', '5', '3', '6', '8', '2', '7', '4', '10']);
    assert.deepStrictEqual(ids(local(rows, '_sort=v&_order=desc')), ['10', '4', '7', '2', '6', '8', '3', '1', '5']);
    assert.deepStrictEqual(ids(local(rows, '_sort=v&_order=foo')), ids(local(rows, '_sort=v')));
    assert.deepStrictEqual(ids(local(rows, '_sort=id')), ['1', '10', '2', '3', '4', '5', '6', '7', '8']);
    assert.deepStrictEqual(ids(local([{ id: 10 }, { id: 2 }, { id: 1 }], '_sort=id')), [1, 10, 2]);
    assert.deepStrictEqual(ids(local([{ id: 'a', m: { v: 2 } }, { id: 'b', m: { v: 1 } }], '_sort=m.v')), ['b', 'a']);
    assert.deepStrictEqual(ids(local(rows, '_limit=20')), ids(rows), 'without _sort: the order of the file');
    for (const o of ['', '&_order=desc']) assert.deepStrictEqual(ids(local(rows, '_sort=none' + o)), ids(rows));
});

test('#125 local _limit: one record only for `_limit=1`, a negative one is no limit', () => {
    const rows = [{ id: '1' }, { id: '2' }, { id: '3' }];
    assert.strictEqual(local(rows, '_limit=1').id, '1');
    for (const l of ['01', '1.9', '1e3', '%201']) assert.deepStrictEqual(ids(local(rows, `_limit=${l}`)), ['1'], l);
    for (const l of ['-1', '-2', 'abc', '']) assert.strictEqual(local(rows, `_limit=${l}`).length, 3, l);
    assert.deepStrictEqual(local(rows, '_limit=0'), []);
});

test('#125 the feed option keeps the _sort, _order and _limit feeds had', () => {
    const rows = [{ id: 'b', title: 'banana' }, { id: 'A', title: 'Apple' }, { id: 'x' }, { id: 'c', title: 'Cherry' }];
    const feed = (q, r = rows) => local(r, q, { feed: true });
    const full = rows.filter(r => r.title);
    assert.deepStrictEqual(ids(feed('_sort=title', full)), ['A', 'b', 'c'], 'upper and lower case are the same');
    assert.deepStrictEqual(ids(feed('_sort=title&_order=foo', full)), ['c', 'b', 'A']);
    assert.deepStrictEqual(ids(feed('_sort=title')), ['A', 'b', 'x', 'c']);
    assert.strictEqual(feed('_limit=01').id, 'b');
    assert.deepStrictEqual(ids(feed('_limit=-1')), ['b', 'A', 'x']);
    assert.deepStrictEqual(feed('_offset=1&_limit=2&_fields=title').map(r => ({ ...r })), [{ id: 'A', title: 'Apple' }, { id: 'x' }]);
    assert.deepStrictEqual(ids(feed('_q=an&_q_in=title')), ['b']);
});

import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// The names of the fields a page does not get. Spec: docs/ja/data-api.md ("パスワードの項目").
const require = createRequire(import.meta.url);
const { secretNames, normalName } = require('../../server/secret-names.cjs');
const { isEveryField, holeMatcher } = require('../../server/name-patterns.cjs');

test('strip takes out the fields of the inputs, and nothing else', () => {
    const cases = [
        [['user[pw]'], { user: { pw: 's', name: 'x' }, 'user[pw]': 's', 'user.pw': 's' }, { user: { name: 'x' } }],
        [['members.0.pw'], { members: [{ pw: 's', name: 1 }, { pw: 's', name: 2 }] }, { members: [{ name: 1 }, { name: 2 }] }],
        [['pw_{i}'], { pw_1: 's', pw_2: 's', pw: 'x', pwx: 'x' }, { pw: 'x', pwx: 'x' }],
        [['members.{i}.pw'], { members: [{ pw: 's', name: 1 }] }, { members: [{ name: 1 }] }],
        [['members.{i}.pw'], { members: { a: { pw: 's', name: 1, b: { pw: 'x' } } } }, { members: { a: { name: 1, b: { pw: 'x' } } } }],
        [['{f.name}'], { id: '1', a: 1, _created_at: 'c', _updated_at: 'u' }, { id: '1', _created_at: 'c', _updated_at: 'u' }],
        [['pw'], { pw: 's', PW: 'x' }, { PW: 'x' }],
        [['user.pw'], { user: { pw: 's' } }, { user: {} }],
        [['user.pw'], { user: [{ pw: 's', n: 1 }] }, { user: [{ n: 1 }] }],
        [['パスワード'], { パスワード: 's', 名前: 'x' }, { 名前: 'x' }],
        [[], { pw: 'x' }, { pw: 'x' }]
    ];
    for (const [names, record, expected] of cases) assert.deepStrictEqual(secretNames(names).strip(structuredClone(record)), expected, names.join());
    const file = { url: 'kept' };
    assert.deepStrictEqual(secretNames(['f', 'g']).strip({ f: file, g: 'x' }, { keep: v => v === file }), { f: file });
    assert.ok(isEveryField('{f.name}') && !isEveryField('pw_{i}') && !isEveryField('{a}.pw'));
    assert.strictEqual(normalName('a[b][0].c'), 'a.b.0.c');
});

test('touches: the field, its parents, what is inside, other cases and odd ways to write a name', () => {
    const cases = [
        [['password'], ['password', 'PASSWORD', 'password.x', '"password"', "'password'", 'password[0]', 'pass"word', '.password', 'password.', 'a\\b', 'a{b}', 'a\nb', '', 'a'.repeat(201)],
            ['id', '_created_at', '_updated_at', 'name', 'passwor', 'password2', 'x.password', 'tags[0]', 'tags.0', 'お名前']],
        [['user[pw]'], ['user', 'user.pw', 'user.pw.0', 'user.0.pw', 'user[0].pw', 'user[pw]'], ['user.name', 'username', 'pw']],
        [['members.0.pw'], ['members', 'members.1.pw', 'members.pw', 'members.3', 'members[1].pw'], ['members.0.name', 'members.name']],
        [['pw_{i}'], ['pw_1', 'pw_'], ['pw', 'pwx']],
        [['{f.name}'], ['x', 'a.b'], ['id']],
        [[], [], ['password', '"x"']]
    ];
    for (const [names, yes, no] of cases) {
        const s = secretNames(names);
        for (const n of yes) assert.ok(s.touches(n), `${names}: ${n}`);
        for (const n of no) assert.ok(!s.touches(n), `${names}: not ${n}`);
    }
    const s = secretNames(['password', 'user[pw]', 'pw_{i}', '{f}']);
    for (const [name, expected] of [['password', true], ['PASSWORD', false], ['password.0', false], ['user.pw', true], ['user', false], ['pw_1', true], ['x', false]]) assert.strictEqual(s.isField(name), expected, name);
});

test('a name with many parts and a long condition do not take long', () => {
    const t = Date.now();
    secretNames(['{a}.{b}.{c}.x_{d}_{e}_{f}y']).touches('1.'.repeat(90) + 'x' + '_'.repeat(19));
    secretNames(['a.{b}.{c}.{d}.{e}.{f}.{g}.{h}.z']).touches('a.' + '1.'.repeat(98) + 'y');
    assert.ok(Date.now() - t < 1000);
});

test('an update keeps the password fields that were not sent or sent empty, also in lists', () => {
    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; }; // deepMerge of index.cjs
    const update = (names, stored, sent, shown = []) => {
        const s = secretNames(names);
        return JSON.parse(JSON.stringify(s.refillLists(stored, merge(structuredClone(stored), s.dropBlank(structuredClone(sent), new Set(shown.map(normalName)), stored)))));
    };
    const a = { pw: 'a', n: 'A' }, b = { pw: 'b', n: 'B' };
    const list = (...m) => ({ m });
    const hole = []; hole[1] = 'new';
    const cases = [
        ['empty', ['pw'], { pw: 's', n: 'a' }, { pw: '', n: '' }, [], { pw: 's', n: '' }],
        ['not sent', ['pw'], { pw: 's' }, {}, [], { pw: 's' }],
        ['new', ['pw'], { pw: 's' }, { pw: 'new' }, [], { pw: 'new' }],
        ['null', ['pw'], { pw: 's' }, { pw: null }, [], { pw: null }],
        ['shown', ['user[pw]'], { user: { pw: 's' } }, { user: { pw: '' } }, ['user[pw]'], { user: { pw: '' } }],
        ['swapped', ['m.0.pw'], list(a, b), list({ n: 'B', pw: '' }, { n: 'A', pw: '' }), [], list({ n: 'B', pw: 'b' }, { n: 'A', pw: 'a' })],
        ['one edited', ['m.0.pw'], list(a, b), list({ n: 'X', pw: '' }, { n: 'B', pw: '' }), [], list({ n: 'X', pw: 'a' }, { n: 'B', pw: 'b' })],
        ['one deleted', ['m.0.pw'], list(a, b), list({ n: 'B', pw: '' }), [], list({ n: 'B', pw: 'b' })],
        ['a copy added', ['m.0.pw'], list(a, b), list({ n: 'A', pw: '' }, { n: 'B', pw: '' }, { n: 'A', pw: '' }), [], list({ n: 'A', pw: 'a' }, { n: 'B', pw: 'b' }, { n: 'A' })],
        ['by id', ['m.0.pw'], list({ id: 1, pw: 'a' }, { id: 2, pw: 'b' }), list({ id: '2', pw: '' }, { id: '1', pw: 'new' }), [], list({ id: '2', pw: 'b' }, { id: '1', pw: 'new' })],
        ['one shown', ['m.0.pw'], list(a, b), list({ n: 'A', pw: '' }, { n: 'B', pw: '' }), ['m.0.pw'], list({ n: 'A', pw: '' }, { n: 'B', pw: 'b' })],
        ['all removed', ['m.0.pw'], list(a, b), list(), [], list()],
        ['pins', ['pins.0'], { pins: ['1', '2'] }, { pins: ['', 'new'] }, [], { pins: ['1', 'new'] }],
        ['pins: a position not sent', ['pins.0'], { pins: ['1', '2'] }, { pins: hole }, [], { pins: ['1', 'new'] }],
        ['pins: fewer', ['pins.0'], { pins: ['1', '2'] }, { pins: ['new'] }, [], { pins: ['new', '2'] }],
        ['pins: more', ['pins.0'], { pins: ['1'] }, { pins: ['', '', 'new'] }, [], { pins: ['1', '', 'new'] }],
        ['pins: shown', ['pins.0'], { pins: ['1', '2'] }, { pins: ['', '2'] }, ['pins.0', 'pins.1'], { pins: ['', '2'] }],
        ['pins[]', ['pins[]'], { pins: ['1', '2'] }, { pins: ['', 'new'] }, [], { pins: ['1', 'new'] }],
        ['pins: null', ['pins.0'], { pins: ['1', '2'] }, { pins: null }, [], { pins: null }],
        ['a list in a list', ['m.0.pins.0'], list({ n: 'A', pins: ['1', '2'] }, { n: 'B', pins: ['3', '4'] }), list({ n: 'B', pins: ['', 'x'] }, { n: 'A', pins: ['', ''] }), [], list({ n: 'B', pins: ['3', 'x'] }, { n: 'A', pins: ['1', '2'] })]
    ];
    for (const [what, names, stored, sent, shown, expected] of cases) assert.deepStrictEqual(update(names, stored, sent, shown), expected, what);
});

test('an update: an id on one side only does not part an item from its password', () => {
    const update = (stored, sent, names = ['m.0.pw']) => { const s = secretNames(names); return JSON.parse(JSON.stringify(s.refillLists({ m: stored }, s.dropBlank({ m: structuredClone(sent) }, new Set(), { m: stored })))).m; };
    const a = { id: '1', n: 'A', pw: 'a' }, b = { id: '2', n: 'B', pw: 'b' }, A = { n: 'A', pw: 'a' }, B = { n: 'B', pw: 'b' };
    const cases = [
        ['swapped, no id sent', [a, b], [{ n: 'B' }, { n: 'A' }], [B, A]], ['swapped, an empty id', [a, b], [{ id: '', n: 'B', pw: '' }, { id: '', n: 'A', pw: '' }], [{ id: '', ...B }, { id: '', ...A }]],
        ['deleted, no id sent', [a, b], [{ n: 'B' }], [B]], ['swapped, no id stored', [A, B], [{ id: '8', n: 'B' }, { id: '9', n: 'A' }], [{ id: '8', ...B }, { id: '9', ...A }]],
        ['deleted, no id stored', [A, B], [{ id: '8', n: 'B' }], [{ id: '8', ...B }]], ['another id is another item', [a, b], [{ id: '3', n: 'A' }, { id: '2', n: 'B' }], [{ id: '3', n: 'A' }, b]],
        ['the same content: by position', [A, { n: 'A', pw: 'c' }], [{ n: 'X' }, { n: 'A' }], [{ n: 'X', pw: 'a' }, { n: 'A', pw: 'c' }]],
        ['another order of the keys', [{ n: 'A', o: 1, pw: 'a' }, { n: 'B', o: 2, pw: 'b' }], [{ o: 2, n: 'B' }], [{ o: 2, n: 'B', pw: 'b' }]]
    ];
    for (const [what, stored, sent, expected] of cases) assert.deepStrictEqual(update(stored, sent), expected, what);
    const inner = (n, pw) => ({ n, user: { pw } });
    assert.deepStrictEqual(update([inner('A', 'a'), inner('B', 'b')], [{ n: 'B', user: { pw: '' } }], ['m.0.user.pw']), [inner('B', 'b')], 'inside a parent');
    assert.deepStrictEqual(update([inner('A', 'a')], [{ n: 'A', user: { pw: '' } }, { n: 'new', user: { pw: '' } }], ['m.0.user.pw']), [inner('A', 'a'), { n: 'new' }], 'no empty parent in a new item');
});

test('dropBlank leaves no empty parent or list, except a list that is stored', () => {
    const s = secretNames(['user.pw', 'm.0.pw', 'pins.0', 'a.b.pw']);
    const drop = (sent, stored = {}, shown = []) => JSON.parse(JSON.stringify(s.dropBlank(sent, new Set(shown), stored)));
    assert.deepStrictEqual(drop({ user: { pw: '' }, m: [{ pw: '' }, { pw: '' }], pins: ['', ''], a: { b: { pw: '' } }, n: '' }), { n: '' });
    assert.deepStrictEqual(drop({ user: { pw: '', n: '' }, m: [{ pw: '' }, { n: 'x', pw: '' }] }), { user: { n: '' }, m: [{}, { n: 'x' }] });
    assert.deepStrictEqual(drop({ user: {}, m: [{}], a: { b: {} } }), { user: {}, m: [{}], a: { b: {} } }, 'sent as they are');
    assert.deepStrictEqual(drop({ m: [{ pw: '' }, { pw: 'x' }, { pw: '' }] }), { m: [{}, { pw: 'x' }] }, 'only at the end');
    assert.deepStrictEqual(drop({ m: [{ pw: '' }, { pw: '' }] }, { m: [{ pw: 'a' }] }), { m: [{}] });
    assert.deepStrictEqual(drop({ m: [{ pw: '' }] }, { m: { a: 1 } }), {});
    assert.deepStrictEqual(drop({ m: [{ pw: '' }] }, { m: [{ pw: 'a' }, { pw: 'b' }] }), { m: [{}] });
    assert.deepStrictEqual(drop({ user: { pw: '' } }, {}, ['user.pw']), { user: { pw: '' } });
});

test('a very long key: compared in one pass up to a limit, and secret above it', () => {
    const s = secretNames(['a{x}b{y}c', 'user[pw]']);
    const long = 'a' + 'b'.repeat(900);
    assert.deepStrictEqual([s.kindOf(long), s.kindOf(long + 'c'), s.kindOf('a' + 'b'.repeat(50000))], ['', 'secret', 'secret']);
    assert.deepStrictEqual(s.strip({ n: 1, [long]: 1, [long + 'c']: 's', ['x'.repeat(1001)]: 's', user: { ['x'.repeat(1001)]: 's', n: 1 }, other: { ['x'.repeat(1001)]: 1 } }), { n: 1, [long]: 1, user: { n: 1 }, other: { ['x'.repeat(1001)]: 1 } });
    assert.deepStrictEqual(Object.keys(secretNames([]).strip({ ['x'.repeat(1001)]: 1 })).length, 1, 'no password fields');
    const cases = [[['a', 'a'], 'a', false], [['a', 'a'], 'aa', true], [['a', 'b', ''], 'axbx', true], [['ab', 'bc'], 'abc', false], [['', 'x', 'x', ''], 'x', false], [['', ''], '', true], [['a.b'], 'axb', false]];
    for (const [texts, value, expected] of cases) assert.strictEqual(holeMatcher(texts)(value), expected, texts.join('*') + ' ' + value);
});

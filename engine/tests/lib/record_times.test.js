import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #122, the engine: created / updated times, _sys.now / _sys.today, the date pipe and the date conditions.
// Spec: docs/ja/data-api.md (作成日時と更新日時, 日付の条件), pipes.md (date), system-variables.md (現在の日時).

const require = createRequire(import.meta.url);
const B = require('../../lib/engine.cjs');
const ENGINE = fileURLToPath(new URL('../../lib/engine.cjs', import.meta.url));
const T = 'Asia/Tokyo', N = 'America/New_York';

// Runs an expression with the engine (B) in a process whose own time zone is `tz`
const inZone = (tz, expr) => {
    const r = spawnSync(process.execPath, ['-e', `const B = require(${JSON.stringify(ENGINE)}); console.log(JSON.stringify(${expr}))`], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
};
const ZONES = ['UTC', T, N];

// ---------------------------------------------------------------------------------------------
// The fields
// ---------------------------------------------------------------------------------------------
test('#122 isRecordMeta: any segment of a name, whatever the case and spaces', () => {
    for (const n of ['_created_at', '_updated_at', '_created_at[]', '_created_at.x', '_CREATED_AT', '_Created_At', 'a._created_at', 'meta[_created_at]', 'meta[a._created_at]', ' _created_at ']) assert.ok(B.isRecordMeta(n), n);
    for (const n of ['created_at', '_created', '_created_at_x', 'x_created_at', '_created_by', 'id', '']) assert.ok(!B.isRecordMeta(n), n);
});

test('#122 stripRecordMeta: every depth, emptied objects go, {} and list positions stay, no prototype change', () => {
    const strip = (v) => B.stripRecordMeta(v);
    assert.deepStrictEqual(strip({ t: 1, _created_at: 'x', _UPDATED_AT: 'x', 'a._created_at': 1, meta: { _created_at: 1, k: 2, 'a._created_at': 3 } }), { t: 1, meta: { k: 2 } });
    assert.deepStrictEqual(strip({ a: { _created_at: 1 }, b: { c: { _updated_at: 1 } }, keep: {} }), { keep: {} });
    assert.deepStrictEqual(strip({ l: [{ _created_at: 1 }, { _created_at: 1, v: 2 }, 3], e: [] }), { l: [{}, { v: 2 }, 3], e: [] });
    const out = strip(JSON.parse('{"a":{"__proto__":{"x":1},"y":2}}'));
    assert.strictEqual(out.a.x, undefined);
    assert.deepStrictEqual(Object.keys(out.a), ['y']);
    let deep = 1;
    for (let i = 0; i < 50000; i++) deep = i % 2 ? [deep] : { a: deep };
    assert.ok(strip(deep), 'any depth');
    const input = { a: { _created_at: 1 } };
    strip(input);
    assert.deepStrictEqual(input, { a: { _created_at: 1 } }, 'the input is not changed');
});

test('#122 sameContent: only the own id and the times are left out', () => {
    assert.ok(B.sameContent({ id: 1, a: 1, b: { x: 1, y: 2 }, _created_at: 'a' }, { b: { y: 2, x: 1 }, a: 1, id: 'z', _updated_at: 'q' }));
    assert.ok(!B.sameContent({ author: { id: 1 } }, { author: { id: 2 } }));
    assert.ok(!B.sameContent({ n: 5 }, { n: '5' }));
    assert.ok(!B.sameContent({ l: [1, 2] }, { l: [2, 1] }));
    assert.ok(!B.sameContent({ a: 1 }, { a: 1, note: '' }));
    assert.ok(!B.sameContent({ a: null }, {}));
});

test('#122 stampCreate / stampUpdate', () => {
    assert.deepStrictEqual(B.stampCreate({ t: 1 }, 'N'), { t: 1, _created_at: 'N', _updated_at: 'N' });
    assert.deepStrictEqual(B.stampUpdate({ _created_at: 'C' }, { t: 1 }, 'N'), { t: 1, _created_at: 'C', _updated_at: 'N' });
    assert.deepStrictEqual(B.stampUpdate({}, { t: 1, _created_at: 'X' }, 'N'), { t: 1, _updated_at: 'N' });
});

test('#122 {article._created_at} of a list with one record; __timeZone cannot be read', () => {
    assert.strictEqual(B.getNestedValue({ a: [{ _created_at: 'C' }] }, 'a._created_at'), 'C');
    assert.strictEqual(B.getNestedValue({ a: [{ _created_at: 'C' }, {}] }, 'a._created_at'), undefined);
    assert.strictEqual(B.getNestedValue({ a: [{ _x: 'C' }] }, 'a._x'), undefined, 'other _ names are not taken from the record');
    assert.strictEqual(B.getNestedValue({ _sys: { __timeZone: T } }, '_sys.__timeZone'), undefined);
});

// ---------------------------------------------------------------------------------------------
// The date pipe
// ---------------------------------------------------------------------------------------------
// [value, on a site in Tokyo, on a site in New York]
const PIPE = [
    ['2026-12-11', '2026/12/11 00:00'], ['2026-12', '2026/12/01 00:00'], ['2026', '2026/01/01 00:00'],
    ['2026-12-11T09:00:00Z', '2026/12/11 18:00', '2026/12/11 04:00'],
    ['2026-12-11T09:00:00+09:00', '2026/12/11 09:00', '2026/12/10 19:00'],
    ['2026-12-11T09:00:00+0900', '2026/12/11 09:00', '2026/12/10 19:00'],
    ['2026-12-11T09:00:00.123+09:00', '2026/12/11 09:00', '2026/12/10 19:00'],
    ['2026-12-11T09:00', '2026/12/11 09:00'], ['2026-12-11T09:00:30', '2026/12/11 09:00'], ['2026-12-11 09:00', '2026/12/11 09:00'],
    ['2026/12/11', '2026/12/11 00:00'], ['2026-1-5', '2026/01/05 00:00'], ['2026/12/11 9:00', '2026/12/11 09:00'],
    ['12-11-2026', '2026/12/11 00:00'], ['11-Dec-2026', '2026/12/11 00:00'], ['Dec 11, 2026', '2026/12/11 00:00'],
    ['2026-12-11 9:00 PM', '2026/12/11 21:00'],
    ['Fri, 11 Dec 2026 09:00:00 GMT', '2026/12/11 18:00', '2026/12/11 04:00'],
    ['2026/12/11 09:00 +0900', '2026/12/11 09:00', '2026/12/10 19:00'],
    ['Dec 11 2026 09:00 EST', '2026/12/11 23:00', '2026/12/11 09:00'],
    ['Fri Dec 11 2026 09:00:00 GMT+0900 (Japan Standard Time)', '2026/12/11 09:00', '2026/12/10 19:00'],
    [1700000000000, '2023/11/15 07:13', '2023/11/14 17:13'],
    ['1700000000000', '1700000000000'], ['20261211', '20261211'],
    ['2026-02-30', '2026/03/02 00:00'], ['2026-12-11T24:00', '2026/12/12 00:00'],
    ['2026-13-01', '2026-13-01'], ['abc', 'abc'],
    ['', ''], [null, ''], [0, ''], [false, '']
];
const pipeExpr = (values, zone) => `${JSON.stringify(values)}.map(v => B.resolveValue("{v | date: 'yyyy/mm/dd HH:MM'}", { v, _sys: { __timeZone: ${JSON.stringify(zone)} } }))`;
test('#122 the date pipe: every row of the table, whatever the time zone of the runtime', () => {
    for (const tz of ZONES) {
        assert.deepStrictEqual(inZone(tz, pipeExpr(PIPE.map(r => r[0]), T)), PIPE.map(r => r[1]), `runtime ${tz}, site ${T}`);
        assert.deepStrictEqual(inZone(tz, pipeExpr(PIPE.map(r => r[0]), N)), PIPE.map(r => r[2] || r[1]), `runtime ${tz}, site ${N}`);
    }
});

test('#122 the date pipe without a site time zone uses the runtime; an unknown name warns once and does too', () => {
    assert.strictEqual(inZone(T, `B.resolveValue("{v | date: 'dd HH:MM'}", { v: '2026-12-11T20:00:00Z' })`), '12 05:00');
    const warn = console.warn, seen = [];
    console.warn = (m) => seen.push(m);
    try {
        for (let i = 0; i < 2; i++) assert.match(B.resolveValue("{v | date}", { v: '2026-12-11T12:00:00Z', _sys: { __timeZone: 'Foo/Bar' } }), /^2026\/12\/1[12]$/);
    } finally { console.warn = warn; }
    assert.strictEqual(seen.length, 1);
    // a second argument of the pipe never picks the time zone
    assert.strictEqual(B.resolveValue("{v | date: 'dd HH', 'America/New_York'}", { v: '2026-12-11T12:00:00Z', _sys: { __timeZone: T } }), '11 21');
});

// The time must grow with the length, not with its square: these took seconds to minutes. The limit is wide, for a slow computer.
const withinSeconds = (label, fn) => {
    const from = process.cpuUsage();
    fn();
    const { user, system } = process.cpuUsage(from);
    assert.ok(user + system < 5e6, `${label}: ${(user + system) / 1000} ms`);
};
test('#122 long texts and long lists of dates take no time', () => {
    const n = 100000, pad = ' '.repeat(n);
    const texts = [`2026-12-11 1:00${pad}(x`, `2026-12-11 1:00${pad}+0900`, `Dec 11 2026 (${'1Z('.repeat(n)}`, `Dec 11 2026 (${'1Z('.repeat(n)})`, `Dec 11 2026 09:00${'('.repeat(n)}`,
        `2026-12-11 1:00:00.${'1'.repeat(n)}`, `2026-12-11 1:00:00.${'1'.repeat(n)}x`, `2026-12-11T09:00${pad}x`, '1:00 '.repeat(n), 'GMT'.repeat(n), '-'.repeat(n), '1'.repeat(n)];
    for (const v of texts) {
        withinSeconds('date ' + v.slice(0, 24), () => B.resolveValue('{v | date}', { v, _sys: { __timeZone: T } }));
        withinSeconds('condition ' + v.slice(0, 24), () => ['gt', 'gte', 'lt', 'lte'].forEach(op => B.dateCondition(op, v, T)));
        withinSeconds('local ' + v.slice(0, 24), () => B.filterLocalData([{ a: v }, { a: 1 }], '?a:gt=1&_created_at:lte=' + encodeURIComponent(v), false, { timeZone: T }));
    }
    const dates = Array.from({ length: 3000 }, (_, i) => `2027-01-01T00:${String(i % 60).padStart(2, '0')}:${String(i % 59).padStart(2, '0')}.${i}`).join(',');
    withinSeconds('data-t-if with a list of dates', () => { for (let i = 0; i < 300; i++) assert.ok(!B.evaluateCondition(`r._created_at:gte=${dates}`, { r: WHEN[1], _sys: { __timeZone: T } })); });
});

test('#122 the date pipe: a text too long to be a real date is shown as it is written; a comment at the end is not part of the time', () => {
    const show = (v) => B.resolveValue("{v | date: 'dd HH:MM'}", { v, _sys: { __timeZone: T } });
    assert.strictEqual(show(`2026-12-11 09:00${' '.repeat(100)}+0000`), B.resolveValue("{v | date: 'dd HH:MM'}", { v: new Date('2026-12-11T09:00:00Z').getTime(), _sys: {} }));
    assert.strictEqual(show('Dec 11 2026 09:00   GMT  +0900   (JST)'), '11 09:00');
    assert.strictEqual(show('Dec 11 2026 09:00  -0500'), '11 23:00');
    assert.strictEqual(show('Dec 11 2026 09:00 (1Z)'), '11 09:00', 'a zone in the comment does not count');
});

test('#122 sysTime: today in the time zone', () => {
    const d = new Date('2026-12-10T15:00:00Z');
    assert.deepStrictEqual(B.sysTime(d, T), { now: '2026-12-10T15:00:00.000Z', today: '2026-12-11', __timeZone: T });
    assert.strictEqual(B.sysTime(d, N).today, '2026-12-10');
    assert.strictEqual(B.sysTime(new Date('2026-12-10T14:59:59.999Z'), T).today, '2026-12-10');
});

// ---------------------------------------------------------------------------------------------
// Date conditions
// ---------------------------------------------------------------------------------------------
const start = (day, zone) => B.dateCondition('gte', day, zone)[0][1];
test('#122 dateCondition: days, months, years, times, offsets', () => {
    const FLOOR = ['gte', '0000-01-01T00:00:00.000Z'];
    assert.deepStrictEqual(B.dateCondition('gte', '2026-12-11', T), [['gte', '2026-12-10T15:00:00.000Z']]);
    assert.deepStrictEqual(B.dateCondition('gt', '2026-12-11', T), [['gte', '2026-12-11T15:00:00.000Z']]);
    assert.deepStrictEqual(B.dateCondition('lt', '2026-12-11', T), [['lt', '2026-12-10T15:00:00.000Z'], FLOOR]);
    assert.deepStrictEqual(B.dateCondition('lte', '2026-12-11', T), [['lt', '2026-12-11T15:00:00.000Z'], FLOOR]);
    assert.deepStrictEqual(B.dateCondition('lte', '2026-12', T)[0], ['lt', '2026-12-31T15:00:00.000Z']);
    assert.deepStrictEqual(B.dateCondition('gt', '2026', T)[0], ['gte', '2026-12-31T15:00:00.000Z']);
    assert.deepStrictEqual(B.dateCondition('lt', '2026-12-11T09:00', T)[0], ['lt', '2026-12-11T00:00:00.000Z']);
    assert.deepStrictEqual(B.dateCondition('gte', '2026-12-11T09:00:01.5+09:00', N)[0], ['gte', '2026-12-11T00:00:01.500Z']);
    assert.deepStrictEqual(B.dateCondition('gte', '2026-12-11T09:00Z', N)[0], ['gte', '2026-12-11T09:00:00.000Z']);
    for (const v of ['2026-02-30', '2026-13-01', '2026-02-30T09:00', 'abc']) assert.deepStrictEqual(B.dateCondition('gte', v, T), [['gte', v]]);
    // the ends of the calendar still compare as text
    assert.ok(B.dateCondition('lte', '9999-12-31', N)[0][1] > '2026');
    assert.ok(B.dateCondition('gte', '0000-01-01', T)[0][1] < '2026');
});

test('#122 dateCondition: daylight saving changes', () => {
    assert.strictEqual(start('2026-03-08', N), '2026-03-08T05:00:00.000Z');
    assert.strictEqual(B.dateCondition('gt', '2026-03-08', N)[0][1], '2026-03-09T04:00:00.000Z');
    assert.strictEqual(start('2026-11-01', N), '2026-11-01T04:00:00.000Z');
    assert.strictEqual(B.dateCondition('gt', '2026-11-01', N)[0][1], '2026-11-02T05:00:00.000Z');
    assert.strictEqual(start('2018-11-04', 'America/Sao_Paulo'), '2018-11-04T03:00:00.000Z', 'no midnight');
    assert.strictEqual(start('2026-04-24', 'Africa/Cairo'), '2026-04-23T22:00:00.000Z');
    assert.strictEqual(start('2026-11-01', 'America/Havana'), '2026-11-01T04:00:00.000Z', 'midnight twice: the earlier');
    assert.strictEqual(start('2011-12-30', 'Pacific/Apia'), '2011-12-30T10:00:00.000Z', 'a day that does not exist');
    assert.strictEqual(start('2026-03-08T02:30', N), '2026-03-08T07:30:00.000Z', 'a skipped time');
    assert.strictEqual(start('2026-11-01T01:30', N), '2026-11-01T05:30:00.000Z', 'a repeated time: the earlier');
});

test('#122 expandDateFilters: the narrower of two equal keys, blanks and placeholders untouched, other fields unchanged', () => {
    const e = (f) => B.expandDateFilters(f, T);
    assert.deepStrictEqual(e({ '_created_at:gte': '2026-12-11', '_created_at:gt': '2026-12-11' }), { '_created_at:gte': '2026-12-11T15:00:00.000Z' });
    assert.deepStrictEqual(e({ '_created_at:lte': '2026-12-11', '_created_at:lt': '2026-12-11', '_created_at:gte': '2026-12-01' }),
        { '_created_at:lt': '2026-12-10T15:00:00.000Z', '_created_at:gte': '2026-11-30T15:00:00.000Z' });
    const same = { '_created_at:lte': '', '_updated_at:gt': '{?d}', date: '2026-12-11', 'date:lte': '2026-12-11', _created_at: '2026-12-11', '_created_at:ne': '2026-12-11', _sort: '_created_at' };
    assert.deepStrictEqual(e(same), same);
    for (const gte of ['', '{?from}']) {
        for (const f of [{ '_created_at:gte': gte, '_created_at:lt': '2026-12-11' }, { '_created_at:lt': '2026-12-11', '_created_at:gte': gte }]) {
            assert.strictEqual(e(f)['_created_at:gte'], '0000-01-01T00:00:00.000Z', 'an ignored bound does not drop the lower one');
        }
    }
});

const WHEN = [
    { id: 'before', _created_at: '2026-12-10T14:59:59.999Z' }, { id: 'first', _created_at: '2026-12-10T15:00:00.000Z' },
    { id: 'last', _created_at: '2026-12-11T14:59:59.999Z' }, { id: 'after', _created_at: '2026-12-11T15:00:00.000Z' },
    { id: 'empty', _created_at: '' }, { id: 'null', _created_at: null }, { id: 'none' }
];
const QUERIES = [
    ['_created_at:gte=2026-12-11', ['first', 'last', 'after']], ['_created_at:gt=2026-12-11', ['after']],
    ['_created_at:lt=2026-12-11', ['before']], ['_created_at:lte=2026-12-11', ['before', 'first', 'last']],
    ['_created_at:gte=2026-12-11&_created_at:lte=2026-12-11', ['first', 'last']],
    ['_created_at:gte=2026-12&_created_at:lte=2026-12', ['before', 'first', 'last', 'after']], ['_created_at:lt=2026', []]
];
test('#122 date conditions: data-t-source in local mode and data-t-if agree', () => {
    const _sys = { __timeZone: T };
    for (const [q, ids] of QUERIES) {
        assert.deepStrictEqual(B.filterLocalData(WHEN, '?' + q, false, { timeZone: T }).map(r => r.id), ids, q);
        const cond = q.split('&').map(c => 'r.' + c).join(' ');
        assert.deepStrictEqual(WHEN.filter(r => B.evaluateCondition(cond, { r, _sys })).map(r => r.id), ids, 'data-t-if ' + q);
    }
    assert.ok(B.evaluateCondition('r._created_at:gte=2027,2026-12-11', { r: WHEN[1], _sys }), 'a list of values: any of them');
});

test('#122 data-t-if: the same condition in two time zones, one after the other', () => {
    const first = (timeZone) => B.evaluateCondition('r._created_at:gte=2026-12-11', { r: WHEN[1], _sys: { __timeZone: timeZone } });
    // midnight in Tokyo is still December 10 in New York
    assert.deepStrictEqual([T, N, T, N].map(first), [true, false, true, false]);
});

test('#122 publish dates: only past and today, in local mode and data-t-if', () => {
    const rows = [['empty', ''], ['null', null], ['none'], ['past', '2026-12-01'], ['today', '2026-12-11'], ['future', '2026-12-12']].map(([id, d]) => d === undefined ? { id } : { id, publish_on: d });
    assert.deepStrictEqual(B.filterLocalData(rows, '?publish_on:gte=1900-01-01&publish_on:lte=2026-12-11').map(r => r.id), ['past', 'today']);
    const _sys = { today: '2026-12-11' };
    assert.deepStrictEqual(rows.filter(article => B.evaluateCondition('article.publish_on article.publish_on:lte={_sys.today}', { article, _sys })).map(r => r.id), ['past', 'today']);
});

// ---------------------------------------------------------------------------------------------
// Names sent by a visitor
// ---------------------------------------------------------------------------------------------
const render = async (html, data) => {
    const doc = new JSDOM(`<body>${html}</body>`).window.document;
    await new B.Engine({}).processElement(doc.body, data);
    return doc;
};
test('#122 data-t-scope: no key of the record or of the URL replaces _sys or another record\'s time', async () => {
    const _sys = { today: '2026-12-11', user: { role: '' }, query: {}, __timeZone: T };
    const evil = { today: '1999-01-01', user: { role: 'admin' }, query: { name: 'EVIL' } };
    const probe = '<i>{_sys.today}|{_sys.user.role}|{_sys.today | date: \'yyyy\'}</i><b data-t-if="_sys.user.role">ADMIN</b><input name="name">';
    const check = (doc, label) => {
        assert.strictEqual(doc.querySelector('i').textContent, '2026-12-11||2026', label);
        assert.strictEqual(doc.querySelector('b'), null, label);
        assert.strictEqual(doc.querySelector('input').value, '', label);
    };
    const keys = [{ _sys: evil }, { '_sys.today': '1999-01-01', '_sys.user.role': 'admin', '_sys.query.name': 'EVIL' }, { '_sys.user': { role: 'admin' } }];
    for (const k of keys) {
        const label = JSON.stringify(k);
        check(await render(`<div data-t-scope="a">${probe}</div>`, { a: { ...k }, _sys }), label);
        check(await render(`<div data-t-scope="a.meta">${probe}</div>`, { a: { meta: k }, _sys }), 'nested ' + label);
        check(await render(`<div data-t-list="l"><div data-t-scope="l.items">${probe}</div></div>`, { l: [{ items: [k] }], _sys }), 'list ' + label);
    }
    check(await render(`<div data-t-scope="_sys.query">${probe}</div>`, { _sys: { ..._sys, query: { '_sys.user.role': 'admin', '_sys.today': '1999' } } }), 'the URL');
    const a = { _created_at: 'REAL' };
    const q = await render('<div data-t-scope="_sys.query"><i>{a._created_at}</i></div>', { a, _sys: { ..._sys, query: { 'a._created_at': '1999' } } });
    assert.strictEqual(q.querySelector('i').textContent, 'REAL');
    const own = await render('<div data-t-scope="a"><i>{_created_at}</i></div>', { a, _sys });
    assert.strictEqual(own.querySelector('i').textContent, 'REAL', 'the time of the record itself');
    const tags = await render('<ul><li data-t-list="_sys.form.tags">{_sys.form.tags}</li></ul>', { _sys: { ..._sys, form: { tags: ['x', 'y'] } } });
    assert.deepStrictEqual(Array.from(tags.querySelectorAll('li'), e => e.textContent), ['x', 'y']);
});

test('#122 the data-t-fields the engine writes has no created / updated time', async () => {
    const doc = await render('<form method="POST" action="_sys/data/a.json?_method=PUT"><input name="t"><input name="_created_at"><input name="m._updated_at"></form>', { _sys: {} });
    assert.strictEqual(doc.querySelector('[name=data-t-fields]').getAttribute('value'), 't');
});

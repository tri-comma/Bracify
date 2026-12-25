import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #125 on the server: the keyword search in SSR and Studio, what a visitor cannot find out with it, DELETE, and the
// same conditions as local mode. Spec: docs/ja/data-api.md (キーワード検索), security.md, database.md.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const Bracify = require('../../lib/engine.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const messages = require('../../server/messages.cjs');
const { fetchSource, hiddenFieldsOf } = require('../../server/ssr-data.cjs');
const { scanWriteForms } = require('../../server/schema-scanner.cjs');
const { Feeds } = require('../../server/feeds.cjs');
const BaseAdapter = require('../../server/db/drivers/base.cjs');
const sqlite3 = require('sqlite3');
db.setDriver(sqlite3);

const enc = encodeURIComponent;
const roots = [];
const write = (dir, files) => {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
};
const project = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-search-')); roots.push(d); return write(d, files); };
after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
async function withDb(files, fn) {
    const dbm = await db.openProject(project(files));
    try { return await fn(dbm); } finally { await dbm.close(); }
}
const page = (body) => `<!DOCTYPE html><html lang="en"><head></head><body>${body}</body></html>`;
const ids = (r) => r.map(x => x.id);
const byId = (rows) => [...rows].sort((a, b) => String(a.id) < String(b.id) ? -1 : 1);

// ---------------------------------------------------------------------------------------------
// The same conditions in SQLite and in filterLocalData
// ---------------------------------------------------------------------------------------------
const ROWS = [
    { id: 10, k: 'a10', title: 'Apple', n: 2, ok: true, tags: ['red', 'blue'], meta: { isbn: 'X1', n: 5 }, f: 0.30000000000000004, big: 1e21, d: '2026-01-02', e: '' },
    { id: 2, k: 'b2', title: 'banana', n: '10', ok: false, tags: [], meta: { isbn: 'x2', n: 10 }, f: 1.5, d: '', e: null, sp: ' 5 ' },
    { id: 1, k: 'c1', title: 'Cherry 100%', n: 10, ok: 'true', tags: ['red'], f: 3, nm: '5abc', _note: 'x' },
    { id: 'z', k: 'dz', title: 'a*b', n: null, ok: 1, meta: null, f: '1e3', neg: 0 },
    { id: '01', k: 'e01', n: 'abc', ok: 0, title: '日本語ガ', 'a.b': 'flat', entity: 'q' },
    { id: 'B', k: 'fB', title: 'é𠮷Ａ', n: -3, meta: 'str', f: ' 7', x: '😀' },
    { id: 'b', k: 'gb', title: 'a_b', n: '2', x: '～', ok: 'TRUE' }
];
const CONDITIONS = `
_limit=100|title=Apple|title=apple|title=a*|title=A*|title=*b|title=a*b|title=*%*|title=%25a*|title=a_b|title=*_*|title=*|title=É*|title=é_*|title=*ガ*|title=*𠮷*|title=*a*e*|x=*_*
n=10|n=10.0|n=*|n:ne=10|n:gt=3|n:lt=3|n:lte=-3|n:gt=abc|n:ne=|n:gt=|ok=true|ok=false|ok=1|ok:ne=true|ok:gt=0
tags=red|tags=["red","blue"]|tags=red,blue|tags=*red*|tags:ne=red|tags:gt=0|tags:gt=a|meta.isbn=X1|meta.isbn=x*|meta.n:gt=5|meta.isbn:ne=X1|meta=*X1*|meta={"isbn":"X1","n":5}|meta=str|a.b=flat
f:gte=1000|f:gt=5|f=3|big=1e21|nm:gt=4|nm:gt=5|sp:gte=5|sp=5|neg=0|e=|e=null|e:ne=null|e:ne=x|d:lte=2026-12-31
missing=undefined|missing=null|missing=*|missing:ne=x|missing:gt=0|title:gt=b|x:gt=%EF%BC%80|id=1|id=01|id=*|id=b|id=B|id:gt=1|id:ne=1|id:gt=a|id=|id={x}|_foo=1|_foo:ne=1|_foo=|_note=x|_note:gt=a|_created_at=x
n=10&n=2|n=2&n=|n=&n=2|id=&id=1|_limit=0|_limit=-1|_limit=-2|_limit=abc|_limit=|_limit=2abc|_limit=1.9|_limit=01|_limit=1|_limit=1&_offset=99|_limit=%201|_limit=1e3|_limit={x}
_offset=2|_offset=-2|_offset=abc|_offset=1.7|_offset=2&_limit=2|_sort=title|_sort=title&_order=desc|_sort=n|_sort=n&_order=desc|_sort=id|_sort=id&_order=desc|_sort=k&_order=DESC|_sort=k&_order=foo|_sort=k&_order=%20desc|_sort=k&_order=|_sort=f
_fields=title|_fields=title,meta&_limit=1|name'=x|"x"=y|a:foo=1|n:=10
_q=apple|_q=ＡＰＰＬＥ|_q=a|_q=a&_q_in=title|_q=a b|_q=%7Bx%7D|_q={?q}|_q=|_q=%E3%80%80|_q=a&_q=ガ|_q_in=title|_q=red&_q_in=tags|_q=red&_q_in=title|_q=x1&_q_in=meta|_q=x1&_q_in=meta.isbn|_q=10&_q_in=n|_q=10|_q=b&_q_in=id|_q=a&_q_in={?in}
_q=x&_q_in=nothere|_q=a&_fields=title|_q=x1&_fields=title|_q=a&_limit=2|_q=a&_limit=2&_offset=1|_q=a&_limit=1|_q=a&_offset=99|_q=a&n:gt=1|_q=a&title=a*|_q=a&id=|_q=a&_sort=title&_order=desc|_q=a&_sort=k&_order=desc&_limit=2|_q:ne=x|_q=*|_q=%25|_q=_
`.split(/[|\n]/).filter(Boolean);
// Equal values, so the order differs when the file is not in id order
const TIES = ['_sort=ok', '_sort=ok&_order=desc', '_sort=x', '_sort=x&_order=desc', '_sort=meta', '_sort=meta.isbn', '_sort=meta.isbn&_order=desc', '_sort=tags', '_sort=missing', '_sort=missing&_order=desc', '_sort=', "_sort=k'&_limit=2"];
const shape = (r) => r && { one: !Array.isArray(r), total: r._total, records: [].concat(r).map(x => ({ ...x, id: String(x.id) })) };

// Runs fn(both) with both(query) -> [server, local]
async function withBoth(rows, suffix, fn) {
    await withDb({ '_sys/data/t.json': rows }, (dbm) => fn(async (q) => {
        const href = `_sys/data/t.json?${q}${suffix && !/_sort=./.test(q) ? suffix : ''}`;
        return [shape(await fetchSource(href, { db: dbm, maxLimit: 1000 })), shape(Bracify.filterLocalData(structuredClone(rows), href))];
    }));
}

test('#125 a file in id order: the same records, order, _total and shape on the server and locally', async () => {
    await withBoth(byId(ROWS), '', async (both) => {
        for (const q of [...CONDITIONS, ...TIES]) { const [server, local] = await both(q); assert.ok(server, q); assert.deepStrictEqual(local, server, q); }
    });
});

test('#125 a file in another order: the same with a _sort on a field whose values all differ', async () => {
    await withBoth(ROWS, '&_sort=k', async (both) => {
        for (const q of CONDITIONS) { const [server, local] = await both(q); assert.deepStrictEqual(local, server, q); }
        // Equal values: the same records, in the order of the ids on the server and of the file locally
        for (const q of TIES.filter(t => !t.includes('_limit'))) {
            const [server, local] = await both(q);
            assert.deepStrictEqual(ids(local.records).sort(), ids(server.records).sort(), q);
        }
    });
    await withBoth(ROWS, '', async (both) => {
        const order = async (q) => (await both(q)).map(r => ids(r.records));
        assert.deepStrictEqual(await order('_limit=9'), [['01', '1', '10', '2', 'B', 'b', 'z'], ['10', '2', '1', 'z', '01', 'B', 'b']]);
        assert.deepStrictEqual(await order('_sort=missing&_order=desc'), [['01', '1', '10', '2', 'B', 'b', 'z'], ['10', '2', '1', 'z', '01', 'B', 'b']]);
        assert.deepStrictEqual(await order('_q=a&_q_in=title&_limit=2'), [['10', '2'], ['10', '2']]);
    });
});

test('#125 the differences that stay: number texts, the `entity` column, undocumented forms', async () => {
    await withBoth(byId(ROWS), '', async (both) => {
        const found = async (q) => (await both(q)).map(r => r && ids(r.records));
        assert.deepStrictEqual(await found('f=0.3'), [['10'], []]);
        assert.deepStrictEqual(await found('f=0.30000000000000004'), [[], ['10']]);
        assert.deepStrictEqual(await found('big=1.0e%2B21'), [['10'], []]);
        assert.deepStrictEqual(await found('tags[0]=red'), [['1', '10'], []]);
        assert.deepStrictEqual(await found('=v'), [null, []]);
        assert.deepStrictEqual(await found('_sort=entity'), [['01', '1', '10', '2', 'B', 'b', 'z'], ['1', '10', '2', 'B', 'b', 'z', '01']]);
    });
});

// ---------------------------------------------------------------------------------------------
// The order of the server
// ---------------------------------------------------------------------------------------------
test('#125 the order of the server is the one it had, with or without a search', async () => {
    await withDb({ 'index.html': page('') }, async (dbm) => {
        for (const e of ['a', 't', 'u']) for (let i = 0; i < 60; i++) await dbm.save(e, String((i * 37) % 60) + (i % 3 ? '' : 'x'), { s: i % 2 ? 'a' : 'b', w: 'word', ...(i % 4 === 3 ? {} : { g: i % 4 }) });
        const text = (a, b) => a < b ? -1 : a > b ? 1 : 0;
        const all = (await dbm.projectDB._all("SELECT id, value FROM data_records WHERE entity = 't'")).map(r => ({ ...JSON.parse(r.value), id: r.id }));
        for (const sort of ['', 's', 'g', 'id', 'entity']) {
            for (const desc of [false, true]) {
                const dir = desc ? -1 : 1;
                const expected = [...all].sort((a, b) => (sort === 's' || sort === 'id' ? dir * text(a[sort], b[sort]) : sort === 'g' ? dir * ((a.g ?? -1) - (b.g ?? -1)) : 0) || text(a.id, b.id));
                for (const [limit, offset] of [[undefined, undefined], [7, undefined], [20, 13], [undefined, 9]]) {
                    const f = { ...(sort ? { _sort: sort, _order: desc ? 'desc' : 'asc' } : {}), ...(limit ? { _limit: String(limit) } : {}), ...(offset ? { _offset: String(offset) } : {}) };
                    const want = ids(expected.slice(offset || 0, limit ? (offset || 0) + limit : undefined));
                    assert.deepStrictEqual(ids(await dbm.find('t', f)), want, JSON.stringify(f));
                    const found = await dbm.find('t', { ...f, _q: 'word' });
                    assert.deepStrictEqual(ids(found), want, 'search ' + JSON.stringify(f));
                    assert.strictEqual(found._total, 60);
                    assert.ok(!Object.keys(found).includes('_total'));
                }
            }
        }
        assert.strictEqual(await dbm.count('t', { _q: 'word', s: 'a', _limit: '3' }), 30);
        assert.strictEqual(await dbm.count('t', { _q: 'none' }), 0);
        assert.strictEqual((await dbm.find('t', { _q: 'word' }))._total, 60);
        assert.strictEqual((await dbm.find('t', {}))._total, undefined);
    });
});

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------
const SITE = {
    'search.html': `<!DOCTYPE html><html lang="en"><head><link data-t-source="r" href="_sys/data/notes.json?_q={?q}&_q_in=t,tags&_limit=2"></head><body>
<form method="GET" action="search.html"><input type="search" name="q"></form><p id="n">{r._total}</p><ul><li data-t-list="r">{r.t}</li></ul></body></html>`,
    'auto.html': page('<link data-t-source="r" href="_sys/data/notes.json?_q={?}"><ul><li data-t-list="r">{r.t}</li></ul>'),
    '_sys/data/notes.json': [
        { id: '1', t: 'Web design', tags: ['red'] }, { id: '2', t: 'web & more', tags: [] }, { id: '3', t: 'a=b#c%d+e*f' }, { id: '4', t: 'brace {x}' }, { id: '5', t: 'ウェブ入門', secretNote: 'hidden' }
    ]
};
async function serve(files, options, fn) {
    const dir = project(files), logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, ...options });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    const call = (url, o = {}) => fetch(base + url, { redirect: 'manual', ...o, headers: { Connection: 'close', Origin: base, ...(o.headers || {}) } });
    // The rows and _total a page shows
    const search = async (p, headers) => {
        const doc = new JSDOM(await (await call(p, { headers })).text()).window.document;
        return { rows: Array.from(doc.querySelectorAll('li'), e => e.textContent), total: doc.querySelector('#n') ? doc.querySelector('#n').textContent : undefined };
    };
    try { return await fn({ dir, server, base, call, search, logs }); } finally { await server.stop(); }
}

test('#125 SSR: a search page', async () => {
    await serve(SITE, { dev: true }, async ({ search }) => {
        const cases = {
            'web': [['Web design', 'web & more'], '2'], 'ＷＥＢ red': [['Web design'], '1'], '& more': [['web & more'], '1'], 'a=b#c%d+e*f': [['a=b#c%d+e*f'], '1'], '=b': [['a=b#c%d+e*f'], '1'],
            '*': [['a=b#c%d+e*f'], '1'], 'x&_q=web': [[], '0'], '{x}': [['brace \\{x\\}'], '1'], 'hidden': [[], '0'], '入門': [['ウェブ入門'], '1'], [' ']: [['Web design', 'web & more'], '5'], ['x'.repeat(201)]: [[], '0']
        };
        for (const [q, [rows, total]] of Object.entries(cases)) assert.deepStrictEqual(await search('/search.html?q=' + enc(q)), { rows, total }, q);
        assert.strictEqual((await search('/search.html')).total, '5', 'nothing typed: every record');
        assert.strictEqual((await search('/search.html?q=')).total, '5');
        assert.deepStrictEqual((await search('/search.html?q=web&q=' + enc('入門'))).rows, ['ウェブ入門'], 'the last one');
        assert.deepStrictEqual((await search('/auto.html?_q=red')).rows, ['Web design'], '_q={?}');
    });
});

// ---------------------------------------------------------------------------------------------
// Password and file fields
// ---------------------------------------------------------------------------------------------
const FILE = { url: '/_sys/files/' + 'B'.repeat(22), name: 'FILEWORD.png', size: 1, type: 'image/png' };
const MEMBER = { id: 'm1', name: 'Ann', pw: 'PWWORD', meta: { pw: 'DEEPWORD', note: 'open' }, user: { pw: 'BRACKETWORD' }, photo: FILE, doc: 'https://ex.org/DOCWORD', email: 'mail@example.test' };
const memberForm = (entity, attrs = '') => `<form method="POST" action="/_sys/data/${entity}.json" ${attrs}><input name="name"><input type="password" name="pw"><input type="password" name="meta.pw"><input type="password" name="user[pw]"><input type="file" name="photo"><input type="file" name="doc"></form>`;

test('#125 a visitor cannot find password or file values, whoever looks and whether the form notifies or not', async () => {
    const list = (entity) => page(`<link data-t-source="r" href="_sys/data/${entity}.json?_q={?q}&_q_in={?in}&_limit=5&_fields={?f}"><p id="n">{r._total}</p><ul><li data-t-list="r">{r.name}</li></ul>`);
    const files = {
        '_sys/settings.json': { version: 1, adminPasswordHash: auth.hashPassword('correct horse battery') },
        'forms.html': page(memberForm('plain') + memberForm('inbox', 'data-t-notify') + '<form method="POST" action="/_sys/data/plain.json"><input name="name"><input name="pw"></form>'),
        'plain.html': list('plain'), 'inbox.html': list('inbox'),
        '_sys/data/plain.json': [MEMBER], '_sys/data/inbox.json': [MEMBER]
    };
    for (const dev of [false, true]) {
        await serve(files, { dev }, async ({ search, call }) => {
            const login = await call('/_sys/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=' + enc('correct horse battery') });
            const cookie = login.headers.getSetCookie().find(c => c.startsWith('bracify_session=')).split(';')[0];
            for (const headers of [{}, { Cookie: cookie }]) for (const p of ['plain', 'inbox']) {
                for (const [word, names] of Object.entries({ pwword: ['pw'], deepword: ['meta.pw', 'meta'], bracketword: ['user', 'user.pw', 'user[pw]'], fileword: ['photo', 'photo.name'], docword: ['doc'] })) {
                    for (const name of ['', ...names, ['name', ...names].join(',')]) {
                        assert.deepStrictEqual(await search(`/${p}.html?q=${word}&in=${enc(name)}`, headers), { rows: [], total: '0' }, `${dev} ${p} ${word} ${name}`);
                    }
                }
                assert.deepStrictEqual(await search(`/${p}.html?q=ann+open`, headers), { rows: ['Ann'], total: '1' });
                assert.deepStrictEqual(await search(`/${p}.html?q=open&in=meta`, headers), { rows: ['Ann'], total: '1' });
                assert.strictEqual((await search(`/${p}.html?q=mail&f=name`, headers)).total, '0', 'a field _fields leaves out');
                assert.strictEqual((await search(`/${p}.html?q=ann&f=name`, headers)).total, '1');
            }
            // The Data API itself is never readable
            assert.strictEqual((await call('/_sys/data/plain.json?_q=ann')).status, 403);
        });
    }
});

test('#125 names of password fields that are not a plain path', async () => {
    const rows = [{ id: 'r1', name: 'Ann', pw_1: 'WORD', pw_2: 'WORD', pw: 'WORD', user: { pw_1: 'WORD' }, items: [{ pw: 'WORD', t: 'WORD' }], open: 'visible', 'm.pw': 'WORD', m: { pw: 'x', t: 'inner' }, x: { items: [{ pw: 'WORD' }], t: 'near' } }];
    const find = (names, q, records = rows) => withDb({ '_sys/data/t.json': records }, async (dbm) => {
        const forms = scanWriteForms(`<form method="POST" action="/_sys/data/t.json">${names.map(n => `<input type="password" name="${n}">`).join('')}</form>`, () => null);
        const schema = Object.assign(new Map(), { allForms: new Map([['t', forms]]) });
        const r = await fetchSource('_sys/data/t.json?' + q, { db: dbm, hiddenFields: async () => hiddenFieldsOf(schema, 't') });
        assert.strictEqual(r._total, r.length);
        return r.length;
    });
    const all = ['pw_{i}', 'pw', 'user.pw_{i}', 'items.pw', 'm.pw', 'x.items.pw'];
    assert.strictEqual(await find(all, '_q=word'), 0);
    assert.strictEqual(await find(all, '_q=word&_q_in=pw_1,pw_2,pw,user,items,m,m.pw,x,x.items'), 0);
    for (const q of ['ann', 'visible', 'inner', 'near']) assert.strictEqual(await find(all, '_q=' + q), 1, q);
    for (const missing of all) assert.strictEqual(await find(all.filter(n => n !== missing), '_q=word'), 1, `without ${missing} its value is found`);
    assert.strictEqual(await find(['user[pw_1]'], '_q=word&_q_in=user'), 0);
    assert.strictEqual(await find(['pw[]'], '_q=word&_q_in=pw'), 0);
    // Saved under the name as it is (JSON, or a name with an open bracket)
    const plain = [{ id: 'r1', name: 'Ann', 'user[pw]': 'WORD', 'a[b': 'WORD', 'x.pw_1': 'WORD', username: 'near' }];
    for (const [names, count] of [[['user[pw]', 'a[b', 'x.pw_{i}'], 0], [['a[b', 'x.pw_{i}'], 1], [['user[pw]', 'x.pw_{i}'], 1], [['user[pw]', 'a[b'], 1]]) assert.strictEqual(await find(names, '_q=word', plain), count, names.join());
    assert.strictEqual(await find(['user[pw]'], '_q=near', plain), 1);
    assert.strictEqual(await find(['user.pw_{f.name}'], '_q=word&_q_in=user'), 0);
    for (const name of ['{f.name}', '{f.name}_pw', '[pw]', '.pw']) {
        for (const q of ['_q=ann', '_q=r1&_q_in=id', '_q=word']) assert.strictEqual(await find([name], q), 0, `${name} ${q}: every field may be a password`);
        assert.strictEqual(await find([name], '_q='), 1, 'no search: as before');
    }
});

test('#125 password and file controls outside their form (form="id") are not searched either', async () => {
    const form = (entity, attrs = '') => `<form id="f2" method="POST" action="/_sys/data/${entity}.json" ${attrs}><input name="name"></form>`;
    const outside = '<input form="f2" type="password" name="pw"><input type="FILE" form="f2" name="doc"><input form="other" type="password" name="name">';
    const row = [{ id: '1', name: 'Ann', pw: 'SECRETPW', doc: 'SECRETDOC' }];
    const entities = ['same', 'inform', 'inpart', 'inlayout', 'inpage', 'both', 'notified', 'unquoted', 'spaced', 'nested', 'paths'];
    const files = {
        'same.html': page(form('same') + outside),
        // the form in a part, the controls in the page; the other way round; the controls or the form in a layout; two parts
        'inform.html': page('<div data-t-include="_parts/form.html"></div>' + outside), '_parts/form.html': form('inform'),
        'inpart.html': page(form('inpart') + '<div data-t-include="_parts/controls.html"></div>'), '_parts/controls.html': `<p>${outside}</p>`,
        'inlayout.html': `<html><body data-t-include="_parts/layout.html"><div data-t-content="main">${form('inlayout')}</div></body></html>`,
        '_parts/layout.html': `<main data-t-content="main"></main><div data-t-include="_parts/controls.html"></div>`,
        'inpage.html': `<html><body data-t-include="_parts/formlayout.html"><div data-t-content="main">${outside}</div></body></html>`,
        '_parts/formlayout.html': form('inpage') + '<main data-t-content="main"></main>',
        'both.html': page('<div data-t-include="_parts/form2.html"></div><div data-t-include="_parts/controls.html"></div>'), '_parts/form2.html': form('both'),
        'notified.html': page(form('notified', 'data-t-notify') + outside),
        // other ways to write the attribute, and controls in a part of a part
        'unquoted.html': page(form('unquoted') + '<div data-t-include="_parts/upper.html"></div><div data-t-include="_parts/tight.html"></div>'),
        '_parts/upper.html': '<input FORM=f2 type=password name=pw>', '_parts/tight.html': '<input title="a > b"form=f2 type=file name=doc>',
        'spaced.html': page(form('spaced') + '<div data-t-include="_parts/spaced.html"></div>'), '_parts/spaced.html': `<input type="password" name="pw" form = "f2"><input type="file" name="doc" Form\n=\n'f2'>`,
        'nested.html': page(form('nested') + '<div data-t-include="_parts/outer.html"></div>'), '_parts/outer.html': '<p>x</p><div data-t-include="_parts/middle.html"></div>',
        '_parts/middle.html': '<div data-t-include=_parts/controls.html></div>',
        'paths.html': page(form('paths') + '<div data-t-include="_parts/amp.html"></div><div data-t-include="_parts/quote.html"></div>'),
        '_parts/amp.html': '<div data-t-include="_parts/x&amp;y.html"></div>', '_parts/x&y.html': '<input form="f2" type="password" name="pw">',
        '_parts/quote.html': `<div data-t-include="_parts/x'y.html"></div>`, "_parts/x'y.html": '<input form="f2" type="file" name="doc">'
    };
    for (const e of entities) { files[`_sys/data/${e}.json`] = row; files[`list-${e}.html`] = page(`<link data-t-source="r" href="_sys/data/${e}.json?_q={?q}&_q_in={?in}"><p id="n">{r._total}</p>`); }
    await serve(files, { dev: true }, async ({ search, server }) => {
        const schema = await server.getWriteSchema();
        for (const e of entities) {
            for (const q of ['secret', 'secret&in=pw', 'secret&in=doc,name']) assert.strictEqual((await search(`/list-${e}.html?q=${q}`)).total, '0', `${e} ${q}`);
            assert.strictEqual((await search(`/list-${e}.html?q=ann`)).total, '1', `${e}: a control of another form does not count`);
            // Nothing else about the form changes; but pages do not get the password, nor the file of an entity that notifies
            const [f] = schema.get(e);
            assert.deepStrictEqual([f.secret, Array.from(f.fields.keys()), f.order, { ...f.types }], [[], ['name'], ['name'], { name: 'text' }], e);
            const { hide, files: shown } = hiddenFieldsOf(schema, e);
            assert.deepStrictEqual([hide, shown], [e === 'notified' ? ['pw', 'doc'] : ['pw'], []], e);
        }
    });
});

test('#125 for those controls only the parts that lead to one are filled', () => {
    const asked = [];
    const html = page('<form id="f2" method="POST" action="/_sys/data/t.json"><input name="name"></form><div data-t-include="plain.html"></div><div data-t-include="controls.html"></div>');
    const parts = { 'plain.html': '<p>x</p>', 'controls.html': '<input form="f2" type="password" name="pw">' };
    const [form] = scanWriteForms(html, (p) => { asked.push(p); return parts[p]; }, () => false, null, { leadsToOutside: (p) => p === 'controls.html' });
    assert.deepStrictEqual(form.secretOutside, ['pw']);
    assert.deepStrictEqual(asked, ['controls.html']);
});

test('#125 without the list of the forms nothing is read', async () => {
    assert.strictEqual(hiddenFieldsOf(new Map(), 't').secret, null);
    assert.strictEqual(hiddenFieldsOf(null, 't').secret, null);
    assert.deepStrictEqual(hiddenFieldsOf(Object.assign(new Map(), { allForms: new Map() }), 't'), { hide: [], files: [], secret: [], passwords: [] });
    await withDb({ '_sys/data/t.json': [{ id: '1', t: 'word' }, { id: '2', t: 'word' }] }, async (dbm) => {
        for (const q of ['_q=word', '_q=word&_limit=1', '_q=word&_q_in=t&_offset=0', 't=word', '_q={?q}', '']) {
            const failedEntities = new Set();
            const r = await fetchSource('_sys/data/t.json?' + q, { db: dbm, failedEntities, hiddenFields: async () => hiddenFieldsOf(new Map(), 't') });
            assert.deepStrictEqual([r.length, r._total], [0, 0], q);
            assert.deepStrictEqual(Array.from(failedEntities), ['t'], q);
        }
    });
    await serve(SITE, { dev: true }, async ({ server, search }) => {
        const scan = server.getWriteSchema;
        server.getWriteSchema = async () => { throw new Error('broken'); };
        for (const url of ['/search.html?q=web', '/search.html']) assert.deepStrictEqual((await search(url)).rows, [], url);
        server.getWriteSchema = scan;
        assert.strictEqual((await search('/search.html')).total, '5');
    });
});

test('#125 over a limit no data is read', async () => {
    const read = [];
    const spy = { find: async (...a) => { read.push(a); return []; }, count: async () => { read.push('count'); return 9; } };
    const r = await fetchSource('_sys/data/t.json?_q=x', { db: spy, hiddenFields: async () => ({ hide: [], files: [], secret: ['{a}'] }) });
    assert.strictEqual(r._total, 0);
    assert.deepStrictEqual(read, []);
    await withDb({ '_sys/data/t.json': [{ id: '1', t: 'x'.repeat(300) }] }, async (dbm) => {
        const sql = [], all = dbm.projectDB._all;
        await dbm.count('t', {}); // the file is imported
        dbm.projectDB._all = function (s, p) { sql.push(s); return all.call(this, s, p); };
        const long = await fetchSource('_sys/data/t.json?_q=' + 'x'.repeat(201), { db: dbm });
        assert.strictEqual(long._total, 0);
        const many = await fetchSource('_sys/data/t.json?_q=x&_q_in=t,' + Array.from({ length: 50 }, (_, i) => 'f' + i).join(','), { db: dbm });
        assert.strictEqual(many._total, 0);
        assert.deepStrictEqual(sql, []);
    });
});

// ---------------------------------------------------------------------------------------------
// DELETE, drivers, feeds, Studio, load
// ---------------------------------------------------------------------------------------------
test('#125 DELETE with _q or _q_in in any form is refused and deletes nothing', async () => {
    assert.strictEqual(messages.refusal('ja', 'deleteSearch'), '検索の条件（_q）では削除できません。');
    const rows = [{ id: '1', status: 'draft', t: 'x' }, { id: '2', status: 'draft' }, { id: '3', status: 'live' }];
    await serve({ 'index.html': page('hi'), '_sys/data/t.json': rows }, { dev: true }, async ({ call }) => {
        for (const q of ['_q=x', '_q_in=t', '_q=', '_q_in=', 'status=draft&_q=x', 'id=1&_q=', 'id=1&_q_in=t', '_q[]=x&id=1', '_q%5B%5D=x&id=1', '_q:ne=x', 'id=1&_q[a]=x', '_q=x&_q=y&id=1']) {
            for (const [method, extra] of [['DELETE', ''], ['POST', '&_method=DELETE']]) {
                const r = await call(`/_sys/data/t.json?${q}${extra}`, { method, headers: { Accept: 'application/json' } });
                assert.strictEqual(r.status, 400, `${method} ${q}`);
                assert.strictEqual((await r.json()).error, 'Records cannot be deleted by a search (_q).');
                assert.strictEqual((await db.find('t', {})).length, 3, q);
            }
        }
        await call('/_sys/data/t.json?id=1', { method: 'DELETE' });
        assert.deepStrictEqual(ids(await db.find('t', {})), ['2', '3']);
    });
    await withDb({ '_sys/data/t.json': rows }, async (dbm) => {
        for (const f of [{ _q: 'x' }, { id: '1', _q: '' }, { id: '1', '_q_in[]': 't' }]) {
            await assert.rejects(dbm.remove('t', f), /_q/);
            await assert.rejects(dbm.studioRemove('t', f), /_q/);
        }
        assert.strictEqual((await dbm.find('t', {})).length, 3);
    });
});

test('#125 a database driver without the search: an error in the log, never every record', async () => {
    await withDb({ 'index.html': page('') }, async (dbm) => {
        const seen = [], removed = [];
        class Fake extends BaseAdapter {
            async find(entity, filters) { seen.push(filters); return [{ id: '1', t: 'word' }, { id: '2', t: 'x' }]; }
            async remove(...args) { removed.push(args); }
        }
        dbm.getAdapterForEntity = async () => new Fake();
        const logs = [];
        const get = (q) => fetchSource('_sys/data/t.json?' + q, { db: dbm, logger: (m) => logs.push(m) });
        assert.strictEqual(await get('_q=word'), null);
        assert.ok(logs.some(l => /not supported by the database of "t"/.test(l)), logs.join('\n'));
        await assert.rejects(dbm.count('t', { _q: 'word' }), /not supported/);
        assert.deepStrictEqual(seen, []);
        const r = await get('_q={?q}&_q_in=t&_limit=5');
        assert.strictEqual(r._total, 2);
        assert.strictEqual((await get('_q=&t=x')).length, 2);
        assert.deepStrictEqual(seen, [{ _limit: '5' }, {}, { t: 'x' }]);
        // A delete by a search never reaches the driver
        await assert.rejects(dbm.remove('t', { _q: 'x', id: '1' }), /deleted by a search/);
        await assert.rejects(dbm.studioRemove('t', { _q_in: 't' }), /deleted by a search/);
        assert.deepStrictEqual(removed, []);
        await dbm.remove('t', { id: '1' });
        assert.strictEqual(removed.length, 1);
        // The page is still shown, without the records
        const proto = Object.getPrototypeOf(dbm), original = proto.getAdapterForEntity;
        proto.getAdapterForEntity = async function (entity) { return entity === 't' ? new Fake() : original.call(this, entity); };
        try {
            await serve({ 'a.html': page('<link data-t-source="r" href="_sys/data/t.json?_q={?q}"><h1>Title</h1><ul><li data-t-list="r">{r.t}</li></ul>') }, { dev: true }, async ({ call, search }) => {
                assert.strictEqual((await search('/a.html')).rows.length, 2, 'without a search');
                const res = await call('/a.html?q=A');
                const html = await res.text();
                assert.strictEqual(res.status, 200);
                assert.match(html, /<h1>Title<\/h1>/);
                assert.ok(!/<li[\s>]|word/.test(html), html);
            });
        } finally { proto.getAdapterForEntity = original; }
    });
});

test('#125 an entity routed to another SQLite file is searched like the built-in one', async () => {
    const list = (entity) => page(`<link data-t-source="r" href="_sys/data/${entity}.json?_q={?q}&_q_in={?in}&_limit=2"><p id="n">{r._total}</p><ul><li data-t-list="r">{r.name}</li></ul>`);
    const dir = project({ 'inner.html': list('inner'), 'ext.html': list('ext'), 'forms.html': page(memberForm('inner') + memberForm('ext')) });
    const storage = path.join(dir, 'other.db');
    const setup = await db.openProject(dir);
    await setup.projectDB.saveConfig('db', [{ target_entity: 'ext', engine: 'sqlite', option: { storage } }]);
    await setup.close();
    const dbm = await db.openProject(dir);
    try {
        const rows = [MEMBER, { id: 'm3', name: 'annie' }, { id: 'm2', name: 'ＡＮＮＡ' }, { id: 'm4', name: 'Bob' }];
        for (const entity of ['inner', 'ext']) for (const r of rows) await dbm.save(entity, r.id, r);
        assert.notStrictEqual(await dbm.getAdapterForEntity('ext'), dbm.projectDB, 'precondition: another database');
        assert.deepStrictEqual(await dbm.projectDB.find('ext', {}), []);
    } finally { await dbm.close(); }
    const server = new EngineServer(0, () => { }, { sqlite3, dev: true });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    try {
        for (const entity of ['inner', 'ext']) {
            const search = async (q) => {
                const doc = new JSDOM(await (await fetch(`${base}/${entity}.html?${q}`, { headers: { Connection: 'close' } })).text()).window.document;
                return [doc.querySelector('#n').textContent, ...Array.from(doc.querySelectorAll('li'), e => e.textContent)];
            };
            assert.deepStrictEqual(await search('q=ann'), ['3', 'Ann', 'ＡＮＮＡ'], entity);
            assert.deepStrictEqual(await search('q=open&in=meta'), ['1', 'Ann'], entity);
            for (const q of ['pwword', 'pwword&in=pw', 'deepword&in=meta', 'fileword&in=photo', 'none']) assert.deepStrictEqual(await search('q=' + q), ['0'], `${entity} ${q}`);
            assert.strictEqual((await search(''))[0], '4', entity);
        }
    } finally { await server.stop(); }
});

test('#125 feeds: fixed words are searched; sorting and _limit are as before', async () => {
    const url = 'https://feeds.example.org/f.xml';
    const items = [{ id: 'b', title: 'banana News' }, { id: 'A', title: 'Apple' }, { id: 'c', title: 'Cherry news', summary: 'apple' }];
    const hrefs = { q: '_q=ｎｅｗｓ', qin: '_q=apple&_q_in=title', sort: '_sort=title', foo: '_sort=title&_order=foo', one: '_limit=01', page: '_offset=1&_fields=title', other: 'x=1&_note=x&_q:ne=x' };
    const full = (q) => `${url}?${q}`;
    const dir = project({ 'index.html': page(Object.entries(hrefs).map(([n, q]) => `<link data-t-source="${n}" href="${full(q).replace(/&/g, '&amp;')}">`).join('')) });
    const feeds = new Feeds({ projectDir: dir, cacheDir: path.join(dir, '_sys/feeds'), logger: () => { } });
    feeds.items = async () => items;
    const get = (name) => feeds.source(full(hrefs[name]));
    assert.deepStrictEqual(ids(await get('q')), ['b', 'c']);
    assert.strictEqual((await get('q'))._total, 2);
    assert.deepStrictEqual(ids(await get('qin')), ['A']);
    assert.deepStrictEqual(ids(await get('sort')), ['A', 'b', 'c']);
    assert.deepStrictEqual(ids(await get('foo')), ['c', 'b', 'A']);
    assert.strictEqual((await get('one')).id, 'b');
    assert.deepStrictEqual((await get('page')).map(r => ({ ...r })), [{ id: 'A', title: 'Apple' }, { id: 'c', title: 'Cherry news' }]);
    assert.strictEqual((await get('other')).length, 3, 'other conditions are still ignored');
});

test('#125 Studio records.json: every field but files, _total after the search', async () => {
    const user = project({ 'index.html': page(memberForm('members')), '_sys/data/members.json': [MEMBER, { id: 'm2', name: 'Bob', pw: 'other' }, { id: 'm3', name: 'annie' }] });
    const studio = project({ 'index.html': page('studio') });
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    try {
        await server.start();
        await server.setCurrentProjectPath(studio);
        await db.save('projects', 'u', { name: 'User', path: user, port: '0', status: 'stopped' });
        const get = (q) => server.studioData.fetch('_sys/studio/records.json?project=u&entity=members&' + q);
        const found = await get('_q=ann&_limit=1&_offset=1');
        assert.strictEqual(found.name, 'annie');
        assert.strictEqual(found._total, 2);
        assert.deepStrictEqual(ids(await get('_q=pwword&_q_in=pw')), ['m1'], 'the owner may search what Studio shows');
        assert.deepStrictEqual(ids(await get('_q=fileword')), []);
        assert.strictEqual((await get('_q={?q}'))._total, 3);
        assert.deepStrictEqual(ids(await get('_q=%7Bx%7D')), []);
        assert.strictEqual((await get('_q=an&name=Ann&_offset=0'))._total, 1);
    } finally { await server.stop(); }
});

test('#125 other requests are answered in the middle of one heavy batch', async () => {
    await withDb({ '_sys/data/t.json': Array.from({ length: 30 }, (_, i) => ({ id: 'r' + i, t: 'word' })) }, async (dbm) => {
        await dbm.count('t', {}); // the file is imported
        const sqlite = dbm.projectDB, { _all: all, _select: select } = sqlite;
        let turns = 0, done = false, read, end, batches = 0;
        const tick = () => { turns++; if (!done) setImmediate(tick); };
        setImmediate(tick);
        sqlite._all = async function (sql, params) {
            const rows = await all.call(this, sql, params);
            if (/^SELECT id, value/.test(sql)) { batches++; read = turns; }
            return rows;
        };
        sqlite._select = function (q) { end = turns; return select.call(this, q); };
        // Each record keeps the CPU busy for 5 ms, on any machine
        const view = (record) => { const until = performance.now() + 5; while (performance.now() < until); return record; };
        const found = await dbm.find('t', { _q: 'word' }, { view });
        done = true;
        assert.strictEqual(found.length, 30);
        assert.strictEqual(batches, 1);
        assert.ok(end - read >= 2, `${end - read} turns between reading the records and the end of the search`);
    });
});

test('#125 the search runs once: _total comes with the records, in a page and in Studio', async () => {
    const files = { 'index.html': page(''), '_sys/data/t.json': [{ id: '1', t: 'word' }, { id: '2', t: 'word' }, { id: '3', t: 'x' }] };
    const user = project(files);
    await withDb(files, async (dbm) => {
        const proto = Object.getPrototypeOf(dbm), { find, count } = proto, calls = [];
        proto.find = function (entity, filters, options) { if (entity === 't' && filters._limit) calls.push('find'); return find.call(this, entity, filters, options); };
        proto.count = function (entity, filters, options) { if (entity === 't' && filters._limit) calls.push('count'); return count.call(this, entity, filters, options); };
        const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
        try {
            await server.start();
            await server.setCurrentProjectPath(project({ 'index.html': page('studio') }));
            await db.save('projects', 'u', { name: 'User', path: user, port: '0', status: 'stopped' });
            const sources = { page: (q) => fetchSource('_sys/data/t.json?' + q, { db: dbm }), studio: (q) => server.studioData.fetch('_sys/studio/records.json?project=u&entity=t&' + q) };
            for (const [name, get] of Object.entries(sources)) {
                for (const [q, total, expected] of [['_q=word&_limit=1&_offset=1', 2, ['find']], ['_q=none&_limit=5', 0, ['find']], ['_limit=1', 3, ['find', 'count']]]) {
                    calls.length = 0;
                    assert.strictEqual((await get(q))._total, total, `${name} ${q}`);
                    assert.deepStrictEqual(calls, expected, `${name} ${q}`);
                }
            }
        } finally { Object.assign(proto, { find, count }); await server.stop(); }
    });
});

test('#125 10000 records are searched', async () => {
    const body = '日本語の本文です。Bracify を使うと HTML だけで作れます。ﾃｽﾄ１２３ '.repeat(25);
    const rows = Array.from({ length: 10000 }, (_, i) => ({ id: 'r' + i, title: '記事 ' + i, body }));
    await withDb({ '_sys/data/t.json': rows }, async (dbm) => {
        await dbm.count('t', {}); // the file is imported
        const start = Date.now();
        const r = await fetchSource('_sys/data/t.json?_limit=20&_sort=title&_q=' + enc('bracify テスト123 記事 999'), { db: dbm });
        const ms = Date.now() - start;
        assert.strictEqual(r._total, 19);
        assert.strictEqual(r.length, 19);
        assert.ok(ms < 20000, `${ms} ms`);
    });
});

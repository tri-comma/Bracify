import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Write hooks (#109) over HTTP. Spec: docs/ja/hooks.md ("書き込みフック", "データを読む", "失敗したとき")
const require = createRequire(import.meta.url);
const { withSite, project, page, rm, dom, write } = require('../helpers/private.cjs');
const members = require('../helpers/members.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { withUploadServer, PNG } = require('../helpers/uploads.cjs');
const { until } = require('../helpers/code.cjs');
const db = require('../../server/db/index.cjs');
test.after(removeTempDirs);

const X = '/_sys/data/x.json', INTERNAL = '保存できませんでした。時間をおいてもう一度送ってください。';
const FORM = page('<form method="POST" action="/_sys/data/x.json" data-t-redirect="/done.html"><input name="title" required><input name="n" type="number"><input name="pw" type="password"></form>{_sys.query.error}').replace('lang="en"', 'lang="ja"');
// The hook writes what it got into globalThis.seen
const hook = (before, after) => `module.exports = { ${before ? `async beforeWrite(record, ctx) { ${before} },` : ''} ${after ? `async afterWrite(record, ctx) { ${after} }` : ''} };`;
const SEEN = 'globalThis.seen.push(JSON.parse(JSON.stringify({ record, action: ctx.action, before: ctx.before, user: ctx.user })));';
const run = (before, fn, { after, files = {}, ...options } = {}) => {
    globalThis.seen = [];
    return withSite({ 'form.html': FORM, '_sys/hooks/x.cjs': hook(before, after), ...files }, { dev: true, allowCode: true, ...options }, (site) => fn({
        ...site, seen: globalThis.seen,
        save: async (method, body, query = '') => { const r = await site.json(method, X + query, body); return { status: r.status, ...(r.body.startsWith('{') ? JSON.parse(r.body) : {}) }; }
    }));
};

test('create, update and delete: what the hook gets, and what is saved', () => run(SEEN + 'if (ctx.action !== "delete") record.size = record.title.length;', async ({ save, record, seen }) => {
    await save('POST', { id: 'a', title: 'abc', _own: 1 });
    await save('PUT', { id: 'a', title: 'abcd', _own: 2 });
    const stored = await record('x', 'a');
    assert.deepStrictEqual([stored.title, stored.size, stored._own], ['abcd', 4, 2]);
    await save('DELETE', {}, '?id=a');
    assert.strictEqual(await record('x', 'a'), undefined);
    const [create, update, del] = seen;
    assert.deepStrictEqual(create, { record: { id: 'a', title: 'abc' }, action: 'create', before: null, user: null });
    const { _created_at, _updated_at } = update.before;
    assert.deepStrictEqual(update, { record: { id: 'a', title: 'abcd', size: 3, _own: 1, _created_at, _updated_at }, action: 'update', before: { id: 'a', title: 'abc', size: 3, _own: 1, _created_at, _updated_at }, user: null });
    assert.deepStrictEqual([del.action, del.record.title, del.record, del.before.size], ['delete', 'abcd', del.before, 4]);
}));

test('a hook that returns a record, and one that returns nothing; an id that was made is in afterWrite', async () => {
    await run('return { title: "new", list: [1, { a: null }] };', async ({ save, db, seen }) => {
        await save('POST', { title: 'old', extra: 1 });
        const [saved] = await db.find('x', {});
        const { id, _created_at, _updated_at, ...rest } = saved;
        assert.deepStrictEqual(rest, { title: 'new', list: [1, { a: null }] });
        assert.ok(await until(() => seen.length === 1));
        assert.deepStrictEqual(seen[0].record, { ...rest, id, _created_at, _updated_at });
    }, { after: SEEN });
});

test('fields that a hook cannot change stay as they are', () => run('globalThis.seen.push(record); return { id: "other", title: "t", _created_at: "x", _updated_at: "y", _created_by: { member: "m", _created_at: "x" }, _mine: true, _own: 5, ["__proto__"]: { a: 1 }, pw: "changed" };', async ({ save, record, seen, db }) => {
    await save('POST', { id: 'a', title: 'a', pw: 'secret' });
    const first = await record('x', 'a');
    assert.deepStrictEqual(Object.keys(first).sort(), ['_created_at', '_updated_at', 'id', 'pw', 'title']);
    assert.ok(first.pw === 'secret' && first.title === 't' && first._created_at > '2000');
    await save('PUT', { id: 'a', n: 5 });
    const second = await record('x', 'a');
    assert.deepStrictEqual([second.pw, second._created_at, second.n, '_own' in second, (await db.find('x', {})).length], ['secret', first._created_at, undefined, false, 1]);
    assert.ok(seen.every(r => !('pw' in r)));
}));

test('passwords are nowhere: record, before, get, find, conditions; also in lists, where each row keeps its own', () => run(`
    const all = [record, ctx.before, await ctx.data.get('x', 'a'), await ctx.data.find('x'), await ctx.data.find('x', { _fields: 'pw,rows,user' })];
    globalThis.seen.push(JSON.stringify(all));
    for (const query of [{ pw: 's1' }, { 'pw:ne': 'x' }, { _sort: 'pw' }, { 'user.pw': 's2' }, { user: 'x' }, { _q: 's1', _q_in: 'pw' }, { _created_by: 'x' }, { _sort: '_created_by' }]) {
        await ctx.data.find('x', query).then(() => globalThis.seen.push('FOUND'), () => 0);
    }
    globalThis.seen.push((await ctx.data.find('x', { _q: 's1' })).length);
    if (record.rows) { record.rows.reverse(); record.rows = record.rows.filter(r => r.name !== 'gone').map(r => ({ ...r, size: r.name.length })); } else record.rows = [{ name: 'new', pw: 'made' }];
    record.user = 'gone';
`, async ({ save, record, seen }) => {
    const sent = { id: 'a', title: 't', pw: 's1', user: { name: 'u', pw: 's2' }, rows: [{ name: 'a', pw: 's3' }, { name: 'gone', pw: 's4' }, { name: 'ccc', pw: 's5' }] };
    assert.strictEqual((await save('POST', sent)).status, 302);
    const stored = await record('x', 'a');
    assert.deepStrictEqual([stored.pw, stored.user, stored.rows], ['s1', { pw: 's2' }, [{ name: 'ccc', size: 3, pw: 's5' }, { name: 'a', size: 1, pw: 's3' }]]);
    await save('POST', { id: 'b', title: 't' });
    assert.deepStrictEqual((await record('x', 'b')).rows, [{ name: 'new' }]);
    assert.strictEqual((await save('PUT', { id: 'a', title: 'u' })).status, 302);
    assert.ok(!/s[1-5]"|FOUND/.test(seen.join()), seen.join());
    assert.ok(seen.includes(0));
}, { files: { 'more.html': page('<form method="POST" action="/_sys/data/x.json"><input type="password" name="user.pw"><input type="password" name="rows.0.pw"></form>') } }));

test('a list with passwords whose rows cannot be told apart any more is a failure', () => run('record.rows = JSON.parse(JSON.stringify(record.rows));', async ({ save, db }) => {
    assert.strictEqual((await save('POST', { title: 't', rows: [{ name: 'a', pw: 's' }] })).status, 500);
    assert.strictEqual((await db.find('x', {})).length, 0);
}, { files: { 'more.html': page('<form method="POST" action="/_sys/data/x.json"><input type="password" name="rows.0.pw"></form>') } }));

test('refused before the hook: access, spam protection, validation', async () => {
    await run(SEEN, async ({ save, post, seen }) => {
        assert.deepStrictEqual([...Object.keys((await save('POST', { n: 1 })).errors), ...Object.keys((await save('POST', { title: 'a', n: 'abc' })).errors)], ['title', 'n']);
        const pub = await post('/_sys/data/pub.json', { title: 'a' });
        assert.strictEqual(pub.status, 400);
        assert.deepStrictEqual(seen, []);
    }, { files: { 'pub.html': page('<form method="POST" action="/_sys/data/pub.json" data-t-access="public" data-t-redirect="/"><input name="title"></form>'), '_sys/hooks/pub.cjs': hook(SEEN) } });
    await run(SEEN, async ({ save, seen }) => {
        assert.strictEqual((await save('POST', { title: 'a' })).status, 401);
        assert.deepStrictEqual(seen, []);
    }, { dev: false, admin: true });
});

test('ctx.reject: the form comes back with the text, JSON gets 400, and a try / catch does not undo it', () => run(`
    if (record.n === 1) ctx.reject('<b>いいえ</b>', 'n');
    if (record.n === 2) ctx.reject('あ'.repeat(300));
    if (record.n === 3) { try { ctx.reject('caught'); } catch (e) { /* nothing */ } return record; }
    if (record.n === 4) { try { ctx.reject('first'); } catch (e) { ctx.reject('second', '__proto__'); } }
    if (record.n === 5) ctx.reject();
    if (record.n === 6) { try { ctx.reject(Object.create(null)); } catch (e) { /* nothing */ } }
`, async ({ save, submit, ask, db }) => {
    const r = await submit('/form.html', { title: 'T', n: '1' });
    assert.strictEqual(r.status, 303);
    const back = await ask(r.headers.get('location'), { headers: { Cookie: r.cookies } });
    assert.ok(back.body.includes('&lt;b&gt;いいえ') && !back.body.includes('<b>いいえ'));
    assert.strictEqual(dom(back.body).querySelector('[name=title]').getAttribute('value'), 'T');
    assert.deepStrictEqual(await save('POST', { title: 'a', n: 1 }), { status: 400, error: '<b>いいえ</b>', errors: { n: '<b>いいえ</b>' } });
    assert.strictEqual((await save('POST', { title: 'a', n: 2 })).error, 'あ'.repeat(200));
    assert.deepStrictEqual(await save('POST', { title: 'a', n: 3 }), { status: 400, error: 'caught' });
    assert.strictEqual((await save('POST', { title: 'a', n: 4 })).error, 'first');
    for (const n of [5, 6]) assert.deepStrictEqual(await save('POST', { title: 'a', n }), { status: 400, error: INTERNAL });
    assert.deepStrictEqual(await db.find('x', {}), []);
}));

test('every kind of failure saves nothing and keeps the server running; the reason is in the log and, in dev mode, in the text', async () => {
    const bad = {
        throws: 'throw new Error("SECRET reason");', string: 'return "a";', null: 'return null;', list: 'return [];', number: 'return 5;', nan: 'record.a = NaN;', infinity: 'record.a = { b: [Infinity] };', fn: 'record.a = () => 1;', date: 'record.a = new Date();',
        bigint: 'record.a = 1n;', cycle: 'record.a = record;', map: 'record.a = new Map();', large: 'record.a = "x".repeat(1100000);', hole: 'record.a = [undefined];', undefinedThrow: 'throw undefined;', nullProto: 'throw Object.create(null);'
    };
    for (const dev of [true, false]) for (const [name, code] of Object.entries(bad)) await run(code, async ({ json, login, logs, ask, db }) => {
        const r = await json('POST', X, { title: 'a' }, await login());
        const { error } = JSON.parse(r.body);
        assert.strictEqual(r.status, 500, name);
        assert.ok(dev ? error.startsWith(INTERNAL) && error.length > INTERNAL.length : error === INTERNAL, `${name}: ${error}`);
        assert.deepStrictEqual(await db.find('x', {}), []);
        assert.ok(logs.some(l => l.startsWith('[Code] _sys/hooks/x.cjs: beforeWrite failed')), name);
        if (name === 'throws') assert.ok(logs.some(l => l.includes('SECRET reason (_sys/hooks/x.cjs:1)')));
        assert.strictEqual((await ask('/form.html')).status, 200);
    }, { dev, admin: true });
});

test('a file that cannot be loaded refuses every write; the next try loads it again', async () => {
    for (const text of ['let a = ;', 'throw new Error("no");', 'module.exports = 5;', '', 'module.exports = { beforeWrite: 1 };', 'module.exports = { beforewrite() {}, afterWrite() {} };', "require('./none.cjs');", 'module.exports = null;']) {
        await run('', async ({ save, dir }) => {
            for (const args of [['POST', { title: 'a' }], ['POST', { title: 'a' }]]) assert.strictEqual((await save(...args)).status, 500, text);
            write(dir, { '_sys/hooks/x.cjs': hook('record.ok = true;') });
            assert.strictEqual((await save('POST', { title: 'a' })).status, 302);
        }, { files: { '_sys/hooks/x.cjs': text } });
    }
});

test('the time limit: nothing is saved, also when the hook goes on; ctx stops working', () => run(`
    globalThis.late = ctx;
    if (record.title === 'busy') { for (const end = Date.now() + 250; Date.now() < end;); return; }
    await new Promise((resolve, reject) => setTimeout(() => record.title === 'rejects' ? reject(new Error('late')) : resolve(), 250));
    ctx.data.add('p', '1', 'stock', -1);
    globalThis.seen.push('went on');
`, async ({ save, db, record, seen, ask }) => {
    for (const title of ['slow', 'rejects', 'busy']) {
        const r = await save('POST', { title });
        assert.deepStrictEqual([r.status, r.error.includes('0.15 秒')], [500, true]);
        assert.throws(() => globalThis.late.data.add('p', '1', 'stock', 1), /cannot be used after/);
        assert.throws(() => globalThis.late.reject('x'), /cannot be used after/);
        await assert.rejects(globalThis.late.data.find('p'), /cannot be used after/);
    }
    await new Promise(r => setTimeout(r, 300));
    assert.deepStrictEqual([await db.find('x', {}), (await record('p', '1')).stock, seen], [[], 5, []]);
    assert.strictEqual((await ask('/form.html')).status, 200);
}, { codeTimeoutMs: 150, files: { '_sys/data/p.json': [{ id: '1', stock: 5 }] } }));

test('ctx.data.add: together with the record or not at all', () => run(`
    if (record.title === 'two') { ctx.data.add('p', '1', 'stock', 2); ctx.data.add('p', 1, 'stock', -7, { min: 0, message: 'short' }); }
    if (record.title === 'short') { ctx.data.add('p', '2', 'stock', 1); ctx.data.add('p', '1', 'stock', -6, { min: 0, message: 'short' }); }
    if (record.title === 'none') { ctx.data.add('p', '2', 'stock', 1); ctx.data.add('p', 'nobody', 'stock', 1); }
    if (record.title === 'text') { ctx.data.add('p', '2', 'stock', 1); ctx.data.add('p', '1', 'name', 1); }
`, async ({ save, record, db }) => {
    assert.strictEqual((await save('POST', { title: 'short' })).error, 'short');
    assert.deepStrictEqual(await save('POST', { title: 'none' }), { status: 400, error: INTERNAL });
    const text = await save('POST', { title: 'text' });
    assert.deepStrictEqual([text.status, text.error.includes('数値ではない')], [500, true]);
    assert.deepStrictEqual([(await db.find('x', {})).length, (await record('p', '1')).stock, (await record('p', '2')).stock], [0, 5, 5]);
    assert.strictEqual((await save('POST', { title: 'two' })).status, 302);
    const p = await record('p', '1');
    assert.deepStrictEqual([p.stock, p.name, typeof p._updated_at], [0, '1', 'string']);
    assert.strictEqual((await db.seedState('p')).dataChanged, true);
}, { files: { '_sys/data/p.json': [{ id: '1', stock: 5, name: '1' }, { id: '2', stock: 5 }] } }));

test('ctx.data.add: what cannot be added is a failure, also when it is caught', () => run(`
    const tries = [['p', '1', 'id', 1], ['p', '1', '_x', 1], ['p', '1', 'pw', 1], ['p', '1', 'stock', '1'], ['p', '1', 'stock', NaN], ['p', '1', 'stock', 1, { min: '0' }], ['p', '1', 'stock', 1, 5], ['p', '', 'stock', 1], ['p', null, 'stock', 1],
        ['../p', '1', 'stock', 1], ['_p', '1', 'stock', 1], ['x', record.id, 'n', 1], ['p', '1', '', 1]];
    try { ctx.data.add(...tries[record.n]); } catch (e) { return record; }
    globalThis.seen.push(record.n);
`, async ({ save, db, seen, record }) => {
    for (let n = 0; n < 13; n++) assert.strictEqual((await save('POST', { id: 'i', title: 'a', n })).status, 500, String(n));
    assert.deepStrictEqual([seen, await db.find('x', {}), (await record('p', '1')).stock], [[], [], 5]);
}, { files: { '_sys/data/p.json': [{ id: '1', stock: 5 }], 'p.html': page('<form method="POST" action="/_sys/data/p.json"><input type="password" name="pw"></form>') } }));

test('a record that somebody changed, deleted or made meanwhile', () => run('await globalThis.meanwhile(); ctx.data.add("p", "1", "stock", 1);', async ({ save, db, record }) => {
    globalThis.meanwhile = async () => { };
    await save('POST', { id: 'a', title: 'a' });
    globalThis.meanwhile = () => db.save('x', 'a', { id: 'a', title: 'somebody' });
    const r = await save('PUT', { id: 'a', title: 'b' });
    assert.deepStrictEqual([r.status, r.error, (await record('x', 'a')).title], [409, 'ほかの人が先に変更しました。ページを開き直してから、もう一度送ってください。', 'somebody']);
    globalThis.meanwhile = () => db.save('x', 'a', { id: 'a', title: 'again' });
    assert.strictEqual((await save('DELETE', {}, '?id=a')).status, 409);
    globalThis.meanwhile = () => db.remove('x', { id: 'a' });
    assert.strictEqual((await save('PUT', { id: 'a', title: 'b' })).status, 409);
    globalThis.meanwhile = () => db.save('x', 'n', { id: 'n', title: 'first' });
    assert.strictEqual((await save('POST', { id: 'n', title: 'second' })).status, 409);
    assert.deepStrictEqual([await record('x', 'a'), (await record('x', 'n')).title, (await record('p', '1')).stock], [undefined, 'first', 1]);
}, { files: { '_sys/data/p.json': [{ id: '1', stock: 0 }] } }));

test('updates of no record, and deletes other than by id', () => run(SEEN, async ({ save, db, seen }) => {
    await db.save('x', 'a', { id: 'a', title: 'a' });
    assert.deepStrictEqual(await save('PUT', { id: 'zz', title: 'b' }), { status: 404, error: '対象が見つかりません。' });
    for (const query of ['?title=a', '?id=a&title=a', '?id:ne=b', '?id=a&id=b', '?id=', '']) assert.strictEqual((await save('DELETE', {}, query)).status, 400, query);
    assert.strictEqual((await save('DELETE', {}, '?id=zz')).status, 302);
    assert.deepStrictEqual([seen, (await db.find('x', {})).length], [[], 1]);
}));

test('an update that changes nothing', () => run(SEEN + 'if (record.title === "add") ctx.data.add("p", "1", "stock", 1);', async ({ save, record, seen }) => {
    await save('POST', { id: 'a', title: 'a' });
    const { _updated_at } = await record('x', 'a');
    await new Promise(r => setTimeout(r, 5));
    await save('PUT', { id: 'a', title: 'a' });
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual([(await record('x', 'a'))._updated_at, seen.length], [_updated_at, 3]); // create: 2, update: beforeWrite only
}, { after: SEEN, files: { '_sys/data/p.json': [{ id: '1', stock: 0 }] } }));

test('afterWrite: after the answer, cannot refuse, and its failure is only in the log', () => run('', async ({ save, db, logs, seen }) => {
    const started = Date.now();
    assert.strictEqual((await save('POST', { title: 'a', pw: 's' })).status, 302);
    assert.ok(Date.now() - started < 250);
    assert.ok(await until(() => logs.some(l => l.includes('afterWrite failed (the data was saved): Error: AFTER'))));
    assert.deepStrictEqual([seen.slice(0, 2), seen[2].record.pw, (await db.find('x', {})).length], [['reject', 'add'], undefined, 1]);
}, { after: `try { ctx.reject('no'); } catch (e) { globalThis.seen.push('reject'); } try { ctx.data.add('p', '1', 'a', 1); } catch (e) { globalThis.seen.push('add'); } ${SEEN} await new Promise(r => setTimeout(r, 300)); throw new Error('AFTER');` }));

test('find: the conditions', () => run(`
    const ids = async (query) => (await ctx.data.find('p', query)).map(r => r.id).join('');
    globalThis.seen.push(await ids({}), await ids({ kind: 'a' }), await ids({ 'n:gte': 2 }), await ids({ ok: true }), await ids({ _sort: 'n', _order: 'desc', _limit: 2 }), await ids({ _sort: 'n', _offset: 1 }), await ids({ kind: '*' }), await ids({ star: '*' }), await ids({ _q: 'foo' }), await ids({ _limit: 1 }), await ids({ _mine: 'true' }),
        JSON.stringify(await ctx.data.find('p', { kind: 'b', _fields: 'n' })), await ctx.data.get('p', 1), await ctx.data.get('p', '{a}'), await ctx.data.get('none', 'x'));
    let n = 0;
    for (const query of [{ kind: undefined }, { kind: null }, { kind: '' }, { kind: ' ' }, { kind: '{?}' }, { kind: 'a{b}' }, { kind: NaN }, { kind: [] }, { kind: {} }, { id: '' }, { _limit: '' }, { _limit: -1 }, { _limit: 'a' }, { _q: '' }, null, 'a', [], undefined]) await ctx.data.find('p', query).catch(() => n++);
    for (const args of [['p', undefined], ['p', null], ['p', {}], ['p', NaN], ['../p', '1'], ['_p', '1'], [undefined, '1']]) await ctx.data.get(...args).catch(() => n++);
    globalThis.seen.push(n);
`, async ({ save, seen }) => {
    assert.deepStrictEqual(await save('POST', { title: 'a' }), { status: 302 });
    const [all, kind, gte, ok, sorted, offset, star, literal, search, limit, mine, fields, one, braces, none, failed] = seen;
    assert.deepStrictEqual([all, kind, gte, ok, sorted, offset, star, literal, search, limit, mine], ['123', '12', '23', '1', '32', '23', '', '3', '2', '1', '']);
    assert.deepStrictEqual([fields, one.kind, braces, none, failed], ['[{"id":"3","n":3}]', 'a', null, null, 18 + 7]);
}, { files: { '_sys/data/p.json': [{ id: '1', kind: 'a', n: 1, ok: true }, { id: '2', kind: 'a', n: 2, name: 'Foo bar' }, { id: '3', kind: 'b', n: 3, star: '*' }] } }));

test('forms that cannot be read: a write with a hook, ctx.data and sources fail; without the code, a write goes on as before', () => run(SEEN, async ({ save, server, seen, json, ask }) => {
    const real = server.getWriteSchema;
    server.getWriteSchema = async () => { throw new Error('unreadable'); };
    try {
        const r = await save('POST', { title: 'a' });
        assert.deepStrictEqual([r.status, r.error.includes('forms of the project'), seen], [500, true, []]);
        assert.ok((await ask('/s.html')).body.includes('data-bracify-code-note'));
        assert.strictEqual((await json('POST', '/_sys/data/other.json', { a: 1 })).status, 302);
    } finally { server.getWriteSchema = real; }
}, { files: { '_sys/sources/s.cjs': 'module.exports = () => [{ v: 1 }];', 's.html': page('', '<link data-t-source="s" href="_sys/data/s.json">') } }));

test('data in an external database: a hook and add are refused, reading works', () => run('globalThis.seen.push((await ctx.data.find("ext")).length); ctx.data.add("ext", "1", "n", 1);', async ({ save, json, db, seen, dir, server }) => {
    const { openProject } = db;
    const setup = await openProject(dir);
    await setup.projectDB.saveConfig('db', [{ target_entity: 'ext', engine: 'sqlite', option: { storage: path.join(dir, '_sys', 'ext.db') } }]);
    await setup.close();
    await server.setCurrentProjectPath(dir);
    await db.save('ext', '1', { id: '1', n: 1 });
    assert.strictEqual((await save('POST', { title: 'a' })).status, 500);
    assert.deepStrictEqual(seen, [1]);
    assert.strictEqual((await json('POST', '/_sys/data/ext.json', { n: 1 })).status, 500);
    assert.strictEqual((await db.find('ext', {})).length, 1);
}, { files: { '_sys/hooks/ext.cjs': hook('globalThis.seen.push("ext");') } }));

test('a confirmation page: the hook runs at the save, and a double click saves once', () => {
    const files = {
        'in.html': page('<form method="POST" action="/_sys/data/x.json"><input name="title"><input type="hidden" name="data-t-confirm" value="/confirm.html"><input type="hidden" name="data-t-redirect" value="/done.html"></form>').replace('"en"', '"ja"'),
        'confirm.html': page('<p>{_sys.query.error}</p>{_sys.form.title}<form method="POST" action="/_sys/data/x.json?_confirm=1"></form>'), 'done.html': page('done')
    };
    return run(SEEN + 'await new Promise(r => setTimeout(r, 60)); if (record.title === "no") ctx.reject("NO"); record.size = 1;', async ({ submit, post, seen, db, base, dir, ask }) => {
        const input = async (title) => { const r = await submit('/in.html', { title }); assert.strictEqual(r.headers.get('location'), '/confirm.html'); return { Cookie: r.cookies, Referer: base + '/confirm.html' }; };
        const ok = await input('yes');
        assert.deepStrictEqual(seen, []);
        const twice = await Promise.all([1, 2].map(() => post(X + '?_confirm=1', {}, ok)));
        assert.deepStrictEqual(twice.map(r => r.headers.get('location')), ['/done.html', '/done.html']);
        assert.deepStrictEqual([seen.length, (await db.find('x', {})).map(r => r.size)], [1, [1]]);

        const no = await input('no');
        const refused = await Promise.all([1, 2].map(() => post(X + '?_confirm=1', {}, no)));
        assert.deepStrictEqual(refused.map(r => r.headers.get('location')), ['/confirm.html?error=NO', '/confirm.html?error=NO']);
        assert.deepStrictEqual([seen.length, (await db.find('x', {})).length], [2, 1]);
        assert.ok((await ask('/confirm.html?error=NO', { headers: no })).body.includes('no<form'), 'the input is still there');
        // Without the permission (here: with a name that does not fit) the input step is refused already
        fs.renameSync(path.join(dir, '_sys/hooks/x.cjs'), path.join(dir, '_sys/hooks/x.js'));
        assert.ok((await submit('/in.html', { title: 'a' })).headers.get('location').startsWith('/in.html?error='));
        assert.strictEqual((await post(X + '?_confirm=1', {}, no)).headers.get('location').startsWith('/confirm.html?error='), true);
    }, { files });
});

test('a confirmation page of a public form: sending a refused input again counts as a send', () => {
    const files = {
        'in.html': page('<form method="POST" action="/_sys/data/x.json" data-t-access="public"><input name="title"><input type="hidden" name="data-t-confirm" value="/confirm.html"></form>').replace('"en"', '"ja"'),
        'confirm.html': page('<form method="POST" action="/_sys/data/x.json?_confirm=1"></form>'),
        '_sys/settings.json': { publicPerMinute: 3 }
    };
    return run(SEEN + 'ctx.reject("NO");', async ({ submit, post, seen, base }) => {
        const r = await submit('/in.html', { title: 'a' });
        assert.strictEqual(r.headers.get('location'), '/confirm.html');
        const send = async () => decodeURIComponent((await post(X + '?_confirm=1', {}, { Cookie: r.cookies, Referer: base + '/confirm.html' })).headers.get('location'));
        for (let i = 0; i < 3; i++) assert.strictEqual(await send(), '/confirm.html?error=NO');
        assert.ok((await send()).includes('送信が多すぎます'));
        assert.strictEqual(seen.length, 3);
    }, { files });
});

test('files: the hook sees the name of a new one and cannot change it; a refusal leaves no file', async () => {
    const before = 'globalThis.seen.push(record.photo); if (record.title === "no") ctx.reject("no"); record.photo = { url: "x" }; record.title += "!";';
    globalThis.seen = [];
    await withUploadServer({ files: { '_sys/hooks/gallery.cjs': hook(before) }, serverOptions: { allowCode: true } }, async ({ send, records, ls, eventually }) => {
        const file = { name: 'photo', file: PNG, filename: 'a.png', type: 'image/png' };
        assert.strictEqual((await send('gallery', [{ name: 'title', value: 'no' }, file])).status, 400);
        await eventually(() => assert.deepStrictEqual(ls(), []));
        await send('gallery', [{ name: 'title', value: 'ok' }, file]);
        const [saved] = await records('gallery');
        assert.ok(saved.title === 'ok!' && saved.photo.name === 'a.png' && /^\/_sys\/files\//.test(saved.photo.url));
        await send('gallery', [{ name: 'id', value: saved.id }, { name: 'title', value: 'new' }, { ...file, filename: 'b.png' }], { qs: '?_method=PUT' });
        assert.strictEqual((await records('gallery'))[0].photo.name, 'b.png');
        await eventually(() => assert.strictEqual(ls().length, 2));
        assert.deepStrictEqual([globalThis.seen[1], globalThis.seen[2]], ['a.png', 'b.png']);
    });
});

test('data with a creator: who it is stays out, _mine is there, and only the own records can be changed', async () => {
    const PUT = X + '?_method=PUT', DELETE = X + '?_method=DELETE';
    const form = (action, access) => `<form method="POST" action="${action}" data-t-access="${access}" data-t-redirect="/index.html"><input name="id" type="hidden"><input name="title"></form>`;
    globalThis.seen = [];
    await members.withSite({
        allowCode: true, files: {
            'forms.html': members.page(form(X, 'user') + form(PUT, 'owner') + form(DELETE, 'owner')),
            '_sys/hooks/x.cjs': hook(SEEN + 'globalThis.seen.push(await ctx.data.find("x", { _mine: true }).then(l => l.length)); record.by = ctx.user && ctx.user.name; record._created_by = { member: "other" };')
        }
    }, async ({ browser, records }) => {
        const [a, b] = [browser(), browser()], from = { from: '/forms.html' };
        await a.register();
        await b.register({ email: 'hana@example.com', name: 'Hana' });
        await a.post(X, { title: 'A', by: 'forged' }, from);
        const [stored] = await records('x');
        assert.deepStrictEqual([stored.by, typeof stored._created_by.member], ['Taro', 'string']);
        await a.post(PUT, { id: stored.id, title: 'A2' }, from);
        await b.post(PUT, { id: stored.id, title: 'B' }, from);
        await b.post(`${DELETE}&id=${stored.id}`, {}, from);
        const [after] = await records('x');
        assert.deepStrictEqual([after.title, after._created_by], ['A2', stored._created_by]);
        const [create, none, update, one, ...rest] = globalThis.seen;
        assert.deepStrictEqual([none, one, rest, create.record, create.user.role, create.user.email], [0, 1, [], { title: 'A' }, 'user', 'taro@example.com']);
        assert.deepStrictEqual([update.before._mine, update.record._mine, '_created_by' in update.before], [true, true, false]);
        assert.ok(!JSON.stringify(globalThis.seen).includes('_created_by'));
        await a.post(`${DELETE}&id=${stored.id}`, {}, from);
        assert.deepStrictEqual(await records('x'), []);
    });
});

test('notified data: received_at is set after the hook, and the notification has what was saved', () => run(SEEN + 'record.received_at = "x"; record.total = 5;', async ({ post, db, seen, server }) => {
    const sent = [];
    server.notifier.notify = (n) => sent.push(n);
    await post(X, { title: 'a' });
    const [saved] = await db.find('x', {});
    assert.ok(/^\d{4}-/.test(saved.received_at) && !('received_at' in seen[0].record));
    assert.deepStrictEqual([sent.length, sent[0].record.total, sent[0].record.id], [1, 5, saved.id]);
}, { files: { 'form.html': page('<form method="POST" action="/_sys/data/x.json" data-t-notify><input name="title"></form>') } }));

test('a project without code: no listener, no look at more than _sys, the same answers', () => withSite({ 'form.html': FORM }, { dev: true, allowCode: true }, async ({ json, record, server, logs }) => {
    const listeners = process.listenerCount('uncaughtException');
    assert.strictEqual((await json('PUT', X, { id: 'new', title: 'a' })).status, 302);
    assert.strictEqual((await record('x', 'new')).title, 'a');
    assert.strictEqual((await json('DELETE', X + '?title=a')).status, 302);
    assert.deepStrictEqual([server.code.code.hasCode, process.listenerCount('uncaughtException'), logs.filter(l => l.includes('[Code]'))], [false, listeners, []]);
}));

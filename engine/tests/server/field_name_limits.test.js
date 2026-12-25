import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Numbers and nesting in field names (docs/ja/data-api.md 「一覧の番号」「番号と入れ子の上限」), and values that are objects

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const { fetchToken } = require('../helpers/protection.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const sqlite3 = require('sqlite3');

const savedEnv = process.env.BRACIFY_ADMIN_PASSWORD;
delete process.env.BRACIFY_ADMIN_PASSWORD;
after(() => { if (savedEnv !== undefined) process.env.BRACIFY_ADMIN_PASSWORD = savedEnv; });

const TOO_LARGE = 'Nothing was saved, because a number in a field name is too large or a list is too long.';
const TOO_DEEP = 'Nothing was saved, because the fields are nested too deeply.';
const TOO_BIG = 'The form is too large.';

const FILES = {
    'open.html': '<html><body><form method="post" action="_sys/data/open.json" data-t-access="public"><input name="name"><button>s</button></form></body></html>',
    'members.html': '<html><body><form method="post" action="_sys/data/members.json"><input name="m.0.name"><input name="m.name"></form></body></html>',
    'confirm.html': '<html><body><form method="post" action="_sys/data/asks.json" data-t-confirm="check.html"><input name="name"><button>s</button></form></body></html>',
    'check.html': '<html><body><p id="m">{_sys.formLabel.m}</p><p id="n">{_sys.formLabel.name}</p><form method="post" action="_sys/data/asks.json?_confirm=1"><button>ok</button></form></body></html>',
    'list.html': '<html><head><link data-t-source="open" href="_sys/data/open.json"></head><body><p data-t-list="open">{open.name}:{open.m}</p></body></html>'
};

async function withServer(options, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-limits-'));
    for (const [name, content] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), content);
    const server = new EngineServer(0, () => { }, { sqlite3, dev: true, watch: false, publicMinMs: 0, ...options });
    const port = await server.start();
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${port}`;
    const send = async (method, entity, data, { json = true, qs = '', headers = {} } = {}) => {
        const res = await fetch(`${base}/_sys/data/${entity}.json${qs}`, {
            method, redirect: 'manual', body: typeof data === 'string' ? data : json ? JSON.stringify(data) : new URLSearchParams(data).toString(),
            headers: { Connection: 'close', Origin: base, 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded', ...(json ? { Accept: 'application/json' } : { Referer: base + '/open.html' }), ...headers }
        });
        const location = res.headers.get('location') || '';
        const text = await res.text();
        return { status: res.status, location, cookie: (res.headers.get('set-cookie') || '').split(';')[0], error: json && res.status >= 400 ? JSON.parse(text).error : new URL(location, base).searchParams.get('error') };
    };
    const rows = async (entity) => (await db.find(entity, {})).map(({ _created_at, _updated_at, ...r }) => r);
    try { await fn({ server, dir, base, send, rows, token: () => fetchToken(base, 'open.html') }); } finally {
        await server.stop();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

const nameOf = (depth) => Array(depth).fill('a').join('.');
const nested = (depth) => { let v = 1; for (let i = 0; i < depth; i++) v = { a: v }; return v; }; // the levels below its field

test('what counts as a number in a field name', async () => {
    await withServer({}, async ({ server }) => {
        const saved = (data) => JSON.parse(JSON.stringify(server.unflatten(data)));
        assert.deepStrictEqual(saved({ 'm.0': 'x', 'm.1.a': 'y' }), { m: ['x', { a: 'y' }] });
        assert.deepStrictEqual(saved({ 'm.2': 'x' }), { m: [null, null, 'x'] });
        for (const name of ['01', '1e3', '0x10', '1st', 'Infinity', ' 1', '', '-1', 'd20261225']) assert.deepStrictEqual(saved({ [`m.${name}`]: 'x' }), { m: { [name]: 'x' } }, name);
        assert.strictEqual(server.unflatten({ 'm.202412': 'x' }).m.length, 202413);
    });
});

test('a list keeps its items and its length whatever name is sent for it', async () => {
    await withServer({}, async ({ server }) => {
        for (const name of ['length', 'name', '01', 'length.a', 'x.y']) {
            const { m } = server.unflatten({ 'm.0': 'x', [`m.${name}`]: '5' });
            assert.deepStrictEqual(m, ['x'], name);
        }
        assert.deepStrictEqual(server.unflatten({ m: ['a', 'b'], 'm.length': 0, 'm.2': 'c' }), { m: ['a', 'b', 'c'] });
    });
});

test('a declared list with a number and with a name', async () => {
    await withServer({}, async ({ send, rows }) => {
        const first = await send('POST', 'members', { 'm.0.name': 'a', 'm.name': 'b' });
        assert.strictEqual(first.status, 400);
        assert.deepStrictEqual(await rows('members'), []);
        const second = await send('POST', 'members', { id: '1', 'm.name': 'b', 'm.0.name': 'a' });
        assert.ok(second.status < 400);
        assert.deepStrictEqual(await rows('members'), [{ id: '1', m: { name: 'b', 0: { name: 'a' } } }]);
    });
});

test('the lists of one send may have 1,000,000 places together', async (t) => {
    await withServer({}, async ({ server, send, rows }) => {
        await t.test('exactly that many, in one list or in two', () => {
            assert.strictEqual(server.unflatten({ 'a.999999': 1 }).a.length, 1000000);
            assert.strictEqual(server.unflatten({ 'a.499999': 1, 'b.499999.c': 1, 'a.3': 2 }).b.length, 500000);
        });
        await t.test('one more is refused, whatever its place in the name', () => {
            for (const data of [{ 'a.1000000': 1 }, { 'a.1000000.b': 1 }, { 'x.a.99999999999999999999': 1 }, { 'a.499999': 1, 'b.500000': 1 }, { a: [1, 2], 'a.1000002': 1 }]) {
                assert.throws(() => server.unflatten(data), (e) => e.code === 'numberTooLarge' && e.userSafe, JSON.stringify(data));
            }
        });
        await t.test('POST and PUT answer 400 and save nothing', async () => {
            assert.ok((await send('POST', 'gs', { id: '1', name: 'a' })).status < 400);
            for (const [method, qs] of [['POST', ''], ['PUT', '?id=1']]) {
                const r = await send(method, 'gs', { name: 'b', 'm.1000000.n': '1' }, { qs });
                assert.deepStrictEqual([r.status, r.error], [400, TOO_LARGE], method);
            }
            const form = await send('POST', 'gs', { name: 'b', 'm.1000000.n': '1' }, { json: false });
            assert.deepStrictEqual([form.status, form.error], [303, TOO_LARGE]);
            assert.deepStrictEqual(await rows('gs'), [{ id: '1', name: 'a' }]);
        });
        await t.test('a year and month as a number is saved', async () => {
            assert.ok((await send('PUT', 'gs', { 'sales.202412': '5' }, { qs: '?id=1' })).status < 400);
            assert.strictEqual((await rows('gs'))[0].sales[202412], '5');
        });
    });
});

test('fields may be nested 100 levels deep', async (t) => {
    await withServer({}, async ({ send, rows }) => {
        const cases = (n) => ({ name: { [nameOf(n)]: '1' }, json: { a: nested(n - 1) }, both: { [nameOf(40)]: nested(n - 40) }, list: { 'a.0': [nested(n - 3)] } });
        await t.test('100 levels are saved', async () => {
            for (const [name, data] of Object.entries(cases(100))) assert.ok((await send('POST', 'gs', { id: name, ...data })).status < 400, name);
            assert.strictEqual((await rows('gs')).length, 4);
        });
        await t.test('101 levels are refused, by POST and by PUT', async () => {
            for (const [name, data] of Object.entries(cases(101))) for (const [method, qs] of [['POST', ''], ['PUT', '?id=name']]) {
                const r = await send(method, 'gs', { title: 'new', ...data }, { qs });
                assert.deepStrictEqual([r.status, r.error], [400, TOO_DEEP], `${method} ${name}`);
            }
            const form = await send('POST', 'gs', { [nameOf(101)]: '1' }, { json: false });
            assert.deepStrictEqual([form.status, form.error], [303, TOO_DEEP]);
            const saved = await rows('gs');
            assert.strictEqual(saved.length, 4);
            assert.ok(saved.every(r => r.title === undefined));
        });
        await t.test('far more levels get the same answer', async () => {
            for (const depth of [1001, 5000]) for (const data of [`{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`, { [nameOf(depth)]: 1 }]) {
                const r = await send('POST', 'gs', data);
                assert.deepStrictEqual([r.status, r.error], [400, TOO_DEEP], String(depth));
            }
        });
    });
});

test('a form anyone can send', async (t) => {
    await withServer({ dev: false }, async ({ base, send, rows, token }) => {
        const ts = await token();
        await t.test('a number that is too large is a form that is too large (413)', async () => {
            const r = await send('POST', 'open', { 'data-t-ts': ts, name: 'a', 'm.1000000': '1' });
            assert.deepStrictEqual([r.status, r.error], [413, TOO_BIG]);
        });
        await t.test('101 levels are refused with 400, 100 are saved', async () => {
            const r = await send('POST', 'open', { 'data-t-ts': ts, name: 'a', [nameOf(101)]: '1' });
            assert.deepStrictEqual([r.status, r.error], [400, TOO_DEEP]);
            assert.deepStrictEqual(await rows('open'), []);
            assert.ok((await send('POST', 'open', { 'data-t-ts': ts, name: 'a', [nameOf(100)]: '1' })).status < 400);
            assert.strictEqual((await rows('open')).length, 1);
        });
        await t.test('a saved object with a field named toString: the list page shows every record', async () => {
            assert.ok((await send('POST', 'open', { 'data-t-ts': ts, name: 'b', 'm.toString': '1' }, { json: false })).status < 400);
            const res = await fetch(base + '/list.html', { headers: { Connection: 'close' } });
            assert.strictEqual(res.status, 200);
            const html = await res.text();
            assert.match(html, /a:/);
            assert.match(html, /b:\[object Object\]/);
        });
        await t.test('the field that must stay empty counts as filled when it holds an object or a list', async () => {
            for (const trap of [{ toString: 1 }, {}, [], ['']]) {
                const r = await send('POST', 'open', { 'data-t-ts': ts, name: 'c', 'data-t-hp': trap });
                assert.strictEqual(r.status, 302, JSON.stringify(trap));
            }
            assert.strictEqual((await rows('open')).length, 2);
        });
    });
});

test('the confirmation page shows an object with a field named toString', async () => {
    await withServer({}, async ({ base, send }) => {
        const r = await send('POST', 'asks', { name: 'a', 'm.toString': '1', 'data-t-confirm': 'check.html' }, { json: false, headers: { Referer: base + '/confirm.html' } });
        assert.strictEqual(r.location, '/check.html');
        const res = await fetch(base + r.location, { headers: { Connection: 'close', Cookie: r.cookie } });
        assert.strictEqual(res.status, 200);
        const html = await res.text();
        assert.match(html, /<p id="n">a<\/p>/);
        assert.match(html, /<p id="m">\[object Object\]<\/p>/);
    });
});

test('Studio: the Data screen refuses the same names and saves nothing', async () => {
    await withServer({ dev: false }, async ({ dir }) => {
        const studioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-limits-studio-'));
        const studio = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
        try {
            const port = await studio.start();
            await studio.setCurrentProjectPath(studioDir);
            await registerProject(studio, { id: 'u', name: 'U', path: dir, port: '0', status: 'stopped' });
            const send = async (action, fields) => new URL((await fetch(`http://localhost:${port}/_sys/studio/records${action}project=u&entity=open`, {
                method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', Referer: `http://localhost:${port}/data/entity.html?project=u&entity=open` }, body: new URLSearchParams(fields).toString()
            })).headers.get('location') || '/', 'http://x').searchParams.get('error');
            const create = (fields) => send('?', fields);
            assert.strictEqual(await create({ name: 'a', 'm.1000000': '1' }), TOO_LARGE);
            assert.strictEqual(await create({ name: 'a', [nameOf(101)]: '1' }), TOO_DEEP);
            const count = async () => { const dbm = await db.openProject(dir); try { return (await dbm.find('open', {})).length; } finally { await dbm.close(); } };
            assert.strictEqual(await count(), 0);
            assert.strictEqual(await create({ name: 'a' }), null);
            assert.strictEqual(await count(), 1);

            // An update of a stored list, with a name before the numbers
            const saved = async (record) => { const dbm = await db.openProject(dir); try { if (record) await dbm.save('open', 'k', record); return (await dbm.find('open', { id: 'k' }))[0].m; } finally { await dbm.close(); } };
            await saved({ id: 'k', name: 'b', m: ['x', 'y'] });
            const update = (fields) => send('/update?id=k&', fields);
            assert.strictEqual(await update({ name: 'b', 'm.length': '0' }), null);
            assert.deepStrictEqual(await saved(), ['x', 'y']);
            assert.strictEqual(await update({ name: 'c', 'm.x': '1', 'm.3000000': 'z' }), TOO_LARGE);
            assert.deepStrictEqual(await saved(), ['x', 'y']);
            assert.strictEqual(await update({ name: 'b', 'm.x': '1', 'm.2': 'z' }), null);
            assert.deepStrictEqual(await saved(), ['x', 'y', 'z']);
        } finally {
            await studio.stop();
            fs.rmSync(studioDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #122 on the server: _created_at / _updated_at, _sys.now / _sys.today and the site's time zone.
// Spec: docs/ja/data-api.md (作成日時と更新日時, 日付の条件), system-variables.md (現在の日時), settings.md, studio.md, deployment.md.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const Bracify = require('../../lib/engine.cjs');
const db = require('../../server/db/index.cjs');
const settings = require('../../server/settings.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const staticBuild = require('../../server/static-build.cjs');
const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
const { Feeds } = require('../../server/feeds.cjs');
const sqlite3 = require('sqlite3');
const { withNotifyServer, page } = require('../helpers/notify.cjs');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = fs.readFileSync(path.join(HERE, '../../lib/engine.cjs'), 'utf8');

const T0 = Date.parse('2026-12-10T15:00:00.000Z'); // midnight of December 11 in Tokyo
const iso = (ms) => new Date(ms).toISOString();
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const roots = [];
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-times-')); roots.push(d); return d; };
after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const write = (dir, files) => {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
};
const TOKYO = { version: 1, timeZone: 'Asia/Tokyo' };
const html = (head, body) => `<!DOCTYPE html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
const docOf = (text) => new JSDOM(text).window.document;

// fn(t): t.clock.now is the time of the server
async function serve(files, fn, options = {}) {
    const dir = write(mkTmp(), { '_sys/settings.json': TOKYO, ...files });
    const clock = { now: T0 };
    const server = new EngineServer(0, () => { }, { sqlite3, now: () => clock.now, ...options });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    const call = (url, o = {}) => fetch(base + url, { redirect: 'manual', ...o, headers: { Connection: 'close', Origin: base, ...(o.headers || {}) } });
    const t = {
        dir, clock, server, base, call,
        form: (url, fields) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/index.html' }, body: new URLSearchParams(fields).toString() }),
        json: (url, body, method = 'POST') => call(url, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
        get: async (url) => (await call(url)).text(),
        one: async (entity, id) => (await db.find(entity, { id }))[0],
        file: (entity) => path.join(dir, '_sys', 'data', `${entity}.json`)
    };
    try { await fn(t); } finally { await server.stop(); }
}
const D = '/_sys/data/';
const accepted = (r) => { assert.ok(r.status >= 300 && r.status < 400, String(r.status)); assert.ok(!/error=/.test(r.headers.get('location')), r.headers.get('location')); };

// The names of acceptance condition 2: nothing of them may be saved
const FORGED = {
    _created_at: '1999', '_created_at[]': '1999', '_created_at.x': '1999', _CREATED_AT: '1999', 'meta[_created_at]': '1999', 'meta[a._created_at]': '1999',
    'a._created_at': '1999', 'list[0][_created_at]': '1999', _updated_at: '1999'
};

// ---------------------------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------------------------
test('#122 POST as a form, JSON and multipart: both times, equal, from the server; sent ones are never stored', async () => {
    await serve({}, async (t) => {
        accepted(await t.form(D + 'n.json?_created_at=1999', { id: 'f', title: 'A', ...FORGED }));
        accepted(await t.json(D + 'n.json', { id: 'j', title: 'A', _created_at: '1999', meta: { _created_at: 1, k: 1 }, list: [{ _updated_at: 1 }, { v: 1 }], empty: {} }));
        const fd = new FormData();
        for (const [k, v] of Object.entries({ id: 'm', title: 'A', ...FORGED })) fd.append(k, v);
        accepted(await t.call(D + 'n.json', { method: 'POST', body: fd }));
        const at = iso(T0);
        assert.match(at, ISO);
        for (const id of ['f', 'm']) assert.deepStrictEqual(await t.one('n', id), { id, title: 'A', list: [{}], _created_at: at, _updated_at: at });
        assert.deepStrictEqual(await t.one('n', 'j'), { id: 'j', title: 'A', meta: { k: 1 }, list: [{}, { v: 1 }], empty: {}, _created_at: at, _updated_at: at });
    });
});

test('#122 PUT: the created time stays, the updated time moves; sent ones and data-t-fields change neither', async () => {
    await serve({}, async (t) => {
        await t.json(D + 'n.json', { id: '1', title: 'A', meta: 'str' });
        t.clock.now += 1000;
        accepted(await t.form(D + 'n.json?_method=PUT&id=1&_created_at=1999', { title: 'B', ...FORGED, 'data-t-fields': 'title,_created_at,_updated_at,a._created_at' }));
        assert.deepStrictEqual(await t.one('n', '1'), { id: '1', title: 'B', meta: 'str', list: [{}], _created_at: iso(T0), _updated_at: iso(T0 + 1000) });
        t.clock.now += 1000;
        // only forged fields: nothing changes, no field "a" appears
        accepted(await t.form(D + 'n.json?_method=PUT&id=1', { 'a[_created_at]': '1999', 'meta[_created_at]': '1999' }));
        accepted(await t.json(D + 'n.json?id=1', { a: { _created_at: 1 } }, 'PUT'));
        const r = await t.one('n', '1');
        assert.ok(!('a' in r));
        assert.strictEqual(r.meta, 'str');
        assert.strictEqual(r._updated_at, iso(T0 + 1000));
        // an id that does not exist is created
        accepted(await t.form(D + 'n.json?_method=PUT&id=new', { title: 'N' }));
        assert.deepStrictEqual(await t.one('n', 'new'), { id: 'new', title: 'N', _created_at: iso(T0 + 2000), _updated_at: iso(T0 + 2000) });
        accepted(await t.form(D + 'n.json?_method=PUT&id=bare', {}));
        assert.ok((await t.one('n', 'bare'))._created_at, 'also without any content');
    });
});

test('#122 a record from the file: no times on import, only _updated_at on an update, and the file is not touched', async () => {
    const text = '[ {"id": 1, "title": "A", "n": 5, "author": {"id": 1}, "l": [1, 2]},\n {"title": "no id"} ]\n';
    await serve({ '_sys/data/n.json': text }, async (t) => {
        assert.deepStrictEqual(await t.one('n', '1'), { id: '1', title: 'A', n: 5, author: { id: 1 }, l: [1, 2] });
        const noId = (await db.find('n', { title: 'no id' }))[0];
        assert.deepStrictEqual(Object.keys(noId).sort(), ['id', 'title']);
        // the same content: nothing is saved, whatever the id looks like in the file
        accepted(await t.json(D + 'n.json?id=1', { title: 'A', n: 5, author: { id: 1 } }, 'PUT'));
        accepted(await t.form(D + `n.json?_method=PUT&id=${noId.id}`, { title: 'no id' }));
        const state = async () => { const m = await db.openProject(t.dir); try { return await m.seedState('n'); } finally { await m.close(); } };
        assert.strictEqual((await state()).dataChanged, false);
        assert.ok(!('_updated_at' in await t.one('n', '1')));
        // a nested id, a type and the order of a list are changes
        for (const [body, check] of [[{ author: { id: 2 } }, r => r.author.id === 2], [{ n: '5' }, r => r.n === '5'], [{ l: [2, 1] }, r => r.l[0] === 2]]) {
            t.clock.now += 1000;
            accepted(await t.json(D + 'n.json?id=1', body, 'PUT'));
            const r = await t.one('n', '1');
            assert.ok(check(r), JSON.stringify(body));
            assert.strictEqual(r._updated_at, iso(t.clock.now));
            assert.ok(!('_created_at' in r));
        }
        assert.strictEqual((await state()).dataChanged, true);
        assert.strictEqual(fs.readFileSync(t.file('n'), 'utf8'), text);
    });
});

test('#122 data-t-fields on a nested field that was not submitted is saved (the comparison sees the change)', async () => {
    const files = { 'index.html': html('', '<form method="POST" action="/_sys/data/n.json?_method=PUT"><input type="checkbox" name="meta.flag"><input name="meta.x"></form>'), '_sys/data/n.json': [{ id: '1', meta: { flag: true, x: 'v', keep: 1 } }] };
    await serve(files, async (t) => {
        accepted(await t.form(D + 'n.json?_method=PUT&id=1', { 'data-t-fields': 'meta.flag,meta.x' }));
        assert.deepStrictEqual(await t.one('n', '1'), { id: '1', meta: { flag: false, keep: 1 }, _updated_at: iso(T0) });
    });
});

test('#122 one-record data: _updated_at is added; a record with only the times is not one-record data', async () => {
    await serve({ '_sys/data/site.json': { title: 'A' }, '_sys/data/only.json': { _updated_at: iso(T0) }, 'index.html': html('', '<form method="POST" data-t-access="public" action="/_sys/data/only.json?_method=PUT"><input name="v"></form>') }, async (t) => {
        accepted(await t.form(D + 'site.json?_method=PUT', { title: 'B' }));
        assert.deepStrictEqual(await t.one('site', '__default__'), { id: '__default__', title: 'B', _updated_at: iso(T0) });
        assert.strictEqual(await db.singleId('only'), null);
        const token = docOf(await t.get('/index.html')).querySelector('[name=data-t-ts]').value;
        for (const qs of ['', '&id=__default__']) {
            const r = await t.call(D + 'only.json?_method=PUT' + qs, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ v: 'x', 'data-t-ts': token }) });
            assert.strictEqual(r.status, 400, qs);
        }
        assert.strictEqual((await t.one('only', '__default__')).v, undefined);
    }, { dev: true, publicMinMs: 0 });
});

test('#122 a required field named _created_at does not block the form, and its value does not come back after an error', async () => {
    const body = '<form method="POST" action="/_sys/data/n.json"><input name="title" required><input name="_created_at" required><select name="a._created_at" required><option>1</option></select></form>';
    await serve({ 'index.html': html('', body) }, async (t) => {
        accepted(await t.form(D + 'n.json', { id: '1', title: 'A', _created_at: 'typed' }));
        assert.strictEqual((await t.one('n', '1'))._created_at, iso(T0));
        const r = await t.form(D + 'n.json', { title: '', _created_at: 'typed', other: 'kept' });
        const cookie = r.headers.get('set-cookie').split(';')[0];
        const back = await (await t.call('/index.html', { headers: { Cookie: cookie } })).text();
        assert.ok(back.includes('kept') && !back.includes('typed'));
        const f = scanner.scanWriteForms(html('', body))[0];
        assert.deepStrictEqual([Array.from(f.fields.keys()), Object.keys(f.choices)], [['title'], []]);
    });
});

test('#122 a confirmation page saves the time of the save; with a notification received_at is the same time and the mail has no extra line', async () => {
    const clock = { now: T0 };
    const files = {
        'in.html': page('en', '<form method="POST" action="/_sys/data/c.json" data-t-notify data-t-confirm="/ok.html" data-t-redirect="/thanks.html"><input name="who"></form>'),
        'ok.html': page('en', '<i>{_sys.form.who}|{_sys.form._created_at}</i><form method="POST" action="/_sys/data/c.json?_confirm=1"><button>OK</button></form>')
    };
    await withNotifyServer({ files, webhookUrl: 'https://hook.example.test/x', serverOptions: { now: () => clock.now } }, async (t) => {
        let r = await t.post('c', { who: 'Ann', ...FORGED, 'data-t-confirm': '/ok.html' }, { referer: '/in.html' });
        const cookie = r.headers.get('set-cookie').split(';')[0];
        const shown = await (await t.raw(t.base + '/ok.html', { headers: { Cookie: cookie } })).text();
        assert.match(shown, /<i>Ann\|<\/i>/);
        const again = await (await t.raw(t.base + '/in.html', { headers: { Cookie: cookie } })).text();
        assert.ok(!again.includes('1999'), 'not in the values that fill the form again');
        clock.now += 60000;
        r = await t.post('c', {}, { qs: '?_confirm=1', referer: '/ok.html', headers: { Cookie: cookie } });
        assert.strictEqual(r.status, 303);
        const [rec] = await t.records('c');
        const at = iso(T0 + 60000);
        assert.deepStrictEqual([rec._created_at, rec._updated_at, rec.received_at], [at, at, at]);
        accepted(await t.post('contacts', { name: 'Bob', email: 'b@example.test', body: 'Hi' }, { token: await t.token() }));
        await t.idle();
        const [con] = await t.records('contacts');
        assert.strictEqual(con.received_at, con._created_at);
        assert.ok(t.mails.length >= 2);
        for (const m of t.mails) assert.ok(!/_created_at|_updated_at/.test(m.text), m.text);
        assert.strictEqual(t.hooks[0].body.record._created_at, at);
    });
});

// ---------------------------------------------------------------------------------------------
// Reading: the same result in SQLite and in the engine's local filter
// ---------------------------------------------------------------------------------------------
test('#122 sorting and conditions: SQLite and filterLocalData agree', async () => {
    const A = '2026-01-01T00:00:00.000Z', Z = '2026-02-01T00:00:00.000Z';
    const rows = [
        { id: '10', _created_at: Z, n: 5, s: 'b', b: true, title: 'x' }, { id: '2', n: '7', s: 'a', b: false, title: 'z' }, { id: 'abc', _created_at: A, n: 'abc', s: '', title: 'y' },
        { id: '4', _created_at: null, n: null, s: null }, { id: '5', _created_at: '', n: '-3', s: 'c*' }, { id: '6', _created_at: A, n: 1.5 }, { id: '7', _created_at: A, n: '' }
    ];
    const a = new SQLiteAdapter({ sqlite3, projectPath: write(mkTmp(), { '_sys/data/r.json': rows }) });
    await a.init();
    try {
        const sql = async (q) => (await a.find('r', Bracify.expandDateFilters(Object.fromEntries(new URLSearchParams(q)), 'Asia/Tokyo'))).map(r => r.id);
        const js = (q) => Bracify.filterLocalData(rows, '?' + q, false, { timeZone: 'Asia/Tokyo' }).map(r => r.id);
        const sorted = { '_sort=_created_at': ['abc', '6', '7', '10', '2', '4', '5'], '_sort=_created_at&_order=desc': ['10', '7', '6', 'abc', '5', '4', '2'], '_sort=_created_at&_order=DESC&_limit=2&_offset=1': ['7', '6'] };
        for (const [q, ids] of Object.entries(sorted)) { assert.deepStrictEqual(await sql(q), ids, q); assert.deepStrictEqual(js(q), ids, 'js ' + q); }
        assert.deepStrictEqual(await sql('_sort=title&_limit=9'), (await a._all("SELECT id FROM data_records WHERE entity='r' ORDER BY json_extract(value,'$.title') ASC")).map(r => r.id), 'other fields: the order they had');
        for (const op of ['ne', 'gt', 'gte', 'lt', 'lte']) {
            for (const [k, vals] of Object.entries({ n: ['5', '-3', '1.5', 'abc'], s: ['b', 'a', 'c*', '0'], b: ['true', 'false', '1'], id: ['5', 'abc', '10', '0'], none: ['x', '1'], _created_at: ['2026-01-01', '2026-01', '2026', A, 'zzz', '5'] })) {
                for (const v of vals) {
                    const q = `${k}:${op}=${encodeURIComponent(v)}`;
                    assert.deepStrictEqual(js(q).sort(), (await sql(q)).sort(), q);
                }
            }
        }
        assert.deepStrictEqual(js('id:lt=5').sort(), ['2', '4', 'abc']);
        assert.deepStrictEqual(js('n:lt=5').sort(), ['5', '6']);
        for (const op of ['gt', 'gte', 'lt', 'lte']) assert.ok(!js(`_created_at:${op}=2026-01-15`).some(id => ['2', '4', '5'].includes(id)), op);
    } finally { await a.close(); }
});

test('#122 publish dates on the server: only past and today, also by id and with a time', async () => {
    const day = { empty: '', null: null, past: '2026-12-01', today: '2026-12-11', future: '2026-12-12' };
    const rows = [{ id: 'none' }, ...Object.entries(day).map(([id, publish_on]) => ({ id, publish_on, publish_at: publish_on && publish_on + 'T00:00' }))];
    const li = '<ul><li data-t-list="a">{a.id}</li></ul>';
    await serve({
        '_sys/data/articles.json': rows,
        'list.html': html('<link data-t-source="a" href="_sys/data/articles.json?publish_on:gte=1900-01-01&publish_on:lte={_sys.today}">', li),
        'one.html': html('<link data-t-source="a" href="_sys/data/articles.json?id={?id}&publish_on:gte=1900-01-01&publish_on:lte={_sys.today}">', li),
        'at.html': html(`<link data-t-source="a" href="_sys/data/articles.json?publish_at:gte=1900-01-01&publish_at:lte={_sys.now | date: 'yyyy-mm-ddTHH:MM'}">`, li),
        'end.html': html('<link data-t-source="a" href="_sys/data/articles.json?publish_at:gte=1900-01-01&publish_at:lte={_sys.today}T23:59:59">', li)
    }, async (t) => {
        const ids = async (url) => Array.from(docOf(await t.get(url)).querySelectorAll('li'), e => e.textContent).sort();
        for (const p of ['/list.html', '/at.html', '/end.html']) assert.deepStrictEqual(await ids(p), ['past', 'today'], p);
        for (const r of rows) assert.deepStrictEqual(await ids('/one.html?id=' + r.id), ['past', 'today'].includes(r.id) ? [r.id] : [], r.id);
        assert.deepStrictEqual(await ids('/one.html'), []);
    });
});

test('#122 a feed still ignores a condition on _created_at', async () => {
    const href = 'https://feed.example.test/x.xml?_created_at:gte=2026-01-01&_limit=1';
    const f = new Feeds({ projectDir: mkTmp(), cacheDir: mkTmp(), logger: () => { } });
    f.isAllowed = () => true;
    f.items = async () => [{ id: 'a' }, { id: 'b' }];
    assert.strictEqual((await f.source(href)).id, 'a');
});

// ---------------------------------------------------------------------------------------------
// _sys.now / _sys.today
// ---------------------------------------------------------------------------------------------
test('#122 any time zone of the process: a site in Asia/Tokyo saves, shows, filters and deletes the same, on the server and in the browser', () => {
    const expected = { today: '2026-12-11', now: '2026/12/11 00:00', part: iso(T0), news: ['day 2026/12/11 00:00'], cond: true };
    for (const TZ of ['UTC', 'Asia/Tokyo', 'America/New_York']) {
        const r = spawnSync(process.execPath, [path.join(HERE, '../helpers/times_probe.cjs')], { env: { ...process.env, TZ }, encoding: 'utf8' });
        assert.strictEqual(r.status, 0, r.stderr);
        const out = JSON.parse(r.stdout.trim().split('\n').pop());
        assert.strictEqual(out.zone, 'Asia/Tokyo');
        assert.deepStrictEqual(out.saved, { id: 'day', _created_at: iso(T0), _updated_at: iso(T0) }, TZ);
        assert.deepStrictEqual(out.ssr, expected, TZ);
        assert.deepStrictEqual(out.csr, { ...expected, sys: { today: '2026-12-11', now: iso(T0) } }, TZ);
        assert.deepStrictEqual(out.left, ['day'], TZ);
    }
});

// The page after the browser ran the engine on it
const hydrate = async (text, url) => {
    const dom = new JSDOM(text.replace(/<script src="[^"]*bracify\.js"><\/script>/g, ''), { url, runScripts: 'outside-only' });
    dom.window.console.log = () => { };
    dom.window.fetch = (u, o = {}) => fetch(new URL(u, url), { ...o, signal: undefined, headers: { Connection: 'close' } });
    dom.window.scrollTo = () => { };
    dom.window.eval(ENGINE);
    await dom.window.Bracify.initializeBracify();
    return dom.window;
};

test('#122 a sender or a URL cannot replace _sys values or the time of another record, on the server and in the browser', async () => {
    const probe = '<i>{_sys.today}|{_sys.user.role}|{a._created_at}</i><b data-t-if="_sys.user.role">ADMIN</b><input name="q">';
    const src = '<link data-t-source="a" href="_sys/data/n.json?id={?id}">';
    await serve({
        'rec.html': html(src, `<div data-t-scope="a">${probe}<u>{_created_at}</u></div>`), 'meta.html': html(src, `<div data-t-scope="a.meta">${probe}</div>`),
        'items.html': html(src, `<div data-t-list="a"><div data-t-scope="a.items">${probe.replace('{a._created_at}', '')}</div></div>`),
        'url.html': html('<link data-t-source="a" href="_sys/data/n.json?id=f">', `<form data-t-scope="_sys.query">${probe}</form>`)
    }, async (t) => {
        const evil = { today: '1999-01-01', user: { role: 'admin' }, query: { q: 'EVIL' } };
        const flat = { '_sys.today': '1999-01-01', '_sys.user': { role: 'admin' }, '_sys.query.q': 'EVIL' };
        accepted(await t.form(D + 'n.json', { id: 'f', '_sys.today': '1999-01-01', '_sys.user.role': 'admin', '_sys.query.q': 'EVIL', 'meta[_sys.today]': '1999', 'meta[_sys.user.role]': 'admin', 'meta[a._created_at]': '1999', 'a._created_at': '1999', 'items[0][_sys.today]': '1999' }));
        accepted(await t.json(D + 'n.json', { id: 'j', _sys: evil, a: { _created_at: '1999' }, meta: { _sys: evil, ...flat }, items: [{ _sys: evil, ...flat }] }));
        const at = iso(T0);
        const pages = [['/rec.html?id=f', at], ['/rec.html?id=j', at], ['/meta.html?id=f', at], ['/meta.html?id=j', at], ['/items.html?id=f', ''], ['/items.html?id=j', ''],
            ['/url.html?today=1999-01-01&_sys.today=1999&_sys.user.role=admin&a._created_at=1999&_sys.query.q=EVIL&_sys=1', at]];
        for (const [url, time] of pages) {
            const text = await t.get(url);
            const check = (doc, where) => {
                assert.strictEqual(doc.querySelector('i').textContent, `2026-12-11||${time}`, where + url);
                assert.strictEqual(doc.querySelector('b'), null, where + url);
                assert.strictEqual(doc.querySelector('input').value, '', where + url);
                if (doc.querySelector('u')) assert.strictEqual(doc.querySelector('u').textContent, at);
            };
            check(docOf(text), 'server ');
            check((await hydrate(text, t.base + url)).document, 'browser ');
        }
    });
});

test('#122 SPA navigation takes the time of the page the server rendered; a page without _sys.now keeps its ETag for the day', async () => {
    await serve({ 'index.html': html('', '<i>{_sys.today}</i>'), 'next.html': html('', '<i>{_sys.today} {_sys.now}</i>') }, async (t) => {
        const win = await hydrate(await t.get('/index.html'), t.base + '/index.html');
        assert.strictEqual(win._sys.today, '2026-12-11');
        t.clock.now += 86400000;
        await win.Bracify.navigate('/next.html');
        assert.strictEqual(win.document.querySelector('i').textContent, `2026-12-12 ${iso(T0 + 86400000)}`);
        assert.deepStrictEqual([win._sys.today, win._sys.now, win._sys.__timeZone], ['2026-12-12', iso(T0 + 86400000), 'Asia/Tokyo']);
        await win.Bracify.navigate('/index.html');
        assert.match(win._sys.now, ISO);

        const etag = (await t.call('/index.html')).headers.get('etag');
        t.clock.now += 3600000;
        assert.strictEqual((await t.call('/index.html')).headers.get('etag'), etag);
        const text = await t.get('/index.html');
        assert.ok(!/"now"/.test(text));
        const net = await new Promise((resolve, reject) => require('node:http').get(t.base + '/index.html', { headers: { 'If-None-Match': etag } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject));
        assert.strictEqual(net, 304);
        assert.notStrictEqual((await t.call('/next.html')).headers.get('etag'), null);
    });
});

test('#122 local mode: the clock of the device in the time zone of the opened folder, read again for every render', async () => {
    let tz = 'Pacific/Kiritimati';
    const fileOf = (text) => ({ kind: 'file', getFile: async () => ({ text: async () => text() }) });
    const dirOf = (children) => ({ kind: 'directory', getFileHandle: async (n) => { if (children[n] && children[n].kind === 'file') return children[n]; throw new Error('no'); }, getDirectoryHandle: async (n) => { if (children[n] && children[n].kind === 'directory') return children[n]; throw new Error('no'); } });
    const news = JSON.stringify([{ id: 'x', _created_at: new Date().toISOString() }, { id: 'old', _created_at: '2020-01-01T00:00:00.000Z' }]);
    const root = dirOf({ _sys: dirOf({ 'settings.json': fileOf(() => JSON.stringify({ timeZone: tz })), data: dirOf({ 'news.json': fileOf(() => news) }) }) });
    const body = '<i>{_sys.today}</i><ul><li data-t-list="news">{news.id}</li></ul>';
    const dom = new JSDOM(html('<link data-t-source="news" href="_sys/data/news.json?_created_at:gte={_sys.today}">', body), { url: 'file:///p/index.html', runScripts: 'outside-only' });
    dom.window.console.log = () => { };
    dom.window.eval(ENGINE);
    dom.window.Bracify.rootHandle = root;
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        tz = zone;
        dom.window.document.body.innerHTML = body;
        await dom.window.Bracify.initializeBracify();
        assert.strictEqual(dom.window._sys.__timeZone, zone);
        assert.strictEqual(dom.window.document.querySelector('i').textContent, Bracify.sysTime(new Date(), zone).today);
        assert.deepStrictEqual(Array.from(dom.window.document.querySelectorAll('li'), e => e.textContent), ['x']);
    }
    tz = 5; // not a name: the browser's
    await dom.window.Bracify.initializeBracify();
    assert.strictEqual(dom.window._sys.__timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

// ---------------------------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------------------------
const saved = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '_sys', 'settings.json'), 'utf8'));
const MACHINE = Intl.DateTimeFormat().resolvedOptions().timeZone;

test('#122 timeZone: names only, empty removes it, the default is that of the computer', () => {
    const dir = mkTmp();
    assert.strictEqual(settings.effective(dir).timeZone, MACHINE);
    settings.save(dir, { timeZone: 'Asia/Tokyo' });
    assert.strictEqual(settings.effective(dir).timeZone, 'Asia/Tokyo');
    for (const bad of ['+09:00', 'Foo/Bar', 'Asia/Tokio', '../x']) assert.throws(() => settings.save(dir, { timeZone: bad }), /timeZone must be a time zone name such as Asia\/Tokyo/);
    assert.strictEqual(saved(dir).timeZone, 'Asia/Tokyo');
    settings.save(dir, { timeZone: 'Japan' });
    const d = settings.describe(dir);
    assert.ok(d.timeZones.some(z => z.value === 'Japan' && z.label === 'Japan (UTC+09:00)'), 'a saved name that is not in the list');
    assert.ok(d.timeZones.some(z => z.value === 'UTC' && z.label === 'UTC (UTC+00:00)'));
    assert.ok(d.timeZones.some(z => z.value === 'Asia/Tokyo' && z.label === 'Asia/Tokyo (UTC+09:00)'));
    assert.strictEqual(d.defaults.timeZone, MACHINE);
    settings.save(dir, { timeZone: '' });
    assert.ok(!('timeZone' in saved(dir)));
});

test('#122 ensureTimeZone writes only when there is no timeZone key in a readable file of an existing folder', () => {
    const fresh = mkTmp();
    assert.strictEqual(settings.ensureTimeZone(fresh), MACHINE);
    assert.deepStrictEqual(saved(fresh), { version: 1, timeZone: MACHINE });
    assert.strictEqual(settings.ensureTimeZone(fresh), '');
    const other = write(mkTmp(), { '_sys/settings.json': { version: 1, maxLimit: 5, custom: 'x' } });
    settings.ensureTimeZone(other);
    assert.deepStrictEqual(saved(other), { version: 1, maxLimit: 5, custom: 'x', timeZone: MACHINE });
    for (const text of ['{"timeZone":"Asia/Tokio"}', '{"timeZone":"UTC"}', '{"timeZone":""}', '{broken', '[]']) {
        const dir = write(mkTmp(), { '_sys/settings.json': text });
        assert.strictEqual(settings.ensureTimeZone(dir), '');
        assert.strictEqual(fs.readFileSync(path.join(dir, '_sys', 'settings.json'), 'utf8'), text);
    }
    const gone = path.join(mkTmp(), 'no');
    assert.strictEqual(settings.ensureTimeZone(gone), '');
    assert.ok(!fs.existsSync(gone));
});

// ---------------------------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------------------------
test('#122 Studio: registering and publishing save the time zone; the screens; editing', async (tt) => {
    const studio = path.join(mkTmp(), 'studio');
    fs.cpSync(path.resolve(HERE, '../../../studio'), studio, { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    const clock = { now: T0 };
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true, now: () => clock.now });
    await server.setCurrentProjectPath(studio);
    const base = `http://127.0.0.1:${await server.start()}`;
    const get = async (u) => (await fetch(base + u, { headers: { Connection: 'close' } })).text();
    const post = (u, f) => fetch(base + u, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/x.html' }, body: new URLSearchParams(f).toString() });
    const register = (id, dir) => registerProject(server, { id, name: id, path: dir, port: '0' });
    try {
        const a = mkTmp();
        await tt.test('registering a project', async () => {
            await register('a', a);
            assert.strictEqual(saved(a).timeZone, MACHINE);
            const set = write(mkTmp(), { '_sys/settings.json': TOKYO });
            await register('set', set);
            assert.strictEqual(saved(set).timeZone, 'Asia/Tokyo');
            const gone = path.join(mkTmp(), 'no');
            await register('gone', gone);
            assert.ok(!fs.existsSync(gone));
        });

        await tt.test('publishing: saved before the files are collected, and what the log says', async () => {
            const publish = async (id, dir) => {
                let seen;
                server.studioData.publishImpl = async () => { seen = fs.readFileSync(path.join(dir, '_sys', 'settings.json'), 'utf8'); return {}; };
                accepted(await post(`/_sys/studio/publish?project=${id}`, { host: 'h.example.test', user: 'u', password: 'p' }));
                let job;
                do { await new Promise(r => setTimeout(r, 10)); job = (await server.studioData.publish.describe(id)).job; } while (job.running);
                assert.strictEqual(job.status, 'done');
                return { seen, log: job.log.map(l => l.line) };
            };
            fs.rmSync(path.join(a, '_sys', 'settings.json'));
            let r = await publish('a', a);
            assert.strictEqual(JSON.parse(r.seen).timeZone, MACHINE);
            assert.ok(r.log.includes(`Time zone: ${MACHINE} (from this computer). You can change it in Settings.`));
            r = await publish('a', a);
            assert.ok(!r.log.some(l => /time zone/i.test(l)), 'saved already');
            write(a, { '_sys/settings.json': { timeZone: 'Asia/Tokio' } });
            r = await publish('a', a);
            assert.strictEqual(JSON.parse(r.seen).timeZone, 'Asia/Tokio');
            assert.ok(r.log.includes('The time zone "Asia/Tokio" in Settings is not valid. The site will use the time zone of the server. Choose one in Settings.'));
        });

        await tt.test('the settings screen', async () => {
            write(a, { '_sys/settings.json': { timeZone: 'Japan' } });
            const doc = docOf(await get('/settings.html?project=a'));
            const select = doc.querySelector('select[name=timeZone]');
            assert.strictEqual(select.value, 'Japan');
            assert.strictEqual(select.options[0].textContent, `Not set (this computer: ${MACHINE})`);
            assert.match(select.closest('.form-group').textContent, /Currently in effect: Japan\./);
            accepted(await post('/_sys/studio/settings?project=a', { timeZone: select.value, maxLimit: '7' }));
            assert.strictEqual(saved(a).timeZone, 'Japan');
        });

        await tt.test('creating, editing and the record list', async () => {
            const p = write(mkTmp(), {
                '_sys/settings.json': TOKYO, 'index.html': html('', '<form method="POST" action="/_sys/data/n.json"><input name="title"><input name="_created_at" required></form>'),
                '_sys/data/n.json': '[\n  {"title": "A", "id": 1},\n  {"title": "no id"}\n]\n'
            });
            await register('p', p);
            const file = path.join(p, '_sys', 'data', 'n.json');
            const source = (kind, qs = '') => server.studioData.fetch(`_sys/studio/${kind}.json?project=p&entity=n${qs}`);
            const untouched = [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs];
            const first = await source('records');
            for (const r of first) accepted(await post(`/_sys/studio/records/update?project=p&entity=n&id=${r.id}`, { title: r.title }));
            assert.deepStrictEqual([fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs], untouched, 'the same content: the file is not written');
            assert.strictEqual((await source('sync')).dataChanged, false);
            accepted(await post('/_sys/studio/records?project=p&entity=n', { title: 'NEW', ...FORGED }));
            clock.now += 60000;
            accepted(await post('/_sys/studio/records/update?project=p&entity=n&id=1', { title: 'A2', _created_at: '1999' }));
            const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
            assert.deepStrictEqual(rows[0], { id: 1, title: 'A2', _updated_at: iso(T0 + 60000) });
            assert.ok(!('_updated_at' in rows[1]));
            assert.deepStrictEqual([rows[2].title, rows[2]._created_at, rows[2]._updated_at], ['NEW', iso(T0), iso(T0)]);
            const s = await source('sync');
            assert.deepStrictEqual([s.dataChanged, s.conflict, s.replaced, s.removed], [false, false, 0, 0]);
            assert.deepStrictEqual((await source('schema')).fields.map(f => f.name), ['title', 'list']);
            assert.deepStrictEqual((await source('records', '&_created_at:gte=2026-12-11&_created_at:lte=2026-12-11')).map(r => r.title), ['NEW']);
            assert.deepStrictEqual(await source('records', '&_created_at:lte=2026-12-10'), []);
            const doc = docOf(await get('/data/entity.html?project=p&entity=n'));
            const table = Array.from(doc.querySelectorAll('table')).pop();
            assert.deepStrictEqual(Array.from(table.querySelectorAll('thead th'), e => e.textContent), ['id', 'title', 'list', 'Created', 'Updated', '']);
            const cells = Array.from(table.tBodies[0].rows, r => [1, 3, 4].map(i => r.cells[i].textContent)).sort(); // the order follows the id, which the server made
            assert.deepStrictEqual(cells, [['A2', '', '2026/12/11 00:01'], ['NEW', '2026/12/11 00:00', '2026/12/11 00:00'], ['no id', '', '']]);
            assert.strictEqual(doc.querySelector('[name=_created_at]'), null);
            const pages = Object.values(scanner.scaffoldFiles(await source('schema'))).join('') + scanner.inboxFile(await source('schema'));
            assert.ok(!/_created_at|_updated_at/.test(pages));
        });
    } finally { await server.stop(); }
});

// ---------------------------------------------------------------------------------------------
// Static build
// ---------------------------------------------------------------------------------------------
test('#122 static build: one time for all pages, still shown on a later day, and a warning per page', async () => {
    const list = (q) => `<link data-t-source="ev" href="_sys/data/ev.json?${q}"><link data-t-source="m" href="_sys/data/m.json?_created_at:lte={_sys.today}">`;
    const dir = write(mkTmp(), {
        '_sys/settings.json': TOKYO, '_sys/data/ev.json': [{ id: 'past', date: '2026-12-10' }, { id: 'next', date: '2026-12-11' }],
        'mock-data.json': { m: [{ id: 'in', _created_at: iso(T0 + 86399999) }, { id: 'out', _created_at: iso(T0 + 86400000) }] },
        'a.html': html(list('date:gte={_sys.today}'), '<i>{_sys.today} {_sys.now}</i><ul><li data-t-list="ev">{ev.id}</li><li data-t-list="m">{m.id}</li></ul>'),
        'b.html': html('', '<div data-t-include="_parts/n.html"></div>'), '_parts/n.html': '<i>{_sys.today} {_sys.now}</i>', 'c.html': html('', 'plain')
    });
    const out = mkTmp();
    let n = T0;
    await staticBuild.build({ inputDir: dir, outputDir: out, now: () => n++ });
    for (const f of ['a.html', 'b.html']) {
        const text = fs.readFileSync(path.join(out, f), 'utf8');
        for (const doc of [docOf(text), (await hydrate(text, 'http://static.example.test/' + f)).document]) {
            assert.strictEqual(doc.querySelector('i').textContent, `2026-12-11 ${iso(T0)}`, f);
            if (f === 'a.html') assert.deepStrictEqual(Array.from(doc.querySelectorAll('li'), e => e.textContent), ['next', 'in']);
        }
    }
    assert.deepStrictEqual((await staticBuild.warnings(dir)).filter(w => w.kind === 'today').map(w => w.page), ['a.html', 'b.html']);
});

test('#122 static build: a condition on _created_at of the project data uses the time zone of the site, not of this computer', async () => {
    const [timeZone, start] = MACHINE === 'Asia/Tokyo' ? ['America/New_York', Date.parse('2026-12-11T05:00:00.000Z')] : ['Asia/Tokyo', T0];
    const dir = write(mkTmp(), {
        '_sys/settings.json': { version: 1, timeZone }, '_sys/data/n.json': [{ id: 'before', _created_at: iso(start - 1) }, { id: 'first', _created_at: iso(start) }, { id: 'last', _created_at: iso(start + 86399999) }, { id: 'after', _created_at: iso(start + 86400000) }],
        'index.html': html('<link data-t-source="n" href="_sys/data/n.json?_created_at:gte={_sys.today}&_created_at:lte=2026-12-11">', '<ul><li data-t-list="n">{n.id}</li></ul>')
    });
    const out = mkTmp();
    await staticBuild.build({ inputDir: dir, outputDir: out, now: () => start });
    assert.deepStrictEqual(Array.from(docOf(fs.readFileSync(path.join(out, 'index.html'), 'utf8')).querySelectorAll('li'), e => e.textContent).sort(), ['first', 'last']);
});

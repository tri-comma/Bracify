import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Records that a member may edit, delete and see because they created them (#113), over HTTP with two members, the administrator and
// a visitor. Spec: docs/ja/members.md ("自分が登録したものだけを直す・消す・見る"), docs/ja/data-api.md ("作成者（_created_by）と _mine").

const require = createRequire(import.meta.url);
const { page, docsHtml, withSite } = require('../helpers/members.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { PNG } = require('../helpers/uploads.cjs');
const db = require('../../server/db/index.cjs');
delete process.env.BRACIFY_ADMIN_PASSWORD;
after(removeTempDirs);

const NOT_OWN = '対象が見つからないか、自分が登録したものではありません。';
const ONLY_ID = '削除するデータの ID だけを指定してください。';
const LOGIN = '送るには、会員としてログインしてください。';
const POSTS = '/_sys/data/posts.json', PUT = POSTS + '?_method=PUT', DELETE = POSTS + '?_method=DELETE';
const source = (href, name = 'r', more = '') => `<link data-t-source="${name}" href="_sys/data/${href}" ${more}>`;
const list = (href, body = '{r.id}:{r.title}:{r._mine}', more = '') => page(`<i data-t-list="r">[${body}]</i><b>{r._total}</b>`, { head: source(href, 'r', more) });
const form = (action, inputs, attrs = '') => `<form method="POST" action="${action}" ${attrs}>${inputs}</form>`;

const FORMS = page(
    form(POSTS, '<input name="title" required maxlength="10"><input name="body"><input name="tags[]"><input name="meta[a]">', 'data-t-access="user"')
    + form(PUT, '<input type="hidden" name="id"><input name="title" required maxlength="10"><input type="checkbox" name="open"><input name="題名"><input name="tags[]"><input name="meta[a]"><input name="items.0.name"><input name="locked" disabled><input name="{f.name}">', 'data-t-access="owner" id="edit"')
    + '<input name="outside" form="edit">'
    + form(DELETE, '<input type="hidden" name="id">', 'data-t-access="owner"')
    + form(PUT, '<input type="hidden" name="id"><input name="title" required maxlength="10"><input name="status"><input type="checkbox" name="approved">')
);
const FILES = {
    'forms.html': FORMS, 'all.html': list('posts.json?_sort=_created_at'), 'mine.html': list('posts.json?_mine=true'),
    'one.html': page('ONE {r.title}', { head: source('posts.json?id={?id}&_mine=true&_limit=1', 'r', 'data-t-required') }),
    'any.html': page('<i data-t-list="r">[{r.id}]</i><b>{r._total}</b>', { head: source('posts.json?{?q}') })
};
// Text of the body of a page
const seen = async (b, url) => {
    const r = await b.go(url);
    const { document } = new JSDOM(r.text).window;
    for (const el of document.querySelectorAll('script, form')) el.remove();
    return { ...r, body: document.body.textContent.trim() };
};
const json = (b, url, method, body, from = '/forms.html') => b.go(url, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/json' } }).then(r => ({ ...r, from }));
const byTitle = async (records, title, entity = 'posts') => (await records(entity)).find(r => r.title === title);

// Two members (a, b), the administrator and a visitor. Each of the members has made a record; there is one of the administrator too.
const withPeople = (options, fn) => withSite({ files: FILES, ...options, files: { ...FILES, ...options.files } }, async (site) => {
    const [a, b, admin, visitor] = [site.browser(), site.browser(), site.browser(), site.browser()];
    await a.register();
    await b.register({ email: 'hana@example.com', name: 'Hana' });
    await admin.admin();
    const post = (who, fields, more) => who.post(POSTS, { 'data-t-redirect': '/thanks.html', ...fields }, { from: '/forms.html', ...more });
    const edit = (who, fields, more) => who.post(PUT, { 'data-t-redirect': '/thanks.html', ...fields }, { from: '/forms.html', ...more });
    const drop = (who, query, more) => who.post(`${DELETE}&${query}`, { 'data-t-redirect': '/thanks.html' }, { from: '/forms.html', ...more });
    if (options.records !== false) {
        await post(a, { title: 'A1' });
        await post(b, { title: 'B1' });
        await post(admin, { title: 'X1' });
    }
    const get = (title) => byTitle(site.records, title);
    return fn({ ...site, a, b, admin, visitor, post, edit, drop, get });
});

test('a create of a logged-in member records who made it, and nothing that is sent does', async () => {
    await withPeople({ files: { 'open.html': page(form('/_sys/data/notes.json', '<input name="title">', 'data-t-access="public"') + form('/_sys/data/notes.json?_method=PUT', '<input name="id"><input name="title">', 'data-t-access="owner"')) } }, async ({ a, b, admin, visitor, post, edit, get, records }) => {
        const [mine, other, none] = [await get('A1'), await get('B1'), await get('X1')];
        assert.deepStrictEqual(Object.keys(mine._created_by), ['member', '_created_at']);
        assert.strictEqual(mine._created_by._created_at, mine._created_at);
        assert.notStrictEqual(mine._created_by.member, other._created_by.member);
        assert.strictEqual('_created_by' in none, false);

        const id = other._created_by.member, at = '2020-01-01T00:00:00.000Z';
        const forged = [{ '_created_by.member': id, '_created_by._created_at': at }, { '_created_by[member]': id, '_created_by[_created_at]': at }, { _created_by: id, _mine: 'true' }, { '_mine.x': 'true', _created_at: at }];
        for (const [i, fields] of forged.entries()) {
            assert.strictEqual((await post(admin, { title: `f${i}`, ...fields })).location, '/thanks.html');
            const r = await get(`f${i}`);
            assert.deepStrictEqual(Object.keys(r).filter(k => k.startsWith('_')).sort(), ['_created_at', '_updated_at'], JSON.stringify(fields));
        }
        for (const url of [POSTS, `${POSTS}?_created_by.member=${id}&_mine=true`]) {
            await json(admin, url, 'POST', { title: 'j', _created_by: { member: id, _created_at: at }, _mine: true });
            const r = await get('j');
            assert.deepStrictEqual(['_created_by' in r, '_mine' in r], [false, false]);
            await json(admin, POSTS + `?id=${r.id}`, 'DELETE', {});
        }

        // A form that is open to everyone: a member, a visitor, the administrator
        for (const who of [a, visitor, admin]) await who.post('/_sys/data/notes.json', { title: 'n' }, { from: '/open.html' });
        assert.deepStrictEqual((await records('notes')).map(r => r._created_by && r._created_by.member).sort(), [mine._created_by.member, undefined, undefined].sort());

        // Every kind of update keeps it, and gives none to a record without one
        const updates = [{ title: 'A2' }, { title: 'A3', _created_by: 'x' }, { title: 'A4', '_created_by.member': id }, { title: 'A5', 'data-t-fields': 'title,_created_by,_created_by.member,_mine' }];
        for (const who of [admin, a]) for (const fields of updates) {
            assert.strictEqual((await edit(who, { id: mine.id, ...fields })).location, '/thanks.html');
            assert.deepStrictEqual((await get(fields.title))._created_by, mine._created_by, JSON.stringify(fields));
        }
        await json(admin, PUT, 'POST', { id: mine.id, title: 'A6', _created_by: null });
        assert.deepStrictEqual((await get('A6'))._created_by, mine._created_by);
        await edit(admin, { id: none.id, title: 'X2', '_created_by.member': id });
        assert.strictEqual('_created_by' in await get('X2'), false);
        assert.strictEqual((await edit(b, { id: none.id, title: 'X3' })).query.error, NOT_OWN);
    });
});

test('a member edits and deletes only their own records; every other one gets the same answer', async () => {
    await withPeople({ prepare: (dir) => { fs.mkdirSync(path.join(dir, '_sys/data'), { recursive: true }); fs.writeFileSync(path.join(dir, '_sys/data/posts.json'), JSON.stringify([{ id: 'old', title: 'Old', _created_by: { member: 'x' } }])); } }, async ({ a, b, visitor, admin, edit, drop, get, records, logs }) => {
        const [mine, other, none] = [await get('A1'), await get('B1'), await get('X1')];
        const answers = [];
        const { length } = await records('posts');
        for (const id of [other.id, none.id, 'old', 'nobody', '__default__', '{id}', '*']) {
            for (const [url, body] of [[PUT, { id, title: '' }], [PUT, { id, title: 'taken' }], [`${DELETE}&id=${encodeURIComponent(id)}`, {}]]) {
                const ts = new JSDOM((await a.go('/forms.html')).text).window.document.querySelector('[name="data-t-ts"]').value;
                const r = await json(a, url, 'POST', { ...body, 'data-t-ts': ts });
                answers.push([r.status, r.text, r.headers.get('content-length'), r.sent && r.sent.length].join('|'));
            }
            for (const r of [await edit(a, { id, title: 'taken' }), await drop(a, `id=${encodeURIComponent(id)}`)]) assert.deepStrictEqual([r.status, r.page, r.query], [303, '/forms.html', { error: NOT_OWN }], id);
        }
        assert.deepStrictEqual(Array.from(new Set(answers)), [[404, JSON.stringify({ error: NOT_OWN }), String(Buffer.byteLength(JSON.stringify({ error: NOT_OWN }))), ''].join('|')]);
        assert.strictEqual((await records('posts')).length, length);
        assert.strictEqual(await get('taken'), undefined);

        for (const send of [edit(visitor, { id: mine.id, title: 'v' }), drop(visitor, `id=${mine.id}`)]) assert.strictEqual((await send).query.error, LOGIN);
        assert.strictEqual((await json(visitor, `${POSTS}?id=${mine.id}`, 'DELETE', {})).status, 401);

        // The conditions of a delete
        for (const query of [`id=${mine.id}&title=A1`, `id=${mine.id}&id=${other.id}`, `id[]=${mine.id}`, `id:ne=${other.id}`, 'title=A1', 'id=', `id=${mine.id}&_mine=true`]) {
            assert.strictEqual((await drop(a, query)).query.error, ONLY_ID, query);
        }
        assert.strictEqual((await records('posts')).length, length);

        assert.match((await edit(a, { id: mine.id, title: '' })).query.error, /title/);
        assert.strictEqual((await edit(a, { id: mine.id, title: 'mine' })).location, '/thanks.html');
        assert.deepStrictEqual([(await get('mine'))._created_by, (await get('mine'))._created_at], [mine._created_by, mine._created_at]);
        assert.strictEqual((await drop(a, `id=${mine.id}`)).location, '/thanks.html');
        assert.deepStrictEqual([await get('mine'), !!(await get('B1'))], [undefined, true]);
        assert.strictEqual((await drop(b, `id=${mine.id}`)).query.error, NOT_OWN);
        for (const r of await records('posts')) await drop(admin, `id=${r.id}`);
        assert.strictEqual((await records('posts')).length, 0);
        assert.ok(!logs.some(l => l.includes(mine._created_by.member)), 'no member id in the log');
    });
});

test('an update of a member writes the fields of the owner form only', async () => {
    await withPeople({}, async ({ a, edit, get, admin, logs }) => {
        const { id } = await get('A1');
        await edit(admin, { id, title: 'A1', status: 'new', approved: 'on', 'items.0.name': 'n', 'items.0.price': '5', 'meta.b': 'keep' });
        const sent = {
            id, title: 'T', status: 'paid', approved: 'on', role: 'x', open: 'on', 題名: 'ja', 'tags[]': 't', 'meta[a]': '1', 'meta.b': '2', outside: 'o', locked: 'l',
            'items.0.name': 'm', 'items.0.price': '0', 'items.1.name': 'k', 'data-t-fields': 'status,meta.b,approved,title,received_at'
        };
        assert.strictEqual((await edit(a, sent)).location, '/thanks.html');
        const { _created_at, _updated_at, _created_by, ...r } = await get('T');
        assert.deepStrictEqual(r, { id, title: 'T', status: 'new', approved: true, open: true, 題名: 'ja', tags: ['t'], meta: { a: '1', b: 'keep' }, outside: 'o', items: [{ name: 'm' }, { name: 'k' }] });
        const line = logs.find(l => l.includes('not saved, because no form'));
        for (const name of ['status', 'approved', 'role', 'meta.b', 'locked', 'items.0.price']) assert.ok(line.includes(name), name);

        // Lists, groups and null sent as JSON
        const send = async (body) => json(a, PUT, 'POST', { id, 'data-t-ts': new JSDOM((await a.go('/forms.html')).text).window.document.querySelector('[name="data-t-ts"]').value, ...body });
        for (const body of [{ status: null }, { meta: null }, { meta: { b: null } }, { title: { a: 1 } }, { meta: ['x'] }, { 'meta.b': 'x' }, { approved: null }, { items: 'x' }]) {
            await send(body);
            const { _updated_at: _, _created_at: __, _created_by: ___, ...now } = await get('T');
            assert.deepStrictEqual(now, r, JSON.stringify(body));
        }
    });
});

test('a create on such data writes the fields of the open form only, with an id of its own', async () => {
    await withPeople({ files: { 'confirm.html': page('{_sys.form.title}|{_sys.form.status}' + form(POSTS + '?_confirm=1', '<button>ok</button>')) } }, async ({ a, b, admin, post, get, records }) => {
        const other = await get('B1');
        await post(a, { id: other.id, title: 'C1', status: 'paid', approved: 'on', open: 'on', 'meta[a]': '1', 'meta.b': '2' });
        const { _created_at, _updated_at, _created_by, id, ...r } = await get('C1');
        assert.deepStrictEqual(r, { title: 'C1', meta: { a: '1' } });
        assert.notStrictEqual(id, other.id);
        assert.strictEqual((await get('B1')).id, other.id);
        await post(admin, { id: 'chosen', title: 'C2', status: 'paid' });
        assert.deepStrictEqual((({ id: i, status }) => [i, status])(await get('C2')), ['chosen', 'paid']);

        // The confirmation page: whoever saves it, and what was sent is limited in the same way
        const input = { title: 'C3', status: 'paid', '_created_by.member': other._created_by.member, 'data-t-confirm': '/confirm.html' };
        assert.strictEqual((await post(a, input)).page, '/confirm.html');
        assert.strictEqual((await seen(a, '/confirm.html')).body, 'C3|');
        assert.strictEqual((await b.post(POSTS + '?_confirm=1', {}, { from: '/confirm.html', ts: false })).page, '/confirm.html');
        assert.strictEqual(await get('C3'), undefined);
        assert.strictEqual((await a.post(POSTS + '?_confirm=1', { _created_by: 'x' }, { from: '/confirm.html', ts: false })).location, '/thanks.html');
        const saved = await get('C3');
        assert.deepStrictEqual([saved.status, saved._created_by], [undefined, { member: _created_by.member, _created_at: saved._created_at }]);
        assert.strictEqual((await records('posts')).filter(x => x.title === 'C3').length, 1);
    });
});

test('a record that changes hands between the check and the write stays as it is', async () => {
    await withPeople({}, async ({ a, edit, drop, get }) => {
        const { find } = db;
        const mine = await get('A1'), other = await get('B1');
        const during = async (send, change) => {
            let done = false;
            db.find = async (entity, filters, options) => {
                const result = await find(entity, filters, options);
                if (options && options.creator && !done) { done = true; await change(); }
                return result;
            };
            try { return await send(); } finally { db.find = find; assert.ok(done); }
        };
        // Deleted, and made again by somebody else under the same id
        const { id: _, ...theirs } = other;
        for (const send of [() => edit(a, { id: mine.id, title: 'stolen' }), () => drop(a, `id=${mine.id}`)]) {
            await db.save('posts', mine.id, (({ id, ...r }) => r)(mine));
            assert.strictEqual((await during(send, () => db.save('posts', mine.id, theirs))).query.error, NOT_OWN);
            const [now] = await find('posts', { id: mine.id });
            assert.deepStrictEqual([now.title, now._created_by], ['B1', other._created_by]);
        }
        // Deleted: not made again
        await db.save('posts', mine.id, (({ id, ...r }) => r)(mine));
        assert.strictEqual((await during(() => edit(a, { id: mine.id, title: 'back' }), () => db.remove('posts', { id: mine.id }))).query.error, NOT_OWN);
        assert.deepStrictEqual(await find('posts', { id: mine.id }), []);
        // What the administrator changed meanwhile stays
        await db.save('posts', mine.id, (({ id, ...r }) => r)(mine));
        await during(() => edit(a, { id: mine.id, title: 'both' }), () => db.save('posts', mine.id, { ...(({ id, ...r }) => r)(mine), status: 'paid' }));
        assert.deepStrictEqual((({ title, status, _created_by }) => [title, status, _created_by])(await get('both')), ['both', 'paid', mine._created_by]);
    });
});

test('_mine and _created_by on the pages', async () => {
    const files = {
        'by.html': list('posts.json', '{r._created_by}{r._created_by.member}{r | json}'),
        'admin.html': page('<i data-t-list="r">{r | json}</i>', { head: '<meta name="bracify-access" content="admin">' + source('posts.json') }),
        'fields.html': list('posts.json?_fields=title', '{r | json}'), 'fields-mine.html': list('posts.json?_fields=title,_mine,_created_by&_sort=title', '{r | json}'),
        ...Object.fromEntries(Object.entries({
            no: '_mine=false', ne: '_mine:ne=false', one: '_mine=1', twice: '_mine=true&_mine=true', empty: '_mine=', part: '_mine.x=true', by: '_created_by.member={?m}', byne: '_created_by:ne=x', bybr: '_created_by[member]={?m}', find: '_q={?m}', findin: '_q={?m}&_q_in=_created_by', findmine: '_q=true&_q_in=_mine'
        }).map(([k, q]) => [`q-${k}.html`, list('posts.json?' + q)])),
        'sort.html': list('posts.json?_sort=_created_by.member&_order=desc', '{r.id}'), 'plain.html': list('posts.json', '{r.id}')
    };
    await withPeople({ files }, async ({ a, b, admin, visitor, get }) => {
        const mine = await get('A1'), m = mine._created_by.member;
        const flags = (body) => Array.from(body.matchAll(/:(\w+):(true|false)\]/g), x => `${x[1]}${x[2] === 'true' ? '+' : ''}`).join(' ');
        const all = '/all.html';
        assert.deepStrictEqual(await Promise.all([a, b, admin, visitor].map(async w => flags((await seen(w, all)).body))), ['A1+ B1 X1', 'A1 B1+ X1', 'A1 B1 X1', 'A1 B1 X1']);
        assert.deepStrictEqual(await Promise.all([a, b, admin, visitor].map(async w => (await seen(w, '/mine.html')).body)), [`[${mine.id}:A1:true]1`, `[${(await get('B1')).id}:B1:true]1`, '0', '0']);
        assert.deepStrictEqual(await Promise.all([a, b, visitor].map(async w => (await w.go(`/one.html?id=${mine.id}`)).status)), [200, 404, 404]);
        for (const who of [a, b, admin, visitor]) for (const name of ['all', 'by', 'admin', 'fields-mine', 'mine', 'sort']) {
            const { text } = await who.go(`/${name}.html`);
            assert.ok((who === a || !text.includes(m)) && !text.includes('_created_by":'), name); // (_sys.user has one's own id)
        }
        for (const name of Object.keys(files).filter(f => f.startsWith('q-'))) assert.strictEqual((await seen(a, `/${name}?m=${m}`)).body, '0', name);
        assert.strictEqual((await seen(a, '/sort.html')).body, (await seen(a, '/plain.html')).body);
        // ({ } of a value are written as \{ \}, and a list adds _index)
        const parts = async (url) => (await seen(a, url)).body.replace(/\\/g, '').match(/\{[^}]*\}/g).map(t => JSON.parse(t)).map(({ id, _index, ...r }) => r);
        assert.ok((await parts('/fields.html')).every(r => Object.keys(r).join() === 'title'));
        assert.deepStrictEqual(await parts('/fields-mine.html'), [{ title: 'A1', _mine: true }, { title: 'B1', _mine: false }, { title: 'X1', _mine: false }]);
    });
});

const RESERVE = '/_sys/data/res.json';
const readFiles = (level, more = {}) => ({
    'r-form.html': page(form(RESERVE, '<input name="title"><input name="date">', `data-t-access="user" data-t-read="${level}"`) + form(RESERVE + '?_method=DELETE', '', 'data-t-access="owner"')),
    'r.html': list('res.json?_sort=title'), 'r-page.html': list('res.json?_sort=title&_limit=9&_offset=1'), 'r-one.html': page('ONE', { head: source('res.json?id={?id}', 'r', 'data-t-required') }),
    'r-find.html': list('res.json?_q=secret'), 'r-count.html': page('{r._total}', { head: source('res.json') }), 'r-only.html': list('res.json?date={?d}'),
    'rel.html': page('<i data-t-list="p">[{p.res.title}]</i>', { head: source('res.json', 'res') + source('links.json', 'p') }),
    'r-admin.html': page('{r._total}', { head: '<meta name="bracify-access" content="admin">' + source('res.json') }), '404.html': page('NONE {r._total}', { head: source('res.json') }), ...more
});
const makeReservations = async ({ a, b, admin }) => {
    for (const [who, title] of [[a, 'a1'], [a, 'a2 secret'], [b, 'b1 secret'], [admin, 'x1']]) await who.post(RESERVE, { title, date: title.slice(0, 2) }, { from: '/r-form.html' });
};

test('data-t-read="owner": every page, count, search and relation has only the own records', async () => {
    await withPeople({ files: readFiles('owner') }, async (site) => {
        const { a, b, admin, visitor, records } = site;
        await makeReservations(site);
        const all = await records('res'), of = (t) => all.find(r => r.title.startsWith(t));
        await db.save('links', '1', { res_id: of('a1').id });
        await db.save('links', '2', { res_id: of('b1').id });
        const titles = async (who, url) => (await seen(who, url)).body.replace(/\[[^:\]]*:([^:]*):(true|false)\]/g, (x, t, mine) => `${t}${mine === 'true' ? '+' : ''},`);
        const table = {
            '/r.html': ['a1+,a2 secret+,2', 'b1 secret+,1', 'a1,a2 secret,b1 secret,x1,4', '0'], '/r-page.html': ['a2 secret+,2', '1', 'a2 secret,b1 secret,x1,4', '0'], '/r-find.html': ['a2 secret+,1', 'b1 secret+,1', 'a2 secret,b1 secret,2', '0'],
            '/r-count.html': ['2', '1', '4', '0'], '/r-only.html?d=b1': ['0', 'b1 secret+,1', 'b1 secret,1', '0'], '/nothing.html': ['NONE 2', 'NONE 1', 'NONE 4', 'NONE 0']
        };
        for (const [url, expected] of Object.entries(table)) assert.deepStrictEqual([await titles(a, url), await titles(b, url), await titles(admin, url), await titles(visitor, url)], expected, url);
        // Neither on the page nor in its data
        const relation = async (who) => { const r = await seen(who, '/rel.html'); return [r.body, r.text.includes('"title":"a1"'), r.text.includes('b1 secret')]; };
        assert.deepStrictEqual([await relation(a), await relation(visitor), await relation(admin)], [['[a1][]', true, false], ['[][]', false, false], ['[a1][b1 secret]', true, true]]);
        assert.strictEqual((await seen(admin, '/r-admin.html')).body, '4');
        for (const [who, id, status] of [[a, of('a1').id, 200], [a, of('b1').id, 404], [a, 'none', 404], [visitor, of('a1').id, 404], [admin, of('b1').id, 200]]) assert.strictEqual((await who.go(`/r-one.html?id=${id}`)).status, status);
        // A member whose login ended sees nothing any more
        await a.post('/_sys/auth/logout', {});
        assert.strictEqual(await titles(a, '/r.html'), '0');
    });
});

test('data-t-read: admin, unusable and different values, and where it is written', async () => {
    const people = async (files, expected, message) => withPeople({ records: false, files: { ...readFiles('owner', files) } }, async (site) => {
        await makeReservations(site);
        assert.deepStrictEqual(await Promise.all([site.a, site.visitor, site.admin].map(async w => (await seen(w, '/r-count.html')).body)), expected, message);
    });
    const plain = readFiles('')['r-form.html'].replace(' data-t-read=""', '');
    for (const value of ['admin', '', 'members', 'owner, admin']) await people({ 'r-form.html': readFiles(value)['r-form.html'] }, ['0', '0', '4'], value);
    await people({ 'other.html': page('x', { head: source('res.json', 'x', 'data-t-read="admin"') }) }, ['0', '0', '4'], 'different');
    await people({ 'r-form.html': plain }, ['4', '4', '4'], 'not written');
    const link = '<link data-t-source="x" href="/_sys/data/res.json" data-t-read=" Owner ">';
    for (const [name, html] of Object.entries({
        'x.htm': link, '.hidden/x.html': link, '_parts/unused.html': `<div data-t-content></div>${link}`, 'search.html': '<form action="/_sys/data/res.json" data-t-read="owner"><input name="q"></form>'
    })) await people({ 'r-form.html': plain, [name]: html }, ['2', '0', '4'], name);
    await people({ 'r-form.html': plain, 'x.html': '<div data-t-read="owner">x</div>' }, ['4', '4', '4'], 'no data there');
});

test('the declaration is taken away and put back: the creator is neither shown nor changed meanwhile', async () => {
    const without = { 'forms.html': page(form(POSTS, '<input name="title">', 'data-t-access="public"') + form(PUT, '<input name="id"><input name="title">', 'data-t-access="public"') + form(DELETE, '', 'data-t-access="public"')) };
    const files = { 'by.html': list('posts.json?_created_by.member={?m}'), 'ne.html': list('posts.json?_created_by.member:gt=0'), 'quoted.html': list('posts.json?%22_created_by%22.member={?m}'), 'sorted.html': list('posts.json?_sort=_created_by.member', '{r.id}'), 'find.html': list('posts.json?_q={?m}'), 'json.html': list('posts.json', '{r | json}') };
    await withPeople({ files }, async ({ dir, server, a, b, admin, edit, drop, post, get }) => {
        const mine = await get('A1'), other = await get('B1'), m = mine._created_by.member;
        const declare = async (html) => { fs.writeFileSync(path.join(dir, 'forms.html'), html); server.fileChanged(null); };
        await declare(without['forms.html']);
        for (const name of ['by', 'ne', 'quoted', 'find']) assert.strictEqual((await seen(b, `/${name}.html?m=${m}`)).body, '0', name);
        assert.ok(!(await b.go('/json.html')).text.includes(m));
        const order = (await seen(b, '/sorted.html')).body;
        assert.ok(order.endsWith('3'));
        for (const who of [admin, b]) for (const fields of [{ _created_by: 'x' }, { '_created_by.member': other._created_by.member }, { '_created_by.member': 'x', '_created_by._created_at': mine._created_at, 'data-t-fields': '_created_by' }]) {
            assert.strictEqual((await edit(who, { id: mine.id, title: 'A1', ...fields })).location, '/thanks.html');
            assert.deepStrictEqual((await get('A1'))._created_by, mine._created_by);
        }
        await drop(b, `_created_by.member=${m}`);
        assert.ok(await get('A1'));
        // On other data the name is a field like any other, but never a creator
        await post(b, { title: 'mine?', '_created_by.member': m, '_created_by._created_at': 'x', _mine: 'yes' });
        assert.deepStrictEqual((({ _created_by, _mine }) => [_created_by, _mine])(await get('mine?')), [{ member: m }, 'yes']);
        assert.match((await seen(b, `/by.html?m=${m}`)).body, /:mine\?:yes\]1$/);
        await declare(FORMS);
        assert.strictEqual((await edit(a, { id: (await get('mine?')).id, title: 'no' })).query.error, NOT_OWN);
        assert.strictEqual((await edit(a, { id: mine.id, title: 'again' })).location, '/thanks.html');
        assert.strictEqual((await seen(a, '/mine.html')).body, `[${mine.id}:again:true]1`);
    });
});

test('public update and delete forms do not open, owner on a create form neither', async () => {
    const files = { 'open.html': page(form(PUT, '<input name="id"><input name="title">', 'data-t-access="public"') + form(DELETE, '', 'data-t-access="public"')), 'made.html': page(form('/_sys/data/made.json', '<input name="v">', 'data-t-access="owner"')) };
    await withPeople({ files }, async ({ a, visitor, edit, drop, get, logs }) => {
        const other = await get('B1');
        assert.strictEqual((await edit(visitor, { id: other.id, title: 'x' })).query.error, LOGIN);
        assert.strictEqual((await drop(visitor, 'title=B1')).query.error, LOGIN);
        assert.strictEqual((await edit(a, { id: other.id, title: 'x' })).query.error, NOT_OWN);
        assert.match((await a.post('/_sys/data/made.json', { v: '1' }, { from: '/made.html' })).query.error, /管理者/);
        assert.ok(logs.some(l => /"public" does not open PUT and DELETE of "posts"/.test(l)) && logs.some(l => /data-t-access="owner" opens updates and deletes only/.test(l)));
    });
});

test('spam protection and the order of the checks', async () => {
    await withPeople({}, async ({ a, edit, get }) => {
        const mine = await get('A1');
        for (const id of [mine.id, 'none']) assert.match((await edit(a, { id, title: 'x' }, { ts: false })).query.error, /読み込み直して/, id);
        assert.strictEqual((await edit(a, { id: mine.id, title: 'x', 'data-t-hp': 'bot' })).location, '/thanks.html');
        assert.ok(await get('A1'), 'the honeypot saves nothing');
        assert.strictEqual((await edit(a, { id: mine.id, title: 'far too long for it' })).query.error.includes(NOT_OWN), false);
        assert.strictEqual((await edit(a, { id: 'none', title: 'far too long for it' })).query.error, NOT_OWN);
        assert.match((await edit(a, { title: 'x' })).query.error, /ID/);
    });
});

test('the preview: without a login nothing is held back, with one it is like the published site', async () => {
    await withPeople({ dev: true, files: { ...readFiles('owner'), 'only.html': page(form('/_sys/data/only.json?_method=PUT', '<input name="id"><input name="v">') + source('only.json', 'o', 'data-t-read="owner"')) } }, async (site) => {
        const { a, b, visitor, edit, drop, get, logs, records } = site;
        await makeReservations(site);
        assert.deepStrictEqual(await Promise.all([a, b, visitor].map(async w => (await seen(w, '/r-count.html')).body)), ['2', '1', '4']);
        assert.strictEqual((await seen(visitor, '/mine.html')).body, '0');
        assert.ok(!(await seen(visitor, '/all.html')).body.includes('true'));
        assert.ok(logs.some(l => /every record of "res" is shown without login in dev mode/.test(l)));
        const other = await get('B1'), none = await get('X1');
        assert.strictEqual((await edit(a, { id: other.id, title: 'x' })).query.error, NOT_OWN);
        assert.strictEqual((await drop(a, `id=${none.id}`)).query.error, NOT_OWN);
        await db.save('only', '1', { v: 'old' });
        assert.notStrictEqual((await a.post('/_sys/data/only.json?_method=PUT', { id: '1', v: 'new' }, { from: '/only.html' })).query.error, undefined);
        assert.strictEqual((await records('only'))[0].v, 'old');
        assert.strictEqual((await edit(visitor, { id: other.id, title: 'by hand' })).location, '/thanks.html');
        assert.deepStrictEqual((await get('by hand'))._created_by, other._created_by);
        assert.strictEqual((await edit(visitor, { id: 'none', title: 'x' })).query.error, NOT_OWN);
        assert.strictEqual((await drop(visitor, `id=${none.id}`)).location, '/thanks.html');
        assert.strictEqual(await get('X1'), undefined);
        assert.ok(logs.some(l => /PUT to "posts" without login is accepted in dev mode/.test(l)));
    });
});

test('files: the member of the record and the administrator, also those that were public before', async () => {
    const upload = (entity, attrs) => form(`/_sys/data/${entity}.json`, '<input name="title"><input type="file" name="photo">', `enctype="multipart/form-data" ${attrs}`);
    const put = (entity) => form(`/_sys/data/${entity}.json?_method=PUT`, '<input name="id"><input name="title"><input type="file" name="photo">', 'enctype="multipart/form-data" data-t-access="owner"');
    const files = {
        'up.html': page(upload('pics', 'data-t-access="user"') + put('pics') + upload('priv', 'data-t-access="user" data-t-read="owner"') + upload('adm', 'data-t-access="user" data-t-read="admin"') + upload('old', 'data-t-access="user"'))
    };
    await withPeople({ files }, async ({ base, dir, server, a, b, admin, visitor, records }) => {
        const send = async (who, url, title, more = {}) => {
            const ts = new JSDOM((await who.go('/up.html')).text).window.document.querySelector('[name="data-t-ts"]').value;
            const body = new FormData();
            for (const [k, v] of Object.entries({ 'data-t-ts': ts, title, ...more })) body.append(k, v);
            body.append('photo', new Blob([PNG]), 'p.png');
            return who.go(url, { method: 'POST', body, headers: { Referer: base + '/up.html' } });
        };
        const urlOf = async (entity, title) => (await records(entity)).find(r => r.title === title).photo.url;
        const open = (url) => Promise.all([a, b, visitor, admin].map(async w => { const r = await w.go(url); return r.status === 200 ? r.headers.get('cache-control') : r.status; }));
        const kept = 'private, no-store';
        for (const entity of ['pics', 'priv', 'adm', 'old']) { await send(a, `/_sys/data/${entity}.json`, 'a'); await send(admin, `/_sys/data/${entity}.json`, 'x'); }
        assert.deepStrictEqual(await open(await urlOf('pics', 'a')), [kept, 404, 404, kept]);
        assert.deepStrictEqual(await open(await urlOf('pics', 'x')), ['no-cache', 'no-cache', 'no-cache', 'no-cache']);
        assert.deepStrictEqual(await open(await urlOf('priv', 'a')), [kept, 404, 404, kept]);
        assert.deepStrictEqual(await open(await urlOf('priv', 'x')), [404, 404, 404, kept]);
        assert.deepStrictEqual(await open(await urlOf('adm', 'a')), [404, 404, 404, kept]);
        assert.deepStrictEqual(await open(await urlOf('adm', 'x')), [404, 404, 404, kept]);
        assert.deepStrictEqual(await open(await urlOf('old', 'a')), [404, 404, 404, kept], 'no declaration: as before');

        // Another one's file is not one's own by writing its address into a record
        const target = (await records('pics')).find(r => r.title === 'a'), before = target.photo.url;
        await send(b, '/_sys/data/pics.json', 'b');
        const own = (await records('pics')).find(r => r.title === 'b');
        await b.post('/_sys/data/pics.json?_method=PUT', { id: own.id, 'photo.url': before, title: 'b' }, { from: '/up.html' });
        assert.deepStrictEqual((await open(before))[1], 404);
        assert.strictEqual((await send(b, '/_sys/data/pics.json?_method=PUT', 'x', { id: target.id })).text, JSON.stringify({ error: NOT_OWN }));
        assert.deepStrictEqual(await open(before), [kept, 404, 404, kept]);
        const count = () => fs.readdirSync(path.join(dir, '_sys/uploads')).length;
        const n = count();
        await send(a, '/_sys/data/pics.json?_method=PUT', 'a', { id: target.id });
        assert.deepStrictEqual([count(), await open(before)], [n, [404, 404, 404, 404]], 'the file that was replaced is gone');

        // The forms cannot be read: the administrator only
        const scan = server.getWriteSchema;
        server.getWriteSchema = async () => { throw new Error('x'); };
        assert.deepStrictEqual(await open(await urlOf('pics', 'x')), [404, 404, 404, kept]);
        server.getWriteSchema = scan;
    });
});

test('the forms cannot be read, or a folder cannot: closed', async () => {
    await withPeople({ files: readFiles('owner') }, async (site) => {
        const { server, a, admin, edit, get } = site;
        await makeReservations(site);
        const mine = await get('A1'), scan = server.getWriteSchema;
        server.getWriteSchema = async () => { throw new Error('x'); };
        for (const who of [a, admin]) assert.strictEqual((await seen(who, '/r-count.html')).body, '0');
        assert.ok((await edit(a, { id: mine.id, title: 'x' })).query.error);
        await edit(admin, { id: mine.id, title: 'A1b' });
        await edit(admin, { id: mine.id, title: 'A1b', '_created_by.member': 'x' });
        server.getWriteSchema = scan;
        assert.deepStrictEqual((await get('A1b'))._created_by, mine._created_by);

        const schema = await server.getWriteSchema();
        const other = async () => Promise.all([a, admin].map(async w => (await seen(w, '/all.html')).body.replace(/.*\]/, '')));
        schema.hasUnreadFolder = true;
        assert.deepStrictEqual(await other(), ['0', '3']);
        assert.strictEqual((await seen(a, '/r-count.html')).body, '2', 'data with a declaration of its own is as declared');
    });
    // A site without members and without data-t-read is as before
    await withSite({ members: '', files: { 'p.html': page('{r._total}', { head: source('things.json') }) } }, async ({ server, browser }) => {
        await db.save('things', '1', { v: 1 });
        (await server.getWriteSchema()).hasUnreadFolder = true;
        assert.strictEqual((await seen(browser(), '/p.html')).body, '1');
    });
});

test('a folder that cannot be read is told in the log, on a site with members or data-t-read only', async (t) => {
    const readdir = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', function (dir, ...rest) { if (path.basename(String(dir)) === 'closed') throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return readdir.call(this, dir, ...rest); });
    const closed = { 'p.html': page('x', { head: source('things.json') }), 'closed/x.html': page('x') };
    for (const [members, files, count] of [['', closed, 0], ['open', closed, 1], ['', { ...closed, 'r.html': page('x', { head: source('other.json').replace('>', ' data-t-read="admin">') }) }, 1]]) {
        await withSite({ members, files }, async ({ server, logs, browser }) => {
            for (let i = 0; i < 2; i++) { await browser().go('/p.html'); server.fileChanged(null); }
            await server.getWriteSchema();
            assert.strictEqual(logs.filter(l => l.includes('may hold a data-t-read')).length, count);
        });
    }
});

test('a database that cannot tell the creator gives a visitor nothing and takes nothing', async () => {
    await withPeople({ files: readFiles('owner') }, async (site) => {
        const { a, admin, post, edit, get, records } = site;
        await makeReservations(site);
        const mine = await get('A1');
        const manager = Object.getPrototypeOf(await db.openProject(site.dir).then(async m => { await m.close(); return m; }));
        const real = manager.canTellCreator;
        manager.canTellCreator = () => false;
        try {
            assert.strictEqual((await seen(a, '/r-count.html')).body, '0');
            assert.strictEqual((await seen(a, '/mine.html')).body, '0');
            assert.strictEqual((await seen(admin, '/r-count.html')).body, '4');
            const { length } = await records('posts');
            for (const r of [await post(a, { title: 'no' }), await edit(a, { id: mine.id, title: 'no' })]) assert.ok(r.query.error);
            assert.deepStrictEqual([await get('no'), (await records('posts')).length], [undefined, length]);
        } finally { manager.canTellCreator = real; }
    });
});

test('one-record data: nobody made it', async () => {
    const files = { 'site.html': page(form('/_sys/data/site.json?_method=PUT', '<input name="name">', 'data-t-access="owner" data-t-read="owner"') + '{s.name}', { head: source('site.json', 's') }), '_sys/data/site.json': '{"name":"Shop"}' };
    await withPeople({ files }, async ({ a, admin, records }) => {
        assert.deepStrictEqual([(await seen(a, '/site.html')).body, (await seen(admin, '/site.html')).body], ['', 'Shop']);
        for (const fields of [{ name: 'x' }, { id: '__default__', name: 'x' }]) assert.strictEqual((await a.post('/_sys/data/site.json?_method=PUT', fields, { from: '/site.html' })).query.error, NOT_OWN);
        assert.strictEqual((await records('site'))[0].name, 'Shop');
    });
});

test('notifications: no creator in the webhook or a mail; the member gets the files of their own record', async () => {
    const calls = [];
    const files = {
        'n.html': page(form('/_sys/data/asks.json', '<input name="title"><input type="file" name="photo">', 'enctype="multipart/form-data" data-t-access="user" data-t-read="owner" data-t-notify')),
        'n-list.html': list('asks.json', '{r.photo.name}{r.pw}'), 'n-cond.html': list('asks.json?photo.name=p.png'), 'n-sort.html': list('asks.json?_sort=photo.name')
    };
    await withPeople({ files, settings: { webhookUrl: 'https://hooks.example.test/x' }, webhookFetch: async (url, init) => { calls.push(init.body); return { ok: true, status: 200, text: async () => '' }; } }, async ({ base, server, a, b, admin }) => {
        const ts = new JSDOM((await a.go('/n.html')).text).window.document.querySelector('[name="data-t-ts"]').value;
        const body = new FormData();
        for (const [k, v] of [['data-t-ts', ts], ['title', 'ask']]) body.append(k, v);
        body.append('photo', new Blob([PNG]), 'p.png');
        await a.go('/_sys/data/asks.json', { method: 'POST', body, headers: { Referer: base + '/n.html' } });
        await server.notifier.idle();
        assert.strictEqual(calls.length, 1);
        assert.deepStrictEqual(Object.keys(JSON.parse(calls[0]).record).sort(), ['_created_at', '_updated_at', 'id', 'received_at', 'title']);
        assert.deepStrictEqual(await Promise.all([a, b, admin].map(async w => (await seen(w, '/n-list.html')).body)), ['[p.png]1', '0', '[p.png]1']);
        assert.deepStrictEqual(await Promise.all([a, admin].map(async w => (await seen(w, '/n-cond.html')).body.replace(/.*\]/, ''))), ['0', '1']);
    });
});

test('the pages of the docs work as they are written', async () => {
    for (const lang of ['ja', 'en']) {
        const blocks = docsHtml(lang), at = blocks.findIndex(h => h.includes('posts.html'));
        const [posts, edit, reserve, mine] = blocks.slice(at, at + 4);
        await withSite({ lang, files: { 'posts.html': posts, 'post-edit.html': edit, 'book.html': page(reserve, { lang }), 'my-reservations.html': mine } }, async ({ browser, records }) => {
            const [a, b] = [browser(), browser()];
            await a.register();
            await b.register({ email: 'hana@example.com' });
            await a.post('/_sys/data/posts.json', { title: 'first', body: 'text' }, { from: '/posts.html' });
            const [{ id }] = await records('posts');
            const bodyOf = async (who, url) => new JSDOM((await who.go(url)).text).window.document.body.innerHTML;
            const shown = async (who) => /post-edit\.html\?id=/.test(await bodyOf(who, '/posts.html'));
            assert.deepStrictEqual([await shown(a), await shown(b), await shown(browser())], [true, false, false]);
            assert.match((await a.go(`/post-edit.html?id=${id}`)).text, /value="first"/);
            assert.strictEqual((await b.go(`/post-edit.html?id=${id}`)).status, 404);
            assert.strictEqual((await a.post(PUT, { id, title: 'second', body: 'text', 'data-t-redirect': '/posts.html' }, { from: `/post-edit.html?id=${id}` })).location, '/posts.html');
            assert.ok((await b.post(`${DELETE}&id=${id}`, {}, { from: '/posts.html' })).query.error);
            await a.post(`${DELETE}&id=${id}`, {}, { from: '/posts.html' });
            assert.strictEqual((await records('posts')).length, 0);
            await a.post('/_sys/data/reservations.json', { date: '2026-05-01' }, { from: '/book.html' });
            assert.deepStrictEqual(await Promise.all([a, b].map(async w => (await bodyOf(w, '/my-reservations.html')).includes('2026-05-01'))), [true, false]);
        });
    }
});

test('data without a declaration: the same answers, and no more questions to the database', async () => {
    const files = { 'forms.html': page(form(POSTS, '<input name="title">', 'data-t-access="user"') + form(PUT, '<input name="id"><input name="title">', 'data-t-access="public"') + form(DELETE, '', 'data-t-access="public"')) };
    await withPeople({ files }, async ({ a, visitor, edit, get }) => {
        const r = await get('A1');
        assert.deepStrictEqual(Object.keys(r).sort(), ['_created_at', '_updated_at', 'id', 'title']);
        const calls = [], { find, count } = db;
        db.find = (...args) => { calls.push('find'); return find(...args); };
        db.count = (...args) => { calls.push('count'); return count(...args); };
        try {
            await visitor.go('/all.html');
            assert.deepStrictEqual(calls.splice(0), ['find']);
            assert.strictEqual((await edit(visitor, { id: 'new', title: 'made', extra: 'kept' })).location, '/thanks.html');
            assert.deepStrictEqual(calls.splice(0), ['find']);
        } finally { Object.assign(db, { find, count }); }
        assert.strictEqual((await get('made')).extra, 'kept', 'an update still makes a missing record, with every field');
        await a.post(`${DELETE}&title=made`, {}, { from: '/forms.html' });
        assert.strictEqual(await get('made'), undefined);
    });
});

test('one request uses one scan: a declaration that changes meanwhile opens nothing', async () => {
    const plain = FORMS.replace(/ data-t-access="owner"/g, '');
    for (const dev of [false, true]) await withPeople({ dev, files: { 'plain.html': plain, 'confirm.html': page(form(POSTS + '?_confirm=1', '')) } }, async ({ dir, server, a, b, post, edit, drop, get }) => {
        const mine = await get('A1'), scan = server.getWriteSchema;
        const declared = await server.getWriteSchema();
        fs.writeFileSync(path.join(dir, 'forms.html'), plain);
        server.fileChanged(null);
        const without = await server.getWriteSchema();
        assert.deepStrictEqual([declared.ownerAccess.has('posts'), without.ownerAccess.has('posts')], [true, false]);
        // The first scan that a request asks for is order[0], any later one order[1]
        const during = async (order, send) => {
            const perRequest = new Map();
            const real = server.schemaOf;
            let asked = 0, first = null;
            server.schemaOf = function (req) { first = req; return real.call(this, req); };
            server.getWriteSchema = async () => {
                const n = perRequest.get(first) || 0;
                perRequest.set(first, n + 1);
                asked = Math.max(asked, n + 1);
                return order[Math.min(n, 1)];
            };
            try { return { r: await send(), asked }; } finally { delete server.schemaOf; server.getWriteSchema = scan; }
        };
        for (const order of [[declared, without], [without, declared]]) {
            for (const send of [() => edit(b, { id: mine.id, title: 'stolen' }), () => drop(b, `id=${mine.id}`)]) {
                const { r, asked } = await during(order, send);
                assert.ok(r.query.error || dev, 'refused');
                assert.strictEqual(asked, 1);
                if (order[0] === declared) {
                    assert.strictEqual(r.query.error, NOT_OWN);
                    assert.strictEqual((await get('A1')).id, mine.id);
                }
            }
            if (!(await get('A1'))) await db.save('posts', mine.id, (({ id, ...r }) => r)(mine));
            assert.strictEqual((await during(order, () => a.go('/all.html'))).asked, 1, 'a page');
        }
        await during([declared, without], () => post(a, { title: 'kept', 'data-t-confirm': '/confirm.html' }));
        assert.strictEqual((await during([declared, without], () => a.post(POSTS + '?_confirm=1', {}, { from: '/confirm.html', ts: false }))).asked, 1);
        assert.strictEqual((await get('kept'))._created_by.member, mine._created_by.member);
    });
});

test('the confirmation page: after a logout, by another member, and with forms that changed meanwhile', async () => {
    const files = {
        'confirm.html': page('{_sys.form.title}' + form(POSTS + '?_confirm=1', '')),
        'open.html': page(form('/_sys/data/notes.json', '<input name="title">', 'data-t-access="public"') + form('/_sys/data/notes.json?_method=PUT', '<input name="id"><input name="title">', 'data-t-access="owner"'))
    };
    await withPeople({ files }, async ({ dir, server, a, b, visitor, post, get, records }) => {
        const [first, second] = [(await get('A1'))._created_by.member, (await get('B1'))._created_by.member];
        const save = (who, entity = 'posts') => who.post(`/_sys/data/${entity}.json?_confirm=1`, {}, { from: '/confirm.html', ts: false });
        const input = (title, more = {}) => post(a, { title, 'data-t-confirm': '/confirm.html', ...more });
        await input('C1');
        await a.post('/_sys/auth/logout', {});
        assert.strictEqual((await save(a)).query.error, LOGIN);
        // The other member in the same browser, with the input of the first one still waiting
        await a.login({ email: 'hana@example.com' });
        assert.ok((await save(a)).query.error);
        assert.strictEqual(await get('C1'), undefined);
        await a.post('/_sys/auth/logout', {});
        await a.login();
        assert.strictEqual((await save(a)).location, '/thanks.html');
        assert.strictEqual((await get('C1'))._created_by.member, first);

        // Sent without a login to a form for everyone, saved after the login: it belongs to who saved it
        await visitor.post('/_sys/data/notes.json', { title: 'N1', 'data-t-confirm': '/confirm.html', 'data-t-redirect': '/thanks.html' }, { from: '/open.html' });
        await visitor.login({ email: 'hana@example.com' });
        assert.strictEqual((await save(visitor, 'notes')).location, '/thanks.html');
        assert.deepStrictEqual((await records('notes')).map(r => [r.title, r._created_by.member]), [['N1', second]]);

        // The field `body` leaves the form, and `status` comes into it: only what was sent and is still there is saved
        await input('C2', { body: 'text', status: 'paid' });
        fs.writeFileSync(path.join(dir, 'forms.html'), FORMS.replace('<input name="body">', '<input name="status">'));
        server.fileChanged(null);
        assert.strictEqual((await save(a)).location, '/thanks.html');
        const { id, _created_at, _updated_at, _created_by, ...saved } = await get('C2');
        assert.deepStrictEqual([saved, _created_by.member], [{ title: 'C2' }, first]);
        assert.ok(await get('B1') && b);

        // No form takes the input any more: nothing is saved, and the input stays for when one does again
        await input('C3');
        const count = (await records('posts')).length;
        fs.writeFileSync(path.join(dir, 'forms.html'), FORMS.replace(/ data-t-access="user"/g, ''));
        server.fileChanged(null);
        assert.ok((await save(a)).query.error);
        assert.strictEqual((await records('posts')).length, count);
        fs.writeFileSync(path.join(dir, 'forms.html'), FORMS);
        server.fileChanged(null);
        assert.strictEqual((await save(a)).location, '/thanks.html');
        assert.strictEqual((await get('C3'))._created_by.member, first);
    });
});

test('files: taking the file of another member by its address, HEAD and Range', async () => {
    const inputs = '<input name="title"><input type="file" name="photo"><input type="file" name="items.0.pic"><input type="file" name="items.1.pic">';
    const both = (entity) => form(`/_sys/data/${entity}.json`, inputs, 'enctype="multipart/form-data" data-t-access="user" data-t-read="owner"') + form(`/_sys/data/${entity}.json?_method=PUT`, '<input name="id">' + inputs, 'enctype="multipart/form-data" data-t-access="owner"');
    await withPeople({ files: { 'up.html': page(both('pics') + both('more')) } }, async ({ base, dir, a, b, admin, visitor, records }) => {
        const tsOf = async (who) => new JSDOM((await who.go('/up.html')).text).window.document.querySelector('[name="data-t-ts"]').value;
        const send = async (who, entity, fields) => {
            const body = new FormData();
            for (const [k, v] of Object.entries({ 'data-t-ts': await tsOf(who), title: 't' })) body.append(k, v);
            for (const name of fields) body.append(name, new Blob([PNG]), 'p.png');
            return who.go(`/_sys/data/${entity}.json`, { method: 'POST', body, headers: { Referer: base + '/up.html' } });
        };
        await send(a, 'pics', ['photo', 'items.0.pic']);
        const [theirs] = await records('pics'), values = [theirs.photo, theirs.items[0].pic];
        assert.ok(values.every(v => v.url));
        await send(b, 'pics', []);
        await send(b, 'more', []);
        const closed = async (label) => { for (const v of values) assert.deepStrictEqual([(await b.go(v.url)).status, (await a.go(v.url)).status], [404, 200], label); };
        for (const entity of ['pics', 'more']) {
            const own = (await records(entity)).find(r => r.id !== theirs.id);
            for (const v of values) for (const fields of [{ photo: v }, { photo: v.url }, { 'photo.url': v.url }, { title: v }, { items: [{ pic: v }] }, { items: [{}, { pic: v }] }, { 'items.0.pic': v }, { 'items.0.pic.url': v.url }]) {
                for (const [url, body] of [[`/_sys/data/${entity}.json?_method=PUT`, { id: own.id, ...fields }], [`/_sys/data/${entity}.json`, fields]]) {
                    await json(b, url, 'POST', { ...body, 'data-t-ts': await tsOf(b) });
                    await closed(`${url} ${JSON.stringify(fields)}`);
                }
            }
        }
        for (const v of values) for (const [who, status] of [[a, 200], [admin, 200], [b, 404], [visitor, 404]]) {
            const head = await who.go(v.url, { method: 'HEAD' }), part = await who.go(v.url, { headers: { Range: 'bytes=0-3' } });
            assert.deepStrictEqual([head.status, part.status], [status, status]);
            if (status === 404) for (const r of [head, part]) assert.deepStrictEqual([r.headers.get('content-type') === 'image/png', r.headers.get('content-range'), r.headers.get('content-length') === String(PNG.length), /no-store/.test(r.headers.get('cache-control'))], [false, null, false, true]);
        }
        assert.ok(fs.existsSync(path.join(dir, '_sys/uploads', values[0].url.split('/').pop())));
    });
});

test('files: nothing is read for a file that everyone may open', async () => {
    const files = { 'up.html': page(form('/_sys/data/pics.json', '<input name="title"><input type="file" name="photo">', 'enctype="multipart/form-data" data-t-access="user"') + form('/_sys/data/pics.json?_method=PUT', '<input name="id">', 'data-t-access="owner"')) };
    await withPeople({ files }, async ({ base, a, admin, records }) => {
        const body = new FormData();
        body.append('title', 'x');
        body.append('photo', new Blob([PNG]), 'p.png');
        await admin.go('/_sys/data/pics.json', { method: 'POST', body, headers: { Referer: base + '/up.html' } });
        const { url } = (await records('pics'))[0].photo, { find } = db;
        let asked = 0;
        db.find = (...args) => { asked++; return find(...args); };
        try { assert.strictEqual((await a.go(url)).status, 200); } finally { db.find = find; }
        assert.strictEqual(asked, 0);
    });
});

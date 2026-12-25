import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Password fields on pages: who gets them, conditions and sorting, deletes, and what happens when the forms cannot be read.
// Spec: docs/ja/data-api.md ("パスワードの項目"), docs/ja/security.md.
const require = createRequire(import.meta.url);
const { ADMIN, page, source, dom, stateOf, write, withSite } = require('../helpers/private.cjs');
const { csr } = require('../core/helpers.cjs');
const { fetchSource } = require('../../server/ssr-data.cjs');
const Bracify = require('../../lib/engine.cjs');
const enc = encodeURIComponent;

const form = (entity, inputs, query = '', attrs = '') => `<form method="POST" action="_sys/data/${entity}.json${query}" ${attrs}>${inputs}</form>`;
const pw = (name, attrs = '') => `<input type="password" name="${name}" ${attrs}>`;
const list = (query, head = '', attrs = '') => page('<ul><li data-t-list="r">{r.id}</li></ul><p id="total">{r._total}</p>', head + source('r', query, attrs));
const answer = (html) => { const d = dom(html); return [Array.from(d.querySelectorAll('li'), e => e.textContent).join(), d.querySelector('#total').textContent]; };

const USERS = [
    { id: '1', name: 'Ann', email: 'a@x', password: 'zeta', auth: { name: 'A', pw: 'k1' }, tags: ['t1'], n: 5 },
    { id: '2', name: 'Bob', email: 'b@x', password: 'alpha', auth: { name: 'B', pw: 'k2' }, tags: ['t2'], n: 3 },
    { id: '3', name: 'Cat', email: 'c@x', password: 123 }, { id: '4', name: 'Dan', email: 'd@x', password: 'a*b' }, { id: '5', name: 'Eve', email: 'e@x', password: { x: 1 } }
];
const DATA = {
    '_sys/data/users.json': USERS, '_sys/data/notified.json': USERS, '_sys/data/plain.json': [{ id: '1', PASSWORD: 'b', t: 'x' }, { id: '2', PASSWORD: 'a', t: 'y' }],
    'forms.html': page(form('users', '<input name="email">' + pw('password') + pw('auth[pw]')) + form('notified', pw('password') + '<input type="file" name="photo">', '', 'data-t-notify') + form('plain', '<input name="t">'))
};

// Conditions on users / what a page gets, and what an administrator's page gets
const CONDITIONS = [
    ['email=a@x&password=zeta', '1', '1'], ['auth.pw=k1&email=a@x', '1', '1'], ['email=c@x&password=123', '3', '3'], ['email=d@x&password=a*b', '4', '4'],
    ['email=a@x&password=no', '', ''], ['email=a@x&password=ZETA', '', ''], ['email=a@x&password=', '', '1'], ['email=a@x&password={?p}', '', '1'],
    ['password=zeta', '', '1'], ['email=&password=zeta', '', '1'], ['n:gt=0&password=zeta', '', '1'], ['n:gt=4&password=zeta', '1', '1'],
    ['email=a@x&password=z*', '', '1'], ['email=a@x&password:gt=a', '', '1'], ['email=a@x&password:ne=x', '', '1'], ['email=e@x&password:ne=x', '', '5'], ['email=d@x&password=a*', '', '4'],
    ['"password"=zeta&email=a@x', '', null], ['password[0]=zeta&email=a@x', '', null], ['PASSWORD=zeta&email=a@x', '', null], ['auth=k&email=a@x', '', null], ['auth.pw.x=k&email=a@x', '', null],
    ['email=a@x&password=zeta&password=zeta', '', null], ['email=a@x&password=zeta&password=', '', null], ['email=e@x&password=[object Object]', '', null],
    ['auth.name=A', '1', '1'], ['tags[0]=t1', '1', '1'], ['_q=ann&password=zeta', '1', '1'], ['_q=zeta', '', ''], ['_q=an&password=zeta', '', null], ['_limit=1&password=zeta', '', null],
    ['email=a@x&password=zeta&_limit=1&_offset=1', '', ''], ['email=a@x&password=zeta&_fields=name', '1', '1'], ['_q=ann&_fields=name&password=zeta', '1', '1'],
    ['_sort=password', '1,2,3,4,5', null], ['_sort="password"&_order=desc', '1,2,3,4,5', null], ['_sort=auth&_order=desc', '1,2,3,4,5', null], ['_sort=PassWord&_order=desc', '1,2,3,4,5', null],
    ['_sort=email&_order=desc', '5,4,3,2,1', '5,4,3,2,1']
];

test('conditions and sorting on password fields: a page, an administrator page, dev mode, a routed database', async () => {
    const files = { ...DATA };
    CONDITIONS.forEach(([q], i) => { files[`c${i}.html`] = list('users?' + q); files[`a${i}.html`] = list('users?' + q, ADMIN); files[`n${i}.html`] = list('notified?' + q, ADMIN); });
    for (const route of [false, true]) await withSite(files, { dev: true }, async ({ dir, ask, server, db }) => {
        if (route) {
            await server.setCurrentProjectPath(null);
            const project = await db.openProject(dir);
            await project.projectDB.saveConfig('db', ['users', 'notified'].map(e => ({ target_entity: e, engine: 'sqlite', option: { storage: path.join(dir, '_sys', 'other.db') } })));
            await project.close();
            await server.setCurrentProjectPath(dir);
            for (const e of ['users', 'notified']) for (const r of USERS) await db.save(e, r.id, structuredClone(r));
            assert.ok(fs.existsSync(path.join(dir, '_sys', 'other.db')));
        }
        for (const [i, [q, want, admin]] of CONDITIONS.entries()) {
            server.passwordLimiter.reset(require('../../server/auth.cjs').clientKey('127.0.0.1'));
            const total = (rows) => String(rows ? rows.split(',').length : 0);
            const r = await ask(`/c${i}.html`);
            const got = answer(r.body);
            assert.strictEqual(got[0], want, `${q}${route ? ' (routed)' : ''}`);
            if (!/_offset/.test(q)) assert.strictEqual(got[1], total(want), q + ' _total');
            assert.ok(!JSON.stringify(stateOf(r.body).data).match(/zeta|alpha|"k1"/), q);
            if (admin !== null) assert.strictEqual(answer((await ask(`/a${i}.html`)).body)[0], admin, q + ' (admin page)');
            if (/password/.test(q)) assert.strictEqual(answer((await ask(`/n${i}.html`)).body)[0], q.startsWith('auth') ? '1' : want === '1' && /auth/.test(q) ? '1' : want, q + ' (notifies)');
        }
    });
});

test('an entity without password fields keeps its conditions, whatever the names are', async () => {
    const files = { ...DATA, 'a.html': list('plain?PASSWORD=a'), 'b.html': list('plain?_sort=PASSWORD'), 'c.html': list('plain?"t"=x') };
    await withSite(files, { dev: true }, async ({ ask }) => {
        assert.deepStrictEqual(answer((await ask('/a.html')).body), ['2', '1']);
        assert.deepStrictEqual(answer((await ask('/b.html')).body), ['2,1', '2']);
    });
});

test('who gets a password field: only pages of the administrator, never an entity that notifies, never login.html', async () => {
    const body = '<p id="x">[{r.password}][{r.auth.pw}]</p><b data-t-if="r.password">if</b><i data-t-scope="r"><input name="password"></i>';
    const p = (entity, head = '') => page(body, head + source('r', entity + '?_fields=password,auth,name&_limit=1'));
    const files = {
        ...DATA, 'a.html': p('users'), 'admin.html': p('users', ADMIN), 'login.html': p('users', ADMIN), 'inbox.html': p('notified', ADMIN), '404.html': p('users'),
        '_parts/l.html': page('<main data-t-content="m"></main>', ADMIN + source('r', 'users?_limit=1')), 'layout.html': `<body data-t-include="_parts/l.html"><div data-t-content="m">${body}</div></body>`,
        '_parts/meta.html': ADMIN, 'late.html': page(body, source('r', 'users?_limit=1') + '<template></template>') .replace('<body>', '<body><div data-t-include="_parts/{?m}.html"></div>')
    };
    const has = (r) => /zeta|k1/.test(r.body);
    for (const dev of [true, false]) await withSite(files, { dev, admin: true }, async ({ ask, login, logs }) => {
        const cookie = await login();
        for (const headers of [{}, cookie]) {
            for (const url of ['/a.html', '/login.html', '/missing.html', '/late.html?m=meta']) {
                const r = await ask(url, { headers });
                if (r.status === 303) { assert.ok(!dev && url.startsWith('/late'), url); continue; }
                assert.ok(!has(r), `${url} ${dev}`);
                assert.strictEqual(dom(r.body).querySelector('#x').textContent, '[][]');
                assert.ok(!dom(r.body).querySelector('b'), 'data-t-if');
            }
            if (!dev && !headers.Cookie) continue;
            assert.ok(!(await ask('/inbox.html', { headers })).body.includes('zeta'), 'notifies');
            for (const url of ['/admin.html', '/layout.html']) assert.strictEqual(dom((await ask(url, { headers })).body).querySelector('#x').textContent, '[zeta][k1]', url);
        }
        assert.ok(!logs.join('\n').includes('zeta'));
    });
});

test('password fields are found in every form that writes the entity', async () => {
    const row = { id: '1', del: 'S', hash: 'S', out: 'S', slot: 'S', part: 'S', 'user[pw]': 'S', user: { pw: 'S', n: 'N' }, search: 'N' };
    const files = {
        '_sys/data/t.json': [row],
        'f.html': page(form('t', pw('del'), '?_method=DELETE&id={x}') + form('t', pw('hash'), '#top') + form('t', pw('user[pw]') + '<div data-t-include=".parts/{?p}.html"></div>', '', 'id="f"') + '<input form="f" type="password" name="out"><form action="x.html">' + pw('search') + '</form>'),
        '.parts/p.html': pw('part'),
        '_parts/slot.html': page(form('t', `<div data-t-content="f">${pw('slot')}</div>`)), 'slot.html': '<body data-t-include="_parts/slot.html"><div data-t-content="f"><input name="n"></div></body>',
        'a.html': page('{r.0.user.n}{r.0.search}', source('r', 't'))
    };
    await withSite(files, { dev: true }, async ({ ask, server }) => {
        assert.deepStrictEqual(stateOf((await ask('/a.html')).body).data.r, [{ id: '1', user: { n: 'N' }, search: 'N' }]);
        assert.deepStrictEqual((await server.getWriteSchema()).get('t').flatMap(f => f.secret).sort(), ['hash', 'user[pw]'], 'the layout itself and the "." names do not validate');
    });
});

test('an include with a path from the URL: the password inputs that reach a form through it count, whichever file has them', async () => {
    const id = (e) => form(e, '<input name="n">', '', `id="f${e}"`);
    const slot = '<div data-t-content="s"></div>', fill = (inner) => `<div data-t-content="s">${inner}</div>`;
    const files = {
        'a.html': page(id('a') + '<div data-t-include="pa/{?p}.html"></div>'), 'pa/x.html': pw('pin', 'form="fa"') + pw('free') + pw('n', 'form="other"'),
        'b.html': page(id('b') + '<div data-t-include="pb/first.html"></div>'), 'pb/first.html': '<div data-t-include="pb/{?p}.html"></div>', 'pb/x.html': '<div data-t-include="pb/in/y.html"></div>', 'pb/in/y.html': pw('pin', 'form="fb"'),
        'c.html': page(form('c', '<input name="n"><div data-t-include="pc/{?p}"></div>')), 'pc/x.htm': pw('pin'),
        'd.html': `<body data-t-include="pd/{?l}.html">${fill(pw('pin') + form('plain', pw('own')))}</body>`, 'pd/x.html': page(form('d', '<input name="n">' + slot)),
        'e.html': `<body data-t-include="pe/{?l}.html">${fill('<div data-t-include="pe/in/y.html"></div>')}</body>`, 'pe/x.html': '<body data-t-include="pe/base.html">' + fill(slot) + '</body>', 'pe/base.html': page(form('e', '<input name="n">' + slot)), 'pe/in/y.html': pw('pin'),
        'g.html': `<body data-t-include="pg/{?l}.html">${fill(pw('pin', 'form="fg"'))}</body>`, 'pg/x.html': page(id('g') + slot),
        'h.html': page('<div data-t-include="ph/{?p}.html"></div>' + pw('pin', 'form="fh"')), 'ph/x.html': id('h')
    };
    const entities = ['a', 'b', 'c', 'd', 'e', 'g', 'h'];
    for (const e of [...entities, 'plain']) { files[`_sys/data/${e}.json`] = [{ id: '1', n: 'N', pin: 'PIN', own: 'OWN', free: 'FREE' }]; files[`show-${e}.html`] = page('x', source('r', e)); }
    await withSite(files, { dev: false, admin: true }, async ({ ask, server }) => {
        for (const e of entities) assert.deepStrictEqual(stateOf((await ask(`/show-${e}.html`)).body).data.r, [{ id: '1', n: 'N', own: 'OWN', free: 'FREE' }], e);
        assert.deepStrictEqual(stateOf((await ask('/show-plain.html')).body).data.r, [{ id: '1', n: 'N', pin: 'PIN', free: 'FREE' }], 'only its own');
        // Only the names: what may be written and how it is checked stay as they are
        const schema = await server.getWriteSchema();
        for (const e of entities) assert.deepStrictEqual([...new Set(schema.get(e).flatMap(f => [...f.fields.keys()]))], ['n'], e);
        assert.deepStrictEqual(Array.from(schema.publicAccess.keys()), []);
    });
});

// The form of an .htm file gives names, and nothing else
const htm = async (files, open) => {
    const shown = { '_sys/data/a.json': [{ id: '1', n: 'N', pin: 'PIN' }], 'show.html': page('x', source('r', 'a')) };
    await withSite({ ...shown, ...files }, { dev: false, admin: true }, async ({ ask, server, post, record }) => {
        assert.match((await ask(open)).body, /name="pin"/);
        assert.deepStrictEqual(stateOf((await ask('/show.html')).body).data.r, [{ id: '1', n: 'N' }]);
        const schema = await server.getWriteSchema();
        assert.deepStrictEqual([schema.has('a'), schema.allForms.has('a'), schema.publicAccess.has('a')], [false, false, false]);
        await post('/_sys/data/a.json?_method=PUT&id=1', { n: 'New' });
        assert.strictEqual((await record('a')).n, 'N', 'opens no write');
    });
};
const HTM = form('a', '<input name="n">' + pw('pin'), '?_method=PUT', 'data-t-access="public" data-t-notify');

test('the password inputs of a form in an .htm file that an include with "{ }" reads count', () => htm({ 'p.html': page('<div data-t-include="_parts/{?p}"></div>'), '_parts/x.htm': HTM }, '/p.html?p=x.htm'));

test('the password inputs of a form in an .htm page count', () => htm({ 'x.htm': page(HTM) }, '/x.htm'));

test('an .htm page that uses a layout does not change what the forms of the layout open and check', async () => {
    const files = { 'x.htm': '<body data-t-include="lay.html"><p data-t-content="s">x</p></body>', 'lay.html': page(form('a', '<input name="n" required>', '', 'data-t-access="public"') + '<div data-t-content="s"></div>') };
    await withSite(files, { dev: false, admin: true }, async ({ server }) => {
        const schema = await server.getWriteSchema();
        assert.deepStrictEqual([schema.get('a').length, schema.publicAccess.get('a').has('POST')], [1, true]);
    });
});

test('a page with many forms: each control is looked at a fixed number of times, and the names of an entity are read once', async (t) => {
    const EngineServer = require('../../server/index.cjs'), ssrData = require('../../server/ssr-data.cjs');
    const row = (method) => `<div data-t-list="r"><form method="POST" action="_sys/data/users.json?id={r.id}&_method=${method}" data-t-access="public"><input name="name" value="{r.name}"><input type="password" name="password" required></form></div>`;
    const calls = [];
    for (const n of [10, 40]) await withSite({ 'reg.html': page(form('users', pw('password'))), 'rows.html': page(row('PUT'), source('r', 'users')), '_sys/data/users.json': Array.from({ length: n }, (_, i) => ({ id: String(i + 1), name: 'n' + i })) }, { dev: true }, async ({ ask }) => {
        await ask('/rows.html');
        const forms = t.mock.method(EngineServer.prototype, 'formOf'), names = t.mock.method(ssrData, 'fieldNamesOf');
        const d = dom((await ask('/rows.html')).body);
        assert.strictEqual(d.querySelectorAll('[name="password"]:not([required])').length, n);
        calls.push([forms.mock.callCount(), names.mock.callCount()]);
        forms.mock.restore(); names.mock.restore();
    });
    assert.ok(calls[1][0] <= calls[0][0] * 4 && calls[1][0] <= 40 * 10, `${calls[0][0]} -> ${calls[1][0]}`);
    assert.strictEqual(calls[1][1], calls[0][1], 'not once per form');
});

test('a line of the log stays one line, whatever a visitor or a file name puts into it', async () => {
    const files = { ...DATA, 'k.html': page('x', source('r', 'users?{?k}={?v}')), 'h.html': page('x', source('r', '{?h}')), 'i.html': page('<div data-t-include="{?p}"></div>') };
    await withSite(files, { dev: true }, async ({ ask, logs }) => {
        const bad = enc('x\n[Access] forged\r\u0085\u2028y');
        for (const url of [`/k.html?k=${bad}&v=1`, `/h.html?h=${bad}`, `/i.html?p=${enc('../')}${bad}`]) await ask(url);
        assert.ok(logs.some(l => l.includes('x\\u000a[Access] forged\\u000d\\u0085\\u2028y')));
        for (const l of logs.filter(x => x.includes('forged'))) assert.doesNotMatch(l, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    });
});

test('a password input named only "{ }" hides everything but the id and the times, with one warning', async () => {
    const files = { '_sys/data/t.json': [{ id: '1', a: 'S', b: 'S' }], 'f.html': page(form('t', pw('{f.name}'))), 'a.html': page('', source('r', 't')) };
    await withSite(files, { dev: true }, async ({ ask, server, logs }) => {
        for (let i = 0; i < 2; i++) { assert.deepStrictEqual(Object.keys(stateOf((await ask('/a.html')).body).data.r[0]), ['id']); server.invalidateWriteSchema(); }
        assert.strictEqual(logs.filter(l => l.includes('{f.name}')).length, 1);
    });
});

test('data-t-required: a condition that cannot be used is a missing page, like one that finds nothing', async () => {
    const files = { ...DATA, 'a.html': list('users?email={?e}&password={?p}', '', ' data-t-required') };
    await withSite(files, { dev: true }, async ({ ask }) => {
        assert.strictEqual((await ask('/a.html?e=a@x&p=zeta')).status, 200);
        const bodies = [];
        for (const q of ['e=a@x&p=no', 'e=a@x&p=', 'e=no&p=zeta', 'e=&p=zeta', '']) { const r = await ask('/a.html?' + q); assert.strictEqual(r.status, 404, q); bodies.push(r.body); }
        assert.strictEqual(new Set(bodies).size, 1);
    });
});

test('ten wrong passwords in 15 minutes: the right one finds nothing either; a right one does not reset the count', async () => {
    const files = { ...DATA, 'a.html': list('users?email={?e}&password={?p}'), '404.html': page('x', source('r', 'users?email={?e}&password={?p}')), 'must.html': list('users?email={?e}&password={?p}', '', ' data-t-required') };
    await withSite(files, { dev: true }, async ({ ask, logs, server }) => {
        const right = async () => answer((await ask('/a.html?e=a@x&p=zeta')).body)[0];
        for (let i = 0; i < 8; i++) { await ask('/a.html?e=a@x&p=wrong' + i); assert.strictEqual(await right(), '1', i); }
        for (let i = 0; i < 5; i++) { await ask('/a.html?e=nobody&p=x'); await ask('/a.html?e=&p=x'); await ask('/a.html?e=a@x&p='); } // not one record: not counted
        await ask('/must.html?e=a@x&p=wrong'); // the page and its 404.html ask the same: counted once
        assert.strictEqual(await right(), '1');
        const wrong = await ask('/a.html?e=a@x&p=zetb');
        const blocked = await ask('/a.html?e=a@x&p=zeta');
        assert.strictEqual(answer(blocked.body)[0], '');
        assert.strictEqual(blocked.body.replace(/zeta/g, 'zetb'), wrong.body, 'the same answer');
        assert.ok(!server.rateLimiter.isBlocked(require('../../server/auth.cjs').clientKey('127.0.0.1')), 'not the limit of the administrator login');
        assert.ok(!logs.filter(l => l.includes('SSR Fetch')).join('\n').match(/zeta|wrong|a@x/));
        assert.ok(logs.some(l => l.includes('SSR Fetch: users (email, password) ->')));
    });
});

test('requests at the same time cannot pass the limit together', async () => {
    const seen = [];
    await withSite({ ...DATA, 'a.html': list('users?email=a@x&password={?p}') }, { dev: true }, async ({ ask, server }) => {
        const limiter = server.passwordLimiter, record = limiter.recordFailure;
        limiter.recordFailure = (k) => { seen.push(k); return record.call(limiter, k); };
        await ask('/a.html');
        await Promise.all(Array.from({ length: 20 }, (_, i) => ask('/a.html?p=w' + i)));
        assert.strictEqual(seen.length, 10);
    });
});

// --- Values from the URL ---
test('a password never comes from the URL', async () => {
    const files = {
        ...DATA, 'new.html': page(form('users', '<input name="email">' + pw('password', 'required') + '<input type="hidden" name="auth.pw"><input name="data-t-shown">')),
        'search.html': page('<form action="search.html"><input name="password"><input name="q"></form>')
    };
    await withSite(files, { dev: true }, async ({ ask }) => {
        const q = `?email=e&password=set&auth.pw=set&q=q&data-t-shown=${enc('["password"]')}`;
        const d = dom((await ask('/new.html' + q)).body);
        assert.deepStrictEqual(Array.from(d.querySelectorAll('input'), i => [i.name, i.value]).filter(([n]) => ['email', 'password', 'auth.pw', 'data-t-shown'].includes(n)), [['email', 'e'], ['password', ''], ['auth.pw', '']]);
        assert.ok(d.querySelector('[name=password]').required, 'a new record needs it');
        assert.strictEqual(dom((await ask('/search.html' + q)).body).querySelector('[name=password]').value, 'set', 'a search form is not a form of the entity');
        const c = await csr(files['new.html'], { url: 'http://localhost/' + q });
        try { assert.deepStrictEqual(['email', 'password', 'data-t-shown'].map(n => c.document.querySelector(`[name="${n}"]`).value), ['e', '', '']); } finally { c.cleanup(); }
    });
});

// --- DELETE ---
test('DELETE by a form anyone may send follows the same rules', async () => {
    const open = (e, extra = '') => page(form(e, '', '?_method=DELETE&id=0', 'data-t-access="public"') + form(e, pw('password') + pw('auth.pw')) + extra);
    const cases = [
        ['email=a@x&password=zeta', [2, 3, 4, 5]], ['email=a@x&password=no', null], ['password=zeta', null], ['password:ne=x', null], ['password:gt=a', null], ['email=a@x&password=', null],
        ['email=a@x&password={?p}', null], ['email=d@x&password=a*', null], ['auth[pw]=k1&email=a@x', null], ['email=&password=zeta', null], ['PASSWORD=x&email=a@x', null], ['email=a@x&password=zeta&password=zeta', null],
        ['email=a@x&auth.pw=k1&password=zeta', [2, 3, 4, 5]], ['email=a@x', [2, 3, 4, 5]], ['n:gt=4&password=zeta', [2, 3, 4, 5]]
    ];
    const files = {};
    cases.forEach((c, i) => { files[`_sys/data/d${i}.json`] = USERS; files[`d${i}.html`] = open('d' + i); });
    await withSite({ ...files, 'done.html': page('done') }, { dev: false }, async ({ ask, post, db, server }) => {
        const ts = dom((await ask('/d0.html')).body).querySelector('[name=data-t-ts]').value;
        for (const [i, [q, left]] of cases.entries()) {
            server.sendLimiter = { hit: () => 'ok', peek: () => 'ok' };
            const r = await post(`/_sys/data/d${i}.json?_method=DELETE&${q.replace(/ /g, '+')}`, { 'data-t-ts': ts, 'data-t-redirect': '/done.html' });
            assert.deepStrictEqual([r.status, r.headers.get('location')], [302, '/done.html'], q);
            assert.deepStrictEqual((await db.find('d' + i, {})).map(x => Number(x.id)), left || [1, 2, 3, 4, 5], q);
        }
    });
    // The administrator (and a form that is not public, in dev mode) as before
    await withSite({ '_sys/data/users.json': USERS, 'f.html': DATA['forms.html'] }, { dev: true }, async ({ post, db }) => {
        await post('/_sys/data/users.json?_method=DELETE&password:gt=b', {});
        assert.deepStrictEqual((await db.find('users', {})).map(x => x.id), ['2', '3', '4']);
    });
});

// --- The forms cannot be read ---
const failing = (t, name, code, method = 'readFileSync') => {
    const real = fs[method];
    const mock = t.mock.method(fs, method, function (p, ...rest) {
        if (path.basename(String(p)) === name) throw Object.assign(new Error(code), { code, path: String(p) });
        return real.call(this, p, ...rest);
    });
    return () => mock.mock.restore();
};
const LOCKED = {
    'locked.html': page(form('users', pw('password'))), '_sys/data/users.json': USERS, 'a.html': page('[{r.0.name}]', source('r', 'users')), 'must.html': page('[{r.0.name}]', source('r', 'users', ' data-t-required')), 'other.html': page('other')
};

test('a form that cannot be read: no data, 500 with data-t-required, and right again without a restart', async (t) => {
    for (const code of ['EBUSY', 'EACCES']) await withSite(LOCKED, { dev: true }, async ({ ask, json, record, server }) => {
        const restore = failing(t, 'locked.html', code);
        server.invalidateWriteSchema();
        const r = await ask('/a.html');
        assert.deepStrictEqual([r.status, dom(r.body).body.textContent], [200, '[]']);
        assert.ok(!r.body.includes('zeta'));
        assert.strictEqual((await ask('/must.html')).status, 500);
        assert.strictEqual((await ask('/other.html')).status, 200);
        assert.strictEqual((await json('PUT', '/_sys/data/users.json?id=1', { password: '' })).status, 500);
        assert.strictEqual((await json('PUT', '/_sys/data/users.json?id=1', { auth: { pw: '' } })).status, 500);
        assert.deepStrictEqual(await record('users'), USERS[0]);
        assert.strictEqual((await json('PUT', '/_sys/data/users.json?id=1', { name: 'New', other: '' })).status, 302, 'nothing stored is emptied');
        restore();
        assert.strictEqual(dom((await ask('/must.html')).body).body.textContent, '[New]');
    });
});

test('the log says which file could not be read and why, once; the visitor does not see it', async (t) => {
    const files = { ...LOCKED, 'p.html': page(form('users', '<div data-t-include="_parts/p.html"></div>')), '_parts/p.html': pw('name') };
    for (const [name, line] of [['locked.html', 'locked.html: another program is using it (EBUSY)'], ['p.html', '_parts/p.html: another program is using it (EBUSY)']]) await withSite({ ...files, 'p.html': 'x', 'q.html': files['p.html'] }, { dev: true }, async ({ ask, server, logs }) => {
        const real = fs.readFileSync;
        const mock = t.mock.method(fs, 'readFileSync', function (p, ...rest) { if (path.basename(String(p)) === name && String(p).includes(name === 'p.html' ? '_parts' : '')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real.call(this, p, ...rest); });
        server.invalidateWriteSchema();
        const bodies = [(await ask('/a.html')).body, (await ask('/must.html')).body];
        mock.mock.restore();
        assert.strictEqual(logs.filter(l => l.includes(`could not be read (${line})`)).length, 1, logs.join('\n'));
        for (const b of bodies) assert.ok(!/EBUSY|another program/.test(b));
    });
});

test('a link that leads to itself counts as missing', { skip: process.platform === 'win32' }, async () => {
    await withSite({ ...LOCKED, 'loop.html': page(form('users', '<div data-t-include="_parts/loop.html"></div>')), '_parts/x.html': 'x' }, { dev: true }, async ({ dir, ask, server }) => {
        fs.symlinkSync('loop.html', path.join(dir, '_parts/loop.html'));
        server.invalidateWriteSchema();
        assert.strictEqual(dom((await ask('/must.html')).body).body.textContent, '[Ann]');
    });
});

test('a folder without permission is skipped with a warning; another error, or a part that cannot be read, is not', async (t) => {
    const files = { ...LOCKED, 'dir/x.html': 'x', '.cache/x.html': 'x', '.cache/y.html': page(form('users', pw('name'))), 'p.html': page(form('users', '<div data-t-include="_parts/p.html"></div>')), '_parts/p.html': pw('name') };
    const text = async (ask) => { const r = await ask('/must.html'); return r.status + dom(r.body).body.textContent.slice(0, 5); };
    for (const [name, code, method, expected] of [
        ['dir', 'EACCES', 'readdirSync', '200[]'], ['dir', 'EPERM', 'readdirSync', '200[]'], ['dir', 'EIO', 'readdirSync', null], ['p.html', 'EACCES', 'readFileSync', null],
        ['.cache', 'EIO', 'readdirSync', '200[]'], ['y.html', 'EBUSY', 'readFileSync', '200[]'], ['p.html', 'ENOENT', 'readFileSync', '200[Ann]'.slice(0, 8)]
    ]) await withSite(files, { dev: true }, async ({ ask, server, logs }) => {
        const restore = failing(t, name, code, method);
        server.invalidateWriteSchema();
        try {
            const got = await text(ask);
            if (expected === null) assert.ok(got.startsWith('500'), `${name} ${code}: ${got}`); else assert.ok(got.startsWith('200'), `${name} ${code}: ${got}`);
            assert.strictEqual(logs.some(l => l.includes('the folder dir cannot be read')), name === 'dir' && code !== 'EIO', `${name} ${code}`);
        } finally { restore(); }
    });
});

test('fetchSource without known forms reads nothing', async () => {
    const db = { find: async () => assert.fail('read'), count: async () => assert.fail('read') };
    const failedEntities = new Set();
    const r = await fetchSource('_sys/data/t.json', { db, failedEntities, hiddenFields: async () => ({ hide: [], files: [], secret: null }) });
    assert.deepStrictEqual([r.length, r._total, Array.from(failedEntities)], [0, 0, ['t']]);
});

// --- The page state ---
test('the page state is whole whatever the data and the page hold', async () => {
    const text = "A$'B$`C$&D$$E$1F</head></script>";
    const body = '<p id="o">{r.0.t}</p>';
    const files = {
        '_sys/data/t.json': [{ id: '1', t: text }],
        'a.html': page(body, source('r', 't')), 'b.html': page(body, '<meta name="description" content="{?q}">' + source('r', 't')), 'c.html': source('r', 't') + body, '404.html': page(body, source('r', 't'))
    };
    await withSite(files, { dev: true }, async ({ ask }) => {
        for (const url of ['/a.html', '/b.html?q=' + enc('x</head>y'), '/c.html', '/missing.html']) {
            const r = await ask(url), d = dom(r.body);
            assert.strictEqual(d.querySelectorAll('head > #__bracify_state__').length, 1, url);
            assert.strictEqual(JSON.parse(d.querySelector('#__bracify_state__').textContent).data.r[0].t, text, url);
            assert.strictEqual(d.body.textContent.trim(), text, url);
            if (url.startsWith('/b')) assert.strictEqual(d.querySelector('[name=description]').getAttribute('content'), 'x</head>y');
        }
    });
});

test('the browser shows a page the same way after it was filled on the server', async () => {
    await withSite({ ...DATA, 'a.html': page('<p id="x">{r.name}[{r.password}]</p>', source('r', 'users?_limit=1')) }, { dev: true }, async ({ ask }) => {
        const html = (await ask('/a.html')).body;
        const c = await csr(html, { url: 'http://localhost/a.html?password=x' });
        try { assert.strictEqual(c.document.querySelector('#x').textContent, 'Ann[]'); } finally { c.cleanup(); }
    });
});

test('matchCondition: the deletes of the driver take "*" as it is', () => {
    assert.strictEqual(Bracify.matchCondition({ a: 'abc' }, 'a', undefined, 'a*'), true);
    assert.strictEqual(Bracify.matchCondition({ a: 'abc' }, 'a', undefined, 'a*', false), false);
});

test('a password input added to a dot file while the server watches: the value is no longer handed over', async () => {
    const form = (name) => page(`<form method="POST" action="/_sys/data/w.json"><input name="name"><input type="password" name="${name}"></form>`);
    const files = { '.old/n.html': page('x'), 'v.html': page('<p>{r.name}{r.code}</p>', source('r', 'w')), 'f.html': form('other'), '_sys/data/w.json': [{ id: '1', name: 'A', code: 'SECRETV' }] };
    for (const file of ['.d.html', '.d.htm', '.new/n.html', '.old/n.html']) {
        await withSite(files, { dev: true, watch: true }, async ({ ask, dir }) => {
            assert.match((await ask('/v.html')).body, /SECRETV/);
            write(dir, { [file]: form('code') });
            let body;
            for (let i = 0; i < 100; i++) {
                body = (await ask('/v.html')).body;
                if (!body.includes('SECRETV')) break;
                await new Promise(r => setTimeout(r, 20));
            }
            assert.ok(!body.includes('SECRETV') && body.includes('<p>A'), file);
        });
    }
});

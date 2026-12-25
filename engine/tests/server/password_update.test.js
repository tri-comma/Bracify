import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Password fields in update forms, and in what is sent or shown after a form was sent (mail, webhook, refused input, confirmation).
// Spec: docs/ja/data-api.md ("パスワードの項目"), docs/ja/notify.md.
const require = createRequire(import.meta.url);
const { ADMIN, page, source, dom, fieldsOf, withSite } = require('../helpers/private.cjs');
const { withNotifyServer } = require('../helpers/notify.cjs');
const { csr } = require('../core/helpers.cjs');
const { scaffoldFiles } = require('../../server/schema-scanner.cjs');

const T = '_sys/data/t.json';
const EDIT = '<input name="name"><input type="password" name="password"><input type="password" name="user[pw]" value="{r.user.pw}"><input name="user.nick"><input type="password" name="暗証"><input type="hidden" name="token">';
const SHORT = '<input type="password" name="short" minlength="12">'; // the stored one is shorter: only an unchanged value that was not shown is not checked
const edit = (inputs, head = '', attrs = '') => page(`<form id="f" data-t-scope="r" method="POST" action="${T}?_method=PUT" ${attrs}><input type="hidden" name="id">${inputs}</form>`, head + source('r', 't?id={?id}&_limit=1'));
const NEW = page(`<form method="POST" action="${T}"><input type="password" name="token"><input type="password" name="password" required></form>`);
const STORED = { id: '1', name: 'Ann', password: 's1', user: { pw: 's2', nick: 'A' }, 暗証: 's3', token: 's4', short: 's5' };
const strip = ({ _created_at, _updated_at, ...r }) => r;

const update = async (files, change, expected, { url = '/edit.html?id=1', stored = STORED } = {}) => {
    await withSite({ 'new.html': NEW, [T]: [stored], ...files }, { dev: true }, async ({ submit, record }) => {
        const r = await submit(url, change);
        assert.strictEqual(r.status, 302, r.headers.get('location'));
        assert.deepStrictEqual(strip(await record('t')), expected);
    });
};

test('a form that does not show the passwords: empty and not sent keep them, a new value is saved', async () => {
    const files = { 'edit.html': edit(EDIT + SHORT) };
    await update(files, {}, STORED);
    await update(files, { name: 'New', 'user.nick': '' }, { ...STORED, name: 'New', user: { pw: 's2', nick: '' } });
    await update(files, { password: 'new', 'user[pw]': undefined }, { ...STORED, password: 'new' });
    await update(files, { password: undefined, 暗証: undefined, token: undefined, short: undefined }, STORED);
});

test('a page of the administrator shows them: emptied is emptied, unchanged stays', async () => {
    const files = { 'edit.html': edit(EDIT, ADMIN) };
    await update(files, {}, STORED);
    await update(files, { password: '', 暗証: '', token: '', 'user[pw]': '' }, { ...STORED, password: '', 暗証: '', token: '', user: { pw: '', nick: 'A' } });
});

test('data-t-shown: only the server writes it, with the fields that got a value', async () => {
    const outside = '<input form="f" type="password" name="out" value="{r.out}">';
    const mine = '<input type="hidden" name="data-t-shown" value="[&quot;name&quot;]">';
    const files = {
        'new.html': NEW, [T]: [{ ...STORED, out: 'x', pins: ['1', '2'], half: ['1'] }], 'edit.html': edit(EDIT + mine), 'admin.html': edit(EDIT + mine, ADMIN).replace('</form>', '</form>' + outside),
        'lists.html': edit('<input type="password" name="pins[]" value="{r.pins.0}"><input type="password" name="pins[]" value="{r.pins.1}"><input type="password" name="half[]" value="{r.half.0}"><input type="password" name="half[]" value="{r.half.1}">', ADMIN)
    };
    await withSite(files, { dev: true }, async ({ ask }) => {
        const shown = async (url) => { const all = Array.from(dom((await ask(url)).body).querySelectorAll('[name=data-t-shown]')); assert.ok(all.length < 2); return all.length ? JSON.parse(all[0].value).sort() : null; };
        assert.strictEqual(await shown('/edit.html?id=1'), null);
        assert.deepStrictEqual(await shown('/admin.html?id=1'), ['out', 'password', 'token', 'user.pw', '暗証'].sort());
        assert.strictEqual(await shown('/admin.html?id=none'), null);
        assert.deepStrictEqual(await shown('/lists.html?id=1'), ['pins']);
        assert.strictEqual(await shown('/new.html'), null);
    });
});

test('after hydration in the browser an untouched form keeps the passwords, also one with nothing but passwords', async () => {
    for (const [inputs, head] of [[EDIT + SHORT, ''], [EDIT, ADMIN], ['<input type="password" name="password">', ''], ['<input type="password" name="password">', ADMIN]]) {
        await withSite({ 'new.html': NEW, [T]: [STORED], 'edit.html': edit(inputs, head) }, { dev: true }, async ({ ask, post, record }) => {
            const c = await csr((await ask('/edit.html?id=1&password=set&token=set')).body, { url: 'http://localhost/edit.html?id=1&password=set&token=set' });
            let fields, action;
            try { const f = c.document.querySelector('form'); fields = fieldsOf(f); action = f.getAttribute('action'); } finally { c.cleanup(); }
            assert.strictEqual(fields.some(([n]) => n === 'data-t-shown'), !!head);
            assert.strictEqual((await post('/' + action, fields)).status, 302);
            assert.deepStrictEqual(strip(await record('t')), STORED);
        });
    }
});

test('required: not in an update form without a value; empty with nothing stored is refused', async () => {
    const inputs = '<input name="name" required><input type="password" name="password" required>';
    const files = { 'edit.html': edit(inputs), 'admin.html': edit(inputs, ADMIN), 'new.html': page(`<form method="POST" action="${T}">${inputs}</form><form method="POST" action="${T}?_method=DELETE&id=1">${inputs}</form>`), [T]: [{ id: '1', name: 'A', password: 's' }, { id: '2', name: 'B' }] };
    await withSite(files, { dev: true }, async ({ ask, submit, json, record }) => {
        const required = async (url) => Array.from(dom((await ask(url)).body).querySelectorAll('[name=name], [name=password]'), i => i.required);
        assert.deepStrictEqual(await required('/edit.html?id=1'), [true, false]);
        assert.deepStrictEqual(await required('/admin.html?id=1'), [true, true]);
        assert.deepStrictEqual(await required('/new.html'), [true, true, true, true]);
        assert.strictEqual((await submit('/edit.html?id=1')).status, 302);
        assert.strictEqual((await submit('/admin.html?id=1', { password: '' })).status, 303);
        assert.strictEqual((await record('t')).password, 's');
        for (const url of ['/edit.html?id=2', '/admin.html?id=2']) assert.match(decodeURIComponent((await submit(url)).headers.get('location')), /error=.*password/i, url);
        assert.strictEqual((await submit('/edit.html?id=2', { password: 'n' })).status, 302);
        assert.strictEqual((await record('t', '2')).password, 'n');
        const r = await json('PUT', '/' + T + '?id=1', { password: null });
        assert.deepStrictEqual([r.status, Object.keys(JSON.parse(r.body).errors)], [400, ['password']]);
    });
});

test('JSON: an empty string keeps, null empties; data-t-fields does not empty a password; nothing changed is not saved', async () => {
    await withSite({ 'new.html': NEW, [T]: [STORED] }, { dev: true }, async ({ json, record }) => {
        const put = (body) => json('PUT', '/' + T + '?id=1', body);
        const before = await record('t');
        await put({ password: '' });
        await put({ 'data-t-fields': 'password,token' });
        await put({ password: 's1' });
        assert.deepStrictEqual(await record('t'), before, '_updated_at too');
        await put({ token: null });
        assert.strictEqual((await record('t')).token, null);
        await put({ token: 'x', 'data-t-shown': '["token"]' });
        await put({ token: '', 'data-t-shown': '["token"]' });
        const after = await record('t');
        assert.strictEqual(after.token, '');
        assert.ok(!('data-t-shown' in after));
        for (const bad of ['{', '{"a":1}', 'null', '[1,null]']) assert.strictEqual((await put({ password: '', 'data-t-shown': bad })).status, 302, bad);
        assert.strictEqual((await record('t')).password, 's1');
    });
});

test('lists: the password goes with its item; a list of passwords goes by position', async () => {
    const item = (i) => `<input name="m.${i}.n"><input type="password" name="m.${i}.pw">`;
    const a = { n: 'A', pw: 'a' }, b = { n: 'B', pw: 'b' };
    const members = { files: { 'edit.html': edit(item(0) + item(1)) }, stored: { id: '1', m: [a, b] } };
    const put = (change, m) => update(members.files, change, { id: '1', m }, { stored: members.stored });
    await put({ 'm.0.n': 'B', 'm.1.n': 'A' }, [b, a]);
    await put({ 'm.0.n': 'B', 'm.1.n': undefined, 'm.1.pw': undefined }, [b]);
    await put({ 'm.0.n': 'X' }, [{ n: 'X', pw: 'a' }, b]);
    await put({ 'm.1.pw': 'new' }, [a, { n: 'B', pw: 'new' }]);

    const pins = '<input type="password" name="pins.0"><input type="password" name="pins.1">';
    const pin = (change, expected, head = '') => update({ 'edit.html': edit(pins, head) }, change, { id: '1', pins: expected }, { stored: { id: '1', pins: ['1111', '2222'] } });
    await pin({}, ['1111', '2222']);
    await pin({ 'pins.1': 'new' }, ['1111', 'new']);
    await pin({ 'pins.0': 'new', 'pins.1': undefined }, ['new', '2222']);
    await pin({ 'pins.0': undefined, 'pins.1': 'new' }, ['1111', 'new']);
    await pin({ 'pins.2': 'new' }, ['1111', '2222', 'new']);
    await pin({ 'pins.0': '' }, ['', '2222'], ADMIN);
});

test('JSON null clears a list of passwords, unless one of them is required', async () => {
    const pins = (attrs) => page(`<form method="POST" action="${T}"><input type="password" name="pins.0" ${attrs}><input type="password" name="pins.1"><input type="password" name="user.pins.0"><input name="m.0.n"><input type="password" name="m.0.pw"></form>`);
    const stored = { id: '1', pins: ['a', 'b'], user: { pins: ['c'], n: 'x' }, m: [{ n: 'A', pw: 'p' }] };
    for (const attrs of ['', 'required']) await withSite({ 'f.html': pins(attrs), [T]: [stored] }, { dev: true }, async ({ json, record }) => {
        const put = async (body) => (await json('PUT', '/' + T + '?id=1', body)).status;
        assert.strictEqual(await put({ pins: null }), attrs ? 400 : 302);
        assert.deepStrictEqual(strip(await record('t')), attrs ? stored : { ...stored, pins: null });
        assert.strictEqual(await put({ user: { pins: null } }), 302);
        assert.deepStrictEqual((await record('t')).user, { pins: null, n: 'x' });
        assert.strictEqual(await put({ m: null }), 400, 'a list that holds more than passwords, as before');
        assert.strictEqual(await put({ pins: 'x' }), 400);
    });
});

test('saving without a password makes no empty parent; one that is stored stays', async () => {
    const files = { 'edit.html': edit('<input name="name"><input type="password" name="user[pw]"><input type="password" name="m.0.pw"><input type="password" name="pins.0">') };
    const bare = { id: '1', name: 'Ann' };
    await update(files, { name: 'New' }, { ...bare, name: 'New' }, { stored: bare });
    const empty = { ...bare, user: {}, m: [], pins: [] };
    await update(files, { name: 'New' }, { ...empty, name: 'New' }, { stored: empty });
    await update(files, { 'user[pw]': 'p' }, { ...bare, user: { pw: 'p' } }, { stored: bare });
});

test('a visitor may update through a public form, and cannot empty a required password', async () => {
    const files = { [T]: [{ id: '1', name: 'A', password: 's' }], 'edit.html': edit('<input name="name"><input type="password" name="password" required>', '', 'data-t-access="public"') };
    await withSite(files, { dev: false }, async ({ submit, record }) => {
        assert.strictEqual((await submit('/edit.html?id=1', { name: 'B' })).status, 302);
        await submit('/edit.html?id=1', { password: '', 'data-t-shown': '["password"]' });
        assert.deepStrictEqual(strip(await record('t')), { id: '1', name: 'B', password: 's' });
    });
});

// --- What leaves after a form was sent ---
const INPUTS = '<input name="name" required><input type="password" name="pw"><input type="password" name="user[pw]"><input name="user.nick"><input type="password" name="pin_{i}"><input type="file" name="photo">';
const SENT = { pw: 'SEC-1', 'user[pw]': 'SEC-2', 'user.nick': 'nick', pin_1: 'SEC-3', out: 'SEC-4' };
const outside = '<input form="f" type="password" name="out">';

test('mail and webhook hold no password, whatever its name looks like, and only the name of a file', async () => {
    const files = { 'in.html': page(`<form id="f" method="POST" action="/_sys/data/msgs.json" data-t-notify>${INPUTS}</form>${outside}`) };
    await withNotifyServer({ files, webhookUrl: 'https://hook.example.test/x' }, async ({ post, mails, hooks, records, idle }) => {
        await post('msgs', { name: 'Ann', ...SENT }, { referer: '/in.html' });
        await idle();
        assert.strictEqual(mails.length, 1);
        for (const text of [mails[0].text, JSON.stringify(hooks[0].body)]) {
            assert.ok(/Ann/.test(text) && /nick/.test(text), text);
            assert.ok(!/SEC-|data-t-/.test(text), text);
        }
        assert.strictEqual((await records('msgs'))[0].out, 'SEC-4', 'saved');
    });
    const { createNotifier } = require('../../server/notify.cjs');
    const sent = [];
    const notifier = createNotifier({ logger: () => { }, transport: async (m) => { sent.push(m.text); }, fetchImpl: async () => ({ ok: true }) });
    notifier.notify({ entity: 't', record: { id: '1', docs: { photo: { url: '/_sys/files/x', name: 'cat.png' } } }, form: { secret: ['docs[photo]'], files: ['docs[photo]'], order: [], labels: {}, emailFields: [] }, host: 'h', cfg: { host: 'h', port: 1, user: 'a@b.example', pass: 'p', security: 'ssl', notifyTo: 'a@b.example' } });
    await notifier.idle();
    assert.match(sent[0], /cat\.png/);
    assert.doesNotMatch(sent[0], /_sys\/files/);
});

test('a refused form and a confirmation page hold no password, and keep the rest', async () => {
    const f = (e, attrs = '') => page(`<form id="f" method="POST" action="/_sys/data/${e}.json" ${attrs}>${INPUTS.replace('<input type="file" name="photo">', '')}</form>${outside}`);
    const files = { 'in.html': f('a'), 'in2.html': f('b', 'data-t-confirm="conf.html"'), 'conf.html': page('<p>{_sys.form.name}[{_sys.form.user.nick}][{_sys.form.pw}|{_sys.form.user.pw}|{_sys.form.pin_1}|{_sys.form.out}]</p><form method="POST" action="/_sys/data/b.json?_confirm=1"></form>'), 'done.html': page('done') };
    await withSite(files, { dev: true }, async ({ submit, ask, record, db }) => {
        const refused = await submit('/in.html', { ...SENT, name: '' });
        const back = await ask(refused.headers.get('location'), { headers: { Cookie: refused.cookies } });
        assert.ok(!back.body.includes('SEC-'));
        assert.strictEqual(dom(back.body).querySelector('[name="user.nick"]').getAttribute('value'), 'nick');
        const kept = await submit('/in2.html', { ...SENT, name: 'Ann', 'data-t-redirect': '/done.html' });
        const conf = await ask(kept.headers.get('location'), { headers: { Cookie: kept.cookies } });
        assert.strictEqual(dom(conf.body).querySelector('p').textContent, 'Ann[nick][|||]');
        assert.ok(!conf.body.includes('SEC-'));
        assert.ok(!(await ask('/in2.html', { headers: { Cookie: kept.cookies } })).body.includes('SEC-'), 'back to the input page');
        await submit('/conf.html', {}, { Cookie: kept.cookies });
        assert.deepStrictEqual((await db.find('b', {})).map(({ id, ...r }) => strip(r)), [{ name: 'Ann', user: { nick: 'nick' } }]);
    });
});

test('scaffolded pages: the list shows no password, the form has it', () => {
    const field = (name, type) => ({ name, type, required: false, maxlength: null, minlength: null, min: null, max: null, pattern: null });
    const out = scaffoldFiles({ entity: 'users', fields: [field('email', 'text'), field('password', 'password')] });
    const html = Object.values(out).map(v => (typeof v === 'string' ? v : v.content || '')).concat(typeof out === 'string' ? out : []);
    const lists = html.filter(h => /data-t-list="users"/.test(h));
    assert.ok(lists.length);
    for (const h of lists) { assert.match(h, /users\.email/); assert.doesNotMatch(h, /users\.password|<th>password/); }
    assert.ok(html.some(h => /type="password"/.test(h)));
});

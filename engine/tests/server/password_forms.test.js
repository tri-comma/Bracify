import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// What an update form sends when a page does not get the passwords, or when it is shown again after an error.
// Spec: docs/ja/data-api.md ("パスワードの項目"), docs/ja/attributes.md (data-t-fields). Every save also checks a field that was changed.
const require = createRequire(import.meta.url);
const { ADMIN, page, source, dom, sentFields, withForm, withSite } = require('../helpers/private.cjs');

const T = '_sys/data/t.json';
const PUT = `method="POST" action="/${T}?_method=PUT"`;
const REG = page(`<form method="POST" action="/${T}"><input type="password" name="password"><input type="password" name="user.pw"><input type="password" name="m.0.pw"></form><form method="POST" action="/_sys/data/shop.json"><input type="password" name="code"></form>`);
const R = source('r', 't?id=1&_limit=1');
const edit = (inputs, after = '', attrs = '') => `<form id="f" ${attrs} ${PUT}><input type="hidden" name="id" value="1"><input name="title">${inputs}</form>${after}`;
const SCOPE = 'data-t-scope="r"';
const plain = ({ _created_at, _updated_at, ...rest }) => rest;

// Shows the page twice, the second time from the caches, and saves what a browser sends each time. expected: the record without id and title
async function saves(what, body, stored, expected, { head = '', js = [false], change = {}, files = {}, reg = '', look } = {}) {
    for (const withJs of js) await withSite({ 'reg.html': REG, 'reg2.html': page(`<form method="POST" action="/${T}">${reg}</form>`), 'c.html': page(body, head + R + source('all', 't') + source('plain', 'plain?id=1&_limit=1')), [T]: [{ id: '1', title: 'T', ...stored }], ...files }, { dev: true }, async ({ ask, post, record, base }) => {
        for (const time of [1, 2]) {
            const name = `${what}, shown ${time}, js ${withJs}`;
            const html = (await ask('/c.html')).body;
            const fields = await withForm(html, base + '/c.html', withJs, (form) => { if (look) look(form, name); return sentFields(form, { title: 'T' + time, ...change }); });
            assert.strictEqual((await post(`/${T}?_method=PUT`, fields, { Referer: base + '/c.html' })).status, 302, name);
            const { id, title, ...rest } = plain(await record('t'));
            assert.deepStrictEqual({ title, ...rest }, { title: 'T' + time, ...expected }, name);
        }
    });
}

test('a control that copies a password the page does not get is not sent: the field keeps what is stored', async () => {
    const copy = 'value="{r.password}"';
    const COPIES = [
        ['input', `<input name="backup" ${copy}>`],
        ['input with other text', '<input name="backup" value="pw:{r.password}">'],
        ['input with a filter', '<input name="backup" value="{r.password | json}">'],
        ['hidden', `<input type="hidden" name="backup" ${copy}>`],
        ['radio', `<input type="radio" name="backup" ${copy} checked>`],
        ['textarea', '<textarea name="backup">{r.password}</textarea>'],
        ['select, the chosen option', `<select name="backup"><option ${copy} selected>x</option></select>`],
        ['select, the text of an option', '<select name="backup"><option>{r.password}</option></select>'],
        ['select multiple', `<select multiple name="backup"><option ${copy} selected>x</option></select>`],
        ['select, another option', `<select name="backup"><option value="OLD">OLD</option><option ${copy}>x</option></select>`],
        ['after the form', '', `<input form="f" name="backup" ${copy}>`],
        ['a select after the form', '', `<select form="f" name="backup"><option ${copy} selected>x</option></select>`]
    ];
    const stored = { password: 'S1', backup: 'OLD' };
    for (const [what, inputs, after = ''] of COPIES) for (const scope of ['', SCOPE]) {
        await saves(`${what} ${scope}`, edit('<input type="password" name="password">' + inputs, after, scope), stored, stored, { js: [false, true] });
    }
    await saves('named without the source, in a scope', edit('<input name="copied" value="{password}">', '', SCOPE), stored, stored);
    await saves('a list of one record', edit('<input name="backup" value="{all.password}">'), stored, stored);
    // A group, a list or a record that holds a password would be copied without it
    const whole = { password: 'S1', backup: 'OLD', user: { pw: 'S2', nick: 'A' }, m: [{ n: 'A', pw: 'S3' }] };
    for (const path of ['r.user', 'r.m', 'r.m.0', 'r', 'all']) {
        for (const scope of ['', SCOPE]) await saves(`${path} as a whole ${scope}`, edit(`<input name="copied" value="{${path} | json}">`, '', scope), whole, whole, { js: [false, true] });
    }
    await saves('all the records', edit('<input name="copied" value="{all | json}">'), whole, whole, { files: { [T]: [{ id: '1', title: 'T', ...whole }, { id: '2', title: 'U' }] } });
    await saves('a group as a whole, named without the source', edit('<input name="copied" value="{user | json}">', '', SCOPE), whole, whole);
    await saves('the other fields of a group and of a list', edit('<input name="copied" value="{r.user.nick} {r.m.0.n} {r.m._length}">'), whole, { ...whole, copied: 'A A 1' });
    await saves('another option can still be chosen', edit(`<select name="backup"><option value="OLD">OLD</option><option value="N">N</option><option ${copy}>x</option></select>`), stored, { password: 'S1', backup: 'N' }, {
        change: { backup: 'N' }, look: (form) => assert.strictEqual(form.querySelector('select').disabled, false)
    });
    await saves('nothing stored', edit(`<input name="backup" ${copy}>`), { password: 'S1' }, { password: 'S1' });
    await saves('in a scope, emptied by the visitor', edit(`<input name="backup" ${copy}>`, '', SCOPE), stored, { password: 'S1', backup: '' }, { change: { backup: '' } });
});

test('a text in the place of a group with a password is an ordinary field: what is typed is saved', async () => {
    const cases = [
        ['a group with any name', '<input name="name"><input type="password" name="{sec}.pw">', 'name', 'name', { name: 'A', note: 'N', login: { pw: 'S' } }],
        ['a text where a form has a password inside it', '<input name="copy"><input type="password" name="user.pw">', 'copy', 'user', { user: 'Taro', copy: 'Taro' }],
        ['a field with the name that is a password inside any group', '<input name="copy"><input type="password" name="{sec}.pw">', 'copy', 'pw', { pw: 'plain', copy: 'plain', login: { pw: 'S' } }]
    ];
    for (const [what, reg, name, from, stored] of cases) for (const scope of ['', SCOPE]) {
        const enabled = (form) => assert.strictEqual(form.querySelector(`[name="${name}"]`).disabled, false, what);
        const body = (path) => edit(`<input name="${name}" value="{${path}}">`, '', scope);
        await saves(`${what}, not changed ${scope}`, body('r.' + from), stored, stored, { reg, look: enabled, js: [false, true] });
        await saves(`${what}, typed ${scope}`, body('r.' + from), stored, { ...stored, [name]: 'NEW' }, { reg, look: enabled, change: { [name]: 'NEW' }, js: [false, true] });
        if (scope) await saves(`${what}, typed, named without the source`, body(from), stored, { ...stored, [name]: 'NEW' }, { reg, look: enabled, change: { [name]: 'NEW' } });
    }
});

test('a button that copies a password still sends the form, without its name', async () => {
    const stored = { password: 'S1', backup: 'OLD' };
    for (const button of ['<button name="backup" value="{r.password}">s</button>', '<input type="submit" name="backup" value="{r.password}">', '<input type="image" name="backup" value="{r.password}">']) {
        await saves(button, edit(button), stored, stored, {
            look: (form) => { const b = form.querySelector('button, [type=submit], [type=image]'); assert.deepStrictEqual([b.disabled, b.hasAttribute('name')], [false, false], button); }
        });
    }
});

test('a page of the administrator copies the password, and an ordinary field with the name of a password elsewhere is copied', async () => {
    const stored = { password: 'S1', backup: 'OLD' };
    await saves('administrator', edit('<input name="backup" value="{r.password}">'), stored, { password: 'S1', backup: 'S1' }, { head: ADMIN });
    await saves('plain.code', edit('<input name="backup" value="{plain.code}">'), stored, { password: 'S1', backup: '7' }, { files: { '_sys/data/plain.json': [{ id: '1', code: '7' }], 'plain.html': page('<form method="POST" action="/_sys/data/plain.json"><input name="code"></form>') } });
});

test('data-t-fields has the fields that the form really shows, the first and every other time', async () => {
    const listed = (form) => { const all = form.ownerDocument.querySelectorAll('[name=data-t-fields]'); assert.strictEqual(all.length, 1); return all[0].value.split(','); };
    const IF = 'data-t-if="_sys.query.x"';
    const cases = [
        ['removed by data-t-if', edit(`<input name="note" ${IF}><input name="on">`, '', SCOPE), ['title', 'on']],
        ['after the form, removed by data-t-if', edit('', `<input form="f" name="note" ${IF}><input form="f" name="on" value="1">`, SCOPE), ['title', 'on']],
        ['disabled', edit('<input name="note" disabled><input name="on">', '', SCOPE), ['title', 'on']],
        ['after the form, disabled', edit('<input name="on">', '<input form="f" name="note" disabled>', SCOPE), ['title', 'on']],
        ['a disabled fieldset', edit('<fieldset disabled><input name="note"></fieldset><input name="on">', '', SCOPE), ['title', 'on']],
        ['a fieldset in a disabled one', edit('<fieldset disabled><fieldset><input name="note"></fieldset></fieldset><input name="on">', '', SCOPE), ['title', 'on']],
        ['the legend of a disabled fieldset', edit('<fieldset disabled><legend><input name="on"></legend><input name="note"></fieldset>', '', SCOPE), ['title', 'on']],
        ['a copy of a password', edit('<input name="note" value="{r.password}"><input name="on">'), ['title', 'on']],
        ['a list the author wrote', edit('<input name="on"><input type="hidden" name="data-t-fields" value="title">', '', SCOPE), ['title']],
        ['a form in a list', `<div data-t-list="all">${edit('<input name="on">', `<input form="f" name="note" ${IF}>`, 'data-t-scope="all"')}</div>`, ['title', 'on']]
    ];
    const stored = { note: 'KEEP', on: 'yes', password: 'S1' };
    for (const [what, body, names] of cases) {
        await saves(what, body, stored, stored, { change: { on: 'yes' }, js: [false, true], look: (form, name) => assert.deepStrictEqual(listed(form), names, name) });
    }
});

// --- Shown again after an error ---
const ROW = (type) => (i) => `<input name="m.${i}.n">` + (type === 'textarea' ? `<textarea name="m.${i}.pw"></textarea>` : `<input type="${type}" name="m.${i}.pw">`);
const A = { n: 'A', pw: 'a' }, B = { n: 'B', pw: 'b' }, C = { n: 'C', pw: 'c' };

// Sends the form with an empty title and the changes, then what comes back with a title. expected: the record then, null when it is refused
async function again(what, body, stored, change, expected, { head = '', js = false, look = () => { } } = {}) {
    const reg = page(`<form method="POST" action="/${T}"><input name="title" required><input type="password" name="m.0.pw"><input type="password" name="g.0.m.0.pw"></form>`);
    await withSite({ 'reg.html': reg, 'c.html': page(body.replace('name="title"', 'name="title" required'), head + R), [T]: [{ id: '1', title: 'T', ...stored }] }, { dev: true }, async ({ ask, post, record, base }) => {
        const send = (fields) => post(`/${T}?_method=PUT`, fields, { Referer: base + '/c.html' });
        const first = dom((await ask('/c.html')).body).querySelector('form');
        const r = await send(sentFields(first, { title: '', ...change }));
        assert.strictEqual(r.status, 303, what);
        const url = new URL(r.headers.get('location'), base);
        const back = await ask(url.pathname + url.search, { headers: { Cookie: r.cookies } });
        assert.ok(!back.body.includes('TYPED'), what + ': what was typed as a password');
        const fields = await withForm(back.body, url.href, js, (form) => { look(form); return sentFields(form, { title: 'T2' }); });
        assert.ok(!fields.some(([k, v]) => k === 'data-t-shown' || (/pw$/.test(k) && v)), `${what}: ${JSON.stringify(fields)}`);
        const saved = await send(fields);
        assert.strictEqual(saved.status, expected ? 302 : 303, `${what}: ${saved.headers.get('location')}`);
        const { id, ...rest } = plain(await record('t'));
        assert.deepStrictEqual(rest, expected ? { title: 'T2', ...expected } : { title: 'T', ...stored }, what);
    });
}

test('back from an error: the passwords are shown empty, and stay with their rows', async () => {
    for (const head of [ADMIN, '']) for (const type of ['password', 'text', 'textarea']) for (const js of [false, true]) {
        const body = edit([0, 1].map(ROW(type)).join(''), '', SCOPE);
        const what = `${head ? 'administrator' : 'visitor'} ${type} js ${js}`;
        const pw = (v) => head ? v : '';
        await again(what + ' swapped', body, { m: [A, B] }, { 'm.0.n': 'B', 'm.0.pw': pw('b'), 'm.1.n': 'A', 'm.1.pw': pw('a') }, { m: [B, A] }, { head, js });
        await again(what + ' edited', body, { m: [A, B] }, { 'm.0.n': 'A2', 'm.0.pw': 'TYPED' }, { m: [{ n: 'A2', pw: 'a' }, B] }, { head, js });
    }
});

test('back from an error: a row that was removed stays removed, at every level of a list in a list', async () => {
    const row = ROW('password');
    const flat = edit([0, 1].map(row).join('') + '<input name="tag.0.x">', '', SCOPE);
    const inner = (g, i) => `<input name="g.${g}.m.${i}.n"><input type="password" name="g.${g}.m.${i}.pw">`;
    const fixed = edit(`<input name="g.0.t">${inner(0, 0)}${inner(0, 1)}<input name="g.1.t">${inner(1, 0)}`, '', SCOPE);
    const at = 'g.{r.g._index}.m.{r.g.m._index}';
    const lists = edit(`<div data-t-list="r.g"><input name="g.{r.g._index}.t"><div data-t-list="r.g.m"><input name="${at}.n"><input type="password" name="${at}.pw"></div></div>`, '', SCOPE);
    const nested = { g: [{ t: 'x', m: [A, B] }, { t: 'y', m: [C] }] };
    for (const js of [false, true]) {
        for (const head of [ADMIN, '']) {
            const gone = (form) => { const el = form.querySelector('[name="m.1.n"]'); assert.deepStrictEqual([el.disabled, el.value], [true, '']); };
            await again(`one level, js ${js}`, flat, { m: [A, B], tag: [{ x: 'q' }] }, { 'm.0.n': 'B', 'm.0.pw': head ? 'b' : '', 'm.1.n': undefined, 'm.1.pw': undefined }, { m: [B], tag: [{ x: 'q' }] }, { head, js, look: gone });
        }
        for (const [how, body] of [['fixed', fixed], ['data-t-list', lists]]) {
            const disabled = (names) => (form) => assert.deepStrictEqual(Array.from(form.querySelectorAll('[name^="g."]:disabled'), el => el.name), names);
            await again(`two levels, ${how}, js ${js}`, body, nested, { 'g.0.m.0.n': 'B', 'g.0.m.1.n': undefined, 'g.0.m.1.pw': undefined }, { g: [{ t: 'x', m: [B] }, { t: 'y', m: [C] }] }, { js, look: disabled(['g.0.m.1.n', 'g.0.m.1.pw']) });
            // Without row 0 it is not known which row is gone: nothing is saved, and the removed row does not come back filled
            await again(`the first row, ${how}, js ${js}`, body, nested, { 'g.0.m.0.n': undefined, 'g.0.m.0.pw': undefined }, null, { js, look: disabled(['g.0.m.0.n', 'g.0.m.0.pw']) });
        }
    }
});

test('a row without a password that was not sent is shown as it is stored', async () => {
    const body = edit('<input name="tag.0.x"><input name="tag.1.x">', '', SCOPE);
    await withSite({ 'c.html': page(body.replace('name="title"', 'name="title" required'), R), 'reg.html': page(`<form method="POST" action="/${T}"><input name="title" required></form>`), [T]: [{ id: '1', title: 'T', tag: [{ x: 'p' }, { x: 'q' }] }] }, { dev: true }, async ({ ask, post, base }) => {
        const r = await post(`/${T}?_method=PUT`, [['id', '1'], ['title', ''], ['tag.0.x', 'z']], { Referer: base + '/c.html' });
        const url = new URL(r.headers.get('location'), base);
        const form = dom((await ask(url.pathname + url.search, { headers: { Cookie: r.cookies } })).body).querySelector('form');
        assert.deepStrictEqual(sentFields(form).filter(([k]) => /^tag/.test(k)), [['tag.0.x', 'z'], ['tag.1.x', 'q']]);
    });
});

test('autocomplete: only an update form that shows the values of password fields turns it off', async () => {
    const inputs = '<input name="email" autocomplete="email"><input name="nick"><input type="password" name="password" autocomplete="new-password">';
    const files = {
        'reg.html': REG, [T]: [{ id: '1', title: 'T', password: 'S1' }],
        'admin.html': page(edit(inputs, '', SCOPE) + `<form id="new" method="POST" action="/${T}">${inputs}</form><form id="none" ${PUT}><input name="email" autocomplete="email"></form>`, ADMIN + R), 'visitor.html': page(edit(inputs, '', SCOPE), R)
    };
    await withSite(files, { dev: true }, async ({ ask }) => {
        const of = (doc, id) => [doc.getElementById(id), ...doc.querySelectorAll(`#${id} [name=email], #${id} [name=nick], #${id} [name=password]`)].map(el => el.getAttribute('autocomplete'));
        const admin = dom((await ask('/admin.html')).body);
        assert.deepStrictEqual(of(admin, 'f'), ['off', 'off', null, 'new-password']);
        assert.deepStrictEqual(of(admin, 'new'), [null, 'email', null, 'new-password']);
        assert.deepStrictEqual(of(admin, 'none'), [null, 'email']);
        assert.deepStrictEqual(of(dom((await ask('/visitor.html')).body), 'f'), [null, 'email', null, 'new-password']);
    });
});

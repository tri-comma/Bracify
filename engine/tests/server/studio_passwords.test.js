import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Studio "Edit" and "Create" write only what the screen has inputs for, and passwords never go into the data file.
// Spec: docs/ja/studio.md. Every save also checks another field with the value that was sent.
const require = createRequire(import.meta.url);
const fs = require('fs'); // the module object that the server uses (mocked below)
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const { page, dom, rm, project, sentFields } = require('../helpers/private.cjs');

const T = '_sys/data/t.json';
let server, base, studio;
const dirs = [];

before(async () => {
    studio = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-studio-'));
    for (const name of ['data', '_parts', 'index.html']) {
        const copy = (from, to) => {
            if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
            fs.mkdirSync(to, { recursive: true });
            for (const f of fs.readdirSync(from)) copy(path.join(from, f), path.join(to, f));
        };
        const from = fileURLToPath(new URL('../../../studio/' + name, import.meta.url));
        if (fs.existsSync(from)) copy(from, path.join(studio, name));
    }
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true, dev: true, watch: false });
    await server.setCurrentProjectPath(studio);
    base = `http://127.0.0.1:${await server.start()}`;
});
after(async () => {
    await server.stop();
    for (const dir of [studio, ...dirs]) rm(dir);
});

const send = async (url, fields) => {
    const r = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Referer: base + '/data/entity.html' }, body: new URLSearchParams(fields).toString() });
    return new URL(r.headers.get('location'), base).searchParams.get('error');
};

// A project in Studio. files: its files; records: those saved in its data. fn gets the functions to use its screen.
async function withProject(files, records, fn) {
    const dir = project(files);
    dirs.push(dir);
    const id = 'p' + dirs.length;
    const own = async (use) => { const d = await db.openProject(dir); try { return await use(d); } finally { await d.close(); } };
    await own(async (d) => { await d.find('t', {}); for (const r of records) await d.save('t', r.id, r); });
    await db.save('projects', id, { id, name: id, path: dir });
    const q = `project=${id}&entity=t`;
    await fn({
        dir, q, own,
        screen: async () => dom(await (await fetch(`${base}/data/entity.html?${q}`, { headers: { Connection: 'close' } })).text()),
        form: (doc, action) => Array.from(doc.querySelectorAll('form')).find(f => (f.getAttribute('action') || '').includes('/_sys/studio/records' + action)),
        record: (n = '1') => own(async (d) => { const { id: _, _created_at, _updated_at, ...r } = (await d.find('t', { id: n }))[0]; return r; }),
        all: () => own((d) => d.find('t', {}))
    });
}
const control = (name, type = /pw|password|pins/.test(name) ? 'password' : 'text') => type === 'multi' || type === 'one' ? `<select ${type === 'multi' ? 'multiple' : ''} name="${name}"><option>a</option><option>b</option></select>`
    : type === 'group' ? `<input type="checkbox" name="${name}" value="a"><input type="checkbox" name="${name}" value="b">` : `<input type="${type}" name="${name}">`;
const inputs = (names) => page(`<form method="POST" action="/${T}">${names.map(n => control(...n.split(':'))).join('')}</form>`);

const A = { n: 'A', pw: 'a' }, B = { n: 'B', pw: 'b' }, C = { n: 'C', pw: 'c' };

// Opens "Edit" and saves it with the changes and another title
async function edits(what, names, stored, change, expected) {
    await withProject({ 'a.html': inputs(['title', ...names]) }, [{ id: '1', title: 'T', ...stored }], async ({ q, screen, form, record }) => {
        const edit = form(await screen(), '/update');
        const error = await send(`/_sys/studio/records/update?${q}&id=1`, sentFields(edit, { title: 'T2', ...change }));
        assert.strictEqual(error, null, what);
        assert.deepStrictEqual(await record(), { title: 'T2', ...expected }, what);
    });
}

test('Edit writes into the rows and the fields on the screen: every other one stays', async () => {
    const members = { members: [{ ...A, x: 1 }, B] }, nested = { g: [{ t: 'x', m: [A, B] }, { t: 'y', m: [C] }] };
    const cases = [
        ['a row of a list', ['members.0.n', 'members.0.pw'], members, { 'members.0.n': 'A2' }, { members: [{ n: 'A2', pw: 'a', x: 1 }, B] }],
        ['only the password on the screen', ['members.0.pw'], members, {}, members],
        ['a password emptied', ['members.0.n', 'members.0.pw'], members, { 'members.0.pw': '' }, { members: [{ n: 'A', pw: '', x: 1 }, B] }],
        ['a number emptied', ['members.0.age:number', 'members.0.pw'], { members: [{ age: 5, pw: 'a' }, { age: 6, pw: 'b' }] }, { 'members.0.age': '' }, { members: [{ pw: 'a' }, { age: 6, pw: 'b' }] }],
        ['a list of passwords', ['pins.0', 'pins.1'], { pins: ['1', '2', '3'] }, { 'pins.1': '9' }, { pins: ['1', '9', '3'] }],
        ['a list in a list', ['g.0.m.0.n', 'g.0.m.0.pw'], nested, { 'g.0.m.0.n': 'A2' }, { g: [{ t: 'x', m: [{ n: 'A2', pw: 'a' }, B] }, { t: 'y', m: [C] }] }],
        ['a group', ['user.pw'], { user: { pw: 'u', x: 1 } }, {}, { user: { pw: 'u', x: 1 } }],
        ['a text where the screen has inputs for its parts', ['user.nick', 'user.pw'], { user: 'text' }, {}, { user: 'text' }],
        ['such a text, a part typed', ['user.nick', 'user.pw'], { user: 'text' }, { 'user.nick': 'N' }, { user: { nick: 'N', pw: '' } }],
        ['no list yet', ['members.0.n', 'members.0.pw'], {}, {}, {}],
        ['no list yet, one row typed', ['members.0.n', 'members.0.pw'], {}, { 'members.0.n': 'A' }, { members: [{ n: 'A', pw: '' }] }],
        ['an empty list', ['members.0.n', 'members.0.pw'], { members: [] }, {}, { members: [] }],
        ['two rows on the screen, one stored', ['members.0.n', 'members.1.n', 'members.1.pw'], { members: [A] }, {}, { members: [A] }],
        ['without a password', ['tags.0.x'], { tags: [{ x: '1', y: '2' }, { x: '3' }] }, { 'tags.0.x': '9' }, { tags: [{ x: '9', y: '2' }, { x: '3' }] }]
    ];
    for (const c of cases) await edits(...c);
});

test('Edit: a list or a group of values has no input, and nothing sent for it is used', async () => {
    const cases = [
        ['a select with several values', ['tags:multi', 'password'], { tags: ['a', 'b'], password: 'p' }, 'tags'],
        ['such a select, one value stored as text', ['tags:multi'], { tags: 'a' }, 'tags'],
        ['such a select, nothing stored', ['tags:multi'], {}, 'tags'],
        ['a select with one value in one form and several in another', ['tags:one', 'tags:multi'], { tags: 'a' }, 'tags'],
        ['checkboxes with one name', ['tags:group', 'password'], { tags: ['a', 'b'], password: 'p' }, 'tags'],
        ['a stored list in a text field', ['memo'], { memo: ['a', 'b'] }, 'memo'],
        ['a stored group in a text field', ['memo'], { memo: { k: 'v' } }, 'memo'],
        ['a parent and its child', ['user', 'user.pw'], { user: { pw: 'u', x: 1 } }, 'user']
    ];
    for (const [what, names, stored, name] of cases) await withProject({ 'a.html': inputs(['title', ...names]) }, [{ id: '1', title: 'T', ...stored }], async ({ q, screen, form, record }) => {
        const edit = form(await screen(), '/update');
        assert.strictEqual(edit.querySelector(`[name="${name}"]`), null, what);
        assert.match(edit.textContent, /A list or a group of values cannot be edited here\. Saving keeps it as it is\./, what);
        for (const [i, extra] of [{}, { [name]: 'x' }].entries()) {
            const fields = [...sentFields(edit, { title: 'T' + i }), ...Object.entries(extra)];
            assert.strictEqual(await send(`/_sys/studio/records/update?${q}&id=1`, fields), null, what);
            assert.deepStrictEqual(await record(), { title: 'T' + i, ...stored }, what);
        }
    });
});

test('Create: a list or a group of values has no input, and nothing sent for it is used', async () => {
    await withProject({ 'a.html': inputs(['title', 'tags:group', 'colors:multi', 'size:one', 'user', 'user.pw']) }, [], async ({ q, screen, form, all }) => {
        const create = form(await screen(), '?');
        for (const name of ['tags', 'colors', 'user']) assert.strictEqual(create.querySelector(`[name="${name}"]`), null, name);
        assert.ok(create.querySelector('[name="title"]') && create.querySelector('select[name="size"]') && create.querySelector('[name="user.pw"]'));
        assert.match(create.textContent, /A list or a group of values cannot be entered here\. Add it with a form on a page of the project\./);
        assert.strictEqual(await send(`/_sys/studio/records?${q}`, [...sentFields(create, { title: 'New', size: 'a', 'user.pw': 'p' }), ['tags', 'x'], ['colors', 'a']]), null);
        const [r] = await all();
        assert.deepStrictEqual([r.title, r.size, r.user, 'tags' in r, 'colors' in r], ['New', 'a', { pw: 'p' }, false, false]);
    });
});

// --- The data file ---
const write = (body, after = '', query = '', attrs = '') => page(`<form id="f" method="POST" action="/${T}${query}" ${attrs}>${body}</form>${after}`);
const NAME = '<input name="name">', pw = (name, attrs = '') => `<input type="password" name="${name}" ${attrs}>`;
const SHAPES = [
    ['password', { 'a.html': write(NAME + pw('password')) }, { password: 'SEC' }],
    ['user[password]', { 'a.html': write(NAME + pw('user[password]')) }, { user: { password: 'SEC' } }],
    ['auth.pw', { 'a.html': write(NAME + pw('auth.pw')) }, { auth: { pw: 'SEC' } }],
    ['a row of a list', { 'a.html': write(NAME + pw('members.0.pw')) }, { members: [{ pw: 'SEC' }] }],
    ['members.{i}.pw', { 'a.html': write(NAME + pw('members.{i}.pw')) }, { members: [{ pw: 'SEC' }] }],
    ['{f.name}', { 'a.html': write(NAME + pw('{f.name}')) }, { x: 'SEC' }],
    ['a name that is not ASCII', { 'a.html': write(NAME + pw('暗証')) }, { 暗証: 'SEC' }],
    ['after the form', { 'a.html': write(NAME, pw('password', 'form="f"')) }, { password: 'SEC' }],
    ['a form that notifies', { 'a.html': write(NAME + pw('user[pw]'), '', '', 'data-t-notify') }, { user: { pw: 'SEC' } }],
    ['only a form that deletes', { 'a.html': write(NAME), 'd.html': write(pw('password'), '', '?_method=DELETE&id=1') }, { password: 'SEC' }],
    ['only an .htm page', { 'a.html': write(NAME), 'b.htm': write(pw('password')) }, { password: 'SEC' }],
    ['only a page with a dot name', { 'a.html': write(NAME), '.d.html': write(pw('password')) }, { password: 'SEC' }],
    ['a part', { 'a.html': write(NAME + '<div data-t-include="_parts/p.html"></div>'), '_parts/p.html': pw('password') }, { password: 'SEC' }],
    ['a part with a path from the URL', { 'a.html': write(NAME + '<div data-t-include="_parts/{?p}.html"></div>'), '_parts/p.html': pw('password') }, { password: 'SEC' }],
    ['a text input of the same name first', { 'a.html': write(NAME + '<input name="password">'), 'b.html': write(NAME + pw('password')) }, { password: 'SEC' }]
];

// Tries both ways to write the file: "Save to the file", and an edit while the file and the data are in step
async function writes(what, files, secret, check) {
    await withProject({ ...files, [T]: [{ id: '1', name: 'A' }] }, [{ id: '2', name: 'B', ...secret }], async ({ dir, q, own, screen, record }) => {
        const file = path.join(dir, T);
        const text = () => fs.readFileSync(file, 'utf8');
        const notes = (await screen()).body.textContent.replace(/\s+/g, ' ');
        const save = Array.from((await screen()).querySelectorAll('button')).some(b => b.textContent.trim() === 'Save to the file');
        const error = await send(`/_sys/studio/records/sync?${q}`, { use: 'data' });
        const saved = text();
        fs.writeFileSync(file, JSON.stringify([{ id: '1', name: 'A', ...secret }]));
        await own((d) => d.importSeedFile('t'));
        const before = text();
        assert.strictEqual(await send(`/_sys/studio/records/update?${q}&id=1`, { name: 'A2' }), null, what);
        assert.strictEqual((await record()).name, 'A2', what);
        check({ notes, save, error, saved, wrote: text() !== before });
    });
}

test('an entity with a password field is never written to its data file, whatever the input looks like', async () => {
    for (const [what, files, secret] of SHAPES) await writes(what, files, secret, ({ notes, save, error, saved, wrote }) => {
        assert.deepStrictEqual([save, wrote, saved.includes('SEC')], [false, false, false], what);
        assert.match(error, /t has a password field, so it is never written to _sys\/data\/t\.json\. Change the data with "Edit"/, what);
        assert.match(notes, /Passwords that are not in the file are removed from the data too\. A backup is made just before \("Before using the file" under Backups\)\./, what);
    });
    await writes('no password field', { 'a.html': write(NAME) }, { memo: 'SEC' }, ({ save, error, saved, wrote }) => {
        assert.deepStrictEqual([save, error, saved.includes('SEC'), wrote], [true, null, true, true]);
    });
});

test('while a page cannot be read, nothing is written to the data file, and the screen says why', async (t) => {
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', function (p, ...rest) {
        if (String(p).endsWith('locked.html')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return read.call(this, p, ...rest);
    });
    await writes('locked', { 'a.html': write(NAME), 'locked.html': write(pw('password')) }, { password: 'SEC' }, ({ notes, save, error, saved, wrote }) => {
        assert.deepStrictEqual([save, wrote, saved.includes('SEC')], [false, false, false]);
        assert.match(error, /^Nothing was written to _sys\/data\/t\.json, because a page of the project could not be read/);
        assert.match(notes, /Edits here are saved to the data only, because a page of the project could not be read/);
    });
});

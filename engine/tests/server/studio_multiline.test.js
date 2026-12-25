// Studio Data Manager: texts with line breaks (#126). Spec: docs/ja/studio.md (Data Manager, CRUD).
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const sqlite3 = require('sqlite3');
const { registerProject } = require('../helpers/studio.cjs');
const STUDIO_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../studio');

let tmpRoot, userDir, server, base;
const dataFile = () => path.join(userDir, '_sys', 'data', 'posts.json');
const TIMES = { _created_at: '2026-01-01T00:00:00.000Z', _updated_at: '2026-01-01T00:00:00.000Z' };
// One record per kind of line break; note has no form in the project, meta.memo is a nested one
const KINDS = {
    lf: 'a\nb', crlf: 'a\r\nb', cr: 'a\rb', lead1: '\na\nb', lead2: '\n\na', leadcrlf: '\r\n\r\na\r\n', leadcr: '\ra', mixed: 'a\r\nb\nc\rd', signs: '<b>&lt;</textarea>\n{x} \\{'
};
const RECORDS = Object.entries(KINDS).map(([id, text]) => ({ id, title: 'T', body: text, note: text, meta: { memo: text }, one: 'plain', ...TIMES }));

const post = (url, fields) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
const stored = async (id) => {
    const dbm = await db.openProject(userDir);
    try { return (await dbm.find('posts', { id }))[0]; } finally { await dbm.close(); }
};
const screen = async () => new JSDOM(await (await fetch(base + '/data/entity.html?project=u&entity=posts')).text()).window.document;
const formOf = (doc, id) => [...doc.querySelectorAll('form[action*="/records/update"]')].find(f => f.getAttribute('action').endsWith(`&id=${id}`));
const unesc = (s) => s.replace(/\\([\\{}])/g, '$1'); // what the client engine does on the page
// The fields as a browser sends them: unescaped values, every line break as CRLF
const sent = (form, edits = {}) => {
    const fields = {};
    for (const c of form.querySelectorAll('[name]')) {
        if (c.type === 'checkbox' && !c.checked) continue;
        fields[c.name] = unesc(c.value).replace(/\r\n?|\n/g, '\r\n');
    }
    return { ...fields, ...edits };
};
const save = (form, fields) => post(form.getAttribute('action'), fields);

before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-ml-'));
    const studioDir = path.join(tmpRoot, 'studio');
    fs.cpSync(STUDIO_SRC, studioDir, { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    userDir = path.join(tmpRoot, 'user');
    fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
    fs.writeFileSync(dataFile(), JSON.stringify(RECORDS));
    fs.writeFileSync(path.join(userDir, 'index.html'), `<!DOCTYPE html><html><body>
<form method="POST" action="_sys/data/posts.json"><input name="title"><input name="one"><textarea name="body"></textarea><textarea name="meta.memo"></textarea></form>
</body></html>`);
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
    await registerProject(server, { id: 'u', name: 'U', path: userDir, port: '0', status: 'stopped' });
});
after(async () => {
    await server.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('a <textarea> field and a value with line breaks are edited in a <textarea>, other texts in an <input>', async () => {
    const doc = await screen();
    const form = formOf(doc, 'lf');
    const tag = (f, name) => [...f.querySelectorAll(`[name="${name}"]`)].map(c => c.tagName);
    for (const name of ['body', 'note', 'meta.memo']) assert.deepStrictEqual(tag(form, name), ['TEXTAREA'], name);
    for (const name of ['title', 'one']) assert.deepStrictEqual(tag(form, name), ['INPUT'], name);
    const create = doc.querySelector('form[action^="/_sys/studio/records?"]');
    assert.deepStrictEqual(['body', 'meta.memo', 'title', 'note'].map(n => tag(create, n)[0]), ['TEXTAREA', 'TEXTAREA', 'INPUT', 'INPUT']);
});

test('the text is shown whole, line breaks at the start included', async () => {
    const doc = await screen();
    for (const [id, text] of Object.entries(KINDS)) {
        for (const name of ['body', 'note', 'meta.memo']) {
            assert.strictEqual(unesc(formOf(doc, id).querySelector(`[name="${name}"]`).value), text.replace(/\r\n?/g, '\n'), `${id} ${name}`);
        }
    }
});

test('a save without an edit changes neither the data, nor its time, nor the data file', async () => {
    const doc = await screen();
    const before = fs.readFileSync(dataFile(), 'utf8');
    const old = new Date('2026-01-02T00:00:00Z');
    fs.utimesSync(dataFile(), old, old);
    await screen(); // the file is read again (only its time changed)
    for (const r of RECORDS) {
        const form = formOf(doc, r.id);
        const res = await save(form, sent(form));
        assert.strictEqual(res.status, 303);
        assert.ok(!res.headers.get('location').includes('error='), res.headers.get('location'));
        assert.deepStrictEqual(await stored(r.id), r, r.id);
    }
    assert.strictEqual(fs.readFileSync(dataFile(), 'utf8'), before);
    assert.strictEqual(fs.statSync(dataFile()).mtimeMs, old.getTime(), 'not written at all');
});

test('an edit of another field keeps the kind of the line breaks', async () => {
    const doc = await screen();
    for (const r of RECORDS) {
        const form = formOf(doc, r.id);
        await save(form, sent(form, { title: 'New' }));
        const { _updated_at, ...rest } = await stored(r.id);
        const { _updated_at: was, ...expected } = r;
        assert.deepStrictEqual(rest, { ...expected, title: 'New' }, r.id);
        assert.notStrictEqual(_updated_at, was);
    }
});

test('an edit of the text is saved, line breaks included', async () => {
    const form = formOf(await screen(), 'lf');
    await save(form, sent(form, { body: '\r\nx\r\n\r\ny' }));
    assert.strictEqual((await stored('lf')).body, '\r\nx\r\n\r\ny');
    const again = formOf(await screen(), 'lf');
    assert.strictEqual(again.querySelector('[name="body"]').value, '\nx\n\ny');
    // One line break more is an edit too
    await save(again, sent(again, { body: '\r\nx\r\n\r\n\r\ny' }));
    assert.strictEqual((await stored('lf')).body, '\r\nx\r\n\r\n\r\ny');
});

test('scanner: multiline, merged from every form; the pages Studio writes use <textarea>', () => {
    const dir = path.join(tmpRoot, 'scan');
    fs.mkdirSync(dir);
    const form = (body) => `<form method="POST" action="_sys/data/e.json">${body}</form>`;
    fs.writeFileSync(path.join(dir, 'a.html'), form('<input name="m"><select name="s"><option>x</option></select><input type="password" name="p"><input name="t"><input name="big" maxlength="201">'));
    fs.writeFileSync(path.join(dir, 'b.html'), form('<textarea name="m" required></textarea><textarea name="s"></textarea><textarea name="p"></textarea>'));
    const schema = scanner.scan(dir).find(e => e.entity === 'e');
    const by = Object.fromEntries(schema.fields.map(f => [f.name, f]));
    assert.strictEqual(by.m.multiline, true);
    assert.ok(!by.t.multiline);
    const doc = new JSDOM(scanner.scaffoldFiles(schema)['e/edit.html']).window.document;
    const tags = (n) => new Set([...doc.querySelectorAll(`[name="${n}"]`)].map(c => c.tagName));
    assert.deepStrictEqual(['m', 's', 'p', 't', 'big'].map(n => [...tags(n)].join()), ['TEXTAREA', 'SELECT', 'INPUT', 'INPUT', 'TEXTAREA']);
});

test('scanner: a type with a control of its own stays that control when another form has a <textarea>', () => {
    const types = ['number', 'range', 'color', 'date', 'datetime-local', 'time', 'month', 'week', 'password', 'checkbox', 'radio', 'file'];
    const dir = path.join(tmpRoot, 'own');
    fs.mkdirSync(dir);
    const form = (control) => `<form method="POST" action="_sys/data/own.json">${types.map(control).join('')}</form>`;
    fs.writeFileSync(path.join(dir, 'a.html'), form(t => `<input type="${t}" name="f-${t}" value="1">`));
    fs.writeFileSync(path.join(dir, 'b.html'), form(t => `<textarea name="f-${t}"></textarea>`));
    const schema = scanner.scan(dir).find(e => e.entity === 'own');
    for (const t of types) {
        const f = schema.fields.find(x => x.name === `f-${t}`);
        assert.deepStrictEqual([f.type, f.multiline, scanner.isMultiline(f)], [t, true, false]);
    }
    assert.ok(!scanner.scaffoldFiles(schema)['own/edit.html'].includes('<textarea'));
});

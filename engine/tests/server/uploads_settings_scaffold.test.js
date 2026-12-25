import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #107: the settings screen (uploadMaxMB), the scanner and the scaffold for file fields, the Studio Data screen, the #108
// inbox / mail / webhook / SSR data for file fields.
// Spec: docs/ja/files.md 「Studio」, settings.md, studio.md, notify.md (file fields), attributes.md.
//
// Seams assumed (internal design, brief107.md):
//   - settings.cjs: uploadMaxMB, a whole number 1..100, default 5, no environment variable, same save semantics as publicPerMinute
//   - the scan records `accept` on a file field (scan() fields and scanWriteForms() fields); the field type is 'file'
//   - scaffoldFiles(): when the schema has a file field the edit page's forms get enctype="multipart/form-data"; each file input gets
//     accept and required; the edit page shows the current file as a link (guarded with data-t-if); the list page shows
//     <img src="{x.f.url}" alt=""> when accept mentions image/, else a link with the name (never the raw object)
//   - inboxFile(): a file field is shown as <a href="{x.f.url}">{x.f.name}</a> guarded with data-t-if
//   - hiddenFields: password fields of a notify entity are always left out of the data handed to pages; file fields only when the
//     administrator is logged in (always in dev mode); other entities hand out file values as usual
//   - the notify mail shows a file field as `label: <name>`; the webhook never carries a file field

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const sqlite3 = require('sqlite3');
const H = require('../helpers/uploads.cjs');
const N = require('../helpers/notify.cjs');
const { fetchToken } = require('../helpers/protection.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const DOCUMENTED = new Set(fs.readFileSync(path.resolve(__dirname, '../../../docs/en/attributes.md'), 'utf8').match(/data-t-[a-z-]+/g));

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
const restoreEnv = () => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; };
delete process.env[ENV];
after(restoreEnv);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => { for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); } } };
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const dom = (html) => new JSDOM(html).window.document;
// data-t-* attribute names that are really on elements (a comment may mention others)
const dataAttrs = (html) => new Set(Array.from(dom(html).querySelectorAll('*')).flatMap(el => Array.from(el.attributes).map(a => a.name).filter(n => n.startsWith('data-t-'))));
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const URL1 = '/_sys/files/AAAAAAAAAAAAAAAAAAAAAA';
const fileValue = (name, url = URL1) => ({ url, name, size: 10, type: 'application/pdf' });

// A Studio server (manageProjects) with a copy of the Studio pages and one registered user project 'u'
async function withStudio({ userFiles = {}, seed = {} } = {}, fn) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-studio-'));
    const studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    fs.writeFileSync(path.join(studioDir, 'probe-settings.html'),
        '<html><head><link data-t-source="s" href="_sys/studio/settings.json?project={?project}"></head><body><p>x</p></body></html>');
    const userDir = path.join(tmpRoot, 'user-proj');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'index.html'), '<html><body>hi</body></html>');
    for (const [name, content] of Object.entries(userFiles)) {
        fs.mkdirSync(path.dirname(path.join(userDir, name)), { recursive: true });
        fs.writeFileSync(path.join(userDir, name), content);
    }
    if (Object.keys(seed).length) {
        const dbm = await db.openProject(userDir);
        for (const [entity, records] of Object.entries(seed)) for (const rec of records) await dbm.save(entity, rec.id, rec);
        await dbm.close();
    }
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    const base = `http://localhost:${server.port}`;
    const post = (url, fields = {}, headers = {}) => fetch(base + url, {
        method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString()
    });
    await registerProject(server, { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });
    try { await fn({ base, post, userDir, studioDir, page: async (p) => (await fetch(base + p)).text() }); }
    finally { await server.stop(); await rmDir(tmpRoot); }
}

// ---------------------------------------------------------------------------------------------
// uploadMaxMB: the setting and the Studio settings screen
// ---------------------------------------------------------------------------------------------
const SAVE = '/_sys/studio/settings?project=u';
const BACK = '/settings.html?project=u';
const settingsFile = (dir) => path.join(dir, '_sys', 'settings.json');
const writeSettings = (dir, content) => { fs.mkdirSync(path.join(dir, '_sys'), { recursive: true }); fs.writeFileSync(settingsFile(dir), typeof content === 'string' ? content : JSON.stringify(content)); };
const readRaw = (dir) => { try { return fs.readFileSync(settingsFile(dir), 'utf8'); } catch { return ''; } };
const readSettings = (dir) => { try { return JSON.parse(readRaw(dir)); } catch { return {}; } };
const inputOf = (html, name) => (html.match(/<input\b[^>]*>/g) || []).find(i => new RegExp(`name="${name}"`).test(i));

test('#107 settings: uploadMaxMB defaults to 5, is saved as a number, an empty field resets it, no environment variable', async (t) => {
    await withStudio({}, async ({ post, base, userDir, page }) => {
        const save = (fields) => post(SAVE, { 'data-t-redirect': BACK, ...fields });
        const source = async () => {
            const html = await page('/probe-settings.html?project=u');
            return JSON.parse(html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s)[1]).data.s;
        };
        await t.test('nothing saved: default 5, not saved, no environment variable', async () => {
            fs.rmSync(settingsFile(userDir), { force: true });
            const s = await source();
            assert.strictEqual(s.uploadMaxMB, undefined);
            assert.strictEqual(s.effective.uploadMaxMB, 5);
            assert.strictEqual(s.defaults.uploadMaxMB, 5);
            assert.ok(!s.env.uploadMaxMB, 'no env var: ' + JSON.stringify(s.env.uploadMaxMB));
        });
        await t.test('a saved value is written as a number and reported', async () => {
            fs.rmSync(settingsFile(userDir), { force: true });
            const r = await save({ uploadMaxMB: '12' });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(errOf(r), null);
            assert.strictEqual(readSettings(userDir).uploadMaxMB, 12, 'a number, not a string');
            assert.strictEqual(readSettings(userDir).version, 1);
            const s = await source();
            assert.strictEqual(s.uploadMaxMB, 12);
            assert.strictEqual(s.effective.uploadMaxMB, 12);
            assert.strictEqual(s.defaults.uploadMaxMB, 5);
        });
        await t.test('an empty or blank field resets it to the default; the other settings stay', async () => {
            for (const blank of ['', '   ']) {
                writeSettings(userDir, { version: 1, uploadMaxMB: 12, maxLimit: 33 });
                const r = await save({ uploadMaxMB: blank });
                assert.strictEqual(errOf(r), null, JSON.stringify(blank));
                const s = readSettings(userDir);
                assert.ok(!('uploadMaxMB' in s), 'key removed');
                assert.strictEqual(s.maxLimit, 33);
                assert.strictEqual((await source()).effective.uploadMaxMB, 5);
            }
        });
        await t.test('a field that is not submitted is left alone', async () => {
            writeSettings(userDir, { version: 1, uploadMaxMB: 7 });
            await save({ maxLimit: '9' });
            assert.strictEqual(readSettings(userDir).uploadMaxMB, 7);
        });
        await t.test('1 and 100 are accepted', async () => {
            for (const v of [1, 100]) {
                writeSettings(userDir, { version: 1 });
                const r = await save({ uploadMaxMB: String(v) });
                assert.strictEqual(errOf(r), null, String(v));
                assert.strictEqual(readSettings(userDir).uploadMaxMB, v);
            }
        });
        await t.test('invalid values go back with ?error= and nothing is written', async () => {
            writeSettings(userDir, { version: 1, uploadMaxMB: 11 });
            const before = readRaw(userDir);
            for (const v of ['0', '-1', '-3', '1.5', 'abc', '1e1', '0x10', '12abc', '101', '1000', '99999999999999999999']) {
                const r = await save({ uploadMaxMB: v });
                assert.strictEqual(r.status, 303, v);
                assert.ok(errOf(r), `error for ${JSON.stringify(v)}`);
                assert.strictEqual(readRaw(userDir), before, `file unchanged after ${JSON.stringify(v)}`);
            }
        });
        await t.test('one bad value refuses the whole save', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 5 });
            const before = readRaw(userDir);
            const r = await save({ maxLimit: '6', uploadMaxMB: '0' });
            assert.ok(errOf(r));
            assert.strictEqual(readRaw(userDir), before);
        });
        await t.test('a JSON save: a number is accepted, null resets, anything else is an error', async () => {
            const json = (v) => fetch(base + SAVE, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadMaxMB: v, 'data-t-redirect': BACK }) });
            writeSettings(userDir, { version: 1, uploadMaxMB: 11 });
            for (const v of [[1], true, {}, 0, 101]) {
                const r = await json(v);
                assert.ok(errOf(r), JSON.stringify(v));
                assert.strictEqual(readSettings(userDir).uploadMaxMB, 11);
            }
            assert.strictEqual(errOf(await json(25)), null);
            assert.strictEqual(readSettings(userDir).uploadMaxMB, 25);
            assert.strictEqual(errOf(await json(null)), null);
            assert.ok(!('uploadMaxMB' in readSettings(userDir)));
        });
        await t.test('invalid values in the file are ignored (the default applies) and valid neighbours stay', async () => {
            for (const bad of [0, -1, 1.5, '7', null, true, [], {}, 101, 1e300]) {
                writeSettings(userDir, { version: 1, uploadMaxMB: bad, maxLimit: 77 });
                const s = await source();
                assert.strictEqual(s.effective.uploadMaxMB, 5, JSON.stringify(bad));
                assert.strictEqual(s.uploadMaxMB, undefined, `${JSON.stringify(bad)} is not reported as saved`);
                assert.strictEqual(s.effective.maxLimit, 77);
            }
        });
    });
});

test('#107 settings screen: "Max upload size (MB)" is one number field in the settings form, with its hint and the saved value', async (t) => {
    await withStudio({}, async ({ post, base, userDir, page }) => {
        await t.test('label, number input (1 to 100) and hint in the one settings form', async () => {
            writeSettings(userDir, { version: 1 });
            const html = await page(BACK);
            const forms = (html.match(/<form\b[^>]*>/g) || []).filter(f => /action="\/_sys\/studio\/settings\?project=u"/.test(f));
            assert.strictEqual(forms.length, 1, 'still one form');
            assert.ok(html.includes('Max upload size (MB)'), 'the label');
            const input = inputOf(html, 'uploadMaxMB');
            assert.ok(input, 'input name="uploadMaxMB"');
            assert.match(input, /type="number"/);
            assert.ok(!/value="[^"]+"/.test(input), `empty when nothing is saved: ${input}`);
            assert.match(input, /min="1"/);
            assert.match(input, /max="100"/);
            assert.ok(html.includes('Largest size of one uploaded file.'), 'the hint');
            assert.match(html, /Default: 5\b/);
            assert.ok(!html.includes('{settings') && !html.includes('{project'), 'no unresolved placeholders');
        });
        await t.test('the saved value is prefilled and the form saves it (round trip)', async () => {
            writeSettings(userDir, { version: 1, uploadMaxMB: 12 });
            assert.match(inputOf(await page(BACK), 'uploadMaxMB'), /value="12"/);
            const r = await post(SAVE, { 'data-t-redirect': BACK, uploadMaxMB: '30' });
            assert.strictEqual(errOf(r), null);
            assert.strictEqual(readSettings(userDir).uploadMaxMB, 30);
            assert.match(inputOf(await page(BACK), 'uploadMaxMB'), /value="30"/);
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Studio Data screen
// ---------------------------------------------------------------------------------------------
test('#107 Studio Data: a file value is shown as a link with the file name, no file input is offered, an update keeps the stored file', async (t) => {
    const DOCS = '<html lang="en"><body><form method="POST" action="/_sys/data/docs.json" enctype="multipart/form-data"><label for="f-title">Title</label><input id="f-title" name="title"><label for="f-cover">Cover</label><input id="f-cover" type="file" name="cover" accept="image/*"></form></body></html>';
    const cover = { url: URL1, name: 'cover-r1.png', size: 10, type: 'image/png' };
    await withStudio({ userFiles: { 'docs.html': DOCS }, seed: { docs: [{ id: 'r1', title: 'First', cover }, { id: 'r2', title: 'Second' }] } }, async ({ post, userDir, page }) => {
        const ENT = '/data/entity.html?project=u&entity=docs';
        const html = await page(ENT);
        const doc = dom(html);
        await t.test('the record with a file shows a link whose text is the file name and whose address is the file URL', () => {
            const link = Array.from(doc.querySelectorAll('a')).find(a => text(a) === 'cover-r1.png');
            assert.ok(link, 'a link with the file name');
            // the Studio server has no /_sys/files/: the link goes to its own route that serves the project's file
            assert.strictEqual(link.getAttribute('href'), '/_sys/studio/files/AAAAAAAAAAAAAAAAAAAAAA?project=u');
            assert.ok(!html.includes('[object Object]'), 'the raw object is never printed');
            assert.strictEqual(Array.from(doc.querySelectorAll('a')).filter(a => (a.getAttribute('href') || '').includes('/_sys/studio/files/')).length, 1, 'the record without a file has no link');
        });
        await t.test('no form of a record has a file input (files cannot be sent from the Data screen); the only one is that of the import (#131)', () => {
            assert.deepStrictEqual(Array.from(doc.querySelectorAll('input[type="file"]'), i => i.closest('form').getAttribute('action')), ['/_sys/studio/transfer/import?project=u&entity=docs']);
        });
        await t.test('submitting the edit form as a browser does keeps the stored file', async () => {
            const form = Array.from(doc.querySelectorAll('form')).find(f => /\/_sys\/studio\/records\/update\?project=u&entity=docs&id=r1/.test(f.getAttribute('action') || ''));
            assert.ok(form, 'the edit form of r1');
            const fields = {};
            for (const el of form.querySelectorAll('input[name],textarea[name],select[name]')) {
                const type = (el.getAttribute('type') || '').toLowerCase();
                if (['submit', 'button'].includes(type)) continue;
                if ((type === 'checkbox' || type === 'radio') && !el.checked) continue;
                fields[el.getAttribute('name')] = type === 'file' ? '' : el.value; // an empty file input sends an empty string
            }
            fields.title = 'Changed';
            const r = await post(form.getAttribute('action'), fields);
            assert.strictEqual(r.status, 303);
            assert.strictEqual(errOf(r), null, errOf(r));
            const dbm = await db.openProject(userDir);
            try {
                const [rec] = await dbm.find('docs', { id: 'r1' });
                assert.strictEqual(rec.title, 'Changed', 'the update ran');
                assert.deepStrictEqual(rec.cover, cover, 'the file value is untouched');
            } finally { await dbm.close(); }
        });
    });
});

// ---------------------------------------------------------------------------------------------
// The scan and the scaffold
// ---------------------------------------------------------------------------------------------
test('#107 scan: a file field records its accept (the write form scan and the project scan)', () => {
    const html = `<html><body><form method="POST" action="/_sys/data/books.json" enctype="multipart/form-data">
  <input name="title"><input type="file" name="cover" accept="image/*" required><input type="file" name="manual" accept=".pdf,.txt"><input type="file" name="any">
</form></body></html>`;
    const forms = scanner.scanWriteForms(html, null, null, null, { page: '/b.html' });
    assert.strictEqual(forms.length, 1);
    const f = forms[0];
    assert.strictEqual(f.types.cover, 'file');
    assert.strictEqual(f.fields.get('cover').type, 'file');
    assert.strictEqual(f.fields.get('cover').required, true);
    assert.strictEqual(f.fields.get('cover').accept, 'image/*');
    assert.strictEqual(f.fields.get('manual').accept, '.pdf,.txt');
    assert.ok(!f.fields.get('any').accept, 'no accept attribute, no accept');
    assert.ok(!f.fields.get('title').accept, 'only file fields have accept');
    assert.deepStrictEqual(f.secret.sort(), ['any', 'cover', 'manual']);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-scan-'));
    try {
        fs.writeFileSync(path.join(dir, 'b.html'), html);
        const schema = scanner.scan(dir).find(s => s.entity === 'books');
        const field = (n) => schema.fields.find(x => x.name === n);
        assert.strictEqual(field('cover').type, 'file');
        assert.strictEqual(field('cover').accept, 'image/*');
        assert.strictEqual(field('manual').accept, '.pdf,.txt');
        assert.ok(!field('any').accept);
        // the scaffold built from the scan carries the accept through
        const edit = dom(scanner.scaffoldFiles(schema)['books/edit.html']);
        assert.strictEqual(edit.querySelector('input[type="file"][name="cover"]').getAttribute('accept'), 'image/*');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const schemaWithFiles = {
    entity: 'products',
    fields: [
        { name: 'id', type: 'string' },
        { name: 'title', type: 'string', required: true, maxlength: 80 },
        { name: 'cover', type: 'file', accept: 'image/*', required: true },
        { name: 'gallery', type: 'file', accept: 'image/png,image/jpeg' },
        { name: 'manual', type: 'file', accept: '.pdf' },
        { name: 'any', type: 'file' }
    ]
};
const scaffold = (schema = schemaWithFiles) => scanner.scaffoldFiles(schema);

test('#107 scaffold edit page: a form with a file field is multipart; each file input has its accept and required', () => {
    const doc = dom(scaffold()['products/edit.html']);
    const forms = doc.querySelectorAll('form');
    assert.strictEqual(forms.length, 2);
    for (const form of forms) {
        assert.strictEqual(form.getAttribute('enctype'), 'multipart/form-data');
        assert.strictEqual(form.getAttribute('method').toLowerCase(), 'post');
        const input = (n) => form.querySelector(`input[type="file"][name="${n}"]`);
        assert.ok(input('cover') && input('gallery') && input('manual') && input('any'), 'four file inputs');
        assert.strictEqual(input('cover').getAttribute('accept'), 'image/*');
        assert.strictEqual(input('gallery').getAttribute('accept'), 'image/png,image/jpeg');
        assert.strictEqual(input('manual').getAttribute('accept'), '.pdf');
        assert.ok(!input('any').hasAttribute('accept'), 'no accept without accept');
        // required only on the create form: an edit without a new file keeps the stored one, so the browser must not demand one
        const isEdit = /_method=PUT/.test(form.getAttribute('action'));
        assert.strictEqual(input('cover').hasAttribute('required'), !isEdit);
        assert.ok(!input('manual').hasAttribute('required'));
        assert.ok(!input('cover').hasAttribute('maxlength') && !input('cover').hasAttribute('pattern'));
        // still linked to a label and followed by its error paragraph (#120)
        assert.strictEqual(input('cover').getAttribute('id'), 'f-cover');
        assert.ok(form.querySelector('label[for="f-cover"]'));
        assert.ok(form.querySelector('p[data-t-if="_sys.errors.cover"]'));
    }
    // the PUT form keeps its method override
    assert.match(forms[0].getAttribute('action'), /_method=PUT/);
});

test('#107 scaffold edit page: the current file is shown as a link, only when there is one', () => {
    const doc = dom(scaffold()['products/edit.html']);
    const edit = doc.querySelector('form[data-t-scope]');
    assert.ok(edit, 'the edit form');
    for (const name of ['cover', 'gallery', 'manual', 'any']) {
        const link = Array.from(edit.querySelectorAll('a')).find(a => new RegExp(`\\{[^}]*\\b${name}\\.url\\}`).test(a.getAttribute('href') || ''));
        assert.ok(link, `${name}: a link to the current file`);
        assert.match(link.textContent, new RegExp(`\\{[^}]*\\b${name}\\.name\\}`), `${name}: the file name is the link text`);
        const guard = link.closest('[data-t-if]');
        assert.ok(guard && edit.contains(guard) && new RegExp(`\\b${name}\\b`).test(guard.getAttribute('data-t-if')), `${name}: guarded by data-t-if="...${name}..."`);
    }
});

test('#107 scaffold list page: an image field shows <img>, any other file a link with its name; never the raw object', () => {
    const doc = dom(scaffold()['products/index.html']);
    const row = doc.querySelector('tr[data-t-list]');
    assert.ok(row, 'the list row');
    const img = (n) => Array.from(row.querySelectorAll('img')).find(i => new RegExp(`\\{[^}]*\\b${n}\\.url\\}`).test(i.getAttribute('src') || ''));
    const link = (n) => Array.from(row.querySelectorAll('a')).find(a => new RegExp(`\\{[^}]*\\b${n}\\.url\\}`).test(a.getAttribute('href') || ''));
    for (const n of ['cover', 'gallery']) {
        assert.ok(img(n), `${n} (accept mentions image/): an <img>`);
        assert.strictEqual(img(n).getAttribute('alt'), '', `${n}: alt=""`);
        assert.ok(img(n).closest('[data-t-if]'), `${n}: guarded`);
    }
    for (const n of ['manual', 'any']) {
        assert.ok(!img(n), `${n}: no <img>`);
        assert.ok(link(n), `${n}: a link`);
        assert.match(link(n).textContent, new RegExp(`\\{[^}]*\\b${n}\\.name\\}`), `${n}: the name is the link text`);
        assert.ok(link(n).closest('[data-t-if]'), `${n}: guarded`);
    }
    const html = scaffold()['products/index.html'];
    assert.ok(!/\{products\.(?:cover|gallery|manual|any)\}/.test(html), 'a file object is never printed as one value');
    assert.ok(/\{products\.title\}/.test(html), 'other fields as before');
    assert.strictEqual(doc.querySelectorAll('thead th').length, 6, 'a column per field (not the id) and the actions');
});

test('#107 scaffold: without a file field nothing changes (no enctype, same fields), and only documented attributes are used', () => {
    const plain = { entity: 'posts', fields: [{ name: 'id' }, { name: 'title', type: 'string', required: true, maxlength: 80 }] };
    const out = scanner.scaffoldFiles(plain);
    for (const f of dom(out['posts/edit.html']).querySelectorAll('form')) assert.ok(!f.hasAttribute('enctype'), 'no enctype');
    assert.ok(!/type="file"/.test(out['posts/edit.html']));
    for (const html of [...Object.values(scaffold()), ...Object.values(out)]) {
        for (const attr of dataAttrs(html)) assert.ok(DOCUMENTED.has(attr), `${attr} is not documented in attributes.md`);
        assert.ok(!/<script\b(?![^>]*src=)/i.test(html), 'no inline script');
    }
});

test('#107 scaffold: the generated pages render with a file (image, link) and without (nothing, no empty src or href)', async () => {
    const files = scaffold();
    await H.withUploadServer({
        files: { 'products/index.html': files['products/index.html'], 'products/edit.html': files['products/edit.html'] },
        seed: { products: [
            { id: 'r1', title: 'WithFiles', cover: { url: URL1, name: 'cover.png', size: 1, type: 'image/png' }, manual: { url: '/_sys/files/BBBBBBBBBBBBBBBBBBBBBB', name: 'manual<b>x</b>.pdf', size: 1, type: 'application/pdf' } },
            { id: 'r2', title: 'NoFiles' }
        ] }
    }, async (c) => {
        const list = dom(await (await c.get('/products/index.html')).text());
        const rows = Array.from(list.querySelectorAll('tbody tr'));
        const rowOf = (title) => rows.find(r => text(r).includes(title));
        const r1 = rowOf('WithFiles'), r2 = rowOf('NoFiles');
        assert.ok(r1 && r2);
        assert.strictEqual(r1.querySelectorAll(`img[src="${URL1}"]`).length, 1, 'the image of r1');
        const pdfLink = Array.from(r1.querySelectorAll('a')).find(a => a.getAttribute('href') === '/_sys/files/BBBBBBBBBBBBBBBBBBBBBB');
        assert.ok(pdfLink, 'the document link of r1');
        assert.strictEqual(pdfLink.textContent, 'manual<b>x</b>.pdf', 'the name is text, not markup');
        assert.strictEqual(r1.querySelectorAll('b').length, 0);
        assert.strictEqual(r2.querySelectorAll('img').length, 0, 'no image for a record without a file');
        assert.ok(!Array.from(r2.querySelectorAll('a')).some(a => (a.getAttribute('href') || '').startsWith('/_sys/files/') || a.getAttribute('href') === ''), 'no file link and no empty link for r2');
        assert.ok(!list.documentElement.outerHTML.includes('[object Object]'));
        assert.ok(!/\{products\./.test(list.documentElement.outerHTML.replace(/<script[\s\S]*?<\/script>/g, '')), 'no placeholder is left');

        const withFile = dom(await (await c.get('/products/edit.html?id=r1')).text());
        const current = Array.from(withFile.querySelectorAll('form[data-t-scope] a, form a')).filter(a => (a.getAttribute('href') || '') === URL1);
        assert.ok(current.length >= 1, 'the edit page links the current file');
        assert.strictEqual(text(current[0]), 'cover.png');
        const without = dom(await (await c.get('/products/edit.html?id=r2')).text());
        assert.ok(!Array.from(without.querySelectorAll('a')).some(a => /_sys\/files/.test(a.getAttribute('href') || '')), 'no link for a record without a file');
        assert.strictEqual(without.querySelectorAll('form[enctype="multipart/form-data"]').length >= 1, true);
    });
});

// ---------------------------------------------------------------------------------------------
// #108: the inbox page, the SSR data and the mail
// ---------------------------------------------------------------------------------------------
const CONTACT_FORM = `<form method="POST" action="/_sys/data/contacts.json" enctype="multipart/form-data" data-t-access="public" data-t-notify data-t-redirect="/thanks.html">
  <label for="f-name">お名前</label><input id="f-name" name="name" required>
  <label for="f-pw">パスワード</label><input id="f-pw" type="password" name="pw">
  <label for="f-up">添付</label><input id="f-up" type="file" name="upload">
  <button>送信</button></form>`;
const CONTACT_PAGE = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>連絡</title></head><body>${CONTACT_FORM}</body></html>`;

const contactSchema = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-inbox-'));
    try {
        fs.writeFileSync(path.join(dir, 'contact.html'), CONTACT_PAGE);
        const schema = scanner.scan(dir).find(s => s.entity === 'contacts');
        const form = scanner.scanWriteForms(CONTACT_PAGE, null, null, null, { page: '/contact.html' })[0];
        return { schema, labels: form.labels };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test('#107 inboxFile: a file field is a guarded link with the file name; a password field is still left out', () => {
    const { schema, labels } = contactSchema();
    const html = scanner.inboxFile(schema, { lang: 'ja', labels });
    const doc = dom(html);
    const name = doc.querySelector('[data-t-source]').getAttribute('data-t-source');
    const link = Array.from(doc.querySelectorAll('a')).find(a => new RegExp(`^\\{${name}\\.upload\\.url\\}$`).test(a.getAttribute('href') || ''));
    assert.ok(link, 'a link to {x.upload.url}');
    assert.strictEqual(link.textContent.trim(), `{${name}.upload.name}`);
    const guard = link.closest('[data-t-if]');
    assert.ok(guard && guard.getAttribute('data-t-if').includes('upload'), 'guarded with data-t-if on the file field');
    assert.ok(Array.from(doc.querySelectorAll('dt')).some(e => text(e) === '添付'), 'its label');
    assert.ok(!html.includes(`${name}.pw}`) && !html.includes('パスワード'), 'the password field is not shown');
    assert.ok(!html.includes(`{${name}.upload}`), 'never the raw object');
    for (const attr of dataAttrs(html)) assert.ok(DOCUMENTED.has(attr), attr);
});

test('#107 inbox page: a record with a file shows the link with the name (as text), one without shows no link', async () => {
    const { schema, labels } = contactSchema();
    await H.withUploadServer({
        files: { 'contact.html': CONTACT_PAGE, 'contacts/inbox.html': scanner.inboxFile(schema, { lang: 'ja', labels }), 'thanks.html': H.page('en', 'ok') },
        seed: { contacts: [
            { id: 'c1', name: 'With', received_at: '2026-01-02T00:00:00.000Z', upload: fileValue('cv<i>x</i>.pdf') },
            { id: 'c2', name: 'Without', received_at: '2026-01-01T00:00:00.000Z' }
        ] }
    }, async (c) => {
        const doc = dom(await (await c.get('/contacts/inbox.html')).text());
        const items = Array.from(doc.querySelectorAll('.inbox-item'));
        assert.strictEqual(items.length, 2);
        const [withFile, without] = items;
        const link = withFile.querySelector(`a[href="${URL1}"]`);
        assert.ok(link, 'the link');
        assert.strictEqual(link.textContent.trim(), 'cv<i>x</i>.pdf', 'escaped');
        assert.strictEqual(withFile.querySelectorAll('i').length, 0);
        assert.ok(!Array.from(without.querySelectorAll('a')).some(a => (a.getAttribute('href') || '') === '' || /_sys\/files/.test(a.getAttribute('href'))), 'no link');
    });
});

test('#107 SSR data of a notify entity: a password is never handed to pages; a file only to the administrator (always in dev mode)', async (t) => {
    const PAGE = `<html><body><link data-t-source="contacts" href="_sys/data/contacts.json"><link data-t-source="gallery" href="_sys/data/gallery.json">
<ul><li data-t-list="contacts">[{contacts.name}|{contacts.pw}|{contacts.upload.name}|{contacts.upload.url}]</li></ul>
<ul><li data-t-list="gallery">[{gallery.title}|{gallery.photo.name}|{gallery.photo.url}]</li></ul></body></html>`;
    const seed = {
        contacts: [{ id: 'c1', name: 'Person', pw: 'PW-SECRET-1', upload: fileValue('FILENAME-MARK.pdf') }],
        gallery: [{ id: 'g1', title: 'Pic', photo: fileValue('PHOTO-MARK.png', '/_sys/files/GGGGGGGGGGGGGGGGGGGGGG') }]
    };
    const files = { 'contact.html': CONTACT_PAGE, 'thanks.html': H.page('en', 'ok'), 'view.html': PAGE };
    await t.test('production, anonymous: no password, no file of the notify entity; other entities as usual', async () => {
        await H.withUploadServer({ dev: false, password: true, files, seed }, async (c) => {
            const html = await (await c.get('/view.html')).text();
            assert.ok(html.includes('Person'), 'the record itself is there');
            assert.ok(!html.includes('PW-SECRET-1'), 'the password is never handed out');
            assert.ok(!html.includes('FILENAME-MARK') && !html.includes(URL1), 'nor the file (page and state)');
            assert.ok(html.includes('PHOTO-MARK.png') && html.includes('/_sys/files/GGGGGGGGGGGGGGGGGGGGGG'), 'the files of other entities are handed out as usual');
        });
    });
    await t.test('production, the logged-in administrator: the file is there, the password still is not', async () => {
        await H.withUploadServer({ dev: false, password: true, files, seed }, async (c) => {
            const html = await (await c.get('/view.html', await c.login())).text();
            assert.ok(html.includes('FILENAME-MARK.pdf') && html.includes(URL1), 'the file');
            assert.ok(!html.includes('PW-SECRET-1'), 'no password');
        });
    });
    await t.test('dev mode without login: the file is there, the password is not', async () => {
        await H.withUploadServer({ dev: true, files, seed }, async (c) => {
            const html = await (await c.get('/view.html')).text();
            assert.ok(html.includes('FILENAME-MARK.pdf'), 'the file in dev mode');
            assert.ok(!html.includes('PW-SECRET-1'), 'no password');
        });
    });
});

test('#107 notify: the mail shows a file field as "label: name" (never a URL), the webhook carries no file, a field without a file has no line', async () => {
    const PAGE = N.page('ja', `<form id="c" method="POST" action="/_sys/data/enquiries.json" enctype="multipart/form-data" data-t-access="public" data-t-notify data-t-redirect="/thanks.html">
  <label for="f-name">お名前</label><input id="f-name" name="name" required>
  <label for="f-doc">添付書類</label><input id="f-doc" type="file" name="doc">
  <label for="f-pw">合言葉</label><input id="f-pw" type="password" name="pw">
  <button>送信</button></form>`);
    await N.withNotifyServer({ webhookUrl: 'https://hooks.example.test/h', files: { 'contact-file.html': PAGE } }, async ({ base, raw, token, mails, hooks, idle, records, logs }) => {
        const send = async (parts) => {
            const ts = await token('/contact-file.html');
            const r = await raw(`${base}/_sys/data/enquiries.json`, {
                method: 'POST', body: H.formData([...parts, { name: 'data-t-ts', value: ts }, { name: 'data-t-redirect', value: '/thanks.html' }]),
                headers: { Origin: base, Referer: base + '/contact-file.html', Accept: 'text/html' }
            });
            assert.ok(r.status >= 300 && r.status < 400 && !/[?&]error=/.test(r.headers.get('location') || ''), `${r.status} ${r.headers.get('location')}`);
            await idle();
        };
        await send([{ name: 'name', value: '田中' }, { name: 'pw', value: 'WORD-MARKER-9' }, { name: 'doc', file: H.pdf('x'), filename: '履歴書-マーク.pdf', type: 'application/pdf' }]);
        assert.strictEqual(mails.length, 1);
        const lines = N.lines(mails[0].text).split('\n');
        const nameAt = lines.indexOf('お名前: 田中');
        const docAt = lines.indexOf('添付書類: 履歴書-マーク.pdf');
        assert.ok(nameAt >= 0, 'the name line');
        assert.ok(docAt > nameAt, 'the file line, after the name, in form order: ' + JSON.stringify(lines));
        assert.ok(!mails[0].text.includes('/_sys/files') && !mails[0].text.includes('WORD-MARKER-9') && !/application\/pdf/.test(mails[0].text), 'no URL, type or password in the mail');
        assert.strictEqual(hooks.length, 1);
        const record = hooks[0].body.record;
        assert.ok(record && record.name === '田中');
        assert.ok(!('doc' in record) && !('pw' in record), 'a file is secret for the webhook: ' + JSON.stringify(record));
        assert.ok(!JSON.stringify(hooks[0].body).includes('/_sys/files') && !JSON.stringify(hooks[0].body).includes('履歴書'));
        assert.ok(!logs.some(l => l.includes('履歴書') || l.includes('WORD-MARKER')), 'no file name in the logs');
        const [saved] = await records('enquiries');
        assert.strictEqual(saved.doc.name, '履歴書-マーク.pdf');

        await send([{ name: 'name', value: '佐藤' }]);
        assert.strictEqual(mails.length, 2);
        const second = N.lines(mails[1].text).split('\n');
        assert.ok(second.includes('お名前: 佐藤'));
        assert.ok(!second.some(l => l.startsWith('添付書類')), 'no line for a file that was not sent: ' + JSON.stringify(second));
        assert.ok(!mails[1].text.includes('undefined') && !mails[1].text.includes('[object Object]'));
    });
});

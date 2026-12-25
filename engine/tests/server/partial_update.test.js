import { test } from 'node:test';
import assert from 'node:assert';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createRequire } from 'module';
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'url';

// Issue #123: PUT is a partial update. Only submitted fields (plus fields the form lists in `data-t-fields` but did
// not submit) are rewritten; everything else keeps its stored value. See docs/ja/data-api.md「部分更新（PUT）」.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3').verbose();

const fetch = (url, opts = {}) => globalThis.fetch(url, { ...opts, headers: { Connection: 'close', ...(opts.headers || {}) } });
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const JSON_H = { 'Content-Type': 'application/json' };
const PUT = '?_method=PUT';

async function withProject(files, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-partial-'));
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    const server = new EngineServer(0, () => {}, { sqlite3 });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const api = (entity, qs = '') => `${base}/_sys/data/${entity}.json${qs}`;
    const sameOrigin = { Origin: base };
    // (without the created / updated times, #122, which have their own tests)
    const row = async (entity, id) => {
        const r = (await db.find(entity, {})).find(x => String(x.id) === String(id));
        if (r) { delete r._created_at; delete r._updated_at; }
        return r;
    };
    // body: object or array of [k, v] pairs (repeated keys)
    const postForm = (entity, body, qs = '') => fetch(api(entity, qs), {
        method: 'POST', headers: { ...FORM_H, ...sameOrigin }, redirect: 'manual',
        body: new URLSearchParams(Array.isArray(body) ? body : Object.entries({ 'data-t-redirect': '/thanks.html', ...body })).toString()
    });
    const sendJson = (entity, data, qs = '', method = 'PUT') => fetch(api(entity, qs), {
        method, headers: { ...JSON_H, Accept: 'application/json', ...sameOrigin }, redirect: 'manual', body: JSON.stringify(data)
    });
    const page = async (p) => (await fetch(base + p)).text();
    try {
        await fn({ dir, base, api, row, postForm, sendJson, page });
    } finally {
        await server.stop();
        for (let i = 0; i < 5; i++) {
            try { fs.rmSync(dir, { recursive: true, force: true }); break; }
            catch { await new Promise(r => setTimeout(r, 100)); }
        }
    }
}

function assertAccepted(res, msg = '') {
    assert.ok(res.status >= 200 && res.status < 400, `${msg} expected success, got ${res.status}`);
    assert.ok(!/[?&]error=/.test(res.headers.get('location') || ''), `${msg} unexpected error: ${res.headers.get('location')}`);
}
function assertFormRejected(res, re, msg = '') {
    assert.strictEqual(res.status, 303, `${msg} expected 303, got ${res.status}`);
    const loc = res.headers.get('location') || '';
    assert.match(loc, /[?&]error=[^&]+/, `${msg} Location should carry an error: ${loc}`);
    if (re) assert.match(decodeURIComponent(loc.replace(/\+/g, ' ')), re, msg);
}

const EDIT = `<html><body>
<form method="POST" action="_sys/data/posts.json?_method=PUT" data-t-redirect="/thanks.html">
<input type="hidden" name="id" value="p1">
<input name="title" value="T">
<textarea name="body">B</textarea>
<input type="number" name="price" value="5">
<input type="checkbox" name="featured" value="true" checked>
<input type="checkbox" name="tags" value="a" checked><input type="checkbox" name="tags" value="b">
<select name="cats" multiple><option value="x" selected>x</option><option value="y">y</option></select>
<input type="radio" name="size" value="s"><input type="radio" name="size" value="l">
<input name="meta.isbn" value="i">
<div data-t-if="_sys.query.show"><input name="shown"></div>
<input name="locked" value="z" disabled>
</form></body></html>`;

const SEED = {
    title: 'Old', body: 'Body', price: 9, featured: true, tags: ['a', 'b'], cats: ['x'], size: 'l',
    meta: { isbn: '111', pages: 10 }, shown: 'S', locked: 'L', extra: 'E'
};

test('toggle form (id + status only) keeps title and body', async () => {
    const files = {
        'edit.html': EDIT.replace('action="_sys/data/posts.json?_method=PUT"', 'action="_sys/data/posts.json?_method=PUT"'),
        'toggle.html': '<html><body><form method="POST" action="_sys/data/posts.json?_method=PUT"><input type="hidden" name="id" value="p1"><input type="hidden" name="status" value="draft"><button>x</button></form></body></html>'
    };
    await withProject(files, async ({ postForm, row }) => {
        await db.save('posts', 'p1', { title: 'Keep', body: 'Body', status: 'public' });
        assertAccepted(await postForm('posts', { id: 'p1', status: 'draft' }, PUT));
        assert.deepStrictEqual(await row('posts', 'p1'), { id: 'p1', title: 'Keep', body: 'Body', status: 'draft' });
    });
});

test('PUT keeps unsubmitted fields (form post without data-t-fields) and creates a missing id', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ postForm, row }) => {
        await db.save('posts', 'p1', SEED);
        assertAccepted(await postForm('posts', { id: 'p1', title: 'New' }, PUT));
        const r = await row('posts', 'p1');
        assert.strictEqual(r.title, 'New');
        for (const k of ['body', 'price', 'featured', 'tags', 'cats', 'size', 'shown', 'locked', 'extra']) {
            assert.deepStrictEqual(r[k], SEED[k], `${k} should be kept`);
        }
        assertAccepted(await postForm('posts', { id: 'fresh', title: 'Made' }, PUT));
        const f = await row('posts', 'fresh');
        assert.strictEqual(f.title, 'Made');
    });
});

test('JSON PUT is partial: unsent fields are kept, sent ones replaced', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ sendJson, row }) => {
        await db.save('posts', 'p1', SEED);
        const res = await sendJson('posts', { id: 'p1', title: 'J', featured: false }, '', 'PUT');
        assert.ok(res.status >= 200 && res.status < 400, `status ${res.status}`);
        const r = await row('posts', 'p1');
        assert.strictEqual(r.title, 'J');
        assert.strictEqual(r.featured, false);
        for (const k of ['body', 'price', 'tags', 'cats', 'meta', 'extra']) assert.deepStrictEqual(r[k], SEED[k], `${k} should be kept`);
    });
});

test('nested dot fields merge into the stored object; arrays are replaced whole', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ postForm, row }) => {
        await db.save('posts', 'p1', SEED);
        assertAccepted(await postForm('posts', [['id', 'p1'], ['meta.isbn', '222'], ['tags', 'b'], ['data-t-redirect', '/t']], PUT));
        const r = await row('posts', 'p1');
        assert.deepStrictEqual(r.meta, { isbn: '222', pages: 10 });
        assert.deepStrictEqual(r.tags, ['b']);
    });
});

test('empty text stores "" and an empty type=number field removes the field', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ postForm, row }) => {
        await db.save('posts', 'p1', SEED);
        assertAccepted(await postForm('posts', { id: 'p1', body: '', price: '' }, PUT));
        const r = await row('posts', 'p1');
        assert.strictEqual(r.body, '');
        assert.ok(!('price' in r), `price should be removed: ${JSON.stringify(r)}`);
        assert.strictEqual(r.title, 'Old');
    });
});

test('data-t-fields: listed-but-unsent single checkbox -> false, other listed fields removed, unlisted kept', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ postForm, row }) => {
        await db.save('posts', 'p1', SEED);
        assertAccepted(await postForm('posts', { id: 'p1', title: 'N', 'data-t-fields': 'title,featured,tags,cats,size,price' }, PUT));
        const r = await row('posts', 'p1');
        assert.strictEqual(r.title, 'N');
        assert.strictEqual(r.featured, false);
        for (const k of ['tags', 'cats', 'size', 'price']) assert.ok(!(k in r), `${k} should be removed: ${JSON.stringify(r)}`);
        assert.ok(!('data-t-fields' in r), 'data-t-fields must never be stored');
        assert.ok(!('data-t-redirect' in r));
        for (const k of ['body', 'meta', 'shown', 'locked', 'extra']) assert.deepStrictEqual(r[k], SEED[k], `${k} should be kept`);
    });
});

test('data-t-fields: a submitted listed field is stored normally', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ postForm, row }) => {
        await db.save('posts', 'p1', { ...SEED, featured: false });
        assertAccepted(await postForm('posts', { id: 'p1', featured: 'true', 'data-t-fields': 'featured' }, PUT));
        assert.strictEqual((await row('posts', 'p1')).featured, true);
    });
});

test('rendered edit form posted as a browser would: marker lists the right names; unchecked/emptied fields clear, others stay', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ base, api, page, row }) => {
        await db.save('posts', 'p1', SEED);
        const html = await page('/edit.html');
        const dom = new JSDOM(html);
        const form = dom.window.document.querySelector('form');
        const markers = form.querySelectorAll('input[name="data-t-fields"]');
        assert.strictEqual(markers.length, 1, 'exactly one data-t-fields hidden input in SSR output');
        assert.strictEqual(markers[0].getAttribute('type'), 'hidden');
        const names = markers[0].getAttribute('value').split(',').filter(Boolean);
        assert.deepStrictEqual([...new Set(names)].sort(),
            ['body', 'cats', 'featured', 'meta.isbn', 'price', 'size', 'tags', 'title']);
        for (const bad of ['id', 'data-t-redirect', 'data-t-fields', 'shown', 'locked']) assert.ok(!names.includes(bad), `${bad} must not be listed`);

        // user unchecks "featured" and the "tags" boxes, deselects the multi-select, edits the title
        form.querySelector('[name="featured"]').checked = false;
        form.querySelectorAll('[name="tags"]').forEach(c => { c.checked = false; });
        form.querySelectorAll('[name="cats"] option').forEach(o => { o.selected = false; });
        form.querySelector('[name="title"]').value = 'Edited';
        const params = new URLSearchParams();
        for (const [k, v] of new dom.window.FormData(form)) params.append(k, v);
        assert.ok(!params.has('featured') && !params.has('cats'));
        const res = await fetch(api('posts', PUT), { method: 'POST', headers: { ...FORM_H, Origin: base }, body: params.toString(), redirect: 'manual' });
        assertAccepted(res);
        const r = await row('posts', 'p1');
        assert.strictEqual(r.title, 'Edited');
        assert.strictEqual(r.featured, false);
        assert.ok(!('cats' in r), 'emptied multi-select removed');
        assert.ok(!('tags' in r), 'unchecked group removed');
        assert.strictEqual(r.body, 'B', 'textarea posted with its rendered value');
        assert.strictEqual(r.shown, 'S', 'field in a false data-t-if keeps its value');
        assert.strictEqual(r.locked, 'L', 'disabled field keeps its value');
        assert.strictEqual(r.extra, 'E');
        assert.strictEqual(r.meta.pages, 10);
    });
});

test('marker also lists fields inside a data-t-if that rendered', async () => {
    await withProject({ 'edit.html': EDIT }, async ({ page }) => {
        const dom = new JSDOM(await page('/edit.html?show=1'));
        const v = dom.window.document.querySelector('input[name="data-t-fields"]').getAttribute('value').split(',');
        assert.ok(v.includes('shown'), v.join(','));
    });
});

test('plain POST (create) forms and non-PUT forms get no data-t-fields marker', async () => {
    const files = {
        'new.html': '<html><body><form method="POST" action="_sys/data/posts.json" data-t-redirect="/t"><input name="title"><input type="checkbox" name="featured" value="true"></form></body></html>'
    };
    await withProject(files, async ({ page }) => {
        const html = await page('/new.html');
        assert.ok(!/data-t-fields/.test(html), html);
    });
});

test('POST (create) keeps the old rule: unchecked -> false only if every write form has the checkbox', async () => {
    const withBox = '<form method="POST" action="_sys/data/posts.json"><input name="title"><input type="checkbox" name="featured" value="true"></form>';
    const without = '<form method="POST" action="_sys/data/posts.json"><input name="title"></form>';
    await withProject({ 'a.html': `<html><body>${withBox}</body></html>`, 'b.html': `<html><body>${withBox}</body></html>` }, async ({ postForm, row }) => {
        assertAccepted(await postForm('posts', { id: 'c1', title: 'x' }));
        assert.strictEqual((await row('posts', 'c1')).featured, false);
    });
    await withProject({ 'a.html': `<html><body>${withBox}</body></html>`, 'b.html': `<html><body>${without}</body></html>` }, async ({ postForm, row }) => {
        assertAccepted(await postForm('posts', { id: 'c2', title: 'x' }));
        assert.ok(!('featured' in (await row('posts', 'c2'))));
    });
});

test('required is not checked for fields that are neither submitted nor listed', async () => {
    const files = { 'edit.html': '<html><body><form method="POST" action="_sys/data/posts.json?_method=PUT"><input type="hidden" name="id"><input name="title" required><input name="status"></form></body></html>' };
    await withProject(files, async ({ postForm, sendJson, row }) => {
        await db.save('posts', 'p1', { title: 'Keep', status: 'a' });
        assertAccepted(await postForm('posts', { id: 'p1', status: 'b' }, PUT));
        assert.deepStrictEqual(await row('posts', 'p1'), { id: 'p1', title: 'Keep', status: 'b' });
        const res = await sendJson('posts', { id: 'p1', status: 'c' }, '', 'PUT');
        assert.ok(res.status >= 200 && res.status < 400, `JSON status ${res.status}`);
        assert.strictEqual((await row('posts', 'p1')).title, 'Keep');
    });
});

test('a submitted empty required field is still refused', async () => {
    const files = { 'edit.html': '<html><body><form method="POST" action="_sys/data/posts.json?_method=PUT"><input type="hidden" name="id"><input name="title" required></form></body></html>' };
    await withProject(files, async ({ postForm, row }) => {
        await db.save('posts', 'p1', { title: 'Keep' });
        assertFormRejected(await postForm('posts', { id: 'p1', title: '' }, PUT), /title/);
        assert.strictEqual((await row('posts', 'p1')).title, 'Keep');
    });
});

test('a listed required single checkbox that is left unchecked is refused; unlisted it is not checked', async () => {
    const files = { 'edit.html': '<html><body><form method="POST" action="_sys/data/posts.json?_method=PUT"><input type="hidden" name="id"><input name="title"><input type="checkbox" name="agree" value="true" required></form></body></html>' };
    await withProject(files, async ({ postForm, row }) => {
        await db.save('posts', 'p1', { title: 'T', agree: true });
        assertFormRejected(await postForm('posts', { id: 'p1', title: 'T2', 'data-t-fields': 'title,agree' }, PUT), /required/);
        assert.deepStrictEqual(await row('posts', 'p1'), { id: 'p1', title: 'T', agree: true });
        assertAccepted(await postForm('posts', { id: 'p1', title: 'T3' }, PUT));
        const r = await row('posts', 'p1');
        assert.strictEqual(r.title, 'T3');
        assert.strictEqual(r.agree, true);
    });
});

test('Studio data manager update is partial: extras kept, missing schema checkbox -> false', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pu-studio-'));
    const studioDir = path.join(root, 'studio');
    const userDir = path.join(root, 'user');
    const STUDIO_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../studio');
    const copyDir = (s, d) => {
        fs.mkdirSync(d, { recursive: true });
        for (const e of fs.readdirSync(s, { withFileTypes: true })) {
            const sp = path.join(s, e.name), dp = path.join(d, e.name);
            if (e.isDirectory()) copyDir(sp, dp); else fs.copyFileSync(sp, dp);
        }
    };
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'index.html'), `<!DOCTYPE html><html><body>
<form method="POST" action="_sys/data/posts.json" data-t-redirect="index.html">
<input type="text" name="title" required><input type="number" name="views"><input type="checkbox" name="published">
</form></body></html>`);
    const seed = await db.openProject(userDir);
    await seed.save('posts', 'p1', { title: 'Seed', views: 5, published: true, extra: 'x', obj: { a: 1 } });
    await seed.close();
    const server = new EngineServer(0, () => {}, { sqlite3, manageProjects: true });
    try {
        await server.start();
        await server.setCurrentProjectPath(studioDir);
        const base = `http://localhost:${server.port}`;
        const post = (url, fields) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: FORM_H, body: new URLSearchParams(fields).toString() });
        await registerProject(server, { id: 'u', name: 'U', path: userDir, port: '0', status: 'stopped' });
        const ENT = '/data/entity.html?project=u&entity=posts';
        const r = await post('/_sys/studio/records/update?project=u&entity=posts&id=p1', { 'data-t-redirect': ENT, title: 'Renamed' });
        assert.strictEqual(r.status, 303);
        assert.ok(!/error=/.test(r.headers.get('location') || ''), r.headers.get('location'));
        const dbm = await db.openProject(userDir);
        let rec;
        try { rec = (await dbm.find('posts', { id: 'p1' }))[0]; } finally { await dbm.close(); }
        assert.strictEqual(rec.title, 'Renamed');
        assert.strictEqual(rec.published, false, 'schema checkbox missing from the body becomes false');
        assert.strictEqual(rec.extra, 'x', 'field outside the schema is kept');
        assert.deepStrictEqual(rec.obj, { a: 1 }, 'object outside the schema is kept');
    } finally {
        try { await server.stop(); } catch { }
        for (let i = 0; i < 10; i++) {
            try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { await new Promise(r => setTimeout(r, 300)); }
        }
    }
});

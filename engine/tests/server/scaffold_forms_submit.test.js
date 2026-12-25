import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #133: the forms in the Studio scaffold (<entity>/index.html, <entity>/edit.html) must work when a browser submits
// them. A relative action like "_sys/data/posts.json" resolves against the page URL to /posts/_sys/data/posts.json, which
// the project server answers with 404. This test acts like a browser: it resolves each form's action against the page URL
// and POSTs it, then checks the records.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

let tmpRoot, studioDir, userDir;
let studio, studioBase;
let userServer, userBase;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// fs.cpSync is unstable on some Node builds (segfault on Windows); copy manually
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};

const userRecords = async (entity) => {
    const dbm = await db.openProject(userDir);
    try { return await dbm.find(entity, {}); } finally { await dbm.close(); }
};

const studioPost = (url, fields = {}) => fetch(studioBase + url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
});

// Forms of a rendered page, as the browser sees them: resolved action URL + successful controls
const formsOf = async (pagePath) => {
    const pageUrl = userBase + pagePath;
    const res = await fetch(pageUrl);
    assert.strictEqual(res.status, 200, `GET ${pagePath}`);
    const html = await res.text();
    const dom = new JSDOM(html, { url: pageUrl });
    const { document } = dom.window;
    return Array.from(document.querySelectorAll('form')).map(form => {
        const rawAction = form.getAttribute('action') || '';
        const url = new URL(rawAction, pageUrl); // jsdom already unescapes &amp; in attribute values
        const fields = new URLSearchParams();
        for (const [k, v] of new dom.window.FormData(form).entries()) fields.append(k, String(v));
        return { rawAction, url, fields, pageUrl, method: (form.getAttribute('method') || 'GET').toUpperCase() };
    });
};

// Submit like a browser (urlencoded POST, no redirect following, same-origin Origin header)
const submit = (form, overrides = {}) => {
    for (const [k, v] of Object.entries(overrides)) form.fields.set(k, v);
    return fetch(form.url.href, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Origin': userBase,
            'Referer': form.pageUrl
        },
        body: form.fields.toString()
    });
};

const assertWorks = (form, res, label) => {
    assert.ok([302, 303].includes(res.status), `${label}: POST ${form.url.pathname}${form.url.search} answered ${res.status}`);
    assert.ok(form.url.pathname.startsWith('/_sys/data/'),
        `${label}: action "${form.rawAction}" resolves to ${form.url.pathname}, not under /_sys/data/`);
};

before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-sfs-'));
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });

    userDir = path.join(tmpRoot, 'user-proj');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'new-post.html'), `<!DOCTYPE html><html><body>
<form method="POST" action="/_sys/data/posts.json">
  <input type="text" name="title" required maxlength="80">
  <input type="number" name="rank">
  <button type="submit">Save</button>
</form>
</body></html>`);

    // Studio: scaffold the real way
    studio = new EngineServer(0, () => { }, { sqlite3, manageProjects: true }); // injects the sqlite3 driver used by db.openProject
    const seed = await db.openProject(userDir);
    await seed.save('posts', 'p1', { title: 'Seed', rank: 1 });
    await seed.save('posts', 'p2', { title: 'ToDelete', rank: 2 });
    await seed.close();
    await studio.start();
    await studio.setCurrentProjectPath(studioDir);
    studioBase = `http://localhost:${studio.port}`;
    await registerProject(studio, { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });
    const r = await studioPost('/_sys/studio/scaffold?project=u&entity=posts', { 'data-t-redirect': '/data/index.html?project=u&scaffolded=posts' });
    assert.strictEqual(r.status, 303);
    assert.ok(fs.existsSync(path.join(userDir, 'posts', 'index.html')), 'scaffold wrote posts/index.html');
    assert.ok(fs.existsSync(path.join(userDir, 'posts', 'edit.html')), 'scaffold wrote posts/edit.html');

    // Plain project server on the user project (like engine/start.cjs)
    userServer = new EngineServer(0, () => { }, { sqlite3 });
    await userServer.start();
    await userServer.setCurrentProjectPath(userDir);
    userBase = `http://localhost:${userServer.port}`;
});

after(async () => {
    try { if (userServer) await userServer.stop(); } catch (e) { console.error('cleanup user server failed:', e.message); }
    try { if (studio) await studio.stop(); } catch (e) { console.error('cleanup studio failed:', e.message); }
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); break; } catch (e) {
            console.error(`cleanup rm attempt ${i + 1} failed: ${e.message}`);
            await sleep(500);
        }
    }
});

test('scaffolded forms submit successfully when the project is served (#133)', async (t) => {
    await t.test('create: edit.html (no id) posts to the Data API and adds a record', async () => {
        const forms = await formsOf('/posts/edit.html');
        assert.strictEqual(forms.length, 1, 'edit.html has one form');
        const form = forms[0];
        const countBefore = (await userRecords('posts')).length;
        const res = await submit(form, { title: 'Created', rank: '7' });
        assertWorks(form, res, 'create');
        const recordsAfter = await userRecords('posts');
        assert.strictEqual(recordsAfter.length, countBefore + 1, 'a record was added');
        assert.ok(recordsAfter.some(r => r.title === 'Created'), 'new record has the submitted title');
    });

    await t.test('update: edit.html?id=p1 posts (PUT) and changes the seed record', async () => {
        const forms = await formsOf('/posts/edit.html?id=p1');
        assert.strictEqual(forms.length, 1, 'edit.html?id has one form');
        const form = forms[0];
        const res = await submit(form, { title: 'Updated' });
        assertWorks(form, res, 'update');
        const p1 = (await userRecords('posts')).find(r => r.id === 'p1');
        assert.ok(p1, 'p1 still exists');
        assert.strictEqual(p1.title, 'Updated');
    });

    await t.test('delete: index.html delete form posts (DELETE) and removes the record', async () => {
        const forms = await formsOf('/posts/index.html');
        const del = forms.filter(f => /_method=DELETE/i.test(f.url.search) || (f.fields.get('_method') || '').toUpperCase() === 'DELETE');
        assert.ok(del.length >= 1, 'index.html has delete forms');
        const target = del.find(f => /\bp2\b/.test(f.url.search) || f.fields.get('id') === 'p2');
        assert.ok(target, 'a delete form for p2 exists');
        const res = await submit(target);
        assertWorks(target, res, 'delete');
        const ids = (await userRecords('posts')).map(r => r.id);
        assert.ok(!ids.includes('p2'), 'p2 was removed');
        assert.ok(ids.includes('p1'), 'other records are kept');
    });

    await t.test('every form action in the scaffold resolves under /_sys/data/', async () => {
        for (const p of ['/posts/index.html', '/posts/edit.html', '/posts/edit.html?id=p1']) {
            for (const f of await formsOf(p)) {
                assert.ok(f.url.pathname.startsWith('/_sys/data/'), `${p}: "${f.rawAction}" resolves to ${f.url.pathname}`);
            }
        }
    });
});

// Issue #120: a refused send of a scaffolded form comes back to the form with the input kept and the messages shown.
// The Studio scaffold's labels are the field names, the page is <html lang="en">: "title must be at most 80 characters."
const T81 = 'x'.repeat(81);
const flashHeaders = (res) => {
    const c = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).find(x => /^bracify_flash=/.test(x));
    return c ? { Cookie: c.split(';')[0] } : {};
};
const errorTexts = (doc) => Array.from(doc.querySelectorAll('p.error')).map(p => p.textContent.replace(/\s+/g, ' ').trim());

test('a refused send of the scaffolded create form comes back with the values and the messages (#120)', async () => {
    const forms = await formsOf('/posts/edit.html');
    const form = forms[0];
    const countBefore = (await userRecords('posts')).length;
    const res = await submit(form, { title: T81, rank: '9' });
    assert.strictEqual(res.status, 303);
    const location = res.headers.get('location');
    assert.ok(location.startsWith('/posts/edit.html?error='), `back to the form page, not to data-t-redirect: ${location}`);
    assert.strictEqual((await userRecords('posts')).length, countBefore, 'nothing was saved');
    const headers = flashHeaders(res);
    assert.ok(headers.Cookie, 'the input is kept');

    const back = await fetch(userBase + location, { headers });
    assert.strictEqual(back.status, 200);
    const doc = new JSDOM(await back.text()).window.document;
    const f = doc.querySelector('form');
    assert.strictEqual(f.querySelector('[name=title]').value, T81, 'the title is kept');
    assert.strictEqual(f.querySelector('[name=rank]').value, '9', 'the other fields are kept');
    const texts = errorTexts(doc);
    assert.ok(texts.filter(t => t === 'title must be at most 80 characters.').length >= 2, 'the summary and the field message: ' + JSON.stringify(texts));
    // The message sits next to its field
    const label = doc.querySelector('label[for="f-title"]');
    assert.ok(label && f.querySelector('#f-title') === f.querySelector('[name=title]'), 'the label is linked to the control');
    // The values are not in the URL
    assert.ok(!decodeURIComponent(location).includes(T81));
});

test('a refused send of the scaffolded edit form (PUT) comes back to edit.html?id= with its values over the record (#120)', async () => {
    const forms = await formsOf('/posts/edit.html?id=p1');
    const form = forms[0];
    const before = (await userRecords('posts')).find(r => r.id === 'p1');
    const res = await submit(form, { title: T81, rank: '5' });
    assert.strictEqual(res.status, 303);
    const location = res.headers.get('location');
    assert.ok(location.startsWith('/posts/edit.html?id=p1&error='), location);
    assert.strictEqual((await userRecords('posts')).find(r => r.id === 'p1').title, before.title, 'nothing was saved');

    const back = await fetch(userBase + location, { headers: flashHeaders(res) });
    const doc = new JSDOM(await back.text()).window.document;
    const f = doc.querySelector('form');
    assert.strictEqual(f.querySelector('[name=title]').value, T81, 'the sent title, not the saved one');
    assert.strictEqual(f.querySelector('[name=rank]').value, '5');
    assert.strictEqual(f.querySelector('[name=id]').value, 'p1');
    assert.ok(errorTexts(doc).filter(t => /title must be at most 80 characters\./.test(t)).length >= 2);
});

test('the scaffolded edit page has one linked label and id per control once rendered (#120)', async () => {
    for (const p of ['/posts/edit.html', '/posts/edit.html?id=p1']) {
        const [form] = await formsOf(p);
        const res = await fetch(userBase + p);
        const doc = new JSDOM(await res.text()).window.document;
        const f = doc.querySelector('form');
        for (const name of ['title', 'rank']) {
            const c = f.querySelector(`[name="${name}"]`);
            assert.strictEqual(c.getAttribute('id'), `f-${name}`, `${p}: id of ${name}`);
            assert.strictEqual(doc.querySelectorAll(`#f-${name}`).length, 1, `${p}: ids are unique on the rendered page`);
            assert.strictEqual(doc.querySelectorAll(`label[for="f-${name}"]`).length, 1, `${p}: one label for ${name}`);
        }
        assert.ok(form, 'form found');
    }
});

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The check of the HTML on the screens of Studio (#130, docs/ja/studio.md "チェック"): check.html and publish.html.

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const db = require('../../server/db/index.cjs');
const { registerProject, tempDir, removeTempDirs, snapshot, startStudioServer } = require('../helpers/studio.cjs');

let studio, checks, n = 0;
const published = [];
before(async () => {
    studio = await startStudioServer();
    checks = studio.server.studioData.check;
    studio.server.studioData.publishImpl = async (o) => { published.push(o); return { url: 'http://x.example/', fingerprint: 'SHA256:x', appPort: 3001 }; };
});
const defaults = { timeMs: 15000, limits: {} };
afterEach(() => { Object.assign(checks, defaults); });
after(async () => { await studio.server.stop(); await removeTempDirs(); });

const page = (body, head = '<link data-t-source="articles" href="_sys/data/articles.json">') => `<!DOCTYPE html>\n<html><head><script src="/bracify.js"></script>${head}</head>\n<body>${body}</body></html>`;
const put = (dir, files) => {
    for (const [rel, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content); }
};
const add = async (files) => {
    const id = `p${++n}`, dir = tempDir();
    await registerProject(studio.server, { id, name: id, path: dir, port: '0', status: 'stopped' });
    put(dir, files);
    return { id, dir };
};
const open = async (url) => new JSDOM(await studio.page(url)).window.document;
const textOf = (el) => (el ? el.textContent.replace(/\\([\\{}])/g, '$1').replace(/\s+/g, ' ').trim() : null); // what the engine does in the browser
const result = (id, extra = '') => studio.server.studioData.fetch(`_sys/studio/check.json?project=${id}${extra}`);

test('check.html: file, line, what is wrong and what to do; the page, the project and the data stay as they are', async () => {
    const { id, dir } = await add({ 'index.html': page('\n<p>{artcles.title}</p><p data-t-if="a &gt; 1">x</p>'), '_sys/data/articles.json': '[{"id":"1","title":"A"}]' });
    const before = snapshot(dir);
    let doc = await open(`/check.html?project=${id}`);
    const items = Array.from(doc.querySelectorAll('.findings li'), textOf);
    assert.strictEqual(items.length, 2);
    assert.strictEqual(items.find(i => i.includes('artcles')), 'Error index.html:4 This page has no data named "artcles" ({artcles.title}). Did you mean "articles"? To show { } as text, write \\{.');
    assert.ok(textOf(doc.body).includes('Errors: 2, warnings: 0'));
    await studio.post('/_sys/studio/language', { language: 'ja' });
    doc = await open(`/check.html?project=${id}`);
    assert.ok(textOf(doc.querySelector('.findings')).includes('エラー index.html:4 「{artcles.title}」の「artcles」というデータは、このページにありません。 「articles」の打ち間違いではありませんか。'));
    assert.deepStrictEqual(snapshot(dir), before, 'no data.db either');

    put(dir, { 'index.html': page('{articles.title}') });
    doc = await open(`/check.html?project=${id}`);
    assert.strictEqual(doc.querySelector('.findings'), null);
    assert.ok(textOf(doc.body).includes('問題は見つかりませんでした'));
    assert.ok(!textOf(doc.body).includes('{check'));
    await studio.post('/_sys/studio/language', { language: 'auto' });
    assert.ok((await open(`/project.html?id=${id}`)).querySelector(`a[href="check.html?project=${id}"]`));
});

test('what comes from the HTML is shown as text', async () => {
    const name = '<img src=x onerror=alert(1)> {project.name} &lt;b>';
    const { id } = await add({ 'index.html': page(`<p data-t-if="${name.replace(/"/g, '')} == 1">x</p><div data-t-include="${name}"></div>`) });
    const html = await studio.page(`/check.html?project=${id}`), doc = new JSDOM(html).window.document;
    assert.strictEqual(doc.querySelector('.findings img, .findings b'), null);
    assert.ok(textOf(doc.querySelector('.findings')).includes('<img src=x onerror=alert(1)>'));
    assert.ok(textOf(doc.querySelector('.findings')).includes('{project.name}'));
});

test('a part of several pages is listed once, with its pages', async () => {
    const { id } = await add({ '_parts/a.html': '<b>{artcles.title}</b>', ...Object.fromEntries(['1', '2', '3', '4'].map(i => [`${i}.html`, page('<div data-t-include="_parts/a.html"></div>')])) });
    const { items } = await result(id);
    assert.deepStrictEqual(items.map(i => [i.file, i.pagesText]), [['_parts/a.html', 'When loaded in 4 pages, such as 1.html, 2.html, 3.html']]);
});

test('a field in a list without the name of the list: what to write', async () => {
    const { id } = await add({ 'index.html': page('<p data-t-list="articles">{title}</p>') });
    const line = async () => textOf((await open(`/check.html?project=${id}`)).querySelector('.findings'));
    const en = await line();
    assert.ok(en.includes('Write {articles.title} (inside a list, the name of the list comes first).'), en);
    await studio.post('/_sys/studio/language', { language: 'ja' });
    const ja = await line();
    assert.ok(ja.includes('{articles.title} と書いてください'), ja);
    await studio.post('/_sys/studio/language', { language: 'auto' });
});

test('the fields of data.db count, and the file is only read', async () => {
    const { id, dir } = await add({ 'index.html': page('{articles.note} {articles.nothing}<form method="post" action="/_sys/data/site.json?_method=PUT"><input name="title"></form>') });
    const dbm = await db.openProject(dir);
    await dbm.save('articles', 'a', { title: 'x', note: 'y' });
    await dbm.save('site', '__default__', { title: 'x' });
    await dbm.close();
    const before = snapshot(dir);
    assert.deepStrictEqual((await result(id)).items.map(i => i.text), ['The field "nothing" ({articles.nothing}) is in neither the data nor a form, so nothing is shown.']);
    assert.deepStrictEqual(snapshot(dir), before);
    fs.writeFileSync(path.join(dir, '_sys/data.db'), 'no database '.repeat(100));
    const r = await result(id);
    assert.deepStrictEqual([r.items, r.failed, r.skipped.length], [[], false, 1]);
});

test('show files comes back to the check', async () => {
    const { id } = await add({ 'index.html': page('') });
    const r = await studio.op('show', { from: 'check' }, id);
    assert.strictEqual(r.page, '/check.html');
    assert.strictEqual((await studio.op('show', {}, id)).page, '/project.html');
});

test('publish.html: errors have to be confirmed, warnings are only said', async () => {
    const form = (doc) => doc.querySelector('form[action*="/_sys/studio/publish?"]');
    const { id, dir } = await add({ 'index.html': page('{artcles.title}') });
    let doc = await open(`/publish.html?project=${id}`);
    assert.ok(form(doc).querySelector('input[type="checkbox"][name="anyway"][required]'));
    assert.ok(textOf(form(doc)).includes('The HTML has 1 error. See the check'));
    assert.ok(form(doc).querySelector(`a[href="/check.html?project=${id}"]`));

    put(dir, { 'index.html': page('{products.title}') });
    doc = await open(`/publish.html?project=${id}`);
    assert.strictEqual(form(doc).querySelector('[name="anyway"]'), null);
    assert.ok(textOf(form(doc)).includes('The HTML has 1 warning.'));

    put(dir, { 'index.html': page('') });
    doc = await open(`/publish.html?project=${id}`);
    assert.ok(!/check|HTML has|anyway/i.test(form(doc).textContent));
});

test('publish: a check that fails, or is not done, stops nothing', async () => {
    const { id } = await add({ 'index.html': page('{artcles.title}') });
    const original = checks.check;
    checks.check = async () => { throw new Error('no'); };
    try {
        const doc = await open(`/publish.html?project=${id}`);
        assert.ok(textOf(doc.body).includes('The HTML could not be checked. You can still publish.'));
        assert.strictEqual(doc.querySelector('[name="anyway"]'), null);
        assert.ok(textOf((await open(`/check.html?project=${id}`)).body).includes('The check failed.'));
        const count = published.length, r = await studio.post(`/_sys/studio/publish?project=${id}`, { host: '203.0.113.5', user: 'me', password: 'pw' });
        assert.strictEqual(r.error, null);
        for (let i = 0; i < 50 && published.length === count; i++) await new Promise(f => setTimeout(f, 20));
        assert.strictEqual(published.length, count + 1);
    } finally { checks.check = original; }
    // While it runs the page reloads itself: nothing is checked
    studio.server.studioData.publish.jobs.set(id, { id: 'x', status: 'running', log: [], url: '' });
    assert.strictEqual(await result(id, '&for=publish'), null);
    assert.ok((await result(id)).hasItems);
    studio.server.studioData.publish.jobs.delete(id);
    assert.strictEqual((await result('nothing')).failed, true);
});

// jsdom takes very long to fill an element with many others
const SLOW = { 'z.html': page('<div data-t-include="_parts/slow.html"></div>'), '_parts/slow.html': '<p>x</p>\n'.repeat(20000) };

test('time: what was found by then is shown at once, and the next check runs', { timeout: 60000 }, async () => {
    const { id, dir } = await add({ 'a.html': page('{artcles.title}'), ...SLOW });
    checks.timeMs = 3000;
    const from = Date.now(), r = await result(id);
    assert.ok(Date.now() - from < 6000, String(Date.now() - from));
    assert.deepStrictEqual([r.items.map(i => i.file), r.skipped[0].text, r.isClean], [['a.html'], 'It took too long, so the check stopped partway.', false]);
    fs.rmSync(path.join(dir, 'z.html'));
    const next = await result(id);
    assert.deepStrictEqual([next.items.length, next.hasSkipped], [1, false]);
    assert.strictEqual(checks.active.size, 0);
});

test('a request during a check gets the one after it; those that wait share it', async () => {
    const { id, dir } = await add({ 'index.html': page('{artcles.title}') });
    const runs = [], original = checks.runOnce;
    checks.runOnce = function (root) { runs.push(root); return original.call(this, root); };
    try {
        const first = result(id);
        while (!runs.length) await new Promise(f => setImmediate(f));
        put(dir, { 'index.html': page('') });
        const later = await Promise.all([result(id), result(id, '&for=publish'), result(id)]);
        assert.deepStrictEqual(later.map(r => r.isClean), [true, true, true]);
        await first;
        assert.strictEqual(runs.length, 2);
        assert.strictEqual(checks.runs.size, 0);
    } finally { checks.runOnce = original; }
});

test('closing Studio ends a check that runs', { timeout: 60000 }, async () => {
    const own = await startStudioServer({ desktop: false }), dir = tempDir();
    await registerProject(own.server, { id: 'x', name: 'x', path: dir, port: '0', status: 'stopped' });
    put(dir, SLOW);
    const { check } = own.server.studioData, running = check.forScreen('x');
    while (!check.active.size) await new Promise(f => setTimeout(f, 10));
    const [worker] = check.active.keys();
    const from = Date.now();
    await own.server.stop();
    assert.ok(Date.now() - from < 5000);
    assert.strictEqual((await running).failed, true);
    assert.deepStrictEqual([check.active.size, worker.threadId], [0, -1]);
    assert.strictEqual((await check.forScreen('x')).failed, true, 'none begins after that');
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #125: the search page of docs/ja/data-api.md (キーワード検索) in local mode, in SPA navigation and in the CLI build.

const require = createRequire(import.meta.url);
const { bootLocal, until } = require('../../../examples/tests/local-helpers.cjs');
const EngineServer = require('../../server/index.cjs');
const staticBuild = require('../../server/static-build.cjs');
const schemaScanner = require('../../server/schema-scanner.cjs');
const sqlite3 = require('sqlite3');
const enginePath = require.resolve('../../lib/engine.cjs');
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../cli/index.js');

const PAGE = (action) => `<!DOCTYPE html><html lang="ja"><head><title>Search</title>
<link data-t-source="results" href="_sys/data/articles.json?_q={?q}&_q_in=title,body&_limit=20"></head><body>
<form method="GET" action="${action}">
  <input type="search" name="q" maxlength="200">
  <button>検索</button>
</form>
<div data-t-if="_sys.query.q">
  <p id="total">{results._total}件見つかりました</p>
  <ul><li data-t-list="results"><a href="article.html?id={results.id}">{results.title}</a></li></ul>
</div></body></html>`;
const ARTICLES = [{ id: '1', title: 'Ｗｅｂ入門', body: 'a' }, { id: '2', title: 'Cooking', body: 'on the WEB' }, { id: '3', title: '{x} & y', body: '' }, { id: '4', title: 'Other', body: 'x', memo: 'web' }];

const roots = [];
const project = (files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-search-'));
    roots.push(dir);
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
};
after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const texts = (doc, sel) => Array.from(doc.querySelectorAll(sel), e => e.textContent);

test('#125 local mode with a chosen folder: the form searches, also from a page in a folder', async () => {
    const root = project({ 'search.html': PAGE('search.html'), 'posts/search.html': PAGE('/posts/search.html'), '_sys/data/articles.json': ARTICLES });
    for (const p of ['search.html', 'posts/search.html']) {
        const b = bootLocal({ root, page: p });
        try {
            await b.ready();
            assert.deepStrictEqual(texts(b.doc, 'li'), [], 'nothing before a search');
            const search = async (q) => {
                b.doc.querySelector('[name=q]').value = q;
                await b.submit(b.doc.querySelector('form'));
                return [texts(b.doc, '#total')[0], texts(b.doc, 'li')];
            };
            assert.deepStrictEqual(await search('web'), ['2件見つかりました', ['Ｗｅｂ入門', 'Cooking']], p);
            assert.strictEqual(b.doc.querySelector('[name=q]').value, 'web');
            assert.deepStrictEqual(await search('{x} & Y'), ['1件見つかりました', ['{x} & y']], p);
            assert.deepStrictEqual(await search('nothing'), ['0件見つかりました', []], p);
        } finally { b.cleanup(); }
    }
});

test('#125 SPA navigation shows what the server found', async () => {
    const root = project({ 'search.html': PAGE('search.html'), '_sys/data/articles.json': ARTICLES });
    const server = new EngineServer(0, () => { }, { sqlite3 });
    await server.setCurrentProjectPath(root);
    const base = `http://127.0.0.1:${await server.start()}`;
    const realFetch = global.fetch;
    const keys = ['window', 'document', 'location', 'history', 'Node', 'DOMParser', 'FormData'];
    const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    let dom;
    try {
        dom = new JSDOM(await (await realFetch(base + '/search.html')).text(), { url: base + '/search.html' });
        dom.window.scrollTo = () => { };
        for (const k of keys) Object.defineProperty(globalThis, k, { value: k === 'window' ? dom.window : dom.window[k], configurable: true, writable: true });
        global.fetch = (u, o = {}) => realFetch(new URL(u, base + '/search.html').href, { ...o, headers: { ...(o.headers || {}), Connection: 'close' } });
        delete require.cache[enginePath];
        require(enginePath);
        const doc = dom.window.document;
        await new Promise(r => doc.addEventListener('DOMContentLoaded', () => setTimeout(r, 0))); // the engine starts on it
        for (const [q, rows] of [['web', ['Ｗｅｂ入門', 'Cooking']], ['{x} & y', ['{x} & y']]]) {
            doc.querySelector('[name=q]').value = q;
            doc.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
            await until(() => texts(doc, 'li').length === rows.length && texts(doc, 'li')[0] === rows[0], 4000, q);
            assert.deepStrictEqual(texts(doc, 'li'), rows);
            assert.strictEqual(texts(doc, '#total')[0], `${rows.length}件見つかりました`);
        }
    } finally {
        global.fetch = realFetch;
        for (const k of keys) { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; }
        delete require.cache[enginePath];
        if (dom) dom.window.close();
        await server.stop();
    }
});

test('#125 static build: fixed words are searched, also in mock-data.json; a page searched by the visitor is listed', async () => {
    const list = (name, href) => `<!DOCTYPE html><html><head><link data-t-source="${name}" href="${href}"></head><body><p id="total">{${name}._total}</p><ul><li data-t-list="${name}">{${name}.title}</li></ul></body></html>`;
    const root = project({
        'fixed.html': list('r', '_sys/data/articles.json?_q=ｗｅｂ&_q_in=title,body&_sort=id&_order=desc'),
        'mock.html': list('m', '_sys/data/m.json?_q=web&title=*+b&_sort=meta.n'),
        'auto.html': list('r', '_sys/data/articles.json?_q={?}'),
        'in.html': list('r', '_sys/data/articles.json?_q=web&_q_in={?in}'),
        'member.html': list('r', '_sys/data/members.json?_q=pwword'),
        'form.html': '<html><body><form method="POST" action="/_sys/data/members.json"><input name="title"><input type="password" name="pw"></form></body></html>',
        'search.html': PAGE('search.html'),
        'mock-data.json': { m: [{ id: 'b', title: 'Web b', meta: { n: 2 } }, { id: 'a', title: 'WEB B', meta: { n: 1 } }, { id: 'c', title: 'Web', meta: { n: 0 } }] },
        '_sys/data/articles.json': ARTICLES, '_sys/data/members.json': [{ id: '1', title: 'Ann', pw: 'PWWORD' }]
    });
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-search-out-'));
    roots.push(out);
    const r = spawnSync(process.execPath, [cliPath, root, out], { encoding: 'utf-8', timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const read = (p) => fs.readFileSync(path.join(out, p), 'utf8');
    const built = (p) => { const doc = new JSDOM(read(p)).window.document; return [texts(doc, 'li'), texts(doc, '#total')[0]]; };
    assert.deepStrictEqual(built('fixed.html'), [['Cooking', 'Ｗｅｂ入門'], '2']);
    assert.deepStrictEqual(built('mock.html'), [['WEB B', 'Web b'], '2']);
    assert.deepStrictEqual(built('member.html'), [[], '0'], 'a password field');
    assert.deepStrictEqual(texts(new JSDOM(read('search.html')).window.document, 'li'), [], 'no word at the time of the build');
    assert.strictEqual(built('auto.html')[1], '4');
    const listed = (await staticBuild.warnings(root)).filter(w => w.kind === 'query').map(w => w.page).sort();
    assert.deepStrictEqual(listed, ['auto.html', 'in.html', 'search.html']);
    for (const p of listed) assert.ok(!read(p).includes('"r":') && !read(p).includes('"results":'), `${p}: the data is not embedded`);
});

test('#125 static build: a search finds nothing when the forms cannot be read', async () => {
    const page = '<html><head><link data-t-source="r" href="_sys/data/articles.json?_q=web"></head><body><p id="total">{r._total}</p></body></html>';
    const root = project({ 'a.html': page, '_sys/data/articles.json': ARTICLES });
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-search-out-'));
    roots.push(out);
    const scan = schemaScanner.scanProjectWriteSchema;
    schemaScanner.scanProjectWriteSchema = async () => { throw new Error('broken'); };
    try { await staticBuild.build({ inputDir: root, outputDir: out }); } finally { schemaScanner.scanProjectWriteSchema = scan; }
    assert.strictEqual(texts(new JSDOM(fs.readFileSync(path.join(out, 'a.html'), 'utf8')).window.document, '#total')[0], '0');
});

// Issue #120: the values of a refused form send are put back into the form on the next page view (docs/ja/data-api.md
// 「入力エラーの表示」, attributes.md 「フォーム要素の自動バインド」: the flash values come first, ahead of data-t-scope data and the URL
// parameters). SSR and the client engine must give the same result (CSR parity).
//
// Seams assumed (internal design, brief120.md):
//   - the flash travels as data._sys.__flash = { entity, kind, values } (kind is the HTTP method of the refused send: 'POST' create /
//     'PUT' update; change FLASH_KIND below if the implementation names it differently), plus data._sys.errors (nested objects)
//   - the form it applies to: action resolves to /_sys/data/<entity>.json and the kind matches (POST form, or ?_method=PUT)
//   - the server's state element <script type="application/json" id="__bracify_state__"> carries { sys, data, totals } and the client
//     reads sys from it when window._sys is not set
//   - `_sys.__flash` is not renderable by a {_sys.__flash...} placeholder in the client
import { test, after } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');
const renderer = require('../../server/renderer.cjs');

const FLASH_KIND = { create: 'POST', update: 'PUT' };

after(() => { for (const k of ['window', 'document', 'location', 'Node', 'DOMParser']) delete global[k]; });

const TEMPLATE = `<!DOCTYPE html><html><head></head><body>
<p id="leak">[{_sys.__flash.values.title}]</p>
<form id="post" method="post" action="/_sys/data/x.json" data-t-redirect="done.html">
  <input name="title"><textarea name="note"></textarea>
  <select name="genre"><option value="">-</option><option value="x">X</option><option value="y">Y</option></select>
  <input type="checkbox" name="agree" value="1" checked>
  <input type="radio" name="kind" value="a"><input type="radio" name="kind" value="b">
  <input type="password" name="secret"><input type="hidden" name="src" value="orig"><input name="meta.isbn">
</form>
<form id="put" method="post" action="/_sys/data/x.json?_method=PUT" data-t-scope="book">
  <input type="hidden" name="id"><input name="title"><input name="author">
</form>
<form id="other" method="post" action="/_sys/data/y.json"><input name="title"></form>
</body></html>`;

const FLASH = {
    entity: 'x', kind: FLASH_KIND.create,
    values: { title: 'FromFlash', note: 'NoteFlash', genre: 'y', kind: 'b', secret: 'PW-LEAK', src: 'changed', 'meta.isbn': 'ISBN-FLASH', 'data-t-redirect': '/evil.html' }
};
const sysOf = (flash = FLASH, query = { title: 'FromQuery', author: 'QueryAuthor' }) => ({ query, params: {}, errors: { title: 'E-title', meta: { isbn: 'E-isbn' } }, __flash: flash });
const dataOf = (sys) => ({ _sys: sys, title: 'FromData', book: { id: '1', title: 'FromScope', author: 'ScopeAuthor' } });

const val = (d, sel) => d.querySelector(sel).value;
const checked = (d, sel) => { const e = d.querySelector(sel + ':checked'); return e ? e.value : null; };

// The result both SSR and CSR must give for a refused POST (create) of entity x
function checkCreate(d, label) {
    assert.strictEqual(val(d, '#post [name=title]'), 'FromFlash', `${label}: flash wins over data and the URL parameter`);
    assert.strictEqual(val(d, '#post [name=note]'), 'NoteFlash', `${label}: textarea`);
    assert.strictEqual(val(d, '#post [name=genre]'), 'y', `${label}: select`);
    assert.strictEqual(checked(d, '#post [name=kind]'), 'b', `${label}: radio`);
    assert.strictEqual(d.querySelector('#post [name=agree]').checked, false, `${label}: a checkbox absent from the values is unchecked`);
    assert.strictEqual(val(d, '#post [name="meta.isbn"]'), 'ISBN-FLASH', `${label}: nested name`);
    assert.strictEqual(val(d, '#post [name=src]'), 'changed', `${label}: hidden`);
    assert.strictEqual(val(d, '#post [name=secret]'), '', `${label}: password is never filled`);
    assert.ok(!d.body.innerHTML.includes('PW-LEAK'), `${label}: the password is nowhere in the document`);
    assert.ok(!d.body.innerHTML.includes('/evil.html'), `${label}: reserved names are never filled`);
    // the other kind and the other entity are not touched by the flash
    assert.strictEqual(val(d, '#put [name=title]'), 'FromScope', `${label}: the PUT form keeps its scope data`);
    assert.strictEqual(val(d, '#put [name=author]'), 'ScopeAuthor', `${label}: the PUT form keeps its scope data`);
    assert.notStrictEqual(val(d, '#other [name=title]'), 'FromFlash', `${label}: a form of another entity is not filled`);
}

test('SSR: the flash values win over data, scope and query for the form of the same entity and kind', async () => {
    const html = await renderer.processHTML(TEMPLATE, dataOf(sysOf()), async () => null, async () => null, null);
    checkCreate(new JSDOM(html).window.document, 'SSR');
});

test('SSR: a refused PUT fills the PUT form (over its data-t-scope data) and leaves the POST form alone', async () => {
    const flash = { entity: 'x', kind: FLASH_KIND.update, values: { id: '1', title: 'PutFlash', author: 'PutAuthor' } };
    const html = await renderer.processHTML(TEMPLATE, dataOf(sysOf(flash)), async () => null, async () => null, null);
    const d = new JSDOM(html).window.document;
    assert.strictEqual(val(d, '#put [name=title]'), 'PutFlash', 'flash over scope');
    assert.strictEqual(val(d, '#put [name=author]'), 'PutAuthor');
    assert.notStrictEqual(val(d, '#post [name=title]'), 'PutFlash', 'the POST form is not filled by a PUT');
    assert.strictEqual(checked(d, '#post [name=kind]'), null);
});

test('SSR: without a flash nothing changes (scope, data and query as before)', async () => {
    const sys = { query: { title: 'FromQuery', author: 'QueryAuthor' }, params: {} };
    const html = await renderer.processHTML(TEMPLATE, dataOf(sys), async () => null, async () => null, null);
    const d = new JSDOM(html).window.document;
    assert.strictEqual(val(d, '#put [name=title]'), 'FromScope');
    assert.strictEqual(val(d, '#post [name=title]'), 'FromData');
    assert.strictEqual(d.querySelector('#post [name=agree]').checked, true, 'the default stays');
});

async function boot(html, { sys, data, ssr = false, viaState = false } = {}) {
    const dom = new JSDOM(html, { url: 'http://localhost/index.html' });
    global.window = dom.window; global.document = dom.window.document; global.location = dom.window.location;
    global.Node = dom.window.Node; global.DOMParser = dom.window.DOMParser;
    if (!viaState) {
        window._sys = sys;
        window.__BRACIFY_DATA__ = data;
        if (ssr) { window.__BRACIFY_SSR__ = true; window.__BRACIFY_SSR_DATA__ = true; }
    }
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    await new Promise(r => setTimeout(r, 0));
    delete require.cache[enginePath];
    return require('../../lib/engine.cjs');
}

test('CSR: the client engine keeps the flash values over scope, data and query (same result as SSR)', async () => {
    const sys = sysOf();
    const Bracify = await boot(TEMPLATE, { sys, data: dataOf(sys) });
    await Bracify.initializeBracify();
    checkCreate(document, 'CSR');
    await Bracify.initializeBracify();
    checkCreate(document, 'CSR (second run)');
});

test('CSR: _sys.__flash cannot be read by a placeholder', async () => {
    const sys = sysOf();
    const Bracify = await boot(TEMPLATE, { sys, data: dataOf(sys) });
    await Bracify.initializeBracify();
    assert.ok(!document.getElementById('leak').textContent.includes('FromFlash'), document.getElementById('leak').textContent);
});

test('CSR hydration of server-rendered HTML keeps the restored values (also when the engine runs twice)', async () => {
    const sys = sysOf();
    const rendered = await renderer.processHTML(TEMPLATE, dataOf(sys), async () => null, async () => null, null);
    checkCreate(new JSDOM(rendered).window.document, 'SSR output');
    const Bracify = await boot(rendered, { sys, data: dataOf(sys), ssr: true });
    await Bracify.initializeBracify();
    checkCreate(document, 'hydration');
    await Bracify.initializeBracify();
    checkCreate(document, 'hydration (second run)');
});

test('CSR hydration reading the server state element (no window globals): the flash in the state is applied', async () => {
    const sys = sysOf();
    const data = dataOf(sys);
    const rendered = await renderer.processHTML(TEMPLATE, data, async () => null, async () => null, null);
    const state = JSON.stringify({ sys, data, totals: {} }).replace(/</g, '\\u003c');
    const html = rendered.replace('</head>', `<script type="application/json" id="__bracify_state__">${state}</script></head>`);
    const Bracify = await boot(html, { viaState: true });
    await Bracify.initializeBracify();
    checkCreate(document, 'state element');
    assert.ok(!document.getElementById('leak').textContent.includes('FromFlash'), 'not renderable through the state either');
});

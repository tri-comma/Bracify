// Issue #123: <form action="...?_method=PUT"> gets <input type="hidden" name="data-t-fields" value="a,b,...">
// in SSR and CSR through the same engine code path as data-t-redirect, and never duplicates.
import { test, after } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');
const renderer = require('../../server/renderer.cjs');

const TEMPLATE = `<!DOCTYPE html><html><head></head><body>
<form id="put" method="post" action="/_sys/data/x.json?_method=PUT" data-t-redirect="done.html">
<input type="hidden" name="id" value="1"><input name="title"><input type="checkbox" name="a" value="1"><input type="checkbox" name="g" value="1"><input type="checkbox" name="g" value="2">
<select name="m" multiple><option>x</option></select><input name="off" disabled>
<div data-t-if="nope"><input name="hid"></div>
</form>
<form id="post" method="post" action="/_sys/data/x.json" data-t-redirect="done.html"><input name="title"></form>
<form id="keep" method="post" action="/_sys/data/x.json?_method=PUT"><input type="hidden" name="data-t-fields" value="custom"><input name="title"></form>
</body></html>`;

after(() => { for (const k of ['window', 'document', 'location', 'Node', 'DOMParser']) delete global[k]; });

const markers = (root) => Array.from(root.querySelectorAll('input[name="data-t-fields"]')).map(i => i.getAttribute('value'));
const names = (v) => [...new Set(v.split(','))].sort();
const check = (d) => {
    const put = markers(d.getElementById('put'));
    assert.strictEqual(put.length, 1, `one marker on the PUT form: ${put}`);
    assert.deepStrictEqual(names(put[0]), ['a', 'g', 'm', 'title']);
    assert.deepStrictEqual(markers(d.getElementById('post')), [], 'no marker on a POST create form');
    assert.deepStrictEqual(markers(d.getElementById('keep')), ['custom'], 'an existing marker is left alone');
};

test('SSR adds one data-t-fields to the PUT form only', async () => {
    const html = await renderer.processHTML(TEMPLATE, { _sys: { query: {}, params: {} } }, async () => null, async () => null, null);
    check(new JSDOM(html).window.document);
});

async function boot(html) {
    const dom = new JSDOM(html, { url: 'http://localhost/index.html' });
    global.window = dom.window; global.document = dom.window.document; global.location = dom.window.location;
    global.Node = dom.window.Node; global.DOMParser = dom.window.DOMParser;
    window._sys = { query: {}, params: {} };
    window.__BRACIFY_DATA__ = { _sys: { query: {}, params: {} } };
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    await new Promise(r => setTimeout(r, 0));
    delete require.cache[enginePath];
    return require('../../lib/engine.cjs');
}

test('CSR adds it, and re-running the engine (and SSR -> hydration) never duplicates it', async () => {
    const Bracify = await boot(TEMPLATE);
    await Bracify.initializeBracify();
    check(document);
    await Bracify.initializeBracify();
    check(document);

    const ssr = await renderer.processHTML(TEMPLATE, { _sys: { query: {}, params: {} } }, async () => null, async () => null, null);
    const B2 = await boot(ssr);
    await B2.initializeBracify();
    await B2.initializeBracify();
    check(document);
});

// The marker is engine-generated: a crafted ?data-t-fields= in the URL must not rewrite an existing one
const MARKED = `<!DOCTYPE html><html><head></head><body>
<form id="put" method="post" action="/_sys/data/x.json?_method=PUT"><input type="hidden" name="data-t-fields" value="title"><input name="title"></form>
</body></html>`;

test('an existing data-t-fields is never bound from _sys.query or data (SSR and CSR)', async () => {
    const q = { 'data-t-fields': 'title,body,secret', id: '1' };
    const ssr = await renderer.processHTML(MARKED, { _sys: { query: q, params: {} }, 'data-t-fields': 'evil' }, async () => null, async () => null, null);
    assert.deepStrictEqual(markers(new JSDOM(ssr).window.document), ['title']);

    const Bracify = await boot(MARKED);
    window._sys = { query: q, params: {} };
    window.__BRACIFY_DATA__ = { _sys: { query: q, params: {} } };
    await Bracify.initializeBracify();
    assert.deepStrictEqual(markers(document), ['title']);
});

// Marker names are limited to what the server accepts; only the lowercase `_method` key counts (value case-insensitive)
const EDGE = `<!DOCTYPE html><html><head></head><body>
<form id="names" method="post" action="/_sys/data/x.json?_method=PUT"><input name="ok"><input name="a,b"><input name="x[]"><input name="__proto__"><input name="a.constructor.b"><input name="sp ace"><input name="fine.sub-1_x"></form>
<form id="upper" method="post" action="/_sys/data/x.json?_METHOD=PUT"><input name="t"></form>
<form id="lower" method="post" action="/_sys/data/x.json?_method=put"><input name="t"></form>
</body></html>`;

test('marker lists only server-acceptable names; ?_METHOD=PUT gets none, ?_method=put gets one', async () => {
    const html = await renderer.processHTML(EDGE, { _sys: { query: {}, params: {} } }, async () => null, async () => null, null);
    const d = new JSDOM(html).window.document;
    assert.deepStrictEqual(markers(d.getElementById('names')), ['ok,fine.sub-1_x']);
    assert.deepStrictEqual(markers(d.getElementById('upper')), []);
    assert.deepStrictEqual(markers(d.getElementById('lower')), ['t']);
});

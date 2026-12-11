// Issue #124: SSR puts <input name="data-t-hp"> (honeypot) and <input type="hidden" name="data-t-ts"> (signed time) into public forms.
// The engine (SSR and client-side hydration) must keep them as they are: never bind them from data or the URL, never list them in
// the data-t-fields marker of a PUT form, and never duplicate or drop them when the engine runs again (SPA navigation / hydration).
import { test, after } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');
const renderer = require('../../server/renderer.cjs');

const TOKEN = 'v1.1700000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const PROTECTION = `<div aria-hidden="true" style="position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden"><label>Leave this field empty <input type="text" name="data-t-hp" value="" tabindex="-1" autocomplete="off"></label></div><input type="hidden" name="data-t-ts" value="${TOKEN}">`;
const TEMPLATE = `<!DOCTYPE html><html><head></head><body>
<form id="put" method="post" action="/_sys/data/x.json?_method=PUT" data-t-access="public" data-t-redirect="done.html">${PROTECTION}<input type="hidden" name="id" value="1"><input name="title"></form>
<form id="post" method="post" action="/_sys/data/x.json" data-t-access="public" data-t-redirect="done.html">${PROTECTION}<input name="title"></form>
</body></html>`;

after(() => { for (const k of ['window', 'document', 'location', 'Node', 'DOMParser']) delete global[k]; });

const EVIL = { 'data-t-hp': 'http://spam.example', 'data-t-ts': 'v1.1.evil' };
const check = (d) => {
    for (const id of ['put', 'post']) {
        const f = d.getElementById(id);
        const hps = f.querySelectorAll('input[name="data-t-hp"]');
        const tss = f.querySelectorAll('input[name="data-t-ts"]');
        assert.strictEqual(hps.length, 1, `${id}: one honeypot`);
        assert.strictEqual(tss.length, 1, `${id}: one token`);
        assert.strictEqual(hps[0].value, '', `${id}: the honeypot stays empty`);
        assert.strictEqual(tss[0].value, TOKEN, `${id}: the token is not rebound`);
        assert.strictEqual(hps[0].getAttribute('tabindex'), '-1');
        assert.strictEqual(hps[0].getAttribute('autocomplete'), 'off');
        assert.ok(hps[0].closest('[aria-hidden="true"]'), `${id}: still inside the aria-hidden block`);
    }
    const marker = d.getElementById('put').querySelector('input[name="data-t-fields"]');
    if (marker) {
        const names = marker.getAttribute('value').split(',').map(s => s.trim());
        assert.ok(!names.includes('data-t-hp') && !names.includes('data-t-ts'), 'data-t-fields lists ' + names.join(','));
        assert.ok(names.includes('title'), 'control: the real field is listed: ' + names.join(','));
    }
    assert.strictEqual(d.getElementById('put').querySelectorAll('input[name="data-t-fields"]').length, 1, 'the PUT form still gets its marker');
};

test('SSR keeps the protection fields and does not bind them from data or the query', async () => {
    const data = { _sys: { query: EVIL, params: {} }, ...EVIL };
    const html = await renderer.processHTML(TEMPLATE, data, async () => null, async () => null, null);
    check(new JSDOM(html).window.document);
});

async function boot(html) {
    const dom = new JSDOM(html, { url: 'http://localhost/index.html' });
    global.window = dom.window; global.document = dom.window.document; global.location = dom.window.location;
    global.Node = dom.window.Node; global.DOMParser = dom.window.DOMParser;
    window._sys = { query: EVIL, params: {} };
    window.__BRACIFY_DATA__ = { _sys: { query: EVIL, params: {} }, ...EVIL };
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    await new Promise(r => setTimeout(r, 0));
    delete require.cache[enginePath];
    return require('../../lib/engine.cjs');
}

test('CSR hydration of server-rendered HTML keeps them, also when the engine runs twice', async () => {
    const ssr = await renderer.processHTML(TEMPLATE, { _sys: { query: EVIL, params: {} }, ...EVIL }, async () => null, async () => null, null);
    const Bracify = await boot(ssr);
    await Bracify.initializeBracify();
    check(document);
    await Bracify.initializeBracify();
    check(document);
});

test('CSR on a raw template (no SSR) never binds the protection fields from data or the URL', async () => {
    const Bracify = await boot(TEMPLATE);
    await Bracify.initializeBracify();
    check(document);
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createRequire } from 'node:module';

// Issue #106 follow-up: SPA navigation to a protected page. The server answers with a redirect to login.html?next=...
// (the address bar must show the final URL) or with a refusal such as 401 (the browser must load the real response).

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');

function setup(html, url, fetchImpl) {
    const errors = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (e) => errors.push(String(e && e.message)));
    const dom = new JSDOM(html, { url, virtualConsole });
    global.window = dom.window;
    global.document = dom.window.document;
    global.location = dom.window.location;
    global.history = dom.window.history;
    global.Node = dom.window.Node;
    global.DOMParser = dom.window.DOMParser;
    global.FormData = dom.window.FormData;
    global.URL = dom.window.URL;
    global.URLSearchParams = dom.window.URLSearchParams;
    global.fetch = (...a) => global.window.fetch(...a);
    global.window.fetch = fetchImpl;
    global.window.scrollTo = () => { };
    delete require.cache[enginePath];
    return { Bracify: require(enginePath), dom, errors };
}
const click = (dom, id) => document.getElementById(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
const START = '<!DOCTYPE html><html><head><title>Home</title></head><body><a id="go" href="/book-new.html">Add</a></body></html>';

after(() => { for (const k of ['window', 'document', 'location', 'history', 'Node', 'DOMParser', 'FormData', 'fetch']) delete global[k]; });

test('a redirected navigation shows the final URL in the address bar', async () => {
    const seen = [];
    const { Bracify, dom } = setup(START, 'http://localhost/index.html', async (u) => {
        seen.push(u);
        return {
            ok: true, redirected: true, url: 'http://localhost/login.html?next=%2Fbook-new.html',
            text: async () => '<!DOCTYPE html><html><head><title>Log in</title></head><body><h1 id="t">Login</h1></body></html>'
        };
    });
    await Bracify.initializeBracify();
    click(dom, 'go');
    await new Promise(r => setTimeout(r, 150));
    assert.deepStrictEqual(seen, ['/book-new.html']);
    assert.strictEqual(document.title, 'Log in');
    assert.strictEqual(location.pathname + location.search, '/login.html?next=%2Fbook-new.html');
    assert.strictEqual(window._sys.query.next, '/book-new.html', '_sys.query follows the final URL');
});

test('a foreign redirect target is not written to the address bar', async () => {
    const { Bracify, dom, errors } = setup(START, 'http://localhost/index.html', async () => ({
        ok: true, redirected: true, url: 'http://evil.example/login.html',
        text: async () => '<!DOCTYPE html><html><head><title>X</title></head><body><p>x</p></body></html>'
    }));
    await Bracify.initializeBracify();
    const entries = history.length;
    click(dom, 'go');
    await new Promise(r => setTimeout(r, 150));
    assert.strictEqual(document.title, 'Home', 'the page is not replaced by the target of the redirect (#127)');
    assert.ok(document.getElementById('go'), 'nor is its body');
    assert.ok(errors.some(m => /navigation/i.test(m)), 'location.assign was called (jsdom reports the navigation): ' + errors.join('|'));
    assert.strictEqual(location.href, 'http://localhost/index.html');
    assert.strictEqual(history.length, entries, 'nothing was pushed');
});

test('a refusal (401 and any other non-ok response) falls back to a full navigation instead of doing nothing', async () => {
    const { Bracify, dom, errors } = setup(START, 'http://localhost/index.html', async () => ({
        ok: false, status: 401, text: async () => '<html><body>Log in</body></html>'
    }));
    await Bracify.initializeBracify();
    click(dom, 'go');
    await new Promise(r => setTimeout(r, 150));
    assert.ok(errors.some(m => /navigation/i.test(m)), 'location.assign was called (jsdom reports the navigation): ' + errors.join('|'));
    assert.strictEqual(document.title, 'Home', 'the current page is not replaced by the refusal');
});

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createRequire } from 'node:module';

// #127: page transitions and parts are loaded only from the site's own origin; other links open as normal links.
// jsdom does not navigate: it reports location.assign() as a "navigation" error.

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');
const wait = (ms = 60) => new Promise(r => setTimeout(r, ms));
const SITE = 'http://site.example';
const OTHER = 'other.example/x.html';
const KEYS = ['window', 'document', 'location', 'history', 'Node', 'DOMParser', 'FormData', 'fetch'];
const page = (title, body = '', head = '') => `<!DOCTYPE html><html><head><title>${title}</title>${head}</head><body><a id="go" href="x.html">go</a>${body}</body></html>`;

describe('pages and parts come from the site itself (#127)', () => {
    let dom, Bracify, navigations, fetched, respond;
    const original = Object.fromEntries(KEYS.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

    async function open(url, html = page('Home')) {
        navigations = 0;
        fetched = [];
        respond = async (u) => ({ ok: true, url: new URL(u, dom.window.document.baseURI).href, text: async () => page('Next') });
        const virtualConsole = new VirtualConsole();
        virtualConsole.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) navigations++; });
        dom = new JSDOM(html, { url, virtualConsole, runScripts: 'dangerously' });
        const w = dom.window;
        const fetch = async (u) => { fetched.push(String(u)); return respond(String(u)); };
        const values = { window: w, document: w.document, location: w.location, history: w.history, Node: w.Node, DOMParser: w.DOMParser, FormData: w.FormData, fetch };
        for (const k of KEYS) Object.defineProperty(globalThis, k, { value: values[k], configurable: true, writable: true });
        w.scrollTo = () => { };
        delete require.cache[enginePath];
        Bracify = require(enginePath);
        await wait();
    }
    afterEach(() => {
        dom.window.close();
        for (const k of KEYS) { if (original[k]) Object.defineProperty(globalThis, k, original[k]); else delete globalThis[k]; }
        delete require.cache[enginePath];
    });

    const click = async (href) => {
        const a = document.getElementById('go');
        a.setAttribute('href', href);
        a.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
        await wait();
    };
    const submit = async (action) => {
        const form = document.createElement('form');
        if (action !== undefined) form.setAttribute('action', action);
        form.innerHTML = '<input name="q" value="1">';
        document.body.appendChild(form);
        const event = new dom.window.Event('submit', { bubbles: true, cancelable: true });
        form.dispatchEvent(event);
        await wait();
        return event.defaultPrevented;
    };
    const popstate = async (state) => {
        window.dispatchEvent(new dom.window.PopStateEvent('popstate', { state }));
        await wait();
    };

    const FOREIGN = [`//${OTHER}`, `/\\${OTHER}`, `\\\\${OTHER}`, `\\/${OTHER}`, `/\t/${OTHER}`, `/\n/${OTHER}`, `\r//${OTHER}`, `  //${OTHER}`, `HTTP://${OTHER}`];
    test('a link, navigate(), a GET form and a history entry to another site are not fetched but opened', async () => {
        const ways = { link: click, 'navigate()': async (u) => { await Bracify.navigate(u); }, form: submit, history: (u) => popstate({ path: u }) };
        for (const [name, go] of Object.entries(ways)) {
            await open(SITE + '/index.html');
            for (const [i, target] of FOREIGN.entries()) {
                await go(target);
                assert.deepStrictEqual([fetched, navigations, document.title], [[], i + 1, 'Home'], `${name} ${JSON.stringify(target)}`);
            }
        }
    });

    test('a target that is not a web page, or not a URL, does nothing', async () => {
        for (const html of [page('Home'), page('Home', '', '<base href="/" data-t-base>')]) {
            await open(SITE + '/index.html', html);
            for (const target of ['javascript:void 0//.html', 'java\tscript:void 0//.html', 'data:text/html,x.html', 'blob:http://site.example/x.html', 'mailto:a@site.example?x.html', 'file:///x.html', 'http://[/x.html']) {
                await Bracify.navigate(target);
                assert.deepStrictEqual([fetched, navigations, document.title], [[], 0, 'Home'], target);
            }
        }
    });

    test('pages of the site stay transitions', async () => {
        await open(SITE + '/a/index.html');
        await click('next.html?z=1#s');
        assert.deepStrictEqual([fetched, navigations, document.title], [['next.html?z=1#s'], 0, 'Next']);
        assert.strictEqual(location.href, SITE + '/a/next.html?z=1#s');
        await Bracify.navigate(SITE + '/b.html');
        assert.strictEqual(location.href, SITE + '/b.html');
        assert.strictEqual(navigations, 0);
    });

    test('a redirect: to the site it stays a transition with the full URL in the history, to another site it is opened', async () => {
        await open(SITE + '/index.html');
        respond = async () => ({ ok: true, redirected: true, url: SITE + '//final/list.html?in=1', text: async () => page('List') });
        await click('in.html#part');
        assert.strictEqual(document.title, 'List');
        assert.strictEqual(history.state.path, SITE + '//final/list.html?in=1#part');
        assert.strictEqual(location.href, SITE + '//final/list.html?in=1#part');
        // Back and Forward use that URL
        respond = async () => ({ ok: true, url: SITE + '/x', text: async () => page('Home') });
        await click('x.html');
        fetched.length = 0;
        const popped = new Promise(r => window.addEventListener('popstate', r, { once: true }));
        history.back();
        await popped;
        await wait();
        assert.deepStrictEqual([fetched, navigations], [[SITE + '//final/list.html?in=1#part'], 0]);

        let read = false;
        respond = async () => ({ ok: true, redirected: true, url: 'http://' + OTHER, text: async () => { read = true; return page('Other'); } });
        await click('out.html');
        assert.deepStrictEqual([read, navigations, document.title], [false, 1, 'Home']);
    });

    test('a GET form without an action stays a transition to the page itself', async () => {
        for (const [url, expected] of [['/list.html', '/list.html?q=1'], ['/list.html?a=1#k', '/list.html?q=1'], ['//list/a.html', '//list/a.html?q=1']]) {
            await open(SITE + url);
            assert.strictEqual(await submit(), true, url);
            assert.deepStrictEqual([fetched, navigations, document.title], [[SITE + expected], 0, 'Next'], url);
            assert.strictEqual(location.href, SITE + expected);
            dom.window.close();
        }
        await open(SITE + '/list.html');
        assert.strictEqual(await submit('http://site.example/x.html'), false, 'a full URL in the action is left to the browser, as before');
        assert.strictEqual(await submit('search.html'), true);
        assert.deepStrictEqual(fetched, ['search.html?q=1']);
    });

    test('a history entry without a state follows its own URL', async () => {
        await open(SITE + '/index.html');
        history.pushState(null, '', SITE + '//list/a.html?x=1');
        await popstate(null);
        assert.deepStrictEqual([fetched, navigations], [[SITE + '//list/a.html?x=1'], 0]);
        await open(SITE + '/index.html');
        history.pushState(null, '', '/plain.html?x=1');
        await popstate(null);
        assert.deepStrictEqual(fetched, ['/plain.html?x=1']);
    });

    test('file:// without a connected folder: links and forms open as normal links', async () => {
        await open('file:///site/index.html');
        await click('b.html');
        assert.strictEqual(await submit(), true);
        await Bracify.navigate('javascript:void(window.ran=1)//.html');
        await wait();
        assert.deepStrictEqual([fetched, navigations, window.ran], [[], 2, undefined]);
    });

    test('after an error page with the <base> of the engine, the next page is opened in full', async () => {
        await open(SITE + '/blog/old.html', page('E404', '', '<base href="/" data-t-base>'));
        await click('blog/index.html');
        assert.deepStrictEqual([fetched, navigations], [[], 1]);
        await open(SITE + '/blog/old.html', page('Own base', '', '<base href="/">'));
        await click('blog/index.html');
        assert.deepStrictEqual([fetched, navigations], [['blog/index.html'], 0]);
    });

    test('a part of another site is not loaded', async () => {
        const warn = console.warn;
        console.warn = () => { };
        try {
            const part = '<div id="part" data-t-include="{?p}">-</div>';
            const got = async (p, answer) => {
                await open(SITE + '/index.html');
                fetched.length = 0;
                if (answer) respond = answer;
                window._sys = { query: { p }, params: {} };
                document.body.innerHTML = part;
                await Bracify.initializeBracify();
                return [fetched.slice(), document.getElementById('part').textContent];
            };
            const text = async () => 'LOADED';
            for (const p of ['//other.example/p.html', '/\t/other.example/p.html']) assert.deepStrictEqual(await got(p, async () => ({ ok: true, text })), [[], '-'], p);
            assert.strictEqual((await got('_parts/p.html', async () => ({ ok: true, url: 'http://' + OTHER, text })))[1], '-', 'redirected');
            assert.deepStrictEqual(await got('_parts/p.html', async () => ({ ok: true, url: SITE + '/_parts/p.html', text })), [['_parts/p.html'], 'LOADED']);
        } finally { console.warn = warn; }
    });

    test('a source of the same name does not keep data-t-required and data-t-if of the page before', async () => {
        const link = (attrs) => `<link data-t-source="book" href="_sys/data/books.json" ${attrs}>`;
        await open(SITE + '/index.html', page('Home', '', link('data-t-required data-t-if="_sys.query.x"')));
        respond = async (u) => (u.endsWith('.html') ? { ok: true, text: async () => page('Next', '', link(u.startsWith('b') ? 'data-t-required' : '')) } : { ok: true, json: async () => [] });
        const attrs = () => { const l = document.head.querySelectorAll('link[data-t-source]'); return [l.length, l[0].hasAttribute('data-t-required'), l[0].hasAttribute('data-t-if')]; };
        await click('a.html');
        assert.deepStrictEqual(attrs(), [1, false, false]);
        await click('b.html');
        assert.deepStrictEqual(attrs(), [1, true, false]);
    });
});

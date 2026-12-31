import { test, afterEach, after } from 'node:test';
import assert from 'node:assert';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';

// Members in the browser (#112): who is logged in follows every page that is loaded, and a page that Back brings out of the memory of
// the browser is asked for again.

const require = createRequire(import.meta.url);
const enginePath = require.resolve('../../lib/engine.cjs');
const renderer = require('../../server/renderer.cjs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const GLOBALS = ['window', 'document', 'location', 'history', 'Node', 'DOMParser', 'FormData'];
let dom;
afterEach(() => { if (dom) dom.window.close(); dom = null; });
after(() => { for (const k of [...GLOBALS, 'fetch']) delete global[k]; });

const page = (user, title) => `<!DOCTYPE html><html><head><title>${title}</title><script type="application/json" id="__bracify_state__">${JSON.stringify({ sys: { query: {}, params: {}, ...(user ? { user } : {}) }, data: {}, totals: {} })}</script></head><body><h1>${title}</h1><a href="next.html" id="next">n</a></body></html>`;
const TARO = { role: 'user', id: 'a', name: 'Taro', email: 'taro@example.com' };

async function open(first, next) {
    const errors = [];
    const { VirtualConsole } = require('jsdom');
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (e) => errors.push(e.message)); // jsdom has no reload: it says so
    dom = new JSDOM(first, { url: 'http://localhost/index.html', virtualConsole });
    for (const k of GLOBALS.slice(1)) global[k] = dom.window[k];
    global.window = dom.window;
    global.fetch = async (r) => dom.window.fetch(r);
    dom.window.scrollTo = () => { };
    dom.window.fetch = async () => ({ ok: true, text: async () => next });
    dom.window._sys = JSON.parse(dom.window.document.getElementById('__bracify_state__').textContent).sys;
    delete require.cache[enginePath];
    await require(enginePath).initializeBracify();
    await sleep(50);
    return errors;
}
const go = async () => {
    document.getElementById('next').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 200 && document.querySelector('h1').textContent !== 'two'; i++) await sleep(5);
    assert.strictEqual(document.querySelector('h1').textContent, 'two');
};

test('_sys.user is that of the page that was loaded last', async () => {
    await open(page(TARO, 'one'), page({ role: '' }, 'two'));
    await go();
    assert.deepStrictEqual({ ...window._sys.user }, { role: '' });
    await open(page({ role: '' }, 'one'), page(TARO, 'two'));
    await go();
    assert.deepStrictEqual({ ...window._sys.user }, TARO);
    await open(page(TARO, 'one'), page(null, 'two'));
    await go();
    assert.strictEqual(window._sys.user, undefined);
});

test('Back to a page that the browser kept: loaded again when somebody was logged in', async () => {
    const show = (persisted) => { const e = new dom.window.Event('pageshow'); Object.defineProperty(e, 'persisted', { value: persisted }); dom.window.dispatchEvent(e); };
    const reloads = (errors) => errors.filter(m => /navigation/i.test(m)).length;
    for (const [user, persisted, expected] of [[TARO, true, 1], [{ role: 'admin' }, true, 1], [TARO, false, 0], [{ role: '' }, true, 0]]) {
        const errors = await open(page(user, 'one'), '');
        show(persisted);
        await sleep(20);
        assert.strictEqual(reloads(errors), expected, JSON.stringify([user, persisted]));
    }
});

test('the registration and the login get their own input back, and never a password', async () => {
    const form = (id, action, method = 'post') => `<form id="${id}" method="${method}" action="${action}"><input name="email"><input name="name"><input type="password" name="password"></form>`;
    const html = `<html><body>${form('r', '/_sys/auth/register')}${form('l', '_sys/auth/login')}${form('d', '/_sys/data/register.json')}${form('g', '/_sys/auth/register', 'get')}</body></html>`;
    for (const [entity, id] of [['auth/register', 'r'], ['auth/login', 'l']]) {
        const __flash = { entity, kind: 'POST', values: { email: 'me@example.com', name: 'Me', password: 'PW-LEAK' } };
        const { document: d } = new JSDOM(await renderer.processHTML(html, { _sys: { query: {}, params: {}, __flash } }, async () => null, async () => null)).window;
        for (const f of ['r', 'l', 'd', 'g']) assert.deepStrictEqual(['email', 'name', 'password'].map(n => d.querySelector(`#${f} [name=${n}]`).value), f === id ? ['me@example.com', 'Me', ''] : ['', '', ''], `${entity} ${f}`);
    }
});

test('the form of the own account takes no value from the URL in the browser', async () => {
    const form = (id, action) => `<form id="${id}" method="post" action="${action}"><input name="name"></form>`;
    dom = new JSDOM(`<html><body>${form('a', '/_sys/auth/account')}<input id="out" name="name" form="a">${form('b', '_sys/auth/account?x=1')}${form('c', '/_sys/data/contacts.json')}</body></html>`, { url: 'http://localhost/index.html?name=FROM-URL' });
    for (const k of GLOBALS.slice(1)) global[k] = dom.window[k];
    global.window = dom.window;
    dom.window.fetch = global.fetch = async () => ({ ok: false, status: 404, text: async () => '', json: async () => null });
    delete require.cache[enginePath];
    await require(enginePath).initializeBracify();
    await sleep(50);
    assert.deepStrictEqual(['#a [name=name]', '#out', '#b [name=name]', '#c [name=name]'].map(s => document.querySelector(s).value), ['', '', '', 'FROM-URL']);
});

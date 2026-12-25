import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

// Issue #132: the browser side of the preview's automatic update (server/live-reload-client.js) in jsdom, with a fake
// EventSource and a mocked clock. The rules are in docs/ja/studio.md "プレビューの自動更新".

const CLIENT = fs.readFileSync(new URL('../../server/live-reload-client.js', import.meta.url), 'utf-8');
const doms = [];
afterEach(() => { while (doms.length) doms.pop().window.close(); });

const TAG = (version, extra = '') => `<script src="/_sys/dev/reload.js" data-bracify-live="${version}"${extra} async=""></script>`;

// Opens a page and runs the script in it. Returns what the page did and ways to act on it.
function open(t, { version = 'aaaaaaaa.1.1', head = '', body = '', lang = 'en', extra = '', storage, visible = true, before, mock = true } = {}) {
    if (mock) t.mock.timers.enable({ apis: ['setTimeout'] });
    const state = { reloads: 0, sources: [], shadow: null };
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (e) => {
        if (/navigation/.test(e.message)) state.reloads++; else throw e;
    });
    const dom = new JSDOM(`<!DOCTYPE html><html lang="${lang}"><head>${head}${TAG(version, extra)}</head><body>${body}</body></html>`, {
        url: 'http://localhost:3000/a/page.html?x=1#h', runScripts: 'outside-only', virtualConsole, pretendToBeVisual: true
    });
    doms.push(dom);
    const { window } = dom, { document } = window;
    state.visible = visible;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state.visible ? 'visible' : 'hidden' });
    window.EventSource = class {
        constructor(url) { this.url = url; this.readyState = 0; this.closed = false; state.sources.push(this); }
        close() { this.closed = true; this.readyState = 2; }
    };
    window.setTimeout = (fn, ms) => setTimeout(fn, ms);
    window.clearTimeout = (id) => clearTimeout(id);
    const attachShadow = window.Element.prototype.attachShadow;
    window.Element.prototype.attachShadow = function (init) {
        const root = attachShadow.call(this, init);
        if (this.parentNode !== document.body) {
            assert.strictEqual(init.mode, 'closed');
            state.shadow = root;
        }
        return root;
    };
    if (storage) window.sessionStorage.setItem('bracify_live', storage);
    if (before) before(window);
    window.eval(CLIENT);

    const live = () => state.sources.filter(s => !s.closed);
    const api = {
        window, document, state, live,
        // The server says its version
        tell(v) { const [s] = live(); assert.ok(s, 'connected'); s.readyState = 1; s.onmessage({ data: v }); },
        fail(readyState) { const [s] = live(); assert.ok(s, 'connected'); s.readyState = readyState; s.onerror({}); },
        tick: (ms) => t.mock.timers.tick(ms),
        fire(el, type, init) { el.dispatchEvent(new window.Event(type, { bubbles: true, composed: true, ...init })); },
        type(el, value) { el.value = value; api.fire(el, 'input'); },
        show(visibleNow) { state.visible = visibleNow; api.fire(document, 'visibilitychange'); },
        bar: () => (state.shadow && state.shadow.host.isConnected ? state.shadow : null),
        text: () => (api.bar() ? Array.from(api.bar().querySelectorAll('span'), e => e.textContent) : null),
        buttons: () => Array.from(api.bar().querySelectorAll('button')),
        links: () => Array.from(document.querySelectorAll('link'), l => l.getAttribute('href')),
        mutated: () => new Promise(setImmediate) // MutationObserver callbacks have run
    };
    return api;
}

describe('live reload client: versions', () => {
    test('a newer page, or another start of the server, reloads; the same or an older one does not', (t) => {
        for (const [i, [server, reloads]] of [['aaaaaaaa.1.1', 0], ['aaaaaaaa.0.0', 0], ['aaaaaaaa.2.1', 1], ['aaaaaaaa.10.1', 1], ['bbbbbbbb.0.0', 1]].entries()) {
            const p = open(t, { mock: i === 0 });
            assert.strictEqual(p.live()[0].url, 'http://localhost:3000/_sys/dev/events');
            p.tell(server);
            assert.strictEqual(p.state.reloads, reloads, server);
            assert.strictEqual(p.bar(), null);
        }
    });

    test('runs once, and adds nothing enumerable', (t) => {
        const p = open(t);
        p.window.eval(CLIENT);
        assert.strictEqual(p.state.sources.length, 1);
        assert.ok(!Object.keys(p.window).includes('__bracifyLive'));
        assert.strictEqual(p.window.__bracifyLive.held(), false);
    });

    test('the address does not follow <base>', (t) => {
        const p = open(t, { head: '<base href="/other/">' });
        assert.strictEqual(p.live()[0].url, 'http://localhost:3000/_sys/dev/events');
    });

    test('a page that still comes old after a reload is not reloaded again: the message without the note', (t) => {
        const p = open(t, { storage: 'aaaaaaaa.2.1 http://localhost:3000/a/page.html?x=1' });
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 0);
        assert.deepStrictEqual(p.text(), ['Files have changed.']);
        p.tell('aaaaaaaa.2.2');
        assert.strictEqual(p.state.reloads, 1, 'another version is tried again');
        assert.strictEqual(p.window.sessionStorage.getItem('bracify_live'), 'aaaaaaaa.2.2 http://localhost:3000/a/page.html?x=1');
    });

    test('without sessionStorage: only the message', (t) => {
        const p = open(t, { before: (w) => Object.defineProperty(w, 'sessionStorage', { get() { throw new Error('denied'); } }) });
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 0);
        assert.deepStrictEqual(p.text(), ['Files have changed.']);
    });
});

describe('live reload client: what was typed is kept', () => {
    const NOTE = 'Updating clears what you have typed.';
    const BODY = `<form id="f">
        <input id="text" name="text" value="old"><textarea id="area" name="area">old</textarea>
        <input id="check" name="check" type="checkbox"><input id="menu" type="checkbox">
        <input id="r1" name="r" type="radio" value="1" checked><input id="r2" name="r" type="radio" value="2">
        <select id="plain" name="plain"><option disabled>choose</option><option>a</option><option>b</option></select>
        <select id="marked" name="marked"><option>a</option><option selected>b</option></select>
        <select id="multi" name="multi" multiple><option selected>a</option><option>b</option></select>
        <input id="file" name="file" type="file"></form><div id="edit" contenteditable>text</div>`;
    // [name, change, change back]
    const cases = [
        ['text', (p, el) => p.type(el('text'), 'new'), (p, el) => p.type(el('text'), 'old')],
        ['textarea', (p, el) => p.type(el('area'), 'new'), (p, el) => p.type(el('area'), 'old')],
        ['checkbox', (p, el) => { el('check').checked = true; p.fire(el('check'), 'change'); }, (p, el) => { el('check').checked = false; p.fire(el('check'), 'change'); }],
        ['radio', (p, el) => { el('r2').checked = true; p.fire(el('r2'), 'change'); }, (p, el) => { el('r1').checked = true; p.fire(el('r1'), 'change'); }],
        ['select', (p, el) => { el('plain').selectedIndex = 2; p.fire(el('plain'), 'change'); }, (p, el) => { el('plain').selectedIndex = 1; p.fire(el('plain'), 'change'); }],
        ['select with a selected option', (p, el) => { el('marked').selectedIndex = 0; p.fire(el('marked'), 'change'); }, (p, el) => { el('marked').selectedIndex = 1; p.fire(el('marked'), 'change'); }],
        ['multiple select', (p, el) => { el('multi').options[1].selected = true; p.fire(el('multi'), 'change'); }, (p, el) => { el('multi').options[1].selected = false; p.fire(el('multi'), 'change'); }],
        ['reset of the form', (p, el) => p.type(el('text'), 'new'), (p, el) => el('f').reset()],
        ['removed field', (p, el) => p.type(el('text'), 'new'), (p, el) => el('text').remove()]
    ];
    for (const [name, change, back] of cases) {
        test(`${name}: the message, and updates again once it is as before`, (t) => {
            const p = open(t, { body: BODY });
            const el = (id) => p.document.getElementById(id);
            change(p, el);
            p.tell('aaaaaaaa.2.1');
            assert.strictEqual(p.state.reloads, 0);
            assert.deepStrictEqual(p.text(), ['Files have changed.', NOTE]);
            back(p, el);
            p.tell('aaaaaaaa.3.1');
            assert.strictEqual(p.state.reloads, 1);
        });
    }

    test('a chosen file, and editable content', (t) => {
        for (const [i, id] of ['file', 'edit'].entries()) {
            const p = open(t, { body: BODY, mock: i === 0 });
            const el = p.document.getElementById(id);
            // Neither exists in jsdom
            if (id === 'file') Object.defineProperty(el, 'files', { value: [{}] }); else Object.defineProperty(el, 'isContentEditable', { value: true });
            p.fire(el, 'input');
            p.tell('aaaaaaaa.2.1');
            assert.strictEqual(p.state.reloads, 0, id);
            assert.deepStrictEqual(p.text(), ['Files have changed.', NOTE]);
        }
    });

    test('a field in a shadow tree', (t) => {
        const p = open(t, { body: '<div id="host"></div>' });
        const root = p.document.getElementById('host').attachShadow({ mode: 'open' });
        const input = root.appendChild(p.document.createElement('input'));
        p.type(input, 'new');
        assert.strictEqual(p.window.__bracifyLive.held(), true);
    });

    test('does not stop the update: focus, an unchanged select, values set by scripts, a checkbox without a name, an open dialog', (t) => {
        const p = open(t, { body: BODY + '<dialog open>d</dialog>' });
        const el = (id) => p.document.getElementById(id);
        el('text').focus();
        p.fire(el('plain'), 'change');
        el('area').value = 'set by a script';
        el('menu').checked = true;
        p.fire(el('menu'), 'change');
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 1);
    });

    test('messages and values shown only once (data-bracify-keep)', (t) => {
        const p = open(t, { extra: ' data-bracify-keep=""' });
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 0);
        assert.deepStrictEqual(p.text(), ['Files have changed.', NOTE]);
    });

    test('something typed in a frame of the same site; the frame itself does not connect', (t) => {
        const p = open(t, { body: '<iframe></iframe>' });
        const frame = p.window.frames[0];
        frame.document.write('<input id="i" name="i">');
        frame.EventSource = class { constructor() { assert.fail('a frame must not connect'); } };
        frame.eval(CLIENT);
        const input = frame.document.getElementById('i');
        assert.strictEqual(p.window.__bracifyLive.held(), false);
        input.value = 'new';
        input.dispatchEvent(new frame.Event('input', { bubbles: true, composed: true }));
        assert.strictEqual(frame.__bracifyLive.held(), true);
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 0);
        assert.deepStrictEqual(p.text(), ['Files have changed.', NOTE]);
    });
});

describe('live reload client: the message', () => {
    const typed = (t, options) => {
        const p = open(t, { body: '<input id="i" name="i">', ...options });
        const input = p.document.getElementById('i');
        p.type(input, 'new');
        input.focus();
        return p;
    };

    test('Japanese for <html lang="ja...">, else English', (t) => {
        for (const [i, [lang, words]] of [
            ['ja', ['ファイルが変更されました。', '更新すると、入力した内容は消えます。', '更新する', '閉じる']],
            ['ja-JP', ['ファイルが変更されました。', '更新すると、入力した内容は消えます。', '更新する', '閉じる']],
            ['fr', ['Files have changed.', 'Updating clears what you have typed.', 'Update', 'Close']]
        ].entries()) {
            const p = typed(t, { lang, mock: i === 0 });
            p.tell('aaaaaaaa.2.1');
            assert.deepStrictEqual([...p.text(), p.buttons()[0].textContent, p.buttons()[1].getAttribute('aria-label')], words);
        }
    });

    test('one only, outside <body>, without taking the focus; "Update" reloads although something was typed', (t) => {
        const p = typed(t);
        const children = p.document.body.children.length;
        p.tell('aaaaaaaa.2.1');
        p.tell('aaaaaaaa.3.1');
        const added = Array.from(p.document.documentElement.children).filter(e => e !== p.document.head && e !== p.document.body);
        assert.strictEqual(added.length, 1);
        assert.strictEqual(added[0], p.bar().host);
        assert.strictEqual(p.document.body.children.length, children);
        assert.strictEqual(p.document.activeElement.id, 'i');
        assert.ok(p.bar().querySelector('[role="status"]'));
        assert.strictEqual(added[0].style.getPropertyPriority('position'), 'important');
        p.buttons()[0].click();
        assert.strictEqual(p.state.reloads, 1);
    });

    test('"Close" until the next change', (t) => {
        const p = typed(t);
        p.tell('aaaaaaaa.2.1');
        p.buttons()[1].click();
        assert.strictEqual(p.bar(), null);
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.bar(), null);
        p.tell('aaaaaaaa.3.1');
        assert.ok(p.bar());
        assert.strictEqual(p.state.reloads, 0);
    });
});

describe('live reload client: style sheets', () => {
    const HEAD = '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="b.css?v=1&_bracify=0"><link rel="stylesheet" href="https://cdn.example/c.css"><link rel="icon" href="/i.png">';

    test('own style sheets are swapped once loaded; the page is not reloaded and what was typed stays', (t) => {
        const p = open(t, { head: HEAD, body: '<input id="i" name="i">' });
        p.type(p.document.getElementById('i'), 'new');
        p.tell('aaaaaaaa.1.2');
        const next = ['http://localhost:3000/a.css?_bracify=2', 'http://localhost:3000/a/b.css?v=1&_bracify=2'];
        const rest = ['https://cdn.example/c.css', '/i.png'];
        assert.deepStrictEqual(p.links(), ['/a.css', next[0], 'b.css?v=1&_bracify=0', next[1], ...rest], 'the old ones stay until the new ones are loaded');
        const [a, b] = Array.from(p.document.querySelectorAll('link')).filter(l => next.includes(l.href));
        p.fire(a, 'load');
        p.fire(b, 'error');
        assert.deepStrictEqual(p.links(), [next[0], 'b.css?v=1&_bracify=0', ...rest], 'a failed one leaves the old one');
        p.tell('aaaaaaaa.1.2');
        assert.strictEqual(p.links().length, 4, 'once per version');
        assert.strictEqual(p.state.reloads, 0);
        assert.strictEqual(p.bar(), null);
        assert.strictEqual(p.document.getElementById('i').value, 'new');
    });

    test('a swap that is not finished is replaced by the next one', (t) => {
        const p = open(t, { head: '<link rel="stylesheet" href="/a.css">' });
        p.tell('aaaaaaaa.1.2');
        p.tell('aaaaaaaa.1.3');
        assert.deepStrictEqual(p.links(), ['/a.css', 'http://localhost:3000/a.css?_bracify=3']);
    });

    test('page and style sheet changed: only a reload; while typing, the message and the new style', (t) => {
        const p = open(t, { head: '<link rel="stylesheet" href="/a.css">' });
        p.tell('aaaaaaaa.2.2');
        assert.strictEqual(p.state.reloads, 1);
        assert.strictEqual(p.links().length, 1);

        const q = open(t, { head: '<link rel="stylesheet" href="/a.css">', extra: ' data-bracify-keep=""', mock: false });
        q.tell('aaaaaaaa.2.2');
        assert.strictEqual(q.state.reloads, 0);
        assert.ok(q.bar());
        assert.strictEqual(q.links().length, 2);
    });

    test("@import of the site's own style sheet, and a frame of the same site: the page is reloaded", (t) => {
        for (const [i, options] of [{ head: '<style>@import "/x.css";</style>' }, { body: '<iframe></iframe>' }].entries()) {
            const p = open(t, { ...options, head: (options.head || '') + '<link rel="stylesheet" href="/a.css">', mock: i === 0 });
            p.tell('aaaaaaaa.1.2');
            assert.strictEqual(p.state.reloads, 1);
            assert.ok(p.links().every(l => !/_bracify/.test(l)));
        }
        const other = open(t, { head: '<style>@import "https://fonts.example/x.css";</style><link rel="stylesheet" href="/a.css">', mock: false });
        other.tell('aaaaaaaa.1.2');
        assert.strictEqual(other.state.reloads, 0, 'of another site: swapped');
        assert.strictEqual(other.links().length, 2);
    });
});

describe('live reload client: SPA navigation', () => {
    const navigate = async (p, version, links = '') => {
        p.document.querySelectorAll('head script, head link').forEach(e => e.remove());
        p.document.head.insertAdjacentHTML('beforeend', links + TAG(version));
        await p.mutated();
    };

    test('the version of the new page counts', async (t) => {
        const p = open(t);
        p.tell('aaaaaaaa.1.1');
        await navigate(p, 'aaaaaaaa.5.1');
        p.tell('aaaaaaaa.5.1');
        assert.strictEqual(p.state.reloads, 0);
        await navigate(p, 'aaaaaaaa.4.1');
        assert.strictEqual(p.state.reloads, 1, 'saved while the page was on its way');
    });

    test('the message goes away with the page it was for', async (t) => {
        const p = open(t, { extra: ' data-bracify-keep=""' });
        p.tell('aaaaaaaa.2.1');
        assert.ok(p.bar());
        await navigate(p, 'aaaaaaaa.2.1');
        assert.strictEqual(p.bar(), null);
        assert.strictEqual(p.state.reloads, 0);
    });

    test('after a swap, the style sheets put back by the navigation are swapped again', async (t) => {
        const link = '<link rel="stylesheet" href="/a.css">';
        const p = open(t, { head: link });
        p.tell('aaaaaaaa.1.1');
        await navigate(p, 'aaaaaaaa.1.1', link);
        assert.deepStrictEqual(p.links(), ['/a.css'], 'nothing was swapped yet');
        p.tell('aaaaaaaa.1.2');
        await navigate(p, 'aaaaaaaa.1.2', link);
        assert.deepStrictEqual(p.links(), ['/a.css', 'http://localhost:3000/a.css?_bracify=2']);
    });
});

describe('live reload client: connection', () => {
    test('attempts after 1, 2, 4, 8, 15, 15 ... seconds; a refusal after that every 60; from the start once connected', (t) => {
        const p = open(t);
        const next = (readyState, seconds) => {
            p.fail(readyState);
            assert.strictEqual(p.live().length, 0);
            p.tick(seconds * 1000 - 1);
            assert.strictEqual(p.live().length, 0, `not before ${seconds} s`);
            p.tick(1);
            assert.strictEqual(p.live().length, 1, `after ${seconds} s`);
        };
        for (const s of [1, 2, 4, 8, 15, 15, 15]) next(0, s);
        next(2, 60);
        next(2, 60);
        next(0, 15);
        p.tell('aaaaaaaa.1.1');
        for (const s of [1, 2, 4, 8, 15, 60]) next(2, s);
        assert.strictEqual(p.state.reloads, 0);
    });

    test('hidden: no connection; visible again: at once', (t) => {
        const p = open(t, { visible: false });
        assert.strictEqual(p.state.sources.length, 0);
        p.show(true);
        assert.strictEqual(p.live().length, 1);
        p.fail(0);
        p.show(false);
        p.tick(100000);
        assert.strictEqual(p.live().length, 0);
        p.show(true);
        assert.strictEqual(p.live().length, 1);
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 1);
    });

    test('left and shown again from the back/forward cache', (t) => {
        const p = open(t);
        p.fire(p.window, 'pagehide');
        assert.strictEqual(p.live().length, 0);
        p.window.dispatchEvent(Object.assign(new p.window.Event('pageshow'), { persisted: true }));
        assert.strictEqual(p.live().length, 1);
    });

    test('never reloads while the server is gone', async (t) => {
        const p = open(t, { extra: ' data-bracify-keep=""' });
        p.tell('aaaaaaaa.2.1');
        p.fail(0);
        // What held the update is gone, and the head changes: still nothing without the server
        p.document.querySelector('script').remove();
        p.document.head.insertAdjacentHTML('beforeend', TAG('aaaaaaaa.1.1'));
        await p.mutated();
        assert.strictEqual(p.state.reloads, 0);
        p.tick(1000);
        p.tell('aaaaaaaa.2.1');
        assert.strictEqual(p.state.reloads, 1);
    });

    test('while the page is being left (a form is sent): not for 10 seconds, then if it is still there', (t) => {
        const p = open(t);
        p.fire(p.window, 'beforeunload');
        p.tell('aaaaaaaa.2.1');
        p.tick(9999);
        assert.strictEqual(p.state.reloads, 0);
        assert.strictEqual(p.bar(), null);
        p.tick(1);
        assert.strictEqual(p.state.reloads, 1);

        const q = open(t, { mock: false });
        q.fire(q.window, 'beforeunload');
        q.fire(q.window, 'pageshow');
        q.tell('aaaaaaaa.2.1');
        assert.strictEqual(q.state.reloads, 1, 'back again');
    });
});

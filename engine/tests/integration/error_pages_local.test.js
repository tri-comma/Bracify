import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { bootLocal, until, wait } = require('../../../examples/tests/local-helpers.cjs');

// 404.html and data-t-required in local mode (file:// with a connected folder) (#127).
// Spec: docs/ja/local-mode.md ("見つからないページとデータ").

const src = (name, href, attrs = '') => `<link data-t-source="${name}" href="_sys/data/${href.replace(/&/g, '&amp;')}" ${attrs}>`;
const REQ = 'data-t-required';
const book = (attrs = REQ) => src('book', 'books.json?id={?id}&_limit=1', attrs);
const page = (title, head = '', body = '') => `<!DOCTYPE html><html><head><title>${title}</title>${head}</head><body><h1>${title}</h1>${body}
<a id="to-index" href="index.html">i</a><a id="to-1" href="book.html?id=1">1</a><a id="to-9" href="book.html?id=9">9</a><a id="to-nope" href="nope.html?a=b">n</a></body></html>`;
const RAN = '<script>window.ran = (window.ran || "") + document.title + ";";</script>';
const PAGE404 = page('E404', src('none', 'none.json', REQ), `<p id="q">{?id}</p>${RAN}`);
const BASE = {
    'index.html': page('Index'),
    'book.html': page('Book', book(), `<p id="t">{book.title}</p>${RAN}`),
    '404.html': PAGE404,
    '_parts/book.html': book(),
    '_sys/data/books.json': JSON.stringify([{ id: '1', title: 'One', author_id: 'a1' }, { id: '2', title: 'Two', author_id: 'gone' }]),
    '_sys/data/authors.json': JSON.stringify([{ id: 'a1', name: 'Ann' }]),
    '_sys/data/none.json': '[]'
};

describe('404.html and data-t-required in local mode (#127)', () => {
    let root, b;

    async function open(files = {}, o = {}) {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-127-local-'));
        for (const [rel, content] of Object.entries({ ...BASE, ...files })) {
            if (content === null) continue;
            fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
            fs.writeFileSync(path.join(root, rel), content);
        }
        b = bootLocal({ root, ...o });
        if (o.connected !== false) await b.ready();
    }
    afterEach(() => {
        if (b) b.cleanup();
        b = null;
        fs.rmSync(root, { recursive: true, force: true });
    });
    // As after a reload: the history entry already has its state
    async function reload(page, query) {
        b.cleanup();
        b = bootLocal({ root, page, query });
        b.win.history.replaceState({ path: page }, '');
        await b.ready();
        assert.strictEqual(b.Bracify._renderedProjectPath, undefined);
    }
    // Clicks a link that shows nothing new: the page, the history and the URL stay
    async function stays(sel) {
        const before = [h1(), b.win.history.length, b.win.location.href, b.win.history.state];
        const error = console.error, errors = [];
        console.error = (...args) => errors.push(args.join(' '));
        try {
            b.doc.querySelector(sel).click();
            await wait(100);
        } finally { console.error = error; }
        assert.deepStrictEqual([h1(), b.win.history.length, b.win.location.href, b.win.history.state], before, sel);
        assert.ok(errors.some(e => e.includes('Failed to load path')), sel);
    }
    const h1 = () => (b.doc.querySelector('h1') || { textContent: '' }).textContent;
    const text = (sel) => b.doc.querySelector(sel).textContent;
    const go = async (dir, expected) => {
        b.win.history[dir]();
        await until(() => h1() === expected, 3000, expected);
        await wait(50);
    };

    test('the opened page: with and without its data', async () => {
        await open({}, { page: 'book.html', query: 'id=1' });
        assert.deepStrictEqual([h1(), text('#t')], ['Book', 'One']);
        b.cleanup();
        b = bootLocal({ root, page: 'book.html', query: 'id=9' });
        await b.ready();
        assert.deepStrictEqual([h1(), b.doc.title, text('#q')], ['E404', 'E404', '9']);
        assert.match(b.win.location.href, /book\.html\?id=9$/);
        await until(() => b.win.history.state, 2000, 'history.state');
        assert.strictEqual(b.win.history.state.path, 'book.html?id=9');
    });

    test('a link to a page without its data keeps the opened URL; Back and Forward render again', async () => {
        await open();
        const before = b.win.history.length;
        await b.click('#to-9');
        assert.deepStrictEqual([h1(), text('#q')], ['E404', '9']);
        // jsdom only: on file:// a real browser refuses pushState to another file, and the history does not grow
        assert.strictEqual(b.win.history.length, before + 1);
        assert.strictEqual(b.win.history.state.path, 'book.html?id=9');
        assert.deepStrictEqual({ ...b.win._sys.query }, { id: '9' });
        assert.strictEqual(b.win.ran, 'E404;', 'only the scripts of 404.html run, once');
        await b.click('#to-1');
        assert.deepStrictEqual([h1(), text('#t')], ['Book', 'One']);
        await go('back', 'E404');
        assert.deepStrictEqual({ ...b.win._sys.query }, { id: '9' });
        await go('back', 'Index');
        await go('forward', 'E404');
        await go('forward', 'Book');
    });

    test('a link to a page that does not exist', async () => {
        await open();
        await b.click('#to-nope');
        assert.strictEqual(h1(), 'E404');
        assert.strictEqual(b.win.history.state.path, 'nope.html?a=b');
        assert.deepStrictEqual({ ...b.win._sys.query }, { a: 'b' });
        await go('back', 'Index');
        await go('forward', 'E404');
    });

    test('without 404.html: "Not Found" for missing data, nothing for a missing page', async () => {
        await open({ '404.html': null });
        await stays('#to-nope');
        await b.click('#to-9');
        assert.strictEqual(b.doc.title, 'Not Found');
        assert.match(b.doc.body.textContent, /^Not Found/);
        assert.strictEqual(b.doc.querySelector('#t'), null);
        assert.strictEqual(b.win.ran, undefined, 'the scripts of the page do not run');
        await go('back', 'Index');
    });

    describe('links of a page in a subfolder', () => {
        const FOUND = { y: 'y.html', up: '../index.html', ja: '日本語.html', 'ja-encoded': encodeURIComponent('日本語') + '.html', item: 'item.html?id=9' };
        const GONE = { missing: 'missing.html', none: '../none.html' };
        const links = Object.entries({ ...FOUND, ...GONE }).map(([id, href]) => `<a id="${id}" href="${href}">l</a>`).join('');
        const FILES = {
            'index.html': page('Index', '', '<a id="to-x" href="blog/x.html">x</a>'),
            'blog/x.html': page('X', '', links),
            'blog/y.html': page('Y'), 'blog/日本語.html': page('J'), 'blog/item.html': page('Item')
        };
        const ways = {
            'opened directly': () => open(FILES, { page: 'blog/x.html' }),
            'after a link': async () => { await open(FILES); await b.click('#to-x'); },
            'after a reload': async () => { await open(FILES, { page: 'blog/x.html' }); await reload('blog/x.html'); }
        };
        for (const [name, start] of Object.entries(ways)) test(name, async () => {
            await start();
            for (const id of Object.keys(FOUND)) await stays('#' + id);
            for (const id of Object.keys(GONE)) {
                b.cleanup();
                fs.rmSync(root, { recursive: true });
                await start();
                await b.click('#' + id);
                assert.strictEqual(h1(), 'E404', id);
                assert.strictEqual(b.win.history.state.path, GONE[id]);
                await b.click('#to-index');
                assert.strictEqual(h1(), 'Index', 'the links of 404.html open the pages at the top');
            }
        });
        test('a path that cannot be decoded', async () => {
            await open({ ...FILES, 'blog/x.html': page('X', '', '<a id="bad" href="100%.html">l</a>') }, { page: 'blog/x.html' });
            await stays('#bad');
        });
        test('a page that is not in the connected folder', async () => {
            await open(FILES, { page: 'blog/x.html' });
            await reload('blog/x.html');
            fs.rmSync(path.join(root, 'blog'), { recursive: true });
            await stays('#missing');
        });
    });

    test('404.html itself is never judged, opened directly or through a link', async () => {
        await open({ 'index.html': page('Index', '', '<a id="to-404" href="./404.html?x=1">e</a>') }, { page: '404.html' });
        assert.deepStrictEqual([h1(), b.win.ran], ['E404', 'E404;'], 'shown once');
        await b.click('#to-index');
        let reads = 0;
        const get = b.rootHandle.getFileHandle.bind(b.rootHandle);
        b.rootHandle.getFileHandle = async (name) => { if (name === '404.html') reads++; return get(name); };
        await b.click('#to-404');
        assert.deepStrictEqual([h1(), reads], ['E404', 1], 'read once');
        assert.strictEqual(b.win.history.state.path, './404.html?x=1');
    });

    const author = (attrs = REQ) => src('author', 'authors.json?id={book.author_id}&_limit=1', attrs);
    const none = src('none', 'none.json', REQ);
    const PAGES = {
        'the page itself': [page('X', '', none), true],
        'a part': [page('X', '', '<div data-t-include="_parts/book.html"></div>'), true],
        'a chain in the body': [page('X', '', book('') + author()), true, 'id=2'],
        'a chain in the body, both there': [page('X', '', book('') + author() + '<p id="t">{author.name}</p>'), false, 'id=1'],
        'its own data-t-if is true': [page('X', '', src('none', 'none.json', `${REQ} data-t-if="_sys.query.id"`)), true, 'id=1'],
        'its own data-t-if is false': [page('X', '', src('none', 'none.json', `${REQ} data-t-if="_sys.query.id"`)), false],
        'inside an element removed by data-t-if': [page('X', '', `<div data-t-if="_sys.query.id">${none}</div>`), false],
        'a chain in <head>': [page('X', book('') + author()), false, 'id=2'],
        '<head> with data-t-if': [page('X', src('none', 'none.json', `${REQ} data-t-if="_sys.query.id"`)), false],
        'no data file': [page('X', src('x', 'unknown.json', REQ)), false],
        'no data file for another source': [page('X', src('x', 'unknown.json') + none), false],
        'past the last page': [page('X', src('b', 'books.json?_limit=1&_offset=9', REQ)), false],
        'without the attribute': [page('X', src('none', 'none.json')), false]
    };
    test('where a required source is judged', async () => {
        await open(Object.fromEntries(Object.values(PAGES).map(([html], i) => [`p${i}.html`, html])));
        let i = 0;
        for (const [name, [, replaced, query]] of Object.entries(PAGES)) {
            b.cleanup();
            b = bootLocal({ root, page: `p${i++}.html`, query });
            await b.ready();
            assert.strictEqual(h1(), replaced ? 'E404' : 'X', name);
        }
    });

    test('nothing is judged without a connected folder', async () => {
        await open({}, { page: 'book.html', query: 'id=9', connected: false });
        await until(() => b.doc.getElementById('bracify-btn-skip'), 3000, 'the overlay');
        b.win.__BRACIFY_DATA__ = { book: [] };
        b.doc.getElementById('bracify-btn-skip').click();
        await wait(300);
        assert.strictEqual(h1(), 'Book');
    });

    for (const files of [{}, { '404.html': null }]) test(`a newer navigation wins over the switch ${files['404.html'] === null ? 'to "Not Found"' : 'to 404.html'}`, async () => {
        await open(files);
        const get = b.rootHandle.getFileHandle.bind(b.rootHandle);
        b.rootHandle.getFileHandle = async (name) => { if (name === '404.html') await wait(150); return get(name); };
        b.doc.querySelector('#to-9').click();
        await until(() => h1() === 'Book', 2000, 'the page');
        b.doc.querySelector('#to-index').click();
        await wait(400);
        assert.deepStrictEqual([h1(), b.doc.title], ['Index', 'Index']);
        assert.strictEqual(b.win.history.state.path, 'index.html');
    });

    describe('a GET form without an action shows the page itself with the sent values', () => {
        const LIST = { 'sub/list.html': page('List', '', '<form id="f"><input name="q" value="cat"></form><p id="q">{?q}</p>'), 'index.html': page('Index', '', '<a id="to-list" href="sub/list.html?q=old#x">l</a>') };
        const sent = async (form = b.doc.querySelector('#f')) => {
            form.querySelector('[name=q]').value = 'dog';
            await b.submit(form);
            assert.deepStrictEqual([h1(), text('#q')], ['List', 'dog']);
            assert.strictEqual(b.win.history.state.path, 'sub/list.html?q=dog');
        };
        test('opened directly', async () => {
            await open(LIST, { page: 'sub/list.html', query: 'q=old' });
            await until(() => b.Bracify._renderedProjectPath, 2000, 'the path of the page');
            await sent();
        });
        test('after a link', async () => {
            await open(LIST);
            await b.click('#to-list');
            await sent();
        });
        test('after a reload', async () => {
            await open(LIST, { page: 'sub/list.html' });
            await reload('sub/list.html', 'q=old');
            await sent();
        });
        test('before the path of the page in the folder is known', async () => {
            await open(LIST, { page: 'sub/list.html' });
            b.Bracify._renderedProjectPath = undefined;
            await sent();
        });
        test('a newer navigation wins over that lookup', async () => {
            await open(LIST, { page: 'sub/list.html' });
            b.Bracify._renderedProjectPath = undefined;
            b.doc.querySelector('#f').dispatchEvent(new b.win.Event('submit', { bubbles: true, cancelable: true }));
            b.doc.querySelector('#to-index').click();
            await wait(200);
            assert.strictEqual(h1(), 'Index');
        });
        test('a page outside the connected folder is sent as a normal form', async () => {
            await open(LIST, { page: 'sub/list.html' });
            b.Bracify._renderedProjectPath = undefined;
            fs.rmSync(path.join(root, 'sub'), { recursive: true });
            const opened = [];
            b.dom.virtualConsole.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) opened.push(e.message); });
            b.doc.querySelector('#f').dispatchEvent(new b.win.Event('submit', { bubbles: true, cancelable: true }));
            await wait(200);
            assert.deepStrictEqual([h1(), opened.length], ['List', 1], 'left to the browser');
        });
    });
});

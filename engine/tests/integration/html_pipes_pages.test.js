// The lines / markdown pipes (#126) give the same page however it is opened: rendered by the server and then read by the
// browser engine, by the browser engine alone, after an SPA navigation, and from a static build. Spec: docs/ja/pipes.md.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const sqlite3 = require('sqlite3');
const { csr } = require('../core/helpers.cjs');
const { bootLocal } = require('../../../examples/tests/local-helpers.cjs');
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../cli/index.js');

const TRICKY = '{site.name} {_sys.user.role} \\{x\\} \\\\ { m | lines }';
// CRLF only where the pipes make HTML: in attributes and text-only places an HTML parser turns it into LF, with or without pipes
const POST = {
    id: 'a', title: 'T', plain: 'one\r\n\r\ntwo <b>&lt;',
    body: `\u3000はじめ **太字** <img src=x onerror=alert(1)>\n2行目 ${TRICKY}\n\n## 小見出し {site.name}\n- [会社](about.html)\n- [**外** {site.name}](https://example.com/a_(b)?x={site.name}&y=1)\n\n![x](https://e.com/a.png) [y](javascript:alert(1))\n[t](\\{x\\}) [u](a{site.name}b)`
};
const both = (tag, attrs = '') => `<${tag}${attrs}>{ post.body | markdown } + {site.name}</${tag}><${tag}${attrs}>{ post.plain | lines }{ post.body | lines }</${tag}>`;
const PAGE = `<!DOCTYPE html><html><head>
<link data-t-source="site" href="_sys/data/site.json"><link data-t-source="post" href="_sys/data/post.json?id=a&_limit=1"><link data-t-source="rows" href="_sys/data/rows.json">
<title>{ post.title | lines }</title><meta name="description" content="{ post.body | markdown }"></head><body><main>
${['div', 'p', 'h1', 'span', 'button', 'pre', 'summary', 'object', 'label'].map(t => both(t)).join('\n')}
<div>${both('a', ' href="/top"')}</div><p>${both('a', ' href="/top"')}</p><button><div>{ post.body | markdown }</div></button>
<ul>${both('li')}</ul><dl>${both('dt')}${both('dd')}</dl>
<table><caption>{ post.body | markdown }</caption><tbody><tr>${both('td')}</tr></tbody></table>
<svg><text>{ post.body | markdown }</text><foreignObject>${both('div')}</foreignObject></svg>
<article data-t-list="rows"><h2>{ rows.id }</h2>{ rows.m | markdown }<p>{ rows.m | lines }</p></article>
<section data-t-scope="post">{ body | markdown }</section>
<div data-t-include="part.html"></div>
<div data-t-include="frame.html"><div data-t-content="main">{ post.body | markdown }</div></div>
<textarea>{ post.body | markdown }</textarea><select><option>{ post.body | lines }</option></select>
<p title="{ post.body | markdown }">\\{ post.body | lines } { post.none | markdown }.</p>
</main></body></html>`;

describe('lines / markdown on a whole page (#126)', () => {
    let root, out, server, base, served, built;
    const cleanups = [];

    before(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-126-'));
        out = root + '-out';
        const write = (rel, content) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof content === 'string' ? content : JSON.stringify(content)); };
        write('page.html', PAGE);
        write('index.html', '<!DOCTYPE html><html><head><title>Top</title></head><body><h1>Top</h1></body></html>');
        write('404.html', '<!DOCTYPE html><html><head><link data-t-source="post" href="_sys/data/post.json?_limit=1"></head><body><div id="nf">{ post.body | markdown }</div></body></html>');
        write('part.html', '<div>{ post.body | markdown }</div><p>{ post.plain | lines }</p>');
        write('frame.html', '<section><b>frame</b><div data-t-content="main"></div></section>');
        write('_sys/data/site.json', { name: 'SITE' });
        write('_sys/data/post.json', [POST]);
        write('_sys/data/rows.json', [{ id: 'r1', m: '- a\n- b' }, { id: 'r2', m: '**c**\nd' }]);
        // The page as a static build and as the server send it. Fetched before any jsdom window becomes a global.
        const r = spawnSync(process.execPath, [cliPath, root, out], { encoding: 'utf-8', timeout: 60000 });
        assert.strictEqual(r.status, 0, r.stderr);
        built = fs.readFileSync(path.join(out, 'page.html'), 'utf-8');
        server = new EngineServer(0, () => { }, { sqlite3 });
        await server.start();
        await server.setCurrentProjectPath(root);
        base = `http://localhost:${server.port}`;
        served = await (await fetch(base + '/page.html')).text();
    });
    afterEach(() => { while (cleanups.length) cleanups.pop()(); });
    after(async () => {
        await server.stop();
        for (const d of [root, out]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    // <main> without the engine's own attributes and without the borders between neighbouring text nodes
    const view = (doc) => {
        const main = doc.querySelector('main').cloneNode(true);
        for (const el of main.querySelectorAll('*')) for (const a of [...el.attributes]) if (a.name.startsWith('data-t-')) el.removeAttribute(a.name);
        main.normalize();
        return main;
    };
    const open = async (html, url = 'http://localhost/page.html') => {
        const r = await csr(html, { url });
        cleanups.push(r.cleanup);
        return r;
    };
    const local = async (page) => {
        const b = bootLocal({ root, page });
        cleanups.push(b.cleanup);
        await b.ready();
        return b;
    };
    const check = (doc) => {
        const main = doc.querySelector('main');
        const first = main.querySelector('div');
        assert.deepStrictEqual([...first.children].map(e => e.tagName), ['P', 'H3', 'UL', 'P']);
        assert.ok(first.textContent.includes(TRICKY), first.textContent);
        assert.ok(first.textContent.endsWith(' + SITE'), 'the placeholder of the page itself is resolved');
        assert.strictEqual(first.querySelector('h3').textContent, '小見出し {site.name}');
        assert.deepStrictEqual([...first.querySelectorAll('a')].map(a => [a.getAttribute('href'), a.getAttribute('rel')]),
            [['about.html', null], ['https://example.com/a_(b)?x={site.name}&y=1', 'nofollow ugc noopener'], ['a{site.name}b', null]]);
        assert.strictEqual(main.querySelectorAll('div')[1].innerHTML.startsWith('one<br><br>two &lt;b&gt;&amp;lt;\u3000はじめ **太字**'), true);
        assert.strictEqual(main.querySelector('p[title]').getAttribute('title'), POST.body);
        assert.strictEqual(main.querySelector('p[title]').textContent, '{ post.body | lines } .');
        assert.strictEqual(main.querySelectorAll('article').length, 2);
        assert.strictEqual(main.querySelector('article ul').children.length, 2);
        assert.strictEqual(main.querySelectorAll('img, script, [onerror], pre p, h1 p, button a, a a, svg text *, textarea *, option *').length, 0);
        assert.ok(!main.textContent.includes('\\{ post'));
    };

    test('server output read by the browser engine, the browser engine alone and a static build are the same page', async () => {
        const local1 = await local('page.html');
        check(local1.doc);
        const expected = view(local1.doc);
        while (cleanups.length) cleanups.pop()();
        for (const [name, html] of [['server', served], ['static build', built]]) {
            const r = await open(html);
            check(r.document);
            assert.strictEqual(view(r.document).innerHTML, expected.innerHTML, name);
            assert.strictEqual(r.document.title, 'T');
            assert.strictEqual(r.document.querySelector('meta[name=description]').getAttribute('content'), POST.body);
            while (cleanups.length) cleanups.pop()();
        }
    });

    test('a second pass of the engine changes nothing', async () => {
        for (const html of [served, built]) {
            const r = await open(html);
            const before = view(r.document).innerHTML;
            await r.Bracify.initializeBracify();
            await r.Bracify.initializeBracify();
            assert.strictEqual(view(r.document).innerHTML, before);
        }
        const b = await local('page.html');
        const before = view(b.doc).innerHTML;
        await b.Bracify.initializeBracify();
        assert.strictEqual(view(b.doc).innerHTML, before);
    });

    test('after an SPA navigation, with a server and with a folder', async () => {
        const r = await open('<!DOCTYPE html><html><head><title>Top</title></head><body><h1>Top</h1></body></html>', 'http://localhost/index.html');
        const saved = ['history', 'FormData'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
        for (const [k] of saved) Object.defineProperty(globalThis, k, { value: r.window[k], configurable: true, writable: true });
        cleanups.push(() => { for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
        r.window.scrollTo = () => { };
        const reply = async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => served });
        r.window.fetch = reply;
        globalThis.fetch = reply;
        await r.Bracify.navigate('page.html');
        check(r.document);
        const viaServer = view(r.document).innerHTML;
        while (cleanups.length) cleanups.pop()();

        const b = await local('index.html');
        await b.Bracify.navigate('page.html');
        check(b.doc);
        assert.strictEqual(viaServer, view(b.doc).innerHTML);
    });

    test('404.html', async () => {
        const res = await fetch(base + '/no-such-page.html');
        assert.strictEqual(res.status, 404);
        assert.match(await res.text(), /<div id="nf"><p>\u3000はじめ <strong>太字<\/strong> &lt;img/);
    });
});

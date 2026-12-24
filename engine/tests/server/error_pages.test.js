// Error pages (404.html / 500.html) and data-t-required on the server (#127).
// Spec: docs/ja/project-structure.md ("エラーページ"), docs/ja/attributes.md ("データが無いときに 404 にする").
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');

const SECRET = 'SECRET-DB-MESSAGE';
const PASSWORD = 'password-1234';
const META = '<meta name="bracify-access" content="admin">';
const PAGE404 = `<!DOCTYPE html><html><head><title>E404</title></head><body data-t-include="_parts/layout.html"><div data-t-content="main">
<a id="home" href="index.html">Home</a><a id="jump" href="#menu">Menu</a><a id="bound" href="#{?h}">Bound</a><p id="q">{?id}</p></div></body></html>`;
const PAGE500 = `<!DOCTYPE html><html><head><title>E500</title><link data-t-source="top" href="_sys/data/books.json"></head><body data-t-include="_parts/layout.html"><div data-t-content="main">
<p id="site">[{site.name}]</p><p id="q">{?id}</p><p id="today">{_sys.today}</p></div></body></html>`;

const src = (name, href, attrs = '') => `<link data-t-source="${name}"${href === null ? '' : ` href="${href.replace(/&/g, '&amp;')}"`} ${attrs}>`;
const book = (attrs = 'data-t-required') => src('book', '_sys/data/books.json?id={?id}&_limit=1', attrs);
const page = (head, body = '') => `<!DOCTYPE html><html><head><title>PAGE</title>${head}</head><body>${body}<p id="mark">MARK</p></body></html>`;

const BASE = {
    '_parts/layout.html': `${src('site', '_sys/data/site.json')}<nav id="menu">menu</nav><div data-t-content="main"></div><footer>{site.name}
<form id="contact" method="POST" action="/_sys/data/messages.json" data-t-access="public" data-t-redirect="thanks.html"><input name="name"><button>Send</button></form></footer>`,
    '_parts/admin.html': `<!DOCTYPE html><html><head>${META}</head><body><div data-t-content="main"></div></body></html>`,
    '_parts/kind-secret.html': META,
    'index.html': page('', 'INDEX'),
    'thanks.html': page('', 'THANKS'),
    'check.html': page('', '<p>{_sys.form.name}</p>'),
    'login.html': page('', 'LOGIN'),
    'book.html': page(book(), '<h1>{book.title}</h1>'),
    'shop/item.html': page(book(), '<h1>{book.title}</h1>'),
    'admin.html': page(META + book(), '{book.title}'),
    'blog/404.html': page('', 'ORDINARY'),
    'throw.html': page('', 'THROW-HERE'),
    '.env': 'KEY=1',
    'style.css': 'body{}',
    '_sys/data/books.json': JSON.stringify([{ id: '1', title: 'One', author_id: 'a1', kind: 'secret' }, { id: '2', title: 'Two', author_id: 'gone', kind: 'none' }]),
    '_sys/data/authors.json': JSON.stringify([{ id: 'a1', name: 'Ann' }]),
    '_sys/data/site.json': JSON.stringify({ name: 'SITE-NAME' }),
    '_sys/data/none.json': '[]',
    '_sys/data/blank.json': '{}',
    '_sys/data/messages.json': '[]',
    '_sys/data/broken.json': '[{'
};

const tmp = [];
const makeProject = (files = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-errpages-'));
    tmp.push(dir);
    for (const [rel, content] of Object.entries({ ...BASE, ...files })) {
        if (content === null) continue;
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
    }
    return dir;
};
const PAGES = { '404.html': PAGE404, '500.html': PAGE500 };

// The module-level database serves one project at a time: every server is stopped before the next one
async function withServer({ files = {}, dev = false, dir = makeProject(files), open = true, routes }, fn) {
    if (routes) {
        db.setDriver(sqlite3);
        const m = await db.openProject(dir);
        await m.projectDB.saveConfig('db', routes(dir));
        await m.close();
    }
    const logs = [];
    const server = new EngineServer(0, (line) => logs.push(String(line)), { sqlite3, dev, publicMinMs: 0 });
    server.feedOptions = { isAllowedAddress: () => true };
    if (open) await server.setCurrentProjectPath(dir);
    const port = await server.start();
    // The path is sent as written; no Accept header unless given
    const ask = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const r = http.request({ port, method, path: p, agent: false, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
            const parts = [];
            res.on('data', (c) => parts.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
        });
        r.on('error', reject);
        r.end(body);
    });
    const origin = `http://localhost:${port}`;
    const send = (p, fields, referer, headers = {}) => ask(p, {
        method: 'POST', body: new URLSearchParams(fields).toString(),
        headers: { Host: `localhost:${port}`, 'Content-Type': 'application/x-www-form-urlencoded', ...(referer ? { Referer: origin + referer } : {}), ...headers }
    });
    const login = async () => ({ Cookie: (await send('/_sys/auth/login', { password: PASSWORD })).headers['set-cookie'][0].split(';')[0] });
    try { return await fn({ server, ask, send, login, logs, dir }); } finally { await server.stop(); }
}

const titleOf = (r) => (/<title>(.*?)<\/title>/.exec(r.body) || [])[1];
const domOf = (r) => new JSDOM(r.body).window.document;
const attr = (doc, sel, name) => doc.querySelector(sel).getAttribute(name);
function assertPage(r, status, title, what = '') {
    assert.strictEqual(r.status, status, what);
    assert.strictEqual(titleOf(r), title, what);
    assert.strictEqual(r.headers['cache-control'], 'no-store', what);
    assert.match(r.headers.vary || '', /Cookie/, what);
    assert.match(r.body, /<meta name="robots" content="noindex">/, what);
    assert.ok(!r.body.includes('data-t-required'), what);
}
function assertText(r, status, text, what = '') {
    assert.strictEqual(r.status, status, what);
    assert.strictEqual(r.body, text, what);
}
const is404 = (r, what) => assertPage(r, 404, 'E404', what);
const is500 = (r, what) => assertPage(r, 500, 'E500', what);
const isPlain404 = (r, what) => assertText(r, 404, 'Not Found', what);
const isPlain500 = (r, what) => assertText(r, 500, 'Internal Server Error', what);
const isFound = (r, what) => { assert.strictEqual(r.status, 200, what); assert.match(r.body, /MARK/, what); };

async function patched(obj, key, impl, fn) {
    const orig = obj[key];
    obj[key] = impl(orig);
    try { return await fn(); } finally { obj[key] = orig; }
}
// Reads of these entities fail
const failing = (names, fn) => patched(db, 'find', (find) => async (entity, ...rest) => {
    if (names.includes(entity)) throw new Error(SECRET);
    return find(entity, ...rest);
}, fn);
// Pages with the text THROW-HERE cannot be rendered
const throwing = async (server, fn) => patched(server, 'getRenderer', (get) => async () => {
    const r = await get.call(server);
    return { processHTML: (html, ...rest) => { if (html.includes('THROW-HERE')) throw new Error(SECRET); return r.processHTML(html, ...rest); } };
}, fn);

let savedPassword;
before(() => { savedPassword = process.env.BRACIFY_ADMIN_PASSWORD; process.env.BRACIFY_ADMIN_PASSWORD = PASSWORD; });
after(() => {
    if (savedPassword === undefined) delete process.env.BRACIFY_ADMIN_PASSWORD; else process.env.BRACIFY_ADMIN_PASSWORD = savedPassword;
    for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

describe('what answers with 404.html (#127)', () => {
    for (const dev of [false, true]) test(`missing URLs, by extension and Accept header (${dev ? 'development' : 'production'})`, async () => {
        await withServer({ files: PAGES, dev }, async ({ ask }) => {
            const html = 'text/html,application/xhtml+xml,*/*;q=0.8';
            for (const p of ['/nope.html', '/nope.HTM', '/nope', '/blog/', '/a/b/c', '/nope%2Ehtml']) {
                for (const Accept of [undefined, '*/*', html]) is404(await ask(p, { headers: Accept ? { Accept } : {} }), `${p} ${Accept}`);
            }
            for (const p of ['/nope.png', '/old.pdf', '/favicon.ico', '/nope.css', '/nope.js']) {
                for (const Accept of [undefined, '*/*', 'image/avif,*/*']) isPlain404(await ask(p, { headers: Accept ? { Accept } : {} }), `${p} ${Accept}`);
                is404(await ask(p, { headers: { Accept: html } }), p);
            }
            const head = await ask('/nope.html', { method: 'HEAD' });
            assert.strictEqual(head.status, 404);
            assert.strictEqual(head.body, '');
            assert.ok(Number(head.headers['content-length']) > 100, 'the headers of 404.html');
            for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) isPlain404(await ask('/nope.html', { method, headers: { Accept: html } }), method);
        });
    });

    test('without 404.html every one of them is the same short text', async () => {
        await withServer({}, async ({ ask }) => {
            for (const p of ['/nope.html', '/blog/', '/nope.png', '/404.html', '/500.html', '/book.html?id=9', '/shop/item.html', '/.env']) {
                const r = await ask(p, { headers: { Accept: 'text/html' } });
                isPlain404(r, p);
                assert.strictEqual(r.headers['cache-control'], 'no-store');
            }
            for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) isPlain404(await ask('/nope.html', { method }), method);
        });
    });

    test('answers that stay as they were', async () => {
        await withServer({ files: PAGES }, async ({ ask, send }) => {
            for (const [p, status, text] of [['/_sys/data/books.json', 403, 'Access Denied'], ['/_parts/layout.html', 403, 'Access Denied'], ['/_parts/nope.html', 403, 'Access Denied'],
                ['/_sys/files/AAAAAAAAAAAAAAAAAAAAAA', 404, 'Not Found'], ['/%zz', 400, 'Bad Request']]) assertText(await ask(p), status, text, p);
            assert.deepStrictEqual(JSON.parse((await ask('/_sys/feeds.json?href=x')).body), { error: 'Not Found' });
            const denied = await ask('/admin.html');
            assert.strictEqual(denied.status, 303);
            assert.match(denied.headers.location, /^\/login\.html\?next=/);
            isFound(await ask('/login.html'));
            isFound(await ask('/blog/404.html'), 'only the one at the top is an error page');
            assert.strictEqual((await ask('/style.css')).body, 'body{}');
            const failed = await send('/_sys/auth/login', { password: 'wrong' }, '/login.html');
            assert.strictEqual(failed.status, 303);
            assert.match(failed.headers.location, /^\/login\.html\?error=/);
            const refused = await send('/_sys/data/books.json', { title: 'x' }, '/book.html?id=1');
            assert.strictEqual(refused.status, 303);
            assert.strictEqual((await ask('/_sys/data/books.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' })).headers['content-type'], 'application/json; charset=utf-8');
            assertText(await ask('/nope.html', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `"${'x'.repeat(150 * 1024)}"` }), 413, 'Payload Too Large');
        });
    });

    test('a server without a project answers with the short text', async () => {
        await withServer({ open: false }, async ({ ask, logs }) => {
            for (const p of ['/', '/nope.html', '/a.png', '/404.html', '/500.html']) isPlain404(await ask(p, { headers: { Accept: 'text/html' } }), p);
            assert.ok(!logs.some(l => /error/i.test(l)), logs.join('\n'));
        });
    });

    test('404.html opened directly is 404, 500.html is 200; a 404.html that is a link into another folder is not used', async () => {
        await withServer({ files: PAGES }, async ({ ask }) => {
            is404(await ask('/404.html'));
            assertPage(await ask('/500.html'), 200, 'E500');
        });
        const dir = makeProject();
        fs.symlinkSync(path.join(dir, '_parts', 'layout.html'), path.join(dir, '404.html'));
        await withServer({ dir }, async ({ ask }) => isPlain404(await ask('/nope.html')));
    });

    test('404.HTML and 500.HTML: the error pages where the case of file names does not matter, else missing pages', async () => {
        const files = { '404.HTML': PAGE404, '500.HTML': PAGE500 };
        await withServer({ files }, async ({ server, ask, dir }) => throwing(server, async () => {
            const same = fs.existsSync(path.join(dir, '404.html'));
            for (const p of ['/404.HTML', '/nope.html']) (same ? is404 : isPlain404)(await ask(p), p);
            if (same) assertPage(await ask('/500.HTML'), 200, 'E500'); else isPlain404(await ask('/500.HTML'));
            (same ? is500 : isPlain500)(await ask('/throw.html'));
        }));
        await withServer({ files: { '404.html': PAGE404, '500.HTML': PAGE500 } }, async ({ ask, dir }) => {
            const r = await ask('/500.HTML');
            if (fs.existsSync(path.join(dir, '500.html'))) assertPage(r, 200, 'E500'); else is404(r);
        });
    });

    test('404.html has layouts, data and the values of the opened URL, and never the restored input of a form', async () => {
        await withServer({ files: { ...PAGES, '404.html': PAGE404.replace('</div>', '<p id="user">[{_sys.user.role}]</p><p id="day">{_sys.today}</p></div>') } }, async ({ ask, send, login }) => {
            const doc = domOf(await ask('/nope.html?id=%3Cb%3E'));
            assert.match(doc.querySelector('footer').textContent, /SITE-NAME/);
            assert.strictEqual(doc.querySelector('#q').textContent, '<b>');
            assert.strictEqual(doc.querySelector('#q').children.length, 0);
            assert.match(doc.querySelector('#day').textContent, /^\d{4}-\d\d-\d\d$/);
            assert.strictEqual(doc.querySelector('#user').textContent, '[]');
            assert.strictEqual(domOf(await ask('/nope.html', { headers: await login() })).querySelector('#user').textContent, '[admin]');
            // A refused send (no token) goes back to the page it came from: nothing of it is shown there
            const refused = await send('/_sys/data/messages.json', { name: 'TYPED-VALUE' }, '/nope.html');
            assert.strictEqual(refused.status, 303);
            const again = await ask(refused.headers.location, { headers: { Cookie: (refused.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ') } });
            is404(again);
            assert.ok(!/TYPED-VALUE|__flash|"errors"/.test(again.body));
        });
    });
});

describe('what an outsider can tell apart (#127)', () => {
    const same = (a, b, names) => {
        const plain = (r) => { const { date, etag, ...headers } = r.headers; return JSON.parse(names.reduce((s, n) => s.replaceAll(n, '*'), JSON.stringify([r.status, headers, r.body]).replace(/v1\.\d+\.[\w-]+/g, 'TOKEN'))); };
        assert.deepStrictEqual(plain(a), plain(b));
    };
    test('dot files, underscore names and protected data answer the same whether they exist or not', async () => {
        const [adminOnly, unknown] = ['A'.repeat(22), 'B'.repeat(22)];
        const upload = { [`_sys/uploads/${adminOnly}`]: 'x', [`_sys/uploads/${adminOnly}.json`]: JSON.stringify({ version: 1, access: 'admin', name: 'x.txt', type: 'text/plain', size: 1 }) };
        for (const files of [{ ...PAGES, ...upload }, upload]) await withServer({ files }, async ({ ask, login }) => {
            const file = await ask('/_sys/files/' + adminOnly);
            isPlain404(file);
            same(file, await ask('/_sys/files/' + unknown), []);
            assert.strictEqual((await ask('/_sys/files/' + adminOnly, { headers: await login() })).status, 200, 'the file is there');
            for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
                same(await ask('/.env', { method }), await ask('/.nop', { method }), ['.env', '.nop']);
                same(await ask('/%5fparts/layout.html', { method }), await ask('/%5fparts/nolayo.html', { method }), ['layout', 'nolayo']);
            }
            same(await ask('/admin.html?id=1'), await ask('/admin.html?id=9'), ['id%3D1', 'id%3D9']);
        });
    });

    test('a protected page asks for the login first; its data decides only after the login', async () => {
        await withServer({ files: PAGES }, async ({ ask, login }) => {
            const headers = await login();
            isFound(await ask('/admin.html?id=1', { headers }));
            is404(await ask('/admin.html?id=9', { headers }));
        });
        await withServer({ files: PAGES, dev: true }, async ({ ask }) => is404(await ask('/admin.html?id=9')));
    });

    const variants = {
        page: (html) => html.replace('<title>', META + '<title>'),
        layout: (html) => `<body data-t-include="_parts/admin.html"><div data-t-content="main"><title>${/<title>(.*?)</.exec(html)[1]}</title></div></body>`,
        'part chosen by the page': (html) => html.replace('</div>', '<div data-t-include="_parts/kind-{?kind}.html"></div></div>')
    };
    for (const [name, change] of Object.entries(variants)) test(`error pages only the administrator can see are not shown to others (${name})`, async () => {
        const files = { '404.html': change(PAGE404), '500.html': change(PAGE500) };
        const q = '?kind=secret';
        await withServer({ files }, async ({ server, ask, login }) => throwing(server, async () => {
            for (const p of ['/nope.html', '/404.html', '/500.html', '/book.html']) isPlain404(await ask(p + q), p);
            isPlain500(await ask('/throw.html' + q));
            const headers = await login();
            is404(await ask('/nope.html' + q, { headers }));
            is500(await ask('/throw.html' + q, { headers }));
            assertPage(await ask('/500.html' + q, { headers }), 200, 'E500');
        }));
        await withServer({ files, dev: true }, async ({ server, ask, logs }) => throwing(server, async () => {
            is404(await ask('/nope.html' + q));
            is500(await ask('/throw.html' + q));
            assert.ok(logs.some(l => /WARNING: 404\.html is protected/.test(l)));
        }));
    });

    test('one failure gives one answer: an error page that cannot be rendered is replaced by the short text', async () => {
        const files = { '404.html': PAGE404 + 'THROW-HERE', '500.html': PAGE500 + 'THROW-HERE' };
        await withServer({ files }, async ({ server, ask }) => throwing(server, async () => {
            for (const p of ['/nope.html', '/404.html', '/book.html?id=9']) isPlain404(await ask(p), p);
            isPlain500(await ask('/throw.html'));
            isPlain500(await ask('/500.html'));
            isFound(await ask('/'));
        }));
    });

    test('500.html reads no data and tells nothing about the error', async () => {
        await withServer({ files: PAGES }, async ({ server, ask, logs }) => throwing(server, async () => {
            let reads = 0;
            await patched(db, 'find', (find) => async (...a) => { reads++; return find(...a); }, async () => {
                const r = await ask('/throw.html?id=ID-VALUE');
                is500(r);
                assertPage(await ask('/500.html'), 200, 'E500');
                assert.strictEqual(reads, 0);
                const doc = domOf(r);
                assert.strictEqual(doc.querySelector('#site').textContent, '[]');
                assert.strictEqual(doc.querySelector('#q').textContent, 'ID-VALUE');
                assert.match(doc.querySelector('#today').textContent, /^\d{4}-/);
                assert.ok(!/SECRET|data-t-source|SITE-NAME|"site":|"top":/.test(r.body + JSON.stringify(r.headers)), r.body);
                assert.ok(logs.some(l => l.includes(SECRET)), 'the reason is in the log');
                const head = await ask('/throw.html', { method: 'HEAD' });
                assert.deepStrictEqual([head.status, head.body], [500, '']);
                isPlain500(await ask('/throw.html', { method: 'POST' }), 'only when a page was opened');
            });
        }));
    });

    test('500.html is empty also above its data sources; other pages stay as they were', async () => {
        const late = (title, more = '') => `<!DOCTYPE html><html><head><title>${title}</title></head><body data-t-include="_parts/late.html"><div data-t-content="main"><p id="mark">MARK</p>${more}</div></body></html>`;
        const files = {
            '_parts/late.html': `<p id="above">[{site.name}]</p><ul><li data-t-list="top">{top.title}</li></ul><div data-t-content="main"></div>${src('site', '_sys/data/site.json')}${src('top', '_sys/data/books.json')}<p id="below">[{site.name}]</p>`,
            '404.html': late('E404'), 'late.html': late('PAGE'),
            // Names that are special to JavaScript or to the engine
            '500.html': late('E500', `<p id="today">{_sys.today}</p><p id="proto">[{__proto__.name}]</p>${src('__proto__', '_sys/data/site.json')}${src('constructor', '_sys/data/site.json')}${src('_sys', '_sys/data/site.json')}`)
        };
        await withServer({ files }, async ({ server, ask }) => throwing(server, async () => {
            const texts = (r) => ['#above', '#below'].map(s => domOf(r).querySelector(s).textContent);
            const error = await ask('/throw.html'), opened = await ask('/500.html');
            is500(error);
            assertPage(opened, 200, 'E500');
            for (const r of [error, opened]) {
                assert.deepStrictEqual(texts(r), ['[]', '[]']);
                assert.match(domOf(r).querySelector('#today').textContent, /^\d{4}-/);
                assert.strictEqual(domOf(r).querySelector('#proto').textContent, '[]');
                assert.ok(!r.body.includes('SITE-NAME'));
            }
            for (const p of ['/nope.html', '/late.html']) assert.deepStrictEqual(texts(await ask(p)), ['[{site.name}]', '[SITE-NAME]'], p);
        }));
    });

    test('an error after the page was sent adds no second answer', async () => {
        await withServer({ files: PAGES }, async ({ server, ask, logs }) => {
            const { send } = server.app.response;
            server.app.response.send = function (body) { send.call(this, body); throw new Error(SECRET); };
            isFound(await ask('/index.html'));
            assert.ok(logs.some(l => l.includes('SSR Error: ' + SECRET)));
            assert.ok(!logs.some(l => /Unhandled error|500\.html/.test(l)), logs.join('\n'));
        });
    });

    test('an error outside a page: 500.html for a page request, the short text for others', async () => {
        await withServer({ files: PAGES }, async ({ server, ask }) => patched(server, 'locateProjectFile', (locate) => function (p) {
            if (/^\/boom/.test(p)) throw new Error(SECRET);
            return locate.call(server, p);
        }, async () => {
            is500(await ask('/boom.html'));
            isPlain500(await ask('/boom.png'));
            isPlain500(await ask('/boom.html', { method: 'POST' }));
        }));
    });
});

describe('data-t-required on the server (#127)', () => {
    const q = (href) => `_sys/data/${href}`;
    const REQ = 'data-t-required';
    const order = src('order', q('orders.json?id=1&_limit=1'));
    const FEED = 'http://127.0.0.1:1/feed.xml';
    // name: [head, expected, { query, body, files }]
    const CASES = {
        'a record': [book(), 200, { query: '?id=1' }],
        'no record': [book(), 404, { query: '?id=9' }],
        'any value of the attribute counts': [book('data-t-required="false"'), 404, { query: '?id=9' }],
        'without the attribute': [book(''), 200, { query: '?id=9' }],
        'the attribute on another element': [`${book('')}<meta name="x" data-t-required>`, 200, { query: '?id=9' }],
        'no id in the URL': [book(), 404],
        'an empty id': [book(), 404, { query: '?id=' }],
        'one of two is empty': [src('a', q('books.json?id=1'), REQ) + src('b', q('none.json'), REQ), 404],
        'one without the attribute is empty': [src('a', q('books.json?id=1'), REQ) + src('b', q('none.json')), 200],
        'one without the attribute fails': [src('a', q('books.json?id=1'), REQ) + order, 200],
        'one without the attribute fails, and the required one is empty': [src('a', q('none.json'), REQ) + order, 500],
        'a chain that starts with a failure': [order + src('book', q('books.json?id={order.book_id}&_limit=1'), REQ), 500],
        'a required one fails': [src('o', q('orders.json?id=1'), REQ), 500],
        'another condition without a value': [src('b', q('books.json?title={?t}'), REQ), 200],
        'one-record data': [src('s', q('site.json?id={?id}&_limit=1'), REQ), 200, { query: '?id=9' }],
        'a data file with only {}': [src('s', q('blank.json?_limit=1'), REQ), 200],
        'past the last page': [src('b', q('books.json?_limit=1&_offset=50'), REQ), 200],
        '_limit=0': [src('b', q('books.json?_limit=0'), REQ), 200],
        'past the last page of no records': [src('b', q('none.json?_limit=1&_offset=50'), REQ), 404],
        'a search without results': [src('b', q('books.json?_q=zzz'), REQ), 404],
        'a feed that cannot be read': [src('f', FEED, REQ), 200],
        'an href that is not a data source': [src('b', '_sys/date/books.json', REQ), 500],
        'no href': [src('b', null, REQ), 500],
        'an empty href': [src('b', '', REQ), 500],
        'no data file': [src('b', q('unknown.json'), REQ), 404],
        'a broken data file and no data': [src('b', q('broken.json'), REQ), 500],
        'a broken data file without the attribute, the required one empty': [src('b', q('broken.json')) + src('n', q('none.json'), REQ), 500],
        'in a part': ['', 404, { query: '?id=9', body: '<div data-t-include="_parts/book.html"></div>', files: { '_parts/book.html': book() } }],
        'a chain, both there': [book() + src('author', q('authors.json?id={book.author_id}&_limit=1'), REQ), 200, { query: '?id=1' }],
        'a chain, the second empty': [book('') + src('author', q('authors.json?id={book.author_id}&_limit=1'), REQ), 404, { query: '?id=2' }],
        'a chain, the first empty': [book('') + src('author', q('authors.json?id={book.author_id}&_limit=1'), REQ), 404, { query: '?id=9' }],
        'inside an element removed by data-t-if': ['', 200, { body: `<div data-t-if="_sys.query.x">${src('n', q('none.json'), REQ)}</div>` }],
        'its own data-t-if is false': [src('n', q('none.json'), `${REQ} data-t-if="_sys.query.x"`), 200],
        'its own data-t-if is true': [src('n', q('none.json'), `${REQ} data-t-if="_sys.query.x"`), 404, { query: '?x=1' }],
        'a failure removed by its data-t-if still counts': [src('o', q('orders.json'), 'data-t-if="_sys.query.x"') + src('n', q('none.json'), REQ), 500],
        'inside a list': [src('list', q('books.json')), 404, { body: `<div data-t-list="list">${src('a', q('authors.json?id={list.author_id}'), REQ)}</div>` }]
    };
    for (const dev of [false, true]) test(`each case (${dev ? 'development' : 'production'})`, async () => {
        const files = { ...PAGES };
        Object.entries(CASES).forEach(([, [head, , o = {}]], i) => Object.assign(files, { [`c${i}.html`]: page(head, o.body) }, o.files));
        await withServer({ files, dev }, async ({ ask, logs }) => failing(['orders'], async () => {
            let i = 0;
            for (const [name, [, expected, o = {}]] of Object.entries(CASES)) {
                const p = `/c${i++}.html${o.query || ''}`;
                const r = await ask(p);
                ({ 200: isFound, 404: is404, 500: is500 })[expected](r, name);
                assert.ok(!r.body.includes('data-t-required'), name);
                if (expected !== 200) assert.ok(logs.some(l => l.startsWith(`[Bracify] ${expected}: ${p} - "`) || l.startsWith(`[Bracify] ${expected}: ${p} - no data for "`)), name + ': the reason is in the log');
            }
            const feed = `/c${Object.keys(CASES).indexOf('a feed that cannot be read')}.html`;
            await ask(feed);
            assert.strictEqual(logs.filter(l => /WARNING: data-t-required has no effect/.test(l)).length, 1, 'one warning for the feed');
        }));
    });

    test('the names in the log', async () => {
        await withServer({ files: { ...PAGES, 'chain.html': page(order + src('book', q('books.json?id={order.book_id}'), REQ)) } }, async ({ ask, logs }) => failing(['orders'], async () => {
            await ask('/book.html?id=9');
            await ask('/chain.html');
            assert.ok(logs.includes('[Bracify] 404: /book.html?id=9 - no data for "book" (data-t-required)'));
            assert.ok(logs.includes('[Bracify] 500: /chain.html - "order" could not be read'));
        }));
    });

    test('a broken data file whose data was imported before is judged by that data', async () => {
        const dir = makeProject({ ...PAGES, 'x.html': page(src('b', q('books.json?id={?id}'), REQ)) });
        await withServer({ dir }, async ({ ask }) => isFound(await ask('/x.html?id=1')));
        fs.writeFileSync(path.join(dir, '_sys/data/books.json'), '[{"id":');
        await withServer({ dir }, async ({ ask }) => {
            isFound(await ask('/x.html?id=1'));
            is404(await ask('/x.html?id=9'));
        });
    });

    test('a routed database that cannot be opened is a failure; one that opens is not', async () => {
        const files = {
            ...PAGES,
            'driver.html': page(src('b', q('no_driver.json'), REQ)),
            'closed.html': page(src('b', q('closed.json'), REQ)),
            'opens.html': page(src('b', q('opens.json'), REQ)),
            // The built-in database answers for the closed one: its record must not lead to a 404 either
            'chain.html': page(src('o', q('closed_data.json?_limit=1')) + src('b', q('books.json?id={o.book_id}'), REQ)),
            'plain.html': page(src('b', q('closed.json')) + src('a', q('books.json'), REQ)),
            '_sys/data/closed_data.json': JSON.stringify([{ id: '1', book_id: '9' }])
        };
        const sqlite = (target_entity, storage) => ({ target_entity, engine: 'sqlite', option: { storage } });
        const routes = (dir) => [{ target_entity: 'no_driver', engine: 'mysql', option: {} }, sqlite('closed*', path.join(dir, '_parts')), sqlite('opens', path.join(dir, '_sys', 'other.db'))];
        await withServer({ files, routes }, async ({ ask }) => {
            is500(await ask('/driver.html'), 'no driver');
            is500(await ask('/closed.html'), 'cannot be opened');
            is404(await ask('/opens.html'), 'opened, no records');
            is500(await ask('/chain.html'), 'a chain that starts with it');
            isFound(await ask('/plain.html'), 'the required source has data');
        });
    });

    test('a routed database that is back before the page is finished: the answer is still 500, and the next one is right', async () => {
        const files = { ...PAGES, 'x.html': page(src('r', q('routed.json'), REQ) + src('b', q('books.json'))) };
        const storage = (dir) => path.join(dir, '_sys', 'other.db');
        const routes = (dir) => [{ target_entity: 'routed', engine: 'sqlite', option: { storage: storage(dir) } }];
        await withServer({ files, routes }, async ({ ask, dir }) => {
            fs.mkdirSync(storage(dir)); // a folder in the way of the file: it cannot be opened
            await patched(db, 'find', (find) => async (entity, ...rest) => {
                if (entity === 'books' && fs.statSync(storage(dir)).isDirectory()) {
                    fs.rmdirSync(storage(dir));
                    await find('routed', {});
                }
                return find(entity, ...rest);
            }, async () => {
                is500(await ask('/x.html'));
                assert.strictEqual(db.routeFailed('routed'), false, 'it was open when the page was judged');
                is404(await ask('/x.html'));
            });
        });
    });

    test('a search that is not made does not count a routed database as closed', async () => {
        const files = {
            ...PAGES,
            'x.html': page(src('u', q('users.json?_q=a'), REQ)),
            // The name of the password field is not known, so nothing of the entity is searched
            'form.html': page('', '<form method="POST" action="/_sys/data/users.json"><input type="password" name="{x}"></form>')
        };
        const routes = (dir) => [{ target_entity: 'users', engine: 'sqlite', option: { storage: path.join(dir, '_sys', 'other.db') } }];
        await withServer({ files, routes }, async ({ ask }) => {
            is404(await ask('/x.html'), 'before the database is used');
            await db.find('users', {});
            is404(await ask('/x.html'), 'after');
        });
    });

    test('404.html never judges itself, and its own failing sources are only empty', async () => {
        const files = { ...PAGES, '404.html': PAGE404.replace('<title>', src('n', q('none.json'), REQ) + src('o', q('orders.json'), REQ) + '<title>') };
        await withServer({ files }, async ({ ask }) => failing(['orders'], async () => {
            for (const p of ['/nope.html', '/404.html', '/book.html?id=9']) is404(await ask(p), p);
        }));
    });
});

describe('error pages at URLs in subfolders (#127)', () => {
    test('a <base> only where it is needed, and never over the one of the page', async () => {
        await withServer({ files: PAGES }, async ({ ask }) => {
            for (const p of ['/nope.html', '/book.html?id=9', '/404.html', '/500.html']) {
                const doc = domOf(await ask(p));
                assert.strictEqual(doc.querySelector('base'), null, p);
                if (p !== '/500.html') assert.strictEqual(attr(doc, '#jump', 'href'), '#menu', p);
                assert.strictEqual(attr(doc, '#contact', 'data-t-redirect'), 'thanks.html', p);
            }
            for (const p of ['/blog/old.html', '/a/b/c', '/blog/', '/shop/item.html?id=9']) {
                const doc = domOf(await ask(p));
                assert.strictEqual(doc.head.firstElementChild.outerHTML, '<base href="/" data-t-base="">', p);
                assert.strictEqual(attr(doc, '#jump', 'href'), p + '#menu', p);
                assert.strictEqual(attr(doc, '#home', 'href'), 'index.html');
            }
        });
        await withServer({ files: { ...PAGES, 'shop/x.html': page(src('n', '_sys/date/x.json', 'data-t-required')) } }, async ({ ask }) => {
            const r = await ask('/shop/x.html');
            is500(r);
            assert.strictEqual(attr(domOf(r), 'base', 'href'), '/');
        });
        const head = (html) => PAGE404.replace('<title>', html + '<title>');
        await withServer({ files: { '404.html': head('<base href="/top/"><meta name="Robots" content="all">') } }, async ({ ask }) => {
            const doc = domOf(await ask('/a/b/c'));
            assert.strictEqual(doc.querySelectorAll('base').length, 1);
            assert.strictEqual(attr(doc, '#jump', 'href'), '#menu');
            assert.deepStrictEqual(Array.from(doc.querySelectorAll('meta'), m => m.getAttribute('content')), ['all'], 'the robots meta of the page stays');
        });
        await withServer({ files: { '404.html': head('<base target="_top">') } }, async ({ ask }) => {
            const doc = domOf(await ask('/a/b/c'));
            assert.strictEqual(attr(doc, 'base[data-t-base]', 'href'), '/');
            assert.ok(doc.querySelector('base[target="_top"]'));
        });
    });

    test('"#" links keep to the opened URL of this site, and nothing of the URL is evaluated', async () => {
        await withServer({ files: PAGES }, async ({ ask }) => {
            const hrefs = async (p) => { const doc = domOf(await ask(p)); return [attr(doc, '#jump', 'href'), attr(doc, '#bound', 'href')]; };
            assert.deepStrictEqual(await hrefs('/blog/x.html?h=part'), ['/blog/x.html?h=part#menu', '/blog/x.html?h=part#part']);
            for (const p of ['//other.example/x', '/\\other.example/x', '///other.example/x', '/\\/other.example/x']) {
                const [jump] = await hrefs(p);
                assert.strictEqual(new URL(jump, 'http://site.example/').origin, 'http://site.example', p);
            }
            assert.strictEqual((await hrefs('/blog/x.html?a={_sys.user.role}&b=\\'))[0], '/blog/x.html?a=%7B_sys.user.role%7D&b=%5C#menu');
        });
    });

    test('a form of a 404 page in a subfolder goes where its page says', async () => {
        const targets = { 'thanks.html': '/thanks.html', './thanks.html': '/thanks.html', '../../thanks.html': '/thanks.html', '..//thanks.html': '/thanks.html', '/thanks.html': '/thanks.html', '?a=1': '?a=1', '#done': '#done', 'https://other.example/x.html': 'https://other.example/x.html', '': '' };
        const forms = Object.keys(targets).map(t => `<form class="t" method="POST" action="/_sys/data/messages.json" data-t-redirect="${t}"></form>`).join('');
        const confirm = '<form id="confirm" method="POST" action="/_sys/data/messages.json" data-t-access="public" data-t-confirm="check.html"><input name="name"></form>';
        await withServer({ files: { '404.html': PAGE404.replace('</div>', forms + confirm + '</div>') } }, async ({ ask, send }) => {
            const doc = domOf(await ask('/blog/old.html'));
            for (const f of doc.querySelectorAll('form.t')) f.dataset.hidden = f.querySelector('[name="data-t-redirect"]').value;
            const got = Array.from(doc.querySelectorAll('form.t'), f => [f.getAttribute('data-t-redirect'), f.dataset.hidden]);
            assert.deepStrictEqual(got, Object.values(targets).map(v => [v, v]));
            for (const [id, location, text] of [['contact', '/thanks.html', 'THANKS'], ['confirm', '/check.html', 'NAME-VALUE']]) {
                const fields = Object.fromEntries(Array.from(doc.querySelectorAll(`#${id} input`), i => [i.name, i.value]));
                const sent = await send('/_sys/data/messages.json', { ...fields, name: 'NAME-VALUE' }, '/blog/old.html');
                assert.strictEqual(sent.headers.location, location, id);
                const landed = await ask(location, { headers: { Cookie: (sent.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ') } });
                isFound(landed, id);
                assert.ok(landed.body.includes(text), id);
            }
            assert.strictEqual((await db.find('messages', {})).length, 1, 'the public form was saved');
        });
    });
});

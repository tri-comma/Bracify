/**
 * Production mode (no --dev) with an admin password: `node engine/start.cjs <app> <port>` against a temp copy of
 * examples/bracify-books whose _sys/settings.json holds adminPasswordHash (Issue #106).
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const h = require('./helpers.cjs');
const auth = require('../../engine/server/auth.cjs');

const PASSWORD = 'books admin secret';
let appDir, server;
const url = (p) => server.base + '/' + p.replace(/^\//, '');
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const get = (p, headers = {}) => fetch(url(p), { redirect: 'manual', headers });
const post = (p, fields, headers = {}) => fetch(url(p), { method: 'POST', redirect: 'manual', headers: { ...FORM, ...headers }, body: new URLSearchParams(fields).toString() });
const loc = (r) => r.headers.get('location') || '';
const cookieOf = (r) => (r.headers.getSetCookie().find(c => c.startsWith('bracify_session=')) || '').split(';')[0];
const bookCount = async () => {
    const r = await get('/books.html?q=' + encodeURIComponent('Production Test Book'));
    const doc = new JSDOM(await r.text()).window.document;
    return Array.from(doc.querySelectorAll('tbody tr td:nth-child(2) a')).filter(a => a.textContent.trim() === 'Production Test Book').length;
};

describe('bracify-books in production mode with an admin password', () => {
    before(async () => {
        appDir = h.makeAppCopy();
        fs.mkdirSync(path.join(appDir, '_sys'), { recursive: true });
        fs.writeFileSync(path.join(appDir, '_sys', 'settings.json'), JSON.stringify({ version: 1, adminPasswordHash: auth.hashPassword(PASSWORD) }));
        server = await h.startServer(appDir, []);
    });
    after(async () => { if (server) await server.stop(); if (appDir) await h.removeDir(appDir); });

    test('an anonymous request for a protected page is redirected to login.html with a clean next', async () => {
        const r = await get('/book-new.html');
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), '/login.html?next=%2Fbook-new.html');
        assert.ok(!(await r.text()).includes('Create book'));
        for (const p of ['/book-edit.html?id=1', '/author-new.html', '/author-edit.html?id=1']) assert.strictEqual((await get(p)).status, 303, p);
        assert.strictEqual((await get('/books.html')).status, 200, 'public pages stay open');
        assert.strictEqual((await get('/login.html')).status, 200);
    });

    test('a wrong password comes back to login.html with the error and a clean next', async () => {
        const r = await post('/_sys/auth/login', { password: 'not it not it', next: '/book-new.html' }, { referer: url('/book-new.html') });
        assert.strictEqual(r.status, 303);
        assert.ok(!cookieOf(r));
        const u = new URL(loc(r), 'http://x');
        assert.strictEqual(u.pathname, '/login.html');
        assert.strictEqual(u.searchParams.get('next'), '/book-new.html');
        assert.ok(u.searchParams.get('error'));
        const page = new JSDOM(await (await get(loc(r))).text()).window.document;
        assert.match(page.querySelector('.notice.warn').textContent, /Wrong password/);
        assert.strictEqual(page.querySelector('input[name="next"]').getAttribute('value'), '/book-new.html');
    });

    test('the right password lands on next; a book can be created while logged in, not before', async () => {
        const anon = await post('/_sys/data/books.json', { title: 'Production Test Book', author_id: '1', category_id: '1', 'data-t-redirect': '/books.html?saved=1' });
        assert.strictEqual(anon.status, 303);
        assert.match(loc(anon), /error=/);
        assert.strictEqual(await bookCount(), 0);

        const ok = await post('/_sys/auth/login', { password: PASSWORD, next: '/book-new.html' });
        assert.strictEqual(loc(ok), '/book-new.html');
        const cookie = { cookie: cookieOf(ok) };
        const form = await get('/book-new.html', cookie);
        assert.strictEqual(form.status, 200);
        const doc = new JSDOM(await form.text()).window.document;
        assert.ok(doc.querySelector('form[action="/_sys/data/books.json"]'));
        assert.ok(doc.body.textContent.includes('Log out'), 'the header shows the logout control');

        const made = await post('/_sys/data/books.json', { title: 'Production Test Book', author_id: '1', category_id: '1', 'data-t-redirect': '/books.html?saved=1' }, cookie);
        assert.ok(made.status >= 300 && made.status < 400, 'status ' + made.status);
        assert.ok(!/error=/.test(loc(made)), loc(made));
        assert.strictEqual(await bookCount(), 1);
    });

    test('the public review form works anonymously; changing a review anonymously is refused', async () => {
        const bookHtml = await (await get('/book.html?id=1')).text();
        const home = new JSDOM(bookHtml).window.document;
        assert.ok(home.body.textContent.includes('Log in'), 'anonymous header shows Log in');
        // Spam protection (#124): the public form carries a signed time stamp (data-t-ts) that must be at least 2 s old
        const ts = h.tsFromHtml(bookHtml);
        assert.ok(ts, 'the public review form has a data-t-ts token');
        assert.ok(home.querySelector('form[action="/_sys/data/reviews.json"] input[name="data-t-hp"]'), 'and a honeypot');
        await h.sleep(h.TS_MIN_WAIT_MS);
        const created = await post('/_sys/data/reviews.json', { book_id: '1', reviewer: 'Anon Reader', rating: '4', comment: 'ok', 'data-t-ts': ts, 'data-t-redirect': '/book.html?id=1&saved=1' });
        assert.ok(created.status >= 300 && created.status < 400, 'status ' + created.status);
        assert.ok(!/error=/.test(loc(created)), loc(created));
        assert.ok((await (await get('/book.html?id=1')).text()).includes('Anon Reader'));

        const put = await post('/_sys/data/reviews.json?id=1&_method=PUT', { comment: 'hijacked', 'data-t-redirect': '/book.html?id=1' });
        assert.strictEqual(put.status, 303);
        assert.match(loc(put), /error=/);
        const del = await post('/_sys/data/reviews.json?id=1&_method=DELETE', { 'data-t-redirect': '/book.html?id=1' });
        assert.match(loc(del), /error=/);
        const text = await (await get('/book.html?id=1')).text();
        assert.ok(!text.includes('hijacked'));
        assert.ok(text.includes('Alice'), 'the seeded review is still there');
    });
});

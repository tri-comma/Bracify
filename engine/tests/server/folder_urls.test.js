// The URL of a folder ("/games/") opens its index.html. Spec: docs/ja/project-structure.md ("フォルダの URL").
import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const auth = require('../../server/auth.cjs');
const { pagePath, isSamePage } = require('../../server/public-path.cjs');
const { LiveReload } = require('../../server/live-reload.cjs');
const { OWNER, withNotifyServer, page, toOf } = require('../helpers/notify.cjs');

const META = '<meta name="bracify-access" content="admin">';
const FORM = (entity, confirm, label = 'お名前') => `<p id="err">{_sys.query.error}</p><form method="POST" action="/_sys/data/${entity}.json" data-t-notify ${confirm ? `data-t-confirm="${confirm}"` : ''} data-t-redirect="/thanks.html">
<label for="f">${label}</label><input id="f" name="name" required maxlength="5"></form>`;
const CONFIRM = (entity) => `<dd id="v">{_sys.form.name}</dd><form method="POST" action="/_sys/data/${entity}.json?_confirm=1"><button>OK</button></form>`;
const FILES = {
    'index.html': page('en', 'ROOT'),
    'games/index.html': page('en', '<h1>GAMES</h1><i>{_sys.query.a}</i>'),
    'games.html': page('en', 'GAMES-HTML'),
    'only.html': page('en', 'ONLY'),
    'empty/a.txt': 'LISTED',
    'odd/index.html/a.txt': 'x',
    'x.html/a.txt': 'x',
    'y.html/index.html': page('en', 'Y'),
    'plain': 'PLAIN-FILE',
    'logo.png': 'PNG',
    'v1.0/index.html': page('en', 'V1'),
    '日本語/index.html': page('ja', FORM('ja', '確認/')),
    '日本語/確認/index.html': page('ja', CONFIRM('ja')),
    'a b/index.html': page('en', 'SPACE'),
    '_parts/index.html': 'PART',
    '.git/index.html': 'GIT',
    '.well-known/index.html': page('en', 'WELL'),
    'secret/index.html': `<html><head>${META}</head><body>SECRET-BODY</body></html>`,
    'item/index.html': page('en', '<link data-t-source="item" href="_sys/data/items.json?id={?id}&amp;_limit=1" data-t-required><b>{item.name}</b>'),
    '_sys/data/items.json': '[{"id":"1","name":"ITEM-ONE"}]',
    'a-first.html': page('en', FORM('cf', null, 'Other')),
    'in/index.html': page('ja', FORM('cf', '/confirm')),
    'confirm/index.html': page('ja', CONFIRM('cf')),
    'bad.html': page('ja', FORM('bad', '/%zz'))
};

// ask: the request target is sent as it is written
const withServer = (opts, fn) => withNotifyServer({ ...opts, files: { ...FILES, ...opts.files } }, (c) => {
    const port = new URL(c.base).port;
    const ask = (p, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
        http.request({ host: '127.0.0.1', port, method, path: p, agent: false, headers }, (res) => {
            const parts = [];
            res.on('data', (d) => parts.push(d));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
        }).on('error', reject).end();
    });
    return fn({ ...c, ask });
});
const enc = encodeURIComponent;
const cookieOf = (r, name) => r.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith(name + '=') && !c.endsWith('=')) || '';
const doc = (r) => new JSDOM(r.body).window.document;

test('pagePath and isSamePage', () => {
    assert.deepStrictEqual(['/', '/a/', '/a', '/a.html'].map(pagePath), ['/index.html', '/a/index.html', '/a', '/a.html']);
    for (const target of ['/a', '/a/', '/a/index.html']) assert.ok(isSamePage(target, '/a/index.html'), target);
    for (const [target, p] of [['/a.html', '/a/'], ['/b/', '/a/'], ['/a/', '/a'], ['/%61/', '/a/']]) assert.ok(!isSamePage(target, p), target);
});

test('live reload: a folder URL waits for saved files, also with a "." in its name', async () => {
    let handler, settled = 0;
    LiveReload.prototype.register.call({ settle: async () => { settled++; }, version: 'v' }, { use: (fn) => { handler = fn; } });
    for (const p of ['/games/', '/v1.0/']) await handler({ method: 'GET', path: p }, {}, () => { });
    assert.strictEqual(settled, 2);
    await handler({ method: 'GET', path: '/logo.png' }, {}, () => { });
    assert.strictEqual(settled, 2);
});

describe('serving', () => {
    test('a folder URL is its index.html', async () => {
        await withServer({}, async ({ ask }) => {
            assert.match((await ask('/')).body, /ROOT/);
            const r = await ask('/games/?a=1');
            assert.deepStrictEqual([r.status, r.body], [200, (await ask('/games/index.html?a=1')).body]);
            assert.match(r.body, /GAMES[^]*<i>1<\/i>/);
            for (const [p, body] of [['/games/', /GAMES/], ['/v1.0/', /V1/], ['/.well-known/', /WELL/], ['/a%20b/', /SPACE/]]) {
                const res = await ask(p);
                assert.strictEqual(res.status, 200, p);
                assert.match(res.body, body, p);
            }
            const posted = await ask('/games/', { method: 'POST' });
            assert.deepStrictEqual([posted.status, posted.body], [200, (await ask('/games/index.html', { method: 'POST' })).body]);
            assert.match((await ask('/item/?id=1')).body, /ITEM-ONE/);
            assert.strictEqual((await ask('/item/?id=9')).status, 404, 'data-t-required');
            assert.strictEqual((await ask('/plain')).body, 'PLAIN-FILE');
            assert.strictEqual((await ask('/bracify.js/')).status, 200);
            assert.strictEqual((await ask('/%zz/')).status, 400);
        });
    });

    test('without the last "/": a redirect that stays on this site', async () => {
        await withServer({}, async ({ ask }) => {
            for (const [p, to] of [
                ['/games', '/games/'], ['/games?a=1&b=/x?y', '/games/?a=1&b=/x?y'], ['//games', '/games/'], ['/\\games', '/games/'], ['/./games', '/games/'],
                ['/games%2F', '/games/'], ['/games%2f?a=1', '/games/?a=1'], [`/${enc('日本語')}`, `/${enc('日本語')}/`], ['/a%20b', '/a%20b/'],
                ['/y.html', '/y.html/'], ['/.well-known', '/.well-known/']
            ]) {
                for (const method of ['GET', 'HEAD']) {
                    const r = await ask(p, { method });
                    assert.deepStrictEqual([r.status, r.headers.location, r.headers['cache-control']], [302, to, 'no-store'], `${method} ${p}`);
                }
            }
            assert.strictEqual((await ask('/games', { method: 'POST' })).status, 404);
        });
    });

    test('404 without a redirect or a list of the files', async () => {
        await withServer({}, async ({ ask, dir }) => {
            const links = [];
            const link = (target, name) => { try { fs.symlinkSync(target, path.join(dir, name), 'junction'); links.push('/' + name, `/${name}/`); } catch (e) { /* no links here */ } };
            const outside = fs.mkdtempSync(dir + '-outside-');
            fs.writeFileSync(path.join(outside, 'index.html'), 'OUTSIDE');
            link(outside, 'l-out');
            link(path.join(dir, '_parts'), 'l-parts');
            link(path.join(dir, '.git'), 'l-git');
            try {
                for (const p of ['/empty/', '/empty', '/odd/', '/odd', '/x.html', '/x.html/', '/only', '/only/', '/nope/', '//evil.example/', '/\\evil', '//evil.example',
                    '/games/..', '/games/../games', '/x/..%2Fgames', '/games/index.html/', '/logo.png/', '/.git', '/.git/', ...links]) {
                    const r = await ask(p);
                    assert.deepStrictEqual([r.status, r.headers.location], [404, undefined], p);
                    assert.doesNotMatch(r.body, /LISTED|a\.txt|OUTSIDE|PART|GIT/, p);
                }
                for (const p of ['/_parts', '/_parts/', '/_sys/', '/%5fparts', '/%5fparts/']) {
                    const [get, head] = [await ask(p), await ask(p, { method: 'HEAD' })];
                    assert.ok([403, 404].includes(get.status), p);
                    assert.deepStrictEqual([get.headers.location, head.status, head.headers.location], [undefined, 404, undefined], p);
                }
                // As for files, the file system decides
                assert.strictEqual((await ask('/Games/')).status, fs.existsSync(path.join(dir, 'Games')) ? 200 : 404);
            } finally { fs.rmSync(outside, { recursive: true, force: true }); }
        });
    });

    test('a protected folder page: the login, with the folder URL as next', async () => {
        for (const files of [{}, { 'login.html': page('en', 'LOGIN') }]) {
            await withServer({ dev: false, adminHash: auth.hashPassword('correct horse battery'), files }, async ({ ask }) => {
                for (const p of ['/secret/', '/secret/index.html']) {
                    const r = await ask(p);
                    assert.doesNotMatch(r.body, /SECRET-BODY/);
                    if (files['login.html']) assert.strictEqual(r.headers.location, `/login.html?next=${enc(p)}`);
                    else assert.ok(r.body.includes(`name="next" value="${p}"`), p);
                }
                const r = await ask('/secret');
                assert.deepStrictEqual([r.status, r.headers.location], [302, '/secret/']);
                assert.doesNotMatch(r.body, /SECRET-BODY/);
            });
        }
    });
});

describe('forms on a folder page', () => {
    // The input page and the confirmation page under each of their URLs
    const JA = `/${enc('日本語')}/`, JA_CONFIRM = JA + enc('確認') + '/';
    const FLOWS = [['cf', ['/in/', '/in/index.html'], '/confirm', ['/confirm/', '/confirm/index.html']],
        ['ja', [JA, JA + 'index.html'], JA_CONFIRM, [JA_CONFIRM, JA_CONFIRM + 'index.html']]];

    test('a refused input is shown again on the same page, in the words of its form', async () => {
        await withServer({}, async ({ ask, post }) => {
            for (const [entity, inputs] of FLOWS) for (const from of inputs) for (const back of inputs) {
                const r = await post(entity, { name: 'TOO-LONG' }, { referer: from });
                const to = new URL(r.headers.get('location'), 'http://x');
                assert.deepStrictEqual([r.status, to.pathname], [303, from]);
                assert.match(to.searchParams.get('error'), /お名前/, 'the form of this page, not the first one');
                const headers = { Cookie: cookieOf(r, 'bracify_flash') };
                // The redirect of a folder does not use the input up
                const moved = await ask(from.replace(/\/(index\.html)?$/, ''), { headers });
                assert.deepStrictEqual([moved.status, moved.headers['set-cookie']], [302, undefined]);
                assert.strictEqual(doc(await ask(back, { headers })).querySelector('#f').getAttribute('value'), 'TOO-LONG', `${from} ${back}`);
                assert.notStrictEqual(doc(await ask(back, { headers })).querySelector('#f').getAttribute('value'), 'TOO-LONG', 'once');
            }
        });
    });

    test('the confirmation page, "back" and the save, with the notification of the right form', async () => {
        await withServer({}, async ({ ask, post, mails, idle }) => {
            for (const [entity, inputs, confirm, confirms] of FLOWS) for (const from of inputs) {
                const kept = await post(entity, { name: 'Hana', 'data-t-confirm': entity === 'cf' ? '/confirm' : '確認/' }, { referer: from });
                assert.deepStrictEqual([kept.status, kept.headers.get('location')], [303, confirm]);
                const headers = { Cookie: cookieOf(kept, '__bracify_confirm') };
                if (entity === 'cf') assert.strictEqual((await ask(confirm, { headers })).headers.location, '/confirm/');
                for (const p of confirms) assert.strictEqual(doc(await ask(p, { headers })).querySelector('#v').textContent, 'Hana', p);
                for (const p of inputs) assert.strictEqual(doc(await ask(p, { headers })).querySelector('#f').getAttribute('value'), 'Hana', p);
                assert.notStrictEqual(doc(await ask('/a-first.html', { headers })).querySelector('#f').getAttribute('value'), 'Hana');
                mails.length = 0;
                const saved = await post(entity, {}, { qs: '?_confirm=1', referer: confirms[0], headers });
                assert.strictEqual(saved.headers.get('location'), '/thanks.html');
                await idle();
                assert.match(mails.find(m => toOf(m) === OWNER).text, /お名前/, from);
            }
        });
    });

    test('an expired input goes back to the input page', async () => {
        await withServer({}, async ({ post }) => {
            for (const [entity, inputs, , confirms] of FLOWS) for (const referer of confirms) {
                const r = await post(entity, {}, { qs: '?_confirm=1', referer });
                assert.strictEqual(new URL(r.headers.get('location'), 'http://x').pathname, inputs[1], referer);
            }
        });
    });

    test('a malformed data-t-confirm does not break the other pages', async () => {
        await withServer({}, async ({ ask, post }) => {
            const kept = await post('bad', { name: 'Hana', 'data-t-confirm': '/%zz' }, { referer: '/bad.html' });
            const headers = { Cookie: cookieOf(kept, '__bracify_confirm') };
            assert.notStrictEqual(headers.Cookie, '');
            for (const p of ['/', '/games/', '/bad.html']) assert.strictEqual((await ask(p, { headers })).status, 200, p);
        });
    });
});

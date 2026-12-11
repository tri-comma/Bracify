import { test, after } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #121 follow-ups from the review: save after logout, the input page of a shared confirmation page,
// the warning for an unknown entity, and the render copies of the pending input.

const require = createRequire(import.meta.url);
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const H = require('../helpers/notify.cjs');
const { withNotifyServer, page } = H;

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const COOKIE = '__bracify_confirm';
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const MSG_JA = '入力内容の有効期限が切れました。もう一度入力してください。';
const MSG_EN = 'Your input has expired. Please fill in the form again.';

const FILES = {
    'f-in.html': page('ja', '<form method="POST" action="/_sys/data/fu.json" data-t-confirm="f-confirm.html" data-t-redirect="/f-done.html"><label for="f-n">名</label><input id="f-n" name="n"></form>'),
    'f-confirm.html': page('ja', '<dd id="v">{_sys.form.n}</dd><form method="POST" action="/_sys/data/fu.json?_confirm=1"><button>OK</button></form>'),
    'f-done.html': page('ja', 'done'),
    // two entities, two languages, one shared confirmation page
    'a-in.html': page('ja', '<form method="POST" action="/_sys/data/ea.json" data-t-confirm="shared.html"><label for="f-n">名</label><input id="f-n" name="n"></form>'),
    'b-in.html': page('en', '<form method="POST" action="/_sys/data/eb.json" data-t-confirm="shared.html"><label for="f-n">Name</label><input id="f-n" name="n"></form>'),
    'shared.html': page('ja', '<form method="POST" action="/_sys/data/ea.json?_confirm=1"><button>OK</button></form><form method="POST" action="/_sys/data/eb.json?_confirm=1"><button>OK</button></form>')
};

const body = (o) => new URLSearchParams(o).toString();
const loc = (r) => r.headers.get('location') || '';
const cookies = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []);
const cookieOf = (r, name) => { const c = cookies(r).find(x => x.startsWith(name + '=')); return c ? c.split(';')[0] : ''; };
const post = (c, entity, fields, { qs = '', referer, cookie = '' } = {}) => c.raw(`${c.base}/_sys/data/${entity}.json${qs}`, {
    method: 'POST', headers: { ...FORM_H, Origin: c.base, ...(referer ? { Referer: c.base + referer } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body(fields)
});

test('#121 follow-up: after a logout nobody can finish an input made by the administrator', async () => {
    await withNotifyServer({ files: FILES, dev: false, adminHash: HASH }, async (c) => {
        const l = await c.raw(`${c.base}/_sys/auth/login`, { method: 'POST', headers: FORM_H, body: body({ password: PASSWORD }) });
        const session = cookieOf(l, 'bracify_session');
        assert.ok(session, 'logged in');
        const input = await post(c, 'fu', { 'data-t-confirm': 'f-confirm.html', 'data-t-redirect': '/f-done.html', n: 'Admin' }, { referer: '/f-in.html', cookie: session });
        assert.strictEqual(loc(input), '/f-confirm.html');
        const pending = cookieOf(input, COOKIE);
        assert.ok(pending);

        // logged out: only the pending cookie is sent
        const out = await post(c, 'fu', {}, { qs: '?_confirm=1', referer: '/f-confirm.html', cookie: pending });
        assert.strictEqual(out.status, 303);
        assert.ok(new URL(loc(out), 'http://x').searchParams.get('error'), 'refused like an anonymous write');
        assert.notStrictEqual(loc(out), '/f-done.html');
        assert.strictEqual((await db.find('fu', {})).length, 0);

        // the entry is not used up: the administrator can still finish it
        const ok = await post(c, 'fu', {}, { qs: '?_confirm=1', referer: '/f-confirm.html', cookie: `${pending}; ${session}` });
        assert.strictEqual(loc(ok), '/f-done.html');
        assert.strictEqual((await db.find('fu', {})).length, 1);
    });
});

test('#121 follow-up: a shared confirmation page sends an expired visitor to the input page of their own entity', async () => {
    await withNotifyServer({ files: FILES }, async (c) => {
        const a = await post(c, 'ea', {}, { qs: '?_confirm=1', referer: '/shared.html' });
        assert.strictEqual(new URL(loc(a), 'http://x').pathname, '/a-in.html');
        assert.strictEqual(new URL(loc(a), 'http://x').searchParams.get('error'), MSG_JA);
        const b = await post(c, 'eb', {}, { qs: '?_confirm=1', referer: '/shared.html' });
        assert.strictEqual(new URL(loc(b), 'http://x').pathname, '/b-in.html');
        assert.strictEqual(new URL(loc(b), 'http://x').searchParams.get('error'), MSG_EN);
    });
});

test('#121 follow-up: data-t-confirm on an entity without a form is ignored with one warning (no values)', async () => {
    await withNotifyServer({ files: FILES }, async (c) => {
        for (const v of ['SECRET-ONE', 'SECRET-TWO']) {
            const r = await post(c, 'ghost', { 'data-t-confirm': 'f-confirm.html', 'data-t-redirect': '/f-done.html', n: v }, { referer: '/f-in.html' });
            assert.ok(r.status === 302 || r.status === 303);
            assert.strictEqual(cookieOf(r, COOKIE), '');
        }
        const warns = c.logs.filter(l => l.includes('[Confirm] ghost: data-t-confirm is ignored (no form of this entity was found)'));
        assert.strictEqual(warns.length, 1);
        assert.ok(!c.logs.some(l => l.includes('SECRET')));
    });
});

test('#121 follow-up: rendering the pending input never changes what is saved', async () => {
    await withNotifyServer({ files: FILES }, async (c) => {
        const input = await post(c, 'fu', { 'data-t-confirm': 'f-confirm.html', 'data-t-redirect': '/f-done.html', n: 'Kept' }, { referer: '/f-in.html' });
        const cookie = cookieOf(input, COOKIE);
        for (const p of ['/f-confirm.html', '/f-in.html', '/f-confirm.html']) await (await c.raw(c.base + p, { headers: { Cookie: cookie } })).text();
        await post(c, 'fu', {}, { qs: '?_confirm=1', referer: '/f-confirm.html', cookie });
        const rows = await db.find('fu', {});
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(rows[0].n, 'Kept');
    });
});

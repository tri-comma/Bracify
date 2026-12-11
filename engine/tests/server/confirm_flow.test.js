import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #121: a confirmation page (input -> confirm -> done) declared with data-t-confirm.
// Spec (the master): docs/ja/data-api.md 「確認画面」 (English: "Confirmation page"), attributes.md (data-t-confirm),
// system-variables.md (_sys.form / _sys.formLabel), notify.md, files.md. Internal design: brief121.md.
// Integration tests against a real in-process EngineServer on a temp project written here (port 0, no network).
//
// Seams assumed (internal design, brief121.md):
//   - EngineServer option `confirmNow` (a function returning ms, like the existing `flashNow`): the clock of the pending store (TTL 30 minutes)
//   - the pending cookie is `__bracify_confirm=<random key>; HttpOnly; SameSite=Lax; Path=/; Max-Age=1800` (+ Secure only over HTTPS)
//   - the input step answers `303 Location: <resolved confirm page>` (no query: the input never reaches the URL)
//   - the save step is `POST /_sys/data/:entity.json?_confirm=1`; its body is ignored entirely
//   - an expired / missing / wrong-entity entry answers 303 to the input page (found through the Referer = the confirm page) with
//     ?error=<confirmExpired>; a JSON client gets 410 with { error }
//   - a refusal of the save step (record cap) goes back to the Referer (the confirm page) with ?error= (the #120 convention)
//   - password values are never stored in the pending entry, so the saved record has no password field
//   - server log lines of this feature are only `[Confirm] <entity>: input kept | saved | expired` and, once per entity per process,
//     `[Confirm] <entity>: data-t-confirm is ignored on forms that send files`
//   - there are no unit tests for the store / formLabel here: they are covered through the flow (module names are not fixed)

const require = createRequire(import.meta.url);
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const H = require('../helpers/notify.cjs');
const { OWNER, withNotifyServer, page, toOf } = H;

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const COOKIE = '__bracify_confirm';
const MIN30 = 30 * 60 * 1000;
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };

const MSG_JA = '入力内容の有効期限が切れました。もう一度入力してください。';
const MSG_EN = 'Your input has expired. Please fill in the form again.';
const CAP_JA = '受付を停止しています。';
const RATE_JA = '送信が多すぎます。しばらくしてから送ってください。';
const RELOAD_JA = 'ページを読み込み直してから送ってください。';
const BIG_JA = '送信内容が大きすぎます。';

// ---------------------------------------------------------------------------------------------
// The project
// ---------------------------------------------------------------------------------------------

const CHOICES_JA = `
<label for="f-kind">種別</label><select id="f-kind" name="kind"><option value="">選択</option><option value="a">資料請求</option><option value="b">見積もり</option></select>
<fieldset><legend>サイズ</legend><label><input type="radio" name="size" value="s"> 小さい</label><label><input type="radio" name="size" value="l"> 大きい</label></fieldset>
<label><input type="checkbox" name="hobby" value="r"> 読書</label><label><input type="checkbox" name="hobby" value="m"> 音楽</label><label><input type="checkbox" name="hobby" value="t"> 旅行</label>
<label><input type="checkbox" name="agree" value="yes"> 規約に同意する</label>`;

const IN_JA = `<p id="err" data-t-if="_sys.query.error">{_sys.query.error}</p>
<form id="in" method="POST" action="/_sys/data/cf.json" data-t-confirm="c-confirm.html" data-t-redirect="/c-done.html">
<label for="f-name">お名前</label><input id="f-name" name="name" required maxlength="20">
<label for="f-msg">内容</label><textarea id="f-msg" name="message" maxlength="200"></textarea>
${CHOICES_JA}
<label for="f-age">年齢</label><input id="f-age" type="number" name="age">
<label for="f-city">市</label><input id="f-city" name="meta.city" maxlength="20">
<label for="f-pw">パスワード</label><input id="f-pw" type="password" name="pw">
<button>確認画面へ</button></form>`;

const row = (id, expr) => `<dd id="${id}">${expr}</dd>`;
const CONFIRM_JA = `<p id="err" data-t-if="_sys.query.error">{_sys.query.error}</p>
<dl>${row('v-name', '{_sys.form.name}')}${row('v-message', '{_sys.form.message}')}${row('v-kind', '{_sys.form.kind}')}${row('l-kind', '{_sys.formLabel.kind}')}
${row('l-size', '{_sys.formLabel.size}')}${row('l-hobby', '{_sys.formLabel.hobby}')}${row('l-agree', '{_sys.formLabel.agree}')}
${row('v-age', '{_sys.form.age}')}${row('l-age', '{_sys.formLabel.age}')}${row('v-city', '{_sys.form.meta.city}')}${row('v-pw', '{_sys.form.pw}')}</dl>
<form id="go" method="POST" action="/_sys/data/cf.json?_confirm=1"><button>送信する</button></form>
<a id="back" href="c-in.html">修正する</a>`;

const IN_EN = `<p id="err" data-t-if="_sys.query.error">{_sys.query.error}</p>
<form id="in" method="POST" action="/_sys/data/ecf.json" data-t-confirm="e-confirm.html" data-t-redirect="/c-done.html">
<label for="f-name">Name</label><input id="f-name" name="name" required maxlength="20">
<label for="f-kind">Kind</label><select id="f-kind" name="kind"><option value="a">Brochure</option><option value="b">Quote</option></select>
<label><input type="checkbox" name="hobby" value="r"> Reading</label><label><input type="checkbox" name="hobby" value="m"> Music</label><label><input type="checkbox" name="hobby" value="t"> Travel</label>
<select id="f-multi" name="multi" multiple><option value="x">Ex</option><option value="y">Why</option></select></form>`;
const CONFIRM_EN = `<p id="err" data-t-if="_sys.query.error">{_sys.query.error}</p>
<dl>${row('l-kind', '{_sys.formLabel.kind}')}${row('l-hobby', '{_sys.formLabel.hobby}')}${row('l-multi', '{_sys.formLabel.multi}')}</dl>
<form id="go" method="POST" action="/_sys/data/ecf.json?_confirm=1"><button>Send</button></form>`;

const PUBLIC_IN = `<form id="in" method="POST" action="/_sys/data/pc.json" data-t-access="public" data-t-notify data-t-confirm="pc-confirm.html" data-t-redirect="/pc-done.html">
<label for="f-name">お名前</label><input id="f-name" name="name" required maxlength="20"></form>`;

const FILES = {
    'c-in.html': page('ja', IN_JA),
    'c-confirm.html': page('ja', CONFIRM_JA),
    'c-done.html': page('ja', 'done'),
    'other.html': page('ja', '<p id="o-name">[{_sys.form.name}]</p><p id="o-kind">[{_sys.formLabel.kind}]</p>'),
    // a second confirm flow (another entity), to replace the first pending input of a browser
    'c-in2.html': page('ja', '<form method="POST" action="/_sys/data/cf2.json" data-t-confirm="c-confirm2.html" data-t-redirect="/c-done.html"><label for="f-t">題</label><input id="f-t" name="title" required></form>'),
    'c-confirm2.html': page('ja', '<dd id="v-title">{_sys.form.title}</dd><dd id="v-name">[{_sys.form.name}]</dd><form method="POST" action="/_sys/data/cf2.json?_confirm=1"><button>OK</button></form>'),
    'e-in.html': page('en-US', IN_EN),
    'e-confirm.html': page('en-US', CONFIRM_EN),
    // the hidden field is not added twice when the form already has one
    'dup.html': page('ja', '<form id="d" method="POST" action="/_sys/data/dup.json" data-t-confirm="c-confirm.html"><input type="hidden" name="data-t-confirm" value="c-confirm.html"><input name="name"></form>'),
    // relative resolution: against the page of the form
    'sub/s-in.html': page('ja', '<form method="POST" action="/_sys/data/sb.json" data-t-confirm="s-confirm.html" data-t-redirect="/c-done.html"><label for="f-n">名</label><input id="f-n" name="n"></form>'),
    'sub/s-confirm.html': page('ja', '<dd id="v-n">{_sys.form.n}</dd><form method="POST" action="/_sys/data/sb.json?_confirm=1"><button>OK</button></form>'),
    // a notify form (one record, one notification)
    'n-in.html': page('ja', '<form method="POST" action="/_sys/data/nf.json" data-t-notify data-t-confirm="n-confirm.html" data-t-redirect="/n-done.html"><label for="f-who">お名前</label><input id="f-who" name="who" required maxlength="20"></form>'),
    'n-confirm.html': page('ja', '<dd id="v-who">{_sys.form.who}</dd><form method="POST" action="/_sys/data/nf.json?_confirm=1"><button>OK</button></form>'),
    'n-done.html': page('ja', 'n-done'),
    // the public form (production, #124)
    'pc-in.html': page('ja', PUBLIC_IN),
    'pc-confirm.html': page('ja', '<dd id="v-name">{_sys.form.name}</dd><form id="go" method="POST" action="/_sys/data/pc.json?_confirm=1"><button>OK</button></form>'),
    // a confirmation form that (wrongly) carries data-t-access: it is still not a form of the entity
    'pc-confirm-acc.html': page('ja', '<form id="go" method="POST" action="/_sys/data/pc.json?_confirm=1" data-t-access="public"><button>OK</button></form>'),
    'pc-done.html': page('ja', 'pc-done'),
    // a big textarea without maxlength (the 64 KB cap of one pending entry)
    'b-in.html': page('ja', '<form method="POST" action="/_sys/data/bg.json" data-t-confirm="b-confirm.html" data-t-redirect="/c-done.html"><label for="f-b">本文</label><textarea id="f-b" name="body"></textarea></form>'),
    'b-confirm.html': page('ja', '<form method="POST" action="/_sys/data/bg.json?_confirm=1"><button>OK</button></form>'),
    // multipart and PUT forms: data-t-confirm is ignored
    'm-in.html': page('ja', '<form method="POST" enctype="multipart/form-data" action="/_sys/data/mf.json" data-t-confirm="m-confirm.html" data-t-redirect="/c-done.html"><input name="name"><input type="file" name="doc"></form>'),
    'm-confirm.html': page('ja', '<p>m</p>'),
    'p-in.html': page('ja', '<form method="POST" action="/_sys/data/pf.json?_method=PUT" data-t-confirm="p-confirm.html" data-t-redirect="/c-done.html"><input type="hidden" name="id"><label for="f-v">値</label><input id="f-v" name="v"></form>'),
    'p-confirm.html': page('ja', '<p>p</p>'),
    // the confirmation form must not join the schema / the checkbox rule
    'x-in.html': page('ja', '<form method="POST" action="/_sys/data/sx.json" data-t-confirm="x-confirm.html"><label for="f-a">甲</label><input id="f-a" name="a"></form>'),
    'x-confirm.html': page('ja', '<form id="cf" method="POST" action="/_sys/data/sx.json?_confirm=1"><input name="stray" required><input type="checkbox" name="strayflag"></form>')
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const NAME = '山田<b>"&\'太郎';
const OK = {
    'data-t-confirm': 'c-confirm.html', 'data-t-redirect': '/c-done.html', name: NAME, message: 'line1\nline2', kind: 'b', size: 'l',
    hobby: ['r', 't'], agree: 'yes', age: '30', 'meta.city': '東京', pw: 'PW-SECRET-1'
};

const body = (fields) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) p.append(k, x);
    return p.toString();
};
const loc = (r) => r.headers.get('location') || '';
const urlOf = (r) => new URL(loc(r), 'http://x');
const setCookies = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []);
const confirmCookie = (r) => setCookies(r).find(c => c.startsWith(COOKIE + '=')) || null;
const keyOf = (r) => { const c = confirmCookie(r); return c ? c.split(';')[0].slice(COOKIE.length + 1) : null; };
const dom = (html) => new JSDOM(html).window.document;
const text = (doc, sel) => { const el = doc.querySelector(sel); assert.ok(el, `no element ${sel}`); return el.textContent.replace(/\s+/g, ' ').trim(); };
const cookieHeader = (key) => (key ? { Cookie: `${COOKIE}=${key}` } : {});

// c: the withNotifyServer context. All sends are like a browser's: urlencoded, same-origin Origin, the Referer of the page.
const send = (c, entity, fields, { qs = '', referer, key, headers = {} } = {}) => c.raw(`${c.base}/_sys/data/${entity}.json${qs}`, {
    method: 'POST',
    headers: { ...FORM_H, Origin: c.base, ...(referer ? { Referer: c.base + referer } : {}), ...cookieHeader(key), ...headers },
    body: body(fields)
});
const save = (c, entity, { referer = '/c-confirm.html', key, fields = {}, headers = {} } = {}) => send(c, entity, fields, { qs: '?_confirm=1', referer, key, headers });
const view = async (c, p, key, headers = {}) => {
    const res = await c.raw(c.base + p, { headers: { ...cookieHeader(key), ...headers } });
    assert.strictEqual(res.status, 200, `GET ${p}`);
    const html = await res.text();
    return { res, html, doc: dom(html) };
};
// The input step, expected to succeed: returns { res, key }
const input = async (c, fields = OK, { referer = '/c-in.html', entity = 'cf', key, to = '/c-confirm.html', headers = {} } = {}) => {
    const res = await send(c, entity, fields, { referer, key, headers });
    assert.strictEqual(res.status, 303, `input step: ${res.status} ${loc(res)}`);
    assert.strictEqual(loc(res), to);
    const k = keyOf(res);
    assert.ok(k, 'the pending cookie is set');
    return { res, key: k };
};
const count = async (entity) => (await db.find(entity, {})).length;
const errOf = (r) => urlOf(r).searchParams.get('error');

// opts as withNotifyServer; adds the injected clock: ctx.clock.t
async function withConfirm(opts, fn) {
    const clock = { t: Date.now() };
    await withNotifyServer({ ...opts, serverOptions: { confirmNow: () => clock.t, ...(opts.serverOptions || {}) } }, (c) => fn({ ...c, clock }));
}
const withFiles = (o = {}) => ({ files: FILES, ...o });

// ---------------------------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------------------------

test('#121 happy path: input -> confirm page (escaped, reload works) -> save the stored values -> data-t-redirect', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        const first = await send(c, 'cf', OK, { referer: '/c-in.html' });
        let key;

        await t.test('the input step: 303 to the confirm page with no query, nothing saved, an HttpOnly Lax cookie', () => {
            assert.strictEqual(first.status, 303);
            assert.strictEqual(loc(first), '/c-confirm.html', 'the input never reaches the URL');
            key = keyOf(first);
            assert.ok(key && key.length >= 16, 'a random key');
            const attrs = confirmCookie(first).split(';').slice(1).map(s => s.trim().toLowerCase());
            assert.ok(attrs.includes('httponly'), attrs.join(';'));
            assert.ok(attrs.includes('samesite=lax'), attrs.join(';'));
            assert.ok(attrs.includes('path=/'), attrs.join(';'));
            assert.ok(attrs.includes('max-age=1800'), attrs.join(';'));
            assert.ok(!attrs.includes('secure'), 'Secure only over HTTPS');
            assert.ok(!decodeURIComponent(loc(first)).includes('山田'), 'no value in the URL');
        });

        await t.test('nothing is saved at the input step', async () => {
            assert.strictEqual(await count('cf'), 0);
        });

        await t.test('the confirm page shows the values (escaped), reload works', async () => {
            for (let i = 0; i < 2; i++) {
                const { doc, html } = await view(c, '/c-confirm.html', key);
                assert.strictEqual(text(doc, '#v-name'), NAME.replace(/\s+/g, ' '));
                assert.strictEqual(doc.querySelectorAll('#v-name b').length, 0, 'escaped, not parsed as HTML');
                assert.strictEqual(doc.querySelector('#v-message').textContent.replace(/\r/g, ''), 'line1\nline2');
                assert.strictEqual(text(doc, '#v-kind'), 'b');
                assert.strictEqual(text(doc, '#v-age'), '30');
                assert.strictEqual(text(doc, '#v-city'), '東京', 'nested names');
                assert.strictEqual(text(doc, '#v-pw'), '', 'a password is never kept');
                assert.ok(!html.includes('PW-SECRET-1'));
            }
        });

        await t.test('the save step stores the pending values, not the body of the confirm form', async () => {
            const r = await save(c, 'cf', { key, fields: { name: 'HACKED', kind: 'a', extra: '1', 'data-t-redirect': '/evil.html', 'data-t-confirm': 'zzz' } });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(loc(r), '/c-done.html');
            const rows = await db.find('cf', {});
            assert.strictEqual(rows.length, 1);
            const rec = rows[0];
            assert.strictEqual(rec.name, NAME);
            assert.strictEqual(rec.kind, 'b');
            assert.strictEqual(rec.size, 'l');
            assert.deepStrictEqual(rec.hobby, ['r', 't']);
            assert.strictEqual(rec.agree, true);
            assert.strictEqual(rec.age, 30, 'the value is converted like any other save');
            assert.ok(rec.meta && rec.meta.city === '東京');
            assert.ok(!('extra' in rec), 'nothing from the confirm body');
            assert.ok(!('data-t-confirm' in rec) && !('data-t-redirect' in rec), 'reserved fields are never stored');
            assert.ok(!JSON.stringify(rec).includes('PW-SECRET-1'), 'the password was never kept');
            assert.ok(!('pw' in rec));
        });
    });
});

test('#121 the save step ignores a urlencoded, multipart and JSON body alike', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        const kinds = {
            urlencoded: (key) => c.raw(`${c.base}/_sys/data/cf.json?_confirm=1`, { method: 'POST', headers: { ...FORM_H, Origin: c.base, Referer: c.base + '/c-confirm.html', ...cookieHeader(key) }, body: 'name=URL-HACK&zzz=1' }),
            multipart: (key) => { const fd = new FormData(); fd.append('name', 'MP-HACK'); fd.append('zzz', '1'); return c.raw(`${c.base}/_sys/data/cf.json?_confirm=1`, { method: 'POST', headers: { Origin: c.base, Referer: c.base + '/c-confirm.html', ...cookieHeader(key) }, body: fd }); },
            json: (key) => c.raw(`${c.base}/_sys/data/cf.json?_confirm=1`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base, Referer: c.base + '/c-confirm.html', ...cookieHeader(key) }, body: JSON.stringify({ name: 'JSON-HACK', zzz: 1 }) })
        };
        for (const [label, fn] of Object.entries(kinds)) {
            await t.test(label, async () => {
                const before = await count('cf');
                const { key } = await input(c);
                const r = await fn(key);
                assert.ok(r.status < 400, `${label}: ${r.status}`);
                const rows = await db.find('cf', {});
                assert.strictEqual(rows.length, before + 1);
                const rec = rows.find(x => x.name === NAME && !rows.slice(0, before).includes(x));
                assert.ok(rec, 'the pending name was saved');
                assert.ok(!rows.some(x => 'zzz' in x || /HACK/.test(String(x.name))), 'the body is ignored');
            });
        }
    });
});

test('#121 the confirm page is resolved against the page of the form; a foreign one falls back to the input page', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        await t.test('a relative data-t-confirm in a subfolder', async () => {
            const { key } = await input(c, { 'data-t-confirm': 's-confirm.html', n: 'sub-value' }, { entity: 'sb', referer: '/sub/s-in.html', to: '/sub/s-confirm.html' });
            const { doc } = await view(c, '/sub/s-confirm.html', key);
            assert.strictEqual(text(doc, '#v-n'), 'sub-value');
        });
        for (const evil of ['https://evil.example/x.html', '//evil.example/x.html', 'javascript:alert(1)']) {
            await t.test(`a foreign target (${evil}) goes back to the input page`, async () => {
                const r = await send(c, 'cf', { ...OK, 'data-t-confirm': evil }, { referer: '/c-in.html' });
                assert.strictEqual(r.status, 303);
                assert.ok(urlOf(r).pathname === '/c-in.html' && !/evil/.test(loc(r)), loc(r));
            });
        }
    });
});

// ---------------------------------------------------------------------------------------------
// SSR of the hidden field
// ---------------------------------------------------------------------------------------------

test('#121 the form gets a hidden data-t-confirm field (once)', async () => {
    await withConfirm(withFiles(), async (c) => {
        const { doc } = await view(c, '/c-in.html');
        const hidden = doc.querySelectorAll('form#in input[name="data-t-confirm"]');
        assert.strictEqual(hidden.length, 1);
        assert.strictEqual(hidden[0].value, 'c-confirm.html');
        const dup = (await view(c, '/dup.html')).doc;
        assert.strictEqual(dup.querySelectorAll('form#d input[name="data-t-confirm"]').length, 1, 'not added twice');
    });
});

// ---------------------------------------------------------------------------------------------
// Edit ("修正する")
// ---------------------------------------------------------------------------------------------

test('#121 edit: the input page is prefilled (not password), editing and resending renews the confirm page', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c);

        await t.test('GET the input page: text, textarea, select, radio, checkbox group, single checkbox, number, nested', async () => {
            const { doc, html, res } = await view(c, '/c-in.html', key);
            assert.strictEqual(doc.querySelector('#f-name').value, NAME);
            assert.strictEqual(doc.querySelector('#f-msg').value.replace(/\r/g, ''), 'line1\nline2');
            assert.strictEqual(doc.querySelector('#f-kind').value, 'b');
            assert.strictEqual(doc.querySelector('input[name=size]:checked').value, 'l');
            assert.deepStrictEqual(Array.from(doc.querySelectorAll('input[name=hobby]:checked')).map(e => e.value), ['r', 't']);
            assert.ok(doc.querySelector('input[name=agree]').checked);
            assert.strictEqual(doc.querySelector('#f-age').value, '30');
            assert.strictEqual(doc.querySelector('#f-city').value, '東京');
            assert.strictEqual(doc.querySelector('#f-pw').value, '', 'a password is never filled');
            assert.ok(!html.includes('PW-SECRET-1'), 'not in the page, not in its state');
            assert.match(res.headers.get('cache-control') || '', /no-store/);
        });

        await t.test('without the cookie the input page is empty', async () => {
            const { doc, html } = await view(c, '/c-in.html');
            assert.strictEqual(doc.querySelector('#f-name').value, '');
            assert.ok(!html.includes('山田'));
        });

        await t.test('resending replaces the pending input; the old key stops working (one entry per browser)', async () => {
            const second = await input(c, { ...OK, name: 'Second', kind: 'a', hobby: ['m'] }, { key });
            assert.notStrictEqual(second.key, key);
            const { doc } = await view(c, '/c-confirm.html', second.key);
            assert.strictEqual(text(doc, '#v-name'), 'Second');
            assert.strictEqual(text(doc, '#l-kind'), '資料請求');
            assert.strictEqual(text(doc, '#l-hobby'), '音楽');
            const old = (await view(c, '/c-confirm.html', key)).doc;
            assert.strictEqual(text(old, '#v-name'), '', 'the first entry is gone');
        });

        await t.test('another confirm flow replaces the pending input of the browser', async () => {
            const a = await input(c, { ...OK, name: 'Alpha' });
            const b = await input(c, { 'data-t-confirm': 'c-confirm2.html', title: 'T2' }, { entity: 'cf2', referer: '/c-in2.html', to: '/c-confirm2.html', key: a.key });
            assert.strictEqual(text((await view(c, '/c-confirm.html', a.key)).doc, '#v-name'), '');
            assert.strictEqual(text((await view(c, '/c-confirm2.html', b.key)).doc, '#v-title'), 'T2');
        });
    });
});

test('#121 an entry that does not belong to a page is never shown there; _sys.form is empty elsewhere', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c);
        await t.test('another page', async () => {
            const { doc, html } = await view(c, '/other.html', key);
            assert.strictEqual(text(doc, '#o-name'), '[]');
            assert.strictEqual(text(doc, '#o-kind'), '[]');
            assert.ok(!html.includes('山田') && !html.includes('見積もり'), 'the values are not even in the state script');
        });
        await t.test('another flow\'s confirm page', async () => {
            const { doc } = await view(c, '/c-confirm2.html', key);
            assert.strictEqual(text(doc, '#v-name'), '[]');
            assert.strictEqual(text(doc, '#v-title'), '');
        });
        await t.test('the confirm page opened without an entry or with a made-up key', async () => {
            assert.strictEqual(text((await view(c, '/c-confirm.html')).doc, '#v-name'), '');
            assert.strictEqual(text((await view(c, '/c-confirm.html', 'not-a-real-key')).doc, '#v-name'), '');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// formLabel
// ---------------------------------------------------------------------------------------------

test('#121 formLabel: select, radio, checkbox group (ja 、), single checkbox, plain fields', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        await t.test('every choice shows its label text', async () => {
            const { key } = await input(c);
            const { doc } = await view(c, '/c-confirm.html', key);
            assert.strictEqual(text(doc, '#v-kind'), 'b', '_sys.form keeps the value');
            assert.strictEqual(text(doc, '#l-kind'), '見積もり');
            assert.strictEqual(text(doc, '#l-size'), '大きい');
            assert.strictEqual(text(doc, '#l-hobby'), '読書、旅行');
            assert.strictEqual(text(doc, '#l-agree'), '規約に同意する');
            assert.strictEqual(text(doc, '#l-age'), '30', 'a number is a plain string');
        });
        await t.test('one choice of a group, an unchecked single checkbox, no radio chosen', async () => {
            const { key } = await input(c, { ...OK, hobby: ['m'], agree: [], size: [] });
            const { doc } = await view(c, '/c-confirm.html', key);
            assert.strictEqual(text(doc, '#l-hobby'), '音楽');
            assert.strictEqual(text(doc, '#l-agree'), '');
            assert.strictEqual(text(doc, '#l-size'), '');
        });
    });
});

test('#121 formLabel (en): the groups are joined with ", "', async () => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c, { 'data-t-confirm': 'e-confirm.html', name: 'N', kind: 'b', hobby: ['r', 'm', 't'], multi: ['x', 'y'] }, { entity: 'ecf', referer: '/e-in.html', to: '/e-confirm.html' });
        const { doc } = await view(c, '/e-confirm.html', key);
        assert.strictEqual(text(doc, '#l-kind'), 'Quote');
        assert.strictEqual(text(doc, '#l-hobby'), 'Reading, Music, Travel');
        assert.strictEqual(text(doc, '#l-multi'), 'Ex, Why');
    });
});

// ---------------------------------------------------------------------------------------------
// Errors at the input step
// ---------------------------------------------------------------------------------------------

test('#121 errors at input: the #120 flow is unchanged and nothing is kept as pending', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        await t.test('a refused input goes back to the form with ?error=, a flash cookie and no pending cookie', async () => {
            const r = await send(c, 'cf', { ...OK, name: '', pw: 'PW-SECRET-2' }, { referer: '/c-in.html' });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(urlOf(r).pathname, '/c-in.html');
            assert.ok(errOf(r));
            assert.strictEqual(confirmCookie(r), null, 'no pending entry');
            assert.ok(setCookies(r).some(x => x.startsWith('bracify_flash=')), 'the #120 flash');
            assert.strictEqual(await count('cf'), 0);
        });
        await t.test('a save step cannot use anything from a refused input', async () => {
            const r = await save(c, 'cf');
            assert.strictEqual(r.status, 303);
            assert.strictEqual(urlOf(r).pathname, '/c-in.html');
            assert.strictEqual(errOf(r), MSG_JA);
            assert.strictEqual(await count('cf'), 0);
        });
        await t.test('a refusal flash wins over the confirm prefill of the same browser', async () => {
            const { key } = await input(c);
            const bad = await send(c, 'cf', { ...OK, name: 'BAD-' + 'x'.repeat(30) }, { referer: '/c-in.html', key });
            assert.strictEqual(urlOf(bad).pathname, '/c-in.html');
            const flash = setCookies(bad).find(x => x.startsWith('bracify_flash=')).split(';')[0];
            const res = await c.raw(c.base + '/c-in.html' + urlOf(bad).search, { headers: { Cookie: `${flash}; ${COOKIE}=${key}` } });
            const doc = dom(await res.text());
            assert.ok(doc.querySelector('#f-name').value.startsWith('BAD-'), 'the refused input, not the pending one');
        });
    });
});

test('#121 an input over the 64 KB cap is refused with the "too large" message and keeps nothing', async () => {
    await withConfirm(withFiles(), async (c) => {
        const r = await send(c, 'bg', { 'data-t-confirm': 'b-confirm.html', 'data-t-redirect': '/c-done.html', body: 'a'.repeat(70 * 1024) }, { referer: '/b-in.html' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(confirmCookie(r), null);
        assert.strictEqual(errOf(r), BIG_JA);
        assert.strictEqual(await count('bg'), 0);
    });
});

// ---------------------------------------------------------------------------------------------
// Double save
// ---------------------------------------------------------------------------------------------

test('#121 double save: sequential and concurrent sends give exactly one record and one notification', async (t) => {
    await t.test('sequential: the second goes to the done page, nothing more is saved or notified', async () => {
        await withConfirm(withFiles(), async (c) => {
            const { key } = await input(c, { 'data-t-confirm': 'n-confirm.html', 'data-t-redirect': '/n-done.html', who: 'Hanako' }, { entity: 'nf', referer: '/n-in.html', to: '/n-confirm.html' });
            const a = await save(c, 'nf', { key, referer: '/n-confirm.html' });
            const b = await save(c, 'nf', { key, referer: '/n-confirm.html' });
            assert.strictEqual(loc(a), '/n-done.html');
            assert.strictEqual(b.status, 303);
            assert.strictEqual(loc(b), '/n-done.html', 'the second goes to data-t-redirect');
            await c.idle();
            const rows = await db.find('nf', {});
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(rows[0].who, 'Hanako');
            assert.strictEqual(typeof rows[0].received_at, 'string', 'received_at is set at save time');
            assert.strictEqual(c.mails.filter(m => toOf(m) === OWNER).length, 1);
        });
    });
    await t.test('concurrent: still one record and one notification', async () => {
        await withConfirm(withFiles(), async (c) => {
            const { key } = await input(c, { 'data-t-confirm': 'n-confirm.html', 'data-t-redirect': '/n-done.html', who: 'Hanako' }, { entity: 'nf', referer: '/n-in.html', to: '/n-confirm.html' });
            const rs = await Promise.all([1, 2, 3, 4, 5].map(() => save(c, 'nf', { key, referer: '/n-confirm.html' })));
            for (const r of rs) { assert.strictEqual(r.status, 303); assert.strictEqual(loc(r), '/n-done.html'); }
            await c.idle();
            assert.strictEqual(await count('nf'), 1);
            assert.strictEqual(c.mails.filter(m => toOf(m) === OWNER).length, 1);
        });
    });
    await t.test('the notification is sent at the save, not at the input', async () => {
        await withConfirm(withFiles(), async (c) => {
            const { key } = await input(c, { 'data-t-confirm': 'n-confirm.html', 'data-t-redirect': '/n-done.html', who: 'Hanako' }, { entity: 'nf', referer: '/n-in.html', to: '/n-confirm.html' });
            await c.idle();
            assert.strictEqual(c.mails.length, 0);
            assert.strictEqual(await count('nf'), 0);
            await save(c, 'nf', { key, referer: '/n-confirm.html' });
            await c.idle();
            assert.strictEqual(c.mails.filter(m => toOf(m) === OWNER).length, 1);
        });
    });
});

test('#121 after the save the entry is done: the confirm page is empty and the input page is no longer prefilled', async () => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c);
        await save(c, 'cf', { key });
        assert.strictEqual(text((await view(c, '/c-confirm.html', key)).doc, '#v-name'), '');
        assert.strictEqual((await view(c, '/c-in.html', key)).doc.querySelector('#f-name').value, '');
    });
});

// ---------------------------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------------------------

test('#121 expiry: after 30 minutes, with no cookie, or for another entity: back to the input page with the message, nothing saved', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        await t.test('29 minutes later the save still works', async () => {
            const { key } = await input(c);
            c.clock.t += MIN30 - 60000;
            const r = await save(c, 'cf', { key });
            assert.strictEqual(loc(r), '/c-done.html');
            assert.strictEqual(await count('cf'), 1);
        });

        await t.test('30 minutes and more: the input page with the ja message; the confirm page is empty; nothing saved', async () => {
            const before = await count('cf');
            const { key } = await input(c);
            c.clock.t += MIN30 + 1000;
            assert.strictEqual(text((await view(c, '/c-confirm.html', key)).doc, '#v-name'), '');
            const r = await save(c, 'cf', { key });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(urlOf(r).pathname, '/c-in.html', loc(r));
            assert.strictEqual(errOf(r), MSG_JA);
            assert.strictEqual(await count('cf'), before);
        });

        await t.test('no cookie', async () => {
            const r = await save(c, 'cf');
            assert.strictEqual(urlOf(r).pathname, '/c-in.html');
            assert.strictEqual(errOf(r), MSG_JA);
        });

        await t.test('the message reaches the page as {_sys.query.error}', async () => {
            const r = await save(c, 'cf');
            const { doc } = await view(c, loc(r));
            assert.strictEqual(text(doc, '#err'), MSG_JA);
        });

        await t.test('an entry of another entity is not used', async () => {
            const before = await count('cf');
            const { key } = await input(c);
            const r = await save(c, 'cf2', { key });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(urlOf(r).pathname, '/c-in.html');
            assert.strictEqual(errOf(r), MSG_JA);
            assert.strictEqual(await count('cf2'), 0);
            assert.strictEqual(await count('cf'), before);
        });

        await t.test('a made-up key', async () => {
            const r = await save(c, 'cf', { key: 'made-up-key-0123456789' });
            assert.strictEqual(errOf(r), MSG_JA);
        });

        await t.test('a JSON client gets 410 with the message, never a redirect', async () => {
            const r = await c.raw(`${c.base}/_sys/data/cf.json?_confirm=1`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base, Referer: c.base + '/c-confirm.html' }, body: '{}' });
            assert.strictEqual(r.status, 410);
            assert.strictEqual((await r.json()).error, MSG_JA);
        });
    });
});

test('#121 expiry (en): the English page gets the English message and its own input page', async () => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c, { 'data-t-confirm': 'e-confirm.html', name: 'N', kind: 'a' }, { entity: 'ecf', referer: '/e-in.html', to: '/e-confirm.html' });
        c.clock.t += MIN30 + 1000;
        const r = await save(c, 'ecf', { key, referer: '/e-confirm.html' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(urlOf(r).pathname, '/e-in.html');
        assert.strictEqual(errOf(r), MSG_EN);
        assert.strictEqual(await count('ecf'), 0);
    });
});

// ---------------------------------------------------------------------------------------------
// The confirm form itself
// ---------------------------------------------------------------------------------------------

test('#121 the confirmation form is not a write form: not in the schema, no checkbox-false rule, no #124 fields', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        await t.test('the schema scan of a project leaves it out', () => {
            const sx = scanner.scan(c.dir).find(s => s.entity === 'sx');
            assert.ok(sx, 'the entity of the input form is found');
            const dump = JSON.stringify(sx);
            assert.ok(!dump.includes('stray'), 'no field of the confirmation form: ' + dump);
            assert.ok(dump.includes('"a"') || dump.includes(':"a"') || /\ba\b/.test(dump), 'the input form is there');
            const html = fs.readFileSync(path.join(c.dir, 'x-confirm.html'), 'utf8');
            const forms = scanner.scanWriteForms(html, null, null, null, { page: '/x-confirm.html' });
            assert.strictEqual(forms.filter(f => f.entity === 'sx').length, 0, 'scanWriteForms skips it');
        });

        await t.test('a send of the input form without the fields of the confirmation form is valid', async () => {
            const { key } = await input(c, { 'data-t-confirm': 'x-confirm.html', a: 'v' }, { entity: 'sx', referer: '/x-in.html', to: '/x-confirm.html' });
            const r = await save(c, 'sx', { key, referer: '/x-confirm.html' });
            assert.strictEqual(r.status, 303);
            const rows = await db.find('sx', {});
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(rows[0].a, 'v');
            assert.ok(!('stray' in rows[0]) && !('strayflag' in rows[0]));
        });

        await t.test('an unchecked checkbox of the input form is still stored as false (the fieldless confirm form does not count)', async () => {
            const { key } = await input(c, { ...OK, agree: [], hobby: [] });
            await save(c, 'cf', { key });
            const rec = (await db.find('cf', {}))[0];
            assert.strictEqual(rec.agree, false);
            assert.ok(!('hobby' in rec), 'a group nobody chose is not stored');
        });

        await t.test('no #124 token or honeypot in the confirm page, also when its form carries data-t-access', async () => {
            for (const p of ['/pc-confirm.html', '/pc-confirm-acc.html']) {
                const html = (await view(c, p)).html;
                assert.ok(!html.includes('data-t-ts') && !html.includes('data-t-hp'), `${p} must not carry protection fields`);
            }
            const input_ = (await view(c, '/pc-in.html')).doc;
            assert.strictEqual(input_.querySelectorAll('input[name="data-t-ts"]').length, 1, 'the input form of a public entity still gets one');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Edge cases: multipart and PUT
// ---------------------------------------------------------------------------------------------

test('#121 multipart forms ignore data-t-confirm (saved directly, one warning per entity, no values in it)', async () => {
    await withConfirm(withFiles(), async (c) => {
        const mp = (name) => { const fd = new FormData(); fd.append('data-t-confirm', 'm-confirm.html'); fd.append('data-t-redirect', '/c-done.html'); fd.append('name', name); return c.raw(`${c.base}/_sys/data/mf.json`, { method: 'POST', headers: { Origin: c.base, Referer: c.base + '/m-in.html' }, body: fd }); };
        const r1 = await mp('MP-LOG-1');
        const r2 = await mp('MP-LOG-2');
        for (const r of [r1, r2]) {
            assert.ok([302, 303].includes(r.status), `saved directly: ${r.status}`); // the plain save path answers 302
            assert.strictEqual(loc(r), '/c-done.html', 'saved as usual');
            assert.strictEqual(confirmCookie(r), null);
        }
        const rows = await db.find('mf', {});
        assert.strictEqual(rows.length, 2);
        assert.ok(rows.every(x => !('data-t-confirm' in x)));
        const warns = c.logs.filter(l => l.includes('[Confirm] mf: data-t-confirm is ignored on forms that send files'));
        assert.strictEqual(warns.length, 1, 'once per entity per process');
        assert.ok(!c.logs.some(l => l.includes('MP-LOG')));
    });
});

test('#121 an update form (PUT) ignores data-t-confirm', async () => {
    await withConfirm(withFiles(), async (c) => {
        await c.sendJson('pf', { id: 'p1', v: 'old' });
        const r = await send(c, 'pf', { 'data-t-confirm': 'p-confirm.html', 'data-t-redirect': '/c-done.html', id: 'p1', v: 'new' }, { qs: '?_method=PUT&id=p1', referer: '/p-in.html' });
        assert.ok([302, 303].includes(r.status), `saved directly: ${r.status}`); // the plain save path answers 302
        assert.strictEqual(loc(r), '/c-done.html');
        assert.strictEqual(confirmCookie(r), null);
        const rows = await db.find('pf', { id: 'p1' });
        assert.strictEqual(rows[0].v, 'new');
        assert.ok(!('data-t-confirm' in rows[0]));
    });
});

// ---------------------------------------------------------------------------------------------
// Production (#106) and spam protection (#124)
// ---------------------------------------------------------------------------------------------

test('#121 production: an anonymous visitor goes through a public form; nothing is created without an entry; a non-public entity refuses at input', async (t) => {
    await withConfirm(withFiles({ dev: false, adminHash: HASH }), async (c) => {
        await t.test('public form: input (with the token) -> confirm -> save, no token on the save step', async () => {
            const token = await c.token('/pc-in.html');
            const { key } = await input(c, { 'data-t-confirm': 'pc-confirm.html', 'data-t-redirect': '/pc-done.html', 'data-t-ts': token, name: 'Anon' }, { entity: 'pc', referer: '/pc-in.html', to: '/pc-confirm.html' });
            assert.strictEqual(await count('pc'), 0, 'not saved yet');
            assert.strictEqual(text((await view(c, '/pc-confirm.html', key)).doc, '#v-name'), 'Anon');
            const r = await save(c, 'pc', { key, referer: '/pc-confirm.html' });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(loc(r), '/pc-done.html');
            assert.strictEqual(await count('pc'), 1);
            await c.idle();
            assert.strictEqual(c.mails.filter(m => toOf(m) === OWNER).length, 1);
        });

        await t.test('an anonymous save without an entry creates nothing (form and JSON)', async () => {
            const r = await save(c, 'pc', { referer: '/pc-confirm.html', fields: { name: 'Sneaky' } });
            assert.ok(r.status === 303 || r.status >= 400, String(r.status));
            assert.strictEqual(confirmCookie(r), null);
            const j = await c.raw(`${c.base}/_sys/data/pc.json?_confirm=1`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base }, body: JSON.stringify({ name: 'Sneaky' }) });
            assert.ok(j.status >= 400, String(j.status));
            assert.strictEqual(await count('pc'), 1, 'still only the first record');
        });

        await t.test('a non-public entity is refused at the input step: no cookie, nothing to save afterwards', async () => {
            const r = await send(c, 'cf', OK, { referer: '/c-in.html' });
            assert.notStrictEqual(loc(r), '/c-confirm.html');
            assert.strictEqual(confirmCookie(r), null);
            const s = await save(c, 'cf');
            assert.ok(s.status === 303 || s.status >= 400);
            assert.strictEqual(await count('cf'), 0);
        });
    });
});

test('#121 #124: honeypot and token failures refuse at the input step', async (t) => {
    await withConfirm(withFiles(), async (c) => {
        const token = await c.token('/pc-in.html');
        const f = { 'data-t-confirm': 'pc-confirm.html', 'data-t-redirect': '/pc-done.html', name: 'Bot' };

        await t.test('no token: the reload message, no cookie', async () => {
            const r = await send(c, 'pc', f, { referer: '/pc-in.html' });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(errOf(r), RELOAD_JA);
            assert.strictEqual(confirmCookie(r), null);
        });

        await t.test('a forged token', async () => {
            const r = await send(c, 'pc', { ...f, 'data-t-ts': 'v1.1.forged' }, { referer: '/pc-in.html' });
            assert.strictEqual(errOf(r), RELOAD_JA);
            assert.strictEqual(confirmCookie(r), null);
        });

        await t.test('a filled honeypot: nothing is ever saved, not even through a cookie it may have got', async () => {
            const r = await send(c, 'pc', { ...f, 'data-t-ts': token, 'data-t-hp': 'http://spam.example' }, { referer: '/pc-in.html' });
            assert.ok(r.status >= 300 && r.status < 400, String(r.status));
            const s = await save(c, 'pc', { key: keyOf(r), referer: '/pc-confirm.html' });
            assert.ok(s.status === 303 || s.status >= 400);
            assert.strictEqual(await count('pc'), 0);
            await c.idle();
            assert.strictEqual(c.mails.length, 0);
        });

        await t.test('a good token works', async () => {
            await input(c, { ...f, 'data-t-ts': token, name: 'Human' }, { entity: 'pc', referer: '/pc-in.html', to: '/pc-confirm.html' });
        });
    });
});

test('#121 #124: the send is counted once (at the input step), not again at the save', async () => {
    await withConfirm(withFiles({ settings: { publicPerMinute: 2, publicPerDay: 1000 } }), async (c) => {
        const token = await c.token('/pc-in.html');
        const flow = async (name) => {
            const { key } = await input(c, { 'data-t-confirm': 'pc-confirm.html', 'data-t-redirect': '/pc-done.html', 'data-t-ts': token, name }, { entity: 'pc', referer: '/pc-in.html', to: '/pc-confirm.html' });
            const r = await save(c, 'pc', { key, referer: '/pc-confirm.html' });
            assert.strictEqual(loc(r), '/pc-done.html', name);
        };
        await flow('one');
        await flow('two');
        assert.strictEqual(await count('pc'), 2, 'two whole flows fit in a limit of two');
        const third = await send(c, 'pc', { 'data-t-confirm': 'pc-confirm.html', 'data-t-ts': token, name: 'three' }, { referer: '/pc-in.html' });
        assert.strictEqual(errOf(third), RATE_JA);
        assert.strictEqual(confirmCookie(third), null);
    });
});

test('#121 #124: the record cap is checked at the input step and again at the save', async () => {
    await withConfirm(withFiles({ settings: { publicMaxRecords: 1 } }), async (c) => {
        const token = await c.token('/pc-in.html');
        const f = (name) => ({ 'data-t-confirm': 'pc-confirm.html', 'data-t-redirect': '/pc-done.html', 'data-t-ts': token, name });
        const a = await input(c, f('A'), { entity: 'pc', referer: '/pc-in.html', to: '/pc-confirm.html' });
        const b = await input(c, f('B'), { entity: 'pc', referer: '/pc-in.html', to: '/pc-confirm.html' });
        assert.strictEqual(loc(await save(c, 'pc', { key: b.key, referer: '/pc-confirm.html' })), '/pc-done.html');
        assert.strictEqual(await count('pc'), 1);

        const refused = await save(c, 'pc', { key: a.key, referer: '/pc-confirm.html' });
        assert.strictEqual(refused.status, 303);
        assert.strictEqual(urlOf(refused).pathname, '/pc-confirm.html', 'back to the confirm page');
        assert.strictEqual(errOf(refused), CAP_JA);
        assert.strictEqual(await count('pc'), 1);

        const again = await send(c, 'pc', f('C'), { referer: '/pc-in.html' });
        assert.strictEqual(errOf(again), CAP_JA, 'a new input is refused too');
        assert.strictEqual(confirmCookie(again), null);

        // a raised cap lets the refused save go through: a failed save does not use the entry up
        fs.writeFileSync(path.join(c.dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, ...H.BIG, ...H.MAIL_SETTINGS, publicMaxRecords: 10 }) + ' '.repeat(11));
        const retry = await save(c, 'pc', { key: a.key, referer: '/pc-confirm.html' });
        assert.strictEqual(loc(retry), '/pc-done.html');
        assert.strictEqual(await count('pc'), 2);
    });
});

// ---------------------------------------------------------------------------------------------
// Logs and headers
// ---------------------------------------------------------------------------------------------

test('#121 logs: no values, labels or keys; only the allowed [Confirm] lines', async () => {
    await withConfirm(withFiles(), async (c) => {
        const a = await input(c, { ...OK, name: 'LOGMARK-NAME', message: 'LOGMARK-MSG', pw: 'LOGMARK-PW' });
        await view(c, '/c-confirm.html', a.key);
        await view(c, '/c-in.html', a.key);
        await save(c, 'cf', { key: a.key });
        const b = await input(c, { ...OK, name: 'LOGMARK-NAME2' });
        c.clock.t += MIN30 + 1000;
        await save(c, 'cf', { key: b.key });
        assert.ok(c.logs.length > 0);
        const blob = c.logs.join('\n');
        for (const s of ['LOGMARK', '見積もり', '読書', '規約に同意する', a.key, b.key]) assert.ok(!blob.includes(s), `the log must not hold ${s}`);
        const mine = c.logs.filter(l => l.includes('[Confirm]'));
        for (const l of mine) assert.match(l, /^\[Confirm\] cf: (input kept|saved|expired)$/, l);
    });
});

test('#121 headers: no-store on the confirm page and the input page while an entry exists', async () => {
    await withConfirm(withFiles(), async (c) => {
        const { key } = await input(c);
        for (const p of ['/c-confirm.html', '/c-in.html']) {
            const { res } = await view(c, p, key);
            assert.match(res.headers.get('cache-control') || '', /no-store/, p);
        }
    });
});

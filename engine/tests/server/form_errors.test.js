import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #120: a refused Data API form send goes back to the page it came from, keeps the input and shows per-field messages.
// Spec: docs/ja/data-api.md 「入力エラーの表示（フォームに戻る・入力内容を残す）」 (both message tables), attributes.md
// (binding priority, data-t-redirect, data-t-message), system-variables.md (_sys.errors), security.md, auth.md.
// Integration tests against a real in-process EngineServer on a temp project written here.
//
// Seams assumed (internal design, brief120.md):
//   - a refused form send (wantsHtml) answers 303 to the Referer page (same origin, not under /_sys/), else data-t-redirect, with ?error=<summary>
//   - the flash cookie is `bracify_flash=<id>; HttpOnly; SameSite=Lax; Path=/; Max-Age=300` (+ Secure when req.secure)
//   - the state script of a page that applied a flash carries sys.errors (nested objects) and sys.__flash = { entity, kind, values }
//   - the form scan finds the language and the labels from the page of the form whose pathname equals the Referer's, else the first one
//   - a DELETE form (action ?_method=DELETE) counts as a form of its page for the language of a refusal

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const { fetchToken, sleep } = require('../helpers/protection.cjs');
const sqlite3 = require('sqlite3').verbose();

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const JSON_H = { 'Content-Type': 'application/json', Accept: 'application/json' };
const BIG = { publicPerMinute: 100000, publicPerDay: 100000 };

// ---------------------------------------------------------------------------------------------
// The project
// ---------------------------------------------------------------------------------------------

const JA = `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="UTF-8"><title>登録</title></head>
<body>
<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p>
<p id="any" data-t-if="_sys.errors">エラーがあります</p>
<p id="leak">[{_sys.__flash.values.author}]</p>
<form id="create" method="POST" action="/_sys/data/books.json" data-t-redirect="/done.html">
  <input type="hidden" name="src" value="orig">
  <label for="f-title">書名</label>
  <input id="f-title" name="title" required maxlength="10">
  <p class="e-title" data-t-if="_sys.errors.title">{_sys.errors.title}</p>
  <label>著者 <input name="author" required maxlength="20"></label>
  <p class="e-author" data-t-if="_sys.errors.author">{_sys.errors.author}</p>
  <fieldset>
    <legend>区分</legend>
    <label><input type="radio" name="kind" value="a" required> 甲</label>
    <label><input type="radio" name="kind" value="b"> 乙</label>
  </fieldset>
  <p class="e-kind" data-t-if="_sys.errors.kind">{_sys.errors.kind}</p>
  <label for="f-year">発行年</label><input id="f-year" type="number" name="year" min="1000" max="2100">
  <label for="f-tel">電話番号</label><input id="f-tel" name="tel" pattern="[0-9-]+" data-t-message="電話番号は数字とハイフンで入力してください。">
  <input name="bare" maxlength="3">
  <label for="f-weird">価格 {yen}</label><input id="f-weird" name="weird" maxlength="2">
  <label>外側 <input id="f-both" name="both" maxlength="2"></label><label for="f-both">内側の名前</label>
  <label for="f-genre">ジャンル</label>
  <select id="f-genre" name="genre"><option value="">選択</option><option value="x">X</option><option value="y">Y</option></select>
  <label for="f-agree">同意する</label><input id="f-agree" type="checkbox" name="agree" value="1" checked>
  <label for="f-mail">メール</label><input id="f-mail" type="email" name="mail">
  <label for="f-bd">誕生日</label><input id="f-bd" type="date" name="birthday">
  <label for="f-note">備考</label><textarea id="f-note" name="note" maxlength="5"></textarea>
  <label for="f-isbn">ISBN</label><input id="f-isbn" name="meta.isbn" maxlength="5">
  <p class="e-isbn" data-t-if="_sys.errors.meta.isbn">{_sys.errors.meta.isbn}</p>
  <label for="f-secret">パスワード</label><input id="f-secret" type="password" name="secret" minlength="8">
  <button>送信</button>
</form>
<form id="notes" method="POST" action="/_sys/data/notes.json"><input name="title" value="orig-note" maxlength="50"></form>
</body></html>`;

const EN = `<!DOCTYPE html>
<html lang="en-US">
<head><meta charset="UTF-8"><title>Add</title></head>
<body>
<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p>
<form id="create" method="POST" action="/_sys/data/books.json" data-t-redirect="/done.html">
  <label for="f-title">Title</label><input id="f-title" name="title" required maxlength="10">
  <label>Author <input name="author" required maxlength="20"></label>
  <fieldset><legend>Category</legend>
    <label><input type="radio" name="kind" value="a" required> A</label>
    <label><input type="radio" name="kind" value="b"> B</label>
  </fieldset>
  <label for="f-isbn">ISBN code</label><input id="f-isbn" name="meta.isbn" maxlength="5">
</form>
</body></html>`;

const EDIT = `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="UTF-8"><title>編集</title><link data-t-source="book" href="_sys/data/books.json?id={?id}&_limit=1"></head>
<body>
<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p>
<form id="edit" method="POST" action="/_sys/data/books.json?_method=PUT" data-t-scope="book" data-t-redirect="/done.html">
  <input type="hidden" name="id">
  <label>書名 <input name="title" required maxlength="10"></label>
  <p class="e-title" data-t-if="_sys.errors.title">{_sys.errors.title}</p>
  <label>著者 <input name="author" required maxlength="20"></label>
  <fieldset><legend>区分</legend>
    <label><input type="radio" name="kind" value="a" required> 甲</label>
    <label><input type="radio" name="kind" value="b"> 乙</label>
  </fieldset>
</form>
<form id="create" method="POST" action="/_sys/data/books.json" data-t-redirect="/done.html">
  <label>書名 <input name="title" required maxlength="10"></label>
  <label>著者 <input name="author" required maxlength="20"></label>
  <fieldset><legend>区分</legend>
    <label><input type="radio" name="kind" value="a" required> 甲</label>
    <label><input type="radio" name="kind" value="b"> 乙</label>
  </fieldset>
</form>
</body></html>`;

const page = (lang, body) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"></head><body>${body}</body></html>`;

const FILES = {
    'index.html': '<html><body>home</body></html>',
    'done.html': '<html><body>done</body></html>',
    'style.css': 'body{color:red}',
    'ja.html': JA,
    'en.html': EN,
    'edit.html': EDIT,
    // a DELETE form on a Japanese page
    'list.html': page('ja', '<form method="POST" action="/_sys/data/books.json?_method=DELETE"><button>削除</button></form>'),
    // a private form (production: 401)
    'secure.html': page('ja', '<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p><form method="POST" action="/_sys/data/secrets.json"><label for="f-text">メモ</label><input id="f-text" name="text" maxlength="20"></form>'),
    // forms anyone can send
    'pub.html': page('ja', '<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p><form id="c" method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-redirect="/done.html"><label for="f-name">お名前</label><input id="f-name" name="name" required maxlength="10"></form>'),
    'pub-cap.html': page('ja', '<form method="POST" action="/_sys/data/capped.json" data-t-access="public" data-t-redirect="/done.html"><label for="f-v">内容</label><input id="f-v" name="v"></form>')
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

let settingsSeq = 0;
const writeSettings = (dir, obj) => {
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify(obj) + ' '.repeat(++settingsSeq % 997));
};
const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(200); } }
};

// opts: { dev = true, password, settings (merged over BIG), trustProxy, publicMinMs (undefined = the server default), files }
async function withServer(opts, fn) {
    const { dev = true, password = false, settings = {}, trustProxy = false, files = {} } = opts;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-formerr-'));
    for (const [name, content] of Object.entries({ ...FILES, ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    writeSettings(dir, { version: 1, ...BIG, ...settings, ...(password ? { adminPasswordHash: HASH } : {}) });
    const o = { sqlite3, dev, trustProxy, publicMinMs: 'publicMinMs' in opts ? opts.publicMinMs : 0 };
    if (o.publicMinMs === undefined) delete o.publicMinMs;
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), o);
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    try {
        await fn({ base, dir, server, logs });
    } finally {
        await server.stop();
        await rmDir(dir);
    }
}

const raw = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts, headers: { Connection: 'close', ...(opts.headers || {}) } });
const dataUrl = (base, entity, qs = '') => `${base}/_sys/data/${entity}.json${qs}`;
// A form send like a browser's: urlencoded, same-origin Origin, the Referer of the page holding the form
const post = (base, entity, fields, { qs = '', referer, headers = {} } = {}) => raw(dataUrl(base, entity, qs), {
    method: 'POST',
    headers: { ...FORM_H, Origin: base, ...(referer ? { Referer: base + referer } : {}), ...headers },
    body: new URLSearchParams(fields).toString()
});
const sendJson = (base, entity, data, { qs = '', method = 'POST', referer, headers = {} } = {}) => raw(dataUrl(base, entity, qs), {
    method,
    headers: { ...JSON_H, Origin: base, ...(referer ? { Referer: base + referer } : {}), ...headers },
    body: data === undefined ? undefined : JSON.stringify(data)
});
const get = (base, p, { id, headers = {} } = {}) => raw(base + p, { headers: { ...(id ? { Cookie: 'bracify_flash=' + id } : {}), ...headers } });

const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const setCookies = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []);
const flashCookie = (r) => setCookies(r).find(c => /^bracify_flash=/.test(c)) || null;
const flashId = (r) => { const c = flashCookie(r); const v = c ? c.split(';')[0].slice('bracify_flash='.length) : ''; return v || null; };
const cookieAttrs = (c) => c.split(';').slice(1).map(s => s.trim().toLowerCase());
const clearsFlash = (r) => { const c = flashCookie(r); return !!c && /;\s*max-age=0\b/i.test(c) && flashId(r) === null; };
const dom = (html) => new JSDOM(html).window.document;
const stateOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s)[1]);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const val = (doc, sel) => { const el = doc.querySelector(sel); assert.ok(el, `no element ${sel}`); return el.value; };
const checkedVal = (doc, sel) => { const el = doc.querySelector(sel + ':checked'); return el ? el.value : null; };

// A page fetched with the flash id; returns { res, html, doc }
async function getPage(base, p, id) {
    const res = await get(base, p, { id });
    assert.strictEqual(res.status, 200, `GET ${p}`);
    const html = await res.text();
    return { res, html, doc: dom(html) };
}

const T11 = 'あ'.repeat(11); // too long for maxlength 10

// The values of a refused form send on ja.html: title (11) and meta.isbn are the only errors
const JA_FIELDS = {
    'data-t-redirect': '/evil.html', 'data-t-evil': 'zzz-reserved', src: 'changed',
    title: T11, author: '山田太郎', kind: 'b', year: '2026', tel: '03-1234', bare: 'ab', weird: 'ab', genre: 'y', agree: '1',
    mail: 'a@b.example', note: 'メモ', 'meta.isbn': 'TOO-LONG-ISBN', secret: 'hunter2hunter2'
};
const SUBMITTED = [T11, '山田太郎', '03-1234', 'TOO-LONG-ISBN', 'hunter2hunter2', 'a@b.example'];

// ---------------------------------------------------------------------------------------------
// Destination
// ---------------------------------------------------------------------------------------------

test('#120 destination: a refused form send goes back to the Referer page, else to data-t-redirect', async (t) => {
    await withServer({}, async ({ base }) => {
        const fields = { 'data-t-redirect': '/done.html', title: T11, author: 'A', kind: 'a' };

        await t.test('Referer: 303 to the page with ?error=, not to data-t-redirect', async () => {
            const r = await post(base, 'books', fields, { referer: '/ja.html' });
            assert.strictEqual(r.status, 303);
            const u = new URL(loc(r), 'http://x');
            assert.strictEqual(u.pathname, '/ja.html');
            assert.ok(u.searchParams.get('error'), 'a message');
            assert.ok(loc(r).startsWith('/ja.html?error='), loc(r));
        });

        await t.test('an old error parameter is replaced, other parameters are kept', async () => {
            const r = await post(base, 'books', fields, { referer: '/ja.html?a=1&error=old&b=2' });
            assert.strictEqual(r.status, 303);
            const u = new URL(loc(r), 'http://x');
            assert.strictEqual(u.pathname, '/ja.html');
            assert.strictEqual(u.searchParams.get('a'), '1');
            assert.strictEqual(u.searchParams.get('b'), '2');
            assert.strictEqual(u.searchParams.getAll('error').length, 1, loc(r));
            assert.notStrictEqual(u.searchParams.get('error'), 'old');
        });

        await t.test('no Referer: data-t-redirect (with ?error= and its own query kept)', async () => {
            const r = await post(base, 'books', fields);
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith('/done.html?error='), loc(r));
            const q = await post(base, 'books', { ...fields, 'data-t-redirect': '/done.html?tab=2' });
            assert.ok(loc(q).startsWith('/done.html?tab=2&error='), loc(q));
        });

        await t.test('a foreign Referer falls back to data-t-redirect', async () => {
            for (const ref of ['https://evil.example/ja.html', 'http://evil.example:80/', '//evil.example/ja.html']) {
                const r = await post(base, 'books', fields, { headers: { Referer: ref } });
                assert.strictEqual(r.status, 303, ref);
                assert.ok(loc(r).startsWith('/done.html?error='), `${ref} -> ${loc(r)}`);
            }
        });

        await t.test('a Referer under /_sys/ falls back to data-t-redirect', async () => {
            for (const p of ['/_sys/studio/x.html', '/_sys/data/books.json', '/_sys/']) {
                const r = await post(base, 'books', fields, { referer: p });
                assert.strictEqual(r.status, 303, p);
                assert.ok(loc(r).startsWith('/done.html?error='), `${p} -> ${loc(r)}`);
            }
        });

        await t.test('success still goes to data-t-redirect (no error, no flash cookie), also with a Referer', async () => {
            const r = await post(base, 'books', { 'data-t-redirect': '/done.html', title: 'ok', author: 'A', kind: 'a' }, { referer: '/ja.html' });
            assert.ok(r.status >= 300 && r.status < 400, String(r.status));
            assert.strictEqual(loc(r), '/done.html');
            assert.strictEqual(flashCookie(r), null);
        });
    });
});

test('#120 destination: the Referer page of a refusal need not hold a form', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', { 'data-t-redirect': '/done.html', title: T11, author: 'A', kind: 'a' }, { referer: '/index.html' });
        assert.strictEqual(r.status, 303);
        assert.ok(loc(r).startsWith('/index.html?error='), loc(r));
    });
});

// ---------------------------------------------------------------------------------------------
// Validation messages
// ---------------------------------------------------------------------------------------------

test('#120 messages (ja): the label text, the legend of a radio group, the name; summary joined without a separator', async (t) => {
    await withServer({}, async ({ base }) => {
        await t.test('form send: required fields use the label for, the wrapping label and the legend', async () => {
            const r = await post(base, 'books', { 'data-t-redirect': '/done.html' }, { referer: '/ja.html' });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(errOf(r), '書名は必須です。著者は必須です。区分は必須です。');
        });

        await t.test('a non-number', async () => {
            const r = await post(base, 'books', { title: 'ok', author: 'A', kind: 'a', year: 'abc' }, { referer: '/ja.html' });
            assert.strictEqual(errOf(r), '発行年は数値で入力してください。');
        });

        await t.test('JSON client: every code with its label, flat dotted keys, the summary joins them in field order', async () => {
            const r = await sendJson(base, 'books', {
                title: 'x'.repeat(11), author: 'A', kind: 'zzz', year: 5000, tel: 'abc', bare: 'toolong', weird: '123', both: 'abc',
                genre: 'q', mail: 'not-an-email', birthday: 'tomorrow', note: '123456', meta: { isbn: 'ISBN-TOO' }, secret: 'short'
            }, { referer: '/ja.html' });
            assert.strictEqual(r.status, 400);
            assert.match(r.headers.get('content-type') || '', /json/);
            const body = await r.json();
            const expected = {
                title: '書名は10文字以内で入力してください。',
                kind: '区分は選択肢から選んでください。',
                year: '発行年は2100以下にしてください。',
                tel: '電話番号は数字とハイフンで入力してください。', // data-t-message
                bare: 'bareは3文字以内で入力してください。', // no label: the name
                weird: 'weirdは2文字以内で入力してください。', // a label containing "{": the name
                both: '内側の名前は2文字以内で入力してください。', // <label for> wins over the wrapping label
                genre: 'ジャンルは選択肢から選んでください。',
                mail: 'メールの形式が正しくありません。',
                birthday: '誕生日は日付（YYYY-MM-DD）で入力してください。',
                note: '備考は5文字以内で入力してください。',
                'meta.isbn': 'ISBNは5文字以内で入力してください。',
                secret: 'パスワードは8文字以上で入力してください。'
            };
            assert.deepStrictEqual(body.errors, expected);
            assert.strictEqual(body.error, Object.values(expected).join(''), 'the summary joins the messages in field order');
        });

        await t.test('JSON client: min, and a list where a single value is expected', async () => {
            const low = await (await sendJson(base, 'books', { title: 'a', author: 'A', kind: 'a', year: 5 }, { referer: '/ja.html' })).json();
            assert.deepStrictEqual(low.errors, { year: '発行年は1000以上にしてください。' });
            const bad = await (await sendJson(base, 'books', { title: ['a', 'b'], author: 'A', kind: 'a' }, { referer: '/ja.html' })).json();
            assert.deepStrictEqual(bad.errors, { title: '書名の値が正しくありません。' });
        });

        await t.test('data-t-message replaces the text of any violation of that field', async () => {
            const r = await sendJson(base, 'books', { title: 'a', author: 'A', kind: 'a', tel: 'abc' }, { referer: '/ja.html' });
            assert.deepStrictEqual((await r.json()).errors, { tel: '電話番号は数字とハイフンで入力してください。' });
            const f = await post(base, 'books', { title: 'a', author: 'A', kind: 'a', tel: 'abc' }, { referer: '/ja.html' });
            assert.strictEqual(errOf(f), '電話番号は数字とハイフンで入力してください。');
        });

        await t.test('PUT (edit form with the wrapping label): the same rule', async () => {
            const r = await sendJson(base, 'books', { title: 'x'.repeat(11) }, { method: 'PUT', qs: '?id=b1', referer: '/edit.html' });
            assert.strictEqual(r.status, 400);
            assert.deepStrictEqual((await r.json()).errors, { title: '書名は10文字以内で入力してください。' });
        });
    });
});

test('#120 messages (en): <html lang> not starting with ja gives English, joined with a space', async (t) => {
    await withServer({}, async ({ base }) => {
        await t.test('form send', async () => {
            const r = await post(base, 'books', { 'data-t-redirect': '/done.html' }, { referer: '/en.html' });
            assert.strictEqual(errOf(r), 'Title is required. Author is required. Category is required.');
        });
        await t.test('JSON client', async () => {
            const r = await sendJson(base, 'books', { title: 'x'.repeat(11), author: '', kind: 'zzz', meta: { isbn: 'ISBN-TOO' } }, { referer: '/en.html' });
            const body = await r.json();
            const expected = {
                title: 'Title must be at most 10 characters.',
                author: 'Author is required.',
                kind: 'Category must be one of the choices.',
                'meta.isbn': 'ISBN code must be at most 5 characters.'
            };
            assert.deepStrictEqual(body.errors, expected);
            assert.strictEqual(body.error, Object.values(expected).join(' '));
        });
    });
});

test('#120 messages: the language is the Referer page\'s; without a Referer it is the page of a form writing the entity', async (t) => {
    await withServer({}, async ({ base }) => {
        await t.test('PUT without a Referer: the only PUT form is on a Japanese page', async () => {
            const r = await sendJson(base, 'books', { title: 'x'.repeat(11) }, { method: 'PUT', qs: '?id=b1' });
            assert.deepStrictEqual((await r.json()).errors, { title: '書名は10文字以内で入力してください。' });
        });
        await t.test('an entity without any form: English', async () => {
            const r = await sendJson(base, 'zzz', { id: ['a'] });
            assert.strictEqual(r.status, 400);
            assert.deepStrictEqual(await r.json(), { error: 'The id is not valid.' });
        });
        await t.test('an English Referer page wins over the Japanese forms of the entity', async () => {
            const r = await sendJson(base, 'books', { title: 'x'.repeat(11), author: 'A', kind: 'a' }, { referer: '/en.html?x=1' });
            assert.deepStrictEqual((await r.json()).errors, { title: 'Title must be at most 10 characters.' });
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Refusals that are not validation errors
// ---------------------------------------------------------------------------------------------

test('#120 refusals that are not validation errors: localized, back to the form page, no per-field errors', async (t) => {
    await withServer({}, async ({ base }) => {
        const ok = { title: 'T', author: 'A', kind: 'a' };
        await db.save('books', 'dup', { title: 'orig' });

        await t.test('duplicate id: ja and en, form and JSON (409)', async () => {
            const ja = await post(base, 'books', { ...ok, id: 'dup' }, { referer: '/ja.html' });
            assert.strictEqual(ja.status, 303);
            assert.ok(loc(ja).startsWith('/ja.html?error='), loc(ja));
            assert.strictEqual(errOf(ja), '同じ ID のデータがすでにあります。');
            const en = await post(base, 'books', { ...ok, id: 'dup' }, { referer: '/en.html' });
            assert.strictEqual(errOf(en), 'A record with this id already exists.');
            const j = await sendJson(base, 'books', { ...ok, id: 'dup' }, { referer: '/ja.html' });
            assert.strictEqual(j.status, 409);
            assert.deepStrictEqual(await j.json(), { error: '同じ ID のデータがすでにあります。' }, 'only { error }, no errors');
            assert.strictEqual(flashCookie(j), null, 'JSON clients get no flash');
            assert.strictEqual((await db.find('books', { id: 'dup' }))[0].title, 'orig');
        });

        await t.test('the input is kept for a refusal that has no per-field errors; _sys.errors is absent', async () => {
            const r = await post(base, 'books', { ...ok, id: 'dup', title: 'Mine' }, { referer: '/ja.html' });
            const id = flashId(r);
            assert.ok(id, 'a flash cookie');
            const p = await getPage(base, loc(r), id);
            assert.strictEqual(val(p.doc, '#create [name=title]'), 'Mine');
            assert.strictEqual(text(p.doc.getElementById('summary')), '同じ ID のデータがすでにあります。');
            assert.strictEqual(p.doc.getElementById('any'), null, 'no _sys.errors (validation only)');
        });

        await t.test('an id that is neither a string nor a number', async () => {
            const f = await raw(dataUrl(base, 'books'), {
                method: 'POST', headers: { ...FORM_H, Origin: base, Referer: base + '/ja.html' }, body: 'id[]=a&title=T&author=A&kind=a'
            });
            assert.strictEqual(errOf(f), 'ID の値が正しくありません。');
            const j = await sendJson(base, 'books', { ...ok, id: { a: 1 } }, { referer: '/ja.html' });
            assert.strictEqual(j.status, 400);
            assert.deepStrictEqual(await j.json(), { error: 'ID の値が正しくありません。' });
        });

        await t.test('PUT without an id: form (back to the edit page) and JSON (400, { error })', async () => {
            const f = await post(base, 'books', { title: 'T' }, { qs: '?_method=PUT', referer: '/edit.html' });
            assert.strictEqual(f.status, 303);
            assert.ok(loc(f).startsWith('/edit.html?error='), loc(f));
            assert.strictEqual(errOf(f), '更新するデータの ID がありません。');
            const j = await sendJson(base, 'books', { title: 'T' }, { method: 'PUT', referer: '/edit.html' });
            assert.strictEqual(j.status, 400);
            assert.match(j.headers.get('content-type') || '', /json/);
            assert.deepStrictEqual(await j.json(), { error: '更新するデータの ID がありません。' });
        });

        await t.test('DELETE without a filter: back to the form page; nothing to keep, so no flash cookie', async () => {
            const f = await post(base, 'books', {}, { qs: '?_method=DELETE', referer: '/list.html' });
            assert.strictEqual(f.status, 303);
            assert.ok(loc(f).startsWith('/list.html?error='), loc(f));
            assert.strictEqual(errOf(f), '削除するデータの条件がありません。');
            assert.strictEqual(flashCookie(f), null, 'no values and no errors: no cookie');
            const j = await sendJson(base, 'books', undefined, { method: 'DELETE', referer: '/list.html' });
            assert.strictEqual(j.status, 400);
            assert.deepStrictEqual(await j.json(), { error: '削除するデータの条件がありません。' });
            assert.strictEqual((await db.find('books', { id: 'dup' })).length, 1, 'nothing was deleted');
        });

        await t.test('an internal error is generic and localized; no raw message', async () => {
            const SECRET = 'SQLITE_ERROR at C:\\secret\\path';
            const orig = db.save;
            db.save = async () => { throw new Error(SECRET); };
            try {
                const f = await post(base, 'books', { ...ok }, { referer: '/ja.html' });
                assert.strictEqual(f.status, 303);
                assert.strictEqual(errOf(f), '保存できませんでした。時間をおいてもう一度送ってください。');
                assert.ok(!decodeURIComponent(loc(f)).includes('secret'));
                const j = await sendJson(base, 'zzz', { a: 1 });
                assert.strictEqual(j.status, 500);
                assert.deepStrictEqual(await j.json(), { error: 'Could not save. Please try again later.' });
            } finally { db.save = orig; }
        });
    });
});

test('#120 refusal of an anonymous write in production (#106): localized, back to the form page, input kept', async (t) => {
    await t.test('admin password set: "log in"', async () => {
        await withServer({ dev: false, password: true }, async ({ base }) => {
            const r = await post(base, 'secrets', { text: 'メモです' }, { referer: '/secure.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith('/secure.html?error='), loc(r));
            assert.strictEqual(errOf(r), '保存するには管理者としてログインしてください。');
            const id = flashId(r);
            assert.ok(id, 'the input is kept');
            const p = await getPage(base, loc(r), id);
            assert.strictEqual(val(p.doc, 'input[name=text]'), 'メモです');
            assert.strictEqual(text(p.doc.getElementById('summary')), '保存するには管理者としてログインしてください。');
            const j = await sendJson(base, 'secrets', { text: 'x' }, { referer: '/secure.html' });
            assert.strictEqual(j.status, 401);
            assert.deepStrictEqual(await j.json(), { error: '保存するには管理者としてログインしてください。' });
            assert.strictEqual(flashCookie(j), null);
            assert.strictEqual((await db.find('secrets', {})).length, 0);
        });
    });
    await t.test('no admin password set', async () => {
        await withServer({ dev: false }, async ({ base }) => {
            const r = await post(base, 'secrets', { text: 'x' }, { referer: '/secure.html' });
            assert.strictEqual(errOf(r), '保存できるのは管理者だけですが、管理者パスワードが設定されていません。');
            const j = await sendJson(base, 'secrets', { text: 'x' });
            assert.strictEqual(j.status, 401);
            assert.ok((await j.json()).error);
        });
    });
    await t.test('English page: the English text', async () => {
        await withServer({ dev: false, password: true, files: { 'en-secure.html': page('en', '<form method="POST" action="/_sys/data/enotes.json"><input name="t"></form>') } }, async ({ base }) => {
            const r = await post(base, 'enotes', { t: 'x' }, { referer: '/en-secure.html' });
            assert.strictEqual(errOf(r), 'Log in as the administrator to save this.');
        });
    });
});

test('#120 refusals of a form anyone can send (#124): localized, back to the form page', async (t) => {
    await withServer({ dev: false, settings: { publicMaxRecords: 1 } }, async ({ base }) => {
        await db.save('capped', 'c1', { v: 'x' });

        await t.test('no time stamp: "reload"', async () => {
            const r = await post(base, 'contacts', { name: 'ok' }, { referer: '/pub.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith('/pub.html?error='), loc(r));
            assert.strictEqual(errOf(r), 'ページを読み込み直してから送ってください。');
            const j = await sendJson(base, 'contacts', { name: 'ok' }, { referer: '/pub.html' });
            assert.strictEqual(j.status, 400);
            assert.deepStrictEqual(await j.json(), { error: 'ページを読み込み直してから送ってください。' });
            assert.strictEqual(flashCookie(j), null);
        });

        await t.test('too large', async () => {
            const ts = await fetchToken(base, '/pub.html');
            const r = await post(base, 'contacts', { name: 'a'.repeat(40000), 'data-t-ts': ts }, { referer: '/pub.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith('/pub.html?error='), loc(r));
            assert.strictEqual(errOf(r), '送信内容が大きすぎます。');
        });

        await t.test('record cap', async () => {
            const ts = await fetchToken(base, '/pub-cap.html');
            const r = await post(base, 'capped', { v: 'y', 'data-t-ts': ts }, { referer: '/pub-cap.html' });
            assert.ok(loc(r).startsWith('/pub-cap.html?error='), loc(r));
            assert.strictEqual(errOf(r), '受付を停止しています。');
            assert.strictEqual((await db.find('capped', {})).length, 1);
        });

        await t.test('the honeypot answers like a success: data-t-redirect, no error, no flash cookie', async () => {
            const ts = await fetchToken(base, '/pub.html');
            const r = await post(base, 'contacts', { name: 'bot', 'data-t-hp': 'http://spam.example', 'data-t-ts': ts, 'data-t-redirect': '/done.html' }, { referer: '/pub.html' });
            assert.ok(r.status >= 300 && r.status < 400, String(r.status));
            assert.strictEqual(loc(r), '/done.html');
            assert.strictEqual(flashCookie(r), null);
        });

        await t.test('a validation error of a public form: per-field message, input kept, the page is not cached', async () => {
            const ts = await fetchToken(base, '/pub.html');
            const r = await post(base, 'contacts', { name: T11, 'data-t-ts': ts, 'data-t-hp': '', 'data-t-redirect': '/done.html' }, { referer: '/pub.html' });
            assert.strictEqual(errOf(r), 'お名前は10文字以内で入力してください。');
            const id = flashId(r);
            assert.ok(id);
            const p = await getPage(base, loc(r), id);
            assert.strictEqual(val(p.doc, '#c [name=name]'), T11);
            assert.match(p.res.headers.get('cache-control') || '', /no-store/, 'no-store overrides the no-cache of a public form page');
            assert.strictEqual(p.doc.querySelectorAll('#c input[name="data-t-ts"]').length, 1, 'exactly one token');
            assert.strictEqual(p.doc.querySelectorAll('#c input[name="data-t-hp"]').length, 1, 'exactly one honeypot');
            assert.strictEqual(val(p.doc, '#c input[name="data-t-hp"]'), '', 'the honeypot stays empty');
        });
    });

    await t.test('too fast: "send again"', async () => {
        await withServer({ dev: false, publicMinMs: undefined }, async ({ base }) => {
            const ts = await fetchToken(base, '/pub.html');
            const r = await post(base, 'contacts', { name: 'ok', 'data-t-ts': ts }, { referer: '/pub.html' });
            assert.strictEqual(errOf(r), 'もう一度送ってください。');
        });
    });

    await t.test('send limit', async () => {
        await withServer({ dev: false, settings: { publicPerMinute: 1, publicPerDay: 1000 } }, async ({ base }) => {
            const ts = await fetchToken(base, '/pub.html');
            const first = await post(base, 'contacts', { name: 'one', 'data-t-ts': ts }, { referer: '/pub.html' });
            assert.ok(first.status >= 300 && first.status < 400 && !/error=/.test(loc(first)), loc(first));
            const second = await post(base, 'contacts', { name: 'two', 'data-t-ts': ts }, { referer: '/pub.html' });
            assert.ok(loc(second).startsWith('/pub.html?error='), loc(second));
            assert.strictEqual(errOf(second), '送信が多すぎます。しばらくしてから送ってください。');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// The flash cookie
// ---------------------------------------------------------------------------------------------

test('#120 flash cookie: set on a form refusal only, with the documented attributes', async (t) => {
    await withServer({}, async ({ base }) => {
        const bad = { 'data-t-redirect': '/done.html', title: T11, author: 'A', kind: 'a' };

        await t.test('HttpOnly, SameSite=Lax, Path=/, Max-Age=300; not Secure over plain HTTP; a random long id', async () => {
            const r = await post(base, 'books', bad, { referer: '/ja.html' });
            const c = flashCookie(r);
            assert.ok(c, 'bracify_flash is set: ' + JSON.stringify(setCookies(r)));
            const attrs = cookieAttrs(c);
            assert.ok(attrs.includes('httponly'), c);
            assert.ok(attrs.includes('samesite=lax'), c);
            assert.ok(attrs.includes('path=/'), c);
            assert.ok(attrs.includes('max-age=300'), c);
            assert.ok(!attrs.includes('secure'), 'not Secure over http: ' + c);
            assert.match(flashId(r), /^[A-Za-z0-9_-]{22,}$/);
            const again = await post(base, 'books', bad, { referer: '/ja.html' });
            assert.notStrictEqual(flashId(again), flashId(r), 'a new random id each time');
        });

        await t.test('a plain header X-Forwarded-Proto is ignored without trustProxy', async () => {
            const r = await post(base, 'books', bad, { referer: '/ja.html', headers: { 'X-Forwarded-Proto': 'https' } });
            assert.ok(!cookieAttrs(flashCookie(r)).includes('secure'));
        });

        await t.test('no cookie for JSON clients or for a success', async () => {
            const j = await sendJson(base, 'books', { title: T11, author: 'A', kind: 'a' }, { referer: '/ja.html' });
            assert.strictEqual(j.status, 400);
            assert.strictEqual(flashCookie(j), null);
            const s = await post(base, 'books', { 'data-t-redirect': '/done.html', title: 'ok', author: 'A', kind: 'a' }, { referer: '/ja.html' });
            assert.strictEqual(flashCookie(s), null);
        });

        await t.test('nothing to keep (only reserved fields, no errors): no cookie', async () => {
            const r = await post(base, 'books', { 'data-t-redirect': '/done.html' }, { qs: '?_method=PUT', referer: '/edit.html' });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r));
            assert.strictEqual(flashCookie(r), null);
        });

        await t.test('the values never appear in the URL', async () => {
            const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
            assert.strictEqual(r.status, 303);
            const url = decodeURIComponent(loc(r)) + ' ' + loc(r);
            for (const v of SUBMITTED) assert.ok(!url.includes(v) && !url.includes(encodeURIComponent(v)), `${v} is in ${loc(r)}`);
            assert.ok(!url.includes('zzz-reserved'));
            const u = new URL(loc(r), 'http://x');
            assert.deepStrictEqual([...u.searchParams.keys()], ['error'], 'only ?error= in the URL');
        });
    });

    await t.test('Secure only when the request is secure (trustProxy + X-Forwarded-Proto: https)', async () => {
        await withServer({ trustProxy: true }, async ({ base }) => {
            const fields = { title: T11, author: 'A', kind: 'a' };
            const https = await post(base, 'books', fields, { referer: '/ja.html', headers: { 'X-Forwarded-Proto': 'https' } });
            assert.ok(cookieAttrs(flashCookie(https)).includes('secure'), flashCookie(https));
            const http = await post(base, 'books', fields, { referer: '/ja.html' });
            assert.ok(!cookieAttrs(flashCookie(http)).includes('secure'), flashCookie(http));
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Restoring the input
// ---------------------------------------------------------------------------------------------

test('#120 restore: the next GET of the page fills the form of the same entity and kind; errors are rendered', async (t) => {
    await withServer({}, async ({ base }) => {
        await t.test('control: a page shown without a flash has the defaults and no errors', async () => {
            const p = await getPage(base, '/ja.html');
            assert.strictEqual(val(p.doc, '#create [name=title]'), '');
            assert.strictEqual(checkedVal(p.doc, '#create [name=kind]'), null);
            assert.ok(p.doc.querySelector('#create [name=agree]').checked, 'the checkbox is checked by default');
            assert.strictEqual(p.doc.getElementById('any'), null);
            assert.strictEqual(p.doc.querySelector('.e-title'), null);
            assert.strictEqual(flashCookie(p.res), null, 'nothing to clear');
        });

        await t.test('every control type, the errors, the cookie, no-store', async () => {
            const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html?q=1' });
            const id = flashId(r);
            assert.ok(id);
            const p = await getPage(base, '/ja.html?q=1', id);
            const d = p.doc;
            const f = '#create ';
            assert.strictEqual(val(d, f + '[name=title]'), T11, 'text');
            assert.strictEqual(val(d, f + '[name=author]'), '山田太郎', 'text in a wrapping label');
            assert.strictEqual(checkedVal(d, f + '[name=kind]'), 'b', 'radio');
            assert.strictEqual(val(d, f + '[name=year]'), '2026', 'number');
            assert.strictEqual(val(d, f + '[name=tel]'), '03-1234');
            assert.strictEqual(val(d, f + '[name=bare]'), 'ab');
            assert.strictEqual(val(d, f + '[name=genre]'), 'y', 'select');
            assert.ok(d.querySelector(f + '[name=agree]').checked, 'checkbox');
            assert.strictEqual(val(d, f + '[name=mail]'), 'a@b.example', 'email');
            assert.strictEqual(val(d, f + '[name=note]'), 'メモ', 'textarea');
            assert.strictEqual(val(d, f + '[name="meta.isbn"]'), 'TOO-LONG-ISBN', 'nested name');
            assert.strictEqual(val(d, f + '[name=src]'), 'changed', 'hidden');
            // never restored
            assert.strictEqual(val(d, f + '[name=secret]'), '', 'password');
            assert.strictEqual(val(d, f + 'input[name="data-t-redirect"]'), '/done.html', 'reserved: the data-t-redirect of the form');
            assert.ok(!p.html.includes('hunter2hunter2'), 'the password is nowhere in the page, not even in the state script');
            assert.ok(!p.html.includes('zzz-reserved'), 'a data-t-* value is nowhere in the page');
            // a form of another entity is untouched
            assert.strictEqual(val(d, '#notes [name=title]'), 'orig-note');
            // errors
            assert.strictEqual(text(d.querySelector('.e-title')), '書名は10文字以内で入力してください。');
            assert.strictEqual(text(d.querySelector('.e-isbn')), 'ISBNは5文字以内で入力してください。', 'dotted name');
            assert.strictEqual(d.querySelector('.e-author'), null, 'a field without an error has none');
            assert.ok(d.getElementById('any'), 'data-t-if="_sys.errors" shows when there are errors');
            // cookie and cache
            assert.ok(clearsFlash(p.res), 'the cookie is cleared: ' + JSON.stringify(setCookies(p.res)));
            assert.match(p.res.headers.get('cache-control') || '', /no-store/);
        });

        await t.test('an unchecked checkbox of the send is unchecked again (it is absent from the values)', async () => {
            const { agree, ...rest } = JA_FIELDS;
            const r = await post(base, 'books', rest, { referer: '/ja.html' });
            const p = await getPage(base, '/ja.html', flashId(r));
            assert.ok(!p.doc.querySelector('#create [name=agree]').checked);
            assert.strictEqual(val(p.doc, '#create [name=title]'), T11);
        });

        await t.test('a cookie among other cookies; a garbage cookie value does nothing and does not break the page', async () => {
            const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
            const id = flashId(r);
            const res = await raw(base + '/ja.html', { headers: { Cookie: `a=1; bracify_flash=${id}; b=2` } });
            assert.strictEqual(val(dom(await res.text()), '#create [name=title]'), T11);
            for (const bad of ['bracify_flash=bogus', 'bracify_flash=', 'bracify_flash=' + 'x'.repeat(4000), 'bracify_flash=%E0%A4%A']) {
                const g = await raw(base + '/ja.html', { headers: { Cookie: bad } });
                assert.strictEqual(g.status, 200, bad);
                assert.strictEqual(val(dom(await g.text()), '#create [name=title]'), '');
            }
        });
    });
});

test('#120 restore: the values win over data-t-scope data; a form of the other kind on the page is untouched', async (t) => {
    await withServer({}, async ({ base }) => {
        await db.save('books', 'b1', { id: 'b1', title: 'Scoped', author: 'ScopeAuthor', kind: 'a' });

        await t.test('control: the edit form shows the record', async () => {
            const p = await getPage(base, '/edit.html?id=b1');
            assert.strictEqual(val(p.doc, '#edit [name=title]'), 'Scoped');
            assert.strictEqual(val(p.doc, '#edit [name=author]'), 'ScopeAuthor');
            assert.strictEqual(checkedVal(p.doc, '#edit [name=kind]'), 'a');
            assert.strictEqual(val(p.doc, '#create [name=title]'), '');
        });

        await t.test('a refused PUT: its values replace the record values (not the create form)', async () => {
            const r = await post(base, 'books', { id: 'b1', title: T11, author: 'Newbie', kind: 'b' }, { qs: '?_method=PUT', referer: '/edit.html?id=b1' });
            assert.strictEqual(r.status, 303);
            assert.ok(loc(r).startsWith('/edit.html?id=b1&error='), loc(r));
            const p = await getPage(base, loc(r), flashId(r));
            assert.strictEqual(val(p.doc, '#edit [name=title]'), T11, 'values win over the scope');
            assert.strictEqual(val(p.doc, '#edit [name=author]'), 'Newbie');
            assert.strictEqual(checkedVal(p.doc, '#edit [name=kind]'), 'b');
            assert.strictEqual(val(p.doc, '#edit [name=id]'), 'b1');
            assert.strictEqual(text(p.doc.querySelector('.e-title')), '書名は10文字以内で入力してください。');
            assert.strictEqual(val(p.doc, '#create [name=title]'), '', 'the POST form of the same entity is not filled by a PUT');
            assert.strictEqual(checkedVal(p.doc, '#create [name=kind]'), null);
            assert.strictEqual((await db.find('books', { id: 'b1' }))[0].title, 'Scoped', 'nothing was saved');
        });

        await t.test('a refused POST: its values fill the create form, the PUT form keeps the record', async () => {
            const r = await post(base, 'books', { title: T11, author: 'Created', kind: 'b' }, { referer: '/edit.html?id=b1' });
            const p = await getPage(base, loc(r), flashId(r));
            assert.strictEqual(val(p.doc, '#create [name=title]'), T11);
            assert.strictEqual(val(p.doc, '#create [name=author]'), 'Created');
            assert.strictEqual(val(p.doc, '#edit [name=title]'), 'Scoped');
            assert.strictEqual(val(p.doc, '#edit [name=author]'), 'ScopeAuthor');
            assert.strictEqual(checkedVal(p.doc, '#edit [name=kind]'), 'a');
        });

        await t.test('the values also win over a URL parameter of the same name', async () => {
            const r = await post(base, 'books', { title: T11, author: 'Created', kind: 'b' }, { referer: '/ja.html' });
            const p = await getPage(base, '/ja.html?title=FromQuery&author=QueryAuthor', flashId(r));
            assert.strictEqual(val(p.doc, '#create [name=title]'), T11);
            assert.strictEqual(val(p.doc, '#create [name=author]'), 'Created');
        });
    });
});

test('#120 restore: values over the size limit are dropped, the errors and the summary stay', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', { title: 'x'.repeat(70000), author: 'Gone', kind: 'b' }, { referer: '/ja.html' });
        assert.strictEqual(r.status, 303);
        const id = flashId(r);
        assert.ok(id, 'there are errors to keep, so the cookie is set');
        const p = await getPage(base, loc(r), id);
        assert.strictEqual(val(p.doc, '#create [name=title]'), '', 'values were over 64KB');
        assert.strictEqual(val(p.doc, '#create [name=author]'), '');
        assert.strictEqual(text(p.doc.querySelector('.e-title')), '書名は10文字以内で入力してください。');
        assert.strictEqual(text(p.doc.getElementById('summary')), '書名は10文字以内で入力してください。');
    });
});

// ---------------------------------------------------------------------------------------------
// One-time and bound to the page
// ---------------------------------------------------------------------------------------------

test('#120 one-time: the second GET with the same cookie restores nothing', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
        const id = flashId(r);
        const first = await getPage(base, '/ja.html', id);
        assert.strictEqual(val(first.doc, '#create [name=title]'), T11);
        const second = await getPage(base, '/ja.html', id);
        assert.strictEqual(val(second.doc, '#create [name=title]'), '', 'values');
        assert.strictEqual(second.doc.querySelector('.e-title'), null, 'errors');
        assert.strictEqual(second.doc.getElementById('any'), null);
        assert.ok(clearsFlash(second.res), 'the stale cookie is cleared again');
        assert.ok(!/no-store/.test(second.res.headers.get('cache-control') || ''), 'nothing was applied: not no-store');
    });
});

test('#120 path-bound: a GET of another page consumes the entry without applying it', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
        const id = flashId(r);
        const other = await getPage(base, '/en.html', id);
        assert.strictEqual(val(other.doc, '#create [name=title]'), '', 'not applied to another page, even of the same entity');
        assert.ok(clearsFlash(other.res), 'consumed: the cookie is cleared');
        const back = await getPage(base, '/ja.html', id);
        assert.strictEqual(val(back.doc, '#create [name=title]'), '', 'a later GET of the right page restores nothing');
        assert.strictEqual(back.doc.querySelector('.e-title'), null);
    });
});

test('#120 consumption: assets, /bracify.js and /_sys/ requests do not consume the entry', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
        const id = flashId(r);
        const hdr = { Cookie: 'bracify_flash=' + id };
        for (const p of ['/style.css', '/bracify.js', '/_sys/data/books.json', '/_sys/studio/anything', '/nope.png']) {
            const res = await raw(base + p, { headers: hdr });
            // Only the headers matter: drop the body (a large /bracify.js download can stall on a loaded Windows loopback)
            await res.body?.cancel();
            assert.strictEqual(flashCookie(res), null, `${p} must not touch the flash cookie`);
        }
        const p = await getPage(base, '/ja.html', id);
        assert.strictEqual(val(p.doc, '#create [name=title]'), T11, 'still there for the page');
    });
});

// ---------------------------------------------------------------------------------------------
// CSR parity and the internal key
// ---------------------------------------------------------------------------------------------

test('#120 state script: carries the restored values and _sys.errors for the client; _sys.__flash is not renderable', async () => {
    await withServer({}, async ({ base }) => {
        const r = await post(base, 'books', JA_FIELDS, { referer: '/ja.html' });
        const p = await getPage(base, '/ja.html', flashId(r));
        const state = stateOf(p.html);
        assert.deepStrictEqual(state.sys.errors, {
            title: '書名は10文字以内で入力してください。',
            meta: { isbn: 'ISBNは5文字以内で入力してください。' }
        }, '_sys.errors is nested');
        assert.ok(state.sys.__flash, 'the client gets the flash to keep the values');
        assert.strictEqual(state.sys.__flash.entity, 'books');
        assert.strictEqual(state.sys.__flash.values.title, T11);
        assert.strictEqual(state.sys.__flash.values.author, '山田太郎');
        assert.ok(!('secret' in state.sys.__flash.values), 'no password in the state');
        assert.ok(!JSON.stringify(state).includes('zzz-reserved'));
        // the placeholder of the internal key renders nothing, in SSR
        assert.ok(!text(p.doc.getElementById('leak')).includes('山田'), 'a template cannot read _sys.__flash');

        // a page without a flash: no errors, no flash in the state
        const plain = stateOf(await (await get(base, '/ja.html')).text());
        assert.ok(!plain.sys.errors || Object.keys(plain.sys.errors).length === 0);
        assert.ok(!plain.sys.__flash);
    });
});

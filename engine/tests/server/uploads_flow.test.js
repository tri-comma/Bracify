import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #107: file uploads from forms, end to end (docs/ja/files.md, data-api.md, auth.md, security.md).
// Integration tests against a real in-process EngineServer on a temp project (see engine/tests/helpers/uploads.cjs for the forms).
//
// Seams assumed (internal design, brief107.md):
//   - multipart/form-data sends to /_sys/data/:entity.json are parsed; every other route ignores multipart
//   - files live in <data folder or project/_sys>/uploads/<id> + <id>.json = { version: 1, name, type, size, access, entity, field, createdAt }
//     (id = 22 base64url characters); the stored value is { url: '/_sys/files/<id>', name, size, type }
//   - GET|HEAD /_sys/files/:id: 404 for an unknown / bad id or an admin-only file seen by anyone but the logged-in admin (production);
//     headers: X-Content-Type-Options: nosniff, Content-Security-Policy: default-src 'none'; sandbox, Cache-Control no-cache (public file)
//     or private, no-store (admin-only file); images inline with their type; everything else application/octet-stream + attachment
//     with filename="<ascii>" and filename*=UTF-8''<percent-encoded name>
//   - the refusal texts are the table of docs/*/files.md plus, for a 6th file, 'A send can include at most 5 files.' /
//     '1 回の送信で送れるファイルは 5 つまでです。'
//   - a refusal is answered like any other refusal of #120: JSON { error, errors } for `Accept: application/json`, else a 303 back to the form
//     (these tests read the summary from either)

const require = createRequire(import.meta.url);
const H = require('../helpers/uploads.cjs');
const db = require('../../server/db/index.cjs');
const { withUploadServer, PNG, JPEG, GIF, WEBP, SVG, TEXT, pdf, bigPng, bigPdf } = H;

const URL_RE = /^\/_sys\/files\/[A-Za-z0-9_-]{22}$/;
const MARK_NAME = 'SECRETNAME-8731';
const MARK_BODY = 'CONTENTMARK-5521';

// The summary of a refusal, from the JSON body or from the ?error= of the redirect back to the form
async function refusal(r, msg = '') {
    const type = r.headers.get('content-type') || '';
    if (/json/.test(type)) {
        const b = await r.json();
        assert.ok(r.status >= 400 && r.status < 600, `${msg} refused with a 4xx, got ${r.status}`);
        assert.ok(typeof b.error === 'string' && b.error, `${msg} an error text`);
        return { status: r.status, error: b.error, errors: b.errors || null };
    }
    assert.ok([301, 302, 303].includes(r.status), `${msg} expected a refusal, got ${r.status}`);
    const error = new URL(r.headers.get('location') || '', 'http://x').searchParams.get('error');
    assert.ok(error, `${msg} the redirect carries ?error=`);
    return { status: r.status, error, errors: null };
}
const accepted = (r, msg = '') => {
    assert.ok(r.status >= 200 && r.status < 400, `${msg} expected success, got ${r.status}`);
    assert.ok(!/[?&]error=/.test(r.headers.get('location') || ''), `${msg} unexpected error: ${r.headers.get('location')}`);
};
const stateOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s)[1]);
const tokens = (v) => String(v || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

const T = (name, value) => ({ name, value });
const F = (name, file, filename, type) => ({ name, file, filename, type });
const REDIRECT = T('data-t-redirect', '/done.html');
const book = (extra = [], { title = 'Book', cover = F('cover', PNG, 'cover.png', 'image/png') } = {}) => [T('title', title), REDIRECT, ...(cover ? [cover] : []), ...extra];

const MSG = {
    ja: {
        required: '表紙を選んでください。', type: '表紙の種類が正しくありません。', manualType: '取扱説明書の種類が正しくありません。',
        size: (n) => `表紙は${n} MB 以下にしてください。`, multipart: 'ファイルを送るフォームには enctype="multipart/form-data" が必要です。',
        five: '1 回の送信で送れるファイルは 5 つまでです。', big: '送信内容が大きすぎます。', token: 'ページを読み込み直してから送ってください。',
        cap: '受付を停止しています。', rate: '送信が多すぎます。しばらくしてから送ってください。'
    },
    en: {
        required: 'Please choose Cover.', type: 'Cover is not an allowed file type.', size: (n) => `Cover must be ${n} MB or smaller.`,
        multipart: 'A form that sends files needs enctype="multipart/form-data".', five: 'A send can include at most 5 files.'
    }
};

// ---------------------------------------------------------------------------------------------
// Create, the stored value, the files on disk
// ---------------------------------------------------------------------------------------------
test('#107 create: the record holds { url, name, size, type }, the files are stored under random ids with metadata', async (t) => {
    await withUploadServer({}, async (c) => {
        const manualName = '見積書 v2.pdf';
        const manualBytes = pdf(MARK_BODY);
        const r = await c.send('books', book([F('manual', manualBytes, manualName, 'application/pdf'), F('any', SVG, 'logo.svg', 'image/svg+xml')]), { referer: '/books.html' });
        accepted(r, 'create');
        assert.strictEqual(r.headers.get('location'), '/done.html');
        const [rec] = await c.records('books');
        assert.ok(rec, 'a record was saved');
        assert.strictEqual(rec.title, 'Book');

        await t.test('cover: { url, name, size, type } and nothing else', () => {
            assert.deepStrictEqual(Object.keys(rec.cover).sort(), ['name', 'size', 'type', 'url']);
            assert.match(rec.cover.url, URL_RE);
            assert.strictEqual(rec.cover.name, 'cover.png');
            assert.strictEqual(rec.cover.size, PNG.length);
            assert.strictEqual(rec.cover.type, 'image/png');
        });
        await t.test('the type is decided from the content: a PDF is application/pdf, an SVG is application/octet-stream', () => {
            assert.strictEqual(rec.manual.type, 'application/pdf');
            assert.strictEqual(rec.manual.name, manualName, 'a non-ASCII name survives');
            assert.strictEqual(rec.manual.size, manualBytes.length);
            assert.strictEqual(rec.any.type, 'application/octet-stream', 'SVG is never an image');
            assert.strictEqual(rec.any.name, 'logo.svg');
        });
        await t.test('three files are stored as <id> + <id>.json, named by a random id and never by the sent name', () => {
            const names = c.ls();
            assert.strictEqual(names.length, 6, names.join(', '));
            for (const f of [rec.cover, rec.manual, rec.any]) {
                const id = c.idOf(f);
                assert.ok(names.includes(id) && names.includes(id + '.json'), id);
                assert.deepStrictEqual(fs.readFileSync(path.join(c.uploadsDir, id)), f === rec.cover ? PNG : f === rec.manual ? manualBytes : SVG, 'the content as sent');
            }
            assert.ok(!names.some(n => /cover|logo|見積/.test(n)), 'no sent name on disk');
            assert.ok(!names.some(n => n.startsWith('.tmp-')), 'no temp file left');
            assert.strictEqual(new Set([rec.cover, rec.manual, rec.any].map(c.idOf)).size, 3, 'three different ids');
        });
        await t.test('metadata: { version: 1, name, type, size, access: public, entity, field, createdAt }', () => {
            const meta = c.metaOf(c.idOf(rec.cover));
            assert.deepStrictEqual(Object.keys(meta).sort(), ['access', 'createdAt', 'entity', 'field', 'name', 'size', 'type', 'version']);
            assert.strictEqual(meta.version, 1);
            assert.strictEqual(meta.name, 'cover.png');
            assert.strictEqual(meta.type, 'image/png');
            assert.strictEqual(meta.size, PNG.length);
            assert.strictEqual(meta.access, 'public', 'a form that is not data-t-access="public"');
            assert.strictEqual(meta.entity, 'books');
            assert.strictEqual(meta.field, 'cover');
            assert.ok(Number.isFinite(Date.parse(meta.createdAt)), meta.createdAt);
            assert.strictEqual(c.metaOf(c.idOf(rec.manual)).field, 'manual');
            assert.strictEqual(c.metaOf(c.idOf(rec.manual)).name, manualName);
        });
        await t.test('the uploads folder is not served directly (_sys is 403)', async () => {
            const r2 = await c.get('/_sys/uploads/' + c.idOf(rec.cover));
            assert.strictEqual(r2.status, 403, '_sys is never readable from outside');
        });
    });
});

test('#107 names: the original name is the last path segment, control characters removed, NFC', async () => {
    await withUploadServer({}, async (c) => {
        const cases = [
            ['dir/sub/photo.png', 'photo.png'],
            ['C:\\fakepath\\pic.png', 'pic.png'],
            ['..\\..\\evil.png', 'evil.png'],
            ['e\u0301.png', '\u00e9.png']
        ];
        for (const [i, [sent, stored]] of cases.entries()) {
            const r = await c.send('gallery', [T('title', 'n' + i), F('photo', PNG, sent, 'image/png')], { rawBody: true, referer: '/gallery.html' });
            accepted(r, sent);
            const last = (await c.records('gallery')).find(x => x.title === 'n' + i);
            assert.strictEqual(last.photo.name, stored, JSON.stringify(sent));
            assert.strictEqual(c.metaOf(c.idOf(last.photo)).name, stored);
        }
        assert.ok(c.ls().every(n => /^(?:[A-Za-z0-9_-]{22})(?:\.json)?$/.test(n)), 'only random ids on disk: ' + c.ls().join(', '));
    });
});

// ---------------------------------------------------------------------------------------------
// Serving
// ---------------------------------------------------------------------------------------------
test('#107 serving: image types inline; PDF, SVG and everything else as a download; the safety headers on every response', async (t) => {
    await withUploadServer({}, async (c) => {
        const manualName = '見積書 v2.pdf';
        const manualBytes = pdf(MARK_BODY);
        accepted(await c.send('books', book([F('manual', manualBytes, manualName, 'application/pdf'), F('any', SVG, 'logo.svg', 'image/svg+xml')]), { referer: '/books.html' }));
        const [rec] = await c.records('books');
        const safety = (r, label) => {
            assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
            assert.strictEqual(r.headers.get('content-security-policy'), "default-src 'none'; sandbox", `${label}: CSP`);
            const cc = tokens(r.headers.get('cache-control'));
            assert.ok(cc.includes('no-cache') && !cc.includes('no-store') && !cc.includes('private'), `${label}: Cache-Control of a public file is no-cache (${cc})`);
        };

        await t.test('PNG: 200, Content-Type image/png, not an attachment, exact bytes and length', async () => {
            const r = await c.get(rec.cover.url);
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^image\/png(?:;|$)/);
            assert.ok(!/attachment/i.test(r.headers.get('content-disposition') || ''), 'shown inline');
            safety(r, 'png');
            assert.deepStrictEqual(Buffer.from(await r.arrayBuffer()), PNG);
        });
        await t.test('PDF: application/octet-stream and an attachment with filename and filename*', async () => {
            const r = await c.get(rec.manual.url);
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^application\/octet-stream(?:;|$)/, 'a PDF is not served as a PDF');
            const cd = r.headers.get('content-disposition');
            assert.match(cd, /^attachment; filename="[^"\\\r\n]*"; filename\*=UTF-8''[^;\s]+$/, cd);
            const fallback = cd.match(/filename="([^"]*)"/)[1];
            assert.match(fallback, /^[\x20-\x7e]+$/, 'the fallback is ASCII');
            const star = cd.split("filename*=UTF-8''")[1];
            assert.strictEqual(star, '%E8%A6%8B%E7%A9%8D%E6%9B%B8%20v2.pdf');
            assert.strictEqual(decodeURIComponent(star), manualName);
            safety(r, 'pdf');
            assert.deepStrictEqual(Buffer.from(await r.arrayBuffer()), manualBytes);
        });
        await t.test('SVG: never an image: application/octet-stream, an attachment, nosniff, the CSP', async () => {
            const r = await c.get(rec.any.url);
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^application\/octet-stream(?:;|$)/);
            assert.ok(!/svg|html/i.test(r.headers.get('content-type')));
            assert.strictEqual(r.headers.get('content-disposition'), `attachment; filename="logo.svg"; filename*=UTF-8''logo.svg`);
            safety(r, 'svg');
            assert.deepStrictEqual(Buffer.from(await r.arrayBuffer()), SVG);
        });
        await t.test('HEAD answers with the same headers and no body', async () => {
            for (const f of [rec.cover, rec.manual]) {
                const g = await c.get(f.url);
                const h = await c.get(f.url, {}, 'HEAD');
                assert.strictEqual(h.status, 200);
                for (const name of ['content-type', 'content-disposition', 'x-content-type-options', 'content-security-policy', 'cache-control']) {
                    assert.strictEqual(h.headers.get(name), g.headers.get(name), name);
                }
                assert.strictEqual((await h.arrayBuffer()).byteLength, 0);
                await g.arrayBuffer();
            }
        });
        await t.test('a name with a quote or a backslash never breaks the header (the ASCII fallback is cleaned, filename* is encoded)', async () => {
            // FormData writes " as %22; the hand-made body writes the escaped quote a browser of the old kind sends
            const sends = [
                [[F('any', TEXT, 'x"y\\z.txt', 'text/plain')], false],
                [[F('any', TEXT, 'a\\"b.txt', 'text/plain')], true]
            ];
            for (const [parts, rawBody] of sends) {
                accepted(await c.send('books', book(parts, { title: 'quote' }), { rawBody, referer: '/books.html' }), 'quoted name');
            }
            const quoted = (await c.records('books')).filter(x => x.title === 'quote');
            assert.strictEqual(quoted.length, 2);
            for (const rec2 of quoted) {
                const resp = await c.get(rec2.any.url);
                assert.strictEqual(resp.status, 200);
                const cd = resp.headers.get('content-disposition');
                assert.match(cd, /^attachment; filename="[^"\\\r\n]*"; filename\*=UTF-8''[^\s;"\\]+$/, cd);
                await resp.arrayBuffer();
            }
        });
    });
});

test('#107 serving: JPEG, GIF and WebP are served as images, whatever type the sender claimed', async () => {
    await withUploadServer({}, async (c) => {
        const table = [['a.jpg', JPEG, 'image/jpeg'], ['a.gif', GIF, 'image/gif'], ['a.webp', WEBP, 'image/webp']];
        for (const [name, bytes, type] of table) {
            const r = await c.send('gallery', [T('title', name), F('photo', bytes, name, 'application/x-lie')], { rawBody: true, referer: '/gallery.html' });
            accepted(r, name);
            const rec = (await c.records('gallery')).find(x => x.title === name);
            assert.strictEqual(rec.photo.type, type, name);
            const got = await c.get(rec.photo.url);
            assert.strictEqual(got.status, 200, name);
            assert.match(got.headers.get('content-type'), new RegExp('^' + type.replace('/', '\\/') + '(?:;|$)'), name);
            assert.strictEqual(got.headers.get('x-content-type-options'), 'nosniff');
            await got.arrayBuffer();
        }
    });
});

test('#107 serving: unknown ids, bad ids and the metadata files are never served', async () => {
    await withUploadServer({}, async (c) => {
        accepted(await c.send('books', book(), { referer: '/books.html' }));
        const [rec] = await c.records('books');
        const id = c.idOf(rec.cover);
        const missing = await c.get('/_sys/files/' + 'A'.repeat(22));
        assert.strictEqual(missing.status, 404, 'a valid id that does not exist');
        await missing.arrayBuffer();
        for (const bad of ['short', 'A'.repeat(21), 'A'.repeat(23), 'x.y', id + '.json', id + '.tmp']) {
            const r = await c.get('/_sys/files/' + bad);
            assert.ok([403, 404].includes(r.status), `${bad}: ${r.status}`);
            assert.notStrictEqual(r.status, 200);
            await r.arrayBuffer();
        }
        const meta = await c.get(`/_sys/files/${id}.json`);
        assert.ok(meta.status === 404 || meta.status === 403, 'the metadata is not served');
        assert.ok(!(await meta.text()).includes('"entity"'), 'no metadata in the answer');
        for (const probe of ['/_sys/files/..%2F..%2Fsettings.json', '/_sys/files/..%2Fsettings.json', '/_sys/files/%2e%2e%2fsettings.json', '/_sys/files/', '/_sys/files']) {
            const r = await c.get(probe);
            assert.ok(r.status >= 400 && r.status < 500, `${probe}: ${r.status}`);
            assert.ok(!(await r.text()).includes('"version"'), `${probe}: no settings file`);
        }
        // the route is read-only
        const post = await c.raw(c.base + rec.cover.url, { method: 'POST', headers: { Origin: c.base } });
        assert.ok(post.status >= 400, `POST ${post.status}`);
        await post.arrayBuffer();
        const del = await c.raw(c.base + rec.cover.url, { method: 'DELETE', headers: { Origin: c.base } });
        assert.ok(del.status >= 400, `DELETE ${del.status}`);
        await del.arrayBuffer();
        assert.strictEqual((await c.get(rec.cover.url)).status, 200, 'the file is still there');
    });
});

// ---------------------------------------------------------------------------------------------
// Validation: required, accept, size, count, enctype, JSON
// ---------------------------------------------------------------------------------------------
test('#107 validation: a missing or empty required file is refused in the language of the form page', async (t) => {
    await withUploadServer({}, async (c) => {
        const base0 = await c.records('books');
        await t.test('no file part at all (ja)', async () => {
            const r = await refusal(await c.send('books', [T('title', 'T'), REDIRECT], { referer: '/books.html' }), 'no file');
            assert.strictEqual(r.error, MSG.ja.required);
            if (r.errors) assert.strictEqual(r.errors.cover, MSG.ja.required);
        });
        await t.test('an empty file part (no file chosen: filename="" and no bytes) means "no file"', async () => {
            const r = await refusal(await c.send('books', [T('title', 'T'), REDIRECT, F('cover', Buffer.alloc(0), '', 'application/octet-stream')], { rawBody: true, referer: '/books.html' }), 'empty part');
            assert.strictEqual(r.error, MSG.ja.required);
        });
        await t.test('English page (en): "Please choose Cover."', async () => {
            const r = await refusal(await c.send('books', [T('title', 'T'), REDIRECT], { referer: '/books-en.html' }), 'en');
            assert.strictEqual(r.error, MSG.en.required);
            if (r.errors) assert.strictEqual(r.errors.cover, MSG.en.required);
        });
        assert.deepStrictEqual(await c.records('books'), base0, 'nothing was saved');
        await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
    });
});

test('#107 validation: accept is checked against the content and the extension; a renamed file does not get through', async (t) => {
    await withUploadServer({}, async (c) => {
        const cases = [
            ['text renamed .png (accept image/*)', [F('cover', TEXT, 'fake.png', 'image/png')], MSG.ja.type],
            ['SVG renamed .png', [F('cover', SVG, 'fake.png', 'image/png')], MSG.ja.type],
            ['HTML renamed .png', [F('cover', H.HTML, 'fake.png', 'image/png')], MSG.ja.type],
            ['SVG with its own name', [F('cover', SVG, 'logo.svg', 'image/svg+xml')], MSG.ja.type],
            ['a PDF in an image field', [F('cover', pdf(), 'doc.pdf', 'application/pdf')], MSG.ja.type],
            ['a PNG in the .pdf field', [F('cover', PNG, 'c.png', 'image/png'), F('manual', PNG, 'manual.pdf', 'application/pdf')], MSG.ja.manualType],
            ['text named .pdf in the .pdf field', [F('cover', PNG, 'c.png', 'image/png'), F('manual', TEXT, 'manual.pdf', 'application/pdf')], MSG.ja.manualType],
            ['a real PDF named .txt in the .pdf field (the extension counts too)', [F('cover', PNG, 'c.png', 'image/png'), F('manual', pdf(), 'manual.txt', 'application/pdf')], MSG.ja.manualType]
        ];
        for (const [label, parts, expected] of cases) {
            await t.test(label, async () => {
                const before = await c.records('books');
                const bytesBefore = c.ls();
                const body = [T('title', 'T'), REDIRECT, ...parts];
                const r = await refusal(await c.send('books', body, { referer: '/books.html' }), label);
                assert.strictEqual(r.error, expected);
                assert.deepStrictEqual(await c.records('books'), before, 'nothing was saved');
                await c.eventually(() => assert.deepStrictEqual(c.ls(), bytesBefore));
            });
        }
        await t.test('two errors: both fields are named, in the order of the form', async () => {
            const r = await refusal(await c.send('books', [T('title', 'T'), REDIRECT, F('cover', TEXT, 'x.png', 'image/png'), F('manual', TEXT, 'x.pdf', 'application/pdf')], { referer: '/books.html' }));
            assert.strictEqual(r.error, MSG.ja.type + MSG.ja.manualType);
            if (r.errors) { assert.strictEqual(r.errors.cover, MSG.ja.type); assert.strictEqual(r.errors.manual, MSG.ja.manualType); }
        });
        await t.test('English message', async () => {
            const r = await refusal(await c.send('books', [T('title', 'T'), REDIRECT, F('cover', TEXT, 'x.png', 'image/png')], { referer: '/books-en.html' }));
            assert.strictEqual(r.error, MSG.en.type);
        });
        await t.test('a field error and a file error together (title too long, wrong type)', async () => {
            const r = await refusal(await c.send('books', [T('title', 'あ'.repeat(21)), REDIRECT, F('cover', TEXT, 'x.png', 'image/png')], { referer: '/books.html' }));
            assert.ok(r.error.includes(MSG.ja.type), r.error);
            assert.ok(r.error.includes('書名は20文字以内で入力してください。'), r.error);
        });
        await t.test('the matching files are accepted: an image of any kind in image/*, a PDF in .pdf, anything where there is no accept', async () => {
            const r = await c.send('books', [T('title', 'ok'), REDIRECT, F('cover', JPEG, 'c.jpg', 'image/jpeg'), F('manual', pdf(), 'm.pdf', 'application/pdf'), F('any', TEXT, 'whatever.xyz', 'text/plain')], { referer: '/books.html' });
            accepted(r, 'matching files');
            const rec = (await c.records('books')).find(x => x.title === 'ok');
            assert.deepStrictEqual([rec.cover.type, rec.manual.type, rec.any.type], ['image/jpeg', 'application/pdf', 'application/octet-stream']);
        });
    });
});

test('#107 validation: size limit per file from uploadMaxMB (Studio setting, default 5)', async (t) => {
    await t.test('uploadMaxMB 1: a 1.2 MB image is refused (ja and en), a 200 KB image passes; nothing is left', async () => {
        await withUploadServer({ settings: { uploadMaxMB: 1 } }, async (c) => {
            const big = bigPng(1200000);
            const before = c.ls();
            const ja = await refusal(await c.send('books', book([], { cover: F('cover', big, `${MARK_NAME}-big.png`, 'image/png') }), { referer: '/books.html' }), 'big ja');
            assert.strictEqual(ja.error, MSG.ja.size(1));
            const en = await refusal(await c.send('books', book([], { cover: F('cover', big, 'big.png', 'image/png') }), { referer: '/books-en.html' }), 'big en');
            assert.strictEqual(en.error, MSG.en.size(1));
            assert.deepStrictEqual(await c.records('books'), [], 'nothing saved');
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
            const ok = await c.send('books', book([], { cover: F('cover', bigPng(200000), 'ok.png', 'image/png') }), { referer: '/books.html' });
            accepted(ok, '200 KB');
            const [rec] = await c.records('books');
            assert.strictEqual(rec.cover.size, 200000);
            assert.strictEqual(fs.statSync(path.join(c.uploadsDir, c.idOf(rec.cover))).size, 200000);
        });
    });
    await t.test('the limit applies to every file of the send, not to their total', async () => {
        await withUploadServer({ settings: { uploadMaxMB: 1 } }, async (c) => {
            const r = await c.send('books', book([F('manual', bigPdf(700000), 'm.pdf', 'application/pdf'), F('any', Buffer.alloc(700000, 0x41), 'a.bin', 'application/octet-stream')], { cover: F('cover', bigPng(700000), 'c.png', 'image/png') }), { referer: '/books.html' });
            accepted(r, '3 x 700 KB under a 1 MB limit');
            const [rec] = await c.records('books');
            assert.deepStrictEqual([rec.cover.size, rec.manual.size, rec.any.size], [700000, 700000, 700000]);
        });
    });
    await t.test('default 5 MB: 1.2 MB passes, 5.3 MB is refused', async () => {
        await withUploadServer({}, async (c) => {
            accepted(await c.send('books', book([], { cover: F('cover', bigPng(1200000), 'c.png', 'image/png') }), { referer: '/books.html' }), '1.2 MB');
            const before = c.ls();
            const r = await refusal(await c.send('books', book([], { cover: F('cover', bigPng(5300000), 'c.png', 'image/png') }), { referer: '/books-en.html' }), '5.3 MB');
            assert.strictEqual(r.error, MSG.en.size(5));
            assert.strictEqual((await c.records('books')).length, 1);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
    });
    await t.test('a size error of a non-required file also refuses the whole send', async () => {
        await withUploadServer({ settings: { uploadMaxMB: 1 } }, async (c) => {
            const r = await refusal(await c.send('books', book([F('manual', bigPdf(1200000), 'm.pdf', 'application/pdf')]), { referer: '/books.html' }));
            assert.strictEqual(r.error, '取扱説明書は1 MB 以下にしてください。');
            assert.deepStrictEqual(await c.records('books'), []);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
});

test('#107 validation: one send carries at most 5 files', async (t) => {
    await withUploadServer({}, async (c) => {
        const f = (n, bytes = TEXT) => F(n, bytes, `${n}.txt`, 'text/plain');
        await t.test('5 files are saved', async () => {
            const r = await c.send('bundle', [T('title', 'five'), REDIRECT, f('f1'), f('f2'), f('f3'), f('f4'), f('f5')], { referer: '/bundle.html' });
            accepted(r, '5 files');
            const [rec] = await c.records('bundle');
            for (const n of ['f1', 'f2', 'f3', 'f4', 'f5']) assert.match(rec[n].url, URL_RE, n);
            assert.strictEqual(c.ls().length, 10);
        });
        const before = c.ls();
        await t.test('6 files refuse the whole send: ja and en, nothing saved, nothing left', async () => {
            const parts = [T('title', 'six'), REDIRECT, f('f1'), f('f2'), f('f3'), f('f4'), f('f5'), f('f6')];
            const ja = await refusal(await c.send('bundle', parts, { referer: '/bundle.html' }), 'six ja');
            assert.strictEqual(ja.error, MSG.ja.five);
            const en = await refusal(await c.send('bundle', parts, { referer: '/bundle-en.html' }), 'six en');
            assert.strictEqual(en.error, MSG.en.five);
            assert.strictEqual((await c.records('bundle')).length, 1, 'only the first send exists');
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
        await t.test('empty parts do not count: 5 files and an empty sixth part are fine', async () => {
            const r = await c.send('bundle', [T('title', 'five+empty'), REDIRECT, f('f1'), f('f2'), f('f3'), f('f4'), f('f5'), F('f6', Buffer.alloc(0), '', 'application/octet-stream')], { rawBody: true, referer: '/bundle.html' });
            accepted(r, 'an empty sixth part');
            const rec = (await c.records('bundle')).find(x => x.title === 'five+empty');
            assert.ok(rec, 'saved');
            for (const n of ['f1', 'f2', 'f3', 'f4', 'f5']) assert.match(rec[n].url, URL_RE, n);
            assert.ok(!('f6' in rec), 'the empty part is "no file"');
        });
    });
});

test('#107 validation: an urlencoded send of a file field is refused (no enctype), a JSON send ignores file fields', async (t) => {
    await withUploadServer({}, async (c) => {
        await t.test('a browser without enctype sends the file name: refused, in ja and en, nothing saved', async () => {
            const ja = await refusal(await c.sendForm('books', { title: 'T', cover: 'photo.png', 'data-t-redirect': '/done.html' }, { referer: '/books.html' }), 'ja');
            assert.strictEqual(ja.error, MSG.ja.multipart);
            const en = await refusal(await c.sendForm('books', { title: 'T', cover: 'photo.png', 'data-t-redirect': '/done.html' }, { referer: '/books-en.html' }), 'en');
            assert.strictEqual(en.error, MSG.en.multipart);
            assert.deepStrictEqual(await c.records('books'), []);
        });
        await t.test('an empty string (no file chosen) is refused as well, and so is a non-required file field', async () => {
            const a = await refusal(await c.sendForm('books', { title: 'T', cover: '', 'data-t-redirect': '/done.html' }, { referer: '/books.html' }), 'empty cover');
            assert.strictEqual(a.error, MSG.ja.multipart);
            const b = await refusal(await c.sendForm('gallery', { title: 'T', photo: '', 'data-t-redirect': '/done.html' }, { referer: '/gallery.html' }), 'empty photo');
            assert.strictEqual(b.error, MSG.en.multipart);
            assert.deepStrictEqual(await c.records('gallery'), []);
        });
        await t.test('the browser-like HTML flow: 303 back to the form with the message, the input kept', async () => {
            const r = await c.sendForm('books', { title: 'KEEP-ME', cover: 'photo.png', 'data-t-redirect': '/done.html' }, { referer: '/books.html', accept: 'text/html' });
            assert.strictEqual(r.status, 303);
            assert.ok((r.headers.get('location') || '').startsWith('/books.html?error='), r.headers.get('location'));
            assert.strictEqual(new URL(r.headers.get('location'), 'http://x').searchParams.get('error'), MSG.ja.multipart);
        });
        await t.test('without a file key at all the usual rule applies (required)', async () => {
            const r = await refusal(await c.sendForm('books', { title: 'T', 'data-t-redirect': '/done.html' }, { referer: '/books.html' }));
            assert.strictEqual(r.error, MSG.ja.required);
        });
        await t.test('JSON: the file field is deleted before validation (required still applies on a create)', async () => {
            const r = await refusal(await c.raw(`${c.base}/_sys/data/books.json`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base, Referer: c.base + '/books.html' },
                body: JSON.stringify({ title: 'T', cover: 'photo.png', 'data-t-redirect': '/done.html' })
            }), 'json');
            assert.strictEqual(r.error, MSG.ja.required, 'the value "photo.png" does not satisfy required');
        });
        await t.test('JSON: a create of an optional file field saves without the key, whatever was sent', async () => {
            const json = (method, qs, body) => c.raw(`${c.base}/_sys/data/gallery.json${qs}`, {
                method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base }, body: JSON.stringify(body)
            });
            accepted(await json('POST', '', { title: 'j1', photo: 'x.png' }));
            accepted(await json('POST', '', { title: 'j2', photo: { url: '/_sys/files/' + 'A'.repeat(22), name: 'forged', size: 1, type: 'image/png' } }));
            for (const title of ['j1', 'j2']) {
                const rec = (await c.records('gallery')).find(x => x.title === title);
                assert.ok(rec, title);
                assert.ok(!('photo' in rec), `${title}: no photo key was saved: ${JSON.stringify(rec.photo)}`);
            }
        });
    });
});

test('#107 validation: forged file values and shapes never become a file reference (a record cannot point at another record\'s file)', async () => {
    await withUploadServer({}, async (c) => {
        accepted(await c.send('gallery', [T('title', 'victim'), F('photo', PNG, 'victim.png', 'image/png')], { referer: '/gallery.html' }));
        const victim = (await c.records('gallery'))[0];
        const victimUrl = victim.photo.url;
        const json = (method, qs, body) => c.raw(`${c.base}/_sys/data/gallery.json${qs}`, {
            method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base }, body: JSON.stringify(body)
        });
        accepted(await json('POST', '', { title: 'forger', photo: victim.photo }));
        const forger = (await c.records('gallery')).find(x => x.title === 'forger');
        assert.ok(!('photo' in forger), 'a JSON create cannot reference the victim file');
        accepted(await json('PUT', `?id=${forger.id}`, { photo: victim.photo }));
        assert.ok(!('photo' in (await c.records('gallery', { id: forger.id }))[0]), 'nor can a JSON update');
        // a text part with a file field's name in a multipart send: refused or ignored, but never stored as a reference
        const r = await c.send('gallery', [T('title', 'text-part'), T('photo', JSON.stringify(victim.photo)), REDIRECT], { referer: '/gallery.html' });
        assert.ok(r.status >= 200 && r.status < 600);
        await r.arrayBuffer();
        for (const rec of await c.records('gallery')) {
            if (rec.id === victim.id) continue;
            assert.ok(!rec.photo || (typeof rec.photo === 'object' && rec.photo.url !== victimUrl), `${rec.title}: ${JSON.stringify(rec.photo)}`);
        }
        // deleting the others never deletes the victim's file
        for (const title of ['forger', 'text-part']) {
            const d = await c.raw(`${c.base}/_sys/data/gallery.json?title=${title}&_method=DELETE`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: c.base }, body: 'data-t-redirect=/done.html' });
            await d.arrayBuffer();
        }
        const still = await c.get(victimUrl);
        assert.strictEqual(still.status, 200, 'the victim file is still served');
        await still.arrayBuffer();
    });
});

test('#107 validation: broken multipart bodies are refused cleanly and leave nothing', async (t) => {
    await withUploadServer({}, async (c) => {
        accepted(await c.send('gallery', [T('title', 'first'), F('photo', PNG, 'p.png', 'image/png')], { referer: '/gallery.html' }));
        const before = c.ls();
        const records0 = await c.records('gallery');
        await t.test('a body without the closing boundary', async () => {
            const r = await c.send('gallery', [T('title', 'cut'), F('photo', PNG, 'p.png', 'image/png')], { rawBody: true, close: false, referer: '/gallery.html' });
            await r.arrayBuffer();
            assert.ok(r.status >= 300, `status ${r.status}`);
            assert.deepStrictEqual(await c.records('gallery'), records0, 'nothing saved');
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
        await t.test('a multipart Content-Type without a boundary', async () => {
            const r = await c.raw(`${c.base}/_sys/data/gallery.json`, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data', Origin: c.base, Accept: 'application/json' }, body: 'garbage' });
            await r.arrayBuffer();
            assert.ok(r.status >= 400, `status ${r.status}`);
            assert.deepStrictEqual(await c.records('gallery'), records0);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
        await t.test('the server still works afterwards', async () => {
            accepted(await c.send('gallery', [T('title', 'second'), F('photo', JPEG, 'p.jpg', 'image/jpeg')], { referer: '/gallery.html' }));
            assert.strictEqual((await c.records('gallery')).length, 2);
        });
    });
});

test('#107 validation: a client that goes away in the middle of a file leaves no temp file', async () => {
    await withUploadServer({}, async (c) => {
        accepted(await c.send('gallery', [T('title', 'first'), F('photo', PNG, 'p.png', 'image/png')], { referer: '/gallery.html' }));
        const before = c.ls();
        const b = '----abortboundary';
        const head = `POST /_sys/data/gallery.json HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\nOrigin: ${c.base}\r\nAccept: application/json\r\nContent-Type: multipart/form-data; boundary=${b}\r\nContent-Length: 9000000\r\nConnection: close\r\n\r\n`;
        const start = `--${b}\r\nContent-Disposition: form-data; name="title"\r\n\r\nabort\r\n--${b}\r\nContent-Disposition: form-data; name="photo"; filename="${MARK_NAME}.png"\r\nContent-Type: image/png\r\n\r\n`;
        await new Promise((resolve, reject) => {
            const sock = net.connect(c.port, '127.0.0.1', () => {
                sock.write(head + start);
                sock.write(PNG);
                sock.write(Buffer.alloc(300000, 0x20));
                setTimeout(() => { sock.destroy(); resolve(); }, 400);
            });
            sock.on('error', () => { /* reset by the server is fine */ });
            sock.on('close', resolve);
            setTimeout(() => reject(new Error('socket timeout')), 5000).unref();
        });
        await c.eventually(() => assert.deepStrictEqual(c.ls(), before), 3000);
        assert.strictEqual((await c.records('gallery')).length, 1, 'no record was saved');
        assert.ok(!c.logs.some(l => l.includes(MARK_NAME)), 'no file name in the logs');
    });
});

// ---------------------------------------------------------------------------------------------
// #120: back to the form, the flash keeps the non-file values and never a file value
// ---------------------------------------------------------------------------------------------
test('#107 #120: a refused send goes back to the form with its text input and per-field errors, but without any file', async () => {
    await withUploadServer({}, async (c) => {
        const r = await c.send('books', [
            T('title', 'KEEP-TITLE-ja'), T('note', 'note-1'), REDIRECT,
            F('cover', Buffer.concat([TEXT, Buffer.from('FILEBYTES-MARK-77')]), 'fake-FILENAME-MARK.png', 'image/png'),
            F('manual', pdf('FILEBYTES-PDF-MARK-78'), 'good-FILENAME-PDF.pdf', 'application/pdf')
        ], { referer: '/books.html', accept: 'text/html,application/xhtml+xml' });
        assert.strictEqual(r.status, 303, 'a browser goes back to the form');
        const location = r.headers.get('location');
        assert.ok(location.startsWith('/books.html?error='), location);
        assert.strictEqual(new URL(location, 'http://x').searchParams.get('error'), MSG.ja.type);
        const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(x => /^bracify_flash=/.test(x));
        assert.ok(cookie, 'the flash cookie');
        const id = cookie.split(';')[0].slice('bracify_flash='.length);
        const res = await c.get(location, { Cookie: 'bracify_flash=' + id });
        const html = await res.text();
        const state = stateOf(html);
        assert.strictEqual(state.sys.__flash.values.title, 'KEEP-TITLE-ja', 'the text input is kept');
        assert.strictEqual(state.sys.__flash.values.note, 'note-1');
        for (const name of ['cover', 'manual', 'any']) assert.ok(!(name in state.sys.__flash.values), `${name} is never kept`);
        assert.strictEqual(state.sys.errors.cover, MSG.ja.type, 'the message of the field');
        const doc = new JSDOM(html).window.document;
        assert.strictEqual(doc.querySelector('.e-cover').textContent.trim(), MSG.ja.type);
        assert.strictEqual(doc.querySelector('#f-title').value, 'KEEP-TITLE-ja');
        for (const secret of ['FILEBYTES', 'FILENAME-MARK', 'FILENAME-PDF']) assert.ok(!html.includes(secret) && !JSON.stringify(state).includes(secret), `${secret} is nowhere in the page or its state`);
        assert.deepStrictEqual(await c.records('books'), []);
        await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
    });
});

// ---------------------------------------------------------------------------------------------
// Updates and deletes
// ---------------------------------------------------------------------------------------------
async function makePhoto(c, title, bytes = PNG, name = 'p.png', type = 'image/png') {
    accepted(await c.send('gallery', [T('title', title), REDIRECT, F('photo', bytes, name, type)], { referer: '/gallery.html' }), `create ${title}`);
    return (await c.records('gallery')).find(x => x.title === title);
}

test('#107 update: PUT with a new file replaces the old one, which is deleted; PUT without a file keeps it', async (t) => {
    await withUploadServer({}, async (c) => {
        const a = await makePhoto(c, 'old', PNG, 'old.png');
        const oldId = c.idOf(a.photo);

        await t.test('PUT without choosing a file (an empty file part) keeps the current file', async () => {
            const r = await c.send('gallery', [T('id', a.id), T('title', 'renamed'), REDIRECT, F('photo', Buffer.alloc(0), '', 'application/octet-stream')], { qs: '?_method=PUT', rawBody: true, referer: '/gallery-edit.html' });
            accepted(r, 'put empty part');
            const [rec] = await c.records('gallery', { id: a.id });
            assert.strictEqual(rec.title, 'renamed');
            assert.deepStrictEqual(rec.photo, a.photo, 'the same value');
            assert.deepStrictEqual(c.ls(), [oldId, oldId + '.json'].sort());
            const still = await c.get(a.photo.url);
            assert.strictEqual(still.status, 200);
            await still.arrayBuffer();
        });
        await t.test('PUT without any file part keeps it too', async () => {
            const r = await c.send('gallery', [T('id', a.id), T('title', 'renamed2'), REDIRECT], { qs: '?_method=PUT', referer: '/gallery-edit.html' });
            accepted(r, 'put no part');
            const [rec] = await c.records('gallery', { id: a.id });
            assert.strictEqual(rec.title, 'renamed2');
            assert.deepStrictEqual(rec.photo, a.photo);
            assert.strictEqual(c.ls().length, 2);
        });
        await t.test('PUT with a file that is not accepted is refused: nothing changes, nothing new on disk', async () => {
            const r = await refusal(await c.send('gallery', [T('id', a.id), T('title', 'never'), F('photo', TEXT, 'fake.png', 'image/png')], { qs: '?_method=PUT', referer: '/gallery-edit.html' }), 'bad put');
            assert.strictEqual(r.error, 'Photo is not an allowed file type.');
            const [rec] = await c.records('gallery', { id: a.id });
            assert.strictEqual(rec.title, 'renamed2');
            assert.deepStrictEqual(rec.photo, a.photo);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), [oldId, oldId + '.json'].sort()));
        });
        await t.test('PUT with a new file: new value, new file served, the old one deleted (content and metadata)', async () => {
            const r = await c.send('gallery', [T('id', a.id), T('title', 'new'), REDIRECT, F('photo', JPEG, 'new.jpg', 'image/jpeg')], { qs: '?_method=PUT', referer: '/gallery-edit.html' });
            accepted(r, 'put new file');
            const [rec] = await c.records('gallery', { id: a.id });
            assert.strictEqual(rec.title, 'new');
            assert.notStrictEqual(rec.photo.url, a.photo.url, 'a different id');
            assert.strictEqual(rec.photo.name, 'new.jpg');
            assert.strictEqual(rec.photo.type, 'image/jpeg');
            const newId = c.idOf(rec.photo);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), [newId, newId + '.json'].sort(), 'only the new pair is left'));
            const gone = await c.get(a.photo.url);
            assert.strictEqual(gone.status, 404, 'the old file is no longer served');
            await gone.arrayBuffer();
            const fresh = await c.get(rec.photo.url);
            assert.strictEqual(fresh.status, 200);
            assert.match(fresh.headers.get('content-type'), /^image\/jpeg/);
            await fresh.arrayBuffer();
        });
        await t.test('a real PUT request (not POST ?_method=PUT) works the same', async () => {
            const [before] = await c.records('gallery', { id: a.id });
            const r = await c.send('gallery', [T('id', a.id), REDIRECT, F('photo', GIF, 'g.gif', 'image/gif')], { method: 'PUT', referer: '/gallery-edit.html' });
            accepted(r, 'PUT');
            const [rec] = await c.records('gallery', { id: a.id });
            assert.strictEqual(rec.photo.type, 'image/gif');
            assert.strictEqual(rec.title, 'new', 'the other fields are kept (partial update)');
            const gone = await c.get(before.photo.url);
            assert.strictEqual(gone.status, 404);
            await gone.arrayBuffer();
            assert.strictEqual(c.ls().length, 2);
        });
    });
});

test('#107 update: a record that had no file gets one; a stored value that is not a file reference is ignored', async () => {
    const outside = 'SENTINEL-OUTSIDE';
    await withUploadServer({
        seed: { gallery: [
            { id: 'plain', title: 'plain' },
            { id: 'legacy1', title: 'legacy1', photo: { url: '/_sys/files/../../settings.json', name: 'x', size: 1, type: 'image/png' } },
            { id: 'legacy2', title: 'legacy2', photo: '/_sys/files/' + 'B'.repeat(22) },
            { id: 'legacy3', title: 'legacy3', photo: { url: '../../index.html' } },
            { id: 'legacy4', title: 'legacy4', photo: { url: '/_sys/files/' + 'C'.repeat(22) } }
        ] }
    }, async (c) => {
        fs.writeFileSync(path.join(c.dir, '_sys', 'sentinel.txt'), outside);
        const keep = [path.join(c.dir, 'index.html'), path.join(c.dir, '_sys', 'settings.json'), path.join(c.dir, '_sys', 'sentinel.txt')];
        const r = await c.send('gallery', [T('id', 'plain'), REDIRECT, F('photo', PNG, 'first.png', 'image/png')], { qs: '?_method=PUT', referer: '/gallery-edit.html' });
        accepted(r, 'first file');
        const [plain] = await c.records('gallery', { id: 'plain' });
        assert.match(plain.photo.url, URL_RE);
        for (const id of ['legacy1', 'legacy2', 'legacy3', 'legacy4']) {
            accepted(await c.send('gallery', [T('id', id), REDIRECT, F('photo', JPEG, `${id}.jpg`, 'image/jpeg')], { qs: '?_method=PUT', referer: '/gallery-edit.html' }), `replace ${id}`);
            const [rec] = await c.records('gallery', { id });
            assert.match(rec.photo.url, URL_RE, id);
        }
        const d = await c.raw(`${c.base}/_sys/data/gallery.json?title=legacy1&_method=DELETE`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: c.base }, body: 'data-t-redirect=/done.html' });
        accepted(d, 'delete');
        for (const f of keep) assert.ok(fs.existsSync(f), `${path.basename(f)} is untouched`);
        assert.strictEqual(fs.readFileSync(path.join(c.dir, '_sys', 'sentinel.txt'), 'utf8'), outside);
    });
});

test('#107 delete: deleting a record deletes its files; a refused delete deletes nothing', async (t) => {
    await withUploadServer({}, async (c) => {
        const form = (qs) => c.raw(`${c.base}/_sys/data/books.json${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: c.base, Referer: c.base + '/books-del.html' }, body: 'data-t-redirect=%2Fdone.html' });
        accepted(await c.send('books', book([F('manual', pdf(), 'm.pdf', 'application/pdf'), F('any', TEXT, 'a.txt', 'text/plain')], { title: 'gone' }), { referer: '/books.html' }));
        accepted(await c.send('books', book([], { title: 'stays' }), { referer: '/books.html' }));
        const gone = (await c.records('books')).find(x => x.title === 'gone');
        const stays = (await c.records('books')).find(x => x.title === 'stays');
        assert.strictEqual(c.ls().length, 8);

        await t.test('a delete without a filter is refused and deletes nothing', async () => {
            const r = await form('?_method=DELETE');
            assert.ok(r.status >= 300);
            assert.strictEqual(c.ls().length, 8);
            assert.strictEqual((await c.records('books')).length, 2);
        });
        await t.test('delete by id: all three files of that record go, the other record keeps its file', async () => {
            const r = await form(`?_method=DELETE&id=${gone.id}`);
            accepted(r, 'delete');
            assert.strictEqual((await c.records('books')).length, 1);
            const keepId = c.idOf(stays.cover);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), [keepId, keepId + '.json'].sort()));
            for (const f of [gone.cover, gone.manual, gone.any]) {
                const g = await c.get(f.url);
                assert.strictEqual(g.status, 404, f.url);
                await g.arrayBuffer();
            }
            const ok = await c.get(stays.cover.url);
            assert.strictEqual(ok.status, 200);
            await ok.arrayBuffer();
        });
        await t.test('a delete that matches several records deletes the files of all of them', async () => {
            for (const n of [1, 2, 3]) accepted(await c.send('books', book([], { title: 'bulk' }), { referer: '/books.html' }));
            assert.strictEqual(c.ls().length, 8);
            const r = await form('?_method=DELETE&title=bulk');
            accepted(r, 'bulk delete');
            assert.deepStrictEqual((await c.records('books')).map(x => x.title), ['stays']);
            await c.eventually(() => assert.strictEqual(c.ls().length, 2));
        });
        await t.test('deleting a record that has no file works', async () => {
            await db.save('books', 'nofile', { title: 'x' });
            const r = await form('?_method=DELETE&id=nofile');
            assert.ok(r.status >= 300 && r.status < 400, String(r.status));
            assert.strictEqual(c.ls().length, 2);
        });
    });
});

test('#107 failed saves leave no files: a duplicate id, a refused PUT id, an unauthorised send', async (t) => {
    await t.test('a create with an existing id is refused (409) and its new files are removed, the old record keeps its file', async () => {
        await withUploadServer({}, async (c) => {
            const a = await makePhoto(c, 'dup');
            const before = c.ls();
            const r = await refusal(await c.send('gallery', [T('id', a.id), T('title', 'again'), F('photo', JPEG, 'new.jpg', 'image/jpeg')], { referer: '/gallery.html' }), 'dup id');
            assert.strictEqual(r.error, 'A record with this id already exists.');
            assert.deepStrictEqual((await c.records('gallery', { id: a.id }))[0].photo, a.photo);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
    });
    await t.test('a PUT without an id is refused and removes its files', async () => {
        await withUploadServer({}, async (c) => {
            const r = await refusal(await c.send('gallery', [T('title', 'noid'), F('photo', PNG, 'p.png', 'image/png')], { qs: '?_method=PUT', referer: '/gallery-edit.html' }), 'no id');
            assert.ok(r.error);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
    await t.test('production: an anonymous send to a form that is not public is refused (401) and removes its files', async () => {
        await withUploadServer({ dev: false, password: true }, async (c) => {
            const r = await c.send('books', book([], { title: 'anon' }), { referer: '/books.html' });
            assert.strictEqual(r.status, 401);
            await r.arrayBuffer();
            assert.deepStrictEqual(await c.records('books'), []);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Who can see a file
// ---------------------------------------------------------------------------------------------
test('#107 access (production): a file a visitor sent through a public form is for the administrator only', async (t) => {
    await withUploadServer({ dev: false, password: true }, async (c) => {
        const token = await c.tokenFor('/apply.html');
        const resume = pdf(MARK_BODY);
        const visitor = (extra = []) => [T('name', 'Visitor'), T('data-t-ts', token), REDIRECT, F('resume', resume, '履歴書.pdf', 'application/pdf'), ...extra];
        accepted(await c.send('applications', visitor(), { referer: '/apply.html' }), 'visitor upload');
        const [rec] = await c.records('applications');
        const url = rec.resume.url;
        const id = c.idOf(rec.resume);

        await t.test('the stored value and the metadata (access: admin, decided by the form)', () => {
            assert.match(url, URL_RE);
            assert.strictEqual(c.metaOf(id).access, 'admin');
            assert.strictEqual(c.metaOf(id).entity, 'applications');
            assert.strictEqual(c.metaOf(id).field, 'resume');
        });
        await t.test('anonymous GET and HEAD are 404 and show nothing of the file', async () => {
            const g = await c.get(url);
            assert.strictEqual(g.status, 404);
            const body = await g.text();
            assert.ok(!body.includes(MARK_BODY) && !body.includes('%PDF'));
            assert.ok(!/attachment/i.test(g.headers.get('content-disposition') || ''));
            const h = await c.get(url, {}, 'HEAD');
            assert.strictEqual(h.status, 404);
            await h.arrayBuffer();
        });
        await t.test('a forged or stale session cookie is not the administrator', async () => {
            const g = await c.get(url, { Cookie: 'bracify_session=forged.value.here' });
            assert.strictEqual(g.status, 404);
            await g.arrayBuffer();
        });
        await t.test('the logged-in administrator gets it, with private, no-store and the safety headers', async () => {
            const cookie = await c.login();
            const g = await c.get(url, cookie);
            assert.strictEqual(g.status, 200);
            assert.match(g.headers.get('content-type'), /^application\/octet-stream/);
            assert.match(g.headers.get('content-disposition'), /^attachment; filename="[^"\\\r\n]*"; filename\*=UTF-8''%E5%B1%A5%E6%AD%B4%E6%9B%B8\.pdf$/);
            assert.strictEqual(g.headers.get('x-content-type-options'), 'nosniff');
            assert.strictEqual(g.headers.get('content-security-policy'), "default-src 'none'; sandbox");
            const cc = tokens(g.headers.get('cache-control'));
            assert.ok(cc.includes('private') && cc.includes('no-store'), `Cache-Control ${cc}`);
            assert.deepStrictEqual(Buffer.from(await g.arrayBuffer()), resume);
            const h = await c.get(url, cookie, 'HEAD');
            assert.strictEqual(h.status, 200);
            await h.arrayBuffer();
        });
        await t.test('the administrator who sends through the public form makes a public file (not from a visitor)', async () => {
            const cookie = await c.login();
            accepted(await c.send('applications', [T('name', 'Admin'), T('data-t-ts', token), REDIRECT, F('resume', pdf(), 'admin.pdf', 'application/pdf')], { referer: '/apply.html', headers: cookie }), 'admin via public form');
            const admin = (await c.records('applications')).find(x => x.name === 'Admin');
            assert.strictEqual(c.metaOf(c.idOf(admin.resume)).access, 'public');
            const anon = await c.get(admin.resume.url);
            assert.strictEqual(anon.status, 200, 'anyone can see it');
            assert.deepStrictEqual(tokens(anon.headers.get('cache-control')).filter(x => ['private', 'no-store'].includes(x)), []);
            await anon.arrayBuffer();
        });
        await t.test('the administrator\'s own pages: a file saved through a form that is not public is public', async () => {
            const cookie = await c.login();
            accepted(await c.send('books', book([], { title: 'admin book' }), { referer: '/books.html', headers: cookie }), 'admin book');
            const rec2 = (await c.records('books'))[0];
            assert.strictEqual(c.metaOf(c.idOf(rec2.cover)).access, 'public');
            const anon = await c.get(rec2.cover.url);
            assert.strictEqual(anon.status, 200);
            assert.match(anon.headers.get('content-type'), /^image\/png/);
            await anon.arrayBuffer();
        });
        await t.test('a visitor\'s file stays admin-only whatever else is uploaded afterwards', async () => {
            const g = await c.get(url);
            assert.strictEqual(g.status, 404);
            await g.arrayBuffer();
        });
    });
});

test('#107 access (dev mode): everything is served without login; a warning is logged for an admin-only file, without the file name', async () => {
    await withUploadServer({ dev: true }, async (c) => {
        const token = await c.tokenFor('/apply.html');
        accepted(await c.send('applications', [T('name', 'V'), T('data-t-ts', token), REDIRECT, F('resume', pdf(), `${MARK_NAME}.pdf`, 'application/pdf')], { referer: '/apply.html' }), 'visitor');
        const [rec] = await c.records('applications');
        assert.strictEqual(c.metaOf(c.idOf(rec.resume)).access, 'admin', 'decided by the form, also in dev mode');
        const mark = c.logs.length;
        const g = await c.get(rec.resume.url);
        assert.strictEqual(g.status, 200, 'served without login in dev mode');
        const cc = tokens(g.headers.get('cache-control'));
        assert.ok(cc.includes('private') && cc.includes('no-store'), 'still never cached');
        await g.arrayBuffer();
        const fresh = c.logs.slice(mark);
        assert.ok(fresh.some(l => /\bWARNING\b/.test(l)), 'a warning is logged: ' + fresh.join(' | '));
        assert.ok(!fresh.some(l => l.includes(MARK_NAME)), 'the warning does not name the file');
    });
});

test('#107 access: it is decided by the form, not by being logged in (dev mode without login: a form that is not public makes a public file)', async () => {
    await withUploadServer({ dev: true }, async (c) => {
        accepted(await c.send('gallery', [T('title', 'x'), REDIRECT, F('photo', PNG, 'p.png', 'image/png')], { referer: '/gallery.html' }));
        const [rec] = await c.records('gallery');
        assert.strictEqual(c.metaOf(c.idOf(rec.photo)).access, 'public');
        const g = await c.get(rec.photo.url);
        assert.strictEqual(g.status, 200);
        assert.deepStrictEqual(tokens(g.headers.get('cache-control')).filter(x => ['private', 'no-store'].includes(x)), []);
        await g.arrayBuffer();
    });
});

// ---------------------------------------------------------------------------------------------
// Public multipart sends: #124
// ---------------------------------------------------------------------------------------------
test('#107 #124: a public multipart send is limited by its non-file fields only (32 KB, 100 fields), not by the files', async (t) => {
    await withUploadServer({}, async (c) => {
        const ts = await c.tokenFor('/apply.html');
        const base = (name) => [T('name', name), T('data-t-ts', ts), REDIRECT];
        await t.test('a 1.2 MB file with small fields is accepted (the body is far larger than 32 KB)', async () => {
            const r = await c.send('applications', [...base('Big'), F('resume', bigPdf(1200000), 'big.pdf', 'application/pdf')], { referer: '/apply.html' });
            accepted(r, 'big file');
            const rec = (await c.records('applications')).find(x => x.name === 'Big');
            assert.strictEqual(rec.resume.size, 1200000);
        });
        const before = c.ls();
        const beforeRecords = (await c.records('applications')).length;
        await t.test('more than 32 KB of non-file fields is refused as too large, and its file is removed', async () => {
            const r = await refusal(await c.send('applications', [...base('Long'), T('note', 'x'.repeat(33 * 1024)), F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), 'long note');
            assert.strictEqual(r.error, MSG.ja.big);
            if (!r.errors) assert.ok(true);
            assert.strictEqual((await c.records('applications')).length, beforeRecords);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
        await t.test('more than 100 fields is refused as too large', async () => {
            const many = Array.from({ length: 101 }, (_, i) => T(`extra${i}`, 'v'));
            const r = await refusal(await c.send('applications', [...base('Many'), ...many, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), '101 fields');
            assert.strictEqual(r.error, MSG.ja.big);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
        await t.test('a moderate number of fields and a moderate text are fine', async () => {
            const some = Array.from({ length: 40 }, (_, i) => T(`extra${i}`, 'v'));
            accepted(await c.send('applications', [...base('Some'), T('note', 'y'.repeat(20000)), ...some, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), '40 fields + 20 KB');
        });
    });
});

test('#107 #124: the honeypot, the token, the send limit and the record cap work with multipart, and a refusal leaves no file', async (t) => {
    await t.test('honeypot: a bot gets the answer of a success, nothing is saved and no file is kept', async () => {
        await withUploadServer({}, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            const r = await c.send('applications', [T('name', 'Bot'), T('data-t-ts', ts), T('data-t-hp', 'i am a bot'), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' });
            accepted(r, 'honeypot looks like a success');
            assert.deepStrictEqual(await c.records('applications'), []);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
    await t.test('a missing or forged token is refused with the reload message and keeps no file', async () => {
        await withUploadServer({}, async (c) => {
            const none = await refusal(await c.send('applications', [T('name', 'A'), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), 'no token');
            assert.strictEqual(none.error, MSG.ja.token);
            const forged = await refusal(await c.send('applications', [T('name', 'A'), T('data-t-ts', 'v1.1.forged'), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), 'forged');
            assert.strictEqual(forged.error, MSG.ja.token);
            assert.deepStrictEqual(await c.records('applications'), []);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
    await t.test('a valid token and a file are saved (the token fields are not stored)', async () => {
        await withUploadServer({}, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            accepted(await c.send('applications', [T('name', 'Ok'), T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }));
            const [rec] = await c.records('applications');
            assert.ok(!('data-t-ts' in rec) && !('data-t-redirect' in rec) && !('data-t-hp' in rec), Object.keys(rec).join(','));
            assert.strictEqual(rec.name, 'Ok');
        });
    });
    await t.test('the record cap refuses the next create and removes its file', async () => {
        await withUploadServer({ settings: { publicMaxRecords: 1 } }, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            accepted(await c.send('applications', [T('name', 'One'), T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }));
            const before = c.ls();
            const r = await refusal(await c.send('applications', [T('name', 'Two'), T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'b.pdf', 'application/pdf')], { referer: '/apply.html' }), 'cap');
            assert.strictEqual(r.error, MSG.ja.cap);
            assert.strictEqual((await c.records('applications')).length, 1);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
    });
    await t.test('the send limit refuses the next send and removes its file', async () => {
        await withUploadServer({ settings: { publicPerMinute: 1 } }, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            accepted(await c.send('applications', [T('name', 'One'), T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }));
            const before = c.ls();
            const r = await refusal(await c.send('applications', [T('name', 'Two'), T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'b.pdf', 'application/pdf')], { referer: '/apply.html' }), 'rate');
            assert.strictEqual(r.error, MSG.ja.rate);
            await c.eventually(() => assert.deepStrictEqual(c.ls(), before));
        });
    });
    await t.test('validation of a public send (name is required) refuses it and removes its file', async () => {
        await withUploadServer({}, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            const r = await refusal(await c.send('applications', [T('data-t-ts', ts), REDIRECT, F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' }), 'no name');
            assert.strictEqual(r.error, 'お名前は必須です。');
            await c.eventually(() => assert.deepStrictEqual(c.ls(), []));
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Where the files are, other routes, logs
// ---------------------------------------------------------------------------------------------
test('#107 storage: with a data folder (BRACIFY_DATA_DIR) the files are in <data folder>/uploads, not in the project', async () => {
    await withUploadServer({ dataDir: true }, async (c) => {
        const rec = await makePhoto(c, 'dd');
        const id = c.idOf(rec.photo);
        assert.ok(c.uploadsDir.startsWith(c.dataDir));
        assert.ok(fs.existsSync(path.join(c.dataDir, 'uploads', id)) && fs.existsSync(path.join(c.dataDir, 'uploads', id + '.json')));
        assert.ok(!fs.existsSync(path.join(c.dir, '_sys', 'uploads')) || fs.readdirSync(path.join(c.dir, '_sys', 'uploads')).length === 0, 'nothing in the project');
        const g = await c.get(rec.photo.url);
        assert.strictEqual(g.status, 200);
        await g.arrayBuffer();
    });
});

test('#107 other routes never accept multipart', async () => {
    await withUploadServer({ dev: false, password: true }, async (c) => {
        const form = H.formData([{ name: 'password', value: H.PASSWORD }]);
        const r = await c.raw(`${c.base}/_sys/auth/login`, { method: 'POST', body: form, headers: { Origin: c.base } });
        await r.arrayBuffer();
        const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(x => x.startsWith('bracify_session=') && !/=;/.test(x));
        assert.ok(!cookie, 'a multipart login does not log in');
        assert.deepStrictEqual(c.ls(), []);
        const up = await c.raw(`${c.base}/index.html`, { method: 'POST', body: H.formData([{ name: 'x', file: H.PNG, filename: 'x.png', type: 'image/png' }]), headers: { Origin: c.base } });
        await up.arrayBuffer();
        assert.deepStrictEqual(c.ls(), [], 'no file is stored from another route');
    });
});

test('#107 logs: no file name, no file content and no file value reaches the log, whatever happens to the file', async () => {
    await withUploadServer({ settings: { uploadMaxMB: 1 } }, async (c) => {
        const named = (suffix) => `${MARK_NAME}-${suffix}.png`;
        // a success, a refusal by type, a refusal by size, a refusal by count, a missing file, a PUT replace, a DELETE
        accepted(await c.send('gallery', [T('title', 'l1'), REDIRECT, F('photo', Buffer.concat([PNG, Buffer.from(MARK_BODY)]), named('ok'), 'image/png')], { referer: '/gallery.html' }));
        const rec = (await c.records('gallery'))[0];
        await refusal(await c.send('gallery', [T('title', 'l2'), F('photo', Buffer.from(MARK_BODY + ' not an image'), named('fake'), 'image/png')], { referer: '/gallery.html' }));
        await refusal(await c.send('gallery', [T('title', 'l3'), F('photo', bigPng(1200000), named('big'), 'image/png')], { referer: '/gallery.html' }));
        await refusal(await c.send('bundle', [T('title', 'l4'), ...[1, 2, 3, 4, 5, 6].map(n => F('f' + n, Buffer.from(MARK_BODY), `${MARK_NAME}-${n}.txt`, 'text/plain'))], { referer: '/bundle.html' }));
        await refusal(await c.sendForm('gallery', { title: 'l5', photo: named('urlencoded') }, { referer: '/gallery.html' }));
        const g = await c.get(rec.photo.url); await g.arrayBuffer();
        const miss = await c.get('/_sys/files/' + 'Z'.repeat(22)); await miss.arrayBuffer();
        accepted(await c.send('gallery', [T('id', rec.id), REDIRECT, F('photo', Buffer.concat([JPEG, Buffer.from(MARK_BODY)]), named('replace'), 'image/jpeg')], { qs: '?_method=PUT', referer: '/gallery-edit.html' }));
        const d = await c.raw(`${c.base}/_sys/data/gallery.json?id=${rec.id}&_method=DELETE`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: c.base }, body: 'data-t-redirect=/done.html' });
        await d.arrayBuffer();
        assert.ok(c.logs.length > 0);
        const leaks = c.logs.filter(l => l.includes('SECRETNAME') || l.includes('CONTENTMARK') || l.includes(MARK_NAME) || l.includes(MARK_BODY));
        assert.deepStrictEqual(leaks, [], 'no file name or content in the logs');
    });
});

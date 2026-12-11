'use strict';
// Shared helpers for the file upload tests (#107). Not a test file.
//
// Spec: docs/ja/files.md. Port 0 only, no network. Real magic-byte buffers, multipart sends (global FormData + Blob, or a
// hand-built body for the cases FormData cannot express: an empty file name, a file name with a backslash, broken bodies),
// and a project server (dev or production) with the forms the flow tests post to.
//
// Where the files are: <project>/_sys/uploads/ (or <dataDir>/uploads/ with the `dataDir` option). Each file is `<id>` plus
// `<id>.json`; `.tmp-*` while a send is being read. Nothing but complete pairs may be there once a request is over.

const fs = require('fs');
const os = require('os');
const path = require('path');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const sqlite3 = require('sqlite3').verbose();
const { fetchToken } = require('./protection.cjs');

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const BIG = { publicPerMinute: 100000, publicPerDay: 100000 };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'); // GIF89a
const GIF87 = Buffer.concat([Buffer.from('GIF87a'), Buffer.alloc(10)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), le32(22), Buffer.from('WEBP'), Buffer.from('VP8L'), le32(10), Buffer.alloc(10)]);
const WAV = Buffer.concat([Buffer.from('RIFF'), le32(22), Buffer.from('WAVE'), Buffer.from('fmt '), le32(10), Buffer.alloc(10)]);
const pdf = (mark = '') => Buffer.from(`%PDF-1.4\n% ${mark}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>');
const TEXT = Buffer.from('just some text, not an image\n');
// A valid PNG header followed by padding up to `bytes` bytes (for size limits)
const bigPng = (bytes) => Buffer.concat([PNG, Buffer.alloc(Math.max(0, bytes - PNG.length), 0x20)]);
const bigPdf = (bytes) => { const head = pdf('big'); return Buffer.concat([head, Buffer.alloc(Math.max(0, bytes - head.length), 0x20)]); };

// ---------------------------------------------------------------------------------------------
// Multipart bodies. parts: { name, value } (text) | { name, file: Buffer, filename, type }
// ---------------------------------------------------------------------------------------------
const formData = (parts) => {
    const fd = new FormData();
    for (const p of parts) {
        if (p.file !== undefined) fd.append(p.name, new Blob([p.file], { type: p.type || 'application/octet-stream' }), p.filename);
        else fd.append(p.name, p.value);
    }
    return fd;
};
let boundarySeq = 0;
const rawMultipart = (parts, { close = true } = {}) => {
    const b = `----bracifytest${Date.now().toString(36)}${++boundarySeq}`;
    const chunks = [];
    for (const p of parts) {
        if (p.file !== undefined) {
            chunks.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type || 'application/octet-stream'}\r\n\r\n`, 'utf8'), Buffer.from(p.file), Buffer.from('\r\n'));
        } else chunks.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}\r\n`, 'utf8'));
    }
    if (close) chunks.push(Buffer.from(`--${b}--\r\n`));
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${b}` };
};

// ---------------------------------------------------------------------------------------------
// The project. Forms (all multipart):
//   books        private. POST ja (books.html), POST en (books-en.html), PUT ja (books-edit.html), DELETE ja (books-del.html)
//                title (required, max 20), cover (file, accept image/*, required), manual (file, accept .pdf), any (file), note (max 10)
//                Every form of the entity requires the cover (the schema check is "loosest wins" across the forms of an entity).
//   gallery      private. POST + PUT: title, photo (file, accept image/*, optional)
//   bundle       private. POST ja / en: title and five optional file fields f1..f5
//   applications public (data-t-access="public"). POST ja: name (required), resume (file, accept .pdf), photo (file, accept image/*), note
// ---------------------------------------------------------------------------------------------
const page = (lang, body) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>t</title></head><body>${body}</body></html>`;
const notice = '<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p><p class="e-cover" data-t-if="_sys.errors.cover">{_sys.errors.cover}</p>';
const bookFields = (L) => `<label for="f-title">${L.title}</label><input id="f-title" name="title" required maxlength="20">
<label for="f-cover">${L.cover}</label><input id="f-cover" type="file" name="cover" accept="image/*" required>
<label for="f-manual">${L.manual}</label><input id="f-manual" type="file" name="manual" accept=".pdf">
<label for="f-any">${L.any}</label><input id="f-any" type="file" name="any">`;
const JA = { title: '書名', cover: '表紙', manual: '取扱説明書', any: 'その他' };
const EN = { title: 'Title', cover: 'Cover', manual: 'Manual', any: 'Other' };
const MP = 'enctype="multipart/form-data"';

const PAGES = {
    'index.html': page('en', 'home'),
    'done.html': page('en', 'done'),
    'books.html': page('ja', `${notice}<form id="c" method="POST" action="/_sys/data/books.json" ${MP} data-t-redirect="/done.html">${bookFields(JA)}<label for="f-note">メモ</label><input id="f-note" name="note" maxlength="10"><button>送信</button></form>`),
    'books-en.html': page('en', `${notice}<form method="POST" action="/_sys/data/books.json" ${MP} data-t-redirect="/done.html">${bookFields(EN)}</form>`),
    'books-edit.html': page('ja', `${notice}<form method="POST" action="/_sys/data/books.json?_method=PUT" ${MP} data-t-redirect="/done.html"><input type="hidden" name="id">${bookFields(JA)}</form>`),
    'books-del.html': page('ja', '<form method="POST" action="/_sys/data/books.json?_method=DELETE"><button>削除</button></form>'),
    'gallery.html': page('en', `<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p><form method="POST" action="/_sys/data/gallery.json" ${MP} data-t-redirect="/done.html"><label for="f-title">Title</label><input id="f-title" name="title" maxlength="20"><label for="f-photo">Photo</label><input id="f-photo" type="file" name="photo" accept="image/*"></form>`),
    'gallery-edit.html': page('en', `<form method="POST" action="/_sys/data/gallery.json?_method=PUT" ${MP} data-t-redirect="/done.html"><input type="hidden" name="id"><label for="f-title">Title</label><input id="f-title" name="title" maxlength="20"><label for="f-photo">Photo</label><input id="f-photo" type="file" name="photo" accept="image/*"></form>`),
    'gallery-del.html': page('en', '<form method="POST" action="/_sys/data/gallery.json?_method=DELETE"><button>Delete</button></form>'),
    'bundle.html': page('ja', `<form method="POST" action="/_sys/data/bundle.json" ${MP} data-t-redirect="/done.html"><label for="f-title">題名</label><input id="f-title" name="title">${[1, 2, 3, 4, 5].map(i => `<label for="f-f${i}">ファイル${i}</label><input id="f-f${i}" type="file" name="f${i}">`).join('')}</form>`),
    'bundle-en.html': page('en', `<form method="POST" action="/_sys/data/bundle.json" ${MP} data-t-redirect="/done.html"><label for="f-title">Title</label><input id="f-title" name="title">${[1, 2, 3, 4, 5].map(i => `<label for="f-f${i}">File ${i}</label><input id="f-f${i}" type="file" name="f${i}">`).join('')}</form>`),
    'apply.html': page('ja', `<p id="summary" data-t-if="_sys.query.error">{_sys.query.error}</p><form id="a" method="POST" action="/_sys/data/applications.json" ${MP} data-t-access="public" data-t-redirect="/done.html"><label for="f-name">お名前</label><input id="f-name" name="name" required maxlength="40"><label for="f-resume">履歴書</label><input id="f-resume" type="file" name="resume" accept=".pdf"><label for="f-photo">写真</label><input id="f-photo" type="file" name="photo" accept="image/*"><label for="f-note">備考</label><textarea id="f-note" name="note"></textarea></form>`)
};

// ---------------------------------------------------------------------------------------------
// withUploadServer(opts, fn)
//   opts: { dev = true, password = false (true: an admin password hash is set), settings, files (extra project files),
//           seed ({ entity: [records] } written to _sys/data/<entity>.json), dataDir (true: a separate data folder),
//           serverOptions }
//   fn gets: { base, port, dir, dataDir, uploadsDir, server, logs, raw, get, send, sendForm, login, ls, eventually, records,
//              metaOf, idOf, tokenFor }
// ---------------------------------------------------------------------------------------------
async function withUploadServer(opts, fn) {
    const { dev = true, password = false, settings = {}, files = {}, seed = {}, dataDir: useDataDir = false, serverOptions = {} } = opts;
    const savedEnv = process.env[ENV];
    delete process.env[ENV];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-'));
    const dataDir = useDataDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-data-')) : null;
    for (const [name, content] of Object.entries({ ...PAGES, ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
    for (const [entity, records] of Object.entries(seed)) fs.writeFileSync(path.join(dir, '_sys', 'data', `${entity}.json`), JSON.stringify(records));
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, ...BIG, ...settings, ...(password ? { adminPasswordHash: HASH } : {}) }));
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev, publicMinMs: 0, ...(dataDir ? { dataDir } : {}), ...serverOptions });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const uploadsDir = path.join(dataDir || path.join(dir, '_sys'), 'uploads');

    const raw = (url, o = {}) => fetch(url, { redirect: 'manual', ...o, headers: { Connection: 'close', ...(o.headers || {}) } });
    const get = (p, headers = {}, method = 'GET') => raw(base + p, { method, headers });
    // A multipart send to the Data API. Defaults: POST, like a browser (same-origin Origin), answer as JSON.
    //   qs: '?_method=PUT'; referer: the page of the form ('/books.html'); accept: 'text/html' for a browser-like HTML flow;
    //   rawBody: build the body by hand (empty file names, broken bodies); close: false leaves the last boundary out
    const send = (entity, parts, { qs = '', method = 'POST', referer, accept = 'application/json', headers = {}, rawBody = false, close = true } = {}) => {
        let body, ct = null;
        if (rawBody) { const m = rawMultipart(parts, { close }); body = m.body; ct = m.contentType; } else body = formData(parts);
        return raw(`${base}/_sys/data/${entity}.json${qs}`, {
            method, body,
            headers: { Origin: base, Accept: accept, ...(referer ? { Referer: base + referer } : {}), ...(ct ? { 'Content-Type': ct } : {}), ...headers }
        });
    };
    // An urlencoded send (what a browser sends when the form has no enctype)
    const sendForm = (entity, fields, { qs = '', referer, accept = 'application/json', headers = {} } = {}) => raw(`${base}/_sys/data/${entity}.json${qs}`, {
        method: 'POST', body: new URLSearchParams(fields).toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Accept: accept, ...(referer ? { Referer: base + referer } : {}), ...headers }
    });
    const login = async () => {
        const r = await raw(`${base}/_sys/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: PASSWORD }).toString() });
        const c = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(x => x.startsWith('bracify_session='));
        if (!c) throw new Error(`login failed: ${r.status}`);
        return { Cookie: c.split(';')[0] };
    };
    const ls = () => { try { return fs.readdirSync(uploadsDir).sort(); } catch { return []; } };
    // Polls an assertion for a short while: cleanup may finish a moment after the response
    const eventually = async (check, ms = 2000) => {
        const end = Date.now() + ms;
        for (;;) {
            try { return await check(); } catch (e) { if (Date.now() > end) throw e; await sleep(25); }
        }
    };
    const records = (entity, filters = {}) => db.find(entity, filters);
    const metaOf = (id) => JSON.parse(fs.readFileSync(path.join(uploadsDir, id + '.json'), 'utf8'));
    const idOf = (value) => String(value && value.url).split('/').pop();
    const tokenFor = (p = '/apply.html') => fetchToken(base, p);
    try {
        await fn({ base, port, dir, dataDir, uploadsDir, server, logs, raw, get, send, sendForm, login, ls, eventually, records, metaOf, idOf, tokenFor });
    } finally {
        await server.stop();
        for (let i = 0; i < 10; i++) {
            try { fs.rmSync(dir, { recursive: true, force: true }); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); break; } catch { await sleep(200); }
        }
        if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv;
    }
}

module.exports = {
    ENV, PASSWORD, HASH, BIG, sleep, PAGES, page,
    PNG, JPEG, GIF, GIF87, WEBP, WAV, SVG, HTML, TEXT, pdf, bigPng, bigPdf,
    formData, rawMultipart, withUploadServer
};

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Busboy = require('busboy');

// File uploads from forms (#107, docs/ja/files.md).
// Pure helpers (type detection, accept, names, ids), the multipart reader that streams files to temp files, and the
// storage of a file: <uploads dir>/<id> (the content) and <id>.json (the metadata). Nothing here ever logs a value.

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const URL_PREFIX = '/_sys/files/';
const URL_RE = /^\/_sys\/files\/([A-Za-z0-9_-]{22})$/;
const MAX_FILES = 5;
const TMP_PREFIX = '.tmp-';
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Extensions whose type Bracify can tell from the content: the extension AND the detected type must agree
const KNOWN_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };
const OCTET = 'application/octet-stream';

const isValidId = (id) => typeof id === 'string' && ID_RE.test(id);
const newId = () => crypto.randomBytes(16).toString('base64url');
const urlOf = (id) => URL_PREFIX + id;

// The id in a stored file value ({ url: '/_sys/files/<id>', ... }), else null
const idOfValue = (value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof value.url !== 'string') return null;
    const m = URL_RE.exec(value.url);
    return m ? m[1] : null;
};

// Every file id referenced by the file-shaped values of a record (any depth, bounded)
const collectIds = (record) => {
    const ids = new Set();
    const stack = [[record, 0]];
    while (stack.length) {
        const [v, depth] = stack.pop();
        if (v === null || typeof v !== 'object' || depth > 8) continue;
        const id = idOfValue(v);
        if (id) { ids.add(id); continue; }
        for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth + 1]);
    }
    return ids;
};

// The MIME type decided from the start of the content. SVG and HTML are never an image or a page.
const detectType = (buf) => {
    if (!Buffer.isBuffer(buf)) return OCTET;
    const starts = (bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
    if (starts([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return 'image/png';
    if (starts([0xFF, 0xD8, 0xFF])) return 'image/jpeg';
    const ascii = (s, at = 0) => starts(Array.from(s, c => c.charCodeAt(0)), at);
    if (ascii('GIF87a') || ascii('GIF89a')) return 'image/gif';
    if (ascii('RIFF') && ascii('WEBP', 8)) return 'image/webp';
    if (ascii('%PDF-')) return 'application/pdf';
    return OCTET;
};

// accept (comma separated tokens, trimmed and lower-cased): .ext | type/subtype | type/*. No accept = anything.
// `type` is the DETECTED type; the name only matters for .ext tokens.
const matchesAccept = (accept, fileName, type) => {
    const tokens = String(accept === undefined || accept === null ? '' : accept).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!tokens.length) return true;
    const base = String(fileName || '');
    const dot = base.lastIndexOf('.');
    const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
    const t = String(type || '').toLowerCase();
    for (const token of tokens) {
        if (token.startsWith('.')) {
            const e = token.slice(1);
            if (!e || ext !== e) continue;
            if (Object.prototype.hasOwnProperty.call(KNOWN_EXT, e) && KNOWN_EXT[e] !== t) continue;
            return true;
        }
        if (token.indexOf('/') < 0) continue;
        if (token.endsWith('/*')) { if (t.startsWith(token.slice(0, -1))) return true; }
        else if (t === token) return true;
    }
    return false;
};

// The original name to store: last path segment (/ and \), control characters removed, NFC, at most 200 characters
const cleanName = (name) => {
    const segments = String(name === undefined || name === null ? '' : name).split(/[\\/]/);
    let s = segments[segments.length - 1].replace(/[\u0000-\u001f\u007f-\u009f]/g, '').normalize('NFC').trim();
    s = Array.from(s).slice(0, 200).join('').trim();
    return s || 'file';
};

// Content-Disposition for a download: an ASCII fallback (no quote, backslash or line break) and the full name as filename*
const contentDisposition = (name) => {
    const full = cleanName(name);
    const fallback = full.replace(/[^\x20-\x7e]/g, '_').replace(/["\\\r\n]/g, '').replace(/%/g, '_') || 'file';
    const star = encodeURIComponent(full).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return `attachment; filename="${fallback}"; filename*=UTF-8''${star}`;
};

const safeRm = (file) => fs.promises.rm(file, { force: true, maxRetries: 3, retryDelay: 20 }).catch(() => { });

// ---------------------------------------------------------------------------------------------
// Reading a multipart request
// ---------------------------------------------------------------------------------------------
/**
 * Reads a multipart/form-data request: text parts into `fields` (in order), file parts into temp files of `dir`
 * (`.tmp-<random>`), never into memory. The whole body is always read to its end (drained and discarded past a limit),
 * so the answer reaches the client. Nothing is written to disk past a limit.
 * Resolves { fields: [[name, value]], fieldBytes, fieldOverflow, tooMany, files: [{ field, filename, size, head, tmp, tooBig }], release }.
 *   files: one per field (the first; later ones for the same field are ignored), only non-empty parts. tmp is null for a
 *   file over its limit. At most `maxFiles` non-empty files in all (`tooMany` when more were sent; the extra ones are not kept).
 *   release() deletes every temp file still held.
 * Rejects (temp files already removed) with code 'BAD' (malformed), 'ABORTED' (the client went away), 'TOO_LARGE' (past the
 * overall cap) or the error of the disk.
 * opts: { dir, maxFileBytes, maxFiles = 5, maxFieldBytes, maxTotalBytes, discardFiles = false }
 */
const parseMultipart = (req, opts) => new Promise((resolve, reject) => {
    const { dir, maxFileBytes, maxFieldBytes } = opts;
    const maxFiles = opts.maxFiles || MAX_FILES;
    const maxTotalBytes = opts.maxTotalBytes || (maxFiles * maxFileBytes + maxFieldBytes + 1048576);
    const fail = (code) => Object.assign(new Error(`multipart: ${code}`), { code });

    let bb;
    try {
        bb = Busboy({
            headers: req.headers,
            defParamCharset: 'utf8',
            preservePath: true,
            limits: { fieldSize: maxFieldBytes + 1, fields: 1000, parts: 2000, files: Infinity, fileSize: maxFileBytes + 1 }
        });
    } catch (e) {
        req.resume();
        return reject(fail('BAD'));
    }

    const fields = [];
    let fieldBytes = 0, fieldOverflow = false, tooMany = false, nonEmpty = 0, total = 0;
    const slots = []; // every file part seen
    const byField = new Set();
    const pending = [];
    let done = false;
    let dirReady = false;

    const dropTmp = (slot) => {
        if (!slot.tmp) return;
        const file = slot.tmp;
        slot.tmp = null;
        const closed = slot.ws ? new Promise(r => { if (slot.ws.closed || slot.ws.destroyed) r(); else slot.ws.once('close', r); slot.ws.destroy(); }) : Promise.resolve();
        pending.push(closed.then(() => safeRm(file)));
    };
    const release = async () => { for (const s of slots) dropTmp(s); await Promise.all(pending.splice(0)); };

    const finish = (err, result) => {
        if (done) return;
        done = true;
        req.removeListener('close', onClose);
        req.removeListener('data', onData);
        if (!err) return resolve(result);
        // an error: stop reading into busboy, keep draining the rest, remove what was written
        try { req.unpipe(bb); } catch (e) { /* ignore */ }
        if (!req.destroyed) req.resume();
        release().then(() => reject(err), () => reject(err));
    };

    const onData = (chunk) => {
        total += chunk.length;
        if (total > maxTotalBytes && !done) {
            finish(fail('TOO_LARGE'));
            req.destroy();
        }
    };
    const onClose = () => { if (!req.complete) finish(fail('ABORTED')); };
    req.on('data', onData);
    req.on('close', onClose);

    bb.on('field', (name, value, info) => {
        if (done) return;
        fieldBytes += Buffer.byteLength(name) + Buffer.byteLength(value);
        if (info.nameTruncated || info.valueTruncated || fieldBytes > maxFieldBytes) { fieldOverflow = true; return; }
        fields.push([name, value]);
    });
    bb.on('fieldsLimit', () => { fieldOverflow = true; });
    bb.on('partsLimit', () => { fieldOverflow = true; });

    bb.on('file', (field, stream, info) => {
        const slot = { field, filename: info.filename, size: 0, head: Buffer.alloc(0), tmp: null, ws: null, tooBig: false, kept: false };
        let ignore = !!opts.discardFiles || done;
        stream.on('limit', () => { slot.tooBig = true; });
        stream.on('error', () => { /* the request ended early: handled by the request */ });
        stream.on('data', (chunk) => {
            if (done || !chunk.length) return;
            slot.size += chunk.length;
            if (!slot.kept && !ignore) {
                // the first bytes: this is a non-empty file. A second file of the same field is not kept, and not counted.
                if (byField.has(field)) ignore = true;
                else if (++nonEmpty > maxFiles) { tooMany = true; ignore = true; }
                else {
                    byField.add(field);
                    slot.kept = true;
                    slots.push(slot);
                    try {
                        if (!dirReady) { fs.mkdirSync(dir, { recursive: true }); dirReady = true; }
                        slot.tmp = path.join(dir, TMP_PREFIX + crypto.randomBytes(12).toString('hex'));
                        slot.ws = fs.createWriteStream(slot.tmp, { flags: 'wx', mode: 0o600 });
                        slot.ws.on('error', (e) => finish(e));
                        pending.push(new Promise(r => slot.ws.once('close', r)));
                    } catch (e) { slot.tmp = null; slot.ws = null; return finish(e); }
                }
            }
            if (!slot.kept) return;
            if (slot.head.length < 16) slot.head = Buffer.concat([slot.head, chunk.subarray(0, 16 - slot.head.length)]);
            if (slot.tooBig || slot.size > maxFileBytes) {
                // over the limit: stop writing, keep reading
                slot.tooBig = true;
                dropTmp(slot);
                return;
            }
            if (slot.ws && !slot.ws.write(chunk)) {
                stream.pause();
                slot.ws.once('drain', () => stream.resume());
            }
        });
        stream.on('end', () => {
            if (slot.ws && !slot.ws.destroyed) slot.ws.end();
        });
    });

    bb.on('error', () => finish(fail('BAD')));
    bb.on('close', () => {
        if (done) return;
        // Every write stream is closed before the files are handed over
        Promise.all(pending.slice()).then(() => {
            if (done) return;
            finish(null, {
                fields, fieldBytes, fieldOverflow, tooMany,
                files: slots.filter(s => s.kept).map(s => ({ field: s.field, filename: s.filename, size: s.size, head: s.head, tmp: s.tmp, tooBig: s.tooBig })),
                release
            });
        });
    });

    req.pipe(bb);
});

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------
// Moves a temp file to its final id and writes its metadata (atomically). Returns { id, value }.
const store = async (dir, file, meta) => {
    const id = newId();
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.rename(file.tmp, path.join(dir, id));
    const doc = { version: 1, name: meta.name, type: meta.type, size: meta.size, access: meta.access, entity: meta.entity, field: meta.field, createdAt: new Date().toISOString() };
    const tmp = path.join(dir, TMP_PREFIX + crypto.randomBytes(12).toString('hex'));
    try {
        await fs.promises.writeFile(tmp, JSON.stringify(doc), { mode: 0o600 });
        await fs.promises.rename(tmp, path.join(dir, id + '.json'));
    } catch (e) {
        await safeRm(tmp);
        await safeRm(path.join(dir, id));
        throw e;
    }
    file.tmp = null;
    return { id, value: { url: urlOf(id), name: meta.name, size: meta.size, type: meta.type } };
};

// Deletes a file and its metadata; a missing file is fine
const remove = async (dir, id) => {
    if (!isValidId(id)) return;
    await safeRm(path.join(dir, id));
    await safeRm(path.join(dir, id + '.json'));
};

// The metadata of a file, or null when it is missing or not ours
const readMeta = async (dir, id) => {
    if (!isValidId(id)) return null;
    try {
        const meta = JSON.parse(await fs.promises.readFile(path.join(dir, id + '.json'), 'utf8'));
        return meta && typeof meta === 'object' && meta.version === 1 ? meta : null;
    } catch (e) { return null; }
};

// Candidates { id, field } for deletion: the ids in the DECLARED file fields (dotted paths) of a record, nowhere else
const candidatesOf = (record, names) => {
    const out = [];
    for (const field of names) {
        const v = field.split('.').reduce((o, k) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)) ? o[k] : undefined, record);
        const id = idOfValue(v);
        if (id) out.push({ id, field });
    }
    return out;
};

// After a successful DB operation: deletes the candidates whose metadata says they belong to this entity and field, and that no
// remaining record of the entity still refers to in that field. `allRecords` is read again after the operation.
const releaseUnreferenced = async (dir, entity, candidates, allRecords, names) => {
    if (!candidates.length) return;
    const still = new Set();
    for (const r of await allRecords()) for (const c of candidatesOf(r, names)) still.add(c.field + '|' + c.id);
    for (const { id, field } of candidates) {
        if (still.has(field + '|' + id)) continue;
        const meta = await readMeta(dir, id);
        if (!meta || meta.entity !== entity || meta.field !== field) continue;
        await remove(dir, id);
    }
};

// Removes `.tmp-*` files older than maxAgeMs (leftovers of a crash)
const sweepTmp = async (dir, maxAgeMs = 3600000, now = Date.now()) => {
    let names;
    try { names = await fs.promises.readdir(dir); } catch (e) { return; }
    for (const n of names) {
        if (!n.startsWith(TMP_PREFIX)) continue;
        try {
            const st = await fs.promises.stat(path.join(dir, n));
            if (st.isFile() && now - st.mtimeMs > maxAgeMs) await safeRm(path.join(dir, n));
        } catch (e) { /* gone */ }
    }
};

module.exports = {
    candidatesOf, releaseUnreferenced, sweepTmp,
    MAX_FILES, IMAGE_TYPES, OCTET,
    detectType, matchesAccept, cleanName, isValidId, newId, urlOf, idOfValue, collectIds, contentDisposition,
    parseMultipart, store, remove, readMeta
};

import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #107: unit tests of the pure pieces of file uploads (docs/ja/files.md 「ファイルの種類の判断」「検証」, the message table).
//
// Seams assumed (internal design, brief107.md; the names are fixed by these tests):
//   engine/server/uploads.cjs exports
//     detectType(buffer)                      the MIME type decided from the start of the content: image/png, image/jpeg,
//                                             image/gif, image/webp, application/pdf, else application/octet-stream
//                                             (SVG and HTML are always octet-stream)
//     matchesAccept(accept, fileName, type)   whether a file (its name and the DETECTED type) passes an `accept` attribute value
//                                             (comma separated tokens, trimmed, lowercased: .ext | type/subtype | type/*; no accept = anything)
//     cleanName(name)                         the original name to store: last path segment (/ and \), control characters removed,
//                                             Unicode NFC, at most 200 characters, 'file' when nothing is left
//     isValidId(id)                           ^[A-Za-z0-9_-]{22}$ (a string)
//     newId()                                 16 random bytes in base64url (22 characters)
//   engine/server/messages.cjs: validation(lang, 'fileRequired' | 'fileType' | 'fileSize', label, { max }) and
//     refusal(lang, 'multipartRequired') with the texts of the table in docs/*/files.md

const require = createRequire(import.meta.url);
// loaded on first use, so that each test fails by itself while the module does not exist
const uploads = new Proxy({}, { get: (_, key) => require('../../server/uploads.cjs')[key] });
const messages = require('../../server/messages.cjs');
const H = require('../helpers/uploads.cjs');

const OCTET = 'application/octet-stream';

// ---------------------------------------------------------------------------------------------
// Magic bytes
// ---------------------------------------------------------------------------------------------
test('#107 detectType: images and PDF only when the content really is that format', () => {
    const table = [
        ['PNG', H.PNG, 'image/png'],
        ['JPEG', H.JPEG, 'image/jpeg'],
        ['GIF89a', H.GIF, 'image/gif'],
        ['GIF87a', H.GIF87, 'image/gif'],
        ['WebP', H.WEBP, 'image/webp'],
        ['PDF', H.pdf(), 'application/pdf']
    ];
    for (const [label, buf, type] of table) assert.strictEqual(uploads.detectType(buf), type, label);
});

test('#107 detectType: everything else is application/octet-stream (SVG and HTML never become images or pages)', () => {
    const table = [
        ['SVG', H.SVG], ['HTML', H.HTML], ['plain text', H.TEXT],
        ['RIFF but not WEBP (WAVE)', H.WAV],
        ['empty', Buffer.alloc(0)],
        ['one byte', Buffer.from([0x89])],
        ['PNG signature cut short', H.PNG.subarray(0, 7)],
        ['PNG signature with a wrong byte', Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0B]), Buffer.alloc(20)])],
        ['JPEG with two bytes only', Buffer.from([0xFF, 0xD8])],
        ['JPEG start without the third byte', Buffer.from([0xFF, 0xD8, 0x00, 0xE0, 0, 0, 0, 0])],
        ['GIF88a', Buffer.concat([Buffer.from('GIF88a'), Buffer.alloc(10)])],
        ['"GIF" only', Buffer.from('GIF')],
        ['RIFF without WEBP', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEB'), Buffer.alloc(8)])],
        ['PDF marker not at the start', Buffer.concat([Buffer.from('x'), H.pdf()])],
        ['%PDF without the dash', Buffer.from('%PDF1.4\n')],
        ['a PDF behind a UTF-8 BOM', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), H.pdf()])],
        ['binary junk', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])]
    ];
    for (const [label, buf] of table) assert.strictEqual(uploads.detectType(buf), OCTET, label);
});

test('#107 detectType: only the start of the content matters, and a longer file is detected from its head', () => {
    assert.strictEqual(uploads.detectType(Buffer.concat([H.PNG, Buffer.alloc(5000, 0x41)])), 'image/png');
    assert.strictEqual(uploads.detectType(H.bigPdf(100000).subarray(0, 64)), 'application/pdf');
    assert.strictEqual(uploads.detectType(Buffer.concat([Buffer.from('<?xml version="1.0"?>'), H.SVG])), OCTET);
});

// ---------------------------------------------------------------------------------------------
// accept
// ---------------------------------------------------------------------------------------------
// accept, file name, detected type, expected
const ACCEPT = [
    // no accept: anything goes
    [undefined, 'a.bin', OCTET, true],
    [null, 'a.png', 'image/png', true],
    ['', 'a.exe', OCTET, true],
    // type/*
    ['image/*', 'a.png', 'image/png', true],
    ['image/*', 'a.jpg', 'image/jpeg', true],
    ['image/*', 'a.webp', 'image/webp', true],
    ['image/*', 'a.gif', 'image/gif', true],
    ['image/*', 'a.svg', OCTET, false],
    ['image/*', 'renamed.png', OCTET, false],
    ['image/*', 'a.pdf', 'application/pdf', false],
    ['application/*', 'a.pdf', 'application/pdf', true],
    ['application/*', 'a.bin', OCTET, true],
    ['image/*', 'noextension', 'image/png', true],
    // type/subtype
    ['image/png', 'a.png', 'image/png', true],
    ['image/png', 'a.png', 'image/jpeg', false],
    ['image/png,image/jpeg', 'a.jpg', 'image/jpeg', true],
    ['image/png,image/jpeg', 'a.gif', 'image/gif', false],
    ['application/pdf', 'a.pdf', 'application/pdf', true],
    ['application/pdf', 'a.pdf', OCTET, false],
    ['application/octet-stream', 'a.svg', OCTET, true],
    // .ext of a known type: the extension AND the detected type
    ['.pdf', 'a.pdf', 'application/pdf', true],
    ['.pdf', 'A.PDF', 'application/pdf', true],
    ['.pdf', 'a.pdf', OCTET, false],
    ['.pdf', 'a.pdf', 'image/png', false],
    ['.pdf', 'a.png', 'application/pdf', false],
    ['.pdf', 'noextension', 'application/pdf', false],
    ['.png', 'a.png', 'image/png', true],
    ['.png', 'a.png', 'image/jpeg', false],
    ['.png', 'a.png', OCTET, false],
    ['.jpg', 'a.jpg', 'image/jpeg', true],
    ['.jpeg', 'a.jpeg', 'image/jpeg', true],
    ['.jpg', 'a.jpg', 'image/png', false],
    ['.gif', 'a.gif', 'image/gif', true],
    ['.webp', 'a.webp', 'image/webp', true],
    ['.webp', 'a.webp', 'image/png', false],
    // .ext of an unknown type: the extension only
    ['.txt', 'a.txt', OCTET, true],
    ['.txt', 'a.png', OCTET, false],
    ['.docx', 'cv.docx', OCTET, true],
    ['.docx', 'cv.doc', OCTET, false],
    ['.gz', 'archive.tar.gz', OCTET, true],
    ['.tar', 'archive.tar.gz', OCTET, false],
    // several tokens, spaces and upper case
    ['.png,.pdf', 'a.pdf', 'application/pdf', true],
    ['.png,.pdf', 'a.png', 'image/png', true],
    ['.png,.pdf', 'a.txt', OCTET, false],
    [' IMAGE/* , .PDF ', 'a.pdf', 'application/pdf', true],
    [' IMAGE/* , .PDF ', 'a.png', 'image/png', true],
    [' IMAGE/* , .PDF ', 'a.txt', OCTET, false],
    ['image/*,.txt', 'a.txt', OCTET, true],
    ['image/*,.txt', 'a.png', OCTET, false]
];
for (const [accept, name, type, expected] of ACCEPT) {
    test(`#107 matchesAccept(${JSON.stringify(accept)}, ${JSON.stringify(name)}, ${type}) is ${expected}`, () => {
        assert.strictEqual(uploads.matchesAccept(accept, name, type), expected);
    });
}

// ---------------------------------------------------------------------------------------------
// The original name
// ---------------------------------------------------------------------------------------------
test('#107 cleanName: the last path segment only (/ and \\)', () => {
    const table = [
        ['photo.png', 'photo.png'],
        ['dir/sub/photo.png', 'photo.png'],
        ['..\\..\\evil.png', 'evil.png'],
        ['C:\\fakepath\\pic.png', 'pic.png'],
        ['../../etc/passwd', 'passwd'],
        ['a/b\\c/d.txt', 'd.txt'],
        ['/absolute/name.pdf', 'name.pdf'],
        ['見積書 v2.pdf', '見積書 v2.pdf']
    ];
    for (const [input, expected] of table) assert.strictEqual(uploads.cleanName(input), expected, JSON.stringify(input));
});

test('#107 cleanName: control characters are removed, text is normalised to NFC, nothing left means "file"', () => {
    assert.strictEqual(uploads.cleanName('a\u0001b\u001f.png'), 'ab.png');
    assert.strictEqual(uploads.cleanName('li\nne\r.png'), 'line.png');
    assert.strictEqual(uploads.cleanName('nul\u0000.png'), 'nul.png');
    assert.strictEqual(uploads.cleanName('e\u0301.png'), '\u00e9.png', 'NFC');
    assert.strictEqual(uploads.cleanName('か\u3099.pdf'), '\u304c.pdf', 'NFC (kana with a combining mark)');
    for (const empty of ['', '/', '\\', 'dir/', 'a\\b\\', '\u0001\u0002', ' '.repeat(0)]) assert.strictEqual(uploads.cleanName(empty), 'file', JSON.stringify(empty));
});

test('#107 cleanName: at most 200 characters, and a stored name is never empty', () => {
    const long = uploads.cleanName('a'.repeat(300) + '.png');
    assert.ok(long.length > 0 && long.length <= 200, `length ${long.length}`);
    const multi = uploads.cleanName('あ'.repeat(250));
    assert.ok(Array.from(multi).length <= 200 && multi.length > 0);
    assert.strictEqual(uploads.cleanName('x'.repeat(200)).length, 200, 'exactly 200 stays');
});

// ---------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------
test('#107 isValidId: exactly 22 base64url characters', () => {
    const good = ['A'.repeat(22), 'abcdefghijklmnopqrstuv', '0123456789-_ABCDEFGHIJ', 'Xq3Zk9A-_Zk9A-_Zk9A-_Z'];
    for (const id of good) assert.strictEqual(uploads.isValidId(id), true, id);
    const bad = [
        'A'.repeat(21), 'A'.repeat(23), '', '..', '../../session.key', 'A'.repeat(21) + '.', 'A'.repeat(21) + '/', 'A'.repeat(21) + '+',
        'A'.repeat(21) + '=', 'A'.repeat(21) + ' ', 'A'.repeat(21) + '\n', 'A'.repeat(20) + '.json', 'A'.repeat(22) + '.json',
        '\u00e9' + 'A'.repeat(21), 'A'.repeat(21) + '\u0000'
    ];
    for (const id of bad) assert.strictEqual(uploads.isValidId(id), false, JSON.stringify(id));
    for (const notString of [undefined, null, 0, 12345678901234567890, {}, [], ['A'.repeat(22)], true]) assert.strictEqual(uploads.isValidId(notString), false, String(notString));
});

test('#107 newId: 22 base64url characters from 16 random bytes, never the same twice', () => {
    const ids = new Set();
    for (let i = 0; i < 200; i++) {
        const id = uploads.newId();
        assert.strictEqual(typeof id, 'string');
        assert.match(id, /^[A-Za-z0-9_-]{22}$/);
        assert.strictEqual(uploads.isValidId(id), true);
        ids.add(id);
    }
    assert.strictEqual(ids.size, 200);
});

// ---------------------------------------------------------------------------------------------
// The message table (docs/*/files.md)
// ---------------------------------------------------------------------------------------------
test('#107 messages: the file rules and the missing enctype, character by character', () => {
    assert.strictEqual(messages.validation('ja', 'fileRequired', '表紙', {}), '表紙を選んでください。');
    assert.strictEqual(messages.validation('en', 'fileRequired', 'Cover', {}), 'Please choose Cover.');
    assert.strictEqual(messages.validation('ja', 'fileType', '表紙', {}), '表紙の種類が正しくありません。');
    assert.strictEqual(messages.validation('en', 'fileType', 'Cover', {}), 'Cover is not an allowed file type.');
    assert.strictEqual(messages.validation('ja', 'fileSize', '表紙', { max: 5 }), '表紙は5 MB 以下にしてください。');
    assert.strictEqual(messages.validation('en', 'fileSize', 'Cover', { max: 5 }), 'Cover must be 5 MB or smaller.');
    assert.strictEqual(messages.validation('ja', 'fileSize', '表紙', { max: 100 }), '表紙は100 MB 以下にしてください。');
    assert.strictEqual(messages.refusal('ja', 'multipartRequired'), 'ファイルを送るフォームには enctype="multipart/form-data" が必要です。');
    assert.strictEqual(messages.refusal('en', 'multipartRequired'), 'A form that sends files needs enctype="multipart/form-data".');
});

test('#107 messages: the label is inserted literally, and the existing messages are unchanged', () => {
    assert.strictEqual(messages.validation('en', 'fileRequired', '{x} <b>', {}), 'Please choose {x} <b>.');
    assert.strictEqual(messages.validation('en', 'required', 'Title', {}), 'Title is required.');
    assert.strictEqual(messages.validation('ja', 'maxlength', '書名', { n: 80 }), '書名は80文字以内で入力してください。');
    assert.strictEqual(messages.refusal('en', 'duplicateId'), 'A record with this id already exists.');
});

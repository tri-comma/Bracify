import { test, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Code of a project (#109) in local mode (file:// with a connected folder), where it never runs.
// Spec: docs/ja/hooks.md ("動かないところ"), docs/ja/local-mode.md
const require = createRequire(import.meta.url);
const { bootLocal } = require('../../../examples/tests/local-helpers.cjs');

const dirs = [];
after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
let b;
afterEach(() => { if (b) b.cleanup(); b = null; });
const page = (body, head = '', lang = 'ja') => `<!DOCTYPE html><html lang="${lang}"><head><title>t</title>${head}</head><body>${body}</body></html>`;
const form = (name) => `<form id="${name}" method="POST" action="/_sys/data/${name}.json"><input name="title" value="x"><button>s</button></form>`;
const SEED = '[{"id":"1","title":"One"}]';
async function open(files, options = {}) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-109-')));
    dirs.push(root);
    for (const [rel, content] of Object.entries({ 'bracify.js': '', 'index.html': page(form('books') + form('other')), '_sys/data/books.json': SEED, '_sys/data/other.json': SEED, ...files })) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
    }
    b = bootLocal({ root, ...options });
    await b.ready();
    return { root, data: (name) => JSON.parse(fs.readFileSync(path.join(root, `_sys/data/${name}.json`), 'utf8')).length, note: () => { const el = b.doc.getElementById('bracify-code-note'); return el ? el.textContent : ''; } };
}

test('a form of data with a hook is refused, others are saved', async () => {
    for (const name of ['books.cjs', 'Books.cjs', 'books.js', 'books/x.cjs']) {
        const s = await open({ [`_sys/hooks/${name}`]: '', '_sys/hooks/_other.cjs': '', '_sys/hooks/.other.cjs': '' });
        await b.save('#books');
        assert.ok(b.notice().includes('保存するときにサーバーで動くプログラム'), name);
        assert.strictEqual(s.data('books'), 1);
        b.doc.getElementById('bracify-save-notice').remove();
        await b.save('#other');
        assert.deepStrictEqual([b.notice(), s.data('other')], ['', 2]);
        b.cleanup(); b = null;
    }
});

test('a hooks folder that cannot be used refuses every form; an empty one none', async () => {
    for (const files of [{ '_sys/Hooks/x.cjs': '' }, { '_sys/hooks': 'a file' }]) {
        const s = await open(files);
        await b.save('#other');
        assert.ok(b.notice().includes('_sys/hooks のフォルダを使えない'));
        assert.strictEqual(s.data('other'), 1);
        b.cleanup(); b = null;
    }
    const s = await open({ '_sys/hooks/.gitkeep': '' });
    await b.save('#other');
    assert.deepStrictEqual([b.notice(), s.data('other')], ['', 2]);
});

const LINKS = (attrs = '') => `<link data-t-source="books" href="_sys/data/books.json"${attrs}><link data-t-source="other" href="_sys/data/other.json">`;
const LIST = '<i data-t-list="books">{books.title}</i><b data-t-list="other">{other.title}</b><u>{books._total}</u><a href="plain.html" id="go">go</a>';

test('a data source that is code: an empty list and a note, not the data of the same name, and no 404', async () => {
    for (const attrs of ['', ' data-t-required']) {
        const s = await open({ 'index.html': page(LIST, LINKS(attrs)), 'plain.html': page('<p>plain</p>'), '404.html': page('MISSING'), '_sys/sources/books.cjs': '' });
        assert.deepStrictEqual([b.doc.querySelector('i'), b.doc.querySelector('b').textContent, b.doc.querySelector('u').textContent], [null, 'One', '0']);
        assert.ok(s.note().includes('空の一覧') && s.note().includes(': books。'));
        await b.click('#go');
        assert.strictEqual(s.note(), '');
        b.cleanup(); b = null;
    }
    const s = await open({ 'index.html': page(LIST, LINKS(), 'en') });
    assert.deepStrictEqual([b.doc.querySelector('i').textContent, s.note()], ['One', '']);
});

test('a source in the page itself, and a save to the name of a source', async () => {
    const s = await open({ 'index.html': page(LINKS() + LIST + form('books'), '', 'en'), '_sys/sources/books.cjs': '' });
    assert.ok(s.note().includes('empty list: books.'));
    await b.save('#books');
    assert.ok(b.notice().includes('made by code on the server'));
    assert.strictEqual(s.data('books'), 1);
});

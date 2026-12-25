import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #57 end to end: one project shown by the server, the static build and local mode. The rules themselves are in
// tests/core/reverse_relation.test.js.

const require = createRequire(import.meta.url);
const { csr, makeProject, removeDir, text } = require('../core/helpers.cjs');
const { bootLocal } = require('../../../examples/tests/local-helpers.cjs');
const EngineServer = require('../../server/index.cjs');
const staticBuild = require('../../server/static-build.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const sqlite3 = require('sqlite3').verbose();

const src = (name, href = name + '.json') => `<link data-t-source="${name}" href="_sys/data/${href}">`;
const page = (head, body) => `<!DOCTYPE html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;
const LIST = '<p class="r" data-t-list="authors">{authors.name}: {authors.books._length}<i data-t-list="authors.books"> {authors.books.title}</i></p>';
const FILES = {
    'index.html': page(src('authors') + src('books') + src('categories'), LIST
        + '<p class="r" data-t-list="categories">{categories.name} ({categories.parent.name}, {categories.children._length})</p><a id="next" href="book.html?id=2">next</a>'),
    // Every kind of notice but one
    'book.html': page(src('book', 'books.json?id={?id}&_limit=1') + src('authors') + src('editors', 'authors.json') + src('one', 'books.json?_limit=1'),
        '<p class="r">{book.author.name}/{book.author.books._length}/{book.shop.name}</p><p class="r">{book.author.fans._length}</p><p data-t-list="editors">{editors.one._length}</p>'),
    '_sys/data/authors.json': JSON.stringify([{ id: 1, name: 'Mori' }, { id: 2, name: 'Hayashi' }, { id: 3, name: 'Hara' }]),
    '_sys/data/books.json': JSON.stringify([{ id: 1, title: 'Lighthouse', author_id: 1, shop_id: 1 }, { id: 2, title: 'Kitchen', author_id: '2', shop_id: 1 }, { id: 3, title: 'Star', author_id: 2 }]),
    '_sys/data/categories.json': JSON.stringify([{ id: 1, name: 'Book' }, { id: 2, name: 'Novel', parent_id: 1 }])
};
const INDEX = ['Mori: 1 Lighthouse', 'Hayashi: 2 Kitchen Star', 'Hara: 0', 'Book (, 1)', 'Novel (Book, 0)'];
const NOTICES = [
    '[Bracify] WARNING: "book.author.books": every data source that reads "books" has conditions. Name the one to use "books", or add <link data-t-source="books" href="_sys/data/books.json"> (all its records will be in the page source).',
    '[Bracify] WARNING: "book.shop": no data source for it. Add <link data-t-source="shops" href="_sys/data/shops.json"> before it.',
    '[Bracify] WARNING: "book.author.fans": no such field, and no data source "fans" is loaded.',
    '[Bracify] WARNING: "editors.one": only part of "one" is loaded (id / _limit / _offset), so records may be missing.',
    '[Bracify] Note: "editors.one" uses author_id, because no record of "one" has editor_id.'
];
const shown = (doc) => [...doc.querySelectorAll('.r')].map(text);
const parse = (html) => new JSDOM(html).window.document;
const isNotice = (line) => /^\[Bracify\] (WARNING|Note): "/.test(line);

// Takes what is written to the console while fn runs: { warn: [...], info: [...] }
async function consoleOf(fn) {
    const saved = { warn: console.warn, info: console.info, log: console.log };
    const lines = { warn: [], info: [] };
    console.warn = (l) => lines.warn.push(String(l));
    console.info = (l) => lines.info.push(String(l));
    console.log = () => { };
    try { await fn(); } finally { Object.assign(console, saved); }
    return lines;
}

describe('relations in both directions, end to end (#57)', () => {
    let dir, server, port;
    const log = [];
    const cleanups = [];
    before(async () => {
        dir = makeProject(FILES);
        server = new EngineServer(0, (line) => log.push(line), { sqlite3 });
        await server.setCurrentProjectPath(dir);
        port = await server.start();
    });
    after(async () => { await server.stop(); await removeDir(dir); });
    afterEach(() => { while (cleanups.length) cleanups.pop()(); });
    const get = async (p) => (await fetch(`http://localhost:${port}/${p}`)).text();

    test('server: the records are joined, and each notice is logged once', async () => {
        const html = await get('index.html');
        assert.deepStrictEqual(shown(parse(html)), INDEX);
        assert.deepStrictEqual(log.filter(isNotice), []);
        for (let i = 0; i < 2; i++) {
            const book = await get('book.html?id=2');
            assert.deepStrictEqual(shown(parse(book)), ['Hayashi//', '']);
            assert.ok(!book.includes('WARNING'), 'nothing in the page');
        }
        assert.deepStrictEqual(log.filter(isNotice), NOTICES);
    });

    test('hydration: the browser changes nothing and tells nothing', async () => {
        for (const [p, expected] of [['index.html', INDEX], ['book.html?id=2', ['Hayashi//', '']]]) {
            const html = await get(p);
            let r;
            const lines = await consoleOf(async () => { r = await csr(html, { url: `http://localhost/${p}` }); });
            const after = shown(r.document);
            r.cleanup();
            assert.deepStrictEqual(after, expected);
            assert.deepStrictEqual([...lines.warn, ...lines.info].filter(isNotice), []);
        }
    });

    test('static build: the same page, the notices as warnings', async () => {
        const out = makeProject({});
        cleanups.push(() => fs.rmSync(out, { recursive: true, force: true }));
        const warned = [];
        await staticBuild.build({ inputDir: dir, outputDir: out, warn: (line) => warned.push(line) });
        assert.deepStrictEqual(shown(parse(fs.readFileSync(path.join(out, 'index.html'), 'utf8'))), INDEX);
        // Without ?id there is no book to follow
        assert.deepStrictEqual(warned.filter(isNotice), NOTICES.slice(3));
    });

    test('local mode: the same pages, and nothing of the page before is used', async () => {
        let b;
        const lines = await consoleOf(async () => {
            b = bootLocal({ root: dir });
            cleanups.push(b.cleanup);
            await b.ready();
            assert.deepStrictEqual(shown(b.doc), INDEX);
        });
        assert.deepStrictEqual([...lines.warn, ...lines.info].filter(isNotice), []);
        const next = await consoleOf(() => b.click('#next'));
        assert.deepStrictEqual(shown(b.doc), ['Hayashi//', '']); // books was read by index.html only
        assert.deepStrictEqual(next.warn.filter(isNotice), NOTICES.slice(0, 4));
        assert.deepStrictEqual(next.info.filter(isNotice), NOTICES.slice(4));
    });

    test('local mode: data only the page before had loaded is gone, data the author put there stays', async () => {
        const root = makeProject({
            ...FILES,
            'a.html': page(src('parents'), '<a id="next" href="b.html">next</a>'),
            'b.html': page(src('categories'), '<p class="r" data-t-list="categories">{categories.parent.name} {own.v}</p><p class="r">{parents.name}</p>'),
            '_sys/data/parents.json': '[{ "id": 1, "name": "of the page before" }]'
        });
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        await consoleOf(async () => {
            const b = bootLocal({ root, page: 'a.html' });
            cleanups.push(b.cleanup);
            b.Bracify.mock('own', { v: 'kept' });
            await b.ready();
            await b.click('#next');
            assert.deepStrictEqual(shown(b.doc), ['kept', 'Book kept', '{parents.name}']);
            assert.ok(b.win.__BRACIFY_DATA__.parents, 'nothing is deleted from the window');
        });
    });
});

describe('schema scan: a relation is no field (#57)', () => {
    const fieldsOf = (result, entity) => result.find(e => e.entity === entity).fields.map(f => f.name);
    const scanOf = (files, records) => {
        const dir = makeProject(files);
        try { return scanner.scan(dir, { records }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    };

    test('names of relations are left out, other names stay', () => {
        const files = {
            'a.html': page(src('authors') + src('shelf', 'books.json') + src('books') + src('categories') + src('allCategories', 'categories.json'),
                '{authors.name} {authors.books._length} {authors.shelf._length} {books.author.name} {books.meta.isbn} {categories.parent.name} {categories.children._length} {categories.allCategories.name}'),
            'b.html': page(src('things'), '{things.children._length} {things.parent.name} {things.owner.name}')
        };
        const records = { books: [{ id: 1, author_id: 1 }], categories: [{ id: 1, parentId: 2 }], things: [{ id: 1, name: 'x' }] };
        const result = scanOf(files, records);
        assert.deepStrictEqual(fieldsOf(result, 'authors'), ['name']);
        assert.deepStrictEqual(fieldsOf(result, 'books'), ['meta', 'author_id']);
        assert.deepStrictEqual(fieldsOf(result, 'categories'), ['allCategories', 'parentId'], 'the same data under another name is no relation');
        assert.deepStrictEqual(fieldsOf(result, 'things'), ['children', 'parent', 'owner', 'name'], 'without a key they are ordinary names');
    });

    test('a name with nothing behind it is a field, also where a source has that name', () => {
        const head = src('posts') + src('tags') + src('authors');
        const result = scanOf({
            'a.html': page(head, '{posts.title} {posts.tags} {posts.author_id} {posts.author} {posts.authors._length}'),
            'b.html': page(head, '{posts.tags._length} {posts.author.name} {tags.parent_id} {tags.parent.name} {tags.children}')
        });
        assert.deepStrictEqual(fieldsOf(result, 'posts'), ['title', 'tags', 'author_id', 'author']);
        assert.deepStrictEqual(fieldsOf(result, 'tags'), ['parent_id', 'children']);
    });

    test('a name in a form or a record stays', () => {
        const head = src('authors') + src('books');
        const form = '<form method="POST" action="_sys/data/authors.json"><input name="books"></form>';
        assert.deepStrictEqual(fieldsOf(scanOf({ 'a.html': page(head, '{authors.books._length}' + form) }), 'authors'), ['books']);
        assert.deepStrictEqual(fieldsOf(scanOf({ 'a.html': page(head, '{authors.books._length}') }, { authors: [{ id: 1, books: 'many' }] }), 'authors'), ['books']);
    });
});

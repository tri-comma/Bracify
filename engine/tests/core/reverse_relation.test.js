/**
 * Issue #57 - lists of related records (`authors.books`), `parent` / `children` in the same data, and sources found by their
 * data name: the same result in SSR and CSR, and what the author is told when a relation finds nothing.
 * Spec: docs/ja/attributes.md "データの自動リレーション".
 */
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { csr, text } from './helpers.cjs';

const require = createRequire(import.meta.url);
const Bracify = require('../../lib/engine.cjs');
const { processHTML } = require('../../server/renderer.cjs');

const DATA = {
    authors: [{ id: 1, name: '森' }, { id: 2, name: '林' }, { id: 3, name: '原' }],
    books: [{ id: 1, title: '灯台', author_id: 1, editor_id: 2 }, { id: 2, title: '台所', author_id: '2' },
        { id: 3, title: '星', author_id: 2 }, { id: 4, title: '無名', author_id: '' }],
    categories: [{ id: 1, name: '本' }, { id: 2, name: '小説', parent_id: 1 }, { id: 3, name: '詩', parent_id: 1 }]
};
const ALL = ['authors', 'books', 'categories'];
const booksWith = (fields) => ({ books: DATA.books.map(({ author_id, editor_id, ...b }, i) => ({ ...b, ...fields[i] })) });

// 'books' | 'newBooks=books?id:gte=3' | 'news=https://...'
const link = (s) => {
    const [, name, target = name] = /^([^=]+)=?(.*)$/.exec(s).map(x => x || undefined);
    const [entity, query] = target.split(/\?(.*)/);
    const href = target.startsWith('https:') ? target : `_sys/data/${entity}.json${query === undefined ? '' : '?' + query}`;
    return `<link data-t-source="${name}" href="${href}">`;
};
const pageOf = (sources, body) => `<!DOCTYPE html><html><head>${sources.map(link).join('')}</head><body>${body}</body></html>`;
const each = (list, inner) => `<p class="r" data-t-list="${list}">${inner}</p>`;
const one = (inner) => `<p class="r">${inner}</p>`;

const cleanups = [];
afterEach(() => { while (cleanups.length) cleanups.pop()(); });

const entityOf = (href) => (/_sys\/data\/([\w-]+)\.json/.exec(href) || [])[1];
const fetcherOf = (data) => async (href) => {
    if (href.startsWith('https:')) return data.feed;
    const value = data[entityOf(href)];
    return value === undefined ? null : Bracify.filterLocalData(structuredClone(value), href, false);
};

// { doc, notices }: the texts the author gets (SSR; a page a visitor opens in a browser tells nothing)
async function ssr(html, { data, query, fetcher }) {
    const notices = [];
    const notice = Bracify.relationNotices((line) => notices.push(line.replace('[Bracify] ', '')));
    const out = await processHTML(html, { _sys: { query, params: {} } }, async () => null, fetcher || fetcherOf(data), null, { notice });
    return { doc: new JSDOM(out).window.document, notices };
}
async function browser(html, { data, query, fetcher }) {
    const files = { '_sys/feeds.json': { data: data.feed } };
    for (const [k, v] of Object.entries(data)) files[`_sys/data/${k}.json`] = v;
    const notices = [];
    const saved = { warn: console.warn, info: console.info, log: console.log };
    console.warn = console.info = (line) => notices.push(line);
    console.log = () => { };
    try {
        const r = await csr(html, { url: 'http://localhost/page.html?' + new URLSearchParams(query), files, fetcher });
        cleanups.push(r.cleanup);
        return { doc: r.document, notices };
    } finally { Object.assign(console, saved); }
}
const results = (doc) => [...doc.querySelectorAll('.r')].map(e => e.tagName === 'INPUT' ? e.value : text(e));

// The notices
const lacks = (path, plural) => `WARNING: "${path}": no data source for it. Add <link data-t-source="${plural}" href="_sys/data/${plural}.json"> before it.`;
const narrowed = (path, name) => `WARNING: "${path}": every data source that reads "${name}" has conditions. Name the one to use "${name}", or add <link data-t-source="${name}" href="_sys/data/${name}.json"> (all its records will be in the page source).`;
const narrowedSelf = (path, name, source = name) => `WARNING: "${path}": every data source that reads "${name}" has conditions. Add <link data-t-source="${source}" href="_sys/data/${name}.json"> (all its records will be in the page source).`;
const noKey = (path, name, key) => `WARNING: "${path}": no record of "${name}" has ${key}.`;
const part = (path, name) => `WARNING: "${path}": only part of "${name}" is loaded (id / _limit / _offset), so records may be missing.`;
const unknown = (path, name) => `WARNING: "${path}": no such field, and no data source "${name}" is loaded.`;
const other = (path, used, name, key) => `Note: "${path}" uses ${used}, because no record of "${name}" has ${key}.`;

const AUTHOR2 = 'author=authors?id=2&_limit=1';
const ITEMS = { movies: [{ id: 1 }], boxes: [{ id: 1 }], categories: [{ id: 1 }], items: [{ id: 1, movie_id: 1 }, { id: 2, movie_id: 1, box_id: 1 }, { id: 3, category_id: 1 }] };
const FAMILY = { parents: [{ id: 1 }, { id: 2 }], children: [{ id: 1, parent_id: 1 }, { id: 2, parent_id: 1 }] };

// [name (the row of the spec), sources, body, expected texts of .r, { data, query, notices }]
const CASES = [
    ['1 count', ALL, each('authors', '{authors.books._length}|{authors.books._total}'), ['1|1', '2|2', '0|0']],
    ['2 nested list', ALL, each('authors', '{authors.name}:<i data-t-list="authors.books">[{authors.books.title}]</i>'), ['森:[灯台]', '林:[台所][星]', '原:']],
    ['3 inside the nested list', ALL, each('authors', '<i data-t-list="authors.books">{authors.books._index + 1}-{authors.books.author.name} </i>'), ['1-森', '1-林 2-林', '']],
    ['4 back and forth', ALL, each('books', '{books.author.books._length}'), ['1', '2', '2', '']],
    ['5 data-t-if', ALL, each('authors', '<i data-t-if="authors.books">a</i><i data-t-if="!authors.books._length">b</i><i data-t-if="authors.books._length:gte=2">c</i>'), ['a', 'ac', 'b']],
    ['6 arithmetic', ALL, each('authors', '{authors.books._length + 1}'), ['2', '3', '1']],
    ['7 one record expands', ALL, each('authors', '{authors.books.title}'), ['灯台', '', '']],
    ['8 the relation itself is no text', ALL, each('authors', '{authors.books}<i data-t-list="authors.books">{authors.books}</i>') + each('categories', '{categories.parent} {categories.children.0}'), ['', '', '', '', '', '']],
    ['8 a relation at the end of another', ALL, each('authors', '{authors.books.author}<i title="{authors.books.author}"></i>') + each('authors', '{authors.books.author | default: "-"}'), ['', '', '', '-', '-', '-']],
    ['8 the record of a foreign key, as before', ALL, each('books', '{books.author}'), ['[object Object]', '[object Object]', '[object Object]', '']],
    ['8 in a scope', ALL, each('categories', '<i data-t-scope="categories.parent">{categories.parent} {name}</i>'), ['', '本', '本']],
    ['9 default', ALL, each('authors', "{authors.books | default: 'なし'}") + each('categories', "{categories.parent | default: 'なし'}"), Array(6).fill('なし')],
    ['10 parent', ALL, each('categories', '{categories.parent.name}'), ['', '本', '本']],
    ['11 children', ALL, each('categories', '{categories.children._length}<i data-t-list="categories.children">{categories.children.name}</i>'), ['2小説詩', '0', '0']],
    ['11 no parent_id at all: an ordinary name', ['authors'], each('authors', '{authors.children._length}'), ['', '', '']],
    ['12 one record, scope', [AUTHOR2, 'books'], one('{author.books._length}') + '<div data-t-scope="author">' + one('{author.books._length}') + '</div>', ['2', '2']],
    ['13 a short name in a scope is the whole source', [AUTHOR2, 'books'], '<div data-t-scope="author">' + one('{books._length}') + '</div>', ['4']],
    ['14 rows of any name', ['countryFilter=authors?country={?country}', 'books'], each('countryFilter', '{countryFilter.books._length}'), ['1', '2', '0']],
    ['15 another name', ['authors', 'bookList=books', 'topReviews'], each('topReviews', '{topReviews.book.title}') + each('authors', '{authors.books._length}'), ['星', '1', '2', '0'], { data: { topReviews: [{ id: 1, book_id: 3 }] } }],
    ['16 a source with a condition, by its name', ['authors', 'books', 'newBooks=books?id:gte=3'], each('authors', '{authors.newBooks._length}/{authors.books._length}'), ['0/1', '1/2', '0/0']],
    ['17 the name comes first', ['authors', 'books=books?_limit=1', 'allBooks=books'], each('authors', '{authors.books._length}'), ['1', '0', '0'], { notices: [part('authors.books', 'books')] }],
    ['18 only one with a condition', ['authors', 'newBooks=books?id:gte=3'], each('authors', '{authors.books._length}'), ['', '', ''], { notices: [narrowed('authors.books', 'books')] }],
    ['18 only two with conditions', ['authors', 'newBooks=books?id:gte=3', 'oldBooks=books?id:lt=3'], each('authors', '{authors.books._length}'), ['', '', ''], { notices: [narrowed('authors.books', 'books')] }],
    ['19 no records', ['authors', 'books'], each('authors', '{authors.books._length}'), ['0', '0', '0'], { data: { books: [] } }],
    ['19 not loaded', ['authors'], each('authors', '{authors.books._length}<i data-t-list="authors.books">x</i>'), ['', '', ''], { notices: [unknown('authors.books', 'books')] }],
    ['20 no foreign key', ['authors', 'books=books?_fields=title'], each('authors', '{authors.books._length}'), ['', '', ''], { notices: [noKey('authors.books', 'books', 'author_id')] }],
    ['21 two foreign keys', ['authors', 'editors=authors', 'books'], each('editors', '{editors.books._length}') + each('authors', '{authors.books._length}'), ['0', '1', '0', '1', '2', '0']],
    ['22 the second one not used yet', ['authors', 'editors=authors', 'books=books?_fields=author_id'], each('editors', '{editors.books._length}'), ['1', '2', '0'], { notices: [other('editors.books', 'author_id', 'books', 'editor_id')] }],
    ['23 the page of one book', ['book=books?id=2&_limit=1', 'authors'], one('{book.author.name}') + one('{book.author.books._length}'), ['林', ''], { notices: [narrowed('book.author.books', 'books')] }],
    ['24 with all the books', ['book=books?id=2&_limit=1', 'authors', 'books'], one('{book.author.name}') + one('{book.author.books._length}'), ['林', '2']],
    ['25 the page of one category', ['category=categories?id=2&_limit=1'], one('{category.parent.name}') + one('{category.children._length}'), ['', ''], { notices: [narrowedSelf('category.parent', 'categories'), narrowedSelf('category.children', 'categories')] }],
    ['26 with all of them, id 2', ['category=categories?id=2&_limit=1', 'all=categories?_sort=name'], one('{category.parent.name}') + one('{category.children._length}'), ['本', '0']],
    ['26 with all of them, id 1', ['category=categories?id=1&_limit=1', 'categories'], one('{category.parent.name}') + one('{category.children._length}'), ['', '2']],
    ['27 the name is taken by one record', ['categories=categories?id=1'], one('{categories.children._length}'), [''], { notices: [narrowedSelf('categories.children', 'categories', 'all_categories')] }],
    ['27 the name is taken by a _limit', ['categories=categories?_limit=1'], one('{categories.children._length}'), [''], { notices: [narrowedSelf('categories.children', 'categories', 'all_categories')] }],
    ['27b and another name has all', ['categories=categories?id=1', 'allCategories=categories'], one('{categories.children._length}'), ['2']],
    ['27c an ordinary condition', ['categories=categories?name:ne=詩'], each('categories', '{categories.children._length}'), ['1', '0']],
    ['28 data named children', ['parents', 'children'], each('parents', '{parents.children._length}'), ['2', '0'], { data: FAMILY }],
    ['29 hides the children of others', ['categories', 'children'], each('categories', '{categories.children._length}'), ['', '', ''], { data: FAMILY, notices: [noKey('categories.children', 'children', 'category_id')] }],
    ['30 singular forms', ['movies', 'boxes', 'categories', 'items'], one('{movies.items._length}/{boxes.items._length}/{categories.items._length}'), ['2/1/1'], { data: ITEMS }],
    ['31 authorId', ['authors', 'books'], each('authors', '{authors.books._length}'), ['1', '2', '0'], { data: booksWith([{ authorId: 1 }, { authorId: '2' }, { authorId: 2 }, { authorId: '' }]) }],
    ['31 a list of ids is not followed', ['authors', 'books'], each('authors', '{authors.books._length}'), ['0', '1', '0'], { data: booksWith([{ author_id: [1] }, { author_id: [1, 2] }, { author_id: 2 }, {}]) }],
    ['32 the field of the record wins', ['authors', 'books'], each('authors', '{authors.books}|{authors.books._length}'), ['多数|2', '|', '|0'], { data: { authors: [{ id: 1, books: '多数' }, { id: 2, books: null }, { id: 3 }] } }],
    ['33 circular data', ['categories'], each('categories', '{categories.parent.parent.parent.name}'), ['A', 'C', 'B'], { data: { categories: [{ id: 1, name: 'A', parent_id: 1 }, { id: 2, name: 'B', parent_id: 3 }, { id: 3, name: 'C', parent_id: 2 }] } }],
    ['33 back and forth', ['authors', 'books'], each('authors', '{authors.books.author.books.author.name}') + each('books', '{books.author.books.author.books._length}'), ['森', '', '', '1', '', '', '']],
    ['33 its own parent, nested lists', ['categories'], each('categories', '<i data-t-list="categories.children">{categories.children.name}<b data-t-list="categories.children.children">({categories.children.children.name})</b></i>'), ['A(A)(B)B', ''], { data: { categories: [{ id: 1, name: 'A', parent_id: 1 }, { id: 2, name: 'B', parent_id: 1 }] } }],
    ['33 parents of each other, nested lists', ['categories'], each('categories', '<i data-t-list="categories.children">{categories.children.name}<b data-t-list="categories.children.children">({categories.children.children.name})</b></i>'), ['B(A)', 'A(B)'], { data: { categories: [{ id: 1, name: 'A', parent_id: 2 }, { id: 2, name: 'B', parent_id: 1 }] } }],
    ['34 a relation without its source', ['products'], one('{products.brand.name}'), [''], { data: { products: [{ id: 1, name: 'x', brand_id: 1 }] }, notices: [lacks('products.brand', 'brands')] }],
    ['34 only one with a condition', ['products', 'top=brands?_limit=1'], one('{products.brand.name}'), [''], { data: { products: [{ id: 1, brand_id: 2 }], brands: [{ id: 1, name: 'b' }] }, notices: [narrowed('products.brand', 'brands')] }],
    ['an empty foreign key is still one', ['products', 'brand=brands?id=1'], each('products', '{products.brand.name} {products.brand._length}'), ['', ''], { data: { products: [{ id: 1, brand_id: null }, { id: 2, brandId: '' }], brands: [{ id: 1, name: 'b' }] } }],
    ['the suggested name is a natural plural', ['products'], one('{products.category.name} {products.box.name} {products.day.name}'), [''], { data: { products: [{ id: 1, category_id: 1, box_id: 1, day_id: 1 }] }, notices: [lacks('products.category', 'categories'), lacks('products.box', 'boxes'), lacks('products.day', 'days')] }],
    ['35 forms follow no relation', ['category=categories?id=2&_limit=1', 'categories', AUTHOR2, 'bookList=books'], '<div data-t-scope="category"><input class="r" name="parent"></div><div data-t-scope="author"><input class="r" name="books"></div>', ['', '']],
    ['36 forms, a source of the name', [AUTHOR2, 'books'], '<div data-t-scope="author"><input class="r" name="books"></div>', [String(DATA.books)]],
    ['37 what has no source', [...ALL, 'category=categories?id=2&_limit=1'], '<div data-t-scope="category">' + one('{parent.name}') + '</div>' + each('authors', '{authors.meta.books} {authors.meta.books._length}') + one('{_sys.query.author.name}'), ['', '', '', '', '森'], { query: { author_id: '1' }, data: { authors: [{ id: 1, name: '森', meta: { id: 1 } }, { id: 2 }, { id: 3 }] } }],
    ['39 names and ids of objects', ['authors', 'books'], each('authors', '{authors.__proto__} {authors.constructor} {authors.books._length}'), ['1', '0'], { data: { authors: [{ id: '__proto__' }, { id: 'toString' }], books: [{ id: 1, author_id: '__proto__' }] } }],
    ['40 a feed, by its source name', ['authors=https://example.com/feed', 'books'], one('{authors.books._length}'), ['1'], { data: { feed: [{ id: 1, title: 't' }] } }],
    ['40 a feed has no data name', ['news=https://example.com/feed', 'books'], one('{news.books._length}'), [''], { data: { feed: [{ id: 1, title: 't' }] }, notices: [noKey('news.books', 'books', 'new_id')] }],
    ['a scope hides a source with a field of its name', ['author=authors?_limit=1', 'books', 'shelves'], '<div data-t-scope="author">' + one('{books.shelves._length}') + '</div>', [''], { data: { authors: [{ id: 1, books: { id: 9 } }], shelves: [{ id: 1, book_id: 9 }] } }],
    ['a source of the body counts from its place on', [AUTHOR2], one('{author.books._length}') + link('books') + one('{author.books._length}'), ['', '2'], { notices: [unknown('author.books', 'books')] }],
    ['a source inside a row stays in it', ['authors'], each('authors', `<b data-t-if="authors.id=1">${link('books')}<u>{authors.books._length}</u></b><i data-t-if="authors.id=2">{authors.books._length}</i>`), ['1', '', ''], { notices: [unknown('authors.books', 'books')] }],
    ['fields that only some records have', ['authors'], each('authors', '{authors.tags._length} {authors.nick}'), ['2', '', ''], { data: { authors: [{ id: 1, tags: ['a', 'b'] }, { id: 2 }, { id: 3 }] } }]
];

for (const [mode, run] of [['ssr', ssr], ['csr', browser]]) {
    describe(`relations in both directions (${mode})`, () => {
        for (const [name, sources, body, expected, o = {}] of CASES) {
            test(name, async () => {
                const { doc, notices } = await run(pageOf(sources, body), { data: { ...DATA, ...o.data }, query: o.query || {} });
                assert.deepStrictEqual(results(doc), expected);
                assert.deepStrictEqual(notices, mode === 'ssr' ? o.notices || [] : []);
            });
        }

        for (const order of [['authors', 'editors=authors'], ['editors=authors', 'authors']]) {
            test(`38 one array under two names (${order.join(', ')})`, async () => {
                const body = each('authors', '{authors.books._length}') + each('editors', '{editors.books._length}');
                const fetcher = async (href) => DATA[entityOf(href)];
                const { doc } = await run(pageOf([...order, 'books'], body), { data: DATA, query: {}, fetcher });
                assert.deepStrictEqual(results(doc), ['1', '2', '0', '0', '1', '0']);
            });
        }
    });
}

describe('notices to the author', () => {
    const notices = async (sources, body, o = {}) => (await ssr(pageOf(sources, body), { data: { ...DATA, ...o.data }, query: o.query || {} })).notices;

    test('a name from the visitor gives none; one the author wrote inside { } does', async () => {
        const query = { x: 'author.zines._length' };
        assert.deepStrictEqual(await notices([AUTHOR2], '<b data-t-if="author.zines._length">a</b>'), [unknown('author.zines', 'zines')]);
        assert.deepStrictEqual(await notices([AUTHOR2], '<b data-t-if="{?x}">a</b><b data-t-if="{?x}=1">a</b>', { query }), []);
        assert.deepStrictEqual(await notices([AUTHOR2], '<b data-t-if="{author.books._length}=1">a</b>'), [unknown('author.books', 'books')]);
    });

    test('none with a name that could break the log', async () => {
        assert.deepStrictEqual(await notices([AUTHOR2], one('{author.a&lt;b._length}') + one('{author.a\nb._length}') + one(`{author.${'x'.repeat(101)}._length}`)), []);
        assert.deepStrictEqual(await notices([AUTHOR2], one('{author.本棚._length}')), [unknown('author.本棚', '本棚')]);
    });

    test('each once, and no more than 1000', () => {
        const lines = [];
        const notice = Bracify.relationNotices((line) => lines.push(line));
        for (let i = 0; i < 1500; i++) { notice('n' + i); notice('n' + i); }
        assert.strictEqual(lines.length, 1000);
        assert.strictEqual(lines[0], '[Bracify] WARNING: n0');
    });
});

test('the records are read once, however many rows ask for them', async () => {
    const books = 2000;
    const readsWith = async (authors) => {
        const reads = { books: 0, authors: 0 };
        const data = {
            authors: Array.from({ length: authors }, (_, i) => ({ id: i + 1, get parent_id() { reads.authors++; return i; } })),
            books: Array.from({ length: books }, (_, i) => ({ id: i + 1, get author_id() { reads.books++; return i % 10 + 1; } }))
        };
        const { doc } = await ssr(pageOf(['authors', 'books'], each('authors', '{authors.books._length} {authors.parent.id} {authors.children._length}'
            + '<i data-t-list="authors.children"> {authors.children.id}<b data-t-list="authors.children.books">.</b></i><u data-t-list="authors.books"></u>')),
        { query: {}, fetcher: async (href) => data[entityOf(href)] });
        assert.strictEqual(results(doc)[1], books / 10 + ' 1 1 3' + '.'.repeat(books / 10));
        return reads;
    };
    const few = await readsWith(20), many = await readsWith(200);
    assert.ok(few.books <= books * 8, `${few.books} reads`);
    assert.strictEqual(many.books, few.books);
    assert.ok(many.authors <= few.authors * 11, `${few.authors} -> ${many.authors} reads`);
});

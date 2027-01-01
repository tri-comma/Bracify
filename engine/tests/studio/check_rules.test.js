import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// The check of the HTML (#130, docs/ja/studio.md "チェック"): what each rule finds, and what it must not find.

const require = createRequire(import.meta.url);
const { check, LIMITS } = require('../../server/check/index.cjs');
const { isNear } = require('../../server/check/rules.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const { readInclude } = require('../../server/public-path.cjs');
const Projects = require('../../server/studio-projects.cjs');
const Templates = require('../../server/studio-templates.cjs');
const i18n = require('../../server/studio-i18n/index.cjs');
const { TEMPLATES_SRC, tempDir, removeTempDirs, snapshot } = require('../helpers/studio.cjs');
const ROOT = path.resolve(TEMPLATES_SRC, '..');
const warn = console.warn;
console.warn = () => { }; // the engine reports circular includes
after(async () => { console.warn = warn; i18n.choose('auto'); await removeTempDirs(); });

const write = (dir, files) => {
    for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
    }
    return dir;
};
const project = (files) => write(tempDir('bracify-check-'), files);
// "E rule file:line" of everything found
const run = async (files, options) => {
    const r = await check(typeof files === 'string' ? files : project(files), options);
    return { ...r, found: r.items.map(i => `${i.level === 'error' ? 'E' : 'W'} ${i.rule} ${i.file}:${i.line}`) };
};
const ARTICLES = '<link data-t-source="articles" href="_sys/data/articles.json">';
const page = (body, { head = ARTICLES, script = '<script src="/bracify.js"></script>' } = {}) => `<!DOCTYPE html>\n<html>\n<head>${script}${head}</head>\n<body>\n${body}\n</body>\n</html>\n`;
const DATA = { '_sys/data/articles.json': [{ id: '1', title: 'A', author_id: 'x' }, { id: '2', title: 'B', price: 3 }] };
// What one page gives. The body starts on line 5.
const of = async (body, options, files = {}) => (await run({ ...DATA, 'index.html': page(body, options), ...files })).found;

const finds = (title, cases) => test(`finds: ${title}`, async () => {
    for (const [expected, body, options, files] of cases) assert.deepStrictEqual(await of(body, options, files), [].concat(expected), body);
});
const passes = (title, cases) => test(`does not find: ${title}`, async () => {
    for (const [body, options, files] of cases) assert.deepStrictEqual(await of(body, options, files), [], body);
});

finds('names of data', [
    ['E name index.html:5', '<p>{artcles.title}</p>'],
    ['E name index.html:6', '<p>\n{artcles.title} {artcles.price}</p>'],
    ['E name index.html:6', '<a\nhref="?id={artcles.id}">x</a>'],
    ['W name index.html:5', '<p>{products.title}</p>'],
    ['W name index.html:5', '<p>{products | json}</p>'],
    ['W name index.html:5', '<p>{products.price * 2}</p>'],
    ['E name index.html:5', '<ul><li data-t-list="articles">{title}</li></ul>'],
    ['E name index.html:5', '<ul><li data-t-list="articles"><code>{title}</code></li></ul>'],
    ['W name index.html:5', '<p>{Article}</p>'],
    ['E list-name index.html:5', '<ul><li data-t-list="artcles">{artcles.title}</li></ul>'],
    ['E list-name index.html:5', '<ul><li data-t-list="products">x</li></ul>'],
    ['E scope-name index.html:5', '<div data-t-scope="artcle"><h1>{title}</h1></div>'],
    ['E scope-name index.html:5', '<div data-t-scope="artcle"><h1>{artcle.title}</h1></div>'],
    ['W if-name index.html:5', '<p data-t-if="products">{products.title}</p>'],
    ['W if-name index.html:5', '<p data-t-if="products.x=1 articles">x</p>'],
    ['W if-name index.html:5', '<p data-t-if="!artcles">x</p>']
]);
passes('names of data', [
    ['<p>{foo} {1} {a b} function(){return}</p><code>{article.title}</code><pre>{artcles.title}</pre> \\{article.title} {{ article.title }}'],
    ['<p>{?q} {_sys.today} {_sys.query.x} {articles._length} {articles.0.title}</p>'],
    ['<script>const f = {artcles.title};</script><style>a{artcles.b}</style><b onclick="x={artcles.y}">x</b>'],
    ['<div data-t-scope="articles"><p>{title} {anything.x}</p><i data-t-list="tags">{y}</i></div>'],
    ['<form data-t-scope="article" method="post" action="/_sys/data/articles.json"><input name="title">{_sys.errors.title}<button>x</button></form>'],
    ['<p data-t-if="!products">x</p><p data-t-if="_sys.query.q">x</p>'],
    ['<template><p>{artcles.title}</p><p data-t-if="a==b"></p><div data-t-include="_parts/none.html"></div></template>'],
    ['<p>{menu.0.name}</p><i data-t-list="menu">{menu.name}</i>', {}, { 'mock-data.json': { menu: [{ name: 'x' }] } }],
    ['<p>{shop.items.title}</p>', { head: '<link data-t-source="shop.items" href="_sys/data/articles.json">' }],
    // The page puts data of its own in
    ['<p>{artcles.title}</p><script>window.__BRACIFY_DATA__ = {}</script>']
]);

test('names that look alike', () => {
    for (const [a, b] of [['article', 'articles'], ['category', 'categories'], ['Articles', 'articles'], ['artcles', 'articles'], ['aritcles', 'articles'], ['box', 'Box'], ['authros', 'authors']]) assert.ok(isNear(a, b) && isNear(b, a), `${a} ${b}`);
    for (const [a, b] of [['tag', 'tags'], ['new', 'news'], ['site', 'menu'], ['item', 'team'], ['article', 'author'], ['x', 'y'], ['products', 'projects2']]) assert.ok(!isNear(a, b), `${a} ${b}`);
});

// The engine takes the element out, so nothing inside it is used
const EDIT = '<form data-t-scope="article" method="post" action="/_sys/data/articles.json"><h2 data-t-if="article">{article.title}</h2><h2 data-t-if="!article">New</h2><ul data-t-if="article.tags"><li data-t-list="article.tags">{article.tags}</li></ul><input name="title"></form>';
passes('inside an element that is taken out', [[EDIT]]);
// The edit form copied for a new record: the list is not shown, the rest works
const NEW_FORM = (list, more = '') => `<form data-t-scope="article" method="post" action="/_sys/data/articles.json"><input name="title">${list}${more}</form>`;
finds('a scope without data that only a list needs', [
    ['W scope-name index.html:5', NEW_FORM('<i data-t-list="article.tags">{article.tags}</i>')],
    [['W list-name index.html:5', 'W scope-name index.html:5'], NEW_FORM('<i data-t-list="tags">{tags}</i>')],
    ['E scope-name index.html:5', NEW_FORM('<i data-t-list="article.tags">{article.tags}</i>', '<b>{article.title}</b>')]
]);
finds('an element that is taken out, but nothing inside it', [
    ['W if-name index.html:5', '<div data-t-if="false"><p data-t-list="old">{old.a}</p></div>'],
    ['W if-name index.html:5', '<div data-t-if="article"><form data-t-scope="category">{category.name}</form></div>'],
    ['W if-name index.html:5', `<div data-t-if="debug"><p data-t-if="late">{late.title}{artcles.title}</p></div><link data-t-source="late" href="_sys/data/articles.json">`],
    ['E list-name index.html:5', '<p data-t-list="artcles" title="{old.a}">{artcles.title}{title}<i data-t-list="old">{old.x}</i></p>'],
    // It stays: the value is another one, or has an empty one
    [['E name index.html:5', 'W if-name index.html:5'], '<p data-t-if="products:ne=1">{artcles.title}</p>'],
    [['E name index.html:5', 'W if-name index.html:5'], '<p data-t-if="products.x=1,">{artcles.title}</p>'],
    ['E name index.html:5', '<p data-t-if="!products">{artcles.title}</p>']
]);

finds('data used before its source', [
    ['E source-order index.html:5', '<ul><li data-t-list="books">{books.title}</li></ul><link data-t-source="books" href="_sys/data/books.json">'],
    ['W source-order index.html:5', '<p>{books.title}</p><link data-t-source="books" href="_sys/data/books.json">'],
    ['W source-order index.html:3', '<p>{articles.title}</p>', { head: `<title>{articles.title}</title>${ARTICLES}` }]
]);
passes('data used before its source', [[`<p>{articles.title}</p>${ARTICLES}`]]);

finds('fields', [
    ['W field-name index.html:5', '<p>{articles.titel}</p>'],
    ['W field-name index.html:5', '<ul><li data-t-list="articles">{articles.titel | uppercase}</li></ul>']
]);
passes('fields', [
    ['<p>{articles.price} {articles.author.name} {articles.author_id} {articles._created_at} {articles.id} {articles.length}</p>'],
    ['<form method="post" action="/_sys/data/articles.json"><textarea name="body"></textarea><input name="meta.isbn"><input type="password" name="pin"></form>{articles.body} {articles.meta.x} {articles.pin}'],
    ['<form method="post" action="/_sys/data/articles.json"><input name="{f.name}"></form>{articles.body}', { head: `${ARTICLES}<link data-t-source="f" href="_sys/data/f.json">` }],
    ['<p>{articles.subtitle | default: \'-\'}</p>'],
    ['<p>{books.any}</p>', { head: '<link data-t-source="books" href="_sys/data/books.json">' }],
    ['<p>{x.any}</p>', { head: '<link data-t-source="x" href="_sys/data/{?t}.json">' }],
    ['<p>{articles.books._length}</p>', { head: `${ARTICLES}<link data-t-source="books" href="_sys/data/books.json">` }],
    ['<p>{articles.any}</p>', {}, { '_sys/data/articles.json': [] }]
]);
test('fields that only data.db has, or that cannot be known', async () => {
    const files = { ...DATA, 'index.html': page('<p>{articles.note}</p>') };
    const stored = (fields, more) => ({ database: { failed: false, entities: { articles: { count: 1, isSingle: false, isUnreadable: false, fields, ...more } } } });
    assert.deepStrictEqual((await run(files, stored(['note']))).found, []);
    assert.deepStrictEqual((await run(files, stored(['other']))).found, ['W field-name index.html:5']);
    assert.deepStrictEqual((await run(files, stored([], { count: 5001 }))).found, []);
    assert.deepStrictEqual((await run(files, stored([], { isUnreadable: true }))).found, []);
    assert.deepStrictEqual((await run(files, { database: { failed: false, isRouted: true, entities: {} } })).found, []);
    const r = await run(files, { database: { failed: true, entities: {} } });
    assert.deepStrictEqual([r.found, r.skipped], [[], [{ reason: 'database', file: '' }]]);
    const broken = await run({ ...files, '_sys/data/articles.json': '[{' });
    assert.deepStrictEqual([broken.found, broken.skipped], [[], [{ reason: 'data', file: '_sys/data/articles.json' }]]);
});

const source = (href) => ['<p>x</p>', { head: `<link data-t-source="x" ${href === null ? '' : `href="${href}"`}>` }];
finds('data source addresses', ['../_sys/data/a.json', './_sys/data/a.json', '//_sys/data/a.json', '_sys/data/a.json ', '_sys/data/a.js', '_sys/data/記事.json', '_sys/data/_a.json', '_sys/data/a.json#x', 'data/a.json', null, 'https://example.com/{?x}.xml'].map(href => ['E source-href index.html:3', ...source(href)]));
passes('data source addresses', ['/_sys/data/articles.json', '_sys/data/{?t}.json', '_sys/data/a.json?x={?x}&_limit=3', 'https://example.com/feed.xml'].map(source));

const PART = '<p>part</p>';
finds('includes', [
    ['E include-missing index.html:5', '<div data-t-include="_parts/none.html"></div>'],
    ['E include-refused index.html:5', '<div data-t-include="../a.html"></div>'],
    ['E include-refused index.html:5', '<div data-t-include="_sys/data/articles.json"></div>'],
    ['E include-refused index.html:5', '<div data-t-include="https://example.com/a.html"></div>'],
    ['E include-refused index.html:5', '<div data-t-include="_parts"></div>', {}, { '_parts/a.html': PART }],
    ['E include-circular _parts/b.html:1', '<div data-t-include="_parts/a.html"></div>', {}, { '_parts/a.html': '<div data-t-include="_parts/b.html"></div>', '_parts/b.html': '<div data-t-include="./_parts/a.html"></div>' }],
    ['W include-visitor index.html:5', '<div data-t-include="{?p}"></div>'],
    ['W include-visitor index.html:5', '<div data-t-include="_parts/{ _sys.query.p }.html"></div>'],
    ['W content-unmatched index.html:6', '<div data-t-include="_parts/l.html">\n<p data-t-content="mian">x</p></div>', {}, { '_parts/l.html': '<main data-t-content="main"></main>' }],
    ['W content-unmatched index.html:5', '<div data-t-include="_parts/a.html"><p data-t-content="main">x</p></div>', {}, { '_parts/a.html': PART }]
]);
passes('includes', [
    ['<div data-t-include="/_parts/a.html"></div><div data-t-include="./_parts/a.html"></div><div data-t-include="_parts/empty.html"></div>', {}, { '_parts/a.html': PART, '_parts/empty.html': '' }],
    // The content that a layout replaces is never read
    ['<div data-t-include="_parts/l.html">x</div>', {}, { '_parts/l.html': '<main data-t-content><div data-t-include="none.html"></div></main>' }],
    ['<div data-t-include="_parts/a.html"><div data-t-include="none.html"></div></div>', {}, { '_parts/a.html': PART }],
    // Goes around, but ends: the content of the page fills it
    ['<div data-t-include="_parts/a.html"><p>hi</p></div>', {}, { '_parts/a.html': '<section data-t-include="_parts/b.html"><p>IN</p></section>', '_parts/b.html': '<main data-t-content><div data-t-include="_parts/a.html"></div></main>' }],
    ['<div data-t-include="_parts/{articles.part}.html"></div>'],
    ['<div data-t-include="_parts/l.html"><p data-t-content="any">x</p></div>', {}, { '_parts/l.html': '<main data-t-content></main>' }]
]);

finds('conditions', ['articles.status == A', 'articles.x==A', 'articles.x > 3', 'articles.x>3', 'articles && _sys.query.q', 'articles.x = A', 'articles.x!=A', 'articles.x:eq=1', '!articles.x=A', '!articles>x', '!articles.x:ne=foo', '!articles.x:ne=a,b', '=x', '!']
    .map(c => ['E if-format index.html:5', `<p data-t-if="${c.replace(/&/g, '&amp;')}">x</p>`]));
passes('conditions', ['_sys.query.q=', '!articles.x=true,false', '!articles:ne=true', '!products:ne=false', '!articles.x:ne={?q}', '!articles.x:ne=', '!articles:lt=1', '!articles.price:gte=3', 'articles.a:ne=x&gt;y', 'articles.a=x:y', 'articles.price:gte=3 articles.price:lt=5', 'articles.id={?id}', '{?flag}', 'articles.a={articles.b | default: \'x y\'}']
    .map(c => [`<p data-t-if="${c}">x</p>`]));

finds('pipes', [
    ['E pipe-name index.html:5', '<p>{articles.title | upper}</p>'],
    ['E pipe-name index.html:5', '<p title="{?q | trim}">x</p>'],
    ['E pipe-name index.html:5', '<p>{articles.title | truncate: 3 | Uppercase}</p>']
]);
passes('pipes', [['<ul><li data-t-list="articles">{articles.title | uppercase | }</li></ul>{articles._length | } {articles.title | default: \'a | b\' | lines}']]);

const form = (attrs, body = '', script) => [`<form ${attrs}>${body}<button>x</button></form>`, script === undefined ? {} : { script }];
const OWN = '<script src="/bracify.js"></script><script>go()</script>';
finds('forms', [
    ['E form-action index.html:5', ...form('method="post" action="/x/_sys/data/articles.json"')],
    ['E form-action index.html:5', ...form('method="post" action="/_sys/data/articles.js"')],
    ['E form-entity index.html:5', ...form('method="post" action="/_sys/data/記事.json"')],
    ['E form-method index.html:5', ...form('action="/_sys/data/articles.json"')],
    ['W form-method index.html:5', ...form('action="/_sys/data/articles.json"', '', OWN)],
    ['W form-method index.html:5', ...form('onsubmit="go()" action="/_sys/data/articles.json"')],
    ['E form-id index.html:5', ...form('method="post" action="/_sys/data/articles.json?_method=PUT"', '<input name="title">')],
    ['W form-id index.html:5', ...form('method="post" action="/_sys/data/articles.json?_method=PUT"', '<input name="title">', OWN)],
    ['W public-write index.html:5', ...form('method="post" data-t-access="public" action="/_sys/data/articles.json?_method=PUT"', '<input name="id">')],
    ['W public-write index.html:5', ...form('method="post" data-t-access="public" action="/_sys/data/articles.json?_method=DELETE&id={?id}"')]
]);
test('finds: a form in a page inside a folder', async () => {
    const f = '<form method="post" action="_sys/data/articles.json"><input name="title"></form>';
    assert.deepStrictEqual((await run({ 'sub/x.html': page(f) })).found, ['E form-action sub/x.html:5']);
    for (const base of ['/', '{site.root}']) assert.deepStrictEqual((await run({ 'sub/x.html': page(f, { head: `<link data-t-source="site" href="_sys/data/site.json"><base href="${base}">` }) })).found, [], base);
    // 404.html is shown under any address
    assert.deepStrictEqual((await run({ '404.html': page(f, { script: '<script src="bracify.js"></script>' }) })).found, []);
});
const PUT = 'method="post" action="/_sys/data/articles.json?_method=PUT"';
passes('forms', [
    form('method="POST" action="_sys/data/articles.json?_method=PUT&id={?id}"'),
    form(PUT, '<input type="hidden" name="id">'), form(PUT, '<button name="id" value="a1">x</button>'),
    [`<form id="f" ${PUT}></form><input form="f" name="id">`],
    form(PUT, '<div data-t-include="{?p}.html"></div>').map((v, i) => (i ? v : v.replace('{?p}', '{articles.title}'))),
    form(PUT, '<input name="{articles.title}">'),
    form('action="/_sys/data/articles.json"', '<button formmethod="post">x</button>'),
    ['<form id="f" action="/_sys/data/articles.json"></form><button form="f" formmethod="post">x</button><button form="f" formaction="/x">x</button>'],
    form('method="post" action="/_sys/data/{articles.title}.json"'), form('method="post" action="https://example.com/_sys/data/a.json"'),
    form('method="dialog" action="/_sys/data/articles.json"'), form('action="/search.html"'),
    form('method="post" data-t-access="public" action="/_sys/data/articles.json?_method=PUT"', '<input name="id"><input type="password" name="pin">'),
    [`<form ${PUT}><input name="title"></form>`, {}, { '_sys/data/articles.json': { title: 'only one' } }]
]);
test('an update form without an id is right for data with one record in data.db', async () => {
    const files = { 'index.html': page(`<form ${PUT}><input name="title"></form>`) };
    const database = { failed: false, entities: { articles: { count: 1, isSingle: true, fields: ['title'] } } };
    assert.deepStrictEqual((await run(files, { database })).found, []);
    assert.deepStrictEqual((await run(files)).found, ['E form-id index.html:5']);
});

const CONTACT = { 'contact.html': page('<form method="post" data-t-access="public" action="/_sys/data/contacts.json"><input name="name"><input type="email" name="mail"></form>', { head: '' }) };
const INBOX = '<link data-t-source="contacts" href="_sys/data/contacts.json">';
const MEMBER_FORM = { 'contact.html': '<form method="POST" action="_sys/data/contacts.json" data-t-access="user"><input type="email" name="mail"></form>' };
const MEMBERS = { '_sys/settings.json': { version: 1, members: 'open' } }; // the site takes members
const access = (content) => ({ head: `<meta name="bracify-access" content="${content}">` });
finds('who may open and send (#112)', [
    ['W access-value index.html:3', 'x', access('members')],
    ['W access-value index.html:3', 'x', access('')],
    ['W access-value index.html:5', '<form method="POST" action="_sys/data/artcles.json" data-t-access="member"><input name="v"></form>'],
    ['W access-value index.html:5', '<form method="POST" action="_sys/data/artcles.json" data-t-access="public user"><input name="v"></form>'],
    ['W access-value index.html:5', '<form method="POST" action="_sys/data/artcles.json?_method=PUT" data-t-access="user"><input type="hidden" name="id"><input name="v"></form>'],
    ['W access-value index.html:5', '<form method="POST" action="_sys/data/artcles.json?_method=DELETE" data-t-access="user"><input type="hidden" name="id"></form>']
]);
passes('who may open and send (#112)', [
    ...['admin', 'User', 'user, admin', '{level}'].map(v => ['x', access(v)]),
    ...['public', ' User '].map(v => [`<form method="POST" action="_sys/data/artcles.json" data-t-access="${v}"><input name="v"></form>`, {}, MEMBERS]),
    ['<p data-t-if="_sys.user.role=user">{_sys.user.name} {_sys.user.id} {_sys.user.email}</p>'],
    ...require('../helpers/members.cjs').docsHtml().filter(h => !h.includes('...')).map(h => (h.includes('<head>') ? ['x', { head: h.replace(/<\/?head>/g, '') }, MEMBERS] : [h.replace('/_sys/data/reservations.json', '_sys/data/artcles.json').replace(/(action|href|data-t-redirect)="\/(?!_sys)[^"]*"/g, '$1="/"'), {}, MEMBERS]))
]);
const PUT_FORM = (attrs, action = '_sys/data/artcles.json?_method=PUT') => `<form method="POST" action="${action}" ${attrs}><input type="hidden" name="id"><input name="v"></form>`;
const READ = (value) => ({ head: `<link data-t-source="artcles" href="_sys/data/artcles.json" data-t-read="${value}">` });
finds('the records of a member (#113)', [
    ['W access-value index.html:5', '<form method="POST" action="_sys/data/artcles.json" data-t-access="owner"><input name="v"></form>', {}, MEMBERS],
    ['W members-closed index.html:5', PUT_FORM('data-t-access="owner"')],
    ['W members-closed index.html:5', '<form method="POST" action="_sys/data/artcles.json" data-t-access="user"><input name="v"></form>'],
    ['W members-closed index.html:3', 'x', READ('owner')],
    ['W public-closed index.html:5', PUT_FORM('data-t-access="public"'), READ('admin')],
    ['W public-closed index.html:5', PUT_FORM('data-t-access="public"', '_sys/data/artcles.json?_method=DELETE') + PUT_FORM('data-t-access="owner"'), {}, MEMBERS],
    ['W read-value index.html:3', 'x', READ('members')],
    ['W read-value index.html:3', 'x', READ('')],
    ['W read-place index.html:5', '<div data-t-read="owner">x</div>', {}, MEMBERS],
    ['W read-place index.html:3', 'x', { head: '<link data-t-source="x" href="_sys/data/{?e}.json" data-t-read="admin">' }]
]);
passes('the records of a member (#113)', [
    [PUT_FORM('data-t-access="owner"') + PUT_FORM('data-t-access=" Owner "', '_sys/data/artcles.json?_method=DELETE'), {}, MEMBERS],
    ['<form method="POST" action="_sys/data/artcles.json" data-t-access="user" data-t-read="owner"><input name="v"></form>', READ(' OWNER '), MEMBERS],
    ['x', READ('Admin')],
    ['x', { head: INBOX }, { 'contact.html': MEMBER_FORM['contact.html'].replace('>', ' data-t-read="owner">'), ...MEMBERS }]
]);
test('data-t-read: two values, and a folder that cannot be read (#113)', async (t) => {
    const two = await run({ ...MEMBERS, 'a.html': page('x', READ('owner')), 'b.html': page('x', READ('admin')) });
    assert.deepStrictEqual(two.found, ['W read-conflict a.html:3', 'W read-conflict b.html:3']);
    const readdir = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', function (dir, ...rest) { if (path.basename(String(dir)) === 'closed') throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return readdir.call(this, dir, ...rest); });
    const files = { ...DATA, 'index.html': page('{articles.title}'), 'closed/x.html': page('x') };
    assert.deepStrictEqual((await run(files)).found, []);
    assert.deepStrictEqual((await run({ ...files, ...MEMBERS })).found, ['W read-unread index.html:3']);
    assert.deepStrictEqual((await run({ ...files, 'r.html': page('x', { head: '<link data-t-source="c" href="_sys/data/other.json" data-t-read="admin">' }) })).found, ['W read-unread index.html:3']);
});
finds('what members sent, on a page that is not for the administrator only', [
    ['W private-list index.html:3', 'x', { head: INBOX }, MEMBER_FORM],
    ['W private-list index.html:4', 'x', { head: `<meta name="bracify-access" content="user">\n${INBOX}` }, MEMBER_FORM]
]);
passes('what members sent, for the administrator', [['x', { head: `<meta name="bracify-access" content="user, admin">\n${INBOX}` }, MEMBER_FORM]]);
finds('what visitors sent', [['W private-list index.html:3', 'x', { head: INBOX }, CONTACT]]);
passes('what visitors sent', [
    ['x', { head: `<meta content="Admin" name="BRACIFY-ACCESS">${INBOX}` }, CONTACT],
    ['x', { head: INBOX.replace('.json', '.json?_fields=name') }, CONTACT],
    ['x', { head: INBOX.replace('.json', '.json?id={?id}') }, CONTACT],
    ['x', { head: INBOX }, { 'contact.html': CONTACT['contact.html'].replace('type="email"', '') }]
]);
const search = (query, input) => [`<form><${input}></form>`, { head: `<link data-t-source="articles" href="_sys/data/articles.json?${query}">` }];
finds('search', [['W search-wildcard index.html:3', ...search('title={?q}', 'input name="q"')], ['W search-wildcard index.html:3', ...search('title={?}', 'input type="search" name="title"')]]);
passes('search', [search('id={?id}', 'input name="id"'), search('category={?category}', 'select name="category"></select'), search('_q={?q}&_q_in=title', 'input name="q"'), search('title:ne={?q}', 'input name="q"'), search('author_id={?id}', 'input name="q"')]);

finds('bracify.js', [['W script-missing index.html:3', '<p>{articles.title}</p>', { script: '' }]]);
passes('bracify.js', [['<p>x</p>', { script: '', head: '' }], ['<p>{articles.title}</p>', { script: '', head: `${ARTICLES}<script src="{articles.title}bracify.js"></script>` }]]);
test('finds: the place of bracify.js in a folder', async () => {
    const at = async (src, head = ARTICLES, files = {}) => (await run({ 'sub/x.html': page('x', { head: `${head}<script src="${src}"></script>`, script: '' }), ...files })).items.map(i => [i.level, i.rule, i.params.path]);
    assert.deepStrictEqual(await at('bracify.js'), [['error', 'script-path', '../bracify.js']]);
    for (const src of ['../bracify.js', '/bracify.js?v=1', 'https://example.com/bracify.js', '{articles.root}/bracify.js']) assert.deepStrictEqual(await at(src), [], src);
    assert.deepStrictEqual(await at('bracify.js', `${ARTICLES}<base href="/">`), []);
    assert.deepStrictEqual(await at('bracify.js', `${ARTICLES}<base href="{articles.root}">`), []);
    assert.deepStrictEqual(await at('bracify.js', ARTICLES, { 'sub/bracify.js': '' }), []);
});

// --- Parts and layouts ---

const LAYOUT = '<header>\n<ul><li data-t-list="crumbs">{crumbs.name}</li></ul></header><main data-t-content></main>';
const inLayout = (head) => `<!DOCTYPE html><html><head><script src="/bracify.js"></script>${head}</head><body data-t-include="_parts/layout.html"><p>x</p></body></html>`;
const CRUMBS = '<link data-t-source="crumbs" href="_sys/data/crumbs.json">';
test('a list of a layout is wrong only when no page has its data, and is said once', async () => {
    assert.deepStrictEqual((await run({ '_parts/layout.html': LAYOUT, 'a.html': inLayout(CRUMBS), 'b.html': inLayout('') })).found, []);
    const none = { '_parts/layout.html': LAYOUT, 'a.html': inLayout(''), 'b.html': inLayout(''), 'c/d.html': inLayout(''), 'e.html': inLayout('') };
    const r = await run(none);
    assert.deepStrictEqual(r.found, ['E list-name _parts/layout.html:2']);
    assert.deepStrictEqual([r.items[0].pages, r.items[0].pageCount], [['a.html', 'b.html', 'c/d.html'], 4]);
    // Another page may have the data when something was not looked at, or an include with a { } may use the part
    assert.deepStrictEqual((await run({ ...none, 'z.html': Buffer.alloc(LIMITS.bytes + 1, ' ') })).found, []);
    assert.deepStrictEqual((await run({ ...none, 'z.html': page('<div data-t-include="_parts/{articles.p}.html"></div>') })).found, []);
    assert.deepStrictEqual((await run({ ...none, 'z.html': inLayout('<script>__BRACIFY_DATA__</script>') })).found, []);
});
test('a page with the element twice does not stand for a page without the problem', async () => {
    const twice = '<p data-t-if="products">{?q}</p>';
    const files = { '_parts/a.html': twice, 'a.html': page('<div data-t-include="_parts/a.html"></div><i data-t-include="_parts/a.html"></i>'), 'b.html': page('<div data-t-include="_parts/a.html"></div>', { head: '<link data-t-source="products" href="_sys/data/p.json">' }) };
    assert.deepStrictEqual((await run(files)).found, []);
    files['b.html'] = files['a.html'];
    assert.deepStrictEqual((await run(files)).found, ['W if-name _parts/a.html:1']);
});
test('a part that shows its elements only on the pages with their data', async () => {
    const ARTICLE = '<link data-t-source="article" href="_sys/data/articles.json?id={?id}">', CATEGORY = '<link data-t-source="category" href="_sys/data/categories.json?id={?c}">';
    const using = (part, ...heads) => run({ '_parts/n.html': part, ...Object.fromEntries(heads.map((head, i) => [`${i}.html`, page('<div data-t-include="_parts/n.html"></div>', { head })])) });
    const CATEGORIES = '<link data-t-source="categories" href="_sys/data/categories.json">';
    for (const attr of ['data-t-if', 'data-t-list']) {
        const crumb = `<p ${attr}="article"><a href="/?c={category.id}">{category.name}</a> &gt; {article.title}</p>`;
        assert.deepStrictEqual((await using(crumb, ARTICLE + CATEGORY, CATEGORIES)).found, [], attr);
    }
    assert.deepStrictEqual((await using(EDIT.replace(/<ul.*<\/ul>/, ''), ARTICLE, ARTICLES)).found, [], 'a form for a new record and for an old one');
    // Whether it is shown is only known at the visit
    assert.deepStrictEqual((await using('<p data-t-if="_sys.query.id">{article.title}</p>', ARTICLE, ARTICLES)).found, ['W name _parts/n.html:1']);
    assert.deepStrictEqual((await using('<div data-t-if="_sys.query.id"><b>{article.title}</b></div>', ARTICLES)).found, ['W name _parts/n.html:1']);
    assert.deepStrictEqual((await using('<div data-t-if="_sys.query.id"><p data-t-scope="artcles">{title}</p></div>', ARTICLES)).found.filter(f => f.includes('scope-name')), ['W scope-name _parts/n.html:1']);
    assert.deepStrictEqual((await using('<p data-t-scope="artcles">{artcles.title}</p>', ARTICLES)).found.filter(f => f.includes('scope-name')), ['E scope-name _parts/n.html:1']);
    // Written in the page itself
    assert.deepStrictEqual(await of('<p data-t-if="_sys.query.id">{artcles.title}</p>'), ['E name index.html:5']);
});
test('a { } of a part is wrong as soon as one page does not have the data', async () => {
    const files = { '_parts/layout.html': '<h1>{artcles.title}</h1><main data-t-content></main>', 'a.html': inLayout(ARTICLES), 'b.html': inLayout('<link data-t-source="artcles" href="_sys/data/articles.json">') };
    const r = await run(files);
    assert.deepStrictEqual([r.found, r.items[0].pages], [['E name _parts/layout.html:1'], ['a.html']]);
});
test('which files are pages', async () => {
    const wrong = '<header><h1>{products.name}</h1><ul><li data-t-list="menu">x</li></ul></header>';
    // Not a page, nor included by one; read by an include with a { }; in a folder with "_"
    assert.deepStrictEqual((await run({ 'loose.html': wrong, '_x/a.html': page(wrong) })).found, []);
    assert.deepStrictEqual((await run({ 'index.html': page('<div data-t-include="pages/{articles.p}.html"></div>'), 'pages/a.html': page(wrong) })).found, []);
    // Without a folder it could be any page, so the pages are still looked at
    assert.deepStrictEqual((await run({ 'index.html': page('<div data-t-include="{articles.p}"></div>'), 'b.html': page('<p data-t-if="a==b">x</p>') })).found, ['E if-format b.html:5']);
    // Names are not judged on a page that is not known as a whole
    assert.deepStrictEqual((await run({ 'index.html': page('<div data-t-include="none.html"></div><p>{artcles.title}</p><p data-t-list="x"></p>') })).found, ['E include-missing index.html:5']);
});

// --- Sites that are right ---

test('the examples, the templates, a blank project and the pages that Studio makes have no error', async () => {
    const example = await run(path.join(ROOT, 'examples/bracify-books'));
    assert.deepStrictEqual([example.found, example.skipped], [[], []]);
    for (const language of ['ja', 'en']) {
        i18n.choose(language);
        const blank = Object.fromEntries(Projects.prototype.starterFiles().map(f => [f.rel, f.content]));
        assert.deepStrictEqual(Object.keys(blank), ['index.html']);
        const { found, skipped } = await run(blank);
        assert.deepStrictEqual([found, skipped], [[], []], `${language} blank`);
        const templates = new Templates(TEMPLATES_SRC, () => { });
        for (const { id } of templates.list()) {
            const dir = project(Object.fromEntries(templates.files(id).map(f => [f.rel, f.content])));
            const r = await run(dir);
            assert.deepStrictEqual([r.found, r.skipped], [[], []], `${language} ${id}`);
            const records = Object.fromEntries(fs.readdirSync(path.join(dir, '_sys/data')).filter(f => f.endsWith('.json')).map(f => [f.slice(0, -5), [].concat(JSON.parse(fs.readFileSync(path.join(dir, '_sys/data', f), 'utf8')))]));
            const { allForms } = await scanner.scanProjectWriteSchema(dir, (p) => readInclude(dir, p, null, () => { }), { warn: () => { } });
            for (const schema of scanner.scan(dir, { records })) {
                const admin = scanner.takesVisitorData(allForms.get(schema.entity));
                assert.strictEqual(admin, id === 'company' && schema.entity === 'contacts', `${id} ${schema.entity}`);
                for (const [rel, content] of Object.entries({ ...scanner.scaffoldFiles(schema, { admin }), ...scanner.inboxFile(schema) })) if (typeof content === 'string' && !fs.existsSync(path.join(dir, rel))) write(dir, { [rel]: content });
            }
            assert.deepStrictEqual((await run(dir)).found, [], `${language} ${id} with the pages of Studio`);
        }
    }
});

// --- Reading ---

test('nothing is changed, and nothing outside of the project is read', async () => {
    const outside = project({ 'secret.html': page('<p data-t-if="a==b">x</p>') });
    const dir = project({ ...DATA, 'index.html': page('<div data-t-include="_parts/link.html"></div>'), '_parts/a.html': PART });
    let isLinked = true;
    try { fs.symlinkSync(path.join(outside, 'secret.html'), path.join(dir, '_parts/link.html')); fs.symlinkSync(path.join(outside, 'secret.html'), path.join(dir, 'link.html')); } catch (e) { isLinked = false; } // Windows without the right to
    const before = isLinked ? null : snapshot(dir), names = fs.readdirSync(dir, { recursive: true }).sort();
    const { found } = await run(dir);
    assert.deepStrictEqual(found, [isLinked ? 'E include-refused index.html:5' : 'E include-missing index.html:5']);
    assert.deepStrictEqual(fs.readdirSync(dir, { recursive: true }).sort(), names);
    if (before) assert.deepStrictEqual(snapshot(dir), before);
});
test('a pipe is not opened', { skip: process.platform === 'win32' }, async () => {
    const dir = project({ 'index.html': page('<div data-t-include="_parts/pipe.html"></div>'), '_parts/a.html': PART });
    fs.mkdirSync(path.join(dir, '_sys/data'), { recursive: true });
    execFileSync('mkfifo', [path.join(dir, '_parts/pipe.html'), path.join(dir, '_sys/data/articles.json'), path.join(dir, 'mock-data.json')]);
    const r = await run(dir);
    assert.deepStrictEqual(r.found, ['E include-refused index.html:5']);
});
test('files that cannot be looked at are said', async () => {
    const small = { limits: { bytes: 2000, dataBytes: 2000 } }, big = ' '.repeat(3000);
    const form = '<form method="post" action="/_sys/data/articles.json"><input name="body"></form>{articles.titel}';
    let r = await run({ ...DATA, 'index.html': page(form + '<p data-t-if="a==b">x</p>'), 'big.html': page(big) }, small);
    assert.deepStrictEqual([r.found, r.skipped], [['E if-format index.html:5'], [{ reason: 'size', file: 'big.html' }, { reason: 'forms', file: '' }]]);
    r = await run({ ...DATA, 'index.html': page('<div data-t-include="_parts/big.html"></div>{artcles.title}'), '_parts/big.html': big }, small);
    assert.deepStrictEqual([r.found, r.skipped.map(s => s.reason)], [[], ['size', 'forms']]);
    r = await run({ 'index.html': page('{artcles.title}'), 'mock-data.json': '{' });
    assert.deepStrictEqual([r.found, r.skipped], [[], [{ reason: 'data', file: 'mock-data.json' }]]);
    r = await run({ 'a.html': page('{artcles.title}'), 'b.html': page('{artcles.title}') }, { limits: { files: 1 } });
    assert.deepStrictEqual([r.found, r.skipped[0]], [['E name a.html:5'], { reason: 'files', file: '1' }]);
    r = await run({ 'a.html': page('{artcles.title}'), 'b.html': page('{artcles.title}') }, { limits: { items: 1 } });
    assert.deepStrictEqual([r.found.length, r.errorCount], [1, 2]);
});
test('a file without the permission to read it', { skip: process.platform === 'win32' || process.getuid() === 0 }, async () => {
    const dir = project({ 'index.html': page('{artcles.title}'), 'no.html': page('x') });
    fs.chmodSync(path.join(dir, 'no.html'), 0);
    const r = await run(dir);
    assert.deepStrictEqual([r.found, r.skipped.map(s => s.reason)], [['E name index.html:5'], ['unread', 'forms']]);
});
test('broken HTML, line ends and long texts', async () => {
    const lines = (body) => run({ 'index.html': body }).then(r => r.found);
    assert.deepStrictEqual(await lines('\uFEFF<!DOCTYPE html>\r\n<html><head><script src="/bracify.js"></script></head>\r\n<body>\r\n<p>😀</p>\r\n<p>{products.title}</p></body></html>'), ['W name index.html:5']);
    assert.deepStrictEqual(await lines('<body><script src="bracify.js"></script><table><p data-t-if="a==b"><b><i></b>x</i><tr><td>{products.x\n<image></br></p>'), ['E if-format index.html:1']);
    const r = await run({ 'index.html': page(`<p data-t-if="a == ${'x'.repeat(500)}\n\u0007">x</p>`) });
    assert.ok(r.items[0].params.value.length <= LIMITS.text + 1 && r.items[0].params.value.endsWith('…'));
});
test('one page that is nested too deep is left out, and the others are looked at', { timeout: 60000 }, async () => {
    const r = await run({ 'a.html': page('<div>'.repeat(8000)), 'b.html': page('{artcles.title}') });
    assert.deepStrictEqual([r.found, r.skipped], [['E name b.html:5'], [{ reason: 'page', file: 'a.html' }]]);
});
test('includes that multiply end at the limit of the engine', { timeout: 60000 }, async () => {
    const files = { 'index.html': page('<div data-t-include="_parts/p0.html"></div>{artcles.title}') };
    for (let i = 0; i < 12; i++) files[`_parts/p${i}.html`] = `<div data-t-include="_parts/p${i + 1}.html"></div>`.repeat(2);
    files['_parts/p12.html'] = 'x';
    assert.deepStrictEqual((await run(files)).found, []); // the page is not whole, so no names
});

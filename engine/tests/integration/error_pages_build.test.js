// Static builds (#127): pages whose data-t-required source has no data, 404.html and 500.html.
// Spec: docs/ja/deployment.md ("出力されるもの・されないもの").
import { test, describe, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const staticBuild = require('../../server/static-build.cjs');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, '../../../cli/index.js');
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const src = (name, href, attrs = '') => `<link data-t-source="${name}" href="_sys/data/${href.replace(/&/g, '&amp;')}" ${attrs}>`;
const REQ = 'data-t-required';
const page = (head = '', body = '') => `<!DOCTYPE html><html><head><title>T</title>${head}</head><body>${body}<p>MARK</p></body></html>`;
const has = src('news', 'news.json?id=1&_limit=1', REQ), lacks = src('news', 'news.json?id=9&_limit=1', REQ);
const PAGE404 = `<!DOCTYPE html><html><head><title>E404</title>${src('none', 'none.json', REQ)}<link rel="stylesheet" href="style.css"></head><body><a id="home" href="index.html">h</a><a id="jump" href="#menu">m</a><p id="site">{site.name}</p>${src('site', 'site.json')}</body></html>`;
const PAGE500 = `<!DOCTYPE html><html><head><title>E500</title>${src('site', 'site.json')}</head><body><p id="site">[{site.name}]</p><a id="jump" href="#menu">m</a></body></html>`;
const DATA = {
    '_sys/data/news.json': JSON.stringify([{ id: '1', title: 'One', author_id: 'a1', part: 'q' }]),
    '_sys/data/authors.json': JSON.stringify([{ id: 'a1', name: 'Ann' }]),
    '_sys/data/none.json': '[]',
    '_sys/data/site.json': JSON.stringify({ name: 'SITE-NAME' }),
    '_sys/data/broken.json': '[{',
    'index.html': page()
};

const tmp = [];
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-errbuild-')); tmp.push(d); return d; };
const write = (dir, files) => {
    for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
    }
    return dir;
};
const makeProject = (files) => write(mkTmp(), { ...DATA, ...files });
const htmlFiles = (dir) => fs.readdirSync(dir, { recursive: true }).map(f => f.split(path.sep).join('/')).filter(f => f.endsWith('.html')).sort();
async function build(files, { mock, outputDir = mkTmp(), dir = makeProject(files) } = {}) {
    const log = [];
    const result = await staticBuild.build({ inputDir: dir, outputDir, mockData: mock, warn: (l) => log.push(l), log: () => { }, feedOptions: { isAllowedAddress: () => true } });
    return { result, dir, outputDir, log, read: (f) => fs.readFileSync(path.join(outputDir, f), 'utf8') };
}
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });

describe('data-t-required in a static build (#127)', () => {
    const author = src('author', 'authors.json?id={news.author_id}', REQ);
    const bad = '<link data-t-source="bad" href="_sys/date/x.json">';
    // name: [head, 'written' | 'no data' | 'failed', body]
    const CASES = {
        'with its data': [has, 'written'],
        'without its data': [lacks, 'no data'],
        'one of two without data': [has + src('n', 'none.json', REQ), 'no data'],
        'a chain without data': [src('news', 'news.json?id=9&_limit=1') + author, 'no data'],
        'no data file': [src('x', 'unknown.json', REQ), 'no data'],
        'past the last page': [src('news', 'news.json?_limit=1&_offset=9', REQ), 'written'],
        'the URL decides': [src('news', 'news.json?id={?id}&_limit=1', REQ), 'written'],
        'the URL decides (short form)': [src('news', 'news.json?id={?}', REQ), 'written'],
        'the URL decides another source': [src('x', 'none.json?id={_sys.query.id}') + lacks, 'written'],
        'the URL decides the first of a chain': [src('news', 'news.json?id={?id}&_limit=1') + author, 'written'],
        'the URL decides, in a part chosen by the data': [src('news', 'news.json?_limit=1'), 'written', '<div data-t-include="_parts/{news.part}.html"></div>'],
        'its data-t-if is false': [src('x', 'none.json', `${REQ} data-t-if="_sys.query.a"`), 'written'],
        'a feed that cannot be read': [`<link data-t-source="f" href="http://127.0.0.1:1/feed.xml" ${REQ}>`, 'written'],
        'a wrong href': [bad.replace('>', ` ${REQ}>`), 'failed'],
        'another source fails': [bad + lacks, 'failed'],
        'another source fails, with its data': [bad + has, 'written'],
        'another source fails, the URL decides': [bad + src('news', 'news.json?id={?id}', REQ), 'failed'],
        'a broken data file': [src('x', 'broken.json', REQ), 'failed'],
        'without the attribute': [src('x', 'none.json') + bad, 'written']
    };
    test('each case', async () => {
        const files = { '_parts/q.html': src('x', 'news.json?id={?id}', REQ) };
        Object.values(CASES).forEach(([head, , body], i) => { files[`c${i}.html`] = page(head, body); });
        const { result, outputDir, log, read } = await build(files);
        Object.entries(CASES).forEach(([name, [, expected]], i) => {
            const file = `c${i}.html`;
            assert.strictEqual(fs.existsSync(path.join(outputDir, file)), expected === 'written', name);
            assert.strictEqual(result.files.includes(file), expected === 'written', name);
            assert.strictEqual(result.skippedNoData.includes(file), expected === 'no data', name);
            assert.strictEqual(log.includes(`Skipped (no data for data-t-required): ${file}`), expected === 'no data', name);
            assert.strictEqual(result.errors.some(e => e.page === file && !e.code), expected === 'failed', name);
            if (expected === 'written') assert.ok(!read(file).includes('data-t-required'), name);
        });
        assert.strictEqual(log.filter(l => /data-t-required has no effect on "f"/.test(l)).length, 1);
    });

    test('a value of mock-data.json is judged by itself', async () => {
        const files = { 'a.html': page(src('broken', 'broken.json', REQ)), 'b.html': page(src('none', 'none.json', REQ)) };
        const { result } = await build(files, { mock: { broken: [], none: [{ id: '1' }] } });
        assert.deepStrictEqual([result.skippedNoData, result.errors], [['a.html'], []]);
        assert.ok(result.files.includes('b.html'));
    });

    test('a routed database that cannot be opened keeps the page of the last build', async () => {
        const dir = makeProject({ 'a.html': page(src('x', 'routed.json', REQ)), 'b.html': page(src('x', 'routed.json') + src('n', 'news.json?id={?id}', REQ)), 'c.html': page(src('x', 'routed.json')) });
        db.setDriver(sqlite3);
        const m = await db.openProject(dir);
        await m.projectDB.saveConfig('db', [{ target_entity: 'routed', engine: 'mysql', option: {} }]);
        await m.close();
        const outputDir = write(mkTmp(), { 'a.html': 'LAST', 'b.html': 'LAST' });
        const { result, read } = await build(null, { dir, outputDir });
        assert.deepStrictEqual(result.errors.map(e => e.page), ['a.html', 'b.html']);
        assert.deepStrictEqual([read('a.html'), read('b.html')], ['LAST', 'LAST']);
        assert.ok(result.files.includes('c.html'), 'without data-t-required it is written as before');
    });

    test('the CLI warns, exits with 0 and leaves the files of the last build', () => {
        const dir = makeProject({ 'news.html': page(has), 'gone.html': page(lacks), '404.html': PAGE404 });
        const out = write(mkTmp(), { 'gone.html': 'LAST' });
        const r = spawnSync(process.execPath, [cliPath, dir, out], { encoding: 'utf8' });
        assert.strictEqual(r.status, 0, r.stderr);
        assert.match(r.stderr, /Skipped \(no data for data-t-required\): gone\.html/);
        assert.deepStrictEqual(htmlFiles(out), ['404.html', 'gone.html', 'index.html', 'news.html']);
        assert.strictEqual(fs.readFileSync(path.join(out, 'gone.html'), 'utf8'), 'LAST');
    });
});

describe('404.html and 500.html in a static build (#127)', () => {
    test('both are written: noindex, 500.html without data; pages elsewhere stay ordinary', async () => {
        const { result, read } = await build({ '404.html': PAGE404, '500.html': PAGE500, 'blog/404.html': page() });
        assert.deepStrictEqual([result.errors, result.skippedNoData], [[], []]);
        for (const f of ['404.html', '500.html']) {
            assert.ok(result.files.includes(f));
            assert.match(read(f), /<meta name="robots" content="noindex">/, f);
            assert.ok(!read(f).includes('data-t-required'), f);
        }
        assert.match(read('404.html'), /SITE-NAME/);
        assert.match(read('404.html'), /<head><script>/, 'before anything is loaded');
        assert.match(read('500.html'), /<p id="site">\[\]<\/p>/);
        assert.ok(!/SITE-NAME|data-t-source|XMLHttpRequest/.test(read('500.html')));
        assert.ok(!/noindex|XMLHttpRequest/.test(read('blog/404.html') + read('index.html')));
    });

    test('500.html is empty also above its data sources; other pages stay as they were', async () => {
        const layout = `<p id="above">[{site.name}]</p><div data-t-content="main"></div>${src('site', 'site.json')}<p id="below">[{site.name}]</p>`;
        const late = '<body data-t-include="_parts/late.html"><div data-t-content="main"><p>{_sys.today}</p></div></body>';
        const { result, read } = await build({ '_parts/late.html': layout, '500.html': late, '404.html': late, 'late.html': late });
        assert.deepStrictEqual(result.errors, []);
        const texts = (f) => { const { document } = new JSDOM(read(f)).window; return ['#above', '#below'].map(s => document.querySelector(s).textContent); };
        assert.deepStrictEqual(texts('500.html'), ['[]', '[]']);
        assert.match(read('500.html'), /<p>\d{4}-/);
        for (const f of ['404.html', 'late.html']) assert.deepStrictEqual(texts(f), ['[{site.name}]', '[SITE-NAME]'], f);
        // As the page is written: quotes, character references, special names; not the text of a comment
        const { emptySources } = require('../../server/error-page.cjs');
        assert.deepStrictEqual(Object.entries(emptySources(`<link data-t-source='a'><link data-t-source=b><link data-t-source="c&amp;d"><link data-t-source="__proto__"><!-- <link data-t-source="x"> -->`)), [['a', []], ['b', []], ['c&d', []], ['__proto__', []]]);
    });

    test('the tags of the page itself win, and admin-only ones are not written', async () => {
        const BASE_TAG = '<base href="/top/">', ROBOTS = '<meta name="robots" content="all">';
        const own = async (tags) => (await build({ '404.html': PAGE404.replace('<title>', tags + '<title>') })).read('404.html');
        const found = (out) => [out.includes(BASE_TAG), out.includes('XMLHttpRequest'), out.includes(ROBOTS), out.includes('noindex')];
        assert.deepStrictEqual(found(await own(BASE_TAG)), [true, false, false, true], 'only a <base>: noindex is still added');
        assert.deepStrictEqual(found(await own(ROBOTS)), [false, true, true, false], 'only a robots meta: the script is still added');
        assert.deepStrictEqual(found(await own(BASE_TAG + ROBOTS)), [true, false, true, false]);
        const meta = '<meta name="bracify-access" content="admin"><title>';
        const { result } = await build({ '404.html': PAGE404.replace('<title>', meta), '500.html': PAGE500.replace('<title>', meta) });
        assert.deepStrictEqual(result.skipped, ['404.html', '500.html']);
    });

    test('the case of the file name does not matter', async () => {
        const { result, read } = await build({ '404.HTML': PAGE404, '500.HTML': PAGE500 });
        assert.deepStrictEqual([result.errors, result.skippedNoData], [[], []]);
        for (const f of ['404.HTML', '500.HTML']) {
            assert.ok(result.files.includes(f), f);
            assert.match(read(f), /<meta name="robots" content="noindex">/, f);
        }
        assert.match(read('404.HTML'), /<head><script>/);
        assert.match(read('500.HTML'), /<p id="site">\[\]<\/p>/);
        assert.ok(!/SITE-NAME|data-t-source|XMLHttpRequest/.test(read('500.HTML')));
        const meta = '<meta name="bracify-access" content="admin"><title>';
        const admin = await build({ '404.HTML': PAGE404.replace('<title>', meta), '500.HTML': PAGE500.replace('<title>', meta) });
        assert.deepStrictEqual(admin.result.skipped, ['404.HTML', '500.HTML']);
        assert.ok(!fs.readdirSync(admin.outputDir).some(f => /^[45]0[04]\.html$/i.test(f)));
    });

    for (const charset of ['<meta charset="UTF-8">', '<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">']) test(`the charset comes first, then the script, then everything that loads a file: ${charset}`, async () => {
        const css = '<link rel="stylesheet" href="style.css">';
        const layout = { '_parts/layout.html': charset + css + '<main data-t-content="main"></main>' };
        const cases = {
            first: `<html><head>${charset}<title>あ</title>${css}</head><body></body></html>`,
            'after the title': `<html><head><title>あ</title>${charset}${css}</head><body></body></html>`,
            'after a style': `<html><head>${css}${charset}<title>あ</title></head><body></body></html>`,
            'in the layout': '<body data-t-include="_parts/layout.html"><div data-t-content="main">あ</div></body>'
        };
        for (const [name, source] of Object.entries(cases)) {
            const { read } = await build({ ...layout, '404.html': source });
            const out = read('404.html');
            assert.ok(out.includes(`<head>${charset}<script>`), name);
            assert.ok(out.indexOf('<script>') < out.indexOf(css), name);
            assert.strictEqual(out.split(charset).length, 2, `${name}: declared once`);
        }
        const { read } = await build({ '404.html': `<html><head><title>T</title>${css}</head><body></body></html>` });
        assert.ok(!read('404.html').includes('charset='), 'a page without one gets none');
    });

    // Opens the built 404.html at a URL of a host that has bracify.js in `top`
    let html;
    async function openAt(url, top, answer = {}) {
        html = html || (await build({ '404.html': PAGE404 })).read('404.html');
        const asked = [];
        const dom = new JSDOM(html, {
            url, runScripts: 'dangerously',
            beforeParse(window) {
                window.XMLHttpRequest = class {
                    open(method, u, isAsync) { assert.deepStrictEqual([method, isAsync], ['HEAD', false]); asked.push(u); this.responseURL = answer.url || u; }
                    send() { this.status = this.responseURL === new URL(top + 'bracify.js', window.location.origin).href || answer.url ? 200 : 404; }
                    getResponseHeader() { return answer.type || 'application/javascript; charset=utf-8'; }
                };
            }
        });
        await new Promise(r => { if (dom.window.document.readyState === 'complete') r(); else dom.window.addEventListener('load', r); });
        const { document } = dom.window;
        const got = { asked, base: document.querySelector('base'), home: document.querySelector('#home').href, css: document.querySelector('link[rel=stylesheet]').href, jump: document.querySelector('#jump').href };
        dom.window.close();
        return got;
    }
    test('links and styles work at the top of a domain and in a subfolder', async () => {
        const site = 'https://site.example';
        for (const top of ['/', '/repo/']) {
            for (const p of ['nope.html', 'a/b/c', 'blog/old.html?x=1']) {
                const url = site + top + p;
                const got = await openAt(url, top);
                assert.deepStrictEqual([got.home, got.css, got.jump], [site + top + 'index.html', site + top + 'style.css', url + '#menu'], url);
                assert.strictEqual(!!got.base, p !== 'nope.html', url);
            }
        }
        assert.deepStrictEqual((await openAt(site + '/a/b/c', '/')).asked, ['/a/b/', '/a/', '/'].map(d => site + d + 'bracify.js'));
        assert.match((await openAt(site + '/blog/x?a={b}', '/')).jump, /\/blog\/x\?a=%7Bb%7D#menu$/);
    });

    test('only the site itself is asked, and only its own bracify.js counts', async () => {
        const site = 'https://site.example';
        for (const p of ['//other.example/a/b', '//other.example', '/\\other.example/a', '///other.example/a', '/%5cother.example/a', '/%2fother.example/a']) {
            const got = await openAt(site + p, '/');
            for (const u of [...got.asked, got.home, got.css, got.jump]) assert.strictEqual(new URL(u).origin, site, `${p}: ${u}`);
            assert.strictEqual(got.home, site + '/index.html', p);
        }
        assert.strictEqual((await openAt(site + '/a/b/c', '/', { url: 'https://other.example/bracify.js' })).base, null, 'redirected to another site');
        assert.strictEqual((await openAt(site + '/a/b/c', '/', { type: 'text/html' })).base, null, 'a page, not a script');
        const local = await openAt('file:///site/a/404.html', '/');
        assert.deepStrictEqual([local.asked, local.base], [[], null]);
    });
});

describe('the Studio export (#127)', () => {
    test('reports the pages without data, removes the copies it wrote and keeps the changed ones', async () => {
        const studioDir = mkTmp();
        fs.cpSync(STUDIO_SRC, studioDir, { recursive: true, filter: (f) => path.basename(f) !== '_sys' });
        const dir = makeProject({ 'news.html': page(has), 'mine.html': page(has), 'fail.html': page(has), 'book.html': page(src('news', 'news.json?id={?id}', REQ)), '404.html': PAGE404, '500.html': PAGE500 });
        const out = mkTmp();
        const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
        await server.start();
        try {
            await server.setCurrentProjectPath(studioDir);
            await db.save('projects', 'p1', { id: 'p1', name: 'p1', path: dir });
            const base = `http://localhost:${server.port}`;
            const send = async () => new URL((await fetch(`${base}/_sys/studio/export?project=p1`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ dir: out }) })).headers.get('location'), base).searchParams;
            const count = () => fs.readdirSync(out, { recursive: true }).length;

            const screen = await (await fetch(`${base}/export.html?project=p1`)).text();
            assert.ok(screen.includes('book.html') && !screen.includes('news.html'), 'the screen before the export lists only the page the URL decides');
            const first = await send();
            assert.deepStrictEqual([first.get('error'), Number(first.get('exported'))], [null, count()]);
            assert.deepStrictEqual(htmlFiles(out), ['404.html', '500.html', 'book.html', 'fail.html', 'index.html', 'mine.html', 'news.html']);

            write(dir, { 'news.html': page(lacks), 'mine.html': page(lacks), 'fail.html': page(has.replace('/data/', '/date/')) });
            fs.appendFileSync(path.join(out, 'mine.html'), '<!-- mine -->');
            const second = await send();
            assert.ok(second.get('error').includes('These pages have no data to show (data-t-required), so they were not exported: mine.html, news.html.'), second.get('error'));
            assert.match(second.get('error'), /could not be made[^:]*: fail\.html/);
            assert.strictEqual(Number(second.get('exported')), Number(first.get('exported')) - 3);
            assert.deepStrictEqual(htmlFiles(out), ['404.html', '500.html', 'book.html', 'fail.html', 'index.html', 'mine.html']);
        } finally { await server.stop(); }
    });
});

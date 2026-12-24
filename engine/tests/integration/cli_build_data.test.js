// CLI build: the same data as SSR (#145) and nothing build-only in the output (#146)
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const { csr } = require('../core/helpers.cjs');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, '../../../cli/index.js');

const ITEMS = [
    { id: 'a', order: 3, name: 'three', price: 30 },
    { id: 'b', order: 1, name: 'one', price: 10 },
    { id: 'c', order: 2, name: 'two', price: 20 }
];

const PAGE = `<!DOCTYPE html><html><head><title>t</title>
<link data-t-source="items" href="_sys/data/items.json?_sort=order&_limit=2">
<link data-t-source="one" href="_sys/data/items.json?id=c&_limit=1">
<link data-t-source="cheap" href="_sys/data/items.json?price:lt=25&_sort=price&_order=desc">
<link data-t-source="site" href="_sys/data/site.json">
<script src="bracify.js"></script></head><body>
<ul id="items"><li data-t-list="items">{items.name}</li></ul>
<p id="total">{items._total}</p>
<p id="one">{one.name}</p>
<ul id="cheap"><li data-t-list="cheap">{cheap.name}</li></ul>
<p id="site">{site.title}</p>
</body></html>`;

const texts = (doc, sel) => Array.from(doc.querySelectorAll(sel), (e) => e.textContent.trim());

function makeProject(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-'));
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
}

function build(inDir, outDir, env = {}) {
    const r = spawnSync(process.execPath, [cliPath, inDir, outDir], { encoding: 'utf-8', timeout: 60000, env: { ...process.env, ...env } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!/Error processing/.test(r.stdout + r.stderr), r.stdout + r.stderr);
    return r;
}

const read = (file) => fs.readFileSync(file, 'utf-8');
const docOf = (html) => new JSDOM(html).window.document;
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Edits records the way Studio's Data manager stores them (in the project's data.db)
async function editInStudio(projectDir, entity, id, record, options = {}) {
    db.setDriver(sqlite3);
    const m = await db.openProject(projectDir, options);
    try { await m.save(entity, id, record); } finally { await m.close(); }
}

function get(port, url) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: url }, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve(body));
        }).on('error', reject);
    });
}

describe('CLI build resolves data-t-source like SSR (#145)', () => {
    let tmp, inDir, outDir, built;

    before(() => {
        inDir = makeProject({ 'index.html': PAGE, '_sys/data/items.json': ITEMS, '_sys/data/site.json': { title: 'Site' } });
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-out-'));
        outDir = path.join(tmp, 'out');
        build(inDir, outDir);
        built = docOf(read(path.join(outDir, 'index.html')));
    });
    after(() => {
        fs.rmSync(inDir, { recursive: true, force: true });
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('_sort and _limit are applied', () => {
        assert.deepStrictEqual(texts(built, '#items li'), ['one', 'two']);
    });

    test('_total counts the matches before _limit', () => {
        assert.strictEqual(built.getElementById('total').textContent, '3');
    });

    test('an id filter with _limit=1 gives the single record', () => {
        assert.strictEqual(built.getElementById('one').textContent, 'two');
    });

    test('operators and _order work as on the server', () => {
        assert.deepStrictEqual(texts(built, '#cheap li'), ['two', 'one']);
    });

    test('an object seed is bound', () => {
        assert.strictEqual(built.getElementById('site').textContent, 'Site');
    });

    test('without a data.db the seeds are read, and no data.db is created', () => {
        assert.ok(!fs.existsSync(path.join(inDir, '_sys', 'data.db')));
    });

    test('the body is the same as the server renders it', async () => {
        const ssrDir = makeProject({ 'index.html': PAGE, '_sys/data/items.json': ITEMS, '_sys/data/site.json': { title: 'Site' } });
        const server = new EngineServer(0, () => { }, { sqlite3 });
        try {
            const port = await server.start();
            await server.setCurrentProjectPath(ssrDir);
            const ssr = docOf(await get(port, '/index.html'));
            const bodyOf = (doc) => { doc.querySelectorAll('script').forEach((s) => s.remove()); return doc.body.innerHTML; };
            assert.strictEqual(bodyOf(docOf(read(path.join(outDir, 'index.html')))), bodyOf(ssr));
        } finally {
            await server.stop();
            fs.rmSync(ssrDir, { recursive: true, force: true });
        }
    });
});

describe('CLI build reads the project data like the server (#145)', () => {
    const cleanup = [];
    after(() => { while (cleanup.length) fs.rmSync(cleanup.pop(), { recursive: true, force: true }); });

    const project = () => {
        const dir = makeProject({ 'index.html': PAGE, '_sys/data/items.json': ITEMS, '_sys/data/site.json': { title: 'Site' } });
        cleanup.push(dir);
        return dir;
    };
    const outOf = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-out-'));
        cleanup.push(dir);
        return path.join(dir, 'out');
    };

    test('records edited in Studio (data.db) are built, and data.db is left unchanged', async () => {
        const inDir = project();
        await editInStudio(inDir, 'items', 'c', { id: 'c', order: 2, name: 'edited', price: 20 });
        const dbFile = path.join(inDir, '_sys', 'data.db');
        const before = sha(dbFile);
        const outDir = outOf();
        build(inDir, outDir);
        const doc = docOf(read(path.join(outDir, 'index.html')));
        assert.strictEqual(doc.getElementById('one').textContent, 'edited');
        assert.deepStrictEqual(texts(doc, '#items li'), ['one', 'edited']);
        assert.strictEqual(sha(dbFile), before);
    });

    test('a seed added after data.db was made is built without being written into data.db', async () => {
        const inDir = project();
        await editInStudio(inDir, 'items', 'b', { id: 'b', order: 1, name: 'one', price: 10 });
        fs.writeFileSync(path.join(inDir, '_sys', 'data', 'news.json'), JSON.stringify([{ id: 'n1', title: 'News' }]));
        fs.writeFileSync(path.join(inDir, 'news.html'), '<html><head><link data-t-source="news" href="_sys/data/news.json"></head><body><p id="n" data-t-list="news">{news.title}</p></body></html>');
        const dbFile = path.join(inDir, '_sys', 'data.db');
        const before = sha(dbFile);
        const outDir = outOf();
        build(inDir, outDir);
        assert.strictEqual(docOf(read(path.join(outDir, 'news.html'))).getElementById('n').textContent, 'News');
        assert.strictEqual(sha(dbFile), before);
    });

    test('BRACIFY_DATA_DIR points the build at that data.db', async () => {
        const inDir = project();
        const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-datadir-'));
        cleanup.push(dataDir);
        await editInStudio(inDir, 'site', '__default__', { title: 'From data dir' }, { dataDir });
        const outDir = outOf();
        build(inDir, outDir, { BRACIFY_DATA_DIR: dataDir });
        assert.strictEqual(docOf(read(path.join(outDir, 'index.html'))).getElementById('site').textContent, 'From data dir');
        assert.ok(!fs.existsSync(path.join(inDir, '_sys', 'data.db')));
    });

    test('the _limit cap of the project settings applies', () => {
        const inDir = project();
        fs.writeFileSync(path.join(inDir, '_sys', 'settings.json'), JSON.stringify({ version: 1, maxLimit: 2 }));
        fs.writeFileSync(path.join(inDir, 'cap.html'), '<html><head><link data-t-source="all" href="_sys/data/items.json?_sort=order&_limit=50"></head><body><p class="a" data-t-list="all">{all.name}</p></body></html>');
        const outDir = outOf();
        build(inDir, outDir, { BRACIFY_MAX_LIMIT: '' });
        assert.deepStrictEqual(texts(docOf(read(path.join(outDir, 'cap.html'))), '.a'), ['one', 'two']);
    });

    test('password fields of an entity that notifies are not written out', () => {
        const inDir = makeProject({
            'form.html': '<html><body><form method="POST" action="/_sys/data/contacts.json" data-t-notify><input name="name"><input type="password" name="secret"></form></body></html>',
            'list.html': '<html><head><link data-t-source="contacts" href="_sys/data/contacts.json"></head><body><p data-t-list="contacts" class="c">{contacts.name}:{contacts.secret}</p></body></html>',
            '_sys/data/contacts.json': [{ id: '1', name: 'Ann', secret: 'pw-123' }]
        });
        cleanup.push(inDir);
        const outDir = outOf();
        build(inDir, outDir);
        const html = read(path.join(outDir, 'list.html'));
        assert.deepStrictEqual(texts(docOf(html), '.c'), ['Ann:']);
        assert.ok(!html.includes('pw-123'), html);
    });
});

describe('CLI build: mock-data.json (#145, #146)', () => {
    let inDir, tmp, outDir, doc, html;

    before(() => {
        inDir = makeProject({
            'index.html': PAGE,
            '_sys/data/items.json': ITEMS,
            '_sys/data/site.json': { title: 'Site' },
            'mock-data.json': { items: [{ id: 'm1', order: 2, name: 'm-two' }, { id: 'm2', order: 1, name: 'm-one' }, { id: 'm3', order: 3, name: 'm-three' }] }
        });
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-out-'));
        outDir = path.join(tmp, 'out');
        build(inDir, outDir);
        html = read(path.join(outDir, 'index.html'));
        doc = docOf(html);
    });
    after(() => {
        fs.rmSync(inDir, { recursive: true, force: true });
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('a name in mock-data.json replaces the project data, with the conditions applied', () => {
        assert.deepStrictEqual(texts(doc, '#items li'), ['m-one', 'm-two']);
        assert.strictEqual(doc.getElementById('total').textContent, '3');
    });

    test('names not in mock-data.json read the project data', () => {
        assert.strictEqual(doc.getElementById('one').textContent, 'two');
        assert.strictEqual(doc.getElementById('site').textContent, 'Site');
    });

    test('mock-data.json is not written to the output', () => {
        assert.ok(!fs.existsSync(path.join(outDir, 'mock-data.json')));
        assert.ok(!html.includes('m-three'), 'records filtered out by the conditions must not be embedded either');
    });
});

describe('CLI build embeds the resolved data for the client engine (#146)', () => {
    const QPAGE = `<!DOCTYPE html><html><head><title>t</title>
<link data-t-source="items" href="_sys/data/items.json?_sort=order">
<link data-t-source="pick" href="_sys/data/items.json?id={?id}&_limit=1">
<script src="bracify.js"></script></head><body>
<ul id="items"><li data-t-list="items">{items.name}</li></ul>
<p id="pick">{pick.name}</p>
<input id="q" name="q" value="">
</body></html>`;
    let inDir, tmp, html, state;
    const cleanups = [];

    before(() => {
        inDir = makeProject({ 'index.html': QPAGE, '_sys/data/items.json': ITEMS });
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-out-'));
        build(inDir, path.join(tmp, 'out'));
        html = read(path.join(tmp, 'out', 'index.html'));
        state = JSON.parse(docOf(html).getElementById('__bracify_state__').textContent);
    });
    after(() => {
        while (cleanups.length) cleanups.pop()();
        fs.rmSync(inDir, { recursive: true, force: true });
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('the state element carries the resolved sources and their _total', () => {
        assert.deepStrictEqual(state.data.items.map((r) => r.name), ['one', 'two', 'three']);
        assert.strictEqual(state.totals.items, 3);
    });

    test('a source that depends on the URL query is not embedded', () => {
        assert.ok(!('pick' in state.data), JSON.stringify(state));
    });

    test('no build-time _sys and no SSR marker are embedded', () => {
        assert.ok(!('sys' in state));
        assert.ok(!html.includes('__BRACIFY_SSR__'), html);
    });

    test('the client engine uses the embedded data and fetches nothing for it', async () => {
        const r = await csr(html, { url: 'http://localhost/index.html' });
        cleanups.push(r.cleanup);
        assert.deepStrictEqual(texts(r.document, '#items li'), ['one', 'two', 'three']);
        assert.ok(!r.fetched.some((u) => u.includes('items.json?_sort=order')), r.fetched.join(', '));
        assert.ok(!r.fetched.some((u) => u.includes('items.js') && !u.includes('?')), r.fetched.join(', '));
    });

    test('scope-less fields still take the URL query (no global SSR marker, #88)', async () => {
        const r = await csr(html, { url: 'http://localhost/index.html?q=hello' });
        cleanups.push(r.cleanup);
        assert.strictEqual(r.document.getElementById('q').value, 'hello');
    });

    test('a page without data sources gets no state element', () => {
        const dir = makeProject({ 'plain.html': '<html><head></head><body><p>x</p></body></html>' });
        const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-cli-data-out-'));
        try {
            build(dir, path.join(out, 'o'));
            assert.ok(!read(path.join(out, 'o', 'plain.html')).includes('__bracify_state__'));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
            fs.rmSync(out, { recursive: true, force: true });
        }
    });
});

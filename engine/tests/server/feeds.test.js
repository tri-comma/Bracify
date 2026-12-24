// External RSS / Atom feeds in data-t-source (#150). Spec: docs/ja/attributes.md ("外部のフィード"), docs/ja/security.md
// ("外部のフィードの取得"), docs/ja/settings.md ("Feed cache (minutes)"), docs/ja/local-mode.md, docs/ja/studio.md,
// docs/ja/deployment.md (CLI build "外部のフィード").
// The test feed server listens on 127.0.0.1, which the default address check refuses: every test that fetches it passes
// isAllowedAddress (server.feedOptions / the build's feedOptions), and the default refusal has tests of its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const feedsLib = require('../../server/feeds.cjs');
const { Feeds, parseFeed, fetchText, isPublicAddress, splitHref } = feedsLib;
const EngineServer = require('../../server/index.cjs');
const staticBuild = require('../../server/static-build.cjs');
const { csr } = require('../core/helpers.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmpRoots = [];
const mkTmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };
const write = (root, rel, content) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
after(async () => {
    for (const d of tmpRoots) for (let i = 0; i < 10; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await sleep(300); } }
});
const ALLOW = { isAllowedAddress: () => true };

// --- Samples ---
const YOUTUBE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>Channel</title>
 <entry><id>yt:video:A1</id><title>Second &amp; newest</title><link rel="alternate" href="https://www.youtube.com/watch?v=A1"/>
  <author><name>Studio Ch</name></author><published>2026-02-01T09:00:00+00:00</published><updated>2026-02-02T09:00:00+00:00</updated>
  <media:group><media:title>t</media:title><media:thumbnail url="https://i.ytimg.com/vi/A1/hqdefault.jpg" width="480" height="360"/>
  <media:description>Video &lt;b&gt;two&lt;/b&gt;</media:description></media:group></entry>
 <entry><id>yt:video:A0</id><title>First</title><link rel="alternate" href="https://www.youtube.com/watch?v=A0"/>
  <published>2026-01-01T09:00:00+00:00</published>
  <media:group><media:thumbnail url="https://i.ytimg.com/vi/A0/hqdefault.jpg"/></media:group></entry>
</feed>`;
const rssOf = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Blog</title>${items}</channel></rss>`;
const NOTE = rssOf(`<item><title>Note post</title><link>https://note.com/me/n/n1</link><guid>https://note.com/me/n/n1</guid>
<pubDate>Mon, 05 Jan 2026 09:00:00 +0900</pubDate><description><![CDATA[<p>Hello <b>world</b></p><script>alert(1)</script>]]></description>
<media:thumbnail>https://assets.note.example/n1.png</media:thumbnail><dc:creator>Writer</dc:creator></item>`);

test('#150 parseFeed: YouTube (Atom + media:group) is normalized to the documented fields', () => {
    const items = parseFeed(YOUTUBE, 'https://www.youtube.com/feeds/videos.xml?channel_id=X');
    assert.deepStrictEqual(items[0], {
        id: 'yt:video:A1', title: 'Second & newest', link: 'https://www.youtube.com/watch?v=A1',
        published: '2026-02-01T09:00:00.000Z', updated: '2026-02-02T09:00:00.000Z',
        summary: 'Video two', image: 'https://i.ytimg.com/vi/A1/hqdefault.jpg', author: 'Studio Ch'
    });
    assert.strictEqual(items[1].updated, '2026-01-01T09:00:00.000Z', 'updated falls back to published');
    assert.strictEqual(items[1].author, '');
    assert.strictEqual(items[1].summary, '');
});

test('#150 parseFeed: RSS 2.0 (note-like): guid, pubDate, text thumbnail, dc:creator, tags and scripts removed from the summary', () => {
    const [item] = parseFeed(NOTE, 'https://note.com/me/rss');
    assert.deepStrictEqual(item, {
        id: 'https://note.com/me/n/n1', title: 'Note post', link: 'https://note.com/me/n/n1',
        published: '2026-01-05T00:00:00.000Z', updated: '2026-01-05T00:00:00.000Z',
        summary: 'Hello world', image: 'https://assets.note.example/n1.png', author: 'Writer'
    });
});

test('#150 parseFeed: image lookup order, URL fields http(s) only, id fallbacks, summary cut at 1000 characters', () => {
    const long = 'あ'.repeat(1200);
    const xml = rssOf(`
<item><title>a</title><link>https://ex.org/a</link><media:content medium="image" url="https://ex.org/content.png"/><enclosure type="image/jpeg" url="https://ex.org/enc.jpg"/></item>
<item><title>b</title><link>https://ex.org/b</link><enclosure type="audio/mpeg" url="https://ex.org/x.mp3"/><enclosure type="image/png" url="https://ex.org/enc.png"/><itunes:image href="https://ex.org/it.png"/></item>
<item><title>c</title><link>https://ex.org/c</link><itunes:image href="https://ex.org/it.png"/></item>
<item><title>d</title><link>javascript:alert(1)</link><description>&lt;img src="javascript:x"&gt;&lt;img src="/rel.png"&gt; ${long}</description></item>
<item><title><![CDATA[<i>e</i> &amp; f]]></title><author>a@example.org (A)</author><dc:date>2026-03-01T00:00:00Z</dc:date></item>`);
    const items = parseFeed(xml, 'https://ex.org/feed.xml');
    assert.deepStrictEqual(items.map(i => i.image), ['https://ex.org/content.png', 'https://ex.org/enc.png', 'https://ex.org/it.png', 'https://ex.org/rel.png', '']);
    assert.strictEqual(items[3].link, '', 'a javascript: link is dropped');
    assert.strictEqual(items[3].id, 'item-4', 'no guid and no link');
    assert.strictEqual(Array.from(items[3].summary).length, 1000);
    assert.strictEqual(items[4].title, 'e & f');
    assert.strictEqual(items[4].author, 'a@example.org (A)');
    assert.strictEqual(items[4].published, '2026-03-01T00:00:00.000Z');
});

test('#150 parseFeed: RSS 1.0 (RDF) items; invalid XML and non-feeds are refused; at most 500 items', () => {
    const rdf = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>c</title></channel><item><title>R1</title><link>https://ex.org/r1</link><dc:date>2026-01-02T00:00:00Z</dc:date></item></rdf:RDF>`;
    const items = parseFeed(rdf, 'https://ex.org/');
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].title, 'R1');
    assert.strictEqual(items[0].published, '2026-01-02T00:00:00.000Z');
    assert.throws(() => parseFeed('<rss><channel>', 'https://ex.org/'), /not valid XML/);
    assert.throws(() => parseFeed('<html><body>hi</body></html>', 'https://ex.org/'), /Not an RSS or Atom feed/);
    const many = rssOf(Array.from({ length: 600 }, (_, i) => `<item><title>${i}</title><guid>g${i}</guid></item>`).join(''));
    assert.strictEqual(parseFeed(many, 'https://ex.org/').length, 500);
});

test('#150 splitHref: the `_` parameters are conditions, the rest stays in the feed URL', () => {
    const { fetchUrl, conditions } = splitHref('https://www.youtube.com/feeds/videos.xml?channel_id=UC1&_limit=6&_sort=published&_order=desc');
    assert.strictEqual(fetchUrl, 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1');
    assert.strictEqual(conditions.toString(), '_limit=6&_sort=published&_order=desc');
    assert.strictEqual(splitHref('https://ex.org/feed?_limit=1').fetchUrl, 'https://ex.org/feed');
});

test('#150 isPublicAddress: loopback, private, link-local, shared, multicast and mapped forms are refused', () => {
    for (const a of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
        '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::10.0.0.1', 'not-an-ip']) {
        assert.strictEqual(isPublicAddress(a), false, a);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '142.250.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.strictEqual(isPublicAddress(a), true, a);
});

// --- A feed server on 127.0.0.1 ---
let feedServer, origin;
const hits = [];
const routes = new Map();
before(async () => {
    feedServer = http.createServer((req, res) => {
        hits.push(req.url);
        const handler = routes.get(req.url.split('?')[0]);
        if (!handler) { res.writeHead(404); return res.end('no'); }
        handler(req, res);
    });
    await new Promise(r => feedServer.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${feedServer.address().port}`;
    const xml = (body) => (req, res) => { res.writeHead(200, { 'Content-Type': 'application/xml' }); res.end(typeof body === 'function' ? body(req) : body); };
    routes.set('/yt.xml', xml(YOUTUBE));
    routes.set('/note.xml', xml(NOTE));
    routes.set('/echo.xml', xml((req) => rssOf(`<item><title>${new URL(req.url, 'http://x').searchParams.get('channel_id') || 'none'}</title><guid>e</guid></item>`)));
    routes.set('/hang.xml', () => { /* never answers */ });
    routes.set('/big.xml', (req, res) => { res.writeHead(200); res.end(Buffer.alloc(5 * 1024 * 1024 + 10, 32)); });
    routes.set('/broken.xml', xml('<rss><channel>'));
    routes.set('/fail.xml', (req, res) => { res.writeHead(500); res.end('down'); });
    for (let i = 0; i < 5; i++) routes.set(`/r${i}`, (req, res) => { res.writeHead(302, { Location: i === 4 ? '/yt.xml' : `/r${i + 1}` }); res.end(); });
    routes.set('/to-yt', (req, res) => { res.writeHead(301, { Location: `${origin}/yt.xml` }); res.end(); });
});
after(() => new Promise(r => feedServer.close(r)));

test('#150 fetchText: the default check refuses a literal internal address and a name that resolves to one', async () => {
    await assert.rejects(fetchText(`${origin}/yt.xml`), /internal address/);
    await assert.rejects(fetchText(`http://localhost:${feedServer.address().port}/yt.xml`), /internal address/);
    await assert.rejects(fetchText(`http://[::1]:${feedServer.address().port}/yt.xml`), /internal address/);
    assert.ok(!hits.length, 'nothing reached the server');
});

test('#150 fetchText: a redirect to an internal address is refused too', async () => {
    let n = 0;
    const allowOnce = () => (n++ === 0);
    await assert.rejects(fetchText(`${origin}/to-yt`, { isAllowedAddress: allowOnce }), /internal address/);
});

test('#150 fetchText: credentials in the URL, other protocols, more than 3 redirects, 10 s, 5 MB and errors are refused', async () => {
    await assert.rejects(fetchText(`http://user:pw@127.0.0.1:${feedServer.address().port}/yt.xml`, ALLOW), /user name or password/);
    await assert.rejects(fetchText('ftp://ex.org/feed', ALLOW), /Only http/);
    await assert.rejects(fetchText('file:///etc/passwd', ALLOW), /Only http/);
    await assert.rejects(fetchText(`${origin}/r0`, ALLOW), /more than 3 times/);
    const ok = await fetchText(`${origin}/r2`, ALLOW);
    assert.match(ok.text, /yt:video:A1/, 'three redirects are followed');
    await assert.rejects(fetchText(`${origin}/hang.xml`, { ...ALLOW, timeoutMs: 300 }), /within 10 seconds/);
    await assert.rejects(fetchText(`${origin}/big.xml`, ALLOW), /larger than 5 MB/);
    await assert.rejects(fetchText(`${origin}/fail.xml`, ALLOW), /answered 500/);
});

// --- Feeds: allowed hrefs, conditions, cache ---
const pageWith = (...hrefs) => `<!DOCTYPE html><html><head>${hrefs.map((h, i) => `<link data-t-source="f${i}" href="${h}">`).join('')}</head><body></body></html>`;
const makeFeeds = (dir, extra = {}) => new Feeds({ projectDir: dir, cacheDir: path.join(dir, '_sys', 'feeds'), ...ALLOW, ...extra });

test('#150 Feeds.source: only hrefs written as they are in the HTML; conditions, _total and _limit=1 like other data', async () => {
    const dir = mkTmp('bracify-feed-src-');
    const h1 = `${origin}/yt.xml?_sort=published&amp;_order=asc`;
    write(dir, 'index.html', pageWith(h1, `${origin}/yt.xml?_limit=1`, `${origin}/echo.xml?channel_id=UCabc&amp;_limit=5`, `${origin}/yt.xml?q={?q}`));
    write(dir, '_parts/side.html', pageWith(`${origin}/note.xml`));
    const feeds = makeFeeds(dir);
    const sorted = await feeds.source(`${origin}/yt.xml?_sort=published&_order=asc`);
    assert.deepStrictEqual(sorted.map(i => i.id), ['yt:video:A0', 'yt:video:A1']);
    assert.strictEqual(sorted._total, 2);
    const one = await feeds.source(`${origin}/yt.xml?_limit=1`);
    assert.strictEqual(one.id, 'yt:video:A1', 'a single item, feed order');
    assert.strictEqual(one._total, 2);
    const echo = await feeds.source(`${origin}/echo.xml?channel_id=UCabc&_limit=5`);
    assert.strictEqual(echo[0].title, 'UCabc', 'other parameters go to the feed server');
    assert.ok(hits.some(h => h === '/echo.xml?channel_id=UCabc'), 'the `_` parameters are not sent: ' + hits.join(' '));
    assert.strictEqual((await feeds.source(`${origin}/note.xml`))[0].title, 'Note post', 'a part counts');
    // not written in the HTML, or written with a placeholder: never fetched
    const before = hits.length;
    assert.deepStrictEqual(await feeds.source(`${origin}/yt.xml?q=x`), []);
    assert.deepStrictEqual(await feeds.source(`${origin}/other.xml`), []);
    assert.strictEqual(hits.length, before);
    // the _limit cap
    assert.strictEqual((await feeds.source(h1.replace('&amp;', '&'), { maxLimit: 1 })).length, 2, 'no _limit: not capped');
});

test('#150 Feeds cache: kept in <_sys>/feeds (and out of Git), reused within the cache time, stale -> served at once and refreshed', async () => {
    const dir = mkTmp('bracify-feed-cache-');
    const href = `${origin}/yt.xml`;
    write(dir, 'index.html', pageWith(href));
    let minutes = 30;
    const feeds = makeFeeds(dir, { cacheMinutes: () => minutes });
    const count = () => hits.filter(h => h === '/yt.xml').length;
    const start = count();
    await feeds.source(href);
    assert.strictEqual(count(), start + 1);
    await feeds.source(href);
    assert.strictEqual(count(), start + 1, 'cached');
    const files = fs.readdirSync(path.join(dir, '_sys', 'feeds'));
    assert.strictEqual(files.length, 1);
    const entry = JSON.parse(fs.readFileSync(path.join(dir, '_sys', 'feeds', files[0]), 'utf8'));
    assert.strictEqual(entry.url, href);
    assert.strictEqual(entry.items.length, 2);
    assert.ok(fs.readFileSync(path.join(dir, '_sys', '.gitignore'), 'utf8').split('\n').includes('feeds/'));
    // a new instance (a restart) uses the file
    const again = makeFeeds(dir);
    await again.source(href);
    assert.strictEqual(count(), start + 1, 'the cache survives a restart');
    // stale: the old items at once, a refresh in the background
    entry.fetchedAt = new Date(Date.now() - 31 * 60000).toISOString();
    entry.items[0].title = 'OLD';
    fs.writeFileSync(path.join(dir, '_sys', 'feeds', files[0]), JSON.stringify(entry));
    const stale = makeFeeds(dir);
    assert.strictEqual((await stale.source(href))[0].title, 'OLD');
    await stale.inflight.get(href);
    assert.strictEqual(count(), start + 2);
    assert.strictEqual((await stale.source(href))[0].title, 'Second & newest');
});

test('#150 Feeds: a failed fetch keeps the last items and records the reason; without any it is an empty list', async () => {
    const dir = mkTmp('bracify-feed-fail-');
    const href = `${origin}/flaky.xml`;
    write(dir, 'index.html', pageWith(href, `${origin}/fail.xml`, `${origin}/broken.xml`));
    routes.set('/flaky.xml', (req, res) => { res.writeHead(200); res.end(NOTE); });
    const feeds = makeFeeds(dir, { cacheMinutes: () => 1 });
    assert.strictEqual((await feeds.source(href)).length, 1);
    routes.set('/flaky.xml', (req, res) => { res.writeHead(503); res.end(); });
    const entry = await feeds.refresh(href);
    assert.match(entry.error, /answered 503/);
    assert.strictEqual(entry.items.length, 1, 'the last items are kept');
    assert.strictEqual((await feeds.source(href)).length, 1);
    assert.deepStrictEqual(await feeds.source(`${origin}/fail.xml`), []);
    assert.deepStrictEqual(await feeds.source(`${origin}/broken.xml`), []);
    assert.match(feeds.describe('f2').error, /not valid XML/);
});

// --- SSR, the client and /_sys/feeds.json ---
const SITE_PAGE = (href) => `<!DOCTYPE html><html><head><title>t</title><link data-t-source="videos" href="${href}"><script src="bracify.js"></script></head>
<body><ul><li data-t-list="videos"><a href="{videos.link}" class="v">{videos.title}</a><img src="{videos.image}" alt=""></li></ul><p id="total">{videos._total}</p></body></html>`;

test('#150 SSR renders the feed and embeds it; /_sys/feeds.json answers only written hrefs', async () => {
    const dir = mkTmp('bracify-feed-ssr-');
    const href = `${origin}/yt.xml?_limit=1&_sort=published&_order=desc`;
    write(dir, 'index.html', SITE_PAGE(href).replace('<ul><li data-t-list="videos">', '<ul><li data-t-if="videos">'));
    const server = new EngineServer(0, () => { }, { sqlite3 });
    server.feedOptions = ALLOW;
    await server.start();
    try {
        await server.setCurrentProjectPath(dir);
        const base = `http://localhost:${server.port}`;
        const html = await (await fetch(`${base}/index.html`)).text();
        assert.match(html, /<a href="https:\/\/www\.youtube\.com\/watch\?v=A1" class="v">Second &amp; newest<\/a>/);
        assert.match(html, /src="https:\/\/i\.ytimg\.com\/vi\/A1\/hqdefault\.jpg"/);
        assert.match(html, /<p id="total">2<\/p>/);
        assert.match(html, /__bracify_state__/);
        let r = await fetch(`${base}/_sys/feeds.json?href=${encodeURIComponent(href)}`);
        assert.strictEqual(r.status, 200);
        const body = await r.json();
        assert.strictEqual(body.total, 2);
        assert.strictEqual(body.data.id, 'yt:video:A1');
        for (const other of [`${origin}/note.xml`, 'http://169.254.169.254/latest/meta-data', '']) {
            r = await fetch(`${base}/_sys/feeds.json?href=${encodeURIComponent(other)}`);
            assert.strictEqual(r.status, 404, other);
        }
    } finally {
        await server.stop();
    }
});

test('#150 without feedOptions the server never fetches an internal address: the list is empty and the page still renders', async () => {
    const dir = mkTmp('bracify-feed-block-');
    write(dir, 'index.html', SITE_PAGE(`${origin}/note.xml`));
    const server = new EngineServer(0, () => { }, { sqlite3 });
    await server.start();
    try {
        await server.setCurrentProjectPath(dir);
        const before = hits.length;
        const r = await fetch(`http://localhost:${server.port}/index.html`);
        assert.strictEqual(r.status, 200);
        const html = await r.text();
        assert.doesNotMatch(html, /class="v">/);
        assert.match(html, /<p id="total">0<\/p>/);
        assert.strictEqual(hits.length, before);
    } finally {
        await server.stop();
    }
});

test('#150 client: embedded data is used as it is; on a server it asks /_sys/feeds.json; in local mode it is an empty list', async () => {
    const href = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1&_limit=2';
    const page = SITE_PAGE(href).replace('<script src="bracify.js"></script>', '');
    // asks the server
    let c = await csr(page, { files: { '_sys/feeds.json': { data: [{ id: '1', title: 'From server', link: 'https://ex.org/1', image: '' }], total: 7 } } });
    try {
        assert.deepStrictEqual(Array.from(c.document.querySelectorAll('.v')).map(a => a.textContent), ['From server']);
        assert.strictEqual(c.document.getElementById('total').textContent, '7');
        assert.ok(c.fetched.includes('/_sys/feeds.json?href=' + encodeURIComponent(href)), c.fetched.join(' '));
        assert.ok(!c.fetched.some(f => f.startsWith('https://')), 'the feed itself is never fetched');
    } finally { c.cleanup(); }
    // local mode
    c = await csr(page, { url: 'file:///site/index.html' });
    try {
        assert.strictEqual(c.document.querySelectorAll('.v').length, 0);
        assert.strictEqual(c.document.getElementById('total').textContent, '0');
        assert.ok(!c.fetched.length, c.fetched.join(' '));
    } finally { c.cleanup(); }
});

// --- The static build ---
test('#150 static build: fetches every feed, falls back to the project cache, never writes the cache', async () => {
    const dir = mkTmp('bracify-feed-build-');
    write(dir, 'index.html', SITE_PAGE(`${origin}/yt.xml`));
    const out = mkTmp('bracify-feed-build-out-');
    let r = await staticBuild.build({ inputDir: dir, outputDir: out, feedOptions: ALLOW });
    assert.deepStrictEqual(r.errors, []);
    let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    assert.match(html, /Second &amp; newest/);
    assert.match(html, /<p id="total">2<\/p>/);
    assert.ok(!fs.existsSync(path.join(dir, '_sys')), 'no cache written, no _sys created');

    // the preview fetched it once (the project cache); the feed is down at build time
    const preview = makeFeeds(dir);
    await preview.source(`${origin}/yt.xml`);
    const cacheFiles = fs.readdirSync(path.join(dir, '_sys', 'feeds'));
    const cachePath = path.join(dir, '_sys', 'feeds', cacheFiles[0]);
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    cached.items[0].title = 'FROM-CACHE';
    fs.writeFileSync(cachePath, JSON.stringify(cached));
    const savedCache = fs.readFileSync(cachePath, 'utf8');
    routes.set('/yt.xml', (req, res) => { res.writeHead(500); res.end(); });
    try {
        r = await staticBuild.build({ inputDir: dir, outputDir: out, feedOptions: ALLOW });
        html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
        assert.match(html, /FROM-CACHE/);
        assert.strictEqual(fs.readFileSync(cachePath, 'utf8'), savedCache, 'the build does not touch the cache');
    } finally {
        routes.set('/yt.xml', (req, res) => { res.writeHead(200); res.end(YOUTUBE); });
    }
});

// --- Studio ---
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};

test('#150 Studio: feeds listed read-only, feed.json, Refresh now, and the Feed cache (minutes) setting', async () => {
    const tmpRoot = mkTmp('bracify-feed-studio-');
    const studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    server.feedOptions = ALLOW;
    await server.start();
    try {
        await server.setCurrentProjectPath(studioDir);
        const base = `http://localhost:${server.port}`;
        const post = (url, fields = {}, headers = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/', ...headers }, body: new URLSearchParams(fields).toString() });
        const dir = path.join(tmpRoot, 'proj');
        write(dir, 'index.html', SITE_PAGE(`${origin}/note.xml?_limit=3`));
        let r = await post('/_sys/data/projects.json', { id: 'p', name: 'p', path: dir, port: '0', status: 'stopped' });
        assert.ok(r.status === 302 || r.status === 303);

        let list = await server.studioData.fetch('_sys/studio/entities.json?project=p');
        const row = list.find(e => e.entity === 'videos');
        assert.ok(row && row.isFeed, JSON.stringify(list));
        assert.strictEqual(row.url, `${origin}/note.xml`);
        let page = await (await fetch(`${base}/data/index.html?project=p`)).text();
        assert.match(page, /href="\/data\/feed\.html\?project=p&amp;entity=videos"/);
        assert.match(page, />Feed</);

        let feed = await server.studioData.fetch('_sys/studio/feed.json?project=p&entity=videos');
        assert.strictEqual(feed.fetched, false);
        assert.strictEqual(feed.count, 0);
        r = await post('/_sys/studio/feeds/refresh?project=p&entity=videos', { 'data-t-redirect': '/data/feed.html?project=p&entity=videos' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(r.headers.get('location'), '/data/feed.html?project=p&entity=videos');
        feed = await server.studioData.fetch('_sys/studio/feed.json?project=p&entity=videos');
        assert.strictEqual(feed.count, 1);
        assert.strictEqual(feed.fetched, true);
        page = await (await fetch(`${base}/data/feed.html?project=p&entity=videos`)).text();
        assert.match(page, /Note post/);
        assert.match(page, /Refresh now/);
        assert.ok(fs.existsSync(path.join(dir, '_sys', 'feeds')), 'shares the preview cache');

        r = await post('/_sys/studio/feeds/refresh?project=p&entity=nope', {});
        assert.match(new URL(r.headers.get('location'), base).searchParams.get('error'), /Not a feed/);
        r = await post('/_sys/studio/feeds/refresh?project=p&entity=videos', {}, { Origin: 'http://evil.example' });
        assert.strictEqual(r.status, 403);

        // the setting
        r = await post('/_sys/studio/settings?project=p', { feedCacheMinutes: '90', 'data-t-redirect': '/settings.html?project=p' });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, '_sys', 'settings.json'), 'utf8')).feedCacheMinutes, 90);
        for (const bad of ['0', '1441', 'abc']) {
            r = await post('/_sys/studio/settings?project=p', { feedCacheMinutes: bad, 'data-t-redirect': '/settings.html?project=p' });
            assert.match(new URL(r.headers.get('location'), base).searchParams.get('error') || '', /feedCacheMinutes/, bad);
        }
        page = await (await fetch(`${base}/settings.html?project=p`)).text();
        assert.match(page, /name="feedCacheMinutes"/);
    } finally {
        await server.stop();
    }
});

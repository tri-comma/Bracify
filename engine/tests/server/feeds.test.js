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
const { registerProject } = require('../helpers/studio.cjs');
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
    assert.strictEqual(items[4].title, '<i>e</i> &amp; f', 'an RSS title is text: kept as it is');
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
after(() => new Promise(r => { feedServer.close(r); feedServer.closeAllConnections(); }));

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

test('#150 fetchText: credentials in the URL, other protocols, more than 3 redirects, 10 s, 5 MB and errors are refused', { timeout: 5000 }, async () => {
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
    assert.match(feeds.describe(`${origin}/broken.xml`).error, /not valid XML/);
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
test('#125 static build: a feed with fixed words in _q gives only the items that hold them', async () => {
    const dir = mkTmp('bracify-feed-search-'), out = mkTmp('bracify-feed-search-out-');
    write(dir, 'index.html', SITE_PAGE(`${origin}/yt.xml?_q=ｎｅｗｅｓｔ&amp;_q_in=title`));
    const r = await staticBuild.build({ inputDir: dir, outputDir: out, feedOptions: ALLOW });
    assert.deepStrictEqual(r.errors, []);
    const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    assert.match(html, /Second &amp; newest/);
    assert.match(html, /<p id="total">1<\/p>/);
    assert.ok(!html.includes('First') && !html.includes('watch?v=A0'), 'the other item is nowhere in the page, its embedded data included');
});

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
        let r;
        await registerProject(server, { id: 'p', name: 'p', path: dir, port: '0', status: 'stopped' });

        let list = await server.studioData.fetch('_sys/studio/entities.json?project=p');
        const row = list.find(e => e.entity === 'videos');
        assert.ok(row && row.isFeed, JSON.stringify(list));
        const url = `${origin}/note.xml`;
        const u = encodeURIComponent(url);
        assert.strictEqual(row.url, url);
        let page = await (await fetch(`${base}/data/index.html?project=p`)).text();
        assert.ok(page.includes(`href="/data/feed.html?project=p&amp;url=${u}"`), page);
        assert.match(page, />Feed</);

        let feed = await server.studioData.fetch(`_sys/studio/feed.json?project=p&url=${u}`);
        assert.strictEqual(feed.name, 'videos');
        assert.strictEqual(feed.fetched, false);
        assert.strictEqual(feed.count, 0);
        r = await post(`/_sys/studio/feeds/refresh?project=p&url=${u}`, { 'data-t-redirect': `/data/feed.html?project=p&url=${u}` });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(r.headers.get('location'), `/data/feed.html?project=p&url=${u}`);
        feed = await server.studioData.fetch(`_sys/studio/feed.json?project=p&url=${u}`);
        assert.strictEqual(feed.count, 1);
        assert.strictEqual(feed.fetched, true);
        page = await (await fetch(`${base}/data/feed.html?project=p&url=${u}`)).text();
        assert.match(page, /Note post/);
        assert.match(page, /Refresh now/);
        assert.match(page, /<h1[^>]*>videos<\/h1>/);
        assert.ok(page.includes(`action="/_sys/studio/feeds/refresh?project=p&amp;url=${u}"`), 'the form names the feed by its URL');
        assert.ok(fs.existsSync(path.join(dir, '_sys', 'feeds')), 'shares the preview cache');

        // a URL that is not one of the project's feeds: "not a feed", nothing fetched
        const before = hits.length;
        for (const other of [`${origin}/yt.xml`, `${url}?_limit=3`, 'http://169.254.169.254/', 'videos']) {
            r = await post(`/_sys/studio/feeds/refresh?project=p&url=${encodeURIComponent(other)}`, {});
            assert.match(new URL(r.headers.get('location'), base).searchParams.get('error'), /Not a feed/, other);
            assert.strictEqual(await server.studioData.fetch(`_sys/studio/feed.json?project=p&url=${encodeURIComponent(other)}`), null, other);
        }
        assert.strictEqual(hits.length, before);
        page = await (await fetch(`${base}/data/feed.html?project=p&url=${encodeURIComponent(origin + '/yt.xml')}`)).text();
        assert.match(page, /This is not a feed of the project/);
        r = await post(`/_sys/studio/feeds/refresh?project=p&url=${u}`, {}, { Origin: 'http://evil.example' });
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

// --- Review follow-ups (#150) ---
const { JSDOM } = require('jsdom');
const trickle = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    const t = setInterval(() => res.write(' '), 40);
    res.on('close', () => clearInterval(t));
};

test('#150 fetchText: the time limit covers the whole fetch: a body sent a byte at a time is cut off, redirects included', { timeout: 5000 }, async () => {
    routes.set('/trickle.xml', trickle);
    routes.set('/to-trickle', (req, res) => { setTimeout(() => { res.writeHead(302, { Location: '/trickle.xml' }); res.end(); }, 150); });
    let t = Date.now();
    await assert.rejects(fetchText(`${origin}/trickle.xml`, { ...ALLOW, timeoutMs: 300 }), /within 10 seconds/);
    assert.ok(Date.now() - t < 1500, `cut off after ${Date.now() - t} ms`);
    t = Date.now();
    await assert.rejects(fetchText(`${origin}/to-trickle`, { ...ALLOW, timeoutMs: 300 }), /within 10 seconds/);
    assert.ok(Date.now() - t < 1500, `with a redirect: cut off after ${Date.now() - t} ms`);
});

test('#150 Feeds: a first fetch that trickles does not hold every later request: all of them get the empty list in time', { timeout: 5000 }, async () => {
    routes.set('/trickle.xml', trickle);
    const dir = mkTmp('bracify-feed-trickle-');
    const href = `${origin}/trickle.xml`;
    write(dir, 'index.html', pageWith(href));
    const feeds = makeFeeds(dir, { timeoutMs: 300 });
    const t = Date.now();
    const results = await Promise.all([feeds.source(href), feeds.source(href), feeds.source(href)]);
    assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
    for (const r of results) assert.deepStrictEqual(r, []);
    assert.match(feeds.describe(href).error, /within 10 seconds/);
});

test('#150 parseFeed: only the items directly under the feed are read; nested items are skipped, quickly', () => {
    // RSS 2.0: 500 items, each holding nested items a few levels deep (before the fix, a 58 KB feed like this took 80 s)
    const nested = (depth) => depth ? `<item><title>nested</title><guid>n</guid>${nested(depth - 1)}</item>` : '';
    const body = Array.from({ length: 500 }, (_, i) => `<item><title>top ${i}</title><guid>g${i}</guid>${nested(3)}${nested(3)}</item>`).join('');
    const xml = rssOf(body);
    let t = Date.now();
    let items = parseFeed(xml, 'https://ex.org/');
    assert.ok(Date.now() - t < 1000, `RSS 2.0: ${Date.now() - t} ms for ${xml.length} bytes`);
    assert.strictEqual(items.length, 500);
    assert.ok(items.every((it, i) => it.title === `top ${i}`));
    // an item outside the channel is not read either
    assert.deepStrictEqual(parseFeed('<rss><channel><item><title>a</title></item></channel><item><title>b</title></item></rss>', 'https://ex.org/').map(i => i.title), ['a']);
    // RSS 1.0: items of rdf:RDF only
    const rdf = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>c</title><item><title>in channel</title></item></channel>
<item><title>R1</title><item><title>nested</title></item></item><item><title>R2</title></item></rdf:RDF>`;
    assert.deepStrictEqual(parseFeed(rdf, 'https://ex.org/').map(i => i.title), ['R1', 'R2']);
    // Atom: entries of the root only
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>a</id><title>A</title><entry><id>n</id><title>N</title></entry></entry><entry><id>b</id><title>B</title></entry></feed>`;
    assert.deepStrictEqual(parseFeed(atom, 'https://ex.org/').map(i => i.id), ['a', 'b']);
    // nesting a little below the depth limit and HTML that never closes stay quick
    const { MAX_DEPTH } = feedsLib;
    const deepXml = rssOf(`<item><title>deep</title>${'<item>'.repeat(MAX_DEPTH - 5)}${'</item>'.repeat(MAX_DEPTH - 5)}</item>`);
    const html = '&lt;script&gt;&lt;img &lt;'.repeat(100000);
    t = Date.now();
    items = parseFeed(deepXml, 'https://ex.org/');
    assert.deepStrictEqual(items.map(i => i.title), ['deep']);
    items = parseFeed(rssOf(`<item><title>h</title><description>${html}</description></item>`), 'https://ex.org/');
    assert.strictEqual(items.length, 1);
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
});

test('#150 parseFeed: a document with too many elements or nested too deep is refused before it is parsed', () => {
    const { MAX_ELEMENTS, MAX_DEPTH } = feedsLib;
    const xml = rssOf('<item><title>x</title></item>' + '<a/>'.repeat(5 * 1024 * 1024 / 4));
    let t = Date.now();
    assert.throws(() => parseFeed(xml, 'https://ex.org/'), new RegExp(`more than ${MAX_ELEMENTS} elements`));
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
    t = Date.now();
    const deep = rssOf(`<item><title>deep</title>${'<item a="x>y">'.repeat(50000)}${'</item>'.repeat(50000)}</item>`);
    assert.throws(() => parseFeed(deep, 'https://ex.org/'), new RegExp(`more than ${MAX_DEPTH} levels deep`));
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
    // many siblings with `>` and `/>` in attribute values do not count as nesting
    const wide = rssOf(Array.from({ length: 500 }, (_, i) => `<item><title>${i}</title><enclosure url="https://ex.org/a?x=1>2" type="a/>b"/><guid>g${i}</guid></item>`).join(''));
    assert.strictEqual(parseFeed(wide, 'https://ex.org/').length, 500);
    // HTML inside CDATA is text and does not count
    const cdata = rssOf(`<item><title>c</title><description><![CDATA[${'<p>x</p>'.repeat(MAX_ELEMENTS + 10)}]]></description></item>`);
    assert.strictEqual(parseFeed(cdata, 'https://ex.org/').length, 1);
});

test('#150 parseFeed: ids are kept as they are, except javascript:, vbscript: and data: ones, which become item-<position>', () => {
    const ids = ['tag:ex.org,2026:1', 'urn:uuid:1', 'yt:video:A1', 'javascript:alert(1)', 'JavaScript:alert(1)', ' \u0001\tjavascript:alert(1)', 'java\nscript:alert(1)',
        'VBScript:msgbox(1)', 'data:text/html,<script>alert(1)</script>', 'https://ex.org/p'];
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\u0001/g, '');
    const xml = rssOf(ids.map((id, i) => `<item><title>${i}</title><link>https://ex.org/l${i}</link><guid>${esc(id)}</guid></item>`).join(''));
    // a control character cannot be written in XML 1.0: \u0001 is dropped from the feed above, so test it on its own below
    assert.deepStrictEqual(parseFeed(xml, 'https://ex.org/').map(i => i.id),
        ['tag:ex.org,2026:1', 'urn:uuid:1', 'yt:video:A1', 'item-4', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9', 'https://ex.org/p']);
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>  data:,x</id><link href="https://ex.org/a"/></entry><entry><id>urn:x</id></entry><entry><title>no id</title></entry></feed>`;
    assert.deepStrictEqual(parseFeed(atom, 'https://ex.org/').map(i => i.id), ['item-1', 'urn:x', 'item-3']);
});

test('#150 parseFeed: titles keep their characters; Atom type="html" / "xhtml" titles have their tags removed', () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>1</id><title type="text">AT&amp;amp;T: use &lt;div&gt; and 1 &lt; 2 &gt; 0</title></entry>
<entry><id>2</id><title>  plain
  &lt;b&gt;x&lt;/b&gt;  </title></entry>
<entry><id>3</id><title type="html">&lt;b&gt;Bold&lt;/b&gt; &amp;amp; more</title></entry>
<entry><id>4</id><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><b>X</b> &amp; &lt;Y&gt;</div></title></entry></feed>`;
    assert.deepStrictEqual(parseFeed(atom, 'https://ex.org/').map(i => i.title),
        ['AT&amp;T: use <div> and 1 < 2 > 0', 'plain <b>x</b>', 'Bold & more', 'X & <Y>']);
    assert.strictEqual(parseFeed(rssOf('<item><title>1 &lt; 2 &amp;amp; &lt;br&gt;</title></item>'), 'https://ex.org/')[0].title, '1 < 2 &amp; <br>');
    // the summary still has its tags removed
    assert.strictEqual(parseFeed(rssOf('<item><title>t</title><description>&lt;p&gt;a &amp;amp; b&lt;/p&gt;</description></item>'), 'https://ex.org/')[0].summary, 'a & b');
});

test('#150 isPublicAddress: IPv6 addresses that embed an IPv4 address are judged by it; site-local and local NAT64 are refused', () => {
    for (const a of ['::7f00:1', '::127.0.0.1', '::a00:1', '::ffff:0:7f00:1', '::ffff:0:127.0.0.1', '::ffff:0:a9fe:a9fe', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe',
        '64:ff9b:1::808:808', '64:ff9b:1:ffff::1', '2002:7f00:1::', '2002:a00:1::1', '2002:a9fe:a9fe::', '2002:c0a8:101:1::1', 'fec0::1', 'feff::1',
        '0:0:0:0:0:ffff:7f00:1', '::ffff:10.0.0.1']) {
        assert.strictEqual(isPublicAddress(a), false, a);
    }
    for (const a of ['::808:808', '::ffff:0:808:808', '64:ff9b::808:808', '64:ff9b::8.8.8.8', '2002:808:808::1', '2001:4860:4860::8888', '2606:4700:4700::1111']) {
        assert.strictEqual(isPublicAddress(a), true, a);
    }
});

test('#150 Feeds: a feed never fetched is tried again a minute after a failure, not after the cache time; then the usual rules', async () => {
    const dir = mkTmp('bracify-feed-retry-');
    const href = `${origin}/later.xml`;
    write(dir, 'index.html', pageWith(href));
    let up = false;
    routes.set('/later.xml', (req, res) => { if (!up) { res.writeHead(503); return res.end(); } res.writeHead(200); res.end(NOTE); });
    let now = Date.parse('2026-06-01T00:00:00Z');
    const feeds = makeFeeds(dir, { cacheMinutes: () => 30, now: () => now });
    const count = () => hits.filter(h => h === '/later.xml').length;
    assert.deepStrictEqual(await feeds.source(href), []);
    assert.strictEqual(count(), 1);
    now += 59 * 1000;
    assert.deepStrictEqual(await feeds.source(href), []);
    assert.strictEqual(count(), 1, 'within the minute: not fetched again');
    now += 2 * 1000;
    assert.deepStrictEqual(await feeds.source(href), [], 'still down');
    assert.strictEqual(count(), 2, 'a minute later: fetched again');
    up = true;
    now += 61 * 1000;
    assert.strictEqual((await feeds.source(href))[0].title, 'Note post', 'the request waits for the fetch');
    assert.strictEqual(count(), 3);
    // with items: a failure keeps them, and the next try waits for the cache time
    up = false;
    now += 31 * 60 * 1000;
    assert.strictEqual((await feeds.source(href))[0].title, 'Note post', 'stale: served at once');
    await feeds.inflight.get(href);
    assert.strictEqual(count(), 4);
    now += 2 * 60 * 1000;
    assert.strictEqual((await feeds.source(href))[0].title, 'Note post');
    assert.strictEqual(count(), 4, 'not retried every minute once it has items');
});

test('#150 Feeds: allowed hrefs are read like the HTML parser reads them (entities without `;`, &lowbar;, unknown names)', async () => {
    const dir = mkTmp('bracify-feed-entities-');
    const raws = [`${origin}/yt.xml?a=1&amp_limit=1`, `${origin}/yt.xml?b=1&amp;&lowbar;limit=1`, `${origin}/yt.xml?c=1&Amp;_limit=1`];
    const html = pageWith(...raws);
    write(dir, 'index.html', html);
    const dom = new JSDOM(html).window.document;
    const parsed = Array.from(dom.querySelectorAll('link')).map(l => l.getAttribute('href'));
    assert.deepStrictEqual(parsed, [`${origin}/yt.xml?a=1&_limit=1`, `${origin}/yt.xml?b=1&_limit=1`, `${origin}/yt.xml?c=1&Amp;_limit=1`]);
    const feeds = makeFeeds(dir);
    for (const href of parsed) assert.ok(feeds.isAllowed(href), href);
    assert.ok(!feeds.isAllowed(`${origin}/yt.xml?a=1&amp_limit=1`));
    assert.strictEqual((await feeds.source(parsed[0])).id, 'yt:video:A1', 'the _limit=1 of &amp_limit applies');
    assert.strictEqual((await feeds.source(parsed[1])).id, 'yt:video:A1');
});

test('#150 Feeds: the scan parses only the HTML files that changed, and sees a new href after the scan time', async () => {
    const dir = mkTmp('bracify-feed-scan-');
    write(dir, 'index.html', pageWith(`${origin}/a.xml`));
    write(dir, 'other.html', pageWith(`${origin}/b.xml`));
    const cache = new Map();
    let hrefs = feedsLib.scanFeedHrefs(dir, cache);
    assert.deepStrictEqual(Array.from(hrefs.keys()).sort(), [`${origin}/a.xml`, `${origin}/b.xml`]);
    const first = cache.get(path.join(dir, 'other.html'));
    write(dir, 'index.html', pageWith(`${origin}/a.xml`, `${origin}/c.xml`));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(dir, 'index.html'), later, later);
    hrefs = feedsLib.scanFeedHrefs(dir, cache);
    assert.ok(hrefs.has(`${origin}/c.xml`), 'a changed file is read again');
    assert.strictEqual(cache.get(path.join(dir, 'other.html')), first, 'an unchanged file is not read again');
    fs.rmSync(path.join(dir, 'other.html'));
    hrefs = feedsLib.scanFeedHrefs(dir, cache);
    assert.ok(!hrefs.has(`${origin}/b.xml`) && !cache.has(path.join(dir, 'other.html')), 'a removed file is forgotten');
    // Feeds: scanned again at most every 2 s
    const feeds = makeFeeds(dir);
    assert.ok(!feeds.isAllowed(`${origin}/d.xml`));
    write(dir, 'new.html', pageWith(`${origin}/d.xml`));
    assert.ok(!feeds.isAllowed(`${origin}/d.xml`), 'within the scan time: the last scan is used');
    feeds.scan.at -= 2001;
    assert.ok(feeds.isAllowed(`${origin}/d.xml`), 'after the scan time: seen');
});

test('#150 Feeds: a background refresh never becomes an unhandled rejection (failing fetch, throwing logger)', async () => {
    const dir = mkTmp('bracify-feed-unhandled-');
    const href = `${origin}/flaky2.xml`;
    write(dir, 'index.html', pageWith(href));
    routes.set('/flaky2.xml', (req, res) => { res.writeHead(200); res.end(NOTE); });
    let now = Date.now();
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
        const feeds = makeFeeds(dir, { now: () => now, logger: () => { throw new Error('logger down'); } });
        assert.strictEqual((await feeds.source(href)).length, 1);
        routes.set('/flaky2.xml', (req, res) => { req.socket.destroy(); });
        now += 31 * 60 * 1000;
        assert.strictEqual((await feeds.source(href)).length, 1, 'stale: served at once');
        const entry = await feeds.inflight.get(href);
        assert.ok(entry.error, 'the failure is recorded');
        assert.strictEqual(entry.items.length, 1);
        // the cache folder cannot be written
        const broken = makeFeeds(dir, { cacheDir: path.join(dir, 'index.html', 'feeds'), logger: () => { throw new Error('x'); } });
        assert.deepStrictEqual(await broken.source(href), []);
        await sleep(50);
        assert.deepStrictEqual(unhandled, []);
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
});

test('#150 Feeds: hrefs that share a feed URL share one cache entry and one fetch', async () => {
    const dir = mkTmp('bracify-feed-share-');
    write(dir, 'index.html', pageWith(`${origin}/yt.xml?_limit=1`, `${origin}/yt.xml?_sort=published&amp;_order=asc`));
    const feeds = makeFeeds(dir);
    const count = () => hits.filter(h => h === '/yt.xml').length;
    const start = count();
    assert.strictEqual((await feeds.source(`${origin}/yt.xml?_limit=1`)).id, 'yt:video:A1');
    assert.strictEqual((await feeds.source(`${origin}/yt.xml?_sort=published&_order=asc`))[0].id, 'yt:video:A0');
    assert.strictEqual(count(), start + 1);
    assert.strictEqual(fs.readdirSync(path.join(dir, '_sys', 'feeds')).length, 1);
    assert.deepStrictEqual(feeds.list(), [{ name: 'f0', url: `${origin}/yt.xml` }]);
});

test('#150 Studio: one row per feed URL, even when two feeds share a name or a feed is named like an entity', async () => {
    const tmpRoot = mkTmp('bracify-feed-studio-dup-');
    const studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    server.feedOptions = ALLOW;
    await server.start();
    try {
        await server.setCurrentProjectPath(studioDir);
        const base = `http://localhost:${server.port}`;
        const post = (url, fields = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/' }, body: new URLSearchParams(fields).toString() });
        const dir = path.join(tmpRoot, 'proj');
        const yt = `${origin}/yt.xml`, note = `${origin}/note.xml`;
        write(dir, 'index.html', `<!DOCTYPE html><html><head><link data-t-source="videos" href="${yt}?_limit=1"><link data-t-source="videos" href="${yt}?_limit=2">
<link data-t-source="posts" href="_sys/data/posts.json"><script src="bracify.js"></script></head><body><ul><li data-t-list="posts">{posts.title}</li></ul></body></html>`);
        write(dir, 'news.html', `<!DOCTYPE html><html><head><link data-t-source="videos" href="${note}"><link data-t-source="posts" href="${origin}/echo.xml?channel_id=a&amp;b=1"></head><body></body></html>`);
        await registerProject(server, { id: 'p', name: 'p', path: dir, port: '0', status: 'stopped' });
        const list = await server.studioData.fetch('_sys/studio/entities.json?project=p');
        const feedRows = list.filter(e => e.isFeed).map(e => [e.entity, e.url]);
        const echo = `${origin}/echo.xml?channel_id=a&b=1`;
        assert.deepStrictEqual(feedRows.sort(), [['posts', echo], ['videos', note], ['videos', yt]].sort());
        assert.ok(list.some(e => !e.isFeed && e.entity === 'posts'), 'the entity keeps its own row');
        const page = await (await fetch(`${base}/data/index.html?project=p`)).text();
        for (const u of [yt, note, echo]) assert.ok(page.includes(`href="/data/feed.html?project=p&amp;url=${encodeURIComponent(u)}"`), u);
        // each URL is its own feed: refreshing one fetches that one
        const before = hits.length;
        await post(`/_sys/studio/feeds/refresh?project=p&url=${encodeURIComponent(echo)}`);
        assert.deepStrictEqual(hits.slice(before), ['/echo.xml?channel_id=a&b=1']);
        const feed = await server.studioData.fetch(`_sys/studio/feed.json?project=p&url=${encodeURIComponent(echo)}`);
        assert.strictEqual(feed.name, 'posts');
        assert.strictEqual(feed.url, echo);
        assert.strictEqual(feed.items[0].title, 'a');
        const html = await (await fetch(`${base}/data/feed.html?project=p&url=${encodeURIComponent(echo)}`)).text();
        assert.ok(html.includes(`action="/_sys/studio/feeds/refresh?project=p&amp;url=${encodeURIComponent(echo)}"`), html);
        assert.match(html, /<h1[^>]*>posts<\/h1>/);
    } finally {
        await server.stop();
    }
});

// --- Safety follow-up: parse time with many siblings, the pre-check, connections closed after the answer ---
test('parseFeed: a feed with many sibling items stays quick (only the first 500 are read)', () => {
    const many = rssOf(Array.from({ length: 20000 }, (_, i) => `<item><title>t${i}</title><guid>g${i}</guid></item>`).join(''));
    const t = Date.now();
    const items = parseFeed(many, 'https://ex.org/');
    const ms = Date.now() - t;
    assert.strictEqual(items.length, 500);
    assert.strictEqual(items[0].title, 't0');
    assert.ok(ms < 4000, `took ${ms} ms`);
});

test('parseFeed: the size pre-check counts elements after a processing instruction, and refuses an own document type', () => {
    const body = Array.from({ length: feedsLib.MAX_ELEMENTS + 10 }, () => '<a/>').join('');
    assert.throws(() => parseFeed(`<?xml version="1.0"?><?note <!-- ?><rss><channel>${body}</channel></rss>`, 'https://ex.org/'), /more than/);
    assert.throws(() => parseFeed(`<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY z "x">]><rss><channel><item><title>a</title></item></channel></rss>`, 'https://ex.org/'), /document type/);
    // a document type without its own subset (RSS 0.91) is read as before
    const ok = parseFeed(`<?xml version="1.0"?><!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd"><rss version="0.91"><channel><item><title>a</title><link>https://ex.org/a</link></item></channel></rss>`, 'https://ex.org/');
    assert.strictEqual(ok[0].title, 'a');
});

test('fetchText: the connections of an error answer and of a redirect are closed once the fetch is over', { timeout: 20000 }, async () => {
    const closed = [];
    const open = new Map(); // answer -> its timer
    const endless = (status, headers = {}) => (req, res) => {
        res.writeHead(status, headers);
        open.set(res, setInterval(() => res.write(Buffer.alloc(16384, 120)), 5));
        res.on('close', () => { clearInterval(open.get(res)); open.delete(res); closed.push(req.url); });
    };
    routes.set('/endless-500', endless(500));
    routes.set('/endless-302', endless(302, { Location: '/endless-500b' }));
    routes.set('/endless-500b', endless(500));
    try {
        await assert.rejects(fetchText(`${origin}/endless-500`, ALLOW), /answered 500/);
        await assert.rejects(fetchText(`${origin}/endless-302`, ALLOW), /answered 500/);
        const until = Date.now() + 2000;
        while (closed.length < 3 && Date.now() < until) await sleep(20);
        assert.deepStrictEqual([...closed].sort(), ['/endless-302', '/endless-500', '/endless-500b']);
    } finally {
        for (const [res, timer] of open) { clearInterval(timer); res.destroy(); }
    }
});

// A copy of feeds.cjs whose HTML parser records the pages it reads. fn(lib, parsed)
const withCountedParser = (fn) => {
    const file = require.resolve('../../server/feeds.cjs');
    const jsdom = require.cache[createRequire(file).resolve('jsdom')];
    const { exports: real } = jsdom;
    const own = require.cache[file];
    const parsed = [];
    try {
        jsdom.exports = { ...real, JSDOM: class extends real.JSDOM { constructor(html, ...rest) { super(html, ...rest); parsed.push(html); } } };
        delete require.cache[file];
        return fn(require(file), parsed);
    } finally {
        jsdom.exports = real;
        require.cache[file] = own;
    }
};

test('scanFeedHrefs: pages that only use project data are not parsed, and an href written with entities is still found', () => {
    const dir = mkTmp('bracify-feed-scan-');
    const feed = '<link data-t-source="v" href="&#104;ttps://ex.org/feed.xml?_limit=3">';
    write(dir, 'data.html', '<link data-t-source="news" href="_sys/data/news.json"><a href="https://ex.org/">x</a>');
    write(dir, 'style.html', '<link rel="stylesheet" href="https://ex.org/a.css"><link data-t-source="news" href="_sys/data/news.json">');
    write(dir, 'none.html', '<p>data-t-source href="https://ex.org/"</p>');
    write(dir, 'feed.html', feed);
    withCountedParser((lib, parsed) => {
        const map = lib.scanFeedHrefs(dir);
        assert.deepStrictEqual(Array.from(map.entries()), [['https://ex.org/feed.xml?_limit=3', 'v']]);
        assert.deepStrictEqual(parsed, [feed]);
    });
});

test('scanFeedHrefs: a > inside a quoted value does not end the link, and links after unfinished markup are found', () => {
    const pages = [
        '<link title="a > b" data-t-source="v" href="https://ex.org/f.xml">',
        "<link data-t-source='v' title='a > b' href=https://ex.org/f.xml>",
        '<!-- <link title="x --><link rel="icon" href="_a.png"><link href="https://ex.org/f.xml" data-t-source="v">',
        '<!-- <link title=" --><p>"</p><link data-t-source="v" href="https://ex.org/f.xml">'
    ];
    for (const html of pages) {
        const dir = mkTmp('bracify-feed-quoted-');
        write(dir, 'index.html', html);
        assert.deepStrictEqual(Array.from(feedsLib.scanFeedHrefs(dir)), [['https://ex.org/f.xml', 'v']], html);
    }
});

test('scanFeedHrefs: a long page is checked in a short time', () => {
    const dir = mkTmp('bracify-feed-long-');
    for (const [i, part] of ['<link ', '<link data-t-source ', '<link a="', `<link a="<link b='`].entries()) {
        write(dir, `p${i}.html`, part.repeat(Math.ceil(600000 / part.length)) + '\'"> data-t-source');
    }
    const t = Date.now();
    assert.strictEqual(feedsLib.scanFeedHrefs(dir).size, 0);
    const ms = Date.now() - t;
    assert.ok(ms < 3000, `took ${ms} ms`);
});

const imageIn = (summary, content = '') => parseFeed(rssOf(`<item><title>a</title><description><![CDATA[${summary}]]></description><content:encoded><![CDATA[${content}]]></content:encoded></item>`), 'https://ex.org/')[0].image;

test('parseFeed: the image in the text of an item: which src is read', () => {
    const ok = 'https://ex.org/a.png';
    assert.strictEqual(imageIn('<img alt="x" src="/a.png">'), ok);
    assert.strictEqual(imageIn("<IMG\nSRC = '/a.png'>"), ok);
    assert.strictEqual(imageIn('<img src=/a.png>'), ok);
    assert.strictEqual(imageIn('<img alt="x"><script src="/no.js"></script><img src="/a.png">'), ok, 'only a src before the > of the img');
    assert.strictEqual(imageIn('<img data-src="/no.png" src="/a.png">'), ok);
    assert.strictEqual(imageIn('<img src="ftp://ex.org/x.png"><img src="/a.png">'), ok);
    assert.strictEqual(imageIn('<p>x</p>', '<img src="/a.png">'), ok, 'the content after the summary');
    assert.strictEqual(imageIn(`<img alt="${'x'.repeat(1900)}" src="/a.png">`), ok);
    assert.strictEqual(imageIn(`<img alt="${'x'.repeat(2100)}" src="/a.png">`), '');
    assert.strictEqual(imageIn('x'.repeat(65536) + '<img src="/a.png">'), '', 'only the first 64 KB');
});

test('parseFeed: the search for an image stops after 50 unusable ones in the summary and the content together', () => {
    const bad = (n) => '<img src="ftp://ex.org/x.png">'.repeat(n);
    const good = '<img src="/a.png">';
    assert.strictEqual(imageIn(bad(49) + good), 'https://ex.org/a.png');
    assert.strictEqual(imageIn(bad(50) + good), '');
    assert.strictEqual(imageIn(bad(20), bad(29) + good), 'https://ex.org/a.png');
    assert.strictEqual(imageIn(bad(20), bad(30) + good), '');
});

test('parseFeed: many items with long texts are read in a short time', () => {
    const text = '<img '.repeat(13000);
    const xml = rssOf(Array.from({ length: 200 }, (_, i) => `<item><title>t${i}</title><description><![CDATA[${i}${text}]]></description></item>`).join(''));
    const t = Date.now();
    assert.strictEqual(parseFeed(xml, 'https://ex.org/').length, 200);
    const ms = Date.now() - t;
    assert.ok(ms < 4000, `took ${ms} ms`);
});

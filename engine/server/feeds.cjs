const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const { JSDOM } = require('jsdom');
const Bracify = require('../lib/engine.cjs');
const SYS_GITIGNORE = require('./sys-gitignore.cjs');

// External RSS / Atom feeds in data-t-source (#150). Spec: docs/ja/attributes.md ("外部のフィード"),
// docs/ja/security.md ("外部のフィードの取得"), docs/ja/settings.md ("Feed cache (minutes)").
//
// Only hrefs written as they are in the project's HTML are fetched (allowedHrefs). A source's `_` parameters are
// Bracify's conditions, the rest is the feed's URL. Items are normalized to { id, title, link, published, updated,
// summary, image, author } and cached in <data folder>/feeds/<key>.json as { url, fetchedAt, items, error, errorAt }.

const TIMEOUT_MS = 10000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_ITEMS = 500;
const SUMMARY_MAX = 1000;
const SCAN_TTL_MS = 2000;

const FEED_HREF = /^https?:\/\//i;
const isFeedHref = (href) => typeof href === 'string' && FEED_HREF.test(href.trim());

// --- Addresses that are never fetched: loopback, private, link-local, shared, multicast, reserved ---
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
    blocked.addSubnet(a, p, 'ipv4');
}
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64]]) blocked.addSubnet(a, p, 'ipv6');
function isPublicAddress(address) {
    const family = net.isIP(address);
    if (!family) return false;
    if (family === 6) {
        const lower = address.toLowerCase();
        // IPv4 inside IPv6 (::ffff:a.b.c.d, 64:ff9b::a.b.c.d / the hex forms): judged by the IPv4 address
        const mapped = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
        if (mapped) return isPublicAddress(mapped[1]);
        const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
        if (hex) {
            const n = (parseInt(hex[1], 16) << 16) >>> 0 | parseInt(hex[2], 16);
            return isPublicAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
        }
        return !blocked.check(address, 'ipv6');
    }
    return !blocked.check(address, 'ipv4');
}

// --- Text helpers ---
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
        const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
});
// Text of an HTML fragment: scripts / styles dropped, tags removed, entities decoded, whitespace collapsed
const htmlToText = (html) => decodeEntities(String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const cut = (s, n) => { const cps = Array.from(s); return cps.length > n ? cps.slice(0, n).join('') : s; };
const isoOf = (s) => { if (!s) return ''; const t = Date.parse(String(s).trim()); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
const httpUrl = (value, base) => {
    if (!value) return '';
    try { const u = new URL(String(value).trim(), base); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : ''; } catch (e) { return ''; }
};

// --- Parsing (RSS 2.0 / RSS 1.0 / Atom, with the media:, dc: and itunes: extensions) ---
const NS = {
    media: 'http://search.yahoo.com/mrss/',
    dc: 'http://purl.org/dc/elements/1.1/',
    itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
    content: 'http://purl.org/rss/1.0/modules/content/'
};
// ns undefined: an element of the feed itself (RSS without a namespace, Atom), never one of the extensions
const EXT = new Set(Object.values(NS));
const isEl = (el, local, ns) => el.nodeType === 1 && el.localName === local && (ns === undefined ? !EXT.has(el.namespaceURI || '') : el.namespaceURI === ns);
const kids = (el, local, ns) => Array.from(el.children).filter(c => isEl(c, local, ns));
const kid = (el, local, ns) => kids(el, local, ns)[0] || null;
const deep = (el, local, ns) => Array.from(el.getElementsByTagName('*')).filter(c => isEl(c, local, ns));
const textOf = (el) => (el ? el.textContent.trim() : '');

function imageOf(item, base, htmlSources) {
    // url="..." (YouTube and most feeds), or the URL as the element's text (note)
    for (const t of deep(item, 'thumbnail', NS.media)) { const u = httpUrl(t.getAttribute('url') || t.textContent, base); if (u) return u; }
    for (const c of deep(item, 'content', NS.media)) {
        if (c.getAttribute('medium') === 'image' || /^image\//i.test(c.getAttribute('type') || '')) { const u = httpUrl(c.getAttribute('url'), base); if (u) return u; }
    }
    for (const e of kids(item, 'enclosure')) {
        if (/^image\//i.test(e.getAttribute('type') || '')) { const u = httpUrl(e.getAttribute('url'), base); if (u) return u; }
    }
    for (const i of kids(item, 'image', NS.itunes)) { const u = httpUrl(i.getAttribute('href'), base); if (u) return u; }
    for (const html of htmlSources) {
        for (const m of String(html || '').matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
            const u = httpUrl(decodeEntities(m[1] ?? m[2] ?? m[3]), base);
            if (u) return u;
        }
    }
    return '';
}

function parseFeed(xml, feedUrl) {
    let doc;
    try { doc = new JSDOM(xml, { contentType: 'application/xml' }).window.document; } catch (e) { throw new Error('The feed is not valid XML'); }
    const root = doc.documentElement;
    if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('The feed is not valid XML');
    const atom = root.localName === 'feed';
    const entries = atom ? kids(root, 'entry') : deep(root, 'item');
    if (!atom && root.localName !== 'rss' && root.localName !== 'RDF') throw new Error('Not an RSS or Atom feed');
    const items = [];
    entries.slice(0, MAX_ITEMS).forEach((e, i) => {
        let link, id, published, updated, summaryHtml, author, contentHtml;
        if (atom) {
            const links = kids(e, 'link');
            const alt = links.find(l => !l.getAttribute('rel') || l.getAttribute('rel') === 'alternate') || links[0];
            link = httpUrl(alt && alt.getAttribute('href'), feedUrl);
            id = textOf(kid(e, 'id')) || link;
            published = isoOf(textOf(kid(e, 'published')) || textOf(kid(e, 'updated')));
            updated = isoOf(textOf(kid(e, 'updated')) || textOf(kid(e, 'published')));
            contentHtml = textOf(kid(e, 'content'));
            summaryHtml = textOf(kid(e, 'summary')) || contentHtml || textOf(deep(e, 'description', NS.media)[0]);
            const a = kid(e, 'author');
            author = a ? textOf(kid(a, 'name')) : '';
        } else {
            link = httpUrl(textOf(kid(e, 'link')), feedUrl);
            id = textOf(kid(e, 'guid')) || link;
            const dcDate = textOf(kid(e, 'date', NS.dc));
            const pub = textOf(kid(e, 'pubDate'));
            published = isoOf(pub || dcDate);
            updated = isoOf(dcDate || pub);
            contentHtml = textOf(kid(e, 'encoded', NS.content));
            summaryHtml = textOf(kid(e, 'description')) || contentHtml || textOf(deep(e, 'description', NS.media)[0]);
            author = textOf(kid(e, 'creator', NS.dc)) || textOf(kid(e, 'author'));
        }
        items.push({
            id: id || `item-${i + 1}`,
            title: htmlToText(textOf(kid(e, 'title'))),
            link,
            published,
            updated,
            summary: cut(htmlToText(summaryHtml), SUMMARY_MAX),
            image: imageOf(e, feedUrl, [summaryHtml, contentHtml]),
            author: htmlToText(author)
        });
    });
    return items;
}

// --- Fetching ---
// GET with the safety limits: http(s) only, no credentials in the URL, public addresses only (checked on the address the
// connection really uses, every redirect included), MAX_REDIRECTS, TIMEOUT_MS for the whole fetch and MAX_BYTES.
function fetchText(urlString, { isAllowedAddress = isPublicAddress, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
    const deadline = Date.now() + timeoutMs;
    const once = (urlStr, redirects) => new Promise((resolve, reject) => {
        let url;
        try { url = new URL(urlStr); } catch (e) { return reject(new Error('The feed URL is not valid')); }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error('Only http:// and https:// feeds are fetched'));
        if (url.username || url.password) return reject(new Error('A feed URL with a user name or password is not fetched'));
        const lookup = (hostname, options, cb) => {
            dns.lookup(hostname, { all: true }, (err, addresses) => {
                if (err) return cb(err);
                const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
                if (!list.length || list.some(a => !isAllowedAddress(a.address))) {
                    const e = new Error(`The feed's host ${hostname} is an internal address and is not fetched`);
                    e.code = 'BRACIFY_BLOCKED';
                    return cb(e);
                }
                if (options && options.all) return cb(null, list);
                cb(null, list[0].address, list[0].family);
            });
        };
        // A literal IP address skips the lookup: check it here
        const literal = url.hostname.replace(/^\[|\]$/g, '');
        if (net.isIP(literal) && !isAllowedAddress(literal)) return reject(new Error(`The feed's host ${literal} is an internal address and is not fetched`));
        const remaining = deadline - Date.now();
        if (remaining <= 0) return reject(new Error('The feed did not answer within 10 seconds'));
        const mod = url.protocol === 'https:' ? https : http;
        const req = mod.request(url, {
            method: 'GET',
            lookup,
            agent: false,
            headers: { 'User-Agent': 'Bracify feed reader', Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1' }
        }, (res) => {
            const status = res.statusCode || 0;
            if (status >= 300 && status < 400 && res.headers.location) {
                res.resume();
                if (redirects >= MAX_REDIRECTS) return reject(new Error('The feed redirected more than 3 times'));
                let next;
                try { next = new URL(res.headers.location, url).href; } catch (e) { return reject(new Error('The feed redirected to an invalid URL')); }
                return once(next, redirects + 1).then(resolve, reject);
            }
            if (status < 200 || status >= 300) { res.resume(); return reject(new Error(`The feed answered ${status}`)); }
            const declared = parseInt(res.headers['content-length'], 10);
            if (declared > maxBytes) { res.destroy(); return reject(new Error('The feed is larger than 5 MB')); }
            const chunks = [];
            let size = 0;
            res.on('data', (c) => {
                size += c.length;
                if (size > maxBytes) { res.destroy(); req.destroy(); reject(new Error('The feed is larger than 5 MB')); return; }
                chunks.push(c);
            });
            res.on('end', () => { if (size <= maxBytes) resolve({ text: Buffer.concat(chunks).toString('utf8'), url: url.href }); });
            res.on('error', reject);
        });
        req.setTimeout(remaining, () => req.destroy(new Error('The feed did not answer within 10 seconds')));
        req.on('error', (e) => reject(e.code === 'BRACIFY_BLOCKED' ? new Error(e.message) : e));
        req.end();
    });
    return once(urlString, 0);
}

// --- The href of a source: Bracify's `_` conditions and the feed's own URL ---
function splitHref(href) {
    const url = new URL(String(href).trim());
    const conditions = new URLSearchParams();
    for (const [k, v] of Array.from(url.searchParams)) {
        if (k.startsWith('_')) conditions.append(k, v);
    }
    for (const k of Array.from(new Set(conditions.keys()))) url.searchParams.delete(k);
    if (!Array.from(url.searchParams).length) url.search = '';
    return { fetchUrl: url.href, conditions };
}

// The feed hrefs written in the project's HTML, as written (attribute entities decoded); none with a placeholder
function scanFeedHrefs(projectDir) {
    const out = new Map(); // href -> source name
    const root = path.resolve(projectDir);
    const walk = (dir) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const e of entries) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || (dir === root && e.name === '_sys')) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) {
                let html;
                try { html = fs.readFileSync(full, 'utf8'); } catch (err) { continue; }
                for (const tag of html.match(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
                    const name = /\sdata-t-source\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
                    const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
                    if (!name || !href) continue;
                    const value = decodeEntities(href[1] ?? href[2] ?? href[3]).trim();
                    if (!isFeedHref(value) || /[{}]/.test(value)) continue;
                    if (!out.has(value)) out.set(value, decodeEntities(name[1] ?? name[2] ?? name[3]));
                }
            }
        }
    };
    walk(root);
    return out;
}

// Adds a feeds/ line to <_sys>/.gitignore (creates it with the shared content when missing; other lines untouched)
function ignoreFeeds(sysDir) {
    const file = path.join(sysDir, '.gitignore');
    try {
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
            if (e.code !== 'ENOENT') return;
            try { fs.writeFileSync(file, SYS_GITIGNORE, { flag: 'wx' }); return; } catch (e2) { if (e2.code !== 'EEXIST') return; text = fs.readFileSync(file, 'utf8'); }
        }
        if (text.split(/\r?\n/).some(l => l.trim() === 'feeds/' || l.trim() === 'feeds')) return;
        fs.appendFileSync(file, (text === '' || /\n$/.test(text) ? '' : '\n') + 'feeds/\n');
    } catch (e) { /* not writable */ }
}

class Feeds {
    /**
     * options: {
     *   projectDir,                       the project (its HTML is the list of allowed feeds)
     *   cacheDir,                         <data folder>/feeds
     *   build: false,                     true for static builds: always fetch, never write the cache
     *   cacheMinutes: () => number,       the "Feed cache (minutes)" setting
     *   logger: (line) => void,
     *   isAllowedAddress, timeoutMs       (tests)
     * }
     */
    constructor(options) {
        this.projectDir = path.resolve(options.projectDir);
        this.cacheDir = options.cacheDir;
        this.build = !!options.build;
        this.cacheMinutes = options.cacheMinutes || (() => 30);
        this.logger = options.logger || (() => { });
        this.fetchOptions = { isAllowedAddress: options.isAllowedAddress, timeoutMs: options.timeoutMs };
        if (!this.fetchOptions.isAllowedAddress) delete this.fetchOptions.isAllowedAddress;
        if (!this.fetchOptions.timeoutMs) delete this.fetchOptions.timeoutMs;
        this.inflight = new Map(); // fetchUrl -> promise
        this.fetchedThisBuild = new Map(); // fetchUrl -> items (build: one fetch per feed and build)
        this.scan = null;
    }

    allowed() {
        if (!this.scan || Date.now() - this.scan.at > SCAN_TTL_MS) this.scan = { at: Date.now(), hrefs: scanFeedHrefs(this.projectDir) };
        return this.scan.hrefs;
    }

    isAllowed(href) {
        return this.allowed().has(String(href).trim());
    }

    cacheFile(fetchUrl) {
        return path.join(this.cacheDir, crypto.createHash('sha256').update(fetchUrl).digest('hex').slice(0, 32) + '.json');
    }

    readCache(fetchUrl) {
        try {
            const c = JSON.parse(fs.readFileSync(this.cacheFile(fetchUrl), 'utf8'));
            return c && c.url === fetchUrl && Array.isArray(c.items) ? c : null;
        } catch (e) { return null; }
    }

    writeCache(fetchUrl, entry) {
        if (this.build) return;
        try {
            fs.mkdirSync(this.cacheDir, { recursive: true });
            const sysDir = path.join(this.projectDir, '_sys');
            if (path.resolve(path.dirname(this.cacheDir)) === sysDir) ignoreFeeds(sysDir);
            const file = this.cacheFile(fetchUrl);
            const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(entry));
            fs.renameSync(tmp, file);
        } catch (e) {
            this.logger(`[Feed] Could not write the cache: ${e.message}`);
        }
    }

    // Fetches now; the cache gets the items (or keeps the old ones and records the error). Resolves the entry.
    refresh(fetchUrl) {
        if (this.inflight.has(fetchUrl)) return this.inflight.get(fetchUrl);
        const job = (async () => {
            const old = this.readCache(fetchUrl);
            try {
                const { text } = await fetchText(fetchUrl, this.fetchOptions);
                const items = parseFeed(text, fetchUrl);
                const entry = { url: fetchUrl, fetchedAt: new Date().toISOString(), items, error: '', errorAt: '' };
                this.writeCache(fetchUrl, entry);
                this.logger(`[Feed] Fetched ${fetchUrl}: ${items.length} items`);
                return entry;
            } catch (e) {
                const message = String((e && e.message) || e).slice(0, 300);
                this.logger(`[Feed] Could not fetch ${fetchUrl}: ${message}`);
                const entry = { url: fetchUrl, fetchedAt: old ? old.fetchedAt : '', items: old ? old.items : [], error: message, errorAt: new Date().toISOString() };
                this.writeCache(fetchUrl, entry);
                return entry;
            }
        })().finally(() => this.inflight.delete(fetchUrl));
        this.inflight.set(fetchUrl, job);
        return job;
    }

    // The items of a feed: fresh cache as it is; stale cache at once with a background refresh; no cache: wait.
    // A build fetches every feed once (its cache is only the fallback).
    async items(fetchUrl) {
        if (this.build) {
            if (!this.fetchedThisBuild.has(fetchUrl)) this.fetchedThisBuild.set(fetchUrl, this.refresh(fetchUrl).then(e => e.items));
            return this.fetchedThisBuild.get(fetchUrl);
        }
        const cached = this.readCache(fetchUrl);
        const ttl = Math.max(1, Number(this.cacheMinutes()) || 30) * 60 * 1000;
        const last = cached ? Date.parse(cached.errorAt || cached.fetchedAt || '') : NaN;
        if (cached && Number.isFinite(last) && Date.now() - last < ttl) return cached.items;
        if (cached && cached.fetchedAt) {
            this.refresh(fetchUrl).catch(() => { });
            return cached.items;
        }
        return (await this.refresh(fetchUrl)).items;
    }

    /**
     * Answers a data-t-source href that is a feed URL, like fetchSource does for project data: an array (with _total),
     * the single item of _limit=1, or [] when the href is not one written in the project's HTML.
     */
    async source(href, { maxLimit = 0 } = {}) {
        if (!this.isAllowed(href)) {
            this.logger(`[Feed] WARNING: ${href} is not fetched: only feed URLs written as they are in the project's HTML (no { } placeholders) are fetched.`);
            return Object.defineProperty([], '_total', { value: 0, writable: true, configurable: true });
        }
        const { fetchUrl, conditions } = splitHref(href);
        const cap = typeof maxLimit === 'function' ? maxLimit() : maxLimit;
        if (cap > 0 && conditions.has('_limit')) {
            const asked = parseInt(conditions.get('_limit'), 10);
            if (!(asked >= 0 && asked <= cap)) conditions.set('_limit', String(cap));
        }
        const items = structuredClone(await this.items(fetchUrl));
        const query = conditions.toString();
        const result = query ? Bracify.filterLocalData(items, '?' + query) : items;
        if (Array.isArray(result) && typeof result._total !== 'number') Object.defineProperty(result, '_total', { value: result.length, writable: true, configurable: true });
        return result;
    }

    // For Studio: { url, fetchedAt, error, items } of one source name (null when the name is not a feed)
    describe(name) {
        for (const [href, n] of this.allowed()) {
            if (n !== name) continue;
            const { fetchUrl } = splitHref(href);
            const c = this.readCache(fetchUrl);
            return { name, href, url: fetchUrl, fetchedAt: c ? c.fetchedAt : '', error: c ? c.error : '', items: c ? c.items : [] };
        }
        return null;
    }
}

module.exports = { Feeds, isFeedHref, isPublicAddress, parseFeed, fetchText, splitHref, scanFeedHrefs, MAX_ITEMS };

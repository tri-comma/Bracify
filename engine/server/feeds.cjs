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
const RETRY_MS = 60 * 1000; // a feed never fetched successfully is tried again after a minute

const FEED_HREF = /^https?:\/\//i;
const isFeedHref = (href) => typeof href === 'string' && FEED_HREF.test(href.trim());

// --- Addresses that are never fetched: loopback, private, link-local, shared, multicast, reserved ---
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
    blocked.addSubnet(a, p, 'ipv4');
}
// fec0::/10 is the deprecated site-local range; 64:ff9b:1::/48 is the local-use NAT64 prefix (RFC 8215), whose IPv4
// position depends on the network's own prefix length: both are internal by definition and are refused outright.
for (const [a, p] of [['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64], ['64:ff9b:1::', 48]]) blocked.addSubnet(a, p, 'ipv6');

// The 8 16-bit words of an IPv6 address (a trailing dotted IPv4 included), or null
function ipv6Words(address) {
    let s = String(address).toLowerCase().replace(/%.*$/, '');
    const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
    if (v4) {
        const b = v4.slice(1).map(Number);
        if (b.some(x => x > 255)) return null;
        s = s.slice(0, v4.index) + ((b[0] << 8) | b[1]).toString(16) + ':' + ((b[2] << 8) | b[3]).toString(16);
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const part = (h) => (h ? h.split(':') : []);
    const head = part(halves[0]), tail = halves.length === 2 ? part(halves[1]) : [];
    const fill = 8 - head.length - tail.length;
    if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
    const words = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
    if (words.some(w => !/^[0-9a-f]{1,4}$/.test(w))) return null;
    return words.map(w => parseInt(w, 16));
}
const v4Of = (hi, lo) => [hi >>> 8, hi & 255, lo >>> 8, lo & 255].join('.');

// An IPv6 address that embeds an IPv4 address is judged by that IPv4 address (docs/ja/security.md):
//   ::a.b.c.d (IPv4-compatible, ::/96, which also covers :: and ::1), ::ffff:a.b.c.d (IPv4-mapped),
//   ::ffff:0:a.b.c.d (IPv4-translated), 64:ff9b::a.b.c.d (NAT64 well-known prefix), 2002:aabb:ccdd::/48 (6to4)
function embeddedIPv4(w) {
    const zero = (from, to) => w.slice(from, to).every(x => x === 0);
    if (zero(0, 6)) return v4Of(w[6], w[7]);
    if (zero(0, 5) && w[5] === 0xffff) return v4Of(w[6], w[7]);
    if (zero(0, 4) && w[4] === 0xffff && w[5] === 0) return v4Of(w[6], w[7]);
    if (w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6)) return v4Of(w[6], w[7]);
    if (w[0] === 0x2002) return v4Of(w[1], w[2]);
    return null;
}

function isPublicAddress(address) {
    const family = net.isIP(address);
    if (!family) return false;
    if (family === 4) return !blocked.check(address, 'ipv4');
    const words = ipv6Words(address);
    if (!words) return false;
    const v4 = embeddedIPv4(words);
    if (v4) return isPublicAddress(v4);
    return !blocked.check(address, 'ipv6');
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
// Text of an HTML fragment: comments, scripts and styles dropped, tags removed, entities decoded, whitespace collapsed.
// A single left-to-right pass (no backtracking regex), so a 5 MB summary of unclosed `<script` or `<` stays linear.
function htmlToText(html) {
    const s = String(html);
    let out = '';
    let i = 0;
    const noClose = {}; // tag name -> position from which no closing tag exists
    while (i < s.length) {
        const lt = s.indexOf('<', i);
        if (lt === -1) { out += s.slice(i); break; }
        out += s.slice(i, lt);
        if (s.startsWith('<!--', lt)) {
            const end = s.indexOf('-->', lt + 4);
            if (end === -1) break;
            out += ' ';
            i = end + 3;
            continue;
        }
        const gt = s.indexOf('>', lt + 1);
        if (gt === -1) { out += s.slice(lt); break; }
        out += ' ';
        i = gt + 1;
        const m = /^<(script|style)\b/i.exec(s.slice(lt, Math.min(gt + 1, lt + 8)));
        if (!m) continue;
        const name = m[1].toLowerCase();
        if (noClose[name] !== undefined && i >= noClose[name]) continue;
        const re = new RegExp(`</${name}\\s*>`, 'ig');
        re.lastIndex = i;
        const close = re.exec(s);
        if (close) i = close.index + close[0].length;
        else noClose[name] = i;
    }
    return decodeEntities(out).replace(/\s+/g, ' ').trim();
}
const plainText = (s) => String(s).replace(/\s+/g, ' ').trim();
// Browsers drop leading C0 controls and spaces and every tab / newline before reading a URL's scheme
const SCRIPT_SCHEME = /^(?:javascript|vbscript|data):/i;
const unsafeId = (id) => SCRIPT_SCHEME.test(String(id).replace(/^[\u0000-\u0020]+/, '').replace(/[\t\n\r]/g, ''));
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
// Walk the children one by one (firstElementChild / nextElementSibling): reading el.children as an array costs time that
// grows with the square of the number of children in this DOM, which a feed with many siblings would turn into minutes.
const kids = (el, local, ns) => {
    const out = [];
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (isEl(c, local, ns)) out.push(c);
    return out;
};
const kid = (el, local, ns) => {
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (isEl(c, local, ns)) return c;
    return null;
};
const textOf = (el) => (el ? el.textContent.trim() : '');
// media: elements of an item: its own children first, then those of its media:group (YouTube). Never deeper, so the
// work per item is bounded by its direct children.
const media = (item, local) => {
    const own = kids(item, local, NS.media);
    const group = kid(item, 'group', NS.media);
    return group ? own.concat(kids(group, local, NS.media)) : own;
};

// Limits checked before a document is parsed. Building the DOM costs about 5 µs per element and blocks the server's
// event loop, and each element costs more the deeper it is nested (the DOM checks its ancestors on every insertion: 3,000
// nested items took over a second). 100,000 elements is about half a second, while real feeds of 500 items stay far
// below it (a podcast item has a few dozen elements; HTML in CDATA or escaped text is not counted), and no real feed
// nests 200 levels. 5 MB of `<a/>` would be over a million elements.
const MAX_ELEMENTS = 100000;
const MAX_DEPTH = 200;
// Unusable image URLs read per item before the search for its image stops
const MAX_BAD_IMAGES = 50;
// One pass over the text: the number of elements and the nesting depth, stopping at the first limit passed.
// Returns the reason the document is refused, or ''.
function tooComplex(xml) {
    let n = 0;
    let depth = 0;
    let i = 0;
    const len = xml.length;
    while ((i = xml.indexOf('<', i)) !== -1) {
        if (xml.startsWith('<![CDATA[', i)) { const e = xml.indexOf(']]>', i + 9); if (e === -1) break; i = e + 3; continue; }
        if (xml.startsWith('<!--', i)) { const e = xml.indexOf('-->', i + 4); if (e === -1) break; i = e + 3; continue; }
        // A processing instruction (<?xml ...?>) is skipped as a whole, so nothing inside it is read as markup
        if (xml.startsWith('<?', i)) { const e = xml.indexOf('?>', i + 2); if (e === -1) break; i = e + 2; continue; }
        // Any other declaration (<!DOCTYPE ...>): one without an internal subset is skipped as a whole. A feed that declares
        // its own subset ([ ... ]) is refused: feeds do not need one, and it could hide markup from this count.
        if (xml.startsWith('<!', i)) {
            let k = i + 2;
            let q = 0;
            for (; k < len; k++) {
                const ch = xml.charCodeAt(k);
                if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 91) return 'The feed declares its own document type, which is not read'; else if (ch === 62) break;
            }
            i = k + 1;
            continue;
        }
        const c = xml.charCodeAt(i + 1);
        if (c === 47) { if (depth > 0) depth--; i += 2; continue; } // </name>
        if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 58 || c > 127)) { i++; continue; }
        if (++n > MAX_ELEMENTS) return `The feed has more than ${MAX_ELEMENTS} elements`;
        // the end of the start tag, skipping quoted attribute values
        let j = i + 1;
        let quote = 0;
        for (; j < len; j++) {
            const ch = xml.charCodeAt(j);
            if (quote) { if (ch === quote) quote = 0; } else if (ch === 34 || ch === 39) quote = ch; else if (ch === 62) break;
        }
        if (j >= len) break;
        if (xml.charCodeAt(j - 1) !== 47 && ++depth > MAX_DEPTH) return `The feed nests its elements more than ${MAX_DEPTH} levels deep`;
        i = j + 1;
    }
    return '';
}

function imageOf(item, base, htmlSources) {
    // url="..." (YouTube and most feeds), or the URL as the element's text (note)
    for (const t of media(item, 'thumbnail')) { const u = httpUrl(t.getAttribute('url') || t.textContent, base); if (u) return u; }
    for (const c of media(item, 'content')) {
        if (c.getAttribute('medium') === 'image' || /^image\//i.test(c.getAttribute('type') || '')) { const u = httpUrl(c.getAttribute('url'), base); if (u) return u; }
    }
    for (const e of kids(item, 'enclosure')) {
        if (/^image\//i.test(e.getAttribute('type') || '')) { const u = httpUrl(e.getAttribute('url'), base); if (u) return u; }
    }
    for (const i of kids(item, 'image', NS.itunes)) { const u = httpUrl(i.getAttribute('href'), base); if (u) return u; }
    const seen = new Set();
    let bad = 0;
    for (const full of htmlSources) {
        // Only the first 64 KB of each source, and each source once (the summary may be the content itself): the image of
        // an item is near its start, and this keeps the search short whatever the item holds
        const html = String(full || '').slice(0, 65536);
        if (!html || seen.has(html)) continue;
        seen.add(html);
        // The first src within 2,000 characters of each `<img` and before its `>`. The next src and the next `>` are kept
        // from one `<img` to the next, so the text is read once.
        const img = /<img\b/gi;
        const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
        let s;
        let gt = -2; // -1: no `>` is left
        while (img.exec(html)) {
            const from = img.lastIndex;
            if (!s || s.index < from) { src.lastIndex = from; s = src.exec(html); }
            if (!s) break;
            if (gt !== -1 && gt < from) gt = html.indexOf('>', from);
            if ((gt !== -1 && gt < s.index) || s.index - from > 2000) continue;
            const u = httpUrl(decodeEntities(s[1] ?? s[2] ?? s[3]), base);
            if (u) return u;
            if (++bad >= MAX_BAD_IMAGES) return '';
            img.lastIndex = s.index + s[0].length;
        }
    }
    return '';
}

// The title: Atom type="html" / "xhtml" has its tags removed (xhtml's tags are elements, so its text is already
// without them); RSS and Atom text titles keep every character.
function titleOf(el, atom) {
    if (!el) return '';
    const type = atom ? (el.getAttribute('type') || '').trim().toLowerCase() : '';
    return type === 'html' ? htmlToText(el.textContent) : plainText(el.textContent);
}

function parseFeed(xml, feedUrl) {
    xml = String(xml);
    const refused = tooComplex(xml);
    if (refused) throw new Error(refused);
    let doc;
    try { doc = new JSDOM(xml, { contentType: 'application/xml' }).window.document; } catch (e) { throw new Error('The feed is not valid XML'); }
    const root = doc.documentElement;
    if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('The feed is not valid XML');
    const atom = root.localName === 'feed';
    if (!atom && root.localName !== 'rss' && root.localName !== 'RDF') throw new Error('Not an RSS or Atom feed');
    // Only the items directly under the feed: Atom entries of the root, RSS 2.0 items of the channel, RSS 1.0 items of
    // rdf:RDF. An item nested inside an item is not read.
    let entries;
    if (atom) entries = kids(root, 'entry');
    else if (root.localName === 'rss') { const channel = kid(root, 'channel'); entries = channel ? kids(channel, 'item') : []; }
    else entries = kids(root, 'item');
    const items = [];
    entries.slice(0, MAX_ITEMS).forEach((e, i) => {
        let link, id, published, updated, summaryHtml, author, contentHtml;
        const mediaDescription = () => textOf(media(e, 'description')[0]);
        if (atom) {
            const links = kids(e, 'link');
            const alt = links.find(l => !l.getAttribute('rel') || l.getAttribute('rel') === 'alternate') || links[0];
            link = httpUrl(alt && alt.getAttribute('href'), feedUrl);
            id = textOf(kid(e, 'id')) || link;
            published = isoOf(textOf(kid(e, 'published')) || textOf(kid(e, 'updated')));
            updated = isoOf(textOf(kid(e, 'updated')) || textOf(kid(e, 'published')));
            contentHtml = textOf(kid(e, 'content'));
            summaryHtml = textOf(kid(e, 'summary')) || contentHtml || mediaDescription();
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
            summaryHtml = textOf(kid(e, 'description')) || contentHtml || mediaDescription();
            author = textOf(kid(e, 'creator', NS.dc)) || textOf(kid(e, 'author'));
        }
        // An id is kept as it is (tag:, urn:, yt:video:...), except one a browser would run as a script in an href
        if (!id || unsafeId(id)) id = `item-${i + 1}`;
        items.push({
            id,
            title: titleOf(kid(e, 'title'), atom),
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
    // One timer for the whole fetch (name lookups, redirects and the transfer of the body): a server that answers a
    // byte at a time is cut off too. It destroys the request in progress.
    let current = null;
    let settled = false;
    let timer;
    // Every request of this fetch (one per redirect): all are closed once the fetch is over, so that no connection keeps
    // downloading after the answer was given
    const requests = [];
    const outer = new Promise((resolveAll, rejectAll) => {
        const finish = (fn) => (v) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(v);
            for (const r of requests) if (!r.destroyed) r.destroy();
        };
        const resolve = finish(resolveAll), reject = finish(rejectAll);
        timer = setTimeout(() => {
            const e = new Error('The feed did not answer within 10 seconds');
            reject(e);
            if (current) current.destroy(e);
        }, timeoutMs);
        const once = (urlStr, redirects) => {
            if (settled) return;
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
            const mod = url.protocol === 'https:' ? https : http;
            const req = mod.request(url, {
                method: 'GET',
                lookup,
                agent: false,
                headers: { 'User-Agent': 'Bracify feed reader', Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1' }
            }, (res) => {
                const status = res.statusCode || 0;
                if (status >= 300 && status < 400 && res.headers.location) {
                    // The body of a redirect is not needed: the connection is closed instead of read to its end
                    req.destroy();
                    if (redirects >= MAX_REDIRECTS) return reject(new Error('The feed redirected more than 3 times'));
                    let next;
                    try { next = new URL(res.headers.location, url).href; } catch (e) { return reject(new Error('The feed redirected to an invalid URL')); }
                    return once(next, redirects + 1);
                }
                if (status < 200 || status >= 300) { reject(new Error(`The feed answered ${status}`)); return; }
                const declared = parseInt(res.headers['content-length'], 10);
                if (declared > maxBytes) { req.destroy(); return reject(new Error('The feed is larger than 5 MB')); }
                const chunks = [];
                let size = 0;
                res.on('error', reject);
                res.on('data', (c) => {
                    size += c.length;
                    if (size > maxBytes) { reject(new Error('The feed is larger than 5 MB')); req.destroy(); return; }
                    chunks.push(c);
                });
                res.on('end', () => { if (size <= maxBytes) resolve({ text: Buffer.concat(chunks).toString('utf8'), url: url.href }); });
                // A connection closed before the end of the body
                res.on('close', () => { if (!res.complete) reject(new Error('The feed connection was closed')); });
            });
            current = req;
            requests.push(req);
            // An earlier request of this fetch (closed after a redirect) is no longer listened to
            req.on('error', (e) => req === current && reject(e.code === 'BRACIFY_BLOCKED' ? new Error(e.message) : e));
            req.end();
        };
        once(urlString, 0);
    });
    return outer;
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

// Whether a <link> of the page has data-t-source and an href that starts like an absolute URL (h…, or an entity such as
// &#104;). A `>` inside a quoted value does not end the tag; a tag without an end goes on to the end of the text. Each
// next match is kept from one `<link` to the next, and no quoted value is passed twice, so the text is read once.
function mayHaveFeedLink(html) {
    const link = /<link\b/gi;
    const source = /\bdata-t-source\b/gi;
    const href = /\bhref\s*=\s*(?:["']\s*)?(?:h|&)/gi;
    const token = /=\s*(?:"[^"]*"|'[^']*')|>/g;
    const next = (re, from, last) => { if (last && last.index >= from) return last; re.lastIndex = from; return re.exec(html); };
    const passed = new Set(); // quoted values that led to a `>` too early for a previous `<link`, so for this one too
    let s, h, first;
    while (link.exec(html)) {
        const from = link.lastIndex;
        if (!(s = next(source, from, s)) || !(h = next(href, from, h))) return false;
        const both = Math.max(s.index, h.index);
        let t = first = next(token, from, first);
        while (t && t.index < both && t[0] !== '>' && !passed.has(t.index)) {
            passed.add(t.index);
            t = next(token, t.index + t[0].length);
        }
        if (!t || t.index > both) return true;
    }
    return false;
}

// The [href, source name] of the feed links of one HTML file, read with the HTML parser the server renders with, so
// the attribute values (entities such as `&amp;`, `&lowbar;`, `&amp_x` without `;`) are exactly the ones a page asks
// for. None with a placeholder.
function feedLinksOf(html) {
    // Most pages use data-t-source for the project's own data: the HTML parser (slow, and on the request path) only reads
    // a file that may have a feed link
    if (!mayHaveFeedLink(html)) return [];
    let doc;
    try { doc = new JSDOM(html).window.document; } catch (e) { return []; }
    const out = [];
    for (const link of doc.querySelectorAll('link[data-t-source][href]')) {
        const value = link.getAttribute('href').trim();
        if (!isFeedHref(value) || /[{}]/.test(value)) continue;
        out.push([value, link.getAttribute('data-t-source')]);
    }
    doc.defaultView.close();
    return out;
}

// The feed hrefs written in the project's HTML, as written. fileCache (path -> { mtimeMs, size, links }) keeps what
// each file gave: a file whose modification time and size did not change is not read again, so a scan of an
// unchanged project is a walk of its folders and nothing more.
function scanFeedHrefs(projectDir, fileCache = new Map()) {
    const out = new Map(); // href -> source name
    const root = path.resolve(projectDir);
    const seen = new Set();
    const walk = (dir) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const e of entries) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || (dir === root && e.name === '_sys')) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) {
                let st;
                try { st = fs.statSync(full); } catch (err) { continue; }
                seen.add(full);
                let cached = fileCache.get(full);
                if (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size) {
                    let html;
                    try { html = fs.readFileSync(full, 'utf8'); } catch (err) { continue; }
                    cached = { mtimeMs: st.mtimeMs, size: st.size, links: feedLinksOf(html) };
                    fileCache.set(full, cached);
                }
                for (const [href, name] of cached.links) if (!out.has(href)) out.set(href, name);
            }
        }
    };
    walk(root);
    for (const k of Array.from(fileCache.keys())) if (!seen.has(k)) fileCache.delete(k);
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
     *   isAllowedAddress, timeoutMs, now  (tests; now: () => ms, the clock of the cache)
     * }
     */
    constructor(options) {
        this.projectDir = path.resolve(options.projectDir);
        this.cacheDir = options.cacheDir;
        this.build = !!options.build;
        this.cacheMinutes = options.cacheMinutes || (() => 30);
        const logger = options.logger || (() => { });
        // A logger that throws never turns into a rejected refresh
        this.logger = (line) => { try { logger(line); } catch (e) { /* ignored */ } };
        this.now = options.now || Date.now;
        this.fetchOptions = { isAllowedAddress: options.isAllowedAddress, timeoutMs: options.timeoutMs };
        if (!this.fetchOptions.isAllowedAddress) delete this.fetchOptions.isAllowedAddress;
        if (!this.fetchOptions.timeoutMs) delete this.fetchOptions.timeoutMs;
        this.inflight = new Map(); // fetchUrl -> promise
        this.fetchedThisBuild = new Map(); // fetchUrl -> items (build: one fetch per feed and build)
        this.scan = null;
        this.scanFiles = new Map(); // HTML file -> what it gave at its last modification time (scanFeedHrefs)
    }

    // The allowed feed hrefs. Scanned again at most every SCAN_TTL_MS, so a new href in a page is seen within 2 s;
    // only HTML files that changed since are parsed again.
    allowed() {
        if (!this.scan || Date.now() - this.scan.at > SCAN_TTL_MS) this.scan = { at: Date.now(), hrefs: scanFeedHrefs(this.projectDir, this.scanFiles) };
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

    // Fetches now; the cache gets the items (or keeps the old ones and records the error). Resolves the entry and never
    // rejects, so a refresh in the background cannot become an unhandled rejection.
    refresh(fetchUrl) {
        if (this.inflight.has(fetchUrl)) return this.inflight.get(fetchUrl);
        const stamp = () => new Date(this.now()).toISOString();
        const job = (async () => {
            const old = this.readCache(fetchUrl);
            try {
                const { text } = await fetchText(fetchUrl, this.fetchOptions);
                const items = parseFeed(text, fetchUrl);
                const entry = { url: fetchUrl, fetchedAt: stamp(), items, error: '', errorAt: '' };
                this.writeCache(fetchUrl, entry);
                this.logger(`[Feed] Fetched ${fetchUrl}: ${items.length} items`);
                return entry;
            } catch (e) {
                const message = String((e && e.message) || e).slice(0, 300);
                this.logger(`[Feed] Could not fetch ${fetchUrl}: ${message}`);
                const entry = { url: fetchUrl, fetchedAt: old ? old.fetchedAt : '', items: old ? old.items : [], error: message, errorAt: stamp() };
                this.writeCache(fetchUrl, entry);
                return entry;
            }
        })().catch((e) => ({ url: fetchUrl, fetchedAt: '', items: [], error: String((e && e.message) || e).slice(0, 300), errorAt: '' }))
            .finally(() => this.inflight.delete(fetchUrl));
        this.inflight.set(fetchUrl, job);
        return job;
    }

    // The items of a feed: fresh cache as it is; stale cache at once with a background refresh; no items yet: wait.
    // A feed never fetched successfully is tried again by a request RETRY_MS after the last failure (not after the
    // cache time). A build fetches every feed once (its cache is only the fallback).
    async items(fetchUrl) {
        if (this.build) {
            if (!this.fetchedThisBuild.has(fetchUrl)) this.fetchedThisBuild.set(fetchUrl, this.refresh(fetchUrl).then(e => e.items));
            return this.fetchedThisBuild.get(fetchUrl);
        }
        const cached = this.readCache(fetchUrl);
        const now = this.now();
        if (cached && !cached.fetchedAt) {
            const failed = Date.parse(cached.errorAt || '');
            if (Number.isFinite(failed) && now - failed < RETRY_MS) return cached.items;
            return (await this.refresh(fetchUrl)).items;
        }
        const ttl = Math.max(1, Number(this.cacheMinutes()) || 30) * 60 * 1000;
        const last = cached ? Date.parse(cached.errorAt || cached.fetchedAt || '') : NaN;
        if (cached && Number.isFinite(last) && now - last < ttl) return cached.items;
        if (cached) {
            this.refresh(fetchUrl);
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
        // Only the control parameters and the keyword search: any other condition of a feed is ignored
        for (const key of Array.from(conditions.keys())) if (!['_limit', '_offset', '_sort', '_order', '_fields', '_q', '_q_in'].includes(key)) conditions.delete(key);
        const query = conditions.toString();
        const result = query ? Bracify.filterLocalData(items, '?' + query, false, { feed: true }) : items;
        if (Array.isArray(result) && typeof result._total !== 'number') Object.defineProperty(result, '_total', { value: result.length, writable: true, configurable: true });
        return result;
    }

    // For Studio: the feeds of the project, one per fetch URL (the href without its `_` conditions): [{ name, url }].
    // name is the source name of the first href with that URL.
    list() {
        const byUrl = new Map();
        for (const [href, name] of this.allowed()) {
            let fetchUrl;
            try { fetchUrl = splitHref(href).fetchUrl; } catch (e) { continue; }
            if (!byUrl.has(fetchUrl)) byUrl.set(fetchUrl, { name, url: fetchUrl });
        }
        return Array.from(byUrl.values());
    }

    // For Studio: { name, url, fetchedAt, error, items } of one fetch URL (null when it is not a feed of the project)
    describe(url) {
        const feed = this.list().find(f => f.url === url);
        if (!feed) return null;
        const c = this.readCache(feed.url);
        return { ...feed, fetchedAt: c ? c.fetchedAt : '', error: c ? c.error : '', items: c ? c.items : [] };
    }
}

module.exports = { Feeds, isFeedHref, isPublicAddress, parseFeed, fetchText, splitHref, scanFeedHrefs, MAX_ITEMS, MAX_ELEMENTS, MAX_DEPTH };

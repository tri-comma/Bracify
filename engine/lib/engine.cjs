/**
 * Bracify Engine - Unified Core (SSR & CSR)
 */

const factory = function () {
    let rootHandle = null;

    // --- Utilities ---
    // The text of a value. An object that cannot be turned into a text (a field named toString, for example) is shown like any
    // other object.
    function toText(v) {
        try { return String(v); } catch (e) { return '[object Object]'; }
    }
    // An object or a list as its text, so that comparing it or making a number of it cannot fail
    const plainOf = (v) => v !== null && typeof v === 'object' ? toText(v) : v;
    // A value inside a URL query. Half of a surrogate pair, which cannot be encoded, becomes U+FFFD.
    const encodeValue = (v) => encodeURIComponent(toText(v).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, m => m.length === 2 ? m : '\uFFFD'));
    // Text that a browser would read as the end of the element around it (</xmp>, or </noscript> inside a <noscript>, whose
    // content a browser with scripts reads as text) gets a space: "< /xmp>". Everything else is served as it is.
    const splitEndTags = (text, names) => text.replace(new RegExp('<(?=/(?:' + names.join('|') + '))', 'gi'), '< ');
    function guardRawText(root) {
        if (!root.querySelectorAll) return;
        for (const el of root.querySelectorAll('xmp, iframe, noembed, noframes, plaintext')) {
            if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
            const text = el.textContent;
            const safe = splitEndTags(text, [el.tagName, ...(el.closest('noscript') ? ['noscript'] : [])]);
            if (safe !== text) el.textContent = safe;
        }
        for (const el of root.querySelectorAll('noscript *')) {
            for (const attr of Array.from(el.attributes)) {
                const safe = splitEndTags(attr.value, ['noscript']);
                if (safe !== attr.value) attr.value = safe;
            }
        }
    }
    function isTruthy(val) {
        if (val === undefined || null === val || false === val || 0 === val || "" === val) return false;
        if (Array.isArray(val)) return val.length > 0;
        if (typeof val === 'object') {
            const proto = Object.getPrototypeOf(val);
            if (proto === null || proto === Object.prototype) {
                return Object.keys(val).length > 0;
            }
        }
        return true;
    }

    // Allow-list URL sanitizer. Normalizes like the browser URL parser (strip leading
    // C0 controls + space, drop TAB/LF/CR anywhere) before reading the scheme. Values without a
    // scheme (relative URLs) are returned unchanged.
    const SAFE_SCHEMES = ['http', 'https', 'mailto', 'tel'];
    // Raster images cannot execute script (unlike svg+xml / html), so data: URIs of these are allowed.
    const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp|avif|bmp);/i;
    function sanitizeUrl(url) {
        if (typeof url !== 'string') return url;
        const normalized = url.replace(/^[\u0000-\u0020]+/, '').replace(/[\t\n\r]/g, '');
        const m = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
        if (m && !SAFE_SCHEMES.includes(m[1].toLowerCase()) && !SAFE_DATA_IMAGE.test(normalized)) return 'about:blank';
        return url;
    }

    // srcset / imagesrcset: sanitize the URL of each candidate, drop unsafe candidates.
    function sanitizeSrcset(val) {
        // Candidate = URL (non-whitespace run, so commas inside data: URLs survive) + optional descriptors up to the next comma.
        const out = [];
        const re = /[\s,]*([^\s]+)([^,]*)/g;
        const text = String(val).trimEnd(); // so that every search finds a candidate at once
        let m;
        while ((m = re.exec(text))) {
            let url = m[1], desc = m[2].trim();
            let end = url.length;
            while (end && url[end - 1] === ',') end--;
            if (end < url.length) { url = url.slice(0, end); desc = ''; }
            if (!url || sanitizeUrl(url) !== url) continue;
            out.push(desc ? url + ' ' + desc : url);
        }
        return out.join(', ');
    }

    // <meta http-equiv=refresh content="0;url=...">: mirror the browser's refresh parser
    // (time, separators [\s;,], optional "url=", optional quote) and sanitize the URL part.
    function sanitizeMetaRefresh(val) {
        return String(val).replace(/^(\s*[\d.]*[\s;,]*(?:url\s*=\s*)?['"]?)([\s\S]*)$/i, (_, p, u) => p + sanitizeUrl(u));
    }

    const URL_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'cite', 'background',
        'codebase', 'longdesc', 'manifest', 'icon', 'dynsrc', 'lowsrc'];

    const SVG_ANIMATION = ['animate', 'set', 'animatetransform', 'animatemotion'];

    // Returns the safe value for a data-bound attribute, or null to drop the attribute.
    function sanitizeAttributeValue(el, name, val) {
        name = name.toLowerCase();
        if (name === 'srcdoc') return null; // bound srcdoc must not carry markup
        if (URL_ATTRIBUTES.includes(name)) return sanitizeUrl(val);
        if (name === 'data' && el.tagName.toLowerCase() === 'object') return sanitizeUrl(val);
        if (name === 'ping') return String(val).split(/\s+/).filter(Boolean).map(sanitizeUrl).join(' ');
        if (name === 'srcset' || name === 'imagesrcset') return sanitizeSrcset(val);
        if (name === 'content' && el.tagName.toLowerCase() === 'meta') {
            const he = el.getAttribute('http-equiv') || '';
            if (/^refresh$/i.test(he) || he.indexOf('{') !== -1) return sanitizeMetaRefresh(val);
        }
        // SVG animation can write any attribute (incl. href) from to/from/by/values
        if (SVG_ANIMATION.includes(el.tagName.toLowerCase())) {
            if (name === 'attributename') {
                const target = String(val).trim().toLowerCase();
                if (URL_ATTRIBUTES.includes(target) || /(^|:)(href|src|srcdoc|data|on.*)$/.test(target)) return null;
            }
            if (['to', 'from', 'by', 'values'].includes(name)) return String(val).split(';').map(sanitizeUrl).join(';');
        }
        return val;
    }

    // Automatic data relation: `obj.X` resolves through `X_id` / `XId` to the record
    // (matched by `id`) in the root data source named after the plural of X.
    const NO_RELATION = {};
    // Per-array id index (first record wins), built on first use.
    const relationIndexes = new WeakMap();
    function relationIndex(arr) {
        let idx = relationIndexes.get(arr);
        if (!idx) {
            idx = new Map();
            for (const r of arr) {
                if (r && typeof r === 'object' && r.id !== undefined && r.id !== null && !idx.has(toText(r.id))) idx.set(toText(r.id), r);
            }
            relationIndexes.set(arr, idx);
        }
        return idx;
    }
    // The names a source of `key` may have: category -> categorys, categoryes, categories, category
    function pluralNames(key) {
        const names = [key + 's', key + 'es'];
        if (key.endsWith('y')) names.push(key.slice(0, -1) + 'ies');
        names.push(key);
        return names;
    }
    // Returns { value, name }: the related record and the source it was looked for in
    function lookupRelated(root, obj, key) {
        if (!root || typeof root !== 'object' || !key) return NO_RELATION;
        let fk = obj[key + '_id'];
        if (fk === undefined) fk = obj[key + 'Id'];
        if (fk === undefined || fk === null) return NO_RELATION;
        const has = (n) => Object.prototype.hasOwnProperty.call(root, n);
        for (const n of pluralNames(key)) {
            if (!has(n) || root[n] === undefined || root[n] === null || typeof root[n] !== 'object') continue;
            const src = root[n];
            const rec = Array.isArray(src) ? relationIndex(src).get(toText(fk))
                : (toText(src.id) === toText(fk) ? src : undefined);
            return { value: rec, name: n };
        }
        return NO_RELATION;
    }

    // --- Lists of related records, parent / children, and sources found by their data name (#57) ---
    // A render keeps two maps in its data (symbols: they follow { ...data } and never reach JSON):
    // SOURCES: { byName: Map(name -> source), notice }, every data-t-source read so far, with its original value.
    // KINDS: Map(name -> { source, related }), which source the value now under that name (a row, a scope) comes from. Kept by
    // name, not on the value: two sources may share one array. related: the value itself was found by relate().
    const SOURCES = Symbol('bracify.sources');
    const KINDS = Symbol('bracify.kinds');

    // data: the file name in _sys/data (null for a feed). narrowed: it has a condition (keys only: which source is used must not
    // depend on the visitor's URL). cut / partial: some records are missing by id, _limit or _offset / or by the total too.
    function describeSource(name, href, value) {
        const [path, query] = String(href).split('#')[0].split(/\?(.*)/s);
        const m = /^[\\/]?_sys[\\/]data[\\/]([a-zA-Z0-9_-]+)\.json$/.exec(path);
        const keys = Array.from(new URLSearchParams(query || '').keys());
        const cut = keys.some(k => k === 'id' || k === '_limit' || k === '_offset');
        const source = { name, data: m ? m[1] : null, value, cut };
        source.narrowed = keys.some(k => k !== '_sort' && k !== '_order');
        source.partial = cut || value._total > recordsOf(source).length;
        return source;
    }
    const recordsOf = (source) => Array.isArray(source.value) ? source.value : [source.value];

    // Per source value, built on first use: the field names of its records, and the records by the text of a link field
    const sourceIndexes = new WeakMap();
    function sourceIndex(source) {
        let index = sourceIndexes.get(source.value);
        if (!index) {
            index = { fields: new Set(), links: new Map() };
            for (const r of recordsOf(source)) {
                if (r && typeof r === 'object') for (const k of Object.keys(r)) if (r[k] !== undefined) index.fields.add(k);
            }
            sourceIndexes.set(source.value, index);
        }
        return index;
    }
    const isBlank = (v) => v === undefined || v === null || v === '';
    const foreignKey = (record, name) => record[name + '_id'] !== undefined ? record[name + '_id'] : record[name + 'Id'];
    // The records of a source whose link field is this id, in their order. link: a name (author: author_id / authorId), or null for `id`
    function linkedRecords(source, link, id) {
        const { links } = sourceIndex(source);
        if (!links.has(link)) {
            const byId = new Map();
            for (const r of recordsOf(source)) {
                if (!r || typeof r !== 'object') continue;
                const v = link === null ? r.id : foreignKey(r, link);
                if (isBlank(v) || typeof v === 'object') continue;
                if (byId.has(String(v))) byId.get(String(v)).push(r); else byId.set(String(v), [r]);
            }
            links.set(link, byId);
        }
        return (!isBlank(id) && typeof id !== 'object' && links.get(link).get(String(id))) || [];
    }
    const linkField = (source, link) => [link + '_id', link + 'Id'].find(f => sourceIndex(source).fields.has(f));

    // The sources that read this data: { open: one without conditions, any: whether there is one at all }
    function sourcesOfData(byName, data) {
        let open = null, any = false;
        for (const s of byName.values()) {
            if (s.data !== data) continue;
            any = true;
            if (!s.narrowed && (!open || s.name < open.name)) open = s;
        }
        return { open, any };
    }

    // The reverse of pluralNames, and the likeliest form of each for a notice
    const singularNames = (name) => [/ies$/.test(name) && name.slice(0, -3) + 'y', /es$/.test(name) && name.slice(0, -2),
        /s$/.test(name) && name.slice(0, -1), name].filter(Boolean);
    const likelySingular = (name) => name.replace(/(.)ies$/, '$1y').replace(/(ss|x|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1');
    const likelyPlural = (name) => /[^aeiou]y$/.test(name) ? name.slice(0, -1) + 'ies' : name + (/(s|x|z|ch|sh)$/.test(name) ? 'es' : 's');

    // What the author is told about a relation that finds nothing (never the visitor). Only names are written, and nothing at
    // all when one of them could break the line of a log.
    const NOTICE_NAME = /^[\p{L}\p{M}\p{N}_.-]{1,100}$/u;
    function tell({ notice }, names, text, isNote = false) {
        if (notice && names.every(n => NOTICE_NAME.test(n))) notice(text, isNote);
    }
    // write(line, isNote): each notice once per `seen`, 1000 at most
    const relationNotices = (write, seen = new Set()) => (text, isNote) => {
        if (seen.has(text) || seen.size >= 1000) return;
        seen.add(text);
        write(`[Bracify] ${isNote ? 'Note' : 'WARNING'}: ${text}`, isNote);
    };
    const sourceLink = (name, data) => `<link data-t-source="${name}" href="_sys/data/${data}.json">`;

    // `obj.key` for a record of a known source that has no such field: { value, kind }, or null when the name is no relation.
    // The order is that of docs/ja/attributes.md; a missing source or link field gives undefined, never a wrong count.
    function relate(registry, obj, kind, key, path) {
        const { byName } = registry;
        const { name, data } = kind.source;
        const none = { value: undefined, kind: undefined };
        const one = (source, id) => ({ value: linkedRecords(source, null, id)[0], kind: { source, related: true } });
        const list = (source, link) => ({ value: linkedRecords(source, link, obj.id), kind: { source, related: true } });
        const narrowedOnly = (wanted, advice) => {
            tell(registry, [path, wanted], `"${path}": every data source that reads "${wanted}" has conditions. ${advice} (all its records will be in the page source).`);
            return none;
        };
        // The same data, for parent and children
        const self = () => {
            const named = byName.get(data);
            return named && named.data === data && !named.cut ? named : sourcesOfData(byName, data).open;
        };
        const noSelf = () => narrowedOnly(data, `Add ${sourceLink(byName.has(data) ? 'all_' + data : data, data)}`);

        const fk = foreignKey(obj, key);
        if (!isBlank(fk)) {
            const found = pluralNames(key).map(n => [n, sourcesOfData(byName, n)]);
            const open = found.find(([, s]) => s.open);
            if (open) return one(open[1].open, fk);
            if (key === 'parent' && data) {
                const source = self();
                return source ? one(source, fk) : noSelf();
            }
            const narrowed = found.find(([, s]) => s.any);
            if (narrowed) return narrowedOnly(narrowed[0], `Name the one to use "${narrowed[0]}", or add ${sourceLink(narrowed[0], narrowed[0])}`);
            const plural = likelyPlural(key);
            tell(registry, [path, plural], `"${path}": no data source for it. Add ${sourceLink(plural, plural)} before it.`);
            return none;
        }
        if ((key + '_id') in obj || (key + 'Id') in obj) return none; // a relation of this record, not filled in

        if (!key.startsWith('_')) {
            const { open, any } = sourcesOfData(byName, key);
            const source = byName.get(key) || open;
            if (!source && any) return narrowedOnly(key, `Name the one to use "${key}", or add ${sourceLink(key, key)}`);
            if (source) {
                const own = singularNames(name);
                const link = own.concat(data ? singularNames(data) : []).find(x => linkField(source, x));
                const wanted = likelySingular(name) + '_id';
                if (!link && recordsOf(source).length) {
                    tell(registry, [path, key, wanted], `"${path}": no record of "${key}" has ${wanted}.`);
                    return none;
                }
                if (source.partial) tell(registry, [path, key], `"${path}": only part of "${key}" is loaded (id / _limit / _offset), so records may be missing.`);
                if (link && !own.includes(link) && /s$/.test(name)) {
                    tell(registry, [path, key, link, wanted], `"${path}" uses ${linkField(source, link)}, because no record of "${key}" has ${wanted}.`, true);
                }
                return list(source, link || null);
            }
        }

        if (key === 'children' && data) {
            const source = self();
            if (!source) return noSelf();
            if (linkField(source, 'parent')) return list(source, 'parent');
        }
        return null;
    }

    // --- Fields Bracify adds to every saved record (#122, docs/ja/data-api.md "作成日時と更新日時") ---
    // RECORD_META: never taken from what is sent, never a schema field. DATE_META: those of them that hold a time; their
    // conditions take a date in the site's time zone.
    const RECORD_META = ['_created_at', '_updated_at'];
    const DATE_META = ['_created_at', '_updated_at'];

    // Whether a field name is, or passes through, one of them (a._created_at, meta[_created_at], _Created_At ...)
    function isRecordMeta(name) {
        return String(name).split(/[.[\]]/).some(p => RECORD_META.includes(p.trim().toLowerCase()));
    }

    // A copy of sent data without them at any depth. An object that only held them goes away with its key (left empty, it
    // would replace a stored value or hide a data source); an item of a list stays as {} to keep the positions.
    // Not recursive: the data may be nested as deep as the sender likes.
    function stripRecordMeta(value) {
        const pairs = []; // [original, copy] of every object and list, the outer ones first
        const copyOf = (v) => {
            if (!v || typeof v !== 'object') return v;
            const copy = Array.isArray(v) ? [] : {};
            pairs.push([v, copy]);
            return copy;
        };
        const out = copyOf(value);
        for (let i = 0; i < pairs.length; i++) {
            const [v, copy] = pairs[i];
            for (const k of Object.keys(v)) {
                if (Array.isArray(v) || !(k === '__proto__' || isRecordMeta(k))) copy[k] = copyOf(v[k]);
            }
        }
        for (const [v, copy] of pairs.reverse()) {
            if (Array.isArray(copy)) continue;
            for (const k of Object.keys(copy)) {
                const c = copy[k];
                if (c && typeof c === 'object' && !Array.isArray(c) && !Object.keys(c).length && Object.keys(v[k]).length) delete copy[k];
            }
        }
        return out;
    }

    // Whether two records hold the same content: only the record's own id and RECORD_META are left out (a nested id counts),
    // the order of keys does not matter, the order of lists and the types do
    function sameContent(a, b) {
        const text = (v, top) => {
            if (Array.isArray(v)) return '[' + v.map(x => text(x)).join(',') + ']';
            if (v && typeof v === 'object') {
                const keys = Object.keys(v).filter(k => v[k] !== undefined && !(top && (k === 'id' || RECORD_META.includes(k))));
                return '{' + keys.sort().map(k => JSON.stringify(k) + ':' + text(v[k])).join(',') + '}';
            }
            return v === undefined ? 'null' : JSON.stringify(v);
        };
        return text(a, true) === text(b, true);
    }

    // The id of a new record that was sent without one
    const newId = () => Date.now().toString(36) + Math.random().toString(36).substr(2, 4);

    // now: an ISO string, one per write
    function stampCreate(record, now) {
        return { ...record, _created_at: now, _updated_at: now };
    }
    // A record without a created time does not get one (the real time is not known)
    function stampUpdate(existing, merged, now) {
        const out = { ...merged, _updated_at: now };
        if (existing && Object.prototype.hasOwnProperty.call(existing, '_created_at')) out._created_at = existing._created_at;
        else delete out._created_at;
        return out;
    }

    // --- Dates and the site's time zone (#122) ---
    // A "wall time" below is the date and time a clock shows, kept as the milliseconds of the same digits in UTC.
    const zoneFormats = new Map();
    // The formatter of a time zone. An unknown name (an old browser, for example) is that of the runtime, with one warning.
    function zoneFormat(timeZone) {
        const key = timeZone || '';
        if (!zoneFormats.has(key)) {
            const make = (tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
            let format;
            try { format = make(timeZone || undefined); } catch (e) {
                console.warn(`[Bracify] Unknown time zone "${timeZone}": the time zone of this device is used.`);
                format = make(undefined);
            }
            zoneFormats.set(key, format);
        }
        return zoneFormats.get(key);
    }

    // Date.UTC, but years 0 to 99 are not 1900 to 1999
    function utcTime(y, mo, d, h = 0, mi = 0, s = 0, ms = 0) {
        const date = new Date(0);
        date.setUTCFullYear(y, mo - 1, d);
        return date.setUTCHours(h, mi, s, ms);
    }

    function wallTime(time, timeZone) {
        const seconds = Math.floor(time / 1000) * 1000;
        const p = {};
        for (const { type, value } of zoneFormat(timeZone).formatToParts(new Date(seconds))) p[type] = Number(value);
        return utcTime(p.year, p.month, p.day, p.hour % 24, p.minute, p.second) + (time - seconds);
    }

    // The moment of a wall time in the time zone: the earlier one when the clock shows it twice, and the moment after the
    // change when a daylight saving change skips it
    function timeOfWall(wall, timeZone) {
        const candidates = [-86400000, 86400000].map(d => wall - (wallTime(wall + d, timeZone) - (wall + d)));
        const real = candidates.filter(t => wallTime(t, timeZone) === wall);
        return real.length ? Math.min(...real) : Math.max(...candidates);
    }

    // The values of _sys for one render: { now, today, __timeZone }. __timeZone is internal (a template cannot read it).
    function sysTime(date, timeZone) {
        return {
            now: date.toISOString(),
            today: new Date(wallTime(date.getTime(), timeZone)).toISOString().slice(0, 10),
            __timeZone: zoneFormat(timeZone).resolvedOptions().timeZone
        };
    }
    const timeZoneOf = (data) => (data && data._sys && data._sys.__timeZone) || undefined;

    const YEAR_MONTH = /^(\d{4})(?:-(\d{2}))?$/;
    const DATE_TIME = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?)?$/;
    // A date text that ends with a time zone or an offset. An offset counts only after a time ("12-11-2026" has none).
    const ENDS_WITH_ZONE = /(?:(?:[\d ]|[AP]M)(?:Z|UTC?|GMT|[ECMP][SD]T)|(?:GMT|UTC?) ?[+-]\d{1,2}(?::?\d{2})?|\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)? ?(?:[AP]M)? ?[+-]\d{2}(?::?\d{2})?)$/i;
    // Visitors send these texts, so the time must grow only with the length: the comment at the end ("(Japan Standard Time)")
    // is cut off and runs of spaces become one before the pattern, which then has nothing to repeat over them.
    function hasZone(text) {
        // No real date is this long. It is shown as it is written, as every date was before the time zone (#122).
        if (text.length > 100) return false;
        const comment = text.endsWith(')') ? text.indexOf('(', text.lastIndexOf(')', text.length - 2) + 1) : -1;
        return ENDS_WITH_ZONE.test((comment === -1 ? text : text.slice(0, comment)).replace(/\s+/g, ' ').trimEnd());
    }

    // The wall time that the date pipe shows, or null when the value is not a date. A value with an offset (or a number) is
    // a moment, shown in the time zone; a value without one is shown as it is written.
    function shownTime(value, timeZone) {
        const text = typeof value === 'string' ? value.trim() : null;
        const m = text !== null && (YEAR_MONTH.exec(text) || DATE_TIME.exec(text));
        if (m) {
            const [y, mo = 1, d = 1, h = 0, mi = 0, s = 0] = m.slice(1).map(x => x === undefined ? undefined : Number(x));
            if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59 || s > 59) return null;
            return utcTime(y, mo, d, h, mi, s);
        }
        const date = new Date(text === null ? plainOf(value) : text);
        if (isNaN(date.getTime())) return null;
        if (timeZone && (text === null || hasZone(text))) return wallTime(date.getTime(), timeZone);
        return utcTime(date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
    }

    // A comparison of a DATE_META field as text comparisons with UTC times: dateCondition('lte', '2026-12-11', 'Asia/Tokyo')
    // -> [['lt', '2026-12-11T15:00:00.000Z'], ['gte', NO_TIME]]. A date, month or year is that whole period in the time zone.
    // :lt and :lte get a lower bound, so that a record with an empty time never matches.
    const NO_TIME = '0000-01-01T00:00:00.000Z';
    function dateCondition(op, value, timeZone) {
        const text = String(value).trim();
        if (text === '') return [[op, value]];
        const floor = op === 'lt' || op === 'lte' ? [['gte', NO_TIME]] : [];
        // Years outside 0000 to 9999 have another text form, which would not compare
        const iso = (time) => new Date(Math.min(Math.max(time, utcTime(0, 1, 1)), utcTime(9999, 12, 31, 23, 59, 59, 999))).toISOString();
        const isDate = (y, mo, d) => mo >= 1 && mo <= 12 && d >= 1 && new Date(utcTime(y, mo, d)).getUTCDate() === d;
        let m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
        if (m) {
            const y = Number(m[1]), mo = Number(m[2] || 1), d = Number(m[3] || 1);
            if (!isDate(y, mo, d)) return [[op, value], ...floor];
            const wall = op === 'gte' || op === 'lt' ? utcTime(y, mo, d)
                : m[3] ? utcTime(y, mo, d + 1) : m[2] ? utcTime(y, mo + 1, 1) : utcTime(y + 1, 1, 1);
            return [[op === 'gte' || op === 'gt' ? 'gte' : 'lt', iso(timeOfWall(wall, timeZone))], ...floor];
        }
        m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(?:(Z)|([+-])(\d{2})(?::?(\d{2}))?)?$/i.exec(text);
        if (m) {
            const [y, mo, d, h, mi, s] = m.slice(1, 7).map(x => Number(x || 0));
            if (!isDate(y, mo, d) || h > 24 || mi > 59 || s > 59) return [[op, value], ...floor];
            const wall = utcTime(y, mo, d, h, mi, s, Number(((m[7] || '') + '000').slice(0, 3)));
            const offset = m[9] ? (m[9] === '-' ? -1 : 1) * (Number(m[10]) * 60 + Number(m[11] || 0)) * 60000 : 0;
            return [[op, iso(m[8] || m[9] ? wall - offset : timeOfWall(wall, timeZone))], ...floor];
        }
        return [[op, value], ...floor];
    }

    // The same for the comma separated values of data-t-if: a list of dateCondition results, kept because the same condition
    // is checked for every row (the values may be a long list from the URL). All are dropped when their texts pass 100000
    // characters together, so what stays in memory is limited; one that is longer by itself is still kept, alone.
    const dateConditions = new Map();
    let dateConditionsLength = 0;
    function dateConditionsOf(op, values, timeZone) {
        const key = JSON.stringify([op, values, timeZone]);
        if (!dateConditions.has(key)) {
            if (dateConditionsLength + key.length > 100000) {
                dateConditions.clear();
                dateConditionsLength = 0;
            }
            dateConditionsLength += key.length;
            dateConditions.set(key, values.split(',').map(v => dateCondition(op, v, timeZone)));
        }
        return dateConditions.get(key);
    }

    // Data API filters with the comparisons of DATE_META fields replaced as above. Two conditions that become the same key
    // keep the narrower one. Empty values and unresolved placeholders are left alone (they are ignored later).
    function expandDateFilters(filters, timeZone) {
        const out = {};
        const ignored = (v) => v === undefined || v === null || v === '' || (String(v).includes('{') && String(v).includes('}'));
        const put = (key, op, value) => {
            const narrower = ignored(out[key]) || (op === 'gt' || op === 'gte' ? value > out[key] : value < out[key]);
            if (narrower) out[key] = value;
        };
        for (const [key, raw] of Object.entries(filters || {})) {
            const m = /^(.*):(gt|gte|lt|lte)$/.exec(key);
            if (!m || !DATE_META.includes(m[1]) || ignored(raw)) {
                if (!(key in out) || !ignored(raw)) Object.defineProperty(out, key, { value: raw, enumerable: true, writable: true, configurable: true });
                continue;
            }
            for (const [op, v] of dateCondition(m[2], String(raw), timeZone)) put(`${m[1]}:${op}`, op, v);
        }
        return out;
    }

    function getNestedValue(data, path, noExpand = false, noRelation = false) {
        return resolvePath(data, path, noExpand, noRelation).value;
    }

    // The value of a path and the source its records come from (undefined for a plain field): { value, kind }.
    // forList: the path of a data-t-list
    function resolvePath(data, path, forList = false, noRelation = false) {
        if (!path) return {};
        let isNegative = false;
        if (path.startsWith('!')) {
            isNegative = true;
            path = path.substring(1);
        }
        const keys = path.split('.');
        let value = data;
        let kind;

        for (let i = 0; i < keys.length; i++) {
            let key = keys[i];

            // Try to match the longest possible key from current segments (for dotted keys from data-t-list)
            for (let j = keys.length - 1; j > i; j--) {
                const combined = keys.slice(i, j + 1).join('.');
                if (value && typeof value === 'object' && combined in value) {
                    key = combined;
                    i = j;
                    break;
                }
            }

            if (value === undefined || value === null) break;

            // Security: Prevent accessing prototype properties
            // __flash (#120, the restored form values) and __timeZone (#122) are internal: a template can never read them
            if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key === '__flash' || key === '__timeZone') {
                value = undefined;
                break;
            }

            // Handle automatic expansion of single-item arrays for traversal
            // Skip if key starts with '_' (meta properties like _length, but not the record fields _created_at ...) or is a number index
            const isNumericKey = !isNaN(parseInt(key));
            if (Array.isArray(value) && (!key.startsWith('_') || RECORD_META.includes(key)) && !isNumericKey && !['map', 'filter', 'forEach', 'reduce', 'slice'].includes(key)) {
                if (value.length === 1) {
                    value = value[0];
                } else if (value.length > 1) {
                    value = undefined;
                    break;
                }
            }

            if (key === '_length') {
                if (value !== undefined && value !== null && typeof value.length === 'number') {
                    value = value.length;
                    kind = undefined;
                    continue;
                }
            }
            // _total: matches before _limit/_offset (meta property set by the data fetchers); falls back to the length
            if (key === '_total' && Array.isArray(value) && typeof value._total !== 'number') {
                value = value.length;
                kind = undefined;
                continue;
            }

            if (value === undefined || value === null) break;
            if (!noRelation && typeof value === 'object' && !Array.isArray(value) && !(key in value)) {
                const related = lookupRelated(data, value, key);
                if (related !== NO_RELATION) {
                    value = related.value;
                    // Still no text once relate() was on the way: {authors.books.author}
                    const next = data[KINDS] && data[KINDS].get(related.name);
                    kind = next && { ...next, related: next.related || !!(kind && kind.related) };
                    continue;
                }
                if (kind) {
                    const shown = keys.slice(0, i + 1).join('.');
                    const found = relate(data[SOURCES], value, kind, key, shown);
                    if (found) { ({ value, kind } = found); continue; }
                    // Only a list or a count of a name that no record has: any other may just be a field not filled in (as
                    // children is without any parent_id)
                    const counted = keys[i + 1] === '_length' || keys[i + 1] === '_total' || (forList && i === keys.length - 1);
                    if (counted && key !== 'children' && !key.startsWith('_') && !sourceIndex(kind.source).fields.has(key)) {
                        tell(data[SOURCES], [shown, key], `"${shown}": no such field, and no data source "${key}" is loaded.`);
                    }
                }
            }
            if (value === data) kind = data[KINDS] && data[KINDS].get(key);
            else if (!(Array.isArray(value) && isNumericKey)) kind = undefined;
            value = value[key];
        }

        return isNegative ? { value: !isTruthy(value) } : { value, kind };
    }

    const pipes = {
        // timeZone: the site's (#122), given by resolveValue; the runtime's without one
        date: (value, format, timeZone) => {
            if (!value) return '';
            const shown = shownTime(value, timeZone);
            if (shown === null) return value;
            const date = new Date(shown);
            let str = format || 'yyyy/mm/dd';
            const map = {
                yyyy: date.getUTCFullYear(),
                mm: ('0' + (date.getUTCMonth() + 1)).slice(-2),
                dd: ('0' + date.getUTCDate()).slice(-2),
                HH: ('0' + date.getUTCHours()).slice(-2),
                MM: ('0' + date.getUTCMinutes()).slice(-2),
                SS: ('0' + date.getUTCSeconds()).slice(-2)
            };
            for (const key in map) str = str.replace(key, map[key]);
            return str;
        },
        number: (value) => (value === undefined || value === null) ? '' : Number(plainOf(value)).toLocaleString(),
        currency: (value, currencyCode) => {
            if (value === undefined || value === null || value === '') return '';
            const num = Number(plainOf(value));
            if (isNaN(num)) return value;
            try {
                return new Intl.NumberFormat(undefined, { style: 'currency', currency: currencyCode || 'JPY' }).format(num);
            } catch (e) {
                return num.toLocaleString();
            }
        },
        uppercase: (value) => (value === undefined || value === null) ? '' : toText(value).toUpperCase(),
        lowercase: (value) => (value === undefined || value === null) ? '' : toText(value).toLowerCase(),
        truncate: (value, lengthArg) => {
            if (value === undefined || value === null) return '';
            const str = toText(value);
            const length = parseInt(lengthArg, 10);
            if (!lengthArg || isNaN(length) || length < 0) return str;
            const chars = Array.from(str);
            if (chars.length <= length) return str;
            if (length <= 3) return chars.slice(0, length).join('');
            return chars.slice(0, length - 3).join('') + '...';
        },
        default: (value, fallback) => {
            const isEmpty = value === undefined || value === null || value === '';
            return isEmpty ? (fallback !== undefined ? fallback : '') : value;
        },
        ternary: (value, trueVal, falseVal) => {
            const result = isTruthy(value) ? trueVal : falseVal;
            return result !== undefined ? result : '';
        },
        json: (value) => { try { return JSON.stringify(value, null, 2); } catch (e) { return toText(value); } }
    };
    // Pipes that turn a text into HTML (#126). They never change the value: only applyTextBindings() builds the elements,
    // after every other pipe, so an attribute, a condition or a caller of resolveValue() always gets the text itself.
    const HTML_PIPES = ['lines', 'markdown'];
    const HTML_PIPE_NAME = /lines|markdown/; // a quick test before looking closer

    // --- Pipe expression parsing ("filter1: 'a', 'b' | filter2: arg") ---
    // Splits on `delimiter` at the top level only, leaving quoted sections ('...'/"...") intact.
    // An unterminated quote simply runs to the end of the string as a single segment.
    function splitTopLevel(str, delimiter) {
        const result = [];
        let start = 0;
        let quoteChar = null;
        for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            if (quoteChar) {
                if (ch === quoteChar) quoteChar = null;
            } else if (ch === "'" || ch === '"') {
                quoteChar = ch;
            } else if (ch === delimiter) {
                result.push(str.slice(start, i));
                start = i + 1;
            }
        }
        result.push(str.slice(start));
        return result;
    }

    function indexOfTopLevel(str, char) {
        let quoteChar = null;
        for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            if (quoteChar) {
                if (ch === quoteChar) quoteChar = null;
            } else if (ch === "'" || ch === '"') {
                quoteChar = ch;
            } else if (ch === char) {
                return i;
            }
        }
        return -1;
    }

    function stripQuotes(str) {
        const trimmed = str.trim();
        if (trimmed.length >= 2) {
            const first = trimmed[0];
            const last = trimmed[trimmed.length - 1];
            if ((first === "'" || first === '"') && first === last) {
                return trimmed.slice(1, -1);
            }
        }
        return trimmed;
    }

    // "truncate: 20 | uppercase" -> [{ name: 'truncate', args: ['20'] }, { name: 'uppercase', args: [] }]
    function parsePipes(pipeExpr) {
        if (!pipeExpr) return [];
        return splitTopLevel(pipeExpr, '|').map(part => {
            const trimmed = part.trim();
            const colonIdx = indexOfTopLevel(trimmed, ':');
            let name, argsStr;
            if (colonIdx === -1) { name = trimmed; argsStr = ''; }
            else { name = trimmed.slice(0, colonIdx).trim(); argsStr = trimmed.slice(colonIdx + 1); }
            const args = argsStr.trim() ? splitTopLevel(argsStr, ',').map(stripQuotes) : [];
            return { name, args };
        });
    }

    // Whether the reference path's top-level key is present in the current data
    // (i.e. "loaded", as opposed to not-yet-fetched). Used to decide whether an
    // undefined value should leave the placeholder intact for later evaluation.
    function isTopLevelLoaded(lookupKey, data) {
        let key = lookupKey.startsWith('!') ? lookupKey.substring(1) : lookupKey;
        const topKey = key.split('.')[0];
        return !!(data && typeof data === 'object' && topKey in data);
    }

    // --- Arithmetic Expression Evaluation (placeholders like {price * 1.1}) ---
    // Detect whether a placeholder body contains an arithmetic expression.
    // +, *, /, % and parentheses are unambiguous operators. A '-' is treated as an
    // operator only when not glued to a path segment (e.g. "price - 5", "-5"),
    // so hyphenated data keys like "first-name" keep working as plain lookups.
    function isArithmeticExpression(str) {
        if (typeof str !== 'string') return false;
        if (/[+*/%()]/.test(str)) return true;
        return /(^|[\s(])-/.test(str);
    }

    // Tokenize an arithmetic expression into numbers, variable paths and operators.
    // Returns null when an unexpected character is encountered (safe non-expression).
    function tokenizeArithmetic(expr) {
        const tokens = [];
        let i = 0;
        const n = expr.length;
        while (i < n) {
            const ch = expr[i];
            if (/\s/.test(ch)) { i++; continue; }
            // Number literal (integer or decimal)
            if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(expr[i + 1] || ''))) {
                let j = i;
                while (j < n && /[0-9.]/.test(expr[j])) j++;
                tokens.push({ type: 'number', value: parseFloat(expr.slice(i, j)) });
                i = j;
                continue;
            }
            // Variable path (e.g. _sys.query._offset, item.price, projects._index)
            if (/[A-Za-z_$]/.test(ch)) {
                let j = i;
                while (j < n && /[A-Za-z0-9_$.]/.test(expr[j])) j++;
                tokens.push({ type: 'ident', value: expr.slice(i, j) });
                i = j;
                continue;
            }
            if ('+-*/%'.indexOf(ch) !== -1) { tokens.push({ type: 'op', value: ch }); i++; continue; }
            if (ch === '(') { tokens.push({ type: 'paren', value: '(' }); i++; continue; }
            if (ch === ')') { tokens.push({ type: 'paren', value: ')' }); i++; continue; }
            return null; // Unexpected character -> not evaluable as arithmetic
        }
        return tokens;
    }

    // Convert a resolved variable value to a number, falling back to 0 for
    // undefined/null/non-numeric values (safe evaluation, no interruption).
    function toNumber(val) {
        if (val === undefined || val === null) return 0;
        if (typeof val === 'number') return isNaN(val) ? 0 : val;
        const num = Number(plainOf(val));
        return isNaN(num) ? 0 : num;
    }

    // Clean up floating point artifacts (e.g. 0.1 * 3 -> 0.30000000000000004).
    function cleanFloat(n) {
        if (!isFinite(n)) return 0;
        return Math.round(n * 1e12) / 1e12;
    }

    // Safe arithmetic evaluator (no eval/Function) supporting +, -, *, /, %,
    // parentheses, and variable paths resolved from the data context.
    function evaluateExpression(expr, data) {
        const tokens = tokenizeArithmetic(String(expr));
        if (!tokens || tokens.length === 0) return 0;
        let pos = 0;
        const peek = () => tokens[pos];
        const next = () => tokens[pos++];

        function parsePrimary() {
            const tok = peek();
            if (!tok) return 0;
            if (tok.type === 'number') { next(); return tok.value; }
            if (tok.type === 'ident') {
                next();
                return toNumber(getNestedValue(data, tok.value));
            }
            if (tok.type === 'paren' && tok.value === '(') {
                next();
                const v = parseAddSub();
                if (peek() && peek().type === 'paren' && peek().value === ')') next();
                return v;
            }
            if (tok.type === 'op' && (tok.value === '-' || tok.value === '+')) {
                next();
                const v = parsePrimary();
                return tok.value === '-' ? -v : v;
            }
            return 0;
        }

        function parseMulDiv() {
            let left = parsePrimary();
            while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
                const op = next().value;
                const right = parsePrimary();
                if (op === '*') left = left * right;
                else if (op === '/') left = right === 0 ? 0 : left / right; // Guard division by zero
                else left = right === 0 ? 0 : left % right;
            }
            return left;
        }

        function parseAddSub() {
            let left = parseMulDiv();
            while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
                const op = next().value;
                const right = parseMulDiv();
                left = op === '+' ? left + right : left - right;
            }
            return left;
        }

        return cleanFloat(parseAddSub());
    }

    // Issue #37: data-derived values written into the DOM are escaped so a later hydration/re-bind pass
    // cannot treat them as placeholders; unescapeNodes() (end of initializeBracify) reverses this once.
    function escapeBound(val) {
        return toText(val).replace(/[\\{}]/g, '\\$&');
    }
    const UNESCAPE_RE = /\\([\\{}])/g;
    // Nodes/attributes already unescaped by the client (their braces are literal data now). A second
    // initializeBracify() pass on the same DOM must neither re-evaluate nor re-unescape them.
    const hydratedText = new WeakSet();
    const hydratedAttrs = new WeakMap(); // Element -> Set<attribute name>

    // Undefined can mean either "not loaded yet" (keep the placeholder for a later pass) or
    // "loaded, but this property is missing" (resolve now). Only the data's top-level key tells
    // them apart; scope/list contexts (ctx.inScope) count as loaded since their
    // properties are flattened, unless the scope's root itself is not loaded (ctx.scopeMissing).
    function isLoadedContext(lookupKey, data, ctx) {
        return !!((ctx && ctx.inScope && !ctx.scopeMissing) || isTopLevelLoaded(lookupKey, data));
    }

    // Security: Block nested placeholders {...{...}...}
    function hasNestedPlaceholder(str) {
        return /\{[^{}]*\{/.test(str.replace(/\\[\\{}]/g, ''));
    }

    // The value of one placeholder: { val, html }. val is undefined when the template's text must stay; html is the HTML pipe
    // of the expression (#126), if any, and val is then always a string (empty with ctx.dropHtmlPipes).
    function evaluatePlaceholder(key, pipeExpr, data, ctx) {
        let lookupKey = key.trim();
        if (lookupKey.startsWith('?')) lookupKey = '_sys.query.' + lookupKey.substring(1);
        // Arithmetic expressions (e.g. "{price * 1.1}") are evaluated safely,
        // otherwise the placeholder body is treated as a plain data path.
        let val, html;
        if (isArithmeticExpression(lookupKey)) val = evaluateExpression(lookupKey, data);
        else {
            const found = resolvePath(data, lookupKey);
            // A relation itself is no text ({authors.books}): empty, as before there were any (#57)
            if (!(found.kind && found.kind.related)) val = found.value;
        }

        if (pipeExpr) {
            if (val === undefined && !isLoadedContext(lookupKey, data, ctx)) return { val };
            for (const { name, args } of parsePipes(pipeExpr)) {
                if (HTML_PIPES.includes(name)) {
                    if (html !== 'markdown') html = name; // markdown includes what lines does
                    continue;
                }
                if (!Object.prototype.hasOwnProperty.call(pipes, name)) continue; // unknown pipe: pass through
                if ((val === undefined || val === null) && name !== 'default' && name !== 'ternary') {
                    val = '';
                    continue;
                }
                val = name === 'date' ? pipes.date(val, args[0], timeZoneOf(data)) : pipes[name](val, ...args);
            }
            if (html) val = (ctx && ctx.dropHtmlPipes) || val === undefined || val === null || typeof val === 'object' ? '' : String(val);
        }
        // If the final value is still an array (and no pipe was used), treat it as undefined
        // to avoid rendering "item1,item2" in the UI.
        if (Array.isArray(val) && !pipeExpr) return { val: undefined };

        // Empty string if value is null
        if (val === null) val = '';
        // Rendered output only (ctx.renderOutput): a missing field of loaded data becomes empty,
        // like the piped form. Other callers rely on the literal to detect "unresolved".
        if (val === undefined && !pipeExpr && ctx && ctx.renderOutput && isLoadedContext(lookupKey, data, ctx)) val = '';
        return { val, html };
    }

    // escapeOutput: escape substituted data values (not the template's own text) for DOM output.
    function resolveValue(expression, data, ctx, escapeOutput) {
        if (expression === null || expression === undefined) return '';
        const exprStr = String(expression);
        // If it's a simple path (no spaces, no ?, no {), resolve it as is
        if (exprStr.indexOf('{') === -1 && exprStr.indexOf(' ') === -1 && exprStr.indexOf('?') === -1) {
            return getNestedValue(data, exprStr);
        }

        if (hasNestedPlaceholder(exprStr)) return exprStr;

        // One pass over the template's own text: a value that holds braces is never read again.
        return scanPlaceholders(exprStr).map(part => {
            if (typeof part === 'string') return part;
            const { val } = evaluatePlaceholder(part.key, part.pipeExpr, data, ctx);
            // The placeholder stays if the value is undefined (preserves template for SSR/CSR later)
            if (val === undefined) return part.match;
            // ctx.encodeOutput: the value lands inside a URL query, so it must stay a single parameter value.
            if (ctx && ctx.encodeOutput) return encodeValue(val);
            return escapeOutput ? escapeBound(val) : toText(val);
        }).join('');
    }

    // --- Conditional Logic (Data API Style) ---
    function evaluateCondition(conditionStr, data) {
        if (!conditionStr) return false;

        // 1. Resolve variables in the condition string first (e.g., "id={user.id}")
        // Only resolve if braces are present to avoid 'resolveValue' interpreting keys without braces as direct lookups
        let resolvedStr = conditionStr;
        if (conditionStr.indexOf('{') !== -1) {
            resolvedStr = resolveValue(conditionStr, data);
            // The visitor may have decided the names below: no notice about them, or the log could be filled with made-up ones
            if (data && data[SOURCES]) data = { ...data, [SOURCES]: { ...data[SOURCES], notice: null } };
        }

        // Ensure we have a string to parse for multiple conditions
        // If resolveValue returns a non-string (e.g. boolean/number from a direct placeholder like {isActive}), convert to string
        if (typeof resolvedStr !== 'string') {
            resolvedStr = String(resolvedStr);
        }

        // 2. Parse into AND groups (space separated)
        // We need to be careful about spaces inside values, but for now assuming simple space separation
        // 2. Parse into AND groups (space separated)
        // We need to be careful about spaces inside values, but for now assuming simple space separation
        // or we could split by space but recombine if quotes... simplifying to space split for MVP.
        const conditions = resolvedStr.split(/\s+/).filter(c => c.trim() !== '');

        for (const cond of conditions) {
            // Each condition is an AND component. If any fails, the whole thing is false.
            if (!evaluateSingleCondition(cond, data)) return false;
        }

        return true;
    }

    function evaluateSingleCondition(cond, data) {
        // Handle single key (existence check) - e.g. "is_published"
        // Also handle negation - e.g. "!is_published"
        if (cond.indexOf('=') === -1) {
            let key = cond;
            let isNegation = false;
            if (key.startsWith('!')) {
                isNegation = true;
                key = key.substring(1);
            }
            const val = getNestedValue(data, key);
            const truthy = isTruthy(val);
            return isNegation ? !truthy : truthy;
        }

        // Handle logical operators
        // key=val, key:ne=val, key:gt=val, etc.
        let operator = '=';
        let key = '';
        let valueStr = '';

        // Check for longest operators first
        const ops = [':ne=', ':gte=', ':lte=', ':gt=', ':lt=', '='];
        for (const op of ops) {
            const idx = cond.indexOf(op);
            if (idx !== -1) {
                operator = op;
                key = cond.substring(0, idx);
                valueStr = cond.substring(idx + op.length);
                break;
            }
        }

        const dataVal = getNestedValue(data, key);

        // Handle OR values (comma separated)
        const targetValues = valueStr.split(',');

        // For :ne, ALL targets must not match (AND logic for negation)
        // For others, ANY target must match (OR logic)
        if (operator === ':ne=') {
            for (const target of targetValues) {
                if (compareValues(dataVal, target, '=')) return false; // If matches any, then :ne is false
            }
            return true;
        } else {
            // The created / updated time is compared with a date in the site's time zone (#122)
            if (operator !== '=' && DATE_META.includes(key.split('.').pop())) {
                return dateConditionsOf(operator.slice(1, -1), valueStr, timeZoneOf(data)).some(all => all.every(([op, v]) => compareValues(dataVal, v, `:${op}=`)));
            }
            for (const target of targetValues) {
                if (compareValues(dataVal, target, operator)) return true;
            }
            return false;
        }
    }

    function compareValues(a, bStr, operator) {
        // Simple type coercion
        let b = bStr;
        if (!isNaN(bStr) && bStr.trim() !== '') {
            b = parseFloat(bStr);
        }

        let aVal = plainOf(a);
        if (typeof b === 'number' && (typeof a === 'string' || a === null || a === undefined)) {
            // If target is number, try to convert data value
            const parsed = parseFloat(a);
            if (!isNaN(parsed)) aVal = parsed;
        }

        switch (operator) {
            case '=': return toText(a) === String(bStr); // Exact string match for equality to be safe
            case ':gt=': return aVal > b;
            case ':lt=': return aVal < b;
            case ':gte=': return aVal >= b;
            case ':lte=': return aVal <= b;
            default: return false;
        }
    }

    // --- Data Fetching (Browser/Local) ---
    // True when an `id` filter value is empty or an unresolved placeholder like "{?}" / "{_sys.query.id}".
    function isBlankIdFilter(val) {
        return val === undefined || val === null || val === '' ||
            (typeof val === 'string' && val.indexOf('{') !== -1 && val.indexOf('}') !== -1);
    }

    // Meta property (not a record field, not JSON-serialisable): matches before _limit/_offset
    function withTotal(result, total) {
        Object.defineProperty(result, '_total', { value: total, writable: true, configurable: true });
        return result;
    }

    // --- Data API conditions in JavaScript: the rules of the SQLite driver (sqlite.cjs) ---
    const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

    // A field by its name; `meta.isbn` is `isbn` inside `meta` (never inside a list)
    function fieldOf(record, name) {
        return name.split('.').reduce((v, key) => isRecord(v) && hasOwn(v, key) ? v[key] : undefined, record);
    }

    // The text a condition compares: JSON for lists and objects, null for a missing value
    function textOf(value) {
        if (value === undefined || value === null) return null;
        if (typeof value !== 'object') return String(value);
        try { return JSON.stringify(value); } catch (e) { return toText(value); }
    }

    // Texts in code point order (SQLite's), which differs from that of `<` for characters such as emoji
    function compareText(a, b) {
        const order = (c) => c >= 0xE000 ? c - 0x800 : c >= 0xD800 ? c + 0x2000 : c;
        for (let i = 0; i < a.length && i < b.length; i++) {
            const x = a.charCodeAt(i), y = b.charCodeAt(i);
            if (x !== y) return order(x) - order(y);
        }
        return a.length - b.length;
    }

    // LIKE with `*` for `%`: `%` is any text, `_` one character, only A-Z ignore case. Not a regular expression: a
    // visitor's pattern must not be able to hang the page.
    function matchLike(text, pattern) {
        const chars = (s) => Array.from(s.replace(/[A-Z]/g, c => c.toLowerCase()));
        const t = chars(text), p = chars(pattern.replace(/\*/g, '%'));
        let i = 0, j = 0, star = -1, from = 0;
        while (i < t.length) {
            if (p[j] === '%') { star = j++; from = i; }
            else if (j < p.length && (p[j] === '_' || p[j] === t[i])) { i++; j++; }
            else if (star >= 0) { j = star + 1; i = ++from; }
            else return false;
        }
        while (p[j] === '%') j++;
        return j === p.length;
    }

    // One `key=value` (op undefined) or `key:op=value` condition (buildFilter in sqlite.cjs): numbers when the value is a
    // number, else text; a missing or null field matches only :ne. wildcard false: `*` is an ordinary character (DELETE)
    function matchCondition(record, key, op, val, wildcard = true) {
        if (!isRecord(record)) return false;
        const field = fieldOf(record, key);
        const text = textOf(field);
        if (op === 'ne') return text !== val;
        if (text === null) return false;
        if (!op) return wildcard && key !== 'id' && val.includes('*') ? matchLike(text, val) : text === val;
        let c;
        if (val.trim() !== '' && isFinite(Number(val))) {
            // Every id is compared as a number (one that does not start with a number is 0); other fields only when they look like one
            if (key !== 'id' && typeof field !== 'number' && !(typeof field === 'string' && /^ *[-0-9.]/.test(field))) return false;
            const m = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(text);
            c = (m ? Number(m[0]) : 0) - Number(val);
        } else c = compareText(text, val);
        return op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0;
    }

    // _sort: no value, then numbers and booleans, then texts (ids are texts). Equal values keep their order in both directions.
    function sortRecords(records, name, descending) {
        const keyed = records.map(record => {
            const value = fieldOf(record, name);
            if (value === undefined || value === null) return { record, rank: 0 };
            if (name !== 'id' && (typeof value === 'number' || typeof value === 'boolean')) return { record, rank: 1, value: Number(value) };
            return { record, rank: 2, value: textOf(value) };
        });
        const compare = (a, b) => a.rank - b.rank || (a.rank === 1 ? a.value - b.value : a.rank === 2 ? compareText(a.value, b.value) : 0);
        return keyed.sort((a, b) => descending ? compare(b, a) : compare(a, b)).map(k => k.record);
    }

    // --- Keyword search `_q` / `_q_in` (#125, docs/ja/data-api.md "キーワード検索"), the same code on the server ---
    const SEARCH_KEYS = ['_q', '_q_in'];
    const SEARCH_MAX_LENGTH = 200;
    const SEARCH_MAX_FIELDS = 50;
    const SEARCH_MAX_DEPTH = 8; // the record is 0, `title` 1, `meta.isbn` 2

    const namesOf = (list) => Array.from(new Set(String(list).split(',').map(n => n.trim()).filter(Boolean)));
    // Characters that count as the same: full and half width, upper and lower case
    const fold = (text) => text.normalize('NFKC').toUpperCase();
    // A stored file (idOfValue in uploads.cjs)
    const isFileValue = (v) => isRecord(v) && typeof v.url === 'string' && /^\/_sys\/files\/[A-Za-z0-9_-]{22}$/.test(v.url);

    // The conditions of a data source: its query string, not decoded yet. Only there an unresolved `{?q}` differs from
    // braces a visitor typed (%7B %7D, see resolveSourceHref): an unresolved _q / _q_in is left out.
    function sourceFilters(search, timeZone) {
        const pairs = [];
        for (const part of String(search).replace(/^\?/, '').split('&')) {
            const unresolved = part.includes('{') && part.includes('}');
            for (const [key, value] of new URLSearchParams('&' + part)) pairs.push([key, unresolved && SEARCH_KEYS.includes(key) ? undefined : value]);
        }
        const filters = Object.fromEntries(pairs);
        for (const key of SEARCH_KEYS) if (filters[key] === undefined) delete filters[key];
        return expandDateFilters(filters, timeZone);
    }

    // What _q asks for: null (no search), { none: true } (over a limit: nothing matches), or { terms, fields, only }.
    // fields: the names in _q_in, or null. only: without _q_in, the fields _fields hands to the page (null: every field).
    function searchOf(filters) {
        const text = (key) => filters[key] === undefined || filters[key] === null ? '' : String(filters[key]);
        const words = text('_q').trim();
        if (!words) return null;
        const fields = namesOf(text('_q_in'));
        if (words.length > SEARCH_MAX_LENGTH || fields.length > SEARCH_MAX_FIELDS) return { none: true };
        const listed = text('_fields');
        const only = fields.length || !listed || (listed.includes('{') && listed.includes('}')) ? null : namesOf(listed);
        return { terms: Array.from(new Set(words.split(/\s+/).map(fold))), fields: fields.length ? fields : null, only };
    }

    // Whether a record holds every word, each in any one of the values looked at
    function matchSearch(record, search) {
        if (search.none || !isRecord(record)) return false;
        const texts = [];
        const add = (value, depth) => {
            if (typeof value === 'string' || (search.fields && typeof value === 'number')) texts.push(fold(String(value)));
            else if (value && typeof value === 'object' && depth < SEARCH_MAX_DEPTH && !isFileValue(value)) {
                for (const key of Object.keys(value)) if (Array.isArray(value) || !RECORD_META.includes(key)) add(value[key], depth + 1);
            }
        };
        if (search.fields) {
            for (const name of search.fields) {
                const path = name.split('.');
                // Nothing inside a file, by its own name either
                const inFile = path.some((key, i) => i > 0 && isFileValue(fieldOf(record, path.slice(0, i).join('.'))));
                if (path.length <= SEARCH_MAX_DEPTH && !inFile && !path.some(key => RECORD_META.includes(key))) add(fieldOf(record, name), path.length);
            }
        } else {
            for (const key of Object.keys(record)) {
                if (key !== 'id' && !RECORD_META.includes(key) && (!search.only || search.only.includes(key))) add(record[key], 1);
            }
        }
        return search.terms.every(term => texts.some(text => text.includes(term)));
    }

    // Whether the conditions name _q / _q_in in any form (`_q[]`, `_q:ne` ...): a DELETE is refused then
    function hasSearchKey(filters) {
        return Object.keys(filters || {}).some(key => /^_q(_in)?(:|\[|$)/.test(key));
    }

    // hydrated: `data` is the current page's server-rendered embed (true while the current page came with a server-rendered embed): rows that are already
    // filtered, sliced and projected and carry their _total are returned as is, otherwise an `_offset` would be applied twice.
    // options.timeZone: the site's time zone, for the date conditions of _created_at / _updated_at (#122)
    // options.feed: an external feed (feeds.cjs), whose _sort, _order and _limit keep the rules they had before #125
    function filterLocalData(data, href, hydrated, options = {}) {
        if (hydrated && data && typeof data === 'object' && typeof data._total === 'number') return data;
        if (!href || !href.includes('?')) return data;
        // One-record data is that record whatever the conditions say, but it is nobody's own (#113)
        if (isRecord(data) && data._mine !== true && new URLSearchParams(href.split('?')[1].split('#')[0]).get('_mine') === 'true') return withTotal([], 0);
        if (!Array.isArray(data)) return data;
        try {
            const url = new URL(href, 'http://localhost');
            const params = sourceFilters(url.search, options.timeZone);
            let result = [...data];
            let limit = null;
            let offset = 0;
            let sort = null;
            let order = 'asc';
            let fields = null;

            // Filter
            for (const [key, val] of Object.entries(params)) {
                // An empty/unresolved `id` filter matches nothing (never "ignored", which would return the first record).
                if (key === 'id' && isBlankIdFilter(val)) return withTotal([], 0);
                if (SEARCH_KEYS.includes(key)) continue;
                if (val === undefined || val === null || val === '' || val === '{?}') continue;
                // Ignore unresolved placeholders to avoid filtering out everything (e.g. content="{_sys.query.q}" -> val="{_sys.query.q}")
                if (typeof val === 'string' && val.indexOf('{') !== -1 && val.indexOf('}') !== -1) continue;

                if (key === '_limit') limit = parseInt(val, 10);
                else if (key === '_offset') offset = parseInt(val, 10);
                else if (key === '_sort') sort = val;
                else if (key === '_order') order = val.toLowerCase();
                else if (key === '_fields') fields = val.split(',').map(f => f.trim()).filter(Boolean);
                else {
                    const m = /^(.+):(ne|gt|gte|lt|lte)$/.exec(key);
                    result = result.filter(item => m ? matchCondition(item, m[1], m[2], String(val)) : matchCondition(item, key, undefined, String(val)));
                }
            }

            const search = searchOf(params);
            if (search) result = result.filter(item => matchSearch(item, search));

            // Sort
            if (RECORD_META.includes(sort)) {
                // Records without the time last in both directions, equal times in the saved order (as the SQLite driver does)
                const dir = order === 'desc' ? -1 : 1;
                const keyed = result.map((item, i) => ({ item, i, text: item[sort] === undefined || item[sort] === null ? '' : toText(item[sort]) }));
                keyed.sort((a, b) => ((a.text === '') - (b.text === '')) || dir * (a.text < b.text ? -1 : a.text > b.text ? 1 : a.i - b.i));
                result = keyed.map(k => k.item);
            } else if (sort && !options.feed) {
                result = sortRecords(result, sort, order === 'desc');
            } else if (sort) {
                result.sort((a, b) => {
                    let va = a[sort];
                    let vb = b[sort];
                    if (typeof va === 'string') va = va.toLowerCase();
                    if (typeof vb === 'string') vb = vb.toLowerCase();

                    if (va < vb) return order === 'asc' ? -1 : 1;
                    if (va > vb) return order === 'asc' ? 1 : -1;
                    return 0;
                });
            }

            const total = result.length;

            // Offset & Limit
            if (offset > 0) result = result.slice(offset);
            if (limit !== null && !isNaN(limit) && (limit >= 0 || options.feed)) result = result.slice(0, limit);

            // _fields: keep the listed fields (id always); unknown names are ignored
            if (fields) {
                result = result.map(item => {
                    if (!item || typeof item !== 'object') return item;
                    const out = {};
                    if ('id' in item) out.id = item.id;
                    for (const f of fields) {
                        if (f !== 'id' && Object.prototype.hasOwnProperty.call(item, f)) Object.defineProperty(out, f, { value: item[f], enumerable: true, writable: true, configurable: true });
                    }
                    return out;
                });
            }

            // If limit=1 and we have exactly 1 result, return the object instead of array
            if ((options.feed ? limit === 1 : params._limit === '1') && result.length === 1) return withTotal({ ...result[0] }, total);

            return withTotal(result, total);
        } catch (e) { return withTotal([], 0); }
    }

    const pendingLoads = {};

    // The server's state element of a page: <script type="application/json" id="__bracify_state__"> holding
    // { sys, data, totals }. Read by JSON.parse only (never evaluated); the non-enumerable _total of each source is
    // re-attached from `totals`. Returns { sys, data } or null if absent or malformed.
    function parseSsrState(doc) {
        const el = doc && doc.getElementById ? doc.getElementById('__bracify_state__') : null;
        if (!el) return null;
        try {
            const state = JSON.parse(el.textContent);
            const data = state.data;
            if (!data || typeof data !== 'object') return null;
            const totals = state.totals || {};
            for (const k of Object.keys(totals)) {
                if (data[k] && typeof data[k] === 'object' && typeof totals[k] === 'number') {
                    Object.defineProperty(data[k], '_total', { value: totals[k], writable: true, configurable: true });
                }
            }
            return { sys: state.sys, data };
        } catch (e) { return null; }
    }

    const isFeedUrl = (href) => /^https?:\/\//i.test(String(href).trim());

    // --- data-t-required (#127) ---
    // A render records every data source it reads: { name, rawHref, href, required, state }, with the state
    // 'found' | 'empty' (no record matches; _limit / _offset do not count) | 'failed' (could not be read) | 'feed' (never judged: a feed,
    // or code in local mode)
    function recordSource(sources, link, rawHref, href, value) {
        let state = 'found';
        if ((href && isFeedUrl(href)) || codeValues.has(value)) state = 'feed';
        else if (value === null || value === undefined) state = 'failed';
        else if (Array.isArray(value) && (typeof value._total === 'number' ? value._total : value.length) === 0) state = 'empty';
        const source = { name: link.getAttribute('data-t-source'), rawHref, href, required: false, state };
        sources.push(source);
        return source;
    }

    // What the recorded sources mean for the page: { result, name }. 'ok'; 'missing' (404): a required source has no data;
    // 'failed' (500): one has no data and a source of the page, required or not, could not be read
    function judgeSources(sources) {
        const judged = sources.filter(s => s.state !== 'feed');
        const missing = judged.find(s => s.required && s.state !== 'found');
        if (!missing) return { result: 'ok', name: '' };
        const failed = judged.find(s => s.state === 'failed');
        return failed ? { result: 'failed', name: failed.name } : { result: 'missing', name: missing.name };
    }

    // An external RSS / Atom feed (#150): the browser never fetches another site's feed. The page's embedded data (SSR,
    // static build) is used as it is; on a server, /_sys/feeds.json returns what the server fetched; in local mode
    // (file://) the source is an empty list.
    async function feedFetcher(href, name) {
        const globalData = (typeof window !== 'undefined' ? window.__BRACIFY_DATA__ : null) || {};
        const hydrated = typeof window !== 'undefined' && (window.__BRACIFY_SSR_DATA__ !== undefined ? window.__BRACIFY_SSR_DATA__ === true : window.__BRACIFY_SSR__ === true);
        if (hydrated && name && globalData[name]) return globalData[name];
        const empty = () => withTotal([], 0);
        if (typeof window === 'undefined' || window.location.protocol === 'file:') {
            if (typeof console !== 'undefined') console.warn(`[Bracify] The feed ${href} cannot be fetched in local mode (file://): it is an empty list. Check it in the Studio preview.`);
            return empty();
        }
        try {
            const res = await fetch('/_sys/feeds.json?href=' + encodeURIComponent(href));
            if (!res.ok) return empty();
            const body = await res.json();
            if (!body || body.data === undefined || body.data === null) return empty();
            return withTotal(body.data, typeof body.total === 'number' ? body.total : (Array.isArray(body.data) ? body.data.length : 1));
        } catch (e) { return empty(); }
    }

    // Code in _sys/hooks and _sys/sources (#109) runs on a server only. In local mode nothing of its data is read or saved as if it was
    // not there. '' (none) | 'code' | 'unreadable': the folder cannot be used, so it is not known which names have code.
    // The same rule as lookup() in engine/server/project-code.cjs: also names that do not fit (orders.js, Orders.cjs) count.
    async function codeOf(root, folder, entity) {
        const namesIn = async (dir) => { const names = []; for await (const name of dir.keys()) if (!name.startsWith('.')) names.push(name); return names; };
        let sys;
        try { sys = await root.getDirectoryHandle('_sys'); } catch (e) { return ''; } // (then its data cannot be read or saved either)
        if (typeof sys.keys !== 'function') return '';
        try {
            for (const written of (await namesIn(sys)).filter(n => n.toLowerCase() === folder)) {
                const names = await namesIn(await sys.getDirectoryHandle(written));
                if (names.length && written !== folder) return 'unreadable';
                if (names.some(n => n.split('.')[0].toLowerCase() === entity.toLowerCase())) return 'code';
            }
            return '';
        } catch (e) { return 'unreadable'; }
    }
    const codeNames = new Set(); // the data sources of the page that are code, for the note on it
    const codeValues = new WeakSet(); // what was given for them: an empty list, which data-t-required does not judge

    async function browserLocalFetcher(href, name) {
        if (isFeedUrl(href)) return feedFetcher(String(href).trim(), name);
        // Security & Format Validation (CSR)
        const validHrefPattern = /^\/?_sys\/data\/([a-zA-Z0-9_-]+)\.json(\?.*)?$/;
        if (!validHrefPattern.test(href)) return null;

        const inZone = { timeZone: timeZoneOf(typeof window !== 'undefined' ? window : null) };

        // Nobody is logged in here, so no record is one's own (#113). Not part of the record: only {posts._mine} finds it.
        const local = (data, hydrated = false) => {
            const found = filterLocalData(data, href, hydrated, inZone);
            for (const r of hydrated ? [] : [].concat(found)) {
                if (isRecord(r) && !Object.prototype.hasOwnProperty.call(r, '_mine') && Object.isExtensible(r)) Object.defineProperty(r, '_mine', { value: false, writable: true, configurable: true });
            }
            return found;
        };

        // Normalize path for File System lookup (remove leading slash)
        const cleanPath = href.split('?')[0].replace(/^\//, '');
        // In browser, check window.__BRACIFY_DATA__
        let globalData = (typeof window !== 'undefined' ? window.__BRACIFY_DATA__ : null) || {};

        if (rootHandle) {
            const source = cleanPath.split('/').pop().replace(/\.json$/, '');
            if (await codeOf(rootHandle, 'sources', source)) {
                const none = withTotal([], 0);
                codeNames.add(source);
                codeValues.add(none);
                return none;
            }
        }

        // 1. Try File System Access API (Developer Mode) - prioritized for Live Edit
        if (rootHandle) {
            try {
                const h = await resolvePathHandle(rootHandle, cleanPath);
                if (h && h.kind === 'file') {
                    const content = await readFileContent(h);
                    if (content) {
                        const data = JSON.parse(content);
                        return local(data);
                    }
                }
            } catch (e) { }
        }

        // 2. Try global data (Hydration / Mock / SSR)
        const entityName = cleanPath.split('/').pop().replace(/\.json$/i, '');
        const hydrated = typeof window !== 'undefined' && (window.__BRACIFY_SSR_DATA__ !== undefined ? window.__BRACIFY_SSR_DATA__ === true : window.__BRACIFY_SSR__ === true);
        if (globalData[name]) return local(globalData[name], hydrated);
        if (globalData[entityName]) return local(globalData[entityName], hydrated);

        // 3. Try fetch (Production / Standard HTTP)
        // Skip fetch on file:// protocol as it triggers CORS errors for local files
        if (typeof window !== 'undefined' && window.location.protocol !== 'file:') {
            try {
                const res = await fetch(href);
                if (res.ok) return local(await res.json());
            } catch (e) { }
        }

        // 4. Fallback to script injection (file:// compatibility for non-FSA browsers)
        return new Promise((resolve) => {
            const jsHref = href.split('?')[0].replace(/\.json$/i, '.js');
            // Check again if data appeared (script might have been in HTML)
            if (globalData[name]) return resolve(local(globalData[name], hydrated));
            if (globalData[entityName]) return resolve(local(globalData[entityName], hydrated));

            // Hook for both names
            const resolveHandler = () => {
                const data = globalData[name] || globalData[entityName];
                if (data) {
                    delete pendingLoads[name];
                    delete pendingLoads[entityName];
                    resolve(local(data));
                    return true;
                }
                return false;
            };

            pendingLoads[name] = resolveHandler;
            pendingLoads[entityName] = resolveHandler;

            const script = document.createElement('script');
            script.src = jsHref;
            script.onerror = () => {
                delete pendingLoads[name];
                delete pendingLoads[entityName];
                resolve(null);
            };
            document.head.appendChild(script);
        });
    }

    // README `key={?}` auto-bind: a query value that is exactly `{?}` means `key={?key}`. Plain keys only
    // (operator keys such as `price:gt` and mixed values such as `pre{?}` are left unchanged).
    function expandAutoBind(href) {
        return String(href).replace(/([?&])([^?&#=:{}%]+)=\{\?\}(?=[&#]|$)/g, (m, sep, key) => sep + key + '={?' + key + '}');
    }

    // Issue #85: resolves a data-t-source href. Values substituted into the query part (after `?`, before `#`) are
    // encodeURIComponent-ed so `x&id=1` stays one parameter value; the path and fragment keep their raw substitution.
    function resolveSourceHref(rawHref, data, escapeOutput) {
        const resolve = (str, ctx) => str.indexOf('{') !== -1 ? resolveValue(str, data, ctx, escapeOutput) : str;
        const href = String(rawHref);
        // `?` / `#` inside a {...} placeholder (e.g. `{?a}`) are not URL delimiters; `\{` is an escaped literal brace.
        let q = -1, h = href.length, depth = 0;
        for (let i = 0; i < href.length; i++) {
            const c = href[i];
            if (c === '\\') i++;
            else if (c === '{') depth++;
            else if (c === '}') { if (depth > 0) depth--; }
            else if (depth === 0) {
                if (c === '#') { h = i; break; }
                if (c === '?' && q === -1) q = i;
            }
        }
        if (q === -1) return resolve(href.slice(0, h)) + resolve(href.slice(h));
        return resolve(href.slice(0, q + 1)) + resolve(href.slice(q + 1, h), { encodeOutput: true }) + resolve(href.slice(h));
    }

    // Whether a required source of <head> can be judged in local mode: the preload applies no data-t-if and resolves only the
    // URL's own values, not those of another source
    function isJudgedInHead(link, rawHref) {
        if (!link.hasAttribute('data-t-required') || link.closest('[data-t-if]')) return false;
        return (String(rawHref).match(/\{[^{}]*\}/g) || []).every(p => /^\{\s*(\?|_sys\.)/.test(p));
    }

    // What the links gave to names that nothing else had set in __BRACIFY_DATA__. A page shows those of its own links only: after
    // a page change in local mode, the ones of the page before are still there (#57)
    const linkedData = new Map();

    // sources (local mode, #127): records what the links of <head> gave; those of the body are recorded when it is rendered
    // headSources: takes [name, href, value] of the links of <head>, in their order (the engine meets those of the body itself)
    async function preloadSources(sources, headSources = []) {
        if (typeof document === 'undefined') return {};
        // Initial load: the server's state element is the source when its publishing script did not run
        if (typeof window !== 'undefined' && !window.__BRACIFY_DATA__) {
            const st = parseSsrState(document);
            if (st) { window.__BRACIFY_DATA__ = st.data; if (!window._sys && st.sys) window._sys = st.sys; window.__BRACIFY_SSR__ = true; }
        }
        const globalData = (typeof window !== 'undefined' ? window.__BRACIFY_DATA__ : null) || {};
        const links = document.querySelectorAll('link[data-t-source]');
        const sys = (typeof window !== 'undefined' ? window._sys : null) || { query: {}, params: {} };

        const loaded = new Set();
        const promises = Array.from(links).map((link, i) => {
            const name = link.getAttribute('data-t-source');
            const isOurs = !(name in globalData) || linkedData.get(name) === globalData[name];
            let rawHref = link.getAttribute('href');
            const record = (href, value) => {
                if (sources && document.head.contains(link)) recordSource(sources, link, rawHref, href, value).required = isJudgedInHead(link, rawHref);
            };
            if (!rawHref) {
                if (link.hasAttribute('data-t-required')) record('', null);
                return Promise.resolve();
            }
            // The href may come from SSR (data values already escaped as \{ \} \\) or from a raw template: resolve with
            // escaping and unescape once so the URL is the literal text the server used, without re-evaluating it.
            rawHref = expandAutoBind(rawHref);
            const href = resolveSourceHref(rawHref, { _sys: sys }, true).replace(UNESCAPE_RE, '$1');
            const fetcher = (typeof window !== 'undefined' && window.BracifyFetcher) || browserLocalFetcher;
            return fetcher(href, name).then(data => {
                record(href, data);
                if (!data) return;
                globalData[name] = data;
                loaded.add(name);
                if (isOurs) linkedData.set(name, data);
                if (document.head.contains(link)) headSources[i] = [name, href, data];
            });
        });
        await Promise.all(promises);
        if (typeof window !== 'undefined') window.__BRACIFY_DATA__ = globalData;
        return Object.fromEntries(Object.entries(globalData).filter(([k, v]) => loaded.has(k) || !(linkedData.has(k) && linkedData.get(k) === v)));
    }

    function mock(name, data) {
        if (pendingLoads[name]) {
            pendingLoads[name](data);
        } else {
            if (typeof window !== 'undefined') {
                if (!window.__BRACIFY_DATA__) window.__BRACIFY_DATA__ = {};
                window.__BRACIFY_DATA__[name] = data;
            }
        }
    }

    // --- Binding Logic ---
    function updateSelectOptions(el, val) {
        val = plainOf(val);
        const options = el.querySelectorAll('option');
        options.forEach(opt => {
            if (opt.value == val) opt.setAttribute('selected', '');
            else opt.removeAttribute('selected');
        });
    }

    // --- HTML pipes: lines / markdown (#126, docs/ja/pipes.md) ---
    // Elements made from one text, and in one render. A text over either limit is shown as it was written.
    const MAX_HTML_PER_TEXT = 2000;
    const MAX_HTML_PER_RENDER = 20000;
    const HTML_NS = 'http://www.w3.org/1999/xhtml';
    // Parents that may hold paragraphs, headings and lists. In any other one only inline elements are made, so that parsing
    // the served HTML again gives the same DOM.
    const BLOCK_PARENTS = ['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'BODY', 'LI', 'DD', 'TD', 'TH',
        'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'DIALOG', 'FORM', 'FIELDSET'];
    // Parents that cannot hold the elements at all: the text stays as it was written
    const TEXT_PARENTS = ['TITLE', 'TEXTAREA', 'OPTION', 'OPTGROUP', 'SCRIPT', 'STYLE', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR',
        'COLGROUP', 'HTML', 'HEAD'];
    // Elements whose content a browser reads as raw text: the HTML pipes show nothing inside them
    const RAW_CONTENT = 'noscript, iframe, xmp, noembed, noframes, plaintext';

    // What the HTML pipes may make in this parent. form: 'none' | 'text' | 'inline' | 'block'
    function placeOf(parent) {
        if (parent.closest(RAW_CONTENT)) return { form: 'none' };
        if (parent.namespaceURI !== HTML_NS || TEXT_PARENTS.includes(parent.tagName) || parent.closest('select, datalist')) return { form: 'text' };
        let box = parent;
        while (box.tagName === 'A' && box.parentElement) box = box.parentElement;
        return { form: BLOCK_PARENTS.includes(box.tagName) ? 'block' : 'inline', links: !parent.closest('a, button') };
    }

    // Splits a text into the template's own strings and its placeholders ({ match, key, pipeExpr }): the only search for { }, used by
    // resolveValue() and for the HTML pipes. key may have spaces around it. An odd run of backslashes before '{' escapes the brace,
    // an even one is escaped backslashes.
    const PLACEHOLDER_KEY = /[^{}|]*/y;
    function scanPlaceholders(text) {
        const parts = [];
        let last = 0;
        let close = -2; // the next '}' (-1: there is none left)
        for (let i = text.indexOf('{'); i !== -1;) {
            let slashes = 0;
            while (i - slashes > last && text[i - 1 - slashes] === '\\') slashes++;
            let end = -1, key, pipeExpr;
            if (slashes % 2 === 0) {
                PLACEHOLDER_KEY.lastIndex = i + 1;
                key = PLACEHOLDER_KEY.exec(text)[0];
                const k = i + 1 + key.length;
                if (key && text[k] === '}') end = k;
                else if (key && text[k] === '|') {
                    if (close !== -1 && close < k) close = text.indexOf('}', k);
                    if (close > k + 1) { end = close; pipeExpr = text.slice(k + 1, end).trim() || ' '; }
                }
            }
            if (end === -1) { i = text.indexOf('{', i + 1); continue; }
            if (i > last) parts.push(text.slice(last, i));
            parts.push({ match: text.slice(i, end + 1), key, pipeExpr });
            last = end + 1;
            i = text.indexOf('{', last);
        }
        if (last < text.length) parts.push(text.slice(last));
        return parts;
    }

    // Whether [text](url) may become a link: http(s), mailto, tel, or a place inside the site
    function isLinkUrl(url) {
        if (!url || /[\u0000-\u0020\u007f-\u009f\s\\<>"[\]]/.test(url) || url.startsWith('//') || sanitizeUrl(url) !== url) return false;
        const m = /^([a-z][a-z0-9+.-]*):/i.exec(url);
        if (!m) return true;
        const scheme = m[1].toLowerCase();
        if (scheme === 'http' || scheme === 'https') return /^https?:\/\/[^/?#]/i.test(url);
        return scheme === 'mailto' || scheme === 'tel';
    }

    // Nodes to build: a string (ready for the DOM, see escapeBound) or { tag, children, href }. Neighbouring strings are joined.
    function addNode(nodes, node) {
        if (node === '') return;
        if (typeof node === 'string' && typeof nodes[nodes.length - 1] === 'string') nodes[nodes.length - 1] += node;
        else nodes.push(node);
    }

    // The nodes of a text, and how many elements they are; null when it would make too many.
    // Every scan goes from left to right once (no expression that backtracks): the text may come from anyone.
    const TOO_MANY = {};
    function parseHtmlText(text, kind, place) {
        let count = 0;
        const element = (tag, children, href) => {
            if (++count > MAX_HTML_PER_TEXT) throw TOO_MANY;
            return { tag, children, href };
        };
        const isBlank = (str) => str === undefined || str.trim() === '';
        // Control characters are removed: an HTML parser drops or changes some of them
        const lines = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').split('\n');
        let from = 0, to = lines.length;
        while (from < to && isBlank(lines[from])) from++;
        while (to > from && isBlank(lines[to - 1])) to--;

        // Bold and links of one line. links: true, false (only the text of a link) or null (inside the text of a link)
        const inline = (str, bold, links) => {
            const nodes = [];
            let start = 0, i = 0;
            const add = (children, next) => {
                addNode(nodes, escapeBound(str.slice(start, i)));
                for (const node of children) addNode(nodes, node);
                start = i = next;
            };
            while (i < str.length) {
                if (str[i] === '*' && str[i + 1] === '*') {
                    const end = bold ? str.indexOf('**', i + 2) : -1;
                    if (end > i + 2 && !isBlank(str[i + 2]) && !isBlank(str[end - 1])) add([element('strong', inline(str.slice(i + 2, end), false, links))], end + 2);
                    else i += 2;
                } else if (str[i] === '!' && str[i + 1] === '[') {
                    i += 2; // an image is never made, nor a link of it
                } else if (str[i] === '[' && links !== null) {
                    let mid = i + 1;
                    while (mid < str.length && str[mid] !== '[' && str[mid] !== ']') mid++;
                    const label = str.slice(i + 1, mid);
                    if (str[mid] !== ']' || str[mid + 1] !== '(' || isBlank(label)) { i++; continue; }
                    let end = mid + 2;
                    for (let depth = 0; end < str.length && !/[\s[\]<>"\\]/.test(str[end]); end++) {
                        if (str[end] === '(') depth++;
                        else if (str[end] === ')' && depth-- === 0) break;
                    }
                    const url = str.slice(mid + 2, end);
                    if (str[end] !== ')' || !isLinkUrl(url)) { i++; continue; }
                    const children = inline(label, bold, null);
                    add(links ? [element('a', children, url)] : children, end + 1);
                } else i++;
            }
            add([], i);
            return nodes;
        };
        const markdown = kind === 'markdown';
        // Lines with a <br> between them
        const flow = (rows) => {
            const nodes = [];
            rows.forEach((row, i) => {
                if (i) nodes.push(element('br', []));
                if (markdown) for (const node of inline(row, true, place.links)) addNode(nodes, node);
                else addNode(nodes, escapeBound(row));
            });
            return nodes;
        };
        const blocks = (rows) => {
            const nodes = [];
            let paragraph = [], list = null;
            const endParagraph = () => { if (paragraph.length) nodes.push(element('p', flow(paragraph))); paragraph = []; };
            for (const row of rows) {
                const line = row.trim();
                const heading = /^#{1,6}(?=\s)/.exec(line);
                const isItem = /^[-*]\s/.test(line);
                if (!isItem) list = null;
                if (heading || isItem || line === '') endParagraph();
                if (heading) {
                    const level = heading[0].length;
                    nodes.push(element('h' + Math.min(level + 1, 6), inline(line.slice(level).trim(), true, place.links)));
                } else if (isItem) {
                    if (!list) nodes.push(list = element('ul', []));
                    list.children.push(element('li', inline(line.slice(1).trim(), true, place.links)));
                } else if (line !== '') paragraph.push(row);
            }
            endParagraph();
            return nodes;
        };
        try {
            const rows = lines.slice(from, to);
            return { nodes: markdown && place.form === 'block' ? blocks(rows) : flow(rows), count };
        } catch (e) {
            if (e === TOO_MANY) return null;
            throw e;
        }
    }

    // Only createElement / createTextNode / setAttribute: the text is never read as HTML
    function appendNodes(doc, parent, nodes) {
        for (const node of nodes) {
            if (typeof node === 'string') { parent.appendChild(doc.createTextNode(node)); continue; }
            const el = doc.createElement(node.tag);
            if (node.href !== undefined) {
                el.setAttribute('href', escapeBound(node.href));
                if (/^https?:/i.test(node.href)) el.setAttribute('rel', 'nofollow ugc noopener');
            }
            appendNodes(doc, el, node.children);
            parent.appendChild(el);
        }
        return parent;
    }

    // Binds a text node with HTML pipes. Returns false (nothing done) when it has none after all.
    function applyHtmlPipes(el, node, data, ctx) {
        const content = node.nodeValue;
        const parts = scanPlaceholders(content);
        if (!parts.some(part => part.pipeExpr && parsePipes(part.pipeExpr).some(p => HTML_PIPES.includes(p.name)))) return false;
        if (hasNestedPlaceholder(content)) return true;
        const place = placeOf(el);
        const isText = place.form === 'none' || place.form === 'text';
        const nodes = [];
        for (const part of parts) {
            if (typeof part === 'string') { addNode(nodes, part); continue; }
            const { val, html } = evaluatePlaceholder(part.key, part.pipeExpr, data, { ...ctx, renderOutput: true, dropHtmlPipes: place.form === 'none' });
            if (val === undefined) { addNode(nodes, part.match); continue; }
            const made = html && !isText ? parseHtmlText(val, html, place) : null;
            if (made && ctx.htmlBudget.count + made.count <= MAX_HTML_PER_RENDER) {
                ctx.htmlBudget.count += made.count;
                for (const n of made.nodes) addNode(nodes, n);
            } else addNode(nodes, escapeBound(val));
        }
        if (isText) node.nodeValue = nodes.join('');
        else el.replaceChild(appendNodes(el.ownerDocument, el.ownerDocument.createDocumentFragment(), nodes), node);
        return true;
    }

    function applyAttributeBindings(el, data, ctx) {
        const doneAttrs = hydratedAttrs.get(el);
        for (const attr of Array.from(el.attributes)) {
            if (attr.name.startsWith('on')) continue;
            if (doneAttrs && doneAttrs.has(attr.name)) continue;
            if (attr.value && attr.value.indexOf('{') !== -1) {
                const dropHtmlPipes = HTML_PIPE_NAME.test(attr.value) && !!el.parentElement && !!el.parentElement.closest(RAW_CONTENT);
                let val = resolveValue(attr.value, data, { ...ctx, renderOutput: true, dropHtmlPipes }, true);
                if (val !== undefined) {
                    val = sanitizeAttributeValue(el, attr.name, val);
                    if (val === null) { el.removeAttribute(attr.name); continue; }
                    if (attr.namespaceURI) el.setAttributeNS(attr.namespaceURI, attr.name, val);
                    else el.setAttribute(attr.name, val);
                    if (el.tagName === 'SELECT' && attr.name === 'value') updateSelectOptions(el, String(val).replace(UNESCAPE_RE, '$1'));
                }
            }
        }
    }

    function applyTextBindings(el, data, ctx) {
        if (/^(style|script)$/i.test(el.tagName)) return;
        // el.childNodes is not read: once read, jsdom builds that list again for every node inserted
        const nodes = [];
        for (let n = el.firstChild; n; n = n.nextSibling) nodes.push(n);
        for (const node of nodes) {
            if (node.nodeType === 3) {
                if (hydratedText.has(node)) continue;
                const content = node.nodeValue;
                if (content && content.indexOf('{') !== -1) {
                    if (HTML_PIPE_NAME.test(content) && applyHtmlPipes(el, node, data, ctx)) continue;
                    const val = resolveValue(content, data, { ...ctx, renderOutput: true }, true);
                    if (val !== undefined) node.nodeValue = val;
                }
            }
        }
    }

    // --- Restored form values after a refused send (#120) ---
    // data._sys.__flash = { entity, kind, values }: the values of the refused send, put back into the forms of the same
    // entity and kind ahead of data-t-scope data and the URL parameters. Never filled: password / file controls and
    // engine-owned (data-t-*) names.
    const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // Controls the flash was applied to: a later pass must not overwrite what the visitor typed since
    const flashApplied = new WeakSet();

    // The kind ('POST' | 'PUT' | null) and entity of a form that writes to the Data API. The registration and the login of the members
    // (#112) are 'auth/register' and 'auth/login', which no entity can be named.
    function dataFormTarget(form) {
        const action = String(form.getAttribute('action') || '');
        const member = action.match(/(?:^|\/)_sys\/(auth\/(?:register|login))(?:[?#]|$)/);
        if (member) return String(form.getAttribute('method') || '').toLowerCase() === 'post' ? { entity: member[1], kind: 'POST' } : null;
        const m = action.match(/_sys\/data\/([A-Za-z0-9_-]+)\.json(?:\?([^#]*))?(?:#.*)?$/);
        if (!m) return null;
        const override = ((m[2] || '').match(/(?:^|&)_method=([A-Za-z]+)(?:&|$)/) || [])[1];
        const o = override ? override.toUpperCase() : '';
        const method = String(form.getAttribute('method') || '').toLowerCase();
        if (o === 'DELETE') return null;
        if (o === 'PUT' || method === 'put') return { entity: m[1], kind: 'PUT' };
        if (method === 'post') return { entity: m[1], kind: 'POST' };
        return null;
    }

    // The form a control belongs to, or null
    function formOf(el) {
        const form = el.closest ? el.closest('form') : null;
        const owner = el.getAttribute('form');
        return (owner && el.ownerDocument && el.ownerDocument.getElementById(owner)) || form;
    }

    const isAccountForm = (form) => !!form && /(?:^|\/)_sys\/auth\/account\/?(?:[?#]|$)/i.test(String(form.getAttribute('action') || '').trim());

    // The flash values that apply to this control, or null
    function flashValuesFor(el, data) {
        const flash = data && data._sys && data._sys.__flash;
        if (!flash || typeof flash !== 'object' || !flash.values || typeof flash.values !== 'object') return null;
        const form = formOf(el);
        if (!form) return null;
        const target = dataFormTarget(form);
        return target && target.entity === flash.entity && target.kind === flash.kind ? flash.values : null;
    }

    // Applies the flash to a control. Returns { done: true } when the control is settled, { val } for a value to bind
    // through the common path, or null to leave the control to the normal binding.
    function applyFlash(el, name, values) {
        const type = el.tagName === 'INPUT' ? String(el.getAttribute('type') || 'text').toLowerCase() : '';
        if (type === 'password' || type === 'file' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return null;
        if (name.indexOf('data-t-') === 0 || name === '_method') return null;
        const present = hasOwn(values, name);
        const raw = present ? values[name] : undefined;
        const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
        if (type === 'checkbox' || type === 'radio') {
            const own = el.hasAttribute('value') ? el.getAttribute('value') : 'on';
            const on = list.some(v => typeof v !== 'object' && String(v) === own);
            el.checked = on;
            if (on) el.setAttribute('checked', 'checked'); else el.removeAttribute('checked');
            return { done: true };
        }
        if (!present || raw === null || typeof raw === 'object' && !Array.isArray(raw)) return null;
        if (el.tagName === 'SELECT' && el.hasAttribute('multiple')) {
            const picked = list.map(String);
            el.querySelectorAll('option').forEach(opt => {
                const v = opt.hasAttribute('value') ? opt.getAttribute('value') : opt.textContent;
                if (picked.includes(v)) { opt.selected = true; opt.setAttribute('selected', ''); }
                else { opt.selected = false; opt.removeAttribute('selected'); }
            });
            return { done: true };
        }
        const last = list.length ? list[list.length - 1] : '';
        if (typeof last === 'object') return null;
        return { val: last };
    }

    const isPasswordInput = (el) => el.tagName === 'INPUT' && String(el.getAttribute('type') || '').toLowerCase() === 'password';

    // Leaves a control without a value. Returns what applyAutoBindings does.
    function emptyControl(el) {
        const type = String(el.getAttribute('type') || '').toLowerCase();
        if (el.tagName === 'SELECT') {
            el.removeAttribute('value');
            updateSelectOptions(el, null);
            el.value = '';
            return { select: null };
        }
        if (el.tagName === 'TEXTAREA') { el.innerHTML = ''; el.value = ''; }
        else if (type === 'checkbox' || type === 'radio') { el.checked = false; el.removeAttribute('checked'); }
        else if (!['submit', 'button', 'reset', 'image'].includes(type)) { el.value = ''; el.setAttribute('value', ''); }
    }

    // Whether a control is in a row of a list with passwords (m.1.name) that was not sent, while another row of the list was. Every
    // level of a list in a list is looked at. values: those of the refused send; isSecret(control, name): a password field by its name
    const removedRows = new WeakMap(); // values -> { sent: the start of every name in them, lists: list -> whether it holds a password }
    function inRemovedRow(el, name, values, isSecret) {
        // In a row that is still being made the numbers are "{ }": any number will do to know what the list holds
        const dotted = (n) => n.replace(/\{[^{}]*\}/g, '0').replace(/\[([^\]]*)\]/g, '.$1');
        const segs = dotted(name).split('.');
        let known = removedRows.get(values);
        if (!known) {
            known = { sent: new Set(), lists: new Map() };
            for (const n of Object.keys(values)) dotted(n).split('.').reduce((start, seg) => { known.sent.add(start + seg + '.'); return start + seg + '.'; }, '');
            removedRows.set(values, known);
        }
        const holdsPassword = (list) => {
            const anyRow = (n) => n.replace(/\.\d+(?=\.)/g, '.0');
            const key = anyRow(list);
            if (!known.lists.has(key)) {
                known.lists.set(key, Array.from(el.ownerDocument.querySelectorAll('[name]')).some(c => {
                    const n = dotted(c.getAttribute('name'));
                    return anyRow(n).startsWith(key) && (isPasswordInput(c) || isSecret(c, n));
                }));
            }
            return known.lists.get(key);
        };
        return segs.some((seg, i) => {
            if (!i || i === segs.length - 1 || !/^\d+$/.test(seg)) return false;
            const list = segs.slice(0, i).join('.') + '.';
            return known.sent.has(list) && !known.sent.has(list + seg + '.') && holdsPassword(list);
        });
    }

    // The controls of an update form shown again after a refused send that do not get the stored value: it would stand at the number
    // its row had before, and the rows may have been moved or removed. Returns null for any other control, else { bound }.
    //  - in a removed row of a list with passwords: empty and disabled, so the row stays removed
    //  - a password: empty (sent empty, the stored one stays). flash.blank: those whose type is not password, for the browser
    function applyRefusedUpdate(el, name, values, flash, notFromUrl) {
        const isSecret = (c, n) => !!(notFromUrl && notFromUrl(c, n));
        if (inRemovedRow(el, name, values, isSecret)) {
            el.setAttribute('disabled', '');
            return { bound: emptyControl(el) };
        }
        if (isSecret(el, name)) (flash.blank = flash.blank || []).push(name);
        const blank = isPasswordInput(el) || (Array.isArray(flash.blank) && flash.blank.includes(name));
        return blank ? { bound: emptyControl(el) } : null;
    }

    // A control that copies a password the page does not get into another field (value="{user.password}") would save an empty text
    // there: it is not sent, so what is stored in that field stays. before: its value before the page data was put in, which may have
    // given it another one.
    const copyOptions = new WeakSet(); // the <option>s like that
    const valueText = (el) => el.tagName === 'TEXTAREA' ? el.textContent : el.getAttribute('value');
    function disableCopy(el, before) {
        if (el.tagName === 'OPTION') copyOptions.add(el); // judged with the whole <select>
        else if (el.tagName === 'BUTTON' || /^(submit|image)$/i.test(el.getAttribute('type') || '')) el.removeAttribute('name'); // the form can still be sent
        else if (valueText(el) === before) el.setAttribute('disabled', '');
    }
    // The whole <select> when the chosen option is a copy, else only the options that are
    function disableCopyOptions(select) {
        const copies = Array.from(select.querySelectorAll('option')).filter(o => copyOptions.has(o));
        if (!copies.length) return;
        const picked = Array.from(select.querySelectorAll('option[selected]'));
        if (!picked.length && !select.hasAttribute('multiple')) picked.push(select.querySelector('option:not([disabled])'));
        const whole = !picked.length || picked.some(o => copyOptions.has(o));
        for (const el of whole ? [select] : copies) el.setAttribute('disabled', '');
    }

    // A disabled <fieldset> turns off the controls in it, but not those in its own <legend>
    function inDisabledFieldset(el) {
        for (let f = el.closest('fieldset[disabled]'); f; f = f.parentElement && f.parentElement.closest('fieldset[disabled]')) {
            const legend = Array.from(f.children).find(e => e.tagName === 'LEGEND');
            if (!legend || !legend.contains(el)) return true;
        }
        return false;
    }

    // <form method="POST" action="..._sys/data/<entity>.json?_method=PUT"> -> hidden data-t-fields listing the names the form can
    // submit, so the server can tell "left unchecked / emptied" from "not on this form" (PUT is a partial update, #123).
    // Runs once the whole page is rendered: a control outside its form (form="id") may come after it, and only then it is known what
    // data-t-if removed and what is disabled. Skipped when the field exists (an author-written one wins, no duplicates).
    const FIELD_LIST_SKIP = new Set(['id', 'data-t-redirect', 'data-t-confirm', 'data-t-fields', 'data-t-shown', 'data-t-hp', 'data-t-ts', '_method']);
    function addFieldLists(root) {
        const doc = root.ownerDocument;
        if (!doc || !root.querySelectorAll) return;
        const forms = [...(root.tagName === 'FORM' ? [root] : []), ...Array.from(root.querySelectorAll('form'))].filter(form =>
            String(form.getAttribute('method') || '').toLowerCase() === 'post' &&
            /_sys\/data\/[^/?#]+\.json\?(?:[^#]*&)?_method=[Pp][Uu][Tt](?:[&#]|$)/.test(form.getAttribute('action') || '') &&
            !Array.from(form.querySelectorAll('input')).some(i => i.getAttribute('name') === 'data-t-fields'));
        if (!forms.length) return;
        const names = new Map(forms.map(form => [form, new Set()]));
        for (const c of Array.from(doc.querySelectorAll('input[name], select[name], textarea[name]'))) {
            // Inside a form only when it has no `form` attribute pointing elsewhere
            const owner = c.getAttribute('form');
            const listed = names.get(owner !== null ? doc.getElementById(owner) : c.closest('form'));
            const n = c.getAttribute('name');
            if (!listed || !n || FIELD_LIST_SKIP.has(n) || isRecordMeta(n) || c.hasAttribute('disabled') || inDisabledFieldset(c)) continue;
            // Only names the server accepts (the marker is comma-separated; the server drops anything else)
            if (!/^[A-Za-z0-9_.-]+$/.test(n) || n.split('.').some(p => p === '__proto__' || p === 'constructor' || p === 'prototype')) continue;
            if (c.tagName === 'INPUT' && ['submit', 'button', 'reset', 'image', 'file'].includes((c.getAttribute('type') || '').toLowerCase())) continue;
            listed.add(n);
        }
        for (const [form, listed] of names) {
            if (!listed.size) continue;
            const hidden = doc.createElement('input');
            hidden.setAttribute('type', 'hidden');
            hidden.setAttribute('name', 'data-t-fields');
            hidden.setAttribute('value', Array.from(listed).join(','));
            form.appendChild(hidden);
        }
    }

    function applyAutoBindings(el, data, engine, config) {
        const tagName = el.tagName;
        const name = el.getAttribute('name');

        // Debugging for hydration mystery
        if (engine && engine.logger && (tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'TEXTAREA')) {
            engine.logger(`[Engine] applyAutoBindings: name="${name}" inScope=${config?.inScope} requireScope=${config?.requireScope}`);
        }

        if (!name || !['INPUT', 'SELECT', 'TEXTAREA'].includes(tagName)) return;
        // The data-t-fields marker is engine-generated: never bind it from data or the URL (a crafted ?data-t-fields=... would make a save delete fields)
        if (name === 'data-t-fields' || name === 'data-t-confirm') return;
        // Written by the server (which passwords the form showed): never bound, and never made here
        if (name === 'data-t-shown') return;
        // The spam protection fields (#124) are written by the server: never bound from data or the URL either
        if (name === 'data-t-hp' || name === 'data-t-ts') return;
        // A file control can never be given a value (the browser only allows the empty string): the current file is shown by the page (#107)
        if (tagName === 'INPUT' && String(el.getAttribute('type') || '').toLowerCase() === 'file') return;

        // Deep collision prevention: in strict (hydration) mode a control outside any data-t-scope never binds from the
        // data context (global data could collide with its name).
        const strictOutOfScope = !!(config && config.requireScope && !config.inScope);
        let fromQuery = false;
        let flashed = false;
        let val;
        // The values of a refused send come first (#120), ahead of scope data and the URL parameters
        if (flashApplied.has(el)) return;
        const flashValues = flashValuesFor(el, data);
        if (flashValues) flashApplied.add(el);
        if (flashValues && data._sys.__flash.kind === 'PUT') {
            const refused = applyRefusedUpdate(el, name, flashValues, data._sys.__flash, config && config.notFromUrl);
            if (refused) return refused.bound;
        }
        const hit = flashValues ? applyFlash(el, name, flashValues) : null;
        if (hit && hit.done) return;
        if (hit) { val = hit.val; flashed = true; }
        else val = strictOutOfScope ? undefined : getNestedValue(data, name, false, true); // form auto-binding never follows relations
        // _sys.query fallback (Issue #47): SSR fills scope-less controls from it, so CSR/local rendering does too.
        // Not when hydrating SSR output (window.__BRACIFY_SSR__, set by the server's state script): the server already
        // applied it, and data-t-scope is stripped from SSR output, so a scoped control would look scope-less here and
        // a colliding query param would clobber its server-rendered value.
        const hydratingSsr = strictOutOfScope && typeof window !== 'undefined' && window.__BRACIFY_SSR__ === true;
        // data-t-bound: set by the CLI build via the markBound option on controls bound from data; like SSR output, they skip the query fallback.
        const builtBound = el.hasAttribute('data-t-bound');
        // A password never comes from the URL: a link could set it unnoticed. notFromUrl (SSR): the same for the password fields
        // of the form's entity whatever the type of the control is. The form of the member's own account (#112) takes nothing from it.
        const notFromUrl = () => isPasswordInput(el) || isAccountForm(formOf(el)) || !!(config && config.notFromUrl && config.notFromUrl(el, name));
        if (val === undefined && !flashed && !hydratingSsr && !builtBound && data._sys && data._sys.query) {
            if (Object.prototype.hasOwnProperty.call(data._sys.query, name) && !notFromUrl()) { val = data._sys.query[name]; fromQuery = true; }
            if (engine && engine.logger) engine.logger(`[Engine] Query Fallback: name="${name}"`);
        }
        // Mark data-bound controls (null included, as SSR hydration keeps them). fromQuery only guards a build that carries a query.
        if (config && config.markBound && val !== undefined && !fromQuery) el.setAttribute('data-t-bound', '');
        if (val !== undefined && val !== null) {
            if (engine && engine.logger) engine.logger(`[Engine] BINDING: name="${name}"`);
            // Property gets the raw value; the attribute gets the escaped form (unescaped by unescapeNodes on the client).
            const escVal = escapeBound(val);
            const text = plainOf(val);
            const doneAttrs = hydratedAttrs.get(el);
            if (doneAttrs) doneAttrs.delete('value'); // re-escaped below, so the next unescape pass must handle it again
            if (tagName === 'SELECT') {
                el.value = text;
                el.setAttribute('value', escVal);
                updateSelectOptions(el, text);
                return { select: text };
            } else if (tagName === 'INPUT') {
                if (el.type === 'checkbox') {
                    if (isTruthy(val)) { el.checked = true; el.setAttribute('checked', 'checked'); }
                    else { el.checked = false; el.removeAttribute('checked'); }
                } else if (el.type === 'radio') {
                    if (el.getAttribute('value') == text) { el.checked = true; el.setAttribute('checked', 'checked'); }
                    else { el.checked = false; el.removeAttribute('checked'); }
                } else {
                    el.value = text;
                    el.setAttribute('value', escVal);
                }
            } else if (tagName === 'TEXTAREA') {
                el.value = text;
                el.textContent = escVal;
            }
        }
    }

    // --- Engine ---
    // Maximum nesting of data-t-include (guards against runaway/cyclic includes, Issue #34)
    const MAX_INCLUDE_DEPTH = 32;
    // Maximum number of includes expanded in ONE render (whole tree, not per subtree). Stops
    // exponential fan-out (a includes b twice, b includes c twice, ...) that depth/cycle checks allow.
    const MAX_INCLUDES_PER_RENDER = 500;

    function normalizeIncludePath(p) {
        let n = String(p).trim().replace(/\\/g, '/');
        const parts = [];
        for (const seg of n.split('/')) {
            if (seg === '' || seg === '.') continue;
            if (seg === '..') parts.pop(); else parts.push(seg);
        }
        n = parts.join('/');
        const isWin = (typeof process !== 'undefined' && process.platform === 'win32');
        return isWin ? n.toLowerCase() : n;
    }

    class Engine {
        constructor(options = {}) {
            this.dataFetcher = options.dataFetcher || null;
            this.includeResolver = options.includeResolver || (async () => null);
            this.logger = options.logger || null;
            this.notice = options.notice || null; // relationNotices(), for the author (#57)
        }
        // Makes a source known to the relations (#57). New maps: a row shares its own with the other rows.
        addSource(data, name, href, value) {
            if (name === '_sys' || !value || typeof value !== 'object') return;
            const source = describeSource(name, href, value);
            data[SOURCES] = { byName: new Map(data[SOURCES] && data[SOURCES].byName).set(name, source), notice: this.notice };
            data[KINDS] = new Map(data[KINDS]).set(name, { source, related: false });
        }
        log(msg) { if (this.logger) this.logger(msg); }
        async processElement(element, data, options = {}) {
            if (!element) return;
            await this.processNode(element, data, options);
            // Not in the pass that only puts includes together: what is hidden or disabled is not known there
            if (options.processBindings !== false) {
                addFieldLists(element);
                guardRawText(element);
            }
        }
        async processNode(element, data, options = {}) {
            if (!element) return;
            let localConfig = { processIncludes: options.processIncludes !== false, processBindings: options.processBindings !== false, stripAttributes: options.stripAttributes === true, ...options };
            // Elements made by the HTML pipes (#126): counted per render like includeBudget below, list rows included
            if (localConfig.processBindings && !localConfig.htmlBudget) localConfig.htmlBudget = { count: 0 };
            if (localConfig.processBindings && element.hasAttribute('data-t-source')) {
                await this.processSource(element, data, localConfig.sources);
            }
            // Judged by the server or the build: the browser must not judge the finished page again (#127)
            if (localConfig.processBindings && localConfig.stripAttributes) element.removeAttribute('data-t-required');
            if (localConfig.processBindings && element.hasAttribute('data-t-list')) {
                localConfig = { ...localConfig, inScope: true };
                if (await this.processList(element, data, localConfig)) return;
            }
            if (localConfig.processBindings && element.hasAttribute('data-t-if')) {
                if (!evaluateCondition(element.getAttribute('data-t-if'), data)) { element.remove(); return; }
                if (localConfig.stripAttributes) element.removeAttribute('data-t-if');
            }
            if (localConfig.processIncludes && !localConfig.includeBudget) {
                // Per-render counter, shared by reference with every descendant call (never stored on the Engine instance)
                localConfig = { ...localConfig, includeBudget: { count: 0 } };
            }
            // Include-only pass without bindings (SSR template cache build, Issue #67): there is no real data to
            // resolve a dynamic path ({?p}, {_sys.query.p}, ...) against, so leave it for the per-request render.
            if (localConfig.processIncludes && element.hasAttribute('data-t-include')
                && !(localConfig.processBindings === false && element.getAttribute('data-t-include').indexOf('{') !== -1)) {
                const rawPath = element.getAttribute('data-t-include');
                const includePath = (rawPath.indexOf('{') !== -1) ? resolveValue(rawPath, data) : rawPath;
                const includeStack = localConfig.includeStack || [];
                const includeKey = normalizeIncludePath(includePath);
                let templateHtml = null;
                if (includeStack.includes(includeKey) || includeStack.length >= MAX_INCLUDE_DEPTH) {
                    console.warn(`[Bracify] Skipped data-t-include "${includePath}": ${includeStack.includes(includeKey) ? 'circular include' : 'max include depth (' + MAX_INCLUDE_DEPTH + ') exceeded'}`);
                } else if (localConfig.includeBudget.count >= MAX_INCLUDES_PER_RENDER) {
                    if (localConfig.includeBudget.count === MAX_INCLUDES_PER_RENDER) console.warn(`[Bracify] Skipped data-t-include "${includePath}": max includes per render (${MAX_INCLUDES_PER_RENDER}) exceeded`);
                    localConfig.includeBudget.count++;
                } else {
                    localConfig.includeBudget.count++;
                    templateHtml = await this.includeResolver(includePath, literalFolder(rawPath));
                    // New array per subtree so siblings never share include state
                    localConfig = { ...localConfig, includeStack: [...includeStack, includeKey] };
                }
                if (templateHtml) {
                    if (templateHtml.indexOf('data-t-content') !== -1) {
                        const container = (typeof document !== 'undefined') ? document.createElement('div') : new (require('jsdom').JSDOM)('').window.document.createElement('div');
                        container.innerHTML = templateHtml;
                        const slots = container.querySelectorAll('[data-t-content]');
                        if (slots.length > 0) {
                            const sourceContents = {};
                            element.querySelectorAll(':scope > [data-t-content]').forEach(el => sourceContents[el.getAttribute('data-t-content') || ''] = el.innerHTML);
                            const defaultContent = element.innerHTML;
                            slots.forEach(slot => {
                                const name = slot.getAttribute('data-t-content') || '';
                                if (sourceContents[name] !== undefined) slot.innerHTML = sourceContents[name];
                                else if (name === '' || name === 'default') slot.innerHTML = defaultContent;
                            });
                            element.innerHTML = container.innerHTML;
                        } else { element.innerHTML = templateHtml; }
                    } else { element.innerHTML = templateHtml; }
                }
                element.removeAttribute('data-t-include');
            }
            if (localConfig.processBindings && element.hasAttribute('data-t-scope')) {
                // Create a NEW config object for children to avoid sibling leakage
                const scopeKey = element.getAttribute('data-t-scope');
                let { value: val, kind } = resolvePath(data, scopeKey);
                localConfig = { ...localConfig, inScope: true };
                if (val === undefined) {
                    // Root loaded but the path is missing (e.g. a deleted relation): an empty scope, inner
                    // placeholders render empty. Unknown root: "not loaded", they stay literal.
                    localConfig.scopeMissing = !isTopLevelLoaded(scopeKey, data);
                } else {
                    localConfig.scopeMissing = false;
                    if (Array.isArray(val) && val.length === 1) val = val[0];
                    localConfig.scopeValue = val;
                    this.log(`[Engine] Scope: ${scopeKey} -> Object(${Object.keys(val || {}).join(',')})`);
                    const kinds = new Map(data[KINDS]);
                    if (kind) kinds.set(scopeKey, kind); else kinds.delete(scopeKey);
                    data = { ...data, [scopeKey]: val, [KINDS]: kinds };
                    // The keys may come from a visitor (a saved field, a URL parameter): none may stand for _sys or for a
                    // created / updated time of another record (#122)
                    if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
                        const fields = Object.entries(val).filter(([k]) => k !== '_sys' && !k.startsWith('_sys.') && !(k.includes('.') && isRecordMeta(k)));
                        for (const [k] of fields) kinds.delete(k); // it hides the source of that name
                        data = { ...data, ...Object.fromEntries(fields) };
                    }
                }
                if (localConfig.stripAttributes) element.removeAttribute('data-t-scope');
            }
            // Listed before the text is bound: the elements the HTML pipes make are not processed in the same pass (and, as in
            // applyTextBindings, element.children is not read)
            const children = [];
            for (let c = element.firstElementChild; c; c = c.nextElementSibling) children.push(c);
            let selectBound = null;
            if (localConfig.processBindings) {
                // withheld (SSR): whether the control copies a password that the page does not get (asked before the "{ }" is replaced)
                const copies = !!(localConfig.withheld && localConfig.withheld(element, data, localConfig));
                applyAttributeBindings(element, data, localConfig);
                applyTextBindings(element, data, localConfig);
                const before = copies ? valueText(element) : null;
                selectBound = applyAutoBindings(element, data, this, localConfig);
                if (copies) disableCopy(element, before);
            }
            for (const child of children) await this.processNode(child, data, localConfig);
            // A <select>'s options (e.g. generated by data-t-list) only exist after its children are processed, so
            // re-apply the auto-bound value now. Idempotent: updateSelectOptions resets every option's selected state.
            // Without a matching option the value is left alone, so CSR shows the first option like the SSR output does.
            if (selectBound) {
                updateSelectOptions(element, selectBound.select);
                if (element.querySelector('option[selected]')) element.value = selectBound.select;
            }
            if (element.tagName === 'SELECT' && localConfig.withheld) disableCopyOptions(element);
            // <form data-t-redirect="X"> -> hidden field, so the browser actually submits it (the server validates it).
            // Runs after the children are processed and is skipped when the field already exists, so re-hydration never duplicates it.
            if (element.tagName === 'FORM' && element.hasAttribute('data-t-redirect') && element.ownerDocument) {
                const exists = Array.from(element.querySelectorAll('input')).some(i => i.getAttribute('name') === 'data-t-redirect');
                if (!exists) {
                    const hidden = element.ownerDocument.createElement('input');
                    hidden.setAttribute('type', 'hidden');
                    hidden.setAttribute('name', 'data-t-redirect');
                    hidden.setAttribute('value', element.getAttribute('data-t-redirect'));
                    element.appendChild(hidden);
                }
            }
            // <form data-t-confirm="X"> -> hidden field too (#121): the server keeps the input and goes to the confirmation page X.
            if (element.tagName === 'FORM' && element.hasAttribute('data-t-confirm') && element.ownerDocument) {
                const existsConfirm = Array.from(element.querySelectorAll('input')).some(i => i.getAttribute('name') === 'data-t-confirm');
                if (!existsConfirm) {
                    const hiddenConfirm = element.ownerDocument.createElement('input');
                    hiddenConfirm.setAttribute('type', 'hidden');
                    hiddenConfirm.setAttribute('name', 'data-t-confirm');
                    hiddenConfirm.setAttribute('value', element.getAttribute('data-t-confirm'));
                    element.appendChild(hiddenConfirm);
                }
            }
        }
        // sources (optional, #127): records what was read, for data-t-required
        async processSource(element, data, sources) {
            const name = element.getAttribute('data-t-source');
            let rawHref = element.getAttribute('href');
            const required = element.hasAttribute('data-t-required');
            const record = (href, value) => {
                if (!sources) return;
                const source = recordSource(sources, element, rawHref, href, value);
                // One that its own data-t-if removes is not required, but its failure still counts
                source.required = required && (!element.hasAttribute('data-t-if') || evaluateCondition(element.getAttribute('data-t-if'), data));
            };
            if (!rawHref) {
                if (required) record('', null);
                return;
            }
            rawHref = expandAutoBind(rawHref);
            const href = resolveSourceHref(rawHref, data);
            const fetcher = this.dataFetcher || (typeof window !== 'undefined' && window.BracifyFetcher) || browserLocalFetcher;
            try {
                const fetchedData = await fetcher(href, name);
                if (fetchedData) data[name] = fetchedData;
                this.addSource(data, name, href, fetchedData);
                record(href, fetchedData);
            } catch (e) {
                record(href, null);
                console.error(`[Bracify] Fetch failed: ${href}`, e);
            }
        }
        async processList(element, data, options) {
            const name = element.getAttribute('data-t-list');
            element.removeAttribute('data-t-list');
            const { value: listData, kind } = resolvePath(data, name, true);
            if (!Array.isArray(listData)) { element.remove(); return true; }
            const kinds = new Map(data[KINDS]);
            if (kind) kinds.set(name, kind); else kinds.delete(name);
            const parent = element.parentNode;
            const nextSibling = element.nextSibling;
            const template = element.cloneNode(true);
            element.remove();

            // List items are always in scope
            const itemOptions = { ...options, inScope: true };

            // Inject a 0-based "_index" meta property into each item's scope so
            // placeholders like "{projects._index + 1}" can render a 1-based index.
            for (let i = 0; i < listData.length; i++) {
                const item = listData[i];
                const clone = template.cloneNode(true);
                parent.insertBefore(clone, nextSibling);
                let itemData = item;
                if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
                    itemData = { ...item, _index: i };
                    // The copy above leaves out the _mine of local mode (browserLocalFetcher)
                    const mine = Object.getOwnPropertyDescriptor(item, '_mine');
                    if (mine && !mine.enumerable) Object.defineProperty(itemData, '_mine', mine);
                }
                await this.processNode(clone, { ...data, [name]: itemData, [KINDS]: kinds }, itemOptions);
            }
            return true;
        }
    }

    // Validates a (possibly dynamic) include path. Leading '/' stays project-relative; anything that could
    // leave the project root or reach the system directory (_sys) is refused.
    function isSafeIncludePath(p) {
        if (typeof p !== 'string' || !p || p.indexOf('\0') !== -1) return false;
        if (p.charAt(0) === '\\') return false; // UNC / absolute backslash
        const rel = p.replace(/^\/+/, '');
        if (rel.indexOf(':') !== -1) return false; // drive letter, scheme (file:, http:), NTFS alternate data stream / ::$INDEX_ALLOCATION
        return !rel.split(/[\/\\]/).some(seg => seg === '..' || seg.toLowerCase() === '_sys');
    }

    // --- Names that are not public (docs/ja/project-structure.md "公開されないファイル"), shared by the server, the build and
    // publishing (engine/server/public-path.cjs) ---
    // segments: a path split into its parts, from the top of the project. The position of the first part that starts with "."
    // (inside the .well-known folder at the top, which is public, "_" too), or -1.
    function dotNameAt(segments) {
        const wellKnown = segments[0] === '.well-known' && segments.length > 1;
        return segments.findIndex((s, i) => !(wellKnown && i === 0) && (s.startsWith('.') || (wellKnown && s.startsWith('_'))));
    }
    const isMockData = (segments) => segments.length === 1 && segments[0].toLowerCase() === 'mock-data.json';
    const isPublicPath = (segments) => !isMockData(segments) && dotNameAt(segments) < 0;

    // The folder of a data-t-include that the author wrote out: up to the last "/" before the first "{". null without a "{".
    function literalFolder(raw) {
        const brace = raw.indexOf('{');
        return brace < 0 ? null : raw.slice(0, Math.max(raw.lastIndexOf('/', brace), raw.lastIndexOf('\\', brace)) + 1);
    }

    // Whether an include may be read: names that are not public are refused only in the part that a "{ }" value decides.
    // folder: the segments of literalFolder (null: the author wrote the whole path); file: those of the file.
    function mayInclude(folder, file) {
        if (folder === null) return true;
        const inside = folder.length > 0 && folder.length < file.length && folder.every((s, i) => s === file[i]);
        return !(inside ? file.slice(folder.length) : file).some(s => s.startsWith('.')) && (inside || isPublicPath(file));
    }

    // The same in the browser, where links are not visible: the path as it is written, and as a URL is read
    function mayIncludeUrl(path, folder) {
        if (folder === null || folder === undefined) return true;
        const read = (p) => { try { return decodeURIComponent(p.split(/[?#]/)[0]); } catch (e) { return p; } };
        const segments = (p) => normalizeIncludePath(p).split('/').filter(Boolean);
        return mayInclude(segments(folder), segments(path)) && mayInclude(segments(read(folder)), segments(read(path)));
    }

    async function resolvePathHandle(rootHandle, pathStr) {
        if (!rootHandle || !pathStr) return null;
        let parts = pathStr.split('/').filter(p => p && p !== '.');
        let current = rootHandle;
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (part === '..') return null;
            try {
                if (i === parts.length - 1) {
                    try { return await current.getFileHandle(part); }
                    catch (e) { return await current.getDirectoryHandle(part); }
                } else { current = await current.getDirectoryHandle(part); }
            } catch (e) { return null; }
        }
        return current;
    }

    async function readFileContent(handle) {
        if (!handle) return null;
        if (handle.kind === 'file') {
            const file = await handle.getFile();
            return await file.text();
        }
        return null;
    }

    // --- The rules of a form that saves data: the same code on the server (schema-scanner.cjs, messages.cjs and index.cjs) and in local
    // mode (#56) ---
    const forms = (() => {
        const FIELD_NAME_RE = /^[A-Za-z0-9_.-]+$/;
        // Written by the server into public forms (#124) or by the engine: never part of a record
        const RESERVED_FIELDS = ['data-t-redirect', 'data-t-confirm', 'data-t-fields', 'data-t-shown', 'data-t-hp', 'data-t-ts'];
        // ... nor are the created / updated times (#122), which the save sets
        const isReserved = (name) => RESERVED_FIELDS.includes(name) || isRecordMeta(name);
        const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
        const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]/;
        const MAX_PATTERN_INPUT = 1000;

        const NUMERIC = new Set(['number', 'range']);

        // Own properties only: a field named "constructor" must not read the inherited function
        const getPath = (obj, name) => name.split('.').reduce((o, k) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)) ? o[k] : undefined, obj);
        // A number in a dotted name (members.0.name) is a place in a list; anything else (01, 1e3, an empty part) is a name
        const isIndex = (part) => /^(0|[1-9]\d*)$/.test(part);
        const isBlank = (x) => x === undefined || x === null || x === '';
        // The non-blank values submitted for a field (an array of blanks is "empty")
        const submittedItems = (v) => Array.isArray(v) ? v.filter(x => !isBlank(x)) : (isBlank(v) ? [] : [v]);

        // Structured validation errors (#120): { field, code, params }. The Data API turns them into localized messages
        // (validation below); legacyText() of schema-scanner.cjs gives the text of Studio and of the server's own errors, in the
        // display language of Studio. params.why: which field.* text an 'invalid' one has there.
        const verr = (field, code, params) => ({ field, code, params: params || {} });

        // 'ja' when the <html lang> starts with "ja" (any case), else 'en'
        const lang = (htmlLang) => (typeof htmlLang === 'string' && /^ja/i.test(htmlLang.trim())) ? 'ja' : 'en';

        const VALIDATION = {
            ja: {
                required: (l) => `${l}は必須です。`,
                maxlength: (l, n) => `${l}は${n}文字以内で入力してください。`,
                minlength: (l, n) => `${l}は${n}文字以上で入力してください。`,
                number: (l) => `${l}は数値で入力してください。`,
                min: (l, n) => `${l}は${n}以上にしてください。`,
                max: (l, n) => `${l}は${n}以下にしてください。`,
                email: (l) => `${l}の形式が正しくありません。`,
                date: (l) => `${l}は日付（YYYY-MM-DD）で入力してください。`,
                pattern: (l) => `${l}の形式が正しくありません。`,
                choice: (l) => `${l}は選択肢から選んでください。`,
                invalid: (l) => `${l}の値が正しくありません。`,
                fileRequired: (l) => `${l}を選んでください。`,
                fileType: (l) => `${l}の種類が正しくありません。`,
                fileSize: (l, n, p) => `${l}は${p.max} MB 以下にしてください。`
            },
            en: {
                required: (l) => `${l} is required.`,
                maxlength: (l, n) => `${l} must be at most ${n} characters.`,
                minlength: (l, n) => `${l} must be at least ${n} characters.`,
                number: (l) => `${l} must be a number.`,
                min: (l, n) => `${l} must be at least ${n}.`,
                max: (l, n) => `${l} must be at most ${n}.`,
                email: (l) => `${l} must be a valid email address.`,
                date: (l) => `${l} must be a date (YYYY-MM-DD).`,
                pattern: (l) => `${l} is not in the expected format.`,
                choice: (l) => `${l} must be one of the choices.`,
                invalid: (l) => `${l} has an invalid value.`,
                fileRequired: (l) => `Please choose ${l}.`,
                fileType: (l) => `${l} is not an allowed file type.`,
                fileSize: (l, n, p) => `${l} must be ${p.max} MB or smaller.`
            }
        };

        // The refusals of a write that the server and local mode share (the others are in messages.cjs)
        const REFUSALS = {
            ja: {
                duplicateId: '同じ ID のデータがすでにあります。',
                badId: 'ID の値が正しくありません。',
                putNoId: '更新するデータの ID がありません。',
                deleteNoFilter: '削除するデータの条件がありません。',
                deleteSearch: '検索の条件（_q）では削除できません。',
                size: '送信内容が大きすぎます。',
                multipartRequired: 'ファイルを送るフォームには enctype="multipart/form-data" が必要です。',
                numberTooLarge: '項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。',
                tooDeep: '項目の入れ子が深すぎるため、保存しませんでした。'
            },
            en: {
                duplicateId: 'A record with this id already exists.',
                badId: 'The id is not valid.',
                putNoId: 'The id of the record to update is missing.',
                deleteNoFilter: 'The record to delete is not specified.',
                deleteSearch: 'Records cannot be deleted by a search (_q).',
                size: 'The form is too large.',
                multipartRequired: 'A form that sends files needs enctype="multipart/form-data".',
                numberTooLarge: 'Nothing was saved, because a number in a field name is too large or a list is too long.',
                tooDeep: 'Nothing was saved, because the fields are nested too deeply.'
            }
        };

        // validation(lang, code, label, params): the label is inserted literally
        const validation = (l, code, label, params) => {
            const t = VALIDATION[l === 'ja' ? 'ja' : 'en'];
            const fn = Object.prototype.hasOwnProperty.call(t, code) ? t[code] : t.invalid;
            return fn(String(label), params && params.n !== undefined ? params.n : '', params || {});
        };

        // The summary: Japanese as it is, English with spaces
        const join = (l, list) => list.join(l === 'ja' ? '' : ' ');

        const baseField = (name) => ({
            name, type: 'unknown', required: false,
            maxlength: null, minlength: null, min: null, max: null, pattern: null, options: null, patternSkipped: false
        });

        const numAttr = (el, attr) => {
            if (!el.hasAttribute(attr)) return null;
            const n = Number(el.getAttribute(attr));
            return Number.isFinite(n) ? n : null;
        };

        const fieldFromControl = (el) => {
            const tag = el.tagName.toLowerCase();
            const f = baseField(el.getAttribute('name'));
            // multiline (#126): a one-line control would drop the line breaks of the text when it is saved
            if (tag === 'textarea') { f.type = 'text'; f.multiline = true; }
            else if (tag === 'select') {
                f.type = 'enum';
                f.options = Array.from(el.querySelectorAll('option'))
                    .map(o => o.hasAttribute('value') ? o.getAttribute('value') : o.textContent.trim())
                    .filter(v => v !== '');
            } else {
                f.type = (el.getAttribute('type') || 'text').toLowerCase();
            }
            f.required = el.hasAttribute('required');
            f.maxlength = numAttr(el, 'maxlength');
            f.minlength = numAttr(el, 'minlength');
            f.min = numAttr(el, 'min');
            f.max = numAttr(el, 'max');
            f.pattern = el.getAttribute('pattern') || null;
            f.patternSkipped = !!(f.pattern && NESTED_QUANTIFIER_RE.test(f.pattern));
            // A file control also records its accept attribute (#107); no other control has one
            if (f.type === 'file' && tag === 'input') f.accept = (el.getAttribute('accept') || '').trim() || null;
            return f;
        };

        // Merge b into a (a wins; only fill missing properties)
        const mergeField = (a, b) => {
            if (a.type === 'unknown' && b.type !== 'unknown') { a.type = b.type; if (b.options) a.options = b.options; }
            if (b.required) a.required = true;
            if (b.multiline) a.multiline = true;
            for (const k of ['maxlength', 'minlength', 'min', 'max', 'pattern', 'options', 'accept']) {
                if (a[k] === null || a[k] === undefined) a[k] = b[k];
            }
            return a;
        };

        // Options that are templated (e.g. value="{authors.id}") are only known at render time: no enum check then
        const staticOptions = (values) => values.some(v => v.indexOf('{') !== -1) ? null : values;

        // Text of a <label>: its form controls removed, whitespace collapsed. null when empty or when it holds a placeholder.
        const labelText = (label) => {
            const copy = label.cloneNode(true);
            copy.querySelectorAll('input, select, textarea, button').forEach(c => c.remove());
            const t = copy.textContent.replace(/\s+/g, ' ').trim();
            return t && t.indexOf('{') === -1 ? t : null;
        };

        // The label of a control (#120): <label for> matching its id, else the wrapping <label>; for radio / checkbox groups
        // the <legend> of the nearest enclosing <fieldset> (the wrapping labels there name the options, not the field)
        const controlLabel = (el, grouped) => {
            if (grouped) {
                const fieldset = el.closest('fieldset');
                const legend = fieldset ? Array.from(fieldset.children).find(c => c.tagName === 'LEGEND') || fieldset.querySelector('legend') : null;
                return legend ? labelText(legend) : null;
            }
            const id = el.getAttribute('id');
            if (id) {
                const forLabel = Array.from(el.ownerDocument.querySelectorAll('label[for]')).find(l => l.getAttribute('for') === id);
                if (forLabel) return labelText(forLabel);
            }
            const wrapping = el.closest('label');
            return wrapping ? labelText(wrapping) : null;
        };

        // What some controls of a form declare: { fields: Map(name -> field), labels, messages, types } (name -> text, null-prototype)
        const readFields = (form, controls) => {
            const fields = new Map();
            const labels = Object.create(null), messages = Object.create(null), types = Object.create(null);
            const radios = new Map(); // name -> { field, values }
            const countByName = new Map();
            for (const c of controls) { const n = c.getAttribute('name'); if (n) countByName.set(n, (countByName.get(n) || 0) + 1); }
            controls.forEach(el => {
                const name = el.getAttribute('name');
                if (!name || isReserved(name) || !FIELD_NAME_RE.test(name)) return;
                const type = (el.getAttribute('type') || '').toLowerCase();
                if (['submit', 'button', 'reset', 'image'].includes(type)) return;
                // Disabled controls are never submitted
                if (el.hasAttribute('disabled') || el.closest('fieldset[disabled]')) return;
                // What the refusal of a send needs (#120): the field's label and message, and its type (password / file are never kept)
                if (!Object.prototype.hasOwnProperty.call(types, name)) types[name] = el.tagName.toLowerCase() === 'input' ? (type || 'text') : el.tagName.toLowerCase();
                const grouped = type === 'radio' || (type === 'checkbox' && countByName.get(name) > 1);
                if (!Object.prototype.hasOwnProperty.call(labels, name)) { const l = controlLabel(el, grouped); if (l) labels[name] = l; }
                if (!Object.prototype.hasOwnProperty.call(messages, name) && el.hasAttribute('data-t-message')) {
                    const m = el.getAttribute('data-t-message');
                    if (m && m.indexOf('{') === -1) messages[name] = m;
                }
                const field = fieldFromControl(el);
                if (type === 'checkbox') field.checkValue = el.hasAttribute('value') ? el.getAttribute('value') : 'on';
                if (type === 'hidden') Object.assign(field, { required: false, maxlength: null, minlength: null, min: null, max: null, pattern: null, patternSkipped: false, options: null });
                if (el.tagName.toLowerCase() === 'select' || type === 'email') field.multiple = el.hasAttribute('multiple');
                // Controls under a data-t-if inside the form may not be rendered: never require them. The same holds for
                // controls repeated by data-t-list, except radios (a data-t-list radio group is still one required choice).
                const cond = el.closest(type === 'radio' ? '[data-t-if]' : '[data-t-if],[data-t-list]');
                if (cond && cond !== form && form.contains(cond)) field.required = false;
                if (field.type === 'enum' && field.options) field.options = staticOptions(field.options);
                if (type === 'checkbox') {
                    const prev = fields.get(name);
                    if (prev && prev.type === 'checkbox') { prev.group = true; prev.required = false; prev.strictRequired = false; return; }
                    field.strictRequired = field.required;
                }
                if (type === 'radio') {
                    // A radio group is one enum field: required if any radio of the group is, options are the radio values
                    const group = radios.get(name) || { field: { ...field, type: 'enum', required: false }, values: [] };
                    group.field.required = group.field.required || field.required;
                    group.values.push(el.hasAttribute('value') ? el.getAttribute('value') : 'on');
                    radios.set(name, group);
                    fields.set(name, group.field);
                    group.field.options = staticOptions(group.values);
                    return;
                }
                const existing = fields.get(name);
                if (existing) mergeField(existing, field); else fields.set(name, field);
            });
            return { fields, labels, messages, types };
        };

        // Per-value checks (one element for multi-value fields)
        const checkValue = (f, s, errors) => {
            if (f.maxlength !== null && f.maxlength !== undefined && s.length > f.maxlength) errors.push(verr(f.name, 'maxlength', { n: f.maxlength }));
            if (f.minlength !== null && f.minlength !== undefined && s.length < f.minlength) errors.push(verr(f.name, 'minlength', { n: f.minlength }));
            if (NUMERIC.has(f.type) || f.type === 'number') {
                const n = Number(s);
                if (s.trim() === '' || !Number.isFinite(n)) { errors.push(verr(f.name, 'number')); }
                else {
                    if (f.min !== null && f.min !== undefined && n < f.min) errors.push(verr(f.name, 'min', { n: f.min }));
                    if (f.max !== null && f.max !== undefined && n > f.max) errors.push(verr(f.name, 'max', { n: f.max }));
                }
            } else if (f.type === 'email') {
                // `multiple` email inputs take a comma-separated list
                const parts = f.multiple ? s.split(',').map(x => x.trim()) : [s];
                if (!parts.every(x => /^[^\s@]+@[^\s@]+$/.test(x))) errors.push(verr(f.name, 'email'));
            } else if (f.type === 'date') {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) errors.push(verr(f.name, 'date'));
            } else if (f.type === 'enum' && Array.isArray(f.options) && f.options.length) {
                if (!f.options.includes(s)) errors.push(verr(f.name, 'choice', { options: f.options }));
            }
            if (f.pattern && !(f.patternSkipped || NESTED_QUANTIFIER_RE.test(f.pattern))) {
                if (s.length > MAX_PATTERN_INPUT) { errors.push(verr(f.name, 'invalid', { why: 'tooLong', n: MAX_PATTERN_INPUT })); return; }
                let re = null;
                try { re = new RegExp('^(?:' + f.pattern + ')$'); } catch (e) { /* invalid pattern: ignore */ }
                if (re && !re.test(s)) errors.push(verr(f.name, 'pattern'));
            }
        };

        const validateRecordErrors = (schema, data) => {
            const errors = [];
            for (const f of (schema && schema.fields) || []) {
                if (f.name === 'id') continue;
                const v = getPath(data, f.name);
                // A whitespace-only number counts as empty (it is omitted when stored)
                const items = submittedItems(v).filter(x => !(NUMERIC.has(f.type) && typeof x === 'string' && x.trim() === ''));
                if (!items.length) {
                    // Required checkboxes are only enforced when the schema opts in (strictRequired: a single checkbox of a write form)
                    if (f.required && (f.type !== 'checkbox' || f.strictRequired)) errors.push(verr(f.name, 'required'));
                    continue;
                }
                if (f.type !== 'object') {
                    // A scalar field takes one scalar; arrays only for multi-value controls (select[multiple], checkbox groups)
                    if (items.some(x => typeof x === 'object') || (Array.isArray(v) && !(f.multiple || f.group))) {
                        errors.push(verr(f.name, 'invalid', { why: 'single' }));
                        continue;
                    }
                }
                const before = errors.length;
                for (const item of items) {
                    // Newlines count as one character (like the browser's maxlength on a textarea)
                    checkValue(f, toText(item).replace(/\r\n/g, '\n'), errors);
                    if (errors.length > before) break;
                }
            }
            return errors;
        };

        /**
         * Validate a record against ALL write forms of one entity so that forms sharing an entity never reject each
         * other's legitimate submissions (the loosest declaration wins):
         *  - a field is required only if every form contains it and marks it required;
         *  - any other constraint rejects a value only if it is violated in every form that declares the field;
         *  - fields declared by no form are not validated.
         * @param {Array<{fields: Map<string, object>}>} forms write forms of one entity (from scanWriteForms)
         * @param {object} data unflattened record
         * @param {{partial?: boolean, listed?: Set<string>}} [opts] partial: only submitted fields and `listed` ones (data-t-fields) are checked
         * @returns {Array<{field: string, code: string, params: object}>} structured errors in field order (empty = valid); [] when there are no write forms
         */
        const validateWriteFormsErrors = (forms, data, opts = {}) => {
            if (!forms || !forms.length) return [];
            const names = new Set();
            for (const f of forms) for (const n of f.fields.keys()) names.add(n);
            const errors = [];
            for (const name of names) {
                // Partial update (PUT): a field that is neither submitted nor listed in data-t-fields keeps its stored value, so it is not checked
                if (opts.partial && getPath(data, name) === undefined && !(opts.listed && opts.listed.has(name))) continue;
                const declaring = forms.filter(f => f.fields.has(name));
                // Fast path: when the first declaring form accepts the value, the loosest-wins result is "accepted"
                // whatever the other forms say, so skip validating against all of them.
                const probe = validateRecordErrors({ fields: [declaring[0].fields.get(name)] }, data);
                if (!probe.length) continue;
                const perForm = declaring.map(f => validateRecordErrors({ fields: [f.fields.get(name)] }, data));
                const empty = submittedItems(getPath(data, name)).length === 0;
                // An empty value is only an error when every form requires it (a form without the field never does)
                if (empty && declaring.length < forms.length) continue;
                if (perForm.every(e => e.length)) errors.push(...perForm[0]);
            }
            return errors;
        };

        // ---- Value typing (Issue #52) ----
        // Form values arrive as strings. Typing them by the declaring controls keeps `_sort`, comparisons and `data-t-if`
        // consistent with JSON seeds: number/range -> number, a single checkbox -> boolean, checkbox group / select[multiple]
        // -> array of strings. A field is typed only when every form declaring it agrees on the kind.

        const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
        // Integers beyond this lose precision as a JS number: refuse them instead of silently rounding
        const tooLarge = (n) => Number.isInteger(n) && Math.abs(n) > Number.MAX_SAFE_INTEGER;

        const kindOf = (f) => {
            if (NUMERIC.has(f.type)) return 'number';
            if (f.type === 'checkbox' || f.type === 'boolean') return f.group ? 'multi' : 'checkbox';
            if (f.type === 'enum' && f.multiple) return 'multi';
            if (f.type === 'unknown' || f.type === 'object') return null;
            return 'text';
        };

        /**
         * @param {Array<{fields: Map<string, object>}>} forms the write forms of one entity
         * @returns {Map<string, {kind: ('number'|'checkbox'|'multi'|'text'|null), absentFalse: boolean, required: boolean,
         *   values: string[], allowNumber: boolean}>} one entry per declared field (`id` excepted); kind is null when the forms
         *   disagree. absentFalse: a checkbox that every form contains. required: a checkbox every form requires. values: the
         *   declared `value` attributes of a checkbox. allowNumber: radio/select/hidden fields may carry JSON numbers (ids).
         */
        const buildTypePlan = (forms) => {
            const plan = new Map();
            if (!forms || !forms.length) return plan;
            const names = new Set();
            for (const f of forms) for (const n of f.fields.keys()) names.add(n);
            for (const name of names) {
                // Never plan (so never read or write) a path through a prototype-polluting segment
                if (name === 'id' || name.split('.').some(p => PROTO_KEYS.has(p))) continue;
                const declaring = forms.filter(f => f.fields.has(name));
                const kinds = new Set(declaring.map(f => kindOf(f.fields.get(name))));
                const kind = kinds.size === 1 ? Array.from(kinds)[0] : null;
                const all = declaring.length === forms.length;
                const defs = declaring.map(f => f.fields.get(name));
                plan.set(name, {
                    kind,
                    absentFalse: kind === 'checkbox' && all,
                    required: kind === 'checkbox' && all && defs.every(d => d.strictRequired),
                    values: kind === 'checkbox' ? defs.map(d => d.checkValue).filter(v => v !== undefined) : [],
                    allowNumber: kind === 'text' && defs.every(d => d.type === 'enum' || d.type === 'hidden')
                });
            }
            return plan;
        };

        /**
         * Type violations of an unflattened record: a declared dotted child whose parent is not an object, and values that
         * cannot become the field's type. Run BEFORE the constraint validation (Number('0x10') would pass it).
         * @param {boolean} [opts.json] the body was JSON (booleans/numbers can occur; a form only submits strings)
         * @returns {string[]}
         */
        const typeErrorsStructured = (plan, data, opts = {}) => {
            const errors = new Map();
            const add = (e) => errors.set(e.field + '\0' + e.code + '\0' + ((e.params && e.params.why) || ''), e);
            for (const [name, { kind, required, values, allowNumber }] of plan) {
                if (name.indexOf('.') !== -1) {
                    const segs = name.split('.');
                    let cur = data;
                    for (let i = 0; i < segs.length - 1; i++) {
                        if (!hasOwn(cur, segs[i])) break;
                        const v = cur[segs[i]];
                        if (v === null || typeof v !== 'object' || (Array.isArray(v) && !isIndex(segs[i + 1]))) {
                            add(verr(segs.slice(0, i + 1).join('.'), 'invalid', { why: 'object' }));
                            break;
                        }
                        cur = v;
                    }
                }
                const v = getPath(data, name);
                if (v === undefined || v === null || !kind) continue;
                if (kind === 'number') {
                    const ok = typeof v === 'number' ? Number.isFinite(v)
                        : typeof v === 'string' && (v.trim() === '' || (NUMBER_RE.test(v.trim()) && Number.isFinite(Number(v))));
                    if (!ok) add(verr(name, 'number'));
                    else if (tooLarge(typeof v === 'number' ? v : Number(v.trim()))) add(verr(name, 'invalid', { why: 'tooLarge' }));
                } else if (kind === 'checkbox') {
                    if (opts.json) {
                        const low = typeof v === 'string' ? v.toLowerCase() : v;
                        const known = typeof v === 'boolean' || low === '' || low === 'true' || low === 'false' || low === 'on' || (typeof v === 'string' && values.includes(v));
                        if (!known) add(verr(name, 'invalid', { why: 'boolean' }));
                        // false means "not checked": it does not satisfy a required checkbox
                        else if (required && (low === false || low === 'false')) add(verr(name, 'required'));
                    }
                } else if (kind === 'multi') {
                    if (!(typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) add(verr(name, 'invalid', { why: 'strings' }));
                } else if (typeof v === 'boolean' || (typeof v === 'number' && !(allowNumber && Number.isFinite(v)))) {
                    add(verr(name, 'invalid', { why: 'string' }));
                }
            }
            return Array.from(errors.values());
        };

        const setPath = (obj, name, value) => {
            const segs = name.split('.');
            let cur = obj;
            // A list takes numbers only
            const fits = (part) => !Array.isArray(cur) || isIndex(part);
            for (let i = 0; i < segs.length - 1; i++) {
                if (!fits(segs[i])) return;
                if (!hasOwn(cur, segs[i])) cur[segs[i]] = isIndex(segs[i + 1]) ? [] : {};
                cur = cur[segs[i]];
                if (cur === null || typeof cur !== 'object') return;
            }
            if (fits(segs[segs.length - 1])) cur[segs[segs.length - 1]] = value;
        };
        const deletePath = (obj, name) => {
            const segs = name.split('.');
            let cur = obj;
            for (let i = 0; i < segs.length - 1; i++) {
                if (!hasOwn(cur, segs[i]) || cur[segs[i]] === null || typeof cur[segs[i]] !== 'object') return;
                cur = cur[segs[i]];
            }
            delete cur[segs[segs.length - 1]];
        };

        /**
         * Convert the values of a record (one that passed typeErrors and the validation) to the planned types, in place.
         * Number: numeric string -> number, empty -> omitted. Checkbox: a submitted form value is true (JSON: booleans kept,
         * "false" -> false, "true"/"on"/the declared value -> true, "" counts as absent), absent -> false where absentFalse. Multi: a single value becomes [value].
         */
        const coerceRecord = (plan, data, opts = {}) => {
            for (const [name, { kind, absentFalse: planAbsentFalse }] of plan) {
                // opts.partial (PUT): never infer false from absence; the caller applies data-t-fields itself
                const absentFalse = opts.partial ? false : planAbsentFalse;
                if (!kind || kind === 'text') continue;
                const v = getPath(data, name);
                if (kind === 'number') {
                    if (v === undefined) continue;
                    if (v === null || (typeof v === 'string' && v.trim() === '')) deletePath(data, name);
                    else if (typeof v === 'string') { const n = Number(v.trim()); setPath(data, name, n === 0 ? 0 : n); }
                } else if (kind === 'checkbox') {
                    if (v === undefined || v === null) { if (absentFalse) setPath(data, name, false); }
                    else if (!opts.json) setPath(data, name, true);
                    else if (v === '') { if (absentFalse) setPath(data, name, false); else deletePath(data, name); }
                    else if (typeof v === 'string') setPath(data, name, v.toLowerCase() !== 'false');
                } else if (kind === 'multi') {
                    if (typeof v === 'string') { if (v === '') deletePath(data, name); else setPath(data, name, [v]); }
                }
            }
            return data;
        };

        // Checks what was sent against the forms that write the data (the trust boundary: required, maxlength, min/max, pattern ...).
        // Returns { errors } (structured) or { body }: the record typed by the same forms (number, checkbox ...; Issue #52).
        // opts.json: see typeErrorsStructured. opts.listed (PUT, #123): only the submitted fields and these ones (data-t-fields) are
        // validated, and false is never inferred from absence. Then it also returns `removed` (submitted-but-empty fields that the
        // typing dropped) and `plan`.
        const checkWrite = (forms, body, { json = false, listed = null } = {}) => {
            const plan = buildTypePlan(forms);
            const errors = typeErrorsStructured(plan, body, { json });
            if (!errors.length) errors.push(...validateWriteFormsErrors(forms, body, listed ? { partial: true, listed: new Set(listed) } : {}));
            if (errors.length) return { errors };
            if (!listed) return { body: coerceRecord(plan, body, { json }) };
            const present = Array.from(plan.keys()).filter(n => getPath(body, n) !== undefined);
            const coerced = coerceRecord(plan, body, { json, partial: true });
            return { body: coerced, removed: present.filter(n => getPath(coerced, n) === undefined), plan };
        };

        // The message of each field with an error, and all of them as one text, in the order of the form.
        // ctx: { lang, labels, messages, order } of the form
        const errorTexts = (list, ctx) => {
            const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
            const errors = Object.create(null);
            const rank = (e) => { const i = ctx.order.indexOf(e.field); return i < 0 ? Infinity : i; };
            const ordered = list.map((e, i) => ({ e, i })).sort((a, b) => (rank(a.e) - rank(b.e)) || (a.i - b.i) || 0).map(x => x.e);
            for (const e of ordered) {
                if (e.field in errors) continue;
                errors[e.field] = own(ctx.messages, e.field) ? ctx.messages[e.field]
                    : validation(ctx.lang, e.code, own(ctx.labels, e.field) ? ctx.labels[e.field] : e.field, e.params);
            }
            return { errors: { ...errors }, summary: join(ctx.lang, Object.values(errors)) };
        };

        // The most a send may make lists grow, all of them together, and how deep its fields may be nested (a.b is 2 levels; a list or
        // an object in a value counts too). Beyond SQLite's 1000 levels a record could not be sorted or filtered any more.
        const MAX_LIST_GROWTH = 1000000;
        const MAX_DEPTH = 100;

        // Not recursive: the data may be nested as deep as the sender likes
        function isTooDeep(data) {
            const stack = Object.entries(data).map(([key, value]) => [value, key.split('.').length]);
            while (stack.length) {
                const [v, depth] = stack.pop();
                if (depth > MAX_DEPTH) return true;
                if (v !== null && typeof v === 'object') for (const child of Object.values(v)) stack.push([child, depth + 1]);
            }
            return false;
        }

        // Deep merge for partial updates: plain objects merge recursively, arrays and scalars are replaced. Returns a new object.
        const deepMerge = (base, patch) => {
            const out = { ...base };
            for (const [k, v] of Object.entries(patch || {})) {
                if (PROTO_KEYS.has(k)) continue;
                out[k] = (isRecord(v) && isRecord(out[k])) ? deepMerge(out[k], v) : v;
            }
            return out;
        };

        // For one send: whether `part` may be written into the container (a list takes numbers only: a name would be lost when it is
        // saved, and `length` would change the list). Throws numberTooLarge when all lists together would grow too much.
        const listGuard = () => {
            let growth = 0;
            return (container, part) => {
                if (!Array.isArray(container)) return true;
                if (!isIndex(part)) return false;
                growth += Math.max(0, Number(part) + 1 - container.length);
                if (growth > MAX_LIST_GROWTH) throw Object.assign(new Error('numberTooLarge'), { code: 'numberTooLarge' });
                return true;
            };
        };

        // Helper to unflatten dot-notation keys from form-urlencoded body
        // Keys with a __proto__/constructor/prototype segment are dropped (prototype pollution, #32)
        // Throws an Error with the code numberTooLarge or tooDeep (keys of messages.refusal) before anything large is made
        const unflatten = (data) => {
            if (isTooDeep(data)) throw Object.assign(new Error('tooDeep'), { code: 'tooDeep' });
            const result = {};
            const fits = listGuard();
            // The created / updated times are never taken from what is sent, at any depth (#122)
            for (const [key, value] of Object.entries(stripRecordMeta(data))) {
                // Engine-written fields (and any dotted / bracketed child of them) are never part of a record
                if (RESERVED_FIELDS.includes(key.split(/[.\[]/)[0])) continue;
                const parts = key.split('.');
                if (parts.some(p => PROTO_KEYS.has(p))) continue;
                let current = result;
                for (let i = 0; i < parts.length; i++) {
                    const part = parts[i];
                    if (!fits(current, part)) break;
                    if (i === parts.length - 1) {
                        current[part] = value;
                    } else {
                        if (!hasOwn(current, part) || !current[part]) {
                            const nextPart = parts[i + 1];
                            current[part] = isIndex(nextPart) ? [] : {};
                        }
                        // A scalar parent (meta=str&meta.isbn=x) stays and the child is dropped: the schema check then
                        // reports the non-object parent instead of this throwing a TypeError
                        if (typeof current[part] !== 'object') break;
                        current = current[part];
                    }
                }
            }
            return result;
        };

        // The pairs of a form ([name, value], in order) as the server reads them from the body (body-parser with qs), for local mode.
        // A name that qs would read in a surprising way (a mixed with a[b], a[][x], a[b].c ...) throws an Error with the code badName.
        const parsePairs = (pairs) => {
            const maxIndex = Math.max(100, pairs.length); // from here on qs makes an object of a list
            const bad = (name) => Object.assign(new Error('badName'), { code: 'badName', name });
            const newNode = () => ({ kind: '', children: new Map(), values: [] });
            const root = newNode();
            const nodes = new Map([[root, '']]); // in order, with the name that made each
            for (const [name, value] of pairs) {
                if (!name) continue;
                const m = name.includes('[') ? /^([^[\]]+)((?:\[[^[\]]*\])+)$/.exec(name) : [name, name, ''];
                if (!m) throw bad(name);
                const path = [m[1], ...Array.from(m[2].matchAll(/\[([^\]]*)\]/g), part => part[1])];
                if (path.length > 33 || path.slice(1, -1).includes('')) throw bad(name);
                if (path.some(key => PROTO_KEYS.has(key))) continue;
                let node = root;
                const become = (kind) => { if (node.kind && node.kind !== kind) throw bad(name); node.kind = kind; };
                for (const [i, key] of path.entries()) {
                    if (i && key === '') break;
                    become('keys');
                    if (!node.children.has(key)) { const child = newNode(); node.children.set(key, child); nodes.set(child, name); }
                    node = node.children.get(key);
                }
                become(path.length > 1 && path[path.length - 1] === '' ? 'list' : 'value');
                node.values.push(value);
            }
            const build = (node) => {
                if (node.kind === 'list') return node.values;
                if (node.kind === 'value') return node.values.length > 1 ? node.values : node.values[0];
                const entries = Array.from(node.children);
                const numbers = node === root ? [] : entries.filter(([key]) => isIndex(key));
                if (!numbers.length) return Object.fromEntries(entries.map(([key, child]) => [key, build(child)]));
                if (numbers.length < entries.length || numbers.some(([key]) => Number(key) >= maxIndex)) throw bad(nodes.get(node));
                return numbers.sort((a, b) => a[0] - b[0]).map(([, child]) => build(child));
            };
            return build(root);
        };
        // The limits of the server for a form (bodyLimit, and the number of fields)
        const isTooLarge = (pairs, isMultipart) => pairs.length > 1000 || (isMultipart
            ? pairs.reduce((n, pair) => n + new TextEncoder().encode(pair.join('')).length, 0) : new URLSearchParams(pairs).toString().length) > 102400;

        // A path with the query parameters `names` taken out and `added` put at the end of the query (a #fragment stays last)
        const withQuery = (base, names, added) => {
            const hashIdx = base.indexOf('#');
            let url = hashIdx >= 0 ? base.slice(0, hashIdx) : base;
            for (const name of names) url = url.replace(new RegExp('([?&])' + name + '=[^&]*&?'), '$1').replace(/[?&]$/, '');
            if (added) url += (url.includes('?') ? '&' : '?') + added;
            return url + (hashIdx >= 0 ? base.slice(hashIdx) : '');
        };
        const errorQuery = (text) => 'error=' + encodeURIComponent(Array.from(String(text)).slice(0, 300).join(''));

        // The names in the data-t-fields of an update (see addFieldLists)
        const listedFields = (marker) => {
            const listed = [];
            for (const raw of typeof marker === 'string' ? marker.split(',') : []) {
                const n = raw.trim();
                if (FIELD_NAME_RE.test(n) && !isRecordMeta(n) && !n.split('.').some(p => PROTO_KEYS.has(p)) && !listed.includes(n)) listed.push(n);
            }
            return listed;
        };

        // The rest of an update, done to the merged record: the fields that were sent empty (removed), and the listed ones that were not
        // sent (an unchecked checkbox is false, any other field goes away). checked: what checkWrite() returned
        const applyListed = (merged, { body, removed = [], plan }, listed) => {
            for (const n of removed) deletePath(merged, n);
            for (const n of listed) {
                if (getPath(body, n) !== undefined || removed.includes(n)) continue;
                const p = plan && plan.get(n);
                if (p && p.kind === 'checkbox') setPath(merged, n, false);
                else deletePath(merged, n);
            }
        };

        return {
            FIELD_NAME_RE, RESERVED_FIELDS, REFUSALS, isReserved, isIndex, getPath, setPath, deletePath, lang, validation,
            join, baseField, mergeField, fieldFromControl, staticOptions, controlLabel, readFields, validateRecordErrors,
            validateWriteFormsErrors, buildTypePlan, typeErrorsStructured, coerceRecord, checkWrite, errorTexts, deepMerge,
            listGuard, unflatten, parsePairs, isTooLarge, withQuery, errorQuery, listedFields, applyListed
        };
    })();

    // --- The data file of a form saved in local mode (#56, docs/ja/local-mode.md "フォームの保存") ---
    // Only the characters of the changed record are replaced: the other records, their order, the indentation and the line breaks stay
    // as they were written, with the numbers that JavaScript cannot hold. What cannot be saved throws an Error with a code.
    const localData = (() => {
        const refusal = (code, more) => Object.assign(new Error(code), { code, ...more });
        const idOf = (o) => hasOwn(o, 'id') && o.id !== null && o.id !== '' ? o.id : undefined;

        // The text of a file that is not empty and has an encoding that the server reads too
        const decode = (bytes) => {
            if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) throw refusal('encoding');
            let text;
            try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { throw refusal('encoding'); }
            if (!text.trim()) throw refusal('empty');
            return text;
        };

        // { text, isList, records, spans }: spans are the [start, end) of each record in the text
        const read = (text) => {
            let data;
            try { data = JSON.parse(text); } catch (e) { throw refusal('json'); }
            const isList = Array.isArray(data), records = isList ? data : [data];
            if (!records.every(isRecord)) throw refusal('shape');
            const spans = [], top = isList ? 1 : 0;
            for (let i = 0, depth = 0, start = 0; i < text.length; i++) {
                const c = text[i];
                if (c === '"') { while (text[++i] !== '"') if (text[i] === '\\') i++; }
                else if (c === '{' || c === '[') { if (depth++ === top) start = i; }
                else if (c === '}' || c === ']') { if (--depth === top) spans.push([start, i + 1]); }
            }
            if (spans.length !== records.length) throw refusal('writeFailed');
            return { text, isList, records, spans };
        };

        // Whether a record would change by being written again: a number beyond JavaScript's, or a field that is there twice
        const isLossy = (text, record) => {
            // The digits without the zeros around them, and the exponent
            const plain = (number) => {
                const m = /^-?(\d+)(?:\.(\d+))?(?:e([-+]?\d+))?$/i.exec(number);
                const digits = m && (m[1] + (m[2] || '')).replace(/^0+/, ''), kept = digits && digits.replace(/0+$/, '');
                return m && (kept ? `${number[0] === '-' ? '-' : ''}${kept}e${Number(m[3] || 0) - (m[2] || '').length + digits.length - kept.length}` : '0');
            };
            let fields = 0;
            for (const [token] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[-+.\deE]*|:/g)) {
                if (token === ':') fields++;
                else if (token[0] !== '"' && plain(token) !== plain(String(Number(token)))) return true;
            }
            const count = (v) => v && typeof v === 'object' ? Object.values(v).reduce((n, child) => n + count(child), Array.isArray(v) ? 0 : Object.keys(v).length) : 0;
            return count(record) !== fields;
        };

        const lineBreakOf = (text) => text.includes('\r\n') ? '\r\n' : '\n';
        // A record written the way another one is: on one line, or with the same indentation
        const textLike = (record, like, lineBreak) => {
            if (like.includes('\n')) {
                const outer = (/\n([ \t]*)\}$/.exec(like) || ['', ''])[1], inner = (/^\{\s*\n([ \t]*)/.exec(like) || ['', ''])[1];
                const step = inner.length > outer.length && inner.startsWith(outer) ? inner.slice(outer.length) : '  ';
                return JSON.stringify(record, null, step).replace(/\n/g, lineBreak + outer);
            }
            if (!/^\{\s*"[^"\\]*(?:\\.[^"\\]*)*"\s*:\s/.test(like)) return JSON.stringify(record);
            const edge = /^\{\s/.test(like) ? ' ' : ''; // (a line break in the text below is never part of a value)
            return JSON.stringify(record, null, 1).replace(/([{[])\n\s*/g, '$1' + edge).replace(/\n\s*(?=[}\]])/g, edge).replace(/\n\s*/g, ' ');
        };

        // The text with the record at `index` replaced, or with a new one at the end (index -1)
        const withRecord = (doc, index, record) => {
            const { text, spans } = doc, lineBreak = lineBreakOf(text);
            const texts = spans.map(([start, end]) => text.slice(start, end));
            let out;
            if (index >= 0) {
                texts[index] = textLike(record, texts[index], lineBreak);
                out = text.slice(0, spans[index][0]) + texts[index] + text.slice(spans[index][1]);
            } else if (spans.length) {
                const last = spans[spans.length - 1], before = spans[spans.length - 2];
                const gap = before ? text.slice(before[1], last[0]).replace(',', '') : text.slice(text.indexOf('[') + 1, last[0]);
                texts.push(textLike(record, texts[texts.length - 1], lineBreak));
                out = text.slice(0, last[1]) + ',' + gap + texts[texts.length - 1] + text.slice(last[1]);
            } else {
                texts.push(JSON.stringify(record, null, 2).replace(/\n/g, lineBreak + '  '));
                out = text.slice(0, text.indexOf('[') + 1) + lineBreak + '  ' + texts[0] + lineBreak + text.slice(text.lastIndexOf(']'));
            }
            return checked(out, doc, texts, index >= 0 ? index : texts.length - 1, record);
        };
        const withoutRecords = (doc, gone) => {
            const { text, spans } = doc;
            const kept = spans.map((_, i) => i).filter(i => !gone.has(i));
            if (!kept.length) return checked(text.slice(0, text.indexOf('[')) + '[]' + text.slice(text.lastIndexOf(']') + 1), doc, []);
            // Up to the first record that stays, then each one with the comma before it
            let out = text.slice(0, spans[0][0]) + text.slice(...spans[kept[0]]);
            for (const i of kept.slice(1)) out += text.slice(spans[i - 1][1], spans[i][1]);
            return checked(out + text.slice(spans[spans.length - 1][1]), doc, kept.map(i => text.slice(...spans[i])));
        };
        // The new text, read once more before it may be written: it has to hold these records and nothing else
        const checked = (out, doc, texts, index, record) => {
            const next = read(out);
            const isRight = next.isList === doc.isList && next.spans.length === texts.length && next.spans.every(([start, end], i) => out.slice(start, end) === texts[i]);
            if (!isRight || (record && JSON.stringify(next.records[index]) !== JSON.stringify(record))) throw refusal('writeFailed');
            return out;
        };

        // What a send asks for, checked as far as that is possible without the file.
        // kind: POST, PUT or DELETE; query: the conditions in the action; body: what parsePairs() gave; form: what readFields() gave;
        // fileNames: Set of the names of its file controls
        const prepare = ({ kind, query, body, form, fileNames, isNotify, timeZone }) => {
            if (kind === 'DELETE') {
                if (hasSearchKey(query)) throw refusal('deleteSearch');
                const reserved = ['_limit', '_offset', '_sort', '_order', '_fields'];
                const conditions = expandDateFilters(Object.fromEntries(Object.entries(query).filter(([key]) => !reserved.includes(key))), timeZone);
                if (!Object.keys(conditions).length) throw refusal('deleteNoFilter');
                return { kind, conditions };
            }
            const record = forms.unflatten(body), bodyId = idOf(record), queryId = idOf(query);
            if (bodyId !== undefined && typeof bodyId !== 'string') throw refusal('badId');
            // A file field is never rewritten from the list: the stored one stays
            const listed = kind === 'PUT' ? forms.listedFields(body['data-t-fields']).filter(n => n.split('.')[0] !== 'id' && !fileNames.has(n)) : null;
            const result = forms.checkWrite([form], record, { listed });
            if (result.errors) throw refusal('invalid', { errors: result.errors.map(e => fileNames.has(e.field) && e.code === 'required' ? { ...e, code: 'fileRequired' } : e) });
            return { kind, bodyId, queryId, result, listed, isNotify };
        };

        // The new text of the file (text null: there is none yet) after a prepared send, or null when nothing changes
        const change = (text, { kind, conditions, bodyId, queryId, result, listed, isNotify }, now) => {
            const doc = text === null ? null : read(text);
            const records = doc ? doc.records : [], isList = !doc || doc.isList;
            const isAt = (id) => (r) => idOf(r) !== undefined && String(r.id) === id;
            // The place of the record with an id, -1 without one
            const find = (id) => {
                if (records.filter(isAt(id)).length > 1) throw refusal('duplicateInFile');
                return records.findIndex(isAt(id));
            };
            if (!isList && kind !== 'PUT') throw refusal('oneRecord');
            if (kind === 'DELETE') {
                if (hasOwn(conditions, 'id') && (isBlankIdFilter(conditions.id) || find(conditions.id) < 0)) return null;
                const meets = Object.entries(conditions).map(([key, value]) => {
                    const m = /^(.+):(ne|gt|gte|lt|lte)$/.exec(key);
                    return (r) => matchCondition(r, m ? m[1] : key, m ? m[2] : undefined, String(value), false);
                });
                const gone = new Set(records.flatMap((r, i) => meets.every(meet => meet(r)) ? [i] : []));
                return gone.size ? withoutRecords(doc, gone) : null;
            }
            const { id: sent, ...body } = result.body; // the id is never written from here
            let id = bodyId, index = -1, existing = {};
            if (kind === 'POST') {
                if ([bodyId, queryId].some(x => x !== undefined && records.some(isAt(x)))) throw refusal('duplicateId');
                while (id === undefined || records.some(isAt(id))) id = newId();
                if (isNotify) body.received_at = now;
            } else {
                id = queryId !== undefined ? queryId : bodyId;
                if (isList) index = id === undefined ? -1 : find(id);
                // One-record data without an id is updated whatever id is sent, or none
                else if (idOf(records[0]) !== undefined ? isAt(id)(records[0]) : Object.keys(records[0]).some(k => k !== 'id' && !RECORD_META.includes(k))) index = 0;
                if (index < 0 && id === undefined) throw refusal('putNoId');
                if (index < 0 && !isList) throw refusal('oneRecord');
                if (index >= 0) existing = records[index];
            }
            let record = body;
            if (kind === 'PUT') {
                record = forms.deepMerge(JSON.parse(JSON.stringify(existing)), body);
                forms.applyListed(record, result, listed);
                // Who made the record is never changed by what is sent
                if (hasOwn(existing, '_created_by')) record._created_by = existing._created_by;
            }
            if (index < 0) {
                record = { id, ...stampCreate(record, now) };
                return doc ? withRecord(doc, -1, record) : JSON.stringify([record], null, 2) + '\n';
            }
            if (sameContent(existing, record)) return null;
            if (isLossy(doc.text.slice(...doc.spans[index]), existing)) throw refusal('lossy');
            return withRecord(doc, index, stampUpdate(existing, record, now));
        };

        return { refusal, decode, prepare, change };
    })();

    return {
        codeOf, _codeNames: codeNames, Engine, resolveValue, resolveSourceHref, expandAutoBind, _hydrated: { text: hydratedText, attrs: hydratedAttrs }, getNestedValue, preloadSources, parseSsrState, mock, isTruthy, isSafeIncludePath, dotNameAt, isMockData, isPublicPath, literalFolder, mayInclude, mayIncludeUrl, resolvePathHandle, readFileContent, evaluateCondition, evaluateExpression, filterLocalData,
        toText, RECORD_META, DATE_META, isRecordMeta, stripRecordMeta, sameContent, stampCreate, stampUpdate, sysTime, dateCondition, expandDateFilters,
        sourceFilters, matchCondition, searchOf, matchSearch, hasSearchKey, judgeSources,
        get rootHandle() { return rootHandle; },
        set rootHandle(val) { rootHandle = val; },
        relationNotices, forms, newId, localData,
        // For Studio's check of the HTML (#130)
        scanPlaceholders, parsePipes, hasNestedPlaceholder, isArithmeticExpression, tokenizeArithmetic, normalizeIncludePath, pipeNames: [...Object.keys(pipes), ...HTML_PIPES],
        navigate: (typeof window !== 'undefined' ? (path, push = true) => window.Bracify.navigate(path, push) : () => { })
    };
};

const BracifyLib = factory();
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.Bracify = BracifyLib;
    if (!window._sys) {
        try {
            const url = new URL(window.location.href);
            window._sys = { query: Object.fromEntries(url.searchParams), params: {} };
        } catch (e) { window._sys = { query: {}, params: {} }; }
    }

    // Where the opened page is: the host and the decoded path of its file, kept because the SPA may change the location. And the same
    // path of the selected folder (null: not known), which tells whether the page belongs to it (#56).
    const openedPath = (({ host = '', pathname = '' } = {}) => [host, ...pathname.split('/').filter(Boolean)
        .map(s => { try { return decodeURIComponent(s).normalize('NFC'); } catch (e) { return s; } })].join('/'))(window.location);
    let rootPath = null;
    const isFileIn = async (handle, path) => { const h = await BracifyLib.resolvePathHandle(handle, path); return !!h && h.kind === 'file'; };
    // A handle does not tell its path: it is where a folder of the same name stands on the way to the page and holds the page
    async function findRootPath(handle) {
        const segs = openedPath.split('/');
        for (let i = 1; i < segs.length - 1; i++) {
            if (segs[i] === String(handle.name).normalize('NFC') && await isFileIn(handle, segs.slice(i + 1).join('/'))) return segs.slice(0, i + 1).join('/');
        }
        return null;
    }

    BracifyLib.requestRootAccess = async function () {
        try {
            const handle = await window.showDirectoryPicker({
                mode: 'read', // writing is asked for when a form is saved (#56)
                id: 'bracify-project-root' // Browser will remember the last used directory for this ID
            });
            rootPath = null; // never the path of the folder before with the new one
            BracifyLib.rootHandle = handle;
            rootPath = await findRootPath(handle);
            return handle;
        } catch (e) {
            console.error('[Bracify] Access denied or failed:', e);
            return null;
        }
    };

    // Fills _sys.now / _sys.today / _sys.__timeZone (#122): the values the server rendered the page with, else (local mode, a
    // static build) those of this device's clock in the site's time zone. That one is read from the settings of the opened
    // folder; without it, the browser's is used.
    const TIME_KEYS = ['now', 'today', '__timeZone'];
    let deviceTime = false; // the values are this device's: worked out again for every render
    async function ensureSysTime() {
        const sys = window._sys || (window._sys = { query: {}, params: {} });
        const complete = (s) => !!(s && s.today && s.__timeZone);
        if (deviceTime) for (const k of TIME_KEYS) delete sys[k];
        if (!complete(sys)) {
            const st = BracifyLib.parseSsrState(document);
            if (st && complete(st.sys)) for (const k of TIME_KEYS) { if (st.sys[k]) sys[k] = st.sys[k]; }
        }
        deviceTime = !complete(sys);
        if (deviceTime) {
            let timeZone;
            if (BracifyLib.rootHandle) {
                try {
                    const h = await BracifyLib.resolvePathHandle(BracifyLib.rootHandle, '_sys/settings.json');
                    const saved = JSON.parse(await BracifyLib.readFileContent(h));
                    if (saved && typeof saved.timeZone === 'string') timeZone = saved.timeZone;
                } catch (e) { /* no settings, or not readable */ }
            }
            Object.assign(sys, BracifyLib.sysTime(new Date(), timeZone));
        } else if (!sys.now) sys.now = new Date().toISOString();
    }

    // The URL a path stands for on this page, or null when it cannot be resolved
    const resolveUrl = (path) => { try { return new URL(path, document.baseURI); } catch (e) { return null; } };
    // Pages and parts are loaded only from this site's own origin (#127)
    const isSameOrigin = (url) => !!url && url.protocol === location.protocol && url.host === location.host;

    let rendering = 0; // a form is not saved while the page is being made (#56)
    async function initializeBracify(initOptions) {
        rendering++;
        try { return await renderPage(initOptions); } finally {
            rendering--;
            rememberPasswords();
        }
    }

    // Returns true when an error page was shown in place of the page, with its scripts already run (local mode, #127)
    async function renderPage(initOptions = {}) {
        // navigate() re-creates every script of the swapped-in body itself (hydrateScripts); the initial load only
        // re-creates the scripts the engine inserted (includes/slots), since the page's own ones already ran at parse.
        // opened (navigate() only): { path, isErrorPage, isStale } of the page shown.
        const { skipScriptHydration, opened, ...processOptions } = initOptions;
        const existingScripts = skipScriptHydration ? null : new Set(document.querySelectorAll('body script'));
        // data-t-required is judged here only with a connected folder; the server and the build judge it themselves (#127)
        const sources = BracifyLib.rootHandle && !(opened && opened.isErrorPage) ? [] : undefined;
        const generation = navGeneration;
        const isStale = opened ? opened.isStale : () => generation !== navGeneration;
        await ensureSysTime();
        const headSources = [];
        BracifyLib._codeNames.clear();
        const data = await BracifyLib.preloadSources(sources, headSources);
        if (sources && await showMissingPage(sources, opened, isStale)) return true;
        const options = {
            includeResolver: async (path, folder) => {
                if (!BracifyLib.isSafeIncludePath(path) || !BracifyLib.mayIncludeUrl(path, folder)) {
                    console.warn('[Bracify] Blocked unsafe include path:', path);
                    return null;
                }
                // Try FS Access if available
                if (BracifyLib.rootHandle) {
                    const cleanPath = path.startsWith('/') ? path.substring(1) : path;
                    const h = await BracifyLib.resolvePathHandle(BracifyLib.rootHandle, cleanPath);
                    const content = await BracifyLib.readFileContent(h);
                    if (content !== null) return content;
                }
                // Fallback to fetch
                try {
                    const blocked = () => { console.warn('[Bracify] Blocked include from another origin:', path); return null; };
                    if (!isSameOrigin(resolveUrl(path))) return blocked();
                    const res = await fetch(path);
                    if (res.url && !isSameOrigin(resolveUrl(res.url))) return blocked();
                    if (res.ok) return await res.text();
                } catch (e) { }
                return null;
            }
        };

        // Enable console logging for hydration debugging
        options.logger = console.log;

        // Local mode only: there the author is the one who looks (#57)
        if (BracifyLib.rootHandle || location.protocol === 'file:') {
            options.notice = BracifyLib.relationNotices((line, isNote) => isNote ? console.info(line) : console.warn(line));
        }

        const engine = new BracifyLib.Engine(options);
        const pageData = { ...data, _sys: window._sys };
        headSources.forEach(source => engine.addSource(pageData, ...source));
        await engine.processElement(document.body, pageData, { requireScope: true, sources, ...processOptions });
        if (sources && await showMissingPage(sources, opened, isStale)) return true;
        // The restored values were applied once (#120): drop them so nothing can re-apply them over later edits
        if (window._sys && window._sys.__flash) delete window._sys.__flash;

        // Final unescape
        unescapeNodes(document.body);
        // SSR also binds <head> (title, meta, link) with escaped data values; the client never re-binds it, only unescapes.
        if (document.head) unescapeNodes(document.head);

        // innerHTML-inserted scripts never execute: run those that were not part of the loaded document
        if (existingScripts) {
            await hydrateScripts(Array.from(document.querySelectorAll('body script')).filter(s => !existingScripts.has(s)));
        }

        ensureDisconnectButton();
        showCodeNote();
        return false;
    }

    // Reverses escapeBound() and template-author \{ \} \\ escapes in a single pass (never re-run on the same DOM).
    const UNESC = /\\([\\{}])/g;
    const hydrated = BracifyLib._hydrated;
    function unescapeNodes(node) {
        if (node.nodeType === 3) { // Text node
            if (node.parentNode && /^(style|script)$/i.test(node.parentNode.tagName)) return;
            if (hydrated.text.has(node)) return; // already unescaped by an earlier pass: never unescape twice
            if (node.nodeValue.indexOf('\\') !== -1) {
                const v = node.nodeValue.replace(UNESC, '$1');
                if (v !== node.nodeValue) { node.nodeValue = v; hydrated.text.add(node); }
            }
        } else if (node.nodeType === 1) { // Element node
            let done = hydrated.attrs.get(node);
            for (const attr of Array.from(node.attributes)) {
                if (attr.name.startsWith('on')) continue;
                if (done && done.has(attr.name)) continue;
                if (attr.value.indexOf('\\') !== -1) {
                    const v = attr.value.replace(UNESC, '$1');
                    if (v !== attr.value) {
                        node.setAttribute(attr.name, v);
                        if (!done) { done = new Set(); hydrated.attrs.set(node, done); }
                        done.add(attr.name);
                    }
                }
            }
            if (['SCRIPT', 'STYLE'].includes(node.tagName)) return;
            for (const child of Array.from(node.childNodes)) unescapeNodes(child);
        }
    }
    BracifyLib.initializeBracify = initializeBracify;

    // --- Persistence for Local Folder Access ---
    /*
     * We use IndexedDB to store the directory handle so the user doesn't have to
     * re-select the folder on every reload.
     */
    async function saveHandle(handle, path) {
        if (typeof window === 'undefined' || !window.indexedDB) return;
        return new Promise((resolve) => {
            const request = window.indexedDB.open('BracifyDB', 2);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('handles')) {
                    db.createObjectStore('handles');
                }
            };
            request.onsuccess = (e) => {
                const db = e.target.result;
                const tx = db.transaction(['handles'], 'readwrite');
                tx.objectStore('handles').put(handle, 'root');
                // With the handle: a project with an older bracify.js changes only `root`
                tx.objectStore('handles').put({ handle, path }, 'rootPath');
                resolve();
            };
            request.onerror = () => resolve();
        });
    }

    // { handle, known }: known is what was saved as rootPath
    async function loadHandle() {
        if (typeof window === 'undefined' || !window.indexedDB) return {};
        return new Promise((resolve) => {
            const request = window.indexedDB.open('BracifyDB', 2);
            request.onerror = () => resolve({});
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
            };
            request.onsuccess = (e) => {
                const db = e.target.result;
                try {
                    const tx = db.transaction(['handles'], 'readonly');
                    const req = tx.objectStore('handles').get('root');
                    const path = tx.objectStore('handles').get('rootPath'); // (answered after the first one)
                    path.onsuccess = () => resolve({ handle: req.result, known: path.result });
                    path.onerror = () => resolve({ handle: req.result });
                } catch (err) {
                    resolve({});
                }
            };
        });
    }

    async function deleteHandle() {
        if (typeof window === 'undefined' || !window.indexedDB) return;
        return new Promise((resolve) => {
            const request = window.indexedDB.open('BracifyDB', 2);
            request.onerror = () => resolve();
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
            };
            request.onsuccess = (e) => {
                try {
                    const db = e.target.result;
                    const tx = db.transaction(['handles'], 'readwrite');
                    tx.objectStore('handles').delete('root');
                    tx.objectStore('handles').delete('rootPath');
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => resolve();
                    tx.onabort = () => resolve();
                } catch (err) {
                    resolve();
                }
            };
        });
    }

    /**
     * Discards the cached project folder handle (IndexedDB + memory) and
     * shows the folder selection overlay again.
     */
    let resetGeneration = 0; // bumped on reset so a pending restore can abort
    BracifyLib.resetRootAccess = async function () {
        resetGeneration++;
        await deleteHandle();
        BracifyLib.rootHandle = rootPath = null;
        const btn = document.getElementById('bracify-disconnect-btn');
        if (btn) btn.remove();
        const old = document.getElementById('bracify-init-overlay');
        if (old) old.remove();
        showInitOverlay();
    };

    // At the end of a page of local mode that reads a data source which is code (#109)
    function showCodeNote() {
        const old = document.getElementById('bracify-code-note');
        if (old) old.remove();
        const names = Array.from(BracifyLib._codeNames);
        if (!names.length) return;
        const note = document.createElement('p');
        note.id = 'bracify-code-note';
        note.setAttribute('role', 'note');
        note.style.cssText = 'margin:16px;padding:12px 16px;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1d1d1f;background:#fffbe6;border:1px solid #d48806;border-radius:8px;overflow-wrap:anywhere;';
        note.textContent = saveText('sourceNote', { names: names.join(', ') });
        document.body.appendChild(note);
    }

    // Small "Disconnect Folder" button (local file:// mode with a connected folder only)
    function ensureDisconnectButton() {
        if (location.protocol !== 'file:' || !BracifyLib.rootHandle) return;
        if (document.getElementById('bracify-disconnect-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'bracify-disconnect-btn';
        btn.type = 'button';
        btn.textContent = 'Disconnect Folder';
        btn.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:999998;padding:4px 10px;' +
            'font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#86868b;' +
            'background:rgba(255,255,255,0.85);border:1px solid rgba(0,0,0,0.1);border-radius:12px;cursor:pointer;opacity:0.6;';
        btn.onclick = () => BracifyLib.resetRootAccess();
        document.body.appendChild(btn);
    }

    async function verifyPermission(handle) {
        if (!handle) return false;
        const opts = { mode: 'read' };
        if ((await handle.queryPermission(opts)) === 'granted') return true;
        if ((await handle.requestPermission(opts)) === 'granted') return true;
        return false;
    }

    // --- Overlay UI ---
    function showInitOverlay(reason = 'init') {
        // Detect support for File System Access API
        const isSupported = (typeof window !== 'undefined' && !!window.showDirectoryPicker);

        const style = document.createElement('style');
        style.id = 'bracify-init-style';
        style.innerHTML = `
            #bracify-init-overlay {
                position: fixed; top: 0; left: 0; width: 100%; height: 100%;
                background: rgba(255,255,255,0.7); backdrop-filter: blur(10px);
                display: flex; align-items: center; justify-content: center; z-index: 999999;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            }
            .bracify-modal {
                background: white; padding: 40px; border-radius: 20px; width: 100%; max-width: 400px;
                text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,0.15); border: 1px solid rgba(0,0,0,0.05);
            }
            .bracify-modal h2 { margin-top: 0; color: #1d1d1f; font-size: 24px; font-weight: 600; letter-spacing: -0.5px; }
            .bracify-modal p { color: #424245; line-height: 1.5; margin: 15px 0 30px; font-size: 15px; }
            .bracify-btn-primary {
                background: #0071e3; color: white; border: none; padding: 14px 24px;
                border-radius: 10px; font-weight: 600; cursor: pointer; font-size: 16px;
                transition: all 0.2s ease; width: 100%;
            }
            .bracify-btn-primary:hover { background: #0077ed; transform: translateY(-1px); }
            .bracify-btn-secondary {
                background: transparent; color: #86868b; border: none; margin-top: 18px;
                cursor: pointer; font-size: 14px; font-weight: 500;
            }
            .bracify-btn-secondary:hover { color: #1d1d1f; text-decoration: underline; }
            .bracify-status-tag { 
                display: inline-block; padding: 4px 12px; border-radius: 20px; font-size: 12px; font-weight: 700;
                margin-bottom: 20px; text-transform: uppercase;
            }
            .status-unsupported { background: #fff1f0; color: #ff4d4f; }
            .status-warning { background: #fffbe6; color: #faad14; }
        `;
        if (!document.getElementById('bracify-init-style')) document.head.appendChild(style);

        const overlay = document.createElement('div');
        overlay.id = 'bracify-init-overlay';

        let content = '';
        if (!isSupported) {
            content = `
                <div class="bracify-modal">
                    <span class="bracify-status-tag status-unsupported">Unsupported Browser</span>
                    <h2>Action Required</h2>
                    <p>Your browser doesn't support <b>Direct Folder Editing</b>. To use Live Preview & Build-free Mode, please use <b>Chrome</b>, <b>Edge</b>, or <b>Opera</b>.</p>
                    <button class="bracify-btn-primary" id="bracify-btn-skip">Continue with limited features</button>
                    <p style="font-size: 12px; color: #86868b; margin-top: 20px;">Or deploy to a server to use standard features.</p>
                </div>
            `;
        } else if (reason === 'denied') {
            content = `
                <div class="bracify-modal">
                    <span class="bracify-status-tag status-warning">Access Required</span>
                    <h2>Permission Denied</h2>
                    <p>Bracify needs access to your project folder to read files directly. Please try again to enable <b>True Zero Server Mode</b>.</p>
                    <button class="bracify-btn-primary" id="bracify-btn-choose">Grant Access Again</button>
                    <button class="bracify-btn-secondary" id="bracify-btn-skip">Skip for now</button>
                </div>
            `;
        } else {
            content = `
                <div class="bracify-modal">
                    <h2>Welcome to Bracify</h2>
                    <p>You are in <b>Developer Mode</b>. Select your project root folder to enable live updates and direct data editing.</p>
                    <button class="bracify-btn-primary" id="bracify-btn-choose">Choose Project Folder</button>
                    <button class="bracify-btn-secondary" id="bracify-btn-skip">Use standard build preview</button>
                </div>
            `;
        }
        overlay.innerHTML = content;
        document.body.appendChild(overlay);

        const btnChoose = document.getElementById('bracify-btn-choose');
        if (btnChoose) {
            btnChoose.onclick = async () => {
                const handle = await BracifyLib.requestRootAccess();
                if (handle) {
                    await saveHandle(handle, rootPath);
                    overlay.remove();
                    initializeBracify();
                } else {
                    overlay.remove();
                    showInitOverlay('denied');
                }
            };
        }

        document.getElementById('bracify-btn-skip').onclick = () => {
            overlay.remove();
            initializeBracify();
        };
    }

    // Last navigation wins: a newer navigate() (or a popstate that keeps the rendered page) invalidates the older one
    let navGeneration = 0;
    let navController = null;
    let navCommitted = false; // the in-flight navigation has already swapped the DOM (past the point of no return)
    function cancelNavigation() {
        navGeneration++;
        if (navController) {
            navController.abort();
            navController = null;
        }
    }

    // The moves of the visitor (a link, Back, a script), not the pages that a save shows (#56): a save must not replace a page opened since
    let moves = 0;
    let pendingMoves = 0;
    let lastMove = null;
    BracifyLib.navigate = (path, push = true) => {
        moves++;
        pendingMoves++;
        const move = openPage(path, push).finally(() => { pendingMoves--; });
        lastMove = move.catch(() => { });
        return move;
    };
    // Waits for the page the visitor is moving to, which would take a notice away
    async function moveEnd() {
        for (let seen = null; seen !== lastMove;) { seen = lastMove; await seen; }
    }

    // given: { errors, __flash } of a refused save (local mode, #56), for the page that is shown again
    async function openPage(path, push, given) {
        if (!BracifyLib.rootHandle) {
            const url = resolveUrl(path);
            const onFile = location.protocol === 'file:';
            if (!url || !(['http:', 'https:'].includes(url.protocol) || (onFile && url.protocol === 'file:'))) return;
            // Another site opens as a normal link. So does any page after an error page with the engine's own <base>, which
            // would stay and change the relative links of the next page (#127).
            if (onFile || !isSameOrigin(url) || document.querySelector('base[data-t-base]')) {
                cancelNavigation();
                window.location.assign(path);
                return;
            }
        }

        cancelNavigation();
        navCommitted = false;
        const token = navGeneration;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        navController = controller;
        const isStale = () => token !== navGeneration;

        try {
            await runNavigation(path, push, controller, isStale, undefined, given);
        } catch (e) {
            // An aborted (superseded) navigation ends quietly
            if (isStale() || (e && e.name === 'AbortError')) return;
            throw e;
        } finally {
            if (navController === controller) navController = null;
        }
    }

    // Local mode with a connected folder (#127): the project's 404.html, or null
    const ERROR_PAGE = '404.html';
    const readErrorPage = async () => BracifyLib.readFileContent(await BracifyLib.resolvePathHandle(BracifyLib.rootHandle, ERROR_PAGE));
    const isErrorPagePath = (path) => path.split(/[?#]/)[0].split('/').filter(p => p && p !== '.').join('/') === ERROR_PAGE;

    // The project-relative path of the shown page (local mode, #127), or null. It is not recorded yet right after a load, and
    // never after a reload.
    const shownProjectPath = async () => BracifyLib._renderedProjectPath || projectPathOfLocation(BracifyLib.rootHandle);

    // Links are read from the top of the folder, so a correct relative link of a page in a subfolder is not found there (local
    // mode, #127). Whether the file exists seen from the shown page; true as well when that cannot be told.
    async function existsFromShownPage(cleanPath) {
        const shown = await shownProjectPath();
        if (!shown) return true;
        try {
            const { pathname } = new URL(cleanPath, 'http://bracify-internal.local/' + shown);
            const h = await BracifyLib.resolvePathHandle(BracifyLib.rootHandle, decodeURIComponent(pathname));
            return !!h && h.kind === 'file';
        } catch (e) { return true; }
    }

    // A required source without data (local mode, #127): shows 404.html, or "Not Found" without one, in place of the page.
    // The URL and the history stay. Returns true when the page was replaced. Data that cannot be read changes nothing.
    async function showMissingPage(sources, opened, isStale) {
        if (BracifyLib.judgeSources(sources).result !== 'missing') return false;
        const path = opened ? opened.path : (await projectPathOfLocation(BracifyLib.rootHandle)) || location.pathname.split('/').pop() + location.search;
        if (isErrorPagePath(path)) return false;
        const html = await readErrorPage();
        if (isStale()) return false;
        if (html) {
            await runNavigation(path, false, null, isStale, html);
        } else {
            document.title = document.body.textContent = 'Not Found';
            ensureDisconnectButton();
        }
        return true;
    }

    // errorHtml (local mode, #127): the content of 404.html, shown in place of the page at `path`, which stays the opened one
    async function runNavigation(path, push, controller, isStale, errorHtml, given) {
        // 1. Fetch Page
        const cleanPath = path.split('?')[0].split('#')[0];
        let html = '';
        let isErrorPage = !!errorHtml || isErrorPagePath(path);
        if (errorHtml) {
            html = errorHtml;
        } else if (BracifyLib.rootHandle) {
            const h = await BracifyLib.resolvePathHandle(BracifyLib.rootHandle, cleanPath);
            if (isStale()) return;
            html = await BracifyLib.readFileContent(h);
            if (html === null && !(await existsFromShownPage(cleanPath))) {
                html = await readErrorPage();
                isErrorPage = true;
            }
        } else {
            // Must use FULL path including query for SSR to work on server
            const res = await (controller ? fetch(path, { signal: controller.signal }) : fetch(path));
            if (isStale()) return;
            if (!res.ok || (res.url && !isSameOrigin(resolveUrl(res.url)))) {
                // A refusal (a protected page without login, a 4xx/5xx page) or a redirect to another site: let the browser show
                // the real response instead of leaving the current page in place with nothing happening
                try { window.location.assign(path); } catch (e) { /* no navigation available */ }
                return;
            }
            // A redirect (a protected page sends the visitor to login.html?next=...) ends on another URL: the address bar must
            // show it, not the URL that was clicked. With the origin: history keeps this path, and it is resolved again later.
            if (res.redirected && res.url) {
                const finalUrl = resolveUrl(res.url);
                const hash = path.indexOf('#') >= 0 ? path.slice(path.indexOf('#')) : '';
                path = finalUrl.origin + finalUrl.pathname + finalUrl.search + (finalUrl.hash || hash);
            }
            html = await res.text();
        }
        if (isStale()) return;

        if (!html) {
            console.error('[Bracify] Failed to load path:', path);
            return;
        }

        // 2. Parse
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        // Commit point: from here to pushState and `_renderedPath` there is no await, so nothing can interleave
        // The fetched page's server-rendered data replaces the previous page's (otherwise a source reusing a name would
        // keep the old rows); without an embed (local mode) the data is left as is and is filtered locally again.
        const ssrState = BracifyLib.parseSsrState(doc);
        if (ssrState) {
            window.__BRACIFY_DATA__ = ssrState.data;
            window.__BRACIFY_SSR_DATA__ = true;
        } else {
            window.__BRACIFY_SSR_DATA__ = false;
        }

        // 3. Sync Head
        syncHead(doc);

        // The language of the page that is left must not stay: the messages of a save follow it (local mode, #56)
        if (BracifyLib.rootHandle && location.protocol === 'file:') {
            const lang = doc.documentElement.getAttribute('lang');
            if (lang === null) document.documentElement.removeAttribute('lang'); else document.documentElement.setAttribute('lang', lang);
        }

        // 4. Replace Body
        document.body.innerHTML = doc.body.innerHTML;
        // Copy body attributes
        Array.from(doc.body.attributes).forEach(attr => {
            document.body.setAttribute(attr.name, attr.value);
        });

        // 5. Re-run Bracify & Hydrate Scripts
        try {
            // For form redirects, we might want to use replaceState to avoid "submission page" in history
            // But for simple Bracify apps, pushState is usually fine. 
            // We use the second argument of navigate to control this if needed.
            if (push) history.pushState({ path }, "", path);
        } catch (e) {
            try {
                if (push) history.replaceState({ path }, "", path);
            } catch (e2) {
                if (push) history.replaceState({ path }, "", null);
            }
        }

        // The DOM now shows this URL: record it before the awaits below, so a failure or a Back during them cannot leave it stale
        BracifyLib._renderedPath = location.pathname + location.search;
        BracifyLib._renderedProjectPath = path.split('#')[0];
        navCommitted = true; // a popstate skip no longer cancels this navigation; only a newer navigate() does

        // Deep update window._sys from the new URL
        try {
            const url = new URL(path, 'http://bracify-internal.local');
            const newQuery = Object.fromEntries(url.searchParams);
            if (!window._sys) window._sys = { query: {}, params: {} };
            // Replace the query object entirely to ensure all observers see it
            window._sys.query = newQuery;
            // The errors and restored values (#120) belong to the page the server just rendered, never to the previous one
            const fresh = given || (ssrState && ssrState.sys) || {};
            if (fresh.errors) window._sys.errors = fresh.errors; else delete window._sys.errors;
            if (fresh.__flash) window._sys.__flash = fresh.__flash; else delete window._sys.__flash;
            // The confirmation page's input (#121) is server-only too: it belongs to the page the server just rendered
            if (fresh.form) window._sys.form = fresh.form; else delete window._sys.form;
            if (fresh.formLabel) window._sys.formLabel = fresh.formLabel; else delete window._sys.formLabel;
            // Who is logged in too (#112)
            if (fresh.user) window._sys.user = fresh.user; else delete window._sys.user;
            // The time too (#122): without a server value, ensureSysTime works it out again
            for (const k of TIME_KEYS) { if (fresh[k]) window._sys[k] = fresh[k]; else delete window._sys[k]; }
            deviceTime = false;
        } catch (e) { }

        window.scrollTo(0, 0);
        const replaced = await initializeBracify({ requireScope: true, skipScriptHydration: true, opened: { path, isErrorPage, isStale } });
        if (replaced || isStale()) return;
        await hydrateScripts(document.body);
    }

    // The engine's own <script>: bracify.js (the single engine URL, Issue #55) or the legacy engine.js / engine.cjs.
    // Matched on the last path segment, so mybracify.js.map or not-engine.js are page scripts.
    function isEngineScriptUrl(src) {
        const last = String(src || '').split(/[?#]/)[0].split('/').pop();
        return last === 'bracify.js' || last === 'engine.js' || last === 'engine.cjs';
    }

    function syncHead(newDoc) {
        // 1. Title
        if (newDoc.title) document.title = newDoc.title;

        // 2. Head Manifest
        const currentHead = document.head;
        const newHead = newDoc.head;

        const getKey = (el) => {
            if (el.tagName === 'META') {
                const named = el.getAttribute('name') || el.getAttribute('property');
                if (named) return named;
                if (el.hasAttribute('charset')) return 'meta:charset'; // singleton
                // http-equiv is matched ASCII case-insensitively (HTML spec)
                if (el.hasAttribute('http-equiv')) return 'meta:http-equiv:' + el.getAttribute('http-equiv').toLowerCase();
                // Other metas (e.g. itemprop) have no identity: match only an identical element
                return 'meta:html:' + el.outerHTML;
            }
            if (el.tagName === 'LINK') {
                if (el.rel === 'stylesheet') return 'css:' + el.getAttribute('href');
                if (el.getAttribute('data-t-source')) return 'source:' + el.getAttribute('data-t-source');
            }
            return null;
        };

        const newItems = Array.from(newHead.querySelectorAll('meta, link[rel="stylesheet"], link[data-t-source], style, script'));
        const currentItems = Array.from(currentHead.querySelectorAll('meta, link[rel="stylesheet"], link[data-t-source], style, script'));

        // Identify items to remove (those with keys that exist in current but NOT in new, or just all non-engine scripts)
        const newKeys = new Set(newItems.map(getKey).filter(Boolean));

        currentItems.forEach(el => {
            const key = getKey(el);
            // Always remove old page-specific scripts and styles
            if (el.tagName === 'SCRIPT' && el.src && isEngineScriptUrl(el.src)) return; // Keep engine
            if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT') {
                el.remove();
                return;
            }
            if (key && !newKeys.has(key)) {
                el.remove();
            }
        });

        // Add/Update new items
        newItems.forEach(el => {
            if (el.tagName === 'SCRIPT' && el.src && isEngineScriptUrl(el.src)) return; // Skip engine

            const key = getKey(el);
            if (key) {
                // Same key as getKey, so a same-name data-t-source link is updated in place, never duplicated
                const existing = Array.from(currentHead.querySelectorAll('meta, link'))
                    .find(e => e.tagName === el.tagName && getKey(e) === key);
                if (existing) {
                    // Update attributes if changed
                    Array.from(el.attributes).forEach(attr => {
                        existing.setAttribute(attr.name, attr.value);
                        const done = BracifyLib._hydrated.attrs.get(existing);
                        if (done) done.delete(attr.name); // fresh (still escaped) value: the next unescape pass must handle it
                    });
                    // What the previous page declared must not stay on a source of the same name (#127)
                    if (el.hasAttribute('data-t-source')) {
                        for (const name of ['data-t-required', 'data-t-if']) if (!el.hasAttribute(name)) existing.removeAttribute(name);
                    }
                    return;
                }
            }

            // New item
            const clone = document.importNode(el, true);
            currentHead.appendChild(clone);
        });
    }

    const CLASSIC_SCRIPT_TYPES = ['text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'];

    // Known limitation: a page script inside a data-t-list template runs at parse plus once per cloned row (CSR).
    // `target` is a container element (all its scripts) or an array of <script> elements.
    async function hydrateScripts(target) {
        const scripts = Array.isArray(target) ? target : Array.from(target.querySelectorAll('script'));
        for (const oldScript of scripts) {
            // Skip engine script
            if (oldScript.src && isEngineScriptUrl(oldScript.src)) continue;

            // Only executable scripts are re-created; data blocks (application/json, text/template, ...) stay untouched
            const type = (oldScript.getAttribute('type') || '').split(';')[0].trim().toLowerCase();
            const isModule = type === 'module';
            if (!isModule && type !== '' && !CLASSIC_SCRIPT_TYPES.includes(type)) continue;

            const newScript = document.createElement('script');
            Array.from(oldScript.attributes).forEach(attr => {
                newScript.setAttribute(attr.name, attr.value);
            });

            if (isModule) {
                // Modules are already scoped, and import/export cannot live inside a function: keep the text as is
                newScript.textContent = oldScript.textContent;
            } else if (oldScript.innerHTML) {
                // IIFE Wrapping for scope isolation
                newScript.innerHTML = `(function(){\n${oldScript.innerHTML}\n})();`;
            }

            // Replace to trigger execution
            oldScript.parentNode.replaceChild(newScript, oldScript);
        }
    }

    BracifyLib.initializeBracify = initializeBracify;

    // The project-relative path + query of the page at the current file:// location, or null when it is not in the folder.
    // The folder's position inside the location is discovered by probing the handle with every suffix of the URL path,
    // longest first (a failed lookup stops at the first missing directory).
    async function projectPathOfLocation(rootHandle) {
        const { search } = location;
        const segs = location.pathname.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (e) { return s; } });
        for (let i = 0; i < segs.length; i++) {
            const rel = segs.slice(i).join('/');
            const h = await BracifyLib.resolvePathHandle(rootHandle, rel);
            if (h && h.kind === 'file') return rel + search;
        }
        return null;
    }

    // file:// + rootHandle: navigate() reads project-relative paths from the folder handle, but the initial history
    // entry has no state and a filesystem location. Give it { path } (project-relative, like navigate's pushState)
    // so Back to it re-renders.
    async function seedInitialHistoryState(rootHandle) {
        if (!rootHandle) return;
        const st = history.state;
        if (st && (typeof st !== 'object' || Array.isArray(st) || st.path)) return; // foreign non-object state / already set
        const href = location.href;
        const path = await projectPathOfLocation(rootHandle);
        // Still the untouched initial entry? (a quick navigate() may have pushed its own state meanwhile)
        const cur = history.state;
        if (!path || location.href !== href || (cur && (typeof cur !== 'object' || Array.isArray(cur) || cur.path))) return;
        // Merge into an existing plain-object state (re-read, a page script may have changed it) instead of replacing it
        try { history.replaceState({ ...(cur || {}), path }, ''); } catch (e) { return; }
        BracifyLib._renderedProjectPath = path;
    }

    // --- Saving a form in local mode (#56, docs/ja/local-mode.md "フォームの保存"): a page opened as a file writes
    // _sys/data/<entity>.json of the selected folder. On a server none of this runs. ---
    const SAVE_TEXTS = {
        ja: {
            noSupport: 'このブラウザでは保存できません。Chrome か Edge で開くか、Bracify Studio のプレビューを使ってください。',
            noFolder: '保存するには、プロジェクトのフォルダを選んでください。ページを読み込み直すと選べます。',
            loading: 'ページの準備ができていません。少し待ってから、もう一度送ってください。',
            wrongFolder: '開いているページと、選んだフォルダが合わないため、保存しませんでした。右下の「Disconnect Folder」を押して、プロジェクトのフォルダを選び直してください。',
            denied: '書き込みが許可されなかったため、保存しませんでした。もう一度送って許可してください。確認が出ないときは、ページを読み込み直してください。',
            password: 'パスワードの欄があるフォームは、ローカルモードでは保存できません。Studio のプレビューで確かめてください。',
            file: 'ファイルは、ローカルモードでは保存できません。ファイルを選ばずに送るか、Studio のプレビューで確かめてください。',
            confirm: '確認画面のあるフォームは、ローカルモードでは保存できません。Studio のプレビューで確かめてください。',
            member: '会員だけのフォームは、ローカルモードでは保存できません。Studio のプレビューで確かめてください。',
            hook: 'このデータには、保存するときにサーバーで動くプログラムがあるため、ローカルモードでは保存できません。Studio のプレビューで確かめてください。',
            hooksUnread: '_sys/hooks のフォルダを使えないため、保存しませんでした。名前（小文字の hooks）と、読み取りの権限を確かめてください。',
            source: 'このデータはサーバーのプログラムが作るものなので、保存できません。',
            sourceNote: 'サーバーでだけ動くプログラムのデータを、空の一覧として表示しています: {names}。Studio のプレビューで確かめてください（この案内はローカルモードでだけ出ます）。',
            badName: '「{name}」という項目名は、ローカルモードでは使えません。items.0.name のように点で書いてください。',
            badEntity: '保存先（action）が正しくありません。/_sys/data/名前.json の形で書いてください。',
            badQuery: '保存先（action）の ? の後ろが正しくありません。同じ名前は 1 回だけ、[ ] を付けずに書いてください。',
            oneRecord: '1 件だけのデータは、ローカルモードでは更新だけができます。',
            empty: '{e} が空のため、保存しませんでした。データが無いときは [] と書いてください。',
            encoding: '{e} の文字コードが違うため、保存しませんでした。「UTF-8（BOM なし）」で保存し直してください。',
            json: '{e} を JSON として読めないため、保存しませんでした。ファイルを直してください。',
            shape: '{e} がレコードの一覧になっていないため、保存しませんでした。',
            duplicateInFile: '{e} に同じ id のレコードが 2 つ以上あるため、保存しませんでした。',
            lossy: 'このレコードには、書き戻すと変わってしまう値（とても大きな数や、同じ名前の項目）があるため、保存しませんでした。{e} を直してください。',
            changed: '{e} をほかのプログラムが使っているため、保存しませんでした。閉じてから、もう一度送ってください。',
            disk: '空き容量が足りないため、保存しませんでした。',
            writeFailed: '{e} に書き込めないため、保存しませんでした。',
            unverified: '保存できたか確かめられませんでした。送り直す前に、{e} の中身を確かめてください。',
            savedMoved: '保存しました。新しい内容は、ページを読み込み直すと表示されます。',
            savedNoPage: '保存しました。移動先のページ（{page}）が見つかりません。',
            close: '閉じる'
        },
        en: {
            noSupport: 'This browser cannot save. Open the page in Chrome or Edge, or use the Bracify Studio preview.',
            noFolder: 'To save, select the project folder. Reload the page to choose it.',
            loading: 'The page is not ready yet. Wait a moment and send again.',
            wrongFolder: 'Nothing was saved, because this page does not belong to the selected folder. Press "Disconnect Folder" at the bottom right and select the project folder again.',
            denied: 'Nothing was saved, because writing was not allowed. Send again and allow it. If you are not asked, reload the page.',
            password: 'Local mode cannot save a form with a password field. Check it in the Studio preview.',
            file: 'Local mode cannot save files. Send without a file, or check it in the Studio preview.',
            confirm: 'Local mode cannot save a form with a confirmation page. Check it in the Studio preview.',
            member: 'Local mode cannot save a form for members. Check it in the Studio preview.',
            hook: 'This data has code that runs on the server when it is saved, so local mode cannot save it. Check it in the Studio preview.',
            hooksUnread: 'Nothing was saved, because the folder _sys/hooks cannot be used. Check its name (hooks, in lower case) and that it can be read.',
            source: 'This data is made by code on the server, so nothing can be saved to it.',
            sourceNote: 'Data that comes from code on the server is shown as an empty list: {names}. Check it in the Studio preview (this note is only shown in local mode).',
            badName: 'Local mode cannot use the field name "{name}". Write it with dots, as in items.0.name.',
            badEntity: "The form's action is not valid. Write it as /_sys/data/name.json.",
            badQuery: "The part after ? in the form's action is not valid. Write each name once, without [ ].",
            oneRecord: 'One-record data can only be updated in local mode.',
            empty: 'Nothing was saved, because {e} is empty. Write [] when there is no data.',
            encoding: 'Nothing was saved, because of the encoding of {e}. Save it as "UTF-8 (without BOM)".',
            json: 'Nothing was saved, because {e} is not valid JSON. Fix the file.',
            shape: 'Nothing was saved, because {e} is not a list of records.',
            duplicateInFile: 'Nothing was saved, because two or more records in {e} have the same id.',
            lossy: 'Nothing was saved, because this record has values that would change when written back (a very large number, or the same field twice). Fix {e}.',
            changed: 'Nothing was saved, because another program is using {e}. Close it and send again.',
            disk: 'Nothing was saved, because there is not enough free space.',
            writeFailed: 'Nothing was saved, because {e} could not be written.',
            unverified: 'It could not be confirmed whether the data was saved. Look at {e} before you send again.',
            savedMoved: 'Saved. Reload the page to see the new content.',
            savedNoPage: 'Saved. The next page ({page}) was not found.',
            close: 'Close'
        }
    };
    // What the browser says about a file that cannot be read or written
    const WRITE_ERRORS = {
        QuotaExceededError: 'disk', NotAllowedError: 'denied', NoModificationAllowedError: 'changed', InvalidStateError: 'changed', NotReadableError: 'changed'
    };
    const { forms, localData } = BracifyLib;
    const { refusal } = localData;
    const LOCAL_ORIGIN = 'http://bracify-internal.local'; // stands for the top of the project

    let isRestoring = true; // the folder of the last visit is not connected yet
    const savingForms = new WeakSet();
    // The password controls of the shown pages: a script that shows what was typed changes their type
    const passwordControls = new WeakSet();
    function rememberPasswords() {
        if (location.protocol === 'file:') document.querySelectorAll('input[type="password"]').forEach(el => passwordControls.add(el));
    }

    // (the properties of a <form> can be hidden by a control of the same name, such as name="action")
    const formAttr = (form, name) => window.Element.prototype.getAttribute.call(form, name);
    const formControls = (form) => Array.from(Object.getOwnPropertyDescriptor(window.HTMLFormElement.prototype, 'elements').get.call(form))
        .filter(el => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName));

    const saveText = (key, values = {}) => SAVE_TEXTS[forms.lang(formAttr(document.documentElement, 'lang'))][key].replace(/\{(\w+)\}/g, (m, name) => name in values ? values[name] : m);
    function hideSaveNotice() {
        const old = document.getElementById('bracify-save-notice');
        if (old) old.remove();
    }
    function showSaveNotice(text) {
        hideSaveNotice();
        const box = document.createElement('div');
        box.id = 'bracify-save-notice';
        box.setAttribute('role', 'alert');
        box.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:999998;box-sizing:border-box;width:min(640px,calc(100% - 24px));' +
            'display:flex;gap:12px;align-items:flex-start;padding:12px 16px;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
            'color:#1d1d1f;background:#fffbe6;border:1px solid #d48806;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,0.15);';
        const message = document.createElement('span');
        message.style.flex = '1';
        message.textContent = text;
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        close.setAttribute('aria-label', saveText('close'));
        close.style.cssText = 'border:0;background:none;color:inherit;font-size:20px;line-height:1;cursor:pointer;';
        close.onclick = hideSaveNotice;
        box.append(message, close);
        document.body.appendChild(box);
    }

    // Where a form sends its data: { action, url, isMultipart } when it is one that writes to /_sys/data/, else null
    function writeTarget(form, submitter) {
        const attr = (name) => submitter && submitter.hasAttribute('form' + name) ? submitter.getAttribute('form' + name) : formAttr(form, name);
        if (String(attr('method')).toLowerCase() !== 'post') return null;
        const action = attr('action') || '';
        let url;
        try { url = new URL(action, LOCAL_ORIGIN); } catch (e) { return null; }
        if (url.origin !== LOCAL_ORIGIN || !url.pathname.startsWith('/_sys/data/')) return null;
        return { action, url, isMultipart: String(attr('enctype')).trim().toLowerCase() === 'multipart/form-data' };
    }

    function onLocalSubmit(e) {
        if (location.protocol !== 'file:' || e.defaultPrevented) return;
        const form = e.target, target = writeTarget(form, e.submitter);
        if (!target) return;
        e.preventDefault();
        e.stopImmediatePropagation(); // a GET form whose button sends by POST: not for the listener of GET forms too
        if (savingForms.has(form)) return; // pressed twice
        savingForms.add(form);
        hideSaveNotice();
        saveForm(form, e.submitter, target).catch(err => console.error('[Bracify] Save failed:', err)).finally(() => savingForms.delete(form));
    }

    // What the browser would send: [name, value] with its line breaks, files left out
    function sentPairs(form, submitter) {
        const button = document.createElement('button'), probe = document.createElement('form');
        button.name = 'b';
        probe.appendChild(button);
        let takesSubmitter = false;
        try { takesSubmitter = new FormData(probe, button).has('b'); } catch (e) { /* an older browser */ }
        const data = takesSubmitter && submitter ? new FormData(form, submitter) : new FormData(form);
        if (!takesSubmitter && submitter && submitter.name) data.append(submitter.name, submitter.value);
        const text = (v) => v.replace(/\r\n|\r|\n/g, '\r\n');
        return Array.from(data.entries()).filter(([, value]) => typeof value === 'string').map(([name, value]) => [text(name), text(value)]);
    }

    // Reads a send and refuses what local mode cannot save. Nothing in here waits: the page may change later.
    // `sent` takes what the page needs when it is shown again: { entity, kind, body, fields }
    function readSend(form, submitter, { action, url, isMultipart }, sent) {
        if (!window.showDirectoryPicker) throw refusal('noSupport');
        if (isRestoring) throw refusal('loading');
        if (!BracifyLib.rootHandle) throw refusal('noFolder');
        if (rendering) throw refusal('loading');
        const entity = (/^\/_sys\/data\/([A-Za-z0-9-][A-Za-z0-9_-]*)\.json$/.exec(url.pathname) || [])[1];
        if (!entity || (action.includes('{') && action.includes('}'))) throw refusal('badEntity');
        const names = Array.from(url.searchParams.keys());
        if (names.some((n, i) => n.includes('[') || names.indexOf(n) !== i)) throw refusal('badQuery');
        const { _method, ...query } = Object.fromEntries(url.searchParams);
        const kind = ['PUT', 'DELETE'].find(k => k === String(_method).toUpperCase()) || 'POST';
        Object.assign(sent, { entity, kind });

        const controls = formControls(form), named = controls.filter(el => el.getAttribute('name') && !el.matches(':disabled'));
        if (named.some(el => el.type === 'password' || passwordControls.has(el))) throw refusal('password');
        const fileControls = named.filter(el => el.type === 'file');
        if (fileControls.some(el => el.files && el.files.length)) throw refusal('file');
        const fileNames = new Set(fileControls.map(el => el.getAttribute('name')));
        const pairs = sentPairs(form, submitter).filter(([name]) => !fileNames.has(name));
        if (formAttr(form, 'data-t-confirm') !== null || pairs.some(([name]) => name === 'data-t-confirm') || query._confirm === '1') throw refusal('confirm');
        if (['user', 'owner'].includes(String(formAttr(form, 'data-t-access')).trim().toLowerCase())) throw refusal('member');
        sent.body = forms.parsePairs(pairs);
        sent.fields = forms.readFields(form, controls);
        if (forms.isTooLarge(pairs, isMultipart)) throw refusal('size');
        if (fileNames.size && !isMultipart && kind !== 'DELETE') throw refusal('multipartRequired');
        return localData.prepare({
            kind, query, body: sent.body, form: sent.fields, fileNames, isNotify: formAttr(form, 'data-t-notify') !== null,
            timeZone: window._sys && window._sys.__timeZone
        });
    }

    async function saveForm(form, submitter, target) {
        const root = BracifyLib.rootHandle, generation = navGeneration, sent = {};
        const sentAt = pendingMoves ? -1 : moves; // (a move that had begun before the send counts too)
        const hasMoved = () => moves !== sentAt;
        try {
            const send = readSend(form, submitter, target, sent);
            // At once, before waiting for another save: the browser asks only right after the click
            const mode = { mode: 'readwrite' };
            let isAllowed = false;
            try { isAllowed = (await root.queryPermission(mode)) === 'granted' || (await root.requestPermission(mode)) === 'granted'; } catch (e) { /* not asked */ }
            if (!isAllowed) throw refusal('denied');
            await inTurn(async () => {
                if (!(await isPageIn(root))) throw refusal('wrongFolder');
                const hook = await BracifyLib.codeOf(root, 'hooks', sent.entity);
                if (hook) throw refusal(hook === 'code' ? 'hook' : 'hooksUnread');
                if (await BracifyLib.codeOf(root, 'sources', sent.entity)) throw refusal('source');
                await saveData(root, sent.entity + '.json', send);
            });
        } catch (e) { return showRefusal(e, form, root, () => generation !== navGeneration || hasMoved(), sent); }
        await showSaved(form, root, hasMoved, sent.body['data-t-redirect']);
    }

    // One save after another, over all pages and tabs
    let saveTurn = Promise.resolve();
    function inTurn(work) {
        const locked = async () => {
            let isStarted = false;
            if (window.navigator.locks) {
                try { return await window.navigator.locks.request('bracify-local-data', () => { isStarted = true; return work(); }); }
                catch (e) { if (isStarted) throw e; /* no lock to have: without one */ }
            }
            return work();
        };
        const turn = saveTurn.then(locked);
        saveTurn = turn.catch(() => { });
        return turn;
    }

    // Whether the opened page is a file of the selected folder: the folder is remembered for every page opened as a file, so it may be
    // that of another project
    const isPageIn = async (root) => BracifyLib.rootHandle === root && !!rootPath && openedPath.startsWith(rootPath + '/') && isFileIn(root, openedPath.slice(rootPath.length + 1));

    const bytesOf = async (handle) => new Uint8Array(await (await handle.getFile()).arrayBuffer());
    const isSameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
    // null for what is not there. Any other failure is not taken for that
    const orNull = async (promise) => { try { return await promise; } catch (e) { if (e && e.name === 'NotFoundError') return null; throw e; } };

    // Reads the file, changes it for a prepared send and writes it. Nothing is written when anything is not as expected.
    async function saveData(root, name, send) {
        const sys = await orNull(root.getDirectoryHandle('_sys'));
        let dir = sys && await orNull(sys.getDirectoryHandle('data'));
        let handle = dir && await orNull(dir.getFileHandle(name));
        const before = handle ? await bytesOf(handle) : new Uint8Array(0);
        const text = localData.change(handle ? localData.decode(before) : null, send, new Date().toISOString());
        if (text === null) return;
        if (handle) return writeText(handle, before, text);
        // Made only in a project, not in a folder above it
        if (!sys && !(await orNull(root.getFileHandle('bracify.js')))) throw refusal('wrongFolder');
        dir = dir || await (sys || await root.getDirectoryHandle('_sys', { create: true })).getDirectoryHandle('data', { create: true });
        if (await orNull(dir.getFileHandle(name))) throw refusal('changed');
        handle = await dir.getFileHandle(name, { create: true });
        try { await writeText(handle, before, text); } catch (e) {
            try { if (!(await bytesOf(handle)).length) await dir.removeEntry(name); } catch (e2) { /* the empty file stays */ }
            throw e;
        }
    }

    // before: what the file held when it was read. The file changes only in close(), so a failure on the way leaves it as it was
    async function writeText(handle, before, text) {
        const writable = await handle.createWritable({ keepExistingData: false });
        try {
            await writable.write(text);
            if (!isSameBytes(await bytesOf(handle), before)) throw refusal('changed');
        } catch (e) {
            try { await writable.abort(); } catch (e2) { /* already closed */ }
            throw e;
        }
        let closeError = null, after = null;
        try { await writable.close(); } catch (e) { closeError = e; }
        try { after = await bytesOf(handle); } catch (e) { /* not known */ }
        if (after && isSameBytes(after, new TextEncoder().encode(text))) return;
        throw closeError && after && isSameBytes(after, before) ? closeError : refusal('unverified');
    }

    // A refused save. A mistake in the input shows the page again like the server does: with ?error=, _sys.errors and what was typed.
    // Anything else only shows a notice, so the same page can be sent again. isLeft(): another page was opened since the send
    async function showRefusal(e, form, root, isLeft, { entity, kind, body, fields }) {
        const code = typeof e.code === 'string' ? e.code : WRITE_ERRORS[e.name] || 'writeFailed'; // (a DOMException has a number)
        const lang = forms.lang(formAttr(document.documentElement, 'lang'));
        const notice = (key) => showSaveNotice(saveText(key, { e: `_sys/data/${entity}.json`, name: e.name }));
        if (code === 'writeFailed') console.error('[Bracify] Save failed:', e);
        await moveEnd();
        if (!e.errors && code !== 'oneRecord' && !(code in forms.REFUSALS.en)) return notice(code);
        const { errors = null, summary } = e.errors ? forms.errorTexts(e.errors, { ...fields, lang, order: Array.from(fields.fields.keys()) })
            : { summary: code === 'oneRecord' ? saveText(code) : forms.REFUSALS[lang][code] };
        const isHere = await isPageIn(root), shownPath = await shownProjectPath();
        if (isLeft() || !document.contains(form)) {
            await moveEnd();
            return showSaveNotice(summary);
        }
        if (!isHere) return notice('wrongFolder');
        const values = kind === 'DELETE' ? {} : Object.fromEntries(Object.entries(BracifyLib.stripRecordMeta(body)).filter(([name]) => !name.startsWith('data-t-') && name !== '_method'));
        try {
            const path = forms.withQuery(shownPath, ['error'], forms.errorQuery(summary));
            await openPage(path, false, { errors, __flash: { entity, kind, values } });
        } catch (err) { console.error('[Bracify] Could not show the page again:', err); }
        await moveEnd();
        const plain = (text) => text.replace(/\s+/g, ' ');
        const shown = plain(document.body.textContent);
        const isShown = (text) => shown.includes(plain(Array.from(text).slice(0, 300).join('')).trim());
        if (document.contains(form) || !(isShown(summary) || (errors && Object.values(errors).every(isShown)))) showSaveNotice(summary);
    }

    // The path in the project (and the query) of a data-t-redirect, read from the shown page like the server does. null: cannot be used
    function redirectPath(value, shown) {
        if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f\\]/.test(value)) return null;
        try {
            const url = new URL(value, LOCAL_ORIGIN + '/' + shown.split('?')[0].split('/').map(encodeURIComponent).join('/'));
            if (url.origin !== LOCAL_ORIGIN) return null;
            const segs = (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname).split('/').filter(Boolean).map(decodeURIComponent);
            // A name with one of these would be read as something else (% ? # by navigate())
            if (segs[0] === '_sys' || segs.some(s => s === '.' || s === '..' || /[\x00-\x1f\x7f/\\%?#]/.test(s))) return null;
            return segs.join('/') + url.search + url.hash;
        } catch (e) { return null; }
    }

    async function showSaved(form, root, hasMoved, redirect) {
        const shown = forms.withQuery(await shownProjectPath() || '', ['error'], '');
        const next = redirectPath(redirect, shown) || shown, page = next.split(/[?#]/)[0];
        const isThere = await isFileIn(root, page);
        // What was typed in the page the visitor went to must stay
        if (hasMoved()) {
            await moveEnd();
            return showSaveNotice(saveText('savedMoved'));
        }
        try { await openPage(isThere ? next : shown, isThere && next !== shown); } catch (e) { console.error('[Bracify] Could not show the next page:', e); }
        // Always a new page or a notice: a form that stays as it is would be sent again
        if (hasMoved()) { // while the page was opened: the page of that move has the new content already
            await moveEnd();
            if (document.contains(form)) showSaveNotice(saveText('savedMoved'));
        } else if (!isThere || document.contains(form)) showSaveNotice(saveText('savedNoPage', { page }));
    }

    document.addEventListener('DOMContentLoaded', async () => {
        document.addEventListener('submit', onLocalSubmit); // before the folder is restored: no send may open file:///_sys/data/...
        BracifyLib._renderedPath = location.pathname + location.search; // path+search currently rendered (hash excluded)
        let forceReset = false;
        if (location.protocol === 'file:') {
            try {
                const url = new URL(location.href);
                if (url.searchParams.get('bracify_reset') === '1') {
                    forceReset = true;
                    await deleteHandle();
                    url.searchParams.delete('bracify_reset');
                    try { history.replaceState(history.state, '', url.pathname + url.search + url.hash); } catch (e) { }
                    if (window._sys && window._sys.query) delete window._sys.query.bracify_reset;
                }
            } catch (e) { }
        }

        const gen = resetGeneration;
        if (location.protocol === 'file:' && !forceReset) {
            try {
                const { handle: saved, known } = await loadHandle();
                if (saved && await verifyPermission(saved) && gen === resetGeneration) {
                    BracifyLib.rootHandle = saved;
                    if (known && known.path && await known.handle.isSameEntry(saved) && BracifyLib.rootHandle === saved) rootPath = known.path;
                }
            } catch (e) { }
        }
        isRestoring = false;

        if (gen !== resetGeneration) {
            // resetRootAccess() ran while restoring: it already showed the overlay
        } else if (location.protocol === 'file:' && !BracifyLib.rootHandle) {
            showInitOverlay();
        } else {
            if (location.protocol === 'file:') seedInitialHistoryState(BracifyLib.rootHandle).catch(() => { });
            initializeBracify();
        }

        // Local mode with a connected folder: a link to a folder of the site ("games/") opens its index.html, as on the server
        const withIndex = (url) => {
            const path = url.split(/[?#]/)[0];
            if (!BracifyLib.rootHandle || !path.endsWith('/') || /^\s*(?:[a-z][a-z0-9+.-]*:|[\/\\]{2})/i.test(path)) return url;
            return path + 'index.html' + url.slice(path.length);
        };

        // --- SPA Link Interception ---
        document.addEventListener('click', (e) => {
            if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
            const link = e.target.closest('a');
            if (!link) return;
            if (link.hasAttribute('download')) return;
            if ((link.getAttribute('rel') || '').toLowerCase().split(/\s+/).includes('external')) return;

            const href = withIndex(link.getAttribute('href') || '');
            const target = link.getAttribute('target');

            if (!href) return;
            const cleanPath = href.split('?')[0].split('#')[0];

            // Conditions for SPA transition
            if (!href.startsWith('http') && !href.startsWith('#') && target !== '_blank' && cleanPath.endsWith('.html')) {
                e.preventDefault();
                BracifyLib.navigate(href);
            }
        });

        // --- SPA Form Interception (GET) ---
        document.addEventListener('submit', (e) => {
            const form = e.target.closest('form');
            if (!form || form.method.toUpperCase() !== 'GET') return;

            // Without an action, the form sends to the page itself
            const written = form.getAttribute('action');
            const action = written ? withIndex(written) : location.href.split(/[?#]/)[0];
            const target = form.getAttribute('target');

            const cleanAction = action.split('?')[0].split('#')[0];
            if (!(written && written.startsWith('http')) && target !== '_blank' && cleanAction.endsWith('.html')) {
                e.preventDefault();
                // Serialize form data to query string
                const formData = new FormData(form);
                const params = new URLSearchParams();
                for (const [key, value] of formData.entries()) {
                    if (value) params.append(key, value);
                }
                const qs = params.toString();
                const separator = action.includes('?') ? '&' : '?';
                const query = qs ? separator + qs : '';
                if (written || !BracifyLib.rootHandle) {
                    BracifyLib.navigate(action + query);
                    return;
                }
                // With a connected folder, the page itself is its path in the folder; one outside of it is sent as a normal form
                const generation = navGeneration;
                shownProjectPath().then((path) => {
                    if (generation !== navGeneration) return;
                    if (path) BracifyLib.navigate(path.split('?')[0] + query); else window.location.assign(action + query);
                });
            }
        });

        // A page of a logged-in visitor that the browser kept as it was (Back): asked for again, the login may have ended (#112)
        window.addEventListener('pageshow', (e) => {
            if (e.persisted && window._sys && window._sys.user && window._sys.user.role) location.reload();
        });

        // --- History Support ---
        // Entries without state.path (the initial entry, browser-made or foreign pushState entries) follow the URL.
        window.addEventListener('popstate', (e) => {
            let target = e.state && e.state.path;
            if (!target) {
                // file:// paths are filesystem paths, not project-relative: only a foreign state-less entry is left
                // here (the initial entry gets state.path in seedInitialHistoryState), so there is nothing to render.
                if (location.protocol === 'file:') return;
                target = location.pathname + location.search;
                if (!BracifyLib.rootHandle) {
                    // A path that does not stand for this very URL when it is resolved again: the URL itself
                    const here = location.href.split('#')[0];
                    let same = false;
                    try { same = new URL(target, location.href).href === here; } catch (err) { /* not a URL */ }
                    if (!same) target = here;
                }
            }
            if (BracifyLib.rootHandle && location.protocol === 'file:' && e.state && e.state.path) {
                // The URL is a filesystem location and can collide with another project file: state.path is authoritative
                if (target.split('#')[0] === BracifyLib._renderedProjectPath) {
                    if (!navCommitted) cancelNavigation();
                    return;
                }
                BracifyLib.navigate(target, false);
                return;
            }
            // A hash-only history change keeps the rendered page
            try {
                const u = new URL(target, location.href);
                if (u.pathname + u.search === BracifyLib._renderedPath) {
                    if (!navCommitted) cancelNavigation(); // the user went back to the rendered page: an in-flight navigation must not land later
                    return;
                }
            } catch (err) { /* unparsable target: let navigate handle it */ }
            BracifyLib.navigate(target, false);
        });

    });
}
if (typeof module !== 'undefined' && module.exports) module.exports = BracifyLib;

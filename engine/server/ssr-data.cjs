// Resolving data-t-source the way SSR does, shared by the server and the CLI build (#145), and the page state
// that carries the resolved data to the client engine (#146).

const schemaScanner = require('./schema-scanner.cjs');
const uploads = require('./uploads.cjs');
const Bracify = require('../lib/engine.cjs');
const { isFeedHref } = require('./feeds.cjs');

const VALID_HREF = /^(\/|\\)?_sys(\/|\\)data(\/|\\)([a-zA-Z0-9_-]+)\.json(\?.*)?$/;

// The fields of an entity that a page never gets: password / file values a form sent to an entity that notifies
// (#108, the inbox). `files` are file fields shown only as a file the server stored (showFiles: a logged-in or dev view).
// `secret` (#125): the password / file fields of every form of the entity, notifying or not, which a keyword search never
// looks at; null when the forms are not known.
function hiddenFieldsOf(schema, entity, { showFiles = false } = {}) {
    const secret = schema && schema.allForms ? Array.from(new Set((schema.allForms.get(entity) || []).flatMap(f => [...(f.secret || []), ...(f.secretOutside || [])]))) : null;
    const none = { hide: [], files: [], secret };
    if (!schema || !(schema.get(entity) || []).some(f => f.notify)) return none;
    const hide = new Set(), files = new Set();
    for (const f of (schema.allForms && schema.allForms.get(entity)) || []) {
        for (const n of f.secret || []) {
            if (showFiles && f.types && f.types[n] === 'file') files.add(n); else hide.add(n);
        }
    }
    for (const n of hide) files.delete(n);
    return { hide: Array.from(hide), files: Array.from(files), secret };
}

// A function that takes the `secret` fields out of a record before a search looks at it. A name that is not a plain path
// takes out more: `user[pw]` and `user.pw_{i}` the whole `user` (and keys such as `user[pw]` saved as they are), `pw_{i}`
// everything that starts with `pw_`, a path through a list the whole list. null when that is every field.
function withoutSecret(names) {
    const paths = [], prefixes = [];
    for (const name of names) {
        const top = name.split(/[.[]/)[0];
        if (!top || top.includes('{')) prefixes.push(top.split('{')[0]);
        else if (/[[{]/.test(name)) { paths.push(top); prefixes.push(top + '[', top + '.'); }
        else paths.push(name);
    }
    if (prefixes.includes('')) return null;
    return (record) => {
        for (const key of Object.keys(record)) if (prefixes.some(p => key.startsWith(p))) delete record[key];
        for (const name of paths) {
            delete record[name];
            const segs = name.split('.');
            const list = segs.findIndex((_, i) => i > 0 && Array.isArray(schemaScanner.getPath(record, segs.slice(0, i).join('.'))));
            schemaScanner.deletePath(record, list < 0 ? name : segs.slice(0, list).join('.'));
        }
        return record;
    };
}

// Answers one data-t-source href from the project's data, as SSR does: filters, _sort / _order / _limit / _offset /
// _fields (in the DB layer), the _limit cap, _total, hidden fields and the single record of _limit=1.
//   db: { find(entity, filters, options), count(entity, filters, options) }
//   maxLimit: the effective cap (0 = none), or a function returning it (read only for a valid href)
//   hiddenFields: async (entity) => { hide, files, secret }
//   timeZone: the site's time zone, for the date conditions of _created_at / _updated_at (#122)
//   feeds: a Feeds (engine/server/feeds.cjs) answering external feed hrefs (#150); without it they give null
//   failedEntities: a Set that takes the entities whose routed database could not be opened (for judgeRequired, #127)
// Returns null for an href that is not a project data source.
async function fetchSource(href, { db, maxLimit = 0, hiddenFields, timeZone, feeds = null, failedEntities = null, logger = () => {} }) {
    if (isFeedHref(href)) {
        if (!feeds) return null;
        try { return await feeds.source(href, { maxLimit }); } catch (e) { logger(`[Feed] Error: ${e.message}`); return []; }
    }
    const match = String(href).match(VALID_HREF);
    if (!match || match[4].startsWith('_')) {
        logger(`[Security] SSR blocked invalid or system href: ${href}`);
        return null;
    }
    if (!String(href).includes('_sys/data/')) return null;
    try {
        const urlStr = href.startsWith('http') ? href : `http://localhost/${href.replace(/^\//, '')}`;
        const url = new URL(urlStr);
        const entity = url.pathname.split('/').pop().replace('.json', '');
        const filters = Bracify.sourceFilters(url.search, timeZone);
        const cap = typeof maxLimit === 'function' ? maxLimit() : maxLimit;

        // A present _limit that is negative or not a number (-1 = unlimited in SQLite, "abc") is clamped too;
        // an empty / unresolved-placeholder _limit is ignored by the DB layer and stays uncapped.
        if (cap > 0 && filters._limit !== undefined && filters._limit !== '' && !/[{}]/.test(filters._limit)) {
            const asked = parseInt(filters._limit, 10);
            if (!(asked >= 0 && asked <= cap)) filters._limit = String(cap);
        }

        // One-record data (#149) is that one record whatever the `id` condition says (also an empty or unresolved one)
        if ('id' in filters && db.singleId && await db.singleId(entity)) delete filters.id;
        const hidden = hiddenFields ? await hiddenFields(entity) : { hide: [], files: [], secret: [] };
        // A search finds nothing when every field is secret, or when the forms could not be read (#125)
        const view = hidden.secret ? withoutSecret(hidden.secret) : null;
        const blocked = !view && Bracify.searchOf(filters) !== null;
        if (blocked) logger(`[Bracify] ${entity}: a search (_q) finds nothing, because its password and file fields are not known or are every field`);
        const results = blocked ? [] : await db.find(entity, filters, { view });
        // Asked right after the read: the database may be back later, but this answer did not come from it. A blocked search
        // reads nothing, so the database may simply not be open yet.
        if (failedEntities && !blocked && db.routeFailed && db.routeFailed(entity)) failedEntities.add(entity);
        // A password / file value that a form sent is never handed to a page (it would travel in the page state, even
        // when the page does not show it)
        if ((hidden.hide.length || hidden.files.length) && Array.isArray(results)) {
            for (const r of results) {
                for (const name of hidden.hide) schemaScanner.deletePath(r, name);
                // A file field's value is handed over only as the file this server stored (never any other value)
                for (const name of hidden.files) if (!uploads.idOfValue(schemaScanner.getPath(r, name))) schemaScanner.deletePath(r, name);
            }
        }
        // _total: matches before _limit/_offset (a meta property like _length, not a record field)
        if (Array.isArray(results)) {
            const paged = ['_limit', '_offset'].some(k => filters[k] !== undefined && filters[k] !== '');
            const total = blocked ? 0 : typeof results._total === 'number' ? results._total : paged ? await db.count(entity, filters, { view }) : results.length;
            Object.defineProperty(results, '_total', { value: total, writable: true, configurable: true });
        }
        logger(`[Bracify] SSR Fetch: ${href} -> ${results ? (Array.isArray(results) ? results.length : 1) : 0} items`);

        // Unwrap single item if limit=1
        if (filters._limit === '1' && results && Array.isArray(results) && results.length === 1) {
            Object.defineProperty(results[0], '_total', { value: results._total, writable: true, configurable: true });
            return results[0];
        }
        return results;
    } catch (e) {
        logger(`[Bracify] SSR Fetch Error: ${e.message}`);
        return null;
    }
}

// Judges data-t-required once a page is rendered (#127), the same for the server and the build: { result, name }, with the
// result 'ok', 'missing' (404) or 'failed' (500; see judgeSources in engine.cjs). When a required source has no data, two more
// things count as data that could not be read: a routed database that could not be opened, and a broken data file of an
// entity without any record.
//   sources: what the render recorded; failedEntities: what fetchSource recorded in the same render
//   isMock: (name) => whether the source got a value of mock-data.json (the build), which says nothing about the database
//   warned: a Set of the feeds already warned about
async function judgeRequired(sources, { db, failedEntities, isMock = () => false, warned = new Set(), logger = () => {} }) {
    for (const s of sources) {
        if (s.state !== 'feed' || !s.required || warned.has(s.rawHref)) continue;
        warned.add(s.rawHref);
        logger(`[Bracify] WARNING: data-t-required has no effect on "${s.name}": it is an external feed`);
    }
    const judged = Bracify.judgeSources(sources);
    if (judged.result !== 'missing') return judged;
    for (const s of sources) {
        const match = VALID_HREF.exec(s.href);
        if (!match || isMock(s.name)) continue;
        const failed = failedEntities.has(match[4]) || (s.state === 'empty' && await hasBrokenFile(db, match[4]));
        if (failed) return { result: 'failed', name: s.name };
    }
    return judged;
}

// Counted first: seedState reads every record
async function hasBrokenFile(db, entity) {
    try {
        if (await db.count(entity, {}) > 0) return false;
        const state = await db.seedState(entity);
        return !!(state && state.invalid);
    } catch (e) { return true; }
}

// The page state element: { sys?, data, totals } as JSON, read by the client engine (parseSsrState).
// _total is a non-enumerable meta property (JSON drops it), so it travels in a side map and is re-attached.
// `<` is escaped to \u003c against a script breakout (</script>); U+2028 / U+2029 too (line terminators for some JS tooling).
function stateElement(data, sys) {
    const totals = {};
    for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && typeof v._total === 'number') totals[k] = v._total;
    }
    const state = sys === undefined ? { data, totals } : { sys, data, totals };
    const json = JSON.stringify(state).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    return `<script type="application/json" id="__bracify_state__">${json}</script>`;
}

// Inserts html before </head> (or at the start when there is none)
function injectIntoHead(page, html) {
    return page.includes('</head>') ? page.replace('</head>', `${html}</head>`) : html + page;
}

module.exports = { VALID_HREF, hiddenFieldsOf, fetchSource, judgeRequired, stateElement, injectIntoHead };

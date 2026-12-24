// Resolving data-t-source the way SSR does, shared by the server and the CLI build (#145), and the page state
// that carries the resolved data to the client engine (#146).

const schemaScanner = require('./schema-scanner.cjs');
const uploads = require('./uploads.cjs');
const Bracify = require('../lib/engine.cjs');
const { isFeedHref } = require('./feeds.cjs');

const VALID_HREF = /^(\/|\\)?_sys(\/|\\)data(\/|\\)([a-zA-Z0-9_-]+)\.json(\?.*)?$/;

// The fields of an entity that a page never gets: password / file values a form sent to an entity that notifies
// (#108, the inbox). `files` are file fields shown only as a file the server stored (showFiles: a logged-in or dev view).
function hiddenFieldsOf(schema, entity, { showFiles = false } = {}) {
    const none = { hide: [], files: [] };
    if (!schema || !(schema.get(entity) || []).some(f => f.notify)) return none;
    const hide = new Set(), files = new Set();
    for (const f of (schema.allForms && schema.allForms.get(entity)) || []) {
        for (const n of f.secret || []) {
            if (showFiles && f.types && f.types[n] === 'file') files.add(n); else hide.add(n);
        }
    }
    for (const n of hide) files.delete(n);
    return { hide: Array.from(hide), files: Array.from(files) };
}

// Answers one data-t-source href from the project's data, as SSR does: filters, _sort / _order / _limit / _offset /
// _fields (in the DB layer), the _limit cap, _total, hidden fields and the single record of _limit=1.
//   db: { find(entity, filters), count(entity, filters) }
//   maxLimit: the effective cap (0 = none), or a function returning it (read only for a valid href)
//   hiddenFields: async (entity) => { hide, files }
//   timeZone: the site's time zone, for the date conditions of _created_at / _updated_at (#122)
//   feeds: a Feeds (engine/server/feeds.cjs) answering external feed hrefs (#150); without it they give null
// Returns null for an href that is not a project data source.
async function fetchSource(href, { db, maxLimit = 0, hiddenFields, timeZone, feeds = null, logger = () => {} }) {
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
        const filters = Bracify.expandDateFilters(Object.fromEntries(url.searchParams), timeZone);
        const cap = typeof maxLimit === 'function' ? maxLimit() : maxLimit;

        // A present _limit that is negative or not a number (-1 = unlimited in SQLite, "abc") is clamped too;
        // an empty / unresolved-placeholder _limit is ignored by the DB layer and stays uncapped.
        if (cap > 0 && filters._limit !== undefined && filters._limit !== '' && !/[{}]/.test(filters._limit)) {
            const asked = parseInt(filters._limit, 10);
            if (!(asked >= 0 && asked <= cap)) filters._limit = String(cap);
        }

        // One-record data (#149) is that one record whatever the `id` condition says (also an empty or unresolved one)
        if ('id' in filters && db.singleId && await db.singleId(entity)) delete filters.id;
        const results = await db.find(entity, filters);
        // A password / file value that a form sent is never handed to a page (it would travel in the page state, even
        // when the page does not show it)
        const hidden = hiddenFields ? await hiddenFields(entity) : { hide: [], files: [] };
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
            const total = paged ? await db.count(entity, filters) : results.length;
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

module.exports = { VALID_HREF, hiddenFieldsOf, fetchSource, stateElement, injectIntoHead };

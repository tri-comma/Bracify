// Resolving data-t-source the way SSR does, shared by the server and the CLI build (#145), and the page state
// that carries the resolved data to the client engine (#146).

const crypto = require('crypto');
const schemaScanner = require('./schema-scanner.cjs');
const uploads = require('./uploads.cjs');
const Bracify = require('../lib/engine.cjs');
const { isFeedHref } = require('./feeds.cjs');
const { secretNames, searchView } = require('./secret-names.cjs');
const { plainName, isEveryField } = require('./name-patterns.cjs');
const ownership = require('./ownership.cjs');
const { logText } = require('./log-text.cjs');

// On a record: the password fields that were taken out of it (secretNames). A symbol, so the copies made for a list keep it and
// the page state does not have it.
const WITHHELD = Symbol('withheld passwords');

const VALID_HREF = /^(\/|\\)?_sys(\/|\\)data(\/|\\)([a-zA-Z0-9_-]+)\.json(\?.*)?$/;

// The names of the password and file inputs in the forms of an entity: { passwords, files, all }, or null when the forms are not
// known (which is not the same as an entity without such inputs)
function fieldNamesOf(schema, entity) {
    const known = schema && (schema.nameForms || schema.allForms);
    if (!known) return null;
    const forms = known.get(entity) || [];
    const all = new Set(forms.flatMap(f => [...(f.secret || []), ...(f.secretOutside || [])]));
    const passwords = new Set(forms.flatMap(f => f.passwords || []));
    return { passwords: Array.from(passwords), files: Array.from(all).filter(n => !passwords.has(n)), all: Array.from(all) };
}

// The names of the inputs of an entity that are chosen from (a <select>, a checkbox): in every form that has them (choices), or typed in
// another form (mixed)
function choiceNamesOf(schema, entity) {
    const forms = (schema && schema.nameForms && schema.nameForms.get(entity)) || [];
    const all = (key) => new Set(forms.flatMap(f => (f.entries ? f.entries[key] : [])).filter(n => !isEveryField(n)).map(plainName));
    const texts = all('texts'), chosen = Array.from(all('choices'));
    return { choices: chosen.filter(n => !texts.has(n)), mixed: chosen.filter(n => texts.has(n)) };
}

// The fields of an entity that a page does not get (`hide`, by the names of the inputs): the password fields, unless only the
// administrator can see the page (protectedPage), and for an entity that notifies (#108, the inbox) always the password fields and
// the file fields too. `files` are the file fields of such an entity shown only as a file the server stored (showFiles: a
// logged-in or dev view). `passwords`: the password fields in `hide`.
// `secret` (#125): the password / file fields of every form of the entity, which a keyword search never looks at; null when
// the forms are not known.
// Only for data with a creator or a data-t-read (#113): `access`, which records the visitor gets, see accessOf in ownership.cjs; without a viewer, as anyone who is not logged in.
// `given`: the fields in `hide` that the page gets all the same, but not for conditions: the files of a member's own records.
function hiddenFieldsOf(schema, entity, { showFiles = false, protectedPage = false, viewer = null, usesMembers = true } = {}) {
    const names = fieldNamesOf(schema, entity);
    if (!names) return { hide: [], files: [], secret: null, passwords: [] };
    const access = ownership.accessOf(schema, entity, { viewer, usesMembers });
    const notifies = (schema.get(entity) || []).some(f => f.notify);
    const passwords = notifies || !protectedPage ? names.passwords : [];
    const given = notifies && !showFiles && access.reach === 'own' ? names.files : [];
    return {
        hide: [...passwords, ...(notifies && !showFiles ? names.files : [])],
        files: notifies && showFiles ? names.files : given,
        secret: names.all,
        passwords,
        ...(access.isRecorded || access.level ? { given, access } : {})
    };
}

// --- Conditions on fields that the page does not get (docs/ja/data-api.md "パスワードの項目") ---
const NOT_CONDITIONS = new Set(['_limit', '_offset', '_sort', '_order', '_fields', '_q', '_q_in']);
const hasBraces = (v) => v.includes('{') && v.includes('}');

// Splits conditions into `rest` and `checks` ([name, value]: exact matches of password fields). null when a condition on a hidden
// field cannot be used: another operator, a parent or a part of the field, an empty or unresolved value, the same name twice.
function splitConditions(filters, { hide, passwords = [] }, { unresolved = (key) => hasBraces(filters[key]), repeated = () => false } = {}) {
    const hidden = secretNames(hide), usable = secretNames(passwords);
    const rest = [], checks = [];
    for (const [key, value] of Object.entries(filters)) {
        const m = /^(.+):(ne|gt|gte|lt|lte)$/.exec(key);
        if (NOT_CONDITIONS.has(key) || !hidden.touches(m ? m[1] : key)) { rest.push([key, value]); continue; }
        if (m || !usable.isField(key) || typeof value !== 'string' || !value || unresolved(key) || repeated(key)) return null;
        checks.push([key, value]);
    }
    return { rest: Object.fromEntries(rest), checks };
}

// The unresolved and repeated conditions of a data source, read from its query string as it is: braces a visitor typed arrive
// encoded there (see sourceFilters in engine.cjs)
function writtenConditions(search) {
    const parts = search.replace(/^\?/, '').split('&').map(part => ({ part, name: (Array.from(new URLSearchParams('&' + part).keys())[0]) }));
    return {
        unresolved: (key) => parts.some(p => p.name === key && hasBraces(p.part)),
        repeated: (key) => parts.filter(p => p.name === key).length > 1
    };
}

// Whether the values of the checks are those of the record. attempts: { limiter, key, seen } counts the wrong ones of a client
// (`seen`, a Set made for the request: a source is counted once in it); from the limit on, the right value is refused too. Everything here is
// synchronous, so that requests at the same time cannot pass the limit together.
function passwordsMatch(record, checks, attempts, source) {
    if (attempts && attempts.limiter.isBlocked(attempts.key)) return false;
    const digest = (v) => crypto.createHash('sha256').update(v).digest();
    let same = true;
    for (const [name, value] of checks) {
        const stored = name.split('.').reduce((o, k) => o !== null && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined, record);
        const plain = ['string', 'number', 'boolean'].includes(typeof stored);
        if (!crypto.timingSafeEqual(digest(plain ? String(stored) : ''), digest(value))) same = false;
    }
    if (!same && attempts && !attempts.seen.has(source)) {
        attempts.seen.add(source);
        attempts.limiter.recordFailure(attempts.key);
    }
    return same;
}

// The conditions of a delete that anyone may send, or null when it must not delete anything. Here an empty value is a
// condition too, and `*` is an ordinary character (see the driver's _delete).
async function publicDeleteFilters(entity, filters, { db, hidden, attempts }) {
    const split = hidden.secret === null ? null : splitConditions(filters, hidden);
    if (!split || !split.checks.length) return split && filters;
    const conditions = Object.entries(split.rest).map(([key, value]) => { const m = /^(.+):(ne|gt|gte|lt|lte)$/.exec(key); return [m ? m[1] : key, m ? m[2] : undefined, String(value)]; });
    const found = (await db.find(entity, split.rest)).filter(r => conditions.every(([name, op, value]) => Bracify.matchCondition(r, name, op, value, false)));
    if (found.length !== 1 || !passwordsMatch(found[0], split.checks, attempts, 'DELETE ' + entity)) return null;
    return { ...split.rest, id: String(found[0].id) };
}

// What hiddenFieldsOf returned for several entities as one: what is hidden for any of them is hidden
function joinHidden(list) {
    const all = (key) => Array.from(new Set(list.flatMap(h => h[key])));
    const accesses = list.map(h => h.access).filter(Boolean);
    return {
        hide: all('hide'), files: all('files'), secret: list.some(h => h.secret === null) ? null : all('secret'), passwords: all('passwords'),
        ...(accesses.length && { access: { ...accesses[0], isRecorded: accesses.some(a => a.isRecorded), reach: ['none', 'own'].find(reach => accesses.some(a => a.reach === reach)) || 'all' } })
    };
}

// The conditions of a data source on the creator (#113), taken out of `filters` (changed in place): { isBlocked, isMine }.
// Only `_mine=true` can be used; any other one, and every one on `_created_by`, finds nothing.
function takeOwnerConditions(filters, repeated) {
    let isBlocked = false, isMine = false;
    if (filters._sort !== undefined && ownership.isOwnerField(filters._sort)) { delete filters._sort; delete filters._order; }
    for (const key of Object.keys(filters)) {
        if (NOT_CONDITIONS.has(key) || !ownership.isOwnerField(key.replace(/:(ne|gt|gte|lt|lte)$/, ''))) continue;
        if (key === ownership.MINE && filters[key] === 'true' && !repeated(key)) isMine = true;
        else isBlocked = true;
        delete filters[key];
    }
    return { isBlocked, isMine };
}

// A data source that the project's own code gives (#109, docs/ja/hooks.md): the code gets the conditions without those that start with "_",
// which are applied to the list it returns, as for an external feed. data-t-read and the creator cannot be told for its records, so
// a source with a data-t-read is for the administrator.
async function fetchCodeSource(read, name, search, { maxLimit, hiddenFields, failedEntities, limitedEntities, logger }) {
    const list = (items, total = items.length) => Object.defineProperty(items, '_total', { value: total, writable: true, configurable: true });
    const written = writtenConditions(search);
    try {
        if (limitedEntities) limitedEntities.add(name); // the data of the same name says nothing about this one (judgeRequired)
        const access = hiddenFields && (await hiddenFields(name)).access;
        if (access && access.reach !== 'all') return list([]);
        const query = Object.fromEntries(Array.from(new URLSearchParams(search)).filter(([key]) => !key.startsWith('_') && !written.unresolved(key)));
        const value = await read(query);
        logger(`[Bracify] SSR Fetch: ${name} (data source) -> ${Array.isArray(value) ? value.length : 1} items`);
        if (!Array.isArray(value)) return value;
        const cap = typeof maxLimit === 'function' ? maxLimit() : maxLimit;
        const parts = search.replace(/^\?/, '').split('&').filter(part => NOT_CONDITIONS.has(Array.from(new URLSearchParams('&' + part).keys())[0])).map(part => {
            const [key, asked] = Array.from(new URLSearchParams('&' + part))[0];
            if (key !== '_limit' || !cap || !asked || /[{}]/.test(part)) return part;
            const n = parseInt(asked, 10);
            return n >= 0 && n <= cap ? part : `_limit=${cap}`;
        });
        const result = parts.length ? Bracify.filterLocalData(value, '?' + parts.join('&'), false) : value;
        return Array.isArray(result) && typeof result._total !== 'number' ? list(result) : result;
    } catch (e) {
        if (failedEntities) failedEntities.add(name);
        return list([]);
    }
}

// Answers one data-t-source href from the project's data, as SSR does: filters, _sort / _order / _limit / _offset /
// _fields (in the DB layer), the _limit cap, _total, hidden fields and the single record of _limit=1.
//   db: { find(entity, filters, options), count(entity, filters, options) }
//   maxLimit: the effective cap (0 = none), or a function returning it (read only for a valid href)
//   hiddenFields: async (entity) => what hiddenFieldsOf returns
//   attempts: the limit on wrong passwords in conditions (see passwordsMatch); without it nothing is counted (the build)
//   timeZone: the site's time zone, for the date conditions of _created_at / _updated_at (#122)
//   feeds: a Feeds (engine/server/feeds.cjs) answering external feed hrefs (#150); without it they give null
//   failedEntities: a Set that takes the entities whose routed database could not be opened, or whose forms could not be read
//     (for judgeRequired, #127)
//   codeSource: (name) => null, or the data source that the project's own code gives that name (#109): async (query) => its value.
//     It goes before the data of the same name, also when it cannot run
//   limitedEntities: a Set that takes the entities of which the visitor gets only some records, or none (data-t-read, #113)
// Returns null for an href that is not a project data source, and an empty list when it is not known which fields are passwords
// (as when the database cannot be read).
async function fetchSource(href, { db, maxLimit = 0, hiddenFields, timeZone, feeds = null, failedEntities = null, limitedEntities = null, attempts = null, codeSource = null, logger: log = () => {} }) {
    const logger = (line) => log(logText(line)); // names and hrefs may come from the visitor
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
        const readCode = codeSource && codeSource(entity);
        if (readCode) return await fetchCodeSource(readCode, entity, url.search, { maxLimit, hiddenFields, failedEntities, limitedEntities, logger });
        let filters = Bracify.sourceFilters(url.search, timeZone);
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
        if (hidden.secret === null) {
            if (failedEntities) failedEntities.add(entity);
            logger(`[Bracify] ${entity}: not read, because the forms of the project could not be read and its password fields are not known`);
            return Object.defineProperty([], '_total', { value: 0, writable: true, configurable: true });
        }
        const names = secretNames(hidden.hide);
        const conditions = Object.keys(filters).filter(k => !NOT_CONDITIONS.has(k));
        const written = writtenConditions(url.search);
        // Which records the visitor gets (#113), and whether the page gets _mine
        const access = hidden.access || { isRecorded: false, reach: 'all', memberId: '' };
        const mine = access.isRecorded ? takeOwnerConditions(filters, written.repeated) : { isBlocked: false, isMine: false };
        if (access.reach !== 'all' && limitedEntities) limitedEntities.add(entity);
        const creator = access.reach === 'own' || mine.isMine ? access.memberId : undefined;
        const asked = access.isRecorded && filters._fields && !hasBraces(filters._fields) ? filters._fields.split(',').map(f => f.trim()) : null;
        const showsMine = access.isRecorded && (!asked || asked.includes(ownership.MINE));

        // A search finds nothing when every field is secret (#125), and never looks at the creator
        const plain = searchView(hidden.secret);
        const view = plain && ((record) => ownership.hideCreator(plain(record), access.isRecorded));
        let blocked = !view && Bracify.searchOf(filters) !== null, read = !blocked;
        if (blocked) logger(`[Bracify] ${entity}: a search (_q) finds nothing, because its password and file fields are every field`);

        if (mine.isBlocked || access.reach === 'none' || creator === '') { blocked = true; read = false; }
        const options = creator === undefined ? { view } : { view, creator };

        // A field the page does not get is no way to sort, and a condition on one finds nothing: the visitor could work out its value
        // from the order or the number of records. The exception (a login the author made): when the other conditions leave
        // exactly one record, the exact value of a password field may be asked for.
        if (filters._sort !== undefined && names.touches(filters._sort)) { delete filters._sort; delete filters._order; }
        const split = splitConditions(filters, hidden, written);
        if (!split) { blocked = true; read = false; }
        else if (split.checks.length && !blocked) {
            const { _limit, _offset, _sort, _order, _fields, ...others } = split.rest;
            // Without _q_in, a search looks only at the _fields
            const projected = _fields !== undefined && Bracify.searchOf(filters) !== null;
            const found = await db.find(entity, { ...others, ...(projected ? { _fields } : {}), _limit: '2' }, options);
            const record = projected && found.length === 1 ? (await db.find(entity, { id: String(found[0].id) }, options))[0] : found[0];
            if (found.length === 1 && record && passwordsMatch(record, split.checks, attempts, href)) {
                // Only the record that was checked, also when the data changes meanwhile
                filters = { ...split.rest, ...(record.id === undefined ? {} : { id: String(record.id) }) };
            } else blocked = true;
        }
        // Whose a record is can be told only from fields that `_fields` may leave out
        const whole = asked && showsMine && access.memberId ? { ...filters, _fields: [...asked, ownership.CREATOR, '_created_at'].join(',') } : filters;
        const results = blocked ? [] : await db.find(entity, whole, options);
        // Asked right after the read: the database may be back later, but this answer did not come from it. When nothing was
        // read, the database may simply not be open yet.
        if (failedEntities && read && db.routeFailed && db.routeFailed(entity)) failedEntities.add(entity);
        if (Array.isArray(results)) {
            for (const r of results) {
                const isMine = ownership.isCreator(r, access.memberId);
                ownership.hideCreator(r, access.isRecorded);
                if (showsMine) r[ownership.MINE] = isMine;
                if (whole !== filters && !asked.includes('_created_at')) delete r._created_at;
            }
        }
        // A field the page does not get is taken out here (it would travel in the page state, even when the page does not show it)
        if ((hidden.hide.length || hidden.files.length) && Array.isArray(results)) {
            const given = hidden.given || [], out = given.length ? secretNames(hidden.hide.filter(n => !given.includes(n))) : names;
            const files = secretNames(hidden.files), withheld = secretNames(hidden.passwords || []);
            // A file field's value is handed over only as the file this server stored (never any other value)
            for (const r of results) files.strip(out.strip(r), { keep: (v) => !!uploads.idOfValue(v) });
            if (hidden.passwords && hidden.passwords.length) for (const r of results) r[WITHHELD] = withheld;
        }
        // _total: matches before _limit/_offset (a meta property like _length, not a record field)
        if (Array.isArray(results)) {
            const paged = ['_limit', '_offset'].some(k => filters[k] !== undefined && filters[k] !== '');
            const total = blocked ? 0 : typeof results._total === 'number' ? results._total : paged ? await db.count(entity, filters, options) : results.length;
            Object.defineProperty(results, '_total', { value: total, writable: true, configurable: true });
        }
        // The names of the conditions only: a value may be a password
        logger(`[Bracify] SSR Fetch: ${entity}${conditions.length ? ` (${conditions.join(', ')})` : ''} -> ${results ? (Array.isArray(results) ? results.length : 1) : 0} items`);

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
//   limitedEntities: what fetchSource recorded in the same render. A visitor who may not see all of the data is not told about its file
//   warned: a Set of the feeds already warned about
async function judgeRequired(sources, { db, failedEntities, limitedEntities = new Set(), isMock = () => false, warned = new Set(), logger = () => {} }) {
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
        const failed = failedEntities.has(match[4]) || (s.state === 'empty' && !limitedEntities.has(match[4]) && await hasBrokenFile(db, match[4]));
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

// Adds html at the end of the <head> of a finished document
function appendToHead(document, html) {
    document.head.insertAdjacentHTML('beforeend', html);
}

module.exports = { WITHHELD, VALID_HREF, fieldNamesOf, choiceNamesOf, hiddenFieldsOf, joinHidden, publicDeleteFilters, fetchSource, judgeRequired, stateElement, appendToHead };

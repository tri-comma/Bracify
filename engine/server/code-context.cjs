// What the code of a project gets (#109, docs/ja/hooks.md): the record, ctx, and the data it may read; and what is taken over from the
// record that a hook returns.
const { CodeError, MAX_MESSAGE, ROW, jsonCopy } = require('./project-code.cjs');
const { statesOf, walkKey, isAlways, isObj } = require('./name-patterns.cjs');
const { secretNames, searchView } = require('./secret-names.cjs');
const ownership = require('./ownership.cjs');
const ssrData = require('./ssr-data.cjs');
const schemaScanner = require('./schema-scanner.cjs');
const Bracify = require('../lib/engine.cjs');

const CONTROL = ['_limit', '_offset', '_sort', '_order', '_fields', '_q', '_q_in'];
const isId = (v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
const hasBraces = (v) => v.includes('{') && v.includes('}');
const clone = (v) => JSON.parse(JSON.stringify(v));

// What the forms say about the fields of some data
function fieldsOf(schema, entity) {
    const { passwords, files } = ssrData.fieldNamesOf(schema, entity);
    return {
        passwords, files, kept: [...passwords, ...files],
        secret: secretNames(passwords),
        isRecorded: ownership.isRecorded(schema, entity),
        notifies: (schema.get(entity) || []).some(f => f.notify)
    };
}

// A record as the code sees it: without the passwords and who made it. _mine: see ownership.cjs
function shownRecord(record, { secret, isRecorded }, memberId) {
    const isMine = ownership.isCreator(record, memberId);
    const out = secret.strip(ownership.hideCreator(clone(record), isRecorded));
    if (isRecorded) out[ownership.MINE] = isMine;
    return out;
}

// --- Reading (ctx.data.get / find) ---

// deps: db, schema (the scanned forms), memberId, timeZone. check(): throws when ctx may not be used any more
function createReader({ db, schema, memberId, timeZone }, check) {
    const nameOf = (name) => {
        check();
        if (!schemaScanner.isValidEntityName(name)) throw new CodeError('dataName', { name: String(name) });
        return name;
    };
    const opened = (name) => { if (db.routeFailed(name)) throw new CodeError('database', { name }); };

    // The conditions as the Data API has them; every one that it would leave out, or that could tell a hidden field, is an error
    const filtersOf = (query, fields) => {
        if (!isObj(query)) throw new CodeError('query');
        const filters = {};
        let isMine = false;
        for (const [key, value] of Object.entries(query)) {
            const isText = typeof value === 'string' && value.trim() !== '' && !hasBraces(value);
            if (!key || !(isText || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))) throw new CodeError('condition', { name: key });
            const text = String(value), field = key.replace(/:(ne|gt|gte|lt|lte)$/, '');
            if (key === ownership.MINE && text === 'true') { isMine = true; continue; }
            if (key === '_limit' || key === '_offset') { if (!/^\d{1,15}$/.test(text)) throw new CodeError('condition', { name: key }); }
            const names = key === '_sort' ? [text] : key === '_q_in' ? text.split(',').map(n => n.trim()) : CONTROL.includes(key) ? [] : [field];
            for (const name of names) if (ownership.isOwnerField(name) || fields.secret.touches(name)) throw new CodeError('conditionName', { name });
            filters[key] = text;
        }
        return { filters: Bracify.expandDateFilters(filters, timeZone), isMine };
    };

    return {
        async get(name, id) {
            nameOf(name);
            if (!isId(id)) throw new CodeError('dataId');
            const record = await db.read(name, id);
            opened(name);
            check();
            return record && shownRecord(record, fieldsOf(schema, name), memberId);
        },
        async find(name, ...rest) {
            nameOf(name);
            const fields = fieldsOf(schema, name);
            const { filters, isMine } = filtersOf(rest.length ? rest[0] : {}, fields);
            if (isMine && (!fields.isRecorded || !memberId)) return [];
            const view = searchView(ssrData.fieldNamesOf(schema, name).all);
            if (!view && Bracify.searchOf(filters)) return []; // every field is hidden from a search
            const options = { literal: true, view: view && ((r) => ownership.hideCreator(view(r), fields.isRecorded)), ...(isMine ? { creator: memberId } : {}) };
            // Whose a record is can be told only from fields that _fields may leave out
            const asked = filters._fields ? filters._fields.split(',').map(f => f.trim()) : null;
            if (asked && fields.isRecorded) filters._fields = [...asked, ownership.CREATOR, '_created_at'].join(',');
            const records = await db.find(name, filters, options);
            opened(name);
            check();
            return records.map(r => {
                const out = shownRecord(r, fields, memberId);
                if (asked && fields.isRecorded) for (const key of [ownership.MINE, '_created_at']) if (!asked.includes(key)) delete out[key];
                return out;
            });
        }
    };
}

// --- ctx ---

// life: { isOver } (see ProjectCode.run). user: { role, id, name, email } or null
function sourceContext({ query, user, life, ...deps }) {
    const check = () => { if (life.isOver) throw new CodeError('ended'); };
    return { query, user, data: createReader(deps, check) };
}

// The ctx of a hook. `asked` collects what the hook asked for: { rejected: { message, field } | null, failed: an Error | null, adds: [] }.
// Kept there and not only thrown, so that a try / catch in the hook cannot undo it. self: { entity, id } of the record being written
function hookContext({ action, before, user, life, self, isAfter = false, asked, ...deps }) {
    const check = () => { if (life.isOver) throw new CodeError('ended'); };
    const onlyBefore = (name) => { check(); if (isAfter) throw new CodeError('notInAfter', { name }); };
    const addOf = (entity, id, field, amount, options) => {
        const { min, message } = options === undefined ? {} : isObj(options) ? options : (() => { throw new CodeError('amount'); })();
        if (!schemaScanner.isValidEntityName(entity)) throw new CodeError('dataName', { name: String(entity) });
        if (!isId(id) || id === '') throw new CodeError('dataId');
        if (!Number.isFinite(amount) || (min !== undefined && !Number.isFinite(min))) throw new CodeError('amount');
        if (self.id !== undefined && entity === self.entity && String(id) === String(self.id)) throw new CodeError('addSelf');
        if (typeof field !== 'string' || !field || field === 'id' || field.startsWith('_') || secretNames(fieldsOf(deps.schema, entity).kept).kindOf(field)) throw new CodeError('addField', { name: String(field) });
        if (!deps.db.isBuiltIn(entity)) throw new CodeError('addRouted', { name: entity });
        return { entity, id: String(id), field, amount, min, message: message === undefined ? undefined : textOf(message) };
    };
    return {
        action, before, user,
        reject(message, field) {
            onlyBefore('reject');
            if (!asked.rejected) {
                // Noted first: a message that cannot be made into a text throws, and the write is refused all the same
                asked.rejected = { message: '', field: typeof field === 'string' && field ? field : null };
                asked.rejected.message = textOf(message);
            }
            throw new Error(`rejected: ${asked.rejected.message}`);
        },
        data: {
            ...createReader(deps, check),
            add(...args) {
                onlyBefore('data.add');
                try { asked.adds.push(addOf(...args)); } catch (e) { asked.failed = asked.failed || e; throw e; }
            }
        }
    };
}
const textOf = (message) => Array.from(String(message === undefined || message === null ? '' : message).toWellFormed()).slice(0, MAX_MESSAGE).join('');

// --- The record of beforeWrite ---

// Marks the rows of the lists that hold a kept field with their place, so that it is known later which one is which (changed in place)
function markRows(value, states, top = true, place = '') {
    if (!states.length || value === null || typeof value !== 'object') return value;
    for (const key of Object.keys(value)) {
        const r = Array.isArray(value) ? { next: states } : top && isAlways(key) ? { hit: true } : walkKey(states, key, top);
        if (r.hit || !r.next.length || value[key] === null || typeof value[key] !== 'object') continue;
        if (Array.isArray(value)) value[key][ROW] = `${place}/${key}`;
        markRows(value[key], r.next, false, `${place}/${key}`);
    }
    return value;
}

// Takes the kept fields (passwords, files) of `next` back to what they are in `full`. Lists: each row gets those of the row it came
// from. Changed in place. place: that of `full`, as in markRows
function keepFields(full, next, states, top = true, place = '') {
    for (const key of new Set([...Object.keys(full), ...Object.keys(next)])) {
        if (top && isAlways(key)) continue;
        const r = walkKey(states, key, top), has = Object.prototype.hasOwnProperty.call(full, key);
        if (r.hit) { if (has) next[key] = full[key]; else delete next[key]; }
        else if (r.next.length) {
            const kept = keepValue(has ? full[key] : undefined, next[key], r.next, `${place}/${key}`);
            if (kept === undefined) delete next[key]; else next[key] = kept;
        }
    }
    return next;
}
const holdsKept = (value, states) => value !== null && typeof value === 'object' && (Array.isArray(value)
    ? value.some(v => holdsKept(v, states))
    : Object.keys(value).some(key => { const r = walkKey(states, key, false); return r.hit || (r.next.length > 0 && holdsKept(value[key], r.next)); }));
function keepValue(full, next, states, place) {
    const unclear = () => new CodeError('rows', { at: place.slice(1).replace(/\//g, '.') });
    if (Array.isArray(next)) {
        const rows = new Map((Array.isArray(full) ? full : []).map((row, i) => [`${place}/${i}`, row]));
        const used = new Set(next.map(row => (isObj(row) ? row[ROW] : undefined)).filter(mark => rows.has(mark)));
        // A row that is gone was taken out, unless there is one of which nobody knows where it came from
        if (next.some(row => !isObj(row) || !used.has(row[ROW])) && Array.from(rows).some(([mark, row]) => !used.has(mark) && holdsKept(row, states))) throw unclear();
        return next.map(row => {
            if (!isObj(row)) return row;
            const from = used.has(row[ROW]) && isObj(rows.get(row[ROW])) ? rows.get(row[ROW]) : {};
            return keepFields(from, row, states, false, row[ROW]);
        });
    }
    if (isObj(next)) return keepFields(isObj(full) ? full : {}, next, states, false, place);
    if (!holdsKept(full, states)) return next;
    // The group or list with the field is gone or something else: what the code cannot see stays
    if (Array.isArray(full)) throw unclear();
    return keepFields(full, {}, states, false, place);
}

// What beforeWrite gets. full: the record as it would be saved; before: the stored one, or null
function givenRecord(full, before, fields, memberId) {
    const out = shownRecord(full, fields, memberId);
    for (const key of Object.keys(out)) if (key.startsWith('_')) delete out[key];
    if (!before && fields.notifies) delete out.received_at;
    if (before) for (const [key, value] of Object.entries(shownRecord(before, fields, memberId))) if (key.startsWith('_')) out[key] = value;
    return markRows(out, statesOf(fields.kept));
}

// What is saved: the fields that the hook returned, with those that it cannot change as they are in `full`
function takenRecord(returned, full, fields) {
    if (!isObj(returned)) throw new CodeError('resultObject');
    const next = keepFields(full, jsonCopy(returned), statesOf(fields.kept));
    const isFixed = (key) => key === 'id' || key.startsWith('_') || (fields.notifies && key === 'received_at');
    const out = {};
    for (const key of Object.keys(full)) if (isFixed(key)) out[key] = full[key];
    for (const key of Object.keys(next)) if (!isFixed(key)) out[key] = next[key];
    return clone(out); // (without the marks of the rows)
}

module.exports = { fieldsOf, shownRecord, sourceContext, hookContext, givenRecord, takenRecord };

// The fields of an entity for Studio's export and import (docs/ja/data-transfer.md): the columns of a CSV, the type of each and the
// text of a cell, and the password and file fields, which are never exported or imported. No side effects.
const scanner = require('./schema-scanner.cjs');
const uploads = require('./uploads.cjs');
const { RECORD_META } = require('../lib/engine.cjs');
const { fieldNamesOf, choiceNamesOf } = require('./ssr-data.cjs');
const { secretNames } = require('./secret-names.cjs');
const ownership = require('./ownership.cjs');
const { segmentsOf, isAlways, isObj, isEveryField, statesOf, walk, MAX_KEY } = require('./name-patterns.cjs');
const { UNSAFE_NAMES, guard, guardNumber } = require('./transfer-format.cjs');

const MAX_GROUP = 200; // a group with more names than this (over all records) stays one column
const own = (o, k) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const valueAt = (record, path) => path.reduce(own, record);
const isBlank = (v) => v === undefined || v === null || v === '';
const isNumber = (s) => /^\d+$/.test(s);
// Whether a key can be a part of a column name like `meta.isbn`
const isPart = (key) => key !== '' && !isNumber(key) && !/[.[\]]/.test(key) && !UNSAFE_NAMES.has(key);

// The shapes of a date, a time ... as a form saves them. Such a cell gets no "'", so that a spreadsheet can sort and calculate with it.
const DATE_SHAPES = { date: /^\d{4}-\d{2}-\d{2}$/, time: /^\d{2}:\d{2}$/, 'datetime-local': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/ };
const DATE_TYPES = ['date', 'time', 'datetime-local', 'month', 'week'];

// Names given by the forms, compared with those of a file: spaces around a name, and upper and lower case, make no difference
function looseNames(names) {
    const start = statesOf([...names, ...names.map(n => n.split('.').map(s => s.trim()).join('.').trim())]);
    const step = (states, key, top) => {
        if (!states.length || (top && isAlways(key))) return { hit: false, next: [] };
        if (key.length > MAX_KEY) return { hit: true, next: [] };
        return walk(states, segmentsOf(key).map(s => s.trim()).filter(Boolean), top, 'loose');
    };
    // Takes the fields out of a value (changed in place) that belongs at `path`: found(name, value, the keys that lead to it) for each
    const takeOut = (value, path, found) => {
        let states = start;
        path.forEach((key, i) => { states = step(states, key, i === 0).next; });
        const visit = (v, at, top, base, keys) => {
            if (!at.length || v === null || typeof v !== 'object') return;
            if (Array.isArray(v)) { v.forEach((item, i) => visit(item, at, false, base, [...keys, String(i)])); return; }
            for (const key of Object.keys(v)) {
                const name = base ? `${base}.${key}` : key;
                const r = step(at, key, top);
                if (r.hit) { found(name, v[key], [...keys, key]); delete v[key]; } else visit(v[key], r.next, false, name, [...keys, key]);
            }
        };
        visit(value, states, path.length === 0, path.join('.'), path);
        return value;
    };
    return { has: (name) => step(start, name, true).hit, takeOut };
}

// Who made a record is never in a file and never on the screen (#113).
// schema: scanProjectWriteSchema() of the project. scanned: the fields that scan() found for the entity. records: all of its records.
function describeEntity({ schema, entity, scanned = [], records }) {
    const names = fieldNamesOf(schema, entity);
    const isRecorded = ownership.isRecorded(schema, entity);
    const withoutCreator = (record) => ownership.hideCreator({ ...record }, isRecorded);
    const extra = (type) => scanned.filter(f => f.type === type).map(f => f.name);
    const passwords = Array.from(new Set([...names.passwords, ...extra('password')]));
    const files = Array.from(new Set([...names.files, ...extra('file')])).filter(n => !passwords.includes(n));
    const forms = schema.get(entity) || [];
    const plan = scanner.buildTypePlan(forms);
    const passwordNames = secretNames(passwords), fileNames = secretNames(files);
    const labels = new Map(); // the text of a label -> the names of its fields
    for (const f of (schema.allForms && schema.allForms.get(entity)) || []) {
        for (const [name, label] of Object.entries(f.labels)) {
            const text = label.replace(/\s+/g, ' ').trim().toLowerCase();
            if (!labels.has(text)) labels.set(text, new Set());
            labels.get(text).add(name);
        }
    }

    // The names of the forms and of the data as one tree
    const newNode = (path) => {
        const name = path.join('.');
        return { path, name, children: new Map(), seen: 0, group: true, kinds: new Set(), form: false, isPassword: passwordNames.kindOf(name) === 'secret', isFile: fileNames.kindOf(name) === 'secret' };
    };
    const childOf = (node, key) => {
        if (!node.children.has(key)) node.children.set(key, newNode([...node.path, key]));
        return node.children.get(key);
    };
    const root = newNode([]);
    for (const f of forms) {
        for (const name of f.fields.keys()) {
            const segs = name.split('.');
            if (name === 'id' || !isPart(segs[0]) || (isRecorded && ownership.isOwnerField(name))) continue;
            const end = segs.findIndex(s => !isPart(s)); // tags.0.x: the list is one column
            let node = root;
            for (const seg of end < 0 ? segs : segs.slice(0, end)) node = childOf(node, seg);
            node.form = true;
        }
    }
    const visit = (node, value) => {
        if (value === undefined) return;
        node.seen++;
        if (value !== null && value !== '') node.kinds.add(typeof value);
        if (!node.group || node.isPassword || node.isFile) return;
        const keys = isObj(value) ? Object.keys(value) : [];
        let shown = 0;
        for (const key of keys) {
            if (!isPart(key)) { node.group = false; break; }
            const child = childOf(node, key);
            if (!child.isPassword) shown++;
            visit(child, value[key]);
        }
        if (!shown || node.children.size > MAX_GROUP) node.group = false;
    };
    for (const record of records.map(withoutCreator)) {
        for (const key of Object.keys(record)) if (key !== 'id' && !RECORD_META.includes(key)) visit(childOf(root, key), record[key]);
    }
    const tops = Array.from(root.children.keys());

    const typeOf = (name, kinds) => {
        const planned = plan.get(name);
        const inData = kinds.size === 1 ? { number: 'number', boolean: 'checkbox', object: 'json' }[Array.from(kinds)[0]] || 'text' : 'text';
        const kind = (planned && planned.kind) || inData;
        const html = new Set(forms.filter(f => f.fields.has(name)).map(f => f.fields.get(name).type));
        return { kind, inForm: !!planned, format: kind === 'text' && html.size === 1 && DATE_TYPES.includes(Array.from(html)[0]) ? Array.from(html)[0] : '' };
    };
    // A value without its passwords (a copy, when there may be any inside it)
    const holds = passwords.length > 0;
    const shownValue = (path, value) => {
        if (!holds || value === null || typeof value !== 'object') return value;
        const copy = {};
        let at = copy;
        path.forEach((key, i) => { at = at[key] = i === path.length - 1 ? structuredClone(value) : {}; });
        passwordNames.strip(copy);
        return valueAt(copy, path);
    };
    const describe = (name, path, node) => ({ name, path, isFile: !!(node && node.isFile), ...typeOf(name, node ? node.kinds : new Set(records.map(r => valueAt(withoutCreator(r), path)).filter(v => !isBlank(v)).map(v => typeof v))) });

    const columns = [], targets = [];
    const add = (node, top) => {
        if (node.isPassword) return;
        const inner = Array.from(node.children.values()).filter(c => !c.isPassword);
        const dotted = top && tops.some(n => n.startsWith(node.name + '.')); // `a.b` is a name of its own here
        const open = inner.length > 0 && !dotted && (node.seen ? node.group : !node.form);
        const column = describe(node.name, node.path, node);
        if (!node.isFile) targets.push(open ? { ...column, kind: 'json', format: '' } : column);
        if (!open) { if (node.seen || node.form) columns.push(column); return; }
        for (const child of inner) add(child, false);
    };
    for (const node of root.children.values()) add(node, true);

    // The column of a name that the file brings. An existing name with a "." in it is that name, not a group.
    const known = new Map(targets.map(t => [t.name, t]));
    const columnOf = (name) => known.get(name) || describe(name, tops.includes(name) ? [name] : name.split('.'), null);

    return {
        forms, plan, labels, passwords, files, columns, targets, tops, columnOf, shownValue,
        passwordNames: looseNames(passwords), fileNames: looseNames(files),
        kept: secretNames([...passwords, ...files]), choices: choiceNamesOf(schema, entity),
        isRecorded, withoutCreator,
        withoutPasswords: (record) => withoutCreator(holds ? passwordNames.strip(structuredClone(record)) : record),
        // What the conversion and the checks depend on, for the fingerprint of a shown plan
        key: JSON.stringify([forms.map(f => [Array.from(f.fields), f.labels]), passwords, files, isRecorded])
    };
}

// Whether it is not known which fields are passwords: an input whose name is only "{ }" may be any of them
const allMayBePasswords = (info) => info.passwords.some(isEveryField);

// The text of a cell (the value without its passwords)
function cellText(value, column) {
    if (isBlank(value)) return '';
    if (typeof value === 'string') return DATE_SHAPES[column.format] && DATE_SHAPES[column.format].test(value) ? value : guard(value);
    if (typeof value === 'number') return guardNumber(value);
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (column.isFile && uploads.idOfValue(value)) return guard(String(value.name || ''));
    return JSON.stringify(value);
}

module.exports = { describeEntity, allMayBePasswords, cellText, valueAt, isBlank, isPart, DATE_TYPES };

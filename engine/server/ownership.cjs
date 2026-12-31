// Who a record belongs to (#113, docs/ja/data-api.md "作成者（_created_by）と _mine"): what the forms of the project declare about their
// data, the creator that the server records, and which fields a send of a visitor may write.
//
// A record made by a logged-in member gets `_created_by: { member, _created_at }`, with the _created_at of the record. That name is
// taken out of everything that is sent, at any depth, so only the server can make two times that are the same: a value that somebody
// put there before the declaration is no creator.
const { segmentsOf } = require('./name-patterns.cjs');

const CREATOR = '_created_by', MINE = '_mine';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v !== '';
const own = (o, k) => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

// Whether a field name is one of the two, or something inside one
const isOwnerField = (name) => [CREATOR, MINE].includes(String(name).split(/[.[\]]/).find(s => s.trim() !== '')?.trim().toLowerCase());

// --- The creator of a record ---

// Whether a value has the shape of one that the server recorded. Enough to keep it from a page, not to trust it
const isRecordedValue = (v) => isText(own(v, 'member')) && isText(own(v, '_created_at'));
// The id of the member who made the record, '' when it has no creator
const creatorOf = (record) => {
    const value = own(record, CREATOR);
    return isRecordedValue(value) && value._created_at === own(record, '_created_at') ? value.member : '';
};
const isCreator = (record, memberId) => isText(memberId) && creatorOf(record) === memberId;
// A record that stampCreate() has just given its times
const stampCreator = (record, memberId) => ({ ...record, [CREATOR]: { member: memberId, _created_at: record._created_at } });

// Takes what was sent for the two fields out of a body (changed in place)
const dropSent = (body) => {
    for (const key of Object.keys(body)) if (isOwnerField(key)) delete body[key];
    return body;
};
// An update never changes the creator, whatever is declared now (changed in place)
const keepCreator = (existing, record) => {
    if (creatorOf(existing)) record[CREATOR] = structuredClone(existing[CREATOR]);
    return record;
};
// Takes the creator that the server recorded out of a record that is shown (changed in place). isRecorded: the data declares it
const hideCreator = (record, isRecorded = false) => {
    if (!isObj(record)) return record;
    if (isRecorded || isRecordedValue(own(record, CREATOR))) delete record[CREATOR];
    if (isRecorded) delete record[MINE];
    return record;
};
// The record that an import writes: the creator of the stored one stays, and the file can make none (changed in place)
const keepOnImport = (before, next, isRecorded) => {
    if (isRecorded) {
        for (const key of [CREATOR, MINE]) {
            if (before && Object.prototype.hasOwnProperty.call(before, key)) next[key] = structuredClone(before[key]); else delete next[key];
        }
    } else if (isObj(own(next, CREATOR)) && JSON.stringify(own(before, CREATOR)) !== JSON.stringify(next[CREATOR])) {
        next[CREATOR] = { ...next[CREATOR] };
        delete next[CREATOR]._created_at;
    }
    return before ? keepCreator(before, next) : next;
};

// --- What is declared ---

// The level that data-t-read gives to some data: '' | 'owner' | 'admin'. In a folder (or a part) that cannot be read there may be a
// declaration, so other data is for the administrator then, on a site that has members or uses data-t-read.
const readLevel = (schema, entity, usesMembers) => {
    const level = schema.readAccess && schema.readAccess.get(entity);
    if (level) return level;
    return (schema.hasUnreadFolder || schema.hasUnreadPart) && (usesMembers || (schema.readAccess && schema.readAccess.size > 0)) ? 'admin' : '';
};
// Whether the creator of its records is recorded
const isRecorded = (schema, entity) => !!schema && !!((schema.readAccess && schema.readAccess.has(entity)) || (schema.ownerAccess && schema.ownerAccess.has(entity)));

// What somebody gets of some data. viewer: { isAdmin, memberId }; without it, as a visitor who is not logged in.
// reach: 'all', 'own' (the records of memberId) or 'none'. isFull: the administrator
const accessOf = (schema, entity, { viewer = null, usesMembers = false } = {}) => {
    const isFull = !!(viewer && viewer.isAdmin), memberId = viewer && isText(viewer.memberId) ? viewer.memberId : '';
    const level = readLevel(schema, entity, usesMembers);
    return {
        level, isRecorded: isRecorded(schema, entity), isFull, memberId,
        reach: !level || isFull ? 'all' : level === 'owner' && memberId ? 'own' : 'none'
    };
};

// --- The fields that a visitor may write ---

// The names of the controls of some forms (`scope` in schema-scanner.cjs) as a tree. A place in a list makes no difference: the rows of
// a list all have the same fields. Node: { isField, children: Map(name -> node), item: the node of a row, or null }
function fieldScope(forms) {
    const newNode = () => ({ isField: false, children: new Map(), item: null });
    const root = newNode();
    for (const name of new Set(forms.flatMap(f => f.scope || []))) {
        // tags[] is tags; the rows of rows[][name] are those of rows.0.name
        const segs = segmentsOf(name.replace(/(?:\[\])+$/, '').replace(/\[\]/g, '.0'));
        if (!segs.length || isOwnerField(name)) continue;
        let node = root;
        segs.forEach((seg, i) => {
            if (i > 0 && /^\d+$/.test(seg)) node = node.item = node.item || newNode();
            else {
                if (!node.children.has(seg)) node.children.set(seg, newNode());
                node = node.children.get(seg);
            }
        });
        node.isField = true;
    }
    // The node of a key, which may be written as `meta[title]` or 'a.b'
    const find = (node, key, isTop) => {
        const segs = segmentsOf(key);
        for (const [i, seg] of segs.entries()) {
            node = (!isTop || i > 0) && /^\d+$/.test(seg) ? node.item : node.children.get(seg);
            if (!node) return null;
        }
        return segs.length ? node : null;
    };
    // The part of a value that is in the forms, undefined when none of it is. dropped(name): what was left out
    const pick = (value, node, name, dropped) => {
        const isSimple = value === null || typeof value !== 'object';
        if (node.isField && isSimple) return value;
        if (Array.isArray(value) && (node.item || node.isField)) {
            // The places stay: a row without any known field is an empty one
            let isKnown = !value.length;
            const rows = Array.from(value, (row, i) => {
                const kept = row === undefined ? undefined : pick(row, node.item || { ...newNode(), isField: true }, `${name}.${i}`, dropped);
                if (kept !== undefined) isKnown = true;
                return kept !== undefined ? kept : isObj(row) ? {} : null;
            });
            // A list with no known field at all was not sent: the stored one stays
            return isKnown ? rows : undefined;
        }
        if (isObj(value) && node.children.size) {
            const out = pickKeys(value, node, name, dropped);
            if (Object.keys(out).length || !Object.keys(value).length) return out;
            return undefined;
        }
        dropped(name);
        return undefined;
    };
    const pickKeys = (value, node, base, dropped) => {
        const out = {};
        for (const key of Object.keys(value)) {
            const name = base ? `${base}.${key}` : key, next = key === '__proto__' ? null : find(node, key, !base);
            if (!next) { dropped(name); continue; }
            const kept = pick(value[key], next, name, dropped);
            if (kept !== undefined) out[key] = kept;
        }
        return out;
    };
    return {
        // A copy of a body with the fields of the forms only, and the names of those that were left out
        limit: (body) => {
            const left = new Set();
            const { id, ...fields } = body;
            const kept = pickKeys(fields, root, '', (name) => { if (left.size < 20) left.add(name); });
            return { body: kept, left: Array.from(left) };
        },
        // Whether a name is that of a field (not only of a group that holds one)
        has: (name) => { const node = find(root, name, true); return !!node && node.isField; }
    };
}

// What an update changed (from `base` to `next`), done to the record as it is now: somebody else may have changed other fields since
// `base` was read
const rebase = (base, next, now) => {
    const out = { ...now };
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
        if (has(base, key) === has(next, key) && JSON.stringify(base[key]) === JSON.stringify(next[key])) continue;
        if (!has(next, key)) delete out[key];
        else out[key] = isObj(next[key]) && isObj(base[key]) && isObj(out[key]) ? rebase(base[key], next[key], out[key]) : next[key];
    }
    return out;
};

module.exports = { CREATOR, MINE, isOwnerField, isRecordedValue, creatorOf, isCreator, stampCreator, dropSent, keepCreator, hideCreator, keepOnImport, isRecorded, accessOf, fieldScope, rebase };

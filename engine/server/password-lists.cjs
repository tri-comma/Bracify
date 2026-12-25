// Which passwords stay when an update replaces a list with password fields (docs/ja/data-api.md "パスワードの項目"). A list is replaced
// as a whole, so the passwords that were not sent are put back into its items, where it is certain which item is which.
//   at: the states of name-patterns.cjs, at the list or the item
const { isObj, isAlways, walkKey, allBlank } = require('./name-patterns.cjs');
const { toText } = require('../lib/engine.cjs');

// A list of plain values (pins.0, pins.1): a position that was not sent gets the stored value of the same position
function fillPositions(stored, merged) {
    if (Array.isArray(merged)) {
        const old = Array.isArray(stored) ? stored : [];
        for (let i = 0; i < Math.max(old.length, merged.length); i++) {
            if (merged[i] === undefined) merged[i] = i < old.length ? old[i] : '';
            else fillPositions(old[i], merged[i]);
        }
    } else if (isObj(stored) && isObj(merged)) {
        for (const key of Object.keys(stored)) {
            if (merged[key] === undefined) merged[key] = stored[key]; else fillPositions(stored[key], merged[key]);
        }
    }
}

// Puts the stored password fields into a new item. A list inside it that was sent is left to refill.
function fillItem(stored, item, at) {
    for (const key of Object.keys(stored)) {
        const r = walkKey(at, key, false);
        if (r.hit) {
            if (item[key] === undefined) item[key] = stored[key]; else fillPositions(stored[key], item[key]);
        } else if (r.next.length && isObj(stored[key]) && (isObj(item[key]) || item[key] === undefined)) {
            const inner = isObj(item[key]) ? item[key] : {};
            fillItem(stored[key], inner, r.next);
            if (Object.keys(inner).length || !Object.keys(stored[key]).length) item[key] = inner;
        } else if (r.next.length && item[key] === undefined) item[key] = stored[key];
    }
}

// Whether a value holds a stored password: a password field that is not empty, at any depth
function holdsPassword(value, at) {
    if (value === null || typeof value !== 'object') return false;
    return Object.keys(value).some(key => {
        const r = Array.isArray(value) ? { hit: false, next: at } : walkKey(at, key, false);
        return r.hit ? value[key] !== null && !allBlank(value[key]) : r.next.length > 0 && holdsPassword(value[key], r.next);
    });
}

// What some stored passwords need of the value sent in their place, together: whether a position of a list, or a key of a group, that
// was not sent would get a stored value
const newPositions = () => ({ values: 0, longest: 0, shortest: Infinity, filled: new Set(), list: new Map(), group: new Map() });
function addPositions(need, stored) {
    const into = (children, key, value) => {
        if (!children.has(key)) children.set(key, newPositions());
        addPositions(children.get(key), value);
    };
    const list = Array.isArray(stored) ? stored : [];
    need.values++;
    need.longest = Math.max(need.longest, list.length);
    need.shortest = Math.min(need.shortest, list.length);
    list.forEach((v, i) => {
        if (v !== undefined && v !== null) need.filled.add(i);
        into(need.list, i, v);
    });
    if (isObj(stored)) for (const key of Object.keys(stored)) if (stored[key] !== undefined) into(need.group, key, stored[key]);
}
function lacksPosition(need, now) {
    if (Array.isArray(now)) {
        for (let i = 0; i < Math.max(need.longest, now.length); i++) {
            const inner = need.list.get(i) || newPositions();
            if (now[i] === undefined) {
                if (i >= now.length || i >= need.shortest || need.filled.has(i)) return true;
            } else if (lacksPosition(inner.values < need.values ? { ...inner, shortest: 0 } : inner, now[i])) return true;
        }
        return false;
    }
    return isObj(now) && Array.from(need.group).some(([key, inner]) => now[key] === undefined || lacksPosition(inner, now[key]));
}

// The passwords that some stored items hold, together. Asked once for each new item, however many items are stored: comparing every
// new item with every stored one takes too long in a long list.
function needsOf(items, at) {
    const newNeeds = () => ({ any: false, fields: new Map() });
    const add = (needs, stored, states) => {
        needs.any = true;
        for (const key of Object.keys(stored)) {
            const r = walkKey(states, key, false), old = stored[key];
            if (r.hit ? allBlank(old) : !r.next.length || !holdsPassword(old, r.next)) continue;
            if (!needs.fields.has(key)) needs.fields.set(key, {});
            const field = needs.fields.get(key);
            if (r.hit) addPositions(field.value = field.value || newPositions(), old);
            else if (!Array.isArray(old)) add(field.group = field.group || newNeeds(), old, r.next);
            else for (const o of old) if (holdsPassword(o, r.next)) add(field.list = field.list || newNeeds(), o, r.next);
        }
    };
    const needs = newNeeds();
    for (const item of items) add(needs, item, at);
    return needs;
}

// Whether a new item was sent without one of these passwords (null says that it goes)
function lacks(needs, item) {
    if (!isObj(item)) return needs.any; // a position that was not sent, or no item at all
    return Array.from(needs.fields).some(([key, { value, list, group }]) => {
        const now = item[key];
        if (now === null) return false;
        if (value) return now === undefined || lacksPosition(value, now);
        return (!!list && (!Array.isArray(now) || now.some(n => lacks(list, n)))) || (!!group && (!isObj(now) || lacks(group, now)));
    });
}

const idOf = (item) => !isObj(item) || item.id === undefined || item.id === null || item.id === '' ? null : toText(item.id);

// The names in any of the new items, as nested objects: a field that the form does not send is not compared
function sentNames(items) {
    const collect = (value, names) => {
        if (Array.isArray(value)) for (const v of value) collect(v, names);
        else if (isObj(value)) for (const key of Object.keys(value)) collect(value[key], names[key] = names[key] || Object.create(null));
        return names;
    };
    return collect(items, Object.create(null));
}

// The content of an item as a text to compare: without its id and its passwords, and only what the form sends. What a form cannot
// tell apart is the same: nothing, null, an unchecked box and an empty list; a number and its text; true and "on"; line breaks;
// a list of one value and that value. innerLists: whether the lists with passwords inside the item count.
function contentOf(item, at, names, innerLists) {
    const plain = (value, states, sent) => {
        if (Array.isArray(value)) {
            const all = value.map(v => plain(v, states, sent));
            while (all.length && all[all.length - 1] === '') all.pop();
            if (!all.length) return '';
            return all.length === 1 && typeof all[0] === 'string' ? all[0] : all;
        }
        if (value === true || value === 'true') return 'on';
        if (value === null || value === undefined || value === false) return '';
        if (!isObj(value)) return String(value).replace(/\r\n?/g, '\n');
        const out = Object.create(null);
        for (const key of Object.keys(value).sort()) {
            if (!sent[key]) continue;
            const r = walkKey(states, key, false);
            if (r.hit || (!innerLists && r.next.length && Array.isArray(value[key]))) continue;
            const inner = plain(value[key], r.next, sent[key]);
            if (inner !== '') out[key] = inner;
        }
        return Object.keys(out).length ? out : '';
    };
    const { id, ...rest } = item;
    return JSON.stringify(plain(rest, at, names));
}

// Which stored item each new item of a list is, only where that is certain:
//  1. the same id (an item with an id is never another item with an id)
//  2. the same content, when one of the two has no id; then the same content apart from the lists with passwords inside the item,
//     when no other item has it
//  3. the only item left on both sides, at the same position, when every other one is still at its own: its content was changed
// Returns { pairs: [[new position, stored position]], news, olds: the positions left, couldBe(i, hasId): whether the new item i may still
// be a stored item that is left, one with or without an id }.
function matchItems(stored, merged, at) {
    const holdsNothing = (v) => v === '' || v === undefined || v === null || (typeof v === 'object' && Object.values(v).every(holdsNothing));
    let length = merged.length;
    while (length > stored.length && holdsNothing(merged[length - 1])) length--; // empty rows after the stored ones
    let news = Array.from({ length }, (_, i) => i);
    let olds = Array.from(stored.keys()).filter(j => isObj(stored[j]));
    const pairs = [];

    // Pairs the items with the same text (null: none). Several with the same: in their order, when there are as many new as stored ones
    // (or as many without a password), else at their positions, when all of them are still there or the list is as long as before.
    const pairSame = (newText, oldText, onlySingle = false) => {
        const group = (positions, textOf) => {
            const groups = new Map();
            for (const p of positions) {
                const text = textOf(p);
                if (text !== null) groups.has(text) ? groups.get(text).push(p) : groups.set(text, [p]);
            }
            return groups;
        };
        const found = [];
        const byText = group(news.filter(i => isObj(merged[i])), newText);
        for (const [text, js] of group(olds, oldText)) {
            const is = byText.get(text) || [];
            if (!is.length || (onlySingle && (is.length !== 1 || js.length !== 1 || text === '""'))) continue;
            const needs = is.length === js.length ? null : needsOf(js.map(j => stored[j]), at);
            const open = needs ? is.filter(i => lacks(needs, merged[i])) : is;
            if (open.length === js.length) open.forEach((i, n) => found.push([i, js[n]]));
            else {
                const places = new Set(is), kept = js.filter(j => places.has(j));
                if (length === stored.length || kept.length === js.length) kept.forEach(j => found.push([j, j]));
            }
        }
        const usedNew = new Set(found.map(([i]) => i)), usedOld = new Set(found.map(([, j]) => j));
        news = news.filter(i => !usedNew.has(i));
        olds = olds.filter(j => !usedOld.has(j));
        pairs.push(...found);
    };

    const names = sentNames(merged);
    pairSame(i => idOf(merged[i]), j => idOf(stored[j]));
    if (olds.every(j => idOf(stored[j]) === null) || news.every(i => idOf(merged[i]) === null)) {
        for (const innerLists of [true, false]) pairSame(i => contentOf(merged[i], at, names, innerLists), j => contentOf(stored[j], at, names, innerLists), !innerLists);
    }
    // When the form sends ids, an item without one is a new item: it is never a stored item that has an id
    const mayBe = (i, hasId) => isObj(merged[i]) && (!hasId || (idOf(merged[i]) === null && !names.id));
    if (news.length === 1 && olds.length === 1 && news[0] === olds[0] && length === stored.length && mayBe(news[0], idOf(stored[olds[0]]) !== null) && pairs.every(([i, j]) => i === j)) {
        pairs.push([news.pop(), olds.pop()]);
    }
    // The same id on two new items is a mistake: it is not known which items they are
    const seen = new Set(), repeated = new Set();
    for (const id of merged.map(idOf)) seen.has(id) ? repeated.add(id) : seen.add(id);
    repeated.delete(null);
    return { pairs, news, olds, couldBe: (i, hasId) => !isObj(merged[i]) || mayBe(i, hasId) || repeated.has(idOf(merged[i])) };
}

// Whether an item whose texts were all saved empty is filled in now: it may be somebody else, who must not get the password that is still
// there. Only what the form sends counts (names), without the id and the passwords. kinds.choices: the states of the inputs that are only
// chosen from, which say nothing: a row whose text was cleared may still have a checked box or a chosen option. So does a value that is true
// or false. kinds.mixed: chosen from in one form and typed in another; what is in them does not tell that the row was not cleared.
function isRefilled(before, now, at, kinds, names) {
    const read = (item) => {
        const out = { blank: false, typed: false, filled: new Set() }; // filled: the names, without positions
        const visit = (value, states, { choices, mixed }, sent, name, isMixed) => {
            if (value === undefined || typeof value === 'boolean') return;
            if (Array.isArray(value)) { for (const v of value) visit(v, states, { choices, mixed }, sent, name, isMixed); return; }
            if (!isObj(value)) {
                if (value === null || String(value).trim() === '') { out.blank = true; return; }
                out.filled.add(name);
                if (!isMixed) out.typed = true;
                return;
            }
            for (const key of Object.keys(value)) {
                if (!sent[key]) continue;
                const r = walkKey(states, key, false), c = walkKey(choices, key, false), m = walkKey(mixed, key, false);
                if (!r.hit && !c.hit) visit(value[key], r.next, { choices: c.next, mixed: m.next }, sent[key], `${name}.${key}`, m.hit);
            }
        };
        const { id, ...rest } = item;
        visit(rest, at, kinds, names, '', false);
        return out;
    };
    const old = read(before);
    return old.blank && !old.typed && Array.from(read(now).filled).some(name => !old.filled.has(name));
}

// Puts the passwords that were not sent back into the lists of `merged` (the stored record with the update put over it; changed in
// place). Returns merged, or null when a stored password would go without having been replaced, emptied or removed with its item:
// nothing may be saved then.
function refillLists(stored, merged, start, startKinds) {
    const inside = (kinds, key, top) => ({ choices: walkKey(kinds.choices, key, top).next, mixed: walkKey(kinds.mixed, key, top).next });
    const refillList = (old, now, at, kinds) => {
        const { pairs, news, olds, couldBe } = matchItems(old, now, at);
        const left = olds.map(j => old[j]).filter(item => holdsPassword(item, at));
        for (const hasId of [true, false]) {
            const needs = needsOf(left.filter(item => (idOf(item) !== null) === hasId), at);
            if (news.some(i => couldBe(i, hasId) && lacks(needs, now[i]))) return false;
        }
        // A row whose texts were all saved empty, and that is filled in now, is somebody else: the password is not handed on
        const names = sentNames(now);
        for (const [i, j] of pairs) {
            if (holdsPassword(old[j], at) && isRefilled(old[j], now[i], at, kinds, names) && lacks(needsOf([old[j]], at), now[i])) return false;
        }
        for (const [i, j] of pairs) {
            for (const key of Object.keys(old[j])) {
                const r = walkKey(at, key, false);
                if (!r.hit && r.next.length && now[i][key] !== undefined && !refill(old[j][key], now[i][key], r.next, false, inside(kinds, key, false))) return false;
            }
            fillItem(old[j], now[i], at);
        }
        return true;
    };
    // Whether every password of `old` is where it belongs in `now`
    const refill = (old, now, at, top, kinds) => {
        if (Array.isArray(old) && Array.isArray(now)) return refillList(old, now, at, kinds);
        // Something else in the place of a group or a list: only null, which says so, removes what is in it
        if (!isObj(old) || !isObj(now)) return now === null || !holdsPassword(old, at);
        for (const key of Object.keys(old)) {
            if (top && isAlways(key)) continue;
            const r = walkKey(at, key, top);
            if (r.hit) {
                if (now[key] === undefined) now[key] = old[key]; else fillPositions(old[key], now[key]);
            } else if (r.next.length && !refill(old[key], now[key], r.next, false, inside(kinds, key, top))) return false;
        }
        return true;
    };
    return refill(stored, merged, start, true, startKinds) ? merged : null;
}

module.exports = { refillLists };

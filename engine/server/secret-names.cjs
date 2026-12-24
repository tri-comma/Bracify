// The names of the fields that a page does not get (docs/ja/data-api.md "パスワードの項目"): the `name` of the password inputs
// of an entity's forms, and what is done with them in a record, a condition or an update.

// Always handed to a page, and always usable in conditions
const ALWAYS = new Set(['id', '_created_at', '_updated_at']);
const MAX_NAME = 200;
const MAX_KEY = 1000; // a longer key is not compared: it counts as a secret field
const HOLE = '\u0000'; // stands for a "{ }" in a name
const isNum = (s) => /^\d+$/.test(s);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const segmentsOf = (name) => String(name).split(/[.[\]]/).filter(Boolean);
// a[b] and a.b are the same field
const normalName = (name) => segmentsOf(name).join('.');

// Whether a value is `texts` with any text between them. Read once from left to right, so a long value is no problem.
const holeMatcher = (texts) => (value) => {
    const last = texts.length - 1;
    if (last === 0) return value === texts[0];
    const end = value.length - texts[last].length;
    let at = texts[0].length;
    if (at > end || !value.startsWith(texts[0]) || !value.endsWith(texts[last])) return false;
    for (const text of texts.slice(1, last)) {
        const found = value.indexOf(text, at);
        if (found < 0) return false;
        at = found + text.length;
    }
    return at <= end;
};

// The name of an input as one entry per segment; an empty list stands for every field (`{f.name}`). A number after the first
// segment is a position in a list and is left out. "{ }" is any text inside its segment; a segment that is only "{ }" is any
// one segment, or a position (skip).
function patternOf(name) {
    const segs = segmentsOf(String(name).replace(/\{[^{}]*\}/g, HOLE)).filter((s, i) => i === 0 || !isNum(s));
    if (segs.length === 1 && segs[0] === HOLE) return [];
    return segs.map((s, i) => {
        const loose = holeMatcher(s.toLowerCase().split(HOLE));
        return { exact: holeMatcher(s.split(HOLE)), loose: (v) => loose(v.toLowerCase()), skip: s === HOLE && i > 0 && i < segs.length - 1 };
    });
}

// Whether a name stands for every field, because no part of it is known
const isEveryField = (name) => patternOf(name).length === 0;

function secretNames(names) {
    const patterns = names.map(patternOf);
    // A state is [pattern, position]: how far a path has followed a pattern
    const start = patterns.map(p => [p, 0]);
    // One segment further. hit: a secret field is reached; next: the states that can go on (not empty: a parent of a secret field)
    const step = (states, seg, top, how) => {
        const next = [];
        let hit = false;
        const add = (p, i) => { if (!next.some(([q, j]) => q === p && j === i)) next.push([p, i]); };
        const visit = (p, i) => {
            if (i >= p.length) { hit = true; return; }
            if (p[i][how](seg)) { if (i + 1 >= p.length) hit = true; else add(p, i + 1); }
            if (p[i].skip) visit(p, i + 1);
        };
        for (const [p, i] of states) {
            if (!top && isNum(seg)) add(p, i);
            visit(p, i);
        }
        return { hit, next };
    };
    const walk = (states, segs, top, how = 'exact') => {
        for (const seg of segs) {
            const r = step(states, seg, top, how);
            if (r.hit) return r;
            states = r.next;
            top = false;
        }
        return { hit: false, next: states };
    };
    // The same for the key of a record, or the name of an input
    const walkKey = (states, key, top) => states.length && key.length > MAX_KEY ? { hit: true, next: [] } : walk(states, segmentsOf(key), top);

    // What the name of an input is: 'secret', 'parent' (it holds a secret field), or ''
    const kindOf = (name) => {
        if (!normalName(name) || ALWAYS.has(name) || segmentsOf(name)[0].startsWith('data-t-')) return '';
        const r = walkKey(start, name, true);
        return r.hit ? 'secret' : r.next.length ? 'parent' : '';
    };

    // Whether the name of a condition or of _sort points to a secret field, a parent of one or something inside one. Upper and
    // lower case are the same here (a routed database may not tell them apart), and so is a name written in an unusual way.
    const touches = (name) => {
        if (!names.length || ALWAYS.has(name)) return false;
        const plain = name.replace(/\[(\d+)\]/g, '.$1'); // tags[0]
        const segs = plain.split('.');
        if (name.length > MAX_NAME || /["'[\]\\{}\u0000-\u001f]/.test(plain) || segs.some(s => !s)) return true;
        const r = walk(start, segs, true, 'loose');
        return r.hit || r.next.length > 0;
    };

    // Whether a condition name is exactly a secret field (not a parent, not something inside, same case)
    const isField = (name) => {
        const segs = name.split('.');
        return patterns.some(p => p.length > 0 && p.length === segs.length && p.every((s, i) => s.exact(segs[i])));
    };

    // Takes the secret fields out of a record (changed in place), also inside lists and when a key is saved as `user[pw]`.
    // keep(value): a value that stays. A parent left empty stays too. wholeLists: a list that holds a secret field goes as a whole.
    const strip = (record, options) => stripFrom(record, start, true, options);
    const stripFrom = (value, states, top, { keep = () => false, wholeLists = false } = {}) => {
        if (Array.isArray(value)) value.forEach(v => stripFrom(v, states, false, { keep, wholeLists }));
        if (!isObj(value)) return value;
        for (const key of Object.keys(value)) {
            if (top && ALWAYS.has(key)) continue;
            const r = walkKey(states, key, top);
            if (r.hit || (wholeLists && r.next.length && Array.isArray(value[key]))) { if (!keep(value[key])) delete value[key]; }
            else if (r.next.length) stripFrom(value[key], r.next, false, { keep, wholeLists });
        }
        return value;
    };

    const allBlank = (v) => v === '' || v === undefined || (v !== null && typeof v === 'object' && Object.values(v).every(allBlank));

    // Update, step 1: takes the secret fields sent empty out of the body (they count as not sent), and the parents and lists that
    // held nothing else. shown: the normal names of the inputs that had a value when the page was shown; those may be emptied.
    // stored: the record that is updated (a list that it has stays in the body: step 2 needs it).
    const dropBlank = (body, shown, stored) => {
        const shownParents = new Set();
        for (const n of shown) for (let i = n.indexOf('.'); i >= 0 && n.length <= MAX_KEY; i = n.indexOf('.', i + 1)) shownParents.add(n.slice(0, i));
        // Returns whether the value is empty now, because of what was taken out
        const visit = (value, states, { top = false, inside = false, inList = false, base = '', old }) => {
            if (value === null || typeof value !== 'object') return false;
            const list = Array.isArray(value);
            const emptied = new Set();
            let took = false;
            const drop = (key) => { delete value[key]; took = true; };
            for (const key of Object.keys(value)) {
                if (top && ALWAYS.has(key)) continue;
                const at = normalName(base ? `${base}.${key}` : key);
                const r = inside ? { hit: true, next: states } : list ? { hit: false, next: states } : walkKey(states, key, top);
                if (r.hit && shown.has(at)) continue;
                // Taking out an entry of a list leaves a hole: a position that was not sent
                if (r.hit && allBlank(value[key]) && !shownParents.has(at)) { drop(key); continue; }
                if (!r.hit && !r.next.length) continue;
                const before = !list && isObj(old) && Object.prototype.hasOwnProperty.call(old, key) ? old[key] : undefined;
                if (!visit(value[key], r.next, { inside: r.hit, inList: inList || list, base: at, old: before })) continue;
                if (list) emptied.add(key);
                else if (isObj(value[key]) || !value[key].length || (before === undefined && !inList)) drop(key);
            }
            // Items at the end that the stored list does not have, and that held nothing else, are no new items
            const known = Array.isArray(old) ? old.length : 0;
            while (list && !inside && !inList && value.length > known && emptied.has(String(value.length - 1))) value.length--;
            return (took || emptied.size > 0) && Object.keys(value).every(key => emptied.has(key));
        };
        visit(body, start, { top: true, old: stored });
        return body;
    };

    // A list of plain values (pins.0, pins.1): a position that was not sent gets the stored value of the same position
    const fillPositions = (stored, merged) => {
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
    };
    // Puts the stored secret fields into the item of a list that replaces the stored one
    const fillItem = (stored, item, states) => {
        for (const key of Object.keys(stored)) {
            const r = walkKey(states, key, false);
            if (r.hit) {
                if (item[key] === undefined) item[key] = stored[key]; else fillPositions(stored[key], item[key]);
            } else if (r.next.length) {
                if (isObj(stored[key]) && (isObj(item[key]) || item[key] === undefined)) {
                    const inner = isObj(item[key]) ? item[key] : {};
                    fillItem(stored[key], inner, r.next);
                    if (Object.keys(inner).length || !Object.keys(stored[key]).length) item[key] = inner;
                } else refill(stored[key], item[key], r.next, false);
            }
        }
    };
    const idOf = (item) => item.id === undefined || item.id === null || item.id === '' ? null : String(item.id);
    // The content of an item of a list as a text: without its id, the secret fields and the parents that hold nothing else
    const contentOf = (item, states) => {
        const plain = (value, at) => {
            if (Array.isArray(value)) return value.map(v => plain(v, at));
            if (!isObj(value)) return value;
            const out = Object.create(null);
            for (const key of Object.keys(value).sort()) {
                const r = walkKey(at, key, false);
                const inner = r.hit ? undefined : plain(value[key], r.next);
                if (!r.hit && !(r.next.length && isObj(inner) && !Object.keys(inner).length)) out[key] = inner;
            }
            return out;
        };
        const out = plain(item, states);
        delete out.id;
        return JSON.stringify(out);
    };
    // The stored item of each new item of a list, as [new item, stored item]: the same id, else (when one of them has no id) the
    // same content, first at the same position, else (in a list of the same length) the same position for an item without an id.
    // A stored item is used once.
    const pairsOf = (stored, merged, states) => {
        const pairs = new Map(), used = new Set();
        const pair = (i, j) => { pairs.set(i, j); used.add(j); };
        const open = () => Array.from(merged.keys()).filter(i => isObj(merged[i]) && !pairs.has(i));
        const free = (j) => j !== undefined && isObj(stored[j]) && !used.has(j);
        // Stored positions by a text, each handed out once
        const group = (textOf) => {
            const map = new Map();
            stored.forEach((s, j) => { const text = free(j) ? textOf(s) : null; if (text !== null) map.has(text) ? map.get(text).push(j) : map.set(text, [j]); });
            for (const list of map.values()) list.reverse();
            return (text) => { const list = map.get(text) || []; while (list.length && !free(list[list.length - 1])) list.pop(); return list[list.length - 1]; };
        };
        const byId = group(idOf);
        for (const i of open()) { const id = idOf(merged[i]), j = id === null ? undefined : byId(id); if (j !== undefined) pair(i, j); }
        const content = new Map(open().map(i => [i, contentOf(merged[i], states)]));
        for (const [i, text] of content) if (free(i) && (idOf(merged[i]) === null || idOf(stored[i]) === null) && contentOf(stored[i], states) === text) pair(i, i);
        const withId = group(s => idOf(s) === null ? null : contentOf(s, states)), withoutId = group(s => idOf(s) === null ? contentOf(s, states) : null);
        for (const i of open()) {
            const found = [withoutId(content.get(i)), idOf(merged[i]) === null ? withId(content.get(i)) : undefined].filter(j => j !== undefined);
            if (found.length) pair(i, Math.min(...found));
        }
        if (stored.length === merged.length) for (const i of open()) if (idOf(merged[i]) === null && free(i)) pair(i, i);
        return Array.from(pairs, ([i, j]) => [merged[i], stored[j]]);
    };
    const refill = (stored, merged, states, top) => {
        if (Array.isArray(stored) && Array.isArray(merged)) {
            for (const [item, s] of pairsOf(stored, merged, states)) fillItem(s, item, states);
        } else if (isObj(stored) && isObj(merged)) {
            for (const key of Object.keys(stored)) {
                if ((top && ALWAYS.has(key)) || !Object.prototype.hasOwnProperty.call(merged, key)) continue;
                const r = walkKey(states, key, top);
                if (r.hit) fillPositions(stored[key], merged[key]);
                else if (r.next.length) refill(stored[key], merged[key], r.next, false);
            }
        }
    };
    // Update, step 2: lists are replaced as a whole, so the secret fields that were not sent are put back into them
    const refillLists = (stored, merged) => { refill(stored, merged, start, true); return merged; };

    return { kindOf, touches, isField, strip, dropBlank, refillLists };
}

// The function that prepares a record for a keyword search (it changes the record), or null when every field may be secret. A name
// that is not a plain path takes out more here: `user[pw]` and `user.pw_{i}` the whole `user`, `pw_{i}x` everything that starts
// with `pw_`, a path through a list the whole list.
function searchView(names) {
    const wide = names.map(name => {
        const top = name.split(/[.[]/)[0];
        return top.includes('{') ? top.split('{')[0] + '{}' : /[[{]/.test(name) || !top ? top : name;
    });
    if (wide.some(name => !name || name === '{}')) return null;
    const secret = secretNames(wide);
    return (record) => secret.strip(record, { wholeLists: true });
}

module.exports = { secretNames, searchView, normalName, isEveryField, holeMatcher };

// The names of the fields that a page does not get (docs/ja/data-api.md "パスワードの項目"): the `name` of the password inputs
// of an entity's forms, and what is done with them in a record, a condition or an update.
const { MAX_KEY, segmentsOf, normalName, isAlways, isObj, statesOf, walk, walkKey, allBlank } = require('./name-patterns.cjs');
const { refillLists } = require('./password-lists.cjs');

const MAX_NAME = 200; // of a condition

function secretNames(names) {
    const start = statesOf(names);

    // What the name of an input is: 'secret', 'parent' (it holds a secret field), or ''
    const kindOf = (name) => {
        if (!normalName(name) || isAlways(name) || segmentsOf(name)[0].startsWith('data-t-')) return '';
        const r = walkKey(start, name, true);
        return r.hit ? 'secret' : r.next.length ? 'parent' : '';
    };

    // Whether the name of a condition or of _sort points to a secret field, a parent of one or something inside one. Upper and
    // lower case are the same here (a routed database may not tell them apart), and so is a name written in an unusual way.
    const touches = (name) => {
        if (!names.length || isAlways(name)) return false;
        const plain = name.replace(/\[(\d+)\]/g, '.$1'); // tags[0]
        const segs = plain.split('.');
        if (name.length > MAX_NAME || /["'[\]\\{}\u0000-\u001f]/.test(plain) || segs.some(s => !s)) return true;
        const r = walk(start, segs, true, 'loose');
        return r.hit || r.next.length > 0;
    };

    // Whether a condition name is exactly a secret field (not a parent, not something inside, same case)
    const isField = (name) => {
        const segs = name.split('.');
        return start.some(([p]) => p.length > 0 && p.length === segs.length && p.every((s, i) => s.exact(segs[i])));
    };

    // Takes the secret fields out of a record (changed in place), also inside lists and when a key is saved as `user[pw]`.
    // keep(value): a value that stays. A parent left empty stays too. wholeLists: a list that holds a secret field goes as a whole.
    const strip = (record, options) => stripFrom(record, start, true, options);
    const stripFrom = (value, states, top, { keep = () => false, wholeLists = false } = {}) => {
        if (Array.isArray(value)) value.forEach(v => stripFrom(v, states, false, { keep, wholeLists }));
        if (!isObj(value)) return value;
        for (const key of Object.keys(value)) {
            if (top && isAlways(key)) continue;
            const r = walkKey(states, key, top);
            if (r.hit || (wholeLists && r.next.length && Array.isArray(value[key]))) { if (!keep(value[key])) delete value[key]; }
            else if (r.next.length) stripFrom(value[key], r.next, false, { keep, wholeLists });
        }
        return value;
    };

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
                if (top && isAlways(key)) continue;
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

    // Update, step 2 (see password-lists.cjs)
    return { kindOf, touches, isField, strip, dropBlank, refillLists: (stored, merged, { choices = [], mixed = [] } = {}) => refillLists(stored, merged, start, { choices: statesOf(choices), mixed: statesOf(mixed) }) };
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

module.exports = { secretNames, searchView, normalName };

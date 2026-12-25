// Matching names with the names of password inputs (secret-names.cjs), where "{ }" stands for any text and a position in a list does
// not matter.

// Always handed to a page, and always usable in conditions
const ALWAYS = new Set(['id', '_created_at', '_updated_at']);
const isAlways = (name) => ALWAYS.has(name);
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
const patternSegments = (name) => segmentsOf(String(name).replace(/\{[^{}]*\}/g, HOLE)).filter((s, i) => i === 0 || !isNum(s));
function patternOf(segs) {
    if (segs.length === 1 && segs[0] === HOLE) return [];
    return segs.map((s, i) => {
        const loose = holeMatcher(s.toLowerCase().split(HOLE));
        return { exact: holeMatcher(s.split(HOLE)), loose: (v) => loose(v.toLowerCase()), skip: s === HOLE && i > 0 && i < segs.length - 1 };
    });
}

// A name without the positions in lists: the inputs of all the rows have the same one
const plainName = (name) => patternSegments(name).filter((s, i, all) => i === 0 || i === all.length - 1 || s !== HOLE).join('.');

// Whether a name stands for every field, because no part of it is known
const isEveryField = (name) => patternOf(patternSegments(name)).length === 0;

// The patterns of some names, as the states that walk starts with. The inputs of all the rows of a list have the same pattern, which
// is there once: compared one by one, a long list would take minutes.
const statesOf = (names) => Array.from(new Map(names.map(patternSegments).map(segs => [segs.join('.'), segs])).values(), segs => [patternOf(segs), 0]);

// A state is [pattern, position]: how far a path has followed a pattern.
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

// Whether a value holds nothing but empty texts
const allBlank = (v) => v === '' || v === undefined || (v !== null && typeof v === 'object' && Object.values(v).every(allBlank));

module.exports = { MAX_KEY, segmentsOf, normalName, plainName, holeMatcher, isEveryField, isAlways, isObj, statesOf, walk, walkKey, allBlank };

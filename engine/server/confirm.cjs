const crypto = require('crypto');
const { toText } = require('../lib/engine.cjs');

// In-memory store of the input a visitor made on a form with data-t-confirm (#121), kept until the confirmation page saves it.
// put(entry) -> id (null when it is over the size cap); get(id) -> the live entry (not removed) or null; drop(id).
// The entry is mutable on purpose: the save step marks `done` on it.
function createConfirmStore(options = {}) {
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const max = options.max > 0 ? options.max : 1000;
    const ttlMs = options.ttlMs > 0 ? options.ttlMs : 30 * 60 * 1000;
    const maxBytes = options.maxBytes > 0 ? options.maxBytes : 65536;
    const entries = new Map(); // id -> { entry, expires } (insertion order = age)

    const sweep = () => {
        const t = now();
        for (const [id, rec] of entries) if (rec.expires <= t) entries.delete(id);
    };

    return {
        ttlMs,
        put(entry) {
            let size = Infinity;
            try { size = Buffer.byteLength(JSON.stringify([entry.values, entry.raw]), 'utf8'); } catch (e) { /* unserializable */ }
            if (size > maxBytes) return null;
            sweep();
            while (entries.size >= max) entries.delete(entries.keys().next().value);
            const id = crypto.randomBytes(16).toString('base64url');
            entries.set(id, { entry, expires: now() + ttlMs });
            return id;
        },
        get(id) {
            if (typeof id !== 'string' || !id || id.length > 200) return null;
            const rec = entries.get(id);
            if (!rec) return null;
            if (rec.expires <= now()) { entries.delete(id); return null; }
            return rec.entry;
        },
        drop(id) {
            if (typeof id === 'string') entries.delete(id);
        }
    };
}

// formLabel (#121): the values of a record as the text the visitor saw. `form` is a scanned write form (fields, choices) or null.
// Choices show their label; a group or multi-select joins its labels with "、" (ja) or ", "; a single checkbox shows its label when
// checked, empty when not; every other value is its string.
function buildFormLabels(values, form, lang, setPath, getPath) {
    const joiner = lang === 'ja' ? '、' : ', ';
    const text = (v) => (v === null || v === undefined) ? '' : toText(v);
    const plain = (v) => {
        if (Array.isArray(v)) return v.map(x => (x !== null && typeof x === 'object') ? '' : text(x)).join(joiner);
        if (v !== null && typeof v === 'object') {
            const out = {};
            for (const [k, x] of Object.entries(v)) out[k] = plain(x);
            return out;
        }
        return text(v);
    };
    const labels = plain(values);
    if (!form || !form.choices) return labels;
    for (const [name, choice] of Object.entries(form.choices)) {
        const v = getPath(values, name);
        if (v === undefined || v === null) continue;
        const lab = (x) => (Object.prototype.hasOwnProperty.call(choice.map, toText(x)) ? choice.map[toText(x)] : text(x));
        let out;
        const field = form.fields && form.fields.get(name);
        if (Array.isArray(v)) out = v.map(lab).join(joiner);
        else if (choice.kind === 'checkbox' && field && !field.group) out = v === true ? lab(field.checkValue !== undefined ? field.checkValue : 'on') : '';
        else if (typeof v === 'boolean') out = '';
        else out = lab(v);
        setPath(labels, name, out);
    }
    return labels;
}

module.exports = { createConfirmStore, buildFormLabels };

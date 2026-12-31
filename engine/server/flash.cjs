const crypto = require('crypto');

// One-time, in-memory store for a refused form send (#120): the values to put back and the per-field errors.
// put(entry) -> id; take(id) -> entry once, else null. isOwn(entry): false leaves the entry where it is (undefined).
function createFlashStore(options = {}) {
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const max = options.max > 0 ? options.max : 1000;
    const ttlMs = options.ttlMs > 0 ? options.ttlMs : 300000;
    const maxBytes = options.maxBytes > 0 ? options.maxBytes : 65536;
    const entries = new Map(); // id -> { entry, expires } (insertion order = age)

    const sweep = () => {
        const t = now();
        for (const [id, rec] of entries) if (rec.expires <= t) entries.delete(id);
    };

    return {
        put(entry) {
            sweep();
            while (entries.size >= max) entries.delete(entries.keys().next().value);
            let stored = entry;
            if (entry && entry.values) {
                let size = Infinity;
                try { size = Buffer.byteLength(JSON.stringify(entry.values), 'utf8'); } catch (e) { /* unserializable */ }
                if (size > maxBytes) stored = { ...entry, values: null };
            }
            const id = crypto.randomBytes(16).toString('base64url');
            entries.set(id, { entry: stored, expires: now() + ttlMs });
            return id;
        },
        take(id, isOwn = () => true) {
            if (typeof id !== 'string' || !id || id.length > 200) return null;
            const rec = entries.get(id);
            if (!rec) return null;
            if (rec.expires > now() && !isOwn(rec.entry)) return undefined;
            entries.delete(id);
            return rec.expires <= now() ? null : rec.entry;
        }
    };
}

module.exports = { createFlashStore };

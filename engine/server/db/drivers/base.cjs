/**
 * Base class for Database Adapters
 */
class BaseAdapter {
    constructor(options = {}) {
        this.options = options;
    }

    async init() {
        throw new Error('Method not implemented: init');
    }

    async close() {
        // Optional
    }

    async list() {
        throw new Error('Method not implemented: list');
    }

    // Whether find / count answer a keyword search (`_q`, #125). DbManager gives such filters only to a driver that does.
    // options.view(record): the record without the fields a search must not look at.
    get supportsSearch() {
        return false;
    }

    // Whether the driver knows the creator of a record (#113, ownership.cjs): options.creator of find / count (a member id: only the
    // records that this member made), updateOwn and removeOwn. DbManager asks only a driver that does.
    get supportsCreator() {
        return false;
    }

    async find(entity, filters = {}, options = {}) {
        throw new Error('Method not implemented: find');
    }

    async save(entity, id, data) {
        throw new Error('Method not implemented: save');
    }

    // The record with exactly this id, or null (#109)
    async read(entity, id) {
        return (await this.find(entity, { id: String(id) })).find(r => String(r.id) === String(id)) || null;
    }

    // Exact-id lookup (unlike find, no filter syntax / placeholder handling applies to the id).
    // This generic fallback goes through find(), which ignores filter values containing "{...}" and then returns an
    // unfiltered page, so such ids may be missed here: drivers should override it with a real by-id query (as SQLite does).
    async exists(entity, id) {
        return (await this.find(entity, { id: String(id) })).some(r => String(r.id) === String(id));
    }

    // '__default__' (the id given to an object written without one) when it is the id of the entity's only record and the
    // entity is one-record data (#149), else null. Only the built-in SQLite has such data.
    async singleId(entity) {
        return null;
    }

    async remove(entity, filters = {}) {
        throw new Error('Method not implemented: remove');
    }

    // Number of records matching the filters before _limit / _offset (Issue #54).
    // Generic fallback: drivers should override it with a real count query (as SQLite does).
    async count(entity, filters = {}, options = {}) {
        const { _limit, _offset, ...rest } = filters;
        return (await this.find(entity, rest, options)).length;
    }

    // Helper for legacy get/put
    async get(entity) {
        const res = await this.find(entity, { id: '__default__' });
        if (res.length > 0) return res[0];
        const all = await this.find(entity);
        return all.length > 0 ? all[0] : null;
    }

    async put(entity, data) {
        return this.save(entity, '__default__', data);
    }
}

module.exports = BaseAdapter;

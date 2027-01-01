// The write hooks and data sources of a project (#109, docs/ja/hooks.md) on a project server: what the Data API and the pages ask for.
// Nothing here runs without the permission that project-code.cjs checks.
const db = require('./db/index.cjs');
const Bracify = require('../lib/engine.cjs');
const settings = require('./settings.cjs');
const messages = require('./messages.cjs');
const { CodeError, describe, jsonCopy } = require('./project-code.cjs');
const { fieldsOf, shownRecord, sourceContext, hookContext, givenRecord, takenRecord } = require('./code-context.cjs');

const userOf = (req) => (req.bracifyUser ? { role: 'admin' } : req.bracifyMember ? { role: 'user', id: req.bracifyMember.id, name: req.bracifyMember.name, email: req.bracifyMember.email } : null);

// What the code may read, for one request. Throws when the forms of the project could not be read: then the password fields are not known.
async function readerDeps(server, req) {
    let schema;
    try { schema = await server.schemaOf(req); } catch (e) { throw new CodeError('noForms'); }
    return { db, schema, memberId: server.memberId(req), timeZone: settings.effective(server.currentProjectPath).timeZone };
}

// A refusal of a write: { status, key } (of messages.refusal), { status, text, field } (of ctx.reject), with the `error` of a failure
const refused = (status, key) => ({ refusal: { status, key } });
const failure = (error, status = 500) => ({ refusal: { status, key: 'internal', isFailure: true, error } });

/**
 * Whether the code of the project has something to do with a write to an entity: null (no: everything is as without code),
 * { refusal } or { hook }. Synchronous, because a confirmation page must know it before anything else can happen.
 */
function gate(server, entity) {
    if (!server.code) return null;
    const source = server.code.find('sources', entity);
    const hook = server.code.find('hooks', entity, { isSame: true });
    const stop = (status, file, error) => { server.code.failed(file, 'the data was not saved', error); return failure(error, status); };
    if (source) return stop(400, `_sys/sources (${entity})`, source.refused && source.refused.key !== 'notAllowed' ? source.refused : new CodeError('isSource', { name: entity }));
    if (!hook) return null;
    if (hook.refused) return stop(500, `_sys/hooks (${entity})`, hook.refused);
    if (!db.isBuiltIn(entity)) return stop(500, hook.file, new CodeError('routed', { name: entity }));
    return { hook };
}

// The text of a refusal for the sender. In dev mode the reason follows it: whoever sees it is the author.
const refusalText = (server, { key, text, isFailure, error }, lang) => (text !== undefined ? text : messages.refusal(lang, key)) + (isFailure && server.dev ? ` (${describe(error, lang)})` : '');

/**
 * A write of an entity with a hook: beforeWrite, then the write and the additions as one operation.
 * action: 'create' | 'update' | 'delete'; full: the record as it would be saved without the hook; before: the stored record exactly as
 * it was read, or null;
 * putFiles(record): stores the files of the send and puts them into `record` (called only when the hook took the write);
 * stamp(record): the record with the times and the creator, as it is saved
 * Resolves { refusal }, { unchanged: true }, or { id, record, after }: `record` is what was saved, and after() calls afterWrite (to
 * be called once the sender has the answer).
 */
async function write(server, req, { hook: found, entity, action, id, full, before, putFiles = async () => { }, stamp = (r) => r }) {
    const code = server.code;
    const user = userOf(req);
    let deps, fields, hook, given;
    const asked = { rejected: null, failed: null, adds: [] };
    const fail = (error, what = 'beforeWrite') => { code.failed(found.file, `${what} failed, and nothing was saved`, error); return failure(error); };
    const contextFor = (life, isAfter, record) => hookContext({
        action, before: before && shownRecord(before, fields, deps.memberId), user, life, isAfter, asked,
        self: { entity, id: id === undefined || id === '' ? record.id : id }, ...deps
    });
    let returned;
    try {
        deps = await readerDeps(server, req);
        fields = fieldsOf(deps.schema, entity);
        hook = code.loadHook(found);
        given = givenRecord(full, before, fields, deps.memberId);
        if (hook.beforeWrite) {
            const life = { isOver: false }, ctx = contextFor(life, false, given);
            returned = await code.run(() => hook.beforeWrite(given, ctx), life);
        }
        if (!asked.rejected && asked.failed) throw asked.failed;
        if (!asked.rejected && action !== 'delete') returned = jsonCopy(returned === undefined ? given : returned);
    } catch (e) {
        if (!asked.rejected) return fail(e);
    }
    if (asked.rejected) {
        const { message, field } = asked.rejected;
        return { refusal: message ? { status: 400, text: message, field } : { status: 400, key: 'internal' } };
    }
    let record = null;
    if (action !== 'delete') {
        await putFiles(full);
        try { record = takenRecord(returned, full, fields); } catch (e) { return fail(e); }
        if (action === 'update' && !asked.adds.length && Bracify.sameContent(before, record)) return { unchanged: true };
        record = stamp(record);
    }
    const now = record ? record._updated_at : server.now().toISOString();
    const done = await db.writeTogether({ action, entity, id, record, expect: before && JSON.stringify(before) }, asked.adds, now);
    if (done.refused) {
        const add = asked.adds[done.at];
        if (done.refused === 'duplicate') return refused(409, 'duplicateId');
        if (done.refused === 'changed') return refused(409, 'changed');
        if (done.refused === 'notNumber') return fail(new CodeError('addNumber', { name: add.entity, field: add.field }), 'ctx.data.add');
        return { refusal: add.message ? { status: 400, text: add.message, field: null } : { status: 400, key: 'internal' } };
    }
    const after = () => {
        if (!hook.afterWrite) return;
        setImmediate(async () => {
            try {
                const saved = shownRecord(record ? { ...record, id: done.id } : before, fields, deps.memberId);
                const life = { isOver: false }, ctx = contextFor(life, true, saved);
                await code.run(() => hook.afterWrite(saved, ctx), life);
            } catch (e) { code.failed(found.file, 'afterWrite failed (the data was saved)', e); }
        });
    };
    return { id: done.id, record, after };
}

/**
 * A data source for fetchSource (ssr-data.cjs): null when the name has no code, else a function (query) => the value that it returned.
 * failures: takes { name, error } of those that failed, for the note on the page in dev mode
 */
function sourceReader(server, req, name, failures) {
    const found = server.code ? server.code.find('sources', name) : null;
    if (!found) return null;
    return async (query) => {
        try {
            if (found.refused) throw found.refused;
            const deps = await readerDeps(server, req);
            const source = server.code.loadSource(found);
            const life = { isOver: false };
            const value = await server.code.run(() => source(sourceContext({ query, user: userOf(req), life, ...deps })), life);
            if (value === null) return [];
            if (typeof value !== 'object') throw new CodeError('resultSource');
            return jsonCopy(value);
        } catch (e) {
            server.code.failed(found.file || `_sys/sources (${name})`, 'the data source failed', e);
            failures.push({ name, error: e });
            throw e;
        }
    };
}

// Dev mode: why the data sources of a page have no data, at the end of the page. Braces would be read as placeholders.
function addNote(document, failures) {
    if (!failures.length) return;
    const lang = messages.lang(document.documentElement.getAttribute('lang'));
    const note = document.createElement('div');
    note.setAttribute('data-bracify-code-note', '');
    note.setAttribute('role', 'alert');
    note.setAttribute('style', 'margin:1rem;padding:.75rem 1rem;border:2px solid #b91c1c;border-radius:6px;background:#fff;color:#7f1d1d;font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere');
    for (const { name, error } of new Map(failures.map(f => [f.name, f])).values()) {
        const line = document.createElement('p');
        line.setAttribute('style', 'margin:0');
        const reason = describe(error, lang);
        line.textContent = (lang === 'ja' ? `データソース「${name}」を読めませんでした: ${reason}（開発モードでだけ表示）` : `The data source "${name}" could not be read: ${reason} (shown in development mode only)`)
            .replace(/\{/g, '｛').replace(/\}/g, '｝');
        note.appendChild(line);
    }
    document.body.appendChild(note);
}

module.exports = { gate, write, sourceReader, addNote, refusalText };

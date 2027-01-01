const path = require('path');
const db = require('./db/index.cjs');
const UserError = require('./user-error.cjs');
const { HASH, CodeError, scan, lookup, namesOf } = require('./project-code.cjs');
const i18n = require('./studio-i18n/index.cjs');
const { t } = i18n;

// Studio side of the code of a project (#109, docs/ja/hooks.md "許可"): it shows the code and keeps what the user allowed. Studio never
// runs it: only the preview and the published site do, both started with the fingerprint of what was allowed. Registered by
// studio-data.cjs, so it exists only on the system server (manageProjects).
//
// - POST /_sys/studio/code/allow?project=<id>   hash: the fingerprint that the screen showed
// - POST /_sys/studio/code/revoke?project=<id>
// - data source _sys/studio/code.json?project=<id>; &for=note[&entity=<name>]: only the note about hooks for the Data screens
//
// What is allowed is kept in the config table of Studio's own data.db, away from the project list: a list that is brought over from
// somewhere else (studio-migrate.cjs) never allows anything. The folder is kept with it, so it never counts for another folder.

const KEY = 'studio_code:';
const pageUrl = (id, extra = '') => `/code.html?project=${encodeURIComponent(String(id || ''))}${extra}`;
const LONG_SPACE = 40, LONG_GAP = 6; // spaces in a row, and empty lines in a row, that are shown as such

// Characters that cannot be seen, or that change the order of others: shown by their number. Not line breaks, tabs and the spaces of a keyboard.
const INVISIBLE = /(?![\n\t \u3000])[\p{C}\p{Z}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
function visible(text) {
    const hex = (c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    const mark = (s) => `\u27e6${s}\u27e7`;
    return String(text).replace(/\r\n/g, '\n')
        .replace(/\p{M}{8,}/gu, run => mark(`${hex(run)} \u00d7 ${Array.from(run).length}`)) // would cover the lines around it
        .replace(INVISIBLE, c => mark(hex(c)))
        .replace(new RegExp(`(^|\\n)((?:[ \\t\\u3000]*\\n){${LONG_GAP},})`, 'g'), (m, before, gap) => `${before}${mark(t('code.emptyLines', { n: gap.split('\n').length - 1 }))}\n`)
        .replace(new RegExp(`[ \\t\\u3000]{${LONG_SPACE},}`, 'g'), run => ` ${mark(t('code.spaces', { n: run.length }))} `);
}

const reasonOf = (error) => CodeError.text(i18n.current(), error.key, error.params);

class StudioCode {
    constructor(studioData) {
        this.studioData = studioData;
        this.server = studioData.server;
        this.logger = studioData.logger;
    }

    // --- What is allowed ---

    // The fingerprint that is allowed for this project in this folder, or null
    async allowed(id, folder) {
        const row = await db.transaction(a => a._get('SELECT value FROM config WHERE name = ?', [KEY + id]));
        try {
            const { hash, path: of } = JSON.parse(row.value);
            return HASH.test(hash) && of === folder ? hash : null;
        } catch (e) { return null; }
    }

    async forget(id) {
        await db.transaction(a => a._run('DELETE FROM config WHERE name = ?', [KEY + id]));
    }

    async state(id, folder) {
        const code = scan(folder), hash = code.hasCode ? await this.allowed(id, folder) : null;
        const isUsable = code.hasCode && !code.problems.hooks && !code.problems.sources;
        const isAllowed = isUsable && hash === code.hash;
        return { code, isUsable, isAllowed, isChanged: !!hash && !isAllowed };
    }

    // For publishing: null without code; else { hash, files: [{ path, content }], unused: [names] }. Throws when it is not allowed.
    async forPublish(id, folder) {
        const { code, isUsable, isAllowed } = await this.state(id, folder);
        if (!code.hasCode) return null;
        if (!isUsable) throw new UserError(t('code.publishProblem', { reason: reasonOf(code.problems.hooks || code.problems.sources) }));
        if (!isAllowed) throw new UserError(t('code.publishNotAllowed'));
        // A file that does not fit (orders.js) makes the site refuse its name. Its content was not allowed, so an empty file stands for it.
        const unused = code.unused.map(u => u.path.split('.')[0]).filter(p => /^\w+\/[A-Za-z0-9-][\w-]*$/.test(p));
        return { hash: code.hash, files: code.files.map(({ path: p, content }) => ({ path: p, content })), unused: Array.from(new Set(unused), p => p + '.unused') };
    }

    // --- Data sources ---

    // For the project screen: null without code
    async summary(id, folder) {
        const { code, isAllowed, isChanged } = await this.state(id, folder);
        return code.hasCode ? { isAllowed, isChanged, isNew: !isAllowed && !isChanged } : null;
    }

    async describe(id) {
        const folder = await this.studioData.resolveProjectPath(id);
        const { code, isUsable, isAllowed, isChanged } = await this.state(String(id), folder);
        return {
            hasCode: code.hasCode, hash: code.hash, isAllowed, isChanged, isNew: isUsable && !isAllowed && !isChanged, canAllow: isUsable && !isAllowed,
            canRevoke: isAllowed || isChanged,
            files: code.files.map(f => ({ name: '_sys/' + f.path, text: visible(f.text), isEmpty: !f.text.trim() })),
            problems: [code.problems.hooks, code.problems.sources].filter(Boolean).map(e => ({ text: visible(reasonOf(e)) })),
            unused: code.unused.map(u => ({ text: visible(reasonOf(u.reason)) })), hasUnused: code.unused.length > 0
        };
    }

    // The Data screens change the data without the hooks. entity: '' for every kind of data.
    async note(id, entity) {
        const code = scan(await this.studioData.resolveProjectPath(id));
        if (!code.hasCode) return { text: '' };
        if (entity) return { text: lookup(code, 'hooks', entity) ? t('code.noteEntity', { entity }) : '' };
        if (code.problems.hooks) return { text: t('code.noteAll') };
        const names = namesOf(code).hooks;
        return { text: names.length ? t('code.noteNames', { names: names.join(t('list.separator')) }) : '' };
    }

    // Whether an entity without records is only the name of a data source (for the list of the Data screen)
    isSourceOnly(folder) {
        const code = scan(folder), names = new Set(code.hasCode ? namesOf(code).sources.map(n => n.toLowerCase()) : []);
        return ({ entity, count }) => !count && names.has(entity.toLowerCase());
    }

    // --- Operations ---

    async allow(id, hash) {
        const rec = await this.studioData.projects.findRecord(id);
        const folder = await this.studioData.resolveProjectPath(id);
        const { code, isUsable } = await this.state(rec.id, folder);
        if (!isUsable || typeof hash !== 'string' || hash !== code.hash) throw new UserError(t('code.changedSince'));
        await db.transaction(a => a._run('INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)', [KEY + rec.id, JSON.stringify({ hash, path: folder, at: this.server.now().toISOString() })]));
        // Removed, or moved to another folder, meanwhile: what was just saved has no use
        const now = await this.studioData.projects.findRecord(id).catch(() => null);
        if (!now || path.resolve(now.path) !== folder) { await this.forget(rec.id); throw new UserError(t('code.changedSince')); }
        await this.restart(rec.id);
        return pageUrl(id, '&notice=allowed');
    }

    async revoke(id) {
        const rec = await this.studioData.projects.findRecord(id);
        await this.forget(rec.id);
        await this.restart(rec.id);
        return pageUrl(id, '&notice=revoked');
    }

    // The preview takes what is allowed when it starts
    async restart(id) {
        const { processManager } = this.server;
        if (!processManager.get(id) && !processManager.starting.has(String(id))) return;
        await processManager.stopWhenStarted(id);
        try { await this.server.startPreview(id); } catch (e) {
            await this.studioData.projects.update(id, { status: 'stopped', pid: '' });
            this.logger(`[Studio] the preview could not be started again: ${e.message}`);
            throw new UserError(t('code.notRestarted'));
        }
    }

    register(app) {
        const route = (name, run) => app.post(`/_sys/studio/code/${name}`, async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            try {
                res.redirect(303, await run(id, req.body || {}));
            } catch (e) {
                this.logger(`[Studio] code/${name} error: ${e && (e.userSafe ? e.message : e.stack || e.message)}`);
                res.redirect(303, this.server.withError(pageUrl(id), e && e.userSafe ? e.message : t('error.unexpected')));
            }
        });
        route('allow', (id, body) => this.allow(id, body.hash));
        route('revoke', (id) => this.revoke(id));
    }
}

module.exports = StudioCode;

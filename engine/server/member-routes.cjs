const fs = require('fs');
const path = require('path');
const auth = require('./auth.cjs');
const db = require('./db/index.cjs');
const messages = require('./messages.cjs');
const settings = require('./settings.cjs');
const Bracify = require('../lib/engine.cjs');
const { createMembers } = require('./members.cjs');
const i18n = require('./studio-i18n/index.cjs');
const { t, number } = i18n;

// The members of a site over HTTP (#112, docs/ja/members.md): registration, login and the change of the own account, and the list for
// the administrator, which Studio ("Members") and the published site (/_sys/members) share. members.cjs has the rules and the storage.

const COOKIE = 'bracify_member'; // the login of a member
const DEVICE_COOKIE = 'bracify_device'; // marks a browser that a member logged in with, see members.cjs
const DEVICE_SECONDS = 365 * 24 * 60 * 60;
const WORDS_MAX = 200;
const PAGE_HEADERS = {
    'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf-8');
const part = () => read('member-part.html');

// A form that registers a member
const isRegisterForm = (form) => /(?:^|\/)_sys\/auth\/register(?:[?#]|$)/.test(String(form.getAttribute('action') || '').trim());

// --- The list of the members (Studio and /_sys/members) ---

// What a POST of the list does: ?notice=<code> of what was done
const ACTIONS = {
    add: ['added', (members, { email, name, password }) => members.add({ email, name, password })],
    stop: ['stopped', (members, { id }) => members.stop(id)],
    allow: ['allowed', (members, { id }) => members.allow(id)],
    reset: ['reset', (members, { id, password }) => members.reset(id, password)],
    remove: ['removed', (members, { id }) => members.remove(id)]
};
const NOTICES = { added: 'members.added', stopped: 'members.wasStopped', allowed: 'members.wasAllowed', reset: 'members.wasReset', removed: 'members.removed' };
const PROBLEMS = { damaged: 'members.damaged', version: 'members.version', closed: 'members.unusable' };
// Codes of ?problem= that have a message for the visitors too; the rest is only for this screen
const REFUSALS = ['memberEmail', 'memberDuplicate', 'memberNameLength', 'memberNameChars', 'memberPassword', 'memberBusy'];

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// { q, page } of the address of the list, as text
const placeOf = ({ q, page }) => ({
    q: typeof q === 'string' ? q.trim().slice(0, WORDS_MAX).toWellFormed() : '',
    page: typeof page === 'string' && /^[1-9]\d{0,8}$/.test(page) ? page : ''
});
const address = (base, params) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    return query ? `${base}?${query}` : base;
};

// Does what a form of the list asks for. Returns { notice } or { problem } for the address: codes only
async function act(members, body) {
    const what = body && typeof body.do === 'string' && hasOwn(ACTIONS, body.do) ? ACTIONS[body.do] : null;
    if (!what) return { problem: 'memberGone' };
    const { errors } = await what[1](members, body);
    return errors ? { problem: errors.join() } : { notice: what[0] };
}

// The data of member-part.html. page: the address of the list, action: where its forms go, file: shown when it cannot be used,
// lang: of the texts (else that of Studio)
async function forScreen(members, query, { lang = i18n.current(), ...options }) {
    const place = placeOf(query);
    const list = await members.list({ words: place.q, page: Number(place.page) || 1 });
    return i18n.within(lang, () => describe(list, members.problem, query, place, options));
}
function describe(list, problem, query, { q, page }, { page: base, action, project = '', timeZone, file = '' }) {
    const to = (change) => address(base, { project, q, page, ...change });
    const codes = String(query.problem || '').split(',');
    const out = {
        project, q, search: base, clear: to({ q: '', page: '' }), action: address(action, { project, q, page }), problem: '', file: '', items: [], isEmpty: true, range: '', previous: '', next: '',
        notice: hasOwn(NOTICES, query.notice || '') ? t(NOTICES[query.notice]) : '',
        error: [...REFUSALS.filter(k => codes.includes(k)).map(k => messages.refusal(i18n.current(), k)), ...(codes.includes('memberGone') ? [t('members.gone')] : [])].join(' ')
    };
    if (list.errors) return { ...out, problem: t(PROBLEMS[problem] || PROBLEMS.closed), file };
    const { items, total, from, pages, page: at } = list;
    const dateText = (value) => Bracify.resolveValue("{value | date: 'yyyy/mm/dd HH:MM'}", { value, _sys: { __timeZone: timeZone } });
    return {
        ...out, items: items.map(({ createdAt, ...m }) => ({ ...m, createdText: dateText(createdAt) })), isEmpty: !items.length,
        range: items.length ? t('browse.range', { from: number(from), to: number(from + items.length - 1), total: number(total) }) : '',
        previous: at > 1 ? to({ page: String(at - 1) }) : '', next: at < pages ? to({ page: String(at + 1) }) : ''
    };
}

// The engine marks the { } of a value with a backslash, for the scripts in the browser (this page has none)
const unmark = (document) => {
    const plain = (text) => text.replace(/\\([\\{}])/g, '$1');
    const walker = document.createTreeWalker(document.body, 4); // the text nodes
    for (let node; (node = walker.nextNode());) node.data = plain(node.data);
    for (const el of document.body.querySelectorAll('*')) for (const attr of Array.from(el.attributes)) if (attr.value.includes('\\')) el.setAttribute(attr.name, plain(attr.value));
};

class MemberRoutes {
    constructor(server, localPath) {
        this.server = server;
        this.localPath = localPath; // a path of this site, or null
        this.open = null; // { dir, members } of the current project
    }

    // 'closed' | 'open', '' when the site has no members (not set, or a value that is not one of these)
    mode() {
        const { server } = this;
        return !server.manageProjects && server.currentProjectPath ? settings.effective(server.currentProjectPath).members || '' : '';
    }

    get members() {
        const { server } = this, dir = server.sessionKeyDir();
        if (!this.open || this.open.dir !== dir) {
            if (this.open) this.open.members.close();
            this.open = { dir, members: createMembers({ dir, sqlite3: db.getDriver(), logger: server.logger, ...server.memberOptions }) };
        }
        return this.open.members;
    }

    async close() {
        const { open } = this;
        this.open = null;
        if (open) await open.members.close();
    }

    part() { return part(); }

    // --- Logins ---

    cookie(req, name) { return auth.getCookie(req.headers.cookie, name) || ''; }
    setCookie(req, res, name, value, maxAge) { res.append('Set-Cookie', auth.cookie(name, value, { secure: req.secure, maxAge })); }

    // The member who is logged in: { id, name, email } or null
    async resolve(req) {
        const token = this.cookie(req, COOKIE);
        try { return token && this.mode() ? await this.members.current(token) : null; } catch (e) { return null; }
    }

    // The message key for somebody who is not logged in as a member: another one when that is because the file cannot be read
    without(req, key) {
        return this.cookie(req, COOKIE) && this.members.problem ? 'memberUnavailable' : key;
    }

    // Whether a login is one of a member: the form has an email field (an empty one too), and the site has members
    takesLogin(body) {
        return hasOwn(body, 'email') && !!this.mode();
    }

    // A member is logged in now. The administrator is not any more, in this browser.
    welcome(req, res, { token, device }) {
        this.setCookie(req, res, COOKIE, token, auth.SESSION_SECONDS);
        this.setCookie(req, res, DEVICE_COOKIE, device, DEVICE_SECONDS);
        if (this.server.hasCookieName(req.headers.cookie, auth.COOKIE_NAME)) this.setCookie(req, res, auth.COOKIE_NAME, '', 0);
    }

    // fail(message) and done() answer the request, see handleLogin
    async login(req, res, { fail, done }) {
        const { email, password } = req.body;
        const result = await this.members.login({ email, password, device: this.cookie(req, DEVICE_COOKIE), previous: this.cookie(req, COOKIE) }, auth.clientKey(req.ip));
        if (result.errors) {
            this.keepInput(req, res, 'auth/login', { email });
            return fail(await this.messageFor(req, result.errors));
        }
        this.welcome(req, res, result);
        done();
    }

    async logout(req, res) {
        if (!this.server.hasCookieName(req.headers.cookie, COOKIE)) return;
        this.setCookie(req, res, COOKIE, '', 0);
        await this.members.logout(this.cookie(req, COOKIE));
    }

    // --- The forms ---

    langOf(html) {
        const tag = /<html\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(html || '');
        const m = tag && /\slang\s*=\s*["']?([\w-]+)/i.exec(tag[0]);
        return messages.lang(m ? m[1] : '');
    }

    // The language of the page that a form was sent from
    async pageLang(req) {
        const { server } = this;
        try {
            const page = server.refererPage(req), found = page && /\.html$/i.test(page) && server.locateProjectFile(page);
            if (!found || found.segments.some(s => s.startsWith('_')) || !fs.statSync(found.file).isFile()) return 'en';
            return this.langOf((await server.loadPage(found.file, page)).composed);
        } catch (e) { return 'en'; }
    }

    async messageFor(req, errors) {
        const lang = await this.pageLang(req);
        return messages.join(lang, errors.map(key => messages.refusal(lang, key)));
    }

    // Fills the form again after a refusal. Never with a password: only what is named here is kept.
    keepInput(req, res, entity, values) {
        const { server } = this, target = server.formPageTarget(req);
        const given = Object.fromEntries(Object.entries(values).filter(([, v]) => typeof v === 'string' && v));
        if (!target || !target.viaReferer || !Object.keys(given).length) return;
        const id = server.flash.put({ path: target.path.split(/[?#]/)[0], entity, kind: 'POST', values: given, errors: {}, memberId: server.memberId(req) });
        if (id) res.append('Set-Cookie', server.flashCookie(req, id));
    }

    // work(req, res) -> { errors } or anything else for a success
    form(work) {
        return async (req, res) => {
            const { server } = this;
            res.set('Cache-Control', 'no-store');
            if (!server.currentProjectPath) return res.status(404).send('Not Found');
            req.body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            let errors;
            try { ({ errors } = await work(req, res)); } catch (e) {
                server.logger(`[Members] ${req.path} error: ${e.message}`);
                errors = ['internal'];
            }
            if (!errors) return res.redirect(303, this.localPath(req.body['data-t-redirect']) || '/');
            const text = await this.messageFor(req, errors), target = server.formPageTarget(req);
            if (!target) return res.status(400).json({ error: text });
            res.redirect(303, server.withError(target.path, text));
        };
    }

    registerForms(app) {
        const { server } = this;
        app.post('/_sys/auth/register', this.form(async (req, res) => {
            const { body } = req, { email, name, password } = body;
            const refuse = (...errors) => { this.keepInput(req, res, 'auth/register', { email, name }); return { errors }; };
            if (this.mode() !== 'open') return refuse('registerClosed');
            const spam = server.refuseSpam(req, body);
            // A bot gets the answer of a registration
            if (spam === 'honeypot') return {};
            if (spam) return refuse(spam);
            const result = await this.members.register({ email, name, password, confirm: body.password_confirm }, {
                source: auth.clientKey(req.ip), cap: settings.effective(server.currentProjectPath).publicMaxRecords, previous: this.cookie(req, COOKIE)
            });
            if (result.errors) {
                if (result.errors.includes('cap')) server.getProtectionStats().refuse('cap');
                return refuse(...result.errors);
            }
            this.welcome(req, res, result);
            return result;
        }));
        const asMember = (work) => this.form(async (req, res) => (req.bracifyMember ? work(req, res, this.cookie(req, COOKIE)) : { errors: [this.without(req, 'memberNeeded')] }));
        app.post('/_sys/auth/account', asMember((req, res, token) => this.members.rename(token, req.body.name)));
        app.post('/_sys/auth/password', asMember(async (req, res, token) => {
            const { current_password: current, password, password_confirm: confirm } = req.body;
            const result = await this.members.changePassword(token, { current, password, confirm }, auth.clientKey(req.ip));
            if (!result.errors) this.setCookie(req, res, DEVICE_COOKIE, result.device, DEVICE_SECONDS);
            return result;
        }));
    }

    // --- /_sys/members ---

    isPage(url) { return /^\/_sys\/members\/?(?:[?#]|$)/i.test(url); }

    // Only on a site with an admin password that has members, or had some
    async isPageOpen() {
        if (!this.server.currentProjectPath || !this.server.adminCredential()) return false;
        if (this.mode()) return true;
        const { errors, total } = await this.members.list();
        return !!errors || total > 0;
    }

    registerPage(app) {
        const { server } = this;
        app.all('/_sys/members', async (req, res, next) => {
            try {
                if (!['GET', 'HEAD', 'POST'].includes(req.method) || !await this.isPageOpen()) return next();
                res.set(PAGE_HEADERS);
                res.vary('Cookie, Accept-Language');
                if (req.method === 'POST' && !(server.checkOrigin(req, res) && server.checkSameSite(req, res))) return;
                const lang = i18n.match((req.acceptsLanguages() || [])[0]);
                const { login, ...query } = Object.fromEntries(new URL(req.url, 'http://bracify-internal.local').searchParams);
                if (!req.bracifyUser) return server.sendAdminLogin(res, address('/_sys/members', placeOf(query)), login, lang);
                if (req.method === 'POST') return res.redirect(303, address('/_sys/members', { ...placeOf(query), ...await act(this.members, req.body) }));
                res.type('html').send(await this.renderPage(query, lang));
            } catch (e) {
                server.logger(`[Members] /_sys/members error: ${e.message}`);
                if (!res.headersSent) res.status(500).send('Internal Server Error');
            }
        });
    }

    async renderPage(query, lang) {
        const { server } = this, { timeZone } = settings.effective(server.currentProjectPath);
        const members = await forScreen(this.members, query, { page: '/_sys/members', action: '/_sys/members', timeZone, lang });
        const [html, list] = i18n.within(lang, () => [i18n.page(read('member-page.html')), i18n.page(part())]);
        const renderer = await server.getRenderer();
        return renderer.processHTML(html, { members, _sys: { query: {}, params: {} } }, async () => list, async () => null, null, { beforeSerialize: unmark });
    }
}

module.exports = { MemberRoutes, isRegisterForm, act, forScreen, placeOf, address };

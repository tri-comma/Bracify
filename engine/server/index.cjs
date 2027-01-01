const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const db = require('./db/index.cjs');
const ProcessManager = require('./process-manager.cjs');
const StudioData = require('./studio-data.cjs');
const studioGuard = require('./studio-guard.cjs');
const i18n = require('./studio-i18n/index.cjs');
const Bracify = require('../lib/engine.cjs');
const { forms } = Bracify; // the rules shared with local mode (#56)
const ENGINE_FILE = path.join(__dirname, '../lib/engine.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');
const schemaScanner = require('./schema-scanner.cjs');
const ssrData = require('./ssr-data.cjs');
const auth = require('./auth.cjs');
const protection = require('./protection.cjs');
const messages = require('./messages.cjs');
const { createFlashStore } = require('./flash.cjs');
const { createNotifier } = require('./notify.cjs');
const { createConfirmStore, buildFormLabels } = require('./confirm.cjs');
const uploads = require('./uploads.cjs');
const { isPublicPath, pagePath, isSamePage, locate, isDataFile, readInclude } = require('./public-path.cjs');
const { secretNames, normalName } = require('./secret-names.cjs');
const ownership = require('./ownership.cjs');
const { logUrl, maskUrl, logText } = require('./log-text.cjs');
const { ProjectCode } = require('./project-code.cjs');
const codeRun = require('./code-run.cjs');
const qs = require('qs');

// _sys.query for SSR, built from the raw URL exactly like the client (Object.fromEntries(url.searchParams)):
// a repeated param resolves to its LAST value, and `a[b]=1` stays a flat key instead of Express/qs nesting (Issue #47).
function buildSysQuery(req) {
    try { return Object.fromEntries(new URL(req.originalUrl || req.url, "http://bracify-internal.local").searchParams); }
    catch (e) { return {}; }
}

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const { accessLevel, strongest, unknownAccess } = require('./access-meta.cjs');
const errorPage = require('./error-page.cjs');
const { Feeds } = require('./feeds.cjs');
const { MemberRoutes, isRegisterForm } = require('./member-routes.cjs');
const { watchTree } = require('./watch-tree.cjs');
const { LiveReload, kindOf, isLocalHost } = require('./live-reload.cjs');

// A site-local path ("/..."), never a protocol-relative or foreign target: used for the redirects after login / logout
function localPath(value) {
    if (typeof value !== 'string' || !value || value.length > 2000) return null;
    if (!/^\/(?![\/\\])/.test(value) || /[\x00-\x1f\x7f\\]/.test(value)) return null;
    return value;
}

const statOf = (file) => { try { return fs.statSync(file); } catch (e) { return null; } };
const isFile = (file) => !!statOf(file)?.isFile();
const isFolder = (file) => !!statOf(file)?.isDirectory();

// Whether a kept URL path leads to the page now served (decoded). A malformed one leads nowhere.
const leadsTo = (urlPath, page) => { try { return isSamePage(decodeURIComponent(urlPath), page); } catch (e) { return false; } };

// Removes every error=... parameter from a path+query (a login error must never end up inside a "next" target)
const stripError = (url) => String(url).replace(/([?&])(?:error=[^&#]*(?:&|(?=#|$)))+/g, '$1').replace(/[?&](?=#|$)/, '');

// The login page Bracify serves when a protected page is requested and the project has no login.html. isMember: the form of the members
// (#112), else that of the administrator. lang: 'ja' or 'en'
const LOGIN_TEXTS = {
    en: {
        member: 'Log in', admin: 'Log in', email: 'Email address', password: 'Password', button: 'Log in',
        wrong: 'Wrong password.', many: 'Too many failed logins. Try again later.', failed: 'Internal Server Error'
    },
    ja: {
        member: 'ログイン', admin: '管理者のログイン', email: 'メールアドレス', password: 'パスワード', button: 'ログイン',
        wrong: 'パスワードが違います。', many: '失敗が続いたため、しばらく受け付けません。15 分ほど待ってください。', failed: 'ログインできませんでした。時間をおいて、もう一度試してください。'
    }
};
function builtInLoginPage(next, error, { isMember = false, lang = 'en' } = {}) {
    const t = LOGIN_TEXTS[lang], title = isMember ? t.member : t.admin;
    return `<!DOCTYPE html>\n<html lang="${lang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">` +
        `<title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:22rem;margin:4rem auto;padding:0 1rem}` +
        'input,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box;margin:.25rem 0 .75rem}.err{color:#b91c1c}</style></head><body>' +
        `<h1>${title}</h1>` +
        (error ? `<p class="err">${escapeHtml(error)}</p>` : '') +
        '<form method="POST" action="/_sys/auth/login">' +
        `<input type="hidden" name="next" value="${escapeHtml(next || '')}">` +
        (isMember ? `<label>${t.email}<input type="email" name="email" required autocomplete="username"></label>` : '') +
        `<label>${t.password}<input type="password" name="password" required autocomplete="current-password"></label>` +
        `<button type="submit">${t.button}</button></form></body></html>`;
}

// Spam protection (#124): limits that are not settings
const PUBLIC_MIN_MS = 2000;
const PUBLIC_MAX_BYTES = 32768;
const PUBLIC_MAX_FIELDS = 100;
const SPAM_STATUS = { size: 413, tooFast: 400, token: 400, rate: 429 };
const FLASH_COOKIE = 'bracify_flash';
const FLASH_MAX_AGE = 300;
// Confirmation page (#121): the key of the pending input of a browser, for 30 minutes
const CONFIRM_COOKIE = '__bracify_confirm';
const CONFIRM_MAX_AGE = 1800;
const PROTO_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

// A size limit ('100kb', '1mb', a number of bytes) in bytes
function toBytes(value, fallback = 102400) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    const m = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(String(value));
    if (!m) return fallback;
    return Math.floor(Number(m[1]) * ({ b: 1, kb: 1024, mb: 1048576, gb: 1073741824 }[(m[2] || 'b').toLowerCase()]));
}

// Written by the server into public forms; never part of a record
const PROTECTION_FIELDS = ['data-t-hp', 'data-t-ts'];

// Number of values in a record, counting every nested key and array element (iterative, stops early past the limit)
function countFields(value) {
    let n = 0;
    const stack = [value];
    while (stack.length) {
        const v = stack.pop();
        for (const child of Array.isArray(v) ? v : Object.values(v)) {
            if (child !== null && typeof child === 'object') stack.push(child);
            else if (++n > PUBLIC_MAX_FIELDS) return n;
        }
    }
    return n;
}

// Whether an update would replace a stored value with an empty one, in any field, or a list or a group of values with another one
// (what goes with it cannot be told)
function emptiesStored(stored, sent) {
    const isGroup = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const holdsEmpty = (v) => v === '' || (v !== null && typeof v === 'object' && Object.values(v).some(holdsEmpty));
    if (stored === undefined || stored === null || stored === '') return false;
    if (isGroup(stored) && isGroup(sent)) return Object.entries(sent).some(([k, v]) => Object.prototype.hasOwnProperty.call(stored, k) && emptiesStored(stored[k], v));
    if (typeof stored === 'object' && Object.keys(stored).length) return JSON.stringify(sent) !== JSON.stringify(stored);
    return sent === '' || (typeof stored !== 'object' && holdsEmpty(sent));
}

// The names in data-t-shown (a JSON list written by injectShownNames)
function shownNames(marker) {
    let list = null;
    try { list = JSON.parse(marker); } catch (e) { /* nothing was shown */ }
    return new Set((Array.isArray(list) ? list : []).map(normalName));
}

class EngineServer {
    constructor(port, logger, options = {}) {
        this.port = (port !== undefined && port !== null) ? port : 8080;
        this.logger = logger || console.log;
        settings.setLogger(this.logger);

        // Inject dependencies
        if (options.sqlite3) {
            db.setDriver(options.sqlite3);
        }

        // Request body size limit for JSON / urlencoded parsers (Issue #44)
        this.bodyLimit = options.bodyLimit || '100kb';

        // Runtime options (Issue #105): watch (default true; start.cjs passes false in production), dataDir, host, trustProxy
        this.watch = options.watch !== false;
        // Mode (#106): dev (preview, tests) never enforces admin protection and only warns; start.cjs passes dev explicitly.
        // The constructor default stays "dev" so code that builds a server without options keeps writing freely.
        this.dev = options.dev !== undefined ? !!options.dev : (options.watch !== false);
        this.dataDir = options.dataDir || null;
        // The permission to run the JavaScript of the project (#109): true, a fingerprint, or null. codeTimeoutMs is a test seam.
        this.allowCode = options.allowCode || null;
        this.codeTimeoutMs = options.codeTimeoutMs;
        this.code = null;
        this.templatesDir = options.templatesDir || null; // Studio only: the templates of "New project" (#111)
        // Studio answers this computer only (#129)
        this.host = options.host || (options.manageProjects ? '127.0.0.1' : null);
        // A preview started by Studio (start.cjs): every request must be made to localhost or an IP address
        this.localOnly = options.localOnly === true;

        this.app = express();
        if (options.trustProxy) this.app.set('trust proxy', 'loopback');
        this.server = null;
        this.currentProjectPath = null;

        // Child-process manager for multi-project execution (Issue #14)
        // Only the system (Studio) server enables it: options.manageProjects
        this.manageProjects = !!options.manageProjects;
        // Admin protection (writes, protected pages) is enforced on project servers in production only; Studio never enforces
        this.enforceAccess = !this.dev && !this.manageProjects;
        this.rateLimiter = auth.createRateLimiter();
        // Wrong passwords in the conditions of the project's own login pages, counted apart from the administrator login
        this.passwordLimiter = auth.createRateLimiter();
        this.scanWarned = new Set(); // warnings of the form scan already logged
        this.scanFailed = ''; // why the last form scan failed, already logged
        // Spam protection for forms anyone can send (#124): send limiter per client, refusal counters per data folder.
        // publicMinMs (tests only, not documented): the shortest time between rendering a form and sending it.
        this.publicMinMs = Number.isFinite(options.publicMinMs) && options.publicMinMs >= 0 ? options.publicMinMs : PUBLIC_MIN_MS;
        this.sendLimiter = protection.createSendLimiter();
        // Values and messages of refused form sends, handed over once to the next page view (#120)
        this.flash = createFlashStore({ now: options.flashNow });
        // The input waiting on a confirmation page (#121); confirmNow is a test seam like flashNow
        this.confirm = createConfirmStore({ now: options.confirmNow });
        this.confirmWarned = new Set();
        // Feeds with a data-t-required that has no effect, already warned about (#127)
        this.feedWarned = new Set();
        // Relations that find nothing (#57), told once; Studio's own pages are not the author's
        this.relationNotice = this.manageProjects ? null : Bracify.relationNotices((line) => this.logger(line));
        // The time of the created / updated times, _sys.now and _sys.today (#122); options.now is a test seam like flashNow
        this.now = () => new Date(typeof options.now === 'function' ? options.now() : Date.now());
        // Mail notification, auto-reply and webhook for data-t-notify forms (#108); mailTransport / webhookFetch are test seams
        this.notifier = createNotifier({ logger: this.logger, transport: options.mailTransport, fetchImpl: options.webhookFetch });
        this.protectionStatsCache = null;
        // The members of the site (#112). memberOptions is a test seam: see createMembers
        this.memberOptions = options.memberOptions || {};
        this.memberRoutes = new MemberRoutes(this, localPath);
        this.metaWarned = new Set(); // bracify-access values that protect nothing, already warned about
        this.accessWarnedFor = null;
        this.processManager = new ProcessManager(this.logger, {
            onUnexpectedExit: (id) => this.markProjectStopped(id)
        });
        if (this.manageProjects) {
            this.studioData = new StudioData(this);
            // Never leave orphaned children if the parent dies
            this.onExit = () => this.processManager.killAllSync();
            process.on('exit', this.onExit);
        }

        // Cache loaded renderer
        this.renderer = null;

        // On-memory template cache (resolved SSI)
        this.templateCache = new Map();
        this.templateGen = 0; // counts the times the cache was dropped
        // Write-form schema per entity for Data API validation (Issue #53); dropped together with the template cache
        this.writeSchemaCache = null;
        // Client engine bytes + ETag served at /bracify.js, reloaded when the file's mtime changes (Issue #55)
        this.engineCache = null;
        this.watcher = null;
        // The preview updates itself when something is saved (#132). Only start.cjs --dev passes liveReload; null everywhere else.
        this.live = options.liveReload === true && this.dev && this.watch && !this.manageProjects ? new LiveReload({
            hasProject: () => !!this.currentProjectPath,
            isListening: () => !!this.server && this.server.listening,
            dataVersion: () => db.dataVersion(),
            logger: this.logger
        }) : null;

        this.setup();
    }

    async getRenderer() {
        if (!this.renderer) {
            // dynamic import for ESM
            this.renderer = await import('./renderer.cjs');
        }
        return this.renderer;
    }

    // Write forms of the project grouped by entity: Map(entity -> [{ fields }]), cached until an HTML file changes.
    // The map also carries `publicAccess` (Map(entity -> Set of 'POST' | 'PUT' | 'DELETE')): the kinds opened by
    // data-t-access="public" forms (#106), and `userAccess`: those opened to the members (#112), and what the forms say about the
    // creator of a record (#113, see scanProjectWriteSchema). Delete forms are scanned for that only; they are not validation forms.
    // Partials included inside a form (data-t-include) are expanded so their fields are seen.
    // A failed scan (a file that could not be read) is logged and NOT cached; callers then skip validation (fail open) rather than
    // block every write, and hand no data to pages (see hiddenFields).
    async getWriteSchema() {
        if (!this.currentProjectPath) return new Map();
        if (!this.writeSchemaCache) {
            const root = this.currentProjectPath;
            const warn = (line) => {
                if (this.scanWarned.has(line)) return;
                this.scanWarned.add(line);
                this.logger(line);
            };
            const build = schemaScanner.scanProjectWriteSchema(root, (includePath) => readInclude(root, includePath, null, console.warn), { warn });
            this.writeSchemaCache = build;
            build.then((schema) => {
                this.scanFailed = '';
                // (#113) see readLevelOf in ownership.cjs
                if ((schema.hasUnreadFolder || schema.hasUnreadPart) && (this.memberRoutes.mode() || schema.readAccess.size)) {
                    warn('[Access] WARNING: a part of the project cannot be read and may hold a data-t-read, so data without one is shown to the administrator only. Make it readable');
                }
            }, (e) => {
                if (this.writeSchemaCache === build) this.writeSchemaCache = null;
                // Which file it was, once per failure (every page asks again)
                const reason = schemaScanner.scanFailure(e);
                if (this.scanFailed !== reason) this.logger(`[Bracify] The forms of the project could not be read (${reason}), so the pages get no data until they can be`);
                this.scanFailed = reason;
            });
        }
        return this.writeSchemaCache;
    }

    // The write schema for one request: every question of it gets its answer from the same scan, also when a file changes meanwhile.
    // Without that, a write could be open by one scan and miss the condition on the creator by the next (#113).
    schemaOf(req) {
        if (!req.writeSchema) {
            req.writeSchema = this.getWriteSchema();
            req.writeSchema.catch(() => { /* for whoever awaits it */ });
        }
        return req.writeSchema;
    }

    // Drop the cached write schema and rebuild it in the background (debounced), so writes rarely wait for a scan
    invalidateWriteSchema() {
        this.writeSchemaCache = null;
        clearTimeout(this.writeSchemaTimer);
        this.writeSchemaTimer = setTimeout(() => this.warmWriteSchema(), 300);
        if (this.writeSchemaTimer.unref) this.writeSchemaTimer.unref();
    }

    warmWriteSchema() {
        if (!this.currentProjectPath) return;
        this.getWriteSchema().catch(() => { /* surfaced (once) on the first write that needs it */ });
    }

    // Locates a project-relative path on disk, confined to the project both lexically and after
    // following symlinks/junctions (Issues #36, #68).
    // Returns { file, segments, root } (canonical path, its segments relative to the real project root, and that root),
    // false when the path escapes the project, null when it does not exist.
    locateProjectFile(relPath) {
        try { return locate(this.currentProjectPath, relPath); } catch (e) { return null; }
    }

    // The URL of a folder requested without its last "/" ("/games" -> "/games/"), or null when there is no public index.html in it.
    // Built from the names, so that it always stays on this site.
    folderUrl(req, reqPath) {
        const names = reqPath.split(/[\/\\]/).filter(s => s && s !== '.');
        if (!names.length || names.includes('..')) return null;
        const index = this.locateProjectFile(reqPath + '/index.html');
        if (!index || !isFile(index.file) || index.segments.some(seg => seg.startsWith('_')) || !isPublicPath(index.segments)) return null;
        const query = req.originalUrl.indexOf('?');
        return '/' + names.map(encodeURIComponent).join('/') + '/' + (query < 0 ? '' : req.originalUrl.slice(query));
    }

    // Sends the client engine (the /bracify.js response). Bytes and ETag are cached by mtime.
    serveEngine(req, res, next) {
        let entry;
        try {
            const mtime = fs.statSync(ENGINE_FILE).mtimeMs;
            if (!this.engineCache || this.engineCache.mtime !== mtime) {
                const src = fs.readFileSync(ENGINE_FILE);
                this.engineCache = { mtime, src, etag: '"' + crypto.createHash('sha1').update(src).digest('base64') + '"' };
            }
            entry = this.engineCache;
        } catch (e) { return next(); }
        res.type('text/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('ETag', entry.etag);
        // Conditional GET is answered here: Express's req.fresh also honours a request Cache-Control: no-cache,
        // which fetch() adds to every conditional request, so it would never reply 304.
        const inm = String(req.headers['if-none-match'] || '');
        if (inm.split(',').some(t => t.trim().replace(/^W\//, '') === entry.etag) || inm.trim() === '*') return res.status(304).end();
        res.send(entry.src);
    }

    // Studio's Data and Members screens have what was searched for in their address (#131), and a form with the wrong method sends a
    // password in it (#112)
    urlForLog(req) {
        return maskUrl(this.manageProjects ? logUrl(req.url) : req.url);
    }

    // The HTML of a Studio screen with its texts ({t.key}) in the display language (#128); that of a site stays as it is
    withTexts(html) {
        return this.manageProjects && typeof html === 'string' ? i18n.page(html) : html;
    }

    // The screens that were read so far have the texts of the earlier language
    languageChanged() {
        this.templateCache.clear();
        this.templateGen++;
    }

    // Reads an include file confined to the project (no traversal, no _sys, no symlink escape).
    // Returns '' (empty include) for rejected paths, null when the file does not exist.
    resolveInclude(includePath, folder) {
        // The list of the members is the same on the screen of Studio and on /_sys/members of a site (#112)
        if (this.manageProjects && includePath === '_parts/members.html') return this.withTexts(this.memberRoutes.part());
        try { return this.withTexts(readInclude(this.currentProjectPath, includePath, folder, console.warn, this.sessionKeyDir())); } catch (e) { return null; }
    }

    setup() {
        // Before anything reads the body (#129)
        if (this.manageProjects) this.app.use(studioGuard(this));
        if (this.localOnly) this.app.use((req, res, next) => {
            if (isLocalHost(req.headers.host)) return next();
            this.logger('[Security] Refused a request to the preview: Host');
            res.status(403).send('Forbidden');
        });

        // The real size of the body is recorded for the public write limit (#124): Content-Length is absent on chunked requests
        const measure = (req, res, buf) => { req.bodyBytes = (req.bodyBytes || 0) + buf.length; };
        this.app.use(bodyParser.json({ limit: this.bodyLimit, verify: measure }));
        this.app.use(bodyParser.urlencoded({ extended: true, limit: this.bodyLimit, verify: measure }));

        // Body parser failures: generic responses, real error only in the log (Issue #44)
        this.app.use((err, req, res, next) => {
            this.logger(`[Engine] Request error: ${err && err.message}`);
            if (res.headersSent) return next(err);
            const status = (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) ? err.status : 500;
            if (err && err.type === 'entity.too.large') return res.status(413).send('Payload Too Large');
            if (status === 500) return res.status(500).send('Internal Server Error');
            res.status(status === 413 ? 413 : 400).send('Bad Request');
        });

        // Requests without a parsed body (e.g. empty POST/DELETE) get an empty object
        this.app.use((req, res, next) => {
            if (!req.body || typeof req.body !== 'object') req.body = {};
            next();
        });

        // Before the logger (its requests would fill the log) and the underscore guard
        if (this.live) this.live.register(this.app);

        // Logger middleware
        this.app.use((req, res, next) => {
            if (this.logger) this.logger(`[Engine] ${req.method} ${this.urlForLog(req)}`);
            next();
        });

        // The logged-in administrator of this request (#106): { role: 'admin' } or null
        // The logged-in member (#112) is kept apart: { id, name, email } or null, and null while the administrator is logged in. What only
        // the administrator may do asks for bracifyUser.
        this.app.use(async (req, res, next) => {
            req.bracifyUser = this.resolveUser(req);
            req.bracifyMember = req.bracifyUser ? null : await this.memberRoutes.resolve(req);
            next();
        });

        // The client engine at one URL for every mode (Issue #55). Always the server's own copy (a same-named project file
        // never replaces it), so SSR and the browser run the same version. Root only; Express adds ETag / HEAD / 304.
        this.app.get('/bracify.js', (req, res, next) => this.serveEngine(req, res, next));

        // Uploaded files (#107). Registered before the underscore guard below, which would block every /_sys/ GET. The id is the
        // only thing read from the URL (22 base64url characters), so nothing outside the uploads folder can be reached.
        // Project servers only: the Studio server has no uploads of its own.
        if (this.manageProjects) this.app.get('/_sys/studio/files/:id', (req, res) => {
            (async () => {
                let dir = null;
                try { dir = path.join(await this.studioData.resolveProjectPath((req.query || {}).project), '_sys', 'uploads'); } catch (e) { /* unknown project */ }
                if (!dir) return res.status(404).send('Not Found');
                await this.serveUpload(req, res, { dir, all: true });
            })().catch((e) => {
                this.logger(`[Engine] Upload error: ${e && e.message}`);
                if (!res.headersSent) res.status(500).send('Internal Server Error'); else res.destroy();
            });
        });
        if (!this.manageProjects) this.app.get('/_sys/files/:id', (req, res) => {
            this.serveUpload(req, res).catch((e) => {
                this.logger(`[Engine] Upload error: ${e && e.message}`);
                if (!res.headersSent) res.status(500).send('Internal Server Error');
                else res.destroy();
            });
        });

        // External feeds for the client engine (#150): what this server fetched for a feed href written in the project's
        // HTML, with its `_` conditions applied: { data, total }. Any other href is 404 (never a relay to arbitrary URLs).
        // Registered before the underscore guard below, which would block every /_sys/ GET.
        this.app.get('/_sys/feeds.json', (req, res) => {
            (async () => {
                const href = typeof (req.query || {}).href === 'string' ? req.query.href : '';
                const feeds = this.feeds();
                if (!href || !feeds || !feeds.isAllowed(href)) return res.status(404).json({ error: 'Not Found' });
                const data = await feeds.source(href, { maxLimit: () => settings.effective(this.currentProjectPath).maxLimit });
                const total = data && typeof data._total === 'number' ? data._total : (Array.isArray(data) ? data.length : 1);
                res.set('Cache-Control', 'no-store').json({ data, total });
            })().catch((e) => {
                this.logger(`[Feed] Error: ${e && e.message}`);
                if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
            });
        });

        // The members of a published site (#112), before the underscore guard too
        if (!this.manageProjects) this.memberRoutes.registerPage(this.app);

        // Serve Engine Libs (legacy /engine/engine.cjs; .cjs must be sent as JavaScript, not application/node)
        this.app.use('/engine', express.static(path.join(__dirname, '../lib'), {
            setHeaders: (res, file) => { if (/\.c?js$/i.test(file)) res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); }
        }));

        // --- Underscore Guard (Security Issue #7) ---
        this.app.use((req, res, next) => {
            // (.well-known is a public folder: what starts with "_" in it is answered as a file that is not there, see isPublicPath)
            if (req.method === 'GET' && !req.path.startsWith('/.well-known/') && req.path.split('/').some(p => p.startsWith('_'))) {
                this.logger(`[Security] Blocked direct GET access to system resource: ${this.urlForLog(req)}`);
                return res.status(403).send('Access Denied');
            }
            next();
        });

        // --- CSRF Guard (Issue #33) ---
        // Every state-changing request under /_sys/ must be same-origin (Origin absent or matching Host).
        // No CORS headers are sent, so cross-origin pages cannot read responses either.
        this.app.use('/_sys', (req, res, next) => {
            if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
            if (!this.checkOrigin(req, res)) return;
            next();
        });
        this.app.use('/_sys/auth', (req, res, next) => { if (this.checkSameSite(req, res)) next(); });

        // --- Data API (Collection Support) ---
        // Route: /_sys/data/:entity.json
        // Supports GET (Find), POST (Create), PUT (Update), DELETE (Remove)

        // Studio's own list is changed through /_sys/studio/projects/ only, where folders are checked (#129)
        if (this.manageProjects) this.app.all('/_sys/data/:entity.json', async (req, res) => {
            // The body is read to its end (and dropped) so that the answer reaches the client
            if (!req.readableEnded) await new Promise((resolve) => { req.on('end', resolve); req.on('close', resolve); req.on('error', resolve); req.resume(); });
            if (!res.headersSent) res.status(404).send('Not Found');
        });

        this.app.all('/_sys/data/:entity.json', async (req, res) => {
            const entity = req.params.entity;
            const { _method, ...filters } = req.query || {};
            // HTML forms can only send GET/POST: allow POST ... ?_method=PUT|DELETE
            const override = String(_method || '').toUpperCase();
            const method = (req.method === 'POST' && (override === 'PUT' || override === 'DELETE')) ? override : req.method;

            // Security Check
            if (!/^[a-zA-Z0-9_-]+$/.test(entity) || entity.startsWith('_')) {
                this.logger(`[Security] Blocked invalid or system entity: ${entity}`);
                req.resume(); // a multipart body is read to its end (and dropped) so that the answer reaches the client
                return res.status(400).send('Invalid entity name');
            }

            // CSRF is enforced by the /_sys middleware above (incl. POST ?_method=PUT|DELETE)

            if (method === 'GET') {
                this.logger(`[Security] Blocked direct GET access to data entity: ${entity}`);
                return res.status(403).send('Access Denied');
            }

            const wantsHtml = () => {
                const ct = String(req.header('Content-Type') || '');
                return /^application\/x-www-form-urlencoded/i.test(ct) || req.accepts(['json', 'html']) === 'html';
            };
            // Own properties only: never pick up an inherited `id`
            const ownId = (o) => (o && Object.prototype.hasOwnProperty.call(o, 'id')) ? o.id : undefined;

            // --- Refusing a write (#120) ---
            // Language, labels and messages come from the form of the page the send came from (see refusalContext).
            let refusalCtx = null;
            const context = async () => {
                if (!refusalCtx) refusalCtx = await this.refusalContext(entity, method, req);
                return refusalCtx;
            };
            // Answers a refused write: form sends go back to the form page (?error= summary, input kept in a one-time flash),
            // API clients get JSON. `errors` ({ dotted field: message }) only for validation errors.
            const deny = async (status, text, errors) => {
                const dest = wantsHtml() ? this.formPageTarget(req) : null;
                if (!dest) return res.status(status).json(errors ? { error: text, errors } : { error: text });
                const target = dest.path;
                let flashId = null;
                // Kept only when the visitor goes back to the page they sent from (a same-origin Referer): a cookie set on a
                // redirect that came from data-t-redirect alone could be planted by another site
                try { if (dest.viaReferer) flashId = this.keepFlash(req, entity, method, target, errors, await context()); }
                catch (e) { this.logger(`[Engine] Could not keep the form input: ${e.message}`); }
                if (flashId) res.append('Set-Cookie', this.flashCookie(req, flashId));
                return res.redirect(303, this.withError(target, text));
            };
            // A refusal that is not a validation error
            const refuse = async (status, key) => {
                const ctx = await context();
                return deny(status, messages.refusal(ctx.lang, key), null);
            };
            // A write that the code of the project (#109) refused or could not take: see code-run.cjs
            const refuseCode = async (refusal) => {
                const text = codeRun.refusalText(this, refusal, (await context()).lang);
                return deny(refusal.status, text, refusal.field ? Object.fromEntries([[refusal.field, text]]) : undefined);
            };
            // Validation errors ([{ field, code, params }]): one message per field, the summary joins them in field order
            const refuseValidation = async (list) => {
                const { errors, summary } = forms.errorTexts(list, await context());
                return deny(400, summary, errors);
            };
            // An id is a string or a finite number (a boolean/array/object would be coerced by the DB and could hit another record)
            const badId = (...ids) => ids.some(x => x !== undefined && !(typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x))));
            // Checks and types a body with the entity's write forms (see checkWrite in engine.cjs). partial: { listed } of an update
            const validateWrite = async (body, partial = null, forceJson = false) => {
                let declared;
                try { declared = (await this.schemaOf(req)).get(entity); this.schemaWarned = false; }
                catch (e) {
                    // Fail open: a broken scan must not block every write. Warn once until a scan succeeds again.
                    if (!this.schemaWarned) { this.schemaWarned = true; this.logger(`[Engine] WARNING: form schema scan failed, Data API writes are NOT validated: ${e.message}`); }
                    return { body };
                }
                if (!declared) return { body };
                // forceJson: values that were already converted (the pending input of a confirmation page, #121)
                return forms.checkWrite(declared, body, { json: forceJson || !!req.is('json'), listed: partial && partial.listed });
            };
            // The multipart read of this send (#107): its temp files, and the files stored so far (removed again unless saved)
            let up = null;
            let committed = false;
            const uploadsDir = this.uploadsDir();
            // Files of a send that cannot be saved as it is: a 6th file, or a file field sent without enctype="multipart/form-data"
            // (true once the refusal has been answered)
            const fileRefusal = async (fileInfo) => {
                if (up && up.tooMany) { await refuse(400, 'tooManyFiles'); return true; }
                if (!up && req.is('application/x-www-form-urlencoded') && (Object.keys(req.body || {}).some(k => fileInfo.isFileKey(k)) || fileInfo.presentIn(req.body))) { await refuse(400, 'multipartRequired'); return true; }
                return false;
            };
            // Before the validation: each file of a known file field stands in the body as its name (so `required` is met), and
            // its type / size errors are collected. Files of a name that is no file field of the entity are not kept.
            // isKnown(name): whether the visitor may write the field
            const prepareFiles = (fileInfo, body, uploadMaxMB, isKnown = () => true) => {
                const errors = [], send = [];
                for (const f of (up ? up.files : [])) {
                    if (!fileInfo.names.has(f.field) || !isKnown(f.field)) continue;
                    const name = uploads.cleanName(f.filename);
                    const type = f.tooBig ? uploads.OCTET : uploads.detectType(f.head);
                    if (f.tooBig) errors.push({ field: f.field, code: 'fileSize', params: { max: uploadMaxMB } });
                    else if (!fileInfo.accepts(f.field, name, type)) errors.push({ field: f.field, code: 'fileType', params: {} });
                    schemaScanner.setPath(body, f.field, name);
                    send.push({ f, name, type });
                }
                return { errors, send };
            };
            // A "required" error of a file field is the "choose a file" message
            const fileCodes = (fileInfo, list) => list.map(e => (fileInfo.names.has(e.field) && e.code === 'required') ? { ...e, code: 'fileRequired' } : e);
            // Moves the files to their ids and writes their metadata: who may open them is decided by the kind of the write
            const storeFiles = async (send, access) => {
                const out = [];
                for (const { f, name, type } of send) {
                    const r = await uploads.store(uploadsDir, f, { name, type, size: f.size, access, entity, field: f.field });
                    up.moved.push(r.id);
                    out.push({ field: f.field, id: r.id, value: r.value });
                }
                return out;
            };
            try {
                // Write protection (#106): the administrator, or a data-t-access="public" form of the same kind, may write, and a member
                // may send a data-t-access="user" form (#112). Everyone else is refused in production and only warned about in dev. The
                // Studio server is exempt. publicWrite: a send by one of these forms, by somebody who is not the administrator.
                const isWrite = method === 'POST' || method === 'PUT' || method === 'DELETE';
                const anonymousWrite = !this.manageProjects && isWrite && !req.bracifyUser;
                const openTo = anonymousWrite ? await this.writeOpenTo(entity, method, req) : '';
                // Data with a creator (#113): what is sent never says who made a record, a visitor writes the fields of the opened forms
                // only (`scope`), and a member changes only the records of their own (`ownerId`). A member who is logged in gets
                // the same answers in dev mode as in production.
                const { isRecorded, scope } = isWrite ? await this.recordRules(entity, method, openTo, req) : { isRecorded: false, scope: null };
                const enforceAccess = this.enforceAccess || ((isRecorded || openTo === 'owner') && !!req.bracifyMember);
                const makerId = isRecorded && !req.bracifyUser ? this.memberId(req) : '';
                // Without a member an owner form is open only in dev mode, to somebody who is not logged in
                const isTrial = !this.enforceAccess && !req.bracifyMember;
                const publicWrite = openTo === 'public' || (openTo === 'user' && (!!req.bracifyMember || isTrial)) || (openTo === 'owner' && (!!makerId || isTrial));
                const isOwnWrite = publicWrite && openTo === 'owner', ownerId = isOwnWrite ? makerId : '';
                const limitFields = (body) => {
                    ownership.dropSent(body);
                    if (!publicWrite) return body;
                    const { body: kept, left } = scope.limit(body);
                    if (left.length) this.logger(`[Access] ${method} to "${entity}": not saved, because no form that is open for this has the field: ${logText(left.join(', '))}`);
                    return kept;
                };
                // The answer to a write that is not open to this visitor
                const refuseAccess = (level) => {
                    const hasCredential = !!this.adminCredential();
                    this.logger(`[Access] Refused an anonymous ${method} to "${entity}"` + (hasCredential ? '' : ' (no admin password is set)'));
                    return refuse(401, ['user', 'owner'].includes(level) && this.memberRoutes.mode() ? this.memberRoutes.without(req, 'memberLogin') : hasCredential ? 'adminLogin' : 'adminNoPassword');
                };
                // The file fields of the entity's forms (#107)
                const fileInfo = await this.uploadFields(entity, req);
                const limits = settings.effective(this.currentProjectPath);
                // The save step of a confirmation page (#121): POST ...?_confirm=1 saves the input kept at the input step
                const confirmSave = method === 'POST' && !this.manageProjects && req.query && req.query._confirm === '1';

                // A multipart send (#107): the whole body is read first (files into temp files, the rest into fields) so that every
                // answer, a refusal included, reaches the client; a send that will be refused for lack of a login keeps no file.
                if ((method === 'POST' || method === 'PUT') && req.is('multipart/form-data') && this.manageProjects) {
                    // The Studio server takes no files: read the body to its end, then say so
                    await new Promise((resolve) => { req.on('end', resolve); req.on('close', resolve); req.on('error', resolve); req.resume(); });
                    if (!res.headersSent) res.status(415).send('Unsupported Media Type');
                    return;
                }
                if ((method === 'POST' || method === 'PUT') && req.is('multipart/form-data')) {
                    // A public send that the send limit or the record cap will refuse writes no file (#124): checked first, without counting it
                    // (the save step of a confirmation page, #121, ignores its body: nothing of it is kept)
                    let willRefuse = confirmSave || (anonymousWrite && !publicWrite && enforceAccess);
                    if (publicWrite && !willRefuse) {
                        if (this.sendLimiter.peek(auth.clientKey(req.ip), limits.publicPerMinute, limits.publicPerDay) !== 'ok') willRefuse = true;
                        else if (method === 'POST' && await db.count(entity, {}) >= limits.publicMaxRecords) willRefuse = true;
                    }
                    const maxFileBytes = limits.uploadMaxMB * 1048576;
                    const maxFieldBytes = toBytes(this.bodyLimit);
                    const maxTotalBytes = uploads.MAX_FILES * maxFileBytes + maxFieldBytes + 1048576;
                    if (Number(req.headers['content-length']) > maxTotalBytes) {
                        res.set('Connection', 'close');
                        res.once('finish', () => req.destroy());
                        return res.status(413).send('Payload Too Large');
                    }
                    try {
                        up = await uploads.parseMultipart(req, {
                            dir: this.uploadsDir(), maxFileBytes, maxFieldBytes, maxTotalBytes,
                            discardFiles: willRefuse
                        });
                    } catch (e) {
                        if (e && (e.code === 'ABORTED' || e.code === 'TOO_LARGE')) return; // the client is gone
                        if (e && e.code === 'BAD') { this.logger('[Engine] Request error: malformed multipart body'); return res.status(400).send('Bad Request'); }
                        throw e;
                    }
                    up.moved = [];
                    // The text fields become req.body exactly like an urlencoded form (same parser, same options). A text part
                    // named like a file field is never a value.
                    try {
                        req.body = qs.parse(new URLSearchParams(up.fields.filter(([n]) => !fileInfo.isFileKey(n))).toString(), {
                            allowPrototypes: true, arrayLimit: Math.max(100, up.fields.length), depth: 32, parameterLimit: 1000, strictDepth: true
                        });
                    } catch (e) { return res.status(400).send('Bad Request'); }
                    req.bodyBytes = up.fieldBytes;
                }
                // The save step of a confirmation page (#121). Everything was decided at the input step (access, spam protection,
                // validation), so the body is ignored and only the record cap and the validation are checked again.
                if (confirmSave) {
                    const cookieKey = auth.getCookie(req.headers.cookie, CONFIRM_COOKIE);
                    const entry = this.confirm.get(cookieKey);
                    let answer = null;
                    // The visitor goes back to the confirmation page with the message of a refused save
                    const backToConfirm = (status, key) => answerConfirm(status, messages.refusal(entry.lang, key));
                    const answerConfirm = (status, text) => {
                        answer = { status, text };
                        if (!wantsHtml()) return res.status(status).json({ error: text });
                        return res.redirect(303, this.withError(entry.confirmPath, text));
                    };
                    if (!entry || entry.entity !== entity) {
                        this.logger(`[Confirm] ${entity}: expired`);
                        const found = await this.findConfirmInput(req, entity);
                        const text = messages.refusal(found.lang, 'confirmExpired');
                        if (!wantsHtml()) return res.status(410).json({ error: text });
                        if (cookieKey && !entry) res.append('Set-Cookie', this.confirmCookie(req, '', 0));
                        return res.redirect(303, this.withError(found.path, text));
                    }
                    // The input of a member is saved by that member only (#112). The entry stays as it is.
                    if (!this.isOwn(entry, req)) return await refuseAccess('user');
                    // A second send of the same input (double click, Back button) goes to the done page without saving again
                    // (data with a write hook: the first one may still be running, and may refuse, #109)
                    if (entry.done) {
                        const first = entry.saving && await entry.saving;
                        return first ? answerConfirm(first.status, first.text) : res.redirect(303, entry.redirect);
                    }
                    // An input made through a write that only the administrator (or a member) may make is saved only while the administrator
                    // (or a member) is logged in (#106): after a logout nobody can finish it. The entry stays as it is.
                    if (entry.access !== 'public' && this.enforceAccess && !req.bracifyUser && !(entry.access === 'user' && req.bracifyMember)) {
                        return await refuseAccess(entry.access);
                    }
                    // Marked before anything is awaited: a concurrent send of the same input finds it done
                    entry.done = true;
                    let saved = false, tellOthers = null;
                    try {
                        const gate = codeRun.gate(this, entity);
                        if (gate) entry.saving = new Promise((resolve) => { tellOthers = resolve; });
                        if (gate && gate.refusal) return answerConfirm(gate.refusal.status, codeRun.refusalText(this, gate.refusal, entry.lang));
                        let capInfo = null;
                        if (entry.access !== 'admin') {
                            const count = await db.count(entity, {});
                            if (count >= limits.publicMaxRecords) {
                                this.getProtectionStats().refuse('cap');
                                return backToConfirm(429, 'cap');
                            }
                            capInfo = { cap: limits.publicMaxRecords, count };
                            // The input step counted the first send. A hook runs at every further one, so those count as sends too (#109).
                            if (gate && entry.isSentBefore && this.sendLimiter.hit(auth.clientKey(req.ip), limits.publicPerMinute, limits.publicPerDay) !== 'ok') {
                                this.getProtectionStats().refuse('rate');
                                return backToConfirm(429, 'rate');
                            }
                            entry.isSentBefore = true;
                        }
                        // The forms may have changed since the input step, so the fields are looked at again. The creator is who saves it.
                        const isVisitor = entry.access !== 'admin';
                        const rules = await this.recordRules(entity, 'POST', entry.access, req);
                        const limited = (values) => (rules.isRecorded && isVisitor ? rules.scope.limit(values).body : values);
                        if (rules.isRecorded && isVisitor && !(await db.supportsCreator(entity))) return backToConfirm(500, 'internal');
                        // No form takes this input any more: nothing is saved (it would be a record without fields)
                        if (rules.isRecorded && isVisitor && !['public', 'user'].includes(await this.writeOpenTo(entity, 'POST', req))) return backToConfirm(400, 'internal');
                        const pending = limited(structuredClone(entry.values));
                        if (rules.isRecorded) ownership.dropSent(pending);
                        const checked = await validateWrite(pending, null, true);
                        // A password was never kept: its `required` cannot be met any more
                        const never = secretNames(entry.never);
                        if ((checked.errors || []).some(e => never.kindOf(String(e.field)) !== 'secret')) return backToConfirm(400, 'internal');
                        let record = checked.errors ? pending : limited(checked.body);
                        const notifyPlan = await this.notifyPlan(entity, req, entry.inputPage);
                        const now = this.now().toISOString(); // the time of this save, not of the input (#122)
                        if (notifyPlan && !gate) record.received_at = now;
                        const recordId = ownId(record);
                        if (badId(recordId)) return backToConfirm(400, 'badId');
                        if (recordId !== undefined && recordId !== '' && await db.exists(entity, recordId)) return backToConfirm(409, 'duplicateId');
                        const maker = rules.isRecorded && !req.bracifyUser ? this.memberId(req) : '';
                        const stamped = (r) => { const out = Bracify.stampCreate(r, now); return maker ? ownership.stampCreator(out, maker) : out; };
                        let savedId, after = null;
                        if (gate) {
                            const done = await codeRun.write(this, req, { hook: gate.hook, entity, action: 'create', id: recordId, full: record, before: null, stamp: (r) => stamped(notifyPlan ? { ...r, received_at: now } : r) });
                            if (done.refusal) return answerConfirm(done.refusal.status, codeRun.refusalText(this, done.refusal, entry.lang));
                            ({ id: savedId, record, after } = done);
                        } else {
                            savedId = await db.save(entity, null, stamped(record));
                            record = Bracify.stampCreate(record, now);
                        }
                        saved = true;
                        this.logger(`[Confirm] ${entity}: saved`);
                        if (capInfo) this.getProtectionStats().nearCap(entity, capInfo.count + 1, capInfo.cap);
                        res.redirect(303, entry.redirect);
                        if (notifyPlan) this.startNotification(entity, req, notifyPlan, savedId, record);
                        if (after) after();
                    } finally {
                        // A save that did not happen leaves the input as it was: the visitor can send it again
                        if (!saved) entry.done = false;
                        if (tellOthers) {
                            entry.saving = null;
                            tellOthers(saved ? null : answer || { status: 500, text: messages.refusal(entry.lang, 'internal') });
                        }
                    }
                    return;
                }
                if (anonymousWrite && !publicWrite) {
                    if (enforceAccess) return await refuseAccess(openTo);
                    this.logger(`[Access] WARNING: anonymous ${method} to "${entity}" is accepted in dev mode; production would refuse it (log in as the administrator, or mark the form data-t-access="public").`);
                } else if (['user', 'owner'].includes(openTo) && !req.bracifyMember) {
                    this.logger(`[Access] WARNING: ${method} to "${entity}" without login is accepted in dev mode; production would refuse it (log in as a member).`);
                }
                // A database that cannot tell the creator of a record takes nothing from a visitor
                if (isRecorded && publicWrite && !(await db.supportsCreator(entity))) return await refuse(500, 'internal');
                if (up && up.fieldOverflow && !publicWrite) return await refuse(413, 'size');
                const redirect = this.safeRedirectTarget(req, req.body['data-t-redirect']) || '/';
                let unflattenedBody;
                try { unflattenedBody = this.unflatten(req.body); }
                catch (e) {
                    if (e.code !== 'numberTooLarge' && e.code !== 'tooDeep') throw e;
                    if (!publicWrite || e.code === 'tooDeep') return await refuse(400, e.code);
                    // More than the 100 fields anyone may send
                    this.getProtectionStats().refuse('size');
                    return await refuse(413, 'size');
                }
                // A JSON send cannot carry a file: the values of the file fields are ignored (#107)
                if (!up && fileInfo.names.size && !req.is('application/x-www-form-urlencoded')) for (const n of fileInfo.names) schemaScanner.deletePath(unflattenedBody, n);
                // Spam protection (#124) for writes anyone may send: size, honeypot, time token, send limit, then the record cap
                let capToCheck = null; // set for a public create: the cap that applies
                if (publicWrite) {
                    // A multipart body counts its non-file fields only: the files have their own limit (#107)
                    const refused = this.refuseSpam(req, unflattenedBody, up);
                    // A bot gets the answer of a successful save, so it has no reason to change its behaviour
                    if (refused === 'honeypot') return res.redirect(redirect);
                    if (refused) return await refuse(SPAM_STATUS[refused], refused);
                    if (method === 'POST') {
                        capToCheck = limits.publicMaxRecords;
                        const existingCount = await db.count(entity, {});
                        if (existingCount >= capToCheck) {
                            this.getProtectionStats().refuse('cap');
                            return await refuse(429, 'cap');
                        }
                        capToCheck = { cap: capToCheck, count: existingCount };
                    }
                }
                // The code of the project (#109): asked here, so that a visitor who may not write learns nothing about it, and the input step of
                // a confirmation page is refused like the save
                const gate = isWrite ? codeRun.gate(this, entity) : null;
                if (gate && gate.refusal) return await refuseCode(gate.refusal);
                const sentId = ownId(req.body); // of an update: a field of its own, whatever the forms have
                if (isRecorded) unflattenedBody = limitFields(unflattenedBody);
                const isKnown = isRecorded && publicWrite ? scope.has : undefined;
                switch (method) {
                    case 'POST': {
                        // (the id that a visitor sends to data with a creator is not used)
                        const bodyId = ownId(unflattenedBody), queryId = isRecorded && publicWrite ? undefined : ownId(filters);
                        if (badId(bodyId, queryId)) return await refuse(400, 'badId');
                        if (await fileRefusal(fileInfo)) return;
                        const prepared = prepareFiles(fileInfo, unflattenedBody, limits.uploadMaxMB, isKnown);
                        const checked = await validateWrite(unflattenedBody);
                        const problems = [...fileCodes(fileInfo, checked.errors || []), ...prepared.errors];
                        if (problems.length) return await refuseValidation(problems);
                        unflattenedBody = checked.body;
                        // (the check adds the checkboxes of every form that were not sent)
                        if (isRecorded && publicWrite) unflattenedBody = scope.limit(unflattenedBody).body;
                        // POST only creates: refuse an id that exists (the body id is what db.save writes; ?id= is checked too)
                        for (const candidate of [bodyId, queryId]) {
                            if (candidate === undefined || candidate === '') continue;
                            if (await db.exists(entity, candidate)) return await refuse(409, 'duplicateId');
                        }
                        // A visitor never makes the record of one-record data (#149): later sends would overwrite it and anyone could read it
                        if (publicWrite && bodyId === '__default__') return await refuse(400, 'badId');
                        // data-t-confirm (#121): the input is kept for the confirmation page instead of being saved. Files cannot be
                        // kept, so a form that sends them saves as usual (and the server says so once per entity).
                        const confirmTo = req.body['data-t-confirm'];
                        if (!this.manageProjects && typeof confirmTo === 'string' && confirmTo) {
                            if (up) {
                                if (!this.confirmWarned.has(entity)) { this.confirmWarned.add(entity); this.logger(`[Confirm] ${entity}: data-t-confirm is ignored on forms that send files`); }
                            } else if (req.is('application/x-www-form-urlencoded')) {
                                const kept = await this.keepConfirm(req, entity, unflattenedBody, publicWrite ? openTo : 'admin', redirect, await context());
                                if (kept.refused) return await refuse(413, 'size');
                                if (kept.location) {
                                    res.append('Set-Cookie', this.confirmCookie(req, kept.id, CONFIRM_MAX_AGE));
                                    this.logger(`[Confirm] ${entity}: input kept`);
                                    return res.redirect(303, kept.location);
                                }
                            }
                        }
                        // A create to an entity with a data-t-notify form records the time it was received (server time, #108)
                        const notifyPlan = await this.notifyPlan(entity, req);
                        const now = this.now().toISOString();
                        // The files go to their ids only now that nothing can refuse the send any more; a failed save removes them again
                        const putFiles = async (record) => { for (const s of await storeFiles(prepared.send, publicWrite ? 'admin' : 'public')) schemaScanner.setPath(record, s.field, s.value); };
                        const stamped = (r) => { const out = Bracify.stampCreate(r, now); return makerId ? ownership.stampCreator(out, makerId) : out; };
                        let savedId, after = null;
                        if (gate) {
                            const done = await codeRun.write(this, req, { hook: gate.hook, entity, action: 'create', id: bodyId, full: unflattenedBody, before: null, putFiles, stamp: (r) => stamped(notifyPlan ? { ...r, received_at: now } : r) });
                            if (done.refusal) return await refuseCode(done.refusal);
                            ({ id: savedId, record: unflattenedBody, after } = done);
                        } else {
                            if (notifyPlan) unflattenedBody.received_at = now;
                            await putFiles(unflattenedBody);
                            savedId = await db.save(entity, null, stamped(unflattenedBody));
                            unflattenedBody = Bracify.stampCreate(unflattenedBody, now); // _created_at / _updated_at (#122)
                        }
                        committed = true;
                        // A project registered in Studio gets this computer's time zone, unless it has one (#122)
                        if (this.manageProjects && entity === 'projects' && typeof unflattenedBody.path === 'string' && unflattenedBody.path) settings.ensureTimeZone(path.resolve(unflattenedBody.path));
                        if (capToCheck) this.getProtectionStats().nearCap(entity, capToCheck.count + 1, capToCheck.cap);
                        res.redirect(redirect);
                        // Only now, after the answer: a notification never delays or breaks the save (#108)
                        if (notifyPlan) this.startNotification(entity, req, notifyPlan, savedId, unflattenedBody);
                        if (after) after();
                        break;
                    }
                    case 'PUT': {
                        if (badId(ownId(filters), sentId)) return await refuse(400, 'badId');
                        // One-record data (#149) is updated whatever id is sent, or none; the sent id is not stored
                        const single = Array.isArray(req.body) ? null : await db.singleId(entity);
                        const updateId = single || ownId(filters) || sentId;
                        if (!updateId) return await refuse(400, 'putNoId');
                        // PUT is a partial update (#123): submitted fields and the ones listed in data-t-fields but not submitted are rewritten
                        const listed = forms.listedFields(req.body['data-t-fields']);
                        for (let i = listed.length - 1; i >= 0; i--) if (isRecorded && (ownership.isOwnerField(listed[i]) || (isKnown && !isKnown(listed[i])))) listed.splice(i, 1);
                        const found = (await db.find(entity, { id: updateId }, ownerId ? { creator: ownerId } : undefined))[0];
                        // The same answer for a record of somebody else and for none: nobody learns which ids there are
                        if (isOwnWrite && !found) return await refuse(404, 'notOwn');
                        // With a hook, no record is made here: it would be told that this is an update (#109)
                        if (gate && !found) return await refuse(404, 'notFound');
                        const asRead = gate && structuredClone(found);
                        const existing = found || {};
                        // A password field sent empty counts as not sent, unless the page showed its value (data-t-shown): the stored
                        // value stays. Without knowing the password fields, no update may empty a stored value.
                        const passwordNames = await this.passwordNames(entity, req);
                        if (!passwordNames && emptiesStored(existing, unflattenedBody)) {
                            this.logger(`[Engine] Refused an update of "${entity}": it empties a stored value, and the forms could not be read to tell whether that is a password`);
                            return await refuse(500, 'internal');
                        }
                        const secret = secretNames(passwordNames || []);
                        const neverSet = (await this.formFieldNames(entity, req)).filter(n => secret.kindOf(n) === 'secret' &&
                            schemaScanner.getPath(unflattenedBody, n) === '' && ['', null, undefined].includes(schemaScanner.getPath(existing, n)));
                        secret.dropBlank(unflattenedBody, shownNames(req.body['data-t-shown']), existing);
                        // A file field is never rewritten from the list: without a new file the stored one stays (#107); nor is a password
                        for (let i = listed.length - 1; i >= 0; i--) if (fileInfo.names.has(listed[i]) || secret.kindOf(listed[i])) listed.splice(i, 1);
                        if (await fileRefusal(fileInfo)) return;
                        const prepared = prepareFiles(fileInfo, unflattenedBody, limits.uploadMaxMB, isKnown);
                        // null clears a list of password fields (pins.0, pins.1) as a whole: checked as fields without a value
                        const cleared = new Map(); // the list -> the fields in it
                        for (const n of await this.formFieldNames(entity, req)) {
                            const segs = n.split('.');
                            const at = segs.findIndex((_, i) => i > 0 && schemaScanner.getPath(unflattenedBody, segs.slice(0, i).join('.')) === null);
                            const list = segs.slice(0, at).join('.');
                            if (at > 0 && secret.kindOf(list) === 'secret') cleared.set(list, [...(cleared.get(list) || []), n]);
                        }
                        for (const list of cleared.keys()) schemaScanner.deletePath(unflattenedBody, list);
                        // (neverSet: a required password that has no stored value either is an error)
                        const checked = await validateWrite(unflattenedBody, { listed: [...listed, ...neverSet, ...Array.from(cleared.values()).flat()] });
                        const problems = [...fileCodes(fileInfo, checked.errors || []), ...prepared.errors];
                        if (problems.length) return await refuseValidation(problems);
                        // As for POST: a visitor may update that record, but not make it or give an empty one its first field (#149)
                        if (publicWrite && updateId === '__default__' && Object.keys(existing).every(k => k === 'id' || Bracify.RECORD_META.includes(k))) return await refuse(400, 'badId');
                        if (single) delete checked.body.id;
                        for (const list of cleared.keys()) schemaScanner.setPath(checked.body, list, null);
                        const merged = forms.deepMerge(structuredClone(existing), checked.body); // a clone: `existing` is compared with the result
                        const choices = ssrData.choiceNamesOf(await this.schemaOf(req).catch(() => null), entity);
                        if (!secret.refillLists(existing, merged, choices)) return await refuse(400, 'passwordList');
                        forms.applyListed(merged, checked, listed);
                        let stored = [], after = null;
                        const putFiles = async (record) => {
                            stored = await storeFiles(prepared.send, publicWrite ? 'admin' : 'public');
                            for (const s of stored) schemaScanner.setPath(record, s.field, s.value);
                        };
                        if (gate) {
                            ownership.keepCreator(existing, merged);
                            const now = this.now().toISOString();
                            const done = await codeRun.write(this, req, { hook: gate.hook, entity, action: 'update', id: updateId, full: merged, before: asRead, putFiles, stamp: (r) => Bracify.stampUpdate(asRead, r, now) });
                            if (done.refusal) return await refuseCode(done.refusal);
                            after = done.after;
                        } else await putFiles(merged);
                        // An update that changes nothing is not saved, so neither its time nor the state of the data file changes (#122)
                        ownership.keepCreator(existing, merged);
                        if (!gate && (!found || !Bracify.sameContent(existing, merged))) {
                            const now = this.now().toISOString();
                            // Asked again while it is written: the record may have changed since it was read
                            if (ownerId) {
                                const change = (record) => ownership.keepCreator(record, Bracify.stampUpdate(record, ownership.rebase(existing, merged, record), now));
                                if (!(await db.updateOwn(entity, updateId, ownerId, change))) return await refuse(404, 'notOwn');
                            } else await db.save(entity, updateId, found ? Bracify.stampUpdate(existing, merged, now) : Bracify.stampCreate(merged, now));
                        }
                        committed = true;
                        // The files this update replaced go away (only those of this entity and field that no record refers to any more)
                        if (stored.length) {
                            const replaced = fileInfo.candidates(existing).filter(c => stored.some(s => s.field === c.field));
                            await uploads.releaseUnreferenced(uploadsDir, entity, replaced, () => db.find(entity, {}), fileInfo.nameList);
                        }
                        res.redirect(redirect);
                        if (after) after();
                        break;
                    }
                    case 'DELETE': {
                        // A search never deletes (#125): ignoring its `_q` would delete more than it finds
                        if (Bracify.hasSearchKey(req.query)) return await refuse(400, 'deleteSearch');
                        // Refuse an unfiltered delete (it would wipe the whole entity); pagination/sort params are not filters.
                        const reserved = ['_limit', '_offset', '_sort', '_order', '_fields'];
                        let deleteFilters = Bracify.expandDateFilters(Object.fromEntries(Object.entries(filters).filter(([k]) => !reserved.includes(k))), limits.timeZone);
                        if (Object.keys(deleteFilters).length === 0) return await refuse(400, 'deleteNoFilter');
                        // With a hook: one record, by its id (#109)
                        if (gate) {
                            const { id, ...others } = deleteFilters;
                            if (Object.keys(others).length || typeof id !== 'string' || !id) return await refuse(400, 'ownerDelete');
                            const record = ownerId ? (await db.find(entity, { id }, { creator: ownerId }))[0] : await db.read(entity, id);
                            if (!record) return isOwnWrite ? await refuse(404, 'notOwn') : res.redirect(redirect);
                            const done = await codeRun.write(this, req, { hook: gate.hook, entity, action: 'delete', id, full: record, before: record });
                            if (done.refusal) return await refuseCode(done.refusal);
                            await uploads.releaseUnreferenced(uploadsDir, entity, fileInfo.candidates(record), () => db.find(entity, {}), fileInfo.nameList);
                            res.redirect(redirect);
                            done.after();
                            break;
                        }
                        if (isOwnWrite) {
                            const { id, ...others } = deleteFilters;
                            if (Object.keys(others).length || typeof id !== 'string' || !id) return await refuse(400, 'ownerDelete');
                            const record = (await db.find(entity, { id }, ownerId ? { creator: ownerId } : undefined))[0];
                            if (!record) return await refuse(404, 'notOwn');
                            if (!ownerId) await db.remove(entity, { id });
                            else if (!(await db.removeOwn(entity, id, ownerId))) return await refuse(404, 'notOwn');
                            await uploads.releaseUnreferenced(uploadsDir, entity, fileInfo.candidates(record), () => db.find(entity, {}), fileInfo.nameList);
                            res.redirect(redirect);
                            break;
                        }
                        // A condition on a password field follows the rules of a data source: one that cannot be used deletes nothing, and
                        // the answer is that of a condition that no record meets
                        if (publicWrite) {
                            deleteFilters = await ssrData.publicDeleteFilters(entity, deleteFilters, { db, hidden: await this.hiddenFields(entity, { schema: this.schemaOf(req) }), attempts: this.passwordAttempts(req) });
                            if (!deleteFilters) return res.redirect(redirect);
                        }
                        // The files of the records that go away (#107)
                        // (candidates only from the declared file fields; deleted after the DB operation, and only what no record refers to)
                        const doomed = [];
                        for (const r of await db.find(entity, deleteFilters)) doomed.push(...fileInfo.candidates(r));
                        await db.remove(entity, deleteFilters);
                        await uploads.releaseUnreferenced(uploadsDir, entity, doomed, () => db.find(entity, {}), fileInfo.nameList);
                        res.redirect(redirect);
                        break;
                    }
                    default:
                        res.status(405).end();
                }
            } catch (e) {
                this.logger(`[Engine] Data Error: ${e.message}`);
                if (res.headersSent) return;
                try { return await refuse(500, 'internal'); }
                catch (e2) { this.logger(`[Engine] Data Error (answering): ${e2.message}`); res.status(500).json({ error: messages.refusal('en', 'internal') }); }
            } finally {
                // Nothing of a send that was not saved stays on disk: temp files, and files already moved to their ids
                if (up) {
                    try {
                        await up.release();
                        if (!committed) for (const id of up.moved) await uploads.remove(uploadsDir, id);
                    } catch (e) { this.logger('[Engine] Upload cleanup failed'); }
                }
            }
        });

        const fail = (code) => Object.assign(new UserError(messages.refusal(this.manageProjects ? i18n.current() : 'en', code)), { code });
        // The shared rules throw an Error with a code (a key of messages.refusal): here it becomes a UserError with the text
        const withText = (fn) => (...args) => {
            try { return fn(...args); } catch (e) { throw forms.REFUSALS.en[e.code] ? fail(e.code) : e; }
        };
        this.listGuard = () => withText(forms.listGuard());
        this.unflatten = withText(forms.unflatten);

        // --- Project Server Control (SSR forms, Issue #14) ---
        // POST /_sys/server/start|stop  (urlencoded: id, data-t-redirect)
        const serverControl = (action) => async (req, res, next) => {
            if (!this.manageProjects) return next();
            const body = req.body || {};
            const back = (error) => this.redirectBack(req, res, error);
            try {
                const id = body.id;
                const projects = this.studioData.projects;
                const record = await projects.findRecord(id);
                if (action === 'start') await this.startPreview(record.id);
                else {
                    await this.processManager.stop(id);
                    await projects.update(id, { status: 'stopped', pid: '' });
                }
                back(null);
            } catch (e) {
                this.logger(`[Engine] Server control error: ${e.message}`);
                back(e.userSafe ? e.message : (action === 'start' ? i18n.t('error.preview') : i18n.t('error.unexpected')));
            }
        };
        this.app.post('/_sys/server/start', serverControl('start'));
        this.app.post('/_sys/server/stop', serverControl('stop'));

        // --- Studio Data Manager (SSR forms, Issue #9) ---
        if (this.manageProjects) this.studioData.register(this.app);

        // --- Admin login / logout (#106, project servers only) ---
        if (!this.manageProjects) {
            this.app.post('/_sys/auth/login', (req, res) => { this.handleLogin(req, res).catch(() => { if (!res.headersSent) res.status(500).send('Internal Server Error'); }); });
            this.app.post('/_sys/auth/logout', (req, res) => { this.handleLogout(req, res).catch(() => { if (!res.headersSent) res.status(500).send('Internal Server Error'); }); });
            this.memberRoutes.registerForms(this.app);
        }

        // --- Project Static & SSR ---
        this.app.use(async (req, res, next) => {
            if (!this.currentProjectPath) return next();

            // A folder is its index.html; decode the percent-encoded URL path exactly once (Issue #86), a malformed escape is a 400
            let reqPath;
            try {
                reqPath = decodeURIComponent(pagePath(req.path));
            } catch (e) {
                return res.status(400).send('Bad Request');
            }

            // A raw "/../" request target is not normalized by Express, and links inside the project
            // may point outside it or into _ directories: serve only the canonical in-project file
            const loc = this.locateProjectFile(reqPath);
            if (!loc) return next();
            if (loc.segments.some(seg => seg.startsWith('_'))) {
                this.logger(`[Security] Blocked link to system resource: ${this.urlForLog(req)}`);
                return next();
            }
            if (isFolder(loc.file)) {
                const url = !req.path.endsWith('/') && (req.method === 'GET' || req.method === 'HEAD') ? this.folderUrl(req, reqPath) : null;
                if (!url) return next();
                // Not kept: another project may be opened on this port later
                res.set('Cache-Control', 'no-store');
                return res.redirect(302, url);
            }
            // (the answer of a file that is not there)
            if (!isPublicPath(loc.segments) || isDataFile(loc.file, this.sessionKeyDir())) return next();
            // Every alias of the root bracify.js (/./, //, %62..., case) is the engine, never a project file (Issue #55)
            if (loc.segments.length === 1 && loc.segments[0].toLowerCase() === 'bracify.js') return this.serveEngine(req, res, next);
            const filePath = loc.file;

            // If HTML, Perform SSR
            if (filePath.toLowerCase().endsWith('.html')) {
                // Error pages opened directly (#127): 404.html is a missing page, 500.html the page as it is shown for an error
                const topName = loc.segments.length === 1 ? loc.segments[0].toLowerCase() : '';
                if (topName === '404.html') return this.notFound(req, res, { page: true });
                if (topName === '500.html') return this.showServerErrorPage(req, res);
                try {
                    const { html: htmlContent, composed } = await this.loadPage(filePath, reqPath);

                    // Page protection (#106, #112): <meta name="bracify-access" content="admin"> or "user" in the page, a layout or a part.
                    // login.html at the site root is never protected (a shared layout would otherwise loop the redirect).
                    const isLoginPage = loc.segments.length === 1 && loc.segments[0].toLowerCase() === 'login.html';
                    let level = isLoginPage ? '' : accessLevel(composed);
                    // Answers the request (true) when the visitor may not see the page
                    const isDenied = () => {
                        if (this.maySee(req, level)) return false;
                        if (this.enforceAccess) { this.denyPage(req, res, level, composed); return true; }
                        this.logger(`[Access] WARNING: ${reqPath} is protected (bracify-access); it is served without login in dev mode, production would ask for the ${level === 'user' ? 'login of a member' : 'administrator login'}.`);
                        return false;
                    };
                    this.warnUnknownAccess(reqPath, composed);
                    if (isDenied()) return;

                    // The one-time flash of a refused form send (#120): any GET of a page that carries the cookie clears it and
                    // takes the entry; it is applied only to the page it was made for. Assets, /bracify.js and /_sys/ never get here.
                    let flashEntry = null;
                    if (req.method === 'GET' && this.hasCookieName(req.headers.cookie, FLASH_COOKIE)) {
                        // (undefined: what another member sent waits for that member, #112)
                        const entry = this.flash.take(auth.getCookie(req.headers.cookie, FLASH_COOKIE), (e) => this.isOwn(e, req));
                        if (entry !== undefined) res.append('Set-Cookie', this.flashCookie(req, '', 0));
                        if (entry && leadsTo(entry.path, reqPath)) flashEntry = entry;
                    }

                    // The input waiting on a confirmation page (#121): shown on that page ({_sys.form}), and put back into the form on the
                    // input page ("修正する"). Any other page, a finished or an expired entry gets nothing.
                    let confirmView = null;
                    if (req.method === 'GET' && !this.manageProjects && this.hasCookieName(req.headers.cookie, CONFIRM_COOKIE)) {
                        const pending = this.confirm.get(auth.getCookie(req.headers.cookie, CONFIRM_COOKIE));
                        if (pending && !pending.done && this.isOwn(pending, req)) {
                            if (leadsTo(pending.confirmPath, reqPath)) confirmView = { entry: pending, page: 'confirm' };
                            else if (pending.inputPath && leadsTo(pending.inputPath, reqPath)) confirmView = { entry: pending, page: 'input' };
                        }
                    }

                    // Prepare Data
                    const _sysData = this.pageSys(req);
                    if (flashEntry) {
                        // _sys.errors: nested objects (meta.isbn -> { meta: { isbn } }), present only when there is an error.
                        // _sys.__flash: the values for the forms (the engine fills them, templates cannot read the key).
                        const nested = {};
                        let any = false;
                        for (const [name, message] of Object.entries(flashEntry.errors || {})) {
                            if (name.split('.').some(p => PROTO_SEGMENTS.has(p))) continue;
                            schemaScanner.setPath(nested, name, message);
                            any = true;
                        }
                        if (any) _sysData.errors = nested;
                        if (flashEntry.values) _sysData.__flash = { entity: flashEntry.entity, kind: flashEntry.kind, values: flashEntry.values };
                    }
                    if (confirmView) {
                        const pend = confirmView.entry;
                        if (confirmView.page === 'confirm') {
                            // Copies: nothing in rendering can change what the save step stores
                            _sysData.form = structuredClone(pend.values);
                            _sysData.formLabel = structuredClone(pend.labels);
                        } else if (!flashEntry) {
                            // A refusal of the same visit wins over the kept input
                            _sysData.__flash = { entity: pend.entity, kind: 'POST', values: structuredClone(pend.raw) };
                        }
                    }

                    // Prepare full data context for SSR
                    const data = { _sys: _sysData };
                    this.logger(`[Bracify] SSR Start: ${this.urlForLog(req)}`);

                    const sources = [], failedEntities = new Set(), limitedEntities = new Set();
                    const { html: processed, hasProtectedForm } = await this.renderPage(req, htmlContent, data, { sources, failedEntities, limitedEntities, protectedPage: level === 'admin' });

                    // A dynamic include (data-t-include="{...}") is resolved only now: check the rendered document too, and
                    // decide before anything is sent
                    this.warnUnknownAccess(reqPath, processed);
                    const rendered = isLoginPage ? '' : strongest([level, accessLevel(processed)]);
                    if (rendered !== level) {
                        level = rendered;
                        if (isDenied()) return;
                    }

                    // Judged last (#127): a visitor who is not logged in never learns whether a protected page has its data
                    const judged = await ssrData.judgeRequired(sources, { db, failedEntities, limitedEntities, warned: this.feedWarned, logger: this.logger });
                    if (judged.result === 'missing') {
                        this.logger(`[Bracify] 404: ${this.urlForLog(req)} - no data for "${judged.name}" (data-t-required)`);
                        return await this.notFound(req, res, { page: true });
                    }
                    if (judged.result === 'failed') {
                        this.logger(`[Bracify] 500: ${this.urlForLog(req)} - "${judged.name}" could not be read`);
                        return await this.serverError(req, res, { page: true });
                    }

                    this.logger(`[Bracify] SSR Done: ${this.urlForLog(req)} (Data keys: ${Object.keys(data).filter(k => k !== '_sys')})`);
                    res.vary('Cookie');
                    if (hasProtectedForm) res.set('Cache-Control', 'no-cache');
                    if (flashEntry || confirmView) res.set('Cache-Control', 'no-store');
                    // (the name of the visitor may be on any page)
                    if (level || req.bracifyUser || req.bracifyMember) res.set('Cache-Control', 'private, no-store');
                    res.send(processed);
                } catch (e) {
                    this.logger(`[Bracify] SSR Error: ${e.message}`);
                    await this.serverError(req, res, { page: true });
                }
            } else {
                // Static file (images, css, etc.)
                // Relative to the real root (Issue #41). Names that start with "." were judged above: .well-known is public
                // Express's sendFile encodes the path itself, so the decoded names are passed as-is (Issue #86)
                res.sendFile(loc.segments.join('/'), { root: loc.root, dotfiles: 'allow' });
            }
        });

        // Nothing matches (#127): one answer whatever the method, never Express's own page
        this.app.use((req, res) => this.notFound(req, res));

        // Final error handler: never fall through to Express's default HTML error page (Issue #44)
        this.app.use((err, req, res, next) => {
            this.logger(`[Engine] Unhandled error: ${err && err.message}`);
            if (res.headersSent) return next(err);
            // Honour 4xx from static/sendFile/URI decoding (e.g. 404 for a directory, 400 for bad %-escapes)
            const st = (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) ? err.status : 500;
            if (st === 404) return this.notFound(req, res);
            if (st === 500) return this.serverError(req, res);
            res.status(st === 413 ? 413 : (st === 403 ? 403 : 400)).send(st === 413 ? 'Payload Too Large' : (st === 403 ? 'Forbidden' : 'Bad Request'));
        });
    }

    // --- Rendering a page ---

    // A page file: { html: what to render, composed: the page with its includes / layouts resolved (no data), what the
    // protection check reads }
    async loadPage(filePath, reqPath) {
        if (this.templateCache.has(filePath)) {
            const cached = this.templateCache.get(filePath);
            return { html: cached, composed: cached };
        }
        // Load and resolve SSI for the first time
        const gen = this.templateGen;
        const html = this.withTexts(fs.readFileSync(filePath, 'utf-8'));
        this.logger(`[Bracify] SSR Cache Miss: ${reqPath}`);
        // Resolve the includes / layouts once (no data, no bindings) and cache the result (avoid binding current
        // data into the cache). The page protection needs the composed document, and nothing may be
        // rendered or fetched before that decision. The first render still starts from the raw file.
        try {
            const renderer = await this.getRenderer();
            const composed = await renderer.processHTML(html, { _sys: { query: {}, params: {} } }, async (...include) => this.resolveInclude(...include), async () => null, null, { processBindings: false });
            // Not when a file was saved meanwhile (#132): the old content would stay
            if (gen === this.templateGen) this.templateCache.set(filePath, composed);
            return { html, composed };
        } catch (e) {
            this.logger(`[Bracify] Cache Warning Error: ${e.message}`);
            return { html, composed: html };
        }
    }

    // The _sys.query of a Studio screen (#128): what the screens show as a text of Studio must come from Studio, and not from
    // an address that somebody else made
    studioQuery(req) {
        const { errorKey, ...query } = buildSysQuery(req);
        if (query.error !== undefined && !this.isStudioError(query.error, errorKey)) delete query.error;
        for (const name of ['entity', 'scaffolded']) if (query[name] !== undefined && !schemaScanner.isValidEntityName(query[name])) delete query[name];
        if (query.exported !== undefined && !/^\d{1,9}$/.test(query.exported)) delete query.exported;
        return query;
    }

    isStudioError(text, key) {
        const own = Buffer.from(this.studioErrorKey(text)), given = Buffer.from(String(key));
        return own.length === given.length && crypto.timingSafeEqual(own, given);
    }

    studioErrorKey(text) {
        return this.studioData.seal(text).slice(0, 32);
    }

    // error=<message>&errorKey=<its mark>, for the address of a Studio screen. At most `max` characters, and so few bytes that
    // the address stays below what Node takes (16 KB of headers): a Japanese character takes 9 there
    studioError(message, max = 300) {
        const chars = Array.from(String(message).toWellFormed()).slice(0, max);
        let size = chars.reduce((n, c) => n + encodeURIComponent(c).length, 0);
        while (size > 12000) size -= encodeURIComponent(chars.pop()).length;
        const text = chars.join('');
        return `error=${encodeURIComponent(text)}&errorKey=${this.studioErrorKey(text)}`;
    }

    // The _sys values every page has
    pageSys(req) {
        const { timeZone } = settings.effective(this.currentProjectPath);
        const { now, ...day } = Bracify.sysTime(this.now(), timeZone);
        const sys = {
            query: this.manageProjects ? this.studioQuery(req) : buildSysQuery(req),
            params: req.params,
            user: req.bracifyMember ? { role: 'user', ...req.bracifyMember } : { role: req.bracifyUser ? req.bracifyUser.role : '' },
            ...day // today and __timeZone (#122)
        };
        // Part of the page state only when the page reads it: it changes every time, and so would the ETag of every page
        Object.defineProperty(sys, 'now', {
            configurable: true, enumerable: false,
            get() { Object.defineProperty(this, 'now', { value: now, enumerable: true }); return now; }
        });
        return sys;
    }

    // Renders a page with the project's data (added to `data`): { html, hasProtectedForm }. fetcher: replaces the data
    // access; finish(document): changes the finished document; sources / failedEntities / limitedEntities: see ssrData.judgeRequired (#127);
    // protectedPage: only the administrator can see the page (known before the rendering), so it gets the password fields;
    // state: what the page state holds (all of `data` when it is not given)
    async renderPage(req, html, data, { fetcher, finish, sources, failedEntities, limitedEntities, protectedPage = false, state = data } = {}) {
        const codeFailures = []; // data sources of the project that failed (#109)
        // Spam protection (#124): runs on every render, after the cached composed template was used, so no token is ever cached
        let hasProtectedForm = false;
        const beforeSerialize = (document) => {
            if (!this.manageProjects) hasProtectedForm = this.injectProtectionFields(document);
            if (finish) finish(document);
            if (this.dev) codeRun.addNote(document, codeFailures);
            this.injectShownNames(document, passwordsOf, protectedPage);
            if (this.live) this.live.addTag(document, req, data._sys);
            this.addState(document, state);
        };
        // The forms of the project: null when they could not be read (or on the Studio server)
        const schema = this.manageProjects ? null : await this.schemaOf(req).catch(() => null);
        // The password fields of an entity (null: not known), looked up once per render: a page may hold many forms
        const passwords = new Map();
        const passwordsOf = (entity) => {
            if (schema && !passwords.has(entity)) passwords.set(entity, secretNames(ssrData.fieldNamesOf(schema, entity).passwords));
            return passwords.get(entity) || null;
        };
        // The controls that never get a value from the URL: the password fields of the entity that the form writes, by name
        const notFromUrl = (el, name) => {
            if (this.manageProjects) return false;
            const form = this.formOf(el);
            const entity = form && schemaScanner.formKind(form) && schemaScanner.entityFromHref(form.getAttribute('action'));
            if (form && !entity) return false;
            if (!schema) return !!form;
            // A control that is not in the page yet (a list item being made) may belong to any form
            const entities = form ? [entity] : el.isConnected ? [] : Array.from(schema.nameForms.keys());
            return entities.some(e => passwordsOf(e).kindOf(name) === 'secret');
        };
        const withheld = (el, data, config) => this.copiesWithheld(el, data, config.scopeValue, passwordsOf);
        const { timeZone } = settings.effective(this.currentProjectPath);
        const renderer = await this.getRenderer();
        const rendered = await renderer.processHTML(html, data, async (...include) => {
            // Built files already have includes resolved, but just in case
            return this.resolveInclude(...include);
        }, fetcher || (async (href) => {
            // Data fetcher for SSR
            // Studio Data Manager virtual sources (system server only)
            if (this.manageProjects) {
                const studioResult = await this.studioData.fetch(href);
                if (studioResult !== undefined) return studioResult;
            }

            // Project data, resolved exactly like the CLI build does (#145)
            return ssrData.fetchSource(href, {
                db,
                // _limit cap, read per request: BRACIFY_MAX_LIMIT > _sys/settings.json maxLimit > 1000, 0 = no cap (#118)
                maxLimit: () => settings.effective(this.currentProjectPath).maxLimit,
                // (dev mode shows the files of an inbox without a login, but not the data of others to a member)
                hiddenFields: (entity) => this.hiddenFields(entity, { showFiles: !!req.bracifyUser || this.dev, protectedPage }, req),
                attempts: this.passwordAttempts(req),
                timeZone,
                codeSource: this.code && ((name) => codeRun.sourceReader(this, req, name, codeFailures)),
                feeds: this.feeds(),
                failedEntities, limitedEntities,
                logger: this.logger
            });
        }), this.logger, { beforeSerialize, sources, notFromUrl, withheld, notice: this.relationNotice });
        return { html: rendered, hasProtectedForm };
    }

    // Inject Client State Script: the state element (window._sys context and the pre-fetched sources, so the
    // client does not fetch them again; read with JSON.parse, also from a fetched page on SPA navigation) and
    // a small script that publishes it as window._sys / window.__BRACIFY_DATA__ for page scripts.
    addState(document, data) {
        const { _sys, ...stateData } = data; // _sys travels once, as `sys`
        const stateScript = ssrData.stateElement(stateData, _sys) +
            `<script>(function () { var s = JSON.parse(document.getElementById('__bracify_state__').textContent); window._sys = s.sys; window.__BRACIFY_SSR__ = true; var d = window.__BRACIFY_DATA__ = s.data, t = s.totals; for (var k in t) if (d[k] && typeof d[k] === 'object') Object.defineProperty(d[k], '_total', { value: t[k], writable: true, configurable: true }); })();</script>`;
        ssrData.appendToHead(document, stateScript);
    }

    // --- Error pages (#127, docs/ja/project-structure.md "エラーページ") ---

    // A GET / HEAD of a page: a URL whose last part has no extension or .html / .htm, or a browser opening it as a page
    // (Accept has text/html). Images, styles and scripts get the short text.
    isPageRequest(req) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return false;
        let last = req.path.split('/').pop();
        try { last = decodeURIComponent(last); } catch (e) { /* keep the raw name */ }
        return ['', '.html', '.htm'].includes(path.extname(last).toLowerCase()) || /text\/html/i.test(req.headers.accept || '');
    }

    // Renders 404.html or 500.html at the top of the project once: { html } , { denied: true } for one that only the
    // administrator or members may see (nothing sends the visitor to the login: every missing URL would), { missing: true } when there is
    // none, or {} when it fails. Never answers the request and never calls notFound / serverError, so an error page cannot
    // lead to another one.
    async renderErrorPage(req, name) {
        try {
            const loc = this.locateProjectFile(name);
            if (!loc || loc.segments.length !== 1 || loc.segments[0].startsWith('_') || !fs.statSync(loc.file).isFile()) return { missing: true };
            // False when the page must not be shown to this visitor
            const allowed = (level) => {
                if (this.maySee(req, level)) return true;
                if (this.enforceAccess) return false;
                this.logger(`[Access] WARNING: ${name} is protected (bracify-access); it is shown without login in dev mode, production would show only a short text.`);
                return true;
            };
            const page = await this.loadPage(loc.file, '/' + name);
            const level = accessLevel(page.composed);
            if (!allowed(level)) return { denied: true };
            const noData = name === '500.html';
            const search = req.url.indexOf('?');
            const data = { ...(noData ? errorPage.emptySources(page.composed) : {}), _sys: this.pageSys(req) };
            const { html } = await this.renderPage(req, page.html, data, {
                // Empty lists, not null: {site.name} becomes empty instead of staying as it is written
                fetcher: noData ? async () => [] : undefined,
                state: noData ? { _sys: data._sys } : data,
                finish: (document) => {
                    if (noData) errorPage.removeSources(document);
                    errorPage.addNoindex(document);
                    errorPage.addBase(document, req.path + (search < 0 ? '' : req.url.slice(search)));
                }
            });
            // A part chosen by the data can be protected too, like on any page
            const rendered = strongest([level, accessLevel(html)]);
            if (rendered !== level && !allowed(rendered)) return { denied: true };
            return { html };
        } catch (e) {
            this.logger(`[Bracify] ${name} could not be shown: ${e.message}`);
            return {};
        }
    }

    sendError(res, status, body) {
        res.set('Cache-Control', 'no-store');
        res.vary('Cookie');
        if (this.live && !body.startsWith('<') && this.isPageRequest(res.req)) body = this.live.textPage(res.req, body);
        res.status(status).send(body);
    }

    // 404: 404.html for a page, else a short text. options.page: known to be a page, whatever its URL looks like
    async notFound(req, res, options = {}) {
        const usePage = !!this.currentProjectPath && (options.page || this.isPageRequest(req));
        const { html } = usePage ? await this.renderErrorPage(req, '404.html') : {};
        this.sendError(res, 404, html || 'Not Found');
    }

    // 500 while a page was shown: 500.html, else a short text. The reason goes to the log only. options.page as in notFound
    async serverError(req, res, options = {}) {
        if (res.headersSent) return;
        const usePage = !!this.currentProjectPath && (options.page ? ['GET', 'HEAD'].includes(req.method) : this.isPageRequest(req));
        const { html } = usePage ? await this.renderErrorPage(req, '500.html') : {};
        this.sendError(res, 500, html || 'Internal Server Error');
    }

    // /500.html opened directly: the page itself with 200 (monitoring would take a 500 for a failure)
    async showServerErrorPage(req, res) {
        const { html, denied, missing } = await this.renderErrorPage(req, '500.html');
        // 500.HTML where the case of file names matters: not an error page, and not an ordinary one either
        if (missing) return this.notFound(req, res, { page: true });
        if (denied) return this.sendError(res, 404, 'Not Found');
        this.sendError(res, html ? 200 : 500, html || 'Internal Server Error');
    }

    // --- Admin login (#106, docs/ja/auth.md) ---

    // { kind: 'hash', hash } | { kind: 'env', password } | null; read per request, so a changed password applies at once
    adminCredential() {
        return this.currentProjectPath ? settings.adminCredential(this.currentProjectPath) : null;
    }

    // What the session signatures are bound to: changing or removing the password invalidates every cookie
    credentialId(cred) {
        return cred.kind === 'hash' ? cred.hash : 'env:' + crypto.createHash('sha256').update(cred.password).digest('hex');
    }

    // External feeds of the current project (#150): cached in <data folder>/feeds
    feeds() {
        if (!this.currentProjectPath) return null;
        if (!this.feedsInstance || this.feedsInstance.projectDir !== path.resolve(this.currentProjectPath)) {
            this.feedsInstance = new Feeds({
                projectDir: this.currentProjectPath,
                cacheDir: path.join(this.sessionKeyDir(), 'feeds'),
                cacheMinutes: () => settings.effective(this.currentProjectPath).feedCacheMinutes,
                logger: this.logger,
                ...(this.feedOptions || {})
            });
        }
        return this.feedsInstance;
    }

    // Folder of session.key: the data folder (BRACIFY_DATA_DIR), else <project>/_sys (never served: the underscore guard)
    sessionKeyDir() {
        return this.dataDir ? path.resolve(this.dataDir) : path.join(this.currentProjectPath, '_sys');
    }

    // { role: 'admin' } when the request carries a valid session cookie for the current credential, else null
    resolveUser(req) {
        if (!this.currentProjectPath || this.manageProjects) return null;
        const value = auth.getCookie(req.headers.cookie, auth.COOKIE_NAME);
        if (!value) return null;
        try {
            const cred = this.adminCredential();
            if (!cred) return null;
            const key = auth.loadSessionKey(this.sessionKeyDir(), false);
            return key && auth.verifySession(key, this.credentialId(cred), value) ? { role: 'admin' } : null;
        } catch (e) {
            this.logger(`[Access] Session check failed: ${e.message}`);
            return null;
        }
    }

    // Refusal counters of the spam protection (#124), kept in the data folder next to session.key
    getProtectionStats() {
        const dir = this.sessionKeyDir();
        if (!this.protectionStatsCache || this.protectionStatsCache.dir !== dir) {
            this.protectionStatsCache = { dir, stats: protection.createStats(dir) };
        }
        return this.protectionStatsCache.stats;
    }

    // Spam protection (#124): puts the honeypot and the signed time token into every POST form of a rendered document that is
    // for anyone or for members, and into the registration of members (first children, so hydration and SPA navigation keep them).
    // Returns true when a form was changed.
    injectProtectionFields(document) {
        let token = null;
        let changed = false;
        for (const form of Array.from(document.querySelectorAll('form'))) {
            if (String(form.getAttribute('method') || '').trim().toLowerCase() !== 'post') continue;
            const isOpen = ['public', 'user', 'owner'].includes(String(form.getAttribute('data-t-access') || '').trim().toLowerCase()) && schemaScanner.entityFromHref(form.getAttribute('action')) && !schemaScanner.isConfirmForm(form);
            if (!isOpen && !isRegisterForm(form)) continue;
            if (token === null) {
                try { token = protection.issueToken(auth.loadSessionKey(this.sessionKeyDir()), Date.now()); }
                catch (e) {
                    this.logger(`[Access] WARNING: the spam protection token could not be created (${e.message}); public forms are served without it`);
                    return changed;
                }
            }
            // A hand-written field with a reserved name would only confuse the check
            for (const el of Array.from(form.querySelectorAll('input[name]'))) {
                if (PROTECTION_FIELDS.includes(el.getAttribute('name'))) el.remove();
            }
            const trap = document.createElement('div');
            trap.setAttribute('aria-hidden', 'true');
            trap.setAttribute('style', 'position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden');
            const label = document.createElement('label');
            label.appendChild(document.createTextNode('Leave this field empty '));
            const hp = document.createElement('input');
            for (const [k, v] of [['type', 'text'], ['name', 'data-t-hp'], ['value', ''], ['tabindex', '-1'], ['autocomplete', 'off']]) hp.setAttribute(k, v);
            label.appendChild(hp);
            trap.appendChild(label);
            const ts = document.createElement('input');
            for (const [k, v] of [['type', 'hidden'], ['name', 'data-t-ts'], ['value', token]]) ts.setAttribute(k, v);
            form.insertBefore(ts, form.firstChild);
            form.insertBefore(trap, form.firstChild);
            changed = true;
        }
        return changed;
    }

    // The form a control belongs to, null when there is none
    formOf(el) {
        const owner = el.getAttribute('form');
        return owner !== null ? el.ownerDocument.getElementById(owner) : el.closest('form');
    }

    // Whether a control of an update form copies a password that the page does not get into another field: value="{user.password}".
    // The records say what was taken out of them (WITHHELD), so a "{ }" is followed in the data of the page, never judged by its name.
    // scopeValue: the record of the data-t-scope around the control; passwordsOf: see injectShownNames
    copiesWithheld(el, data, scopeValue, passwordsOf) {
        const control = el.tagName === 'OPTION' ? el.closest('select') : el;
        const name = control && control.getAttribute('name');
        if (!name || !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'OPTION'].includes(el.tagName)) return false;
        const asText = el.tagName === 'TEXTAREA' || (el.tagName === 'OPTION' && !el.hasAttribute('value'));
        const text = asText ? el.textContent : el.getAttribute('value') || '';
        if (!text.includes('{')) return false;
        const form = this.formOf(control);
        const entity = form && schemaScanner.formKind(form) === 'PUT' && schemaScanner.entityFromHref(form.getAttribute('action'));
        const passwords = entity && passwordsOf(entity);
        if (!passwords || passwords.kindOf(name) === 'secret') return false;
        // A password field, a group or a list that holds one ({user | json}), or the whole record (no field). A text is never a group,
        // even where the forms have a password field inside it.
        const isWithheld = (record, field) => {
            if (!record || !record[ssrData.WITHHELD]) return false;
            const kind = field ? record[ssrData.WITHHELD].kindOf(field) : 'secret';
            if (kind !== 'parent') return kind === 'secret';
            const value = Bracify.getNestedValue(record, field, false, true);
            return value !== null && typeof value === 'object';
        };
        return Array.from(text.matchAll(/\{\s*([^{}|]+?)\s*(?:\|[^{}]*)?\}/g)).some(([, path]) => {
            // {password} in a data-t-scope, unless the path finds a value of the page that is not in the record of the scope
            const found = Bracify.getNestedValue(data, path);
            if ((found === undefined || found === Bracify.getNestedValue(scopeValue, path)) && isWithheld(scopeValue, path)) return true;
            const segs = path.split('.');
            return segs.some((_, i) => {
                const at = Bracify.getNestedValue(data, segs.slice(0, i + 1).join('.'));
                const field = segs.slice(i + 1).join('.');
                // A field of a list is that of its only record; without a field, all the records are meant
                return Array.isArray(at) && (at.length === 1 || !field) ? at.some(record => isWithheld(record, field)) : isWithheld(at, field);
            });
        });
    }

    // Password fields of update forms (docs/ja/data-api.md "パスワードの項目"): a field without a value is no longer `required` (the
    // stored value stays), and data-t-shown lists the fields that got a value, because only those can be emptied. A name on
    // several controls is listed when all of them have a value. passwordsOf(entity): the names of its password fields (secretNames),
    // null when they are not known. getsPasswords: whether the page may show their values.
    injectShownNames(document, passwordsOf, getsPasswords) {
        if (this.manageProjects) return;
        const controls = new Map(); // form -> its controls
        for (const el of Array.from(document.querySelectorAll('input[name], select[name], textarea[name]'))) {
            const form = this.formOf(el);
            if (controls.has(form)) controls.get(form).push(el); else controls.set(form, [el]);
        }
        const isChoice = (el) => ['checkbox', 'radio'].includes(String(el.getAttribute('type') || '').toLowerCase());
        const valueOf = (el) => {
            if (el.tagName === 'TEXTAREA') return el.textContent;
            if (el.tagName === 'SELECT') return Array.from(el.querySelectorAll('option[selected]'), o => o.hasAttribute('value') ? o.getAttribute('value') : o.textContent).join('');
            if (isChoice(el) && !el.hasAttribute('checked')) return '';
            return el.getAttribute('value') || '';
        };
        for (const form of Array.from(document.querySelectorAll('form'))) {
            const own = controls.get(form) || [];
            for (const el of own) if (el.getAttribute('name') === 'data-t-shown') el.remove(); // only the server writes it
            const entity = schemaScanner.formKind(form) === 'PUT' && schemaScanner.entityFromHref(form.getAttribute('action'));
            const secret = entity && passwordsOf(entity);
            if (!secret) continue;
            const shown = new Map(); // normal name -> whether every control has a value
            for (const el of own) {
                const name = el.getAttribute('name').replace(/\\([\\{}])/g, '$1'); // as the browser reads it (escapeBound in engine.cjs)
                if (secret.kindOf(name) !== 'secret') continue;
                const filled = valueOf(el) !== '';
                if (!filled) el.removeAttribute('required');
                const key = normalName(name);
                const chosen = String(el.getAttribute('type') || '').toLowerCase() === 'radio';
                shown.set(key, !shown.has(key) ? filled : chosen ? shown.get(key) || filled : shown.get(key) && filled);
            }
            // Going back in the browser puts what was typed back into the inputs, but never a password: a row that was moved would then
            // stand with the password of another one
            if (getsPasswords && shown.size) {
                const typed = own.filter(c => c.hasAttribute('autocomplete') && String(c.getAttribute('type') || '').toLowerCase() !== 'password');
                for (const el of [form, ...typed]) el.setAttribute('autocomplete', 'off');
            }
            const names = Array.from(shown.keys()).filter(n => shown.get(n));
            if (!names.length) continue;
            const marker = document.createElement('input');
            // Braces and backslashes would be read as a placeholder in the browser
            const value = JSON.stringify(names).replace(/\\\\/g, '\\u005c').replace(/\{/g, '\\u007b').replace(/\}/g, '\\u007d');
            for (const [k, v] of [['type', 'hidden'], ['name', 'data-t-shown'], ['value', value]]) marker.setAttribute(k, v);
            form.insertBefore(marker, form.firstChild);
        }
    }

    hasCookieName(header, name) {
        return typeof header === 'string' && header.split(';').some(part => part.slice(0, Math.max(part.indexOf('='), 0)).trim() === name && part.indexOf('=') >= 0);
    }

    // Whom a form of the project opens this kind of write (POST / PUT / DELETE) of the entity to: 'public' (data-t-access="public"),
    // 'user' (the members, #112) or ''. Fails closed: a failed scan opens nothing.
    async writeOpenTo(entity, kind, req) {
        try {
            const { publicAccess, userAccess, ownerAccess } = await this.schemaOf(req);
            const has = (map) => !!map.get(entity) && map.get(entity).has(kind);
            return has(publicAccess) ? 'public' : has(userAccess) ? 'user' : has(ownerAccess) ? 'owner' : '';
        } catch (e) { return ''; }
    }

    // Whether the creator of a record of an entity is recorded (#113), and `scope`: the fields that somebody who is not the administrator
    // may write, those of the forms that open this kind of write (level: see writeOpenTo)
    async recordRules(entity, kind, level, req) {
        const schema = this.manageProjects ? null : await this.schemaOf(req).catch(() => null);
        if (!ownership.isRecorded(schema, entity)) return { isRecorded: false, scope: null };
        const levels = kind === 'POST' ? ['public', 'user'] : ['owner'];
        const forms = levels.includes(level) ? (schema.allForms.get(entity) || []).filter(f => f.kind === kind && levels.includes(f.access)) : [];
        return { isRecorded: true, scope: ownership.fieldScope(forms) };
    }

    // Who asks for the data (see accessOf in ownership.cjs). In dev mode without any login nothing is held back.
    viewerOf(req) {
        return { isAdmin: !!req.bracifyUser || (!this.enforceAccess && !req.bracifyMember), memberId: req.bracifyUser ? '' : this.memberId(req) };
    }

    // Whether this visitor may see a page of a level (see access-meta.cjs)
    maySee(req, level) {
        return !level || !!req.bracifyUser || (level === 'user' && !!req.bracifyMember);
    }

    // The id of the logged-in member, '' without one
    memberId(req) {
        return req.bracifyMember ? req.bracifyMember.id : '';
    }

    // Whether the kept input of a send (flash, confirm) may be shown to this visitor: that of a member is for that member only (#112)
    isOwn(entry, req) {
        return !entry.memberId || entry.memberId === this.memberId(req);
    }

    // Spam protection (#124) of a send that anyone, or any member, may make: why it is refused (a key of SPAM_STATUS, or 'honeypot'),
    // counted for Studio, or '' when it may go on. data: the fields as they are saved; up: the multipart read of the send
    refuseSpam(req, data, up = null) {
        const refuse = (reason) => { this.getProtectionStats().refuse(reason); return reason; };
        if (Math.max(up ? 0 : Number(req.headers['content-length']) || 0, req.bodyBytes || 0) > PUBLIC_MAX_BYTES || (up && up.fieldOverflow) || countFields(data) > PUBLIC_MAX_FIELDS) return refuse('size');
        const trap = req.body['data-t-hp'];
        if (trap !== undefined && trap !== null && trap !== '') return refuse('honeypot');
        const verdict = protection.checkToken(auth.loadSessionKey(this.sessionKeyDir()), req.body['data-t-ts'], Date.now(), { minMs: this.publicMinMs });
        if (verdict !== 'ok') return refuse(verdict === 'fast' ? 'tooFast' : 'token');
        const limits = settings.effective(this.currentProjectPath);
        return this.sendLimiter.hit(auth.clientKey(req.ip), limits.publicPerMinute, limits.publicPerDay) === 'ok' ? '' : refuse('rate');
    }

    // Tells the author, once per page, about a bracify-access that protects nothing
    warnUnknownAccess(page, html) {
        for (const value of unknownAccess(html)) {
            const line = `[Access] WARNING: ${logText(page)}: bracify-access="${logText(value)}" does not protect the page; write admin or user`;
            if (this.metaWarned.has(line)) continue;
            this.metaWarned.add(line);
            this.logger(line);
        }
    }

    // Logs once per project (when the server is listening and the project is known, in either order of start() and
    // setCurrentProjectPath()) that production writes and protected pages cannot work without an admin password
    warnNoAdminPassword() {
        if (!this.enforceAccess || !this.server || !this.currentProjectPath) return;
        if (this.accessWarnedFor === this.currentProjectPath || this.adminCredential()) return;
        this.accessWarnedFor = this.currentProjectPath;
        this.logger('[Access] WARNING: no admin password is set. Data API writes (except forms marked data-t-access="public") and pages with bracify-access are refused, and nobody can log in. Set one in the Studio settings screen (Admin password) or with BRACIFY_ADMIN_PASSWORD.');
    }

    // The project's own login page
    hasLoginPage() {
        const l = this.locateProjectFile('login.html');
        return !!(l && l.segments.length === 1 && fs.statSync(l.file).isFile());
    }

    // A protected page was requested without the login it needs: redirect to login.html (with ?next=) when the project has one,
    // else serve the built-in login page. level, html: of the protected page, of which nothing is sent.
    denyPage(req, res, level, html) {
        res.set('Cache-Control', 'no-store');
        res.vary('Cookie');
        const original = stripError(req.originalUrl || req.url || '/');
        if (this.hasLoginPage()) return res.redirect(303, '/login.html?next=' + encodeURIComponent(original));
        const isMember = level === 'user' && !!this.memberRoutes.mode();
        return this.sendBuiltInLogin(res, original, buildSysQuery(req).error, { isMember, lang: isMember ? this.memberRoutes.langOf(html) : 'en' });
    }

    sendBuiltInLogin(res, next, error, options) {
        res.status(401).type('html').send(builtInLoginPage(next, error, options));
    }

    // The login of the administrator for /_sys/members, whatever login.html has. code: of a failed login (see fail in handleLogin)
    sendAdminLogin(res, next, code, lang) {
        this.sendBuiltInLogin(res, next, ['wrong', 'many', 'failed'].includes(code) ? LOGIN_TEXTS[lang][code] : '', { lang });
    }

    async handleLogin(req, res) {
        const body = req.body || {};
        res.set('Cache-Control', 'no-store');
        // A form with an email field is that of the members (#112), once the site uses members
        const isMember = this.memberRoutes.takesLogin(body);
        const referer = (() => { try { return new URL(String(req.header('Referer') || '')); } catch (e) { return null; } })();
        // Where a failed login goes: the form's own page (the Referer, which keeps ?next=), else data-t-redirect
        // A protected page sent the visitor here: next (body, else the Referer's ?next=) is where to go after the login
        const next = (() => {
            const n = localPath(typeof body.next === 'string' ? body.next : '') || localPath(referer ? referer.searchParams.get('next') : '');
            return n ? (localPath(stripError(n)) || '/') : null;
        })();
        // code: the reason for /_sys/members, which has its own words
        const fail = (message, code) => {
            if (next && !isMember && this.memberRoutes.isPage(next)) return res.redirect(303, `/_sys/members?login=${code}`);
            // With a next the error goes to the login page (or, without a login.html, to next itself, which is protected and
            // shows the built-in login page with the error); never to the page the SPA left in the address bar
            if (next) return res.redirect(303, this.withError(this.hasLoginPage() ? '/login.html?next=' + encodeURIComponent(next) : next, message));
            const back = this.safeRedirectTarget(req, undefined) || this.safeRedirectTarget(req, body['data-t-redirect']);
            if (!back) return this.sendBuiltInLogin(res, localPath(body.next) || '', message, { isMember });
            res.redirect(303, this.withError(back, message));
        };
        const done = () => res.redirect(303, next || localPath(body['data-t-redirect']) || '/');
        try {
            if (!this.currentProjectPath) return res.status(404).send('Not Found');
            if (isMember) return await this.memberRoutes.login(req, res, { fail, done });
            const cred = this.adminCredential();
            if (!cred) return fail('No admin password is set.', 'none');
            const ip = auth.clientKey(req.ip);
            if (this.rateLimiter.isBlocked(ip)) return fail('Too many failed logins. Try again later.', 'many');
            // Counted before the (slow) check and cleared on success, so parallel guesses cannot outrun the limit
            this.rateLimiter.recordFailure(ip);
            const given = body.password;
            let ok = false;
            if (typeof given === 'string' && given.length <= auth.MAX_PASSWORD) {
                if (cred.kind === 'hash') ok = await auth.verifyPasswordAsync(given, cred.hash);
                else {
                    const sha = (v) => crypto.createHash('sha256').update(v).digest();
                    ok = crypto.timingSafeEqual(sha(given), sha(cred.password));
                }
            }
            if (!ok) return fail('Wrong password.', 'wrong');
            this.rateLimiter.reset(ip);
            const key = auth.loadSessionKey(this.sessionKeyDir());
            const value = auth.signSession(key, this.credentialId(cred), Math.floor(Date.now() / 1000) + auth.SESSION_SECONDS);
            res.append('Set-Cookie', auth.sessionCookie(value, { secure: req.secure }));
            await this.memberRoutes.logout(req, res); // one login at a time in a browser
            done();
        } catch (e) {
            this.logger(`[Access] Login error: ${e.message}`);
            fail('Internal Server Error', 'failed');
        }
    }

    async handleLogout(req, res) {
        const body = req.body || {};
        res.set('Cache-Control', 'no-store');
        res.append('Set-Cookie', auth.sessionCookie('', { secure: req.secure, maxAge: 0 }));
        await this.memberRoutes.logout(req, res);
        res.redirect(303, localPath(body['data-t-redirect']) || '/');
    }

    // The logins and /_sys/members take a send from a page of this site only (#112). Sec-Fetch-Site is not sent by old browsers and
    // by other programs; Origin is checked too (checkOrigin). Returns false (and responds 403) when rejected.
    checkSameSite(req, res) {
        const site = req.headers['sec-fetch-site'];
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || site === undefined || site === 'same-origin') return true;
        this.logger('[Security] Blocked a request from another site: Sec-Fetch-Site');
        res.status(403).send('Forbidden');
        return false;
    }

    // CSRF: reject cross-origin form posts. Returns false (and responds 403) when rejected.
    checkOrigin(req, res) {
        const origin = req.header('Origin');
        if (origin) {
            let originHost = null;
            try { originHost = new URL(origin).host; } catch (e) { /* invalid */ }
            if (!originHost || originHost !== req.header('Host')) {
                this.logger(`[Security] Blocked cross-origin request: ${origin}`);
                res.status(403).send('Forbidden');
                return false;
            }
        }
        return true;
    }

    // Resolve a user-supplied redirect target to a same-origin root-relative path (never an open redirect).
    // Relative values resolve against the same-origin Referer (the page holding the form), else the site root.
    // Invalid / foreign values fall back to the same-origin Referer, then null.
    // opts.noReferer: resolve as if the request had no Referer (a refusal that must not go back to a /_sys/ page, #120)
    safeRedirectTarget(req, value, opts = {}) {
        // Compare host[:port] in URL-normalized form (case, default ports, IPv6 brackets). The scheme is deliberately not
        // compared: only a root-relative path is ever returned, and behind a TLS-terminating proxy req.protocol is 'http'
        // while the browser's Referer / absolute target is 'https'.
        let origin, host;
        try { const o = new URL(`${req.protocol}://${req.get('host')}`); origin = o.origin; host = o.host; } catch { origin = 'http://localhost'; host = null; }
        const toPath = (u) => {
            if (!host || u.host !== host || (u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
            // Collapse leading slashes so the result can never be read as a protocol-relative URL
            return (u.pathname + u.search + u.hash).replace(/^\/{2,}/, '/');
        };
        const parse = (v, b) => { try { return new URL(v, b); } catch { return null; } };
        const referer = opts.noReferer ? undefined : req.header('Referer');
        // Without the ?error= of a refusal before: the page would go on saying that nothing was saved (withError puts a new one)
        const refUrl = typeof referer === 'string' && referer ? parse(stripError(referer), origin) : null;
        const refPath = refUrl ? toPath(refUrl) : null;
        if (typeof value === 'string' && value && !/[\x00-\x1f\x7f\\]/.test(value)) {
            const u = parse(value, refUrl && refPath ? refUrl : origin + '/');
            const p = u && toPath(u);
            if (p) return p;
        }
        return refPath;
    }

    // Where a refused Data API form send goes back to (#120): the page it came from (a same-origin Referer outside /_sys/),
    // else data-t-redirect. null when there is nowhere to go (the caller answers as JSON).
    formPageTarget(req) {
        const ref = this.safeRedirectTarget(req, undefined);
        if (ref) {
            let pathname = ref.split(/[?#]/)[0];
            try { pathname = decodeURIComponent(pathname); } catch (e) { /* keep the raw path */ }
            if (!/^\/_sys(?:\/|$)/i.test(pathname)) return { path: ref, viaReferer: true };
        }
        const given = (req.body || {})['data-t-redirect'];
        const path = this.safeRedirectTarget(req, given, { noReferer: true }) || (given ? '/' : null);
        return path ? { path, viaReferer: false } : null;
    }

    // The language, labels and messages of the form a refusal belongs to (#120): among the forms writing this entity with this
    // kind (POST / PUT / DELETE), the one on the Referer's page, else the first one; English and the field names without any.
    // `never`: the names of the password and file fields of the entity (their values are never kept).
    async refusalContext(entity, kind, req) {
        // Without a known form nothing is kept (fail closed)
        let forms = [], never = [];
        try {
            const schema = await this.schemaOf(req);
            never = ssrData.fieldNamesOf(schema, entity).all;
            forms = (schema.allForms && schema.allForms.get(entity)) || [];
        } catch (e) { /* no scan: English, field names */ }
        const ofKind = forms.filter(f => f.kind === kind);
        const pool = ofKind.length ? ofKind : forms;
        const refPage = this.refererPage(req);
        const chosen = (refPage && pool.find(f => f.page === refPage)) || pool[0] || null;
        return {
            known: forms.length > 0,
            form: chosen,
            lang: chosen ? messages.lang(chosen.lang) : 'en',
            labels: chosen ? chosen.labels : Object.create(null),
            messages: chosen ? chosen.messages : Object.create(null),
            // The field order of the form, so the summary reads like the form does
            order: chosen ? Array.from(chosen.fields.keys()) : [],
            never
        };
    }

    // The page path of a same-origin Referer (that of a folder is its index.html), or null
    refererPage(req) {
        const ref = this.safeRedirectTarget(req, undefined);
        if (!ref) return null;
        let page;
        try { page = decodeURIComponent(ref.split(/[?#]/)[0]); } catch (e) { page = ref.split(/[?#]/)[0]; }
        return pagePath(page);
    }

    // Where uploaded files are kept: <data folder>/uploads, else <project>/_sys/uploads (#107)
    uploadsDir() {
        return this.currentProjectPath ? path.join(this.sessionKeyDir(), 'uploads') : null;
    }

    // The file fields of the forms writing an entity (#107): names (first path segment of a key under them is theirs too) and the accept
    // of each form that declares one. A failed scan knows none (no file is kept then).
    async uploadFields(entity, req) {
        const names = new Set();
        const accepts = new Map(); // name -> [accept | null per declaring form]
        try {
            const schema = await this.schemaOf(req);
            for (const f of (schema.allForms && schema.allForms.get(entity)) || []) {
                for (const [name, field] of f.fields) {
                    if (field.type !== 'file' || name.split('.').some(p => PROTO_SEGMENTS.has(p))) continue;
                    names.add(name);
                    if (!accepts.has(name)) accepts.set(name, []);
                    accepts.get(name).push(field.accept || null);
                }
            }
        } catch (e) { /* no scan: no file field is known */ }
        return {
            names,
            // a key that is a file field, or sits under one (a.b, a[b])
            // (a bracket form docs[cover] is the path docs.cover)
            isFileKey: (key) => { const k = String(key).replace(/\]\[/g, '.').replace(/\[/g, '.').replace(/\]/g, ''); return names.has(k) || Array.from(names).some(n => k.startsWith(n + '.')); },
            // the file field names (one of them) that a parsed body carries, by normalized path
            presentIn: (body) => { const flat = this.unflatten(body || {}); return Array.from(names).some(n => schemaScanner.getPath(flat, n) !== undefined); },
            candidates: (record) => uploads.candidatesOf(record, names),
            nameList: Array.from(names),
            // whether a file (its name and detected type) passes the accept of at least one form declaring the field
            accepts: (name, fileName, type) => { const list = accepts.get(name) || []; return !list.length || list.some(a => !a || uploads.matchesAccept(a, fileName, type)); }
        };
    }

    // GET / HEAD /_sys/files/:id (#107)
    // opts.dir / opts.all: Studio serves the files of any project folder, admin-only ones included (the owner's local tool)
    async serveUpload(req, res, opts = {}) {
        const id = req.params.id;
        const dir = opts.dir || this.uploadsDir();
        const notFound = () => { res.set('Cache-Control', 'no-store'); return res.status(404).send('Not Found'); };
        if (!uploads.isValidId(id) || !dir) return notFound();
        const meta = await uploads.readMeta(dir, id);
        if (!meta) return notFound();
        const file = path.join(dir, id);
        let st;
        try { st = await fs.promises.stat(file); } catch (e) { return notFound(); }
        if (!st.isFile()) return notFound();
        // Only a file saved through the pages of the administrator is public: anything else is for the logged-in administrator
        // or for the member who made the record it is in (#113), and data-t-read takes a public one back
        const { isLimited, isOwn } = opts.all ? {} : await this.fileAccess(meta, id, req);
        const adminOnly = meta.access !== 'public' || !!isLimited;
        if (adminOnly && !req.bracifyUser && !opts.all && !isOwn) {
            if (this.enforceAccess || (isLimited && req.bracifyMember)) return notFound();
            this.logger('[Access] WARNING: an admin-only uploaded file is served without login in dev mode; production would answer 404 (only the logged-in administrator can open it).');
        }
        const image = uploads.IMAGE_TYPES.has(meta.type);
        res.status(200);
        res.set('Content-Type', image ? meta.type : uploads.OCTET);
        res.set('Content-Length', String(st.size));
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Content-Security-Policy', "default-src 'none'; sandbox" + (this.manageProjects ? "; frame-ancestors 'none'" : ''));
        res.set('Cache-Control', adminOnly ? 'private, no-store' : 'no-cache');
        if (adminOnly) res.vary('Cookie');
        if (!image) res.set('Content-Disposition', uploads.contentDisposition(meta.name));
        if (req.method === 'HEAD') return res.end();
        const stream = fs.createReadStream(file);
        stream.on('error', () => { if (!res.headersSent) notFound(); else res.destroy(); });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
    }

    // What the forms say about a file (#113): { isLimited: data-t-read keeps it from others,
    // isOwn: it is in a record that this member made, now }
    async fileAccess(meta, id, req) {
        const entity = String(meta.entity);
        const schema = await this.schemaOf(req).catch(() => null);
        if (!schema) return { isLimited: true, isOwn: false };
        const { memberId } = this.viewerOf(req);
        const { level, isRecorded } = ownership.accessOf(schema, entity, { viewer: this.viewerOf(req), usesMembers: !!this.memberRoutes.mode() });
        // (nothing is read for a file that everyone may open)
        if (!isRecorded || !memberId || level === 'admin' || (!level && meta.access === 'public')) return { isLimited: !!level, isOwn: false };
        const holdsFile = (r) => uploads.candidatesOf(r, [String(meta.field)]).some(c => c.id === id);
        return { isLimited: !!level, isOwn: (await db.find(entity, {}, { creator: memberId })).some(holdsFile) };
    }

    // Notifications of a create (#108): null when no form of the entity has data-t-notify (or on the Studio server, or without a
    // scan). Otherwise the form the send came from (the notify form of the Referer's page, else the first one: its language and
    // labels) and the auto-reply form (that form when it has data-t-autoreply, else the first form of the entity that has it).
    // `secret` is every password / file field of any form of the entity: never in a mail or a webhook.
    // refPage: the page the send came from when that is not the Referer (the save step of a confirmation page, #121)
    async notifyPlan(entity, req, refPage = this.refererPage(req)) {
        if (this.manageProjects || !this.currentProjectPath) return null;
        let schema;
        try { schema = await this.schemaOf(req); } catch (e) { return null; }
        const forms = schema.get(entity) || [];
        const notifyForms = forms.filter(f => f.notify);
        if (!notifyForms.length) return null;
        const posts = notifyForms.filter(f => f.kind === 'POST');
        const pool = posts.length ? posts : notifyForms;
        const form = (refPage && pool.find(f => f.page === refPage)) || pool[0];
        const autoreplyForm = form.autoreply ? form : (notifyForms.find(f => f.autoreply) || null);
        // secret: password and file fields (never in the webhook); files: the file fields, which the mail shows by their name (#107)
        const { all, files } = ssrData.fieldNamesOf(schema, entity);
        return { form: { ...form, secret: all, files }, autoreplyForm };
    }

    // The fields of an entity that a page does not get: see hiddenFieldsOf in ssr-data.cjs (`secret` is null when the forms could
    // not be read). options: showFiles (the logged-in administrator, or dev mode, #107), protectedPage, schema (of the
    // request, when there is no req). req: who asks (#113)
    async hiddenFields(entity, { schema = null, ...options } = {}, req = null) {
        if (this.manageProjects || !this.currentProjectPath) return { hide: [], files: [], secret: [], passwords: [] };
        const viewer = req && this.viewerOf(req);
        const hidden = ssrData.hiddenFieldsOf(await (schema || (req ? this.schemaOf(req) : this.getWriteSchema())).catch(() => null), entity, { ...options, viewer, usesMembers: !!this.memberRoutes.mode() });
        if (req && this.dev && hidden.access && hidden.access.level && !req.bracifyUser && !req.bracifyMember) {
            this.logger(`[Access] WARNING: every record of "${entity}" is shown without login in dev mode; production would not show them (data-t-read="${hidden.access.level}").`);
        }
        return hidden;
    }

    // The names of the password inputs in the forms of an entity, null when the forms could not be read
    async passwordNames(entity, req) {
        if (this.manageProjects) return [];
        const names = ssrData.fieldNamesOf(await this.schemaOf(req).catch(() => null), entity);
        return names && names.passwords;
    }

    // The names of the fields that the forms of an entity check
    async formFieldNames(entity, req) {
        const schema = await this.schemaOf(req).catch(() => null);
        return Array.from(new Set(((schema && schema.get(entity)) || []).flatMap(f => Array.from(f.fields.keys()))));
    }

    // The limit on wrong passwords in conditions, for one request (see passwordsMatch in ssr-data.cjs)
    passwordAttempts(req) {
        if (!req.passwordAttempts) req.passwordAttempts = { limiter: this.passwordLimiter, key: auth.clientKey(req.ip), seen: new Set() };
        return req.passwordAttempts;
    }

    // Hands a saved record to the notifier. Never throws, never logs a value.
    startNotification(entity, req, plan, savedId, body) {
        try {
            const root = this.currentProjectPath;
            const rest = { ...body };
            delete rest.id;
            const id = (typeof savedId === 'string' || typeof savedId === 'number') ? savedId : body.id;
            this.notifier.notify({
                entity,
                record: id === undefined ? rest : { id, ...rest },
                form: plan.form,
                autoreplyForm: plan.autoreplyForm,
                host: req.hostname,
                cfg: settings.mailConfig(root),
                webhookUrl: settings.webhookUrl(root)
            });
        } catch (e) {
            this.logger(`[Notify] ${entity}: could not start the notification`);
        }
    }

    // Puts the submitted values and the per-field errors of a refused form send into the one-time store (#120).
    // Returns the id for the cookie, or null when there is nothing to keep (no values left and no errors).
    keepFlash(req, entity, kind, target, errors, ctx) {
        const values = {};
        for (const [name, value] of Object.entries(Bracify.stripRecordMeta(req.body || {}))) {
            const parts = name.split(/[.[]/);
            if (!ctx.known || parts[0].startsWith('data-t-') || name === '_method' || parts.some(p => PROTO_SEGMENTS.has(p))) continue;
            values[name] = structuredClone(value);
        }
        const count = Object.keys(secretNames(ctx.never).strip(values)).length;
        const hasErrors = !!errors && Object.keys(errors).length > 0;
        if (!count && !hasErrors) return null;
        let pathname;
        try { pathname = new URL(target, 'http://bracify-internal.local').pathname; } catch (e) { return null; }
        return this.flash.put({ path: pathname, entity, kind, values: count ? values : null, errors: hasErrors ? { ...errors } : {}, memberId: this.memberId(req) });
    }

    // Keeps the validated, converted input of a form with data-t-confirm until the confirmation page saves it (#121).
    // Returns { location, id } (the confirmation page to go to), or { refused: true } when the input is too large to keep, or {}
    // when the input cannot be kept (no known form: the send is saved as usual).
    // A password / file value is never kept. `raw` is what the form sent, to fill the form again ("修正する"); `values` is what is saved.
    async keepConfirm(req, entity, converted, access, redirect, ctx) {
        if (!ctx.known) {
            if (!this.confirmWarned.has(entity + ':unknown')) {
                this.confirmWarned.add(entity + ':unknown');
                this.logger(`[Confirm] ${entity}: data-t-confirm is ignored (no form of this entity was found)`);
            }
            return {};
        }
        const values = structuredClone(converted);
        const never = secretNames(ctx.never);
        never.strip(values);
        const raw = {};
        for (const [name, value] of Object.entries(Bracify.stripRecordMeta(req.body || {}))) {
            const parts = name.split(/[.[]/);
            if (parts[0].startsWith('data-t-') || name === '_method' || parts.some(p => PROTO_SEGMENTS.has(p))) continue;
            raw[name] = structuredClone(value);
        }
        never.strip(raw);
        // The confirmation page: resolved like data-t-redirect (same site only, relative to the page of the form), else the input page
        const location = this.safeRedirectTarget(req, req.body['data-t-confirm']) || '/';
        const inputRef = this.safeRedirectTarget(req, undefined);
        const pathOf = (target) => { try { return new URL(target, 'http://bracify-internal.local').pathname; } catch (e) { return null; } };
        let inputPath = inputRef ? pathOf(inputRef) : null;
        if (inputPath && /^\/_sys(?:\/|$)/i.test(inputPath)) inputPath = null;
        const entry = {
            entity, values, raw,
            labels: buildFormLabels(values, ctx.form, ctx.lang, schemaScanner.setPath, schemaScanner.getPath),
            never: ctx.never,
            confirmPath: pathOf(location), inputPath, inputPage: this.refererPage(req),
            redirect, lang: ctx.lang, access, memberId: this.memberId(req), done: false
        };
        const id = this.confirm.put(entry);
        if (!id) return { refused: true };
        // One pending input per browser: the previous one is replaced
        const old = auth.getCookie(req.headers.cookie, CONFIRM_COOKIE);
        if (old) this.confirm.drop(old);
        return { location, id };
    }

    // The input page that a confirmation page belongs to (a write form whose data-t-confirm resolves to the Referer's page), with
    // the language of its messages. Without one: the Referer itself, else the site root.
    async findConfirmInput(req, entity) {
        const refPage = this.refererPage(req);
        try {
            const schema = await this.schemaOf(req);
            if (refPage && schema.allForms) {
                const match = (f) => f.kind === 'POST' && f.confirmPage && isSamePage(f.confirmPage, refPage);
                // The forms of the requested entity first (a confirmation page may be shared), then the other entities
                let form = ((schema.allForms.get(entity)) || []).find(match);
                if (!form) for (const list of schema.allForms.values()) { form = list.find(match); if (form) break; }
                if (form) return { path: encodeURI(form.page), lang: messages.lang(form.lang) };
            }
        } catch (e) { /* no scan: the Referer */ }
        const ref = this.safeRedirectTarget(req, undefined);
        const pathname = ref ? ref.split(/[?#]/)[0] : null;
        return { path: pathname && !/^\/_sys(?:\/|$)/i.test(pathname) ? pathname : '/', lang: 'en' };
    }

    // The Set-Cookie value of the key of the pending input (maxAge 0 clears it)
    confirmCookie(req, id, maxAge) {
        return `${CONFIRM_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}` + (req.secure ? '; Secure' : '');
    }

    // The Set-Cookie value of the one-time key (maxAge 0 clears it)
    flashCookie(req, id, maxAge = FLASH_MAX_AGE) {
        return `${FLASH_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}` + (req.secure ? '; Secure' : '');
    }

    // 303 back to data-t-redirect / Referer (with ?error=... on failure)
    // onNoTarget (optional): called instead of the bare 400 when there is nowhere to redirect to
    redirectBack(req, res, error, onNoTarget) {
        const body = req.body || {};
        const base = this.safeRedirectTarget(req, body['data-t-redirect']) || (body['data-t-redirect'] ? '/' : null);
        if (!base) {
            if (error && onNoTarget) return onNoTarget();
            return error ? res.status(400).send('Bad Request') : res.redirect(303, '/');
        }
        if (!error) return res.redirect(303, base);
        res.redirect(303, this.withError(base, error));
    }

    // base with ?error=<message> (an existing error parameter is replaced; a #fragment stays at the end)
    withError(base, error) {
        return this.manageProjects ? forms.withQuery(base, ['error', 'errorKey'], this.studioError(error)) : forms.withQuery(base, ['error'], forms.errorQuery(error));
    }

    // The desktop app's folder dialog (#147, #129): an async ({ title, buttonLabel }) => absolute path, or null when cancelled
    setChooseFolderHandler(handler) {
        this.chooseFolderHandler = handler;
    }

    // Shows a file or folder in the file manager of the desktop (#129): (absolute path) => void
    setShowFolderHandler(handler) {
        this.showFolderHandler = handler;
    }

    async markProjectStopped(id) {
        try {
            await this.studioData.projects.update(id, { status: 'stopped', pid: '' });
        } catch (e) {
            this.logger(`[Engine] Failed to mark project stopped: ${e.message}`);
        }
    }

    // Mark 'running' project records not managed by this process as 'stopped'
    async reconcileProjects() {
        if (!this.manageProjects) return;
        try {
            const running = await db.find('projects', { status: 'running' });
            for (const rec of (running || [])) {
                if (!this.processManager.get(rec.id)) {
                    await db.save('projects', rec.id, { ...rec, status: 'stopped', pid: '' });
                }
            }
        } catch (e) {
            // No 'projects' entity in this project: nothing to reconcile
        }
    }

    // Studio: starts the preview of a project, with the code that the user allowed (#109)
    async startPreview(id) {
        const { projects, code } = this.studioData;
        for (;;) {
            const record = await projects.findRecord(id);
            const projectPath = record.path ? path.resolve(record.path) : '';
            const allowCode = await code.allowed(record.id, projectPath);
            const info = await this.processManager.start(id, projectPath, record.port, { allowCode });
            // A port saved while the preview was starting is the user's, for the next start
            await projects.update(id, (now) => ({ status: 'running', pid: info.pid, ...(String(now.port) === String(record.port) ? { port: info.port } : {}) }));
            // Allowed or revoked while it was starting: once more
            if (await code.allowed(record.id, projectPath) === allowCode || (this.processManager.get(id) || {}).pid !== info.pid) return;
            await this.processManager.stop(id);
        }
    }

    async setCurrentProjectPath(projectPath) {
        this.currentProjectPath = projectPath;
        this.logger(`[Bracify] Setting project: ${projectPath}`);
        if (this.live) this.live.close(); // until the project below is ready

        await this.memberRoutes.close();

        // Stop previous watcher
        if (this.watcher) {
            this.watcher.close();
            this.watcher = null;
        }

        if (this.code) this.code.close();
        this.code = null;

        // Clear cache
        this.templateCache.clear();
        this.templateGen++;
        clearTimeout(this.writeSchemaTimer);
        this.writeSchemaCache = null;

        // Re-init DB
        if (projectPath) {
            await db.init(projectPath, { dataDir: this.dataDir, seeds: !this.manageProjects });
            await this.reconcileProjects();
            // Temp files of a send that never finished (a crash) are removed after an hour (#107)
            if (!this.manageProjects) await uploads.sweepTmp(this.uploadsDir());

            // (Studio has no code of its own, and never runs that of a project)
            if (!this.manageProjects) this.code = new ProjectCode(projectPath, { allow: this.allowCode, dev: this.dev, logger: this.logger, timeoutMs: this.codeTimeoutMs });

            // Start watcher for hot-reload of cache; off in production mode
            if (this.watch) {
                this.watcher = watchTree(projectPath, (file) => this.fileChanged(file), (e) => this.logger(`[Bracify] Watch error: ${e.message}`));
            }
            if (this.live) await this.live.reset(projectPath);
            this.warmWriteSchema();
            this.warnNoAdminPassword();
        } else {
            await db.close();
        }
    }

    // A file of the project changed (relative path; null: the system does not say which one)
    fileChanged(file) {
        if (file === null || /\.html?$/i.test(file) || file.includes('_parts') || kindOf(file) === 'page') {
            this.templateCache.clear();
            this.templateGen++;
            this.invalidateWriteSchema();
        }
        if (this.live) this.live.fileChanged(file);
    }

    start() {
        return new Promise((resolve, reject) => {
            if (this.server) return resolve(this.port);
            this.processManager.closed = false;
            if (this.studioData) { this.studioData.exporter.open(); this.studioData.check.open(); }
            if (this.onExit && !process.listeners('exit').includes(this.onExit)) process.on('exit', this.onExit);

            const onListening = (err) => {
                // Express 5 passes listen errors (e.g. EADDRINUSE) to the callback
                if (err) { this.server = null; return reject(err); }
                const actualPort = this.server.address().port;
                this.port = actualPort;
                this.logger(`[Bracify] Server started at http://localhost:${this.port}`);
                this.warnNoAdminPassword();
                resolve(this.port);
            };
            this.server = (this.host ? this.app.listen(this.port, this.host, onListening) : this.app.listen(this.port, onListening))
                .on('error', (e) => reject(e));
            // Connections that never sent a request (browsers open some in advance): server.close() would wait for them (#132)
            const unused = this.unusedSockets = new Set();
            this.server.on('connection', (socket) => {
                unused.add(socket);
                socket.once('close', () => unused.delete(socket));
            });
            this.server.on('request', (req) => unused.delete(req.socket));
        });
    }

    async stop() {
        clearTimeout(this.writeSchemaTimer);
        // A running export records what it wrote, for which it needs the database
        await Promise.all([this.processManager.stopAll(), this.studioData && this.studioData.exporter.stop(), this.studioData && this.studioData.check.stop()]);
        if (this.onExit) process.off('exit', this.onExit);
        return new Promise((resolve, reject) => {
            if (this.watcher) {
                this.watcher.close();
                this.watcher = null;
            }

            if (this.live) this.live.close();
            if (!this.server) return resolve();
            this.server.close(async (err) => {
                if (err) return reject(err);
                this.server = null;
                await db.close();
                await this.memberRoutes.close();
                if (this.code) this.code.close();
                this.logger('[Bracify] Server stopped');
                resolve();
            });
            for (const socket of this.unusedSockets) socket.destroy(); // requests being answered are not cut off
            // Studio's window keeps its connection open, and quitting must not wait for it
            if (this.manageProjects) this.server.closeAllConnections();
        });
    }
}

module.exports = EngineServer;

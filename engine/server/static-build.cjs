const fs = require('fs');
const path = require('path');
const os = require('os');
const { processHTML } = require('./renderer.cjs');
const Bracify = require('../lib/engine.cjs');
const db = require('./db/index.cjs');
const settings = require('./settings.cjs');
const schemaScanner = require('./schema-scanner.cjs');
const ssrData = require('./ssr-data.cjs');
const { accessLevel } = require('./access-meta.cjs');
const errorPage = require('./error-page.cjs');
const { Feeds, isFeedHref } = require('./feeds.cjs');
const { scan, lookup } = require('./project-code.cjs');
const { secretNames } = require('./secret-names.cjs');
const ownership = require('./ownership.cjs');
const { logText } = require('./log-text.cjs');
const { isPublicPath, isMockData, dotUnit, isHostingFile, isDataFile, dataFolders, readInclude } = require('./public-path.cjs');
const UserError = require('./user-error.cjs');
const { t } = require('./studio-i18n/index.cjs');

// The static build (docs/ja/deployment.md "CLI ビルド"), shared by the CLI and the Studio export (#147):
// every page is written as the HTML the server (SSR) returns for it, with the project's data.

// Reads an include file (see readInclude), like the server's resolveInclude. An unreadable include (e.g. a directory) throws on
// purpose so the page fails. Returns '' for rejected paths, null when the file does not exist.
const includeResolver = (root, warn, dataDir) => (includePath, folder) => readInclude(root, includePath, folder, warn, dataDir);

// A data-t-source whose href depends on the URL ({?id}, {_sys.query.x}, key={?}) has no value at build time: its
// data is not embedded, so the client resolves it for the real URL
const QUERY_DEPENDENT = /\{[^}]*(\?|_sys\.(query|params))/;
function queryDependentSources(html) {
    const names = new Set();
    for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
        const name = /\sdata-t-source\s*=\s*(["'])(.*?)\1/i.exec(tag);
        const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(tag);
        if (name && href && QUERY_DEPENDENT.test(Bracify.expandAutoBind(href[2]))) names.add(name[2]);
    }
    return names;
}

// A page that uses today's date (#122): it stays at the time of the build
const usesToday = (html) => /_sys\.(?:now|today)\b/.test(html);

// A form that writes through the Data API (method POST, action under _sys/data/): it cannot save on a static host
function hasDataForm(html) {
    for (const tag of html.match(/<form\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
        const action = /\saction\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
        const method = /\smethod\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
        const a = action ? (action[1] ?? action[2] ?? action[3]) : '';
        const m = method ? String(method[1] ?? method[2] ?? method[3]).trim().toLowerCase() : 'get';
        if (m === 'post' && /(^|\/)_sys\/data\//.test(a)) return true;
    }
    return false;
}

// Publishes the embedded data for the client engine without the SSR marker: data-bound controls are marked one by one
// (markBound, #88), and the page still takes the URL query like local mode
const STATE_SCRIPT = `<script>(function () { var s = JSON.parse(document.getElementById('__bracify_state__').textContent); window.__BRACIFY_SSR_DATA__ = true; var d = window.__BRACIFY_DATA__ = s.data, t = s.totals; for (var k in t) if (d[k] && typeof d[k] === 'object') Object.defineProperty(d[k], '_total', { value: t[k], writable: true, configurable: true }); })();</script>`;

// time: the _sys.now / _sys.today of the build (#122), the same on every page
const EMPTY_SYS = (time = {}) => ({ _sys: { query: {}, params: {}, ...time } });
const compose = (html, resolveInclude) => processHTML(html, EMPTY_SYS(), async (...p) => resolveInclude(...p), async () => null, null, { processBindings: false });

// The public files of a project in a stable order: "_"-prefixed segments (_parts, _sys) are not public, and neither are the
// names that start with "." and mock-data.json at the top (public-path.cjs). Symlinks (to a file or a folder) are never followed:
// they could publish files from outside the project, or loop (#147). Returns { files, links, leftOut } (links: the symlinks
// left out, as full paths; leftOut: the names that start with ".", as relative paths, a folder with a "/" at the end).
function listFiles(root) {
    const files = [], links = [], leftOut = [];
    const walk = (dir, segments) => {
        for (const name of fs.readdirSync(dir).sort()) {
            if (name.startsWith('_')) continue;
            const full = path.join(dir, name), at = [...segments, name];
            const st = fs.lstatSync(full);
            // A folder is public when a file in it can be
            if (!isPublicPath(st.isDirectory() ? [...at, 'x'] : at)) {
                if (!isMockData(at)) leftOut.push(dotUnit(at) + (st.isDirectory() ? '/' : ''));
            } else if (st.isSymbolicLink()) links.push(full);
            else if (st.isDirectory()) walk(full, at);
            else if (st.isFile()) files.push(full);
        }
    };
    walk(root, []);
    return { files, links, leftOut };
}
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

// login.html at the site root is never protected by the server (engine/server/index.cjs: a shared admin layout would
// otherwise loop the login redirect), so the build does not skip it either
const isRootLogin = (relative) => relative.toLowerCase() === 'login.html';
// A page is any .html file, whatever the case of the extension: the same rule as the server, which renders (and protects)
// Page.HTML like page.html. Otherwise an admin page with an upper-case extension would be copied out as it is.
const isPage = (file) => file.toLowerCase().endsWith('.html');

// 404.html and 500.html at the top (#127): kept out of search results. 404.html works for URLs in subfolders too, and
// 500.html has no data, like on the server. name: the path in lower case, as in isRootLogin.
function finishErrorPage(document, name) {
    if (name === '500.html') errorPage.removeSources(document);
    errorPage.addNoindex(document);
    if (name === '404.html') errorPage.addBaseScript(document);
}

// mock-data.json at the top of the project (optional, #146): its names replace the project data. Read by the build for
// the CLI and the Studio export alike. Returns {} when there is none or it is not valid JSON (with a warning).
function readMockData(projectDir, warn = () => { }) {
    const mockPath = path.join(projectDir, 'mock-data.json');
    if (!fs.existsSync(mockPath)) return {};
    try {
        const value = JSON.parse(fs.readFileSync(mockPath, 'utf-8'));
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (e) {
        warn(`[Bracify] mock-data.json is not valid JSON: ${e.message}`);
        return {};
    }
}

// The records of a name in mock-data.json as a database (the part of it that fetchSource uses), filtered like local mode
function mockDb(records) {
    const select = (filters, { view } = {}) => {
        const { _q, _q_in, _limit, _offset, _fields, ...conditions } = filters;
        const pick = (rows, params) => [].concat(Bracify.filterLocalData(rows, 'mock?' + new URLSearchParams(params)));
        const search = Bracify.searchOf(filters);
        const found = pick(structuredClone(records), conditions).filter(r => !search || Bracify.matchSearch(view ? view(structuredClone(r)) : r, search));
        const paging = Object.entries({ _limit, _offset, _fields }).filter(([, v]) => v !== undefined);
        return Object.defineProperty(pick(found, paging), '_total', { value: found.length, writable: true, configurable: true });
    };
    return { find: async (entity, filters, options) => select(filters, options), count: async (entity, filters, options) => select(filters, options)._total };
}

// The name of the custom data source (#109) that an href reads, '' for other data
function codeSourceOf(code, href) {
    const entity = code.hasCode && !isFeedHref(href) && (ssrData.VALID_HREF.exec(href) || [])[4];
    return entity && lookup(code, 'sources', entity) ? entity : '';
}

// What the forms of the project say about its data (scanProjectWriteSchema). Without it, it is not known which fields are
// passwords, so nothing may be written out.
async function readForms(inputDir, resolveInclude, warn) {
    try {
        return await schemaScanner.scanProjectWriteSchema(inputDir, resolveInclude, { warn });
    } catch (e) {
        const error = new UserError(t('build.formsUnread', { reason: schemaScanner.scanFailure(e) }));
        error.nothingWritten = true;
        throw error;
    }
}

// The CLI's writer: plain writes into the output folder (other files there are left alone)
const plainWriter = (outputDir) => (relative, content) => {
    const dest = path.join(outputDir, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    return null;
};

// The project's data, read like the server (#145): the data.db of dataDir (BRACIFY_DATA_DIR, else <project>/_sys). The
// build reads a copy, so it never changes the project's data. Without a data.db, the data files are imported into a
// database that only lives in memory.
async function openProjectData(projectDir, dataDir) {
    if (!db.hasDriver()) db.setDriver(require('sqlite3'));
    const source = path.join(dataDir || path.join(projectDir, '_sys'), 'data.db');
    let storage = ':memory:', tmpDir = null;
    if (fs.existsSync(source)) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-build-'));
        storage = path.join(tmpDir, 'data.db');
        for (const suffix of ['', '-wal', '-shm']) {
            if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, storage + suffix);
        }
    }
    const dbm = await db.openProject(projectDir, { storage });
    return { dbm, cleanup: async () => { await dbm.close(); if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); } };
}

/**
 * Builds the project into outputDir.
 * options: { inputDir, outputDir, dataDir?, mockData? (default: the project's mock-data.json), writer?, log?(line), warn?(line), now?() (tests) }
 * writer(relative, content) writes one file and returns null, or returns a reason string when it would not write it
 * (the Studio export: a file of the user's is in the way, a symlink...). A writer that throws fails that file only.
 * Returns {
 *   files: [relative paths written, bracify.js included],
 *   skipped: [admin-only pages], skippedRendered: [those of them found only once the data was applied],
 *   skippedNoData: [pages whose data-t-required source has no data (#127)],
 *   errors: [{ page, message, code?, reason? }] (pages that could not be built; reason 'code': it uses a custom data source; with the error code: files that could not be
 *     read or written),
 *   notWritten: [{ file, reason }] (refused by the writer), links: [symlinks in the project, left out],
 *   leftOut: [names that start with ".", left out (see listFiles)]
 * }.
 * Throws a UserError with nothingWritten before anything is written when the forms of the project cannot be read.
 */
async function build(options) {
    const inputDir = path.resolve(options.inputDir);
    const outputDir = path.resolve(options.outputDir);
    const log = (line) => { if (options.log) options.log(logText(line)); };
    const warn = (line) => (options.warn || options.log || (() => { }))(logText(line)); // names of files may hold anything
    const mockData = options.mockData || readMockData(inputDir, warn);
    const writer = options.writer || plainWriter(outputDir);
    const dataDirs = [options.dataDir || path.join(inputDir, '_sys'), ...dataFolders(inputDir)];
    const resolveInclude = includeResolver(inputDir, warn, dataDirs);
    const result = { files: [], skipped: [], skippedRendered: [], skippedNoData: [], errors: [], notWritten: [], links: [], leftOut: [] };

    // One file: written, refused by the writer (with its reason), or failed (that file only)
    const put = (relative, content, done) => {
        let reason;
        try {
            reason = writer(relative, content);
        } catch (e) {
            result.errors.push({ page: relative, message: e.message, code: e.code });
            warn(`Error writing ${relative}: ${e.message}`);
            return;
        }
        if (reason) {
            result.notWritten.push({ file: relative, reason });
            warn(`Not written (${reason}): ${relative}`);
            return;
        }
        if (!result.files.includes(relative)) result.files.push(relative);
        log(`${done}: ${relative}`);
    };

    const writeSchema = await readForms(inputDir, resolveInclude, warn);
    // Nobody is logged in on a static host (#113): data with data-t-read has no records, and `_mine` is false
    const usesMembers = !!settings.effective(inputDir).members;
    const readWarned = new Set();
    const hiddenOf = (entity) => {
        const hidden = ssrData.hiddenFieldsOf(writeSchema, entity, { usesMembers });
        if (hidden.access && hidden.access.reach !== 'all' && !readWarned.has(entity)) {
            readWarned.add(entity);
            warn(`[Access] WARNING: the data of "${entity}" is not exported, because only ${hidden.access.level === 'owner' ? 'the member who made a record and the administrator' : 'the administrator'} can see it (${writeSchema.readAccess.has(entity) ? `data-t-read="${hidden.access.level}"` : 'a folder or a part that cannot be read may have a data-t-read for it'})`);
        }
        return hidden;
    };
    const hiddenFields = async (entity) => hiddenOf(entity);
    // A name of mock-data.json that is not the entity of its data-t-source: what is hidden for one of the two is hidden
    const hiddenOfMock = (name) => async (entity) => ssrData.joinHidden([await hiddenFields(name), await hiddenFields(entity)]);
    // A page can show the data of mock-data.json without a data-t-source: each name counts as an entity
    const withoutHidden = (value, entity) => {
        const { hide, access } = hiddenOf(entity);
        if (access && access.reach !== 'all') return [];
        const names = secretNames(hide), isRecorded = !!access && access.isRecorded;
        for (const record of [].concat(value)) {
            ownership.hideCreator(names.strip(record), isRecorded);
            if (isRecorded && record !== null && typeof record === 'object') record[ownership.MINE] = false;
        }
        return value;
    };
    const pageMock = structuredClone(mockData);
    for (const name of Object.keys(pageMock)) withoutHidden(pageMock[name], name);

    const { dbm, cleanup } = await openProjectData(inputDir, options.dataDir);
    // External feeds (#150): fetched again for every build; the project's cache (what the preview fetched) is only the
    // fallback, and the build never writes it
    const feeds = options.feeds || new Feeds({
        projectDir: inputDir,
        cacheDir: path.join(options.dataDir || path.join(inputDir, '_sys'), 'feeds'),
        build: true,
        logger: warn,
        ...(options.feedOptions || {})
    });
    try {
        const { maxLimit, timeZone } = settings.effective(inputDir);
        const time = Bracify.sysTime(new Date(options.now ? options.now() : Date.now()), timeZone);
        const isMock = (name) => !!name && Object.prototype.hasOwnProperty.call(mockData, name);
        const feedWarned = new Set();
        const notice = Bracify.relationNotices(warn);
        const code = scan(inputDir); // the project's own data sources run on a server only (#109)
        const renderPage = async (html, composed, relative) => {
            const skip = queryDependentSources(composed);
            const resolved = {};
            const topName = relative.toLowerCase();
            const isErrorPage = errorPage.ERROR_PAGES.includes(topName);
            const noData = topName === '500.html';
            const coded = new Set();
            const sources = [], failedEntities = new Set(), limitedEntities = new Set();
            const fetcher = async (href, name) => {
                if (noData) return [];
                let value;
                const entity = isMock(name) && (ssrData.VALID_HREF.exec(href) || [])[4];
                if (entity && !entity.startsWith('_') && Array.isArray(mockData[name])) value = await ssrData.fetchSource(href, { db: mockDb(mockData[name]), hiddenFields: hiddenOfMock(name), timeZone });
                else if (!isMock(name) && codeSourceOf(code, href)) { coded.add(codeSourceOf(code, href)); return []; }
                else if (isMock(name)) value = Bracify.filterLocalData(withoutHidden(structuredClone(pageMock[name]), entity), href, false, { timeZone });
                else value = await ssrData.fetchSource(href, { db: dbm, maxLimit, hiddenFields, timeZone, feeds, failedEntities, limitedEntities });
                if (name && value !== null && value !== undefined && !skip.has(name)) resolved[name] = value;
                return value;
            };
            const data = { ...(noData ? errorPage.emptySources(composed) : structuredClone(pageMock)), ...EMPTY_SYS(time) };
            const rendered = await processHTML(html, data, async (...p) => resolveInclude(...p), fetcher, null, {
                stripAttributes: true, markBound: true, sources, notice,
                beforeSerialize: (document) => {
                    if (isErrorPage) finishErrorPage(document, topName);
                    if (Object.keys(resolved).length) ssrData.appendToHead(document, ssrData.stateElement(resolved) + STATE_SCRIPT);
                }
            });
            // Whether the page has the data it requires (#127). A source that depends on the URL has none at build time, so a
            // page that reads one is written out, unless something could not be read.
            const judge = async () => {
                if (isErrorPage) return { result: 'ok' };
                const judged = await ssrData.judgeRequired(sources, { db: dbm, failedEntities, limitedEntities, isMock, warned: feedWarned, logger: warn });
                const byUrl = skip.size > 0 || sources.some(s => QUERY_DEPENDENT.test(s.rawHref));
                return judged.result === 'missing' && byUrl ? { result: 'ok' } : judged;
            };
            return { rendered, judge, coded };
        };

        fs.mkdirSync(outputDir, { recursive: true });
        const { files, links, leftOut } = listFiles(inputDir);
        for (const name of leftOut) {
            result.leftOut.push(name);
            warn(`Not exported (the name starts with "."): ${name}${isHostingFile(name) ? '. If your host needs it, put it into the output folder yourself' : ''}`);
            if (!options.writer && fs.existsSync(path.join(outputDir, name))) warn(`${name} is in the output folder. If an earlier version of Bracify exported it, delete it before you upload the folder`);
        }
        for (const link of links) {
            const relative = rel(inputDir, link);
            result.links.push(relative);
            warn(`Skipped (a symbolic link, which is never exported): ${relative}`);
        }
        for (const file of files) {
            if (isDataFile(file, dataDirs)) continue;
            if (options.beforeFile) await options.beforeFile();
            const relative = rel(inputDir, file);
            if (isPage(file)) {
                let processed;
                try {
                    const html = fs.readFileSync(file, 'utf-8');
                    const composed = await compose(html, resolveInclude);
                    const isLogin = isRootLogin(relative);
                    const warnSkipped = (level) => warn(`Skipped (only ${level === 'admin' ? 'the administrator' : 'members and the administrator'} can see it): ${relative}`);
                    // A page only the administrator or members may see is never written out: a static host has no login (#147, #112)
                    if (!isLogin && accessLevel(composed)) {
                        result.skipped.push(relative);
                        warnSkipped(accessLevel(composed));
                        continue;
                    }
                    const page = await renderPage(html, composed, relative);
                    // A dynamic include (data-t-include="{...}") is resolved only with the data: check the rendered page
                    // too, like the server does
                    if (!isLogin && accessLevel(page.rendered)) {
                        result.skipped.push(relative);
                        result.skippedRendered.push(relative);
                        warnSkipped(accessLevel(page.rendered));
                        continue;
                    }
                    if (page.coded.size) throw Object.assign(new Error(`it uses a custom data source, which only runs on a server: ${Array.from(page.coded).join(', ')}`), { reason: 'code' });
                    const { result: verdict, name } = await page.judge();
                    if (verdict === 'failed') throw new Error(`"${name}" could not be read (data-t-required)`);
                    if (verdict === 'missing') {
                        result.skippedNoData.push(relative);
                        warn(`Skipped (no data for data-t-required): ${relative}`);
                        continue;
                    }
                    processed = page.rendered;
                } catch (e) {
                    // The page could not be made (a missing or unreadable part...): no code, unlike a file that could not
                    // be read or written
                    result.errors.push({ page: relative, message: e.message, ...(e.reason ? { reason: e.reason } : {}) });
                    warn(`Error processing ${relative}: ${e.message}`);
                    continue;
                }
                put(relative, processed, 'Processed');
            } else {
                let content;
                try {
                    content = fs.readFileSync(file);
                } catch (e) {
                    result.errors.push({ page: relative, message: e.message, code: e.code });
                    warn(`Error reading ${relative}: ${e.message}`);
                    continue;
                }
                put(relative, content, 'Copied');
            }
        }
    } finally {
        await cleanup();
    }
    // The engine always ships as <output>/bracify.js (this version, replacing any stale project copy) so the pages work on file:///
    let engineCode = null;
    try { engineCode = fs.readFileSync(path.join(__dirname, '../lib/engine.cjs')); } catch (e) {
        result.errors.push({ page: 'bracify.js', message: e.message, code: e.code });
        warn(`Error reading bracify.js: ${e.message}`);
    }
    if (engineCode) put('bracify.js', engineCode, 'Copied');
    return result;
}

/**
 * What does not work on a static host, page by page (docs/ja/deployment.md "静的では動かないもの"):
 * [{ page, kind: 'form' | 'query' | 'today' | 'read' | 'admin' | 'code' }] in page order. Pages that cannot be read are left out. Without the data, an
 * protected page reached only through a dynamic include (data-t-include="{...}") is not known here: build() reports it
 * (skippedRendered).
 */
async function warnings(projectDir) {
    const root = path.resolve(projectDir);
    const resolveInclude = includeResolver(root, () => { });
    const schema = await schemaScanner.scanProjectWriteSchema(root, resolveInclude, { warn: () => { } }).catch(() => null); // unreadable: the export says so
    const usesMembers = !!settings.effective(root).members;
    // Whether the page loads data that nobody may see on a static host (#113)
    const hasLimitedData = (html) => schema && (html.match(/<link\b[^>]*>/gi) || []).some(tag => {
        const href = /\sdata-t-source\s*=/i.test(tag) && /\shref\s*=\s*(["'])(.*?)\1/i.exec(tag), entity = href && schemaScanner.entityFromHref(href[2]);
        return !!entity && ownership.accessOf(schema, entity, { usesMembers }).reach !== 'all';
    });
    const code = scan(root), mock = readMockData(root);
    const usesCode = (html) => code.hasCode && (html.match(/<link\b[^>]*>/gi) || []).some(tag => {
        const name = /\sdata-t-source\s*=\s*(["'])(.*?)\1/i.exec(tag), href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(tag);
        return !!name && !!href && !Object.hasOwn(mock, name[2]) && !!codeSourceOf(code, href[2]);
    });
    const out = [];
    for (const file of listFiles(root).files) {
        if (!isPage(file)) continue;
        const page = rel(root, file);
        let composed;
        try { composed = await compose(fs.readFileSync(file, 'utf-8'), resolveInclude); } catch (e) { continue; }
        if (!isRootLogin(page) && accessLevel(composed)) { out.push({ page, kind: 'admin' }); continue; }
        if (usesCode(composed) && page.toLowerCase() !== '500.html') { out.push({ page, kind: 'code' }); continue; }
        if (hasDataForm(composed)) out.push({ page, kind: 'form' });
        if (queryDependentSources(composed).size) out.push({ page, kind: 'query' });
        if (usesToday(composed)) out.push({ page, kind: 'today' });
        if (hasLimitedData(composed)) out.push({ page, kind: 'read' });
    }
    return out;
}

// The names that start with "." and are not exported (see listFiles)
const leftOut = (projectDir) => listFiles(path.resolve(projectDir)).leftOut;

module.exports = { build, warnings, leftOut, readMockData };

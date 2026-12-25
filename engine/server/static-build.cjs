const fs = require('fs');
const path = require('path');
const os = require('os');
const { processHTML } = require('./renderer.cjs');
const Bracify = require('../lib/engine.cjs');
const db = require('./db/index.cjs');
const settings = require('./settings.cjs');
const schemaScanner = require('./schema-scanner.cjs');
const ssrData = require('./ssr-data.cjs');
const { hasAccessMeta } = require('./access-meta.cjs');
const errorPage = require('./error-page.cjs');
const { Feeds } = require('./feeds.cjs');

// The static build (docs/ja/deployment.md "CLI ビルド"), shared by the CLI and the Studio export (#147):
// every page is written as the HTML the server (SSR) returns for it, with the project's data.

// Reads an include file confined to the project (no traversal, no _sys, no symlink escape), like the server's
// resolveInclude (engine/server/index.cjs; keep in sync). An unreadable include (e.g. a directory) throws on purpose so
// the page fails. Returns '' for rejected paths, null when the file does not exist.
function includeResolver(root, warn) {
    return function resolveInclude(includePath) {
        const reject = () => {
            warn(`[Bracify] Blocked unsafe include path: ${includePath}`);
            return '';
        };
        if (!Bracify.isSafeIncludePath(includePath)) return reject();
        const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
        const within = (p, base) => norm(p).startsWith(norm(base + path.sep));
        const target = path.resolve(root, String(includePath).replace(/^[\/\\]+/, ''));
        if (!within(target, root)) return reject();
        if (!fs.existsSync(target)) return null;
        const real = fs.realpathSync(target);
        const realRoot = fs.realpathSync(root);
        if (!within(real, realRoot)) return reject();
        if (path.relative(realRoot, real).split(path.sep).some(seg => seg.toLowerCase() === '_sys')) return reject();
        return fs.readFileSync(real, 'utf-8');
    };
}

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
const compose = (html, resolveInclude) => processHTML(html, EMPTY_SYS(), async (p) => resolveInclude(p), async () => null, null, { processBindings: false });

// The public files of a project in a stable order: "_"-prefixed segments (_parts, _sys) are not public, and neither is
// mock-data.json at the top (#146). Symlinks (to a file or a folder) are never followed: they could publish files from
// outside the project, or loop (#147). Returns { files, links } (links: the symlinks left out, as full paths).
function listFiles(root) {
    const files = [], links = [];
    const walk = (dir) => {
        for (const name of fs.readdirSync(dir).sort()) {
            if (name.startsWith('_')) continue;
            if (dir === root && name === 'mock-data.json') continue;
            const full = path.join(dir, name);
            const st = fs.lstatSync(full);
            if (st.isSymbolicLink()) links.push(full);
            else if (st.isDirectory()) walk(full);
            else if (st.isFile()) files.push(full);
        }
    };
    walk(root);
    return { files, links };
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
 *   errors: [{ page, message, code? }] (pages that could not be built; with the error code: files that could not be
 *     read or written),
 *   notWritten: [{ file, reason }] (refused by the writer), links: [symlinks in the project, left out]
 * }.
 */
async function build(options) {
    const inputDir = path.resolve(options.inputDir);
    const outputDir = path.resolve(options.outputDir);
    const log = options.log || (() => { });
    const warn = options.warn || log;
    const mockData = options.mockData || readMockData(inputDir, warn);
    const writer = options.writer || plainWriter(outputDir);
    const resolveInclude = includeResolver(inputDir, warn);
    const result = { files: [], skipped: [], skippedRendered: [], skippedNoData: [], errors: [], notWritten: [], links: [] };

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

    let writeSchema = null;
    const hiddenFields = async (entity) => {
        if (!writeSchema) writeSchema = schemaScanner.scanProjectWriteSchema(inputDir, resolveInclude).catch(() => new Map());
        return ssrData.hiddenFieldsOf(await writeSchema, entity, { showFiles: false });
    };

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
        const renderPage = async (html, composed, relative) => {
            const skip = queryDependentSources(composed);
            const resolved = {};
            const topName = relative.toLowerCase();
            const isErrorPage = errorPage.ERROR_PAGES.includes(topName);
            const noData = topName === '500.html';
            const sources = [], failedEntities = new Set();
            const fetcher = async (href, name) => {
                if (noData) return [];
                let value;
                if (isMock(name)) value = Bracify.filterLocalData(structuredClone(mockData[name]), href, false, { timeZone });
                else value = await ssrData.fetchSource(href, { db: dbm, maxLimit, hiddenFields, timeZone, feeds, failedEntities });
                if (name && value !== null && value !== undefined && !skip.has(name)) resolved[name] = value;
                return value;
            };
            const data = { ...(noData ? errorPage.emptySources(composed) : structuredClone(mockData)), ...EMPTY_SYS(time) };
            const rendered = await processHTML(html, data, async (p) => resolveInclude(p), fetcher, null, {
                stripAttributes: true, markBound: true, sources,
                beforeSerialize: isErrorPage ? (document) => finishErrorPage(document, topName) : undefined
            });
            let out = rendered;
            if (Object.keys(resolved).length) out = ssrData.injectIntoHead(out, ssrData.stateElement(resolved) + STATE_SCRIPT);
            // Whether the page has the data it requires (#127). A source that depends on the URL has none at build time, so a
            // page that reads one is written out, unless something could not be read.
            const judge = async () => {
                if (isErrorPage) return { result: 'ok' };
                const judged = await ssrData.judgeRequired(sources, { db: dbm, failedEntities, isMock, warned: feedWarned, logger: warn });
                const byUrl = skip.size > 0 || sources.some(s => QUERY_DEPENDENT.test(s.rawHref));
                return judged.result === 'missing' && byUrl ? { result: 'ok' } : judged;
            };
            return { rendered, out, judge };
        };

        fs.mkdirSync(outputDir, { recursive: true });
        const { files, links } = listFiles(inputDir);
        for (const link of links) {
            const relative = rel(inputDir, link);
            result.links.push(relative);
            warn(`Skipped (a symbolic link, which is never exported): ${relative}`);
        }
        for (const file of files) {
            if (options.beforeFile) await options.beforeFile();
            const relative = rel(inputDir, file);
            if (isPage(file)) {
                let processed;
                try {
                    const html = fs.readFileSync(file, 'utf-8');
                    const composed = await compose(html, resolveInclude);
                    const adminOk = isRootLogin(relative);
                    // A page only the administrator may see is never written out: a static host has no login (#147)
                    if (!adminOk && hasAccessMeta(composed)) {
                        result.skipped.push(relative);
                        warn(`Skipped (only the administrator can see it): ${relative}`);
                        continue;
                    }
                    const page = await renderPage(html, composed, relative);
                    // A dynamic include (data-t-include="{...}") is resolved only with the data: check the rendered page
                    // too, like the server does
                    if (!adminOk && hasAccessMeta(page.rendered)) {
                        result.skipped.push(relative);
                        result.skippedRendered.push(relative);
                        warn(`Skipped (only the administrator can see it): ${relative}`);
                        continue;
                    }
                    const { result: verdict, name } = await page.judge();
                    if (verdict === 'failed') throw new Error(`"${name}" could not be read (data-t-required)`);
                    if (verdict === 'missing') {
                        result.skippedNoData.push(relative);
                        warn(`Skipped (no data for data-t-required): ${relative}`);
                        continue;
                    }
                    processed = page.out;
                } catch (e) {
                    // The page could not be made (a missing or unreadable part...): no code, unlike a file that could not
                    // be read or written
                    result.errors.push({ page: relative, message: e.message });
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
 * [{ page, kind: 'form' | 'query' | 'today' | 'admin' }] in page order. Pages that cannot be read are left out. Without the data, an
 * admin page reached only through a dynamic include (data-t-include="{...}") is not known here: build() reports it
 * (skippedRendered).
 */
async function warnings(projectDir) {
    const root = path.resolve(projectDir);
    const resolveInclude = includeResolver(root, () => { });
    const out = [];
    for (const file of listFiles(root).files) {
        if (!isPage(file)) continue;
        const page = rel(root, file);
        let composed;
        try { composed = await compose(fs.readFileSync(file, 'utf-8'), resolveInclude); } catch (e) { continue; }
        if (!isRootLogin(page) && hasAccessMeta(composed)) { out.push({ page, kind: 'admin' }); continue; }
        if (hasDataForm(composed)) out.push({ page, kind: 'form' });
        if (queryDependentSources(composed).size) out.push({ page, kind: 'query' });
        if (usesToday(composed)) out.push({ page, kind: 'today' });
    }
    return out;
}

module.exports = { build, warnings, readMockData };

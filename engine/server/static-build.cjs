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

const EMPTY_SYS = () => ({ _sys: { query: {}, params: {} } });
const compose = (html, resolveInclude) => processHTML(html, EMPTY_SYS(), async (p) => resolveInclude(p), async () => null, null, { processBindings: false });

// The public files of a project in a stable order: "_"-prefixed segments (_parts, _sys) are not public, and neither is
// mock-data.json at the top (#146).
function listFiles(root) {
    const out = [];
    const walk = (dir) => {
        for (const name of fs.readdirSync(dir).sort()) {
            if (name.startsWith('_')) continue;
            if (dir === root && name === 'mock-data.json') continue;
            const full = path.join(dir, name);
            const st = fs.statSync(full);
            if (st.isDirectory()) walk(full);
            else if (st.isFile()) out.push(full);
        }
    };
    walk(root);
    return out;
}
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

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
 * options: { inputDir, outputDir, dataDir?, mockData?, log?(line), warn?(line) }
 * Returns { files: [relative paths written, bracify.js included], skipped: [admin-only pages], errors: [{ page, message }] }.
 * Other files already in outputDir are left alone.
 */
async function build(options) {
    const inputDir = path.resolve(options.inputDir);
    const outputDir = path.resolve(options.outputDir);
    const log = options.log || (() => { });
    const warn = options.warn || log;
    const mockData = options.mockData || {};
    const resolveInclude = includeResolver(inputDir, warn);
    const result = { files: [], skipped: [], errors: [] };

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
        const maxLimit = settings.effective(inputDir).maxLimit;
        const renderPage = async (html, composed) => {
            const skip = queryDependentSources(composed);
            const resolved = {};
            const fetcher = async (href, name) => {
                let value;
                if (name && Object.prototype.hasOwnProperty.call(mockData, name)) value = Bracify.filterLocalData(structuredClone(mockData[name]), href);
                else value = await ssrData.fetchSource(href, { db: dbm, maxLimit, hiddenFields, feeds });
                if (name && value !== null && value !== undefined && !skip.has(name)) resolved[name] = value;
                return value;
            };
            const data = { ...structuredClone(mockData), ...EMPTY_SYS() };
            let out = await processHTML(html, data, async (p) => resolveInclude(p), fetcher, null, { stripAttributes: true, markBound: true });
            if (Object.keys(resolved).length) out = ssrData.injectIntoHead(out, ssrData.stateElement(resolved) + STATE_SCRIPT);
            return out;
        };

        fs.mkdirSync(outputDir, { recursive: true });
        for (const file of listFiles(inputDir)) {
            const relative = rel(inputDir, file);
            const dest = path.join(outputDir, relative);
            if (file.endsWith('.html')) {
                try {
                    const html = fs.readFileSync(file, 'utf-8');
                    const composed = await compose(html, resolveInclude);
                    // A page only the administrator may see is never written out: a static host has no login (#147)
                    if (hasAccessMeta(composed)) {
                        result.skipped.push(relative);
                        warn(`Skipped (only the administrator can see it): ${relative}`);
                        continue;
                    }
                    const processed = await renderPage(html, composed);
                    fs.mkdirSync(path.dirname(dest), { recursive: true });
                    fs.writeFileSync(dest, processed);
                    result.files.push(relative);
                    log(`Processed: ${relative}`);
                } catch (e) {
                    result.errors.push({ page: relative, message: e.message });
                    warn(`Error processing ${relative}: ${e.message}`);
                }
            } else {
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.copyFileSync(file, dest);
                result.files.push(relative);
                log(`Copied: ${relative}`);
            }
        }
    } finally {
        await cleanup();
    }
    // The engine always ships as <output>/bracify.js (this version, replacing any stale project copy) so the pages work on file:///
    fs.copyFileSync(path.join(__dirname, '../lib/engine.cjs'), path.join(outputDir, 'bracify.js'));
    if (!result.files.includes('bracify.js')) result.files.push('bracify.js');
    return result;
}

/**
 * What does not work on a static host, page by page (docs/ja/deployment.md "静的では動かないもの"):
 * [{ page, kind: 'form' | 'query' | 'admin' }] in page order. Pages that cannot be read are left out.
 */
async function warnings(projectDir) {
    const root = path.resolve(projectDir);
    const resolveInclude = includeResolver(root, () => { });
    const out = [];
    for (const file of listFiles(root)) {
        if (!file.endsWith('.html')) continue;
        const page = rel(root, file);
        let composed;
        try { composed = await compose(fs.readFileSync(file, 'utf-8'), resolveInclude); } catch (e) { continue; }
        if (hasAccessMeta(composed)) { out.push({ page, kind: 'admin' }); continue; }
        if (hasDataForm(composed)) out.push({ page, kind: 'form' });
        if (queryDependentSources(composed).size) out.push({ page, kind: 'query' });
    }
    return out;
}

module.exports = { build, warnings };

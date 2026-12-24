#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const { processHTML } = require('@bracify/engine/server/renderer.cjs');
const Bracify = require('@bracify/engine/lib/engine.cjs');
const db = require('@bracify/engine/server/db/index.cjs');
const settings = require('@bracify/engine/server/settings.cjs');
const schemaScanner = require('@bracify/engine/server/schema-scanner.cjs');
const ssrData = require('@bracify/engine/server/ssr-data.cjs');

// Simple args parsing: node index.js <input-dir> <output-dir>
const args = process.argv.slice(2);
if (args.length < 2) {
    console.error("Usage: bracify-cli <input-dir> <output-dir>");
    process.exit(1);
}

const inputDir = path.resolve(args[0]);
const outputDir = path.resolve(args[1]);

if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
}

console.log(`Building from ${inputDir} to ${outputDir}...`);

// Reads an include file confined to the input dir (no traversal, no _sys, no symlink escape),
// like the server's resolveInclude (engine/server/index.cjs; keep in sync). An unreadable include
// (e.g. a directory) throws on purpose so the page fails and the build exits non-zero. Returns '' for rejected paths, null when the file does not exist.
function resolveInclude(includePath) {
    const reject = () => {
        console.warn(`[Bracify] Blocked unsafe include path: ${includePath}`);
        return '';
    };
    if (!Bracify.isSafeIncludePath(includePath)) return reject();
    const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
    const within = (p, base) => norm(p).startsWith(norm(base + path.sep));
    const target = path.resolve(inputDir, String(includePath).replace(/^[\/\\]+/, ''));
    if (!within(target, inputDir)) return reject();
    if (!fs.existsSync(target)) return null;
    const real = fs.realpathSync(target);
    const realRoot = fs.realpathSync(inputDir);
    if (!within(real, realRoot)) return reject();
    if (path.relative(realRoot, real).split(path.sep).some(seg => seg.toLowerCase() === '_sys')) return reject();
    return fs.readFileSync(real, 'utf-8');
}

// mock-data.json (optional): its names are bound as before, and a data-t-source of the same name uses it instead of the
// project's data, filtered like local mode. It is build input only, never written to the output (#146).
let mockData = {};
const mockPath = path.join(inputDir, 'mock-data.json');
if (fs.existsSync(mockPath)) {
    try { mockData = JSON.parse(fs.readFileSync(mockPath, 'utf-8')); } catch (e) { console.warn(`[Bracify] mock-data.json is not valid JSON: ${e.message}`); }
}

// The project's data, read like the server (#145): the data.db of BRACIFY_DATA_DIR or <input>/_sys. The build reads a copy,
// so it never changes the project's data (the seed import of a new entity happens on the copy). Without a data.db, the
// seeds (_sys/data/*.json) are imported into a database that only lives in memory.
let tmpDir = null;
async function openProjectData() {
    db.setDriver(require(require.resolve('sqlite3', { paths: [path.dirname(require.resolve('@bracify/engine/server/db/index.cjs'))] })));
    const dataDir = process.env.BRACIFY_DATA_DIR ? path.resolve(process.env.BRACIFY_DATA_DIR) : path.join(inputDir, '_sys');
    const source = path.join(dataDir, 'data.db');
    let storage = ':memory:';
    if (fs.existsSync(source)) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-build-'));
        storage = path.join(tmpDir, 'data.db');
        for (const suffix of ['', '-wal', '-shm']) {
            if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, storage + suffix);
        }
    }
    return db.openProject(inputDir, { storage });
}

// The values a page never gets (password / file fields of an entity that notifies), as a production server decides them
let writeSchema = null;
async function hiddenFields(entity) {
    if (!writeSchema) writeSchema = schemaScanner.scanProjectWriteSchema(inputDir, resolveInclude).catch(() => new Map());
    return ssrData.hiddenFieldsOf(await writeSchema, entity, { showFiles: false });
}

// A data-t-source whose href depends on the URL ({?id}, {_sys.query.x}, key={?}) has no value at build time: its
// data is not embedded, so the client resolves it for the real URL (docs/ja/deployment.md#cli-ビルド)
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

// Publishes the embedded data for the client engine without the SSR marker: data-bound controls are marked one by one
// (markBound, #88), and the page still takes the URL query like local mode
const STATE_SCRIPT = `<script>(function () { var s = JSON.parse(document.getElementById('__bracify_state__').textContent); window.__BRACIFY_SSR_DATA__ = true; var d = window.__BRACIFY_DATA__ = s.data, t = s.totals; for (var k in t) if (d[k] && typeof d[k] === 'object') Object.defineProperty(d[k], '_total', { value: t[k], writable: true, configurable: true }); })();</script>`;

async function renderPage(html, projectDb, maxLimit) {
    // The sources as the page declares them (includes resolved, nothing bound), to tell the query-dependent ones
    const composed = await processHTML(html, { _sys: { query: {}, params: {} } }, async (p) => resolveInclude(p), async () => null, null, { processBindings: false });
    const skip = queryDependentSources(composed);

    const resolved = {};
    const fetcher = async (href, name) => {
        let value;
        if (name && Object.prototype.hasOwnProperty.call(mockData, name)) value = Bracify.filterLocalData(structuredClone(mockData[name]), href);
        else value = await ssrData.fetchSource(href, { db: projectDb, maxLimit, hiddenFields });
        if (name && value !== null && value !== undefined && !skip.has(name)) resolved[name] = value;
        return value;
    };
    const data = { ...structuredClone(mockData), _sys: { query: {}, params: {} } };
    let out = await processHTML(html, data, async (p) => resolveInclude(p), fetcher, null, { stripAttributes: true, markBound: true });
    if (Object.keys(resolved).length) out = ssrData.injectIntoHead(out, ssrData.stateElement(resolved) + STATE_SCRIPT);
    return out;
}

// Recursive file walker. Like the server, "_"-prefixed segments (_parts, _sys) are not public:
// they are not emitted (partials stay usable via data-t-include).
async function walk(dir, callback) {
    const files = fs.readdirSync(dir).sort();
    for (const file of files) {
        if (file.startsWith('_')) continue;
        if (dir === inputDir && file === 'mock-data.json') continue; // build input, not part of the site (#146)
        const filepath = path.join(dir, file);
        const stats = fs.statSync(filepath);
        if (stats.isDirectory()) {
            await walk(filepath, callback);
        } else {
            await callback(filepath);
        }
    }
}

async function build() {
    const projectDb = await openProjectData();
    const maxLimit = settings.effective(inputDir).maxLimit;
    try {
        await buildPages(projectDb, maxLimit);
    } finally {
        await projectDb.close();
        if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function buildPages(projectDb, maxLimit) {
    await walk(inputDir, async (filepath) => {
        // Relative path for output
        const relative = path.relative(inputDir, filepath);
        const dest = path.join(outputDir, relative);

        // Create struct
        const destDir = path.dirname(dest);
        if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, { recursive: true });
        }

        if (filepath.endsWith('.html')) {
            // Process HTML
            try {
                const html = fs.readFileSync(filepath, 'utf-8');
                // The same HTML as SSR: includes resolved, data bound (and embedded for the client engine)
                const processed = await renderPage(html, projectDb, maxLimit);
                fs.writeFileSync(dest, processed);
                console.log(`Processed: ${relative}`);
            } catch (e) {
                console.error(`Error processing ${relative}:`, e.message);
                process.exitCode = 1;
            }
        } else {
            // Copy assets
            fs.copyFileSync(filepath, dest);
            console.log(`Copied: ${relative}`);
        }
    });
}

// The engine always ships as <output>/bracify.js (the CLI's own version, replacing any stale project copy) so the built pages work on file:///
async function emitEngine() {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.copyFileSync(require.resolve('@bracify/engine/lib/engine.cjs'), path.join(outputDir, 'bracify.js'));
}

build().then(emitEngine).catch((e) => {
    console.error('Build failed:', e.message);
    process.exitCode = 1;
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');

const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const TEMPLATES_SRC = path.resolve(__dirname, '../../../templates');

// Registers a project on a Studio server (manageProjects) of this process under a chosen id, the way "Open project" does
// but without its folder checks: records of folders that do not exist are needed too.
const registerProject = (server, record) => server.studioData.projects.add(record);

const tempDirs = [];
const tempDir = (prefix = 'bracify-studio-') => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tempDirs.push(d); return d; };
const removeTempDirs = async () => {
    for (const d of tempDirs.splice(0)) for (let i = 0; i < 10; i++) {
        try { fs.rmSync(d, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
};

// Every file and folder below dir with its content, to see that nothing changed
const snapshot = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap(e => {
    const full = path.join(dir, e.name), rel = path.relative(base, full);
    return e.isDirectory() ? [[rel, null], ...snapshot(full, base)] : [[rel, fs.readFileSync(full).toString('base64')]];
});

const makeSite = (dir, title = 'site') => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), `<!DOCTYPE html><html><body><h1>${title}</h1></body></html>`);
    return dir;
};

// A Studio server on the real screens, with its data in a folder of its own. pick: the answer of the folder dialog.
// desktop: false leaves the dialog out, as in a browser. templatesDir: the folder of the templates
async function startStudioServer({ desktop = true, templatesDir = TEMPLATES_SRC, dataDir = path.join(tempDir(), 'data'), log = () => { } } = {}) {
    const EngineServer = require('../../server/index.cjs');
    const server = new EngineServer(0, log, { sqlite3, manageProjects: true, dataDir, templatesDir, watch: false });
    const studio = { server, dataDir, pick: null, dialogs: [], shown: [] };
    if (desktop) {
        server.setChooseFolderHandler(async (options) => { studio.dialogs.push(options); return typeof studio.pick === 'function' ? studio.pick() : studio.pick; });
        server.setShowFolderHandler((p) => { studio.shown.push(p); });
    }
    await server.setCurrentProjectPath(STUDIO_SRC);
    studio.port = await server.start();
    studio.base = `http://127.0.0.1:${studio.port}`;
    studio.post = async (url, fields = {}, headers = {}) => {
        const r = await fetch(studio.base + url, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() });
        const to = new URL(r.headers.get('location') || '/', studio.base);
        return { status: r.status, page: to.pathname, id: to.searchParams.get('id'), notice: to.searchParams.get('notice'), error: to.searchParams.get('error'), name: to.searchParams.get('name'), template: to.searchParams.get('template') };
    };
    studio.op = (name, fields, id) => studio.post(`/_sys/studio/projects/${name}${id === undefined ? '' : `?project=${encodeURIComponent(id)}`}`, fields);
    studio.open = (folder) => { studio.pick = folder; return studio.op('open'); };
    studio.list = async () => (await server.studioData.fetch('_sys/studio/projects.json')).items;
    studio.page = async (url) => (await fetch(studio.base + url, { headers: { Connection: 'close' } })).text();
    return studio;
}

module.exports = { STUDIO_SRC, TEMPLATES_SRC, registerProject, tempDir, removeTempDirs, snapshot, makeSite, startStudioServer };

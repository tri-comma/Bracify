const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { isSkipped } = require('./watch-tree.cjs');

// The preview updates itself when a file or Studio's data changes (#132, docs/ja/studio.md "プレビューの自動更新").
// Development mode only: index.cjs creates this for `start.cjs --dev` and nothing else.
//
// The server has one version, "<random per start>.<page number>.<CSS number>". A page carries the version it was rendered
// from, open pages are told the current one, and live-reload-client.js compares the two. Nothing but the version is sent:
// no path, file name or value.

const EVENTS_PATH = '/_sys/dev/events';
const SCRIPT_PATH = '/_sys/dev/reload.js';
const CLIENT_FILE = path.join(__dirname, 'live-reload-client.js');
const QUIET_MS = 150; // saves this close together are one update ...
const MAX_WAIT_MS = 1000; // ... but no longer than this after the first one
const DATA_CHECK_MS = 1000;
const DATA_WAIT_MS = 200;
const KEEPALIVE_MS = 25000;
// A browser opens 6 connections per host over HTTP/1.1: with more than this, further pages could not load
const MAX_PER_CLIENT = 4;
const MAX_CLIENTS = 50;

const PAGE_FILES = new Set(['.html', '.htm', '.js', '.mjs', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico']);

// What a changed file (relative path) means for the open pages: 'page', 'css', or null for one they do not show
function kindOf(relPath) {
    if (isSkipped(relPath)) return null;
    const parts = relPath.toLowerCase().split(/[\\/]/);
    const name = parts.pop();
    if (parts.includes('_sys')) return parts.join('/') === '_sys/data' && /^[a-z0-9_-]+\.json$/.test(name) ? 'page' : null;
    const ext = path.extname(name);
    if (ext === '.css') return parts.some(part => part.startsWith('_')) ? 'page' : 'css'; // in _parts it is included as text
    return PAGE_FILES.has(ext) ? 'page' : null;
}

// localhost or an IP address. Any other name could be made to point here by its owner (DNS rebinding).
function isLocalHost(host) {
    const m = /^(?:\[([^\]]+)\]|([^:\[\]]+))(?::\d+)?$/.exec(host || '');
    if (!m) return false;
    if (m[1]) return net.isIPv6(m[1]);
    const name = m[2].toLowerCase();
    return name === 'localhost' || /^[a-z0-9.-]+\.localhost$/.test(name) || net.isIPv4(name);
}

// Only pages of this very server may connect. A request with neither Origin nor Sec-Fetch-Site passes: over plain http on
// a LAN, browsers send neither for the page's own requests.
function allowed(req) {
    const { host, origin } = req.headers;
    if (!isLocalHost(host)) return false;
    if (origin !== undefined) {
        try { if (new URL(origin).host !== host.toLowerCase()) return false; } catch (e) { return false; }
    }
    const site = req.headers['sec-fetch-site'];
    return site === undefined || site === 'same-origin';
}

class LiveReload {
    // hasProject(): whether pages are served; isListening(): whether the server still takes connections;
    // dataVersion(): a number that changes when another process writes the data, null when unknown
    constructor({ hasProject, isListening, dataVersion, logger }) {
        this.hasProject = hasProject;
        this.isListening = isListening;
        this.dataVersion = dataVersion;
        this.logger = logger;
        this.clients = new Set();
        this.queue = Promise.resolve();
        this.ready = false;
        this.root = null;
        this.epoch = 0;
        this.restart();
    }

    restart() {
        this.id = crypto.randomBytes(4).toString('hex');
        this.pageNo = 0;
        this.cssNo = 0;
        this.data = null;
        this.reading = null;
        this.files = new Map(); // relative path -> state of the file (stateOf)
        this.clearPending();
    }

    get version() { return `${this.id}.${this.pageNo}.${this.cssNo}`; }

    // --- Start and stop ---

    // The project is open and watched: from now on pages may connect
    async reset(root) {
        const epoch = ++this.epoch;
        this.restart();
        this.root = root;
        this.files = this.scan();
        const data = await this.readData();
        if (epoch !== this.epoch) return; // closed, or another project, meanwhile
        this.data = data;
        this.ready = true;
    }

    // Ends every connection (an open one would keep server.close() waiting) until the next reset()
    close() {
        this.epoch++;
        this.ready = false;
        this.clearPending();
        for (const res of [...this.clients]) {
            this.removeClient(res);
            res.end();
        }
    }

    // --- Changes ---

    // The watcher's report: a relative path, or null when it does not know which file
    fileChanged(relPath) {
        if (relPath === null) this.rescan = true;
        else if (kindOf(relPath)) this.pending.add(relPath.split(path.sep).join('/'));
        else return;
        const now = Date.now();
        if (!this.pendingSince) this.pendingSince = now;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.settle(), Math.max(0, Math.min(QUIET_MS, this.pendingSince + MAX_WAIT_MS - now)));
        this.timer.unref();
    }

    get hasPending() { return this.rescan || this.pending.size > 0; }

    clearPending() {
        clearTimeout(this.timer);
        this.pending = new Set();
        this.pendingSince = 0;
        this.rescan = false;
    }

    // Brings the version up to date with everything known so far; one at a time, never rejects.
    // onlyData: the regular data check, which leaves waiting files (and the data with them) to their timer.
    settle({ onlyData = false } = {}) {
        this.queue = this.queue.then(() => this.update(onlyData)).catch((e) => this.logger(`[Live] Error: ${e.message}`));
        return this.queue;
    }

    async update(onlyData) {
        if (!this.ready) return;
        const epoch = this.epoch;
        const data = await this.readData();
        if (epoch !== this.epoch || (onlyData && this.hasPending)) return;

        let page = false, css = false;
        if (data !== null) {
            page = this.data !== null && data !== this.data;
            this.data = data;
        }

        // Compared with the last known state: some systems also report a file that was only read
        const current = this.rescan ? this.scan() : new Map();
        const paths = new Set(this.rescan ? [...this.files.keys(), ...current.keys()] : []);
        for (const file of this.pending) {
            paths.add(file);
            current.set(file, this.stateOf(file));
        }
        this.clearPending();
        for (const file of paths) {
            const state = current.get(file) || null;
            if (state === (this.files.get(file) || null)) continue;
            if (state) this.files.set(file, state); else this.files.delete(file);
            if (state && kindOf(file) === 'css') css = true; else page = true; // a removed style sheet cannot be swapped
        }

        if (page) this.pageNo++;
        if (css) this.cssNo++;
        if (page || css) for (const res of this.clients) this.send(res);
    }

    // The data version, or null when it is unknown. A database locked by another process answers only after seconds: pages do
    // not wait for it, and until it answers it is not asked again (a change is noticed by a later check).
    readData() {
        if (this.reading) return this.reading;
        let timer;
        const answer = Promise.resolve().then(() => this.dataVersion()).catch(() => null);
        const reading = this.reading = Promise.race([answer, new Promise((resolve) => { timer = setTimeout(resolve, DATA_WAIT_MS, null); })]);
        answer.then(() => {
            clearTimeout(timer);
            if (this.reading === reading) this.reading = null;
        });
        return reading;
    }

    stateOf(file) {
        try {
            const stat = fs.statSync(path.join(this.root, file));
            return stat.isFile() ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : null;
        } catch (e) { return null; }
    }

    // The state of every file that pages can show
    scan() {
        const files = new Map();
        const walk = (dir) => {
            let entries = [];
            try { entries = fs.readdirSync(path.join(this.root, dir), { withFileTypes: true }); } catch (e) { /* gone or unreadable */ }
            for (const entry of entries) {
                const rel = dir ? dir + '/' + entry.name : entry.name;
                if (entry.isDirectory()) {
                    const low = rel.toLowerCase();
                    // Of _sys only the data files: uploads can be many
                    if (!isSkipped(entry.name) && (low === '_sys' || low === '_sys/data' || !low.split('/').includes('_sys'))) walk(rel);
                } else if (kindOf(rel)) {
                    const state = this.stateOf(rel);
                    if (state) files.set(rel, state);
                }
            }
        };
        walk('');
        return files;
    }

    // --- Connections ---

    register(app) {
        app.use(async (req, res, next) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') return next();
            if (req.method === 'GET' && req.path === EVENTS_PATH) return this.connect(req, res);
            if (req.method === 'GET' && req.path === SCRIPT_PATH) return this.sendScript(req, res);
            // The version a page gets is the one from before it is rendered: a file saved meanwhile is then a newer version
            if (req.path.endsWith('/') || ['', '.html', '.htm'].includes(path.extname(req.path).toLowerCase())) await this.settle();
            req.bracifyLive = this.version;
            next();
        });
    }

    // Common headers; false when the request was refused
    accept(req, res) {
        res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
        if (allowed(req)) return true;
        res.status(403).send('Forbidden');
        return false;
    }

    sendScript(req, res) {
        if (!this.accept(req, res)) return;
        res.type('text/javascript; charset=utf-8').send(fs.readFileSync(CLIENT_FILE, 'utf-8'));
    }

    async connect(req, res) {
        if (!this.accept(req, res)) return;
        await this.settle();
        if (res.destroyed) return;
        const address = req.socket.remoteAddress;
        const same = [...this.clients].filter(other => other.req.socket.remoteAddress === address).length;
        if (!this.ready || !this.isListening() || same >= MAX_PER_CLIENT || this.clients.size >= MAX_CLIENTS) {
            return res.status(503).send('Service Unavailable');
        }
        res.on('close', () => this.removeClient(res));
        res.on('error', () => { /* 'close' follows */ });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'close' });
        this.clients.add(res);
        this.send(res);
        if (this.clients.size === 1) {
            this.dataTimer = setInterval(() => this.checkData(), DATA_CHECK_MS);
            this.keepaliveTimer = setInterval(() => { for (const client of this.clients) client.write(': \n\n'); }, KEEPALIVE_MS);
            this.dataTimer.unref();
            this.keepaliveTimer.unref();
        }
    }

    send(res) { res.write(`data: ${this.version}\n\n`); }

    removeClient(res) {
        this.clients.delete(res);
        if (this.clients.size) return;
        clearInterval(this.dataTimer);
        clearInterval(this.keepaliveTimer);
        this.dataTimer = this.keepaliveTimer = null;
    }

    async checkData() {
        if (this.checking || this.hasPending) return;
        this.checking = true;
        await this.settle({ onlyData: true });
        this.checking = false;
    }

    // --- The script in the pages ---

    // Whether the answer to this request gets the script: never one to a POST (updating would send the form again)
    canTag(req) {
        return this.hasProject() && (req.method === 'GET' || req.method === 'HEAD') && isLocalHost(req.headers.host);
    }

    // sys: the page's _sys values
    addTag(document, req, sys) {
        if (!this.canTag(req)) return;
        const script = document.createElement('script');
        script.setAttribute('src', SCRIPT_PATH);
        script.setAttribute('data-bracify-live', req.bracifyLive || this.version);
        // Messages and values shown only once (#120, #121): updating the page would lose them
        if (sys && (sys.errors || sys.__flash)) script.setAttribute('data-bracify-keep', '');
        script.setAttribute('async', '');
        document.head.appendChild(script);
    }

    // The short text of an error (no 404.html / 500.html) as a page, so that it goes away once the file is fixed
    textPage(req, text) {
        if (!this.canTag(req)) return text;
        return `<!DOCTYPE html><html><head><script src="${SCRIPT_PATH}" data-bracify-live="${req.bracifyLive || this.version}" async></script></head><body>${text}</body></html>`;
    }
}

module.exports = { LiveReload, kindOf, allowed, isLocalHost };

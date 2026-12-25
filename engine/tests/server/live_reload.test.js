import { describe, test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #132: the preview updates itself when something is saved (docs/ja/studio.md "プレビューの自動更新"), and nothing of it
// exists outside `start.cjs --dev`. The database module holds one project per process: the tests run one after another.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const staticBuild = require('../../server/static-build.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const START = path.resolve(__dirname, '../../start.cjs');
const CLI = path.resolve(__dirname, '../../../cli/index.js');
const DB = path.resolve(__dirname, '../../server/db/index.cjs');

const EVENTS = '/_sys/dev/events', SCRIPT = '/_sys/dev/reload.js';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-live-'));
const servers = new Set(), children = new Set(), sockets = new Set();
let seq = 0;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (what, fn) => {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
        const value = await fn();
        if (value) return value;
        await sleep(20);
    }
    assert.fail('timeout: ' + what);
};

const write = (dir, name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
};
const page = (body, head = '') => `<!DOCTYPE html><html lang="en"><head><title>T</title>${head}</head><body>${body}</body></html>`;
const mkProject = (files = {}) => {
    const dir = path.join(tmpRoot, 'SECRETDIR' + (++seq));
    const all = {
        'index.html': page('<h1>v1</h1><p data-t-list="notes">{notes.text}</p>', '<link data-t-source="notes" href="_sys/data/notes.json"><link rel="stylesheet" href="style.css">'),
        'form.html': page('<form method="POST" action="/_sys/data/notes.json"><input name="text" required><button>Send</button></form>'),
        'delete.html': page('<form method="POST" action="/_sys/data/notes.json?_method=DELETE"><input name="id"></form>'),
        '_parts/part.html': '<p>part</p>',
        'style.css': 'h1{}',
        'i.png': PNG,
        '_sys/data/notes.json': '[{"id":"1","text":"SECRETVALUE"}]',
        ...files
    };
    for (const [name, text] of Object.entries(all)) if (text !== null) write(dir, name, text);
    return dir;
};

// options.project false: the server listens, the project is not opened yet
async function start(files, { project = true, ...options } = {}) {
    const log = [];
    const server = new EngineServer(0, (l) => log.push(l), { sqlite3, dev: true, liveReload: true, host: '127.0.0.1', ...options });
    servers.add(server);
    const port = await server.start();
    const dir = mkProject(files);
    if (project) await server.setCurrentProjectPath(dir);
    return { server, port, dir, log };
}
const stop = async ({ server }) => { servers.delete(server); await server.stop(); };

after(async () => {
    for (const socket of sockets) socket.destroy();
    for (const child of children) child.kill('SIGKILL');
    for (const server of servers) { server.server?.closeAllConnections(); await server.stop().catch(() => { }); }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// One request on a connection of its own (fetch cannot set Host)
const request = (port, url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers, agent: false }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
});
const form = (port, url, fields, headers = {}) => request(port, url, {
    method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }
});

// An open page's connection: { status, headers, raw(), versions(), ended, close() }
const open = (port, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: EVENTS, headers, agent: false }, (res) => {
        let raw = '';
        const conn = {
            status: res.statusCode, headers: res.headers, ended: false, raw: () => raw, close: () => req.destroy(),
            versions: () => [...raw.matchAll(/data: (\S+)\n\n/g)].map(m => m[1])
        };
        res.on('data', (c) => { raw += c; });
        res.on('close', () => { conn.ended = true; });
        res.on('error', () => { });
        if (res.statusCode !== 200) return resolve(conn);
        until('the first version', () => conn.versions().length).then(() => resolve(conn), reject);
    });
    req.on('error', reject);
    req.end();
});

const tagVersion = (html) => (html.match(/<script src="\/_sys\/dev\/reload\.js" data-bracify-live="([0-9a-f]{8}\.\d+\.\d+)"/) || [])[1];
const numbers = (version) => version.split('.').slice(1).join('.');

// --- Nothing of it anywhere else ---

const assertNothing = (what, html) => assert.doesNotMatch(html, /_sys\/dev|bracify-live|bracifyLive/, what);

test('no script and no address without liveReload, in production, without watching and in Studio', async () => {
    const cases = {
        'no options': { liveReload: undefined, dev: undefined },
        'dev only': { liveReload: undefined },
        'not exactly true': { liveReload: 1 },
        production: { dev: false, watch: false },
        'production, watching': { dev: false },
        'not watching': { watch: false },
        Studio: { manageProjects: true }
    };
    for (const [name, options] of Object.entries(cases)) {
        const s = await start({ '404.html': page('E404') }, options);
        assert.strictEqual(s.server.live, null, name);
        for (const url of ['/', '/form.html', '/none.html', '/404.html']) assertNothing(`${name} ${url}`, (await request(s.port, url)).text);
        for (const url of [EVENTS, SCRIPT]) {
            const res = await request(s.port, url);
            assert.strictEqual(res.status, 403, `${name} ${url}`);
            assert.strictEqual(res.text, 'Access Denied');
        }
        await stop(s);
    }
    const plain = await start({}, { liveReload: false });
    const none = await request(plain.port, '/none.html');
    assert.strictEqual(none.text, 'Not Found');
    await stop(plain);
});

// start.cjs as Studio starts it; resolves { port, child } once it is ready
const spawnStart = async (args) => {
    const env = { ...process.env, BRACIFY_HOST: '127.0.0.1' };
    for (const name of ['PORT', 'BRACIFY_DATA_DIR', 'BRACIFY_TRUST_PROXY']) delete env[name];
    const child = spawn(process.execPath, [START, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.add(child);
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const port = await until('start.cjs is ready', () => {
        assert.strictEqual(child.exitCode, null, out);
        return (out.match(/Server ready at http:\/\/[^:]+:(\d+)/) || [])[1];
    });
    return { port: Number(port), child };
};
const kill = (child) => new Promise((resolve) => { children.delete(child); child.once('exit', resolve); child.kill('SIGKILL'); });

test('start.cjs: nothing without --dev, the script and the address with it', async () => {
    const dir = mkProject();
    const production = await spawnStart([dir, '0']);
    assertNothing('production', (await request(production.port, '/')).text);
    for (const url of [EVENTS, SCRIPT]) assert.strictEqual((await request(production.port, url)).status, 403, url);
    await kill(production.child);

    const dev = await spawnStart([dir, '0', '--dev']);
    const html = (await request(dev.port, '/')).text;
    assert.ok(tagVersion(html), html);
    const conn = await open(dev.port);
    assert.deepStrictEqual(conn.versions(), [tagVersion(html)]);
    conn.close();
    await kill(dev.child);
});

test('nothing in a static export and in a CLI build', async () => {
    const dir = mkProject({ '404.html': page('E404') });
    const read = (out) => fs.readdirSync(out, { recursive: true }).map(f => path.join(out, f)).filter(f => fs.statSync(f).isFile());
    const exported = path.join(tmpRoot, 'exported'), built = path.join(tmpRoot, 'built');
    fs.mkdirSync(exported);
    await staticBuild.build({ inputDir: dir, outputDir: exported, warn: () => { }, log: () => { } });
    const cli = spawnSync(process.execPath, [CLI, dir, built], { encoding: 'utf-8', timeout: 60000 });
    assert.strictEqual(cli.status, 0, cli.stderr);
    for (const out of [exported, built]) {
        const files = read(out);
        assert.ok(files.some(f => f.endsWith('index.html')) && files.some(f => f.endsWith('404.html')), out);
        for (const file of files) assertNothing(file, fs.readFileSync(file, 'latin1'));
    }
});

// --- The script in the pages ---

test('the tag: in every page, last in <head> before the state; not in other answers', async () => {
    const s = await start({ 'broken.html': page('x', '<link data-t-source="n" href="_sys/data/broken.json" data-t-required>'), '_sys/data/broken.json': '[{' });
    const { port, dir, server } = s;
    const html = (await request(port, '/')).text;
    assert.match(html, /<script src="\/_sys\/dev\/reload\.js" data-bracify-live="[0-9a-f]{8}\.0\.0" async=""><\/script><script[^>]*id="__bracify_state__"/);
    assert.strictEqual(html.match(/bracify-live/g).length, 1);
    assert.doesNotMatch(html, /data-bracify-keep/);
    // Everything else is as without it
    server.live.canTag = () => false;
    const without = (await request(port, '/')).text;
    delete server.live.canTag;
    assert.strictEqual(html.replace(/<script src="\/_sys\/dev[^>]*><\/script>/, ''), without);

    // The short texts of errors, so that the page updates once the file is fixed
    const text = { 404: 'Not Found', 500: 'Internal Server Error' };
    for (const [url, status] of [['/none.html', 404], ['/none', 404], ['/broken.html', 500]]) {
        const res = await request(port, url);
        assert.strictEqual(res.status, status, url);
        assert.ok(tagVersion(res.text), url);
        assert.strictEqual(res.text.replace(/<[^>]*>/g, ''), text[status]);
        assert.strictEqual(res.headers['cache-control'], 'no-store');
        assert.match(res.headers['content-type'], /^text\/html/);
    }
    // ... but not where no page is shown
    for (const [url, options] of [['/none.png', {}], ['/none.css', {}], ['/none.html', { method: 'POST' }]]) {
        const res = await request(port, url, options);
        assert.strictEqual(res.status, 404, url);
        assert.strictEqual(res.text, 'Not Found', url);
    }
    for (const url of ['/style.css', '/i.png', '/bracify.js']) assertNothing(url, (await request(port, url)).text);
    assertNothing('bad request', (await request(port, '/%E0%A4%A')).text);

    // 404.html and 500.html
    write(dir, '404.html', page('E404'));
    write(dir, '500.html', page('E500'));
    for (const [url, status, mark] of [['/none.html', 404, 'E404'], ['/404.html', 404, 'E404'], ['/broken.html', 500, 'E500'], ['/500.html', 200, 'E500']]) {
        const res = await until(url, async () => { const r = await request(port, url); return r.text.includes(mark) && r; });
        assert.strictEqual(res.status, status, url);
        assert.ok(tagVersion(res.text), url);
    }

    // A page answered to a POST: updating would send the form again
    const posted = await request(port, '/form.html', { method: 'POST' });
    assertNothing('POST', posted.text);

    // Opened by a name that may not connect
    for (const host of ['my-pc:3000', 'evil.example']) {
        assertNothing(host, (await request(port, '/', { headers: { Host: host } })).text);
        assert.strictEqual((await request(port, '/none.png', { headers: { Host: host } })).text, 'Not Found');
        assertNothing(host, (await request(port, '/none.html', { headers: { Host: host } })).text);
    }
    await stop(s);
});

test('ETag: the same for GET and HEAD and answered with 304 until something changes', async () => {
    const s = await start();
    const get = await request(s.port, '/form.html'), head = await request(s.port, '/form.html', { method: 'HEAD' });
    assert.ok(get.headers.etag);
    assert.strictEqual(head.headers.etag, get.headers.etag);
    assert.strictEqual(head.headers['content-length'], get.headers['content-length']);
    const again = () => request(s.port, '/form.html', { headers: { 'If-None-Match': get.headers.etag } });
    assert.strictEqual((await again()).status, 304);
    write(s.dir, 'style.css', 'h1{color:red}');
    await until('a new version', async () => (await again()).status === 200);
    await stop(s);
});

test('values shown only once (a refused form) are marked, the next view is not', async () => {
    const s = await start();
    const refused = await form(s.port, '/_sys/data/notes.json', { text: '' }, { Referer: `http://127.0.0.1:${s.port}/form.html`, Accept: 'text/html' });
    assert.strictEqual(refused.status, 303);
    const cookie = refused.headers['set-cookie'].map(c => c.split(';')[0]).join('; ');
    const shown = await request(s.port, refused.headers.location, { headers: { Cookie: cookie } });
    assert.match(shown.text, /data-bracify-live="[^"]+" data-bracify-keep="" async/);
    assert.doesNotMatch((await request(s.port, refused.headers.location, { headers: { Cookie: cookie } })).text, /data-bracify-keep/);
    await stop(s);
});

// --- The connection ---

test('headers, refusals, and nothing about the project in any answer', async () => {
    const s = await start();
    const host = `localhost:${s.port}`;
    const conn = await open(s.port, { Host: host, Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin' });
    const script = await request(s.port, SCRIPT, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    assert.strictEqual(conn.headers['content-type'], 'text/event-stream; charset=utf-8');
    assert.strictEqual(conn.headers.connection, 'close');
    assert.strictEqual(script.status, 200);
    assert.strictEqual(script.headers['content-type'], 'text/javascript; charset=utf-8');
    for (const { headers } of [conn, script]) {
        assert.strictEqual(headers['cache-control'], 'no-store');
        assert.strictEqual(headers['x-content-type-options'], 'nosniff');
        assert.strictEqual(headers['cross-origin-resource-policy'], 'same-origin');
        assert.deepStrictEqual(Object.keys(headers).filter(h => h.startsWith('access-control')), []);
    }

    for (const url of [EVENTS, SCRIPT]) {
        for (const headers of [{ Host: 'evil.example' }, { Host: `my-pc:${s.port}` }, { Origin: 'http://evil.example' }, { Origin: 'null' },
            { Host: host, Origin: `http://localhost:${s.port + 1}` }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
            const res = await request(s.port, url, { headers });
            assert.strictEqual(res.status, 403, `${url} ${JSON.stringify(headers)}`);
            assert.strictEqual(res.text, 'Forbidden');
        }
        for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) {
            assert.ok((await request(s.port, url, { method })).status >= 400, `${method} ${url}`);
        }
    }
    for (const url of ['/_sys/dev/', '/_sys/dev', '/_sys/dev/events/x', '/_sys/dev/../data/notes.json', '/_sys/dev/live-reload.cjs']) {
        assert.strictEqual((await request(s.port, url)).status, 403, url);
    }

    write(s.dir, 'SECRETNAME.html', 'x');
    write(s.dir, '_sys/data/SECRETENTITY.json', '[{"id":"1","v":"SECRETVALUE"}]');
    await until('the update', () => conn.versions().length > 1);
    assert.match(conn.raw(), /^(data: [0-9a-f]{8}\.\d+\.\d+\n\n)+$/);
    for (const text of [conn.raw(), script.text, JSON.stringify([conn.headers, script.headers]), (await request(s.port, '/none.html')).text]) {
        assert.doesNotMatch(text, /SECRET|bracify-live-|notes/);
    }
    assert.deepStrictEqual(s.log.filter(l => l === `[Engine] GET ${EVENTS}` || l === `[Engine] GET ${SCRIPT}`), [], 'not logged');
    conn.close();
    await stop(s);
});

test('503 while the project is not ready; switching the project ends the connections', async () => {
    const s = await start({}, { project: false });
    assert.strictEqual((await open(s.port)).status, 503);
    await s.server.setCurrentProjectPath(s.dir);
    const conn = await open(s.port);
    assert.strictEqual(conn.status, 200);

    const switching = s.server.setCurrentProjectPath(mkProject());
    assert.strictEqual(s.server.live.ready, false);
    assert.strictEqual(s.server.live.clients.size, 0);
    await until('the connection ends', () => conn.ended);
    await switching;
    const next = await open(s.port);
    assert.notStrictEqual(next.versions()[0].split('.')[0], conn.versions()[0].split('.')[0]);

    await s.server.setCurrentProjectPath(null);
    assert.strictEqual((await open(s.port)).status, 503);
    assertNothing('no project', (await request(s.port, '/')).text);
    await stop(s);
});

test('four connections per client; a closed one makes room, and the timers end with the last', async () => {
    const s = await start();
    const { live } = s.server;
    const conns = [];
    for (let i = 0; i < 4; i++) conns.push(await open(s.port));
    assert.strictEqual((await open(s.port)).status, 503);
    assert.strictEqual(live.clients.size, 4);
    assert.ok(conns.every(c => !c.ended), 'the others stay');
    conns.pop().close();
    await until('room', () => live.clients.size === 3);
    conns.push(await open(s.port));
    assert.strictEqual(conns[3].status, 200);
    for (const c of conns) c.close();
    await until('all gone', () => live.clients.size === 0);
    assert.strictEqual(live.dataTimer, null);
    assert.strictEqual(live.keepaliveTimer, null);
    await stop(s);
});

test('stop() ends with pages connected, can be repeated, and the server can start again', async () => {
    const s = await start();
    const conns = [await open(s.port), await open(s.port)];
    const begin = Date.now();
    await s.server.stop();
    assert.ok(Date.now() - begin < 5000, `took ${Date.now() - begin} ms`);
    await until('the connections end', () => conns.every(c => c.ended));
    await s.server.stop();

    const port = await s.server.start();
    await s.server.setCurrentProjectPath(s.dir);
    const again = await open(port);
    assert.strictEqual(again.status, 200);
    assert.notStrictEqual(again.versions()[0].split('.')[0], conns[0].versions()[0].split('.')[0]);
    again.close();
    await stop(s);
});

// A connection that sends nothing, as browsers open in advance
const silent = async (port) => {
    const socket = net.connect(port, '127.0.0.1');
    sockets.add(socket);
    socket.on('error', () => { });
    const conn = { closed: false };
    socket.on('close', () => { conn.closed = true; });
    await new Promise((resolve) => socket.once('connect', resolve));
    return conn;
};
const inTime = async (what, promise) => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout: ' + what)), 20000); });
    try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
};

test('stop() ends with connections that never sent a request; a request being answered is not cut off', async () => {
    for (const options of [{}, { dev: false, watch: false }]) {
        const s = await start({}, options);
        const { server, port } = s;
        const idle = [await silent(port), await silent(port)];
        await until('both are accepted', () => server.unusedSockets.size === 2);
        let release, started;
        const waiting = new Promise((resolve) => { release = resolve; });
        const rendering = new Promise((resolve) => { started = resolve; });
        const real = server.renderPage;
        server.renderPage = async function (...args) { started(); await waiting; return real.apply(this, args); };
        const slow = request(port, '/');
        await rendering;

        const stopping = stop(s);
        try { await until('the silent ones end', () => idle.every(c => c.closed)); } finally { release(); }
        const res = await inTime('the answer', slow);
        assert.strictEqual(res.status, 200);
        assert.match(res.text, /SECRETVALUE[\s\S]*<\/html>/, 'complete, with its data');
        await inTime('stop()', stopping);
    }
});

test('start.cjs --dev ends on SIGTERM with a page and a silent connection open', { skip: process.platform === 'win32' && 'no SIGTERM' }, async () => {
    const { port, child } = await spawnStart([mkProject(), '0', '--dev']);
    const conn = await open(port);
    const idle = await silent(port);
    await request(port, '/'); // the silent one was accepted before this
    const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    child.kill('SIGTERM');
    assert.strictEqual(await inTime('the end of the process', exited), 0);
    children.delete(child);
    await until('both ended', () => conn.ended && idle.closed);
});

// --- What makes a new version ---

describe('versions', () => {
    // changed(expected, change): the change brings exactly this version. A marker save after it shows that nothing more comes.
    const watching = async (files, fn, options) => {
        const s = await start(files, options);
        const conn = await open(s.port);
        const seen = () => conn.versions().map(numbers);
        const changed = async (what, expected, change) => {
            const count = seen().length;
            await change();
            await until(what, () => seen().length > count);
            assert.strictEqual(seen().at(-1), expected, what);
        };
        await fn({ ...s, conn, seen, changed });
        assert.strictEqual(new Set(conn.versions().map(v => v.split('.')[0])).size, 1);
        conn.close();
        await stop(s);
    };

    test('files: one per save, style sheets apart, private files never', async () => {
        await watching({}, async ({ dir, port, seen, changed }) => {
            await changed('page', '1.0', () => write(dir, 'index.html', page('<h1>v2</h1>')));
            await changed('part', '2.0', () => write(dir, '_parts/part.html', '<p>part 2</p>'));
            await changed('CSS', '2.1', () => write(dir, 'style.css', 'h1{color:red}'));
            await changed('image', '3.1', () => write(dir, 'i.png', Buffer.concat([PNG, PNG])));
            await changed('data file', '4.1', () => write(dir, '_sys/data/notes.json', '[]'));
            await changed('five saves at once', '5.1', () => { for (let i = 0; i < 5; i++) write(dir, 'index.html', page('v'.repeat(i + 3))); });
            await changed('removed CSS', '6.1', () => fs.unlinkSync(path.join(dir, 'style.css')));
            await changed('CSS is back', '6.2', () => write(dir, 'style.css', 'h1{}'));

            write(dir, '_sys/uploads/x.png', 'x');
            write(dir, '_sys/settings.json', '{"maxLimit":5}');
            write(dir, '_sys/secrets.json', '{"a":"b"}');
            write(dir, 'readme.md', 'x');
            write(dir, 'index.html.tmp', 'x');
            const now = new Date();
            fs.utimesSync(path.join(dir, 'readme.md'), now, now);
            await changed('only the page saved after them', '7.2', () => write(dir, 'index.html', page('<h1>last</h1>')));

            // The pages get the current version
            assert.strictEqual(numbers(tagVersion((await request(port, '/')).text)), seen().at(-1));
        });
    });

    test("data: Studio's changes count, the server's own do not", async () => {
        await watching({}, async ({ dir, port, seen, changed }) => {
            // Studio's server is another process
            const studio = (code) => new Promise((resolve, reject) => {
                const script = `const db = require(process.argv[1]); db.setDriver(require('sqlite3'));
                    (async () => { const o = await db.openProject(process.argv[2]); ${code}; await o.close(); })().catch(e => { console.error(e); process.exit(1); });`;
                const child = spawn(process.execPath, ['-e', script, DB, dir], { cwd: __dirname, stdio: ['ignore', 'ignore', 'pipe'] });
                let err = '';
                child.stderr.on('data', (b) => { err += b; });
                child.on('exit', (code) => code ? reject(new Error(err)) : resolve());
            });
            // One change may show as two versions (the database, then the data file), never more
            const studioChange = async (what, code, max) => {
                const before = Number(seen().at(-1).split('.')[0]);
                await studio(code);
                await until(what, () => Number(seen().at(-1).split('.')[0]) > before);
                await request(port, '/');
                assert.ok(Number(seen().at(-1).split('.')[0]) - before <= max, `${what}: ${seen()}`);
            };
            await studioChange('update with a data file', "await o.studioSave('notes', '1', { text: 'b' })", 2);
            assert.match((await request(port, '/')).text, /<p[^>]*>b<\/p>/);
            await studioChange('create', "await o.studioSave('notes', '2', { text: 'c' })", 2);
            await studioChange('delete', "await o.studioRemove('notes', { id: '2' })", 2);
            await studioChange('without a data file', "await o.studioSave('other', '1', { a: 1 })", 1);

            // Let the reports of the data file come before counting the server's own writes: a marker save is the last of them
            const marker = async (n) => {
                const before = seen().length;
                write(dir, 'marker.html', 'm'.repeat(n));
                await until('marker ' + n, () => seen().length > before);
                return Number(seen().at(-1).split('.')[0]);
            };
            const base = await marker(1);
            const posted = await form(port, '/_sys/data/notes.json', { text: 'from the preview' }, { Accept: 'text/html' });
            assert.ok(posted.status < 400, posted.text);
            const json = { 'Content-Type': 'application/json' };
            const created = await request(port, '/_sys/data/notes.json', { method: 'POST', headers: json, body: '{"text":"n"}' });
            assert.ok(created.status < 400, created.text);
            const removed = await request(port, '/_sys/data/notes.json?id=1', { method: 'DELETE' });
            assert.ok(removed.status < 400, removed.text);
            for (let i = 0; i < 3; i++) assert.match((await request(port, '/')).text, /from the preview/);
            assert.strictEqual(await marker(2), base + 1, 'only the marker');
        });
    });

    test('a new data file is imported once, by the page view, without another version', async () => {
        await watching({ 'fresh.html': page('<p data-t-list="fresh">{fresh.a}</p>', '<link data-t-source="fresh" href="_sys/data/fresh.json">') }, async ({ dir, port, changed }) => {
            await changed('new data file', '1.0', () => write(dir, '_sys/data/fresh.json', '[{"id":"1","a":"NEWDATA"}]'));
            for (let i = 0; i < 3; i++) assert.match((await request(port, '/fresh.html')).text, /NEWDATA/);
            await changed('marker', '2.0', () => write(dir, 'marker.html', 'x'));
        });
    });
});

test('a page saved while it is being read is not kept in the cache', async () => {
    const s = await start();
    const { server, dir, port } = s;
    assert.match((await request(port, '/form.html')).text, /name="text"/);
    const real = await server.getRenderer();
    let calls = 0;
    // index.html was read, its includes are being resolved: now it is saved
    server.getRenderer = async () => ({
        processHTML: async (...args) => {
            if (++calls === 1) {
                const gen = server.templateGen;
                write(dir, 'index.html', page('<h1>saved meanwhile</h1>'));
                await until('the save is noticed', () => server.templateGen !== gen);
            }
            return real.processHTML(...args);
        }
    });
    const first = (await request(port, '/')).text;
    assert.match(first, /<h1>v1<\/h1>/);
    const conn = await open(port);
    await until('a newer version than the page shown', () => conn.versions().at(-1) !== tagVersion(first));
    assert.match((await request(port, '/')).text, /<h1>saved meanwhile<\/h1>/);
    conn.close();
    await stop(s);
});

// Runs `during` once, while the page is being rendered (after its version was taken)
const duringRender = (server, during) => {
    const real = server.renderPage;
    server.renderPage = async function (...args) {
        server.renderPage = real;
        await during();
        return real.apply(this, args);
    };
};
const pageNo = (version) => Number(version.split('.')[1]);

test('a page carries the version from before it was rendered, also the short text of an error', async () => {
    const s = await start();
    const { server, dir, port } = s;
    const saved = async (name) => {
        const before = pageNo(server.live.version);
        write(dir, name, 'x');
        await until('the save counts', async () => { await server.live.settle(); return pageNo(server.live.version) > before; });
    };
    duringRender(server, () => saved('a.html'));
    const shown = tagVersion((await request(port, '/')).text);
    assert.strictEqual(pageNo(shown), pageNo(server.live.version) - 1);

    const real = server.notFound;
    server.notFound = async function (...args) { await saved('b.html'); return real.apply(this, args); };
    const res = await request(port, '/none.html');
    assert.strictEqual(res.status, 404);
    assert.strictEqual(pageNo(tagVersion(res.text)), pageNo(server.live.version) - 1);
    await stop(s);
});

test('a page asked for right after a save already has the new version', async () => {
    const s = await start();
    const { live } = s.server;
    const fileChanged = live.fileChanged;
    // The timer of the save never runs: only the request can count it
    live.fileChanged = function (file) { fileChanged.call(this, file); clearTimeout(this.timer); };
    write(s.dir, 'index.html', page('<h1>v2</h1>'));
    await until('the save is noticed', () => live.hasPending);
    assert.strictEqual(numbers(live.version), '0.0');
    const html = (await request(s.port, '/')).text;
    assert.match(html, /<h1>v2<\/h1>/);
    assert.strictEqual(numbers(tagVersion(html)), '1.0');
    await stop(s);
});

test('the cache is dropped for a change without a name, and for a part outside _parts', async () => {
    const s = await start({ 'svg.html': page('<div data-t-include="_layouts/x.svg"></div>'), '_layouts/x.svg': '<svg id="one"></svg>' });
    const { server, dir, port } = s;
    const get = async () => (await request(port, '/svg.html')).text;
    assert.match(await get(), /id="one"/);
    assert.ok(server.templateCache.size > 0);
    server.fileChanged(null);
    assert.strictEqual(server.templateCache.size, 0);

    await get();
    const conn = await open(port);
    write(dir, '_layouts/x.svg', '<svg id="second"></svg>');
    await until('the update', () => conn.versions().length > 1);
    assert.match(await get(), /id="second"/);
    conn.close();
    await stop(s);
});

test('a folder of parts that is moved away is not shown any more', { skip: ['win32', 'darwin'].includes(process.platform) && 'the system does not report it surely' }, async () => {
    const s = await start({ 'nav.html': page('<div data-t-include="shared/nav.html"></div>'), 'shared/nav.html': '<b>NAVPART</b>' });
    assert.match((await request(s.port, '/nav.html')).text, /NAVPART/);
    const conn = await open(s.port);
    fs.renameSync(path.join(s.dir, 'shared'), s.dir + '-moved');
    await until('the update', () => conn.versions().length > 1);
    assert.doesNotMatch((await request(s.port, '/nav.html')).text, /NAVPART/);
    conn.close();
    await stop(s);
});

test('a locked database does not hold up pages without data; the change is noticed afterwards', async () => {
    const s = await start({ 'plain.html': page('<h1>plain</h1>') });
    await request(s.port, '/plain.html');
    const conn = await open(s.port);
    const other = new sqlite3.Database(path.join(s.dir, '_sys', 'data.db'));
    const run = (sql) => new Promise((resolve, reject) => other.run(sql, (e) => e ? reject(e) : resolve()));
    await run('BEGIN EXCLUSIVE');
    const begin = Date.now();
    for (let i = 0; i < 5; i++) assert.strictEqual((await request(s.port, '/plain.html')).status, 200);
    assert.ok(Date.now() - begin < 4000, `took ${Date.now() - begin} ms`); // the database waits for 5 seconds
    assert.strictEqual(conn.versions().length, 1);
    await run("INSERT INTO data_records (entity, id, value) VALUES ('x', '1', '{}')");
    await run('COMMIT');
    await new Promise((resolve) => other.close(resolve));
    await until('the change', () => conn.versions().length > 1);
    assert.strictEqual(numbers(conn.versions().at(-1)), '1.0');
    conn.close();
    await stop(s);
});

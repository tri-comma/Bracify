import { test, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { createRequire } from 'node:module';

// Issue #129: which requests the Studio server accepts (docs/ja/studio.md "Studio の操作の保護")
const require = createRequire(import.meta.url);
const H = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const EngineServer = require('../../server/index.cjs');
const sqlite3 = require('sqlite3');

let s, site;
before(async () => { s = await H.startStudioServer(); site = H.makeSite(H.tempDir()); await H.registerProject(s.server, { id: 'p', name: 'P', path: site }); });
after(async () => { await s.server.stop(); await H.removeTempDirs(); });

// fetch cannot set Host and Sec-Fetch-Site
const send = (method, path, headers = {}, body = '') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: s.port, method, path, headers: { Connection: 'close', ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
        let text = ''; res.on('data', d => text += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject); req.end(body);
});
const UPDATE = '/_sys/studio/projects/update?project=p';
const nameNow = async () => (await db.find('projects', { id: 'p' }))[0].name;

test('Host: 127.0.0.1 and localhost with the port, nothing else', async () => {
    for (const host of [`127.0.0.1:${s.port}`, `localhost:${s.port}`, `LOCALHOST:${s.port}`]) assert.strictEqual((await send('GET', '/', { Host: host })).status, 200, host);
    for (const host of [`other.example:${s.port}`, `127.0.0.1.other.example:${s.port}`, '127.0.0.1', 'localhost', `localhost:${s.port + 1}`, `127.0.0.2:${s.port}`]) {
        const page = await send('GET', '/', { Host: host });
        assert.strictEqual(page.status, 403, host);
        assert.ok(!page.text.includes('Projects'));
        assert.strictEqual((await send('POST', UPDATE, { Host: host, Origin: `http://${host}` }, 'name=changed&port=')).status, 403, host);
    }
    assert.strictEqual(await nameNow(), 'P');
});

test('POST: the page of another site or port is refused, Studio\'s own page is accepted', async () => {
    const own = `http://127.0.0.1:${s.port}`;
    const refused = [{ Origin: 'http://other.example' }, { Origin: `http://127.0.0.1:${s.port + 1}` }, { Origin: 'null' }, { Origin: own, 'Sec-Fetch-Site': 'cross-site' }, { Origin: own, 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'none' }];
    for (const h of refused) {
        assert.strictEqual((await send('POST', UPDATE, h, 'name=changed&port=')).status, 403, JSON.stringify(h));
        assert.strictEqual((await send('POST', '/_sys/server/start', h, 'id=p')).status, 403, JSON.stringify(h));
        assert.strictEqual((await send('POST', '/_sys/studio/settings?project=p', h, 'maxLimit=5')).status, 403, JSON.stringify(h));
    }
    assert.strictEqual(await nameNow(), 'P');
    assert.strictEqual(s.server.processManager.list().length, 0);
    assert.strictEqual((await send('POST', UPDATE, { Origin: own, 'Sec-Fetch-Site': 'same-origin' }, 'name=Q&port=')).status, 303);
    assert.strictEqual((await send('POST', UPDATE, {}, 'name=P&port=')).status, 303);
    assert.strictEqual(await nameNow(), 'P');
});

test('every answer forbids being put into a frame', async () => {
    for (const [method, path, headers] of [['GET', '/'], ['GET', '/common.css'], ['GET', '/bracify.js'], ['GET', '/none'], ['GET', '/', { Host: 'x' }], ['POST', '/_sys/data/a.json']]) {
        const r = await send(method, path, headers);
        assert.strictEqual(r.headers['x-frame-options'], 'DENY', path);
        assert.strictEqual(r.headers['content-security-policy'], "frame-ancestors 'none'", path);
        assert.strictEqual(r.headers['cross-origin-resource-policy'], 'same-origin', path);
    }
});

test('Data API writes and the former system API are 404, and nothing is written', async () => {
    const before = await db.find('projects', {});
    for (const [method, path] of [['POST', '/_sys/data/projects.json'], ['PUT', '/_sys/data/projects.json?id=p'], ['DELETE', '/_sys/data/projects.json?id=p'], ['POST', '/_sys/data/projects.json?_method=DELETE&id=p'], ['POST', '/_sys/data/other.json'], ['POST', '/_sys/api/open-project'], ['POST', '/_sys/api/close-project']]) {
        assert.strictEqual((await send(method, path, {}, method === 'POST' ? 'id=n&name=n' : '')).status, 404, `${method} ${path}`);
    }
    assert.deepStrictEqual(await db.find('projects', {}), before);
    assert.deepStrictEqual(await db.find('other', {}), []);
});

test('the server listens on this computer only', async () => {
    assert.strictEqual(s.server.server.address().address, '127.0.0.1');
    const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal);
    if (!lan) return;
    const reached = await new Promise((resolve) => { const c = net.connect(s.port, lan.address, () => { c.destroy(); resolve(true); }); c.on('error', () => resolve(false)); });
    assert.strictEqual(reached, false);
});

test('a project server has none of this', () => {
    assert.strictEqual(new EngineServer(0, () => { }, { sqlite3 }).host, null);
});

import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #124: the Studio project screen shows a "Protection" card fed by the SSR data source
//   _sys/studio/protection.json?project=<id>
// which reads <project>/_sys/protection.json (the local preview's data folder). A missing or invalid file gives the empty
// state "No refused sends recorded yet."; otherwise the card shows today's and the total counts per reason and the
// entities that are near their record cap (count / cap). Spec: docs/ja/studio.md, docs/ja/auth.md 「拒否した件数の確認」.
// The shape of the data source is internal: these tests look at the rendered project page and only require that the
// source resolves (no throw) for every input.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
};

let tmpRoot, studioDir, userDir, server, base;
let ready = null;
const post = (url, fields = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
});
const setup = () => ready || (ready = (async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-prot-studio-'));
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    fs.writeFileSync(path.join(studioDir, 'probe-protection.html'),
        '<html><head><link data-t-source="p" href="_sys/studio/protection.json?project={?project}"></head><body><p>x</p></body></html>');
    userDir = path.join(tmpRoot, 'user-proj');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'index.html'), '<html><body>hi</body></html>');
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
    await registerProject(server, { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });
})());
after(async () => {
    if (!ready) return;
    try { await server.stop(); } catch (e) { console.error('cleanup server.stop failed:', e.message); }
    await rmDir(tmpRoot);
});

const file = () => path.join(userDir, '_sys', 'protection.json');
const writeProtection = (content) => {
    fs.mkdirSync(path.join(userDir, '_sys'), { recursive: true });
    fs.writeFileSync(file(), typeof content === 'string' ? content : JSON.stringify(content));
};
const projectPage = async (id = 'u') => {
    const r = await fetch(`${base}/project.html?id=${id}`);
    assert.strictEqual(r.status, 200);
    return r.text();
};
const EMPTY = 'No refused sends recorded yet.';
const has = (html, n) => new RegExp(`(^|[^0-9A-Za-z.])${n}([^0-9A-Za-z]|$)`).test(html.replace(/<[^>]*>/g, ' '));

const GOOD = {
    version: 1, since: '2026-12-01T00:00:00.000Z',
    today: { date: '2026-12-11', rate: 311, honeypot: 312, tooFast: 313, token: 314, cap: 315, size: 316 },
    total: { rate: 911, honeypot: 912, tooFast: 913, token: 914, cap: 915, size: 916 },
    nearCap: { contacts_zz: { count: 850, cap: 1000, at: '2026-12-10T10:00:00.000Z' } }
};

test('#124 Studio protection data source: resolves for a missing file, a broken file and an unknown project', async (t) => {
    await setup();
    fs.rmSync(file(), { force: true });
    await t.test('missing file', async () => {
        await assert.doesNotReject(async () => { await server.studioData.fetch('_sys/studio/protection.json?project=u'); });
        assert.notStrictEqual(await server.studioData.fetch('_sys/studio/protection.json?project=u'), undefined, 'the href is recognised as a Studio source');
    });
    await t.test('invalid files', async () => {
        for (const junk of ['{ not json', '', '[]', 'null', '"x"', '{"total":"x","today":5,"nearCap":[1,2]}']) {
            writeProtection(junk);
            await assert.doesNotReject(async () => { await server.studioData.fetch('_sys/studio/protection.json?project=u'); }, JSON.stringify(junk));
        }
    });
    await t.test('unknown project and no project', async () => {
        for (const q of ['nope', '']) {
            await assert.doesNotReject(async () => { await server.studioData.fetch('_sys/studio/protection.json?project=' + q); }, q);
        }
    });
    await t.test('the source can be used as a data-t-source on a Studio page', async () => {
        writeProtection(GOOD);
        const r = await fetch(base + '/probe-protection.html?project=u');
        assert.strictEqual(r.status, 200);
        const m = (await r.text()).match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s);
        assert.ok(m, 'state embedded');
        assert.ok(JSON.parse(m[1]).data.p, 'the source returned something for a good file');
    });
    await t.test('GET over HTTP on the source stays blocked (403)', async () => {
        const r = await fetch(base + '/_sys/studio/protection.json?project=u');
        assert.strictEqual(r.status, 403);
    });
});

test('#124 Studio project page: the Protection card shows the empty state without a usable file', async (t) => {
    await setup();
    await t.test('no file', async () => {
        fs.rmSync(file(), { force: true });
        const html = await projectPage();
        assert.ok(html.includes('Protection'), 'the card is there');
        assert.ok(html.includes(EMPTY), 'empty state: ' + EMPTY);
        assert.ok(!html.includes('{protection') && !html.includes('{project.'), 'no unresolved placeholders');
    });
    for (const junk of ['{ not json', '', '[]', 'null', '"text"', '{"total":"x"}', '{"version":1,"total":{"rate":"many"},"today":"y","nearCap":"z"}']) {
        await t.test(`invalid file ${JSON.stringify(junk).slice(0, 40)}`, async () => {
            writeProtection(junk);
            const html = await projectPage();
            assert.ok(html.includes(EMPTY), 'empty state');
            assert.ok(!/NaN|undefined|\[object/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), 'no garbage in the card');
        });
    }
});

test('#124 Studio project page: the Protection card shows today, the total and the entities near the cap', async (t) => {
    await setup();
    writeProtection(GOOD);
    const html = await projectPage();
    await t.test('no empty state, a Protection card', () => {
        assert.ok(html.includes('Protection'));
        assert.ok(!html.includes(EMPTY), 'not empty');
    });
    await t.test("today's counts, every reason", () => {
        for (const n of [311, 312, 313, 314, 315, 316]) assert.ok(has(html, n), `today ${n}`);
    });
    await t.test('the total, every reason', () => {
        for (const n of [911, 912, 913, 914, 915, 916]) assert.ok(has(html, n), `total ${n}`);
    });
    await t.test('the entity near the cap with its count and cap', () => {
        assert.ok(html.includes('contacts_zz'));
        assert.ok(has(html, 850) && has(html, 1000), 'count and cap');
    });
    await t.test('the reasons are in plain words, not the internal keys', () => {
        const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]*>/g, ' ');
        for (const key of ['tooFast', 'honeypot']) assert.ok(!text.includes(key), `internal key ${key} is not shown`);
    });
    await t.test('a file without near-cap entities shows the counts only', async () => {
        writeProtection({ ...GOOD, nearCap: {} });
        const h = await projectPage();
        assert.ok(has(h, 311) && has(h, 911));
        assert.ok(!h.includes('contacts_zz'));
        assert.ok(!h.includes(EMPTY));
    });
    await t.test('several entities near the cap are listed', async () => {
        writeProtection({ ...GOOD, nearCap: { contacts_zz: { count: 850, cap: 1000, at: 'x' }, orders_yy: { count: 7700, cap: 9000, at: 'x' } } });
        const h = await projectPage();
        assert.ok(h.includes('contacts_zz') && h.includes('orders_yy'));
        assert.ok(has(h, 7700) && has(h, 9000));
    });
    await t.test('an updated file is picked up by the next page load', async () => {
        writeProtection({ ...GOOD, total: { ...GOOD.total, rate: 977 } });
        assert.ok(has(await projectPage(), 977));
    });
});

test('#124 Studio project page: a project without a path or an unknown project does not break the page', async () => {
    await setup();
    const r = await fetch(`${base}/project.html?id=nope`);
    assert.ok(r.status < 500, 'status ' + r.status);
});

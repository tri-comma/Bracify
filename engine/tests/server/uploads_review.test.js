import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #107, review fixes: what a DELETE / PUT may delete, forged file-shaped values, the Studio server (no multipart, its file route,
// its delete), the sweep of old temp files, and no file written for a public send that will be refused.

const require = createRequire(import.meta.url);
const H = require('../helpers/uploads.cjs');
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const { withUploadServer, PNG, pdf } = H;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const T = (name, value) => ({ name, value });
const F = (name, file, filename, type) => ({ name, file, filename, type });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const del = (c, entity, qs) => c.raw(`${c.base}/_sys/data/${entity}.json?${qs}&_method=DELETE`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: c.base, Accept: 'application/json' }, body: 'data-t-redirect=%2Fdone.html' });
const json = (c, method, entity, qs, body) => c.raw(`${c.base}/_sys/data/${entity}.json${qs}`, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: c.base }, body: JSON.stringify(body) });
const served = async (c, url) => { const r = await c.get(url); await r.arrayBuffer(); return r.status; };
const make = async (c, title) => {
    const r = await c.send('gallery', [T('title', title), F('photo', PNG, title + '.png', 'image/png')], { referer: '/gallery.html' });
    await r.arrayBuffer();
    return (await c.records('gallery')).find(x => x.title === title);
};

// ---------------------------------------------------------------------------------------------
// B1: a DELETE that removes nothing deletes no file
// ---------------------------------------------------------------------------------------------
test('#107 delete: a filter that matches in find but not in remove (*, empty, {x}) removes no record and no file', async (t) => {
    await withUploadServer({}, async (c) => {
        for (const n of ['a', 'b', 'c', 'd']) await make(c, n);
        const files = c.ls();
        assert.strictEqual(files.length, 8);
        for (const qs of ['title=*', 'title=', 'title=%7Bx%7D']) {
            await t.test(qs, async () => {
                const r = await del(c, 'gallery', qs);
                await r.arrayBuffer();
                const left = await c.records('gallery');
                const names = left.map(x => x.title).sort();
                // whatever the database removed, a file stays exactly as long as a record refers to it
                for (const rec of left) assert.strictEqual(await served(c, rec.photo.url), 200, `${qs}: ${rec.title} keeps its file`);
                assert.strictEqual(c.ls().length, left.length * 2, `${qs}: ${names.join(',')} / ${c.ls().length} files`);
            });
        }
    });
});

// ---------------------------------------------------------------------------------------------
// B2: a file-shaped value planted in another field is never a reference
// ---------------------------------------------------------------------------------------------
test('#107 forged file-shaped values in other fields never make another record\'s file deletable', async (t) => {
    await withUploadServer({}, async (c) => {
        const a = await make(c, 'victim');
        const url = a.photo.url;
        accepted(await json(c, 'POST', 'gallery', '', { title: 'forgeJ', extra: { url, name: 'x' } }));
        accepted(await c.sendForm('gallery', { title: 'forgeF', 'extra[url]': url, 'extra[name]': 'x' }));
        const forged = await c.records('gallery');
        assert.ok(forged.find(x => x.title === 'forgeJ').extra && forged.find(x => x.title === 'forgeF').extra, 'the planted values were saved as plain data');
        await t.test('DELETE of the forging records', async () => {
            for (const title of ['forgeJ', 'forgeF']) { const r = await del(c, 'gallery', `title=${title}`); await r.arrayBuffer(); }
            assert.strictEqual(await served(c, url), 200);
        });
        await t.test('PUT that replaces a file of a forging record', async () => {
            accepted(await json(c, 'POST', 'gallery', '', { title: 'forgeP', extra: { url, name: 'x' } }));
            const f = (await c.records('gallery')).find(x => x.title === 'forgeP');
            const r = await c.send('gallery', [T('id', f.id), F('photo', PNG, 'n.png', 'image/png')], { qs: '?_method=PUT', referer: '/gallery-edit.html' });
            await r.arrayBuffer();
            assert.strictEqual(await served(c, url), 200, 'the victim file stays');
            const r2 = await del(c, 'gallery', `id=${f.id}`); await r2.arrayBuffer();
            assert.strictEqual(await served(c, url), 200);
        });
        await t.test('a record of this entity pointing at a file of another entity or field deletes nothing', async () => {
            const other = await c.send('books', [T('title', 'B'), F('cover', PNG, 'c.png', 'image/png'), T('data-t-redirect', '/done.html')], { referer: '/books.html' });
            await other.arrayBuffer();
            const book = (await c.records('books'))[0];
            await db.save('gallery', 'sneaky', { title: 'sneaky', photo: book.cover });
            const r = await del(c, 'gallery', 'id=sneaky'); await r.arrayBuffer();
            assert.strictEqual(await served(c, book.cover.url), 200, 'metadata says books/cover, not gallery/photo');
        });
        await t.test('a file two records share stays while one of them still has it', async () => {
            await db.save('gallery', 'twin1', { title: 'twin1', photo: a.photo });
            const r = await del(c, 'gallery', 'id=twin1'); await r.arrayBuffer();
            assert.strictEqual(await served(c, url), 200);
        });
    });
});

const DOCS = '<!DOCTYPE html><html lang="en"><body><form method="POST" action="/_sys/data/docs.json" enctype="multipart/form-data"><input name="title"><input type="file" name="docs.cover"></form></body></html>';
const accepted = (r) => assert.ok(r.status >= 200 && r.status < 400 && !/[?&]error=/.test(r.headers.get('location') || ''), `status ${r.status} ${r.headers.get('location')}`);

test('#107 the bracket and nested forms of a dotted file field are caught (urlencoded refused, JSON dropped)', async (t) => {
    await withUploadServer({ files: { 'docs.html': DOCS } }, async (c) => {
        await t.test('urlencoded docs[cover] is refused as a file sent without enctype', async () => {
            for (const fields of [{ title: 'x', 'docs[cover]': 'a.png' }, { title: 'x', 'docs.cover': 'a.png' }]) {
                const r = await c.sendForm('docs', fields);
                const body = await r.json();
                assert.strictEqual(r.status, 400);
                assert.match(body.error, /enctype="multipart\/form-data"/);
            }
            assert.deepStrictEqual(await c.records('docs'), []);
        });
        await t.test('JSON {docs:{cover}} is dropped, the rest is saved', async () => {
            accepted(await json(c, 'POST', 'docs', '', { title: 'j', docs: { cover: { url: '/_sys/files/' + 'A'.repeat(22), name: 'n' }, other: 'kept' } }));
            const [rec] = await c.records('docs');
            assert.ok(!rec.docs.cover, JSON.stringify(rec));
            assert.strictEqual(rec.docs.other, 'kept');
        });
        await t.test('a multipart text part docs[cover] is not a value either', async () => {
            const r = await c.send('docs', [T('title', 'm'), T('docs[cover]', 'text')], { referer: '/docs.html' });
            await r.arrayBuffer();
            for (const rec of await c.records('docs')) assert.ok(!(rec.docs && rec.docs.cover), JSON.stringify(rec));
        });
    });
});

// ---------------------------------------------------------------------------------------------
// B3 / B4: the Studio server
// ---------------------------------------------------------------------------------------------
const ID1 = 'AAAAAAAAAAAAAAAAAAAAAA', ID2 = 'BBBBBBBBBBBBBBBBBBBBBB', ID3 = 'CCCCCCCCCCCCCCCCCCCCCC';
test('#107 the Studio server answers 404 to a multipart Data API send (#129), also without a project', async () => {
    for (const withProject of [false, true]) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-studio415-'));
        const logs = [];
        const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, manageProjects: true });
        try {
            await server.start();
            if (withProject) await server.setCurrentProjectPath(dir);
            const base = `http://127.0.0.1:${server.port}`;
            const r = await fetch(`${base}/_sys/data/projects.json`, { method: 'POST', body: H.formData([T('a', 'b'), F('f', Buffer.alloc(300000, 1), 'x.png', 'image/png')]), headers: { Origin: base, Accept: 'application/json', Connection: 'close' } });
            await r.arrayBuffer();
            assert.strictEqual(r.status, 404, `project: ${withProject}`);
            assert.ok(!fs.existsSync(path.join(dir, '_sys', 'uploads')), 'nothing written');
        } finally { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
    }
});

const copyDir = (src, dest) => { fs.mkdirSync(dest, { recursive: true }); for (const e of fs.readdirSync(src, { withFileTypes: true })) { const s = path.join(src, e.name), d = path.join(dest, e.name); if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d); } };
const STUDIO_DOCS = '<html lang="en"><body><form method="POST" action="/_sys/data/docs.json" enctype="multipart/form-data"><input name="title"><input type="file" name="cover"></form></body></html>';
async function withStudio(fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-studio2-'));
    const studioDir = path.join(tmp, 'studio'); copyDir(STUDIO_SRC, studioDir); fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    const userDir = path.join(tmp, 'user'); fs.mkdirSync(path.join(userDir, '_sys', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(userDir, 'docs.html'), STUDIO_DOCS);
    const up = path.join(userDir, '_sys', 'uploads');
    const put = (id, access, field = 'cover', content = PNG, type = 'image/png', name = 'n.png') => {
        fs.writeFileSync(path.join(up, id), content);
        fs.writeFileSync(path.join(up, id + '.json'), JSON.stringify({ version: 1, name, type, size: content.length, access, entity: 'docs', field, createdAt: new Date().toISOString() }));
    };
    put(ID1, 'admin', 'cover', pdf('x'), 'application/pdf', '見積.pdf'); put(ID2, 'public'); put(ID3, 'public');
    const dbm = await db.openProject(userDir);
    await dbm.save('docs', 'r1', { id: 'r1', title: 'one', cover: { url: '/_sys/files/' + ID2, name: 'n.png', size: 1, type: 'image/png' }, extra: { url: '/_sys/files/' + ID3 } });
    await dbm.save('docs', 'r2', { id: 'r2', title: 'two', cover: { url: '/_sys/files/' + ID1, name: '見積.pdf', size: 1, type: 'application/pdf' } });
    await dbm.close();
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start(); await server.setCurrentProjectPath(studioDir);
    const base = `http://127.0.0.1:${server.port}`;
    const form = (u, fields = {}) => fetch(base + u, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
    await registerProject(server, { id: 'u', name: 'U', path: userDir, port: '0', status: 'stopped' });
    try { await fn({ base, form, userDir, up }); } finally { await server.stop(); for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await sleep(200); } } }
}

test('#107 Studio file route: the project\'s files, admin-only ones too; 404 for a bad id, an unknown project or a missing file', async () => {
    await withStudio(async ({ base }) => {
        const get = async (u) => { const r = await fetch(base + u, { headers: { Connection: 'close' } }); const b = Buffer.from(await r.arrayBuffer()); return { r, b }; };
        const ok = await get(`/_sys/studio/files/${ID1}?project=u`);
        assert.strictEqual(ok.r.status, 200, 'an admin-only file is served to the owner');
        assert.match(ok.r.headers.get('content-type'), /^application\/octet-stream/);
        assert.match(ok.r.headers.get('content-disposition'), /^attachment; filename="[^"\\\r\n]*"; filename\*=UTF-8''%E8%A6%8B%E7%A9%8D\.pdf$/);
        assert.strictEqual(ok.r.headers.get('x-content-type-options'), 'nosniff');
        assert.strictEqual(ok.r.headers.get('content-security-policy'), "default-src 'none'; sandbox; frame-ancestors 'none'");
        const img = await get(`/_sys/studio/files/${ID2}?project=u`);
        assert.strictEqual(img.r.status, 200);
        assert.match(img.r.headers.get('content-type'), /^image\/png/);
        assert.deepStrictEqual(img.b, PNG);
        for (const u of [`/_sys/studio/files/short?project=u`, `/_sys/studio/files/${ID1}?project=nope`, `/_sys/studio/files/${ID1}`, `/_sys/studio/files/${'Z'.repeat(22)}?project=u`, `/_sys/studio/files/..%2F..%2Fx?project=u`]) {
            assert.strictEqual((await get(u)).r.status, 404, u);
        }
    });
});

test('#107 Studio Data: the file link goes to the Studio file route, and deleting a record deletes its own files only', async () => {
    await withStudio(async ({ base, form, up }) => {
        const html = await (await fetch(`${base}/data/entity.html?project=u&entity=docs`)).text();
        assert.ok(html.includes(`/_sys/studio/files/${ID2}?project=u`), 'the link of r1');
        assert.ok(html.includes(`/_sys/studio/files/${ID1}?project=u`), 'the link of r2');
        const r = await form('/_sys/studio/records/delete?project=u&entity=docs&id=r1', { 'data-t-redirect': '/data/entity.html?project=u&entity=docs' });
        assert.strictEqual(r.status, 303);
        assert.ok(!/error=/.test(r.headers.get('location')), r.headers.get('location'));
        assert.ok(!fs.existsSync(path.join(up, ID2)) && !fs.existsSync(path.join(up, ID2 + '.json')), 'its file is gone');
        assert.ok(fs.existsSync(path.join(up, ID3)), 'a value in an undeclared field is not a reference');
        assert.ok(fs.existsSync(path.join(up, ID1)), 'the other record keeps its file');
    });
});

// ---------------------------------------------------------------------------------------------
// B5: old temp files
// ---------------------------------------------------------------------------------------------
test('#107 server start removes .tmp-* files older than an hour, and only those', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-uploads-sweep-'));
    const up = path.join(dir, '_sys', 'uploads');
    fs.mkdirSync(up, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>x</body></html>');
    const old = Date.now() / 1000 - 7200;
    for (const n of ['.tmp-old', ID1, ID1 + '.json']) fs.writeFileSync(path.join(up, n), 'x');
    fs.writeFileSync(path.join(up, '.tmp-fresh'), 'x');
    for (const n of ['.tmp-old', ID1, ID1 + '.json']) fs.utimesSync(path.join(up, n), old, old);
    const server = new EngineServer(0, () => { }, { sqlite3, dev: true });
    try {
        await server.start();
        await server.setCurrentProjectPath(dir);
        assert.deepStrictEqual(fs.readdirSync(up).sort(), ['.tmp-fresh', ID1, ID1 + '.json'].sort());
    } finally { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------
// B6: no file is written for a public send that will be refused
// ---------------------------------------------------------------------------------------------
test('#107 #124: a public multipart send the limit or the cap will refuse writes no file to disk', async (t) => {
    const spy = () => {
        const orig = fs.createWriteStream, written = [];
        fs.createWriteStream = function (p, ...rest) { if (/[\\/]uploads[\\/]\.tmp-/.test(String(p))) written.push(String(p)); return orig.call(this, p, ...rest); };
        return { written, restore: () => { fs.createWriteStream = orig; } };
    };
    for (const [label, settings] of [['send limit', { publicPerMinute: 1 }], ['record cap', { publicMaxRecords: 1 }]]) {
        await t.test(label, async () => {
            await withUploadServer({ settings }, async (c) => {
                const ts = await c.tokenFor('/apply.html');
                const send = (n) => c.send('applications', [T('name', n), T('data-t-ts', ts), T('data-t-redirect', '/done.html'), F('resume', H.bigPdf(400000), 'a.pdf', 'application/pdf')], { referer: '/apply.html' });
                const first = await send('One'); await first.arrayBuffer();
                assert.ok(first.status < 400);
                const s = spy();
                try {
                    const second = await send('Two');
                    const body = await second.json();
                    assert.ok(second.status === 429, `${second.status} ${JSON.stringify(body)}`);
                    assert.deepStrictEqual(s.written, [], 'no temp file was created for the refused send');
                    assert.strictEqual((await c.records('applications')).length, 1);
                } finally { s.restore(); }
                // and a send that is allowed still writes (the spy would see it)
            });
        });
    }
    await t.test('the spy does see an allowed send', async () => {
        await withUploadServer({}, async (c) => {
            const ts = await c.tokenFor('/apply.html');
            const s = spy();
            try {
                const r = await c.send('applications', [T('name', 'One'), T('data-t-ts', ts), T('data-t-redirect', '/done.html'), F('resume', pdf(), 'a.pdf', 'application/pdf')], { referer: '/apply.html' });
                await r.arrayBuffer();
                assert.ok(s.written.length >= 1);
            } finally { s.restore(); }
        });
    });
});

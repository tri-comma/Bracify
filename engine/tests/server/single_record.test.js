// One-record data: a data file with one object written without an id (#149).
// Spec: docs/ja/data-api.md ("1 件だけのデータ", "2 件に分かれたデータの直し方", "データのファイル"), docs/ja/local-mode.md.
import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const BaseAdapter = require('../../server/db/drivers/base.cjs');
const scanner = require('../../server/schema-scanner.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const { csr } = require('../core/helpers.cjs');
const { fetchToken } = require('../helpers/protection.cjs');
const { PASSWORD, HASH, PNG, pdf, formData } = require('../helpers/uploads.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');
const cliPath = path.resolve(__dirname, '../../../cli/index.js');

db.setDriver(sqlite3);
delete process.env.BRACIFY_ADMIN_PASSWORD;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmpRoots = [];
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-single-')); tmpRoots.push(d); return d; };
after(async () => {
    for (const d of tmpRoots) {
        for (let i = 0; i < 10; i++) { try { fs.rmSync(d, { recursive: true, force: true }); break; } catch { await sleep(300); } }
    }
});

// ---------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------
const html = (head, body) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>t</title>${head}</head><body>${body}</body></html>`;
const source = (qs = '') => `<link data-t-source="site" href="/_sys/data/site.json${qs}">`;
const INDEX = html(source(), '<p id="t">[{site.title}]</p>');
const DETAIL = html(source('?id={?id}&_limit=1'), '<p id="t">[{site.title}]</p>');
const LIST = (qs) => html(source(qs), '<ul><li data-t-list="site">{site.title}</li></ul><b>{site._total}</b>');
const EDIT = html(source('?id={?id}&_limit=1'), `<form data-t-scope="site" method="POST" action="/_sys/data/site.json?_method=PUT">
<input type="hidden" name="id"><input name="title"><input name="tel"></form>`);

const siteFile = (dir) => path.join(dir, '_sys', 'data', 'site.json');
let tick = 0;
// data: JSON text, or a value
const writeSite = (dir, data) => {
    fs.mkdirSync(path.dirname(siteFile(dir)), { recursive: true });
    fs.writeFileSync(siteFile(dir), typeof data === 'string' ? data : JSON.stringify(data));
    const t = new Date(Date.now() + (++tick) * 2000); // the mtime always moves
    fs.utimesSync(siteFile(dir), t, t);
};
// The created / updated times (#122) have their own tests: left out of what is compared here
const noTimes = ({ _created_at, _updated_at, ...rest }) => rest;
const readSite = (dir) => { const v = JSON.parse(fs.readFileSync(siteFile(dir), 'utf8')); return Array.isArray(v) ? v.map(noTimes) : noTimes(v); };
const writeFiles = (dir, files) => {
    for (const [rel, c] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), c);
    }
};
// site: the data file (undefined: none)
const makeProject = (site, files = {}) => {
    const dir = mkTmp();
    writeFiles(dir, { 'index.html': INDEX, 'detail.html': DETAIL, ...files });
    if (site !== undefined) writeSite(dir, site);
    return dir;
};
// The project's database as Studio opens it
const studio = async (dir, fn) => {
    const m = await db.openProject(dir);
    try { return await fn(m); } finally { await m.close(); }
};
// [id, value] as stored in data.db
const stored = (dir) => studio(dir, async (m) => (await m.projectDB._all("SELECT id, value FROM data_records WHERE entity = 'site' ORDER BY rowid")).map(r => { const v = JSON.parse(r.value); return [r.id, Array.isArray(v) ? v : noTimes(v)]; }));

const docOf = (text) => new JSDOM(text).window.document;
const titleOf = (text) => docOf(text).querySelector('#t').textContent;

// Serves the project with a real server. opts: { prod, password }
async function serve(dir, fn, { prod = false, password = false } = {}) {
    if (password) writeFiles(dir, { '_sys/settings.json': JSON.stringify({ version: 1, publicPerMinute: 100000, publicPerDay: 100000, adminPasswordHash: HASH }) });
    const server = new EngineServer(0, () => { }, { sqlite3, dev: !prod, publicMinMs: 0 });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    let cookie = null;
    const call = (url, o = {}) => fetch(base + url, { redirect: 'manual', ...o, headers: { Connection: 'close', Origin: base, Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(o.headers || {}) } });
    const form = (url, fields) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
    const api = (qs = '') => `/_sys/data/site.json${qs}`;
    try {
        await fn({
            dir, base, call, form,
            put: async (fields, qs = '') => (await form(api('?_method=PUT' + qs), fields)).status,
            putJson: async (data) => (await call(api(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).status,
            post: async (fields) => (await form(api(), fields)).status,
            del: async (qs = '') => (await form(api('?_method=DELETE' + qs), {})).status,
            page: async (p) => (await call(p)).text(),
            title: async (p = '/') => titleOf(await (await call(p)).text()),
            rows: async () => (await db.find('site', {})).map(noTimes),
            login: async () => {
                const r = await form('/_sys/auth/login', { password: PASSWORD });
                const c = r.headers.getSetCookie().find(x => x.startsWith('bracify_session='));
                assert.ok(c, 'logged in');
                cookie = c.split(';')[0];
            }
        });
    } finally {
        await server.stop();
    }
}
const withSite = (site, fn, opts = {}) => serve(makeProject(site, opts.files), fn, opts);

// The only record is __default__ with these values
const assertOne = async (t, values, msg) => assert.deepStrictEqual(await t.rows(), [{ ...values, id: '__default__' }], msg);
const byId = async (t) => Object.fromEntries((await t.rows()).map(({ id, ...rest }) => [id, rest]));

// ---------------------------------------------------------------------------------------------
// PUT
// ---------------------------------------------------------------------------------------------
test('#149 the issue: a PUT with id=1 updates {"title":"旧"} and the page shows it; the file is not written', async () => {
    await withSite('{"title":"旧"}', async (t) => {
        assert.strictEqual(await t.title(), '[旧]');
        assert.strictEqual(await t.put({ id: '1', title: '編集' }), 302);
        assert.strictEqual(await t.title(), '[編集]');
        await assertOne(t, { title: '編集' });
        assert.strictEqual(fs.readFileSync(siteFile(t.dir), 'utf8'), '{"title":"旧"}');
        const st = await studio(t.dir, m => m.seedState('site'));
        assert.deepStrictEqual([st.dataChanged, st.conflict], [true, false]);
    });
});

test('#149 PUT: no id, an empty id, any id in the body and the query, __default__, JSON; the rest is kept and the sent id is not stored', async () => {
    const sends = {
        'no id': (t) => t.put({ title: 'N' }),
        'empty id': (t) => t.put({ id: '', title: 'N' }),
        'query id': (t) => t.put({ title: 'N' }, '&id=sent1'),
        'empty query id': (t) => t.put({ title: 'N' }, '&id='),
        'different ids in the body and the query': (t) => t.put({ id: 'sent1', title: 'N' }, '&id=sent2'),
        '__default__': (t) => t.put({ id: '__default__', title: 'N' }),
        'JSON without an id': (t) => t.putJson({ title: 'N' }),
        'JSON with an id': (t) => t.putJson({ id: 'sent1', title: 'N' }),
        'JSON with a number id': (t) => t.putJson({ id: 5551, title: 'N' })
    };
    for (const [name, send] of Object.entries(sends)) {
        await withSite({ title: '旧', tel: '03' }, async (t) => {
            assert.strictEqual(await send(t), 302, name);
            await assertOne(t, { title: 'N', tel: '03' }, name);
            assert.ok(!/sent\d|5551/.test(JSON.stringify(await stored(t.dir))), `${name}: the sent id is stored nowhere`);
        });
    }
});

test('#149 PUT with an empty JSON object is accepted and changes no value', async () => {
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.putJson({}), 302);
        await assertOne(t, { title: '旧' });
    });
});

test('#149 collecting with PUT over one sample object: the sends overwrite each other, unsent fields keep the previous values', async () => {
    await withSite({ title: '見本' }, async (t) => {
        assert.strictEqual(await t.put({ id: 'alice', title: 'alice', tel: '111' }), 302);
        assert.strictEqual(await t.put({ id: 'bob', title: 'bob' }), 302);
        await assertOne(t, { title: 'bob', tel: '111' });
    });
});

test('#149 collecting with PUT is unchanged for {}, arrays, an object with an id and two or more records', async () => {
    const collect = async (t, name) => {
        assert.strictEqual(await t.put({ id: 'alice', title: 'alice', tel: '111' }), 302, name);
        assert.strictEqual(await t.put({ id: 'bob', title: 'bob' }), 302, name);
        const all = await byId(t);
        assert.deepStrictEqual([all.alice, all.bob], [{ title: 'alice', tel: '111' }, { title: 'bob' }], name);
        return all;
    };
    const seeds = { '{}': 1, '[]': 0, '[{"id":"x","title":"見本"}]': 1, '[{"title":"見本"}]': 1, '{"id":"main","title":"見本"}': 1, '[{"id":"x","title":"1"},{"id":"y","title":"2"}]': 2 };
    for (const [seed, count] of Object.entries(seeds)) {
        await withSite(seed, async (t) => {
            assert.strictEqual(Object.keys(await collect(t, seed)).length, count + 2, seed);
        });
    }
    // {} whose file is gone or broken later: decided by the record, which has no field
    for (const [name, change] of [['gone', (d) => fs.unlinkSync(siteFile(d))], ['broken', (d) => writeSite(d, '{ broken')]]) {
        await withSite('{}', async (t) => {
            await t.rows();
            change(t.dir);
            await collect(t, `{} then ${name}`);
        });
    }
    // two records, one of them __default__
    await withSite({ title: '見本' }, async (t) => {
        await t.post({ id: 'x', title: 'X' });
        assert.deepStrictEqual((await collect(t, 'two')).__default__, { title: '見本' });
    });
});

test('#149 an entity routed to another database is not one-record data', async () => {
    const dir = makeProject({ title: '見本' });
    await studio(dir, m => m.projectDB.saveConfig('db', [{ target_entity: 'site', engine: 'sqlite', option: { storage: path.join(dir, 'other.db') } }]));
    await serve(dir, async (t) => {
        assert.strictEqual(await t.put({ id: '__default__', title: 'D' }), 302);
        assert.strictEqual(await db.singleId('site'), null);
        assert.strictEqual(await t.put({ title: 'x' }), 400, 'an id is required');
        await t.put({ id: 'alice', title: 'alice' });
        await t.put({ id: 'bob', title: 'bob' });
        assert.deepStrictEqual(await byId(t), { __default__: { title: 'D' }, alice: { title: 'alice' }, bob: { title: 'bob' } });
    });
});

test('#149 the base adapter has no one-record data', async () => {
    assert.strictEqual(await new BaseAdapter().singleId('site'), null);
});

test('#149 starting from {}: the first PUT needs __default__ (or Studio); after that it is one-record data', async () => {
    await withSite('{}', async (t) => {
        assert.strictEqual(await t.put({ title: 'x' }), 400);
        assert.strictEqual(await t.put({ id: '1', title: 'x' }), 302);
        assert.strictEqual((await t.rows()).length, 2, 'cannot be told from the first record of a collection');
    });
    // the record has a field while the file still says {}
    await withSite('{}', async (t) => {
        assert.strictEqual(await t.put({ id: '__default__', title: 'A' }), 302);
        assert.strictEqual(await t.put({ id: '1', title: 'B' }), 302);
        await assertOne(t, { title: 'B' });
        assert.strictEqual(await t.put({ title: 'C' }), 302);
        await assertOne(t, { title: 'C' });
        assert.deepStrictEqual(readSite(t.dir), {});
    });
    await withSite('{}', async (t) => {
        await t.rows();
        const r = await studio(t.dir, m => m.studioSave('site', '__default__', { title: 'E' }));
        assert.strictEqual(r.written, true);
        assert.deepStrictEqual(readSite(t.dir), { title: 'E' });
        assert.strictEqual(await t.put({ id: '1', title: 'F' }), 302);
        await assertOne(t, { title: 'F' });
        await studio(t.dir, m => m.writeSeedFile('site'));
        assert.deepStrictEqual(readSite(t.dir), { title: 'F' });
        assert.strictEqual(await t.put({ title: 'G' }), 302);
        await assertOne(t, { title: 'G' });
    });
    await withSite({ title: '' }, async (t) => {
        assert.strictEqual(await t.put({ id: '1', title: 'A' }), 302);
        await assertOne(t, { title: 'A' });
    });
});

test('#149 emptying: an empty text stays one-record data; a lone number that is emptied does not, until __default__ is sent', async () => {
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.put({ title: '' }), 302);
        await assertOne(t, { title: '' });
        assert.strictEqual(await t.put({ id: '1', title: 'A' }), 302);
        await assertOne(t, { title: 'A' });
    });
    const files = { 'edit.html': html('', '<form method="POST" action="/_sys/data/site.json?_method=PUT"><input type="number" name="count"></form>') };
    await withSite({ count: 3 }, async (t) => {
        assert.strictEqual(await t.put({ count: '' }), 302);
        await assertOne(t, {});
        assert.strictEqual(await t.put({ count: '4' }), 400);
        assert.strictEqual(await t.put({ id: '__default__', count: '4' }), 302);
        assert.strictEqual(await t.put({ count: '5' }), 302);
        await assertOne(t, { count: 5 });
    }, { files });
});

// ---------------------------------------------------------------------------------------------
// What is not one-record data
// ---------------------------------------------------------------------------------------------
test('#149 one record with an id is matched by its id, for reading and writing', async () => {
    await withSite({ id: 's3cret', title: '秘密' }, async (t) => {
        assert.strictEqual(await t.title('/detail.html?id=zz'), '[]');
        assert.strictEqual(await t.title('/detail.html'), '[]');
        assert.strictEqual(await t.title('/detail.html?id=s3cret'), '[秘密]');
        assert.strictEqual(await t.put({ title: 'x' }), 400);
        assert.strictEqual(await t.put({ id: 'zz', title: 'x' }), 302);
        assert.deepStrictEqual(await byId(t), { s3cret: { title: '秘密' }, zz: { title: 'x' } });
    });
    // in production, for an anonymous visitor with a public PUT form
    const files = { 'pub.html': html('', '<form method="POST" action="/_sys/data/site.json?_method=PUT" data-t-access="public"><input name="id"><input name="title"></form>') };
    await withSite({ id: 's3cret', title: '秘密' }, async (t) => {
        const ts = { 'data-t-ts': await fetchToken(t.base, '/pub.html') };
        assert.strictEqual(await t.title('/detail.html?id=zz'), '[]');
        assert.strictEqual(await t.put({ title: 'x', ...ts }), 400);
        assert.strictEqual(await t.put({ id: 'zz', title: 'x', ...ts }), 302);
        assert.deepStrictEqual((await byId(t)).s3cret, { title: '秘密' });
    }, { prod: true, password: true, files });
});

test('#149 an empty or null id in the file counts as no id', async () => {
    for (const id of ['', null]) {
        await withSite({ id, title: 'S' }, async (t) => {
            assert.strictEqual(await t.put({ id: '1', title: 'A' }), 302);
            await assertOne(t, { title: 'A' });
        });
    }
});

test('#149 a single received record with another id is never overwritten; no record at all works as before', async () => {
    await withSite({ title: '見本' }, async (t) => {
        await t.post({ id: 'b', title: 'B' });
        assert.strictEqual(await t.del('&id=__default__'), 302);
        assert.strictEqual(await t.put({ title: 'x' }), 400);
        assert.strictEqual(await t.put({ id: 'c', title: 'C' }), 302);
        assert.deepStrictEqual(await byId(t), { b: { title: 'B' }, c: { title: 'C' } });
    });
    await withSite({ title: '見本' }, async (t) => {
        await t.del('&id=__default__');
        assert.strictEqual(await t.put({ title: 'x' }), 400);
        assert.strictEqual(await t.put({ id: 'c', title: 'C' }), 302);
        assert.deepStrictEqual(await byId(t), { c: { title: 'C' } });
    });
});

// ---------------------------------------------------------------------------------------------
// The file changes under the data
// ---------------------------------------------------------------------------------------------
test('#149 a file that is gone, broken or a scalar: the one record is still updated', async () => {
    const changes = { gone: (d) => fs.unlinkSync(siteFile(d)), broken: (d) => writeSite(d, '{ broken'), scalar: (d) => writeSite(d, '5') };
    for (const [name, change] of Object.entries(changes)) {
        await withSite({ title: '旧' }, async (t) => {
            await t.rows();
            change(t.dir);
            assert.strictEqual(await t.put({ id: '1', title: 'A' }), 302, name);
            assert.strictEqual(await t.put({ title: 'B' }), 302, name);
            await assertOne(t, { title: 'B' }, name);
        });
    }
});

test('#149 a file rewritten as an array is a list, in step or not', async () => {
    await withSite({ title: '旧' }, async (t) => {
        await t.rows();
        writeSite(t.dir, [{ id: 'x', title: 'X' }]);
        assert.strictEqual(await t.put({ title: 'n' }), 400);
        await t.put({ id: '1', title: 'A' });
        assert.deepStrictEqual(await byId(t), { x: { title: 'X' }, 1: { title: 'A' } });
    });
    // the data has form changes: they disagree, and the record is still __default__
    for (const list of ['[]', '[{"id":"x","title":"X"}]']) {
        await withSite({ title: '旧' }, async (t) => {
            await t.put({ id: '__default__', title: 'E' });
            writeSite(t.dir, list);
            assert.strictEqual(await t.put({ title: 'n' }), 400, list);
            assert.strictEqual(await t.put({ id: '2', title: 'F' }), 302, list);
            assert.deepStrictEqual(await byId(t), { __default__: { title: 'E' }, 2: { title: 'F' } }, list);
        });
    }
});

test('#149 an id added to the object while in step: the file is taken in first, so a PUT without an id is refused', async () => {
    await withSite({ title: '旧' }, async (t) => {
        await t.rows();
        writeSite(t.dir, { id: 'main', title: '旧' });
        assert.strictEqual(await t.put({ title: 'A' }), 400);
        assert.deepStrictEqual(await byId(t), { main: { title: '旧' } });
    });
});

test('#149 while they disagree, the record decides: an id added to the object or {} matters only after "Use the file"', async () => {
    for (const file of [{ id: 'main', title: 'H' }, {}]) {
        await withSite({ title: '旧' }, async (t) => {
            await t.put({ title: 'E' });
            writeSite(t.dir, file);
            assert.strictEqual(await t.put({ id: '1', title: 'F' }), 302);
            await assertOne(t, { title: 'F' });
            assert.strictEqual(await studio(t.dir, m => m.importSeedFile('site')), true);
            assert.strictEqual(await t.put({ title: 'G' }), 400);
        });
    }
});

test('#149 "Save to the file" while the file is broken: one record without an id is written as an object, anything else as an array', async () => {
    const saveBroken = async (t) => {
        await t.rows();
        writeSite(t.dir, '{ broken');
        await t.rows();
        assert.strictEqual((await studio(t.dir, m => m.writeSeedFile('site'))).written, true);
        return readSite(t.dir);
    };
    await withSite({ title: '旧' }, async (t) => {
        await t.put({ id: '__default__', title: 'E' });
        assert.deepStrictEqual(await saveBroken(t), { title: 'E' });
        assert.strictEqual(await t.put({ id: '2', title: 'F' }), 302);
        await assertOne(t, { title: 'F' });
        assert.strictEqual(await t.title(), '[F]');
    });
    await withSite({ id: 'main', title: 'M' }, async (t) => {
        assert.deepStrictEqual(await saveBroken(t), [{ id: 'main', title: 'M' }]);
    });
    await withSite({ title: '旧' }, async (t) => {
        await t.post({ id: 'x', title: 'X' });
        assert.deepStrictEqual(await saveBroken(t), [{ id: '__default__', title: '旧' }, { id: 'x', title: 'X' }]);
    });
});

// ---------------------------------------------------------------------------------------------
// The other rules of the Data API
// ---------------------------------------------------------------------------------------------
test('#149 a refused PUT changes nothing: a JSON array, an id that is not a string or number, a validation error', async () => {
    const files = { 'edit.html': html('', '<form method="POST" action="/_sys/data/site.json?_method=PUT"><input name="title" required><input type="number" name="count"></form>') };
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.putJson([{ title: 'A' }]), 400);
        assert.strictEqual(await t.putJson([{ id: '1', title: 'A' }]), 400);
        assert.strictEqual(await t.putJson({ id: ['1'], title: 'A' }), 400);
        assert.strictEqual(await t.putJson({ id: true, title: 'A' }), 400);
        assert.strictEqual(await t.put({ id: '1', title: '' }), 400);
        assert.strictEqual(await t.put({ title: 'A', count: 'abc' }), 400);
        assert.deepStrictEqual(await stored(t.dir), [['__default__', { title: '旧' }]]);
        assert.strictEqual((await studio(t.dir, m => m.seedState('site'))).dataChanged, false);
    }, { files });
});

test('#149 data-t-fields: an unchecked box, an emptied number, and an id in the list', async () => {
    const files = { 'edit.html': html('', `<form method="POST" action="/_sys/data/site.json?_method=PUT"><input type="hidden" name="id">
<input name="title"><input type="checkbox" name="open" value="true"><input type="number" name="count"></form>`) };
    await withSite({ title: '旧', tel: '03', open: true, count: 3 }, async (t) => {
        assert.strictEqual(await t.put({ id: '1', title: 'A', count: '', 'data-t-fields': 'id,title,open,count' }), 302);
        await assertOne(t, { title: 'A', tel: '03', open: false });
        assert.strictEqual(await t.put({ title: 'B', open: 'true', 'data-t-fields': 'id,title,open,count' }), 302);
        await assertOne(t, { title: 'B', tel: '03', open: true });
    }, { files });
});

test('#149 a file sent with another id updates the one record, and the file it replaced goes away', async () => {
    const files = { 'edit.html': html('', `<form method="POST" action="/_sys/data/site.json?_method=PUT" enctype="multipart/form-data"><input type="hidden" name="id">
<input name="title"><input type="file" name="logo"></form>`) };
    await withSite({ title: '旧' }, async (t) => {
        const send = async (id, title, file, filename, type) => (await t.call('/_sys/data/site.json?_method=PUT', { method: 'POST', body: formData([{ name: 'id', value: id }, { name: 'title', value: title }, { name: 'logo', file, filename, type }]) })).status;
        assert.strictEqual(await send('1', 'A', PNG, 'a.png', 'image/png'), 302);
        const [first] = await t.rows();
        assert.strictEqual(first.logo.name, 'a.png');
        assert.strictEqual(await send('2', 'B', pdf('b'), 'b.pdf', 'application/pdf'), 302);
        const rows = await t.rows();
        assert.deepStrictEqual(rows.map(r => [r.id, r.title, r.logo.name]), [['__default__', 'B', 'b.pdf']]);
        const id = rows[0].logo.url.split('/').pop();
        assert.deepStrictEqual(fs.readdirSync(path.join(t.dir, '_sys', 'uploads')).sort(), [id, `${id}.json`], 'only the new file is left');
    }, { files });
});

test('#149 POST still creates a second record, and DELETE only deletes a matching id', async () => {
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.del('&id=1'), 302);
        await assertOne(t, { title: '旧' });
        assert.strictEqual(await t.del(), 400);
        assert.strictEqual(await t.post({ id: '__default__', title: 'x' }), 409);
        assert.strictEqual(await t.post({ title: 'P' }), 302);
        assert.strictEqual((await t.rows()).length, 2);
        assert.strictEqual(await t.put({ title: 'x' }), 400);
    });
});

test('#149 concurrent PUTs with different ids leave one record', async () => {
    await withSite({ title: '旧' }, async (t) => {
        const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => t.put({ id: String(i), ['f' + i]: String(i) })));
        assert.deepStrictEqual(statuses, Array(8).fill(302));
        assert.deepStrictEqual((await t.rows()).map(r => r.id), ['__default__']);
    });
});

test('#149 production: an anonymous PUT is refused (401); after the login it updates the one record', async () => {
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.put({ title: 'x' }), 401);
        assert.strictEqual(await t.put({ id: '1', title: 'x' }), 401);
        await assertOne(t, { title: '旧' });
        await t.login();
        assert.strictEqual(await t.put({ id: '1', title: 'A' }), 302);
        await assertOne(t, { title: 'A' });
    }, { prod: true, password: true });
});

test('#149 a value from the legacy kv_store table: an object is one-record data, an array or a text is not', async () => {
    for (const [data, single] of [[{ title: 'K' }, true], [['a', 'b'], false], ['text', false]]) {
        const dir = makeProject(undefined);
        fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
        await new Promise((resolve, reject) => {
            const old = new sqlite3.Database(path.join(dir, '_sys', 'data.db'));
            old.serialize(() => {
                old.run('CREATE TABLE kv_store (name TEXT PRIMARY KEY, data TEXT)');
                old.run('INSERT INTO kv_store VALUES (?, ?)', ['site', JSON.stringify(data)]);
                old.close((e) => e ? reject(e) : resolve());
            });
        });
        await serve(dir, async (t) => {
            assert.strictEqual(await t.put({ title: 'A' }), single ? 302 : 400, JSON.stringify(data));
            if (single) await assertOne(t, { title: 'A' });
        });
    }
});

// ---------------------------------------------------------------------------------------------
// Forms anyone can send never make the record of one-record data
// ---------------------------------------------------------------------------------------------
const PUBLIC = {
    'pub.html': html('', `<p data-t-if="_sys.query.error">{_sys.query.error}</p>
<form method="POST" action="/_sys/data/site.json?_method=PUT" enctype="multipart/form-data" data-t-access="public"><input name="id"><input name="title"><input name="tel"><input type="file" name="photo"></form>
<form method="POST" action="/_sys/data/site.json" enctype="multipart/form-data" data-t-access="public"><input name="title"><input name="tel"><input type="file" name="photo"></form>
<form method="POST" action="/_sys/data/site.json?_method=DELETE" data-t-access="public"><button>x</button></form>`),
    'confirm.html': html('', '<p>{_sys.form.title}</p><form method="POST" action="/_sys/data/site.json?_confirm=1"></form>')
};
const PROD = { prod: true, password: true, files: PUBLIC };
const tokenOf = async (t) => ({ 'data-t-ts': await fetchToken(t.base, '/pub.html') });
const json = async (t, method, data, qs = '') => (await t.call('/_sys/data/site.json' + qs, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).status;
const attach = async (t, qs, fields) => (await t.call('/_sys/data/site.json' + qs, {
    method: 'POST',
    body: formData([...Object.entries(fields).map(([name, value]) => ({ name, value })), { name: 'photo', file: PNG, filename: 'a.png', type: 'image/png' }])
})).status;
// The files left once the send is over (the temporary ones are deleted a moment after the answer)
const uploadsLeft = async (dir) => {
    let left = [];
    for (const end = Date.now() + 5000; ;) {
        try { left = fs.readdirSync(path.join(dir, '_sys', 'uploads')); } catch { left = []; }
        if (!left.length || Date.now() > end) return left;
        await sleep(25);
    }
};
const EVIL = { id: '__default__', title: 'evil' };

for (const [kind, sends] of Object.entries({
    PUT: {
        body: (t, ts) => t.put({ ...EVIL, ...ts }),
        query: (t, ts) => t.put({ title: 'evil', ...ts }, '&id=__default__'),
        'query, with another id in the body': (t, ts) => t.put({ id: 'x', title: 'evil', ...ts }, '&id=__default__'),
        JSON: (t, ts) => json(t, 'PUT', { ...EVIL, ...ts }),
        file: (t, ts) => attach(t, '?_method=PUT', { ...EVIL, ...ts })
    },
    POST: {
        body: (t, ts) => t.post({ ...EVIL, ...ts }),
        JSON: (t, ts) => json(t, 'POST', { ...EVIL, ...ts }),
        file: (t, ts) => attach(t, '', { ...EVIL, ...ts }),
        'confirmation page': (t, ts) => t.post({ ...EVIL, ...ts, 'data-t-confirm': '/confirm.html' })
    }
})) {
    test(`#149 production: a visitor cannot plant __default__ with a public ${kind}; later sends stay apart and unread`, async () => {
        for (const seed of [undefined, '{}', '{ broken', '[]']) {
            for (const [how, send] of Object.entries(sends)) {
                const name = `${seed} / ${how}`;
                await withSite(seed, async (t) => {
                    const ts = await tokenOf(t);
                    const before = await t.rows();
                    // {} already is an (empty) record __default__, so a create is a duplicate
                    assert.strictEqual(await send(t, ts), kind === 'POST' && seed === '{}' ? 409 : 400, name);
                    assert.deepStrictEqual(await t.rows(), before, name);
                    assert.deepStrictEqual(await uploadsLeft(t.dir), [], `${name}: no file is left`);
                    assert.strictEqual(await t.put({ id: 'alice', title: 'alice', tel: '111', ...ts }), 302, name);
                    for (const id of ['zz', '__default__']) assert.strictEqual(await t.title('/detail.html?id=' + id), '[]', `${name}: ${id}`);
                    assert.strictEqual(await t.put({ id: 'bob', title: 'bob', ...ts }), 302, name);
                    const all = await byId(t);
                    assert.deepStrictEqual([all.alice, all.bob], [{ title: 'alice', tel: '111' }, { title: 'bob' }], name);
                }, PROD);
            }
        }
    });
}

test('#149 production: a public PUT still updates a __default__ record that has content', async () => {
    for (const seed of [{ title: '旧' }, [{ id: '__default__', title: '旧' }], [{ id: '__default__', title: '旧' }, { id: 'x', title: 'X' }]]) {
        await withSite(seed, async (t) => {
            assert.strictEqual(await t.put({ id: '__default__', title: 'A', ...await tokenOf(t) }), 302);
            assert.deepStrictEqual((await byId(t)).__default__, { title: 'A' });
        }, PROD);
    }
    await withSite({ title: '旧' }, async (t) => {
        assert.strictEqual(await t.put({ id: '1', title: 'A', ...await tokenOf(t) }), 302);
        await assertOne(t, { title: 'A' });
    }, PROD);
    // the query decides the id: the record is x
    await withSite(undefined, async (t) => {
        assert.strictEqual(await t.put({ ...EVIL, ...await tokenOf(t) }, '&id=x'), 302);
        assert.deepStrictEqual((await t.rows()).map(r => r.id), ['x']);
        assert.strictEqual(await t.title('/detail.html?id=zz'), '[]');
    }, PROD);
});

test('#149 the administrator may make __default__, and so may a form that is not public in development; a public one may not', async () => {
    for (const make of [(t) => t.put({ id: '__default__', title: 'A' }), (t) => t.post({ id: '__default__', title: 'A' })]) {
        await withSite(undefined, async (t) => {
            await t.login();
            assert.strictEqual(await make(t), 302);
            await assertOne(t, { title: 'A' });
        }, PROD);
        await withSite(undefined, async (t) => {
            assert.strictEqual(await make(t), 302);
            await assertOne(t, { title: 'A' });
        });
        await withSite(undefined, async (t) => {
            const ts = await tokenOf(t);
            assert.strictEqual(await t.put({ ...EVIL, ...ts }), 400);
            assert.strictEqual(await t.post({ ...EVIL, ...ts }), 400);
            assert.deepStrictEqual(await t.rows(), []);
        }, { files: PUBLIC });
    }
});

test('#149 a public form on {}: back to the page with the message; with a field in the file it saves', async () => {
    const files = { ...PUBLIC, 'form.html': html(source(), `<p id="e">{_sys.query.error}</p>
<form data-t-scope="site" method="POST" action="/_sys/data/site.json?_method=PUT" data-t-access="public"><input type="hidden" name="id"><input name="title"></form>`) };
    await withSite('{}', async (t) => {
        const send = async () => {
            const form = docOf(await t.page('/form.html')).querySelector('form');
            const fields = Object.fromEntries(Array.from(form.querySelectorAll('input[name]'), i => [i.name, i.value]));
            assert.strictEqual(fields.id, '__default__', 'the id field is filled in');
            return t.call(form.getAttribute('action'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: t.base + '/form.html' }, body: new URLSearchParams({ ...fields, title: 'A' }).toString() });
        };
        const refused = await send();
        assert.strictEqual(refused.status, 303);
        const back = refused.headers.get('location');
        assert.match(back, /^\/form\.html\?/);
        assert.strictEqual(docOf(await t.page(back)).querySelector('#e').textContent, 'ID の値が正しくありません。');
        writeSite(t.dir, { title: '' });
        assert.strictEqual((await send()).status, 302);
        await assertOne(t, { title: 'A' });
        // deleted by a visitor: a visitor cannot make it again
        const ts = await tokenOf(t);
        assert.strictEqual((await t.form('/_sys/data/site.json?_method=DELETE&id=__default__', ts)).status, 302);
        assert.strictEqual(await t.put({ ...EVIL, ...ts }), 400);
        assert.deepStrictEqual(await t.rows(), []);
    }, { ...PROD, files });
});

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------
const listOf = (text) => { const d = docOf(text); return { items: Array.from(d.querySelectorAll('li'), e => e.textContent), total: d.querySelector('b').textContent }; };

test('#149 SSR: an id condition is not used for one-record data; other conditions are', async () => {
    const files = {
        'id1.html': LIST('?id=1'), 'paged.html': LIST('?id=1&_limit=5'), 'empty.html': LIST('?id='), 'other.html': LIST('?id=1&title=zz'),
        'same.html': LIST('?id=1&title=旧'), 'ne.html': LIST('?id:ne=__default__')
    };
    const ONE = { items: ['旧'], total: '1' }, NONE = { items: [], total: '0' };
    await withSite({ title: '旧' }, async (t) => {
        for (const p of ['id1', 'paged', 'empty', 'same']) assert.deepStrictEqual(listOf(await t.page(`/${p}.html`)), ONE, p);
        for (const p of ['other', 'ne']) assert.deepStrictEqual(listOf(await t.page(`/${p}.html`)), NONE, p);
        for (const q of ['', '?id=zz', '?id=__default__']) assert.strictEqual(await t.title('/detail.html' + q), '[旧]', q);
        // two records: matched by the id again
        await t.post({ id: '1', title: '1番' });
        assert.deepStrictEqual(listOf(await t.page('/id1.html')), { items: ['1番'], total: '1' });
        assert.strictEqual(await t.title('/detail.html?id=zz'), '[]');
    }, { files });
    for (const seed of ['[{"id":"x","title":"X"}]', '{}']) {
        await withSite(seed, async (t) => {
            assert.deepStrictEqual(listOf(await t.page('/id1.html')), NONE, seed);
            assert.strictEqual(await t.title('/detail.html'), '[]', seed);
        }, { files });
    }
});

test('#149 an edit form opened with any id shows the values, and saving it as it is keeps them', async () => {
    await withSite({ title: '旧', tel: '03' }, async (t) => {
        for (const q of ['?id=1', '']) {
            const form = docOf(await t.page('/edit.html' + q)).querySelector('form');
            const fields = Object.fromEntries(Array.from(form.querySelectorAll('input[name]'), i => [i.name, i.value]));
            assert.deepStrictEqual([fields.title, fields.tel], ['旧', '03'], q);
            assert.strictEqual((await t.form(form.getAttribute('action'), fields)).status, 302);
            await assertOne(t, { title: '旧', tel: '03' }, q);
        }
    }, { files: { 'edit.html': EDIT } });
});

test('#149 saving an edit page left open after its record was deleted updates the sample; the file still has it', async () => {
    await withSite({ title: '見本' }, async (t) => {
        await t.post({ id: 'b', title: 'B' });
        await t.del('&id=b');
        assert.strictEqual(await t.put({ id: 'b', title: 'B2' }), 302);
        await assertOne(t, { title: 'B2' });
        assert.deepStrictEqual(readSite(t.dir), { title: '見本' });
        await studio(t.dir, m => m.importSeedFile('site'));
        await assertOne(t, { title: '見本' });
    });
});

test('#149 SSR, local mode and the CLI build agree on the id condition', async () => {
    const build = (dir) => {
        const out = mkTmp();
        const r = spawnSync(process.execPath, [cliPath, dir, out], { encoding: 'utf8', timeout: 60000 });
        assert.strictEqual(r.status, 0, r.stderr);
        return titleOf(fs.readFileSync(path.join(out, 'detail.html'), 'utf8'));
    };
    for (const [seed, shown] of [[{ title: '旧' }, '[旧]'], [[{ id: 'x', title: 'X' }], '[]']]) {
        const dir = makeProject(seed);
        assert.strictEqual(build(dir), shown, 'CLI build');
        await serve(dir, async (t) => {
            for (const q of ['', '?id=zz']) assert.strictEqual(await t.title('/detail.html' + q), shown, `SSR ${q}`);
        });
        for (const q of ['', '?id=zz']) {
            const local = await csr(DETAIL, { url: 'http://localhost/detail.html' + q, files: { '_sys/data/site.json': seed } });
            try { assert.strictEqual(local.document.querySelector('#t').textContent, shown, `local mode ${q}`); } finally { local.cleanup(); }
        }
    }
    // one record with an id: the build matches the id like SSR
    assert.strictEqual(build(makeProject({ id: 'main', title: 'M' })), '[]');
});

// ---------------------------------------------------------------------------------------------
// Studio and the file
// ---------------------------------------------------------------------------------------------
test('#149 after a PUT: the data has changes, Studio saves the object, a hand edit is a disagreement, "Use the file" restores it', async () => {
    await withSite({ title: '旧' }, async (t) => {
        await t.put({ id: '1', title: 'A' });
        assert.strictEqual((await studio(t.dir, m => m.studioSave('site', '__default__', { title: 'B' }))).written, false);
        assert.deepStrictEqual(readSite(t.dir), { title: '旧' });
        await studio(t.dir, m => m.writeSeedFile('site'));
        assert.deepStrictEqual(readSite(t.dir), { title: 'B' });
        // in step again: Studio's edit goes to the file
        assert.strictEqual((await studio(t.dir, m => m.studioSave('site', '__default__', { title: 'C' }))).written, true);
        assert.deepStrictEqual(readSite(t.dir), { title: 'C' });
        await t.put({ id: '2', title: 'D' });
        writeSite(t.dir, { title: 'H' });
        await assertOne(t, { title: 'D' });
        const st = await studio(t.dir, m => m.seedState('site'));
        assert.deepStrictEqual([st.conflict, st.dataCount, st.removed, st.replaced], [true, 1, 0, 1]);
        assert.strictEqual(await studio(t.dir, m => m.importSeedFile('site', st.dataHash)), true);
        await assertOne(t, { title: 'H' });
        assert.strictEqual(await t.put({ title: 'I' }), 302);
        await assertOne(t, { title: 'I' });
    });
});

test('#149 deleting the record in Studio writes [] only when the file and the data are in step', async () => {
    await withSite({ title: '旧' }, async (t) => {
        await t.rows();
        await studio(t.dir, m => m.studioRemove('site', { id: '__default__' }));
        assert.deepStrictEqual(readSite(t.dir), []);
        await t.put({ id: '__default__', title: 'x' });
        assert.strictEqual(await t.put({ title: 'y' }), 400, 'a list from now on');
    });
    await withSite({ title: '旧' }, async (t) => {
        await t.put({ id: '__default__', title: 'A' });
        await studio(t.dir, m => m.studioRemove('site', { id: '__default__' }));
        assert.deepStrictEqual(await t.rows(), []);
        assert.deepStrictEqual(readSite(t.dir), { title: '旧' });
        await studio(t.dir, m => m.importSeedFile('site'));
        await assertOne(t, { title: '旧' });
    });
});

// Studio with the project registered as p
const withStudio = async (dir, fn) => {
    const studioDir = path.join(mkTmp(), 'studio');
    fs.cpSync(STUDIO_SRC, studioDir, { recursive: true });
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    const server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    try {
        await server.setCurrentProjectPath(studioDir);
        const base = `http://localhost:${server.port}`;
        const post = async (url, fields) => (await fetch(base + url, {
            method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + '/' },
            body: new URLSearchParams(fields).toString()
        })).status;
        await registerProject(server, { id: 'p', name: 'p', path: dir, port: '0', status: 'stopped' });
        await fn({
            post,
            sync: () => server.studioData.fetch('_sys/studio/sync.json?project=p&entity=site'),
            screen: async () => (await fetch(`${base}/data/entity.html?project=p&entity=site`, { headers: { Connection: 'close' } })).text()
        });
    } finally {
        await server.stop();
    }
};

test('#149 Studio screens: sync.json after a PUT, "Save to the file" on a broken file, and Edit keep one-record data', async () => {
    const dir = makeProject({ title: '旧' });
    await serve(dir, async (t) => { await t.put({ id: '1', title: 'A' }); });
    await withStudio(dir, async ({ post, sync }) => {
        const st = await sync();
        assert.deepStrictEqual([st.dataChanged, st.conflict, st.dataCount], [true, false, 1]);
        writeSite(dir, '{ broken');
        assert.strictEqual((await sync()).invalid, true);
        assert.strictEqual(await post('/_sys/studio/records/sync?project=p&entity=site', { use: 'data' }), 303);
        assert.deepStrictEqual(readSite(dir), { title: 'A' });
        assert.strictEqual(await post('/_sys/studio/records/update?project=p&entity=site&id=__default__', { title: 'B' }), 303);
        assert.deepStrictEqual(readSite(dir), { title: 'B' });
    });
    await serve(dir, (t) => isRepaired(t, 'B'));
});

test('#149 Studio screen of data split into two: the reason says how to go back to one record, and doing so works', async () => {
    for (const keep of ['__default__', '1']) {
        const dir = await split({ title: '旧' });
        await withStudio(dir, async ({ post, sync, screen }) => {
            const { unwritable } = await sync();
            assert.match(unwritable, /"Save to the file"/);
            assert.match(unwritable, /without \[ \] and without its id/);
            assert.match(unwritable, /If you already did, press "Use the file"\.$/);
            assert.ok(docOf(await screen()).body.textContent.includes(unwritable), 'shown on the screen');
            // as the text says: Save to the file, then leave one record in it, without [ ] and its id
            assert.strictEqual(await post('/_sys/studio/records/sync?project=p&entity=site', { use: 'data' }), 303);
            const saved = readSite(dir);
            assert.deepStrictEqual(saved.map(r => r.id), ['__default__', '1']);
            const { id, ...rest } = saved.find(r => r.id === keep);
            writeSite(dir, rest);
            const st = await sync();
            assert.deepStrictEqual([st.unwritable, st.conflict, st.dataCount], ['', false, 1]);
        });
        assert.deepStrictEqual((await stored(dir)).map(([id]) => id), ['__default__']);
        await serve(dir, (t) => isRepaired(t, keep === '1' ? '編集' : '旧'));
    }
});

test('#149 Studio screen of data split into two: with the file already edited, "Use the file" goes back to one record', async () => {
    const dir = await split({ title: '旧' });
    await withStudio(dir, async ({ post, sync }) => {
        writeSite(dir, { title: '編集' });
        const st = await sync();
        assert.strictEqual(st.conflict, true);
        assert.match(st.unwritable, /press "Use the file"/);
        assert.strictEqual(await post('/_sys/studio/records/sync?project=p&entity=site', { use: 'file', expect: st.dataHash }), 303);
        assert.deepStrictEqual([(await sync()).unwritable, (await sync()).dataCount], ['', 1]);
    });
    await serve(dir, (t) => isRepaired(t, '編集'));
});

test('#149 Studio screen of split data with a password field: the password reason, never "Save to the file"', async () => {
    const dir = await split({ title: '旧', pass: 'x' }, {}, {
        'form.html': html('', '<form method="POST" action="/_sys/data/site.json"><input name="title"><input type="password" name="pass"></form>')
    });
    await withStudio(dir, async ({ sync, screen }) => {
        const st = await sync();
        assert.strictEqual(st.dataCount, 2);
        assert.match(st.unwritable, /passwords are never written to the file/);
        assert.doesNotMatch(st.unwritable, /Save to the file/);
        const text = docOf(await screen()).body.textContent;
        assert.ok(text.includes(st.unwritable), 'shown on the screen');
        assert.doesNotMatch(text, /writes them all as a list/);
    });
});

// ---------------------------------------------------------------------------------------------
// Data that already split into two (docs: "2 件に分かれたデータの直し方")
// ---------------------------------------------------------------------------------------------
// As an earlier version left it: the record of the file, and one with the id 1
const split = async (site, { withoutDefault = false } = {}, files = {}) => {
    const dir = makeProject(site, files);
    await studio(dir, async (m) => {
        await m.save('site', '1', { id: '1', title: '編集' });
        if (withoutDefault) await m.remove('site', { id: '__default__' });
    });
    return dir;
};
const isRepaired = async (t, title, msg) => {
    assert.strictEqual(await t.title(), `[${title}]`, msg);
    assert.strictEqual(await t.put({ title: 'Q' }), 302, msg);
    assert.strictEqual(await t.put({ id: '9', title: 'R' }), 302, msg);
    await assertOne(t, { title: 'R' }, msg);
};

test('#149 split data stays as it is: starting the server repairs nothing', async () => {
    await serve(await split({ title: '旧' }), async (t) => {
        assert.strictEqual(await t.title(), '[]');
        assert.deepStrictEqual(await byId(t), { __default__: { title: '旧' }, 1: { title: '編集' } });
        assert.strictEqual(await t.put({ title: 'x' }), 400);
    });
});

test('#149 repair on your computer: delete one, save to the file, take the id and the [ ] out of the file', async () => {
    for (const [site, first] of [[{ title: '旧' }, '__default__'], [{ id: 'main', title: '旧' }, 'main']]) {
        for (const saveFirst of [false, true]) {
            for (const drop of [first, '1']) {
                const name = JSON.stringify({ site, saveFirst, drop });
                const dir = await split(site);
                if (saveFirst) await studio(dir, m => m.writeSeedFile('site'));
                await studio(dir, m => m.studioRemove('site', { id: drop }));
                if ((await studio(dir, m => m.seedState('site'))).dataChanged) await studio(dir, m => m.writeSeedFile('site'));
                const saved = readSite(dir);
                const { id, ...rest } = Array.isArray(saved) ? saved[0] : saved;
                writeSite(dir, rest);
                await serve(dir, (t) => isRepaired(t, drop === '1' ? '旧' : '編集', name));
            }
        }
    }
});

test('#149 repair on your computer: "Use the file" goes back to the file', async () => {
    const dir = await split({ title: '旧' });
    await studio(dir, m => m.importSeedFile('site'));
    await serve(dir, (t) => isRepaired(t, '旧'));
});

// The split project with the scaffold pages, protected for the administrator
const splitWithScaffold = async (site, options) => {
    const dir = await split(site, options, { 'form.html': html('', '<form method="POST" action="/_sys/data/site.json?_method=PUT"><input name="title"></form>') });
    const pages = scanner.scaffoldFiles(scanner.scan(dir).find(e => e.entity === 'site'));
    writeFiles(dir, Object.fromEntries(Object.entries(pages).map(([rel, c]) => [rel, c.replace('<head>', '<head><meta name="bracify-access" content="admin">')])));
    return dir;
};
// Steps 4 and 5 of the docs, in the browser: the scaffold forms are sent as they are (action and hidden fields)
const repairPublished = async (t, name) => {
    assert.strictEqual((await t.call('/site/edit.html?id=__default__')).status, 401, 'the page is protected');
    await t.login();
    const fieldsOf = (form) => Object.fromEntries(Array.from(form.querySelectorAll('input[name], textarea[name]'), i => [i.name, i.value]));
    const isDefault = (row) => /\?id=__default__$/.test(row.querySelector('a[href*="edit.html"]').getAttribute('href'));
    const edit = Array.from(docOf(await t.page('/site/edit.html?id=__default__')).querySelectorAll('form')).find(f => /_method=PUT/.test(f.getAttribute('action')));
    assert.ok(edit, `${name}: the edit form`);
    assert.strictEqual((await t.form(edit.getAttribute('action'), { ...fieldsOf(edit), title: '残す' })).status, 302, name);
    const rows = Array.from(docOf(await t.page('/site/index.html')).querySelectorAll('tbody tr'));
    assert.strictEqual(rows.filter(isDefault).length, 1, name);
    for (const row of rows.filter(r => !isDefault(r))) {
        const form = row.querySelector('form');
        assert.strictEqual((await t.form(form.getAttribute('action'), fieldsOf(form))).status, 302, name);
    }
    await assertOne(t, { title: '残す' }, name);
};

test('#149 repair on a published site: the scaffold pages, their forms sent as they are', async () => {
    for (const [site, options] of [[{ title: '旧' }], [{ id: 'main', title: '旧' }], ['{}'], [{ title: '旧' }, { withoutDefault: true }]]) {
        const name = JSON.stringify([site, options]);
        await serve(await splitWithScaffold(site, options), async (t) => {
            await repairPublished(t, name);
            await isRepaired(t, '残す', name);
        }, { prod: true, password: true });
    }
});

test('#149 repair on a published site whose file is an array: still a list, until the file is published as an object', async () => {
    const dir = await splitWithScaffold({ title: '旧' });
    writeSite(dir, [{ id: '__default__', title: '旧' }, { id: '1', title: '編集' }]);
    await serve(dir, async (t) => {
        await repairPublished(t, 'array');
        assert.strictEqual(await t.put({ title: 'x' }), 400);
        assert.strictEqual(await t.put({ id: '9', title: 'x' }), 302);
        assert.strictEqual((await t.rows()).length, 2, 'split again');
        writeSite(dir, { title: '旧' });
        assert.strictEqual(await t.del('&id=9'), 302);
        await isRepaired(t, '残す', 'published as an object');
    }, { prod: true, password: true });
});

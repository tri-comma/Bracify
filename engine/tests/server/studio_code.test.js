import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The screens for the code of a project (#109). Spec: docs/ja/hooks.md ("Studio で許可する"), docs/ja/studio.md ("プログラム")
const require = createRequire(import.meta.url);
const { startStudioServer, tempDir, removeTempDirs, makeSite, snapshot, STUDIO_SRC } = require('../helpers/studio.cjs');
const { mark, marks } = require('../helpers/code.cjs');
const { dom } = require('../helpers/private.cjs');
const db = require('../../server/db/index.cjs');
const { scan } = require('../../server/project-code.cjs');
test.after(removeTempDirs);

let studio;
const servers = [];
test.before(async () => { studio = await startStudioServer(); servers.push(studio.server); });
test.after(async () => { for (const s of servers) await s.stop(); });

const write = (dir, files) => { for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof text === 'string' ? text : JSON.stringify(text)); } };
async function project(files, name = 'site') {
    const dir = makeSite(path.join(tempDir(), name));
    write(dir, files);
    return { dir, id: (await studio.open(dir)).id };
}
const describe = (id) => studio.server.studioData.fetch(`_sys/studio/code.json?project=${id}`);
const act = (id, name, fields = {}, headers) => studio.post(`/_sys/studio/code/${name}?project=${id}`, fields, headers);
const screen = async (id) => dom(await studio.page(`/code.html?project=${id}`)).body;
const button = (body) => [...body.querySelectorAll('form')].map(f => f.getAttribute('action').split('?')[0].split('/').pop()).filter(a => a === 'allow' || a === 'revoke');
const allow = async (id) => { const r = await act(id, 'allow', { hash: (await describe(id)).hash }); assert.deepStrictEqual([r.page, r.notice, r.error], ['/code.html', 'allowed', null]); };
const INDEX = '<!DOCTYPE html><html lang="en"><head><link data-t-source="s" href="_sys/data/s.json"></head><body><i data-t-list="s">[{s.v}]</i></body></html>';
const RAN = path.join(tempDir(), 'ran'), CHECKED = path.join(tempDir(), 'ran');
const SOURCE = `${mark(RAN)} module.exports = () => [{ v: 'RUN' }];`;

test('a project without code shows nothing about it', async () => {
    for (const files of [{}, { '_sys/hooks/.gitkeep': '' }]) {
        const { id } = await project(files);
        assert.ok(!/contains code|code\.html/.test(await studio.page(`/project.html?id=${id}`)));
        assert.ok((await screen(id)).textContent.includes('This project contains no code.'));
        assert.strictEqual((await act(id, 'allow', { hash: '' })).page, '/code.html');
        assert.strictEqual((await describe(id)).isAllowed, false);
    }
});

test('allow, change, revoke: the preview runs the code only while it is allowed, and nothing is written into the project', async () => {
    const { dir, id } = await project({ 'index.html': INDEX, '_sys/sources/s.cjs': SOURCE });
    await studio.post('/_sys/server/start', { id });
    const preview = async () => (await fetch(`http://127.0.0.1:${studio.server.processManager.get(id).port}/`, { headers: { Connection: 'close' } })).text();
    try {
        for (const url of ['/project.html?id=', '/code.html?project=', '/data/index.html?project=', '/check.html?project=']) await studio.page(url + id);
        assert.ok((await studio.page(`/project.html?id=${id}`)).includes('This project contains code'));
        assert.ok(!(await preview()).includes('[RUN]'));
        assert.deepStrictEqual(marks(RAN), []);
        assert.deepStrictEqual(button(await screen(id)), ['allow']);

        const before = snapshot(path.join(dir, '_sys', 'sources'));
        await allow(id);
        assert.ok((await preview()).includes('[RUN]'));
        assert.deepStrictEqual(snapshot(path.join(dir, '_sys', 'sources')), before);
        assert.ok(!fs.readdirSync(dir, { recursive: true }).some(f => /\.(json|txt)$/.test(f) && fs.readFileSync(path.join(dir, f), 'utf8').includes(scan(dir).hash)));
        assert.deepStrictEqual(button(await screen(id)), ['revoke']);

        write(dir, { '_sys/sources/s.cjs': SOURCE + '\n' });
        assert.ok(!(await preview()).includes('[RUN]'));
        const body = await screen(id);
        assert.ok(body.textContent.includes('has changed since it was allowed'));
        assert.deepStrictEqual(button(body), ['allow', 'revoke']);
        await allow(id);
        assert.ok((await preview()).includes('[RUN]'));

        const r = await act(id, 'revoke');
        assert.deepStrictEqual([r.notice, r.error], ['revoked', null]);
        assert.ok(!(await preview()).includes('[RUN]'));
    } finally { await studio.server.processManager.stop(id); }
});

test('the fingerprint must be that of the code as it is now, and the request must come from Studio', async () => {
    const { dir, id } = await project({ '_sys/hooks/a.cjs': '1' });
    const { hash } = await describe(id);
    write(dir, { '_sys/hooks/b.cjs': '2' });
    for (const fields of [{ hash }, {}, { hash: 'x' }, { 'hash[]': hash }]) {
        const r = await act(id, 'allow', fields);
        assert.ok(r.page === '/code.html' && r.error.includes('has changed since this screen was opened'), JSON.stringify(fields));
    }
    assert.strictEqual((await act(id, 'allow', { hash: (await describe(id)).hash }, { Origin: 'http://evil.example' })).status, 403);
    assert.strictEqual((await describe(id)).isAllowed, false);
    assert.ok((await act('nobody', 'allow', { hash })).error);
});

test('removing a project and changing its folder forget what was allowed; a list that is brought over allows nothing', async () => {
    const files = { '_sys/hooks/a.cjs': '1' };
    const { dir, id } = await project(files);
    await allow(id);
    await studio.op('remove', {}, id);
    assert.strictEqual((await studio.open(dir)).id, id);
    assert.strictEqual((await describe(id)).isAllowed, false);

    await allow(id);
    const copy = makeSite(path.join(tempDir(), 'copy'));
    write(copy, files);
    studio.pick = copy;
    assert.strictEqual((await studio.op('folder', {}, id)).notice, 'folder');
    assert.deepStrictEqual([(await describe(id)).isAllowed, (await describe(id)).isChanged], [false, false]);
    studio.pick = dir;
    await studio.op('folder', {}, id);
    assert.strictEqual((await describe(id)).isAllowed, false);

    // Kept with its folder, and not in the record of the project
    await allow(id);
    await db.save('projects', id, { ...(await db.find('projects', { id }))[0], path: copy });
    assert.strictEqual((await describe(id)).isAllowed, false);
    assert.ok(!JSON.stringify(await db.find('projects', {})).includes(scan(dir).hash));
});

test('all of the code is shown as text, with what cannot be seen made visible', async () => {
    const spaces = ' '.repeat(300);
    const text = `<script>alert(1)</script> {project.name} {t.code.title}\n// \u202eabc\u2066 \u200b\u00a0\u3164 \ud83d\ude00 e\u0301 a${'\u0300'.repeat(300)}\rhidden()\n${spaces}evil()\n${'\n'.repeat(50)}last();\r\nend();`;
    const { id } = await project({ '_sys/hooks/a.cjs': text, '_sys/hooks/_part.json': '{"a":1}', '_sys/hooks/empty.cjs': '', '_sys/hooks/a.js': 'NOT SHOWN', '_sys/sources/x/y.cjs': '' });
    const body = await screen(id);
    const shown = [...body.querySelectorAll('pre')].map(p => p.textContent.replace(/\\([{}])/g, '$1')); // the engine in the browser takes the \ away
    assert.deepStrictEqual(shown, ['{"a":1}', '<script>alert(1)</script> {project.name} {t.code.title}\n// ⟦U+202E⟧abc⟦U+2066⟧ ⟦U+200B⟧⟦U+00A0⟧⟦U+3164⟧ 😀 e\u0301 a⟦U+0300 × 300⟧⟦U+000D⟧hidden()\n ⟦300 spaces⟧ evil()\n⟦50 empty lines⟧\nlast();\nend();']);
    for (const name of ['_sys/hooks/a.cjs', '_sys/hooks/_part.json', '_sys/hooks/empty.cjs', '_sys/hooks/a.js', '_sys/sources/x']) assert.ok(body.textContent.includes(name), name);
    assert.ok(body.textContent.includes('(an empty file)') && !body.textContent.includes('NOT SHOWN'));
    assert.strictEqual([...body.querySelectorAll('script')].filter(s => s.textContent.trim() === 'alert(1)').length, 0);
});

test('a folder that cannot be used cannot be allowed', async () => {
    const { id, dir } = await project({ '_sys/hooks/a.cjs': 'x'.repeat(1024 * 1024 + 1), '_sys/sources/b.cjs': '1' });
    const body = await screen(id);
    assert.ok(body.textContent.includes('at most 1 MB') && !button(body).length);
    assert.ok((await act(id, 'allow', { hash: scan(dir).hash })).error);
});

test('the Data screens: a note where hooks do not run, and no row for the name of a source', async () => {
    const form = (name) => `<form method="POST" action="/_sys/data/${name}.json"><input name="title"></form>`;
    const { id } = await project({
        'f.html': `<!DOCTYPE html><html><head><link data-t-source="only" href="_sys/data/only.json"><link data-t-source="both" href="_sys/data/both.json"></head><body>${form('orders')}${form('plain')}${form('only')}</body></html>`,
        '_sys/hooks/orders.cjs': '1', '_sys/sources/only.cjs': '1', '_sys/sources/both.cjs': '1', '_sys/data/both.json': [{ id: '1', title: 'x' }]
    });
    const list = (await studio.server.studioData.fetch(`_sys/studio/entities.json?project=${id}`)).map(e => e.entity).sort();
    assert.deepStrictEqual(list, ['both', 'orders', 'plain']);
    for (const [url, has] of [['entity.html?entity=orders', true], ['entity.html?entity=plain', false], ['import.html?entity=orders', true], ['import.html?entity=plain', false]]) {
        assert.strictEqual((await studio.page(`/data/${url}&project=${id}`)).includes('has code that runs when it is saved'), has, url);
    }
    assert.ok((await studio.server.studioData.fetch(`_sys/studio/code.json?project=${id}&for=note`)).text.includes('(a hook): orders.'));
});

test('the check: mistakes, names that are not used, code that is not allowed, data of the same name; nothing runs', async () => {
    const { id } = await project({
        'index.html': INDEX.replace('[{s.v}]', '{s.any}'), '_sys/hooks/a.cjs': `${mark(CHECKED).trim()}\nlet a = ;`, '_sys/hooks/_b.json': '{', '_sys/hooks/c.js': '', '_sys/sources/s.cjs': mark(CHECKED), '_sys/data/s.json': [{ id: 1, v: 2 }]
    });
    const items = async () => (await studio.server.studioData.fetch(`_sys/studio/check.json?project=${id}`)).items.filter(i => i.file.startsWith('_sys') || i.text.includes('any')).map(i => [i.isError, `${i.file}:${i.line}`, i.text.split(/[".]/)[0]]);
    const first = await items();
    assert.deepStrictEqual(first.map(i => [i[0], i[1]]), [[true, '_sys/hooks/_b.json:1'], [true, '_sys/hooks/a.cjs:2'], [false, '_sys/hooks/_b.json:1'], [false, '_sys/hooks/c.js:1'], [false, '_sys/sources/s.cjs:1']]);
    assert.ok(first[1][2].startsWith('There is a mistake in the code (Unexpected token') && first[2][2].includes('not allowed'));
    await allow(id);
    assert.strictEqual((await items()).length, 4);
    assert.deepStrictEqual(marks(CHECKED), []);
});

test('Japanese texts, and no text that is missing', async () => {
    const html = fs.readFileSync(path.join(STUDIO_SRC, 'code.html'), 'utf8');
    const { LANGUAGES } = require('../../server/studio-i18n/index.cjs');
    for (const [, key] of html.matchAll(/\{t\.([\w.-]+)\}/g)) for (const l of ['ja', 'en']) assert.ok(key in LANGUAGES[l].texts, `${l} ${key}`);
});

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #111: the official templates of "New project" (docs/ja/studio.md "テンプレート"). The pages of the templates themselves
// are tested in examples/tests/templates.test.js.
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const H = require('../helpers/studio.cjs');
const examples = require('../../../examples/tests/helpers.cjs');
const db = require('../../server/db/index.cjs');
const i18n = require('../../server/studio-i18n/index.cjs');
const StudioTemplates = require('../../server/studio-templates.cjs');
const { engineFiles } = require('../../server/publish/publisher.cjs');
const { t: textOf } = i18n;

const IDS = ['company', 'news', 'register'];
const posix = process.platform !== 'win32';
let s, home, root;
const logs = [];
const savedHome = process.env.HOME;
const record = async (id) => (await db.find('projects', { id }))[0];
const docOf = async (url) => new JSDOM(await s.page(url)).window.document;
const filesIn = (dir) => H.snapshot(dir).filter(([, content]) => content !== null).map(([rel]) => rel.split(path.sep).join('/'));
const failing = (code) => { throw Object.assign(new Error(`${code}: secret path`), { code }); };

before(async () => {
    home = H.tempDir('bracify-home-');
    process.env.HOME = home;
    s = await H.startStudioServer({ dataDir: path.join(home, '.bracify', 'studio'), log: (line) => logs.push(String(line)) });
});
after(async () => { process.env.HOME = savedHome; i18n.choose('auto'); await s.server.stop(); await H.removeTempDirs(); });
beforeEach(async () => {
    i18n.choose('auto');
    s.server.languageChanged();
    for (const r of await db.find('projects', {})) await db.remove('projects', { id: r.id });
    s.dialogs.length = logs.length = 0;
    s.pick = root = H.tempDir();
});

for (const language of ['en', 'ja']) for (const id of IDS) test(`create: ${id} in ${language}`, async () => {
    i18n.choose(language);
    const source = path.join(H.TEMPLATES_SRC, id, 'site');
    const before = H.snapshot(H.TEMPLATES_SRC);
    const r = await s.op('create', { name: id, template: id });
    assert.deepStrictEqual([r.page, r.notice, r.error], ['/project.html', 'created', null]);
    const dir = path.join(root, id);
    assert.deepStrictEqual(filesIn(dir), [...filesIn(source), 'bracify.js', '_sys/settings.json'].sort());
    assert.strictEqual((await record(r.id)).template, id);
    assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'bracify.js')), fs.readFileSync(require.resolve('../../lib/engine.cjs')));
    for (const rel of filesIn(source)) {
        const text = fs.readFileSync(path.join(dir, rel), 'utf8');
        assert.ok(!text.includes('{t.'), rel);
        if (rel.endsWith('.html') && !rel.startsWith('_')) assert.strictEqual(new JSDOM(text).window.document.documentElement.lang, language, rel);
        else if (rel.endsWith('.json')) JSON.parse(text);
        else if (!rel.endsWith('.html')) assert.strictEqual(text, fs.readFileSync(path.join(source, rel), 'utf8'), rel);
    }
    assert.deepStrictEqual(H.snapshot(H.TEMPLATES_SRC), before);
});

test('the screen: a blank page first and chosen, then the templates; the choice is kept', async () => {
    const shown = (doc) => [...doc.querySelectorAll('input[name=template]')].map(i => [i.value, i.hasAttribute('checked')]);
    assert.deepStrictEqual(shown(await docOf('/new.html')), [['', true], ...IDS.map(id => [id, false])]);
    const text = (await docOf('/new.html')).querySelector('fieldset').textContent;
    for (const t of ['Template', 'Blank', 'Shop or company site', 'News or blog', 'A list that can be searched']) assert.ok(text.includes(t), t);
    assert.ok(!text.includes(textOf('new.noTemplates')));
    i18n.choose('ja');
    s.server.languageChanged();
    const ja = (await docOf('/new.html')).querySelector('fieldset').textContent;
    for (const t of ['テンプレート', '白紙', 'お店や会社の紹介サイト', 'お知らせ・ブログ']) assert.ok(ja.includes(t), t);

    // A cancelled dialog and a refused name go back with the choice
    s.pick = null;
    const cancelled = await s.op('create', { name: 'n', template: 'news' });
    assert.deepStrictEqual([cancelled.page, cancelled.name, cancelled.template, cancelled.error], ['/new.html', 'n', 'news', null]);
    const refused = await s.op('create', { name: 'a/b', template: 'news' });
    assert.deepStrictEqual([refused.name, refused.template, refused.error], ['a/b', 'news', textOf('name.characters')]);
    assert.deepStrictEqual(shown(await docOf('/new.html?name=n&template=news')).filter(([, on]) => on), [['news', true]]);
});

test('create: a blank project is as before', async () => {
    for (const [name, fields] of [['a', {}], ['b', { template: '' }]]) {
        const r = await s.op('create', { name, ...fields });
        assert.strictEqual(r.error, null);
        assert.deepStrictEqual(filesIn(path.join(root, name)), ['_sys/settings.json', 'bracify.js', 'index.html']);
        assert.ok(!('template' in await record(r.id)));
        assert.ok(!(await s.page(`/project.html?id=${r.id}`)).includes(textOf('project.next')));
    }
});

test('create: a template that is not in the list makes nothing and asks nothing', async () => {
    for (const template of ['../company', 'company/', './company', 'Company', 'company ', 'none', '..', '.', 'constructor', H.TEMPLATES_SRC]) {
        const r = await s.op('create', { name: 'n', template });
        assert.deepStrictEqual([r.page, r.error], ['/new.html', textOf('error.template')], template);
    }
    for (const body of ['name=n&template=company&template=news', 'name=n&template[]=company', 'name=n&template[id]=company']) {
        const r = await fetch(`${s.base}/_sys/studio/projects/create`, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        assert.strictEqual(new URL(r.headers.get('location'), s.base).searchParams.get('error'), textOf('error.template'), body);
    }
    assert.strictEqual(s.dialogs.length, 0);
    assert.deepStrictEqual(fs.readdirSync(root), []);
    assert.deepStrictEqual(await s.list(), []);
});

test('create: what is there already is not changed', async () => {
    H.makeSite(path.join(root, 'full')); fs.mkdirSync(path.join(root, 'empty'));
    const before = H.snapshot(root);
    for (const name of ['full', 'empty']) assert.strictEqual((await s.op('create', { name, template: 'company' })).error, textOf('folder.exists', { name }));
    assert.deepStrictEqual(H.snapshot(root), before);
});

test('create: after a failure partway nothing stays, and what somebody else put there is named', async (t) => {
    const target = path.join(root, 'n');
    const write = fs.writeFileSync;
    for (const nth of [1, 5, 12]) {
        let n = 0;
        const mock = t.mock.method(fs, 'writeFileSync', (...a) => (typeof a[0] === 'number' && ++n === nth ? failing('ENOSPC') : write(...a)));
        assert.strictEqual((await s.op('create', { name: 'n', template: 'company' })).error, textOf('folder.diskFull'));
        mock.mock.restore();
        assert.strictEqual(n, nth);
        assert.deepStrictEqual(fs.readdirSync(root), [], `file ${nth}`);
    }
    const add = t.mock.method(s.server.studioData.projects, 'add', async () => { throw new Error('no database'); });
    assert.strictEqual((await s.op('create', { name: 'n', template: 'company' })).error, textOf('error.unexpected'));
    assert.deepStrictEqual(fs.readdirSync(root), []);
    add.mock.mockImplementation(async () => { write(path.join(target, '_sys', 'data', 'mine.txt'), 'mine'); failing('EACCES'); });
    const r = await s.op('create', { name: 'n', template: 'company' });
    assert.strictEqual(r.error, `${textOf('folder.notAllowed')} ${textOf('new.leftOver', { path: target })}`);
    assert.strictEqual(r.template, 'company');
    assert.deepStrictEqual(filesIn(target), ['_sys/data/mine.txt']);
    assert.ok(logs.some(l => l.includes('EACCES: secret path')));
    assert.deepStrictEqual(await s.list(), []);
});

// A folder of templates: { id: { 'site/a.html': text, ... } }
function makeTemplates(all) {
    const dir = path.join(H.tempDir(), 'templates');
    fs.mkdirSync(dir);
    const names = JSON.stringify({ title: { en: 'T', ja: 'T' }, description: { en: 'D', ja: 'D' } });
    for (const [id, files] of Object.entries(all)) for (const [rel, text] of Object.entries({ 'template.json': names, 'en.json': '{}', 'ja.json': '{}', 'site/index.html': '<p>', ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, id, rel)), { recursive: true });
        if (text !== null) fs.writeFileSync(path.join(dir, id, rel), text);
    }
    return dir;
}

test('no templates, and broken ones: the others and a blank page can still be used', async () => {
    const projects = s.server.studioData.projects, real = projects.templates;
    try {
        for (const dir of [null, path.join(root, 'none'), makeTemplates({})]) {
            projects.templates = new StudioTemplates(dir, s.server.logger);
            const doc = await docOf('/new.html');
            assert.strictEqual(doc.querySelectorAll('input[name=template]').length, 1);
            assert.ok(doc.querySelector('fieldset').textContent.includes(textOf('new.noTemplates')));
            assert.strictEqual((await s.op('create', { name: 'n', template: 'company' })).error, textOf('error.template'));
        }
        assert.strictEqual((await s.op('create', { name: 'blank' })).error, null);

        projects.templates = new StudioTemplates(makeTemplates({
            good: {}, 'no-names': { 'template.json': null }, 'bad-names': { 'template.json': '{' }, 'no-title': { 'template.json': '{"description":{"en":"D"}}' },
            'no-texts': { 'en.json': null }, 'no-key': { 'site/z.html': '{t.missing}' }, 'bad-data': { 'site/_sys/data/a.json': '{' }, Upper: {}, '.hidden': {}
        }), s.server.logger);
        logs.length = 0;
        assert.deepStrictEqual(projects.templates.list(), ['bad-data', 'good', 'no-key'].map(id => ({ id, title: 'T', description: 'D' })));
        for (const id of ['no-names', 'bad-names', 'no-title', 'no-texts']) assert.ok(logs.some(l => l.includes(`"${id}"`)), id);
        for (const id of ['no-key', 'bad-data']) assert.strictEqual((await s.op('create', { name: 'n', template: id })).error, textOf('error.template'), id);
        assert.ok(logs.some(l => l.includes('"missing"')));
        assert.deepStrictEqual(fs.readdirSync(root), ['blank']);
        assert.strictEqual((await s.op('create', { name: 'n', template: 'good' })).error, null);
    } finally { projects.templates = real; }
});

test('the texts go in once, escaped in the pages, as they are in the data; other files are copied', () => {
    const text = '<b>"a" & b</b> $& $1 {t.b} {x}\n2';
    const other = Buffer.from([0, 255, 0x7b, 0x74, 0x2e, 0x61, 0x7d]);
    const dir = makeTemplates({ a: {
        'en.json': JSON.stringify({ a: text, b: 'B' }), 'site/index.html': '<p title="{t.a}">{t.b}{x}{ t.b }</p>', 'site/x.css': other,
        'site/_sys/data/d.json': '{"n":1,"on":true,"none":null,"list":["{t.a}",{"k":"{t.b}!"}]}', 'site/other.json': '{"k":"{t.b}"}'
    } });
    const files = Object.fromEntries(new StudioTemplates(dir, () => { }).files('a').map(f => [f.rel, f.content]));
    assert.strictEqual(files['index.html'], '<p title="&lt;b&gt;&quot;a&quot; &amp; b&lt;/b&gt; $&amp; $1 {t.b} {x}\n2">B{x}{ t.b }</p>');
    assert.strictEqual(files['_sys/data/d.json'], `${JSON.stringify({ n: 1, on: true, none: null, list: [text, { k: 'B!' }] }, null, 2)}\n`);
    assert.deepStrictEqual(files['x.css'], other);
    assert.strictEqual(String(files['other.json']), '{"k":"{t.b}"}');
    if (posix) {
        fs.symlinkSync(path.join(dir, 'a', 'en.json'), path.join(dir, 'a', 'site', 'link.txt'));
        assert.throws(() => new StudioTemplates(dir, () => { }).files('a'), /link\.txt/);
    }
});

test('the templates are no project, and are not in what is published', async () => {
    for (const dir of [H.TEMPLATES_SRC, path.join(H.TEMPLATES_SRC, 'news'), path.join(H.TEMPLATES_SRC, 'news', 'site')]) assert.strictEqual((await s.open(dir)).error, textOf('folder.ofStudio'), dir);
    assert.strictEqual((await fetch(`${s.base}/templates/news/site/index.html`)).status, 404);
    const { files } = engineFiles(path.resolve(H.TEMPLATES_SRC, '../engine'), H.tempDir());
    assert.ok(files.length && !files.some(f => f.abs.startsWith(H.TEMPLATES_SRC)));
});

test('what to do next: until the project is published or exported', async () => {
    const page = async (id) => (await docOf(`/project.html?id=${id}`)).body.textContent;
    const { id } = await s.op('create', { name: 'n', template: 'news' });
    const view = () => s.server.studioData.fetch(`_sys/studio/project.json?project=${id}`);
    assert.deepStrictEqual([(await view()).isNew, (await view()).hasAdmin], [true, true]);
    for (const key of ['project.next', 'project.nextLook', 'project.nextEdit', 'project.nextPassword', 'project.nextPublish2']) assert.ok((await page(id)).includes(textOf(key)), key);
    assert.ok(!(await page(id)).includes(textOf('project.openAdmin')), 'only while the preview runs');
    for (const fields of [{ publish_url: 'https://site.example' }, { exportFiles: { dir: '/x', files: [] } }]) {
        await s.server.studioData.projects.update(id, fields);
        assert.ok(!(await page(id)).includes(textOf('project.next')));
        await s.server.studioData.projects.update(id, Object.fromEntries(Object.keys(fields).map(k => [k, undefined])));
        assert.ok((await page(id)).includes(textOf('project.next')));
    }
    fs.renameSync(path.join(root, 'n'), path.join(root, 'moved'));
    assert.ok(!(await page(id)).includes(textOf('project.next')));
});

test('what to do next: the administrator page of a preview', { timeout: 60000 }, async () => {
    for (const [template, has] of [['company', true], ['register', false]]) {
        const { id } = await s.op('create', { name: template, template });
        assert.strictEqual((await s.post('/_sys/server/start', { id })).error, null);
        try {
            const link = (await docOf(`/project.html?id=${id}`)).querySelector('.steps a');
            assert.strictEqual(!!link, has, template);
            if (!has) continue;
            assert.strictEqual(link.target, '_blank');
            const answer = await fetch(link.href);
            assert.strictEqual(answer.status, 200);
            assert.ok((await answer.text()).includes('No messages yet.'));
        } finally { await s.post('/_sys/server/stop', { id }); }
    }
});

test('the Data screen knows the fields of the templates and checks what is saved', async () => {
    const cases = [
        ['news', 'articles', { title: 'text', date: 'date', body: 'textarea', status: 'select' },
            { title: 'New', date: '2026-05-01', body: 'x', status: 'draft' }, [{ title: '' }, { date: '2026-13-01' }, { status: 'other' }]],
        ['register', 'items', { name: 'text', category: 'text', place: 'text', count: 'number', note: 'textarea' },
            { name: 'New', category: 'Books', place: '', count: '3', note: '' }, [{ name: '' }, { count: '-1' }, { count: 'x' }]]
    ];
    for (const [template, entity, types, good, bad] of cases) {
        const { id } = await s.op('create', { name: template, template });
        const q = `project=${id}&entity=${entity}`;
        const rows = async () => (await s.server.studioData.fetch(`_sys/studio/records.json?${q}`));
        const save = (fields) => s.post(`/_sys/studio/records?${q}`, { ...fields, 'data-t-redirect': '/data/entity.html' });
        const form = (await docOf(`/data/entity.html?${q}`)).querySelector('form[action*="/records?"]');
        for (const [name, type] of Object.entries(types)) {
            const field = form.querySelector(`[name="${name}"]`);
            assert.strictEqual(field && (/^(TEXTAREA|SELECT)$/.test(field.tagName) ? field.tagName.toLowerCase() : field.type), type, `${entity} ${name}`);
        }
        const count = (await rows()).length;
        for (const change of bad) assert.ok((await save({ ...good, ...change })).error, JSON.stringify(change));
        assert.strictEqual((await rows()).length, count);
        assert.strictEqual((await save(good)).error, null);
        assert.strictEqual((await rows()).length, count + 1);
    }
});

test('publishing again: what was changed in "Data" changes on the published site', { timeout: 60000 }, async () => {
    const { id } = await s.op('create', { name: 'n', template: 'company' });
    const dir = path.join(root, 'n'), remote = path.join(root, 'remote'), data = path.join(root, 'remote-data');
    const visit = async (fn) => {
        process.env.BRACIFY_DATA_DIR = data;
        let server;
        try { server = await examples.startServer(remote, []); } finally { delete process.env.BRACIFY_DATA_DIR; }
        try { await fn(async (page) => (await fetch(`${server.base}/${page}`)).text()); } finally { await server.stop(); }
    };
    // The first publish sends the database too, the next ones only the files
    assert.strictEqual((await s.post(`/_sys/studio/records?project=${id}&entity=menu`, { order: '5', name: 'Juice', description: 'd', price: '$3', 'data-t-redirect': '/data/entity.html' })).error, null);
    examples.copyDir(dir, remote);
    fs.rmSync(path.join(remote, '_sys', 'data.db'), { force: true });
    fs.mkdirSync(data);
    fs.copyFileSync(path.join(dir, '_sys', 'data.db'), path.join(data, 'data.db'));
    await visit(async (get) => { assert.ok((await get('menu.html')).includes('Juice')); assert.ok((await get('index.html')).includes('Sample Cafe')); });

    const site = (await s.server.studioData.fetch(`_sys/studio/records.json?project=${id}&entity=site`))[0];
    assert.strictEqual((await s.post(`/_sys/studio/records/update?project=${id}&entity=site&id=${encodeURIComponent(site.id)}`, { name: 'My shop', 'data-t-redirect': '/data/entity.html' })).error, null);
    assert.strictEqual((await s.post(`/_sys/studio/records/update?project=${id}&entity=menu&id=1`, { name: 'Espresso', 'data-t-redirect': '/data/entity.html' })).error, null);
    for (const f of fs.readdirSync(path.join(dir, '_sys', 'data'))) fs.copyFileSync(path.join(dir, '_sys', 'data', f), path.join(remote, '_sys', 'data', f));
    await visit(async (get) => {
        const home = await get('index.html'), menu = await get('menu.html');
        assert.ok(home.includes('My shop') && !home.includes('Sample Cafe'));
        assert.ok(menu.includes('Espresso') && menu.includes('Juice') && !menu.includes('>Coffee<'));
    });
});

test('a template never has a setting or a password', async () => {
    for (const id of IDS) {
        await s.op('create', { name: id, template: id });
        assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(root, id, '_sys', 'settings.json'), 'utf8'))).sort(), ['timeZone', 'version']);
    }
});

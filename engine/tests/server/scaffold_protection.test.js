// "Scaffold" of Studio: when the two pages are only for the administrator. Spec: docs/ja/studio.md (雛形), docs/ja/auth.md.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scanner = require('../../server/schema-scanner.cjs');
const { ADMIN, page, dom, write, stateOf, withSite } = require('../helpers/private.cjs');
const { registerProject, tempDir, removeTempDirs, startStudioServer } = require('../helpers/studio.cjs');

let studio;
after(removeTempDirs);

const form = (attrs, inputs = '<input type="email" name="email">', query = '') => `<form method="POST" action="/_sys/data/contacts.json${query}"${attrs}><input name="name">${inputs}<button>Send</button></form>`;
const PAGES = ['contacts/index.html', 'contacts/edit.html'];
let count = 0;
// Presses the button for a project of these files; returns the two pages and what the button answered
const make = async (files) => {
    const dir = write(tempDir(), files), id = `p${++count}`;
    await registerProject(studio.server, { id, name: id, path: dir, port: '0', status: 'stopped' });
    const answer = await studio.post(`/_sys/studio/scaffold?project=${id}&entity=contacts`, { 'data-t-redirect': '/data/index.html' });
    return { dir, answer, pages: PAGES.map(f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch (e) { return null; } }) };
};
const isProtected = async (files) => {
    const { answer, pages } = await make(files);
    assert.strictEqual(answer.error, null);
    const found = pages.map(html => dom(html).querySelectorAll('head > meta[name="bracify-access"][content="admin"]').length);
    assert.strictEqual(found[0], found[1], 'both pages or none');
    return found[0] === 1;
};
const PUBLIC = ' data-t-access="public"';
const READ = '<link data-t-source="c" href="/_sys/data/contacts.json" data-t-read="owner">';

const PASSWORD_FORM = (attrs) => page(form(attrs, '<input type="email" name="email"><input type="password" name="pass">'));
const NOTIFY = `${PUBLIC} data-t-notify`;
const made = {}; // the pages made for PASSWORD_FORM, for the sites below: one server runs at a time

describe('Studio', () => {
    before(async () => { studio = await startStudioServer(); });
    after(async () => { await studio.server.stop(); });

    test('public forms with an email field or data-t-notify', async () => {
        assert.strictEqual(await isProtected({ 'a.html': page(form(PUBLIC)) }), true, 'an email field');
        assert.strictEqual(await isProtected({ 'a.html': page(form(`${PUBLIC} data-t-notify`, '')) }), true, 'data-t-notify');
        assert.strictEqual(await isProtected({ 'a.html': page(form('')), 'b/c.html': page(form(PUBLIC, '') + form(PUBLIC)) }), true, 'one of several forms');
        assert.strictEqual(await isProtected({ 'a.html': page('<div data-t-include="_parts/form.html"></div>'), '_parts/form.html': form(PUBLIC) }), true, 'a form in a part');
    });

    test('forms for members only (#112)', async () => {
        assert.strictEqual(await isProtected({ 'a.html': page(form(' data-t-access="user"')) }), true);
        assert.strictEqual(await isProtected({ 'a.html': page(form(' data-t-access="user"', '<textarea name="comment"></textarea>')) }), false);
    });

    test('the other forms', async () => {
        assert.strictEqual(await isProtected({ 'a.html': page(form(PUBLIC, '<textarea name="comment"></textarea>')) }), false, 'comments');
        assert.strictEqual(await isProtected({ 'a.html': page(form(' data-t-notify')) }), false, 'only for the administrator');
        assert.strictEqual(await isProtected({ 'a.html': page(form(PUBLIC, '<input type="email" name="email"><input type="hidden" name="id">', '?_method=PUT')) }), false, 'an update form');
        assert.strictEqual(await isProtected({ 'a.html': page(form('', '') + form(PUBLIC).replace('contacts.json', 'orders.json')) }), false, 'a form of another entity');
        assert.strictEqual(await isProtected({ '_sys/data/contacts.json': [{ id: '1', email: 'a@example.com' }] }), false, 'no form at all');
    });

    test('the line is added for data with a data-t-read', async () => {
        assert.strictEqual(await isProtected({ 'a.html': page(form(''), READ) }), true);
        assert.strictEqual(await isProtected({ 'a.html': page(form(' data-t-access="user"', '')), 'b.html': page(form(' data-t-read="?"', '')) }), true);
    });

    test('the line is added when the forms cannot be read', async () => {
        const real = scanner.scanProjectWriteSchema;
        scanner.scanProjectWriteSchema = async () => { throw new Error('unreadable'); };
        try { assert.strictEqual(await isProtected({ 'a.html': page(form('', '')) }), true); } finally { scanner.scanProjectWriteSchema = real; }
    });

    test('the line is added when a folder cannot be opened', async () => {
        const real = fs.readdirSync;
        fs.readdirSync = (dir, ...rest) => {
            if (path.basename(String(dir)) === 'closed') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
            return real(dir, ...rest);
        };
        try { assert.strictEqual(await isProtected({ 'a.html': page(form(PUBLIC, '')), 'closed/b.html': page(form(PUBLIC)) }), true); } finally { fs.readdirSync = real; }
    });

    test('only the line is added, after the viewport; pages that are there are not written', async () => {
        const { dir } = await make({ 'a.html': page(form('')) });
        const contacts = scanner.scan(dir).find(e => e.entity === 'contacts');
        const plain = scanner.scaffoldFiles(contacts), admin = scanner.scaffoldFiles(contacts, { admin: true });
        assert.deepStrictEqual(scanner.scaffoldFiles(contacts, { admin: false }), plain);
        for (const f of PAGES) {
            assert.ok(!plain[f].includes('bracify-access'));
            assert.ok(admin[f].includes(`initial-scale=1.0">\n    ${ADMIN}\n    <title>`), f);
            assert.strictEqual(admin[f].replace(`    ${ADMIN}\n`, ''), plain[f]);
        }
        const { answer, pages } = await make({ 'a.html': page(form(PUBLIC)), 'contacts/edit.html': 'MINE' });
        assert.ok(answer.error);
        assert.deepStrictEqual(pages, [null, 'MINE']);
    });

    test('takesVisitorData', () => {
        const f = { kind: 'POST', access: 'public', notify: false, emailFields: ['email'] };
        assert.deepStrictEqual([undefined, null, [], [f], [{ ...f, emailFields: [] }], [{ ...f, emailFields: [], notify: true }], [{ ...f, kind: 'PUT' }], [{ ...f, access: 'admin' }], [{ ...f, access: 'user' }]].map(scanner.takesVisitorData),
            [false, false, false, true, false, true, false, false, true]);
    });

    test('a password field changes nothing about it', async () => {
        for (const attrs of [PUBLIC, NOTIFY]) {
            const { pages } = await make({ 'form.html': PASSWORD_FORM(attrs) });
            made[attrs] = Object.fromEntries(PAGES.map((f, i) => [f, pages[i]]));
            for (const html of pages) assert.ok(html.includes(ADMIN));
        }
    });
});

const RECORDS = [{ id: '1', name: 'Ann', email: 'ann@example.com', pass: 'PW-STORED' }];
const site = (attrs, options, fn) => withSite({ 'form.html': PASSWORD_FORM(attrs), ...made[attrs], '_sys/data/contacts.json': RECORDS }, options, fn);

test('the published site asks for the administrator password, the preview does not', async () => {
    await site(PUBLIC, { dev: false, admin: true }, async ({ ask, login }) => {
        const urls = ['/contacts/index.html', '/contacts/edit.html?id=1'];
        for (const url of urls) {
            const r = await ask(url);
            assert.strictEqual(r.status, 401, url);
            assert.ok(!r.body.includes('ann@example.com'));
        }
        const headers = await login();
        for (const url of urls) assert.ok((await ask(url, { headers })).body.includes('ann@example.com'), url);
    });
    await site(PUBLIC, { dev: true }, async ({ ask }) => assert.ok((await ask('/contacts/index.html')).body.includes('ann@example.com')));
});

test('a password field: its value is in the two pages, and saving it empty clears it', async () => {
    await site(PUBLIC, { dev: true }, async ({ ask, submit, record }) => {
        assert.strictEqual(stateOf((await ask('/contacts/index.html')).body).data.contacts[0].pass, 'PW-STORED');
        const input = dom((await ask('/contacts/edit.html?id=1')).body).querySelector('input[name="pass"]');
        assert.strictEqual(input.getAttribute('value'), 'PW-STORED');
        await submit('/contacts/edit.html?id=1', { name: 'Bob' });
        assert.deepStrictEqual([(await record('contacts')).name, (await record('contacts')).pass], ['Bob', 'PW-STORED']);
        await submit('/contacts/edit.html?id=1', { pass: '' });
        const { name, pass } = await record('contacts');
        assert.deepStrictEqual([name, pass || ''], ['Bob', '']);
    });
    await site(NOTIFY, { dev: true }, async ({ ask, submit, record }) => {
        for (const url of ['/contacts/index.html', '/contacts/edit.html?id=1']) assert.ok(!(await ask(url)).body.includes('PW-STORED'), url);
        await submit('/contacts/edit.html?id=1', { name: 'Bob' });
        assert.deepStrictEqual([(await record('contacts')).name, (await record('contacts')).pass], ['Bob', 'PW-STORED']);
    });
});

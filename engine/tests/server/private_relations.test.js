import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Relations (#57) and the fields a page does not get: whatever way leads to a record, its password is not there.
// Spec: docs/ja/data-api.md ("パスワードの項目"), docs/ja/attributes.md ("データの自動リレーション").
const require = createRequire(import.meta.url);
const { ADMIN, page, source, dom, rm, project, stateOf, withSite } = require('../helpers/private.cjs');
const { csr } = require('../core/helpers.cjs');
const staticBuild = require('../../server/static-build.cjs');

// Every secret value holds "zeta". Only the first record of each kind has one.
const DATA = {
    '_sys/data/teams.json': [{ id: 1, name: 'T' }],
    '_sys/data/users.json': [{ id: 1, name: 'Ann', team_id: 1, password: 'zeta-1' }, { id: 2, name: 'Bob', team_id: 1, parent_id: 1 }, { id: 3, name: 'Cat', parent_id: 2, password: 'zeta-3' }],
    '_sys/data/logs.json': [{ id: 1, user_id: 1 }, { id: 2, user_id: 2 }],
    '_sys/data/mails.json': [{ id: 1, name: 'M1', team_id: 1, password: 'zeta-m', photo: 'zeta-raw' }, { id: 2, name: 'M2', team_id: 1 }],
    '_sys/data/notes.json': [{ id: 1, mail_id: 1 }, { id: 2, mail_id: 2 }],
    '_sys/data/tokens.json': [{ id: 1, name: 'K', team_id: 1 }],
    'forms.html': page('<form method="POST" action="_sys/data/users.json"><input name="name"><input type="password" name="password"></form>'
        + '<form method="POST" action="_sys/data/mails.json" data-t-notify><input type="password" name="password"><input type="file" name="photo"></form>'
        + '<form method="POST" action="_sys/data/tokens.json"><input name="name"><input type="password" name="team_id"></form>')
};

// Every way to show a field of the record at `r`, to test it, to copy it into another field and to ask for data with it
const uses = (r) => `<p class="name">{${r}.name}</p>
<p class="shown">{${r}.password} {${r}.photo} {${r}.password | default: ''}</p><a title="{${r}.password}" data-x="{${r}.photo}"></a>
<i data-t-if="${r}.password">IF</i><i data-t-if="${r}.photo">IF</i><i data-t-if="{${r}.password}=zeta-1">IF</i><i class="no" data-t-if="!${r}.password">NO</i>
<p>{${r} | json}</p><div data-t-scope="${r}"><p class="shown">{password} {photo}</p></div>
<form method="POST" action="_sys/data/users.json?_method=PUT&amp;id=1"><input name="backup" value="{${r}.password}"></form>
<div>${source('found', `users?name={${r}.password}&_sort={${r}.photo}`)}<p>{found | json}</p></div>`;
const rows = (list, r) => `<div data-t-list="${list}"><div data-t-if="${r}">${uses(r)}</div></div>`;
const nested = (outer, inner) => `<div data-t-list="${outer}"><div data-t-list="${inner}">${uses(inner)}</div></div>`;

// [file, sources, body, the names it reaches]
const WAYS = [
    ['reverse', source('teams', 'teams') + source('users', 'users'), nested('teams', 'teams.users'), ['Ann', 'Bob']],
    ['reverse-other-name', source('teams', 'teams') + source('people', 'users'), nested('teams', 'teams.users'), ['Ann', 'Bob']],
    ['forward', source('logs', 'logs') + source('users', 'users'), rows('logs', 'logs.user'), ['Ann', 'Bob']],
    ['forward-other-name', source('logs', 'logs') + source('people', 'users'), rows('logs', 'logs.user'), ['Ann', 'Bob']],
    ['parent', source('users', 'users'), rows('users', 'users.parent'), ['Ann', 'Bob']],
    ['children', source('users', 'users'), nested('users', 'users.children'), ['Bob', 'Cat']],
    ['chain', source('teams', 'teams') + source('users', 'users'), nested('teams', 'teams.users').replaceAll('teams.users.', 'teams.users.children.parent.'), ['Ann', 'Bob']],
    ['notifies', source('teams', 'teams') + source('mails', 'mails'), nested('teams', 'teams.mails'), ['M1', 'M2']],
    ['notifies-forward', source('notes', 'notes') + source('post', 'mails'), rows('notes', 'notes.mail'), ['M1', 'M2']]
];
const FILES = { ...DATA };
for (const [name, head, body] of WAYS) FILES[name + '.html'] = page(body, head);
FILES['key.html'] = page('<p>{teams.tokens._length}|{tokens.name}|{tokens.team.name}|{tokens.team_id}</p>', source('teams', 'teams') + source('tokens', 'tokens'));

const texts = (doc, sel) => [...doc.querySelectorAll(sel)].map(e => e.textContent.trim());
function check(html, doc, name, names) {
    assert.ok(!html.includes('zeta'), name);
    assert.deepStrictEqual(texts(doc, '.name'), names, name);
    assert.deepStrictEqual(new Set(texts(doc, '.shown')), new Set(['']), name);
    assert.deepStrictEqual(texts(doc, 'i'), names.map(() => 'NO'), `${name}: the same whether there is a password or not`);
}

test('no way to a record shows its password or a file value: server, page state, log, and in the browser', async () => {
    for (const dev of [true, false]) await withSite(FILES, { dev, admin: true }, async ({ ask, logs }) => {
        for (const [name, , , names] of WAYS) {
            const { status, body } = await ask(`/${name}.html`);
            assert.strictEqual(status, 200);
            check(body, dom(body), name, names);
            assert.doesNotMatch(JSON.stringify(stateOf(body).data), /password|photo/, name);
            // A copy of it into another field is not sent, whatever way it came
            assert.deepStrictEqual([...dom(body).querySelectorAll('[name="backup"]')].map(e => e.disabled), names.map(() => true), name);
            if (!dev) continue;
            const c = await csr(body, { url: `http://localhost/${name}.html` });
            try { check(c.document.documentElement.outerHTML, c.document, name + ' (browser)', names); } finally { c.cleanup(); }
        }
        // A foreign key that is a password field leads nowhere
        const key = (await ask('/key.html')).body;
        assert.strictEqual(dom(key).querySelector('p').textContent, '|K||');
        assert.doesNotMatch(JSON.stringify(stateOf(key).data), /team_id/);
        assert.ok(!logs.join('\n').includes('zeta'));
    });
});

test('no way to a record shows its password or a file value: static build', async () => {
    const root = project(FILES), out = project({}), warned = [];
    try {
        const result = await staticBuild.build({ inputDir: root, outputDir: out, warn: (l) => warned.push(l) });
        assert.deepStrictEqual(result.errors, []);
        const read = (f) => fs.readFileSync(path.join(out, f), 'utf8');
        for (const [name, , , names] of WAYS) check(read(name + '.html'), dom(read(name + '.html')), name, names);
        assert.strictEqual(dom(read('key.html')).querySelector('p').textContent, '|K||');
        assert.ok(!warned.join('\n').includes('zeta'));
    } finally { rm(root); rm(out); }
});

test('a page of the administrator still gets them, through a relation too; never those of an entity that notifies', async () => {
    const [reverse, , , , , , , notifies] = WAYS;
    const files = { ...DATA, 'admin.html': page(reverse[2], ADMIN + reverse[1]), 'inbox.html': page(notifies[2], ADMIN + notifies[1]) };
    await withSite(files, { admin: true }, async ({ ask, login }) => {
        const headers = await login();
        assert.strictEqual((await ask('/admin.html')).status, 401);
        const doc = dom((await ask('/admin.html', { headers })).body);
        assert.deepStrictEqual(texts(doc, '.shown').map(t => t.split(/\s/)[0]), ['zeta-1', 'zeta-1', '', '']);
        assert.doesNotMatch((await ask('/inbox.html', { headers })).body, /zeta-m|zeta-raw/); // the users it asks for are shown
    });
});

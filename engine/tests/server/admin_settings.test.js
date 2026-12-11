import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #106: admin password in the Studio settings screen and route (docs/ja/auth.md, studio.md, settings.md).
// Same setup as project_settings.test.js: a Studio copy served with manageProjects, the user project registered in it.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const auth = require('../../server/auth.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
const restoreEnv = () => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; };
delete process.env[ENV];
after(restoreEnv);

const PW = 'studio-secret-1';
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
const settingsFile = (dir) => path.join(dir, '_sys', 'settings.json');
const writeSettings = (dir, content) => {
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(settingsFile(dir), typeof content === 'string' ? content : JSON.stringify(content));
};
const readRaw = (dir) => { try { return fs.readFileSync(settingsFile(dir), 'utf8'); } catch { return ''; } };
const readSettings = (dir) => { try { return JSON.parse(readRaw(dir)); } catch { return {}; } };

let tmpRoot, studioDir, userDir, server, base;
let ready = null;
const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString()
});
const setup = () => ready || (ready = (async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-admin-set-'));
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    fs.writeFileSync(path.join(studioDir, 'probe-settings.html'),
        '<html><head><link data-t-source="s" href="_sys/studio/settings.json?project={?project}"></head><body><p>x</p></body></html>');
    userDir = path.join(tmpRoot, 'user-proj');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'index.html'), '<html><body>hi</body></html>');
    server = new EngineServer(0, () => { }, { sqlite3, manageProjects: true });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
    await post('/_sys/data/projects.json', { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });
})());
after(async () => {
    restoreEnv();
    if (!ready) return;
    try { await server.stop(); } catch (e) { console.error('cleanup server.stop failed:', e.message); }
    await rmDir(tmpRoot);
});

const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const page = async (p) => (await fetch(base + p)).text();
const source = async () => {
    const html = await page('/probe-settings.html?project=u');
    const m = html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s);
    assert.ok(m, 'state embedded');
    return JSON.parse(m[1]).data.s;
};
const SAVE = '/_sys/studio/settings?project=u';
const BACK = '/settings.html?project=u';
const save = (fields) => post(SAVE, { 'data-t-redirect': BACK, ...fields });
const inputOf = (html, name) => (html.match(/<input\b[^>]*>/g) || []).find(i => new RegExp(`name="${name}"`).test(i));

test('#106 Studio save: adminPassword is stored as a scrypt hash, never in clear', async (t) => {
    await setup();
    await t.test('a valid password writes adminPasswordHash and redirects without error', async () => {
        fs.rmSync(settingsFile(userDir), { force: true });
        const r = await save({ adminPassword: PW });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), BACK);
        assert.strictEqual(errOf(r), null);
        const s = readSettings(userDir);
        assert.strictEqual(typeof s.adminPasswordHash, 'string');
        assert.match(s.adminPasswordHash, /^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
        assert.strictEqual(auth.verifyPassword(PW, s.adminPasswordHash), true, 'the hash verifies');
        assert.strictEqual(auth.verifyPassword('not-the-password', s.adminPasswordHash), false);
        assert.strictEqual(s.version, 1);
        assert.ok(!readRaw(userDir).includes(PW), 'the plain password is never written');
        assert.ok(!('adminPassword' in s), 'the form field itself is not stored');
    });

    await t.test('saving a new password replaces the hash', async () => {
        const before = readSettings(userDir).adminPasswordHash;
        await save({ adminPassword: 'second-secret-2' });
        const after = readSettings(userDir).adminPasswordHash;
        assert.notStrictEqual(after, before);
        assert.strictEqual(auth.verifyPassword('second-secret-2', after), true);
        assert.strictEqual(auth.verifyPassword(PW, after), false);
    });

    await t.test('a short password (< 8) gives ?error= and saves nothing', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 11 });
        const before = readRaw(userDir);
        for (const pw of ['short', '1234567', 'abc']) {
            const r = await save({ adminPassword: pw, maxLimit: '99' });
            assert.strictEqual(r.status, 303, pw);
            assert.ok(errOf(r), `error for ${pw}: ${loc(r)}`);
            assert.ok(loc(r).startsWith(BACK), loc(r));
            assert.ok(!errOf(r).includes(pw), 'the error does not echo the password');
            assert.strictEqual(readRaw(userDir), before, `file unchanged after ${pw} (maxLimit too)`);
        }
        // exactly 8 is fine
        assert.strictEqual(errOf(await save({ adminPassword: '12345678' })), null);
        assert.ok(readSettings(userDir).adminPasswordHash);
    });

    await t.test('empty (or whitespace-free empty) keeps the current hash', async () => {
        await save({ adminPassword: PW });
        const h = readSettings(userDir).adminPasswordHash;
        const r = await save({ adminPassword: '' });
        assert.strictEqual(errOf(r), null);
        assert.strictEqual(readSettings(userDir).adminPasswordHash, h);
        const r2 = await save({ maxLimit: '5' });
        assert.strictEqual(readSettings(userDir).adminPasswordHash, h, 'a save without the field keeps it');
        assert.strictEqual(readSettings(userDir).maxLimit, 5);
    });

    await t.test('removeAdminPassword deletes the hash; removal wins over a new password', async () => {
        await save({ adminPassword: PW });
        assert.ok(readSettings(userDir).adminPasswordHash);
        const r = await save({ removeAdminPassword: 'on' });
        assert.strictEqual(errOf(r), null);
        assert.ok(!('adminPasswordHash' in readSettings(userDir)));

        await save({ adminPassword: PW });
        const both = await save({ adminPassword: 'brand-new-pass', removeAdminPassword: 'on' });
        assert.strictEqual(errOf(both), null);
        assert.ok(!('adminPasswordHash' in readSettings(userDir)), 'removal wins');
    });

    await t.test('unknown keys and maxLimit are kept when the password changes or is removed', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 42, futureThing: { a: [1, 2] }, other: 'x' });
        await save({ adminPassword: PW });
        let s = readSettings(userDir);
        assert.strictEqual(s.maxLimit, 42);
        assert.deepStrictEqual(s.futureThing, { a: [1, 2] });
        assert.strictEqual(s.other, 'x');
        assert.ok(s.adminPasswordHash);
        await save({ removeAdminPassword: '1' });
        s = readSettings(userDir);
        assert.strictEqual(s.maxLimit, 42);
        assert.deepStrictEqual(s.futureThing, { a: [1, 2] });
        assert.ok(!('adminPasswordHash' in s));
    });

    await t.test('the hash itself cannot be posted in (adminPasswordHash in the body is ignored)', async () => {
        writeSettings(userDir, { version: 1 });
        const forged = auth.hashPassword('forged-password');
        await save({ adminPasswordHash: forged, maxLimit: '3' });
        assert.ok(!('adminPasswordHash' in readSettings(userDir)));
    });

    await t.test('cross-origin POST is refused and saves nothing', async () => {
        writeSettings(userDir, { version: 1 });
        const r = await save({ adminPassword: PW });
        assert.strictEqual(r.status, 303);
        const evil = await post(SAVE, { adminPassword: 'evil-password-1', 'data-t-redirect': BACK }, { Origin: 'http://evil.example' });
        assert.strictEqual(evil.status, 403);
        assert.ok(auth.verifyPassword(PW, readSettings(userDir).adminPasswordHash));
    });

    await t.test('no leftover temp file in _sys', async () => {
        await save({ adminPassword: PW });
        await save({ adminPassword: 'x' });
        assert.deepStrictEqual(fs.readdirSync(path.join(userDir, '_sys')).filter(f => /\.tmp$/.test(f)), []);
    });
});

test('#106 Studio data source: Set / Not set, never the hash or the password', async (t) => {
    await setup();
    delete process.env[ENV];
    try {
        await t.test('not set', async () => {
            fs.rmSync(settingsFile(userDir), { force: true });
            const s = await source();
            assert.strictEqual(s.adminPasswordSet, false);
            assert.strictEqual(s.env.adminPassword, '');
            assert.ok(!('adminPasswordHash' in s));
        });

        await t.test('set: true, and neither the hash nor the password appears anywhere in the source', async () => {
            await save({ adminPassword: PW });
            const hash = readSettings(userDir).adminPasswordHash;
            const s = await source();
            assert.strictEqual(s.adminPasswordSet, true);
            assert.ok(!('adminPasswordHash' in s));
            const json = JSON.stringify(s);
            assert.ok(!json.includes(hash) && !json.includes(PW) && !json.includes('scrypt$'), json);
            // also not through the raw SSR state of the probe page
            const html = await page('/probe-settings.html?project=u');
            assert.ok(!html.includes(hash) && !html.includes(PW));
        });

        await t.test('an invalid hash in the file counts as not set', async () => {
            writeSettings(userDir, { version: 1, adminPasswordHash: 'not-a-hash' });
            assert.strictEqual((await source()).adminPasswordSet, false);
        });

        await t.test('env.adminPassword names the variable when it is set and valid', async () => {
            await save({ adminPassword: PW });
            process.env[ENV] = 'env-secret-1';
            let s = await source();
            assert.strictEqual(s.env.adminPassword, ENV);
            assert.ok(!JSON.stringify(s).includes('env-secret-1'), 'the env password is never exposed');
            process.env[ENV] = 'short';
            s = await source();
            assert.strictEqual(s.env.adminPassword, '', 'a too-short value is not an override');
            process.env[ENV] = '';
            assert.strictEqual((await source()).env.adminPassword, '');
            // an env password alone does not make the file setting "set"
            writeSettings(userDir, { version: 1 });
            process.env[ENV] = 'env-secret-1';
            s = await source();
            assert.strictEqual(s.adminPasswordSet, false);
            assert.strictEqual(s.env.adminPassword, ENV);
        });
    } finally { delete process.env[ENV]; }
});

test('#106 Studio settings page: admin password section', async (t) => {
    await setup();
    delete process.env[ENV];
    try {
        await t.test('has a password input (autocomplete=new-password, never prefilled) and the remove checkbox', async () => {
            writeSettings(userDir, { version: 1 });
            const html = await page(BACK);
            const input = inputOf(html, 'adminPassword');
            assert.ok(input, 'input name="adminPassword"');
            assert.match(input, /type="password"/);
            assert.match(input, /autocomplete="new-password"/);
            assert.ok(!/value="[^"]+"/.test(input), 'not prefilled: ' + input);
            const box = inputOf(html, 'removeAdminPassword');
            assert.ok(box, 'checkbox name="removeAdminPassword"');
            assert.match(box, /type="checkbox"/);
            assert.ok(/Remove the admin password/.test(html), 'checkbox label');
            const forms = (html.match(/<form\b[^>]*>/g) || []).filter(f => /action="\/_sys\/studio\/settings\?project=u"/.test(f));
            assert.strictEqual(forms.length, 1, 'one form carries maxLimit and the admin password');
            assert.ok(!html.includes('{settings') && !html.includes('{project'), 'no unresolved placeholders');
        });

        await t.test('shows Not set / set state and never the hash or the password', async () => {
            writeSettings(userDir, { version: 1 });
            const unset = await page(BACK);
            assert.ok(unset.includes('Not set'), 'Not set shown');
            await save({ adminPassword: PW });
            const hash = readSettings(userDir).adminPasswordHash;
            const set = await page(BACK);
            assert.notStrictEqual(set, unset, 'the page differs once a password is set');
            assert.ok(!set.includes('Not set'), 'no "Not set" when set');
            assert.ok(!set.includes(hash) && !set.includes(PW) && !set.includes('scrypt$'), 'no hash / password in the page');
            assert.ok(!/value="[^"]+"/.test(inputOf(set, 'adminPassword')), 'the field stays empty');
        });

        await t.test('the failed save error is shown (short password) and the password is not echoed', async () => {
            writeSettings(userDir, { version: 1 });
            const r = await save({ adminPassword: 'tiny' });
            assert.ok(errOf(r));
            const html = await page(loc(r));
            assert.ok(html.includes(errOf(r)), 'error shown');
            assert.ok(!html.includes('Saved.'));
        });

        await t.test('the env override notice names BRACIFY_ADMIN_PASSWORD only while the variable is valid', async () => {
            writeSettings(userDir, { version: 1 });
            const without = await page(BACK);
            assert.ok(!without.includes(ENV), 'no notice without the variable');
            process.env[ENV] = 'env-secret-1';
            const withEnv = await page(BACK);
            assert.ok(withEnv.includes(ENV), 'notice names the env var');
            assert.ok(!withEnv.includes('env-secret-1'), 'never the value');
            process.env[ENV] = 'short';
            assert.ok(!(await page(BACK)).includes(ENV), 'too short is not an override');
        });
    } finally { delete process.env[ENV]; }
});

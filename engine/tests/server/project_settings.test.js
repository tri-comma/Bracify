import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Issue #118: project settings file (<project>/_sys/settings.json) and the Studio settings screen.
// Spec: docs/ja/settings.md ("設定の保存先と読み込み"), docs/ja/studio.md, docs/ja/system-variables.md.
// Everything is tested over HTTP (no internal module names), so the implementation structure is free.

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const ENV = 'BRACIFY_MAX_LIMIT';
const savedEnv = process.env[ENV];
const restoreEnv = () => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; };
after(restoreEnv);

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
const el = (html, id) => (html.match(new RegExp(`<[a-z]+ id="${id}"[^>]*>([\\s\\S]*?)</`)) || [])[1];

const settingsFile = (dir) => path.join(dir, '_sys', 'settings.json');
const writeSettings = (dir, content) => {
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(settingsFile(dir), typeof content === 'string' ? content : JSON.stringify(content));
};
const readSettings = (dir) => {
    try { return JSON.parse(fs.readFileSync(settingsFile(dir), 'utf8')); } catch { return {}; }
};

// ---------------------------------------------------------------------------------------------
// 1 + 2: the _limit cap follows env > settings file > 1000, re-read per request, on a project server
// ---------------------------------------------------------------------------------------------
const TOTAL = 1100; // > 1000 so that "default 1000" and "no cap" are distinguishable

// Keys of effective / defaults: every registry setting that is on the Studio screen (#108 added the mail ones, #107 uploadMaxMB)
const SCREEN_KEYS = ['autoreplySubject', 'autoreplyText', 'feedCacheMinutes', 'mailFrom', 'mailService', 'maxLimit', 'members', 'notifyTo', 'publicMaxRecords', 'publicPerDay', 'publicPerMinute', 'smtpHost', 'smtpPort', 'smtpSecurity', 'smtpUser', 'timeZone', 'uploadMaxMB'];

test('#118 settings file drives the SSR _limit cap', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-ps-cap-'));
    fs.writeFileSync(path.join(dir, 'cap.html'),
        '<html><head><link data-t-source="s" href="_sys/data/items.json?_limit={?_limit}"></head>' +
        '<body><p id="c">{s._length}/{s._total}</p></body></html>');
    // Bulk seed: _sys/data/items.json is imported in one transaction when the project DB is first opened
    fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'data', 'items.json'),
        JSON.stringify(Array.from({ length: TOTAL }, (_, i) => ({ id: 'k' + (i + 1), n: i + 1 }))));
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3 });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    delete process.env[ENV];
    try {
        const count = async (limit = 5000) => el(await (await fetch(`${base}/cap.html?_limit=${limit}`)).text(), 'c');

        await t.test('no file, no env: default cap 1000', async () => {
            assert.strictEqual(await count(), `1000/${TOTAL}`);
        });

        await t.test('maxLimit in the file is used', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            assert.strictEqual(await count(), `5/${TOTAL}`);
            assert.strictEqual(await count(2), `2/${TOTAL}`, 'below the cap is untouched');
        });

        await t.test('file changes apply to the next request without restart', async () => {
            writeSettings(dir, JSON.stringify({ version: 1, maxLimit: 5 }) + ' '.repeat(3));
            assert.strictEqual(await count(), `5/${TOTAL}`);
            await sleep(60); // coarse-mtime file systems: size differs as well
            writeSettings(dir, JSON.stringify({ version: 1, maxLimit: 2 }) + ' '.repeat(6));
            assert.strictEqual(await count(), `2/${TOTAL}`, 'new value');
            await sleep(60); // coarse-mtime file systems: size differs as well
            writeSettings(dir, JSON.stringify({ version: 1, maxLimit: 300 }) + ' '.repeat(9));
            assert.strictEqual(await count(), `300/${TOTAL}`, 'new value again');
            await sleep(60); // coarse-mtime file systems: size differs as well
            fs.rmSync(settingsFile(dir));
            assert.strictEqual(await count(), `1000/${TOTAL}`, 'file removed = default again');
            await sleep(60); // coarse-mtime file systems: size differs as well
            writeSettings(dir, JSON.stringify({ version: 1, maxLimit: 7 }) + ' '.repeat(12));
            assert.strictEqual(await count(), `7/${TOTAL}`, 'file created later');
        });

        await t.test('maxLimit 0 in the file disables the cap', async () => {
            writeSettings(dir, { version: 1, maxLimit: 0 });
            assert.strictEqual(await count(), `${TOTAL}/${TOTAL}`);
        });

        await t.test('a broken file or an invalid value falls back to the default', async () => {
            const bad = ['{ not json', '', '[]', 'null', { maxLimit: -1 }, { maxLimit: 1.5 }, { maxLimit: '5' }, { maxLimit: 'abc' },
                { maxLimit: null }, { maxLimit: true }, { maxLimit: 1e300 }];
            for (const content of bad) {
                writeSettings(dir, content);
                await sleep(30);
                assert.strictEqual(await count(), `1000/${TOTAL}`, JSON.stringify(content));
            }
        });

        await t.test('priority: a valid env var beats the file', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            try {
                process.env[ENV] = '3';
                assert.strictEqual(await count(), `3/${TOTAL}`, 'env wins');
                process.env[ENV] = '0';
                assert.strictEqual(await count(), `${TOTAL}/${TOTAL}`, 'env 0 (valid) disables the cap even if the file has a cap');
                process.env[ENV] = '2000';
                assert.strictEqual(await count(), `${TOTAL}/${TOTAL}`, 'env raises the cap');
            } finally { delete process.env[ENV]; }
        });

        await t.test('priority: an invalid env var is ignored and the file is used', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            try {
                for (const v of ['abc', '-1', '1.5', '']) {
                    process.env[ENV] = v;
                    assert.strictEqual(await count(), `5/${TOTAL}`, `env=${JSON.stringify(v)}`);
                }
                // invalid env and invalid file -> default
                writeSettings(dir, { version: 1, maxLimit: -3 });
                process.env[ENV] = 'abc';
                assert.strictEqual(await count(), `1000/${TOTAL}`);
            } finally { delete process.env[ENV]; }
        });

        await t.test('env value with surrounding whitespace is used, trailing garbage is ignored', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            try {
                process.env[ENV] = ' 500';
                assert.strictEqual(await count(), `500/${TOTAL}`, '" 500" = 500');
                process.env[ENV] = '500abc';
                assert.strictEqual(await count(), `5/${TOTAL}`, '"500abc" ignored -> file value');
                process.env[ENV] = '+5';
                assert.strictEqual(await count(), `5/${TOTAL}`, '"+5" ignored');
            } finally { delete process.env[ENV]; }
        });

        await t.test('a broken file warns once over several requests, again after it changes', async () => {
            const warns = () => logs.filter(l => l.includes('settings.json') && /Settings/.test(l)).length;
            writeSettings(dir, '{ broken one');
            await count();
            const base0 = warns();
            await count(); await count(); await count();
            assert.strictEqual(warns(), base0, 'no extra warning per request');
            assert.ok(base0 >= 1, 'warned at least once');
            await sleep(60);
            writeSettings(dir, '{ broken two, longer');
            await count(); await count();
            assert.strictEqual(warns(), base0 + 1, 'one more warning after the file changed');
        });

        await t.test('an invalid env value warns once over several requests; empty or valid does not warn', async () => {
            const warns = () => logs.filter(l => l.includes(ENV)).length;
            writeSettings(dir, { version: 1, maxLimit: 5 });
            const before = warns();
            try {
                process.env[ENV] = '';
                await count(); await count();
                assert.strictEqual(warns(), before, 'empty env does not warn');
                process.env[ENV] = '500abc';
                await count(); await count(); await count();
                assert.strictEqual(warns(), before + 1, 'one warning for the invalid value');
                process.env[ENV] = '7';
                await count();
                assert.strictEqual(warns(), before + 1, 'valid value does not warn');
            } finally { delete process.env[ENV]; }
        });

        await t.test('path variants of /_sys/settings.json do not return the file', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            for (const p of ['/_SYS/settings.json', '/%5Fsys/settings.json', '/%5FSYS/settings.json', '/_sys%2Fsettings.json']) {
                const r = await fetch(base + p);
                const body = await r.text();
                assert.ok(r.status >= 400 && r.status < 500, `${p} -> ${r.status}`);
                assert.ok(!body.includes('maxLimit'), `${p} leaked`);
            }
        });

        await t.test('regression guard: GET /_sys/settings.json is blocked with 403', async () => {
            writeSettings(dir, { version: 1, maxLimit: 5 });
            const r = await fetch(`${base}/_sys/settings.json`);
            assert.strictEqual(r.status, 403);
            const body = await r.text();
            assert.ok(!body.includes('maxLimit'), 'content is not leaked');
        });
    } finally {
        restoreEnv();
        await server.stop();
        await rmDir(dir);
    }
});

// ---------------------------------------------------------------------------------------------
// 3 + 4 + 5: Studio save route, SSR data source and settings page (system server, manageProjects)
// ---------------------------------------------------------------------------------------------
let tmpRoot, studioDir, userDir, server, base;
let ready = null;
const setup = () => ready || (ready = (async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-ps-'));
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    // probe page exposing the SSR source as embedded state
    fs.writeFileSync(path.join(studioDir, 'probe-settings.html'),
        '<html><head><link data-t-source="s" href="_sys/studio/settings.json?project={?project}"></head><body><p>x</p></body></html>');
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

const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString()
});
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const page = async (p) => (await fetch(base + p)).text();
const source = async (project = 'u') => {
    const html = await page('/probe-settings.html?project=' + project);
    const m = html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s);
    assert.ok(m, 'state embedded');
    return JSON.parse(m[1]).data.s;
};

const SAVE = '/_sys/studio/settings?project=u';
const BACK = '/settings.html?project=u';

test('#118 Studio save route', async (t) => {
    await setup();
    delete process.env[ENV];

    await t.test('valid value is written as a number with version 1; redirect to data-t-redirect', async () => {
        fs.rmSync(settingsFile(userDir), { force: true });
        const r = await post(SAVE, { maxLimit: '500', 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), BACK);
        assert.strictEqual(errOf(r), null);
        const s = readSettings(userDir);
        assert.strictEqual(s.maxLimit, 500, 'a number, not a string');
        assert.strictEqual(s.version, 1);
    });

    await t.test('0 is valid (no cap) and stays in the file', async () => {
        const r = await post(SAVE, { maxLimit: '0', 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(errOf(r), null);
        assert.strictEqual(readSettings(userDir).maxLimit, 0);
    });

    await t.test('falls back to the Referer when data-t-redirect is absent', async () => {
        const r = await post(SAVE, { maxLimit: '40' }, { Referer: base + BACK });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(loc(r), BACK);
        assert.strictEqual(readSettings(userDir).maxLimit, 40);
    });

    await t.test('empty input removes the key (back to the default)', async () => {
        await post(SAVE, { maxLimit: '123', 'data-t-redirect': BACK });
        assert.strictEqual(readSettings(userDir).maxLimit, 123);
        const r = await post(SAVE, { maxLimit: '', 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(errOf(r), null);
        assert.ok(!('maxLimit' in readSettings(userDir)), 'key removed');
        assert.strictEqual((await source()).effective.maxLimit, 1000);
    });

    await t.test('invalid input saves nothing and redirects back with ?error=', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 11 });
        for (const v of ['abc', '-1', '1.5', '1e3', '0x10', '9999999999999999999', '5 5']) {
            const r = await post(SAVE, { maxLimit: v, 'data-t-redirect': BACK });
            assert.strictEqual(r.status, 303, v);
            assert.ok(errOf(r), `error for ${JSON.stringify(v)}: ${loc(r)}`);
            assert.ok(loc(r).startsWith(BACK), loc(r));
            assert.strictEqual(readSettings(userDir).maxLimit, 11, `unchanged after ${JSON.stringify(v)}`);
        }
    });

    await t.test('unknown keys already in the file are kept', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 1, futureThing: { a: [1, 2] }, other: 'x' });
        const r = await post(SAVE, { maxLimit: '9', 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        const s = readSettings(userDir);
        assert.strictEqual(s.maxLimit, 9);
        assert.deepStrictEqual(s.futureThing, { a: [1, 2] });
        assert.strictEqual(s.other, 'x');
        assert.strictEqual(s.version, 1);
        // clearing keeps them as well
        await post(SAVE, { maxLimit: '', 'data-t-redirect': BACK });
        const s2 = readSettings(userDir);
        assert.ok(!('maxLimit' in s2));
        assert.deepStrictEqual(s2.futureThing, { a: [1, 2] });
    });

    await t.test('unknown body fields are not written to the file', async () => {
        writeSettings(userDir, { version: 1 });
        await post(SAVE, { maxLimit: '8', evil: 'x', 'x.y': '1', __proto__: 'p', 'data-t-redirect': BACK });
        const s = readSettings(userDir);
        assert.strictEqual(s.maxLimit, 8);
        assert.ok(!('evil' in s) && !('x' in s) && !('data-t-redirect' in s), JSON.stringify(s));
        assert.deepStrictEqual(Object.keys(s).sort(), ['maxLimit', 'version']);
    });

    await t.test('saved value takes effect on a server for that project without restart (file is what the cap reads)', async () => {
        await post(SAVE, { maxLimit: '42', 'data-t-redirect': BACK });
        assert.strictEqual((await source()).effective.maxLimit, 42);
    });

    await t.test('unknown project: nothing written, error redirect', async () => {
        const r = await post('/_sys/studio/settings?project=nope', { maxLimit: '5', 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.ok(errOf(r));
    });

    await t.test('cross-origin POST is refused with 403 and writes nothing', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 11 });
        const r = await post(SAVE, { maxLimit: '1', 'data-t-redirect': BACK }, { Origin: 'http://evil.example' });
        assert.strictEqual(r.status, 403);
        assert.strictEqual(readSettings(userDir).maxLimit, 11);
        const ok = await post(SAVE, { maxLimit: '12', 'data-t-redirect': BACK }, { Origin: base });
        assert.strictEqual(ok.status, 303, 'same origin works');
        assert.strictEqual(readSettings(userDir).maxLimit, 12);
    });

    await t.test('no .settings.*.tmp file is left in _sys after a save', async () => {
        await post(SAVE, { maxLimit: '77', 'data-t-redirect': BACK });
        await post(SAVE, { maxLimit: 'bad', 'data-t-redirect': BACK });
        const left = fs.readdirSync(path.join(userDir, '_sys')).filter(f => /^\.settings\..*\.tmp$/.test(f));
        assert.deepStrictEqual(left, []);
    });

    await t.test('whitespace-only input resets the setting like empty input', async () => {
        writeSettings(userDir, { version: 1, maxLimit: 11 });
        const r = await post(SAVE, { maxLimit: '   ', 'data-t-redirect': BACK });
        assert.strictEqual(errOf(r), null);
        assert.ok(!('maxLimit' in readSettings(userDir)));
    });

    await t.test('JSON body: null resets; array, boolean and object are errors that leave the file unchanged', async () => {
        const json = (v) => fetch(base + SAVE, {
            method: 'POST', redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ maxLimit: v, 'data-t-redirect': BACK })
        });
        writeSettings(userDir, { version: 1, maxLimit: 11 });
        for (const v of [[1], true, {}]) {
            const r = await json(v);
            assert.strictEqual(r.status, 303, JSON.stringify(v));
            assert.ok(errOf(r), `error for ${JSON.stringify(v)}`);
            assert.strictEqual(readSettings(userDir).maxLimit, 11, `unchanged after ${JSON.stringify(v)}`);
        }
        const ok = await json(null);
        assert.strictEqual(ok.status, 303);
        assert.strictEqual(errOf(ok), null);
        assert.ok(!('maxLimit' in readSettings(userDir)), 'null resets');
        const num = await json(25);
        assert.strictEqual(errOf(num), null);
        assert.strictEqual(readSettings(userDir).maxLimit, 25, 'a JSON number is accepted');
    });

    await t.test('the route is 404 on a server without manageProjects', async () => {
        const plain = new EngineServer(0, () => { }, { sqlite3 });
        await plain.start();
        await plain.setCurrentProjectPath(studioDir);
        try {
            writeSettings(userDir, { version: 1, maxLimit: 11 });
            const r = await fetch(`http://localhost:${plain.port}${SAVE}`, {
                method: 'POST', redirect: 'manual',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ maxLimit: '1' }).toString()
            });
            assert.strictEqual(r.status, 404);
            assert.strictEqual(readSettings(userDir).maxLimit, 11);
        } finally {
            await plain.stop();
            await server.setCurrentProjectPath(studioDir);
        }
    });
});

test('#118 Studio SSR data source _sys/studio/settings.json', async (t) => {
    await setup();
    delete process.env[ENV];
    try {
        await t.test('nothing saved: undefined maxLimit, effective = default', async () => {
            fs.rmSync(settingsFile(userDir), { force: true });
            const s = await source();
            assert.strictEqual(s.maxLimit, undefined);
            // #124 added publicPerMinute / publicPerDay / publicMaxRecords: maxLimit itself is unchanged
            assert.strictEqual(s.effective.maxLimit, 1000);
            assert.strictEqual(s.defaults.maxLimit, 1000);
            assert.strictEqual(s.env.maxLimit, '');
            assert.strictEqual(s.env.adminPassword, '');
            // #108: the registry grew (mail and auto-reply settings); webhookUrl has no screen, so it is never described
            assert.deepStrictEqual(Object.keys(s.effective).sort(), SCREEN_KEYS);
            assert.deepStrictEqual(Object.keys(s.defaults).sort(), SCREEN_KEYS);
        });

        await t.test('saved value is reported and effective', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 500 });
            const s = await source();
            assert.strictEqual(s.maxLimit, 500);
            assert.strictEqual(s.effective.maxLimit, 500);
            assert.strictEqual(s.defaults.maxLimit, 1000);
            assert.strictEqual(s.env.maxLimit, '');
        });

        await t.test('saved 0 is reported (no cap)', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 0 });
            const s = await source();
            assert.strictEqual(s.maxLimit, 0);
            assert.strictEqual(s.effective.maxLimit, 0);
        });

        await t.test('a valid env var overrides: env.maxLimit is the variable name, effective follows env, saved value still shown', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 500 });
            process.env[ENV] = '50';
            const s = await source();
            assert.strictEqual(s.env.maxLimit, ENV);
            assert.strictEqual(s.effective.maxLimit, 50);
            assert.strictEqual(s.maxLimit, 500);
        });

        await t.test('an invalid env var is not reported as an override', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 500 });
            for (const v of ['abc', '-2', '']) {
                process.env[ENV] = v;
                const s = await source();
                assert.strictEqual(s.env.maxLimit, '', v);
                assert.strictEqual(s.effective.maxLimit, 500, v);
            }
        });

        await t.test('broken file: default, no crash', async () => {
            delete process.env[ENV];
            writeSettings(userDir, '{ not json');
            const s = await source();
            assert.ok(s, 'source still resolves');
            assert.strictEqual(s.effective.maxLimit, 1000);
            assert.strictEqual(s.maxLimit, undefined);
        });

        await t.test('unknown project resolves to no data (null) and unknown ids do not throw', async () => {
            const v = await server.studioData.fetch('_sys/studio/settings.json?project=nope');
            assert.ok(v === null || v === undefined || Object.keys(v).length === 0);
        });

        await t.test('GET over HTTP on the studio source stays blocked (403)', async () => {
            const r = await fetch(base + '/_sys/studio/settings.json?project=u');
            assert.strictEqual(r.status, 403);
        });
    } finally { delete process.env[ENV]; }
});

test('#118 Studio settings page', async (t) => {
    await setup();
    delete process.env[ENV];
    try {
        await t.test('project.html links to settings.html?project={id}', async () => {
            const html = await page('/project.html?id=u');
            assert.ok(html.includes('settings.html?project=u'), 'link present');
        });

        await t.test('settings.html renders: form posts to the save route, maxLimit prefilled with the saved value', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 321 });
            const res = await fetch(base + '/settings.html?project=u');
            assert.strictEqual(res.status, 200);
            const html = await res.text();
            const form = html.match(/<form\b[^>]*>/g) || [];
            assert.ok(form.some(f => /method="POST"/i.test(f) && /action="\/_sys\/studio\/settings\?project=u"/.test(f)), form.join('\n'));
            const input = (html.match(/<input\b[^>]*>/g) || []).find(i => /name="maxLimit"/.test(i));
            assert.ok(input, 'input name="maxLimit"');
            assert.ok(/value="321"/.test(input), input);
            assert.ok(!html.includes('{project') && !html.includes('{settings'), 'no unresolved placeholders');
        });

        await t.test('a saved 0 prefills value="0"', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 0 });
            const html = await page('/settings.html?project=u');
            const input = (html.match(/<input\b[^>]*>/g) || []).find(i => /name="maxLimit"/.test(i));
            assert.ok(input && /value="0"/.test(input), input);
        });

        await t.test('empty input when nothing is saved', async () => {
            fs.rmSync(settingsFile(userDir), { force: true });
            const html = await page('/settings.html?project=u');
            const input = (html.match(/<input\b[^>]*>/g) || []).find(i => /name="maxLimit"/.test(i));
            assert.ok(input, 'input name="maxLimit"');
            assert.ok(!/value="[^"]+"/.test(input), 'not prefilled: ' + input);
        });

        await t.test('error from a failed save is shown', async () => {
            const html = await page('/settings.html?project=u&' + server.studioError('maxLimit must be a non-negative integer'));
            assert.ok(html.includes('maxLimit must be a non-negative integer'));
            // Only a message that Studio made (#128)
            assert.ok(!(await page('/settings.html?project=u&error=' + encodeURIComponent('maxLimit must be a non-negative integer'))).includes('non-negative'));
        });

        await t.test('a failed save followed through the redirect shows the error and not "Saved."', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 11 });
            const r = await post(SAVE, { maxLimit: 'abc', 'data-t-redirect': BACK + '&saved=1' });
            assert.strictEqual(r.status, 303);
            const html = await page(loc(r));
            assert.ok(errOf(r) && html.includes(errOf(r)), 'error shown');
            assert.ok(!html.includes('Saved.'), 'no Saved. next to the error');
            const ok = await post(SAVE, { maxLimit: '12', 'data-t-redirect': BACK + '&saved=1' });
            assert.ok((await page(loc(ok))).includes('Saved.'), 'Saved. on success');
        });

        await t.test('env-override notice appears when the env var is set to a valid value', async () => {
            writeSettings(userDir, { version: 1, maxLimit: 321 });
            const without = await page('/settings.html?project=u');
            process.env[ENV] = '77';
            const withEnv = await page('/settings.html?project=u');
            assert.ok(withEnv.includes(ENV), 'notice names the env var');
            assert.notStrictEqual(withEnv, without, 'page differs when the override is active');
            delete process.env[ENV];
        });
    } finally { delete process.env[ENV]; }
});

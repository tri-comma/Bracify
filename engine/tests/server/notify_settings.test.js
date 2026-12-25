import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// Issue #108: the mail settings, the mail password file and the test mail route. Spec: docs/ja/notify.md, settings.md, studio.md.
// Tested over HTTP on a Studio (system) server plus the settings module. Mails go to an injected transport (no SMTP).
//
// Seams assumed (internal design, brief108.md):
//   settings.cjs registry: mailService, smtpHost, smtpPort, smtpSecurity, smtpUser, notifyTo, mailFrom, autoreplySubject,
//     autoreplyText (screen) and webhookUrl (env BRACIFY_WEBHOOK_URL, screen: false); the screen form also sends
//     smtpPassword / removeSmtpPassword, stored in <project>/_sys/secrets.json { version: 1, smtpPassword }
//   settings.describe() adds smtpPasswordSet and mailReady; settings.mailConfig(projectPath), settings.webhookUrl(projectPath)
//   POST /_sys/studio/settings/test-mail?project=<id> (Studio server only): 303 to settings.html?project=<id>&mail=sent,
//     or ?error=Could not send the test mail: <reason>

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const { registerProject } = require('../helpers/studio.cjs');
const settings = require('../../server/settings.cjs');
const sqlite3 = require('sqlite3');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, '../../../studio');

const ENV = 'BRACIFY_WEBHOOK_URL';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const PASSWORD = 'MAIL-PASSWORD-MARKER-71c2';
const USER = 'sender@example.test';
const TO = 'owner@example.test';
const GITIGNORE = ['data.db', 'data.db-journal', 'data.db-shm', 'data.db-wal', 'feeds/', 'protection.json', 'secrets.json', 'session.key', 'uploads/'];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    }
};
const rmDir = async (dir) => { for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); } } };

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-notify-set-'));
after(() => rmDir(tmpRoot));
let dirSeq = 0;
const newDir = () => { const d = path.join(tmpRoot, 'p' + (++dirSeq)); fs.mkdirSync(path.join(d, '_sys'), { recursive: true }); fs.writeFileSync(path.join(d, 'index.html'), '<html><body>hi</body></html>'); return d; };
const settingsFile = (dir) => path.join(dir, '_sys', 'settings.json');
const secretsFile = (dir) => path.join(dir, '_sys', 'secrets.json');
const writeSettings = (dir, obj) => fs.writeFileSync(settingsFile(dir), typeof obj === 'string' ? obj : JSON.stringify(obj));
const readSettings = (dir) => { try { return JSON.parse(fs.readFileSync(settingsFile(dir), 'utf8')); } catch { return {}; } };
const readSecrets = (dir) => { try { return JSON.parse(fs.readFileSync(secretsFile(dir), 'utf8')); } catch { return null; } };
const fileText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// ---------------------------------------------------------------------------------------------
// Studio server
// ---------------------------------------------------------------------------------------------
let studioDir, userDir, server, base;
const logs = [], sent = [];
let transportImpl = null;
let ready = null;
const setup = () => ready || (ready = (async () => {
    studioDir = path.join(tmpRoot, 'studio-like');
    copyDir(STUDIO_SRC, studioDir);
    fs.rmSync(path.join(studioDir, '_sys'), { recursive: true, force: true });
    fs.writeFileSync(path.join(studioDir, 'probe-settings.html'),
        '<html><head><link data-t-source="s" href="_sys/studio/settings.json?project={?project}"></head><body><p>x</p></body></html>');
    userDir = newDir();
    const mailTransport = async (m) => { sent.push(m); if (transportImpl) return transportImpl(m); return { messageId: 'x' }; };
    server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, manageProjects: true, mailTransport });
    await server.start();
    await server.setCurrentProjectPath(studioDir);
    base = `http://localhost:${server.port}`;
    await registerProject(server, { id: 'u', name: 'User Proj', path: userDir, port: '0', status: 'stopped' });
})());
after(async () => { if (ready) { try { await server.stop(); } catch (e) { console.error('cleanup failed:', e.message); } } });

const post = (url, fields = {}, headers = {}) => fetch(base + url, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString()
});
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const page = async (p) => (await fetch(base + p)).text();
const SAVE = '/_sys/studio/settings?project=u';
const TEST_MAIL = '/_sys/studio/settings/test-mail?project=u';
const BACK = '/settings.html?project=u';
const save = (fields) => post(SAVE, { 'data-t-redirect': BACK, ...fields });
const source = async () => {
    const html = await page('/probe-settings.html?project=u');
    return JSON.parse(html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s)[1]).data.s;
};
// a project registered on the Studio server
const newProject = async (id) => { const d = newDir(); await registerProject(server, { id, name: id, path: d, port: '0', status: 'stopped' }); return d; };

// ---------------------------------------------------------------------------------------------
// Validation of every new key (the screen)
// ---------------------------------------------------------------------------------------------

const VALID = [
    ['mailService', 'gmail', 'gmail'], ['mailService', 'icloud', 'icloud'], ['mailService', 'other', 'other'],
    ['smtpHost', 'smtp.example.test', 'smtp.example.test'], ['smtpHost', 'a-b.c', 'a-b.c'], ['smtpHost', 'h'.repeat(253), 'h'.repeat(253)],
    ['smtpPort', '587', 587], ['smtpPort', '1', 1], ['smtpPort', '65535', 65535],
    ['smtpSecurity', 'ssl', 'ssl'], ['smtpSecurity', 'starttls', 'starttls'],
    ['smtpUser', USER, USER], ['smtpUser', 'plain-user', 'plain-user'], ['smtpUser', 'u'.repeat(254), 'u'.repeat(254)],
    ['notifyTo', TO, TO], ['mailFrom', 'noreply@example.test', 'noreply@example.test'], ['mailFrom', 'a+b@sub.example.co', 'a+b@sub.example.co'],
    ['autoreplySubject', 'Thank you', 'Thank you'], ['autoreplySubject', 'ご連絡ありがとうございます', 'ご連絡ありがとうございます'], ['autoreplySubject', 's'.repeat(200), 's'.repeat(200)],
    ['autoreplyText', 'Line one\nLine two', 'Line one\nLine two'], ['autoreplyText', 'CR\r\nLF\r\nlines', 'CR\nLF\nlines'], ['autoreplyText', 't'.repeat(5000), 't'.repeat(5000)]
];
const INVALID = [
    ['mailService', 'yahoo'], ['mailService', 'Gmail'], ['mailService', 'gmail '.repeat(2)],
    ['smtpHost', 'smtp example.test'], ['smtpHost', 'smtp.example.test:25'], ['smtpHost', 'a/b'], ['smtpHost', 'a_b.example'], ['smtpHost', 'h'.repeat(254)], ['smtpHost', 'ホスト.example'], ['smtpHost', 'a\nb'],
    ['smtpPort', '0'], ['smtpPort', '65536'], ['smtpPort', 'abc'], ['smtpPort', '-1'], ['smtpPort', '1.5'], ['smtpPort', '5 87'], ['smtpPort', '1e3'],
    ['smtpSecurity', 'none'], ['smtpSecurity', 'tls'], ['smtpSecurity', 'SSL'], ['smtpSecurity', 'plain'],
    ['smtpUser', 'u'.repeat(255)], ['smtpUser', 'a\r\nb'], ['smtpUser', 'a\u0000b'], ['smtpUser', 'a\u0007b'],
    ['notifyTo', 'not-an-email'], ['notifyTo', 'a@b'], ['notifyTo', 'a b@c.example'], ['notifyTo', '<a@b.example>'], ['notifyTo', 'a@b.example,c@d.example'], ['notifyTo', 'a@b.example\r\nBcc: z@y.example'],
    ['mailFrom', 'not-an-email'], ['mailFrom', 'Name <a@b.example>'], ['mailFrom', 'a@b.example;c@d.example'],
    ['autoreplySubject', 'two\nlines'], ['autoreplySubject', 'cr\rhere'], ['autoreplySubject', 's'.repeat(201)],
    ['autoreplyText', 't'.repeat(5001)]
];

test('#108 settings screen: every new key is validated and typed like the others', async (t) => {
    await setup();
    await t.test('valid values are saved (the port as a number, the rest as strings, line endings normalised)', async () => {
        for (const [key, input, stored] of VALID) {
            writeSettings(userDir, { version: 1 });
            const r = await save({ [key]: input });
            assert.strictEqual(r.status, 303, key);
            assert.strictEqual(errOf(r), null, `${key}=${JSON.stringify(input).slice(0, 40)}: ${errOf(r)}`);
            assert.deepStrictEqual(readSettings(userDir)[key], stored, key);
            assert.strictEqual(readSettings(userDir).version, 1);
        }
    });

    await t.test('invalid values save nothing and go back with ?error=', async () => {
        for (const [key, input] of INVALID) {
            writeSettings(userDir, { version: 1, maxLimit: 11 });
            const before = fileText(settingsFile(userDir));
            const r = await save({ [key]: input });
            assert.strictEqual(r.status, 303, key);
            assert.ok(errOf(r), `an error for ${key}=${JSON.stringify(input).slice(0, 40)}`);
            assert.ok(loc(r).startsWith(BACK), loc(r));
            assert.strictEqual(fileText(settingsFile(userDir)), before, `${key} left the file unchanged`);
        }
    });

    await t.test('an empty value removes the key; unknown keys stay', async () => {
        const all = Object.fromEntries(['mailService', 'smtpHost', 'smtpPort', 'smtpSecurity', 'smtpUser', 'notifyTo', 'mailFrom', 'autoreplySubject', 'autoreplyText'].map(k => [k, 'x']));
        writeSettings(userDir, { version: 1, ...{ mailService: 'other', smtpHost: 'h.example', smtpPort: 25, smtpSecurity: 'ssl', smtpUser: 'u', notifyTo: TO, mailFrom: USER, autoreplySubject: 's', autoreplyText: 't' }, futureThing: { a: 1 } });
        const r = await save(Object.fromEntries(Object.keys(all).map(k => [k, ''])));
        assert.strictEqual(errOf(r), null);
        const s = readSettings(userDir);
        for (const k of Object.keys(all)) assert.ok(!(k in s), `${k} removed`);
        assert.deepStrictEqual(s.futureThing, { a: 1 });
    });

    await t.test('a send that does not carry a key leaves it alone', async () => {
        writeSettings(userDir, { version: 1, smtpUser: USER, notifyTo: TO });
        await save({ maxLimit: '5' });
        const s = readSettings(userDir);
        assert.strictEqual(s.smtpUser, USER);
        assert.strictEqual(s.notifyTo, TO);
        assert.strictEqual(s.maxLimit, 5);
    });
});

test('#108 webhookUrl is not a screen setting: a screen save never removes or changes it', async () => {
    await setup();
    const reg = settings.REGISTRY.find(s => s.key === 'webhookUrl');
    assert.ok(reg, 'webhookUrl is in the registry');
    assert.strictEqual(reg.screen, false);
    assert.strictEqual(reg.env, ENV);
    writeSettings(userDir, { version: 1, webhookUrl: 'https://hooks.example.test/x', maxLimit: 3 });
    await save({ maxLimit: '9', smtpUser: USER });
    assert.strictEqual(readSettings(userDir).webhookUrl, 'https://hooks.example.test/x', 'kept by a save');
    await save({ webhookUrl: '', maxLimit: '9' });
    assert.strictEqual(readSettings(userDir).webhookUrl, 'https://hooks.example.test/x', 'an empty field does not remove it');
    await save({ webhookUrl: 'https://evil.example/y' });
    assert.strictEqual(readSettings(userDir).webhookUrl, 'https://hooks.example.test/x', 'a posted value does not change it');
    // not on the screen, not in the env notices
    process.env[ENV] = 'https://env.example.test/z';
    try {
        const html = await page('/settings.html?project=u');
        assert.ok(!html.includes(ENV) && !/webhook/i.test(html), 'no Studio screen for the webhook');
    } finally { delete process.env[ENV]; }
});

// ---------------------------------------------------------------------------------------------
// The settings module: reading, mailConfig, webhookUrl, describe
// ---------------------------------------------------------------------------------------------

test('#108 settings file: only valid values are read (strings, a number for the port)', () => {
    const dir = newDir();
    writeSettings(dir, { version: 1, mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 587, smtpSecurity: 'starttls', smtpUser: USER, notifyTo: TO });
    const ok = settings.read(dir);
    assert.deepStrictEqual([ok.mailService, ok.smtpHost, ok.smtpPort, ok.smtpSecurity, ok.smtpUser, ok.notifyTo], ['other', 'smtp.example.test', 587, 'starttls', USER, TO]);
    const bad = { smtpPort: '587', mailService: 'yahoo', smtpSecurity: 'none', smtpHost: 5, smtpUser: ['a'], notifyTo: 'nope', mailFrom: 'x', autoreplySubject: 'a\nb', autoreplyText: 5, webhookUrl: 'ftp://x.example/y' };
    for (const [k, v] of Object.entries(bad)) {
        writeSettings(dir, { version: 1, [k]: v });
        assert.ok(!(k in settings.read(dir)), `${k}=${JSON.stringify(v)} is ignored`);
    }
});

test('#108 mailConfig: presets, saved values and the password from secrets.json', () => {
    const cfgOf = (s, secrets) => {
        const dir = newDir();
        writeSettings(dir, { version: 1, ...s });
        if (secrets !== undefined) fs.writeFileSync(secretsFile(dir), JSON.stringify(secrets));
        return settings.mailConfig(dir);
    };
    const gmail = cfgOf({ mailService: 'gmail', smtpUser: USER, notifyTo: TO, mailFrom: 'from@example.test', autoreplySubject: 'S', autoreplyText: 'T', smtpHost: 'ignored.example', smtpPort: 25 }, { version: 1, smtpPassword: PASSWORD });
    assert.strictEqual(gmail.service, 'gmail');
    assert.strictEqual(gmail.host, 'smtp.gmail.com');
    assert.strictEqual(gmail.port, 465);
    assert.strictEqual(gmail.security, 'ssl');
    assert.strictEqual(gmail.user, USER);
    assert.strictEqual(gmail.pass, PASSWORD);
    assert.strictEqual(gmail.notifyTo, TO);
    assert.strictEqual(gmail.mailFrom, 'from@example.test');
    assert.strictEqual(gmail.autoreplySubject, 'S');
    assert.strictEqual(gmail.autoreplyText, 'T');
    const icloud = cfgOf({ mailService: 'icloud', smtpUser: USER }, { version: 1, smtpPassword: PASSWORD });
    assert.deepStrictEqual([icloud.host, icloud.port, icloud.security], ['smtp.mail.me.com', 587, 'starttls']);
    const other = cfgOf({ mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 2525, smtpSecurity: 'starttls', smtpUser: USER }, { version: 1, smtpPassword: PASSWORD });
    assert.deepStrictEqual([other.host, other.port, other.security], ['smtp.example.test', 2525, 'starttls']);
    const none = cfgOf({}, undefined);
    assert.ok(!none.user && !none.pass, 'nothing set up');
    const noPass = cfgOf({ mailService: 'gmail', smtpUser: USER }, undefined);
    assert.ok(!noPass.pass);
    const broken = (() => { const dir = newDir(); writeSettings(dir, { version: 1, mailService: 'gmail', smtpUser: USER }); fs.writeFileSync(secretsFile(dir), '{ not json'); return settings.mailConfig(dir); })();
    assert.ok(!broken.pass, 'a broken secrets file means no password, not a crash');
    const wrongType = cfgOf({ mailService: 'gmail', smtpUser: USER }, { version: 1, smtpPassword: 12345 });
    assert.ok(!wrongType.pass, 'the password must be a string');
});

test('#108 webhookUrl(): the environment variable wins; an invalid one warns once and the file value is used', () => {
    const dir = newDir();
    const warnings = [];
    settings.setLogger((m) => warnings.push(String(m)));
    try {
        writeSettings(dir, { version: 1, webhookUrl: 'https://file.example.test/hook' });
        assert.strictEqual(settings.webhookUrl(dir), 'https://file.example.test/hook');
        process.env[ENV] = 'https://env.example.test/hook';
        assert.strictEqual(settings.webhookUrl(dir), 'https://env.example.test/hook');
        process.env[ENV] = 'http://plain.example.test/hook';
        assert.strictEqual(settings.webhookUrl(dir), 'http://plain.example.test/hook');
        for (const bad of ['ftp://x.example/y', 'javascript:alert(1)', '/relative', 'not a url', 'https://' + 'h'.repeat(2050) + '.example']) {
            warnings.length = 0;
            process.env[ENV] = bad;
            assert.strictEqual(settings.webhookUrl(dir), 'https://file.example.test/hook', `invalid env ${bad.slice(0, 30)}`);
            settings.webhookUrl(dir);
            assert.strictEqual(warnings.filter(w => w.includes(ENV)).length, 1, 'one warning per distinct invalid value');
        }
        process.env[ENV] = '';
        assert.strictEqual(settings.webhookUrl(dir), 'https://file.example.test/hook', 'empty env = unset');
        delete process.env[ENV];
        writeSettings(dir, { version: 1, webhookUrl: 'ftp://x.example/y' });
        assert.ok(!settings.webhookUrl(dir), 'an invalid file value is no URL');
        writeSettings(dir, { version: 1 });
        assert.ok(!settings.webhookUrl(dir));
        assert.ok(!settings.webhookUrl(undefined));
    } finally { delete process.env[ENV]; settings.setLogger((m) => console.warn(m)); }
});

test('#108 describe(): smtpPasswordSet and mailReady, never the password', () => {
    const make = (s, secrets) => {
        const dir = newDir();
        writeSettings(dir, { version: 1, ...s });
        if (secrets !== undefined) fs.writeFileSync(secretsFile(dir), JSON.stringify(secrets));
        return dir;
    };
    const OTHER = { mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'ssl', smtpUser: USER };
    const secret = { version: 1, smtpPassword: PASSWORD };
    const cases = [
        ['nothing', {}, undefined, false, false],
        ['gmail, user and password', { mailService: 'gmail', smtpUser: USER }, secret, true, true],
        ['icloud, user and password', { mailService: 'icloud', smtpUser: USER }, secret, true, true],
        ['other, complete', OTHER, secret, true, true],
        ['no password', { mailService: 'gmail', smtpUser: USER }, undefined, false, false],
        ['empty password', { mailService: 'gmail', smtpUser: USER }, { version: 1, smtpPassword: '' }, false, false],
        ['no user name', { mailService: 'gmail' }, secret, true, false],
        ['other without host', { ...OTHER, smtpHost: undefined }, secret, true, false],
        ['other without port', { ...OTHER, smtpPort: undefined }, secret, true, false],
        ['other without encryption', { ...OTHER, smtpSecurity: undefined }, secret, true, false]
    ];
    for (const [label, s, secrets, set, readyFlag] of cases) {
        const d = settings.describe(make(s, secrets));
        assert.strictEqual(d.smtpPasswordSet, set, `${label}: smtpPasswordSet`);
        assert.strictEqual(d.mailReady, readyFlag, `${label}: mailReady`);
        assert.ok(!JSON.stringify(d).includes(PASSWORD), `${label}: the password is not in describe()`);
        assert.ok(!('smtpPassword' in d), 'no smtpPassword key');
    }
});

// ---------------------------------------------------------------------------------------------
// The password
// ---------------------------------------------------------------------------------------------

test('#108 mail password: saved to _sys/secrets.json only, kept when empty, removed by the checkbox', async (t) => {
    await setup();
    writeSettings(userDir, { version: 1 });
    fs.rmSync(secretsFile(userDir), { force: true });

    await t.test('a new password goes to secrets.json (version 1), not to settings.json, not to describe(), not to the page', async () => {
        const r = await save({ smtpUser: USER, smtpPassword: PASSWORD });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(errOf(r), null, errOf(r));
        assert.deepStrictEqual(readSecrets(userDir), { version: 1, smtpPassword: PASSWORD });
        assert.ok(!fileText(settingsFile(userDir)).includes(PASSWORD), 'never in settings.json');
        const d = await source();
        assert.strictEqual(d.smtpPasswordSet, true);
        assert.ok(!JSON.stringify(d).includes(PASSWORD));
        const html = await page('/settings.html?project=u');
        assert.ok(!html.includes(PASSWORD), 'never on the screen');
        assert.ok(!(await page('/probe-settings.html?project=u')).includes(PASSWORD), 'never in the page state');
        assert.ok(!logs.join('\n').includes(PASSWORD), 'never in the log');
        assert.ok(!loc(r).includes(PASSWORD));
    });

    await t.test('an empty password field keeps the saved one', async () => {
        const r = await save({ smtpUser: 'other-user@example.test', smtpPassword: '' });
        assert.strictEqual(errOf(r), null);
        assert.strictEqual(readSecrets(userDir).smtpPassword, PASSWORD);
        assert.strictEqual(readSettings(userDir).smtpUser, 'other-user@example.test');
        const r2 = await save({ smtpUser: USER });
        assert.strictEqual(readSecrets(userDir).smtpPassword, PASSWORD, 'a save without the field keeps it too');
    });

    await t.test('a replaced password is stored, the old one is gone', async () => {
        await save({ smtpPassword: 'second-password-value' });
        assert.strictEqual(readSecrets(userDir).smtpPassword, 'second-password-value');
        assert.ok(!fileText(secretsFile(userDir)).includes(PASSWORD));
        await save({ smtpPassword: PASSWORD });
    });

    await t.test('a password that cannot be saved is refused and nothing is written; the error never echoes it', async () => {
        for (const bad of ['p'.repeat(1025), 'has\nnewline', 'has\u0000nul']) {
            const before = fileText(secretsFile(userDir));
            const r = await save({ smtpPassword: bad });
            assert.strictEqual(r.status, 303);
            assert.ok(errOf(r), 'an error');
            assert.ok(!loc(r).includes(encodeURIComponent(bad.slice(0, 20))) && !(errOf(r) || '').includes(bad.slice(0, 20)), 'not echoed');
            assert.strictEqual(fileText(secretsFile(userDir)), before, 'unchanged');
        }
        assert.ok(!logs.some(l => l.includes('has\nnewline') || l.includes('ppppppppppppppp')), 'not logged');
        const edge = await save({ smtpPassword: 'p'.repeat(1024) });
        assert.strictEqual(errOf(edge), null, '1024 characters are fine');
        assert.strictEqual(readSecrets(userDir).smtpPassword.length, 1024);
        await save({ smtpPassword: PASSWORD });
    });

    await t.test('the file is private where the platform supports it, and no temporary file is left', async () => {
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(secretsFile(userDir)).mode & 0o777, 0o600);
        const left = fs.readdirSync(path.join(userDir, '_sys')).filter(f => /\.tmp$/i.test(f) || /^\.secrets\./.test(f));
        assert.deepStrictEqual(left, []);
    });

    await t.test('"Remove the mail password" removes it (and the screen then says none is set)', async () => {
        const r = await save({ removeSmtpPassword: 'on', smtpPassword: '' });
        assert.strictEqual(errOf(r), null);
        const s = readSecrets(userDir);
        assert.ok(!s || !s.smtpPassword, 'removed');
        assert.strictEqual((await source()).smtpPasswordSet, false);
        assert.strictEqual((await source()).mailReady, false);
    });
});

test('#108 _sys/.gitignore: created with secrets.json when the password is saved, an existing one is never touched', async () => {
    await setup();
    const fresh = await newProject('fresh');
    assert.ok(!fs.existsSync(path.join(fresh, '_sys', '.gitignore')));
    const r = await post('/_sys/studio/settings?project=fresh', { smtpPassword: PASSWORD, 'data-t-redirect': '/settings.html?project=fresh' });
    assert.strictEqual(errOf(r), null);
    assert.deepStrictEqual(fs.readFileSync(path.join(fresh, '_sys', '.gitignore'), 'utf8').trim().split(/\r?\n/).sort(), GITIGNORE);
    assert.deepStrictEqual(readSecrets(fresh), { version: 1, smtpPassword: PASSWORD });

    const lines = (d) => fs.readFileSync(path.join(d, '_sys', '.gitignore'), 'utf8');
    const savePw = (id) => post(`/_sys/studio/settings?project=${id}`, { smtpPassword: PASSWORD, 'data-t-redirect': `/settings.html?project=${id}` });
    // the older two-line file (#106 / #124) gains exactly the secrets.json line, the old lines stay as they are
    const old = await newProject('old');
    fs.writeFileSync(path.join(old, '_sys', '.gitignore'), 'session.key\nprotection.json\n');
    await savePw('old');
    assert.strictEqual(lines(old), 'session.key\nprotection.json\nsecrets.json\n');
    // a user's own file: kept, the line is appended (a newline first when the file lacks one)
    const mine = await newProject('mine');
    fs.writeFileSync(path.join(mine, '_sys', '.gitignore'), 'mine\n# my note\n*.log');
    await savePw('mine');
    assert.strictEqual(lines(mine), 'mine\n# my note\n*.log\nsecrets.json\n');
    // a file that already has the line is unchanged, and saving again adds nothing
    const has = await newProject('has');
    fs.writeFileSync(path.join(has, '_sys', '.gitignore'), 'a\n  secrets.json  \nb\n');
    await savePw('has');
    await savePw('has');
    assert.strictEqual(lines(has), 'a\n  secrets.json  \nb\n');
    assert.strictEqual(readSecrets(mine).smtpPassword, PASSWORD);
});

// ---------------------------------------------------------------------------------------------
// The settings screen
// ---------------------------------------------------------------------------------------------

test('#108 settings.html: the Email card', async (t) => {
    await setup();
    writeSettings(userDir, { version: 1, mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 2525, smtpSecurity: 'starttls', smtpUser: USER, notifyTo: TO, mailFrom: 'from@example.test', autoreplySubject: 'Thanks', autoreplyText: 'Line1\nLine2' });
    fs.writeFileSync(secretsFile(userDir), JSON.stringify({ version: 1, smtpPassword: PASSWORD }));
    const html = await page('/settings.html?project=u');
    const doc = new JSDOM(html).window.document;
    const labelFor = (text) => Array.from(doc.querySelectorAll('label')).find(l => l.textContent.replace(/\s+/g, ' ').trim().toLowerCase().startsWith(text.toLowerCase()));
    const field = (name) => doc.querySelector(`[name="${name}"]`);

    await t.test('the labels', () => {
        for (const text of ['Mail service', 'SMTP server', 'Port', 'Encryption', 'User name', 'Password', 'Notify to', 'From', 'Auto-reply subject', 'Auto-reply text']) {
            assert.ok(labelFor(text), `label "${text}"`);
        }
        assert.ok(/Remove the mail password/.test(html));
        assert.ok(/Only for Other/.test(html), 'the hint for the server fields');
        assert.ok(/Email/.test(html));
    });

    await t.test('the fields, prefilled with the saved values', () => {
        const svc = field('mailService');
        assert.strictEqual(svc.tagName, 'SELECT');
        assert.deepStrictEqual(Array.from(svc.options).map(o => o.value).filter(Boolean), ['gmail', 'icloud', 'other']);
        for (const [v, text] of [['gmail', 'Gmail'], ['icloud', 'iCloud Mail'], ['other', 'Other']]) {
            assert.strictEqual(Array.from(svc.options).find(o => o.value === v).textContent.trim(), text);
        }
        assert.strictEqual(svc.value, 'other', 'the saved one is selected');
        assert.strictEqual(field('smtpHost').value, 'smtp.example.test');
        assert.strictEqual(field('smtpPort').value, '2525');
        const sec = field('smtpSecurity');
        assert.strictEqual(sec.tagName, 'SELECT');
        assert.deepStrictEqual(Array.from(sec.options).map(o => o.value).filter(Boolean), ['ssl', 'starttls']);
        assert.deepStrictEqual(Array.from(sec.options).filter(o => o.value).map(o => o.textContent.trim()), ['SSL/TLS', 'STARTTLS']);
        assert.strictEqual(sec.value, 'starttls');
        assert.strictEqual(field('smtpUser').value, USER);
        assert.strictEqual(field('notifyTo').value, TO);
        assert.strictEqual(field('mailFrom').value, 'from@example.test');
        assert.strictEqual(field('autoreplySubject').value, 'Thanks');
        const text = field('autoreplyText');
        assert.strictEqual(text.tagName, 'TEXTAREA');
        assert.strictEqual(text.value.replace(/\r/g, '').replace(/^\n/, ''), 'Line1\nLine2');
    });

    await t.test('the password field: type=password, never filled, a placeholder when one is saved', () => {
        const pw = field('smtpPassword');
        assert.strictEqual(pw.getAttribute('type'), 'password');
        assert.ok(!pw.hasAttribute('value') || pw.getAttribute('value') === '', 'no value');
        assert.strictEqual(pw.getAttribute('placeholder'), 'Leave empty to keep');
        const rm = field('removeSmtpPassword');
        assert.strictEqual(rm.getAttribute('type'), 'checkbox');
        assert.ok(!html.includes(PASSWORD));
    });

    await t.test('without a saved password there is no "keep" placeholder', async () => {
        fs.rmSync(secretsFile(userDir), { force: true });
        const d2 = new JSDOM(await page('/settings.html?project=u')).window.document;
        assert.ok(d2.querySelector('[name="smtpPassword"]'));
        assert.notStrictEqual(d2.querySelector('[name="smtpPassword"]').getAttribute('placeholder'), 'Leave empty to keep');
        fs.writeFileSync(secretsFile(userDir), JSON.stringify({ version: 1, smtpPassword: PASSWORD }));
    });

    await t.test('the fields post to the save route; the test mail is a separate form with its own button', () => {
        const save = field('smtpUser').closest('form');
        assert.ok(save, 'inside a form');
        assert.strictEqual(save.getAttribute('action'), '/_sys/studio/settings?project=u');
        assert.strictEqual(save.getAttribute('method').toLowerCase(), 'post');
        const tm = Array.from(doc.querySelectorAll('form')).find(f => /\/_sys\/studio\/settings\/test-mail\?project=u/.test(f.getAttribute('action') || ''));
        assert.ok(tm, 'a form posting to the test mail route');
        assert.strictEqual(tm.getAttribute('method').toLowerCase(), 'post');
        assert.notStrictEqual(tm, save);
        assert.ok(!tm.contains(field('smtpUser')) && !save.contains(tm), 'not nested');
        assert.ok(/Send a test mail/.test(tm.textContent + Array.from(tm.querySelectorAll('input')).map(i => i.value).join('')), 'the button');
    });

    await t.test('mail=sent shows a notice, and an error is shown', async () => {
        const plain = await page('/settings.html?project=u');
        const sentPage = await page('/settings.html?project=u&mail=sent');
        assert.notStrictEqual(sentPage, plain);
        assert.ok(/test mail/i.test(sentPage.replace(plain, '')) || (sentPage.match(/test mail/gi) || []).length > (plain.match(/test mail/gi) || []).length, 'a notice about the test mail');
        const err = await page('/settings.html?project=u&' + server.studioError('Could not send the test mail: nope'));
        assert.ok(err.includes('Could not send the test mail: nope'));
        // Only a message that Studio made (#128)
        assert.ok(!(await page('/settings.html?project=u&error=' + encodeURIComponent('Could not send the test mail: nope'))).includes('nope'));
    });
});

// ---------------------------------------------------------------------------------------------
// The test mail route
// ---------------------------------------------------------------------------------------------

test('#108 test mail route: sends with the saved settings, then goes back with a notice or the reason', async (t) => {
    await setup();
    const reset = () => { sent.length = 0; transportImpl = null; };
    const ok = () => {
        writeSettings(userDir, { version: 1, mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'ssl', smtpUser: USER, notifyTo: TO });
        fs.writeFileSync(secretsFile(userDir), JSON.stringify({ version: 1, smtpPassword: PASSWORD }));
    };

    await t.test('success: a test mail to Notify to and a redirect with mail=sent', async () => {
        reset(); ok();
        const r = await post(TEST_MAIL, { 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        const u = new URL(loc(r), 'http://x');
        assert.strictEqual(u.pathname, '/settings.html');
        assert.strictEqual(u.searchParams.get('project'), 'u');
        assert.strictEqual(u.searchParams.get('mail'), 'sent');
        assert.strictEqual(u.searchParams.get('error'), null);
        assert.strictEqual(sent.length, 1);
        assert.strictEqual([].concat(sent[0].to).join(','), TO);
        assert.strictEqual(sent[0].subject, 'Bracify test mail');
        assert.strictEqual(String(sent[0].text).replace(/\r\n/g, '\n').trim(), 'This is a test mail from Bracify. Mail notifications are set up.');
    });

    await t.test('the redirect does not depend on a data-t-redirect field', async () => {
        reset(); ok();
        const r = await post(TEST_MAIL, {});
        assert.strictEqual(r.status, 303);
        assert.ok(loc(r).startsWith('/settings.html?project=u'), loc(r));
        assert.ok(/[?&]mail=sent/.test(loc(r)));
    });

    await t.test('uses the saved settings: Notify to empty -> the user name', async () => {
        reset(); ok();
        writeSettings(userDir, { version: 1, mailService: 'gmail', smtpUser: USER });
        const r = await post(TEST_MAIL, { 'data-t-redirect': BACK });
        assert.ok(/[?&]mail=sent/.test(loc(r)), loc(r));
        assert.strictEqual([].concat(sent[0].to).join(','), USER);
    });

    await t.test('failure: back with the reason of the server, cleaned and at most 300 characters; no password, no address in the URL', async () => {
        reset(); ok();
        transportImpl = async () => { throw new Error('535 5.7.8 Authentication failed\r\nsecond line ' + 'z'.repeat(600)); };
        logs.length = 0;
        const r = await post(TEST_MAIL, { 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        const u = new URL(loc(r), 'http://x');
        assert.strictEqual(u.pathname, '/settings.html');
        assert.strictEqual(u.searchParams.get('mail'), 'failed', 'the screen shows the reason next to the button');
        const e = u.searchParams.get('error');
        const prefix = 'Could not send the test mail: ';
        assert.ok(e && e.startsWith(prefix), e);
        assert.ok(/535 5\.7\.8 Authentication failed/.test(e));
        assert.ok(!/[\u0000-\u001f\u007f]/.test(e), 'no control characters');
        assert.ok(e.length - prefix.length <= 300, `reason has ${e.length - prefix.length} characters`);
        for (const secret of [PASSWORD]) assert.ok(!loc(r).includes(secret) && !logs.join('\n').includes(secret));
    });

    await t.test('not set up: the missing item is named and nothing is sent', async () => {
        reset();
        writeSettings(userDir, { version: 1, mailService: 'gmail', smtpUser: USER });
        fs.rmSync(secretsFile(userDir), { force: true });
        const r = await post(TEST_MAIL, { 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.match(errOf(r) || '', /^Could not send the test mail: .*password/i);
        assert.strictEqual(sent.length, 0);
        writeSettings(userDir, { version: 1 });
        const r2 = await post(TEST_MAIL, { 'data-t-redirect': BACK });
        assert.match(errOf(r2) || '', /^Could not send the test mail: .*user/i);
        assert.strictEqual(sent.length, 0);
    });

    await t.test('a cross-origin POST is refused with 403 and sends nothing', async () => {
        reset(); ok();
        const r = await post(TEST_MAIL, { 'data-t-redirect': BACK }, { Origin: 'http://evil.example' });
        assert.strictEqual(r.status, 403);
        assert.strictEqual(sent.length, 0);
        const same = await post(TEST_MAIL, { 'data-t-redirect': BACK }, { Origin: base });
        assert.strictEqual(same.status, 303, 'the same origin works');
        assert.strictEqual(sent.length, 1);
    });

    await t.test('an unknown project: an error redirect and nothing is sent', async () => {
        reset(); ok();
        const r = await post('/_sys/studio/settings/test-mail?project=nope', { 'data-t-redirect': BACK });
        assert.strictEqual(r.status, 303);
        assert.ok(errOf(r));
        assert.strictEqual(sent.length, 0);
    });

    await t.test('GET is not a route (no mail by following a link)', async () => {
        reset(); ok();
        const r = await fetch(base + TEST_MAIL, { redirect: 'manual' });
        assert.ok(r.status === 404 || r.status === 405 || r.status === 403, String(r.status));
        assert.strictEqual(sent.length, 0);
    });

    await t.test('Studio only: 404 on a server without manageProjects, and nothing is sent', async () => {
        reset(); ok();
        const plain = new EngineServer(0, () => { }, { sqlite3, mailTransport: async (m) => { sent.push(m); } });
        await plain.start();
        await plain.setCurrentProjectPath(studioDir);
        try {
            const r = await fetch(`http://localhost:${plain.port}${TEST_MAIL}`, {
                method: 'POST', redirect: 'manual',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: ''
            });
            assert.strictEqual(r.status, 404);
            assert.strictEqual(sent.length, 0);
        } finally {
            await plain.stop();
            await server.setCurrentProjectPath(studioDir);
        }
    });

    await t.test('the server log of all this holds no password and no address', () => {
        const blob = logs.join('\n');
        assert.ok(!blob.includes(PASSWORD));
        assert.ok(!blob.includes(TO) && !blob.includes(USER));
    });
});

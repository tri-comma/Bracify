import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #124: spam protection for forms anyone can send (docs/ja/auth.md 「誰でも送れるフォームの保護（スパム対策）」).
// Integration tests against a real in-process EngineServer on a temp project.
//
// Seams assumed (internal design, see the brief):
//   - EngineServer option `publicMinMs` (default 2000, tests pass 0 unless they test the timing)
//   - SSR injects into every public POST form that goes to the Data API:
//       <div aria-hidden="true" ...><label>... <input type="text" name="data-t-hp" value="" tabindex="-1" autocomplete="off"></label></div>
//       <input type="hidden" name="data-t-ts" value="v1.<ms>.<sig>">      (the first children of the form)
//   - the write checks run in this order for a public write: size, honeypot, token, rate limit, record cap (POST only)
//   - exact messages (form: ?error=<message>, JSON: { error: <message> }):
//       reload  'Please reload the page and send the form again.'   (token missing / invalid / expired) 400
//       again   'Please send the form again.'                        (token younger than publicMinMs)   400
//       rate    'Too many submissions. Please wait a while and try again.'                              429
//       cap     'This form is not accepting submissions right now.'                                     429
//       big     'The form is too large.'                                                                413 (JSON) / ?error= (form)
//   - the server records refusals in <data folder>/protection.json (the data folder is <project>/_sys unless dataDir is given)
//   - the rate limiter is per server and keyed by the client address (X-Forwarded-For with trustProxy), the tests use their own
//     addresses so that they never depend on how the limiter is shared

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
// loaded lazily so that only the tests that forge tokens depend on the module itself
const protection = { issueToken: (...a) => require('../../server/protection.cjs').issueToken(...a), checkToken: (...a) => require('../../server/protection.cjs').checkToken(...a) };
const { tsFromHtml, fetchToken, sleep } = require('../helpers/protection.cjs');
const sqlite3 = require('sqlite3').verbose();

const ENV = 'BRACIFY_ADMIN_PASSWORD';
const savedEnv = process.env[ENV];
const restoreEnv = () => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; };
delete process.env[ENV];
after(restoreEnv);

const PASSWORD = 'correct horse battery';
const HASH = auth.hashPassword(PASSWORD);
const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const JSON_H = { 'Content-Type': 'application/json', Accept: 'application/json' };
const MSG = {
    reload: 'Please reload the page and send the form again.',
    again: 'Please send the form again.',
    rate: 'Too many submissions. Please wait a while and try again.',
    cap: 'This form is not accepting submissions right now.',
    big: 'The form is too large.'
};
// Limits that never get in the way of tests about something else
const BIG = { publicPerMinute: 100000, publicPerDay: 100000 };

const form = (action, fields, extra = '', method = 'POST') =>
    `<html><body><form method="${method}" action="${action}" ${extra}>${fields}<button>go</button></form></body></html>`;
const PUBLIC = 'data-t-access="public"';

const PAGES = {
    'index.html': '<html><body><h1>home</h1></body></html>',
    // public create form with validation
    'contact.html': form('/_sys/data/contacts.json', '<input name="name" required maxlength="10">', PUBLIC),
    // two public forms on one page: each gets its own pair
    'two.html': '<html><body>' +
        '<form method="POST" action="/_sys/data/contacts.json" ' + PUBLIC + '><input name="name"></form>' +
        '<form method="POST" action="/_sys/data/contacts.json" ' + PUBLIC + '><input name="name"></form></body></html>',
    // public PUT / DELETE forms (POST + ?_method=)
    'pubput.html': form('/_sys/data/pubput.json?_method=PUT', '<input type="hidden" name="id"><input name="v">', PUBLIC),
    'pubdel.html': form('/_sys/data/pubdel.json?_method=DELETE', '<input type="hidden" name="id">', PUBLIC),
    // create + update of the same entity, for the record cap
    'capped-new.html': form('/_sys/data/capped.json', '<input name="v">', PUBLIC),
    'capped-edit.html': form('/_sys/data/capped.json?_method=PUT', '<input type="hidden" name="id"><input name="v">', PUBLIC),
    // trimmed, case-insensitive value; lowercase method
    'loose.html': form('/_sys/data/loose.json', '<input name="v">', 'data-t-access=" PUBLIC "'),
    'lower.html': form('/_sys/data/lower.json', '<input name="v">', PUBLIC, 'post'),
    // a public form in an included part
    '_parts/pubform.html': '<form method="POST" action="/_sys/data/partpub.json" data-t-access="public"><input name="v"></form>',
    'with-part.html': '<html><body><div data-t-include="_parts/pubform.html"></div></body></html>',
    // forms that get nothing
    'private.html': form('/_sys/data/notes.json', '<input name="text" maxlength="20">'),
    'getform.html': form('/_sys/data/contacts.json', '<input name="q">', PUBLIC, 'GET'),
    'elsewhere.html': form('/subscribe', '<input name="email">', PUBLIC),
    'other-access.html': form('/_sys/data/other.json', '<input name="v">', 'data-t-access="other"'),
    // a hand-written field with the reserved names must not become a schema field
    'handwritten.html': form('/_sys/data/hand.json', '<input name="title"><input name="data-t-hp"><input type="hidden" name="data-t-ts">', PUBLIC),
    'login.html': '<html><body><form method="POST" action="/_sys/auth/login"><input type="password" name="password"></form></body></html>',
};

const rmDir = async (dir) => {
    for (let i = 0; i < 10; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
};
let settingsSeq = 0;
// The settings cache is keyed by mtime/size: pad so that two writes in the same millisecond still differ
const writeSettings = (dir, obj) => {
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify(obj) + ' '.repeat(++settingsSeq % 997));
};
const statsFile = (dir) => path.join(dir, '_sys', 'protection.json');
const readStatsFile = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const until = async (fn, ms = 6000) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timeout waiting for condition');
        await sleep(40);
    }
};
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// opts: { dev, password (true = admin password set), settings (object merged over BIG; null = no settings file), files,
//         server (EngineServer options; publicMinMs defaults to 0, `publicMinMs: undefined` means "the default"), trustProxy }
async function withServer(opts, fn) {
    const { dev = false, password = false, settings = {}, files = {}, server: serverOpts = {}, trustProxy = false } = opts;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-spam-'));
    for (const [name, content] of Object.entries({ ...PAGES, ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    if (settings !== null || password) {
        writeSettings(dir, { version: 1, ...(settings === null ? {} : { ...BIG, ...settings }), ...(password ? { adminPasswordHash: HASH } : {}) });
    }
    const logs = [];
    const o = { sqlite3, dev, trustProxy, publicMinMs: 0, ...serverOpts };
    if (o.publicMinMs === undefined) delete o.publicMinMs;
    const server = new EngineServer(0, (m) => logs.push(String(m)), o);
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    try {
        await fn({ server, base, dir, logs, port });
    } finally {
        await server.stop();
        await rmDir(dir);
    }
}

const raw = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts, headers: { Connection: 'close', ...(opts.headers || {}) } });
const api = (base, entity, qs = '') => `${base}/_sys/data/${entity}.json${qs}`;
const jsonWrite = (base, entity, method, qs, body, headers = {}) => raw(api(base, entity, qs), {
    method, headers: { ...JSON_H, ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
});
const formWrite = (base, entity, qs, fields, headers = {}) => raw(api(base, entity, qs), {
    method: 'POST', headers: { ...FORM_H, ...headers }, body: new URLSearchParams({ 'data-t-redirect': '/thanks.html', ...fields }).toString()
});
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const get = (base, p, headers = {}) => raw(base + p, { headers });
const login = (base) => raw(`${base}/_sys/auth/login`, {
    method: 'POST', headers: FORM_H, body: new URLSearchParams({ password: PASSWORD }).toString()
});
const loggedIn = async (base) => {
    const r = await login(base);
    const c = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(x => x.startsWith('bracify_session=')) || '';
    assert.ok(c, `login failed: ${r.status} ${loc(r)}`);
    return { Cookie: c.split(';')[0] };
};
const sessionKey = (dir) => auth.loadSessionKey(path.join(dir, '_sys'));
const count = async (entity) => (await db.find(entity, {})).length;

const accepted = (r, msg = '') => {
    assert.ok(r.status >= 200 && r.status < 400, `${msg} expected success, got ${r.status} ${loc(r)}`);
    assert.ok(!/[?&]error=/.test(loc(r)), `${msg} unexpected error: ${loc(r)}`);
};
const formRefused = (r, message, msg = '') => {
    assert.strictEqual(r.status, 303, `${msg} expected 303, got ${r.status} ${loc(r)}`);
    assert.match(loc(r), /^\/thanks\.html\?error=/, `${msg} ${loc(r)}`);
    assert.strictEqual(errOf(r), message, msg);
};
const jsonRefused = async (r, status, message, msg = '') => {
    assert.strictEqual(r.status, status, `${msg} expected ${status}, got ${r.status}`);
    const body = await r.json();
    assert.strictEqual(body.error, message, msg);
};

// ---------------------------------------------------------------------------------------------
// SSR injection
// ---------------------------------------------------------------------------------------------
const doc = (html) => new JSDOM(html).window.document;
const firstChildren = (el, n = 2) => Array.from(el.children).slice(0, n);

test('#124 SSR: a public create form gets exactly one honeypot block and one data-t-ts token', async (t) => {
    await withServer({ password: true }, async ({ base, dir }) => {
        const html = await (await get(base, '/contact.html')).text();
        const d = doc(html);
        const forms = d.querySelectorAll('form');
        assert.strictEqual(forms.length, 1);
        const f = forms[0];

        await t.test('the honeypot: hidden from people and assistive tech, never autofilled, empty', () => {
            const hps = f.querySelectorAll('input[name="data-t-hp"]');
            assert.strictEqual(hps.length, 1, 'exactly one honeypot input');
            const hp = hps[0];
            assert.strictEqual(hp.getAttribute('type'), 'text');
            assert.strictEqual(hp.getAttribute('tabindex'), '-1');
            assert.strictEqual(hp.getAttribute('autocomplete'), 'off');
            assert.ok(!hp.getAttribute('value'), 'empty value');
            const wrap = hp.closest('[aria-hidden="true"]');
            assert.ok(wrap && f.contains(wrap), 'inside an aria-hidden="true" block of the form');
            assert.match(wrap.getAttribute('style') || '', /-10000px/, 'moved off screen');
            assert.match(wrap.textContent, /Leave this field empty/);
            assert.strictEqual((html.match(/name="data-t-hp"/g) || []).length, 1);
        });

        await t.test('the token: one hidden input with a v1 token signed with the session key', () => {
            const tss = f.querySelectorAll('input[name="data-t-ts"]');
            assert.strictEqual(tss.length, 1, 'exactly one data-t-ts input');
            assert.strictEqual(tss[0].getAttribute('type'), 'hidden');
            const token = tss[0].getAttribute('value');
            assert.match(token, /^v1\.\d+\.[A-Za-z0-9_-]+$/);
            assert.strictEqual(token, tsFromHtml(html), 'the shared helper reads the same value');
            const key = sessionKey(dir);
            assert.strictEqual(protection.checkToken(key, token, Date.now() + 5000), 'ok');
            assert.strictEqual(protection.checkToken(key, token, Date.now() + 25 * 3600 * 1000), 'expired');
            assert.ok(Math.abs(Number(token.split('.')[1]) - Date.now()) < 60 * 1000, 'issued now');
        });

        await t.test('both are the first children of the form; the form fields are untouched', () => {
            const kids = firstChildren(f, 2);
            assert.ok(kids.some(k => k.querySelector && k.querySelector('input[name="data-t-hp"]')), 'honeypot block among the first two children');
            assert.ok(kids.some(k => k.matches && k.matches('input[name="data-t-ts"]')), 'token input among the first two children');
            assert.ok(f.querySelector('input[name="name"][required]'), 'the original field is still there');
            assert.ok(f.querySelector('button'));
            assert.strictEqual(f.getAttribute('action'), '/_sys/data/contacts.json');
        });
    });
});

test('#124 SSR: every public form of a page gets its own pair; included parts, lowercase method and loose access values count', async () => {
    await withServer({}, async ({ base }) => {
        const two = doc(await (await get(base, '/two.html')).text());
        for (const f of two.querySelectorAll('form')) {
            assert.strictEqual(f.querySelectorAll('input[name="data-t-hp"]').length, 1);
            assert.strictEqual(f.querySelectorAll('input[name="data-t-ts"]').length, 1);
        }
        assert.strictEqual(two.querySelectorAll('input[name="data-t-hp"]').length, 2);
        for (const p of ['/with-part.html', '/loose.html', '/lower.html', '/pubput.html', '/pubdel.html']) {
            const d = doc(await (await get(base, p)).text());
            assert.strictEqual(d.querySelectorAll('input[name="data-t-hp"]').length, 1, `${p}: honeypot`);
            assert.strictEqual(d.querySelectorAll('input[name="data-t-ts"]').length, 1, `${p}: token`);
        }
    });
});

test('#124 SSR: the PUT form of a public page lists neither field in its data-t-fields marker', async () => {
    await withServer({}, async ({ base }) => {
        const d = doc(await (await get(base, '/pubput.html')).text());
        const marker = d.querySelector('input[name="data-t-fields"]');
        if (marker) {
            const names = String(marker.getAttribute('value')).split(',').map(s => s.trim());
            assert.ok(!names.includes('data-t-hp') && !names.includes('data-t-ts'), 'listed: ' + names.join(','));
        }
    });
});

test('#124 SSR: forms that are not public, not POST, or not for the Data API get nothing', async () => {
    await withServer({}, async ({ base }) => {
        for (const p of ['/private.html', '/getform.html', '/elsewhere.html', '/other-access.html', '/index.html']) {
            const r = await get(base, p);
            assert.strictEqual(r.status, 200, p);
            const html = await r.text();
            assert.ok(!html.includes('data-t-hp') && !html.includes('data-t-ts'), `${p} must not carry the protection fields`);
        }
    });
});

test('#124 SSR: a page with a public form is never served from cache without revalidation, and every render has a fresh token', async () => {
    await withServer({}, async ({ base }) => {
        const first = await get(base, '/contact.html');
        assert.match(first.headers.get('cache-control') || '', /no-cache/i);
        const tokens = [tsFromHtml(await first.text())];
        for (let i = 0; i < 3; i++) {
            await sleep(8);
            const r = await get(base, '/contact.html');
            assert.match(r.headers.get('cache-control') || '', /no-cache/i);
            tokens.push(tsFromHtml(await r.text()));
        }
        assert.strictEqual(new Set(tokens).size, tokens.length, 'the template cache must not freeze a token: ' + tokens.join(' '));
        const times = tokens.map(x => Number(x.split('.')[1]));
        assert.deepStrictEqual([...times].sort((a, b) => a - b), times, 'later renders carry later times');
        // the include-based page too
        const a = tsFromHtml(await (await get(base, '/with-part.html')).text());
        await sleep(8);
        const b = tsFromHtml(await (await get(base, '/with-part.html')).text());
        assert.notStrictEqual(a, b);
    });
});

test('#124 SSR: the administrator also gets the fields (harmless), and dev mode injects too', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const h = await loggedIn(base);
        const html = await (await get(base, '/contact.html', h)).text();
        assert.ok(tsFromHtml(html), 'admin view has the token');
        assert.strictEqual(doc(html).querySelectorAll('input[name="data-t-hp"]').length, 1);
    });
    await withServer({ dev: true }, async ({ base }) => {
        const html = await (await get(base, '/contact.html')).text();
        assert.ok(tsFromHtml(html), 'the preview shows how the protection behaves');
        assert.strictEqual(doc(html).querySelectorAll('input[name="data-t-hp"]').length, 1);
    });
});

test('#124 SSR: the Studio server (manageProjects) injects nothing', async () => {
    await withServer({ server: { manageProjects: true, dev: false } }, async ({ base }) => {
        const html = await (await get(base, '/contact.html')).text();
        assert.ok(html.includes('<form'), 'the page is rendered');
        assert.ok(!html.includes('data-t-hp') && !html.includes('data-t-ts'));
    });
});

// ---------------------------------------------------------------------------------------------
// Honeypot
// ---------------------------------------------------------------------------------------------
test('#124 honeypot: a filled honeypot gives a fake success and stores nothing (form and JSON)', async (t) => {
    await withServer({}, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const ok = await formWrite(base, 'contacts', '', { name: 'Real', 'data-t-ts': tok });
        accepted(ok, 'baseline');
        assert.strictEqual(await count('contacts'), 1);

        await t.test('form: the same status and redirect as a real success', async () => {
            const bot = await formWrite(base, 'contacts', '', { name: 'Bot', 'data-t-hp': 'http://spam.example', 'data-t-ts': tok });
            assert.strictEqual(bot.status, ok.status);
            assert.strictEqual(loc(bot), loc(ok));
            assert.strictEqual(loc(bot), '/thanks.html');
            assert.strictEqual(await count('contacts'), 1, 'nothing stored');
        });

        await t.test('form: also with no token at all (the honeypot is checked before the token)', async () => {
            const bot = await formWrite(base, 'contacts', '', { name: 'Bot2', 'data-t-hp': 'x' });
            assert.strictEqual(bot.status, ok.status);
            assert.strictEqual(loc(bot), '/thanks.html');
            assert.strictEqual(await count('contacts'), 1);
        });

        await t.test('form: the Referer is used like in a real success when there is no data-t-redirect', async () => {
            const real = await raw(api(base, 'contacts'), { method: 'POST', headers: { ...FORM_H, Referer: base + '/contact.html' }, body: new URLSearchParams({ name: 'Ref', 'data-t-ts': tok }).toString() });
            const bot = await raw(api(base, 'contacts'), { method: 'POST', headers: { ...FORM_H, Referer: base + '/contact.html' }, body: new URLSearchParams({ name: 'Ref2', 'data-t-hp': 'x', 'data-t-ts': tok }).toString() });
            assert.strictEqual(bot.status, real.status);
            assert.strictEqual(loc(bot), loc(real));
            assert.strictEqual(await count('contacts'), 2, 'only the real one was stored');
        });

        await t.test('JSON: the same status and Location as a real JSON success, and nothing stored', async () => {
            const bot = await jsonWrite(base, 'contacts', 'POST', '', { name: 'Bot3', 'data-t-hp': 'x', 'data-t-ts': tok });
            assert.strictEqual(await count('contacts'), 2);
            const real = await jsonWrite(base, 'contacts', 'POST', '', { name: 'RealJson', 'data-t-ts': tok });
            assert.strictEqual(bot.status, real.status);
            assert.strictEqual(loc(bot), loc(real));
            assert.strictEqual(await bot.text(), await real.text());
            assert.strictEqual(await count('contacts'), 3, 'only the real one was stored');
        });

        await t.test('an empty honeypot is no reason to refuse', async () => {
            accepted(await formWrite(base, 'contacts', '', { name: 'Fine', 'data-t-hp': '', 'data-t-ts': tok }));
            assert.strictEqual(await count('contacts'), 4);
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------------------------
test('#124 token: missing, invalid or expired -> the reload message (form 303 ?error=, JSON 400); nothing stored', async (t) => {
    await withServer({}, async ({ base, dir }) => {
        const good = await fetchToken(base, '/contact.html');
        const key = sessionKey(dir);
        const flip = (s) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
        const bad = {
            'missing': undefined,
            'empty': '',
            'garbage': 'not-a-token',
            'tampered signature': flip(good),
            'expired (25 hours old)': protection.issueToken(key, Date.now() - 25 * 3600 * 1000),
            'from the future': protection.issueToken(key, Date.now() + 3600 * 1000),
            'signed with another key': protection.issueToken(Buffer.alloc(32, 7), Date.now() - 10000),
        };
        for (const [label, value] of Object.entries(bad)) {
            await t.test(`${label}: form`, async () => {
                const fields = { name: 'Spam' };
                if (value !== undefined) fields['data-t-ts'] = value;
                formRefused(await formWrite(base, 'contacts', '', fields), MSG.reload, label);
            });
            await t.test(`${label}: JSON`, async () => {
                const body = { name: 'Spam' };
                if (value !== undefined) body['data-t-ts'] = value;
                await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', body), 400, MSG.reload, label);
            });
        }
        assert.strictEqual(await count('contacts'), 0, 'nothing stored');

        await t.test('a valid token can be used again (stateless, valid for 24 hours)', async () => {
            accepted(await formWrite(base, 'contacts', '', { name: 'One', 'data-t-ts': good }));
            accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'Two', 'data-t-ts': good }));
            const old = protection.issueToken(key, Date.now() - 23 * 3600 * 1000);
            accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'Three', 'data-t-ts': old }));
            assert.strictEqual(await count('contacts'), 3);
        });

        await t.test('PUT and DELETE public forms need the token as well', async () => {
            await db.save('pubput', 'p1', { v: 'old' });
            await db.save('pubdel', 'd1', { v: 1 });
            formRefused(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'new' }), MSG.reload, 'PUT');
            await jsonRefused(await jsonWrite(base, 'pubput', 'PUT', '?id=p1', { v: 'new' }), 400, MSG.reload, 'JSON PUT');
            formRefused(await formWrite(base, 'pubdel', '?_method=DELETE&id=d1', {}), MSG.reload, 'DELETE');
            await jsonRefused(await jsonWrite(base, 'pubdel', 'DELETE', '?id=d1'), 400, MSG.reload, 'JSON DELETE');
            assert.strictEqual((await db.find('pubput', { id: 'p1' }))[0].v, 'old');
            assert.strictEqual(await count('pubdel'), 1);
            accepted(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'new', 'data-t-ts': good }), 'PUT with token');
            accepted(await formWrite(base, 'pubdel', '?_method=DELETE&id=d1', { 'data-t-ts': good }), 'DELETE with token');
            assert.strictEqual((await db.find('pubput', { id: 'p1' }))[0].v, 'new');
            assert.strictEqual(await count('pubdel'), 0);
        });
    });
});

test('#124 token: sent sooner than the minimum time -> the send-again message; later it works', async () => {
    await withServer({ server: { publicMinMs: undefined } }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        formRefused(await formWrite(base, 'contacts', '', { name: 'Quick', 'data-t-ts': tok }), MSG.again, 'form');
        await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', { name: 'Quick', 'data-t-ts': tok }), 400, MSG.again, 'JSON');
        assert.strictEqual(await count('contacts'), 0);
        await sleep(2200);
        accepted(await formWrite(base, 'contacts', '', { name: 'Human', 'data-t-ts': tok }), 'after 2 s');
        assert.strictEqual(await count('contacts'), 1);
    });
    // A wide minimum keeps the quick send inside it even when the machine is busy (full suite)
    await withServer({ server: { publicMinMs: 1500 } }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        formRefused(await formWrite(base, 'contacts', '', { name: 'Quick', 'data-t-ts': tok }), MSG.again);
        await sleep(1600);
        accepted(await formWrite(base, 'contacts', '', { name: 'Human', 'data-t-ts': tok }));
    });
});

// ---------------------------------------------------------------------------------------------
// Rate limit
// ---------------------------------------------------------------------------------------------
test('#124 rate limit: the default is 5 a minute per client; the 6th is refused (form and JSON), another client is not affected', async (t) => {
    await withServer({ settings: null, trustProxy: true }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const ip = (a) => ({ 'X-Forwarded-For': a });
        for (let i = 1; i <= 5; i++) accepted(await formWrite(base, 'contacts', '', { name: 'n' + i, 'data-t-ts': tok }, ip('198.51.100.10')), `send ${i}`);
        await t.test('the 6th (JSON) -> 429', async () => {
            await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', { name: 'n6', 'data-t-ts': tok }, ip('198.51.100.10')), 429, MSG.rate);
        });
        await t.test('the 7th (form) -> ?error=', async () => {
            formRefused(await formWrite(base, 'contacts', '', { name: 'n7', 'data-t-ts': tok }, ip('198.51.100.10')), MSG.rate);
            assert.strictEqual(await count('contacts'), 5);
        });
        await t.test('another address still sends', async () => {
            accepted(await formWrite(base, 'contacts', '', { name: 'other', 'data-t-ts': tok }, ip('198.51.100.11')));
        });
        await t.test('refusals by the token check do not use up the allowance', async () => {
            for (let i = 0; i < 10; i++) formRefused(await formWrite(base, 'contacts', '', { name: 'x' }, ip('198.51.100.12')), MSG.reload);
            for (let i = 1; i <= 5; i++) accepted(await formWrite(base, 'contacts', '', { name: 'v' + i, 'data-t-ts': tok }, ip('198.51.100.12')), `valid ${i}`);
            formRefused(await formWrite(base, 'contacts', '', { name: 'v6', 'data-t-ts': tok }, ip('198.51.100.12')), MSG.rate);
        });
    });
});

// The send limiter counts in fixed clock minutes: a test that counts sends within "one minute" must not start in the last seconds of one
const startOfFreshMinute = async (marginMs = 8000) => {
    const left = 60000 - (Date.now() % 60000);
    if (left < marginMs) await sleep(left + 50);
};

test('#124 rate limit: a change of publicPerMinute in the settings takes effect (up and down)', async () => {
    await startOfFreshMinute();
    await withServer({ settings: null, trustProxy: true }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/contact.html');
        const h = { 'X-Forwarded-For': '198.51.100.20' };
        for (let i = 1; i <= 5; i++) accepted(await formWrite(base, 'contacts', '', { name: 'n' + i, 'data-t-ts': tok }, h));
        formRefused(await formWrite(base, 'contacts', '', { name: 'n6', 'data-t-ts': tok }, h), MSG.rate, 'default 5');

        writeSettings(dir, { version: 1, publicPerMinute: 8, publicPerDay: 1000 });
        accepted(await formWrite(base, 'contacts', '', { name: 'n6', 'data-t-ts': tok }, h), 'raised to 8');
        accepted(await formWrite(base, 'contacts', '', { name: 'n7', 'data-t-ts': tok }, h));
        accepted(await formWrite(base, 'contacts', '', { name: 'n8', 'data-t-ts': tok }, h));
        formRefused(await formWrite(base, 'contacts', '', { name: 'n9', 'data-t-ts': tok }, h), MSG.rate, 'the 9th');

        writeSettings(dir, { version: 1, publicPerMinute: 2, publicPerDay: 1000 });
        formRefused(await formWrite(base, 'contacts', '', { name: 'low', 'data-t-ts': tok }, h), MSG.rate, 'lowered to 2');
        writeSettings(dir, { version: 1, publicPerMinute: 100, publicPerDay: 1000 });
        accepted(await formWrite(base, 'contacts', '', { name: 'high', 'data-t-ts': tok }, h), 'raised to 100');
        assert.strictEqual(await count('contacts'), 9);
    });
});

test('#124 rate limit: publicPerDay', async () => {
    await withServer({ settings: { publicPerMinute: 100, publicPerDay: 3 }, trustProxy: true }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const h = { 'X-Forwarded-For': '198.51.100.30' };
        for (let i = 1; i <= 3; i++) accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'n' + i, 'data-t-ts': tok }, h), `send ${i}`);
        await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', { name: 'n4', 'data-t-ts': tok }, h), 429, MSG.rate);
        formRefused(await formWrite(base, 'contacts', '', { name: 'n5', 'data-t-ts': tok }, h), MSG.rate);
        accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'other', 'data-t-ts': tok }, { 'X-Forwarded-For': '198.51.100.31' }), 'another address');
        assert.strictEqual(await count('contacts'), 4);
    });
});

test('#124 rate limit: PUT and DELETE of public forms count too; the administrator is never limited', async () => {
    await withServer({ password: true, settings: { publicPerMinute: 2, publicPerDay: 1000 }, trustProxy: true }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const h = { 'X-Forwarded-For': '198.51.100.40' };
        await db.save('pubput', 'p1', { v: 'old' });
        await db.save('pubdel', 'd1', { v: 1 });
        accepted(await formWrite(base, 'contacts', '', { name: 'a', 'data-t-ts': tok }, h));
        accepted(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'x', 'data-t-ts': tok }, h));
        formRefused(await formWrite(base, 'pubdel', '?_method=DELETE&id=d1', { 'data-t-ts': tok }, h), MSG.rate, 'the 3rd write of any kind');
        assert.strictEqual(await count('pubdel'), 1);

        const admin = { ...(await loggedIn(base)), 'X-Forwarded-For': '198.51.100.41' };
        for (let i = 0; i < 8; i++) accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'adm' + i }, admin), `admin ${i}`);
    });
});

// ---------------------------------------------------------------------------------------------
// Record cap
// ---------------------------------------------------------------------------------------------
test('#124 record cap: a public create is refused once the entity has publicMaxRecords records; PUT is not affected', async (t) => {
    await withServer({ password: true, settings: { publicMaxRecords: 2 } }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        await t.test('the first two creates work', async () => {
            accepted(await formWrite(base, 'capped', '', { v: 'one', 'data-t-ts': tok }));
            accepted(await jsonWrite(base, 'capped', 'POST', '', { v: 'two', 'data-t-ts': tok }));
            assert.strictEqual(await count('capped'), 2);
        });
        await t.test('the third is refused: 429 for JSON, ?error= for a form', async () => {
            await jsonRefused(await jsonWrite(base, 'capped', 'POST', '', { v: 'three', 'data-t-ts': tok }), 429, MSG.cap);
            formRefused(await formWrite(base, 'capped', '', { v: 'three', 'data-t-ts': tok }), MSG.cap);
            assert.strictEqual(await count('capped'), 2);
        });
        await t.test('PUT of an existing record is not affected by the cap', async () => {
            const id = (await db.find('capped', {}))[0].id;
            accepted(await formWrite(base, 'capped', `?_method=PUT&id=${encodeURIComponent(id)}`, { v: 'changed', 'data-t-ts': tok }), 'form PUT');
            accepted(await jsonWrite(base, 'capped', 'PUT', `?id=${encodeURIComponent(id)}`, { v: 'changed again', 'data-t-ts': tok }), 'JSON PUT');
            assert.strictEqual((await db.find('capped', { id }))[0].v, 'changed again');
            assert.strictEqual(await count('capped'), 2);
        });
        await t.test('the cap is per entity: another public entity still takes creates', async () => {
            accepted(await formWrite(base, 'contacts', '', { name: 'Ann', 'data-t-ts': tok }));
        });
        await t.test('the administrator is not limited by the cap', async () => {
            const h = await loggedIn(base);
            accepted(await jsonWrite(base, 'capped', 'POST', '', { v: 'admin' }, h));
            assert.strictEqual(await count('capped'), 3);
        });
        await t.test('a raised cap takes effect at once', async () => {
            writeSettings(dir, { version: 1, ...BIG, publicMaxRecords: 10, adminPasswordHash: HASH });
            accepted(await formWrite(base, 'capped', '', { v: 'four', 'data-t-ts': tok }));
            assert.strictEqual(await count('capped'), 4);
        });
    });
});

test('#124 record cap: records that were there before count (default cap is 10000, not hit by a small entity)', async () => {
    await withServer({ settings: { publicMaxRecords: 2 } }, async ({ base }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        await db.save('capped', 'seed1', { v: 's1' });
        await db.save('capped', 'seed2', { v: 's2' });
        formRefused(await formWrite(base, 'capped', '', { v: 'x', 'data-t-ts': tok }), MSG.cap);
        assert.strictEqual(await count('capped'), 2);
    });
    await withServer({ settings: {} }, async ({ base }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        for (let i = 0; i < 12; i++) accepted(await jsonWrite(base, 'capped', 'POST', '', { v: String(i), 'data-t-ts': tok }));
        assert.strictEqual(await count('capped'), 12);
    });
});

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------
test('#124 size: a public body over 32 KB, or with more than 100 fields, is refused', async (t) => {
    await withServer({}, async ({ base }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        await t.test('JSON over 32768 bytes -> 413', async () => {
            const r = await jsonWrite(base, 'capped', 'POST', '', { v: 'a'.repeat(40000), 'data-t-ts': tok });
            assert.strictEqual(r.status, 413);
        });
        await t.test('a form over 32768 bytes -> ?error=The form is too large.', async () => {
            formRefused(await formWrite(base, 'capped', '', { v: 'a'.repeat(40000), 'data-t-ts': tok }), MSG.big);
        });
        await t.test('JSON with 150 fields -> 413; a form with 150 fields -> ?error=', async () => {
            const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['f' + i, 'x']));
            assert.strictEqual((await jsonWrite(base, 'capped', 'POST', '', { ...many, 'data-t-ts': tok })).status, 413);
            formRefused(await formWrite(base, 'capped', '', { ...many, 'data-t-ts': tok }), MSG.big);
        });
        await t.test('a body of 20 KB and 60 fields are fine', async () => {
            accepted(await jsonWrite(base, 'capped', 'POST', '', { v: 'a'.repeat(20000), 'data-t-ts': tok }), '20 KB');
            const some = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['f' + i, 'x']));
            accepted(await formWrite(base, 'capped', '', { ...some, 'data-t-ts': tok }), '60 fields');
        });
        await t.test('nothing oversized was stored', async () => {
            const rows = await db.find('capped', {});
            assert.strictEqual(rows.length, 2);
            assert.ok(rows.every(r => !('f149' in r) && String(r.v || '').length <= 20000));
        });
    });
});

const rawRequest = (port, headLines, bodyChunks) => new Promise((resolve, reject) => {
    const net = require('node:net');
    const sock = net.connect(port, '127.0.0.1');
    let out = '';
    sock.on('data', d => { out += d; });
    sock.on('error', reject);
    sock.on('close', () => resolve(out));
    sock.write(headLines.join('\r\n') + '\r\n\r\n');
    for (const c of bodyChunks) sock.write(c.length.toString(16) + '\r\n' + c + '\r\n');
    sock.write('0\r\n\r\n');
});

test('#124 size: a chunked body (no Content-Length) over 32 KB is refused too, and nothing is stored', async (t) => {
    await withServer({}, async ({ base, port }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        const chunks = (text) => text.match(/[\s\S]{1,8000}/g);
        await t.test('JSON', async () => {
            const body = JSON.stringify({ v: 'a'.repeat(90000), 'data-t-ts': tok });
            const res = await rawRequest(port, ['POST /_sys/data/capped.json HTTP/1.1', 'Host: x', 'Connection: close', 'Content-Type: application/json', 'Accept: application/json', 'Transfer-Encoding: chunked'], chunks(body));
            assert.match(res, /^HTTP\/1\.1 413/);
        });
        await t.test('urlencoded', async () => {
            const body = new URLSearchParams({ v: 'a'.repeat(90000), 'data-t-ts': tok, 'data-t-redirect': '/thanks.html' }).toString();
            const res = await rawRequest(port, ['POST /_sys/data/capped.json HTTP/1.1', 'Host: x', 'Connection: close', 'Content-Type: application/x-www-form-urlencoded', 'Transfer-Encoding: chunked'], chunks(body));
            assert.match(res, /^HTTP\/1\.1 303/);
            assert.match(res, /error=The%20form%20is%20too%20large/);
        });
        assert.strictEqual(await count('capped'), 0, 'nothing stored');
    });
});

test('#124 size: nested values count as fields (JSON, urlencoded brackets and dots)', async (t) => {
    await withServer({}, async ({ base }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + i, 1]));
        await t.test('JSON object nested in an object', async () => {
            assert.strictEqual((await jsonWrite(base, 'capped', 'POST', '', { n: many(150), 'data-t-ts': tok })).status, 413);
        });
        await t.test('JSON array', async () => {
            assert.strictEqual((await jsonWrite(base, 'capped', 'POST', '', { n: Array.from({ length: 150 }, (_, i) => i), 'data-t-ts': tok })).status, 413);
        });
        await t.test('urlencoded brackets', async () => {
            const f = { 'data-t-ts': tok };
            for (let i = 0; i < 150; i++) f[`n[${i}]`] = 'x';
            formRefused(await formWrite(base, 'capped', '', f), MSG.big);
        });
        await t.test('urlencoded dotted names', async () => {
            const f = { 'data-t-ts': tok };
            for (let i = 0; i < 150; i++) f[`n.k${i}`] = 'x';
            formRefused(await formWrite(base, 'capped', '', f), MSG.big);
        });
        await t.test('a modest nested body is fine', async () => {
            accepted(await jsonWrite(base, 'capped', 'POST', '', { n: many(40), 'data-t-ts': tok }));
        });
        assert.strictEqual(await count('capped'), 1);
    });
});

test('#124 reserved names: dotted and bracketed children of data-t-* fields are never stored (admin too)', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const h = await loggedIn(base);
        const fields = { id: 'r1', name: 'Ann', 'data-t-hp.x': '', 'data-t-ts.y': '2', 'data-t-fields.z': '3', 'data-t-redirect.w': '4' };
        accepted(await formWrite(base, 'contacts', '', { ...fields, 'data-t-ts': tok }));
        accepted(await formWrite(base, 'contacts', '', { ...fields, id: 'r2', 'data-t-ts[a]': '5' }, h));
        for (const id of ['r1', 'r2']) {
            const rec = (await db.find('contacts', { id }))[0];
            assert.ok(rec, id);
            assert.deepStrictEqual(Object.keys(rec).filter(k => k !== '_created_at' && k !== '_updated_at').sort(), ['id', 'name'], JSON.stringify(rec));
        }
    });
});

test('#124 size: the administrator may send a larger body', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const h = await loggedIn(base);
        accepted(await jsonWrite(base, 'capped', 'POST', '', { v: 'a'.repeat(40000) }, h));
        assert.strictEqual(await count('capped'), 1);
    });
});

// ---------------------------------------------------------------------------------------------
// Exempt, stripped, mode
// ---------------------------------------------------------------------------------------------
const protectedKeys = (rec) => Object.keys(rec).filter(k => k.startsWith('data-t-'));

test('#124 the administrator skips every check; data-t-hp and data-t-ts are never stored, also on admin writes', async (t) => {
    await withServer({ password: true, settings: { publicPerMinute: 1, publicPerDay: 1, publicMaxRecords: 1 }, trustProxy: true }, async ({ base }) => {
        const h = { ...(await loggedIn(base)), 'X-Forwarded-For': '198.51.100.50' };
        await t.test('no token, a filled honeypot, over every limit: all accepted', async () => {
            for (let i = 0; i < 4; i++) accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'a' + i }, h), `json ${i}`);
            accepted(await formWrite(base, 'contacts', '', { name: 'f1', 'data-t-hp': 'filled' }, h), 'form with honeypot');
            accepted(await formWrite(base, 'contacts', '', { name: 'f2', 'data-t-ts': 'garbage' }, h), 'form with a garbage token');
            assert.strictEqual(await count('contacts'), 6, 'the honeypot is not a bot signal for the administrator: it is stored as a record');
        });
        await t.test('neither field is in any stored record', async () => {
            const rows = await db.find('contacts', {});
            for (const r of rows) assert.deepStrictEqual(protectedKeys(r), [], JSON.stringify(r));
            const named = rows.find(r => r.name === 'f1');
            assert.ok(named && !('data-t-hp' in named));
            await jsonWrite(base, 'contacts', 'POST', '', { id: 'adm-json', name: 'j', 'data-t-hp': 'x', 'data-t-ts': 'y' }, h);
            assert.deepStrictEqual(protectedKeys((await db.find('contacts', { id: 'adm-json' }))[0]), []);
        });
        await t.test('an admin PUT does not store them either, and no validation trips over them', async () => {
            await db.save('pubput', 'p1', { v: 'old' });
            accepted(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'new', 'data-t-hp': 'x', 'data-t-ts': 'y' }, h));
            const rec = (await db.find('pubput', { id: 'p1' }))[0];
            assert.strictEqual(rec.v, 'new');
            assert.deepStrictEqual(protectedKeys(rec), []);
        });
    });
});

test('#124 stripped on public writes: the stored record never has data-t-hp / data-t-ts (create and PUT)', async () => {
    await withServer({}, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        accepted(await formWrite(base, 'contacts', '', { id: 'c1', name: 'Ann', 'data-t-hp': '', 'data-t-ts': tok }));
        accepted(await jsonWrite(base, 'contacts', 'POST', '', { id: 'c2', name: 'Bob', 'data-t-ts': tok }));
        for (const id of ['c1', 'c2']) {
            const rec = (await db.find('contacts', { id }))[0];
            assert.ok(rec, id);
            assert.deepStrictEqual(Object.keys(rec).filter(k => k !== '_created_at' && k !== '_updated_at').sort(), ['id', 'name'], JSON.stringify(rec));
        }
        await db.save('pubput', 'p1', { v: 'old' });
        accepted(await formWrite(base, 'pubput', '?_method=PUT&id=p1', { v: 'new', 'data-t-hp': '', 'data-t-ts': tok }));
        const put = (await db.find('pubput', { id: 'p1' }))[0];
        assert.strictEqual(put.v, 'new');
        assert.deepStrictEqual(protectedKeys(put), []);
    });
});

test('#124 non-public writes are not protected: anonymous in dev keeps the #106 warning and needs no token, nothing is limited', async () => {
    await withServer({ dev: true, settings: { publicPerMinute: 1, publicPerDay: 1, publicMaxRecords: 1 }, trustProxy: true }, async ({ base, logs }) => {
        const h = { 'X-Forwarded-For': '198.51.100.60' };
        for (let i = 0; i < 6; i++) accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'n' + i }, h), `json ${i}`);
        accepted(await formWrite(base, 'notes', '', { text: 'form', 'data-t-hp': 'ignored here' }, h));
        assert.strictEqual(await count('notes'), 7);
        assert.ok(logs.some(l => l.includes('[Access]') && l.includes('notes')), 'the #106 warning is still logged');
        assert.ok((await db.find('notes', {})).every(r => protectedKeys(r).length === 0), 'the reserved fields are stripped here too');
    });
});

test('#124 production: an anonymous non-public write is still refused with the #106 message (not a protection message)', async () => {
    await withServer({ password: true }, async ({ base }) => {
        const r = await jsonWrite(base, 'notes', 'POST', '', { text: 'x' });
        assert.strictEqual(r.status, 401);
        assert.match((await r.json()).error, /log in/i);
    });
});

test('#124 dev mode: the protections apply to public forms in the preview as well', async (t) => {
    await withServer({ dev: true, settings: { publicPerMinute: 2, publicPerDay: 1000 }, trustProxy: true }, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        const h = { 'X-Forwarded-For': '198.51.100.70' };
        await t.test('no token: refused', async () => {
            formRefused(await formWrite(base, 'contacts', '', { name: 'x' }, h), MSG.reload);
            await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', { name: 'x' }, h), 400, MSG.reload);
        });
        await t.test('honeypot: fake success', async () => {
            const bot = await formWrite(base, 'contacts', '', { name: 'Bot', 'data-t-hp': 'x', 'data-t-ts': tok }, h);
            accepted(bot, 'fake success');
            assert.strictEqual(loc(bot), '/thanks.html');
            assert.strictEqual(await count('contacts'), 0);
        });
        await t.test('with the token it works, and the rate limit applies', async () => {
            accepted(await formWrite(base, 'contacts', '', { name: 'a', 'data-t-ts': tok }, h));
            accepted(await formWrite(base, 'contacts', '', { name: 'b', 'data-t-ts': tok }, h));
            formRefused(await formWrite(base, 'contacts', '', { name: 'c', 'data-t-ts': tok }, h), MSG.rate);
            assert.strictEqual(await count('contacts'), 2);
        });
    });
});

test('#124 the Studio server (manageProjects) never applies the protections', async () => {
    await withServer({ server: { manageProjects: true, dev: false }, settings: { publicPerMinute: 1, publicPerDay: 1, publicMaxRecords: 1 } }, async ({ base, server, dir }) => {
        // Its Data API takes no writes (#129), so the sends are those of its own screens
        await server.studioData.projects.add({ id: 'p', name: 'p', path: dir });
        for (let i = 0; i < 4; i++) {
            const r = await fetch(`${base}/_sys/studio/projects/update?project=p`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `name=n${i}&port=` });
            assert.strictEqual(r.status, 303);
            assert.match(r.headers.get('location'), /notice=saved/, `send ${i}`);
        }
        assert.strictEqual((await db.find('projects', { id: 'p' }))[0].name, 'n3');
    });
});

// ---------------------------------------------------------------------------------------------
// Never schema fields
// ---------------------------------------------------------------------------------------------
test('#124 data-t-hp and data-t-ts are never schema fields (Studio schema, write validation)', async () => {
    await withServer({ server: { manageProjects: true, dev: false } }, async ({ server, dir }) => {
        await db.save('projects', 'hp1', { id: 'hp1', name: 'Hand', path: dir, port: '0', status: 'stopped' });
        const schema = await server.studioData.fetch('_sys/studio/schema.json?project=hp1&entity=hand');
        assert.ok(schema, 'the hand entity has a schema');
        const names = schema.fields.map(f => f.name);
        assert.ok(names.includes('title'), 'control: the normal field is listed: ' + names);
        assert.ok(!names.includes('data-t-hp') && !names.includes('data-t-ts'), 'reserved names are not fields: ' + names);
        const entities = await server.studioData.fetch('_sys/studio/entities.json?project=hp1');
        const hand = entities.find(e => e.entity === 'hand');
        assert.ok(hand && !hand.fields.some(f => f.name === 'data-t-hp' || f.name === 'data-t-ts'));
    });
    await withServer({}, async ({ base }) => {
        const tok = await fetchToken(base, '/contact.html');
        accepted(await formWrite(base, 'hand', '', { title: 'T', 'data-t-hp': '', 'data-t-ts': tok }));
        const rec = (await db.find('hand', {}))[0];
        assert.strictEqual(rec.title, 'T');
        assert.deepStrictEqual(protectedKeys(rec), []);
    });
});

// ---------------------------------------------------------------------------------------------
// protection.json
// ---------------------------------------------------------------------------------------------
test('#124 protection.json: counts per reason after refusals, in the documented shape', async () => {
    await withServer({ settings: { publicPerMinute: 3, publicPerDay: 1000 }, trustProxy: true }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/contact.html');
        const key = sessionKey(dir);
        const h = { 'X-Forwarded-For': '198.51.100.80' };
        assert.ok(!fs.existsSync(statsFile(dir)) || readStatsFile(statsFile(dir)).total.rate === 0, 'nothing refused yet');

        accepted(await formWrite(base, 'contacts', '', { name: 'bot1', 'data-t-hp': 'x', 'data-t-ts': tok }, h));
        accepted(await jsonWrite(base, 'contacts', 'POST', '', { name: 'bot2', 'data-t-hp': 'x', 'data-t-ts': tok }, h));
        formRefused(await formWrite(base, 'contacts', '', { name: 'x' }, h), MSG.reload);
        formRefused(await formWrite(base, 'contacts', '', { name: 'x', 'data-t-ts': 'junk' }, h), MSG.reload);
        await jsonRefused(await jsonWrite(base, 'contacts', 'POST', '', { name: 'x', 'data-t-ts': protection.issueToken(key, Date.now() - 25 * 3600 * 1000) }, h), 400, MSG.reload);
        assert.strictEqual((await jsonWrite(base, 'contacts', 'POST', '', { v: 'a'.repeat(40000), 'data-t-ts': tok }, h)).status, 413);
        for (let i = 0; i < 3; i++) accepted(await formWrite(base, 'contacts', '', { name: 'ok' + i, 'data-t-ts': tok }, h));
        formRefused(await formWrite(base, 'contacts', '', { name: 'late', 'data-t-ts': tok }, h), MSG.rate);

        const stats = await until(() => {
            const j = readStatsFile(statsFile(dir));
            return j && j.total && j.total.rate === 1 && j.total.token === 3 && j.total.honeypot === 2 && j.total.size === 1 ? j : null;
        }, 6000);
        const want = { rate: 1, honeypot: 2, tooFast: 0, token: 3, cap: 0, size: 1 };
        assert.strictEqual(stats.version, 1);
        assert.ok(!Number.isNaN(Date.parse(stats.since)), 'since is an ISO time');
        assert.deepStrictEqual(stats.total, want);
        assert.deepStrictEqual(stats.today, { date: ymd(Date.now()), ...want });
        assert.deepStrictEqual(stats.nearCap, {});
        assert.strictEqual(await count('contacts'), 3);
    });
});

test('#124 protection.json: the too-fast reason, and the cap reason with the near-cap entity', async () => {
    await withServer({ server: { publicMinMs: undefined } }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/contact.html');
        formRefused(await formWrite(base, 'contacts', '', { name: 'fast', 'data-t-ts': tok }), MSG.again);
        const s = await until(() => { const j = readStatsFile(statsFile(dir)); return j && j.total.tooFast === 1 ? j : null; });
        assert.strictEqual(s.total.token, 0, 'too fast is its own reason');
        assert.strictEqual(s.today.tooFast, 1);
    });
    await withServer({ settings: { publicMaxRecords: 3 } }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        for (let i = 0; i < 3; i++) accepted(await jsonWrite(base, 'capped', 'POST', '', { v: String(i), 'data-t-ts': tok }));
        formRefused(await formWrite(base, 'capped', '', { v: 'x', 'data-t-ts': tok }), MSG.cap);
        const s = await until(() => { const j = readStatsFile(statsFile(dir)); return j && j.total.cap === 1 && j.nearCap && j.nearCap.capped ? j : null; });
        assert.strictEqual(s.today.cap, 1);
        assert.strictEqual(s.nearCap.capped.count, 3);
        assert.strictEqual(s.nearCap.capped.cap, 3);
        assert.ok(!Number.isNaN(Date.parse(s.nearCap.capped.at)));
    });
});

test('#124 protection.json: an entity is listed as near the cap once it crosses 80% (and not before)', async () => {
    await withServer({ settings: { publicMaxRecords: 10 } }, async ({ base, dir }) => {
        const tok = await fetchToken(base, '/capped-new.html');
        for (let i = 0; i < 7; i++) accepted(await jsonWrite(base, 'capped', 'POST', '', { v: String(i), 'data-t-ts': tok }));
        await sleep(1600);
        const before = readStatsFile(statsFile(dir));
        assert.ok(!before || !before.nearCap || !before.nearCap.capped, '7 of 10 is not near the cap');
        accepted(await jsonWrite(base, 'capped', 'POST', '', { v: '7', 'data-t-ts': tok }));
        const s = await until(() => { const j = readStatsFile(statsFile(dir)); return j && j.nearCap && j.nearCap.capped ? j : null; });
        assert.strictEqual(s.nearCap.capped.count, 8);
        assert.strictEqual(s.nearCap.capped.cap, 10);
        assert.deepStrictEqual(s.total, { rate: 0, honeypot: 0, tooFast: 0, token: 0, cap: 0, size: 0 });
    });
});

test('#124 protection.json: written to the data folder (dataDir) when there is one, not next to the project', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-spam-data-'));
    try {
        await withServer({ server: { dataDir } }, async ({ base, dir }) => {
            const tok = await fetchToken(base, '/contact.html');
            accepted(await formWrite(base, 'contacts', '', { name: 'bot', 'data-t-hp': 'x', 'data-t-ts': tok }));
            const s = await until(() => readStatsFile(path.join(dataDir, 'protection.json')));
            assert.strictEqual(s.total.honeypot, 1);
            await sleep(300);
            assert.ok(!fs.existsSync(statsFile(dir)), 'not in <project>/_sys');
        });
    } finally { await rmDir(dataDir); }
});

test('#124 protection.json: refusals of the #106 login guard and admin writes are not counted', async () => {
    await withServer({ password: true }, async ({ base, dir }) => {
        assert.strictEqual((await jsonWrite(base, 'notes', 'POST', '', { text: 'x' })).status, 401);
        const h = await loggedIn(base);
        accepted(await jsonWrite(base, 'notes', 'POST', '', { text: 'x', 'data-t-hp': 'y' }, h));
        formRefused(await formWrite(base, 'contacts', '', { name: 'x' }), MSG.reload);
        const s = await until(() => { const j = readStatsFile(statsFile(dir)); return j && j.total.token === 1 ? j : null; });
        assert.deepStrictEqual(s.total, { rate: 0, honeypot: 0, tooFast: 0, token: 1, cap: 0, size: 0 });
    });
});

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #120 review: what a refused form send must never keep or echo (passwords, files), what the flash must not do
// (cross-site fixation, logs), and the small hardening items (script breakout, long messages, encoded /_sys referers).

const require = createRequire(import.meta.url);
const EngineServer = require('../../server/index.cjs');
const sqlite3 = require('sqlite3').verbose();

const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const page = (lang, body) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"></head><body>${body}</body></html>`;

const FILES = {
    'done.html': page('en', 'done'),
    // the account form: names that the plain field-name rule does not accept, a file, a text field
    'a.html': page('en', `<form id="f" method="POST" action="/_sys/data/acct.json" data-t-redirect="/done.html">
<label for="f-name">Name</label><input id="f-name" name="name" maxlength="5">
<input type="password" name="my pw"><input type="password" name="パスワード"><input type="password" name="c[d]"><input type="file" name="doc">
<input name="note" maxlength="100"><textarea name="free"></textarea></form>`),
    // a password that is declared only in another form of the same entity
    'b.html': page('en', '<form method="POST" action="/_sys/data/acct.json"><input name="name" maxlength="5"><input type="password" name="onlyb"></form>'),
    'w.html': page('en', '<form id="f" method="POST" action="/_sys/data/crumbs.json" data-t-redirect="/done.html"><input name="title" maxlength="3"><textarea name="body" maxlength="3"></textarea></form>'),
    'emoji.html': page('en', `<form method="POST" action="/_sys/data/emo.json"><label for="f-e">${'a'.repeat(299)}\u{1F600}</label><input id="f-e" name="emoji" required></form>`)
};

async function withServer(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-formerr2-'));
    for (const [name, content] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), content);
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1 }));
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev: true });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    try { await fn({ base, logs }); }
    finally { await server.stop(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
}

const raw = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts, headers: { Connection: 'close', ...(opts.headers || {}) } });
const post = (base, entity, body, referer, headers = {}) => raw(`${base}/_sys/data/${entity}.json`, {
    method: 'POST', headers: { ...FORM_H, Origin: base, ...(referer ? { Referer: referer.startsWith('http') ? referer : base + referer } : {}), ...headers }, body
});
const flashId = (r) => { const c = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).find(x => /^bracify_flash=/.test(x)); return c ? c.split(';')[0].slice(14) || null : null; };
const loc = (r) => r.headers.get('location') || '';
const errOf = (r) => new URL(loc(r), 'http://x').searchParams.get('error');
const stateOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="__bracify_state__">(.*?)<\/script>/s)[1]);

test('#120 secrets: password and file values are never kept, whatever the field name looks like', async () => {
    await withServer(async ({ base }) => {
        const body = new URLSearchParams({
            name: 'toolong', 'my pw': 'SECRET-A', 'パスワード': 'SECRET-B', 'c[d]': 'SECRET-C', doc: 'SECRET-D', onlyb: 'SECRET-E', note: 'visible-note', free: 'visible-free'
        }).toString();
        const r = await post(base, 'acct', body, '/a.html');
        assert.strictEqual(r.status, 303);
        const id = flashId(r);
        assert.ok(id, 'the visible input is kept');
        const res = await raw(base + '/a.html', { headers: { Cookie: 'bracify_flash=' + id } });
        const html = await res.text();
        for (const s of ['SECRET-A', 'SECRET-B', 'SECRET-C', 'SECRET-D', 'SECRET-E']) assert.ok(!html.includes(s), `${s} is nowhere in the page or its state`);
        const state = stateOf(html);
        assert.strictEqual(state.sys.__flash.values.note, 'visible-note');
        assert.strictEqual(state.sys.__flash.values.free, 'visible-free');
        assert.ok(!('_sys' in state.data), 'the flash is not repeated under data._sys');
        assert.match(res.headers.get('cache-control') || '', /no-store/, 'an applied flash is never cached, also on a non-public form page');
    });
});

test('#120 secrets: an entity without any form keeps no values (errors only)', async () => {
    await withServer(async ({ base }) => {
        const r = await post(base, 'noform', 'a=VALUE-1&id[]=x', '/done.html');
        assert.strictEqual(r.status, 303);
        assert.strictEqual(flashId(r), null);
    });
});

test('#120 restore: a </script> breakout in a restored value stays escaped (state script and attribute)', async () => {
    await withServer(async ({ base }) => {
        const evil = '</script><script>window.PWNED=1</script>"><img src=x onerror=alert(1)>';
        const r = await post(base, 'crumbs', new URLSearchParams({ title: evil, body: evil }).toString(), '/w.html');
        const res = await raw(base + '/w.html', { headers: { Cookie: 'bracify_flash=' + flashId(r) } });
        const html = await res.text();
        const doc = new JSDOM(html).window.document;
        assert.ok(!Array.from(doc.querySelectorAll('script')).some(sc => sc.textContent.includes('PWNED') && sc.type !== 'application/json'), 'no script was injected');
        assert.ok(!doc.getElementById('__bracify_state__').textContent.includes('<'), 'the state script holds no raw <');
        assert.strictEqual(doc.querySelector('[name=title]').value, evil);
        assert.strictEqual(doc.querySelector('[name=body]').value, evil);
        assert.strictEqual(doc.querySelectorAll('img').length, 0, 'no injected element');
        assert.strictEqual(stateOf(html).sys.__flash.values.title, evil, 'the state round-trips through JSON.parse');
    });
});

test('#120 logs: no submitted value reaches the server logger during a refusal and a restore', async () => {
    await withServer(async ({ base, logs }) => {
        const r = await post(base, 'crumbs', new URLSearchParams({ title: 'LOGMARK-1', body: 'LOGMARK-2' }).toString(), '/w.html');
        await (await raw(base + '/w.html', { headers: { Cookie: 'bracify_flash=' + flashId(r) } })).text();
        assert.ok(logs.length > 0);
        assert.ok(!logs.some(l => l.includes('LOGMARK')), logs.filter(l => l.includes('LOGMARK')).join('\n'));
    });
});

test('#120 fixation: the flash is kept only when the destination is the same-origin Referer page', async (t) => {
    await withServer(async ({ base }) => {
        const body = new URLSearchParams({ title: 'toolong', 'data-t-redirect': '/done.html' }).toString();
        await t.test('Referer: cookie set', async () => {
            const r = await post(base, 'crumbs', body, '/w.html');
            assert.ok(loc(r).startsWith('/w.html?error='));
            assert.ok(flashId(r));
        });
        for (const [label, ref] of [['no Referer', null], ['foreign Referer', 'https://evil.example/w.html'], ['/_sys Referer', '/_sys/studio/x'], ['encoded /_sys Referer', '/%5Fsys/studio/x'], ['encoded /_sys Referer (lowercase)', '/%5fsys/data/x.json']]) {
            await t.test(`${label}: back to data-t-redirect with ?error=, no cookie`, async () => {
                const r = await post(base, 'crumbs', body, ref);
                assert.strictEqual(r.status, 303);
                assert.ok(loc(r).startsWith('/done.html?error='), loc(r));
                assert.strictEqual(flashId(r), null);
            });
        }
    });
});

test('#120 messages: a 300-character cut never splits a surrogate pair', async () => {
    await withServer(async ({ base }) => {
        const r = await post(base, 'emo', '', '/emoji.html');
        assert.strictEqual(r.status, 303, 'a redirect, not a JSON 500');
        const e = errOf(r);
        assert.strictEqual(Array.from(e).length, 300);
        assert.ok(e.startsWith('a'.repeat(299) + '\u{1F600}'));
        assert.doesNotThrow(() => encodeURIComponent(e));
    });
});

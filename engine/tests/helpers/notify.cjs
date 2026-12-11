'use strict';
// Shared helpers for the inbox / mail notification / webhook tests (#108). Not a test file.
//
// Spec: docs/ja/notify.md. Seams (internal design): EngineServer options `mailTransport` (async (message) => info; nodemailer
// message fields: from, to, subject, text, replyTo) and `webhookFetch` (a fetch(url, init) look-alike), and `server.notifier.idle()`.
// Nothing here touches the network: mails and webhook calls are captured in memory.

const fs = require('fs');
const os = require('os');
const path = require('path');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3').verbose();
const { fetchToken } = require('./protection.cjs');

const OWNER = 'owner@example.test';
const SENDER = 'sender@example.test';
const SMTP_PASSWORD = 'SMTP-PASSWORD-MARKER-4f8a91';
const VISITOR = 'visitor.marker@visitor.example';
const BIG = { publicPerMinute: 100000, publicPerDay: 100000 };
// A complete mail setup that needs no preset: the transport is injected, so host and port are never contacted
const MAIL_SETTINGS = { mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'ssl', smtpUser: SENDER, notifyTo: OWNER };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const page = (lang, body) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>t</title></head><body>${body}</body></html>`;

const PAGES = {
    'index.html': page('en', 'home'),
    'thanks.html': page('en', 'thanks'),
    // a public notify form with an auto-reply (Japanese)
    'contact.html': page('ja', `<form id="c" method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-autoreply data-t-redirect="/thanks.html">
  <label for="f-name">お名前</label><input id="f-name" name="name" required maxlength="40">
  <label for="f-email">メールアドレス</label><input id="f-email" type="email" name="email" required>
  <label for="f-body">お問い合わせ内容</label><textarea id="f-body" name="body" maxlength="500"></textarea>
  <label for="f-isbn">ISBN</label><input id="f-isbn" name="meta.isbn" maxlength="30">
  <label for="f-pw">パスワード</label><input id="f-pw" type="password" name="pw">
  <button>送信</button></form>`),
    // a second form of the same entity: English, notify but no auto-reply, and no password field
    'contact-en.html': page('en-US', `<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-redirect="/thanks.html">
  <label for="f-name">Name</label><input id="f-name" name="name" required maxlength="40">
  <label for="f-email">Email</label><input id="f-email" type="email" name="email" required>
  <label for="f-body">Message</label><textarea id="f-body" name="body" maxlength="500"></textarea>
  <button>Send</button></form>`),
    // an entity without any notify form
    'plain.html': page('en', '<form method="POST" action="/_sys/data/notes.json" data-t-redirect="/thanks.html"><label for="f-text">Text</label><input id="f-text" name="text" maxlength="100"></form>'),
    // data-t-autoreply without data-t-notify does nothing
    'autoonly.html': page('en', '<form method="POST" action="/_sys/data/ar_only.json" data-t-autoreply data-t-redirect="/thanks.html"><label for="f-email">Email</label><input id="f-email" type="email" name="email"><label for="f-note">Note</label><input id="f-note" name="note"></form>'),
    // one entity, two pages: notify only (English) and notify + auto-reply (Japanese)
    'orders-a.html': page('en', '<form method="POST" action="/_sys/data/orders.json" data-t-notify data-t-redirect="/thanks.html"><label for="f-item">Item</label><input id="f-item" name="item"><label for="f-mail">Mail address</label><input id="f-mail" type="email" name="mail"></form>'),
    'orders-b.html': page('ja', '<form method="POST" action="/_sys/data/orders.json" data-t-notify data-t-autoreply data-t-redirect="/thanks.html"><label for="f-item">品名</label><input id="f-item" name="item"><label for="f-mail">連絡先</label><input id="f-mail" type="email" name="mail"></form>'),
    // data-t-notify is per entity: this form of the same entity has no attribute, creates through it still notify
    'book-a.html': page('en', '<form method="POST" action="/_sys/data/bookings.json" data-t-notify data-t-redirect="/thanks.html"><label for="f-who">Who</label><input id="f-who" name="who"></form>'),
    'book-b.html': page('en', '<form method="POST" action="/_sys/data/bookings.json" data-t-redirect="/thanks.html"><label for="f-who">Who</label><input id="f-who" name="who"></form>')
};

// opts: { dev = true, mail = true (write the mail settings + _sys/secrets.json), settings (merged over the mail settings),
//         secrets (override the secrets file content; null = no file), files, password (admin password hash), webhookUrl,
//         transport (async (message, ctx) => info), webhookFetch (async (url, init) => response-like), serverOptions }
async function withNotifyServer(opts, fn) {
    const { dev = true, mail = true, settings = {}, files = {}, adminHash = null, webhookUrl = null, serverOptions = {} } = opts;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-notify-'));
    for (const [name, content] of Object.entries({ ...PAGES, ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    fs.mkdirSync(path.join(dir, '_sys'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({
        version: 1, ...BIG, ...(mail ? MAIL_SETTINGS : {}), ...(webhookUrl ? { webhookUrl } : {}), ...(adminHash ? { adminPasswordHash: adminHash } : {}), ...settings
    }));
    const secrets = 'secrets' in opts ? opts.secrets : (mail ? { version: 1, smtpPassword: SMTP_PASSWORD } : null);
    if (secrets) fs.writeFileSync(path.join(dir, '_sys', 'secrets.json'), JSON.stringify(secrets));

    const logs = [], mails = [], hooks = [];
    const ctx = { logs, mails, hooks, dir };
    const mailTransport = async (message) => {
        mails.push(message);
        if (opts.transport) return opts.transport(message, ctx);
        return { messageId: 'test' };
    };
    const webhookFetch = async (url, init) => {
        const entry = { url, init: init || {}, body: null };
        try { entry.body = JSON.parse(init && init.body); } catch (e) { /* not JSON: asserted by the tests */ }
        hooks.push(entry);
        if (opts.webhookFetch) return opts.webhookFetch(url, init, ctx);
        return { ok: true, status: 200 };
    };
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev, publicMinMs: 0, mailTransport, webhookFetch, ...serverOptions });
    await server.setCurrentProjectPath(dir);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const raw = (url, o = {}) => fetch(url, { redirect: 'manual', ...o, headers: { Connection: 'close', ...(o.headers || {}) } });
    // A form send like a browser's (urlencoded, same-origin Origin, the Referer of the page holding the form)
    const post = (entity, fields, { qs = '', referer, headers = {}, token } = {}) => raw(`${base}/_sys/data/${entity}.json${qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, ...(referer ? { Referer: base + referer } : {}), ...headers },
        body: new URLSearchParams({ 'data-t-redirect': '/thanks.html', ...(token ? { 'data-t-ts': token } : {}), ...fields }).toString()
    });
    const sendJson = (entity, data, { method = 'POST', qs = '', referer, headers = {} } = {}) => raw(`${base}/_sys/data/${entity}.json${qs}`, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: base, ...(referer ? { Referer: base + referer } : {}), ...headers },
        body: data === undefined ? undefined : JSON.stringify(data)
    });
    const token = (p = '/contact.html') => fetchToken(base, p);
    try {
        await fn({ base, dir, server, logs, mails, hooks, raw, post, sendJson, token, records: (e, f = {}) => db.find(e, f), idle: () => server.notifier.idle() });
    } finally {
        await server.stop();
        for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (e) { await sleep(200); } }
    }
}

// Header values of a captured mail message (nodemailer style fields), as strings
const headerValues = (m) => [m.from, m.to, m.subject, m.replyTo, m.cc, m.bcc].filter(v => v !== undefined && v !== null).map(v => [].concat(v).join(','));
const toOf = (m) => [].concat(m.to).join(',');
const lines = (text) => String(text).replace(/\r\n/g, '\n').replace(/\n$/, '');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

module.exports = { OWNER, SENDER, SMTP_PASSWORD, VISITOR, BIG, MAIL_SETTINGS, PAGES, page, sleep, withNotifyServer, headerValues, toOf, lines, deferred };

'use strict';
// Shared helpers for the tests of names and values that are not public. Not a test file.
// Spec: docs/ja/project-structure.md ("公開されないファイル"), docs/ja/data-api.md ("パスワードの項目").

const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const sqlite3 = require('sqlite3');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const { csr } = require('../core/helpers.cjs');

const ADMIN = '<meta name="bracify-access" content="admin">';
const PASSWORD = 'admin-password-1';
const page = (body, head = '') => `<!DOCTYPE html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
const source = (name, query, attrs = '') => `<link data-t-source="${name}" href="_sys/data/${query.replace(/^\w+/, '$&.json').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"${attrs}>`;
const dom = (html) => new JSDOM(html).window.document;
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

function write(dir, files) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return dir;
}
const project = (files) => write(fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-private-')), files);

// The data that the page state gives to the browser
const stateOf = (html) => JSON.parse(dom(html).getElementById('__bracify_state__').textContent);

// The fields a browser would send with a form of a page: [name, value]
function fieldsOf(form) {
    const outside = form.id ? Array.from(form.ownerDocument.querySelectorAll(`[form="${form.id}"]`)) : [];
    return [...form.querySelectorAll('input, select, textarea'), ...outside].filter(el => el.name).map(el => [el.name, el.value]);
}

// The same, as a browser decides it: nothing that is disabled, not checked or not chosen. change: other values (undefined: not sent)
function sentFields(form, change = {}) {
    const doc = form.ownerDocument;
    const fields = [];
    for (const el of doc.querySelectorAll('input[name], select[name], textarea[name]')) {
        const own = el.hasAttribute('form') ? el.getAttribute('form') === form.id : form.contains(el);
        if (!own || !el.name || el.matches(':disabled') || ['file', 'submit', 'image', 'button'].includes(el.type)) continue;
        if (['checkbox', 'radio'].includes(el.type) && !el.checked) continue;
        const values = el.tagName === 'SELECT' ? Array.from(el.selectedOptions).filter(o => !o.disabled).map(o => o.value) : [el.value];
        for (const v of values) fields.push([el.name, v]);
    }
    const names = new Set(fields.map(([n]) => n));
    return [...fields.filter(([n]) => !(n in change)), ...Object.entries(change).filter(([n, v]) => v !== undefined && (names.has(n) || !form.querySelector(`[name="${n}"]:disabled`)))];
}

// The first form of a page, after the script of the page ran in the browser (js) or as the server sent it: fn(form)
async function withForm(html, url, js, fn) {
    if (!js) return fn(dom(html).querySelector('form'));
    const c = await csr(html, { url });
    try { return fn(c.document.querySelector('form')); } finally { c.cleanup(); }
}

// Runs fn with a project server. opts: the options of EngineServer; admin: sets an administrator password
async function withSite(files, { admin = false, ...opts }, fn) {
    const dir = project(files);
    if (admin) write(dir, { '_sys/settings.json': { version: 1, ...files['_sys/settings.json'], adminPasswordHash: auth.hashPassword(PASSWORD) } });
    const logs = [];
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, publicMinMs: 0, watch: false, ...opts });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    const ask = async (url, { headers = {}, ...init } = {}) => {
        const r = await fetch(base + url, { redirect: 'manual', ...init, headers: { Connection: 'close', Accept: 'text/html', ...headers } });
        return { status: r.status, headers: r.headers, cookies: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), body: await r.text() };
    };
    const post = (url, fields, headers = {}) => ask(url, { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, ...headers } });
    const json = (method, url, body, headers = {}) => ask(url, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: base, ...headers } });
    // Opens a page and sends its first form with some fields changed (undefined: not sent)
    const submit = async (url, change = {}, headers = {}) => {
        const opened = await ask(url, { headers });
        const form = dom(opened.body).querySelector('form');
        const seen = new Set();
        const fields = fieldsOf(form).filter(([n]) => !(n in change) || change[n] !== undefined).map(([n, v]) => { seen.add(n); return [n, n in change ? change[n] : v]; });
        for (const [n, v] of Object.entries(change)) if (!seen.has(n) && v !== undefined) fields.push([n, v]);
        return post('/' + form.getAttribute('action').replace(/^\//, ''), fields, { Referer: base + url, ...headers });
    };
    const login = async () => ({ Cookie: (await post('/_sys/auth/login', { password: PASSWORD })).cookies });
    const record = async (entity, id = '1') => (await db.find(entity, { id }))[0];
    try {
        await fn({ dir, server, base, logs, ask, post, json, submit, login, record, db });
    } finally {
        await server.stop();
        rm(dir);
    }
}

module.exports = { ADMIN, page, source, dom, rm, write, project, stateOf, fieldsOf, sentFields, withForm, withSite };

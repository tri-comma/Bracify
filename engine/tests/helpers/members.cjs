'use strict';
// Shared helpers for the tests of the members (#112). Not a test file.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const EngineServer = require('../../server/index.cjs');
const auth = require('../../server/auth.cjs');
const { tsFromHtml } = require('./protection.cjs');
const { tempDir } = require('./studio.cjs');

const ADMIN_PASSWORD = 'correct horse battery';
const ADMIN_HASH = auth.hashPassword(ADMIN_PASSWORD);
const PASSWORD = 'member-password-1';
const DOCS = path.resolve(__dirname, '../../../docs');

// The html blocks of docs/<lang>/members.md
const docsHtml = (lang = 'ja') => Array.from(fs.readFileSync(path.join(DOCS, lang, 'members.md'), 'utf8').matchAll(/```html\n([\s\S]*?)```/g), m => m[1]);
const page = (body, { head = '', lang = 'ja' } = {}) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>t</title>${head}</head><body>${body}</body></html>`;
const USER = '<meta name="bracify-access" content="user">', ADMIN = '<meta name="bracify-access" content="admin">';

// The pages of the docs as they are written there, and a member page
const docsSite = (lang = 'ja') => {
    const [register, login, menu, account, meta, form] = docsHtml(lang);
    const [head, body] = account.split(/<\/head>\n\.\.\.\n/);
    const inner = (part) => part.replace(/<\/?head>/g, '');
    return {
        'index.html': page(menu, { lang }), 'register.html': page(register, { lang }), 'login.html': page(login, { lang }),
        'account.html': page(menu + body, { head: inner(head), lang }), 'member.html': page(menu + '<p>MEMBER-SECRET</p>', { head: inner(meta), lang }),
        'reserve.html': page(form, { head: USER, lang }), 'thanks.html': page('THANKS', { lang })
    };
};

const writeFiles = (dir, files) => {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
};

// A browser: keeps the cookies, sends the page a form is on, and does not follow a redirect
const browser = (base, headers = {}) => {
    const cookies = new Map();
    const b = {
        cookies, sent: [],
        async go(url, options = {}) {
            const r = await fetch(base + url, {
                redirect: 'manual', ...options,
                headers: { Connection: 'close', ...headers, ...(cookies.size ? { Cookie: Array.from(cookies, ([k, v]) => `${k}=${v}`).join('; ') } : {}), ...options.headers }
            });
            for (const line of r.headers.getSetCookie()) {
                b.sent.push(line);
                const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
                if (/Max-Age=0\b/.test(line)) cookies.delete(name); else cookies.set(name, value);
            }
            const text = await r.text(), location = r.headers.get('location') || '';
            const to = new URL(location, base);
            return { status: r.status, text, headers: r.headers, location, page: to.pathname, query: Object.fromEntries(to.searchParams) };
        },
        // from: the page of the form. Its spam token goes along when it has one.
        async post(url, fields = {}, { from = '/index.html', headers: more = {}, ts = true } = {}) {
            const token = ts ? tsFromHtml((await b.go(from)).text) : null;
            return b.go(url, {
                method: 'POST', body: new URLSearchParams([...(token ? [['data-t-ts', token]] : []), ...Object.entries(fields)]).toString(),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base + from, ...more }
            });
        },
        register: (fields = {}, options) => b.post('/_sys/auth/register', { email: 'taro@example.com', name: 'Taro', password: PASSWORD, 'data-t-redirect': '/member.html', ...fields }, { from: '/register.html', ...options }),
        login: (fields = {}, options) => b.post('/_sys/auth/login', { email: 'taro@example.com', password: PASSWORD, 'data-t-redirect': '/member.html', ...fields }, { from: '/login.html', ...options }),
        admin: (fields = {}, options) => b.post('/_sys/auth/login', { password: ADMIN_PASSWORD, ...fields }, { from: '/index.html', ...options })
    };
    return b;
};

// A site with members. members: the setting; settings: more of them; options: of EngineServer
async function withSite({ members = 'open', files = {}, settings = {}, admin = true, lang = 'ja', prepare = () => { }, ...options }, fn) {
    const dir = tempDir('bracify-members-'), logs = [];
    writeFiles(dir, { ...docsSite(lang), ...files });
    const save = (more) => writeFiles(dir, { '_sys/settings.json': JSON.stringify({ version: 1, publicPerMinute: 100000, publicPerDay: 100000, ...(admin ? { adminPasswordHash: ADMIN_HASH } : {}), ...(members ? { members } : {}), ...settings, ...more }) });
    save();
    await prepare(dir);
    const server = new EngineServer(0, (m) => logs.push(String(m)), { sqlite3, dev: false, publicMinMs: 0, watch: false, ...options });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    try {
        await fn({ dir, server, base, logs, save, browser: (headers) => browser(base, headers), records: async (entity) => require('../../server/db/index.cjs').find(entity, {}) });
    } finally { await server.stop(); }
}

module.exports = { ADMIN_PASSWORD, ADMIN_HASH, PASSWORD, USER, ADMIN, page, docsHtml, docsSite, writeFiles, browser, withSite };

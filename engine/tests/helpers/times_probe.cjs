'use strict';
// Not a test file: run by record_times.test.js in a process with its own TZ. Prints as JSON what a site in Asia/Tokyo shows
// and saves at a fixed time, on the server and after the browser (jsdom, in the same TZ) ran the engine.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');
const sqlite3 = require('sqlite3');

const PAGE = `<!DOCTYPE html><html><head>
<link data-t-source="news" href="_sys/data/news.json?_created_at:gte={_sys.today}&_created_at:lte={_sys.today}">
<script src="bracify.js"></script></head><body><p id="today">{_sys.today}</p>
<p id="now">{_sys.now | date: 'yyyy/mm/dd HH:MM'}</p><p id="part" data-t-include="_parts/now.html"></p>
<ul><li data-t-list="news">{news.id} {news._created_at | date: 'yyyy/mm/dd HH:MM'}</li></ul>
<b data-t-if="news._created_at:lte=2026-12-11">in</b></body></html>`;

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-tz-'));
    fs.mkdirSync(path.join(dir, '_sys', 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, '_parts'));
    fs.writeFileSync(path.join(dir, '_parts', 'now.html'), '{_sys.now}');
    fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
    fs.writeFileSync(path.join(dir, '_sys', 'settings.json'), JSON.stringify({ version: 1, timeZone: 'Asia/Tokyo' }));
    const log = console.log;
    console.log = () => { };
    let now = Date.parse('2026-12-10T14:59:59.999Z');
    const server = new EngineServer(0, () => { }, { sqlite3, now: () => now });
    await server.setCurrentProjectPath(dir);
    const base = `http://127.0.0.1:${await server.start()}`;
    const post = (body, qs = '') => fetch(`${base}/_sys/data/news.json${qs}`, { method: 'POST', redirect: 'manual', headers: { Connection: 'close', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await post({ id: 'before' });
    now += 1;
    await post({ id: 'day' });
    const saved = (await db.find('news', { id: 'day' }))[0];
    const html = await (await fetch(base + '/', { headers: { Connection: 'close' } })).text();
    const shown = (document) => ({
        today: document.getElementById('today').textContent, now: document.getElementById('now').textContent,
        part: document.getElementById('part').textContent, news: Array.from(document.querySelectorAll('li'), e => e.textContent), cond: !!document.querySelector('b')
    });
    const ssr = shown(new JSDOM(html).window.document);
    const dom = new JSDOM(html.replace(/<script src="[^"]*bracify.js"><\/script>/, ''), { url: base + '/', runScripts: 'outside-only' });
    const state = JSON.parse(dom.window.document.getElementById('__bracify_state__').textContent);
    dom.window.console.log = () => { };
    dom.window.eval(fs.readFileSync(path.join(__dirname, '../../lib/engine.cjs'), 'utf8'));
    await dom.window.Bracify.initializeBracify();
    const csr = { ...shown(dom.window.document), sys: { today: dom.window._sys.today, now: dom.window._sys.now } };
    await fetch(`${base}/_sys/data/news.json?_method=DELETE&_created_at:lt=2026-12-11`, { method: 'POST', redirect: 'manual', headers: { Connection: 'close' } });
    const left = (await db.find('news', {})).map(r => r.id);
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    log(JSON.stringify({ zone: state.sys.__timeZone, saved, ssr, csr, left }));
})().catch((e) => { console.error(e); process.exit(1); });

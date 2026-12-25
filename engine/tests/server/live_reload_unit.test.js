import { describe, test, before, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Issue #132: the parts of the preview's automatic update (watch-tree.cjs, live-reload.cjs, DbManager.dataVersion)

const require = createRequire(import.meta.url);
const { watchTree } = require('../../server/watch-tree.cjs');
const { LiveReload, kindOf, allowed } = require('../../server/live-reload.cjs');
const db = require('../../server/db/index.cjs');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-live-unit-'));
let seq = 0;
const mkDir = (files = {}) => {
    const dir = path.join(tmpRoot, 'p' + (++seq));
    fs.mkdirSync(dir);
    for (const [name, text] of Object.entries(files)) write(dir, name, text);
    return dir;
};
const write = (dir, name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (what, fn) => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
        if (await fn()) return;
        await sleep(20);
    }
    assert.fail('timeout: ' + what);
};
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 }));

describe('kindOf', () => {
    const table = {
        page: ['index.html', 'a.htm', 'app.js', 'app.mjs', 'i.png', 'i.jpg', 'i.jpeg', 'i.gif', 'i.webp', 'i.avif', 'i.svg', 'favicon.ico',
            'INDEX.HTML', 'img/Photo.JPG', 'blog/2026/post.html', '_parts/header.html', '_PARTS/Header.html', '_parts/x.css', '_parts/x.js',
            'shop/_parts/x.css', '_parts\\header.html', '_parts\\x.css', '_sys/data/books.json', '_sys/data/My-books_2.json',
            '_sys/DATA/books.json', '_sys\\data\\books.json'],
        css: ['style.css', 'STYLE.CSS', 'css/site.css', 'css\\site.css'],
        null: ['_sys/data/x/y.json', '_sys/data/a.json.12.tmp', '_sys/data/a.b.json', '_sys/data/x.html', '_sys/data', '_sys', '_sys/uploads/abc.png',
            '_sys/uploads/x.html', '_sys/feeds/k.json', '_sys/secrets.json', '_sys/settings.json', '_sys/session.key', '_sys/protection.json',
            '_sys/data.db', '_sys/data.db-journal', '_sys/x.css', '.git/index.html', '.git/x.css', 'a/.cache/x.js', '.hidden.html',
            '_parts/.header.html', 'node_modules/a/index.js', 'sub/node_modules/a.css', '_sys\\uploads\\a.png',
            'index.html~', 'index.html.tmp', '.index.html.swp', '4913', '_parts/header.html~', '_parts/4913', '_parts/#header.html#',
            'readme.md', 'notes.txt', 'data.json', 'font.woff2', '_parts', 'images']
    };
    for (const [kind, names] of Object.entries(table)) {
        test(kind, () => { for (const name of names) assert.strictEqual(String(kindOf(name)), kind, name); });
    }
});

describe('allowed', () => {
    const ok = (headers) => allowed({ headers });

    test('Host: localhost and IP addresses only', () => {
        for (const host of ['localhost', 'localhost:3000', 'LOCALHOST:3000', '127.0.0.1:3000', '192.168.1.10:3000', '[::1]', '[::1]:3000', 'a.localhost:3000']) {
            assert.strictEqual(ok({ host }), true, host);
        }
        for (const host of ['evil.example', 'evil.example:3000', 'localhost.evil.example', '127.0.0.1.evil.example', 'my-pc:3000', 'notlocalhost',
            '', undefined, '[::1', '::1', '[evil]', 'localhost:', 'localhost:x', '1.2.3', '999.1.1.1', 'a@localhost', 'evil.example/.localhost']) {
            assert.strictEqual(ok({ host }), false, String(host));
        }
    });

    test('Origin: absent, or the same host and port', () => {
        const host = 'localhost:3000';
        assert.strictEqual(ok({ host, origin: 'http://localhost:3000' }), true);
        assert.strictEqual(ok({ host: 'LocalHost:3000', origin: 'http://localhost:3000' }), true);
        for (const origin of ['http://localhost:3001', 'http://127.0.0.1:3000', 'https://evil.example', 'null', '', 'file://']) {
            assert.strictEqual(ok({ host, origin }), false, origin);
        }
    });

    test('Sec-Fetch-Site: absent or same-origin', () => {
        const host = 'localhost:3000';
        assert.strictEqual(ok({ host, 'sec-fetch-site': 'same-origin' }), true);
        for (const site of ['same-site', 'cross-site', 'none', '']) assert.strictEqual(ok({ host, 'sec-fetch-site': site }), false, site);
    });
});

describe('watchTree', () => {
    // Runs `change` until `file` is reported: the events of a recursive watch (Windows, macOS) may start a moment late
    const watching = async (files, fn) => {
        const dir = mkDir(files);
        const seen = [];
        const errors = [];
        const w = watchTree(dir, (rel) => seen.push(rel && rel.split(path.sep).join('/')), (e) => errors.push(e));
        const expect = async (what, change, file) => {
            seen.length = 0;
            change();
            await until(what, () => seen.includes(file));
        };
        try { await fn({ dir, seen, expect, w }); } finally { w.close(); }
        assert.deepStrictEqual(errors, []);
    };
    const replace = (dir, name, text) => {
        write(dir, name + '.tmp', text);
        fs.renameSync(path.join(dir, name + '.tmp'), path.join(dir, name));
    };

    test('every save is reported, also after a save by renaming', async () => {
        await watching({ 'index.html': 'a', '_parts/h.html': 'a' }, async ({ dir, expect }) => {
            for (const file of ['index.html', '_parts/h.html']) {
                await expect('plain save', () => write(dir, file, 'b'), file);
                await expect('save by renaming', () => replace(dir, file, 'c'), file);
                await expect('plain save after it', () => write(dir, file, 'd'), file);
                await expect('second save by renaming', () => replace(dir, file, 'e'), file);
                await expect('vim', () => {
                    fs.renameSync(path.join(dir, file), path.join(dir, file + '~'));
                    write(dir, file, 'f');
                    fs.unlinkSync(path.join(dir, file + '~'));
                }, file);
                await expect('plain save after vim', () => write(dir, file, 'g'), file);
                await expect('removed', () => fs.unlinkSync(path.join(dir, file)), file);
                await expect('created again', () => write(dir, file, 'h'), file);
            }
        });
    });

    test('new folders, and files in renamed folders', async () => {
        await watching({ 'old/deep/a.html': 'a' }, async ({ dir, expect }) => {
            await expect('file in a new nested folder', () => write(dir, 'new/sub/x.html', 'x'), 'new/sub/x.html');
            await expect('and its next save', () => write(dir, 'new/sub/x.html', 'y'), 'new/sub/x.html');
            fs.renameSync(path.join(dir, 'old'), path.join(dir, 'moved'));
            await expect('save in the renamed folder', () => write(dir, 'moved/deep/a.html', 'b'), 'moved/deep/a.html');
            await expect('removed there', () => fs.unlinkSync(path.join(dir, 'moved/deep/a.html')), 'moved/deep/a.html');
        });
    });

    test('a folder that is removed and created again', async () => {
        await watching({ 'sub/a.html': 'a', 'sub/deep/b.html': 'b' }, async ({ dir, expect }) => {
            for (const text of ['x', 'y']) {
                await expect('removed', () => fs.rmSync(path.join(dir, 'sub'), { recursive: true }), 'sub');
                await expect('created again', () => write(dir, 'sub/deep/b.html', text), 'sub/deep/b.html');
                await expect('saved there', () => write(dir, 'sub/deep/b.html', text + text), 'sub/deep/b.html');
                await expect('new file there', () => write(dir, 'sub/a.html', text), 'sub/a.html');
            }
        });
    });

    test('a folder that is moved away: "something changed", as its files are not reported', { skip: ['win32', 'darwin'].includes(process.platform) && 'only where each folder is watched' }, async () => {
        await watching({ 'sub/a.html': 'a' }, async ({ dir, seen, expect }) => {
            await expect('moved away', () => fs.renameSync(path.join(dir, 'sub'), dir + '-away'), null);
            assert.ok(!seen.includes('sub/a.html'));
            await expect('moved back', () => fs.renameSync(dir + '-away', path.join(dir, 'sub')), 'sub/a.html');
        });
    });

    test('dot folders and node_modules are not reported', async () => {
        await watching({ '.git/a.html': 'a', 'node_modules/m/a.js': 'a', 'index.html': 'a' }, async ({ dir, seen, expect }) => {
            write(dir, '.git/a.html', 'b');
            write(dir, 'node_modules/m/a.js', 'b');
            write(dir, '.git/new/b.html', 'b');
            // Reported after the ones above would have been
            write(dir, 'index.html', 'b');
            await until('index.html', () => seen.includes('index.html'));
            assert.deepStrictEqual(seen.filter(f => /git|node_modules/.test(f)), []);
            await expect('still watching', () => write(dir, 'index.html', 'c'), 'index.html');
        });
    });

    test('nothing after close(); a folder that does not exist is one error, not a crash', async () => {
        const dir = mkDir({ 'index.html': 'a' });
        const seen = [], other = [];
        const w = watchTree(dir, (rel) => seen.push(rel), assert.fail);
        const control = watchTree(dir, (rel) => other.push(rel), assert.fail);
        w.close();
        w.close();
        write(dir, 'index.html', 'b');
        await until('the open watch reports', () => other.includes('index.html'));
        control.close();
        assert.deepStrictEqual(seen, []);

        const errors = [];
        watchTree(path.join(dir, 'none'), assert.fail, (e) => errors.push(e)).close();
        assert.strictEqual(errors.length, 1);
    });
});

describe('dataVersion', () => {
    let dir, own;
    before(async () => {
        db.setDriver(require('sqlite3'));
        dir = mkDir({ '_sys/data/s.json': '[{"id":"1","n":1}]' });
        own = await db.openProject(dir);
    });
    after(() => own.close());
    const studio = async (fn) => {
        const other = await db.openProject(dir);
        try { await fn(other); } finally { await other.close(); }
    };
    const changes = async (fn) => {
        const start = await own.dataVersion();
        assert.strictEqual(typeof start, 'number');
        await fn();
        return (await own.dataVersion()) !== start;
    };

    test("the server's own writes do not change it", async () => {
        assert.strictEqual(await changes(() => own.save('t', '1', { a: 1 })), false);
        assert.strictEqual(await changes(() => own.save('s', '2', { n: 2 })), false, 'marks the data file as changed');
        assert.strictEqual(await changes(() => own.remove('t', { id: '1' })), false);
        write(dir, '_sys/data/n.json', '[{"id":"1"}]');
        assert.strictEqual(await changes(() => own.find('n', {})), false, 'imports the data file');
    });

    test('Studio: looking and saving the same content do not change it, a real change does', async () => {
        await own.save('t', '1', { a: 1 });
        assert.strictEqual(await changes(() => studio(async (o) => { await o.find('t', {}); await o.seedState('s'); })), false, 'list');
        assert.strictEqual(await changes(() => studio((o) => o.studioSave('t', '1', { a: 1 }))), false, 'same content');
        assert.strictEqual(await changes(() => studio((o) => o.studioSave('t', '2', { a: 1 }))), true, 'create');
        assert.strictEqual(await changes(() => studio((o) => o.studioSave('t', '1', { a: 2 }))), true, 'update');
        assert.strictEqual(await changes(() => studio((o) => o.studioRemove('t', { id: '1' }))), true, 'delete');
        assert.strictEqual(await changes(() => studio((o) => o.studioSave('n', '2', { a: 2 }))), true, 'also written to the data file');
        assert.strictEqual(await changes(() => own.find('n', {})), false, 'the page view after it');
    });

    test('null when the database is closed', async () => {
        const other = await db.openProject(dir);
        await other.close();
        assert.strictEqual(await other.dataVersion(), null);
    });
});

describe('LiveReload versions', () => {
    const start = async (files, dataVersion = async () => 1) => {
        const dir = mkDir(files);
        const live = new LiveReload({ hasProject: () => true, isListening: () => true, dataVersion, logger: assert.fail });
        await live.reset(dir);
        const [id] = live.version.split('.');
        // The page and CSS numbers after the changes reported so far
        const numbers = async (options) => {
            await live.settle(options);
            assert.strictEqual(live.version.split('.')[0], id);
            return live.version.split('.').slice(1).join('.');
        };
        return { dir, live, numbers };
    };

    test('pages, style sheets, a removed style sheet, several files at once', async () => {
        const { dir, live, numbers } = await start({ 'index.html': 'a', 'a.css': 'a', 'b.css': 'b' });
        assert.match(live.version, /^[0-9a-f]{8}\.0\.0$/);
        write(dir, 'index.html', 'bb');
        live.fileChanged('index.html');
        assert.strictEqual(await numbers(), '1.0');
        write(dir, 'a.css', 'bb');
        live.fileChanged('a.css');
        assert.strictEqual(await numbers(), '1.1');
        for (const f of ['index.html', 'a.css', 'b.css', 'new.html']) { write(dir, f, 'ccc'); live.fileChanged(f); live.fileChanged(f); }
        assert.strictEqual(await numbers(), '2.2');
        fs.unlinkSync(path.join(dir, 'b.css'));
        live.fileChanged('b.css');
        assert.strictEqual(await numbers(), '3.2', 'a removed style sheet reloads the page');
        write(dir, 'b.css', 'again');
        live.fileChanged('b.css');
        assert.strictEqual(await numbers(), '3.3');
        live.close();
    });

    test('a report without a change does not count: unchanged file, private file, temporary file that is gone', async () => {
        const { dir, live, numbers } = await start({ 'index.html': 'a', '_sys/settings.json': '{}' });
        live.fileChanged('index.html');
        write(dir, '_sys/settings.json', '{"a":1}');
        live.fileChanged(path.join('_sys', 'settings.json'));
        live.fileChanged('gone.html');
        assert.strictEqual(await numbers(), '0.0');
        assert.strictEqual(live.hasPending, false);
        live.close();
    });

    test('a report without a name: one update when a shown file differs, none otherwise', async () => {
        const { dir, live, numbers } = await start({ 'index.html': 'a', 'sub/a.css': 'a', '_sys/data.db': 'x', 'gone.html': 'a' });
        write(dir, '_sys/data.db', 'xx');
        write(dir, '_sys/uploads/x.png', 'x');
        write(dir, 'node_modules/m/i.js', 'x');
        live.fileChanged(null);
        assert.strictEqual(await numbers(), '0.0');
        write(dir, 'sub/a.css', 'bb');
        live.fileChanged(null);
        assert.strictEqual(await numbers(), '0.1');
        write(dir, 'index.html', 'bb');
        write(dir, 'sub/new.html', 'new');
        fs.unlinkSync(path.join(dir, 'gone.html'));
        live.fileChanged(null);
        assert.strictEqual(await numbers(), '1.1');
        live.fileChanged(null);
        assert.strictEqual(await numbers(), '1.1');
        live.close();
    });

    test('data and files are counted together; the regular data check leaves waiting files alone', async () => {
        let value = 5;
        const { dir, live, numbers } = await start({ 'index.html': 'a' }, async () => value);
        assert.strictEqual(await numbers({ onlyData: true }), '0.0');
        value = 6;
        assert.strictEqual(await numbers({ onlyData: true }), '1.0');
        value = null;
        assert.strictEqual(await numbers(), '1.0', 'unknown is no change');
        value = 6;
        assert.strictEqual(await numbers(), '1.0', 'the last known value is kept');
        value = 7;
        write(dir, 'index.html', 'bb');
        live.fileChanged('index.html');
        assert.strictEqual(await numbers({ onlyData: true }), '1.0');
        assert.strictEqual(await numbers(), '2.0');
        live.close();
    });

    test('close() during reset(): not ready', async () => {
        const answers = [];
        const live = new LiveReload({ hasProject: () => true, isListening: () => true, dataVersion: () => new Promise((resolve) => answers.push(resolve)), logger: assert.fail });
        const resetting = live.reset(mkDir({ 'index.html': 'a' }));
        await until('the data is asked for', () => answers.length);
        live.close();
        answers[0](1);
        await resetting;
        assert.strictEqual(live.ready, false);
    });

    test('data that does not answer: no waiting, asked once, noticed when it answers again', async () => {
        let locked = false, value = 1, asked = 0;
        const waiting = [];
        const { live, numbers } = await start({ 'index.html': 'a' }, () => {
            asked++;
            return locked ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(value);
        });
        locked = true;
        asked = 0;
        // 200 pages at once: waiting for each in turn would take 40 seconds
        const all = Promise.all(Array.from({ length: 200 }, () => numbers()));
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(resolve, 20000, ['too late']); });
        assert.strictEqual((await Promise.race([all, late])).at(-1), '0.0');
        clearTimeout(timer);
        assert.strictEqual(asked, 1);
        locked = false;
        value = 2;
        waiting[0](1);
        await until('the change', async () => (await numbers()) === '1.0');
        live.close();
    });

    test('a new random part per project; close() forgets what was waiting', async () => {
        const { dir, live } = await start({ 'index.html': 'a' });
        const first = live.version;
        write(dir, 'index.html', 'bb');
        live.fileChanged('index.html');
        live.close();
        await live.settle();
        assert.strictEqual(live.version, first);
        assert.strictEqual(live.ready, false);
        await live.reset(dir);
        assert.notStrictEqual(live.version.split('.')[0], first.split('.')[0]);
        assert.match(live.version, /\.0\.0$/);
        live.close();
    });
});

describe('LiveReload timing (mocked clock)', () => {
    // A connected page: what was sent to it
    const connect = async (live) => {
        const sent = [];
        const res = Object.assign(new EventEmitter(), {
            req: { headers: { host: 'localhost' }, socket: { remoteAddress: '::1' } },
            set() { }, writeHead() { }, end() { this.ended = true; },
            write(text) { sent.push(text); }
        });
        await live.connect(res.req, res);
        return { sent, res };
    };

    const run = (name, fn) => test(name, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
        const dir = mkDir({ 'index.html': 'a' });
        let data = 1, n = 0;
        const live = new LiveReload({ hasProject: () => true, isListening: () => true, dataVersion: async () => data, logger: assert.fail });
        await live.reset(dir);
        const step = async (ms) => { for (let i = 0; i < ms; i += 50) { t.mock.timers.tick(50); await live.queue; await new Promise(setImmediate); } };
        const save = () => { write(dir, 'index.html', 'x'.repeat(++n + 1)); live.fileChanged('index.html'); };
        const numbers = () => live.version.split('.').slice(1).join('.');
        try { await fn({ live, step, save, numbers, setData: (v) => { data = v; } }); } finally { live.close(); }
    });

    run('five saves 100 ms apart, across the regular data check, are one update', async ({ live, step, save, numbers, setData }) => {
        const { sent } = await connect(live);
        await step(750); // the data check comes at 1000, between two saves
        for (let i = 0; i < 5; i++) { save(); setData(2 + i); await step(100); }
        assert.strictEqual(numbers(), '0.0', 'not yet');
        await step(2000);
        assert.strictEqual(numbers(), '1.0');
        assert.deepStrictEqual(sent, ['0.0', '1.0'].map(v => `data: ${live.version.split('.')[0]}.${v}\n\n`));
    });

    run('saves that never pause are shown after a second', async ({ step, save, numbers }) => {
        for (let i = 0; i < 9; i++) { save(); await step(100); }
        assert.strictEqual(numbers(), '0.0');
        save();
        await step(100);
        assert.strictEqual(numbers(), '1.0');
    });

    run('the data is checked every second, and a comment every 25 seconds, only while a page is connected', async ({ live, step, numbers, setData }) => {
        const { sent, res } = await connect(live);
        const second = await connect(live);
        await step(24950);
        assert.strictEqual(sent.length, 1);
        await step(50);
        assert.strictEqual(sent[1], ': \n\n');
        setData(2);
        await step(1000);
        assert.strictEqual(numbers(), '1.0');
        assert.strictEqual(sent.length, 3);
        res.emit('close');
        assert.strictEqual(live.clients.size, 1);
        assert.ok(live.dataTimer);
        second.res.emit('close');
        assert.strictEqual(live.clients.size, 0);
        assert.strictEqual(live.dataTimer, null);
        assert.strictEqual(live.keepaliveTimer, null);
        setData(3);
        await step(3000);
        assert.strictEqual(numbers(), '1.0');
        assert.strictEqual(sent.length, 3);
    });
});

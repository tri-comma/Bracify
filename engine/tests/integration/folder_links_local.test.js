import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { bootLocal, until } = require('../../../examples/tests/local-helpers.cjs');

// Links and GET forms to a folder in local mode (file:// with a connected folder).
// Spec: docs/ja/local-mode.md ("フォルダへのリンク").

const page = (title, body = '') => `<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const FILES = {
    'index.html': page('Index', '<a id="l" href="games/">g</a><form id="f" action="games/"><input name="q" value="x"></form>'),
    'games/index.html': page('Games', '<p id="q">{?q}</p>'),
    'empty/a.txt': '',
    '404.html': page('E404')
};

describe('links to a folder in local mode', () => {
    let root, b;
    async function open(connected = true) {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-folder-local-'));
        for (const [rel, content] of Object.entries(FILES)) {
            fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
            fs.writeFileSync(path.join(root, rel), content);
        }
        b = bootLocal({ root, connected });
        if (connected) await b.ready();
    }
    afterEach(() => {
        b.cleanup();
        fs.rmSync(root, { recursive: true, force: true });
    });
    const h1 = () => (b.doc.querySelector('h1') || { textContent: '' }).textContent;
    // Whether the engine takes the event over; the paths it navigates to are recorded, not opened
    const taken = (target, event) => {
        const paths = [], { navigate } = b.Bracify;
        b.Bracify.navigate = (p) => { paths.push(p); };
        let prevented;
        const last = (e) => { prevented = e.defaultPrevented; e.preventDefault(); };
        b.win.addEventListener(event, last);
        target.dispatchEvent(new b.win.MouseEvent(event, { bubbles: true, cancelable: true }));
        b.win.removeEventListener(event, last);
        b.Bracify.navigate = navigate;
        assert.strictEqual(prevented, paths.length > 0);
        return paths[0] || null;
    };
    const link = (attrs) => {
        const a = b.doc.querySelector('#l');
        for (const name of a.getAttributeNames()) if (name !== 'id') a.removeAttribute(name);
        for (const [name, value] of Object.entries(attrs)) a.setAttribute(name, value);
        return taken(a, 'click');
    };

    test('a link opens the index.html of the folder', async () => {
        await open();
        b.doc.querySelector('#l').setAttribute('href', 'games/?q=1#top');
        b.doc.querySelector('#l').click();
        await until(() => h1() === 'Games', 3000, 'Games');
        assert.strictEqual(b.doc.querySelector('#q').textContent, '1');
        assert.strictEqual(b.win.history.state.path.split('#')[0], 'games/index.html?q=1');
    });

    test('a folder without index.html shows 404.html', async () => {
        await open();
        b.doc.querySelector('#l').setAttribute('href', 'empty/');
        b.doc.querySelector('#l').click();
        await until(() => h1() === 'E404', 3000, 'E404');
    });

    test('a GET form opens it with its query', async () => {
        await open();
        const form = b.doc.querySelector('#f');
        form.dispatchEvent(new b.win.Event('submit', { bubbles: true, cancelable: true }));
        await until(() => h1() === 'Games', 3000, 'Games');
        assert.strictEqual(b.doc.querySelector('#q').textContent, 'x');
    });

    test('which links and forms', async () => {
        await open();
        for (const [href, to] of [['/', '/index.html'], ['./games/', './games/index.html'], ['games/?a=b/#c/', 'games/index.html?a=b/#c/'],
            ['games', null], ['games?a=/', null], ['#a/', null], ['https://example.com/', null], ['file:///games/', null], ['//example.com/', null], ['\\\\server/', null]]) {
            assert.strictEqual(link({ href }), to, href);
        }
        for (const attrs of [{ target: '_blank' }, { rel: 'external' }, { download: '' }]) assert.strictEqual(link({ href: 'games/', ...attrs }), null, JSON.stringify(attrs));
        const form = b.doc.querySelector('#f');
        for (const [action, to] of [['games/', 'games/index.html?q=x'], ['games/?a=1', 'games/index.html?a=1&q=x'], ['games', null], ['//example.com/', null]]) {
            form.setAttribute('action', action);
            assert.strictEqual(taken(form, 'submit'), to, action);
        }
    });

    test('without a connected folder a link stays a normal link', async () => {
        await open(false);
        await until(() => b.doc.body.textContent.includes('Bracify'), 3000, 'the folder dialog');
        b.doc.body.insertAdjacentHTML('beforeend', '<a id="l2" href="games/">g</a>');
        assert.strictEqual(taken(b.doc.querySelector('#l2'), 'click'), null);
    });
});

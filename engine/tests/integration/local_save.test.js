import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Forms saved in local mode (file:// with a connected folder) (#56). Spec: docs/ja/local-mode.md「フォームの保存」
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { bootLocal, until, wait } = require('../../../examples/tests/local-helpers.cjs');
const EngineServer = require('../../server/index.cjs');
const db = require('../../server/db/index.cjs');

const page = (body, { lang = 'ja', head = '' } = {}) => `<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ''}><head><title>t</title>${head}</head><body>${body}</body></html>`;
const ERRORS = '<p id="error" data-t-if="_sys.query.error">{_sys.query.error}</p>';
const LIST = '<link data-t-source="books" href="_sys/data/books.json">';
const SEED = '[\n  { "id": "1", "title": "One", "big": 12345678901234567890 },\n  { "id": "2", "title": "Two" }\n]\n';
const DATA = '_sys/data/books.json';
const addForm = (inner = '', attrs = '') => `<form id="f" method="POST" action="/_sys/data/books.json" ${attrs}>${ERRORS}<label for="t">書名</label><input id="t" name="title" required>${inner}<button>登録</button></form>`;

const dirs = [];
const newDir = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-56-'))); dirs.push(d); return d; };
const writeFiles = (root, files) => {
    for (const [rel, content] of Object.entries(files)) {
        if (content === null) continue;
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
    }
    return root;
};
after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
const withoutTimes = (r) => { const { _created_at, _updated_at, ...rest } = r; return rest; };

let b;
afterEach(() => { if (b) b.cleanup(); b = null; });
const BASE = { 'bracify.js': '', 'index.html': page(addForm()), 'list.html': page('<ul><li data-t-list="books">{books.title}</li></ul>', { head: LIST }), [DATA]: SEED };
// Opens a page of a new folder that has BASE and `files`
async function open(files = {}, o = {}) {
    const root = o.root || writeFiles(newDir(), { ...BASE, ...files });
    b = bootLocal({ root, ...o });
    if (o.connected !== false && !o.noWait) await b.ready();
    return Object.assign(b, {
        root, $: (sel) => b.doc.querySelector(sel),
        raw: (rel = DATA) => fs.readFileSync(path.join(root, rel), 'utf8'),
        data: (rel = DATA) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))
    });
}

describe('the same form saves the same record as the server', () => {
    const fields = `<input name="title" value=" 題名 "><textarea name="note">a\nb</textarea><input type="number" name="price" value="09.50"><input type="number" name="none" value="">
        <input type="checkbox" name="on" value="yes" checked><input type="checkbox" name="off"><input type="checkbox" name="tags" value="a" checked><input type="checkbox" name="tags" value="b">
        <input type="checkbox" name="group[]" value="a" checked><input type="checkbox" name="group[]" value="b" checked>
        <select name="cats" multiple><option selected>x</option><option selected>y</option><option>z</option></select><select name="one"><option value="">-</option><option value="1" selected>1</option></select>
        <input type="radio" name="size" value="s"><input type="radio" name="size" value="l" checked><input name="meta.isbn" value="111"><input name="meta.pages.last" value="9">
        <input name="rows.1.name" value="r1"><input name="rows.0.name" value="r0"><input name="k[x][y]" value="1"><input name="k[x][z]" value="2"><input name="l[2]" value="2"><input name="l[1]" value="1">
        <input name="same" value="1"><input name="same" value="2"><input name="locked" value="no" disabled><fieldset disabled><input name="locked2" value="no"></fieldset>
        <input type="date" name="day" value="2027-01-02"><input type="email" name="mail" value="a@b.c"><input name="_created_at" value="1999"><input name="meta._updated_at" value="1999"><input type="hidden" name="_method" value="x">`;
    const STORED = { id: 'p1', title: 'Old', price: 9, on: true, off: true, keep: 'K', tags: ['a', 'b'], cats: ['q', 'r', 's'], meta: { isbn: '0', extra: [1, { a: 2 }] }, rows: [{ name: 'x', more: 1 }, { name: 'y' }, { name: 'z' }], gone: 'G', size: 's' };
    const post = (attrs = '', inner = fields) => ({ kind: 'POST', attrs, inner });
    const put = (inner, query = '') => ({ kind: 'PUT', inner, query: `?_method=PUT${query}` });
    const del = (query) => ({ kind: 'DELETE', inner: '', query: `?_method=DELETE&${query}` });
    const id = '<input type="hidden" name="id" value="p1">';
    // (every form has its own data, so that no other form counts in the server's checks)
    const CASES = {
        'every kind of control': post(),
        'an id and an empty field': post('', '<input name="id" value="mine"><input name="title" value="">'),
        'data-t-notify': post('data-t-notify', '<input name="title" value="x">'),
        'the button that was pressed': post('', '<input name="title" value="x"><button name="act" value="no">n</button><button id="go" name="act" value="publish">p</button>'),
        'formaction and formmethod': { kind: 'POST', own: '', button: 'formaction="ACTION" formmethod="post"', method: 'get', inner: '<input name="title" value="x">' },
        'a refused send: too long': post('', '<input name="title" maxlength="3" value="long title">'),
        'a refused send: a taken id': post('', '<input name="id" value="p1">'),
        'a full update': put(id + fields),
        'an update of some fields': put(id + '<input name="title" value="New"><input name="meta.isbn" value="5"><input type="checkbox" name="on">'),
        'emptied fields': put(id + '<input type="number" name="price" value=""><input type="checkbox" name="tags" value="a"><input type="checkbox" name="tags" value="b"><select name="cats" multiple><option>q</option></select><input name="title" value="">'),
        'an update by ?id=': put('<input name="title" value="New"><input name="id" value="other">', '&id=p1'),
        'an update of an unknown id': put('<input name="title" value="New"><input type="checkbox" name="on">', '&id=zz'),
        'a list field is replaced': put(id + '<input name="rows.0.name" value="only">'),
        'a delete by id': del('id=p1'), 'a delete by a field': del('title=Old'), 'a delete by an operator': del('price:gt=8'), 'a delete by a nested field': del('meta.isbn=0'), 'a delete of nothing': del('id=p9'),
        'a delete without a value': del('id='), 'a delete by two conditions': del('title=Old&price=1'), 'a delete with no condition': del('_limit=1'), 'a delete by a search': del('_q=Old')
    };
    const nameOf = (i) => `e${i}`;
    const html = ({ inner, attrs = '', query = '', method = 'POST', own, button = '' }, i) => {
        const action = `/_sys/data/${nameOf(i)}.json${query.replace(/&/g, '&amp;')}`;
        return page(`<form id="f" method="${method}" action="${own !== undefined ? own : action}" ${attrs}>${inner}${inner.includes('id="go"') ? '' : `<button id="go" ${button.replace('ACTION', action)}>s</button>`}</form>`);
    };
    const site = () => writeFiles(newDir(), Object.fromEntries(Object.values(CASES).flatMap((c, i) => [[`p${i}.html`, html(c, i)], [`_sys/data/${nameOf(i)}.json`, JSON.stringify([STORED, { id: 'p2', title: 'Other', price: 1 }])]])));
    let server, base;
    before(async () => {
        const dir = site();
        server = new EngineServer(0, () => { }, { sqlite3 });
        await server.setCurrentProjectPath(dir);
        base = `http://127.0.0.1:${await server.start()}`;
    });
    after(() => server.stop());

    for (const [i, [title, c]] of Object.entries(CASES).entries()) {
        test(title, async () => {
            await open({}, { root: site(), page: `p${i}.html` });
            const form = b.$('#f'), go = b.$('#go');
            // What a browser sends for the same page: the pairs with CRLF
            const pairs = Array.from(new b.win.FormData(form).entries()).map(([k, v]) => [k, v.replace(/\n/g, '\r\n')]);
            if (go.name) pairs.push([go.name, go.value]);
            const r = await fetch(`${base}/_sys/data/${nameOf(i)}.json${c.query || ''}`, {
                method: 'POST', redirect: 'manual', body: new URLSearchParams(pairs).toString(),
                headers: { Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Referer: `${base}/p${i}.html` }
            });
            const error = new URL(r.headers.get('location') || '/', base).searchParams.get('error');
            await b.save(form, go);
            const expected = (await db.find(nameOf(i), {})).map(withoutTimes), stored = b.data(`_sys/data/${nameOf(i)}.json`);
            const plain = (list) => list.map(withoutTimes).map(r => ({ ...r, ...(/^[a-z]\w*$/.test(r.id) && r.id.length > 8 ? { id: 'new' } : {}), ...(r.received_at ? { received_at: 'now' } : {}) })).sort((x, y) => (x.id < y.id ? -1 : 1));
            assert.deepStrictEqual(plain(stored), plain(JSON.parse(JSON.stringify(expected))));
            assert.strictEqual(b.notice(), error || '');
            if (title.startsWith('a refused')) assert.ok(error);
            // The times: on what was saved, and the created time only for a new record
            const changed = stored.filter(r => r._updated_at);
            assert.strictEqual(changed.length, error || c.kind === 'DELETE' ? 0 : 1);
            for (const r of changed) assert.strictEqual('_created_at' in r, c.kind === 'POST' || title.includes('unknown'));
        });
    }
});

describe('the page after a save', () => {
    test('a new record: at the end of the file, and the next page shows it', async () => {
        await open({ 'index.html': page(addForm('', 'data-t-redirect="/list.html"')) });
        b.$('#t').value = 'Three';
        await b.save('#f');
        assert.deepStrictEqual(Array.from(b.doc.querySelectorAll('li'), li => li.textContent), ['One', 'Two', 'Three']);
        assert.strictEqual(b.notice(), '');
        assert.ok(b.raw().startsWith(SEED.slice(0, -4)), b.raw()); // what was there has the same characters
        assert.strictEqual(b.$('#f'), null);
    });
    test('without data-t-redirect the same page is made again, without the error of before', async () => {
        await open({}, { query: 'error=old&a=1' });
        assert.strictEqual(b.$('#error').textContent, 'old');
        b.$('#t').value = 'Three';
        await b.save('#f');
        assert.deepStrictEqual([b.$('#error'), b.$('#t').value, b.win._sys.query], [null, '', { a: '1' }]);
        assert.strictEqual(b.data().length, 3);
    });
    test('data-t-redirect is read from the shown page, and another site or a broken path is not used', async () => {
        const files = { 'sub/本.html': page('<p id="p">{?x}</p>'), 'sub/index.html': page('<p id="p">top</p>'), 'sub/a%b.html': page('no') };
        for (const [to, expected] of [['%E6%9C%AC.html?x=%E3%81%82#h', 'あ'], ['本.html?x=1', '1'], ['./', 'top'], ['/sub/', 'top'],
            ['https://example.com/', null], ['//example.com/x.html', null], ['/sub\\x.html', null], ['%2e%2e%2fx.html', null], ['a%25b.html', null], ['%E0%A4.html', null], ['/_sys/data/books.json', null], ['file:///etc/passwd', null]]) {
            await open({ ...files, 'sub/form.html': page(addForm('', `data-t-redirect="${to}"`)) }, { page: 'sub/form.html' });
            b.$('#t').value = 'x';
            await b.save('#f');
            assert.strictEqual(b.data().length, 3, to);
            assert.strictEqual(b.$('#p') && b.$('#p').textContent, expected, to);
            assert.strictEqual(b.notice(), '', to);
            if (expected === null) assert.strictEqual(b.$('#t').value, '', to);
            b.cleanup(); b = null;
        }
    });
    test('a next page that is not there: saved, said so, and the form is empty again', async () => {
        await open({ 'index.html': page(addForm('', 'data-t-redirect="thanks.html"')) });
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.strictEqual(b.notice(), '保存しました。移動先のページ（thanks.html）が見つかりません。');
        assert.deepStrictEqual([b.data().length, b.$('#t').value], [3, '']);
    });
    test('the language follows the shown page', async () => {
        await open({ 'en.html': page(addForm(), { lang: 'en-GB' }), 'none.html': page(addForm(), { lang: '' }), 'index.html': page(addForm() + '<a id="en" href="en.html">e</a>') });
        await b.click('#en');
        await b.save('#f');
        assert.strictEqual(b.$('#error').textContent, '書名 is required.');
        await b.Bracify.navigate('none.html');
        assert.strictEqual(b.doc.documentElement.hasAttribute('lang'), false);
    });
});

describe('a mistake in the input', () => {
    const form = `<form id="f" method="POST" action="/_sys/data/books.json">${ERRORS}<label for="t">書名</label><input id="t" name="title" required maxlength="3"><p id="e1" data-t-if="_sys.errors.title">{_sys.errors.title}</p>
        <label>価格 <input type="number" name="price"></label><p id="e2" data-t-if="_sys.errors.price">{_sys.errors.price}</p><textarea name="note"></textarea><input type="checkbox" name="tags" value="a"><input type="checkbox" name="tags" value="b"><button>s</button></form>`;
    test('the errors, the summary and the input come back like on the server; a corrected send is saved', async () => {
        await open({ 'index.html': page(form) });
        b.$('#t').value = 'long';
        b.$('[name=price]').setAttribute('type', 'text');
        b.$('[name=price]').value = 'x';
        b.$('[name=price]').setAttribute('type', 'number');
        b.$('[name=note]').value = 'a\nb';
        b.$('[value=b]').checked = true;
        b.$('[value=a]').checked = false;
        const length = b.win.history.length;
        await b.save('#f');
        assert.strictEqual(b.$('#e1').textContent, '書名は3文字以内で入力してください。');
        assert.ok(b.$('#error').textContent.includes(b.$('#e1').textContent));
        assert.deepStrictEqual([b.$('#t').value, b.$('[name=note]').value, b.$('[value=a]').checked, b.$('[value=b]').checked], ['long', 'a\nb', false, true]);
        assert.deepStrictEqual([b.notice(), b.raw(), b.win.history.length], ['', SEED, length]);
        b.$('#t').value = 'ok';
        await b.save('#f');
        assert.deepStrictEqual([b.data()[2].title, b.data()[2].note, b.data()[2].tags], ['ok', 'a\r\nb', ['b']]);
    });
    test('without a place for it, the message is at the top of the screen', async () => {
        await open({ 'index.html': page('<form id="f" method="POST" action="/_sys/data/books.json"><input name="title" required><input name="note"><button>s</button></form>') });
        b.$('[name=note]').value = 'kept';
        await b.save('#f');
        assert.strictEqual(b.notice(), 'titleは必須です。');
        assert.strictEqual(b.$('#bracify-save-notice').getAttribute('role'), 'alert');
        assert.strictEqual(b.$('[name=note]').value, 'kept');
        b.$('#bracify-save-notice button').click();
        assert.strictEqual(b.notice(), '');
    });
    test('a form that is too large keeps what was typed', async () => {
        await open({ 'index.html': page(addForm('<textarea name="note"></textarea>')) });
        b.$('#t').value = 'x';
        b.$('textarea').value = 'あ'.repeat(12000);
        await b.save('#f');
        assert.strictEqual(b.$('#error').textContent, '送信内容が大きすぎます。');
        assert.deepStrictEqual([b.$('textarea').value.length, b.raw()], [12000, SEED]);
    });
    test('no permission is asked for before the input is right', async () => {
        await open({}, { env: { permission: { read: 'granted', readwrite: 'prompt' } } });
        await b.save('#f');
        assert.deepStrictEqual([b.$('#error').textContent, b.env.asked], ['書名は必須です。', []]);
    });
});

describe('refused without touching the file or the page', () => {
    // One send that has to be refused: the notice, and the input stays in the same form
    async function refused(files, o, expected, prepare = () => { }) {
        await open(files, o);
        const form = b.$('#f'), before = fs.existsSync(path.join(b.root, DATA)) ? b.raw() : null, input = b.$('#t');
        if (input) input.value = 'typed';
        await prepare(b);
        const now = fs.existsSync(path.join(b.root, DATA)) ? b.raw() : null;
        await b.save(form, b.$('#go') || undefined);
        assert.ok(expected.test ? expected.test(b.notice()) : b.notice().includes(expected), b.notice());
        assert.strictEqual(b.$('#f'), form, 'the page stays');
        if (input) assert.strictEqual(b.$('#t').value, 'typed');
        assert.strictEqual(fs.existsSync(path.join(b.root, DATA)) ? b.raw() : null, now === before ? before : now);
        assert.deepStrictEqual(b.env.writes, []);
        b.cleanup(); b = null;
    }
    const withForm = (inner, attrs) => ({ 'index.html': page(addForm(inner, attrs)) });
    const action = (to) => ({ 'index.html': page(addForm().replace('/_sys/data/books.json', to)) });

    test('the browser, the folder and the permission', async () => {
        await refused({}, { env: { permission: { read: 'granted', readwrite: 'prompt' }, answer: 'denied' } }, '書き込みが許可されなかった');
        await refused({}, { env: { permission: { read: 'granted', readwrite: 'denied' } } }, '書き込みが許可されなかった');
        for (const [o, text] of [[{ noPicker: true }, 'このブラウザでは保存できません'], [{}, 'プロジェクトのフォルダを選んでください']]) {
            await open({}, { connected: false, ...o });
            await until(() => b.$('#bracify-btn-skip'));
            b.$('#bracify-btn-skip').click();
            await wait(50);
            b.$('#t').value = 'x';
            await b.save('#f');
            assert.ok(b.notice().includes(text), b.notice());
            assert.strictEqual(b.raw(), SEED);
            b.cleanup(); b = null;
        }
    });
    test('the permission: not asked when a page is opened, once when the first form is saved', async () => {
        const env = { permission: { read: 'granted', readwrite: 'prompt' } };
        await open({}, { env });
        assert.deepStrictEqual(b.env.asked, []);
        b.$('#t').value = 'a';
        await b.save('#f');
        b.$('#t').value = 'b';
        await b.save('#f');
        assert.deepStrictEqual([b.env.asked, b.data().length], [['readwrite'], 4]);
    });
    test('before the folder is restored: not taken for "no folder", and no move to file:///_sys/', async () => {
        await open({}, { noWait: true });
        await until(() => b.doc.readyState === 'complete' || b.doc.readyState === 'interactive');
        const event = new b.win.Event('submit', { bubbles: true, cancelable: true });
        b.$('#f').dispatchEvent(event);
        assert.strictEqual(event.defaultPrevented, true);
        await wait(0);
        assert.match(b.notice(), /準備ができていません/);
        await b.ready();
    });
    test('forms that local mode does not save', async () => {
        await refused(withForm('<input type="password" name="pw">'), {}, 'パスワードの欄');
        await refused(withForm('<input type="password" name="pw" value="s">'), {}, 'パスワードの欄', (x) => { x.$('[name=pw]').type = 'text'; }); // "show the password"
        await refused(withForm('</form><input type="password" name="pw" form="f"><form>'), {}, 'パスワードの欄');
        await refused(withForm('', 'data-t-confirm="confirm.html"'), {}, '確認画面のあるフォーム');
        await refused(action('/_sys/data/books.json?_confirm=1'), {}, '確認画面のあるフォーム');
        await refused(withForm('', 'data-t-access=" User "'), {}, '会員だけのフォーム');
        await refused(withForm('', 'data-t-access="owner"'), {}, '会員だけのフォーム');
        await refused(withForm('<input name="items[][name]" value="1">'), {}, '「items[][name]」という項目名');
        await refused(withForm('<input name="a" value="1"><input name="a[b]" value="1">'), {}, '「a[b]」という項目名');
    });
    test('a disabled password and other values of data-t-access do not matter', async () => {
        await open(withForm('<input type="password" name="pw" disabled><input type="password">', 'data-t-access="public"'));
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.strictEqual(b.data()[2].title, 'x');
    });
    test('a chosen file; without one the rest is saved', async () => {
        const html = withForm('<input type="file" name="doc">', 'enctype="multipart/form-data"');
        const choose = (x) => Object.defineProperty(x.$('[name=doc]'), 'files', { value: [new x.win.File(['x'], 'a.txt')] });
        await refused(html, {}, 'ファイルは、ローカルモードでは保存できません', choose);
        await open(html);
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.deepStrictEqual(Object.keys(b.data()[2]), ['id', 'title', '_created_at', '_updated_at']);
        b.cleanup();
        await open(withForm('<input type="file" name="doc">'));
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.match(b.$('#error').textContent, /enctype="multipart\/form-data"/);
        assert.strictEqual(b.raw(), SEED);
        b.cleanup();
        await open({ ...withForm('<input type="file" name="doc">', 'enctype="multipart/form-data"'), [DATA]: '[{"id":"1","title":"a","doc":{"url":"u"}}]' });
        b.$('#f').setAttribute('action', '/_sys/data/books.json?_method=PUT&id=1');
        b.$('#f').insertAdjacentHTML('beforeend', '<input type="hidden" name="data-t-fields" value="title,doc">');
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.deepStrictEqual(b.data().map(withoutTimes), [{ id: '1', title: 'x', doc: { url: 'u' } }]);
    });
    test('the name of the data: only a file of _sys/data', async () => {
        const secret = { '_sys/settings.json': '{"a":1}', '_sys/data/sub/x.json': '[]', '_sys/data/_private.json': '[]' };
        for (const to of ['/_sys/data/_private.json', '/_sys/data/sub/x.json', '/_sys/data/%2e%2e%2fsettings.json', '/_sys/data/..%5csettings.json', '/_sys/data/b%6Foks.json', '/_sys/data/books.JSON', '/_sys/data/books.json/',
            '/_sys/data/books', '/_sys/data/a b.json', '/_sys/data/本.json', '/_sys/data/books.json%00', '/_sys/data/{?e}.json', '/_sys/data/books.json.crswap', '/_sys/data/.json', '/_sys/data/']) {
            await refused({ ...secret, ...action(to) }, {}, '保存先（action）が正しくありません');
        }
    });
    test('the part after ?: each name once, without [ ]', async () => {
        for (const query of ['_method=DELETE&id=1&id=2', '_method=PUT&_method=DELETE&id=1', '_method=DELETE&title=a&title=b', 'id[]=2&_method=DELETE', '_method=PUT&id[a]=1', 'a=1&a=2']) {
            await refused(action('/_sys/data/books.json?' + query.replace(/&/g, '&amp;')), {}, 'の後ろが正しくありません');
        }
        await refused(action('/_sys/data/books.json?_method=DELETE&amp;id={book.id\\}'), {}, '保存先（action）が正しくありません');
    });
    test('a file that is not as expected keeps its bytes', async () => {
        const bytes = (...parts) => Buffer.concat(parts.map(p => Buffer.from(p)));
        for (const [content, text] of [['', 'が空のため'], [' \n', 'が空のため'], ['[{"id":1},]', 'JSON として読めない'], ['{"a"', 'JSON として読めない'], ['[1, 2]', 'レコードの一覧になっていない'], ['"x"', 'レコードの一覧になっていない'],
            [bytes([0xEF, 0xBB, 0xBF], '[]'), '文字コードが違う'], [bytes('[{"id":"1","t":"', [0x82, 0xA0], '"}]'), '文字コードが違う']]) {
            await open({ [DATA]: content });
            const before = fs.readFileSync(path.join(b.root, DATA)), form = b.$('#f');
            b.$('#t').value = 'typed';
            await b.save('#f');
            assert.ok(b.notice().startsWith('_sys/data/books.json ') && b.notice().includes(text), b.notice());
            assert.ok(fs.readFileSync(path.join(b.root, DATA)).equals(before));
            assert.deepStrictEqual([b.$('#f'), b.$('#t').value, b.env.writes], [form, 'typed', []]);
            b.cleanup(); b = null;
        }
        const update = { 'index.html': page(addForm().replace('books.json', 'books.json?_method=PUT&amp;id=1')) };
        await refused(update, {}, 'このレコードには、書き戻すと変わってしまう値');
        await refused({ ...update, [DATA]: '[{"id":"1"},{"id":1}]' }, {}, '同じ id のレコードが 2 つ以上');
    });
});

describe('failures while writing: the file is as before or completely new', () => {
    const named = (name) => Object.assign(new Error(name), { name });
    async function failing(step, error, files = {}) {
        await open(files);
        b.env.fail = (at) => { if (at === step) throw error; };
        b.$('#t').value = 'typed';
        await b.save('#f');
        b.env.fail = () => { };
        assert.deepStrictEqual([b.$('#t').value, b.env.writes], ['typed', []]);
        return b.notice();
    }
    test('each step', async () => {
        for (const step of ['open', 'write', 'close']) {
            for (const [name, text] of [['QuotaExceededError', '空き容量が足りない'], ['NotAllowedError', '書き込みが許可されなかった'], ['NoModificationAllowedError', 'ほかのプログラムが使っている'], ['InvalidStateError', 'ほかのプログラムが使っている'], ['AbortError', 'に書き込めないため']]) {
                const notice = await failing(step, named(name));
                assert.ok(notice.includes(text), `${step} ${name}: ${notice}`);
                assert.strictEqual(b.raw(), SEED);
                b.cleanup(); b = null;
            }
        }
    });
    test('a DOMException, whose code is a number', async () => {
        assert.match(await failing('close', new DOMException('x', 'QuotaExceededError')), /空き容量/);
    });
    test('a new file that could not be written is taken away again', async () => {
        for (const step of ['open', 'write', 'close', 'create']) {
            assert.match(await failing(step, named('QuotaExceededError'), { [DATA]: null, '_sys/data/other.json': '[]' }), /空き容量/);
            assert.deepStrictEqual(fs.readdirSync(path.join(b.root, '_sys/data')), ['other.json']);
            b.cleanup(); b = null;
        }
    });
    test('a file that cannot be read is not taken for one that is missing', async () => {
        assert.match(await failing('read', named('NotReadableError')), /ほかのプログラムが使っている/);
        assert.strictEqual(b.raw(), SEED);
    });
    test('changed from outside while it is written: refused, the outer change stays', async () => {
        await open();
        const file = path.join(b.root, DATA), other = '[{"id":"9","title":"outside"}]';
        b.env.fail = (step) => { if (step === 'write') fs.writeFileSync(file, other); };
        b.$('#t').value = 'typed';
        await b.save('#f');
        assert.match(b.notice(), /ほかのプログラムが使っている/);
        assert.deepStrictEqual([b.raw(), b.$('#t').value], [other, 'typed']);
        b.env.fail = () => { };
        await b.save('#f'); // sent again: on top of the outer change
        assert.deepStrictEqual(b.data().map(r => r.title), ['outside', 'typed']);
    });
    test('close() fails: what is in the file decides', async () => {
        await open();
        const file = path.join(b.root, DATA);
        const handle = Object.getPrototypeOf(await (await (await b.rootHandle.getDirectoryHandle('_sys')).getDirectoryHandle('data')).getFileHandle('books.json'));
        const original = handle.createWritable;
        const withClose = (after) => { handle.createWritable = async () => { let text = ''; return { write: async (d) => { text += d; }, abort: async () => { }, close: async () => { fs.writeFileSync(file, after(text)); throw named('AbortError'); } }; }; };
        try {
            withClose((text) => text.slice(0, 20));
            b.$('#t').value = 'typed';
            await b.save('#f');
            assert.match(b.notice(), /確かめられませんでした/);
            assert.strictEqual(b.$('#t').value, 'typed');
            fs.writeFileSync(file, SEED);
            withClose((text) => text); // written all the same
            await b.save('#f');
            assert.deepStrictEqual([b.notice(), b.$('#t').value, b.data().length], ['', '', 3]);
        } finally { handle.createWritable = original; }
    });
});

describe('the folder', () => {
    test('the folder of another project is not written', async () => {
        const other = writeFiles(newDir(), BASE);
        for (const o of [{ folder: other }, { rootPath: null }, { rootPath: '/somewhere/else' }]) {
            await open({}, o);
            b.$('#t').value = 'typed';
            await b.save('#f');
            assert.match(b.notice(), /選んだフォルダが合わない/);
            assert.deepStrictEqual([b.raw(), fs.readFileSync(path.join(other, DATA), 'utf8'), b.$('#t').value], [SEED, SEED, 'typed']);
            b.$('#t').value = '';
            await b.save('#f'); // a mistake in the input does not show a page of the other project
            assert.match(b.notice(), /選んだフォルダが合わない/);
            b.cleanup(); b = null;
        }
    });
    test('A/site and B/site; the path of a handle that an older bracify.js replaced is not used', async () => {
        const top = newDir();
        const [a, z] = ['A/site', 'B/site'].map(d => writeFiles(path.join(top, d), BASE));
        await open({}, { root: a, folder: z });
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.match(b.notice(), /選んだフォルダが合わない/);
        b.cleanup();
        b = bootLocal({ root: a });
        const { handle } = b.idb.stores.handles.get('rootPath');
        b.idb.stores.handles.set('root', new handle.constructor(z, handle.env));
        await b.ready();
        b.doc.querySelector('#t').value = 'x';
        await b.save('#f');
        assert.match(b.notice(), /選んだフォルダが合わない/);
        for (const d of [a, z]) assert.strictEqual(fs.readFileSync(path.join(d, DATA), 'utf8'), SEED);
    });
    test('selecting the folder: its path is kept with it, and forgotten with it', async () => {
        await open({ 'sub/index.html': page(addForm()) }, { connected: false, page: 'sub/index.html' });
        await until(() => b.$('#bracify-btn-choose'));
        let asked;
        const pick = b.win.showDirectoryPicker;
        b.win.showDirectoryPicker = (o) => { asked = o; return pick(o); };
        b.$('#bracify-btn-choose').click();
        await b.ready();
        assert.strictEqual(asked.mode, 'read');
        assert.strictEqual(b.idb.stores.handles.get('rootPath').path, b.root.split(path.sep).join('/'));
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.strictEqual(b.data().length, 3);
        await b.Bracify.resetRootAccess();
        assert.strictEqual(b.idb.stores.handles.size, 0);
    });
    test('_sys/data is made only in a project', async () => {
        await open({ [DATA]: null });
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.ok(/^\[\n  \{\n    "id": "\w+",\n    "title": "x",/.test(b.raw()) && b.raw().endsWith('\n]\n'), b.raw());
        b.cleanup();
        await open({ [DATA]: null, 'bracify.js': null });
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.match(b.notice(), /選んだフォルダが合わない/);
        assert.strictEqual(fs.existsSync(path.join(b.root, '_sys')), false);
    });
});

describe('sends at the same time', () => {
    const LOCKS = () => {
        let last = Promise.resolve();
        return { names: [], request(name, fn) { this.names.push(name); const turn = last.then(fn); last = turn.catch(() => { }); return turn; } };
    };
    test('pressed twice: saved once', async () => {
        await open();
        const form = b.$('#f');
        b.$('#t').value = 'x';
        form.requestSubmit();
        form.requestSubmit();
        await b.save(form);
        await wait(50);
        assert.strictEqual(b.data().length, 3);
    });
    test('different forms of a page, one after another: nothing is lost', async () => {
        const del = (id) => `<form class="d" method="POST" action="/_sys/data/books.json?_method=DELETE&amp;id=${id}"><button>x</button></form>`;
        await open({ 'index.html': page(addForm() + del(1) + del(2)) });
        b.$('#t').value = 'x';
        for (const f of [b.$('#f'), ...b.doc.querySelectorAll('.d')]) f.requestSubmit();
        await until(() => b.env.writes.length === 3);
        await wait(50);
        assert.deepStrictEqual(b.data().map(r => r.title), ['x']);
        assert.strictEqual(b.notice(), '');
    });
    test('two pages: the lock of the browser is used, and both records are there', async () => {
        const locks = LOCKS(), root = writeFiles(newDir(), BASE);
        const pages = [];
        for (let i = 0; i < 2; i++) {
            await open({}, { root });
            b.win.navigator.locks = locks;
            pages.push(b);
        }
        // Slow writes: without a lock both would start from the same file
        for (const p of pages) { p.env.fail = (step) => step === 'write' ? wait(40) : undefined; p.doc.querySelector('#t').value = 'p'; p.doc.querySelector('#f').requestSubmit(); }
        await until(() => pages.every(p => p.env.writes.length));
        await wait(60);
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, DATA), 'utf8')).map(r => r.title), ['One', 'Two', 'p', 'p']);
        assert.deepStrictEqual(locks.names, ['bracify-local-data', 'bracify-local-data']);
        pages[1].cleanup(); b = pages[0];
    });
    test('without a lock to have it is saved once; a failure inside the lock is not tried again', async () => {
        await open();
        b.win.navigator.locks = { request: async () => { throw Object.assign(new Error('x'), { name: 'SecurityError' }); } };
        b.$('#t').value = 'x';
        await b.save('#f');
        assert.strictEqual(b.data().length, 3);
        b.win.navigator.locks = LOCKS();
        let writes = 0;
        b.env.fail = (step) => { if (step === 'write') { writes++; throw new Error('x'); } };
        b.$('#t').value = 'y';
        await b.save('#f');
        assert.deepStrictEqual([writes, b.data().length], [1, 3]);
    });
});

describe('the visitor moves while a form is saved', () => {
    const MOVED = '保存しました。新しい内容は、ページを読み込み直すと表示されます。';
    const other = { 'other.html': page('<input id="o" name="o"><ul><li data-t-list="books">{books.title}</li></ul>', { head: LIST }) };
    // Sends the form, goes to another page while the file is written, types there, and lets the write end
    async function move(attrs, fail, files = {}) {
        await open({ ...other, 'index.html': page(addForm('', attrs)), ...files });
        let go;
        const held = new Promise(r => { go = r; });
        b.env.fail = async (step) => { if (step === 'write') { await held; if (fail) throw fail; } };
        b.$('#t').value = 'typed';
        b.$('#f').requestSubmit();
        await wait(30);
        await b.Bracify.navigate('other.html');
        const input = b.$('#o');
        input.value = 'kept';
        go();
        await until(() => b.notice());
        await wait(50);
        assert.strictEqual(b.$('#o'), input, 'the page stays');
        assert.strictEqual(input.value, 'kept');
    }
    test('saved: only a notice, with and without data-t-redirect', async () => {
        for (const attrs of ['', 'data-t-redirect="/list.html"', 'data-t-redirect="/none.html"']) {
            await move(attrs);
            assert.deepStrictEqual([b.notice(), b.data().length], [MOVED, 3]);
            b.cleanup(); b = null;
        }
    });
    test('not saved: only a notice', async () => {
        await move('', Object.assign(new Error('x'), { name: 'QuotaExceededError' }));
        assert.match(b.notice(), /空き容量/);
        assert.strictEqual(b.raw(), SEED);
    });
    test('a taken id, found after the move', async () => {
        await open({ ...other, 'index.html': page(addForm('<input name="id" value="1">')) });
        let go;
        const held = new Promise(r => { go = r; });
        b.win.navigator.locks = { request: async (name, work) => { await held; return work(); } };
        b.$('#t').value = 'typed';
        b.$('#f').requestSubmit();
        await wait(10);
        await b.Bracify.navigate('other.html');
        const input = b.$('#o');
        input.value = 'kept';
        go();
        await until(() => b.notice());
        assert.match(b.notice(), /同じ ID/);
        assert.deepStrictEqual([b.$('#o'), input.value, b.raw()], [input, 'kept', SEED]);
    });
    test('a move that has begun but is not shown yet: it is not stopped, and the notice stays on its page', async () => {
        for (const before of [true, false]) { // the link before or after the send
            await open({ ...other, 'index.html': page(addForm('', 'data-t-redirect="/list.html"')) });
            let go;
            const held = new Promise(r => { go = r; }), resolve = b.Bracify.resolvePathHandle;
            b.Bracify.resolvePathHandle = async function (root, p) { if (p === 'other.html') await held; return resolve.apply(this, arguments); };
            b.$('#t').value = 'typed';
            if (before) b.Bracify.navigate('other.html');
            b.$('#f').requestSubmit();
            if (!before) b.Bracify.navigate('other.html');
            await until(() => b.env.writes.length);
            await wait(50);
            assert.ok(b.$('#f'));
            go();
            await until(() => b.$('#o') && b.notice());
            assert.deepStrictEqual([b.notice(), b.data().length], [MOVED, 3]);
            b.cleanup(); b = null;
        }
    });
});

describe('a GET form with a button that sends by POST', () => {
    const html = page(`<form id="f" action="list.html"><input id="t" name="title"><button id="go" formmethod="post" formaction="/_sys/data/books.json">s</button></form>`);
    test('saved, and a failure stays on the same page', async () => {
        await open({ 'index.html': html });
        b.$('#t').value = 'x';
        await b.save('#f', b.$('#go'));
        assert.deepStrictEqual([b.data().length, !!b.$('#f'), b.notice()], [3, true, '']);
        b.cleanup();
        for (const [files, o, text] of [[{ [DATA]: '[{"id":1},]' }, {}, /JSON として読めない/], [{}, { env: { permission: { read: 'granted', readwrite: 'prompt' }, answer: 'denied' } }, /書き込みが許可されなかった/]]) {
            await open({ 'index.html': html, ...files }, o);
            const form = b.$('#f'), before = b.raw();
            b.$('#t').value = 'typed';
            await b.save(form, b.$('#go'));
            await wait(50);
            assert.match(b.notice(), text);
            assert.deepStrictEqual([b.$('#f'), b.$('#t').value, b.raw()], [form, 'typed', before]);
            b.cleanup(); b = null;
        }
    });
});

test('another folder is selected: the path of the one before is never used with it', async () => {
    const second = writeFiles(newDir(), BASE);
    await open();
    const handle = new b.rootHandle.constructor(second, b.env);
    let go;
    const held = new Promise(r => { go = r; }), get = handle.getFileHandle;
    handle.getFileHandle = async function (name) { if (name === 'index.html') { handle.getFileHandle = get; await held; } return get.apply(this, arguments); };
    b.win.showDirectoryPicker = async () => handle;
    const selecting = b.Bracify.requestRootAccess();
    await wait(10);
    b.$('#t').value = 'typed';
    await b.save('#f');
    assert.match(b.notice(), /選んだフォルダが合わない/);
    go();
    await selecting;
    assert.deepStrictEqual([b.raw(), fs.readFileSync(path.join(second, DATA), 'utf8')], [SEED, SEED]);
});

describe('what is not taken', () => {
    const sent = (form, button) => {
        let event = null, prevented = null;
        b.win.addEventListener('submit', (e) => { event = e; }, { once: true, capture: true });
        b.win.addEventListener('submit', (e) => { prevented = e.defaultPrevented; e.preventDefault(); }, { once: true });
        form.requestSubmit(button);
        return prevented !== null ? prevented : event && event.defaultPrevented; // (a send that is taken goes no further)
    };
    test('other addresses, methods and pages that stopped the send', async () => {
        const form = (attrs, inner = '') => page(`<form id="f" ${attrs}><input name="title" value="x">${inner}<button id="go">s</button></form>`);
        for (const [html, taken] of [
            [form('method="POST" action="https://example.com/_sys/data/books.json"'), false], [form('method="POST" action="http://localhost:3000/_sys/data/books.json"'), false],
            [form('method="POST" action="//example.com/_sys/data/books.json"'), false], [form('method="POST" action="file:///_sys/data/books.json"'), false],
            [form('method="POST" action="/_sys/auth/login"'), false], [form('method="POST" action="/_sys/data/../settings.json"'), false], [form('method="POST" action="/_SYS/data/books.json"'), false],
            [form('method="POST" action="/save"'), false], [form('method="POST"'), false], [form('action="/_sys/data/books.json"'), false], [form('method="dialog" action="/_sys/data/books.json"'), false],
            [form('method="POST" action="/_sys/data/books.json" onsubmit="event.preventDefault()"'), null],
            [form('method="post" action="_sys/data/books.json" target="_blank"'), true], [form('method="POST" action="../_sys/data/books.json"'), true],
            [form('method="POST" action="/_sys/data/books.json"', '<input name="method" value="get"><input name="action" value="/x"><input name="elements" value="1">'), true]
        ]) {
            await open({ 'index.html': html });
            if (taken === null) { // (jsdom runs no onsubmit="" here)
                b.$('#f').addEventListener('submit', (e) => e.preventDefault());
                sent(b.$('#f'));
                await wait(30);
                assert.strictEqual(b.raw(), SEED, html);
            } else {
                assert.strictEqual(sent(b.$('#f')), taken, html);
                if (taken) await until(() => b.env.writes.length);
                assert.strictEqual(b.data().length, taken ? 3 : 2, html);
            }
            b.cleanup(); b = null;
        }
    });
    test('on a server nothing of it runs', async () => {
        const { csr } = require('../core/helpers.cjs');
        const r = await csr(page(addForm()), { url: 'http://localhost/index.html' });
        try {
            const doc = r.document, win = doc.defaultView;
            win.showDirectoryPicker = () => { throw new Error('never'); };
            doc.dispatchEvent(new win.Event('DOMContentLoaded'));
            await wait(50);
            doc.querySelector('#t').value = 'x';
            const event = new win.Event('submit', { bubbles: true, cancelable: true });
            doc.querySelector('#f').dispatchEvent(event);
            await wait(30);
            assert.deepStrictEqual([event.defaultPrevented, doc.querySelector('#bracify-save-notice')], [false, null]);
        } finally { r.cleanup(); }
    });
});

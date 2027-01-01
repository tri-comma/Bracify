# テスト仕様書: ローカルモードのフォームの保存（#56）

## 1. 目的と対象

HTML をブラウザで開いてフォルダを選んだだけで、ふつうの `<form>` から登録・更新・削除ができること、**利用者のファイルを失わないこと**、サーバーなど、ほかの開き方の動きが変わらないことを確かめる。

- 期待結果のもと: `docs/ja/local-mode.md` の「フォームの保存」と、そこからリンクしている `data-api.md`・`attributes.md`。実装と違うときは docs を正とする。
- 確認方法: **自** = 自動テスト、**画** = 本物の Chromium + Playwright、**H** = コマンドとファイル、**手** = 人が手で確かめる、**目** = 読んで確かめる。

## 2. 前提と動かし方

Node.js 20 以上、`npm ci` 済み、`require('playwright')` で Chromium が使えること（リポジトリの外に入れたときは `NODE_PATH` で示す）。コマンドは bash。外部へは接続しない。

**差し替えるもの**: フォルダを選ぶ画面と、書き込みの許可の画面は、ブラウザの部品なので自動では押せない。自動テスト（jsdom）も下の `ls.cjs`（Chromium）も、`showDirectoryPicker` が返すフォルダだけを、一時フォルダにつないだ代わりのものにする。ページ、`bracify.js`、送信、タブ間の順番待ち（Web Locks）は本物を使う。代わりのものは「閉じるまで元のファイルは変わらない」「許可は利用者の操作のあとにだけ求められる」動きもまねる。

**そのため未確認の点**: 本物のフォルダへの書き込み、本物の許可の画面、フォルダの記憶と復元、Windows・macOS でのファイルの使用中、Edge・Firefox・Safari。また、書く直前の読み直しから確定までのごく短い間に、ほかのプログラムがファイルを変えた場合は防げず、その変更は失われる（C-04 で見るのは、読み直しの前に変わった場合だけ）。3 節 H を人が手で行うまで、「確認済み」と書かない。

```bash
export R=/path/to/Bracify                                # 確かめる版
export W=$(mktemp -d); export D=$W/site; B=http://localhost:4600; S=http://localhost:4700
awk '/^```js ls.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-56.md > $W/ls.cjs
node $W/ls.cjs files                             # 最初の状態。戻すときも同じ
```

画の項目は、`$W` に短いスクリプトを置いて動かす。例:

```js
const { start } = require('./ls.cjs');
(async () => {
    const s = await start();                       // { width: 390 }、{ root }、{ folder }、{ picker: false } を渡せる
    const p = await s.open('index.html');          // 開いてフォルダを選ぶ
    console.log(await s.send(p, 'add', '新'));     // id が add のフォームを送る。返るのは画面の上の案内の文（無ければ空）
    console.log(s.raw(), s.asked, s.writes);       // ファイルの中身、許可を求めた回数、書いた回数
    await s.stop();
})();
```

- `s.perm`（今の許可。最初は `prompt`）、`s.answer`（聞かれたときの答え）、`s.hook`（読み書きの各段階で、待つ・失敗させる・外から変える）。
- `s.send` は送ってから 0.5 秒だけ待つ。`hook` で待たせる項目は、結果を見る前に `p.waitForTimeout` で足す。
- 特に書いていなければ、項目ごとに `files` で戻し、`s.perm = 'granted'` にする。「そのまま」は、`s.raw()` が送る前と 1 文字も違わないこと。「入力が残る」は、送った欄の値が残ること。

```js ls.cjs
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const [, , mode, repo, out] = process.argv, { W, D, R } = process.env, DATA = '/_sys/data/';
const page = (body, lang = 'ja', src = 'items') => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>t</title><style>body{padding-top:170px}</style><link data-t-source="${src}" href="_sys/data/${src}.json"><script src="bracify.js"></script></head><body>${body}</body></html>`;
const form = (id, to, inner, attrs = '') => `<form id="${id}" method="POST" action="${to.includes('/') ? to : DATA + to}" ${attrs}>${inner}<button>${id}</button></form>`;
const ERR = '<p class="error" data-t-if="_sys.query.error">{_sys.query.error}</p>', T = '<input name="title">';
const LIST = '<ul><li data-t-list="items">{items.title}</li></ul>';
const ITEMS = '[\n  { "id": "1", "title": "いち", "memo": "残す", "big": 12345678901234567890 },\n  { "id": "2",   "title": "に", "price": 20, "on": true, "tags": ["a", "b"] },\n  {"id": 3, "title": "さん"}\n]\n';
const FILES = {
    'index.html': page(LIST + form('add', 'items.json', `${ERR}${T}<input type="number" name="price"><input type="checkbox" name="on"><input name="meta.isbn"><input name="tags[]" value="x">`, 'data-t-redirect="/index.html?saved=1"') + form('edit', 'items.json?_method=PUT&amp;id=2', `${T}<input type="checkbox" name="on">`) + form('del', 'items.json?_method=DELETE&amp;id=3', '') + '<a href="other.html">other</a>'),
    'other.html': page(LIST + '<input id="o">'), 'en.html': page(form('add', 'items.json', T), 'en'),
    'dup.html': page(form('dup', 'items.json', `${ERR}<input name="id" value="1">${T}`) + form('req', 'items.json', '<input name="title" required><p class="field" data-t-if="_sys.errors.title">{_sys.errors.title}</p><input name="memo" value="メモ">', 'novalidate') + form('dup2', 'items.json?_method=PUT&amp;id=1', T)),
    'refuse.html': page(form('pw', 'notes.json', T + '<input type="password" name="pw">') + form('file', 'notes.json', T + '<input type="file" name="doc">', 'enctype="multipart/form-data"') + form('conf', 'notes.json', T, 'data-t-confirm="other.html"') + form('user', 'notes.json', T, 'data-t-access="user"') + form('owner', 'notes.json', T, 'data-t-access="owner"') + form('row', 'notes.json', T + '<input name="rows[][name]" value="1">')
        + form('up', '/_sys/data/..%2fsettings.json', T) + form('sub', '/_sys/data/sub/x.json', T) + form('twice', 'notes.json?_method=DELETE&amp;id=2&amp;id=3', T) + form('ext', 'http://localhost:4600/_sys/data/items.json', T)),
    'site.html': page('<h1>{site.title}</h1>' + form('put', 'site.json?_method=PUT', T) + form('post', 'site.json', T) + form('rm', 'site.json?_method=DELETE&amp;id=1', T), 'ja', 'site'),
    '_sys/data/items.json': ITEMS, '_sys/data/notes.json': ITEMS, '_sys/data/site.json': '{\n  "title": "旧",\n  "tel": "03"\n}\n', '_sys/settings.json': '{}\n'
};
const files = (dir) => { for (const [f, s] of Object.entries(FILES)) { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); } fs.copyFileSync(R + '/engine/lib/engine.cjs', dir + '/bracify.js'); };

// 本物の Chromium で file:// を開く。フォルダの選択・許可・書き込みだけを、ディスクにつないだ代わりのものに差し替える
async function start({ root = D, folder = root, width = 1280, picker = true } = {}) {
    const st = { perm: 'prompt', answer: 'granted', asked: 0, writes: 0, hook: async () => null, dialogs: [], requests: [] };
    const browser = await require('playwright').chromium.launch(), ctx = await browser.newContext({ viewport: { width, height: 844 } });
    await ctx.exposeBinding('__fs', async (_, op, rel, arg) => {
        const f = path.join(folder, rel);
        if (op === 'kind') return fs.existsSync(f) ? (fs.statSync(f).isDirectory() ? 'directory' : 'file') : null;
        if (op === 'perm') return st.perm;
        if (op === 'ask') { st.asked++; return st.perm = st.answer; }
        if (op === 'hook') return st.hook(arg, rel); // 読む前 read、開く前 open、書く前 write、確定の前 close。エラー名を返すと失敗させる
        if (op === 'read') return fs.readFileSync(f).toString('base64');
        if (op === 'write') { fs.writeFileSync(f, Buffer.from(arg, 'base64')); st.writes++; }
        if (op === 'mkdir') fs.mkdirSync(f);
        if (op === 'rm') fs.unlinkSync(f);
    });
    await ctx.addInitScript(([name, picker]) => {
        if (location.protocol !== 'file:') return;
        Object.defineProperty(window, 'indexedDB', { value: undefined }); // 代わりのものは保存できないので、開くたびに選ぶ
        if (!picker) { delete window.showDirectoryPicker; return; }
        const fail = (n) => { throw new DOMException(n, n); };
        const at = async (step, rel) => { const n = await __fs('hook', rel, step); if (n) fail(n); };
        const b64 = async (parts) => { let s = ''; for (const c of new Uint8Array(await new Blob(parts).arrayBuffer())) s += String.fromCharCode(c); return btoa(s); };
        const file = (rel, n) => ({ kind: 'file', name: n,
            getFile: async () => { await at('read', rel); return new File([Uint8Array.from(atob(await __fs('read', rel)), c => c.charCodeAt(0))], n); },
            createWritable: async () => { if (await __fs('perm', '') !== 'granted') fail('NotAllowedError'); await at('open', rel); const parts = []; return { write: async (d) => { await at('write', rel); parts.push(d); }, abort: async () => { }, close: async () => { await at('close', rel); await __fs('write', rel, await b64(parts)); } }; } });
        const dir = (rel, n) => {
            const get = (kind) => async (c, { create } = {}) => { const p = rel ? rel + '/' + c : c; let k = await __fs('kind', p); if (!k && create) { await __fs(kind === 'file' ? 'write' : 'mkdir', p, ''); k = kind; } if (k !== kind) fail(k ? 'TypeMismatchError' : 'NotFoundError'); return (kind === 'file' ? file : dir)(p, c); };
            return { kind: 'directory', name: n, rel, getFileHandle: get('file'), getDirectoryHandle: get('directory'), removeEntry: (c) => __fs('rm', rel + '/' + c), isSameEntry: async (o) => o.rel === rel,
                queryPermission: async ({ mode }) => mode === 'readwrite' ? __fs('perm', '') : 'granted', requestPermission: async ({ mode }) => mode !== 'readwrite' ? 'granted' : navigator.userActivation.isActive ? __fs('ask', '') : fail('SecurityError') };
        };
        window.showDirectoryPicker = async () => dir('', name);
    }, [path.basename(folder), picker]);
    // ページを開き、フォルダを選ぶ。p は「index.html」や「index.html?x=1」
    st.open = async (p = 'index.html') => {
        const pg = await ctx.newPage(), [f, q] = p.split('?');
        pg.on('dialog', d => { st.dialogs.push(d.message()); d.accept(); }); pg.on('request', r => st.requests.push(r.method() + ' ' + r.url()));
        await pg.goto(pathToFileURL(path.join(root, f)).href + (q ? '?' + q : ''));
        await pg.click(picker ? '#bracify-btn-choose' : '#bracify-btn-skip');
        if (picker) await pg.waitForSelector('#bracify-disconnect-btn'); else await pg.waitForTimeout(300);
        return pg;
    };
    // フォーム id に title を入れて送り、0.5 秒待って、画面の上の案内の文を返す
    st.send = async (pg, id, title) => { if (title !== undefined) await pg.fill(`#${id} [name=title]`, title); await pg.click(`#${id} button:not([type=button])`); await pg.waitForTimeout(500); return st.notice(pg); };
    st.notice = (pg) => pg.evaluate(() => (document.querySelector('#bracify-save-notice span') || {}).textContent || '');
    st.raw = (f = 'items') => fs.readFileSync(path.join(folder, `_sys/data/${f}.json`), 'utf8');
    st.data = (f) => JSON.parse(st.raw(f));
    return Object.assign(st, { ctx, stop: () => browser.close() });
}
module.exports = { start, files, ITEMS, DIR: D };

const serve = async (port, options, dir) => { const s = new (require(repo + '/engine/server/index.cjs'))(port, console.log, { sqlite3: require(repo + '/node_modules/sqlite3'), ...options }); await s.start(); await s.setCurrentProjectPath(dir); return s; };
if (mode === 'files') files(D);
if (mode === 'site') serve(4600, { dev: true }, D).then(() => console.log('ready'));
if (mode === 'studio') { fs.cpSync(repo + '/studio', W + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' }); serve(4700, { manageProjects: true }, W + '/studio').then(s => s.studioData.projects.add({ id: 'p', name: 'p', path: D, port: '0', status: 'stopped' })).then(() => console.log('ready')); }
if (mode === 'build') require(repo + '/engine/server/static-build.cjs').build({ inputDir: D, outputDir: out, warn: console.log, log: () => { } }).then(() => process.exit(0));
```

## 3. 確かめること

### A. 自動テスト（自）

`cd $R/engine && node --test tests/lib/local_data.test.js tests/integration/local_save.test.js`、`cd $R && node --test examples/tests/local.test.js` を動かし、次のテストが動いて成功していること。`data` = `local_data.test.js`、`save` = `local_save.test.js`、`books` = `local.test.js`。

| ID | 確かめること | ファイル | テスト名（まとまりの名前、または先頭） |
|---|---|---|---|
| A-01 | examples の画面から登録・更新・削除した結果が、サーバーに同じ送信をしたときと同じ | books | `saving forms (#56)` |
| A-02 | 項目名の展開、型、チェックボックス、入力の検査、対象の決め方、`data-t-notify` などで、保存したレコードとエラーの文がサーバーと同じ | save | `the same form saves the same record as the server` の全部 |
| A-03 | 項目名の読み方と上限（1,000 項目、100 KB）がサーバーと同じ | data | `parsePairs: what the server reads from the same form` の全部 |
| A-04 | 変えたレコードのほかは、字下げ・改行・大きな数を含めて 1 文字も変わらない（でたらめな変更の繰り返しも） | data | `only the changed record is rewritten` の全部 |
| A-05 | `id` の採番と重複、`?id=` の優先、変わらない更新は書かない、1 件だけのデータ、書き戻すと変わる値 | data | `the rules of a save` の全部 |
| A-06 | 空、壊れた JSON、BOM、UTF-8 以外、想定外の形は、バイト列がそのまま | save | `a file that is not as expected keeps its bytes` |
| A-07 | 開く・書く・確定のどこで失敗しても元のまま。作りかけの新しいファイルは残さない。読めないファイルを「無い」と扱わない。確定の失敗は中身を見て判断する | save | `failures while writing: the file is as before or completely new` の全部 |
| A-08 | 二重押し、続けて送る、2 つのページ、Web Locks が使えないとき | save | `sends at the same time` の全部 |
| A-09 | 別のプロジェクトのフォルダには書かない。同じ名前の別のフォルダ、選び直したあとも同じ | save | `the folder` の全部、`another folder is selected` |
| A-10 | 保存先の名前と `?` の後ろで、`_sys/data/<名前>.json` 以外を指せない | save | `the name of the data`、`the part after ?` |
| A-11 | 許可は開いただけでは求めず、入力が正しいと分かってから 1 回だけ求める。断られたら何も変えない | save | `the permission:`、`no permission is asked for`、`the browser, the folder and the permission` |
| A-12 | 断るフォームと、断らなくてよいフォーム | save | `forms that local mode does not save`、`a disabled password`、`a chosen file` |
| A-13 | 保存の後の画面、入力の誤りの表示、`data-t-redirect`、表示の言語 | save | `the page after a save`、`a mistake in the input` の全部 |
| A-14 | 保存中のページ移動 | save | `the visitor moves while a form is saved` の全部 |
| A-15 | 外部サイト・ほかの送り先・止めた送信・http では働かない | save | `what is not taken` の全部 |

### B. 登録・更新・削除・一覧（画）

B-01〜B-04 は、`$R/examples/bracify-books` を `$W/books` へ複製し、`start({ root: W + '/books', width })` で、**幅 1280 と 390 の両方**で行う（幅ごとに複製し直す）。画面を撮って見る。

| ID | 操作 | 期待する結果 |
|---|---|---|
| B-01 | `book-new.html` で、題名・著者・分類・要約（2 行）・タグを入れて登録 | 一覧へ移って「Saved.」。`books.json` の最後に 1 件増え、`id`・`_created_at`・`_updated_at` がある。元の本の部分は 1 文字も変わらない |
| B-02 | `book-edit.html?id=1` で題名だけ変えて保存 | 本の画面へ移り、新しい題名が出る。`books.json` は id 1 だけが変わり、フォームに無い項目も残る |
| B-03 | `book-edit.html?id=2` で「Delete this book」を押し、確認で OK | 一覧へ移って「Deleted.」。一覧にもファイルにも id 2 が無い |
| B-04 | `book-edit.html?id=3` で、`s.perm = s.answer = 'denied'` にして保存 | 案内が画面の幅に収まり、全文が読め、「×」で閉じられる。フォームの画面は横にはみ出さない（`document.documentElement.scrollWidth <= innerWidth`）。本の一覧の表は、390 では直す前から横に長いので対象にしない |
| B-05 | `index.html` で `add` に「新」、`edit` に「に2」、`del` の順に送る | 一覧が毎回新しくなり、最後は「いち・に2・新」。`id` 1 の行は、`12345678901234567890` を含めて元のまま。2 の `price`・`tags` は残り、`on` は `false` |
| B-06 | `_sys/data/items.json` を消して `index.html` を開き、`add` を送る | ファイルができ、1 件入る。`items.json` 以外は増えない |
| B-07 | `items.json` を 5,000 件（1 件 500 バイトほど）にして `add` を送る | 2 秒以内に 5,001 件になる（代わりのものとの受け渡しの時間を含むので、docs の目安の約 0.2 秒は H-03 の後に本物のフォルダで見る） |

### C. ファイルを失わない（画）

どの行も、`index.html` を開いてから操作する。

| ID | 操作 | 期待する結果 |
|---|---|---|
| C-01 | `items.json` を、空（0 バイト）、`{"a"`、`[1]`、BOM 付きの `[]` にして、それぞれ `add` を送る | 順に「が空のため」「JSON として読めない」「レコードの一覧になっていない」「文字コードが違う」と出る。ファイルはそのまま、入力が残る |
| C-02 | C-01 のあと `items.json` を `[]` に直し、ページを読み込み直さずに `add` をもう一度送る | 保存され、案内が消える |
| C-03 | `s.hook = async (at) => at === 段階 ? 名前 : null` で、`open`・`NoModificationAllowedError`、`write`・`QuotaExceededError`、`close`・`QuotaExceededError`、`read`・`NotReadableError` にして `add` を送る | 空き容量（`QuotaExceededError`）か、ほかのプログラムが使っていること（ほかの 2 つ）を伝える。ファイルはそのまま、入力が残る |
| C-04 | `write` のときに、`hook` の中で `items.json` を `[{"id":"ext"}]` に書き換える | 「ほかのプログラムが使っている」と出て保存を断り、`[{"id":"ext"}]` が残る。入力も残る |
| C-05 | `write` で 1 秒待たせ、その間に `p.close()` でタブを閉じる | ファイルはそのまま |
| C-06 | `add` のボタンをダブルクリックする | 増えるのは 1 件 |
| C-07 | `write` で 0.5 秒待たせ、2 つのタブ（`s.open()` を 2 回）から同時に `add` を送る | 2 件とも入る（順番は問わない）。元の 3 件も残る |
| C-08 | `write` で 0.5 秒待たせ、`add`・`edit`・`del` を、`p.evaluate` の中で続けて `click()` する | 3 つとも反映される |
| C-09 | `$W/other` にも `files()` で同じファイルを作り、`start({ folder: W + '/other' })` で `add` を送る | 「選んだフォルダが合わない」。両方のファイルがそのまま。（名前もページも同じ別のフォルダは見分けられない、と docs にあるので対象にしない） |
| C-10 | `refuse.html` の `up`・`sub`・`twice` を送る | `up`・`sub` は「保存先（action）が正しくありません」、`twice` は「? の後ろが正しくありません」。`notes.json` と `_sys/settings.json` はそのまま。ファイルもフォルダも増えない |
| C-11 | `items.json` に `id` が `"2"` の行をもう 1 つ足し、`edit` を送る。戻してから `dup.html` の `dup2`（大きな数がある id 1 の更新）を送る | 順に「同じ id のレコードが 2 つ以上」「書き戻すと変わってしまう値」。どちらもファイルはそのまま |
| C-12 | 書いた後の確かめ: `s.hook = async (at) => { if (at === 'read' && s.writes === 1) fs.writeFileSync(D + '/_sys/data/items.json', '['); }`（`D` は `process.env.D`）にして `add` を送る | 「保存できたか確かめられませんでした」と、ファイルの中身を確かめる案内が出る。保存できたとは見せず、入力が残る |

### D. 許可・断るフォーム・言語・移動（画）

| ID | 操作 | 期待する結果 |
|---|---|---|
| D-01 | `s.perm = 'prompt'` で `index.html` を開き、`other.html` へ移り、`Bracify.navigate('index.html')` で戻る → `add` を 2 回送る | 送る前は `s.asked` が 0。1 回目の送信で 1 になり、2 回目でも 1 のまま。2 件増える |
| D-02 | `s.perm = 'prompt'; s.answer = 'denied'` で `add` を送る → `s.perm = 'prompt'; s.answer = 'granted'` にして、もう一度押す | 1 回目は「書き込みが許可されなかった」、ファイルはそのまま、入力が残る。2 回目は、残った入力のまま保存される |
| D-03 | `refuse.html` の `pw`・`file`（ファイルを選ぶ）・`conf`・`user`・`owner`・`row` を送る | どれも理由と、`row` のほかは Studio のプレビューを案内する文が出る。`notes.json` はそのまま、入力が残る。`file` はファイルを選ばなければ保存される |
| D-04 | `dup.html` の `dup` と、`req`（題名を空にする）を送る | `dup` は「同じ ID のデータがすでにあります。」がフォームの中に出る。`req` は題名の下に必須のエラーが出る。どちらもファイルはそのまま、ほかの欄の入力が残る |
| D-05 | `site.html` の `put`・`post`・`rm` を送る | `put` は見出しも変わり、ファイルは `{ … }` の形のまま `tel` も残る（`id` は付かない）。`post`・`rm` は「更新だけができます」で、ファイルはそのまま |
| D-06 | `start({ picker: false })` で `index.html` を開き、`add` を送る | 「このブラウザでは保存できません」と、Chrome・Edge・Studio の案内。ページは `index.html` のまま（`file:///_sys/data/…` へ移らない）、入力が残る |
| D-07 | `s.open` を使わず、`s.ctx.newPage()` で `file://$D/index.html` を開き、`#bracify-btn-skip` を押してから `add` を送る | 「プロジェクトのフォルダを選んでください」。ページとファイルはそのまま |
| D-08 | `en.html` で D-02 の 1 回目と D-06 を行う | 案内が英語 |
| D-09 | `write` で 1 秒待たせて `add` を送り、すぐ `other.html` へのリンクを押し、`#o` に文字を入れて待つ | 保存される。`other.html` のまま `#o` の文字も残り、「保存しました。新しい内容は、ページを読み込み直すと表示されます。」と出る |
| D-10 | `refuse.html` の `ext`（外部サイトへ送るフォーム）を送る | `s.requests` に `POST http://localhost:4600/_sys/data/items.json` がある（ふつうの送信のまま）。手元の `items.json` はそのまま |

### E. ほかの開き方が変わらない（画・H）

先に直す前の版を用意する。

```bash
BASEREV=4c9b258                                          # 直す前の版（main）
mkdir $W/base && git -C $R archive $BASEREV | tar x -C $W/base && mkdir $W/base/node_modules && ln -s $R/node_modules/* $W/base/node_modules/
rm -rf $W/base/node_modules/@bracify && mkdir $W/base/node_modules/@bracify && ln -s $W/base/engine $W/base/node_modules/@bracify/engine
```

| ID | 操作 | 期待する結果 |
|---|---|---|
| E-01 | `node $W/ls.cjs build $W/base $W/o1; node $W/ls.cjs build $R $W/o2; diff -rq $W/o1 $W/o2` | 違うのは `bracify.js`（エンジン本体）だけ |
| E-02 | F の準備をして、Chromium で `$B/index.html` を開き、`add`・`edit`・`del` を送る | 3 回とも `POST $B/_sys/data/items.json…` がサーバーへ送られ、一覧に反映される。画面の上の案内（`#bracify-save-notice`）は出ない。`items.json` はそのまま |
| E-03 | `o2` を `python3 -m http.server 4800 -d $W/o2` で開き、`add` を送る。`o1` でも同じにする | どちらも `POST http://localhost:4800/_sys/data/items.json` が送られる（受け取り手が無いのでエラーの画面になる）。案内は出ない |

### F. あとで Studio やサーバーで開いたとき（画）

```bash
[ -f "${W:?}/site.pid" ] && kill $(cat $W/site.pid $W/studio.pid) && sleep 1   # 2 回目からは、先に前のものを止める
rm -rf "${D:?}" "${W:?}/studio"; node $W/ls.cjs files
node $W/ls.cjs site $R > $W/site.log 2>&1 & echo $! > $W/site.pid        # 開発モードのサイト 4600。ready が出てから次へ
node $W/ls.cjs studio $R > $W/studio.log 2>&1 & echo $! > $W/studio.pid  # Studio 4700。同じく ready を待つ
```

E-02 のあとは、サーバーのデータがもうファイルと食い違っているので、F-01 の前にこの準備を必ずやり直す。

「サーバーで送る」は `$B/index.html`、「手元で送る」は `s.open()` の `index.html` の `add`。Studio は `$S/data/entity.html?project=p&entity=items`（言語は `$S/language.html`）。最初に `$B/index.html` を一度開き、F-01 から順に続ける。

| ID | 操作 | 期待する結果 |
|---|---|---|
| F-01 | 手元で「手元」を送り、`$B/index.html` を開く | 「手元」が出る（そのまま反映） |
| F-02 | サーバーで「サーバー」、手元で「手元2」を送り、`$B/index.html` を開く | 「サーバー」が出て「手元2」は出ない。ファイルは「手元2」があって「サーバー」が無い。どちらも消えていない |
| F-03 | Studio の画面を開く（日・英） | 「ファイルとデータが食い違っています。」と、「ファイルの内容を使う」「ファイルに保存」の 2 つのボタン |
| F-04 | 「ファイルに保存」を押し、手元の `index.html` を開き直す | 手元でも「サーバー」が出る。「手元2」は無くなる（docs の説明のとおり） |
| F-05 | サーバーで「サーバー3」、手元で「手元3」を送り、Studio で「ファイルの内容を使う」を押して、`$B/index.html` を開く | 「手元3」が出て「サーバー3」は無くなる |

終わったら `kill $(cat "${W:?}"/*.pid); rm -rf "${W:?}"`（E-03 の `python3` も止める）。

### G. docs（目・自）

| ID | 操作 | 期待する結果 |
|---|---|---|
| G-01 | `grep -rni -e 'ローカルモード' -e 'local mode' $R/README*.md $R/docs/ja $R/docs/en $R/examples/README.md` を読む | 「ローカルモードでは保存できない」という古い説明が無い。できないこと（パスワード、ファイル、会員など）の説明は残っている |
| G-02 | `docs/ja/local-mode.md` と `docs/en/local-mode.md` の「フォームの保存」を見比べる | 見出し・表の行・箇条書きが同じ。「保存できなかったとき」の表に、C・D で出た理由がある |
| G-03 | `cd $R && node --test examples/tests/docs_links.test.js`。`git diff $BASEREV -- docs/ja/settings.md` | 失敗 0。設定（環境変数を含む）は増えていない |

### H. 本物のフォルダ（手）

パソコンの Chrome で、`examples/bracify-books` を、名前に日本語と空白がある場所（例: `本 棚/bracify-books`）へ複製して行う。Windows と macOS の両方が望ましい。結果に OS とブラウザの版を書く。

| ID | 操作 | 期待する結果 |
|---|---|---|
| H-01 | `index.html` をダブルクリックで開き、フォルダを選んで、いくつかのページを見る | 書き込みの確認は出ない |
| H-02 | `New book` で 1 冊登録し、確認が出たら断る | 保存されず、案内が出て、入力が残る。`books.json` の更新日時も変わらない |
| H-03 | もう一度送って許可する（確認が出なければ、案内のとおり読み込み直してから送る） | 保存される。`books.json` をエディタで開くと、最後に 1 件増え、ほかは変わらない。`.crswap` のファイルは残らない |
| H-04 | 続けて更新と削除をする | 確認は出ず、どちらもファイルに残る |
| H-05 | ブラウザを閉じ、開き直して `index.html` を開く | 前のフォルダのまま開けるか、フォルダ選択の画面が出て、選び直すと開ける。続けて保存もできる |
| H-06 | 2 つのタブで開き、交互に 3 回ずつ登録する | 6 件とも入る |
| H-07 | `books.json` をエディタで変えて保存し、ブラウザは読み込み直さずに登録する | エディタで変えた内容と登録の両方が残る |
| H-08 | `books.json` を読み取り専用にして登録する。Windows では、ファイルを使用中にするプログラムで開いたままでも行う | 保存されないときは理由が出て、ファイルはそのまま。保存されたときは、中身が正しい |
| H-09 | `books.json` を 20,000 件にし、登録を押してすぐタブを閉じる。5 回繰り返す | 毎回、前の内容か、保存し終えた内容のどちらか。JSON として読める |
| H-10 | 「Disconnect Folder」を押し、別のプロジェクトのフォルダを選んで登録する | 「選んだフォルダが合わない」。どちらのフォルダのファイルも変わらない |
| H-11 | Edge で H-01〜H-04 を行う | Chrome と同じ |
| H-12 | Firefox と Safari で `index.html` を開き、フォームを送る（レイアウトが出ないときは、`<form>` をページに直接書いた HTML で行う） | 対応ブラウザと Studio の案内が出る。`file:///_sys/data/…` へ移らない |

### I. 全テスト（自）

| ID | 操作 | 期待する結果 |
|---|---|---|
| I-01 | `cd $R && npm test` | 失敗 0 |
| I-02 | `cd $R/engine && node --test tests/*.test.js`（`npm test` では動かないことがある、`tests` 直下のテスト） | 失敗 0 |
| I-03 | 変更をコミットしてから `cd $R && npm run package` | 最後まで成功する |
| I-04 | `cmp $R/engine/lib/engine.cjs $R/examples/bracify-books/bracify.js` | 同じ |

失敗があれば、`$W/base` でも同じテストを動かし、直す前からの失敗かどうかを報告に書く。

## 4. 要件と項目の対応

| 要件 | 項目 |
|---|---|
| フォルダを選ぶだけで、登録・更新・削除ができ、ファイルに残る | A-01, B-01〜B-07, H-01〜H-04 |
| 読めないファイル、途中の失敗、外からの変更で、元の中身を失わない | A-06, A-07, C-01〜C-05, C-12, H-07〜H-09 |
| 二重押し・連続・複数タブで失わない | A-08, C-06〜C-08, H-06 |
| ほかのレコード、送っていない項目、並び順を変えない | A-04, B-01, B-02, B-05, C-11 |
| 選んだフォルダの `_sys/data/<名前>.json` だけに書く | A-09, A-10, C-09, C-10, H-10 |
| 許可は送信のときだけ。断られても入力が残る | A-11, D-01, D-02, H-01〜H-03, H-05 |
| 規則がサーバーと同じ。1 件だけのデータ | A-01〜A-03, A-05, A-13, D-04, D-05 |
| 保存しないフォームは、何も書かずに断る | A-12, D-03 |
| 非対応ブラウザ、フォルダを選ばないとき、表示の言語 | A-11, A-13, D-06〜D-08, H-11, H-12 |
| 保存中のページ移動 | A-14, D-09 |
| サーバー・書き出し・外部へのフォームは変わらない | A-15, D-10, E-01〜E-03 |
| あとで Studio・サーバーで開いたときの 2 通り | F-01〜F-05 |
| docs、設定を増やさない、ほかを壊していない | G-01〜G-03, I-01〜I-04 |

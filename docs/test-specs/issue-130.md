# テスト仕様書: Studio の「チェック」（Issue #130）

## 1. 目的と対象

HTML の書き間違いを見つける「チェック」の画面と、公開の前の確認が `docs/ja/studio.md` の「チェック」のとおりに動き、**正しい HTML に「エラー」を出さない**ことを確かめる。一緒に直した、「データ」の画面で選択肢の `{…}` が保存される問題も対象にする。

- 期待結果のもと: `docs/ja/studio.md`（「チェック」「公開の前の確認」「調べる内容」）、`docs/ja/studio-terms.md`（画面の名前）。範囲外: 自動修正、CLI、書き出しの前の確認。
- 確認方法: **自** = 自動テスト、**画** = Chromium + Playwright、**H** = コマンドとファイル、**目** = 読んで確かめる。

## 2. 前提と動かし方

Linux、Node.js 20 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash。公開は模擬で、外へはつながない。

```bash
export R=/path/to/Bracify W=$(mktemp -d)      # R = 確かめる版
git -C $R status --short > $W/status.txt
for f in ck el; do awk -v s="^\`\`\`js $f.cjs\$" '$0~s{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-130.md > $W/$f.cjs; done
node $W/ck.cjs files                          # $W/sites の下に、プロジェクトを 12 個作る
node $W/ck.cjs studio > $W/studio.log 2>&1 &  # 「ready」が出るまで待つ。Studio のアドレスは $W/url
sum() { (cd $W/sites && find . ! -type p ! -type d | sort | xargs -d '\n' md5sum); }
S=$(cat $W/url); sum > $W/before.txt          # Studio への登録で設定のファイルができるので、起動のあとに控える
```

- 画面: `$S/check.html?project=shop`、`$S/publish.html?project=shop`（`shop` の所はプロジェクトの名前）。言語は `$S/language.html` で変える。
- 模擬の切り替え: `curl localhost:4791/fail`（検査を失敗させる）、`/normal`（戻す）、`/done`（公開を終わらせる）、`/quit`（Studio を終える）。どれも、検査を始めた回数 `checks` と、動いている数 `running` を返す。`/` は数だけを返す。
- 1 つの書き方だけを見る: `node $W/ck.cjs body '<body の中>' ['<head の中>' ['ファイル=中身' ...]]`。段階（E = エラー、W = 注意）、ルール、`ファイル:行` と、最後に件数が出る。head を省くか空にすると `articles`（項目は `id`・`title`・`price`・`author_id`）を読み込む。body は 5 行目から。
- 最初に戻すときは `/quit` のあと `rm -rf $W/sites $W/data` をして、`files` からやり直す。終わったら `/quit` のあと `rm -rf $W`。

```js ck.cjs
const fs = require('fs'), path = require('path'), http = require('http'), [, , mode, ...args] = process.argv, { R, W } = process.env;
const put = (dir, files) => { for (const [f, s] of Object.entries(files)) { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof s === 'string' ? s : JSON.stringify(s)); } return dir; };
const SRC = '<link data-t-source="articles" href="_sys/data/articles.json">';
const page = (body, head = SRC, script = '<script src="/bracify.js"></script>') => `<!DOCTYPE html>\n<html lang="ja"><head><meta charset="UTF-8"><title>x</title>\n${script}${head}</head>\n<body>\n${body}\n</body></html>\n`; // body は 5 行目から
const DATA = { '_sys/data/articles.json': [{ id: '1', title: 'A', price: 300, author_id: 'x' }, { id: '2', title: 'B', price: 50 }] }, LAYOUT = { '_parts/layout.html': '<header>わたしの店</header>\n<main data-t-content></main>\n' }, select = '<select name="category_id"><option value="">-</option><option data-t-list="categories" value="{categories.id}">{categories.name}</option></select>';
const SITES = {
    shop: { ...DATA, ...LAYOUT,
        'index.html': '<!DOCTYPE html>\n<html lang="ja"><head><meta charset="UTF-8"><title>店</title>\n<script src="bracify.js"></script>\n' + SRC + '<link data-t-source="article" href="_sys/data/articles.json?id=1"></head>\n<body data-t-include="_parts/layout.html">\n<ul><li data-t-list="artcles">{artcles.title}</li></ul>\n<p>{article.titel}</p>\n<p data-t-if="article.price > 100">高い</p>\n<p>{article.title | upper}</p>\n</body></html>\n',
        'admin/edit.html': '<!DOCTYPE html>\n<html lang="ja"><head><meta charset="UTF-8"><title>編集</title>\n<script src="bracify.js"></script>\n<link data-t-source="articles" href="../_sys/data/articles.json"></head>\n<body data-t-include="../_parts/layout.html">\n<form method="POST" action="_sys/data/articles.json"><input name="title"><button>保存</button></form>\n</body></html>\n' },
    warn: { ...DATA, 'index.html': page('<p>{products.title}</p>') }, ok: { ...DATA, 'index.html': page('<p>{articles.title}</p>') },
    part: { ...DATA, '_parts/a.html': '<b>x</b>\n<b>{artcles.title}</b>\n', ...Object.fromEntries([1, 2, 3, 4].map(i => [`${i}.html`, page('<div data-t-include="_parts/a.html"></div>')])) },
    esc: { ...DATA, 'index.html': page('<p data-t-if="<b>太字</b> {project.name} &amp;lt; == 1">x</p>\n<div data-t-include="<i>斜体</i>"></div>\n<div data-t-include="' + 'long'.repeat(60) + '.html"></div>') },
    skip: { ...DATA, 'index.html': page('<p data-t-if="a==b">x</p>'), 'big.html': page('x'.repeat(1100000)), 'mock-data.json': '{' }, many: { ...DATA, 'index.html': page('<p data-t-if="a==b">x</p>\n'.repeat(250)) },
    files: { ...DATA, ...Object.fromEntries(Array.from({ length: 1003 }, (_, i) => [`p/${String(i).padStart(4, '0')}.html`, page('<p>x</p>')])) },
    odd: { ...DATA, 'a.html': page('<div data-t-include="_parts/c1.html"></div>'), '_parts/c1.html': '<div data-t-include="_parts/c2.html"></div>', '_parts/c2.html': '<div data-t-include="_parts/c1.html"></div>', 'b.html': page('<div data-t-include="_parts/link.html"></div>'), 'c.html': page('<div data-t-include="_parts/pipe.html"></div>'), 'broken.html': '<body><script src="bracify.js"></script><table><p data-t-if="a==b"><b><i></b>x</i><tr><td>{articles.x\n</br></p>' },
    deep: { ...DATA, 'a.html': page('<p>{artcles.title}</p>'), 'z.html': page('<div>'.repeat(8000)) }, slow: { ...DATA, 'a.html': page('<p>{artcles.title}</p>'), 'z.html': page('<div data-t-include="_parts/slow.html"></div>'), '_parts/slow.html': '<p>x</p>\n'.repeat(20000) },
    books: { '_sys/data/books.json': [{ id: 'b1', title: 'A', state: 'old', category_id: 'c1' }], '_sys/data/categories.json': [{ id: 'c1', name: '小説' }, { id: 'c2', name: '図鑑' }], 'index.html': page(`<form method="POST" action="/_sys/data/books.json"><input name="title"><select name="state"><option value="new">新</option><option value="old">旧</option></select>${select}<button>保存</button></form>`, '<link data-t-source="categories" href="_sys/data/categories.json">') }
};
const show = (r) => { for (const i of r.items) console.log(i.level === 'error' ? 'E' : 'W', i.rule, `${i.file}:${i.line}`); for (const s of r.skipped) console.log('-', s.reason, s.file); console.log(`E=${r.errorCount} W=${r.warningCount}`); };
if (mode === 'files') {
    for (const [name, files] of Object.entries(SITES)) put(path.join(W, 'sites', name), files);
    put(W, { 'outside.html': '<p data-t-if="a==b">外のファイル</p>' }); fs.symlinkSync(path.join(W, 'outside.html'), path.join(W, 'sites/odd/_parts/link.html')); require('child_process').execFileSync('mkfifo', [path.join(W, 'sites/odd/_parts/pipe.html')]);
}
const check = (dir) => require(R + '/engine/server/check/index.cjs').check(dir).then(show);
if (mode === 'dir') check(args[0]);
if (mode === 'body') {
    check(put(fs.mkdtempSync(path.join(W, 'one-')), { ...DATA, 'index.html': page(args[0], args[1] || SRC), ...Object.fromEntries(args.slice(2).map(a => a.split(/=(.*)/s))) }));
}
if (mode === 'studio') (async () => {
    const studio = await require(R + '/engine/tests/helpers/studio.cjs').startStudioServer({ dataDir: path.join(W, 'data'), log: console.log });
    const data = studio.server.studioData, original = data.check.check;
    for (const id of Object.keys(SITES)) if (!await data.projects.findRecord(id).catch(() => null)) await data.projects.add({ id, name: id, path: path.join(W, 'sites', id), port: '0', status: 'stopped' });
    let finish = () => { }; data.publishImpl = (o) => new Promise(ok => { o.log('模擬の公開'); finish = () => ok({ url: 'http://x.example/', fingerprint: 'SHA256:x', appPort: 3001 }); });
    const once = data.check.runOnce; let runs = 0; data.check.runOnce = function (root) { runs++; return once.call(this, root); };
    http.createServer((q, r) => { // 模擬の切り替え
        if (q.url === '/fail') data.check.check = async () => { throw new Error('test'); }; if (q.url === '/normal') data.check.check = original; if (q.url === '/done') finish();
        r.end(`checks=${runs} running=${data.check.active.size}\n`);
        if (q.url === '/quit') studio.server.stop().then(() => { console.log(`stopped running=${data.check.active.size}`); process.exit(0); });
    }).listen(4791, '127.0.0.1');
    fs.writeFileSync(path.join(W, 'url'), studio.base); console.log('ready', studio.base);
})();
```

## 3. 確かめること

### A. ルール（自・H）

- A-01: `cd $R/engine && node --test tests/studio/check_rules.test.js` が失敗 0（すべてのルールの、見つける例と見つけない例）。
- A-02: 次の表の例を `body` で 1 つずつ調べ、「見つける例」は書いてある段階の 1 件だけ、「見つけない例」は `E=0 W=0` になる。`…` は `/_sys/data/articles.json` の略。`S(名前, 場所)` は `<link data-t-source="名前" href="場所">` の略で、「head」とあれば 2 つ目の引数に書く。

| ルール | 見つける例 | 見つけない例 |
|---|---|---|
| データの名前 `name` | E `<p>{artcles.title}</p>`、E `<li data-t-list="articles">{title}</li>`、W `<p>{products.title}</p>` | `<code>{article.title}</code> \{article.title} {{ x.y }} {foo}`、`<template><p>{artcles.title}</p></template>` |
| `list-name`・`scope-name` | E `<li data-t-list="artcles">x</li>`、E `<div data-t-scope="artcle">{artcle.title}</div>`、一覧が出ないだけなら W `<form data-t-scope="article" method="POST" action="…"><input name="title"><i data-t-list="article.tags">{article.tags}</i></form>` | 空の登録フォーム `<form data-t-scope="article" method="POST" action="…"><input name="title">{_sys.errors.title}</form>` |
| `if-name` | W `<p data-t-if="products">x</p>`、部品の中は似た名前でも W `<div data-t-include="_parts/a.html"></div>` と `'_parts/a.html=<p data-t-if="artcles">x</p>'` | `<p data-t-if="!products">x</p>` |
| 書く順 `source-order` | E `<li data-t-list="b">x</li>S(b, _sys/data/b.json)`、W `<p>{b.x}</p>S(b, _sys/data/b.json)` | `<p>{articles.title}</p>` で、head に同じ `articles` の link が 2 つ |
| 項目 `field-name` | W `<p>{articles.titel}</p>` | A-05 |
| `source-href` | E head `S(articles, ../_sys/data/articles.json)` | head `S(articles, /_sys/data/articles.json)`、`S(articles, _sys/data/{?t}.json)` |
| `include-missing`・`include-refused` | E `<div data-t-include="_parts/none.html"></div>`、E `<div data-t-include="../a.html"></div>` | `<div data-t-include="/_parts/a.html"></div>` と `'_parts/a.html=<p>a</p>'` |
| `include-circular` | E `<div data-t-include="_parts/a.html"></div>` と `'_parts/a.html=<i data-t-include="_parts/a.html"></i>'` | 同じ部品を 2 回並べて読む |
| `include-visitor` | W `<div data-t-include="{?p}"></div>` | `<div data-t-include="_parts/{articles.part}.html"></div>` |
| `content-unmatched` | W `<div data-t-include="_parts/l.html"><p data-t-content="mian">x</p></div>` と `'_parts/l.html=<main data-t-content="main"></main>'` | 同じで、レイアウトが名前なしの `<main data-t-content></main>` |
| 条件 `if-format` | E `<p data-t-if="articles.price > 100">x</p>`、E `<p data-t-if="articles.title==A">x</p>` | `<p data-t-if="articles.price:gt=100">x</p>`、`<p data-t-if="_sys.query.q=">x</p>` |
| `pipe-name` | E `<p>{articles.title \| upper}</p>`（表の都合の `\` は取る） | `<p>{articles.title \| uppercase \| }</p>` |
| `form-action`・`form-entity` | E `<form method="POST" action="/x/_sys/data/articles.json"></form>`、E `<form method="POST" action="/_sys/data/記事.json"></form>` | `<form method="POST" action="https://example.com/_sys/data/a.json"></form>` |
| `form-method` | E `<form action="…"></form>`、W その後ろに `<script>go()</script>` | `<form action="…"><button formmethod="post">x</button></form>` |
| `form-id` | E `<form method="POST" action="…?_method=PUT"><input name="title"></form>` | `<input type="hidden" name="id">` を足す。または 1 件だけのデータ `'_sys/data/articles.json={"title":"A"}'` を足す |
| `script-path`・`script-missing` | E `x` と `'sub/x.html=<!DOCTYPE html><script src="bracify.js"></script>'`、W `x` と `'x.html=<!DOCTYPE html>S(a, _sys/data/a.json)'` | `src` が `../bracify.js`・`/bracify.js` |
| 検索 `search-wildcard` | W `<form><input name="q"></form>`、head `S(articles, _sys/data/articles.json?title={?q})` | `?_q={?q}&_q_in=title`。欄が `<select name="c">` で `?category={?c}` |
| `public-write` | W `<form method="POST" data-t-access="public" action="…?_method=PUT"><input name="id"></form>` | `<input type="password" name="pin">` を足す |
| `private-list` | W `<form method="POST" data-t-access="public" action="/_sys/data/contacts.json"><input type="email" name="mail"></form>`、head `S(contacts, _sys/data/contacts.json)` | head に `<meta name="bracify-access" content="admin">` を足す |

| ID | 確かめること（A-03・A-04・A-06 は A-01 のテスト） | テスト名、または期待する結果 |
|---|---|---|
| A-03 | 部品とレイアウト: データのあるページが 1 つでもあれば、共通の一覧は出さない。どのページにも無ければ 1 件だけ。`{ }` は 1 ページでも無ければ出す。調べきれないファイルや `{ }` の include があれば、一覧の名前は出さない | `a list of a layout is wrong only when`、`a { } of a part`、`a page with the element twice`、`a part that shows its elements` |
| A-04 | どのページも読まない部品と、`_` で始まるフォルダは、ページとして調べない。消える要素の中の名前を重ねて出さない | `which files are pages`、`finds: an element that is taken out, but nothing inside it` |
| A-05 | 項目名の誤検出（`body` で）: 一部のレコードだけの `{articles.price}`、関連 `{articles.author.name}`、システムの `{articles.id} {articles._created_at}`、同じページのフォームにだけある `<form method="POST" action="…"><input name="body"></form>{articles.body}`、データが空（`'_sys/data/articles.json=[]'`）の `{articles.any}` | どれも `E=0 W=0`。`data.db` にだけある項目は `fields that only data.db has` と `studio_check.test.js` の `the fields of data.db count` |
| A-06 | 正しいサイト: `examples/bracify-books`、テンプレート 3 種・白紙（日英）、それに Studio の雛形を足したもの | `the examples, the templates, a blank project`。エラー 0。注意は、紹介サイトの `contacts` の一覧の `private-list` だけ。`node $W/ck.cjs dir $R/examples/bracify-books` も `E=0 W=0` |
| A-07 | 調べない場所（`body` で）: `x` と、`<!DOCTYPE html><p data-t-if="a==b">x</p>` を入れた `node_modules/a/x.html`・`_sys/x.html`・`.x/x.html`・`.x.html` | `E=0 W=0`。同じ中身の `a/x.html` なら E `if-format` と W `script-missing` の 2 件 |

### B. チェックの画面（画）

自動テストは `engine/tests/studio/studio_check.test.js`。B-01〜B-07 は日英 × 幅 1280px・390px で見る。どの画面も、横のスクロールが無い（`document.documentElement.scrollWidth <= innerWidth`）、文字とボタンが重ならない、もう一方の言語の文や `{check…}`・`{t…}` が残らない、コンソールにエラーが無い。

| ID | 手順 | 期待する結果 |
|---|---|---|
| B-01 | `$S/project.html?id=shop` の「チェック」／「Check」を押す | 「エラー 7 件、注意 1 件」／「Errors: 7, warnings: 1」。8 件がエラー、注意の順。エラーは `admin/edit.html:3`〜`6`、`index.html:6`・`8`・`9`、注意は `index.html:7`。1 件ずつに、段階、`ファイル:行`、内容、直し方がある。行は実際の HTML と合う |
| B-02 | `warn` と `ok` | `warn` は「注意」／「Warning」1 件だけ。`ok` は「問題は見つかりませんでした」／「No problems were found」と、すべてが見つかるとは限らない注意。一覧は出ない |
| B-03 | `part` | `_parts/a.html:2` の 1 件だけ。「1.html、2.html、3.html など 4 ページで読み込んだとき」／「When loaded in 4 pages, such as …」 |
| B-04 | `esc` | 3 件。`<b>太字</b>`・`{project.name}`・`&lt;`・`<i>斜体</i>` が、書いた文字のまま出る（太字・斜体・プロジェクトの名前にならない）。3 件目の長い名前は 80 文字と `…` |
| B-05 | `skip` | エラー 1 件と一緒に「すべては調べられませんでした」／「Not everything could be checked」と理由: `big.html`、`mock-data.json`、フォーム |
| B-06 | `many` | 「エラー 250 件」、一覧は 200 件、下に「ほかに 50 件あります。」／「50 more are not listed.」 |
| B-07 | `/fail` → `shop` → `/normal` | 「チェックできませんでした。」／「The check failed.」。「問題は見つかりませんでした」は出ない |
| B-08 | `warn` の `index.html` の `products` を `articles` に直して保存 →「もう一度チェックする」／「Check again」 | 開き直さなくても、今のファイルの結果（0 件）になる |
| B-09 | `shop` で「ファイルを表示」／「Show files」 | チェックの画面に戻り、エラーが出ない（フォルダが開くことは E-02）。キーボードの Tab だけでもここまで届き、見えている順に動く |

### C. 公開の前（画）

C-01〜C-04 は日英と 2 つの幅で見る。サーバーは `203.0.113.5`、ユーザー名は `me`、パスワードは `x`。

| ID | 手順 | 期待する結果 |
|---|---|---|
| C-01 | `shop` の公開の画面 | 「HTML に、エラーが 7 件あります。」／「The HTML has 7 errors.」、「チェックを見る」／「See the check」（押すと B-01）、チェック欄「エラーがあるまま公開する」／「Publish with these errors」（はじめは空） |
| C-02 | `warn`（B-08 で直す前の中身） | 「注意が 1 件あります。」と「チェックを見る」だけ。チェック欄は無い |
| C-03 | `ok`、`skip` | `ok` はチェックのことを何も出さない。`skip` はエラー 1 件に加えて「すべては調べられませんでした」 |
| C-04 | `/fail` → `shop` を開く → 公開する → `/done` → `/normal` | 「HTML をチェックできませんでした。公開はできます。」／「… You can still publish.」。チェック欄は無く、公開が始まって終わる |
| C-05 | `shop` で欄を埋め、チェック欄を空のまま「公開する」 | ブラウザが止め、公開は始まらない。入れた文字は残る |
| C-06 | チェック欄を付けて「公開する」。`curl localhost:4791/` を 5 秒おいて 2 回 | 公開が始まる。画面は自動で再読み込みし、その間 `checks` は増えず、件数もチェック欄も出ない。続けて `/done` を送ると、数秒で「公開しました」になり、エラーの件数とチェック欄がまた出る。チェック欄は空 |

### D. 上限、壊れた入力、変わらないこと（画・H・自）

| ID | 手順 | 期待する結果 |
|---|---|---|
| D-01 | `files`（HTML 1003 個） | 「3 個は調べていません。」と、フォームが読めない理由。「問題は見つかりませんでした」は出ない |
| D-02 | `odd`（循環、外へのリンク、FIFO、閉じていないタグ） | 止まらない。4 件: `_parts/c2.html:1`（自分自身を読み込む）、`b.html:5` と `c.html:5`（読み込めない場所）、`broken.html:1`（条件）。外のファイルの内容は出ない |
| D-03 | `deep`（8000 段の入れ子） | 15 秒ほどまでに終わり、`a.html:5` の 1 件と、`z.html` を組み立てられないか、時間がかかりすぎた理由が出る |
| D-04 | `slow` を開き、待つ間に別のタブで `$S/project.html?id=ok` と `ok` のチェックを開く。終わった直後に `curl localhost:4791/` | `slow` は約 15 秒で、`a.html:5` の 1 件と「時間がかかりすぎたため、途中でやめました。」。別のタブはすぐ開く（どちらも 3 秒以内）。`running` は数秒のうちに 0 |
| D-05 | `slow` のチェックを 3 つのタブでほぼ同時に開き、すべて終わるまで待つ（30 秒ほど）。アドレスの最後に `&n=1`・`&n=2`・`&n=3` を付ける（同じアドレスだと、ブラウザが 1 つずつ読み込むため） | `checks` は 2 だけ増える（動いているもの 1 回と、待っていた 2 つで 1 回） |
| D-06 | root でないユーザーで `chmod 000 $W/sites/ok/index.html` → `ok` → `chmod 644` で戻す | 「index.html: 読めないため、調べていません。」。Studio は止まらない |
| D-07 | B・C・D をすべて行い、B-08・D-06 で変えた物を戻してから `sum \| diff $W/before.txt -`（`\` は取る） | 差なし。`_sys/data.db` もできていない（公開の模擬と、「データ」の画面を開く F は別。F より前に行う） |
| D-08 | `slow` を開いている間に `curl localhost:4791/quit` | `studio.log` の最後が `stopped running=0` で、プロセスが数秒で終わる。続けるときは、2 節の `node $W/ck.cjs studio` をもう一度動かし、「ready」のあと `S=$(cat $W/url)` を読み直す（アドレスが変わる） |
| D-09 | `check_rules.test.js` と `studio_check.test.js`（自） | 失敗 0。`nothing is changed`、`a pipe is not opened`、`files that cannot be looked at`、`a file without the permission`（root では飛ばされるので D-06 も行う）、`includes that multiply`、`time:`、`a request during a check`、`closing Studio ends a check` が動いている |

### E. 利用者の通し（画・H）

| ID | 手順 | 期待する結果 |
|---|---|---|
| E-01 | （E-02 のあとに行う。`shop` を直すため）`shop` を、画面の直し方**だけ**を見て、1 件ずつテキストエディタで直す → 「もう一度チェックする」をくり返す | 直した分だけ件数が減り、行も合う。`data-t-include` を直したあとに同じページの別の間違いが出ることはある（読み込めないページの名前は調べないため）。最後は「問題は見つかりませんでした」。公開の画面からもチェック欄が消える。直したページをプレビューで開くと、一覧の A と B、`title` の A が 2 つ、「高い」が出る |
| E-02 | 実際の Electron。下のコマンド（日本語）。`BRACIFY_TEST_LANG=en-US` のときは `el.cjs` のボタンの名前を英語に替えて、もう一度 | 終わりの番号が 0。`$W/el.out` に `failed` の行が無く、`warn` は注意 1 件、`shown` は `warn/index.html`、`files` もチェックの画面、`publish` はエラー 7 件とチェック欄。`closing` は時間のかかるチェックの途中で窓を閉じた時刻で、数秒で終わり、`pgrep -f $W/ud` は何も出さない |

```bash
W=$W HOME=$W/home BRACIFY_STUDIO_HOME=$W/home BRACIFY_TEST_RUN=$W/el.cjs BRACIFY_TEST_OUT=$W/el.out BRACIFY_TEST_LANG=ja-JP \
  xvfb-run -a $R/node_modules/.bin/electron -r $R/engine/tests/helpers/electron_hook.cjs $R/gui --user-data-dir=$W/ud --no-sandbox --disable-gpu; echo $?
```

```js el.cjs
exports.shown = async ({ window, js, press, say, state }) => {
    const text = async (name) => say({ [name]: await js('document.body.innerText') });
    const open = async (id) => { await js(`location.href = '/'; 1`).catch(() => { }); await new Promise(r => setTimeout(r, 1500)); state.pick = `${process.env.W}/sites/${id}`; await press('フォルダを開く'); };
    await open('warn'); await press('チェック'); await text('warn');
    await press('もう一度チェックする'); await press('ファイルを表示'); await text('files');
    await open('shop'); await press('公開'); await text('publish'); await open('slow'); js(`setTimeout(() => { location.href = document.querySelector('a[href^="check.html"]').href; }, 50); 1`).catch(() => { });
    await new Promise(r => setTimeout(r, 3000)); say({ closing: Date.now() }); window.close();
};
```

### F. 「データ」の画面の直し（画・自）

自動テストは `engine/tests/server/studio_choices.test.js`。画面は `$S/data/entity.html?project=books&entity=books`、ファイルは `$W/sites/books/_sys/data/books.json`。

| ID | 手順 | 期待する結果 |
|---|---|---|
| F-01 | 開いて `b1` の「編集」 | `category_id` は、今の値 `c1` の入った 1 行の欄。`{categories.id}` は画面のどこにも無い。`state` は前と同じ選択肢（`new`・`old`）で、`old` が選ばれている |
| F-02 | `title` だけを変えて保存 | ファイルも画面も `category_id` は `c1`、`state` は `old` のまま。`{` を含む値が無い |
| F-03 | `category_id` を `c2` にして保存 | 保存できる（直す前は断られた） |
| F-04 | `title` と `state` だけを入れて登録 → 「一覧・編集ページを作る」 | 登録したレコードにも、作ったページにも `{categories` が無い |

### G. 回帰と、`docs/ja/concept.md` の確認項目 7 つ（目）

| ID | 手順 | 期待する結果 |
|---|---|---|
| G-01 | `cd $R && npm test` のあと、`cd $R/engine && node --test tests/*.test.js` | どちらも失敗 0。飛ばされたテストは理由を書く。失敗があれば、直す前の版（`3c44ea6`）でも動かし、前からの失敗かどうかを報告に書く |
| G-02 | `cd $R && npm run package` | `build`・`check`・`smoke` が最後まで通る（`smoke` は、公開で送るエンジンに `server/check/worker.cjs` が入ることも見る） |
| G-03 | `cmp $R/engine/lib/engine.cjs $R/examples/bracify-books/bracify.js`、`git -C $R status --short \| diff $W/status.txt -`（`\` は取る） | どちらも差なし |
| G-04 | `docs/ja/studio.md`・`studio-terms.md` と英語版、画面の文を見比べる（目） | 段階・上限（1000 個・1 MB・15 秒・200 件）・名前が同じ。A-02 の全ルールが「調べる内容」にある |
| 確認項目 1 | HTML と Studio の画面だけで使える | E-01 を、ターミナルも JavaScript も使わずに終えられる |
| 確認項目 2 | すべての手順が利用者の「できること」に収まる | 手順はボタンを押すことと HTML の手直しだけ。直し方の文が、開発者向けの説明なしで分かる |
| 確認項目 3 | 新しい設定は設定一覧と画面にある | 新しい設定・環境変数が無い（`git diff` で確かめる） |
| 確認項目 4 | 外部サービスが要らない | ネットワークを切っても B-01 が同じ結果になる |
| 確認項目 5 | 忘れたとき安全な側に倒れる | 公開の画面を開くだけで調べる（C-01）。調べきれないときは「問題なし」と言わない（B-05・D-01） |
| 確認項目 6 | 特定の業者・コンテナ・OS を前提にしない | G-01・G-02 が CI の各 OS で通る。リンクや FIFO の無い OS では、その項目だけを飛ばす |
| 確認項目 7 | SSR と CSR で同じ結果 | チェックは Studio だけの機能で、サイトの表示を変えない。`engine.cjs` の差分は公開する関数を足しただけで、G-01 の SSR・CSR のテストが通る |

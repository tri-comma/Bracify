# テスト仕様書: PR 158 のレビューで残った直し（フィード、データの種類の画面、srcset、docs）

## 1. 目的と対象

フィードの読み取り、Studio のデータの種類の画面の案内、`srcset`・URL の処理の直しが `docs/ja/` のとおりに動くことと、それ以外の結果が変わらないことを確かめる。

- 期待結果のもと: `docs/ja/` の `attributes.md`（外部のフィード）・`data-api.md`（データのファイル、「2 件に分かれたデータの直し方」）・`security.md`・`studio.md`。
- 処理が短い時間で終わること、終わらない応答、読めないページは、**自動テスト（3 節 A）だけで確かめる**。値の作り方はここに書かない。
- 確認方法: **自** = 自動テスト、**画** = Chromium + Playwright、**H** = curl とファイル、**目** = 読んで確かめる。

## 2. 前提と動かし方

Node.js 20 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash。外部へは取りに行かず、手元の模擬フィードを使う。内部アドレスの制限は、既存のテスト（`engine/tests/server/feeds.test.js`）と同じく `feedOptions` の `isAllowedAddress` で外す（利用者の設定には無い）。

```bash
export R=/path/to/Bracify                                # 確かめる版
export W=$(mktemp -d); export D=$W/site; B=http://localhost:4600; S=http://localhost:4700
BASEREV=8c29b1b                                          # 直す前の版（origin/main）
mkdir $W/base && git -C $R archive $BASEREV | tar x -C $W/base && mkdir $W/base/node_modules && ln -s $R/node_modules/* $W/base/node_modules/
rm -rf $W/base/node_modules/@bracify && mkdir $W/base/node_modules/@bracify && ln -s $W/base/engine $W/base/node_modules/@bracify/engine
awk '/^```js rf.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/review-followup.md > $W/rf.cjs
node $W/rf.cjs files
node $W/rf.cjs site $R > $W/site.log 2>&1 &      # 模擬フィード 4790 と、開発モードのサイト 4600
node $W/rf.cjs studio $R > $W/studio.log 2>&1 &  # Studio 4700（同じプロセスにすると data.db が混ざる）
```

どちらのログにも `ready` が出たら、`$B/list.html` を一度開いてから始める。終わったら `kill $(jobs -p); rm -rf $W`。最初の状態に戻すときは、2 つとも止め、`rm -rf $D $W/studio` のあと `files`・`site`・`studio` をもう一度動かす。

- Studio の画面: `$S/data/entity.html?project=p&entity=list`（`users`・`site` も同じ）。フィード: `$S/data/index.html?project=p` の一覧から開く。
- 言語: `$S/language.html` で「English」か「日本語」を押す。
- 送る: `post 種類 本文` ／ `del 種類 id`。サイトのフォームの送信と同じ。成功は 302。

```bash
post() { curl -s -o /dev/null -w '%{http_code}\n' -H "Origin: $B" -d "$2" "$B/_sys/data/$1.json"; }
del() { curl -s -o /dev/null -w '%{http_code}\n' -H "Origin: $B" -X POST "$B/_sys/data/$1.json?_method=DELETE&id=$2"; }
```

```js rf.cjs
const fs = require('fs'), path = require('path'), http = require('http');
const [, , mode, repo, out] = process.argv, { W, D } = process.env, F = 'http://127.0.0.1:4790';
const put = (f, s) => { f = path.join(D, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const page = (head, body) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${head}</head><body>${body}</body></html>`;
const list = (n) => `<ul><li data-t-list="${n}"><a href="{${n}.link}">{${n}.title}</a><img data-t-if="${n}.image" src="{${n}.image}"><p>{${n}.summary}</p></li></ul>`;
const FEEDS = {
    '/yt.xml': `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>c</title>${[1, 2, 3].map(i => `<entry><id>yt:video:${i}</id><title>動画 ${i}</title><link rel="alternate" href="https://ex.org/w?v=${i}"/><published>2026-01-0${i}T00:00:00+00:00</published><media:group><media:thumbnail url="https://ex.org/${i}.jpg"/><media:description>説明 ${i}</media:description></media:group></entry>`).join('')}</feed>`,
    '/note.xml': `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>n</title><link>https://ex.org/</link>
<item><guid>n1</guid><title>記事 1</title><link>https://ex.org/n1</link><pubDate>Mon, 05 Jan 2026 00:00:00 +0900</pubDate><media:thumbnail>https://ex.org/n1.png</media:thumbnail><description><![CDATA[<p>本文 1</p>]]></description></item>
<item><guid>n2</guid><title>記事 2</title><link>https://ex.org/n2</link><pubDate>Sun, 04 Jan 2026 00:00:00 +0900</pubDate><description><![CDATA[<p>本文 2</p><img alt="x" src="/n2.png">]]></description></item>
<item><guid>n3</guid><title>記事 3</title><link>https://ex.org/n3</link><pubDate>Sat, 03 Jan 2026 00:00:00 +0900</pubDate><description>画像なし</description></item></channel></rss>`
};
FEEDS['/own.xml'] = FEEDS['/note.xml'].replace('<rss', '<!DOCTYPE rss [ <!ELEMENT x ANY> ]><rss');
const feedServer = () => new Promise(ok => { const s = http.createServer((q, r) => { const x = FEEDS[q.url]; r.writeHead(x ? 200 : 404, { 'Content-Type': 'application/xml' }); r.end(x || ''); }).listen(4790, '127.0.0.1', () => ok(s)); });
const feedOptions = { isAllowedAddress: () => true };
if (mode === 'files') {
    put('index.html', page(`<link data-t-source="yt" href="${F}/yt.xml?_limit=2"><link data-t-source="note" href="${F}/note.xml"><link data-t-source="list" href="_sys/data/list.json">`, `<h1>トップ</h1>${list('yt')}${list('note')}<p data-t-list="list">{list.v}</p>`));
    put('about.html', page('', '<h1>このサイトについて</h1><img srcset="/a.png 1x, /b.png 2x" src="/a.png">'));
    put('blog/note.html', page(`<link data-t-source="note" href="${F}/note.xml">`, list('note')));
    put('srcset.html', page('<link data-t-source="pics" href="_sys/data/pics.json">', '<img data-t-list="pics" srcset="{pics.s}" alt="{pics.id}">'));
    put('list.html', page('', '<form method="POST" action="/_sys/data/list.json"><input name="v"></form>'));
    put('users.html', page('', '<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pass"></form>'));
    put('_sys/data/list.json', '[{"id":"x","v":"A"}]'); put('_sys/data/users.json', '[{"id":"u","name":"N"}]'); put('_sys/data/site.json', '{"title":"旧"}');
    put('_sys/data/pics.json', JSON.stringify([' /a.png,,, 2x, /b.png 2x ', '/a.png 1x, /b.png 2x', '/a.png', ' ,, ', 'javascript:alert(1) 1x, /ok.png 2x', 'data:image/png;base64,AAAA 1x, /b.png 2x'].map((s, i) => ({ id: 'p' + (i + 1), s }))));
}
const serve = async (port, options, dir) => { const Engine = require(repo + '/engine/server/index.cjs'); const s = new Engine(port, console.log, { sqlite3: require(repo + '/node_modules/sqlite3'), ...options }); s.feedOptions = feedOptions; await s.start(); await s.setCurrentProjectPath(dir); return s; };
if (mode === 'site') (async () => { await feedServer(); put('feed-own.html', page(`<link title="a > b" data-t-source="own" href="${F}/own.xml"><link title="a > b" data-t-source="note" href="${F}/note.xml?_limit=2">`, list('own') + list('note'))); await serve(4600, { dev: true }, D); console.log('ready'); })();
if (mode === 'studio') (async () => {
    fs.cpSync(repo + '/studio', W + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    const s = await serve(4700, { manageProjects: true }, W + '/studio'); await s.studioData.projects.add({ id: 'p', name: 'p', path: D, port: '0', status: 'stopped' }); console.log('ready');
})();
if (mode === 'build') (async () => {
    const s = await feedServer();
    await require(repo + '/engine/server/static-build.cjs').build({ inputDir: D, outputDir: out, warn: console.log, log: () => { }, feedOptions }); s.close(); process.exit(0);
})();
```

## 3. 確かめること

### A. 自動テスト（自）

`cd $R/engine && node --test tests/server/feeds.test.js tests/server/seed_sync.test.js tests/lib/url_sanitize.test.js` を動かし、次のテストが動いて成功していること（名前の先頭だけを書く）。

| ID | 確かめること | ファイル | テスト名 |
|---|---|---|---|
| A-01 | 本文からの画像: 読む `src`、2,000 文字・約 6 万 5 千文字の範囲、使えない画像 50 個で終わり（概要と本文の合計）、項目が多くても短い時間 | feeds | `parseFeed: the image in the text of an item`、`parseFeed: the search for an image stops after 50`、`parseFeed: many items with long texts` |
| A-02 | `scanFeedHrefs`: 引用符の中の `>`、閉じていないタグの後のリンク、フィードの無いページは解析しない、長いページも短い時間 | feeds | `scanFeedHrefs:` で始まる 3 つ |
| A-03 | 独自の文書型の宣言があるフィードは読まない | feeds | `parseFeed: the size pre-check counts elements` |
| A-04 | 終わらない応答: 接続が閉じ、テスト自体も止まらずに終わる | feeds | `fetchText: the connections of an error answer`、`#150 fetchText: the time limit covers`、`#150 Feeds: a first fetch that trickles` |
| A-05 | `isSame`: 同じ内容、壊れたファイルと重複した id は同じとしない、読めないページがあるときは理由だけでボタンなし | seed_sync | `Studio screen: written data with the same content`、`... a broken file, or one with duplicate ids`、`... while a page cannot be read` |
| A-06 | パスワード: ボタンは多くて 1 つ、理由はファイルの形にかかわらずパスワード、日本語でも「どちらか」と出ない | seed_sync | `Studio screen: with a password field there is one button`、`... the reason is the password`、`Studio screen in Japanese` |
| A-07 | `srcset`・URL: 余分なコンマと空白、長い値も短い時間で、結果は同じ | url_sanitize | `Security: URL sanitization extras` の `srcset: the commas after a URL`、`long values are checked` |

### B. データの種類の画面（画）

どの行も、英語と日本語の両方で見る（操作を 1 回して、言語を切り替えて開き直せばよい）。表の「2 つ」は「Use the file／ファイルの内容を使う」と「Save to the file／ファイルに保存」。`L`＝`$D/_sys/data/list.json`、`U`＝同じフォルダの `users.json`。B-01 から順に、続けて行う。

| ID | 操作 | 期待する結果 |
|---|---|---|
| B-01 | `list` の画面を開く | 「Kept in step with」／「ファイルとデータはそろっています」。ボタンなし |
| B-02 | `post list 'id=f1&v=FORM'` → 開き直す | 「The data has changes that are not in the file.」／「データにはファイルに無い変更があります。」、「choose one」／「どちらかを選んでください」、ボタンは 2 つ。「You can leave this as it is」／「ふだんは、このままで」は出ない |
| B-03 | `L` を `[{"id":"x","v":"HAND"}]` に書き換える → 開き直す | 「The file and the data disagree.」／「ファイルとデータが食い違っています。」、「For now, the preview uses the data」／「今は、プレビューはデータを使い」、ファイル 1 件・データ 2 件。消える 1 件・変わる 1 件。ボタンは 2 つ |
| B-04 | `L` を `[{"id":"x","v":"A"}]` に戻し、`del list f1` → 開き直す | 「The file and the data have the same content」／「ファイルとデータの内容は同じです」。ボタンは「ファイルに保存」1 つと、フォームのデータもファイルに入る注意。B-01〜B-03 の見出しと「どちらか」は出ない |
| B-05 | B-04 のまま、`x` を「編集」で開き、値を変えずに保存 → `L` を見る | `L` は変わらない（まだファイルに書かない）。画面は B-04 と同じ（値を変えて保存すると、元の値に戻しても更新日時が付くため、B-02 の表示になる） |
| B-06 | 「ファイルに保存」→ `x` を「編集」で `v` を「B」にして保存 → `L` を見る | 押したあと B-01 の表示になる。編集のあと `L` の `v` が `B`。画面は B-01 のまま |
| B-07 | `post list 'id=f1&v=F'`、`del list f1` → `L` を `[{"id":"y","v":"B"}]`（**id だけ違う**）にする → 開き直す | 「同じ」と**出ない**。B-03 の見出し、消える 1 件、ボタンは 2 つ |
| B-08 | `L` を `{ broken` にする → 開き直す | 「同じ」と**出ない**。B-03 の見出し。`L` は変わらない |
| B-09 | `users` の画面を開く | パスワードの理由（「passwords are never written to the file」／「パスワードはファイルに書かないためです」）。ボタンなし |
| B-10 | `post users 'id=f1&name=F&pass=himitsu-1'` → 開き直す | 「データにはファイルに無い変更があります。」と理由、「You can leave this as it is.」／「ふだんは、このままでかまいません。」。ボタンは「ファイルの内容を使う」**1 つ**。「choose one」／「どちらか」は出ない。`U` に `himitsu` が無い |
| B-11 | `U` を `[{"id":"u","name":"N2"}]` にする → 開き直す | 「ファイルとデータが食い違っています。」。ほかは B-10 と同じ |
| B-12 | `U` を `[{"id":"u","name":"N"}]` に戻し、`del users f1` → 開き直す | パスワードの理由だけ。ボタンも、「食い違っています」「変更があります」「同じです」も出ない |
| B-13 | `U` を、同じ `id` の 2 件にする → 開き直す | 見出しは「The file and the data disagree.」／「ファイルとデータが食い違っています。」、ボタンは「Use the file／ファイルの内容を使う」**1 つだけ**。理由はパスワード。「saved to the file again」／「またファイルにも保存」は出ない |
| B-14 | 幅 480px で B-02・B-03・B-04・B-10・B-12 の画面を撮る | 画面全体の横スクロールが無い（`document.documentElement.scrollWidth <= innerWidth`）。直す前の版で同じはみ出しがあれば、その旨を書く。文字とボタンが重ならず、切れない |

### C. フィード（画・H）

| ID | 操作 | 期待する結果 |
|---|---|---|
| C-01 | `$B/feed-own.html` を開く | エラーにならず、`own` の一覧は空、`note` は 2 件（`title="a > b"` があってもリンクを読む） |
| C-02 | 続けて Studio のデータの一覧から `own` を開き、「Refresh now／今すぐ取り直す」を押す（英・日） | 「The feed declares its own document type, which is not read」／「フィードに独自の文書型の宣言があるため、読みません」が出る。項目は 0 件。480px で横にはみ出さない |
| C-03 | `$B/index.html` を開く | `yt` は 2 件で画像は `https://ex.org/1.jpg`・`2.jpg`。`note` は 3 件で、画像は `n1.png`（`media:thumbnail`）、`n2.png`（本文の `img`）、3 件目は画像なし |

### D. 書き出しと srcset（H）

| ID | 操作 | 期待する結果 |
|---|---|---|
| D-01 | `site`・`studio` を止め、`$D` を作り直して `files` だけを動かす。`node $W/rf.cjs build $W/base $W/o1; node $W/rf.cjs build $R $W/o2; diff -r $W/o1 $W/o2` | 違うのは `bracify.js`（エンジン本体。`$R/engine/lib/engine.cjs` と同じ内容）だけ。`index.html`・`about.html`・`blog/note.html`・`srcset.html`・`list.html`・`users.html` はバイト単位で同じ。`o2/index.html` に C-03 の 5 件がある |
| D-02 | 先に `node $W/rf.cjs site $R > $W/site.log 2>&1 &` で site をもう一度起動し、`site.log` に `ready` が出るまで待つ（D-03 も同じ site を使う）。SSR: `curl -s $B/srcset.html` の `srcset` を見る | p1〜p6 が順に `/a.png, /b.png 2x`、`/a.png 1x, /b.png 2x`、`/a.png`、空、`/ok.png 2x`、`data:image/png;base64,AAAA 1x, /b.png 2x` |
| D-03 | CSR: `$R/examples/tests/local-helpers.cjs` の `const p = bootLocal({ root: D, page: 'srcset.html' }); await p.ready();` で開き、`p.doc` の `img` の `srcset` を見る（終わったら `p.cleanup()`）。Chromium で `$B/srcset.html` も開く | どちらも D-02 と 6 件すべて同じ |

### E. docs

E-01〜E-03 は、**項目ごとに**環境を最初の状態に戻し（2 節）、`$B/list.html` を一度開いてから、`docs/ja/data-api.md` の「2 件に分かれたデータの直し方」だけを見て、書いてある順に行う（`site` の画面）。分ける操作は `post site 'id=1&title=編集&tel=03'`。

| ID | 場面 | 期待する結果 |
|---|---|---|
| E-01 | パスワードなし。分けてから「手元のプロジェクト」を 1〜7。4 で `tel` も残す | 始める前の 4 つの注意に当てはまらない。3 のあと、ファイルに 2 件の全項目がある（データにしか無かった `1` も入る）。最後は「レコード」が `__default__` の 1 件で、`title` は「編集」、`tel` は「03」。ファイルは `{ "title": "編集", "tel": "03" }` の形 |
| E-02 | パスワードあり。先に `$D/pw.html` に `<form method="POST" action="/_sys/data/site.json?_method=PUT"><input name="title"><input type="password" name="pin"></form>` を置き、`post site 'id=1&title=編集&pin=himitsu-1'` で分ける | 手順 1 より前の 1 つ目の注意で「公開済みのサイト」の 3〜5 と 7〜14 へ行ける（リンクも動く）。画面に「ファイルに保存」は無い。その手順をプレビューで終えると、レコードは `__default__` の 1 件で、`title` は「編集」、`pin` は `himitsu-1`。ファイルは `{"title":"旧"}` のまま。注意を読まずに 1 から進めても、2 つ目の注意（「ファイルの内容を使う」だけのとき）が当てはまり、消す操作の前に止まれる |
| E-03 | ファイルなし。分けてから `site.json` を消す | 3 つ目の注意のとおり、「レコード」を見て `{ "title": "編集", "tel": "03" }` のファイルを作り、6・7 へ進む。最後は E-01 と同じ。要る項目を書かなければ 6 で消えることが、注意に書いてある |
| E-04 | `issue-149.md` の S-15、M-28、M-29、M-34 を、その表のとおりに行う（準備は同じ文書の 2 節） | 4 行とも、書いてある期待結果と同じ |
| E-05 | `cd $R && node --test examples/tests/docs_links.test.js`。加えて、変わった docs（`git diff --name-only $BASEREV -- docs`）の相対リンクとアンカーを日英とも調べる | 失敗 0。切れたリンクなし（`#手元のプロジェクト`・`#公開済みのサイト` と、英語の同じ所を含む） |
| E-06 | 同じ docs の日英を見比べる（目） | 注意・手順の数と内容、文書型の宣言、画像 50 個、画面の文が同じ。docs の画面の名前が、`ja.cjs`・`en.cjs` の名前と同じ |

### F. 回帰

| ID | 操作 | 期待する結果 |
|---|---|---|
| F-01 | `cd $R && npm test` | 失敗 0 |
| F-02 | `cd $R/engine && node --test tests/*.test.js` | 失敗 0 |
| F-03 | `cd $R && cmp engine/lib/engine.cjs examples/bracify-books/bracify.js`、`git status --short` | `cmp` は差なし。`git status --short` は、始める前に控えた結果と同じ（テストが作ったファイルが残っていない） |

失敗があれば、`$W/base` でも同じテストを動かし、直す前からの失敗かどうかを報告に書く。

## 4. 要件と項目の対応

| 要件 | 項目 |
|---|---|
| 本文からの画像の探し方と上限 | A-01, C-03, D-01 |
| 属性値に `>` があるフィードのリンク | A-02, C-01 |
| 独自の文書型の宣言は読まず、Studio に理由を出す | A-03, C-01, C-02 |
| 終わらない応答でテストが止まらない | A-04 |
| 内容が同じときは選ばせず、「ファイルに保存」でまた書くようになる | A-05, B-04〜B-06 |
| 同じでないものを「同じ」と出さない | A-05, B-07, B-08 |
| パスワードの項目があるときの案内・理由・ボタン | A-06, B-09〜B-13 |
| ほかの状態の画面、日英、狭い幅 | B-01〜B-03, B-14, C-02 |
| `srcset`・URL の結果は変わらず、SSR と CSR で同じ | A-07, D-01〜D-03 |
| 静的な書き出しが変わらない | D-01 |
| docs の直し方でデータを失わない | E-01〜E-03 |
| `issue-149.md` とリンクが正しい | E-04〜E-06 |
| ほかを壊していない | F-01〜F-03 |

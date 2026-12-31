# テスト仕様書: フォルダの URL（`/games/`）で index.html を開く

## 1. 目的と対象

`/` で終わる URL でそのフォルダの `index.html` が開き、公開の範囲・保護・フォームの動きが `/games/index.html` と同じであることを確かめる。期待結果のもとは `docs/ja/project-structure.md`「フォルダの URL」、`docs/ja/local-mode.md`「フォルダへのリンク」、`CHANGELOG.md`。

確認方法: **画** = Chromium + Playwright、**H** = コマンドとファイル、**自** = 自動テスト。

## 2. 前提と動かし方

`package.json` の `engines` に合う Node.js、`npm install` 済み、Chromium が使えること。`small-fixes-130.md` 2 章の `R`・`W`・`site.cjs` を使い、下のプロジェクトを `$W/sites/folder` に作って `node $W/site.cjs folder dev|prod` で開く（管理者パスワードは `test-password-1`）。断りが無ければ `dev`。URL は `curl -si --path-as-is '<アドレス>/games'` のように、書いたまま送る（HEAD は `-I`）。

各ページは `<title>` と `<h1>` にファイルの場所を書き、`<head>` で `bracify.js` を読み込む（直下のページは `bracify.js`、`games/` などの下は `../bracify.js`、`日本語/確認/` は `../../bracify.js`）。`$R/engine/lib/engine.cjs` を `$W/sites/folder/bracify.js` にコピーしておく。

- `index.html`: `games/`・`games/index.html`・`games` へのリンクと、`games/` への検索フォーム（GET、欄は `a`）。D-03 では `games/?a=1` と `empty/` へのリンクも足す
- `games/index.html`: `{_sys.query.a}`、相対パスの `style.css`（背景色を付ける）と `rules.html` へのリンク。`games/style.css`・`games/rules.html`、同じ名前の `games.html` も置く
- `日本語/index.html`、`C#/index.html`、`empty/a.txt`（`index.html` なし）、`only.html`（フォルダなし）、`plain`（拡張子なしのファイル）、`logo.png`、`404.html`、`_parts/index.html`、`.git/index.html`
- `secret/index.html`: `<meta name="bracify-access" content="admin">` と本文 `SECRET-BODY`
- `item/index.html`: `<link data-t-source="item" href="_sys/data/items.json?id={?id}&_limit=1" data-t-required>`。データは id が `1` の 1 件
- `in/index.html`: だれでも送れるフォーム（`action="/_sys/data/books.json"`、`data-t-access="public"`、`name`、`required maxlength="5"`、`data-t-confirm="/confirm"`、`data-t-redirect="/thanks.html"`）と `{_sys.query.error}`。`thanks.html` も置く
- `confirm/index.html`: `{_sys.form.name}`、`/_sys/data/books.json?_confirm=1` へ POST するフォームとボタン（`data-t-access="public"`）、「修正する」（`/in/index.html` へのリンク）
- `login.html`（B-04 の「ある場合」だけ置く）: `docs/ja/auth.md` の例のログインフォーム（隠し欄 `next` を含む）
- `bad.html`: `in` と同じフォームで、`data-t-confirm="/%zz"`

## 3. 確かめること

### A. 開く・移る

| ID | 操作 | 期待する結果 | 方法 |
|---|---|---|---|
| A-01 | `/`、`/games/`、`/games/?a=1` を開く | 200。`/games/index.html`（`?a=1`）と同じ本文で、`a` の値も出る | H |
| A-02 | `/games`、`/games?a=1&b=/x?y` を GET と HEAD で送る | 302。`Location` は `/games/`、`/games/?a=1&b=/x?y`。`Cache-Control: no-store` | H |
| A-03 | `/games` と `/games/` に POST | `/games` は 404 で `Location` が無い。`/games/` は `/games/index.html` への POST と同じ | H |
| A-04 | `//games`、`/./games`、`/games%2F` | `Location` は `/games/`。いつも `/` 1 つで始まる、同じサイトの中の場所になる | H |
| A-05 | `//example.com/`、`//example.com`、`/games/../games` | 404 で、`Location` が無い | H |
| A-06 | `/日本語`、`/C%23`（日本語は符号化して送る）。続けて移った先も開く | `/%E6%97%A5%E6%9C%AC%E8%AA%9E/`、`/C%23/` へ 302。先は 200 で、そのフォルダのページ | H・画 |
| A-07 | `/plain`、`/games`（`games.html` もある）、`/only`、`/only/` | `plain` はファイルの中身。`/games` は `/games/` へ移る。`/only`・`/only/` は 404 | H |

### B. 開かないもの・保護

| ID | 操作 | 期待する結果 | 方法 |
|---|---|---|---|
| B-01 | `/empty/`、`/empty`、`/nope/` | 404 で `404.html` の内容。ファイルの一覧も `a.txt` の名前も出ない。リダイレクトしない | H |
| B-02 | `/_parts/`、`/_parts`、`/_sys/`、`/.git/`、`/.git` を GET と HEAD | 403 か 404。`Location` も中身も出ない | H |
| B-03 | `/logo.png/`、`/games/index.html/`、`/%zz/` | 前の 2 つは 404（`/` を除けば 200）。`/%zz/` は 400 で、サーバーは動き続ける | H |
| B-04 | `prod` で、未ログインのまま `/secret`、`/secret/` を開き、ログインする。`login.html` がある場合と無い場合の両方 | `/secret` は `/secret/` へ移る。ログインするまでの、どの応答にも `SECRET-BODY` が無い。`login.html` があれば `/login.html?next=%2Fsecret%2F` へ移り、無ければ組み込みのログイン画面。ログイン後は `/secret/` に戻り、内容が出る | 画・H |
| B-05 | `/item/?id=1`、`/item/?id=9` | 200 でデータが出る。`9` は 404 | H |

### C. フォーム

`/in/` と `/in/index.html` の両方から行う。送信の制限に当たらないように、先に `_sys/settings.json` を `{"version":1,"publicPerMinute":1000}` にして `dev` で起動し、フォームは表示から 2 秒以上たってから送る（`prod` で開くとこのファイルは上書きされるので、C は B-04 より先に行うか、書き直す）。

| ID | 操作 | 期待する結果 | 方法 |
|---|---|---|---|
| C-01 | 開発者ツールで `maxlength` を消し、6 文字を送る | 送ったときと同じ URL に `?error=…` 付きで戻り、エラーと入力した値が出る。もう一度開くと、値は消える | 画 |
| C-02 | 正しい値を送る | `/confirm/` に着き、確認画面に入力した値が出る | 画 |
| C-03 | 確認画面で「修正する」を押す。リンクを `/in/` に変えた場合も | 入力した値が欄に残っている | 画 |
| C-04 | もう一度送り、確認画面のボタンを押す | `/thanks.html` に移り、1 回の操作で 1 件だけ増える（前後に `node $W/site.cjs folder rows` で数える） | 画・H |
| C-05 | `日本語/` の下に同じフォームと確認画面（`日本語/確認/index.html`、`data-t-confirm="確認/"`）を置き、C-01〜C-04 と同じ操作をする | 同じ結果 | 画 |
| C-06 | `bad.html` から送った後、同じブラウザで `/`、`/games/`、`/bad.html` を開く | 送った直後は `/%25zz` に移り、404（転送のときに `%` が符号化される）。その後の 3 つは、どれも 200 で開く | 画 |

### D. ブラウザ・ほかの動かし方

| ID | 操作 | 期待する結果 | 方法 |
|---|---|---|---|
| D-01 | `/` から `games/`、`games` のリンクと検索フォームで移り、`rules.html` へ進んで、「戻る」「進む」を繰り返す | どれも `/games/`（フォームは `?a=…` 付き）で開く。`style.css` の色が付き、`rules.html` は `/games/rules.html`。戻る・進むで URL と内容が合い、コンソールにエラーが無い | 画 |
| D-02 | `node $R/engine/start.cjs $W/sites/folder <ポート> --dev` で開く（`site.cjs` は自動更新をしない）。`/games/` を開いたまま、`games/index.html` を直して保存する | 自動で新しい内容に変わる | 画 |
| D-03 | ローカルモード（`file://` でフォルダを選ぶ）で、`games/`・`games/?a=1` のリンクと検索フォームを使う。`empty/` へのリンクも試す。フォルダの選択だけは、`issue-126.md` の `browser()` の `file` と同じ差し替えで答える（手で行うときは Chrome か Edge） | `games/index.html` の内容と `a` の値が出る。`empty/` は `404.html` の内容。`games`、`rel="external"`、フォルダを選んでいないときは対象外（文書どおり） | 画 |
| D-04 | 今の版と `origin/main`（取り込み後は、取り込む前のコミット）の `node cli/index.js <入力> <出力>` で同じプロジェクトを書き出し、`diff -r` で比べる。2 つの版は別のフォルダに取り出し、それぞれで `npm install` する（`node_modules` を共有しない）。出力先も別の空のフォルダにする | 違いは `bracify.js` だけ。ページとほかのファイルは同じ | H |
| D-05 | プロジェクトを Studio に加え、「チェック」を開く | `games/`・`/games/`・`data-t-confirm="/confirm"` を間違いとして知らせない | 画 |

### E. 自動テスト

| ID | 操作 | 期待する結果 | 方法 |
|---|---|---|---|
| E-01 | ルートで `npm test`、`engine` の中で `node --test tests/*.test.js`、ルートで `npm run package` | どれも終了コード 0、失敗 0 | 自 |
| E-02 | `npm run sync:examples` の後、`cmp engine/lib/engine.cjs examples/bracify-books/bracify.js` と `git status --short` | 同じ内容で、変わったファイルが無い | H |

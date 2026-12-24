# テスト仕様書: 1 件だけのデータへの更新で 2 件に分かれない（#149）

## 1. 目的と対象

`[ ]` で囲まず `id` も書かずに 1 件だけ書いたデータ（以下「1 件だけのデータ」）を、どんな `id` の `PUT` で更新しても 2 件に分かれず、`{site.title}` の表示が空にならないことを確かめる。あわせて、それ以外のデータの動きが変わらないことと、仕様どおり残る制限が書いてあるとおりであることを確かめる。

- 期待結果のもと: 仕様案 v2（以下「仕様」）と `docs/ja/`（コミット 7141a90・f036d7b・c6057cd・00976d5・c650918・ec3cbda・ae7f428・0488eaf・a01310f と、取り込んだ #148 の c3aa346）。実装からは作っていない。
- 対象: Data API（`PUT`・`POST`・`DELETE`）、`data-t-source` の読み取り、データのファイルとの同期（#148）、Studio のデータ管理、雛形（Scaffold）、静的な書き出し。
- 対象外: 仕様 12 節の「範囲外で見つけた問題」の修正。ただし、#149 の動きに関わるものは「そうなること」を確かめる。

## 2. 前提

### 2.1 環境

Node.js 20 以上、`npm install` 済み、Playwright（Chromium）。コマンドは bash で書く。項目ごとに新しい一時フォルダを使い、リポジトリの中でサーバーのプロジェクトを作らない。

Playwright は `npm install` では入らない。このリポジトリの QA 環境には入っていて、どのフォルダからでも `require('playwright')` で使える。無い環境では、リポジトリの外の一時フォルダで `npm install playwright && npx playwright install chromium` を実行し、そこからスクリプトを動かす。

```bash
R=/home/user/bracify-149     # 確かめる版
W=$(mktemp -d); D=$W/site-project; P=4600; B=http://localhost:$P
BASE=$(git -C $R merge-base HEAD origin/main)   # 土台（main との分かれ目。今は bace5cf。#149 の変更だけを見るため）
mkdir -p $D/_sys/data
```

### 2.2 起動のしかた

| 名前 | 起動 |
|---|---|
| 開発モード | `node $R/engine/start.cjs $D $P --dev` |
| 本番モード | `BRACIFY_ADMIN_PASSWORD=password-1234 node $R/engine/start.cjs $D $P`（公開したサイトと同じ動き） |
| Studio | 下の `studio.cjs` を `node studio.cjs $R 4700 $W/studio` で起動し、下のコマンドでプロジェクトを登録する。画面は `http://localhost:4700/data/entity.html?project=p&entity=site` |
| 静的な書き出し | `node $R/cli/index.js $D $W/out` |
| ローカルモード | `$R/examples/tests/local-helpers.cjs` を使い、`const p = bootLocal({ root, page: 'det.html', query: 'id=zz' }); await p.ready();` で開く（実物のエンジンを `file://` の URL で動かす。`root` は `$D` のパス、`query` に `?` は付けない）。`p.doc` を確かめ、終わったら `p.cleanup()` |

```js
// studio.cjs（一時フォルダに置く）
const [,, repo, port, dir] = process.argv;
const fs = require('fs'), path = require('path');
const Engine = require(repo + '/engine/server/index.cjs'), sqlite3 = require(repo + '/node_modules/sqlite3');
fs.cpSync(repo + '/studio', dir, { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
(async () => {
  const s = new Engine(Number(port), console.log, { sqlite3, manageProjects: true });
  await s.start(); await s.setCurrentProjectPath(dir);
})();
```

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' \
  -d '{"id":"p","name":"p","path":"'$D'","port":"0","status":"stopped"}' http://localhost:4700/_sys/data/projects.json
```

Studio と開発モードのサーバーは、同じ `$D` を見て同時に動かしてよい。

### 2.3 共通のファイル

特に書かない限り、次の 2 ページを置き、サーバーは開発モード、`site.json` は各項目の「前提」の内容にして、起動後に一度 `/` を開いてから操作する。

```html
<!-- index.html -->
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
<link data-t-source="site" href="_sys/data/site.json"></head>
<body><h1>[{site.title}]</h1></body></html>
```

```html
<!-- det.html -->
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
<link data-t-source="site" href="_sys/data/site.json?id={?id}&_limit=1"></head>
<body><h1>[{site.title}]</h1><i data-t-if="!site">見つかりません</i>
<form data-t-scope="site" method="POST" action="/_sys/data/site.json?_method=PUT">
<input type="hidden" name="id"><input name="title"><input name="tel"></form></body></html>
```

### 2.4 書き方と確認する場所

| 書き方 | 意味 |
|---|---|
| `PUT 本文` | `curl -s -i -H "Origin: $B" -d '本文' "$B/_sys/data/site.json?_method=PUT"`。日本語の値は `--data-urlencode` で送る。`PUT ?id=x 本文` は URL に `&id=x` を足す |
| `PUT(JSON) 本文` | 同じ URL に `-H 'Content-Type: application/json'` を付けて送る |
| `POST 本文` ／ `DELETE ?条件` | `?_method=PUT` を付けずに送る ／ `?_method=DELETE&条件` で空の本文を送る |
| 302 ／ 400 ／ 401 | HTTP の状態。成功は 302 の移動だけで、本文に id は返らない。`Referer` の無い拒否は JSON の `{"error":"..."}`。`Referer` のあるフォームの拒否は 303 で `?error=` 付きのページへ戻る |
| 表示 | `/` の `<h1>` の文字（`[ ]` の中） |
| レコード | 下のコマンドの結果。`__default__ {title:旧}` は、id 列が `__default__` で中身が `title` だけという意味。1 件だけのデータでは、value の中に `"id":"__default__"` が入っていてもよい（送った id が入っていてはいけない） |
| ファイル | `$D/_sys/data/site.json` の内容。「不変」は操作前と 1 バイトも変わらないこと |
| 印 | `config` の `seed:site` の `changed`（ファイルに無い変更があるか） |
| 分ける | 2 件に分かれた状態を作る: 開発モードで `POST id=1&title=編集`。レコードは `__default__ {title:旧}` と `1 {id:1,title:編集}`、表示は空、印は true になる（以前の版で `PUT id=1` を送ったあとと同じ） |

```bash
(cd $R && node -e "const s=require('sqlite3');const d=new s.Database('$D/_sys/data.db',s.OPEN_READONLY);
d.all(\"SELECT id,value FROM data_records WHERE entity='site' ORDER BY id\",(e,r)=>{console.log(e||r);
d.get(\"SELECT value FROM config WHERE name='seed:site'\",(e,c)=>console.log(e||c))})")
```

`BRACIFY_DATA_DIR` を使う 15.2 では、コマンドの `$D/_sys/data.db` を `$W/data/data.db` に読みかえる。

「確認方法」の欄: **自** = 自動テスト（`engine/tests/server/single_record.test.js` に入れる）、**H** = HTTP（curl）と DB・ファイルの確認、**画** = Playwright の画面操作。「自・H」は、自動テストに同じ確認があって成功していれば H は省いてよい。「節」は仕様の節番号。

合否: 期待結果がすべて成り立てば合格。1 つでも違えば不合格とし、実際の値を記録する。項目の中に「場合」が複数あるときは、場合ごとに新しいプロジェクトで行い、すべて成り立てば合格とする。

## 3. 正常系

| ID | 前提（`site.json`） | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| N-01 | `{"title":"旧"}`（issue の再現手順） | `/` を開く → `PUT id=1&title=編集` → `/` を開き直す | 最初の表示は「旧」。302。表示は「編集」。レコードは `__default__ {title:編集}` の 1 件だけ。ファイルは不変。印は true | 自・H | 1 |
| N-02 | `{"title":"旧","tel":"111"}` | 場合ごとに送る: ①`PUT title=E` ②`PUT id=&title=E` ③`PUT id=1&title=E` ④`PUT ?id=1 title=E` ⑤`PUT ?id=2 id=3&title=E` ⑥`PUT id=__default__&title=E` ⑦`PUT(JSON) {"title":"E"}` ⑧`PUT(JSON) {"id":5,"title":"E"}` | どれも 302。レコードは `__default__ {title:E,tel:111}` の 1 件（送らない tel が残る）。送った id（1・2・3・5）が id 列にも value にも無い | 自・H | 3 |
| N-03 | `{"title":"旧"}` | `PUT id=1&title=A` → `PUT id=2&title=B` → `PUT title=C` → サーバーを再起動して `/` を開く | 各回 302 で、表示は A・B・C。再起動後も表示は C、レコードは 1 件 | 自・H | 0・3 |
| N-04 | `{"title":"旧","open":true,"n":3}`。`f.html` に `<form method="POST" action="/_sys/data/site.json?_method=PUT"><input name="title"><input type="checkbox" name="open"><input type="number" name="n"></form>` | ①`PUT id=1&title=E&data-t-fields=id,title,open,n` ②続けて `PUT title=F&n=7&data-t-fields=id` | ①`title:"E"`、`open:false`、`n` は無い ②`title:"F"`、`n` は数値の 7。どちらもレコードは `__default__` の 1 件 | 自・H | 3 |
| N-05 | `{"title":"旧","tel":"111"}` | `/det.html`・`?id=1`・`?id=zz`・`?id=__default__` を開く。条件が `?id=zz&_limit=1` で `<b>{site._total}</b>` を書いたページも開く。次に `?id=1` のフォームに入っている欄をすべてそのまま（title だけ「新」に変えて）送る | どの URL も状態 200、`<h1>` は「旧」、「見つかりません」は出ない、フォームは title「旧」・tel「111」。`{site._total}` は 1。送ったあとは 302、レコードは `__default__ {title:新,tel:111}` の 1 件 | 自・画 | 0・3・6.2 |

## 4. 異常系

どの項目も、操作のあとにレコード・ファイル・印が操作前と同じであること（E-04・E-08・E-09 の例外は期待結果に書く）。前提は `{"title":"旧"}`。

| ID | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|
| E-01 | `PUT(JSON)` で `{"id":[1],"title":"z"}`、`{"id":true,"title":"z"}`、`{"id":{"a":1},"title":"z"}` | 400「ID の値が正しくありません。」（ページの言語が ja のとき） | 自・H | 3 |
| E-02 | `PUT(JSON) [{"title":"A"}]`（URL に id なし） | 400「更新するデータの ID がありません。」 | 自・H | 3 |
| E-03 | 前提: 7 節 D-01 のページを置く。**`det.html` は置かない**（`required` の無い同じ項目のフォームがあると、必須の確認が効かないため）。操作: `PUT id=1&title=`（`Referer` なし）と、`Referer: $B/index.html` 付きの同じ送信 | 前者は 400 で `errors.title` がある。後者は 303 で `/index.html?error=...` | 自・H | 3 |
| E-04 | `PUT(JSON) {}` | 302。title は「旧」のまま、1 件。**印は true になる**（仕様どおり） | 自・H | 3 |
| E-05 | `DELETE ?id=1` ／ 条件なしの `DELETE` | 302 で何も消えない ／ 400「削除するデータの条件がありません。」 | 自・H | 3 |
| E-06 | `POST id=__default__&title=N` | 409「同じ ID のデータがすでにあります。」 | 自・H | 3 |
| E-07 | ブラウザから `GET /_sys/data/site.json` と `GET /_sys/data/site.json?id=1` | どちらも 403。中身が本文に出ない | 自・H | 3 |
| E-08 | `PUT(JSON) ?id=1 [{"title":"A"}]`（JSON の配列に URL の id を付ける）。同じ送信を、前提 `[{"id":"1","title":"旧"}]` でも行う | 302。1 件だけのデータでは `1 {"0":{title:A}}` という 2 件目ができて表示が空になり、`__default__ {title:旧}` は変わらない。配列のデータでは `1` のレコードに `"0"` の項目が加わる。**変更前（`21afa7d`）と同じ動きで、範囲外（残る制限）**。直っていないことは不合格にしない | 自・H | 3・12-6 |
| E-09 | `DELETE ?title=zz` → `DELETE ?title=旧`（日本語は URL エンコードする） | どちらも 302。1 つ目は何も消えない。2 つ目は条件に合うのでレコードが 0 件になる。ファイルは不変 | 自・H | 3 |

## 5. 境界（1 件だけのデータかどうかの判定）

「対象」は、`PUT id=1&title=E` で 302、レコードが `__default__` の 1 件で title が E、続く `PUT title=F` も 302 で F になること。「対象外」は、`PUT title=E` が 400、`PUT id=1&title=E` が 302 で id `1` の別のレコードができ、元のレコードが変わらないこと。

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| B-01 | 場合: `{"title":""}`、`{"id":"","title":"S"}`、`{"id":null,"title":"S"}` | 上の手順 | すべて対象 | 自・H | 2.1 |
| B-02 | 場合: `{}`、`[]`、`[{"title":"a"}]`、`[{"id":"main","title":"a"}]`、`[{"id":"__default__","title":"a"}]`、`{"id":"main","title":"旧"}`、`{"id":5,"title":"旧"}` | 上の手順（`[]` は元のレコードが 0 件） | すべて対象外。**`{}` と id を書いた 1 件では、`id=1` のあと 2 件になり表示が空になる（残る制限）** | 自・H | 2.1・2.2・2.3 |
| B-03 | `{}` | `PUT id=__default__&title=E` → `PUT id=1&title=F` → `PUT title=G` | すべて 302。レコードは `__default__` の 1 件、表示は E・F・G。ファイルは `{}` のまま | 自・H | 2.3 |
| B-04 | `{"title":"旧"}` | `PUT title=E` → ファイルを `{}` に書き換える → `PUT id=1&title=F` | 302、`__default__ {title:F}` の 1 件（レコードで判定する） | 自・H | 2.3 |
| B-05 | `{"title":"旧"}` | `PUT title=`（空の文字）→ `PUT title=E` | どちらも 302。途中のレコードは `{title:""}`、最後は E | 自・H | 2.3 |
| B-06 | `{"n":1}`。`n.html` に `<form method="POST" action="/_sys/data/site.json?_method=PUT"><input type="number" name="n"></form>` | `PUT n=` → `PUT n=3` → `PUT id=__default__&n=3` → `PUT id=1&n=4` | 302（n が消え、項目の無いレコードになる）→ **400（残る制限）** → 302 → 302。最後は `__default__ {n:4}` の 1 件 | 自・H | 2.3 |
| B-07 | `{"title":"旧"}` | `DELETE ?id=__default__` → `PUT title=E` → `PUT id=main&title=E` → 再起動して `/` を開く | 302（0 件）→ 400 → 302 で id `main` ができる。再起動しても「旧」は戻らない | 自・H | 2.1・3 |
| B-08 | `{"title":"見本"}` | `POST id=b&title=受信` → `DELETE ?id=__default__` → `PUT id=c&title=C` | `b {title:受信}` は変わらず、`c` が別にできる | 自・H | 2.1 |
| B-09 | ファイルなし | `PUT title=E` → `PUT id=main&title=E` → `PUT id=main&title=F` | 400 → 302 → 302。`main {title:F}` の 1 件（「無ければ作成」は今までどおり） | 自・H | 0・2.1 |
| B-10 | `{"title":"旧"}`。`data-t-source` の条件だけを変えたページを 5 つ置く | `?title=旧`、`?title=zz`、`?id=1&title=旧`、`?id=1&title=zz`、`?id:ne=__default__` のページを開く | 順に、出る・空・出る・空・空（`id` 以外の条件と `id:ne` は効く） | 自・H | 3 |
| B-11 | 起動前に data.db に旧表を作る: `CREATE TABLE kv_store(name TEXT,data TEXT)`、`site` = `{"title":"K"}`。ファイルなし | 起動し、対象かどうかの手順を行う。別に、値を `[{"title":"K"}]` と `"K"` にした場合も行う | オブジェクトは対象、配列と文字列は対象外（`PUT title=E` が 400） | 自 | 2.1 |
| B-12 | `{"id":"__default__","title":"旧"}` | 上の手順。別に、起動して `/det.html?id=zz` を開く | 対象（id を書いていない 1 件と同じ）。`/det.html?id=zz` は「旧」 | 自・H | 2.1 |
| B-13 | `{"title":"旧"}`（そろっている） | 起動して `/` を開いたあと、ファイルを `{"id":"main","title":"旧"}` に書き換え、**ほかのページを開かずにすぐ** `PUT title=E` → `PUT id=main&title=F` | 400「更新するデータの ID がありません。」で、レコードは `main {title:旧}` の 1 件（取り込みで id が変わり、対象でなくなる）→ 302 で `main {title:F}` | 自・H | 2.1・11-25 |

## 6. 互換性

### 6.1 `PUT` で何件も集める使い方

どの場合も `PUT id=alice&title=A&tel=111` → `PUT id=bob&title=B` を送る。

| ID | 前提 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|
| C-01 | `{"title":"見本"}`（**上書きが起きる条件**） | どちらも 302。レコードは `__default__` の 1 件で **title は B、tel は alice の 111 のまま**（仕様どおりの互換性のない変更）。ファイルは不変 | 自・H | 8-2 |
| C-02 | 上書きが起きない条件。場合: ①`{}` ②`{}` で起動し、送る前にファイルを消す ③`{}` で起動し、送る前にファイルを `{"a` に壊す ④`[]` ⑤`[{"title":"見本"}]` ⑥`[{"id":"s","title":"見本"}]` ⑦`{"id":"s","title":"見本"}` ⑧`{"title":"見本"}` に `POST id=x&title=X` を送って 2 件にしてから | どの場合も `alice {title:A,tel:111}` と `bob {title:B}`（tel なし）が別々にあり、前からあったレコードは変わらない | 自・H | 2.3・8-2 |
| C-03 | 外部 DB。C-01 と同じファイルを置き、`site` だけを別ファイルの SQLite に振り分ける: 起動して止めたあと、data.db の `config` に `db` = `[{"target_entity":"site","engine":"sqlite","option":{"storage":"$W/other.db"}}]` を入れて起動し直す | `alice` と `bob` が `$W/other.db` に別々にある。id なしの `PUT` は 400。内蔵の data.db の判定は使われない | 自（`seed_sync.test.js` の振り分けのテストと同じ作り方） | 2.1・3 |
| C-04 | 外部 DB のドライバ（実物の MySQL などは用意しない）。`BaseAdapter` を継承し `find`・`save`・`remove` だけを持つ偽ドライバ（中身は Map）を自動テストの中で作る | 1 件だけのデータかどうかの問い合わせは、既定で「いいえ」（null）。偽ドライバに `__default__` の 1 件だけがあっても同じ | 自 | 2.1・11 |

### 6.2 そのほかの変化

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| C-05 | `{"title":"見本"}`。`POST id=b&title=受信` | `/det.html?id=b` の画面を開いたまま、別に `DELETE ?id=b` を送り、開いてあった画面のフォームを title「直した」で送る | 302。**レコードは `__default__ {title:直した,tel:""}` の 1 件（見本が上書きされる。仕様どおり）**。tel の空文字は、`det.html` の空の欄が送られるため。ファイルは不変。Studio の「Use the file」で「見本」に戻る | 自・画 | 8-3 |
| C-06 | 場合: `[{"id":"a","title":"A"}]`、`{"id":"a","title":"A"}` | `/det.html?id=zz`、`/det.html?id=a`、`/det.html` を開く | 順に、「見つかりません」・「A」・「見つかりません」。3 つ目で先頭のレコードが出ない | 自・H | 2.2・6.2 |
| C-07 | `{"title":"旧"}` | `POST title=二` | 302。2 件になり、**表示は空（残る制限）**。続く `PUT title=E` は 400、`/det.html?id=zz` は「見つかりません」 | 自・H | 3・12 |
| C-08 | `examples/bracify-books` の写し | 開発モードで `/index.html` を開く | サイト名が今までどおり「Bracify Books」とページに表示される | 自（`examples/tests`） | 8 |

## 7. docs の例の HTML

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| D-01 | `docs/ja/data-api.md`「1 件だけのデータ」の JSON を `site.json` に、HTML の例を**文字を変えずに**そのまま、`index.html` の `<head>`（`<link>`）と `<body>`（`<h1>` 以下）に貼る（`...` の行は除く）。**`det.html` は置かない**（`required` の無い同じ項目のフォームがあると、必須の確認が効かないため） | `/index.html` を開く → title を「新しい名前」、tel を空にして「保存」を押す → title を空にして送る（ブラウザの必須の確認を外すため、画面で `required` を消してから押す） | 最初は `<h1>` が「わたしのサイト」、欄に「わたしのサイト」と「03-0000-0000」。保存後は `/index.html` に戻り「新しい名前」、レコードは `__default__ {title:新しい名前,tel:""}` の 1 件。空の送信はエラーの文がフォームに出て、保存されない | 画 | 9・10 |
| D-02 | D-01 の英語版（`docs/en/data-api.md` "One-record data"）。`det.html` は置かない（D-01 と同じ理由） | 同じ操作（title は「New name」、ボタンは「Save」） | 同じ結果 | 画 | 10 |
| D-03 | D-01 のフォームを `admin.html` に置き、`<head>` に `<meta name="bracify-access" content="admin">` を足す。本番モード | 未ログインで `/admin.html` を開く → `password-1234` でログイン → title を変えて「保存」 | 未ログインではログイン画面になり、フォームも内容も出ない。ログイン後は D-01 と同じように保存できる | 画 | 7・10 |
| D-04 | リポジトリ | docs の ja と en の変更箇所を 1 行ずつ比べる（`git diff $BASE -- docs ':!docs/test-specs'`）。CHANGELOG の Unreleased を読む。`git diff --stat $BASE` を見る | ja と en が同じ内容。CHANGELOG に、互換性のない変更（移行のしかた: `[]`・配列。公開の `PUT` フォームで何件も集めている場合は、更新の前に `id` が `__default__` の見覚えの無いレコードを確かめて消す。誰でも送れるフォームの `PUT` と `POST` では、ファイルが無いとき・`[]`・`{}` のどれでも `__default__` を新しく作れないことと、`{ "title": "" }` のように項目を書く移行のしかた）と修正が ja・en である。`docs/*/settings.md` に変更が無く、新しい設定・環境変数も無い。`engine/lib/engine.cjs` に変更が無い | 目視 | 0・10 |

## 8. 壊れた・無くなった・書き換えたファイル

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| F-01 | `{"title":"旧"}` | 起動後にファイルを消す → `PUT id=1&title=E` → `PUT title=F` | どちらも 302、`__default__ {title:F}` の 1 件。ファイルは作られない | 自・H | 2.1 |
| F-02 | 場合: `{"title":"旧"}`、`{"id":"main","title":"旧"}` | ファイルを `{"title":` に壊す → `PUT id=1&title=E` | 前者は `__default__ {title:E}` の 1 件。後者は `main` が変わらず `1` が別にできる。ファイルは不変 | 自・H | 2.1 |
| F-03 | `{"title":"旧"}`（そろっている） | ファイルを `[{"id":"a","title":"A"}]` に書き換える → `PUT title=E` → `PUT id=b&title=B` | 表示は A。400 → 302。`a {title:A}` と `b {title:B}` | 自・H | 2.1 |
| F-04 | `{"title":"旧"}` → `PUT title=E`（ファイルに無い変更がある） | ファイルを場合ごとに書き換える: ①`[]` ②`[{"id":"a","title":"A"}]` → `PUT title=F` → `PUT id=2&title=G` | 400 → 302。`__default__ {title:E}` は変わらず、`2 {title:G}` が別にできる。サーバーのログに食い違いの警告が出る | 自・H | 2.1・11-20 |
| F-05 | F-04 と同じ始まり | ファイルを `{"id":"main","title":"旧"}` に書き換える → `PUT id=1&title=F` → Studio で「Use the file」→ `PUT id=1&title=G` | 1 回目は `__default__ {title:F}` の 1 件。「Use the file」のあとは `main {title:旧}`。2 回目は `1` が別にできる | 自・画 | 2.1 |
| F-06 | `{"title":"旧"}`（そろっている） | 起動後にファイルを `{"title":"新"}` に書き換える → `/` を開く → `PUT id=1&title=E` | 再起動なしで表示が「新」。その後 `__default__ {title:E}` の 1 件 | 自・H | 2.1・5 |
| F-07 | `{"title":"旧"}`（そろっている） | 起動後にファイルの中身を場合ごとに変える: ①`"abc"` ②`5` ③`null` ④空（0 バイト）→ `/` を開く → `PUT id=1&title=E` → `PUT title=F` → Studio で「Save to the file」→ `PUT id=2&title=G` | どの場合も壊れたファイルと同じ: 表示は「旧」のまま、`PUT` はすべて 302 で、レコードは `__default__` の 1 件。「Save to the file」の前はファイルが不変で、画面は「The file and the data disagree.」、押したあとは `{"title":"F"}` のオブジェクト。最後は `__default__ {title:G}` の 1 件 | 自・画 | 2.1・5 |

## 9. #148 の同期と書き戻し

ボタンの操作は Studio のエンティティの画面で行う。状態は `sync.json` と同じ値を表示する次の画面の文で確かめる: 「Kept in step with ...」（そろっている）、「The data has changes that are not in the file.」（ファイルに無い変更）、「The file and the data disagree.」（食い違い）。

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| S-01 | `{"title":"旧","tel":"1"}` | Studio の「Edit」で title を「編集」にして「Save」→ `PUT id=1&title=F` | Studio の保存で、ファイルは `{"title":"編集","tel":"1"}`（字下げ 2 文字のオブジェクト。`[ ]` も `id` も無い）、画面は「Kept in step」。`PUT` のあとはレコードだけ F、ファイルは「編集」、画面は「The data has changes ...」 | 自・画 | 5 |
| S-02 | `{"title":"旧"}` → `PUT id=1&title=E` | 「Save to the file」→ `PUT id=2&title=F` | ファイルは `{"title":"E"}` のオブジェクトで、画面は「Kept in step」。その後 `__default__ {title:F}` の 1 件 | 自・画 | 5 |
| S-03 | `{"title":"旧"}` → `PUT id=1&title=E` | Studio で title を「S」にして保存 → ファイルを `{"title":"手"}` に書き換える → 画面を開き直す → 「Use the file」 | Studio の保存はレコードだけ（ファイルは「旧」）。書き換え後は「The file and the data disagree.」で、表示は S のまま。「Use the file」で表示が「手」、レコードは `__default__` の 1 件 | 自・画 | 5 |
| S-04 | ファイルが壊れている間の「Save to the file」。場合: ①`{"title":"旧"}` → ファイルを `{"title":` に壊す → `PUT id=1&title=E` ②`{"id":"main","title":"旧"}` → 壊す → `PUT id=main&title=E` ③`{"title":"旧"}` → `POST id=n&title=N` → 壊す | 「Save to the file」を押し、①は続けて `PUT id=2&title=F` | ①ファイルは `{"title":"E"}` のオブジェクト。その後もレコードは `__default__ {title:F}` の 1 件 ②ファイルは `[{"id":"main","title":"E"}]` ③ファイルは 2 件の配列（`__default__` と `n`） | 自・画 | 2.1・5 |
| S-05 | `{}` | Studio の「Edit」で title を「S」にして保存（title の欄が出るよう、`det.html` を置いておく）→ `PUT id=1&title=F` | ファイルは `{"title":"S","tel":""}`（`det.html` の tel の空欄も入る）。その後 `__default__ {title:F,tel:""}` の 1 件 | 自・画 | 2.3 |
| S-06 | `{}` → `PUT id=__default__&title=E` | 「Save to the file」→ `PUT id=1&title=F` | ファイルは `{"title":"E"}`。その後 `__default__ {title:F}` の 1 件 | 自・画 | 2.3 |
| S-07 | そろっているときとそろっていないときの削除。場合: ①`{"title":"旧"}` のまま ②`PUT title=E` を送ったあと | Studio の「Delete」→ `PUT title=x`。②は続けて「Use the file」 | どちらもレコードは 0 件、`PUT` は 400。①ファイルは `[]`。②ファイルは `{"title":"旧"}` のままで、「Use the file」で表示が「旧」に戻り、`PUT id=1&title=y` が 1 件を更新する | 自・画 | 5 |
| S-08 | `{"title":"旧","footer":{"owner":"古","year":2026},"tags":["a","b"]}` | Studio の「Edit」で title だけを「新」にして「Save」 | title は「新」（`det.html` に tel の欄があるので `tel:""` も加わる）。**`footer` と `tags` が、レコードでもファイルでも文字列に変わる**（変更前からの不具合で範囲外。docs が「Edit」を避けるよう案内する理由の確認）。レコードは `__default__` の 1 件 | 自・画 | 4・12-9 |
| S-09 | S-08 と同じ内容で新しく始める | docs のとおりファイルの title を「手」に書き換えて保存 → `/` を開く → `PUT id=1&title=P` | 再起動なしで表示が「手」。その後 title は P、`footer` は `{owner:"古",year:2026}`、`tags` は `["a","b"]` のまま（文字列にならない）。1 件 | 自・H | 3・4 |
| S-10 | `{"title":"旧","tel":"1"}` → `PUT id=1&tel=99`（フォームで直した内容がある） | docs のとおり、先に「Save to the file」→ ファイルの title だけを「手」に書き換えて保存 → `/` と Studio の画面を開く | 「Save to the file」のあとのファイルは `{"title":"旧","tel":"99"}`。書き換えたあと、表示は「手」、レコードは `__default__ {title:手,tel:99}` の 1 件で**フォームの 99 が残る**。画面は「Kept in step」 | 自・画 | 5 |
| S-11 | S-10 と同じ | 「Save to the file」を**押さずに**、ファイルの title を「手」に書き換える → 画面を開く → 「Use the file」 | 書き換えただけでは表示は「旧」のままで、「The file and the data disagree.」。「Use the file」のあとは `{title:手,tel:1}` で、**フォームの 99 は失われる**（先に押す案内が要ることの確認。#148 の動きのまま） | 自・画 | 5 |
| S-12 | 15.2 の公開のしかたで、`{"title":"旧"}` を公開し、公開先で `PUT id=1&title=公開先` | 手元のファイルを `{"title":"手"}` に書き換えて公開し直す → `/` を開く → 公開先でログインし、`PUT title=直した` を送る | 公開し直しても表示は「公開先」のまま、レコードは 1 件、ログに食い違いの警告。`PUT` のあと表示は「直した」 | 自・H | 4・5・10 |
| S-13 | S-10 と同じ始まり（ファイルは `{"title":"旧","tel":"1"}`、レコードの tel は 99） | 「Save to the file」を押す前に、もうファイルの title を「手」に書き換えてしまった場合の手順: 書き換えた内容（「手」）を控える → 「Save to the file」→ ファイルの title をもう一度「手」に書き換えて保存 | 押す前は「The file and the data disagree.」。押したあとのファイルは `{"title":"旧","tel":"99"}`（**先に書き換えた「手」は消える**ので、控えが要る）。もう一度書き換えると、レコードは `__default__ {title:手,tel:99}` の 1 件、画面は「Kept in step」 | 自・画 | 5 |
| S-14 | #148 の「書かなかった編集」との組み合わせ。`{"title":"旧"}` → Studio の「Create」で 2 件目を作り、その行を「Delete」（1 件に戻るが、ファイルに無い変更がある） | ファイルを `{"title":"手"}` に書き換える → `/` と画面を開く → `PUT id=1&title=E` → 「Use the file」→ Studio の「Edit」で title を「S」にして「Save」 | 書き換えても**自動では置き換わらず**、表示は「旧」、「The file and the data disagree.」。`PUT` のあとも `__default__` の 1 件。「Use the file」で表示が「手」。一度選んだあとは、「Edit」の内容がファイルにも書かれる（オブジェクトで `id` なし、title は S） | 自・画 | 5・docs |
| S-15 | #148 の「書かなかった編集」（パスワードの項目）との組み合わせ。`{"title":"旧"}`。`pw.html` に `<form method="POST" action="/_sys/data/site.json?_method=PUT"><input name="title"><input type="password" name="pin"></form>` | Studio の「Edit」で title を「S」にして「Save」→ ファイルを `{"title":"手"}` に書き換える → `/` を開く → `PUT id=1&title=E` → 「Save to the file」 | 「Edit」ではファイルは不変で、「The data has changes ...」。書き換えても表示は「S」のまま、「The file and the data disagree.」。`PUT` のあと `__default__` の 1 件で title は E。「Save to the file」で、ファイルは title が E の 1 件のオブジェクト（`[ ]` も `id` も無い） | 自・画 | 5・docs |

## 10. 同時の `PUT`

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| P-01 | `{"title":"旧"}` | `for i in 1 2 3 4 5 6 7 8; do curl ... -d "id=$i&f$i=v$i" ... & done; wait` で 8 件を同時に送る。10 回くり返す | 毎回、8 件とも 302 で、レコードは `__default__` の 1 件、title は「旧」。f1〜f8 の一部が無いことがある（**仕様どおり。欠けた数は合否に使わない**）。500 が出ない | 自・H | 11-21・12 |

## 11. 添付

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| A-01 | `{"title":"旧"}`。`up.html` に `<form method="POST" action="/_sys/data/site.json?_method=PUT" enctype="multipart/form-data"><input type="hidden" name="id"><input name="title"><input type="file" name="logo"></form>`。中身の違う小さな PNG を 2 つ（`one.png`・`two.png`） | `curl -F id=1 -F title=one -F logo=@one.png` → `-F id=2 -F title=two -F logo=@two.png` → `-F id=3 -F title=three`（ファイルなし） | すべて 302。レコードは `__default__` の 1 件で、title は three、`logo.name` は `two.png`。`_sys/uploads` に残るファイルは 1 つ分だけ（本体と、同じ名前の `.json`）。`logo.url` を開くと two.png の中身 | 自・H | 3・7 |
| A-02 | A-01 と同じ。`PUT` を拒否される送り方で送る | `-F 'id=1' -F title=x -F logo=@大きさが上限（既定 5MB）を超える画像` | 400。レコードは変わらず、`_sys/uploads` に新しいファイルが残らない | 自・H | 3 |

## 12. 認証（本番モード）

前提: 本番モードで起動し、未ログイン。`data-t-access="public"` のフォームの項目は、`/det.html` を開いて `data-t-ts` の値を取り、**2 秒以上待ってから**、その値と一緒に送る。1 分に 5 回までなので、項目ごとにサーバーを起動し直す。

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| K-01 | `{"title":"旧"}`。`det.html` のフォームは公開していない | 未ログインで `PUT title=x`、`PUT id=1&title=x`、`PUT id=__default__&title=x` を JSON で送る。次に `/_sys/auth/login` へ `password=password-1234` を送り、その Cookie を付けて `PUT id=1&title=E` | 未ログインは 3 つとも 401 で、何も変わらない。ログイン後は 302 で `__default__ {title:E}` の 1 件 | 自・H | 7 |
| K-02 | `{"id":"s3cret","title":"HIMITSU-TITLE","tel":"HIMITSU-TEL"}`。`det.html` のフォームに `data-t-access="public"` を付ける | 未ログインで `/det.html?id=zz` を開く → `id=zz&title=HACK` を送る → `id=` を送らずに `title=HACK2` を送る | **読めない**: 応答の HTML のどこにも（埋め込みのデータも含めて）「HIMITSU-TITLE」「HIMITSU-TEL」「s3cret」が出ない。**書けない**: 1 つ目は 302 で `zz` が別にでき、2 つ目は 400。`s3cret {title:HIMITSU-TITLE,tel:HIMITSU-TEL}` は変わらない | 自・H | 2.2・7 |
| K-03 | `{"title":"S"}`。フォームは K-02 と同じく公開 | 未ログインで `id=zz&title=T` を送る | 302。`__default__ {title:T}` の 1 件（公開したフォームなので仕様どおり。公開していない K-01 では書けない） | 自・H | 7 |
| K-04 | K-03 と同じ | 未ログインで `POST title=x` と `DELETE ?id=__default__` を送る。`data-t-ts` を付けずに `PUT id=1&title=x` を送る | `POST` と `DELETE` は拒否（401 か、ページへ `?error=`）。`data-t-ts` なしも拒否。どれも何も変わらない | 自・H | 7 |

### 12.1 公開フォームから `__default__` を作らせない

誰でも送れるフォームで、`id=__default__` を先に送られて 1 件だけのデータに変えられ、あとの人の内容が上書きされたり読まれたりしないことを確かめる。

前提: 特に書かない限り本番モード・未ログイン。`index.html` は置かず、次の `det.html` だけを置く。回数の制限にかからないよう `_sys/settings.json` を `{"version":1,"publicPerMinute":1000}` にする。`data-t-ts` は `/det.html` から取り、2 秒以上待って、JSON や添付を含むすべての送信に付ける（表では省く）。「断られる」は、400「ID の値が正しくありません。」で、レコードが増えも変わりもしないこと。

```html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
<link data-t-source="site" href="_sys/data/site.json?id={?id}&_limit=1"></head>
<body><h1>[{site.title}]</h1>
<form method="POST" action="/_sys/data/site.json?_method=PUT" data-t-access="public"><input name="id"><input name="title"><input name="tel"></form>
<form method="POST" action="/_sys/data/site.json" data-t-access="public"><input name="id"><input name="title"><input name="tel"></form>
</body></html>
```

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| K-05 | 場合: ①ファイルなし ②`{}` ③はじめから壊れた `{"a` ④`[]` | `PUT id=__default__&title=evil` → `POST id=__default__&title=evil` → `PUT id=alice&title=A&tel=HIMITSU` → `PUT id=bob&title=B` → `/det.html`・`?id=zz`・`?id=__default__` を開く | 1 つ目と 2 つ目は断られる（**②の `POST` だけは、空の `__default__` があるので 409**）。そのあとの 2 つは 302 で、`alice {title:A,tel:HIMITSU}` と `bob {title:B}` が別々に残る（②は空の `__default__` も残る）。どのページの応答にも「HIMITSU」が出ない | 自・H | 2.4・11-22 |
| K-06 | ファイルなし。確認画面用に、`data-t-confirm="/c.html"` を付けた公開の `POST` フォームと、`c.html` を足す | 場合ごとに送る: ①`PUT ?id=__default__ title=e` ②`PUT ?id=__default__ id=x&title=e` ③`PUT ?id= id=__default__&title=e` ④`PUT(JSON) {"id":"__default__","title":"e"}` ⑤`PUT(JSON) {"id":"__default__"}` ⑥`POST(JSON) {"id":"__default__","title":"e"}` ⑦`POST id=__default__&title=e&data-t-confirm=/c.html` ⑧本物の `PUT` メソッド（`curl -X PUT`）で `id=__default__&title=e` ⑨`PUT id=%5F%5Fdefault%5F%5F&title=e` ⑩`PUT id=a&id=__default__&title=e` ⑪`PUT id[]=__default__&title=e` ⑫`PUT id[a]=__default__&title=e`（⑨〜⑫は `curl -d` で文字列のまま送り、`data-t-ts` の値だけ URL エンコードする） | すべて断られ、レコードは 0 件。⑦は確認画面へ進まない | 自・H | 2.4・11-22 |
| K-07 | ファイルなし | ①`PUT ?id=x id=__default__&title=e` ②`POST ?id=__default__ title=auto`（本文に id なし） ③`PUT id=__DEFAULT__&title=e` ④`PUT id=%20__default__&title=e` | すべて 302（断らない）。①のレコードの id は `x`（id 列で見る。value の中に `"id":"__default__"` が残るのは仕様どおり）、②は自動で付いた id、③は `__DEFAULT__`、④は先頭に空白の付いた ` __default__` で、id 列が `__default__` のレコードはできない | 自・H | 2.4・11-23 |
| K-08 | ファイルなし。A-01 の `up.html` のフォームと、`?_method=PUT` の無い同じフォームを、`data-t-access="public"` を付けて置く | `one.png` を付けて `id=__default__` を、`PUT` と `POST` で送る | どちらも断られる。`_sys/uploads` にファイルが残らない | 自・H | 2.4・11-22 |
| K-09 | `{"title":"旧"}`。公開の `<form method="POST" action="/_sys/data/site.json?_method=DELETE&id=1" data-t-access="public">` を足す | `DELETE ?id=__default__` → `PUT id=__default__&title=evil` → `PUT id=alice&title=A` | 302 で 0 件 → 断られる → 302 で `alice` の 1 件だけ | 自・H | 2.4・11-24 |
| K-10 | 中身のある `__default__`。場合: ①`{"title":"旧"}` ②`{"title":"旧"}` に `POST id=x&title=X` で 2 件 ③`[{"id":"__default__","title":"旧"},{"id":"m","title":"M"}]` | `PUT id=__default__&title=新` | すべて 302 で `__default__` の title が「新」になり、ほかのレコードは変わらない（公開したフォームでの更新は今までどおり） | 自・H | 2.4・11-23 |
| K-11 | 場合: ファイルなし、`{}`。**管理者としてログイン**し、同じ公開フォームの形で送る | `PUT id=__default__&title=E` → `PUT id=1&title=F` → `DELETE ?id=__default__` → `POST id=__default__&title=P` | すべて 302。`PUT` のあとは `__default__ {title:F}` の 1 件、最後は `__default__ {title:P}` の 1 件（管理者は影響を受けない） | 自・H | 2.4・11-23 |
| K-12 | 開発モード、ファイルなし。場合: ①上の `det.html`（公開） ②2.3 の `det.html`（公開していない） | `PUT id=__default__&title=e` | ①開発モードでも断られる ②302 で保存され、サーバーのログに、本番なら拒否される旨の警告が出る | 自・H | 2.4・11-23 |
| K-13 | `{}` から始めた公開フォーム。`det.html` の代わりに `index.html` を置く: 2.3 の `index.html` の `<body>` に `<form data-t-scope="site" method="POST" action="/_sys/data/site.json?_method=PUT" data-t-access="public"><p data-t-if="_sys.query.error">{_sys.query.error}</p><input type="hidden" name="id"><input name="title"><button>保存</button></form>` を足す | `/` を開き、title に「入力」と入れ、2 秒以上待って「保存」→ ファイルを `{ "title": "" }` に直す → `/` を開き直し、同じように保存 | 1 回目の隠し欄は `__default__`。元のページに「ID の値が正しくありません。」が出て、欄に「入力」が残り、保存されない（docs に書いてある制限）。直したあとは保存でき、表示が「入力」、`__default__` の 1 件 | 自・画 | 2.3・2.4・8-6・11-24 |
| K-14 | 公開フォームに `title` の `required` を付ける（`det.html` の 2 つのフォームの両方）。ファイルなし | `PUT id=__default__&title=` | 400 で、文は「titleは必須です。」（検証エラーが先に出る）。レコードは 0 件 | 自・H | 追記 |
| K-15 | 外部 DB に振り分けた `site`（C-03 の作り方） | `PUT id=__default__&title=evil`、`POST id=__default__&title=evil` | どちらも断られる。外部 DB の側にも保存されない | 自 | 2.4 |
| K-16 | 残る制限（仕様どおり。そうなることの確認）。①`{"n":1}` で、公開の `PUT` フォームが必須でない `<input type="number" name="n">` だけ ②`{}` を集めるデータに使い、**管理者が** `PUT id=__default__&title=管理` ③以前の版（M-01 の方法）で、ファイルなしのまま公開の `PUT id=__default__&title=evil` を受けた data.db | ①未ログインで `n=` → `id=__default__&n=3`、次に管理者で `id=__default__&n=3` ②③未ログインで `id=alice&title=A` | ①302 で項目が無くなる → 断られる → 管理者は 302 で戻る ②③302 で、`__default__` が alice の内容で上書きされ、1 件のまま（②は docs の「`[]` にする」、③は CHANGELOG の「更新の前に確かめて消す」で避ける） | 自・H | 12 |

## 13. SSR・ローカルモード・静的な書き出し

`list.html`（`<link data-t-source="site" href="_sys/data/site.json">` と `<ul><li data-t-list="site">{site.title}</li></ul><b>{site.id}</b>`）を足す。SSR は開発モードの HTTP、ローカルは `bootLocal`、書き出しは CLI の出力の HTML を見る。

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| R-01 | `{"title":"旧"}` | `/index.html`、`/det.html`、`/det.html?id=zz` を SSR とローカルで開く。書き出した `index.html` と `det.html` を見る | すべて `[旧]`。`det.html` に「見つかりません」が無い（書き出しの `det.html` に 1 件の中身が入るのは仕様どおり） | 自 | 6.1・6.2 |
| R-02 | 場合: `[{"id":"main","title":"旧"}]`、`{"id":"main","title":"旧"}`、`{}` | `/det.html`（id なし）を SSR で開き、書き出した `det.html` を見る | すべて `[]` で「見つかりません」が出る | 自 | 6.2 |
| R-03 | 既知の差（残る制限）。場合: ①`{"id":"main","title":"旧"}` で `/det.html?id=zz` ②`{"title":"旧"}` で条件が `?title=zz` のページ ③`{"title":"旧"}` で `list.html` | SSR とローカルで開く | ①SSR は「見つかりません」、ローカルは `[旧]` ②SSR は空、ローカルは `[旧]` ③`{site.id}` は、SSR では `__default__`、ローカルでは空。`data-t-list="site"` の行数も違う（SSR は 1 行、ローカルは 0 行）。`engine.cjs` を変えないので、どれも `21afa7d` と同じ | 自 | 2.2・6.1 |

## 14. Studio の画面操作

`index.html` は D-01 のページを使い（title・tel の欄が出る）、`{ "title": "旧", "tel": "1" }` から、U-01 から順に**同じプロジェクトで続けて**行う。開発モードのサーバーも同じプロジェクトで動かしておく。

| ID | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|
| U-01 | 画面を開く → 「Edit」→ title を「編集」にして「Save」 | 開いたとき、行は id `__default__` の 1 つで、「Kept in step」。保存後は行が「編集」、サイトの表示も「編集」、ファイルはオブジェクトで `id` が無い | 画 | 5 |
| U-02 | 「Create Record」の title に「二件目」を入れて「Create」 | 行が 2 つ。サイトの表示は**空（残る制限）**。ファイルは不変。「Save to the file」と「Use the file」のボタンと、次の文がそのまま出る: `Edits here are saved to the data only, because the file holds one record and the data now has more than one. "Save to the file" writes them all as a list, and edits are saved to the file again. If there should be only one record (site settings, for example), then open the file and leave only the record you need, without [ ] and without its id. If you already did, press "Use the file".` | 画 | 5.1・12・追記 2 |
| U-03 | 「二件目」の行の「Delete」→「Save to the file」 | 行が 1 つに戻り、サイトの表示は「編集」。保存後は「Kept in step」、ファイルは `{"title":"編集","tel":"1"}` | 画 | 4・5 |
| U-04 | サイトの `/index.html` のフォームで tel を「99」にして「保存」→ Studio の画面を開き直す →「Use the file」 | 保存後は `__default__` の 1 行のまま tel が 99、「The data has changes ...」と「Use the file」「Save to the file」が出る。「Use the file」で tel が 1 に戻り、「Kept in step」 | 画 | 5 |
| U-05 | 「Scaffold」を押す → サイトの `/site/edit.html?id=__default__` で title を「雛形」にして「Save」 | 「Scaffold created for site.」と出て、`site/index.html` と `site/edit.html` ができる。フォームには今の値が入っていて、保存後は `/site/index.html` に 1 行、title は「雛形」 | 画 | 7 |
| U-06 | 「Use the file」を押してから「Delete」 | 行が無くなり（「No records.」）、ファイルは `[]` | 画 | 5 |

## 15. 2 件に分かれたデータの直し方

`docs/ja/data-api.md`「2 件に分かれたデータの直し方」の手順（手元 1〜7、公開済み 1〜14）を、書いてある順に、書いてある操作だけで行う。「手順 n」はその節の番号。`index.html` は D-01 のページ。「ファイルを 1 件に直す」は、手順 4・5 のとおり、残す内容だけを `[ ]` も `id` も無い `{ "title": "..." }` の形で保存すること。直ったことの確認（以下「直った」）: 表示が残した内容、レコードが 1 件、`PUT title=三` と `PUT id=9&title=四` がどちらも 302、そのあともレコードが 1 件で表示が「四」。

### 15.1 手元のプロジェクト（Studio と開発モード）

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| M-01 | 以前の版で分かれたデータ: `git -C $R archive 21afa7d engine \| tar -x -C $W/old`（先に `mkdir $W/old` と `ln -s $R/node_modules $W/old/node_modules`）で出した版を `{"title":"旧"}` で起動し、`PUT id=1&title=編集` を送って止める | 新しい版で起動して `/` を開き、もう一度再起動する | レコードは 2 件のまま、表示は空、ファイルは不変（**自動では直さない**）。Studio の画面に 2 行と「Save to the file」が出る | 自・H・画 | 4 |
| M-02 | M-01 のデータ | 手順 1〜7: 「Save to the file」→ ファイルを `{"title":"編集"}` の 1 件に直す → 画面を開き直す | 「Save to the file」のあとのファイルは 2 件の全項目が入った配列で、「Kept in step」。直して開き直すと「Use the file」は出ず、「Records」は `__default__` の 1 件だけ。直った | 画 | 4 |
| M-03 | 残す方を `1`（④は追加した方）にする。場合: ①`{"title":"旧"}` を分ける（2.4） ②`{}` → `PUT id=1&title=編集` ③`{"id":"main","title":"旧"}` → `PUT id=1&title=編集` ④`{"title":"旧"}` → Studio の「Create」で「編集」 | 手順 1〜7。ファイルは `{"title":"編集"}` に直す（Create で入った空の項目は残してよい） | どの場合も、直して開き直すと「Records」は `__default__` の 1 件だけで、直った（残した方の `id` は関係しない） | 画 | 4 |
| M-04 | 分かれている間にファイルを書き換えた場合。①`{"title":"旧"}` を分ける ②`{"id":"main","title":"旧"}` → `PUT id=1&title=編集`。どちらもそのあとファイルを `{"title":"手"}` に書き換える | 手順 1〜7: 「手」を控える → 「Save to the file」→ ファイルを `{"title":"手"}` に直す → 画面を開き直す | 始めは「The file and the data disagree.」。「Save to the file」でファイルは 2 件の配列になり、**「手」は消える**（手順 2 の控えが要る）。直したあとは「Records」は `__default__` の 1 件だけ。直った（残した内容は「手」） | 画 | 4 |
| M-05 | `{"title":"旧"}` を分ける | 手順 6・7 だけ: 「Use the file」を押す（ファイルの内容に戻すだけのとき） | 「Records」は `__default__` の 1 件だけ。押した時点でファイルは不変。直った（表示は「旧」になってから確かめる） | 画 | 4 |
| M-11 | ファイルなし。`POST id=__default__&title=旧` → `POST id=1&title=編集` で 2 件にする。場合: ①「旧」を残す ②「編集」を残す | 手順 1 → 3〜5 の代わりに、「Records」を見てファイルを作る（①`{"title":"旧"}` ②`{"title":"編集"}`）→ 手順 6・7 | ファイルを作る前は「Save to the file」も「Use the file」も出ない。作って開き直すと「The file and the data disagree.」と「Use the file」が出る。押すと「Records」は `__default__` の 1 件だけ。どちらも直った | 自・画 | 4 |
| M-12 | ファイルなし。`POST id=x&title=A` → `POST id=y&title=B`（どちらも `__default__` でない） | M-11 と同じ手順で、ファイルを `{"title":"A"}` で作る | M-11 と同じ。レコードは `__default__ {title:A}` の 1 件。直った（表示は「A」になってから確かめる） | 自・画 | 4 |
| M-17 | #148 の前の版からの移行。版 0.2.0（コミット `8be226a`）を M-01 と同じ方法（フォルダは `$W/old020`）で出し、`{"title":"旧"}` で起動して場合ごとに送り、止める: ①`PUT id=1&title=編集` ②何も送らず `/` を開くだけ ③`PUT id=__default__&title=変更` | 新しい版で起動して `/` を開き、もう一度再起動する。②③は続けて `PUT id=1&title=E` | ①自動では直らない: 2 件のまま、表示は空、ファイルは不変。Studio は「The file and the data disagree.」 ②表示は「旧」。`PUT` のあと `__default__ {title:E}` の 1 件 ③更新後も表示は「変更」（ファイルの「旧」に戻らない）。Studio は「The file and the data disagree.」。`PUT` のあと `__default__ {title:E}` の 1 件。どれもファイルは不変 | 自・H・画 | 2.1・4 |
| M-18 | 残したい内容が両方のレコードにある場合。①`{"title":"旧","tel":"1"}` ②ファイルなしで `POST id=__default__&title=旧&tel=1`。どちらも `POST id=1&title=編集&memo=5` で 2 件にする | ①手順 1〜7。手順 4 で、もう一方にだけある項目をファイルの中で写し、`{"title":"編集","tel":"1","memo":"5"}` に直す ②同じ内容のファイルを、「Records」を見て作り、手順 6・7 | ①「Save to the file」のあとのファイルに、2 件の `title`・`tel`・`memo` がすべてある ②「Records」に 2 件の `title`・`tel`・`memo` がすべて出る。どちらも、レコードは `__default__ {title:編集,tel:1,memo:5}` の 1 件。直った | 自・画 | 4 |
| M-19 | 入れ子・一覧・数値がある場合。①ファイルが `{"title":"旧","footer":{"owner":"古","year":2026},"tags":["a","b"]}` ②ファイルなしで `POST id=__default__&title=旧`。どちらも `POST(JSON) {"id":"1","title":"編集","footer":{"owner":"新","year":2027,"open":true},"tags":["c"],"memo":"x"}` で 2 件にする | ①手順 1〜7 で `1` の内容だけを残す ②「Records」を見て同じ内容のファイルを作り、手順 6・7 | ①「Save to the file」のあとのファイルに、`1` の全項目が型のまま入っている ②「Records」に `footer`・`tags`・`memo` の内容が出る。どちらも、レコードは `__default__` の 1 件で、残した内容と同じ（2027 は数値、`true` は真偽値、`tags` は配列）。直った | 自・画 | 4 |
| M-23 | 分かれた 2 件を、もうファイルに書いてしまっている場合。`{"title":"旧"}` を分けて「Save to the file」を押してある | 手順 1 → ボタンが無いので 3 をとばし、4・5 でファイルを `{"title":"編集"}` に直す → 手順 6・7 | 始めは「Kept in step」で、「Save to the file」も「Use the file」も出ない。直して開き直すと、ボタンを押さなくても「Records」が `__default__ {title:編集}` の 1 件。直った | 自・画 | 4 |
| M-24 | **壊れたファイル・消し忘れの確かめ方**。`{"title":"旧"}` を分けて「Save to the file」を押してある | 手順 5 で次のように書いてしまい、手順 6・7 を行う（順に続けて行う）: ①`{ "title": "編集", }`（余分な `,`） ②`[{"id":"1","title":"編集"}]`（`[ ]` と `id` が残る） ③`[{"title":"編集"}]`（`[ ]` だけ残る）。最後に手順 5 からやり直し、`{"title":"編集"}` と書く | ①〜③とも、**画面は「Kept in step」でボタンも出ず、それでは直っていないことが分からない**。「Records」では分かる: ①2 件のまま（何も失われていない） ②`1` の 1 件 ③`__default__` でない `id` の 1 件。どれも `PUT title=x` は 400。やり直すと「Records」は `__default__` の 1 件だけになり、直った | 自・画 | 4・5.1 |
| M-25 | **Studio の文に従って直す**。`{"title":"旧"}` を分け、docs を見ずに、画面の文（U-02）だけに従う | ①1 件にしたい場合: 「Save to the file」→ ファイルを開き、`1` のレコードだけを `[ ]` と `id` なしで残して保存 → 画面を開き直す ②一覧にしたい場合: 「Save to the file」を押し、`1` の行を「Edit」で「編集2」にして「Save」 ③「Save to the file」を押さずに、ファイルを `{"title":"編集"}` に直してしまった場合: 画面を開き直し、文の最後のとおり「Use the file」 | ①「Records」は `__default__` の 1 件だけ。直った ②「Kept in step」。ファイルは 2 件の配列で、「編集2」がファイルにも書かれる（文のとおり、編集がまたファイルに保存される） ③開き直すと「The file and the data disagree.」で、U-02 の文と「Use the file」が出る。押すと「Records」は `__default__` の 1 件だけ。直った | 自・画 | 5.1・追記 2 |
| M-28 | **パスワードの項目がある場合**。サイトに、`title` と `<input type="password" name="pin">` の欄がある `PUT` のフォームのページ `pw.html` を置く。`{"title":"旧"}` → `POST id=1&title=編集&pin=himitsu-1` で 2 件にする | 手順 1〜7。手順 5 で `pin` の行も消し、`{"title":"編集"}` に直す → `pw.html` で title に「編集」、pin に `himitsu-2` を入れて保存 → Studio の画面を開き直し、「Save to the file」も「Use the file」も押さない | 手順 3 のあと、ファイルに `himitsu-1` が**平文で入る**（注意が要ることの確認）。手順 7 で「Records」は `__default__` の 1 件だけ、`pin` は**データからも消えている**。入れ直すと、データの `pin` は `himitsu-2`、**ファイルは `{"title":"編集"}` のまま**。画面に「Save to the file」と「Use the file」が出るが、押さないまま直った（そのあともデータに `pin` が残り、ファイルに `himitsu` の文字は無い） | 自・画 | 4 |
| M-29 | M-28 の、2 件に分かれた直後（何も押す前）。比べるため、`pw.html` の無い同じデータも見る | Studio の画面を開く → 「Save to the file」を押し、もう一度見る | `pw.html` があるときは `Edits here are saved to the data only, because this entity has a password field: passwords are never written to the file.` が出て、U-02 の文（`because the file holds one record ...`）は**出ない**。押したあとも同じ文が出る。`pw.html` が無いときは、押す前に U-02 の文が出る | 自・画 | 追記 2 |
| M-34 | M-28 で、pin に `himitsu-2` を入れ直したところまで | 注意に反して「Use the file」を押す | データの `pin` が**消える**（`__default__ {title:編集}` の 1 件。押さない案内が要ることの確認）。ファイルは `{"title":"編集"}` のまま。直った | 自・画 | 4 |

### 15.2 公開済みのサイト（本番モード）

SSH の公開はサーバーが要るので、公開を次のように置きかえる（公開先のデータは `BRACIFY_DATA_DIR` に分けて置き、公開し直しても残る）。

1. 手元の `$D` に、Studio の「Scaffold」で `site/index.html` と `site/edit.html` を作り、`<head>` に `<meta name="bracify-access" content="admin">` を、`index.html` の `<body>` のすぐ下に `<pre>{site | json}</pre>` を書く（手順 3〜5）。下の項目は、断りがなければここまで済ませてある。
2. 公開（手順 6 と、手順 9・14 の公開し直し）: `$W/app` を空にし、`$D` のうち `_sys/data.db` を除くファイルを写す。`BRACIFY_DATA_DIR=$W/data` を付けて、`$W/app` を本番モードで起動し直す。
3. 公開先の 2 件は、公開先のデータに対して開発モード（`BRACIFY_DATA_DIR=$W/data`、`--dev`）で「前提」の送信をして作り、止めてから本番モードで起動する。

公開先の操作は、ブラウザで雛形の画面だけを使う（フォームの `action` と隠し欄を書き換えない）。ログイン画面のファイルは置かず、Bracify の用意した画面を使う。`PUT` の確認は、ログインした Cookie を付けて送る。

| ID | 前提 | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| M-06 | 公開先を分ける。場合: ①`{"title":"旧"}` → `POST id=1&title=編集` ②`{"id":"main","title":"旧"}` → `PUT id=1&title=編集` ③`{}` → `PUT id=1&title=編集` ④①のあと `DELETE ?id=__default__` | 手順 7〜13: ログインしていないブラウザーで `/site/index.html` を開いてログイン → `/site/edit.html?id=__default__` の title に「残す」を入れて「Save」→ `index.html` の表示を確かめる → 「Edit」のリンク先が `?id=__default__` でない行をすべて「Delete」。①は続けて手順 14（`<pre>` の行だけを消して公開し直す） | 未ログインではログイン画面になり、ログインすると同じ `index.html` に戻って、レコードの全項目が `id` と一緒に JSON で出る（④は `1` の 1 件だけ）。edit.html のフォームは①が「旧」、②〜④は空で、隠し欄の id は `__default__`。「Save」のあと、`"id": "__default__"` の方が「残す」になる。「Delete」は確認なしで消える。最後の表示は `"id": "__default__"` の 1 件だけで、どの場合も直った（残した内容は「残す」）。②は、公開先のファイルに `id` が書いてあるままで直る。①は手順 14 のあと、JSON の表示が無くなる | 自・画 | 4 |
| M-07 | **配列のファイルを公開していた場合**。手元と公開先のファイルが `[{"id":"__default__","title":"旧"},{"id":"1","title":"編集"}]`、公開先の data.db も同じ 2 件で、公開先で `PUT id=1&title=編集2` を受けている | 手順 2（ファイルの確認）を**とばして** 7〜13 だけを行う（残す内容は「残す」） | 1 件になり、サイトの表示も「残す」。しかし `PUT title=三` は 400、`PUT id=9&title=四` で**また 2 件に分かれる**（手順 2 が要ることの確認。`id=9` のレコードは雛形の画面で消しておく） | 自・画 | 4・11-18 |
| M-08 | M-07 の続き | 手順 2: 手元の Studio で手元の手順 1〜7 を行い、ファイルを `{"title":"旧"}` に直す（M-23 と同じく、ボタンは出ない）→ 公開し直す → 手順 7〜13 | 手元は「Records」は `__default__` の 1 件だけ。公開先は、公開し直しただけではデータが置き換わらず「残す」のまま（ログに食い違いの警告）。手順 7〜13 のあと直った | 自・画 | 4・11-18 |
| M-09 | 配列のファイルを公開しているが、`__default__` は無い場合。ファイルは `[{"id":"main","title":"旧"}]`、公開先に `PUT id=1&title=編集` | 手順 2（手元のファイルを `{"title":"旧"}` に直す）→ 公開し直す → 手順 7〜13（`main` と `1` の行を消す） | 手元の「Records」は `main` から `__default__` の 1 件に変わる。手順 10 のフォームは空で始まる。公開先は直った | 自・画 | 4・11-18 |
| M-10 | M-06 の①の公開先（直す前） | 未ログインで、`PUT id=__default__&title=x` と `DELETE ?id=1` を送る | どちらも 401（またはログインの案内へ移動）。2 件のまま変わらない | 自・H | 4・7 |
| M-13 | 入れ子の項目を失わない。ファイルは `{"title":"旧","footer":{"owner":"古","year":2026},"tags":["a","b"]}`、公開先に `POST(JSON) {"id":"1","title":"編集","footer":{"owner":"新","year":2027},"tags":["c"]}`。場合: ①2 件のまま ②さらに `DELETE ?id=__default__`。`1` の `tags` は要らないものとする（要る場合は M-21） | 手順 7・8 で `1` の内容を控える → 手順 9: `edit.html` の `?_method=PUT` のフォームに `<label>管理者 <input name="footer.owner"></label>` と `<label>年 <input name="footer.year" type="number"></label>` を足して公開し直す → 手順 10〜13（公開先の 2 件は、欄を足す前に作っておく） | 手順 7 の表示に `1` の `footer` と `tags` が出る。手順 11 で `__default__` の `footer` が `{"owner":"新","year":2027}`（year は数値。文字列にならない）。直った。**`tags` は写せない**: ①は `__default__` にあった `["a","b"]` のまま、②は無い（docs の手順 8 の案内のとおり） | 自・画 | 4 |
| M-14 | M-13 と同じ①②。`edit.html` に欄を足さない | 手順 9 をとばして、7・8・10・11 を行う。最後に、確かめずに 12 も行う | Scaffold のフォームに `footer`・`tags` の欄が無い。**消す前に、手順 11 の JSON の表示で分かる**: `__default__` の方は、①`footer` が古い `{"owner":"古","year":2026}` のまま、②`footer` も `tags` も無い。12 も行うと、`1` の `footer` は失われる（9 と 11 が要ることの確認） | 自・画 | 4 |
| M-15 | 手元に同じ名前のページがある（手順 3 から始める）。場合: ①`site/index.html` だけ ②`site/edit.html` だけ（中身は `mine`） ③以前に Scaffold で作った 2 ページ（`<meta>` も `<pre>` も無い）がある | ①②Studio で「Scaffold」→ そのファイルを `site/<もとの名前>-old.html` に変える → もう一度「Scaffold」 ③作り直さず、その 2 ページに手順 4・5 を行い、M-06 の①を手順 6〜13 で直す | ①②1 回目は「File already exists: site/index.html」（または `site/edit.html`）と出て、もう片方のページも作られず、元のファイルは `mine` のまま。2 回目は両方できる ③直った | 自・画 | 4 |
| M-16 | ファイルの項目。A-01 の `up.html` を置いて「Scaffold」を押し、手順 4・5 を行う。公開先の `1` に、ログインして `POST` で `one.png` を付ける（`-F id=1 -F title=編集 -F logo=@one.png`。`__default__` にはファイルなし） | 手順 7〜13。手順 10 で title を入れ、`logo` に `one.png` を選び直して「Save」 | 手順 7 の表示に `1` の `logo` が出る。手順 11 で `__default__` にも `logo` があり、`name` は `one.png`。`1` を消したあとも `logo.url` が開ける。`_sys/uploads`（公開先は `$W/data` の中）に残るのは 1 つ分だけ。直った | 画 | 4 |
| M-20 | 入れ子の数値とオン・オフ。ファイルは `{"title":"旧"}`、公開先に `POST(JSON) {"id":"1","title":"編集","footer":{"owner":"新","year":2027,"open":true,"ad":false}}`。場合: 手順 9 で足す欄に、①`footer.year` は `type="number"`、`footer.open` と `footer.ad` は `type="checkbox"` を付ける ②4 つとも `type` を付けない | 手順 7〜13。手順 7 の表示を見て、4 つの値を手順 10 のフォームに入れる（②は `true`・`false` の文字を入れる） | 手順 7 では `2027`・`true`・`false` が引用符なしで出る（数値・オン・オフだと分かる）。手順 11 の `__default__` の `footer` は、①`1` と同じ（数値と真偽値のまま）。直った ②`"2027"`・`"true"`・`"false"` と引用符が付く（文字列になる。型を付ける案内が要ることの確認） | 自・画 | 4 |
| M-21 | フォームで写せない一覧の項目が要る場合。M-13 の①で、`1` の `tags` が要る | 手順 7・8 まで行い、docs のとおりここでやめる | 手順 7 の表示に `1` の `tags`（`c` の 1 件）が出る。レコードは 2 件のまま、`1` の全項目が残る。サイトの表示は空のまま（docs に書いてある制限） | 自・画 | 4 |
| M-22 | **手順 1〜14 を続けて行う**。手元のファイルは `[{"id":"__default__","title":"旧"},{"id":"1","title":"編集"}]`、自作の `site/index.html`（中身は `mine`）がある。公開先の `1` は、この配列のファイルを公開したあと、`PUT(JSON) ?id=1 {"title":"編集","footer":{"owner":"新","year":2027,"open":false},"memo":"公開先だけ"}` で作る（`1` はもうあるので `POST` は 409）。雛形はまだ作らず、公開の起動に `BRACIFY_ADMIN_PASSWORD` を付けない | 1 パスワードを Studio の「Settings」で設定 → 2 手元のファイルを `{"title":"編集"}` に直す → 3 `site/index-old.html` に変えて Scaffold → 4〜13（`footer.*` と `memo` の欄を足す）→ 14 `<pre>` を Scaffold の 2 ページごと消し、`index-old.html` を `index.html` に戻して公開し直す | Settings のパスワードでログインできる。13 で直った（`footer` と `memo` も `1` と同じ）。14 のあと、`/site/index.html` は `mine`、`/site/edit.html` は 404 で、JSON の表示は残らない。サイトの表示とレコード 1 件は変わらない（公開し直してもデータは変わらない） | 自・画 | 4 |
| M-26 | **公開先にだけある項目**。手元のファイルは `{"title":"旧"}` で、`memo` も `footer` も手元のどこにも無い。公開先に `POST(JSON) {"id":"1","title":"編集","footer":{"owner":"新"},"memo":"公開先だけ"}`。場合: ①2 件のまま ②さらに `DELETE ?id=__default__` | 手順 7〜13（手順 9 で `footer.owner` と `memo` の欄を足す） | Scaffold の一覧の表・フォームと手元のファイルには `footer` も `memo` も出ないが、**手順 7 の JSON の表示には両方出る**。手順 11 で `__default__` にも両方入り、最後のレコードは `__default__ {title:編集,tel:"",footer:{owner:新},memo:公開先だけ}` の 1 件（失われない）。直った | 自・画 | 4 |
| M-27 | M-26 の①の公開先（直す前） | 未ログインで `/site/index.html`、`/site/index.html?id=1`、`/site/edit.html?id=1` を開く。次にログインして `/site/index.html` を開く | 未ログインでは 3 つとも 401 のログイン画面で、**応答の本文（HTML のソース）に「公開先だけ」も「編集」も無い**。ログインすると表示される | 自・H・画 | 4・7 |
| M-30 | **手順 4 を忘れた場合**。M-26 の①の公開先で、`1` に `"pin":"himitsu-1"` もある。2 ページに `<meta name="bracify-access" ...>` を書かずに（`<pre>` は書いて）公開する | ログインしていないブラウザーで `/site/index.html` を開く → 2 ページに `<meta>` を書いて公開し直す → もう一度、ログインしていないブラウザーで開き、ログインする | `<meta>` が無いと、ログインを求められず 200 で、**「公開先だけ」も `himitsu-1` も誰にでも見える**（手順 4 の案内と、7 の確かめ方が要ることの確認）。公開し直すとログイン画面になり、応答の本文に内容が無い。ログイン後の表示には `pin` の値も出る（手順 7 の注意のとおり） | 自・H・画 | 4・7 |
| M-31 | **公開済みのサイトのパスワードの項目（通知なし）**。M-28 の `pw.html` を置いて「Scaffold」を押し、手順 4・5 を行う。公開先は `{"title":"旧"}` に `POST id=1&title=編集&pin=himitsu-1`、`PUT id=__default__&pin=himitsu-0` で作る | 手順 7〜13。手順 10 で title に「編集」、pin に、控えた `himitsu-1` を入れて「Save」 | Scaffold の `edit.html` に `type="password"` の pin の欄がある。手順 7 の表示に 2 件の `pin` の値が出る。手順 11 で `__default__` の `pin` が `himitsu-1`。`1` を消したあとも、data.db の `__default__` は `pin` が `himitsu-1`。直った | 自・画 | 4 |
| M-32 | **通知を付けたフォームのパスワード**。M-28 の `pw.html`（`form` に `data-t-notify` を付ける） を置いて「Scaffold」を押し、手順 4・5 を行う。公開先は `{"title":"旧"}` に `POST id=1&title=編集&pin=himitsu-1`、`PUT id=__default__&pin=himitsu-0` で作る | 手順 7〜11 を、手順 10 の pin を①空のまま ②`himitsu-1` を入れて、の順に 2 回行う → 手順 12・13 | 手順 7 でも 11 でも、`pin` は表示にも応答の本文にも**出ない**（ほかの項目は出る）。手順 10 のフォームの pin の欄は空。①data.db の `__default__` の `pin` は空文字になり、`himitsu-0` が**消える**（必ず入れ直す案内が要ることの確認） ②data.db の `pin` は `himitsu-1`。直ったあとも残る | 自・画 | 4 |
| M-33 | **改行のある文**。サイトに、`title` と `<textarea name="bio">` の欄がある `PUT` のフォームのページを置いて「Scaffold」を押し、手順 4・5 を行う。公開先は `{"title":"旧"}` に `POST(JSON) {"id":"1","title":"編集","bio":"1行目\n2行目"}` | 手順 7〜13。場合: ①手順 9 のとおり、`edit.html` の bio の `<input>` を `<textarea name="bio"></textarea>` に書き換えて公開し直す ②書き換えない。どちらも手順 10 で bio に 2 行の文を貼り付ける | Scaffold は、サイトのフォームが textarea でも `<input type="text" ... name="bio">` を作る。手順 7 では `1行目\n2行目` と出る。手順 11 の `__default__` の `bio` は、①改行が残る（`\r\n` と出る。送信で改行の形が変わるだけ）。直った ②**改行が消えて 1 行になる**（書き換える案内が要ることの確認） | 自・画 | 4 |

## 16. 全自動テスト

| ID | 操作 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|
| T-01 | `cd $R && npm test` と、`cd $R/engine && node --test tests/*.test.js`（engine と examples の全テスト。この環境の `npm test` は、glob の展開の都合で `engine/tests` 直下の `*.test.js`（12 ファイル）を拾わないので、直下のファイルも別に実行する。実装とほかの項目が終わったあとに、ほかのサーバーを止めて行う） | どちらも失敗 0。スキップは、土台（`$BASE`、main との merge-base）と同じ 1 件だけ。テストの数が土台で同じように実行した数以上。既存のテストに書き換えが無い（`git diff --stat $BASE -- engine/tests examples/tests` が新しいファイルだけ） | 自 | 11 |
| T-02 | `cd $R/engine && node --test tests/server/single_record.test.js` | 失敗 0。「確認方法」に「自」のある項目が、このファイル（または書いてある既存のファイル）のテストにある。無い項目は H か画で行う | 自・目視 | 11 |

T-01 のあと、`git -C $R status --short` に、テストが作ったファイルが出ないこと。

## 17. 対応表

### 17.1 仕様の節

| 節 | 内容 | テスト ID |
|---|---|---|
| 0 | 結論（`PUT` と `id` の条件、設定を増やさない、「無ければ作成」を残す） | N-01, N-03, N-05, B-09, D-04 |
| 1 | issue の再現 | N-01, M-01 |
| 2.1 | 判定: 中身のあるオブジェクト、空文字・null の id、id を書いた 1 件、`{}`、配列 | B-01, B-02, B-12 |
| 2.1 | そろった状態で id を書き足した直後 | B-13 |
| 2.1 | 判定: 2 件以上、0 件、別の id の 1 件だけ | C-02⑧, C-07, B-07, B-08 |
| 2.1 | 判定: ファイルが無い、壊れた、配列に変えた、食い違い中に id を書いた、中身が文字列・数値・`null`・空 | F-01〜F-05, F-07 |
| 2.1 | 判定: 旧 `kv_store`、外部 DB、`BaseAdapter` の既定 | B-11, C-03, C-04 |
| 2.2 | id を書いた 1 件を外す（読めない・書けない・残る症状） | B-02, C-06, K-02, R-03 |
| 2.3 | `{}` をレコードで判定、中身を空にした場合 | B-02〜B-06, C-02①〜③, S-05, S-06, K-13, K-16① |
| 2.4 | 公開フォームから `__default__` を作らせない（断る送り方） | K-05, K-06, K-08, K-09, K-13, K-15 |
| 2.4 | 断らないもの、管理者、開発モード | K-07, K-10, K-11, K-12, M-06③ |
| 追記 | 確認は保存の直前（検証エラーが先）、CHANGELOG の追加 | K-14, K-08, D-04 |
| 3 | `PUT`（id の送り方、部分更新、`data-t-fields`、JSON、添付、拒否、JSON の配列＋`?id=`） | N-02, N-04, E-01〜E-04, E-08, A-01, A-02 |
| 3 | `POST`・`DELETE`・`GET` | C-07, E-05〜E-07, E-09, B-07 |
| 3 | `data-t-source` の `id` の条件と、ほかの条件 | N-05, B-10 |
| 4 | 自動で直さない、手元（ファイルなし・壊れたファイル・パスワードの項目を含む）、公開済み、配列のファイル、以前の版からの移行 | M-01〜M-12, M-17〜M-19, M-23, M-24, M-28, M-34 |
| 4 | 項目を失わないための案内、同じ名前のページ、数値とオン・オフの欄、公開先にだけある項目、未ログインで見えないこと、パスワードの項目、改行のある文 | M-13〜M-16, M-20〜M-22, M-26, M-27, M-30〜M-33 |
| 5 | Studio とファイルの同期、壊れたファイルへの「Save to the file」 | S-01〜S-07, S-10〜S-15, F-06, F-07, U-01〜U-06 |
| 5.1 | 2 件に分かれた画面の理由の文、「Kept in step」では確かめられない | U-02, M-24, M-25 |
| 追記 2 | パスワードの項目があるときの文、「Use the file」を押す案内 | U-02, M-25③, M-29 |
| 6.1 | SSR と CSR、残る違い | R-01, R-03 |
| 6.2 | 存在しない id のページ、静的な書き出し | N-05, C-06, R-01, R-02 |
| 7 | 周辺機能（認証、公開フォーム、ファイル、雛形） | K-01〜K-16, A-01, U-05, M-06 |
| 8-1 | id 固定のフォーム | N-02, N-03 |
| 8-2 | 上書きが起きる条件・起きない条件 | C-01〜C-04 |
| 8-3 | 開いたままの編集画面 | C-05 |
| 8-4・8-5 | 詳細ページ、id なしの `PUT` が成功する | N-05, N-02 |
| 8-6 | 公開フォームから `__default__` を作ると 400、移行のしかた | K-05, K-13 |
| 8 | examples は変わらない | C-08 |
| 9 | 利用者の手順、concept の確認 | D-01〜D-04, U-01 |
| 10 | docs（ja・en）と CHANGELOG | D-01〜D-04, 17.2 |
| 11 | 自動テスト | T-01, T-02（11-20 は F-04、11-21 は P-01、11-22〜24 は K-05〜K-13、11-25 は B-13） |
| 12 | 残る症状、範囲外の動き（12-6・12-9） | B-02, C-07, U-02, E-08, S-08, K-16 |

### 17.2 docs の記述

| docs の場所 | 記述 | テスト ID |
|---|---|---|
| data-api「データ操作」の表・「部分更新」 | `id` にかかわらず書き換える／`id` が要らない | N-01, N-02 |
| data-api 拒否の表 | `PUT` に `id` が無い（1 件だけのデータを除く） | N-02①, B-02 |
| 同 | 「ID の値が正しくありません。」（公開フォームから中身の無い `__default__` へ） | E-01, K-05, K-06 |
| data-api「データのファイル」 | 壊れたときの「Save to the file」の形 | S-04 |
| 同（#148） | 書かなかった編集は、ファイルを直しても自動では置き換えない。一度選ぶとまた書く | S-14, S-15 |
| data-api「1 件だけのデータ」 | JSON と HTML の例 | D-01, D-02 |
| 同 | 管理者だけが保存できる、ページの保護 | D-03, K-01 |
| 同 | 更新、Studio の「Edit」、ファイルの書き換え（入れ子や一覧がある場合） | N-02, U-01, S-08, S-09 |
| 同 | 「Save to the file」が出ていれば先に押す。書き換えたあとなら、控えてから押し、もう一度書き換える | S-10, S-11, S-13 |
| 同 | 公開先のデータはファイルでは変わらず、公開先のフォームで直す | S-12 |
| 同 | 読み取り（`?id=...` は使わず、ほかの条件と `?id:ne=...` は使う） | N-05, B-10 |
| 同 | 追加と削除（条件に合うレコードを消す）、`[]` になる条件 | C-07, E-05, E-09, S-07, U-02, U-06 |
| 同 | 空から始めるとき、公開フォームの最初の保存が断られる | B-01, B-02, K-13 |
| 同 | `id` を書いた 1 件 | B-02, C-06 |
| 同 | 対象（外部データベース） | C-03, C-04 |
| 同 | 存在しない `id` のページ | N-05, C-06 |
| 同 | `PUT` で何件も集めるとき | C-01, C-02 |
| data-api「直し方」 | 起きるとき、自動では直さない | M-01, M-03, M-17, C-07 |
| 同（手元） | 手順 1〜3（食い違っていれば控える、「Save to the file」で全項目がファイルに入る） | M-02, M-03, M-04, M-19, M-23 |
| 同（手元） | 手順 4（もう一方にだけあるものを写す） | M-18 |
| 同（手元） | 手順 5・6（1 件の形で保存、「Use the file」があれば押す） | M-02〜M-04, M-11, M-19, M-23 |
| 同（手元） | 手順 7（「Records」で確かめる、余分な `,` や `[ ]`、「Kept in step」では確かめられない） | M-24 |
| 同（手元） | パスワードの項目があるとき（ファイルに入る、行を消す、入れ直す、「Save to the file」も「Use the file」も押さない） | M-28, M-34 |
| 同（手元） | ファイルが無いときは「Records」を見て作る | M-11, M-12, M-18②, M-19② |
| 同（手元） | ファイルの内容に戻すだけなら 6 と 7 だけ | M-05 |
| 同（公開済み） | 手順 1（パスワード） | M-22 |
| 同（公開済み） | 手順 2（ファイルが `[ ]` でないこと） | M-07, M-08, M-09, M-22 |
| 同（公開済み） | 手順 3・14（Scaffold、同じ名前のページと戻し方、`<pre>` を消す） | M-06①, M-15, M-22, U-05 |
| 同（公開済み） | 手順 4〜7（`<meta>` を書かないと誰でも見られる、`<pre>`、ログインして全項目を見る、パスワードも出る） | M-06, M-26, M-27, M-30, M-31 |
| 同（公開済み） | 手順 8（一覧は写せない、要るときは消さない） | M-13, M-21 |
| 同（公開済み） | 手順 9（欄を足す、数値とオン・オフの `type`、改行のある文は `<textarea>` に書き換える） | M-13, M-14, M-20, M-26, M-33 |
| 同（公開済み） | 手順 10（空のフォーム、ファイルの選び直し、通知を付けたフォームのパスワードの入れ直し） | M-06, M-09, M-16, M-32 |
| 同（公開済み） | 手順 11〜13（消す前と後の確認、リンク先での見分け、確認なしの「Delete」） | M-06, M-14, M-26 |
| data-api「データ取得の条件指定」 | `?id=...` の条件は使われない | N-05, B-10 |
| attributes「自動処理」 | `id` の欄が要らない | D-01 |
| local-mode | ローカルは条件を使わない。サーバーは id を書いたデータと `{}` で `?id=...` を使い、ほかの条件はいつも使う | R-01〜R-03, B-10 |
| studio | 「Create」「Delete」ではなく「Edit」で直す（入れ子や一覧があればファイルで直す） | U-01, U-02, U-06, S-08, S-09 |
| deployment「データ」 | 公開し直してもデータは残る、直し方への案内 | M-08, D-04 |

# テスト仕様書: データの書き出し・取り込み・バックアップと、レコードの検索・並び替え・ページ送り（#131）

## 1. 目的と対象

Studio の画面だけで、データを「書き出す → 直す → 取り込む → 戻す」ことができ、どの段階で失敗しても今のデータが失われないこと、値が往復で変わらないこと、パスワードと個人情報が決めた場所の外に出ないこと、今までの機能が変わらないことを確かめる。

- 期待結果のもと: `docs/ja/data-transfer.md`（以下「仕様」）と、この PR で変わる `docs/ja/` の文書、#131 の本文。実装からは作っていない。食い違いを見つけたら、期待結果を実装に合わせず、不具合として知らせる。
- 対象外: 公開したサイトのデータの書き出しとバックアップ（#131 の提案 5。仕様の「公開したサイトのデータ」のとおり、この PR には入らない）、画面の日本語化（#128）。
- E-12（遅い受け取り）と G-06（ログ）は、仕様に書いていない、安全のための確認。

## 2. 前提

### 2.1 準備

Linux、Node.js（20.19 以上の 20 系、22.12 以上の 22 系、または 24 以上）、確かめる版に切り替えたあとで `npm ci` 済み、Playwright（Chromium）、`curl`、`xvfb-run`（K-05）、LibreOffice（B-12）。コマンドは bash。4710・4711 番のポートが空いていること。プロジェクトも Studio のデータも一時フォルダに作るので、本物の `~/.bracify` には触れない。

```bash
export R=/path/to/Bracify                       # 確かめる版の場所（絶対パス）に変える
export W; W=$(mktemp -d); export D=$W/site S=http://localhost:4710 V=http://localhost:4711
awk '/^```js t131.cjs$/{f=1;next} /^```$/{f=0} f' "$R/docs/test-specs/issue-131.md" > "$W/t131.cjs"
t() { node "$W/t131.cjs" "$@"; }
SP=; PP=
stop() { for p in $SP $PP; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done; SP=; PP=; }
up() {                                          # Studio（4710）とプレビュー（4711）を起動する
  for u in "$S" "$V"; do curl -s -o /dev/null "$u" && { echo "使用中: $u"; return 1; }; done
  node "$W/t131.cjs" serve >> "$W/studio.log" 2>&1 & SP=$!
  node "$R/engine/start.cjs" "$D" 4711 --dev --studio-preview >> "$W/preview.log" 2>&1 & PP=$!
  for i in $(seq 100); do curl -sf -o /dev/null "$S/index.html" && curl -sf -o /dev/null "$V/index.html" && return; sleep 0.3; done
  echo '起動できない:'; tail -5 "$W/studio.log" "$W/preview.log"; return 1
}
fresh() { stop; rm -rf "${W:?}/site" "$W/studio" "$W/studio.log"; t init; up; }   # はじめの状態に戻す
u() { printf 'id,%s\n1,%s\n' "$1" "$2" > "$W/u.csv"; t check items "$W/u.csv" mode=update "${@:3}"; }      # id が 1 の、1 つの項目だけを直した表
big() { node -e 'const [r,c]=process.argv.slice(1).map(Number);let s="name"+Array.from({length:c-1},(_,i)=>",c"+i).join("")+"\n";for(let i=0;i<r;i++)s+="n"+",1".repeat(c-1)+"\n";process.stdout.write(s)' "$1" "$2" > "$W/big.csv"; }   # 行数と列数
auto() {                                        # 自動テストを名前で選ぶ
  local f="$R/engine/tests/server/$1.test.js" n
  n=$(HOME=$W timeout 120 node --test --test-reporter=tap --test-name-pattern="$2" "$f" < /dev/null | tee "$W/auto.log" | grep -E '^(ok|not ok) ' | grep -vcF "$f")
  grep -E '^(ok|not ok) ' "$W/auto.log"; [ "$n" -gt 0 ] && ! grep -q '^not ok' "$W/auto.log" && echo "合格 ($n 件)" || echo 'NG: 失敗したか、名前の合うテストが無い'
}
cd "$W"; fresh
```

各節のはじめと、「fresh」と書いた項目の前に `fresh` を呼ぶ。終わったら `stop` を呼び、`rm -rf "${W:?}"` で消す。ブラウザでは `$S/data/index.html?project=t`（「Data」の画面）を開く。

### 2.2 道具

画面のフォームと同じ要求を送り、画面の文字を出す。画面そのものの見た目と操作は、ブラウザで確かめる。

| コマンド | すること |
|---|---|
| `t export items csv > a.csv` | 「Export CSV」（`json` なら「Export JSON」）のファイルを保存する |
| `t check items a.csv mode=update` | 「Check the file」を押し、選択を変えて「Update the preview」を押したあとの確認の画面を、文字で出す。最後の行がその画面の URL。`mode` は `add`・`update`・`replace`、`dates` は `ymd`・`mdy`・`dmy`、`encoding` は `auto`・`utf-8`・`shift_jis` |
| `t import items a.csv mode=update` | 同じことをして「Import」を押し、結果の画面を出す（「Import」が無ければ `Import は押せない` と出す） |
| `t page 'entity.html?entity=many'` | `/data/` の画面（`index.html`・`backups.html`・`restore.html?backup=<名前>` も）の文字を出す。閉じている「Edit」と「Delete...」の中の文字も出る |
| `t rows items` | `_sys/data.db` に入っている、そのままのレコード |
| `curl -d 'name=田中&message=a' $V/_sys/data/contacts.json` | プレビューのフォームから 1 件登録する（`items` は `curl -F name=桃 -F price=5 -F photo=@x.png $V/_sys/data/items.json`） |
| `t cells` | 4 節の表 1 の値が、決まったセルになり、取り込み直すとすべて「変わらない」になること（`OK` / `NG`） |

「確かめ方」の欄: **道** = 上の道具、**画** = ブラウザの操作、**自** = 自動テスト、**目** = 読む。自動テストは `自 I「COMMIT fails」` のように書き、`auto transfer_import 'COMMIT fails'` で動かす（最後に `合格` と出ること）。ファイルは **I** = `transfer_import`、**B** = `transfer_backups`、**P** = `transfer_plan`、**T** = `transfer_datafile`、**F** = `transfer_format`、**S** = `studio_browse`。

1 つの項目に「／」で期待値がいくつもあるときは、左から順に枝番（D-08a・D-08b…）で記録する。表の中のコマンドの `\|` は、`|` に直して打つ。「**1 件も変わらない**」とある項目は、前後の `t rows <種類>` の出力と `_sys/data/<種類>.json` の `sha256sum` が、どちらも同じことを見る。

```js t131.cjs
const fs = require('fs'), path = require('path'), { R, W, D, S } = process.env, [, , cmd, entity, file, ...opts] = process.argv;
const md = fs.readFileSync(R + '/docs/test-specs/issue-131.md', 'utf8'), sqlite3 = require(R + '/node_modules/sqlite3');
const block = (name) => new RegExp('^```\\w+ ' + name.replace(/\./g, '\\.') + '\\n([\\s\\S]*?)^```$', 'm').exec(md)[1];
const write = (f, s) => { fs.mkdirSync(path.dirname(D + '/' + f), { recursive: true }); fs.writeFileSync(D + '/' + f, s); };
const text = (html) => { const doc = new (require(R + '/node_modules/jsdom').JSDOM)(html).window.document; doc.querySelectorAll('select').forEach((e) => { e.outerHTML = ` [${e.querySelector('[selected]')?.textContent}]`; }); doc.querySelectorAll('script,style,head').forEach((e) => e.remove()); doc.querySelectorAll('td,th').forEach((e) => e.append(' ')); return doc.body.textContent.split('\n').map((l) => l.trim()).filter(Boolean).join('\n'); };
const url = (route, e, mark) => `${S}/_sys/studio/${route}?project=t&entity=${e}${mark ? `&import=${mark}` : ''}`;
const post = (u, body) => fetch(u, { method: 'POST', redirect: 'manual', body });
const save = async (e, format) => { const r = await post(url('transfer/export', e), new URLSearchParams({ format })); if (r.status !== 200) throw new Error(r.status + ' ' + decodeURIComponent(r.headers.get('location'))); return Buffer.from(await r.arrayBuffer()); };
async function check(e, bytes, name, options, run) {
  const form = new FormData(); form.set('encoding', 'auto'); form.set('file', new Blob([bytes]), name);
  const to = new URL((await post(url('transfer/import', e), form)).headers.get('location'), S), mark = to.searchParams.get('import');
  if (!mark) return 'エラー: ' + to.searchParams.get('error');
  if (options.length) await post(url('transfer/import/options', e, mark), new URLSearchParams(options.map((o) => o.split('='))));
  const page = async () => (await fetch(to)).text(), html = await page(), expect = /name="expect" value="([^"]*)"/.exec(html);
  if (!run) return text(html) + '\n' + to;
  if (!expect) return text(html) + '\nImport は押せない';
  await post(url('transfer/import/run', e, mark), new URLSearchParams({ expect: expect[1] })); return text(await page());
}
// CSV を行とセルに分ける（確かめるための、別の実装）
const parse = (s) => { const rows = [[]]; let at = 0; for (const m of s.replace(/^\uFEFF/, '').matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|$)/g)) { if (m.index < at) continue; at = m.index + m[0].length; rows.at(-1).push(m[1] === undefined ? m[2] : m[1].replace(/""/g, '"')); if (m[3] === '\r\n') rows.push([]); if (!m[3]) break; } return rows; };
(async () => {
  if (cmd === 'init') {
    for (const f of ['index.html', '_sys/data/items.json', '_sys/data/members.json', '_sys/data/site.json']) write(f, block(f));
    write('_sys/data/odd.json', JSON.stringify(JSON.parse(block('cells')).map(([v], i) => ({ id: 'c' + (100 + i), v }))));
    write('_sys/data/many.json', JSON.stringify(Array.from({ length: 120 }, (_, i) => ({ id: 'm' + (1001 + i), title: '記事 ' + (i + 1), n: (i * 37) % 120 }))));
    fs.copyFileSync(R + '/engine/lib/engine.cjs', D + '/bracify.js');
  } else if (cmd === 'serve') {
    const s = new (require(R + '/engine/server/index.cjs'))(4710, console.log, { sqlite3, manageProjects: true, dataDir: W + '/studio', watch: false });
    await s.setCurrentProjectPath(R + '/studio'); await s.start(); if (!(await s.studioData.projects.list()).length) await s.studioData.projects.add({ id: 't', name: 't131', path: D });
  } else if (cmd === 'rows') {
    const db = new sqlite3.Database(D + '/_sys/data.db', sqlite3.OPEN_READONLY);
    db.all('SELECT id, value FROM data_records WHERE entity = ? ORDER BY id', [entity], (e, rows) => { if (e) throw e; rows.forEach((r) => console.log(r.id, r.value)); });
  } else if (cmd === 'page') console.log(text(await (await fetch(`${S}/data/${entity}${entity.includes('?') ? '&' : '?'}project=t`)).text()));
  else if (cmd === 'export') process.stdout.write(await save(entity, file));
  else if (cmd === 'check' || cmd === 'import') console.log(await check(entity, fs.readFileSync(file), path.basename(file), opts, cmd === 'import'));
  else if (cmd === 'cells') {
    const csv = await save('odd', 'csv'), [head, ...rows] = parse(csv.toString('utf8')), want = JSON.parse(block('cells'));
    want.forEach(([v, cell], i) => { const got = rows.find((r) => r[0] === 'c' + (100 + i))?.[head.indexOf('v')]; console.log(cell === undefined || got === cell ? 'OK' : 'NG', JSON.stringify(v), '→', JSON.stringify(got), got === cell || cell === undefined ? '' : '期待 ' + JSON.stringify(cell)); });
    const n = /Not changed\s*(\d+)/.exec((await check('odd', csv, 'odd.csv', ['mode=update'])))?.[1]; console.log(+n === want.length ? 'OK' : 'NG', `往復: ${want.length} 件のうち ${n} 件が変わらない`);
  }
})();
```

### 2.3 テストデータ

`members` のパスワードは試験用の値。`many`（120 件）と `odd`（4 節の表 1）は `t init` が作る。

```html index.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><link data-t-source="items" href="_sys/data/items.json"><script src="bracify.js"></script></head><body>
<ul><li data-t-list="items">{items.name} {items.price}</li></ul>
<form id="items" method="POST" enctype="multipart/form-data" action="/_sys/data/items.json"><label>品名 <input name="name" required maxlength="20"></label><label>価格 <input type="number" name="price" min="0"></label><label>セール <input type="checkbox" name="sale"></label>
<select name="colors" multiple><option>red</option><option>blue</option><option>green</option></select><select name="size"><option value="">-</option><option>S</option><option>M</option></select>
<input type="date" name="day"><input type="time" name="time"><input name="meta.isbn"><input name="code"><textarea name="memo"></textarea><input type="file" name="photo"><button>items</button></form>
<form id="members" method="POST" action="/_sys/data/members.json"><label>氏名 <input name="name" required></label><input type="email" name="email"><label>会員の合言葉 <input type="password" name="password"></label><button>members</button></form>
<form id="contacts" method="POST" action="/_sys/data/contacts.json"><input name="name"><textarea name="message"></textarea><button>contacts</button></form>
<form method="POST" action="/_sys/data/odd.json"><textarea name="v"></textarea></form>
<form method="POST" action="/_sys/data/site.json"><input name="title"><input name="tel"></form>
</body></html>
```

```json _sys/data/items.json
[
{"id":"1","name":"りんご","price":120,"sale":true,"colors":["red","green"],"size":"S","day":"2026-01-05","time":"09:30","meta":{"isbn":"9784000000001"},"code":"00123","memo":"1 行目\n2 行目, \"引用\""},
{"id":"2","name":"みかん","price":80,"sale":false,"colors":["red"],"day":"2026-12-25","code":"","memo":"=1+1"},
{"id":"3","name":"ぶどう","price":1234567890123}
]
```

```json _sys/data/members.json
[{"id":"a","name":"佐藤","email":"sato@example.com","password":"DUMMY-PW-1"},{"id":"b","name":"鈴木","email":"suzuki@example.com","password":"DUMMY-PW-2"}]
```

```json _sys/data/site.json
{"title":"お店","tel":"0312345678"}
```

## 3. A: 利用者の一連の流れ（ブラウザ）

`fresh` のあと、`$S/data/index.html?project=t` から、画面の操作だけで、上から順に行う。

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| A-01 | 「Data」で `items` を選び、「Export CSV」を押す | CSV のファイルが保存され、画面はそのまま。画面に、個人情報に気をつける説明がある | 画 |
| A-02 | 保存した CSV を表計算ソフトで開き（無ければテキストエディタ）、りんごの価格を 150、みかんの品名を「みかん L」に直し、「CSV UTF-8」で保存する | 文字化けしない。`001…` や長い数字が元のまま見える（先頭に `'` が付いていてよい） | 画 |
| A-03 | そのファイルを選んで「Check the file」 | 確認の画面に移る。取り込み方は「Add new records」。3 件が「Skipped」で、「Import」は押せず、「Update records with the same id」を選ぶよう案内が出る。データは 1 件も変わらない | 画 |
| A-04 | 「Update records with the same id」を選んで「Update the preview」 | 変わる 2 件、変わらない 1 件。例に「120 → 150」「みかん → みかん L」が出て、覚えの無い変更は無い | 画 |
| A-05 | 「Import」 | 取り込んだ件数（2 件更新・1 件は変わらない）と、バックアップの場所が出る。一覧も、プレビュー（`$V/index.html`）も新しい価格になる | 画 |
| A-06 | プレビューのフォームから `items` を 1 件足し、「Data」→「Backups」を開く | 「Before an import」が 1 つ、日時・大きさと一緒に出る | 画 |
| A-07 | その「Restore...」を押す | `items` だけにチェックが入り、今 4 件 → 戻したあと 3 件。あとから増えた 1 件が消えることが、件数で出る | 画 |
| A-08 | 「Restore」 | `items` が A-01 のときの 3 件・元の価格に戻る。`members`・`site` は変わらない。一覧に「Before a restore」が増える | 画・道（`t rows`） |
| A-09 | 「Before a restore」から戻す | A-06 の 4 件に戻る | 画 |
| A-10 | 同じ流れを JSON で行う（「Export JSON」、テキストエディタで直す） | A-03〜A-05 と同じ結果 | 画 |
| A-11 | 確認の画面で「Cancel」を押す | データの種類の画面へ戻る。1 件も変わらず、バックアップも増えない | 画 |

## 4. B: 書き出しの形と、値の往復

表 1（`t cells`）: 値 → CSV を開いたときのセル。セルを書いていない値は、往復だけを見る。

```json cells
[["=1+1","'=1+1"], ["+81312345678","'+81312345678"], ["-5 度","'-5 度"], ["@sato","'@sato"],
["09012345678","'09012345678"], ["007","'007"], ["1.10","'1.10"], ["1-2-3","'1-2-3"], ["2026-12","'2026-12"], ["2026/12/25","'2026/12/25"], ["9:30","'9:30"], ["true","'true"], ["4901234567890","'4901234567890"],
["東京都千代田区1-2-3","東京都千代田区1-2-3"], ["100-0001","100-0001"], ["42","42"], ["普通の文章。","普通の文章。"],
["a,b","a,b"], ["a\"b\"","a\"b\""], ["LF\n次","LF\n次"], ["CRLF\r\n次","CRLF\r\n次"], ["CR\r次","CR\r次"],
[" 前後に空白 "], ["'もとから"], ["'=1"], ["''007"], [""], ["<b>{items.name}</b>"], ["😀髙①"], ["\t=1"], ["＝１＋１"], ["ー"]]
```

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| B-01 | `t cells` | すべて `OK`（表 1 のセルのとおりで、そのまま取り込むと全件が「変わらない」） | 道、自 F「the "'" goes to」 |
| B-02 | `t export items csv` の先頭 3 バイト（`head -c3 \| od -tx1`）と 1 行目 | `ef bb bf`。`id`、項目の名前、`_created_at`・`_updated_at` の列がある。`meta.isbn` は 1 つの列、`colors` は `["red","green"]` | 道 |
| B-03 | 同じ CSV のセル | 数値 `120` と日付 `2026-01-05`・時刻 `09:30` には `'` が付かない。11 文字を超える `1234567890123` と、文字の `00123`・`9784000000001`・`=1+1` には付く。空の `code`（みかん）と未設定の `code`（ぶどう）は、どちらも空のセル | 道 |
| B-04 | `t export items csv > a.csv; t check items a.csv mode=update` | 追加 0・変わる 0・変わらない 3。`t rows items` で、空の文字と未設定の違いも元のまま | 道、自 P「exported and not touched」 |
| B-05 | `t export items json > a.json; t check items a.json mode=update` | 同じ。JSON では、数値・真偽値・リスト・入れ子が元の型のまま | 道 |
| B-06 | `fresh` のあと、`a.json` を `t import odd a.json` で別の種類へ入れ、`t export odd json` を見る | `id` が 1〜3 のレコードの値と型が `items` と同じ（ファイルの項目と日時は除く） | 道 |
| B-07 | 検索と並び替えをした画面で「Export CSV」（`many` で「記事 1」を検索） | 検索に関係なく 120 件すべて | 画 |
| B-08 | プレビューのフォームで写真を付けて 1 件登録し、CSV と JSON で書き出す | CSV は写真のファイル名だけ。JSON は保存されている情報も入る。ファイルの中身は入らない | 画・道 |
| B-09 | レコードが 0 件の種類（`contacts`）を書き出す | 1 行目（見出し）だけの CSV | 画・道 |
| B-10 | 乱数の文字、同じ文字の長い並び | 必ず元の値に戻る。同じ文字が 100 万個続いても、10 秒以内に終わる | 自 F「every text comes back」「long runs」 |
| B-11 | 見出しの計算式: `curl -d '%3D1%2B1=x&name=y' $V/_sys/data/contacts.json; t export contacts csv > c.csv; t check contacts c.csv mode=update` | 1 行目の見出しが `'=1+1`。取り込み直すと「変わらない」 | 道 |
| B-12 | 下の手順で、LibreOffice で開いて保存し直した `items` と `odd` を `update` で確かめる（Excel の代わりにはしない。N 節） | どちらも変わる 0（時刻が `09:30:00 AM` のように変わっても読める） | 道 |

```bash
# B-12
for e in items odd; do t export $e csv > $e.csv; soffice "-env:UserInstallation=file://$W/lo" --headless --infilter='CSV:44,34,76,1,,1041,false,true' --convert-to 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false' --outdir lo-out $e.csv; t check $e lo-out/$e.csv mode=update; done
```

## 5. C: 取り込み方 3 通り

ファイル `m.csv`（`printf 'id,name\n1,りんご 改\n,新しい\n9,九番\n' > m.csv`）を、項目ごとに `fresh` のあとで `t import items m.csv mode=…` で取り込む。今のデータは `1`・`2`・`3` の 3 件。

| ID | 取り込み方 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| C-01 | `add` | 追加 2・飛ばす 1。合わせて 5 件。`1` の品名は「りんご」のまま。空の `id` には新しい `id` が付く | 道 |
| C-02 | `update` | 追加 2・変わる 1。合わせて 5 件。`1` は品名だけが変わり、価格など、列に無い項目は残る。`2`・`3` は変わらない | 道 |
| C-03 | `replace` | 実行の前に、消える 2 件とその `id`（`2`・`3`）が目立つ形で出る。実行後は 3 件だけ。`1` の、列に無い項目の値（価格など）は消え、確認の画面に「These fields get no values from the file, so their values are removed from every record:」と項目の名前が出る。列があって「Do not import」にした項目も、同じ文に入る | 道・画、自 P「the modes」 |
| C-04 | `add` と `update` で `t check` と `t import` の件数を比べる | 確認の画面の件数と、結果の件数と、実際の `t rows` が一致する | 道 |

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| C-05 | `id` の列が無い表・`id` がすべて空の表を `update` | エラー。「Import」は押せない。`add` なら取り込める | 道 |
| C-06 | 同じ `id` が 2 行、`id` の前後に空白 | 行の番号の付いたエラー | 道、自 P「the modes」 |
| C-07 | 見出しだけの CSV、`[]` の JSON を 3 通りとも | 取り込めない。1 件も変わらない | 道 |
| C-08 | `update` で行を消した表を取り込む | 消した行のレコードは残る | 道 |
| C-09 | 作成・更新日時。プレビューのフォームで `contacts` を 2 件登録し、書き出して、1 件だけ直し、`id` の無い 1 行（`_created_at` に `2020-01-01T00:00:00.000Z`）を足して `update` | 今ある 2 件の作成日時は変わらない。更新日時は、直した 1 件だけが取り込んだ日時。足した 1 件の作成日時は、ファイルの日時 | 道、自 P「the modes」 |
| C-10 | 足す行に日時が無い | 取り込んだ日時が付く | 道 |
| C-11 | `printf 'id,name,price\n1,x,abc\n,桃,5\n'` を `add` | エラーにならず、追加 1・飛ばす 1（飛ばす行の値は調べない）。同じ表を `update` にすると、2 行目がエラー | 道 |
| C-12 | `replace` のあとの、`id` のある表の一覧の並び（ファイルでは `9`・`1`・`2` の順にする） | いつもどおり `id` の順（`1`・`2`・`9`） | 画 |
| C-13 | `contacts` に 1 件登録し、その `id` で `printf 'id,name\n<id>,変\n'` を `replace`。続けて `printf 'name,_created_at,_updated_at\nq,2020-01-01T00:00:00.000Z,2021-01-01T00:00:00.000Z\n'` を `add` | 今ある 1 件の作成日時は変わらず、更新日時は取り込んだ日時。足した 1 件は、作成 2020 年・更新 2021 年 | 道 |
| C-14 | `printf 'id,name,price\n1,x,abc\n2,y,5\n' > e.csv; t check items e.csv mode=replace` | エラーだけが出る。消えるレコードの件数も `id` も、どこにも出ない（読めた行だけで数えた、誤った一覧を見せない） | 道、自 P「with errors in the file」、I「the words of the check」 |

## 6. D: 列の対応と、値の変換・検証

はじめの 2 つの表は、すべて **道** で確かめる（ブラウザと書いた手順は **画**）。`u 項目 セル` は、りんご（`id` が 1）のその項目だけを直した確認の画面を出す。

| ID | 手順 | 期待する結果 |
|---|---|---|
| D-01 | `printf 'id,品名,価格\n1,桃,99\n' > l.csv; t check items l.csv mode=update` | フォームの見出しで `name`・`price` に対応し、「りんご → 桃」「120 → 99」 |
| D-02 | 見出しが `産地` の列を足す | 「産地」が新しい項目になる。ブラウザで「Do not import」を選んで「Update the preview」を押すと、取り込まれない |
| D-03 | 見出しが違う列（`なまえ`）を、ブラウザで `name` に対応させる | 選んだ項目に入る。件数と例が表示し直される |
| D-04 | 見出しが `パスワード`（`items` には無い項目） | はじめから「Do not import」 |
| D-05 | 見出しの重なり、空の見出し、見出しより多いセルの行、閉じていない `"` | どれも取り込まずに理由が出る。1 件も変わらない。同じ問題は 1 件と数える（`name,name` も `name,品名` も、理由は 1 つ。自 P「columns」） |
| D-06 | `t export items csv > a.csv; t check items a.csv`、D-01 の `l.csv` | 「Date order」が出て、はじめは「Year/Month/Day」 ／ 日付の列が無い表では出ない |
| D-07 | フォームに無い項目: `printf 'id,title,n\nm1001,改,-5\n,新,8\n' > n.csv; t import many n.csv mode=update; t rows many; t export many csv` | `n` が、文字ではなく数値の `-5`・`8` で入る ／ 書き出しの `-5` に `'` が付かない |

次の表の自動テストは P「columns」「values」「empty cells」「what a spreadsheet may have broken」。

| ID | `u` の引数 | 期待する結果 |
|---|---|---|
| D-08 | `price 1200` ／ `price -3.5` ／ `price '"1,200"'` | `1200`・（`min="0"` に合わない）エラー・`1200` |
| D-09 | `price 12a` ／ `price 4.90123E+12` | エラー（行の番号 2 が出る） |
| D-10 | `sale FALSE` ／ `sale 0` ／ `sale false` ／ `sale maybe` | はじめの 3 つは外れる。`maybe` はエラー |
| D-11 | `day 2026/12/25` ／ `day 2026-12-25` | どちらも `2026-12-25` として入る |
| D-12 | `day 12/25/2026` ／ 同じものに `dates=mdy` ／ `dates=dmy` | エラー ／ `2026-12-25` ／ エラー |
| D-13 | `day 1/5/2026 dates=mdy` ／ `dates=dmy` | 今と同じ `2026-01-05`（変わらない） ／ `2026-05-01`（変わる例に前後の日付が出る） |
| D-14 | `day 2026/2/30` | エラー。日付の並びではなく、その日が無いことが分かる（自 P「values」） |
| D-15 | `time 9:05` ／ `time 25:00` | `09:05` ／ エラー |
| D-16 | `colors blue` ／ `colors '"[""red"",""blue""]"'` ／ `colors pink` | `["blue"]` ／ `["red","blue"]` ／ エラー |
| D-17 | `size M` ／ `size XL` | `M` ／ エラー |
| D-18 | `name ''` ／ `name あいうえおかきくけこさしすせそたちつてとな`（21 文字） | どちらもエラー（必須・`maxlength`） |
| D-19 | `code ''` ／ `sale ''` ／ `price ''` | `code` の値が消える ／ チェックが外れる ／ `price` の値が消える |
| D-20 | `code 123`（今の値は `00123`） | 取り込めるが、先頭の 0 が消えたという注意が出る |
| D-21 | `memo '#####'` ／ `memo '#NAME?'` ／ `memo "$(printf 'x%.0s' {1..32767})"` ／ 32,766 文字 | はじめの 3 つはエラー（長い文章は JSON を使う案内）。32,766 文字は取り込める |
| D-22 | `memo "'=2+2"` ／ `memo '=2+2'` | どちらも値は `=2+2`。計算されない |
| D-23 | 追加する行の空のセル（`printf 'name,price,code\n桃,,\n'` を `add`） | `price`・`code` は無い（`t rows` にキーが無い） |
| D-24 | エラーが 2 行にある表 | 2 つとも行の番号と一緒に出る。「Import」は無い。正しい行も取り込まれない |
| D-25 | `price 12345678901234.5678` | 取り込める。末尾が丸められ、そのことが注意に出る |
| D-26 | `fresh` のあと、`sed -i 's/"name":"ぶどう"/"name":""/' $D/_sys/data/items.json` のあと、`printf 'id,name,price\n3,,500\n'` を `update`（終わったら `fresh`） | エラーにならず、価格だけが変わる（必須の項目が、もとから空） |

| ID | 文字コードと形 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| D-27 | `printf 'name\n\x87\x40\xfb\xfc\n' > sj.csv; t check items sj.csv`（Shift_JIS の「①髙」） | 「①髙」と読める | 道、自 F「text encodings」 |
| D-28 | 確認の画面で「Text encoding」を違うものに変え、戻す | 選んだ文字コードで読み直し、読めないときは理由が出る。ファイルを選び直さずに戻せる | 画 |
| D-29 | BOM の無い UTF-8、改行が LF だけ・CR だけ、セルの中の改行・カンマ・`"` | すべて同じ値で読める | 自 F「CSV:」「text encodings」 |
| D-30 | `.xlsx` のファイル（`printf 'PK\3\4\0\0' > a.xlsx`）、画像 | 取り込めない理由が出る。1 件も変わらない | 道 |
| D-31 | 取り込み方・文字コード・列の対応を何度か変えて「Update the preview」を押し、「Do not import」や「Not imported」と出ている列を見る。何も選び直さずに、もう一度押す。最後に「Import」 | 「Do not import」と出ている列は、件数・例・注意に入らず、必ず取り込まれない。何も選び直さずに押しても、対応も結果も変わらない | 画、自 I「what the screen shows for each column」 |
| D-32 | `printf 'name,電話番号,備考\n田中,090-1111-2222,常連\n鈴木,09012345678,\n' > r.csv` を `contacts` に取り込む（`fresh` のあと。確認の画面は `t check contacts r.csv`） | 確認の画面に、`電話番号`・`備考` は Data の画面で見られるが編集できないことと、先にフォームを作る方法が出る。取り込みはできる。英数字の名前だけの表では出ない | 画・道、自 P「new fields whose names」 |
| D-33 | D-32 の続き。`contacts` のフォームに `<label>電話番号 <input name="tel"></label>` を足し、「Edit」で田中の `tel` に `03-0000-0000` を入れる。CSV に書き出し、`電話番号` の値を（先頭の `'` も一緒に）`tel` の空いているセルにだけ写して、`update` で取り込む | 鈴木の `tel` だけが `09012345678` になる（先頭の 0 が残る）。田中の `tel` は `03-0000-0000` のまま。`電話番号`・`備考` の値も残る | 画・道（`t rows contacts`） |
| D-34 | `fresh` のあと、先に D-33 のフォームを足し、`printf 'name,電話番号\n佐々木,0311112222\n'` を取り込む | 何も選ばなくても `tel` に入り、D-32 の案内は出ない | 道 |
| D-35 | `printf 'name,price,\x96\xbc\x91\x4f\nA,1,KEEPOUT\n' > enc.csv` を `items` に選び、3 列目を「Do not import」にする。「Text encoding」を Shift_JIS、UTF-8（読めない）、はじめの選択の順に変えて、毎回「Update the preview」を押す | 「Do not import」の列は、そのままで、`KEEPOUT` はページのどこにも出ない。ほかの列の対応を決め直したことが、画面に出る | 画、自 I「another text encoding」 |
| D-36 | `fresh` のあと、下の `jp.html` を作り、`printf 'name,電話番号\n田中,090-1111-2222\n' > r.csv; t import contacts r.csv; curl -s $V/jp.html \| grep -o '田中:[0-9-]*'`。続けて `curl -d 'name=長&電話番号=1234567890' $V/_sys/data/contacts.json; curl -d 'name=空&電話番号=' $V/_sys/data/contacts.json`（終わったら `fresh`） | ページに `田中:090-1111-2222` と出る。`maxlength` を超えた値と、`required` なのに空の値も、サーバーは断らずに保存する（仕様に書いてある制限） | 道（`t rows contacts`） |

```bash
# D-36
cat > "$D/jp.html" <<'X'
<!DOCTYPE html><html><head><link data-t-source="contacts" href="_sys/data/contacts.json"><script src="bracify.js"></script></head><body><ul><li data-t-list="contacts">{contacts.name}:{contacts.電話番号}</li></ul>
<form method="POST" action="/_sys/data/contacts.json"><input name="name"><input name="電話番号" required maxlength="5"><button>x</button></form></body></html>
X
```

## 7. E: 全部できるか、何も変わらないか

どの項目でも、失敗したときは**1 件も変わらない**。手で行う項目は `t check` の画面をブラウザで開いて使う。

| ID | 起こすこと | 期待する結果 | 確かめ方 |
|---|---|---|---|
| E-01 | COMMIT が失敗する | 変わらない。理由が出て、同じ画面からもう一度取り込める。そのために作ったバックアップは消える | 自 I「COMMIT fails」 |
| E-02 | 書き込みの途中・COMMIT の直後・ファイルを書いた直後に、プログラムが強制終了する | 開き直すと、データは前か後のどちらかで、混ざらない。`id` は変わらない | 自 I「the program ends in the middle」 |
| E-03 | ほかのプログラムがデータを長く使っている | 変わらない。理由が出て、あとでもう一度できる。何度失敗しても、バックアップは増えない | 道（下の手順）、自 I「locked by another program」 |
| E-04 | 確認の画面を開いたまま、プレビューのフォームで 1 件登録し、「Import」 | 取り込まない。新しい件数で表示し直す。登録した 1 件は残り、バックアップは増えない。もう一度「Import」を押すと取り込める | 画、自 I「the data changes after the check」 |
| E-05 | E-04 を、書き込みの直前の変更で行う。別のプロセスが同時に書く | 取り込まないか、両方のレコードがすべて残るか | 自 I「another process writes」 |
| E-06 | 「Import」を続けて 2 回押す（ブラウザの戻るで画面に戻って押すのも） | 取り込みは 1 回だけ。レコードは二重にならない。2 回目は、済んだことが分かる | 画、自 I「pressing "Import" twice」「a second press」 |
| E-07 | 確認の画面を 2 つのタブで開き、片方で「Replace all records」に変え、もう片方（「Add new records」の件数のまま）で「Import」。片方で「Text encoding」だけを変えたときも | 取り込まずに、表示し直す。理由は事実に合う（データが変わったと言い切らない）。画面に出ていない内容では、けっして実行されない | 画、自 I「in another tab」「a choice」 |
| E-08 | 30 分を過ぎてから「Import」。`stop; up` のあとの「Import」 | 無効になったことと、選び直す案内が出る | 画、自 I「waiting files」 |
| E-09 | 取り込みの結果をデータのファイルに書けない | 取り込みは終わり、ファイルに書けなかったことが画面に出る | 自 I「the data file cannot be written」 |
| E-10 | `rm -rf $D/_sys/backups; touch $D/_sys/backups` のあとで「Import」。同じ状態で「Use the file」と「Restore」 | バックアップを作れない理由が出て、どれも実行しない。復元の画面に出る理由は 1 つだけで、バックアップが悪いとは言わない。その画面を直接開いたときは「The backup or the data could not be read. Go back and try again.」だけが出る（終わったら `fresh`） | 道、自 I「no backup, no import」、B「"Use the file"」「the folder of the backups is a file」 |
| E-11 | ディスクの空きが、`_sys/data.db` の大きさの 2 倍より少ない | バックアップを作らず、取り込みもしない。理由が出る | 道（下の手順）、自 B「no space」 |
| E-12 | 書き出しを、とても遅い速さで受け取る | 最後まで届き、その間も Studio のほかの画面が使える | 道（下の手順） |
| E-13 | 変更が確定したか分からない失敗（取り込みと復元） | 「何も変わっていない」とは言わない。レコードを確かめることと、前のデータが Backups にあることを案内する。直前のバックアップは消えずに残る | 自 B「an error after the change was committed」「a failure that may have changed the data」 |
| E-14 | `items` で確認の画面を開いたまま、`items` の別のファイルを選ぶ。別に、4 つの種類で 1 つずつ確認の画面を開く。それぞれ、はじめの確認の画面で「Import」 | 無効になった画面では、データは変わらず、ファイルを選び直すよう案内が出る。あとから開いた画面（種類が違えば 3 つまで）は使える | 画、自 I「waiting files」 |
```bash
printf 'name\n桃\n' > z.csv; fresh
# E-03: 30 秒、データを使い続ける。2 回とも理由が出て、バックアップは 0 個。終わると取り込める
node -e 'const s=require(process.env.R+"/node_modules/sqlite3"),d=new s.Database(process.env.D+"/_sys/data.db");d.serialize(()=>{d.run("BEGIN IMMEDIATE");setTimeout(()=>d.run("ROLLBACK",()=>d.close()),30000)})' & L=$!; sleep 1
for i in 1 2; do t import items z.csv; ls "$D/_sys/backups" 2>/dev/null | wc -l; done; wait $L; t import items z.csv
# E-11: 空きの大きさを、ファイル free の数にする。2 倍より 1 バイト少ないと、理由が出て 1 件も変わらず、バックアップも無い。ちょうど 2 倍なら取り込める
cat > free.cjs <<'X'
const fs = require('fs'); fs.promises.statfs = async () => ({ bavail: fs.existsSync(process.env.W + '/free') ? +fs.readFileSync(process.env.W + '/free', 'utf8') : 1e12, bsize: 1 });
X
export NODE_OPTIONS="--require $W/free.cjs"; fresh; unset NODE_OPTIONS
size() { cat "$D"/_sys/data.db "$D"/_sys/data.db-wal 2>/dev/null | wc -c; }
echo $(( $(size) * 2 - 1 )) > free; t import items z.csv; echo $(( $(size) * 2 )) > free; t import items z.csv; rm free; fresh
# E-12: ほかの画面の秒数が続けて出て（待たされない）、最後に「同じ」と出る
node -e 'let s="name,memo\n";for(let i=0;i<50000;i++)s+="n"+i+","+"x".repeat(150)+"\n";process.stdout.write(s)' > big.csv; t import items big.csv; t export items csv > full.csv
curl -s --limit-rate 1500k -d format=csv "$S/_sys/studio/transfer/export?project=t&entity=items" -o slow.csv & C=$!
while kill -0 $C 2>/dev/null; do curl -s -o /dev/null -w '%{time_total}\n' "$S/data/index.html?project=t"; sleep 0.7; done; cmp full.csv slow.csv && echo 同じ; fresh
```

## 8. F: バックアップと復元

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| F-01 | 「Create a backup」を、プレビューの起動中に押す | すべての種類が入った 1 つのファイルが増え、日時・大きさ・合計が出る。プレビューは動いたまま | 画 |
| F-02 | 取り込み・「Use the file」・復元のあとの一覧 | それぞれ「Before an import」「Before using the file」「Before a restore」 | 画 |
| F-03 | 手で作ったあと、`items` を 1 件直し、`contacts` をフォームで 1 件足し、`many` を 1 件消してから「Restore...」 | 種類ごとに今と戻したあとの件数。`contacts` は「増えた 1 件が消える」と出て、チェックが外れている。`items`・`many` にはチェックが入っている | 画、自 B「what is chosen at first」 |
| F-04 | F-03 で `items` だけを選んで「Restore」 | `items` だけが戻り、`contacts`・`many` は今のまま | 画・道 |
| F-05 | `contacts` にもチェックを入れて戻す | バックアップのあとにできた種類は 0 件になる | 画・道 |
| F-06 | チェックをすべて外して「Restore」 | 何も変わらない。理由が分かる | 画 |
| F-07 | 戻したあとの値（型・空と未設定・パスワードの項目・日時）を `t rows` で比べる | バックアップを作ったときと完全に同じ | 道、自 B「exactly as it was」 |
| F-08 | 壊れたバックアップ（`printf x > "$D/_sys/backups/$(ls "$D/_sys/backups" \| tail -1)"`）、途中で切れたもの、別の形のもの | 「Damaged」と出て戻せない。「Delete」はできる。ほかのバックアップは戻せる | 画、自 B「damaged backups」 |
| F-09 | 一覧に無い名前・パス・リンクを送る | 復元も削除もしない。`_sys/backups` の外のファイルは変わらない | 自 B「names that are not in the list」「the folder is a link」 |
| F-10 | 復元が途中で失敗する。確認のあとでバックアップが壊れる | 今のデータがそのまま残る | 自 B「a restore that fails」「the backup breaks」 |
| F-11 | 復元の画面を開いたまま、フォームで 1 件登録して「Restore」 | 戻さずに「The data may have changed after this screen was shown, so nothing was changed. Check the numbers again.」と知らせる。登録した 1 件は残る | 画、自 B「the data changes after」 |
| F-12 | 自動のバックアップを増やす | 新しい 20 個と 30 日以内のものは残る。それより古い自動のものだけが消え、自分で作ったものは消えない | 自 B「old automatic backups go」 |
| F-13 | 「Delete...」を開いて「Delete this backup」 | 自動のものも手で作ったものも消せて、合計が減り、`_sys/backups` からもファイルが無くなる（`ls`）。データは変わらない | 画 |
| F-14 | 古い版で作ったデータ（配列や `null` の値、`kv_store`）のプロジェクト | バックアップ・置き換え・復元ができ、開き直しても、消えた古いレコードが戻らない | 自 B「older data」「an old version」 |
| F-15 | 1 件ずつの「Edit」「Delete」、`_sys/data/*.json` の直接の書き換え | 自動のバックアップは増えない | 画 |
| F-16 | 設定・管理者パスワード・ページを変えてから戻す | どれも変わらない | 画 |
| F-17 | `_sys/backups/.gitignore` を `*.log` だけに書き換えて、「Create a backup」・取り込み・「Restore」・「Use the file」 | どれもバックアップを作らず、データも変わらない。理由が出る。`.gitignore` は書き換えられない。このファイルを消してもう一度行うと、できて、ファイルも作り直される | 画、自 B「the .gitignore」 |
| F-18 | **全体が壊れた**、使えるバックアップがある。下の `prep`・`whole` のあと、`_sys` と `_sys/backups` の `sha256sum` を記録して、Data・種類・Backups・復元の画面を開き、書き出し・取り込み・作成・復元・バックアップの削除を画面と直接の要求（`deny`）で試す | どの画面にも「The data file of this project is damaged.」と、バックアップを消さないこと、戻す手順（仕様の手順 1〜4 と同じ内容）が出る。手順 3 に、データのファイルがある種類のほかは、まだレコードが出ないことと、データのファイルは変わらず、あとで「Use the file」を選べることがある。「データが無い」とも「バックアップが壊れている」とも言わない。どの操作も断り、理由も同じ原因を言う。`data.db` もバックアップも変わらない（`sha256sum`） | 画・道、自 T「whole:」 |
| F-19 | F-18 の画面の案内（と仕様の手順 1〜4）だけを読んで、そのとおりに操作する。Studio を終えるのは `stop`、開くのは `start` | すべての種類が、バックアップを作ったときの内容に戻る（`cmp`）。バックアップのあとに増えた分は、読める種類が無いので戻らない。`data.db` を移したあとの Data の画面には案内が出ず、手順 3 のとおり、データのファイルがある種類（`items` など）はファイルの内容、`contacts` は 0 件 | 画・道、自 T「the steps of the screen」 |
| F-20 | **一部だけ壊れた**: `prep`・`part` のあと、Data の画面と各種類の画面、`deny`。`many` のほかは `t export <種類> json \| cmp - <種類>.json`（`contacts` だけは 1 件多い） | F-18 と同じ案内。`many` は読めないと出て、0 件とは言わない。ほかの種類は一覧・検索・「Export JSON」が使えて、全件を書き出せる。取り込み・作成・復元と、レコードの追加・「Edit」・「Delete」はできない。壊れる前から開いていた画面で押しても断られ、`t rows items` は変わらない | 画・道、自 T「page:」「one damaged page」「damage that no reading meets」 |
| F-21 | F-20 のあと、案内の手順 1〜4 を行う | `many` はバックアップの内容に、`contacts` はバックアップのあとの 1 件（あとの人）も含めて戻る。`members` のパスワードも、バックアップのとおり残る | 画・道、自 T「the steps of the screen」 |
| F-22 | **使えるバックアップが無い**: `prep; stop; cp -r $D copy; rm -r $D/_sys/backups; whole` で画面を見る。`part` と、バックアップが「Damaged」か「Before a restore」のものだけのときも。最後に、仕様の手順で `data.db` を移し、`copy/_sys/data.db*` を `_sys` に入れて `start` | 使えるバックアップが無いことと、ファイルを動かしたり消したりしないこと、読める種類の書き出し、フォルダのコピーを探すことが出る。`data.db` を移す手順は出ない。コピーを入れると、すべての値が戻る | 画・道、自 T「a damaged file without a backup」（案内まで） |
| F-23 | **開けない（壊れていない）**: `prep; stop; mv $D/_sys/data.db keep.db; mkdir $D/_sys/data.db; start`。確かめたら `stop; rmdir $D/_sys/data.db; mv keep.db $D/_sys/data.db; start` | 「The data of this project cannot be opened right now.」と、`_sys` のファイルを動かさないこと。壊れたとは言わず、移す手順も「データが無い」も出ない。操作は断る。元に戻すと、すべての値がそのまま | 画・道、自 T「folder:」（元に戻すのは道） |
| F-24 | F-19 のあと、仕様の「元に戻したいときは」のとおりに戻す | 手順 2 で移したファイルが、元の名前と中身で戻り、F-18 の案内がまた出る | 道 |
| F-25 | 何も壊れていないとき: `fresh` の直後、レコードもバックアップも無い新しいプロジェクト、壊れたバックアップだけがあるプロジェクト（`mkdir -p $D/_sys/backups; echo x > $D/_sys/backups/20260101-000000000-manual-0000.db`）。新しいプロジェクトは `stop; mv $D away; mkdir $D; echo "<p>x</p>" > $D/index.html; start`（終わったら `stop; rm -r $D; mv away $D; start`）。`contacts` が 0 件のまま、`items` に取り込んだあと・「Create a backup」のあと。`contacts` に 1 件登録して「Create a backup」、その 1 件を「Delete」したあと | Data の画面に、壊れたという案内も、復元を勧める文も出ない。新しいプロジェクトでは、今までどおり、まだデータが無いと出る | 画、自 T「a damaged backup says nothing」「other failures do not say」「the data file is not damaged: no message, whether or not there are records or backups」 |
| F-26 | 「Delete...」を開くだけ、開いてから閉じる、「Delete this backup」。キーボードだけでも、JavaScript を切っても | 開いただけでは消えない。どの日時のものか、戻せないことが出る。ボタンを押したときだけ、その 1 つが消える | 画 |
| F-27 | 続けて 2 つバックアップを作る | 一覧と復元の画面の日時が秒まで出て、見分けられる | 画、自 B「two backups of the same minute」 |
| F-28 | 手でバックアップを作り、`items` を 1 件直してから、復元の画面と、`items` の取り込みの確認の画面を開いておく。`stop; up` のあと、開いたままの画面で「Restore」と「Import」 | どちらも断り、1 件も変わらず、バックアップも増えない。復元は F-11 の文が出て、そのまま、もう一度「Restore」を押すと戻せる。取り込みは、ファイルを選び直す案内が出る | 画、自 B「the fingerprints of the screens」 |
| F-29 | **データのファイルのほうが新しい**: `prep` のあと、下の手順で `items.json` に 1 件足し、`whole`。案内の手順 2・3 を行い、`items` の画面で「Use the file」 | 復元のあと、`items` はバックアップの 3 件で、`items.json` は 4 件のまま変わらない（`sha256sum`）。「Use the file」のあとは 4 件になる | 画・道（`t rows items`） |

```bash
# F-18〜F-23
start() { node "$W/t131.cjs" serve >> "$W/studio.log" 2>&1 & SP=$!; for i in $(seq 50); do curl -sf -o /dev/null "$S/index.html" && return; sleep 0.2; done; }   # Studio だけを起動する
prep() {                                        # データとバックアップを作り、そのあと 1 件足す
  fresh; node -e 'let s="title\n";for(let i=1;i<301;i++)s+="長文 "+i+"。"+"あ".repeat(200)+"\n";process.stdout.write(s)' > long.csv; t import many long.csv > /dev/null
  curl -s -o /dev/null -d 'name=前の人' $V/_sys/data/contacts.json; for e in items members many odd site contacts; do t export $e json > $e.json; t rows $e > $e.rows; done
  curl -s -o /dev/null -X POST "$S/_sys/studio/backups?project=t"; curl -s -o /dev/null -d 'name=あとの人' $V/_sys/data/contacts.json; t rows contacts > after.rows; }
whole() { stop; head -c 9000 /dev/urandom > "$D/_sys/data.db"; start; }                     # 全体を壊す
part() { stop; node -e 'const fs=require("fs"),f=process.env.D+"/_sys/data.db",b=fs.readFileSync(f),p=b.lastIndexOf("長文 150。")>>12<<12;b.fill(255,p,p+4096);fs.writeFileSync(f,b)'; start; }   # many の途中だけを壊す
deny() {                                        # 直接の要求。どの行にも、断った理由が出る
  B=$(ls "$D/_sys/backups" | tail -1); printf 'name\nA\n' > z.csv; t check items z.csv | grep エラー
  for r in "backups?project=t" "backups/delete?project=t" "backups/restore?project=t" "transfer/export?project=t&entity=many"; do
    curl -s -o /dev/null -w '%{redirect_url}\n' -d "backup=$B&entity=items&expect=x&format=csv" "$S/_sys/studio/$r" | sed 's/.*error=//;s/%20/ /g'; done
  for r in "records?project=t&entity=items" "records/update?project=t&entity=items&id=1" "records/delete?project=t&entity=items&id=1"; do
    curl -s -o /dev/null -w '%{redirect_url}\n' -d 'name=z' -d 'data-t-redirect=/data/entity.html' "$S/_sys/studio/$r" | sed 's/.*error=//;s/%20/ /g'; done; }
# F-29: node -e 'const f=process.env.D+"/_sys/data/items.json",a=JSON.parse(fs.readFileSync(f));a.push({id:"4",name:"もも",price:300});fs.writeFileSync(f,JSON.stringify(a))'; curl -s -o /dev/null $V/index.html; t rows items | wc -l（4 になってから whole）
# 戻ったかを比べる: for e in items members many odd site contacts; do t rows $e | cmp - $e.rows; done（F-21・F-22・F-23 の contacts は after.rows と）
```


## 9. G: パスワードと個人情報

試験用のパスワードは `DUMMY-PW-1`・`DUMMY-PW-2`。対象は、書き出したファイルと、取り込み・バックアップ・復元の画面。

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| G-01 | `for f in csv json; do t export members $f; done \| grep -c -e DUMMY-PW -e password` | `0`（値も列も無い） | 道 |
| G-02 | `printf 'id,name,会員の合言葉,password\na,佐藤 改,DUMMY-PW-9,DUMMY-PW-9\n' > p.csv` を選んだ確認の画面。`curl -s "<画面の URL>" \| grep -c DUMMY-PW` | `0`（画面に見えない部分も含む HTML 全体）。パスワードの列は取り込まないと出て、選び直せない | 道・画 |
| G-03 | `t import members p.csv mode=update`、続けて `mode=replace` | `a` の氏名だけが変わり、パスワードは `DUMMY-PW-1` のまま（どちらの取り込み方でも）。置き換えで消える `b` のパスワードは、レコードと一緒に消える | 道（`t rows members`） |
| G-04 | `members` に、パスワードの列が**無い** CSV と JSON、列がある CSV の新しい会員を `add` | パスワードは無い。どの場合も、確認の画面と結果の画面の両方に、フォームで入れる案内が出る。足すレコードが無いときと、パスワードの項目が無い種類では出ない | 道、自 P「new records have no password」、I「new records of data with a password」 |
| G-05 | JSON のキーが `Password`、入れ子の中、壊れた JSON | 値が、画面にもエラーの文にも出ない | 自 I「passwords are nowhere」、P「passwords and files」 |
| G-06 | 取り込み・書き出し・検索・復元を、成功と失敗の両方で行い、`grep -c -e DUMMY-PW -e p.csv -e 佐藤 studio.log` | `0`。ログに、ファイルの中身・ファイル名・検索の言葉・預かりの印が無い。URL とブラウザの履歴に、パスワードと、取り込んだファイルの値が出ない（検索欄に自分で入れた言葉は URL に出る） | 道、自 I「the log has nothing」 |
| G-07 | どの項目がパスワードか分からないとき（読み取れないページがある） | 書き出しと取り込みは、やめて理由を出す。検索は、せずに、すべてのレコードと理由を出す | 自 I「any field may be a password」 |
| G-08 | `members` を取り込んだあとの `_sys/data/members.json` | 変わらない（パスワードの項目がある種類は、ファイルに書かない） | 道、自 I「not written into its data file」 |
| G-09 | バックアップを作り、`curl -s -o /dev/null -w '%{http_code}' "$V/_sys/backups/<名前>"`。本番モード（`--dev` 無し）でも | 開けない（`403` か `404`） | 道、自 B「served to nobody」 |
| G-10 | `node $R/cli/index.js $D $W/out` と、Studio の「Export」 | 出力に `_sys/backups` も、バックアップの名前も無い | 道・画、自 B「nothing of a backup」 |
| G-11 | Studio からの公開で送るファイルの一覧 | 同じ | 自 B「nothing of a backup」 |
| G-12 | バックアップが 1 つ以上ある状態で、`git init -q $D; git -C $D add -A; git -C $D ls-files \| grep -c backups` | `0` | 道 |
| G-13 | 「Backups」の画面 | パスワードと個人情報がそのまま入ること、フォルダを人に渡す前に `_sys/backups` を消すことが書いてある | 画 |
| G-14 | G-02・G-03 のあとと、確認の画面を開いたままの状態で、`grep -rl DUMMY-PW-9 "${TMPDIR:-/tmp}"` | `p.csv` だけが出る（選んだファイルの写しが、ディスクに残らない） | 道 |
| G-15 | `curl -d 'name=甲&暗証番号=HIMITSU-1' $V/_sys/data/contacts.json; curl -H 'Content-Type: application/json' -d '{"name":"乙","連絡先":{"暗証番号":"HIMITSU-2","電話":"03-1"}}' $V/_sys/data/contacts.json` のあと、`contacts` の画面を開き、`curl -s "$S/data/entity.html?project=t&entity=contacts" \| grep -c HIMITSU`。`HIMITSU-1`・`HIMITSU-2`・`03-1` を検索する | `0`（画面に見えない部分も含む HTML 全体）。甲の値は「Hidden」、乙は `暗証番号` の部分だけが「Hidden」。`暗証番号` の列も、隠した値を中に含む `連絡先` の列も、並び替えできない（URL の `sort=` でも並びが変わらない）。値を隠していることが、画面の文で分かる。`HIMITSU` の検索はどちらも 0 件、`03-1` は 1 件。画面と検索の結果から、値の違いも分からない | 道・画、自 S「names and values that may be passwords」「the forms cannot be read」「a value that is hidden in part」 |
| G-16 | G-15 のあとの「Edit」→「Save」と、書き出し | 隠した値も、保存で消えない（`t rows contacts`）。書き出したファイルには入る（仕様のとおり） | 画・道 |
| G-17 | 写真のあるレコードを足し、書き出したままの CSV と JSON、`sed 's/x\.png/y.png/'` で写真の名前を変えた CSV を `update` で確かめる。`members` に、正しいパスワード（`DUMMY-PW-1`）と違うパスワードの列がある CSV | 値が無いか、今と同じなら、写真の注意は出ない（列の対応の表には「取り込まない」と出る）。書き換えた写真と、パスワードの列では出る。正しいパスワードでも違うパスワードでも、画面は同じ | 道、自 P「"Not imported" is only said」 |
| G-18 | `curl -H 'Content-Type: application/json' -d '{"name":"丙","ﾊﾟｽﾜｰﾄﾞ":"HIMITSU-3","ＰＡＳＳＷＯＲＤ":"HIMITSU-4","ログインPW":"HIMITSU-5","人数":{"passenger":"FUTSU-1"},"passenger数":"FUTSU-2"}' $V/_sys/data/contacts.json` のあと、G-15 と同じように見る。`fresh` のあと、`printf 'name,ﾊﾟｽﾜｰﾄﾞ,ＰＡＳＳＷＯＲＤ,ログインPW,passenger\nA,1,2,3,4\n'` の確認の画面も見る | `HIMITSU` は HTML 全体にも検索にも出ない。`FUTSU-1`・`FUTSU-2` は一覧に出て、検索で見つかる。確認の画面では、パスワードらしい名前の 3 列だけが、はじめから「Do not import」になっている | 道・画、自 S「names of passwords in full-width letters」、P「which names look like a password」「columns」 |

## 10. H: 信頼できないファイル・ほかのサイトからの要求・上限

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| H-01 | 値・見出し・ファイル名に `<b>x</b>`・`{items.name}`・`"` を入れて（ファイル名は `a"b.csv` も）確認の画面を開く | 文字のまま出る（`"` が `%22` にならない）。タグや式として働かない | 画、自 I「values with < >」、I「the words of the check」 |
| H-02 | JavaScript の内部の名前（オブジェクトのもとになるもの）と同じ名前の項目・見出し、`_` で始まる新しい見出し | 取り込まない。ほかのレコードにも Studio にも影響しない | 自 P「columns」、F「JSON:」 |
| H-03 | 下の手順（ほかのサイトからの要求。`Origin` と `Sec-Fetch-Site`） | どの行も、はじめの 2 つが `403`。1 件も変わらず、バックアップも増減しない | 道 |
| H-04 | 下の手順（`GET`） | どの行も、3 つ目が `403` | 道 |
| H-05 | 別のプロジェクト・別の種類の URL に、預かりの印を付け替える | 無効と出る。データは変わらない | 自 I「waiting files」 |
| H-06 | 下の手順（プレビュー。`--dev` の無い公開用のサーバーでも、`V` を変えて行う） | どの行も、4 つ目が `404`。画面のためのデータは、5 つとも `403` | 道 |

```bash
# H-03・H-04・H-06
c() { curl -s -o /dev/null -w '%{http_code} ' "$@"; }; Q='project=t&entity=items'
for r in "transfer/export?$Q" "transfer/import?$Q" "transfer/import/options?$Q&import=x" "transfer/import/run?$Q&import=x" "transfer/import/cancel?$Q&import=x" "backups?project=t" "backups/restore?project=t" "backups/delete?project=t" "records/sync?$Q"; do
  c -X POST -H 'Origin: http://other.example' "$S/_sys/studio/$r"; c -X POST -H 'Sec-Fetch-Site: cross-site' "$S/_sys/studio/$r"; c "$S/_sys/studio/$r"; c -X POST "$V/_sys/studio/$r"; echo "$r"; done
for f in browse import backups restore datafile; do c "$V/_sys/studio/$f.json?$Q"; done; echo
```

| ID | 上限（`t check items big.csv`） | ちょうど | 超えたとき |
|---|---|---|---|
| H-07 | 件数 50,000 | `big 50000 2`: 確認できる | `big 50001 2`: 理由が出る |
| H-08 | 列 200 | `big 2 200`: 確認できる | `big 2 201`: 理由が出る |
| H-09 | 見出しを除いて 1,000,000 セル（JSON は自 F「JSON:」） | `big 10000 100` と `big 5000 200`: 確認できる | `big 10000 100; echo n >> big.csv`（1 つだけ多い）と `big 10001 100`: 理由が出る |
| H-10 | 10 MB | `(echo name; head -c 10485755 /dev/zero \| tr '\0' '\n') > big.csv`（10,485,760 バイト）: 大きさの理由では断らない | 1 バイト増やす: 大きさの理由が出る |
| H-11 | JSON の 1 件あたり 200 項目（下の手順） | 200: 追加 1 | 201: 理由が出る |

```bash
# H-11
for n in 200 201; do node -p 'JSON.stringify([Object.fromEntries(Array.from({length:+process.argv[1]},(_,i)=>["f"+i,1]))])' $n > j.json; t check contacts j.json; done
```

超えたときは、どれも 1 件も変わらず、Studio は動き続ける。H-07 の「ちょうど」は「Import」まで行い、50,003 件になり、終わったあとも Data 画面が使えることを見る。

## 11. I: 1 件だけのデータ・データのファイル・アップロードしたファイル・外部のデータベース

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| I-01 | `t export site json > s.json`。`tel` を直して `t import site s.json` | `id` が無くても、その 1 件が更新される。取り込み方は選ばせない。1 件のまま | 道、自 I「data that holds one record」 |
| I-02 | `site` に 2 件の CSV | 取り込めない理由が出る | 道、自 P「data that holds one record」 |
| I-03 | `site` の CSV を直して取り込む。`_sys/data/site.json` も見る | 更新され、ファイルは 1 件のオブジェクトのまま | 道 |
| I-04 | `items` に取り込む（ファイルとデータがそろっている） | `_sys/data/items.json` も同じ内容になる。画面に食い違いは出ない | 道 |
| I-05 | プレビューのフォームで `items` を 1 件足してから取り込む | ファイルは変わらない。「データにはファイルに無い変更があります」の表示が出る | 道・画 |
| I-06 | 取り込んだあとで、復元する | ファイルは変わらない。食い違いの表示が出て、選べる。選ぶまで、戻した内容が使われる。プレビューで開いても、`stop; up` のあとでも、戻した内容のまま | 道・画、自 B「the data files stay」 |
| I-07 | I-06 のあと「Use the file」 | データがファイルの内容になる。直前の状態が「Before using the file」から戻せる | 画 |
| I-08 | 取り込みと書き込みの間に、ファイルを手で直す | 直した内容を上書きしない | 自 I「the file is left alone」 |
| I-09 | 写真のあるレコードを `update` と `replace` で取り込む | 写真はそのまま残る。写真の列は取り込まないと出る | 道・画 |
| I-10 | 写真のあるレコードを `replace` で消し、復元する | 確認の画面に、残るファイルの数が出る。`_sys/uploads` のファイルは消えない。戻すと写真も見える | 画 |
| I-11 | 写真のあるレコードのバックアップを作り、Data 画面の「Delete」で消してから「Restore...」 | 「Delete」のあと、`_sys/uploads` からファイルが無くなり、復元の画面に、見つからないファイルの数が出る。戻すと、レコードは戻り、写真は戻らない | 画、自 B「uploaded files that are gone」 |
| I-12 | 外部のデータベースにつないだ種類 | 書き出しだけができる。取り込みの欄は無く、理由が出る。要求を直接送っても取り込まない | 自 I「external database」 |
| I-13 | 外部につないだ種類があるときのバックアップと復元 | 入らない。外部のデータと、接続の設定は変わらない | 自 B「external database」 |
| I-14 | 今はフォームから送れない形の、保存済みの値（入れ子が 150 段、長さ 1,000,001 の一覧、`{"toString":"x"}`）を持つレコード | 一覧の画面が開き、CSV でも JSON でも書き出せる。ほかの行を取り込んでも（`add`・`update`）変わらない。置き換えたあとに復元すると、保存されていた文字のまま戻る | 自 I「stored values that no form can send now」 |

## 12. J: 検索・並び替え・ページ送り

`many`（120 件）の画面で行う。

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| J-01 | 開く、「Next」を 2 回、「Previous」 | 50・50・20 件。全体の件数と範囲が出る。はじめのページに「Previous」、最後のページに「Next」は無い。重なりも抜けも無い | 画、自 S「50 records」 |
| J-02 | 「記事 11」を検索 | 11・110〜119 の 11 件。検索の言葉が欄に残る。「Show all」で全件に戻る | 画 |
| J-03 | `items` で `ＲＥＤ`（全角の大文字） ／ `りんご 00123` ／ `リンゴ` ／ `zzz` を検索 | 2 件 ／ 1 件 ／ 0 件 ／ 0 件（全角と半角、大文字と小文字は同じ。空白で区切った言葉はすべて含む。ひらがなとカタカナは別）。0 件のときは、その説明が出る | 画 |
| J-04 | 列 `n` の名前を 1 回・2 回押す | 1 回目は 0, 1, 2 … と数の順。2 回目は逆 | 画 |
| J-05 | 作成日時・更新日時の列で並び替える（日時のあるレコードと無いレコードを混ぜる） | 昇順でも降順でも、日時の無いレコードが最後 | 画 |
| J-06 | 日時のほかの列に、値の無いレコード・数値・文字を混ぜて並び替える（`items` の `code`・`price` など） | プレビューのページに同じ `_sort`・`_order` を書いた一覧と、同じ順。値の無いレコード → 数値 → 文字（逆の順では反対） | 画 |
| J-07 | 検索・並び替え・2 ページ目のままで「Next」、「Edit」→「Save」、「Delete」 | 検索・並び・ページが残る | 画、自 S「stay on every link」 |
| J-08 | 最後のページの最後の 1 件を消す | 空のページにならず、前のページが出る | 自 S「the last record」 |
| J-09 | `members` で `DUMMY-PW-1` を検索。パスワードの列の名前 | 0 件。並び替えのリンクが無い。URL で指定しても、並びが変わらない | 画、自 S「passwords are neither」 |
| J-10 | 写真の列。ファイル名で検索 | 見つからない | 画 |
| J-11 | `{n}`・`"`・`&`・`%`の検索、`page=0`・`-1`・`abc`・`999` | 画面が壊れない。言葉は文字のまま扱う | 画、自 S「a search for braces」 |
| J-12 | D-32 のあとの `contacts` の一覧。`備考` で検索・並び替え、別の項目を「Edit」で直して「Save」 | `電話番号`・`備考` の列と値が出る。編集できないことと直し方が出て、「Edit」に入力欄は無い。検索で見つかる。保存しても値が残る。`items` のような英数字だけの種類には、列も案内も増えない | 画、自 S「a list with Japanese names」「odd names」 |
| J-13 | 検索の欄に、日本語で 200 文字・3,000 文字を入れて検索する（貼り付けも）。URL の `q=` を 201 文字にする。前後の空白、200 文字の境目の絵文字も | 欄には 200 文字まで。200 文字は検索できる。超えたら検索せず、全件と理由を出す。欄から入れたときは、何文字でも真っ白な画面にならない | 画・道、自 S「the words of a search」 |
| J-14 | `curl -H 'Content-Type: application/json' -d '{"name":"n","a\"b":"v1","{x}":"v3","<b>y</b>":"<b>v4</b>","備考 1":"v5"}' $V/_sys/data/contacts.json` のあと、一覧・`v3` の検索・各列の並び替え（`.` を含む名前は自動テストだけ） | 名前も値も文字のまま出て、画面も検索も並び替えも壊れない | 画、自 S「odd names」 |

## 13. K: スマートフォンの幅・JavaScript を切った状態

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| K-01 | 幅 375px と 320px で、データの種類・確認（変わる・追加・エラー・注意・20 列）・バックアップの一覧・復元の画面を開く。長い値と長い `id` も入れる | ページ全体が横にはみ出さない（`document.documentElement.scrollWidth <= innerWidth`。幅の広い表が、表の中だけで横に動くのはよい）。ボタンと選択が押せる。列の対応先の選択は、選んだ名前が読める。1280px と 1200px でも崩れない。どの幅でも、12 項目の種類の「Edit」「Delete」が、横に動かさなくても見える | 画 |
| K-02 | JavaScript を切って A-01〜A-09 を行う（Playwright の `javaScriptEnabled: false`。道具の都合で、A-01 のダウンロードのあとは新しいタブで続ける） | すべて同じ結果 | 画、自 S「by their forms alone」 |
| K-03 | キーボードだけで、確認 → 「Import」、バックアップ → 「Restore」 | 順に動けて、いまどこにいるかが見える（復元の画面のチェックボックスも）。入力欄と選択に、名前が付いている | 画 |
| K-04 | どの画面でも、開発者ツールの Console | エラーが出ない | 画 |
| K-05 | デスクトップアプリ（Electron、Linux）: 下の手順。保存のダイアログの代わりに、保存先を決めておく | 「Export CSV」「Export JSON」が、種類の分かる名前（`.csv`・`.json`）で保存され、中身は `t export` と同じ。どちらのあとも、画面は `entity.html` のまま | 道 |

```bash
# K-05
t export items csv > want.csv; t export items json > want.json; stop
mkdir -p el/.bracify/studio el/out; cp studio/data.db el/.bracify/studio/; : > el/lines
awk '/^```js k05.cjs$/{f=1;next} /^```$/{f=0} f' "$R/docs/test-specs/issue-131.md" > k05.cjs
HOME=$W/el BRACIFY_STUDIO_HOME=$W/el BRACIFY_TEST_RUN=$W/k05.cjs BRACIFY_TEST_OUT=$W/el/lines timeout 60 xvfb-run -a "$R/node_modules/.bin/electron" -r "$R/engine/tests/helpers/electron_hook.cjs" "$R/gui" --user-data-dir="$W/el/ud" --no-sandbox --disable-gpu > el/log 2>&1
cat el/lines; cmp want.csv el/out/*.csv && cmp want.json el/out/*.json && echo 同じ; fresh
```

```js k05.cjs
const out = process.env.W + '/el/out/', done = [];
exports.before = ({ app, say }) => app.on('session-created', (s) => s.on('will-download', (e, item) => { item.setSavePath(out + item.getFilename()); item.once('done', (_, state) => { done.push(state); say({ saved: item.getFilename(), state }); }); }));
exports.shown = async ({ app, window, js, go, sleep, say }) => {
  await go("location.href = '/data/entity.html?project=t&entity=items'");
  for (const label of ['Export CSV', 'Export JSON']) {
    const n = done.length; await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '${label}').click(); 1`);
    for (let i = 0; i < 50 && done.length === n; i++) await sleep(200);
    say({ label, page: new URL(window.webContents.getURL()).pathname });
  }
  app.exit(0);
};
```

## 14. L: 今までの機能が変わらないこと

| ID | 手順 | 期待する結果 | 確かめ方 |
|---|---|---|---|
| L-01 | 下の「すべての自動テスト」 | 失敗と取り消しは 0。スキップは環境によるもの（Windows 専用の 1 件、IPv6 の 2 件）だけで、この変更で増えていない | 自 |
| L-02 | `git -C $R diff --stat origin/main...HEAD -- '*/tests/*'` で、変わった既存のテストを読む | 変わった理由が、仕様の変更で説明できる。消した確認、緩めた確認が無い | 目 |
| L-03 | Data 画面の、レコードの作成・「Edit」・「Delete」、「Scaffold」と「Create inbox page」 | 今までと同じ。必須・型の検証も、ファイルへの書き込みも同じ | 画 |
| L-04 | 「Use the file」と「Save to the file」。画面を出したあとでデータを変えてから「Use the file」 | 今までと同じ結果で、前にバックアップが増える。データが変わっていたら、何も変えずに表示し直す | 画、自 B「"Use the file"」 |
| L-05 | 直接 `_sys/data/items.json` を書き換えて、プレビューを読み直す | 新しい内容になる。取り込み・復元のあとでも、`data-api.md` の「データのファイル」のとおり | 道・画 |
| L-06 | プレビューと公開用サーバーのフォーム送信・検索・一覧、`examples/bracify-books` | 今までと同じ | 自（L-01）、画 |
| L-07 | `origin/main` の版で作った `_sys/data.db` のプロジェクトを、この版で開く。そのあと `origin/main` の版で開く | どちらでも、データも接続の設定も同じ | 道（`t rows`） |
| L-08 | 新しい設定と環境変数（`git diff origin/main...HEAD` で `process.env` を探す） | 増えていない | 目 |
| L-09 | main の「項目名の番号と入れ子」の決まりとの組み合わせ: `curl -d 'name=番号&tags.0=a&tags.1=b&g.01=x&g.1e3=y' $V/_sys/data/contacts.json` のあと、`for f in csv json; do t export contacts $f > c.$f; t check contacts c.$f mode=update; done` | `tags` は一覧、`g` の `01`・`1e3` は名前として保存される（`t rows contacts`）。CSV も JSON も、取り込み直すと「変わらない」 | 道 |

```bash
export H=$W/home; mkdir -p "$H"                 # ほかの節と並べない（時間を測るテストがある）
( cd "$R" && HOME=$H BRACIFY_STUDIO_HOME=$H xvfb-run -a npm test ) > "$W/npm.log" 2>&1; echo "npm test: $?"
( cd "$R/engine" && HOME=$H BRACIFY_STUDIO_HOME=$H node --test tests/*.test.js ) > "$W/top.log" 2>&1; echo "直下のテスト: $?"
grep -hE '(tests|pass|fail|cancelled|skipped) [0-9]+$' "$W/npm.log" "$W/top.log"
```

## 15. M: 文書

| ID | 見るもの | 期待する結果 |
|---|---|---|
| M-01 | `docs/ja/data-transfer.md` と `docs/en/data-transfer.md` | 見出し・手順・表の行・注意・上限の数が 1 対 1 で同じ内容 |
| M-02 | この PR で変わるほかの文書（`README`・`data-api`・`database`・`files`・`project-structure`・`security`・`studio`）の ja と en | 同じ内容。「Data」の画面・バックアップについて、古い説明が残っていない |
| M-03 | 文書のリンクと見出しへのリンク | すべて開ける |
| M-04 | 文書に書かれたボタン・選択肢・表示の名前 | 画面の文字と 1 字も違わない |
| M-05 | `CHANGELOG.md` の英語と日本語 | 利用者の言葉で、同じ 4 つ（書き出しと取り込み・バックアップ・検索と 50 件ずつの表示・「Use the file」の前のバックアップ）と、動きが変わる点（50 件ずつ・「Edit」「Delete」がいちばん左・`電話番号` のような項目も出る・`data.db` が開けないときの案内）が書いてある。`_sys/backups` を渡す前に消す注意がある |
| M-06 | `docs/ja/data-transfer.md` を、初めて使う人のつもりで上から読んで操作する | コマンド・設定ファイル・JavaScript を使わずに、最後までできる |
| M-07 | 文書・コミット・コード | 個人情報と、本物のパスワードが無い |
| M-08 | 件数の入る文（復元で消える件数、見つからないファイル、残るファイル、エラーの数、バックアップの数）を、1 件と 2 件で見る。並び替えできる列の名前 | 1 件のときは単数形（1 record）、2 件のときは複数形。並び替えできる列は、押せると見て分かる（自 B「one or more」、I「the words of the check」も） |

## 16. N: この環境では確かめられないもの（リリースの前に実機で見る）

結果は「未確認」と記録する。合格にしない。

| ID | 環境 | 手順と期待する結果 |
|---|---|---|
| N-01 | Windows の Excel（日本語） | `items` と `odd` の CSV をダブルクリックで開く。文字化けせず、列が分かれ、式が 1 つも計算されない。日付の列は日付として並び替えられる |
| N-02 | 同じ | 何も直さず「CSV UTF-8（コンマ区切り）」で保存し、`update` で取り込む。`'` の付いたセルが 1 つも変わらない。日付が `2026/12/25` の形になっていても「変わらない」になる |
| N-03 | 同じ | ただの「CSV」（Shift_JIS）で保存し、取り込む。文字化けしない（Shift_JIS に無い文字は `?` に変わり、「変わる」例に出る） |
| N-04 | 同じ | 32,767 文字を超える文章のある表を保存し直して取り込む。切れた文章がエラーになる |
| N-05 | 地域の設定が米国・英国の Excel | N-02 と同じ。「Date order」を選ぶと日付が正しく読める |
| N-06 | Mac の Excel、Numbers、Google スプレッドシート | N-01・N-02 と同じ |
| N-07 | Windows と macOS の Studio | A の全項目。プレビューの起動中でも、バックアップの作成・復元・削除と、古いバックアップの整理ができる。`_sys/backups` をエクスプローラーで開いたままでもよい。F-18〜F-23 の案内どおりに `data.db` を移して戻せる |
| N-08 | デスクトップアプリ（Windows と macOS はすべて。Linux は、ダイアログの表示） | 「Export CSV」「Export JSON」で保存のダイアログが出て、選んだ場所に正しい名前と中身で保存される。取り消すと、何も残らず画面はそのまま。ファイルを選ぶダイアログから取り込める |
| N-09 | スマートフォンの実機 | K-01 の画面 |
| N-10 | 本物の外部のデータベースと、本物の公開先のサーバー | I-12・I-13・G-11。公開し直しても、サーバーで受け付けたデータは変わらない |

## 17. 仕様との対応

| 仕様の節 | 項目 |
|---|---|
| データを書き出す、書き出さないもの、CSV の形、先頭に「'」が付くセル | A-01, A-02, B, G-01, G-07 |
| 書き出した表を直して戻す | A, B-12, C-08, D-06, D-11〜D-14, D-20, D-21, D-27, D-28, D-30, D-35, N-01〜N-06 |
| データを取り込む | A-03〜A-05, A-11, E-01〜E-14 |
| 取り込み方 | C |
| 列と項目の対応 | D-01〜D-05, D-31〜D-34, D-36, G-02〜G-05, G-17, I-09 |
| 値の変換 | B-04, D-07〜D-26 |
| 取り込めるファイルの大きさ | H-07〜H-11 |
| 1 件だけのデータ ／ データのファイルがあるとき | I-01〜I-03 ／ I-04〜I-08, G-08 |
| バックアップを作る ／ 復元する | F-01, F-02, F-12, F-13, F-15, E-10, E-11, E-13 ／ A-07〜A-09, F-03〜F-11, F-14, F-28, I-06, I-07, I-14 |
| バックアップに入らないもの ／ 置き場所と取り扱い | F-16, I-10, I-11, I-13 ／ F-08, F-13, F-17, F-26, F-27, G-09〜G-13 |
| データのファイルが開けないとき | F-18〜F-25, F-29 |
| レコードを探す | J, G-07, G-15, G-16, G-18 |
| 外部のデータベース ／ 公開したサイトのデータ | I-12, I-13 ／ H-06, N-10 |
| `security.md`・`studio.md` の変更 | B-11, H-01〜H-06, G-06, G-14 |

## 18. 最終 QA の範囲

3 周目で変えた所、main の取り込みで影響する所、データを失わないことに関わる所の 46 項目だけを行う。前の周（`a8def76`）で合格し、そのあとコードが変わっていない項目は、やり直さない。すべての自動テスト（L-01）は、main を取り込んだあとに 1 回だけ動かす。

| 確かめること | 項目 |
|---|---|
| 取り込みは全件か 0 件か、確認の画面、途中の失敗とプログラムの停止 | E-01〜E-08, E-13, C-03, D-05 |
| 自動のバックアップを作れないときは中止する | E-10, E-11, F-17 |
| 復元に失敗したら元のまま、古い画面、一覧に無いバックアップ | F-09, F-10, F-11, F-28 |
| パスワードを出さない・失わない | G-01, G-02, G-03, G-09, G-15 |
| CSV の往復 | B-01, B-04 |
| `data.db` が壊れた・開けないとき、壊れていないとき | F-18〜F-23, F-25, F-29 |
| main の取り込みの影響（ページの表示、項目名の決まり、依存の更新） | H-01, I-14, K-05, L-09 |
| 今までの機能（L 節の残り） | L-01〜L-08 |
| 変えた文書の日本語と英語 | M-01 |

# テスト仕様書: キーワード検索 `_q` / `_q_in` と、ローカルモードの条件をサーバーにそろえる（#125）

## 1. 目的と対象

`_q`・`_q_in` のキーワード検索が、サーバー・ローカルモード・静的な書き出し・フィードで同じ規則で動き、訪問者が非公開の値を検索で当てられないことを確かめる。あわせて、ローカルモードの条件と並び替えがサーバーと同じになること、サーバーとフィードの今までの結果が変わらないこと、仕様どおり残る違いが書いてあるとおりであることを確かめる。

- 期待結果のもと: 仕様案（以下「仕様」。節番号は仕様のもの）と この PR の `docs/ja/`。実装からは作っていない。
- 対象外: 仕様 13 節の「範囲外で見つけた問題」の修正（`_sort={?sort}` からの推測など）、関連データの検索、表記ゆれ。

## 2. 前提

### 2.1 環境

Node.js 20 以上、`npm install` 済み、Playwright（Chromium。どのフォルダからでも `require('playwright')` で使えること）。コマンドは bash。プロジェクトはリポジトリの外の一時フォルダに作る。4600・4610・4700・4800 番のポートが空いていること。

```bash
export R=/home/user/Bracify-125                 # 確かめる版
export MD=$R/docs/test-specs/issue-125.md
W=$(mktemp -d); D=$W/site; P=4600; B=http://localhost:$P
BASE=$W/base; mkdir $BASE                       # 変更前の版（origin/main。51f5532）
git -C $R archive 51f5532 | tar x -C $BASE && ln -s $R/node_modules $BASE/node_modules
awk '/^```js t125.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/t125.cjs
for f in local load order; do awk '/^```js '$f'.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/$f.cjs; done

PID=
stop() { [ -z "$PID" ] || { kill $PID; wait $PID 2>/dev/null; PID=; }; }
pg() { echo '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><link data-t-source="a" href="_sys/data/a.json?'$2'"><script src="bracify.js"></script></head><body><p>{a._total}件</p><b data-t-list="a">{a.title}</b></body></html>' > $D/$1.html; }
fresh() {                                       # 作り直し: 止める → 消す → 2.3 のファイル → エンジン → 足すページ → 開発モードで起動
  stop; rm -rf $D; node $W/t125.cjs init $D; cp $R/engine/lib/engine.cjs $D/bracify.js
  pg fixed '_q=入門&_q_in=title'; pg all '_q={?q}'; pg bare '_q={?}'; pg in '_q=入門&_q_in={?in}'
  mkdir -p $D/posts; sed -e 's#action="search.html"#action="/posts/search.html"#' -e 's#src="bracify.js"#src="../bracify.js"#' $D/search.html > $D/posts/search.html
  node $R/engine/start.cjs $D $P --dev > $W/server.log 2>&1 & PID=$!
  until curl -s -o /dev/null $B/search.html; do sleep 0.3; done
}
fresh
```

11 節からは上から順に行う。データを変えた項目の後（D-05 の後、W-07 の後、T-05 の前）では、必ず `fresh` を呼ぶ（サーバーを動かしたままファイルだけを作り直しても、`data.db` は元に戻らない）。すべて終わったら `stop` で止める。

### 2.2 スクリプト

`t125.cjs` は、この仕様書の表のうち「条件」の欄が `` `a?_q=入門` `` の形の行を、すべて本物の経路で動かし、「結果」の欄と比べて `OK` / `NG`（実際の値付き）を出す。1 行ごとに、その条件の `data-t-source` を 1 つ書いたページを作り、表示された文字を読む。

```bash
node $W/t125.cjs $R                    # サーバー（開発モード）とローカルモードの両方: 395
node $W/t125.cjs $R C- O-01            # ID の先頭で選ぶ
MODE=prod  node $W/t125.cjs $R         # 本番モードのサーバー（未ログイン）: 219
MODE=admin node $W/t125.cjs $R         # 本番モードのサーバー（管理者でログイン）: 219
MODE=cli   node $W/t125.cjs $R         # CLI ビルド（URL の値を使う行は除く）: 181
MODE=mock  node $W/t125.cjs $R         # CLI ビルド。データを mock-data.json に置く（同じ行を除く）: 153
MODE=base  node $W/t125.cjs $BASE C- O- P- R- G-   # 変更前のサーバー（互換性。5 つの表がすべて OK になること）: 78
```

`#` の後の数は、動く条件の数（最後の行が `dev: 395 / 395 OK` のようになる）。違う数なら、選ばれていない行がある。

```js t125.cjs
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { execFileSync } = require('child_process');
const [, me, first, ...only] = process.argv, MODE = process.env.MODE || 'dev';
const md = fs.readFileSync(process.env.MD, 'utf8');
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const init = (d) => { for (const [, f, s] of md.matchAll(/^```(?:json|html|xml) (\S+)\n([\s\S]*?)^```$/gm)) write(path.join(d, f), s); };
if (first === 'init') { init(only[0]); process.exit(); }
const say = console.log; console.log = console.warn = console.error = () => {};
const sqlite3 = require(first + '/node_modules/sqlite3'), { JSDOM } = require(first + '/node_modules/jsdom');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
// [xx×3] は xxxxxx、[f#,×3] は f1,f2,f3,
const grow = (s) => s.replace(/\[([^\]]*)×(\d+)\]/g, (_, x, n) => Array.from({ length: +n }, (_, i) => x.replace('#', i + 1)).join(''));
const rows = md.split('\n').map((l) => l.split('|').map((c) => c.trim())).filter((c) => /^[A-Z]-\d+$/.test(c[1]) && /^`\w+\?/.test(c[2]))
  .filter((c) => !only.length || only.some((p) => c[1].startsWith(p))).map((c) => {
    const want = {};
    for (const [, side, v] of c[3].matchAll(/([SL]:)? ?`([^`]*)`/g)) for (const s of side ? [side[0]] : ['S', 'L']) want[s] = v;
    return c[2].split('<br>').map((x, i) => {
      const [cond, url] = [...x.matchAll(/`([^`]*)`/g)].map((m) => grow(m[1])), [, name, q] = /^(\w+)\?(.*)$/.exec(cond);
      return { id: c[1], file: `${c[1]}-${i + 1}.html`, name, q, url, want };
    });
  }).flat();
const read = (doc) => {
  const list = [...doc.querySelectorAll('b')].map((e) => e.textContent.trim()).filter((s) => s && !s.includes('{'));
  const n = doc.querySelector('u').textContent.trim(), id = doc.querySelector('i')?.textContent.trim();
  return `${id && !doc.querySelector('s') ? `{${id}}` : list.join(' ') || '-'} /${n}`; // 一覧には _length がある（s）
};
(async () => {
  const d = path.join(fs.mkdtempSync(os.tmpdir() + '/t125-'), 'site'); init(d);
  const feed = http.createServer((q, r) => r.end(fs.readFileSync(d + '/feed.xml'))); await new Promise((r) => feed.listen(0, '127.0.0.1', r));
  const href = (r) => (r.name === 'feed' ? `http://127.0.0.1:${feed.address().port}/feed.xml?` : `_sys/data/${r.name}.json?`) + r.q;
  for (const r of rows) write(`${d}/${r.file}`, `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><link data-t-source="${r.name}" href="${esc(href(r))}"></head>
<body><u>{${r.name}._total}</u><p><b data-t-list="${r.name}">{${r.name}.id}</b></p><i data-t-if="${r.name}.id">{${r.name}.id}</i><s data-t-if="${r.name}._length:gt=0"></s></body></html>`);
  let ng = 0, n = 0;
  const check = (r, side, got) => { n++; if (got !== r.want[side]) { ng++; say(`NG ${r.id} ${side} ${r.name}?${r.q.slice(0, 80)}\n   実際 ${got}\n   期待 ${r.want[side]}`); } };
  if (MODE === 'cli' || MODE === 'mock') {
    const side = MODE === 'cli' ? 'S' : 'L';
    if (MODE === 'mock') write(d + '/mock-data.json', JSON.stringify(Object.fromEntries(fs.readdirSync(d + '/_sys/data').map((x) => [x.slice(0, -5), JSON.parse(fs.readFileSync(`${d}/_sys/data/${x}`))]))));
    execFileSync('node', [first + '/cli/index.js', d, d + '-out'], { stdio: 'ignore' });
    for (const r of rows) if (!r.url && !/{(\?|_sys)/.test(r.q) && r.name !== 'feed' && r.want[side]) check(r, side, read(new JSDOM(fs.readFileSync(`${d}-out/${r.file}`, 'utf8')).window.document));
  } else {
    if (MODE === 'prod' || MODE === 'admin') process.env.BRACIFY_ADMIN_PASSWORD = 'password-1234';
    const s = new (require(first + '/engine/server/index.cjs'))(0, () => {}, { sqlite3, dev: MODE === 'dev' || MODE === 'base' });
    s.feedOptions = { isAllowedAddress: () => true }; await s.setCurrentProjectPath(d);
    const o = `http://localhost:${await s.start()}`; let cookie = '';
    if (MODE === 'admin') cookie = (await fetch(o + '/_sys/auth/login', { method: 'POST', redirect: 'manual', headers: { Origin: o }, body: new URLSearchParams({ password: 'password-1234' }) })).headers.get('set-cookie').split(';')[0];
    for (const r of rows) if (r.want.S) check(r, 'S', read(new JSDOM(await (await fetch(`${o}/${r.file}${r.url ? '?' + r.url : ''}`, { headers: { cookie } })).text()).window.document));
    if (MODE === 'dev') for (const r of rows) if (r.want.L) {
      const p = require(first + '/examples/tests/local-helpers.cjs').bootLocal({ root: d, page: r.file, query: r.url });
      await p.ready(); check(r, 'L', read(p.doc)); p.cleanup();
    }
  }
  say(n ? `${MODE}: ${n - ng} / ${n} OK` : 'NG 動かした行がありません'); process.exit(ng || !n ? 1 : 0);
})();
```

### 2.3 テストデータ

`a.json` は `id` の文字の順（`1, 10, 2, …, 9`）に並べてある。`b.json` は `id`・`title`・`name` だけを同じ値にして、順を変えたもの。3 の `title` の「ガ」は「カ」＋濁点（U+3099）の 2 文字、2 の `title` は半角カナ。

```json _sys/data/a.json
[
{"id":"1","g":"共通","title":"Bracify 入門","body":"HTML だけで作る","name":"Apple","tags":["red","blue"],"year":2026,"open":true,"meta":{"isbn":"X1","n":5},"f":0.30000000000000004,"entity":"z"},
{"id":"10","g":"共通","title":"ＡＢＣ１ ガイド","body":"入門 100%","name":"banana","tags":["red"],"year":5,"open":false,"meta":{"isbn":"x2","n":10},"f":0.00001},
{"id":"2","g":"共通","title":"ｶﾞﾗｽ細工","body":"a*b","name":"Cherry","tags":[],"year":"10","open":"true","f":1e19},
{"id":"3","g":"共通","title":"カ\u3099ム","body":"a%b {x}","name":null,"year":null,"a.b":"flat"},
{"id":"4","g":"共通","title":"㈱山田 Straße","body":"a_b \"c\": -d, e & f=g #h +i","name":"apple","year":10,"meta":"str"},
{"id":"5","g":"共通","title":"がらす","body":"café","year":"5abc","x":"a😀b"},
{"id":"6","g":"共通","title":"Cafe İstanbul","body":"波〜線","x":"a～b"},
{"id":"7","g":"共通","title":"ısı","body":"全角～","year":-3},
{"id":"8","g":"共通","title":"深い","deep":{"a":{"a":{"a":{"a":{"a":{"a":{"a":"LV8"}}}}}}},"deep9":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":"LV9"}}}}}}}}},
{"id":"9","g":"共通","title":"添付","photo":{"url":"/_sys/files/AAAAAAAAAAAAAAAAAAAAAA","name":"neko.png"},"link":{"url":"/x","name":"inu.png"},"_note":"x","_created_at":"2026-12-11T00:00:00.000Z"}
]
```

```json _sys/data/b.json
[{"id":"5","title":"がらす"},{"id":"10","title":"ＡＢＣ１ ガイド","name":"banana"},{"id":"3","title":"カ\u3099ム","name":null},{"id":"1","title":"Bracify 入門","name":"Apple"},
{"id":"9","title":"添付"},{"id":"2","title":"ｶﾞﾗｽ細工","name":"Cherry"},{"id":"8","title":"深い"},{"id":"4","title":"㈱山田 Straße","name":"apple"},{"id":"7","title":"ısı"},{"id":"6","title":"Cafe İstanbul"}]
```

非公開の項目のデータ。`m` は通知しないフォーム、`n` は通知するフォーム（`data-t-notify`）、`z` は `name="{f.name}"` のパスワードの欄がある。`y` は `name="[pw]"`、`v` は `name=".pw"` の欄がある。`m` の非公開の欄は、`forms.html` のほか、別のページ（`forms2.html`）、その部品（`_parts/secret.html`）、フォームの外（`form="mf"`）に分けてある。`user[pw]`・`a[b` は、JSON などでそのままのキーで保存された場合の値も入れてある。`d` は、空の文字・値なし・数値・文字の並び替え用、`one` は 1 件だけのデータ。

```json _sys/data/m.json
[
{"id":"m1","name":"佐藤","email":"sato@example.com","password":"himitsu1","photo":"neko-himitsu","meta":{"pin":"4649x","memo":"公開"},"meta.pin":"dotted9","user":{"pw":"abcd7","nick":"たろう"},"pw_1":"efgh7","pwx":"外側","list":[{"key":"ijkl7","label":"札"}],"acct":{"pw_1":"mnop7","label":"名義"},"part":"part7","outer":"outer7","codes":["codes7"],"user[pw]":"raw71","a[b":"raw72","a":"raw73","acct.pw_1":"raw74"},
{"id":"m2","name":"鈴木","email":"suzuki@example.com","password":"himitsu2"}
]
```

```json _sys/data/n.json
[{"id":"n1","name":"佐藤","password":"himitsu1","photo":"neko-himitsu"},{"id":"n2","name":"鈴木","password":"himitsu2"}]
```

```json _sys/data/z.json
[{"id":"z1","title":"公開"}]
```

```json _sys/data/y.json
[{"id":"y1","title":"公開"}]
```

```json _sys/data/v.json
[{"id":"v1","title":"公開"}]
```

```json _sys/data/d.json
[{"id":"1","s":"x"},{"id":"2","s":""},{"id":"3"},{"id":"4","s":5}]
```

```json _sys/data/one.json
{"title":"A"}
```

```html forms.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"></head><body>
<form method="POST" enctype="multipart/form-data" action="/_sys/data/m.json"><input name="name"><input type="file" name="photo">
<input type="password" name="meta.pin"><input type="password" name="user[pw]"><input type="password" name="pw_{i}"><input type="password" name="list.key"><input type="password" name="acct.pw_{i}"></form>
<form method="POST" enctype="multipart/form-data" action="/_sys/data/n.json" data-t-notify><input name="name"><input type="password" name="password"><input type="file" name="photo"></form>
<form method="POST" action="/_sys/data/z.json"><input name="title"><input type="password" name="{f.name}"></form>
<form method="POST" action="/_sys/data/y.json"><input type="password" name="[pw]"></form>
<form method="POST" action="/_sys/data/v.json"><input type="password" name=".pw"></form>
</body></html>
```

```html forms2.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"></head><body>
<form id="mf" method="POST" action="/_sys/data/m.json"><input type="password" name="password"><input type="password" name="codes[]"><input type="password" name="a[b"><div data-t-include="_parts/secret.html"></div></form>
<input form="mf" type="password" name="outer"></body></html>
```

```html _parts/secret.html
<input type="password" name="part">
```

検索ページ（docs の例と同じ形）、フォルダを選ばずに開くページ、英語のページ、1 件だけのデータのページ、フィード。

```html search.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>検索</title>
<link data-t-source="a" href="_sys/data/a.json?_q={?q}&_q_in=title,body&_limit=20"><script src="bracify.js"></script></head>
<body><a id="link" href="search.html?q=入門">入門を探す</a>
<form method="GET" action="search.html"><input type="search" name="q" maxlength="200"><button>検索</button></form>
<div id="r" data-t-if="_sys.query.q"><p>{a._total}件見つかりました</p><ul><li data-t-list="a">{a.title}</li></ul></div></body></html>
```

```html mock.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>検索</title>
<link data-t-source="a" href="_sys/data/a.json?_q={?q}&_q_in=title,body&_limit=20"><script src="bracify.js"></script></head>
<body><form method="GET" action="mock.html"><input type="search" name="q" maxlength="200"><button>検索</button></form>
<div id="r" data-t-if="_sys.query.q"><p>{a._total}件見つかりました</p><ul><li data-t-list="a">{a.title}</li></ul></div>
<script>Bracify.mock('a',[{"id":"1","title":"Bracify 入門"},{"id":"10","title":"ＡＢＣ１ ガイド","body":"入門 100%"},{"id":"5","title":"がらす"}])</script></body></html>
```

```html en.html
<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"></head><body><form method="POST" action="/_sys/data/a.json?_method=DELETE&_q=apple&id=1"><button>x</button></form></body></html>
```

```html one.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><link data-t-source="one" href="_sys/data/one.json?_q=zzz"><script src="bracify.js"></script></head><body><p>[{one.title}]</p></body></html>
```

```xml feed.xml
<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>
<item><guid>f1</guid><title>banana お知らせ</title><link>https://ex.org/1</link></item>
<item><guid>f2</guid><title>Apple</title><link>https://ex.org/2</link><pubDate>Mon, 05 Jan 2026 09:00:00 +0900</pubDate></item>
<item><guid>f3</guid><title>cherry お知らせ</title><link>https://ex.org/3</link></item>
<item><guid>f4</guid><link>https://ex.org/4</link></item></channel></rss>
```

### 2.4 書き方

| 書き方 | 意味 |
|---|---|
| `` `a?_q=入門` `` | `href="_sys/data/a.json?_q=入門"`。`feed?` は上のフィード。`%` と空白は `%25`・`%20` で書く |
| `` `…` ← `q=x` `` | ページの URL に `?q=x` を付けて開く |
| 条件の欄の `<br>` の改行 | 条件が 2 つ以上ある項目。どの条件でも同じ「結果」になること |
| `[入門%20×66]`、`[f#,×49]` | くり返し。`#` は 1 からの番号 |
| `` `1 10 /2` `` | 出た `id` がこの順で、`{a._total}` が 2。0 件は `- /0`。`{1} /10` は 1 件のデータ（`_limit=1`）になること |
| `S:` ／ `L:` | サーバーだけ ／ ローカルモードだけの結果。付いていなければ、どちらも同じ結果 |

「確認」の欄: **表** = `t125.cjs`、**H** = curl や node、**画** = Playwright の画面操作、**自** = 自動テスト、**目** = 読んで確かめる。欄の無い表は、すべて **表**。

合否: 期待結果がすべて成り立てば合格。違えば不合格とし、実際の値を記録する。

## 3. `_q` の規則（仕様 3.1）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| K-01 | `a?_q=入門&_q_in=title,body` | `1 10 /2` | `title` でも `body` でも見つかる |
| K-02 | `a?_q=Bracify%20作る&_q_in=title,body` | `1 /1` | 語が別の項目にあってもよい |
| K-03 | `a?_q=作る%E3%80%80Bracify`<br>`a?_q=%0A作る%09Bracify+HTML` | `1 /1` | 語順は関係ない。全角空白で分ける<br>タブ・改行・`+` で分ける |
| K-04 | `a?_q=Bracify%20ガイド`<br>`a?_q=入門HTML&_q_in=title,body`<br>`a?_q=redblue&_q_in=tags` | `- /0` | 1 語でも無ければ一致しない<br>項目の境目をまたがない<br>配列の要素の境目をまたがない |
| K-05 | `a?_q=入門%20入門%20入門` | `1 10 /2` | 同じ語は 1 つにまとまる |
| K-06 | `a?_q=red%20blue&_q_in=tags` | `1 /1` | 語ごとに別の要素でよい |
| K-07 | `a?_q=ｂｒａｃｉｆｙ` | `1 /1` | 全角の英字、大小 |
| K-08 | `a?_q=abc1` | `10 /1` | 値の側が全角 |
| K-09 | `a?_q=ガ`<br>`a?_q=ｶﾞ`<br>`a?_q=カ%E3%82%99` | `10 2 3 /3` | 半角カナ、分かれた濁点（値の側）<br>半角カナ（語の側）<br>分かれた濁点（語の側） |
| K-10 | `a?_q=カ` | `- /0` | `カ` は `ガ` に一致しない |
| K-11 | `a?_q=(株)山田`<br>`a?_q=STRASSE` | `4 /1` | `㈱`<br>`ß` ＝ `ss` |
| K-12 | `a?_q=ガラス` | `2 /1` | ひらがな（5）は別 |
| K-13 | `a?_q=cafe` | `6 /1` | `é`（5）は別 |
| K-14 | `a?_q=CAFE%CC%81` | `5 /1` | 分かれたアクセント |
| K-15 | `a?_q=istanbul` | `- /0` | `İ` は `i` と別 |
| K-16 | `a?_q=isi` | `7 /1` | `ı` は `i` と同じ |
| K-17 | `a?_q=〜` | `6 /1` | 波ダッシュ |
| K-18 | `a?_q=～` | `6 7 /2` | 全角チルダ（6 は `x`） |
| K-19 | `a?_q=*` | `2 /1` | `*` はただの文字 |
| K-20 | `a?_q=%25` | `10 3 /2` | `%` はただの文字 |
| K-21 | `a?_q=a_b`<br>`a?_q="c":%20-d,` | `4 /1` | `_` はただの文字<br>`"` `:` `-` `,` はただの文字 |
| K-22 | `a?_q=入門&open=true` | `1 /1` | ほかの条件と AND |
| K-23 | `a?_q=入門&_limit=1` | `{1} /2` | `_total` は `_limit` の前の件数 |
| K-24 | `a?_q=入門&_limit=5&_offset=1` | `10 /2` | `_offset` も同じ |
| K-25 | `a?_q=入門&_sort=title&_order=desc` | `10 1 /2` | 並びは `_sort` |
| K-26 | `a?_q=ガラス&_q=入門` | `1 10 /2` | 重複は最後のもの |
| K-27 | `a?_q=共通&_limit=3&_offset=3` | `3 4 5 /10` | 全件が一致するとき、`_q` の無い一覧（P-06）と同じページ |
| K-28 | `a?_q=共通&_sort=name&_order=desc&_limit=6` | `10 4 2 1 3 5 /10` | 同じ値どうしの順も `_q` の無い一覧と同じ |

## 4. `_q_in` の規則（仕様 3.2）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| I-01 | `a?_q=X1`<br>`a?_q=X1&_q_in=`<br>`a?_q=X1&_q_in=%20,%20,`<br>`a?_q=X1&_q_in={?in}` | `1 /1` | 省略: 入れ子の文字も調べる<br>空は省略と同じ<br>空白とカンマだけは省略と同じ<br>未解決は省略と同じ |
| I-02 | `a?_q=red` | `1 10 /2` | 省略: 配列の中の文字も調べる |
| I-03 | `a?_q=2026` | `- /0` | 省略: 数値（1）と `_created_at`（9）は調べない |
| I-04 | `a?_q=10` | `10 2 /2` | 省略: 文字の `100%` と `"10"` だけ。`id` の 10 と数値の 10（4）は対象外（10 は `body` で一致） |
| I-05 | `a?_q=10&_q_in=year` | `2 4 /2` | 数値の項目を名指し |
| I-06 | `a?_q=10&_q_in=id` | `10 /1` | `id` を名指し |
| I-07 | `a?_q=作る&_q_in={?in}` ← `in=title` | `- /0` | 訪問者が項目を選べる（`body` は調べない） |
| I-08 | `a?_q=入門&_q_in=%20title%20,%20body%20` | `1 10 /2` | 前後の空白を除く |
| I-09 | `a?_q=入門&_q_in=title%20body` | `- /0` | 区切りはカンマだけ |
| I-10 | `a?_q=x&_q_in=meta.isbn` | `1 10 /2` | 入れ子を名指し |
| I-11 | `a?_q=5&_q_in=meta` | `1 /1` | オブジェクトを名指し（中の数値も調べる） |
| I-12 | `a?_q=str&_q_in=meta` | `4 /1` | レコードごとに型が違ってもよい |
| I-13 | `a?_q=2026&_q_in=title,_created_at,_updated_at`<br>`a?_q=入門&_q_in=nothing` | `- /0` | 日時は名指ししても対象外<br>知らない項目だけなら 0 件 |
| I-14 | `a?_q=入門&_q_in=nothing,title` | `1 /1` | 知らない項目は無視 |
| I-15 | `a?_q_in=title` | `1 10 2 3 4 5 6 7 8 9 /10` | `_q` が無ければ何もしない |
| I-16 | `a?_q=true&_q_in=open` | `2 /1` | 文字の `"true"` だけ。真偽値は対象外 |
| I-17 | `a?_q=null&_q_in=name`<br>`a?_q=neko`<br>`a?_q=neko&_q_in=photo`<br>`a?_q=neko&_q_in=photo.name` | `- /0` | `null` は対象外<br>ファイルの値は対象外（省略）<br>ファイルの値は対象外（名指し）<br>ファイルの中の項目を名指ししても同じ |
| I-18 | `a?_q=inu` | `9 /1` | ファイルでない `url` のオブジェクトは調べる |
| I-19 | `a?_q=flat&_q_in=a.b`<br>`a?_q=function&_q_in=constructor,toString,__proto__` | `- /0` | 点は入れ子の規則（名前に点のある項目は名指しできない）<br>JavaScript の組み込みの名前 |
| I-20 | `a?_q=red&_fields=title,tags,year` | `1 10 /2` | `_fields` の項目の中を調べる |
| I-21 | `a?_q=2026&_fields=title,tags,year`<br>`a?_q=10&_fields=title`<br>`a?_q=作る&_fields=title` | `- /0` | 数値は `_fields` に書いても対象外<br>`_fields` があっても `id` は対象外<br>`_fields` の外（`body`）は調べない |
| I-22 | `a?_q=作る&_q_in=body&_fields=title` | `1 /1` | `_q_in` に書けば調べる |
| I-23 | `a?_q=X1&_fields=title,meta.isbn`<br>`a?_q=入門&_fields=,` | `- /0` | `_fields` は最上位の名前だけ<br>名前の無い `_fields` |
| I-24 | `a?_q=X1&_fields=meta` | `1 /1` | `_fields` に書いた項目の中は調べる |
| I-25 | `a?_q=入門&_fields=`<br>`a?_q=入門&_fields={?f}` | `1 10 /2` | 空の `_fields` は無いのと同じ<br>未解決の `_fields` も同じ |

## 5. 境界と、訪問者の入力（仕様 5）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| B-01 | `a?_q={?q}`<br>`a?_q={?q}` ← `q=`<br>`a?_q={?q}` ← `q=%20%E3%80%80%09` | `1 10 2 3 4 5 6 7 8 9 /10` | `?q` が URL に無い<br>空<br>空白だけ |
| B-02 | `a?_q={?q}&open=true` | `1 2 /2` | 未解決なら、ほかの条件だけ |
| B-03 | `a?_q={?q}` ← `q=a&q=作る` | `1 /1` | URL の重複は最後のもの |
| B-04 | `a?_q={?q}` ← `q=%7Bx%7D`<br>`a?_q={?q}` ← `q={x}` | `3 /1` | `{x}` は文字として探す（無視して全件にしない）<br>URL に `{ }` をそのまま書いた場合 |
| B-05 | `a?_q={?q}` ← `q=a%7Bb%7Dc`<br>`a?_q=red&_q_in={?in}` ← `in=%7Bx%7D` | `- /0` | 語の途中の `{ }` も文字として探す<br>`_q_in` の `{x}` は知らない項目 |
| B-06 | `a?_q={?q}` ← `q=%26%20f%3Dg%20%23h%20%2Bi` | `4 /1` | `&` `=` `#` `+` が文字として届く |
| B-07 | `a?_q={?q}` ← `q=入門%26open%3Dfalse` | `- /0` | `_q` の外の条件を作れない（作れたら `10 /1`） |
| B-08 | `a?_q={?q}` ← `q=100%25` | `10 /1` | `%` |
| B-09 | `a?_q={?q}` ← `q=a*b` | `2 /1` | `*` でパターンを作れない（作れたら `2 3 4 …`） |
| B-10 | `a?title={?q}` ← `q=%7Bx%7D` | `1 10 2 3 4 5 6 7 8 9 /10` | ふつうの条件の波かっこの規則は変わらない |
| B-11 | `a?_q=[入門%20×66]入門`<br>`a?_q=%20%20[入門%20×66]入門%E3%80%80` | `1 10 /2` | ちょうど 200 文字<br>前後の空白は数えない |
| B-12 | `a?_q=[入門%20×66]%20入門` | `- /0` | 201 文字 |
| B-13 | `a?_q=入門&_q_in=[f#,×49]title`<br>`a?_q=入門&_q_in=[title,×60]` | `1 /1` | 50 項目<br>重複は数えない |
| B-14 | `a?_q=入門&_q_in=[f#,×50]title` | `- /0` | 51 項目 |
| B-15 | `a?_q=LV8` | `8 /1` | 8 段目は調べる |
| B-16 | `a?_q=LV9`<br>`a?_q=LV9&_q_in=deep9.a.a.a.a.a.a.a.a` | `- /0` | 9 段目は調べない<br>名指ししても、数え方はレコードから |
| B-17 | `a?_q:ne=x` | `1 10 2 3 4 5 6 7 8 9 /10` | 演算子付きは `_q` という項目の条件 |
| B-18 | `a?_q:gt=a` | `- /0` | 同上（その項目が無い） |
| B-19 | `a?_q={_sys.query.q}&_q_in=title` ← `q=入門`<br>`a?_q={?}&_q_in=title` ← `_q=入門` | `1 /1` | `{?q}` 以外の書き方 |
| B-20 | `a?_q={_sys.query.q}&_q_in=title` ← `q=%7Bx%7D` | `- /0` | `{x}` は文字として探す（`title` には無い） |
| B-21 | `a?_q={_sys.query.q}&_q_in=title`<br>`a?_q={?}&_q_in=title` | `1 10 2 3 4 5 6 7 8 9 /10` | 値が無ければ全件 |

## 6. ふつうの条件（仕様 4.1）

サーバーの結果は変更前と同じ（`MODE=base` でも、6〜9 節と 12.1 の表がすべて OK になること）。ローカルモードがそれにそろう。

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| C-01 | `a?name=a*` | `1 4 /2` | `*` は英字の大小を区別しない |
| C-02 | `a?name=apple` | `4 /1` | `*` が無ければ区別する |
| C-03 | `a?title=*ガ*` | `10 /1` | `*` では半角カナ・分かれた濁点は別の文字 |
| C-04 | `a?body=CAFÉ*`<br>`a?body=a_b`<br>`a?id=1*` | `- /0` | 英字でない `É` の大小は区別する<br>`*` が無ければ `_` はただの文字<br>`id` の `*` はただの文字 |
| C-05 | `a?body=a_b*`<br>`a?body=a%25*` | `2 3 4 /3` | `*` があると `_` は任意の 1 文字<br>`*` があると `%` は任意の文字列 |
| C-06 | `a?x=a_b*` | `5 6 /2` | 絵文字も 1 文字 |
| C-07 | `a?name=*` | `1 10 2 4 /4` | 値の無いレコードは `*` に一致しない |
| C-08 | `a?meta.isbn=x*`<br>`a?tags=*red*` | `1 10 /2` | 入れ子と `*` |
| C-09 | `a?meta.n:gt=5` | `10 /1` | 入れ子と演算子 |
| C-10 | `a?meta.isbn:ne=X1`<br>`a?name:ne=Apple` | `10 2 3 4 5 6 7 8 9 /9` | 入れ子の値が無いものは `:ne` に一致<br>値の無いものは `:ne` にだけ一致 |
| C-11 | `a?a.b=flat`<br>`a?tags=red`<br>`a?name=null`<br>`a?missing=undefined` | `- /0` | 名前に点のある項目は、入れ子として探す<br>要素が 1 つの配列（10）にも一致しない<br>`null` は文字の `null` に一致しない<br>欠落も同じ |
| C-12 | `a?tags=["red"]` | `10 /1` | 配列は JSON の文字と比べる |
| C-13 | `a?x:gt=a～b` | `5 /1` | コードポイントの順（絵文字が後） |
| C-14 | `a?_note=x` | `9 /1` | 知らない `_xxx` も項目の条件 |
| C-15 | `a?_limt=5` | `- /0` | 書き間違いが全件表示にならない |
| C-16 | `a?_foo=` | `1 10 2 3 4 5 6 7 8 9 /10` | 空の条件は無視 |
| C-17 | `a?id=`<br>`a?id={?id}` | `- /0` | `id` が空（`_total` は 0）<br>`id` が未解決 |
| C-18 | `a?year=10`<br>`a?year=5&year=10` | `2 4 /2` | 数値と数値の文字の `=`<br>重複は最後のもの |
| C-19 | `a?year=10.0` | `- /0` | `=` は文字として比べる |
| C-20 | `a?year:gt=5` | `1 2 4 /3` | 数値として比べる（`"5abc"` は 5） |
| C-21 | `a?year:lt=0` | `7 /1` | 負の数。値の無いものは一致しない |
| C-22 | `a?open=true` | `1 2 /2` | 真偽値と文字の `"true"` |
| C-23 | `a?open:ne=true` | `10 3 4 5 6 7 8 9 /8` | 真偽値の `:ne` |
| C-24 | `a?_created_at:gte=2026-12-11&_created_at:lte=2026-12-11` | `9 /1` | 日付の条件は今までどおり |

## 7. 並び替え（仕様 4.2）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| O-01 | `a?_sort=name` | `3 5 6 7 8 9 1 2 4 10 /10` | 値なしが最初、大文字が先（`Apple` `Cherry` `apple` `banana`） |
| O-02 | `a?_sort=name&_order=desc` | `10 4 2 1 3 5 6 7 8 9 /10` | 値なしが最後。同じ値どうしは降順でも逆にならない |
| O-03 | `a?_sort=year` | `3 6 8 9 7 10 4 1 2 5 /10` | 値なし、数値、文字の順 |
| O-04 | `a?_sort=year&_order=desc` | `5 2 1 4 10 7 3 6 8 9 /10` | 同じ（降順） |
| O-05 | `a?_sort=open` | `3 4 5 6 7 8 9 10 1 2 /10` | 真偽値は 0 と 1、文字の `"true"` は後 |
| O-06 | `b?_sort=id` | `1 10 2 3 4 5 6 7 8 9 /10` | `id` は文字の順。ファイルの順が違ってもそろう |
| O-07 | `b?_sort=id&_order=desc` | `9 8 7 6 5 4 3 2 10 1 /10` | 同じ（降順） |
| O-08 | `b?_sort=title`<br>`b?_sort=title&_order=foo` | `1 6 7 5 3 4 8 9 10 2 /10` | 値がすべて違えばそろう（コードポイントの順）<br>`desc` 以外は昇順 |
| O-09 | `a?_sort=meta.isbn` | `2 3 4 5 6 7 8 9 1 10 /10` | 入れ子 |
| O-10 | `a?_sort=tags` | `3 4 5 6 7 8 9 1 10 2 /10` | 配列は JSON の文字（`["red","blue"]` ＜ `["red"]` ＜ `[]`） |
| O-11 | `b?_sort=title&_order=DESC` | `2 10 9 8 4 3 5 7 6 1 /10` | `desc` の大小は無視 |
| O-12 | `a?_sort=_created_at` | `9 1 10 2 3 4 5 6 7 8 /10` | 日時の規則は今までどおり（日時なしは最後） |
| O-13 | `a?_sort=_created_at&_order=desc` | `9 8 7 6 5 4 3 2 10 1 /10` | 同じ（降順は保存した順の逆） |
| O-14 | `a?_sort=` | `1 10 2 3 4 5 6 7 8 9 /10` | 空の `_sort` は無いのと同じ |
| O-15 | `d?_sort=s` | `3 4 2 1 /4` | 値なし、数値、空の文字、文字の順 |
| O-16 | `d?_sort=s&_order=desc` | `1 2 4 3 /4` | 同じ（降順） |

## 8. `_limit`・`_offset`・`_fields`（仕様 4.3）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| P-01 | `a?_limit=-1`<br>`a?_limit=abc`<br>`a?_offset=-2` | `1 10 2 3 4 5 6 7 8 9 /10` | 負の値で後ろから削らない<br>数値でない<br>負の `_offset` |
| P-02 | `a?_limit=1` | `{1} /10` | 1 件のデータになる |
| P-03 | `a?_limit=01`<br>`a?_limit=1.9`<br>`a?_limit=1e3` | `1 /10` | 1 件のデータにしない（配列） |
| P-04 | `a?_limit=0` | `- /10` | 0 件 |
| P-05 | `a?_limit=1&_offset=99` | `- /10` | 範囲の外 |
| P-06 | `a?_limit=3&_offset=3` | `3 4 5 /10` | 途中のページ |
| P-07 | `a?name=*&_fields=title&_sort=name` | `1 2 4 10 /4` | `_fields` の外の項目でも条件と `_sort` が使える |

## 9. 仕様どおり残る違い（仕様 4.2・4.4。直っていないことは不合格にしない）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| R-01 | `b?` | S: `1 10 2 3 4 5 6 7 8 9 /10` L: `5 10 3 1 9 2 8 4 7 6 /10` | `_sort` なし: `id` の順 ／ ファイルの順（変更前と同じ） |
| R-02 | `b?_limit=2` | S: `1 10 /10` L: `5 10 /10` | `_limit` があると、出るレコードも違う |
| R-03 | `b?_sort=name` | S: `3 5 6 7 8 9 1 2 4 10 /10` L: `5 3 9 8 7 6 1 2 4 10 /10` | 同じ値どうし |
| R-04 | `b?_sort=name&_order=desc` | S: `10 4 2 1 3 5 6 7 8 9 /10` L: `10 4 2 1 5 3 9 8 7 6 /10` | 同じ（降順でもファイルの順） |
| R-05 | `a?_sort=entity` | S: `1 10 2 3 4 5 6 7 8 9 /10` L: `10 2 3 4 5 6 7 8 9 1 /10` | `entity` という名前の項目 |
| R-06 | `a?f=0.3` | S: `1 /1` L: `- /0` | 16 桁以上の小数 |
| R-07 | `a?f=0.00001` | S: `- /0` L: `10 /1` | 0.0001 未満の小数 |
| R-08 | `a?f=10000000000000000000` | S: `- /0` L: `2 /1` | とても大きな整数 |
| R-09 | `a?tags[0]=red` | S: `1 10 /2` L: `- /0` | docs に無い書き方 |

ローカルモードがパスワードの項目を見分けられない違いは S-09 と S-10。

## 10. 安全性（仕様 6）

開発モードと、`MODE=prod`・`MODE=admin` の 3 通りで、すべて同じ結果になること。

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| S-01 | `m?_q=himitsu`<br>`m?_q=himitsu1&_q_in=password`<br>`m?_q=himitsu&_q_in=photo,name` | S: `- /0` | パスワードとファイルの項目（省略。通知しないフォーム）<br>パスワードを名指し（欄は別のページのフォームだけにある）<br>ファイルの項目を名指し |
| S-02 | `m?_q=4649x&_q_in=meta.pin`<br>`m?_q=4649x&_q_in=meta`<br>`m?_q=dotted9` | S: `- /0` | 入れ子のパスワード<br>親を名指し<br>名前に点のある項目そのもの（`"meta.pin"`） |
| S-03 | `m?_q=公開&_q_in=meta`<br>`m?_q=外側`<br>`m?_q=佐藤` | S: `m1 /1` | 親の中のほかの項目は調べる<br>`pwx` は `pw_` で始まらないので調べる<br>ふつうの項目は見つかる |
| S-04 | `m?_q=たろう`<br>`m?_q=efgh7&_q_in=pw_1`<br>`m?_q=札&_q_in=list`<br>`m?_q=名義` | S: `- /0` | `user[pw]` は `user` ごと除く<br>`pw_{i}` は `pw_` で始まる項目を除く<br>途中に配列があれば配列ごと除く<br>`acct.pw_{i}` は `acct` ごと除く |
| S-05 | `n?_q=himitsu` | S: `- /0` | 通知するフォームのデータ |
| S-06 | `n?_q=佐藤&_q_in=password,name` | S: `n1 /1` | 同じ。ふつうの項目は見つかる |
| S-07 | `z?_q=公開`<br>`z?_q=z1&_q_in=id`<br>`y?_q=公開`<br>`y?_q=y1&_q_in=id`<br>`v?_q=公開` | S: `- /0` | `name="{f.name}"` があると、いつも 0 件<br>同じ。`_q_in=id` でも 0 件<br>`name="[pw]"`（先頭の項目の名前が無い）も、いつも 0 件<br>同じ。`_q_in=id` でも 0 件<br>`name=".pw"` も同じ |
| S-08 | `z?_q={?q}` | S: `z1 /1` | 検索しなければ出る |
| S-09 | `m?_q=himitsu` | L: `m1 m2 /2` | 残る違い: ローカルモードは見分けられない |
| S-10 | `z?_q=公開` | L: `z1 /1` | 残る違い: 同じ |
| S-11 | `m?_q=himitsu&_q_in={?in}` ← `in=password,photo,pw_1`<br>`m?_q=sato&_fields=name` | S: `- /0` | 訪問者が項目を選んでも当てられない<br>`_fields` の外（`email`）を当てられない |
| S-12 | `m?_q=sato&_q_in={?in}&_fields=name` ← `in=email` | S: `m1 /1` | 仕様どおり残る。docs が「書かない」よう注意していること |
| S-13 | `m?_q=himitsu&_limit=1`<br>`m?_q=himitsu&_limit=1&_offset=1`<br>`n?_q=himitsu&_limit=20` | S: `- /0` | `_limit`・`_offset` があっても、件数（`_total`）から当てられない |
| S-14 | `m?_q=part7`<br>`m?_q=outer7`<br>`m?_q=codes7&_q_in=codes` | S: `- /0` | 部品（`data-t-include`）の中の欄<br>フォームの外の `form="mf"` の欄<br>`codes[]` は `codes` ごと除く |
| S-15 | `m?_q=raw71`<br>`m?_q=raw72`<br>`m?_q=raw73`<br>`m?_q=raw74` | S: `- /0` | `user[pw]` というそのままのキー<br>`a[b` というそのままのキー<br>`a[b` の先頭の項目 `a`<br>`acct.pw_{i}` の、`acct.` で始まるそのままのキー（`acct.pw_1`） |
| S-16 | `m?_q=part7%20outer7%20codes7%20raw71%20raw72%20raw73%20raw74%20dotted9%20efgh7%20ijkl7` | L: `m1 /1` | S の結果が 0 件なのは、値が無いためではない（ローカルでは見つかる） |

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| S-17 | 保存フォームの一覧が作れないとき。①`fetchSource` に、一覧の無い（`allForms` の無い空の `Map`）`hiddenFields` を渡す ②サーバーの `getWriteSchema` を失敗させて検索ページを開く ③静的な書き出しで `scanProjectWriteSchema` を失敗させる | どれも `_q=…` は 0 件で、`_total` は 0。①②では、`_q` が空の取得は今までどおり出る | 自: ①② `engine/tests/server/keyword_search.test.js`「#125 without the list of the forms a search finds nothing, and other conditions work」 ③ `engine/tests/integration/keyword_search.test.js`「#125 static build: a search finds nothing when the forms cannot be read」 | 6.1・12.1 |

## 11. `DELETE`（仕様 7）

`fresh` のサーバーに、`curl -s -w ' %{http_code}\n' -X DELETE -H "Origin: $B" -g "$B/_sys/data/<名前>.json?<条件>"` を送る。件数は下のコマンドで見る（`a` は 10、`m` は 2）。

```bash
(cd $R && node -e "const s=require('sqlite3');new s.Database('$D/_sys/data.db').all('SELECT entity,count(*) n FROM data_records GROUP BY entity',(e,r)=>console.log(e||r))")
```

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| D-01 | `m` に、条件を 1 つずつ送る: ①`_q=x` ②`_q_in=name` ③`_q=` ④`_q=x&id=m1` ⑤`name=鈴木&_q_in=`（日本語は URL エンコードする） ⑥`_q[]=x` と `_q%5B%5D=x` ⑦`_q:ne=x` ⑧`_q_in:ne=x&id=m1` | すべて 400 で、本文は `{"error":"検索の条件（_q）では削除できません。"}`（`m` のフォームのページが日本語のため）。`m` は 2 件のまま | H・自 | 7 |
| D-02 | `-X POST` で `m` に `?_method=DELETE&_q=x&id=m1` を送る | 同じ | H・自 | 7 |
| D-03 | `/en.html` を開いてボタンを押す（英語のページから `a` に `_q=apple&id=1` の `DELETE`） | `/en.html?error=...` に戻り、値は「Records cannot be deleted by a search (_q).」。`a` は 10 件 | 画 | 7 |
| D-04 | 下のコマンド | 例外が 2 行出て、件数は 10 | H・自 | 7 |
| D-05 | `a` に `_qx=1&id=zz`、`id=9` を順に送る | どちらも 302（`_q` で始まる別の名前と、ふつうの条件は拒否されない）。`a` は 10 件 → 9 件。**終わったら `fresh`** | H・自 | 7 |

```bash
node -e "const db=require('$R/engine/server/db/index.cjs');db.setDriver(require('$R/node_modules/sqlite3'));(async()=>{const m=await db.openProject('$D');
for(const f of [()=>m.remove('a',{_q:'x',id:'1'}),()=>m.studioRemove('a',{_q_in:'title'})])await f().then(()=>console.log('消えた'),e=>console.log('例外',e.message));
console.log((await m.find('a',{})).length);await m.close()})()"
```

## 12. 外部のフィード（仕様 7）

フィードは `127.0.0.1` に置いた `feed.xml` を、サーバーの検査だけを許して読む（`t125.cjs` が行う）。

### 12.1 今までの結果が変わらないこと（`MODE=base` でも OK になる）

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| G-01 | `feed?_foo=1&_limt=1` | S: `f1 f2 f3 f4 /4` | フィードの順。知らない `_xxx` は今までどおり無視 |
| G-02 | `feed?_sort=title` | S: `f4 f2 f1 f3 /4` | 英字の大小を区別しない（`Apple` `banana` `cherry`） |
| G-03 | `feed?_sort=title&_order=foo` | S: `f3 f1 f2 f4 /4` | `asc` 以外は降順のまま |
| G-04 | `feed?_limit=01` | S: `{f1} /4` | 1 件のデータになるまま |
| G-05 | `feed?_limit=2&_offset=1&_fields=title` | S: `f2 f3 /4` | `_offset`・`_fields` |
| G-06 | `feed?_sort=published` | S: `f1 f3 f4 f2 /4` | 値の無い項目がある並び |
| G-07 | `feed?_sort=nothing&_order=desc` | S: `f1 f2 f3 f4 /4` | 知らない項目の並び |

### 12.2 新しく働く条件

| ID | 条件 | 結果 | 確かめること |
|---|---|---|---|
| F-01 | `feed?_q=お知らせ&_q_in=title` | S: `f1 f3 /2` | 固定の語（変更前は 4 件） |
| F-02 | `feed?_q=ＡＰＰＬＥ` | S: `f2 /1` | `_q_in` の省略、全角と大小 |
| F-03 | `feed?_q=お知らせ&_sort=title&_order=desc&_limit=1` | S: `{f3} /2` | ほかの条件と一緒 |
| F-04 | `feed?_q=お知らせ&_q_in=nothing` | S: `- /0` | 知らない項目だけ |
| F-05 | `feed?_q=&_q_in=title` | S: `f1 f2 f3 f4 /4` | 空の `_q` |

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| F-06 | F-01 の条件のページを CLI ビルドの処理で書き出す（`127.0.0.1` のフィードは既定で取得しないので、自動テストで行う） | 語を含む項目だけが、書き出した HTML に出る | 自: `engine/tests/server/feeds.test.js`「#125 static build: a feed with fixed words in _q gives only the items that hold them」 | 7 |

## 13. ブラウザ（サーバー）

開発モードのサーバーと Chromium で `$B/search.html` を使う。「検索する」は、欄に入力して「検索」を押すこと。

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| W-01 | `/search.html` を開く | 「件見つかりました」も一覧も出ない | 画 | 2 |
| W-02 | 続けて `window.__k = 1` を実行してから「入門」を検索する | URL が `?q=%E5%85%A5%E9%96%80` になり、「2件見つかりました」と「Bracify 入門」「ＡＢＣ１ ガイド」。欄に「入門」が残る。`window.__k` は 1 のまま（再読み込みしない） | 画 | 2 |
| W-03 | 続けて 1 つずつ検索する: ①`a_b "c"` ②`e & f=g #h +i` ③`100%` ④`{x}` ⑤`a*b` ⑥空 | ①〜⑤はどれも 1 件。順に、㈱山田 Straße・㈱山田 Straße・ＡＢＣ１ ガイド・ガム・ｶﾞﾗｽ細工。欄に同じ文字が残る。⑥は W-01 の表示に戻る | 画 | 5 |
| W-04 | 続けて「入門を探す」のリンクを押す → ブラウザの「戻る」 | 2 件の表示になる → W-01 の表示に戻る。`window.__k` は 1 のまま | 画 | 12.2 |
| W-05 | JavaScript を無効にして（`javaScriptEnabled: false`）「入門」を検索する | W-02 と同じ 2 件（サーバーだけで表示できる） | 画 | 2 |
| W-06 | 欄に「あ」を 201 文字入力する。別に、`/search.html?q=`（「あ」201 文字）を直接開く | 欄には 200 文字しか入らない。直接開くと「0件見つかりました」 | 画 | 5 |
| W-07 | `curl -s -H "Origin: $B" --data-urlencode 'title=新しい入門' $B/_sys/data/a.json` を送ってから「入門」を検索する | 3 件になる（フォームで保存したデータも検索できる）。**終わったら `fresh`** | H・画 | 1 |
| W-08 | `curl` で `GET $B/_sys/data/m.json?_q=x` と `?_q_in=password` を送る | どちらも 403 で、データは返らない | H・自 | 6.1 |

## 14. ローカルモード

`L-01`・`L-02` は下の `local.cjs` を `node $W/local.cjs $R $D` で動かす（フォルダを選んだ状態。実物のエンジンを `file://` の URL で動かす）。`posts/search.html` は `fresh` が作る。

```js local.cjs
const [, , R, D] = process.argv, { bootLocal } = require(R + '/examples/tests/local-helpers.cjs');
(async () => {
  for (const page of ['search.html', 'posts/search.html']) {
    const p = bootLocal({ root: D, page }); await p.ready();
    const show = (q) => console.log(page, `[${q}]`, p.doc.querySelector('#r')?.textContent.replace(/\s+/g, ' ').trim() ?? 'なし');
    show('');
    for (const q of ['入門', '{x}', 'a*b', '']) { p.doc.querySelector('[name=q]').value = q; await p.submit(p.doc.querySelector('form')); show(q); }
    if (page === 'search.html') { await p.click('#link'); show('リンク'); }
    p.cleanup();
  }
  process.exit();
})();
```

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| L-01 | `search.html`: 開く → 「入門」「{x}」「a*b」、空の順に検索 → 「入門を探す」を押す | 「なし」→「2件見つかりました」（Bracify 入門、ＡＢＣ１ ガイド）→ 1 件（ガム）→ 1 件（ｶﾞﾗｽ細工）→「なし」→ 2 件。W-01〜W-04 と同じ | H・自 | 2・12.2 |
| L-02 | `posts/search.html`: 開く → 同じ順に検索 | L-01 と同じ。サーバーの `$B/posts/search.html?q=入門` も 2 件 | H・自 | 2 |
| L-03 | フォルダを選ばない場合。`$D/mock.html` を Chromium の `file://` で開く → 「Use standard build preview」を押す → 「入門」を検索する → 出てきた選択画面で、もう一度「Use standard build preview」を押す | 1 回目の後は、件数も一覧も出ない。検索すると URL が `…/mock.html?q=%E5%85%A5%E9%96%80` になり、選択画面がまた出る（ページを読み込み直すため）。2 回目の後は「2件見つかりました」と「Bracify 入門」「ＡＢＣ１ ガイド」 | 画 | 1・2 |
| L-04 | `[ ]` で囲まずに書いた 1 件だけのデータ。`$B/one.html`（`_q=zzz` の条件）を開く。続けて `(cd $R && node -e "const p=require('./examples/tests/local-helpers.cjs').bootLocal({root:'$D',page:'one.html'});p.ready().then(()=>{console.info(p.doc.querySelector('p').textContent);process.exit()})")` | サーバーは `[]`（0 件）、ローカルは条件を使わず `[A]`（仕様どおり残る違い） | H | 4.4 |
| L-05 | `(cd $R && node -e "const B=require('./engine/lib/engine.cjs');for(const q of ['?t=x','?_q=x'])console.log(B.filterLocalData(['a',null,{id:'1',t:'x'}],q,false))")` | どちらも例外にならず、`[ { id: '1', t: 'x' } ]` だけ。全件には戻らない | H。自: `engine/tests/lib/keyword_search.test.js`「#125 local conditions: the rules of the server」（`null` などの混ざった一覧） | 4.1 |

## 15. 静的な書き出し（仕様 7）

`node $R/cli/index.js $D $W/out` で書き出し、`python3 -m http.server 4800 -d $W/out & HS=$!` で配信して `http://localhost:4800` で開く（終わったら `kill $HS`）。`fixed`・`all`・`bare`・`in` は `fresh` が作るページで、条件は順に `_q=入門&_q_in=title`、`_q={?q}`、`_q={?}`、`_q=入門&_q_in={?in}`。

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| E-01 | `MODE=cli` で表を動かす | すべて OK（固定の語・条件・並びが、サーバーと同じ結果で書き出される。10 節の安全性を含む） | 表 | 7 |
| E-02 | `MODE=mock` で表を動かす | すべて OK（`mock-data.json` のデータは、ローカルモードと同じ結果になる） | 表 | 7 |
| E-03 | `/fixed.html?q=x` を開く | 「1件」「Bracify 入門」。検索の結果が HTML に入っている | H・画 | 7 |
| E-04 | `/search.html?q=入門` を開く | 件数も一覧も出ない（`data-t-if` で囲んでいる） | 画 | 7 |
| E-05 | `/all.html?q=入門` を開く | 「10件」のまま絞り込まれない（囲んでいない） | 画 | 7 |
| E-06 | `all`・`bare`・`in`・`search` の書き出した HTML を `grep -c __bracify_state__` で見る | どれも 0（データを埋め込まない）。`fixed.html` は 1 | H・自 | 7 |

## 16. 対応していないデータベース（仕様 7）

対応していないデータベースはまだ 1 つも無いので、自動テスト（`engine/tests/server/keyword_search.test.js`）で確かめる。X-01〜X-03 は、`BaseAdapter` を継承した `find` だけの偽のドライバ（いつも 2 件を返し、受け取った条件を記録する）を使う。

| ID | 条件・操作 | 期待結果 | 確認（自。テスト名） | 仕様 |
|---|---|---|---|---|
| X-01 | `_q=word` | ページは 200 で開き、レコードは出ない（取得の結果は `null`）。`find` は呼ばれない。ログに `not supported by the database of` が出る。`count` も例外になる | 「#125 a database driver without the search: an error in the log, never every record」 | 7 |
| X-02 | `_q={?q}&_q_in=t&_limit=5`（`q` なし） | 2 件が出る。`find` に渡った条件に `_q`・`_q_in` が無い | 同じ | 7 |
| X-03 | `_q=&t=x` | 2 件が出て、`find` に `t` の条件だけが渡る | 同じ | 7 |
| X-04 | `DELETE` に `_q` を付ける。`dbm.remove('t', { _q: 'x', id: '1' })` と `dbm.studioRemove('t', { _q_in: 't' })` を直接呼ぶ | `DELETE` は 400 で、何も消えない。直接の呼び出しは例外になり、偽のドライバの `remove` は呼ばれない（どのドライバでも、渡す前に断る） | `DELETE`: 「#125 DELETE with _q or _q_in in any form is refused and deletes nothing」。偽のドライバ: 「#125 a database driver without the search: an error in the log, never every record」 | 7 |
| X-05 | 別ファイルの SQLite（`engine: sqlite` と `storage`）に振り分けたデータで `_q` を使う | 内蔵の SQLite と同じように検索できる | 「#125 an entity routed to another SQLite file is searched like the built-in one」 | 7 |

## 17. Studio の画面

`fresh` の `$D` を、Studio に `p` という id で登録する。項目は上から順に行う。

```bash
sed -n '/^\/\/ studio.cjs/,/^```$/p' $R/docs/test-specs/issue-149.md | sed '$d' > $W/studio.cjs
node $W/studio.cjs $R 4700 $W/studio > $W/studio.log 2>&1 & SP=$!
until curl -s -o /dev/null http://localhost:4700/; do sleep 0.3; done; sleep 1; mkdir $W/exp
curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -d '{"id":"p","name":"p","path":"'$D'","port":"0","status":"stopped"}' http://localhost:4700/_sys/data/projects.json
cat > $W/studio/rec.html <<'E'
<!DOCTYPE html><html><head><meta charset="UTF-8"><link data-t-source="r" href="_sys/studio/records.json?project=p&entity=m&_q=himitsu&_limit=1">
<link data-t-source="t" href="_sys/studio/records.json?project=p&entity=m&_q=himitsu&_q_in=photo"><link data-t-source="a" href="_sys/studio/records.json?project=p&entity=a&_q={?q}&_q_in=title,body">
<link data-t-source="w" href="_sys/data/projects.json?_q=site&_q_in=path"></head><body><p>{r._total}/{t._total}/{a._total}/{w._total}</p></body></html>
E
```

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| U-01 | `/project.html?id=p` で「Start Server」を押し、出たリンクの `search.html` で「入門」を検索する | 「2件見つかりました」 | 画 | 2 |
| U-02 | `/data/entity.html?project=p&entity=a` で `id` 5 の「Edit」を開き、`title` を「がらす 入門」にして「Save」→ U-01 のページで「入門」を検索する | 3 件（1・10・5 の順）。L-01 の `search.html?q=入門` も 3 件（ファイルにも書かれるため） | 画・H | 1・2 |
| U-03 | 同じ画面の一覧の並びを見る | `1, 10, 2, 3, …, 9`（変更前と同じ） | 画 | 4.2 |
| U-04 | `/export.html?project=p` を開く | 「What does not work on a static host」に、`all.html`・`bare.html`・`in.html`・`mock.html`・`search.html`・`posts/search.html` が「What this page shows depends on the page address …」の文で出る。`fixed.html` は出ない | 画 | 7 |
| U-05 | 続けて「Folder」に `$W/exp`（上で作った空のフォルダ）のパスを入れて「Export」を押す | 「Exported … files to …」と出て、書き出した `fixed.html` は「2件」（U-02 の後のデータ。1 と 5） | 画 | 7 |
| U-06 | `http://localhost:4700/rec.html?q=入門`（上のコマンドで作ったページ）を開く | `2/1/3/1`。順に、所有者の画面ではパスワードも調べ `_limit` の前の件数になること、名指し、`{?q}` の検索（U-02 の後なので 3）、Studio 自身のデータ | H・自 | 6.1・12.1 |

終わったら `/project.html?id=p` で「Stop Server」を押してから、`kill $SP` で Studio を止める。

## 18. 処理の重さと、件数が多いときの並び

`load.cjs` は 1 万件 × 約 1 KB のデータを本番モードで動かし、検索 1 回の時間と、その間に別の軽いページが返るまでの最長の時間を出す。`order.cjs` は、同じ値の多い 1 万件を、条件・並び・ページを変えて読み、`id` の並びを出す。

```js load.cjs
const fs = require('fs'), os = require('os'), { spawn } = require('child_process');
const R = process.argv[2], D = fs.mkdtempSync(os.tmpdir() + '/load-'), o = 'http://localhost:4610', ch = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x4e00 + i));
fs.mkdirSync(D + '/_sys/data', { recursive: true });
fs.writeFileSync(D + '/_sys/data/c.json', JSON.stringify(Array.from({ length: 10000 }, (_, i) => ({ id: String(i), title: 'No ' + i, body: ch.join('').repeat(3) + (i % 100 ? '' : 'ガイド') }))));
fs.writeFileSync(D + '/s.html', '<!DOCTYPE html><html><head><link data-t-source="c" href="_sys/data/c.json?_q={?q}&_q_in=title,body&_limit=20"></head><body><p>{c._total}</p></body></html>');
fs.writeFileSync(D + '/light.html', '<p>ok</p>');
const p = spawn('node', [R + '/engine/start.cjs', D, '4610'], { stdio: 'ignore', env: { ...process.env, BRACIFY_ADMIN_PASSWORD: 'password-1234' } });
const get = async (u) => { const t = performance.now(), s = await (await fetch(o + u)).text(); return [Math.round(performance.now() - t), (s.match(/<p>(.*?)<\/p>/) || [])[1]]; };
(async () => {
  for (;;) { try { if ((await get('/s.html?q=x'))[1] === '0') break; } catch { } await new Promise((r) => setTimeout(r, 300)); }
  for (const [n, q] of [['H-01', 'ｶﾞｲﾄﾞ'], ['H-02', ch.join(' ')], ['H-03', 'あ'.repeat(201)]]) {
    const u = '/s.html?q=' + encodeURIComponent(q), [ms, total] = await get(u);
    let done = false, worst = 0, k = 0; const job = get(u).then(() => { done = true; });
    while (!done) { worst = Math.max(worst, (await get('/light.html'))[0]); k++; } await job;
    console.log(n, `${total} 件、検索だけで ${ms} ミリ秒。検索の間に軽いページが ${k} 回返り、最長 ${worst} ミリ秒`);
  }
  p.kill(); process.exit();
})();
```

```js order.cjs
const fs = require('fs'), os = require('os'), R = process.argv[2], D = fs.mkdtempSync(os.tmpdir() + '/order-');
fs.mkdirSync(D + '/_sys/data', { recursive: true });
fs.writeFileSync(D + '/_sys/data/c.json', JSON.stringify(Array.from({ length: 10000 }, (_, i) => ({ id: String((i * 7919) % 10000), t: '題', k: i % 7, s: i % 3 ? 'あ' : undefined }))));
const db = require(R + '/engine/server/db/index.cjs'), { fetchSource } = require(R + '/engine/server/ssr-data.cjs'); db.setDriver(require(R + '/node_modules/sqlite3'));
const out = console.log; console.log = () => {};
(async () => {
  const m = await db.openProject(D), ids = async (q) => { const r = await fetchSource('_sys/data/c.json?' + q, { db: m }); return `${r._total} ${r.map((x) => x.id).join()}`; };
  for (const c of ['', 'k:gt=2']) for (const s of ['', '_sort=k', '_sort=k&_order=desc', '_sort=s', '_sort=s&_order=desc', '_sort=id&_order=desc', '_sort=_created_at&_order=desc'])
    for (const l of ['', '_limit=50', '_limit=50&_offset=4000', '_offset=9000']) {
      const q = [c, s, l].filter(Boolean).join('&'), a = await ids(q);
      out(q, a); if (process.argv[3] && a !== await ids(q + '&_q=題')) out('_q を付けると違う: ' + q);
    }
  await m.close();
})();
```

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| H-01 | `node $W/load.cjs $R`（100 件に一致する 1 語） | 100 件。検索だけで 3 秒以内（目安は 0.3 秒）。検索の間に軽いページが 10 回以上返り、最長 0.5 秒以内 | H・自 | 5 |
| H-02 | 同じ（199 文字、100 語。全件が一致する最も重い場合） | 10000 件。ほかは H-01 と同じ | H | 5 |
| H-03 | 同じ（201 文字） | 0 件。検索だけで 0.2 秒以内（データを読まない） | H | 5 |
| H-04 | `node $W/order.cjs $BASE > $W/old; node $W/order.cjs $R > $W/new; cmp $W/old $W/new` | 差が無い（56 通りで、変更前と同じ `id` の順） | H・自 | 4.2 |
| H-05 | `node $W/order.cjs $R q \| grep '_q を'` | 何も出ない（全件が一致する `_q` を付けても、同じ順・同じページ） | H・自 | 4.2 |

## 19. examples・docs・自動テスト

`examples/bracify-books` は、写しを開発モードで開くのと、`bootLocal` で開くのを、同じ URL で比べる。

| ID | 操作 | 期待結果 | 確認 | 仕様 |
|---|---|---|---|---|
| T-01 | `books.html` に `?q=tide`、`?q=SALT%20roads`、`?q=map`、`?q=harbor`、`?q=novel`、`?q=map&status=published&sort=year&order=desc` を付けて、サーバーとローカルで開く | 両方で同じ。順に、Tides and Letters ／ Salt Roads ／ The Lighthouse Keeper's Atlas と Salt Roads ／ Unfinished Manuscript ／ 0 件（`tags` は調べない。「No books match your filters.」） ／ The Lighthouse Keeper's Atlas、Salt Roads の順 | 自・画 | 1・11 |
| T-02 | `books.html` の検索欄に「map」と入れて「Apply」を押す | 「Showing 2 of 2 book(s)」。欄の説明に「Exact title」と出ていない | 画 | 12.1 |
| T-03 | `cd $R && npm test` | すべて成功（examples の `bracify.js` がエンジンと同じことの確認も含む） | 自 | 12.2 |
| T-04 | `git -C $R diff 51f5532 -- '*.test.js'` で、変更前からあるテストの期待値の変更を見る | 変わったのは、`csr_data_source.test.js` の大小を区別しない並びと、`examples/tests` の完全一致の検索だけ。サーバーの並びの期待値は変わっていない | 目 | 12.2 |
| T-05 | **先に `fresh`**。`docs/ja/data-api.md`「キーワード検索」の `search.html` の例を、文字を変えずに `<head>` と `<body>` に写し、`articles.json`（`$D/_sys/data/a.json` の写し）で「入門」を検索する。英語版の例も同じように行う | 2 件。リンクは `article.html?id=1` と `?id=10` | 画 | 2・11 |
| T-06 | 仕様 11 節の表の 1 行ずつを、`docs/ja` で確かめる | 書いてある。古い説明（「サーバーモード（Data API）でのみ有効です」「`*` を使った検索はできません」「使えない条件」、`examples/README.md` の "Local mode has no wildcard"）が残っていない。`data-api.md` の拒否の表に D-01 と D-03 の文がある | 目 | 11 |
| T-07 | `docs/ja` と `docs/en` の変更箇所を 1 行ずつ比べる。変えた行のリンクを開く | 同じ内容。リンクの先の見出しがある | 目・自（`docs_links.test.js`） | 11 |
| T-08 | `CHANGELOG.md` の Unreleased を読む（英語・日本語） | Breaking changes に、`_q`・`_q_in` が予約になること（項目の値での絞り込みに使えない。保存と表示は今までどおり）と、ローカルモード・`mock-data.json` の規則の変更（`*`、大小の区別、`id` の順、知らない `_xxx`、要素が 1 つの配列、書き出し直すと変わること）。Features と Fixes に仕様 8 節の内容 | 目 | 8 |
| T-09 | `git -C $R diff --stat 51f5532` を見る | `docs/*/settings.md` と `package.json`・`package-lock.json` に変更が無い（新しい設定・依存パッケージが無い） | H | 1 |

## 20. 仕様との対応表

| 仕様の節 | 内容 | テスト ID |
|---|---|---|
| 1 | 範囲、新しい設定が無い | T-09 |
| 2 | 利用者の手順、`action` の書き方、フォルダの中のページ | W-01〜W-05, L-01〜L-03, U-01, T-05 |
| 3.1 | `_q` の規則 | K-01〜K-28 |
| 3.2 | `_q_in`、`_fields` との組み合わせ、対象にならない値 | I-01〜I-25 |
| 4.1 | 条件 | C-01〜C-24, L-05 |
| 4.2 | 並び替え、サーバーとローカルの順が変わらないこと | O-01〜O-16, R-01〜R-05, K-27, K-28, H-04, H-05, U-03 |
| 4.3 | `_limit`・`_offset`・`_fields` | P-01〜P-07 |
| 4.4 | 直さないもの | R-06〜R-09, L-04 |
| 5 | 境界、波かっこ、上限、重さ | B-01〜B-21, W-03, W-06, H-01〜H-03 |
| 6.1 | 非公開の項目、一覧が作れないとき、`_fields`、`_q_in={?in}` | S-01〜S-17, W-08, U-06 |
| 6.2 | ほかの条件からの推測（今回は直さない） | 対象外 |
| 7 | `DELETE` ／ フィード ／ 静的な書き出しと mock ／ 外部 DB | D-01〜D-05 ／ G-01〜G-07, F-01〜F-06 ／ E-01〜E-06, U-04, U-05 ／ X-01〜X-05 |
| 8 | 互換性（サーバーとフィード） | `MODE=base` の C・O・P・R・G, H-04, T-04, T-08 |
| 9 | 考慮点（`*` は変えない、配列の項目） | C-01〜C-06, C-08, C-11, C-12, K-04, K-06 |
| 10 | concept.md の確認項目 7（SSR と CSR） | 3〜9 節の「どちらも同じ結果」の行, L-01, T-01 |
| 11 | docs の変更 | T-05〜T-07 |
| 12.1 | examples、`records.json` | T-01, T-02, U-06 |
| 12.2 | 自動テスト | T-03, T-04 |
| 13 | 残る制限 | K-12, K-13, R-01〜R-05, G-02, S-07, S-09 |

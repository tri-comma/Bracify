# テスト仕様書: 要素の中に収まる値、項目名の番号と入れ子の上限、変わった値の表示、依存の更新

## 1. 目的と対象

次の 4 つが、どの動かし方でも書いてあるとおりに動き、ふつうの使い方の結果が変わらないことを確かめる。

1. `<xmp>`・`<iframe>`・`<noembed>`・`<noframes>`・`<plaintext>`・`<noscript>` の中の値が、いつもその要素の中に収まる。`<svg>`・`<math>` の中の `<script>`・`<style>` では `{ }` を置き換えない。
2. 項目名の番号の決まりと、番号・入れ子の上限。超えた送信は、理由を表示して断り、何も保存しない。
3. 文字にできない値や深い入れ子のデータがあっても、ページ・条件・並び替え・Studio の画面・確認画面が動く。
4. 依存を更新した後も、必要な Node.js の版で動き、足りない版では理由を表示する。

期待結果のもとは `docs/ja/`（`attributes.md`「プレースホルダーの干渉回避と制限」、`data-api.md`「一覧の番号」「番号と入れ子の上限」、`deployment.md`）と、この変更で決めた細かい動き（表の「確かめること」に書く）。実装からは作っていない。

## 2. 前提と動かし方

Node.js 22.12 以上、`npm ci` 済み、`require('playwright')` で Chromium が使えること（使えなければ、`W` を作った後に `cd "$W" && npm i playwright && npx playwright install chromium`）。コマンドは bash。ポートは空いているものを選び、一時フォルダは動かし方ごとに作って自分の分だけを消すので、同時に動かせる。

```bash
export R=/path/to/Bracify                       # 確かめる版
export MD=$R/docs/test-specs/safety-fixes.md
W=$(mktemp -d) && export BASE=$W/base && mkdir "$BASE"
git -C "$R" archive f1133da | tar x -C "$BASE"  # 変更前の版。依存も変更前の lock のもの
(cd "$BASE/engine" && npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1)
awk '/^```js safety.cjs$/{f=1;next} /^```$/{f=0} f' "$MD" > "$W/safety.cjs"
awk '/^```bash deps.sh$/{f=1;next} /^```$/{f=0} f' "$MD" > "$W/deps.sh"
run() { MODE=$1 node "$W/safety.cjs" "$R" > "$W/$1.log" 2>&1 & }
run dev; run prod; run cli; run csr; wait
run nav; run navold; run local; run navlocal; wait
run api; run open; run confirm; run studio; wait
run same; run docs; run publisher; wait
tail -qn 1 "$W"/*.log; grep -h -A2 '^NG' "$W"/*.log
```

最後の行が、どれも `dev: 233 / 233 OK` の形で、数が下の表と同じになること。全体で 1 分ほど。1 つの行だけ調べるときは ID の先頭を付ける: `MODE=dev node "$W/safety.cjs" "$R" A-1`。終わったら `rm -rf "$W"`。

| 動かし方 | 確かめるもの | 件数 |
|---|---|---|
| `dev` / `prod` | SSR（開発モード・本番モード）。3.1・3.2 節 | 233 / 233 |
| `cli` | 静的書き出し。同じ | 233 |
| `csr` | サーバーの埋め込みが無いときの CSR。同じ（S の行を除く） | 106 |
| `nav` / `navold` | サーバーのページ切り替え（順と逆順）。`navold` は、属性の `<` `>` をそのまま書き出す、少し前の版のブラウザの動きにする | 219 / 219 |
| `local` / `navlocal` | ローカルモード（`file://`）と、そのページ切り替え | 111 / 219 |
| `api` | Data API の `POST`・`PUT` × フォーム・JSON・multipart × 日本語・英語。3.3 節 | 331 |
| `open` / `confirm` / `studio` | 誰でも送れるフォーム（本番モード）/ 確認画面 / Studio の Data 画面の作成と更新。3.3・3.4 節 | 173 / 73 / 103 |
| `same` | ふつうの値の表示を変更前の版と比べる。3.5 節 | 1070 |
| `publisher` / `docs` | 公開のときの Node.js の版の判定 / 日英の文書。3.6・3.7 節 | 13 / 59 |

## 3. 確かめること

### 3.1 要素の中に収まる値

1 行が 1 ページになる。どの動かし方でも、値が全部 `x` の同じページと比べて、**要素の並びと数が同じ**で、`#t` の要素が無いことを確かめる。さらに「表示」を比べる（`alt:`・`value:` はその属性や欄の値、ほかは文字）。`<noscript>` の中の表示は、JavaScript を切った Chromium で確かめる（`dev`・`prod`・`cli`）。

値は、`r.xmp` が `a</xmp><b id="t">b</b>c`、`r.iframe`・`r.noembed`・`r.noframes`・`r.plaintext`・`r.noscript`・`r.textarea` も同じ形。ほかは次のとおり。

```json data
{"r":{"id":1,"xmp":"a</xmp><b id=\"t\">b</b>c","iframe":"a</iframe><b id=\"t\">b</b>c","noembed":"a</noembed><b id=\"t\">b</b>c","noframes":"a</noframes><b id=\"t\">b</b>c","plaintext":"a</plaintext><b id=\"t\">b</b>c","noscript":"a</noscript><b id=\"t\">b</b>c","textarea":"a</textarea><b id=\"t\">b</b>c",
 "mix":"a</XmP ><b id=\"t\">b</b>c","nmix":"a</NoScript\n><b id=\"t\">b</b>c","two":"</xmp></xmp>","lt":"<","end":"xmp><b id=\"t\">b</b>c","nend":"noscript><b id=\"t\">b</b>c","code":"if (a < b && c > d) x(\"<b>\");","tags":"<b>太字</b> </pre> </xm> < /xmp>","text":"ふつうの文","img":"photo.png","amp":"a&lt;b&amp;c"},
"l":[{"id":1,"v":"a</xmp><b id=\"t\">b</b>c","n":"a</noscript><b id=\"t\">b</b>c"},{"id":2,"v":"d < e","n":"ok"}],
"o":{"id":1,"ts":{"toString":1},"tv":{"toString":1,"valueOf":1},"sur":"x\ud800y","ok":"良い"},
"mix":[{"id":1,"k":3,"g":"a","n":"い"},{"id":2,"k":1,"g":"a","n":{"toString":1}},{"id":3,"k":2,"g":"b","n":"あ"},{"id":4,"k":9,"g":"z","n":"@deep 1001"}],
"deep":{"id":1,"v":"@deep 1001","l":"@list 1001","ok":"良い"}}
```

| ID | 書き方 | 表示 | 確かめること |
|---|---|---|---|
| A-01 | `<xmp>{r.xmp}</xmp>` | `a< /xmp><b id="t">b</b>c` | 閉じタグと同じ文字に空白が入る |
| A-02 | `<iframe>{r.iframe}</iframe>` | `a< /iframe><b id="t">b</b>c` | 同じ |
| A-03 | `<noembed>{r.noembed}</noembed>` | `a< /noembed><b id="t">b</b>c` | 同じ |
| A-04 | `<noframes>{r.noframes}</noframes>` | `a< /noframes><b id="t">b</b>c` | 同じ |
| A-05 | `<plaintext>{r.plaintext}` | `a< /plaintext><b id="t">b</b>c` | 同じ（後ろの文字も全部この要素の中になる） |
| A-06 | `<xmp>{r.mix}</xmp>` | `a< /XmP ><b id="t">b</b>c` | 大文字小文字を問わない。元の文字は残る |
| A-07 | `<XMP>{r.two}</XMP>` | `< /xmp>< /xmp>` | 全部の場所に入る。タグを大文字で書いても同じ |
| A-08 | `<xmp>{r.lt}/{r.end}</xmp>` | `< /xmp><b id="t">b</b>c` | 値と値の境目 |
| A-09 | `<xmp></{r.end}</xmp>` | `< /xmp><b id="t">b</b>c` | 地の文と値の境目 |
| A-10 | `<ul><li data-t-list="l"><xmp>{l.v}</xmp></li></ul>` | `a< /xmp><b id="t">b</b>cd < e` | 一覧の行の中 |
| A-11 | `<div data-t-scope="r"><p data-t-if="id"><xmp>{xmp}</xmp></p></div>` | `a< /xmp><b id="t">b</b>c` | `data-t-scope`・`data-t-if` の中 |
| A-12 | `<xmp>{r.xmp \| uppercase}</xmp>` | `A< /XMP><B ID="T">B</B>C` | パイプを通した値 |
| A-13 | `<noscript><img alt="{r.noscript}"></noscript>` | `alt: a< /noscript><b id="t">b</b>c` | noscript の中の属性 |
| A-14 | `<noscript><img alt="{r.nmix}"></noscript>` | `alt: a< /NoScript⏎><b id="t">b</b>c` | 大文字小文字、改行 |
| A-15 | `<noscript><img alt="{r.lt}/{r.nend}"></noscript>` | `alt: < /noscript><b id="t">b</b>c` | 属性の中の境目 |
| A-16 | `<div data-t-scope="r"><form><noscript><input name="noscript"></noscript></form></div>` | `value: a< /noscript><b id="t">b</b>c` | `name` で自動で入る値 |
| A-17 | `<noscript><xmp>{r.noscript}</xmp></noscript>` | `a< /noscript><b id="t">b</b>c` | 入れ子。外側の要素の閉じタグ |
| A-18 | `<noscript><xmp>{r.xmp}</xmp></noscript>` | `a< /xmp><b id="t">b</b>c` | 入れ子。内側の要素の閉じタグ |
| A-19 | `<noscript><ul><li data-t-list="l"><img alt="{l.n}">{l.id}</li></ul></noscript>` | `alt: a< /noscript><b id="t">b</b>c` | noscript の中の一覧 |
| A-20 | `<noscript><p>{r.noscript}</p></noscript>` | `a</noscript><b id="t">b</b>c` | 要素の文字は、そのまま見える |
| A-21 | `<div data-t-scope="r"><textarea name="textarea"></textarea></div>` | `value: a</textarea><b id="t">b</b>c` | textarea の自動の値は、そのまま |
| A-22 | `<div data-t-scope="r"><textarea name="amp"></textarea></div>` | `value: a&lt;b&amp;c` | `&lt;` と書いた文も、そのまま |
| A-23 | `<svg><script type="text/plain">{r.code}</script></svg>` | `{r.code}` | svg の script は置き換えない |
| A-24 | `<div data-t-scope="r"><svg><style>.a{fill:red}</style><text>{text}</text></svg></div>` | `.a{fill:red}ふつうの文` | svg の style の波括弧が残る。ほかの文字は置き換える |
| A-25 | `<math><style>{r.text}</style><mtext>{r.text}</mtext></math>` | `{r.text}ふつうの文` | math の中も同じ |
| A-26 | `<svg><style>.a::after{content:"\{x\}"}</style></svg>` | `.a::after{content:"\{x\}"}` | svg の style のバックスラッシュも、書いたまま残る |
| B-01 | `<xmp>{r.code}</xmp>` | `if (a < b && c > d) x("<b>");` | ふつうのコードは変わらない |
| B-02 | `<xmp>{r.tags} <b>{r.text}</b></xmp>` | `<b>太字</b> </pre> </xm> < /xmp> <b>ふつうの文</b>` | ほかのタグと、もう空白のある文字は変わらない |
| B-03 | `<iframe title="{r.iframe}">{r.code}</iframe>` | `if (a < b && c > d) x("<b>");` | iframe の中の代わりの文 |
| B-04 | `<iframe title="{r.iframe}"></iframe><i title="{r.xmp}">{r.text}</i>` | `title: a</iframe><b id="t">b</b>c` | noscript の外の属性は変わらない |
| B-05 | `<noscript><img src="{r.img}" alt="{r.text}"><p>{r.text} <b>{r.code}</b></p></noscript>` | `ふつうの文 if (a < b && c > d) x("<b>");` | noscript の画像と文章 |
| B-06 | `<noscript><img alt="{r.xmp}"></noscript>` | `alt: a</xmp><b id="t">b</b>c` | noscript の中でも、ほかの閉じタグは変わらない |
| B-07 | `<noscript><ul><li data-t-list="l">{l.id}: {l.v}。</li></ul></noscript>` | `1: a</xmp><b id="t">b</b>c。2: d < e。` | noscript の中の `data-t-list` |
| B-08 | `<pre>{r.xmp}</pre>` | `a</xmp><b id="t">b</b>c` | `<pre>` はコードをそのまま見せる |
| B-09 | `<svg><title>{r.code}</title><text>{r.xmp}</text></svg>` | `if (a < b && c > d) x("<b>");a</xmp><b id="t">b</b>c` | svg のほかの要素は今までどおり |

### 3.2 変わった値の表示

`o.ts` は `toString`、`o.tv` は `toString` と `valueOf` という名前の項目を持つオブジェクト、`o.sur` は `x`・対になっていないサロゲート 1 つ・`y`（`�` に直して比べる）。`d.v`（`deep`）は 1001 段の入れ子、`d.l` は 1001 段の配列、`mix` の id 4 は 1001 段の入れ子を持つ。

| ID | 書き方 | 表示 | 確かめること |
|---|---|---|---|
| V-01 | `<p>{o.ts} {o.tv} {o.ok}</p>` | `[object Object] [object Object] 良い` | ほかのオブジェクトと同じ |
| V-02 | `<p title="{o.ts}">{o.ok}</p>` | `title: [object Object]` | 属性 |
| V-03 | `<p>{o.ts \| uppercase}/{o.ts \| lowercase}/{o.ts \| truncate: 7}/{o.ts \| default: 'なし'}</p>` | `[OBJECT OBJECT]/[object object]/[obj.../[object Object]` | 文字のパイプ |
| V-04 | `<p>{o.tv \| number}/{o.tv \| ternary: 'はい', 'いいえ'}</p>` | `NaN/はい` | 数と真偽のパイプ |
| V-05 | `<p>{o.tv \| date: 'yyyy'} {o.tv \| lines} {o.ok}</p>` | `[object Object]  良い` | 日付として読めない文字はそのまま。`lines` は、オブジェクトでは何も表示しない |
| V-06 | `<p>{o.tv * 2 + 1}</p>` | `1` | 計算では 0 |
| V-07 | `<p><i data-t-if="o.ts">有</i><i data-t-if="o.ts=1">一</i><i data-t-if="o.tv:gt=0">大</i><i data-t-if="o.tv:ne=1">違</i></p>` | `有違` | 条件 |
| V-08 | `<form data-t-scope="o"><input name="ts"></form>` | `value: [object Object]` | 欄の自動の値 |
| V-09 | `<form data-t-scope="o"><textarea name="sur"></textarea></form>` | `value: x�y` | 対になっていないサロゲート |
| V-10 | `<p title="?q={o.sur}">{o.sur}</p>` | `x�y` | 同（文字と属性） |
| V-11 | `<p>{d.v} {d.ok}</p>` | `[object Object] 良い` | とても深い入れ子 |
| V-12 | `<p title="{d.l}">{d.ok}</p>` | `良い` | とても深い配列があっても、ほかの項目が出る |
| S-01 | `<i data-t-list="ms"><b data-t-if="ms.id:ne=4">{ms.id}</b></i>` | `231` | `_sort=k`。深い 1 件があっても、ほかが並ぶ |
| S-02 | `<i data-t-list="mf">{mf.id}</i>` | `12` | `g=a`。深い 1 件があっても、ほかを絞り込める |
| S-03 | `<p>{mf._total}</p>` | `2` | 件数 |
| S-04 | `<i data-t-list="mt"><b data-t-if="mt.k:lt=9 mt.id:ne=2">{mt.id}</b></i>` | `31` | `_sort=n`。文字とオブジェクトが混ざった項目 |
| S-05 | `<link data-t-source="q" href="_sys/data/mix.json?g={o.sur}"><p>{o.ok}</p><i data-t-list="q">{q.id}</i>` | `良い` | 対になっていないサロゲートを、データを読む URL に入れる |

### 3.3 番号と入れ子の上限

`n(100)` は `a.a.…`（100 段の項目名）、`d(60)` は 60 段の入れ子の値。`番号` は「項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。」、`深さ` は「項目の入れ子が深すぎるため、保存しませんでした。」、`大きさ` は「送信内容が大きすぎます。」（英語のページでは `data-api.md` の表の英語の文）。どの文も、JSON は 400（`大きさ` は 413）、フォームは 303 で送信したページに戻る。断ったときは、保存済みのデータが 1 つも変わらないこと、1 秒以内に答えることも確かめる。`長さ` は一覧の長さ。「公開」は誰でも送れるフォームの結果（空なら「結果」と同じ）。

| ID | 送る項目 | 結果 | 公開 | 確かめること |
|---|---|---|---|---|
| L-01 | `{'m.0':'x','m.1.a':'y'}` | `{"m":["x",{"a":"y"}]}` | | 番号は一覧 |
| L-02 | `{'m.2':'x'}` | `{"m":[null,null,"x"]}` | | 抜けた番号 |
| L-03 | `{'m.01':'x','m.1e3':'y','m.0x1':'z','m.-1':'w','m.1st':'v'}` | `{"m":{"01":"x","1e3":"y","0x1":"z","-1":"w","1st":"v"}}` | | 番号でないものは名前になり、値が残る |
| L-04 | `{'m.d20261225':'x'}` | `{"m":{"d20261225":"x"}}` | | 文字を付けた日付 |
| L-05 | `{'m.0':'x','m.length':'0'}` | `{"m":["x"]}` | | 番号の後の名前で、一覧の長さが変わらない |
| L-06 | `{'m.name':'y','m.0':'x'}` | `{"m":{"0":"x","name":"y"}}` | | 名前が先なら、両方が名前 |
| L-07 | `{'sales.202412':'5'}` | `長さ 202413` | `大きさ` | 年月の番号は使える |
| L-08 | `{'a.999999':'1'}` | `長さ 1000000` | `大きさ` | 番号の上限ちょうど |
| L-09 | `{'a.1000000':'1'}` | `番号` | `大きさ` | 1 つ超え |
| L-10 | `{'a.499999':'1','b.499999.c':'1','a.3':'2'}` | `長さ 500000` | `大きさ` | 2 つの一覧の合計がちょうど |
| L-11 | `{'a.499999':'1','b.500000':'1'}` | `番号` | `大きさ` | 合計で 1 つ超え |
| L-12 | `{'x.a.1000000.b':'1'}` | `番号` | `大きさ` | 途中の番号 |
| L-13 | `{'a.99999999999999999999':'1'}` | `番号` | `大きさ` | とても大きな番号 |
| L-14 | `{[n(100)]:'1'}` | `保存` | | 入れ子の上限ちょうど |
| L-15 | `{[n(101)]:'1'}` | `深さ` | | 1 つ超え |
| L-16 | `{a:d(99)}` | `保存` | | JSON の値の中も数える。ちょうど |
| L-17 | `{a:d(100)}` | `深さ` | | 1 つ超え |
| L-18 | `{[n(40)]:d(60)}` | `保存` | | 項目名と値の合計。ちょうど |
| L-19 | `{[n(40)]:d(61)}` | `深さ` | | 1 つ超え |
| L-20 | `{'a.0':[d(97)]}` | `保存` | | 一覧も 1 段。ちょうど |
| L-21 | `{'a.0':[d(98)]}` | `深さ` | | 1 つ超え |
| L-22 | `{[n(5000)]:'1'}` | `深さ` | | とても深い項目名 |
| L-23 | `{a:d(5000)}` | `深さ` | | とても深い値 |

フォームに宣言した一覧の決まり（`api`）: `m.0.name` → `m.name` の順は 400 で何も保存しない（M-01）。逆の順は、両方が名前として保存される（M-02）。

### 3.4 画面での確認

| ID | 動かし方 | 確かめること |
|---|---|---|
| P-01 | `open` | `m.toString` という名前の項目を誰でも送れるフォームから保存した後、一覧のページが 200 で、`[object Object]` とほかのレコードが出る |
| P-02 | `open` | `x`・対になっていないサロゲート・`y` を保存した後、その値を `data-t-source` の URL に入れる一覧のページが 200 |
| P-03 | `open` | 空のままにする欄（スパム対策）にオブジェクトや一覧が入った送信は、保存しない。500 にならない |
| P-04 | `confirm` | 3.3 節の行を確認画面付きのフォームで送る。上限を超えたものは入力ページに戻って理由が出る。ほかは確認画面を通って、表のとおり保存される |
| P-05 | `confirm` | `m.toString` を送った確認画面が 200 で、`_sys.form.m` と `_sys.formLabel.m` が `[object Object]` |
| P-06 | `studio` | 3.3 節の行を Data 画面の作成と更新で送る。理由は英語で画面に出て、保存済みのデータは変わらない |
| P-07 | `studio` | `mix`・`o`・`deep` の Data 画面が開き、レコードが全部出る |
| P-08 | `studio` | 保存済みの一覧 `m`（`a`・`b` の 2 件）の更新。番号の行だけが変わり、一緒に送った名前（`length` を含む）は一覧に入らない。伸びた分がちょうど 100 万なら保存し、1 つ超えると理由を出して何も変えない |

### 3.5 ふつうの値は変わらない（`same`）

文字・数・真偽・`null`・空・日付・一覧・オブジェクト・HTML や Markdown の文など 22 の値を、文字・属性・全部のパイプ・計算・条件・欄・3.1 節の要素など 24 の書き方で表示し、変更前の版と同じ DOM になること（開発・本番）。`examples/bracify-books` の全ページも同じになること。

### 3.6 依存と Node.js の版

`bash "$W/deps.sh"` で動かす（npm から取るので 1〜3 分）。1 行ずつ `OK` か `NG` が出る。

```bash deps.sh
set -u; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ok() { if [ "$2" = "$3" ]; then echo "OK $1"; else echo "NG $1: 実際 $2 / 期待 $3"; fi; }
git -C "$R" archive HEAD > "$T/ci.tar"; mkdir "$T/ci" "$T/site" "$T/n"; tar xf "$T/ci.tar" -C "$T/ci"
echo '<!DOCTYPE html><html><head><link data-t-source="a" href="_sys/data/a.json"></head><body><p data-t-list="a" title="{a.n}">{a.n}</p></body></html>' > "$T/site/index.html"
mkdir -p "$T/site/_sys/data"; echo '[{"id":1,"n":"a<b>c"}]' > "$T/site/_sys/data/a.json"
p5() { (cd "$1" && node -p 'const v=require("fs").readFileSync(require("path").join(require.resolve("parse5",{paths:[require.resolve("jsdom")]}).split("parse5")[0],"parse5/package.json"),"utf8");JSON.parse(v).version.split(".").map(Number).map((n)=>String(n).padStart(3,0)).join("")>="008001001"'); }
# D-01〜D-04 リポジトリの npm ci
(cd "$T/ci" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null 2>&1); ok "D-01 npm ci" $? 0
ok "D-02 npm audit --omit=dev が 0 件" "$(cd "$T/ci" && npm audit --omit=dev --json | node -p 'JSON.parse(require("fs").readFileSync(0)).metadata.vulnerabilities.total')" 0
ok "D-03 jsdom が使う parse5 が 8.1.1 以上" "$(p5 "$T/ci/engine")" true
ok "D-04 lock の古い parse5" "$(node -p 'Object.entries(require(process.argv[1]).packages).filter(([k,v])=>k.endsWith("node_modules/parse5")&&!/^8\./.test(v.version)).length' "$T/ci/package-lock.json")" 0
ok "D-05 gui の依存" "$(node -p 'Object.keys(require(process.argv[1]).dependencies).sort().join()' "$R/gui/package.json")" @bracify/engine,sqlite3
ok "D-06 gui が読み込むもの" "$(cat "$R"/gui/*.js | grep -oE "(require\(|from )['\"][^'\"./][^'\"]*" | sed -E "s/.*['\"]//;s/^node://" | grep -vxE "$(node -p 'require("module").builtinModules.join("|")')|electron|sqlite3|@bracify/engine.*" | sort -u | tr '\n' ' ')" ''
# D-07〜D-09 公開先と同じ形: engine フォルダだけ、lock なし
cp -r "$T/ci/engine" "$T/pub"; rm -rf "$T/pub/node_modules"
(cd "$T/pub" && npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1); ok "D-07 公開先の形の npm install" $? 0
ok "D-08 公開先の parse5 が 8.1.1 以上" "$(p5 "$T/pub")" true
serve() { # node のパス, 番号: 起動して、ページを 1 回開く
  cp -r "$T/site" "$T/s$2"; "$1" "$T/pub/start.cjs" "$T/s$2" "$2" > "$T/$2.log" 2>&1 & local pid=$! h=''
  for _ in $(seq 40); do h=$(curl -s "http://127.0.0.1:$2/" | grep -o '<p .*</p>') && break; kill -0 $pid 2>/dev/null || break; sleep .25; done
  if kill -0 $pid 2>/dev/null; then kill $pid; wait $pid 2>/dev/null; echo "$h"; else wait $pid; echo "終了 $? $(cat "$T/$2.log")"; fi; }
PAGE='<p title="a&lt;b&gt;c">a&lt;b&gt;c</p>'; PORT0=$((20000 + RANDOM % 20000))
ok "D-09 公開先の形で起動してページが出る" "$(serve node $PORT0)" "$PAGE"
# D-10〜D-17 Node.js の版の境目
NEED='Bracify needs Node.js 20.19 or later (20.x), 22.12 or later (22.x), or 24 or later. This is Node.js'
i=0; for v in 20.18.3 20.19.0 22.11.0 22.12.0; do mkdir "$T/n/$v"; (cd "$T/n/$v" && npm init -y >/dev/null && npm i "node@$v" --no-audit --no-fund >/dev/null 2>&1) & done; wait
for v in 20.18.3 20.19.0 22.11.0 22.12.0; do i=$((i + 1)); N=$T/n/$v/node_modules/node/bin/node
  case $v in *.18.*|*.11.*) want="終了 1 $NEED $v." cw="1 $NEED $v.";; *) want=$PAGE cw="0 ";; esac
  ok "D-$((9 + i)) node $v のサーバー" "$(serve "$N" $((PORT0 + i)))" "$want"
  out=$("$N" "$R/cli/index.js" "$T/site" "$T/out$i" 2>&1 >/dev/null); c=$?; ok "D-$((13 + i)) node $v の CLI ビルド" "$c $out" "$cw"
done
```

| ID | 確かめること |
|---|---|
| D-01〜D-06 | `npm ci`、`npm audit --omit=dev` が 0 件、jsdom が使う parse5 の版、`gui/package.json` に使わない依存が無く、足りないものも無い |
| D-07〜D-09 | 公開先と同じ形で、インストール・起動・表示ができる。属性の `<` `>` は `&lt;` `&gt;` と書き出される |
| D-10〜D-17 | 20.18.3 と 22.11.0 は、必要な版を 1 行で標準エラーに出して終了コード 1。20.19.0 と 22.12.0 は動く（サーバーと CLI ビルド） |
| N-01〜N-13 | 公開のとき、使える版（20.19.0・20.20.1・22.12.0・22.24.0・24.0.0・25.1.0）なら入れず、使えない版（18.19.0・20.0.0・20.18.3・21.7.3・22.11.0・23.11.0・無し）なら `~/.bracify/node` に入れる（`MODE=publisher`） |

続けて、全テストと配布物を動かす。どれも失敗が 0 件であること（`$R` の中で）。

| ID | コマンド | 確かめること |
|---|---|---|
| T-01 | `npm test` | engine・examples・package の全テスト。文字にできない値の関連・radio・`currency` と、深い 1 件があるときの `:gte` と `_created_at` の並び替えは、ここで確かめる |
| T-02 | `cd engine && node --test tests/*.test.js` | `tests` 直下のテスト |
| T-03 | `cd engine && node --test $(find tests -name '*.test.js')` | 数え漏れの無い全部。件数が T-01 の engine の件数以上 |
| T-04 | `npm run package` | 組み立て・検査・起動の確認が最後まで通る。`socket.io` についての警告が無い |

### 3.7 文書

`docs` は、`CHANGELOG.md` と `docs/{ja,en}` の `attributes.md`・`data-api.md`・`deployment.md` で、見出し・箇条書き・表の行の数と、変更前から増えた行の数が日英で同じこと、必要な版・上限・断りの文が日英の両方にあることを確かめる。次は人が読む。

| ID | 読むところ | 確かめること |
|---|---|---|
| H-01 | `attributes.md` の「プレースホルダーの干渉回避と制限」 | 空白を入れる要素と、置き換えない要素が、日英で同じ。初めての人が `<pre>` を使えばよいと分かる |
| H-02 | `data-api.md` の「一覧の番号」「番号と入れ子の上限」と断りの表 | 上限の数、`a.b` は 2 段、大きな数を名前にする方法が日英で同じ |
| H-03 | `deployment.md` の Node.js の版（3 か所） | 同じ条件が書いてあり、Studio から公開する人は何もしなくてよいと分かる |
| H-04 | `CHANGELOG.md` の日英 | 互換性のない変更に、版・上限・番号・svg の 4 つがあり、それぞれ「どうすればよいか」がある |

## 4. スクリプト

```js safety.cjs
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { execFileSync } = require('child_process'), { pathToFileURL } = require('url');
const [, , R, ...only] = process.argv, MODE = process.env.MODE || 'dev', BASE = process.env.BASE, md = fs.readFileSync(process.env.MD, 'utf8');
const say = console.log; console.log = console.warn = console.error = () => {};
const { JSDOM } = require(require.resolve('jsdom', { paths: [R + '/engine'] })), TMP = fs.mkdtempSync(os.tmpdir() + '/safety-'), closers = [];
const SENDS = { api: 1, open: 1, confirm: 1, studio: 1 }; // ページの表を使わない動かし方
let ng = 0, n = 0;
const ok = (id, got, want) => { n++; if (got !== want) { ng++; say(`NG ${id}\n   実際 ${String(got).slice(0, 300)}\n   期待 ${String(want).slice(0, 300)}`); } };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const name = (k) => Array(k).fill('a').join('.'), d = (k) => { if (k > 1000) return '@deep ' + k; let v = 1; while (k--) v = { a: v }; return v; };
const json = (v) => JSON.stringify(v).replace(/"@deep (\d+)"/g, (_, x) => '{"a":'.repeat(x) + 1 + '}'.repeat(x)).replace(/"@list (\d+)"/g, (_, x) => '['.repeat(x) + 1 + ']'.repeat(x)); // 深い入れ子は、文字のまま作る
const DATA = Object.fromEntries(Object.entries(JSON.parse(/^```json data\n([\s\S]*?)^```$/m.exec(md)[1])).map(([k, v]) => [k, json(v)]));
const code = (c) => (/^`(.*)`$/.exec(c)?.[1] ?? c).replace(/\\\|/g, '|').replace(/⏎/g, '\n');
const table = (re, columns) => md.split('\n').map((l) => l.split(/(?<!\\)\|/).map((c) => c.trim())).filter((c) => re.test(c[1]) && c.length === columns + 2 && (!only.length || only.some((p) => c[1].startsWith(p))));
const LINK = { r: 'r', l: 'l', o: 'o', d: 'deep', ms: 'mix?_sort=k', mf: 'mix?g=a', mt: 'mix?_sort=n' }, link = (s, h) => `<link data-t-source="${s}" href="_sys/data/${h.replace(/^\w+/, '$&.json')}">`;
const page = (id, body, links = [], js = 'bracify.js', lang = 'ja') => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>${id}</title>${links.join('')}<script src="${js}"></script></head><body><em id="rdy" title="${id}">\\{ok}</em><main>${body}</main></body></html>`;
const rows = table(/^[ABVS]-\d+$/, 4).map((c) => ({ id: c[1], body: code(c[2]), want: code(c[3]), cond: c[1][0] === 'S', noscript: c[2].includes('<noscript'), twin: /[AB]/.test(c[1][0]) }));
const src = (r, x) => Object.entries(LINK).filter(([k]) => new RegExp(`[{"]${k}[."}]`).test(r.body)).map(([k, h]) => link(k, x ? k + 'x' : h));
const plain = (v) => Array.isArray(v) ? v.map(plain) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'id' ? x : 'x']));
const project = (dir, more = {}) => { for (const [k, v] of Object.entries(DATA)) write(`${dir}/_sys/data/${k}.json`, v); for (const k of ['r', 'l']) write(`${dir}/_sys/data/${k}x.json`, JSON.stringify(plain(JSON.parse(DATA[k]))));
  for (const r of MODE in SENDS ? [] : rows) { write(`${dir}/${r.id}.html`, page(r.id, r.body, src(r))); if (r.twin) write(`${dir}/${r.id}x.html`, page(r.id + 'x', r.body, src(r, true))); }
  for (const [f, h] of Object.entries(more)) write(`${dir}/${f}`, h); fs.copyFileSync(R + '/engine/lib/engine.cjs', dir + '/bracify.js'); return dir; };
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); closers.push(() => { s.closeAllConnections(); s.close(); }); return `http://127.0.0.1:${s.address().port}/`; };
const server = async (root, dir, dev, more = {}) => { const need = (m) => require(require.resolve(m, { paths: [root + '/engine'] })); if (!dev) process.env.BRACIFY_ADMIN_PASSWORD = 'password-1234';
  const s = new (require(root + '/engine/server/index.cjs'))(0, () => {}, { sqlite3: need('sqlite3'), dev, watch: false, publicMinMs: 0, ...more }); closers.push(() => s.stop()); const port = await s.start(); await s.setCurrentProjectPath(dir); return `http://localhost:${port}/`; };
const files = (dir) => { const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' }; // ファイルを配るだけのサーバー
  return listen(http.createServer((q, s) => { const f = path.join(dir, decodeURIComponent(q.url.split('?')[0])), is = fs.existsSync(f) && fs.statSync(f).isFile(); s.writeHead(is ? 200 : 404, { 'Content-Type': type[path.extname(f)] || 'text/plain' }); s.end(is ? fs.readFileSync(f) : ''); })); };
const chrome = async () => { const b = await require('playwright').chromium.launch(); closers.push(() => b.close()); return b; };
const localTab = async (b, dir) => { const c = await b.newContext(), p = await c.newPage(); // file:// で開くタブ。フォルダは選んである状態にする
  await c.exposeFunction('__fs', (rel) => { const f = path.join(dir, rel); if (!fs.existsSync(f)) return null; const is = fs.statSync(f).isDirectory(); return { d: is, t: is ? '' : fs.readFileSync(f, 'utf8') }; });
  await c.addInitScript(() => { const get = async (rel, is) => { const r = await window.__fs(rel); if (!r || r.d !== is) throw new Error('NotFoundError'); return r; }, yes = async () => 'granted';
    const folder = (rel) => ({ kind: 'directory', name: rel.split('/').pop(), queryPermission: yes, requestPermission: yes, getDirectoryHandle: async (k) => { await get(`${rel}/${k}`, true); return folder(`${rel}/${k}`); }, getFileHandle: async (k) => { const r = await get(`${rel}/${k}`, false); return { kind: 'file', name: k, getFile: async () => ({ name: k, text: async () => r.t }) }; } });
    const root = folder(''), ask = (v) => { const r = {}; setTimeout(() => { r.result = v; r.onsuccess?.({ target: r }); }); return r; };
    Object.defineProperty(window, 'indexedDB', { value: { open: () => ask({ objectStoreNames: { contains: () => true }, transaction: () => ({ objectStore: () => ({ get: () => ask(root), put() {}, delete() {} }) }) }) } }); });
  return p; };
const look = (at) => { const m = document.querySelector('main'), e = at && m.querySelector(at === 'value' ? 'input:not([type=hidden]), textarea' : `[${at}]`);
  return { text: !at ? m.textContent : at === 'value' ? e?.value : e?.getAttribute(at), names: [...document.body.querySelectorAll('*')].map((x) => x.localName).join(' '), t: !!document.querySelector('#t') }; };
const see = async (p, r) => { const g = await p.evaluate(look, /^([a-z]+): /.exec(r.want)?.[1]); g.text = (g.text ?? 'なし').replace(/[\ud800-\udbff](?![\udc00-\udfff])/g, '�'); return g; };
const check = (r, g, twin, shown = true) => { if (r.twin) { ok(r.id + ' の要素の並び', g.names, twin.names); ok(r.id + ' の #t の要素', g.t, false); }
  const w = r.want.replace(/^[a-z]+: /, ''); if (shown) ok(r.id + ' の表示', r.body.startsWith('<plaintext') ? g.text.slice(0, w.length) : g.text, w); };
const ready = (p, id) => p.waitForFunction((x) => { const e = document.querySelector('#rdy'); return e?.textContent === '{ok}' && e.title === x; }, id, { timeout: 10000 });
const each = async (list, open, fn) => { const q = [...list]; await Promise.all([1, 2, 3].map(async () => { const p = await open(); for (let r; (r = q.shift());) try { await fn(p, r); } catch (e) { ok(r.id + ' を開く', e.message, '開ける'); } })); };
const visit = async (b, u, list, js, open) => each(list, open || (async () => (await b.newContext({ javaScriptEnabled: js })).newPage()), async (p, r) => { const go = async (id) => { const s = await p.goto(`${u}${id}.html`); if (s && s.status() !== 200) throw new Error('状態 ' + s.status()); if (js) await ready(p, id); return see(p, r); };
  const twin = r.twin && await go(r.id + 'x'); check(r, await go(r.id), twin, !(js && r.noscript)); });
const both = async (u, list = rows) => { const b = await chrome(); await visit(b, u, list, true); await visit(b, u, list, false); };
const travel = async (p, u, list) => { const first = list[0].id; await p.goto(`${u}${first}.html`); await ready(p, first); await p.evaluate(() => { window.__k = 1; }); const go = async (r, id) => { await p.evaluate((x) => window.Bracify.navigate(x), `/${id}.html`); await ready(p, id); return see(p, r); };
  for (const r of [...list.slice(1), ...list.slice(0, -1).reverse()]) try { const twin = r.twin && await go(r, r.id + 'x'); check(r, await go(r, r.id), twin, !r.noscript); } catch (e) { ok(r.id + ' へ切り替える', e.message, '開ける'); } ok('再読み込みなし', await p.evaluate(() => window.__k), 1); };

// ---- 送信（3.3 節）
const TEXT = { 番号: ['項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。', 'Nothing was saved, because a number in a field name is too large or a list is too long.'], 深さ: ['項目の入れ子が深すぎるため、保存しませんでした。', 'Nothing was saved, because the fields are nested too deeply.'], 大きさ: ['送信内容が大きすぎます。', 'The form is too large.'] };
const limits = table(/^L-\d+$/, 5).map((c) => { const data = new Function('n', 'd', `return ${code(c[2])}`)(name, d); return { id: c[1], data, want: code(c[3]), open: code(c[4]) || code(c[3]), json: Object.values(data).some((v) => typeof v === 'object' || v.startsWith('@')) }; });
if (!only.length && (!rows.length || !limits.length)) { say('NG 表の行を読めない'); process.exit(1); }
const send = async (u, how, method, data, from) => { const headers = { Origin: new URL(u).origin, Referer: from, Connection: 'close' }; let body;
  if (how === 'json') { body = json(data); headers['Content-Type'] = headers.Accept = 'application/json'; } else { body = how === 'multipart' ? new FormData() : new URLSearchParams(); for (const [k, v] of Object.entries(data)) body.append(k, v); headers.Accept = 'text/html'; }
  const t = performance.now(), s = await fetch(u, { method, headers, body, redirect: 'manual' }), text = await s.text(), to = s.headers.get('location');
  return { status: s.status, ms: performance.now() - t, to, cookie: s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), error: how === 'json' ? (s.status >= 400 ? JSON.parse(text).error : null) : new URL(to || '/', u).searchParams.get('error') }; };
const strip = ({ id, _created_at, _updated_at, keep, ...r }) => r, sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v, str = (v) => JSON.stringify(sorted(v));
const judge = (id, want, r, rec, before, after, lang, how) => { if (TEXT[want]) { ok(id + ' の文', r.error, TEXT[want][lang === 'ja' ? 0 : 1]); ok(id + ' の状態', r.status, how === 'json' ? (want === '大きさ' ? 413 : 400) : 303); ok(id + ' で何も変わらない', after, before); ok(id + ' の時間', r.ms < 1000 || Math.round(r.ms), true); return; }
  ok(id + ' が保存される', [r.status < 400, r.error, !!rec].join(), 'true,,true'); if (!rec) return; const v = strip(rec);
  if (want.startsWith('長さ')) ok(id + ' の長さ', '長さ ' + Object.values(v)[0]?.length, want); else if (want !== '保存') ok(id + ' の値', str(v), str(JSON.parse(want))); };
const FORM = (e, more = '', at = '') => `<p id="e">{_sys.query.error}</p><form method="POST" action="/_sys/data/${e}.json" ${at}><input name="name">${more}<button>送る</button></form>`;
const hidden = async (u) => { const s = await fetch(u); const f = new JSDOM(await s.text()).window.document.querySelector('form'); return Object.fromEntries([...f.querySelectorAll('input[type=hidden]')].map((i) => [i.name, i.value])); };
const store = async (dir) => { const x = await require(R + '/engine/server/db/index.cjs').openProject(dir); closers.push(() => x.close()); // 保存されたデータを直接読む
  return { all: (e) => x.find(e, {}), text: async (e) => JSON.stringify(await x.find(e, {})), drop: (e, id) => x.remove(e, { id: String(id) }) }; };
const SETTINGS = { '_sys/settings.json': JSON.stringify({ version: 1, publicPerMinute: 100000, publicPerDay: 100000 }) };

const run = {
  async dev() { await both(await server(R, project(TMP + '/a'), MODE === 'dev')); },
  async cli() { execFileSync(process.execPath, [R + '/cli/index.js', project(TMP + '/a'), TMP + '/out'], { stdio: ['ignore', 'ignore', 'pipe'] }); await both(await files(TMP + '/out')); },
  async csr() { await visit(await chrome(), await files(project(TMP + '/a')), rows.filter((r) => !r.cond), true); },
  async nav() { const u = await server(R, project(TMP + '/a'), false), p = await (await chrome()).newPage();
    if (MODE === 'navold') await p.addInitScript(() => { const o = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); Object.defineProperty(Element.prototype, 'innerHTML', { ...o, get() { return o.get.call(this).replace(/="([^"]*)"/g, (m) => m.replace(/&lt;/g, '<').replace(/&gt;/g, '>')); } }); });
    await travel(p, u, rows); },
  async local() { const dir = project(TMP + '/a'), b = await chrome(); await visit(b, pathToFileURL(dir).href + '/', rows, true, () => localTab(b, dir)); },
  async navlocal() { const dir = project(TMP + '/a'); await travel(await localTab(await chrome(), dir), pathToFileURL(dir).href + '/', rows); },
  async api() { const dir = project(TMP + '/a', { 'ja.html': page('ja', FORM('gs')), 'en.html': page('en', FORM('gs'), [], 'bracify.js', 'en'), 'm.html': page('m', FORM('members', '<input name="m.0.name"><input name="m.name">')) }), u = await server(R, dir, true), at = u + '_sys/data/gs.json', db = await store(dir); let k = 0;
    for (const r of limits) for (const how of r.json ? ['json'] : ['form', 'json', 'multipart']) for (const method of ['POST', 'PUT']) { const lang = TEXT[r.want] && k % 2 ? 'en' : 'ja', id = `${++k}`, from = `${u}${lang}.html`, find = async () => (await db.all('gs')).find((x) => String(x.id) === id);
      if (method === 'PUT') await send(at, 'json', 'POST', { id, keep: 'k' }, from); const refuse = TEXT[r.want], before = refuse && await db.text('gs'), s = await send(at, how, method, { id, ...r.data }, from), rec = refuse ? null : await find(); judge(`${r.id} ${how} ${method} ${lang}`, r.want, s, rec, before, refuse && await db.text('gs'), lang, how);
      if (method === 'PUT' && rec) ok(`${r.id} ${how} PUT で送らない項目`, rec.keep, 'k'); if (rec || method === 'PUT') await db.drop('gs', id); }
    const m = u + '_sys/data/members.json'; ok('M-01', (await send(m, 'json', 'POST', { 'm.0.name': 'a', 'm.name': 'b' }, u + 'm.html')).status + (await db.text('members')), '400[]');
    await send(m, 'json', 'POST', { 'm.name': 'b', 'm.0.name': 'a' }, u + 'm.html'); ok('M-02', str((await db.all('members')).map(strip)), '[{"m":{"0":{"name":"a"},"name":"b"}}]'); },
  async open() { const list = [link('vs', 'vs')], dir = project(TMP + '/a', { ...SETTINGS, 'ja.html': page('ja', FORM('vs', '', 'data-t-access="public"')), 'en.html': page('en', FORM('vs', '', 'data-t-access="public"'), [], 'bracify.js', 'en'), 'list.html': page('list', '<p data-t-list="vs"><link data-t-source="q" href="_sys/data/vs.json?name={vs.name}">{vs.name}:{vs.m}</p>', list) }), u = await server(R, dir, false), at = u + '_sys/data/vs.json', extra = await hidden(u + 'ja.html'), db = await store(dir); let k = 0;
    const all = () => db.all('vs'), put = (how, data, lang = 'ja') => send(at, how, 'POST', { ...extra, ...data }, `${u}${lang}.html`), show = async () => { const s = await fetch(u + 'list.html'); return [s.status, [...new JSDOM(await s.text()).window.document.querySelectorAll('p')].map((e) => e.textContent)]; };
    ok('公開フォームの署名', !!extra['data-t-ts'], true);
    for (const r of limits) for (const how of r.json ? ['json'] : ['form', 'json', 'multipart']) { const lang = k++ % 2 ? 'en' : 'ja', before = await db.text('vs'), s = await put(how, { name: 'n' + k, ...r.data }, lang), rec = (await all()).find((x) => x.name === 'n' + k); if (rec) { delete rec.name; await db.drop('vs', rec.id); } judge(`${r.id} ${how} ${lang}`, r.open, s, rec, before, await db.text('vs'), lang, how); }
    await put('form', { name: 'zz', 'm.toString': '1' }); await put('form', { name: 'yy' }); let [st, l] = await show(); ok('P-01', [st, l.includes('zz:[object Object]'), l.includes('yy:')].join(), '200,true,true');
    await put('json', { name: 'x\ud800y' }); [st, l] = await show(); ok('P-02', [st, l.includes('x�y:'), l.includes('yy:')].join(), '200,true,true');
    const c = (await all()).length; for (const v of [{ toString: 1 }, {}, [], ['']]) { const s = await put('json', { name: 'trap', 'data-t-hp': v }); ok('P-03 ' + JSON.stringify(v), [s.status < 500, (await all()).length].join(), 'true,' + c); } },
  async confirm() { const F = (l) => page(l, FORM('asks', '', 'data-t-access="public" data-t-confirm="check.html"'), [], 'bracify.js', l), dir = project(TMP + '/a', { ...SETTINGS, 'ja.html': F('ja'), 'en.html': F('en'), 'check.html': page('check', '<p id="f">{_sys.form.m}</p><p id="l">{_sys.formLabel.m}</p><p id="n">{_sys.form.name}</p><form method="POST" action="/_sys/data/asks.json?_confirm=1"><button>送信する</button></form>') }), u = await server(R, dir, false), at = u + '_sys/data/asks.json', db = await store(dir); let k = 0;
    const input = async (data, lang) => send(at, 'form', 'POST', { ...await hidden(`${u}${lang}.html`), ...data }, `${u}${lang}.html`), open = async (s) => { const h = await fetch(new URL(s.to, u), { headers: { Cookie: s.cookie } }); return [h.status, new JSDOM(await h.text()).window.document]; };
    for (const r of limits.filter((x) => !x.json)) { const lang = k++ % 2 ? 'en' : 'ja', before = await db.text('asks'), s = await input({ name: 'n' + k, ...r.data }, lang);
      if (TEXT[r.open]) { judge(r.id, r.open, s, null, before, await db.text('asks'), lang, 'form'); const [st, doc] = await open(s); ok(r.id + ' 入力ページの表示', [st, doc.querySelector('#e')?.textContent].join(), '200,' + TEXT[r.open][lang === 'ja' ? 0 : 1]); continue; }
      ok(r.id + ' 確認画面へ', [new URL(s.to, u).pathname, await db.text('asks') === before].join(), '/check.html,true'); const [st, doc] = await open(s); ok(r.id + ' 確認画面', [st, doc.querySelector('#n').textContent].join(), '200,n' + k);
      const y = await fetch(at + '?_confirm=1', { method: 'POST', redirect: 'manual', headers: { Cookie: s.cookie, Origin: new URL(u).origin, Referer: u + 'check.html', Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' }), rec = (await db.all('asks')).find((x) => x.name === 'n' + k); if (rec) { delete rec.name; await db.drop('asks', rec.id); } judge(r.id, r.open, { status: y.status, error: null }, rec, '', '', lang, 'form'); }
    const [st, doc] = await open(await input({ name: 'p5', 'm.toString': '1' }, 'ja')); ok('P-05', [st, ...['#f', '#l', '#n'].map((x) => doc.querySelector(x)?.textContent)].join(), '200,[object Object],[object Object],p5'); },
  async studio() { const dir = project(TMP + '/p', { 'ja.html': page('ja', FORM('gs')) }); fs.cpSync(R + '/studio', TMP + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' }); const u = await server(R, TMP + '/studio', false, { manageProjects: true, dataDir: TMP + '/sd' }), db = await store(dir);
    const opened = await fetch(u + '_sys/studio/projects/open', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ path: dir }) }), pid = new URL(opened.headers.get('location'), u).searchParams.get('id');
    const screen = (e) => `${u}data/entity.html?project=${pid}&entity=${e}`, post = (act, data) => send(`${u}_sys/studio/records${act}project=${pid}&entity=gs`, 'form', 'POST', data, screen('gs')), p = await (await chrome()).newPage();
    for (const r of limits.filter((x) => !x.json)) for (const act of ['作成', '更新']) { if (act === '更新') await post('?', { keep: 'k' }); const old = (await db.all('gs'))[0], before = await db.text('gs'), s = await post(act === '作成' ? '?' : `/update?id=${old.id}&`, r.data), refuse = TEXT[r.want];
      judge(`${r.id} ${act}`, r.want, { ...s, status: s.status < 400 ? 303 : s.status }, refuse ? null : (await db.all('gs'))[0], before, refuse && await db.text('gs'), 'en', 'form'); for (const x of await db.all('gs')) await db.drop('gs', x.id);
      if (['L-09', 'L-15'].includes(r.id)) { await p.goto(new URL(s.to, u).href); ok(`P-06 ${r.id} ${act}の画面`, (await p.textContent('body')).includes(TEXT[r.want][1]), true); } }
    for (const [id, data, want] of [['P-08a', { 'm.1': 'c' }, '{"m":["a","c"]}'], ['P-08b', { 'm.name': 'x', 'm.length': '0', 'm.2': 'c' }, '{"m":["a","b","c"]}'], ['P-08c', { 'm.name': 'x', 'm.1000001': 'c' }, '長さ 1000002'], ['P-08d', { 'm.name': 'x', 'm.1000002': 'c' }, '番号']]) {
      await post('?', { 'm.0': 'a', 'm.1': 'b' }); const old = (await db.all('gs'))[0], before = await db.text('gs'), s = await post(`/update?id=${old.id}&`, data), refuse = TEXT[want];
      judge(id, want, { ...s, status: s.status < 400 ? 303 : s.status }, refuse ? null : (await db.all('gs'))[0], before, refuse && await db.text('gs'), 'en', 'form'); await db.drop('gs', old.id); }
    for (const [e, c] of [['mix', 4], ['o', 1], ['deep', 1]]) { const s = await p.goto(screen(e)); ok('P-07 ' + e, [s.status(), await p.locator('form[action*="records/delete"]').count()].join(), '200,' + c); } },
  async same() { const V = ['文字', '', 0, -1.5, 1234567, true, false, null, 'false', '0', '2026-12-11', '2026-12-11T00:30:00Z', 1700000000000, [], [1, 2], ['a', null, [3]], {}, { a: 1 }, { a: { b: [1] } }, '1 行目\n\n3 行目', '# 題\n- **太** [a](b.html)', '<b>x</b> & "引用" \'%\' 😀'];
    const T = ['<p>{V}</p>', '<p title="{V}" class="a-{V}">x</p>', ...['number', 'currency', "currency: 'USD'", 'uppercase', 'lowercase', 'truncate: 5', "default: 'なし'", "ternary: 'はい', 'いいえ'", 'json', 'lines', 'markdown', "date: 'yyyy/mm/dd HH:MM'"].map((f) => `<div>{V | ${f}}</div>`), '<p>{V * 2 + 1}</p>', '<p><i data-t-if="V">有</i><i data-t-if="!V">無</i><i data-t-if="V=1">一</i><i data-t-if="V:gt=0">正</i></p>', '<a href="x.html?q={V}">x</a>', '<a href="{V}">x</a>', '<form data-t-scope="w"><input name="K"><textarea name="K"></textarea><select name="K"><option value="文字">a</option><option value="0">b</option></select><input type="checkbox" name="K" value="1"></form>', '<ul data-t-list="V"><li>{V}</li></ul>', '<xmp>{V}</xmp>', '<iframe>{V}</iframe><noembed>{V}</noembed>', '<noscript><img alt="{V}"><p>{V}</p></noscript>', '<svg><text x="{V}">{V}</text></svg>'];
    const w = Object.fromEntries(V.map((v, i) => ['v' + i, v])), sec = T.map((t) => V.map((_, i) => `<section>${t.replace(/\bV\b/g, 'w.v' + i).replace(/\bK\b/g, 'v' + i)}</section>`).join('')).join(''), dom = async (u) => { const s = await fetch(u); return s.status + new JSDOM(await s.text()).serialize().replace(/(data-t-ts"[^>]*value=")[^"]*/g, '$1').split(new URL(u).origin).join(''); };
    for (const dev of [true, false]) { const [a, b] = await Promise.all([[BASE, 'a'], [R, 'b']].map(async ([root, k]) => { const dir = `${TMP}/${k}${dev}`; write(dir + '/w.html', page('w', sec, [link('w', 'w')])); write(dir + '/_sys/data/w.json', JSON.stringify(w)); return new JSDOM(await dom(await server(root, dir, dev) + 'w.html')).window.document; })), l = (x) => [...x.querySelectorAll('section')].map((e) => e.innerHTML), [x, y] = [l(a), l(b)];
      ok('節の数', y.length, T.length * V.length); y.forEach((h, i) => ok(`${dev ? '開発' : '本番'} ${T[Math.floor(i / V.length)]} ${JSON.stringify(V[i % V.length])}`, h, x[i])); }
    const ex = '/examples/bracify-books', pages = fs.readdirSync(R + ex).filter((f) => f.endsWith('.html')), now = Date.now(), [a, b] = await Promise.all([[BASE, 'xa'], [R, 'xb']].map(([root, k]) => { fs.cpSync(BASE + ex, `${TMP}/${k}`, { recursive: true }); return server(root, `${TMP}/${k}`, true, { now: () => now }); })); for (const f of pages) ok('examples ' + f, await dom(b + f), await dom(a + f)); },
  async publisher() { const { createFakeSsh, createKeyStore } = require(R + '/engine/tests/helpers/fake-ssh.cjs'), { publish } = require(R + '/engine/server/publish/publisher.cjs'); write(TMP + '/p/index.html', '<p>x</p>'); let k = 0;
    for (const [install, l] of [[false, ['v20.19.0', 'v20.20.1', 'v22.12.0', 'v22.24.0', 'v24.0.0', 'v25.1.0']], [true, ['v18.19.0', 'v20.0.0', 'v20.18.3', 'v21.7.3', 'v22.11.0', 'v23.11.0', '']]]) for (const NODE of l) { const f = createFakeSsh({ password: 'pw', diagnose: { NODE } });
      await publish({ target: { host: '203.0.113.10', port: 22, user: 'u', domain: '' }, auth: { password: 'pw' }, projectPath: TMP + '/p', projectId: 'p1', log() {}, transport: f.transport, keyStore: createKeyStore(), enginePath: R + '/engine' }); ok(`N-${String(++k).padStart(2, '0')} ${NODE || '無し'} で Node.js を入れる`, f.actionExecs().some((e) => /nodejs\.org/.test(e.cmd)), install); } },
  async docs() { const at = (root, f) => fs.readFileSync(`${root}/${f}`, 'utf8'), cl = (root) => { const s = at(root, 'CHANGELOG.md'), v = s.indexOf('# 日本語'), i = v < 0 ? s.search(/^#+ .*日本語/m) : v; return i > 0 ? [s.slice(i), s.slice(0, i)] : [s, '']; }, kinds = { 見出し: /^#+ /, 箇条書き: /^\s*- /, 表の行: /^\|/ };
    const count = (s, re) => s.split('\n').filter((l) => re.test(l)).length, docs = ['attributes', 'data-api', 'deployment'], pair = (root, f) => f === 'CHANGELOG.md' ? cl(root) : [at(root, `docs/ja/${f}.md`), at(root, `docs/en/${f}.md`)];
    for (const f of [...docs, 'CHANGELOG.md']) { const [ja, en] = pair(R, f), [ja0, en0] = pair(BASE, f); for (const [k, re] of Object.entries(kinds)) { if (f !== 'CHANGELOG.md') ok(`${f} の${k}の数`, count(en, re), count(ja, re)); ok(`${f} で増えた${k}の数`, count(en, re) - count(en0, re), count(ja, re) - count(ja0, re)); }
      const need = { attributes: ['< /xmp>', '<noembed>', '<pre>', '<math>'], 'data-api': ['1,000,000', '100', '1e3', 'd20261225'], deployment: ['20.19', '22.12', '24'], 'CHANGELOG.md': ['20.19', '22.12', '1,000,000', '< /xmp>', 'fill="{color}"', '[object Object]'] }[f]; for (const [k, s] of [['日本語', ja], ['英語', en]]) for (const x of need) ok(`${f} の${k}に ${x}`, s.includes(x), true); }
    for (const [ja, en] of [TEXT.番号, TEXT.深さ]) for (const s of pair(R, "data-api")) ok('断りの文', s.split('\n').some((l) => l.startsWith('|') && l.includes(ja) && l.includes(en)), true); },
};
run.prod = run.dev; run.navold = run.nav;
(async () => { const t = performance.now(); try { await run[MODE](); } catch (e) { ok('スクリプト', e.stack, '最後まで動く'); }
  for (const c of closers.reverse()) try { await c(); } catch { /* 終わっている */ } fs.rmSync(TMP, { recursive: true, force: true });
  say(`${Math.round((performance.now() - t) / 1000)} 秒`); say(`${MODE}: ${n - ng} / ${n} OK`); process.exit(ng || !n ? 1 : 0); })();
```

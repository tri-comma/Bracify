# テスト仕様書: 長い文章を安全に表示するパイプ `lines` / `markdown`（#126）

## 1. 目的と対象

`{ x | lines }`・`{ x | markdown }` が、文章を決まったタグだけの HTML にすること、入力した HTML と `{ }` が文字のまま表示されること、サーバー・ローカルモード・静的な書き出し・ページの移動で同じ表示になることを確かめる。あわせて、Studio で改行を含む文章を失わずに編集できることと、今までの表示が変わらないことを確かめる。

- 期待結果のもと: `docs/ja/pipes.md`（`lines`・`markdown`・共通のこと）、`studio.md`、`security.md`、合意済みの受け入れ条件（以下「条件」。番号は 11 節）。実装からは作っていない。
- 対象外: 画像・表などの対応していない記法、書き出し先や公開の手順、通知メール（パイプを通らない）。

## 2. 前提

### 2.1 環境

Node.js 20 以上、`npm install` 済み、Playwright（Chromium。どのフォルダからでも `require('playwright')` で使えること）。コマンドは bash。プロジェクトは一時フォルダに作る。ポートはどのスクリプトも空きを自動で選ぶ（決まった番号は使わない）。

```bash
export R=/home/user/Bracify                      # 確かめる版（リポジトリの場所）
export MD=$R/docs/test-specs/issue-126.md
unset TMPDIR; export W=$(mktemp -d) && export TMPDIR=$W    # スクリプトの一時フォルダも $W の中に作る
export BASE=${W:?}/base; mkdir "${W:?}/base"     # 変更前の版（61478ea）
git -C $R archive 61478ea | tar x -C "${W:?}/base" && ln -s $R/node_modules "${W:?}/base/node_modules"
for f in lib t126 more load studio old; do awk '/^```js '$f'.cjs$/{f=1;next} /^```$/{f=0} f' $MD > "${W:?}/$f.cjs"; node --check "${W:?}/$f.cjs"; done
```

### 2.2 実行

組は互いに独立しているので、同時に動かせる。1 本は 1 分以内に終わる。ただし `load`（時間を測る）は、ほかと同時に動かさない。

```bash
run() { : "${W:?}"; for a in "$@"; do timeout -k 30 120 node $W/${a%%:*}.cjs $(tr : ' ' <<<"${a#"${a%%:*}"}") > $W/$a.log 2>&1 & done; wait; for a in "$@"; do echo "== $a"; grep -vE '^OK' $W/$a.log; done; }
run t126:L:M:X:K t126:R:C:V:A t126:P:S:T         # 3〜6 節の表: 100 / 60 / 67
run more studio old                              # 7・9・10 節: 81 / 36 / 34
run load                                         # 8 節: 23
(cd $R && npm test); (cd $R/engine && node --test tests/*.test.js)    # 10 節
rm -rf "${W:?}"; unset TMPDIR W BASE             # すべて終わってから
```

- 項目ごとに `OK 番号`、または `NG 番号 動かし方`・実際・期待を出す。最後の行が `100 / 100 OK` のように、上のコメントの数で終われば合格（数が少なければ、動いていない項目がある）。最後の行が無ければ、途中で止まっている（合格ではない）。
- 1 項目だけ動かすときは番号を付ける: `node ${W:?}/t126.cjs K-03`。
- サーバーとブラウザはスクリプトが自分で止める。`timeout` で途中で止まったときも同じ（自分が起動したものだけを止めてから終わる）。
- 道具の確認: `PLAIN=1 R=${BASE:?} node ${W:?}/t126.cjs L M X K R P S T A` は、表の同じ文章をパイプ無しで表示し、変更前の版で `183 / 183 OK` になる。これが NG なら、環境かスクリプトの問題。

### 2.3 表の書き方

3〜6 節の表は `t126.cjs` がそのまま読んで動かす。

- 「書き方」の `{ x | … }` の `x` が「文章」の値になる。「書き方」の欄が無い表は `<div>{ x | markdown }</div>` で、期待結果はその `<div>` の中身。書き方や文章が複数あれば、すべての組を確かめる。期待結果が複数あれば、書き方（または文章）と順に対応する。
- `⏎` = 改行（LF）、`␍` = CR、`␉` = タブ、`␁` = 制御文字 U+0001。`=` で始まる文章は JSON の値（`=` だけは、項目が無い）。
- `☆` = 元の文章がそのまま文字で見えること。`★` = 文章の `](` から最後の `)` の前まで（URL）。`…中身…` = 書き方の `{ x | … }` が「中身」に変わり、ほかはそのまま。
- `一致` = 細かい結果は決めず、どの動かし方でも同じ DOM になり、増えたタグが `br` `p` `h2`〜`h6` `ul` `li` `strong` `a`、属性が `a` の `href` `rel` だけであることを確かめる。

ほかのデータ: `site.name` = `SECRET`、`s.t` = `T`、`s.b` = `**T**`、`s.v` = `# a⏎b⏎⏎- {site.name}`、`l` は `v` が `a⏎**b**` と `c` の 2 件、`nosrc` は無い。

どの行も、次の動かし方のすべてで、`data-t-*` を除いて `normalize()` した DOM を期待結果と比べる。

| 名前 | 動かし方 |
|---|---|
| ssr | 開発モードのサーバーを、JavaScript を無効にした Chromium で開く（`\{` `\}` `\\` は、エンジンが戻す前の形なので 1 回戻して比べる） |
| hyd / hyd2 | JavaScript を有効にして開く（hydration）／続けて `Bracify.initializeBracify()` をもう一度呼ぶ |
| spa / spa2 / spa3 | `start.html` からリンクで移動 → 戻る → 進む ／ 直接開いて `start.html` へ移動 → 戻る |
| csr・csr2・csr-spa・csr-spa2 | 変換前のファイルをただの HTTP サーバーで配り、ブラウザだけで描画する。2 回目の初期化と、リンクでの移動、戻る → 進むも |
| static / static-hyd | 静的な書き出しの結果を、JavaScript 無効 / 有効で開く |
| local・local2・local-spa | ローカルモード（`file://`、フォルダを選んだ状態。実物のエンジンを jsdom で動かす）。2 回目の初期化と、リンクでの移動も |
| local-real・local-real-spa | 同じことを、本物の Chromium の `file://` で行う（フォルダの選択だけをスクリプトが代わりに答える） |

## 3. `lines` と `markdown` の書き方

### 3.1 `lines`

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| L-01 | `<p>{ x \| lines }</p>` | `a⏎b` `a␍⏎b` `a␍b` | `<p>a<br>b</p>` | 改行の 3 つの種類 |
| L-02 | `<p>{ x \| lines }</p>` | `a⏎⏎b` `a⏎⏎⏎b` | `<p>a<br><br>b</p>` `<p>a<br><br><br>b</p>` | 空行は、入力した数だけ空く |
| L-03 | `<p>{ x \| lines }</p>` | `⏎⏎a⏎b⏎⏎` `␍⏎a⏎b␍⏎` | `<p>a<br>b</p>` | 最初と最後の空行は消える |
| L-04 | `<p>{ x \| lines }</p>` | `　字下げ⏎　二行目` | `<p>　字下げ<br>　二行目</p>` | 全角の字下げは残る |
| L-05 | `<p>{ x \| lines }</p>` | `# a⏎- b⏎**c** [d](e.html)` | `<p># a<br>- b<br>**c** [d](e.html)</p>` | Markdown の記号は文字のまま |
| L-06 | `<p>{ x \| lines }</p>` | `資料を送ってください。⏎よろしくお願いします。` `改行なし` | `<p>資料を送ってください。<br>よろしくお願いします。</p>` `<p>改行なし</p>` | docs の例と、改行の無い文章 |

### 3.2 `markdown`（docs の表の各行）

| ID | 文章 | 期待結果 | 確かめること |
|---|---|---|---|
| M-01 | `a⏎b` `a␍⏎b` | `<p>a<br>b</p>` | 続けて書いた行 |
| M-02 | `a⏎⏎b` `a⏎⏎⏎⏎b` `⏎a⏎⏎b⏎` | `<p>a</p><p>b</p>` | 空行（何行でも同じ） |
| M-03 | `# a⏎## b⏎### c⏎#### d⏎##### e⏎###### f` | `<h2>a</h2><h3>b</h3><h4>c</h4><h5>d</h5><h6>e</h6><h6>f</h6>` | 見出しは 1 つ下がり、`h6` まで |
| M-04 | `- りんご⏎- みかん` `* りんご⏎* みかん` `- りんご⏎  - みかん` | `<ul><li>りんご</li><li>みかん</li></ul>` | 箇条書き。字下げしても平ら |
| M-05 | `**大事なこと**` `a **大事なこと** b` `**大事⏎なこと**` | `<p><strong>大事なこと</strong></p>` `<p>a <strong>大事なこと</strong> b</p>` `<p>**大事<br>なこと**</p>` | 太字は 1 行の中 |
| M-06 | `[会社案内](about.html)` `[会社⏎案内](about.html)` | `<p><a href="about.html">会社案内</a></p>` `<p>[会社<br>案内](about.html)</p>` | リンクは 1 行の中 |
| M-07 | `####### x` `#x` `1. x` `*x*` `> x` `+ x` `＃ x` `---` `\| a \| b \|` `5*3*2` `-x` | `<p>☆</p>` | ほかの記号は文字のまま |
| M-08 | `` `x` `` | `<p>☆</p>` | 同じ（コード） |
| M-09 | `a⏎# b⏎- c⏎d` | `<p>a</p><h2>b</h2><ul><li>c</li></ul><p>d</p>` | 空行なしで続けたとき |
| M-10 | `# **a** [b](c.html)` `- **a** [b](c.html)` | `<h2><strong>a</strong> <a href="c.html">b</a></h2>` `<ul><li><strong>a</strong> <a href="c.html">b</a></li></ul>` | 見出しと箇条書きの中の太字・リンク |
| M-11 | `[**a**](b.html)` `**[a](b.html)**` `** a **` `****` `[ ](b.html)` `[a](b.html "題")` `- a⏎⏎- b` `#　a` `-　a` `- ` `  a⏎　b` | `一致` | docs で決めていない書き方 |

## 4. 安全性

### 4.1 入力した HTML

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| X-01 | `<p>{ x \| lines }</p>` | `<script>window.xss=1</script>` `<img src=x onerror=window.xss=1>` `</p><h1>a</h1>` `&lt;b&gt; &amp;` `<!-- a` `<svg onload=window.xss=1>` | `<p>☆</p>` | 文字として見え、動かない |
| X-02 | `<div>{ x \| markdown }</div>` | `<script>window.xss=1</script>` `<img src=x onerror=window.xss=1>` `</p></div><h1>a</h1>` `&lt;b&gt; &amp;` `<!-- a` `<svg onload=window.xss=1>` | `<div><p>☆</p></div>` | 同じ |
| X-03 | `<div>{ x \| markdown }</div>` | `# <i>a</i>⏎- <i>b</i>⏎**<i>c</i>**⏎⏎[<i>d</i>](e.html)` | `<div><h2>&lt;i>a&lt;/i></h2><ul><li>&lt;i>b&lt;/i></li></ul><p><strong>&lt;i>c&lt;/i></strong></p><p><a href="e.html">&lt;i>d&lt;/i></a></p></div>` | 記法の中 |
| X-04 | `<div>{ x \| markdown }</div>` | `[a](b"onmouseover="window.xss=1)` `[a](b" onmouseover="window.xss=1)` `[a](<b>)` `[a](b.html){onclick=window.xss=1}` | `一致` | 属性を増やせない |

### 4.2 リンクの URL

| ID | 文章 | 期待結果 | 確かめること |
|---|---|---|---|
| K-01 | `[a](about.html)` `[a](/x)` `[a](/contact.html)` `[a](#access)` `[a](?a)` `[a](mailto:a@example.com)` `[a](tel:0312345678)` | `<p><a href="★">a</a></p>` | リンクになる。`rel` は付かない |
| K-02 | `[a](https://example.com/)` `[a](http://example.com/)` `[a](HTTPS://example.com/)` `[a](https://example.com/a_(b))` `[a](https://example.com/?a=1&b=2#c)` | `<p><a href="★" rel="nofollow ugc noopener">a</a></p>` | `rel` が付く。`target` は付かない |
| K-03 | `[a](javascript:alert(1))` `[a](JavaScript:alert(1))` `[a](java␉script:alert(1))` `[a](␁javascript:alert(1))` `[a]( javascript:alert(1))` `[a](data:text/html,x)` `[a](data:image/png;base64,AAAA)` `[a](vbscript:x)` `[a](file:///etc/hosts)` `[a](ftp://example.com/)` `[a](//example.com/)` `[a](/\example.com/)` `[a](https:x)` `[a](a b.html)` `[a](https://example.com/a b)` | `<p>☆</p>` | リンクにならず、記法のまま文字で見える（制御文字は見えないので比べない） |
| K-04 | `詳しくは[こちら](a.html)と[次](b.html)へ` `！[a](b.html)` | `<p>詳しくは<a href="a.html">こちら</a>と<a href="b.html">次</a>へ</p>` `<p>！<a href="b.html">a</a></p>` | 文の中のリンク |
| K-05 | `![a](https://example.com/a.png)` `![a](a.png)` `a![b](https://example.com/)` | `<p>☆</p>` | 画像もリンクも作らない |

### 4.3 文章の中の `{ }` が置き換わらない

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| R-01 | `<p>{ x \| lines }</p>` | `{site.name}` `{_sys.user.role}` `{ site.name \| lines }` `\{x\}` `\\` `\\{site.name}` `{{site.name}}` `a⏎{site.name}⏎\{b\}⏎\\⏎{` | `<p>☆</p>` `<p>☆</p>` `<p>☆</p>` `<p>☆</p>` `<p>☆</p>` `<p>☆</p>` `<p>☆</p>` `<p>a<br>{site.name}<br>\{b\}<br>\\<br>{</p>` | 評価も、2 重の復元もされない |
| R-02 | `<div>{ x \| markdown }</div>` | `# {site.name}⏎- \{a\}⏎**{site.name}** \\` | `<div><h2>{site.name}</h2><ul><li>\{a\}</li></ul><p><strong>{site.name}</strong> \\</p></div>` | 作ったタグの中 |
| R-03 | `<div>{ x \| markdown }</div>` | `[{site.name}](/a?b={site.name})` | `<div><p><a href="/a?b={site.name}">{site.name}</a></p></div>` | リンクの文字と `href` |
| R-04 | `<p title="{ x \| lines }">b</p>` `<p title="{ x \| markdown }">b</p>` | `{site.name} \{x\} \\` | `…☆…` | 属性 |
| R-05 | `<p>{site.name}/{ x \| lines }/\{site.name\}</p>` | `{site.name}⏎\\` | `<p>SECRET/{site.name}<br>\\/{site.name}</p>` | 雛形の `{ }` は今までどおり |

## 5. 書く場所

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| P-01 | `<div>{ x \| lines }</div>` `<h1>{ x \| lines }</h1>` `<span>{ x \| lines }</span>` `<ul><li>{ x \| lines }</li></ul>` `<table><tbody><tr><td>{ x \| lines }</td></tr></tbody></table>` `<a href="/x">{ x \| lines }</a>` `<button>{ x \| lines }</button>` `<button><div>{ x \| lines }</div></button>` `<pre>{ x \| lines }</pre>` `<dl><dt>{ x \| lines }</dt></dl>` `<dl><dd>{ x \| lines }</dd></dl>` `<table><caption>{ x \| lines }</caption></table>` `<details><summary>{ x \| lines }</summary></details>` `<svg><foreignObject><div>{ x \| lines }</div></foreignObject></svg>` | `a⏎b` | `…a<br>b…` | 文字を書ける場所 |
| P-02 | `<div>{ x \| markdown }</div>` `<article>{ x \| markdown }</article>` `<section>{ x \| markdown }</section>` `<ul><li>{ x \| markdown }</li></ul>` `<table><tbody><tr><td>{ x \| markdown }</td></tr></tbody></table>` `<main>{ x \| markdown }</main>` `<blockquote>{ x \| markdown }</blockquote>` `<dl><dd>{ x \| markdown }</dd></dl>` | `# a⏎- b⏎**c**` | `…<h2>a</h2><ul><li>b</li></ul><p><strong>c</strong></p>…` | 段落を入れられる場所 |
| P-03 | `<p>{ x \| markdown }</p>` `<h1>{ x \| markdown }</h1>` `<span>{ x \| markdown }</span>` `<button>{ x \| markdown }</button>` | `# a⏎- b⏎**c**` | `…# a<br>- b<br><strong>c</strong>…` | 太字・リンク・改行だけの場所 |
| P-04 | `<p>{ x \| markdown }</p>` `<h1>{ x \| markdown }</h1>` `<span>{ x \| markdown }</span>` | `a [c](d.html)` | `…a <a href="d.html">c</a>…` | 同じ（リンク） |
| P-05 | `<p><a href="/x">{ x \| markdown }</a></p>` `<p><button>{ x \| markdown }</button></p>` | `a [c](d.html)` | `…a c…` | `<a>`・`<button>` の中のリンクは文字だけ |
| P-08 | `<div><a href="/x"><span>{ x \| markdown }</span></a></div>` `<p><button><b>{ x \| markdown }</b></button></p>` `<button><span>{ x \| markdown }</span></button>` | `a [c](d.html)` | `…a c…` | 離れた親が `<a>`・`<button>` でも、リンクは文字だけ |
| P-06 | `<div><a href="/x">{ x \| markdown }</a></div>` | `a [c](d.html)` | `…<p>a c</p>…` | `<div>` の中の `<a>` は段落を作る |
| P-07 | `<pre>{ x \| markdown }</pre>` `<dl><dt>{ x \| markdown }</dt><dd>b</dd></dl>` `<table><caption>{ x \| markdown }</caption></table>` `<details><summary>{ x \| markdown }</summary></details>` `<object>{ x \| markdown }</object>` `<object>{ x \| lines }</object>` `<svg><foreignObject><div>{ x \| markdown }</div></foreignObject></svg>` `<button><div>{ x \| markdown }</div></button>` `<label>{ x \| markdown }</label>` `<x-a>{ x \| markdown }</x-a>` | `# a⏎- b⏎⏎**c** [d](e.html)` | `一致` | どの動かし方でも同じ DOM |
| S-01 | `<div data-t-include="_parts/l.html"><p data-t-content="m">{ s.v \| lines }</p></div>` | `-` | `<div><div># a<br>b<br><br>- {site.name}</div></div>` | レイアウトの差し込み口 |
| S-02 | `<ul><li data-t-list="l">{ l.v \| markdown }</li></ul>` | `-` | `<ul><li><p>a<br><strong>b</strong></p></li><li><p>c</p></li></ul>` | 一覧の行 |
| S-03 | `<div data-t-scope="s">{ v \| markdown }</div>` | `-` | `<div><h2>a</h2><p>b</p><ul><li>{site.name}</li></ul></div>` | スコープ |
| S-04 | `<div data-t-include="_parts/p.html"></div>` | `-` | `<div><div><h2>a</h2><p>b</p><ul><li>{site.name}</li></ul></div></div>` | 部品 |

`title`・`meta` の行は、`<head>` に書いて確かめる（ローカルモードなどブラウザだけの描画では、もともと `<head>` を置き換えないので対象外。リンクで移動したときの `title` は、今までどおり改行が空白 1 つになる）。

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| T-01 | `<p title="{ x \| markdown }">b</p>` `<p title="{ x \| lines }">b</p>` `<input value="{ x \| lines }">` `<img alt="{ x \| markdown }">` `<iframe title="{ x \| lines }"></iframe>` | `# a⏎**b** [c](d.html)` | `…☆…` | 属性は元の文章（記号も改行も） |
| T-02 | `<textarea>{ x \| markdown }</textarea>` `<textarea>{ x \| lines }</textarea>` `<select><option>{ x \| markdown }</option></select>` `<select><optgroup label="{ x \| lines }"></optgroup></select>` `<datalist><option>{ x \| lines }</option></datalist>` `<svg><text>{ x \| markdown }</text></svg>` `<svg><text>{ x \| lines }</text></svg>` | `# a⏎**b** [c](d.html)` | `…☆…` | タグを入れられない場所 |
| T-05 | `<textarea>{ x \| markdown }</textarea>` `<textarea>{ x \| lines }</textarea>` `<select><option>{ x \| markdown }</option></select>` `<svg><text>{ x \| lines }</text></svg>` | `{site.name}⏎\{b\} \\` | `…☆…` | 文章の中の `{ }` は、ここでも置き換わらない |
| T-03 | `<title>{ x \| markdown }</title>` | `# a⏎**b** [c](d.html)` | `…☆…` | ページの題名 |
| T-04 | `<meta name="description" content="{ x \| lines }">` | `# a⏎**b** [c](d.html)` | `…☆…` | `content` |

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| A-01 | `<p data-t-if="s.b={ s.b \| markdown }">yes</p>` | `-` | `<p>yes</p>` | 条件の中は元の文章 |
| A-02 | `<div data-t-include="{ s.part \| markdown }"></div>` | `-` | `<div><div><h2>a</h2><p>b</p><ul><li>{site.name}</li></ul></div></div>` | 部品のパスは元の文章 |
| A-03 | `<p><b data-t-list="k">{k.id}</b></p>` | `-` | `<p><b>1</b></p>` | `k` は `href="_sys/data/l.json?k={ s.b \| markdown }"` のデータ。条件は元の文章 |

## 6. 連結と値の種類

| ID | 書き方 | 文章 | 期待結果 | 確かめること |
|---|---|---|---|---|
| C-01 | `<div>{ x \| markdown \| truncate: 8 }</div>` `<div>{ x \| truncate: 8 \| markdown }</div>` | `**a** bcdefgh` | `<div><p><strong>a</strong>...</p></div>` | どこに書いても最後に働く。記号も 1 文字 |
| C-02 | `<p>{ x \| lines \| default: 'なし' }</p>` `<p>{ x \| default: 'なし' \| lines }</p>` | `=null` `=""` `=` | `<p>なし</p>` | `default` |
| C-03 | `<div>{ x \| lines \| markdown }</div>` `<div>{ x \| markdown \| lines }</div>` `<div>{ x \| markdown \| markdown }</div>` | `**a**⏎b` | `<div><p><strong>a</strong><br>b</p></div>` | 両方なら `markdown`。2 回書いても 1 回分 |
| C-04 | `<p>{ x \| json \| lines }</p>` | `={"a":1}` | `<p>{<br>  "a": 1<br>}</p>` | `json` の整形が改行になる |
| C-05 | `<p>{ x \| lines \| uppercase }</p>` | `a⏎b` | `<p>A<br>B</p>` | タグは変わらない |
| C-06 | `<p>前{ x \| lines }中{s.t}後</p>` | `a⏎b` | `<p>前a<br>b中T後</p>` | 地の文と順序 |
| C-07 | `<p>{ x \| lines }{s.t}</p>` `<p>{s.t}{ x \| lines }</p>` `<p>{ x \| lines }{s.b \| markdown}</p>` | `a⏎b` | `<p>a<br>bT</p>` `<p>Ta<br>b</p>` `<p>a<br>b<strong>T</strong></p>` | 間に文字が無いとき |
| C-08 | `<p>{ x \| lines }{s.t}</p>` | `{s.t}⏎<br>⏎{ x \| lines }` | `<p>{s.t}<br>&lt;br><br>{ x \| lines }T</p>` | 値がパイプや変換の結果に似ていても、ただの文字 |
| C-09 | `<p>\{s.t \| lines}</p>` | `-` | `<p>{s.t \| lines}</p>` | 打ち消した書き方は文字のまま |
| C-10 | `<p>\{ \| {s.t \| lines}</p>` | `-` | `<p>{ \| T</p>` | 後ろだけ置き換わる |
| C-11 | `<p>\\{s.t \| lines}</p>` | `-` | `<p>\T</p>` | `\\` は `\` 1 文字 |
| C-12 | `<div>{ x \| markdown \| uppercase }</div>` | `[a](b.html)` | `<div><p><a href="B.HTML">A</a></p></div>` | `uppercase` はリンク先の URL も変える |
| V-01 | `<p>{ x \| lines }</p>` `<div>{ x \| markdown }</div>` | `=null` `=` `=""` `=[]` `=["a","b"]` `={"a":1}` `={"toString":1}` | `……` | 何も表示せず、ページも開ける |
| V-02 | `<p>{ x \| lines }</p>` `<p>{ x \| markdown }</p>` | `=0` `=false` `=12` | `…☆…` | 文字として表示 |
| V-03 | `<p>{nosrc.x \| lines}</p>` `<p>{nosrc.x \| markdown}</p>` | `-` | `<p>{nosrc.x \| lines}</p>` `<p>{nosrc.x \| markdown}</p>` | 未読み込みの間は `{…}` が残る（読み込み後は Q-04） |

## 7. 何も表示しない場所、上限、再描画（`more.cjs`）

N の行は、`x` を `MARK126⏎**b**` にして 1 行を 1 ページで開く。サーバーの HTML、hydration の後の DOM、ブラウザだけで描画した DOM（どれも `<script>` を除く）のどこにも `MARK126` が無く、「前」と「後」は残ること。B の行は、2.3 の動かし方のうち static と local を除くすべてで確かめる（続けて開き直しても、前の描画の数を持ち越さない）。N と Q-03 も、static と local では確かめない（同じエンジンで作るため）。

| ID | 書き方 | 確かめること |
|---|---|---|
| N-01 | `<noscript>前{ x \| lines }後</noscript>` `<iframe>前{ x \| markdown }後</iframe>` `<xmp>前{ x \| lines }後</xmp>` `<noembed>前{ x \| markdown }後</noembed>` `<noframes>前{ x \| lines }後</noframes>` `<plaintext>前{ x \| markdown }後` | 本文は空になる |
| N-02 | `<noscript><p>前{ x \| markdown }後</p></noscript>` `<noscript><div><b>前{ x \| lines }後</b></div></noscript>` | 祖先で判定する |
| N-03 | `<noscript><img alt="前{ x \| lines }後"></noscript>` `<noscript><p title="前{ x \| markdown }後">b</p></noscript>` | 中の属性も空になる |

| ID | 操作 | 期待結果 |
|---|---|---|
| B-01 | `lines` で改行 2,000 個 / 2,001 個 | 2,000 個は `<br>` 2,000 個。2,001 個は元の文章のまま（切り捨てない） |
| B-02 | `markdown` で 1 段落 + 改行 1,999 個 / 2,000 個 | 2,000 個のタグ / 元の文章のまま |
| B-03 | `markdown` で箇条書き 1,999 項目 / 2,000 項目（`ul` を足して 2,000 / 2,001） | 変換される / 元の文章のまま |
| B-04 | 改行 2,000 個の文章 10 個の後に、改行 1 個の文章 | 10 個は変換され、最後だけ元の文章のまま |
| B-05 | 改行 2,000 個 × 9、1,999 個、2 個、1 個の順 | 2 個の文章だけ元のまま。最後の 1 個は変換される（合計 20,000 個） |
| B-06 | `markdown` の 1 段落に `**a**` 1,999 個 / `[a](b)` 2,000 個 | 変換される（2,000 個のタグ） / 元の文章のまま |
| B-07 | `lines` で、改行 2,001 個の後に `{site.name}\{x\}` がある文章 | 元の文章のまま。`{ }` は置き換わらない |
| Q-01 | `/q.html?q=…`（`{?q \| lines}`）を開き、欄に入れて 2 回検索する（ページは再読み込みされず、描き直される）。文章は `{site.name}`、`<img onerror>`、`[a](javascript:…)`、`\{x\}` を含む 4 行 | そのたびに、入れた文章が 3 個の `<br>` で表示される。サーバーでもブラウザだけでも同じ |
| Q-02 | `404.html` に `{ s.v \| markdown }` を書き、無いページを開く | ステータス 404 で、見出しと箇条書きが出る |
| Q-03 | `<select><div>{ x \| lines }</div></select>` `<datalist><div>{ x \| markdown }</div></datalist>` | タグは作られず、文字は元の文章のまま |
| Q-04 | データのファイルが無い状態で開く → ファイルを作り、`initializeBracify()` をもう一度呼ぶ | `{late.v \| markdown}` が残る → 変換される |
| Q-05 | `Bracify.resolveValue('{x \| markdown}', …)` などを直接呼ぶ | 元の文章（文字列）が返る |
| Q-06 | `Engine` の `processElement` が処理した要素を記録する | 変換で作った要素は、その回には処理されない |
| Q-07 | `engine.cjs` に後読みの正規表現（`(?<=`・`(?<!`）が無い | 無い（古い Safari でも動く） |

## 8. 処理の重さ（`load.cjs`）

ほかの処理が動いていないときに行う。H-01 は、パイプ無しで同じ文章を表示する時間を引いた値で見る。

| ID | 操作 | 期待結果 |
|---|---|---|
| H-01 | 100 万文字の `[`、`**`、`** `、`[a](`、`[a]((`、`- ` + 空白、`#`、改行、`a⏎` の繰り返しを、`lines` と `markdown` で表示する | どれも 1 秒以内。例外にならない |
| H-02 | 改行 1,990 個の文章が 10 件ある一覧を、`<div>` の中と `<p>` の中に `lines` で表示する | どちらも 2 秒以内 |
| H-03 | サーバーで表示したページを Chromium で開く。文章は `{` + 空白 1 万個 + `{a \| lines}`。①パイプ無し ②同じ文の中に読み込んでいない `{nosrc.b \| lines}` ③`lines` | どれも、エンジンの処理（読み込みの終わりから `#rdy` が `{ok}` になるまで）が 1 秒以内 |

## 9. Studio（`studio.cjs`）

Studio と、`<textarea name="body">`（`maxlength` 無し）・`<textarea name="meta.text">`・`<input name="title">`・`<input name="memo">` のフォームに加え、同じ項目を `<input>` と `<textarea>` の両方で書いた `both`（`text`）・`num`（`number`）・`due`（`date`）・`at`（`time`）があるプロジェクトを作り、Chromium で画面を操作する。`_sys/data/posts.json` の 5 件は、`body` がそれぞれ改行 1 個（LF）、先頭に改行 1 個、先頭に改行 2 個、CRLF、CR。2 件目は `memo` にも改行がある。どれにも `_updated_at` がある。

| ID | 操作 | 期待結果 |
|---|---|---|
| U-01 | エンティティの画面で、5 件の「Edit」を開く | `body` と `meta.text` は複数行の欄。`title` は 1 行の欄。`memo` は改行のある 2 件目だけ複数行の欄。`both` は複数行の欄。`num`・`due`・`at` は、`textarea` と混ざっても `number`・`date`・`time` の欄のまま |
| U-02 | 同じ欄の値を見る | 改行を LF にそろえた保存済みの値と同じ（先頭の改行も残る） |
| U-03 | 5 件とも、何も直さずに「Save」を押す | 5 件の値も `_updated_at` も最初のまま変わらず、`posts.json` は 1 バイトも書き換わらない（更新日時も同じ） |
| U-04 | JavaScript を無効にして、同じことを行う | U-03 と同じ |
| U-05 | CRLF と CR の 2 件で、`title` だけを直して「Save」を押す | `title` と `_updated_at` が変わり、`body` と `meta.text` の改行の種類は変わらない。`posts.json` でも同じ |
| U-06 | 1 件目の `body` を、先頭に改行のある文章に書き換えて「Save」を押す | 先頭の改行も空行も残る |
| U-07 | 「Create Record」で、改行のある `body` を登録する → 何も直さずに「Save」を押す | 欄は複数行。改行が残る。2 回目の保存で値も `_updated_at` も変わらない |
| U-08 | `/project.html?id=p` の「Start Server」を押し、出たリンクの `view.html` を開く | `lines` の改行が `<br>`、`markdown` の見出しと箇条書きが表示される。サーバーは最後に「Stop Server」と同じ要求で止める |
| U-09 | 「Scaffold」を押し、できた `posts/edit.html` を見る | `body`・`meta.text`・`both` は `<textarea>`、`title` は `<input>`、`num`・`due`・`at` は専用の `<input>` |

## 10. 今までの動きが変わらないこと

| ID | 操作 | 期待結果 |
|---|---|---|
| O-01 | `old.cjs`: 変更前の `examples/bracify-books` の全ページを、変更前と今のエンジンで開いて比べる（サーバーの HTML と、ブラウザで処理した後の DOM） | 違いが無い |
| O-02 | `old.cjs`: `lines`・`markdown` を使わない書き方（今までのパイプ・計算・`\{`・いろいろな値）を、変更前と今で比べる | 違いが無い |
| O-03 | `cd $R && npm test` | すべて成功（`examples/bracify-books/bracify.js` がエンジンと同じことの確認も含む） |
| O-04 | `cd $R/engine && node --test tests/*.test.js` | すべて成功（`npm test` の `tests/**/*.test.js` は、シェルによってはこの階層のファイルを含まない） |
| O-05 | `git -C $R diff --stat 61478ea -- '*.test.js' package.json package-lock.json docs/ja/settings.md docs/en/settings.md` を見る | 設定と依存パッケージは増えていない。変更前からあるテストの期待値は変わっていない（テストの追加はよい） |
| O-06 | `docs/ja/pipes.md`・`studio.md`・`security.md` と `docs/en` の変更箇所、README の標準パイプの一覧、`examples` のパイプのページ、`CHANGELOG.md` を読む | 日本語と英語が同じ内容で、3〜9 節の結果と合う。変更が CHANGELOG にある |

## 11. 対応表

| 条件・docs | 内容 | 項目 |
|---|---|---|
| 1、pipes.md `lines` | 改行、空行、字下げ | L-01〜L-06, P-01 |
| 2、pipes.md `markdown` の表 | 各行の書き方、それ以外の記号 | M-01〜M-11 |
| 3、security.md | HTML の無害化 | X-01〜X-04 と、`一致` の行 |
| 4・5・6 | URL の可否、`rel`、画像 | K-01〜K-05 |
| 7 | `{ }` を再評価しない | R-01〜R-05, T-05, C-08, S-03, B-07, Q-01（すべての動かし方） |
| 8 | 置き場所ごとの SSR と CSR の一致 | P-01〜P-08, S-01〜S-04 |
| 9 | 行内だけの場所、`<a>`・`<button>` | P-03〜P-06, P-08 |
| 10 | 元の文章のままの場所 ／ 何も表示しない場所 | T-01〜T-05, Q-03 ／ N-01〜N-03 |
| 11 | 条件・データの指定・部品のパス・`resolveValue` | A-01〜A-03, Q-05 |
| 12 | 連結 | C-01〜C-05, C-12 |
| 13 | 地の文、隣り合う `{ }`、`\{`、後読み | C-06〜C-11, Q-07 |
| 14 | 値の種類、未読み込み | V-01〜V-03, Q-04 |
| 15、pipes.md「長すぎる文章」 | 2,000 / 20,000 の境目 | B-01〜B-07 |
| 16 | 性能 | H-01〜H-03 |
| 17 | 作った要素を同じ回に処理しない | Q-06 |
| 18、studio.md | データ管理、雛形、プレビュー | U-01〜U-09 |
| 19 | 互換性、既存のテスト | O-01〜O-06 |
| pipes.md 冒頭 | 404 ページなど、ほかの経路 | Q-01, Q-02 |

## 12. スクリプト

2.1 のコマンドが取り出す。`lib.cjs` は共通の部分。

```js lib.cjs
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), url = require('url');
const { R } = process.env, req = (p) => require(path.join(R, p)), say = console.log;
if (!R) { say('R にリポジトリの場所を入れてください'); process.exit(1); }
console.log = console.warn = console.error = () => {};
const { JSDOM } = req('node_modules/jsdom'), { chromium } = require('playwright'), sqlite3 = req('node_modules/sqlite3');
const write = (d, files) => { for (const [f, v] of Object.entries(files)) { const p = path.join(d, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); } return d; };
const tmp = (files = {}) => write(fs.mkdtempSync(path.join(os.tmpdir(), 't126-')), files);
const closers = [], results = { ok: 0, n: 0 };
const check = (id, ok, got = '', want = '') => { results.n++; if (ok) { results.ok++; say('OK', id); } else say(`NG ${id}\n   実際 ${String(got).slice(0, 600)}${want === '' ? '' : `\n   期待 ${String(want).slice(0, 600)}`}`); };
// 終わったら、自分で起動したものだけを止める
const closeAll = async () => { for (const c of closers.splice(0).reverse()) await Promise.race([c(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {}); };
let stopping = false;
process.on('SIGTERM', () => { if (stopping) return; stopping = true; say('NG 時間切れで止めました'); closeAll().then(() => process.exit(1)); });
const main = (fn) => fn().catch((e) => { if (!stopping) { results.n++; say('NG 途中で止まりました', e.stack); } }).then(async () => {
  if (stopping) return;
  await closeAll(); say(`${results.ok} / ${results.n} OK`); process.exit(results.n && results.ok === results.n ? 0 : 1);
});
// ページ。最後の #rdy は、エンジンの処理がすべて終わると {ok} になる
const page = (body, head = '', srcs = ['c', 'site', 's']) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
${srcs.map((n) => `<link data-t-source="${n}" href="_sys/data/${n}.json?id=1">`).join('')}${head}<script src="bracify.js"></script></head>
<body><nav><a id="home" href="start.html">start</a></nav><i id="rdy">\\{ok\\}</i>${body}</body></html>`;
async function serve(dir, root = R, opts = { dev: true }) { // Bracify のサーバー
  const s = new (require(root + '/engine/server/index.cjs'))(0, () => {}, { sqlite3, ...opts });
  await s.setCurrentProjectPath(dir); const port = await s.start(); s.off = () => s.stop(); closers.push(s.off);
  return `http://localhost:${port}/`;
}
async function raw(dir) { // ファイルを配るだけのサーバー
  const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };
  const s = http.createServer((q, r) => { const f = path.join(dir, decodeURIComponent(q.url.split('?')[0]));
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
    r.setHeader('Content-Type', type[path.extname(f)] || 'text/plain'); r.end(fs.readFileSync(f)); });
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); closers.push(async () => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}/`;
}
async function browser() {
  const b = await chromium.launch(); closers.push(() => b.close());
  const open = async (js) => { const p = await (await b.newContext({ javaScriptEnabled: js })).newPage(); p.setDefaultTimeout(15000); return p; };
  return { on: await open(true), off: await open(false), file: async (dir) => { // file:// で開くページ。フォルダは選んである状態にする
    const c = await b.newContext(), p = await c.newPage(); p.setDefaultTimeout(15000);
    await c.exposeFunction('__fs', (rel) => { const f = path.join(dir, rel); if (!fs.existsSync(f)) return null; const d = fs.statSync(f).isDirectory(); return { d, t: d ? '' : fs.readFileSync(f, 'utf8') }; });
    await c.addInitScript(() => {
      const get = async (rel, d) => { const r = await window.__fs(rel); if (!r || r.d !== d) throw new Error('NotFoundError'); return r; }, yes = async () => 'granted';
      const folder = (rel) => ({ kind: 'directory', name: rel.split('/').pop(), queryPermission: yes, requestPermission: yes, getDirectoryHandle: async (n) => { await get(`${rel}/${n}`, true); return folder(`${rel}/${n}`); },
        getFileHandle: async (n) => { const r = await get(`${rel}/${n}`, false); return { kind: 'file', name: n, getFile: async () => ({ name: n, text: async () => r.t }) }; } });
      const root = folder(''), ask = (v) => { const r = {}; setTimeout(() => { r.result = v; r.onsuccess?.({ target: r }); }); return r; }; window.showDirectoryPicker = async () => root;
      Object.defineProperty(window, 'indexedDB', { value: { open: () => ask({ objectStoreNames: { contains: () => true }, transaction: () => ({ objectStore: () => ({ get: () => ask(root), put() {}, delete() {} }) }) }) } });
    });
    return p; } };
}
const ready = (p, sec = true) => p.waitForFunction((s) => document.querySelector('#rdy')?.textContent === '{ok}' && !!document.querySelector('section') === s, sec);
// DOM を文字にする。隣り合う文字はつながり、空の文字ノードは消える（normalize と同じ）
const dump = (n, un) => {
  const t = (s) => (un ? s.replace(/\\([\\{}])/g, '$1') : s).replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '⏎').replace(/\r/g, '␍');
  const kids = (e) => { let s = '', w = ''; for (const c of e.childNodes) if (c.nodeType === 3) w += c.nodeValue; else if (c.nodeType === 1) { s += t(w) + el(c); w = ''; } return s + t(w); };
  const el = (e) => `<${e.localName}${[...e.attributes].filter((a) => !/^data-t-(if|list|scope|include|content|source)$/.test(a.name)).map((a) => ` ${a.name}="${t(a.value)}"`).sort().join('')}>${e.localName === 'br' ? '' : kids(e) + `</${e.localName}>`}`;
  return n.localName === 'section' ? kids(n) : el(n);
};
const collect = ([src, un]) => { // ページの中で動く
  const dump = eval(src), o = { xss: String(window.xss) };
  for (const e of document.querySelectorAll('section, title, meta[name=description]')) o[e.id || e.localName] = dump(e, un);
  return o;
};
// 1 ページを、すべての動かし方で開く
async function* modes({ srv, csr, out, real, dir, on, off }, g) {
  const get = async (p, un) => p.evaluate(collect, ['(' + dump + ')', un]), again = (p) => p.evaluate(() => window.Bracify.initializeBracify()), f = g + '.html';
  const click = async (p, id, sec) => { await p.click('#' + id); await ready(p, sec); };
  await off.goto(srv + f); yield ['ssr', await get(off, true)];
  await on.goto(srv + f); await ready(on); yield ['hyd', await get(on)]; await again(on); yield ['hyd2', await get(on)];
  await click(on, 'home', false); await on.goBack(); await ready(on); yield ['spa3', await get(on)];
  await on.goto(srv + 'start.html'); await ready(on, false); await click(on, g, true); yield ['spa', await get(on)];
  await on.goBack(); await ready(on, false); await on.goForward(); await ready(on); yield ['spa2', await get(on)];
  await on.goto(csr + f); await ready(on); yield ['csr', await get(on)]; await again(on); yield ['csr2', await get(on)];
  await on.goto(csr + 'start.html'); await ready(on, false); await click(on, g, true); yield ['csr-spa', await get(on)];
  await on.goBack(); await ready(on, false); await on.goForward(); await ready(on); yield ['csr-spa2', await get(on)];
  if (out) { await off.goto(out + f); yield ['static', await get(off, true)]; await on.goto(out + f); await ready(on); yield ['static-hyd', await get(on)]; }
  if (real) { const u = url.pathToFileURL(dir).href + '/'; await real.goto(u + f); await ready(real); yield ['local-real', await get(real)]; await real.goto(u + 'start.html'); await ready(real, false); await click(real, g, true); yield ['local-real-spa', await get(real)]; }
}
async function* local(dir, g) { // サーバーをすべて止めてから使う（window などを置き換えるため）
  const { bootLocal } = req('examples/tests/local-helpers.cjs'), get = (p) => { const o = { xss: String(p.win.xss) }; for (const e of p.doc.querySelectorAll('section')) o[e.id] = dump(e); return o; };
  let p = bootLocal({ root: dir, page: g + '.html' }); await p.ready(); yield ['local', get(p)]; await p.Bracify.initializeBracify(); yield ['local2', get(p)]; p.cleanup();
  p = bootLocal({ root: dir, page: 'start.html' }); await p.ready(); await p.click('#' + g); yield ['local-spa', get(p)]; p.cleanup();
}
const start = (gs) => page(gs.map((g) => `<a id="${g}" href="${g}.html">${g}</a> `).join(''), '', []);
const build = async (dir) => { const out = tmp(); const r = await req('engine/server/static-build.cjs').build({ inputDir: dir, outputDir: out, log() {}, warn() {} }); if (r.errors.length) check('書き出し', false, JSON.stringify(r.errors)); return out; };
const engine = () => fs.readFileSync(R + '/engine/lib/engine.cjs', 'utf8');
module.exports = { fs, path, R, req, say, JSDOM, sqlite3, write, tmp, check, main, page, serve, raw, browser, ready, dump, modes, local, start, build, engine, closers };
```

```js t126.cjs
const { fs, JSDOM, tmp, check, main, page, serve, raw, browser, dump, modes, local, start, build, engine, closers } = require('./lib.cjs');
const only = process.argv.slice(2), PLAIN = !!process.env.PLAIN, esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dec = (s) => s.replace(/⏎/g, '\n').replace(/[␀-␟]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x2400));
const spans = (c) => [...c.matchAll(/(`+)(.+?)\1(?!`)/g)].map((m) => dec(m[1].length > 1 ? m[2].trim() : m[2]));
const plain = (s) => (PLAIN ? s.replace(/\{\s*([\w.]+)\s*\|[^}]*\}/g, '{ $1 }') : s), HOLE = /\{ x(?: \|[^}]*)? \}/;
const data = { id: '1' }, rows = [], groups = {};
for (const l of fs.readFileSync(process.env.MD, 'utf8').split('\n')) {
  const c = l.split(/(?<!\\)\|/).map((x) => x.replace(/\\\|/g, '|').trim()), id = c[1];
  if (!/^[LMXKRPSTCVA]-\d+$/.test(id || '') || c.length < 6 || (only.length && !only.some((o) => id.startsWith(o)))) continue;
  const own = c.length > 6, tpls = own ? spans(c[2]) : ['<div>{ x | markdown }</div>'], texts = spans(c[own ? 3 : 2]), want = spans(c[own ? 4 : 3]); let k = 0;
  tpls.forEach((tpl, t) => texts.forEach((text, i) => {
    if (PLAIN) text = text.replace(/\r\n?/g, '\n');
    const key = (id + String.fromCharCode(97 + k++)).replace('-', ''), v = text[0] !== '=' ? text : text === '=' ? undefined : JSON.parse(text.slice(1)); data[key] = v;
    let w = want.length > 1 ? want[want.length === tpls.length ? t : i] : want[0];
    if (PLAIN) { if (HOLE.test(tpl) && !tpl.replace(HOLE, '').includes('{')) w = '…☆…'; else w = undefined; } else if (w === '一致') w = undefined; else if (w && !own) w = `<div>${w}</div>`;
    const url = (/\]\((.*)\)/.exec(text) || [])[1], fill = (s) => s.replace(/☆/g, () => esc(String(v))).replace(/★/g, () => esc(url || ''));
    if (w && /^…[^]*…$/.test(w)) { const inner = w.slice(1, -1); w = tpl.replace(HOLE, () => fill(inner)); } else if (w) w = fill(w);
    const head = /^<(title|meta)/.exec(tpl)?.[1], r = { id: `${id}${k > 1 || tpls.length * texts.length > 1 ? '(' + k + ')' : ''}`, key: head || key, head, tpl, want: w };
    if (w !== undefined) { const d = new JSDOM(head ? w : `<section>${w}</section>`).window.document; r.want = dump(d.querySelector(head || 'section')); }
    r.html = plain(tpl).replace(/\{ x\b/g, `{ c.${key}`); rows.push(r); (groups[id[0]] ||= []).push(r);
  }));
}
const ALLOW = /^(br|p|h[2-6]|ul|li|strong|a)$/;
const extra = (tpl, got) => [...got.matchAll(/<([\w-]+)([^>]*)>/g)].filter(([, t, a]) => !new RegExp(`<${t}[ >]`).test(tpl) && (!ALLOW.test(t) || (t === 'a' ? a.replace(/ (href|rel)="[^"]*"/g, '') : a))).map((m) => m[0]);
main(async () => {
  const gs = Object.keys(groups), files = {
    'bracify.js': engine(), 'start.html': start(gs), '_parts/p.html': plain('<div>{ s.v | markdown }</div>'), '_parts/l.html': '<div data-t-content="m"></div>',
    '_sys/data/c.json': [data], '_sys/data/site.json': [{ id: '1', name: 'SECRET' }], '_sys/data/l.json': [{ id: '1', v: 'a\n**b**', k: '**T**' }, { id: '2', v: 'c', k: 'x' }],
    '_sys/data/s.json': [{ id: '1', t: 'T', b: '**T**', part: '_parts/p.html', v: '# a\nb\n\n- {site.name}' }] };
  for (const g of gs) files[g + '.html'] = page((g === 'A' ? plain('<link data-t-source="k" href="_sys/data/l.json?k={ s.b | markdown }">') : '') + groups[g].filter((r) => !r.head).map((r) => `<section id="${r.key}">${r.html}</section>`).join('\n'), groups[g].filter((r) => r.head).map((r) => r.html).join('') + '<link data-t-source="l" href="_sys/data/l.json">');
  const dir = tmp(files), seen = {}, b = await browser();
  const note = (g, [m, got]) => { if (got.xss !== 'undefined') check(`${g} ${m} スクリプトが動いた`, false, got.xss); for (const r of groups[g]) if (!r.head || !/csr|local/.test(m)) (seen[r.id] ||= []).push([m, r.head === 'title' && /spa/.test(m) && got.title === r.want.replace(/⏎/g, ' ') ? r.want : got[r.key]]); };
  const env = { srv: await serve(dir), csr: await raw(dir), out: await raw(await build(dir)), real: await b.file(dir), dir, ...b };
  for (const g of gs) for await (const x of modes(env, g)) note(g, x);
  for (const c of closers.splice(0).reverse()) await c();
  for (const g of gs) for await (const x of local(dir, g)) note(g, x);
  for (const r of rows) {
    const want = r.want ?? seen[r.id][0][1], bad = seen[r.id].filter(([, v]) => v !== want), ext = r.want === undefined ? extra(r.tpl, want || '') : [];
    check([r.id, ...bad.map((x) => x[0])].join(' '), !bad.length && !ext.length && want !== undefined, ext.length ? `許可していないタグ ${ext}` : bad[0]?.[1], want);
  }
});
```

```js more.cjs
const { fs, path, req, JSDOM, tmp, write, check, main, page, serve, raw, browser, ready, modes, start, engine } = require('./lib.cjs');
const only = process.argv.slice(2), PLAIN = !!process.env.PLAIN, on = (id) => !only.length || only.some((o) => id.startsWith(o)), plain = (s) => (PLAIN ? s.replace(/\s*\|\s*(lines|markdown)/g, '') : s);
const clean = (s) => s.replace(/<script[^]*?<\/script>/g, ''), nl = (n, s = 'a') => (s + '\n').repeat(n) + s, li = (n) => Array(n).fill('- a').join('\n');
const LIMIT = { // ページ: [[項目, パイプ, 文章, 作られるタグの数（0 = 元の文章のまま）]…]
  b1: [['B-01 2,000', 'lines', nl(2000), 2000], ['B-01 2,001', 'lines', nl(2001), 0], ['B-02 2,000', 'markdown', nl(1999), 2000], ['B-02 2,001', 'markdown', nl(2000), 0], ['B-03 2,000', 'markdown', li(1999), 2000], ['B-03 2,001', 'markdown', li(2000), 0]],
  b2: [...Array.from({ length: 10 }, (_, i) => ['B-04 ' + (i + 1), 'lines', nl(2000), 2000]), ['B-04 最後', 'lines', nl(1), 0]],
  b3: [...[2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 1999].map((n, i) => ['B-05 ' + (i + 1), 'lines', nl(n), n]), ['B-05 2 個', 'lines', nl(2), 0], ['B-05 1 個', 'lines', nl(1), 1]],
  b4: [['B-06 2,000', 'markdown', Array(1999).fill('**a**').join(' '), 2000], ['B-06 2,001', 'markdown', Array(2000).fill('[a](b)').join(' '), 0], ['B-07', 'lines', nl(2001) + '{site.name}\\{x\\}', 0]] };
const TEXT = (n) => `${n}{site.name}\n<img src=x onerror=window.xss=1>\n[a](javascript:alert(1))\n\\{x\\}`;
main(async () => {
  const c = { id: '1', x: 'MARK126\n**b**' }, files = { 'bracify.js': engine(), 'start.html': start(Object.keys(LIMIT)), '_sys/data/site.json': [{ id: '1', name: 'SECRET' }], '_sys/data/s.json': [{ id: '1', v: '# a\n- b' }] }, ns = [];
  for (const l of fs.readFileSync(process.env.MD, 'utf8').split('\n')) if (/^\| N-\d+ /.test(l) && on(l.slice(2))) for (const [, t] of l.replace(/\\\|/g, '|').matchAll(/`([^`]*\{ x[^`]*)`/g)) { const f = `n${ns.length}.html`; ns.push([l.slice(2, 6), t, f]); files[f] = page(`<section>${t.replace('{ x', '{ c.x')}${t.startsWith('<plaintext') ? '' : '</section>'}`); }
  for (const [g, list] of Object.entries(LIMIT)) files[g + '.html'] = page(list.map(([, pipe, text], i) => { c[g + '_' + i] = text; return `<section id="${g}_${i}"><div>{ c.${g}_${i} | ${pipe} }</div></section>`; }).join('\n'));
  Object.assign(files, { '_sys/data/c.json': [c], 'q.html': page(plain('<section><form action="q.html"><textarea name="q"></textarea><button>go</button></form><p id="r">{?q | lines}</p></section>')), '404.html': page(plain('<section>{ s.v | markdown }</section>')),
    'sel.html': page('<section id="sel"><select><div>{ c.x | lines }</div></select></section><section id="dl"><datalist><div>{ c.x | markdown }</div></datalist></section>'), 'late.html': page(plain('<section><div id="r">{late.v | markdown}</div></section>'), '', ['late']) });
  const dir = tmp(files), b = await browser(), srv = await serve(dir), csr = await raw(dir), env = { srv, csr, dir, ...b }, get = async (u) => (await fetch(u)).text();
  const judge = (id, how, html) => { const h = clean(html); check(`${id} ${how}`, !h.includes('MARK126') && h.includes('前後'), h.slice(h.indexOf('<section'))); };
  for (const [id, t, f] of ns) {
    judge(`${id} ${t}`, 'サーバー', await get(srv + f));
    for (const [how, o] of [['hydration', srv], ['ブラウザだけ', csr]]) { await b.on.goto(o + f); await b.on.waitForFunction(() => document.querySelector('#rdy').textContent === '{ok}'); judge(`${id} ${t}`, how, await b.on.evaluate(() => document.documentElement.outerHTML)); }
  }
  if (on('B')) for (const [g, list] of Object.entries(LIMIT)) {
    const bad = {}; for await (const [m, got] of modes(env, g)) list.forEach(([id, , text, n], i) => {
      const h = got[`${g}_${i}`] || '', made = (h.match(/<(br|p|ul|li|strong|a)[ >]/g) || []).length, same = h === `<div>${text.replace(/\n/g, '⏎')}</div>`;
      if (n ? made !== n : !same) (bad[id] ||= []).push(`${m}: ${made} 個${same ? '（元の文章のまま）' : ''}`); });
    for (const [id, , , n] of list) check(id, !bad[id], bad[id], n || '元の文章のまま');
  }
  const show = (p) => p.$eval('#r', (e) => [e.innerText.replace(/\n$/, ''), e.querySelectorAll('br').length, e.children.length, String(window.xss), window.__k]);
  if (on('Q-01')) for (const [how, o] of [['サーバー', srv], ['ブラウザだけ', csr]]) {
    const eq = (id, [t, br, kids, xss, k], n) => check(`Q-01 ${how} ${id}`, t.replace(/\s+/g, ' ') === TEXT(n).replace(/\s+/g, ' ') && (PLAIN || (br === 3 && kids === 3)) && xss === 'undefined' && (id === '開く' || k === 1), JSON.stringify([t, br, kids, xss, k]), TEXT(n));
    await b.on.goto(o + 'q.html?q=' + encodeURIComponent(TEXT(1).replace(/\n/g, '\r\n'))); await ready(b.on); eq('開く', await show(b.on), 1); await b.on.evaluate(() => { window.__k = 1; });
    for (const n of [2, 3]) { await b.on.fill('textarea', TEXT(n)); await b.on.click('button'); await b.on.waitForFunction((n) => document.querySelector('#r')?.textContent[0] === n && document.querySelector('#rdy')?.textContent === '{ok}', String(n)); eq(`検索 ${n - 1}`, await show(b.on), n); }
  }
  if (on('Q-02')) { const r = await fetch(srv + 'nothing.html', { headers: { Accept: 'text/html' } }), t = await r.text(); check('Q-02', r.status === 404 && t.includes(PLAIN ? '# a\n- b' : '<section><h2>a</h2><ul><li>b</li></ul></section>'), r.status + clean(t)); }
  if (on('Q-03')) for (const [how, p, u] of [['サーバー', b.off, srv], ['hydration', b.on, srv], ['ブラウザだけ', b.on, csr]]) {
    await p.goto(u + 'sel.html'); if (p === b.on) await ready(p);
    for (const id of ['sel', 'dl']) { const [t, made] = await p.$eval('#' + id, (e) => [e.textContent, e.querySelectorAll('br, p, strong').length]); check(`Q-03 ${id} ${how}`, t === c.x && !made, JSON.stringify([t, made]), c.x); }
  }
  if (on('Q-04')) {
    const html = () => b.on.$eval('#r', (e) => e.innerHTML); await b.on.goto(csr + 'late.html'); await ready(b.on); const before = await html(), want = PLAIN ? '**a**' : '<p><strong>a</strong></p>';
    write(dir, { '_sys/data/late.json': [{ id: '1', v: '**a**' }] }); await b.on.evaluate(() => window.Bracify.initializeBracify()); const after = await html();
    check('Q-04', before === plain('{late.v | markdown}') && after === want, before + ' → ' + after, want);
  }
  if (on('Q-05')) { const B = req('engine/lib/engine.cjs'), x = '# a\n<b> [c](d.html)'; for (const p of ['lines', 'markdown', 'markdown | lines']) { const v = B.resolveValue(`{x | ${p}}`, { x }); check('Q-05 ' + p, v === x, JSON.stringify(v), JSON.stringify(x)); } }
  if (on('Q-06')) {
    const { Engine } = req('engine/lib/engine.cjs'), d = new JSDOM('<div>{x | markdown}<i>b</i></div>').window.document, e = new Engine({}), seen = [], run = e.processElement; e.processElement = function (el, ...a) { seen.push(el.localName); return run.call(this, el, ...a); };
    await e.processElement(d.body, { x: '# a\n\n- **b** [c](d.html)' }, {}); check('Q-06', seen.join() === 'body,div,i' && !!d.querySelector('div > h2'), seen + ' ' + d.body.innerHTML, 'body,div,i が処理され、h2 ができる');
  }
  if (on('Q-07')) check('Q-07', !/\(\?<[=!]/.test(engine()));
});
```

```js load.cjs
const { req, tmp, check, main, page, serve, browser, ready, engine } = require('./lib.cjs'), { processHTML } = req('engine/server/renderer.cjs');
const render = async (body, data) => { const t = performance.now(), h = await processHTML(`<!DOCTYPE html><html><body>${body}</body></html>`, { _sys: { query: {}, params: {} }, ...data }, async () => null, async () => null, null); return [Math.round(performance.now() - t), h]; };
main(async () => {
  const fill = (s) => s.repeat(Math.ceil(1e6 / s.length)); await render('<div>{x}</div>', { x: 'a' });
  for (const [name, x] of Object.entries({ '[': fill('['), '**': fill('**'), '**+空白': fill('** '), '[a](': fill('[a]('), '[a]((': fill('[a](('), '- +空白': '- ' + fill(' '), '#': fill('#'), 改行: fill('\n'), 'a+改行': fill('a\n') })) {
    const [base] = await render('<div>{x}</div>', { x });
    for (const p of ['lines', 'markdown']) { const [ms] = await render(`<div>{x | ${p}}</div>`, { x }); check(`H-01 ${name} ${p}: ${ms - base} ミリ秒`, ms - base <= 1000, ms - base); }
  }
  const l = Array.from({ length: 10 }, (_, i) => ({ id: String(i), v: 'a\n'.repeat(1990) + 'a' }));
  for (const t of ['div', 'p']) { const [ms, h] = await render(`<div><${t} data-t-list="l">{l.v | lines}</${t}></div>`, { l }), n = (h.match(/<br>/g) || []).length; check(`H-02 ${t}: ${ms} ミリ秒`, ms <= 2000 && n === 19900, `<br> ${n} 個`, '<br> 19900 個'); }
  const dir = tmp({ 'bracify.js': engine(), '_sys/data/c.json': [{ id: '1', v: '{' + ' '.repeat(10000) + '{a | lines}' }], ...Object.fromEntries(['{c.v}', '{c.v} {nosrc.b | lines}', '{c.v | lines}'].map((t, i) => [`h${i + 1}.html`, page(`<section>${t}</section>`, '', ['c'])])) }), srv = await serve(dir), { on } = await browser();
  await on.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { const e = document.querySelector('#rdy'); new MutationObserver(() => { window.__t = performance.now() - performance.getEntriesByType('navigation')[0].domInteractive; }).observe(e, { childList: true, characterData: true, subtree: true }); }));
  for (const i of [1, 2, 3]) { await on.goto(`${srv}h${i}.html`); await ready(on); const [ms, t] = await on.evaluate(() => [Math.round(window.__t), document.querySelector('section').textContent]); check(`H-03 ${i}: ${ms} ミリ秒`, ms <= 1000 && t.startsWith('{' + ' '.repeat(10000) + '{a | lines}'), `${ms} ${t.replace(/ +/g, ' ')}`); }
});
```

```js studio.cjs
const { fs, path, R, req, tmp, check, main, browser, serve, engine, closers } = require('./lib.cjs'), db = req('engine/server/db/index.cjs');
const only = process.argv.slice(2), on = (id) => !only.length || only.includes(id), lf = (s) => s.replace(/\r\n?/g, '\n'), AT = '2026-01-01T00:00:00.000Z', J = JSON.stringify, MIX = [['both', 'text'], ['num', 'number'], ['due', 'date'], ['at', 'time']];
const bodies = ['a\nb', '\n先頭', '\n\n二つ', 'a\r\nb\r\n\r\nc', 'a\rb'], rows = bodies.map((body, i) => ({ id: String(i + 1), title: 'T' + (i + 1), body, memo: i === 1 ? 'x\ny' : 'm', both: 'b', num: 5, due: '2026-01-02', at: '09:30', meta: { text: body }, _created_at: AT, _updated_at: AT }));
main(async () => {
  const head = '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><link data-t-source="posts" href="_sys/data/posts.json?id=1"><script src="bracify.js"></script></head><body>';
  const dir = tmp({ 'bracify.js': engine(), '_sys/data/posts.json': J(rows) + '\n\n', 'index.html': head + '<form method="POST" action="/_sys/data/posts.json"><input name="title"><textarea name="body"></textarea><input name="memo"><textarea name="meta.text"></textarea>' + MIX.map(([n, t]) => `<input type="${t}" name="${n}">`).join('') + '<button>Save</button></form><form method="POST" action="/_sys/data/posts.json">' + MIX.map(([n]) => `<textarea name="${n}"></textarea>`).join('') + '</form></body></html>',
    'view.html': head + '<p id="l">{ posts.body | lines }</p><div id="m">{ posts.title | markdown }</div></body></html>' }), file = path.join(dir, '_sys/data/posts.json'), studio = tmp();
  fs.cpSync(R + '/studio', studio, { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
  const o = await serve(studio, R, { manageProjects: true }), b = await browser(), ENT = o + 'data/entity.html?project=p&entity=posts';
  await fetch(o + '_sys/data/projects.json', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: o.slice(0, -1) }, body: J({ id: 'p', name: 'p', path: dir, port: '0', status: 'stopped' }) });
  const all = async () => { const m = await db.openProject(dir); try { return Object.fromEntries((await m.find('posts', {})).map((r) => [r.id, r])); } finally { await m.close(); } };
  const pick = (r) => J([r.title, r.body, r.memo, r.meta?.text, r.both, r.num, r.due, r.at, r._updated_at]), stat = () => fs.readFileSync(file, 'utf8') + fs.statSync(file).mtimeMs;
  const edit = async (p, id) => { await p.goto(ENT); const f = p.locator(`form[action*="records/update"][action$="id=${id}"]`); await p.locator('details', { has: f }).locator('summary').click(); return f; };
  const save = async (p, f) => { const [r] = await Promise.all([p.waitForResponse((r) => r.request().method() === 'POST'), f.locator('button').press('Enter')]); await p.waitForLoadState(); if (/error=/.test(r.headers().location || p.url())) check('保存', false, r.headers().location || p.url()); };
  const tag = (f, n) => f.locator(`[name="${n}"]`).evaluate((e) => (e.localName === 'input' && e.type !== 'text' ? e.type : e.localName)), val = (f, n) => f.locator(`[name="${n}"]`).inputValue();
  for (const r of rows) {
    const f = await edit(b.on, r.id), tags = J(await Promise.all(['title', 'body', 'memo', 'meta.text', 'both', 'num', 'due', 'at'].map((n) => tag(f, n)))), want = J(['input', 'textarea', r.id === '2' ? 'textarea' : 'input', 'textarea', 'textarea', 'number', 'date', 'time']);
    if (on('U-01')) check('U-01 ' + r.id, tags === want, tags, want);
    if (on('U-02')) { const got = J([await val(f, 'body'), await val(f, 'memo'), await val(f, 'meta.text')]), w = J([lf(r.body), r.memo, lf(r.body)]); check('U-02 ' + r.id, got === w, got, w); }
  }
  for (const [id, p] of [['U-03', b.on], ['U-04', b.off]]) if (on(id)) {
    const s = stat(); for (const r of rows) { const was = pick(r); await save(p, await edit(p, r.id)); const now = pick((await all())[r.id]); check(`${id} ${r.id}`, now === was, now, was); }
    check(id + ' ファイル', stat() === s, fs.readFileSync(file, 'utf8'));
  }
  if (on('U-05')) for (const id of ['4', '5']) {
    const f = await edit(b.on, id); await f.locator('[name="title"]').fill('新しい題名'); await save(b.on, f); const r = (await all())[id], x = JSON.parse(fs.readFileSync(file, 'utf8')).find((y) => y.id === id), w = bodies[id - 1];
    check('U-05 ' + id, [r, x].every((y) => y.title === '新しい題名' && y.body === w && y.meta.text === w) && r._updated_at > AT, J([r, x]), J(w));
  }
  if (on('U-06')) { const t = '\n一行目\n\n　二行目', f = await edit(b.on, '1'); await f.locator('[name="body"]').fill(t); await save(b.on, f); const g = (await all())['1'].body; check('U-06', lf(g) === t, J(g), J(t)); }
  if (on('U-07')) {
    await b.on.goto(ENT); const f = b.on.locator('form[action*="/records?"]'), t = 'x\n\ny'; check('U-07 欄', (await tag(f, 'body')) === 'textarea', await tag(f, 'body'), 'textarea');
    await f.locator('[name="title"]').fill('new'); await f.locator('[name="body"]').fill(t); await save(b.on, f); const r = Object.values(await all()).find((x) => x.title === 'new'); check('U-07 登録', lf(r?.body || '') === t, J(r), J(t));
    if (r) { await save(b.on, await edit(b.on, r.id)); const n = (await all())[r.id]; check('U-07 直さない保存', pick(n) === pick(r), pick(n), pick(r)); }
  }
  if (on('U-08')) {
    const f = await edit(b.on, '1'); await f.locator('[name="body"]').fill('a\nb'); await f.locator('[name="title"]').fill('# x'); await save(b.on, f);
    closers.push(() => fetch(o + '_sys/server/stop', { method: 'POST', headers: { Origin: o.slice(0, -1), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'id=p' }));
    await b.on.goto(o + 'project.html?id=p'); await b.on.locator('form[action="/_sys/server/start"] button').click(); const u = await b.on.locator('a[target="_blank"][href^="http://localhost:"]').first().getAttribute('href');
    await b.on.goto(u + 'view.html'); const g = [await b.on.locator('#l').innerHTML(), await b.on.locator('#m').innerHTML()].join(' '); check('U-08', g === 'a<br>b <h2>x</h2>', g, 'a<br>b <h2>x</h2>');
  }
  if (on('U-09')) { await b.on.goto(ENT); await save(b.on, b.on.locator('form[action*="/scaffold?"]')); const h = fs.readFileSync(dir + '/posts/edit.html', 'utf8'); for (const [n, t] of [['body', 'textarea'], ['meta.text', 'textarea'], ['title', 'input'], ['both', 'textarea'], ['num', 'input type="number"'], ['due', 'input type="date"'], ['at', 'input type="time"']]) check('U-09 ' + n, new RegExp(`<${t}[^>]*name="${n.replace('.', '\\.')}"`).test(h), (h.match(new RegExp(`<\\w+[^>]*name="${n}"[^>]*>`)) || [])[0], t); }
});
```

```js old.cjs
const { fs, path, R, tmp, check, main, page, serve, browser, ready } = require('./lib.cjs'), { BASE } = process.env;
const exprs = ['{c.t}', '{c.n}', '{c.z}', '{c.f}', '{c.no}', '{nosrc.x}', '{nosrc.x | uppercase}', '{c.t | truncate: 5}', '{c.t | uppercase | truncate: 4}', "{c.e | default: 'なし'}", "{c.f | ternary: 'はい', 'いいえ'}", '{c.l | json}', '{c.n * 1.1 | number}', '{c.n | currency}', "{c.d | date: 'yyyy/mm/dd'}",
  '{c.t} {c.n}', '{c.n}{c.z}', '\\{c.t}', '\\\\{c.t}', '{ c.b }', '{c.t | nopipe}', '{lines}', '{c.lines}', '{c.markdown | lowercase}', "{c.e | default: 'lines | markdown'}", '\\{c.t | lines\\}'];
main(async () => {
  const names = fs.readdirSync(BASE + '/examples/bracify-books').filter((f) => f.endsWith('.html')), ex = [...names, 'books.html?status=published', 'book.html?id=1', 'author.html?id=1', 'book-edit.html?id=1'];
  const body = exprs.map((e) => `<p>${e}</p><p title="${e.replace(/"/g, '&quot;')}">a</p>`).join('') + '<textarea>{c.t}</textarea><select><option>{c.t}</option></select><pre>{c.t}</pre>';
  const c = { id: '1', t: '# a\n**b** <i>c</i> {c.n} \\{x\\} [d](e.html)', n: 1500, z: 0, f: false, e: '', l: ['a', { b: 1 }], d: '2026-12-11', b: '\\', lines: 'L\n1', markdown: '# M' }, got = {}, b = await browser(), now = () => 1700000000000;
  for (const [k, root] of [['old', BASE], ['new', R]]) {
    const js = { 'bracify.js': fs.readFileSync(root + '/engine/lib/engine.cjs', 'utf8') }, a = tmp(js), x = tmp({ ...js, 'c.html': page(`<section>${body}</section>`, '', ['c']), '_sys/data/c.json': [c] });
    fs.cpSync(BASE + '/examples/bracify-books', a, { recursive: true, filter: (f) => path.basename(f) !== 'bracify.js' && !/data\.db/.test(f) });
    const clean = (h, u) => h.replaceAll(u, '/').replace(/(name="data-t-ts" value=")[^"]*/g, '$1'); got[k] = {};
    for (const [d, pages] of [[a, ex], [x, ['c.html']]]) { const u = await serve(d, root, { dev: true, now }); for (const p of pages) {
      got[k][p + ' サーバー'] = clean(await (await fetch(u + p)).text(), u); await b.on.goto(u + p, { waitUntil: 'networkidle' }); got[k][p + ' ブラウザ'] = clean(await b.on.evaluate(() => document.documentElement.outerHTML), u); } }
  }
  for (const p of Object.keys(got.old)) { const [o, n] = [got.old[p], got.new[p]]; let i = 0; while (i < o.length && o[i] === n[i]) i++; check(`${p.startsWith('c.html') ? 'O-02' : 'O-01'} ${p}`, o === n, n.slice(i - 60, i + 200), o.slice(i - 60, i + 200)); }
});
```

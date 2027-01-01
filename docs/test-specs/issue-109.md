# テスト仕様書: 書き込みフックとカスタムデータソース（#109）

## 1. 目的と対象

`_sys/hooks`・`_sys/sources` のプログラムが `docs/ja/` のとおりに動くこと、**許可するまで動かないこと**、プログラムの無いプロジェクトが何も変わらないことを確かめる。

- 期待結果のもと: `docs/ja/hooks.md`（主）・`data-api.md`・`data-transfer.md`・`deployment.md`・`local-mode.md`・`security.md`・`settings.md`・`studio.md`・`studio-terms.md`。
- 対象外（できないこと）: npm のパッケージ、隔離して動かすこと、TypeScript・ESM、定期実行、独自の URL。終わらない繰り返しと `process.exit()` は防げないので、試さない。
- 確認方法: **画** = Chromium + Playwright、**H** = curl とファイル、**自** = 自動テスト（3 節 A。ほかの節の「自 A-xx」は、その行が成功していれば足りる）、**目** = 読んで確かめる。

## 2. 前提と動かし方

Linux、Node.js 20.19 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash。ポート 4600〜4605・4700・4790・4800〜4803 が空いていること。外部へは送らない（docs の例の `example.com` だけを、手元の模擬サーバーに置き換える）。上から順に実行する。

```bash
export R=/path/to/Bracify                          # 確かめる版（npm install 済み）
export W=$(mktemp -d) && export LC_ALL=C.UTF-8 BRACIFY_ADMIN_PASSWORD=admin-pass-109 && [ -d "$W" ] || exit 1
BASEREV=ad3c964                                    # 変更前の版（origin/main）
B=http://localhost:4600; P=http://localhost:4601; M=http://localhost:4602; S=http://localhost:4700; V=http://127.0.0.1:4800
awk '/^```js t109.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-109.md > $W/t109.cjs
node $W/t109.cjs files
ready() { for _ in $(seq 100); do grep -qs "$2" $W/$1.log && return; sleep 0.2; done; echo "$1 が起動しない"; }
# run 名前 フォルダ ポート オプション...: サーバーを起動する。stop 名前: 止める
declare -A PIDS
run() { local n=$1 d=$2 p=$3; shift 3; : > $W/$n.log; node $R/engine/start.cjs $d $p "$@" >> $W/$n.log 2>&1 & PIDS[$n]=$!; ready $n 'Server ready'; }
stop() { kill ${PIDS[$1]}; wait ${PIDS[$1]} 2> /dev/null; unset "PIDS[$1]"; }
prod() { BRACIFY_DATA_DIR=$W/pub run prod $W/site 4601 "$@"; login $P; }
login() { curl -s -o /dev/null -c $W/${1##*:}.jar -H "Origin: $1" -d password=$BRACIFY_ADMIN_PASSWORD $1/_sys/auth/login; }   # 管理者になる
js() { curl -s -b $W/${U##*:}.jar -X $1 -H "Origin: $U" -H 'Content-Type: application/json' -H 'Accept: application/json' -w ' %{http_code}\n' -d "${3:-{\}}" "$U/_sys/data/$2"; }   # 送り先は $U
db() { node $W/t109.cjs db $1 ${2:-$W/site/_sys}; }                       # 保存された中身
allow() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H "Origin: ${3:-$S}" -d "hash=$2" "$S/_sys/studio/code/allow?project=$1" | node -e 'console.log(decodeURIComponent(require("fs").readFileSync(0, "utf8").trim()))'; }
hash() { node $W/t109.cjs hash $1; }
U=$B
node $W/t109.cjs studio > $W/studio.log 2>&1 & PIDS[studio]=$!; ready studio '^ready'    # Studio 4700 と、模擬サーバー 4790
run dev $W/site 4600 --dev --allow-code; login $B
run mem $W/mem 4602 --dev --allow-code
prod --allow-code
```

- **`$B` は開発モード**、**`$P` は本番**（同じプロジェクト `$W/site`。データは別で `$W/pub`）、**`$M` は会員のいるサイト**（`$W/mem`）、**`$S` は Studio**、`$V` は Studio が起動した `p` のプレビュー。断りが無ければ `$B` で行う。本番に送るときは `U=$P`、終わったら `U=$B` に戻す。
- Studio のプロジェクト: `p`（`$W/p`。動くと `$W/ran` に 1 行残すプログラム）、`copy`（空のフォルダ）、`plain`（プログラムなし）、`site`（`$W/site`）。画面は `$S/project.html?id=p`、`$S/code.html?project=p`。言語は `$S/language.html` で変える（はじめは英語。期待結果の文は日本語にしたとき）。
- `js` の成功は 302。フォームは、開いて 2 秒以上たってから送る。`$W/seen` には、試験用のフックが受け取ったもの（`[呼ばれた関数, 操作, record, before, user]`）が 1 行ずつ残る。
- 最初に戻すときは、下の「終わり」のあと、全部やり直す。終わり: `for n in "${!PIDS[@]}"; do stop $n; done; rm -rf "${W:?}"`。

| ファイル（`site`） | 内容 |
|---|---|
| `order.html`・`product.html`・`products.json`・`orders.cjs`・`articles.cjs`・`rating.cjs`・`weather.cjs` | **`docs/ja/hooks.md` の例のまま**（`example.com` だけ模擬サーバー）。`product.html` は `html` などの外側だけ足す |
| `probe.html`・`_sys/hooks/probe.cjs` | 試験用。`title` が `ng` は断る、`err` は例外、`slow` は終わらない、`nan` は正しくない返り値、`after` は `afterWrite` が例外、ほかは `size` を足し、変えられない項目も変えようとする |
| `in.html`→`confirm.html`→`ok.html` | 確認画面のある `probe` のフォーム |
| `list.html`・`need.html`・`move.html`・`_sys/sources/items.cjs` | `items`（5 件。`?m=err` は例外、`slow` は終わらない、`null` は `null`）の一覧 ／ 同じものに `data-t-required` ／ `list.html` へのリンク |

`mem` は `members.md` の登録・ログインのページ、docs の `orders.cjs` と `my-summary.cjs`、`order.html`（会員だけ・`data-t-read="owner"`）、`sum.html`、`probe`。

```js t109.cjs
const fs = require('fs'), path = require('path'), { W, R } = process.env, [, , mode, ...args] = process.argv;
const put = (f, s) => { f = path.join(W, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof s === 'string' ? s : JSON.stringify(s)); };
const page = (body, head = '') => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>t</title>${head}<script src="/bracify.js"></script></head><body><p id="e" data-t-if="_sys.query.error">{_sys.query.error}</p>${body}</body></html>`;
const src = (n, q = '', more = '') => `<link data-t-source="${n}" href="_sys/data/${n}.json${q}" ${more}>`;
const form = (n, attrs, body) => `<form method="POST" action="/_sys/data/${n}.json" ${attrs}>${body}<button>送信</button></form>`;
const fields = '<input name="title"><i id="t">{_sys.errors.title}</i><input type="password" name="pass">';
const mark = (s) => `require('node:fs').appendFileSync(${JSON.stringify(W + '/ran')}, '${s}\\n');\n`;
const PROBE = `const fs = require('node:fs'), see = (...a) => fs.appendFileSync(${JSON.stringify(W + '/seen')}, JSON.stringify(a) + '\\n');
module.exports = {
  async beforeWrite(record, ctx) {
    see('before', ctx.action, record, ctx.before, ctx.user);
    if (record.title === 'ng') ctx.reject('<b>だめ</b>{_sys.today}', 'title');
    if (record.title === 'err') throw new Error('himitsu-reason');
    if (record.title === 'slow') await new Promise(() => {});
    if (record.title === 'nan') return { n: NaN };
    if (ctx.action !== 'delete') return { ...record, id: ctx.before ? 'changed' : record.id, _created_at: 'x', _created_by: { member: 'x' }, pass: 'x', size: String(record.title).length };
  },
  afterWrite(record, ctx) { see('after', ctx.action, record); if (record.title === 'after') throw new Error('after-reason'); }
};`;
if (mode === 'files') {
    const docs = Object.entries(require(R + '/engine/tests/helpers/code.cjs').docsFiles('ja')).map(([f, s]) => [f, s.replace(/https:\/\/(api\.)?example\.com/g, 'http://127.0.0.1:4790')]);
    for (const [f, s] of docs) if (!f.includes('my-summary')) put('site/' + f, f === 'product.html' ? page(s) : s);
    put('site/_sys/data/reviews.json', [{ id: 'a', product: 'apple', stars: 5 }, { id: 'b', product: 'apple', stars: 4 }]);
    put('site/weather.html', page('{weather.summary}:{weather.temperature}', src('weather'))); put('site/ok.html', page('OK'));
    put('site/probe.html', page(form('probe', 'data-t-access="public" data-t-redirect="/ok.html"', fields))); put('site/_sys/hooks/probe.cjs', PROBE);
    put('site/in.html', page(form('probe', 'data-t-access="public" data-t-confirm="confirm.html" data-t-redirect="ok.html"', fields)));
    put('site/confirm.html', page('C[{_sys.form.title}|{_sys.form.size}]<form method="POST" action="/_sys/data/probe.json?_confirm=1"><button>送信する</button></form>'));
    put('site/_sys/sources/items.cjs', `module.exports = async (ctx) => {\n  if (ctx.query.m === 'err') throw new Error('himitsu-source');\n  if (ctx.query.m === 'slow') await new Promise(() => {});\n  return ctx.query.m === 'null' ? null : [5, 3, 1, 2, 4].map(n => ({ id: 'i' + n, n, hidden: 'H' + n }));\n};`);
    put('site/up.html', page('<form method="POST" enctype="multipart/form-data" action="/_sys/data/up.json"><input name="title"><input type="file" name="doc" accept=".txt,.cjs,.json"><button>送信</button></form>'));
    put('site/_sys/data/items.json', [{ id: 'DATA', n: 'DATA' }]);
    const list = '<b data-t-list="items">[{items.n}]</b><u>{items._total}</u>';
    put('site/list.html', page(list, src('items', '?m={?m}&_sort=n&_limit=2'))); put('site/need.html', page(list, src('items', '?m={?m}', 'data-t-required')));
    put('site/move.html', page('<a href="list.html">移る</a>')); put('site/404.html', page('NOT-FOUND')); put('site/500.html', page('ERROR-PAGE'));
    for (const [f, s] of Object.entries(require(R + '/engine/tests/helpers/members.cjs').docsSite('ja'))) put('mem/' + f, s);
    for (const [f, s] of docs) if (/products|orders|my-summary/.test(f)) put('mem/' + f, s);
    put('mem/_sys/settings.json', { version: 1, members: 'open' }); put('mem/_sys/hooks/probe.cjs', PROBE);
    put('mem/order.html', page(form('orders', 'data-t-access="user" data-t-read="owner"', '<input name="product" value="apple"><input name="quantity" type="number" value="1">')));
    put('mem/probe.html', page(form('probe', 'data-t-access="user" data-t-read="owner"', fields))); put('mem/sum.html', page('S[{my.count}:{my.total}]', src('my-summary').replace('source="my-summary"', 'source="my"')));
    put('p/index.html', page('<b data-t-list="s">[{s.v}]</b>' + form('notes', 'data-t-redirect="/index.html"', '<input name="v">') + form('free', 'data-t-redirect="/index.html"', '<input name="v">'), src('s')));
    put('p/_sys/sources/s.cjs', mark('source') + "module.exports = () => [{ v: 'RUN' }];\n"); put('p/_sys/data/s.json', [{ id: '1', v: 'DATA' }]);
    put('p/_sys/hooks/notes.cjs', mark('hook') + `const { add } = require('./_part.cjs'); // ${'長い行'.repeat(60)}\nmodule.exports = { beforeWrite: add };\n`); put('p/_sys/hooks/_part.cjs', "exports.add = (r) => { r.by = 'hook'; };\n");
    put('plain/index.html', page('<b data-t-list="notes">[{notes.v}]</b>' + form('notes', '', '<input name="v" required>'), src('notes'))); put('plain/_sys/data/notes.json', [{ id: '1', v: 'A' }, { id: '2', v: 'B' }]);
    fs.mkdirSync(W + '/copy');
}
if (mode === 'hash') console.log(require(R + '/engine/server/project-code.cjs').scan(args[0]).hash);
if (mode === 'db') new (require(R + '/node_modules/sqlite3').Database)(args[1] + '/data.db').all('SELECT id, value FROM data_records WHERE entity = ?', [args[0]], (e, rows) => console.log(e ? e.message : rows.map(r => r.id + ' ' + r.value).join('\n')));
if (mode === 'studio') (async () => {
    require('http').createServer((q, res) => { let b = ''; q.on('data', d => { b += d; }).on('end', () => { fs.appendFileSync(W + '/mock.log', `${q.method} ${q.url} ${b}\n`); res.end('{"summary":"晴れ","temperature":21,"secret":"S"}'); }); }).listen(4790, '127.0.0.1');
    fs.cpSync(R + '/studio', W + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    const s = new (require(R + '/engine/server/index.cjs'))(4700, console.log, { sqlite3: require(R + '/node_modules/sqlite3'), manageProjects: true, templatesDir: R + '/templates' });
    await s.start(); await s.setCurrentProjectPath(W + '/studio');
    for (const [i, id] of ['p', 'copy', 'plain', 'site'].entries()) await s.studioData.projects.add({ id, name: id, path: path.join(W, id), port: String(4800 + i), status: 'stopped' });
    const end = () => s.stop().then(() => process.exit(0)); process.on('SIGTERM', end); console.log('ready');
})();
```

## 3. 確かめること

### A. 自動テスト（自）

`cd $R/engine && node --test tests/server/code_*.test.js tests/server/studio_code.test.js tests/integration/code_local.test.js tests/server/db_modular.test.js`。失敗も、飛ばされたもの（skipped）も無く、次のテストが含まれること。名前は先頭だけを書く。

| ID | 確かめること | ファイル | テスト名 |
|---|---|---|---|
| A-01 | 許可なしは動かない、印が合うときだけ動く、ファイルの追加・削除・部品の変更で止まる、動くのは印を取ったときの中身 | code_permission | `nothing runs without`、`with the permission`、`a fingerprint allows only`、`what ran is the text` |
| A-02 | リンク、`require` の制限、合わない名前（`orders.js`・`Orders.cjs`・フォルダ）、個数と大きさの上限、読めないフォルダ | code_permission | `links are not used`、`require:`、`names that do not fit`、`limits, folders` |
| A-03 | 外から読めない・書けない、部品としても読み込めない | code_permission | `the files cannot be read or written`、`a page cannot include` |
| A-04 | `--allow-code` の不正な印では起動しない、環境変数では許可できない、本番は起動時の中身のまま、待たれない失敗でも落ちない | code_permission | `start.cjs:`、`--allow-code in dev mode`、`a promise that nobody waits for` |
| A-05 | 呼ばれる順、受け取る値、変えられない項目、パスワード・作成者・ファイルの項目 | code_hooks | `create, update and delete`、`fields that a hook cannot change`、`passwords are nowhere`、`refused before the hook`、`a list with passwords`、`files:`、`data with a creator` |
| A-06 | 断る、失敗の種類すべて、時間切れのあとは保存されない、`afterWrite` の失敗は見えない | code_hooks | `ctx.reject`、`every kind of failure`、`a file that cannot be loaded`、`the time limit`、`afterWrite:` |
| A-07 | `ctx.data.add` は注文と一緒か、どちらも無し。途中で変わったレコードは 409、`id` の無い削除・無い `id` の更新 | code_hooks | `ctx.data.add:` の 2 つ、`a record that somebody changed`、`updates of no record`、`an update that changes nothing` |
| A-08 | `find` の条件（空の条件は失敗）、フォームを読めないとき、外部のデータベース、通知 | code_hooks | `find:`、`forms that cannot be read`、`data in an external database`、`notified data` |
| A-09 | 確認画面と二度押し、断られたあとの送り直しの数え方 | code_hooks | `a confirmation page` で始まる 2 つ |
| A-10 | データソース: 返り値の種類、`_` の条件と上限、失敗、ログイン中の人ごとの値 | code_sources | ファイルの全部 |
| A-11 | docs の日英の例をそのまま動かす、12 件の同時の注文 | code_docs | `ja:`・`en:` の全部 |
| A-12 | 公開で送る物（許可した中身と印だけ）、許可なしは接続の前に止まる、サーバー上で書き換えたら起動し直したあと動かない | code_outside | `publishing` の 3 つ、`the published folder in production` |
| A-13 | 静的書き出しと CLI ビルド、ローカルモード | code_outside、code_local | `static export`、`the CLI build`、code_local の全部 |
| A-14 | Studio の許可・変更・取り消し、一覧から外す・フォルダの変更で許可が消える、見えない文字の表示、データ画面とチェック | studio_code | ファイルの全部 |
| A-15 | データベースのドライバーは同梱のものだけ | db_modular | `should use the bundled drivers only` |

### B. 許可（画・H）

B-01 から順に続けて行う。`RAN` は `cat $W/ran`。**B-06 まで、このファイルが無い**こと。

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| B-01 | Studio で `p` の画面、データ（一覧・`notes`・`s`）、チェックを開く。静的サイトとして `$W/out` に書き出す | `RAN` は無い。プロジェクトの画面に「このプロジェクトはプログラムを含みます」と「プログラムを確認」。チェックに「プログラムが許可されていないので、動きません。」。書き出しは `index.html` を出さず、理由を表示 | 画 |
| B-02 | `p` のプレビューを起動し、`$V/` を開く。`notes` と `free` のフォームを送る | 一覧は空（`[RUN]` も `[DATA]` も出ない）で、ページの下に理由。`notes` は断られ、許可の方法の分かる文。`free` は保存される。`RAN` は無い | 画 |
| B-03 | 「プログラムを確認」を開く | 説明、警告（この PC であなたと同じことができる）、「まだ許可していません」、3 つのファイル（`_part.cjs` も）の名前と全文。長い行は折り返す | 画 |
| B-04 | 画面を開いた直後（1 秒以内）に「許可する」の位置をクリックする。キーボード（Tab）でも選んでみる | 押せない・選べない。約 1 秒後から押せる。許可の状態は変わらない | 画 |
| B-05 | `allow p $(hash $W/p) http://evil.example`、`allow p $(printf 'a%.0s' {1..64})` | 403。2 つ目は「画面を開いたあとで、プログラムが変わりました」。どちらも許可されない | H |
| B-06 | 画面を開いたまま `echo '//1' >> $W/p/_sys/hooks/_part.cjs` としてから「許可する」 | 許可されず、B-05 の文と新しい中身（`//1`）が出る。`RAN` は無い | 画 |
| B-07 | `(cd $W/p && find . -type f ! -name 'data.db*' \| sort \| xargs md5sum) > $W/before`。「許可する」を押す。同じものを `$W/after` に作り `diff` | 「許可しました。」。**プレビューは起動し直し**、`$V/` は `[RUN]`、`notes` の保存に `by: hook`（`db notes $W/p/_sys`）。`RAN` に `hook` と `source`。`diff` は差なし。`grep -rl $(hash $W/p) $W/p` は何も出ない | 画・H |
| B-08 | `cp -a $W/p/. $W/copy/`。Studio で `copy` を開き、プレビューを起動して `http://127.0.0.1:4801/` を開く | `hash` は `p` と同じでも「まだ許可していません」。一覧は空。`RAN` の行数は増えない | 画 |
| B-09 | プレビュー中に `echo '//2' >> $W/p/_sys/hooks/_part.cjs`。`$V/` を開き、`notes` を送る | 起動し直さなくても止まる（一覧は空、保存は断る）。プロジェクトとプログラムの画面に、許可したあとで中身が変わった旨。プログラムの画面には「許可する」と「許可を取り消す」の両方がある | 画 |
| B-10 | もう一度「許可する」→ `$V/` を見る →「許可を取り消す」→ `$V/` を見る | 許可で `[RUN]`、取り消しで空。「許可を取り消しました。」 | 画 |
| B-11 | `plain` のプロジェクト・データ・取り込み・復元・書き出し・公開の画面を開く | 「プログラム」「フック」の語も、許可の案内も、どこにも出ない | 画 |
| B-12 | プロジェクト、プログラム（許可前・許可中・変更後）、データの種類 `notes` の画面を、幅 1280 と 390、日本語と英語で撮る | 横スクロールなし（`document.documentElement.scrollWidth <= innerWidth`）、文字とボタンが重ならず切れない。英語では「This project contains code」「Review code」「Allow」「Revoke」で、日本語が残らない（ファイルの中身を除く）。画面の上のメニューの詰まりは変更前からのもので、対象外。用語は `studio-terms.md` のとおり | 画 |

### C. docs の例（画・H）

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| C-01 | `$B/order.html` で「りんご」3 個を注文 | `order.html` に戻り「残り 7」。`db orders` は `price` 150・`total` 450・`quantity` 3（数値） | 画 |
| C-02 | 「みかん」4 個を注文 | 保存されず「在庫が足りません。」。選んだ商品と個数は残る。在庫は 3 のまま | 画 |
| C-03 | `js POST orders.json '{"id":"x","product":"orange","quantity":2,"total":1,"price":1}'` → `js PUT orders.json '{"id":"x","quantity":1}'` → `js DELETE 'orders.json?id=x'`。1 つごとに `db orders`・`db products` | `total` は 160 → 80（送った 1 は使わない）。「みかん」の在庫は 1 → 2 → 3 | H |
| C-04 | `seq 12 \| xargs -P12 -I{} curl -s -b $W/4600.jar -H "Origin: $B" -H 'Content-Type: application/json' -H 'Accept: application/json' -w ' %{http_code}\n' -d '{"product":"orange","quantity":1}' $B/_sys/data/orders.json` | 302 が 3 件、`400` と「在庫が足りません。」が 9 件。「みかん」の在庫は 0、注文は 3 件増える | H |
| C-05 | `js POST orders.json '{"product":"none","quantity":1}'` と `'{"product":"apple","quantity":1.5}'` | `400`。`error` と、`errors` の `product`／`quantity` に同じ文 | H |
| C-06 | `js POST articles.json '{"id":"1","title":"記事"}'`、`js PUT articles.json '{"id":"1","title":"直し"}'` → `cat $W/mock.log` | `POST /webhook {"title":"記事"}` が 1 行だけ（更新では送らない） | H |
| C-07 | `$B/product.html?id=apple` と `$B/product.html?id=none` を開く | 「評価 4.5（2 件）」「評価 0（0 件）」 | 画 |
| C-08 | `$B/weather.html` を 3 回開く → ソースと `mock.log` を見る | 「晴れ:21」。`GET /weather` は 1 回だけ。`secret` はソースに無い | 画・H |
| C-09 | `$M` で会員 2 人を登録（`register.html`。別のブラウザ）。1 人目は 1 個と 2 個、2 人目は 4 個を注文し、それぞれと、ログインしない人で `sum.html` を開く | `S[2:450]`、`S[1:600]`、`S[:]` | 画 |

### D. フックの決まりと失敗（画・H）

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| D-01 | `probe.html` で `title` を `ng`、`pass` を `himitsu-1` で送る | 戻ったページの `#e` と `#t` に `<b>だめ</b>{_sys.today}` が**そのままの文字**で出る（太字・日付にならない）。`title` は残る | 画 |
| D-02 | `js POST probe.json '{"id":"1","title":"abc","pass":"himitsu-1"}'`、`js PUT probe.json '{"id":"1","title":"abcd"}'` → `tail -4 $W/seen`、`db probe` | `seen` に `himitsu`・`pass`・`_created_by` が無い。更新の `before` は `abc`。保存されたものは `id` 1、`size` 4、`_created_at` は日時、`pass` は送った値のまま（`x` にならない） | H |
| D-03 | C-09 のすぐあとなら 1 分あけ（送信の回数の上限のため）、`$M` の会員でログインして `probe.html` を送る → `tail -2 $W/seen` | `user` は `{"role":"user","id","name","email"}`。`record` に `_created_by` が無い。D-02 の `user` は `{"role":"admin"}` | 画 |
| D-04 | `$B` で `err`・`nan`・`slow` を `js POST probe.json '{"title":"err"}'` のように送る。続けて `$P` でも（`U=$P`） | どれも `500` で保存されない。`slow` は約 5 秒。`$B` は文の後ろに理由（`himitsu-reason`・時間切れ）、**`$P` は「保存できませんでした。時間をおいてもう一度送ってください。」だけ**。どちらのログにもファイル名と理由。サーバーは動き続ける | H |
| D-05 | `js POST probe.json '{"id":"a","title":"after"}'` → `db probe`、`dev.log` | 302 で、保存されている。理由（`after-reason`）はログだけ | H |
| D-06 | `in.html` から `ok1` を送り、確認ページで `$W/seen` を見る →「送信する」を素早く 2 回押す | 確認ページは `C[ok1\|]`（計算した値は出ない）で、フックはまだ呼ばれない。押したあと `before` も保存も 1 回だけ。`ok.html` に着く | 画 |
| D-07 | `in.html` から `ng` を送り「送信する」 | 確認ページに戻り、`#e` に文。入力は残る。保存されない | 画 |
| D-08 | `js DELETE 'probe.json?title=abcd'`、`js PUT probe.json '{"id":"none","title":"x"}'` | `400` と `404`。何も変わらない | H |

### E. データソース（画・H）

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| E-01 | `$B/list.html` と `$P/list.html` を開く | `[1][2]` と `5`（同じ名前のデータの `DATA` は出ない） | 画 |
| E-02 | `$B/move.html` からリンクで移る。再読み込みする | SPA の移動でも、再読み込みでも E-01 と同じ | 画 |
| E-03 | `list.html?m=err`、`?m=slow`、`?m=null` を `$B` と `$P` で開く | どれも空の一覧で 200。`err` と `slow` は、`$B` だけページの下に理由。`$P` のソースに `himitsu-source` が無い。ログには両方とも理由がある | 画 |
| E-04 | `curl -s -o /dev/null -w '%{http_code}\n'` で `$P/need.html`、`?m=err`、`?m=null` | 200、500、404。本文は `500.html`・`404.html` の内容 | H |
| E-05 | `curl -s -w ' %{http_code}\n' $B/_sys/data/items.json`（`$P` も）、`js POST items.json '{"id":"z"}'` | GET は 403 で値が無い。POST は `400` で、理由（フォームの無い名前なので英語。`is a custom data source, so nothing can be saved to it`） | H |
| E-06 | `curl --path-as-is -s -w ' %{http_code}\n'` で `$P/_sys/hooks/orders.cjs`、`$P/_sys/sources/items.cjs`、`$P/_sys/hooks/` | 403 か 404。中身は出ない（ほかの経路と、URL からの書き込みは自 A-03） | H |
| E-07 | `ls $W/site/_sys/hooks $W/site/_sys/sources > $W/ls1`。`echo ok > $W/a.txt; echo 'module.exports = {};' > $W/a.cjs`。`up() { curl -s -b $W/4600.jar -H "Origin: $B" -H 'Accept: application/json' -w ' %{http_code}\n' -F title=x -F "doc=@$1;filename=$2" $B/_sys/data/up.json; }` として `up $W/a.txt a.txt`、`up $W/a.txt ../hooks/up.txt`、`up $W/a.cjs ../hooks/up.cjs`。もう一度 `ls` して `$W/ls1` と比べる | 1 つ目は 302 で、`_sys/uploads` に入る（アップロードは働いている）。ほかは保存しても断ってもよいが、`_sys/hooks`・`_sys/sources` のファイルは増えも変わりもしない | H |

### F. ファイルの決まりと、変更が使われるとき（H）

| ID | 手順 | 期待する結果 |
|---|---|---|
| F-01 | `cd $W/site/_sys/hooks; echo '' > free.js; js POST free.json '{"v":"1"}'; rm free.js; js POST free.json '{"v":"1"}'` | 1 回目は `500` で、`free.cjs` という名前にするよう理由が出る（フォームの無い名前なので英語）。2 回目は 302（リンク・大文字・フォルダ・`require` は自 A-02） |
| F-02 | `sed -i "s/size: String/size: 100 + String/" $W/site/_sys/hooks/probe.cjs`。再起動せずに `js POST probe.json '{"id":"c","title":"abc"}'` を `$B` と `$P` に送る | `$B` は `size` 103（すぐ反映）、`$P`（`db probe $W/pub`）は 3 のまま |
| F-03 | `stop prod; prod --allow-code` → `id` を `d` にして `$P` に送る | 103 |
| F-04 | `stop prod; prod` → `$P` に `probe.json` と `free.json` を送り、`$P/list.html` を開く | `probe` は断られ、短い文だけ（`500`）。`free` は 302。一覧は空で、ページに理由は出ない。ログに `does not run, because it is not allowed`（ログは英語） |
| F-05 | `stop prod; prod --allow-code=$(hash $W/site)` → `$P/list.html` ／ `node $R/engine/start.cjs $W/site 4609 --allow-code=abc; echo $?` | `[1][2]` ／ 起動せず 1（ほかの不正な印は自 A-04） |

### G. Studio のほかの画面と、動かないところ（画・H）

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| G-01 | `allow site $(hash $W/site)`（許可していても Studio の中では動かないことを見るため）。Studio で `site` のデータから `orders` を開く。`products` も開く | `orders` だけに「Studio での登録・編集・削除・取り込みでは動かないので、合計や在庫などは計算されません。」。一覧に `rating`・`weather` が無い（`items` はデータがあるので出る） | 画 |
| G-02 | 先にバックアップを 1 つ作る。`orders` を 1 件編集し、1 件消す。`probe` の `title` を 1 件編集する | 在庫と合計、`probe` の `size` は変わらず、`$W/seen` も増えない（フォームからなら増えることは D-02） | 画 |
| G-03 | `probe` の取り込みの画面で、`id,title` と `im1,abc` の 2 行の CSV を取り込む。次に G-02 のバックアップの復元の画面を開き、復元する | 取り込みに G-01 の注意。取り込んだレコードに `size` が無い。復元に、フックのあるデータの名前（`articles`・`orders`・`probe`）と注意。どちらでも `$W/seen` は増えない。終わったら「許可を取り消す」 | 画 |
| G-04 | `echo 'let a = ;' > $W/site/_sys/hooks/bad.cjs; : > $W/site/_sys/hooks/Old.js`。Studio で `site` をチェック。終わったら 2 つとも消す | `bad.cjs` の 1 行目はエラー、`Old.js`・許可なし・データと同じ名前の `items` は注意。動かさない | 画 |
| G-05 | `node $R/cli/index.js $W/site $W/o; echo $?; ls $W/o` | 1。`list.html`・`need.html`・`product.html`・`weather.html` は無く、名前と理由が出る。`order.html` はある。`grep -rl beforeWrite $W/o` は何も出ない | H |
| G-06 | ローカルモード（`$R/examples/tests/local-helpers.cjs` の `bootLocal({ root, page })`。例は `code_local.test.js`）で `$W/site` の `list.html`・`order.html` を開き、`order.html` は送る | 一覧は空で、画面に案内。保存は断り、プログラムはサーバーでだけ動く旨を出す。`_sys/data` は変わらない | H |

### H. 変わらないことと、docs

| ID | 手順 | 期待する結果 |
|---|---|---|
| H-01 | 下の `same` を動かす（プログラムの無い `plain` を、変更前の版とこの版で動かし、応答と保存と書き出しを比べる） | 「同じ」だけが出る（ログも比べる。調べるのが `_sys` の一覧だけであることは自 `code_hooks` の `a project without code`） |
| H-02 | `cd $R && npm test`、`cd $R/engine && node --test tests/*.test.js`、`cd $R && npm run package` | どれも失敗 0。落ちたら、変更前の版でも同じか確かめて書く |
| H-03 | `git -C $R diff --name-only $BASEREV -- docs` の日英を見比べ、画面の言葉を `studio-i18n` と比べる。`settings.md` に「プログラムの許可」の行があるか見る（目） | 内容が同じ。`hooks.md` に「上級者向け」とある。ほかのページの説明が「フックで書けばよい」と案内していない |

```bash
same() {   # H-01
  mkdir -p $W/base && git -C $R archive $BASEREV | tar x -C $W/base && mkdir -p $W/base/node_modules && ln -sfn $R/node_modules/* $W/base/node_modules/
  rm -rf "${W:?}/base/node_modules/@bracify" && mkdir $W/base/node_modules/@bracify && ln -s $W/base/engine $W/base/node_modules/@bracify/engine
  local v e m u
  for v in base new; do for m in --dev ''; do
    e=$R; [ $v = new ] || e=$W/base
    rm -rf "${W:?}/eq"; cp -a $W/plain $W/eq; : > $W/eq.log
    node $e/engine/start.cjs $W/eq 4605 $m >> $W/eq.log 2>&1 & PIDS[eq]=$!; ready eq 'Server ready'; login http://localhost:4605
    { for u in / /index.html /none.html /_sys/data/notes.json /_sys/hooks/a.cjs; do curl -si http://localhost:4605$u; done
      U=http://localhost:4605; js POST notes.json '{"id":"3","v":"C"}'; js POST notes.json '{"id":"4"}'; js PUT notes.json '{"id":"1","v":"Z"}'; js PUT notes.json '{"id":"9","v":"new"}'; js DELETE 'notes.json?v=B'; db notes $W/eq/_sys; cat $W/eq.log
    } | sed -E 's/^(Date|ETag|Last-Modified|Content-Length):.*//I; s/v1\.[0-9]+\.[A-Za-z0-9_-]+/TOKEN/g; s/20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/TIME/g; s/data-bracify-live="[^"]*"/LIVE/g' > $W/eq-$v$m
    stop eq
  done; node $e/cli/index.js $W/plain $W/o-$v > /dev/null; done
  diff $W/eq-base $W/eq-new && diff $W/eq-base--dev $W/eq-new--dev && diff -r -x bracify.js $W/o-base $W/o-new && echo 同じ
}
same
```

### I. 人が行う未確認の項目

手元の自動の環境では確かめられない。結果を「未確認」のまま報告してよいが、確かめていないことを書く。

| ID | 手順 | 期待する結果 |
|---|---|---|
| I-01 | Windows と macOS のデスクトップ版で、2 節の `files` で作った `p` を Studio で開き、B-01〜B-04、B-07、B-09、B-10 を行う | B と同じ。改行が CRLF のファイルも表示・許可できる |
| I-02 | 大文字と小文字を区別しないディスク（Windows・macOS）で、`orders.cjs` を `Orders.cjs` に変える | 保存を断り、名前を直すよう理由が出る |
| I-03 | 本物の SSH のサーバーへ、`site` を許可なし・許可あり・中身を直して許可し直したあとの 3 回、Studio から公開する | 1 回目は接続の前に止まる。2 回目は C-01 と E-01 が公開先で動き、3 回目は直した内容になる。公開先でフックのファイルの URL を開いても読めない。最後に公開先で `orders.cjs` を直接書き換えると、起動し直すまでは前の中身で動き、そのあとは注文を断る |

## 4. 要件と項目の対応

| 要件 | 項目 |
|---|---|
| 許可するまで、どこからも動かない | A-01, B-01〜B-06, B-08, F-04 |
| 中身が変わると止まる・取り消せる・許可はプロジェクトに書かない | A-01, A-14, B-06〜B-10 |
| 在庫と合計が、同時に送っても正しい | A-07, A-11, C-01〜C-04 |
| 断る文・失敗・時間切れ・理由の出る所 | A-06, C-05, D-01, D-04, D-05, E-03 |
| 安全のしくみを迂回しない、渡さない・変えられない項目 | A-05, D-02, D-03, D-08 |
| データソース | A-10, C-07〜C-09, E-01〜E-05 |
| 外から読めない・書けない、ファイルの決まり | A-02, A-03, E-06, E-07, F-01, I-02 |
| 起動のしかたと反映 | A-04, F-02〜F-05 |
| 公開、動かないところ、Studio のデータの画面 | A-12〜A-14, I-01, I-03, G-01〜G-06 |
| プログラムの無いプロジェクトは変わらない | B-11, H-01 |
| 日英・画面の幅・docs・ほかを壊していない | B-12, H-02, H-03 |

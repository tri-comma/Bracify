# テスト仕様書: 雛形の保護、続けて並べたプレースホルダー、選択肢に無い値（Issue #130）

## 1. 目的と対象

次の 3 つが `docs/ja/` のとおりに動き、ほかの結果が変わらないことを確かめる。

1. 「一覧・編集ページを作る」が、だれでも送れるフォームで届いた内容を見せるページを、管理者専用で作る（`auth.md`「Studio が作る一覧・編集ページ」、`studio.md`）。
2. `{a}{b}` のように続けて並べても、すべて置き換わる（`attributes.md`「続けて並べる」）。あわせて、置き換えの探し方を 1 つにまとめた。
3. 「データ」の編集で、空や選択肢に無い値が、選び直すまでそのまま残る（`studio.md`）。

確認方法: **画** = Chromium + Playwright、**H** = コマンドとファイル、**自** = 自動テスト、**目** = 読む。

## 2. 前提と動かし方

`package.json` の `engines` に合う Node.js、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash。

```bash
export R=/path/to/Bracify W=$(mktemp -d)       # R = 確かめる版
for f in site cmp; do awk -v s="^\`\`\`js $f.cjs\$" '$0~s{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/small-fixes-130.md > $W/$f.cjs; done
node $W/site.cjs > $W/log 2>&1 &               # $W/sites にプロジェクトを作り、Studio のアドレスを $W/log に出す
# サイトを開く: node $W/site.cjs <名前> dev|prod（dev = 開発モード、prod = 本番モード。管理者パスワードは test-password-1）
# ブラウザだけ（CSR）: python3 -m http.server -d $W/sites/<名前> 8130
# 保存された値: node $W/site.cjs books rows（サイトと Studio を動かしたままでよい）
```

画面は `<Studio>/data/entity.html?project=<名前>&entity=<種類>`、言語は `<Studio>/language.html`。やり直すときは、動かしたものを止め、`$W/sites` と `$W/data` を消す。

```js site.cjs
const fs = require('fs'), path = require('path'), { R, W } = process.env, [, , name, mode] = process.argv;
const need = require('module').createRequire(R + '/engine/package.json'), sqlite3 = need('sqlite3');
const page = (body, head = '') => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>x</title><script src="bracify.js"></script>${head}</head><body>${body}</body></html>`;
const form = (inner, attrs = ' data-t-access="public"', to = 'contacts') => page(`<form method="POST" action="/_sys/data/${to}.json"${attrs}><input name="name">${inner}<button>送る</button></form>`);
const mail = '<input type="email" name="email">', pass = '<input type="password" name="pass">', row = [{ id: '1', name: 'Ann', email: 'ann@example.com', pass: 'PW-1' }];
const sel = (n, o, a = '') => `<select name="${n}"${a}>${o.map(v => `<option>${v}</option>`).join('')}</select>`;
const SITES = {
    mail: { 'form.html': form(mail) }, notify: { 'form.html': form('', ' data-t-access="public" data-t-notify') }, part: { 'form.html': page('<div data-t-include="_parts/f.html"></div>'), '_parts/f.html': form(mail).match(/<form.*form>/)[0] },
    comment: { 'form.html': form('<textarea name="comment"></textarea>') }, admin: { 'form.html': form(mail, '') },
    pass: { 'form.html': form(mail + pass) }, mine: { 'form.html': form(mail), 'contacts/edit.html': 'わたしのページ' },
    books: { 'form.html': form(`${sel('state', ['new', 'old'], ' required')}${sel('rank', ['1', '2', '3'])}`, '', 'books'), '_sys/data/books.json': [{ id: '1', name: '空', state: '', rank: '' }, { id: '2', name: '外', state: 'lost', rank: '9' }, { id: '3', name: '無し' }, { id: '4', name: '数', state: 'old', rank: 3 }] },
    side: { '_sys/data/u.json': { id: '1', last: '山田', first: '花子', v: '{u.last}', n: 3, page: 'a.html', q: '?x=1', d: '_parts/', f: 'p.html', y: '山', m: '田', e: 'wo', g: 'rk' }, '_sys/data/work.json': [{ id: '1', name: '作品' }], '_parts/p.html': '<b id="p">部品</b>', 'index.html': page('', '<link data-t-source="u" href="_sys/data/u.json">') }
};
const root = path.join(W, 'sites');
if (!fs.existsSync(root)) for (const [n, files] of Object.entries(SITES)) for (const [f, s] of Object.entries({ ...(['books', 'side'].includes(n) ? {} : { '_sys/data/contacts.json': row }), 'bracify.js': fs.readFileSync(R + '/engine/lib/engine.cjs', 'utf8'), ...files })) {
    const p = path.join(root, n, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof s === 'string' ? s : JSON.stringify(s));
}
(async () => {
    if (mode === 'rows') { const all = require(R + '/engine/server/db/index.cjs'); all.setDriver(sqlite3); const db = await all.openProject(path.join(root, name)); for (const r of await db.find('books', {})) console.log(JSON.stringify(r)); return db.close(); }
    if (name) {
        const dir = path.join(root, name), hash = require(R + '/engine/server/auth.cjs').hashPassword('test-password-1');
        if (mode === 'prod') fs.writeFileSync(path.join(dir, '_sys/settings.json'), JSON.stringify({ version: 1, adminPasswordHash: hash }));
        const server = new (require(R + '/engine/server/index.cjs'))(0, console.log, { sqlite3, dev: mode === 'dev' });
        await server.setCurrentProjectPath(dir); return console.log(`http://127.0.0.1:${await server.start()}`);
    }
    const studio = await require(R + '/engine/tests/helpers/studio.cjs').startStudioServer({ dataDir: path.join(W, 'data') });
    for (const n of Object.keys(SITES)) await studio.server.studioData.projects.add({ id: n, name: n, path: path.join(root, n), port: '0', status: 'stopped' });
    console.log(studio.base);
})();
```

## 3. 確かめること

「保護の行」は `<meta name="bracify-access" content="admin">`。

### A. 雛形の保護

| ID | 手順 | 期待結果 | 方法 |
|---|---|---|---|
| A-01 | 種類 `contacts` の画面で「一覧・編集ページを作る」を押す: `mail`・`notify`・`part`（部品の中のフォーム） | できた `contacts/index.html` と `contacts/edit.html` の**両方**の `<head>` に、viewport の次の行として保護の行が 1 つある | 画・H |
| A-02 | 同じ操作: `comment`（メールの欄も通知も無い）・`admin`（管理者だけのフォーム） | 両方とも保護の行が無い | 画・H |
| A-03 | A-01 の後、`mail` を `prod` で開く。`/contacts/index.html` と `/contacts/edit.html?id=1` を、未ログインで、次にログインして開く。同じものを `dev`（プレビューと同じ）でも開く | 未ログインはログイン画面（401）で、ソースにも `ann@example.com` が無い。ログイン後はどちらも内容が出る。`dev` では、ログインせずに両方の内容が出る | 画 |
| A-04 | `mail` の `contacts/index.html` から保護の行だけを消し、`prod` を起動し直して、未ログインで開く | 一覧に内容が出る。`edit.html` はログイン画面のまま。未ログインで「削除」を押しても消えない | 画 |
| A-05 | `mine` で「一覧・編集ページを作る」を押す | エラーを表示する。`contacts/edit.html` は `わたしのページ` のままで、`index.html` はできない | 画・H |
| A-06 | `comment` の雛形を消し、読めないページ（`chmod 000`）を 1 つ置いて作る。読めないフォルダでも同じ。root では `node --test --test-name-pattern='the line is added' tests/server/scaffold_protection.test.js`（`engine` の中） | 作成は断られず、両方に保護の行が付く | H・自 |
| A-07 | `pass` で作り、`dev` で開く。(1) 編集ページで名前だけ直して保存 (2) パスワードの欄を空にして保存 | 一覧にパスワードの列が無い。編集ページの欄には `PW-1` が入っている。(1) では `PW-1` が残り、(2) では消える | 画 |

### B. 続けて並べた置き換え

`side` の `index.html` の `<body>` に下の書き方を入れ、`/index.html?q=Q&w=W&e=wo&g=rk` を開く。**SSR**（`dev`）、**ブラウザ**（CSR）、**ローカルモード**（`file://` でフォルダを選ぶ。自動なら `safety-fixes.md` の `local` と同じやり方）の 3 つで、表示が同じになること。期待結果は画面の表示（属性は開発者ツールの値）。SSR のソースでは、値と本文の波括弧や `\` の前に `\` が付くが、正しい。`{?q}` は、ローカルモードでも URL に同じ `?…` を付けて開く。

| ID | 書き方 | 期待結果 | 方法 |
|---|---|---|---|
| B-01 | 本文 `{u.last}{u.first}{u.n}`、属性 `<i title="{u.last}{u.first}">`、リンク `<a href="{u.page}{u.q}">` | `山田花子3`、`title` は `山田花子`、`href` は `a.html?x=1` | 画 |
| B-02 | 条件 `<p data-t-if="u.last={u.y}{u.m}">出る</p><p data-t-if="u.last={u.m}{u.y}">出ない</p>`、部品 `<div data-t-include="{u.d}{u.f}"></div>`、`<head>` に `<link data-t-source="w" href="_sys/data/{?e}{?g}.json">` を足して `<i data-t-list="w">{w.name}</i>` | `出る` だけが出る。`部品` が出る。`作品` が出る（`{u.e}{u.g}` にした場合は SSR だけで確かめる。ほかのデータで決まる `href` は、サーバーの無いブラウザでは以前から読まない） | 画 |
| B-03 | `{u.last}\{u.first}`、`{u.last}\\{u.first}`、`{u.none \| default: 'なし'}{u.page \| uppercase}`、`{u.n + 1}{u.n * 2}`、`{?q}{?w}` | `山田{u.first}`、`山田\花子`、`なしA.HTML`、`46`、`QW` | 画 |
| B-04 | 値の中の波括弧 `{u.v}{u.first}`、データの無い名前 `{zz.a}{u.last}` | `{u.last}花子`（値の中は置き換わらない）、`{zz.a}山田` | 画 |
| B-05 | 直す前の版（`git -C $R show origin/main:engine/lib/engine.cjs > $W/old.cjs`。取り込み後は、取り込む前のコミット）と比べる: `node $W/cmp.cjs` | `違い 0`。並べた文を除く乱数の文で、結果がすべて同じ。続く行は、左が前、右が今で、今は `AB`・`A\\B`・`{x}A` | H |

```js cmp.cjs
const { R, W } = process.env, now = require(R + '/engine/lib/engine.cjs').resolveValue, old = require(W + '/old.cjs').resolveValue;
const D = { a: 'A', b: 'B', n: 3, z: '', v: '{b}', s: 'x\\', _sys: { query: { q: 'Q' } } };
const P = ['{a}', '{b}', '{x}', '{?q}', '{n + 1}', '{a | lowercase}', "{z | default: 'd'}", '{v}', '{s}', '{a{b}}', '{}', '{', '}', '|', '\\', '\\\\', ' ', '文', '\n', 'n'];
const MODES = [[undefined, false], [{ renderOutput: true }, true], [{ encodeOutput: true }, false], [{ renderOutput: true, dropHtmlPipes: true }, true]];
let all = 0, changed = 0, diff = 0;
for (let i = 0; i < 200000; i++) {
    const t = Array.from({ length: 1 + Math.random() * 8 | 0 }, () => P[Math.random() * P.length | 0]).join('');
    if (/\}(?:\\\\)*\{/.test(t)) continue; // 続けて並べた文は、結果が変わるので比べない
    for (const [ctx, esc] of MODES) { const o = old(t, D, ctx, esc), n = now(t, D, ctx, esc); all++; if (o !== t) changed++; if (o !== n && diff++ < 5) console.log('NG', [t, o, n]); }
}
console.log(`比べた数 ${all}、置き換わった数 ${changed}、違い ${diff}`);
for (const t of ['{a}{b}', '{a}\\\\{b}', '{x}{a}']) console.log(t, '|', old(t, D), '|', now(t, D));
```

### C. Studio の「データ」

`books` の種類 `books` の画面で、各レコードの「編集」を使う。保存の前後で `rows` を比べる。

| ID | 手順 | 期待結果 | 方法 |
|---|---|---|---|
| C-01 | 4 件の編集を開く | `state`・`rank` で選ばれているもの: 空 = 空欄、外 = `lost`・`9`、無し = 空欄、数 = `old`・`3`。ほかの選択肢もすべて選べ、同じ選択肢が 2 つ出ない | 画 |
| C-02 | 4 件とも `name` だけを直して保存する。次に、何も直さずに保存する | エラーにならず、`name` と更新日時だけが変わる。空文字は空文字、項目の無いものは無いまま、`rank` の `3` は数値のまま。2 回目は更新日時も変わらない | 画・H |
| C-03 | 「外」の `state` を `new` に選び直して保存し、編集を開き直す | `new` が保存され、`lost` は選択肢から消える。`rank` は `9` のまま | 画・H |
| C-04 | (1) 開発者ツールで `state` の選択肢の値を `other` に変えて保存 (2) 「空」の編集を 2 つのタブで開き、1 つ目で `old` を保存してから、2 つ目をそのまま保存 | どちらも入力エラーで断り、保存済みの値は変わらない（(2) は `old` のまま） | 画・H |
| C-05 | 公開サイトの検証: `books` を `prod` で起動して `/form.html` を開き、コンソールから `/_sys/auth/login` に `password=test-password-1` を POST し（ログイン）、`PUT /_sys/data/books.json?id=2` に `{"name":"x","state":"lost"}` を送る。次に、Studio の登録の画面で、開発者ツールで `state` の選択肢の値を空に変えて登録 | PUT は 400 で、選択肢から選ぶように伝えるエラー（401 はログインできていない）。登録は入力エラー。どちらも何も保存しない | 画・H |

### D. 全体

| ID | 手順 | 期待結果 | 方法 |
|---|---|---|---|
| D-01 | A-01・A-05・C-01・C-04 の画面を、日本語と英語、幅 1280px と 390px で見る | 文が選んだ言語で出る。横にはみ出さず、文字や欄が重ならず、ボタンを押せる。ブラウザのコンソールにエラーが無い | 画 |
| D-02 | ルートで `npm test`、`engine` の中で `node --test tests/*.test.js`、ルートで `npm run package`。続けて `cmp engine/lib/engine.cjs examples/bracify-books/bracify.js`と `git status --short` | どれも終了コード 0、失敗 0。同じ内容。テストで変わったファイルが無い | 自 |
| D-03 | `docs/ja` と `docs/en` の `attributes.md`・`auth.md`・`data-api.md`・`studio.md` の変更と、`CHANGELOG.md` の日英を読み比べる | 書いてあることが同じで、A〜C の結果と合う。リンクの先の見出しがある | 目 |

# テスト仕様書: 自分のレコードだけ編集・削除・閲覧できる（#113）

## 1. 目的と対象

会員が「自分が登録したもの」だけを直す・消す・見ることが `docs/ja/` のとおりに動き、ほかの人のもの・作成者の無いものの中身も有無も分からず、宣言しないデータと会員を使わないサイトが今までと変わらないことを確かめる。

- 期待結果のもと: `docs/ja/` の `members.md`（主。「自分が登録したものだけを直す・消す・見る」）・`data-api.md`（「作成者（`_created_by`）と `_mine`」）・`attributes.md`・`auth.md`・`files.md`・`data-transfer.md`・`deployment.md`・`local-mode.md`・`notify.md`・`security.md`・`studio.md`。実装からは作っていない。
- 対象外（まだできないこと）: 作成者を変える・あとから付ける、作成者の名前の自動表示、グループ、選んだ相手にだけ見せること。サイトマップを作る機能と、データからフィードを作る機能は Bracify に無い（外部のフィードを読む機能は会員のデータを扱わない）ので、項目も無い。
- 確認方法: **画** = Chromium + Playwright、**H** = curl とファイル、**自** = 自動テスト、**目** = 読んで確かめる。

## 2. 前提と動かし方

Node.js 20 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash（Linux）。下の 3 つをそのまま順に実行する。

```bash
export R=/path/to/Bracify                          # 確かめる版（npm install 済み）
export W=$(mktemp -d) && export D=$W/site LC_ALL=C.UTF-8 && [ -d "$W" ] || exit 1
P=http://localhost:4600; V=http://localhost:4601; S=http://localhost:4700   # ほかに 4610・4611・4612・4791 を使う
BASEREV=dda50c0                                    # 変更前の版（origin/main）
awk '/^```js m113.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-113.md > $W/m113.cjs
node $W/m113.cjs files
LOW=()                                             # H-05・H-06 の「読めない」項目でだけ変える
prod() { BRACIFY_TRUST_PROXY=1 BRACIFY_DATA_DIR=$W/pub "${LOW[@]}" node $R/engine/start.cjs $D 4600 >> $W/prod.log 2>&1 & PRODPID=$!; sleep 3; }
dev() { node $R/engine/start.cjs $D 4601 --dev >> $W/dev.log 2>&1 & DEVPID=$!; sleep 3; }
again() { kill $PRODPID; wait $PRODPID || true; prod; admin; }  # 本番の起動し直し（HTML を直したら必ず。管理者のログインは切れるので、やり直す）
prod; dev
node $W/m113.cjs studio > $W/studio.log 2>&1 & sleep 4       # Webhook の受け取り 4791 も兼ねる
```

- **`$P` は本番**（公開したサイトの代わり。データと会員は `$W/pub`）、**`$V` は開発モード**（プレビュー。データと会員は `$D/_sys`）、**`$S` は Studio**（プロジェクト `p` は `$D`。データは `$V` と同じ）。断りが無ければ `$P` で行う。
- 本番は HTML の変更を見ないので、`$D` のページを変えたら `again`（ブラウザの管理者も、ログインし直す）。最初に戻すときは `$P`・`$V` を止め、`rm -rf "${W:?}/pub" "${D:?}"`、`node $W/m113.cjs files`、`prod; dev`、下の「登場する人」。
- ブラウザでは、会員 2 人と管理者を別の `newContext({ locale: 'ja-JP' })` にする（同じブラウザでは片方しかログインできない）。フォームはページを開いて 2 秒以上たってから送る。ログインの回数の制限に当たったら `IP=10.0.0.2` のように接続元を変える。
- 終わったら `kill $(jobs -p)` で止め、`rm -rf "${W:?}"`。

```bash
go() { curl -s -b $W/$1.jar -c $W/$1.jar -H "X-Forwarded-For: ${IP:-10.0.0.1}" "${B:-$P}$2" "${@:3}"; }
ts() { go $1 "$2" | grep -o 'v1\.[0-9]*\.[A-Za-z0-9_-]*' | head -1; }
send() { local n=$1 p=$2 a=$3 t f x=(); shift 3; t=$(ts $n "$p"); [ -z "$t" ] || sleep 2.2
  for f in "data-t-ts=$t" "data-t-redirect=/ok.html" "$@"; do case $f in @*) x+=(-F "${f#@}");; *) x+=(${F:---data-urlencode} "$f");; esac; done
  go $n "$a" -o /dev/null -w '%{http_code} %{redirect_url}\n' -H "Referer: ${B:-$P}$p" "${x[@]}" | node -e 'console.log(decodeURIComponent(require("fs").readFileSync(0,"utf8").trim().replace(/\+/g," ")))'; }
js() { local t b=${4#\{}; b=${b%\}}; t=$(ts $1 /notes.html); [ -z "$t" ] || sleep 2.2; go $1 "$3" -X $2 -w ' %{http_code}\n' -H 'Content-Type: application/json' -H 'Accept: application/json' -d "{${b:+$b,}\"data-t-ts\":\"$t\"}"; }
join() { send $1 /register.html /_sys/auth/register "email=$1@example.com" "name=$1" password=member-pass-1; }
login() { send $1 /login.html /_sys/auth/login "email=$1@example.com" password=member-pass-1; }
admin() { send ${1:-adm} /admin-login.html /_sys/auth/login password=admin-pass-113; }
rows() { go $1 "$2" | grep -oE 'R\[[^]{]*\]|T=[0-9]*' || echo なし; }   # ページに並んだレコードと件数
qs() { go $1 "/q-$2.html?id=$3&w=$4&m=${5:-x}" | sed 's/<script.*<\/script>//; s/<[^>]*>//g' | grep -oE 'Q[0-9]+\[[^]]*\]'; }   # 名前 種類 id 言葉 会員の ID
db() { node $W/m113.cjs db $1 ${2:-$W/pub}; }                         # 保存された中身（プレビューは db 種類 $D/_sys）
# 登場する人: a と b は会員、adm は管理者、guest はログインしない人。a と b が 1 件ずつ登録し、-old はどちらも作成者なし
join a; join b; admin
for u in a b; do send $u /posts.html /_sys/data/posts.json title=$u-post body=x; send $u /reserve-room.html /_sys/data/reservations.json date=2026-02-01 room_id=1 memo=$u-SECRET; send $u /notes.html /_sys/data/notes.json title=$u-note; done
idof() { db $1 | grep -- "$2" | cut -d' ' -f1; }                      # 例: idof notes b-note
member() { db posts | grep -- "$1-post" | sed 's/.*"member":"\([^"]*\).*/\1/'; }
```

- `send 名前 ページ 送り先 欄...`: そのページのフォームとして送り、状態コードと移動先を出す。**成功は 302（登録・ログインと確認画面は 303）で `/ok.html`**、**断られると 303 で元のページへ `?error=文` 付き**。ファイルは `F=--form-string send a /papers.html /_sys/data/papers.json v=x "@photo=@$W/p.png;type=image/png"`。
- `js 名前 メソッド 送り先 JSON`: JSON で送り、本文と状態コードを出す（成功は 302 で本文なし。削除は `js a DELETE "/_sys/data/notes.json?id=ID" '{}'`）。`rows` の `R[...]` の最後の 3 つは `_mine`・`_created_by`・`_created_by.member`。
- **断る文（NG）**: 「対象が見つからないか、自分が登録したものではありません。」（英語のページは It was not found, or you did not create it.）。JSON では `404`。

| ページ | 内容 |
|---|---|
| `posts`・`post-edit`・`reserve`・`my-reservations`・`register`・`login`・`index` | **`members.md` の HTML をそのまま**使う。`posts` は `owner`（だれでも読める）、`reservations` は `data-t-read="owner"` |
| `notes` | `user` の登録、`owner` の更新（`title` は必須・10 文字まで、`題名`・`tags[]`・`meta[a]`・`items.0.name`・外に置いた `outside`、`disabled` の `locked`、名前がデータで決まる欄）と削除、管理者だけの更新（`status`・`approved`） |
| `reserve-room`・`apply`→`apply-confirm`・`papers`・`pics`・`orders`・`secrets`・`conf`・`open` | 予約に `room_id`・`memo` も送る ／ 確認画面 ／ ファイル（`owner` で読む）／ ファイル（だれでも読む）／ 通知あり（ファイル付き）／ `data-t-read="admin"` ／ 1 件だけのデータ ／ だれでも `notes` に登録 |
| `v-*`・`q-posts`・`q-reservations`・`need`・`rel`・`conf-view`・`v-bad` | **宣言の無いページ**。一覧と件数 ／ 18 の条件（`qs`）／ `data-t-required` ／ 関連データ ／ 1 件 ／ 宣言を間違えたデータ |

```js m113.cjs
const fs = require('fs'), path = require('path'), { W, D, R } = process.env, [, , mode, ...args] = process.argv;
const put = (f, s) => { f = path.join(D, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const src = (n, q = '', as = n, more = '') => `<link data-t-source="${as}" href="/_sys/data/${n}.json${q}" ${more}>`;
const page = (body, head = '', lang = mode === 'files' && args[0] || 'ja') => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>t</title><script src="/bracify.js"></script>${head}</head><body><p data-t-if="_sys.query.error">{_sys.query.error}</p>${body}</body></html>`;
const form = (n, attrs, body) => `<form method="POST" action="/_sys/data/${n}" ${attrs}>${body}<button>送信</button></form>`;
const list = (...keys) => `<p data-t-list="r">R[${keys.map(k => `{r.${k}}`).join('|')}]</p><b>T={r._total}</b>`, id = '<input type="hidden" name="id" value="{?id}">';
if (mode === 'files') {
    const lang = args[0] || 'ja', html = Array.from(fs.readFileSync(`${R}/docs/${lang}/members.md`, 'utf8').matchAll(/```html\n([\s\S]*?)```/g), m => m[1]);
    const [register, login, menu, , , , posts, edit, reserve, mine] = html;
    for (const [f, s] of [['register', page(register, '', lang)], ['login', page(login, '', lang)], ['index', page(menu, '', lang)], ['posts', posts], ['post-edit', edit], ['reserve', page(reserve, '', lang)], ['my-reservations', mine]]) put(f + '.html', s);
    put('admin-login.html', page('<form method="POST" action="/_sys/auth/login"><input type="password" name="password"><button>admin</button></form>')); put('404.html', page('NOT-FOUND')); put('500.html', page('ERROR-PAGE'));
    // 試験用: 欄の範囲（notes）、確認画面（applies）、ファイル（papers・pics）、通知（orders）、管理者だけ（secrets）、1 件だけ（conf）
    put('notes.html', page(form('notes.json', 'data-t-access="user"', '<input name="title" required maxlength="10"><input name="body"><input name="tags[]"><input name="meta[a]"><input name="題名">')
        + form('notes.json?_method=PUT', 'id="ed" data-t-access="owner"', id + '<input name="title" required maxlength="10"><input name="題名"><input name="tags[]"><input name="meta[a]"><input name="items.0.name"><input name="locked" disabled><input name="{_sys.query.f}">') + '<input name="outside" form="ed">'
        + form('notes.json?_method=DELETE&id={?id}', 'data-t-access="owner"', '') + form('notes.json?_method=PUT', '', id + '<input name="title" required maxlength="10"><input name="status"><input type="checkbox" name="approved">')));
    put('ok.html', page('OK')); put('open.html', page(form('notes.json', 'data-t-access="public"', '<input name="title" required maxlength="10">')));
    put('apply.html', page(form('applies.json', 'data-t-access="user" data-t-read="owner" data-t-confirm="apply-confirm.html"', '<input name="v" required>'))); put('apply-confirm.html', page('C[{_sys.form.v}]' + form('applies.json?_confirm=1', '', '')));
    for (const [n, read] of [['papers', 'data-t-read="owner"'], ['pics', '']]) put(n + '.html', page(form(n + '.json', `enctype="multipart/form-data" data-t-access="user" ${read}`, '<input name="v"><input type="file" name="photo">') + form(n + '.json?_method=PUT', 'enctype="multipart/form-data" data-t-access="owner"', id + '<input name="v"><input type="file" name="photo">') + form(n + '.json?_method=DELETE&id={?id}', 'data-t-access="owner"', '')));
    put('orders.html', page(form('orders.json', 'enctype="multipart/form-data" data-t-access="user" data-t-read="owner" data-t-notify', '<input type="email" name="email"><input name="v"><input type="file" name="photo">')));
    put('secrets.html', page(form('secrets.json', 'data-t-access="public" data-t-read="admin"', '<input name="v">'))); put('conf.html', page(form('conf.json?_method=PUT', 'data-t-access="owner" data-t-read="owner"', '<input name="title">')));
    put('reserve-room.html', page(form('reservations.json', 'data-t-access="user"', '<input name="date"><input name="room_id"><input name="memo">')));
    // 見るだけのページ（宣言なし）
    for (const [n, keys] of Object.entries({ posts: ['title'], reservations: ['date', 'memo'], notes: ['title'], applies: ['v'], papers: ['v', 'photo.url'], pics: ['v', 'photo.url'], orders: ['v', 'photo.url'], secrets: ['v'], plain: ['title'] })) put(`v-${n}.html`, page(list('id', ...keys, '_mine', '_created_by', '_created_by.member'), src(n, '', 'r')));
    for (const [n, k] of [['posts', 'title'], ['reservations', 'memo']]) { // 条件ごとの件数と中身。?id= と ?m=（会員の ID）を渡す
        const qs = ['id={?id}', `${k}={?w}`, `${k}:ne=x`, `${k}=*{?w}*`, '_q={?w}', `_q={?w}&_q_in=${k}`, `_sort=${k}&_order=desc&_limit=2`, '_limit=2&_offset=1', `_fields=${k}`, `_fields=${k},_mine,_created_by`, '_mine=true', '_mine=false', '_mine:ne=true', '_created_by.member={?m}', '_created_by:ne=x', '_sort=_created_by', '_q={?m}', '_q={?m}&_q_in=_created_by.member'];
        put(`q-${n}.html`, page(qs.map((q, i) => `<p>Q${i + 1}[{q${i + 1}._total}:<i data-t-list="q${i + 1}">{q${i + 1}.${k}}/{q${i + 1}._mine} </i>]</p>`).join(''), qs.map((q, i) => src(n, '?' + q, 'q' + (i + 1))).join('')));
    }
    put('need.html', page('NEED {r.date} {r.memo}', src('reservations', '?id={?id}&_limit=1', 'r', 'data-t-required'))); put('conf-view.html', page('[{conf.title}]', src('conf')));
    put('rel.html', page('<p data-t-list="rooms">R[{rooms.name}|{rooms.reservations._length}]</p><p data-t-list="comments">R[{comments.v}|{comments.reservation.memo}]</p>', src('rooms') + src('reservations') + src('comments')));
    // 宣言の誤り（bad1〜bad4）と、開かない宣言（act1〜act3）
    put('bad.html', page(form('bad1.json', 'data-t-read=""', '<input name="v">') + form('bad2.json', 'data-t-read="onwer"', '<input name="v">') + form('bad3.json', 'data-t-read="admin"', '<input name="v">') + '<div data-t-read="owner">x</div>' + form('act1.json', 'data-t-access="owner"', '<input name="v">')
        + form('act2.json?_method=PUT', 'data-t-access="public"', id + '<input name="v">') + form('act2.json?_method=DELETE&id={?id}', 'data-t-access="public"', '') + form('act3.json?_method=PUT', 'data-t-access="user"', id + '<input name="v">'), src('bad3', '', 'b3', 'data-t-read="owner"') + src('act2', '', 'a2', 'data-t-read="owner"')));
    put('v-bad.html', page([1, 2, 3, 4].map(i => `<p data-t-list="bad${i}">R[{bad${i}.v}]</p>`).join(''), [1, 2, 3, 4].map(i => src('bad' + i)).join('')));
    const seed = { posts: [{ id: 'p-old', title: 'OLD-POST', body: 'old' }], reservations: [{ id: 'r-old', date: '2026-01-01', room_id: '1', memo: 'OLD-SECRET' }], notes: [{ id: 'n-old', title: 'OLD' }], rooms: [{ id: '1', name: '部屋' }], comments: [{ id: 'c1', reservation_id: 'r-old', v: 'C' }], secrets: [{ id: 's1', v: 'ADMIN-SECRET' }], conf: { title: 'CONF-SECRET' }, plain: [{ id: 'q1', title: 'Q', _created_by: 'taro', _mine: 'x' }] };
    for (const n of ['bad1', 'bad2', 'bad3', 'bad4', 'act2', 'act3']) seed[n] = [{ id: n, v: n.toUpperCase() }];
    for (const [n, v] of Object.entries(seed)) put(`_sys/data/${n}.json`, JSON.stringify(v));
    put('_sys/settings.json', JSON.stringify({ version: 1, members: 'open', publicPerMinute: 10000, publicPerDay: 100000, webhookUrl: 'http://127.0.0.1:4791/', adminPasswordHash: require(R + '/engine/server/auth.cjs').hashPassword('admin-pass-113') }));
    fs.writeFileSync(W + '/p.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
}
if (mode === 'plain') { // 宣言の無いサイト: 見本の本屋と、同じ名前の項目（_created_by・_mine）を使うページ
    fs.cpSync(W + '/base/examples/bracify-books', args[0], { recursive: true }); fs.mkdirSync(args[0] + '/_sys/data', { recursive: true }); fs.copyFileSync(D + '/_sys/settings.json', args[0] + '/_sys/settings.json');
    for (const f of ['register.html', 'login.html', 'admin-login.html', 'pics.html', '_sys/data/plain.json']) fs.writeFileSync(path.join(args[0], f), fs.readFileSync(path.join(D, f), 'utf8').replace(/<form[^>]*access="owner"[^]*?<\/form>/g, ''));
    fs.writeFileSync(args[0] + '/same.html', page(list('id', 'title', '_created_by', '_created_by.member', '_mine') + ['', '?_method=PUT'].map(q => form('plain.json' + q, 'data-t-access="public"', id + ['title', '_created_by', '_mine'].map(n => `<input name="${n}">`).join(''))).join(''), src('plain', '', 'r')));
}
if (mode === 'db') { const f = args[1] + '/data.db', d = new (require(R + '/node_modules/sqlite3').Database)(f); d.all('SELECT id, value FROM data_records WHERE entity = ?', [args[0]], (e, rows) => console.log(e ? e.message : rows.map(r => r.id + ' ' + r.value).join('\n'))); }
if (mode === 'build') require(R + '/engine/server/static-build.cjs').build({ inputDir: D, outputDir: args[0], warn: console.log, log: () => { } }).then(() => process.exit(0), (e) => { console.log(e.message); process.exit(1); });
if (mode === 'studio') (async () => {
    require('http').createServer((q, res) => { q.pipe(fs.createWriteStream(W + '/hook.log', { flags: 'a' })); res.end(); }).listen(4791, '127.0.0.1');
    fs.cpSync(R + '/studio', W + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    const s = new (require(R + '/engine/server/index.cjs'))(4700, console.log, { sqlite3: require(R + '/node_modules/sqlite3'), manageProjects: true, templatesDir: R + '/templates' });
    await s.start(); await s.setCurrentProjectPath(W + '/studio'); await s.studioData.projects.add({ id: 'p', name: 'p', path: D, port: '4601', status: 'stopped' }); console.log('ready');
})();
```

## 3. 確かめること

### A. 作成者の記録

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| A-01 | H | `db posts`・`db notes` を見る。管理者が `notes.html`、`guest` と `a` が `open.html`（`again` は不要）からも `notes` へ登録する | `a`・`b` の登録だけに `_created_by` があり、`member` は人ごとに違い、中の `_created_at` は外と同じ。管理者と `guest` のものには無い。`p-old`・`n-old` も無いまま |
| A-02 | H | `a` が登録で偽る。`_created_by=X` ／ `_created_by.member=X` と `_created_by._created_at=2020-01-01T00:00:00.000Z` ／ `_created_by[member]=X` ／ `_mine=true` ／ 送り先の URL に `?_created_by.member=X&_mine=true` ／ `js a POST` で `"_created_by":{"member":"X","_created_at":"…"}`。`X` は `$(member b)`。管理者でも同じ | 登録はできるが、作成者は `a`（管理者なら無し）。`_mine` と `X` はどこにも保存されない |
| A-03 | H | `a` の `notes` を、`a` と管理者が A-02 と同じ形を混ぜて更新する。`data-t-fields=title,_created_by,_created_by.member,_mine` も付ける。管理者は `js adm PUT` で `"_created_by":null` も送る。管理者が `n-old` も同じように更新する | `title` だけ変わり、`a` の作成者は 1 文字も変わらない。`n-old` に作成者は付かない |
| A-04 | H | 登録で `id=n-old`、`id=mine1` を送る（会員と管理者） | 会員の `id` は使われず、別の `id` で 1 件増える（`n-old` は変わらない）。管理者は `n-old` が重複で断られ、`mine1` は使われる |
| A-05 | H | `notes.html` と `open.html` を `$W` へ移して `again`。`rows` で `v-notes.html` を `a`・管理者・`guest` が開く。管理者が `a` のレコードに、A-02 の形で `X` を混ぜて更新する（`/admin-login.html` をページにする）。2 つを戻して `again` | 宣言が無い間も、作成者の ID はどのページのソースにも出ず、`a` は更新できない。戻すと `db` の作成者は元のままで、また `a` だけが直せる |
| A-06 | 画・H | `$V` に会員 `a` を作り（`B=$V join a`）、`notes` へ 1 件登録する。Studio のデータの画面で CSV と JSON を書き出し、`_created_by` の列・項目（本物と同じ形で `X`）を足して、「追加」「同じ id を更新」「すべて置き換える」で取り込む。A-05 のように宣言を消した状態でも行う | 書き出しに作成者が無い。取り込んでも `X` の作成者にならない（宣言が無い間は、`member` の文字だけがふつうの項目として残る）。同じ `id` の作成者は残り、足したレコードには付かない |
| A-07 | 画 | Studio でバックアップを作り、`a` のレコードを消してから復元する。データのファイルがある `notes` で「ファイルに保存」→「ファイルの内容を使う」も行う | どちらも作成者が戻り、`a` が `$V` で直せる。ファイルの作成者は会員の ID と日時だけで、名前とメールアドレスは無い |

### B・C. 更新と削除、欄の範囲

C では、`a` が自分の `notes` を更新し、`db notes` を見る。管理者があらかじめ `status=ok`・`approved=on`・`fees.0.v=100` を入れておく。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| B-01 | H | `a` が自分の `notes` を、フォームと JSON で更新し、削除する（`send a "/notes.html?id=ID" "/_sys/data/notes.json?_method=PUT" id=ID title=N2`、`…?_method=DELETE&id=ID`、`js a PUT`・`js a DELETE`） | どれも成功し、そのレコードだけが変わる・消える |
| B-02 | H | `a` が、`b` のもの・`n-old`・無い `zzz` の 3 つの `id` へ、B-01 の 4 つの送り方と、`POST` + `?_method=PUT` の JSON、`?id=` に入れた更新を送る。本文と状態コードと移動先を、`id` を消して比べる | 3 つとも同じ NG（JSON は 404）で、違いは `id` の文字だけ。何も変わらず、`zzz` も作られない。`js` の応答に会員の ID やレコードの中身が無い |
| B-03 | H | B-02 の 3 つへ、`title` を 11 文字・空にした更新、2 秒たたない更新（`ts` を取ってすぐ curl）を送る | 前者は入力エラーではなく NG。後者は 3 つとも「もう一度送ってください。」。自分のものなら、入力エラーの文と、直した内容がフォームに残る |
| B-04 | H | `a` が削除で、`id=自分&title=x`、`id=自分&id=b のもの`、`id:ne=自分`、`title=b-note`（`id` なし）、`id=*` を送る | 1 件も消えない。前の 2 つは「削除するデータの ID だけを指定してください。」（JSON は 400） |
| B-05 | H | `guest` が B-01 と同じものを送る（英語のページは E-07 の `en`） | 「送るには、会員としてログインしてください。」（JSON は 401）。変わらない |
| B-06 | H | 管理者が `a`・`b`・`n-old` のものを更新・削除する | すべてできる。`status` のような `owner` のフォームに無い項目も変えられる |
| B-07 | H | `Origin: https://example.org` を付けて、`a` の更新と削除を送る。別に、`a` が 2 つ目のブラウザでログインし、1 つ目で登録したものを直す | 前者は 403 で、変わらない。後者はできる（作成者は会員で、ブラウザではない） |
| B-08 | H | `a` が `conf.html` から `title=x` を送る（`id` なし・`id=__default__`） | NG。`conf` は `CONF-SECRET` のまま。管理者は変えられる |
| C-01 | H | `題名=日本`・`tags[]=x`・`tags[]=y`・`meta[a]=1`・`items.0.name=n`・`outside=o` と `title` を送る | すべて保存される（`tags` は `["x","y"]`、`meta.a` は `1`） |
| C-02 | H | `title` に加えて `status=NG`・`body=NG`・`meta.b=NG`・`meta[b]=NG`・`tags.0.z=NG`・`fees.0.v=NG`・`題=NG`・`locked=NG`・`_created_at=2000-01-01T00:00:00.000Z`・`_foo=NG`、URL に `&f=status` を送る。JSON でも送る | `title` だけ変わり、`NG` はどこにも無い。`status` は `ok`、`fees` は `100`、`tags` と `_created_at` は元のまま。ログに、保存しなかった項目が出る |
| C-03 | H | `data-t-fields=title,status,approved,meta.b` を付け、どれも値を送らない（`title` だけ送る） | `status` は `ok`、`approved` はチェックされたまま。消えも外れもしない |
| C-04 | H | 登録で `status=NG`・`approved=on`・`題名=日本` を送る（`user` の `notes.html` と、`guest` が `open.html`） | `status`・`approved` は無い。`題名` は、どちらかの登録フォームにある欄なので残る |
| C-05 | H | 管理者が `items.0.price=100` を入れたあと、`a` が `items.0.name=n2` だけを送る | 一覧が丸ごと置き換わり、`price` は消える（docs の注意どおり） |

### D. 確認画面・競合・開かない宣言

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| D-01 | H | `send a /apply.html /_sys/data/applies.json v=C1 _created_by.member=X data-t-confirm=apply-confirm.html`、`go a /apply-confirm.html`、`send a /apply-confirm.html "/_sys/data/applies.json?_confirm=1" v=NG _created_by.member=X`、最後をもう一度 | 確認に `C[C1]`。`v` が `C1` の 1 件だけ保存され、作成者は `a` |
| D-02 | 画 | `a` が確認ページを出したまま、(1) ログアウトして送る (2) 同じブラウザで `b` がログインし、開き直して送る (3) `apply.html` を消して `again` し、送る | (1)(2) 前の人の入力は出ず、保存されない。(3) 保存されない |
| D-03 | H | `a` の更新と、管理者の削除 → 同じ `id` での作り直しを、並べて 50 回くり返す（`&` と `wait`） | 作り直したもの（作成者なし）が `a` の内容になることは 1 度も無い。書き込みの直前に持ち主が変わる場面は L-01 で確かめる |
| D-04 | H | `a` と `guest` が、`bad.html` の `act1`（登録に `owner`）へ登録、`act2`（`public`）の更新・削除、`act3`（更新に `user`）の更新を送る | すべて断られ、変わらない。管理者はできる |

### E. 閲覧

「漏れない」は、ページのソース全体（埋め込みの JSON も）に `b-SECRET`・`OLD-SECRET`・`b` のレコードの `id`・`$(member b)` が無いこと。`go … | grep -c` で数える（URL に自分で入れた値がソースに写る分は除く）。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| E-01 | H | `v-reservations.html`（宣言なし）と `my-reservations.html` を、`a`・`b`・管理者・`guest` で開く | `a`・`b` は自分の 1 件（`T=1`、`_mine` は `true`）、管理者は 3 件（`_mine` は `false`）、`guest` は `T=0`。漏れない。`my-reservations.html` は `guest` だとログインへ移る |
| E-02 | H | `qs a reservations "$(idof reservations b-SECRET)" b-SECRET "$(member b)"`。`id`・言葉を、`r-old` と `OLD-SECRET`、無い `zzz` と `zzz` に替えて 3 回分を比べる | 3 回とも同じ。Q3・Q7・Q9〜Q11・Q16 は `a` の 1 件、Q8 は件数 1 で中身は空、ほかは 0 件。並べ替えても順番や件数にほかの人のものが影響しない。`guest` はすべて 0 件 |
| E-03 | H | 同じものを管理者で。`q-posts` を `a`・管理者・`guest` で（言葉は `b-post`） | 管理者は 3 件から探せる。Q9 では `_mine` が空、Q10 では入る（`_created_by` は出ない）。`q-posts` の Q11 は `a` だけ 1 件。Q12〜Q15・Q17・Q18（`_mine=false`、`_created_by` の条件、ID での検索）はだれでも 0 件。Q16 の並べ替えは無視される |
| E-04 | H | `need.html?id=` に、`b` のもの・`r-old`・`zzz`・自分のものを入れ、`a` で開く（`-w '%{http_code}'`） | 前の 3 つは同じ 404（`404.html`）で、本文の違いは URL から写る `id` の文字だけ。自分のものは 200 |
| E-05 | H | `rel.html` を `a`・管理者・`guest` で開く | 部屋の予約の件数は 1・3・0。コメントから辿る `memo` は、管理者だけに出る |
| E-06 | H | `v-secrets.html`・`conf-view.html` を `a`・管理者・`guest` で開く。`guest` が `secrets.html` から登録する | 管理者だけに出る。`guest` の登録は保存され、だれでも見られるページには出ない |
| E-07 | H | `v-posts.html`・`v-notes.html` を 4 人で開く。`D=$W/en node $W/m113.cjs files en` の英語のサイト（`node $R/engine/start.cjs $W/en 4612 &`、`B=http://localhost:4612`）で B-02・B-05 も送る | だれでも読めるデータは全員に全件出て、`_mine` は本人にだけ `true`。最後の 2 つ（作成者）はいつも空で、ID はソースに無い。英語の文は `members.md` の表と同じ |
| E-08 | H | `go a /_sys/data/reservations.json`（`?id=`・`?_q=` 付き、管理者、`HEAD`、`POST` + `?_method=GET` も）。`/_sys/data.db`・`/_sys/members/accounts.db` も | どれもデータを返さない（`GET` は 403） |
| E-09 | H | `orders.html` から `a` が PNG（`photo`）付きで送り、`$W/hook.log` を見る。`v-orders.html` を 4 人で開く | 通知は 1 回で、`_created_by`・`_mine`・会員の ID が無い。`v-orders.html` は `a` と管理者だけに、ファイルの URL も含めて出て、URL は 2 人だけが開ける。メール（通知・自動返信）は L-01 で確かめる |
| E-10 | 画 | Studio で `reservations` の「一覧・編集ページを作る」と、`orders` の「受信一覧のページを作る」を押し、`again` して `a`・管理者で開く | 作られたページは最初から管理者だけのページ。管理者には全件出て、作成者の ID は無い |
| E-11 | H | 開いた `v-reservations.html` の応答ヘッダーを見る。`a` の `ETag` を `If-None-Match` に付けて `b`・`guest` で開く。`a` → `guest` → `b` → `a` の順に続けて 20 回、並べても開く。`a` が 1 件足して、すぐ `a` と `b` が開く | ログイン中は `private, no-store`。304 で前の人の内容を使うことは無い。いつも、その人の分だけが出る。足した 1 件は `a` にすぐ出る |
| E-12 | 画 | `a` が `my-reservations.html` を開き、ログアウトして「戻る」。同じブラウザで `b` がログインし、同じページを開く。ログアウトした直後の古い Cookie（`a.jar` の写し）でも開く・送る | `a` の予約は出ない。古い Cookie は `guest` と同じ扱い |

### F・G. ファイルと、会員がいなくなったとき

`U` は `db papers`・`db pics` の `/_sys/files/…`。`for u in a b adm guest; do go $u $U -o /dev/null -w '%{http_code} '; done`

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| F-01 | H | `a` が `papers`・`pics` に PNG を送り、4 人で開く。`-I`（`HEAD`）、`Range: bytes=0-3` でも開く | どちらも `a` と管理者だけが見られ、`b` と `guest` は 404。`HEAD`・`Range` でも同じで、404 の応答に大きさや名前が無い。無い ID の 404 と同じ |
| F-02 | H | 管理者が `pics` と `papers` に PNG を送り、4 人で開く | `pics` は全員が見られる。`papers` は管理者だけ |
| F-03 | H | F-02 の `pics` のページに `data-t-read="owner"` を足して `again` し、同じ URL を開く。元に戻す | 宣言の前に公開されていたファイルも、管理者だけになる。戻すと全員が見られる |
| F-04 | H | `b` が、自分の `papers` の登録・更新で `photo.url=a のURL`（文字の欄、JSON も）を送り、その URL を開く。`photo` の無い更新も送る | `b` は開けない。`a` は引き続き開ける。`photo` を送らない更新では、今のファイルが残る |
| F-05 | H | `a` が自分のファイルを置き換え、最後にレコードを消す。`b` は `a` のものへファイル付きの更新を送る | 古い URL は 404、新しい URL は `a` が見られ、消すと 404。`b` は NG で、`$W/pub/uploads` のファイルは増えない |
| G-01 | 画 | `$P/_sys/members` で `b` を停止し、`b.jar` のまま一覧・更新・ファイルを試す。停止をやめ、ログインし直す | 停止中はすぐに `guest` と同じ。レコードは残り、やめると `b` がまた見られて直せる |
| G-02 | 画 | `b` を削除し、同じメールアドレスで `join b`。前のレコードと前のファイルを、見る・直す・消す | レコードは残り、管理者だけが触れる。新しい `b` には NG・404 で、一覧にも出ない。`_mine` は `false` |

### H. 宣言の誤りと Studio の「チェック」

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| H-01 | H | `v-bad.html` を `a`・管理者・`guest` で開く | `BAD1`（空の値）・`BAD2`（書き間違い）・`BAD3`（違う値が 2 つ）は管理者だけ。`BAD4`（宣言なし）は全員に出る |
| H-02 | 画 | `$S/check.html?project=p` を英・日で開く。`prod.log`・`dev.log` も見る | `bad.html` について、使えない値、同じデータの違う値、効かない場所、`act1`・`act3` の合わない `data-t-access`、開かない `act2` が注意として出て、直し方が `studio.md` の表と合う。ログにも同じことが出る。`posts.html` など docs のページには、#113 の注意が出ない |
| H-03 | 画 | `$D/_sys/settings.json` の `members` を消して「チェック」を開く。`a` で `v-reservations.html` を開き、元に戻す | 会員の受け付けが「使わない」という注意が出る。`a` には 1 件も出ない |
| H-04 | H | `data-t-read="owner"` を、(1) どのページも使わない `_parts/x.html` (2) `x.htm` (3) `.x.html` のフォームに書いて `plain` に効くか見る。次に (4) `<template>` の中 (5) `action="/_sys/data/{?n}.json"` に書く。1 つずつ `again` | (1)〜(3) は効き、`guest` の `v-plain.html` は `T=0`。(4)(5) は効かない（docs の「見つけられない書き方」どおり） |
| H-05 | H・画 | **読めないフォルダ**: `mkdir -p $D/_parts/locked; chmod 000 $D/_parts/locked`、`LOW=(setpriv --bounding-set=-dac_override,-dac_read_search --inh-caps=-dac_override,-dac_read_search)`（root でも権限が効くようにする）、`again`。`v-posts`・`v-plain`・`v-reservations` と、F-02 の `pics` のファイルを 4 人で開く。`"${LOW[@]}" node $W/m113.cjs build $W/o2` も。同じ `LOW` を付けて `dev` と Studio も起動し直し、「チェック」を見る | 宣言の無いデータとファイルは管理者だけ。`reservations` は宣言どおり `a` に 1 件。書き出しは 0 件で、警告が出る。ログと「チェック」に、フォルダを読めないことが出る。`chmod 755` して `again` で元どおり |
| H-06 | H | **フォームを読み取れない**: `chmod 000 $D/ok.html` で `again`（`LOW` はそのまま）。4 人で `v-posts`・`v-reservations`・F-02 の `pics` のファイルを開き、`a` が更新、管理者が A-03 の更新を送る。`chmod 644`、`LOW=()`、`again` で戻す | どのデータもだれにも渡らない（0 件）。ファイルは管理者だけ。`a` の更新は断られ、作成者は変わらない。理由がログに出る |

### I. 開発モード・ローカルモード・静的な書き出し

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| I-01 | H | `B=$V` で、`guest` のまま `v-reservations`・`v-secrets` を開き、`posts` を更新・削除する。`post-edit.html?id=p-old` も開く | すべて見え、更新・削除でき、`dev.log` に警告が出る。`_mine` は `false`。`post-edit.html` は 404 |
| I-02 | H | `B=$V` で会員 2 人と管理者を作ってログインし、B-02・C-02・E-01・F-01 を行う | 本番と同じ（ただし、ログインしていない `guest` にはファイルもデータも見える） |
| I-03 | H | `$V` で会員が登録したあと、`node $W/m113.cjs build $W/o1` | `v-reservations`・`v-secrets`・`v-bad` の宣言のあるデータは `T=0` か空で、`o1` のどこにも `SECRET`・会員の ID・`_created_by` の値が無い（`grep -r`）。`v-posts` の `_mine` はどれも `false`。書き出さなかったデータの警告が出る。会員だけのページは書き出さない |
| I-04 | H | `$R/examples/tests/local-helpers.cjs` の `const p = bootLocal({ root: D, page: 'v-reservations.html' }); await p.ready();` で開き、`p.doc` を見る（終わったら `p.cleanup()`）。`q-posts.html` も | ファイルの内容（`OLD-SECRET`）がそのまま出る。`_mine` は `false`、Q11 は 0 件 |

### J. 互換（変更前の版と比べる）

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| J-01 | H | 下のコマンドで、宣言の無い同じサイトを 2 つの版で動かす。すべてのページを `guest`・会員・管理者で取って `diff` で比べる（ポート、`data-t-ts`、自動で付いた `id` と日時は除く） | 本文・状態コード・ヘッダーが同じ。`bracify.js` は新しい版のもの |
| J-02 | H | 2 つの版の `same.html` で、`guest`・会員・管理者が `_created_by=taro`・`_mine=x` 付きと、`_created_by.member=z` 付きで登録・更新し、`rows` と `db plain 場所`（`$W/old/_sys` など）を比べる | 同じ（`_created_by.member` は、どちらの版でも欄と形が合わず、入力エラーで断られる）。`_created_by` と `_mine` はふつうの項目として保存・表示され、`q1` の `taro`・`x` も残る。会員が送っても作成者は付かない |
| J-03 | H | 2 つの版の `pics.html`（`owner` のフォームは無い）で会員と管理者がファイルを送り、4 人で開く | 同じ（会員のものは管理者だけ、管理者のものは全員） |
| J-04 | H | `new` の `settings.json` から `members` を消し、`guest`・管理者で J-01・J-02 をくり返す | 同じ。`members` フォルダは増えない |
| J-05 | H | `old` を止め、その `$W/old` を新しい版で起動し、`db plain $W/old/_sys` を前後で比べる。次に `same.html` のフォームに `data-t-read="owner"` を足して起動し直す | 既存のレコードは 1 文字も変わらない。宣言を足しても、もとの `_created_by: taro` は作成者にならず、管理者にだけ見え、値は出ない |

```bash
mkdir $W/base && git -C $R archive $BASEREV | tar x -C $W/base && mkdir $W/base/node_modules && ln -s $R/node_modules/* $W/base/node_modules/
rm -rf $W/base/node_modules/@bracify && mkdir $W/base/node_modules/@bracify && ln -s $W/base/engine $W/base/node_modules/@bracify/engine
node $W/m113.cjs plain $W/old; node $W/m113.cjs plain $W/new
node $W/base/engine/start.cjs $W/old 4610 > $W/old.log 2>&1 &
node $R/engine/start.cjs $W/new 4611 > $W/new.log 2>&1 &     # B=http://localhost:4610 join a2 のように、版ごとに別の名前で送る
```

### K・L. ブラウザ、docs、自動テスト

K-01〜K-05 は、**幅 1280px と 390px の両方**で、最初の状態（2 節）から行う。どの画面でも、横スクロールが無く（`document.documentElement.scrollWidth <= innerWidth`）、文字とボタンが重ならず、コンソールのエラーと `pageerror` が無いこと（登録とログインのあとに移る `member.html` は用意していないので、その 404 は除く）。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| K-01 | 画 | `a` と `b` が `posts.html` で 1 件ずつ投稿する。`guest`・管理者でも開く | 投稿のフォームは、`a`・`b`・管理者に出て `guest` には出ない。「直す」「消す」は自分の投稿にだけ出る（管理者と `guest` には 1 つも出ない）。新しい順に並ぶ |
| K-02 | 画 | `a` が「直す」を押し、題名を空・正しい値の順に保存する。`post-edit.html?id=` に `b` のもの・`p-old`・`zzz` を入れて開く | 今の値が入っている。空では保存されず、正しい値で `posts.html` に戻って変わっている。ほかは 3 つとも同じ 404 |
| K-03 | 画 | `a` が「消す」を押す。DevTools と同じように、`b` の投稿の `id` に書き換えたフォームでも「消す」「保存する」を押す | 自分のものは消える。`b` のものは残り、ページに NG の文が 1 度だけ出る |
| K-04 | 画 | `a`・`b` が `reserve.html` で予約し、`my-reservations.html` で取り消す。管理者も `my-reservations.html` を開く | 自分の予約と「1 件」だけが日にちの順に出て、取り消すと「0 件」。管理者には全員の分が出て、取り消せる |
| K-05 | 画 | `index.html` に `posts`・`v-reservations`・`my-reservations`・`q-reservations`・`rel` へのリンクを足し（`again`）、`a`・`b`・管理者・`guest` で、リンクで移る（SPA）→ その場で再読み込み、を比べる。SPA のまま別のタブで `b` に変え、次のリンクを押す | 本文も `window.__BRACIFY_DATA__` も、再読み込みの前後で同じ。`_mine` による表示も同じ。人が変わったあとは `b` の分だけが出て、`a` の分は画面にも `__BRACIFY_DATA__` にも残らない |
| K-06 | 画 | `$V`（開発モード）で `a` が `posts.html` を開いたまま、`$D/posts.html` の見出しを書き換える | 自動で更新され、`_mine` の表示は再読み込みと同じ |
| K-07 | 目 | `members.md` の新しい節を、HTML だけを知っている人のつもりで読み、書いてあるとおりに空のプロジェクトで 2 つの例を作る。英語の `members.md` の例（E-07 の `$W/en`）でも K-01〜K-04 を 1280px で行う | 書いてある以外の作業（JavaScript・ターミナル・設定ファイル・外部サービス）が要らずに動く。英語でも同じ |
| K-08 | 目 | `git diff $BASEREV -- docs` の日英と `CHANGELOG.md` を見比べる。`docs/ja/settings.md` と新しい環境変数の有無、`cd $R && node --test examples/tests/docs_links.test.js`、変わった docs の相対リンクとアンカーも見る | 節・表の行・注意・例・メッセージが日英で同じ。docs の画面の名前と「チェック」の文が、画面と同じ。設定は増えていない。失敗 0、切れたリンクなし |
| L-01 | 自 | `cd $R/engine && node --test tests/server/owner_records.test.js tests/server/owner_data.test.js tests/integration/owner_local.test.js tests/studio/check_rules.test.js tests/server/scaffold_protection.test.js` | 失敗 0・スキップ 0（root で動かすと、読めないファイルのテスト 1 件だけスキップになるので、root でない利用者で動かす）。次が動いている: 確認と書き込みの間に持ち主が変わる（`a record that changes hands …`）、送信の途中で宣言が変わる（`one request uses one scan …`）、作成者で絞り込めないデータベースは 1 件も渡さず書き込みも断る（`a database that cannot tell …`）、メールと Webhook（`notifications: …`） |
| L-02 | 自 | `cd $R && npm test`、`cd $R/engine && node --test tests/*.test.js`、`cd $R && npm run package` を順に動かす | 失敗 0。`package` は、作る・確かめる・動かす、の 3 段とも成功する |
| L-03 | H | `cmp $R/engine/lib/engine.cjs $R/examples/bracify-books/bracify.js`、`git -C $R status --short` | 差なし。`status` は、始める前に控えた結果と同じ |

失敗があれば、`$W/base` でも同じテストを動かし、変更前からの失敗かどうかを報告に書く。

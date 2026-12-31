# テスト仕様書: 会員（登録・ログイン・会員だけのページとフォーム）（#112）

## 1. 目的と対象

会員の登録・ログイン・管理が `docs/ja/members.md` のとおりに動くこと、会員を使わないサイトが今までと変わらないこと、会員が管理者の権限やほかの人の情報を得られないことを確かめる。

- 期待結果のもと: `docs/ja/` の `members.md`（主）・`auth.md`・`data-api.md`・`files.md`・`deployment.md`・`data-transfer.md`・`studio.md`・`studio-terms.md`・`settings.md`。実装からは作っていない。文言は `members.md` の「メッセージ」の表と 1 文字ずつ比べる。
- 対象外（まだできないこと）: 外部サービスでのログイン、二段階認証、会員自身による退会・メールアドレスの変更・忘れたパスワードの再設定、レコードの持ち主（#113）。
- 確認方法: **画** = Chromium + Playwright、**H** = curl とファイル、**自** = 自動テスト、**目** = 読んで確かめる。

## 2. 前提と動かし方

Node.js 20 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること。コマンドは bash。

```bash
export R=/path/to/Bracify                          # 確かめる版
export W=$(mktemp -d); export D=$W/site LC_ALL=C.UTF-8
P=http://localhost:4600; V=http://localhost:4601; S=http://localhost:4700   # ほかに 4610・4611・4791 を使う
BASEREV=e17ea16                                    # 変更前の版（origin/main）
awk '/^```js m112.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-112.md > $W/m112.cjs
node $W/m112.cjs files; node $W/m112.cjs set members=open
prod() { BRACIFY_TRUST_PROXY=1 BRACIFY_DATA_DIR=$W/pub node $R/engine/start.cjs $D 4600 >> $W/prod.log 2>&1 & PRODPID=$!; }
prod
node $R/engine/start.cjs $D 4601 --dev > $W/dev.log 2>&1 &
node $W/m112.cjs studio $R > $W/studio.log 2>&1 &   # `ready` が出るまで待つ
```

- **`$P` は本番**（公開したサイトの代わり。データと会員は `$W/pub`）、**`$V` は開発モード**（プレビュー。会員は `$D/_sys/members`）、**`$S` は Studio**（プロジェクト `p` は `$D`）。断りが無ければ `$P` で行う。
- 会員の受け付けを変える: `node $W/m112.cjs set members=open`（`closed`・`off`）。すぐに反映される。ほかの設定も同じ（例: `set publicPerMinute=5`、消すときは `set publicPerMinute=`）。管理者パスワードは `admin-pass-112`（`set admin=off` で消え、`set admin=on` で戻る）。
- **起動し直す**: `kill $PRODPID; wait $PRODPID; prod`。HTML を直したときと、回数の制限を消すときに行う。
- `set admin=off` のあと `on` に戻したら、管理者はログインし直す。
- **`localhost` のログインはポートが違っても共有される。** `$P`・`$V`・`$S` は、別のブラウザコンテキスト（Playwright の `newContext({ locale: 'ja-JP' })`）で開く。「別のブラウザ」も同じ。
- 登録と会員だけのフォームは、ページを開いて 2 秒以上たってから送る。
- ログイン・登録・パスワードの変更は、接続元ごとに 15 分間 60 回までなので、項目ごとに接続元を変える。curl は `IP=10.0.0.5`、Playwright は `newContext({ extraHTTPHeaders: { 'X-Forwarded-For': '10.0.0.5' } })`。`$V` は変えられない（止まったら起動し直す）。
- 最初に戻す: `$P` を止め、`rm -rf $W/pub`、`prod`。終わったら `kill $(jobs -p); rm -rf $W`。

curl で送る道具。`名前` ごとに Cookie を分ける（`$W/名前.jar`）。

- `go 名前 ページ [curl の引数]`: 開く。ヘッダーを足した送信にも使う（例: `go taro /_sys/auth/logout -X POST -H 'Origin: https://example.org' -w '%{http_code}'`）。
- `send 名前 ページ 送り先 欄...`: そのページのフォームとして送り、状態コードと移動先を出す。スパム対策のあるページでは 2 秒待つ（`NOWAIT=1` で待たない）。
- `join 名前`・`login 名前 [パスワード]`・`admin [名前]`: 登録・会員のログイン・管理者のログイン。`me 名前`: `me.html` の値。

```bash
go() { curl -s -b $W/$1.jar -c $W/$1.jar -H "X-Forwarded-For: ${IP:-10.0.0.1}" "${B:-$P}$2" "${@:3}"; }
send() { local n=$1 p=$2 a=$3 t; shift 3; t=$(go $n $p | grep -o 'v1\.[0-9]*\.[A-Za-z0-9_-]*' | head -1); [ -z "$t$NOWAIT" ] || [ -n "$NOWAIT" ] || sleep 2.2
  local x=(); for f in "$@"; do x+=(--data-urlencode "$f"); done
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -b $W/$n.jar -c $W/$n.jar -H "X-Forwarded-For: ${IP:-10.0.0.1}" -H "Referer: ${B:-$P}$p" --data-urlencode "data-t-ts=$t" "${x[@]}" "${B:-$P}$a" | node -e 'console.log(decodeURIComponent(require("fs").readFileSync(0,"utf8").trim().replace(/\+/g," ")))'; }
join() { send $1 /register.html /_sys/auth/register "email=$1@example.com" "name=${2:-$1}" password=member-pass-1 data-t-redirect=/member.html; }
login() { send $1 /login.html /_sys/auth/login "email=$1@example.com" "password=${2:-member-pass-1}" data-t-redirect=/member.html; }
admin() { send ${1:-adm} /login.html /_sys/auth/login password=admin-pass-112; }
me() { go $1 /me.html | grep -oE '<p id="u">[^<]*|IS-[A-Z]+' | tail -2; }
```

置いてあるページ（スクリプトが作る）。登録・ログイン・メニュー・アカウント・予約は、**`members.md` の HTML をそのまま**使う（`en/` は英語版の HTML）。

| ページ | 内容 |
|---|---|
| `register.html`・`login.html`・`account.html`・`index.html`・`reserve.html` | `members.md` のもの。`login.html` の下に管理者のフォームも並べてある。`reserve.html` は会員だけのフォーム |
| `en/register.html`・`en/login.html`・`en/account.html`・`en/reserve.html` | 同じものの英語（`<html lang="en">`） |
| `member.html` ／ `admin.html` | 会員だけ（`MEMBER-PAGE`）／ 管理者だけ（`ADMIN-PAGE`。届いた予約・応募・ファイルの一覧） |
| `two.html`・`both.html`・`part.html` | `user` と `admin` の `<meta>` を 2 つ ／ `content="user, admin"` ／ 部品の中に `user` |
| `me.html` | `{_sys.user}` の 4 つの値と、`data-t-if` の出し分け（だれでも見られる） |
| `apply.html` → `apply-confirm.html`、`file.html` | 会員だけのフォームで、確認画面付き（`name` は必須で 10 文字まで、`pin` はパスワードの欄）、ファイル付き |
| `open.html` ／ `edit.html` | `notes` への `user` と `public` の登録フォーム ／ `notes` の更新・削除のフォームに `data-t-access="user"` |
| `clients.html`（会員だけ）・`clients-admin.html`（管理者だけ） | パスワードの項目 `pin` を持つ `clients` の一覧 |
| `users.html` | `users` という普通のデータの一覧と、だれでも送れるフォーム |
| `entry.html` ／ `entry-list.html` | 会員だけのフォーム（メールアドレスと `pin`、`data-t-notify` 付き）／ その一覧（会員だけ） |

```js m112.cjs
const fs = require('fs'), path = require('path'), { W, D, R } = process.env, [, , mode, ...args] = process.argv;
const put = (f, s) => { f = path.join(D, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const meta = (v) => `<meta name="bracify-access" content="${v}">`, src = (n) => `<link data-t-source="${n}" href="/_sys/data/${n}.json">`;
const page = (body, head = '', lang = 'ja') => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>t</title><script src="${lang === 'en' ? '../' : ''}bracify.js"></script>${head}</head><body>${body}</body></html>`;
const err = '<p class="err" data-t-if="_sys.query.error">{_sys.query.error}</p>';
const form = (n, attrs, body) => `<form method="POST" action="/_sys/data/${n}" ${attrs}>${body}<button>送信</button></form>`;
if (mode === 'files') {
    for (const [lang, to] of [['ja', ''], ['en', 'en/']]) {
        const [register, login, menu, account, , reserve] = Array.from(fs.readFileSync(`${R}/docs/${lang}/members.md`, 'utf8').matchAll(/```html\n([\s\S]*?)```/g), m => m[1]);
        const [head, body] = account.split(/<\/head>\n\.\.\.\n/), admin = '<h2>admin</h2><form id="adm" method="POST" action="/_sys/auth/login"><input type="hidden" name="next" value="{_sys.query.next}"><input type="password" name="password"><button>admin</button></form>';
        put(to + 'register.html', page(register, '', lang)); put(to + 'login.html', page(login + admin, '', lang));
        put(to + 'account.html', page(menu + body, head.replace('<head>', ''), lang)); put(to + 'reserve.html', page(err + reserve, '', lang));
        if (!to) { put('index.html', page(menu)); put('member.html', page(menu + '<p>MEMBER-PAGE</p>', meta('user'))); }
    }
    fs.copyFileSync(R + '/engine/lib/engine.cjs', D + '/bracify.js'); put('thanks.html', page('THANKS'));
    put('admin.html', page('<p>ADMIN-PAGE</p><p data-t-list="reservations">{reservations.date}</p><p data-t-list="applies">{applies.name}</p><p data-t-list="files"><a href="{files.cv.url}">{files.cv.url}</a></p>', meta('admin') + src('reservations') + src('applies') + src('files')));
    put('two.html', page('TWO', meta('user') + meta('admin'))); put('both.html', page('BOTH', meta('user, admin')));
    put('_parts/guard.html', meta('user') + '<p>PART</p>'); put('part.html', page('<div data-t-include="_parts/guard.html"></div>'));
    put('me.html', page('<p id="u">[{_sys.user.role}][{_sys.user.id}][{_sys.user.name}][{_sys.user.email}]</p><p data-t-if="_sys.user.role=user">IS-MEMBER</p><p data-t-if="_sys.user.role=admin">IS-ADMIN</p><p data-t-if="!_sys.user.role">IS-GUEST</p><p>({_sys.user.password}{_sys.user.hash})</p>'));
    put('apply.html', page(err + form('applies.json', 'data-t-access="user" data-t-confirm="apply-confirm.html" data-t-redirect="thanks.html"', '<input name="name" required maxlength="10"><input type="password" name="pin">')));
    put('apply-confirm.html', page(err + '<p id="c">[{_sys.form.name}][{_sys.form.pin}]</p>' + form('applies.json?_confirm=1', '', '')));
    put('file.html', page(err + form('files.json', 'enctype="multipart/form-data" data-t-access="user" data-t-redirect="thanks.html"', '<input type="file" name="cv" required>')));
    put('open.html', page(err + ['user', 'public'].map(a => form('notes.json', `data-t-access="${a}" data-t-redirect="thanks.html"`, '<input name="v">')).join('')));
    put('edit.html', page(err + ['PUT', 'DELETE'].map(m => form(`notes.json?id=n1&_method=${m}`, 'data-t-access="user"', '<input name="v">')).join('')));
    put('clients.html', page('<p data-t-list="clients">{clients.name}[{clients.pin}]</p>', meta('user') + src('clients'))); put('clients-admin.html', page('<p data-t-list="clients">{clients.name}[{clients.pin}]</p>' + form('clients.json', '', '<input name="name"><input type="password" name="pin">'), meta('admin') + src('clients')));
    put('users.html', page('<p data-t-list="users">{users.name}</p>' + form('users.json', 'data-t-access="public"', '<input name="name"><input name="email">'), src('users')));
    put('entry.html', page(err + form('entries.json', 'data-t-access="user" data-t-notify data-t-redirect="thanks.html"', '<input type="email" name="email"><input type="password" name="pin">')));
    put('entry-list.html', page('<p data-t-list="entries">{entries.email}</p>', meta('user') + src('entries')));
    put('_sys/data/notes.json', '[{"id":"n1","v":"A"}]'); put('_sys/data/clients.json', '[{"id":"c1","name":"客","pin":"PIN-SECRET"}]'); put('_sys/data/users.json', '[{"id":"u1","name":"普通の人","email":"taro@example.com"}]');
}
if (mode === 'files' || mode === 'set') {
    const f = path.join(D, '_sys/settings.json'), s = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f)) : { version: 1, publicPerMinute: 1000, publicPerDay: 10000 };
    for (const [k, v] of (mode === 'files' ? ['admin=on'] : args).map(a => a.split('='))) {
        if (k === 'admin') { if (v === 'on') s.adminPasswordHash = require(R + '/engine/server/auth.cjs').hashPassword('admin-pass-112'); else delete s.adminPasswordHash; }
        else if (!v || (k === 'members' && v === 'off')) delete s[k]; else s[k] = /^\d+$/.test(v) ? Number(v) : v;
    }
    put('_sys/settings.json', JSON.stringify(s));
}
if (mode === 'studio') (async () => {
    require('http').createServer((q, res) => { q.pipe(fs.createWriteStream(W + '/hook.log', { flags: 'a' })); res.end(); }).listen(4791, '127.0.0.1'); // Webhook の受け取り
    fs.cpSync(R + '/studio', W + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' });
    const s = new (require(R + '/engine/server/index.cjs'))(4700, console.log, { sqlite3: require(R + '/node_modules/sqlite3'), manageProjects: true, templatesDir: R + '/templates' });
    await s.start(); await s.setCurrentProjectPath(W + '/studio'); await s.studioData.projects.add({ id: 'p', name: 'p', path: D, port: '4601', status: 'stopped' }); console.log('ready');
})();
```

## 3. 確かめること

「戻る」は、送ったフォームのページへ `?error=` 付きで移ること。文言は日本語だけを書くが、「日英」とある項目は `en/` のページでも送り、`members.md` の英語と比べる。

### A. 会員を使わないサイト（互換）

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| A-01 | H | 下のコマンドで、変更前の版（4610）と確かめる版（4611）が同じ写しのサイトを動かし、すべてのページを未ログインと管理者（どちらも `admin-pass-112`）で取って比べる | 違いはポートの番号と署名（`data-t-ts`）と毎回変わるヘッダー（`Date` など）と、管理者でログイン中のページに付く `Cache-Control: private, no-store`（`CHANGELOG.md` にある変更）だけ。状態コードと、未ログインのヘッダーは同じ |
| A-02 | H | 新しい `$W/pub` で `set members=off` にし、会員のフォームから `email=x@example.com`・`password=admin-pass-112` で送る | `email` は無視され、管理者としてログインする。`$W/pub/members` は作られず、`settings.json` に `members` は無い |
| A-03 | H | `members=open` で会員 `taro` を登録し、`users.html` を開いて 1 件送る。`email` の欄の無い管理者のフォームからもログインする | 一覧は「普通の人」と送った 1 件だけ。`$D/_sys/data/users.json` は変わらない。管理者は今までどおり入れる |

```bash
mkdir $W/base && git -C $R archive $BASEREV | tar x -C $W/base && mkdir $W/base/node_modules && ln -s $R/node_modules/* $W/base/node_modules/
rm -rf $W/base/node_modules/@bracify && mkdir $W/base/node_modules/@bracify && ln -s $W/base/engine $W/base/node_modules/@bracify/engine
for v in old new; do cp -r $W/base/examples/bracify-books $W/$v; D=$W/$v node $W/m112.cjs set admin=on; done
node $W/base/engine/start.cjs $W/old 4610 > $W/old.log 2>&1 &
node $R/engine/start.cjs $W/new 4611 > $W/new.log 2>&1 &     # 送るときは B=http://localhost:4610 admin old のようにする
```

### B. 始め方と設定

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| B-01 | 画 | `members=off` で `$S/project.html?id=p` の「会員」を押す。「だれでも登録できる」「管理者が追加した人だけ」「使わない」を順に保存し、そのつど開き直す | はじめは「使わない」。`email` の欄があるログインのフォームが会員用になる説明がある。選んだものが残り、`settings.json` の `members` は順に `open`・`closed`・無し。ほかの設定は変わらない |
| B-02 | 画 | `set admin=off` で「使わない」以外と「使わない」を開く。次に `set admin=on` | 管理者パスワードが無い警告は、「使わない」以外のときだけ出て、決めると消える |
| B-03 | H | `open` で `join b03` → `closed` で `join b03x` と `login b03` → `off` で `join b03y`・`me b03`・`member.html` → `open` で `me b03` | `closed` と `off` の登録は「会員登録は受け付けていません。」（日英）で戻る。`closed` でも今いる会員はログインできる。`off` の間は `IS-GUEST` で、`member.html` は管理者だけが見られる。`open` に戻すと、ログインし直さずに `IS-MEMBER` |

### C. 登録・ログイン・ログアウト・アカウント

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| C-01 | 画 | `register.html` で登録し、「ログアウト」を押す | `member.html` へ移り「（名前）さん」が出て、「ログイン」のリンクは出ない。ログアウトで `/` へ移り、リンクが出て、`member.html` は開けない |
| C-02 | 画 | 未ログインで `member.html?a=1` を開いてログインする。`login.html` を直接開いてもログインする | `/login.html?next=...` へ移り、ログインで `member.html?a=1` に戻る。直接のときは `/member.html` へ移る |
| C-03 | 画 | `account.html` で名前を変える | 「変更しました。」が出て、メニューと名前の欄が新しい名前になる。別のブラウザのログインは続く |
| C-04 | 画 | ブラウザ 2 つで同じ会員がログインし、1 つ目でパスワードを変える | 1 つ目はログインしたまま。2 つ目は次のページからログインしていない。新しいパスワードだけで入れる |
| C-05 | 画・H | 今のパスワードを間違える／確認を間違える／未ログインと管理者で、名前とパスワードの変更を送る | 「今のパスワードが違います。」／「確認用のパスワードが一致しません。」／「会員としてログインしてください。」（日英）。何も変わらず、「変更しました。」は出ず、パスワードの欄は空 |
| C-06 | 画 | `login.html` を消して本番を起動し直し、未ログインで `member.html`・`admin.html` を、`off` で `member.html` を開く | 順に、用意された会員のフォーム、管理者のフォーム、管理者のフォーム。ログインすると元のページに戻る。終わったら `files` で戻す |

### D. 入力の決まりとメッセージ

登録のフォームから `send` で送る（ブラウザの検査を通さないため）。拒否されたときは会員が増えない。

| ID | 操作 | 期待する結果 |
|---|---|---|
| D-01 | `email` を ` Ｄ０１@Example.COM `（前後に空白）で登録し、`D01@EXAMPLE.com` でログインする。大小・全角・空白を変えて、もう一度登録する | `me.html` は `d01@example.com` で、ログインできる。2 度目の登録は「このメールアドレスは登録済みです。」（日英） |
| D-02 | 同じアドレスの登録を 2 つ同時に送る（名前を分けて `&` で並べる） | 片方だけが登録され、もう片方は「登録済み」。一覧で 1 人 |
| D-03 | curl で `email`: 空、`abc`、`a b@example.com`、`a@日本.jp`、255 文字。`a.!#$%&'*+/=?^_~-@example.com` も送る | はじめの 5 つは「メールアドレスの形式が正しくありません。」（日英）。最後は登録できる |
| D-04 | `name`: 空、空白だけ、51 文字／改行入り、`$'a\u200bb'`（幅の無い空白）、`$'a\u202eb'`（向きを変える文字）／50 文字、前後に空白、ほかの人と同じ名前 | 「名前は 1〜50 文字で入力してください。」／「名前に使えない文字が入っています。」（日英）／登録でき、前後の空白は取れる |
| D-05 | `password`: 7 文字、1025 文字／8 文字、1024 文字、前後に空白のある 10 文字／`password_confirm` が違う | 「パスワードは 8〜1024 文字で入力してください。」（日英）／登録でき、空白を取った値や 1 文字短い値ではログインできない／「確認用のパスワードが一致しません。」 |
| D-06 | 画面から（`required` などを外して）、`email`・`name`・`password` をすべて決まりに合わない値で送る | 3 つの文がつながって出る。メールアドレスと名前の欄には入力が残り、パスワードの欄は空。URL とソースにパスワードが無い |
| D-07 | `role=admin`・`id=1`・`stopped=1` を混ぜて登録し、名前の変更でも混ぜる | 登録・変更はできるが、`me.html` は `[user]` で、id はサーバーが決めたもの。`admin.html` は開けない |
| D-08 | ログイン: 違うパスワード、登録の無いアドレス、停止中の会員で正しいパスワード。20 回ずつ、時間も測る（接続元を変え、新しい Cookie で） | どれも「メールアドレスかパスワードが違います。」（日英）で、応答の形も同じ。時間の中央値に目立つ差が無い |
| D-09 | 名前を `<b>x</b>{_sys.user.email}` で登録し、`member.html` と会員の一覧を開く | 書いたままの文字で出る |

### E. 会員だけのページとフォーム

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| E-01 | H | `member`・`part`・`two`・`both`・`admin` の各ページを、未ログイン・会員・管理者で開く | `member`・`part` は会員と管理者、ほかは管理者だけが見られる。見られないときは `/login.html?next=...` へ移り、本文は返らない |
| E-02 | H | `clients.html` を会員と管理者で、`clients-admin.html` を管理者で開く | `PIN-SECRET` は `clients.html` のソースのどこにも無く、`clients-admin.html` にはある |
| E-03 | H | `reserve.html` を、会員・未ログイン・`off` の未ログインで送る。`open.html` は未ログインで送る | 会員は `thanks.html` へ移り、`admin.html` に出る。未ログインは「送るには、会員としてログインしてください。」（日英）、`off` では管理者だけの書き込みの文で、保存されない。`open.html` は保存される（`public` が勝つ） |
| E-04 | H | 会員が、`edit.html` の更新と削除、フォームで開いていない書き込み（`clients` への登録、`users` の更新・削除）、`GET /_sys/data/notes.json` を送る。管理者も `edit.html` を送る | 会員はすべて断られ、データは変わらない。管理者はできる。`prod.log` に、`user` は登録だけという警告がある |
| E-05 | 画 | 会員が `apply.html` を `name` 11 文字で送る（`maxlength` を外す）。戻った URL を、別の会員・未ログインのブラウザと、ログアウト後の同じブラウザで開く | 本人には検査の文が出て `name` が残り、`pin` は空。ほかでは入力内容が出ない |
| E-06 | 画 | `apply.html` を正しく送り、確認ページで 2 回送る。別に、確認ページを出したまま、ログアウトして「戻る」、または別の会員でログインし直して開き、送る | 確認ページに出るのは `name` だけで、1 件だけ保存される。ログアウト後と別の会員では、入力内容は出ず、保存もされない |
| E-07 | 画・H | 会員が `file.html` で PNG を送り、`admin.html` に出た URL を、管理者・送った会員・別の会員・未ログインで開く | 管理者だけが見られる。ほかは 404 |
| E-08 | H | 登録と `reserve.html` の両方で: すぐに送る（`NOWAIT=1`）／`data-t-hp=x` を足す／`set publicPerMinute=2` で、時計の同じ 1 分のうちに 3 回送る。登録では `set publicMaxRecords=1` で 2 人目も送り、管理者が 1 人追加する | 「もう一度送ってください。」／成功のように移動するが保存も登録もされない／3 回目は「送信が多すぎます。しばらくしてから送ってください。」／2 人目は「受付を停止しています。」、管理者の追加はできる。終わったら `set publicPerMinute=1000 publicMaxRecords=` |
| E-09 | H | `set webhookUrl=http://127.0.0.1:4791/` にして本番を起動し直し、会員が `entry.html` を `pin=PIN-SENT` 付きで送る。登録もする | `$W/hook.log` に送信の内容が 1 件届き、`PIN-SENT` は無い。登録では何も届かない |
| E-10 | 画 | **開発モード**（`$V`）で、未ログインで `member.html` を開き、`reserve.html` を送る。登録・ログイン・ログアウトもする | ページは見られ、送れる。`dev.log` に警告が出る。登録・ログイン・ログアウトは本番と同じ |

### F. 会員の管理（Studio「会員」と `/_sys/members`）

F-01〜F-05 は、**Studio（`$S/members.html?project=p`）と `$P/_sys/members` の両方**で行い、結果は、Studio は `$V`、`/_sys/members` は `$P` のログインで確かめる。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| F-01 | 画 | 会員 0 人で開き、`closed` で 1 人追加する。D-01・D-03〜D-05 の断られる値からも 1 つずつ追加する | 「会員はまだいません。」→「会員を追加しました。」。名前・メールアドレス・登録日時・「使用中」が出て、はじめのパスワードでログインできる。断られる値は同じ文が出て、増えない |
| F-02 | 画 | 120 人まで追加し（Playwright でくり返す）、次・前へ進む。名前とメールアドレスの一部（大文字でも）、当てはまらない言葉で検索する | だれも抜けず、重ならない。当てはまる人だけが出て、無ければ「当てはまる会員はいません。」 |
| F-03 | 画 | ログイン中の会員を停止し、「停止をやめる」を押す | 「停止中」になり、すぐにログアウトされ、ログインもできない。やめると、またログインできる |
| F-04 | 画 | ログイン中の会員のパスワードを再設定する | すべてのブラウザでログアウトされ、新しいパスワードだけで入れる |
| F-05 | 画 | 予約を送った会員を削除し、同じアドレスで登録し直す。別のタブに残した古い一覧で、消えた会員を停止する | すぐにログアウトされ、予約は残る。id（`me.html`）は前と違う。古い一覧では「何も変えていません。この会員は、もういません。」で、新しい会員は変わらない |
| F-06 | 画・H | `/_sys/members` を、`$P` は未ログイン・会員・管理者で、`$V` は未ログインで開く。応答ヘッダーも見る。次に、`set admin=off`／会員 0 人で `off`／会員 1 人以上で `off` にし、管理者で開く | 管理者のほかは、管理者用のログイン画面だけ（開発モードでも）。`no-store` と、枠（iframe）に入れられない指定がある。`off` などのはじめの 2 つは開けず、最後は開ける |
| F-07 | H | 管理者が開いた画面のフォームの欄を写し、未ログインと会員で、追加・停止・再設定・削除を送る | すべて断られ、変わらない |
| F-08 | 画 | 幅 1280px と 375px、日英で、一覧（50 文字の名前と長いアドレス）・追加・再設定と削除を開いたところ・エラー・0 人を撮る。Studio は `$S/language.html`、`/_sys/members` は `newContext({ locale })`（`ja-JP`・`en-US`・`fr-FR`）で切り替える | 日本語なら日本語、ほかは英語。言葉は `studio-terms.md` の「会員」の表と同じで、`{t.` が残らない。画面全体の横スクロールが無く（`document.documentElement.scrollWidth <= innerWidth`）、文字とボタンが重ならない。キーボードだけでも操作できる |
| F-09 | 画 | `$V` を動かしたまま `$V` で登録し、Studio で開き直して停止する | 登録した人がすぐに出て、停止もすぐ `$V` に効く。`$P` の会員は、Studio の一覧に出ない |

### G. ログイン中の人・管理者との区別・移動先

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| G-01 | H | `me.html` と `me.html?_sys.user.role=admin&role=admin&id=x` を、未ログイン・会員・管理者で開く | どちらの URL でも、`[][][][]` と `IS-GUEST` ／ `[user][id][名前][メールアドレス]` と `IS-MEMBER` ／ `[admin][][][]` と `IS-ADMIN`。最後の `()` は空 |
| G-02 | 画・H | 会員で `index.html`・`me.html`・`member.html` を見て、ログアウトして「戻る」。別の会員でログインし直しても「戻る」 | `Cache-Control` は `private, no-store`（未ログインの `index.html` は `off` のときと同じ）。前の人の名前やページは出ない |
| G-03 | 画 | 同じブラウザで、会員 → 管理者 → 会員の順にログインし、ログアウトする | いつも、あとからログインしたほうだけがログイン中で、`{_sys.user}` もそれに合う。ログアウトで、どちらも終わる |
| G-04 | 画 | `index.html` からリンクでほかのページへ移る（ページ切り替え）。途中で、別のタブでログアウトする | メニューの表示が、開いたページごとに正しい |
| G-05 | H | ログインの `next` と `data-t-redirect`、登録とログアウトの `data-t-redirect` に、`https://example.org/` と `//example.org/` を入れて送る | 移動先は、いつもこのサイトの中 |
| G-06 | H | `Origin: https://example.org` を付けて、登録・ログイン・ログアウト・名前とパスワードの変更・`/_sys/members` の操作を送る（`go`） | すべて 403。ログイン状態も会員も変わらない |

### H. 回数の制限・ログインの期限・秘密

H-01〜H-04 は、項目ごとに本番を起動し直してから行う。「断られる」は「失敗が続いたため、しばらく受け付けません。15 分ほど待ってください。」で戻ること。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| H-01 | H | 会員がログインしたことの無い `jar` で、1 つの接続元から、間違ったパスワードを 11 回送る（日英）。続けて正しいパスワードを、同じ接続元と、別の接続元の新しい `jar` から送る。同じ接続元で管理者もログインする。最後に本番を起動し直し、同じ接続元から送る | 11 回目は断られる。同じ接続元は正しくても断られ、別の接続元と管理者は入れる。起動し直すと、回数が消えて入れる |
| H-02 | H | 会員 `h02` がログインしてログアウトした `h02.jar` を残し、新しい `jar` で、接続元を 5 回ごとに変えながら合計 101 回失敗させる。登録の無いアドレスでも行う | どちらも 101 回目は断られる。新しい `jar` は正しくても断られ、`h02.jar` からは入れる |
| H-03 | H | ログイン中に、パスワードの変更で、今のパスワードを 11 回間違える | 11 回目は断られる。ログインは続く |
| H-04 | H | 1 つの接続元から、成功するログインを 61 回送る。続けて、登録とパスワードの変更も送る | 61 回目と、続けて送ったものは断られる（同じ「失敗が続いたため…」）。別の接続元からは入れる |
| H-05 | H | 接続元を変えながら、ログインを 40 個同時に送り、その間に `index.html` を開く。次に、1 つの接続元から 8 個同時に送る | `index.html` は数秒待たされることなく開く。ログインは、入れるか「混み合っています。少し待ってから、もう一度送ってください。」（日英）のどちらか。1 つの接続元では、3 つを超えた分が「混み合っています…」になる。すぐあとに、いつもどおり入れる |
| H-06 | H | ログインの `Set-Cookie` を、そのままと `-H 'X-Forwarded-Proto: https'`（`Referer` も `https` にする）で見る。ログアウトせずに、もう一度ログインする | どの Cookie も `HttpOnly`・`SameSite=Lax` で、HTTPS のときだけ `Secure`。期限はログインが 7 日、目印が 1 年。名前やアドレスは入っていない。ログインの値は毎回変わる。目印の Cookie だけでは `IS-GUEST` |
| H-07 | H | ログインしたまま本番を起動し直す。次に `jar` を写してからログアウトし、写しで `member.html` を開く | 起動し直しても続く。ログアウト後の写しでは開けない |
| H-08 | H | 登録したときの `jar` を含めて、同じ会員で 21 個の `jar` からログインする（`IP` を変える） | 一番古い 1 つだけが終わる |
| H-09 | H | `go x '/login.html?email=a@example.com&password=URL-SECRET'` と、管理者で `/_sys/members?q=SEARCH-WORD` を開く。同じパスワードの会員を 2 人作る。そのあと、使ったパスワードと `URL-SECRET`・`SEARCH-WORD` を `grep -raF 値 $W` で、ハッシュ（`scrypt$`）を `members` フォルダの外と、取得したすべてのページから探す | どこにも無い（道具の `m112.cjs` と、`settings.json` の管理者のハッシュを除く）。`accounts.db` の 2 人のハッシュは違う（`grep -ao 'scrypt[^ ]*'`） |
| H-10 | H | `/_sys/members/accounts.db`・`/members/accounts.db` を、未ログイン・会員・管理者で開く。`$D` を写して `git init` し、`git status --short -uall` を見る（`$V` で会員を作ったあと） | 中身は返らない。`_sys/members` は Git の対象にならない |

7 日の期限と、目印のあるブラウザの細かい数え方は、自動テスト（K-01）で確かめる。

### I. 公開・書き出し・バックアップ・CSV

先に、手元（`$V`）に会員 `local@example.com` を作っておく。

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| I-01 | 自 | `cd $R/engine && node --test tests/server/publish_publisher.test.js tests/server/studio_export.test.js` | 失敗 0。会員を初回も送らないテストと、書き出しに入れないテスト（名前に `#112`）が動いている |
| I-02 | H | `$P` に会員がいる状態で、`$D` の HTML を直し、本番を起動し直す（公開し直すことに当たる） | `$P` の会員とログインはそのまま。`local@example.com` は `$P` に出ない |
| I-03 | H・画 | `node $R/cli/index.js $D $W/out` と、Studio の「静的サイトとして書き出す」 | `member`・`account`・`part`・`two`・`both`・`clients`・`clients-admin`・`entry-list`・`admin` は書かれず、理由が出る（画面は日英）。`reserve.html`・`login.html` などは書かれ、`{_sys.user}` は空。出力のどこにも `local@example.com`・`PIN-SECRET`・`accounts.db` が無い |
| I-04 | 画 | Studio の「データ」・CSV と JSON の書き出し・バックアップを作り、復元する。`users` に CSV を取り込む | 会員は、どの一覧にもファイルにも無い（zip は展開して探す）。復元と取り込みのあとも、手元の会員の人数・パスワード・ログインは変わらない。`users` は今までどおり |
| I-05 | 画 | `$D/member.html` と `$D/me.html` を `file://` で開き、フォルダを選ばない（「Use standard build preview」を押す） | 保護なしで表示され、`{_sys.user}` は空で `IS-GUEST` |

### J. チェック・雛形・テンプレート・壊れたファイル

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| J-01 | 画 | `data-t-access="member"` のフォームと `content="members"` の `<meta>` のあるページを `$D` に足し、`$S/check.html?project=p` を開く（日英）。`entry-list.html` を `content="admin"` に変えて開き直す | 足したページの 2 つと、`edit.html` の 2 つのフォームに、使えない値の注意が出る。`entry-list.html` に、管理者だけのページではないという注意が出て、`admin` にすると消える。`reserve.html`・`member.html`・`both.html` には出ない。本番を起動し直すと、ログにも出る。終わったら足したページを消し、`files` で戻す |
| J-02 | 画 | Studio の「データ」で、`entries` と `notes` の「一覧・編集ページを作る」を押す | `entries` の 2 ページには、はじめから `content="admin"` がある。`notes` には無い。終わったら 2 つのフォルダを消す |
| J-03 | 画 | Studio で 3 つのテンプレート（日英）から作り、管理者パスワードを決めて `open` にし、登録とログインのページを足す。会員と管理者で各ページを見る | 今までのログインと管理画面が使える。「管理画面」のリンクは管理者にだけ出る |
| J-04 | 画・H | `$P` を止め、`$W/pub/members` の写しを作り、`accounts.db` を文字だけのファイルに替えて起動する。会員のページ・登録・ログイン・名前の変更・`/_sys/members` を試す。止めて、`members` を写しに戻し、起動する | サイトは動き、だれもログインしていない扱いで、`member.html` は開けない。登録・ログイン・変更は「今は会員の機能を使えません。サイトの管理者に連絡してください。」（日英）。`/_sys/members` とログに理由が出る（画面にフォルダの場所は出ない）。替えたファイルは変わらない。管理者のログインは使える。戻すと、会員が元どおりログインできる |
| J-05 | 画 | `$V` を止め、`$D/_sys/members/accounts.db` を同じように替え、Studio の「会員」を開く（日英） | 理由が出て、追加などの操作は出ない。受け付けの設定は変えられる。ファイルは変わらない |

### K. 回帰と docs

| ID | 方法 | 操作 | 期待する結果 |
|---|---|---|---|
| K-01 | 自 | `cd $R && npm test`、`cd $R/engine && node --test tests/*.test.js` | 失敗 0。飛ばしたテストは、変更前の版と同じ |
| K-02 | 自・H | `cd $R && npm run package`、`cmp engine/lib/engine.cjs examples/bracify-books/bracify.js`、`git status --short` | 最後まで成功し、差が無い。テストが作ったファイルが残っていない |
| K-03 | 目 | `docs/ja/members.md` だけを見て、Studio の新しいプロジェクトで「始め方」の 1〜4 を行う | JavaScript・ターミナル・設定ファイルを使わず、登録とログインができる |
| K-04 | 目 | 変わった docs の日英を見比べ、リンクとアンカーを調べる | 内容が同じで、切れたリンクが無い。`settings.md` に「会員の受け付け」の行がある。`members.md` に、メールアドレスの本人確認をしないことで起きることと、回数が再起動で消えることがある |

失敗があれば、変更前の版（A-01 の `$W/base`）でも同じことを試し、前からの失敗かどうかを報告に書く。

## 4. 要件と項目の対応

| 要件 | 項目 |
|---|---|
| 会員を使わなければ今までと同じ。`users` のデータを壊さない | A-01〜A-03, I-04, K-01 |
| HTML と Studio だけで作れる。はじめは「使わない」 | B-01〜B-03, C-01〜C-06, K-03 |
| 入力の決まり、表記ゆれと重複、日英のメッセージ | D-01〜D-09, F-01 |
| 会員だけのページとフォーム。更新と削除は開かない。スパム対策と通知 | E-01〜E-10 |
| 会員が管理者になれない。管理者との区別 | D-07, E-01, E-04, F-06, F-07, G-01, G-03 |
| 他人の情報が出ない（キャッシュ・戻る・入力の戻り） | E-05, E-06, G-02, G-04 |
| パスワードとハッシュ、会員の情報がどこにも出ない | D-06, E-02, E-09, H-09, H-10, I-01〜I-04 |
| 回数の制限と、ほかの人を締め出せないこと。集中しても止まらない | D-08, H-01〜H-05 |
| ログインの期限・作り直し・終わり方 | C-04, F-03〜F-05, H-06〜H-08 |
| ほかのサイトからの送信と移動先 | G-05, G-06 |
| 会員の管理（Studio と公開したサイト、日英、狭い幅） | F-01〜F-09 |
| 公開・書き出し・バックアップ・ローカルモード | I-01〜I-05 |
| チェック・雛形・テンプレート | J-01〜J-03 |
| 壊れたファイルでも保護が続き、上書きしない | J-04, J-05 |
| ほかを壊していない。docs | K-01〜K-04 |

# 管理者ログインと書き込みの保護

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/auth.md)

公開したサイトで、データの書き込みと管理用のページを管理者だけに限る仕組みです（認証の第 1 段階。一般の利用者のアカウントは [#112](https://github.com/tri-comma/Bracify/issues/112)）。HTML と Studio の画面だけで使えます。

## 既定の動き

- **本番モードでは、書き込みは管理者だけ**: 本番モード（[サーバーモードの起動](./deployment.md#サーバーモードの起動)。Studio から公開したサイトも本番モードです）では、Data API への書き込み（`POST` / `PUT` / `DELETE`）は、管理者としてログインしていなければ拒否されます。お問い合わせフォームのように誰でも送れるフォームは、[`data-t-access="public"`](#誰でも送れるフォームdata-t-accesspublic) で開放します。
- **管理者パスワードが未設定のとき**: 保護された書き込みはすべて拒否され、ログインもできません。サーバーの起動時に、ログへ警告が出ます。
- **開発モード（`--dev`。Studio のプレビュー）**: 保護は強制しません。本番なら拒否される書き込みのときに、ログへ警告が出ます。ページの保護（`bracify-access`）も強制しません。ログインとログアウトは本番と同じように動くので、ログイン画面や `{_sys.user.role}` の表示はプレビューで確かめられます。
- **ローカルモード（`file://`）と静的ビルド**: サーバーが無いので、ログインも保護もありません（書き込みもできません）。

> **互換性のない変更**: 以前の版では、本番モードでも誰でも書き込めました。この版からは、誰でも送れるフォームに `data-t-access="public"` を付けてください。それ以外の書き込み（管理画面からの編集・削除など）は、管理者パスワードを設定してログインしてから行います。

## 管理者パスワードの設定

Studio でプロジェクトを開き、「Settings」の「Admin password」に入れて「Save」を押します（[設定一覧](./settings.md)）。

- パスワードはハッシュ（scrypt）にして `_sys/settings.json` に保存し、元の値は保存しません。設定画面には、設定済みかどうかだけを表示します。
- 欄を空のまま保存すると、今のパスワードを残します。消すときは「Remove the admin password」にチェックを付けて保存します。
- 8 文字以上、1024 文字以下にしてください（範囲外のものは保存できません）。
- パスワードを変えたり消したりすると、ログイン中の管理者はすべてログアウトされます。
- Studio から公開すると、設定ファイルと一緒にサーバーへ送られます。
- 環境変数 `BRACIFY_ADMIN_PASSWORD` を設定すると、そちらが優先されます（エンジニアによる上書き用。8 文字未満または 1024 文字を超える値は使われず、ログに警告が出ます）。

## ログインとログアウト

ログイン画面とログアウトのボタンは、普通のフォームで作ります。

```html
<!-- login.html -->
<form method="POST" action="/_sys/auth/login" data-t-redirect="/admin/index.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input type="hidden" name="next" value="{_sys.query.next}">
  <input type="password" name="password" required>
  <button type="submit">ログイン</button>
</form>

<!-- ログアウト -->
<form method="POST" action="/_sys/auth/logout" data-t-redirect="/">
  <button type="submit">ログアウト</button>
</form>
```

- `POST /_sys/auth/login`: `password` が正しければログインし、303 で次の場所へ移動します。
  1. `next`（保護されたページからログイン画面へ移動したときの元のページ。上の例の hidden 欄で送ります）
  2. `data-t-redirect`
  3. `/`

  移動先はこのサイトの中のパス（`/` で始まるもの）だけで、ほかのサイトを指す値は無視します。パスワードが違うときは、フォームのページへ `?error=` を付けて戻ります（`?next=` は残ります）。
- `POST /_sys/auth/logout`: ログアウトし、`data-t-redirect`（なければ `/`）へ移動します。
- **試行回数の制限**: 同じ接続元からの失敗が 15 分間に 10 回に達すると、その接続元からのログインを 15 分間受け付けません。
- **ログイン状態**: 署名付きの Cookie（`HttpOnly`・`SameSite=Lax`。HTTPS のときは `Secure`）で 7 日間保ちます。署名の鍵はサーバーが自動で作り、データと同じフォルダ（`_sys`、または `BRACIFY_DATA_DIR`）の `session.key` に保存します。利用者が扱う必要はありません（`_sys` は外から読めず、公開のときにもサーバーへ送りません）。鍵を作るときに、同じフォルダに `.gitignore` が無ければ作って `session.key` を除外するので、プロジェクトを git で管理していても鍵がコミットされません。
- **ログアウトの範囲**: ログアウトは、そのブラウザの Cookie を消します。ほかのブラウザや端末のログインもすべて終わらせるには、管理者パスワードを変えます。

## 誰でも送れるフォーム（`data-t-access="public"`）

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public">
  ...
</form>
```

- プロジェクト内の HTML に、`data-t-access="public"` の付いた書き込みフォームがあると、そのエンティティへの、そのフォームと同じ種類の書き込みがログインなしで受け付けられます。種類は作成（`POST`）・更新（`?_method=PUT`）・削除（`?_method=DELETE`）で分かれます。たとえば作成のフォームだけを開放すると、更新と削除は管理者だけのままです。
- フォームの読み取り方は、[サーバー側バリデーション](./data-api.md#サーバー側バリデーション)の対象のフォームと同じです（`data-t-include` の部品やレイアウトも含みます）。
- 開放した書き込みにも、フォームから導出した検証はそのまま適用されます。
- `data-t-access` に `public` 以外の値を書いた場合は、何も開放しません。

## ページの保護（`<meta name="bracify-access">`）

```html
<head>
  <meta name="bracify-access" content="admin">
</head>
```

- このページは、管理者としてログインしていないと表示されず、`/login.html?next=<元のページ>` へ移動します。レイアウトや部品（`data-t-include`）に書いても効きます。
- プロジェクトに `login.html` が無い場合は、Bracify が用意した簡単なログイン画面を表示します。
- Data API の `GET` は以前から外部から読めない（403）ので、データの読み取りは、そのデータを表示するページを保護して守ります。
- 保護するのは HTML のページです。画像や CSS などのファイルは保護しません。

## ログイン状態を使う（`{_sys.user.role}`）

管理者としてログインしていると `{_sys.user.role}` が `admin` になります（ログインしていなければ空）。

```html
<a data-t-if="_sys.user.role" href="/admin/index.html">管理画面</a>
```

## 安全のための仕組み

- 書き込みの保護は、従来の[クロスオリジン保護](./security.md)（`Origin` が `Host` と違う送信を拒否）と組み合わせて働きます。Cookie は `SameSite=Lax` なので、ほかのサイトからのフォーム送信にはログイン状態が付きません。
- パスワードの比較は、比較にかかる時間から推測されない方法で行います。
- 書き込みを拒否したときは、フォームの送信なら `?error=` を付けて元のページへ戻り、それ以外（JSON など）は 401 を返します。

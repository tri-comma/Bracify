# 受信一覧と通知

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/notify.md)

お問い合わせ・予約・申し込みのように、訪問者が送ったフォームの内容を、運営者が受け取るための機能です。

- **受信一覧**（外部サービス不要）: 送られた内容を、管理者としてログインして見られるページで確かめます。
- **メール通知と自動返信**（任意）: Studio の設定画面でメールのアカウントを入れると、送信があるたびに運営者へメールで知らせ、送った人に自動返信できます。
- **Webhook**（上級者向け）: 送られた内容を、指定した URL へ JSON で送ります。

サーバーモード（SSR）だけの機能です。ローカルモード（`file://`）には書き込みが無いため、通知もありません（[#56](https://github.com/tri-comma/Bracify/issues/56)）。

## 通知するフォーム（`data-t-notify`）

受け付けたことを知らせたいフォームに `data-t-notify` を付けます。

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-redirect="/thanks.html">
  <label for="name">お名前</label>
  <input id="name" name="name" required>
  <label for="email">メールアドレス</label>
  <input id="email" type="email" name="email" required>
  <label for="body">お問い合わせ内容</label>
  <textarea id="body" name="body" required></textarea>
  <button>送信</button>
</form>
```

- `data-t-notify` を付けたフォームの保存先（エンティティ）への作成（`POST`）は、送信のたびに受け付けた時刻を `received_at`（ISO 8601 の文字列。サーバーの時刻）に自動で記録します。フォームから `received_at` を送っても、サーバーの時刻で上書きします。
- メール通知と Webhook は、そのエンティティへの作成が保存できたときにだけ送ります。入力エラーやスパム対策で拒否された送信、更新（`PUT`）、削除では送りません。
- 通知は保存の後に送ります。通知に失敗しても保存は成功のままで、失敗はサーバーのログに残します（`[Notify]`）。
- `data-t-notify` はエンティティ単位です。同じエンティティに書き込むフォームのどれか 1 つに付いていれば、そのエンティティへの作成はすべて通知します。
- `data-t-notify` のエンティティでは、`type="password"` と `type="file"` の項目の値を、ページのデータとして渡しません（受信一覧にも表示しません）。

## 受信一覧

受信一覧は、管理者だけが見られるページです。Studio の Data 画面でエンティティを開き、「Create inbox page」を押すと、プロジェクトに `<entity>/inbox.html` を作ります（既にあるときは上書きせずエラーになります）。作ったページは HTML なので、自由に直せます。

- `<meta name="bracify-access" content="admin">` で保護します（[管理者ログイン](./auth.md)の「ページの保護」）。本番モードでは、管理者としてログインしないと開けません。
- 新しい順（`received_at` の降順）に 50 件ずつ並べ、すべての項目と受け付けた時刻、削除のボタンを表示します。50 件を超えると、前後のページへのリンクが出ます。
- 項目名には、フォームの `<label>` の文字列を使います（[入力エラーの表示](./data-api.md#入力エラーの表示フォームに戻る入力内容を残す)と同じ決め方）。

## メール通知と自動返信（任意）

Studio のプロジェクトの設定画面の「Email」で、メールを送るアカウントを設定します。設定しなければメールは送りません（受信一覧は使えます）。

1. 「Mail service」で、使うサービスを選びます。
   - **Gmail**: Google アカウントで 2 段階認証を有効にし、「アプリ パスワード」を作ります。Password にはそのパスワードを入れます（Google アカウントのパスワードそのものは使えません）。送信サーバーの名前などは Bracify が決めます。
   - **iCloud メール**: Apple アカウントで「App 用パスワード」を作り、Password に入れます。送信サーバーの名前などは Bracify が決めます。
   - **その他**: レンタルサーバーやプロバイダのメールの案内を見て、送信（SMTP）サーバーの名前を「SMTP server」に、ポート番号を「Port」に、暗号化の方式を「Encryption」（SSL/TLS か STARTTLS）に入れます。暗号化しない送信は使えません。
2. 「User name」（多くはメールアドレス）と「Password」を入れます。
3. 「Notify to」に通知を受け取るアドレスを入れます（空なら User name と同じ）。「From」は差出人のアドレスです（空なら User name と同じ）。
4. 「Save」で保存し、「Send a test mail」を押します。Notify to にテストのメールが届けば設定は完了です。届かなかったときは、メールのサーバーが返した理由が画面に出ます。

「User name」を空にして保存すると、メールは送らなくなります。

Studio のプレビューでも、フォームを送ると本当にメール（自動返信を含む）が送られます。プレビューで試すときは、自分のアドレスを使ってください。

保存した設定は、プロジェクトと一緒にサーバーへ公開されます（[Studio から公開する](./deployment.md#studio-から公開する)）。

### パスワードの保存

メールの「Password」は、メールのサーバーへそのまま渡す必要があるため、管理者パスワードのようにハッシュにはできません。そこで、ほかの設定とは別のファイルに保存し、次のように扱います。

- 保存先はプロジェクトの `_sys/secrets.json` です（`_sys/settings.json` には書きません）。
- 設定画面には表示しません。空のまま保存すると今の値を残し、「Remove the mail password」で消します。
- `_sys` は外から読めない（403）ので、サイトから読まれることはありません。
- Git に入らないよう、保存するときに `_sys/.gitignore` へ `secrets.json` の行を加えます（ファイルが無ければ作ります。ほかの行は変えません）。
- 公開（Publish）のときは、サーバーがメールを送れるように、`_sys/settings.json` と一緒にサーバーへ送ります。

### 運営者への通知

`data-t-notify` のフォームから送信があると、「Notify to」へメールを送ります。

- **件名**: 「<サイトのホスト名> に新しい送信があります（<エンティティ>）」（英語のページでは "New submission on <host> (<entity>)"）。
- **本文**: テキストのメールです。送られた項目を「項目名: 値」の形で並べ、受け付けた時刻を書きます。項目名と言語の決め方は、[入力エラーの表示](./data-api.md#入力エラーの表示フォームに戻る入力内容を残す)と同じです（フォームのページの `<html lang>` と `<label>`）。`type="password"` と `type="file"` の項目と、Bracify が自動で加えた値は入れません。
- **返信先**: フォームに `type="email"` の項目があり、正しいアドレスが入っていれば、通知メールの返信先（Reply-To）をそのアドレスにします。運営者は返信するだけで、送った人に答えられます。

### 送った人への自動返信（`data-t-autoreply`）

`data-t-notify` のフォームに `data-t-autoreply` も付けると、送った人に自動返信のメールを送ります。

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-autoreply>
```

- 宛先は、そのフォームの最初の `type="email"` の項目の値です。正しいアドレスでなければ送りません。
- 件名と本文は、設定画面の「Auto-reply subject」「Auto-reply text」で決めます。空のときは、フォームのページの言語に合わせた既定の文（「お問い合わせを受け付けました」と、送信専用である旨の本文）を使います。
- 自動返信には、送られた内容を入れません。フォームに書かれた文が第三者に届く「踏み台」にされないためです。
- 同じ宛先への自動返信は 1 日 3 通までです。

### 送信の上限

運営者への通知（テストのメールを含む）は 1 時間に 100 通まで、自動返信は 1 時間に 50 通までです（固定）。2 つは別々に数えるので、自動返信が多くても運営者への通知は止まりません。超えた分は送らず、ログに残します。誰でも送れるフォームには、[スパム対策](./auth.md#誰でも送れるフォームの保護スパム対策)も同時に働きます。

## Webhook（上級者向け）

[コンセプト](./concept.md) の「エンジニア向け機能の扱い」に当たる機能です。Studio の画面はありません。

- `_sys/settings.json` の `webhookUrl`、または環境変数 `BRACIFY_WEBHOOK_URL`（こちらが優先）に `http://` か `https://` の URL を書くと、`data-t-notify` のエンティティへの作成のたびに、その URL へ `POST` します。
- 本文は JSON の `{ "text": "<通知メールの件名と同じ文>", "entity": "contacts", "record": { ... }, "receivedAt": "..." }` です（`Content-Type: application/json`）。`text` があるので Slack の Incoming Webhook にそのまま使え、Zapier などの受け口では `record` を使えます。
- 5 秒で応答が無いときや、2xx 以外の応答は失敗としてログに残します。再送はしません。

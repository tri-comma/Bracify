# Data API（データ保存とデータ取得）

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/data-api.md)

## データ保存処理 (Form Handler)

Bracify は外部へのデータ提供（API）を行いません。`/_sys` 以下のリソースはすべて隠蔽されますが、フォーム送信時の受け口として以下のエンドポイントが機能します。

```text
POST /_sys/data/{entity}.json
```

このエンドポイントは、ブラウザから直接 `GET` でアクセスすることはできません（403 Forbidden）。フォームの `action` としてのみ利用可能です。

本番モードでは、書き込みは管理者としてログインしていなければ拒否されます（フォームは `?error=` 付きで戻り、それ以外は 401）。誰でも送れるフォームは `data-t-access="public"` で開放します（[管理者ログインと書き込みの保護](./auth.md)）。開発モード（Studio のプレビュー）では拒否せず、ログに警告を出します。誰でも送れる書き込みには、[スパム対策](./auth.md#誰でも送れるフォームの保護スパム対策)（送信回数の制限・ハニーポット・送信までの時間・件数の上限）が自動で働きます。

### データ操作
データの操作は HTTP リクエストによって行われますが、レスポンスは常に「ページへのリダイレクト」となります。

| メソッド | 動作 | 説明 |
| :--- | :--- | :--- |
| `POST` | 作成 | 新たにデータを作成します。既に存在する `id` を指定した場合は上書きせず拒否されます（上書きは `PUT` のみ）。 |
| `PUT` | 更新 | `id` で指定したレコードのうち、**送信された項目だけ**を書き換えます（部分更新。送信されなかった項目は残ります。存在しない `id` の場合は新規作成されます）。 |
| `DELETE`| 削除 | 指定されたデータを削除します。 |

標準の `<form>` は `GET` / `POST` しか送信できないため、`POST` で送信しつつクエリに `_method=PUT` または `_method=DELETE` を付けると、そのメソッドとして処理されます（例: `<form method="POST" action="/_sys/data/article.json?id=1&_method=DELETE">`）。

`DELETE` はデータの絞り込み条件（`id` など）が必須です。条件なしの `DELETE`（`_limit` などのみの場合を含む）は全件削除を防ぐため 400 で拒否されます。

`data-t-notify` を付けたフォームのエンティティでは、作成のたびにサーバーの時刻が `received_at` に入ります（[受信一覧と通知](./notify.md)）。

取得側の予約パラメータ（`_limit` / `_offset` / `_sort` / `_order` / `_fields`）と、件数を表す `_total`、`_limit` の上限（[設定](./settings.md)）は[システム予約変数](./system-variables.md)にまとめています。

### 部分更新（`PUT`）

`PUT` は対象の `id`（クエリの `?id=` またはフォームの `id` 項目）が必須です。`PUT` は**部分更新**で、送信された項目だけを書き換え、送信されなかった項目は保存済みの値をそのまま残します。編集フォームには、直したい項目だけを書けば足ります。

```html
<!-- 公開・非公開を切り替えるボタン。title や本文は消えない -->
<form method="POST" action="/_sys/data/articles.json?_method=PUT">
  <input type="hidden" name="id" value="{article.id}">
  <input type="hidden" name="status" value="draft">
  <button type="submit">非公開にする</button>
</form>
```

- **値を消す**: テキストなどを空にして送ると、空文字が保存されます。数値（`type="number"` / `"range"`）を空にして送ると、その項目は削除されます。
- **チェックを外した項目**: チェックを外した `checkbox` や、何も選んでいない `checkbox` の群・`<select multiple>`・`radio` は、ブラウザが何も送信しません。そこで Bracify は、`?_method=PUT` の書き込みフォームに、フォームにある項目名の一覧を入れた `<input type="hidden" name="data-t-fields">` を自動で加えます（SSR・CSR 共通。フォームにすでにある場合は加えません）。一覧にあるのに送信されなかった項目は「外した」と扱い、単一の `checkbox` は `false` に、それ以外は項目ごと削除します。`data-t-if` で表示されなかった項目と `disabled` の項目は一覧に入らないので、保存済みの値が残ります。
- **ネストした項目**: `meta.isbn` のようなドット記法の項目は、送信された子の項目だけを書き換え、ほかの子の項目は残します。配列は丸ごと置き換えます。
- **一覧の無い送信**: JSON や、`data-t-fields` を含まない送信では、送信されなかった項目はすべて残ります。JSON で値を消すときは、テキストは空文字、数値は空文字（項目が削除されます）、`checkbox` は `false` を送ってください。
- **検証**: 送信された項目と、一覧から「外した」と分かる項目だけを検証します（[サーバー側バリデーション](#サーバー側バリデーション)）。送信されず一覧にも無い項目は保存済みの値を残すので、`required` も検査しません。

> **互換性のない変更**: 以前の版の `PUT` はレコードを丸ごと置き換え、フォームに無い項目は保存後のレコードから消えていました。項目を消すためにわざとフォームから外していた場合は、その項目をフォームに入れて空にして送ってください（数値は空欄、`checkbox` はチェックを外す）。

### サーバー側バリデーション

`POST` / `PUT` では、保存前に本文（`a.b` 形式のネストも含む）を、プロジェクトの HTML のフォームから導出した制約で検証します。ブラウザの検証を迂回した `curl` などの送信にも同じ制約が適用されます。

- **対象の制約**: `required`、`maxlength`、`minlength`、`type="number"` / `type="range"` の `min` / `max`、`pattern`（全体一致。入れ子の量指定子を含む危険なパターンはスキップされ、1000 文字を超える値は拒否されます）、`type="email"`、`type="date"`（`YYYY-MM-DD`）、`<select>` と `radio` の選択肢。
- **対象のフォーム**: `action` がそのエンティティの `_sys/data/<entity>.json` で、`method` が `POST`（または `PUT`）のフォームです。`data-t-include` で読み込んだ部品内の項目も含まれます。レイアウトの `<form>` がページの `data-t-content` スロットを包む構成では、スロットを差し込んだ後のフォームから項目を読み取ります（`<body data-t-include>` でも同様です）。ページがスロットを差し込んで使っているレイアウトのファイルは、単体のフォームとしては数えません。どのページにも使われていないレイアウトや、`{ }` を含む動的な `data-t-include` パスからしか使われないレイアウトは、従来どおりそのファイル自体を 1 つのフォームとして数えます。`GET` フォーム（検索など）と `_method=DELETE` の削除フォームは無視されます。 対象はプロジェクト内のすべての HTML ファイル（`_sys`・`.` で始まるフォルダ・`node_modules` を除く）で、使われなくなった古いコピーがあると検証が緩くなることがあります。 該当するフォームのないエンティティや、どのフォームにもない項目は検証されません。`<option>` / `radio` の値が `{ }` で動的に生成される場合、選択肢の検証は行われません。
- **複数のフォームが同じエンティティに保存する場合**: 互いの正当な送信を拒否しないよう、最も緩い宣言が優先されます。項目が `required` になるのは、すべての書き込みフォームがその項目を持ち、かつ必須にしている場合だけです。それ以外の制約は、その項目を持つすべてのフォームに違反した場合にだけ拒否されます（どれか 1 つのフォームで制約がなければ制約なし）。
- **検証されないもの**: `disabled` の項目、`type="hidden"` の制約、`data-t-if` の内側にある項目、および `data-t-list` で繰り返される項目（`radio` を除く）の `required`（表示されない場合があるため。`data-t-list` で生成した `radio` グループの `required` は検証されます）、複数の `checkbox`（同名）の `required`。単一の `checkbox` の `required` は検証されます。値は 1 項目につき 1 つの値のみ受け付けます（配列やオブジェクトは、`<select multiple>`・同名の複数 `checkbox` を除き拒否されます）。`type="email" multiple` はカンマ区切りで各アドレスを検証します。
- **失敗時**: 何も保存されません。フォーム送信（HTML を要求するリクエスト）は 303 で送信したページ（`Referer`。無ければ `data-t-redirect`）へ `?error=` 付きで戻り、入力内容と項目ごとのエラーが戻ります（[入力エラーの表示](#入力エラーの表示フォームに戻る入力内容を残す)）。JSON クライアントには `400` と `{ "error": "...", "errors": { ... } }` が返ります。
- **重複 `id`**: `POST` で既に存在する `id`（本文の `id` または `?id=`）を指定すると、同様に拒否されます（JSON では `409`）。`id` が文字列でも数値でもない場合は、`POST` / `PUT` とも 400 で拒否されます。既存レコードの更新には `PUT`（フォームでは `action="...?_method=PUT"` と `<input type="hidden" name="id">`）を使用してください。
- `DELETE` は検証されません。HTML の編集は再起動なしで反映されます。

```html
<form method="POST" action="/_sys/data/books.json" data-t-redirect="/books.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input name="title" required maxlength="80">
  <button type="submit">登録</button>
</form>
```

### 入力エラーの表示（フォームに戻る・入力内容を残す）

フォームの送信が拒否されたとき（検証エラー、管理者としてログインしていない書き込み、スパム対策による拒否など）は、次のように動きます。宣言や設定は要りません。

- **フォームのページに戻る**: 送信したページ（`Referer`。同じサイトのページだけ）に 303 で戻り、`?error=<メッセージ>` を付けます。`data-t-redirect` は成功したときだけ使います。`Referer` が無いときは `data-t-redirect` に戻ります。戻り先に前回の `error` パラメータが残っていれば置き換えます。
- **入力内容を残す**: 拒否された送信の値をサーバーが一時保持し、戻った先のページを表示したときに、送信したフォーム（同じエンティティへの同じ操作のフォーム）へ自動で入れます。自動バインドの優先順位では、`data-t-scope` のデータや URL パラメータより先に使います（[フォーム要素の自動バインド](./attributes.md#フォーム要素の自動バインド)）。
  - 値は URL に入れません（氏名や電話番号を、URL・閲覧履歴・アクセスログに残さないため）。値はサーバーのメモリに置き、ブラウザには一時キーだけを HttpOnly の Cookie（`bracify_flash`。SameSite=Lax、HTTPS では Secure）で渡します。
  - 入力内容とエラーが戻るのは、送信したページ（同じサイトの `Referer`）に戻るときだけです。`data-t-redirect` に戻るとき（`Referer` が無いときなど）は `?error=` のメッセージだけになります。ほかのサイトから送られた値がフォームに入ることはありません。
  - 一時保持は 1 回限りです。次にページを表示したときに使って消え、使われなくても 5 分で消えます。サーバーを再起動しても消えます。消えたときは入力が戻らないだけで、`?error=` のメッセージは表示されます。
  - `type="password"` と `type="file"` の値は戻しません。Bracify が自動で加えた値（`data-t-fields`・スパム対策の値）も戻しません。
  - 件数とサイズに上限があります（最大 1000 件、1 件 64KB まで。超えた送信の値は残しません）。値を戻したページの応答には `Cache-Control: no-store` を付けます。
- **項目ごとのエラー**: 検証エラーのメッセージは、項目ごとに `{_sys.errors.項目名}` で参照できます（`meta.isbn` のようなドット記法の項目は `{_sys.errors.meta.isbn}`）。エラーが 1 つでもあるときだけ `_sys.errors` があるので、`data-t-if="_sys.errors"` でまとめの文を出せます。`_sys.errors` も入力内容と同じく、戻った最初の表示でだけ使えます。
- **まとめのメッセージ**: `{_sys.query.error}` には従来どおり、すべてのメッセージをつないだ文が入ります（検証エラー以外の拒否も含みます）。
- **メッセージの言語と項目名**: 送信したフォームのページの `<html lang>` が `ja` で始まれば日本語、それ以外は英語の文にします。項目名には、その入力欄の `<label>`（`for` で結びついたもの、または入力欄を囲むもの）の文字列を使います。`radio` と、同じ名前の複数の `checkbox` では、`<label>` は選択肢の名前なので、囲んでいる `<fieldset>` の `<legend>` を使います。どちらも無いとき（または文字列に `{ }` を含むとき）は `name` の値を使います。入力欄に `data-t-message="..."` を書くと、その項目のどの制約違反でもその文を使います。
- **JSON で送るクライアント**: `{ "error": "<まとめのメッセージ>", "errors": { "email": "..." } }` を返します（`errors` のキーは `meta.isbn` のようなドット記法のままです）。言語の決め方はフォームと同じです（`Referer` のページ、無ければそのエンティティに書き込むフォームのページ）。

```html
<html lang="ja">
...
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-redirect="thanks.html">
  <p data-t-if="_sys.query.error" class="error">{_sys.query.error}</p>

  <label for="email">メールアドレス</label>
  <input id="email" type="email" name="email" required>
  <p data-t-if="_sys.errors.email" class="error">{_sys.errors.email}</p>

  <label for="tel">電話番号</label>
  <input id="tel" name="tel" pattern="[0-9-]+" data-t-message="電話番号は数字とハイフンで入力してください。">
  <p data-t-if="_sys.errors.tel" class="error">{_sys.errors.tel}</p>

  <button>送信</button>
</form>
```

**検証エラーのメッセージ**（`{項目名}` は `<label>` の文字列、無ければ `name`）

| 制約 | 日本語 | 英語 |
|---|---|---|
| `required` | {項目名}は必須です。 | {label} is required. |
| `maxlength` | {項目名}は{n}文字以内で入力してください。 | {label} must be at most {n} characters. |
| `minlength` | {項目名}は{n}文字以上で入力してください。 | {label} must be at least {n} characters. |
| 数値（`type="number"` / `"range"`） | {項目名}は数値で入力してください。 | {label} must be a number. |
| `min` | {項目名}は{n}以上にしてください。 | {label} must be at least {n}. |
| `max` | {項目名}は{n}以下にしてください。 | {label} must be at most {n}. |
| `type="email"` | {項目名}の形式が正しくありません。 | {label} must be a valid email address. |
| `type="date"` | {項目名}は日付（YYYY-MM-DD）で入力してください。 | {label} must be a date (YYYY-MM-DD). |
| `pattern` | {項目名}の形式が正しくありません。 | {label} is not in the expected format. |
| 選択肢（`<select>`・`radio`） | {項目名}は選択肢から選んでください。 | {label} must be one of the choices. |
| そのほか（値の形が正しくない、長すぎて検査できないなど） | {項目名}の値が正しくありません。 | {label} has an invalid value. |

まとめのメッセージは、日本語ではそのまま、英語では空白でつなぎます。

**検証エラー以外の拒否のメッセージ**

| 拒否 | 日本語 | 英語 |
|---|---|---|
| 管理者としてログインしていない書き込み（本番モード） | 保存するには管理者としてログインしてください。 | Log in as the administrator to save this. |
| 同上（管理者パスワードが未設定） | 保存できるのは管理者だけですが、管理者パスワードが設定されていません。 | Saving is limited to the administrator, and no admin password is set. |
| `POST` で既にある `id` | 同じ ID のデータがすでにあります。 | A record with this id already exists. |
| `id` が文字列でも数値でもない | ID の値が正しくありません。 | The id is not valid. |
| `PUT` に `id` が無い | 更新するデータの ID がありません。 | The id of the record to update is missing. |
| `DELETE` に条件が無い | 削除するデータの条件がありません。 | The record to delete is not specified. |
| 送信回数の制限 | 送信が多すぎます。しばらくしてから送ってください。 | Too many submissions. Please wait a while and try again. |
| 送信までの時間（2 秒未満） | もう一度送ってください。 | Please send the form again. |
| 送信までの時間（署名が無い・不正・24 時間を過ぎた） | ページを読み込み直してから送ってください。 | Please reload the page and send the form again. |
| 件数の上限 | 受付を停止しています。 | This form is not accepting submissions right now. |
| 本文の大きさ | 送信内容が大きすぎます。 | The form is too large. |
| サーバーの内部エラー | 保存できませんでした。時間をおいてもう一度送ってください。 | Could not save. Please try again later. |

### 確認画面

入力ページのフォームに `data-t-confirm` を付けると、保存の前に確認ページを挟めます。お問い合わせ・申し込み・予約のフォームでよく使う「入力 → 確認 → 完了」の 3 画面を、HTML だけで作れます。

```html
<!-- contact.html（入力） -->
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public"
      data-t-confirm="contact-confirm.html" data-t-redirect="thanks.html">
  <label for="name">お名前</label><input id="name" name="name" required>
  <label for="message">お問い合わせ内容</label><textarea id="message" name="message" required></textarea>
  <button>確認画面へ</button>
</form>

<!-- contact-confirm.html（確認） -->
<p data-t-if="_sys.query.error">{_sys.query.error}</p>
<dl>
  <dt>お名前</dt><dd>{_sys.form.name}</dd>
  <dt>お問い合わせ内容</dt><dd>{_sys.form.message}</dd>
</dl>
<form method="POST" action="/_sys/data/contacts.json?_confirm=1">
  <button>送信する</button>
</form>
<a href="contact.html">修正する</a>
```

1. 入力ページで送ると、サーバーは[検証](#サーバー側バリデーション)と、誰でも送れるフォームの[スパム対策](./auth.md#誰でも送れるフォームの保護スパム対策)の確認だけを行い、保存はしません。
   - エラーがあれば、いつもどおり[入力ページに戻ります](#入力エラーの表示フォームに戻る入力内容を残す)。
   - エラーが無ければ、入力内容をサーバーに 30 分まで置き、`data-t-confirm` のページへ移ります。URL に入力内容は入りません。
2. 確認ページ（`data-t-confirm` に書いたページ）では、`{_sys.form.項目名}` で入力内容を表示します。再読み込みしても消えません。ほかのページでは `{_sys.form}` は空です。
3. 確認ページのフォーム（`action` に `?_confirm=1` を付けたもの）で送ると、サーバーに置いた入力内容を保存します。確認ページのフォームの中身は使わないので、確認した内容がそのまま保存されます。保存の後は、入力ページのフォームの `data-t-redirect` へ移ります。[通知](./notify.md)はこのときに 1 回だけ送ります。
4. 「修正する」で入力ページに戻ると、入力内容が入った状態で表示されます（パスワードとファイルの欄を除く）。パスワード（`type="password"`）の欄の値はサーバーに置かないので、確認画面付きのフォームでは保存もされません。直して送ると、確認ページの内容も新しくなります。

- **二重の送信**: 保存した後に、同じ確認ページからもう一度送っても（ボタンの二度押し・戻るボタン）、二重には保存せず、完了ページへ移ります。
- **期限切れ**: 入力から 30 分を過ぎたとき、またはサーバーが再起動したときに「送信する」を押すと、保存せずに入力ページへ戻り、「入力内容の有効期限が切れました。もう一度入力してください。」（英語のページでは "Your input has expired. Please fill in the form again."）を `{_sys.query.error}` に出します。
- **確認ページを直接開いたとき**: 入力内容が無いので、`{_sys.form.項目名}` は空です。
- **選択肢の表示**: `{_sys.form.項目名}` には、送られた値（`value`）がそのまま出ます。`<select>`・ラジオボタン・チェックボックスで、画面に見えていた文（`<option>` の文字列や `<label>` の文字列）を出したいときは `{_sys.formLabel.項目名}` を使います。複数選んだ項目は「、」（英語のページでは ", "）でつないだ 1 つの文になります。選択肢でない項目の `{_sys.formLabel.項目名}` は、`{_sys.form.項目名}` と同じです。表示文は入力ページの HTML にそのまま書いた選択肢から取ります（`data-t-list` や `{...}` で作った選択肢では、送られた値をそのまま出します）。
- **確認ページのフォーム**: `data-t-access` も入力欄も要りません。誰でも送れるかどうかと[スパム対策](./auth.md#誰でも送れるフォームの保護スパム対策)は、入力ページのフォームで確かめたものを使います。
- **1 つのブラウザに 1 件**: サーバーに置く入力内容は、ブラウザごとに 1 件です。別の確認画面付きのフォームを送ると、前の入力内容と置き換わります。
- **使えるフォーム**: 作成（`POST`）のフォームだけです。ファイル（`<input type="file">`）を送るフォームには使えません（`data-t-confirm` は無視され、サーバーのログに警告が出ます）。
- **入力内容の扱い**: [入力エラーのときの入力内容](#入力エラーの表示フォームに戻る入力内容を残す)と同じく、URL・閲覧履歴・サーバーのログには残しません。ブラウザには一時キーだけを HttpOnly の Cookie で渡します。

### 保存される値の型

検証を通った `POST` / `PUT` の値は、フォームの入力種別に合わせた型に変換して保存されます（Studio のレコード作成・更新も同じ規則です）。フォームの値は本来すべて文字列で、そのまま保存すると `_sort` が文字列順になる、`"false"` が `data-t-if` で真になる、といった不整合が起きるためです。

| 入力 | フォーム送信 | JSON |
| :--- | :--- | :--- |
| `type="number"` / `"range"` | 数値の文字列は数値に変換（`" 9 "` → `9`）。空文字・空白のみは項目ごと保存しない。`0x10`・`1e999`・`NaN`・`1,5`・`9px` などは拒否。±2^53（`Number.MAX_SAFE_INTEGER`）を超える整数も「too large」として拒否 | 有限の数値はそのまま。数値の文字列は変換。真偽値・配列は拒否。`min` / `max` は変換後の数値に適用 |
| 単一の `checkbox` | 送信されれば（`value` が何でも）`true`、未送信なら `false` | 真偽値はそのまま。文字列は `"true"`・`"on"`・その `checkbox` の `value`（`true`）と `"false"`（`false`、大文字小文字は問わない。ただし `value` との一致は区別します）のみ。それ以外（`"no"`・`"0"` など）や数値は拒否。`required` の `checkbox` は `false` では通りません。空文字は未送信扱い |
| `checkbox` の群（同名が複数）・`<select multiple>` | 常に文字列の配列（1 つだけでも `["x"]`）。何も選ばなければ項目ごと保存しない | 文字列の配列（文字列 1 つは配列に包む） |
| `text`・`textarea`・`email`・`select`・`radio`・`date` など | 文字列のまま | 文字列のみ。数値・真偽値は拒否（`required` を `false` / `0` で通すことはできません）。ただし `radio`・`select`・`hidden` は有限の数値も受け付け、そのまま保存します（`author_id: 1` のような関連 ID 用）。真偽値は拒否 |
| `type="file"` | `multipart/form-data` の送信では `{ "url", "name", "size", "type" }` のオブジェクト（[ファイルのアップロード](./files.md)）。`enctype` の無い送信は拒否 | 無視（今の値が残る。ファイルは JSON では送れない） |

- **未チェックが `false` になる条件**: `POST`（作成）では、そのエンティティの**すべての**書き込みフォームがその `checkbox` を持つ場合だけです。持たないフォームが 1 つでもあれば、未送信の項目は保存しません（そのフォームの項目を消してしまわないため）。`PUT`（更新）では、送信元のフォームの `data-t-fields` の一覧にある `checkbox` が、未チェックのとき `false` になります（[部分更新](#部分更新put)）。
- **変換しないもの**: フォーム間で種別が食い違う項目（例: あるフォームでは `type="number"`、別のフォームでは `type="text"`）、どのフォームにも宣言されていない項目、`id`（常に文字列）、書き込みフォームのないエンティティは、送信されたままの値で保存されます。
- **ドット記法**: `meta.isbn` のような項目を宣言している場合、親（`meta`）をオブジェクト以外（文字列・数値・真偽値・配列・`null`）で送ると、子の制約をすり抜けないよう拒否されます（`meta=str&meta.isbn=x` のような送信も同様です）。
- `NaN` / `Infinity` は保存されません。検証と型の検査に失敗した場合は何も保存されません。
- **既存データは移行されません**: すでに文字列で保存されている値（`"9"` や `"on"`）はそのままです。再保存するまでは文字列として並び替え・比較されます。

> **ファイルについて**: フォームから送るファイル（`<input type="file">`、`multipart/form-data`）は、[ファイルのアップロード](./files.md)で保存できます。以前の版で記載していたファイル管理用エンドポイント（`/_sys/file/{filename}.{ext}` の GET/POST/PUT/DELETE）は**実装されていません**。サイトの画像などの静的ファイルは、プロジェクト内に置いて通常の URL（`/images/logo.png` など）で参照してください。

## データ取得の条件指定

`data-t-source` の `href` に付けるクエリパラメータで、取得するデータを絞り込みます（`DELETE` の絞り込み条件も同じ記法です）。

### パラメータ

- **`{entity}`**: データの種類（正式名称：エンティティ）。例: `article` (記事), `user` (ユーザー)
- **`{prop}`**: 絞り込み条件に利用するデータの項目名（正式名称：プロパティ）
- **`{val}`**: 条件に指定する値

### 演算子

項目名の後ろに記号（演算子）を付けることで、より詳しい条件を指定できます。

| 演算子 | 意味 | 記述例 | 例の説明 |
| :--- | :--- | :--- | :--- |
| （なし） | 等しい | `?status=active` | ステータスが `active` のもの |
| `:ne` | 等しくない | `?status:ne=draft` | ステータスが `draft` **ではない**もの |
| `:gt` | より大きい | `?price:gt=1000` | 価格が 1000 円**より高い**もの (1001円〜) |
| `:gte` | 以上 | `?price:gte=1000` | 価格が 1000 円**以上**のもの (1000円〜) |
| `:lt` | より小さい | `?stock:lt=10` | 在庫が 10 個**より少ない**もの (〜9個) |
| `:lte` | 以下 | `?stock:lte=10` | 在庫が 10 個**以下**のもの (〜10個) |

### ワイルドカード（`*`）

演算子なし（等しい）の条件で値に `*` を含めると、`*` が任意の文字列に一致するパターン検索（SQL の `LIKE`）になります。

| 記述例 | 一致するもの |
| :--- | :--- |
| `?title=Web*` | `Web` で始まるタイトル |
| `?title=*入門*` | `入門` を含むタイトル |

- サーバーモード（Data API）でのみ有効です。ローカル開発モードは完全一致のみで、`*` も文字としてそのまま比較されます。
- `id` の条件と `DELETE` の絞り込み条件では、`*` は通常の文字として扱われます（パターン検索になりません）。
- **注意**: `?title={?q}` のようにユーザー入力をそのまま条件にすると、`q=*` でその項目を持つ全レコードに一致するなど、利用者がパターン検索を指定できます。また値に `*` を含む場合は SQL の `LIKE` と同じく `_` も任意の 1 文字に、`%` も任意の文字列に一致し、英字の大文字・小文字は区別されません。

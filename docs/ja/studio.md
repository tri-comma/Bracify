# Bracify Studio

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/studio.md)

`Bracify` には、サイト作りの作業をまとめて行う専用のアプリ（**Bracify Studio**）があります。
Studio はデスクトップアプリ（Electron 製）で、画面は `Bracify` 自身で作られています。画面の操作に JavaScript は使いません（標準の `<form>` による SSR です）。
入手と起動の手順は、[インストールと起動](./install.md)にあります。

## 1. 起動と終了

- **起動**: Studio を起動すると、プロジェクトの一覧（Projects）が Studio のウィンドウに表示されます。ほかに起動するものや、選ぶポートはありません。
- **2 回起動したとき**: 新しいウィンドウは開かず、開いているウィンドウが前に出ます。終了の途中だったときは、終わったあとに開き直します。
- **終了**: ウィンドウを閉じると、Studio が終わり、動いているプレビューもすべて止まります。公開か書き出しの途中のときは、終了してよいかを確かめます。
- **起動できないとき**: 理由と、「Try again」（もう一度試す）・「Show log」（記録を見る）・「Quit」（終了）を表示します。
- **外部のリンク**: プレビュー、公開したサイト、ドキュメントなど、Studio の外のページは、いつものブラウザで開きます。
- **記録（ログ）**: メニューの「Help」→「Show log」で、Studio とプレビューの記録のファイルを表示します。困ったときの確認に使います。

### プロジェクトの一覧の保存場所

プロジェクトの一覧は、利用者のホームの `.bracify/studio/data.db` に保存します。Studio のアプリのフォルダには保存しないので、Studio を新しい版に入れ替えても一覧は残ります。

以前の版の一覧と、Launcher で開いたフォルダの履歴は、新しい版を最初に起動したときに自動で取り込みます。元のファイルは変更しません。取り込めないときは起動時に知らせ、もう一度試すか、取り込まずに始めるかを選べます。取り込まずに始めても、次の起動でもう一度試します（知らせるのは最初の 1 回だけです）。外付けのディスクにあって見つからなかったフォルダも、つないでから起動すると取り込みます。壊れて読めない記録は飛ばしてログに書き、履歴にあるホームのフォルダとディスク全体は取り込みません。

一覧のファイルが壊れて開けないときは、起動時に「Start with a new list」を選べます。壊れたファイルは名前を変えて残し、以前の版の一覧の取り込みからやり直します。そのあとに加えたプロジェクトは「Open project」で開き直してください。開き直したプロジェクトには公開先の記録が無く、次に公開すると、サーバーに新しいサイトとして作られます。以前のサイトはサーバーに残り、そこにたまったデータは新しいサイトに移りません。以前のサイトで使っていたドメインも以前のサイトに残るので、同じドメインを入れて公開するとエラーで終わり、ドメインには以前のサイトが表示され続けます。

## 2. 画面と機能

- **Projects**（プロジェクトの一覧）:
  - **「New project」（新しく作る）**: 名前を入れて「Choose where to create it」を押し、作る場所を選びます。その場所に、名前と同じ名前のフォルダができ、最小限のファイル（`index.html`・`bracify.js`）が入ります。
    - 同じ名前のフォルダやファイルがすでにあるときは、何も作らずに知らせます。今あるファイルを上書きすることはありません。
    - 名前はフォルダの名前になるので、`\ / : * ? " < > |` は使えません。先頭と末尾の `.`、`CON` や `NUL` など Windows で使えない名前、80 文字（日本語では約 66 文字）を超える名前も使えません。日本語など、どの言語の文字も使えます。
    - 一覧にあるプロジェクトの中には作れません。
  - **「Open project」（開く）**: フォルダを選ぶ画面が開きます。選んだフォルダを一覧に加え、そのプロジェクトの画面を開きます。パスを入力する必要はありません。
    - すでに一覧にあるフォルダを選んだときは、二重に登録せず、そのプロジェクトの画面を開きます。
    - ディスク全体、ホームのフォルダ、Studio 自身のフォルダは選べません。サイトのフォルダを選んでください。
  - 新しく作ったときと開いたときに、サイトのタイムゾーンがまだ保存されていなければ、この PC のタイムゾーンを `_sys/settings.json` に保存します（[設定一覧](./settings.md#利用者が決める設定)）。
  - **フォルダが見つからないとき**: フォルダを移動・削除した場合や、外付けのディスクをつないでいない場合は、「Folder not found」と表示します。移動したときは、プロジェクトの画面の「Change folder」で今の場所を選びます。
- **プロジェクトの画面**（`studio/project.html?id=<id>`）:
  - **「Start preview」「Open preview」「Stop preview」**: プレビューのサーバーを起動し、いつものブラウザで見て、止めます。複数のプロジェクトを同時に起動できます。プレビューは、Studio を動かしている PC の中からだけ開けます。スマートフォンで確かめるときは、公開してから、そのサイトを開いてください。
  - **「Show files」**: プロジェクトのフォルダを、エクスプローラー / Finder などで表示します。`index.html` があれば、選んだ状態で表示します。ページを直すときは、表示されたファイルを、いつものエディタで開いてください。
  - **「Change folder」**: プロジェクトのフォルダを選び直します。名前・ポート・公開先・書き出し先はそのまま残り、次の公開では新しいフォルダの内容を送ります。
    - プレビュー・公開・書き出しの途中では使えません。先にプレビューを止めるか、終わるのを待ってください。
    - 一覧にある別のプロジェクトのフォルダは選べません。使いたいときは、そのプロジェクトを一覧から外してから、もう一度選びます。
  - **「Name」「Port」**: 一覧に出す名前と、プレビューのポート（空欄なら 3000 から空いている番号）を変えます。名前を変えても、フォルダの名前は変わりません。
  - **「Data」「Settings」「Publish」「Export static site」**: 下の各画面を開きます。
  - **「Remove from list」（一覧から外す）**: 確認の画面のあと、プロジェクトを一覧から外します。**フォルダとファイルは消しません。** 公開したサイトもそのまま残ります。
    - プレビューが動いていれば止めます。公開か書き出しの途中のときは、終わるまで外せません。
    - 同じフォルダを「Open project」でもう一度開くと、名前・ポート・公開先・書き出し先が元に戻ります。そのために、これらの記録は Studio のデータに残します。
- **プレビューの仕組み（参考）**:
  - 各プロジェクトのプレビューは、独立した子プロセス（`engine/start.cjs <path> <port> --dev`。開発モードなので、保存すると[プレビューが自動で更新されます](#3-プレビューの自動更新)）として動きます。
  - `POST /_sys/server/start`・`POST /_sys/server/stop`（フィールド: `id`）で起動・停止し、`data-t-redirect`、なければ Referer、なければ `/` へ 303 で戻ります。失敗時は `?error=メッセージ` を付けて戻ります。
  - ポートは「Port」の番号（空欄なら 3000）から順に空きを探し、実際に使った番号を「Port」に保存します。ほかのアプリが使っている番号は選びません。
  - Studio が終わると（異常終了を含む）、プレビューも終わります。
- **Studio の操作の保護**: Studio とプレビューは、Studio を動かしている PC の中からだけ開けます。Studio の操作は Studio の画面からだけ受け付け、ほかのサイトや、プレビュー中のページからの呼び出しは 403 で拒否します。プロジェクトの一覧は、[Data API](./data-api.md) では書き換えられません。
- **Data Manager**:
  - プロジェクトのHTMLからエンティティとスキーマを自動収集し、データの一覧・登録・編集・削除（CRUD）と雛形生成（Scaffold）を行います。画面は `studio/data/index.html?project=<id>`（エンティティ一覧）と `studio/data/entity.html?project=<id>&entity=<name>`（スキーマ・レコード・登録フォーム）で、すべて JavaScript を使わない SSR フォームです。
  - **エンティティの検出**: プロジェクト内の `*.html`（`node_modules`・`_sys`・「.」で始まるフォルダとファイルを除く。`_parts` は含む）を走査し、次からエンティティを収集します。
    - `data-t-source` の `href`（`_sys/data/<entity>.json`）
    - `<form action="..._sys/data/<entity>.json">` と、その中の `input` / `select` / `textarea` の `name`（`data-t-redirect` は除外。`a.b` のようなドット区切りはネストしたフィールド）
    - 既知のソース名を使った `{<source>.<field>}` プレースホルダー（型は `unknown`。`{authors.books._length}` のような[関連](./attributes.md#データの表示ユニバーサルプレースホルダー)は項目にしません）
    - 既存のDBレコード（フォームで定義されていないフィールドは値から `number` / `boolean` / `string` / `object` を推定）
  - **スキーマ情報**: フィールドごとに型（`text` / `number` / `email` / `date` / `checkbox` / `enum`（`select` の選択肢）/ `unknown` など）、`required`、`maxlength`、`minlength`、`min`、`max`、`pattern`、`accept`（`type="file"`）を収集します。ファイルの欄のレコードの値は、ファイル名のリンクとして表示します（Data 画面からはファイルを送れません）。
  - **検証の制限**: フィールド名は `[A-Za-z0-9_.-]` のみ（それ以外は無視）。`checkbox` の `required` は検証しません（未チェックは送信されないため）。`pattern` の検証は 1000 文字までで、それを超える値は拒否します。入れ子の量指定子を含む `pattern`（例: `(a+)+$`）は安全のため強制せず、スキーマの `patternSkipped` が `true` になります。
  - **CRUD**: 対象プロジェクトのデータ（`<project>/_sys/data.db` および、そのプロジェクトのルーティング設定）を直接操作します。Studio 自身のDBには影響しません。
    - フォームで `<textarea>` になっている項目と、値に改行が入っている項目は、複数行の欄で編集します（1 行の欄では、保存したときに改行が消えるためです）。ほかのフォームで数値・日付・選択などの専用の欄になっている項目は、その欄のままです。改行の種類（CRLF・LF）だけの違いは、変更とみなしません。雛形の編集ページでも、`<textarea>` の項目は `<textarea>` にします。文章は打ったとおりの文字で表示するので、[`lines`・`markdown`](./pipes.md#lines) で表示した姿はプレビューのページで確かめてください。
    - レコードの一覧の右端に、作成日時（Created）と更新日時（Updated）を、対象プロジェクトのタイムゾーンで表示します。自動で付く値なので、登録・編集のフォームやスキーマには出ません（[作成日時と更新日時](./data-api.md#作成日時と更新日時)）。
    - `POST /_sys/studio/records?project=<id>&entity=<name>`（登録）、`POST /_sys/studio/records/update?project=<id>&entity=<name>&id=<id>`（更新）、`POST /_sys/studio/records/delete?project=<id>&entity=<name>&id=<id>`（削除）
    - 登録・更新時は検出したスキーマに基づきサーバー側で検証（`required` / `maxlength` / `minlength` / `min` / `max` / `pattern` / 型）し、失敗時は `?error=メッセージ` を付けて 303 リダイレクトで戻ります。成功時は `data-t-redirect`、なければ Referer へ戻ります。更新は Data API の `PUT` と同じく部分更新で、送信されなかった項目（スキーマに無い項目を含む）は保存済みの値が残ります。ただし、スキーマにある `checkbox` が送信されなかった場合は、チェックを外したものとして `false` になります。
    - **データのファイル**（[データのファイル](./data-api.md#データのファイル_sysdatajson)）: エンティティに `_sys/data/<entity>.json` があれば、登録・更新・削除のあとに、そのエンティティの全レコードをファイルにも書きます（食い違っているとき・パスワードの項目があるとき・フォームを読み取れないページがあるときを除く）。書き込みは一時ファイルからの置き換えで行います。サイトの設定のような[1 件だけのデータ](./data-api.md#1-件だけのデータサイトの設定など)は、「Create」や「Delete」ではなく「Edit」で直します。「Edit」は、画面に入力欄がある行と項目だけを書き換えます。一覧や入れ子をまとめて持つ項目は表示だけで、サイトのフォームで直します（「Create」でも入力できません）。一覧のほかの行と、画面に無い項目はそのまま残ります。
    - `POST /_sys/studio/records/sync?project=<id>&entity=<name>`（食い違いの解消。フィールド: `use` = `file`（ファイルの内容でデータを置き換える）または `data`（今のデータでファイルを書き換える））: `file` のときは、先に自動でバックアップを作り、作れなければ何も変えません。処理後は `data-t-redirect`、なければ Referer へ 303 で戻ります。
    - **外部のフィード**（[外部のフィード](./attributes.md#外部のフィードrss--atom)）: `data-t-source` に外部のフィードの URL を書いたソースは、エンティティの一覧に「Feed」として表示します。画面では、URL、最後に取得した日時、取得できなかったときの理由と、取得した項目を表示します。読み取り専用で、登録・更新・削除と Scaffold はできません。フィードは URL（`_` で始まる条件を除いたもの）ごとに 1 行で、ソース名が同じでも URL が違えば別の行に、エンティティと同じ名前でも別の行に表示します。「Refresh now」（`POST /_sys/studio/feeds/refresh?project=<id>&url=<フィードの URL>`）で、キャッシュを待たずに取り直します。SSR 用データソース: `_sys/studio/feed.json?project=<id>&url=<フィードの URL>`（`{feed.name}`・`{feed.url}`・`{feed.fetchedAt}`・`{feed.error}`・`feed.items`）。
    - SSR 用データソース（Studio ページ専用の仮想 href）: `_sys/studio/entities.json?project=<id>`、`_sys/studio/records.json?project=<id>&entity=<name>`（Data API と同じ絞り込み・`_q`・`_sort`・`_limit`・`_offset` に対応）、`_sys/studio/schema.json?project=<id>&entity=<name>`、`_sys/studio/sync.json?project=<id>&entity=<name>`（ファイルがあるか `{sync.file}`、食い違っているか `{sync.conflict}`、ファイルの件数 `{sync.fileCount}`、データの件数 `{sync.dataCount}`、ファイルの内容で置き換えると消えるレコードの数 `{sync.removed}`・内容が変わるレコードの数 `{sync.replaced}`、データにファイルに無い変更（フォームなど）があるか `{sync.dataChanged}`、Studio がファイルを書けない理由 `{sync.unwritable}`（書けるときは空））。「Use the file」のフォームは、表示したときのデータの印 `{sync.dataHash}` をフィールド `expect` で送ります。データが変わっていれば何もせずに戻ります。
  - **書き出し・取り込み・バックアップ・検索**: 使い方と決まりは[データの書き出し・取り込み・バックアップ](./data-transfer.md)にまとめています。画面は、データの種類の画面（`entity.html`。検索・並び替え・50 件ごとのページ送り、「Export and import」）、`studio/data/import.html`（取り込みの確認）、`studio/data/backups.html`（バックアップの一覧）、`studio/data/restore.html`（復元の確認）です。
    - `POST /_sys/studio/transfer/export?project=<id>&entity=<name>`（フィールド: `format` = `csv` または `json`）は、ファイルをダウンロードとして返します。
    - `POST /_sys/studio/transfer/import?project=<id>&entity=<name>`（`multipart/form-data`。フィールド: `file`・`encoding`）は、ファイルを調べて確認の画面へ移るだけで、データは変えません。確認の画面からの `.../import/options`（取り込み方・列の対応・日付の並びの変更）・`.../import/run`（実行）・`.../import/cancel`（取り消し）は、クエリの `import`（預かっているファイルの、推測できない印）で対象を選びます。ファイルはメモリに 30 分まで置き、ディスクに残しません。
    - `POST /_sys/studio/backups?project=<id>`（作成）、`.../backups/restore?project=<id>`（復元。フィールド: `backup`・`entity`・`expect`）、`.../backups/delete?project=<id>`（削除。フィールド: `backup`）。`backup` に使えるのは、一覧にある名前だけです。
    - 取り込みと復元の実行は、確認の画面が示した内容の印（`expect`）と今のデータが合わなければ、何も変えません。
    - SSR 用データソース: `_sys/studio/browse.json?project=<id>&entity=<name>`（条件は `q`・`sort`・`order`・`page`）、`_sys/studio/import.json?project=<id>&entity=<name>&import=<印>`、`_sys/studio/backups.json?project=<id>`、`_sys/studio/restore.json?project=<id>&backup=<名前>`、`_sys/studio/datafile.json?project=<id>`（`data.db` を開けないとき `{datafile.cannotOpen}`、壊れているとき `{datafile.isDamaged}`、使えるバックアップがあるとき `{datafile.hasBackup}`、使えるバックアップがあるのに、データのファイル（`_sys/data/*.json`）を持たない種類のレコードが 1 件も無いとき `{datafile.isEmptied}`）。
  - **Scaffold（開発時のみ）**: `POST /_sys/studio/scaffold?project=<id>&entity=<name>` で、対象プロジェクトに `<entity>/index.html`（一覧・削除フォーム）と `<entity>/edit.html`（登録/編集フォーム。スキーマに応じた `type` / `required` / `maxlength` / `pattern` 付きで、`<label>` と、まとめのエラー `{_sys.query.error}`・項目ごとのエラー `{_sys.errors.項目名}` の表示を含みます）を生成します。パスワードの項目は一覧に出しません（[パスワードの項目](./data-api.md#パスワードの項目)）。スキーマにファイルの欄があれば、編集ページのフォームに `enctype="multipart/form-data"` と `accept` 付きの `<input type="file">` を入れ、一覧ページにファイルへのリンク（画像の欄は `<img>`）を出します（[ファイルのアップロード](./files.md)）。生成物は文書化された Bracify 属性のみで構成され、生成されるフォームはルート絶対の `/_sys/data/<entity>.json` へ送信します。既存ファイルは上書きせずエラーになります。
  - **受信一覧の雛形（開発時のみ）**: `POST /_sys/studio/scaffold/inbox?project=<id>&entity=<name>` で、対象プロジェクトに `<entity>/inbox.html`（[受信一覧](./notify.md#受信一覧)）を生成します。`<meta name="bracify-access" content="admin">` 付きで、`received_at` の新しい順に 50 件ずつ、すべての項目と受け付けた時刻、前後のページへのリンク、削除のフォームを表示します。エンティティの画面の「Create inbox page」から使います。既存ファイルは上書きせずエラーになります。
  - これらの機能は `/_sys/server/*` と同様に、システムサーバー（Studio）でのみ有効で（それ以外では 404）、`Origin` が `Host` と異なる POST は 403 で拒否されます。`entity` は英数字・`_`・`-` のみ（先頭 `_` 不可）です。
- **Project Settings**:
  - プロジェクトごとの設定画面です（`studio/settings.html?project=<id>`。プロジェクト画面の「Settings」から開きます）。[設定一覧](./settings.md)の「利用者が決める設定」を変更し、対象プロジェクトの `_sys/settings.json` に保存します。JavaScript を使わない SSR フォームです。
  - `POST /_sys/studio/settings?project=<id>`（保存）: 値を検証し、不正なら何も保存せず `?error=メッセージ` を付けて 303 で戻ります。成功時は `data-t-redirect`、なければ Referer へ戻ります。空欄の項目はファイルから消え、既定値に戻ります。ファイルにある、Bracify が知らない項目は残します。書き込みは一時ファイルからの置き換えで行い、途中で止まっても壊れたファイルを残しません。
  - SSR 用データソース: `_sys/studio/settings.json?project=<id>`。保存された値（`{settings.maxLimit}`）、実際に使われる値（`{settings.effective.maxLimit}`）、既定値（`{settings.defaults.maxLimit}`）、上書きしている環境変数の名前（`{settings.env.maxLimit}`。無ければ空）を返します。
  - 管理者パスワード（[管理者ログイン](./auth.md#管理者パスワードの設定)）: フォームの `adminPassword`（8〜1024 文字。空なら変更しない）と `removeAdminPassword`（チェックで消す）で保存し、ファイルには `adminPasswordHash`（scrypt のハッシュ）だけを書きます。データソースは設定済みかどうか（`{settings.adminPasswordSet}`）と上書きしている環境変数の名前（`{settings.env.adminPassword}`）だけを返し、ハッシュも元の値も返しません。
  - スパム対策の上限（[誰でも送れるフォームの保護](./auth.md#誰でも送れるフォームの保護スパム対策)）: `publicPerMinute`・`publicPerDay`・`publicMaxRecords`。ほかの設定と同じく、空欄で既定値に戻ります。
  - ファイルの大きさの上限（[ファイルのアップロード](./files.md#検証)）: `uploadMaxMB`（1〜100。空欄で既定値の 5）。
  - フィードを取り直す間隔（[外部のフィード](./attributes.md#外部のフィードrss--atom)）: `feedCacheMinutes`（1〜1440。空欄で既定値の 30）。
  - サイトのタイムゾーン（[設定一覧](./settings.md#利用者が決める設定)）: 「Time zone」の一覧から選びます（`timeZone`）。Studio でプロジェクトを登録したときと公開するときに、まだ保存されていなければ、この PC のタイムゾーンを自動で保存します。ふつうは選び直す必要はありません。
  - メール（[受信一覧と通知](./notify.md#メール通知と自動返信任意)）: `mailService`・`smtpHost`・`smtpPort`・`smtpSecurity`・`smtpUser`・`notifyTo`・`mailFrom`・`autoreplySubject`・`autoreplyText`。パスワードはフォームの `smtpPassword`（空なら変更しない）と `removeSmtpPassword`（チェックで消す）で受け取り、`_sys/secrets.json` に保存します（`_sys/.gitignore` に `secrets.json` の行が無ければ加え、ファイルが無ければ作ります）。データソースはパスワードを返さず、設定済みかどうか（`{settings.smtpPasswordSet}`）だけを返します。`webhookUrl` のように画面に無い項目は、保存しても残します。
  - `POST /_sys/studio/settings/test-mail?project=<id>`（テストのメール）: 保存済みの設定で「Notify to」へテストのメールを送り、成功したら `?mail=sent`、失敗したらメールのサーバーが返した理由を `?error=` に付けて、303 で設定画面へ戻ります。
  - プロジェクト画面の「Protection」: プレビューのサーバーが記録した `protection.json`（プロジェクトの `_sys`）から、今日と累計の拒否件数（理由ごと）と、上限の 8 割を超えたエンティティを表示します。SSR 用データソース: `_sys/studio/protection.json?project=<id>`。
  - `/_sys/studio/*` のほかの機能と同じく、システムサーバー（Studio）でのみ有効で（それ以外では 404）、`Origin` が `Host` と異なる POST は 403 で拒否されます。
- **Publish**:
  - プロジェクトを SSH で自分のサーバーへ公開・更新する画面です（`studio/publish.html?project=<id>`。プロジェクト画面の「Publish」から開きます）。手順と Studio が行うことは[デプロイメント](./deployment.md#studio-から公開する)にまとめています。JavaScript を使わない SSR フォームで、公開中は画面が自動で再読み込みされて進み具合を表示します。
  - `POST /_sys/studio/publish?project=<id>`（公開の開始。フィールド: `host`・`port`・`user`・`password`・`privateKey`・`passphrase`・`domain`）: 入力を検証し、公開をバックグラウンドで始めて、`publish.html?project=<id>` へ 303 で戻ります。同じプロジェクトの公開が実行中なら、新しくは始めません。
  - `POST /_sys/studio/publish/forget?project=<id>`: 記録したサーバーの鍵の指紋を消します（サーバーを作り直したとき用）。
  - サイトのタイムゾーンがまだ保存されていなければ、公開の前に、この PC のタイムゾーンを `_sys/settings.json` に保存します（[デプロイメント](./deployment.md#studio-が行うこと)）。
  - SSR 用データソース: `_sys/studio/publish.json?project=<id>`。接続先（`{publish.target.host}` など）と、最後の公開の状態・記録（`{publish.job.status}`・`publish.job.log`）を返します。パスワードと秘密鍵は返しません。
  - 公開・更新のたびに、サーバーの `protection.json` を読み、拒否件数と上限に近いエンティティを `projects` レコードに保存して、Publish 画面に表示します（`{publish.protection...}`。記録が無いサーバーでは空）。
  - 接続先と鍵の指紋は Studio 自身の `projects` レコードに保存し、パスワードと貼り付けた秘密鍵は保存しません。Studio 専用の SSH 鍵は、利用者のホームの `.bracify/studio/id_ed25519` に作ります。
  - `/_sys/studio/*` のほかの機能と同じく、システムサーバー（Studio）でのみ有効で（それ以外では 404）、`Origin` が `Host` と異なる POST は 403 で拒否されます。
- **Export**:
  - プロジェクトを静的サイトとしてフォルダに書き出す画面です（`studio/export.html?project=<id>`。プロジェクト画面の「Export static site」から開きます）。手順と書き出されるものは[デプロイメント](./deployment.md#studio-から静的サイトとして書き出す)にまとめています。JavaScript を使わない SSR フォームです。
  - `POST /_sys/studio/export?project=<id>`（書き出し。フィールド: `dir` = 書き出し先のフォルダの絶対パス）: フォルダを検証し、[CLI ビルド](./deployment.md#cli-ビルド)と同じ処理で書き出して、`export.html?project=<id>` へ 303 で戻ります（成功時は `?exported=<ファイル数>`、失敗時は `?error=メッセージ`。書けたファイルと、書かなかったファイル・組み立てられなかったページの両方があるときは、`?exported=<ファイル数>&error=メッセージ` で両方を表示します）。書き出しが終わるまで応答を待ちます。
  - `POST /_sys/studio/export/choose?project=<id>`: Studio のデスクトップアプリでフォルダを選ぶダイアログを開き、選んだフォルダを書き出し先として保存して、`export.html?project=<id>` へ 303 で戻ります。デスクトップアプリ以外（ブラウザで開いた場合）では使えず、`?error=` を付けて戻ります。そのときは `dir` 欄にパスを入れてください。
  - SSR 用データソース: `_sys/studio/export.json?project=<id>`。書き出し先（`{export.dir}`）、静的では動かないものの一覧（`export.warnings`。各項目は `page`（ページのパス）と `kind`（`form`・`query`・`admin`・`today`））、書き出さない「.」で始まるものの一覧（`export.leftOut`。各項目は `name`（パス。フォルダは最後に `/`））、最後の書き出しの記録（`{export.last.at}`・`{export.last.files}`）を返します。
  - 書き出し先と、前回書き出したファイルの一覧（ファイルごとの中身のハッシュ付き）は、Studio 自身の `projects` レコード（`exportDir`・`exportFiles`）に保存します。
  - `/_sys/studio/*` のほかの機能と同じく、システムサーバー（Studio）でのみ有効で（それ以外では 404）、`Origin` が `Host` と異なる POST は 403 で拒否されます。

## 3. プレビューの自動更新

Studio で起動したプレビューをブラウザで開いておくと、保存するだけで表示が新しくなります。再読み込み（F5）を押す必要はなく、設定も要りません。

更新されるのは、次のものを変えたときです。

- ページ（HTML）と部品（`_parts/`）
- CSS・JavaScript・画像
- データのファイル（`_sys/data/*.json`）
- Studio のデータ管理の画面での登録・更新・削除

動きは次のとおりです。

- **CSS だけを変えたとき**: ページを読み込み直さずに、見た目だけを変えます。入力中の内容は残ります。ただし、サイト内の CSS を `@import` で読むページと、サイト内のページを `<iframe>` で表示するページは、読み込み直します。
- **フォームに入力中のとき**: 入力した内容が消えないように、自動では読み込み直しません。画面の右下に「ファイルが変更されました。」と出るので、よいときに「更新する」を押してください。更新すると、入力した内容は消えます。入力エラーが出ている画面でも同じです。
- **続けて保存したとき**: 1 回にまとめて更新します。
- **複数のタブ**: 開いているタブがそれぞれ更新されます。裏に隠れているタブは、表示したときに更新されます。
- **プレビューを止めて、もう一度起動したとき**: 開いているページは、つながり直したときに 1 回更新されます。

公開したサイトや、書き出したファイルには、この仕組みは入りません。

### 自動で更新されないとき

次のときは、手で再読み込みしてください。

- **プレビューのフォームから送ったデータ**: 送ったあとの画面には出ますが、ほかのタブは更新されません。
- **フォームなどで受け付けたデータがあるとき**: 同じデータのファイル（`_sys/data/*.json`）を直して保存しても、表示が変わらないことがあります。どちらのデータを使うかを、Studio で選んでください（[データのファイル](./data-api.md#データのファイル_sysdatajson)）。
- **フォルダごと移動したり、フォルダの名前を変えたりしたとき**: 中のファイルの変更が伝わらないことがあります。再読み込みしても古いままなら、プレビューを止めて、もう一度起動してください。
- **ほかの画面の中に埋め込んで開いたとき**: エディタの中のブラウザなど、プレビューが別のページの枠（`<iframe>`）の中に表示されているときは、自動で更新されません。ブラウザのタブで直接開いてください。
- **ページに厳しい CSP（読み込めるものの制限）を書いているとき**: 同じサイトのスクリプトと通信を許していないページは、自動で更新されません。
- **外部のデータベースのデータ**: Studio で変えても、自動では更新されません。
- **フォルダのファイルを直接開いたとき（`file://`）**: [ローカル開発モード](./local-mode.md#保存したときの更新)では自動で更新されません。

ページを読み込み直すと、開いていたメニューやダイアログなど、画面の途中の状態は元に戻ります。

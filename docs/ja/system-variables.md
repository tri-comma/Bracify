# システム予約変数とシステムプロパティ

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/system-variables.md)

## システム予約変数 (`_sys`)

アプリケーション全体のコンテキストや、ブラウザのリクエスト情報を取得するために `_sys` という予約変数が用意されています。

| 変数名 | 説明 | 記述例 |
| :--- | :--- | :--- |
| `_sys.query` | GETクエリパラメータ。URLの `?id=123` などの値を取得します。 | `{_sys.query.id}` |
| `_sys.errors` | 直前に拒否されたフォームの送信の、項目ごとの検証エラー。戻った最初の表示でだけ使え、エラーが無いときは空です（[入力エラーの表示](./data-api.md#入力エラーの表示フォームに戻る入力内容を残す)。サーバー（SSR）のみ）。 | `<p data-t-if="_sys.errors.email">{_sys.errors.email}</p>` |
| `_sys.form` | 確認ページで表示する、送られた入力内容。`data-t-confirm` に書いたページでだけ使え、ほかのページでは空です（[確認画面](./data-api.md#確認画面)。サーバー（SSR）のみ）。 | `<dd>{_sys.form.name}</dd>` |
| `_sys.formLabel` | `_sys.form` の選択肢（`<select>`・ラジオボタン・チェックボックス）を、画面に見えていた文で表したもの。選択肢でない項目は `_sys.form` と同じです（[確認画面](./data-api.md#確認画面)。サーバー（SSR）のみ）。 | `<dd>{_sys.formLabel.pref}</dd>` |
| `_sys.user.role` | ログイン状態。管理者は `admin`、[会員](./members.md)は `user`、ログインしていなければ空です（[管理者ログイン](./auth.md#ログイン状態を使う_sysuserrole)。サーバー（SSR）のみ）。 | `<a data-t-if="_sys.user.role=admin" href="/admin/">` |
| `_sys.user.id`・`_sys.user.name`・`_sys.user.email` | ログインしている会員の ID・名前・メールアドレス。管理者と、ログインしていない人では空です（[ログイン中の人を使う](./members.md#ログイン中の人を使う_sysuser)。サーバー（SSR）のみ）。 | `<p data-t-if="_sys.user.name">{_sys.user.name} さん</p>` |
| `_sys.today` | 今日の日付（`2026-12-11` の形。[現在の日時](#現在の日時)）。 | `?date:gte={_sys.today}` |
| `_sys.now` | 今の日時（`2026-12-11T00:30:00.000Z` の形。[現在の日時](#現在の日時)）。 | `{_sys.now \| date: 'yyyy/mm/dd HH:MM'}` |

### 現在の日時

`{_sys.today}` は今日の日付、`{_sys.now}` は今の日時です。本文・属性・`data-t-if`・`data-t-source` など、プレースホルダーが使えるすべての場所で使えます。

```html
<p>{_sys.today | date: 'yyyy年mm月dd日'} の予定</p>

<!-- 今日以降のイベント -->
<link data-t-source="events" href="_sys/data/events.json?date:gte={_sys.today}&_sort=date">

<!-- 12 月 24 日から表示する -->
<p data-t-if="_sys.today:gte=2026-12-24">年末年始のお知らせ</p>
```

- **タイムゾーン**: `_sys.today` は、[サイトのタイムゾーン](./settings.md#利用者が決める設定)の日付です。サーバーのある国や、見ている人の国には左右されません。`_sys.now` は世界標準時（UTC）の日時なので、画面に出すときは [`date` パイプ](./pipes.md#date)を使います。
- **公開日で出し分ける**: 空の公開日に注意が要ります。[日付の条件](./data-api.md#日付の条件)の例を使ってください。
- **変わるとき**: ページを開いたとき、別のページへ移ったとき、再読み込みしたときに新しくなります。1 つのページの中では同じ値です。開いたままのページは、日付が変わってもそのままです。
- **偽れません**: URL に `?today=...` などを付けても、`_sys.today`・`_sys.now` は変わりません。
- **フォームに入れるとき**: `<input type="hidden" name="date" value="{_sys.today}">` の値は、送る人が書き換えられます。確かな日時が要るときは、自動で付く [`_created_at`](./data-api.md#作成日時と更新日時) を使ってください。`<input type="date" min="{_sys.today}">` もブラウザの中だけの確認で、サーバーは確かめません。
- **静的サイト**: 静的サイトとして書き出したページでは、書き出したときの日時のまま変わりません（[静的では動かないもの](./deployment.md#静的では動かないもの)）。

### 短縮記法 `{?xxx}`

`{?xxx}` は `{_sys.query.xxx}` の短縮形で、`data-t-source` の `href` に限らず、本文テキスト・属性値・`data-t-if`・`data-t-include` など、プレースホルダーが使えるすべての場所で利用できます。パイプや四則演算も同様に使えます。

```html
<!-- URLが ?q=bracify の場合 -->
<p>「{?q}」の検索結果</p>                 <!-- 「bracify」の検索結果 -->
<p>{?q | uppercase}</p>                    <!-- BRACIFY -->
<a href="books.html?q={?q | default: ''}&_sort=title">タイトル順</a>
```

- パラメータが無い場合は空文字になります。
- **URL エンコードについて**: `data-t-source` の `href` のクエリ部分に埋め込んだ値は自動的に URL エンコードされますが、通常の属性（`<a href>` など）では HTML エスケープのみで URL エンコードはされません。`&` や `=` を含みうる値をリンクのクエリに入れると、別のパラメータとして解釈される場合があります。
- 値を指定しない `{?}`（自動バインド）は `data-t-source` の `href` 内でのみ使用できます（[下記参照](#data-t-source-での利用動的パラメータバインド)）。

### `data-t-source` での利用（動的パラメータ・バインド）

`data-t-source` の `href` 属性内では、プレースホルダー `{ }` を利用してクエリパラメータを動的に埋め込むことができます。さらに、URLパラメータ専用の短縮記法 `{?}` が利用可能です。

| 記法 | 意味 | 記述例 |
| :--- | :--- | :--- |
| `{_sys.query.xxx}` | 指定した項目を埋め込む（標準形式） | `?id={_sys.query.id}` |
| `{?}` | **自動バインド**。左側のキー名と同じ名前の値をURLから取得 | `?title={?}` |
| `{?xxx}` | **短縮形式**。`_sys.query.xxx` と同等 | `?title={?q}` |

### データソースでの記述例

```html
<!-- URLが ?title=Web&_limit=10 の場合 -->

<!-- 1. 自動バインド記法：キー名がURLパラメータ名と一致する場合に最適 -->
<link data-t-source="articles" href="/_sys/data/articles.json?title={?}&_limit={?}&_sort=_created_at">

<!-- 2. 短縮記法：URLパラメータ名（例: q）とAPIのキー名（例: title）が異なる場合 -->
<link data-t-source="search" href="/_sys/data/articles.json?title={?q}">

<!-- 3. 標準形式：より明示的に記述する場合 -->
<link data-t-source="items" href="/_sys/data/items.json?category={_sys.query.cat}">
```

## データの詳細情報（システムプロパティ）

データそのものに含まれる値（タイトルやIDなど）以外に、データの「件数」や「状態」を知りたい場合があります。
`Bracify` では、データ名の後ろにアンダースコア `_` で始まる名前をつけることで、これらの特別な情報を取得できます。

| プロパティ名 | 説明 | 記述例 |
| :--- | :--- | :--- |
| `_length` | リスト（配列）に含まれるデータの件数、または文字の長さを表示します。 | `{articles._length}件の記事` |
| `_total` | `_limit` / `_offset` を適用する前の、条件に一致した全件数です。ページネーションの総件数や「次へ」の判定に使います（`_limit` が無ければ `_length` と同じ）。レコードの項目ではなく `_length` と同じメタプロパティで、`_limit=1` の単一オブジェクト展開でも使えます。 | `{articles._length} / {articles._total}件` |
| `_mine` | そのレコードを、ログイン中の会員が登録したかどうか（`true` か `false`）です。[作成者を記録するデータ](./members.md#自分が登録したものだけを直す消す見る)だけで使えます。 | `<a data-t-if="posts._mine" href="/post-edit.html?id={posts.id}">直す</a>` |

`_created_at`・`_updated_at` も `_` で始まりますが、こちらはレコードごとに保存される項目です（[作成日時と更新日時](./data-api.md#作成日時と更新日時)）。

### 制御パラメータ (ソート・ページネーション)

データの取得件数制御や並び替えには、アンダースコア `_` で始まる予約パラメータを使用します。これにより、通常のデータ項目（例: `limit` という名前のカラム）との衝突を防ぎます。

| パラメータ | 説明 | 記述例 |
| :--- | :--- | :--- |
| `_limit` | 取得する最大件数 | `?_limit=20` |
| `_offset` | 読み飛ばす件数（ページネーション用） | `?_offset=20` (21件目から取得) |
| `_sort` | ソート対象のキー項目名。作成日時の順に並べるときは `_created_at` を使います（[作成日時と更新日時](./data-api.md#作成日時と更新日時)）。日時の無いレコードは最後に並びます。並び方は[下の説明](#制御パラメータ-ソートページネーション)を見てください | `?_sort=_created_at` |
| `_order` | 並び順 (`asc`: 昇順, `desc`: 降順) | `?_order=desc` (省略時は `asc`) |
| `_q` | 検索する言葉。その言葉を含むレコードだけになります（[キーワード検索](./data-api.md#キーワード検索_q_q_in)） | `?_q={?q}` |
| `_q_in` | `_q` で調べる項目（カンマ区切り） | `?_q={?q}&_q_in=title,body` |
| `_fields` | 取得する項目をカンマ区切りで絞ります。`id` は常に含まれ、存在しない項目名は無視されます。リレーション（`{book.author.name}`・`{author.books._length}`）に使う `author_id` のようなキーも、書いたとおりにしか残らないため明示してください。ページに埋め込まれる項目（`window.__BRACIFY_DATA__`）も絞られるので、表示しない項目をレスポンスに含めたくない場合にも使えます。 | `?_fields=id,title,price` |
| `_mine` | `true` で、ログイン中の会員が登録したものだけになります（[作成者を記録するデータ](./members.md#自分が登録したものだけを直す消す見る)だけ。ほかの値では 0 件） | `?_mine=true` |

`_limit` の上限は、Studio のプロジェクトの[設定画面](./settings.md)の「一度に取得する件数の上限（_limit）」で変更できます（SSR だけの設定です）。環境変数 `BRACIFY_MAX_LIMIT` が設定されていれば、そちらが優先されます。既定では 1000 に設定されています。それを超える `_limit`（`?_limit={?_limit}` のようにユーザー入力を渡している場合など）は上限値に切り詰められます。上限が 1 なら、それより大きい `_limit` は 1 になり、単一オブジェクトとして展開されます。数値でない・負の `_limit`（`-1` や `abc`）も上限値になります。正の整数で上限を変更でき、`0` で上限を無効にできます（値は 0 以上の整数だけを受け付けます。環境変数の値が不正なときは、その値は使われず、ログに警告が出ます）。`_limit` を指定しない取得には適用されません。

> **破壊的変更**: 上限が既定で有効になったため、1000 を超える `_limit` を指定しているページは 1000 件に切り詰められます。必要な場合は Studio の設定画面（または `BRACIFY_MAX_LIMIT`）で引き上げてください。

**`_sort` の並び方**

- 値の無いレコード、数値、文字の順に並びます（`desc` では逆）。英字の大文字と小文字は区別し、大文字が先です（`Apple`・`Cherry`・`banana`）。空のまま保存した項目（数値の項目を除く）は文字として扱い、数値の後、ほかの文字の前に並びます。数字だけの `id` も文字として並べるので、`1`・`10`・`2` の順です。
- `_sort` を書かないとき、サーバーは `id` の文字の順、ローカルモードはファイルに書いた順に並べます。同じ値のレコードどうしも、サーバーでは `id` の順、ローカルモードではファイルの順です。`_limit` を付けた一覧では、出るレコードも変わることがあります。
- どちらでも同じ並びにするには、レコードごとに値が違う項目で `_sort` を書きます（`_sort=id` など）。
- [パスワードの項目](./data-api.md#パスワードの項目)では並べ替えられません（管理者だけが見られるページを除く。`_sort` を書かないときの順になります）。
- データのファイルのレコードには `id` を書いてください。書いていないレコードには、サーバーがファイルを取り込むたびに新しい `id` を付けるので、並びもそのたびに変わります。
- `_created_at`・`_updated_at` は別の規則です（[作成日時と更新日時](./data-api.md#作成日時と更新日時)）。日時の無いレコードはいつも最後で、同じ日時のレコードは保存した順（`desc` では逆）です。
- [外部のフィード](./attributes.md#外部のフィードrss--atom)では、英字の大文字と小文字を区別しません。

### 制御パラメータの使用例

```html
<!-- URLパラメータを利用した検索/ソートの例 -->
<link data-t-source="articles" href="/_sys/data/articles.json?_q={_sys.query.q}&_q_in=title&_sort={_sys.query._sort}&_order={_sys.query._order}&_limit={_sys.query._limit}">

<!-- カテゴリ固定、ページのみパラメータで指定 -->
<link data-t-source="techArticles" href="/_sys/data/articles.json?category=Tech&_limit=10&_offset={_sys.query._offset}">

<!-- 総件数と「次へ」の判定は _total で行う（件数のために全件を読み込む別ソースは不要） -->
<p>{techArticles._length} / {techArticles._total}件</p>
<a data-t-if="techArticles._total:gt={_sys.query._offset + 10}" href="?_offset={_sys.query._offset + 10}">次へ</a>
```

### ローカルディレクトリ構成例

```text
project/
├── index.html
├── _sys/
│   └── data/
│       ├── article.json
│       ├── user.json
│       └── product.json
└── parts/
    ├── header.html
    └── footer.html
```

**JSONファイル例** (`_sys/data/article.json`):

```json
[
  {
    "id": 1,
    "title": "記事タイトル1",
    "summary": "記事の概要...",
    "published_at": "2025-12-01T10:00:00Z"
  },
  {
    "id": 2,
    "title": "記事タイトル2",
    "summary": "記事の概要...",
    "published_at": "2025-12-05T15:30:00Z"
  }
]
```

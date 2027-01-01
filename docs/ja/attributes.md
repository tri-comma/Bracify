# カスタム属性リファレンス

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/attributes.md)

## カスタム属性

### `data-t-include`

外部のHTMLファイルを読み込み、要素の内容として展開します。この属性には、**スニペット挿入** と **レイアウト適用** の2つの動作モードがあります。

いずれのモードでも、**`data-t-include` を記述したタグ自体は削除されず、その子要素（innerHTML）が展開結果によって置換されます。**

---

#### モード1：スニペット挿入 (Snippet Include)

ヘッダーやフッターなど、共通の部品を現在の場所に差し込みます。

- **動作**: 指定したファイルの内容を、タグの内部にそのまま展開します。
- **例**:

  ```html
  <header data-t-include="_parts/header.html"></header>
  ```

  ↓ `_parts/header.html` の中身が展開されます。

---

#### モード2：レイアウト適用 (Layout & content)

共通の「枠組み（レイアウト）」を読み込み、その中の特定の領域を自分自身のコンテンツで埋めます。

- **動作**:
  1. `data-t-include` で指定したテンプレートファイルを読み込みます。
  2. テンプレート内の `data-t-content` 要素と、自分自身の中にある `data-t-content` 要素をマッチングさせます。
  3. テンプレート側の指定された場所に、ページ側のコンテンツを流し込みます。
- **マッチングルール**: `data-t-content` 属性の値（名前）が一致する要素同士が置換対象になります。名前がない場合はデフォルトのスロットとして扱われます。

- **例**:
  **テンプレート (`_parts/layout.html`)**:

  ```html
  <div class="container">
      <h1 data-t-content="page-title">デフォルトタイトル</h1>
      <main data-t-content="main-body"></main>
  </div>
  ```

  **利用ページ (`index.html`)**:

  ```html
  <body data-t-include="_parts/layout.html">
      <span data-t-content="page-title">マイプロフィール</span>
      <div data-t-content="main-body">
          <p>ここにプロフィール本文が入ります。</p>
      </div>
  </body>
  ```

  ↓ **実行結果**:

  ```html
  <body>
      <div class="container">
          <h1 data-t-content="page-title">マイプロフィール</h1>
          <main data-t-content="main-body">
              <div data-t-content="main-body">
                  <p>ここにプロフィール本文が入ります。</p>
              </div>
          </main>
      </div>
  </body>
  ```

- **注意点**: 開発サーバー使用時はサーバー側で、ブラウザでの直接閲覧（`file://`）時は File System Access API によって結合されます。

---

#### 動的なインクルード（プレースホルダーによるパス指定）

インクルードするパスにはプレースホルダー `{ }` を使用でき、URL パラメータなどで読み込むファイルを切り替えられます。

```html
<!-- ?p=_parts/help.html の場合、_parts/help.html を展開 -->
<div data-t-include="{?p}"></div>
```

- 値が空（パラメータ未指定など）の場合や、下記の制限で読み込みが拒否された場合（循環参照・ネストの上限・1 回の描画あたりの上限を超えた場合も同様）は何も展開されず、要素の元の内容がそのまま残ります。
- **パスの制限**: 展開後のパスはプロジェクト内に限られます。`..` を含むもの、`_sys` ディレクトリを含むもの、`:` を含むもの（`C:`・`http:` 等）、`\` で始まるものは読み込まれません（SSR・CSR 共通）。`{ }` の値で決まる名前では、「.」で始まるもの（`.env` など）と、直下の `mock-data.json` も読み込まれません。存在しないファイルを指定した場合も展開されません。
- **セキュリティ上の注意**: URL パラメータをそのままパスにすると、閲覧者はプロジェクト内の任意の HTML（`_parts/` 内の部品を含む）を差し込めます。切り替え先が決まっている場合は、`data-t-if` で候補ごとに固定パスの include を出し分ける方法を推奨します。

  ```html
  <div data-t-if="_sys.query.tab=help" data-t-include="_parts/help.html"></div>
  <div data-t-if="_sys.query.tab=faq" data-t-include="_parts/faq.html"></div>
  ```

### `data-t-source`

HTMLに出力するデータを取得し、そのデータに名前をつけます。

- **指定方法**: `href` 属性にデータ取得URLを指定し、任意の名前をつけます。
- **データ取得URLの仕様**:
  - **推奨フォーマット**: `_sys/data/{データ定義名}.json` （相対パス）
    - ローカルプレビュー（`file://`）でも動作するため、先頭の `/` を省略するこの形式を推奨します。
  - **許可されるフォーマット**: `/_sys/data/{データ定義名}.json` （絶対パス風）
    - CSR（ブラウザ）では自動的に先頭の `/` が無視され、相対パスとして扱われます。
- **データ定義名の制約**: 使用できる文字は **英数字、アンダースコア `_`、ハイフン `-` のみ** です。
  - `..` や `/` を含むパス指定（ディレクトリトラバーサル）は**禁止**されており、読み込まれません。
- **外部のフィード**: `https://` で始まる RSS / Atom の URL も書けます（[外部のフィード](#外部のフィードrss--atom)）。
- **制約**: `<link>` タグでのみ指定可能です。
- **書く場所**: データを使う場所より前に書いてください。ふつうは `<head>` の中の、`<title>` より前に書きます。サーバーと静的サイトは、ページを上から順に組み立てます。後ろに書くと、タイトルの `{article.title}` などが文字のまま残ることや、`data-t-list` の一覧や `data-t-if` の要素が消えることがあります。ただし、ほかのデータを条件に使うデータソース（`id={book.author_id}` など）は、`<head>` に書くとローカルモードでは空になるので、`<body>` の、使う場所より前に書いてください。
- **例**:

    ```html
    <!-- OK (推奨): 相対パス -->
    <link data-t-source="articles" href="_sys/data/article.json">

    <!-- OK: 先頭スラッシュあり（内部で相対パスとして扱われます） -->
    <link data-t-source="users" href="/_sys/data/user.json?status=active">

    <!-- NG: 親ディレクトリ参照などは禁止されています -->
    <link data-t-source="invalid" href="_sys/data/../../conf.json">
    ```

#### データが無いときに 404 にする（`data-t-required`）

`data-t-source` に `data-t-required` を書くと、条件に合うデータが 1 件も無いときに、ページを見つからない扱いにします（404 で [`404.html`](./project-structure.md#エラーページ404html500html) を返します）。削除した商品や記事のページが、検索エンジンに空のページとして残りません。値は書きません。

```html
<!-- book.html: id に合う本が無ければ 404 -->
<link data-t-source="book" href="_sys/data/books.json?id={?id}&_limit=1" data-t-required>
```

- **複数のデータソース**: どれか 1 つでもデータが無ければ 404 です。関連記事のように、無くてもよいデータには書かないでください。
- **0 件でも表示したいページ**: 検索ページや一覧などには書かないでください。
- **件数の数え方**: `_limit`・`_offset` を当てる前の件数で決めます。ページ送りで最後を過ぎても 404 にはなりません。
- **条件の値が空のとき**: `id` が空なら 404 です。`id` 以外の条件は、値が空だと条件が無いものとして扱うので、404 になりません。
- **1 件だけのデータ**: [1 件だけのデータ](./data-api.md#1-件だけのデータサイトの設定など)は、`id` にかかわらず 404 になりません。
- **データを読めないとき**: データベースの障害、壊れたデータのファイル、`_sys/data/` で始まらないなど、`href` の形の間違いで読めないときは、404 ではなく 500 です。同じページのほかのデータソースを読めなかったために、このデータが見つからないときも同じです。一時的な障害で、正しいページが検索結果から消えないようにするためです。データのファイルが壊れていても、前に取り込んだデータがあれば、それを使います。`href` のデータの名前（`books` など）を間違えたときは、データが無いときと同じ 404 です。正しい `id` でも 404 になるときは、名前を確かめてください。
- **効かないもの**: `data-t-if` で消えた要素のデータソースと、[外部のフィード](#外部のフィードrss--atom)には効きません。
- **削除のフォーム**: 詳細ページに置くときは、[`data-t-redirect`](#data-t-redirect) で一覧などへ移してください。書かないと、消したデータのページに戻って 404 になります。
- **ローカルモードと静的サイト**: 動きが一部違います。[見つからないページとデータ](./local-mode.md#見つからないページとデータ)と[静的では動かないもの](./deployment.md#静的では動かないもの)を参照してください。

#### 外部のフィード（RSS / Atom）

YouTube のチャンネル、note・ブログ、ポッドキャストなど、ほかのサービスが公開している RSS（2.0・1.0）/ Atom のフィードを、`href` に URL で書くと、その項目をレコードの一覧として使えます。アカウントや API キーは要りません。

```html
<link data-t-source="videos" href="https://www.youtube.com/feeds/videos.xml?channel_id=UCxxxx&_limit=6">

<ul>
  <li data-t-list="videos">
    <a href="{videos.link}"><img src="{videos.image}" alt=""> {videos.title}</a>
    <time>{videos.published}</time>
  </li>
</ul>
```

- **書き方**: `href` に `https://`（または `http://`）で始まるフィードの URL を書きます。URL はそのまま書き、`{ }` のプレースホルダーは使えません（使った場合、そのソースは空の一覧になり、ログに警告が出ます）。
- **条件**: `_` で始まるパラメータ（`_sort`・`_order`・`_limit`・`_offset`・`_fields`・`_q`・`_q_in`）は Bracify の条件として使い、フィードを取りに行く URL からは取り除きます。それ以外のパラメータ（上の `channel_id` など）は、フィードの URL の一部としてそのまま送ります。項目の値での絞り込みはできませんが、`_q=お知らせ&_q_in=title` のように、決まった言葉を含むものだけを出せます（[キーワード検索](./data-api.md#キーワード検索_q_q_in)。訪問者が入力した言葉は使えません）。`{ソース名._total}` と、`_limit=1` で 1 件のデータになることは、ほかのデータと同じです。
- **並び順**: `_sort` が無いときは、フィードに書かれた順（多くのフィードは新しい順）です。`_sort` では、英字の大文字と小文字を区別しません。
- **項目**: フィードの種類にかかわらず、次の名前の項目を持つレコードになります。無い項目は空です。

  | 項目 | 内容 | RSS 2.0・1.0 | Atom |
  |---|---|---|---|
  | `id` | 項目の ID | `guid`、無ければ `link`、無ければ `item-<何番目か>` | `id`、無ければ `link`、無ければ `item-<何番目か>` |
  | `title` | 題名（文字） | `title` | `title`（`type="html"`・`"xhtml"` のときは HTML のタグを取り除きます） |
  | `link` | 項目のページの URL | `link` | `link`（`rel="alternate"`、無ければ最初の `link`）の `href` |
  | `published` | 公開日時（ISO 8601、UTC。例: `2026-01-05T09:00:00.000Z`） | `pubDate`、無ければ `dc:date` | `published`、無ければ `updated` |
  | `updated` | 更新日時（ISO 8601、UTC） | `dc:date`、無ければ `pubDate` | `updated`、無ければ `published` |
  | `summary` | 概要（HTML のタグを取り除いた文字。1000 文字まで） | `description`、無ければ `content:encoded`、無ければ `media:description` | `summary`、無ければ `content`、無ければ `media:description`（YouTube） |
  | `image` | 画像の URL | 下記 | 下記 |
  | `author` | 作者の名前 | `dc:creator`、無ければ `author` | `author` の `name` |

  `image` は、`media:thumbnail`（`media:group` の中も含む）→ 画像の `media:content` → 画像の `enclosure` → `itunes:image` → 概要・本文の最初の `<img>` の順に探します。概要と本文は、それぞれ先頭の約 6 万 5 千文字の中だけを探します（`http://`・`https://` でない画像が、1 つの項目の概要と本文の合計で 50 個になったときも、そこでやめます）。URL の項目（`link`・`image`）は `http://` か `https://` のものだけを使います。`id` は `tag:`・`urn:` などで始まることもあるのでそのまま使いますが、`javascript:`・`vbscript:`・`data:` で始まるものは `item-<何番目か>` に置き換えます（`<a href="{ソース名.id}">` と書いても、スクリプトが動かないため）。項目は、フィードの直下（RSS 2.0 は `channel` の直下）にあるものだけを読み、項目の中に入れ子になった項目は読みません。
- **取得する場所**: サーバー（SSR）と静的なビルド（[CLI ビルド](./deployment.md#cli-ビルド)・Studio の書き出し）が取りに行き、ページに埋め込みます。ブラウザが他のサイトのフィードを直接取りに行くことはありません（ほとんどのサービスが許していないため）。ページの切り替えのあとなど、ブラウザ（CSR）がデータを取り直すときは、サーバーの `/_sys/feeds.json?href=<href の値>` から、サーバーが取得した内容を受け取ります。
- **キャッシュ**: 取得した内容は、[設定一覧](./settings.md)の「フィードを取り直す間隔（分）」（既定 30 分）の間、取り直さずに使います。過ぎたあとのリクエストでは、手元の内容でページを返し、裏で取り直します。手元に内容が無いときだけ、取得を待ちます（転送を含めて、取得全体で最大 10 秒）。キャッシュは `data.db` と同じフォルダの `feeds` フォルダに保存し、サーバーを再起動しても残ります。プロジェクトの `_sys` に保存するときは、Git に入らないよう `_sys/.gitignore` へ `feeds/` の行を加えます（ファイルが無ければ作ります。ほかの行は変えません）。
- **取得できないとき**: 前回取得できた内容を使います。それも無ければ空の一覧にします。ページはエラーになりません。ログに理由が出ます。一度も取得できていないフィードは、キャッシュの時間を待たずに、1 分たってからのリクエストで取り直します（取得できるまで 1 分ごと）。
- **ローカルモード**（`file://`）: フィードは取得できず、空の一覧になります（ブラウザのコンソールに警告が出ます）。表示はサーバーのプレビュー（Studio）で確かめてください。
- **安全のための制限**: [セキュリティ](./security.md)の「外部のフィードの取得」を参照してください。

### データの表示（ユニバーサル・プレースホルダー）

HTMLのテキスト中や属性値に `{データソース名.項目名}` と記述することで、データを表示できます。

- **基本例**:
  データソースとそのプロパティ（項目名）を指定して表示します。

  ```html
  <link data-t-source="article" href="/_sys/data/articles.json?id={?id}">
  <h1>{article.title}</h1>
  <p>{article.body}</p>
  ```

- **ネストされたデータの表示**:
  ドット記法 `.` を使用することで、オブジェクト内のネストされたプロパティにアクセスできます。データの階層が深くても、同様に記述可能です。

  ```json
   {
    "user": {
      "name": "山田太郎",
      "address": {
        "city": "渋谷区"
      }
    }
  }
  ```

  ```html
  <p>ユーザー名: {user.name}</p>
  <p>都市名: {user.address.city}</p>
  ```

- **続けて並べる**:
  `{user.last}{user.first}` のように、間を空けずに並べても、それぞれの値を表示します。属性の値の中でも同じです。

- **データの自動リレーション（関連データの参照）**:
  `data-t-source` で複数のデータを読み込んでいる場合、外部キーを持つデータから関連データへドット記法のまま辿れます。`article.category` のように、オブジェクトに `category` というプロパティがなく `category_id`（または `categoryId`）がある場合、Bracify は `categories`（`category` の複数形）という名前のデータソースから `id` が一致するレコードを自動的に探して解決します。追加の属性や記述は不要です。

  ```html
  <link data-t-source="articles" href="/_sys/data/articles.json">
  <link data-t-source="categories" href="/_sys/data/categories.json">

  <!-- articles: [{ "id": 1, "title": "Hello", "category_id": 2 }] -->
  <!-- categories: [{ "id": 2, "name": "Tech" }] -->
  <ul>
    <li data-t-list="articles">{articles.title} ({articles.category.name})</li>
  </ul>
  ```

  逆向き（ある著者の本の一覧）と、同じデータの中の親子も、同じように書けます。

  ```html
  <link data-t-source="authors" href="_sys/data/authors.json">
  <link data-t-source="books" href="_sys/data/books.json">
  <link data-t-source="categories" href="_sys/data/categories.json">

  <!-- authors: [{ "id": 1, "name": "森" }] -->
  <!-- books: [{ "id": 1, "title": "灯台", "author_id": 1 }] -->
  <div data-t-list="authors">
    <h2>{authors.name} ({authors.books._length} 冊)</h2>
    <ul>
      <li data-t-list="authors.books">{authors.books.title}</li>
    </ul>
  </div>

  <!-- categories: [{ "id": 1, "name": "本" }, { "id": 2, "name": "小説", "parent_id": 1 }] -->
  <ul>
    <li data-t-list="categories">{categories.name} (親: {categories.parent.name}、子: {categories.children._length} 件)</li>
  </ul>
  ```

  | 書き方 | 表すもの |
  | :--- | :--- |
  | `books.author` | その本の `author_id` と、`id` が同じ著者 |
  | `authors.books` | その著者の `id` と、`author_id` が同じ本の一覧（無ければ空の一覧で、`_length` は `0`） |
  | `categories.parent` | その `parent_id` と、`id` が同じ 1 件（同じデータの中） |
  | `categories.children` | その `id` と、`parent_id` が同じものの一覧（同じデータの中） |

  **名前の決まり**: 名前を合わせて、条件なしで読み込めば動きます（`author_id` なら `<link data-t-source="authors" href="_sys/data/authors.json">`）。

  - `author_id` の `author` から、`authors`（`s`）→ `es` → （`y` で終わる場合）`ies` → `author` そのまま、の順にデータソースの名前を探し、最初に存在したものを使用します。そこに該当レコードがなくても、次の候補は探しません。逆向きは、この逆です。
  - 外部キーの名前は `author_id` か `authorId` です。`id` とは文字列として比較します。空の値と、複数選択で保存した配列は、逆向きと親子では結び付きません。
  - オブジェクトに実際の `category` プロパティがある場合は、そちらが常に優先されます。

  **使うときの注意**

  - **数えるのは読み込んだデータだけです**: `books` のデータソースに条件や `_limit` があれば、`{authors.books._length}` もその中の件数です。`_fields` を書くときは `author_id` も入れます。件数だけを出すときも、読み込んだレコードは[ページのソースに入ります](./security.md)。
  - 一覧は `{authors.books}` と書いても表示されません。`_length` か `data-t-list` を使ってください。
  - `authors.books` や `categories.parent` は、行の名前から書きます。`data-t-scope="author"` の中でも `{author.books._length}` です（`{books._length}` は `books` 全体の件数）。
  - `article.category.section.name` のように連鎖して辿ることも、`data-t-scope="article.category"` や `data-t-if="article.category"` に関連レコード全体を使うこともできます。`{ }`、`data-t-if`、`data-t-list`、`data-t-scope`、属性バインディングのいずれでも、SSR・CSR で同じ動作をします。
  - フォームの自動バインディング（`name` 属性による値の自動入力）は関連を辿りません。外部キーのフィールド（例: `name="category_id"`）を使用してください。
  - **何も表示されないとき**: 関連先のデータを、使う場所より前に読み込んでいるか確かめてください。本はあるのに `author_id` の項目を持つ本が 1 件も無いときも、`0` ではなく空になります（`children` も、`parent_id` の項目が 1 件も無ければ同じです）。理由は、サーバーのログ（Studio ではメニューの「ヘルプ」→「ログを表示」）、書き出しの警告、ローカルモードではブラウザのコンソールに出ます。

  **別の名前で読み込むとき・外部キーが 2 つあるとき**

  - 合う名前のデータソースが無ければ、`href` のデータ名（`_sys/data/books.json` なら `books`）で探します。このとき使うのは、絞り込んでいないもの（条件が無いか、`_sort`・`_order` だけのもの）だけです。1 件だけを読み込む `book.html` で `{book.author.books._length}` を使うには、`books` も条件なしで読み込みます。下書きなど見せたくないレコードがあるときは、条件を付けたまま `books` という名前で読み込みます（`books.json?status=published`）。
  - `parent` と `children` は、`id`・`_limit`・`_offset` を付けたデータソースの中は探しません。`children` という名前のデータがあるページでは、`categories.children` はそのデータを指します。
  - 行の側は、どんな名前や条件でもかまいません（`countryFilter` という名前で著者を読み込んでいれば `{countryFilter.books._length}`）。絞り込んだ本を使うには、そのデータソースの名前で書きます（`{authors.newBooks._length}`）。
  - 外部キーが `author_id` と `editor_id` の 2 つなら、`<link data-t-source="editors" href="_sys/data/authors.json">` も書きます。`{books.editor.name}` と `{editors.books._length}` は `editor_id` を使います（`editor_id` の項目を持つ本が 1 件も無い間は、`editors.books` は `author_id` を使います）。同じデータを指す `manager_id` なども、`managers` という名前で読み込みます。

- **数値の計算（四則演算）**:
  プレースホルダー `{ }` 内で四則演算（`+`, `-`, `*`, `/`, `%`）と括弧 `()` を使用し、JavaScript を書かずに数値の算出ができます。データ値・数値リテラルを組み合わせて計算でき、結果を後続のパイプ（`|`）にも渡せます。

  ```html
  <!-- 変数の加算（ページネーションの次オフセット） -->
  <a href="?_offset={_sys.query._offset + 10}">Next</a>

  <!-- 乗算とパイプの併用（消費税・合計表示） -->
  <span>Total: {item.price * 1.1 | number} 円</span>

  <!-- 括弧による優先順位 -->
  <span>合計: {(item.price + item.shipping) * item.qty}</span>
  ```

  - 式に含まれる変数（`item.price` 等）は自動的にデータから解決され、未定義・`null`・数値以外の値は安全に `0` として扱われます（エラーでレンダリングが中断することはありません）。
  - `0` での除算・剰余は `0` を返します。

- **リストのインデックス表示**:
  `data-t-list` で反復する各要素には、0 始まりのインデックス `_index` が自動的に注入されます。1 始まりに補正する場合は `+ 1` を加えます。

  ```html
  <ul>
    <li data-t-list="projects">No. {projects._index + 1}: {projects.title}</li>
  </ul>
  ```

- **プレースホルダーのエスケープ**:
  プレースホルダー記法を評価させず、そのまま表示したい場合は、開始中括弧の前にバックスラッシュ `\` を置きます。

  ```html
  <code>\{user.name\}</code> <!-- 表示結果: {user.name} -->
  <code>C:\\temp</code> <!-- 表示結果: C:\temp（バックスラッシュ自体は \\ で表記） -->
  ```

- **値が存在しない場合の表示**:
  データ（`data-t-source` のデータ、`data-t-scope`、`data-t-list` の各項目）自体は存在するが、その項目や関連レコードが無い場合（例: 削除された著者の `{book.author.name}`）、プレースホルダーは**空文字**として出力されます（テキスト・属性とも。`class="s-{book.status}"` は `class="s-"` になります）。表示の出し分けには `data-t-if` を使用してください。`{...}` がそのまま残るのは、データそのものが利用できない（未読み込み・未定義のソース/スコープ）場合のみです。名前の打ち間違いは、Studio の[チェック](./studio.md#チェック)で見つけられます。
  - `{?x}` / `{_sys.query.x}` で URL パラメータが無い場合も空文字になります（`_sys` は常に利用可能）。関連レコードが無い `data-t-scope`（例: `data-t-scope="book.author"`）も有効な空のスコープとなり、内部のプレースホルダーは空文字になります。
  - **フィルタ値の制限**: `data-t-source` の `href` 内で、フィルタ値に `{` と `}` の両方を含むもの（例: タイトルが `{foo}` の本を `?title={foo}` で検索）は「未解決のプレースホルダー」と見なされ、そのフィルタは無視されます（SSR/CSR 共通）。[キーワード検索](./data-api.md#キーワード検索_q_q_in)（`_q={?q}`）では、訪問者が入力した `{` と `}` も文字として探します。

## リスト表示 (`data-t-list`)

　表示したいデータが複数件存在する場合は、繰り返いたい範囲（要素）に対して `data-t-list="データソース名"` を指定する必要があります。

```html
  <link data-t-source="articles" href="/_sys/data/articles.json">
  <ul>
    <li data-t-list="articles">
      <h3>{articles.title}</h3>
    </li>
  </ul>
```

### 属性へのデータの埋め込み（ユニバーサル・プレースホルダー）

全ての標準属性（`href`, `src`, `class`, `value`, `style` など）において、プレースホルダー `{ }` を直接記述してデータを埋め込むことができます。

- **利用例**:

  ```html
  <img src="{article.thumbnail}" alt="{article.title}">
  <a href="/post/{article.id}" class="btn {article.category}">詳細を見る</a>
  <div style="background-color: {user.color}; height: {progress}%;"></div>
  ```

- **制限**: JavaScriptの構文との干渉を避けるため、**イベントハンドラ属性（`onclick`, `onchange` 等）の中ではプレースホルダーを利用できません。** 後述の「[プレースホルダーの干渉回避](#プレースホルダーの干渉回避と制限)」を参照してください。

### プレースホルダーの干渉回避と制限

Bracify のプレースホルダー `{ }` は、HTML 属性やテキストノードで利用可能ですが、JavaScript や CSS のコード（波括弧を使用する構文）との干渉を防ぐため、以下の箇所では**展開が無効化**されています。

- **展開されない箇所**:
  - `<script>` タグの内部（`<svg>`・`<math>` の中も同じ）
  - `<style>` タグの内部（`<svg>`・`<math>` の中も同じ）
  - イベントハンドラ属性 (`onclick`, `onmouseover`, `onsubmit` 等、`on` で始まる全ての属性)

`<xmp>`・`<iframe>`・`<noembed>`・`<noframes>` の中と、`<noscript>` の中の属性では、`{ }` は使えますが、値にその要素の閉じタグ（`</xmp>`・`</noscript>` など）と同じ文字があると、`<` の後に空白を 1 つ入れて `< /xmp>` と表示します。要素がそこで終わらないようにするためです。ほかの文字は変わりません。コードをそのまま見せるときは `<pre>` を使ってください。

#### 推奨パターン：イベントハンドラ内でデータを利用する

イベントハンドラ（JavaScript）内で動的なデータを利用したい場合は、直接 `{ }` を書くのではなく、**`data-` 属性にデータを埋め込み、それを `this.dataset` 経由で参照**するパターンを推奨します。

```html
<!-- 非推奨（動作しません） -->
<button onclick="alert('ID: {article.id}')">表示</button>

<!-- 推奨パターン -->
<button data-id="{article.id}" onclick="alert('ID: ' + this.dataset.id)">表示</button>
```

この方法をとることで、Bracify のテンプレートエンジンとブラウザ標準の JavaScript 構文を安全に共存させることができます。

### フォーム要素の自動バインド

`input`, `select`, `textarea` 要素に `name` 属性が指定されている場合、`Bracify` は適切なデータソースから値を自動的にバインド（表示）します。ユーザーが手動で `value` やプレースホルダーを指定する必要はありません。

- **自動バインドの優先順位**:
  1. **直前に拒否された送信の値**: フォームの送信が拒否されて戻ったときは、送信した値を最初の 1 回だけ入れます（`type="password"` と `type="file"` を除く。[入力エラーの表示](data-api.md#入力エラーの表示フォームに戻る入力内容を残す)）。
  2. **現在のデータコンテキスト**: `data-t-scope` などで指定されたデータのプロパティから値を設定します（`type="password"` の欄は、管理者だけが見られるページのほかでは空になります。[パスワードの項目](data-api.md#パスワードの項目)）。
  3. **URLパラメータ (`_sys.query`)**: ページURLのクエリパラメータに `name` と同じ名前の項目がある場合、その値を設定します。同じパラメータが繰り返された場合（`?tag=a&tag=b`）は最後の値が使われます（SSR・CSR共通）。パスワードの欄には、URL の値を入れません。

- **`data-t-scope` によるデータ指定**:
  コンテナ要素（`div`, `form` など）に `data-t-scope="article"` のように記述することで、その要素内での「デフォルトのデータソース」を指定できます。これにより、内部の `name="title"` は自動的に `article.title` を参照するようになります。

- **例（検索フォーム）**:

  ```html
  <!-- URLが ?title=Web の場合、自動で value="Web" がセットされます -->
  <input type="text" name="title" placeholder="記事を検索...">
  ```

- **例（編集フォーム）**:

  ```html
  <!-- article データの title, content が自動で各フィールドにセットされます -->
  <form data-t-scope="article" method="POST" action="/_sys/data/article.json?_method=PUT">
    <input type="hidden" name="id">
    <input type="text" name="title">
    <textarea name="content"></textarea>
  </form>
  ```

- **セレクトボックスの自動選択**:
  `<select>` タグにバインドされた値と一致する `value` を持つ `<option>` 要素には、自動的に `selected` 属性が付与されます。`data-t-list` で生成された `<option>` も対象です。

### `data-t-if`

条件に応じて要素を表示または非表示にします。データの値が存在する（`true`, 非null, 非0, 非空文字）場合に要素を表示します。

- **指定方法**: 判定したいデータ項目名を指定
- **例**:

  ```html
  <!-- user.is_login が true の場合のみ表示 -->
  <div data-t-if="user.is_login">
    ようこそ、<span>{user.name}</span>さん
  </div>
  ```

  ↓ **実行結果（`user.is_login` が true の場合）**

  ```html
  <div>
    ようこそ、<span>山田太郎</span>さん
  </div>
  ```

  ↓ **実行結果（`user.is_login` が false の場合）**

  ```html
  <!-- 要素自体が出力されません -->
  ```

  **補足（否定条件 / Else）**:
  先頭に `!` を付けることで、「値が存在しない（false）」場合の条件を指定できます。`else` の代わりとして利用してください。

  ```html
  <!-- user.is_login が false の場合のみ表示 -->
  <div data-t-if="!user.is_login">
    <a href="/login.html">ログインしてください</a>
  </div>
  ```

  **比較演算と論理演算（Data APIスタイル）**:
  Data APIのクエリパラメータと同じ構文を使って、より詳細な条件を指定できます。

  - **比較演算子**: [データアクセスAPIの演算子](data-api.md#演算子)と同じ記法（`=`, `:ne=`, `:gt=` など）が使えます。
  - **論理演算（AND/OR）**: スペースで区切ると **AND**、値にカンマを使うと **OR** になります。
  - **変数の使用**: `{ }` で囲むことで、データの値を条件に使えます。`{ }` の中では[四則演算](#データの表示ユニバーサルプレースホルダー)も使えます（例: `articles._total:gt={_sys.query._offset + 10}`）。
  - **単独キー**: 演算子を使わずキーのみを書いた場合は、従来通りその値の有無（真偽）を判定します。

  ```html
  <!-- ステータスが公開中 (status == 'published') -->
  <span data-t-if="status=published">公開中</span>

  <!-- 価格が1000以上 かつ 在庫がある (price >= 1000 AND stock > 0) -->
  <div data-t-if="price:gte=1000 stock:gt=0">
    人気商品（在庫あり）
  </div>

  <!-- 役割が admin または editor (role == 'admin' OR role == 'editor') -->
  <button data-t-if="role=admin,editor">編集</button>

  <!-- ユーザーIDが記事の作者と一致する場合 (user.id == post.author_id) -->
  <div data-t-if="user.id={post.author_id}">
    <a href="/edit">記事を編集</a>
  </div>

  <!-- 公開日が来ていれば表示。最初の article.publish_on は「公開日が空でない」という条件 -->
  <span data-t-if="article.publish_on article.publish_on:lte={_sys.today}">公開中</span>

  <!-- 次のページがある場合だけ「次へ」を表示。articles は _limit=10 付きのソースで、_total は _limit / _offset を適用する前の件数 (件数 > 現在のオフセット + 10) -->
  <a data-t-if="articles._total:gt={_sys.query._offset + 10}" href="?_offset={_sys.query._offset + 10}">次へ</a>
  ```

  日付で出し分けるときの注意（空の日付は `:lte` に一致します）は、[日付の条件](./data-api.md#日付の条件)を見てください。`data-t-if` は表示を消すだけで、読み込んだデータはページのソースに入ります。見せてはいけないデータは、`data-t-source` の条件で読み込まないようにしてください。

### `data-t-redirect`

フォーム送信などの処理が正常に完了した後の、画面遷移先URLを指定します。

- **指定方法**: 遷移先の相対パスまたは絶対パスを指定
- **対象タグ**: `form` タグ
- **動作**: サーバー側で処理が完了した後、指定されたパスへ 302 リダイレクトされます。指定がない場合は現在のページ（送信元）をリロードします。送信が拒否されたとき（入力エラーなど）は使わず、送信元のページに戻ります（`Referer` が無いときだけ使います）。`data-t-confirm` のフォームでは、確認ページで保存した後に使います。
- **遷移先の制限**: 相対パスはフォームを含むページを基準に解決されます。同一オリジンの遷移先のみ許可され、それ以外（外部URLなど）は送信元ページ、なければ `/` にフォールバックします。

### `data-t-access`

本番モードで、管理者のほかに、だれが送れるかを決めます。書かないと、管理者だけです。

- **対象タグ**: 保存先が `/_sys/data/<entity>.json` の `form` タグ
- **値**:

| 値 | 送れる人 | 使えるフォーム |
|---|---|---|
| `public` | だれでも（[誰でも送れるフォーム](./auth.md#誰でも送れるフォームdata-t-accesspublic)） | 登録・更新・削除 |
| `user` | 会員（[会員だけのフォーム](./members.md#会員だけのフォーム)） | 登録 |
| `owner` | そのレコードを登録した会員（[自分が登録したものだけを直す・消す・見る](./members.md#自分が登録したものだけを直す消す見る)） | 更新・削除 |

### `data-t-read`

そのデータを見られる人を、`owner`（会員は自分が登録したものだけ）か `admin`（管理者だけ）に絞ります。書かないと、読み込んだページを見られる人みんなに見えます。

- **対象タグ**: 保存先が `/_sys/data/<entity>.json` の `form` タグ（`GET` も）と、`<link data-t-source>`（どれか 1 つに書けば、データ全体に効きます）
- **動作**: `owner` と `admin` のほかの値は、`admin` として扱います（[見える範囲の決まり](./members.md#見える範囲の決まりdata-t-read)）。

### `data-t-confirm`

保存の前に確認ページを挟みます（[確認画面](./data-api.md#確認画面)）。

- **指定方法**: 確認ページの相対パスまたは絶対パス（`data-t-redirect` と同じ決め方で、同一オリジンのみ）
- **対象タグ**: 保存先が `/_sys/data/<entity>.json` の作成（`POST`）の `form` タグ
- **動作**: 送信を検証だけして入力内容をサーバーに 30 分まで置き、確認ページへ移ります。確認ページで `?_confirm=1` のフォームを送ったときに保存し、`data-t-redirect` へ移ります。ファイルを送るフォームでは無視します。

### `data-t-message`

入力欄のサーバー側の検証に失敗したときに出す文を指定します。

- **対象タグ**: `input`・`select`・`textarea`
- **動作**: その項目のどの制約違反でも、Bracify の既定の文の代わりにこの文を使います（`{_sys.errors.項目名}` と `{_sys.query.error}` の両方）。

```html
<input name="tel" pattern="[0-9-]+" data-t-message="電話番号は数字とハイフンで入力してください。">
```

### `data-t-notify`

フォームから保存された内容を、運営者に知らせます（[受信一覧と通知](./notify.md)）。

- **対象タグ**: 保存先が `/_sys/data/<entity>.json` の `form` タグ
- **動作**: そのエンティティへの作成（`POST`）が保存できると、受け付けた時刻を `received_at` に記録し、メール通知と Webhook（設定したとき）を送ります。エンティティ単位で働き、同じエンティティへの作成はすべて通知します。

### `data-t-autoreply`

送った人に自動返信のメールを送ります（[送った人への自動返信](./notify.md#送った人への自動返信data-t-autoreply)）。

- **対象タグ**: `data-t-notify` を付けた `form` タグ
- **動作**: そのフォームの最初の `type="email"` の項目に送られたアドレスへ、設定画面で決めた件名と本文を送ります。送られた内容は入れず、同じ宛先へは 1 日 3 通までです。メールのアカウントを設定していなければ何もしません。

## フォームとデータ保存（ポストバック）

標準の `<form>` タグを使用して、データの作成・更新が可能です。Bracify は JavaScript による非同期送信（fetch）を使用せず、ブラウザ標準の**ポストバック（ページ遷移を伴う送信）**で動作します。

- **自動処理**: `action` 属性に保存先（`/_sys/data/xxxxx.json` 等）を指定し、`method="POST"` で送信します（更新は `action="/_sys/data/xxxxx.json?_method=PUT"` と `<input type="hidden" name="id">` の組み合わせ。ブラウザの `<form>` は `PUT` を送れません）。更新は部分更新で、フォームに無い項目は保存済みの値が残ります（[部分更新](data-api.md#部分更新put)）。サイトの設定のような[1 件だけのデータ](data-api.md#1-件だけのデータサイトの設定など)の更新では、`id` の欄は要りません。
- **`action` の解決**: フォームの `action` はブラウザがページの場所からの相対で解決します。フォルダ内のページ（例: `posts/edit.html`）では、ルートから `/_sys/data/<entity>.json` と書いてください。相対の `_sys/data/...` は `/<フォルダ>/_sys/data/...` に送信されて見つかりません。`data-t-source` と違い、フォーム送信はサーバーモード専用なので `file://` のために相対形式にする必要はありません。
- **ファイル**: `<input type="file">` でファイルを保存するときは、フォームに `enctype="multipart/form-data"` を付けます（[ファイルのアップロード](./files.md)）。
- **リダイレクト (PRGパターン)**: サーバー側で保存が完了すると、自動的に `data-t-redirect` で指定したURL、または元のページへリダイレクトされます。これにより「フォームの再送」が防止され、安全な画面遷移が可能です。
- **データバインド（初期値）**: `<form>` タグに `data-t-scope` を指定することで、既存データを入力欄の初期値としてセットできます（更新画面などで有用）。
- **入力項目**: `<input>` や `<textarea>` の `name` 属性が、データの項目名（プロパティ）になります。
- **サーバー側バリデーション**: フォームに書いた制約（`required` / `maxlength` / `minlength` / `min` / `max` / `pattern` / `type="email"` / `type="date"` / `select`・`radio` の選択肢）はサーバーでも検証されます（詳細は「[データ保存処理](data-api.md#データ保存処理-form-handler)」の「[サーバー側バリデーション](data-api.md#サーバー側バリデーション)」）。失敗時は保存されず、送信元のページへ `?error=メッセージ` を付けて戻り、入力内容が残ります。ページ側は `{_sys.query.error}`（まとめ）と `{_sys.errors.項目名}`（項目ごと）で表示できます（[入力エラーの表示](data-api.md#入力エラーの表示フォームに戻る入力内容を残す)）。
- **書き込みできる人（本番モード）**: 本番モードでは、書き込みは管理者としてログインしていなければ拒否されます。お問い合わせフォームのように誰でも送れるフォームには `data-t-access="public"` を付けます（`<form method="POST" action="/_sys/data/contacts.json" data-t-access="public">`。[管理者ログインと書き込みの保護](auth.md#誰でも送れるフォームdata-t-accesspublic)）。会員だけが送れるフォームには `data-t-access="user"` を付けます（[会員だけのフォーム](members.md#会員だけのフォーム)）。会員が自分のレコードだけを直す・消すフォームには `data-t-access="owner"` を付けます（[`data-t-access`](#data-t-access)）。
- **サーバーモード専用**: データの保存はサーバー（SSR）でのみ行われます。ローカル開発モード（`file://`）には書き込みの仕組みがなく、`POST` / `PUT` / `DELETE` のフォームは保存されません（[#56](https://github.com/tri-comma/Bracify/issues/56) で対応を検討中）。

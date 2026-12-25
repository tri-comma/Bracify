# issue #57 仕様: 逆方向の関連と自己参照

作者向けの説明は docs/ja/attributes.md「データの自動リレーション」。この文書は、実装とテストのための細部。

## 1. 決めたこと（要約）

新しい属性・設定・構文は足さない。既存の「名前の決まり」を逆にもたどれるようにする。

| 書き方 | 意味 |
|---|---|
| `X.Y`（正方向、今まで通り） | X の `Y_id`（`YId`）と `id` が同じ 1 件 |
| `X.Ys`（逆方向、新） | `Ys` のうち、外部キーが X の `id` と同じものの一覧 |
| `X.parent`（新） | X と同じデータの中で、`id` が X の `parent_id` と同じ 1 件 |
| `X.children`（新） | X と同じデータの中で、`parent_id` が X の `id` と同じものの一覧 |

探し方は 4 つとも同じ。**名前の合うソース。無ければ、そのデータを読む、絞り込んでいないソース。それも無ければ空と知らせ。** parent・children では、`id`・`_limit`・`_offset` を付けたソースは名前が合っても使わない。（正方向は、今まで空だった場合だけ後半を足す。）

## 2. 用語

- **ソース**: そのページの `data-t-source` のうち、値を読めたもの。`{ name: ソース名, data: データ名, value, narrowed, partial }`。名前が `_sys` のものは対象外。
- **データ名**: 解決後の href の `_sys/data/<データ名>.json`。外部フィードには無い。
- **narrowed（絞り込み済み）**: href のクエリに `_sort`・`_order` 以外のキーが 1 つでもある（値が空でも、`_fields` だけでも true）。値で決めないのは、訪問者の URL によって使うソースが変わらないようにするため。
- **partial（一部だけ）**: href のクエリに `id`・`_limit`・`_offset` のどれかのキーがあるか、`_total` が読み込んだ件数より多い。逆方向では知らせのためだけに使い、結果は変えない。`self` は、href のキーの方だけを見て使うかどうかを決める。
- **種類**: 値がどのソースのレコード（またはその一覧）か。ソース名から始まり、配列の自動展開・番号・関連・`data-t-list` の行・`data-t-scope` の対象に引き継ぐ。ふつうの項目へ進むと無くなる（`authors.meta`・`authors.links` には無い）。描画データ全体と `_sys` にも無い。
- **単数候補 `singular(E)`**: 今の複数形の規則の逆。順に、`ies`→`y`、末尾 `es` を除く、末尾 `s` を除く、E そのまま（空文字は除く）。

## 3. 解決の順番

`obj.key` を評価するとき、上から順に試し、決まったら終わる。フォームの自動入力（noRelation）では 2 以降を行わない。**3 以降は、種類のある obj だけで行う**（それ以外は 8 へ。知らせも出さない）。

1. **データの項目**: `key in obj` ならその値（`null`・空文字でも）。今まで通り。
2. **今の正方向**: `lookupRelated` をそのまま使う。`key_id`（undefined なら `keyId`）があり、描画中のデータに `key+s`・`key+es`・`ies`・`key` の名前があれば、結果はそれで確定（該当なしは undefined。次の候補へ進まない）。一覧の行で隠れているときの結果も変えない（5 節）。結果の種類は、使った名前の、描画中の種類。
3. **正方向をデータ名で**: 2 が NO_RELATION で、外部キーが空（undefined・null・空文字）でないとき、同じ 4 つの名前の順に `byData(名前)` を見て、最初に見つかったソースで確定。
4. **parent**: `key` が `parent` で、obj にデータ名があり、`parent_id`（`parentId`）が空でないとき、`self(obj)` の一覧から `id` で探して確定。`self(obj)` が無ければ undefined（知らせ）で確定。
5. **正方向の行き止まり**: 2〜4 で決まらず、`key_id`（`keyId`）が空でなければ undefined（知らせ）で確定。項目はあるが値が空（`null`・空文字）なら、undefined（知らせなし）で確定し、6・7 へ進まない。
6. **逆方向**: key が `_` で始まらないとき、S = `byName(key)`、無ければ `byData(key)`。
   - S が無く、データ名が key のソース（絞り込み済み）はある → undefined（知らせ）で確定。
   - S が無く、そのデータを読むソースも無い → 7 へ。
   - S が 0 件 → 空の一覧で確定。
   - 外部キーを決める: `singular(ソース名)`、次に `singular(データ名)` の順に、`X_id` か `XId` を持つ（値が undefined でない。空文字・null は「持つ」）レコードが S に 1 件でもある最初の X。ソース名・データ名は obj の種類のもの。
   - X が無い → undefined（知らせ）で確定。`children` でも 7 へ進まない。
   - X がある → S のうち外部キー（レコードごとに `X_id`、undefined なら `XId`）が obj の `id` と同じものを、S の順で。
7. **children**: `key` が `children` で、obj にデータ名があるとき、`self(obj)` の一覧に `parent_id` か `parentId` を持つレコードが 1 件でもあれば、その値が obj の `id` と同じものの一覧。1 件も無ければ、ふつうの項目名とみなして undefined（知らせない）。`self(obj)` が無ければ undefined（知らせ）。
8. どれでもなければ undefined（今まで通り空の表示）。

補助の決まり:

- `byName(n)`: 名前が n のソース（絞り込み済みでもよい。作者が名前で選んでいるため）。登録済みのソースだけを見る（前のページのデータや、宣言していない `mock-data.json` の名前は見ない）。
- `byData(n)`: データ名が n で、narrowed でないソース。複数なら名前の文字順で最初（中身は同じで、並び順だけが違う）。narrowed なものは 1 つだけでも使わない。
- `self(obj)`: obj のデータ名を D として、名前もデータ名も D で、href に `id`・`_limit`・`_offset` のキーが無いソース（`status=published` のような条件はあってよい）。無ければ `byData(D)`。それも無ければ「無い」とし、「絞り込んだものだけ」の知らせを出す。obj が来たソースは特別扱いしない。
- 値が単一オブジェクトのソース（`_limit=1`、1 件だけのデータ）は、1 件の一覧として扱う。
- 比較は `String()` どうし。3 以降では、`id` か外部キーが undefined・null・空文字・オブジェクト・配列なら結び付かない（複数選択の `author_id: [1, 2]` は対象外）。`id` の無い obj の逆方向は空の一覧。
- 逆方向と children の結果はふつうの配列。`_length` は件数、`_total` は `_length` と同じ（元のソースの `_total` は引き継がない）。1 件なら `{authors.books.title}` は今の自動展開で表示し、2 件以上なら空。
- **関連の値そのものを `{ }` に書いたとき**: 3〜7 で得た値（1 件でも一覧でも）が `{ }` の最後の値なら、パイプの前に undefined として扱う。`{categories.parent}`・`{authors.books}` は空、`{authors.books | default: 'なし'}` は「なし」で、今と同じ。その値を対象にした行・scope の中で、行そのもの（`data-t-list="authors.books"` の中の `{authors.books}`）を書いたときも同じ。2 の結果は今のまま変えない。`data-t-if`・`data-t-list`・`data-t-scope` では値として使う。
- 1 件でない配列の `{authors.books._length}`（一覧の外、著者が 2 人以上）は今まで通り空。
- **`data-t-scope` の中の短い書き方**は、今の `{category.name}`（2）だけ。新しい関連は `{author.books._length}`・`{category.parent.name}` と、scope の名前から書く。

## 4. 例と期待結果

データ: authors = 1 森, 2 林, 3 原 / books = 1 灯台(author_id 1, editor_id 2), 2 台所(author_id "2"), 3 星(author_id 2), 4 無名(author_id "") / categories = 1 本, 2 小説(parent_id 1), 3 詩(parent_id 1)。断りが無ければ authors・books・categories を条件なしで同名のソースとして読み込む。「だけ」はほかを読み込まない。

| # | HTML | 結果 |
|---|---|---|
| 1 | `data-t-list="authors"` で `{authors.books._length}` | 1 / 2 / 0 |
| 2 | 入れ子の `data-t-list="authors.books"` で `{authors.books.title}` | 森: 灯台、林: 台所・星、原: 要素なし |
| 3 | 2 の中で `{authors.books._index + 1}`、`{authors.books.author.name}` | 1 から、外側の著者名 |
| 4 | `data-t-list="books"` で `{books.author.books._length}` | 1 / 2 / 2 / 空 |
| 5 | `data-t-if="authors.books"`、`data-t-if="!authors.books._length"`、`data-t-if="authors.books._length:gte=2"` | 森・林 / 原 / 林 |
| 6 | `{authors.books._length + 1}` | 2 / 3 / 1 |
| 7 | `{authors.books.title}`（入れ子の一覧にせず直接） | 灯台 / 空 / 空 |
| 8 | `{authors.books}`、`{categories.parent}`、2 の中の `{authors.books}` | すべて空（`[object Object]` を出さない） |
| 9 | `{authors.books \| default: 'なし'}`、`{categories.parent \| default: 'なし'}` | すべて「なし」 |
| 10 | `data-t-list="categories"` で `{categories.parent.name}` | 空 / 本 / 本 |
| 11 | `{categories.children._length}`、入れ子の `data-t-list="categories.children"` | 2 / 0 / 0、本: 小説・詩 |
| 12 | `author` = authors.json?id=2&_limit=1 で `{author.books._length}`、`data-t-scope="author"` の中でも同じ | 2 |
| 13 | 12 の scope の中で `{books._length}` | 4（全体） |
| 14 | authors を `countryFilter`（`?country={?country}`）として読み、`{countryFilter.books._length}` | 1 / 2 / 0 |
| 15 | books を `bookList`（条件なし）としてだけ読み、`{topReviews.book.title}`・`{authors.books._length}` | 解決する |
| 16 | books のほかに `newBooks`（books.json?id:gte=3）も読み、`{authors.newBooks._length}` / `{authors.books._length}` | 0・1・0 / 1・2・0 |
| 17 | 名前 `books` が `books.json?_limit=1`、ほかに `allBooks` が条件なし。`{authors.books._length}` | 名前が優先: 1 / 0 / 0（一部だけの知らせ） |
| 18 | books は条件つきの `newBooks` だけ、または `newBooks` と `oldBooks` だけ。`{authors.books._length}` | 空（知らせ） |
| 19 | books が 0 件 / books を読み込まない | 0・0・0 / 空、`data-t-list` の要素は消える（知らせ） |
| 20 | books に `author_id` を持つものが無い（`?_fields=title` など） | 0 でなく空（知らせ） |
| 21 | `editors`（authors.json）も読み、`{editors.books._length}` / `{authors.books._length}` | 0・1・0（editor_id）/ 1・2・0 |
| 22 | 21 で、どの本にも `editor_id` の項目が無い。`{editors.books._length}` | 1 / 2 / 0（author_id。エラーでない知らせ） |
| 23 | **book.html の形**: `book` = books.json?id=2&_limit=1 と authors だけ。`{book.author.name}` / `{book.author.books._length}` | 林 / 空（知らせ）。1 にならない |
| 24 | 23 に books（条件なし）を足す | 林 / 2 |
| 25 | **category 詳細の形**: `category` = categories.json?id=2&_limit=1 だけ。`{category.parent.name}` / `{category.children._length}` | 空 / 空（知らせ）。0 にならない |
| 26 | 25 に categories（条件なし、別名でもよい）を足す。id=2 / id=1 | 本・0 / 空・2 |
| 27 | 名前 `categories` が categories.json?id=1 だけ（`?_limit=1` でも）。`{categories.children._length}` | 空（絞り込んだものだけ、の知らせ）。0 にならない |
| 27b | 名前 `categories` が categories.json?id=1、`allCategories` が条件なし。`{categories.children._length}` | 2 |
| 27c | 名前 `categories` が categories.json?name:ne=詩 だけ。`{categories.children._length}` | 1 / 0（知らせなし） |
| 28 | **`children` という名前のソース**: parents.json と children.json（`parent_id` は parents の id）。`{parents.children._length}` | children.json の中の件数 |
| 29 | 28 の children.json を読むページで `{categories.children._length}` | 空（`category_id` が無い。知らせ）。categories の子は探さない |
| 30 | **単数形**: movies と `movie_id`、boxes と `box_id`、categories と `category_id` を持つ `items`。`{movies.items._length}` など | それぞれの件数 |
| 31 | 外部キーが `authorId` / `author_id: [1]`・`[1, 2]` の本 | 1 と同じ / 数えない |
| 32 | authors のレコードに `books: "多数"` がある | `{authors.books}` は「多数」（データ優先） |
| 33 | parent_id が自分自身・互いを指す循環で `{categories.parent.parent.parent.name}` | 書いた段数だけたどって終わる |
| 34 | `products` に `brand_id` があり、brands を読み込まない `{products.brand.name}` | 空（知らせ）。products のレコードを誤って出さない |
| 35 | `data-t-scope="category"` の `<input name="parent">`、books を `bookList` で読むページの `data-t-scope="author"` の `<input name="books">` | 今と同じ（空）。関連は辿らない |
| 36 | 名前 `books` のソースがあるページの `data-t-scope="author"` の `<input name="books">` | 今と同じ（最上位の books の値に当たる）。関連は辿らない |
| 37 | `data-t-scope="category"` の中の `{parent.name}`、`{authors.meta.books}`、`?author_id=1` を付けて開いたページの `{_sys.query.author.name}` | 空 / 空 / 今と同じ。どれも新しい関連・知らせは動かない |
| 38 | `authors` と `editors` が同じ配列を共有する（どちらも authors.json、条件なし）。 | `{authors.books._length}` は 1・2・0、`{editors.books._length}` は 0・1・0。SSR・CSR とも、読み込みの順番によらない |
| 39 | `{authors.__proto__}`・`{authors.constructor}`、id が `__proto__` | 空。id は Map で引き、ふつうの文字として扱う |
| 40 | 外部フィードの項目 | データ名が無いので、ソース名に合う外部キーがあるときだけ逆方向が働く |

SSR・CSR・静的書き出し・ローカルモード・ページ切り替え後のどれでも同じ結果。

## 5. 理由と退けた案

- **規約の拡張を選び、`data-t-relation` は入れない**: 覚える属性が増える。役割名でソースを読む今の方法（`editors`・`managers`）で、2 つ目の外部キーも `manager_id` も書ける。
- **データ名で探すときに絞り込んだソースを使わない**: 1 つだけなら使う案では、例 23 がどの著者でも 1、例 25 が 0 になる。`_total` も 1 なので「一部だけ」とも分からない。正しそうな間違いより、空と知らせを選ぶ。
- **parent・children で「自分がいた一覧」を探さない**: 例 25 と同じ間違いになり、探し方も 1 つ増える。
- **parent・children では `id`・`_limit`・`_offset` を付けたソースを、名前が合っても使わない**: 逆方向の `books` は作者が HTML に書いた名前だが、`self` の D は書いておらず、選んだことにならない。例 27 は、名前が `categories` というだけで子が 0 になる。空なら間違いに気づける。
- **名前が合えば絞り込み済みでも使う**: 今の正方向と同じで、作者は `href` の条件を自分で書いている。`newBooks` のように、条件つきの件数を出す方法にもなる。
- **一覧の行で隠れた元の一覧**: 逆方向・parent・children と 3 は、ソースの登録簿の元の値を使う。一方、今の正方向は変えない。確認した今の動き: 著者一覧の行の中に全部の本の一覧を入れ子にすると、`{books.author.name}` はその行の著者の本だけに出て、ほかの本では空になる。これを `data-t-if="books.author"` で「その著者の本だけを出す」ために使っているページは、元の一覧を見るようにすると、すべての著者にすべての本が出てしまう。
- **parent・children の 2 語だけ**: 任意の `X_id` を同じデータに当てると、authors を読み込んでいないページの `books.author` に本が出る。children は、行ごとに子を出す方法がほかに無く、parent の逆として覚えられるので入れた。
- **scope の中の `{parent.name}`・`{books._length}` を関連にしない**: scope の中の短い名前は、外側から展開された項目や最上位のソースと区別できず、同じ書き方がページによって別の意味になる。
- **0 件と空の区別**: 関連だと分かれば 0、外部キーが 1 件も無ければ空。後者を 0 にすると、項目名の間違いが「0 冊」という正しそうな表示になる。
- **ソース名が先、データ名が後の外部キー**: `editors.books` を `editor_id` にするため。代わりに、`editor_id` を持つ本が 1 件も無い間は `author_id` になる（docs に明記し、知らせる）。フォームは空の欄も空文字で保存するので、そのフォームで 1 件保存すれば切り替わる。
- **1 対 1 の単数形**（`user.profile` で `profiles.user_id`）は入れない。`user.profiles.name` が、1 件の自動展開で使える。
- **不規則な複数形**（people / person）は、正方向と同じく知らない。`persons` という名前で `people.json` を読めば、両方向で `person_id` を使える。
- **件数だけをサーバーで数える案**は入れない。ローカルモードで同じ結果にならず、読み込んでいないデータの情報を出すことになる。
- **連鎖の上限**は設けない。たどるのは書いた段数だけで、自動では広がらない。

## 6. 作者への知らせ方

訪問者のページには何も出さない。名前だけを書き、レコードの値は書かない。

| 場合 | 知らせ（英語。ログの既存の文に合わせる） |
|---|---|
| 外部キーに値があるのに、使えるソースが無い（正方向・parent） | `"books.author": no data source for it. Add <link data-t-source="authors" href="_sys/data/authors.json"> before it.` |
| そのデータを読むソースが絞り込み済みのものだけ（4 つとも。`self` で使えないソースだけのときも含む） | `"authors.books": every data source that reads "books" has conditions. Name the one to use "books", or add <link data-t-source="books" href="_sys/data/books.json"> (all its records will be in the page source).` |
| 逆方向: S はあるが外部キーが無い | `"authors.books": no record of "books" has author_id.` |
| 逆方向: 名前で選んだソースが partial | `"authors.books": only part of "books" is loaded (id / _limit / _offset), so records may be missing.` |
| `data-t-list` の対象か、`_length`・`_total` の直前の名前が undefined で、種類のある obj のソースにその項目を持つレコードが無く、ソースも無い | `"authors.books": no such field, and no data source "books" is loaded.` |
| ソース名の外部キーが無く、データ名の外部キーを使った | `Note: "editors.books" uses author_id, because no record of "books" has editor_id.` |

- 1 番目の文で勧める名前は自然な複数形: 子音 + `y` → `ies`、`s`・`x`・`z`・`ch`・`sh` で終われば `es`、ほかは `s`。3 番目の文の外部キーは、最初の候補（ソース名の単数形）。
- 1 番目と 2 番目が両方当てはまるときは 2 番目だけ。parent・children の `<link>` の例にはデータ名を書く。
- 2 番目の parent・children では、`Name the one to use "categories", or add` を `Add` に替える（`id` や `_limit` を付けたソースの名前を直しても使われないため）。その名前のソースがもうあるとき（例 27）は、同じ名前の `<link>` を足すと元のデータを隠すので、`<link>` の名前を `all_categories` のように `all_` 付きにする。
- 4 番目を逆方向だけにする理由: parent・children は `id`・`_limit`・`_offset` を付けたソースを使わないので、一部だけの一覧で探すことが無い。
- **`status=published` のような条件だけのソースは知らせない**: 「公開した本の件数」のように、その条件で数えるのが目的のことが多く、毎回知らせると本当の間違いが埋もれる。docs の「数えるのは読み込んだデータだけです」で説明する。`id`・`_limit`・`_offset` は、表示する件数を決めるための条件で、関連を数える目的では書かないので知らせる。
- 最後の知らせは警告ではないので WARNING と書かない。ソース名が `s` で終わるときだけ出す（`countryFilter` のような名前では、`countryFilter_id` が無いのは当たり前なので出さない）。
- **名前の制限**: パス（`authors.books` の部分）と、文に入るソース名・データ名・項目名が、文字・数字（日本語なども含む。`\p{L}\p{M}\p{N}`）と `_`・`-`・ドットだけで（空白・改行・制御文字・記号は不可）、それぞれ 100 文字までのときだけ知らせる。それ以外は、置き換えずに知らせ自体を出さない。記号や改行でログの行が崩れないようにするため。
- **訪問者が決めるパス**: `data-t-if` の値に `{ }` があるときは、`{ }` を置き換えた後の文字列をパスとして評価する間、知らせを出さない。訪問者が名前を変えながら開き、覚える数の枠を使い切れるため。`{ }` の中に作者が書いたパスの評価では、今まで通り出す。
- **回数**: 同じページの同じ知らせは 1 回。サーバーは `feedWarned` と同じく起動中に 1 回とし、覚える数は 1,000 件までで、超えたら新しい知らせを出さない。
- 出す先: SSR はサーバーのログ、静的書き出しは警告、ローカルモードは `console.warn`（最後の行は `console.info`）。
- 任意の項目の書き忘れまでは知らせない（任意項目と区別できない）。5 番目の行を一覧と件数に限るのもそのため。

## 7. 互換性への影響（CHANGELOG に書くこと）

変わるのは、今は空になる書き方だけ。

- `{authors.books._length}` のような、今まで空だった書き方に値が出る。`data-t-if="!authors.books"` の結果も変わりうる。
- レコードによって有ったり無かったりする項目が、読み込んだデータと同じ名前で、外部キーもあるとき、項目の無いレコードには関連が出る。項目のあるレコードは変わらない。
- 正方向で、名前の合うソースが無く空だったところに、同じデータを別の名前で条件なしに読んでいれば値が出る（例: authors.json を `writers` とだけ読んだページの `{books.author.name}`）。
- `{x.parent.name}`・`{x.children._length}` は、`parent_id` を持つデータで値が出る。
- 変わらないもの: `{authors.books}`・`{categories.parent}` のように関連そのものを書いた表示（空のまま。`default` パイプも今のまま）、scope の中の短い書き方、フォームの自動入力、今すでに表示されている正方向。
- 新しい知らせがログに出る。Studio の Data 画面で、関連の名前が項目として出なくなる。

## 8. 非公開の値

- 関連は、描画に渡されたソースの値だけを見る。新しくデータを読まず、埋め込み JSON も増えない。
- PR 160 は、パスワードの項目を `fetchSource` の中で消してから渡す。関連はその後の値しか見ないので、値も有無も漏れない。外部キーがパスワードの項目なら例 20 と同じく空になる。実装は `fetchSource` より前の値や DB を参照しない。
- ローカルモードがパスワードを見分けないのは今まで通り（PR 160 の docs/ja/local-mode.md）。
- 件数だけを出しても、読み込んだレコードはページのソースに入る。docs に明記した。

## 9. concept の確認項目

1. HTML と Studio だけで使えるか: はい。`<link>` を足し、`{authors.books._length}` と書くだけ。
2. 手順が「できること」に収まるか: はい。(1) HTML に `<link data-t-source>` を書く (2) `{ }` や `data-t-list` に名前を書く (3) Studio のプレビューで見る。
3. 新しい設定: 無し（該当しない）。
4. 外部サービス不要か: はい。
5. 忘れたとき安全な側に倒れるか: はい。読み込んでいなければ空。絞り込んだソースしか無いときも空で、一部だけの件数を黙って出さない。
6. 特定の環境を前提にしないか: はい。
7. SSR と CSR で同じか: はい。違いは今までと同じもの（`_sort` が無いときの並び順、読めないデータのファイル）だけ。

## 10. 実装への注意

- **登録簿と種類は描画データに持たせる**（Symbol のキー 2 つ。`{ ...data }` の行・scope に引き継がれ、`Object.entries`・`JSON.stringify` には出ない）。
  - 登録簿「名前 → ソース」: 元の値を持つ。`byName`・`byData`・`self` はここだけを見る。行や scope では変えない。
  - 「名前 → 種類」: 今その名前で見える値の種類（と、3〜7 で得た値かどうか）。`processList` と `data-t-scope` は複製してから、行・対象の名前（`authors.books` のようなドット付きも）を書き換える。種類の無い一覧なら、その名前を消す。scope が展開した項目の名前も消す（`books` という項目が最上位の `books` を隠すため）。
  - `processSource` は両方を複製してから足す（行の中の `<link>` がほかの行に漏れないように、`data[name]` と同じ範囲にする）。
- **種類を値やレコードの WeakMap に付けない**: ローカルモードとモックでは、2 つのソースが同じ配列・同じレコードを共有し、後の登録が勝って SSR と CSR が食い違う（例 38）。`getNestedValue` の中ではローカル変数で運び、最初の名前（一番長いキーで見つかった名前）の種類から始める。`processList`・scope・`evaluatePlaceholder` は種類も要るので、値と種類を返す内部の関数を作り、`getNestedValue` はその値だけを返す（公開している形は変えない）。
- `window.__BRACIFY_DATA__` と埋め込み JSON の形は変えない。登録簿は `preloadSources` の戻り値のデータに混ぜず、描画データを作るときに足す。レコードに項目を足さない。
- **各経路での登録**（href は残っているので、どこでもデータ名が分かる）:
  - SSR・静的書き出し: `processSource`。モックの値も href のデータ名で登録する。
  - CSR（ハイドレーション・ローカル・ページ切り替え）: `<head>` の link は `preloadSources`（`processElement` は body からなので通らない）、`<body>` の link は `processSource` を通ったとき。preload の時点で body の分を登録すると、SSR と結果が変わる。
  - ローカルのページ切り替えでは `__BRACIFY_DATA__` に前のページのデータが残る。登録は今の文書の link からだけ行う。描画データからも、前のページの link だけが読み込んだ名前を除く（2 が前のページのデータに当たらないように）。`window.__BRACIFY_DATA__` からは消さず、作者や `mock-data.json` が置いた値は描画データにも残す。
- **速さ**: 索引の WeakMap は値に付けてよい（`WeakMap<ソースの値, Map<外部キー X, Map<id, 配列>>>`。中身は値だけで決まり、ソース名によらない）。最初に使ったときに 1 回作る。外部キーの有無と、項目名の有無（6 節）も 1 回の走査で作る。行ごとに全件を調べない。目安: 著者 1,000 × 本 10,000 で、件数に比例した時間で終わること。
- 関連の値そのものを undefined にする処理は、`evaluatePlaceholder` で値を得た直後、パイプの前。
- 今のテスト（engine/tests/core/data_relation.test.js）は変えずに通ること。
- **schema-scanner.cjs の `scan`**: 今は `{authors.books._length}` で authors に `books`、`{books.author.name}` で books に `author` という項目ができる（確認済み）。Data 画面の欄になり、空で保存すると空の値がデータに入り、「データ優先」で関連が出なくなるおそれがある。プレースホルダーだけで見つかった名前 k は、すべてのフォームとレコードを読んだ後で、次のどれかなら足さない: (a) そのデータに `k_id` か `kId` がある (b) k が同じファイルのソース名かデータ名で、そのデータと別のソース (c) k が `children` で、そのデータに `parent_id` か `parentId` がある。フォームかレコードにある名前は今まで通り残す。
- PR 160 も engine.cjs と schema-scanner.cjs の別の場所を変える。`fetchSource` と `applyAutoBindings` には触らない。
- テスト: 4 節の表を SSR と CSR の両方で。**同じ配列を 2 つの名前で読む例 38 は、取得の関数が同じ配列を返すようにして、両方の経路・両方の順番で確かめる。** ほかに、実サーバー + 静的書き出し、ハイドレーション（表示が変わらない・知らせが出ない）、ローカルのページ切り替えで前のページのデータを使わないこと、知らせの文・回数・名前の制限、`data-t-if="{?x}"` で知らせが出ないこと、速さ、scan。

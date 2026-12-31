# System Variables and System Properties

[← Documentation index](./README.md) | Language: [日本語](../ja/system-variables.md) | **English**

## System Reserved Variable (`_sys`)

A reserved variable named `_sys` is provided to get the overall application context and browser request information.

| Variable Name | Description | Example |
| :--- | :--- | :--- |
| `_sys.query` | GET query parameters. Gets values such as `?id=123` from the URL. | `{_sys.query.id}` |
| `_sys.errors` | The per-field validation errors of the form send that was just refused. Available only on the first view after coming back, and empty when there is none ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept); server (SSR) only). | `<p data-t-if="_sys.errors.email">{_sys.errors.email}</p>` |
| `_sys.form` | The input sent, for the confirmation page. Available only on the page named in `data-t-confirm`, empty elsewhere ([confirmation page](./data-api.md#confirmation-page); server (SSR) only). | `<dd>{_sys.form.name}</dd>` |
| `_sys.formLabel` | The choices of `_sys.form` (`<select>`, radio buttons, checkboxes) as the text the visitor saw. Same as `_sys.form` for fields that are not choices ([confirmation page](./data-api.md#confirmation-page); server (SSR) only). | `<dd>{_sys.formLabel.pref}</dd>` |
| `_sys.user.role` | The login state: `admin` for the administrator, `user` for a [member](./members.md), empty when not logged in ([admin login](./auth.md#using-the-login-state-_sysuserrole); server (SSR) only). | `<a data-t-if="_sys.user.role=admin" href="/admin/">` |
| `_sys.user.id`, `_sys.user.name`, `_sys.user.email` | The ID, name and email address of the logged-in member. Empty for the administrator and when not logged in ([using who is logged in](./members.md#using-who-is-logged-in-_sysuser); server (SSR) only). | `<p data-t-if="_sys.user.name">{_sys.user.name}</p>` |
| `_sys.today` | Today's date (in the form `2026-12-11`; [the current date and time](#the-current-date-and-time)). | `?date:gte={_sys.today}` |
| `_sys.now` | The current date and time (in the form `2026-12-11T00:30:00.000Z`; [the current date and time](#the-current-date-and-time)). | `{_sys.now \| date: 'yyyy/mm/dd HH:MM'}` |

### The current date and time

`{_sys.today}` is today's date and `{_sys.now}` is the current date and time. You can use them wherever placeholders work: text, attributes, `data-t-if`, `data-t-source` and so on.

```html
<p>Schedule for {_sys.today | date: 'yyyy/mm/dd'}</p>

<!-- Events from today on -->
<link data-t-source="events" href="_sys/data/events.json?date:gte={_sys.today}&_sort=date">

<!-- Shown from December 24 -->
<p data-t-if="_sys.today:gte=2026-12-24">Holiday notice</p>
```

- **Time zone**: `_sys.today` is the date in the [site's time zone](./settings.md#settings-the-user-decides). It does not depend on the country of the server or of the visitor. `_sys.now` is in UTC, so use the [`date` pipe](./pipes.md#date) to show it.
- **Showing things by publish date**: take care with empty publish dates. Use the examples in [Date conditions](./data-api.md#date-conditions).
- **When they change**: when a page is opened, when the visitor moves to another page, and on a reload. Within one page the value is always the same. A page left open does not change when the date changes.
- **They cannot be faked**: adding `?today=...` or the like to the URL does not change `_sys.today` or `_sys.now`.
- **In forms**: the value of `<input type="hidden" name="date" value="{_sys.today}">` can be changed by the sender. When you need a time you can rely on, use [`_created_at`](./data-api.md#created-and-updated-times), which is added automatically. `<input type="date" min="{_sys.today}">` is also checked only in the browser, not by the server.
- **Static sites**: on pages exported as a static site, they stay at the time of the export ([what does not work on a static host](./deployment.md#what-does-not-work-on-a-static-host)).

### Shorthand `{?xxx}`

`{?xxx}` is a shorthand for `{_sys.query.xxx}`. It can be used not only in the `href` of `data-t-source` but anywhere placeholders are available, such as body text, attribute values, `data-t-if`, and `data-t-include`. Pipes and arithmetic work the same way.

```html
<!-- If the URL is ?q=bracify -->
<p>Search results for "{?q}"</p>          <!-- Search results for "bracify" -->
<p>{?q | uppercase}</p>                    <!-- BRACIFY -->
<a href="books.html?q={?q | default: ''}&_sort=title">Sort by title</a>
```

- If the parameter is absent, it becomes an empty string.
- **About URL encoding**: Values embedded in the query part of the `href` of `data-t-source` are URL-encoded automatically, but in ordinary attributes (such as `<a href>`) they are only HTML-escaped, not URL-encoded. Putting a value that may contain `&` or `=` into a link's query may cause it to be interpreted as separate parameters.
- The no-value `{?}` (auto binding) can only be used inside the `href` of `data-t-source` ([see below](#usage-in-data-t-source-dynamic-parameter-binding)).

### Usage in `data-t-source` (Dynamic Parameter Binding)

Inside the `href` attribute of `data-t-source`, you can dynamically embed query parameters using placeholders `{ }`. Furthermore, a shorthand notation `{?}` specific to URL parameters is available.

| Notation | Meaning | Example |
| :--- | :--- | :--- |
| `{_sys.query.xxx}` | Embed specified item (standard format) | `?id={_sys.query.id}` |
| `{?}` | **Auto Binding**. Gets a value from the URL with the same name as the key on the left | `?title={?}` |
| `{?xxx}` | **Shorthand**. Equivalent to `_sys.query.xxx` | `?title={?q}` |

### Examples in Data Source

```html
<!-- If the URL is ?title=Web&_limit=10 -->

<!-- 1. Auto Binding: Best when the key name matches the URL parameter name -->
<link data-t-source="articles" href="/_sys/data/articles.json?title={?}&_limit={?}&_sort=_created_at">

<!-- 2. Shorthand: When the URL parameter name (e.g., q) and API key name (e.g., title) differ -->
<link data-t-source="search" href="/_sys/data/articles.json?title={?q}">

<!-- 3. Standard Format: To be more explicit -->
<link data-t-source="items" href="/_sys/data/items.json?category={_sys.query.cat}">
```

## Detailed Data Information (System Properties)

In addition to values contained in the data itself (titles, IDs, etc.), you may want to know the "count" or "status" of data.
In `Bracify`, you can get this special information by adding a name starting with an underscore `_` after the data name.

| Property Name | Description | Example |
| :--- | :--- | :--- |
| `_length` | Displays the number of items in a list (array) or the length of a string. | `{articles._length} articles` |
| `_total` | The number of all records matching the filters, before `_limit` / `_offset` are applied. Use it for the total count and the "Next" check in pagination (equal to `_length` when there is no `_limit`). It is a meta property like `_length`, not a record field, and it is also available on the single object that a `_limit=1` source expands to. | `{articles._length} / {articles._total}` |
| `_mine` | Whether the member logged in created the record (`true` or `false`). Only for [data that records its creators](./members.md#change-delete-and-see-only-your-own-records). | `<a data-t-if="posts._mine" href="/post-edit.html?id={posts.id}">Edit</a>` |

`_created_at` and `_updated_at` also start with `_`, but they are fields saved with each record ([created and updated times](./data-api.md#created-and-updated-times)).

### Control Parameters (Sort & Pagination)

To control the number of data items fetched and their order, use reserved parameters starting with an underscore `_`. This prevents conflicts with normal data items (e.g., a column named `limit`).

| Parameter | Description | Example |
| :--- | :--- | :--- |
| `_limit` | Maximum number of items to fetch | `?_limit=20` |
| `_offset` | Number of items to skip (for pagination) | `?_offset=20` (starts from the 21st item) |
| `_sort` | Item name to sort by. Use `_created_at` to sort by the created time ([created and updated times](./data-api.md#created-and-updated-times)); records without the time come last. See [below](#control-parameters-sort--pagination) for the order | `?_sort=_created_at` |
| `_order` | Sort order (`asc`: ascending, `desc`: descending) | `?_order=desc` (default is `asc`) |
| `_q` | Words to search for. Only the records that contain them are returned ([keyword search](./data-api.md#keyword-search-_q-_q_in)) | `?_q={?q}` |
| `_q_in` | Fields that `_q` looks in (comma-separated) | `?_q={?q}&_q_in=title,body` |
| `_fields` | Comma-separated list of the fields to return. `id` is always kept and unknown names are ignored. The list is applied literally, so a key used by a relation (such as `author_id` for `{book.author.name}` and `{author.books._length}`) must be listed too. The embedded page data (`window.__BRACIFY_DATA__`) is projected as well, so fields you do not show stay out of the response. | `?_fields=id,title,price` |
| `_mine` | `true` keeps only what the member logged in created (only for [data that records its creators](./members.md#change-delete-and-see-only-your-own-records); other values match nothing) | `?_mine=true` |

The upper bound of `_limit` can be changed with "Max `_limit`" on the project's [settings screen](./settings.md) in Studio (an SSR-only setting). The environment variable `BRACIFY_MAX_LIMIT` takes precedence when it is set. The cap is on by default and is 1000. A larger `_limit` (for example one passed from user input with `?_limit={?_limit}`) is clamped to that value. With a cap of 1, a larger `_limit` becomes 1 and the source expands to a single object. A non-numeric or negative `_limit` (`-1`, `abc`) is clamped to the cap as well. A positive integer changes the cap, and `0` disables it (only whole numbers of 0 or more are accepted; an invalid environment variable value is not used, and the server logs a warning). It does not apply to a source that has no `_limit`.

> **Breaking change**: because the cap is now on by default, a page that passes a `_limit` above 1000 gets 1000 records. Raise it on Studio's settings screen (or with `BRACIFY_MAX_LIMIT`) if you need more.

**How `_sort` orders records**

- Records without a value come first, then numbers, then text (the reverse with `desc`). Upper and lower case letters are different, and upper case comes first (`Apple`, `Cherry`, `banana`). A field saved empty (except a number field) counts as text: it comes after numbers and before other text. An `id` made only of digits is ordered as text too: `1`, `10`, `2`.
- Without `_sort`, the server orders records by `id` as text, and local mode keeps the order written in the file. Records with the same value are also in the order of `id` on the server and in the order of the file in local mode. With `_limit`, the records shown can differ as well.
- To get the same order in both, write `_sort` with a field whose value is different in every record (such as `_sort=id`).
- [Password fields](./data-api.md#password-fields) cannot be used for sorting, except on pages only the administrator can see (the order is that without `_sort`).
- Write an `id` in the records of your data files. The server gives a new `id` to a record without one each time it imports the file, so the order changes each time too.
- `_created_at` and `_updated_at` have their own rule ([created and updated times](./data-api.md#created-and-updated-times)): records without the time are always last, and records with the same time are in the order they were saved (the reverse with `desc`).
- For [external feeds](./attributes.md#external-feeds-rss--atom), upper and lower case letters are not told apart.

### Examples of Control Parameters

```html
<!-- Example of search/sort using URL parameters -->
<link data-t-source="articles" href="/_sys/data/articles.json?_q={_sys.query.q}&_q_in=title&_sort={_sys.query._sort}&_order={_sys.query._order}&_limit={_sys.query._limit}">

<!-- Fixed category, with only page specified by parameter -->
<link data-t-source="techArticles" href="/_sys/data/articles.json?category=Tech&_limit=10&_offset={_sys.query._offset}">

<!-- The total and the "Next" check use _total (no second source that loads every record just for counting) -->
<p>{techArticles._length} / {techArticles._total}</p>
<a data-t-if="techArticles._total:gt={_sys.query._offset + 10}" href="?_offset={_sys.query._offset + 10}">Next</a>
```

### Local Directory Structure Example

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

**JSON File Example** (`_sys/data/article.json`):

```json
[
  {
    "id": 1,
    "title": "Article Title 1",
    "summary": "Article summary...",
    "published_at": "2025-12-01T10:00:00Z"
  },
  {
    "id": 2,
    "title": "Article Title 2",
    "summary": "Article summary...",
    "published_at": "2025-12-05T15:30:00Z"
  }
]
```

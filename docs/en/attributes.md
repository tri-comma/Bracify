# Custom Attribute Reference

[← Documentation index](./README.md) | Language: [日本語](../ja/attributes.md) | **English**

## Custom Attributes

### `data-t-include`

Loads an external HTML file and expands it as the content of the element. This attribute has two operation modes: **Snippet Include** and **Layout Application**.

In either mode, **the tag containing `data-t-include` itself is not deleted; its child elements (innerHTML) are replaced by the expanded result.**

---

#### Mode 1: Snippet Include

Inserts common components like headers or footers at the current location.

- **Operation**: Expands the content of the specified file directly inside the tag.
- **Example**:

    ```html
    <header data-t-include="_parts/header.html"></header>
    ```

    ↓ The content of `_parts/header.html` is expanded.

---

#### Mode 2: Layout & content

Loads a common "framework (layout)" and fills specific areas within it with its own content.

- **Operation**:
    1. Loads the template file specified by `data-t-include`.
    2. Matches `data-t-content` elements in the template with `data-t-content` elements within itself.
    3. Injects the page-side content into the specified locations on the template side.
- **Matching Rule**: Elements with matching `data-t-content` attribute values (names) become the targets for replacement. If no name is provided, it is treated as the default slot.

- **Example**:
    **Template (`_parts/layout.html`)**:

    ```html
    <div class="container">
        <h1 data-t-content="page-title">Default Title</h1>
        <main data-t-content="main-body"></main>
    </div>
    ```

    **Page using layout (`index.html`)**:

    ```html
    <body data-t-include="_parts/layout.html">
        <span data-t-content="page-title">My Profile</span>
        <div data-t-content="main-body">
            <p>Body content goes here.</p>
        </div>
    </body>
    ```

    ↓ **Result**:

    ```html
    <body>
        <div class="container">
            <h1 data-t-content="page-title">My Profile</h1>
            <main data-t-content="main-body">
                <div data-t-content="main-body">
                    <p>Body content goes here.</p>
                </div>
            </main>
        </div>
    </body>
    ```

- **Note**: Merging occurs on the server side during development server use or via File System Access API in the browser.

---

#### Dynamic Include (Path via Placeholder)

The include path can contain the placeholder `{ }`, so you can switch the file to load with a URL parameter, for example.

```html
<!-- If ?p=_parts/help.html, _parts/help.html is expanded -->
<div data-t-include="{?p}"></div>
```

- If the value is empty (e.g. the parameter is not specified) or loading is rejected by the restrictions below, nothing is expanded and the element's original content is left as is (the same applies when a circular include, the nesting limit, or the per-render include limit is hit).
- **Path restrictions**: The expanded path must stay inside the project. Paths containing `..`, paths containing the `_sys` directory, paths containing `:` (such as `C:` or `http:`), and paths starting with `\` are not loaded (same for SSR and CSR). When the name comes from the value of a `{ }`, names starting with `.` (such as `.env`) and the `mock-data.json` at the top are not loaded either. Nothing is expanded if the specified file does not exist, either.
- **Security note**: If you use a URL parameter directly as the path, visitors can insert any HTML in the project (including parts in `_parts/`). If the possible targets are known, we recommend using `data-t-if` to output a fixed-path include for each candidate.

  ```html
  <div data-t-if="_sys.query.tab=help" data-t-include="_parts/help.html"></div>
  <div data-t-if="_sys.query.tab=faq" data-t-include="_parts/faq.html"></div>
  ```

### `data-t-source`

Fetch data to display in HTML and give it a name.

- **Usage**: Specify the data URL in the `href` attribute and check any name.
- **Data URL Specification**:
  - **Recommended Format**: `_sys/data/{DataName}.json` (Relative Path)
    - This format, omitting the leading `/`, is recommended as it works in local preview (`file://`).
  - **Keys Allowed Format**: `/_sys/data/{DataName}.json` (Absolute-like Path)
    - In CSR (browser), the leading `/` is automatically ignored and treated as a relative path.
- **Data Name Restrictions**: Only **alphanumeric characters, underscores `_`, and hyphens `-`** are allowed.
  - Paths containing `..` or `/` (Directory Traversal) are **prohibited** and will not be loaded.
- **External feeds**: an RSS / Atom URL starting with `https://` can also be written ([external feeds](#external-feeds-rss--atom)).
- **Constraint**: Can only be specified in `<link>` tags.
- **Where to write it**: write it before the place that uses the data. Usually, write it in `<head>`, before `<title>`. The server and static sites put a page together from top to bottom. If the data source comes later, `{article.title}` and the like in the title may stay as written, and `data-t-list` lists and `data-t-if` elements may disappear. However, a data source that uses other data in its conditions (such as `id={book.author_id}`) is empty in local mode when it is in `<head>`, so write it in `<body>`, before the place that uses it.
- **Example**:

    ```html
    <!-- OK (Recommended): Relative Path -->
    <link data-t-source="articles" href="_sys/data/article.json">

    <!-- OK: With leading slash (treated as relative internally) -->
    <link data-t-source="users" href="/_sys/data/user.json?status=active">

    <!-- NG: Directory traversal is prohibited -->
    <link data-t-source="invalid" href="_sys/data/../../conf.json">
    ```

#### Answering 404 when there is no data (`data-t-required`)

Write `data-t-required` on a `data-t-source`, and the page counts as not found when no record matches its conditions ([`404.html`](./project-structure.md#error-pages-404html-and-500html) is returned with status 404). Pages of deleted products and articles then do not stay in search engines as empty pages. It takes no value.

```html
<!-- book.html: 404 when there is no book with this id -->
<link data-t-source="book" href="_sys/data/books.json?id={?id}&_limit=1" data-t-required>
```

- **Several data sources**: the answer is 404 when any one of them has no data. Do not write it on data the page can do without, such as related articles.
- **Pages to show even with 0 records**: do not write it on search pages, lists and the like.
- **How records are counted**: before `_limit` and `_offset` are applied. Going past the last page of a list is not a 404.
- **When the value of a condition is empty**: an empty `id` is a 404. Any other condition with an empty value counts as no condition, so it does not give a 404.
- **One-record data**: [one-record data](./data-api.md#one-record-data-site-settings-and-the-like) never gives a 404, whatever the `id`.
- **When data cannot be read**: if the database is down, a data file is broken, the `href` does not have the right form (`_sys/data/...`) and so on, the answer is 500, not 404. The same goes when this data is not found because another data source of the page could not be read. This keeps a passing failure from removing correct pages from search results. If a data file is broken but its data was imported before, that data is used. A wrong data name in the `href` is a 404, like data that does not exist. If a correct `id` gives a 404 too, check the name.
- **Where it has no effect**: on data sources in elements removed by `data-t-if`, and on [external feeds](#external-feeds-rss--atom).
- **Delete forms**: on a detail page, use [`data-t-redirect`](#data-t-redirect) to go to the list or another page. Without it, the visitor returns to the page of the deleted data, which is a 404.
- **Local mode and static sites**: some things work differently. See [Missing pages and data](./local-mode.md#missing-pages-and-data) and [What does not work on a static host](./deployment.md#what-does-not-work-on-a-static-host).

#### External feeds (RSS / Atom)

Write the URL of an RSS (2.0 or 1.0) or Atom feed that another service publishes (a YouTube channel, note or a blog, a podcast, and so on) in `href`, and its items can be used as a list of records. No account or API key is needed.

```html
<link data-t-source="videos" href="https://www.youtube.com/feeds/videos.xml?channel_id=UCxxxx&_limit=6">

<ul>
  <li data-t-list="videos">
    <a href="{videos.link}"><img src="{videos.image}" alt=""> {videos.title}</a>
    <time>{videos.published}</time>
  </li>
</ul>
```

- **How to write it**: write the feed's URL, starting with `https://` (or `http://`), in `href`. Write the URL as it is: `{ }` placeholders cannot be used (if used, the source becomes an empty list and a warning is logged).
- **Conditions**: parameters starting with `_` (`_sort`, `_order`, `_limit`, `_offset`, `_fields`, `_q`, `_q_in`) are Bracify's conditions and are removed from the URL the feed is fetched from. Any other parameter (such as `channel_id` above) is sent as part of the feed's URL. Filtering by field values is not available, but you can show only the items that contain fixed words, as in `_q=News&_q_in=title` ([keyword search](./data-api.md#keyword-search-_q-_q_in); words typed by visitors cannot be used). `{source._total}`, and `_limit=1` giving a single record, work as for other data.
- **Order**: without `_sort`, the order written in the feed (newest first for most feeds). `_sort` does not tell upper and lower case letters apart.
- **Fields**: whatever the kind of feed, each record has the fields below. A missing field is empty.

  | Field | Content | RSS 2.0 and 1.0 | Atom |
  |---|---|---|---|
  | `id` | The item's ID | `guid`, else `link`, else `item-<its position>` | `id`, else `link`, else `item-<its position>` |
  | `title` | Title (text) | `title` | `title` (HTML tags are removed when `type="html"` or `"xhtml"`) |
  | `link` | URL of the item's page | `link` | `href` of the `link` with `rel="alternate"`, else of the first `link` |
  | `published` | Publication time (ISO 8601, UTC, e.g. `2026-01-05T09:00:00.000Z`) | `pubDate`, else `dc:date` | `published`, else `updated` |
  | `updated` | Update time (ISO 8601, UTC) | `dc:date`, else `pubDate` | `updated`, else `published` |
  | `summary` | Summary (text with HTML tags removed, up to 1000 characters) | `description`, else `content:encoded`, else `media:description` | `summary`, else `content`, else `media:description` (YouTube) |
  | `image` | Image URL | see below | see below |
  | `author` | Author's name | `dc:creator`, else `author` | `name` of `author` |

  `image` is looked up in this order: `media:thumbnail` (also inside `media:group`), an image `media:content`, an image `enclosure`, `itunes:image`, then the first `<img>` of the summary or content. Only about the first 65,000 characters of the summary and of the content are searched (and the search stops after 50 images that are not `http://` or `https://`, counted over the summary and the content of an item together). URL fields (`link`, `image`) take only `http://` and `https://` URLs. `id` is kept as it is, since it may start with `tag:`, `urn:` and so on, but one starting with `javascript:`, `vbscript:` or `data:` is replaced with `item-<its position>` (so that `<a href="{source.id}">` never runs a script). Only the items directly under the feed (for RSS 2.0, directly under `channel`) are read; items nested inside an item are not.
- **Where it is fetched**: the server (SSR) and static builds (the [CLI build](./deployment.md#cli-build) and the Studio export) fetch the feed and embed it in the page. The browser never fetches another site's feed directly (most services do not allow it). When the browser (CSR) fetches data again, after a page switch for example, it gets what the server fetched from the server's `/_sys/feeds.json?href=<the href value>`.
- **Cache**: fetched content is reused without fetching again for "Feed cache (minutes)" in the [settings](./settings.md) (30 minutes by default). After that, a request gets the page with the content at hand, and the feed is fetched again in the background. Only when there is no content at hand does the request wait for the fetch (10 seconds at most for the whole fetch, redirects included). The cache is kept in a `feeds` folder in the same folder as `data.db`, and survives restarts. When it is kept in the project's `_sys`, a `feeds/` line is added to `_sys/.gitignore` so that it stays out of Git (the file is created if missing; other lines are left as they are).
- **When it cannot be fetched**: the content fetched last time is used; if there is none, an empty list. The page never fails. The reason is logged. A feed that has never been fetched is tried again by a request one minute later, without waiting for the cache time (every minute until it is fetched).
- **Local mode** (`file://`): feeds cannot be fetched and become an empty list (with a warning in the browser console). Check the display in the server preview (Studio).
- **Safety limits**: see "Fetching external feeds" in [Security](./security.md).

### Data Display (Universal Placeholder)

You can display data by writing `{datasource_name.item_name}` in the HTML text or attribute values.

- **Basic Example**:
    Specify the data source and its property (item name) to display.

    ```html
    <link data-t-source="article" href="/_sys/data/articles.json?id={?id}">
    <h1>{article.title}</h1>
    <p>{article.body}</p>
    ```

- **Displaying Nested Data**:
  You can access nested properties within an object using dot notation `.`. You can describe deep hierarchies in the same way.

  ```json
   {
    "user": {
      "name": "John Doe",
      "address": {
        "city": "New York"
      }
    }
  }
  ```

  ```html
  <p>User Name: {user.name}</p>
  <p>City: {user.address.city}</p>
  ```

- **Placeholders side by side**:
  Placeholders written with nothing between them, such as `{user.last}{user.first}`, each show their value. This also works inside attribute values.

- **Automatic data relations (lookup)**:
  When several data sources are loaded with `data-t-source`, you can follow a foreign key to related data using plain dot notation. For `article.category`, if the object has no `category` property but has `category_id` (or `categoryId`), Bracify automatically finds the record whose `id` matches in the data source named after the plural of `category` (`categories`). No extra attributes or syntax are needed.

  ```html
  <link data-t-source="articles" href="/_sys/data/articles.json">
  <link data-t-source="categories" href="/_sys/data/categories.json">

  <!-- articles: [{ "id": 1, "title": "Hello", "category_id": 2 }] -->
  <!-- categories: [{ "id": 2, "name": "Tech" }] -->
  <ul>
    <li data-t-list="articles">{articles.title} ({articles.category.name})</li>
  </ul>
  ```

  The reverse direction (the books of an author) and parents and children within the same data work the same way.

  ```html
  <link data-t-source="authors" href="_sys/data/authors.json">
  <link data-t-source="books" href="_sys/data/books.json">
  <link data-t-source="categories" href="_sys/data/categories.json">

  <!-- authors: [{ "id": 1, "name": "Mori" }] -->
  <!-- books: [{ "id": 1, "title": "Lighthouse", "author_id": 1 }] -->
  <div data-t-list="authors">
    <h2>{authors.name} ({authors.books._length} books)</h2>
    <ul>
      <li data-t-list="authors.books">{authors.books.title}</li>
    </ul>
  </div>

  <!-- categories: [{ "id": 1, "name": "Books" }, { "id": 2, "name": "Novels", "parent_id": 1 }] -->
  <ul>
    <li data-t-list="categories">{categories.name} (parent: {categories.parent.name}, children: {categories.children._length})</li>
  </ul>
  ```

  | You write | It means |
  | :--- | :--- |
  | `books.author` | The author whose `id` equals the `author_id` of the book |
  | `authors.books` | The list of books whose `author_id` equals the `id` of the author (an empty list when there are none, with a `_length` of `0`) |
  | `categories.parent` | The record of the same data whose `id` equals the `parent_id` |
  | `categories.children` | The list of the records of the same data whose `parent_id` equals the `id` |

  **How names are matched**: it works when the names match and the data is loaded without conditions (`<link data-t-source="authors" href="_sys/data/authors.json">` for `author_id`).

  - From the `author` of `author_id`, the data source names `authors` (`s`), `es`, (for names ending in `y`) `ies`, and finally `author` itself are tried in this order; the first one that exists is used, and later candidates are not tried even if it has no matching record. The reverse direction is the opposite.
  - The foreign key is named `author_id` or `authorId`. It is compared with `id` as a string. In the reverse direction and for parents and children, empty values and arrays saved by a multiple choice are linked to nothing.
  - A real `category` property on the object always takes precedence.

  **Notes**

  - **Only the loaded data is counted**: if the `books` data source has conditions or a `_limit`, `{authors.books._length}` is the number among those. When you write `_fields`, include `author_id`. The loaded records are [in the page source](./security.md) even when only the number is shown.
  - A list is not displayed by `{authors.books}`. Use `_length` or `data-t-list`.
  - Start `authors.books` and `categories.parent` from the name of the row. Inside `data-t-scope="author"` too, write `{author.books._length}` (`{books._length}` is the number of all `books`).
  - Chains such as `article.category.section.name` work, and the whole related record can be used in `data-t-scope="article.category"` or `data-t-if="article.category"`. It works in `{ }`, `data-t-if`, `data-t-list`, `data-t-scope` and attribute bindings, identically in SSR and CSR.
  - Form auto-binding (prefilling inputs by `name`) does NOT follow relations; use the foreign key field instead (e.g. `name="category_id"`).
  - **When nothing is shown**: check that the related data is loaded before the place that uses it. The result is also empty, not `0`, when there are books but none of them has an `author_id` field (the same goes for `children` when no record has a `parent_id` field). The reason appears in the server log (in Studio, "Help" > "Show log" in the menu), in the export warnings, and in the browser console in local mode.

  **Loading under another name, and two foreign keys**

  - When no data source has a matching name, the data name in the `href` is used (`books` for `_sys/data/books.json`). Only a data source that is not narrowed down (no conditions, or only `_sort` / `_order`) is used this way. To use `{book.author.books._length}` in a `book.html` that loads a single record, load `books` without conditions too. When there are records that must not be seen, such as drafts, keep the conditions and load them under the name `books` (`books.json?status=published`).
  - `parent` and `children` do not look in a data source with `id`, `_limit` or `_offset`. On a page that has data named `children`, `categories.children` means that data.
  - The row itself may have any name and conditions (`{countryFilter.books._length}` if the authors are loaded as `countryFilter`). To use narrowed-down books, write the name of that data source (`{authors.newBooks._length}`).
  - With two foreign keys, `author_id` and `editor_id`, add `<link data-t-source="editors" href="_sys/data/authors.json">`. `{books.editor.name}` and `{editors.books._length}` use `editor_id` (while no book has an `editor_id` field at all, `editors.books` uses `author_id`). For a key such as `manager_id` that points to the same data, load it as `managers`.

- **Numeric Calculations (Arithmetic)**:
  You can perform arithmetic operations (`+`, `-`, `*`, `/`, `%`) and use parentheses `()` inside placeholders `{ }` to calculate numeric values without writing JavaScript. Combine data values and numeric literals, and pass the result to subsequent pipes (`|`).

  ```html
  <!-- Variable addition (next pagination offset) -->
  <a href="?_offset={_sys.query._offset + 10}">Next</a>

  <!-- Multiplication combined with a pipe (tax / total display) -->
  <span>Total: {item.price * 1.1 | number} 円</span>

  <!-- Precedence with parentheses -->
  <span>Total: {(item.price + item.shipping) * item.qty}</span>
  ```

  - Variables in the expression (e.g. `item.price`) are automatically resolved from the data. Undefined, `null`, or non-numeric values are safely treated as `0`, so rendering is never interrupted by an error.
  - Division/modulo by `0` returns `0`.

- **Displaying List Indices**:
  For each element iterated by `data-t-list`, a zero-based index `_index` is automatically injected. Add `+ 1` to correct to a one-based index.

  ```html
  <ul>
    <li data-t-list="projects">No. {projects._index + 1}: {projects.title}</li>
  </ul>
  ```

- **Escaping Placeholders**:
  If you want to display the placeholder notation as is without evaluating it, place a backslash `\` before the opening curly brace.

  ```html
  <code>\{user.name\}</code> <!-- Result: {user.name} -->
  <code>C:\\temp</code> <!-- Result: C:\temp (write a literal backslash as \\) -->
  ```

- **When a value does not exist**:
  When the data itself exists (a `data-t-source`, a `data-t-scope`, or the current `data-t-list` item) but the field or related record is missing (e.g. `{book.author.name}` for a deleted author), the placeholder renders as an **empty string**, in both text and attributes (`class="s-{book.status}"` becomes `class="s-"`). Use `data-t-if` to control what is displayed. `{...}` is left as-is only when the data itself is not available (an unloaded or undefined source/scope). [Check](./studio.md#check) in Studio finds mistyped names.
  - `{?x}` / `{_sys.query.x}` with an absent URL parameter also render empty (`_sys` is always available). A `data-t-scope` on a missing related record (e.g. `data-t-scope="book.author"`) is a valid empty scope, so its inner placeholders render empty.
  - **Filter value limitation**: in a `data-t-source` `href`, a filter value that contains both `{` and `}` (e.g. searching for a book titled `{foo}` with `?title={foo}`) is treated as an unresolved placeholder and the filter is ignored (SSR and CSR). In a [keyword search](./data-api.md#keyword-search-_q-_q_in) (`_q={?q}`), a `{` and a `}` typed by a visitor are searched for as characters.

## List Display (`data-t-list`)

If there are multiple data items you want to display, you must specify `data-t-list="Data Source Name"` on the element (range) you want to repeat.

```html
  <link data-t-source="articles" href="/_sys/data/articles.json">
  <ul>
    <li data-t-list="articles">
      <h3>{articles.title}</h3>
    </li>
  </ul>
```

### Embedding Data into Attributes (Universal Placeholder)

In all standard attributes (`href`, `src`, `class`, `value`, `style`, etc.), you can directly embed data by writing placeholders `{ }`.

- **Usage Example**:

    ```html
    <img src="{article.thumbnail}" alt="{article.title}">
    <a href="/post/{article.id}" class="btn {article.category}">View Details</a>
    <div style="background-color: {user.color}; height: {progress}%;"></div>
    ```

- **Limit**: To avoid interference with JavaScript syntax, **placeholders cannot be used inside event handler attributes (`onclick`, `onchange`, etc.).** See "[Avoiding Placeholder Interference](#avoiding-placeholder-interference-and-limitations)" below.

### Avoiding Placeholder Interference and Limitations

Bracify's placeholders `{ }` can be used in HTML attributes and text nodes. However, to prevent interference with JavaScript or CSS code (syntax using curly braces), **expansion is disabled** in the following locations:

- **Where expansion does NOT occur**:
  - Inside `<script>` tags (also in `<svg>` and `<math>`).
  - Inside `<style>` tags (also in `<svg>` and `<math>`).
  - Inside event handler attributes (all attributes starting with `on`, such as `onclick`, `onmouseover`, `onsubmit`).

Inside `<xmp>`, `<iframe>`, `<noembed>` and `<noframes>`, and in attributes inside `<noscript>`, `{ }` works, but a part of the value that is the same as the end tag of that element (such as `</xmp>` or `</noscript>`) is shown with a space after `<`, as `< /xmp>`, so that the element does not end there. Nothing else in the value changes. To show code exactly as it is, use `<pre>`.

#### Recommended Pattern: Using data in event handlers

If you want to use dynamic data within an event handler (JavaScript), we recommend the pattern of **embedding the data in a `data-` attribute and referencing it via `this.dataset`** instead of writing `{ }` directly.

```html
<!-- NOT recommended (will not work) -->
<button onclick="alert('ID: {article.id}')">Show</button>

<!-- RECOMMENDED pattern -->
<button data-id="{article.id}" onclick="alert('ID: ' + this.dataset.id)">Show</button>
```

By using this method, the Bracify template engine and standard browser JavaScript syntax can coexist safely.

### Automatic Binding of Form Elements

If a `name` attribute is specified for `input`, `select`, or `textarea` elements, `Bracify` automatically binds (displays) the value from the appropriate data source. Users do not need to manually specify `value` or placeholders.

- **Priority for Automatic Binding**:
    1. **Values of a refused send**: after a form send is refused and the visitor comes back, the values sent are filled in, the first time only (not `type="password"` or `type="file"`; [showing input errors](data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).
    2. **Current data context**: Sets the value from the properties of data specified by `data-t-scope`, etc. (`type="password"` inputs are empty except on pages only the administrator can see; [password fields](data-api.md#password-fields)).
    3. **URL Parameters (`_sys.query`)**: If there is an item with the same name as `name` in the page URL's query parameters, that value is set. If a parameter is repeated (`?tag=a&tag=b`), the last value is used (in both SSR and CSR). Password inputs are never filled from the URL.

- **Specifying Data with `data-t-scope`**:
    By writing `data-t-scope="article"` on a container element (`div`, `form`, etc.), you can specify the "default data source" within that element. As a result, the internal `name="title"` will automatically refer to `article.title`.

- **Example (Search Form)**:

    ```html
    <!-- If the URL is ?title=Web, value="Web" is automatically set -->
    <input type="text" name="title" placeholder="Search articles...">
    ```

- **Example (Edit Form)**:

    ```html
    <!-- title and content from article data are automatically set in each field -->
    <form data-t-scope="article" method="POST" action="/_sys/data/article.json?_method=PUT">
      <input type="hidden" name="id">
      <input type="text" name="title">
      <textarea name="content"></textarea>
    </form>
    ```

- **Automatic Selection for Select Boxes**:
    The `selected` attribute is automatically added to `<option>` elements whose `value` matches the value bound to the `<select>` tag. This also applies to options generated by `data-t-list`.

### `data-t-if`

Displays or hides elements based on conditions. The element is displayed if the data value exists (`true`, non-null, non-zero, non-empty string).

- **Specification**: Specify the name of the data item to be evaluated.
- **Example**:

    ```html
    <!-- Displayed only if user.is_login is true -->
    <div data-t-if="user.is_login">
      Welcome, <span>{user.name}</span>!
    </div>
    ```

    ↓ **Result (if `user.is_login` is true)**

    ```html
    <div>
      Welcome, <span>John Doe</span>!
    </div>
    ```

    ↓ **Result (if `user.is_login` is false)**

    ```html
    <!-- The element itself is not output -->
    ```

    **Note (Negative Condition / Else)**:
    By adding `!` at the beginning, you can specify conditions for when the "value does not exist (false)". Use this instead of `else`.

    ```html
    <!-- Displayed only if user.is_login is false -->
    <div data-t-if="!user.is_login">
      <a href="/login.html">Please log in</a>
    </div>
    ```

    **Comparison and Logical Operations (Data API Style)**:
    You can specify more detailed conditions using the same syntax as Data API query parameters.

    - **Comparison Operators**: Uses the same notation as the [Data Access API Operators](data-api.md#operators) (`=`, `:ne=`, `:gt=`, etc.).
    - **Logical Operations (AND/OR)**: Space separation represents **AND**, and comma separation in values represents **OR**.
    - **Using Variables**: By enclosing in `{ }`, you can use data values in conditions. [Arithmetic](#data-display-universal-placeholder) is also available inside `{ }` (e.g. `articles._total:gt={_sys.query._offset + 10}`).
    - **Single Key**: If you write only a key without operators, it determines the presence (truthiness) of that value as before.

    ```html
    <!-- Status is published (status == 'published') -->
    <span data-t-if="status=published">Published</span>

    <!-- Price is 1000 or more AND stock is greater than 0 (price >= 1000 AND stock > 0) -->
    <div data-t-if="price:gte=1000 stock:gt=0">
      Popular Item (In Stock)
    </div>

    <!-- Role is admin OR editor (role == 'admin' OR role == 'editor') -->
    <button data-t-if="role=admin,editor">Edit</button>

    <!-- User ID matches the article's author ID (user.id == post.author_id) -->
    <div data-t-if="user.id={post.author_id}">
      <a href="/edit">Edit Article</a>
    </div>

    <!-- Shown when the publish date has come. The first article.publish_on means "the publish date is not empty" -->
    <span data-t-if="article.publish_on article.publish_on:lte={_sys.today}">Published</span>

    <!-- Show "Next" only when there is a next page. articles is a source with _limit=10, and _total is the count before _limit / _offset (count > current offset + 10) -->
    <a data-t-if="articles._total:gt={_sys.query._offset + 10}" href="?_offset={_sys.query._offset + 10}">Next</a>
    ```

    For notes on showing things by date (an empty date matches `:lte`), see [Date conditions](./data-api.md#date-conditions). `data-t-if` only removes the display: the data that was loaded is still in the page source. Keep data that must not be seen from being loaded with the conditions of `data-t-source`.

### `data-t-redirect`

Specifies the transition destination URL after a process (such as form submission) is successfully completed.

- **Specification**: Specify the relative or absolute path of the destination.
- **Target Tag**: `form` tag.
- **Operation**: After the server completes the process, it redirects with a 302 status to the specified path. If not specified, it reloads the current page. It is not used when a send is refused (an input error and so on): the visitor goes back to the page the form was sent from (it is used only when there is no `Referer`). On a form with `data-t-confirm`, it is used after the confirmation page saves.
- **Destination rules**: Relative paths are resolved against the page containing the form. Only same-origin destinations are allowed; anything else falls back to the form page, or `/`.

### `data-t-access`

Decides who, besides the administrator, may send the form in production mode. Without it, only the administrator can.

- **Target Tag**: a `form` whose destination is `/_sys/data/<entity>.json`.
- **Values**:

| Value | Who can send | Forms it works on |
|---|---|---|
| `public` | Anyone ([forms anyone can send](./auth.md#forms-anyone-can-send-data-t-accesspublic)) | Create, update, delete |
| `user` | Members ([member-only forms](./members.md#member-only-forms)) | Create |
| `owner` | The member who created the record ([change, delete and see only your own records](./members.md#change-delete-and-see-only-your-own-records)) | Update, delete |

### `data-t-read`

Limits who can see the data to `owner` (members see only the records they created) or `admin` (the administrator only). Without it, everyone who can see a page that loads the data sees it.

- **Target Tag**: a `form` whose destination is `/_sys/data/<entity>.json` (`GET` too), or a `<link data-t-source>` (written in any one of them, it applies to all of the data).
- **Operation**: values other than `owner` and `admin` are treated as `admin` ([rules for what can be seen](./members.md#rules-for-what-can-be-seen-data-t-read)).

### `data-t-confirm`

Shows a confirmation page before saving ([confirmation page](./data-api.md#confirmation-page)).

- **Specification**: the relative or absolute path of the confirmation page (resolved like `data-t-redirect`, same origin only).
- **Target Tag**: a create (`POST`) `form` whose destination is `/_sys/data/<entity>.json`.
- **Operation**: the send is only validated, the input is kept on the server for up to 30 minutes, and the visitor goes to the confirmation page. Saving happens when the confirmation page's `?_confirm=1` form is sent, followed by `data-t-redirect`. Ignored on forms that send files.

### `data-t-message`

Sets the sentence shown when the server-side validation of a field fails.

- **Target tags**: `input`, `select`, `textarea`.
- **Operation**: for any violation on that field, this sentence is used instead of Bracify's default one (in both `{_sys.errors.<field>}` and `{_sys.query.error}`).

```html
<input name="tel" pattern="[0-9-]+" data-t-message="Use digits and hyphens for the phone number.">
```


### `data-t-notify`

Tells you about what a form saved ([inbox and notifications](./notify.md)).

- **Target tag**: a `form` tag that saves to `/_sys/data/<entity>.json`
- **Behavior**: when a create (`POST`) to that entity is saved, the time it was received is recorded in `received_at`, and the email notification and the webhook (when set up) are sent. It works per entity: every create to the entity notifies.

### `data-t-autoreply`

Sends the sender an auto-reply mail ([auto-reply to the sender](./notify.md#auto-reply-to-the-sender-data-t-autoreply)).

- **Target tag**: a `form` tag that also has `data-t-notify`
- **Behavior**: sends the subject and text chosen on the settings screen to the address sent in the form's first `type="email"` field. It never contains what was sent, and at most 3 go to the same address a day. Without a mail account set up it does nothing.

## Forms and Data Saving (Postback)

You can create and update data using standard `<form>` tags. Bracify works with browser-standard **postbacks (submissions involving page transitions)** without using asynchronous JavaScript (fetch).

- **Automatic Handling**: Specify the destination in the `action` attribute (e.g., `/_sys/data/xxxxx.json`) and send using `method="POST"` (to update, use `action="/_sys/data/xxxxx.json?_method=PUT"` plus `<input type="hidden" name="id">`; browser `<form>` elements cannot send `PUT`). An update is partial: fields not in the form keep their stored values (see [Partial update](data-api.md#partial-update-put)). Updating [one-record data](data-api.md#one-record-data-site-settings-and-the-like) such as site settings needs no `id` field.
- **Resolving `action`**: the browser resolves a form's `action` relative to the page. In a page inside a folder (for example `posts/edit.html`), write it from the root as `/_sys/data/<entity>.json`; a relative `_sys/data/...` is posted to `/<folder>/_sys/data/...` and is not found. Local mode, opened over `file://`, saves forms written this way too, so the relative form is not needed.
- **Files**: to save files with `<input type="file">`, add `enctype="multipart/form-data"` to the form ([file uploads](./files.md)).
- **Redirect (PRG Pattern)**: Once saved on the server, it automatically redirects to the URL specified by `data-t-redirect` or the original page. This prevents "form resubmission" and allows for safe navigation.
- **Data Binding (Initial values)**: By specifying `data-t-scope` on the `<form>` tag, you can set existing data as default values for input fields.
- **Input Items**: The `name` attribute of `<input>` and `<textarea>` becomes the data item name (property).
- **Server-side validation**: the constraints written in the form (`required` / `maxlength` / `minlength` / `min` / `max` / `pattern` / `type="email"` / `type="date"` / `select` and `radio` options) are also enforced on the server (see "[Server-side validation](data-api.md#server-side-validation)" under the [form handler](data-api.md#data-saving-processing-form-handler)). On failure nothing is saved and the user is sent back to the page the form was sent from with `?error=message`, with the input kept; show the messages with `{_sys.query.error}` (all of them) and `{_sys.errors.<field>}` (per field) ([showing input errors](data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).
- **Who can write (production mode)**: in production mode, writes are refused unless you are logged in as the administrator. Add `data-t-access="public"` to forms that anyone may send, such as a contact form (`<form method="POST" action="/_sys/data/contacts.json" data-t-access="public">`; see [Admin login and write protection](auth.md#forms-anyone-can-send-data-t-accesspublic)). Add `data-t-access="user"` to forms that only members may send ([member-only forms](members.md#member-only-forms)). Add `data-t-access="owner"` to forms with which members edit and delete only their own records ([`data-t-access`](#data-t-access)).
- **Local mode (`file://`)**: when it is opened in Chrome or Edge with a folder selected, the same forms are saved to `_sys/data/<entity>.json` on your computer. Some forms, such as those with passwords or files, are not saved ([saving forms in local mode](./local-mode.md#saving-forms)). Static sites cannot save.

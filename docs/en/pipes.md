# Processing Filters (Pipes) Reference

[← Documentation index](./README.md) | Language: [日本語](../ja/pipes.md) | **English**

## Processing Filters (Pipes)

You can use processing filters (formal name: pipes) `|` when displaying data.

### Basic Syntax

```html
<p>Updated: { article.updated_at | date: 'yyyy/mm/dd HH:MM' }</p>
<span>Price: { product.price | currency }</span>
<span>Status: { article.is_published | ternary: 'Published', 'Draft' }</span>
<span>Nickname: { user.nickname | default: 'Anonymous' }</span>
<span>Summary: { article.summary | truncate: 10 | uppercase }</span>
```

↓ **Result** (when `article.summary` is `"Bracify is simple"`)

```html
<p>Updated: 2025/12/10 14:05</p>
<span>Price: $1,500.00</span>
<span>Status: Draft</span>
<span>Nickname: Anonymous</span>
<span>Summary: BRACIFY...</span>
```

### Pipe Syntax

```text
{ data_name.item_name | filter_name }
{ data_name.item_name | filter_name: argument }
{ data_name.item_name | filter_name: 'argument1', 'argument2' }
{ data_name.item_name | filter_name1 | filter_name2: 'argument' }   ← chaining (applied left to right)
```

- Everything after the first `:` following a filter name is treated as its arguments. Multiple arguments are separated by `,`.
- Arguments can be wrapped in `'...'` or `"..."`. Inside quotes, `:` `,` and `|` are not treated as separators. Numeric arguments don't need quotes (e.g. `truncate: 20`).
- **Arguments cannot contain `}`** (it would be interpreted as the end of the placeholder).
- Multiple filters can be chained with `|`. The output of the previous filter becomes the input of the next one (applied left to right). Only [`lines` and `markdown`](#what-lines-and-markdown-have-in-common) always work last, wherever they are written.
- Pipes can also be applied to the result of an arithmetic expression: `{ item.price * 1.1 | currency }`

### A Note on Timing

Pipes are applied only after the target data has finished loading. While the data is not yet loaded, the `{ ... }` placeholder remains as-is on the page and is replaced with the correct value once loading completes. To take advantage of this, place `data-t-source` as early as possible relative to where it's used (recommended: a `<link data-t-source>` in `<head>`).

## Standard Filters (Built-in Pipes)

### `date`

Outputs date data (date type) as text in the specified format.

- **Syntax**: `{ item_name | date: 'format' }`
- **Format Specifications**:
  - `yyyy`: 4-digit year
  - `mm`: 2-digit month
  - `dd`: 2-digit day
  - `HH`: 2-digit hour (24-hour)
  - `MM`: 2-digit minute
  - `SS`: 2-digit second
- **Note**: `mm` (lowercase, month) and `MM` (uppercase, minute) are case-sensitive and distinct.
- Example: `{ article.updated_at | date: 'yyyy/mm/dd HH:MM' }` → `2025/12/10 14:05`

Dates and times are shown in the [site's time zone](./settings.md#settings-the-user-decides). They do not depend on the country of the server or of the visitor.

| Value | How it is shown | Example (site in `Asia/Tokyo`) |
| :--- | :--- | :--- |
| A date and time with an offset (`Z`, `+09:00` and so on; also [`_created_at`](./data-api.md#created-and-updated-times) and `_sys.now`) | Converted to the site's time zone | `2026-12-11T00:30:00Z` → `2026/12/11 09:30` |
| A date and time without an offset (such as the value of `<input type="datetime-local">`) | As written | `2026-12-11T09:00` → `2026/12/11 09:00` |
| Only a date (the value of `<input type="date">`, `2026/12/11` and so on) | As written, with the time `00:00` | `2026-12-11` → `2026/12/11 00:00` |
| A number (milliseconds since 1970) | Converted to the site's time zone | `1700000000000` → `2023/11/15 07:13` |
| Text that cannot be read as a date | Shown as it is | `TBD` → `TBD` |
| Empty or missing | Empty | |

An offset is read only at the **end** of the date and time. Write it as `Z`, `UTC` or `GMT`, or as `+09:00` or `+0900` after the time (for example `2026-12-11T09:00:00+09:00`). With an offset in the middle (`Fri Dec 11 09:00:00 UTC 2026`) or an offset of one digit (`+9`), what is shown may depend on the server or the visitor's device. The same goes for an offset in a value longer than 100 characters.

### `number`

Outputs numbers in "3-digit comma separated" format.

- **Syntax**: `{ item_name | number }`

### `currency`

Outputs numbers formatted as currency.

- **Syntax**: `{ item_name | currency }` / `{ item_name | currency: 'currency_code' }`
- The currency code follows ISO 4217 (e.g. `USD`, `EUR`). If omitted, `JPY` is used.
- Example: `{ product.price | currency }` → `¥1,500`
- Example: `{ product.price | currency: 'USD' }` → `$1,500.00`

### `uppercase` / `lowercase`

Converts a string to uppercase or lowercase.

- **Syntax**: `{ item_name | uppercase }` / `{ item_name | lowercase }`
- Example: `{ user.code | uppercase }` → `ABC-001`

### `truncate`

Truncates a string to the specified length, appending `...` if it was shortened.

- **Syntax**: `{ item_name | truncate: length }`
- The truncated string, including `...`, fits within the specified length (e.g. with `truncate: 10`, `Bracify is simple` → `Bracify...` (10 characters)).
- If the specified length is 3 or less, `...` is not appended — only the first `length` characters are output.
- If the value is already within the specified length, it is output unchanged.

### `default`

Specifies a fallback value to display when the value is empty (`undefined`, `null`, or an empty string).

- **Syntax**: `{ item_name | default: 'fallback' }`
- `0` and `false` are not considered "empty" and are output as-is.
- Example: `{ user.nickname | default: 'Anonymous' }`

### `ternary`

Switches the displayed string based on a boolean condition.

- **Syntax**: `{ item_name | ternary: 'value_if_true', 'value_if_false' }`
- Truthiness is evaluated using the same rules as [`data-t-if`](attributes.md#data-t-if) (`false`, `0`, `""`, `null`, `undefined`, empty arrays, and empty objects are falsy). Note that the strings `"false"` and `"0"` are truthy.
- If the false-case argument is omitted, an empty string is output.
- Example: `{ article.is_published | ternary: 'Published', 'Draft' }`

### `json`

Outputs data as a formatted JSON string. Useful for debugging or using data directly in JavaScript.

- **Syntax**: `{ item_name | json }`

### `lines`

Shows the line breaks of a text as line breaks on the page. Use it for text that should look the way it was typed, such as a contact message or a comment.

- **Syntax**: `{ item_name | lines }`

```html
<p>{ contact.message | lines }</p>
```

↓ **Result** (for a text of two lines)

```html
<p>Please send me the brochure.<br>Thank you.</p>
```

- One line break becomes one `<br>`. Blank lines are kept as they were typed. Blank lines at the start and the end of the text are removed.
- It works inside any tag that can hold text, such as `<p>`, `<div>`, `<td>` and `<span>`.
- For text written by visitors, prefer `lines` to `markdown`: they cannot make links or headings, and the text looks the way it was typed.

### `markdown`

Shows a text as the body of a page, with headings, lists, links and so on. The notation is the following small part of Markdown only.

- **Syntax**: `{ item_name | markdown }`

```html
<h1>{ article.title }</h1>
<div>{ article.body | markdown }</div>
```

| Text typed | Shown as |
| :--- | :--- |
| Lines written one after another | One paragraph (`<p>`). A line break inside it stays a line break (`<br>`) |
| A blank line | Separates paragraphs (several in a row are the same as one) |
| `# Heading`, `## Smaller heading` (a space after the marks) | A heading, one level down: `#` is `<h2>`, `##` is `<h3>`, and so on (to `<h6>`). `<h1>` is for the title of the page, so a text never makes one |
| `- Apple` or `* Apple` (a space after the mark) | A list. One line is one item. Indented lines do not make a nested list |
| `**important**` | Bold (`<strong>`), closed on the same line |
| `[About us](about.html)` | A link, written on one line |

- **Every other mark is shown as typed** (numbers such as `1.`, `*one star*`, `>`, `` ` ``, tables, `---`, the full-width `＃` and so on). HTML tags are shown as text too.
- **A link can go to** a URL that starts with `https://`, `http://`, `mailto:` or `tel:`, or to a place in the site (`about.html`, `/contact.html`, `#access` and so on). Anything with a space, starting with `//`, or of another kind such as `javascript:` does not become a link and is shown as typed. `http://` and `https://` links get `rel="nofollow ugc noopener"` (a sign that the writer is not vouched for, so search engines do not take the link as a recommendation).
- **Images are not shown**. `![text](URL)` stays text (a `!` right before `[` keeps it from becoming a link too), because an image from another site inside a text would tell that site about the people who view the page. Show images with a [file field](./files.md) and `<img>`.
- Write it directly inside a tag that can hold paragraphs, such as `<div>`, `<article>`, `<section>`, `<li>` or `<td>`. Inside `<p>`, headings, `<span>`, `<button>` and so on, only bold, links and line breaks work, and the marks of headings and lists stay as text.

### What `lines` and `markdown` have in common

- **HTML in the text never runs**. Whoever wrote the text, only the tags listed above come out. `{ }` in the text is not replaced with data either; it is shown as text.
- **In attributes and places that cannot hold tags, they do nothing**. In an attribute such as `title="{ x | markdown }"`, in `<title>`, `<textarea>`, `<option>`, `<select>` and SVG text, and in `data-t-if` and the like, the original text is used as it is (marks and line breaks included). For `<meta name="description">`, keep a separate field with a short text without marks.
- **Inside `<noscript>`, `<iframe>` and the like**, they show nothing, in attributes too.
- **Inside `<a>` and `<button>`**, a link becomes its text only (a link cannot hold another link).
- **With other filters**, the text is turned into HTML last, wherever the filter is written. `{ x | markdown | truncate: 100 }` and `{ x | truncate: 100 | markdown }` give the same result (`truncate` counts the marks as characters too). With `uppercase` or `lowercase`, the URLs of links change too and may stop working. With both `lines` and `markdown`, `markdown` is used.
- **Kinds of values**: an empty or missing item shows nothing. A number is treated as text. A list (array) or an object shows nothing.
- **Very long texts**: to keep pages from getting heavy, a text that would take the number of tags (line breaks, paragraphs, list items, bold, links and so on) over 2,000 for one text, or over 20,000 in total for one page, is not converted and is shown as the original text. The total for the page is counted from the top, so with many long texts the later ones stay as they are.

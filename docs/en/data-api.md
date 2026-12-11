# Data API (Saving and Filtering Data)

[← Documentation index](./README.md) | Language: [日本語](../ja/data-api.md) | **English**

## Data Saving Processing (Form Handler)

Bracify does not provide data externally (API). All resources under `/_sys` are hidden, except for the following endpoints that act as handlers for form submissions.

```text
POST /_sys/data/{entity}.json
```

In production mode, writes are refused unless you are logged in as the administrator (forms go back with `?error=`, anything else gets a 401). Forms that anyone may send are opened with `data-t-access="public"` ([Admin login and write protection](./auth.md)). Development mode (the Studio preview) does not refuse them, and logs a warning instead. Public writes automatically get [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) (a rate limit, a honeypot, a minimum time before sending and a record cap).

This endpoint cannot be accessed directly via `GET` from a browser (403 Forbidden). It is only available as a form `action`.

### Data Operations
Data operations are performed via HTTP requests, but the response is always a "redirect to a page".

| Method | Action | Description |
| :--- | :--- | :--- |
| `POST` | Create | Creates new data. An `id` that already exists is refused, not overwritten (overwriting is `PUT` only). |
| `PUT` | Update | Rewrites **only the submitted fields** of the record identified by `id` (a partial update: fields that are not submitted are kept; a record is created if the `id` does not exist). |
| `DELETE`| Delete | Deletes specified data. |

Standard `<form>` elements can only send `GET` / `POST`, so a `POST` with `_method=PUT` or `_method=DELETE` in the query string is handled as that method (e.g. `<form method="POST" action="/_sys/data/article.json?id=1&_method=DELETE">`).

A `DELETE` requires at least one data filter (such as `id`). A `DELETE` without a filter (including one with only `_limit` and similar parameters) is rejected with 400 so that it can never wipe the whole entity.

The reserved read parameters (`_limit` / `_offset` / `_sort` / `_order` / `_fields`), the `_total` count and the cap on `_limit` ([settings](./settings.md)) are described in [System Variables](./system-variables.md).

### Partial update (`PUT`)

`PUT` requires the target `id` (`?id=` in the query or an `id` field in the form). `PUT` is a **partial update**: it rewrites only the submitted fields and keeps the stored value of every field that is not submitted. An edit form only needs the fields you want to change.

```html
<!-- A button that unpublishes an article. The title and body are not lost -->
<form method="POST" action="/_sys/data/articles.json?_method=PUT">
  <input type="hidden" name="id" value="{article.id}">
  <input type="hidden" name="status" value="draft">
  <button type="submit">Unpublish</button>
</form>
```

- **Clearing a value**: submitting an empty text (or similar) field stores an empty string. Submitting an empty number field (`type="number"` / `"range"`) removes that field.
- **Unchecked fields**: browsers send nothing for an unchecked `checkbox`, or for a `checkbox` group, `<select multiple>` or `radio` with nothing selected. So Bracify adds an `<input type="hidden" name="data-t-fields">` holding the list of the form's field names to every `?_method=PUT` write form (in SSR and CSR alike; it is not added when the form already has one). A field in that list that was not submitted is treated as cleared: a single `checkbox` becomes `false`, anything else is removed. Fields that `data-t-if` did not render and `disabled` fields are not in the list, so their stored values are kept.
- **Nested fields**: for dot-notation fields such as `meta.isbn`, only the submitted child fields are rewritten and the other children are kept. Arrays are replaced as a whole.
- **Submissions without the list**: with JSON, or any submission without `data-t-fields`, every field that is not submitted is kept. To clear a value with JSON, send an empty string for text, an empty string for a number (the field is removed) and `false` for a `checkbox`.
- **Validation**: only the submitted fields and the fields the list shows as cleared are validated (see [Server-side validation](#server-side-validation)). A field that is neither submitted nor in the list keeps its stored value, so `required` is not checked for it either.

> **Breaking change**: in earlier versions `PUT` replaced the whole record, and fields missing from the form were dropped from the saved record. If you left a field out of a form on purpose to delete it, put it in the form and submit it empty instead (an empty number field, an unchecked `checkbox`).

### Server-side validation

On `POST` / `PUT` the body (including nested `a.b` names) is checked before saving against the constraints derived from the project's forms. Requests that bypass the browser (e.g. `curl`) are held to the same constraints.

- **Constraints enforced**: `required`, `maxlength`, `minlength`, `min` / `max` for `type="number"` / `type="range"`, `pattern` (full match; dangerous patterns with nested quantifiers are skipped and values over 1000 characters are rejected), `type="email"`, `type="date"` (`YYYY-MM-DD`), and the options of `<select>` and `radio`.
- **Which forms count**: forms whose `action` is the entity's `_sys/data/<entity>.json` and whose `method` is `POST` (or `PUT`). Fields inside `data-t-include` partials are included. When a layout's `<form>` wraps a page's `data-t-content` slots, the fields are read from the form after the slots are filled (also for `<body data-t-include>`). A layout file that pages fill with slots is not counted as a form on its own; a layout that no page uses, or that is reached only through dynamic `{ }` include paths, is counted as a form of its own as before. `GET` forms (e.g. search) and `_method=DELETE` forms are ignored. Every HTML file of the project counts (except `_sys`, dot-folders and `node_modules`), so a stale copy of a page can loosen validation. An entity with no such form, and fields no form declares, are not validated. If the `<option>` / `radio` values are generated with `{ }`, the options are not checked.
- **Several forms writing to one entity**: the loosest declaration wins so forms never reject each other's legitimate submissions. A field is `required` only if every write form contains it and marks it required; any other constraint rejects a value only if it is violated in every form that declares the field (no constraint in one form means no constraint).
- **Not enforced**: `disabled` controls, constraints on `type="hidden"`, `required` on controls inside a `data-t-if` or repeated by `data-t-list` (they may not be rendered; a `radio` group generated by `data-t-list` keeps its `required`), and `required` on a group of same-name checkboxes (a single checkbox's `required` is enforced). A field takes one value: arrays and objects are rejected except for `<select multiple>` and same-name checkbox groups. `type="email" multiple` is validated per comma-separated address.
- **On failure**: nothing is saved. A form submission (a request that wants HTML) is answered with a 303 to `data-t-redirect` (or the `Referer`) with `?error=`; JSON clients get `400` and `{ "error": "..." }`. Show the message on the page with `{_sys.query.error}`.
- **Duplicate `id`**: a `POST` carrying an `id` that already exists (in the body or as `?id=`) is refused the same way (`409` for JSON). An `id` that is not a string or a number is rejected with 400 on both `POST` and `PUT`. To update an existing record use `PUT` (in a form: `action="...?_method=PUT"` plus `<input type="hidden" name="id">`).
- `DELETE` is not validated. Edits to the HTML take effect without a restart.

```html
<form method="POST" action="/_sys/data/books.json" data-t-redirect="/books.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input name="title" required maxlength="80">
  <button type="submit">Create</button>
</form>
```

### Stored value types

Values of a `POST` / `PUT` that pass validation are converted to the type of the form's input before they are stored (Studio's record create/update follows the same rules). Form values are strings by nature, and storing them as such makes `_sort` order text and lets `"false"` count as true in `data-t-if`.

| Input | Form submission | JSON |
| :--- | :--- | :--- |
| `type="number"` / `"range"` | A numeric string becomes a number (`" 9 "` -> `9`). An empty or whitespace-only string omits the field. `0x10`, `1e999`, `NaN`, `1,5`, `9px` and the like are rejected, and so are integers beyond ±2^53 (`Number.MAX_SAFE_INTEGER`) as too large | Finite numbers are kept; numeric strings are converted; booleans and arrays are rejected. `min` / `max` apply to the converted number |
| A single `checkbox` | `true` if submitted (whatever its `value`), `false` if not | Booleans are kept. Strings are limited to `"true"`, `"on"`, the checkbox's own `value` (all `true`) and `"false"` (`false`), case-insensitive (the declared `value` is matched case-sensitively); any other string (`"no"`, `"0"` ...) or a number is rejected. A required checkbox does not accept `false`. An empty string counts as not submitted |
| A `checkbox` group (same name, several boxes) and `<select multiple>` | Always an array of strings (`["x"]` even for one value); nothing selected omits the field | An array of strings (a single string is wrapped into an array) |
| `text`, `textarea`, `email`, `select`, `radio`, `date` ... | Left as the string | Strings only; numbers and booleans are rejected (`false` / `0` can no longer satisfy `required`). `radio`, `select` and `hidden` also accept finite numbers, stored as given (for relation ids such as `author_id: 1`); booleans are rejected |

- **When an unchecked box becomes `false`**: for `POST` (create), only if **every** write form of the entity contains that `checkbox`. If any form lacks it, an unsubmitted field is not stored (so that form's data is not clobbered). For `PUT` (update), a `checkbox` in the submitting form's `data-t-fields` list becomes `false` when it is unchecked (see [Partial update](#partial-update-put)).
- **Left unconverted**: fields whose kind differs between forms (e.g. `type="number"` in one form, `type="text"` in another), fields no form declares, `id` (always a string), and entities without a write form are stored as submitted.
- **Dot notation**: if a field such as `meta.isbn` is declared, sending its parent (`meta`) as a non-object (string, number, boolean, array or `null`) is rejected so that the child's constraints cannot be skipped (so is `meta=str&meta.isbn=x`).
- `NaN` / `Infinity` are never stored. When validation or the type check fails, nothing is stored.
- **Existing data is not migrated**: values already stored as strings (`"9"`, `"on"`) stay as they are and keep sorting and comparing as text until the record is saved again.

> **About the File API**: The file management endpoints described in earlier versions (GET/POST/PUT/DELETE on `/_sys/file/{filename}.{ext}`) are **not implemented**. Place static files such as images inside the project and reference them by normal URLs (e.g. `/images/logo.png`).

## Filtering Data

Query parameters attached to the `href` of `data-t-source` narrow down the data to fetch (the same notation is used for `DELETE` filter conditions).

### Parameters

- **`{entity}`**: The type of data (formal name: entity). e.g., `article`, `user`
- **`{prop}`**: The item name of the data used for filtering (formal name: property)
- **`{val}`**: The value specified for the condition

### Operators

By adding symbols (operators) after the item name, you can specify more detailed conditions.

| Operator | Meaning | Example | Description of Example |
| :--- | :--- | :--- | :--- |
| (none) | Equal | `?status=active` | Status is `active` |
| `:ne` | Not equal | `?status:ne=draft` | Status is **NOT** `draft` |
| `:gt` | Greater than | `?price:gt=1000` | Price is **higher than** 1000 (1001~) |
| `:gte` | Greater than or equal | `?price:gte=1000` | Price is 1000 **or higher** (1000~) |
| `:lt` | Less than | `?stock:lt=10` | Stock is **less than** 10 (~9) |
| `:lte` | Less than or equal | `?stock:lte=10` | Stock is 10 **or less** (~10) |

### Wildcard (`*`)

If the value of a condition without an operator (equal) contains `*`, it becomes a pattern search (like SQL `LIKE`) where `*` matches any string.

| Example | Matches |
| :--- | :--- |
| `?title=Web*` | Titles starting with `Web` |
| `?title=*Guide*` | Titles containing `Guide` |

- Only effective in server mode (Data API). Local Development Mode supports exact match only, and `*` is compared as a plain character.
- In the `id` condition and in `DELETE` filter conditions, `*` is treated as a normal character (no pattern search).
- **Note**: If you use user input directly as a condition, as in `?title={?q}`, users can specify a pattern search, for example `q=*` matches every record that has that field. Also, when the value contains `*`, `_` matches any single character and `%` matches any string, as in SQL `LIKE`, and Latin letters are matched case-insensitively.

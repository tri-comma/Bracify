# Data API (Saving and Filtering Data)

[← Documentation index](./README.md) | Language: [日本語](../ja/data-api.md) | **English**

## Data Saving Processing (Form Handler)

Bracify does not provide data externally (API). All resources under `/_sys` are hidden, except for the following endpoints that act as handlers for form submissions.

```text
POST /_sys/data/{entity}.json
```

In production mode, writes are refused unless you are logged in as the administrator (forms go back with `?error=`, anything else gets a 401). Forms that anyone may send are opened with `data-t-access="public"`, forms only members may send with [`data-t-access="user"`](./members.md#member-only-forms), and forms with which members update and delete only their own records with [`data-t-access="owner"`](./members.md#change-delete-and-see-only-your-own-records) ([Admin login and write protection](./auth.md)). Development mode (the Studio preview) does not refuse them, and logs a warning instead. Opened writes automatically get [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) (a rate limit, a honeypot, a minimum time before sending and a record cap).

This endpoint cannot be accessed directly via `GET` from a browser (403 Forbidden). It is only available as a form `action`.

### Data Operations
Data operations are performed via HTTP requests, but the response is always a "redirect to a page".

| Method | Action | Description |
| :--- | :--- | :--- |
| `POST` | Create | Creates new data. An `id` that already exists is refused, not overwritten (overwriting is `PUT` only). |
| `PUT` | Update | Rewrites **only the submitted fields** of the record identified by `id` (a partial update: fields that are not submitted are kept; a record is created if the `id` does not exist, except that a form with `data-t-access="owner"` is refused instead; [one-record data](#one-record-data-site-settings-and-the-like) is rewritten whatever the `id`). |
| `DELETE`| Delete | Deletes specified data. |

Standard `<form>` elements can only send `GET` / `POST`, so a `POST` with `_method=PUT` or `_method=DELETE` in the query string is handled as that method (e.g. `<form method="POST" action="/_sys/data/article.json?id=1&_method=DELETE">`).

A `DELETE` requires at least one data filter (such as `id`). A `DELETE` without a filter (including one with only `_limit` and similar parameters) is rejected with 400 so that it can never wipe the whole entity. A `DELETE` with a [keyword search](#keyword-search-_q-_q_in) (`_q`, `_q_in`) is rejected too. In a form anyone can send, a [password field](#password-fields) works as a condition only in a limited form.

For the entity of a form with `data-t-notify`, every create gets the server time in `received_at` ([inbox and notifications](./notify.md)).

The reserved read parameters (`_limit` / `_offset` / `_sort` / `_order` / `_fields` / `_q` / `_q_in`), the `_total` count and the cap on `_limit` ([settings](./settings.md)) are described in [System Variables](./system-variables.md).

### Created and updated times

When a record is saved, Bracify adds two fields to it automatically. You do not need inputs for them in your forms.

| Field | Content |
| :--- | :--- |
| `_created_at` | When the record was created |
| `_updated_at` | When the record was last updated (the same as `_created_at` right after it is created) |

```html
<!-- News, newest first -->
<link data-t-source="news" href="_sys/data/news.json?_sort=_created_at&_order=desc&_limit=10">

<ul>
  <li data-t-list="news">{news._created_at | date: 'yyyy/mm/dd'} {news.title}</li>
</ul>
```

- **Format**: a date and time in UTC such as `2026-12-11T00:30:00.000Z`. Use the [`date` pipe](./pipes.md#date) to show it in the site's time zone.
- **When they are set**: on creates and updates through the Data API (forms and so on) and in Studio's data manager. For a form with a [confirmation page](#confirmation-page), it is the time the confirmation page saved it, not the time of the input.
- **Values that are sent are not used**: `_created_at` and `_updated_at` sent by a form or as JSON are not saved, so a sender cannot fake the time. Fields with the same names inside other fields (`meta._created_at`, or a field of a list item) are not saved either.
  - If JSON you bring in from elsewhere contains these names, rename them before you send it.
  - Sending a saved list (array) again also removes the values with these names inside it.
- **Updates that change nothing**: when the content is exactly the same, nothing is saved and `_updated_at` does not change. When a field the record did not have is added with an empty value, that is saved as a change (this can also happen when you press "Save" in Studio without editing anything).
- **Records you already have**: `_created_at` is never added later to a record without it (the real time is not known), so `{news._created_at}` is empty. The next update adds only `_updated_at`.
- **Order**: with `_sort=_created_at` or `_sort=_updated_at`, records without the time come last, in ascending and descending order alike. Records with the same time are in the order they were saved (reversed for descending).
- **Filtering by date**: see [Date conditions](#date-conditions).
- **The page source**: every field a `data-t-source` loads is in the page source even if you do not show it, and so are these two. To leave them out, list only the fields you use, such as `_fields=title,body`. To show the time on a page that uses `_fields`, add it to the list, as in `_fields=title,_created_at`.
- **`created_at` and `updated_at`**: names without the leading `_` are still ordinary fields you can use freely. They are not filled in automatically.

### The creator (`_created_by`) and `_mine`

These fields exist only for data that has `data-t-access="owner"` in an update or delete form, or `data-t-read` in a form or on a `<link data-t-source>` (data that records its creators). How to use them is in [Members](./members.md#change-delete-and-see-only-your-own-records). For other data, both are ordinary fields (except a creator the server recorded).

| Field | Content |
| :--- | :--- |
| `_created_by` | The member who created the record. The server saves it, and never hands it to pages |
| `_mine` | `true` when the creator is the member logged in, `false` otherwise. It is not saved; it is decided when the data is handed to a page |

- **How it is saved**: `{ "member": "<the member's ID>", "_created_at": "<the same value as the record's _created_at>" }`. A nested `_created_at` is always removed from what is sent, so a value counts as a creator recorded by the server only when both times are there and are the same (a record without the time has no creator). A value that a field of this name had before the declaration does not become a creator.
- **Values that are sent are not used**: `_created_by` (also `_created_by.member` and `_created_by[member]`) and `_mine` are dropped wherever they come from: a form, the URL, JSON, a confirmation page or an import. Updating a record without a creator does not add one.
- **A recorded creator stays as it is in every update**: also when the administrator makes it, when all of `_created_by` or only `_created_by.member` is sent, and when `data-t-fields` lists the name. It stays after the declaration is removed, and when the forms cannot be read. An import drops `_created_at` inside `_created_by` even for data without a declaration. This keeps the creator from being rewritten while the declaration is gone.
- **`_created_by` is not handed to any page**, not even to administrator-only pages. `{posts._created_by}` is empty, it matches nothing as a condition, `_sort` ignores it, `_q` does not search it, and it does not appear when listed in `_fields`. A value the server recorded stays hidden after the declaration is removed.
- **The `_mine` condition**: only `?_mine=true` can be used. Other values and operators match nothing. `_sort` ignores it and `_q` does not search it. With `_fields`, it is included only when listed.
- **The database does the filtering**: `_total`, `_limit`, `_offset` and `data-t-required` count only the records the person may see.
- **Fields that are saved**: from anyone but the administrator, a create saves only the fields in the opened create forms (`public` or `user`), and an update only those in the `owner` update forms. With two or more such forms, a field in any of them counts. Nested fields such as `meta.title` are looked at by the name of each input (`meta[title]` is the same field, and `tags[]` is `tags`). The names in `data-t-fields` are limited to the same fields. See also [inputs that do not count, and rows of a list](./members.md#rules-for-updating-and-deleting).
- **Order of the checks**: login, spam protection, the form of the `id`, the creator, then the input. When the creator is someone else, the answer is "not found", not an input error. The write itself carries the creator as a condition too.
- **One-record data**: [one-record data](#one-record-data-site-settings-and-the-like) has no creator, so an `owner` form cannot change it. With `data-t-read`, only the administrator sees it.

### Partial update (`PUT`)

`PUT` requires the target `id` (`?id=` in the query or an `id` field in the form), except for [one-record data](#one-record-data-site-settings-and-the-like). `PUT` is a **partial update**: it rewrites only the submitted fields and keeps the stored value of every field that is not submitted. An edit form only needs the fields you want to change.

```html
<!-- A button that unpublishes an article. The title and body are not lost -->
<form method="POST" action="/_sys/data/articles.json?_method=PUT">
  <input type="hidden" name="id" value="{article.id}">
  <input type="hidden" name="status" value="draft">
  <button type="submit">Unpublish</button>
</form>
```

- **Clearing a value**: submitting an empty text (or similar) field stores an empty string. Submitting an empty number field (`type="number"` / `"range"`) removes that field.
- **Unchecked fields**: browsers send nothing for an unchecked `checkbox`, or for a `checkbox` group, `<select multiple>` or `radio` with nothing selected. So Bracify adds an `<input type="hidden" name="data-t-fields">` holding the list of the form's field names to every `?_method=PUT` write form (in SSR and CSR alike; it is not added when the form already has one). A field in that list that was not submitted is treated as cleared: a single `checkbox` becomes `false`, anything else is removed. Fields that `data-t-if` did not render and `disabled` fields are not in the list, so their stored values are kept (except inside a row of a list, `members.0.name`: a list is replaced as a whole).
- **Nested fields**: for dot-notation fields such as `meta.isbn`, only the submitted child fields are rewritten and the other children are kept. Arrays are replaced as a whole (the passwords in them are kept by the rules of [password fields](#password-fields)).
- **Numbers of a list**: a number such as `0`, `1` or `25` after a dot makes a list (array); anything else (such as `01` or `1e3`) is a name. Do not mix numbers (`members.0.name`) and names that are not numbers (`members.name`) in the same list: the send may be refused, or the data may not be saved as a list. To use a large number such as a date as a name, put a letter in front of it, as in `d20261225`.
- **Limits of numbers and nesting**: the numbers in the field names of one send can make lists grow by 1,000,000 in total, counting skipped numbers, and fields can be nested 100 levels deep (`a.b` is 2 levels). Anything over is refused with 400 and nothing is saved (fixed; the same for `POST`. In [forms anyone can send](./auth.md#protecting-forms-anyone-can-send-spam-protection), the limit of 100 fields refuses large numbers first).
- **Password fields**: when a `type="password"` input that was shown empty is sent empty, or not sent, the stored value is kept ([password fields](#password-fields)).
- **Created and updated times**: `_created_at` is kept and `_updated_at` becomes the time of the update ([created and updated times](#created-and-updated-times)).
- **Submissions without the list**: with JSON, or any submission without `data-t-fields`, every field that is not submitted is kept. To clear a value with JSON, send an empty string for text, an empty string for a number (the field is removed), `false` for a `checkbox` and `null` for a password field.
- **Validation**: only the submitted fields and the fields the list shows as cleared are validated (see [Server-side validation](#server-side-validation)). A field that is neither submitted nor in the list keeps its stored value, so `required` is not checked for it either.

> **Breaking change**: in earlier versions `PUT` replaced the whole record, and fields missing from the form were dropped from the saved record. If you left a field out of a form on purpose to delete it, put it in the form and submit it empty instead (an empty number field, an unchecked `checkbox`).

### Server-side validation

On `POST` / `PUT` the body (including nested `a.b` names) is checked before saving against the constraints derived from the project's forms. Requests that bypass the browser (e.g. `curl`) are held to the same constraints.

- **Constraints enforced**: `required`, `maxlength`, `minlength`, `min` / `max` for `type="number"` / `type="range"`, `pattern` (full match; dangerous patterns with nested quantifiers are skipped and values over 1000 characters are rejected), `type="email"`, `type="date"` (`YYYY-MM-DD`), and the options of `<select>` and `radio`.
- **Which forms count**: forms whose `action` is the entity's `_sys/data/<entity>.json` and whose `method` is `POST` (or `PUT`). Fields inside `data-t-include` partials are included. When a layout's `<form>` wraps a page's `data-t-content` slots, the fields are read from the form after the slots are filled (also for `<body data-t-include>`). A layout file that pages fill with slots is not counted as a form on its own; a layout that no page uses, or that is reached only through dynamic `{ }` include paths, is counted as a form of its own as before. `GET` forms (e.g. search) and `_method=DELETE` forms are ignored. Every HTML file of the project counts (except `_sys`, [files and folders starting with `.`](./project-structure.md#files-that-are-not-public) and `node_modules`), so a stale copy of a page can loosen validation. An entity with no such form, and fields no form declares, are not validated. If the `<option>` / `radio` values are generated with `{ }`, the options are not checked.
- **Several forms writing to one entity**: the loosest declaration wins so forms never reject each other's legitimate submissions. A field is `required` only if every write form contains it and marks it required; any other constraint rejects a value only if it is violated in every form that declares the field (no constraint in one form means no constraint).
- **Not enforced**: `disabled` controls, constraints on `type="hidden"`, `required` on controls inside a `data-t-if` or repeated by `data-t-list` (they may not be rendered; a `radio` group generated by `data-t-list` keeps its `required`), and `required` on a group of same-name checkboxes (a single checkbox's `required` is enforced). A field takes one value: arrays and objects are rejected except for `<select multiple>` and same-name checkbox groups. `type="email" multiple` is validated per comma-separated address.
- **On failure**: nothing is saved. A form submission (a request that wants HTML) is answered with a 303 to the page it was sent from (the `Referer`, or `data-t-redirect` without one) with `?error=`, and the input and per-field errors come back with it ([showing input errors](#showing-input-errors-back-to-the-form-with-the-input-kept)); JSON clients get `400` and `{ "error": "...", "errors": { ... } }`. Show the message on the page with `{_sys.query.error}`.
- **Duplicate `id`**: a `POST` carrying an `id` that already exists (in the body or as `?id=`) is refused the same way (`409` for JSON). An `id` that is not a string or a number is rejected with 400 on both `POST` and `PUT`. For [data that records its creators](#the-creator-_created_by-and-_mine), an `id` that anyone but the administrator sends with `POST` is not used, and one is given automatically. To update an existing record use `PUT` (in a form: `action="...?_method=PUT"` plus `<input type="hidden" name="id">`).
- `DELETE` is not validated. Edits to the HTML take effect without a restart.
- For data with a [write hook (advanced)](./hooks.md), the hook is called after the validation. When it refuses, the answer is like that of a validation error. Deleting takes an `id` only, and an update of an `id` that does not exist is refused instead of making a record ([details](./hooks.md#when-saving-is-refused)).

```html
<form method="POST" action="/_sys/data/books.json" data-t-redirect="/books.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input name="title" required maxlength="80">
  <button type="submit">Create</button>
</form>
```

### Showing input errors (back to the form, with the input kept)

When a form send is refused (a validation error, a write by someone not logged in as the administrator, a refusal by the spam protection, and so on), Bracify does the following. Nothing needs to be declared or set.

- **Back to the form's page**: the response is a 303 to the page the form was sent from (the `Referer`, same-site pages only) with `?error=<message>`. `data-t-redirect` is used only on success. Without a `Referer`, it goes to `data-t-redirect`. An `error` parameter left from an earlier attempt is replaced. When the corrected form is saved, `error` is removed from the URL that goes back to the form's page.
- **The input is kept**: the server holds the refused send's values for a short time and fills them into the form that was sent (a form doing the same operation on the same entity) when the page is shown again. In the order of the automatic binding they come before the `data-t-scope` data and the URL parameters ([automatic binding of form elements](./attributes.md#automatic-binding-of-form-elements)).
  - The values never go into the URL, so names and phone numbers stay out of URLs, browser history and access logs. They stay in the server's memory, and the browser gets only a temporary key in an HttpOnly cookie (`bracify_flash`; SameSite=Lax, Secure over HTTPS).
  - The input and the errors come back only when the visitor goes back to the page the form was sent from (a same-site `Referer`). When it goes to `data-t-redirect` instead (with no `Referer`, for example), only the `?error=` message is shown. Values sent from another site never end up in the form.
  - The values are used once: the next page view uses and removes them, and unused ones expire after 5 minutes. A server restart also removes them. When they are gone, the input is simply not filled back in; the `?error=` message is still shown.
  - Values of `type="password"` and `type="file"` are never filled back in, and neither are the values Bracify adds itself (`data-t-fields` and the spam protection values).
  - There are limits on count and size (at most 1000 sends, 64 KB each; a larger send's values are not kept). A page with filled-in values is sent with `Cache-Control: no-store`.
- **Per-field errors**: each validation error is available per field as `{_sys.errors.<field>}` (a dotted field such as `meta.isbn` is `{_sys.errors.meta.isbn}`). `_sys.errors` exists only when there is at least one error, so `data-t-if="_sys.errors"` can show a summary sentence. Like the values, `_sys.errors` is available only on the first view after returning.
- **The summary message**: `{_sys.query.error}` still holds all the messages joined together, including refusals other than validation errors.
- **Message language and field names**: messages are in Japanese when the `<html lang>` of the page the form was sent from starts with `ja`, and in English otherwise. The field name is the text of the field's `<label>` (linked with `for`, or wrapping the field). For `radio` buttons and several `checkbox`es sharing a name, a `<label>` names an option, so the `<legend>` of the enclosing `<fieldset>` is used instead. When there is neither (or the text contains `{ }`), the `name` value is used. Write `data-t-message="..."` on a field to use that sentence for any violation on that field.
- **JSON clients**: the response is `{ "error": "<summary message>", "errors": { "email": "..." } }` (keys of `errors` stay dotted, such as `meta.isbn`). The language is chosen as for forms: the `Referer` page, else the pages of the forms that write to that entity.

```html
<html lang="en">
...
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-redirect="thanks.html">
  <p data-t-if="_sys.query.error" class="error">{_sys.query.error}</p>

  <label for="email">Email</label>
  <input id="email" type="email" name="email" required>
  <p data-t-if="_sys.errors.email" class="error">{_sys.errors.email}</p>

  <label for="tel">Phone</label>
  <input id="tel" name="tel" pattern="[0-9-]+" data-t-message="Use digits and hyphens for the phone number.">
  <p data-t-if="_sys.errors.tel" class="error">{_sys.errors.tel}</p>

  <button>Send</button>
</form>
```

**Validation error messages** (`{label}` is the `<label>` text, or the `name` when there is none)

| Constraint | Japanese | English |
|---|---|---|
| `required` | {項目名}は必須です。 | {label} is required. |
| `maxlength` | {項目名}は{n}文字以内で入力してください。 | {label} must be at most {n} characters. |
| `minlength` | {項目名}は{n}文字以上で入力してください。 | {label} must be at least {n} characters. |
| Number (`type="number"` / `"range"`) | {項目名}は数値で入力してください。 | {label} must be a number. |
| `min` | {項目名}は{n}以上にしてください。 | {label} must be at least {n}. |
| `max` | {項目名}は{n}以下にしてください。 | {label} must be at most {n}. |
| `type="email"` | {項目名}の形式が正しくありません。 | {label} must be a valid email address. |
| `type="date"` | {項目名}は日付（YYYY-MM-DD）で入力してください。 | {label} must be a date (YYYY-MM-DD). |
| `pattern` | {項目名}の形式が正しくありません。 | {label} is not in the expected format. |
| Choices (`<select>`, `radio`) | {項目名}は選択肢から選んでください。 | {label} must be one of the choices. |
| Anything else (a value of the wrong shape, too long to check, and so on) | {項目名}の値が正しくありません。 | {label} has an invalid value. |

The summary message joins the messages as they are in Japanese, and with a space in English.

**Messages for other refusals**

| Refusal | Japanese | English |
|---|---|---|
| A write by someone not logged in as the administrator (production mode) | 保存するには管理者としてログインしてください。 | Log in as the administrator to save this. |
| The same, with no admin password set | 保存できるのは管理者だけですが、管理者パスワードが設定されていません。 | Saving is limited to the administrator, and no admin password is set. |
| A [member-only form](./members.md#member-only-forms), or a [form that edits or deletes your own records](./members.md#change-delete-and-see-only-your-own-records), sent without logging in (production mode; `401` for JSON) | 送るには、会員としてログインしてください。 | Please log in as a member to send this. |
| An update or delete with `data-t-access="owner"` of another person's record, one without a creator, or an `id` that does not exist (`404` for JSON in every case) | 対象が見つからないか、自分が登録したものではありません。 | It was not found, or you did not create it. |
| A delete with `data-t-access="owner"` that has a condition other than `id`, or more than one `id` (`400` for JSON) | 削除するデータの ID だけを指定してください。 | Specify only the id of the record to delete. |
| `POST` with an `id` that already exists | 同じ ID のデータがすでにあります。 | A record with this id already exists. |
| An `id` that is neither a string nor a number; or a send from a form anyone can send to the `id` `__default__` when it holds no data | ID の値が正しくありません。 | The id is not valid. |
| `PUT` without an `id` (except for one-record data) | 更新するデータの ID がありません。 | The id of the record to update is missing. |
| `PUT` where it cannot be decided which item of a list a password belongs to ([password fields](#password-fields)) | どの行のパスワードを残すか分からないため、保存しませんでした。並べ替え・追加・削除と、内容の変更は、1 つずつ分けて保存してください。変更した行と足した行のパスワードを入れて保存することもできます。 | Nothing was saved, because it is not clear which row each password belongs to. Reorder, add, remove and edit rows in separate saves, or enter the passwords of the changed and added rows. |
| `DELETE` without a condition | 削除するデータの条件がありません。 | The record to delete is not specified. |
| A `DELETE` with a keyword search (`_q`, `_q_in`) | 検索の条件（_q）では削除できません。 | Records cannot be deleted by a search (_q). |
| Rate limit | 送信が多すぎます。しばらくしてから送ってください。 | Too many submissions. Please wait a while and try again. |
| Time before sending (under 2 seconds) | もう一度送ってください。 | Please send the form again. |
| Time before sending (missing, invalid or older than 24 hours) | ページを読み込み直してから送ってください。 | Please reload the page and send the form again. |
| Record cap | 受付を停止しています。 | This form is not accepting submissions right now. |
| Body size | 送信内容が大きすぎます。 | The form is too large. |
| A number in a field name is too large, or a list is too long | 項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。 | Nothing was saved, because a number in a field name is too large or a list is too long. |
| Fields nested more than 100 levels deep | 項目の入れ子が深すぎるため、保存しませんでした。 | Nothing was saved, because the fields are nested too deeply. |
| Internal server error | 保存できませんでした。時間をおいてもう一度送ってください。 | Could not save. Please try again later. |

### Confirmation page

Add `data-t-confirm` to the input page's form to show a confirmation page before saving. The three screens "input → confirm → done", common for contact, application and booking forms, need only HTML.

```html
<!-- contact.html (input) -->
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public"
      data-t-confirm="contact-confirm.html" data-t-redirect="thanks.html">
  <label for="name">Name</label><input id="name" name="name" required>
  <label for="message">Message</label><textarea id="message" name="message" required></textarea>
  <button>Review</button>
</form>

<!-- contact-confirm.html (confirm) -->
<p data-t-if="_sys.query.error">{_sys.query.error}</p>
<dl>
  <dt>Name</dt><dd>{_sys.form.name}</dd>
  <dt>Message</dt><dd>{_sys.form.message}</dd>
</dl>
<form method="POST" action="/_sys/data/contacts.json?_confirm=1">
  <button>Send</button>
</form>
<a href="contact.html">Edit</a>
```

1. When the input page's form is sent, the server only runs the [validation](#server-side-validation) and, for forms anyone can send, the [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) checks. Nothing is saved.
   - With an error, the visitor [goes back to the input page](#showing-input-errors-back-to-the-form-with-the-input-kept) as usual.
   - Without one, the input is kept on the server for up to 30 minutes and the visitor goes to the `data-t-confirm` page. The input never goes into the URL.
2. The confirmation page (the page named in `data-t-confirm`) shows the input with `{_sys.form.<field>}`. Reloading keeps it. On other pages `{_sys.form}` is empty.
3. Sending the confirmation page's form (whose `action` has `?_confirm=1`) saves the input kept on the server (the [created time](#created-and-updated-times) is the time of this save). The confirmation form's own content is not used, so exactly what was confirmed is saved. After saving, the visitor goes to the input form's `data-t-redirect`. [Notifications](./notify.md) are sent then, once.
4. Going back to the input page with "Edit" shows the form filled in with the input (except password and file fields). The values of password (`type="password"`) fields are never kept on the server, so a form with a confirmation page does not save them either. Sending it again updates the confirmation page too.

- **Sending twice**: sending the confirmation page again after saving (a double click, the back button) does not save twice; the visitor goes to the done page.
- **Expiry**: pressing "Send" more than 30 minutes after the input, or after a server restart, saves nothing and goes back to the input page with "Your input has expired. Please fill in the form again." (on Japanese pages, "入力内容の有効期限が切れました。もう一度入力してください。") in `{_sys.query.error}`.
- **Opening the confirmation page directly**: there is no input, so `{_sys.form.<field>}` is empty.
- **Choices**: `{_sys.form.<field>}` shows the value that was sent (`value`). For a `<select>`, radio buttons or checkboxes, use `{_sys.formLabel.<field>}` to show the text the visitor saw (the `<option>` text or the `<label>` text). Several chosen items become one text joined with ", " ("、" on Japanese pages). For a field that is not a choice, `{_sys.formLabel.<field>}` is the same as `{_sys.form.<field>}`. The texts come from the choices written directly in the input page's HTML (for choices made with `data-t-list` or `{...}`, the value sent is shown as it is).
- **The confirmation form**: it needs neither `data-t-access` nor any fields. Whether anyone or only members can send, and the [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) are taken from the checks on the input page's form.
- **One per browser**: the server keeps one input per browser. Sending another form with a confirmation page replaces the earlier input.
- **Which forms**: create (`POST`) forms only. It cannot be used on forms that send files (`<input type="file">`): `data-t-confirm` is ignored there, with a warning in the server log.
- **How the input is handled**: as with [input kept after an input error](#showing-input-errors-back-to-the-form-with-the-input-kept), it never goes into URLs, the history or the server log. The browser gets only a temporary key in an HttpOnly cookie.

### Stored value types

Values of a `POST` / `PUT` that pass validation are converted to the type of the form's input before they are stored (Studio's record create/update follows the same rules). Form values are strings by nature, and storing them as such makes `_sort` order text and lets `"false"` count as true in `data-t-if`.

| Input | Form submission | JSON |
| :--- | :--- | :--- |
| `type="number"` / `"range"` | A numeric string becomes a number (`" 9 "` -> `9`). An empty or whitespace-only string omits the field. `0x10`, `1e999`, `NaN`, `1,5`, `9px` and the like are rejected, and so are integers beyond ±2^53 (`Number.MAX_SAFE_INTEGER`) as too large | Finite numbers are kept; numeric strings are converted; booleans and arrays are rejected. `min` / `max` apply to the converted number |
| A single `checkbox` | `true` if submitted (whatever its `value`), `false` if not | Booleans are kept. Strings are limited to `"true"`, `"on"`, the checkbox's own `value` (all `true`) and `"false"` (`false`), case-insensitive (the declared `value` is matched case-sensitively); any other string (`"no"`, `"0"` ...) or a number is rejected. A required checkbox does not accept `false`. An empty string counts as not submitted |
| A `checkbox` group (same name, several boxes) and `<select multiple>` | Always an array of strings (`["x"]` even for one value); nothing selected omits the field | An array of strings (a single string is wrapped into an array) |
| `text`, `textarea`, `email`, `select`, `radio`, `date` ... | Left as the string | Strings only; numbers and booleans are rejected (`false` / `0` can no longer satisfy `required`). `radio`, `select` and `hidden` also accept finite numbers, stored as given (for relation ids such as `author_id: 1`); booleans are rejected |
| `type="file"` | With `multipart/form-data`, an object `{ "url", "name", "size", "type" }` ([file uploads](./files.md)). A send without that `enctype` is refused | Ignored (the current value stays; files cannot be sent as JSON) |

- **When an unchecked box becomes `false`**: for `POST` (create), only if **every** write form of the entity contains that `checkbox`. If any form lacks it, an unsubmitted field is not stored (so that form's data is not clobbered). For `PUT` (update), a `checkbox` in the submitting form's `data-t-fields` list becomes `false` when it is unchecked (see [Partial update](#partial-update-put)).
- **Left unconverted**: fields whose kind differs between forms (e.g. `type="number"` in one form, `type="text"` in another), fields no form declares, `id` (always a string), and entities without a write form are stored as submitted.
- **Dot notation**: if a field such as `meta.isbn` is declared, sending its parent (`meta`) as a non-object (string, number, boolean, array or `null`) is rejected so that the child's constraints cannot be skipped (so is `meta=str&meta.isbn=x`).
- `NaN` / `Infinity` are never stored. When validation or the type check fails, nothing is stored.
- **Existing data is not migrated**: values already stored as strings (`"9"`, `"on"`) stay as they are and keep sorting and comparing as text until the record is saved again.

> **About files**: files sent from forms (`<input type="file">`, `multipart/form-data`) are saved as described in [file uploads](./files.md). The file management endpoints described in earlier versions (GET/POST/PUT/DELETE on `/_sys/file/{filename}.{ext}`) are **not implemented**. Place static files such as images inside the project and reference them by normal URLs (e.g. `/images/logo.png`).

## Data files (`_sys/data/*.json`)

The data written in `_sys/data/<entity>.json` (an array of records, or a single object) becomes that entity's data. Local mode ([local development mode](./local-mode.md)) reads the file directly, and the server imports its content into `_sys/data.db` and uses that. So that both show the same content, the server keeps the file and `data.db` in step as follows.

- **When you edit the file**: the next time the server reads or writes the entity, it notices the change and replaces the entity's data in `data.db` with the file's content. As with HTML, no restart is needed (production mode included).
- **When you save a form in local mode**: the same as editing the file ([opening it later in Studio or on the server](./local-mode.md#opening-it-later-in-studio-or-on-the-server)).
- **When you edit in Studio's data manager**: if the file and `data.db` are in step, Studio saves to `data.db` and then writes all the entity's records to the file, so local mode shows the edited content too. When they are not in step (the next two cases), it saves to `data.db` only.
- **When you import or restore in Studio** ([exporting, importing and backing up data](./data-transfer.md)): the result of an import is also written to the file, by the same rules as an edit in Studio. A restore from a backup does not write the file; if the restored content differs from it, the screen shows "The data has changes that are not in the file".
- **When a form or another Data API request writes**: it is saved to `data.db` only, never to the file (so that personal data received from visitors never goes into the project's files). Local mode therefore keeps showing this entity's content from before the write. Editing in Studio afterwards does not write the file either (writing it would put the received data into the file). And if you edit the file afterwards, the data is not replaced automatically, so that received data is never lost (see the next item, "When they disagree"). The entity's screen in Studio's data manager shows "The data has changes that are not in the file". To bring them in step, choose with the buttons described in the next item, "When they disagree" (for an entity with a password field, the only button is "Use the file").
- **When they disagree**: if, after the import, both the data in `data.db` (written through the Data API) and the file have changed, neither is changed: the data in `data.db` is used and a warning is logged. The entity's screen in Studio's data manager shows "The file and the data disagree" with the number of records in each, and you choose from the following (for an entity with a password field, you can also leave it as it is):
  - "Use the file": replaces the data with the file's content. Records that are not in the file are deleted, and records whose content differs from the file take the file's content (the numbers deleted and changed are shown before you press it). If the data changed after the screen was shown, nothing is changed and the screen is shown again with the new numbers. The data just before it is replaced is [backed up automatically](./data-transfer.md#making-a-backup).
  - "Save to the file": rewrites the file with the current data. The screen says, before you press it, that data received from forms and the like goes into the file too (if the file goes into Git or is published, check that no personal data goes in). It does not appear for an entity that has a password field (see the item "What is not written to the file" below).
  - When the file and the data have the same content (for example, after a record added by a form was deleted), the screen says so instead of the two messages above ("The data has changes that are not in the file" and "The file and the data disagree"). "Use the file" is not shown. "Save to the file" makes Studio write its edits to the file again. For an entity with a password field, and while a page cannot be read for its forms, neither button is shown, only the reason why the file is not written.

  While they disagree, edits in Studio's data manager are saved to `data.db` only (so the file you edited is not overwritten). If the file changed just before Studio writes it, Studio does not write it and treats this as a disagreement too.
- **When you create the file later**: if the entity has no data yet, the file's content is imported. If it already has data, you choose in Studio which to use, as when they disagree.
- **When you delete the file**: the data in `data.db` stays. Editing in Studio does not create the file again. If you later create a file with the same name, it is handled as in "When you create the file later" above.
- **What is not written to the file**: for an entity that has a [password field](#password-fields) (recognized the same way as for pages), and for every entity while a page cannot be read for its forms, Studio never writes the file, neither when you edit nor with "Save to the file" (it saves to `data.db` only, so that passwords never go into a file that may be put in Git or published). "Save to the file" is not shown (while a page cannot be read, the screen says so: close other programs that have the files open, and open the screen again). Change the data with "Edit" or with a form on your site. "Use the file" removes the passwords that are not in the file from the data too (to get them back, restore the automatic backup made just before).
- **The file Studio writes**: a file written as a single object stays a single object. Anything else is written as an array with an `id` on each record (indented by 2 spaces). An `id` that is a number in the file stays a number. If you press "Save to the file" while the file is broken and cannot be read, a single record that was written without an `id` is written as a single object, and anything else as an array.
- **Files Studio cannot write**: writing these files from Studio would change their content, so editing in Studio does not write them (it saves to `data.db` only and the screen says why). An edit that was not written is a change in the data that the file does not have, so if you then fix the file, the data is not replaced automatically (so the edit is not lost). After fixing the file, choose "Use the file" or "Save to the file" once on Studio's screen; from then on Studio writes the file again (not for an entity with a password field: its file is not written even after you fix it). "Save to the file" is the user's own choice, so it rewrites even these files with the current data (as an array with an `id` on each record).
  - A file with two or more records with the same `id` (the import keeps only one)
  - An array with items that are not objects (strings, numbers and so on; they are not imported)
  - A file written as a single object, when you add a record in Studio (it cannot stay a single object)
- **When the file cannot be written**: if the file cannot be written (another program has it open, for example), the record is still saved to `data.db` and Studio's screen says why. It is treated as a change in the data that the file does not have, so you can write the file later with "Save to the file".
- **`id`**: an array item without an `id` gets a new `id` on every import. Give an `id` to records that other pages refer to by `id` (editing in Studio writes the `id` into the file).
- **When the file is broken**: a file that cannot be read as JSON is not imported; the data in `data.db` is used as it is and a warning is logged.
- **Created and updated times** ([created and updated times](#created-and-updated-times)):
  - When you edit in Studio, `_created_at` and `_updated_at` are written to the file too. If the file is in Git, the time lines of the records you edited show up in the diff. If the file is somewhere public, the times of your edits can be seen too.
  - For [data that records its creators](#the-creator-_created_by-and-_mine), the creator (`_created_by`) is written too, and comes back with "Use the file". It holds the member's ID, not the name or email address.
  - A record you add in the file gets no times, so it comes last in a newest-first list. If you need them, create the record in Studio, or write `"_created_at": "2026-01-05T00:00:00.000Z"` in this form in the file (other forms may not sort correctly).
  - Editing a record in the file does not change `_updated_at`. On a site that shows "last updated", edit in Studio, or change the time as well.
- **Scope**: only entities stored in the project's built-in SQLite (`_sys/data.db`). Entities routed to an [external database](./database.md) never import the file.
- **A `data.db` made by an earlier version**: for an entity imported before this mechanism, the first read compares the file with `data.db`. If they match, nothing changes; if not, you choose in Studio which to use, as when they disagree.

### One-record data (site settings and the like)

Write data that can have many records, such as products, articles or votes, as an array `[ { "id": "...", ... } ]`, even when there is only one record. Write data that only ever has one record, such as the site name or contact details, without `[ ]` and without an `id`. This is called "one-record data": you show and update it without thinking about an `id`.

```json
{ "title": "My site", "tel": "03-0000-0000" }
```

```html
<link data-t-source="site" href="_sys/data/site.json">
...
<h1>{site.title}</h1>

<!-- Edit form (put it on an administrator page). No id field is needed -->
<form data-t-scope="site" method="POST" action="/_sys/data/site.json?_method=PUT" data-t-redirect="/index.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input name="title" required>
  <input name="tel">
  <button>Save</button>
</form>
```

On a published site, only someone logged in as the administrator can save. Protect the page that holds the form with `<meta name="bracify-access" content="admin">` ([admin login and write protection](./auth.md)).

- **Update**: `PUT` rewrites that one record, whether you send no `id` or any `id`. "Edit" in Studio's data manager and editing the file work too. An update also sets `_updated_at` ([created and updated times](#created-and-updated-times)).
  - For nested fields (`{ "footer": { ... } }`) and list fields (`[ ... ]`) that have no input in "Edit", edit the file or use a form on your site (saving with "Edit" keeps them as they are). If the data has a [password field](#password-fields), use a form on your site (editing the file can remove the passwords).
  - If "Save to the file" is shown in Studio, press it before you edit the file (this puts what was changed by forms and the like into the file). If you have already edited the file, note down your edit, press the button, then edit the file again.
  - Data updated on a published site does not change when you edit the file and publish, so correct it with the edit form on the site.
- **Read**: a `?id=...` condition in `data-t-source` is not used; the source is that one record for any `id`. Other conditions (such as `?title=...` or `?id:ne=...`) are used.
- **Create and delete**: `POST` creates a second record, and `DELETE` deletes the records that match its conditions (nothing when the `id` is different). With two or more records it is no longer one-record data, and `{site.title}` is empty. To change the content, update it instead of adding or deleting ("Delete" in Studio does not ask first; if you press it while the file and the data are in step, the file becomes an empty list `[]` and is handled as an array from then on).
- **Starting empty**: write at least one field, such as `{ "title": "" }`, not `{}`. Data without any field (or with only `_created_at` and `_updated_at`) is not handled as one-record data. With a form anyone can send (`data-t-access="public"`), the first save may also be refused with "The id is not valid."
- **One record with an `id`**: with an `id`, as in `{ "id": "main", "title": "..." }`, it is not one-record data but data identified by its `id`. An update `PUT` needs the same `id`, and a different `id` creates a second record.
- **Scope**: only entities stored in the project's built-in SQLite (with an [external database](./database.md), `PUT` needs an `id`).

If you do not write data with many records as an array, this happens:

- **Pages for an `id` that does not exist**: one-record data shows its content for any `?id=...`, so the page cannot show "not found". It is not a 404 either, even with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required).
- **Collecting many records with `PUT`**: if the file holds one sample record written as `{ ... }`, each send overwrites the one before it, and fields that are not sent keep the previous sender's values. If you do not need the sample, write the file as `[]`.

### Fixing data that split into two records

When data that should have one record has two, a placeholder such as `{site.title}` is empty. This happens in the following cases. It is not fixed automatically.

- In an earlier version, a `PUT` with a different `id` was sent
- A record was added (a `POST` form, or "Create" in Studio)
- A `PUT` with a different `id` was sent to `{}` or to one record with an `id`

#### A project on your computer

Before you start, check whether one of these applies.

- **The entity has a password field (`type="password"`)**: do not use these steps (fixing the file removes the passwords). Instead, do steps 3 to 5 and 7 to 14 of [A published site](#a-published-site) below in the preview on your computer, not on the site. You do not need to publish or log in. If "Use the file" is shown afterwards, do not press it.
- **There is no "Save to the file" button, only "Use the file"**: do not go on (records that are only in the data can be deleted). Read the reason on the screen. If there is a password field, do as above. If a page could not be read, close other programs that have the files open, open the screen again, and start when "Save to the file" is shown.
- **There is no file (`_sys/data/<entity>.json`)**: instead of steps 2 to 5, make one in the form of step 5 with all the content you want to keep, looking at "Records", and go on to step 6. Step 6 deletes what you did not write in the file.
- **The file has no `[ ]` and no `id`, and you only want to go back to its content**: steps 6 and 7 are enough. Records and content that are only in the data are deleted, so check under "Records" first that you need none of them.

Steps:

1. Open the entity in Studio's data manager.
2. If it says "The file and the data disagree.", note down what the file (`_sys/data/<entity>.json`) has now (the next step overwrites it).
3. If there is a "Save to the file" button, press it. Every field of the two records goes into the file.
4. Open the file and gather the content you want in the record you keep (copy over what only the other one has).
5. Remove the other record, the `[ ]` and `"id": "...",`, and save the file in the form `{ "title": "..." }`.
6. Open the Studio screen again, and if there is a "Use the file" button, press it.
7. If "Records" shows only one record and its `id` is `__default__`, the data is fixed. If not, look for an extra `,` or a `[ ]` left in the file and do it again from step 5 ("Kept in step" is shown even when the file is broken, so it does not tell you).

#### A published site

Publishing again does not replace the data on the server, so you fix it on the site.

1. Set the [admin password](./auth.md#setting-the-admin-password) (not needed if it is already set).
2. If the file on your computer (`_sys/data/<entity>.json`) is wrapped in `[ ]`, fix it with the steps of [A project on your computer](#a-project-on-your-computer) above.
3. In Studio's data manager, press "Scaffold" for the entity. This makes `<entity>/index.html` and `<entity>/edit.html` (not if pages with the same names exist: if Scaffold made them earlier, use them as they are; otherwise rename them first).
4. Check that the `<head>` of both pages has `<meta name="bracify-access" content="admin">`, and write it if it does not (without it, anyone can see the content).
5. Write `<pre>{site | json}</pre>` just below `<body>` in `index.html` (`site` is the name of the entity).
6. Publish.
7. In a browser that is not logged in, open `/<entity>/index.html` on the site and log in (if you are not asked to log in, step 4 is missing: fix it and publish again at once). Every field of the two records is shown with its `id`. Password fields are shown too, so open it where nobody else can see.
8. Note down the content you want to keep. The steps below cannot copy a list field (`[ ... ]`). If you need a list of the record whose `id` is not `__default__`, stop here and do not delete it (the page stays empty until then).
9. If `edit.html` has no input for a field you noted, add one to the `?_method=PUT` form, such as `<label>Owner <input name="footer.owner"></label>`, and publish again (add `type="number"` for a number, shown in step 7 without `"`, and `type="checkbox"` for `true` or `false`). For text shown with line breaks (`\n`) in step 7, change its input to `<textarea name="..."></textarea>` and publish again, even if `edit.html` already has an `<input>` for it (an `<input>` removes the line breaks).
10. Open `/<entity>/edit.html?id=__default__` on the site, enter the content you noted and press "Save" (do the same if the form is empty; choose files again). Passwords of a form with notifications (`data-t-notify`) are not shown in step 7. Saving with the field empty keeps the current value of the `__default__` record, so enter the password again if you want the one of the other record.
11. On `index.html`, check that the record with `"id": "__default__"` has everything you noted.
12. Press "Delete" on each row whose "Edit" link does not go to `?id=__default__` (point at the link to see). It does not ask first, and the record cannot be brought back.
13. If only the record with `"id": "__default__"` is left and the site shows its content again, the data is fixed.
14. Remove the `<pre>` you added in step 5 (you can delete the Scaffold pages altogether), restore the names of any pages you renamed in step 3, and publish again.

`__default__` is the `id` Bracify gives to one record written without an `id`.

## Filtering Data

Query parameters attached to the `href` of `data-t-source` narrow down the data to fetch (the same notation is used for `DELETE` filter conditions, except that the [keyword search](#keyword-search-_q-_q_in) and the [wildcard](#wildcard-) cannot be used there).

### Parameters

- **`{entity}`**: The type of data (formal name: entity). e.g., `article`, `user`
- **`{prop}`**: The item name of the data used for filtering (formal name: property)
- **`{val}`**: The value specified for the condition

For [one-record data](#one-record-data-site-settings-and-the-like), a `?id=...` condition in `data-t-source` is not used.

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

- **A field inside a field** is written with a dot, as in `?meta.isbn=...`.
- **Missing values**: a record without the field matches only `:ne`.
- **A field with several values** (such as a group of checkboxes) cannot be chosen with `?tags=red`. Use the [keyword search](#keyword-search-_q-_q_in), as in `?_q=red&_q_in=tags` (it also finds values that contain "red", such as "dark red").

### Date conditions

Combine today's date, [`{_sys.today}`](./system-variables.md#the-current-date-and-time), with the operators to filter by date.

```html
<!-- Events from today on (date is an <input type="date"> field) -->
<link data-t-source="events" href="_sys/data/events.json?date:gte={_sys.today}&_sort=date">
```

**Show only articles whose publish date has come**

```html
<!-- The list of articles -->
<link data-t-source="articles" href="_sys/data/articles.json?publish_on:gte=1900-01-01&publish_on:lte={_sys.today}&_sort=publish_on&_order=desc">

<!-- The article page (article.html?id=...), with the same conditions as the list -->
<link data-t-source="article" href="_sys/data/articles.json?id={?id}&publish_on:gte=1900-01-01&publish_on:lte={_sys.today}">
```

- **Always write `publish_on:gte=1900-01-01` as well.** It leaves out articles whose publish date is empty. An empty value counts as earlier than any date, so without this condition an article with an empty publish date is published.
- Put the same conditions on the article page. Without them, anyone who knows the URL of an article can open it before it is published.
- The page of an article that is not published yet is empty. A line such as `<p data-t-if="!article.id">This article is not published.</p>` helps the visitor.
- Articles without the publish date field are not shown either. Fill in the publish date of the articles you already have.
- To hide articles that are not published yet, use the conditions of `data-t-source`, not `data-t-if`. `data-t-if` only removes the display: the articles that were loaded are still in the page source.

To choose the time of publishing too, use an `<input type="datetime-local">` field.

```html
<!-- Only articles whose publish time has come -->
<link data-t-source="articles" href="_sys/data/articles.json?publish_at:gte=1900-01-01&publish_at:lte={_sys.now | date: 'yyyy-mm-ddTHH:MM'}">

<!-- Up to the end of today (today included) -->
<link data-t-source="articles" href="_sys/data/articles.json?publish_at:gte=1900-01-01&publish_at:lte={_sys.today}T23:59:59">
```

**Filter by the created or updated time**

For `_created_at` and `_updated_at` you can write a date or a month as it is. It is compared as a date in the [site's time zone](./settings.md#settings-the-user-decides).

| Example | Matches |
| :--- | :--- |
| `?_created_at:gte={_sys.today}` | Created today |
| `?_created_at:gte=2026-12-11&_created_at:lte=2026-12-11` | Created on December 11 (`:lte` includes the whole day) |
| `?_created_at:gt=2026-12-11` | Created on December 12 or later |
| `?_created_at:gte=2026-12&_created_at:lte=2026-12` | Created in December 2026 (write `2026` for the whole year) |
| `?_created_at:lt=2026-12-11T09:00` | Created before 9:00 on December 11 |

- `=` (no operator) and `:ne` check whether the value is exactly the same. To choose one day, use `:gte` and `:lte` as above. Choosing a day with `*`, as in `2026-12-11*`, uses the date in UTC, not in the site's time zone.
- Records without the time match none of `:gt`, `:gte`, `:lt` and `:lte`.
- To write a time offset such as `+09:00` directly in the URL of a `data-t-source`, write the `+` as `%2B`. In `data-t-if`, write `+` as it is.

**Dates in other fields**

Fields other than `_created_at` and `_updated_at` are compared in the order of their characters.

- `<input type="date">` fields compare correctly with dates (`2026-12-11`).
- An empty date matches `:lt` and `:lte`. Add a condition that leaves out empty dates, as in the examples above.
- For times in UTC that end with `Z` (`received_at`, `published` of an external feed and so on), a condition with only a date is off by the time difference at the edges. To filter by the day a form was received, use `_created_at` instead of `received_at`.

Dates are compared the same way in [`data-t-if`](./attributes.md#data-t-if).

### Keyword search (`_q`, `_q_in`)

Write the words to look for in `_q` and the fields to look in in `_q_in`, and you get only the records that contain the words. Use it for a search page where visitors type the words.

```html
<!-- search.html -->
<link data-t-source="results" href="_sys/data/articles.json?_q={?q}&_q_in=title,body&_limit=20">

<form method="GET" action="search.html">
  <input type="search" name="q" maxlength="200">
  <button>Search</button>
</form>
<div data-t-if="_sys.query.q">
  <p>{results._total} found</p>
  <ul><li data-t-list="results"><a href="article.html?id={results.id}">{results.title}</a></li></ul>
</div>
```

- **Write the file name of this page in `action`.** Without it, the search does not work in [local mode](./local-mode.md) opened with a project folder. For a page inside a folder (`posts/search.html`), write it from `/`, as in `action="/posts/search.html"`. That form cannot be used when you open the file directly without choosing a folder.
- **When no words are entered** (also when empty or only spaces), nothing is filtered and all records are returned. To show no list until the visitor searches, put it inside `data-t-if` as in the example.

**How the words are matched**

- Words separated by spaces (full-width spaces too) must all be in the record. A record is found even if the first word is in `title` and the second in `body`. The order of the words does not matter.
- Upper and lower case, and full-width and half-width characters (`ＡＢＣ１` and `abc1`, `ｶﾞ` and `ガ`), count as the same. Hiragana and katakana, and `é` and `e`, are different characters.
- Symbols such as `*`, `%` and `_` are searched for as plain characters.
- If the text typed is longer than 200 characters in all, nothing is found.
- The records found are in the same order as without a search ([`_sort`](./system-variables.md#control-parameters-sort--pagination)).

**The fields to look in (`_q_in`)**

| How to write it | What is searched |
| :--- | :--- |
| `_q_in=title,body` | The fields you write (separated by commas, up to 50) |
| `_q_in=meta.isbn` | `isbn` inside `meta`. With `_q_in=meta`, all text and numbers inside `meta` are searched |
| `_q_in=tags` | A field with several values, such as a group of checkboxes. Each value is searched separately |
| `_q_in=title,year` | Number fields are searched too when you write them (`2026` finds records whose `year` is 2026) |
| Not written | All text fields. `id` and numbers are not searched. If you write `_fields`, only the fields in `_fields` are searched |

- If none of the fields you write exists, nothing is found. Check the spelling of the field names.
- Not searched: files, checked or unchecked values (`true`, `false`), and the created and updated times (use the [date conditions](#date-conditions)). Fields that are `type="password"` in a form are not searched either, even if you write them in `_q_in`.
- Password fields are recognized by the forms in your HTML. A field with no `type="password"` input in any form that writes to that data cannot be recognized (an input in a login form is not enough), so choose the fields to search with `_q_in`.
- If a form has a `type="password"` or `type="file"` input whose `name` starts with `{` (such as `name="{f.name}"`), a search of that data always finds nothing. Write a fixed name in `name`.
- Names that are in other data, such as `{article.author.name}`, are not searched.
- HTML tags and URLs are searched as text. If you get unrelated records, choose the fields with `_q_in`.
- You can let visitors choose the field, as in `_q_in={?in}`. Do not do this on a page that keeps some fields out with `_fields`: visitors could name such a field and guess its content from the number of records found.

**Other notes**

- It can be used together with other conditions, as in `status=published&_q={?q}`.
- It cannot be used with `DELETE`. A `DELETE` with `_q` or `_q_in` is rejected with 400 even if it has other conditions, and nothing is deleted.
- It is meant for up to about 10,000 records. With more, a search takes longer.
- On a static site, a search that visitors type does not work ([what does not work on a static host](./deployment.md#what-does-not-work-on-a-static-host)).

### Password fields

The value of a field that is `type="password"` in a form is not handed to ordinary pages. `{user.password}` and comparisons in `data-t-if` treat it as empty, and it is not in the page source either. Nothing has to be declared or set.

- **Pages that get it**: pages only the administrator can see (pages with `<meta name="bracify-access" content="admin">` in the page or its layout; [admin login and write protection](./auth.md)). Write this `<meta>` in admin pages that show or edit passwords. [Member-only pages](./members.md#member-only-pages) (`content="user"`) do not get it. Development mode (the Studio preview) works the same. For an entity with [`data-t-notify`](./notify.md), the value is not handed to administrator pages either.
- **How they are recognized**: a field is a password field if any one of the forms that write to that data (`action` is `_sys/data/<entity>.json`) has a `type="password"` input for it. This includes inputs with a name such as `name="user[password]"` and inputs placed outside the form with `form="..."`. It cannot be recognized from:
  - An input that is only in a login or search form (`GET`).
  - An input of a form whose destination is decided by a `{ }` in `action` or by the `formaction` of a button.
  - A form in a folder Bracify has no permission to read (a warning is logged).
  - A part chosen by a `{ }`, as in `data-t-include="_parts/{?p}.txt"`, when its extension is not `.html` or `.htm`, or when it, or a folder it is in, is a symbolic link (a link to another place). Make parts `.html` files.
- **Parts chosen by a `{ }`**: the inputs of every file that matches count. With a wide pattern such as `data-t-include="{?p}.html"`, a field may therefore not be handed over because an unrelated form has a password input of the same name. Keep the parts in a folder of their own, such as `_parts`.
- **`{ }` in `name`**: `name="pw_{i}"` stands for every field with a matching name (`pw_1`, `pw_2` and so on). When the whole name is `{ }`, as in `name="{f.name}"`, the field is not known, so nothing but the `id` and the created and updated times is handed over. In an update form, a box you uncheck is not saved either and keeps its earlier value. Add some fixed text, as in `name="pw_{f.name}"`.
- **Update forms**: on pages that do not get the value, the input is shown empty. Saving with it empty keeps the current password; it changes only when you enter a new one (`required` on the input works only when no password is stored). If an input was shown with the value and you empty it and save, the password is removed. Inputs in a row, such as `pins.0` and `pins.1`, each follow the same rules.
- **Passwords in a list**: when a page that does not get the value updates a list such as `members.0.password`, the stored passwords are put back into the items they belong to. When that cannot be decided, nothing is saved and the update is refused.

  | Changed in one save | A list with an `id` | A list without an `id` |
  |---|---|---|
  | Only reordering, only adding or only removing | Saved | Saved (note 1) |
  | Only the contents, apart from the password, of one item | Saved | Saved |
  | Reordering, adding or removing together with a change of contents, or the contents of two or more items | Saved | Refused (note 2) |
  | A password is entered for every item that was changed or added | Saved | Saved |

  - Only the fields the form sends are compared. An empty input, a field that was never saved and an unchecked box are the same.
  - **When it is refused**: save the changes one at a time, or enter a password for every item you changed or added. If it is still refused, write the names of the list fields with dots, `members.0.name` rather than `members[0][name]`, and do not put several checkboxes with the same name in a row (with either, rows you did not change count as changed).
  - **How to add an `id`**: for a list you edit often, add an input such as `<input name="members.0.id">` to each row. Open the page, enter a different number for each row (1, 2 and so on) and save without changing anything else. From then on, rows can be reordered, added, removed and edited in one save. Enter an unused number for a row you add (left empty, it is saved as a new item). If you change the number of an existing row, or remove it and also change the contents, it is another item, and the earlier password is not kept.
  - **Note 1**: when an item has exactly the same contents as another, or holds only a password, it is not known which one was removed, so removing some of them is refused. Swapping items with the same contents cannot be recognized either.
  - **Note 2**: in a list without an `id` (also when the form does not send it), removing one item and adding one at the same position looks like a change of contents, so the new item gets the earlier password. Enter a password for it, or save in two steps.
  - Send all items of the list, numbered from 0 without gaps (`members.0`, `members.1`). With a gap the update may be refused. With brackets, as in `pins[1]`, the numbers close up, so write `pins.1`.
  - **How to remove a row**: emptying the inputs of a row does not remove it, and its password stays. To remove it, take the inputs of the row out of the form and save. When you later put new contents into a row whose text inputs were all saved empty, enter a password too. Without one the update is refused, so that the earlier password does not go to someone else (also when a selection or a checked box is left in the row, or when it has an `id`; an input that is a selection or a hidden field in another form does not count as a text input).
  - Removing every row in a form does not empty the list: an empty row is left, with its password. Keep at least one row in the form.
  - One form can send up to 1000 inputs. A list with two inputs per row is refused (413) at about 500 rows.
- **Forms that copy into another field**: use an input that copies a password into another field, such as `name="backup" value="{user.password}"`, only on pages for the administrator. In an update form on a page that does not get the value, the input is `disabled` and is not sent: the other field keeps its value, and the rest of the form is saved. The same goes for an input that copies a whole group with a password field in it, such as `{user | json}`. Do not use it inside a row of a list, though (a list is replaced as a whole, so a field that is not sent is removed).
- **Sorting**: on pages that do not get the value, it is ignored in `_sort`.
- **Back after an input error**: the password inputs of an update form are shown empty, also on pages for the administrator. Sent empty, the stored password is kept. Enter a new password again. To remove a password, open the page again and start over. A row you had removed before sending is shown with empty, disabled inputs and is not sent.
- **"Back" in the browser**: when you go back to an update form that showed a password value, what you typed is not kept, and the stored content may be shown. Bracify adds `autocomplete="off"` to the form so that rows and passwords do not get out of step. After an input error, do not go back: correct the form on the page that is shown.
- **Autofill of the browser**: the browser may put a password it remembers into an input that is shown empty. Saving then changes the password. `<input type="password" name="password" autocomplete="new-password">` makes this less likely.
- **Conditions**: on pages that do not get the value, a condition on a password field gives no records. But when the other conditions alone leave exactly one record, as in `?email={?email}&password={?password}`, `password=...` (without an operator) works as a check for exactly the same value. `*` is an ordinary character. After 10 wrong values from the same client within 15 minutes, even the right value gives no records until the 15 minutes are over.
- **Names handled the same way in conditions and sorting**: when `auth.pw` is a password field, so is the whole `auth` (`auth.name` can be used). So are fields whose names differ only in upper and lower case.
- **Delete forms anyone can send**: the conditions of a `DELETE` follow the same rules. If one cannot be used, nothing is deleted.
- **Files of entities that notify**: for an entity with `data-t-notify`, `type="file"` fields also cannot be used in conditions or sorting when their value is not handed over (when the administrator is not logged in).
- **When the forms cannot be read**: it is not known which fields are passwords, so the server treats the data as data that could not be read, and a static export stops.

> **Note**: a page with a password in its conditions is no replacement for a login. The password entered stays in the URL, the browser history and the server log. To limit who can see a page, see "Protecting pages" in [admin login and write protection](./auth.md).

### Wildcard (`*`)

If the value of a condition without an operator (equal) contains `*`, it becomes a pattern search (like SQL `LIKE`) where `*` matches any string.

| Example | Matches |
| :--- | :--- |
| `?title=Web*` | Titles starting with `Web` |
| `?title=*Guide*` | Titles containing `Guide` |

- In the `id` condition and in `DELETE` filter conditions, `*` is treated as a normal character (no pattern search).
- **Note**: For a search that visitors type, use the [keyword search](#keyword-search-_q-_q_in). If you use user input directly as a condition, as in `?title={?q}`, users can specify a pattern search, for example `q=*` matches every record that has that field. Also, when the value contains `*`, `_` matches any single character and `%` matches any string, as in SQL `LIKE`, and Latin letters are matched case-insensitively.

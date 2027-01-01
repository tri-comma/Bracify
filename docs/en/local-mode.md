## Local Development Mode (True Zero Server Mode)

[← Documentation index](./README.md) | Language: [日本語](../ja/local-mode.md) | **English**

The mode where you develop by directly opening `index.html` as a local file (`file://`) in a browser without starting a server.

### Build-less Development via File System Access API

By utilizing the **File System Access API** provided by modern browsers (Chrome, Edge, etc.), the traditional build process becomes unnecessary.

1. **Select Project Folder**: When opening a page via `file://`, a folder selection prompt appears during initialization. By selecting the project's root directory, the browser can directly fetch and operate on files.
2. **Build-less Preview**: Since `_sys/data/*.json` and `_parts/*.html` are read directly by the browser, any edits and saves are instantly reflected upon browser reload (or transition). When you run it on the server (SSR), edits to `_sys/data/*.json` are shown in the same way. Data written by forms and the like while the server is running, however, is saved only in `data.db`, so local mode does not show it ([data files](./data-api.md#data-files-_sysdatajson)).

### Saving forms

When a folder is selected, ordinary `<form>` tags create, update and delete data. Neither a server nor Studio is needed. The result stays in `_sys/data/<entity>.json` in the selected folder. You write the HTML as for the server ([forms and data saving](./attributes.md#forms-and-data-saving-postback)); nothing is special to local mode.

```html
<form method="POST" action="/_sys/data/books.json" data-t-redirect="/books.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <label for="title">Title</label>
  <input id="title" name="title" required>
  <button type="submit">Add</button>
</form>
```

- **Browsers**: Chrome and Edge on a computer. Firefox and Safari cannot save; a message suggests Chrome, Edge or the Studio preview.
- **Permission to write**: opening a page does not ask for it. The browser asks whether the files may be changed when you save for the first time. If you do not allow it, nothing is saved and your input stays.
- **What is the same**: field names (`meta.isbn`, `tags[]` and so on), automatic `id`s, [created and updated times](./data-api.md#created-and-updated-times), value types, input checks, [partial updates](./data-api.md#partial-update-put), delete conditions and `data-t-redirect` follow the server's rules.
- **Several sends**: they are saved one after another. Pressing the same button twice saves once. With several tabs open, what was saved first is not lost.
- **Going to another page during a save**: the save goes on, and the page you went to and what you typed there stay. The result appears at the top of the screen. Reload the page to see the new content.
- **Number of records**: up to about 5,000 records in one file, a save feels immediate (about 0.2 seconds with records of about 500 bytes). It grows with the number of records: about 0.6 seconds for 20,000. The time depends on the computer.

#### When it could not be saved

Nothing is saved and the reason is shown. The text is Japanese when the page's `<html lang>` starts with `ja`, and English otherwise.

- **Input errors** (required, length, an `id` that exists and so on): as on the server, they appear where you wrote `{_sys.query.error}` and `{_sys.errors.<field>}`, and your input is put back into the form ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)). If the page has no such place, they appear at the top of the screen.
- **Everything else** (permission not given, a file that cannot be read and so on): shown at the top of the screen. The page stays as it is, so you can fix the cause and send again from the same screen.

| Reason | What to do |
| :--- | :--- |
| No folder is selected | Reload the page and select the folder |
| The open page does not belong to the selected folder | Press "Disconnect Folder" at the bottom right and select the project's folder again |
| The `action` is not written correctly (for example, a subfolder, or a name with symbols) | Write it as `/_sys/data/name.json`. A name can have letters, digits, `-` and `_` (it cannot start with `_`) |
| After the `?` in `action`, the same name appears twice, or a name has `[ ]` as in `id[]` | Write each name once, without `[ ]` |
| Writing was not allowed | Send again and allow it when asked. If you are not asked, reload the page |
| The data file is empty or is not valid JSON | Fix the file. Write `[]` when there is no data |
| The character encoding is wrong | Save the file again as "UTF-8 (without BOM)" |
| The file is neither a list of records nor one record | Change it to the form `[ { ... }, { ... } ]` |
| Another record has the same `id` as the one to update or delete | Change the `id` of one of them, or delete it |
| A value would change when written back (a number of 16 digits or more, or the same field twice in one record) | Put the number in quotes, as in `"12345678901234567890"`, and keep only one of the repeated fields |
| Another program is changing or using the file | Finish saving in that program, close it and send again. If the message still appears, check that the file is not read-only |
| There is not enough free space | Free some space and send again |
| What you send is too large (more than 100 KB; the same limit as on the server) | Make the text shorter |

Only when the message says that it could not be confirmed whether the data was saved, it may have been saved. Look at the data file before you send again.

#### How the file changes

- Only the record you create, update or delete changes. The other records, their order and the indentation stay as they are. Fields that are not in the form stay too.
- A new record is added at the end of the file. If there is no file, it is made.
- If you close the browser while saving, the file has either its earlier content or the fully saved one. If a file with a name like `books.json.crswap`, or an empty (0-byte) data file from the first record you added, is left behind, you can delete it.
- While a form is being sent, do not save the same data file in an editor. If the file has already changed, the form is refused, but if both happen at almost the same moment, what you saved in the editor can be lost.
- Select the folder of the project that the open page belongs to. Another folder is refused, but one with the same name that also has a page with the same name cannot be told apart, and the data is saved there.
- Data you enter as a test stays in the project's files. Before you publish the project or hand it to somebody, check that it holds no personal data.

#### Forms that local mode does not save

The following are refused, and nothing is saved, so that nothing is stored in a wrong form. Check them in the Studio preview.

- A form with a `type="password"` field (the password would stay in the file, readable as it is). Only the fields of the form you send are looked at: a field that is `type="password"` in another form is saved as it is when you send it from a `text` or `hidden` field
- A `type="file"` field in which a file was chosen (without one, the other fields are saved, and the information about a file saved earlier stays)
- A form with `data-t-confirm`, and the form of its confirmation page
- A form with `data-t-access="user"` or `"owner"` (members cannot log in, so who made the record cannot be stored)
- A form with unusual `[ ]` in its field names (`items[][name]`, or `a` mixed with `a[b]`; write them with dots, as in `items.0.name`)
- A form for data that has a [write hook](./hooks.md) (advanced; code runs on the server only). When the folder has `_sys/hooks` but it cannot be read, no form is saved

#### Differences from the server

- **Write protection**: there is none. Forms that only the administrator may save are saved too.
- **Notifications and spam protection**: they do not work. A form with `data-t-notify` is saved with its `received_at`, but no mail is sent. `received_at` is added only when the form you send has `data-t-notify` (on the server, any form that adds to the same data gets it).
- **Checks and types**: only the fields of the form you send decide. The server looks at every form that saves to the same data. When several forms have different fields, local mode may therefore refuse input that the server accepts, save an unchecked box as `false`, or save a number or a text as another type. The other way round, it may save input that the server would refuse, such as the value of a submit button with a name. Check in the Studio preview too before you publish.
- **One-record data** ([site settings and the like](./data-api.md#one-record-data-site-settings-and-the-like)): it can only be updated. Creating, deleting, and updating with another `id` are refused.
- **Files uploaded earlier**: deleting a record does not delete its files in `_sys/uploads`.
- **JavaScript**: a form sent with `form.submit()` cannot be saved. Use a submit button.

#### Opening it later in Studio or on the server

What you save in local mode is treated as if you had edited the data file yourself ([data files](./data-api.md#data-files-_sysdatajson)).

- **Usually it is taken over as it is**: the next time you open the project in the Studio preview or on the server, it has what you saved in local mode.
- **When forms in the preview or on the server also saved to the same data**: it is not taken over automatically, and the server's data is used. Neither is lost. Open that data in Studio's data manager and choose "Use the file" or "Save to the file". The two cannot be merged, so what is only in the one you did not choose is lost.
- **The other way round**: what forms in the preview or on the server saved is not visible in local mode. To see it, press "Save to the file" in Studio (not available for data with a password field).
- **A published site**: once a site is published, changing the file on your computer and publishing again may not change its data ([publishing from Studio](./deployment.md#publishing-from-studio)).

While trying things out, save either in local mode or in the preview, not both, and they will not disagree.

### External feeds

External feeds (RSS / Atom) written in `data-t-source` cannot be fetched in local mode and become an empty list, because most services do not let a browser read their data directly from another site. Check the display in the Studio preview (the server) ([external feeds](./attributes.md#external-feeds-rss--atom)).

### Custom data sources (advanced)

[Custom data sources](./hooks.md#custom-data-sources) run on the server only, so in local mode they are empty lists, with a notice on the screen (also with `data-t-required`, the page does not change to `404.html`). A data file of the same name is not used.

### Login and members

There is no login, so `{_sys.user}` is always empty, and the forms for registering, logging in and logging out of the [administrator](./auth.md) and [members](./members.md) do not work ([forms that are not saved](#forms-that-local-mode-does-not-save)). Pages with `bracify-access` are shown without protection. Check them in the Studio preview.

### Resetting Folder Access

The selected folder handle is stored in the browser's IndexedDB and restored automatically when you reload the page. When the browser's permission has ended, for example after you close and reopen the browser, the folder selection appears, so select the folder again. To switch to another project or redo the permission, reset it in any of the following ways (`file://` mode only).

- **Disconnect Folder button**: While a folder is connected, the engine shows a small "Disconnect Folder" button at the bottom-right of the screen. Clicking it discards the stored handle and shows the folder selection overlay again.
- **JavaScript API**: `Bracify.resetRootAccess()` (returns a Promise). It deletes the handle from IndexedDB, drops the in-memory handle, and shows the folder selection overlay again.
- **URL parameter**: Opening with `?bracify_reset=1` discards the stored handle instead of restoring it and shows the overlay. The parameter is removed from the URL automatically via `history.replaceState`.

None of this UI is included in SSR (server) output.

### Updates when you save

In local mode, open pages do not update by themselves when you save a file in an editor or the like, because browsers do not yet have a reliable way to notice that a file in the folder has changed. Reload the page, or open it in the [Studio preview](./studio.md#3-automatic-preview-updates).

### Page Transitions and SPA Routing

As described in [Page Transitions and SPA Routing (Unified SPA)](project-structure.md#3-page-transitions-and-spa-routing-unified-spa), all transitions in CSR mode are handled as SPA. This solves the major challenge of losing folder access permissions upon reload in a `file://` environment.

When a folder is selected, the following differ from the server because of a browser restriction. Check how "Back/Forward" behaves in the Studio preview.

- **Address bar**: it keeps showing the file you opened first, even after you move to another page. Reloading shows the page you opened first.
- **"Back/Forward"**: a page you moved to may not stay in the history. "Back" then does not return to the previous page, and may even lead to what was shown before you opened the site. Links with `rel="external"` open as normal links, so they stay in the history and the address bar changes too.

### Missing pages and data

When a folder is selected, the content of the [`404.html`](./project-structure.md#error-pages-404html-and-500html) at the top of the project is shown in the following cases. There is no server, so there is no HTTP status (404).

- A link to a page that does not exist is clicked (without a `404.html`, nothing happens)
- A data source with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required) has no matching record (without a `404.html`, `Not Found` is shown)

In the following cases the page is shown as usual, even with `data-t-required`. Check how the server behaves in the Studio preview.

- The data cannot be read (including when there is no data file)
- A data source in `<head>` has a `data-t-if`
- A data source in `<head>` uses other data in its conditions (such as `id={book.author_id}`)

When no folder is selected, `data-t-required` has no effect, and a page that does not exist gives the browser's own error. `500.html` is not used in local mode.

### Pages in subfolders

In local mode, a page in a subfolder such as `blog/x.html` has the following limitations.

- **Links**: they are read as paths from the top of the project. A link written relative to the subfolder, such as `y.html` or `../index.html` in `blog/x.html`, opens on the server but does not open correctly in local mode.
- **Links to folders**: with a folder selected, a link that ends with `/`, such as `games/`, opens the `index.html` of that folder. It does not open without the last `/`, with `rel="external"`, or when no folder is selected: write `games/index.html` there.
- **CSS and images**: relative paths are read from the place of the file you opened first. After a link to a page in another folder, the CSS and images may not load. The same applies to the content of `404.html` when it is shown while a page in a subfolder is open. The CSS may also fail to load on the server and on static sites (see "Links to pages in another folder" in [Page Transitions and SPA Routing](./project-structure.md#3-page-transitions-and-spa-routing-unified-spa)).
- **How to avoid it**: write `rel="external"` on links to pages in subfolders and on links in those pages. The file is then opened directly, so the links, CSS and images are correct. You may be asked to select the folder again. If the file does not exist, you get the browser's own error, not `404.html`. If the content of `404.html` appears when you open a page in a subfolder, links in it may not open correctly. Open the file of a page at the top again.

### Limitations in Unsupported Browsers

If the browser does not support the File System Access API or if folder selection is not performed, it operates in the following restricted "Read-only Mock Mode":

- **Time zone**: the settings cannot be read, so dates and times use the time zone of the browser.
- **No Updates**: Sending a form saves nothing and shows a message ([saving forms](#saving-forms)).
- **Partial Display**: Loading external files (`data-t-include`) may be restricted.

### Data Filtering and Control (Common Specs)

In local development mode (both True Zero Server and Mock Mode), the browser filters and sorts the data. Conditions are written in the same way as on the server and give the same result. The differences are listed below.

- **Conditions**:
  - **Conditions you can use**: exact match, the operators (`:ne`, `:gt`, `:gte`, `:lt`, `:lte`), searches with `*` and the keyword search (`_q`, `_q_in`) ([operators](./data-api.md#operators), [date conditions](./data-api.md#date-conditions), [keyword search](./data-api.md#keyword-search-_q-_q_in), [wildcard](./data-api.md#wildcard-)). You can also filter by a field inside a field, such as `meta.isbn`.
  - **Differences for some numbers**: comparing decimals of 16 digits or more, decimals smaller than 0.0001, or very large whole numbers (19 digits or more) with `=`, `:ne` or `*` can give a different result from the server.
  - **Password fields**: the server does not hand `type="password"` fields to ordinary pages and does not let them be used in conditions, sorting or the keyword search ([password fields](./data-api.md#password-fields)). Local mode cannot tell which fields they are, so if they are written in the data file, it shows them and uses them in conditions like any other field. Check how the published site behaves in the Studio preview.
  - **Data limited to your own records**: there is no login, so `_mine` is always `false` and `?_mine=true` matches nothing. `data-t-read` does nothing, and the content of the data file is shown as it is ([members](./members.md#change-delete-and-see-only-your-own-records)).
  - **Ignore Empty Values**: If the filter value is an empty string (`?name=`), that condition is ignored (all items are displayed).
  - **Empty `id` Exception**: A filter on the key `id` is the one exception: if its value is empty or an unresolved placeholder (e.g. `{?}`), it returns no records instead of being ignored (so `?id={?id}&_limit=1` with no id shows "not found" rather than the first record).
  - **One record written without `[ ]`**: local mode uses no conditions; the source is always that one record. The server does not use a `?id=...` condition for [one-record data](./data-api.md#one-record-data-site-settings-and-the-like) either. It does use it for a record with an `id` and for `{}`, and it always uses the other conditions.

- **Supported Control Parameters**:
  The following parameters also work in local environments:
  - `_limit`: Display limit
  - `_offset`: Data skip
  - `_sort`: Sort key. Without `_sort`, and among records with the same value, the order is the one written in the file. On the server it is the order of `id` ([how `_sort` orders records](./system-variables.md#control-parameters-sort--pagination))
  - `_order`: `asc` (ascending) or `desc` (descending)
  - `_fields`: Field projection (comma-separated, `id` is always kept)

  `{source._total}` has the same value as on the server (the count before `_limit` / `_offset`). The cap on `_limit` ("Max `_limit`" in the [settings](./settings.md), or `BRACIFY_MAX_LIMIT`) is a server (SSR) setting only and does not apply in local mode.

### Dates and times

- **Today's date**: `{_sys.today}` and `{_sys.now}` come from the clock of the computer you are using ([the current date and time](./system-variables.md#the-current-date-and-time)).
- **Time zone**: when a project folder is open, the [site's time zone](./settings.md#settings-the-user-decides) from the settings is used. Without that setting, or without a folder, it is the time zone of the browser.
- **Created and updated times**: when you [save a form](#saving-forms), `_created_at` and `_updated_at` are added as on the server, from the clock of your computer. Records you write directly in the file do not get them ([created and updated times](./data-api.md#created-and-updated-times)).

### JavaScript Behavior in SPA Mode

In Local Development Mode (True Zero Server Mode), when transitioning without a page reload, JavaScript execution follows these rules:

- **Scope Isolation (IIFE Wrapping)**: To prevent conflicts with variable declarations (`const`, `let`) from previous pages, page-specific scripts (inside `<body>` and newly loaded scripts in `<head>`) are automatically wrapped and executed as Immediately Invoked Function Expressions (IIFE) by Bracify.
- **Prevention of Duplicate Execution**: Among scripts in `<head>`, those already loaded (like `engine.js` or common libraries) are not re-executed in the navigation destination.
- **Persistence of Global Variables**: Data explicitly attached to the `window` object or `var` variables defined outside of IIFEs persist after navigation.
- **Event Listeners**: Event listeners added directly to `window` or `document` are not automatically cleaned up upon navigation. It is recommended to attach page-specific events to elements within `<body>` or design them with navigation in mind.

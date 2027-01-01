## Local Development Mode (True Zero Server Mode)

[← Documentation index](./README.md) | Language: [日本語](../ja/local-mode.md) | **English**

The mode where you develop by directly opening `index.html` as a local file (`file://`) in a browser without starting a server.

### Build-less Development via File System Access API

By utilizing the **File System Access API** provided by modern browsers (Chrome, Edge, etc.), the traditional build process becomes unnecessary.

1. **Select Project Folder**: When opening a page via `file://`, a folder selection prompt appears during initialization. By selecting the project's root directory, the browser can directly fetch and operate on files.
2. **Build-less Preview**: Since `_sys/data/*.json` and `_parts/*.html` are read directly by the browser, any edits and saves are instantly reflected upon browser reload (or transition). When you run it on the server (SSR), edits to `_sys/data/*.json` are shown in the same way. Data written by forms and the like, however, is saved only in the server's `data.db`, so local mode does not show it ([data files](./data-api.md#data-files-_sysdatajson)).

### External feeds

External feeds (RSS / Atom) written in `data-t-source` cannot be fetched in local mode and become an empty list, because most services do not let a browser read their data directly from another site. Check the display in the Studio preview (the server) ([external feeds](./attributes.md#external-feeds-rss--atom)).

### Login and members

There is no login, so `{_sys.user}` is always empty, and the forms for registering, logging in and logging out of the [administrator](./auth.md) and [members](./members.md) do not work. Pages with `bracify-access` are shown without protection. Check them in the Studio preview.

### Resetting Folder Access

The selected folder handle is stored in the browser's IndexedDB and restored automatically next time. To switch to another project or redo the permission, reset it in any of the following ways (`file://` mode only).

- **Disconnect Folder button**: While a folder is connected, the engine shows a small "Disconnect Folder" button at the bottom-right of the screen. Clicking it discards the stored handle and shows the folder selection overlay again.
- **JavaScript API**: `Bracify.resetRootAccess()` (returns a Promise). It deletes the handle from IndexedDB, drops the in-memory handle, and shows the folder selection overlay again.
- **URL parameter**: Opening with `?bracify_reset=1` discards the stored handle instead of restoring it and shows the overlay. The parameter is removed from the URL automatically via `history.replaceState`.

None of this UI is included in SSR (server) output.

### Updates when you save

In local mode, open pages do not update by themselves when you save a file, because browsers do not yet have a reliable way to notice that a file in the folder has changed. Reload the page, or open it in the [Studio preview](./studio.md#3-automatic-preview-updates).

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
- **No Updates**: Data saving via form submission is not performed.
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
- **Created and updated times**: local mode cannot save, so it never adds `_created_at` or `_updated_at`. It shows them if they are in the data file ([created and updated times](./data-api.md#created-and-updated-times)).

### JavaScript Behavior in SPA Mode

In Local Development Mode (True Zero Server Mode), when transitioning without a page reload, JavaScript execution follows these rules:

- **Scope Isolation (IIFE Wrapping)**: To prevent conflicts with variable declarations (`const`, `let`) from previous pages, page-specific scripts (inside `<body>` and newly loaded scripts in `<head>`) are automatically wrapped and executed as Immediately Invoked Function Expressions (IIFE) by Bracify.
- **Prevention of Duplicate Execution**: Among scripts in `<head>`, those already loaded (like `engine.js` or common libraries) are not re-executed in the navigation destination.
- **Persistence of Global Variables**: Data explicitly attached to the `window` object or `var` variables defined outside of IIFEs persist after navigation.
- **Event Listeners**: Event listeners added directly to `window` or `document` are not automatically cleaned up upon navigation. It is recommended to attach page-specific events to elements within `<body>` or design them with navigation in mind.

# Project Structure (File System Structure)

[← Documentation index](./README.md) | Language: [日本語](../ja/project-structure.md) | **English**

A `Bracify` project consists of a single source folder. No physical build directory is required for execution.

## Recommended Directory Structure

```text
project/
├── index.html          # Entry point
├── 404.html            # Optional: shown for pages that are not found
├── 500.html            # Optional: shown for internal errors
├── style.css           # Static resource
├── img/                # Anything not starting with "_" or "." is public
│   └── logo.png
├── _parts/             # [Private] Components for include
│   ├── header.html
│   └── footer.html
└── _sys/               # [Private] System data and settings
    ├── data.db         # Database file
    ├── backups/        # Backups of the data made in Studio
    ├── members/        # Members (accounts.db, apart from the data)
    ├── hooks/          # Optional, advanced: write hooks (hooks.md)
    ├── sources/        # Optional, advanced: custom data sources (hooks.md)
    └── data/           # Data files (the Data API's data, kept in step with data.db)
        └── articles.json
```

## Files that are not public

- **Names starting with `_`**: `_parts/`, `_sys/` and the like at the top of the project. The server answers 403.
- **Names starting with `.`**: files starting with `.`, such as `.env` and `.draft.html`, and everything in folders starting with `.`, such as `.git`. At any depth, the server answers 404, and neither [publishing from Studio](./deployment.md#publishing-from-studio) nor a [static export](./deployment.md#what-is-written-out-and-what-is-not) sends them.
  - **Exception**: the `.well-known` folder at the top of the project is public (for files that must be in a fixed place, such as `.well-known/security.txt`). Names starting with `.` or `_` inside it are not.
  - Forms in pages starting with `.` are not used for checking input or for allowing writes.
- **`mock-data.json` at the top**: an optional file for the [static export](./deployment.md#data). The server answers 404.
- **Bracify's own files in the data folder**: the database, the members, the signing key of logins, the records of form sends, the feed cache, and the stored files that forms received. Even when [`BRACIFY_DATA_DIR`](./deployment.md#starting-server-mode) puts the data folder inside the project, the server answers 404 for them, publishing and the static export leave them out, and `data-t-include` does not read them.
  - Images and pages you put into the same folder yourself are public as before. Files received by forms still open at their own URL ([file uploads](./files.md)).
  - Studio does not always know where the data folder is, so the content of the files is looked at too. A file named `data.db` that is not a Bracify database is an ordinary, public file.

Even with a name starting with `.`, it is safest not to keep files that nobody else may see (passwords, keys) in the project folder.

## What stays out of Git

When you keep a project in Git, do not put its data and keys into it. The data (`_sys/data.db`) holds personal data received by forms, and the values of password fields, as they are.

The first time Bracify writes a key or a record file into `_sys`, it creates `_sys/.gitignore` if there is none. That file keeps these out:

- `data.db`, `data.db-wal`, `data.db-shm` and `data.db-journal` (the database)
- `uploads/` ([uploaded files](./files.md))
- `session.key` and `secrets.json` (the key and the mail password), `protection.json` and `feeds/` (records and cache)

`_sys/backups/` (the backups) and `_sys/members/` (the [members](./members.md)) are each kept out by a `.gitignore` in that folder.

- **When `_sys/.gitignore` already exists**: the lines for the database and `uploads/` are not added. A file made by an earlier version of Bracify does not have them, so add them yourself. Before the first commit, check that `data.db` is not in it.
- **Files you already committed**: writing them in `.gitignore` does not take them out of Git. Take them out with a command such as `git rm --cached _sys/data.db`. They stay in the earlier commits.
- **Using the project on another computer**: a project taken from Git has neither the database nor the uploaded files. Its data is only what the [data files](./data-api.md#data-files-_sysdatajson) (`_sys/data/*.json`) hold. To move everything, copy the project folder.

## Error pages (`404.html` and `500.html`)

Put a `404.html` at the top of the project, and its content is returned with status 404 when a page is not found. Layouts, parts and data sources work in it as in any other page. Without it, only a short text (`Not Found`) is returned.

```html
<!-- 404.html -->
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Page not found</title>
  <link rel="stylesheet" href="style.css">
</head>
<body data-t-include="_parts/layout.html">
  <div data-t-content="main-body">
    <h1>Page not found</h1>
    <p><a href="index.html">Back to the top page</a></p>
  </div>
</body>
</html>
```

- **`<head>`**: write it as in any other page. Without the character encoding (`<meta charset="UTF-8">`), the text may be garbled on a static site.
- **When there is no data**: to answer 404 when a product or an article has no data either, write [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required) on the data source.
- **Data sources**: write the data sources your layout uses in the `<head>` of `404.html` and `500.html` too, as in any other page (for example `<link data-t-source="site" href="_sys/data/site.json">`). Without them, `{site.name}` and the like in the layout may appear as written ([where to write it](./attributes.md#data-t-source)).
- **Where to put it**: only the `404.html` and `500.html` at the top are used. `blog/404.html` is an ordinary page.
- **Writing links**: use the same relative paths as in a page at the top (`style.css`, `index.html`), even though the page may be shown for a URL in a subfolder such as `/blog/old.html` (local development mode has [limitations for pages in subfolders](./local-mode.md#pages-in-subfolders)).
- **Images and CSS**: when an image, a CSS file or the like used in a page is not found, the short text is returned instead of `404.html`. If its URL is opened directly in the address bar, the content of `404.html` is shown.
- **Do not make it admin-only or member-only**: do not add [page protection](./auth.md) (`bracify-access`) to `404.html` or `500.html`, nor to the layout they use. Anyone who is not logged in would get only the short text.
- **Opening it directly**: opening `/404.html` directly is a 404 too. `noindex` is added to `404.html` and `500.html` automatically, so they do not appear in search results (if you write a `robots` `<meta>` yourself, that one is used).

Put a `500.html` there, and its content is returned with status 500 on an internal server error. So that it can be shown even when data cannot be read, its data sources are not read and count as empty (with the data source written in `<head>`, `{site.name}` in the layout, for example, is empty). Write the site name and the like directly in `500.html`. What went wrong is never shown on the page; it is written only to the log.

Returning status 404 or 500 as described above is how the server works. For local mode, see [Missing pages and data](./local-mode.md#missing-pages-and-data); for static sites, see [What is written out and what is not](./deployment.md#what-is-written-out-and-what-is-not).

## Rendering Specifications

Bracify allows you to seamlessly switch between "SSR Mode" (acting as a web server) and "CSR Mode" (running directly in the browser).

### 1. SSR Mode (Server-Side)
The server dynamically builds HTML in response to requests.

- **On-memory Build**: Resolves `data-t-include` and caches the combined HTML template in **memory** upon startup or file save.
- **File Watching**: When `index.html` or files under `_parts/` are updated, the server detects OS-level events and automatically rebuilds the memory cache (in development mode). Open pages also [update by themselves](./studio.md#3-automatic-preview-updates).
- **High Performance**: Responses are served from the pre-combined templates in memory, minimizing disk I/O.

### 2. CSR Mode (Client-Side)
Runs via the `file://` protocol by opening the folder directly in a browser.

- **Runtime Include**: When the browser loads the HTML, it fetches and merges files specified by `data-t-include` on the fly using the File System Access API.
- **Consistency**: Both SSR and CSR use the exact same binding engine (`engine.js`), ensuring identical results across environments.

### 3. Page Transitions and SPA Routing (Unified SPA)
Bracify treats **all page transitions as SPA by default** in both SSR and CSR modes.

- **Seamless Experience**: By avoiding full page reloads, Bracify uses Ajax (Fetch) to retrieve the next page's HTML and dynamically replaces the `<body>` and other DOM elements. This prevents the "blank screen" (flicker) and provides a fast, smooth app-like feel.
- **Permission Persistence**: Crucial for CSR mode. In a `file://` environment, a full page reload resets browser folder access permissions. The SPA approach allows you to maintain permission throughout the session.
- **Automatic Interception**: Standard `<a>` tags for internal links are automatically detected and promoted to SPA transitions. Developers can build SPA apps without writing a single line of JavaScript.
- **Browser History Support**: on the server and on static sites, SPA transitions update the URL in the address bar, and the "Back/Forward" buttons move between the pages (see the next item for the limitation on pages in another folder). In local development mode with a folder selected, pages may not stay in the history ([page transitions in local development mode](./local-mode.md#page-transitions-and-spa-routing)).
- **Links to pages in another folder**: when a link goes to a page in another folder, such as from `news/index.html` to `../index.html`, the CSS may not load, and "Back/Forward" after that may lead to a page that is not found. Write `rel="external"` on links that go to another folder: the whole page is then loaded again and neither happens (for example `<a href="../index.html" rel="external">Home</a>`). The same can happen when a search form (GET) goes to a page in another folder, but `rel="external"` has no effect on forms.
- **Folder URLs**: a URL that ends with `/` shows the `index.html` of that folder (`games/index.html` also opens at `/games/`). A folder without an `index.html` is a missing page; the files in it are never listed.
  On the server, `/games` without the last `/` also goes to `/games/`. In links, write the last `/` too, as in `<a href="/games/">`.
- **On errors**: when the next page is an error such as a 404, the browser loads that page again in full and shows it (for local development mode, see [Missing pages and data](./local-mode.md#missing-pages-and-data)).
- **Links to other sites**: only pages of the same site (origin) are loaded as SPA transitions. Links to other sites open as normal links.

### 4. Loading the Client-Side Engine

Pages displayed by SSR alone don't need a `<script>`, but to use SPA transitions, Local Development Mode (`file://`), or CSR, each page must load the client-side engine in its `<head>`.

In every mode the engine is loaded with this single `<script>`:

```html
<script src="bracify.js"></script>
```

In pages inside a subfolder use a relative path (e.g. `<script src="../bracify.js"></script>`).

- **Server mode**: The server serves the engine at the virtual path `/bracify.js` (root only) as `text/javascript`. Even if the project has a file with the same name, the server's own engine always wins, so SSR and the browser run the same engine version. Conditional requests with ETag are supported.
- **Local Development Mode (`file://`)**: Since there is no server, `bracify.js` must be placed inside your project, reachable from the page by a relative path. Studio's "New project", its scaffold and the CLI build create it automatically. Otherwise copy the repository's `engine/lib/engine.cjs` as `bracify.js` ([`examples/`](../../examples/) refreshes its copy with `npm run sync:examples`).
- **Compatibility**: The previous `/engine/engine.cjs` is still served (as `text/javascript`). During SPA transitions the engine script is recognized by any of the file names `bracify.js`, `engine.js` and `engine.cjs` and is never loaded again.

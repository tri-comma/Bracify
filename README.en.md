[English](./README.en.md) | [Español](./README.es.md) | [Português](./README.pt.md) | [简体中文](./README.zh.md) | [한국어](./README.kr.md) | [日本語](./README.md)

<p align="center">
  <img src="./logo.png" alt="Bracify Logo" width="200">
</p>

# Bracify 🚀

> **The HTML-only web framework. Just Markup.**
>
> No terminal is needed to build an app (Studio, the GUI, covers it). The CLI is an optional tool for static builds.

Bracify is a framework that allows you to build web applications using only HTML markup.
It offers an "HTML-first" development experience that aims to lower the barriers of programming and complex environment setup.

## What is Bracify?

Bracify pursues simplicity: "Build apps just by marking up."

- **For engineers tired of React/Vue**: Be free from complex build settings and the learning curve of heavy frameworks.
- **For markup engineers**: No programming required. Use only your HTML skills to build working web apps, including data integration.

## Demo

![Demo Animation](./demo.gif)

## Key Concepts

- **HTML Markup Only**: Build apps just by marking up HTML without writing programs.
- **Terminal-free Authoring**: Creating pages, previewing and managing data need no terminal. Bracify Studio, the GUI tool, covers it. The CLI (for static builds) is optional.
- **Hybrid Rendering**: Develop with `file://` (CSR), and publish as a server `https://` (SSR) as is.
- **Minimal Setup**: A project needs no configuration files or build steps. The downloadable Studio does not need Node.js (starting from source does; see Quick Start below).
- **Portable**: The project is just HTML. Carry it anywhere and run it immediately.

## Quick Start

Let's start by creating a simple page. It only takes 4 steps.

### 1. Preparation

Download the `Bracify-Studio-…zip` for your computer from [Releases](https://github.com/tri-comma/Bracify/releases), extract it and start Studio (Node.js is not needed). The steps are in [Install and Start](./docs/en/install.md). Do not choose "Source code"; it is not Studio. If there is no zip whose name starts with `Bracify-Studio-` yet, or on Linux, [start from source](./docs/en/deployment.md#development-flow).

Once Studio is running, create a project with "New project" ("Blank" makes a folder with an `index.html`). You can also start from a [template](./docs/en/studio.md#templates): a shop or company site, news, or a list with entry. See [Studio](./docs/en/studio.md) for details of the screens.

### 2. Create HTML

Open that `index.html` in your usual editor ("Show files" in Studio shows where it is) and replace its content with the following:

```html
<!DOCTYPE html>
<html>
<head>
  <!-- Specify data source -->
  <link data-t-source="info" href="/_sys/data/info.json">
  <script src="bracify.js"></script>
</head>
<body>
  <h1>{info.msg}</h1>
</body>
</html>
```

`<script src="bracify.js"></script>` loads the client-side engine (needed for SPA transitions and Local Development Mode; see [Project Structure](./docs/en/project-structure.md)).

### 3. Create Data

Create a file named `/_sys/data/info.json` and write the following:

```json
{
  "msg": "Hello Bracify!"
}
```

### 4. Run

Press "Start preview" in Studio, then "Open preview": `Hello Bracify!` appears in your browser.
The server reads `index.html` and `info.json` on startup, resolves SSI (Server Side Includes) in memory, and returns the response.
When you edit and save a file, OS-level monitoring immediately updates the template in memory.

---

## What You Can Build

One minimal example per feature. See the [Documentation](#documentation) for details.

### Showing data (`data-t-source` and placeholders)

Give a name to JSON data and embed it in text or attributes with `{name.field}`. URL parameters are available as `{?id}`.

```html
<link data-t-source="article" href="_sys/data/articles.json?id={?id}">
<h1>{article.title}</h1>
<p>{article.body}</p>
```

### Lists (`data-t-list`)

Put it on the element to repeat; it is cloned once per record. Sorting, limits and paging are set with URL parameters.

```html
<link data-t-source="articles" href="_sys/data/articles.json?_sort=id&_order=desc&_limit=5">
<ul>
  <li data-t-list="articles"><a href="article.html?id={articles.id}">{articles.title}</a></li>
</ul>
```

### Conditions (`data-t-if`)

Show or hide elements by existence, comparison (`=`, `:gt`, ...), AND (space) and OR (comma).

```html
<span data-t-if="status=published">Published</span>
<div data-t-if="price:gte=1000 stock:gt=0">In stock</div>
<div data-t-if="!user.is_login"><a href="login.html">Log in</a></div>
```

### Saving forms (Data API with server-side validation)

Post a plain `<form>` to the Data API and the data is saved. Constraints such as `required`, `maxlength` and `pattern` are also checked on the server; on failure the user returns to the page with `?error=`.

```html
<form method="POST" action="/_sys/data/articles.json" data-t-redirect="articles.html">
  <input type="text" name="title" required maxlength="100">
  <input type="email" name="email" required>
  <button>Save</button>
</form>
<p>{_sys.query.error}</p>
```

### Parts and layouts (`data-t-include`)

Insert shared parts such as a header, or pour page content into a common layout.

```html
<!-- _parts/layout.html contains <main data-t-content="main-body"></main> -->
<body data-t-include="_parts/layout.html">
  <div data-t-content="main-body"><p>Page content</p></div>
</body>
```

### Pipes (filters)

Format with `|`: dates, numbers, currency, truncation, defaults. `date`, `number`, `currency`, `uppercase`, `lowercase`, `truncate`, `default`, `ternary`, `json`, `lines` and `markdown` are built in.

```html
<p>{ article.updated_at | date: 'yyyy/mm/dd HH:MM' }</p>
<span>{ product.price | currency }</span>
<span>{ article.summary | truncate: 10 | uppercase }</span>
```

### SPA navigation

Plain `<a>` links to internal pages automatically navigate without a full page reload. No JavaScript needed.

```html
<a href="book.html?id=1">Book</a>
```

### Local mode (`file://`, no server)

Open `index.html` in Chrome / Edge by double-clicking and choose the project folder (uses the File System Access API). Data you create, update or delete with an ordinary `<form>` is saved to `_sys/data/*.json` on your computer ([saving forms](./docs/en/local-mode.md#saving-forms)). Each page needs this one line.

```html
<script src="bracify.js"></script>
```

### Studio data manager and scaffold

Studio collects entities and schemas from your HTML, lets you list, create, edit and delete records, and generates list and edit page scaffolds.

## Current Limitations

Bracify is an early-stage project. Please use it with the following in mind.

- **Local mode saves forms only in Chrome / Edge.** Logins, passwords, files, confirmation pages and notifications do not work there ([saving forms](./docs/en/local-mode.md#saving-forms)).
- **Authentication is admin login and members.** On a published site (production mode), data writes are limited to the administrator, and forms anyone may send are opened with `data-t-access="public"` ([Admin login and write protection](./docs/en/auth.md)). Visitors can register and log in as [members](./docs/en/members.md), and can be limited to changing, deleting and seeing only the records they made. Login through external services and two-step verification are not available yet.
- **File uploads work in server mode only.** Local mode (`file://`) and static builds do not handle uploaded files ([File uploads](./docs/en/files.md)).
- **Sites are published to a Linux server you can log in to over SSH.** "Publish" in Studio publishes and updates the site on your own server, such as a VPS ([deployment](./docs/en/deployment.md#publishing-from-studio)). There is no support for specific hosting services. A read-only site can also go on a static host as a static build.

## Documentation

The detailed specification is in `docs/`.

| File | Contents |
| --- | --- |
| [`docs/en/README.md`](./docs/en/README.md) | Table of contents of the documentation |
| [`docs/en/studio.md`](./docs/en/studio.md) | Bracify Studio (project list, previews, data manager, scaffold) |
| [`docs/en/project-structure.md`](./docs/en/project-structure.md) | Project structure, rendering (SSR / CSR / SPA), loading the client-side engine |
| [`docs/en/attributes.md`](./docs/en/attributes.md) | Custom attributes (`data-t-include`, `data-t-source`, `data-t-list`, `data-t-if`, ...), forms and saving |
| [`docs/en/pipes.md`](./docs/en/pipes.md) | Pipes (filters) and the built-in filters |
| [`docs/en/data-api.md`](./docs/en/data-api.md) | Data API (operations, server-side validation, value types) and query conditions |
| [`docs/en/system-variables.md`](./docs/en/system-variables.md) | `_sys` reserved variables and system properties |
| [`docs/en/local-mode.md`](./docs/en/local-mode.md) | Local development mode (`file://`) |
| [`docs/en/database.md`](./docs/en/database.md) | Database configuration and routing priority |
| [`docs/en/deployment.md`](./docs/en/deployment.md) | Build, deployment and development flow |
| [`docs/en/security.md`](./docs/en/security.md) | Security |

## Examples

The [`examples/`](./examples/) folder contains "Bracify Books", a practical library / reading-log app that uses the main features of the documentation. The same files run unchanged in both server mode (SSR + SQLite) and local `file://` development mode. See [`examples/README.md`](./examples/README.md) for how to run it and a feature-to-file map.

## Contributing

This project is developed by a single maintainer, so Pull Requests from third parties are not accepted. Issues (bug reports, feature requests, and questions) are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

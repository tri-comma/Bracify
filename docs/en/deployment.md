# Deployment and Development Flow

[← Documentation index](./README.md) | Language: [日本語](../ja/deployment.md) | **English**

## Deployment

There are four ways to publish a Bracify site. There is no service-specific support (Vercel, Netlify, etc.) and no Zip export.

- **Publish to your own server from Studio (recommended)**: from Studio's screens alone, publish and update the site on a Linux server you can log in to over SSH. It works like the preview, form saving included. See [Publishing from Studio](#publishing-from-studio).
- **Export as a static site (Studio)**: from Studio's screens alone, write the same HTML as the server (SSR) into a folder, with the content edited in Studio's data manager. Upload the folder on the screen of any host that serves static files (S3, Netlify, GitHub Pages, a rental server's public folder, and so on). Forms cannot save data. See [Exporting a static site from Studio](#exporting-a-static-site-from-studio).
- **Publish as a static site (CLI build)**: `node cli/index.js <input-dir> <output-dir>` (or the `bracify` command, once the `cli` package is installed) writes the same HTML as the Studio export into the output folder (for CI and scheduled builds). The output is static and read-only: the Data API (`/_sys/data/*.json`) is not part of it, so forms cannot save data. Any host that can serve static files can publish it. See [CLI build](#cli-build).
- **Run server mode yourself (advanced)**: start the server with `node engine/start.cjs <project-path> [port]` (see [Starting server mode](#starting-server-mode)). Data is stored in SQLite (`_sys/data.db`), so you need a host that runs Node.js (20.19 or later in 20.x, 22.12 or later in 22.x, or 24 or later) and keeps files on disk. Serverless platforms with an ephemeral file system do not fit.

**Before you publish**: in production mode, data writes are limited to the administrator. Add `data-t-access="public"` to the forms that anyone may send, and set an admin password on the Studio settings screen if you need admin operations or use [members](./members.md) ([Admin login and write protection](./auth.md)).

## Publishing from Studio

### What you need

- A Linux server you can log in to over SSH (a VPS or similar), with an x86_64 or arm64 CPU and the glibc C library (common distributions such as Ubuntu, Debian and AlmaLinux). Servers with musl, such as Alpine Linux, and Windows servers are not supported.
- The server's address, a user name and a password (or a private key).
- Internet access from the server (nodejs.org, npm, GitHub).
- For HTTPS: a domain with DNS pointing it at the server's address, the ability to log in as `root`, and ports 80 and 443 reachable from outside.

### Steps

1. Open the project in Studio and press "Publish". If the HTML has mistakes, Studio tells you here ([Check](./studio.md#check)).
2. Enter the server's address, the user name and the password (or a private key). For HTTPS, enter the domain as well.
3. Press "Publish". Studio diagnoses the server, prepares what is needed and publishes the site. The screen shows the progress (the first time takes a few minutes).
4. When it finishes, the site's URL is shown.

To update the site, press "Publish" on the same screen. From the second time on, no password is needed.

### What Studio does

- **Diagnosis**: checks the OS (Linux), the CPU, the C library, write access to the home directory, and whether `curl` or `wget`, `tar` and `crontab` exist. With a domain, it also checks that the user is `root` and that ports 80 and 443 are not used by another program. If anything is missing, it stops without changing anything and says why (only a missing `crontab` does not stop it; the screen then says the site will not start automatically after the server restarts).
- **Node.js**: if the server has no Node.js that works (20.19 or later in 20.x, 22.12 or later in 22.x, or 24 or later), Studio downloads the official binary, verifies its checksum and puts it in `~/.bracify/node`. The server's system is not touched.
- **Bracify**: sends the same engine version that Studio runs to `~/.bracify/engine/` and installs the modules it needs.
- **Project**: sends the project files to `~/.bracify/sites/<project id>/app`. From `_sys` only the settings file (`_sys/settings.json`), the mail password (`_sys/secrets.json`; [inbox and notifications](./notify.md#how-the-password-is-stored)), the seed data (`_sys/data/*.json`) and the [code](./hooks.md#publishing-from-studio) you allowed (if any) are sent; `_sys/data.db`, `node_modules` and folders or files starting with `.` (except `.well-known` at the top; [files that are not public](./project-structure.md#files-that-are-not-public)) are not. The new files replace the published folder only after they have all arrived, so a failed publish never breaks the published site.
- **Time zone**: if the [site's time zone](./settings.md#settings-the-user-decides) is not saved yet, the time zone of this computer is saved to the settings before they are sent. The log on the screen shows the time zone that was saved. To change it, choose another one in "Time zone" on the settings screen and publish again. If you edited the settings file by hand and the name is wrong, it is not overwritten: the log says so, and the site uses the time zone of the server.
- **Data**: the server's data lives in `~/.bracify/sites/<project id>/data/data.db`. [Members](./members.md) are in `members/accounts.db` of the same `data` folder. Members on this computer are not sent, not even the first time (so on the published site, only the administrator can edit the records they created), and publishing again does not change the members on the server. Only the first publish sends a copy of your local data (`_sys/data.db`) and the uploaded files (`_sys/uploads`, [file uploads](./files.md)). Later publishes never overwrite the server's data or files. If you edit a data file (`_sys/data/*.json`) and publish, however, the server replaces the entities that were not written on the server by forms or the like with the new file's content. Entities written on the server are not replaced, and a warning is logged ([data files](./data-api.md#data-files-_sysdatajson)). If data with one record, such as site settings, split into two on the server, see [Fixing data that split into two records](./data-api.md#fixing-data-that-split-into-two-records).
- **Running**: keeps the site running, restarts it if it stops, and starts it again after the server restarts (`@reboot` in `crontab`). An update restarts the site. Studio decides the runtime settings (port, data location and so on; see [Starting server mode](#starting-server-mode)).
- **HTTPS**: with a domain, Studio puts Caddy in `~/.bracify/caddy` to answer on ports 80 and 443 and to obtain and renew the certificate automatically. The site itself then listens on 127.0.0.1 only.
- **Without a domain**: the site is published at `http://<address>:<port>/` (Studio picks the first free port from 8080 and keeps it across updates). The connection is not encrypted, so use a domain for real use.
- **Check**: finally, Studio connects to the site on the server and confirms that it answers before showing the URL.

### What is stored and what is not

- The target (address, port, user name, domain) and the fingerprint of the server's key are stored in Studio's own data, not in the project, so they are never published.
- Passwords and pasted private keys are never stored. They are used for the first connection only, which adds Studio's own key (`.bracify/studio/id_ed25519` in your home folder) to the server's `~/.ssh/authorized_keys`; later connections use that key. The progress log never contains passwords or keys either.
- Studio refuses to connect to a server whose key differs from the one recorded on the first connection (protection against impersonation). If you rebuilt the server, clear the record with "Forget server" on the screen and publish again with the password.

## Exporting a static site from Studio

### Steps

1. Open the project in Studio and press "Export static site".
2. Choose the folder to export to ("Choose..." picks a folder, or type its path). From the second time on, the previous folder is filled in.
3. Check "What does not work on a static host" on the screen and press "Export".
4. The number of exported files is shown. If some files were not written or some pages could not be built, the reasons are shown with it. Upload the folder on the screen of the host you use.

After changing the content, press "Export" on the same screen and upload again.

### What is exported

The export uses the same process as the [CLI build](#cli-build). The data (the content edited in Studio's data manager; the names in the project's `mock-data.json`, if there is one, come from that file), what is written out and what is not, and the handling of `data-t-source` are the same as for the CLI build.

Files and folders starting with `.` (except `.well-known` at the top) are not exported. If the project has any, the screen shows the names of what is left out before you press "Export".

If a page cannot be built (a part that is not found, for example), the other pages are still exported and the pages that could not be built are listed. For such a page, the copy from the previous export, if any, is kept.

### What does not work on a static host

Before you press "Export", the screen checks the project's pages and lists what does not work on a static host. The list does not stop the export.

- **Saving forms**: pages with a form that sends to `_sys/data/`. Sending it saves nothing (a static host has no Data API).
- **Pages whose content depends on the URL query**: pages with a `data-t-source` whose href uses `{?id}` or the like. That data is not shown. On a search page where visitors type the words (`_q={?q}`), searching does not narrow the list: nothing is shown if the list is inside `data-t-if="_sys.query.q"`; otherwise all records (up to `_limit`) are always shown. Even with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required), a page whose `?id=...` has no data is not a 404.
- **Pages that use today's date**: pages that use `{_sys.today}` or `{_sys.now}`. They stay at the time of the export: when the day changes, articles whose publish date has come do not appear and past events do not go away. To update them, export and upload again. For pages that change every day, [publish from Studio](#publishing-from-studio) instead.
- **Pages only the administrator or members can see**: pages whose `<meta name="bracify-access">` is `admin` or `user` ("Protecting pages" in [admin login](./auth.md), [member-only pages](./members.md#member-only-pages)). A static host has no login, so these pages are **not exported** (so that data such as an inbox never becomes a file anyone can read). The forms for registering, logging in and logging out do not work either.
- **Data with limited readers**: data with [`data-t-read`](./members.md#rules-for-what-can-be-seen-data-t-read) (also data limited to the administrator because of a folder that cannot be read) is exported empty (0 records), and a warning is shown. `_mine` is always `false`.
- **Pages that use a custom data source** (advanced): pages that read a [data source](./hooks.md#where-it-does-not-run) in `_sys/sources` are **not exported**, because code does not run.

Forms, URL queries and today's date that are only inside a part chosen by the data (such as `data-t-include="_parts/{article.part}.html"`) are not in this list.

### The export folder

- You cannot choose the project folder, a folder inside it, or a folder that contains the project.
- Paths that differ only in upper and lower case count as the same folder (so the project cannot be chosen on macOS and Windows, which do not tell case apart).
- The folder is created if it does not exist.
- A folder you export to for the first time must be empty. If it is not, nothing is written and the reason is shown (so no other files are deleted or overwritten).
- When you export to the same folder as last time, the files are replaced with the new content, and files written last time but not this time (a deleted page, for example) are deleted. Files and folders starting with `.` that an earlier version exported are deleted too, if everything in them is as it was exported. If anything has changed (a `.git` you use in the export folder, for example), nothing in it is deleted and its name is shown, so check it before you upload. `.htaccess` and `.nojekyll` are not deleted and count as files you added yourself.
- Only files exactly as the previous export wrote them are replaced or deleted. Studio remembers a fingerprint (hash) of each file it wrote and compares it at the next export. Files you added yourself, and exported files you changed afterwards, are never replaced or deleted. When a new page would have the same name as such a file, that page is not written and the reason is shown.
- Symbolic links (links pointing somewhere else) inside the export folder are not followed. When a file would have to be written through one, that file is not written and the reason is shown (so files outside the folder are never changed or deleted).
- If the export fails partway (a full disk, for example), or you quit Studio partway, the files written so far are still recorded. You can export to the same folder again (after a failure, fix the cause first).
- The export folder and the list of files written last time are stored in Studio's own data, not in the project, so they are never published.

## CLI build

`node cli/index.js <input-dir> <output-dir>` writes each page of the input folder into the output folder as the same HTML the server (SSR) returns for that page. It is the same process as the Studio export ([Exporting a static site from Studio](#exporting-a-static-site-from-studio)). Other files in the output folder are not deleted. It needs the same Node.js as server mode (20.19 or later in 20.x, 22.12 or later in 22.x, or 24 or later).

### Data

- **Same result as SSR**: `data-t-source` is resolved by the same code as the server: the conditions in the href (filters on field values and their operators, `_q`, `_q_in`, `_sort`, `_order`, `_limit`, `_offset`, `_fields`), `_limit=1` giving a single record, `{source._total}`, and the `_limit` cap ("Max `_limit`" in the [settings](./settings.md)).
- **Where the data comes from**: like the server, the project's data (`_sys/data.db`, or the `data.db` in `BRACIFY_DATA_DIR` when it is set). What you edited in Studio's Data manager goes into the output as is. When there is no `data.db` yet (the server has never been started), the data files (`_sys/data/*.json`) are read. If a file was edited after the import, its content is used by the same rules as the server ([data files](./data-api.md#data-files-_sysdatajson)). The build never creates `data.db` and never changes data.
- **`mock-data.json` (optional)**: placed at the top of the input folder, the data under each name in it (a `data-t-source` name) is used instead of the project's data. Conditions are applied as in [local mode](./local-mode.md#data-filtering-and-control-common-specs). Names not in the file read the project's data.
- **External feeds** ([external feeds](./attributes.md#external-feeds-rss--atom)): fetched again on every build (the cache interval is not used). When a feed cannot be fetched, the project's cache (what the Studio preview fetched) is used, or an empty list if there is none. The build never changes the cache.
- **Today's date and the time zone**: `{_sys.today}` and `{_sys.now}` are the time the build started ([what does not work on a static host](#what-does-not-work-on-a-static-host)). If the [site's time zone](./settings.md#settings-the-user-decides) is not saved, the time zone of the computer running the build is used. CI machines are often set to UTC, so choose the time zone on Studio's settings screen first.
- **Values that are not written out**: [password fields](./data-api.md#password-fields), and the file fields of an entity that notifies ([Inbox and notifications](./notify.md)), are left out of the pages, as by a server in production mode. No record of data with `data-t-read` is written out, and the [creator](./data-api.md#the-creator-_created_by-and-_mine) is left out of all data. The same goes for the data in `mock-data.json`. When the forms cannot be read, so that it is not known which fields are passwords, nothing is written out and the reason is shown.

### What is written out and what is not

- Folders and files starting with `_` (`_parts`, `_sys`) and `mock-data.json` are not written out.
- Folders and files starting with `.` (such as `.env` and `.git`, at any depth) are not written out, and their names are shown in a warning. Only the `.well-known` folder at the top is written out ([files that are not public](./project-structure.md#files-that-are-not-public)). If you need a file for your host, such as `.htaccess` or `.nojekyll`, put it into the output folder yourself (for the Studio export, the export folder). Later exports do not delete it.
- When the output folder has files or folders starting with `.` with the same name as something left out, a warning is shown. If an earlier version wrote them, delete them before you upload (the CLI build does not delete them).
- Symbolic links (links pointing somewhere else), to files or to folders, are not written out, and a warning is shown (so files outside the project are never published).
- Pages only the administrator or members can see (pages whose `<meta name="bracify-access">` is `admin` or `user`, also when it is in a layout, a part, or a part chosen by data, `data-t-include="{...}"`, and whether the `.html` extension is in upper or lower case) are not written out, and a warning is shown. As on the server, this is also checked on the page after the data has been applied. A static host has no login, so writing them out would let anyone read their data.
- Pages where a data source with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required) has no data are not written out, and this is reported. A page with a data source that uses the URL query (`{?id}` and the like) is written out, since the build cannot tell whether there will be data. A page whose required data could not be read is handled as a page that could not be built.
- Pages that read a [custom data source](./hooks.md#where-it-does-not-run) (`_sys/sources`; advanced) count as pages that could not be put together, and are not written out. If `mock-data.json` has data of the same name, that is used and the page is written out.
- Other files in the output folder are not deleted, so pages written out before stay there. When there are fewer pages than before, write to an empty folder (the Studio export [deletes the pages of the previous export](#the-export-folder) by itself).
- [`404.html`](./project-structure.md#error-pages-404html-and-500html) is written out so that its CSS and links also work when it is shown for a URL in a subfolder (this needs JavaScript in the browser). GitHub Pages, Netlify and others use the `404.html` at the top automatically. On a host that does not, choose it as the 404 page on the host's settings screen. `500.html` is written out too; whether it is used depends on the host.
- `bracify.js` is placed at the top of the output folder (so the result also works over `file://`).
- The data resolved by the build is embedded in each page in the same form as SSR. In the browser, `bracify.js` uses it and does not fetch it again (a static host has no Data API, so a fetch would be a 404).
- A `data-t-source` whose href uses the URL query (`{?id}` and the like) has no query at build time, so data for that condition is not embedded. The browser tries to fetch it, which fails on a static host. Pages whose content depends on the query (detail pages and the like) do not suit static publishing.

## Starting server mode

```
node engine/start.cjs <project-path> [port] [--dev] [--allow-code]
```

- **Production mode (default)**: files are not watched. Restart the server after changing HTML or parts. Changes to the settings file (`_sys/settings.json`, see [Settings](./settings.md)) apply from the next request without a restart. Write protection and page protection are enforced ([Admin login and write protection](./auth.md)).
- **Development mode (`--dev`)**: changes to HTML and parts are picked up from the next request. Open pages also [update by themselves](./studio.md#3-automatic-preview-updates) (pages in production mode do not include this). Studio adds `--dev` automatically to the preview servers it starts. When you start the server yourself, only pages opened by `localhost` or an IP address update by themselves. Write protection and page protection are not enforced; a warning is logged for each write that production mode would refuse.
- **`--allow-code` (advanced)**: runs the [write hooks and custom data sources](./hooks.md#starting-the-server-yourself) of the project. Without it they do not run, and saving data that has a hook is refused.
- **Where to publish**: publish the site at the top of a domain. Publishing in a subfolder such as `https://example.com/shop/` is not supported (a site exported as a static site can be published there).
- **Port**: the port argument, then the `PORT` environment variable, then 3000.

The following environment variables are [runtime settings](./settings.md#runtime-settings-users-never-touch-them) that the publishing mechanism decides automatically. Use them only when you run the server yourself.

| Environment variable | Meaning | Default |
|---|---|---|
| `BRACIFY_DATA_DIR` | The folder for `data.db`, the members (`members`) and the like. Use it to keep the data apart from the project files so that only the data persists. The folder is created if missing. Put it outside the project folder that is published (inside it, [Bracify's own files are still not public](./project-structure.md#files-that-are-not-public)) | The project's `_sys` |
| `BRACIFY_HOST` | The address to listen on. Set it to `127.0.0.1` when running behind a reverse proxy on the same machine | All addresses |
| `BRACIFY_TRUST_PROXY` | When `1`, `X-Forwarded-Proto` / `X-Forwarded-For` on requests from the same machine (`127.0.0.1` / `::1`) are trusted to tell whether the original request was HTTPS and where it came from. These headers from any other peer are ignored | Not trusted |

With `BRACIFY_DATA_DIR`, the seed data (`_sys/data/*.json`) and the settings file (`_sys/settings.json`) are still read from the project's `_sys`.

## Development Flow

If you only want to use Studio, download it as described in [Install and Start](./install.md). This section explains how to start Studio from the source in the repository (for developers; also for Linux, and while no zip whose name starts with `Bracify-Studio-` is available).

1. Install Node.js 22.12 or later, get the repository, and run `npm install` at the root (this also sets up the native SQLite module).
2. Run `npm start` at the root to launch Studio. The list of your projects appears. The first time, it downloads Electron itself, so it needs an internet connection and takes a while.
3. Create a project with "New project", or open an existing folder with "Open project", then press "Start preview" ([Bracify Studio](./studio.md)).
4. Edit `index.html`, `_parts/header.html`, etc. When you save, open pages [update by themselves](./studio.md#3-automatic-preview-updates).
5. To publish, publish to your own server from Studio, export a static site, or run server mode on a host that runs Node.js, as described under "Deployment" above.

Even when you start from source, the only terminal work is the launch in steps 1 and 2. Building the site after that needs neither a terminal nor configuration files. When Studio starts a project's server, it uses Studio's own runtime (Electron), so running a project does not require a separate Node.js. The CLI (static build) is optional and needs Node.js.

# Development Tools (Bracify Studio)

[← Documentation index](./README.md) | Language: [日本語](../ja/studio.md) | **English**

`Bracify` provides a dedicated GUI tool (code name: **Bracify Studio**) to maximize the developer experience.
This tool operates in a hybrid configuration of an Electron-based "Launcher" and an "Admin Dashboard (Web App)" built with `Bracify` itself.

## 1. Bracify Launcher (Desktop)

A lightweight wrapper application to launch the Admin Dashboard.

- **System Server**: Starts a system management API server upon application launch.
- **Launch**: Automatically opens the Admin Dashboard in a browser (or Electron window).

## 2. Admin Dashboard (Web)

An integrated management screen that consolidates all operations.

- **Project Control**:
  - **Open Project**: Opens a folder selection dialog via the system API to load projects.
  - **Start/Stop Server**: Specifies a port number to start the preview server for the target project.
  - **Concurrent multi-project execution**: Each project runs as an independent child process (`node engine/start.cjs <path> <port> --dev`, in development mode, so [the preview updates by itself](#3-automatic-preview-updates) when you save), so several can run at the same time.
    - Start/stop uses plain `<form method="POST">` (SSR), no JavaScript required.
      - `POST /_sys/server/start` (field: `id` = project ID)
      - `POST /_sys/server/stop` (field: `id`)
      - After processing, redirects (303) to `data-t-redirect`, else the Referer, else `/`. On failure it redirects back with `?error=message` appended so the page can show `{?error}`.
    - The `port` of the `projects` entity is used. If empty, probing starts at 3000; if the configured port is busy, free ports are probed upward from that port. The port actually used overwrites `port` in the record.
    - This feature is enabled only on the server running as the system server (Studio); elsewhere `/_sys/server/*` returns 404. POSTs whose `Origin` header does not match `Host` are rejected with 403. If a child process exits unexpectedly, `status` is updated to `stopped`.
    - The result (`status` = `running`/`stopped`, `pid`, actual `port`) is written back to the project record and shown on the dashboard.
    - Stopping the system server also stops all child processes it started.
- **Data Manager**:
  - Automatically collects entities and schema from the project's HTML, and provides data listing, create/edit/delete (CRUD) and scaffolding. The pages are `studio/data/index.html?project=<id>` (entity list) and `studio/data/entity.html?project=<id>&entity=<name>` (schema, records, create form), all JavaScript-free SSR forms.
  - **Entity discovery**: scans every `*.html` in the project (excluding `node_modules`, `_sys` and files and folders starting with `.`; `_parts` is included) and collects entities from:
    - the `href` of `data-t-source` (`_sys/data/<entity>.json`)
    - `<form action="..._sys/data/<entity>.json">` and the `name` of its `input` / `select` / `textarea` (`data-t-redirect` is skipped; dotted names such as `a.b` are nested fields)
    - `{<source>.<field>}` placeholders that use a known source name (type `unknown`)
    - existing DB records (fields not defined by forms get `number` / `boolean` / `string` / `object` inferred from values)
  - **Schema info**: per field, the type (`text` / `number` / `email` / `date` / `checkbox` / `enum` (options of a `select`) / `unknown`, ...), `required`, `maxlength`, `minlength`, `min`, `max`, `pattern` and `accept` (`type="file"`). The record values of file fields are shown as a link with the file name (files cannot be sent from the Data screen).
  - **Validation limits**: field names must match `[A-Za-z0-9_.-]` (others are ignored). `required` is not enforced for `checkbox` (an unchecked box is not submitted). Values longer than 1000 characters are rejected by `pattern` checks. A `pattern` containing nested quantifiers (e.g. `(a+)+$`) is not enforced for safety and the field's `patternSkipped` is `true` in the schema.
  - **CRUD**: operates directly on the target project's data (`<project>/_sys/data.db` and that project's routing config). Studio's own DB is not affected.
    - Fields that are a `<textarea>` in a form, and fields whose value has a line break, are edited in a multi-line box (a one-line box would lose the line breaks on save). A field that has a control of its own in another form (a number, a date, a list of choices and so on) keeps that control. A difference only in the kind of line break (CRLF or LF) is not a change. The edit page of the scaffold also uses `<textarea>` for `<textarea>` fields. Texts are shown as typed; to see them with [`lines` or `markdown`](./pipes.md#lines), open the page in the preview.
    - The right end of the record list shows when each record was created (Created) and updated (Updated), in the target project's time zone. They are set automatically, so they are not in the create and edit forms or the schema ([created and updated times](./data-api.md#created-and-updated-times)).
    - `POST /_sys/studio/records?project=<id>&entity=<name>` (create), `POST /_sys/studio/records/update?project=<id>&entity=<name>&id=<id>` (update), `POST /_sys/studio/records/delete?project=<id>&entity=<name>&id=<id>` (delete)
    - Create/update are validated server-side against the discovered schema (`required` / `maxlength` / `minlength` / `min` / `max` / `pattern` / type); on failure the response is a 303 redirect back with `?error=message`. On success it redirects to `data-t-redirect`, or the Referer. An update is partial, like the Data API's `PUT`: fields that are not submitted (including fields outside the schema) keep their stored values. A schema `checkbox` that is not submitted counts as unchecked and becomes `false`.
    - **Data files** ([data files](./data-api.md#data-files-_sysdatajson)): when the entity has `_sys/data/<entity>.json`, all its records are also written to the file after each create, update and delete (except while the file and the data disagree, for entities with a password field, and while a page cannot be read for its forms). The file is written through a temporary file that replaces it. Change [one-record data](./data-api.md#one-record-data-site-settings-and-the-like) such as site settings with "Edit", not with "Create" or "Delete". "Edit" writes only the rows and fields that have an input on the screen. A field that holds a whole list or a group of values is only shown: change it with a form on your site (it cannot be entered with "Create" either). The other rows of a list, and fields that are not on the screen, stay as they are.
    - `POST /_sys/studio/records/sync?project=<id>&entity=<name>` (resolves a disagreement; field `use` = `file` (replace the data with the file's content) or `data` (rewrite the file with the current data)): then redirects (303) to `data-t-redirect`, or else the Referer.
    - **External feeds** ([external feeds](./attributes.md#external-feeds-rss--atom)): a source whose `data-t-source` is an external feed URL appears in the entity list as "Feed". Its screen shows the URL, when it was last fetched, the reason when it could not be fetched, and the fetched items. It is read-only: no create, update, delete or Scaffold. There is one row per feed URL (without the conditions starting with `_`): feeds with the same source name but different URLs get separate rows, and so does a feed with the same name as an entity. "Refresh now" (`POST /_sys/studio/feeds/refresh?project=<id>&url=<feed URL>`) fetches it again without waiting for the cache. SSR data source: `_sys/studio/feed.json?project=<id>&url=<feed URL>` (`{feed.name}`, `{feed.url}`, `{feed.fetchedAt}`, `{feed.error}`, `feed.items`).
    - SSR data sources (virtual hrefs for Studio pages only): `_sys/studio/entities.json?project=<id>`, `_sys/studio/records.json?project=<id>&entity=<name>` (supports the same filters, `_q`, `_sort`, `_limit`, `_offset` as the Data API), `_sys/studio/schema.json?project=<id>&entity=<name>` and `_sys/studio/sync.json?project=<id>&entity=<name>` (whether there is a file `{sync.file}`, whether they disagree `{sync.conflict}`, the number of records in the file `{sync.fileCount}` and in the data `{sync.dataCount}`, the number of records that replacing with the file would delete `{sync.removed}` and change `{sync.replaced}`, whether the data has changes that are not in the file (forms and the like) `{sync.dataChanged}`, and why Studio cannot write the file `{sync.unwritable}` (empty when it can)). The "Use the file" form sends the fingerprint of the data as shown, `{sync.dataHash}`, in the field `expect`; if the data has changed, nothing is done and it redirects back.
  - **Scaffold (development only)**: `POST /_sys/studio/scaffold?project=<id>&entity=<name>` generates `<entity>/index.html` (list and delete forms) and `<entity>/edit.html` (create/edit form with `type` / `required` / `maxlength` / `pattern` matching the schema, `<label>`s, and the display of the summary error `{_sys.query.error}` and the per-field errors `{_sys.errors.<field>}`) in the target project. Password fields are not shown in the list ([password fields](./data-api.md#password-fields)). When the schema has a file field, the edit page's form gets `enctype="multipart/form-data"` and an `<input type="file">` with `accept`, and the list page links to the file (an `<img>` for image fields) ([file uploads](./files.md)). The output uses only documented Bracify attributes and posts its forms to the root-absolute `/_sys/data/<entity>.json`, and never overwrites existing files (it returns an error instead).
  - **Inbox scaffold (development only)**: `POST /_sys/studio/scaffold/inbox?project=<id>&entity=<name>` generates `<entity>/inbox.html` ([inbox](./notify.md#inbox)) in the project. It has `<meta name="bracify-access" content="admin">` and shows the records newest first by `received_at`, 50 at a time, with every field, the time received, links to the previous and next pages and a delete form. It is used from "Create inbox page" on the entity screen, and never overwrites an existing file (it returns an error instead).
  - Like `/_sys/server/*`, these features are enabled only on the system server (Studio) (404 elsewhere), and POSTs whose `Origin` differs from `Host` are rejected with 403. `entity` may contain only letters, digits, `_` and `-` (not starting with `_`).
- **Project Settings**:
  - The per-project settings screen (`studio/settings.html?project=<id>`, opened with "Settings" on the project screen). It changes the "Settings the user decides" in the [settings list](./settings.md) and saves them to the target project's `_sys/settings.json`. It is a JavaScript-free SSR form.
  - `POST /_sys/studio/settings?project=<id>` (save): validates the values; on failure nothing is saved and the response is a 303 redirect back with `?error=message`. On success it redirects to `data-t-redirect`, or the Referer. A field saved empty is removed from the file and goes back to its default. Entries in the file that Bracify does not know are kept. The file is written through a temporary file and a rename, so an interrupted save never leaves a broken file.
  - Admin password ([admin login](./auth.md#setting-the-admin-password)): saved with the form fields `adminPassword` (8 to 1024 characters; empty leaves it unchanged) and `removeAdminPassword` (ticked removes it). Only `adminPasswordHash` (a scrypt hash) is written to the file. The data source returns only whether a password is set (`{settings.adminPasswordSet}`) and the name of an overriding environment variable (`{settings.env.adminPassword}`), never the hash or the password.
  - Spam protection limits ([protecting forms anyone can send](./auth.md#protecting-forms-anyone-can-send-spam-protection)): `publicPerMinute`, `publicPerDay` and `publicMaxRecords`. As with the other settings, an empty field goes back to the default.
  - Maximum upload size ([file uploads](./files.md#validation)): `uploadMaxMB` (1 to 100; empty goes back to the default, 5).
  - How often feeds are fetched again ([external feeds](./attributes.md#external-feeds-rss--atom)): `feedCacheMinutes` (1 to 1440; empty goes back to the default, 30).
  - The site's time zone ([settings](./settings.md#settings-the-user-decides)): choose it from the "Time zone" list (`timeZone`). When you register the project in Studio and when you publish, the time zone of this computer is saved automatically if none is saved yet, so you normally do not need to choose it.
  - Mail ([inbox and notifications](./notify.md#email-notification-and-auto-reply-optional)): `mailService`, `smtpHost`, `smtpPort`, `smtpSecurity`, `smtpUser`, `notifyTo`, `mailFrom`, `autoreplySubject` and `autoreplyText`. The password comes in the form fields `smtpPassword` (empty leaves it unchanged) and `removeSmtpPassword` (checked removes it) and is stored in `_sys/secrets.json` (a `secrets.json` line is added to `_sys/.gitignore` when it is missing, and the file is created when there is none). The data source never returns the password, only whether one is set (`{settings.smtpPasswordSet}`). Fields that are not on the screen, such as `webhookUrl`, are kept on saving.
  - `POST /_sys/studio/settings/test-mail?project=<id>` (test mail): sends a test mail to "Notify to" with the saved settings and goes back to the settings screen with a 303, adding `?mail=sent` on success or the reason the mail server gave in `?error=` on failure.
  - "Protection" on the project screen: from the `protection.json` written by the preview server (in the project's `_sys`), it shows today's and the total refused sends (per reason) and the entities above 80% of the cap. SSR data source: `_sys/studio/protection.json?project=<id>`.
  - SSR data source: `_sys/studio/settings.json?project=<id>`. It returns the saved values (`{settings.maxLimit}`), the values in effect (`{settings.effective.maxLimit}`), the defaults (`{settings.defaults.maxLimit}`) and the name of an overriding environment variable (`{settings.env.maxLimit}`, empty when none).
  - Like the other `/_sys/studio/*` features, it works only on the system server (Studio) (404 elsewhere), and a POST whose `Origin` differs from `Host` is refused with 403.
- **Publish**:
  - The screen that publishes and updates the project on your own server over SSH (`studio/publish.html?project=<id>`, opened with "Publish" on the project screen). The steps and what Studio does are in [Deployment](./deployment.md#publishing-from-studio). It is a JavaScript-free SSR form; while publishing, the page reloads itself to show the progress.
  - `POST /_sys/studio/publish?project=<id>` (start publishing; fields `host`, `port`, `user`, `password`, `privateKey`, `passphrase`, `domain`): validates the input, starts publishing in the background and redirects (303) to `publish.html?project=<id>`. If a publish of the same project is running, no new one starts.
  - `POST /_sys/studio/publish/forget?project=<id>`: clears the recorded fingerprint of the server's key (for a rebuilt server).
  - If the site's time zone is not saved yet, the time zone of this computer is saved to `_sys/settings.json` before publishing ([deployment](./deployment.md#what-studio-does)).
  - SSR data source: `_sys/studio/publish.json?project=<id>`. It returns the target (`{publish.target.host}` and so on) and the state and log of the last publish (`{publish.job.status}`, `publish.job.log`). Passwords and private keys are never returned.
  - On each publish or update, Studio reads the server's `protection.json`, saves the refused sends and the entities near the cap on the `projects` record, and shows them on the Publish screen (`{publish.protection...}`; empty when the server has no record).
  - The target and the key fingerprint are stored on Studio's own `projects` record; passwords and pasted private keys are not stored. Studio's own SSH key is created at `.bracify/studio/id_ed25519` in the user's home folder.
  - Like the other `/_sys/studio/*` features, it works only on the system server (Studio) (404 elsewhere), and a POST whose `Origin` differs from `Host` is refused with 403.
- **Export**:
  - The screen that exports the project as a static site into a folder (`studio/export.html?project=<id>`, opened with "Export static site" on the project screen). The steps and what is exported are described in [Deployment](./deployment.md#exporting-a-static-site-from-studio). It is an SSR form that uses no JavaScript.
  - `POST /_sys/studio/export?project=<id>` (export; field `dir` = the absolute path of the export folder): validates the folder, exports with the same process as the [CLI build](./deployment.md#cli-build), and redirects (303) to `export.html?project=<id>` (`?exported=<number of files>` on success, `?error=message` on failure; when some files were written and others were not written or some pages could not be built, `?exported=<number of files>&error=message` shows both). The response waits until the export has finished.
  - `POST /_sys/studio/export/choose?project=<id>`: opens a folder dialog in the Studio desktop app, stores the chosen folder as the export folder, and redirects (303) to `export.html?project=<id>`. Outside the desktop app (opened in a browser) it is not available and redirects with `?error=`; type the path into the `dir` field instead.
  - SSR data source: `_sys/studio/export.json?project=<id>`. Returns the export folder (`{export.dir}`), the list of what does not work on a static host (`export.warnings`; each item has `page` (the page path) and `kind` (`form`, `query`, `admin` or `today`)), the list of names starting with `.` that are not exported (`export.leftOut`; each item has `name`, the path, ending with `/` for a folder), and the record of the last export (`{export.last.at}`, `{export.last.files}`).
  - The export folder and the list of files written last time (with a hash of each file's content) are stored in Studio's own `projects` record (`exportDir`, `exportFiles`).
  - Like the other `/_sys/studio/*` features, it works only on the system server (Studio) (404 elsewhere), and a POST whose `Origin` differs from `Host` is refused with 403.
- **API Monitor**:
  - Check communication logs.

## 3. Automatic preview updates

Keep a preview started from Studio open in your browser, and it shows your changes as soon as you save. You do not need to reload the page (F5), and there is nothing to set up.

The preview updates when you change:

- Pages (HTML) and parts (`_parts/`)
- CSS, JavaScript and images
- Data files (`_sys/data/*.json`)
- Data in Studio's data screens (create, update, delete)

How it works:

- **When only CSS changes**: the look changes without loading the page again, so what you have typed stays. Pages that read CSS of the site with `@import`, and pages that show a page of the site in an `<iframe>`, are loaded again.
- **While you are filling in a form**: the page is not loaded again by itself, so your input is not lost. "Files have changed." appears at the bottom right; press "Update" when you are ready. Updating clears what you have typed. The same happens on a screen that shows input errors.
- **When you save several times in a row**: the page updates once.
- **Several tabs**: each open tab updates. A tab in the background updates when you go back to it.
- **When you stop the preview and start it again**: open pages update once when they reconnect.

None of this is included in published sites or exported files.

### When it does not update by itself

Reload the page yourself in these cases:

- **Data sent from a form in the preview**: it appears on the screen after sending, but other tabs do not update.
- **When there is data received from forms and the like**: editing and saving the data file of the same data (`_sys/data/*.json`) may not change what is shown. Choose in Studio which data to use ([data files](./data-api.md#data-files-_sysdatajson)).
- **When you move or rename a whole folder**: changes to the files in it may not be noticed. If the page is still old after you reload it, stop the preview and start it again.
- **When you open the preview by anything other than `localhost` or an IP address**: for safety, a preview opened by a name such as `http://my-pc:3000/` does not update by itself. To check on a phone, open it by IP address, such as `http://192.168.1.10:3000/`.
- **When the preview is embedded in another screen**: a preview shown inside a frame (`<iframe>`) of another page, such as a browser built into an editor, does not update by itself. Open it directly in a browser tab.
- **When the page has a strict CSP (limits on what it may load)**: a page that does not allow scripts and connections of its own site does not update by itself.
- **Data in an external database**: changing it in Studio does not update the preview.
- **When you open the files directly from the folder (`file://`)**: pages do not update by themselves in [local development mode](./local-mode.md#updates-when-you-save).

Loading the page again resets things you had open on it, such as menus and dialogs.

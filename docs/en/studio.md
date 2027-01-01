# Bracify Studio

[← Documentation index](./README.md) | Language: [日本語](../ja/studio.md) | **English**

`Bracify` comes with an app for all the work of building a site: **Bracify Studio**.
Studio is a desktop app (built on Electron), and its screens are made with `Bracify` itself. The screens work without JavaScript (plain `<form>` elements and SSR).
To get and start Studio, see [Install and Start](./install.md).

## 1. Starting and quitting

- **Start**: When you start Studio, the list of your projects (Projects) appears in the Studio window. There is nothing else to start and no port to choose.
- **Starting it twice**: No second window opens. The window that is already open comes to the front. If Studio is just quitting, it opens again after it has quit.
- **Quit**: Closing the window ends Studio and stops every running preview. While a publish or an export is in progress, Studio asks before it quits.
- **When it cannot start**: Studio shows the reason, with "Try again", "Show log" and "Quit".
- **Outside links**: Pages outside Studio, such as previews, published sites and the documentation, open in your usual browser.
- **Log**: "Help" > "Show log" in the menu shows the file with the log of Studio and the previews. Use it when something goes wrong.

### Display language

Studio's screens can be shown in Japanese and English. At first they follow the language of the computer. When that is neither Japanese nor English, they are in English.

- **To change it**: on any screen, press "Language / 言語" in the menu at the top, and press the button of a language. It changes right away. "Language / 言語" and the names of the languages ("日本語" and "English") look the same in every language, so you can go back even from a language you cannot read. "Same as this computer" goes back to how it was at first.
- **What changes**: the screens, the errors and notices, and the app's menu and dialogs change. A Studio screen that is open somewhere else too, such as a browser tab, changes when you reload it. Texts that were already written, such as the log of an earlier publish, stay in the language of that time.
- **What does not change**: the pages and data of your site, and the texts of published sites. The log is mostly in English. Texts returned by a server or another program are shown as they came (mostly in English). The windows for choosing a file, and texts of the browser's own parts such as "Choose File", are in the language of the computer.
- **The language of pages Studio makes**: the pages of a new project (the pages and sample data of a template too) and the scaffolds of the Data Manager (list and edit pages, inbox page) are made in the display language of that moment (`<html lang>` and texts such as buttons). Pages that already exist do not change when you change the display language.
- **Where it is stored**: as a [setting of Studio itself](./settings.md#settings-of-studio-itself), not in a project. It is not part of a publish or an export.
- **When Studio cannot start**: what appears before the setting can be read is in the language of the computer.

This documentation uses the names of the English screens. [Studio Terms](./studio-terms.md) lists the Japanese ones next to them.

### Where the project list is stored

The project list is stored in `.bracify/studio/data.db` in your home folder. It is not stored in Studio's own app folder, so the list stays when you replace Studio with a new version.

The list of an earlier version, and the folders you opened in the Launcher, are brought over automatically the first time you start the new version. The original files are not changed. If they cannot be brought over, Studio tells you at startup, and you can try again or start without them. If you start without them, Studio tries again the next time it starts (it tells you only the first time). Folders that were not found because they are on an external disk are also brought over once you connect the disk and start Studio. Damaged records are skipped and written to the log, and your home folder or a whole disk in the history is not brought over.

If the list file is damaged and cannot be opened, you can choose "Start with a new list" at startup. The damaged file is renamed and kept, and Studio brings over the list of the earlier version again. Open the projects you added after that with "Open project". A project opened again this way has no record of where it was published, so the next publish creates it on the server as a new site. The earlier site stays on the server, and the data collected there does not move to the new site. A domain used by the earlier site also stays with it: publishing with the same domain ends with an error, and the domain keeps showing the earlier site.

## 2. Screens and features

- **Projects** (the project list):
  - **"New project"**: Enter a name, press "Choose where to create it", and choose the place. A folder with that name is created there, with the files of the site.
    - In "Template", choose what to start with. "Blank" makes only the minimum files (`index.html` and `bracify.js`). The others are sample sites that work as they are ([Templates](#templates)).
    - If a folder or file with the same name is already there, nothing is created and Studio tells you. Existing files are never overwritten.
    - The name becomes the folder name, so it cannot contain `\ / : * ? " < > |`. It also cannot start or end with `.`, be a name Windows does not allow (such as `CON` or `NUL`), or be longer than 80 characters (fewer in some scripts: 200 bytes in UTF-8). Letters of any language can be used.
    - A project cannot be created inside a project in the list.
    - When something fails on the way, the unfinished files and folders are deleted. If any of them has to stay, Studio tells you where it is.
  - **"Open project"**: Opens a window for choosing a folder. The folder is added to the list, and its project screen opens. You never type a path.
    - If the folder is already in the list, it is not added twice; its project screen opens.
    - A whole disk, your home folder and Studio's own folders cannot be chosen. Choose the folder of the site.
  - When a project is created or opened and no site time zone is saved yet, the time zone of this computer is saved in `_sys/settings.json` ([settings](./settings.md#settings-the-user-decides)).
  - **When the folder is missing**: If the folder was moved or deleted, or is on an external disk that is not connected, "Folder not found" is shown. If you moved it, press "Change folder" on the project screen and choose where it is now.
- **Project screen** (`studio/project.html?id=<id>`):
  - **"Start preview", "Open preview", "Stop preview"**: Start the preview server, see the site in your usual browser, and stop it. Several projects can run at the same time. A preview can be opened only on the computer that runs Studio. To check on a phone, publish the site first and open it there.
  - **"Show files"**: Shows the project folder in Explorer, Finder or the like, with `index.html` selected if there is one. To edit a page, open the file shown there with your usual editor.
  - **"Change folder"**: Chooses another folder for the project. The name, port, publish target and export folder are kept, and the next publish sends the content of the new folder.
    - It cannot be used during a preview, a publish or an export. Stop the preview or wait until it ends.
    - The folder of another project in the list cannot be chosen. To use it, remove that project from the list, then choose again.
  - **"Name", "Port"**: Change the name shown in the list and the port of the preview (empty: the first free port from 3000). Changing the name does not rename the folder.
  - **"Data", "Settings", "Members", "Check", "Publish", "Export static site"**: Open the screens described below. "Check" finds mistakes in the HTML ([Check](#check)).
  - **"Remove from list"**: After a confirmation screen, removes the project from the list. **The folder and its files are not deleted.** A published site also stays online.
    - A running preview is stopped. While a publish or an export is in progress, the project cannot be removed until it ends.
    - If you open the same folder again with "Open project", its name, port, publish target and export folder come back. For this, these records stay in Studio's data.
- **How projects are created (reference)**: `POST /_sys/studio/projects/create` (fields: `name`, `template`, `parent`). `template` is the id of a template (`company`, `news` or `register`), or empty for "Blank". With any other value, nothing is created and `?error=` is appended. `parent` (the full path of the place) is used only when there is no window for choosing a folder. SSR data source: `studio.templates` of `_sys/studio/studio.json` (each item has `id`, `title` and `description`).
- **How previews work (reference)**:
  - The preview of each project runs as an independent child process (`engine/start.cjs <path> <port> --dev`, in development mode, so [the preview updates by itself](#3-automatic-preview-updates) when you save).
  - `POST /_sys/server/start` and `POST /_sys/server/stop` (field: `id`) start and stop it, then redirect (303) to `data-t-redirect`, else the Referer, else `/`. On failure, `?error=message` is appended.
  - Free ports are searched upward from "Port" (3000 when empty), and the port actually used is saved in "Port". A port that another app uses is never chosen.
  - When Studio ends, even unexpectedly, the previews end too.
- **Protection of Studio's operations**: Studio and its previews can be opened only on the computer that runs Studio. Studio accepts operations only from its own screens; calls from other sites and from pages in a preview are refused with 403. The project list cannot be changed through the [Data API](./data-api.md). `?error=message` comes with a mark (`errorKey`) that shows the text was written by Studio, and a text whose mark does not match is not shown. This keeps an address made by somebody else from showing false instructions.
- **Data Manager**:
  - Automatically collects entities and schema from the project's HTML, and provides data listing, create/edit/delete (CRUD) and scaffolding. The pages are `studio/data/index.html?project=<id>` (entity list) and `studio/data/entity.html?project=<id>&entity=<name>` (schema, records, create form), all JavaScript-free SSR forms.
  - **Entity discovery**: scans every `*.html` in the project (excluding `node_modules`, `_sys` and files and folders starting with `.`; `_parts` is included) and collects entities from:
    - the `href` of `data-t-source` (`_sys/data/<entity>.json`)
    - `<form action="..._sys/data/<entity>.json">` and the `name` of its `input` / `select` / `textarea` (`data-t-redirect` is skipped; dotted names such as `a.b` are nested fields)
    - `{<source>.<field>}` placeholders that use a known source name (type `unknown`; [relations](./attributes.md#data-display-universal-placeholder) such as `{authors.books._length}` are not fields)
    - existing DB records (fields not defined by forms get `number` / `boolean` / `string` / `object` inferred from values)
  - **Schema info**: per field, the type (`text` / `number` / `email` / `date` / `checkbox` / `enum` (options of a `select`; one whose options are made with `{ }` becomes `text`, because its options are not fixed) / `unknown`, ...), `required`, `maxlength`, `minlength`, `min`, `max`, `pattern` and `accept` (`type="file"`). The record values of file fields are shown as a link with the file name (files cannot be sent from the Data screen).
  - **Validation limits**: field names must match `[A-Za-z0-9_.-]` (others are ignored). `required` is not enforced for `checkbox` (an unchecked box is not submitted). Values longer than 1000 characters are rejected by `pattern` checks. A `pattern` containing nested quantifiers (e.g. `(a+)+$`) is not enforced for safety and the field's `patternSkipped` is `true` in the schema.
  - **CRUD**: operates directly on the target project's data (`<project>/_sys/data.db` and that project's routing config). Studio's own DB is not affected.
    - Fields that are a `<textarea>` in a form, and fields whose value has a line break, are edited in a multi-line box (a one-line box would lose the line breaks on save). A field that has a control of its own in another form (a number, a date, a list of choices and so on) keeps that control. A difference only in the kind of line break (CRLF or LF) is not a change. The edit page of the scaffold also uses `<textarea>` for `<textarea>` fields. Texts are shown as typed; to see them with [`lines` or `markdown`](./pipes.md#lines), open the page in the preview.
    - When a field is chosen from a list and its current value is empty or not one of the choices, the current value (a blank one when empty) is added to the choices and shown as selected. Saving without choosing another one leaves the field exactly as it is stored and is not an input error, so you can edit just the other fields.
    - The right end of the record list shows when each record was created (Created) and updated (Updated), in the target project's time zone. They are set automatically, so they are not in the create and edit forms or the schema ([created and updated times](./data-api.md#created-and-updated-times)).
    - `POST /_sys/studio/records?project=<id>&entity=<name>` (create), `POST /_sys/studio/records/update?project=<id>&entity=<name>&id=<id>` (update), `POST /_sys/studio/records/delete?project=<id>&entity=<name>&id=<id>` (delete)
    - Create/update are validated server-side against the discovered schema (`required` / `maxlength` / `minlength` / `min` / `max` / `pattern` / type); on failure the response is a 303 redirect back with `?error=message`. On success it redirects to `data-t-redirect`, or the Referer. An update is partial, like the Data API's `PUT`: fields that are not submitted (including fields outside the schema) keep their stored values. A schema `checkbox` that is not submitted counts as unchecked and becomes `false`.
    - **Data files** ([data files](./data-api.md#data-files-_sysdatajson)): when the entity has `_sys/data/<entity>.json`, all its records are also written to the file after each create, update and delete (except while the file and the data disagree, for entities with a password field, and while a page cannot be read for its forms). The file is written through a temporary file that replaces it. Change [one-record data](./data-api.md#one-record-data-site-settings-and-the-like) such as site settings with "Edit", not with "Create" or "Delete". "Edit" writes only the rows and fields that have an input on the screen. A field that holds a whole list or a group of values is only shown: change it with a form on your site (it cannot be entered with "Create" either). The other rows of a list, and fields that are not on the screen, stay as they are.
    - `POST /_sys/studio/records/sync?project=<id>&entity=<name>` (resolves a disagreement; field `use` = `file` (replace the data with the file's content) or `data` (rewrite the file with the current data)): with `file`, a backup is made first, and nothing is changed if it cannot be made. `data` is refused for an entity with a password field, and while a page cannot be read for its forms: nothing is written to the file (the reason is shown with `?error=message`). It then redirects (303) to `data-t-redirect`, or else the Referer.
    - **External feeds** ([external feeds](./attributes.md#external-feeds-rss--atom)): a source whose `data-t-source` is an external feed URL appears in the entity list as "Feed". Its screen shows the URL, when it was last fetched, the reason when it could not be fetched, and the fetched items. It is read-only: no create, update, delete or Scaffold. There is one row per feed URL (without the conditions starting with `_`): feeds with the same source name but different URLs get separate rows, and so does a feed with the same name as an entity. "Refresh now" (`POST /_sys/studio/feeds/refresh?project=<id>&url=<feed URL>`) fetches it again without waiting for the cache. SSR data source: `_sys/studio/feed.json?project=<id>&url=<feed URL>` (`{feed.name}`, `{feed.url}`, `{feed.fetchedAt}`, `{feed.error}`, `feed.items`).
    - SSR data sources (virtual hrefs for Studio pages only): `_sys/studio/entities.json?project=<id>`, `_sys/studio/records.json?project=<id>&entity=<name>` (supports the same filters, `_q`, `_sort`, `_limit`, `_offset` as the Data API), `_sys/studio/schema.json?project=<id>&entity=<name>` and `_sys/studio/sync.json?project=<id>&entity=<name>` (whether there is a file `{sync.file}`, whether they disagree `{sync.conflict}`, the number of records in the file `{sync.fileCount}` and in the data `{sync.dataCount}`, the number of records that replacing with the file would delete `{sync.removed}` and change `{sync.replaced}`, whether the data has changes that are not in the file (forms and the like) `{sync.dataChanged}`, whether the two have the same content `{sync.isSame}` (when `{sync.conflict}` or `{sync.dataChanged}` is true, the file can be read as JSON, the numbers of records are the same, and replacing with the file would delete and change no record; false otherwise, and also when there is a reason in `{sync.unwritable}` without `{sync.password}`), whether "Save to the file" is not offered `{sync.password}` (there is a file, and the entity has a password field or it is not known because a page cannot be read for its forms), and why Studio cannot write the file `{sync.unwritable}` (empty when it can)). The "Use the file" form sends the fingerprint of the data as shown, `{sync.dataHash}`, in the field `expect`; if the data has changed, nothing is done and it redirects back.
  - **Export, import, backups and search**: how to use them and their rules are in [exporting, importing and backing up data](./data-transfer.md). The screens are the entity screen (`entity.html`: search, sorting, pages of 50 records, and "Export and import"), `studio/data/import.html` (checking an import), `studio/data/backups.html` (the list of backups) and `studio/data/restore.html` (checking a restore).
    - `POST /_sys/studio/transfer/export?project=<id>&entity=<name>` (field: `format` = `csv` or `json`) returns the file as a download.
    - `POST /_sys/studio/transfer/import?project=<id>&entity=<name>` (`multipart/form-data`; fields: `file`, `encoding`) only examines the file and goes to the check screen; it changes no data. From the check screen, `.../import/options` (change the way of importing, the columns and the date order), `.../import/run` (import) and `.../import/cancel` (cancel) choose the file with the query `import`, an unguessable mark of the file being held. The file is held in memory for up to 30 minutes and is not left on the disk.
    - `POST /_sys/studio/backups?project=<id>` (create), `.../backups/restore?project=<id>` (restore; fields: `backup`, `entity`, `expect`) and `.../backups/delete?project=<id>` (delete; field: `backup`). `backup` can only be a name in the list.
    - An import or a restore changes nothing when the current data does not match the mark (`expect`) of what the check screen showed.
    - SSR data sources: `_sys/studio/browse.json?project=<id>&entity=<name>` (conditions `q`, `sort`, `order` and `page`), `_sys/studio/import.json?project=<id>&entity=<name>&import=<mark>`, `_sys/studio/backups.json?project=<id>` and `_sys/studio/restore.json?project=<id>&backup=<name>`, `_sys/studio/datafile.json?project=<id>` (`{datafile.cannotOpen}` when `data.db` cannot be opened, `{datafile.isDamaged}` when it is damaged, `{datafile.hasBackup}` when it is damaged and there is a usable backup).
  - **Scaffold (development only)**: `POST /_sys/studio/scaffold?project=<id>&entity=<name>` generates `<entity>/index.html` (list and delete forms) and `<entity>/edit.html` (create/edit form with `type` / `required` / `maxlength` / `pattern` matching the schema, `<label>`s, and the display of the summary error `{_sys.query.error}` and the per-field errors `{_sys.errors.<field>}`) in the target project. Password fields are not shown in the list ([password fields](./data-api.md#password-fields)). When the schema has a file field, the edit page's form gets `enctype="multipart/form-data"` and an `<input type="file">` with `accept`, and the list page links to the file (an `<img>` for image fields) ([file uploads](./files.md)). The output uses only documented Bracify attributes and posts its forms to the root-absolute `/_sys/data/<entity>.json`, and never overwrites existing files (it returns an error instead).
    - **When the pages are for the administrator only**: when at least one form that anyone may send (`data-t-access="public"`) or only members may send (`data-t-access="user"`), and that has an email field or `data-t-notify` creates records of the entity, both pages have `<meta name="bracify-access" content="admin">` from the start. They also have it when a page's forms cannot be read, so that this cannot be checked. They do not have it when the only such forms, like a comment form, have neither an email field nor `data-t-notify`. For data with [`data-t-read`](./members.md#rules-for-what-can-be-seen-data-t-read), they always have it. For how to remove it and where the pages can be seen, see [protecting pages](./auth.md#the-list-and-edit-pages-studio-makes).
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
- **Code** (advanced; [allowing code](./hooks.md#allowing-code)):
  - Only for a project with something in `_sys/hooks` or `_sys/sources`, the project screen shows "This project contains code" and "Review code". Nothing is shown for other projects.
  - The screen is `studio/code.html?project=<id>`. It shows the names and the content of all the files (invisible characters, such as those that change the direction of text, are made visible; long lines are wrapped, and long runs of spaces or empty lines are marked), the files that cannot be used and why, and whether the code is allowed.
  - `POST /_sys/studio/code/allow?project=<id>` (field: `hash` = the mark of the content that was shown): stores the permission only when it is the mark of the content as it is now. `POST /_sys/studio/code/revoke?project=<id>`: takes it back. Both start a running preview again.
  - SSR data source: `_sys/studio/code.json?project=<id>`.
  - For data that has a hook, the "Data" screens say that changes made there do not run it. The name of a custom data source is not listed as an entity unless there is data of that name.
- **Members** ([members](./members.md)):
  - Choose "Member registration" (Off, Only people the administrator adds, Anyone can register) and save. Publish again to apply it to the published site.
  - With anything but Off, the screen says that login forms with an `email` field are for members. When no admin password is set, it warns that you cannot manage members on the published site.
  - List, search, add, stop and delete the members on this computer (for the preview), and reset their passwords. Manage the members of the published site at its `/_sys/members` ([managing members](./members.md#managing-members)).
- **Publish**:
  - The screen that publishes and updates the project on your own server over SSH (`studio/publish.html?project=<id>`, opened with "Publish" on the project screen). The steps and what Studio does are in [Deployment](./deployment.md#publishing-from-studio). It is a JavaScript-free SSR form; while publishing, the page reloads itself to show the progress. Opening the screen checks the HTML and tells you about errors ([Before publishing](#before-publishing)).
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
- **Display language**:
  - The "Language / 言語" screen (`studio/language.html`; how to use it: [display language](#display-language)).
  - `POST /_sys/studio/language` (field: `language` = `auto` (the language of the computer), `ja` or `en`): saves it and redirects (303) to `/language.html`. With any other value nothing is saved and `?error=` is appended.
  - SSR data source: `studio.languages` of `_sys/studio/studio.json` (each item has `value`, `label` and `isSelected`).

### Check

This screen finds mistakes in the HTML before you publish. Open it with "Check" on the project screen. It changes neither files nor data.

1. Press "Check" on the project screen. What was found is listed with the file name, the line, the problem and how to fix it.
2. Open the HTML with "Show files", fix it as described, and save.
3. Press "Check again" and make sure it is gone.

There are two levels.

- **Error**: it does not work as it is. Something is not shown, or a form cannot be sent.
- **Warning**: it may work, but it may be a mistake or an unsafe way to write it. If you meant it, you can leave it.

Parts and layouts (files loaded with `data-t-include`) are checked together with the pages that load them. The same problem in the same place is listed once, however many pages load it, with the names of the pages where it happens.

#### Before publishing

Opening the "Publish" screen runs the same check. If there are errors, it shows how many and "See the check". To publish without fixing them, tick "Publish with these errors" and press "Publish". Warnings alone are only counted. When something could not be checked, it says "Not everything could be checked". You can also publish when the check itself fails.

#### What is checked

| Level | What it finds | How to fix it |
|---|---|---|
| Error | The name in `data-t-list`, `data-t-scope` or `{name.field}` differs from the name of the loaded data (such as `{artcle.title}`) | Use the name written in `data-t-source`. To show `{ }` as text, write `\{` |
| Warning | The page does not load data with the name in `{name.field}` or `data-t-if` (and no name is similar). A name inside a `data-t-if` of a part (`data-t-scope` too), and a `data-t-scope` without which only a list is not shown, are warnings even if another name is similar | Load the data with `data-t-source`, or fix the name |
| Warning | A field name is in neither the saved data nor a form (such as `{article.titel}`) | Use the name of the field in the data |
| Error / Warning | Data is used before its `data-t-source` (an error for a list, a warning otherwise) | Write `data-t-source` before the place that uses it |
| Error | The `href` of `data-t-source` does not have the right form (such as `../_sys/data/...`) | Write `_sys/data/<entity>.json`, also on a page in a folder |
| Error | The file of `data-t-include` does not exist, or is in a place that cannot be loaded (such as `../`) | Write the path from the top of the project (`_parts/header.html`) |
| Error | A part ends up loading itself | Remove one of the `data-t-include` |
| Warning | A `data-t-content` name of the page is not in the layout | Use the name in the layout |
| Error | `data-t-if` is written in a wrong way (`==`, `>`, `&&`, spaces around `=` and so on) | Write it like `status=published` or `price:gt=100` ([`data-t-if`](./attributes.md#data-t-if)) |
| Error | A wrong pipe name (such as `{article.title \| upper}`) | Use the names in [Pipes](./pipes.md) |
| Error | A form is sent to a wrong place (`_sys/data/...` on a page in a folder, or a name with characters that cannot be used) | Write `/_sys/data/<entity>.json`, starting with `/` |
| Error / Warning | A form that saves data has no `method="POST"` (a warning on a page with JavaScript of your own) | Write `method="POST"` |
| Error / Warning | An update form (`_method=PUT`) has no `id` (a warning on a page with JavaScript of your own) | Add `<input type="hidden" name="id">` (not needed for [data with one record](./data-api.md#one-record-data-site-settings-and-the-like)) |
| Error | The path of `bracify.js` is wrong (`src="bracify.js"` on a page in a folder) | Write `../bracify.js` or `/bracify.js` |
| Warning | `bracify.js` is not loaded | Write `<script src="bracify.js"></script>` in `<head>` |
| Warning | The URL decides the part, as in `data-t-include="{?p}"` | Choose the part with `data-t-if` ([Dynamic includes](./attributes.md#dynamic-include-path-via-placeholder)) |
| Warning | The words typed in a search box are used directly as a condition (`?title={?q}`) | Write `_q={?q}&_q_in=title` ([Keyword search](./data-api.md#keyword-search-_q-_q_in)) |
| Warning | A form lets anyone update or delete data (`data-t-access="public"`) | If only the administrator uses it, remove `data-t-access` |
| Warning | `data-t-access` or `bracify-access` has a value that cannot be used, or one that does not fit the form (`data-t-access="user"` on an update or delete form, `data-t-access="owner"` on a create form) | For `data-t-access`, write `public` or `user` to create, and `owner` or `public` to update and delete. For `bracify-access`, write `admin` or `user` |
| Warning | The value of `data-t-read` is not `owner` or `admin`, the same data has different values, or it is written somewhere that does not point to data | Write only one of `owner` and `admin`, in a form or on a `<link data-t-source>` of the data ([rules for what can be seen](./members.md#rules-for-what-can-be-seen-data-t-read)) |
| Warning | There is a folder Bracify has no permission to read, so data without a `data-t-read` found is handed to the administrator only | Make the folder readable ([rules for what can be seen](./members.md#rules-for-what-can-be-seen-data-t-read)) |
| Warning | Data with `owner` or `data-t-read` has an update or delete form with `data-t-access="public"` (it opens nothing) | To open it to the creator only, change it to `owner`. For the administrator only, remove `data-t-access` |
| Warning | `user` or `owner` in `data-t-access`, or `data-t-read="owner"`, is used while "Member registration" in "Members" is "Off" | Choose how to accept members on the "Members" screen |
| Error | A mistake (syntax error) in [code](./hooks.md) (advanced) | Correct the line that is shown. The check does not run the code |
| Warning | [Code](./hooks.md) is not allowed, is never used because of its name, or a data source has the same name as some data | Allow it, or follow the [rules for the files](./hooks.md#rules-for-the-files) |
| Warning | What a form open to everyone or to members received (one with an email field or `data-t-notify`) is loaded on a page that is not for the administrator only (except for data with `data-t-read`) | Show the page to the administrator only ("Protecting pages" in [Admin login](./auth.md)) |

- **Files checked**: the `*.html` files in the project, except the folders `node_modules` and `_sys`, names starting with `.`, and links to other places (symbolic links). Parts that no page loads, and the inside of `<template>`, are not checked either.
- **Limits**: up to 1000 HTML files, 1 MB per file and 15 seconds. The screen lists up to 200 results. When some files or pages could not be checked, the screen says "Not everything could be checked" and why. In that case, names such as those of `data-t-list` in shared parts are not listed, because they cannot be confirmed.
- **No results does not mean no mistakes.** Look at the pages in the preview too. On a page where the URL or data decides a part (`data-t-include="{...}"`), the names of data are not checked.
- **How it works (reference)**: the screen is `studio/check.html?project=<id>`, and its SSR data source is `_sys/studio/check.json?project=<id>` (`check.items`, `{check.errorCount}`, `{check.warningCount}`, the reasons why something was not checked `check.skipped`, and `{check.failed}` when the check failed). It runs each time the screen is opened, and nothing is saved.

### Templates

Sample sites that you can choose in "New project". They are made only of HTML and data, so after that the site is yours to change.

| Template | What it does | Who can see it |
|---|---|---|
| **Shop or company site** | A top page, a menu (products or services) and a contact form. A list of what was sent (`admin.html`) | Anyone can see the site. Only the administrator can see what was sent |
| **News or blog** | A list of news with the full texts. Pages to write, edit and delete posts (`admin.html` and `edit.html`). Posts can be kept as drafts | Anyone can see published posts. Only the administrator can see drafts and the administrator pages |
| **List and entry (equipment, stock, books and so on)** | A list that can be searched (`index.html`), and a page to add and edit, with photos (`edit.html`) | Only the administrator, for all the pages (so that strangers do not see where things are and how many there are). For photos, see the note below |

After that, the screen of the project shows "What to do next" (until you publish or export it).

1. **Look**: press "Start preview". In the preview, the administrator pages open without a login. When there is "Open the administrator page", it opens `admin.html`.
2. **Change**: change the name of the site, the menu, the opening hours and so on in "Data". For the layout and the fixed texts, edit the HTML that "Show files" shows. The top and bottom parts that all pages share are in `_parts/layout.html`. The names and addresses of the samples are made up: replace them before you publish.
3. **Set the admin password**: enter it in "Admin password" of "Settings" and save. The templates have no initial password. If you publish without one, nobody else can change the site, and nobody can open the administrator pages either ([administrator login](./auth.md)).
4. **Publish**: if you edited the HTML, use "Check" first to look for mistakes. Then press "Publish". To open the administrator page of the published site, add `admin.html` to the end of its address (nothing for "List and entry"), and log in.
   - **What to change in "Data" after publishing**: the name of the site, the menu, the opening hours and the categories. Change them in "Data" and press "Publish" again, and the published site changes too. When you rename a category of the list, change it in the items as well.
   - **What to write on the published site**: add and edit posts, and the entries of "List and entry", on the administrator pages of the published site. What you write in the forms of the preview is not sent when you publish again. Once anything was written in a form, posts or entries that you change in "Data" do not reach it either ([data files](./data-api.md#data-files-_sysdatajson)).

- **Receiving messages**: what is sent is listed in `admin.html`. To be told by email, fill in "Email" of "Settings" ([Inbox and notifications](./notify.md#email-notification-and-auto-reply-optional)). Messages you sent as a test in the preview go to the server with the first publish. Delete the ones you do not need before that.
- **When you export a static site**: the shop or company site and the news can be exported as they are. The login and the administrator pages do not work there (the administrator pages are not exported, and neither messages nor drafts are in the result). Write news in the preview or in "Data", then export again. The contact form cannot send, so delete `contact.html` and `thanks.html`, and the link to `contact.html` in `_parts/layout.html`. "List and entry" is not suited to a static site ([What does not work on a static host](./deployment.md#what-does-not-work-on-a-static-host)).
- **Photos of "List and entry"**: anyone who knows the URL of the file of a photo can see it without a login. The URL cannot be guessed, but do not add photos that others must not see ([Serving files and who can see them](./files.md#serving-files-and-who-can-see-them)).
- **To let anyone see "List and entry"**: in `index.html`, delete the line `<meta name="bracify-access" content="admin">` and the links to `edit.html` (the "Add" link, and the `<a>` and `</a>` around the name). Still only the administrator can add and edit, by opening `edit.html` directly. Notes, which the list does not show, can then be read in the source of the page.
- **Language**: the pages and the sample data are in the [display language](#display-language) of the moment you make the project.
- **When no template is shown**: files of Studio are missing. You can still start from "Blank". [Unpack Studio again](./install.md).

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
- **When the preview is embedded in another screen**: a preview shown inside a frame (`<iframe>`) of another page, such as a browser built into an editor, does not update by itself. Open it directly in a browser tab.
- **When the page has a strict CSP (limits on what it may load)**: a page that does not allow scripts and connections of its own site does not update by itself.
- **Data in an external database**: changing it in Studio does not update the preview.
- **When you open the files directly from the folder (`file://`)**: pages do not update by themselves in [local development mode](./local-mode.md#updates-when-you-save).

Loading the page again resets things you had open on it, such as menus and dialogs.

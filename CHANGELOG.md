# Changelog

All notable changes to Bracify are recorded here. Versions follow [Semantic Versioning](https://semver.org/);
while the version is `0.x`, minor releases may contain breaking changes.

Bracify の主な変更をここに記録します。バージョンは [Semantic Versioning](https://semver.org/lang/ja/) に従います。
`0.x` の間は、マイナーリリースにも互換性のない変更が含まれる場合があります。

## [Unreleased]

### English

#### What you need to do: passwords and files starting with `.`

This version stops passwords and files starting with `.` (such as `.env`) from getting into published pages and folders. If
you have no form with a password input (`type="password"`) and have never published a static export, this
change needs nothing from you. Otherwise check these in order. The other changes that may need something from you are under
"Breaking changes" below.

1. **You published a static export made with an earlier version**: files starting with `.` may have been published with it.
   1. Turn on the display of hidden files, and look in the export folder and in the folder on your hosting for names that
      start with `.`, such as `.env` or `.git`.
   2. Delete those you did not put there on purpose. Keep the ones you need, such as `.htaccess`.
   3. If a deleted file had passwords or keys in it, change them.
2. **You published pages that load data with a password field** (`data-t-source`), as a site or a static export: the
   passwords may have been in the page source.
   1. Update Bracify, then publish or export again, and replace the published files.
   2. Open such a page, show its source in the browser, and check that no password is there.
   3. Have the passwords in that data changed.
3. **An admin page shows or edits passwords**: write `<meta name="bracify-access" content="admin">` in the `<head>` of the
   page or its layout. Open the page in the Studio preview and check that the value appears (it does not for entities with
   `data-t-notify`).
4. **A page checks a password in a condition** (`?email={?email}&password={?password}`): try it with a right and a wrong
   password. It works when the other conditions leave exactly one record and the password is exactly the same. After 10
   wrong ones within 15 minutes, that visitor has to wait.
5. **An update form edits a list with passwords** (`members.0.password`): number the rows.
   1. Add an input such as `<input name="members.0.id">` to each row of the form.
   2. Open the page, enter a different number for each row (1, 2 and so on), and save without changing anything else.
   3. From then on, rows can be reordered, added, removed and edited in one save. Give a row you add an unused number.
6. **You use `.htaccess` or `.nojekyll` with a static export**: put the file into the export folder yourself. The Studio
   export keeps the ones already there.

#### Breaking changes

- In production mode (`node engine/start.cjs` without `--dev`, and every site published from Studio), Data API writes
  need an admin login (#106). To migrate:
  1. Add `data-t-access="public"` to the write forms that anyone may send (contact forms, comments, ...).
  2. Set an admin password on the Studio settings screen, and add a login page (`/_sys/auth/login`) for admin pages.
  3. Protect admin pages with `<meta name="bracify-access" content="admin">`.
  Development mode (`--dev`, the Studio preview) only logs a warning.
- Starting Studio now shows your project list in the Studio window. The Launcher and the dashboard at `localhost:3000` are
  gone (#129).
- Studio and its previews can be opened only on that computer. A preview can no longer be seen from a phone on the same
  Wi-Fi. To check on a phone, publish the site first and open it there (#129).
- `/_sys/api/open-project`, `/_sys/api/close-project` and Data API writes on the Studio server were removed (#129).
- Closing the window quits Studio and stops the previews, on macOS too (#129).
- A refused Data API form send (a validation error and so on) goes back to the page it was sent from (the `Referer`)
  instead of `data-t-redirect`, which is now used only on success (#120). To migrate, show `{_sys.query.error}` on
  the form's page instead of the `data-t-redirect` page. The messages changed too: they use the field's `<label>` text
  and follow the page's `<html lang>` (Japanese or English).
- A data file that holds one record without `[ ]` and without an `id` (`{ "title": "..." }`) is handled differently
  (#149). `{}`, arrays, one record with an `id`, data that already has two or more records and external databases work
  as before, except where noted below.
  - What changed: `PUT` updates that one record whatever the `id`, and an `id` condition in `data-t-source` is not used.
  - If you collect many records with `PUT` while the file holds one sample record: each send now overwrites the one
    before it, and fields that are not sent keep the previous sender's values. Write the file as `[]`.
  - If a page shows "not found" for an `id` that does not exist: it now shows the content. Write the file as an array
    (`[ { "id": "...", ... } ]`).
  - A form anyone can send (`PUT` or `POST`) can no longer create a record with the `id` `__default__`, whether there is
    no file or it is `[]` or `{}`: the send is refused. If such a form saves one-record data, write at least one field in
    the file, such as `{ "title": "" }`.
  - If you collect many records with a `PUT` form anyone can send: before updating, look for a record with the `id`
    `__default__` that you do not recognize, and delete it. If it stays, later sends can overwrite that one record, and
    anyone can read it.
- The `date` pipe shows dates and times in the site's time zone, not that of the server or the visitor's device (#122).
  Choose it in "Time zone" on the Studio settings screen.
  - Times with an offset (such as `2026-12-11T00:00:00Z`) are shown in the site's time zone. On a Japanese site published
    to a server in UTC, this corrects a display that was 9 hours off. If you shifted the saved values to make them look
    right, change them back.
  - Values with only a date (`2026-12-11`) are always shown as the date written, with the time `00:00`. Before, they were
    `09:00` in Japan and the day before in America.
  - Times without an offset (such as `datetime-local` values) do not change.
  - For a site you have already published, publish it again from Studio: the time zone of your computer is set
    automatically. If you do not publish from Studio (your own server, the CLI build), choose "Time zone" on the settings
    screen, then publish again. Until then, the time zone of the computer running the server or the build is used.
- The field names `_created_at` and `_updated_at` are used by Bracify (#122). Values sent for them by a form or as JSON are
  not saved, even inside other fields. If JSON you bring in from elsewhere contains these names, rename them before you
  send it. Sending a saved array again also removes the values with these names inside it. `created_at` and `updated_at`
  can still be used freely.
- `_q` and `_q_in` in `data-t-source` are now the keyword search (#125). A condition on a field with one of these names
  (`?_q=x`) no longer works; saving and showing such a field does.
- Local mode and `mock-data.json` filter and sort like the server (#125). On a published site it was always so.
  - `*` in a condition is a pattern, sorting puts upper case before lower case, and `id` is sorted as text (`1, 10, 2`).
  - A condition on an unknown name that starts with `_` is no longer ignored, so a misspelled `_limt=5` shows no records
    instead of all of them. `tags=red` no longer matches a list with that one item; use `_q=red&_q_in=tags`.
  - Without `_sort`, the order is still that of the file. A static site made with `mock-data.json` follows these rules
    once you export it again.
- Names that were empty until now can show related records (#57). What already shows a value does not change.
  - `{authors.books._length}` and `data-t-list="authors.books"` work when both are loaded and the books have `author_id`.
    `data-t-if="!authors.books"` can change too. If only some records have a field with the name of loaded data, the
    others now show the related records.
  - `{x.parent.name}` and `{x.children._length}` show a value for data with `parent_id`.
  - `{books.author.name}` also works when `authors.json` is loaded without conditions under another name.
  - The Studio Data screen no longer lists the names of relations as fields.
- `404.html` and `500.html` at the top of a project are now error pages (#127). If you already have such a file, it is
  shown for missing pages or internal errors, and opening `/404.html` directly answers 404 instead of 200. Without a
  `404.html`, a missing page shows `Not Found` instead of `Cannot GET /...` (other methods too).
- Files and folders starting with `.` are no longer public. The server answers 404 (`.html` files too), and static exports
  (the Studio export and the CLI build) leave them out. The one exception is `.well-known` at the top of the project, which
  the server and publishing from Studio now deliver too. The server no longer delivers the `mock-data.json` at the top.
- The values of password fields (`type="password"` in a form) are handed only to pages with
  `<meta name="bracify-access" content="admin">`, in the Studio preview too. For entities with `data-t-notify` no page gets
  them, as before. `_sort` by a password field is ignored, and a condition on one works only as in step 4 above.
- Saving an update form with the password input empty keeps the stored password. With JSON, send `null` to remove it.
- After an input error, the password inputs of an update form come back empty, also on admin pages. Enter a new password again.
  When you go back in the browser to an update form that showed a password, what you typed is not kept.
- An update that would lose a stored password is refused with a message, and nothing is saved: for example, when rows of a
  list without an `id` are reordered, added or removed and also edited in one save,
  or when a row that was emptied earlier is filled in again without a password. Emptying a row does not remove it.
- When the forms of the project cannot be read (a locked file, for example), a static export stops and says why.
- Starting Studio from source now needs Node.js 22.12 or later, and Windows 10 or later or macOS 13 or later (#116).
  Studio now runs on Electron 45. Electron itself is downloaded the first time you run `npm start`, so that start needs
  an internet connection and takes a while.
- A server that runs Bracify, and the CLI build, now need Node.js 20.19 or later (20.x), 22.12 or later (22.x), or 24 or
  later. If you publish from Studio, there is nothing to do: when the server has another version, the next publish puts a
  suitable one into `~/.bracify/node`. If you start the server or the CLI build yourself, an older version stops with a
  message that names the versions needed.
- Numbers and nesting in field names have limits. The numbers in the field names of one send can make lists
  grow by 1,000,000 in total, counting skipped numbers, and fields may be nested 100 levels deep (`a.b` is 2). A send over a
  limit is refused with a message, and nothing is saved.
- After a dot, only numbers such as `0` and `25` are places in a list. `01` and `1e3` are names, and their values, which were
  lost until now, are saved. Do not mix numbers and names in one list.
- In `<script>` and `<style>` inside `<svg>` and `<math>`, `{ }` is not replaced any more, as in the rest of the page. If you
  used it there, write the value into an attribute (such as `fill="{color}"`) instead.
- An inbox page made in Studio is now in the display language of Studio, not in the language of the page with the form (#128). Pages
  that were already made do not change. To make one in the other language, change it in "Language / 言語" first.
- Lists of words in `bracify-access` count now (#112): `content="admin user"` or `"user, admin"` protected nothing until now, and is
  for the administrator only from this version. `content="user"` is for members and the administrator.
- Before you start to use members (#112), look at two things. A site that does not use them changes nothing,
  except that browsers and proxies no longer keep a page opened while logged in as the administrator, protected or not
  (`private, no-store`).
  1. `data-t-if="_sys.user.role"` is true for members too. Write `data-t-if="_sys.user.role=admin"` for what only the
     administrator should see, such as a link to the admin pages.
  2. A login form with an `email` field becomes the login of members. Remove the field from the login form of the
     administrator: the password alone is enough.

#### Features

- **For people who write JavaScript: write hooks and custom data sources** (optional): a file in `_sys/hooks` can calculate,
  check or refuse what a form saves, and change a stock number together with it. A file in `_sys/sources` can make the data of
  a page. Nobody else needs this. The code never runs until you look at it in Studio ("Review code" on the project screen) and
  allow it, and it stops when it changes. Until then, saving data that has a hook is refused. The check in Studio also finds
  mistakes in these files. Static exports and local mode do not run them
  ([Write hooks and custom data sources](docs/en/hooks.md)) (#109)
- **Members** (#112): visitors can register and log in to your site, with HTML forms and Studio only.
  - "Members" on the page of a project in Studio decides who can become a member: nobody (as it is at first), only people you add,
    or anyone. You can add, stop and delete members there, and reset their passwords.
  - Pages with `<meta name="bracify-access" content="user">` are for members only, and forms with `data-t-access="user"` take
    new records from members only. Members can change their own name and password, and `{_sys.user.name}`, `{_sys.user.email}` and
    `{_sys.user.id}` show who is logged in.
  - The members of the published site are managed on that site, at `/_sys/members`, with the admin password. Members are never
    sent when you publish, and are not in the data, the exports or the backups. The files of the members are never served, wherever
    the data folder is.
  - Bracify sends no confirmation email, so an email address may not belong to the member. A member who forgot the password asks you
    for a new one ([Members](docs/en/members.md)).
- **Members edit, delete and see only what they created** (#113): written in HTML only, with two attributes.
  - An update or delete form with `data-t-access="owner"` is open to the member who created the record. Only the fields of the form
    are saved, and a record of somebody else is refused in the same way as one that does not exist.
  - `data-t-read="owner"` on a form or a `<link data-t-source>` of the data gives members only their own records, on every page, in
    counts, searches and files too. `data-t-read="admin"` is for the administrator only. A mistake in the value, or a folder that
    cannot be read, never shows more.
  - The server records who created a record when a logged-in member sends it. Nothing that is sent or imported can set it, and
    no page shows it. `{posts._mine}` and `?_mine=true` tell which records are the member's own.
  - While the forms of the project cannot be read, uploaded files that everyone can open, such as pictures, are for the administrator
    only, also on a site without these attributes.
  - Records made before you write one of these attributes have no creator: only the administrator can edit them
    ([Members](docs/en/members.md)).
- **Check of the HTML** (#130): "Check" on the page of a project in Studio finds mistakes in the HTML before you publish: a wrong
  name of data or of a pipe, a missing part, a form that cannot save, a wrong path of `bracify.js`, a page that shows everyone what
  a form received, and so on. Each one comes with its file, its line and what to do. It changes neither files nor data.
  - "Publish" does the same check. With errors, select "Publish with these errors" to publish anyway
    ([Check](docs/en/studio.md#check)).
- **Templates for a new project** (#111): "New project" in Studio can start from a complete sample site instead of a blank page.
  - There are three: "Shop or company site" (a menu and a contact form), "News or blog" (posts are written in the browser), and
    "List and entry" (a list that can be searched, with photos; only the administrator sees the pages). They are plain HTML and
    data, in the display language of Studio, and are yours to change.
  - Until it is published or exported, the page of such a project shows "What to do next".
  - When making a project fails halfway and something stays in its folder, Studio says where that folder is
    ([Templates](docs/en/studio.md#templates)).
- **Studio in Japanese** (#128): the screens, menus and messages of Studio are in Japanese or English. At first Studio follows
  your computer (Japanese if that is its language, otherwise English). Change it at any time in "Language / 言語" at the top of the
  screen; your choice is there at the next start. The language of your sites and their data does not change
  ([Display language](docs/en/studio.md#display-language), [the names of the screens in both languages](docs/en/studio-terms.md)).
- **Export and import of data** (#131): on the "Data" screen of Studio, export data as CSV or JSON, change it in Excel or another
  program, and import it. Before anything changes you see how many records are added and changed, and an import does either everything
  or nothing. Password fields are neither exported nor imported
  ([Exporting, importing and backing up data](docs/en/data-transfer.md)).
- **Backups of the data** (#131): "Backups" on the "Data" screen makes backups of the data and restores them from a list. One is
  made automatically before an import and a restore. Uploaded files are not in it. Backups hold passwords and personal data as they
  are, so remove `_sys/backups` before you give the project folder to somebody. When `_sys/data.db` is damaged or cannot be opened, the
  "Data" screens now say so and what you can do, instead of "No entities found."
- **Search, order and pages for records** (#131): the list of records on the "Data" screen can be searched and sorted. **It now
  shows 50 records at a time.** "Edit" and "Delete" are now in the first column, and fields with names such as `電話番号`, which were not
  shown before, are in the list too (to read only).
- **A backup before "Use the file"** (#131): "Use the file" makes a backup before it replaces the data. When that is not possible
  (the disk is full, for example), nothing is replaced and the reason is shown.
- Admin login: password on the Studio settings screen (stored as a hash), `POST /_sys/auth/login` / `logout`,
  `data-t-access="public"`, `<meta name="bracify-access" content="admin">` and `{_sys.user.role}` (#106).
- Spam protection for forms anyone can send, with no external service: a per-client rate limit, a honeypot, a minimum
  time before sending, a per-entity record cap and a body size limit; limits on the Studio settings screen and refused
  counts on the project and Publish screens (#124).
- Input errors that are easy to fix (#120): back to the form with the input kept (never in the URL), per-field
  messages `{_sys.errors.<field>}`, `data-t-message`, an `errors` object for JSON clients, and error display in the
  Studio scaffold and the examples.
- Inbox and notifications for form sends (#108): `data-t-notify` records `received_at` and announces every create; an
  admin-only inbox page generated from the Studio Data screen; optional email notification and `data-t-autoreply`
  through a mail account set on the Studio settings screen (Gmail and iCloud choices, a test mail button; the password
  is kept in `_sys/secrets.json`); an advanced webhook (`webhookUrl` / `BRACIFY_WEBHOOK_URL`).
- File uploads from forms (#107): `<input type="file">` with `enctype="multipart/form-data"` stores `{url, name, size,
  type}`; `accept`, `required` and a size limit (Studio settings, default 5 MB) are checked against the content; files
  are served at `/_sys/files/<id>` with safe headers, and files visitors send through public forms are admin-only.
- Confirmation pages (#121): `data-t-confirm` on a create form validates the send, keeps the input on the server for 30
  minutes and shows it on the confirmation page with `{_sys.form.x}` / `{_sys.formLabel.x}`; the `?_confirm=1` form
  saves exactly what was confirmed, once, then follows `data-t-redirect`. Nothing goes into URLs or logs.
- Export a static site from Studio (#147): the new Export screen writes the site into a folder with the same build as
  the CLI (the data edited in Studio included), lists what does not work on a static host before the export, and keeps
  the folder for the next time. A first export needs an empty folder; exporting again to the same folder removes only
  what the previous export wrote and this one does not. Studio keeps a content hash of each file it wrote and replaces
  or removes only files that are still exactly as written: files you added or changed are never touched (a page with
  the same name is not written, and the screen says why). Symlinks in the folder are never followed. A page that fails
  keeps its last copy, a file that cannot be written fails alone, and an export that stops partway is still recorded,
  so the same folder can be chosen again. The project's `mock-data.json` is used like in the CLI, folder paths that
  differ only in case count as the same, a pasted path may be in quotes, and file-system errors are told in plain words.
- External RSS / Atom feeds in `data-t-source` (#150): an `https://` feed URL gives a list of records with the same
  fields for every feed (`title`, `link`, `published`, `updated`, `summary`, `image`, `author`; YouTube and note
  included), with `_sort` / `_limit` and the other `_` conditions. The server and static builds fetch it (only URLs
  written in the project's HTML, never internal addresses, 10 s for the whole fetch / 5 MB / 3 redirects; only the
  items directly under the feed), cache it for "Feed cache (minutes)" (30 by default) and fall back to the last
  content (a feed never fetched is tried again every minute); the browser gets it from `/_sys/feeds.json`, local
  mode shows an empty list. Studio lists feeds read-only, one row per feed URL, with "Refresh now".
- Created and updated times (#122): every record saved through the Data API or Studio gets `_created_at` and `_updated_at`
  from the server, for sorting (`_sort=_created_at`), showing and filtering by day, month or year
  (`_created_at:gte={_sys.today}`). Existing records are not changed. Studio's record list shows both.
  Editing in Studio also writes them to the data file (`_sys/data/*.json`), so they show up in Git diffs, and the
  webhook's `record` has them too.
- `{_sys.today}` and `{_sys.now}` (#122): today's date in the site's time zone and the current time, in text, `data-t-if`
  and `data-t-source`. On static sites they stay at the time of the export, and the Export screen lists those pages.
- The site's time zone (#122): "Time zone" on the Studio settings screen (`timeZone`). Studio saves the time zone of the
  computer when a project is registered or published without one.
- Local mode and `mock-data.json` support the operators `:ne`, `:gt`, `:gte`, `:lt` and `:lte` in `data-t-source` (#122).
- Keyword search in `data-t-source` (#125): `_q={?q}&_q_in=title,body` keeps the records that hold every word, in any of
  the fields. Upper and lower case, full and half width count as the same. It works on the server, in local mode, in static
  builds (fixed words only) and with external feeds. Password and file fields are never searched, nor, without `_q_in`,
  the fields `_fields` leaves out. A `DELETE` with `_q` or `_q_in` is refused.
- Long texts (#126): `{ contact.message | lines }` shows the line breaks of a text, and `{ article.body | markdown }` shows
  headings, lists, bold and links written with simple marks. HTML in the text is shown as text and never runs.
- Relations the other way round (#57): `{authors.books._length}` counts the books of each author, and
  `data-t-list="authors.books"` lists them, by the same `author_id`. In data with `parent_id`, `{categories.parent.name}`
  is the parent and `categories.children` the list of children. There is nothing new to write or set. Only the loaded
  records are counted. When nothing shows, the reason is in the server's log, the warnings of a static build, or the
  browser's console in local mode.
- Local mode and `mock-data.json` support `*` and nested fields (`meta.isbn=...`) in conditions and `_sort` (#125).
- Your own error pages (#127): `404.html` at the top of the project is shown, with status 404, for pages that do not
  exist. Layouts, parts and data sources work in it, also for URLs in subfolders. `500.html` is shown for internal
  errors, without reading any data.
- `data-t-required` on a `data-t-source` answers 404 when no record matches, so deleted items do not stay in search
  engines as empty pages (#127). If data of the page cannot be read (a database that is down, a broken data file), the
  answer is 500, not 404. Static builds do not write out pages whose required data is missing; pages that depend on the
  URL (`?id=...`) cannot answer 404 on a static host.
- Studio's project list (#129): "New project" creates a folder with the minimum files. "Open project" lets you choose a
  folder instead of typing a path. "Remove from list" never deletes the folder or its files. "Show files" shows the
  folder, and "Change folder" points a project to another folder, such as one you moved.
- The project list is stored in `.bracify/studio/data.db` in your home folder (#129). The earlier list and the Launcher's
  history are brought over on the first start, and anything that could not be read is tried again on the next start. The
  original files are not changed.
- The Studio preview updates by itself when you save (#132): pages, parts, CSS, JavaScript, images,
  `_sys/data/*.json`, and changes made on Studio's data screens. A CSS change keeps what you have typed, and while you
  are filling in a form you choose when to update. Published sites are not affected.
- Studio for Windows and Mac can be downloaded as a zip: extract it and start it, without Node.js (#116). The downloads
  are not signed, so a warning appears the first time. See [Install and Start](./docs/en/install.md). On Linux, start
  Studio from source as before.
- Forms are saved in local mode too (#56): open a page as a file in Chrome or Edge, select the project folder, and an ordinary
  `<form>` creates, updates and deletes records in `_sys/data/*.json`, without a server or Studio. The HTML is the same as on
  the server. The browser asks before the first save whether files may be changed, and no longer when a page is opened.
  Records you did not change stay as they are in the file. Forms with passwords, chosen files, a confirmation page or a
  member login are refused with a message. In a project you already have, replace its `bracify.js` with the new one, and
  select the folder once more with "Disconnect Folder". See [Saving forms](./docs/en/local-mode.md#saving-forms).

#### Fixes

- An address that ends with `/`, such as `/games/`, now opens the `index.html` in that folder, as most hosting services do. Before,
  it was a "Not Found" page. On the server, `/games` moves to `/games/`. In local mode with a folder selected, links and search forms
  to `games/` open it too. A folder without `index.html` is still "Not Found", and its files are never listed.
- A file address with an extra `/` at the end, such as `/logo.png/` or `/games/index.html/`, is now "Not Found". Before, the file was
  shown. If you wrote such a link, delete the last `/`.
- Placeholders written one right after another, such as `{user.last}{user.first}`, are now all replaced, in texts, attributes, conditions
  and data source addresses (#130). Before, every second one stayed on the page as it was written. The search for placeholders is now in one place.
- "Scaffold" in Studio now adds `<meta name="bracify-access" content="admin">` to both pages when a form that anyone can send has
  an email field or `data-t-notify` (#130), so that only the administrator can open them on the published site. It is also added when a page
  of the project cannot be read. Such pages also get the values of password fields, unless a form of that data has `data-t-notify`. If everyone may see the content, delete that line from `index.html`. Pages you already have are not
  changed: add the line to their `<head>` yourself.
- "Edit" on Studio's Data screen no longer changes a choice whose stored value is empty or is not one of the choices (#130). Before, the first
  choice was shown and saved, even when you edited another field. Now the stored value is shown as one more choice and stays as it is until you choose another.
- The "Data" screen of Studio no longer saves `{categories.id}` and the like into a record (#130). A `<select>` whose choices come from
  data (`<option data-t-list="categories" value="{categories.id}">`) was shown with `{categories.id}` as its choice, so saving a
  record replaced the value it had. It is now a text input with the current value. Values that were already replaced are not
  repaired: look for `{` on the "Data" screen and enter the right value.
- A new `_sys/.gitignore` also leaves the database (`_sys/data.db`) and the uploaded files (`_sys/uploads/`) out of Git (#128). One
  that is already there is not changed: add the lines yourself if you need them. A project checked out from Git does not have the
  data in the database or the uploaded images ([Project structure](docs/en/project-structure.md)).
- The check of a number field ends at once for very long input too (#128). What counts as a number does not change.
- Studio shows only messages that Studio itself made (#128).
- Safety fixes:
  - Studio never writes the data file (`_sys/data/*.json`) of an entity that has a password field, "Save to the file" included; the screen no longer offers that button for it.
    If you pressed "Save to the file" before this change, check that no password is left in the file or in Git, and change any that is.
  - Parsing and fetching external feeds can no longer stall the server for long or leave connections downloading.
  - A feed that declares its own document type (`<!DOCTYPE ... [ ... ]>`) is not read. The feed's screen in Studio shows the reason.
  - Finding the image of a feed item in its text takes a short time however many items the feed has. The search stops after 50
    images per item that are not `http://` or `https://`.
  - A very long value in `srcset` no longer takes long to process. The result does not change.
  - Static builds treat a page with an upper-case `.HTML` extension as a page too, so an admin-only one is not written out.
  - A value shown inside `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>` or `<noscript>` always stays inside that element. Text
    like the end tag of the element is shown with a space (`< /xmp>`). To show code as it is, use `<pre>`.
  - A page no longer turns into an error page because of an unusual saved value that cannot be turned into text.
    It is shown as `[object Object]`, like any other object.
  - A record that is nested very deeply no longer keeps the other records from being sorted or filtered.
  - The packages Bracify uses were updated, and those Studio did not use were removed. We recommend updating Bracify and
    publishing your sites again.
- A feed link is also read when another attribute of the same `<link>` has a `>` in its value.
- Studio's entity screen no longer asks you to choose between the file and the data when their content is the same or when there is
  only one button, and for an entity with a password field it no longer says that fixing the file makes Studio write it again.
- CSS in a `<style>` inside an `<svg>` no longer loses its braces in lists and `data-t-scope`.
- The CLI build gives the same result as SSR (#145): `data-t-source` is resolved by the server's own code (conditions,
  `_limit=1`, `_total`, the `_limit` cap, hidden fields of notifying entities) from the project's data (`data.db`, or the
  seeds when there is none), so what was edited in Studio is built. The build never changes the project's data.
  `mock-data.json` is optional: a name in it replaces the project data, filtered like local mode.
- The CLI build output has nothing build-only in it (#146): `mock-data.json` is no longer copied, and the resolved data
  is embedded in each page so `bracify.js` does not fetch it again (no more 404s on a static host). Sources that depend
  on the URL query are not embedded.
- Static builds no longer write out pages only the administrator can see (`<meta name="bracify-access" content="admin">`,
  also through a layout or a part, or a part chosen by the data with `data-t-include="{...}"`, checked on the rendered
  page like the server does), so data such as an inbox never becomes a public file (#147). `login.html` at the site
  root is still written, as the server never protects it. Symlinks in the project (files and folders) are not written
  out, with a warning, so no file from outside the project is published (#147).
- Data files (`_sys/data/*.json`) and `data.db` stay in step, so the server and local mode show the same data (#148):
  an edited file replaces the entity's data on the next read (no restart, production included); edits in Studio's data
  manager are written to the file too while the two are in step; data written through the Data API (forms) stays in
  `data.db` only and is never overwritten by a later file edit, and after that Studio's edits are not written to the
  file either, so received data never goes into it (the entity screen says "The data has changes that are not in the
  file"); when both changed, Studio's entity screen shows the disagreement. Either way you choose "Use the file" (the
  screen shows how many records it deletes and changes, and nothing is done if the data changed meanwhile) or "Save to
  the file" (the screen says that data received from forms goes into the file). Studio does not write a file with
  repeated ids or items that are not records, nor a one-object file when a record is added, and says why; ids that are
  numbers in the file stay numbers. A file changed just before Studio writes it, or one that cannot be written (open in
  another program), is left as it is and treated as a disagreement; the record is still saved. A deleted file made
  again is handled like a file created later. Entities routed to an external database never import their file. A
  `data.db` from an earlier version is compared with the files once.
- Updating one-record data such as site settings with another `id`, or none, no longer splits it into two records and
  blanks the page, and "Save to the file" while the file is broken no longer turns it into a list (#149). Data already
  split is not changed; see "Fixing data that split into two records", which covers published sites too. For such data,
  Studio's entity screen now also says how to go back to one record (not for an entity with a password field).
- Security: inside `data-t-scope`, the names of fields in data that was sent, or of URL parameters (such as `_sys` or
  `_sys.user.role`), could replace the values of `{_sys...}` and `data-t-if="_sys.user.role"`. They no longer can (#122).
- Editing a long text in Studio's data manager no longer removes its line breaks: `<textarea>` fields and values with line
  breaks get a multi-line box (#126).
- An update that changes nothing is not saved, so it neither rewrites the data file nor marks the data as changed (#122).
- In local mode, sorting by a field that some records do not have no longer mixes up the whole list (#125).
- Requests that match nothing and do not get the `404.html` now all answer `Not Found`, whatever the method or the kind
  of file (#127).
- In local mode, data that only the previous page had loaded is no longer used after a link is followed (#57).
- Security: page transitions and parts are loaded only from the site's own origin; links to other sites open as normal
  links (#127).
- Studio did not start when "Start Server" was pressed in the Launcher (#129).
- If you quit Studio during an export, the files written so far are recorded, and you can export to the same folder again
  (#129).
- Stronger checks keep Studio's operations from being called from outside its own screens (#129).
- Security: password fields with a name such as `user[password]`, or placed outside the form with `form="..."`, are
  recognized everywhere: in pages, notification mail, the webhook and the input kept after an input error. For entities
  with `data-t-notify`, file fields not handed to a page cannot be used in its conditions or sorting either.
- Security: whether Studio may write an entity to its data file is now decided by the same rule for password fields as in
  pages. When a page cannot be read, the file is not written.
- "Edit" in Studio no longer removes the rows of a list, and the fields of a row, that are not on the screen. A field that holds a
  whole list or a group of values is only shown there: it no longer turns into text. Change it with a form on your site.
- Fields hidden by `data-t-if`, and disabled ones, always keep their stored value when an update form is saved, also when they are
  outside the form (`form="..."`). Inside a row of a list they do not: a list is replaced as a whole.
- Security: password inputs are never filled from the URL, and a path in `data-t-include` that comes from a `{ }` value
  cannot load names starting with `.`.
- After a refused form is corrected and saved, the page no longer keeps showing the earlier error message.
- Data containing `$` followed by certain characters no longer breaks the page.
- In development mode on Linux, the second and later saves from some editors were not picked up (#132).
- Stopping a preview could take a long time while a browser was still connected to it (#132).
- Security: the files of the data folder are never public, wherever that folder is. They are left out of what the server
  serves, of publishing and of the static export.
- The database settings use only the drivers that come with Bracify (`sqlite` for now). With any other `engine`, the built-in
  database is used, as before.

### 日本語

#### する必要があること: パスワードと「.」で始まるファイル

この版から、パスワードと「.」で始まるファイル（`.env` など）が、公開したページやフォルダに入らなくなります。パスワードの欄
（`type="password"`）のあるフォームが無く、静的な書き出しを公開したことも無ければ、この変更についてすることは
ありません。それ以外のときは、次を順に確かめてください。ほかに対応が要る変更は、下の「互換性のない変更」にあります。

1. **以前の版で書き出した静的サイトを公開しているとき**: 「.」で始まるファイルも公開されている可能性があります。
   1. 隠しファイルを表示する設定にして、書き出し先のフォルダと公開先のフォルダに、`.env` や `.git` など「.」で始まる名前が無いか
      見ます。
   2. 自分で入れた覚えの無いものを消します。`.htaccess` など、必要なものは残します。
   3. 消したファイルにパスワードや鍵が書いてあれば、変えます。
2. **パスワードの項目があるデータを読み込むページ**（`data-t-source`）**を、サイトや静的な書き出しで公開しているとき**: パスワードが
   ページのソースに入っていた可能性があります。
   1. Bracify を更新してから、公開か書き出しをやり直し、公開先のファイルを置き換えます。
   2. そのページを開き、ブラウザでソースを表示して、パスワードが無いことを確かめます。
   3. そのデータのパスワードを、変えてもらいます。
3. **管理画面でパスワードを表示・編集しているとき**: ページかレイアウトの `<head>` に
   `<meta name="bracify-access" content="admin">` を書きます。Studio のプレビューでページを開き、値が出ることを確かめます
   （`data-t-notify` のエンティティでは出ません）。
4. **パスワードを条件に書いたページがあるとき**（`?email={?email}&password={?password}`）: 正しいパスワードと間違ったパスワードで
   試します。ほかの条件だけで 1 件に決まり、パスワードが完全に同じときに使えます。15 分間に 10 回間違えると、その人は
   しばらく使えません。
5. **パスワードのある一覧を更新フォームで直しているとき**（`members.0.password`）: 行に番号を付けます。
   1. フォームの行ごとに、`<input name="members.0.id">` のような欄を足します。
   2. ページを開き、行ごとに違う番号（1、2 など）を入れて、ほかは変えずに保存します。
   3. 次からは、並べ替え・追加・削除と内容の変更を 1 回で保存できます。足す行には、使っていない番号を入れます。
6. **静的な書き出しで `.htaccess` や `.nojekyll` を使っているとき**: 書き出し先のフォルダに自分で入れます。Studio の書き出しでは、
   すでにあるものは残します。

#### 互換性のない変更

- 本番モード（`--dev` なしの `node engine/start.cjs`、および Studio から公開したサイト）では、Data API への書き込みに
  管理者ログインが必要になりました（#106）。移行手順:
  1. 誰でも送れる書き込みフォーム（お問い合わせ、コメントなど）に `data-t-access="public"` を付けます。
  2. Studio の設定画面で管理者パスワードを設定し、管理用のページのためにログイン画面（`/_sys/auth/login`）を用意します。
  3. 管理用のページを `<meta name="bracify-access" content="admin">` で保護します。
  開発モード（`--dev`、Studio のプレビュー）では警告をログに出すだけです。
- Studio を起動すると、プロジェクトの一覧がそのまま Studio のウィンドウに出ます。Launcher の画面と、`localhost:3000` の管理画面は
  無くなりました（#129）。
- Studio とプレビューは、その PC の中からだけ開けます。同じ Wi-Fi のスマートフォンからプレビューを見られなくなりました。
  スマートフォンで確かめるときは、公開してから、そのサイトを開いてください（#129）。
- `/_sys/api/open-project`・`/_sys/api/close-project` と、Studio のサーバーでの Data API の書き込みを廃止しました（#129）。
- ウィンドウを閉じると、macOS でも Studio が終わり、プレビューも止まります（#129）。
- Data API へのフォームの送信が拒否されたとき（入力エラーなど）は、`data-t-redirect` ではなく送信したページ（`Referer`）に
  戻ります。`data-t-redirect` は成功したときだけ使います（#120）。移行手順: `{_sys.query.error}` の表示を、`data-t-redirect` の
  ページからフォームのページへ移してください。メッセージの文も変わり、項目名には `<label>` の文字列を使い、ページの
  `<html lang>` に合わせて日本語か英語になります。
- `[ ]` で囲まず `id` も書かずに 1 件だけ書いたデータのファイル（`{ "title": "..." }`）の扱いが変わりました（#149）。
  `{}`・配列・`id` を書いた 1 件・すでに 2 件以上あるデータ・外部データベースは、下に書く場合を除き、今までどおりです。
  - 何が変わったか: `PUT` は `id` にかかわらずその 1 件を更新し、`data-t-source` の `id` の条件は使いません。
  - 見本を 1 件だけ書いたファイルを置いて、`PUT` で何件も集めている場合: 前に送られた内容が上書きされ、送られなかった項目には
    前の人の値が残ります。ファイルを `[]` にしてください。
  - 存在しない `id` のページで「見つかりません」を出している場合: 中身が表示されるようになります。ファイルを配列
    （`[ { "id": "...", ... } ]`）で書いてください。
  - 誰でも送れるフォーム（`PUT`・`POST`）では、ファイルが無いときも、`[]` や `{}` のときも、`id` が `__default__` の
    レコードを新しく作れなくなりました（送信は断られます）。1 件だけのデータをそのフォームで保存している場合は、ファイルに
    `{ "title": "" }` のように項目を 1 つ以上書いてください。
  - 誰でも送れる `PUT` フォームで何件も集めている場合: 更新の前に、`id` が `__default__` の見覚えの無いレコードが無いか
    確かめ、あれば消してください。残っていると、以後の送信がその 1 件に上書きされ、だれでも読めることがあります。
- `date` パイプは、サーバーや見ている人の端末ではなく、サイトのタイムゾーンで表示するようになりました（#122）。Studio の設定画面の
  「タイムゾーン」で選べます。
  - 時差の書いてある日時（`2026-12-11T00:00:00Z` など）は、サイトのタイムゾーンの日時になります。UTC のサーバーで公開していた
    日本のサイトでは、9 時間ずれていた表示が直ります。表示を合わせるために値をずらして保存していた場合は、元に戻してください。
  - 日付だけの値（`2026-12-11`）は、いつも書いたとおりの日付になり、時刻は `00:00` です。今までは、日本では `09:00`、アメリカでは
    前の日になっていました。
  - 時差の無い日時（`datetime-local` の値など）は変わりません。
  - すでに公開しているサイトは、Studio からもう一度公開すると、PC のタイムゾーンが自動で設定されます。Studio を使わずに公開しているとき
    （自分でサーバーを動かす・CLI ビルド）は、設定画面の「タイムゾーン」で選んでから、公開し直してください。それまでは、サーバーや
    ビルドを動かすコンピューターのタイムゾーンを使います。
- 項目名 `_created_at` と `_updated_at` は Bracify が使います（#122）。フォームや JSON で送っても、入れ子の中でも保存されません。
  外部から取り込んだ JSON の中にこの名前があるときは、別の名前にしてから送ってください。保存済みの配列を送り直すと、その中の同じ
  名前の値も消えます。`created_at`・`updated_at` は今までどおり自由に使えます。
- `data-t-source` の `_q` と `_q_in` は、キーワード検索に使います（#125）。この名前の項目で絞り込む条件（`?_q=x`）は使えなくなりました。
  保存と表示は今までどおりです。
- ローカルモードと `mock-data.json` の絞り込みと並び替えが、サーバーと同じになりました（#125）。公開したサイトでは、前からこの動作です。
  - 条件の `*` はパターンになります。並び替えは英字の大文字が小文字より先になり、`id` は文字として並べます（`1, 10, 2`）。
  - `_` で始まる知らない名前の条件を無視しなくなりました。`_limt=5` のような書き間違いは、全件ではなく 0 件になります。`tags=red` は、
    要素が 1 つの一覧にも一致しなくなりました。`_q=red&_q_in=tags` を使ってください。
  - `_sort` を書かないときの順は、今までどおりファイルの順です。`mock-data.json` を使う静的サイトは、書き出し直すとこの動作になります。
- 今まで空だった書き方に、関連するデータが表示されることがあります（#57）。すでに表示されている値は変わりません。
  - `{authors.books._length}` や `data-t-list="authors.books"` は、両方を読み込んでいて本に `author_id` があれば動きます。
    `data-t-if="!authors.books"` の結果も変わることがあります。読み込んだデータと同じ名前の項目が一部のレコードにだけあるときは、
    項目の無いレコードに関連するデータが出ます。
  - `{x.parent.name}` と `{x.children._length}` は、`parent_id` のあるデータで値が出ます。
  - `{books.author.name}` は、`authors.json` を別の名前で条件なしに読み込んでいるときも表示されます。
  - Studio のデータ管理の画面では、関連の名前が項目として出なくなりました。
- プロジェクト直下の `404.html` と `500.html` が、エラーページになります（#127）。すでに同じ名前のファイルがあると、見つからない
  ページや内部エラーのときに表示され、`/404.html` を直接開いたときは 200 ではなく 404 になります。`404.html` が無いときの表示は、
  `Cannot GET /...` から `Not Found` に変わります（GET 以外のメソッドも同じ）。
- 「.」で始まるファイルとフォルダを公開しなくなります。サーバーは 404 を返し（`.html` も同じ）、静的な書き出し（Studio の Export と
  CLI ビルド）にも含めません。例外はプロジェクト直下の `.well-known` だけで、サーバーと Studio からの公開でも届くようになります。
  直下の `mock-data.json` も、サーバーは返さなくなります。
- パスワードの項目（フォームで `type="password"` にした項目）の値は、`<meta name="bracify-access" content="admin">` のあるページに
  だけ渡します。Studio のプレビューでも同じです。`data-t-notify` のエンティティでは、今までどおり、どのページにも渡しません。
  パスワードの項目の `_sort` は無視し、条件は上の 4 の形だけが使えます。
- 更新フォームのパスワードの欄を空のまま保存すると、保存済みのパスワードが残ります。JSON で消すときは `null` を送ります。
- 入力エラーで戻った更新フォームでは、管理画面でもパスワードの欄が空になります。新しいパスワードは入れ直してください。
  パスワードを表示した更新フォームにブラウザの「戻る」で戻ると、入力した内容は残りません。
- 保存済みのパスワードが失われる更新は、何も保存せずに、理由を表示して断ります。`id` の無い一覧で、行の並べ替え・追加・削除と、
  内容の変更を 1 回で保存したときや、前に空にした行に、パスワードを入れずに新しい内容を入れたときなどです。欄を空にしても、行は消えません。
- プロジェクトのフォームを読み取れないとき（ほかのプログラムがファイルを開いているなど）は、静的な書き出しを中止して理由を表示します。
- ソースから Studio を起動するには、Node.js 22.12 以上が必要になりました（#116）。Windows は 10 以降、macOS は 13 以降が
  必要です。Studio は Electron 45 で動くようになりました。Electron 本体は最初の `npm start` のときにダウンロードするため、
  その 1 回はインターネット接続が必要で、時間がかかります。
- Bracify を動かすサーバーと CLI ビルドに必要な Node.js が、20.19 以上の 20 系、22.12 以上の 22 系、または 24 以上になりました。
  Studio から公開しているサイトでは、何もしなくてかまいません。サーバーの版が合わなければ、次の公開のときに、使える版を
  `~/.bracify/node` に自動で入れます。自分でサーバーや CLI ビルドを起動しているときは、古い版では、必要な版を表示して終了します。
- 項目名の番号と入れ子に上限ができました。1 回の送信で、項目名の番号によって伸びる一覧の長さは、抜けた番号も
  数えて合計 1,000,000 まで、入れ子は 100 段まで（`a.b` は 2 段）です。超えると、何も保存せずに、理由を表示して断ります。
- 項目名の点の後ろは、`0`・`25` のような番号だけを一覧の番号として扱います。`01` や `1e3` は名前になり、今まで失われていた値が保存されます。
  同じ一覧に、番号と名前を混ぜないでください。
- `<svg>`・`<math>` の中の `<script>` と `<style>` でも、ページのほかの場所と同じく、`{ }` を置き換えなくなりました。使っていた場合は、
  代わりに属性（`fill="{color}"` など）に書いてください。
- Studio で作る受信一覧のページの言語が、フォームのあるページの言語ではなく、Studio の表示言語になりました（#128）。もう作ったページは
  変わりません。別の言語で作りたいときは、「Language / 言語」で変えてから作ってください。
- `bracify-access` に並べて書いた言葉も効くようになりました（#112）。`content="admin user"` や `"user, admin"` は、今までは何も保護して
  いませんでしたが、この版からは管理者だけのページになります。`content="user"` は、会員と管理者が見られるページです。
- 会員（#112）を使い始める前に、次の 2 つを見直してください。会員を使わないサイトで変わるのは、
  管理者としてログイン中に開いたページを、保護の有無にかかわらずブラウザやプロキシに残さなくなったこと（`private, no-store`）だけです。
  1. `data-t-if="_sys.user.role"` は、会員でも表示されます。管理画面へのリンクなど、管理者だけに見せるものは
     `data-t-if="_sys.user.role=admin"` と書きます。
  2. `email` の欄があるログインのフォームは、会員用になります。管理者のログインのフォームからは、`email` の欄を消してください
     （パスワードだけでログインできます）。

#### 機能

- **JavaScript を書く人向けの、書き込みフックとカスタムデータソース**（任意）: `_sys/hooks` のファイルで、フォームから保存する内容を
  計算・検査したり、断ったり、在庫の数を一緒に変えたりできます。`_sys/sources` のファイルで、ページに出すデータを作れます。
  ほかの人には必要ありません。プログラムは、Studio で中身を見て許可するまで動かず（プロジェクトの画面の「プログラムを確認」）、
  中身が変わると止まります。許可するまで、フックのあるデータの保存は断ります。Studio の「チェック」で、書き間違いも見つかります。
  静的サイトの書き出しとローカルモードでは動きません（[フックとデータソース](docs/ja/hooks.md)）（#109）
- **会員** (#112): サイトを見る人が、登録してログインできるようになりました。HTML のフォームと Studio の画面だけで作れます。
  - Studio のプロジェクトの画面の「会員」で、だれが会員になれるかを選びます（使わない（はじめの状態）・管理者が追加した人だけ・だれでも
    登録できる）。会員の追加・停止・削除と、パスワードの再設定もできます。
  - `<meta name="bracify-access" content="user">` のページは会員だけが見られ、`data-t-access="user"` のフォームは会員だけが新しく登録
    できます。会員は自分の名前とパスワードを変えられます。ログイン中の人は `{_sys.user.name}`・`{_sys.user.email}`・`{_sys.user.id}` で
    表示できます。
  - 公開したサイトの会員は、そのサイトの `/_sys/members` で、管理者パスワードを使って管理します。会員は公開で送らず、データ・書き出し・
    バックアップにも入りません。会員のファイルは、データのフォルダがどこにあっても配信しません。
  - 確認のメールは送らないので、メールアドレスがその人のものとは限りません。パスワードを忘れた会員には、管理者が新しいパスワードを
    決めて伝えます（[会員](docs/ja/members.md)）。
- **会員が、自分が登録したものだけを直す・消す・見る** (#113): HTML に属性を 2 つ書くだけで作れます。
  - 更新・削除のフォームに `data-t-access="owner"` を書くと、そのレコードを登録した会員に開きます。保存するのはフォームにある欄だけで、
    ほかの人のレコードは、存在しないものと同じように断ります。
  - データのフォームか `<link data-t-source>` に `data-t-read="owner"` を書くと、会員にはどのページでも自分のレコードだけが渡ります
    （件数・検索・送ったファイルも同じ）。`data-t-read="admin"` は管理者だけです。値を書き間違えたときや、読めないフォルダがあるときに、
    見える範囲が広がることはありません。
  - だれが登録したかは、会員がログインして送ったときにサーバーが記録します。送信や取り込みでは決められず、ページにも出ません。
    `{posts._mine}` と `?_mine=true` で、自分のものかどうかが分かります。
  - フォームを読み取れないときは、だれでも見られる画像などのファイルも、管理者だけになります（この属性を使わないサイトでも同じです）。
  - この属性を書く前からあるレコードには作成者が無いので、直せるのは管理者だけです（[会員](docs/ja/members.md)）。
- **HTML のチェック** (#130): Studio のプロジェクトの画面の「チェック」で、HTML の書き間違いを公開する前に見つけられます。データやパイプの
  名前の間違い、部品のファイルが無い、保存できないフォーム、`bracify.js` の場所の間違い、フォームで届いた内容がだれでも見られるページなどを、
  ファイルの名前・行・直し方と一緒に表示します。ファイルもデータも変えません。
  - 「公開」の画面でも同じチェックをします。エラーがあるときは、「エラーがあるまま公開する」にチェックを付けると公開できます
    （[チェック](docs/ja/studio.md#チェック)）。
- **新しいプロジェクトのテンプレート** (#111): Studio の「新しく作る」で、白紙のほかに、そのまま動く見本のサイトから始められます。
  - 「お店や会社の紹介サイト」（メニューとお問い合わせのフォーム）、「お知らせ・ブログ」（記事をブラウザで書けます）、「一覧と登録」
    （検索できる一覧。写真も付けられ、ページは管理者だけが見られます）の 3 つです。HTML とデータだけでできていて、自由に直せます。
    ページと見本のデータは、Studio の表示言語で作ります。
  - 公開か書き出しをするまで、プロジェクトの画面に「次にすること」が出ます。
  - 作っている途中で失敗し、フォルダに何かが残ったときは、その場所を知らせます（[テンプレート](docs/ja/studio.md#テンプレート)）。
- **Studio の日本語表示** (#128): Studio の画面・メニュー・メッセージが、日本語と英語で表示されます。はじめは PC の言語に合わせます
  （日本語なら日本語、ほかは英語）。画面の上の「Language / 言語」でいつでも変えられ、次に起動したときも残ります。サイトとそのデータ、
  公開したサイトの言語は変わりません（[表示言語](docs/ja/studio.md#表示言語)、[画面の名前の日英の対応表](docs/ja/studio-terms.md)）。
- **データの書き出しと取り込み** (#131): Studio の「データ管理」の画面で、データを CSV か JSON に書き出し、Excel などで直して取り込めます。
  取り込む前に、何件増えて何件変わるかを確かめられます。取り込みは、全部できるか、何も変わらないかのどちらかです。パスワードの項目は
  書き出しも取り込みもしません（[データの書き出し・取り込み・バックアップ](docs/ja/data-transfer.md)）。
- **データのバックアップと復元** (#131): 「データ管理」の「バックアップ」で、データのバックアップを作り、一覧から戻せます。取り込みと復元の前には
  自動で作ります。アップロードしたファイルは含みません。バックアップにはパスワードと個人情報がそのまま入るので、プロジェクトのフォルダを
  人に渡すときは、先に `_sys/backups` を消してください。`_sys/data.db` が壊れているときや開けないときは、「データの種類は見つかりませんでした。」ではなく、
  その理由とできることを「データ管理」の画面に表示します。
- **レコードの検索・並び替え・ページ送り** (#131): 「データ管理」の画面のレコードの一覧に、検索と並び替えが付きました。**一覧は 50 件ずつの表示に変わります**。
  「編集」と「削除」はいちばん左の列に移り、これまで一覧に出なかった `電話番号` のような名前の項目も表示します（編集はできません）。
- **「ファイルの内容を使う」の前の自動バックアップ** (#131): 「ファイルの内容を使う」は、データを置き換える前にバックアップを作ります。ディスクの空きが足りないなどで
  作れないときは、置き換えずに理由を表示します。
- 管理者ログイン: Studio の設定画面でのパスワード設定（ハッシュで保存）、`POST /_sys/auth/login` / `logout`、
  `data-t-access="public"`、`<meta name="bracify-access" content="admin">`、`{_sys.user.role}`（#106）。
- 外部サービスを使わない、誰でも送れるフォームのスパム対策: 送信元ごとの回数の制限、ハニーポット、送信までの時間、
  エンティティごとの件数の上限、本文の大きさの上限。上限は Studio の設定画面で変え、拒否件数はプロジェクト画面と
  Publish 画面で確かめられます（#124）。
- 直しやすい入力エラー（#120）: 入力内容を残してフォームに戻る（URL には入れない）、項目ごとのメッセージ
  `{_sys.errors.項目名}`、`data-t-message`、JSON クライアントへの `errors`、Studio の雛形と examples でのエラー表示。
- フォームの送信の受信一覧と通知（#108）: `data-t-notify` で受け付けた時刻 `received_at` を記録し、作成のたびに知らせます。
  管理者だけが見られる受信一覧のページを Studio のデータ管理の画面から作れます。Studio の設定画面でメールのアカウント（Gmail・
  iCloud の選択肢とテストのメール。パスワードは `_sys/secrets.json` に保存）を設定すると、メール通知と `data-t-autoreply` の
  自動返信を送ります。上級者向けの Webhook（`webhookUrl` / `BRACIFY_WEBHOOK_URL`）もあります。
- フォームからのファイルのアップロード（#107）: `enctype="multipart/form-data"` のフォームの `<input type="file">` で `{url, name, size,
  type}` を保存します。`accept`・`required`・大きさの上限（Studio の設定画面。既定 5 MB）を中身で確かめ、`/_sys/files/<id>` で
  安全なヘッダーを付けて配信します。誰でも送れるフォームから訪問者が送ったファイルは、管理者だけが見られます。
- 確認画面（#121）: 作成のフォームに `data-t-confirm` を付けると、送信を検証だけして入力内容をサーバーに 30 分置き、確認ページで
  `{_sys.form.x}`・`{_sys.formLabel.x}` で表示します。`?_confirm=1` のフォームで、確認した内容をそのまま 1 回だけ保存し、
  `data-t-redirect` へ移ります。入力内容は URL にもログにも残しません。
- Studio から静的サイトとして書き出せます（#147）。新しい Export 画面で、CLI と同じ処理（Studio で編集したデータを含む）で
  フォルダに書き出します。書き出す前に静的では動かないものを一覧で表示し、フォルダを次回のために覚えます。初めての書き出しは空の
  フォルダが必要で、同じフォルダに書き出し直すときは、前回書き出して今回は出さなかったファイルだけを消します。書き出したファイル
  ごとに中身のハッシュを覚え、書いたままのファイルだけを置き換えたり消したりします。自分で入れたファイルや書き換えたファイルには
  触れません（同じ名前のページは書かずに、理由を表示します）。フォルダの中のシンボリックリンクはたどりません。組み立てられなかった
  ページは前回のものを残し、書けなかったファイルはそのファイルだけが失敗し、途中で止まった書き出しも記録するので、同じフォルダに
  もう一度書き出せます。プロジェクトの `mock-data.json` を CLI と同じく使い、大文字・小文字だけが違うフォルダのパスは同じとみなし、
  引用符で囲んで貼り付けたパスも受け付け、ファイルシステムのエラーをわかりやすい言葉で表示します。
- `data-t-source` で外部の RSS / Atom フィードを読めます（#150）。`https://` のフィードの URL を書くと、どのフィードでも同じ項目
  （`title`・`link`・`published`・`updated`・`summary`・`image`・`author`。YouTube・note を含む）のレコードの一覧になり、`_sort`・`_limit`
  などの `_` の条件も使えます。サーバーと静的なビルドが取得し（プロジェクトの HTML に書かれた URL だけ。内部のアドレスは取得しない。
  転送を含めて全体で 10 秒・5 MB・転送 3 回まで。フィードの直下の項目だけを読む）、「フィードを取り直す間隔（分）」（既定 30 分）の間キャッシュして、
  取得できないときは前回の内容を使います（一度も取得できていないフィードは 1 分ごとに取り直します）。ブラウザは `/_sys/feeds.json` から
  受け取り、ローカルモードでは空の一覧です。Studio ではフィードの URL ごとに 1 行で読み取り専用で表示し、「今すぐ取り直す」で取り直せます。
- 作成日時と更新日時（#122）: Data API と Studio で保存するレコードに、サーバーが `_created_at` と `_updated_at` を付けます。並び替え
  （`_sort=_created_at`）、表示、日・月・年での絞り込み（`_created_at:gte={_sys.today}`）に使えます。前からあるレコードは変えません。
  Studio のレコードの一覧にも表示します。Studio で編集すると、データのファイル（`_sys/data/*.json`）にもこの 2 項目が書かれ、Git の差分に
  出ます。Webhook の `record` にも入ります。
- `{_sys.today}` と `{_sys.now}`（#122）: サイトのタイムゾーンの今日の日付と、今の日時です。本文・`data-t-if`・`data-t-source` で
  使えます。静的サイトでは書き出したときの日時のままになり、Export 画面にそのページを表示します。
- サイトのタイムゾーン（#122）: Studio の設定画面の「タイムゾーン」（`timeZone`）。未設定のプロジェクトを登録・公開するときに、Studio が PC の
  タイムゾーンを保存します。
- ローカルモードと `mock-data.json` で、`data-t-source` の演算子 `:ne`・`:gt`・`:gte`・`:lt`・`:lte` が使えるようになりました（#122）。
- `data-t-source` のキーワード検索（#125）: `_q={?q}&_q_in=title,body` と書くと、すべての言葉を、どれかの項目に含むレコードだけになります。
  英字の大文字と小文字、全角と半角は同じとみなします。サーバー、ローカルモード、静的な書き出し（決まった言葉だけ）、外部のフィードで
  使えます。パスワードとファイルの項目は調べません。`_q_in` を書かなければ、`_fields` で読み込まない項目も調べません。`_q` か `_q_in` の付いた
  `DELETE` は拒否します。
- 長い文章の表示（#126）: `{ contact.message | lines }` で文章の改行をそのまま、`{ article.body | markdown }` で簡単な記号で書いた
  見出し・箇条書き・太字・リンクを表示できます。文章の中の HTML は文字として表示し、実行しません。
- 逆向きの関連（#57）: 今までと同じ `author_id` から、`{authors.books._length}` で著者ごとの本の数を、`data-t-list="authors.books"` で
  その一覧を表示できます。`parent_id` のあるデータでは、`{categories.parent.name}` が親、`categories.children` が子の一覧です。
  新しい属性や設定はありません。数えるのは読み込んだデータだけです。何も表示されないときの理由は、サーバーのログ、静的な書き出しの警告、
  ローカルモードではブラウザのコンソールに出ます。
- ローカルモードと `mock-data.json` で、条件の `*` と、入れ子の項目（`meta.isbn=...`。`_sort` も）が使えるようになりました（#125）。
- 独自のエラーページ（#127）: プロジェクトの直下に `404.html` を置くと、見つからないページで、その内容を 404 で表示します。レイアウト・
  部品・データソースを使え、サブフォルダの URL でも崩れません。`500.html` は内部エラーのときに、データを読まずに表示します。
- `data-t-source` に `data-t-required` を書くと、条件に合うデータが 1 件も無いときに 404 になります（#127）。削除した商品や記事が、
  検索エンジンに空のページとして残りません。ページのデータを読めないとき（データベースの障害、壊れたデータのファイルなど）は、404 では
  なく 500 です。静的な書き出しでは、必要なデータが無いページを出力しません。URL の値で決まるページ（`?id=...`）は、静的な
  ホスティングでは 404 にできません。
- Studio のプロジェクトの一覧（#129）: 「新しく作る」でフォルダと最小限のファイルを作れます。「フォルダを開く」はフォルダを選ぶだけで、
  パスの入力は要りません。「一覧から外す」はフォルダとファイルを消しません。「ファイルを表示」でフォルダを表示できます。プロジェクトの
  フォルダは、移動したときなどに「フォルダを変更」で選び直せます。
- プロジェクトの一覧は、ホームの `.bracify/studio/data.db` に保存します（#129）。以前の一覧と Launcher の履歴は、最初の起動で自動で
  取り込みます。読めなかったものは、次の起動でもう一度試します。元のファイルは変更しません。
- Studio のプレビューは、保存すると自動で更新されます（#132）。ページ・部品・CSS・JavaScript・画像・`_sys/data/*.json` と、Studio の
  データ管理での変更が対象です。CSS だけなら入力中の内容は消えません。フォームに入力中は、更新するかどうかを選べます。公開したサイトには
  影響しません。
- Windows と Mac 向けの Studio を zip でダウンロードし、展開するだけで起動できるようになりました。Node.js は要りません
  （#116）。署名が付いていないため、初めて起動するときに警告が出ます。手順は
  [インストールと起動](./docs/ja/install.md)にあります。Linux では、これまでどおりソースから起動します。
- ローカルモードでもフォームを保存できるようになりました（#56）。Chrome か Edge でページをファイルのまま開き、プロジェクトの
  フォルダを選べば、ふつうの `<form>` で `_sys/data/*.json` のデータを登録・更新・削除できます。サーバーも Studio も要らず、
  HTML の書き方はサーバーと同じです。ファイルを変更してよいかは、最初に保存するときにブラウザが確認します（ページを開いた
  だけでは聞かれなくなりました）。変えていないレコードは、ファイルの中でそのまま残ります。パスワード・選んだファイル・
  確認画面・会員のログインがあるフォームは、理由を出して断ります。今あるプロジェクトでは、`bracify.js` を新しいものに
  置き換え、「Disconnect Folder」を押してフォルダを一度選び直してください。[フォームの保存](./docs/ja/local-mode.md#フォームの保存)
  を参照してください。

#### 修正

- `/games/` のように `/` で終わる URL で、そのフォルダの `index.html` が開くようになりました。多くのホスティングサービスと同じ動きです。
  以前は「見つからないページ」になっていました。サーバーでは、`/games` も `/games/` に移ります。フォルダを選んだローカルモードでも、
  `games/` へのリンクと検索フォームで開けます。`index.html` が無いフォルダは今までどおり見つからないページになり、ファイルの一覧は出ません。
- `/logo.png/` や `/games/index.html/` のように、ファイルの URL の最後に余分な `/` があると、「見つからないページ」（404）になります。
  以前はそのファイルを表示していました。このようなリンクを書いていたら、最後の `/` を消してください。
- `{user.last}{user.first}` のように、すき間なく並べたプレースホルダーが、すべて値に置き換わるようになりました（#130）。本文・属性・条件・
  データの取得先のどれでも同じです。以前は 1 つおきに、書いたままの文字が残っていました。置き換えの探し方を 1 つにまとめました。
- Studio の「一覧・編集ページを作る」で、だれでも送れるフォームにメールアドレスの欄か `data-t-notify` があるときは、2 つのページに
  `<meta name="bracify-access" content="admin">` を付けるようにしました（#130）。公開したサイトでは管理者だけが開けます。読み取れない
  ページがあるときも付けます。付いたページには、パスワードの項目の値も渡ります（`data-t-notify` のあるフォームのデータを除く）。だれに見せてもよい内容なら、`index.html` のその行を消してください。すでにあるページは変わりません。
  付けたいときは、`<head>` にその行を書いてください。
- Studio の「データ」の「編集」で、選択肢から選ぶ項目の今の値が空か、選択肢に無いとき、保存しても値が変わらなくなりました（#130）。
  以前は最初の選択肢が選ばれて表示され、ほかの項目だけを直しても、その値で保存されていました。今の値も選択肢に加えて表示し、
  選び直すまでそのまま残します。
- Studio の「データ」の画面で、`{categories.id}` のような文字がレコードに保存されることが無くなりました（#130）。選択肢をデータから作る
  `<select>`（`<option data-t-list="categories" value="{categories.id}">`）で、選択肢が `{categories.id}` になり、ほかの項目だけを
  直して保存しても、元の値と置き換わっていました。今の値の入った文字の欄に変わります。すでに置き換わった値は直りません。「データ」の
  画面で `{` を探し、正しい値を入れてください。
- 新しく作る `_sys/.gitignore` で、データベース（`_sys/data.db`）とアップロードされたファイル（`_sys/uploads/`）も Git から除外します
  （#128）。すでにある `_sys/.gitignore` は変えません。必要なら自分で行を足してください。Git から取り出したプロジェクトには、データベースの
  中のデータとアップロードされた画像は入りません（[プロジェクト構成](docs/ja/project-structure.md)）。
- 数字の欄の検証が、とても長い入力でもすぐに終わるようになりました（#128）。数字として受け付ける書き方は変わりません。
- Studio の画面に出すメッセージは、Studio 自身が作ったものだけになりました（#128）。
- 安全面の修正です。
  - パスワードの項目があるエンティティは、Studio の「ファイルに保存」でもデータのファイル（`_sys/data/*.json`）に書かなくなります。画面にもこのボタンを出しません。
    この変更の前に「ファイルに保存」を押したことがあれば、ファイルや Git にパスワードが残っていないか確かめ、残っていればそのパスワードを変えてください。
  - 外部のフィードの解析と取得で、サーバーが長く止まったり、通信が続いたりすることがないようにしました。
  - 独自の文書型の宣言（`<!DOCTYPE ... [ ... ]>`）があるフィードは読みません。理由は Studio のフィードの画面に出ます。
  - フィードの項目の画像を本文から探す処理が、項目の多いフィードでも短い時間で終わります。`http://`・`https://` でない画像が
    1 つの項目で 50 個になったら、そこでやめます。
  - `srcset` のとても長い値の処理に、時間がかからなくなりました。結果は変わりません。
  - 拡張子が大文字の `.HTML` のページも、静的なビルドでページとして扱います。管理者だけが見られるページは書き出しません。
  - `<xmp>`・`<iframe>`・`<noembed>`・`<noframes>`・`<noscript>` の中に表示した値が、いつもその要素の中に収まるようになりました。
    その要素の閉じタグと同じ文字は、空白を入れて `< /xmp>` と表示します。コードをそのまま見せるときは `<pre>` を使ってください。
  - 文字にできない変わった値が保存されていても、ページがエラーにならなくなりました。ほかのオブジェクトと同じ `[object Object]` と表示します。
  - とても深い入れ子のレコードがあっても、ほかのレコードの並び替えと絞り込みができるようになりました。
  - Bracify が使うパッケージを更新し、Studio が使っていなかったものを外しました。Bracify を更新して、サイトを公開し直すことを
    お勧めします。
- 同じ `<link>` のほかの属性の値に `>` があっても、フィードのリンクを読み取ります。
- Studio のデータの種類の画面で、ファイルとデータの内容が同じときや、ボタンが 1 つのときに、どちらかを選ぶ案内を出さなくなりました。
  パスワードの項目があるエンティティで、ファイルを直すとまたファイルに保存するという、実際と違う案内も出しません。
- 一覧と `data-t-scope` の中で、`<svg>` の中の `<style>` に書いた CSS の波括弧が消えなくなりました。
- CLI ビルドが SSR と同じ結果になります（#145）。`data-t-source` をサーバーと同じ処理（条件・`_limit=1`・`_total`・`_limit` の上限・
  通知するエンティティの非公開の項目）で、プロジェクトのデータ（`data.db`。無ければ初期データ）から解決するので、Studio で編集した内容が
  出力に入ります。ビルドはプロジェクトのデータを変えません。`mock-data.json` は任意で、書いた名前だけ、ローカルモードと同じ方法で
  条件を当てて、プロジェクトのデータの代わりに使います。
- CLI ビルドの出力に、ビルド用のものが入らなくなります（#146）。`mock-data.json` をコピーしません。解決したデータを各ページに埋め込む
  ので、`bracify.js` が取り直さなくなります（静的なホスティングで 404 が出なくなります）。URL のクエリによって変わるデータは
  埋め込みません。
- 静的なビルドで、管理者だけが見られるページ（`<meta name="bracify-access" content="admin">`。レイアウトや部品に書いた場合も、
  データで決まる部品 `data-t-include="{...}"` に書いた場合も含み、サーバーと同じくデータを当てたあとのページでも確かめます）を
  出力しなくなります。受信一覧などのデータが、誰でも見られるファイルになりません（#147）。サイト直下の `login.html` は、サーバーが
  保護しないので出力します。プロジェクトの中のシンボリックリンク（ファイルもフォルダも）は出力せず、警告を表示します。プロジェクトの
  外のファイルを公開しません（#147）。
- データのファイル（`_sys/data/*.json`）と `data.db` をそろえ、サーバーとローカルモードで同じデータが表示されるようになります（#148）。
  ファイルを書き換えると、次に読むときにそのエンティティのデータを置き換えます（再起動不要。本番モードでも同じ）。Studio のデータ管理での
  編集は、そろっている間はファイルにも書きます。Data API（フォーム）で書き込んだデータは `data.db` にだけ保存し、あとからファイルを
  書き換えても上書きしません。その後の Studio での編集もファイルには書かないので、受け付けたデータがファイルに入りません（エンティティの
  画面に「データにはファイルに無い変更があります」と表示します）。両方が変わったときは、Studio のエンティティの画面に食い違いを表示します。
  どちらの場合も「ファイルの内容を使う」（消えるレコードと内容が変わるレコードの数を表示し、その間にデータが変わっていれば何もしません）か
  「ファイルに保存」（フォームで受け付けたデータもファイルに入ることを表示します）を選びます。同じ `id` のレコードがあるファイル、
  オブジェクトでない項目があるファイル、1 件のオブジェクトのファイルにレコードを追加したときは、Studio はファイルを書かず、理由を表示します。
  ファイルで数値だった `id` は数値のまま書きます。Studio が書く直前に書き換わったファイルや、ほかのプログラムが開いていて書けないファイルは
  そのままにして、食い違ったときとして扱います（レコードは保存します）。消したあとで作り直したファイルは、あとから作ったファイルと同じに
  扱います。外部データベースに振り分けたエンティティは、ファイルを取り込みません。以前の版の `data.db` は、一度だけファイルと比べます。
- サイトの設定のような 1 件だけのデータを、違う `id` や `id` なしのフォームで更新しても、2 件に分かれて表示が空になることが
  無くなりました。ファイルが壊れている間に「ファイルに保存」を押しても、一覧の形に変わりません（#149）。以前の版で分かれた
  データは自動では直しません。直し方（公開済みのサイトを含む）は「2 件に分かれたデータの直し方」を参照してください。
  分かれたデータの Studio の画面にも、1 件に戻す方法を表示します（パスワードの項目があるエンティティを除く）。
- セキュリティ: `data-t-scope` の中で、送られたデータの項目や URL のパラメータの名前（`_sys`・`_sys.user.role` など）によって、`{_sys...}` や
  `data-t-if="_sys.user.role"` の値が置き換わることがあったのを直しました（#122）。
- Studio のデータ管理で長い文章を編集しても、改行が消えなくなりました。`<textarea>` の項目と、値に改行のある項目は、複数行の欄で
  編集します（#126）。
- 内容の変わらない更新は保存しなくなりました。データのファイルを書き直すことも、「変更あり」になることもありません（#122）。
- ローカルモードで、値の無いレコードがある項目で並べ替えると、一覧全体の順が崩れることがあったのを直しました（#125）。
- 存在しない URL への応答のうち、`404.html` を使わないものを、メソッドや種類によらず `Not Found` にそろえました（#127）。
- ローカルモードで、リンクで次のページに進んだとき、前のページだけが読み込んだデータを使わなくなりました（#57）。
- セキュリティ: ページの切り替えと部品の読み込み先を、同じオリジンに限りました。ほかのサイトへのリンクは、ふつうのリンクとして
  開きます（#127）。
- Launcher で「Start Server」を押しても Studio が起動しなかった不具合を直しました（#129）。
- 書き出しの途中で Studio を終了しても、それまでに書いたファイルを記録し、同じフォルダにもう一度書き出せるようにしました（#129）。
- Studio の操作を、Studio の画面以外から呼び出せないようにする確認を強めました（#129）。
- セキュリティ: `user[password]` のような名前の欄と、`form="..."` でフォームの外に置いた欄も、ページ・通知メール・Webhook・入力エラーで
  戻ったページのすべてで、パスワードの項目として扱います。`data-t-notify` のエンティティでは、ページに渡さないファイルの項目を、条件や
  並び替えにも使えなくなります。
- セキュリティ: Studio がデータのファイルに書かない判定を、ページと同じ、パスワードの項目の見分け方にそろえました。読み取れないページが
  あるときも、ファイルに書きません。
- Studio の「編集」で保存しても、画面に無い一覧の行と、行の中の項目が消えなくなりました。一覧や入れ子をまとめて持つ項目は表示だけに
  なり、文字に変わらなくなりました。サイトのフォームで直してください。
- 更新フォームで、`data-t-if` で表示しなかった項目と使えない状態（`disabled`）の項目の値が、いつも残るようになりました。フォームの外に
  置いた欄（`form="..."`）も同じです。一覧の行の中では残りません（一覧は丸ごと置き換えます）。
- セキュリティ: パスワードの欄に URL の値を入れなくなります。`data-t-include` のパスのうち、`{ }` の値で決まる「.」で始まる名前も
  読み込まなくなります。
- 断られたフォームを直して保存できたあとに、前のエラーの文が残って表示されることがあったのを直しました。
- データに `$` と特定の文字の並びがあると、ページが壊れることがあったのを直しました。
- Linux の開発モードで、エディタによっては 2 回目以降の保存が反映されないことがあったのを直しました（#132）。
- ブラウザがつながったままだと、プレビューの停止がなかなか終わらないことがあったのを直しました（#132）。
- セキュリティ: データのフォルダのファイルは、フォルダの置き場所にかかわらず公開しません。サーバーの配信にも、公開にも、静的な書き出しにも
  入りません。
- データベースの設定では、Bracify に同梱のドライバー（今は `sqlite`）だけを使います。ほかの `engine` を書いたときは、今までどおり
  組み込みのデータベースを使います。

## [0.2.0] - 2026-10-30

Server-side validation, typed form values and a single engine URL. / サーバー側の入力検証、フォーム値の型付け、エンジン読み込みの一本化。

### English

#### Breaking changes

- A `POST` to `/_sys/data/<entity>.json` with an `id` that already exists is refused (409, or `?error=` for forms)
  instead of overwriting the record. Use `PUT` (`POST …?_method=PUT`) to overwrite (#53).
- Data API writes are validated against the project's form constraints; submissions that the browser would block
  are now refused on the server as well (#53).
- Form values are stored with types: `number`/`range` as numbers, a single checkbox as `true`/`false`,
  checkbox groups and `select multiple` as arrays. JSON clients must send strings for text fields (radio/select/hidden also accept numbers) (#52).
  Existing string data is not migrated.

#### Features

- Server-side validation of `required`, `maxlength`/`minlength`, `min`/`max`, `pattern`, `type=email`/`date` and
  select/radio options, derived from the project's write forms (several forms: the loosest declaration wins),
  with errors returned via `?error=` (`{_sys.query.error}`) or JSON 400/409 (#53).
- Typed form values, so `_sort`, `data-t-if` and arithmetic behave the same for seeded and form-saved records (#52).
- Single engine URL: the server serves the client engine at `/bracify.js` (`text/javascript`), and pages load it with
  one `<script src="bracify.js">` in both server and local mode. Studio's scaffold and the CLI build write the
  `bracify.js` copy that local mode needs; `npm run sync:examples` refreshes the examples' copy (#55).

#### Fixes

- `/engine/engine.cjs` is served as `text/javascript` instead of `application/node` (#55).
- Studio pages and scaffolded pages loaded the engine from a path that returned 404 (#55).
- `meta=str&meta.isbn=x` no longer makes the Data API fail with an internal error (#52).
- The README's `<form method="PUT">` example, which browsers send as GET, is corrected (#53).

#### Known limitations

- Fields supplied by a layout whose `<form>` wraps page slots are neither validated nor typed (#101).
- Local mode (`file://`) is still read-only (#56). Planned: `_total` / projection (#54), reverse relations (#57).

### 日本語

#### 互換性のない変更

- 既存の `id` を指定した `/_sys/data/<entity>.json` への `POST` は、レコードを上書きせず拒否します（409、フォームでは
  `?error=`）。上書きは `PUT`（`POST …?_method=PUT`）で行ってください（#53）。
- Data API への書き込みを、プロジェクト内フォームの制約で検証します。ブラウザが送信を止める内容は、サーバーでも拒否されます（#53）。
- フォームの値を型付きで保存します: `number`/`range` は数値、単独のチェックボックスは `true`/`false`、
  チェックボックスのグループと `select multiple` は配列。JSON で送る場合、テキスト項目には文字列が必要です（radio/select/hidden は数値も可）（#52）。
  既存の文字列データは移行しません。

#### 機能

- `required`、`maxlength`/`minlength`、`min`/`max`、`pattern`、`type=email`/`date`、select/radio の選択肢を、
  プロジェクト内の書き込みフォームから読み取ってサーバー側で検証（複数フォームは最も緩い指定を採用）。
  エラーは `?error=`（`{_sys.query.error}`）または JSON の 400/409 で返します（#53）。
- フォーム値の型付けにより、シードとフォーム保存のレコードで `_sort`・`data-t-if`・四則演算の結果が一致（#52）。
- エンジン読み込みの一本化: サーバーが `/bracify.js`（`text/javascript`）でクライアントエンジンを配信し、
  ページはサーバー・ローカル両モードで `<script src="bracify.js">` 1 本で読み込めます。ローカルモードに必要な
  `bracify.js` のコピーは Studio の雛形生成と CLI ビルドが作成し、examples のコピーは `npm run sync:examples` で更新します（#55）。

#### 修正

- `/engine/engine.cjs` を `application/node` ではなく `text/javascript` で配信（#55）。
- Studio の画面と雛形のページが、404 になるパスからエンジンを読み込んでいた問題（#55）。
- `meta=str&meta.isbn=x` で Data API が内部エラーになっていた問題（#52）。
- ブラウザが GET として送ってしまう README の `<form method="PUT">` の例を修正（#53）。

#### 既知の制限

- レイアウトの `<form>` がページのスロットを包む構成では、ページ側のフィールドは検証も型付けもされません（#101）。
- ローカルモード（`file://`）は引き続き読み取り専用（#56）。予定: `_total` と項目の射影（#54）、逆方向のリレーション（#57）。

## [0.1.0] - 2026-10-27

First tagged release. / 最初のタグ付きリリースです。

### English

#### Features

- HTML-attribute templating shared by SSR and CSR: `data-t-include` (snippet and layout modes), `data-t-source`,
  universal `{placeholders}` in text and attributes, `data-t-list`, `data-t-if` (comparison and AND/OR operators),
  `data-t-scope`, form auto-binding, `data-t-redirect`.
- Nested property access, automatic relations (`{article.category.name}` via `category_id`) (#2, #18).
- Arithmetic in placeholders and `data-t-if` operands (#17), comparison/logical operators in `data-t-if` (#16).
- Pipes with chaining: `date`, `number`, `currency`, `uppercase`, `lowercase`, `truncate`, `default`, `ternary`, `json` (#10).
- Data API on `/_sys/data/{entity}.json`: filters with operators and `*` wildcard, `_limit` / `_offset` / `_sort` / `_order`,
  form postback (POST / PUT / DELETE via `_method`) with PRG redirects; SQLite by default with routed DB config.
- Markup-driven SPA navigation for both server and `file://` modes (#20).
- Build-free local mode on `file://` via the File System Access API (#15), with folder access reset (#19).
- Bracify Studio: multi-project start/stop (#14), data manager with entity discovery, CRUD and scaffold (#9).
- Reference app "Bracify Books" in `examples/` covering the README features in both modes (#30).

#### Security

- Path traversal and project confinement for static files, SSR and includes, including symlinks/junctions,
  dot directories, percent-encoding and NTFS stream/case aliases (#6, #36, #41, #68, #86, #95).
- Auto-escaping, attribute-injection and double-evaluation protection (#3, #4, #5, #37).
- Allow-list URL sanitization for URL-bearing attributes (#31).
- Underscore guard for `_sys` / `_parts` (#7); Origin check on every `/_sys` write and no wildcard CORS (#33).
- Prototype pollution in the Data API (#32); unfiltered DELETE refused (#35); bounded include recursion (#34).
- No stack traces or internal errors in responses (#44); same-origin `data-t-redirect` targets only (#45).
- Query values encoded in `data-t-source` hrefs so they cannot inject filters (#85).

#### Fixes

- SSR/CSR parity for URL parameters, `key={?}` auto-bind, empty `id` filters, missing fields and `<select>` options
  (#38, #39, #43, #47, #49).
- SPA history and head handling: Back to the initial page, link interception, navigation races, `<meta>` dedup
  (#40, #46, #87, #89); partial scripts on the initial CSR load (#48).
- Seed JSON imported once per entity (#42); dynamic includes kept out of the SSR template cache (#67).
- CLI build fixed and its output hydrates correctly (#50, #88).

#### Maintenance

- README aligned with the implementation in all six languages (#51).
- Removed the unused `cors` dependency, the broken GUI debug panel and the legacy `/_sys/api/data/*` routes (#69).

#### Known limitations

- Local mode (`file://`) is read-only: forms are saved in server mode only (#56).
- Local mode filters are exact-match only (no operators or `*`).
- Pages load the client engine with two `<script>` tags (server and local paths); a single engine URL is planned (#55).
- Planned enhancements: typed form values (#52), server-side validation (#53), `_total` / projection (#54),
  reverse relations (#57).

### 日本語

#### 機能

- SSR と CSR で共通の HTML 属性テンプレート: `data-t-include`（スニペット／レイアウト）、`data-t-source`、
  テキスト・属性の `{プレースホルダー}`、`data-t-list`、`data-t-if`（比較・AND/OR）、`data-t-scope`、
  フォームの自動バインド、`data-t-redirect`。
- ネストしたプロパティの参照、自動リレーション（`category_id` から `{article.category.name}`）（#2, #18）。
- プレースホルダーと `data-t-if` の値での四則演算（#17）、`data-t-if` の比較・論理演算（#16）。
- パイプとその連結: `date`、`number`、`currency`、`uppercase`、`lowercase`、`truncate`、`default`、`ternary`、`json`（#10）。
- `/_sys/data/{entity}.json` の Data API: 演算子・`*` ワイルドカードによる絞り込み、`_limit` / `_offset` / `_sort` / `_order`、
  フォームのポストバック（POST / PUT / `_method` による DELETE）と PRG リダイレクト。既定は SQLite、DB の振り分け設定に対応。
- サーバーモードと `file://` モードの両方で、マークアップだけの SPA 遷移（#20）。
- File System Access API による `file://` のビルド不要なローカルモード（#15）と、フォルダアクセスのリセット（#19）。
- Bracify Studio: 複数プロジェクトの起動・停止（#14）、エンティティ検出・CRUD・雛形生成ができるデータマネージャー（#9）。
- README の機能を両モードで網羅したサンプルアプリ「Bracify Books」（`examples/`、#30）。

#### セキュリティ

- 静的ファイル・SSR・include をプロジェクト内に限定（シンボリックリンク／ジャンクション、dot ディレクトリ、
  パーセントエンコード、NTFS ストリーム・大文字小文字の別名を含む）（#6, #36, #41, #68, #86, #95）。
- 自動エスケープ、属性インジェクション・二重評価の防止（#3, #4, #5, #37）。
- URL を持つ属性の許可リスト方式のサニタイズ（#31）。
- `_sys` / `_parts` のアンダースコア・ガード（#7）、`/_sys` へのすべての書き込みで Origin を確認し、ワイルドカード CORS を廃止（#33）。
- Data API の Prototype Pollution 対策（#32）、条件なし DELETE の拒否（#35）、include の再帰に上限（#34）。
- 応答にスタックトレースや内部エラーを出さない（#44）、`data-t-redirect` は同一オリジンのみ（#45）。
- `data-t-source` の href に埋め込むクエリ値を URL エンコードし、フィルタを注入できないようにした（#85）。

#### 修正

- URL パラメータ、`key={?}` 自動バインド、空の `id` フィルタ、項目の欠落、`<select>` の選択状態で SSR と CSR の結果を一致（#38, #39, #43, #47, #49）。
- SPA の履歴と head の扱い: 初期ページへの「戻る」、リンクの横取り、遷移の競合、`<meta>` の重複（#40, #46, #87, #89）。
  CSR 初回ロードで partial 内のスクリプトを実行（#48）。
- シード JSON はエンティティごとに 1 回だけ取り込む（#42）。動的 include を SSR テンプレートキャッシュに含めない（#67）。
- CLI ビルドを修正し、その出力がクライアントエンジンと正しく連携するようにした（#50, #88）。

#### メンテナンス

- 6 言語の README を実装に合わせて更新（#51）。
- 使われていない `cors` 依存、動作しない GUI デバッグパネル、旧 `/_sys/api/data/*` ルートを削除（#69）。

#### 既知の制限

- ローカルモード（`file://`）は読み取り専用で、フォームの保存はサーバーモードのみ（#56）。
- ローカルモードの絞り込みは完全一致のみ（演算子や `*` は使えません）。
- ページはクライアントエンジンを 2 本の `<script>`（サーバー用とローカル用のパス）で読み込みます。単一 URL 化を予定（#55）。
- 予定しているエンハンス: フォーム値の型付け（#52）、サーバー側の入力検証（#53）、`_total` と項目の射影（#54）、
  逆方向のリレーション（#57）。

[0.2.0]: https://github.com/tri-comma/Bracify/releases/tag/v0.2.0
[0.1.0]: https://github.com/tri-comma/Bracify/releases/tag/v0.1.0

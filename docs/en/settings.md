# Settings

[← Documentation](./README.md) | Language: [日本語](../ja/settings.md) | **English**

The settings a Bracify user can change. Under principle 3 of the [concept](./concept.md), every setting the user decides is made in Studio's screens and is saved and published together with the project. Environment variables are a way for engineers to override.

**A feature that adds a setting must add a row to this page.** Settings without a row are not added.

## Where settings are stored and how they are read

- **Screen**: open a project in Studio and press "Settings" to open that project's settings screen (`studio/settings.html?project=<id>`). Enter values and press "Save". Saving a field empty puts that setting back to its default.
- **Storage**: the project's `_sys/settings.json`. `_sys` cannot be read directly from outside (403), so settings are never exposed. It is a separate file from the data (`_sys/data.db`), so the publishing mechanism (#105) can send the settings to the server without overwriting the data.
- **Reading**: when the file changes, the server uses the new values from the next request. No restart is needed.
- **Priority**: environment variable (an engineer's override) -> settings file -> default. When an environment variable is set, the settings screen says so, and the value saved on the screen is not used.
- **Invalid values**: if the file is broken or a value is out of range, that setting falls back to its default and the server logs a warning. Defaults are the safe choice. An invalid environment variable value (for example `BRACIFY_MAX_LIMIT=500abc`, which is not a whole number of 0 or more) is not used either: the settings file, or else the default, applies, and the server logs a warning.
- **Secrets**: secret values such as passwords are stored as a hash; the original value is never kept in the file, and the settings screen never shows it ([admin password](./auth.md#setting-the-admin-password)). The mail password is the exception: it has to be given to the mail server as it is, so it cannot be hashed. It is stored in `_sys/secrets.json`, apart from `_sys/settings.json`, never shown on the settings screen and kept out of Git ([how the password is stored](./notify.md#how-the-password-is-stored)).
- **Local mode**: only the site's time zone (`timeZone`) is used, when local mode is opened with a project folder. The other settings are server (SSR) only and are not used in local mode.

The file format (for reference; with the settings screen you never need to edit it by hand):

```json
{
  "version": 1,
  "maxLimit": 500
}
```

When the settings screen saves, it keeps entries Bracify does not know.

## Settings the user decides

| Setting | Studio screen | Default | Override environment variable | Status |
|---|---|---|---|---|
| Preview server port | Port field on the project screen | First free port from 3000 | None (second argument of `engine/start.cjs`) | Implemented |
| The site's time zone ([`date` pipe](./pipes.md#date), [`_sys.today`](./system-variables.md#the-current-date-and-time), [date conditions](./data-api.md#date-conditions)) | "Time zone" on the settings screen (`timeZone`; choose a name such as `Asia/Tokyo` from the list) | When you register the project in Studio and when you publish, the time zone of the computer running Studio is saved automatically if none is saved yet. While none is saved, the time zone of the server (of the browser in local mode) | None | Implemented |
| Cap on `_limit` ([system variables](./system-variables.md)) | "Max `_limit`" on the settings screen (`maxLimit`; `0` removes the cap) | 1000 (fetches without `_limit` are not capped) | `BRACIFY_MAX_LIMIT` (`0` removes the cap) | Implemented |
| Publish target (server address, port, user name, domain) | The Publish screen ([Publishing from Studio](./deployment.md#publishing-from-studio)) | None | None | Implemented (stored in Studio's own data, not in the project; passwords are not stored) |
| Static site export folder ([exporting a static site from Studio](./deployment.md#exporting-a-static-site-from-studio)) | "Folder" on the Export screen (or pick it with "Choose...") | None | None | Implemented (stored in Studio's own data, not in the project) |
| Admin password ([admin login](./auth.md)) | "Admin password" on the settings screen (stored as a hash in `adminPasswordHash`; saving it empty keeps the current value, "Remove the admin password" removes it; 8 to 1024 characters) | None (in production mode, protected writes are refused and nobody can log in) | `BRACIFY_ADMIN_PASSWORD` (8 to 1024 characters) | Implemented |
| Limits on sends to forms anyone can send ([spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection)) | "Public sends per minute" and "Public sends per day" on the settings screen (`publicPerMinute`, `publicPerDay`; whole numbers from 1 to 100000) | 5 a minute and 100 a day (per client) | None | Implemented |
| Member registration ([members](./members.md)) | "Member registration" on the "Members" screen (`members`; Off: not saved, Only people the administrator adds: `closed`, Anyone can register: `open`) | Off (nobody can log in as a member) | None | Implemented |
| Record cap for public creates, and for members who register ([spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection)) | "Public record cap" on the settings screen (`publicMaxRecords`; a whole number from 1 to 10000000) | 10000 (per entity; members are counted on their own) | None | Implemented |
| Account that sends mail ([inbox and notifications](./notify.md#email-notification-and-auto-reply-optional)) | "Email" on the settings screen: "Mail service" (`mailService`: `gmail`, `icloud` or `other`), "SMTP server", "Port" and "Encryption" (`smtpHost`, `smtpPort`, `smtpSecurity`: `ssl` or `starttls`; used only with `other`), "User name" (`smtpUser`; empty means no mail) and "Password" (`smtpPassword` in `_sys/secrets.json`; saving it empty keeps the current one, "Remove the mail password" removes it) | None (no mail is sent) | None | Implemented |
| Notification recipient and sender ([inbox and notifications](./notify.md#notifying-you)) | "Notify to" and "From" on the settings screen (`notifyTo`, `mailFrom`; one email address each) | The user name | None | Implemented |
| Auto-reply subject and text ([inbox and notifications](./notify.md#auto-reply-to-the-sender-data-t-autoreply)) | "Auto-reply subject" and "Auto-reply text" on the settings screen (`autoreplySubject`: up to 200 characters, no line breaks; `autoreplyText`: up to 5000 characters) | A default text in the form page's language | None | Implemented |
| How often external feeds are fetched again ([external feeds](./attributes.md#external-feeds-rss--atom)) | "Feed cache (minutes)" on the settings screen (`feedCacheMinutes`; a whole number from 1 to 1440) | 30 | None | Implemented |
| Maximum size of an uploaded file ([file uploads](./files.md#validation)) | "Max upload size (MB)" on the settings screen (`uploadMaxMB`; a whole number from 1 to 100, per file) | 5 | None | Implemented |

## Settings of Studio itself

Settings for the whole of Studio on this computer, not for a project. They are stored in `.bracify/studio/data.db` in your home folder. They are never written to a project folder and are not part of a publish or an export.

| Setting | Studio screen | Default | Override environment variable | Status |
|---|---|---|---|---|
| Studio's display language ([display language](./studio.md#display-language)) | "Language / 言語" in the menu at the top of every screen (same as this computer, 日本語, English) | The language of the computer; English when that is neither Japanese nor English | None | Implemented |

## Runtime settings (users never touch them)

Values Bracify decides automatically when it sets up a server. Users do not need to set them.

| Setting | Decided by | Status |
|---|---|---|
| Signing key for the login state | Created by the server the first time it is needed, and stored as `session.key` in the data folder ([admin login](./auth.md#logging-in-and-out)). Not sent to the server when publishing | Implemented |
| Public server port, data location, listen address, reverse proxy handling | Studio's publishing ([Publishing from Studio](./deployment.md#publishing-from-studio)), at setup time. Passed to the server as the environment variables `PORT`, `BRACIFY_DATA_DIR`, `BRACIFY_HOST` and `BRACIFY_TRUST_PROXY` (see [Starting server mode](./deployment.md#starting-server-mode)) | Implemented |

## Advanced settings

Settings covered by "Features for engineers" in the [concept](./concept.md). Every main feature works without them.

| Setting | How to set | Status |
|---|---|---|
| External database connection | Write directly to the `config` table in `_sys/data.db` ([database settings](./database.md)). There is no Studio screen. Connection options may contain `${ENV_VAR_NAME}`. It is not moved to `_sys/settings.json`, because connecting needs the original password, which cannot be hashed | Implemented |
| Webhook ([inbox and notifications](./notify.md#webhook-advanced)) | Write an `http://` or `https://` URL in `webhookUrl` in `_sys/settings.json`, or in the environment variable `BRACIFY_WEBHOOK_URL` (which wins). There is no Studio screen, and saving the settings screen keeps `webhookUrl` | Implemented |
| Allowing code ([write hooks and custom data sources](./hooks.md#allowing-code)) | "Allow" and "Revoke" on the "Code" screen of Studio (shown only for projects that have code). Stored not in the project but in Studio's own data (`.bracify/studio/data.db`), as a hash of the content for each project. Not allowed by default. For a server you start yourself, the argument `--allow-code`. There is no environment variable | Implemented |

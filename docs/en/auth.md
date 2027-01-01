# Admin login and write protection

[← Documentation](./README.md) | Language: [日本語](../ja/auth.md) | **English**

This limits data writes and admin pages of a published site to the administrator. For letting visitors register and log in, see [Members](./members.md). It works with HTML and the Studio screens only.

## Default behaviour

- **In production mode, only the administrator can write.** In production mode ([Starting server mode](./deployment.md#starting-server-mode); a site published from Studio also runs in production mode), Data API writes (`POST` / `PUT` / `DELETE`) are refused unless you are logged in as the administrator. Forms that anyone may send, such as a contact form, are opened with [`data-t-access="public"`](#forms-anyone-can-send-data-t-accesspublic).
- **To open something to members only**: with [members](./members.md) you can make member-only forms and pages, and forms with which people [change, delete and see only their own records](./members.md#change-delete-and-see-only-your-own-records).
- **When no admin password is set**, every protected write is refused and nobody can log in as the administrator. A warning is logged when the server starts.
- **Development mode (`--dev`, the Studio preview)** does not enforce the protection. A warning is logged for each write that production mode would refuse. Page protection (`bracify-access`) is not enforced either. Logging in and out work as in production, so you can check the login screen and `{_sys.user.role}` in the preview.
- **Local mode (`file://`) and the static build** have no server, so there is no login and no protection. A static build cannot write. Local mode [saves forms to the files on your computer](./local-mode.md#saving-forms) without a login, those for the administrator included.

> **Breaking change**: in earlier versions anyone could write in production mode. From this version, add `data-t-access="public"` to the forms that anyone may send. Other writes (editing and deleting from admin pages, for example) need an admin password to be set and a login.

## Setting the admin password

Open the project in Studio, enter the password under "Admin password" on "Settings", and press "Save" ([Settings](./settings.md)).

- The password is stored in `_sys/settings.json` as a hash (scrypt); the original value is not stored. The settings screen only shows whether a password is set.
- Saving with the field empty keeps the current password. To remove it, tick "Remove the admin password" and save.
- Use 8 to 1024 characters (other lengths cannot be saved).
- Changing or removing the password logs out every administrator who is logged in.
- When you publish from Studio, it is sent to the server with the settings file.
- The environment variable `BRACIFY_ADMIN_PASSWORD` takes precedence when set (an override for engineers). A value shorter than 8 or longer than 1024 characters is not used, and a warning is logged.

## Logging in and out

The login screen and the logout button are ordinary forms.

```html
<!-- login.html -->
<form method="POST" action="/_sys/auth/login" data-t-redirect="/admin/index.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <input type="hidden" name="next" value="{_sys.query.next}">
  <input type="password" name="password" required>
  <button type="submit">Log in</button>
</form>

<!-- Log out -->
<form method="POST" action="/_sys/auth/logout" data-t-redirect="/">
  <button type="submit">Log out</button>
</form>
```

- **`POST /_sys/auth/login`**: the administrator's login. Once you use [members](./members.md#login-loginhtml), a form with an `email` field is the member login (while members are off, `email` is ignored). When `password` is correct, it logs in and redirects (303) to the first of:
  1. `next`, the page you came from when a protected page sent you to the login screen (sent with the hidden field in the example above);
  2. `data-t-redirect`;
  3. `/`.

  Only paths inside this site (starting with `/`) are used; values that point to another site are ignored. When the password is wrong, it goes back to the form page with `?error=` (`?next=` is kept).
- **`POST /_sys/auth/logout`**: logs out (the administrator and members alike) and redirects to `data-t-redirect`, or to `/` when there is none.
- **Attempt limit**: after 10 failures from the same client within 15 minutes, logins from that client are refused for 15 minutes.
- **Login state**: kept for 7 days in a signed cookie (`HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS).
  - The server creates the signing key itself and stores it as `session.key` in the data folder (`_sys`, or `BRACIFY_DATA_DIR`).
  - You never need to handle it: `_sys` cannot be read from outside, and the key is not sent to the server when publishing.
  - When it creates the key, the server also creates a `.gitignore` excluding `session.key`, `protection.json` (the [spam protection](#checking-refused-sends) record), `secrets.json` (the [mail password](./notify.md#how-the-password-is-stored)) and more in the same folder, if there is none, so the key is not committed when the project is kept in Git ([what stays out of Git](./project-structure.md#what-stays-out-of-git)).
- **What logging out covers**: logging out removes the cookie in that browser. To end the logins in every other browser and device too, change the admin password.

## Forms anyone can send (`data-t-access="public"`)

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public">
  ...
</form>
```

- When an HTML file in the project has a write form with `data-t-access="public"`, writes of the same kind to that entity are accepted without a login.
  - The kinds are create (`POST`), update (`?_method=PUT`) and delete (`?_method=DELETE`).
  - For example, opening only a create form keeps updates and deletes admin-only.
- Forms are read the same way as the forms used for [server-side validation](./data-api.md#server-side-validation), including `data-t-include` parts and layouts.
- Opened writes are still validated against the constraints derived from the forms.
- `data-t-access="user"` opens creating (`POST`) to members only ([member-only forms](./members.md#member-only-forms)). `data-t-access="owner"` opens updates and deletes only to the member who created the record ([change, delete and see only your own records](./members.md#change-delete-and-see-only-your-own-records)). For data with `owner` or `data-t-read`, updates and deletes with `public` are not opened. Values other than `public`, `user` and `owner` open nothing, and the server's log and "[Check](./studio.md#check)" in Studio tell you.
- Opened writes get [spam protection](#protecting-forms-anyone-can-send-spam-protection) automatically.

## Protecting forms anyone can send (spam protection)

Writes opened with `public`, `user` or `owner` in `data-t-access` (sends by someone not logged in as the administrator), and [member registration](./members.md#safety-mechanisms), get the protections below automatically. Nothing needs to be declared, and no external service is used. They do not apply to writes by a logged-in administrator. They work the same in development mode (the Studio preview), so you can see them in action there.

| Protection | What it does | Response when it refuses |
|---|---|---|
| Rate limit | Limits writes from the same client (IP address) per minute and per day (defaults: 5 a minute, 100 a day; see [Settings](./settings.md)) | Nothing is saved. A form gets `?error=` ("Too many submissions. Please wait a while and try again."), anything else gets 429 |
| Honeypot | SSR adds an input hidden from people (`data-t-hp`) to public forms. A value in it marks the send as a bot | Nothing is saved, and the redirect is the same as on success (so bots do not notice) |
| Time before sending | SSR adds a signed value with the time the page was shown (`data-t-ts`) to public forms. Sends within 2 seconds of showing the page, and sends more than 24 hours later, are refused | Nothing is saved. A form gets `?error=` (within 2 seconds: "Please send the form again."; missing, invalid or older than 24 hours: "Please reload the page and send the form again."), anything else gets 400 |
| Record cap | Public creates (`POST`) are refused once the entity has reached the cap (default 10,000 records) | Nothing is saved. A form gets `?error=` ("This form is not accepting submissions right now."), anything else gets 429 |
| Body size | A public write's body is at most 32 KB with at most 100 fields (fixed; files sent with it are not counted and fall under the [file upload](./files.md#validation) limit) | 413 / `?error=` |

- Behind a reverse proxy, the client address follows [`BRACIFY_TRUST_PROXY`](./deployment.md#starting-server-mode) (set automatically on sites published from Studio). People who share one IP address, such as at a company or school, share the rate limit.
- The rate-limit state is kept in memory and is lost when the server restarts.
- The refusal messages follow the `<html lang>` of the form's page (Japanese or English), and the visitor goes back to the form's page with the input kept ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).
- The time value is signed with the same key as the login state (`session.key`). A form shown again after an input error, or a reloaded page, gets a new value.
- Sends from your own JavaScript, or forms that do not go through SSR, have no `data-t-ts` and are refused.

### Checking refused sends

The server records the number of refused sends (per reason) and the entities above 80% of the cap in `protection.json` in the data folder. Bracify writes this file; you do not need to edit it. It is not sent to the server when you publish, and a `.gitignore` excluding it is created in the same folder if there is none.

- **Preview**: the "Protection" part of the Studio project screen shows today's and the total refused sends, and the entities near the cap.
- **Published site**: each time you publish or update, Studio reads the server's record and shows it on the Publish screen.

## Protecting pages (`<meta name="bracify-access">`)

```html
<head>
  <meta name="bracify-access" content="admin">
</head>
```

- The page is shown only to a logged-in administrator. Anyone else is redirected to `/login.html?next=<the page>`. It also works when written in a layout or a part (`data-t-include`).
- When the project has no `login.html`, Bracify shows a simple login screen of its own (the member form for member-only pages, the administrator's form otherwise).
- Data API `GET` was already closed to outside requests (403). Data is therefore protected for reading by protecting the pages that show it. You can also limit who sees a kind of data to the member who created each record, or to the administrator ([`data-t-read`](./members.md#rules-for-what-can-be-seen-data-t-read)).
- With `content="user"`, the administrator and members can see the page ([member-only pages](./members.md#member-only-pages)). With two `<meta>`, or values listed as in `user, admin`, the stronger one (`admin`) applies. Values with neither `admin` nor `user` do not protect (the server's log and "[Check](./studio.md#check)" in Studio tell you).
- Only HTML pages are protected. Images, CSS and other files are not.
- The values of [password fields](./data-api.md#password-fields) are handed only to pages with `content="admin"` (not to member-only pages; in development mode too).
- On a page with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required) too, the login is checked before whether there is data. Write the `<meta>` in the page or a layout. If it is only inside a part chosen by data (`data-t-include="{...}"`), the difference in the answers can tell people who are not logged in whether the data exists.

### The list and edit pages Studio makes

"Scaffold" in Studio puts this `<meta>` from the start on pages that show what was sent through a form anyone may send or a member-only form (one with an email field or `data-t-notify`) ([scaffold](./studio.md#2-screens-and-features)).

- In the preview they open without logging in. On a published site, set the [admin password](#setting-the-admin-password) and log in to open them. They are not part of a [static export](./deployment.md#what-does-not-work-on-a-static-host).
- **To remove it**: when the content may be seen by everyone, delete the line `<meta name="bracify-access" content="admin">` in the `<head>` of `index.html`. Anyone can then see the records of that entity (fields that are not in the list can be read in the page source too). "Edit" and "Delete" stay for the administrator only. We recommend keeping the line in `edit.html` (only the administrator edits).
- If there are password fields, their values are handed to the two pages with this `<meta>` too. The input in `edit.html` shows the value, and saving it empty removes the password. For data sent through a form with `data-t-notify` they are not handed over: the input is empty, and saving it empty keeps the password ([password fields](./data-api.md#password-fields)).
- Pages that already exist are not changed. To protect them, write the `<meta>` above in their `<head>`.

## Using the login state (`{_sys.user.role}`)

When you are logged in as the administrator, `{_sys.user.role}` is `admin`. It is empty when you are not logged in. For a logged-in [member](./members.md#using-who-is-logged-in-_sysuser) it is `user`, so write `=admin` for things only the administrator should see.

```html
<a data-t-if="_sys.user.role=admin" href="/admin/index.html">Admin</a>
```

## Safety mechanisms

- Write protection works together with the existing [cross-origin protection](./security.md), which refuses sends whose `Origin` differs from `Host`. The cookie is `SameSite=Lax`, so form submissions from other sites do not carry the login.
- Passwords are compared in a way that does not reveal anything through timing.
- A refused write sent from a form goes back to its page with `?error=`. Any other refused write (JSON, for example) gets a 401.

# Members (registration, login and member-only pages)

[← Documentation](./README.md) | Language: [日本語](../ja/members.md) | **English**

This lets the visitors of your site register and log in. You make it with HTML forms and the Studio screens only.

| | Administrator | Member |
|---|---|---|
| Number | One password ([admin login](./auth.md)) | Each person, with an email address and a password |
| Pages they can see | All | Pages open to everyone, and [member-only pages](#member-only-pages) |
| What they can write | Everything | New records (`POST`) through [member-only forms](#member-only-forms), and forms anyone can send |
| What they can change about themselves | — | Name and password |

Members cannot update or delete saved data (except through forms declared as open to everyone).

## Getting started

1. Open the project in Studio and press "Members".
2. Choose "Member registration" and press "Save".
   - **Off** (the initial state): nobody can log in as a member.
   - **Only people the administrator adds**: the registration form is not accepted.
   - **Anyone can register**: anyone can become a member through the registration form.

   With anything but "Off", **a login form with an `email` field is for members**. If your administrator's login form has an `email` field, remove it (the password alone is enough to log in).
3. Put the HTML of "[Making the pages](#making-the-pages)" below into the project.
4. Press "Start preview", and try registering and logging in.
5. Set the [admin password](./auth.md#setting-the-admin-password), then publish. You use it to manage the members of the published site. If you turn members on without setting it, the "Members" screen shows a warning.

When you change "Member registration", publish again to apply it to the published site. When you go back to "Off", every member is treated as not logged in. The members are kept, and when you turn it on again, logins that have not expired work again too.

## Making the pages

### Registration (`register.html`)

```html
<form method="POST" action="/_sys/auth/register" data-t-redirect="/member.html">
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <label>Email address <input type="email" name="email" required autocomplete="email"></label>
  <label>Name <input name="name" required maxlength="50" autocomplete="name"></label>
  <label>Password (8 characters or more) <input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
  <label>Password (again) <input type="password" name="password_confirm" required autocomplete="new-password"></label>
  <button>Register</button>
</form>
```

After registering, the visitor is logged in and moves on.

### Login (`login.html`)

```html
<p data-t-if="_sys.query.error">{_sys.query.error}</p>

<form method="POST" action="/_sys/auth/login" data-t-redirect="/member.html">
  <input type="hidden" name="next" value="{_sys.query.next}">
  <label>Email address <input type="email" name="email" required autocomplete="username"></label>
  <label>Password <input type="password" name="password" required autocomplete="current-password"></label>
  <button>Log in</button>
</form>
```

- **With an `email` field it is a member login, without one it is the administrator's.** You can put this form next to the [administrator's login form](./auth.md#logging-in-and-out) in one `login.html`. With "Off", the `email` field is ignored and every form is the administrator's login.
- Where it goes next (`next`, then `data-t-redirect`, then `/`; only inside this site) is decided as for the administrator's login.
- When there is no `login.html`, Bracify shows a simple login screen of its own: the member form when the visitor comes from a member-only page (the administrator's form with "Off"), and the administrator's form when they come from an administrator-only page.
- Even when only the member form is shown, the administrator can log in at [`/_sys/members`](#members-of-the-published-site-_sysmembers).

### Logging out, and showing things only while logged in

This can go on any page, for example in the layout.

```html
<div data-t-if="_sys.user.role=user">
  {_sys.user.name} <a href="/account.html">Account</a>
  <form method="POST" action="/_sys/auth/logout" data-t-redirect="/">
    <button>Log out</button>
  </form>
</div>
<a data-t-if="!_sys.user.role" href="/login.html">Log in</a>
```

The logout form is the same for the administrator and members.

### Changing the name and the password (`account.html`)

```html
<head>
  <meta name="bracify-access" content="user">
</head>
...
<p data-t-if="_sys.query.error">{_sys.query.error}</p>
<div data-t-if="!_sys.query.error">
  <p data-t-if="_sys.query.saved">Changed.</p>
</div>

<form method="POST" action="/_sys/auth/account" data-t-redirect="/account.html?saved=1">
  <label>Name <input name="name" value="{_sys.user.name}" required maxlength="50"></label>
  <button>Change the name</button>
</form>

<form method="POST" action="/_sys/auth/password" data-t-redirect="/account.html?saved=1">
  <label>Current password <input type="password" name="current_password" required autocomplete="current-password"></label>
  <label>New password (8 characters or more) <input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
  <label>New password (again) <input type="password" name="password_confirm" required autocomplete="new-password"></label>
  <button>Change the password</button>
</form>
```

- Changing the password logs the member out in every other browser and device. The browser that changed it stays logged in.
- Members cannot change their own email address.

### Fields of the forms and their rules

| Sent to (always `method="POST"`) | Fields |
|---|---|
| `/_sys/auth/register` | `email`, `name`, `password`, `password_confirm` (optional) |
| `/_sys/auth/login` | `email`, `password`, `next` (optional) |
| `/_sys/auth/logout` | None |
| `/_sys/auth/account` | `name` |
| `/_sys/auth/password` | `current_password`, `password`, `password_confirm` (optional) |

- **`email`**: up to 254 characters. It is saved and compared after removing spaces before and after, turning full-width letters, digits and symbols into half-width ones, and turning capitals into small letters. After that, the characters that can be used are half-width letters, digits and `. ! # $ % & ' * + / = ? ^ _ ~ -` before the `@`, and half-width letters, digits, `.` and `-` after it (a domain in another script works only when the browser sends it in the form that starts with `xn--`).
- **`name`**: 1 to 50 characters. Spaces before and after are removed. Line breaks and other control characters, invisible characters that change the direction of text, and characters without width (and the few emoji that use them) cannot be used. Two members may have the same name.
- **`password`**: 8 to 1024 characters, used exactly as typed (a space is a character too).
- **`password_confirm`**: checked against `password` only when the form has it.
- **Other fields are ignored.** Sending `role` or `id` makes nobody the administrator or another member. To collect a phone number and the like, save it as separate data with a [member-only form](#member-only-forms).
- When a rule is not met, the visitor goes back to the form's page with `?error=`. In registration and login, the email address and name keep what was typed, and the password is empty (on the login page that Bracify provides, both are empty).
- The next page is `data-t-redirect`, or `/` when there is none.
- The [confirmation page](./data-api.md#confirmation-page) (`data-t-confirm`) cannot be used.

## Member-only pages

```html
<head>
  <meta name="bracify-access" content="user">
</head>
```

- The page is shown only to someone logged in as a member or the administrator. Anyone else goes to `/login.html?next=<the page>`, and comes back after logging in.
- Where to write it and the details are as for administrator-only pages ([protecting pages](./auth.md)). When there are two `<meta>` (in a layout and the page, or in a part chosen by data), the stronger one (`admin`) applies. The same goes for values listed in one, such as `content="user, admin"`.
- A member who opens an administrator-only page goes to the login page too.
- With "Member registration" at "Off" the page stays protected, and only the administrator can see it.
- Do not put it in `register.html`, or in [`404.html` and `500.html`](./project-structure.md#error-pages-404html-and-500html). In a layout it applies to every page that uses the layout (only the `login.html` at the top of the project is never protected).
- **Every member can see the data the page loads.** With "Anyone can register", that means anyone who registers. Fields hidden with `data-t-if` can be read in the page source too.

## Member-only forms

```html
<form method="POST" action="/_sys/data/reservations.json" data-t-access="user" data-t-redirect="/thanks.html">
  <label>Date <input type="date" name="date" required></label>
  <button>Reserve</button>
</form>
```

- Members can send a form with `data-t-access="user"`. It opens new records (`POST`) only. On an update (`_method=PUT`) or delete (`_method=DELETE`) form it opens nothing, and the form stays for the administrator (the server's log and "Check" in Studio tell you).
- When the same data also has a create form with `data-t-access="public"`, anyone can send.
- [Spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection), input checks, the [confirmation page](./data-api.md#confirmation-page) and [notifications](./notify.md) work as for forms anyone can send.
- Only the administrator can see files sent with it (not even the member who sent them; [who can see files](./files.md#serving-files-and-who-can-see-them)).
- The input on the confirmation page, and the input kept after an error, are shown only while the member who sent them is logged in. Saving from the confirmation page needs the same member's login too. The same goes for what a logged-in member sends with a form anyone can send.
- **Who sent it is not recorded automatically.** You can write `<input type="hidden" name="member" value="{_sys.user.id}">`, but the sender can change it, so it is no reliable record (owners of records are [#113](https://github.com/tri-comma/Bracify/issues/113)).

## Using who is logged in (`{_sys.user}`)

| Write | Member | Administrator | Not logged in |
|---|---|---|---|
| `{_sys.user.role}` | `user` | `admin` | Empty |
| `{_sys.user.id}` | The member's ID | Empty | Empty |
| `{_sys.user.name}` | Name | Empty | Empty |
| `{_sys.user.email}` | Email address | Empty | Empty |

- The ID is an unguessable text decided at registration. It never changes, and is not used again after the member is deleted.
- These four are all there is. They exist on the server (SSR) only, and data that was sent or the URL cannot replace them.
- **Write `data-t-if="_sys.user.role=admin"` for things only the administrator should see.** `data-t-if="_sys.user.role"` shows them to members too. Check your existing pages when you start using members.
- `data-t-if` only changes what is shown. For data that must not be seen, protect the whole page.

## Managing members

### Members on this computer (for the preview): "Members" in Studio

You can list, search (part of the email address or name), add, stop and delete members, and reset passwords. It works while the preview server is running, and takes effect at once.

### Members of the published site: `/_sys/members`

Manage the members of the published site on that site. Add `/_sys/members` to the end of its address, open it, and log in with the admin password. You can do the same as in "Members" of Studio ("Member registration" is changed in Studio and published again).

- This page always needs the administrator's login, in development mode too. The administrator's login screen appears whatever is in your `login.html`.
- It does not open when no admin password is set, or when registration is "Off" and there is no member.
- It is in Japanese when the browser's language is Japanese, and in English otherwise.

### What you can do

- **Add**: enter the email address, the name and a first password. No mail is sent. Tell the person the email address and the password, and ask them to change it after logging in.
- **Stop / Allow again**: a stopped member is logged out at once and cannot log in. Nothing is lost.
- **Reset the password**: enter a new password. The member is logged out in every browser.
- **Delete**: removes the member. This cannot be undone. Data the person sent is not deleted; delete it in "Data" or on your administrator pages if needed.

### This computer and the published site are separate

- Members on this computer are never published, not even the first time. Members you made for testing never get into the published site, and an update never removes the members of the published site.
- Add the people who should be members from the start in `/_sys/members`, after publishing.

## When a member forgets the password

Members cannot reset it themselves. They contact you, and the administrator [resets it](#what-you-can-do) and tells them the new password. Before telling, make sure it is really that person. It helps to write how to contact you on the login page.

## Good to know

- **Email addresses are not verified.** No confirmation mail is sent at registration, so:
  - Someone can register with another person's address or one that does not exist. `{_sys.user.email}` is not necessarily that person's address.
  - When someone else registered an address first, its owner cannot register with it. When they contact you, the administrator deletes that member.
  - Someone who registers with a typo may not know which address to log in with. The administrator can find it in the list.
  - If your site needs to know who its members are, use "Only people the administrator adds".
- **People can find out whether an address is registered.** Sending a used address with the registration form says so. The login screen does not tell.
- **Names are free.** Someone can register with a name such as "Administrator".
- **Previews on the same `localhost`**: when you open the previews of two projects in one browser, only the one you logged in to last stays logged in.
- **Static export and local mode**: there is no login, so none of this works. Like administrator-only pages, member-only pages are [not exported](./deployment.md#what-does-not-work-on-a-static-host). Local mode, which opens the files of a folder directly, shows them without protection (only the person who has the files is looking). `{_sys.user}` is empty in both.
- **Data named `users`**: it has nothing to do with members, and works as ordinary data as before.
- **Development mode (the preview)**: registering, logging in and logging out work as in production. Member-only pages and forms can be used without logging in, and a warning is logged (as with the administrator's protection).
- **Not possible yet**: login through external services, two-step verification, more roles or groups, and members leaving or changing their email address themselves (they ask the administrator; making the member again changes the address, but the ID changes too).

## Messages

They are in Japanese when the `<html lang>` of the form's page starts with `ja`, and in English otherwise. Show them with `{_sys.query.error}`. When two or more apply, they are shown joined together.

| When | Japanese | English |
|---|---|---|
| Login: wrong email address or password, not registered, or stopped | メールアドレスかパスワードが違います。 | The email address or the password is wrong. |
| Login, registration or password change: too many failures, or too many sends | 失敗が続いたため、しばらく受け付けません。15 分ほど待ってください。 | Too many failed attempts. Please wait about 15 minutes. |
| Registration is not accepted (also with "Off") | 会員登録は受け付けていません。 | Registration is closed. |
| `email` is not an address | メールアドレスの形式が正しくありません。 | The email address is not valid. |
| `email` is already used | このメールアドレスは登録済みです。 | This email address is already registered. |
| `name` does not follow the rules | 名前は 1〜50 文字で入力してください。 | The name must be 1 to 50 characters. |
| `name` has characters that cannot be used | 名前に使えない文字が入っています。 | The name has characters that cannot be used. |
| `password` has the wrong length | パスワードは 8〜1024 文字で入力してください。 | The password must be 8 to 1024 characters. |
| `password_confirm` is different | 確認用のパスワードが一致しません。 | The two passwords do not match. |
| `current_password` is wrong | 今のパスワードが違います。 | The current password is wrong. |
| Name or password change while not logged in as a member | 会員としてログインしてください。 | Please log in as a member. |
| A member-only form sent without logging in (with "Off", the [message of administrator-only writes](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)) | 送るには、会員としてログインしてください。 | Please log in as a member to send this. |
| The members file cannot be read | 今は会員の機能を使えません。サイトの管理者に連絡してください。 | Members are not available right now. Please contact the administrator of this site. |
| Many logins or registrations at once | 混み合っています。少し待ってから、もう一度送ってください。 | The site is busy. Please wait a moment and try again. |

Registration can also show the [refusal messages](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept) of forms anyone can send (rate limit, time before sending, cap, body size and internal error).

## Safety mechanisms

- **Passwords**: only a hash (scrypt) with a different salt for each member is stored, never the original. Neither the original nor the hash ever appears on a page, in the log, in mail or on the Studio screens. The values of password fields that end up in a URL by mistake, and the words searched on the member screens, are hidden in the log too.
- **Where they are kept**: members and logins are in `members/accounts.db` (in `_sys` or `BRACIFY_DATA_DIR`), apart from the data. So they do not appear in the [Data API](./data-api.md), `data-t-source`, "Data" in Studio, CSV and JSON exports, [backups](./data-transfer.md#what-is-not-in-a-backup) or the static export. A `.gitignore` in the folder keeps them out of Git.
- **Login state**: 7 days, not extended. It survives restarting the server and publishing again. The browser gets only an unguessable text in a cookie (`HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS), new at every login. One member can have up to 20 logins at a time; beyond that the oldest ends.
- **Logging out**: removes that browser's login from the server too. Pages shown while logged in are not kept by browsers or proxies (`private, no-store`), so pressing "Back" after logging out does not show the previous person's page.
- **Administrator and member are not used at the same time**: logging in as one in a browser logs out the other. To try both, use another browser or a private window.
- **Login attempt limit**: after 10 failures from the same client, or 100 failures for the same email address (all clients together), in 15 minutes, logins are refused until 15 minutes have passed (counted apart from the administrator's login). Failures from one client alone never block another person's email address. They are counted in the same way whether or not the address is registered.
  - A browser that has logged in as that member before is counted apart from both, up to 10 in 15 minutes. So even when someone else fails on purpose, the member can still log in from their usual browser. A cookie that marks the browser (1 year) is used for this. The mark alone does not log anyone in.
  - The mark is only for the member who logged in last. Changing or resetting the password makes earlier marks useless (the browser that changed it gets a new one). When marked browsers fail 30 times in all for one member, they are counted like browsers without a mark until 15 minutes have passed.
  - Wrong current passwords (when changing the password) are limited to 10 in 15 minutes per member too.
  - Logins, registrations and password changes, successful ones included, are limited to 60 in 15 minutes from the same client. People who share a connection, such as at a company or school, share this limit.
  - The counts are kept in memory and are gone when the server restarts.
- **Hiding whether an account exists**: a failed login gives the same message whatever the reason, and takes the same time.
- **Spam protection for registration**: the registration form automatically gets the same [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) as forms anyone can send. Its sends are counted together with theirs. The "Public record cap" setting is used for the number of members (members added by the administrator are not limited).
- **From other sites**: logins, registrations, logouts and changes sent from other sites are refused with 403. Another site cannot be the next page.
- **When many come at once**: at most 2 passwords are computed at a time and at most 20 wait, so that the whole site does not stall. From the same client, at most 3 are computed or waiting.
- **When the members file cannot be read**: everyone is treated as not logged in (the protection stays), and the reason is logged. A damaged file is not made anew: registering, logging in and changes are refused, and "Members" and `/_sys/members` show the reason. If you have a [copy](./data-transfer.md#what-is-not-in-a-backup), stop the server and put it back.

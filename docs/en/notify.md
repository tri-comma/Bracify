# Inbox and notifications

[← Documentation index](./README.md) | Language: [日本語](../ja/notify.md) | **English**

Features for receiving what visitors send through forms such as contact, booking and application forms.

- **Inbox** (no external service): check what was sent on a page that you open after logging in as the administrator.
- **Email notification and auto-reply** (optional): enter a mail account on the Studio settings screen, and every send is announced to you by email, with an optional auto-reply to the sender.
- **Webhook** (advanced): what was sent is posted as JSON to a URL you choose.

These are server mode (SSR) features. Local mode (`file://`) saves the form to a file on your computer but sends no notifications ([saving forms](./local-mode.md#saving-forms)).

## Forms that notify (`data-t-notify`)

Add `data-t-notify` to the forms whose sends you want to be told about.

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-redirect="/thanks.html">
  <label for="name">Name</label>
  <input id="name" name="name" required>
  <label for="email">Email</label>
  <input id="email" type="email" name="email" required>
  <label for="body">Message</label>
  <textarea id="body" name="body" required></textarea>
  <button>Send</button>
</form>
```

- Every create (`POST`) to the entity such a form saves to records the time it was received in `received_at` (an ISO 8601 string, server time). A `received_at` sent by the form is overwritten with the server time. `received_at` is the same time as [`_created_at`](./data-api.md#created-and-updated-times), which every create gets.
- Email notifications and the webhook are sent only when a create to that entity is saved. Sends refused by an input error or the spam protection, updates (`PUT`) and deletes send nothing. With a [confirmation page](./data-api.md#confirmation-page), they are sent once, when the confirmation page saves.
- Notifications are sent after saving. A failed notification leaves the save as it is, and the failure is logged on the server (`[Notify]`).
- `data-t-notify` works per entity: when any form writing to an entity has it, every create to that entity notifies.
- For an entity with `data-t-notify`, the values of `type="password"` fields are never handed to pages as data, not even to pages only the administrator can see (the inbox does not show them either; [password fields](./data-api.md#password-fields)). `type="file"` fields ([file uploads](./files.md)) are handed to pages, and can be used in conditions and sorting, only while the administrator is logged in (always in development mode; for data with [`data-t-read="owner"`](./members.md#rules-for-what-can-be-seen-data-t-read), the member who created a record also gets those of their own records, but cannot use them in conditions and sorting), and the inbox shows them as a link with the file name.

## Inbox

The inbox is a page only the administrator can open. On the Studio Data screen, open the entity and press "Create inbox page" to create `<entity>/inbox.html` in the project (an existing file is never overwritten; you get an error instead). The page is plain HTML, so you can change it freely.

- It is protected with `<meta name="bracify-access" content="admin">` ("Protecting pages" in [admin login](./auth.md)). In production mode it opens only after logging in as the administrator.
- It lists the sends newest first (`received_at` descending), 50 at a time, with every field, the time received and a delete button. Past 50, links to the previous and next pages appear.
- Field names are the forms' `<label>` texts (chosen as in [showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).

## Email notification and auto-reply (optional)

Set the account that sends mail under "Email" on the project's settings screen in Studio. Without it no mail is sent (the inbox still works).

1. Choose the service under "Mail service".
   - **Gmail**: turn on 2-Step Verification for your Google account and create an "app password". Enter that as the Password (your Google account password itself does not work). Bracify fills in the outgoing server itself.
   - **iCloud Mail**: create an "app-specific password" for your Apple Account and enter it as the Password. Bracify fills in the outgoing server itself.
   - **Other**: from your hosting or provider's mail guide, enter the outgoing (SMTP) server name under "SMTP server", the port under "Port" and the encryption under "Encryption" (SSL/TLS or STARTTLS). Sending without encryption is not offered.
2. Enter "User name" (usually the email address) and "Password".
3. Enter the address that receives notifications under "Notify to" (empty means the user name). "From" is the sender address (empty means the user name).
4. Press "Save", then "Send a test mail". When a test mail arrives at "Notify to", you are done. When it does not, the screen shows the reason the mail server gave.

Saving with an empty "User name" stops all mail.

The Studio preview sends real mail too, auto-replies included, when a form is sent. Use your own address when you try it there.

The saved settings are published to the server with the project ([publishing from Studio](./deployment.md#publishing-from-studio)).

### How the password is stored

The mail "Password" has to be given to the mail server as it is, so it cannot be stored as a hash like the admin password. It is kept apart from the other settings instead:

- It is stored in the project's `_sys/secrets.json` (never in `_sys/settings.json`).
- The settings screen never shows it. Saving with the field empty keeps the current one; "Remove the mail password" removes it.
- `_sys` cannot be read from outside (403), so the site never serves it.
- To keep it out of Git, saving adds a `secrets.json` line to `_sys/.gitignore` (creating the file when there is none; other lines are left as they are).
- Publish sends it to the server together with `_sys/settings.json`, so that the server can send mail.

### Notifying you

When a `data-t-notify` form is sent, a mail goes to "Notify to".

- **Subject**: "New submission on <host> (<entity>)" (on Japanese pages, 「<ホスト名> に新しい送信があります（<エンティティ>）」).
- **Body**: a text mail listing the fields sent as "field name: value", with the time received. Field names and the language are chosen as in [showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept) (the form page's `<html lang>` and `<label>`s). Fields of `type="password"`, and the values Bracify adds itself, are left out. A `type="file"` field shows only the file name (open the file from the inbox).
- **Reply-To**: when the form has a `type="email"` field holding a valid address, the notification's reply address (Reply-To) is that address, so you can answer the sender by replying.

### Auto-reply to the sender (`data-t-autoreply`)

Add `data-t-autoreply` to a `data-t-notify` form as well to send the sender an auto-reply.

```html
<form method="POST" action="/_sys/data/contacts.json" data-t-access="public" data-t-notify data-t-autoreply>
```

- It goes to the value of the form's first `type="email"` field. Nothing is sent unless that is a valid address.
- The subject and text are set with "Auto-reply subject" and "Auto-reply text" on the settings screen. When they are empty, a default in the form page's language is used ("We received your message", and a text saying the address is send-only).
- An auto-reply never contains what was sent, so the form cannot be used to deliver someone else's text to third parties.
- At most 3 auto-replies a day go to the same address.

### Sending limits

At most 100 notifications to you (test mails included) and at most 50 auto-replies are sent an hour (fixed). The two are counted separately, so many auto-replies never stop the notifications to you. Mails over a limit are not sent and are logged. Forms anyone can send also get the [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection).

## Webhook (advanced)

This is a feature under "Features for engineers" in the [concept](./concept.md). It has no Studio screen.

- Put an `http://` or `https://` URL in `webhookUrl` in `_sys/settings.json`, or in the environment variable `BRACIFY_WEBHOOK_URL` (which wins), and every create to a `data-t-notify` entity is `POST`ed to it.
- The body is JSON: `{ "text": "<the same sentence as the notification subject>", "entity": "contacts", "record": { ... }, "receivedAt": "..." }` (`Content-Type: application/json`). Thanks to `text` it works as is with a Slack incoming webhook; receivers such as Zapier can use `record`. `record` also has `_created_at` and `_updated_at`. It does not have the [creator](./data-api.md#the-creator-_created_by-and-_mine).
- No response within 5 seconds, or a non-2xx response, is logged as a failure. Nothing is resent.

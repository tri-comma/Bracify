# Security

[← Documentation index](./README.md) | Language: [日本語](../ja/security.md) | **English**

Bracify includes several built-in protection features to support safe frontend development.

- **Auto-Escaping**: Data expansion via `{placeholder}` is automatically HTML-escaped (treated as plain text), preventing XSS (Cross-Site Scripting).
- **Secure Data Injection**: When injecting data into HTML during SSR or build processes, it is automatically escaped to prevent script tag interference (such as `</script>` breakouts).
- **URL Sanitization**: When embedding data into `href` or `src` attributes, any dangerous protocols such as `javascript:` are automatically detected and disabled to prevent unexpected script execution.
- **Underscore Guard (SSR-Only)**:
  When running as a server, it rejects all external direct access (403 Forbidden) to resources where the directory or file name at the root starts with an underscore (`_`).
  This blocks unauthorized access to internal info like `data.db` or include components (`_parts/`) at the web server level.
  * Note: Official form endpoints (like `POST /_sys/data/*.json`) are exempt from this restriction.
- **Cross-origin protection (Data API)**: any `POST` / `PUT` / `DELETE` request to `/_sys/data/*.json` (including `?_method=` overrides) whose `Origin` header differs from `Host` is rejected with 403 (requests without an `Origin` header, such as ordinary form submissions, are allowed).
- **Write protection (production mode)**: in production mode, Data API writes are refused unless you are logged in as the administrator. Forms that anyone may send are opened with `data-t-access="public"`, and admin pages can be protected with `<meta name="bracify-access" content="admin">` ([Admin login and write protection](./auth.md)).
- **Protection for forms anyone can send**: writes opened with `data-t-access="public"` automatically get a rate limit, a honeypot, a minimum time before sending, a record cap and a body size limit ([spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection)).
- **Input kept after an input error**: the values of a refused send never go into the URL; they stay in the server's memory, once and for at most 5 minutes. The browser gets only a temporary key in an HttpOnly cookie, and password and file values are never filled back in. It is used only when the visitor goes back to the page the form was sent from (a same-site `Referer`), and values are never written to the server log ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).
- **Notification mail** ([inbox and notifications](./notify.md)): values that go into mail headers such as the subject and the recipients have line breaks removed, and only valid email addresses are used as recipient and reply address (against mail header injection). An auto-reply never contains what was sent, at most 3 a day go to the same address and at most 50 auto-replies are sent an hour in all (notifications to you are counted apart, at most 100 an hour), so a form cannot be used to send spam. The mail password is stored in `_sys/secrets.json`, never shown on the settings screen and kept out of Git.
- **Studio-only operations**: switching projects (`/_sys/api/open-project`, `/_sys/api/close-project`), starting and stopping preview servers, publishing and the other Studio operations exist only on the Studio server. On the server of a published site they are 404.

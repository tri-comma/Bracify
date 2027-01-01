# Bracify Documentation

[← Top-level README](../../README.en.md) | Language: [日本語](../ja/README.md) | **English**

This is the Bracify reference. The Japanese version is the master copy: [docs/ja/](../ja/README.md).

- [Concept and Design Principles](./concept.md): Target users, design principles and the checklist for proposing a feature (every feature follows it)
- [Install and Start](./install.md): Downloading and starting Bracify Studio, replacing it with a new version, troubleshooting
- [Settings](./settings.md): The settings users can change, and how
- [Bracify Studio](./studio.md): Starting and quitting Studio, the project list, templates, and the data, settings, members, check, publish and export screens
- [Studio Terms](./studio-terms.md): The names and words on the Studio screens, in English and Japanese
- [Project Structure](./project-structure.md): Directory layout, error pages (`404.html` and `500.html`), SSR / CSR / SPA routing, loading the client-side engine
- [Custom Attributes](./attributes.md): `data-t-include` / `data-t-source` / `data-t-required` / placeholders / `data-t-list` / `data-t-if` / `data-t-redirect` / forms
- [Processing Filters (Pipes)](./pipes.md): Pipe syntax and the built-in filters (`date` / `number` / `currency` / `lines` / `markdown`, ...)
- [Data API](./data-api.md): Saving data (POST / PUT / DELETE), server-side validation, stored value types, filtering data
- [System Variables](./system-variables.md): `_sys`, the `{?xxx}` shorthand, system properties such as `_length`, sorting and pagination
- [Local Development Mode](./local-mode.md): True Zero Server Mode over `file://` and its limitations
- [Database Configuration](./database.md): Choosing connections through the `config` table and routing
- [Deployment and Development Flow](./deployment.md): How to publish (static build / server mode) and how to work today
- [Security](./security.md): Built-in protections (escaping, URL sanitization, underscore guard, cross-origin protection, write protection)
- [Admin login and write protection](./auth.md): admin password, logging in and out, forms anyone can send (`data-t-access`), page protection, `{_sys.user.role}`
- [Members](./members.md): registering, logging in and out, changing the password, member-only pages and forms, changing, deleting and seeing only your own records, `{_sys.user}`, managing members
- [Inbox and notifications](./notify.md): an inbox for form sends, email notification and auto-reply (`data-t-notify`, `data-t-autoreply`), webhook
- [File uploads](./files.md): saving images and documents with `<input type="file">`, file validation, serving and who can see files
- [Exporting, importing and backing up data](./data-transfer.md): in Studio, export data to CSV or JSON, import a table from Excel and the like, make and restore backups, and search records
- [Write hooks and custom data sources (advanced)](./hooks.md): adding steps around saving, and data sources, in JavaScript; how code is allowed

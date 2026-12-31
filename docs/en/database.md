# Database Configuration

[← Documentation index](./README.md) | Language: [日本語](../ja/database.md) | **English**

By default, Bracify uses the built-in SQLite (`_sys/data.db`), but you can connect to external databases like MySQL or PostgreSQL by configuring the connection settings.

## How it Works

Upon startup, Bracify always refers to the `_sys/data.db` (SQLite) within the project to check system configurations. Database connection and routing settings are stored in the `config` table within this file.

This eliminates the need to manage or commit sensitive information (like credentials) as text files, ensuring secure operation by keeping secrets out of the repository.

## Default Behavior (No Configuration)

If the `config` table does not exist or there is no configuration for a specific entity, **the built-in SQLite (`_sys/data.db`) is used automatically.** No configuration is required for simple projects.

## How to Configure

Studio has no screen for this yet (it is an advanced setting, see the [settings list](./settings.md)). Insert values directly into the `config` table of the database in the following format:

- **Target Table**: `config`
- **Columns**: `name` = 'db', `value` = (JSON array of connection info below)

**Connection Info Format (JSON):**

```json
[
  {
    "target_entity": "users",
    "engine": "mysql",
    "option": { "host": "localhost", "port": 3306, "user": "admin", "password": "${DB_PASS}", "database": "app_db" }
  },
  {
    "target_entity": "logs_*",
    "engine": "mongodb",
    "option": { "url": "mongodb://${MONGO_USER}:${MONGO_PASS}@localhost:27017" }
  },
  {
    "target_entity": "*",
    "engine": "postgresql",
    "option": { "host": "db.example.com", "port": 5432, "database": "shared_db" }
  }
]
```

### Routing Priority (target_entity)

The connection destination is automatically selected based on the entity name according to the following rules:

1. **Exact Match**: Settings that perfectly match the name are given the highest priority.
2. **Pattern Match**: For settings containing a wildcard `*`, the one with the "longest fixed part (characters)" is prioritized (e.g., `data_*` takes precedence over `*`).
3. **Definition Order**: If multiple patterns match with the same fixed part length, the one **defined higher in the JSON array** is prioritized.
4. **Built-in SQLite**: Used as a fallback if none of the above rules match.

- **engine**: `sqlite`, `mysql`, `postgresql`, `mongodb`, etc. (implemented sequentially).
- **option**: Driver-specific connection settings. Supports environment variables using the `${ENV_VAR}` format.

### Fields added automatically

Every saved record gets the created and updated times (`_created_at` and `_updated_at`; [created and updated times](./data-api.md#created-and-updated-times)). When you connect a database that has a column per field, the table needs these two columns. The values are text in the form `2026-12-11T00:30:00.000Z`.

Data where people [change, delete and see only their own records](./members.md#change-delete-and-see-only-your-own-records) also gets the creator ([`_created_by`](./data-api.md#the-creator-_created_by-and-_mine)). A database that cannot filter by the creator hands nothing to anyone but the administrator and refuses their writes, and the reason is logged on the server.

### Keyword search

The [keyword search](./data-api.md#keyword-search-_q-_q_in) (`_q`) works with data in SQLite. For data in a database that does not support it, a source with `_q` gives no result and the reason is written to the server log (the condition is never ignored to return all records).

### Export, import and backups

From the Data screen of Studio, this data can only be [exported](./data-transfer.md#exporting-data). Imports, backups and restores cover only the data in the built-in SQLite (`_sys/data.db`). A backup does not contain the `config` table (the connection settings) either: a restore keeps the current connection settings.

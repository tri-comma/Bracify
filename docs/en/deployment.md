# Deployment and Development Flow

[← Documentation index](./README.md) | Language: [日本語](../ja/deployment.md) | **English**

## Deployment

There are two ways to publish a Bracify site. There is no service-specific support (Vercel, Netlify, etc.) and no Zip export.

- **Publish as a static site (CLI build)**: `node cli/index.js <input-dir> <output-dir>` (or the `bracify` command, once the `cli` package is installed) writes static HTML with `data-t-include` resolved into the output folder. Folders and files starting with `_` (`_parts`, `_sys`) are not emitted, and `bracify.js` is placed at the top of the output folder so the result also works over `file://`. The output is static and read-only: the Data API (`/_sys/data/*.json`) is not part of it, so forms cannot save data. `data-t-source` data is bound at build time only when a `mock-data.json` exists at the top of the input folder. Any host that can serve static files can publish it.
- **Publish as a server (server mode)**: start the server with `node engine/start.cjs <project-path> [port]` (see [Starting server mode](#starting-server-mode)). Data is stored in SQLite (`_sys/data.db`), so you need a host that runs Node.js and keeps files on disk. Serverless platforms with an ephemeral file system do not fit.

**Known limitations**:

- A one-step deployment feature is planned in [#105](https://github.com/tri-comma/Bracify/issues/105).
- The Data API has no authentication. Anyone who can reach a public server can create, update and delete data (the only protection today is the [cross-origin protection](security.md#security), which is not authentication; being considered in [#106](https://github.com/tri-comma/Bracify/issues/106)). Keep this in mind before exposing a server.

## Starting server mode

```
node engine/start.cjs <project-path> [port] [--dev]
```

- **Production mode (default)**: files are not watched. Restart the server after changing HTML or parts. Changes to the settings file (`_sys/settings.json`, see [Settings](./settings.md)) apply from the next request without a restart.
- **Development mode (`--dev`)**: changes to HTML and parts are picked up from the next request. Studio adds `--dev` automatically to the preview servers it starts.
- **Port**: the port argument, then the `PORT` environment variable, then 3000.

The following environment variables are [runtime settings](./settings.md#runtime-settings-users-never-touch-them) that the publishing mechanism decides automatically. Use them only when you run the server yourself.

| Environment variable | Meaning | Default |
|---|---|---|
| `BRACIFY_DATA_DIR` | The folder for `data.db`. Use it to keep the data apart from the project files so that only the data persists. The folder is created if missing | The project's `_sys` |
| `BRACIFY_HOST` | The address to listen on. Set it to `127.0.0.1` when running behind a reverse proxy on the same machine | All addresses |
| `BRACIFY_TRUST_PROXY` | When `1`, `X-Forwarded-Proto` / `X-Forwarded-For` on requests from the same machine (`127.0.0.1` / `::1`) are trusted to tell whether the original request was HTTPS and where it came from. These headers from any other peer are ignored | Not trusted |

With `BRACIFY_DATA_DIR`, the seed data (`_sys/data/*.json`) and the settings file (`_sys/settings.json`) are still read from the project's `_sys`.

## Development Flow

There is no downloadable installer yet. You start Studio from the repository.

1. Install Node.js, get the repository, and run `npm install` at the root (this sets up Electron for Studio and the native SQLite module).
2. Run `npm start` at the root to launch Studio (the Launcher).
3. In the Launcher, select a working folder, start the server, and open the Admin Dashboard.
4. Edit `index.html`, `_parts/header.html`, etc. When you save, the server detects the change and reflects it.
5. To publish, either build statically with the CLI or run server mode on a host that runs Node.js, as described under "Deployment" above.

The only terminal work needed to use Studio is the launch in steps 1 and 2. Building the site after that needs neither a terminal nor configuration files. When Studio starts a project's server, it uses Studio's own runtime (Electron), so running a project does not require a separate Node.js. The CLI (static build) is optional and needs Node.js.

'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const UserError = require('../user-error.cjs');
const { dotUnit } = require('../public-path.cjs');
const scripts = require('./scripts.cjs');

// Publishing a project to the user's own Linux server over SSH (Issue #105, part 2).
// docs/ja/deployment.md "Studio から公開する" is the spec. This module only orchestrates: the transport (ssh.cjs),
// Studio's key store (studio-key.cjs) and the remote scripts (scripts.cjs) are injected or required lazily, and
// ssh2 is never loaded here.
//
// Rules: one short plain-words log line per step; a secret (password, private key, passphrase) is never part of a
// command, a log line or an error message.

const FIRST_APP_PORT = 8080;
const LAST_APP_PORT = 8180;
const MIN_NODE_MAJOR = 20;
const MIN = 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------------------------
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const isHostName = (s) => s.length <= 253 && s.split('.').every(l => LABEL.test(l));

const validateInput = (input = {}) => {
    const { host, port, user, domain, projectId } = input;
    if (typeof host !== 'string' || !host || host.length > 253 || host.startsWith('-')) throw new UserError('Enter the address of the server (a host name or an IP address).');
    if (!(net.isIP(host) || isHostName(host))) throw new UserError('The server address may only contain letters, digits, dots and hyphens (or be an IP address).');

    let p = 22;
    if (port !== undefined && port !== null && port !== '') {
        const ok = (typeof port === 'number' && Number.isInteger(port)) || (typeof port === 'string' && /^\s*\d{1,5}\s*$/.test(port));
        p = ok ? Number(port) : NaN;
        if (!Number.isInteger(p) || p < 1 || p > 65535) throw new UserError('The port must be a number from 1 to 65535.');
    }

    if (typeof user !== 'string' || !/^[a-z_][a-z0-9_.-]{0,31}$/.test(user)) throw new UserError('The user name may only contain lowercase letters, digits, "_", "." and "-", and must start with a letter or "_".');

    let d = '';
    if (domain !== undefined && domain !== null && domain !== '') {
        if (typeof domain !== 'string') throw new UserError('The domain is not valid.');
        d = domain.toLowerCase();
        if (!isHostName(d) || d.split('.').some(l => l.includes('_'))) throw new UserError('The domain is not valid. Enter only a name such as example.com (no "https://", no path, no port).');
    }

    const out = { host, port: p, user, domain: d };
    if (projectId !== undefined) {
        if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new UserError('The project id is not valid.');
        out.projectId = projectId;
    }
    return out;
};

// ---------------------------------------------------------------------------------------------
// Local files
// ---------------------------------------------------------------------------------------------
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const entriesOf = (dir) => fs.readdirSync(dir, { withFileTypes: true }).sort(byName);

// Project files that go to the server (relative POSIX paths): everything except data.db*, node_modules, entries
// starting with "." (but not the .well-known folder at the top) and, inside _sys, anything but settings.json and data/*.json
const projectFiles = (root) => {
    const out = [];
    const walk = (dir, rel) => {
        for (const e of entriesOf(dir)) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            // Names that start with "." stay here, except the public .well-known folder (a folder is sent when a file in it can be)
            if (dotUnit((e.isDirectory() ? r + '/x' : r).split('/')) || e.name === 'node_modules') continue;
            if (!rel && e.name === '_sys') { sysFiles(path.join(dir, e.name)); continue; }
            if (e.isDirectory()) walk(path.join(dir, e.name), r);
            else if (e.isFile()) out.push(r);
        }
    };
    const sysFiles = (dir) => {
        for (const e of entriesOf(dir)) {
            if (e.name === 'settings.json' && e.isFile()) out.push('_sys/settings.json');
            // The mail password (#108): the server needs it to send mail. Only a real file, and nothing else under _sys but data/*.json
            if (e.name === 'secrets.json' && e.isFile()) out.push('_sys/secrets.json');
            if (e.name === 'data' && e.isDirectory()) {
                for (const f of entriesOf(path.join(dir, 'data'))) {
                    if (f.isFile() && /\.json$/i.test(f.name) && !f.name.startsWith('.')) out.push(`_sys/data/${f.name}`);
                }
            }
        }
    };
    walk(root, '');
    return out;
};

// Engine files (package.json, start.cjs, lib/**, server/**; no tests, no node_modules). ssh2 is only needed by
// Studio itself, so it is dropped from the package.json that goes to the server.
const engineFiles = (enginePath, tmpDir) => {
    const files = [];
    const add = (rel, abs) => files.push({ rel, abs });
    for (const name of ['package.json', 'start.cjs']) {
        if (fs.existsSync(path.join(enginePath, name))) add(name, path.join(enginePath, name));
    }
    const walk = (dir, rel) => {
        for (const e of entriesOf(dir)) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'tests') continue;
            const r = `${rel}/${e.name}`;
            if (e.isDirectory()) walk(path.join(dir, e.name), r);
            else if (e.isFile()) add(r, path.join(dir, e.name));
        }
    };
    for (const d of ['lib', 'server']) if (fs.existsSync(path.join(enginePath, d))) walk(path.join(enginePath, d), d);

    const pkg = files.find(f => f.rel === 'package.json');
    if (pkg) {
        try {
            const json = JSON.parse(fs.readFileSync(pkg.abs, 'utf8'));
            if (json.dependencies) delete json.dependencies.ssh2;
            delete json.devDependencies;
            const slim = path.join(tmpDir, 'package.json');
            fs.writeFileSync(slim, JSON.stringify(json, null, 4) + '\n');
            pkg.abs = slim;
        } catch { /* upload the file as it is */ }
    }
    files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const h = crypto.createHash('sha256');
    for (const f of files) { h.update(f.rel); h.update('\0'); h.update(fs.readFileSync(f.abs)); h.update('\0'); }
    return { files, hash: h.digest('hex').slice(0, 12) };
};

// A consistent copy of the local database (VACUUM INTO on a temp file; the live file is never copied)
const snapshotDb = (dbFile, outFile) => new Promise((resolve, reject) => {
    const sqlite3 = require('sqlite3');
    const db = new sqlite3.Database(dbFile, sqlite3.OPEN_READWRITE, (openErr) => {
        if (openErr) return reject(openErr);
        db.configure('busyTimeout', 5000);
        db.run(`VACUUM INTO '${outFile.replace(/'/g, "''")}'`, (err) => {
            db.close((closeErr) => (err || closeErr ? reject(err || closeErr) : resolve()));
        });
    });
});

// ---------------------------------------------------------------------------------------------
// publish
// ---------------------------------------------------------------------------------------------
const firstLines = (text, n = 6) => String(text || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, n).map(l => l.slice(0, 220));

async function publish({ target, auth = {}, projectPath, projectId, log = () => { }, transport, keyStore, enginePath, signal } = {}) {
    if (projectId === undefined) throw new UserError('The project id is not valid.');
    const t = { ...validateInput({ ...target, projectId }), fingerprint: (target && target.fingerprint) || '', appPort: (target && target.appPort) || '' };
    transport = transport || require('./ssh.cjs');
    keyStore = keyStore || require('./studio-key.cjs');
    enginePath = enginePath || path.resolve(__dirname, '../..');

    // Secrets are cut out of everything that is shown
    const secrets = [auth.password, auth.passphrase].filter(s => s && String(s).length >= 3).map(String);
    if (auth.privateKey) for (const l of String(auth.privateKey).split('\n')) if (l.trim().length >= 8) secrets.push(l.trim());
    const redact = (s) => secrets.reduce((acc, x) => acc.split(x).join('***'), String(s));
    const say = (line) => log(redact(line));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-publish-'));
    let conn = null;
    let trusted = false;
    // The job deadline (Studio) closes the connection; every pending and later remote step then fails
    if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => { if (conn) { try { conn.close(); } catch { /* ignore */ } } });
    }
    try {
        const studio = keyStore.ensureKey();
        const expected = t.fingerprint;

        // ---- connect: Studio's key first when the server is known, then what the user typed
        say(`Connecting to ${t.host}:${t.port} as ${t.user}`);
        const attempts = [];
        if (expected) attempts.push({ studioKey: true, opts: { privateKey: studio.privateKey } });
        if (auth.privateKey) attempts.push({ opts: { privateKey: auth.privateKey, ...(auth.passphrase ? { passphrase: auth.passphrase } : {}) } });
        if (auth.password) attempts.push({ opts: { password: auth.password } });
        if (!attempts.length) throw new UserError('Enter the password (or paste a private key) for this server. It is only needed this time.');

        let viaStudioKey = false;
        let lastError = null;
        for (const a of attempts) {
            try {
                conn = await transport.connect({
                    host: t.host, port: t.port, username: t.user, ...a.opts,
                    ...(expected ? { knownFingerprint: expected } : {})
                });
                viaStudioKey = !!a.studioKey;
                break;
            } catch (e) {
                lastError = e;
                if (e && (e.hostKeyMismatch || e.connectFailed)) throw e;
            }
        }
        if (!conn) {
            if (lastError && lastError.userSafe && lastError.message && !secrets.some(s => lastError.message.includes(s))) throw lastError;
            throw new UserError('The server did not accept the login. Check the user name and the password or key.');
        }
        if (expected && conn.fingerprint !== expected) {
            throw new UserError(`The server's key (${conn.fingerprint}) is different from the one recorded on the first publish. If the server was rebuilt, choose "Forget server" and publish again with the password. Otherwise do not continue: this may not be your server.`);
        }
        trusted = true; // the server proved it is the one recorded (or this is the first publish)
        say(viaStudioKey ? 'Logged in with the Studio key' : 'Logged in');

        const sh = async (script, label, { timeout = 5 * MIN, allowFail = false } = {}) => {
            const r = await conn.exec('sh -c ' + scripts.q(script), { timeout });
            if (r.code !== 0 && !allowFail) {
                const lines = firstLines(r.stderr || r.stdout);
                say(`${label} failed.`);
                for (const l of lines) say(`  ${l}`);
                throw new UserError(`${label} failed${lines[0] ? ': ' + lines[0] : '.'}`);
            }
            return r;
        };

        // ---- diagnosis: refuse before anything is changed
        say('Checking the server');
        const diag = await sh(scripts.diagnose(), 'Checking the server', { timeout: MIN });
        const d = scripts.parseDiagnose(diag.stdout);
        if (d.OS !== 'Linux') throw new UserError(`This server runs ${d.OS || 'an unknown system'}. Only Linux servers are supported.`);
        if (d.ARCH !== 'x86_64' && d.ARCH !== 'aarch64') throw new UserError(`This server has a ${d.ARCH || 'unknown'} CPU. Only x86_64 and arm64 (aarch64) are supported.`);
        if (/musl/i.test(d.LIBC || '')) throw new UserError('This server uses musl (for example Alpine Linux), which is not supported. Use a glibc based Linux such as Ubuntu or Debian.');
        if (d.HOME_WRITABLE !== '1') throw new UserError('The home folder of this user is not writable.');
        if (!d.CURL && !d.WGET) throw new UserError('Neither curl nor wget is installed on the server. Install one of them and publish again.');
        if (!d.TAR) throw new UserError('tar is not installed on the server. Install it and publish again.');
        if (t.domain) {
            if (d.UID !== '0') throw new UserError('A domain (HTTPS) needs the root user, because ports 80 and 443 are used. Log in as root, or leave the domain empty.');
            const busy = [d.PORT80 === 'used' && '80', d.PORT443 === 'used' && '443'].filter(Boolean);
            if (busy.length) throw new UserError(`Port ${busy.join(' and ')} on the server is used by another program, so HTTPS cannot be set up.`);
        }
        say(`The server is fine: Linux ${d.ARCH}`);
        if (!d.CRONTAB) say('crontab is not available on this server, so the site will not start again by itself after a reboot of the server.');

        // ---- private folders (the data, sessions and logs of the site are the owner's only)
        await sh(scripts.setupDirs(projectId), 'Preparing the folders', { timeout: MIN });

        // ---- Studio's key, so the next publish needs no password
        if (!viaStudioKey) {
            say("Adding Studio's key to the server for the next publish");
            await sh(scripts.installAuthorizedKey(studio.publicKey), 'Adding the key', { timeout: MIN });
        }

        // ---- Node.js
        const major = parseInt(String(d.NODE || '').replace(/^v/, ''), 10);
        let nodePath;
        if (!(major >= MIN_NODE_MAJOR) || d.NPM === '0') {
            say('Installing Node.js on the server (this can take a minute)');
            await sh(scripts.installNode(d.ARCH), 'Installing Node.js', { timeout: 10 * MIN });
            nodePath = '$HOME/.bracify/node/bin/node';
        } else {
            nodePath = d.NODE_BIN || 'node';
            say(`Node.js ${d.NODE} is already on the server`);
        }

        // ---- engine
        const engine = engineFiles(enginePath, tmpDir);
        const E = `$HOME/.bracify/engine/${engine.hash}`;
        const ready = await conn.exec(`test -f "${E}/.ready" && echo yes || echo no`);
        if (!/yes/.test(ready.stdout)) {
            say(`Uploading the engine (${engine.files.length} files)`);
            await sh(`rm -rf "${E}.new" "${E}"\nmkdir -p "${E}.new"`, 'Preparing the engine folder', { timeout: MIN });
            for (const f of engine.files) {
                const remote = `.bracify/engine/${engine.hash}.new/${f.rel}`;
                await conn.mkdirp(remote.slice(0, remote.lastIndexOf('/')));
                await conn.put(f.abs, remote);
            }
            await sh(`mv "${E}.new" "${E}"`, 'Placing the engine', { timeout: MIN });
            say('Installing the engine modules (this can take a few minutes)');
            await sh(scripts.installEngine(engine.hash), 'Installing the engine modules', { timeout: 15 * MIN });
        } else {
            say('The engine is already on the server');
        }

        // ---- app port
        const validPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535;
        // free | own | used (a failed check counts as used: the port is probed again)
        const portState = async (p) => {
            const c = await conn.exec('sh -c ' + scripts.q(scripts.portCheck(projectId, p)), { timeout: MIN });
            if (c.code !== 0 || /used/.test(c.stdout)) return 'used';
            return /own/.test(c.stdout) ? 'own' : 'free';
        };
        let appPort = Number(t.appPort);
        let fromServer = false;
        if (!validPort(appPort)) {
            // Nothing stored in Studio (lost record, new PC, other server entry): the site may already run here
            // with a port of its own; keep it, so the address and firewall rule of the user stay valid
            const old = await conn.exec(`sed -n 's/^PORT=//p' "$HOME/.bracify/sites/${projectId}/run.sh" 2>/dev/null | head -n 1`, { timeout: MIN });
            appPort = /^\s*\d{1,5}\s*$/.test(old.stdout || '') ? Number(old.stdout) : 0;
            fromServer = true;
        }
        if (validPort(appPort)) {
            // A known port is reused only when it is free or held by this site's own running node
            if (await portState(appPort) === 'used') {
                say(`Port ${appPort} is used by another program on the server; looking for a free one`);
                appPort = 0;
            } else if (fromServer) {
                say(`The site already runs on port ${appPort} of the server; it keeps it`);
            }
        } else {
            appPort = 0;
        }
        if (!appPort) {
            for (let p = FIRST_APP_PORT; p <= LAST_APP_PORT && !appPort; p++) {
                if (await portState(p) === 'own') { appPort = p; break; }
                const code = `const s=require("net").createServer();s.once("error",()=>{console.log("used");process.exit(1)});s.listen(${p},()=>{console.log("free");s.close(()=>process.exit(0))})`;
                const r = await conn.exec(`${scripts.dq(nodePath)} -e ${scripts.q(code)}`, { timeout: MIN });
                if (r.code === 0 && /free/.test(r.stdout)) appPort = p;
            }
            if (!appPort) throw new UserError(`No free port was found on the server from ${FIRST_APP_PORT} to ${LAST_APP_PORT}.`);
            say(`The site will use port ${appPort}`);
        } else {
            say(`The site keeps using port ${appPort}`);
        }

        // ---- project files, into app.new
        const S = `$HOME/.bracify/sites/${projectId}`;
        const SR = `.bracify/sites/${projectId}`;
        const files = projectFiles(projectPath);
        say(`Uploading the project (${files.length} files)`);
        await sh(`rm -rf "${S}/app.new"\nmkdir -p "${S}/app.new"`, 'Preparing the project folder', { timeout: MIN });
        for (const rel of files) {
            const remote = `${SR}/app.new/${rel}`;
            await conn.mkdirp(remote.slice(0, remote.lastIndexOf('/')));
            await conn.put(path.join(projectPath, ...rel.split('/')), remote);
        }

        // ---- data: only the very first time
        await conn.mkdirp(`${SR}/data`);
        const hasData = await conn.exec(`test -f "${S}/data/data.db" && echo yes || echo no`);
        const localDb = path.join(projectPath, '_sys', 'data.db');
        if (!/yes/.test(hasData.stdout) && fs.existsSync(localDb)) {
            say('Uploading a copy of the local data (first publish only)');
            // Uploaded files (#107) travel with the data, before it is placed: regular files of _sys/uploads only (ids and
            // their .json; never a temp file of a send in progress or anything inside a folder)
            const uploadsDir = path.join(projectPath, '_sys', 'uploads');
            let uploaded = [];
            try { uploaded = fs.readdirSync(uploadsDir, { withFileTypes: true }).filter(f => f.isFile() && !f.name.startsWith('.tmp-')).map(f => f.name); } catch { /* no uploads */ }
            if (uploaded.length) {
                say(`Uploading the uploaded files (${uploaded.length} files, first publish only)`);
                await conn.mkdirp(`${SR}/data/uploads`);
                for (const name of uploaded) await conn.put(path.join(uploadsDir, name), `${SR}/data/uploads/${name}`);
            }
            const snap = path.join(tmpDir, 'data.db');
            await snapshotDb(localDb, snap);
            await conn.put(snap, `${SR}/data/data.db.new`);
            await sh(scripts.placeData(projectId), 'Placing the data', { timeout: MIN });
            try { fs.rmSync(snap, { force: true }); } catch { /* removed with the temp dir */ }
        } else if (/yes/.test(hasData.stdout)) {
            say('The data on the server is kept as it is');
        }

        // ---- swap, run, restart
        say('Switching to the new version');
        await sh(scripts.swapApp(projectId), 'Switching to the new version', { timeout: MIN });
        await conn.writeFile(`${SR}/run.sh.new`, scripts.runScript(projectId, appPort, { nodePath, engineDir: E, domain: t.domain }), 0o600);
        say('Starting the site');
        await sh(scripts.startOrRestart(projectId), 'Starting the site', { timeout: 2 * MIN });

        // ---- HTTPS (Caddy) or plain HTTP
        // The site's own @reboot line goes in first, so a rejected domain below cannot skip it
        const cronStep = async (lines, legacy, what = 'the site') => {
            say(`Making ${what} start again after a reboot of the server`);
            const cron = await sh(scripts.crontabEnsure(lines, legacy), 'Setting up the start after a reboot', { timeout: MIN, allowFail: true });
            if (cron.code !== 0) {
                say(`Warning: ${firstLines(cron.stderr)[0] || 'the crontab could not be changed'}. ${what[0].toUpperCase() + what.slice(1)} will not start again by itself after a reboot of the server.`);
            }
        };
        if (d.CRONTAB) await cronStep([`@reboot sh "$HOME/.bracify/sites/${projectId}/run.sh" >/dev/null 2>&1 # bracify:site:${projectId}`], [projectId]);
        if (t.domain) {
            say('Setting up HTTPS with Caddy');
            await sh(scripts.caddyInstall(d.ARCH), 'Installing Caddy', { timeout: 10 * MIN });
            await conn.mkdirp('.bracify/caddy/sites');
            await conn.writeFile('.bracify/caddy/Caddyfile', scripts.CADDYFILE, 0o600);
            await conn.writeFile(`.bracify/caddy/sites/${projectId}.caddy.new`, scripts.caddySite(projectId, t.domain, appPort), 0o600);
            const applied = await sh(scripts.caddyApply(projectId), 'Checking the Caddy settings', { timeout: MIN, allowFail: true });
            if (applied.code !== 0) {
                const lines = firstLines(applied.stderr || applied.stdout);
                say('Caddy did not accept the settings for this domain:');
                for (const l of lines) say(`  ${l}`);
                throw new UserError(`Caddy did not accept the domain ${t.domain}. Is the same domain already used by another project on this server? The site itself was published; HTTPS was not changed.`);
            }
            await conn.writeFile(`${SR}/domain`, t.domain + '\n', 0o600);
            await sh(scripts.caddyReload(), 'Starting Caddy', { timeout: 3 * MIN });
            if (d.CRONTAB) await cronStep(['@reboot sh "$HOME/.bracify/caddy/run.sh" >/dev/null 2>&1 # bracify:svc:caddy'], ['caddy'], 'HTTPS (Caddy)');
        } else {
            // A site that had a domain before is no longer served by Caddy
            const had = await conn.exec(`test -f "${S}/domain" && echo yes || echo no`);
            if (/yes/.test(had.stdout)) {
                say('Removing the HTTPS settings of this site');
                const removed = await sh(scripts.caddyRemoveSite(projectId), 'Removing the HTTPS settings', { timeout: 3 * MIN, allowFail: true });
                if (removed.code !== 0) say(`Warning: ${firstLines(removed.stderr)[0] || 'Caddy could not be reloaded'}`);
                say(`The site is now served over plain HTTP on port ${appPort}, without the domain`);
            }
        }
        // ---- verify on the server itself
        say('Checking that the site answers');
        const v = await conn.exec('sh -c ' + scripts.q(scripts.verify(appPort, projectId)), { timeout: 2 * MIN });
        if (v.code !== 0) {
            say('The site did not answer. The end of its log:');
            const tail = await conn.exec(`tail -n 12 "${S}/site.log" 2>&1`, { timeout: MIN });
            for (const l of firstLines(tail.stdout, 12)) say(`  ${l}`);
            throw new UserError(`The site was uploaded but did not answer on port ${appPort} of the server. See the log above.`);
        }

        await sh(scripts.pruneEngines(engine.hash), 'Removing old engine versions', { timeout: MIN, allowFail: true });

        // ---- refused sends the server recorded (#124): read only, and never a reason to fail the publish
        let protectionSummary = null;
        try {
            const r = await conn.exec(`sh -c ${scripts.q(`F="$HOME/.bracify/sites/${projectId}/data/protection.json"; [ -f "$F" ] && head -c 65536 "$F"; true`)}`, { timeout: MIN });
            if (r && r.code === 0) protectionSummary = parseRemoteProtection(r.stdout);
        } catch { /* the counters are a courtesy */ }
        const refusedTotal = protectionSummary ? sumCounts(protectionSummary.total) : 0;
        if (protectionSummary && refusedTotal > 0) {
            say(`Refused sends on the server: ${refusedTotal} in total, ${sumCounts(protectionSummary.today)} today`);
        } else {
            say('No refused sends recorded on the server');
        }
        const nearCapList = protectionSummary ? Object.entries(protectionSummary.nearCap).map(([n, v]) => `${n} (${v.count} / ${v.cap})`) : [];
        if (nearCapList.length) say(`Close to the record limit on the server: ${nearCapList.join(', ')}`);

        const hostPart = t.host.includes(':') ? `[${t.host}]` : t.host;
        const url = t.domain ? `https://${t.domain}/` : `http://${hostPart}:${appPort}/`;
        if (t.domain) say('HTTPS works once the DNS of the domain points to this server; the certificate is obtained automatically.');
        else say(`If the page does not open from your computer, allow port ${appPort} in the firewall of the server.`);
        say(`Published: ${url}`);
        return { fingerprint: conn.fingerprint, appPort, url, keyInstalled: true, protection: protectionSummary || undefined };
    } catch (e) {
        // The caller may record the fingerprint of a server it has logged in to even when a later step failed
        if (trusted && conn && conn.fingerprint && e && typeof e === 'object') { try { e.fingerprint = conn.fingerprint; } catch { /* ignore */ } }
        if (e && e.userSafe) throw e;
        const wrapped = new UserError(`Publishing stopped: ${redact0(e && e.message, secrets)}`);
        if (trusted && conn && conn.fingerprint) wrapped.fingerprint = conn.fingerprint;
        throw wrapped;
    } finally {
        if (conn) { try { conn.close(); } catch { /* ignore */ } }
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

// Refused sends the server recorded (#124): only known keys, whole numbers and plain entity names survive, so nothing
// the server wrote can reach the Studio screen or the log as text. Returns null when the content is not usable.
const PROTECTION_REASONS = ['rate', 'honeypot', 'tooFast', 'token', 'cap', 'size'];
const PROTECTION_MAX_ENTITIES = 50;
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const wholeNumber = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const shortText = (v, re) => (typeof v === 'string' && v.length <= 40 && re.test(v) ? v : undefined);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^[0-9T:.+\-Z]+$/;

function parseRemoteProtection(text) {
    let doc;
    try { doc = JSON.parse(String(text || '')); } catch { return null; }
    if (!isPlainObject(doc)) return null;
    const counts = (src, withDate) => {
        const out = {};
        if (!isPlainObject(src)) return out;
        for (const r of PROTECTION_REASONS) {
            const n = wholeNumber(src[r]);
            if (n !== undefined) out[r] = n;
        }
        if (withDate) { const d = shortText(src.date, DATE_RE); if (d) out.date = d; }
        return out;
    };
    const today = counts(doc.today, true);
    const total = counts(doc.total, false);
    const nearCap = {};
    let kept = 0;
    if (isPlainObject(doc.nearCap)) {
        for (const [name, v] of Object.entries(doc.nearCap)) {
            if (kept >= PROTECTION_MAX_ENTITIES) break;
            if (!/^[A-Za-z0-9_-]+$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name) || !isPlainObject(v)) continue;
            const count = wholeNumber(v.count), cap = wholeNumber(v.cap);
            if (count === undefined || cap === undefined) continue;
            const entry = { count, cap };
            const at = shortText(v.at, TIME_RE);
            if (at) entry.at = at;
            nearCap[name] = entry;
            kept++;
        }
    }
    if (!Object.keys(today).some(k => k !== 'date') && !Object.keys(total).length && !kept) return null;
    const out = { version: 1 };
    const since = shortText(doc.since, TIME_RE);
    if (since) out.since = since;
    return { ...out, today, total, nearCap };
}
const sumCounts = (o) => Object.entries(o || {}).reduce((a, [k, v]) => a + (k !== 'date' && typeof v === 'number' ? v : 0), 0);

const redact0 = (msg, secrets) => secrets.reduce((acc, x) => acc.split(x).join('***'), String(msg || 'unknown error').split('\n')[0].slice(0, 300));

module.exports = { publish, validateInput, projectFiles, engineFiles, parseRemoteProtection };

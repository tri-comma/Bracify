'use strict';
const crypto = require('crypto');
const UserError = require('../user-error.cjs');

// The real SSH transport over ssh2 (Issue #105, part 2). ssh2 is required lazily, so the engine that runs on the
// user's server (which does not need it) never loads it.
//
//   connect({ host, port, username, password?, privateKey?, passphrase?, knownFingerprint? })
//     -> { fingerprint, exec(cmd, { stdin?, timeout? }) -> { code, stdout, stderr }, put(local, remote),
//          writeFile(remote, content, mode?), mkdirp(remote), close() }
//
// Remote paths are POSIX paths; relative ones are relative to the login directory (the user's home).

const READY_TIMEOUT = 20000;
const EXEC_TIMEOUT = 15 * 60 * 1000;
const SFTP_TIMEOUT = 2 * 60 * 1000; // per put / writeFile / mkdirp / sftp start
const MAX_OUTPUT = 1024 * 1024;

const fingerprintOf = (key) => 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');

// Settles with `promise`, or fails after `ms` or when `closed` (a promise that resolves when the connection ends) settles first
const withTimeout = (promise, ms, what, closed) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new UserError(`The server did not answer in time (${what}).`)), ms);
    if (closed) closed.then(() => reject(new UserError('The connection to the server was lost.')));
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

// Like withTimeout, but the limit is for inactivity: start(touch, done) calls touch() on every sign of progress
// (a big file on a slow uplink is fine as long as bytes keep moving) and done(err, value) at the end
const withActivity = (start, ms, what, closed) => new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const touch = () => { if (settled) return; clearTimeout(timer); timer = setTimeout(() => finish(reject, new UserError(`The server stopped answering (${what}).`)), ms); };
    touch();
    if (closed) closed.then(() => finish(reject, new UserError('The connection to the server was lost.')));
    try { start(touch, (e, v) => (e ? finish(reject, e) : finish(resolve, v))); } catch (e) { finish(reject, e); }
});

const friendly = (err, { host, port }, state) => {
    const msg = String((err && err.message) || err);
    let e;
    if (state.mismatch) {
        e = new UserError(`The server's key is different from the one recorded on the first publish (${state.fingerprint}). If the server was rebuilt, choose "Forget server" and publish again with the password. Otherwise, do not continue: this may not be your server.`);
        e.hostKeyMismatch = true;
        return e;
    }
    if (err && (err.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(msg))) e = new UserError(`Cannot connect to ${host}:${port}: the connection was refused. Check the address and the port, and that SSH is running on the server.`);
    else if (err && (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' || /ENOTFOUND|EAI_AGAIN/.test(msg))) e = new UserError(`Cannot find the server "${host}". Check the address.`);
    else if (err && (err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' || /Timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(msg))) e = new UserError(`Cannot reach ${host}:${port}: the server did not answer in time. Check the address, the port and the firewall.`);
    else if (/Cannot parse privateKey|passphrase|Malformed OpenSSH private key|Unsupported key format/i.test(msg)) {
        e = new UserError('The private key could not be read. Check that the whole key is pasted and that the passphrase is right.');
        e.authFailed = true;
        return e;
    } else if (/authentication methods failed|Authentication failed|All configured/i.test(msg) || (err && err.level === 'client-authentication')) {
        e = new UserError('The server did not accept the login. Check the user name and the password or key.');
        e.authFailed = true;
        return e;
    } else {
        e = new UserError(`Could not connect to ${host}:${port}: ${msg.split('\n')[0].slice(0, 200)}`);
    }
    e.connectFailed = true;
    return e;
};

async function connect(opts) {
    const { host, port = 22, username, password, privateKey, passphrase, knownFingerprint } = opts;
    const { Client } = require('ssh2');
    const client = new Client();
    const state = { fingerprint: '', mismatch: false };

    await new Promise((resolve, reject) => {
        client.once('ready', resolve);
        client.once('error', reject);
        if (password) {
            client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => finish(prompts.map(() => password)));
        }
        try {
            client.connect({
                host, port, username,
                password: privateKey ? undefined : (password || undefined),
                privateKey: privateKey || undefined,
                passphrase: privateKey && passphrase ? passphrase : undefined,
                tryKeyboard: !!password && !privateKey,
                readyTimeout: READY_TIMEOUT,
                keepaliveInterval: 15000,
                hostVerifier: (key) => {
                    state.fingerprint = fingerprintOf(key);
                    if (knownFingerprint && state.fingerprint !== knownFingerprint) { state.mismatch = true; return false; }
                    return true;
                }
            });
        } catch (e) { reject(e); }
    }).catch((err) => { try { client.end(); } catch { /* ignore */ } throw friendly(err, { host, port }, state); });

    const closed = new Promise((resolve) => { client.once('close', resolve); client.once('end', resolve); });
    let sftpPromise = null;
    const sftp = () => sftpPromise || (sftpPromise = withTimeout(new Promise((resolve, reject) => client.sftp((e, s) => (e ? reject(e) : resolve(s)))), SFTP_TIMEOUT, 'sftp', closed));
    const created = new Set();
    // client errors after the handshake must not crash the process
    client.on('error', () => { });

    const conn = {
        fingerprint: state.fingerprint,

        exec(cmd, o = {}) {
            return new Promise((resolve, reject) => {
                const timeout = o.timeout || EXEC_TIMEOUT;
                client.exec(String(cmd), (err, stream) => {
                    if (err) return reject(err);
                    let stdout = ''; let stderr = ''; let done = false;
                    closed.then(() => {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        reject(new UserError('The connection to the server was lost.'));
                    });
                    const timer = setTimeout(() => {
                        if (done) return;
                        done = true;
                        try { stream.close(); } catch { /* ignore */ }
                        reject(new UserError('A step on the server took too long and was stopped.'));
                    }, timeout);
                    stream.on('data', (d) => { if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8'); });
                    stream.stderr.on('data', (d) => { if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8'); });
                    stream.on('close', (code, signal) => {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        resolve({ code: typeof code === 'number' ? code : (signal ? 1 : 0), stdout, stderr });
                    });
                    stream.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } });
                    if (o.stdin !== undefined) stream.end(String(o.stdin)); else stream.end();
                });
            });
        },

        async mkdirp(remote) {
            return withTimeout(conn._mkdirp(remote), SFTP_TIMEOUT, 'mkdirp', closed);
        },

        async _mkdirp(remote) {
            const s = await sftp();
            const parts = String(remote).split('/').filter(Boolean);
            let cur = String(remote).startsWith('/') ? '' : '.';
            for (const part of parts) {
                cur = cur === '.' ? part : `${cur}/${part}`;
                if (created.has(cur)) continue;
                const exists = await new Promise((resolve) => s.stat(cur, (e, st) => resolve(!e && st && st.isDirectory())));
                if (!exists) {
                    await new Promise((resolve, reject) => s.mkdir(cur, (e) => (e ? reject(e) : resolve())));
                }
                created.add(cur);
            }
        },

        async put(localPath, remotePath) {
            const s = await sftp();
            await withActivity((touch, done) => s.fastPut(localPath, String(remotePath), { step: touch }, (e) => done(e)), SFTP_TIMEOUT, 'put', closed);
        },

        async writeFile(remotePath, content, mode = 0o644) {
            const s = await sftp();
            await withTimeout(new Promise((resolve, reject) => s.writeFile(String(remotePath), content, { mode }, (e) => (e ? reject(e) : resolve()))), SFTP_TIMEOUT, 'writeFile', closed);
        },

        close() { try { client.end(); } catch { /* ignore */ } }
    };
    return conn;
}

module.exports = { connect, fingerprintOf, withTimeout, withActivity };

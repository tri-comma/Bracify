'use strict';
// Fake SSH transport + fake Studio key store for the #105 publisher tests. No network, no ssh2.
//
// It has the shape of engine/server/publish/ssh.cjs:
//   transport.connect({ host, port, username, password?, privateKey?, passphrase?, knownFingerprint? })
//     -> Promise<conn>   (rejects like ssh2 when the credentials are not accepted)
//   conn = { fingerprint, exec(cmd, { stdin? }) -> { code, stdout, stderr }, put(localPath, remotePath),
//            writeFile(remotePath, content, mode?), mkdirp(remotePath), close() }
//
// The fake never throws on a host-key mismatch itself: it only REPORTS `fingerprint`; the publisher must compare it
// with the stored one and refuse (the real ssh.cjs may refuse earlier as well; both are fine).
//
// What the fake does with exec commands (the contract the publisher is written against):
//   1. Every command is recorded in `events` (with its stdin). Remote home is normalised: `$HOME`, `${HOME}`, `~`,
//      and the fake home are all recorded as the text they were sent in; matching below uses the raw text.
//   2. `rules` (opts.rules, [{ match: string|RegExp, result }]) are tried first; the first match wins.
//   3. The diagnose script is recognised by containing `PORT80`, `PORT443` and `ARCH`; the fake answers with the
//      KEY=VALUE lines of opts.diagnose merged over a healthy x86_64 glibc Linux.
//   4. Port probe: a command containing `createServer` or `.listen(` is ONE probe of ONE candidate port: the first
//      4-5 digit number in the command. Busy (opts.busyPorts): code 1, stdout "used". Free: code 0, stdout "free".
//   5. `kill -0 ... run.pid` (a standalone liveness check) answers from opts.runPidAlive.
//   6. A standalone file test (`test -f P`, `[ -d P ]`, with -e -f -d -s -r -x, optional `!`) answers from the
//      simulated remote file system. The shell forms understood around the test are:
//         `T`                         -> code 0/1
//         `T && echo A`               -> A when true (code 0), nothing and code 1 when false
//         `T && echo A || echo B`     -> A / B, code 0
//         `T || echo B`               -> nothing code 0 / B code 0
//         `if T; then echo A; else echo B; fi` (else optional)
//      "Standalone" means the command does not also contain mkdir/mv/rm/chmod/tar/npm/curl/wget/nohup/setsid/crontab/
//      tee/touch/cp/ln/sed/install or a `>` redirect other than to /dev/null or `2>&1` (those commands get the default answer below).
//   7. Anything else: { code: 0, stdout: '', stderr: '' }.
// The simulated remote file system holds opts.existing (strings = exact normalised path, RegExp = tested against it)
// plus everything written with put / writeFile / mkdirp (and their parent directories). Normalised path: `~/` prefix
// for the fake home, `$HOME`, `${HOME}`.

const fs = require('fs');
const path = require('path');

const STUDIO_PRIVATE = '-----BEGIN OPENSSH PRIVATE KEY-----\nSTUDIOPRIVATEKEYMARKER7c1f\n-----END OPENSSH PRIVATE KEY-----\n';
const STUDIO_PUBLIC_BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIStudioPublicKeyMarker0a9d';
const STUDIO_PUBLIC = `ssh-ed25519 ${STUDIO_PUBLIC_BLOB} bracify-studio`;

const HEALTHY = {
    OS: 'Linux', ARCH: 'x86_64', LIBC: 'glibc', HOME_WRITABLE: '1',
    CURL: '/usr/bin/curl', WGET: '', TAR: '/usr/bin/tar', CRONTAB: '/usr/bin/crontab',
    UID: '1000', NODE: 'v22.12.0', PORT80: 'free', PORT443: 'free'
};

const FS_ACTION_WORDS = /\b(mkdir|mv|rm|chmod|tar|npm|curl|wget|nohup|setsid|crontab|tee|touch|cp|ln|sed|install)\b|>/;

function createKeyStore(overrides = {}) {
    const k = {
        privateKey: STUDIO_PRIVATE, publicKey: STUDIO_PUBLIC,
        privatePath: '/fake/home/.bracify/studio/id_ed25519', publicPath: '/fake/home/.bracify/studio/id_ed25519.pub',
        ...overrides
    };
    return { ensureKey: () => ({ ...k }), key: k };
}

function createFakeSsh(opts = {}) {
    const home = opts.home || '/home/fake';
    const fingerprint = opts.fingerprint || 'SHA256:FAKEFINGERPRINTaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const studio = opts.studioKey || { privateKey: STUDIO_PRIVATE, publicKey: STUDIO_PUBLIC };
    const state = {
        studioKeyAuthorized: !!opts.studioKeyAuthorized,
        runPidAlive: !!opts.runPidAlive,
        busyPorts: new Set((opts.busyPorts || []).map(Number)),
        diagnose: { ...HEALTHY, ...(opts.diagnose || {}) },
        rules: opts.rules || [],
        fsSet: new Set(),
        existing: opts.existing || []
    };
    const events = []; // { type: 'connect'|'exec'|'put'|'write'|'mkdirp'|'close', ... } in order
    const connects = [];
    const conns = [];

    const norm = (p) => String(p)
        .split(home).join('~').split('${HOME}').join('~').split('$HOME').join('~');
    const addPath = (p) => {
        let n = norm(p);
        state.fsSet.add(n);
        while (n.includes('/')) { n = n.slice(0, n.lastIndexOf('/')); if (n) state.fsSet.add(n); }
    };
    const exists = (p) => {
        const n = norm(p).replace(/\/+$/, '');
        if (state.fsSet.has(n)) return true;
        return state.existing.some(e => (e instanceof RegExp ? e.test(n) : e === n));
    };

    const echoForms = (cmd, truth) => {
        const strip = (s) => String(s).replace(/^['"]|['"]$/g, '');
        const ifm = cmd.match(/\bif\b[\s\S]*?\bthen\s+echo\s+(\S+?)\s*;\s*(?:else\s+echo\s+(\S+?)\s*;\s*)?fi/);
        if (ifm) {
            const out = truth ? strip(ifm[1]) : (ifm[2] !== undefined ? strip(ifm[2]) : '');
            return { code: 0, stdout: out ? out + '\n' : '', stderr: '' };
        }
        const a = cmd.match(/&&\s*echo\s+('[^']*'|"[^"]*"|[^\s;|&]+)/);
        const b = cmd.match(/\|\|\s*echo\s+('[^']*'|"[^"]*"|[^\s;|&]+)/);
        if (a || b) {
            if (truth) return { code: 0, stdout: a ? strip(a[1]) + '\n' : '', stderr: '' };
            if (b) return { code: 0, stdout: strip(b[1]) + '\n', stderr: '' };
            return { code: 1, stdout: '', stderr: '' };
        }
        return { code: truth ? 0 : 1, stdout: '', stderr: '' };
    };

    const answer = (cmd, stdin) => {
        const text = cmd + '\n' + (stdin || '');
        for (const r of state.rules) {
            const hit = r.match instanceof RegExp ? r.match.test(text) : text.includes(r.match);
            if (hit) return typeof r.result === 'function' ? r.result(cmd, stdin) : { code: 0, stdout: '', stderr: '', ...r.result };
        }
        if (text.includes('PORT80') && text.includes('PORT443') && text.includes('ARCH')) {
            return { code: 0, stdout: Object.entries(state.diagnose).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', stderr: '' };
        }
        if (/createServer|\.listen\(/.test(cmd)) {
            const m = cmd.match(/\b(\d{4,5})\b/);
            const port = m ? Number(m[1]) : NaN;
            return state.busyPorts.has(port) ? { code: 1, stdout: 'used\n', stderr: '' } : { code: 0, stdout: 'free\n', stderr: '' };
        }
        cmd = cmd.replace(/\s*\d?>&?\s*(\/dev\/null|\d)/g, '');
        if (!FS_ACTION_WORDS.test(cmd.replace(/kill -0/, ''))) {
            if (/kill\s+-0/.test(cmd) && /run\.pid/.test(cmd)) return echoForms(cmd, state.runPidAlive);
            const t = cmd.match(/(?:\btest|\[)\s+(!\s+)?-([efdsrx])\s+(?:'([^']*)'|"([^"]*)"|(\S+?))\s*(?:\]|&&|\|\||;|$)/);
            if (t) {
                const p = t[3] !== undefined ? t[3] : (t[4] !== undefined ? t[4] : t[5]);
                const truth = exists(p) !== !!t[1];
                return echoForms(cmd, truth);
            }
        }
        return { code: 0, stdout: '', stderr: '' };
    };

    const transport = {
        async connect(o) {
            const rec = { ...o };
            connects.push(rec);
            events.push({ type: 'connect', opts: rec });
            let ok = false;
            if (o.privateKey) ok = (o.privateKey === studio.privateKey && state.studioKeyAuthorized) || (opts.acceptedKeys || []).includes(o.privateKey);
            else if (o.password !== undefined && o.password !== '') ok = o.password === opts.password;
            if (!ok) throw new Error('All configured authentication methods failed');
            const conn = {
                fingerprint, closed: false,
                async exec(cmd, o2 = {}) {
                    if (conn.closed) throw new Error('connection closed');
                    const stdin = o2 && o2.stdin !== undefined ? String(o2.stdin) : undefined;
                    events.push({ type: 'exec', cmd: String(cmd), stdin });
                    const text = String(cmd) + '\n' + (stdin || '');
                    if (text.includes('authorized_keys') && text.includes(STUDIO_PUBLIC_BLOB)) state.studioKeyAuthorized = true;
                    const r = answer(String(cmd), stdin);
                    return { code: r.code, stdout: r.stdout || '', stderr: r.stderr || '' };
                },
                async put(localPath, remotePath) {
                    if (conn.closed) throw new Error('connection closed');
                    let content = null;
                    try { const st = fs.statSync(localPath); if (st.size < 1024 * 1024) content = fs.readFileSync(localPath); } catch { /* temp file gone */ }
                    events.push({ type: 'put', local: String(localPath), remote: String(remotePath), content });
                    addPath(remotePath);
                },
                async writeFile(remotePath, content, mode) {
                    if (conn.closed) throw new Error('connection closed');
                    const c = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
                    events.push({ type: 'write', remote: String(remotePath), content: c, mode });
                    if (c.includes(STUDIO_PUBLIC_BLOB) && String(remotePath).includes('authorized_keys')) state.studioKeyAuthorized = true;
                    addPath(remotePath);
                },
                async mkdirp(remotePath) {
                    if (conn.closed) throw new Error('connection closed');
                    events.push({ type: 'mkdirp', remote: String(remotePath) });
                    addPath(remotePath);
                },
                close() { conn.closed = true; events.push({ type: 'close' }); }
            };
            conns.push(conn);
            return conn;
        }
    };

    const execs = () => events.filter(e => e.type === 'exec');
    const isDiagnose = (e) => /PORT80/.test(e.cmd + (e.stdin || '')) && /PORT443/.test(e.cmd + (e.stdin || '')) && /ARCH/.test(e.cmd + (e.stdin || ''));
    return {
        transport, events, connects, conns, state, home, fingerprint, studio,
        execs,
        puts: () => events.filter(e => e.type === 'put'),
        writes: () => events.filter(e => e.type === 'write'),
        isDiagnose,
        // every command / stdin / written file as one searchable string per event
        texts: () => events.map(e => e.type === 'exec' ? e.cmd + '\n' + (e.stdin || '')
            : e.type === 'write' ? e.remote + '\n' + e.content
                : e.type === 'put' ? e.remote : e.type === 'mkdirp' ? e.remote : ''),
        // non-diagnose exec events
        actionExecs: () => execs().filter(e => !isDiagnose(e))
    };
}

module.exports = { createFakeSsh, createKeyStore, STUDIO_PRIVATE, STUDIO_PUBLIC, STUDIO_PUBLIC_BLOB, HEALTHY };

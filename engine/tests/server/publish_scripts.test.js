import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// Issue #105 part 2: unit tests of engine/server/publish/scripts.cjs (POSIX sh script builders) and of the input
// validation (publisher.validateInput). Spec: docs/ja/deployment.md "Studio から公開する".
//
// Interface assumed (documented for the implementation):
//   scripts.q(value)                      -> single-quoted sh word; any value (string/number) round-trips through sh
//   scripts.diagnose()                    -> sh script printing KEY=VALUE lines (see DIAG_KEYS)
//   scripts.parseDiagnose(stdout)         -> { KEY: 'value' } (lines without "=" ignored, CR trimmed, value kept verbatim)
//   scripts.installNode(arch)             -> script; arch is `uname -m` ('x86_64' | 'aarch64')
//   scripts.installEngine(hash)           -> script
//   scripts.swapApp(id)                   -> script
//   scripts.runScript(id, appPort, opts)  -> CONTENT of run.sh; opts = { nodePath, engineDir, domain }
//                                            (domain truthy => loopback binding + trusted proxy)
//   scripts.startOrRestart(id)            -> script
//   scripts.crontabEnsure(lines)          -> script; lines = array of crontab lines, each ending in a
//                                            `# bracify:<tag>` marker comment; each marker is present exactly once afterwards
//   scripts.caddyInstall(arch)            -> script
//   scripts.caddySite(id, domain, appPort)-> text of the Caddy site (contains the domain and reverse_proxy 127.0.0.1:<port>)
//   scripts.caddyReload()                 -> script
//   scripts.verify(appPort)               -> script
//   publisher.validateInput({ host, port, user, domain, projectId? }) -> { host, port:number, user, domain }
//        throws an Error with userSafe === true on bad input. port empty/undefined -> 22. domain empty -> ''.
//        DOMAIN IS NORMALISED TO LOWERCASE (not rejected): 'Example.COM' -> 'example.com'.

const require = createRequire(import.meta.url);
const scripts = require('../../server/publish/scripts.cjs');
const publisher = require('../../server/publish/publisher.cjs');

const findSh = () => {
    for (const cand of ['sh', 'C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) {
        const r = spawnSync(cand, ['-c', 'echo ok'], { encoding: 'utf8' });
        if (!r.error && r.status === 0 && r.stdout.trim() === 'ok') return cand;
    }
    return null;
};
const SH = findSh();
const shOpts = SH ? {} : { skip: 'no POSIX sh available' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-pub-scripts-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
let n = 0;
const writeTmp = (content) => { const f = path.join(tmp, `s${n++}.sh`); fs.writeFileSync(f, content, 'utf8'); return f; };
const runSh = (content, env = {}) => {
    const f = writeTmp(content);
    return spawnSync(SH, [f.replace(/\\/g, '/')], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
};
const syntaxOk = (content) => {
    const f = writeTmp(content);
    const r = spawnSync(SH, ['-n', f.replace(/\\/g, '/')], { encoding: 'utf8' });
    return { ok: r.status === 0, err: r.stderr };
};

// ---------------------------------------------------------------------------------------------
// q(): shell quoting
// ---------------------------------------------------------------------------------------------
test('#105 q() quotes any value so that sh reads it back unchanged', shOpts, () => {
    const values = ['plain', "it's", "'", "''", "a'b'c", '$HOME', '${HOME}', '`id`', '$(echo hi)', 'a b  c', 'line1\nline2',
        '\\', 'back\\slash\\n', ';rm -rf /', '&& echo x', '"dq"', '*', '~', '#c', '日本語 \' x', ' lead', 'trail ', '-n', '%s'];
    for (const v of values) {
        const out = runSh(`printf %s ${scripts.q(v)}`);
        assert.strictEqual(out.status, 0, JSON.stringify(v));
        assert.strictEqual(out.stdout, v, `round trip of ${JSON.stringify(v)}`);
    }
});

test('#105 q() of the empty string and of numbers is a non-empty quoted word', shOpts, () => {
    assert.ok(scripts.q('').length > 0, 'an empty value must still be one (empty) word');
    assert.strictEqual(runSh(`set -- ${scripts.q('')} x; echo $#`).stdout.trim(), '2', 'empty value stays an argument');
    assert.strictEqual(runSh(`printf %s ${scripts.q(8080)}`).stdout, '8080');
});

test('#105 q() leaves no unquoted shell metacharacter in the word', () => {
    // lexical check that does not need sh: a quote inside the value must be closed, escaped and re-opened
    const w = scripts.q("a'$(x)b");
    assert.ok(w.startsWith("'") && w.endsWith("'"), w);
    assert.ok(!/^[^']*\$\(/.test(w), 'the $( is only reachable inside single quotes');
});

// ---------------------------------------------------------------------------------------------
// diagnose + parser
// ---------------------------------------------------------------------------------------------
const DIAG_KEYS = ['OS', 'ARCH', 'LIBC', 'HOME_WRITABLE', 'CURL', 'WGET', 'TAR', 'CRONTAB', 'UID', 'NODE', 'PORT80', 'PORT443'];

test('#105 the diagnose script mentions every documented key', () => {
    const s = scripts.diagnose();
    assert.strictEqual(typeof s, 'string');
    for (const k of DIAG_KEYS) assert.ok(s.includes(k), `key ${k}`);
});

test('#105 the diagnose script is valid sh and prints every key as KEY=VALUE', shOpts, () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const s = scripts.diagnose();
    assert.ok(syntaxOk(s).ok, syntaxOk(s).err);
    const r = runSh(s, { HOME: home.replace(/\\/g, '/') });
    assert.strictEqual(r.status, 0, r.stderr);
    const parsed = scripts.parseDiagnose(r.stdout);
    for (const k of DIAG_KEYS) assert.ok(Object.prototype.hasOwnProperty.call(parsed, k), `printed ${k}: ${r.stdout}`);
    assert.ok(parsed.OS.length > 0, 'OS is uname -s');
    assert.ok(/^\d+$/.test(parsed.UID), `UID numeric: ${parsed.UID}`);
    assert.ok(['free', 'used'].includes(parsed.PORT80), `PORT80 free|used: ${parsed.PORT80}`);
    assert.ok(['free', 'used'].includes(parsed.PORT443), `PORT443 free|used: ${parsed.PORT443}`);
    assert.strictEqual(parsed.NODE, parsed.NODE.trim());
});

test('#105 parseDiagnose turns KEY=VALUE output into an object', () => {
    const out = 'OS=Linux\r\nARCH=x86_64\nLIBC=glibc 2.35\nNODE=\nnoise without equals\nPORT80=free\nCURL=/usr/bin/curl\n\n';
    assert.deepStrictEqual(scripts.parseDiagnose(out), {
        OS: 'Linux', ARCH: 'x86_64', LIBC: 'glibc 2.35', NODE: '', PORT80: 'free', CURL: '/usr/bin/curl'
    });
    assert.deepStrictEqual(scripts.parseDiagnose(''), {});
});

// ---------------------------------------------------------------------------------------------
// the other scripts
// ---------------------------------------------------------------------------------------------
test('#105 installNode picks the right tarball per CPU and verifies the checksum', () => {
    const x = scripts.installNode('x86_64');
    const a = scripts.installNode('aarch64');
    for (const s of [x, a]) {
        assert.ok(s.includes('nodejs.org/dist/latest-v22.x/SHASUMS256.txt'), 'official checksum list');
        assert.ok(s.includes('sha256sum'), 'checksum verified');
        assert.ok(s.includes('.bracify/node'), 'installed under ~/.bracify/node');
        assert.ok(/xz/.test(s) && /tar\.gz/.test(s), 'falls back to .tar.gz when xz is missing');
    }
    assert.ok(x.includes('x64') && !x.includes('arm64'));
    assert.ok(a.includes('arm64'));
});

test('#105 installEngine, swapApp, startOrRestart, verify, caddyReload contain the documented pieces', () => {
    const ie = scripts.installEngine('abcdef012345');
    assert.ok(ie.includes('abcdef012345') && ie.includes('.bracify/engine') && ie.includes('npm install') && ie.includes('--omit=dev'), ie);
    const sw = scripts.swapApp('my-site_1');
    assert.ok(sw.includes('my-site_1') && sw.includes('app.new') && sw.includes('app.old'), sw);
    const st = scripts.startOrRestart('my-site_1');
    for (const w of ['run.pid', 'node.pid', 'run.sh', 'kill']) assert.ok(st.includes(w), `${w} in startOrRestart`);
    assert.ok(/nohup|setsid/.test(st), 'starts the loop detached');
    const v = scripts.verify(8123);
    assert.ok(v.includes('127.0.0.1:8123'), v);
    assert.ok(/caddy/.test(scripts.caddyReload()));
    const ci = scripts.caddyInstall('aarch64');
    assert.ok(ci.includes('github.com') && ci.includes('.bracify/caddy') && /checksums/i.test(ci) && /sha(256|512)sum/.test(ci), ci);
    // Caddy's caddy_<v>_checksums.txt lists SHA-512 sums (128 hex characters), so sha256sum would never match
    assert.ok(ci.includes('sha512sum') && !ci.includes('sha256sum'), 'Caddy checksums are SHA-512');
    assert.ok(/arm64/.test(ci) && !/amd64/.test(ci));
    assert.ok(/amd64/.test(scripts.caddyInstall('x86_64')));
});

test('#105 every generated script is syntactically valid sh', shOpts, () => {
    const cases = {
        diagnose: scripts.diagnose(),
        installNodeX: scripts.installNode('x86_64'),
        installNodeA: scripts.installNode('aarch64'),
        installEngine: scripts.installEngine('abcdef012345'),
        swapApp: scripts.swapApp('p1'),
        run: scripts.runScript('p1', 8080, { nodePath: '/home/u/.bracify/node/bin/node', engineDir: '/home/u/.bracify/engine/abc', domain: '' }),
        runDomain: scripts.runScript('p1', 8081, { nodePath: 'node', engineDir: '/e', domain: 'example.com' }),
        startOrRestart: scripts.startOrRestart('p1'),
        crontab: scripts.crontabEnsure(['@reboot sh "$HOME/.bracify/sites/p1/run.sh" # bracify:p1']),
        caddyInstallX: scripts.caddyInstall('x86_64'),
        caddyInstallA: scripts.caddyInstall('aarch64'),
        caddyReload: scripts.caddyReload(),
        verify: scripts.verify(8080)
    };
    for (const [name, s] of Object.entries(cases)) {
        assert.strictEqual(typeof s, 'string', name);
        const r = syntaxOk(s);
        assert.ok(r.ok, `${name}: ${r.err}`);
    }
});

test('#105 run.sh without a domain: PORT, data dir, chosen node, restart loop; no proxy trust', () => {
    const s = scripts.runScript('p1', 8123, { nodePath: '/opt/mynode/bin/node', engineDir: '/home/u/.bracify/engine/abc123', domain: '' });
    assert.ok(/PORT=['"]?8123/.test(s), 'PORT');
    assert.ok(/BRACIFY_DATA_DIR=/.test(s) && s.includes('sites/p1/data'), 'data dir under sites/<id>/data');
    assert.ok(s.includes('/opt/mynode/bin/node'), 'uses the chosen node');
    assert.ok(s.includes('/home/u/.bracify/engine/abc123'), 'runs the uploaded engine');
    assert.ok(s.includes('start.cjs') && s.includes('sites/p1/app'), 'engine start.cjs on the published app folder');
    assert.ok(/\bwhile\b/.test(s), 'restart loop');
    assert.ok(s.includes('node.pid') && s.includes('site.log'), 'pid file and log');
    assert.ok(!/BRACIFY_TRUST_PROXY=['"]?1/.test(s), 'no proxy trust without a domain');
    assert.ok(!/BRACIFY_HOST=['"]?127\.0\.0\.1/.test(s), 'public interface without a domain');
});

test('#105 run.sh with a domain binds to loopback and trusts the proxy', () => {
    const s = scripts.runScript('p1', 8123, { nodePath: 'node', engineDir: '/e', domain: 'example.com' });
    assert.ok(/BRACIFY_HOST=['"]?127\.0\.0\.1/.test(s), 'BRACIFY_HOST=127.0.0.1');
    assert.ok(/BRACIFY_TRUST_PROXY=['"]?1/.test(s), 'BRACIFY_TRUST_PROXY=1');
    assert.ok(/PORT=['"]?8123/.test(s));
});

test('#105 the Caddy site proxies the domain to the app on loopback', () => {
    const s = scripts.caddySite('p1', 'example.com', 8123);
    assert.ok(s.includes('example.com'), s);
    assert.ok(/reverse_proxy\s+127\.0\.0\.1:8123/.test(s), s);
    const l = scripts.caddySite('p1', 'localhost', 8080);
    assert.ok(l.includes('localhost') && /reverse_proxy\s+127\.0\.0\.1:8080/.test(l));
});

test('#105 crontabEnsure adds each @reboot line once (marker comment) and keeps other entries', shOpts, () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'cron-'));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const fakeCrontab = [
        '#!/bin/sh',
        'F="$FAKE_CRON_FILE"',
        'if [ "$1" = "-l" ]; then',
        '  if [ -f "$F" ]; then cat "$F"; else echo "no crontab for user" >&2; exit 1; fi',
        'elif [ "$1" = "-" ]; then cat > "$F"',
        'else exit 2; fi',
        ''
    ].join('\n');
    fs.writeFileSync(path.join(bin, 'crontab'), fakeCrontab, { mode: 0o755 });
    const file = path.join(dir, 'cron.txt').replace(/\\/g, '/');
    const env = { PATH: bin.replace(/\\/g, '/') + path.delimiter + process.env.PATH, FAKE_CRON_FILE: file };
    const line1 = '@reboot sh "$HOME/.bracify/sites/p1/run.sh" # bracify:p1';
    const line2 = '@reboot "$HOME/.bracify/caddy/caddy" run --config "$HOME/.bracify/caddy/Caddyfile" # bracify:caddy';
    const script = scripts.crontabEnsure([line1, line2]);
    const count = (text, needle) => text.split('\n').filter(l => l.includes(needle)).length;

    // 1) no crontab yet
    let r = runSh(script, env);
    assert.strictEqual(r.status, 0, r.stderr);
    let cron = fs.readFileSync(file, 'utf8');
    assert.strictEqual(count(cron, '# bracify:p1'), 1);
    assert.strictEqual(count(cron, '# bracify:caddy'), 1);
    assert.ok(cron.split('\n').includes(line1), 'the line is stored verbatim ($HOME not expanded): ' + cron);
    assert.ok(cron.split('\n').includes(line2));

    // 2) again, and with a foreign entry present
    fs.writeFileSync(file, '0 3 * * * /usr/local/bin/backup.sh\n' + cron);
    r = runSh(script, env);
    assert.strictEqual(r.status, 0, r.stderr);
    r = runSh(script, env);
    assert.strictEqual(r.status, 0, r.stderr);
    cron = fs.readFileSync(file, 'utf8');
    assert.strictEqual(count(cron, '# bracify:p1'), 1, 'still once after repeated runs');
    assert.strictEqual(count(cron, '# bracify:caddy'), 1);
    assert.ok(cron.includes('0 3 * * * /usr/local/bin/backup.sh'), 'foreign entries are kept');

    // 3) another project adds its own marker without touching the first
    const other = scripts.crontabEnsure(['@reboot sh "$HOME/.bracify/sites/p2/run.sh" # bracify:p2']);
    r = runSh(other, env);
    assert.strictEqual(r.status, 0, r.stderr);
    cron = fs.readFileSync(file, 'utf8');
    assert.strictEqual(count(cron, '# bracify:p1'), 1);
    assert.strictEqual(count(cron, '# bracify:p2'), 1);
});

// ---------------------------------------------------------------------------------------------
// input validation
// ---------------------------------------------------------------------------------------------
const good = { host: 'example.com', port: 22, user: 'root', domain: '' };
const userSafe = (e) => e instanceof Error && e.userSafe === true && String(e.message).length > 0;
const bad = (over, label) => assert.throws(() => publisher.validateInput({ ...good, ...over }), userSafe, label || JSON.stringify(over));

test('#105 validateInput accepts IPv4, IPv6 and host names and returns the normalised target', () => {
    for (const host of ['203.0.113.10', '127.0.0.1', 'example.com', 'my-host.example.co.jp', 'localhost', 'srv1', '::1', '2001:db8::1', 'fe80::1']) {
        const r = publisher.validateInput({ ...good, host });
        assert.strictEqual(r.host, host, host);
    }
    const r = publisher.validateInput({ host: 'example.com', port: '2222', user: 'deploy_1', domain: 'Sub.Example.COM' });
    assert.deepStrictEqual({ host: r.host, port: r.port, user: r.user, domain: r.domain },
        { host: 'example.com', port: 2222, user: 'deploy_1', domain: 'sub.example.com' });
});

test('#105 validateInput defaults: empty port is 22, empty domain is an empty string', () => {
    for (const port of [undefined, '', null]) {
        const r = publisher.validateInput({ host: 'h.example', port, user: 'root' });
        assert.strictEqual(r.port, 22, String(port));
        assert.strictEqual(r.domain, '');
    }
});

test('#105 validateInput rejects hosts with shell metacharacters, spaces or option-like names', () => {
    for (const host of ['', ' ', 'a b', 'a;b', 'a|b', 'a&b', '$(id)', '`id`', "a'b", 'a"b', 'a\nb', 'a\\b', 'a/b', 'a>b', 'a<b',
        '-oProxyCommand=x', '-host', 'host name.example', 'ho$t', 'a*b', undefined, null, 42]) {
        bad({ host }, `host ${JSON.stringify(host)}`);
    }
});

test('#105 validateInput accepts only ports 1-65535', () => {
    for (const port of [1, 22, 2222, 65535, '1', '65535']) assert.doesNotThrow(() => publisher.validateInput({ ...good, port }), String(port));
    for (const port of [0, -1, 65536, 100000, 1.5, 'abc', '22a', '1e3', '0x16', NaN, '0', '65536', '2 2', {}]) bad({ port }, `port ${JSON.stringify(port)}`);
});

test('#105 validateInput accepts only users matching ^[a-z_][a-z0-9_.-]{0,31}$', () => {
    for (const user of ['root', 'ubuntu', 'deploy_1', 'a.b-c', '_svc', 'a'.repeat(32)]) assert.doesNotThrow(() => publisher.validateInput({ ...good, user }), user);
    for (const user of ['', 'Root', '1abc', 'a b', 'a;b', 'a'.repeat(33), '-x', '.x', 'x$', "x'y", 'a\nb', undefined]) bad({ user }, `user ${JSON.stringify(user)}`);
});

test('#105 validateInput: domains are lowercased; bad domains are rejected; localhost is allowed', () => {
    assert.strictEqual(publisher.validateInput({ ...good, domain: 'EXAMPLE.com' }).domain, 'example.com');
    for (const domain of ['example.com', 'sub.example.co.jp', 'localhost', 'xn--abc.example', 'a-b.example']) {
        assert.strictEqual(publisher.validateInput({ ...good, domain }).domain, domain);
    }
    for (const domain of ['a b', 'exa_mple.com', 'example.com/path', 'http://example.com', 'example.com:80', '*.example.com', '-a.com',
        'a..com', 'a.com.', 'a;b', 'a\nb', '$(id).com', "a'b.com", 'a'.repeat(64) + '.com', ('a.'.repeat(130)) + 'com']) {
        bad({ domain }, `domain ${JSON.stringify(domain)}`);
    }
});

test('#105 validateInput accepts only project ids matching ^[A-Za-z0-9_-]+$', () => {
    for (const projectId of ['abc', 'A_b-1', '1', 'my-site_2']) assert.doesNotThrow(() => publisher.validateInput({ ...good, projectId }), projectId);
    for (const projectId of ['', 'a b', 'a/b', 'a.b', '../x', 'a;b', 'x\n', "a'b", '$x', '日本']) bad({ projectId }, `projectId ${JSON.stringify(projectId)}`);
});

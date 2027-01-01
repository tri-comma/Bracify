'use strict';
// POSIX sh scripts that Studio runs on the user's own server over SSH (Issue #105, part 2).
// Pure functions: every script is a plain string, every interpolated value goes through q() (or dq() for $HOME based
// paths). The scripts use no bashisms; they only need a POSIX sh, coreutils, grep, awk, sed and tar.
// docs/ja/deployment.md "Studio から公開する" is the spec.

const CADDY_VERSION = '2.10.2';

// One single-quoted sh word. Any value (string / number) reads back unchanged.
const q = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";

// Double-quoted word for paths: $HOME is expanded by sh, everything else stays literal.
const dq = (value) => '"' + String(value)
    .replace(/[\\"`]/g, '\\$&')
    .replace(/\$(?!HOME\b|\{HOME\})/g, '\\$') + '"';

const archOf = (arch, map) => {
    const v = map[String(arch).trim()];
    if (!v) throw new Error(`Unsupported CPU: ${arch}`);
    return v;
};

// Wraps long downloads / installs in `timeout` when the server has it (falls back to running them plainly)
const TMO = (seconds) => `TMO=
if command -v timeout >/dev/null 2>&1 && timeout 5 true >/dev/null 2>&1; then TMO="timeout ${seconds}"; fi`;

// alive <pidfile> <text> [<text>]: the pid in the file is running and its command line contains both texts
const ALIVE = String.raw`alive() {
  p=$(cat "$1" 2>/dev/null)
  [ -n "$p" ] || return 1
  c=$(tr '\0' ' ' 2>/dev/null < "/proc/$p/cmdline")
  [ -n "$c" ] || return 1
  case "$c" in *"$2"*"$3"*) return 0;; esac
  return 1
}`;

// Caddy keeps everything it writes inside ~/.bracify/caddy
const CADDY_ENV = String.raw`XDG_DATA_HOME="$HOME/.bracify/caddy/data"
XDG_CONFIG_HOME="$HOME/.bracify/caddy/config"
export XDG_DATA_HOME XDG_CONFIG_HOME`;

const sites = (id) => `"$HOME/.bracify/sites/${id}"`;

// ---------------------------------------------------------------------------------------------
// Diagnosis: prints KEY=VALUE lines, changes nothing
// ---------------------------------------------------------------------------------------------
const diagnose = () => String.raw`
echo "OS=$(uname -s 2>/dev/null)"
echo "ARCH=$(uname -m 2>/dev/null)"
LIBC=glibc
if ls /lib/ld-musl-* /usr/lib/ld-musl-* >/dev/null 2>&1; then LIBC=musl
elif ldd --version 2>&1 | grep -qi musl; then LIBC=musl; fi
echo "LIBC=$LIBC"
HW=0
if [ -d "$HOME/.bracify" ]; then [ -w "$HOME/.bracify" ] && HW=1; else [ -w "$HOME" ] && HW=1; fi
echo "HOME_WRITABLE=$HW"
echo "CURL=$(command -v curl 2>/dev/null)"
echo "WGET=$(command -v wget 2>/dev/null)"
echo "TAR=$(command -v tar 2>/dev/null)"
echo "CRONTAB=$(command -v crontab 2>/dev/null)"
echo "UID=$(id -u 2>/dev/null)"
NODE_BIN=
if [ -x "$HOME/.bracify/node/bin/node" ]; then NODE_BIN="$HOME/.bracify/node/bin/node"; else NODE_BIN=$(command -v node 2>/dev/null); fi
NODE=
NPM=0
if [ -n "$NODE_BIN" ]; then
  NODE=$("$NODE_BIN" --version 2>/dev/null)
  if [ -x "$(dirname "$NODE_BIN")/npm" ] || command -v npm >/dev/null 2>&1; then NPM=1; fi
fi
echo "NODE=$NODE"
echo "NODE_BIN=$NODE_BIN"
echo "NPM=$NPM"
ours() {
  p=$(cat "$HOME/.bracify/caddy/caddy.pid" 2>/dev/null)
  [ -n "$p" ] && [ -r "/proc/$p/cmdline" ] && tr '\0' ' ' < "/proc/$p/cmdline" | grep -q caddy
}
port_state() {
  hex=$(printf '%04X' "$1")
  if cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v h="$hex" '$4 == "0A" { n = split($2, a, ":"); if (a[n] == h) f = 1 } END { exit f ? 0 : 1 }'; then
    if ours; then echo free; else echo used; fi
  else
    echo free
  fi
}
echo "PORT80=$(port_state 80)"
echo "PORT443=$(port_state 443)"
`;

// { KEY: 'value' } from KEY=VALUE lines; other lines are ignored
const parseDiagnose = (stdout) => {
    const out = {};
    for (const raw of String(stdout || '').split('\n')) {
        const m = raw.replace(/\r$/, '').match(/^([A-Za-z0-9_]+)=(.*)$/);
        if (m) out[m[1]] = m[2];
    }
    return out;
};

// ---------------------------------------------------------------------------------------------
// Node.js: official binary, checksum verified, extracted to a temp dir and moved into place
// ---------------------------------------------------------------------------------------------
const installNode = (arch) => {
    const a = archOf(arch, { x86_64: 'x64', aarch64: 'arm64' });
    return String.raw`
set -e
DEST="$HOME/.bracify/node"
BASE=https://nodejs.org/dist/latest-v22.x
mkdir -p "$HOME/.bracify"
TMP=$(mktemp -d "$HOME/.bracify/tmp-node.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
${TMO(600)}
get() {
  if command -v curl >/dev/null 2>&1; then $TMO curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1"; else $TMO wget -q -T 60 -O "$2" "$1"; fi
}
if command -v xz >/dev/null 2>&1; then EXT=tar.xz; TARFLAG=-xJf; else EXT=tar.gz; TARFLAG=-xzf; fi
get https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt "$TMP/SHASUMS256.txt"
LINE=$(grep -E "  node-v[0-9.]+-linux-${a}\.$EXT\$" "$TMP/SHASUMS256.txt" | head -n 1)
if [ -z "$LINE" ]; then echo "No Node.js ${a} download was found in the official checksum list" >&2; exit 1; fi
SUM=$(echo "$LINE" | awk '{print $1}')
NAME=$(echo "$LINE" | awk '{print $2}')
get "$BASE/$NAME" "$TMP/$NAME"
(cd "$TMP" && echo "$SUM  $NAME" | sha256sum -c - >/dev/null) || { echo "The checksum of the downloaded Node.js did not match" >&2; exit 1; }
mkdir "$TMP/x"
tar $TARFLAG "$TMP/$NAME" -C "$TMP/x"
set -- "$TMP"/x/node-v*
[ -x "$1/bin/node" ] || { echo "The downloaded Node.js archive has an unexpected layout" >&2; exit 1; }
rm -rf "$DEST"
mv "$1" "$DEST"
"$DEST/bin/node" --version
`;
};

// ---------------------------------------------------------------------------------------------
// Engine modules (the engine files are uploaded before; hash = folder name)
// ---------------------------------------------------------------------------------------------
const installEngine = (hash) => String.raw`
set -e
D="$HOME/.bracify/engine/${hash}"
cd "$D"
if [ -x "$HOME/.bracify/node/bin/node" ]; then NB="$HOME/.bracify/node/bin"; else NB=$(dirname "$(command -v node)"); fi
PATH="$NB:$PATH"
export PATH
command -v npm >/dev/null 2>&1 || { echo "npm was not found next to node" >&2; exit 1; }
npm_config_cache="$HOME/.bracify/npm-cache"
npm_config_update_notifier=false
npm_config_fund=false
export npm_config_cache npm_config_update_notifier npm_config_fund
${TMO(900)}
$TMO npm install --omit=dev --no-audit --no-fund
node -e "require('sqlite3')" || { echo "The SQLite module could not be loaded on this server" >&2; exit 1; }
touch "$D/.ready"
`;

// ---------------------------------------------------------------------------------------------
// App swap, run loop, start / restart, crontab
// ---------------------------------------------------------------------------------------------
const swapApp = (id) => String.raw`
set -e
S=${sites(id)}
rm -rf "$S/app.old"
if [ -d "$S/app" ]; then mv "$S/app" "$S/app.old"; fi
if ! mv "$S/app.new" "$S/app"; then
  if [ -d "$S/app.old" ]; then mv "$S/app.old" "$S/app"; fi
  echo "The new version could not be put in place; the previous one is kept" >&2
  exit 1
fi
`;

// CONTENT of run.sh: a restart loop. opts = { nodePath, engineDir, domain, allowCode (the fingerprint of the code that may run, #109) }
const runScript = (id, appPort, opts = {}) => {
    const { nodePath = 'node', engineDir, domain, allowCode } = opts;
    if (allowCode && !/^[0-9a-f]{64}$/.test(allowCode)) throw new Error('allowCode is not a fingerprint');
    const lines = [
        '#!/bin/sh',
        '# Written by Bracify Studio. Keeps the site running; Studio replaces this file on every publish.',
        `SITE=${sites(id)}`,
        'umask 077',
        'cd "$SITE" || exit 1',
        `PORT=${Number(appPort)}`,
        `BRACIFY_DATA_DIR="$HOME/.bracify/sites/${id}/data"`,
        'export PORT BRACIFY_DATA_DIR'
    ];
    if (domain) lines.push('BRACIFY_HOST=127.0.0.1', 'BRACIFY_TRUST_PROXY=1', 'export BRACIFY_HOST BRACIFY_TRUST_PROXY');
    lines.push(
        'echo $$ > "$SITE/run.pid"',
        'trap \'kill "$(cat "$SITE/node.pid" 2>/dev/null)" 2>/dev/null; exit 0\' TERM INT',
        'while true; do',
        `  ${dq(nodePath)} ${dq(engineDir + '/start.cjs')} "$HOME/.bracify/sites/${id}/app"${allowCode ? ` --allow-code=${allowCode}` : ''} >> "$SITE/site.log" 2>&1 &`,
        '  echo $! > "$SITE/node.pid"',
        '  wait $!',
        '  sleep 2',
        'done',
        ''
    );
    return lines.join('\n');
};

// Replace run.sh with run.sh.new (when present), stop the old loop and node, start the loop detached
const startOrRestart = (id) => String.raw`
umask 077
S=${sites(id)}
${ALIVE}
if [ -f "$S/run.sh.new" ]; then mv -f "$S/run.sh.new" "$S/run.sh"; fi
if alive "$S/run.pid" "$S/run.sh"; then kill "$(cat "$S/run.pid")" 2>/dev/null || true; fi
if alive "$S/node.pid" start.cjs "$S/app"; then kill "$(cat "$S/node.pid")" 2>/dev/null || true; fi
i=0
while alive "$S/node.pid" start.cjs "$S/app" && [ "$i" -lt 10 ]; do sleep 1; i=$((i+1)); done
if alive "$S/node.pid" start.cjs "$S/app"; then kill -9 "$(cat "$S/node.pid")" 2>/dev/null || true; fi
rm -f "$S/run.pid"
if command -v setsid >/dev/null 2>&1; then
  nohup setsid sh "$S/run.sh" </dev/null >>"$S/site.log" 2>&1 &
else
  nohup sh "$S/run.sh" </dev/null >>"$S/site.log" 2>&1 &
fi
sleep 1
exit 0
`;

const escapeBre = (s) => String(s).replace(/[.[\]*^$\\]/g, '\\$&');

// Each line must end in "# bracify:<tag>"; afterwards every tag is in the crontab exactly once. Other entries are kept.
// Exit codes: 0 done, 3 the current crontab could not be read (nothing written: a failed read is NOT an empty
// crontab, only "no crontab for <user>" is), 4 the new crontab could not be installed.
// legacy: tags of an earlier naming (bracify:<id>, bracify:caddy) whose lines are dropped too, so a reboot starts nothing twice
const crontabEnsure = (lines, legacy = []) => {
    const patterns = [];
    for (const tag of legacy) patterns.push(`-e ${q('# bracify:' + escapeBre(tag) + '[[:space:]]*$')}`);
    const adds = [];
    for (const line of lines) {
        const m = String(line).match(/# bracify:(\S+)\s*$/);
        if (!m) throw new Error('A crontab line needs a "# bracify:<tag>" marker');
        patterns.push(`-e ${q('# bracify:' + escapeBre(m[1]) + '[[:space:]]*$')}`);
        adds.push(`printf '%s\\n' ${q(line)} >> "$T"`);
    }
    return [
        'T=$(mktemp)',
        'E=$(mktemp)',
        "trap 'rm -f \"$T\" \"$T.2\" \"$E\"' EXIT",
        'crontab -l > "$T" 2> "$E"',
        'rc=$?',
        'if [ "$rc" -ne 0 ]; then',
        '  if grep -q "no crontab for" "$E"; then : > "$T"; else echo "The current crontab could not be read ($(head -n 1 "$E")); it was left untouched" >&2; exit 3; fi',
        'fi',
        `grep -v ${patterns.join(' ')} "$T" > "$T.2"`,
        'rc=$?',
        'if [ "$rc" -gt 1 ]; then echo "The current crontab could not be filtered; it was left untouched" >&2; exit 3; fi',
        'mv "$T.2" "$T"',
        ...adds,
        'if ! crontab - < "$T" 2> "$E"; then echo "The crontab could not be installed ($(head -n 1 "$E"))" >&2; exit 4; fi',
        ''
    ].join('\n');
};

// ---------------------------------------------------------------------------------------------
// HTTPS: Caddy
// ---------------------------------------------------------------------------------------------
const caddyInstall = (arch) => {
    const a = archOf(arch, { x86_64: 'amd64', aarch64: 'arm64' });
    const file = `caddy_${CADDY_VERSION}_linux_${a}.tar.gz`;
    const base = `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}`;
    return String.raw`
set -e
CD="$HOME/.bracify/caddy"
mkdir -p "$CD/sites"
if [ -x "$CD/caddy" ] && "$CD/caddy" version 2>/dev/null | grep -q "v${CADDY_VERSION}"; then echo "Caddy ${CADDY_VERSION} is already installed"; exit 0; fi
TMP=$(mktemp -d "$HOME/.bracify/tmp-caddy.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
${TMO(600)}
get() {
  if command -v curl >/dev/null 2>&1; then $TMO curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1"; else $TMO wget -q -T 60 -O "$2" "$1"; fi
}
get ${q(base + '/caddy_' + CADDY_VERSION + '_checksums.txt')} "$TMP/checksums.txt"
get ${q(base + '/' + file)} "$TMP/${file}"
SUM=$(grep " ${file}\$" "$TMP/checksums.txt" | awk '{print $1}' | head -n 1)
if [ -z "$SUM" ]; then echo "The Caddy release has no checksum for ${file}" >&2; exit 1; fi
(cd "$TMP" && echo "$SUM  ${file}" | sha512sum -c - >/dev/null) || { echo "The checksum of the downloaded Caddy did not match" >&2; exit 1; }
mkdir "$TMP/x"
tar -xzf "$TMP/${file}" -C "$TMP/x" caddy
chmod 755 "$TMP/x/caddy"
mv "$TMP/x/caddy" "$CD/caddy.new"
mv "$CD/caddy.new" "$CD/caddy"
"$CD/caddy" version
`;
};

// Text of ~/.bracify/caddy/sites/<id>.caddy
const caddySite = (id, domain, appPort) => `# Bracify site ${id}\n${domain} {\n\treverse_proxy 127.0.0.1:${Number(appPort)}\n}\n`;

const CADDYFILE = '# Written by Bracify Studio\n{\n\tskip_install_trust\n}\nimport sites/*.caddy\n';

// sites/<id>.caddy.new (uploaded before) becomes sites/<id>.caddy only when Caddy accepts the whole configuration;
// otherwise the previous file is restored (or the candidate removed). Exit 1 = rejected (for example the same
// domain is used by another project).
const caddyApply = (id) => String.raw`
CD="$HOME/.bracify/caddy"
${CADDY_ENV}
F="$CD/sites/${id}.caddy"
rm -f "$F.bak"
if [ -f "$F" ]; then cp "$F" "$F.bak"; fi
mv -f "$F.new" "$F"
if OUT=$("$CD/caddy" validate --config "$CD/Caddyfile" --adapter caddyfile 2>&1); then
  rm -f "$F.bak"
  exit 0
fi
if [ -f "$F.bak" ]; then mv -f "$F.bak" "$F"; else rm -f "$F"; fi
echo "$OUT" | tail -n 6 >&2
exit 1
`;

// The project has no domain any more: drop its Caddy site and reload Caddy
const caddyRemoveSite = (id) => String.raw`
CD="$HOME/.bracify/caddy"
${CADDY_ENV}
${ALIVE}
rm -f "$CD/sites/${id}.caddy" "$CD/sites/${id}.caddy.new" "$HOME/.bracify/sites/${id}/domain"
if alive "$CD/caddy.pid" caddy; then
  "$CD/caddy" reload --config "$CD/Caddyfile" --adapter caddyfile 2>&1 || { echo "Caddy could not reload without this site" >&2; exit 1; }
fi
exit 0
`;

// Start Caddy with its own restart loop, or reload its configuration when it already runs
const caddyReload = () => String.raw`
umask 077
CD="$HOME/.bracify/caddy"
${CADDY_ENV}
${ALIVE}
cat > "$CD/run.sh.new" <<'EOF'
#!/bin/sh
umask 077
CD="$HOME/.bracify/caddy"
XDG_DATA_HOME="$CD/data"
XDG_CONFIG_HOME="$CD/config"
export XDG_DATA_HOME XDG_CONFIG_HOME
cd "$CD" || exit 1
echo $$ > "$CD/run.pid"
trap 'kill "$(cat "$CD/caddy.pid" 2>/dev/null)" 2>/dev/null; exit 0' TERM INT
while true; do
  "$CD/caddy" run --config "$CD/Caddyfile" --adapter caddyfile >> "$CD/caddy.log" 2>&1 &
  echo $! > "$CD/caddy.pid"
  wait $!
  sleep 3
done
EOF
mv -f "$CD/run.sh.new" "$CD/run.sh"
if alive "$CD/caddy.pid" caddy; then
  "$CD/caddy" reload --config "$CD/Caddyfile" --adapter caddyfile 2>&1 || { echo "Caddy did not accept the new configuration" >&2; tail -n 15 "$CD/caddy.log" >&2; exit 1; }
else
  rm -f "$CD/run.pid"
  if command -v setsid >/dev/null 2>&1; then
    nohup setsid sh "$CD/run.sh" </dev/null >>"$CD/caddy.log" 2>&1 &
  else
    nohup sh "$CD/run.sh" </dev/null >>"$CD/caddy.log" 2>&1 &
  fi
  i=0
  while [ "$i" -lt 15 ]; do
    if alive "$CD/caddy.pid" caddy; then sleep 2; if alive "$CD/caddy.pid" caddy; then exit 0; fi; fi
    sleep 1; i=$((i+1))
  done
  echo "Caddy did not start" >&2
  tail -n 15 "$CD/caddy.log" >&2
  exit 1
fi
`;

// ---------------------------------------------------------------------------------------------
// Verification on the server itself
// ---------------------------------------------------------------------------------------------
const verify = (appPort, id) => String.raw`
URL=http://127.0.0.1:${Number(appPort)}/
S=${id ? sites(id) : ''}
${ALIVE}
i=0
while [ "$i" -lt 20 ]; do
  ok=0
  if command -v curl >/dev/null 2>&1; then
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$URL" 2>/dev/null)
    if [ -n "$code" ] && [ "$code" != 000 ]; then ok=1; fi
  else
    wget -q -O /dev/null -T 3 "$URL" 2>/dev/null
    rc=$?
    if [ "$rc" -eq 0 ] || [ "$rc" -eq 8 ]; then ok=1; fi
  fi
  if [ "$ok" -eq 1 ]; then
    if [ -z "$S" ] || alive "$S/node.pid" start.cjs "$S/app"; then echo answered; exit 0; fi
  fi
  i=$((i+1))
  sleep 1
done
echo "The site did not answer at $URL (or the answer does not come from this site)" >&2
exit 1
`;

// Add Studio's public key to ~/.ssh/authorized_keys once
const installAuthorizedKey = (publicKey) => {
    const key = String(publicKey).replace(/[\r\n]+/g, ' ').trim();
    return String.raw`
set -e
umask 077
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
F="$HOME/.ssh/authorized_keys"
touch "$F"
chmod 600 "$F"
KEY=${q(key)}
if ! grep -qxF "$KEY" "$F"; then
  if [ -s "$F" ] && [ -n "$(tail -c 1 "$F")" ]; then echo >> "$F"; fi
  printf '%s\n' "$KEY" >> "$F"
fi
`;
};

// Private folders, created early (after the diagnosis)
const setupDirs = (id) => String.raw`
umask 077
mkdir -p "$HOME/.bracify/sites/${id}/data"
chmod 700 "$HOME/.bracify" "$HOME/.bracify/sites" "$HOME/.bracify/sites/${id}" "$HOME/.bracify/sites/${id}/data"
for f in "$HOME/.bracify/sites/${id}/data"/data.db* "$HOME/.bracify/sites/${id}/site.log"; do
  if [ -f "$f" ]; then chmod 600 "$f"; fi
done
exit 0
`;

// data.db.new (uploaded before) becomes data.db only when there is no data.db: an existing one is never overwritten
const placeData = (id) => String.raw`
D="$HOME/.bracify/sites/${id}/data"
chmod 600 "$D/data.db.new"
if ln "$D/data.db.new" "$D/data.db" 2>/dev/null; then
  rm -f "$D/data.db.new"; echo placed
elif [ -e "$D/data.db" ]; then
  rm -f "$D/data.db.new"; echo kept
elif mv -n "$D/data.db.new" "$D/data.db" 2>/dev/null && [ -e "$D/data.db" ]; then
  echo placed
else
  echo "The data could not be put in place" >&2
  exit 1
fi
exit 0
`;

// Is the stored app port taken by something that is not this site? (prints used | own | free)
const portCheck = (id, port) => String.raw`
# PORTCHECK
S=${sites(id)}
${ALIVE}
hex=$(printf '%04X' ${Number(port)})
if cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v h="$hex" '$4 == "0A" { n = split($2, a, ":"); if (a[n] == h) f = 1 } END { exit f ? 0 : 1 }'; then
  if alive "$S/node.pid" start.cjs "$S/app"; then echo own; else echo used; fi
else
  echo free
fi
exit 0
`;

// Remove engine folders (12 hex characters) that no site's run.sh uses any more; keep is the one just published
const pruneEngines = (keep) => String.raw`
E="$HOME/.bracify/engine"
for d in "$E"/*; do
  [ -d "$d" ] || continue
  n=$(basename "$d")
  case "$n" in *[!0-9a-f]*) continue;; esac
  [ "$(printf %s "$n" | wc -c)" -eq 12 ] || continue
  [ "$n" = ${q(keep)} ] && continue
  used=0
  for r in "$HOME"/.bracify/sites/*/run.sh; do
    if [ -f "$r" ] && grep -qF "/engine/$n/" "$r"; then used=1; break; fi
  done
  if [ "$used" -eq 0 ]; then rm -rf "$d"; fi
done
exit 0
`;

module.exports = {
    CADDY_VERSION, CADDYFILE,
    q, dq, diagnose, parseDiagnose, installNode, installEngine, swapApp, runScript, startOrRestart,
    crontabEnsure, caddyInstall, caddySite, caddyReload, caddyApply, caddyRemoveSite, verify, installAuthorizedKey,
    setupDirs, placeData, portCheck, pruneEngines
};

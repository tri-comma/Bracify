# テスト仕様書: Studio を展開して起動するだけの zip で配布する（#116）

## 1. 目的と対象

配布物の zip に要る物だけが入り、Node.js の無い PC で「展開して起動するだけ」で使えること、余計な物や壊れた Studio がビルドで必ず止まること、Release の流れと案内の文章が安全で正しいことを確かめる。

- 期待結果のもと: 合意済みの仕様（以下「仕様」。節番号は仕様のもの。14 章が最新で優先）、#116、`docs/ja/concept.md`。実装から写していない（コマンドの引数とファイル名だけは実装に合わせた）。
- 細かい場合分けは `scripts/package/tests` の自動テストで見る。この仕様書は、自動テストがそろっていることと、代表の例を**本物の zip** で確かめる。
- 対象外: 証明書による署名と公証、アイコン、更新の通知、Linux 向けの配布、Studio の画面そのものの動作（[#129 の仕様書](./issue-129.md)）。

合否: 3〜8 節がすべて期待どおりなら、この PR は合格。9 節は Release を公開する前に人が確かめる。

## 2. 前提と手順

Linux x64、Node.js 22.12 以上、`xvfb-run`・`zip`・`unzip`・`python3`（PyYAML）・`openssl`・`curl`・`setpriv`、日本語フォント、空き容量 10GB、root、ネット接続。`/dev/null` は、だれでも書き込めること（`stat -c %a /dev/null` が 666。A-07 で使う）。bash の 1 つの端末で行う。書き込みはすべて `$W` の中。`$R`・本物のホーム・本物のキャッシュは消さない。4870・9230・9333 番のポートを使う。

```bash
export R=/home/user/Bracify WANT=<PR の先頭のコミット>
[ "$(git -C $R rev-parse HEAD)" = "$WANT" ] || echo "対象のコミットが違う。ここで止める"
W=$(mktemp -d) || exit; chmod 755 "${W:?}"; export W TMPDIR="$W/tmp" C="$W/clone" E="$W/empty" P=4870 PID=
export S="$W/サイト 1" B=http://localhost:$P NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
mkdir -p "$TMPDIR" "$E" "$W/log" "$W/展開 先" "$W/node-home" "$S/_sys/data" && cd "$W"      # $R の中では作業しない
snap() { (cd "$1" 2>/dev/null || { echo なし; exit; }; find . -printf '%y %p %l\n' | sort; find . -type f -exec sha256sum {} + | sort -k2); }
real() { snap ~/.bracify; snap ~/.config/@bracify; git -C $R status --short; }; real > $W/log/real.0

git clone -q $R $C && (cd $C && npm ci) && cp -a $C $W/base        # base は、ビルドする前のきれいな複製
fork() { cp -a "$W/base" "$W/$1" && cd "$W/$1"; }                  # 項目ごとに新しい複製を作って入る（失敗したら先へ進まない）。終わったら: cd $W; rm -rf "${W:?}/<名前>"
(cd $C && npm run package) 2>&1 | tee $W/log/z01.txt; echo "rc=${PIPESTATUS[0]}"     # Z-01
V=$(node -p "require('$C/gui/package.json').version"); Z=$C/dist/package/Bracify-Studio-$V-linux-x64.zip
unzip -q "$Z" -d "$W/展開 先"; export T="$W/展開 先/Bracify-Studio-$V"; export N="$T/resources" EXE="$T/bracify-studio"; snap "$T" > $W/log/t.0

try() { # try check|smoke <ID> <変更>: 写しに変更を 1 つ加え、同じ名前の zip にして検査する。$M は一番上、$Q は resources。出力は $W/log/<ID>.txt
  local d="${W:?}/mut/$2" m z; m="$d/in/$(basename "$T")"; z="$d/$(basename "$Z")"; mkdir -p "$d/in"; cp -a "$T" "$d/in/"
  if M="$m" Q="$m/resources" bash -ec "$3" && (cd "$d/in" && zip -qry0 "$z" .); then
    (cd $C && node scripts/package/$1.mjs "$z") > "$W/log/$2.txt" 2>&1; echo "$2 rc=$?"; else echo "$2 変更に失敗（やり直す）"; fi; rm -rf "$d"; }
par() { while [ "$(jobs -rp | wc -l)" -ge 4 ]; do sleep 0.5; done; "$@" & }          # 4 つまで並列

echo '[{"id":"n1","title":"最初"}]' > "$S/_sys/data/memo.json"
cat > "$S/index.html" <<'HTML'
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>確認</title><link data-t-source="memo" href="_sys/data/memo.json"></head><body><ul><li data-t-list="memo">{memo.title}</li></ul><form method="POST" action="/_sys/data/memo.json"><input name="title" required><button>保存</button></form></body></html>
HTML
busy() { (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null && echo "$1 番は使用中。空けてからやり直す"; }
up() { busy $P && return 1; env -i HOME="$W/node-home" PATH="$E" ELECTRON_RUN_AS_NODE=1 "$EXE" "$N/node_modules/@bracify/engine/start.cjs" "$S" $P --dev > "$W/log/app.txt" 2>&1 & PID=$!
  for i in $(seq 60); do curl -s -o /dev/null $B/ && break; sleep 0.5; done; kill -0 $PID || { echo 起動に失敗; PID=; return 1; }; }
down() { [ -z "$PID" ] || { kill $PID; wait $PID 2>/dev/null; PID=; }; }
list() { curl -s $B/ | grep -o '<li>[^<]*'; }
export -f busy up down list
awk '/^```js gui.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-116.md > $W/gui.cjs
```

順番: 上の準備 → 3 節 → 5 節 → 6 節（1 つずつ）→ 4 節（並列）→ 残り。7・8 節は別の端末や別の人が同時に進めてよい。全体で 1 時間以内が目安。最後に後片付けをする。

```bash
down; wait; real | diff $W/log/real.0 - && echo 本物のデータとリポジトリは元のまま     # Z-09
cd / && rm -rf "${W:?}"
```

## 3. 配布物の中身とビルド（Z）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| Z-01 | 2 節のビルドの記録を見る | `npm ci` と `npm run package` が成功する（`xvfb-run` を外から付けない）。build → check → smoke の順で、smoke は 6 項目すべてが出る。`HOME` が `/root` なら、短いので探さないと表示される。`git -C $C status --short` は、ビルド前の複製（`git -C $W/base status --short`）と同じ（`npm ci` が `cli/index.js` に実行権限を付けるので、空にはならない） | 6, 14 |
| Z-02 | `ls "$W/展開 先"`、`ls -A "$T"`、`ls "$N"` | 一番上は `Bracify-Studio-<版>/` だけ。中に実行ファイルとライセンスの 4 ファイル。`resources` に `app`・`studio`・`node_modules` があり、`app.asar` と `engine` は無い。`stat -c %a "$T"` は 755（ほかの利用者も起動できる） | 2.2 |
| Z-03 | `mkdir $W/head; git -C $C archive HEAD gui engine studio \| tar x -C $W/head` と、`app`・`studio`・`node_modules/@bracify/engine` を `diff -r` で比べる | 差は、テストのフォルダとファイル・`.` で始まるもの・`app/node_modules` と、`app/package.json`（`scripts`・`devDependencies` などが無い。`name` は `@bracify/gui` のまま）だけ | 2.4, 14 |
| Z-04 | `find "$T"` で、`@bracify/engine` のフォルダ ／ `*.node` ／ `.env*` `.git*` `.npmrc` `.DS_Store` `*.db` `*.sqlite*` `*.log` `*.pem` `*.key` `*.ppk` `session.key` `tests` を探す。`(cd "$N/node_modules/sqlite3" && find . -type f)` | 1 つ ／ `node_sqlite3.node` の 1 つ ／ 0 件。`sqlite3` は `lib/`・`LICENSE`・`package.json`・`build/Release/node_sqlite3.node` だけ | 2.4, 2.5 |
| Z-05 | `ls "$N/node_modules" "$N/app/node_modules"` で `socket.io` `node-addon-api` `prebuild-install` `tar` `node-gyp` `cpu-features` `nan` `electron` と、`bindings` `ssh2` `jsdom` `express` を探す | 前の 8 つは無い。後の 4 つはある | 2.4 |
| Z-06 | `grep -rlaiF "$C" "$N/app" "$N/studio" "$N/node_modules" "$T/LICENSE.txt" "$T/THIRD-PARTY-NOTICES.txt"` | 0 件。Electron の配布物のファイルは対象外 | 2.5 |
| Z-07 | 改行の設定・未追跡・変更中をまとめて見る: `git clone -q -c core.autocrlf=true $R $W/z07 && cp -a $W/base/node_modules $W/z07/ && cd $W/z07`。`echo A=1 > gui/.env; echo x > gui/memo.txt; echo x > studio/data.db; echo '/* x */' >> studio/common.css` → `node scripts/package/build.mjs`。zip を展開し、`app`・`studio`・`@bracify/engine` を `$N` と `diff -r`。最後に `cd $W; rm -rf "${W:?}/z07"` | 成功する。コミットしていない変更は配布物に入らないと表示される。差は 0（足した物が無く、改行も同じ） | 2.4, 6 |
| Z-08 | `cmp "$T/LICENSE.txt" $C/LICENSE`。`ez=$(find ~/.cache/electron -name 'electron-v45.*-linux-x64.zip' \| head -1)` として、`unzip -p "$ez" LICENSE \| cmp - "$T/LICENSE.electron.txt"`、`LICENSES.chromium.html` も同じ。`$N` の全パッケージ（`@bracify/*` を除く）の名前と版を `THIRD-PARTY-NOTICES.txt` と照らす | どれも同じ内容。過不足が無く、1 件ごとに名前・版・ライセンスと、本文か配布元がある（著者は、あれば）。空欄や `undefined` が無い | 2.6 |
| Z-09 | 2 節の最後の `real` の比較 | 差が無い（ビルドの中の smoke も、本物のホームに触れない） | 6 |

## 4. 違反と版の不一致でビルドが止まること（K）

`par try check K-02a 'echo A=1 > "$Q/app/.env"'` の形で実行し、最後に `wait` する（同じ行の中は a・b・c… と分ける）。「失敗」は、`rc` が 0 以外で、かつ、混ぜた物のパスか名前が `$W/log/<ID>.txt` にあること。

| ID | 手順 | 期待結果 |
|---|---|---|
| K-01 | `npm run test:package`（`$C` で） | 失敗 0（飛ばされるのは、ほかの OS 用だけ）。名前から次が読める: 秘密鍵の本体と入力例の区別、絶対パスの各書き方、短いホーム、余分・不足・版の違うパッケージ、最上位と `resources` の既知の名前、Windows の 150 文字、リンク、ライセンス、切る枝、タグと版、release ジョブ |
| K-02 | a: `echo A=1 > "$Q/app/.env"` ／ b: `echo x > "$Q/studio/data.db"` ／ c: `echo x > "$Q/memo.txt"` ／ d: `echo x > "$M/.DS_Store"` | どれも失敗 |
| K-03 | a: `openssl genpkey -algorithm ed25519 > "$Q/node_modules/express/note.txt"` ／ b: `echo "$C/x" >> "$Q/node_modules/sqlite3/build/Release/node_sqlite3.node"` | どれも失敗（拡張子でなく中身で見つける） |
| K-04 | a: `rm -r "$Q/node_modules/bindings"` ／ b: `rm "$Q/node_modules/@bracify/engine/server/auth.cjs"` ／ c: `echo >> "$Q/app/main.js"` | どれも失敗 |
| K-05 | `echo "$C/x" >> "$M/LICENSES.chromium.html"` | 絶対パスの違反にはならない |
| K-06 | `fork k06 && GITHUB_REF_TYPE=tag GITHUB_REF_NAME=v9.9.9 npm run package` ／ `build.mjs` を `process.exit(0)`、`check.mjs` を `process.exit(1)` だけにして `npm run package` | ビルドの前に失敗し、両方の版が出る ／ 0 以外で終わり、smoke に進まない |
| K-07 | `fork k07 && { npm uninstall socket.io -w gui --package-lock-only --ignore-scripts; git commit -qam x; node scripts/package/build.mjs; npm run test:package; }`。続けて `echo "require('tar')" >> gui/main.js` で `npm run test:package` | 警告に `socket.io` が出るが、ビルドもテストも成功する ／ 切った名前を直接読み込んだので失敗する |
| K-08 | `fork k08` の `node_modules/electron/checksums.json` で Linux x64 の zip の値を 1 文字変え、`mkdir $W/ec; XDG_CACHE_HOME=$W/ec node scripts/package/build.mjs`（**本物のキャッシュは消さない**） | チェックサムの違いで失敗する |

## 5. Node.js の無い状態で使えること（A）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| A-01 | `env -i PATH="$E" "$(command -v bash)" -c 'command -v node'`。`up` の後 `list` | `node` は無い。`最初` が出る。空白と日本語のフォルダでも動く | 6 |
| A-02 | `curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: text/html' --data-urlencode 'title=二件目' $B/_sys/data/memo.json` → `down` → `up` → `list` → `down` | `302`。`二件目` と `最初` が両方ある | 6 |
| A-03 | 下の「ネット接続なし」 | `二件目` と `最初` が出る | 11 の 4 |
| A-04 | 下の「画面」の 1 回目 | 最後に `OK`。一覧 → New project → 名前を入れて場所を選ぶ → プレビュー開始 → 表示 → 終了まで進み、終了後にプレビューが残らない。`$W/home1/作った サイト/index.html` がある | 14 |
| A-05 | `$W/home1` の画像 3 枚（`list`・`project`・`again`）を見る | 文字化けや空白の画面でない。一覧の画面が最初に出る。`again` に、作ったプロジェクトがある | 14 |
| A-06 | `find $W/home1 -maxdepth 4 -not -path '*/サイト*'`（A-04 の後） | Studio のデータは `.bracify/studio`。`userData` は `.config/@bracify/gui`。`.config` に `Bracify Studio` や `bracify-studio` という名前のフォルダは無い | 2.2, 14 |
| A-07 | 下の「画面」の 2 回目（一般の利用者。配布物に書き込めない） | 最後に `OK`。A-04 と同じことができる | 3, 14 |
| A-08 | `snap "$T" \| diff $W/log/t.0 -` | 差が無い（配布物の中には何も書かない） | 3, 14 |
| A-09 | 入れ替えの代わりに、zip を `$W/new` に展開し、`EXE` をそちらにして `node $W/gui.cjs $W/home1 again` | `OK`。A-04 で作ったプロジェクトが一覧に残っている | 3 |

フォルダを選ぶ OS の画面は自動で操作できないので、`gui.cjs` が、動いている Studio の `showOpenDialog` だけを外から（`--inspect`）差し替える。配布物は変えない。本物の画面は M-05 で見る。

```bash
# ネット接続なし（A-03）。自分の中だけの通信（lo）を動かしてから、起動と表示の両方を中で行う
unshare -rn bash -c 'python3 -c "import fcntl,socket,struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack(\"16sH14x\", b\"lo\", 65))"
  curl -s -m 5 https://github.com > /dev/null && echo "外につながっている（やり直す）"; up && list; down'
# 画面: 1 回目（A-04）、2 回目（A-07。nobody で動かす。配布物は root の物で、書き込めない）
mkdir $W/home1 $W/home2; chown 65534:65534 $W/home2; node $W/gui.cjs $W/home1
nb="setpriv --reuid=65534 --regid=65534 --clear-groups"; $nb touch "$T/x" && echo "書き込めてしまう（やり直す）"
TMPDIR=$W/home2 $nb "$(command -v node)" $W/gui.cjs $W/home2
```

```js gui.cjs
// node gui.cjs <ホームにする空のフォルダ> [again]。again は、作ったプロジェクトが一覧にあることだけを見る
const { spawn } = require('child_process'), fs = require('fs'), path = require('path');
const [, , home, again] = process.argv, NAME = '作った サイト', { EXE, E } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (port, p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
const call = (url, method, params = {}) => new Promise((ok, ng) => {
  const ws = new WebSocket(url); ws.onerror = ng; ws.onclose = () => ok();
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id === 1) { ok(m.result); ws.close(); } };
});
const until = async (what, f) => {
  for (const end = Date.now() + 40000; Date.now() < end; await sleep(300)) { const v = await Promise.resolve().then(f).catch(() => 0); if (v) return v; }
  throw new Error('時間切れ: ' + what);
};
const page = async () => (await get(9333, '/json/list')).find((t) => t.type === 'page' && t.title).webSocketDebuggerUrl;
const js = async (expression) => (await call(await page(), 'Runtime.evaluate', { expression, returnByValue: true })).result.value;
const click = (what, sel) => until(what, () => js(`(() => { const e = document.readyState === 'complete' && document.querySelector('${sel}'); if (e) e.click(); return !!e; })()`));
const shot = async (n) => fs.writeFileSync(path.join(home, n + '.png'), (await call(await page(), 'Page.captureScreenshot')).data, 'base64');
async function studio(job) {
  for (const p of [9230, 9333]) if (await fetch(`http://127.0.0.1:${p}/`).then(() => 1, () => 0)) throw new Error(`${p} 番は使用中`);
  const env = { ...process.env, HOME: home }; delete env.XDG_CONFIG_HOME;
  const p = spawn('xvfb-run', ['-a', '/usr/bin/env', `PATH=${E}`, EXE, '--no-sandbox', '--inspect=9230', '--remote-debugging-port=9333'], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', code; p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d); p.on('exit', (c) => { code = c; });
  try {
    await until('一覧の画面', () => js(`!!document.querySelector('a[href="new.html"]')`));
    await job();
    await call((await get(9333, '/json/version')).webSocketDebuggerUrl, 'Browser.close');
    await until('終了', () => code !== undefined);
    if (code !== 0 || /Uncaught Exception|Cannot find module/.test(out)) throw new Error(`終了コード ${code}\n${out}`);
  } catch (e) { console.log(out); throw e; } finally { if (code === undefined) process.kill(-p.pid); }
}
const inList = async () => { await until('一覧に残っていること', () => js(`document.body.innerText.includes('${NAME}')`)); await shot('again'); };
(async () => {
  let url;
  if (!again) await studio(async () => {
    await shot('list');
    const main = (await get(9230, '/json/list'))[0].webSocketDebuggerUrl;
    await call(main, 'Runtime.evaluate', { includeCommandLineAPI: true, expression: `require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(home)}] })` });
    await click('New project', 'a[href="new.html"]');
    await until('名前の欄', () => js(`(() => { const e = document.querySelector('#name'); if (e) e.value = '${NAME}'; return !!e; })()`));
    await click('作る', 'form[action="/_sys/studio/projects/create"] button');
    await until('プロジェクトの画面', () => js(`location.pathname === '/project.html'`));
    if (!fs.existsSync(path.join(home, NAME, 'index.html'))) throw new Error('index.html が無い');
    await click('プレビュー開始', 'form[action="/_sys/server/start"] button');
    url = await until('プレビューの URL', () => js(`[...document.querySelectorAll('a[target="_blank"]')].find((a) => /^(localhost|127\\.0\\.0\\.1)$/.test(a.hostname) && a.origin !== location.origin)?.href`));
    const r = await fetch(url); if (r.status !== 200 || !(await r.text()).includes('<html')) throw new Error('プレビューが出ない');
    await shot('project');
  });
  if (url) await until('プレビューが残らないこと', () => fetch(url).then(() => 0, () => 1));
  await studio(inList);
  console.log('OK');
})().catch((e) => { console.log('NG', e.message); process.exit(1); });
```

## 6. 壊れた Studio を smoke が見逃さないこと（S）

`try smoke S-01 'rm "$Q/app/server.js"'` の形で 1 つずつ実行する（中身の検査は通さない）。「失敗」は、`rc` が 0 以外で、**どこまで進んだか（1〜6）と理由が出力から分かること**。壊した物の名前が出る必要は無い。始める前に `sleep 9999 & other=$!` を動かし、`ls -A $TMPDIR > $W/log/tmp.0` を取り、終わったら `kill $other` で止める。

| ID | 壊し方 | 期待結果 |
|---|---|---|
| S-01 | `rm "$Q/app/server.js"` | 4 で失敗。理由: `Cannot find module`、または画面が出ないままの時間切れ |
| S-02 | `echo "setInterval(() => {}, 1000)" > "$Q/app/main.js"`（画面を作らない） | 4 で失敗。理由: 時間切れ。固まらない |
| S-03 | `sed -i "1i setTimeout(() => process.exit(0), 5000);" "$Q/app/main.js"` | 4 か 5 で失敗。理由: 途中終了 |
| S-04 | `rm "$Q/node_modules/sqlite3/build/Release/node_sqlite3.node"` | 1 か 2 で失敗。理由: 保存できない、またはモジュールが読めない |
| S-05 | `rm "$Q/studio/project.html"` | 5 で失敗。理由: プレビューの開始まで進めない |
| S-06 | `sed -i "1i require(\"fs\").writeFileSync(__dirname + \"/written.txt\", \"x\");" "$Q/app/main.js"` | 6 で失敗。理由: 展開したフォルダに増えたファイルの名前 |
| S-07 | S-01〜S-06 の後に `ps -eo pid,args \| grep -E 'bracify-studio\|Xvfb\|start.cjs' \| grep -vE 'grep\|defunct'`、`kill -0 $other`、`ls -A $TMPDIR \| diff $W/log/tmp.0 -` | 起動したものと一時フォルダが残らない。関係の無い `sleep` は動いたまま |

## 7. ワークフロー（W）と署名の場所（G）

`release.yml` を読む。構造は `python3` の `yaml.safe_load` でも確かめる（`on` は `True` というキーになる）。

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| W-01 | `on`・`permissions`・`secrets.` を見る | タグ `v*` の push と手動だけ。全体は `contents: read` で、`write` は release ジョブだけ。使うのは `github.token` だけ | 7 |
| W-02 | `uses:` を抜き出し、`git ls-remote https://github.com/actions/<名前> 'refs/tags/<版>*'` と比べる | すべて 40 桁の SHA で、横に書いた版の SHA と一致する | 7 |
| W-03 | ジョブを見る | test（`npm test` と Linux の `npm run package`）→ build（`windows-2022`・`macos-15`・`macos-15-intel`）→ release。checkout は `persist-credentials: false`。成果物の保存は 7 日 | 7 |
| W-04 | release ジョブを見る | タグの push のときだけ動く（手動では、タグを選んでも動かない）。checkout せず、リポジトリのコードを実行しない。`run:` の中に `${{` が無く、タグ名は環境変数で渡り、引用符で囲まれている | 7 |
| W-05 | `workflow.test.mjs` の release ジョブのテストを読む（実行は K-01） | YAML から取り出した本物の shell を動かしている。一覧にタグが無ければ draft を作る。draft が 1 件なら添付だけ差し替え。公開済み・複数・照会の失敗・zip がちょうど 3 つでない（不足・余分）は、何も書き込まずに失敗 | 7, 14 |
| W-06 | `$W/w06` で `release.yml` の `*.zip` を作る段の shell を、偽の zip 3 つと `TAG='v1$(touch pwned)'`・`TAG='v1";touch pwned;"'` で動かす | どちらも失敗し、`pwned` ができない | 7 |
| G-01 | `sign.mjs` と呼び出し元を読む | 署名は `sign.mjs` だけにあり、packager の後・zip の前。macOS は `.app` 全体へのアドホック署名と検証で、失敗すればビルドも失敗。ほかの OS では何もしない。証明書を足す場所がコメントで分かり、空の変数や秘密の値の枠は無い | 10 |
| G-02 | `git -C $R grep -n 'no-sandbox' -- . ':!docs/test-specs'` | 配布物の検査で付けるのは `smoke.mjs` の Linux の分岐だけ。ほかは `engine/tests` の自動テストだけ。利用者向けの docs に無い | 5, 6 |

## 8. docs（T）と既存の流れ（E）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| T-01 | `docs/ja/install.md` を、仕様 9 の表の公式ページと並べて読む | 操作の順、ボタン名、約 1 時間、ログインパスワード、管理された PC の制限が公式資料と合う | 9 |
| T-02 | install.md（日英）で、署名が無いこと、Releases から自分でダウンロードしたものだけを開くこと、別の場所のものは開かないこと、心配なら無理に開かないこと、Apple が勧めていないことを探す | 前の 4 つは「はじめに」にあり、起動の手順より前。Apple の話は Mac の手順と同じ節にあり、公式ページへのリンクがある | 9 |
| T-03 | README（6 言語）と `docs/ja`・`docs/en` で `xattr`・`spctl`・`Unblock-File` と、OS の保護を「オフ・無効・切る」文を探す | コマンドも、保護を切る案内も無い（「切らないでください」はよい） | 9 |
| T-04 | README（6 言語）と install.md（日英）の「Source code」の注意を見る | どれにも、Studio ではないので選ばないとある。zip がまだ無いときと Linux は、ソースからの起動へ進める。版を固定した zip へのリンクが無い | 9 |
| T-05 | install.md を「IT に詳しくない利用者」として上から読む | zip の名前の表が仕様 2.1 と一致。arm64・x64 の知識もコマンドも要らない。入れ替えてもプロジェクトの一覧が残ること、消し方、サイトを `Bracify-Studio-…` フォルダの外に作ることがある | 2.1, 3, 9 |
| T-06 | 日英の install.md・deployment.md・studio.md と CHANGELOG・CONTRIBUTING を比べて読む | 日英が同じ内容。「配布済みのインストーラーはありません」が残っていない。ソースからは Node.js 22.12 以上、公開先は 20 以上のまま、最初の `npm start` で Electron をダウンロード、対応 OS は Windows 10・macOS 13 以降。SHA256 は任意で署名の代わりではない | 4, 8, 9 |
| T-07 | 変えた `.md` のリンクとアンカーを調べる（相対リンクは、ファイルと見出しがあるか。外部は開く） | 切れたリンクが 0 件。日本語以外の README は `docs/en/install.md` へ | 9 |
| E-01 | `git -C $R diff --stat origin/main...HEAD -- gui engine cli studio examples docs/ja/settings.md` | `gui/package.json`（道具と scripts だけ）の 1 つ。旧 `electron-packager`・旧 `electron-rebuild`・`copy-engine` が残っていない。新しい設定・環境変数が無い | 1, 4 |
| E-02 | `fork e02 && npm test`。続けて `cd engine && node --test tests/*.test.js` | どちらも失敗 0。engine・examples・`test:package` の 3 つが動く | 4, 6 |
| E-03 | `fork e03 && mkdir $W/ec3`。`electron_config_cache=$W/ec3 HOME=$W/ec3 timeout 120 xvfb-run -a npm start -- -- --no-sandbox` を 2 回（root のため。利用者の手順ではない） | 1 回目に Electron を `$W/ec3` へダウンロードし、起動したままになる（時間で止まる）。2 回目はダウンロードしない | 4 |

## 9. この環境でできない確認（M。人が行う）

M-01 は、ワークフローが main に入った後か、試験用リポジトリ（この版を push した別のリポジトリ）で行う。M-03〜M-08 は、M-02 で作った試験用の Release から**ブラウザで**ダウンロードした zip を使う（Actions の成果物とは警告の出方が違うため）。結果（OS の版・日付・画像）を #116 に書く。

| ID | 場所 | 手順 | 期待結果 |
|---|---|---|---|
| M-01 | Actions | release を「Run workflow」し、各 OS の記録を読む | 4 つのビルドが成功し、Windows・Mac 2 種の zip が成果物に残る。**Release は増えない**。各 OS で sqlite3 を作り、check と smoke（6 項目）が動いている。macOS の `codesign`、パスの検査が通る |
| M-02 | 試験用リポジトリ | 版の違うタグ ／ 正しいタグ ／ 同じタグの再実行 ／ 公開した後の再実行 | 失敗 ／ draft に zip 3 つと `SHA256SUMS.txt` ／ 添付だけ替わり、draft は 1 つのまま ／ 失敗し、公開済みの添付は変わらない |
| M-03 | Windows 10・11 | install.md のとおりに展開・起動 | 書いてあるボタンだけで起動する。日本語のボタン名が文面と同じ。違えば docs を直す |
| M-04 | Mac（Apple シリコン・Intel、macOS 13 と最新） | 同じく install.md のとおりに | 「壊れている」と出ず、「このまま開く」で起動する。2 回目はダブルクリックだけで開く |
| M-05 | Node.js の無い **Windows 10、macOS 13（Apple シリコンと Intel の両方）** | New project で、本物のフォルダ選択の画面から場所を選ぶ → プレビュー → フォームで 1 件保存 → Studio を終了 → 開き直す | 一覧にプロジェクトがあり、保存した 1 件が残る（対応する最も古い OS で sqlite3 が動く） |
| M-06 | Windows と Mac | 静的サイトの書き出しと、試験用サーバーへの公開。日本語の利用者名の PC、空白と日本語のフォルダでも起動と保存 | どれも終わりまで動く |
| M-07 | Windows と Mac | 試験用 Release の版の違う 2 つを、install.md の手順で入れ替える | プロジェクトの一覧とサイトが残る。Mac の警告が再び出るかを記録する |
| M-08 | 会社の管理下の PC、スマート アプリ コントロールが有効な Windows 11 | 起動してみる | 開けないとき、install.md の説明で理由が分かる |
| M-09 | 本番の Release の前 | M-01〜M-08 の結果、Electron のメジャーがサポート中か（<https://releases.electronjs.org/schedule>）、版と CHANGELOG を確かめてからタグを打つ | draft ができ、人が中身を見てから公開する |

## 10. concept.md の確認項目との対応

| 項目 | 確かめること | テスト ID |
|---|---|---|
| 1. HTML と画面だけで使えるか | ダウンロード・展開・起動だけで動き、Node.js もターミナルも要らない | A-01〜A-09, T-03, T-05, M-03〜M-05 |
| 2. 手順が「できること」に収まるか | Windows は収まる。**macOS は署名と公証が入るまで完全には「はい」でない**。そのことが PR に書いてあり、「署名なしの第一段階」と分かる | T-01, T-02, M-03, M-04, M-08 |
| 3. 新しい設定の行 | 新しい設定が無い | E-01 |
| 4. 外部サービスなしで動くか | 起動・保存に、アカウントもネット接続も要らない | A-03, M-05 |
| 5. 安全な側に倒れるか | 混入・欠け・不一致で止まる。Release は draft で止まる。保護を切る案内が無い | K-01〜K-08, S-01〜S-07, W-01〜W-06, T-03 |
| 6. 特定の環境が前提でないか | Windows・macOS に配り、Linux はソースから使える | E-03, T-04, M-01 |
| 7. SSR と CSR で同じか | 該当しない（エンジンを変えていない） | E-01, E-02 |

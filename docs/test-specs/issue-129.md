# テスト仕様書: Studio の基本の動線（起動・一覧・新しく作る・開く・外す・以前の一覧の取り込み）（#129）

## 1. 目的と対象

Studio を起動するだけでプロジェクトの一覧が出て、作る・開く・外すが画面だけででき、利用者のファイル・以前の一覧・公開先の記録が失われないこと、Studio の操作が Studio の画面以外から呼び出せないこと、ほかの画面とプレビュー・公開用サーバーの動きが変わらないことを確かめる。

- 期待結果のもと: `docs/ja/studio.md` と、合意済みの設計（以下「設計」）。実装からは作っていない。食い違いを見つけたら、期待結果を実装に合わせず、不具合として知らせる。
- 対象外: 画面の日本語化（#128）、配布物の作成（#116）、本物のサーバーへの公開（自動テストの偽のサーバーで見る）。

## 2. 前提

### 2.1 準備

Linux、Node.js 20 以上、`npm install` 済み、`xvfb-run`、`pgrep`・`pkill`、`ss`（無ければ `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>`）、Playwright（Chromium。どのフォルダからでも `require('playwright')` で使えること）。新しい bash で行う（`set -eu` なので、失敗すると閉じる）。

```bash
set -eu
export R=/home/user/Bracify-129; [ -f "$R/gui/main.js" ]     # 確かめる版（場所に合わせて変える）
export GIT_OPTIONAL_LOCKS=0                                 # git に $R を書かせない
export W; W=$(mktemp -d); : "${W:?}"; [ "${#W}" -le 60 ]     # 一時フォルダ。ここの外には書かない（パスが長いと Electron が SIGTRAP で落ちる）
export OLD=$W/old61; mkdir "$OLD"; git -C "$R" archive 61478ea | tar x -C "$OLD"    # 以前の版（一覧の取り込みに使う）
export BASE=$W/main160; mkdir "$BASE"; git -C "$R" archive 67cf5a2 | tar x -C "$BASE"  # この PR の直前の main（F-12・F-17 で比べる）
awk '/^```js t129.cjs$/{f=1;next} /^```$/{f=0} f' "$R/docs/test-specs/issue-129.md" > "$W/t129.cjs"; node --check "$W/t129.cjs"
awk '/^```js cross.cjs$/{f=1;next} /^```$/{f=0} f' "$R/docs/test-specs/issue-129.md" > "$W/cross.cjs"
state() { git -C "$R" status --porcelain --ignored; find "$HOME/.bracify" -printf '%p %s %T@\n' 2>/dev/null | sort || true; }
state > "$W/before.txt"                                     # 最後に比べる（確かめる版と、本物の ~/.bracify。読むだけ）
run() { for f in "$@"; do timeout 120 xvfb-run -a node "$W/$f.cjs" > "$W/$f.log" 2>&1 && echo "end 0" >> "$W/$f.log" || echo "NG 終了コード $?" >> "$W/$f.log" & done; wait; for f in "$@"; do echo "== $f"; grep -E '^(ok|NG|end)' "$W/$f.log"; done; }
```

`run` の出力は、すべて `ok` で、最後が `end 0` なら合格（時間切れや途中の終了は `NG 終了コード …` になる）。

終わったら、`chattr +i`・`tmpfs` を使った項目を元に戻し（`grep "$W" /proc/mounts` が空）、残ったプロセスを `pkill -KILL -f "${W:?}/"` で止める（一時フォルダのパスを引数に持つもの、つまり自分が起動したものだけ）。`state | diff "$W/before.txt" -` が空であることを見て、`rm -rf "${W:?}"` で消す。

### 2.2 安全と並列

- 起動は必ず 2.3 の `box()` を使う。`HOME`・`BRACIFY_STUDIO_HOME`・`XDG_CONFIG_HOME`・`TMPDIR`・`--user-data-dir` がすべて箱の中になり、Studio と `studio` フォルダも確かめる版の写しになる。本物の `~/.bracify` と設定には触れない。`start.cjs`・CLI などを `node` で直接動かすときも、`{ env: b.env }` を渡し、確かめる版の写し（`b.app`）のものを使う。
- 止めてよいのは、自分が起動したもの（`alive(b.dir)` に出るもの）だけ。`pkill electron` のように名前だけで止めない。
- ダイアログ（`showOpenDialog`・`showMessageBox`）と `shell` は main プロセスで差し替え、開かずに記録する。答えは `b.answer(...)` で先に渡すか、`b.calls('box')` に出てから渡す。
- 1 本のスクリプトは 1 分以内。箱ごとにフォルダが分かれるので、`run a b c` のように 4 本まで並べてよい。プレビューのポートは章ごとに 3200（A）・3300（B）・3400（C）・3500（D）・3600（E）・3700（F）・3800（G）番台を「Port」に入れる。空欄のときの動き（3000 から）を見る D-11 だけは、ほかと並べない。
- 差し替えと Playwright の操作は、Electron 30 と `xvfb-run` で使えることを確かめてある。`dbus` に接続できないという記録は無視してよい。

### 2.3 共通の道具

```js t129.cjs
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto'), { spawn, execFileSync } = require('child_process');
const { R, W, OLD } = process.env;
for (const [k, v] of Object.entries({ R, W, OLD })) if (!v || !path.isAbsolute(v)) throw new Error(k + ' が空か、絶対パスでない');
const { _electron, chromium } = require('playwright'), sqlite3 = require(R + '/node_modules/sqlite3'), electron = require(R + '/node_modules/electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('時間切れ: ' + fn); await sleep(100); } };
const ok = (id, cond, got = '') => { if (!cond) process.exitCode = 1; console.log(cond ? 'ok' : 'NG', id, cond ? '' : JSON.stringify(got)); };
// main プロセスの差し替え。ダイアログと外部の画面は開かず、calls に記録し、answers の先頭を答えにする（答えが来るまで待つ）
const HOOK = `const { dialog, shell } = require('electron'), fs = require('fs'), D = process.env.T129;
const note = (k, v) => fs.appendFileSync(D + '/calls', JSON.stringify([k, v]) + '\\n');
const take = () => { try { const a = JSON.parse(fs.readFileSync(D + '/answers')); if (!a.length) return; const v = a.shift(); fs.writeFileSync(D + '/answers', JSON.stringify(a)); return [v]; } catch { } };
const wait = async () => { for (;;) { const v = take(); if (v) return v[0]; await new Promise((r) => setTimeout(r, 50)); } };
const waitSync = () => { for (;;) { const v = take(); if (v) return v[0]; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } };
const button = (o, v) => { const i = (o.buttons || []).indexOf(v); if (i < 0) note('NO-BUTTON', v); return i; };
dialog.showOpenDialog = async (...a) => { note('open', a.at(-1)); const v = await wait(); return { canceled: !v, filePaths: v ? [v] : [] }; };
dialog.showMessageBox = async (...a) => { note('box', a.at(-1)); return { response: button(a.at(-1), await wait()), checkboxChecked: false }; };
dialog.showMessageBoxSync = (...a) => { note('box', a.at(-1)); return button(a.at(-1), waitSync()); };
dialog.showErrorBox = (...a) => note('error', a);
shell.openExternal = async (u) => note('external', u); shell.showItemInFolder = (p) => note('show', p); shell.openPath = async (p) => { note('openPath', p); return ''; };
if (fs.existsSync(D + '/nolisten')) { const net = require('net'), l = net.Server.prototype.listen;
  net.Server.prototype.listen = function (...a) { if (!fs.existsSync(D + '/nolisten')) return l.apply(this, a); process.nextTick(() => this.emit('error', Object.assign(new Error('listen'), { code: 'EADDRNOTAVAIL', syscall: 'listen' }))); return this; }; }`;
// 版の写し（node_modules は共有し、@bracify だけ写しのものを指す）
function copy(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (f) => !['node_modules', '.git'].includes(path.basename(f)) && !/^data\.db/.test(path.basename(f)) });   // 開発で使った data.db は写さない
  fs.mkdirSync(to + '/node_modules/@bracify', { recursive: true });
  for (const m of fs.readdirSync(R + '/node_modules')) if (m !== '@bracify') fs.symlinkSync(`${R}/node_modules/${m}`, `${to}/node_modules/${m}`);
  for (const p of ['cli', 'engine', 'gui']) { fs.symlinkSync(`${to}/${p}`, `${to}/node_modules/@bracify/${p}`); if (fs.existsSync(`${R}/${p}/node_modules`)) fs.symlinkSync(`${R}/${p}/node_modules`, `${to}/${p}/node_modules`); }
  return to;
}
// 1 項目ごとの箱: home（HOME）・ud（userData）・app（確かめる版の写し）・sites（プロジェクトの置き場）
const boxes = new Set();
function box(name) {
  const dir = fs.mkdtempSync(`${W}/${name}-`), b = { dir, home: dir + '/home', ud: dir + '/ud', sites: dir + '/sites', app: copy(R, dir + '/app') };
  for (const d of [b.home, b.ud, b.sites]) fs.mkdirSync(d);
  b.data = b.home + '/.bracify/studio'; write(dir + '/hook.cjs', HOOK); write(dir + '/calls', '');
  b.answer = (...v) => fs.writeFileSync(dir + '/answers', JSON.stringify(v)); b.answer();   // フォルダのパス・ボタンの名前・null（取り消し）
  b.calls = (k) => fs.readFileSync(dir + '/calls', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !k || c[0] === k).map((c) => (k ? c[1] : c));
  b.env = { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY || '', HOME: b.home, BRACIFY_STUDIO_HOME: b.home, XDG_CONFIG_HOME: b.home + '/.config', TMPDIR: dir, T129: dir };
  b.args = ['-r', dir + '/hook.cjs', '--no-sandbox', '--user-data-dir=' + b.ud, b.app + '/gui'], b.cwd = b.app + '/gui';   // npm start と同じ作業フォルダ
  b.spawn = () => spawn(electron, b.args, { cwd: b.cwd, env: b.env, stdio: 'ignore' });        // Playwright を通さない起動（2 つ目の起動など）
  b.launch = async () => { b.el = await _electron.launch({ executablePath: electron, args: b.args, cwd: b.cwd, env: b.env }); b.pid = b.el.process().pid; return b.el; };
  b.open = async () => { await b.launch(); b.win = await b.el.firstWindow(); await until(() => b.el.evaluate(({ BrowserWindow: B }) => B.getAllWindows().length && !B.getAllWindows()[0].webContents.isLoading())); b.url = new URL(b.win.url()).origin; return b.win; };
  b.site = (n, files = { 'index.html': `<h1>${n}</h1>` }) => { for (const [f, s] of Object.entries(files)) write(`${b.sites}/${n}/${f}`, s); fs.copyFileSync(R + '/engine/lib/engine.cjs', `${b.sites}/${n}/bracify.js`); return `${b.sites}/${n}`; };
  b.press = async (label) => { await Promise.all([b.win.waitForEvent('load', { timeout: 40000 }), b.win.getByRole('button', { name: label, exact: true }).first().click()]); return b.win.url(); };
  b.projects = () => rows(b.data + '/data.db');
  b.add = async (p) => { b.answer(p); await b.win.goto(b.url + '/index.html'); return new URL(await b.press('Open project')).searchParams.get('id'); };   // 一覧に加えて id を返す
  b.close = () => b.el.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => { });                                      // × ボタンと同じ
  b.menu = (label) => b.el.evaluate(({ Menu }, l) => { const f = (m) => m.items.some((i) => (i.label === l ? (i.click(), true) : i.submenu && f(i.submenu))); return f(Menu.getApplicationMenu()); }, label);
  b.gone = () => until(() => !alive(dir).length);                                                                                                       // 箱のプロセスがすべて終わるのを待つ
  b.own = async (records) => { const d = await old(fs.mkdtempSync(dir + '/own-') + '/v', records); fs.mkdirSync(b.app + '/studio/_sys', { recursive: true }); fs.copyFileSync(d + '/_sys/data.db', b.app + '/studio/_sys/data.db'); };   // 以前の版に新しい版を上書きした形
  b.history = (...dirs) => write(b.ud + '/history.json', JSON.stringify(dirs));
  boxes.add(b); return b;
}
const sql = (db, q) => new Promise((y, n) => db.all(q, (e, r) => (e ? n(e) : y(r))));
const rows = async (file) => { const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY); try { return (await sql(db, "SELECT * FROM data_records WHERE entity='projects'")).map((r) => ({ ...r, ...JSON.parse(r.value) })); } finally { db.close(); } };
// 以前の版の Studio を dir に作って動かし、その Data API で登録する。戻り値は studio フォルダ
async function old(dir, records) {
  copy(OLD, dir);
  const k = spawn(process.execPath, ['-e', `const S=require('./gui/server.js'),s=new S(0,()=>{});(async()=>{await s.setCurrentProjectPath(process.cwd()+'/studio');console.log('PORT '+await s.start())})();process.on('SIGTERM',()=>s.stop().then(()=>process.exit(0)))`], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, BRACIFY_STUDIO_HOME: dir } });
  let out = ''; k.stdout.on('data', (d) => { out += d; }); const p = await until(() => /PORT (\d+)/.exec(out));
  for (const r of records) { let x = await req('http://127.0.0.1:' + p[1], 'POST', '/_sys/data/projects.json', { json: r }); if (x.status === 409) x = await req('http://127.0.0.1:' + p[1], 'PUT', '/_sys/data/projects.json?id=' + r.id, { json: r }); if (x.status >= 400) throw new Error('以前の版への登録: ' + x.status + x.body); }
  k.kill('SIGTERM'); await new Promise((r) => k.on('exit', r)); return dir + '/studio';
}
// 書き込みの途中で強制終了した形（-journal が残る）の写しに置き換える
async function crash(file) {
  const db = new sqlite3.Database(file); await sql(db, 'PRAGMA cache_size=1'); await sql(db, 'BEGIN IMMEDIATE');
  await sql(db, 'CREATE TABLE t129 (x)'); await sql(db, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3000) INSERT INTO t129 SELECT hex(randomblob(200)) FROM n"); await sql(db, "UPDATE data_records SET value='{}'");
  for (const x of ['', '-journal']) fs.copyFileSync(file + x, file + x + '.tmp');
  await sql(db, 'ROLLBACK'); await new Promise((r) => db.close(r)); for (const x of ['', '-journal']) fs.renameSync(file + x + '.tmp', file + x);
}
// パス・Host・ヘッダーを書いたまま送る。form は urlencoded、json は JSON
const req = (base, method, p, { headers = {}, form, json } = {}) => new Promise((y, n) => {
  const u = new URL(base), body = json ? JSON.stringify(json) : form ? String(new URLSearchParams(form)) : '';
  const q = http.request({ host: u.hostname, port: u.port, method, path: p, agent: false, headers: { ...(json || form ? { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' } : {}), 'Content-Length': Buffer.byteLength(body), ...headers } }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => y({ status: r.statusCode, headers: r.headers, body: Buffer.concat(c).toString() })); });
  q.on('error', n); q.end(body);
});
const silent = (port) => new Promise((y) => { const s = require('net').createServer(() => { }).listen(port, '127.0.0.1', () => y(s)); });   // 答えない SSH サーバー。ここへの公開は約 20 秒「公開中」のまま
const PUB = { publish_host: '192.0.2.1', publish_port: 22, publish_user: 'ubuntu', publish_domain: '', publish_url: 'http://192.0.2.1/', publish_at: '2026-01-01T00:00:00.000Z', publish_app_port: 3100, publish_fingerprint: 'SHA256:x' };
const post = (b, p, form = {}) => req(b.url, 'POST', p, { form, headers: { Origin: b.url } });       // Studio の画面からの送信と同じ形
// フォルダの中身（名前・大きさ・更新時刻・ハッシュ）。前後で文字列を比べる
const tree = (d) => fs.readdirSync(d, { recursive: true }).sort().map((f) => { const s = fs.lstatSync(d + '/' + f, { bigint: true }); return [f, s.mode, s.isFile() ? [s.size, s.mtimeNs, crypto.createHash('sha256').update(fs.readFileSync(d + '/' + f)).digest('hex')] : ''].join(); }).join('\n');
const alive = (dir) => { try { return execFileSync('pgrep', ['-f', dir], { encoding: 'utf8' }).split('\n').filter((p) => p && +p !== process.pid); } catch { return []; } };  // 箱のパスを引数に持つプロセス
async function main(fn) { let e; try { await fn(); } catch (x) { e = x; ok('途中で止まった', false, x.stack); } for (const b of boxes) for (const p of alive(b.dir)) try { process.kill(+p, 'SIGKILL'); } catch { } process.exit(e ? 1 : process.exitCode || 0); }
module.exports = { box, old, copy, crash, rows, req, post, tree, alive, until, sleep, write, ok, main, chromium, silent, PUB };
```

使い方の例（A-01・A-04・A-05・C-01）。ほかの項目も、同じ道具で `$W/<名前>.cjs` に短く書いて `run` で流す。画面の操作は `b.win`（Playwright の Page）、HTTP は `req`・`post`、一覧の記録は `b.projects()`（外したものも含む）。

```bash
cat > "$W/a.cjs" <<'JS'
const { box, until, alive, ok, main } = require('./t129.cjs');
main(async () => {
  const b = box('a'), site = b.site('One'); await b.open();
  ok('A-01', /No projects yet/.test(await b.win.locator('body').innerText()));
  const id = await b.add(site); ok('C-01', id && b.calls('open').length === 1 && (await b.projects()).length === 1, b.win.url());
  const p = b.spawn(); await new Promise((r) => p.on('exit', r)); ok('A-04', b.el.windows().length === 1);
  await b.press('Start preview'); ok('A-05', alive(b.app + '/engine/start.cjs').length === 1, 'プレビューが動いていない');
  await b.close(); await b.gone(); ok('A-05', true);
});
JS
run a
```

## 3. A: 起動・終了・失敗

| ID | 操作 | 期待結果 |
|---|---|---|
| A-01 | 何も無い箱で `b.open()` | 最初のウィンドウに Projects が出て、「No projects yet」と「New project」「Open project」がある。ウィンドウは 1 つで、開始のボタンやポートを選ぶ画面は無い。`b.calls()` は空 |
| A-02 | `b.spawn()` で起動し（`b.open()` では Playwright の待ち受けが混ざる）、そのプロセスの待ち受けを `ss -ltnp` か `lsof` で見る。2 回起動して番号を比べる | Studio の待ち受けは `127.0.0.1` の 1 つだけ。3000 番には固定されていない |
| A-03 | 起動のあと、箱の `home/.bracify/studio` と `app/studio` を見る。1 件加えて終え、`app` を新しい写し（`copy(R, …)`）に入れ替えて起動する | `data.db` と `studio.log` があり、`studio.log` は 0600、フォルダは 0700（`data.db` はフォルダの権限で守る）。`app/studio/_sys` に `data.db` はできない。2 回目の起動で、前回の記録が `studio.log.old` に残る。アプリを入れ替えても一覧が残る |
| A-04 | 動いている間に `b.spawn()`。次に、main でウィンドウの `isMinimized` を `true` を返すものに、`restore`・`focus`・`show` を記録するものに替えてもう一度（`xvfb-run` では本当の最小化を試せないため） | 2 つ目は終わる。ウィンドウは 1 つのまま。最小化なら `restore` され、`focus` か `show` で前に出る |
| A-05 | プレビューを 2 つ動かし、`b.close()` | 確認なしで Studio が終わり、10 秒ほどで `b.gone()` になる。2 つのポートにつながらない |
| A-06 | プレビューを動かし、`process.kill(b.pid, 'SIGKILL')` | 数秒でプレビューのプロセスも消える（`b.gone()`）。次の起動の一覧では「Stopped」 |
| A-07 | 公開中（`silent(3222)` への公開）に `b.close()`。1 回目は「Keep running」、2 回目は「Quit」を答える。書き出し中も同じ: D-05 のプロジェクト（1000 ページ以上）の書き出しを `post` で始め（応答を待たない）、0.6 秒後に `b.close()` し、「Quit」を答える。起動し直して、同じフォルダへもう一度書き出す | 1 回目: `Publishing is still in progress. Quit anyway?` が出て、Studio も公開も続く。2 回目: 終わり、プロセスが残らない。既定のボタン（`defaultId`）は「Keep running」。書き出し中: `An export is still in progress. Quit anyway?`。「Quit」のあと 10 秒以内に終わり、プロセスが残らない。起動し直したあとの書き出しは、同じフォルダへエラーなしで終わる |
| A-08 | 「Open preview」「Documentation」、公開済みのサイトのリンクを押す | `b.calls('external')` にその URL（`http(s):`）が 1 回ずつ記録される。Studio のウィンドウは元のページのまま、2 つ目のウィンドウも開かない |
| A-09 | `b.win.evaluate` で `location.href = 'file:///etc/hostname'`、`window.open('file:///etc/hostname')`、`window.open('http://127.0.0.1:9/')`、別のポートで待つサーバーへのフォームの送信を行う。`typeof require`・`await Notification.requestPermission()` も見る | どれも Studio のウィンドウで開かず、2 つ目のウィンドウも無い。`file:` は `external` にも渡らず、`http:` は渡る。フォームの送信は届かない。順に `undefined`・`denied` |
| A-10 | `b.menu('Show log')`、`b.menu('Documentation')` | 前者は `studio.log` を表示する（`show` か `openPath` の記録）。後者は `external` に 1 回。コピー・貼り付け・再読み込みのメニューもある |
| A-11 | `write(b.dir + '/nolisten', '')` のあと `b.launch()`。順に「Show log」「Try again」を答え、`nolisten` を消してもう一度「Try again」 | 見出し `Bracify Studio could not start.`、説明 `Studio could not open its screen. Restart the computer if this happens again.`、ボタンは「Try again」「Show log」「Quit」だけ。「Show log」のあとも、失敗した「Try again」のあとも、同じダイアログに戻る。最後は一覧が開く。「Quit」を答えた別の箱では、何も開かずに終わり、プロセスが残らない。エラーの詳細はログだけにある |
| A-12 | `b.home` に書けなくして起動（root なら `chattr +i`。あとで `-i` に戻す。一般ユーザーなら `chmod 500`） | `Studio is not allowed to write to its folder: <パス>` のダイアログ。「Start with a new list」は無い。書けるように戻して「Try again」で開く |
| A-13 | 容量不足（root で、箱の `home/.bracify/studio` に `mount -t tmpfs -o size=100k` し、`dd` で埋める。終わったら `umount`。できない環境では未確認と書く） | `The disk is full. Make some free space, then try again.`。「Start with a new list」は無い |
| A-14 | 1 件加えて終え、`data.db` を (a) 先頭から文字列で上書き、(b) 途中のページだけを壊す（`PRAGMA quick_check` が `ok` にならないこと）。どちらにも、先頭が 0 の 512 バイトの `data.db-journal` を置く（`fs.writeFileSync(f, Buffer.alloc(512))`。書き戻しに使われないので、開いても中身が変わらない）。それぞれ起動して「Start with a new list」 | どちらも `The project list could not be opened: <パス>` と「Start with a new list」、続けて `Your project folders and published sites are not affected. …` の説明（`Your project folders are not affected.` は並べて出さない）。選ぶと一覧が開く。壊れたファイルは `data.db.broken-<日時>` として 1 バイトも変わらずに残り、その場所がログにある。`-journal` も一緒に名前が変わる |
| A-15 | A-14 を、以前の一覧（`b.own([...])`）がある箱で行う | 以前の一覧が取り込み直され、そのあとに加えたものだけが無い。それを「Open project」で開き直せる |
| A-16 | 別のプロセスで `data.db` を `BEGIN EXCLUSIVE` にして起動 | `The project list could not be opened: <パス>` と `Your project folders are not affected.`。「Start with a new list」は**出ない**。放してから「Try again」で開き、一覧はそのまま |
| A-17 | `b.el.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(), 10); })` を 1 回。1.5 秒待って、もう 1 回（すぐに呼ぶと `evaluate` が返らない。落ちたあとの `b.win` は使えないので、main で `webContents.isCrashed()` と `getURL()` を見る） | 1 回目は自動で読み込み直す。2 回目は A-11 と同じ形のダイアログ |
| A-18 | 箱の `app/engine/start.cjs` の `#!` の次の行に、合わせて 6 MB の行を出力する処理を足し、プレビューを起動する（起動時の入れ替えと区別するため、Studio は動かしたまま見る）。別の箱で、`home/.bracify/studio` と `ud` の両方に、中身のあるフォルダ `studio.log`・`studio.log.old` を置いて起動する | 動いている間に `studio.log.old` へ移り、`studio.log` は 5 MB ほどを超えて増え続けない。ログが書けなくても Studio は動く |
| A-19 | `b.launch()` と `b.el.firstWindow()` のすぐあと、最初の画面の読み込みが終わる前に `new.html` へ移る（別々の箱で 10 回） | 毎回 New project の画面が開く。起動の失敗のダイアログは出ず、サーバーも止まらない |

## 4. B: New project

| ID | 操作 | 期待結果 |
|---|---|---|
| B-01 | 「New project」→ 名前 `My Site` →「Choose where to create it」。親は `b.answer(b.sites)` で渡す | フォルダを選ぶ画面が 1 回だけ開く。`<親>/My Site/` に `index.html`・`bracify.js`・`_sys/settings.json` だけができ、プロジェクトの画面が開く。一覧に 1 件増える |
| B-02 | B-01 の `bracify.js` を `cmp` で比べる。`settings.json` を見る | `$R/engine/lib/engine.cjs` と同じ。`timeZone` はこの PC のタイムゾーン（`TZ=Asia/Tokyo` などでも試す） |
| B-03 | B-01 のプロジェクトで「Start preview」→ Chromium でプレビューを開く。`index.html` を直して読み直す | 見出しと「このファイルを編集する」という説明が出る。コンソールのエラーも 404 も無い。直した内容が出る |
| B-04 | 親を選ぶ画面で取り消す（`b.answer(null)`） | 何もできず、エラーも出ずに元の画面に戻る |
| B-05 | 4.1 の表の名前（欄に入れられないものは `post` で `create` に送る） | 表のとおり。断るときは `new.html` に戻り、入れた名前が欄に残る（改行と NUL は 1 行の欄に入らないので、その文字が残らなくてよい）。フォルダも一覧の記録もできない |
| B-06 | 同じ名前の (a) 中身のあるフォルダ、(b) 空のフォルダ、(c) ファイル、(d) 切れたシンボリックリンク を先に置く | どれも `There is already a file or folder named "X" there. …`。`tree(b.sites)` が前後で同じ（1 バイトも、更新時刻も変わらない） |
| B-07 | 一覧にあるプロジェクトのフォルダ・その中のフォルダ・それを指すリンクを親に選ぶ | `That place is inside the project "X". Choose a place outside it.`。何もできない |
| B-08 | ホーム（`b.home`）を親に選ぶ。一覧から外したプロジェクトの中を親に選ぶ | どちらも作れる |
| B-09 | `b.data` と `b.app/studio`（とその中）を親に選ぶ | `That folder belongs to Studio. Choose another folder.` |
| B-10 | 一覧の「Folder not found」のプロジェクトと同じパスになる名前で作る。次に、それを一覧から外してから作る | 1 回目は `"X" in your list points to that place. …` で断る。2 回目は作れて、公開先の無い新しい id になる（外した記録に公開先があっても引き継がない） |
| B-11 | 書き込めない親（A-12 の方法）。選んだあとに消えた親 | 順に `Studio is not allowed to write there. Choose another place.`、`That folder was not found.`。何も残らない |
| B-12 | 途中の失敗: 小さい `tmpfs`（`size=16k`）を親にする | エラーが出て、作りかけのフォルダも一覧の記録も残らない。親にもとからあったファイルは `tree` が同じ |

### 4.1 名前の規則

| 名前 | 期待結果 |
|---|---|
| `日本語のサイト`、`My site 2`、`café`、`a.b`、`-x`、`{title}`、`R&D` | 作れる。フォルダ名は入れたまま。画面では文字のまま出る |
| ` 前後に空白 ` | 前後の空白を除いた名前で作る |
| `a`×80、`あ`×66（198 バイト） | 作れる |
| `a`×81、`あ`×67（201 バイト） | `That name is too long.` |
| 空、空白だけ | `Enter a name.`（欄の `required` を通さず `post` で送っても同じ） |
| `a\b` `a/b` `a:b` `a*b` `a?b` `a"b` `a<b` `a>b` `a\|b`、制御文字、`.a` `a.` `.` `..` `../a` | `A name cannot contain \ / : * ? " < > \|, or start or end with a dot.` |
| `CON` `con` `NUL` `PRN` `AUX` `COM1` `LPT9` `con.txt` | `That name cannot be used on Windows. Choose another name.` |
| `CONSOLE` `COM10` | 作れる |

## 5. C: Open project

| ID | 操作 | 期待結果 |
|---|---|---|
| C-01 | 「Open project」でフォルダを選ぶ | プロジェクトの画面が開き、名前はフォルダ名。パスを入れる欄は無い。フォルダの中で増えるのは `_sys/settings.json` だけ |
| C-02 | `timeZone` が保存済みのフォルダ、壊れた `settings.json` のあるフォルダを開く | どちらも開け、`settings.json` は変わらない |
| C-03 | 取り消す | 何も言わずに一覧へ戻る。記録は増えない |
| C-04 | 登録済みのフォルダを、そのまま・末尾に `/`・`/./` 入り・シンボリックリンク経由で選ぶ | どれも同じ id の画面が開き、一覧にあったと知らせる。記録は 1 件のまま、名前・ポートも変わらない |
| C-05 | `/`、ホーム、ホームの親、ホームを指すリンク | `Choose the folder of one site, not your home folder or a whole disk.`。ホームの中のフォルダは開ける |
| C-06 | `b.data`、`b.app/studio`、それぞれの中 | `That folder belongs to Studio. Choose another folder.` |
| C-07 | 選んだあとに消えたフォルダ、ファイル | `That folder was not found.` |
| C-08 | 名前・ポート・公開先（`b.own([{ ..., ...PUB }])`）・書き出し先のあるプロジェクトを外し、同じフォルダを開く | 戻したと知らせ、同じ id。名前・ポート・公開先・書き出し先が元どおり |
| C-09 | 同じフォルダの外した記録が 2 件（片方だけに公開先。E-28 の形で作り、公開先のある方を**先に**外す）ある | 公開先のある方が戻る。両方にあれば（E-23 の形で作る）、後で外した方が戻る |
| C-10 | フォルダを選ぶ画面が開いている間に（答えを渡さずに）、もう一度「Open project」や Export の「Choose...」を `post` で送る | `A window for choosing a folder is already open.`。最初の画面はそのまま使える |
| C-11 | `post(b, '/_sys/studio/projects/open', { path: <別のフォルダ> })` とし、ダイアログは取り消す。`create` に `parent`、`folder` に `path` を付けて同じことをする | 送ったパスは無視され、何も登録・作成・変更されない |
| C-12 | 中に別のプロジェクトがあるフォルダを開く。名前に空白・日本語・`&`・`{x}` のあるフォルダを開く | 開ける。画面のリンクとボタンがすべて動き、名前は文字のまま出る |
| C-13 | Electron を使わずに動かす: `b.app/gui/server.js` の `SystemServer` を `node` で起動し（`env: b.env`。フォルダを選ぶ処理は渡さない）、Chromium で開く | パスを入れる欄が出て、作る・開くができる。相対パスは `Enter the full path of the folder.`。「Show files」のボタンは無く、`post` で送ると `This works only in the Studio desktop app.` |

## 6. D: プロジェクトの画面と一覧

| ID | 操作 | 期待結果 |
|---|---|---|
| D-01 | 公開先・書き出し先・ポートのあるプロジェクトのフォルダを動かし、一覧と画面を開く | 「Folder not found」と前のパス。ディスクをつなぐか「Change folder」を使う説明が出る。プレビュー・Data・Settings・Publish・Export・Show files は出ず、「Change folder」「Remove from list」が出る |
| D-02 | D-01 で「Change folder」→ 動いた先 | 状態が戻る。変わるのは `path` だけで、id・名前・ポート・公開先・書き出し先は同じ。公開済みなら、次の公開で新しいフォルダを送る説明がある |
| D-03 | フォルダがあるプロジェクトで「Change folder」。今と同じフォルダ・取り消し・C-05〜C-07 のフォルダも選ぶ | 別のフォルダに替えられる。同じフォルダと取り消しでは何も変わらない。ほかは C と同じ文で断る |
| D-04 | 一覧の別のプロジェクト X のフォルダを選ぶ。X を外してからもう一度選ぶ（X に公開先がある場合・ない場合） | 1 回目は `That folder is used by "X". …`。2 回目は替えられる。X に公開先があれば、X の記録は公開先ごと残る |
| D-05 | プレビュー中・公開中（`silent()`）・書き出し中に見る。書き出しに時間がかかるように、1500 ページのそれぞれに `<link data-t-source="items" href="_sys/data/items.json">` と `<li data-t-list="items">{items.title}</li>` を入れ、`_sys/data/items.json` に 20 件ほど置く。`post` で `…/folder?project=` を送る | ボタンの代わりに理由が出る。送っても順に `Stop the preview first, …`・`Publishing is in progress. …`・`An export is in progress. …` で断り、`path` は同じ。選ぶ画面が開いている間にプレビューを起動しても断る |
| D-06 | 「Remove from list」→ 確認の画面で「Cancel」、次に「Remove from list」 | 名前とパス、`The folder and its files are not deleted.`、動いていれば `The preview will be stopped.`、公開済みなら `The published site stays online.`。「Cancel」では何も変わらない。外すと一覧から消え、知らせが出る |
| D-07 | D-06 の前後で `tree(フォルダ)`（プレビューを止めた状態で比べる） | 完全に同じ。フォルダも `_sys/data.db` も残る |
| D-08 | プレビューが動いているプロジェクトと、起動の途中（D-18 の方法）のプロジェクトを外す | どちらもプレビューが止まり、プロセスもポートも残らない。ほかのプロジェクトのプレビューは動いたまま |
| D-09 | 公開中・書き出し中（D-05 のプロジェクト）に外す（画面と `post`） | `… Wait until it ends, then remove the project.` で断る。公開・書き出しは続き、終わってからは外せる |
| D-10 | 公開先のあるプロジェクト（`b.own([{ …, ...PUB }])`）を外したあと、開いたままだったプロジェクト・Data・Settings・Publish・Export の画面から送る。Publish の「Forget server」（`/_sys/studio/publish/forget?project=`）も送る。`project.html` を id 無し・知らない id・外した id で開く | どれも動かず、フォルダ（`tree`）も、`publish_fingerprint` などを含む記録も変わらない。`project.html` は `This project is not in the list.` と一覧へのリンク。500 や空の画面にならない |
| D-11 | 「Port」を空にして起動。2 つのプロジェクトで続けて行う | 3000 から空いている番号になり、実際の番号が「Port」に入る。2 つとも同時に開ける |
| D-12 | 「Name」に 100 文字・101 文字・空・`<b>x</b>`・`{path}`、「Port」に 1・65535・0・65536・`abc`・`80.5` | 100 文字、1、65535、「Port」の空は保存できる。記号は文字のまま出る。名前の 101 文字と空は断る。範囲外の番号・`abc`・`80.5` は `Enter a port from 1 to 65535, or leave it empty.` 。断ったときは、名前もポートも保存しない。フォルダの名前は変わらない |
| D-13 | プレビュー中に「Port」を変える | 今のプレビューは前の番号のまま動き、「Open preview」もそこを開く。止めて起動すると新しい番号 |
| D-14 | 「Port」の番号を別のプログラムが使っている間に起動 | 次の空いている番号で動き、「Port」と「Open preview」がその番号になる。別のプログラムは動いたまま |
| D-15 | プレビューが起動できない場合（箱の `app/engine/start.cjs` を `process.exit(1)` に替える） | `The preview could not start. See the log (Help > Show log).`。状態は「Stopped」で、もう一度起動できる |
| D-16 | プレビューのプロセスだけを止めて、一覧を読み直す | 「Stopped」になる。PID はどの画面にも出ない |
| D-17 | 「Show files」。`index.html` があるとき・無いとき・フォルダ名が `x.app` のとき | `b.calls('show')` が順に `<フォルダ>/index.html`・`<フォルダ>`・その中の `index.html`。`openPath` は呼ばれない。画面に、いつものエディタで開く説明がある |
| D-18 | 起動の待ち時間に「Name」を保存する（`start.cjs` の `#!` の次の行に 3 秒の待ちを入れる） | 起動が終わっても、新しい名前が残る |
| D-19 | 3 件のうち 1 件のフォルダの確認だけが答えない（`hook.cjs` の先頭で `fs.promises.stat` を、そのパスだけ終わらないものに替えてから起動する） | 一覧は数秒で開き、その 1 件だけが「Folder not found」。何度読み直しても、ほかの操作は止まらない |

## 7. E: 以前の一覧の取り込み

`b.own([...])` は「以前の版に登録し、その上に新しい版を入れた」形、`b.history(...)` は Launcher の履歴、別の場所の以前の Studio は `await old(b.dir + '/v', [...])` の戻り値を履歴に入れる。元のファイルの前後は `tree(<元>/_sys)` と `history.json` のハッシュで、**すべての項目で**比べる（`-journal` を含め、変わらないこと）。どの項目も、もう一度起動して件数・内容が同じことを見る（1 回だけ出る `Projects from an earlier list were added.` は比べない）。

| ID | 以前の状態 | 期待結果 |
|---|---|---|
| E-01 | 3 件（公開先あり・書き出し先あり・フォルダが無い）を `b.own` | ダイアログなしで 3 件が出る。id・名前・ポート・公開先・書き出し先が同じ。状態は「Stopped」 |
| E-02 | 以前の版の架空の 2 件（`studio`・`test-project`）だけ | 一覧は「No projects yet」。`app/studio/_sys/data/projects.json` を以前の版から戻して起動しても出ない |
| E-03 | 架空の 2 件のうち `test-project` に公開先を付けたもの。id が `test-project` で、実在する別のパスのもの | どちらも残る |
| E-04 | `history.json` に、普通のフォルダ 2 つと、別の場所の以前の Studio（1 件登録済み） | 普通のフォルダはフォルダ名で入り、以前の Studio の一覧の 1 件も入る。以前の Studio 自身は入らない |
| E-05 | `history.json` が無い・空・壊れた JSON・文字列でない項目を含む | 起動でき、読めるものは入る |
| E-06 | 履歴のフォルダが見つからない状態で起動し、次にフォルダを戻して起動 | 1 回目は知らせずに飛ばす。2 回目に入る。3 回目も 1 件のまま |
| E-07 | 書き込みの途中で強制終了した元（`crash(<元>/_sys/data.db)`） | 途中の書き込みの前の内容が正しく入る。元の 2 つのファイルはそのまま。`b.data` に `import-…` が残らない |
| E-08 | 読めない元（先頭を文字列で上書き）→「Try again」→「Start without it」 | `Studio could not bring over your earlier project list.`、元の場所、`The earlier list has not been changed. If you start without it, Studio tries again next time.`。ボタンは「Try again」「Start without it」「Show log」「Quit」。「Try again」はまた同じダイアログ。「Start without it」で一覧が開く |
| E-09 | E-08 のあと、そのまま 2 回起動。次に元を正しいファイルに戻して 2 回起動 | 直さない間はダイアログが出ず、ログにだけ残る。直すと 1 回目の起動で一覧に入り、`Projects from an earlier list were added.` が出る。2 回目の起動では出ない |
| E-10 | 読めない元が 2 つ | 1 つのダイアログに 2 つの場所が並ぶ。読めた元のものは入る |
| E-11 | 取り込んだあとで 1 件を外し、もう一度起動。履歴にも同じフォルダを入れる | 外したものが復活しない |
| E-12 | 取り込みの途中で強制終了（`home/.bracify/studio/data.db` ができた直後に SIGKILL。時刻をずらして 5 回） | 次の起動で、重複も不足もなく入る。`import-…` も残らない |

重なりの規則。先に「今の記録」の状態を作って 1 回起動し、終えてから「加える元」を足して起動する（P・Q は実在するフォルダ、公 = 公開先あり）。同じ場所の元は一度しか読まれないので、「今の記録」を `b.own` で作ったら、「加える元」は別の場所の以前の Studio を `b.history` で渡す。

| ID | 今の記録 | 加える元 | 期待結果 |
|---|---|---|---|
| E-20 | id a・P・名前とポートを変更済み | id b・P・公 | 1 件。id と公開先は b、名前・ポート・書き出し先は今のまま |
| E-21 | id a・P・公 | id b・P | 1 件。今の記録のまま |
| E-22 | id a・P・公（`publish_at` が古い） | id a・P・公（新しい） | 1 件。新しい方の公開先。逆なら今のまま |
| E-23 | id a・P・公 | id b・P・公 | 2 件とも残る。a を外してあれば、b も一覧に出ない。外した状態で足しただけなら、`Projects from an earlier list were added.` は出ない（ほかに一覧へ加わったものがあれば出る） |
| E-24 | id a・P、末尾 `/` やリンクだけが違うパスで P | どちらにも公開先なし | 1 件のまま |
| E-25 | id a・Q（「Change folder」で P から変更） | id a・P。P は (1) 実在する (2) 無い | (1) 新しい id で、公開先なしで入る (2) 入らない。どちらもログにある |
| E-26 | id a・P（公開先なし）と、id b・Q | id b・P・公 | a と b は今のまま（b を奪わない）。ログにある |
| E-27 | 外した id a・P | id b・P・公 | 一覧に出ず、`Projects from an earlier list were added.` も出ない。P を開くと、id b と公開先で戻る |
| E-28 | 無し | 1 つの元の中で P が 2 件 | 2 件とも残る |

## 8. F: 呼び出しの保護と互換性

対象の要求は、`/`・`/project.html?id=…`・`/bracify.js` の GET と、`…/projects/open`・`create`・`folder`・`update`・`remove`・`show`、`/_sys/server/start`・`stop`、`/_sys/studio/settings`・`records`・`publish`・`export` の POST。403 のときは、一覧の記録・フォルダの `tree`・ダイアログの記録・動いているプレビューが変わらないことも見る。

| ID | 操作 | 期待結果 |
|---|---|---|
| F-01 | `req` で `Host` を `127.0.0.1:<port>`・`localhost:<port>`（Origin も同じ）にする | 受け付ける |
| F-02 | `Host` を `example.com:<port>`・`example.com`・`127.0.0.1`（番号なし）・`127.0.0.1:<別の番号>`・`localhost.example.com:<port>` にする。Origin も同じ名前にした場合も | GET・HEAD・POST のすべてが 403。一覧の内容は返らない |
| F-03 | POST の Origin を、別のサイト・別のポート・`null` にする。Host と番号は正しいまま、スキームだけを `https:` にする | どれも 403 |
| F-04 | 正しい Host・Origin で `Sec-Fetch-Site` を `same-origin`・`same-site`・`cross-site`・`none` にして POST。`post()` と `req` で画面と同じ形にするため、`data-t-redirect` のある画面のフォームではその値も渡す（`start`・`stop`・`settings`・`records`）。`records` は、プロジェクトのページにフォームのある実在のエンティティで送る | `same-origin` だけ受け付け、ほかは 403。Origin も `Sec-Fetch-Site` も無い POST は今までどおり受け付ける |
| F-05 | F-02〜F-04 を、壊れた JSON・100 KB を超える本文・`multipart/form-data` で行う | 400 や 413 でなく 403 |
| F-06 | 画面・`/bracify.js`・CSS・404・`/_sys/studio/files/…`・403（F-02〜F-04）の応答のヘッダー | どれにも `X-Frame-Options: DENY`、`frame-ancestors 'none'` を含む `Content-Security-Policy`、`Cross-Origin-Resource-Policy: same-origin`。ファイルの応答は今までの `sandbox` も残る |
| F-07 | この PC の LAN のアドレス（`os.networkInterfaces()`）で `b.url` のポートにつなぐ | つながらない |
| F-08 | `cross.cjs`（下）: 別のポートのプレビューのページから、本物の Chromium でフォームを送る・枠に入れる | 送信はすべて 403 で、プロジェクトは一覧に残る。枠には表示されない |
| F-09 | Studio へ `/_sys/data/projects.json`・`/_sys/data/x.json` の POST・PUT・DELETE、`POST …?_method=DELETE`、JSON とフォームの両方 | すべて 404。`b.projects()` が同じ |
| F-10 | Studio とプレビューへ `POST /_sys/api/open-project`・`/_sys/api/close-project` | 404 |
| F-11 | プレビュー（`--dev`）と公開用サーバー（`--dev` なし）へ `POST /_sys/studio/projects/open`・`/_sys/server/start` | 404 |
| F-12 | 同じプロジェクトを今の版と、直前の main（`copy(process.env.BASE, …)` の写し）の `engine/start.cjs` で、開発・本番の両方で動かし、Data API の GET・POST・PUT・DELETE、フォームの送信を比べる。公開用（本番）では、サイトのドメインの `Host` でも行う | 状態コード・内容・ヘッダー（日時と乱数を除く。乱数の例: Cookie の `bracify_flash`、フォームの `data-t-ts`）が同じ。公開用サーバーに F-06 のヘッダーは増えない |
| F-13 | `start.cjs` を端末から（`ipc` なしで）起動し、30 秒置く。`SIGTERM` を送る | 動き続け、`SIGTERM` で終わる |
| F-14 | Studio の「Start preview」で動かしたプレビューの待ち受けを `ss` か `lsof` で見る。`os.networkInterfaces()` の外向きの IPv4 のアドレスでつなぐ（無い環境では未確認と書く）。「Open preview」を押す | 待ち受けは `127.0.0.1` だけで、外向きのアドレスにはつながらない。`external` は `http://127.0.0.1:<port>/` で、200 で開ける |
| F-15 | F-14 のプレビューへ `req` で、`/`・`/bracify.js`・`/_sys/dev/events` の GET と、Data API の POST を送る。`Host` は (1) `127.0.0.1:<port>`・`localhost:<port>`・`app.localhost:<port>`・`192.0.2.1:<port>`・`[::1]:<port>`、(2) `example.com:<port>`・`localhost.example.com:<port>` | (1) 今までどおり開ける（`localhost`・`*.localhost`・IP アドレスだけを受け付ける。`/_sys/dev/events` はつながったままになるので、状態コードを見て切る）。(2) すべて 403 で、データも変わらない。プレビューのページに F-06 の枠の禁止のヘッダーは付かない |
| F-16 | 「Port」の番号を、別のプログラムで `127.0.0.1`・`0.0.0.0`・`::1`・`::`（`ipv6Only` あり・なし）のそれぞれ 1 つだけで待ち受けてから、プレビューを起動する | どの場合も使われている番号を選ばず、次の空いている番号で動く。「Port」と「Open preview」もその番号。別のプログラムは動いたまま。IPv6 の無い PC では、空いている番号でふつうに起動でき、`::1`・`::` の場合は「未確認」と書く |
| F-17 | `engine/start.cjs <フォルダ> <port>` を自分で動かす。(1) `node` で、`--dev` あり・なし、`BRACIFY_HOST` なし・`BRACIFY_HOST=127.0.0.1`、(2) (1) と同じ `--dev` を、`ipc` 付きの `spawn` で、(3) `--dev --studio-preview` を `ipc` なしで | (1)(2) 待ち受けるアドレスと、F-15 の各 `Host` での状態コードが、直前の main の同じ起動と同じ（外向きのアドレスが無い環境では、その分は「未確認」と書く）。(3) `127.0.0.1` だけで待ち受け、`Host: example.com` は 403 |
| F-18 | F-14 のプレビューを Chromium の 2 つのタブで、`http://127.0.0.1:<port>/` と `http://localhost:<port>/` で開き、再読み込みせずに待つ。順に (1) `index.html` の見出しを保存する、(2) 両方のタブの欄に入力してから CSS だけを保存し、見たあと両方の欄を元の値（空）に戻す（入力が残っていると、(3)(4) は自動で読み込み直さないのが正しい動き）、(3) `_sys/data/*.json` を保存する、(4) Studio の Data で 1 件直す、(5) 両方の欄に入力してから `index.html` を保存する | 両方のタブで、数秒のうちに (1)(3)(4) の内容が新しくなる。(2) は見た目だけが変わり、入力した内容が残る。(5) は読み込み直さず、「ファイルが変更されました。」と「更新する」が出て、押すと新しくなる（自動更新の細かい動きは `issue-132.md` で見る） |

```js cross.cjs
const { box, req, until, ok, main, chromium } = require('./t129.cjs');
main(async () => {
  const b = box('f'), P = 3700; await b.open(); const id = await b.add(b.site('target'));
  const form = (head = '') => `<!DOCTYPE html><html><head>${head}</head><body><form method="POST" action="${b.url}/_sys/studio/projects/remove?project=${id}"><button>send</button></form></body></html>`;
  const dir = b.site('page', { 'index.html': form(), 'null.html': form('<meta name="referrer" content="no-referrer">'), 'frame.html': `<iframe src="${b.url}/"></iframe>` });
  require('child_process').spawn(process.execPath, [b.app + '/engine/start.cjs', dir, P, '--dev'], { env: b.env, stdio: 'ignore' });
  await until(() => req('http://localhost:' + P, 'GET', '/').catch(() => 0));
  const c = await chromium.launch(), page = await c.newPage();
  for (const h of ['localhost', '127.0.0.1']) {
    for (const f of ['index', 'null']) {
      await page.goto(`http://${h}:${P}/${f}.html`);
      const [r] = await Promise.all([page.waitForResponse((x) => x.url().startsWith(b.url)), page.click('button')]);
      const s = await r.request().allHeaders(); ok('F-08', r.status() === 403, [h, f, r.status(), s.origin, s['sec-fetch-site']]);
    }
    await page.goto(`http://${h}:${P}/frame.html`); ok('F-08', !page.frames()[1].url().startsWith('http'), page.frames()[1].url());
  }
  ok('F-08', (await b.projects()).some((p) => p.id === id && !p.removed), '一覧から外れた'); await c.close();
});
```

## 9. G: 関係する画面と文書

| ID | 操作 | 期待結果 |
|---|---|---|
| G-01 | Data: フォームのあるプロジェクトで、登録・編集・削除、入力の誤り、データのファイルの食い違いの解消、Scaffold と「Create inbox page」。`post()` で送るときは、画面と同じく `data-t-redirect` を渡し、`records` は実在するエンティティで送る | `docs/ja/studio.md` のとおり。対象のプロジェクトだけが変わり、`b.data/data.db` にそのデータは入らない |
| G-02 | Settings: 値・タイムゾーン・管理者パスワードの保存、誤った値。`post()` で送るときは、画面と同じく `data-t-redirect` を渡す | `_sys/settings.json` に保存される。誤りでは何も保存しない。パスワードの元の値はどこにも出ない |
| G-03 | Publish: `silent(3822)` へ公開 → 約 20 秒待つ。公開したことのあるプロジェクト（`b.own([{ …, ...PUB, publish_host: '127.0.0.1', publish_port: 3822 }])`）でも行い、サーバーの鍵の記録を消す | 進み具合が出て、時間切れの理由で終わり、もう一度送れる。公開したことのある接続先は、公開に失敗しても残る（初めての公開の失敗で残るかは見ない）。パスワードは画面・`data.db`・ログに無い。SSH の鍵は `b.data` にできる |
| G-04 | Export: 「Choose...」で選んで書き出す。2 回目、ページを 1 つ消して 3 回目 | ファイルの数が出る。書き出したファイルの中身が、同じプロジェクトを CLI（`node <b.app>/cli/index.js <プロジェクト> <出力先>`、`env: b.env`）でビルドしたものと同じで、`$BASE` の CLI でビルドしたものとも同じ。消したページの分だけが消える |
| G-05 | Protection: 拒否を起こしたプロジェクトの画面 | 今までどおり件数と理由が出る |
| G-06 | 全画面（一覧・`new`・`project`・`remove`・`data/*`・`settings`・`publish`・`export`）を開き、`a[href]`・`link[rel]`・`script`・`form[action]` を集める | 中へのリンクはすべて 200 で、`{…}` が残らず、コンソールのエラーが無い。「Activate this Project」とヘッダーの「Settings」は無い。GitHub へのリンクの指すファイルがリポジトリにある |
| G-07 | 動いている Studio の `b.url` を、Chromium の `newContext({ javaScriptEnabled: false })` で開き、作る・開く・起動・止める・名前とポート・フォルダの変更・外すを行う | すべてできる（ダイアログは Studio 側に出る） |
| G-08 | 画面のボタンと見出しを、`docs/ja/studio.md` の 1・2 章の「」の語と比べる | 同じつづり。すべてある |
| G-09 | 各画面を幅 600 px と、キーボードだけ（Tab・Enter）で使う。長いパスと、切れ目（空白）の無い 100 文字の名前も入れる。OS の暗い表示でも見る（`b.win.emulateMedia({ colorScheme: 'dark' })`） | 横にはみ出さずに読め、すべてのボタンを押せる。`textarea` と `select` は、暗い画面でほかの欄と同じ見た目（背景・文字・枠の色）。欄と `label` の結び付きは、この issue で作り直した画面（`index`・`new`・`project`・`remove`）だけで見る |
| G-10 | `docs/ja` と `docs/en`・README・CHANGELOG を読む。`git grep -ni -e launcher -e ランチャー -e open-project -e localhost:3000 -- . ':!docs/test-specs'`。`studio/demo.html`（どこからもリンクされない、以前からのページ）は対象外 | ja と en が同じ内容。Launcher の画面を案内する文が残っていない（履歴の取り込みの説明とそのコード、テスト、CHANGELOG は除く）。`studio.md` の 3 章に、`localhost` と IP アドレス以外で開く案内が無く、自分で起動したときの説明は `deployment.md` の開発モードにある。互換性のない変更が CHANGELOG にある。新しい設定・環境変数は無い |
| G-11 | 書き出しの途中で終了: 1 回書き出し、プロジェクトのページを 1 つ消し、残りを全部直してから 2 回目を始める（D-05 の形で 500 ページ）。半分ほど書けたところで `b.close()` →「Quit」 | 10 秒以内に終わる。**前回のファイルは、消したページの分も含めて 1 つも消えない**。書き出し先のファイルの一覧と、記録（`exportFiles`）が一致する。一時ファイルも残らない。起動し直して同じフォルダへ書き出せ、そこで初めて消したページの分が消える |
| G-12 | G-11 を、最後の 1 ページの途中で行う。1 回目の書き出しで最後に書かれたページ（更新時刻で分かる）を、データ 2 万件の一覧にして 1 秒ほどかかるようにし、その 1 つ手前まで書けたら閉じて「Quit」。別の箱で、終わらないページでも行う: 起動の前に、箱の `app/engine/server/static-build.cjs` の `const page = await renderPage(html, composed, relative);` の前に `if (relative === '<最後のページ>' && fs.existsSync(process.env.T129 + '/slow')) await new Promise((r) => setTimeout(r, 30000));` を足し、1 回目の書き出しのあとで `write(b.dir + '/slow', '')` とする | G-11 と同じ。最後のページが書けても、前回のファイルは消えず、記録とも一致する。終わらないページでも、「Quit」から 10 秒ほどで終わり、プロセスが残らない（5 秒待って打ち切る） |
| G-13 | 書き出しの間（D-05 の大きさ）、`GET /` と別のプロジェクトの画面を 0.1 秒おきに開き、別のプロジェクトの「Start preview」も押す | どれも書き出しの終わりを待たずに応える（待つのは長くて 1 ページ分）。書き出しの結果は G-04 と同じく CLI と一致する |
| G-14 | 書き出しの間に、別のプロジェクトを同じフォルダへ書き出す。末尾に `/` を付けたパス、シンボリックリンク経由のパスでも行う | `Another export to this folder is running. Wait until it ends.` で断る。先の書き出しは終わり、別のプロジェクトのファイルは混ざらない。別のフォルダへなら同時に書き出せる |
| G-15 | 書き出しの間に、同じプロジェクトの「Choose...」で別のフォルダを選ぶ | 書き出しは始めのフォルダに最後まで書く。終わったあとの書き出し先は、選んだフォルダのまま |
| G-16 | 前回の書き出しの記録に「.」で始まる名前（`.env`・`.git/HEAD`・`.htaccess`）があるプロジェクト（`b.data/data.db` の `exportDir`・`exportFiles` を、Studio を止めて書く。形は `{ dir, files: [名前], hashes: { 名前: 中身の sha256 }, at }`。`.git/HEAD` だけ書いたあとで中身を変える）で、G-11 と同じく途中で終了し、起動し直して同じフォルダへ書き出す | 途中の終了では、どの名前のファイルも消えない。次の書き出しで、変わっていない `.env` は消え、変えた `.git` は残って画面に名前が出る。`.htaccess` は残る |

## 10. H: 自動テスト

ほかの章と並べない（時間を測るテストがある）。`npm test` は約 2 分、2 つ目は数秒。`engine/tests/` の直下のテストは `npm test` に入らないので、別に動かす。

```bash
export T; T=$(mktemp -d "$W/home.XXXXXX"); : "${T:?}"
( cd "$R" && HOME=$T BRACIFY_STUDIO_HOME=$T XDG_CONFIG_HOME=$T/.config xvfb-run -a npm test ) > "$W/npm.log" 2>&1 || echo "npm test: NG"
( cd "$R/engine" && HOME=$T BRACIFY_STUDIO_HOME=$T node --test tests/*.test.js ) > "$W/top.log" 2>&1 || echo "直下のテスト: NG"
grep -hE '(tests|pass|fail|cancelled|skipped) [0-9]+$' "$W/npm.log" "$W/top.log"
```

| ID | 期待結果 |
|---|---|
| H-01 | 両方とも `fail 0`・`cancelled 0`。スキップは、以前からの 1 件と、環境が無いときだけのもの（IPv6・外向きのアドレス・画面が無いなど。理由が表示される）だけ。`67cf5a2` のテストのうち消したものがあれば、理由が説明できる（`git -C "$R" diff --stat 67cf5a2 -- "*/tests/*"`） |
| H-02 | `engine/tests/studio/studio_app.test.js` が `npm test` に入っていて、本物の Electron のテストがスキップされていない（`skipped` の理由を読む） |
| H-03 | `DISPLAY` が無く、`xvfb-run` も使えないとき（`PATH` を、`node`・`npm`・`git`・`sh` などへのリンクだけのフォルダにする）、Electron のテストだけが理由付きでスキップされ、ほかは成功する |
| H-04 | テストの前後で `state` の出力が変わらず、`pgrep -af electron` と `pgrep -af start.cjs` の一覧に増えたものが無い（もとからあるものは止めない） |
| H-05 | 起動の不具合の再発防止: 写し（`copy(R, …)`）の `gui/server.js` から、`gui` の起動の処理が使うメソッドを 1 つずつ消して `engine/tests/studio/studio_app.test.js` を動かすと、毎回失敗する。消さなければ成功する。画面の無い環境（H-03 の形）でも同じ |

## 11. I: Windows・macOS（未確認。リリースの前に実機で見る）

この仕様書の A〜H は Linux だけで行う。次は**どちらの OS でも確かめていない**ので、結果に「未確認」と書く。

| ID | 見ること |
|---|---|
| I-01 | 起動すると一覧が出る。2 回目の起動で前のウィンドウが前に出る（macOS は Dock からも） |
| I-02 | 本物のフォルダの選択で、作る・開く・選び直すができる。Windows の `C:\`・`D:\`、macOS の `/Volumes/…` の全体は断る |
| I-03 | 「Show files」でエクスプローラー / Finder が開き、`index.html` が選ばれている。macOS で `x.app` という名前のフォルダでもアプリが起動しない |
| I-04 | 大文字小文字だけ違うパス、Windows の短い名前・ジャンクション、macOS のリンクで、二重に登録されない |
| I-05 | ウィンドウを閉じる（macOS は ⌘Q も）・タスクマネージャー / アクティビティモニタで強制終了したあと、プレビューのプロセスが残らない |
| I-06 | 日本語のプロジェクト名（macOS では濁点のある名前も）で、作る・開き直す・プレビュー・書き出しができる |
| I-07 | 外付けのディスクを外す・つなぐで「Folder not found」と元の表示が切り替わる。切れたネットワークドライブがあっても一覧が開く |
| I-08 | 以前の版の一覧と履歴が取り込まれる。プレビューの起動で、余分な Dock のアイコンや黒い画面が出ない |
| I-09 | プレビューを起動したとき（空いている番号を調べるとき）に、OS のファイアウォールの確認画面が出ない。初めて起動した PC でも見る |
| I-10 | IPv6 のある PC で、別のアプリが `::1` だけで使っている番号を「Port」に入れて起動すると、次の番号になり、「Open preview」で自分のサイトが開く |

# テスト仕様書: 保存したら、プレビューが自動で更新される（#132）

## 1. 目的と対象

ファイルや Studio でデータを変えたとき、開発モードのプレビューのタブが正しく 1 回だけ更新されること、入力中の内容を消さないこと、更新が繰り返されないこと、この仕組みが本番・書き出し・公開したサイト・Studio の画面に出ないこと、ほかのサイトから使えず、パス・ファイル名・値が分からないことを確かめる。

- 期待結果のもと: 合意済みの仕様と、この PR の `docs/ja/`（主に `studio.md` の「プレビューの自動更新」）。実装からは作っていない。
- 対象外: ローカルモード（`file://`）の自動更新（docs に制限として書いてある）、Windows・macOS・Firefox（この文書のスクリプトは Linux と Chromium。ほかで確かめるときは 5 章の手順）。

用語:

| 言葉 | 意味 |
|---|---|
| 知らせの接続 | ページがサーバーにつなぐ `/_sys/dev/events`。変更があると「版」が届く |
| 版 | `3f9a1c2b.12.4` の形。起動ごとの乱数（16 進 8 桁）・ページの番号・CSS の番号 |
| タグ | ページの `<head>` に入る `<script src="/_sys/dev/reload.js" data-bracify-live="版" async>` |
| 表示 | 画面の右下に出る「ファイルが変更されました。」の箱。「更新する」と「閉じる」のボタンがある |
| 補足 | 表示の中の「更新すると、入力した内容は消えます。」 |

## 2. 前提

### 2.1 環境と準備

Linux、Node.js 20 以上、`npm ci` 済み、Playwright（Chromium。どのフォルダからでも `require('playwright')` で使えること）。コマンドは bash で、**1 つのシェルで続けて**実行する。プロジェクトはリポジトリの外の一時フォルダに作り、ポートは空きを自動で選ぶ。J-10 には、`127.0.0.1` のほかに、この PC の IPv4 アドレスが 1 つ要る（無ければ NG になる。`hostname -I` で見える）。

```bash
export R=/home/user/Bracify                     # 確かめる版（npm ci 済み）
export MD=$R/docs/test-specs/issue-132.md
export W=$(mktemp -d) BASE; BASE=$W/base; mkdir $BASE    # 変更前の版（0c31a63）
git -C $R archive 0c31a63 | tar x -C $BASE
mkdir -p $BASE/node_modules/@bracify && for x in $R/node_modules/*; do [ "${x##*/}" = @bracify ] || ln -s "$x" $BASE/node_modules/; done
ln -s $BASE/{cli,engine,gui} $BASE/node_modules/@bracify/
[ "$(readlink -f $BASE/node_modules/@bracify/engine)" = "$(readlink -f $BASE/engine)" ] && echo "変更前の版: OK"
awk '/^```js t132.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/t132.cjs; node --check $W/t132.cjs && echo "スクリプト: OK"
```

### 2.2 実行

```bash
run() { for m in "$@"; do timeout 240 node $W/t132.cjs $m > $W/$m.log 2>&1 & done; wait; for m in "$@"; do grep -E '^NG|^ERR|: [0-9]+ / ' $W/$m.log || echo "ERR $m"; done; }
time run files http off web flow docs           # 全部を同時に。1 分以内
```

| モード | 項目 | 確かめる回数 |
|---|---|---|
| `files` | A・B・C（C-09 を除く） | 96 |
| `http` | D〜H | 67 |
| `off` | I | 10 |
| `web` | J〜M | 62 |
| `flow` | N〜T、C-09 | 37 |
| `docs` | U | 14 |

- 合格: 各モードの最後の行が `files: 96 / 96 OK` のように上の回数で終わり、`NG` と `ERR` の行が無い。回数が少なければ、動いていない項目がある。すべての行は `$W/モード.log` にあり、`NG` の行には実際の値が出る。
- 終了コードは、すべて OK なら 0、`NG` があるか 1 項目も動かなければ 1。
- 1 項目だけ動かすときは ID の先頭を付ける: `node $W/t132.cjs flow N-03`。B-05 のように同じ組の項目は、一緒に準備だけが動く。
- `NG` が出たら、まずその項目だけをもう一度動かす。`npm test` などの重い処理と同時に動かすと、待ち時間（8 秒）が足りないことがある。1 回でも NG になった項目は、再実行で OK になっても報告に書く。
- サーバーが 10 秒で止まらないと、`注意: 停止に 10 秒以上かかった` の行を出して、その PID だけを強制終了する。
- スクリプトは、自分で起動したサーバーとブラウザだけを止める。終わったら `rm -rf "${W:?}"`。

**スクリプトが NG を出せることの確認**: 変更前の版に対して動かす。

```bash
mkdir $W/old; (export MD R=$BASE T_WAIT=1500; W2=$W; for m in files http off web flow; do W=$W2/old node $W2/t132.cjs $m > $W2/old/$m.log 2>&1 & done; wait); grep -h '^OK' $W/old/*.log; grep -hc '^NG' $W/old/*.log
```

`OK` は、変わらない動きを確かめる I-01・I-02（2 行ずつ）・I-04・I-05 の 6 行だけで、ほかの 266 行は `NG` になる（`web` と `flow` は、待ち切るので 1 分ほどかかる）。

### 2.3 手で動かす

画面を目で見るとき（5 章）と、`curl` で見るとき。

```bash
node $W/t132.cjs keep          # テスト用のサイトを作り、開発モードで起動して、URL とフォルダを表示する。Ctrl+C で止まる
```

自分のプロジェクトで動かすときは次のとおり（ポート 4132 が使われていたら、`4132` をすべて別の番号に変える）。`--dev` が開発モードで、Studio の「Start」と同じ起動のしかた。無ければ本番モード。

```bash
P=$(mktemp -d); echo '<!DOCTYPE html><html lang="ja"><head><title>t</title></head><body><h1>1</h1></body></html>' > $P/index.html
node $R/engine/start.cjs $P 4132 --dev & PID=$!; until curl -s localhost:4132/ -o $P/.o; do sleep .2; done
curl -s localhost:4132/ | grep -o '<script[^>]*bracify-live[^>]*>'      # タグ
curl -sN --max-time 4 localhost:4132/_sys/dev/events & sleep 1; echo '<h1>2</h1>' > $P/index.html; wait %+    # data: の行が 2 つ。ページの番号が 1 増える
curl -s -o $P/.o -w '%{http_code}\n' -H 'Origin: http://evil.example' localhost:4132/_sys/dev/events                  # 403
kill $PID; wait $PID; rm -rf "${P:?}"
```

### 2.4 t132.cjs

```js t132.cjs
const fs = require('fs'), path = require('path'), http = require('http'), net = require('net'), { spawn, spawnSync } = require('child_process');
const { R, W, BASE, MD } = process.env, [, , MODE, ...only] = process.argv;
const WAIT = +process.env.T_WAIT || 8000, QUIET = 2500; // 更新を待つ上限 ／「更新されない」を見る時間（ミリ秒）
const T0 = path.join(W, `run-${MODE}-${process.pid}`); // 実行ごとのフォルダ
const sqlite = () => require(R + '/node_modules/sqlite3');
const say = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = WAIT) => { for (const end = Date.now() + ms; ;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(40); } };
const write = (d, f, s) => { const p = path.join(d, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const TAG = /<script\b[^>]*\bdata-bracify-live="([^"]*)"[^>]*><\/script>/, VER = /^[0-9a-f]{8}\.\d+\.\d+$/, LIVE = /_sys\/dev|bracify-live|bracifyLive/;

// ---- 結果
let ng = 0, n = 0; const seen = new Set();
const picked = (id) => !only.length || only.some((p) => id.startsWith(p));
const ok = (id, cond, got = '', label = '') => { if (!picked(id)) return; seen.add(id); n++; if (!cond) ng++; say(`${cond ? 'OK' : 'NG'} ${id} ${label}${cond ? '' : ' → ' + String(typeof got === 'string' ? got : JSON.stringify(got)).slice(0, 220)}`); };
const group = async (ids, f) => { if (only.length && !ids.some((i) => only.some((o) => i.startsWith(o) || o.startsWith(i)))) return; let t; try { await Promise.race([f(), new Promise((r, x) => { t = setTimeout(() => x(new Error('90 秒で終わらない')), 90000); })]); clearTimeout(t); } catch (e) { clearTimeout(t); say(`ERR ${ids[0]} の組: ${e.message.split('\n')[0]}`); for (const i of ids.filter((x) => !seen.has(x))) ok(i, false, '途中で止まった: ' + e.message.split('\n')[0]); } };
const rows = (letter) => fs.readFileSync(MD, 'utf8').split('\n').filter((l) => new RegExp(`^\\| ${letter}-\\d+`).test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
const ticks = (c) => [...c.matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// ---- サーバー（自分で起動した PID だけを止める）
const kids = new Set();
process.on('exit', () => { for (const k of kids) k.kill('SIGTERM'); });
// 同時に動くモードと重ならず、OS が外向きの接続に使う番号とも重ならない範囲から、空いているものを選ぶ
let nextPort = 20000 + 1500 * (['files', 'http', 'off', 'web', 'flow', 'keep'].indexOf(MODE) + 1) + 100 * (process.pid % 15);
const freePort = async () => { for (;;) { const p = nextPort++; if (await new Promise((r) => { const s = net.createServer().once('error', () => r(false)).listen(p, () => s.close(() => r(true))); })) return p; } };
function run(args, env = {}) {
  const k = spawn(process.execPath, args, { env: { ...process.env, ...env } }), s = { log: '', pid: k.pid }; kids.add(k);
  s.stop = () => new Promise((r) => { const t = Date.now(); if (k.exitCode !== null || k.signalCode) return r(0); k.on('exit', () => { kids.delete(k); r(Date.now() - t); }); k.kill('SIGTERM'); setTimeout(() => k.kill('SIGKILL'), 10000).unref(); }); // 10 秒で終わらなければ、この PID だけを強制終了する
  for (const o of [k.stdout, k.stderr]) o.on('data', (d) => { s.log += d; });
  k.on('exit', (c, sig) => { s.dead = true; if (sig === 'SIGKILL') say('注意: 停止に 10 秒以上かかった PID ' + s.pid + ' ' + args.slice(0, 2).map((x) => path.basename(x)).join(' ')); });
  return s;
}
async function boot(dir, { port, dev = true, engine = R, wait = true } = {}) { // start.cjs。Studio のプレビューと同じ起動のしかた
  const p = port || await freePort(), s = run([engine + '/engine/start.cjs', dir, String(p), ...(dev ? ['--dev'] : [])], dev ? {} : { BRACIFY_ADMIN_PASSWORD: 'password-1234' });
  Object.assign(s, { port: p, dir, url: 'http://localhost:' + p });
  if (wait && !await until(() => /Server ready/.test(s.log) || s.dead, 20000) || s.dead) throw new Error('サーバーが起動しない ' + s.log.slice(-300));
  return s;
}
async function child(kind, dir, engine = R) { // start.cjs を使わないサーバー: studio ＝ Studio、plain ＝ 指定なしの EngineServer
  const p = await freePort(), s = run([__filename, 'serve', kind, dir, String(p), engine]);
  if (!await until(() => /READY/.test(s.log) || s.dead, 20000) || s.dead) throw new Error(kind + ' が起動しない ' + s.log.slice(-300));
  return Object.assign(s, { port: p, dir, url: 'http://localhost:' + p });
}
async function serve([kind, dir, port, engine]) {
  const s = new (require(engine + '/engine/server/index.cjs'))(+port, () => { }, { sqlite3: sqlite(), ...(kind === 'studio' ? { manageProjects: true } : { publicMinMs: 0 }) });
  await s.start(); await s.setCurrentProjectPath(dir); say('READY');
  process.on('SIGTERM', () => s.stop().catch(() => { }).then(() => process.exit(0)));
}
// ヘッダーとパスを書いたまま送る。応答が終わらないもの（events）は 300 ms で打ち切る
const req = (s, method, p, headers = {}, body = '', cut = 0) => new Promise((done, fail) => {
  const q = http.request({ host: '127.0.0.1', port: s.port, method, path: p, agent: false, headers: { Host: 'localhost:' + s.port, ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (r) => {
    const c = []; const end = () => done({ s: r.statusCode, h: r.headers, b: Buffer.concat(c).toString() });
    r.on('data', (x) => c.push(x)); r.on('end', end); r.on('error', end); if (/event-stream/.test(r.headers['content-type']) || cut) setTimeout(() => { end(); q.destroy(); }, 300);
  }); q.on('error', fail); q.end(body);
});
const get = (s, p, h) => req(s, 'GET', p, h);
const json = (s, m, p, o) => req(s, m, p, { 'Content-Type': 'application/json', Origin: s.url }, JSON.stringify(o));
const form = (s, p, o, back = '/') => req(s, 'POST', p, { 'Content-Type': 'application/x-www-form-urlencoded', Origin: s.url, Referer: s.url + back }, String(new URLSearchParams(o)));
const tagOf = (h) => (TAG.exec(h) || [])[1];
// 知らせの接続を開いたままにする
function feed(s, from = '127.0.0.1') {
  const f = { raw: '', status: 0, closed: false };
  f.q = http.get({ host: '127.0.0.1', localAddress: from, port: s.port, path: '/_sys/dev/events', agent: false }, (r) => { f.status = r.statusCode; f.h = r.headers; r.on('data', (d) => { f.raw += d; }); r.on('error', () => { }); r.on('close', () => { f.closed = true; }); });
  f.q.on('error', () => { f.closed = true; });
  f.all = () => [...f.raw.matchAll(/^data: ?(.*)$/gm)].map((m) => m[1]);
  f.v = () => { const [r, p, c] = (f.all().pop() || '').split('.'); return { r, page: +p, css: +c }; };
  f.close = () => f.q.destroy();
  return f;
}
const open = async (s, from) => { const f = feed(s, from); await until(() => f.status && (f.status !== 200 || f.raw), 3000); return f; };
const diff = (a, b) => `ページ +${b.page - a.page}・CSS +${b.css - a.css}${a.r === b.r ? '' : '・乱数が変わった'}`;
// act のあと、番号がいくつ増えたか。quiet: 更新されないはずのときに待つ時間
async function step(f, act, quiet) { const a = f.v(); await act(); if (quiet) await sleep(quiet); else { await until(() => diff(a, f.v()) !== diff(a, a), Math.min(WAIT, 4000)); await sleep(400); } return diff(a, f.v()); }
const NONE = 'ページ +0・CSS +0', PAGE = 'ページ +1・CSS +0', CSS = 'ページ +0・CSS +1';

// ---- テストデータ
const html = (title, body = '', { head = '', lang = 'ja', js = true } = {}) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>${title}</title>${head}${js ? '<script src="bracify.js"></script>' : ''}</head><body><h1>${title}</h1>${body}</body></html>`;
const CSSLINK = '<link rel="stylesheet" href="style.css">', RED = 'h1{color:rgb(1,1,1)}', color = (i) => `h1{color:rgb(${i},${i},${i})}`;
const SVG = (w) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="5"></svg>`;
const NEWS = '<link data-t-source="news" href="_sys/data/news.json">', LIST = '<ul><li data-t-list="news">{news.title}</li></ul>';
let seq = 0;
function site(files = {}) {
  const d = path.join(T0, `${MODE}-${++seq}`);
  const all = { 'index.html': html('トップ', LIST, { head: CSSLINK + NEWS }), 'style.css': RED, '_sys/data/news.json': '[{"id":"1","title":"知らせ1"}]', ...files };
  for (const [f, s] of Object.entries(all)) { write(d, f, s); fs.utimesSync(path.join(d, f), 1.7e9, 1.7e9); }
  return d;
}

// 外部の SQLite への振り分けを決める（docs/ja/database.md の設定を、プロジェクトのデータに直接入れる）
async function route(d, map) {
  const db = require(R + '/engine/server/db/index.cjs'); db.setDriver(sqlite()); const log = console.log; console.log = () => { };
  try { const m = await db.openProject(d); await m.projectDB.saveConfig('db', Object.entries(map).map(([target_entity, p]) => ({ target_entity, engine: 'sqlite', option: { storage: p } }))); await m.close(); } finally { console.log = log; }
}

// ---- files: 監視の対象、まとめ方、データ（ブラウザなし）
const act = (d, f, how) => {
  const p = path.join(d, f), s = `/* ${Math.random()} */`, over = () => fs.writeFileSync(p, f.endsWith('.json') ? `[{"id":"1","title":"${Math.random()}"}]` : s);
  const swap = () => { fs.writeFileSync(p + '.tmp', s); fs.renameSync(p + '.tmp', p); }, vim = () => { fs.renameSync(p, p + '~'); fs.writeFileSync(p, s); fs.unlinkSync(p + '~'); };
  return { 上書き: over, 新規: () => write(d, f, s), 削除: () => fs.unlinkSync(p), 置換: swap, 退避: vim, 権限だけ: () => fs.chmodSync(p, 0o600), 読むだけ: () => fs.readFileSync(p), 名前の変更: () => fs.renameSync(p, p + '2') }[how];
};
async function files() {
  const table = rows('A').flatMap(([id, fsCell, how, want]) => ticks(fsCell).map((f) => ({ id, f, how, want })));
  const change = table.filter((r) => r.want !== 'なし'), none = table.filter((r) => r.want === 'なし');
  const prepare = (list) => { const d = site(); for (const r of list) if (r.how !== '新規') write(d, r.how === '名前の変更' ? r.f + '/page.html' : r.f, r.f.endsWith('.json') ? '[]' : 'x'); return d; };
  const shard = (k) => group([...new Set(change.map((r) => r.id))], async () => {
    const list = change.filter((r, i) => i % 3 === k); if (!list.some((r) => picked(r.id))) return;
    const s = await boot(prepare(list)), f = await open(s);
    for (const r of list) { if (!picked(r.id)) continue; const got = await step(f, act(s.dir, r.f, r.how)); ok(r.id, got === { ページ: PAGE, CSS }[r.want], got, `${r.f}（${r.how}）`); }
    await s.stop();
  });
  await Promise.all([shard(0), shard(1), shard(2),
    group([...new Set(none.map((r) => r.id))], async () => { // まとめて変え、更新されたときだけ 1 つずつ調べる
      if (!none.some((r) => picked(r.id))) return;
      const s = await boot(prepare(none)), f = await open(s); let got = await step(f, async () => { for (const r of none) { act(s.dir, r.f, r.how)(); await sleep(10); } }, QUIET);
      const alive = await step(f, act(s.dir, 'index.html', '上書き')) === PAGE; // 接続が生きていることの確認
      for (const r of none) { if (got !== NONE && alive) await step(f, act(s.dir, r.f, r.how === '新規' ? '上書き' : r.how), 1500).then((g) => { r.got = g; }); ok(r.id, alive && (r.got || got) === NONE, alive ? r.got || got : '接続が動いていない', `${r.f}（${r.how}）`); }
      await s.stop();
    }),
    group(['B-01', 'B-02', 'B-03', 'B-04', 'B-05', 'B-06'], async () => {
      const s = await boot(site({ 'b.css': RED, 'list.html': html('一覧', LIST, { head: NEWS }) })), f = await open(s), p = (x) => act(s.dir, x, '上書き');
      ok('B-01', (await step(f, () => { for (let i = 0; i < 5; i++) p('index.html')(); })) === PAGE, diff({ page: 0, css: 0 }, f.v()), '続けて 5 回');
      for (const wait of [0, 250, 500, 750]) { await sleep(wait); const g = await step(f, async () => { for (let i = 0; i < 5; i++) { p('index.html')(); await sleep(100); } }); ok('B-02', g === PAGE, g, `100 ms おきに 5 回（開始を ${wait} ms ずらす）`); }
      const n0 = f.all().length, g3 = await step(f, () => { p('index.html')(); p('style.css')(); p('b.css')(); });
      ok('B-03', g3 === 'ページ +1・CSS +1' && f.all().length === n0 + 1, g3 + `・知らせ ${f.all().length - n0} 回`, 'ページと CSS 2 つを同時に');
      const a = f.v(); let first = 0; const t0 = Date.now(), w = setInterval(() => { p('index.html')(); if (!first && f.v().page !== a.page) first = Date.now() - t0; }, 50); await sleep(3000); clearInterval(w); await sleep(500);
      const d = f.v().page - a.page; ok('B-04', first > 0 && first <= 1500 && d >= 2 && d <= 5, `最初の更新 ${first} ms、${d} 回`, '3 秒間、50 ms おきに保存し続ける');
      const title = async () => (/<li\b[^>]*>(.*?)<\/li>/.exec((await get(s, '/list.html')).b) || [])[1];
      await step(f, () => fs.writeFileSync(s.dir + '/_sys/data/news.json', '[{"id":"1","title":"良い"}]')); const good = await title();
      await step(f, () => fs.writeFileSync(s.dir + '/_sys/data/news.json', '[{"id":"1","tit')); const bad = await title();
      const g5 = await step(f, () => fs.writeFileSync(s.dir + '/_sys/data/news.json', '[{"id":"1","title":"直した"}]')); const fixed = await title();
      ok('B-05', good === '良い' && bad === '良い' && fixed === '直した' && g5 === PAGE, [good, bad, fixed, g5], '書きかけの JSON');
      let last = ''; for (let i = 1; i <= 40; i++) { const h = [get(s, '/')]; fs.writeFileSync(s.dir + '/index.html', html('版' + i)); h.push(get(s, '/'), get(s, '/')); await Promise.all(h); await sleep(60); const b = (await get(s, '/')).b; if (!b.includes('<h1>版' + i + '<')) last += ' 版' + i; }
      ok('B-06', !last && tagOf((await get(s, '/')).b), last || 'タグが無い', '保存と表示を同時に 40 回');
      await s.stop();
    }),
    group(['B-07'], async () => {
      const s = await boot(site()); const seen = [];
      for (const how of ['置換', '置換', '上書き', '退避', '上書き']) { const p = s.dir + '/index.html', t = html('保存' + seen.length); if (how === '置換') { fs.writeFileSync(p + '.tmp', t); fs.renameSync(p + '.tmp', p); } else { if (how === '退避') fs.renameSync(p, p + '~'); fs.writeFileSync(p, t); } seen.push(!!await until(async () => (await get(s, '/')).b.includes('<h1>' + /保存\d/.exec(t)[0]), 1500)); }
      ok('B-07', seen.every(Boolean), seen, 'エディタの保存のしかたを変えて 5 回、表示が新しい'); await s.stop();
    }),
    group(['C-10'], async () => {
      const d = site({ 'index.html': html('外', '<ul><li data-t-list="memo">{memo.title}</li></ul>' + FORMS, { head: '<link data-t-source="memo" href="_sys/data/memo.json">' }) }); await route(d, { memo: path.join(T0, 'outer.db') });
      const [st, s] = await studioWith('p3', d), f = await open(s), g = await step(f, () => form(st, '/_sys/studio/records?project=p3&entity=memo', { title: '外の登録' }), QUIET);
        ok('C-10', f.status === 200 && g === NONE && (await get(s, '/')).b.includes('外の登録') && fs.existsSync(path.join(T0, 'outer.db')), g, '外部のデータベースは、手で読み込み直すと出る');
        await st.stop();
    }),
    group(['C-01', 'C-02', 'C-03', 'C-04', 'C-05', 'C-06', 'C-07', 'C-08'], studioData)]);
}
const FORMS = '<form method="POST" action="/_sys/data/news.json"><input name="title"></form><form method="POST" action="/_sys/data/memo.json"><input name="title"></form>';
const copyStudio = () => { const d = path.join(T0, `studio-${MODE}-${++seq}`); fs.cpSync(R + '/studio', d, { recursive: true }); fs.rmSync(d + '/_sys', { recursive: true, force: true }); return d; };
async function studioWith(id, dir) { // Studio（別プロセス）でプロジェクトを登録し、プレビューを起動する
  const st = await child('studio', copyStudio()), port = await freePort(); await json(st, 'POST', '/_sys/data/projects.json', { id, name: id, path: dir, port: String(port), status: 'stopped' });
  await form(st, '/_sys/server/start', { id }); const s = { port, dir, url: 'http://localhost:' + port };
  if (!await until(() => get(s, '/').then((r) => r.s === 200, () => false), 15000)) throw new Error('Studio のプレビューが起動しない');
  return [st, s];
}
const studioPages = (st, id) => ['/', ...walk(st.dir).filter((f) => /\.html$/.test(f) && !f.startsWith('_')).map((f) => `/${f}?project=${id}&id=${id}&entity=news`)];
async function studioData() {
  const [st, s] = await studioWith('p1', site({ 'index.html': html('一覧', LIST + '<ol><li data-t-list="memo">{memo.title}</li></ol>' + FORMS, { head: NEWS + '<link data-t-source="memo" href="_sys/data/memo.json">' }) }));
  const f = await open(s), body = async () => (await get(s, '/')).b, rec = (what, e, id, o = {}) => form(st, `/_sys/studio/records${what}?project=p1&entity=${e}${id ? '&id=' + id : ''}`, o);
  await body();
  for (const [id, e, max] of [['C-01', 'news', 2], ['C-02', 'memo', 1]]) {
    const good = (g) => new RegExp(`^ページ \\+[1${max > 1 ? 2 : ''}]・CSS \\+0$`).test(g);
    let g = await step(f, () => rec('', e, '', { title: e + '登録' })); ok(id, good(g) && (await body()).includes(e + '登録'), g, `${e} を登録`);
    const rid = e === 'news' ? (JSON.parse(fs.readFileSync(s.dir + '/_sys/data/news.json')).find((x) => x.title === 'news登録') || {}).id : await memoId(s.dir);
    g = await step(f, () => rec('/update', e, rid, { title: e + '更新' })); ok(id, good(g) && (await body()).includes(e + '更新'), g, `${e} を更新`);
    if (e === 'memo') { g = await step(f, () => rec('/update', e, rid, { title: e + '更新' }), QUIET); ok('C-03', g === NONE && f.status === 200, g, '同じ内容で更新'); }
    g = await step(f, () => rec('/delete', e, rid)); ok(id, good(g) && !(await body()).includes(e + '更新'), g, `${e} を削除`);
  }
  let g = await step(f, async () => { for (const p of studioPages(st, 'p1')) await get(st, p); }, QUIET);
  ok('C-04', g === NONE && f.status === 200, g, 'Studio の画面を開くだけ');
  g = await step(f, async () => { await json(s, 'POST', '/_sys/data/memo.json', { id: 'm1', title: '自分' }); await json(s, 'PUT', '/_sys/data/memo.json?id=m1', { id: 'm1', title: '自分2' }); await form(s, '/_sys/data/memo.json', { title: 'フォーム' }); await req(s, 'DELETE', '/_sys/data/memo.json?id=m1', { Origin: s.url }); }, QUIET);
  ok('C-05', g === NONE && f.status === 200 && (await body()).includes('フォーム'), g, 'プレビュー自身の POST・PUT・DELETE');
  g = await step(f, () => fs.writeFileSync(s.dir + '/_sys/data/news.json', '[{"id":"9","title":"直接"}]')); const g2 = await step(f, async () => { for (let i = 0; i < 3; i++) await body(); }, QUIET);
  ok('C-06', g === PAGE && g2 === NONE && (await body()).includes('直接'), [g, g2], 'JSON を保存し、3 回表示する');
  await json(s, 'POST', '/_sys/data/news.json', { id: 'v', title: '訪問者' }); fs.writeFileSync(s.dir + '/_sys/data/news.json', '[{"id":"9","title":"あとの保存"}]'); await sleep(300); const kept = await body();
  ok('C-07', kept.includes('訪問者') && kept.includes('直接') && !kept.includes('あとの保存') && !!tagOf(kept), kept.slice(-300), 'フォームのデータがあるときの JSON の保存');
  const t = Date.now(), stop = await form(st, '/_sys/server/stop', { id: 'p1' }); await until(() => f.closed, 3000);
  ok('C-08', f.status === 200 && stop.s < 400 && !/error=/.test(stop.h.location || '') && f.closed && Date.now() - t < 3000 && await get(s, '/').then(() => false, () => true), [stop.s, stop.h.location, f.closed, Date.now() - t], '接続したまま Studio で停止');
  await st.stop();
}
const memoId = (d) => new Promise((r) => { const db = new (sqlite().Database)(d + '/_sys/data.db', 1); db.get("SELECT id FROM data_records WHERE entity = 'memo'", (e, x) => db.close(() => r(x && x.id))); });

// ---- http: 接続先、断る相手、タグ、漏れ、上限、停止
async function httpMode() {
  await Promise.all([
    group(['D-', 'E-', 'F-01', 'F-02', 'F-03', 'F-04', 'F-05', 'G-'], async () => {
      const s = await boot(site({ '404.html': html('E404', '', { js: false }), '500.html': html('E500', '', { js: false }), 'old.htm': '<p>静的</p>', 'need.html': html('必須', '{n.title}', { head: '<link data-t-source="n" href="_sys/data/news.json?id={?id}" data-t-required>' }) })), port = s.port;
      const ev = await get(s, '/_sys/dev/events'), js = await get(s, '/_sys/dev/reload.js'), top = await get(s, '/');
      ok('D-01', ev.s === 200 && ev.h['content-type'] === 'text/event-stream; charset=utf-8' && /^data: [0-9a-f]{8}\.\d+\.\d+\n\n$/.test(ev.b) && ev.b.includes(tagOf(top.b)), [ev.s, ev.h['content-type'], ev.b, tagOf(top.b)], 'events');
      ok('D-02', js.s === 200 && js.h['content-type'] === 'text/javascript; charset=utf-8' && js.b.length > 100, [js.s, js.h['content-type']], 'reload.js');
      for (const [r, x] of [[ev, 'events'], [js, 'reload.js']])
        ok('D-03', r.s === 200 && r.h['cache-control'] === 'no-store' && r.h['x-content-type-options'] === 'nosniff' && r.h['cross-origin-resource-policy'] === 'same-origin' && !Object.keys(r.h).some((k) => k.startsWith('access-control')), r.h, x + ' のヘッダー');
      for (const m of ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) { const r = await req(s, m, '/_sys/dev/events', { Origin: s.url }), j = await req(s, m, '/_sys/dev/reload.js', { Origin: s.url });
        ok('D-04', ev.s === 200 && [r, j].every((x) => x.s >= 400 && !/event-stream|javascript/.test(x.h['content-type'])), [r.s, j.s], m); }
      ok('D-05', ev.s === 200 && !s.log.includes('GET /_sys/dev'), /.*GET \/_sys\/dev.*/.exec(s.log) || ev.s, 'サーバーのログに出ない');
      for (const [id, host, origin, site_, want] of rows('E').filter((c) => c.length === 5)) {
        if (!picked(id)) continue; const h = {}; const v = (c) => ticks(c)[0] && ticks(c)[0].replace('PORT', port);
        if (v(host)) h.Host = v(host); if (v(origin)) h.Origin = v(origin); if (v(site_)) h['Sec-Fetch-Site'] = v(site_);
        const a = await get(s, '/_sys/dev/events', h), b = await get(s, '/_sys/dev/reload.js', h);
        ok(id, a.s === +want && b.s === +want && (want === '200' || a.b === 'Forbidden' && b.b === 'Forbidden'), [a.s, a.b.slice(0, 40), b.s], `${v(host) || ''} ${v(origin) || ''} ${v(site_) || ''}`);
      }
      const raw = await new Promise((r) => { let t = ''; const c = net.connect(port, '127.0.0.1', () => c.write('GET /_sys/dev/events HTTP/1.0\r\n\r\n')); c.on('data', (d) => { t += d; }); c.on('close', () => r(t)); setTimeout(() => c.destroy(), 500); });
      ok('E-30', /^HTTP\/1\.1 403/.test(raw) && /Forbidden$/.test(raw), raw.slice(0, 60), 'Host の無い HTTP/1.0');
      for (const host of ['my-pc:' + port, 'evil.example']) { const r = await get(s, '/', { Host: host }); ok('E-31', ev.s === 200 && r.s === 200 && !LIVE.test(r.b), [r.s, tagOf(r.b)], host + ' で開いたページ'); }
      for (const host of ['127.0.0.1:' + port, '192.168.1.10:' + port, '[::1]:' + port]) { const r = await get(s, '/', { Host: host }); ok('E-32', VER.test(tagOf(r.b)), r.s, host + ' で開いたページ'); }
      // タグ
      const one = (r) => (r.b.match(new RegExp(TAG, 'g')) || []).length === 1 && VER.test(tagOf(r.b)), T = async (id, p, st, want, h, m = 'GET') => { const r = await req(s, m, p, h); ok(id, ev.s === 200 && r.s === st && (want ? one(r) && /<head>[^]*data-bracify-live[^]*<\/head>/.test(r.b) : !LIVE.test(r.b)), [r.s, (r.b.match(new RegExp(TAG, 'g')) || []).length], `${m} ${p}`); return r; };
      ok('F-01', /<script src="\/_sys\/dev\/reload\.js" data-bracify-live="[^"]+" async(="")?><\/script>/.test(top.b), (TAG.exec(top.b) || [])[0], 'タグの形');
      await T('F-02', '/', 200, true); await T('F-02', '/index.html?a=1', 200, true); await T('F-02', '/404.html', 404, true); await T('F-02', '/500.html', 200, true); await T('F-02', '/none.html', 404, true); await T('F-02', '/need.html?id=zz', 404, true);
      await T('F-03', '/no.png', 404, false); await T('F-03', '/index.html', 200, false, { Origin: s.url }, 'POST'); await T('F-03', '/old.htm', 200, false); await T('F-03', '/style.css', 200, false); await T('F-03', '/bracify.js', 200, false); await T('F-03', '/_sys/data/news.json', 403, false); await T('F-03', '/%zz', 400, false); await T('F-03', '/_sys/dev/other', 403, false);
      const hd = await req(s, 'HEAD', '/'), again = await get(s, '/'), nm = await get(s, '/', { 'If-None-Match': top.h.etag });
      ok('F-04', !!tagOf(top.b) && hd.h.etag === top.h.etag && again.b === top.b && nm.s === 304, [hd.h.etag, top.h.etag, nm.s], '変更が無ければ HEAD・GET・304 がそろう');
      const f = await open(s); await step(f, act(s.dir, 'style.css', '上書き')); const ch = await get(s, '/', { 'If-None-Match': top.h.etag });
        ok('F-05', ch.s === 200 && tagOf(ch.b) === f.all().pop() && tagOf(ch.b) !== tagOf(top.b), [ch.s, tagOf(ch.b), f.all().pop()], '変更のあとは新しい版で 200');
      // 漏れ
      for (const x of ['himitsu-page.html', '_parts/himitsu.html', 'himitsu.css']) await step(f, act(s.dir, x, '新規')); await step(f, () => write(s.dir, '_sys/data/himitsu.json', '[{"id":"1","v":"SECRET-VALUE"}]'));
      ok('G-01', f.v().page >= 3 && /^(data: [0-9a-f]{8}\.\d+\.\d+\n\n|: \n\n)+$/.test(f.raw), f.raw || f.status, 'events の全文は版だけ');
      const texts = [f.raw, JSON.stringify(f.h), js.b, JSON.stringify(js.h), ...((await get(s, '/')).b.match(TAG) || [])].join('\n');
      ok('G-02', js.s === 200 && ![s.dir, R, path.basename(s.dir), 'himitsu', 'SECRET-VALUE', 'news'].some((x) => texts.includes(x)), [s.dir, 'himitsu', 'news'].filter((x) => texts.includes(x)), 'パス・名前・値が無い');
      f.close(); await s.stop();
    }),
    group(['F-06', 'F-07'], async () => {
      const s = await boot(site()), a = await get(s, '/none.html'), i = await get(s, '/no.png');
      ok('F-06', a.s === 404 && !!tagOf(a.b) && a.b.replace(/<[^>]*>/g, '').trim() === 'Not Found' && /no-store/.test(a.h['cache-control']), [a.s, a.b], '404.html が無いときの 404');
        ok('F-06', !!tagOf(a.b) && i.s === 404 && i.b === 'Not Found', i.b, '画像の 404 は文字だけ');
      await s.stop();
      const d = site({ 'bad.html': html('b', '', { head: '<link data-t-source="ng" href="_sys/data/ng.json?id=1" data-t-required>' }) }); await route(d, { ng: d + '/_parts' }); fs.mkdirSync(d + '/_parts', { recursive: true });
      const s2 = await boot(d), e = await get(s2, '/bad.html'); ok('F-07', e.s === 500 && !!tagOf(e.b) && e.b.replace(/<[^>]*>/g, '').trim() === 'Internal Server Error', [e.s, e.b], '500.html が無いときの 500'); await s2.stop();
    }),
    group(['H-01', 'H-02', 'H-03', 'H-04'], async () => {
      const s = await boot(site()), five = []; for (let i = 0; i < 5; i++) five.push(await open(s));
      ok('H-01', five.map((f) => f.status).join() === '200,200,200,200,503', five.map((f) => f.status), '同じ相手から 5 本'); await sleep(200); ok('H-01', five.slice(0, 4).every((f) => f.status === 200 && !f.closed), five.map((f) => f.closed), '前の 4 本は切れない');
      five[0].close(); const nw = await until(async () => { const f = await open(s); return f.status === 200 && f; }, 2000); ok('H-02', !!nw, '', '1 本閉じると、つながる');
      for (let i = 0; i < 100; i++) { const f = feed(s); await sleep(3); f.close(); } five.slice(1).forEach((f) => f.close()); if (nw) nw.close(); await sleep(200);
      const four = []; for (let i = 0; i < 4; i++) four.push((await open(s)).status); ok('H-03', four.join() === '200,200,200,200', four, '開いてすぐ閉じるのを 100 回のあと、4 本つながる');
      const many = []; if (process.platform === 'linux') { for (let i = 2; i <= 14; i++) many.push(...await Promise.all([0, 1, 2, 3].map(() => open(s, '127.0.0.' + i)))); const c = many.filter((f) => f.status === 200).length;
        ok('H-04', c === 46 && many.length - c === many.filter((f) => f.status === 503).length, c, '全体で 50 本まで（先の 4 本 + 46 本）'); }
      const t = await s.stop(); ok('H-05', four[0] === 200 && t < 2000, t + ' ms', '50 本つないだまま停止'); 
    }),
    group(['H-06'], async () => { const s = await boot(site()), f = await open(s); await until(() => /^: $/m.test(f.raw), f.status === 200 ? 28000 : 0);
      ok('H-06', f.status === 200 && /^: $/m.test(f.raw) && !f.closed, [f.status, f.raw.slice(-40)], '25 秒ごとの空の行で、接続が続く');
      await s.stop(); }),
    group(['H-07'], async () => { // 起動の途中
      const big = {}; for (let i = 0; i < 6; i++) big[`_sys/data/big${i}.json`] = JSON.stringify(Array.from({ length: 300 }, (_, k) => ({ id: String(k), title: 't' + k })));
      const s = await boot(site(big), { wait: false }), seen = new Set(); let f; await until(async () => { f = feed(s); await until(() => f.status || f.closed, 1000); if (f.status) seen.add(f.status); return f.status && f.status !== 503; }, 15000);
      await until(() => /Server ready/.test(s.log), 10000); await sleep(300); const now = tagOf((await get(s, '/')).b);
        ok('H-07', f.status === 200 && f.all()[0] === now && !f.closed && [...seen].every((x) => x === 503 || x === 200) && f.all().length === 1, [[...seen], f.closed, f.all(), now], '起動の途中につながっても、最初に届くのは準備のあとの版');
        await s.stop();
    }),
    group(['H-09'], async () => { // ブラウザが先に開いておくだけの接続
      const s = await boot(site()), f = await open(s), c = net.connect(s.port, '127.0.0.1'); c.on('error', () => { }); await sleep(300); const t = await s.stop(); c.destroy(); ok('H-09', f.status === 200 && t < 2000, t + ' ms', '何も送っていない接続が残っていても、停止が終わる');
    }),
    group(['H-10'], async () => { // 送信の途中で止める
      const s = await boot(site()), f = await open(s), body = '{"id":"h1","title":"途中"}'; let got = ''; const c = net.connect(s.port, '127.0.0.1'); c.on('error', () => { }); c.on('data', (d) => { got += d; });
      c.write(`POST /_sys/data/memo.json HTTP/1.1\r\nHost: localhost:${s.port}\r\nOrigin: ${s.url}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n` + body.slice(0, 10)); await sleep(300);
      const end = s.stop(); await sleep(700); const alive = !s.dead, t0 = Date.now(); c.write(body.slice(10)); await until(() => /\r\n\r\n/.test(got), 3000); await end; const t = Date.now() - t0; c.destroy();
      ok('H-10', f.status === 200 && f.closed && alive && /^HTTP\/1\.1 302 /.test(got) && await memoId(s.dir) === 'h1' && t < 9000, [alive, got.split('\r\n')[0], t], '停止の始まる前に来た送信は、最後まで応答して保存する');
    }),
    group(['H-08'], async () => { const s = await boot(site()), a = await open(s); const t = await s.stop(), s2 = await boot(s.dir, { port: s.port }), b = await open(s2);
      ok('H-08', t < 2000 && a.closed && VER.test(b.all()[0]) && a.v().r !== b.v().r, [t, a.all(), b.all()], '起動し直すと、版の先頭 8 桁が変わる');
      await s2.stop(); })
  ]);
}

// ---- off: 本番・書き出し・Studio・公開と、変わらない動き
const walk = (d, b = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name), b) : [path.relative(b, path.join(d, e.name))]).sort();
async function off() {
  const extra = { '404.html': html('E404', '', { js: false }), '500.html': html('E500', '', { js: false }), 'login.html': html('ログイン'), 'admin.html': html('管理', '', { head: '<meta name="bracify-access" content="admin">' }), 'contact.html': html('問い合わせ', '<form method="POST" action="/_sys/data/contacts.json" data-t-access="public"><input name="name" required></form>'), 'sub/page.html': html('下'), 'a.svg': SVG(5) };
  const URLS = ['/', '/index.html?x=1', '/contact.html', '/sub/page.html', '/admin.html', '/404.html', '/500.html', '/none.html', '/no.png', '/style.css', '/a.svg', '/bracify.js', '/engine/engine.cjs', '/_sys/data/news.json', '/_sys/dev/events', '/_sys/dev/reload.js', '/_sys/dev/', '/_parts/x.html', '/%zz', '/sub/', '/engine/live-reload-client.js', '/engine/server/live-reload-client.js'];
  const norm = (b) => b.replace(/(name="data-t-ts" value=")[^"]*/g, '$1');
  const shape = async (s, m, p, dev) => { const r = m === 'POST' ? await form(s, p, { title: 'x' }) : await req(s, m, p); const h = { ...r.h }; for (const k of ['date', ...(dev || p === '/contact.html' || p === '/bracify.js' || p.startsWith('/engine') ? ['etag', 'content-length', 'last-modified'] : ['last-modified'])]) delete h[k]; return JSON.stringify([r.s, h, dev ? norm(r.b).replace(TAG, '') : norm(r.b)]); };
  const pair = async (id, make, dev, label) => group([id], async () => {
    const [a, b] = await Promise.all([make(R, site(extra)), make(BASE, site(extra))]), bad = [];
    for (const m of ['GET', 'HEAD', 'POST']) for (const p of m === 'POST' ? ['/_sys/data/memo.json', '/index.html', '/_sys/dev/events', '/none.html'] : URLS) {
      if (dev && (p === '/none.html' || /_sys\/dev\/[er]/.test(p))) continue;
      const strip = (t) => t.replaceAll(String(a.port), 'P').replaceAll(String(b.port), 'P'), [x, y] = [strip(await shape(a, m, p, dev)), strip(await shape(b, m, p, dev))]; if (x !== y && !(/bracify\.js|engine\.cjs/.test(p))) bad.push(`${m} ${p}: ${x.slice(0, 200)} ／ ${y.slice(0, 200)}`);
    }
    const tag = LIVE.test((await get(a, '/')).b); ok(id, !bad.length && tag === dev, bad.length ? bad.join('\n') : 'タグの有無が違う: ' + tag, label);
    if (!dev) { const e = await get(a, '/_sys/dev/events'), j = await get(a, '/_sys/dev/reload.js'); ok(id, e.s === 403 && j.s === 403 && e.b === 'Access Denied' && j.b === 'Access Denied', [e.s, e.b, j.s], label + '：2 つの URL は 403'); }
    if (id === 'I-01') { write(a.dir, 'sub/page.html', html('変えた')); await sleep(1500); ok('I-04', (await get(a, '/sub/page.html')).b.includes('<h1>下<') && !a.dead, '', '本番は、保存しても再起動まで変わらない'); }
    await Promise.all([a.stop(), b.stop()]);
  });
  const clean = (d) => walk(d).filter((f) => LIVE.test(fs.readFileSync(path.join(d, f), 'latin1')));
  await Promise.all([pair('I-01', (e, d) => boot(d, { dev: false, engine: e }), false, '本番モード'), pair('I-02', (e, d) => child('plain', d, e), false, '起動の指定なしのサーバー'), pair('I-03', (e, d) => boot(d, { engine: e }), true, '開発モード（タグを除く）'),
    group(['I-05'], async () => {
      const src = site(extra), out = [R, BASE].map((e, i) => { const o = path.join(T0, 'cli-out' + i), r = spawnSync(process.execPath, [e + '/cli/index.js', src, o], { encoding: 'utf8' }); return { o, r }; });
      const [a, b] = out.map(({ o }) => walk(o));
        ok('I-05', out.every((x) => x.r.status === 0) && a.length > 5 && !clean(out[0].o).length && a.join() === b.join() && a.every((f) => f === 'bracify.js' || fs.readFileSync(path.join(out[0].o, f)).equals(fs.readFileSync(path.join(out[1].o, f)))), [a, b, clean(out[0].o)], 'CLI の書き出しが変更前と同じ');
    }),
    group(['I-06', 'I-07', 'I-08'], async () => {
      const [st, s] = await studioWith('p1', site(extra)), out = path.join(T0, 'studio-out'), r = await form(st, '/_sys/studio/export?project=p1', { dir: out });
      const live = !!tagOf((await get(s, '/')).b), list = fs.existsSync(out) ? walk(out) : [];
        ok('I-06', live && /exported=/.test(r.h.location || '') && list.length > 5 && !clean(out).length, [live, r.h.location, list.length && clean(out)], 'プレビューを動かしながら Studio で書き出す');
      const bad = [], pages = studioPages(st, 'p1'); for (const p of pages) { const x = await get(st, p); if (x.s >= 500 || LIVE.test(x.b)) bad.push(p + ' ' + x.s); }
      const e = await get(st, '/_sys/dev/events'), j = await get(st, '/_sys/dev/reload.js'); ok('I-07', live && pages.length > 6 && !bad.length && e.s === 403 && j.s === 403, [bad, e.s, j.s], `Studio の画面 ${pages.length} 枚に無い`);
      const { projectFiles } = require(R + '/engine/server/publish/publisher.cjs'), names = projectFiles(s.dir).map((f) => path.join(s.dir, f)), start = fs.readFileSync(R + '/engine/server/publish/scripts.cjs', 'utf8');
      ok('I-08', live && names.length > 5 && names.every((f) => !LIVE.test(fs.readFileSync(f, 'latin1'))) && /start\.cjs/.test(start) && !start.includes('--dev'), names.length, '公開で送るファイルと、公開先の起動のしかた'); await st.stop();
    })]);
}

// ---- ブラウザ
let browser; const chrome = async () => browser || (browser = require('playwright').chromium.launch(), browser = await browser);
const INIT = ({ hidden }) => { // 閉じた Shadow DOM の中を見る・開いた回数を数える・タブの表示と非表示をまねる
  const at = Element.prototype.attachShadow; Object.defineProperty(window, '__roots', { value: [], enumerable: false });
  Element.prototype.attachShadow = function (i) { const r = at.call(this, i); window.__roots.push([i.mode, r]); return r; };
  if (window.top !== window) return; try { sessionStorage.t_loads = +(sessionStorage.t_loads || 0) + 1; } catch (e) { /* */ }
  let vis = hidden ? 'hidden' : 'visible'; Object.defineProperty(document, 'visibilityState', { get: () => vis }); Object.defineProperty(document, 'hidden', { get: () => vis === 'hidden' });
  Object.defineProperty(window, '__vis', { value: (v) => { vis = v; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); }, enumerable: false });
};
async function view(s, p = '/', { ctx, hidden, goto = true } = {}) {
  const c = ctx || await (await chrome()).newContext(), page = await c.newPage(), v = { p: page, ctx: c, s, errors: [] }; await page.addInitScript(INIT, { hidden });
  page.on('pageerror', (e) => v.errors.push(e.message));
  page.on('response', (r) => { if (r.url().endsWith('/_sys/dev/events')) { v.events = (v.events || 0) + 1; if (r.status() === 200) { v.live = true; v.child = v.child || r.frame() !== page.mainFrame(); } } });
  v.ev = async (f, a) => { for (let i = 0; ; i++) try { return await page.evaluate(f, a); } catch (e) { if (i > 40 || !/context|navigat|of null/i.test(e.message)) throw e; await sleep(50); } };
  v.loads = () => v.ev(() => +sessionStorage.t_loads); v.mark = () => v.ev(() => { window.t_mark = 1; }); v.marked = () => v.ev(() => window.t_mark === 1);
  v.h1 = () => v.ev(() => document.querySelector('h1') && document.querySelector('h1').textContent); v.color = () => v.ev(() => getComputedStyle(document.querySelector('h1')).color);
  // 表示: html の直下にある、見えている箱
  v.bar = () => v.ev(() => { const x = window.__roots.filter(([, r]) => r.host.parentNode === document.documentElement); if (!x.length) return null; const [mode, r] = x[0], b = [...r.querySelectorAll('button')], q = r.host.getBoundingClientRect(), hit = b.every((e) => { const c = e.getBoundingClientRect(); return document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2) === r.host; }); return { count: x.length, mode, text: r.textContent, buttons: b.map((e) => [e.textContent, e.getAttribute('aria-label')]), at: b.map((e) => { const c = e.getBoundingClientRect(); return [c.x + c.width / 2, c.y + c.height / 2]; }), role: !!(r.querySelector('[role=status]') || r.host.getAttribute('role') === 'status'), hit, corner: innerWidth - q.right < 60 && innerHeight - q.bottom < 60 && q.x >= 0 && q.y >= 0 }; });
  v.press = async (i) => { const b = await v.bar(); if (!b || !b.at[i]) throw new Error('表示のボタンが無い'); await page.mouse.click(...b.at[i]); };
  v.go = async (u) => { v.live = false; await page.goto(s.url + u); await until(() => v.live, Math.min(WAIT, 3000)); await v.mark(); };
  if (goto) await v.go(p); return v;
}
const MSG = 'ファイルが変更されました。', LOSE = '更新すると、入力した内容は消えます。';
// 保存 → 1 回だけ読み込み直したか
const reloads = async (v, change, { ms = WAIT, more = 500 } = {}) => { const a = await v.loads(); await change(); const y = await until(async () => await v.loads() > a, ms); await sleep(more); return y && await v.loads() - a === 1 && !await v.bar(); };
const holds = async (v, change) => { const a = await v.loads(); await change(); const b = await until(v.bar); await sleep(500); return b && await v.loads() === a && await v.marked() ? b : null; };
const put = (s, f, t) => () => write(s.dir, f, t);

async function web() {
  const J = (id, ids, f) => group(ids, f);
  const ext = http.createServer((q, r) => { ext.n = (ext.n || 0) + 1; r.setHeader('Content-Type', 'text/css'); r.end('h1{margin-left:7px}'); }); await new Promise((r) => ext.listen(0, r)); const X = `http://127.0.0.1:${ext.address().port}/ext.css`;
  await chrome();
  await Promise.all([
    J('', ['J-01', 'J-02', 'J-03', 'J-04', 'J-05', 'J-06', 'J-07', 'J-08', 'J-09', 'J-10'], async () => {
      const s = await boot(site({ 'index.html': html('1', '<div data-t-include="_parts/foot.html"></div><img src="a.svg"><i id="j"></i>' + LIST, { head: CSSLINK + NEWS + '<script src="a.js" defer></script>' }), '_parts/foot.html': '<p id="f">部品1</p>', 'a.svg': SVG(10), 'a.js': 'document.getElementById("j").textContent="js1"', 'plain.html': html('素', '', { js: false }) })), v = await view(s);
      const T = async (id, change, look, want, label) => { await v.mark(); const y = await reloads(v, change), g = await until(async () => await v.ev(look) === want, 1500) || await v.ev(look); ok(id, y && g === true, [y, g], label); }, src = () => fs.readFileSync(s.dir + '/index.html', 'utf8');
      await T('J-01', () => write(s.dir, 'index.html', src().replace('<h1>1', '<h1>2')), () => document.querySelector('h1').textContent, '2', 'ページ'); await T('J-02', put(s, '_parts/foot.html', '<p id="f">部品2</p>'), () => document.querySelector('#f').textContent, '部品2', '部品');
      await T('J-03', put(s, 'a.js', 'document.getElementById("j").textContent="js2"'), () => document.querySelector('#j').textContent, 'js2', 'JavaScript'); await T('J-04', put(s, 'a.svg', SVG(20)), () => document.images[0].naturalWidth, 20, '画像');
      await T('J-05', put(s, '_sys/data/news.json', '[{"id":"1","title":"知らせ2"}]'), () => document.querySelector('li').textContent, '知らせ2', 'データのファイル');
      await v.ev(() => { document.body.style.height = '3000px'; scrollTo(0, 0); });
        ok('J-06', await reloads(v, () => { for (let i = 0; i < 5; i++) write(s.dir, 'index.html', src().replace(/<h1>.*?</, `<h1>続${i}<`)); }) && await v.h1() === '続4', await v.h1(), '続けて 5 回保存');
      await v.go('/new.html'); const y = await reloads(v, put(s, 'new.html', html('できた'))); ok('J-07', y && await v.h1() === 'できた', await v.h1(), '無いページを開いたまま、ファイルを作る');
      await v.go('/plain.html'); ok('J-08', await reloads(v, put(s, 'plain.html', html('素2', '', { js: false }))) && await v.h1() === '素2', await v.h1(), 'bracify.js を読み込まないページ');
      await v.go('/plain.html');
        await v.ev(() => { document.body.insertAdjacentHTML('beforeend', '<div style="height:4000px"></div>'); }); write(s.dir, 'plain.html', html('素3', '<div style="height:4000px"></div>', { js: false })); await until(async () => await v.h1() === '素3');
        await v.ev(() => scrollTo(0, 700)); await reloads(v, put(s, 'plain.html', html('素4', '<div style="height:4000px"></div>', { js: false })));
        ok('J-09', await v.h1() === '素4' && await until(async () => await v.ev(() => scrollY) === 700, 1500), await v.ev(() => scrollY), 'スクロールの位置が残る');
      const ip = Object.values(require('os').networkInterfaces()).flat().find((x) => x.family === 'IPv4' && !x.internal), w = ip && await view({ ...s, url: `http://${ip.address}:${s.port}` }, '/plain.html');
        ok('J-10', w && await reloads(w, put(s, 'plain.html', html('素5'))) && await w.h1() === '素5', ip ? w && await w.h1() : 'IPv4 のアドレスが無い', 'この PC の IP アドレスで開く');
        await s.stop();
    }),
    J('', ['K-01', 'K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07', 'K-08'], async () => {
      const s = await boot(site({ 'index.html': html('CSS', '<form><input id="t" value="はじめ"></form>', { head: `<link rel="stylesheet" href="style.css?v=1" media="screen"><link rel="stylesheet" href="b.css"><link rel="stylesheet" href="${X}">` }), 'b.css': 'h1{padding-left:3px}', 'ext.html': html('外', '', { head: `<style>@import "${X}";</style>` + CSSLINK }) })), v = await view(s), links = () => v.ev(() => [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => new URL(l.href).pathname + '|' + l.media + '|' + new URL(l.href).searchParams.get('v')).join());
      const l0 = await links(), n0 = ext.n; await v.p.fill('#t', '入力中'); const same = async () => await v.marked() && await v.ev(() => document.querySelector('#t').value === '入力中' && document.activeElement.id === 't');
      for (const i of [2, 3, 4]) { write(s.dir, 'style.css', color(i)); const y = await until(async () => await v.color() === `rgb(${i}, ${i}, ${i})`); ok('K-01', y && await same(), await v.color(), `${i - 1} 回目の CSS の保存`); }
      await sleep(300);
        ok('K-02', await v.color() === 'rgb(4, 4, 4)' && await links() === l0, await links(), '<link> の数・順番・media・元のクエリが同じ');
        ok('K-03', await v.color() === 'rgb(4, 4, 4)' && ext.n === n0, `${ext.n - n0} 回`, '外部の CSS を取り直さない');
        ok('K-04', await v.color() === 'rgb(4, 4, 4)' && !await v.bar(), await v.bar(), 'CSS だけなら表示は出ない');
      await v.p.route('**/style.css*', (r) => r.abort()); write(s.dir, 'style.css', color(5)); write(s.dir, 'b.css', 'h1{padding-left:9px}');
        const pad = () => v.ev(() => getComputedStyle(document.querySelector('h1')).paddingLeft); const y = await until(async () => await pad() === '9px');
        await sleep(300);
        ok('K-05', y && await v.color() === 'rgb(4, 4, 4)' && await links() === l0, [await pad(), await v.color(), await links()], '読めなかった CSS は、古いまま残る');
        await v.p.unroute('**/style.css*');
      const b = await holds(v, () => { write(s.dir, 'b.css', 'h1{padding-left:11px}');
        write(s.dir, 'index.html', fs.readFileSync(s.dir + '/index.html', 'utf8').replace('<h1>CSS', '<h1>CSS2')); });
        ok('K-06', b && await until(async () => await pad() === '11px') && await same(), [!!b, await pad()], '入力中に、ページと CSS を同時に保存');
      await v.go('/ext.html'); write(s.dir, 'style.css', color(6)); ok('K-07', await until(async () => await v.color() === 'rgb(6, 6, 6)') && await v.marked(), await v.color(), '外部だけの @import なら読み込み直さない');
      await v.go('/ext.html');
        ok('K-08', await reloads(v, () => { write(s.dir, 'ext.html', html('外2', '', { head: CSSLINK })); write(s.dir, 'style.css', color(7)); }) && await v.color() === 'rgb(7, 7, 7)', await v.color(), '入力が無いとき、同時の保存は 1 回の読み込み直し');
        await s.stop();
    }),
    J('', ['K-09', 'K-10', 'K-11', 'K-12', 'K-13'], async () => {
      const s = await boot(site({ 'imp.html': html('i', '<input id="t">', { head: '<link rel="stylesheet" href="i.css">' }), 'i.css': '@import "in.css";', 'in.css': color(1), 'imp2.html': html('i', '', { head: '<style>@import "in.css";</style>' }), 'frame.html': html('親', '<iframe src="child.html"></iframe>'), 'child.html': html('子', '<input id="c">', { head: '<link rel="stylesheet" href="c.css">' }), 'c.css': color(1), 'zz/style.css': color(1), 'sub/base.html': html('b', '', { head: '<base href="/zz/">' + CSSLINK }) })), v = await view(s, '/imp.html');
      let c = 10; for (const [id, u, f] of [['K-09', '/imp.html', 'in.css'], ['K-10', '/imp2.html', 'in.css']]) { await v.go(u); for (const k of [1, 2]) { c++; const y = await reloads(v, put(s, f, color(c))); ok(id, y && await v.color() === `rgb(${c}, ${c}, ${c})`, [y, await v.color()], `${u} で ${k} 回目`); await sleep(1100); } }
      await v.go('/frame.html');
        for (const k of [1, 2]) { c++; const y = await reloads(v, put(s, 'c.css', color(c))), g = await until(async () => await v.ev(() => { const d = document.querySelector('iframe').contentDocument; return d.querySelector('h1') && getComputedStyle(d.querySelector('h1')).color; }) === `rgb(${c}, ${c}, ${c})`, 1500);
        ok('K-11', y && g, [y, g], `iframe の中の CSS、${k} 回目`); await sleep(1100); }
        ok('K-11', v.live && !v.child, '', 'iframe の中からは接続しない');
      await v.go('/imp.html'); await v.p.fill('#t', 'x'); ok('K-12', !!await holds(v, put(s, 'in.css', color(++c))), '', '入力中の @import は表示だけ');
      await v.go('/sub/base.html'); write(s.dir, 'zz/style.css', color(33)); ok('K-13', await until(async () => await v.color() === 'rgb(33, 33, 33)') && await v.marked(), await v.color(), '<base> のあるページ'); await s.stop();
    }),
    J('', ['K-14'], async () => { const s = await boot(site({ 'index.html': html('消す', '', { head: CSSLINK }) })), v = await view(s); const a = await reloads(v, () => fs.unlinkSync(s.dir + '/style.css')); const c1 = await v.color(); write(s.dir, 'style.css', color(9));
      ok('K-14', a && c1 === 'rgb(0, 0, 0)' && await until(async () => await v.color() === 'rgb(9, 9, 9)'), [a, c1, await v.color()], 'CSS を消す、作り直す');
      await s.stop(); }),
    ...[0, 1].map((half) => J('', TYPING.filter((x, i) => i % 2 === half).map((x) => x[0]), async () => {
      const s = await boot(site({ 'form.html': FORM, 'frame.html': html('親', '<iframe src="form.html" style="width:600px;height:600px"></iframe>') })), v = await view(s, '/form.html'); let k = 0;
      for (const [id, label, act1, want, url = '/form.html'] of TYPING.filter((x, i) => i % 2 === half)) {
        if (!picked(id)) continue; await v.go(url); if (url === '/frame.html') await v.p.frameLocator('iframe').locator('#text').waitFor(); await act1(v.p, v); const change = () => write(s.dir, 'other.html', 'x' + k++);
        if (want === '表示') { const b = await holds(v, change); ok(id, b && b.text.includes(MSG) && b.text.includes(LOSE), [b, await v.loads()], label); } else { const y = await reloads(v, change); ok(id, y, [y, !!await v.bar()], label); }
      }
      await s.stop();
    })),
    J('', ['M-01', 'M-02', 'M-03', 'M-04', 'M-05', 'M-06', 'M-07', 'M-08', 'M-09', 'M-10'], async () => {
      const F = '<input id="t" value="あ"><p>本文</p>', HARD = 'html *{display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important;transform:scale(0)!important;position:static!important}div,button{display:none!important;width:0!important}';
      const s = await boot(site({ 'ja.html': html('ja', F), 'JP.html': html('jp', F, { lang: 'ja-JP' }), 'en.html': html('en', F, { lang: 'en' }), 'fr.html': html('fr', F, { lang: 'fr' }), 'no.html': html('no', F).replace(' lang="ja"', ''), 'hard.html': html('強い', F, { head: `<style>${HARD}</style>` }) })), v = await view(s, '/ja.html'); let k = 0; const ch = () => write(s.dir, 'o.html', 'x' + k++), type = () => v.ev(() => { const t = document.querySelector('#t'); t.focus(); t.value = 'かわった'; t.dispatchEvent(new Event('input', { bubbles: true })); });
      await v.ev(() => { window.t_mut = 0; new MutationObserver((m) => { window.t_mut += m.length; }).observe(document.body, { childList: true, subtree: true, attributes: true }); window.t_keys = Object.keys(window).join(); }); await v.p.focus('#t'); await v.p.keyboard.type('いう'); let b = await holds(v, ch);
      ok('M-01', b && b.text.replace(/\s/g, '').includes((MSG + LOSE).replace(/\s/g, '')) && b.buttons.some(([t]) => t === '更新する') && b.buttons.some(([, a]) => a === '閉じる') && b.buttons.length === 2, b, '日本語の文言');
        ok('M-02', b && b.mode === 'closed' && b.count === 1 && b.role && b.corner && b.hit, b, '右下に 1 つ、押せる');
      await v.p.keyboard.type('え');
        ok('M-03', b && await v.ev(() => document.activeElement.id === 't' && /いうえ|えいう/.test(document.querySelector('#t').value)), await v.ev(() => document.querySelector('#t').value), '表示が出ても、続けて入力できる');
        ok('M-04', b && await v.ev(() => window.t_mut === 0 && Object.keys(window).filter((x) => /bracifyLive/i.test(x)).length === 0) && !v.errors.length, [await v.ev(() => window.t_mut), v.errors], '<body> と window を変えない・エラーが出ない');
      ch(); await sleep(700); b = await v.bar();
        ok('M-05', b && b.count === 1, b, 'もう一度保存しても 1 つ');
        const i = b ? b.buttons.findIndex(([, a]) => a === '閉じる') : 0; await v.press(i).catch(() => { }); await sleep(300); const g0 = b && !await v.bar(); await v.ev(() => { window.__vis('hidden');
        window.__vis('visible'); }); await sleep(700); const gone = g0 && !await v.bar();
        ok('M-06', gone && !!await holds(v, ch) && await v.marked(), gone, '「閉じる」で消え、つなぎ直しても出ず、次の保存でまた出る');
      const l = await v.loads(); await v.press(1 - i).catch(() => { });
        ok('M-07', await until(async () => await v.loads() === l + 1) && await until(async () => await v.ev(() => document.querySelector('#t').value) === 'あ', 2000) && !await v.bar(), await v.loads() - l, '「更新する」で読み込み直す');
      for (const [u, msg, btn, lose, close] of [['JP', MSG, '更新する', LOSE, '閉じる'], ['en', 'Files have changed.', 'Update', 'Updating clears what you have typed.', 'Close'], ['fr', 'Files have changed.', 'Update', 'Updating clears what you have typed.', 'Close'], ['no', 'Files have changed.', 'Update', 'Updating clears what you have typed.', 'Close']]) { await v.go(`/${u}.html`); await type(); b = await holds(v, ch);
        ok('M-08', b && b.text.includes(msg) && b.text.includes(lose) && b.buttons.some(([t]) => t === btn) && b.buttons.some(([, a]) => a === close), b, u + '.html の文言'); }
      await v.go('/hard.html');
        await type(); b = await holds(v, ch); const l2 = await v.loads(); if (b) await v.press(b.buttons.findIndex(([t]) => t === '更新する'));
        ok('M-09', b && b.hit && await until(async () => await v.loads() === l2 + 1), b, '強い CSS のページでも、見えて押せる');
      await v.go('/ja.html');
        await v.ev(() => { const t = document.querySelector('#t');
        t.value = 'x'; t.dispatchEvent(new Event('input', { bubbles: true })); history.replaceState(null, '', location.href); document.documentElement.lang = 'en'; }); b = await holds(v, ch);
        ok('M-10', b && b.text.includes('Files have changed.'), b, '言葉は、出すときの <html lang> で決まる');
        await s.stop();
    })
  ]);
  ext.close();
}
const FORM = html('フォーム', `<form id="f"><input id="text" name="a" value="はじめ"><textarea id="area" name="b">x</textarea><select id="sel" name="c"><option value="1">1</option><option value="2">2</option></select>
<input id="chk" name="d" type="checkbox"><input id="r1" name="e" type="radio" value="1" checked><input id="r2" name="e" type="radio" value="2"><input id="file" name="g" type="file"><input id="num" name="h" type="number" value="1"><button type="reset" id="reset">戻す</button></form>
<input id="menu" type="checkbox"><div id="ce" contenteditable>編集</div><x-box></x-box><dialog id="dlg">箱</dialog><input id="auto"><input id="outer">
<script>document.querySelector('x-box').attachShadow({mode:'open'}).innerHTML='<input id="sh">';</script>`, { js: false });
const TYPING = [['L-01', 'テキスト', (p) => p.fill('#text', 'あ'), '表示'], ['L-02', '<textarea>', (p) => p.fill('#area', 'あ'), '表示'], ['L-03', '<select>', (p) => p.selectOption('#sel', '2'), '表示'], ['L-04', 'チェックボックス', (p) => p.check('#chk'), '表示'], ['L-05', 'ラジオボタン', (p) => p.check('#r2'), '表示'],
  ['L-06', 'ファイル', (p) => p.setInputFiles('#file', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }), '表示'], ['L-07', '数値', (p) => p.fill('#num', '5'), '表示'], ['L-08', 'contenteditable', async (p) => { await p.click('#ce'); await p.keyboard.type('あ'); }, '表示'], ['L-09', '<form> の外・name の無いテキスト', (p) => p.fill('#outer', 'あ'), '表示'],
  ['L-10', 'Shadow DOM の中', (p) => p.locator('x-box #sh').fill('あ'), '表示'], ['L-11', '同じサイトの iframe の中', (p) => p.frameLocator('iframe').locator('#text').fill('あ'), '表示', '/frame.html'],
  ['L-12', 'カーソルを置いただけ', (p) => p.focus('#text'), '更新'], ['L-13', '入力して、元の値に戻した', async (p) => { await p.fill('#text', 'あ'); await p.fill('#text', 'はじめ'); }, '更新'], ['L-14', '入力して、リセットした', async (p) => { await p.fill('#text', 'あ'); await p.click('#reset'); }, '更新'],
  ['L-15', 'スクリプトが入れた値', (p) => p.evaluate(() => { document.querySelector('#auto').value = '自動'; }), '更新'], ['L-16', 'name の無いチェックボックス（メニューの開閉）', (p) => p.check('#menu'), '更新'], ['L-17', 'ダイアログを開いただけ', (p) => p.evaluate(() => document.querySelector('#dlg').showModal()), '更新'],
  ['L-18', '入力した欄を、スクリプトが消した', async (p) => { await p.fill('#outer', 'あ'); await p.evaluate(() => document.querySelector('#outer').remove()); }, '更新'], ['L-19', '表示が出たあとで元の値に戻し、もう一度保存', async (p, v) => { await p.fill('#text', 'あ'); write(v.s.dir, 'other2.html', 'y' + Math.random()); if (!await until(v.bar)) throw new Error('表示が出ない'); await p.fill('#text', 'はじめ'); }, '更新']];

async function flow() {
  await chrome();
  const TWO = (h = '') => ({ 'index.html': html('一', '<a id="go" href="two.html">二へ</a><a id="ex" href="two.html" rel="external">別</a><input id="t">', { head: CSSLINK + h }), 'two.html': html('二', '<a id="back" href="index.html">一へ</a>', { head: CSSLINK + h }) });
  const contact = (e, x = '') => html('入力', `<form id="f" method="POST" action="/_sys/data/${e}.json" ${x} data-t-redirect="thanks.html" novalidate><p id="e">{_sys.errors.name}</p><input name="name" value="" required><input name="mail" value="初期"><button>送る</button></form>`);
  const count = async (s, e) => ((await get(s, '/list.html')).b.match(new RegExp(`<li class="${e}"`, 'g')) || []).length;
  const FORMSITE = { 'contact.html': contact('contacts', 'data-t-confirm="confirm.html"'), 'direct.html': contact('asks'), 'one.html': html('ひとつ', '<form method="POST" action="/_sys/data/quick.json" data-t-redirect="thanks.html"><input name="name" value="既定"><button>送る</button></form><a id="zip" href="a.zip">zip</a>'), 'confirm.html': html('確認', '<p id="n">{_sys.form.name}</p><form method="POST" action="/_sys/data/contacts.json?_confirm=1"><button>送信する</button></form><a href="contact.html" rel="external">修正する</a>'), 'thanks.html': html('完了'), 'list.html': html('一覧', '<ul><li class="contacts" data-t-list="contacts">x</li><li class="quick" data-t-list="quick">x</li></ul>', { head: '<link data-t-source="contacts" href="_sys/data/contacts.json"><link data-t-source="quick" href="_sys/data/quick.json">' }), 'a.zip': 'PK' };
  await Promise.all([
    group(['N-01', 'N-02', 'N-03', 'N-04', 'N-05', 'N-06'], async () => {
      const s = await boot(site(TWO())), v = await view(s), edit = (f, a) => write(s.dir, f, fs.readFileSync(path.join(s.dir, f), 'utf8').replace(/<h1>[^<]*/, '<h1>' + a)); const spa = async (sel, h) => { await v.p.click(sel); return await until(async () => await v.h1() === h, 3000) && await v.marked(); };
      let m = await spa('#go', '二'); ok('N-01', m && await reloads(v, () => edit('two.html', '二改')) && await v.h1() === '二改' && new URL(v.p.url()).pathname === '/two.html', [m, await v.h1(), v.p.url()], 'リンクで移ったあとに保存');
      await v.go('/');
        write(s.dir, 'style.css', color(5)); const c1 = await until(async () => await v.color() === 'rgb(5, 5, 5)');
        m = await spa('#go', '二改');
        await sleep(400);
        ok('N-02', c1 && m && await v.color() === 'rgb(5, 5, 5)' && await v.marked(), [c1, m, await v.color()], 'CSS の差し替えのあとに移る');
        write(s.dir, 'style.css', color(6));
        ok('N-02', await until(async () => await v.color() === 'rgb(6, 6, 6)') && await v.marked(), await v.color(), '移ったあとの CSS の保存');
      await v.go('/');
        await v.p.fill('#t', '入力');
        const b = await holds(v, () => edit('two.html', '二三')); m = await spa('#go', '二三');
        ok('N-03', b && m && await until(async () => !await v.bar(), 1500) && await v.marked(), [!!b, m, !!await v.bar()], '表示を出したまま新しいページへ移ると、表示が消える');
      await v.go('/');
        m = await spa('#go', '二三');
        await v.ev(() => history.back()); const bk = await until(async () => await v.h1() === '一', 3000);
        ok('N-04', m && bk && await reloads(v, () => edit('index.html', '一改')) && await v.h1() === '一改' && new URL(v.p.url()).pathname === '/', [m, bk, await v.h1(), v.p.url()], '「戻る」のあとに保存');
      await v.p.click('#ex');
        await until(async () => await v.h1() === '二三' && v.live, 3000);
        await sleep(300);
        ok('N-05', await reloads(v, () => edit('two.html', '二四')) && await v.h1() === '二四', await v.h1(), 'rel="external" で移ったあとに保存');
        edit('index.html', '一終');
        await sleep(600); await v.ev(() => history.back());
        ok('N-05', v.live && await until(async () => await v.h1() === '一終'), await v.h1(), '移っている間の変更が「戻る」で出る');
      await v.go('/');
        await v.ev(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))); await sleep(200); edit('index.html', '復元');
        await sleep(1200); const st = await v.marked();
        ok('N-06', st && v.live && await reloads(v, () => v.ev(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))) && await v.h1() === '復元', [st, await v.h1()], '画面をブラウザがしまっておいた「戻る」');
        await s.stop();
    }),
    group(['N-07'], async () => {
      const b2 = await require('playwright').chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] }); try {
        const s = await boot(site({ 'index.html': html('一', '', { js: false }), 'two.html': html('二', '', { js: false }) })), v = await view(s, '/', { ctx: await b2.newContext(), goto: false }); await v.p.addInitScript(() => addEventListener('pageshow', (e) => { if (e.persisted) sessionStorage.t_kept = 1; }));
        await v.go('/');
          await v.p.goto(s.url + '/two.html');
          write(s.dir, 'index.html', html('一改', '', { js: false })); await sleep(600); v.ev(() => history.back()).catch(() => { }); const y = await until(async () => await v.h1() === '一改');
          ok('N-07', y && await v.ev(() => sessionStorage.t_kept) === '1', [await v.h1(), await v.ev(() => sessionStorage.t_kept)], '本物の「戻る」（しまっておいた画面）');
          await s.stop();
      } finally { await b2.close(); }
    }),
    group(['O-01', 'O-02', 'O-03', 'O-04'], async () => {
      const s = await boot(site(FORMSITE)), v = await view(s, '/direct.html'); let k = 0; const ch = () => write(s.dir, 'o.html', 'x' + k++), send = async (h) => { await v.p.click('button'); return until(async () => await v.h1() === h, 4000); };
      await v.p.fill('[name=mail]', '残る値');
        await v.p.click('button');
        const er = await until(async () => /error=/.test(v.p.url()) && await v.ev(() => document.querySelector('#e').textContent.length > 3), 4000); await v.mark(); let b = await holds(v, ch);
        ok('O-01', er && b && b.text.includes(LOSE) && await v.ev(() => document.querySelector('[name=mail]').value) === '残る値' && await v.ev(() => document.querySelector('#e').textContent.length > 3), [er, b, v.p.url()], '入力エラーの画面で保存');
      await v.go('/contact.html');
        await v.p.fill('[name=name]', '山田');
        const cf = await send('確認');
        await v.mark(); const y = await reloads(v, ch);
        ok('O-02', cf && y && await v.ev(() => document.querySelector('#n').textContent) === '山田', [cf, y], '確認ページで保存しても、内容が残る');
      await v.p.click('text=修正する');
        const back = await until(async () => await v.h1() === '入力' && await v.ev(() => document.querySelector('[name=name]').value) === '山田', 3000); await v.mark(); b = await holds(v, ch);
        ok('O-03', back && b && b.text.includes(LOSE) && await v.ev(() => document.querySelector('[name=name]').value) === '山田', [back, b], '「修正する」で戻った画面で保存');
      const c0 = await count(s, 'contacts');
        await send('確認');
        await reloads(v, ch); const th = await send('完了');
        ok('O-04', v.live && th && await count(s, 'contacts') === c0 + 1, [th, await count(s, 'contacts') - c0], '更新された確認ページから送信、保存は 1 件');
        await s.stop();
    }),
    group(['O-05', 'O-06'], async () => {
      const s = await boot(site(FORMSITE)), v = await view(s, '/one.html'); await v.p.route('**/_sys/data/**', async (r) => { v.posts = (v.posts || 0) + 1; await sleep(1500); await r.continue(); }); await v.ev(() => { setTimeout(() => document.querySelector('button').click(), 0); }); await until(() => v.posts, 3000); write(s.dir, 'one.html', html('ひとつ改')); const y = await until(async () => await v.h1() === '完了', 5000); await sleep(800);
      ok('O-05', v.live && y && v.posts === 1 && await count(s, 'quick') === 1 && await v.h1() === '完了', [v.live, await v.h1(), v.posts, await count(s, 'quick')], '送信中に保存しても、完了ページへ進む');
      write(s.dir, 'one.html', FORMSITE['one.html']); await sleep(600); await v.go('/one.html'); await v.p.click('#zip'); await sleep(200); ok('O-06', await reloads(v, ch2(s), { ms: WAIT + 5000 }), await v.loads(), 'ダウンロードのあとも、10 秒ほどで更新が戻る'); await s.stop();
    }),
    group(['P-01', 'P-02', 'P-03', 'P-04', 'P-05', 'P-06'], async () => {
      const s = await boot(site({ 'index.html': html('0') })), three = [await view(s), await view(s), await view(s)]; const L3 = () => Promise.all(three.map((v) => v.loads())), l = await L3(); write(s.dir, 'index.html', html('1')); const y = await Promise.all(three.map((v) => until(async () => await v.h1() === '1'))); await sleep(500); const l3 = await L3();
        ok('P-01', y.every(Boolean) && l3.every((x, i) => x - l[i] === 1), [y, l, l3], '3 つのタブがそれぞれ更新される');
        await Promise.all(three.map((v) => v.ctx.close()));
      const ctx = await browser.newContext(), hid = []; for (let i = 0; i < 8; i++) { const v = await view(s, '/', { ctx, hidden: true, goto: false }); await v.p.goto(s.url + '/', { timeout: 5000 }); await v.mark(); hid.push(v); } write(s.dir, 'index.html', html('2')); await sleep(QUIET); const still = await Promise.all(hid.map((v) => v.marked()));
        ok('P-02', tagOf((await get(s, '/')).b) && still.every(Boolean) && !hid.some((v) => v.events), hid.map((v) => v.events), '裏の 8 枚は接続せず、更新もしない');
      await hid[7].ev(() => window.__vis('visible')); ok('P-03', await until(async () => await hid[7].h1() === '2') && await hid[0].marked(), await hid[7].h1(), '表示したタブだけが、そのとき更新される'); await ctx.close();
      const c3 = await browser.newContext(), turn = []; for (let i = 0; i < 6; i++) { const v = await view(s, '/', { ctx: c3 }); turn.push(!!v.live); await v.ev(() => window.__vis('hidden')); await sleep(100); }
        ok('P-06', turn.every(Boolean), turn, '開いて裏に回すのを 6 枚。どれもつながる');
        await c3.close();
      const c2 = await browser.newContext(), vis = []; for (let i = 0; i < 9; i++) { const v = await view(s, '/', { ctx: c2, goto: false }); vis.push(v); v.ok = await v.p.goto(s.url + '/', { timeout: 5000 }).then(() => true, () => false); await until(() => v.events, 500); } const on = vis.filter((v) => v.live).length;
        ok('P-04', vis.every((v) => v.ok) && on === 4, [vis.map((v) => v.ok), on], '見えているタブ 9 枚でも、ページが開ける（つながるのは 4 本）');
      for (const v of vis.filter((x) => x.live)) await v.p.close(); const rest = vis.filter((v) => !v.live)[0]; await rest.ev(() => { window.__vis('hidden');
        window.__vis('visible'); }); await until(() => rest.live, 3000); await rest.mark();
        ok('P-05', rest.live && await reloads(rest, put(s, 'index.html', html('3'))) && await rest.h1() === '3', [rest.live, await rest.h1()], '空いたら、ほかのタブがつながる');
        await c2.close(); await s.stop();
    }),
    group(['Q-01', 'Q-02', 'Q-03', 'Q-04', 'Q-05'], async () => {
      const big = {}; for (let i = 0; i < 6; i++) big[`_sys/data/big${i}.json`] = JSON.stringify(Array.from({ length: 300 }, (_, k) => ({ id: String(k), title: 't' })));
      const d = site({ ...big, 'index.html': html('動作中', '<b>{big0._length}</b><input id="t">' + [0, 1, 2, 3, 4, 5].map((i) => `<i data-t-if="big${i}._length:gt=299">有</i>`).join(''), { head: [0, 1, 2, 3, 4, 5].map((i) => `<link data-t-source="big${i}" href="_sys/data/big${i}.json">`).join('') }) }); let s = await boot(d); const v = await view(s), w = await view(s), rows0 = () => v.ev(() => document.querySelectorAll('i').length); const l0 = await v.loads(), lw = await w.loads(); await w.p.fill('#t', '入力中'); const t = await s.stop();
      ok('Q-01', v.live && t < 2000, t + ' ms', 'タブを開いたままの停止が、すぐ終わる');
        await sleep(9000);
        ok('Q-02', v.live && await v.marked() && await v.h1() === '動作中' && await v.loads() === l0 && !await v.bar(), await v.loads() - l0, '止まっている間は、画面がそのまま');
        fs.writeFileSync(d + '/index.html', fs.readFileSync(d + '/index.html', 'utf8').replaceAll('動作中', '再開')); s = await boot(d, { port: s.port });
      const y = await until(async () => await v.loads() > l0, WAIT * 2); const r1 = await rows0(); await sleep(QUIET);
        ok('Q-03', y && await v.loads() - l0 === 1 && await v.h1() === '再開' && r1 === 6, [await v.loads() - l0, await v.h1(), r1], 'もう一度起動すると、1 回だけ更新される（データもそろっている）');
        ok('Q-04', !!await until(w.bar, WAIT) && await w.loads() === lw && await w.ev(() => document.querySelector('#t').value) === '入力中', await w.loads() - lw, '入力中のタブは表示だけ');
      await s.stop(); const s2 = await boot(site({ 'index.html': html('別のプロジェクト') }), { port: s.port }), l1 = await v.loads(); await until(async () => await v.h1() === '別のプロジェクト', WAIT * 2);
        await sleep(500);
        ok('Q-05', await v.h1() === '別のプロジェクト' && await v.loads() - l1 <= 1 && await w.ev(() => document.querySelector('#t').value) === '入力中', await v.h1(), '別のプロジェクトを同じポートで起動');
        await s2.stop();
    }),
    group(['S-01', 'S-02', 'S-03', 'S-04'], async () => {
      const LOG = "fetch('/_sys/data/logs.json',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({at:Date.now()})}).then((r)=>{document.title='書いた'+r.status})", s = await boot(site({ ...FORMSITE, 'log.html': html('記録', `<ul><li data-t-list="logs">x</li></ul><script>${LOG}</script>`, { head: '<link data-t-source="logs" href="_sys/data/logs.json">' }), '_sys/data/logs.json': '[]' }));
      const log = await view(s, '/log.html'), imp = await view(s), oth = await view(s, '/list.html');
        await until(async () => /書いた2/.test(await log.p.title()), 3000); const wrote = await log.p.title(); const L = () => Promise.all([log, imp, oth].map((v) => v.loads())), a = await L(); await sleep(3000); const b = await L();
        ok('S-01', log.live && /書いた2/.test(wrote) && a.join() === b.join(), [wrote, a, b], '開くたびにデータを書くページが、更新を繰り返さない');
      write(s.dir, '_sys/data/news.json', '[{"id":"1","title":"取り込み"}]');
        await until(async () => (await L())[1] > b[1]); await sleep(3000); const c = await L();
        ok('S-02', c.every((x, i) => x - b[i] === 1) && await imp.ev(() => document.querySelector('li').textContent) === '取り込み', [b, c], 'JSON の保存 1 回で、どのタブも 1 回だけ');
      await oth.mark(); await imp.go('/one.html');
        await imp.p.click('button');
        const th = await until(async () => await imp.h1() === '完了', 3000), n1 = await imp.loads(); await sleep(QUIET);
        ok('S-03', oth.live && th && await imp.loads() === n1 && await oth.marked() && await count(s, 'quick') === 1, [th, await imp.loads() - n1, await oth.marked()], '自分の送信では、どのタブも更新されない');
        for (const v of [log, imp, oth]) await v.ctx.close();
      const v = await view(s, '/thanks.html'), old = (await get(s, '/thanks.html')).b; await v.p.route('**/thanks.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: old })); const l = await v.loads(); write(s.dir, 'thanks.html', html('新')); const bar = await until(v.bar); await sleep(QUIET);
        ok('S-04', bar && await v.loads() - l === 1 && bar.text.includes(MSG) && !bar.text.includes(LOSE), [await v.loads() - l, bar], '古い HTML が返り続けても、1 回で止まり、表示が出る（補足は出ない）');
        await s.stop();
    }),
    group(['T-01', 'T-02', 'T-03', 'T-04', 'T-05', 'T-06'], async () => {
      const meta = (c) => `<meta http-equiv="Content-Security-Policy" content="${c}">`, P = (t, c, js = false) => html(t, '<input id="t">', { head: meta(c) + CSSLINK, js }), self = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'";
      const s = await boot(site({ 'self.html': P('自', self), 'tt.html': P('型', self + "; require-trusted-types-for 'script'; trusted-types 'none'"), 'nonce.html': P('乱', "script-src 'nonce-abc'"), 'conn.html': P('接', "script-src 'self'; connect-src 'none'") })), v = await view(s, '/self.html', { goto: false }); await v.p.addInitScript(() => { window.t_csp = []; document.addEventListener('securitypolicyviolation', (e) => window.t_csp.push(e.effectiveDirective + ' ' + e.blockedURI)); });
      for (const [id, u] of [['T-01', 'self'], ['T-02', 'tt']]) { await v.go(`/${u}.html`); const y = await reloads(v, put(s, u + '.html', P(u + '2', u === 'tt' ? self + "; require-trusted-types-for 'script'; trusted-types 'none'" : self))); await v.mark(); write(s.dir, 'style.css', color(id === 'T-01' ? 21 : 22)); const c = await until(async () => await v.color() === (id === 'T-01' ? 'rgb(21, 21, 21)' : 'rgb(22, 22, 22)')); await v.p.fill('#t', 'x'); const b = await holds(v, ch2(s)), csp = (await v.ev(() => window.t_csp)).filter((x) => !/^script-src(-elem)? inline$/.test(x)); ok(id, y && c && b && b.hit && !csp.length, [y, c, !!b, csp], `${u}.html：更新・CSS・表示`); }
      for (const [id, u] of [['T-03', 'nonce'], ['T-04', 'conn']]) { await v.p.goto(`${s.url}/${u}.html`); await v.mark(); const tag = tagOf((await get(s, `/${u}.html`)).b); write(s.dir, u + '.html', fs.readFileSync(`${s.dir}/${u}.html`, 'utf8').replace(/<h1>.*?</, '<h1>後<')); await sleep(QUIET); const m = await v.marked(); await v.p.reload(); ok(id, tag && m && await v.h1() === '後' && !v.errors.length, [tag, m, await v.h1(), v.errors], `${u}.html：自動では更新されず、ページは壊れない`); }
      const evil = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end('<h1>ほか</h1>'); }); await new Promise((r) => evil.listen(0, r)); const o = await view({ url: 'http://127.0.0.1:' + evil.address().port, port: evil.address().port }, '/', { goto: false }); await o.p.goto(`http://127.0.0.1:${evil.address().port}/`);
      const got = await o.ev(async (u) => ({ es: await new Promise((r) => { const e = new EventSource(u + '/_sys/dev/events'); e.onmessage = () => r('読めた'); e.onerror = () => r('失敗'); }), fetch: await fetch(u + '/_sys/dev/events').then(() => '読めた', () => '失敗'), script: await new Promise((r) => { const t = document.createElement('script'); t.src = u + '/_sys/dev/reload.js'; t.onload = () => r('読めた'); t.onerror = () => r('失敗'); document.head.append(t); }) }), s.url);
      ok('T-05', v.live !== undefined && (await get(s, '/_sys/dev/events')).s === 200 && Object.values(got).every((x) => x === '失敗'), got, 'ほかのサイトのページから接続できない'); 
      const out = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(`<h1>枠の外</h1><iframe src="${s.url}/in.html"></iframe>`); }); await new Promise((r) => out.listen(0, r)); write(s.dir, 'in.html', html('中1')); await sleep(500);
      const e = await view(s, '/', { goto: false }), top = await view(s, '/in.html'), cons = []; e.p.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.location().url)) cons.push(m.text()); }); await e.p.goto(`http://127.0.0.1:${out.address().port}/`);
      const fr = e.p.frames().find((x) => x.url().endsWith('/in.html')), inH = () => fr.evaluate(() => document.querySelector('h1').textContent); const h0 = await inH(), up = await reloads(top, put(s, 'in.html', html('中2'))); await sleep(QUIET); const h1 = await inH();
      ok('T-06', h0 === '中1' && up && h1 === '中1' && !e.events && !e.errors.length && !cons.length, [h0, up, h1, e.events, e.errors, cons], 'ほかのサイトの枠の中では、更新されず、エラーも出ない'); out.close(); evil.close(); await s.stop();
    }),
    group(['C-09'], async () => { const [st, s] = await studioWith('p2', site({ 'index.html': html('一覧', LIST + FORMS, { head: NEWS }) })), v = await view(s); const a = await v.loads(); await form(st, '/_sys/studio/records?project=p2&entity=news', { title: '画面で登録' }); await until(async () => await v.loads() > a); await sleep(QUIET); const y = await v.loads() - a;
      ok('C-09', (y === 1 || y === 2) && !await v.bar() && await v.ev(() => document.body.textContent.includes('画面で登録')), y, 'Studio で登録すると、開いているプレビューに出る');
      await st.stop(); })
  ]);
}
const ch2 = (s) => () => write(s.dir, 'o.html', 'x' + Math.random());

// ---- docs: リンクと言葉
async function docs() {
  const slug = (f) => new Set(fs.readFileSync(f, 'utf8').replace(/^```[^]*?^```/gm, '').split('\n').map((l) => /^#+\s+(.*)/.exec(l)).filter(Boolean).map((m) => m[1].trim().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\p{M}\p{Pc} -]/gu, '').replace(/ /g, '-')));
  for (const l of ['ja', 'en']) {
    const D = `${R}/docs/${l}/`, bad = []; let c = 0; for (const f of fs.readdirSync(D)) for (const m of fs.readFileSync(D + f, 'utf8').replace(/^```[^]*?^```/gm, '').replace(/`[^`\n]*`/g, '').matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)) { const [a, h] = m[1].split('#'), q = a ? path.resolve(D, a) : D + f; c++; if (!fs.existsSync(q) || h && q.endsWith('.md') && !slug(q).has(decodeURIComponent(h)) && !/-\d+$/.test(h)) bad.push(f + ' ' + m[1]); }
      ok('U-01', c > 50 && !bad.length, bad, `docs/${l} のリンク ${c} 個`);
    const st = fs.readFileSync(D + 'studio.md', 'utf8'), sec = st.slice(st.search(l === 'ja' ? /^## 3\. プレビューの自動更新/m : /^## 3\. Automatic preview updates/m));
      ok('U-02', sec.length > 500 && sec.length < st.length && !/SSE|EventSource|data_version|live-reload/i.test(sec), sec.length, `docs/${l}/studio.md の 3 に、内部の言葉が無い`);
    for (const f of ['deployment', 'project-structure', 'local-mode', 'security'])
      ok('U-03', fs.readFileSync(`${D}${f}.md`, 'utf8').includes(l === 'ja' ? './studio.md#3-プレビューの自動更新' : './studio.md#3-automatic-preview-updates'), '', `docs/${l}/${f}.md から 3 へのリンク`);
  }
  const ch = fs.readFileSync(R + '/CHANGELOG.md', 'utf8').split(/^## /m).slice(0, 3).join('\n');
    ok('U-04', /[^\n]*自動で更新[^\n]*#132/.test(ch) && /[^\n]*preview[^\n]*#132/i.test(ch), '', 'CHANGELOG に日本語と英語');
    ok('U-05', !/liveReload/.test(fs.readFileSync(R + '/docs/ja/settings.md', 'utf8')) && !walk(R + '/docs/ja').some((f) => /liveReload/.test(fs.readFileSync(`${R}/docs/ja/${f}`, 'utf8'))), '', '設定が増えていない');
}

(async () => {
  if (MODE === 'serve') return serve(only);
  if (MODE === 'keep') { const s = await boot(site({ 'index.html': html('手で確かめる', '<a href="form.html">フォーム</a>' + LIST, { head: CSSLINK + NEWS }), 'form.html': FORM })); say(s.url, s.dir); process.on('SIGINT', () => s.stop().then(() => process.exit(0))); return; }
  await ({ files, http: httpMode, off, web, flow, docs })[MODE]();
  if (browser) await browser.close();
  if (!n) say('ERR 動いた項目が無い（ID を確かめる）: ' + only.join(' '));
  say(`${MODE}: ${n - ng} / ${n} ${ng || !n ? 'NG' : 'OK'}`); process.exit(ng || !n ? 1 : 0);
})().catch((e) => { say('ERR', e); process.exit(1); });
```

## 3. テスト項目（スクリプト）

表の A と E はスクリプトがそのまま読むので、書式（`` ` `` と「、」、列の数）を変えない。

### 3.1 A: 更新されるファイルと、されないファイル（`files`）

開発モードのサーバーに知らせの接続をつなぎ、ファイルを 1 つずつ変えて、版の番号を見る。

- **ページ**: ページの番号だけが 1 増える（ブラウザは読み込み直す）。**CSS**: CSS の番号だけが 1 増える（差し替え）。**なし**: 2.5 秒待っても増えず、そのあと `index.html` を保存すると 1 増える。
- 上書き＝同じファイルに書く。新規＝フォルダごと作る。置換＝`.tmp` に書いて名前を変える（多くのエディタと Studio の保存）。退避＝元のファイルを `~` に変えて書き、`~` を消す（vim）。権限だけ＝`chmod 600`。名前の変更＝フォルダ名に `2` を付ける。

| ID | ファイル | 変え方 | 期待 |
|---|---|---|---|
| A-01 | `index.html`、`page.HTML`、`sub/deep/p.htm` | 上書き | ページ |
| A-02 | `a.js`、`m.mjs`、`p.png`、`p.jpg`、`p.jpeg`、`p.gif`、`p.webp`、`p.avif`、`p.svg`、`favicon.ico`、`img/P.PNG` | 上書き | ページ |
| A-03 | `_parts/header.html`、`_parts/part.css`、`_parts/x.js`、`_other/x.html` | 上書き | ページ |
| A-04 | `_sys/data/news.json`、`_sys/data/a_b-1.json` | 上書き | ページ |
| A-05 | `style.css`、`css/deep/a.CSS` | 上書き | CSS |
| A-06 | `new.html`、`newdir/deep/n.html`、`_parts/new.html`、`_sys/data/newdata.json` | 新規 | ページ |
| A-07 | `new.css` | 新規 | CSS |
| A-08 | `gone.html`、`gone.css`、`_sys/data/gone.json` | 削除 | ページ |
| A-09 | `s1.html`、`s1.html`、`s1.html` | 置換 | ページ |
| A-10 | `s2.html`、`s2.html` | 退避 | ページ |
| A-11 | `s3.css`、`s3.css` | 置換 | CSS |
| A-12 | `folder` | 名前の変更 | ページ |
| A-13 | `folder2/page.html`、`newdir/deep/n.html` | 上書き | ページ |
| A-20 | `_sys/uploads/x.png`、`_sys/feeds/x.json`、`_sys/secrets.json`、`_sys/settings.json`、`_sys/session.key`、`_sys/protection.json`、`_sys/other.html` | 上書き | なし |
| A-21 | `_sys/data/sub/x.json`、`_sys/data/news.json.12.tmp`、`_sys/data/a b.json`、`_sys/data/x.txt` | 新規 | なし |
| A-22 | `.git/index.html`、`.hidden.html`、`node_modules/x/a.js`、`sub/node_modules/a.js` | 新規 | なし |
| A-23 | `index.html~`、`index.html.swp`、`.index.html.swp`、`4913`、`a.tmp`、`_parts/header.html~`、`_parts/4913`、`_parts/#x.html#` | 新規 | なし |
| A-24 | `memo.txt`、`readme.md`、`f.woff2`、`v.mp4`、`_parts/memo.txt` | 新規 | なし |
| A-25 | `chmod.html`、`style.css` | 権限だけ | なし |
| A-26 | `index.html`、`style.css`、`_sys/data/news.json` | 読むだけ | なし |

A-09〜A-11 は、同じファイルを続けて保存したとき、2 回目以降も毎回知らせが来ることを見る（画面に新しい内容が出ることは B-07）。A-26 は、読んだだけでも通知が来ることのある Windows 向けの確認で、Linux ではもともと通知が来ない。A-12・A-13 はフォルダの名前を変えた場合で、Linux で確かめる（Windows・macOS は docs に制限がある）。

### 3.2 B: まとめ方と、途中のファイル（`files`）

| ID | 手順 | 期待結果 |
|---|---|---|
| B-01 | `index.html` を間を空けずに 5 回保存する | ページの番号は 1 だけ増える |
| B-02 | 100 ms おきに 5 回保存する。始める時刻を 0・250・500・750 ms ずらして 4 回 | どれも 1 だけ増える |
| B-03 | ページ 1 つと CSS 2 つを同時に保存する | ページ +1・CSS +1 が、1 回の知らせで届く |
| B-04 | 3 秒間、50 ms おきに保存し続ける | 終わるのを待たず、1.5 秒以内に最初の更新が届く。全体で 2〜5 回 |
| B-05 | `news.json` を、正しい内容 → 途中で切れた JSON → 正しい内容、と保存し、そのたびに一覧を見る | 切れている間は前の内容のまま。直すと新しい内容になり、番号も 1 増える |
| B-06 | ページの保存と、3 つの表示の要求を同時に行うのを 40 回。毎回、60 ms 後に開く | いつも最後に保存した内容が出る。読み込みの途中に保存が割り込む瞬間は、この手順ではねらって起こせないので、V-05 の自動テストで見る |
| B-07 | `index.html` を 置換・置換・上書き・退避・上書き の順に 5 回保存し、毎回開く | 5 回とも新しい内容が出る |

### 3.3 C: Studio のデータ管理と、プレビュー自身の書き込み（`files`、C-09 は `flow`）

別のプロセスで Studio のサーバーを動かし、`POST /_sys/server/start` でプレビューを起動して、`/_sys/studio/records`（登録・`/update`・`/delete`）に送る。`news` はデータのファイル（JSON）があり、`memo` には無い。

| ID | 手順 | 期待結果 |
|---|---|---|
| C-01 | Studio で `news` を登録・更新・削除 | それぞれページの番号が 1 増え（データとファイルが別々に見えたときは 2 まで）、次の表示に出る |
| C-02 | `memo` を登録・更新・削除 | それぞれ 1 だけ増え、次の表示に出る |
| C-03 | 同じ内容で更新する | 増えない |
| C-04 | Studio の画面をすべて開く | 増えない |
| C-05 | プレビューに、JSON の `POST`・`PUT`、フォームの送信、`DELETE` を送る | 増えない。データは保存されている |
| C-06 | `news.json` を直接保存し、そのあとページを 3 回開く | 保存で 1 増え、開くだけでは増えない |
| C-07 | プレビューから `news` に 1 件送ったあとで、`news.json` を保存する | 表示は変わらず、送ったデータも残る（docs の「自動で更新されないとき」のとおり） |
| C-08 | 接続したまま、Studio の `POST /_sys/server/stop` で止める | 3 秒以内にエラーなしで終わり、接続が閉じ、プレビューのポートが空く |
| C-09 | ブラウザでプレビューを開いておき、Studio で `news` を登録する | 開いているページに出る。読み込み直しは 1 回（C-01 と同じ理由で 2 回まで） |
| C-10 | `memo` を外部の SQLite に振り分け、Studio で登録する | 増えない。手で開き直すと出る（docs の制限） |

### 3.4 D: 接続先（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| D-01 | `GET /_sys/dev/events` | 200、`text/event-stream; charset=utf-8`。すぐに `data: 版` が 1 つ届き、ページのタグの版と同じ |
| D-02 | `GET /_sys/dev/reload.js` | 200、`text/javascript; charset=utf-8` |
| D-03 | 2 つの応答のヘッダー | `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Cross-Origin-Resource-Policy: same-origin`。`Access-Control-*` は無い |
| D-04 | 2 つの URL に `HEAD`・`POST`・`PUT`・`DELETE`・`OPTIONS` | 接続もスクリプトも返さない（400 番台） |
| D-05 | サーバーのログ | `GET /_sys/dev/...` の行が無い |

### 3.5 E: 断る相手（`http`）

2 つの URL に、次のヘッダーを付けて `GET` を送る（空欄の `Host` は `localhost:PORT`、ほかの空欄は「送らない」）。403 のときの本文は `Forbidden` だけ。

| ID | `Host` | `Origin` | `Sec-Fetch-Site` | 期待 |
|---|---|---|---|---|
| E-01 | | | | 200 |
| E-02 | `localhost:PORT` | `http://localhost:PORT` | `same-origin` | 200 |
| E-03 | `127.0.0.1:PORT` | `http://127.0.0.1:PORT` | | 200 |
| E-04 | `[::1]:PORT` | | | 200 |
| E-05 | `192.168.1.10:PORT` | `http://192.168.1.10:PORT` | | 200 |
| E-06 | `site.localhost:PORT` | | | 200 |
| E-07 | `my-pc:PORT` | | | 403 |
| E-08 | `evil.example` | | | 403 |
| E-09 | `localhost.evil.example` | | | 403 |
| E-10 | `127.0.0.1.evil.example` | | | 403 |
| E-11 | `evil.example` | `http://evil.example` | `same-origin` | 403 |
| E-12 | | `http://evil.example` | | 403 |
| E-13 | | `http://localhost:1` | | 403 |
| E-14 | | `null` | | 403 |
| E-15 | | | `cross-site` | 403 |
| E-16 | | | `same-site` | 403 |
| E-17 | | | `none` | 403 |
| E-18 | `localhost` | | | 200 |

| ID | 手順 | 期待結果 |
|---|---|---|
| E-30 | `Host` の無い HTTP/1.0 の要求 | 403 `Forbidden` |
| E-31 | `Host` を `my-pc:PORT`・`evil.example` にしてページを開く | 200 で、タグが無い |
| E-32 | `Host` を `127.0.0.1`・`192.168.1.10`・`[::1]` にしてページを開く | タグがある |

### 3.6 F: タグが入るページ（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| F-01 | `/` のタグ | `<script src="/_sys/dev/reload.js" data-bracify-live="版" async>` |
| F-02 | `/`、`/index.html?a=1`、`/404.html`、`/500.html`、無いページ、データの無い `data-t-required` のページ | `<head>` の中にちょうど 1 つ。ステータスは今までどおり（200・200・404・200・404・404） |
| F-03 | 画像の 404、`POST /index.html` に直接返るページ、`old.htm`（サーバーが組み立てない）、CSS、`bracify.js`、`/_sys/data/news.json`（403）、`/%zz`（400）、`/_sys/dev/other`（403） | タグが無い。ステータスは今までどおり |
| F-04 | 何も変えずに `HEAD`・`GET` を 2 回・`If-None-Match` 付きの `GET` | `ETag` と本文が同じ。最後は 304 |
| F-05 | CSS を保存してから、前の `ETag` で `GET` | 200 で、タグの版が新しい |
| F-06 | `404.html` の無いサイトで、無いページと無い画像 | ページは 404 で、文字は `Not Found`、タグがある。画像は `Not Found` の文字だけ |
| F-07 | `500.html` の無いサイトで、必須のデータが読めないページ | 500 で、文字は `Internal Server Error`、タグがある |

### 3.7 G: 漏れ（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| G-01 | 接続したまま、`himitsu-page.html`・`_parts/himitsu.html`・`himitsu.css`・`himitsu.json`（値 `SECRET-VALUE`）を作る。届いた全文を見る | `data: 版` と、空の知らせ（`: `）だけ |
| G-02 | 届いた全文・`reload.js`・両方のヘッダー・タグ | プロジェクトとエンジンの絶対パス、フォルダ名、ファイル名、エンティティ名、値が無い |

### 3.8 H: 上限・後始末・停止（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| H-01 | 同じ相手から 5 本つなぐ | 4 本は 200、5 本目は 503。前の 4 本は切れない |
| H-02 | 1 本閉じる | 新しい 1 本がつながる |
| H-03 | つないですぐ閉じるのを 100 回 | そのあとも 4 本つながる |
| H-04 | `127.0.0.2`〜`127.0.0.14` の 13 の相手から 4 本ずつ（Linux） | 先の 4 本と合わせて 50 本まで。残りは 503 |
| H-05 | 50 本つないだまま、サーバーに `SIGTERM` | 2 秒以内に終わる |
| H-06 | 何も変えずに 28 秒つなぐ | 切れず、空の知らせ（`: `）が届く |
| H-07 | 300 件 × 6 の JSON があるサイトを起動し、起動の直後からつなぎ続ける | 準備の間は 503（または、つながらない）。200 になったら切れず、最初に届いた版が、準備のあとのページのタグの版と同じ（503 を見なくても合格） |
| H-08 | 同じポートで起動し直す | 前の接続は閉じ、版の先頭 8 桁が変わる |
| H-09 | 知らせの接続のほかに、つないだだけで何も送らない接続を 1 本残して `SIGTERM`（Chromium は、こういう接続を先に開いておくことがある） | 2 秒以内に終わる。Q-01 がときどき NG になるときは、まずこれを見る |
| H-10 | データの送信（`POST`）を途中まで送ったところで `SIGTERM`。0.7 秒後に残りを送る | 送信は切られず、ふだんと同じ 302 が返り、データが保存されている。サーバーは 9 秒以内に自分で終わる（応答のあと、相手がつないだままの接続を数秒待つことがある） |

### 3.9 I: 出ないことと、変わらない動き（`off`）

同じサイト（公開フォーム・管理者専用ページ・`404.html`・`500.html` を含む）を、今の版と変更前の版で動かし、22 の URL の `GET`・`HEAD` と 4 つの `POST` の、ステータス・ヘッダー・本文を比べる。

| ID | 手順 | 期待結果 |
|---|---|---|
| I-01 | 本番モード（`--dev` なし） | すべて変更前と同じ（公開フォームの使い捨ての値を除く）。タグが無い。`/_sys/dev/events` と `reload.js` は 403 `Access Denied` |
| I-02 | 起動の指定をしない `EngineServer`（ほかのコードやテストが使う） | 同上 |
| I-03 | 開発モード | タグ・`ETag`・`Content-Length` のほかは、変更前と同じ（新しい 2 つの URL と、既定の 404 は除く。D・F-06 で確かめる） |
| I-04 | 本番モードで、開いたことのあるページを保存する | 再起動まで変わらない（今までどおり） |
| I-05 | CLI で静的に書き出す（両方の版） | 終了コード 0。ファイルの一覧と中身が同じ（`bracify.js` を除く）。タグも接続先の URL も無い |
| I-06 | プレビューを動かしたまま、Studio で書き出す | 成功し、どのファイルにもタグと接続先が無い |
| I-07 | Studio の全画面 | タグが無い。Studio の 2 つの URL は 403 |
| I-08 | 公開で送るプロジェクトのファイルと、公開先の起動の命令 | タグが無い。命令に `--dev` が無い（公開先は本番モード） |

### 3.10 J: ブラウザでの更新（`web`）

ページを開いて印（JavaScript の変数）を付け、変更のあと、印が消えたこと、読み込みがちょうど 1 回増えたこと、内容が新しいことを見る。

| ID | 変えるもの | 期待結果 |
|---|---|---|
| J-01〜J-05 | ページ、部品、JavaScript、画像、データのファイル | 1 回だけ読み込み直し、新しい内容が出る |
| J-06 | ページを続けて 5 回 | 1 回だけ読み込み直し、最後の内容が出る |
| J-07 | 無いページ（`Not Found`）を開いたまま、そのファイルを 1 回だけ保存して作る | 1 回だけ読み込み直し、作った内容が出る |
| J-08 | `bracify.js` を読み込まないページ | 更新される |
| J-09 | 700 px スクロールしたページ | 更新のあとも 700 px |
| J-10 | この PC の IPv4 アドレスで開いたページ | 更新される |

### 3.11 K: CSS の差し替え（`web`）

| ID | 手順 | 期待結果 |
|---|---|---|
| K-01 | 欄に入力してカーソルを置いたまま、CSS を 3 回保存 | 3 回とも色が変わる。読み込み直さず、入力とカーソルが残る |
| K-02 | そのあとの `<link>` | 数・順番・`media`・元のクエリ（`?v=1`）が同じ |
| K-03 | ほかのサイトの CSS | 取り直さない |
| K-04 | 入力中に CSS だけを保存 | 表示は出ない |
| K-05 | 差し替えの読み込みに失敗させる | その CSS は古いまま残る（見た目が崩れない）。ほかの CSS は変わる |
| K-06 | 入力中に、ページと CSS を同時に保存 | 表示が出て、CSS は差し替わる。入力は残る |
| K-07 | ほかのサイトだけを `@import` するページで CSS を保存 | 読み込み直さずに変わる |
| K-08 | 入力の無いページで、ページと CSS を同時に保存 | 1 回だけ読み込み直す |
| K-09・K-10 | サイト内の CSS を `@import` するページ（CSS ファイルの中・`<style>` の中）で、読み込まれる側を 2 回保存 | 2 回とも読み込み直し、色が変わる |
| K-11 | サイト内のページを `<iframe>` で出すページで、中のページの CSS を 2 回保存 | 2 回とも読み込み直し、中の色が変わる。接続は外側のページの 1 本だけ |
| K-12 | `@import` のあるページで入力中に保存 | 読み込み直さず、表示が出る |
| K-13 | `/sub/base.html` に `<base href="/zz/">` があるページで、`/zz/style.css` を保存 | 差し替わる（接続先が `<base>` に影響されない） |
| K-14 | CSS を消し、また作る | 消すと読み込み直して CSS なしになり、作ると CSS が効く |

### 3.12 L: 入力中の判定（`web`）

次の操作をしてから、ほかのファイルを保存する。**表示** ＝ 読み込み直さず、補足の付いた表示が出る。**更新** ＝ 1 回読み込み直し、表示は出ない。

| ID | 操作 | 期待 |
|---|---|---|
| L-01〜L-07 | テキスト、`<textarea>`、`<select>`、チェックボックス、ラジオボタン、ファイル、数値 を変える | 表示 |
| L-08 | `contenteditable` に打つ | 表示 |
| L-09 | `<form>` の外の、`name` の無いテキスト | 表示 |
| L-10・L-11 | Shadow DOM の中、同じサイトの `<iframe>` の中 | 表示 |
| L-12 | 欄にカーソルを置いただけ | 更新 |
| L-13・L-14 | 入力して元の値に戻す、リセットする | 更新 |
| L-15 | ページのスクリプトが値を入れた | 更新 |
| L-16 | `name` の無いチェックボックス（メニューの開閉） | 更新 |
| L-17 | ダイアログを開いただけ | 更新 |
| L-18 | 入力した欄を、スクリプトが消した | 更新 |
| L-19 | 表示が出たあとで元の値に戻し、もう一度保存 | 更新 |

### 3.13 M: 表示（`web`）

| ID | 手順 | 期待結果 |
|---|---|---|
| M-01 | `lang="ja"` のページで入力し、保存 | 「ファイルが変更されました。」「更新すると、入力した内容は消えます。」、「更新する」と、名前（`aria-label`）が「閉じる」のボタン。ボタンは 2 つ |
| M-02 | 表示の場所と作り | 右下に 1 つ。ボタンの位置にほかの要素が重ならない。閉じた Shadow DOM の中で、`role="status"` |
| M-03 | 表示が出たまま打ち続ける | カーソルは欄のままで、字が入る |
| M-04 | `<body>` の変化、`window` の列挙できる名前、エラー | `<body>` は変わらず、名前は増えず、エラーも無い |
| M-05 | もう一度保存 | 表示は 1 つのまま |
| M-06 | 「閉じる」を押す。タブを裏に回して表に戻し（つなぎ直し）、また保存 | 消える。つなぎ直しても、同じ変更では出ない。次の保存でまた出る。入力は残る |
| M-07 | 「更新する」を押す | 読み込み直し、欄は初めの値、表示は無い |
| M-08 | `lang` が `ja-JP`・`en`・`fr`・無し | `ja-JP` は日本語。ほかは `Files have changed.`・`Updating clears what you have typed.`・`Update`・`Close` |
| M-09 | 全要素を `!important` で隠す CSS のページ | 表示が見え、「更新する」が押せる |
| M-10 | 開いたあとで `lang` を `en` に変え、保存 | 英語で出る |

### 3.14 N: ページの移動と「戻る」（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| N-01 | リンクで読み込み直さずに移り、移った先を保存 | 移った先の URL のまま、1 回更新される |
| N-02 | CSS を差し替えてから移る。移ったあとでも CSS を保存 | 新しい CSS のまま移り、次の保存も読み込み直さずに効く |
| N-03 | 入力して表示を出し、そのままリンクで移る | 表示が消える |
| N-04 | 移ってから「戻る」で戻り、保存 | 戻ったページが 1 回更新される |
| N-05 | `rel="external"` で移って保存。元のページも保存して「戻る」 | 移った先が更新される。「戻る」で新しい内容が出る |
| N-06 | ブラウザが画面をしまう・戻す知らせ（`pagehide`・`pageshow`）を送り、間に保存 | しまっている間は変わらず、戻ると 1 回更新される |
| N-07 | しまっておく機能を使える Chromium で、移る → 保存 → 「戻る」 | しまっておいた画面が戻り、新しい内容になる |

### 3.15 O: フォーム（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| O-01 | 必須の欄を空にして送り、エラーの画面で何も触らずに保存 | 読み込み直さず、補足の付いた表示。エラーの文と入力した値が残る |
| O-02 | 確認ページ（`data-t-confirm`）で保存 | 1 回更新され、確認する内容が残る |
| O-03 | 確認ページの「修正する」で戻り、保存 | 読み込み直さず、補足の付いた表示。値が残る |
| O-04 | 更新された確認ページから送る | 完了ページが出て、保存は 1 件 |
| O-05 | 1.5 秒かかる送信の途中で、フォームのページを保存 | 完了ページへ進む。送信は 1 回、保存は 1 件 |
| O-06 | ダウンロードのリンクを押してから保存 | 10 秒ほど（13 秒以内）で更新される |

### 3.16 P: 複数のタブ（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| P-01 | 3 つのタブで開いて保存 | 3 つとも、1 回ずつ更新される |
| P-02 | 裏のタブを 8 枚開いて保存 | 8 枚とも開け、接続せず、更新もしない |
| P-03 | 1 枚を表に出す | その 1 枚だけが、そのとき更新される |
| P-04 | 見えているウィンドウを 9 枚開く | 9 枚とも 5 秒以内に開ける。つながるのは 4 枚 |
| P-05 | つながっている 4 枚を閉じ、残りの 1 枚を表に出し直す | つながり、保存で更新される |
| P-06 | タブを開いてつながったら裏に回す、を 6 枚くり返す | 6 枚ともつながる（裏に回したタブは接続を閉じるので、上限の 4 本を使い切らない） |

ヘッドレスの Chromium では裏のタブも「見えている」扱いなので、`document.visibilityState` を差し替えて `visibilitychange` を送っている。

### 3.17 Q: 停止・再起動（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| Q-01 | タブを 2 つ開いたまま（1 つは入力中）サーバーを止める | 2 秒以内に終わる |
| Q-02 | 止めたまま 9 秒（ブラウザは 1・2・4 秒おきにつなぎ直そうとする） | 画面はそのままで、表示もエラー画面も出ない |
| Q-03 | 止めている間にページを保存し、同じポートで起動する（300 件 × 6 のデータがある） | 1 回だけ更新され、保存した内容と全部のデータが出る |
| Q-04 | 入力中のタブ | 表示だけ。入力が残る |
| Q-05 | 止めて、別のプロジェクトを同じポートで起動する | 別のプロジェクトのページになる（多くても 1 回の読み込み）。入力中のタブは入力が残る |

### 3.18 S: 更新が繰り返されないこと（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| S-01 | 開くたびにデータを保存するページ（アクセスの記録）を開き、3 秒待つ。ほかのページも 2 つ開いておく | どのタブも更新されない |
| S-02 | `news.json` を 1 回保存し、3 秒待つ | どのタブも 1 回だけ |
| S-03 | フォームを送る | 完了ページも、ほかのタブも更新されない |
| S-04 | 古い HTML が返り続ける状態で保存 | 1 回だけ読み込み直して止まり、補足の無い表示が出る |

### 3.19 T: CSP と、ほかのサイト（`flow`）

| ID | 手順 | 期待結果 |
|---|---|---|
| T-01 | `default-src 'none'` で、スクリプト・CSS・画像・通信を `'self'` だけにしたページ | 更新・CSS の差し替え・表示が動き、この仕組みによる CSP 違反が無い（Bracify が前から入れるインラインのスクリプトの分は数えない） |
| T-02 | T-01 に `require-trusted-types-for 'script'` | 同じ |
| T-03・T-04 | スクリプトを nonce だけにしたページ、`connect-src 'none'` のページ | 自動では更新されない（docs の制限）。ページは壊れず、手で読み込み直すと新しい内容が出る |
| T-05 | 別のポートのサイトのページから、`EventSource`・`fetch`・`<script>` で 2 つの URL を読む | どれも失敗し、内容を読めない |
| T-06 | 別のポートのサイトのページに、プレビューのページを `<iframe>` で埋め込んで保存。同じページを直接開いたタブも並べておく | 直接開いたタブは更新される。枠の中は更新されず、接続もせず、エラーも出ない |

### 3.20 U: 文書（`docs`）

| ID | 確かめること | 期待結果 |
|---|---|---|
| U-01 | `docs/ja`・`docs/en` の中のリンク（書き方の例のコードは除く） | ファイルと見出しがある |
| U-02 | `studio.md` の 3（日英） | 節があり、内部の言葉（SSE など）が無い |
| U-03 | `deployment.md`・`project-structure.md`・`local-mode.md`・`security.md`（日英） | 3 へのリンクがある |
| U-04 | `CHANGELOG.md` の Unreleased | 日本語と英語に #132 がある |
| U-05 | `settings.md` と `docs/ja` | 新しい設定が無い |

## 4. 自動テストと差分

2 章の実行が終わってから、1 行ずつ動かす（同時に動かすと、時間を見るテストが失敗することがある）。

```bash
cd $R && npm test 2>&1 | tee $W/npm.log | grep -E '^(# |ℹ )(pass|fail|skipped)'      # エンジンと examples の 2 組
cd $BASE && npm test 2>&1 | tee $W/npm-old.log | grep -E '^(# |ℹ )(pass|fail|skipped)'      # 変更前の版。上と同時に動かさない
cd $R/engine && node --test tests/*.test.js 2>&1 | grep -E '^(# |ℹ )(pass|fail|skipped)'    # npm test に入らない、tests の直下のファイル
cd $R; git diff --stat 0c31a63 -- engine/lib studio gui cli package.json engine/package.json package-lock.json docs/ja/settings.md docs/ja/concept.md
git diff 0c31a63 --diff-filter=MD --stat -- engine/tests examples/tests; git diff 0c31a63 -- examples/tests
git diff --name-only --diff-filter=A 0c31a63 -- engine/tests
```

| ID | 確かめること | 期待結果 |
|---|---|---|
| V-01 | 1・2 行目（ルートの `npm test`） | どちらの組も `fail 0`。Linux では、`skipped` の数が変更前の版と同じ |
| V-02 | 3 行目（engine の直下のテスト） | `fail 0` |
| V-03 | 4 行目 | 何も出ない（ブラウザ側のエンジン・Studio の画面・依存パッケージ・設定は変わらない） |
| V-04 | 5 行目 | 変わった既存のテストは `examples/tests/server.test.js` だけ。「スクリプトのタグは 1 つ」の確認が、自動更新のタグを除いて 1 つ・自動更新のタグが 1 つ、の 2 つになり、ほかは緩めていない |
| V-05 | 6 行目のファイルと、下の表のテストを読む | 表の動きを、そのテストが確かめている。Linux で飛ばすテスト（`skip`・`todo`）が無い。OS による `skip` は、理由が書いてあるものだけ（変更前からの 1 件を含む） |
| V-06 | `git log --stat 0c31a63..HEAD` とコメント | docs とコードが別のコミット。docs・コミット・コードに AI のモデル名（コミット末尾の決まった行を除く）と、攻撃の手順が無い |

V-05 で見るテスト。2 章のスクリプトでは起こせない、または見えない動きなので、ここで確かめる（F は `engine/tests/server/live_reload.test.js`、U は `live_reload_unit.test.js`）。

| 動き | テスト |
|---|---|
| ページを読み込んでいる途中に保存しても、古い内容がキャッシュに残らない（B-06） | F: `a page saved while it is being read is not kept in the cache` |
| 描画の途中に保存されたら、次に更新されるよう、描画を始めた時の版を入れる（B-06） | F: `a page carries the version from before it was rendered, also the short text of an error` |
| 名前の無い通知（一度に多く変わった Windows など）でも、変わっていれば 1 回更新 | U: `a report without a name: one update when a shown file differs, none otherwise` |
| 同じ通知で、キャッシュも消える | F: `the cache is dropped for a change without a name, and for a part outside _parts` |
| 接続が 0 になると、タイマーが止まる | F: `four connections per client; a closed one makes room, and the timers end with the last` |
| プロジェクトの切り替えの始めに、接続を閉じる | F: `503 while the project is not ready; switching the project ends the connections` |
| `liveReload: true` でも、`dev: false`・`watch: false`・`manageProjects` ならタグも接続先も出ない | F: `no script and no address without liveReload, in production, without watching and in Studio` |
| 静的書き出しと CLI に出ない | F: `nothing in a static export and in a CLI build` |
| フォルダを消して、同じ名前で作り直しても、中の保存が伝わる | U: `a folder that is removed and created again` |
| 準備の途中で閉じたら、受け付けを始めない | U: `close() during reset(): not ready` |
| DB のロック中に、データを使わないページを待たせない | F: `a locked database does not hold up pages without data; the change is noticed afterwards` |
| データの確認が返らなくても待たず、あとで気づく | U: `data that does not answer: no waiting, asked once, noticed when it answers again` |
| 停止のとき、何も送らない接続だけを閉じ、処理中の要求は最後まで応答する（H-09・H-10） | F: `stop() ends with connections that never sent a request; a request being answered is not cut off` |

## 5. 目で見る確認

`node $W/t132.cjs keep` で表示された URL を、ふつうのブラウザで開く（Chrome のほか、あれば Firefox・Safari。Windows・macOS でも同じ手順）。画面の無い環境では、Playwright の `screenshot` で W-01・W-02 を見る。

| ID | 手順 | 期待結果 |
|---|---|---|
| W-01 | 表示されたフォルダの `index.html` と `style.css` を、ふだんのエディタで 2 回ずつ保存 | 1 秒ほどで変わる。CSS ではちらつかない |
| W-02 | 「フォーム」のページで入力し、`index.html` を保存。狭い画面（幅 375 px）でも見る | 右下に、読める大きさと色で表示が出る。フォームの操作のじゃまにならず、画面からはみ出さない |
| W-03 | Studio（`npm start`）でプロジェクトを開いて「Start」を押し、プレビューを開いてから、データ管理で登録・更新・削除する | プレビューが 1〜2 秒で変わる |
| W-04 | スマートフォンなどから `http://<PC の IP アドレス>:ポート/` を開き、保存 | 変わる |

## 6. docs の文と項目の対応

U のあと、`docs/ja/studio.md` の 3 を読み、次の動きと同じことを確かめる。`docs/en/studio.md` の 3 には、同じ内容がある。**食い違えば不合格**。制限を書いた文は、書いてあるとおりなら合格。

| docs の文 | 項目 |
|---|---|
| 保存するだけで新しくなる。設定は要らない | J、W-01、U-05 |
| 更新されるもの（ページ・部品・CSS・JavaScript・画像・データのファイル・Studio のデータ管理） | A-01〜A-13、C-01、C-02、C-09、J-01〜J-05 |
| CSS だけなら見た目だけ変える。`@import` と `<iframe>` は読み込み直す | K |
| 入力中は表示だけ。押すと入力は消える。入力エラーの画面でも同じ | L、M、O-01、O-03 |
| 続けて保存は 1 回 | B-01、B-02、J-06 |
| 複数のタブ。裏のタブは表示したときに更新 | P |
| 止めてもう一度起動すると 1 回更新 | Q |
| 公開したサイトや書き出したファイルには入らない | I |
| 自動で更新されない: プレビューのフォームのデータ | C-05、S-03 |
| 同: フォームで受け付けたデータがあるときの JSON | C-07 |
| 同: フォルダごとの移動・名前の変更。古いままなら、プレビューを起動し直す | A-12・A-13（Linux では更新される。「伝わらないことがある」なので、どちらでも合格）。起動し直すと新しくなることは Q-03 |
| 同: `localhost` と IP アドレス以外 | E、J-10、W-04 |
| 同: ほかの画面の中に埋め込んで開いたとき | T-06 |
| 同: 厳しい CSP | T-01〜T-04 |
| 同: 外部のデータベース | C-10 |
| 同: `file://` | I-05・V-03（書き出しにも `bracify.js` にも仕組みが無い） |
| 画面の途中の状態は元に戻る | L-16、L-17 |
| `security.md`: 知らせるのは変更があったことだけ。ほかのサイトは断る | D、E、G、T-05 |

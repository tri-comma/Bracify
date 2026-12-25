# テスト仕様書: 「.」で始まる名前と、パスワードの項目を外に出さない

## 1. 目的と対象

「.」で始まるファイルがどの経路でも公開されないこと、パスワードの項目の値が、管理者だけが見られるページのほかに渡らないこと、更新フォームと Studio で保存済みのパスワードを失わず、パスワードがデータのファイルに入らないこと、リリース案内の手順を行えること、ふつうのサイトの表示が変わらないことを確かめる。

- 期待結果のもと: 合意済みの仕様と、この PR の `docs/ja/`・`CHANGELOG.md`。実装からは作っていない。
- 対象外: 9 章に書いたもの。

## 2. 前提

### 2.1 環境と準備

Node.js 20 以上、`npm install` 済み、bash、Playwright（Chromium。`forms` と、画面の項目で使う。どのフォルダからでも読めるように、下の `NODE_PATH` を設定する）。プロジェクトはリポジトリの外の一時フォルダに作り、ポートは空きを自動で選ぶ。

```bash
export R=/home/user/bracify-private-values      # 確かめる版
export MD=$R/docs/test-specs/private-values.md
export W=$(mktemp -d) BASE; BASE=$W/base; mkdir $BASE    # 変更前の版（4688cf1）
git -C $R archive 4688cf1 | tar x -C $BASE
mkdir $BASE/node_modules && ln -s $R/node_modules/* $BASE/node_modules/ && rm $BASE/node_modules/@bracify    # 外のパッケージだけを共有する（消すのはリンク）
mkdir $BASE/node_modules/@bracify && ln -s $BASE/{cli,engine,gui} $BASE/node_modules/@bracify/
[ "$(readlink -f $BASE/node_modules/@bracify/engine)" = "$(readlink -f $BASE/engine)" ] && echo "変更前の版: OK"
awk '/^```js pv.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/pv.cjs; node --check $W/pv.cjs
export NODE_PATH=$(npm root -g)      # Playwright を入れたフォルダ（npm install -g playwright のとき）。別の場所なら、その node_modules
(cd / && node -e "require('playwright')") && echo "Playwright: OK"
```

`変更前の版: OK` と `Playwright: OK` が出なければ、始めない（前者が出ないときは、変更前の版の CLI が今の版のエンジンを読んでいる。後者が出ないときは、`forms` が動かない）。

### 2.2 動かし方

2.4 の `pv.cjs` は、3〜6 章の表の期待結果と実際の値を比べて `ok` / `NG` を出す。モードごとにフォルダとポートが分かれていて、同時に動かせる（1 つのモードは 1 分以内。込み合う計算機では、`run` を 2 回に分ける）。サーバーは自分で起動して自分で止める。

```bash
run() { for m in "$@"; do timeout 240 node $W/pv.cjs $m > $W/$m.log 2>&1 & done; wait; for m in "$@"; do grep -A2 -E '^NG|^ERR| (OK|NG)$' $W/$m.log || echo "ERR $m"; done; }
run files pages route studio update limit notify error compat
run lists forms editor changelog
E=$BASE node $W/pv.cjs pages K-     # 4.3 が、変更前の版でも OK になること
rm -rf "${W:?}"                      # すべて終わってから
```

- 合格: どのモードも、最後の行が `files: 140 / 140 OK` のように `OK` になり、`NG` と `ERR` の行が無い。回数が `pv.cjs` の `COUNT` と違うときも NG になる（表の行を足したら、`COUNT` も直す）。
- 1 項目だけ動かすときは、ID の先頭を付ける: `node $W/pv.cjs pages C-05`。`E=$BASE` を付けると、変更前の版に対して動く。
- `node $W/pv.cjs keep` は、画面の項目（W）で使うサイトを本番・開発モードで、Studio も一緒に起動し、URL とフォルダを表示する（Ctrl+C で止まる。管理者のパスワードは `password-1234`）。
- 回数の制限（`limit`）のほかでは、要求ごとに接続元のアドレスを変えて送る（`trustProxy` と `X-Forwarded-For`）。

### 2.3 テストデータ

`SEC-` で始まる値は、すべてパスワードの項目の値。`b` は、パスワードの項目の無いデータ。

```json _sys/data/a.json
[{"id":"1","name":"佐藤","email":"a@x","password":"zeta","auth":{"name":"甲","pw":"k1"},"tags":["t1"],"n":5},
{"id":"2","name":"鈴木","email":"b@x","password":"alpha","auth":{"name":"乙","pw":"k2"},"tags":["t2"],"n":3},
{"id":"3","name":"高橋","email":"c@x","password":123,"n":9},{"id":"4","name":"田中","email":"d@x"},{"id":"5","name":"伊藤","email":"e@x","password":"a*b"}]
```

```json _sys/data/u.json
[{"id":"1","name":"佐藤","password":"SEC-1","Password":"大文字","user":{"nick":"愛称","pw":"SEC-2"},"user[pw]":"SEC-3","members":[{"name":"甲","pw":"SEC-4"},{"name":"乙","pw":"SEC-5"}],"pw_1":"SEC-6","pw_2":"SEC-7","pw":"公1","pwx":"公2","outer":"SEC-8","del":"SEC-9","hash":"SEC-10","part":"SEC-11","slot":"SEC-12","photo":{"url":"/_sys/files/AAAAAAAAAAAAAAAAAAAAAA","name":"neko.png"},"rows":[{"name":"丙","pw":"SEC-13"}]}]
```

```json _sys/data/t.json
[{"id":"1","name":"佐藤","email":"a@x","password":"SEC-1","photo":{"url":"/_sys/files/AAAAAAAAAAAAAAAAAAAAAA","name":"neko.png"}},{"id":"2","name":"鈴木","email":"b@x","password":"SEC-2"}]
```

```json _sys/data/z.json
[{"id":"1","title":"SEC-1","_created_at":"2026-12-01T00:00:00.000Z"},{"id":"2","title":"SEC-2"}]
```

```json _sys/data/one.json
{"name":"公開名","password":"SEC-1"}
```

```json _sys/data/b.json
[{"id":"1","title":"い","tags":["t1"],"PASSWORD":"x"},{"id":"2","title":"ろ"}]
```

書き込むフォーム。`t` は通知するフォーム。`part` の欄は「.」のフォルダの部品に、`slot` の欄は、ページがスロットを埋めて使うレイアウトにだけある。

```html forms.html
<form method="POST" action="/_sys/data/a.json"><input type="password" name="password"><input type="password" name="auth.pw"></form>
<form id="u" method="POST" enctype="multipart/form-data" action="/_sys/data/u.json"><input type="password" name="password"><input type="password" name="user[pw]"><input type="password" name="members.0.pw"><input type="password" name="pw_{i}"><input type="password" name="rows.{i}.pw"><input type="file" name="photo"><div data-t-include=".parts/{?p}.html"></div></form><input form="u" type="password" name="outer">
<form method="POST" action="/_sys/data/u.json?_method=DELETE&id=0"><input type="password" name="del"></form>
<form method="POST" action="/_sys/data/u.json#top"><input type="password" name="hash"></form>
<form method="GET" action="forms.html"><input type="password" name="pwx"></form>
<form method="POST" enctype="multipart/form-data" action="/_sys/data/t.json" data-t-notify><input name="name"><input type="password" name="password"><input type="file" name="photo"></form>
<form method="POST" action="/_sys/data/z.json"><input type="password" name="{f.name}"></form>
<form method="POST" action="/_sys/data/one.json"><input type="password" name="password"></form>
```

```html .parts/a.html
<input type="password" name="part">
```

```html _parts/slot.html
<form method="POST" action="/_sys/data/u.json"><div data-t-content="f"><input type="password" name="slot"></div></form>
```

```html slot.html
<body data-t-include="_parts/slot.html"><div data-t-content="f"><input name="name"></div></body>
```

### 2.4 pv.cjs

```js pv.cjs
const fs = require('fs'), path = require('path'), http = require('http'), { fork, spawnSync } = require('child_process');
// E-01〜E-06: lockdir・.lockdir の一覧と、T_LOCK のファイルがある間の locked.html の読み取りを失敗させる（サーバーと CLI）
if (process.env.T_LOCK) for (const [o, names] of [[fs, ['readFileSync', 'openSync', 'readdirSync', 'readFile', 'readdir']], [fs.promises, ['readFile', 'readdir']]]) for (const n of names) {
  const real = o[n]; o[n] = function (p, ...a) {
    const b = path.basename(String(p)), code = b === 'locked.html' && fs.existsSync(process.env.T_LOCK) ? 'EBUSY' : /^\.?lockdir$/.test(b) && /dir/.test(n) ? 'EACCES' : ''; if (!code) return real.call(this, p, ...a);
    const e = Object.assign(new Error(code), { code }); if (n.endsWith('Sync')) throw e; if (o === fs) return a.at(-1)(e); return Promise.reject(e);
  };
}
if (require.main !== module) return;
const { R, W, MD, BASE } = process.env, E = process.env.E || R, [, , MODE, ...only] = process.argv;
const { JSDOM } = require(R + '/node_modules/jsdom'), sqlite3 = require(R + '/node_modules/sqlite3');
const say = console.log, yn = (x) => (x ? 'あり' : 'なし'), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dom = (h) => new JSDOM(h).window.document;
const write = (d, f, s) => { f = path.join(d, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const has = (d, f) => fs.existsSync(path.join(d, f)), esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const html = (body, head = '') => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${head}<script src="bracify.js"></script></head><body>${body}</body></html>`;
const pw = (n, a = '') => `<input type="password" name="${n}"${a}>`, META = '<meta name="bracify-access" content="admin">', src = (n, q) => `<link data-t-source="${n}" href="_sys/data/${esc(q.replace(/^\w+/, '$&.json'))}">`;

// ---- 表
const text = fs.readFileSync(MD, 'utf8'), ticks = (c) => [...c.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const rows = text.split('\n').map((l) => l.split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'))).filter((c) => /^[A-Z]-\d+$/.test(c[1])), table = (l) => rows.filter((c) => l.includes(c[1][0]));
const picked = (id) => !only.length || only.some((p) => id.startsWith(p));
let ng = 0, n = 0;
const ok = (id, got, want, what = '') => { if (!picked(id)) return; n++; const good = got === want; if (!good) ng++; say(`${good ? 'ok' : 'NG'} ${id} ${what}${good ? '' : `\n   実際 ${String(got).slice(0, 300)}\n   期待 ${want}`}`); };
// 「操作」を言葉で書いた項目。期待結果の欄の最初の ` ` と、fn の返す文字を比べる
const item = async (id, fn) => { if (!picked(id)) return; let got; try { got = await fn(); } catch (e) { got = '例外 ' + e.message; } ok(id, got, ticks(rows.find((c) => c[1] === id)[3])[0]); };

// ---- サーバー（1 つの子プロセスに 1 つ）
async function serve(o) {
  let shift = 0; const now = Date.now; Date.now = () => now() + shift; process.on('message', (m) => { shift = m; process.send('ok'); });
  if (!o.dev && !o.studio) process.env.BRACIFY_ADMIN_PASSWORD = 'password-1234';
  const s = new (require(E + '/engine/server/index.cjs'))(0, say, { sqlite3, publicMinMs: 0, trustProxy: true, ...(o.studio ? { manageProjects: true } : { dev: !!o.dev }),
    mailTransport: async (m) => { say('MAIL ' + JSON.stringify(m)); return {}; }, webhookFetch: async (u, i) => { say('HOOK ' + i.body); return { ok: true, status: 200 }; } });
  await s.setCurrentProjectPath(o.root); say('PORT ' + await s.start()); process.on('disconnect', () => process.exit());
}
const kids = new Set(); process.on('exit', () => { for (const k of kids) k.kill(); });
function boot(o, engine = E, env = {}) {
  const k = fork(__filename, ['serve', JSON.stringify(o)], { silent: true, env: { ...process.env, ...env, E: engine } }), s = { log: '' }; kids.add(k);
  s.stop = () => new Promise((r) => { k.on('exit', r); k.kill(); kids.delete(k); }); s.shift = (ms) => new Promise((r) => { k.once('message', r); k.send(ms); });
  return new Promise((done, fail) => { const on = (d) => { s.log += d; const m = !s.port && /PORT (\d+)/.exec(s.log); if (m) { s.port = +m[1]; s.url = 'http://localhost:' + s.port; done(s); } }; k.stdout.on('data', on); k.stderr.on('data', on); k.on('exit', () => fail(new Error('起動しない\n' + s.log))); });
}
// 要求ごとに接続元のアドレスを変える（回数の制限の項目だけ ip を指定する）
let ips = 0; const nextIp = () => `10.1.${ips >> 8}.${ips++ & 255}`;
const req = (s, method, p, { ip = nextIp(), body = '', ...h } = {}) => new Promise((done, fail) => {
  const q = http.request({ port: s.port, method, path: p, agent: false, headers: { 'X-Forwarded-For': ip, Accept: 'text/html', ...h, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => done({ s: r.statusCode, h: r.headers, b: Buffer.concat(c).toString(), cookie: (r.headers['set-cookie'] || []).map((x) => x.split(';')[0]).join('; ') })); }); q.on('error', fail); q.end(body);
});
const get = (s, p, o) => req(s, 'GET', p, o), uri = (p) => encodeURI(decodeURI(p));
const post = (s, p, body, o = {}) => req(s, 'POST', p, { 'Content-Type': 'application/x-www-form-urlencoded', Origin: s.url, ...o, body: typeof body === 'string' ? body : String(new URLSearchParams(body)) });
const login = async (s, o) => ({ Cookie: (await post(s, '/_sys/auth/login', { password: 'password-1234' }, o)).cookie });
const inputs = (f) => [...f.querySelectorAll('input'), ...(f.id ? f.ownerDocument.querySelectorAll(`input[form="${f.id}"]`) : [])].map((i) => [i.name, i.value]);
// ブラウザーが送る欄と値（選んでいないチェック・使えない欄は無く、改行は CRLF）
const sent = (f) => [...new f.ownerDocument.defaultView.FormData(f)].map(([k, x]) => [k, x.replace(/\r?\n/g, '\r\n')]);
// 開いたページのフォームを、欄を変えて送る。change は「a=1&b=2&-c」（-c は欄を送らない）
async function submit(s, url, change = '', o = {}) {
  const page = await get(s, url, o), f = dom(page.b).querySelector('form'); if (!f) return { ...page, s: 'フォームなし ' + page.s };
  let v = inputs(f); for (const c of change.split('&').filter(Boolean)) { if (c[0] === '-') { v = v.filter(([k]) => k !== c.slice(1)); continue; } const [k, x] = c.split('='); const i = v.findIndex((e) => e[0] === k); if (i < 0) v.push([k, x]); else v[i][1] = x; }
  const to = new URL(f.getAttribute('action'), s.url + '/'); return post(s, to.pathname + to.search, v, { ...o, Referer: s.url + url, Cookie: [o.Cookie, page.cookie].filter(Boolean).join('; ') });
}
const records = (d, e) => new Promise((done, fail) => { const db = new sqlite3.Database(d + '/_sys/data.db', sqlite3.OPEN_READONLY); db.all('SELECT id, value FROM data_records WHERE entity=? ORDER BY id', [e], (x, r) => { db.close(); if (x) fail(x); else done(r.map((v) => ({ ...JSON.parse(v.value), id: v.id }))); }); });
const local = async (d, page, query, sel) => { const p = require(E + '/examples/tests/local-helpers.cjs').bootLocal({ root: d, page, query }); await p.ready(); const v = sel.map((q) => { const e = p.doc.querySelector(q); return e.value ?? e.textContent; }); p.cleanup(); return v; };
const cli = (d, out, env = {}, pre = []) => { const r = spawnSync('node', [...pre, E + '/cli/index.js', d, out], { encoding: 'utf8', env: { ...process.env, ...env } }); return { code: r.status, log: r.stdout + r.stderr }; };
// #o の文字。パスワードの値がソースにだけあれば印を付ける（open は、a の値を渡してよいページ）
const shown = (b, open) => {
  const d = dom(b), t = (d.querySelector('#o')?.textContent ?? 'なし').replace(/\s+/g, ' ').trim() || '-', st = d.querySelector('#__bracify_state__'), data = st ? JSON.stringify(JSON.parse(st.textContent).data) : '';
  return t + ((/SEC-/.test(b) && !/SEC-/.test(t)) || (!open && /"(password|pw)":("(zeta|alpha|a\*b|k1|k2)"|123\b)/.test(data)) ? '（ソースにあり）' : '');
};
// 保存されたデータの比べ方。want の "" は、空文字でも項目なしでもよい。want に無い項目があれば違う
const blank = (w) => w === '' || (w && typeof w === 'object' && !Array.isArray(w) && Object.values(w).length > 0 && Object.values(w).every(blank));
const eq = (g, w) => (blank(w) && (g === undefined || g === null || g === '')) || (w && typeof w === 'object' ? !!g && typeof g === 'object' && Array.isArray(g) === Array.isArray(w) && [...new Set([...Object.keys(g), ...Object.keys(w)])].every((k) => (k in w ? eq(g[k], w[k]) : false)) : g === w);

// ---- テストデータ: 2.3 のファイルと、表の行から作るページ
const alts = table('VCK').flatMap((c) => c[2].split('<br>').map((x, i) => {
  const [a, url] = x.split('←'), [q, body] = ticks(a), name = /^\w+/.exec(q)[0], words = a.split('`')[0], want = {};
  for (const [, who, v] of c[3].matchAll(/([管他]:)? ?`([^`]*)`/g)) for (const w of who ? [who[0]] : ['管', '他']) want[w] ??= v;
  return { id: c[1], name, q, url: url ? ticks(url)[0] : '', want, admin: words.includes('管理'), open: words.includes('管理') || c[1][0] === 'K', db: words.includes('DB'), must: words.includes('必須'), file: (/\S+\.html/.exec(words) || [`${c[1]}-${i + 1}.html`])[0],
    body: body || `<u data-t-list="${name}">{${name}.id} </u>/{${name}._total}` };
}));
const EDIT = { // 更新フォームの欄
  w: '<input name="name"><input type="hidden" name="token"><input type="hidden" name="hid">' + pw('password') + pw('user[pw]', ' value="{x.user.pw}"') + pw('暗証') + pw('short', ' minlength="12"'), r: '<input name="name">' + pw('password', ' required'),
  nt: '<input name="name">' + pw('password'), mid: [0, 1].map((i) => `<input name="members.${i}.name"><input type="hidden" name="members.${i}.id">${pw(`members.${i}.pw`)}`).join(''),
  pins: pw('pins.0') + pw('pins.1'), mem: '<input name="members.0.name"><input name="members.1.name">' + pw('members.0.pw') + pw('members.1.pw') };
const editPage = (e, extra = '') => html(`<form id="f" data-t-scope="x" method="POST" action="/_sys/data/${e}.json?_method=PUT"${extra}><input type="hidden" name="id">${EDIT[e]}<button>保存</button></form>${e === 'w' ? pw('outer', ' form="f" value="{x.outer}"') : ''}<a id="top" href="top.html">top</a><p id="o">[{x.name}][{x.password}]</p>`, src('x', `${e}?id={?id}&_limit=1`));
function site(d) {
  for (const [, f, s] of text.matchAll(/^```(?:json|html) (\S+)\n([\s\S]*?)^```$/gm)) write(d, f, s);
  fs.copyFileSync(E + '/engine/lib/engine.cjs', d + '/bracify.js');
  for (const r of alts) write(d, r.file, html(`<div id="o">${r.body}</div>`, (r.admin ? META : '') + src(r.name, r.q).replace('>', r.must ? ' data-t-required>' : '>')));
  if (!has(d, 'login.html')) write(d, 'login.html', html('<p id="o">login</p>'));
  const data = {}; for (const c of table('U')) (data[ticks(c[2])[0]] ??= []).push({ id: c[1], ...JSON.parse(ticks(c[3])[0]) });
  for (const e in EDIT) { write(d, `_sys/data/${e}.json`, JSON.stringify(data[e] || [])); write(d, e + '.html', editPage(e, e === 'pins' ? ' data-t-access="public"' : '')); write(d, e + '-admin.html', editPage(e).replace('<head>', '<head>' + META)); }
  for (const c of table('R')) { const e = 'del' + c[1].slice(2), open = c[2].startsWith('`'); write(d, `_sys/data/${e}.json`, fs.readFileSync(d + '/_sys/data/a.json'));
    write(d, e + '.html', html(`<form method="POST" action="/_sys/data/${e}.json?_method=DELETE&amp;${esc(ticks(c[2])[0])}"${open ? ' data-t-access="public"' : ''}></form><form method="POST" action="/_sys/data/${e}.json">${pw('password')}</form>`)); }
  write(d, 'other.html', html(`<form method="POST" action="/_sys/data/w.json">${pw('hid')}</form><form method="POST" action="/_sys/data/nt.json" data-t-notify>${pw('password')}</form>`));
  write(d, 'top.html', html('<p id="o">top</p><a id="pub" href="w.html?id=U-03">p</a><a id="adm" href="w-admin.html?id=U-03">a</a>')); return d;
}

// ---- 表のページ（V・C・K）
async function pages(T, route) {
  const d = site(T + '/site'), use = alts.filter((r) => picked(r.id));
  if (route) { // 別の SQLite に振り分ける
    console.log = () => { }; const db = require(E + '/engine/server/db/index.cjs'); db.setDriver(sqlite3); let m = await db.openProject(d); const names = fs.readdirSync(d + '/_sys/data').map((f) => f.slice(0, -5));
    await m.projectDB.saveConfig('db', names.map((t) => ({ target_entity: t, engine: 'sqlite', option: { storage: T + '/other.db' } })));
    await m.close(); m = await db.openProject(d); for (const t of names) for (const r of [].concat(JSON.parse(fs.readFileSync(`${d}/_sys/data/${t}.json`)))) await m.save(t, r.id, r); await m.close(); console.log = say;
  }
  const P = await boot({ root: d }), D = !route && await boot({ root: d, dev: 1 }), ck = await login(P);
  for (const [s, mode, o] of [[P, '本番・未ログイン', {}], [P, '本番・管理者', ck], [D, '開発', {}]]) if (s) for (const r of use) {
    const x = await get(s, '/' + r.file + (r.url ? '?' + uri(r.url) : ''), o), guest = mode.includes('未'); if (guest && r.admin && r.file !== 'login.html') { ok(r.id, x.s, 303, mode + ' ' + r.q); continue; }
    ok(r.id, x.s === 200 ? shown(x.b, r.open) : String(x.s), r.want[guest ? '他' : '管'], `${mode} ${r.q}`);
  }
  if (route) return;
  const built = (d2, mode) => { const out = d2 + '-out', c = cli(d2, out); for (const r of use) if (!r.url && !/\{\?/.test(r.q) && !(r.db && mode !== 'CLI')) ok(r.id, has(out, r.file) ? shown(fs.readFileSync(path.join(out, r.file), 'utf8'), r.open) : c.code ? '失敗' : '出力なし', (r.admin && r.file !== 'login.html') || r.want.他 === '404' ? '出力なし' : r.want.他, `${mode} ${r.q}`); return out; };
  built(d, 'CLI');
  const k = site(T + '/mock'); const all = Object.fromEntries(fs.readdirSync(k + '/_sys/data').map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(`${k}/_sys/data/${f}`))])); write(k, 'mock-data.json', JSON.stringify({ ...all, who: all.t }));
  write(k, 'nolink.html', html('<p id="o">[{one.name}][{one.password}]</p>')); write(k, 'alias.html', html('<p id="o">[{who.name}][{who.password}]</p>', src('who', 't?id=1&_limit=1')));
  const out = built(k, 'mock-data.json'); for (const [i, f] of [['M-01', 'nolink'], ['M-02', 'alias']]) await item(i, () => shown(fs.readFileSync(`${out}/${f}.html`, 'utf8')));
}

// ---- 「.」の名前（F・I・G）
async function files(T) {
  const d = T + '/site', all = table('F').flatMap((c) => ticks(c[2]).map((p) => ({ id: c[1], p, want: c.slice(3, 6).map((x) => ticks(x)[0]) }))), rel = (p) => path.posix.normalize(decodeURI(p)).slice(1);
  for (const { p } of all) if (!has(d, rel(p)) && !p.startsWith('/pub/')) write(d, rel(p), rel(p) === 'mock-data.json' ? '{}' : /html$/.test(p) ? html(p) : 'x');
  fs.copyFileSync(E + '/engine/lib/engine.cjs', d + '/bracify.js'); fs.mkdirSync(d + '/.hid'); for (const f of ['.hid/s.html', '.hid/index.html', '.hidden/index.html', 'Mock-Data.json', '.parts/.x.html', '.parts/b/.x.html']) write(d, f, '読'); fs.symlinkSync('.hid', d + '/pub'); for (const f of ['.parts/a.html', 'a/.env', '_parts/ok.html']) write(d, f, '読');
  write(d, '404.html', html('E404')); write(d, '.form.html', html('<form method="POST" action="/_sys/data/dot.json" data-t-access="public"><input name="t"></form>'));
  const inc = table('I').map((c) => { const [t, p] = ticks(c[2]); return { id: c[1], t, p, both: !c[2].includes('サーバー'), want: ticks(c[3])[0] }; });
  write(d, '_sys/data/inc.json', JSON.stringify(inc.map((r) => ({ id: r.id, p: r.p }))));
  for (const r of inc) for (const [f, v, h] of [['q', '{?p}', ''], ['s', '{i.p}', src('i', `inc?id=${r.id}&_limit=1`)]]) write(d, `${r.id}-${f}.html`, html(`<p id="o"><span data-t-include="${r.t.replace('{p}', v)}">元</span></p>`, h));
  const P = await boot({ root: d }), D = await boot({ root: d, dev: 1 }), out = T + '/out', bare = (r) => r.s + r.b.replace(/<base[^>]*>/, '') + JSON.stringify({ ...r.h, date: '' }), twin = (p) => p.replace(/\/[._]/g, '/n').replace('/%2eh', '/nnnh').replace(/\/m(?=ock-)/i, '/n').replace('/pub', '/pux'); // twin は、同じ長さの、存在しない名前
  write(out, '.git/HEAD', 'mine'); const built = cli(d, out), ssh = require(E + '/engine/server/publish/publisher.cjs').projectFiles(d);
  for (const { id, p, want } of all) {
    for (const [s, m] of [[P, '本番'], [D, '開発']]) { const r = await get(s, p), same = bare(r) === bare(await get(s, twin(p))); ok(id, String(r.s) + (r.s === 404 && !same ? ' 存在しないファイルと違う応答' : ''), want[0], `${m} ${p}`); }
    ok(id, yn(has(out, rel(p))), want[1], '書き出し ' + p); ok(id, yn(ssh.includes(rel(p))), want[2], 'SSH ' + p);
  }
  const read = (x) => (!x ? '空' : x.includes('元') ? '読まない' : '読む'), o = (b) => dom(b).querySelector('#o')?.textContent;
  for (const r of inc) {
    ok(r.id, read(o((await get(P, `/${r.id}-q.html?p=${encodeURIComponent(r.p)}`)).b)), r.want, 'サーバー {?p}'); ok(r.id, read(o((await get(P, `/${r.id}-s.html`)).b)), r.want, 'サーバー データの値'); ok(r.id, has(out, r.id + '-s.html') ? read(o(fs.readFileSync(`${out}/${r.id}-s.html`, 'utf8'))) : '出力なし', r.want, 'CLI データの値');
    if (r.both) for (const [f, query] of [['q', 'p=' + encodeURIComponent(r.p)], ['s', '']]) ok(r.id, read((await local(d, `${r.id}-${f}.html`, query, ['#o']))[0]), r.want, 'ローカル ' + f);
  }
  await item('G-03', async () => { const r = []; for (const p of ['/.hidden/', '/.hidden', '/.well-known/', '/pub/', '/Mock-Data.json']) { const x = await get(P, p); r.push(x.s + (bare(x) === bare(await get(P, twin(p))) ? '' : ' 違う応答')); } return r.join(' '); });
  const lines = (x) => built.log.split('\n').filter((l) => l.includes(x)).length;
  await item('G-01', () => `終了コード ${built.code}、.hidden/ ${lines('.hidden')} 行、.draft.html ${lines('.draft.html')} 行、.git/ ${lines('.git/')} 行、.git ${fs.readdirSync(out + '/.git')}`);
  await item('G-02', async () => String((await post(P, '/_sys/data/dot.json', { t: 'x' })).s));
}

// ---- Studio の書き出し（S）。前回の書き出しは、変更前の版で行う
const studioDir = (T) => { fs.cpSync(E + '/studio', T, { recursive: true, filter: (s) => path.basename(s) !== '_sys' }); return T; };
const addProject = (s, id, d) => req(s, 'POST', '/_sys/data/projects.json', { 'Content-Type': 'application/json', body: JSON.stringify({ id, name: id, path: d, port: '0', status: 'stopped' }) });
async function studio(T) {
  const root = studioDir(T + '/studio'), S0 = await boot({ root, studio: 1 }, BASE), names = ['.env', '.git/HEAD', '.git/refs/x', '.htaccess', '.nojekyll', 'index.html'];
  for (const p of ['p1', 'p2', 'p3']) { for (const f of names) write(`${T}/${p}`, f, f === 'index.html' ? html('x') : f); fs.mkdirSync(`${T}/${p}-out`); await addProject(S0, p, `${T}/${p}`); }
  const run = (s, p) => post(s, '/_sys/studio/export?project=' + p, { dir: `${T}/${p}-out` }).then((r) => decodeURIComponent(r.h.location || '')), left = (p) => names.filter((f) => has(`${T}/${p}-out`, f)).join(' ');
  await run(S0, 'p1'); await run(S0, 'p2'); await run(S0, 'p3'); await S0.stop(); write(T + '/p2-out', '.git/index', 'mine'); write(T + '/p3-out', '.git/HEAD', 'mine'); const S = await boot({ root, studio: 1 });
  await item('S-01', async () => { await run(S, 'p1'); return left('p1'); });
  await item('S-02', async () => { const m = await run(S, 'p2'); return `${left('p2')}、画面に .git ${yn(/\.git\b/.test(m))}`; });
  await item('S-04', async () => { const m = await run(S, 'p3'); return `${left('p3')}、${fs.readFileSync(T + '/p3-out/.git/HEAD', 'utf8')}、画面に .git ${yn(/\.git\b/.test(m))}`; });
  await item('S-03', async () => { const a = /\.git\b/.test(await run(S, 'p2')); fs.rmSync(T + '/p2-out/.git', { recursive: true }); const b = /\.git\b/.test(await run(S, 'p2')); return `${yn(a)} → ${yn(b)}`; });
}

// ---- 更新（U）と削除（R）、JSON、画面の欄（J）
async function update(T) {
  const d = site(T + '/site'), P = await boot({ root: d }), ck = await login(P);
  for (const c of table('U')) if (picked(c[1])) {
    const id = c[1], [e] = ticks(c[2]), url = c[2].includes('←') && ticks(c[2])[1], change = ticks(c[5])[0], o = c[2].startsWith('誰でも') ? {} : ck, page = `/${e}${c[2].startsWith('管理') ? '-admin' : ''}.html?id=${id}${url ? '&' + url : ''}`;
    const v = Object.fromEntries(inputs(dom((await get(P, page, o)).b).querySelector('form') || dom('<form></form>').querySelector('form'))); ok(id, ticks(c[4])[0].split('&').map((x) => { const k = x.split('=')[0]; return `${k}=${v[k] ?? '欄なし'}`; }).join('&'), ticks(c[4])[0], '欄の表示');
    const r = change.startsWith('JSON') ? await req(P, 'PUT', `/_sys/data/${e}.json?id=${id}`, { 'Content-Type': 'application/json', Accept: 'application/json', Origin: P.url, ...o, body: change.slice(5) }) : await submit(P, page, change, o);
    const want = ticks(c[6])[0], j = { ...JSON.parse(ticks(c[3])[0]), ...JSON.parse(want.replace('拒否 ', '')) }, refused = r.s >= 400 || typeof r.s === 'string' || /[?&]error=/.test(r.h.location || ''); const { id: _i, _created_at, _updated_at, ...got } = (await records(d, e)).find((x) => x.id === id), exp = (want.startsWith('拒否') ? '拒否 ' : '') + JSON.stringify(j);
    for (const k of ['name', 'token']) if (got[k] === '' && !(k in j)) delete got[k]; // ふつうの欄は、空のまま送れば空で保存される
    ok(id, (refused ? '拒否 ' : '') + (eq(got, j) ? JSON.stringify(j) : JSON.stringify(got)), exp, '保存後');
  }
  // 移動先は、対象が無かったとき（R-07）と比べる。ページの名前と、開いた URL の ? から後ろを除く
  const del = async (c) => { const e = 'del' + c[1].slice(2), r = await submit(P, `/${e}.html${c[2].includes('←') ? '?' + ticks(c[2])[1] : ''}`, '', c[2].startsWith('管理') ? ck : {}); return { to: (r.h.location || '').replace(e, 'del').replace(uri('?' + ticks(c[2])[1]), ''), got: `${r.s} ${(await records(d, e)).map((x) => x.id).join(' ')}` }; };
  const none = (await del(rows.find((c) => c[1] === 'R-07'))).to; for (const c of table('R')) if (picked(c[1])) { const x = await del(c); ok(c[1], x.got + (x.to === none ? '' : ` 移動先 ${x.to}`), ticks(c[3])[0]); }
  await item('J-01', async () => { write(d, 'new.html', html('<form method="POST" action="/_sys/data/r.json"><input name="name">' + pw('password', ' required') + '</form>')); const must = async (p) => yn(dom((await get(P, p, ck)).b).querySelector('[name=password]').hasAttribute('required')), r = await submit(P, '/new.html', 'name=N', ck); return `更新 ${await must('/r.html?id=U-21')}、登録 ${await must('/new.html')}、${/error=/.test(r.h.location) ? '拒否' : '保存'}`; });
  await item('J-02', async () => { const x = dom((await get(P, '/w.html?password=URL1&token=URL2&outer=URL3&name=URL4&hid=URL5', ck)).b); return ['password', 'token', 'outer', 'name', 'hid'].map((k) => x.querySelector(`[name=${k}]`).value || '空').join(' '); });
  await item('J-03', async () => (await local(d, 'w.html', 'password=URL1&name=URL4', ['[name=password]', '[name=name]'])).map((v) => v || '空').join(' ')); await item('J-04', async () => (await local(d, 'w.html', 'id=U-30', ['#o'])).join());
}

// ---- 回数の制限（L）。項目ごとに接続元を分ける
async function limit(T) {
  const d = site(T + '/site'), one = src('a', 'a?email={?e}&password={?p}'), body = '<p id="o">{a._total}</p>'; write(d, 'l1.html', html(body, one));
  write(d, 'l2.html', html(body, one.replace('>', ' data-t-required>') + one.replace('"a"', '"b"'))); write(d, '404.html', html('E404', one)); for (let i = 0; i < 12; i++) write(d, `x${10 + i}.html`, html(body, src('a', 'a?email=a@x&password=no'))); write(d, 'z.html', html(body, src('a', 'a?email=a@x&password=zeta')));
  const P = await boot({ root: d }), miss = async (ip, k, f) => { for (let i = 0; i < k; i++) await get(P, `/${f || 'l1'}.html?e=a@x&p=no${i}`, { ip }); };
  const right = async (ip, f = 'l1') => { const r = await get(P, `/${f}.html?e=a@x&p=zeta`, { ip }); return r.s === 200 ? shown(r.b) : r.s; };
  const twice = async (ip, a, b, f) => { await miss(ip, a, f); const x = await right(ip, f); await miss(ip, b, f); return `${x} → ${await right(ip, f)}`; }; // a 回間違い → 正しい値 → b 回間違い → 正しい値
  await item('L-01', () => twice('10.9.0.1', 9, 1)); await item('L-02', async () => `${await twice('10.9.0.2', 10, 0)}、別の接続元 ${await right('10.9.0.3')}`); await item('L-03', () => twice('10.9.0.4', 5, 5));
  await item('L-04', () => twice('10.9.0.5', 9, 1, 'l2'));
  await item('L-05', async () => { await miss('10.9.0.7', 10); return (await login(P, { ip: '10.9.0.7' })).Cookie ? 'ログインできる' : 'ログインできない'; });
  await item('L-06', async () => { await miss('10.9.0.8', 10); const left = async (ip) => { await submit(P, '/del01.html', '', { ip }); return (await records(d, 'del01')).length; }; return `${await left('10.9.0.8')} → ${await left('10.9.0.9')}`; });
  await item('L-09', async () => { for (let i = 0; i < 12; i++) await get(P, `/l1.html?e=nai@x&p=no${i}`, { ip: '10.9.0.11' }); return String(await right('10.9.0.11')); });
  await item('L-10', () => { const l = P.log.split('\n').filter((x) => x.includes('SSR Fetch')); return `行 ${yn(l.length)}、値 ${yn(l.some((x) => /zeta|no\d|a@x/.test(x)))}`; });
  await item('L-07', async () => { await miss('10.9.0.10', 10); const a = await right('10.9.0.10'); await P.shift(16 * 60000); return `${a} → ${await right('10.9.0.10')}`; });
  await item('L-08', async () => { cli(d, T + '/out'); return shown(fs.readFileSync(T + '/out/z.html', 'utf8')); });
}

// ---- メール・Webhook・入力エラー・確認画面（N）
async function notify(T) {
  const d = T + '/site', f = (e, at) => `<form id="f${e}" method="POST" action="/_sys/data/${e}.json" data-t-access="public" ${at}><input name="name" required>${pw('password') + pw('user[pw]') + pw('pw_{i}')}<input name="user.nick"></form>${pw('outer', ` form="f${e}"`)}`;
  write(d, 'in.html', html(f('t', 'data-t-notify'))); write(d, 'in2.html', html(f('c', 'data-t-confirm="conf.html" data-t-redirect="done.html"'))); write(d, 'done.html', html('done'));
  write(d, 'conf.html', html('<p id="o">{_sys.form.name}[{_sys.form.password}][{_sys.form.outer}][{_sys.form.user.pw}]</p>'));
  write(d, '_sys/settings.json', JSON.stringify({ version: 1, mailService: 'other', smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecurity: 'ssl', smtpUser: 's@example.test', notifyTo: 'o@example.test', webhookUrl: 'https://hooks.example.test/x' })); write(d, '_sys/secrets.json', '{"version":1,"smtpPassword":"x"}');
  const P = await boot({ root: d }), v = 'password=SEC-1&outer=SEC-2&user[pw]=SEC-3&pw_1=SEC-4&user.nick=愛称', part = (k) => P.log.split('\n').filter((l) => l.startsWith(k)).map((l) => l.slice(5)), tell = (x) => `${x.length} 通、名前 ${yn(/佐藤/.test(x))}、愛称 ${yn(/愛称/.test(x))}、パスワード ${(String(x).match(/SEC-\d/g) || []).join(' ') || 'なし'}`;
  const next = async (r) => (await get(P, r.h.location.replace(P.url, ''), { Cookie: r.cookie })).b; await submit(P, '/in.html', 'name=佐藤&' + v); for (let i = 0; i < 100 && !(part('MAIL').length && part('HOOK').length); i++) await sleep(100);
  await item('N-01', () => tell(part('MAIL'))); await item('N-02', () => tell(part('HOOK')));
  await item('N-03', async () => (await records(d, 't')).map((r) => ['password', 'outer'].map((k) => r[k]).join(' ')).join());
  await item('N-04', async () => { const r = await submit(P, '/in.html', 'name=&' + v), b = await next(r); return `愛称 ${yn(/value="愛称"/.test(b))}、パスワード ${(b.match(/SEC-\d/g) || []).join(' ') || 'なし'}`; });
  await item('N-05', async () => { const r = await submit(P, '/in2.html', 'name=佐藤&' + v); return shown(await next(r)); });
}

// ---- フォームを読み取れないとき（E）と、$ を含むデータ（D）
async function error(T) {
  const d = T + '/site', lock = T + '/lock', env = { T_LOCK: lock }; write(d, 'locked.html', html('<form method="POST" action="/_sys/data/q.json">' + pw('password') + '</form>')); for (const f of ['.lockdir', '_parts/lockdir']) write(d, f + '/a.html', html('x')); write(d, '_sys/data/q.json', '[{"id":"1","name":"佐藤","password":"SEC-1"}]');
  const body = '<p id="o">[{q.0.name}][{q.0.password}]</p>'; write(d, 'p.html', html(body, src('q', 'q'))); write(d, 'must.html', html(body, src('q', 'q').replace('>', ' data-t-required>'))); write(d, 'other.html', html('<p id="o">x</p>')); 
  let P = await boot({ root: d }, E, env); const ck = await login(P), p = async (f) => { const r = await get(P, `/${f}.html`, ck); return r.s === 200 ? shown(r.b) : String(r.s); }, put = (b) => req(P, 'PUT', '/_sys/data/q.json?id=1', { 'Content-Type': 'application/json', Origin: P.url, Accept: 'application/json', ...ck, body: JSON.stringify(b) });
  const build = (out) => cli(d, T + out, env, ['-r', __filename]); await item('E-01', async () => `${await p('p')} ${await p('other')}、警告 ${yn(/WARN.*lockdir/i.test(P.log))}`); await item('E-02', () => `終了コード ${build('/out0').code}、p.html ${yn(has(T, 'out0/p.html'))}`);
  fs.rmSync(d + '/.lockdir', { recursive: true }); fs.rmSync(d + '/_parts', { recursive: true }); write(lock, '', ''); await P.stop(); P = await boot({ root: d }, E, env);
  await item('E-03', async () => `${await p('p')} ${await p('must')} ${await p('other')}`);
  await item('E-04', async () => { const r = await put({ password: '' }); return `${r.s} ${(await records(d, 'q'))[0].password}`; });
  await item('E-05', () => { write(T + '/out', 'old.txt', 'x'); const c = build('/out'); return `終了コード ${c.code}、${fs.readdirSync(T + '/out').join(' ')}`; });
  fs.rmSync(lock); await item('E-06', async () => `${await p('p')} ${await p('must')}`);
  const e = T + '/dollar', S = "A$'B$`C$&D$$E$1F"; write(e, '_sys/data/d.json', JSON.stringify([{ id: '1', t: S }])); const b = '<p id="o">{d.0.t}</p><i>終</i>'; write(e, 'a.html', html(b, src('d', 'd'))); write(e, 'b.html', html(b, src('d', 'd') + '<meta name="description" content="{?q}">')); write(e, 'c.html', src('d', 'd') + b);
  const Q = await boot({ root: e }), look = (h) => { const x = dom(h), st = x.querySelectorAll('#__bracify_state__'); let t; try { t = JSON.parse(st[0].textContent).data.d[0].t; } catch (err) { t = 'JSON が壊れている'; } return st.length === 1 && t === S && x.querySelector('#o').textContent === S && x.body.textContent.replace(/\s/g, '') === S + '終' ? 'そのまま' : `${st.length} 個 ${t} ${x.body.textContent.slice(0, 80)}`; };
  await item('D-01', async () => look((await get(Q, '/a.html')).b)); await item('D-02', async () => { const h = (await get(Q, '/b.html?q=' + encodeURIComponent('x</head>y'))).b; return look(h) + ' ' + dom(h).querySelector('[name=description]').content; }); await item('D-03', async () => look((await get(Q, '/c.html')).b));
}

// ---- 互換性（B）: 変更前の版と、examples の同じページを比べる
async function compat(T) {
  const walk = (d, r = '') => fs.readdirSync(path.join(d, r), { withFileTypes: true }).flatMap((e) => (e.name[0] === '_' ? [] : e.isDirectory() ? walk(d, r + e.name + '/') : [r + e.name])).sort();
  const norm = (h) => { h = h.replace(/(name="data-t-ts"[^>]*value=")[^"]*/g, '$1').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T'); const x = dom(h), s = x.querySelector('#__bracify_state__'), j = s && JSON.stringify(JSON.parse(s.textContent)); s?.remove(); return x.documentElement.outerHTML.replace(/\s+/g, ' ') + j; };
  const v = await Promise.all([BASE, E].map(async (e, i) => {
    const d = `${T}/v${i}`; fs.cpSync(e + '/examples/bracify-books', d, { recursive: true }); fs.rmSync(d + '/bracify.js');
    const [P, D] = await Promise.all([{ root: d }, { root: d, dev: 1 }].map((o) => boot(o, e))); spawnSync('node', [e + '/cli/index.js', d, d + '-out']); return { d, P, D, ck: await login(P), out: walk(d + '-out').filter((f) => f !== 'bracify.js') };
  }));
  await item('B-01', async () => {
    const diff = []; let k = 0; for (const f of walk(v[0].d).filter((x) => /html$/.test(x))) for (const q of ['', '?id=1', '?q=a&status=published&sort=title&order=desc']) for (const [s, a] of [['P', 0], ['P', 1], ['D', 0]]) { const [x, y] = await Promise.all(v.map((o) => get(o[s], `/${f}${q}`, a ? o.ck : {}))); k++; const w = !a && s === 'P' && /-(edit|new)\.html$/.test(f) ? 303 : 200; if (x.s !== w || y.s !== w || norm(x.b) !== norm(y.b)) diff.push(s + a + f + q); }
    return k ? `違い ${diff.length} ${diff}`.trim() : 'ページなし';
  });
  await item('B-02', () => { const read = (o, f) => { try { const t = fs.readFileSync(`${o.d}-out/${f}`, 'utf8'); return /html$/.test(f) ? norm(t) : t; } catch { return null; } }, bad = v[0].out.concat(v[1].out).filter((f) => read(v[0], f) !== read(v[1], f)); return v[0].out.length ? `違い ${bad.length} ${bad}`.trim() : 'ファイルなし'; });
}

// ---- 一覧のパスワード（A）。「1.A=pa」は、id が 1、名前が A、パスワードが pa の行。書かない欄は、送るときは空
const rowsOf = (s) => (s === 'なし' ? [] : s.split(',').map((r) => { const [, id, name, w] = /^(?:(\w*)\.)?([^=]*)(?:=(.*))?$/.exec(r); return { ...(id === undefined ? {} : { id }), name: name === '-' ? '' : name, pw: w || '' }; }));
const listPage = (e, { ids, lang = 'ja', at = '', rows: k = 3, extra = '' } = {}) => html(`<form id="f" data-t-scope="x" method="POST" action="/_sys/data/${e}.json?_method=PUT"${at}><input type="hidden" name="id"><input name="title">${extra}${Array.from({ length: k }, (_, i) => (ids ? `<input name="m.${i}.id">` : '') + `<input name="m.${i}.name">` + pw(`m.${i}.pw`)).join('')}<button>保存</button></form>`, src('x', `${e}?id={?id}&_limit=1`)).replace('lang="ja"', `lang="${lang}"`);
// 開いたページの m の欄を rows に、title を「新」に変えて送る
async function sendRows(s, url, list, o) {
  const page = await get(s, url, o), f = dom(page.b).querySelector('form'), v = inputs(f).filter(([k]) => !/^m\./.test(k) && k !== 'title').concat([['title', '新']], list.flatMap((r, i) => Object.entries(r).flatMap(([k, x]) => [].concat(x).map((y) => [`m.${i}.${k}`, y]))));
  return post(s, new URL(f.getAttribute('action'), s.url).pathname + '?_method=PUT', v, { ...o, Referer: s.url + url });
}
const said = (r) => new URL(r.h.location || '/', 'http://x').searchParams.get('error') || '';
async function lists(T) {
  const d = T + '/site', data = [], cases = table('A').filter((c) => c[1] < 'A-15').flatMap((c) => c[3].split('<br>').map((x, i) => ({ id: c[1], key: `${c[1]}-${i}`, ways: c[2].startsWith('管理') ? ['f'] : /^JSON/.test(x) ? ['j'] : /^フォーム/.test(x) ? ['f'] : ['f', 'j'], admin: c[2].startsWith('管理'), from: ticks(c[2])[0], to: ticks(x)[0], want: x.includes('断る') ? '断る' : ticks(x)[1] })));
  for (const c of cases) for (const w of ['f', 'j']) data.push({ id: c.key + w, title: '旧', m: rowsOf(c.from) }); for (const k of ['ja', 'en', 'step', 'again', 'br', 'gap', 'empty', 'url']) data.push({ id: k, title: '旧', m: rowsOf('A=pa,B=pb') });
  write(d, '_sys/data/l.json', JSON.stringify(data)); write(d, 'l.html', listPage('l')); write(d, 'l-id.html', listPage('l', { ids: 1 })); write(d, 'l-en.html', listPage('l', { lang: 'en' })); for (const f of ['l', 'l-id']) write(d, f + '-admin.html', fs.readFileSync(`${d}/${f}.html`, 'utf8').replace('<head>', '<head>' + META));
  write(d, 'l-dot.html', listPage('l', { rows: 2 })); write(d, 'l-br.html', listPage('l', { rows: 2 }).replace(/name="m\.(\d)\.(\w+)"/g, 'name="m[$1][$2]"')); write(d, '_sys/data/tg.json', '[{"id":"1","title":"旧","m":[{"name":"A","tags":["b"],"pw":"pa"},{"name":"B","tags":["b"],"pw":"pb"}]}]'); write(d, 'tg.html', listPage('tg', { rows: 2 }).replace(/<input name="m\.(\d)\.name">/g, (x, i) => x + ['a', 'b'].map((v) => `<input type="checkbox" name="m.${i}.tags" value="${v}">`).join('')));
  write(d, '_sys/data/ph.json', '[{"id":"1","title":"旧","m":[]}]'); write(d, 'ph.html', listPage('ph', { at: ' enctype="multipart/form-data"', extra: '<input type="file" name="photo">' })); 
  const many = Array.from({ length: 990 }, (_, i) => ({ name: 'n' + i, pw: 'p' + i })); write(d, '_sys/data/big.json', JSON.stringify([{ id: '1', title: '旧', m: many }])); write(d, 'big.html', listPage('big', { rows: 990 }).replace(/<input type="password"[^>]*>/g, '')); write(d, 'big-pw.html', listPage('big'));
  const P = await boot({ root: d }), ck = await login(P), rec = async (id, e = 'l') => { const { id: _i, _created_at, _updated_at, ...r } = (await records(d, e)).find((x) => x.id === id); return r; };
  const json = (id, body) => req(P, 'PUT', '/_sys/data/l.json?id=' + id, { 'Content-Type': 'application/json', Accept: 'application/json', Origin: P.url, ...ck, body: JSON.stringify(body) });
  const show = (r) => `title ${r.title}、` + ((r.m || []).map((x) => (x.id === undefined ? '' : x.id + '.') + (x.name ?? '') + (x.pw ? '=' + x.pw : '')).join(',') || 'なし');
  for (const c of cases) if (picked(c.id)) for (const w of c.ways) {
    const id = c.key + w, list = rowsOf(c.to), r = w === 'j' ? await json(id, { title: '新', m: list }) : await sendRows(P, `/l${/\./.test(c.from + c.to) && /\./.test(c.to) ? '-id' : ''}${c.admin ? '-admin' : ''}.html?id=${id}`, list, ck), no = r.s >= 400 || !!said(r), got = await rec(id), want = c.want === '断る' ? { title: '旧', m: rowsOf(c.from) } : { title: '新', m: rowsOf(c.want) };
    ok(c.id, (no ? '断る ' : '保存 ') + (eq(got.m || [], want.m) ? show({ ...want, title: got.title }) : show(got)), (c.want === '断る' ? '断る ' : '保存 ') + show(want), `${w === 'j' ? 'JSON' : 'フォーム'} ${c.from} → ${c.to}`);
  }
  await item('A-20', async () => said(await sendRows(P, '/l.html?id=ja', rowsOf('X,A'), ck))); await item('A-21', async () => said(await sendRows(P, '/l-en.html?id=en', rowsOf('X,A'), ck)));
  await item('A-22', async () => { const r = await json('ja', { title: '新', m: rowsOf('X,A') }); return `${r.s} ${Object.keys(JSON.parse(r.b))} ${JSON.parse(r.b).error === ticks(rows.find((c) => c[1] === 'A-20')[3])[0] ? '同じ文' : r.b}`; });
  const step = async (id, list) => (said(await sendRows(P, '/l.html?id=' + id, rowsOf(list), ck)) ? '断る' : '保存');
  await item('A-23', async () => `${await step('step', 'X,A')} → ${await step('step', 'B,A')} → ${await step('step', 'X,A')}、${show(await rec('step'))}`);
  await item('A-24', async () => `${await step('again', 'X,A')} → ${await step('again', 'X=new,A')}、${show(await rec('again'))}`);
  await item('A-15', async () => `${await step('empty', 'A,-')} → ${await step('empty', 'A,N')} → ${await step('empty', 'A,N=new')}、${show(await rec('empty'))}`);
  await item('A-16', async () => { const a = await sendRows(P, '/l.html?id=url', rowsOf('X,A'), ck), to = a.h.location, b = await sendRows(P, to, rowsOf('B,A'), ck); return `${said(a) ? '断る' : '保存'} error ${/error=/.test(to) ? 'あり' : 'なし'} → ${said(b) ? '断る' : '保存'} ${b.h.location}`; });
  await item('A-27', async () => { const r = await sendRows(P, '/big-pw.html?id=1', many.slice(0, 500), ck); return `${r.s} ${(await rec('1', 'big')).title}`; });
  const plain = async (url, e, id, change) => { const f = dom((await get(P, url, ck)).b).querySelector('form'); return `${said(await post(P, `/_sys/data/${e}.json?_method=PUT`, change(sent(f)).map(([k, x]) => [k, k === 'title' ? '新' : x]), { ...ck, Referer: P.url + url })) ? '断る' : '保存'} ${show(await rec(id, e))}`; }, same = (v) => v;
  await item('A-28', async () => `${await plain('/l-br.html?id=br', 'l', 'br', same)} → ${await plain('/l-dot.html?id=br', 'l', 'br', same)}`);
  await item('A-29', () => plain('/tg.html?id=1', 'tg', '1', same));
  await item('A-30', () => plain('/l.html?id=gap', 'l', 'gap', (v) => v.filter(([k]) => !/^m\.[02]/.test(k))));
  await item('A-25', async () => { // 添付ファイルのあるレコード
    const send = async (list, text) => { const g = await get(P, '/ph.html?id=1', ck), b = new FormData(); for (const [k, x] of inputs(dom(g.b).querySelector('form'))) if (!/^m\./.test(k) && k !== 'title' && k !== 'photo') b.append(k, x); b.append('title', '新' + text); rowsOf(list).forEach((r, i) => { for (const k in r) b.append(`m.${i}.${k}`, r[k]); }); b.append('photo', new Blob([text], { type: 'text/plain' }), text + '.txt'); const r = await fetch(P.url + '/_sys/data/ph.json?_method=PUT', { method: 'POST', redirect: 'manual', headers: { ...ck, Origin: P.url, Referer: P.url + '/ph.html?id=1', 'X-Forwarded-For': nextIp() }, body: b }); return /error=/.test(r.headers.get('location')) || r.status >= 400 ? '断る' : '保存'; };
    const tree = (x) => fs.readdirSync(x, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(x + '/' + e.name) : [e.name])).filter((f) => !/^data\.db/.test(f)).join(), a = await send('A=pa,B=pb', 'x1'), r1 = await rec('1', 'ph'), f1 = tree(d + '/_sys'), b = await send('X,A', 'x2'), r2 = await rec('1', 'ph'), body = r2.photo && (await get(P, r2.photo.url, ck)).b; let f2 = ''; for (let i = 0; i < 50 && (f2 = tree(d + '/_sys')) !== f1; i++) await sleep(100); // 受け取り中の一時ファイルは、応答のすぐ後に消える
    return `${a} → ${b}、レコード ${JSON.stringify(r1) === JSON.stringify(r2) && r1.title === '新x1' ? '同じ' : '違う'}、ファイル ${f1 === f2 && body === 'x1' ? '同じ' : '違う'}`; });
  await item('A-26', async () => { const t0 = Date.now(), r = await sendRows(P, '/big.html?id=1', many.map((x, i) => ({ name: i === 500 ? '変' : x.name })), ck), s = (Date.now() - t0) / 1000, got = await rec('1', 'big'); return `${said(r) || r.s >= 400 ? '断る' : '保存'} ${got.title}、${got.m.filter((x, i) => x.pw === 'p' + i && x.name === (i === 500 ? '変' : 'n' + i)).length} 行、${s < 20 ? '20 秒以内' : s + ' 秒'}`; });
}

// ---- Chromium で行う、ふつうの保存（O）と、エラーで戻ったとき・「戻る」（H）
async function forms(T) {
  const d = T + '/site', { chromium } = require('playwright'), data = [], O = table('O').filter((c) => picked(c[1])), runs = [['JS なし', 0, 1], ['JS なし', 0, 2], ['JS あり', 1, 1], ['JS あり', 1, 2]];
  for (const c of O) {
    const [ab, other] = c[2].split('別:'), [a, b = ''] = ab.split('外:'), e = c[1].slice(2) + 'o', rep = (s) => (/2 行/.test(c[2]) ? [0, 1].map((i) => s.replaceAll('.N.', `.${i}.`)).join('') : s);
    for (const [, js, k] of runs) data.push({ id: `${c[1]}-${js}${k}`, title: '旧', ...JSON.parse(ticks(c[3])[0]) });
    for (const js of [0, 1]) write(d, `${c[1]}-${js}.html`, html(`<form id="f" data-t-scope="x" method="POST" action="/_sys/data/${c[1].slice(2)}o.json?_method=PUT"><input type="hidden" name="id"><input name="title">${rep(ticks(a)[0] || '')}<button>保存</button></form>${ticks(b)[0] || ''}`, (a.includes('管理') ? META : '') + src('x', c[1].slice(2) + 'o?id={?id}&_limit=1')));
    if (other) write(d, e + '-other.html', html(`<form method="POST" action="/_sys/data/${e}.json">${ticks(other)[0]}</form>`));
    write(d, `_sys/data/${e}.json`, JSON.stringify(data.filter((r) => r.id.startsWith(c[1]))));
  }
  const H = ['A=pa,B=pb'].flatMap(() => table('H').flatMap((c) => [0, 1].map((js) => ({ id: `${c[1]}-${js}`, title: '旧', m: rowsOf('A=pa,B=pb') })))); write(d, '_sys/data/h.json', JSON.stringify(H));
  // title は必須。ブラウザーの確認は止めて、サーバーのエラーで戻す
  const hp = listPage('h', { rows: 2, at: ' novalidate' }).replace('<input name="title">', '<input name="title" required>'); write(d, 'h.html', hp); write(d, 'h-admin.html', hp.replace('<head>', '<head>' + META));
  const P = await boot({ root: d }), br = await chromium.launch(), rec = async (e, id) => { const { id: _i, _created_at, _updated_at, ...r } = (await records(d, e)).find((x) => x.id === id); return r; }, [n0, v0] = (await login(P)).Cookie.split('; ')[0].split(/=(.*)/s);
  const open = async (js) => { const x = await br.newContext({ javaScriptEnabled: !!js, extraHTTPHeaders: { 'X-Forwarded-For': nextIp() } }); x.setDefaultTimeout(10000); await x.addCookies([{ name: n0, value: v0, url: P.url }]); return x.newPage(); };
  const press = async (p) => { await Promise.all([p.waitForEvent('framenavigated'), p.locator('form button').first().click()]); await p.waitForLoadState('load'); };
  // 数値・真偽・改行の書き方の違いは同じとみなす
  const loose = (v) => (Array.isArray(v) ? v.map(loose) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== false && x !== '' && x !== null).map(([k, x]) => [k, loose(x)])) : v === 'on' ? 'true' : String(v).replace(/\r\n/g, '\n'));
  const text = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
  await Promise.all([0, 1].flatMap((js) => [0, 1].map(async (lane) => {
    const p = await open(js);
    for (const [what, j, k] of runs) if (j === js) for (const c of O) if (O.indexOf(c) % 2 === lane) {
      const t4 = ticks(c[4]); let e = '';
      try { await p.goto(`${P.url}/${c[1]}-${js}.html?id=${c[1]}-${js}${k}`); await p.fill('[name=title]', '新');
        for (const [n, x] of c[4].includes('→') ? t4[0].split('&').map((y) => y.split('=')) : []) await (x === '外す' ? p.uncheck(`[name="${n}"]`) : p.fill(`[name="${n}"]`, x)); await press(p); } catch (x) { e = '例外 ' + x.message.slice(0, 80) + ' '; }
      ok(c[1], e + text(loose(await rec(c[1].slice(2) + 'o', `${c[1]}-${js}${k}`))), text(loose({ title: '新', ...JSON.parse(ticks(c[3])[0]), ...JSON.parse(t4.at(-1)) })), `${what} ${k} 回目`);
    }
    const names = (p) => p.$$eval('[name^="m."]', (l) => l.map((e) => (e.value || '空') + (e.disabled ? '（使えない）' : '')).join(' ')), fill = async (p, o) => { for (const k in o) await p.fill(`[name="${k}"]`, o[k]); };
    for (const c of table('H')) if (picked(c[1]) && +c[1].slice(2) % 2 === lane) { // 列: 開くページ・変える欄・戻り方 → 見える欄・保存後
      const id = `${c[1]}-${js}`, q = await open(js), go = c[2].includes('管理') ? 'h-admin' : 'h', back = c[4].includes('戻る'), gone = c[3].includes('行 1 を消す'); let got;
      try {
        await q.goto(`${P.url}/${go}.html?id=${id}`); await fill(q, Object.fromEntries((ticks(c[3])[0] || '').split('&').filter(Boolean).map((x) => x.split('=')))); if (gone) await q.$$eval('[name^="m.1."]', (l) => l.forEach((e) => e.remove()));
        await q.fill('[name=title]', ''); await press(q); if (back) { await q.goBack(); await q.waitForLoadState('load'); }
        const seen = await names(q); await q.fill('[name=title]', '新'); await press(q); const r = await rec('h', id); got = `${back ? '' : seen + '、'}${r.title} ${r.m.map((x) => x.name + '=' + (x.pw || '')).join(',')}`;
      } catch (e) { got = '例外 ' + e.message.slice(0, 200); }
      const w = ticks(c[5])[0].split(' または '); ok(c[1], w.includes(got) ? w[0] : got, w[0], js ? 'JS あり' : 'JS なし'); await q.context().close();
    }
  }))); await br.close();
}

// ---- Studio の Edit・Create と、データのファイル（P）
async function editor(T) {
  const d = T + '/p', F = table('P').filter((c) => /書(く|かない)/.test(c[3])), ent = (c) => 'e' + c[1].slice(2);
  F.forEach((c) => { const e = ent(c), act = `method="POST" action="/_sys/data/${e}.json"`; write(d, `_sys/data/${e}.json`, '[{"id":"1","title":"旧"}]'); for (const [f, h] of ticks(c[2]).map((x) => x.split(/: (.*)/s))) write(d, f.replace('N', e), html(h.replaceAll('ACT', act).replaceAll('N', e))); write(d, e + '-title.html', html(`<form ${act}><input name="title"></form>`)); });
  write(d, 'ed.html', html(`<form method="POST" action="/_sys/data/ed.json"><input name="title"><input name="m.0.name">${pw('m.0.pw')}<input name="user.nick"><select multiple name="tags"><option>a</option><option>b</option></select><input type="checkbox" name="kinds" value="c"><input type="checkbox" name="kinds" value="d"></form>`)); const old = { title: '旧', m: [{ name: 'A', pw: 'pa', memo: 'x' }, { name: 'B', pw: 'pb' }], user: { nick: 'n', pw: 'k' }, tags: ['a', 'b'], kinds: ['c', 'd'], extra: 'e' }; write(d, '_sys/data/ed.json', JSON.stringify([{ id: '1', ...old }]));
  write(d, 'long.html', html(`<form method="POST" action="/_sys/data/long.json"><input name="title"><textarea name="body"></textarea><input name="m.0.name">${pw('m.0.pw')}</form>`)); const text = '一\n\n二\n三'; write(d, '_sys/data/long.json', JSON.stringify([{ id: '1', title: '旧', body: text, m: rowsOf('A=pa,B=pb') }]));
  const u = T + '/u', lock = T + '/lock'; write(u, 'a.html', html('<form method="POST" action="/_sys/data/a.json"><input name="title"></form>')); write(u, 'locked.html', html('x')); write(u, '_sys/data/a.json', '[{"id":"1","title":"旧"}]'); write(lock, '', '');
  const S = await boot({ root: studioDir(T + '/studio'), studio: 1 }, E, { T_LOCK: lock }); await addProject(S, 'p', d); await addProject(S, 'u', u);
  const screen = async (p, e) => dom((await get(S, `/data/entity.html?project=${p}&entity=${e}`)).b), form = (x, a) => [...x.querySelectorAll('form')].find((f) => f.getAttribute('action').includes('/_sys/studio/records' + a));
  const send = (f, change) => { const v = sent(f).filter(([k]) => !(k in change)).concat(Object.entries(change)); return post(S, f.getAttribute('action'), v, { Referer: S.url + '/data/entity.html' }); };
  const edit = async (p, e) => { await send(form(await screen(p, e), '/update'), { title: '新' }); return screen(p, e); }, file = (p, e) => JSON.parse(fs.readFileSync(`${p}/_sys/data/${e}.json`))[0].title, button = (x) => [...x.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Save to the file'), save = async (p, e) => said(await post(S, `/_sys/studio/records/sync?project=${p}&entity=${e}`, { use: 'data', 'data-t-redirect': '/data/entity.html' }));
  const words = (x) => x.body.textContent.replace(/\s+/g, ' ');
  for (const c of F) if (picked(c[1])) { const e = ent(c), x = await edit('p', e), rec = (await records(d, e))[0], b = button(x); if (c[3].includes('かない')) await save('p', e); ok(c[1], `データ ${rec.title}、ファイル ${file(d, e)}、ボタン ${yn(b)}`, c[3].includes('かない') ? 'データ 新、ファイル 旧、ボタン なし' : 'データ 新、ファイル 新、ボタン なし', ticks(c[2])[0]); }
  const own = async (i) => { const l = await records(d, 'ed'); const { id: _i, _created_at, _updated_at, ...r } = i ? l.find((x) => x.id === '1') : l.find((x) => x.id !== '1') || {}; return r; };
  await item('P-20', async () => { const f = form(await screen('p', 'ed'), '/update'); await send(f, { title: '新', 'm.0.name': 'C', 'user.nick': 'n2' }); const r = await own(1), want = structuredClone(old); want.title = '新'; want.m[0].name = 'C'; want.user.nick = 'n2'; return eq(r, want) ? '新、C、n2、ほかは同じ' : JSON.stringify(r); });
  // 「Edit」と「Create」に、項目 k の欄があるか。欄が無くても値を送り、保存された title と k を見る
  const whole = async (k, bad) => { const x = await screen('p', 'ed'), a = form(x, '/update'), b = form(x, '?'), had = (await records(d, 'ed')).map((r) => r.id); await send(a, { title: '直', [k]: bad }); await send(b, { title: '作', [k]: bad }); const l = await records(d, 'ed'), r = l.find((r) => r.id === '1'), c = l.find((r) => !had.includes(r.id)) || {}; return `Edit 欄 ${yn(a.querySelector(`[name=${k}]`))}、${r.title}、${JSON.stringify(r[k])}、Create 欄 ${yn(b.querySelector(`[name=${k}]`))}、${c.title || '保存されない'}、${JSON.stringify(c[k]) || 'なし'}`; };
  await item('P-21', () => whole('kinds', 'c')); await item('P-22', () => whole('tags', 'a'));
  await item('P-26', async () => { await edit('p', 'long'); const r = (await records(d, 'long'))[0]; return `${r.title}、文章 ${r.body === text ? '同じ' : JSON.stringify(r.body)}、${r.m.map((x) => x.name + '=' + x.pw)}`; });
  await item('P-23', async () => { const x = await screen('p', 'ed'), t = words(x), m = await save('p', 'ed'); return `画面 ${yn(/because this entity has a password field/.test(t))}、消える案内 ${yn(/Passwords that are not in the file are removed from the data too/.test(t))}、断る文 ${yn(/has a password field, so it is never written/.test(m))}`; });
  await item('P-24', async () => { const x = await edit('u', 'a'), re = /because a page of the project could not be read.*Close other programs that have the files of the project open/, m = await save('u', 'a'); return `データ ${(await records(u, 'a'))[0].title}、ファイル ${file(u, 'a')}、ボタン ${yn(button(x))}、画面 ${yn(re.test(words(x)))}、断る文 ${yn(re.test(m))}`; });
  await item('P-25', async () => { fs.rmSync(lock); const x = await screen('u', 'a'), b = button(x), m = await save('u', 'a'); return `ボタン ${yn(b)}、ファイル ${file(u, 'a')}${m && ' ' + m}`; });
}

// ---- CHANGELOG の「する必要があること」1〜6（X）
async function changelog(T) {
  const d = T + '/site', out = T + '/out', dots = () => fs.readdirSync(out).filter((f) => f[0] === '.').sort().join(' ') || 'なし', body = '<p id="o">[{s.0.name}][{s.0.password}]</p>', page = (e, h = '') => html(body.replaceAll('s.0', e + '.0'), h + src(e, e)), one = '[{"id":"1","name":"佐藤","email":"a@x","password":"SEC-1"}]';
  for (const f of ['.env', '.git/HEAD', '.htaccess']) write(d, f, 'x'); for (const e of ['s', 'nt']) { write(d, `_sys/data/${e}.json`, one); write(d, e + '-form.html', html(`<form method="POST" action="/_sys/data/${e}.json"${e === 'nt' ? ' data-t-notify' : ''}>${pw('password')}</form>`)); write(d, e + '.html', page(e)); write(d, e + '-m.html', page(e, META)); }
  write(d, 'lay.html', html(body)); write(d, '_parts/lay.html', `<!DOCTYPE html><html><head>${META}</head><body><div data-t-content="c"></div></body></html>`); write(d, 'lay.html', `<!DOCTYPE html><html><head>${src('s', 's')}</head><body data-t-include="_parts/lay.html"><div data-t-content="c">${body}</div></body></html>`);
  write(d, 'cond.html', html('<p id="o">{s._total}</p>', src('s', 's?email={?e}&password={?p}'))); write(d, '_sys/data/l.json', JSON.stringify([{ id: '1', title: '旧', m: rowsOf('A=pa,B=pb') }])); write(d, 'l.html', listPage('l', { ids: 1 }));
  spawnSync('node', [BASE + '/cli/index.js', d, out]); const before = dots(), leak = /SEC-1/.test(fs.readFileSync(out + '/s.html', 'utf8'));
  await item('X-01', () => { for (const f of ['.env', '.git']) fs.rmSync(`${out}/${f}`, { recursive: true, force: true }); const c = cli(d, out); return `${before} → ${dots()}、終了コード ${c.code}`; });
  await item('X-02', () => `${yn(leak)} → ${shown(fs.readFileSync(out + '/s.html', 'utf8'))}`);
  const S = await boot({ root: d, dev: 1 }), P = await boot({ root: d }), ck = await login(P), at = async (f) => shown((await get(S, `/${f}.html`)).b);
  await item('X-03', async () => `${await at('s')} → ${await at('s-m')}、レイアウト ${await at('lay')}、通知 ${await at('nt-m')}`);
  await item('X-04', async () => { const t = async (p) => shown((await get(P, `/cond.html?e=a@x&p=${p}`, { ip: '10.9.1.1' })).b); const a = [await t('SEC-1'), await t('no')]; for (let i = 0; i < 9; i++) await t('no' + i); return `正 ${a[0].replace(/（.*/, '')}、間違い ${a[1]}、10 回のあと ${(await t('SEC-1')).replace(/（.*/, '')}`; });
  const row = async () => (await records(d, 'l'))[0], list = (r) => `${r.title} ${r.m.map((x) => `${x.id}.${x.name}${x.pw ? '=' + x.pw : ''}`).join()}`;
  await item('X-05', async () => { await submit(P, '/l.html?id=1', 'm.0.id=1&m.1.id=2&-m.2.id&-m.2.name&-m.2.pw', ck); const a = list(await row()); await sendRows(P, '/l.html?id=1', rowsOf('2.X,3.N=pn,1.Y'), ck); return `${a} → ${list(await row())}`; });
  await item('X-06', async () => { const o2 = T + '/o2', s = studioDir(T + '/studio'), Q = await boot({ root: s, studio: 1 }); fs.mkdirSync(o2); await addProject(Q, 'p', d); const ex = () => post(Q, '/_sys/studio/export?project=p', { dir: o2 }); await ex(); const a = has(o2, '.htaccess'); write(o2, '.htaccess', 'mine'); await ex(); write(out, '.htaccess', 'mine'); cli(d, out); return `${yn(a)} → Studio ${has(o2, '.htaccess') && fs.readFileSync(o2 + '/.htaccess', 'utf8')}、CLI ${fs.readFileSync(out + '/.htaccess', 'utf8')}、s.html ${yn(has(o2, 's.html'))}`; });
}

async function keep(T) { const d = site(T + '/site'), p = T + '/p'; for (const f of ['.env', '.git/HEAD', '.htaccess']) write(p, f, 'x'); write(p, 'index.html', html('x')); const S = await boot({ root: studioDir(T + '/studio'), studio: 1 }); await addProject(S, 'p', p); say('本番 ' + (await boot({ root: d })).url, '開発 ' + (await boot({ root: d, dev: 1 })).url, 'Studio ' + S.url, d); await new Promise(() => { }); }

// 確かめる回数。表の行を足したら、ここも直す
const COUNT = { files: 140, pages: 406, 'pages K-': 52, route: 166, studio: 4, update: 59, limit: 10, notify: 5, error: 9, compat: 2, lists: 96, forms: 100, editor: 21, changelog: 6 };
(async () => {
  if (MODE === 'serve') return serve(JSON.parse(only[0]));
  const T = path.join(W, `${MODE}-${process.pid}`); fs.mkdirSync(T, { recursive: true });
  try { await { files, pages, route: (t) => pages(t, 1), studio, update, limit, notify, error, compat, lists, forms, editor, changelog, keep }[MODE](T); } catch (e) { ng++; say('ERR 途中で止まった: ' + e.stack); }
  const want = COUNT[[MODE, ...only].join(' ')]; if (want !== undefined && n !== want) { ng++; say(`NG 回数\n   実際 ${n}\n   期待 ${want}`); }
  say(`${MODE}: ${n - ng} / ${n} ${ng || !n ? 'NG' : 'OK'}`); process.exit(ng || !n ? 1 : 0);
})();
```

## 3. 「.」で始まる名前と `mock-data.json`

### 3.1 配信・書き出し・SSH 公開（`files`）

404 は、本文（`404.html`）も、`Date` のほかのヘッダーもすべて、存在しないファイルと同じであること。`/pub` は `.hid` へのリンク。「書き出し」は CLI ビルド、「SSH」は Studio からの公開で送る一覧。

| ID | パス | サーバー | 書き出し | SSH | 確かめること |
|---|---|---|---|---|---|
| F-01 | `/.env` `/sub/.env` `/.git/config` `/.nojekyll` | `404` | `なし` | `なし` | |
| F-02 | `/.draft.html` `/.hidden/p.html` `/sub/%2e%2e/.draft2.html` `/%2ehidden/q.html` | `404` | `なし` | `なし` | `.html` も同じ。書き方を変えても同じ |
| F-03 | `/.well-known/security.txt` `/.well-known/a.html` `/.well-known/d/x.json` | `200` | `あり` | `あり` | 直下の `.well-known` だけは公開する |
| F-04 | `/.well-known/.x` `/.well-known/_x` `/.well-known/d/.x/y` `/sub/.well-known/x` `/.Well-Known/x` | `404` | `なし` | `なし` | 例外は、直下の、小文字の名前だけ |
| F-05 | `/mock-data.json` | `404` | `なし` | `あり` | 送るが、サーバーは返さない |
| F-06 | `/sub/mock-data.json` `/a.b/c.txt` `/x..y.txt` | `200` | `あり` | `あり` | ふつうのファイル |
| F-07 | `/pub/s.html` | `404` | `なし` | `なし` | 実際の場所で判定する |

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| G-01 | `.git/HEAD` だけがある出力フォルダへ CLI ビルドを行い、終了コード、警告、出力フォルダの `.git` を見る | `終了コード 0、.hidden/ 1 行、.draft.html 1 行、.git/ 2 行、.git HEAD` | 警告はフォルダごとに 1 行。出力フォルダに同じ名前があれば、もう 1 行。前からあるものは消さず、足さない |
| G-02 | `.form.html` にだけ「誰でも送れるフォーム」があるデータへ、未ログインで送る | `401` | 「.」のページのフォームは書き込みを許可しない |
| G-03 | 本番で `/.hidden/` `/.hidden` `/.well-known/` `/pub/` `/Mock-Data.json` を開く（`.well-known` のほかのフォルダには `index.html` がある） | `404 404 404 404 404` | フォルダの URL、大文字の違う名前 |

### 3.2 `data-t-include`（`files`）

`{p}` は、URL の値とデータの値の両方で行う。サーバー・CLI ビルド（データの値だけ）・ローカルモードで同じ結果になる。「読まない」は、元の内容が残ること。

| ID | パス ← `p` の値 | 期待結果 | 確かめること |
|---|---|---|---|
| I-01 | `{p}` ← `.env` | `読まない` | `{ }` で決まる「.」の名前 |
| I-02 | `{p}` ← `./.env` | `読まない` | |
| I-03 | `{p}` ← `a/.env` | `読まない` | 途中の段 |
| I-04 | `{p}` ← `mock-data.json` | `読まない` | |
| I-05 | `{p}` ← `pub/s.html` （サーバーと CLI だけ） | `読まない` | リンクの先で判定する |
| I-06 | `pub/{p}.html` ← `s` | `読む` | 作者が文字で書いたフォルダは使える |
| I-07 | `.parts/{p}.html` ← `a` | `読む` | 作者が文字で書いた「.」のフォルダ |
| I-08 | `.parts/{p}.html` ← `.x` | `読まない` | 文字の部分より後ろの「.」 |
| I-09 | `.parts/{p}.html` ← `b/.x` | `読まない` | |
| I-10 | `.parts/a.html` ← `x` | `読む` | `{ }` の無いパスは今までどおり |
| I-11 | `_parts/{p}.html` ← `ok` | `読む` | ふつうの部品 |

### 3.3 Studio の書き出し（`studio`）

`.env`・`.git`・`.htaccess`・`.nojekyll`・`index.html` のあるプロジェクトを、変更前の版で書き出してから、確かめる版の Studio で開く。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| S-01 | 前回のままのフォルダへ、もう一度書き出す | `.htaccess .nojekyll index.html` | 前回の `.env` と `.git` が消える |
| S-02 | 前回の後で `.git` の中にファイルが増えたフォルダへ書き出す | `.git/HEAD .git/refs/x .htaccess .nojekyll index.html、画面に .git あり` | `.git` は半分だけ消えたりしない |
| S-03 | S-02 をもう一度書き出す → `.git` を自分で消して書き出す | `あり → なし` | 無くなるまで毎回、画面に名前が出る |
| S-04 | 前回の後で `.git/HEAD` を `mine` に書き換えたフォルダへ書き出す | `.git/HEAD .git/refs/x .htaccess .nojekyll index.html、mine、画面に .git あり` | 1 つでも変わっていれば、`.git` は何も消えない |

## 4. ページに渡す値と、条件・並び替え

1 行ごとにページを作り、本番（未ログイン・管理者）、開発モード、CLI ビルド、`mock-data.json` を使う CLI ビルドで開く（`pages`）。`route` は、データを別の SQLite に振り分けて、本番で同じことを確かめる。

| 書き方 | 意味 |
|---|---|
| `` `u?id=1` `` | `href="_sys/data/u.json?id=1"`。続く `` ` ` `` は本文（省くと、`id` と `_total` を `1 2 /2` の形で出す） |
| 管理 | `<meta name="bracify-access" content="admin">` のあるページ。未ログインでは 303、CLI では出力なし |
| 必須 | `data-t-required` を付けたページ。`404` なら、CLI では出力なし |
| DB | `mock-data.json` では省く行（この書き方は、もともとデータベースでだけ使える） |
| ← | ページの URL に付ける値。CLI では、`{?…}` のある行を省く |
| `管:`・`他:` | 管理者としてログイン中と開発モードの結果 ／ 未ログインと CLI の結果。付いていなければ同じ |

パスワードの値が、ページのソース（`a` では、ページの中のデータ）にだけあるときも NG になる。

### 4.1 渡す・渡さない

| ID | ページ | 期待結果 | 確かめること |
|---|---|---|---|
| V-01 | `u?id=1&_limit=1` `[{u.name}][{u.password}]` | `[佐藤][]` | 管理者がログイン中でも、開発モードでも同じ |
| V-02 | `u` `<i data-t-list="u">{u.name}[{u.password}]</i>` | `佐藤[]` | 一覧 |
| V-03 | `u?id=1&_limit=1` `<i data-t-if="u.password">有</i><i data-t-if="!u.password">無</i>` | `無` | `data-t-if` でも空 |
| V-04 | `u?id=1&_limit=1&_fields=name,password` `[{u.name}][{u.password}]` | `[佐藤][]` | `_fields` に書いても渡さない |
| V-06 | `u?id=1&_limit=1` `[{u.user.nick}][{u.user.pw}]` | `[愛称][]` | `user[pw]` は `user.pw` と同じ。その名前のまま保存されたキーも渡さない |
| V-07 | `u?id=1&_limit=1` `[{u.members.0.name}][{u.members.0.pw}][{u.members.1.pw}]` | `[甲][][]` | 一覧の番号は、すべての要素を表す |
| V-08 | `u?id=1&_limit=1` `[{u.pw_1}][{u.pw_2}][{u.pw}][{u.pwx}]` | `[][][公1][公2]` | `pw_{i}`。`GET` のフォームだけの欄（`pwx`）は見分けられない |
| V-09 | `u?id=1&_limit=1` `[{u.rows.0.name}][{u.rows.0.pw}]` | `[丙][]` | `rows.{i}.pw` |
| V-10 | `u?id=1&_limit=1` `[{u.outer}][{u.del}][{u.hash}]` | `[][][]` | フォームの外の欄、削除のフォームの欄、`action` の `#top` |
| V-11 | `u?id=1&_limit=1` `[{u.part}][{u.slot}]` | `[][]` | 「.」の部品（`<form>` の無い、欄だけ）、使われているレイアウトの欄 |
| V-12 | `u?id=1&_limit=1` `[{u.Password}][{u.photo.name}]` | `[大文字][neko.png]` | 大文字が違う項目、通知しないデータのファイル |
| V-13 | `z?id=1&_limit=1` `[{z.id}][{z.title}]<i data-t-if="z._created_at">日時</i>` | `[1][]日時` | `name` 全体が `{ }` の欄 |
| V-14 | 管理 `u?id=1&_limit=1` `[{u.password}][{u.user.pw}]` | `[SEC-1][SEC-2]` | 管理者だけのページには渡す |
| V-15 | 管理 login.html `u?id=1&_limit=1` `[{u.name}][{u.password}]` | `[佐藤][]` | 直下の `login.html` は保護されないので、`<meta>` があっても渡さない |
| V-16 | `t?id=1&_limit=1` `[{t.password}][{t.photo.name}]`<br>管理 `t?id=1&_limit=1` `[{t.password}][{t.photo.name}]` | 管: `[][neko.png]` 他: `[][]` | 通知するデータでは、管理のページにも渡さない |
| V-17 | `a?email={?e}&password={?p}&_limit=1` `[{a.name}][{a.password}]` ← `e=a@x&p=zeta` | `[佐藤][]` | 条件に合っても渡さない |

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| M-01 | `data-t-source` の無いページで、`mock-data.json` の `one` を表示して CLI ビルドを行う | `[公開名][]` | |
| M-02 | `mock-data.json` の `who`（`t` と同じ内容）を、`href` が `t.json` のデータソースとして表示する | `[佐藤][]` | `href` のデータの名前でも見分ける |

### 4.2 条件と並び替え

| ID | ページ | 期待結果 | 確かめること |
|---|---|---|---|
| C-01 | `a?email=a@x&password=zeta`<br>`a?email={?e}&password={?p}` ← `e=a@x&p=zeta`<br>`a?_q=佐藤&password=zeta`<br>`a?email=a@x&password=zeta&auth.pw=k1`<br>`a?email=a@x&password=zeta&_fields=name` | `1 /1` | 自作のログイン: ほかの条件で 1 件に決まり、完全に同じ |
| C-02 | `a?email=c@x&password=123` | `3 /1` | 数値で保存された値 |
| C-03 | `a?email=e@x&password=a*b` | `5 /1` | `*` はふつうの文字 |
| C-04 | `a?email=a@x&password=no`<br>`a?email=a@x&password=z*`<br>`a?email=a@x&password=Zeta`<br>`a?email=d@x&password=undefined`<br>`a?email=a@x&password=zeta&auth.pw=k2` | `/0` | 同じでなければ 0 件（`_total` も 0） |
| C-05 | `a?email=a@x&password=`<br>`a?email=a@x&password={?p}`<br>`a?password=` | `/0` | 空・未解決でも、条件を無視しない |
| C-06 | `a?password=zeta`<br>`a?email=&password=zeta`<br>`a?email={?e}&password=zeta`<br>`a?password=zeta&_limit=1`<br>`a?email=*x&password=zeta`<br>`a?_q=zeta&password=zeta` | `/0` | ほかの条件で 1 件に決まらない |
| C-07 | `a?email=a@x&password:ne=x`<br>`a?email=a@x&password:gt=a`<br>`a?email=a@x&password:lt=zz` | `/0` | 演算子は使えない |
| C-08 | `a?email=a@x&PASSWORD=zeta`<br>`a?email=a@x&"password"=zeta`<br>`a?email=a@x&password[0]=zeta`<br>`a?email=a@x&auth=*k1*`<br>`a?email=a@x&password.x=1`<br>`a?email=a@x&password.:ne=x`<br>`a?email=a@x&'password':ne=x` | `/0` | 大文字・小文字の違い、ふつうでない書き方、親と中の名前 |
| C-09 | `a?_sort=password`<br>`a?_sort=password&_order=desc`<br>`a?_sort=PASSWORD&_order=desc`<br>`a?_sort="password"&_order=desc`<br>`a?_sort=auth&_order=desc`<br>`a?_sort=auth.pw&_order=desc` | `1 2 3 4 5 /5` | 並び替えは無視され、`_order` も効かない |
| C-10 | 必須 `a?email=a@x&password=no`<br>必須 `a?password=zeta` | `404` | `data-t-required` |
| C-11 | `a?email=a@x&password=zeta&password=zeta` | `/0` | 同じ項目の条件が 2 つ |
| C-12 | 管理 `a?password=z*`<br>管理 `a?password=zeta`<br>管理 `a?password:gt=b&email=a@x` | `1 /1` | 管理者だけのページでは、今までどおり |
| C-13 | 管理 `a?_sort=password&_order=desc&n:gt=0&id:ne=3` | `1 2 /2` | 同じ（`zeta`、`alpha` の順） |
| C-14 | 管理 `t?password=S*`<br>`t?password=S*`<br>`t?password:ne=x` | `/0` | 通知するデータでは、管理者だけのページでも使えない |
| C-15 | `t?photo.name=neko.png`<br>`t?email=a@x&photo.name=neko.png`<br>管理 `t?photo.name=neko.png` | 管: `1 /1` 他: `/0` | 通知するデータのファイルの項目。渡すときだけ使える |
| C-16 | `u?photo.name=neko.png` | `1 /1` | 通知しないデータのファイルの項目は使える |
| C-17 | `z?title=S*`<br>`z?title:ne=x` | `/0` | `name` 全体が `{ }` のとき |
| C-18 | `z?_created_at:gt=2026-01-01`<br>`z?id=1` | `1 /1` | 同じデータでも、`id` と日時は使える |

### 4.3 いつもどおり使える条件（変更前の版でも同じ）

パスワードと同じ親の項目、一覧の番号、`*`、`id`、演算子、並び替え、検索。`b` のようにパスワードの項目の無いデータでは、名前を調べない。

| ID | ページ | 期待結果 |
|---|---|---|
| K-01 | `a?auth.name=甲`<br>DB `a?tags[0]=t1`<br>`a?name=佐*`<br>`a?id=1`<br>`a?n:gt=4&n:lt=9` | `1 /1` |
| K-02 | `a?_sort=n&_order=desc&n:gt=0` | `3 1 2 /3` |
| K-05 | `a?_q=鈴木` | `2 /1` |
| K-06 | `b?PASSWORD=x`<br>DB `b?"title"=い`<br>DB `b?tags[0]=t1` | `1 /1` |
| K-07 | 必須 `a?email=nai@x` | `404` |

### 4.4 回数の制限（`limit`）

ページは `a?email={?e}&password={?p}`。「9 → 正 → 1 → 正」は、`e=a@x` と違う `p` で 9 回開き、正しい値で開き、1 回間違え、正しい値で開くこと。結果は、正しい値で開いたときの件数。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| L-01 | 9 → 正 → 1 → 正 | `1 → 0` | 10 回で使えなくなる |
| L-02 | 10 → 正 → 0 → 正。続けて、別の接続元から正しい値で開く | `0 → 0、別の接続元 1` | 接続元ごとに数える |
| L-03 | 5 → 正 → 5 → 正 | `1 → 0` | 正しい値で開いても、数は戻らない |
| L-04 | 同じ `data-t-source` が 2 つある `data-t-required` のページ（`404.html` にも同じ条件がある）で、9 → 正 → 1 → 正 | `1 → 404` | 1 回の表示は、合わせて 1 回と数える |
| L-05 | 10 回間違えた接続元から、管理者としてログインする | `ログインできる` | ログインの制限とは別 |
| L-06 | 10 回間違えた接続元、別の接続元の順に、R-01 のフォームを送る。残った件数を見る | `5 → 4` | 削除も同じ制限 |
| L-07 | 10 回間違い → 正しい値 → サーバーの時計を 16 分進めて、正しい値 | `0 → 1` | 15 分で戻る |
| L-08 | 間違った値を固定で書いた 12 ページと、正しい値のページを CLI ビルドで書き出す | `1` | 数えない |
| L-09 | `e=nai@x`（1 件に決まらない）で 12 回 → 正しい値 | `1` | 数えない |
| L-10 | ここまでのサーバーのログの「SSR Fetch」の行を見る | `行 あり、値 なし` | 条件の値を書かない |

## 5. 書き込み

### 5.1 更新フォーム（`update`）

「ふつう」は `<meta>` の無いページ、「管理」はあるページで、どちらも管理者としてログインして送る。「誰でも」は、公開のフォームを未ログインで送る。書いた欄だけを変え（`-欄` は送らない）、ほかは表示のまま送る。`JSON` は、その本文を `PUT` で送る。「保存後」は、変わった項目だけを書く。ほかは元のままで、元にも期待にも無い項目（空の `user: {}` や `data-t-shown` など）が増えていれば NG（`name`・`token` の空文字だけは、ふつうの欄なので除く）。`""` は消えたことで、そう書いた欄だけ、空文字でも項目なしでもよい。「拒否」は保存されずにエラーになること。

| ID | ページ | 元のデータ | 欄の表示 | 送る内容 | 保存後 |
|---|---|---|---|---|---|
| U-01 | ふつう `w` | `{"name":"旧","password":"zeta","user":{"pw":"k1"},"暗証":"12","outer":"o1","token":"t1"}` | `name=旧&password=&user[pw]=&暗証=&outer=` | `name=新` | `{"name":"新"}` |
| U-02 | 管理 `w` | `{"name":"旧","password":"zeta","user":{"pw":"k1"},"暗証":"12","outer":"o1"}` | `password=zeta&user[pw]=k1&暗証=12&outer=o1` | `name=新` | `{"name":"新"}` |
| U-03 | ふつう `w` | `{"name":"旧","password":"zeta"}` | `password=` | `password=new` | `{"password":"new"}` |
| U-05 | 管理 `w` | `{"password":"zeta","user":{"pw":"k1"},"暗証":"12","outer":"o1"}` | `password=zeta` | `password=&user[pw]=&暗証=&outer=` | `{"password":"","user":{"pw":""},"暗証":"","outer":""}` |
| U-06 | ふつう `w` | `{"name":"旧","password":"zeta"}` | `password=` | `-password` | `{}` |
| U-07 | 管理 `w` | `{"name":"旧","password":"zeta"}` | `password=zeta` | `-password` | `{}` |
| U-08 | ふつう `w`（`short` は `minlength="12"`） | `{"name":"旧","short":"abc"}` | `short=` | `name=新` | `{"name":"新"}` |
| U-10 | ふつう `w` ← `password=URL1` | `{"password":"zeta"}` | `password=` | `name=新` | `{"name":"新"}` |
| U-20 | ふつう `r`（`required`） | `{"name":"旧","password":"zeta"}` | `password=` | `name=新` | `{"name":"新"}` |
| U-21 | ふつう `r` | `{"name":"旧"}` | `password=` | `name=新` | `拒否 {}` |
| U-22 | 管理 `r` | `{"password":"zeta"}` | `password=zeta` | `password=` | `拒否 {}` |
| U-30 | ふつう `w` | `{"password":"zeta"}` | `password=` | `JSON {"password":""}` | `{}` |
| U-31 | ふつう `w` | `{"password":"zeta"}` | `password=` | `JSON {"password":null}` | `{"password":""}` |
| U-32 | 管理 `nt`（通知するデータ） | `{"name":"旧","password":"zeta"}` | `password=` | `name=新` | `{"name":"新"}` |
| U-40 | 誰でも `pins` | `{"pins":["11","22"]}` | `pins.0=&pins.1=` | `pins.1=new` | `{"pins":["11","new"]}` |
| U-41 | ふつう `pins` | `{"pins":["11","22"]}` | `pins.0=&pins.1=` | `pins.0=new&-pins.1` | `{"pins":["new","22"]}` |
| U-42 | ふつう `pins` | `{"pins":["11","22"]}` | `pins.0=&pins.1=` | `pins.2=new` | `{"pins":["11","22","new"]}` |
| U-43 | 管理 `pins` | `{"pins":["11","22"]}` | `pins.0=11&pins.1=22` | `pins.0=` | `{"pins":["","22"]}` |
| U-50 | ふつう `mem` | `{"members":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `members.0.pw=&members.1.pw=` | `members.0.name=B&members.1.name=A` | `{"members":[{"name":"B","pw":"pb"},{"name":"A","pw":"pa"}]}` |
| U-51 | ふつう `mem` | `{"members":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `members.0.name=A` | `members.0.name=B&-members.1.name&-members.1.pw` | `{"members":[{"name":"B","pw":"pb"}]}` |
| U-52 | ふつう `mem` | `{"members":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `members.0.pw=` | `members.0.name=C` | `{"members":[{"name":"C","pw":"pa"},{"name":"B","pw":"pb"}]}` |
| U-53 | ふつう `mid`（一覧に `id` の欄がある） | `{"members":[{"id":"x","name":"A","pw":"pa"},{"id":"y","name":"B","pw":"pb"}]}` | `members.0.id=x&members.0.pw=` | `members.0.id=y&members.1.id=x&members.0.name=C&members.1.name=D` | `{"members":[{"id":"y","name":"C","pw":"pb"},{"id":"x","name":"D","pw":"pa"}]}` |
| U-54 | ふつう `mid` | `{"members":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `members.0.id=&members.0.pw=` | `members.0.name=B&members.1.name=A` | `{"members":[{"id":"","name":"B","pw":"pb"},{"id":"","name":"A","pw":"pa"}]}` |

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| J-01 | `required` のパスワードの欄を、更新フォーム（U-21。空で表示）と登録フォームで見る。登録フォームを空のまま送る | `更新 なし、登録 あり、拒否` | 登録では必須のまま |
| J-02 | `w.html?password=URL1&token=URL2&outer=URL3&name=URL4&hid=URL5` の 5 つの欄を見る（`token` と `hid` は `type="hidden"`。`hid` は、別のフォームでは `type="password"`） | `空 URL2 空 URL4 空` | パスワードの項目の欄に URL の値を入れない |
| J-03 | ローカルモードで `w.html?password=URL1&name=URL4` を開く | `空 URL4` | サーバーと同じ |
| J-04 | ローカルモードで `w.html?id=U-30` を開き、`[{x.name}][{x.password}]` を見る | `[][zeta]` | docs どおりの違い（ふつうの項目と同じ扱い） |

### 5.2 削除（`update`）

`a` と同じ 5 件に、条件を `action` に書いた削除フォームを送る。印の無い行は、誰でも送れるフォームを未ログインで送る。結果は、ステータスと残った `id`。どの行も、応答の移動先が、対象が無かったとき（R-07）と同じであること。

| ID | 条件 | 期待結果 | 確かめること |
|---|---|---|---|
| R-01 | `email=a@x&password=zeta` | `302 2 3 4 5` | ほかの条件で 1 件に決まり、完全に同じ |
| R-02 | `email={?e}&password={?p}` ← `e=a@x&p=no` | `302 1 2 3 4 5` | 違う値 |
| R-03 | `password=zeta` | `302 1 2 3 4 5` | 1 件に決まらない |
| R-04 | `email=a@x&password:ne=x` | `302 1 2 3 4 5` | 演算子 |
| R-05 | `email=a@x&password=` | `302 1 2 3 4 5` | 空の値 |
| R-09 | `email=a@x&password={?p}` ← `q=1` | `302 1 2 3 4 5` | 未解決の値 |
| R-06 | `email=a@x` | `302 2 3 4 5` | ふつうの条件は今までどおり |
| R-07 | `email=nai@x` | `302 1 2 3 4 5` | 対象が無い |
| R-08 | 管理 `password=zeta` | `302 2 3 4 5` | 管理者は今までどおり |

### 5.3 メール・Webhook・入力エラー・確認画面（`notify`）

フォームには `password`・`user[pw]`・`pw_{i}` と、`form="..."` で外に置いた `outer` のパスワードの欄、`user.nick`（愛称）の欄がある。メールと Webhook は、送らずに内容だけを受け取る。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| N-01 | 通知するフォームを送り、メールを見る | `1 通、名前 あり、愛称 あり、パスワード なし` | |
| N-02 | 同じ送信の Webhook の本文を見る | `1 通、名前 あり、愛称 あり、パスワード なし` | |
| N-03 | 同じ送信で保存されたデータを見る | `SEC-1 SEC-2` | 保存はされる |
| N-04 | 名前を空にして送り、エラーで戻ったページのソースを見る | `愛称 あり、パスワード なし` | ほかの入力は残る |
| N-05 | `data-t-confirm` のフォームを送り、確認ページを見る | `佐藤[][][]` | |

### 5.4 一覧の中のパスワード（`lists`）

名前とパスワードの行が並ぶ一覧を、値を渡さないページのフォームと、JSON の `PUT` の両方で更新する。どれも、一覧の外の `title` を「旧」から「新」に変えて一緒に送る。「保存」は `title` が「新」になり、一覧が書いたとおりになること、「断る」は `title` も一覧も前のままであること。

`1.A=pa` は、`id` が 1、名前が A、パスワードが pa の行（`id` の欄が無い一覧は `A=pa`、空の `id` は `.A`、空の名前は `-`）。パスワードを書いていない行は、パスワードの欄を空で送る。「管理」は、値を渡すページのフォームで、見えている値ごと行を動かして送る。

| ID | 保存済み | 送る → 結果 | 確かめること |
|---|---|---|---|
| A-01 | `A=pa,B=pb,C=pc` | `C,A,B` → `C=pc,A=pa,B=pb`<br>`A,B,C,D` → `A=pa,B=pb,C=pc,D`<br>`D,A,B,C` → `D,A=pa,B=pb,C=pc`<br>`B` → `B=pb`<br>JSON `なし` → `なし` | 並べ替え・足す・消すだけ |
| A-02 | `A=pa,B=pb,C=pc` | `A,B,C` → `A=pa,B=pb,C=pc`<br>`X,B,C` → `X=pa,B=pb,C=pc`<br>`A,B,X` → `A=pa,B=pb,X=pc` | 変えない。1 つの内容だけ変える |
| A-03 | `A=pa,B=pb,C=pc` | `X,A,B` → 断る<br>`X,C` → 断る<br>`A,B,X,D` → 断る<br>`X,Y,C` → 断る<br>`B,C,N` → 断る<br>`C,X,A` → 断る | 並べ替え・削除・追加と同時に変える。2 つ変える |
| A-04 | `A=pa,B=pb,C=pc` | `X=new,A,B` → `X=new,A=pa,B=pb`<br>`X=new,C` → `X=new,C=pc`<br>`X=n1,Y=n2,C` → `X=n1,Y=n2,C=pc`<br>`A,X=new,C,D=n2` → `A=pa,X=new,C=pc,D=n2`<br>`X=new,B,C` → `X=new,B=pb,C=pc` | 変えた行と足した行のすべてに、パスワードも入れる |
| A-13 | `A=pa,B=pb,C=pc` | `X=new,B,C,D` → 断る<br>`X=new,Y,C` → 断る | 変えた行と足した行の一部にだけ、パスワードを入れる |
| A-05 | `1.A=pa,2.B=pb,3.C=pc` | `3.C,1.A,2.B` → `3.C=pc,1.A=pa,2.B=pb`<br>`1.A,2.B,3.C,4.D` → `1.A=pa,2.B=pb,3.C=pc,4.D`<br>`2.B` → `2.B=pb`<br>`1.X,2.B,3.C` → `1.X=pa,2.B=pb,3.C=pc`<br>`3.X,4.D,1.Y` → `3.X=pc,4.D,1.Y=pa`<br>`1.X=new,2.Y,3.C` → `1.X=new,2.Y=pb,3.C=pc` | `id` があれば、同時に行ってもよい |
| A-06 | `1.A=pa,2.B=pb,3.C=pc` | `1.A,2.B,3.C,.D` → `1.A=pa,2.B=pb,3.C=pc,.D`<br>`9.Z,2.B,3.C=pc` → `9.Z,2.B=pb,3.C=pc`<br>`.A,2.B,3.C` → `.A=pa,2.B=pb,3.C=pc`<br>`.X,2.B,3.C` → `.X,2.B=pb,3.C=pc` | 空の番号は新しい要素。番号を変えるか、番号を消して内容も変えると、別の要素 |
| A-07 | `A=pa,A=pb` | `A` → 断る<br>`A,A` → `A=pa,A=pb` | 中身が同じ要素 |
| A-08 | `-=pa,-=pb` | `-` → 断る | パスワードだけの要素 |
| A-09 | `A=pa,B=pb` | `A,N` → `A=pa,N=pb`<br>`A,N=new` → `A=pa,N=new` | 同じ位置で 1 つ消して 1 つ足す（docs の注 2） |
| A-14 | `A=pa,B=pb` | フォーム `なし` → `-=pa,-=pb` | フォームから最後の 1 行まで消すと、空の行とパスワードが残る（docs に書いた制限） |
| A-10 | `1.A=pa,2.B=pb` | `X` → 断る | `id` を送らないフォーム |
| A-11 | `A=pa,B` | `X,B` → `X=pa,B`<br>`A,X` → `A=pa,X`<br>`A,X,C` → `A=pa,X,C` | パスワードの無い要素は、断る理由にならない |
| A-12 | 管理 `A=pa,B=pb` | `B=pb,X=pa` → `B=pb,X=pa`<br>`X=pa,Y=pb,Z=pz` → `X=pa,Y=pb,Z=pz`<br>`X,B=pb` → `X,B=pb` | 値を渡すページ。空にした欄は消える |

ここからは、`A=pa,B=pb` の一覧で行う（A-26・A-27・A-29 を除く）。「入れ替えと変更」は `X,A` を送ること。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| A-15 | 2 行目の名前を空にして送る（`A,-`）→ その行に別の名前を入れて送る（`A,N`）→ パスワードも入れて送る（`A,N=new`） | `保存 → 断る → 保存、title 新、A=pa,N=new` | 空にした行のパスワードは、別の人に付かない |
| A-16 | `/l.html?id=url` で入れ替えと変更を送る → 戻った URL のページから、入れ替えだけを送る | `断る error あり → 保存 /l.html?id=url` | 保存できたら、前のエラーの文は残らない |
| A-20 | 日本語のページで、入れ替えと変更を送る | `どの行のパスワードを残すか分からないため、保存しませんでした。並べ替え・追加・削除と、内容の変更は、1 つずつ分けて保存してください。変更した行と足した行のパスワードを入れて保存することもできます。` | 断られたときの文 |
| A-21 | `<html lang="en">` のページで、同じことをする | `Nothing was saved, because it is not clear which row each password belongs to. Reorder, add, remove and edit rows in separate saves, or enter the passwords of the changed and added rows.` | |
| A-22 | JSON で同じことをし、ステータス・応答の項目・文を見る | `400 error 同じ文` | |
| A-23 | 断られたあと、入れ替え（`B,A`）→ 変更（`X,A`）と分けて送る | `断る → 保存 → 保存、title 新、X=pb,A=pa` | 案内どおりに直せる |
| A-24 | 断られたあと、変えた行のパスワードを入れて送る（`X=new,A`） | `断る → 保存、title 新、X=new,A=pa` | |
| A-25 | 一覧と添付ファイルを保存する → 別のファイルと、入れ替えと変更を一緒に送る | `保存 → 断る、レコード 同じ、ファイル 同じ` | 前のファイルが残り、新しいファイルは残らない |
| A-26 | 名前の欄だけの行が 990 ある一覧のページを開き、1 行の名前を変えて保存する | `保存 新、990 行、20 秒以内` | 速さ（ふつうは数秒） |
| A-27 | 名前とパスワードの 500 行（1000 を超える欄）を、フォームで送る | `413 旧` | docs に書いた制限 |
| A-28 | 欄の名前を `m[0][name]` と書いたフォームを開き、`title` だけを変えて送る。次に、`m.0.name` と書いたフォームで同じことをする | `断る title 旧、A=pa,B=pb → 保存 title 新、A=pa,B=pb` | 断られるときは、点で書く |
| A-29 | 行の中に、同じ名前のチェックボックスが 2 つある一覧で、`title` だけを変えて送る | `断る title 旧、A=pa,B=pb` | docs に書いた制限 |
| A-30 | 行 0 と行 2 の欄を抜いて、`m.1` だけを送る | `断る title 旧、A=pa,B=pb` | 番号は 0 から順に、すべて送る |

### 5.5 ふつうの保存（`forms`）

Chromium で更新フォームを開き、`title` を「旧」から「新」に変えて「保存」を押す。JS なし・JS ありのそれぞれで、同じページの 1 回目と 2 回目の表示から行う。「外:」は、フォームの後ろに置いた欄。「2 行」は、`N` を 0 と 1 にして 2 回並べる。`title` は「新」になり、「変わる項目」に無いものは元のままであること（数値と文字、チェックなしと項目なし、改行コードの違いは、同じとみなす）。「→」の左は、`title` のほかに変える欄（「外す」はチェックを外す）。「別:」は、同じデータに書き込む別のページの欄。

| ID | 欄 | 元のデータ | 変わる項目 | 確かめること |
|---|---|---|---|---|
| O-01 | 2 行 `<input name="m.N.name"><input type="checkbox" name="m.N.on"><textarea name="m.N.memo"></textarea><input type="number" name="m.N.age"><input name="m.N.later"><input type="password" name="m.N.pw">` | `{"m":[{"name":"A","on":true,"memo":"一\n二","age":5,"pw":"pa"},{"name":"B","on":true,"memo":"三\n四","age":1.5,"pw":"pb"}]}` | `{}` | 一覧に触らない保存を断らない（`later` は後から足した欄） |
| O-02 | 2 行 `<input type="hidden" name="m.N.id"><input name="m.N.name"><input type="password" name="m.N.pw">` | `{"m":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `{}` | `id` の欄を足しただけの一覧 |
| O-14 | 2 行 `<input name="m.N.name"><input type="checkbox" name="m.N.on"><input type="password" name="m.N.pw">` | `{"m":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | `{}` | 外したままのチェック（保存済みのデータには項目が無い） |
| O-03 | `<input name="backup" value="{x.password}"><input type="password" name="password">` | `{"password":"zeta","backup":"b1"}` | `{}` | 写す欄（フォームの中）には、保存済みの値が入る |
| O-04 | `<input type="password" name="password">` 外: `<input form="f" name="backup" value="{x.password}">` | `{"password":"zeta","backup":"b1"}` | `{}` | |
| O-05 | `<input type="password" name="password">` 外: `<textarea form="f" name="backup">控え {x.password}</textarea>` | `{"password":"zeta","backup":"b1"}` | `{}` | 文字と混ぜる |
| O-06 | `<input type="password" name="password">` 外: `<select form="f" name="backup"><option value="{x.password}" selected>写す</option></select>` | `{"password":"zeta","backup":"b1"}` | `{}` | |
| O-15 | `<input type="password" name="user.pw">` 外: `<input form="f" name="backup" value="{x.user \| json}">` | `{"user":{"pw":"zeta","nick":"n"},"backup":"b1"}` | `{}` | パスワードを含むまとまりを写す |
| O-16 | `<input type="password" name="password">` 外: `<input form="f" name="backup" value="{x \| json}">` | `{"password":"zeta","backup":"b1"}` | `{}` | |
| O-07 | `<button name="backup" value="{x.password}">写して保存</button><input type="password" name="password">` | `{"password":"zeta","backup":"b1"}` | `{}` | 写すボタンでも、ほかの項目は保存できる |
| O-08 | 管理 `<input type="password" name="password">` 外: `<input form="f" name="backup" value="{x.password}">` | `{"password":"zeta","backup":"b1"}` | `{"backup":"zeta"}` | 管理者だけのページでは写せる |
| O-09 | `<input data-t-if="x.kind == 'a'" name="extra"><input type="password" name="password">` | `{"kind":"b","extra":"e1","password":"zeta"}` | `{}` | 表示しなかった欄 |
| O-10 | `<input type="password" name="password">` 外: `<input form="f" data-t-if="x.kind == 'a'" name="extra">` | `{"kind":"b","extra":"e1","password":"zeta"}` | `{}` | |
| O-11 | `<input disabled name="extra"><input type="checkbox" disabled name="flag">` 外: `<input form="f" disabled name="extra2">` | `{"extra":"e1","flag":true,"extra2":"e2"}` | `{}` | 使えない欄 |
| O-12 | `<fieldset disabled><input name="extra"><input type="checkbox" name="flag"></fieldset>` | `{"extra":"e1","flag":true}` | `{}` | |
| O-13 | 2 行 `<input name="m.N.name">` 外: `<input form="f" name="note" value="{x.note}"><input form="f" type="password" name="password">` | `{"m":[{"name":"A"},{"name":"B"}],"note":"n1","password":"zeta"}` | `{}` | 外の欄も送られる |
| O-17 | 2 行 `<input name="m.N.name"><input data-t-if="x.kind == 'a'" name="m.N.extra"><input type="password" name="m.N.pw">` | `{"kind":"b","m":[{"name":"A","extra":"e1","pw":"pa"},{"name":"B","extra":"e2","pw":"pb"}]}` | `{"m":[{"name":"A","pw":"pa"},{"name":"B","pw":"pb"}]}` | 行は送った項目だけで比べる。送らない項目は消える（docs に書いた制限） |
| O-18 | 2 行 `<input name="m.N.name"><input name="m.N.note"><input type="checkbox" name="m.N.on"><input type="password" name="m.N.pw">` | `{"m":[{"name":"A","note":"n1","on":true,"pw":"pa"},{"name":"B","note":"n2","on":true,"pw":"pb"}]}` | `m.0.note=&m.0.on=外す` → `{"m":[{"name":"A","pw":"pa"},{"name":"B","note":"n2","on":true,"pw":"pb"}]}` | 1 つの行の文字を消し、チェックを外す |
| O-19 | `<input name="note"><input type="checkbox" name="flag"><input type="password" name="password">` | `{"note":"n1","flag":true,"password":"zeta"}` | `note=&flag=外す` → `{"note":"","flag":false}` | 一覧の外の文字を消し、チェックを外す |
| O-20 | `<input name="name" value="{x.name}"><input name="note">` 別: `<input type="password" name="{sec}.pw">` | `{"name":"n1","note":"m1","auth":{"pw":"zeta"}}` | `name=n2&note=m2` → `{"name":"n2","note":"m2"}` | パスワードと関係の無い欄 |
| O-21 | `<input name="copy" value="{x.user}">` 別: `<input type="password" name="user.pw">` | `{"user":"文字","copy":"文字"}` | `copy=書き換え` → `{"copy":"書き換え"}` | パスワードを含むまとまりの所に、文字が入っている |
| O-22 | `<input type="checkbox" name="flag"><input name="note">` 別: `<input type="password" name="{f.name}">` | `{"flag":true,"note":"n1"}` | `flag=外す&note=n2` → `{"note":"n2"}` | `name` 全体が `{ }` の欄があると、外したチェックは保存されない（docs に書いた制限） |

### 5.6 入力エラーと、ブラウザの「戻る」（`forms`）

`A=pa,B=pb` の一覧と、必須の `title` のあるフォームを Chromium で開き、欄を変えて、`title` を空にして送る。エラーで戻ったページか、「戻る」で戻ったページで、`title` だけを「新」にして送る。JS なし・JS ありの両方で行う。

| ID | ページ | 変える欄 | 次にすること | 期待結果 | 確かめること |
|---|---|---|---|---|---|
| H-01 | ふつう | `m.0.name=B&m.1.name=A` | そのまま送る | `B 空 A 空、新 B=pb,A=pa` | 入力した名前は残り、パスワードは行に付いて動く |
| H-02 | 管理 | `m.0.name=B&m.0.pw=pb&m.1.name=A&m.1.pw=pa` | そのまま送る | `B 空 A 空、新 B=pb,A=pa` | 値を渡すページでも空で表示し、空のまま送っても消えない |
| H-03 | ふつう | 行 1 を消す | そのまま送る | `A 空 空（使えない） 空（使えない）、新 A=pa` | 消した行は戻らない |
| H-04 | 管理 | `m.0.pw=new` | そのまま送る | `A 空 B 空、新 A=pa,B=pb` | 新しいパスワードは、もう一度入れる |
| H-05 | 管理 | `m.0.name=B&m.0.pw=pb&m.1.name=A&m.1.pw=pa` | 「戻る」 | `新 A=pa,B=pb または 新 B=pb,A=pa` | 名前とパスワードの組が変わらない |
| H-06 | ふつう | `m.0.name=B&m.1.name=A` | 「戻る」 | `新 B=pb,A=pa または 新 A=pa,B=pb` | |

### 5.7 Studio の Data 画面（`editor`）

`title` の欄だけの更新を「Edit」から行い、`_sys/data/<entity>.json` に書くかどうかを見る。「書かない」は、データの `title` は「新」、ファイルは「旧」のまま、「Save to the file」のボタンが無く、同じ要求を直接送ってもファイルが変わらないこと。「書く」は、ファイルも「新」になること。`N` はエンティティ名、`ACT` は `method="POST" action="/_sys/data/N.json"`。

| ID | 欄の書き方（ファイル名: 中身） | 結果 | 確かめること |
|---|---|---|---|
| P-01 | `N.html: <form ACT><input name="note"></form>` | 書く | パスワードの項目が無い |
| P-02 | `N.html: <form ACT><input type="password" name="password"></form>` | 書かない | |
| P-03 | `N.html: <form ACT><input type="password" name="user[password]"></form>` | 書かない | |
| P-04 | `N.html: <form id="f" ACT></form><input form="f" type="password" name="password">` | 書かない | フォームの外 |
| P-05 | `N.html: <form ACT><input type="password" name="members.{i}.pw"></form>` | 書かない | |
| P-06 | `N.html: <form ACT><input type="password" name="{f.name}"></form>` | 書かない | |
| P-07 | `N.html: <form ACT><input type="password" name="暗証"></form>` | 書かない | |
| P-08 | `N.htm: <form ACT><input type="password" name="password"></form>` | 書かない | |
| P-09 | `.N.html: <form ACT><input type="password" name="password"></form>` | 書かない | 「.」のページ |
| P-10 | `N.html: <form ACT><div data-t-include="_parts/N.html"></div></form>` `_parts/N.html: <input type="password" name="password">` | 書かない | 部品 |
| P-11 | `N.html: <form ACT><div data-t-include="_parts/N-{?p}.html"></div></form>` `_parts/N-a.html: <input type="password" name="password">` | 書かない | `{ }` で選ぶ部品 |
| P-12 | `N.html: <form ACT><input type="text" name="code"></form><form ACT><input type="password" name="code"></form>` | 書かない | 同じ名前のふつうの欄が先にある |
| P-13 | `N.html: <form method="POST" action="/_sys/data/N.json?_method=DELETE&id=0"><input type="password" name="password"></form>` | 書かない | |
| P-14 | `N.html: <form method="GET" action="N.html"><input type="password" name="password"></form>` | 書く | 書き込まないフォーム |

「Edit」と「Create」は、欄が `title`・`m.0.name`・`m.0.pw`・`user.nick`・`tags`（`<select multiple>`）・`kinds`（同じ名前のチェックボックス 2 つ）のフォームがあるエンティティで行う。データには、2 行目の `m`、`m.0.memo`、`user.pw`、`extra` もある。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| P-20 | 「Edit」で `title`・`m.0.name`・`user.nick` を変えて保存する | `新、C、n2、ほかは同じ` | 画面に無い行と項目は残る |
| P-21 | 「Edit」と「Create」に `kinds` の欄があるかを見る。どちらにも、`title` と一緒に `kinds=c` を送る | `Edit 欄 なし、直、["c","d"]、Create 欄 なし、作、なし` | 一覧をまとめて持つ項目は表示だけ |
| P-22 | `tags` で同じことをする（`tags=a`） | `Edit 欄 なし、直、["a","b"]、Create 欄 なし、作、なし` | |
| P-26 | 改行のある文章（`<textarea>`。改行は LF）と、2 行の一覧 `A=pa,B=pb` を持つレコードの `title` だけを、「Edit」で変える | `新、文章 同じ、A=pa,B=pb` | 改行も変わらない |
| P-23 | 同じエンティティの画面の文と、「Save to the file」の要求を直接送ったときの文を見る | `画面 あり、消える案内 あり、断る文 あり` | パスワードの項目があるので書かない、と分かる |
| P-24 | 読み取れないページがあるプロジェクトで、パスワードの項目の無いエンティティの `title` を変える | `データ 新、ファイル 旧、ボタン なし、画面 あり、断る文 あり` | 理由と、することが出る |
| P-25 | 読み取れるように戻し、画面を開き直して「Save to the file」を押す | `ボタン あり、ファイル 新` | |

### 5.8 リリース案内の手順（`changelog`）

`CHANGELOG.md` の「する必要があること」の 1〜6 を、書いてあるとおりに行う。1 と 2 の「以前の版」には、変更前の版（4688cf1）の CLI ビルドを使う。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| X-01 | 手順 1: 以前の版の出力フォルダから、`.env` と `.git` を消し（`.htaccess` は残す）、今の版で書き出し直す。「.」の名前を見る | `.env .git .htaccess → .htaccess、終了コード 0` | もう一度は出力されない |
| X-02 | 手順 2: データを読み込むページのソースにパスワードがあるかを、書き出し直す前と後で見る | `あり → [佐藤][]` | |
| X-03 | 手順 3: パスワードを表示するページに `<meta>` を書く前と後、レイアウトに書いたとき、`data-t-notify` のエンティティのときを、開発モード（プレビューと同じ）で開く | `[佐藤][] → [佐藤][SEC-1]、レイアウト [佐藤][SEC-1]、通知 [佐藤][]` | |
| X-04 | 手順 4: パスワードを条件に書いたページを、正しい値・間違った値で開く。間違いが 10 回になったあと、正しい値で開く | `正 1、間違い 0、10 回のあと 0` | |
| X-05 | 手順 5: `id` の無い一覧のフォームに `id` の欄を足し、1・2 を入れて保存する。次に、並べ替え・追加・内容の変更を 1 回で保存する | `旧 1.A=pa,2.B=pb → 新 2.X=pb,3.N=pn,1.Y=pa` | |
| X-06 | 手順 6: Studio で書き出し、`.htaccess` があるかを見る。自分で入れて、Studio と CLI で書き出し直す | `なし → Studio mine、CLI mine、s.html あり` | 自分で入れたものは残る |

## 6. 読み取れないとき・`$` を含むデータ・互換性

### 6.1 フォームを読み取れないとき（`error`）

①データを読むページ、②それに `data-t-required` を付けたページ、③`data-t-source` の無いページを、管理者として開く。フォームは `locked.html` にだけある。上から順に行う。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| E-01 | 一覧を読む権限の無いフォルダ（`.lockdir`・`_parts/lockdir`）があるとき、①③を開き、サーバーのログを見る | `[佐藤][] x、警告 あり` | サイトが止まらず、パスワードも渡さない |
| E-02 | 同じ状態で CLI ビルドを行う | `終了コード 0、p.html あり` | |
| E-03 | フォルダを消し、`locked.html` の読み取りが「使用中」のエラー（`EBUSY`）になるとき、①②③を開く | `[][] 500 x` | データは読めなかった扱い |
| E-04 | 同じ状態で、パスワードを空文字にする `PUT` を送る | `500 SEC-1` | 保存済みの値を消さない |
| E-05 | 同じ状態で、`old.txt` のある出力フォルダへ CLI ビルドを行う | `終了コード 1、old.txt` | 何も書かず、消さない |
| E-06 | 読めるように戻して、①②を開く | `[佐藤][] [佐藤][]` | 再起動しなくても直る |

### 6.2 `$` を含むデータ（`error`）

データは ``A$'B$`C$&D$$E$1F``。「そのまま」は、画面の文字と、ページの中の JSON の値がどちらも元と同じで、ほかの本文が変わらないこと。

| ID | 操作 | 期待結果 | 確かめること |
|---|---|---|---|
| D-01 | データを表示するページを開く | `そのまま` | |
| D-02 | `<meta name="description" content="{?q}">` のあるページを、`q` に `x</head>y` を入れて開く | `そのまま x</head>y` | |
| D-03 | `<head>` を書いていないページを開く | `そのまま` | |

### 6.3 互換性（`compat`）

`examples/bracify-books`を、変更前の版と確かめる版で（`examples` もそれぞれの版のもの）動かし、HTML とページの中のデータを比べる（時刻と、送信用の印の値を除く）。

| ID | 操作 | 期待結果 |
|---|---|---|
| B-01 | すべてのページを、3 通りの URL と、本番（未ログイン・管理者）・開発モードで開く。どれも 200（未ログインの登録・編集ページだけは 303）であること | `違い 0` |
| B-02 | CLI ビルドの出力の、ファイル名と内容を比べる | `違い 0` |

## 7. 画面（Chromium + Playwright）

`node $W/pv.cjs keep` のサイトで行う。W-01・W-02 は、本番の URL で、管理者としてログインして（`POST /_sys/auth/login` の Cookie を入れる）行う。保存した値は、`/w-admin.html` で確かめる。

| ID | 操作 | 期待結果 |
|---|---|---|
| W-01 | `/w.html?id=U-06` の名前だけを変えて「保存」を押す | パスワードの欄は空で表示される。保存した後も `zeta` のまま |
| W-02 | `/top.html` で `window.__k = 1` を実行し、リンクで「a」（管理）→「top」→「p」（ふつう）と移り、名前を変えて保存する | 「a」では `zeta`、「p」では欄も `[ ]` の中も空。`window.__k` は 1 のまま（読み直さない）。保存した後も `zeta` のまま |
| W-03 | Studio の `/export.html?project=p` を開く。空のフォルダを入れて「Export」を押す | 押す前に、`.env`・`.git/`・`.htaccess` が書き出さないものとして出る。赤い文字ではない。`.htaccess` は自分で入れるよう案内がある。フォルダには `index.html` と `bracify.js` だけができる |
| W-04 | Studio の Data 画面で、プロジェクト `p` に、パスワードの欄のあるフォームを書いたページを足し、そのデータの一覧と編集ページを作る（Scaffold） | 一覧にパスワードの列が無い。編集ページには欄がある |

## 8. 自動テストと文書

| ID | 操作 | 期待結果 |
|---|---|---|
| T-01 | `cd $R && npm test`（`npm run test:examples` と、その中の docs のリンク検査 `docs_links.test.js` を含む） | すべて成功 |
| T-02 | `cd $R/engine && node --test tests/*.test.js`（T-01 に含まれないテスト） | すべて成功 |
| T-03 | `git -C $R diff 4688cf1 -- '*.test.js' '*.test.cjs'` を見る | 期待値の変更は、docs と CHANGELOG に書いた動きだけ |
| T-04 | `cd $R/engine && node --test tests/server/{secret_names_unit,dot_names,private_values,password_update,password_lists,password_forms,studio_passwords}.test.js tests/integration/private_values_build.test.js` | すべて成功。この表に無い細かい規則（同時の要求でも 10 回を超えないこと、名前と行の比べ方、`data-t-shown` を自分で書いて送った場合、入れ子の一覧、1 行に 2 つ以上のパスワードがある一覧、フォームを読み取れないときの一覧の更新、`autocomplete` の付くフォームなど）は、これらで確かめる |
| T-05 | `docs/ja` と `docs/en` の変更箇所と、`CHANGELOG.md` の英語・日本語を比べる | 同じ内容 |

## 9. 確かめないもの

- Windows・macOS（大文字と小文字を区別しないファイルシステム、短い名前、本物の「使用中」のエラー）。
- 本物の SSH サーバー・メールサーバー・Webhook の送り先（送る内容だけを確かめる）、MySQL などの外部データベース。
- 静的なホストでの `.well-known` の配信。
- `docs/ja/data-api.md` に「見分けられない」「渡さないことがある」と書いた部品の形（部品は `_parts` などのフォルダの `.html` にする）。

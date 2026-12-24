# テスト仕様書: 「.」で始まる名前と、パスワードの項目を外に出さない

## 1. 目的と対象

「.」で始まるファイルがどの経路でも公開されないこと、パスワードの項目の値が、管理者だけが見られるページのほかに渡らないこと、更新フォームで保存済みのパスワードを失わないこと、ふつうのサイトの表示が変わらないことを確かめる。

- 期待結果のもと: 合意済みの仕様と、この PR の `docs/ja/`・`CHANGELOG.md`。実装からは作っていない。
- 対象外: 9 章に書いたもの。

## 2. 前提

### 2.1 環境と準備

Node.js 20 以上、`npm install` 済み、bash、Playwright（Chromium。画面の項目だけで使う）。プロジェクトはリポジトリの外の一時フォルダに作り、ポートは空きを自動で選ぶ。

```bash
export R=/home/user/bracify-private-values      # 確かめる版
export MD=$R/docs/test-specs/private-values.md
export W=$(mktemp -d) BASE; BASE=$W/base; mkdir $BASE    # 変更前の版（61478ea）
git -C $R archive 61478ea | tar x -C $BASE
mkdir $BASE/node_modules && ln -s $R/node_modules/* $BASE/node_modules/ && rm $BASE/node_modules/@bracify    # 外のパッケージだけを共有する（消すのはリンク）
mkdir $BASE/node_modules/@bracify && ln -s $BASE/{cli,engine,gui} $BASE/node_modules/@bracify/
[ "$(readlink -f $BASE/node_modules/@bracify/engine)" = "$(readlink -f $BASE/engine)" ] && echo "変更前の版: OK"
awk '/^```js pv.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/pv.cjs; node --check $W/pv.cjs
```

`変更前の版: OK` と出なければ、始めない（変更前の版の CLI が、今の版のエンジンを読む）。

### 2.2 動かし方

2.4 の `pv.cjs` は、3〜6 章の表の期待結果と実際の値を比べて `ok` / `NG` を出す。モードごとにフォルダとポートが分かれていて、同時に動かせる（全体で 1 分以内）。サーバーは自分で起動して自分で止める。

```bash
run() { for m in "$@"; do timeout 240 node $W/pv.cjs $m > $W/$m.log 2>&1 & done; wait; for m in "$@"; do grep -A2 -E '^NG|^ERR| (OK|NG)$' $W/$m.log || echo "ERR $m"; done; }
run files pages route studio update limit notify error compat
E=$BASE node $W/pv.cjs pages K-     # 4.3 が、変更前の版でも OK になること
rm -rf "${W:?}"                      # すべて終わってから
```

- 合格: どのモードも、最後の行が `files: 140 / 140 OK` のように `OK` になり、`NG` と `ERR` の行が無い。回数が `pv.cjs` の `COUNT` と違うときも NG になる。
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
const rows = text.split('\n').map((l) => l.split('|').map((c) => c.trim())).filter((c) => /^[A-Z]-\d+$/.test(c[1])), table = (l) => rows.filter((c) => l.includes(c[1][0]));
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
// 開いたページのフォームを、欄を変えて送る。change は「a=1&b=2&-c」（-c は欄を送らない）
async function submit(s, url, change = '', o = {}) {
  const page = await get(s, url, o), f = dom(page.b).querySelector('form'); if (!f) return { ...page, s: 'フォームなし ' + page.s };
  let v = inputs(f); for (const c of change.split('&').filter(Boolean)) { if (c[0] === '-') { v = v.filter(([k]) => k !== c.slice(1)); continue; } const [k, x] = c.split('='); const i = v.findIndex((e) => e[0] === k); if (i < 0) v.push([k, x]); else v[i][1] = x; }
  const to = new URL(f.getAttribute('action'), s.url + '/'); return post(s, to.pathname + to.search, v, { ...o, Referer: s.url + url, Cookie: [o.Cookie, page.cookie].filter(Boolean).join('; ') });
}
const records = (d, e) => new Promise((done, fail) => { const db = new sqlite3.Database(d + '/_sys/data.db', sqlite3.OPEN_READONLY); db.all('SELECT value FROM data_records WHERE entity=? ORDER BY id', [e], (x, r) => { db.close(); if (x) fail(x); else done(r.map((v) => JSON.parse(v.value))); }); });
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

async function keep(T) { const d = site(T + '/site'), p = T + '/p'; for (const f of ['.env', '.git/HEAD', '.htaccess']) write(p, f, 'x'); write(p, 'index.html', html('x')); const S = await boot({ root: studioDir(T + '/studio'), studio: 1 }); await addProject(S, 'p', p); say('本番 ' + (await boot({ root: d })).url, '開発 ' + (await boot({ root: d, dev: 1 })).url, 'Studio ' + S.url, d); await new Promise(() => { }); }

// 確かめる回数。表の行を足したら、ここも直す
const COUNT = { files: 140, pages: 406, 'pages K-': 52, route: 166, studio: 4, update: 59, limit: 10, notify: 5, error: 9, compat: 2 };
(async () => {
  if (MODE === 'serve') return serve(JSON.parse(only[0]));
  const T = path.join(W, `${MODE}-${process.pid}`); fs.mkdirSync(T, { recursive: true });
  try { await { files, pages, route: (t) => pages(t, 1), studio, update, limit, notify, error, compat, keep }[MODE](T); } catch (e) { ng++; say('ERR 途中で止まった: ' + e.stack); }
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
| T-03 | `git -C $R diff 61478ea -- '*.test.js' '*.test.cjs'` を見る | 期待値の変更は、docs と CHANGELOG に書いた動きだけ |
| T-04 | `cd $R/engine && node --test tests/server/{secret_names_unit,dot_names,private_values,password_update}.test.js tests/integration/private_values_build.test.js` | すべて成功。この表に無い細かい規則（同時の要求でも 10 回を超えないこと、名前の比べ方、`data-t-shown` を自分で書いて送った場合など）は、これらで確かめる |
| T-05 | `docs/ja` と `docs/en` の変更箇所と、`CHANGELOG.md` の英語・日本語を比べる | 同じ内容 |

## 9. 確かめないもの

- Windows・macOS（大文字と小文字を区別しないファイルシステム、短い名前、本物の「使用中」のエラー）。
- 本物の SSH サーバー・メールサーバー・Webhook の送り先（送る内容だけを確かめる）、MySQL などの外部データベース。
- 静的なホストでの `.well-known` の配信。

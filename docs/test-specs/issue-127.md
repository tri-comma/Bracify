# テスト仕様書: 独自のエラーページ（`404.html`・`500.html`）と `data-t-required`（#127）

## 1. 目的と対象

見つからないページとデータの無いページが、サーバー・静的な書き出し・ローカルモードで仕様どおりに扱われること、障害のときに正しいページを 404 にしないこと、エラーページから内部の情報や管理者専用ページの内容が分からないこと、どちらの機能も使わないプロジェクトの動きが変わらないことを確かめる。

- 期待結果のもと: 合意済みの仕様（以下「仕様」。節番号は仕様のもの）と、この PR の `docs/ja/`。実装からは作っていない。
- 対象外: 静的書き出しの対象ファイルについての別の課題、`/blog/` での `index.html` の補完、ローカルモードの `<head>` の連鎖の解決。

## 2. 前提

### 2.1 環境と準備

Node.js 20 以上、`npm install` 済み、Playwright（Chromium。どのフォルダからでも `require('playwright')` で使えること）。コマンドは bash。プロジェクトはリポジトリの外の一時フォルダに作り、ポートは空きを自動で選ぶ。

```bash
export R=/home/user/bracify-127                 # 確かめる版
export MD=$R/docs/test-specs/issue-127.md
export W=$(mktemp -d) BASE; BASE=$W/base; mkdir $BASE    # 変更前の版（ed3a68d）
git -C $R archive ed3a68d | tar x -C $BASE
mkdir $BASE/node_modules && ln -s $R/node_modules/* $BASE/node_modules/ && rm $BASE/node_modules/@bracify    # 外のパッケージだけを共有する（消すのはリンク）
mkdir $BASE/node_modules/@bracify && ln -s $BASE/{cli,engine,gui} $BASE/node_modules/@bracify/
[ "$(readlink -f $BASE/node_modules/@bracify/engine)" = "$(readlink -f $BASE/engine)" ] && echo "変更前の版: OK"    # CLI も変更前のエンジンを読む
awk '/^```js t127.cjs$/{f=1;next} /^```$/{f=0} f' $MD > $W/t127.cjs; node --check $W/t127.cjs
```

`変更前の版: OK` と出なければ、K と G-06 を始めない（変更前の版が今の版のエンジンを読むと、結果が変わる）。`node_modules` の隠しフォルダ（`.bin` など）は要らない。

### 2.2 確認用スクリプト

2.4 の `t127.cjs` は、3 章の表を読んで実行する。モードは独立しているので並行に動かせる。1 本は 1 分以内（`old` だけは、変更前の版で表示を待ち切るテストがあるので 1〜2 分）に終わり、起動したサーバーとブラウザは自分で止める。

```bash
run() { for m in "$@"; do timeout 240 node $W/t127.cjs $m > $W/$m.log 2>&1 & done; wait; for m in "$@"; do grep -E '^NG|^ERR| (OK|NG)$' $W/$m.log || echo "ERR $m"; done; }
run http table local          # A・C・D・E: 386 ／ B（サーバーと CLI）: 192 ／ B（ローカルモード）と H: 93
run web static studio compat  # F: 15 ／ I: 25 ／ J: 9 ／ K-01〜K-03: 69
run old guard                 # G-06: 19 ／ G-07: 23
rm -rf $W                   # すべて終わってから
```

- 合格: 各モードの最後の行が `http: 386 / 386 OK` のように、上のコメントの数（確かめる回数）で終わり、`NG` と `ERR` の行が無い。数が少なければ、動いていない項目がある。`NG` の行には項目 ID・実際の結果が出る。すべての結果は `$W/モード.log` にある。
- 1 項目だけ動かすときは ID の先頭を付ける: `node $W/t127.cjs table B-03`。
- 手で確かめるときは `node $W/t127.cjs keep` を実行する。テストデータのサイトを `$W/keep` に作り、開発モードで起動して URL を表示する（Ctrl+C で止まる）。

### 2.3 表の記号

| 記号 | 期待結果 |
|---|---|
| `P404` | ステータス 404。本文は `404.html`（タイトル `E404`）。`Cache-Control: no-store`、`Vary` に `Cookie`。`<meta name="robots" content="noindex">` があり、`data-t-required` は残らない |
| `NF` | ステータス 404。本文は `Not Found` の 9 文字だけ |
| `P500` | ステータス 500。本文は `500.html`（タイトル `E500`）。`Cache-Control: no-store`、`noindex` あり |
| `ISE` | ステータス 500。本文は `Internal Server Error` だけ |
| `303 /x`・`200 文字` | そのステータスで、`Location` が `/x` で始まる／本文にその文字がある |

HEAD では、同じステータスとヘッダーで、本文が 0 バイトであることを確かめる。`Accept` を書いていない要求は、`Accept` ヘッダーを送らない。

テストデータは `t127.cjs` の `site()` が作る。`books` は 3 件（`id` 1〜3。2 の作者は `authors` に無い）、`site` は 1 件だけのデータ、`empty` は `[]`、`one` は `{}`、`nofile` はファイルなし、`bad` は壊れた JSON で取り込み済みのデータもない、`bad2` は壊れた JSON だが取り込み済みのデータ（`id` 1）がある、`boom` は読むと必ずデータベースのエラーになる。名前に `T127-OUTSIDE` を含む URL は、ページの描画の外で例外になる。`rt_ok` は開ける別の SQLite（0 件）、`rt_dir` は開けない SQLite、`rt_my` はドライバーの無い `mysql`、`rt_data` は開けない SQLite に振り分けたが内蔵の DB に 1 件残っているデータ。

### 2.4 t127.cjs

```js t127.cjs
const fs = require('fs'), path = require('path'), http = require('http'), net = require('net'), { spawn, spawnSync } = require('child_process');
const { R, W, MD, BASE } = process.env, [, , MODE, ...only] = process.argv, E = process.env.T_ENGINE || R;
const { JSDOM } = require(R + '/node_modules/jsdom'), sqlite3 = require(R + '/node_modules/sqlite3');
const say = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const write = (d, f, s) => { const p = path.join(d, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const read = (d, f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return ''; } };
const dom = (h) => new JSDOM(h).window.document;

// ---- サーバーの子プロセス（1 つのプロセスで開けるプロジェクトは 1 つ）
async function serve(o) {
  if (!o.dev && !o.studio) process.env.BRACIFY_ADMIN_PASSWORD = 'password-1234';
  const db = require(E + '/engine/server/db/index.cjs'), find = db.find;
  db.find = (e, ...a) => { say('FIND ' + e); if (e === 'boom') throw new Error('T127-SECRET'); return find(e, ...a); };
  const s = new (require(E + '/engine/server/index.cjs'))(0, say, o.studio ? { sqlite3, manageProjects: true } : { sqlite3, dev: !!o.dev, publicMinMs: 0 });
  s.feedOptions = { isAllowedAddress: () => true };
  const get = s.getRenderer.bind(s); // T127-THROW と書いたページの描画を失敗させる
  s.getRenderer = async () => { const r = await get(); return { ...r, processHTML: (h, ...a) => { if (h.includes('T127-THROW')) throw new Error('T127-SECRET'); return r.processHTML(h, ...a); } }; };
  const find1 = s.locateProjectFile.bind(s); s.locateProjectFile = (p) => { if (p.includes('T127-OUTSIDE')) throw new Error('T127-SECRET'); return find1(p); }; // ページの描画の外で例外にする
  if (o.root) await s.setCurrentProjectPath(o.root);
  say('PORT ' + await s.start());
  process.on('SIGTERM', () => s.stop().catch(() => { }).then(() => process.exit(0)));
}
const kids = new Set();
process.on('exit', () => { for (const k of kids) k.kill('SIGTERM'); });
function boot(o, engine = R) {
  const k = spawn(process.execPath, [__filename, 'serve', JSON.stringify(o)], { env: { ...process.env, T_ENGINE: engine } }), s = { log: '' }; kids.add(k);
  s.stop = () => new Promise((r) => { if (k.exitCode !== null) return r(); k.on('exit', r); k.kill('SIGTERM'); }).then(() => kids.delete(k));
  return new Promise((ok, ng) => {
    const on = (d) => { s.log += d; const m = !s.port && /PORT (\d+)/.exec(s.log); if (m) { s.port = +m[1]; s.url = 'http://localhost:' + s.port; ok(s); } };
    k.stdout.on('data', on); k.stderr.on('data', on); k.on('exit', () => ng(new Error('サーバーが起動しない\n' + s.log)));
  });
}
// パスを書いたまま送る
const req = (s, method, p, headers = {}, body = '') => new Promise((ok, ng) => {
  const q = http.request({ port: s.port, method, path: p, agent: false, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (r) => {
    const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => ok({ s: r.statusCode, h: r.headers, b: Buffer.concat(c).toString() }));
  }); q.on('error', ng); q.end(body);
});
const form = (s, p, fields, referer, cookie = '') => req(s, 'POST', p, { 'Content-Type': 'application/x-www-form-urlencoded', Origin: s.url, Referer: s.url + referer, Cookie: cookie }, String(new URLSearchParams(fields)));
const inputs = (f) => Object.fromEntries([...f.querySelectorAll('input')].map((i) => [i.name, i.value])); // 隠し項目も含む
const cookieOf = (r) => (r.h['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
const login = async (s) => ({ Cookie: cookieOf(await form(s, '/_sys/auth/login', { password: 'password-1234' }, '/')) });

const chrome = () => require('playwright').chromium.launch();

// ---- 結果
let ng = 0, n = 0;
const picked = (id) => !only.length || only.some((p) => id.startsWith(p));
const ok = (id, cond, got = '') => { if (!picked(id)) return; n++; if (!cond) ng++; say(`${cond ? 'ok' : 'NG'} ${id} ${cond ? '' : typeof got === 'string' ? got.slice(0, 300) : JSON.stringify(got).slice(0, 300)}`); };
const brief = (r) => `${r.s} ${r.h.location || ''} ${(/<title>(.*?)<\/title>/.exec(r.b) || [0, r.b.slice(0, 60)])[1]} [${r.h['cache-control'] || ''}]`;
function is(r, want, head) {
  const page = (st, t) => r.s === st && /no-store/.test(r.h['cache-control'] || '') && (head ? r.b === '' : r.b.includes(`<title>${t}`) && /name="robots" content="noindex"/.test(r.b) && !r.b.includes('data-t-required'));
  const text = (st, t) => r.s === st && r.b === (head ? '' : t);
  if (want === 'P404') return page(404, 'E404') && /cookie/i.test(r.h.vary || '');
  if (want === 'P500') return page(500, 'E500');
  if (want === 'NF') return text(404, 'Not Found');
  if (want === 'ISE') return text(500, 'Internal Server Error');
  const [, st, t = ''] = /^(\d{3}) ?(.*)$/.exec(want);
  return r.s === +st && (head ? r.b === '' : st[0] === '3' ? (r.h.location || '').startsWith(t) : r.b.includes(t));
}
const table = (letter) => fs.readFileSync(MD, 'utf8').split('\n').map((l) => l.split('|').map((c) => c.trim())).filter((c) => new RegExp(`^${letter}-\\d+$`).test(c[1])).filter((c) => picked(c[1]));
const ticks = (c) => [...c.matchAll(/`([^`]*)`/g)].map((m) => m[1]), queries = (c) => c[4].split('<br>').map((x) => ticks(x)[0] || '');

// ---- テストデータ
const page = (title, head, body) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>${title}</title><link rel="stylesheet" href="style.css">${head}<script src="bracify.js"></script></head>
<body data-t-include="_parts/layout.html"><div data-t-content="main"><h1>${title}</h1>${body}</div></body></html>`;
const up = (h) => h.replace('"style.css"', '"../style.css"').replace('"bracify.js"', '"../bracify.js"'); // 1 段下のフォルダのページ
const REDIRECTS = ['thanks.html', './thanks.html', '../thanks.html', '/thanks.html', '?done=1', '#done', 'https://example.com/thanks.html', 'mailto:a@example.com', ''];
const E404 = page('E404', '', `<a id="home" href="index.html">トップ</a><a id="sub" href="blog/page.html">記事</a><a id="jump" href="#menu">メニュー</a><a id="jq" href="#{?h}">h</a><p id="q">{?id}</p><p id="site">{site.name}</p>
${REDIRECTS.map((v) => `<form class="r" method="POST" action="/_sys/data/other.json" data-t-redirect="${v}" data-t-confirm="${v}"></form>`).join('')}`);
const E500 = page('E500', '', '<a id="home" href="index.html">トップ</a><a id="jump" href="#menu">メニュー</a><p id="q">{?id}</p><p id="site">[{site.name}]</p>');
const src = (s) => { // 3.2 の書き方 → 要素
  const [spec, at = ''] = s.split(' @'), [, mark, name, href] = /^(!{0,2})(\w+)=(.*)$/.exec(spec), [, where, , c] = /^(\w*)(=(.*))?$/.exec(at);
  const h = href === 'FEED' ? 'http://127.0.0.1:1/feed.xml' : href.includes('/') ? href : href.replace(/^\w+/, '_sys/data/$&.json');
  const link = `<link data-t-source="${name}"${h ? ` href="${h.replace(/&/g, '&amp;')}"` : ''}${['', ' data-t-required', ' data-t-required="false"'][mark.length]}${/if$/.test(where) ? ` data-t-if="${c}"` : ''}>`;
  return { where: { '': 'head', if: 'head', part: 'part', dyn: 'dyn' }[where] || 'body', link: where === 'wrap' ? `<div data-t-if="${c}">${link}</div>` : where === 'list' ? `<div data-t-list="l">${link}</div>` : link };
};
async function site(d, o = {}) {
  const w = (f, s) => write(d, f, s), { e404 = E404, e500 = E500 } = o;
  w('style.css', 'body{color:rgb(1,2,3)}'); fs.copyFileSync(R + '/engine/lib/engine.cjs', d + '/bracify.js'); w('mail.pdf', 'x');
  w('_parts/layout.html', `<link data-t-source="site" href="_sys/data/site.json?_limit=1"><nav id="menu">menu</nav><div data-t-content="main"></div><footer>{site.name}<form id="contact" method="POST" action="/_sys/data/msgs.json" data-t-access="public" data-t-redirect="thanks.html"><input name="name" required><button>送る</button></form></footer>`);
  w('_parts/admin.html', '<!DOCTYPE html><html><head><meta name="bracify-access" content="admin"></head><body><div data-t-content="main"></div></body></html>');
  w('_parts/meta-p.html', '<meta name="bracify-access" content="admin">');
  w('index.html', page('INDEX', '', '<a id="page" href="blog/page.html">p</a><a id="nope" href="nope.html">n</a><a id="b1" href="book.html?id=1">1</a><a id="b999" href="book.html?id=999">2</a><a id="adm" href="admin.html">a</a><a id="run" href="run.html?id=999">r</a><a id="srch" href="search.html">s</a><a id="x" href="blog/x.html">x</a>'));
  w('blog/page.html', up(page('BLOG', '', '<a id="next" href="next.html">次</a>'))); w('blog/next.html', up(page('NEXT', '', 'n'))); w('blog/x.html', up(page('X', '', '<form id="f"><input name="q" value="猫"></form><p id="q">{?q}</p><a href="y.html">y</a><a href="../index.html">i</a><a href="日本語.html">日</a><a href="item.html?id=9">9</a><a href="missing.html">m</a><a href="../none.html">n</a><a href="%zz.html">z</a>'))); for (const f of ['y', '日本語', 'item']) w(`blog/${f}.html`, up(page('Y', '', ''))); w('blog/404.html', up(page('BLOG404', '', 'ふつうのページ')));
  const book = '<link data-t-source="book" href="_sys/data/books.json?id={?id}&amp;_limit=1" data-t-required>';
  w('book.html', page('BOOK', book, '<p id="t">{book.title}</p>')); w('shop/item.html', up(page('BOOK', book, '<p>{book.title}</p>')));
  w('run.html', page('RUN', '', book + '<script>window.__ran = 1</script>')); w('shop/err.html', up(page('PAGE', '<link data-t-source="x" href="_sys/data/boom.json?id=1" data-t-required>', '')));
  w('admin.html', page('ADMIN', '<meta name="bracify-access" content="admin">' + book, '{book.title}'));
  w('dynadmin.html', page('DYN', book, '<div data-t-include="_parts/meta-{book.kind}.html"></div>'));
  w('login.html', page('LOGIN', '', '')); w('thanks.html', page('THANKS', '', '')); w('throw.html', page('PAGE', '', 'T127-THROW'));
  w('confirm.html', page('CONFIRM', '', '<p>{_sys.form.name}</p>')); w('search.html', page('SEARCH', '', '<form id="f"><input name="q" value="猫"><button>検索</button></form><p id="q">{?q}</p>'));
  w('s1.html', page('S1', '<link data-t-source="b" href="_sys/data/books.json?id=1" data-t-required data-t-if="_sys.query.x">', '<a id="s2" href="s2.html">2</a>')); w('s2.html', page('S2', '<link data-t-source="b" href="_sys/data/books.json?id=999">', ''));
  w('.env', 'T127-ENV=1'); w('.git/config', 'T127-GIT');
  if (e404) w('404.html', e404); if (e500) w('500.html', e500);
  const J = (f, v) => w(`_sys/data/${f}.json`, typeof v === 'string' ? v : JSON.stringify(v));
  J('books', [{ id: '1', title: '本A', author_id: 'a1', kind: 'p' }, { id: '2', title: '本B', author_id: 'zz', kind: 'p' }, { id: '3', title: '本C', author_id: 'a1', kind: 'p' }]);
  J('authors', [{ id: 'a1', name: '作者甲' }]); J('site', { name: 'サイト名甲', part: 'p' }); J('empty', []); J('one', {}); J('msgs', []); J('bad', '{broken'); J('bad2', [{ id: '1', title: '前のデータ' }]); J('rt_data', [{ id: '1', book_id: '999' }]);
  for (const [f, s] of Object.entries(o.files || {})) w(f, s);
  if (o.rows) for (const c of table('B')) {
    const at = { head: '', body: '', part: '', dyn: '' };
    for (const s of ticks(c[3])) { if (s[0] === '<') { at.body += s; continue; } const x = src(s); at[x.where] += x.link; }
    let body = at.body + '<p>MARK</p>';
    if (at.part) { w(`_parts/${c[1]}.html`, at.part); body = `<div data-t-include="_parts/${c[1]}.html"></div>` + body; }
    if (at.dyn) { w(`_parts/${c[1]}-p.html`, at.dyn); body = `<div data-t-include="_parts/${c[1]}-{s.part}.html"></div>` + body; }
    w(c[1] + '.html', page('PAGE', at.head, body));
  }
  if (o.data === false) return d;
  const log = console.log; console.log = () => { }; const db = require(R + '/engine/server/db/index.cjs'); db.setDriver(sqlite3);
  const m = await db.openProject(d); // 取り込み → ファイルを壊す → 振り分けの設定
  const lite = (t, storage) => ({ target_entity: t, engine: 'sqlite', option: { storage } });
  await m.projectDB.saveConfig('db', [lite('rt_ok', d + '-ok.db'), lite('rt_dir', d + '/_parts'), lite('rt_data', d + '/_parts'), { target_entity: 'rt_my', engine: 'mysql', option: { host: '127.0.0.1', port: 1 } }]);
  await m.close(); console.log = log; J('bad2', '[{"id":"1",'); return d;
}
const cli = (d, out, e = R) => { const r = spawnSync('node', [e + '/cli/index.js', d, out], { encoding: 'utf8' }); return { code: r.status, log: r.stdout + r.stderr }; };

// ---- A・C・D・E
async function httpMode(T) {
  const full = await site(T + '/full'), bare = await site(T + '/bare', { e404: null, e500: null }); fs.rmSync(bare + '/login.html');
  const [P, D, bP, bD, none] = await Promise.all([{ root: full }, { root: full, dev: 1 }, { root: bare }, { root: bare, dev: 1 }, {}].map((o) => boot(o)));
  const deep = async (p, s = P) => dom((await req(s, 'GET', p)).b), href = (x, q) => x.querySelector(q)?.getAttribute('href');
  const part = async (k, fn) => { try { await fn(); } catch (e) { ng++; say(`NG ${k} の途中で止まった: ${e.stack}`); } }; // 1 つの節が止まっても、次の節は動かす
  const sys = '<i id="role">{_sys.user.role}</i><i id="today">{_sys.today}</i><i id="now">{_sys.now}</i></h1>', tmp = '<link data-t-source="t" href="_sys/data/tmp.json?id={?id}&amp;_limit=1" data-t-required>', del = (x) => `<form method="POST" action="/_sys/data/tmp.json?id={?id}&amp;_method=DELETE"${x}></form>`;
  const conf = await boot({ root: await site(T + '/conf', { files: { '404.html': E404.replace('</h1>', sys + '<form id="c" method="POST" action="/_sys/data/msgs.json" data-t-access="public" data-t-confirm="confirm.html"><input name="name"></form>'), '500.html': E500.replace('</h1>', sys),
    '_sys/data/tmp.json': '[{"id":"1"},{"id":"2"}]', 'del1.html': page('DEL', tmp, del('')), 'del2.html': page('DEL', tmp, del(' data-t-redirect="list.html"')), 'list.html': page('LIST', '', '') } }) }), cck = await login(conf);
  await part('A', async () => {
  for (const c of table('A')) for (const [s, want, m] of [[P, c[3], '本番'], [D, c[3], '開発'], [bP, c[4], '本番・なし'], [bD, c[4], '開発・なし']]) for (const q of ticks(c[2])) {
    const [, method, p, , accept, , kb] = /^(\w+) (\S+)( \[(.*?)\])?( \+(\d+)KB)?$/.exec(q), r = await req(s, method, p, accept ? { Accept: accept } : {}, kb ? 'x'.repeat(kb * 1024) : '');
    ok(c[1], is(r, ticks(want)[0], method === 'HEAD'), `${m} ${q} → ${brief(r)}`);
  }
  for (const [m, p] of [['GET', '/missing.html'], ['GET', '/'], ['GET', '/a.png'], ['POST', '/x']]) ok('A-21', is(await req(none, m, p), 'NF'), m + p);
  const ln = await site(T + '/ln', { e404: null, files: { '_parts/e.html': E404 } }); fs.symlinkSync('_parts/e.html', ln + '/404.html'); const L = await boot({ root: ln }); for (const p of ['/missing.html', '/404.html']) ok('A-22', is(await req(L, 'GET', p), 'NF'), p);
  for (const [i, u, st] of [['A-23', '/missing.html', 404], ['A-24', '/shop/err.html', 500]]) for (const [k, role] of [[{}, ''], [cck, 'admin']]) {
    const r = await req(conf, 'GET', u + '?id=%3Cb%3ET127%3C/b%3E', k), d = dom(r.b), t = (x) => d.querySelector(x)?.textContent;
    ok(i, r.s === st && t('#role') === role && /^\d{4}-\d\d-\d\d$/.test(t('#today')) && /^\d{4}-\d\d-\d\d.*\d\d:\d\d/.test(t('#now')) && t('#q') === '<b>T127</b>' && !d.querySelector('#q b') && !r.b.includes('<b>T127'), `${brief(r)} ${t('#role')} ${t('#today')} ${t('#now')} ${t('#q')}`);
  }
  for (const [i, u, to, w] of [['A-25', '/del1.html?id=1', '/del1.html?id=1', 'P404'], ['A-26', '/del2.html?id=2', '/list.html', '200 LIST']]) {
    const f = dom((await req(conf, 'GET', u, cck)).b).querySelector('form[action*=DELETE]'), r = await form(conf, f.getAttribute('action'), inputs(f), u, cck.Cookie); ok(i, r.h.location === to && is(await req(conf, 'GET', r.h.location || '/none', cck), w), brief(r));
  }
  if (process.platform === 'linux') { // 大文字小文字を区別するファイルシステム
    const U = await boot({ root: await site(T + '/upper', { e404: null, e500: null, files: { '404.HTML': E404, '500.HTML': E500, 'EMPTY.HTML': read(full, 'book.html') } }) });
    for (const [m, u, w] of [['GET', '/missing.html', 'NF'], ['GET', '/404.HTML', 'NF'], ['GET', '/EMPTY.HTML?id=999', 'NF'], ['GET', '/EMPTY.HTML?id=1', '200 本A'], ['GET', '/throw.html', 'ISE']]) ok('A-27', is(await req(U, m, u), w), `${u} → ${brief(await req(U, m, u))}`);
    const U2 = await boot({ root: await site(T + '/upper2', { e500: null, files: { '500.HTML': E500 } }) }); for (const [s, w] of [[U, 'NF'], [U2, 'P404']]) { const x = await req(s, 'GET', '/500.HTML'); ok('A-28', is(x, w), `${w} → ${brief(x)}`); }
  }
  });
  await part('C', async () => { // 500
  let r = await req(P, 'GET', '/shop/err.html?id=T5'); let d = dom(r.b);
  ok('C-01', is(r, 'P500') && d.querySelector('#site').textContent === '[]' && !/[{}]/.test(d.querySelector('footer').textContent) && d.querySelector('#q').textContent === 'T5', brief(r) + d.querySelector('footer')?.textContent);
  ok('C-02', !/data-t-source|T127-SECRET|boom|サイト名甲/.test(r.b + JSON.stringify(r.h)) && P.log.includes('T127-SECRET'), 'エラーの内容');
  await sleep(100); let at = P.log.length; await req(P, 'GET', '/index.html'); await sleep(100); ok('C-03', P.log.slice(at).includes('FIND site'), '読み取りの記録が働いていない'); at = P.log.length; r = await req(P, 'GET', '/500.html'); await sleep(100);
  ok('C-03', r.s === 200 && /<title>E500/.test(r.b) && /content="noindex"/.test(r.b) && !P.log.slice(at).includes('FIND '), brief(r) + P.log.slice(at));
  for (const [s, w] of [[P, 'P500'], [D, 'P500'], [bP, 'ISE'], [bD, 'ISE']]) { ok('C-04', is(await req(s, 'GET', '/throw.html'), w), w); ok('C-04', is(await req(s, 'HEAD', '/throw.html'), w, 1), 'HEAD ' + w); }
  const reason = /\[Bracify\] 404: \/book\.html\?id=999.*book/, reason5 = /\[Bracify\] 500: \/shop\/err\.html.*"x" could not be read/;
  await req(P, 'GET', '/book.html?id=999'); await req(D, 'GET', '/book.html?id=999'); await sleep(100); ok('C-05', reason.test(P.log) && reason.test(D.log) && reason5.test(P.log), 'ログの理由');
  for (const [s, w] of [[P, 'P500'], [D, 'P500'], [bP, 'ISE']]) for (const [m, p, accept, want] of [['GET', '/T127-OUTSIDE.html', '', w], ['GET', '/T127-OUTSIDE.png', 'text/html', w], ['GET', '/T127-OUTSIDE.png', '*/*', 'ISE'], ['POST', '/T127-OUTSIDE.html', 'text/html', 'ISE']]) { r = await req(s, m, p, accept ? { Accept: accept } : {}); ok('C-09', is(r, want) && !(r.b + JSON.stringify(r.h)).includes('T127-SECRET'), `${m} ${p} ${brief(r)}`); }
  });
  await part('D', async () => { // 深い URL
  let r, d;
  for (const p of ['/missing.html', '/book.html?id=999', '/404.html']) { d = await deep(p); ok('D-01', d.title === 'E404' && !d.querySelector('base') && href(d, '#jump') === '#menu' && d.querySelector('form.r').getAttribute('data-t-redirect') === 'thanks.html', p); }
  for (const [p, t] of [['/blog/old.html', 'E404'], ['/a/b/c', 'E404'], ['/blog/', 'E404'], ['/shop/item.html?id=999', 'E404'], ['/shop/err.html', 'E500']]) {
    d = await deep(p); const b = d.head.firstElementChild;
    ok('D-02', d.title === t && b?.tagName === 'BASE' && b.getAttribute('href') === '/' && b.hasAttribute('data-t-base') && d.querySelectorAll('base').length === 1, p + ' ' + b?.outerHTML); ok('D-03', href(d, '#jump') === p + '#menu', p + ' ' + href(d, '#jump'));
  }
  d = await deep('/blog/old.html?h=sec&t={?h}'); ok('D-04', href(d, '#jq') === '/blog/old.html?h=sec&t=%7B?h%7D#sec', href(d, '#jq'));
  const moved = ['/thanks.html', '/thanks.html', '/thanks.html', ...REDIRECTS.slice(3)];
  [...d.querySelectorAll('form.r')].forEach((f, i) => ['data-t-redirect', 'data-t-confirm'].forEach((a) => ok('D-05', f.getAttribute(a) === moved[i] && f.querySelector(`[name="${a}"]`).value === moved[i], `${a} ${REDIRECTS[i]} → ${f.getAttribute(a)}`)));
  for (const [id, s, sel, to, t] of [['D-06', P, '#contact', '/thanks.html', 'THANKS'], ['D-07', conf, '#c', '/confirm.html', 'T127-名前']]) {
    d = await deep('/blog/old.html', s); const f = inputs(d.querySelector(sel)); r = await form(s, '/_sys/data/msgs.json', { ...f, name: 'T127-名前' }, '/blog/old.html');
    const b = await req(s, 'GET', r.h.location || '/none', { Cookie: cookieOf(r) }); ok(id, r.h.location === to && b.s === 200 && b.b.includes(t), `${brief(r)} → ${brief(b)}`);
  }
  });
  await part('E', async () => { // 情報の漏れ
  let r, d;
  const norm = (x, p) => JSON.stringify([x.s, x.b.replaceAll(p, '*').replace(/v1\.\d+\.[\w-]+/g, 'TS'), Object.entries(x.h).filter(([k]) => !['date', 'etag'].includes(k)).map(([k, v]) => k + ':' + String(v).replaceAll(p, '*'))]);
  for (const s of [P, D, bP]) for (const [a, b] of [['/.env', '/.nop'], ['/.git/config', '/.got/config'], ['/%5fparts/layout.html', '/%5fparts/nolayo.html']]) for (const m of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const [x, y] = await Promise.all([req(s, m, a), req(s, m, b)]); ok('E-01', x.s === 404 && norm(x, a) === norm(y, b) && !x.b.includes('T127'), `${m} ${a}: ${brief(x)} / ${brief(y)}`);
  }
  for (const p of ['/_parts/', '/_sys/data/']) { const [x, y] = await Promise.all([req(P, 'GET', p + 'admin.html'), req(P, 'GET', p + 'nopex.html')]); ok('E-02', x.s === 403 && norm(x, 'admin') === norm(y, 'nopex'), brief(x)); }
  for (const [s, w] of [[P, '303 /login.html'], [bP, '401']]) { const [x, y] = [await req(s, 'GET', '/admin.html?id=001'), await req(s, 'GET', '/admin.html?id=999')]; ok('E-03', is(x, w) && norm(x, '001') === norm(y, '999'), `${brief(x)} / ${brief(y)}`); }
  let ck = await login(P); ok('E-03', is(await req(P, 'GET', '/admin.html?id=1', ck), '200 本A') && is(await req(P, 'GET', '/admin.html?id=999', ck), 'P404') && is(await req(D, 'GET', '/admin.html?id=999'), 'P404'), 'ログイン中と開発モード');
  ok('E-04', is(await req(P, 'GET', '/dynadmin.html?id=1'), '303 /login.html') && is(await req(P, 'GET', '/dynadmin.html?id=999'), 'P404'), '文書に書いた例外');
  const meta = '<meta name="bracify-access" content="admin">', lay = (t) => `<body data-t-include="_parts/admin.html"><div data-t-content="main"><title>${t}</title></div></body>`, dyn = (h) => h.replace('</h1>', '</h1><link data-t-source="k" href="_sys/data/books.json?id=1&amp;_limit=1"><div data-t-include="_parts/meta-{k.kind}.html"></div>');
  const adm = { ペ: [E404.replace('<title>', meta + '<title>'), E500.replace('<title>', meta + '<title>')], レ: [lay('E404'), lay('E500')], 部: [dyn(E404), E500.replace('</h1>', '</h1><div data-t-include="_parts/meta-{?m}.html"></div>')] };
  for (const [k, [e404, e500]] of Object.entries(adm)) {
    const root = await site(`${T}/adm${k.codePointAt(0)}`, { e404, e500 }), [s, v] = await Promise.all([boot({ root }), boot({ root, dev: 1 })]); ck = await login(s);
    for (const p of ['/missing.html', '/404.html', '/500.html?m=p', '/book.html?id=999']) ok('E-05', is(await req(s, 'GET', p), 'NF'), k + p);
    ok('E-05', is(await req(s, 'GET', '/throw.html?m=p'), 'ISE'), k + ' throw');
    for (const [srv, h] of [[s, ck], [v, {}]]) { const x = await req(srv, 'GET', '/missing.html', h), y = await req(srv, 'GET', '/throw.html?m=p', h); ok('E-06', x.s === 404 && x.b.includes('<title>E404') && y.s === 500 && y.b.includes('<title>E500'), `${k} ${brief(x)} / ${brief(y)}`); }
    await sleep(50); ok('E-06', /WARNING.*404\.html|404\.html.*WARNING/.test(v.log), k + ' 開発モードの警告'); await Promise.all([s.stop(), v.stop()]);
  }
  r = await req(P, 'GET', '/zzmark.html'); ok('E-07', is(r, 'P404') && !r.b.includes('zzmark'), 'パスが本文にある');
  for (const p of ['/zzmark.html', '/book.html?id=999']) { // 復元値は一度しか使えないので、送信からやり直す
    d = await deep(p); r = await form(P, '/_sys/data/msgs.json', { ...inputs(d.querySelector('#contact')), name: '', memo: 'T127-TYPED' }, p); const b = await req(P, 'GET', p, { Cookie: cookieOf(r) });
    ok('E-08', r.s === 303 && (r.h.location || '').startsWith(p) && /bracify_flash=[^;]/.test(cookieOf(r)) && is(b, 'P404') && !/T127-TYPED|"errors"|__flash/.test(b.b), brief(r) + brief(b));
  }
  });
  await part('C・D', async () => { // C-06〜08・D-08: 404.html・500.html の書き方を変えたサイト
  const v = async (name, e404, e500 = E500) => boot({ root: await site(`${T}/v${name}`, { e404, e500 }) }), head = (h) => E404.replace('<title>', h + '<title>');
  const [self, thr, own, tgt] = [await v(1, head('<link data-t-source="x" href="_sys/data/books.json?id=999" data-t-required><link data-t-source="y" href="_sys/data/boom.json" data-t-required>')), await v(2, E404 + 'T127-THROW', E500 + 'T127-THROW'), await v(3, head('<base href="/top/"><meta name="robots" content="all">')), await v(4, head('<base target="_top">'))];
  for (const p of ['/missing.html', '/404.html', '/book.html?id=999']) { ok('C-06', is(await req(self, 'GET', p), 'P404'), p); ok('C-07', is(await req(thr, 'GET', p), 'NF'), p); }
  ok('C-08', is(await req(thr, 'GET', '/throw.html'), 'ISE') && is(await req(thr, 'GET', '/'), '200 INDEX'), 'throw');
  let d = await deep('/a/b/c', own); ok('D-08', d.querySelectorAll('base').length === 1 && href(d, 'base') === '/top/' && href(d, '#jump') === '#menu' && [...d.querySelectorAll('[name=robots]')].map((m) => m.content).join() === 'all', d.head.innerHTML);
  d = await deep('/a/b/c', tgt); ok('D-08', href(d, 'base[data-t-base]') === '/' && !!d.querySelector('base[target="_top"]'), d.head.innerHTML);
  });
}
// ---- B（サーバー・CLI）
async function tableMode(T) {
  const root = await site(T + '/full', { rows: 1, files: { 'feed2.html': page('FEED2', src('!f=FEED').link, '') } }), out = T + '/out', [P, D] = await Promise.all([boot({ root }), boot({ root, dev: 1 })]), names = { 200: '200 MARK', 404: 'P404', 500: 'P500' };
  for (const c of table('B')) write(out, c[1] + '.html', 'STALE'); const { code, log } = cli(root, out); ok('B-00', code === 1, 'CLI の終了コード ' + code); // 失敗のページがあるので 1
  for (const c of table('B')) {
    const want = ticks(c[5])[0], f = c[1] + '.html';
    for (const s of [P, D]) for (const q of queries(c)) { const u = `/${f}${q ? '?' + q : ''}`, r = await req(s, 'GET', u); ok(c[1], is(r, names[want]) && !r.b.includes('data-t-required'), `${q} ${s === P ? '本番' : '開発'} ${want} → ${brief(r)}`); }
    if (want !== '200') { await sleep(20); ok(c[1], P.log.includes(`[Bracify] ${want}: /${f}`), 'ログの理由が無い'); }
    const w = c[6], h = read(out, f), skip = log.includes(`Skipped (no data for data-t-required): ${f}`), err = log.includes(`Error processing ${f}`);
    if (w === '出す') ok(c[1], h.includes('MARK') && !h.includes('data-t-required') && !skip && !err, `CLI skip=${skip} err=${err} ${h.slice(0, 20)}`);
    if (w === '出さない') ok(c[1], h === 'STALE' && skip && !err, `CLI skip=${skip} err=${err} ${h.slice(0, 20)}`);
    if (w === '失敗') ok(c[1], h === 'STALE' && !skip && err, `CLI skip=${skip} err=${err} ${h.slice(0, 20)}`);
  }
  for (const s of [P, D]) for (const u of ['/B-31.html', '/B-31.html?x=1', '/feed2.html']) await req(s, 'GET', u); await sleep(50);
  for (const [k, l] of [['本番', P.log], ['開発', D.log], ['CLI', log]]) { const m = l.split('\n').filter((x) => /data-t-required/.test(x) && /feed/.test(x) && !/feed2\.html/.test(x)); ok('B-31', m.length === 1, `${k} の警告が ${m.length} 回`); }
}
// ---- B（ローカルモード）・H
async function localMode(T) {
  const { bootLocal, until } = require(R + '/examples/tests/local-helpers.cjs'), full = await site(T + '/full', { rows: 1 }), bare = await site(T + '/bare', { e404: null, e500: null, rows: 1 });
  const self = await site(T + '/self', { e404: E404.replace('<title>', '<link data-t-source="x" href="_sys/data/books.json?id=999" data-t-required><title>') });
  console.warn = console.error = () => { };
  const open = async (id, root, page, query, fn, more = {}) => { if (!picked(id)) return; const p = bootLocal({ root, page, query, ...more }); const t = (x) => until(() => p.doc.title === x && (p.doc.body.textContent.includes(x) || x === 'PAGE'), 3000, x);
    try { if (more.connected !== false) await p.ready(); await fn(p, t); } catch (e) { ok(id, false, `${page} ${e.message} title=${p.doc.title}`); } finally { await sleep(20); p.cleanup(); } };
  for (const c of table('B')) if (c[7] !== '-') for (const q of queries(c)) await open(c[1], full, c[1] + '.html', q, async (p, t) => { if (c[7] === '404') await t('E404'); else await sleep(60); ok(c[1], p.doc.title === (c[7] === '404' ? 'E404' : 'PAGE') && p.doc.body.textContent.includes(c[7] === '404' ? 'E404' : 'MARK'), 'ローカル ' + p.doc.title); });
  const go = (p, id) => p.doc.getElementById(id).click(), H = (p) => p.win.history;
  await open('H-01', full, 'index.html', '', async (p, t) => {
    await sleep(50); const len = H(p).length; go(p, 'nope'); await t('E404'); ok('H-01', H(p).length === len + 1 && H(p).state?.path === 'nope.html' && p.doc.querySelector('#site').textContent === 'サイト名甲', H(p).state);
    await sleep(50); H(p).back(); await t('INDEX'); await sleep(50); H(p).forward(); await t('E404'); ok('H-02', true);
    await sleep(50); H(p).back(); await t('INDEX'); await sleep(50); go(p, 'b1'); await t('BOOK'); await sleep(50); H(p).back(); await t('INDEX'); await sleep(50); go(p, 'b999'); await t('E404');
    ok('H-03', H(p).state?.path === 'book.html?id=999' && p.win._sys.query.id === '999' && p.doc.querySelector('#q').textContent === '999', H(p).state);
    await sleep(50); H(p).back(); await t('INDEX'); await sleep(50); H(p).forward(); await t('E404'); ok('H-04', p.win._sys.query.id === '999', p.win._sys.query);
  });
  await open('H-05', full, 'index.html', '', async (p, t) => { go(p, 'run'); await t('E404'); await sleep(50); ok('H-05', p.win.__ran === undefined, '空のページのスクリプトが動いた'); });
  await open('H-06', bare, 'index.html', '', async (p) => { await sleep(50); const len = H(p).length; go(p, 'nope'); await sleep(100); ok('H-06', p.doc.title === 'INDEX' && H(p).length === len, p.doc.title); });
  await open('H-07', bare, 'B-03.html', '', async (p) => { await until(() => p.doc.title === 'Not Found', 3000, 'Not Found'); ok('H-07', p.doc.body.textContent.includes('Not Found') && !p.doc.body.textContent.includes('MARK'), p.doc.body.textContent); });
  for (const [page, q] of [['404.html', ''], ['book.html', 'id=999']]) await open('H-08', self, page, q, async (p, t) => { await t('E404'); await sleep(100); ok('H-08', p.doc.querySelectorAll('h1').length === 1, page); });
  await open('H-09', full, 'B-03.html', '', async (p) => { await sleep(150); ok('H-09', p.doc.title === 'PAGE', p.doc.title); }, { connected: false });
  await open('H-10', full, 's1.html', 'x=1', async (p, t) => { await sleep(50); go(p, 's2'); await t('S2'); await sleep(60); const l = p.doc.head.querySelector('[data-t-source="b"]'); ok('H-10', p.doc.title === 'S2' && !l.hasAttribute('data-t-required') && !l.hasAttribute('data-t-if'), l.outerHTML); });
  // H-12〜: 履歴と再読み込みを使うので Chromium の file:// で動かす。フォルダの選択だけを、実際のフォルダを読む部品に置き換える
  const { createFakeIndexedDB } = require(R + '/examples/tests/local-helpers.cjs'), { pathToFileURL } = require('url'), br = await chrome(), lone = T + '/lone'; write(lone, 'lone.html', read(full, 'blog/x.html').replace('../bracify.js', 'bracify.js').replace(' data-t-include="_parts/layout.html"', '')); fs.copyFileSync(full + '/bracify.js', lone + '/bracify.js');
  const tab = async (id, file, fn, slow = 0) => { if (!picked(id)) return; const p = await (await br.newContext()).newPage(); p.setDefaultTimeout(4000);
    await p.exposeFunction('__fs', async (f, dir) => { await sleep(slow); try { const st = fs.statSync(path.join(full, f)); return dir ? st.isDirectory() : st.isFile() ? fs.readFileSync(path.join(full, f), 'utf8') : null; } catch { return null; } });
    await p.addInitScript(`{ const H = (p, kind) => ({ kind, name: p.split('/').pop() || 'full', queryPermission: async () => 'granted', requestPermission: async () => 'granted', getFile: async () => { const t = await __fs(p, false); return { name: p, text: async () => t }; },
      getDirectoryHandle: async (n) => { if (await __fs(p + '/' + n, true)) return H(p + '/' + n, 'directory'); throw new Error('NotFoundError'); }, getFileHandle: async (n) => { if (await __fs(p + '/' + n, false) !== null) return H(p + '/' + n, 'file'); throw new Error('NotFoundError'); } });
      Object.defineProperty(window, 'indexedDB', { value: (${createFakeIndexedDB})({ root: H('', 'directory') }) }); window.showDirectoryPicker = async () => H('', 'directory'); }`);
    const t = (x) => p.waitForFunction((v) => document.title === v && document.querySelector('h1')?.textContent.trim().startsWith(v), x), ready = () => p.waitForSelector('#bracify-disconnect-btn', { state: 'attached' }).then(() => sleep(80));
    try { await p.goto(pathToFileURL(file).href); if (!slow) await ready(); await fn(p, t, ready); } catch (e) { ok(id, false, `${path.basename(file)} ${await p.title().catch(() => '')} ${e.message}`); } finally { await p.context().close(); } };
  const X = full + '/blog/x.html', ways = { 直接: [X, async () => { }], リンク: [full + '/index.html', async (p, t, ready) => { await p.click('#x'); await t('X'); await ready(); }], 再読み込み: [X, async (p, t, ready) => { await p.reload(); await ready(); }] }, a = (h) => `a[href="${h}"]`;
  for (const [w, [file, go]] of Object.entries(ways)) await Promise.all([
    ...['y.html', '../index.html', '日本語.html', 'item.html?id=9'].map((h) => tab('H-12', file, async (p, t, ready) => { await go(p, t, ready); await p.click(a(h)); await sleep(250); ok('H-12', await p.title() === 'X', `${w} ${h} → ${await p.title()}`); })),
    ...['missing.html', '../none.html'].map((h) => tab('H-13', file, async (p, t, ready) => { await go(p, t, ready); await p.click(a(h)); await t('E404'); ok('H-13', true); await ready(); await p.click('#home'); await t('INDEX').then(() => ok('H-14', true), async () => ok('H-14', false, `${w} ${h} → ${await p.title()}`)); })),
  ]);
  write(full, 'nocss.html', read(full, 'index.html').replace('<link rel="stylesheet" href="style.css">', '')); for (const f of ['index.html', 'nocss.html']) await tab('H-19', `${full}/${f}`, async (p, t, ready) => { await p.click('#nope'); await t('E404'); await ready(); const c = await p.evaluate(() => getComputedStyle(document.body).color); ok('H-19', c === 'rgb(1, 2, 3)', `${f} ${c}`); });
  await tab('H-18', X, async (p) => { await p.click(a('%zz.html')); await sleep(250); ok('H-18', await p.title() === 'X', await p.title()); });
  await tab('H-15', lone + '/lone.html', async (p) => { await p.click(a('missing.html')); await sleep(250); ok('H-15', await p.title() === 'X', await p.title()); });
  const send = async (p, t, name) => { await p.fill('#f [name=q]', '犬'); await p.press('#f [name=q]', 'Enter'); await p.waitForFunction(() => document.querySelector('#q')?.textContent === '犬'); await sleep(150); ok('H-16', await p.title() === name, `${name} → ${await p.title()}`); };
  for (const [name, f, id] of [['SEARCH', 'search.html', '#srch'], ['X', 'blog/x.html', '#x']]) await Promise.all([
    tab('H-16', `${full}/${f}`, (p, t) => send(p, t, name)), tab('H-16', `${full}/index.html`, async (p, t, ready) => { await p.click(id); await t(name); await ready(); await send(p, t, name); }), tab('H-16', `${full}/${f}`, async (p, t, ready) => { await p.reload(); await ready(); await send(p, t, name); }),
    tab('H-17', `${full}/${f}`, async (p) => { await p.waitForFunction(() => window.Bracify?.rootHandle, null, { polling: 5 }); await p.evaluate(() => { document.querySelector('#f [name=q]').value = '犬'; document.querySelector('#f').requestSubmit(); }).catch(() => { }); await p.waitForFunction(() => document.querySelector('#q')?.textContent === '犬'); await sleep(300); ok('H-17', await p.title() === name, `${name} → ${await p.title()}`); }, 60),
  ]);
  await br.close();
}
// ---- F・I（Chromium）
async function webMode(T) {
  const P = await boot({ root: await site(T + '/full') }), br = await chrome(), u = P.url;
  const tab = async (id, fn) => { if (!picked(id)) return; const p = await (await br.newContext()).newPage(); p.setDefaultTimeout(8000); p.st = {}; p.on('response', (r) => { if (r.request().resourceType() === 'document') p.st[new URL(r.url()).pathname] = r.status(); }); try { await fn(p); } catch (e) { ok(id, false, e.message); } finally { await p.context().close(); } };
  const t = (p, x) => p.waitForFunction((v) => document.title === v && document.readyState === 'complete', x), ev = (p, f, a) => p.evaluate(f, a);
  await Promise.all([
    tab('F-01', async (p) => { for (const [id, to] of [['nope', '/nope.html'], ['b999', '/book.html']]) { await p.goto(u + '/'); const len = await ev(p, () => history.length); await p.click('#' + id); await t(p, 'E404'); ok('F-01', new URL(p.url()).pathname === to && p.st[to] === 404 && await ev(p, () => history.length) === len + 1, p.url()); await p.goBack(); await t(p, 'INDEX'); await p.goForward(); await t(p, 'E404'); ok('F-02', new URL(p.url()).pathname === to, p.url()); } }),
    tab('F-03', async (p) => {
      await p.goto(u + '/a/b/c'); ok('F-03', p.st['/a/b/c'] === 404 && await ev(p, () => getComputedStyle(document.body).color) === 'rgb(1, 2, 3)', 'CSS');
      await p.click('#jump'); ok('F-03', p.url() === u + '/a/b/c#menu' && await p.title() === 'E404', p.url());
      await p.click('#sub'); await t(p, 'BLOG'); ok('F-04', p.url() === u + '/blog/page.html' && !await ev(p, () => document.querySelector('base')), p.url()); await p.click('#next'); await t(p, 'NEXT'); ok('F-04', p.url() === u + '/blog/next.html', p.url());
    }),
    tab('F-05', async (p) => { await p.goto(u + '/blog/old.html'); await p.fill('#contact [name=name]', '花子'); await p.click('#contact button'); await t(p, 'THANKS'); ok('F-05', p.url() === u + '/thanks.html' && p.st['/thanks.html'] === 200, p.url()); }),
    tab('F-06', async (p) => { await p.goto(u + '/search.html?q=x#menu'); await ev(p, () => { window.__spa = 1; }); await p.fill('#f [name=q]', '猫'); await p.click('#f button'); await p.waitForFunction(() => document.querySelector('#q').textContent === '猫'); ok('F-06', await ev(p, () => window.__spa) === 1 && new URL(p.url()).searchParams.get('q') === '猫' && new URL(p.url()).pathname === '/search.html', p.url()); }),
    tab('F-07', async (p) => { await p.goto(u + '/'); await ev(p, () => { window.__spa = 1; }); await p.click('#page'); await p.waitForFunction(() => document.title === 'BLOG'); ok('F-07', await ev(p, () => window.__spa) === 1, '同じサイトのリンクは SPA'); await p.goBack(); await p.waitForFunction(() => document.title === 'INDEX'); await p.click('#adm'); await p.waitForFunction(() => document.title === 'LOGIN');
      ok('F-08', await ev(p, () => window.__spa) === 1 && (await ev(p, () => history.state.path)).startsWith(u + '/login.html?next='), await ev(p, () => history.state)); await p.goBack(); await p.waitForFunction(() => document.title === 'INDEX'); await p.goForward(); await p.waitForFunction(() => document.title === 'LOGIN'); ok('F-08', true); }),
    tab('F-09', async (p) => { fs.copyFileSync(T + '/full/s2.html', T + '/full/gone.html'); await p.goto(u + '/gone.html'); await p.evaluate(() => Bracify.navigate('/index.html')); await p.waitForFunction(() => document.title === 'INDEX'); fs.rmSync(T + '/full/gone.html'); await p.goBack(); await t(p, 'E404'); ok('F-09', p.url() === u + '/gone.html', p.url()); await p.goForward(); await t(p, 'INDEX'); ok('F-09', p.url() === u + '/index.html', p.url()); }),
  ]); await br.close();
}
async function staticMode(T) {
  const files = { 'news.html': page('NEWS', '<link data-t-source="b" href="_sys/data/books.json?id=999" data-t-required>', ''), 'n.txt': 'x' };
  const d = await site(T + '/s', { files }), out = T + '/out'; write(out, 'news.html', 'STALE'); let { code, log } = cli(d, out);
  ok('I-01', code === 0 && log.includes('Skipped (no data for data-t-required): news.html') && read(out, 'news.html') === 'STALE' && !!read(out, 'n.txt') && !!read(out, 'book.html'), code + log);
  const h4 = read(out, '404.html'), h5 = read(out, '500.html'), d4 = dom(h4), d5 = dom(h5), first = d4.head.querySelector('script, link, style'); // 何かを読み込む前にある最初の要素
  ok('I-02', /content="noindex"/.test(h4) && first?.tagName === 'SCRIPT' && !first.src && Buffer.byteLength(h4.slice(0, h4.indexOf('charset='))) < 1000 && d4.querySelector('#site').textContent === 'サイト名甲' && !d4.querySelector('base'), h4.slice(0, 200));
  ok('I-03', /content="noindex"/.test(h5) && d5.querySelector('#site').textContent === '[]' && !/data-t-source|サイト名甲/.test(h5) && !h5.includes(first?.textContent || '\0'), h5.slice(0, 200)); ok('I-04', !/noindex/.test(read(out, 'blog/404.html')) && read(out, 'blog/404.html').includes('BLOG404'), 'blog/404.html');
  const all = fs.readdirSync(out, { recursive: true }).filter((f) => f.endsWith('.html')); ok('I-05', all.length > 10 && all.every((f) => !read(out, f).includes('data-t-required')), all.filter((f) => read(out, f).includes('data-t-required')).join());
  const meta = '<meta name="bracify-access" content="admin"><title>', a = await site(T + '/a', { e404: E404.replace('<title>', meta), e500: E500.replace('<title>', meta) }); cli(a, T + '/a-out'); ok('I-06', !fs.existsSync(T + '/a-out/404.html') && !fs.existsSync(T + '/a-out/500.html') && fs.existsSync(T + '/a-out/index.html'), '管理者専用');
  const o = await site(T + '/o', { e404: E404.replace('<title>', '<base href="/top/"><meta name="robots" content="all"><title>'), files: { 'm.html': page('M', '<link data-t-source="rt_dir" href="_sys/data/rt_dir.json" data-t-required>', '{rt_dir.0.name}MARK'), 'm2.html': page('M2', '<link data-t-source="bad" href="_sys/data/bad.json" data-t-required>', ''), 'mock-data.json': '{"rt_dir":[{"id":"1","name":"仮"}],"bad":[]}' } }); ({ log } = cli(o, T + '/o-out'));
  const d7 = dom(read(T + '/o-out', '404.html')); ok('I-07', d7.head.querySelectorAll('base').length === 1 && d7.querySelector('[name=robots]').content === 'all' && d7.querySelectorAll('[name=robots]').length === 1 && !(first && read(T + '/o-out', '404.html').includes(first.textContent)), d7.head.innerHTML); ok('I-08', read(T + '/o-out', 'm.html').includes('MARK') && !read(T + '/o-out', 'm2.html') && log.includes('Skipped (no data for data-t-required): m2.html') && !log.includes('Error processing m2.html'), 'mock-data.json: ' + log);
  const must = (h) => h.replace('<title>', '<link data-t-source="z" href="_sys/data/books.json?id=999" data-t-required><title>'), e = await site(T + '/e', { e404: must(E404), e500: must(E500) }), ex = cli(e, T + '/e-out');
  for (const [f, t] of [['404.html', 'E404'], ['500.html', 'E500']]) ok('I-10', read(T + '/e-out', f).includes(`<title>${t}`) && !new RegExp(`(Skipped|Error).*: ?${f}|Error processing ${f}`).test(ex.log.replace(/blog\/404\.html/g, '')), f + ex.log);
  if (process.platform === 'linux') {
    const mt = (h) => h.replace('<title>', meta), big = { '404.HTML': must(E404), '500.HTML': must(E500), 'NEWS.HTML': files['news.html'], 'OK.HTML': page('OK', '<link data-t-source="b" href="_sys/data/books.json?id=1" data-t-required>', '') };
    const g = await site(T + '/g', { e404: null, e500: null, files: big }), gx = cli(g, T + '/g-out'), g4 = read(T + '/g-out', '404.HTML'), g5 = read(T + '/g-out', '500.HTML');
    ok('I-11', /content="noindex"/.test(g4) && /content="noindex"/.test(g5) && !g5.includes('サイト名甲') && !/: (404|500)\.HTML/.test(gx.log.replace(/(Processed|Copied): .*/g, '')), gx.log.split('\n').filter((l) => /\.HTML/.test(l)).join(' ') + ` noindex=${/noindex/.test(g4)}・${/noindex/.test(g5)}`);
    ok('I-12', !fs.existsSync(T + '/g-out/NEWS.HTML') && gx.log.includes('Skipped (no data for data-t-required): NEWS.HTML') && read(T + '/g-out', 'OK.HTML').includes('<h1>OK') && !read(T + '/g-out', 'OK.HTML').includes('data-t-required'), gx.log);
    const q = await site(T + '/q', { e404: null, e500: null, files: { '404.HTML': mt(E404), '500.HTML': mt(E500) } }); cli(q, T + '/q-out'); ok('I-13', !fs.existsSync(T + '/q-out/404.HTML') && !fs.existsSync(T + '/q-out/500.HTML') && fs.existsSync(T + '/q-out/index.html'), '管理者専用の 404.HTML');
  }
  // 静的ホスト: 直下（/）とサブフォルダ（/repo/）。無いファイルは 404.html を 404 で返す
  const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }, host = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split('?')[0]).replace(/^\/repo\//, '/'), f = path.join(out, p === '/' ? 'index.html' : p), hit = f.startsWith(out) && fs.existsSync(f) && fs.statSync(f).isFile();
    r.writeHead(hit ? 200 : 404, { 'Content-Type': type[path.extname(hit ? f : '.html')] || type['.html'] }); r.end(q.method === 'HEAD' ? '' : fs.readFileSync(hit ? f : out + '/404.html'));
  }); await new Promise((r) => host.listen(0, r)); const br = await chrome();
  await Promise.all(['', '/repo'].flatMap((pre) => ['/nope.html', '/a/b/c', '/blog/old.html'].map(async (x) => {
    const p = await (await br.newContext()).newPage(), base = `http://localhost:${host.address().port}${pre}`, errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.setDefaultTimeout(8000);
    try { const r = await p.goto(base + x), g = await p.evaluate(() => ({ c: getComputedStyle(document.body).color, h: document.querySelector('#home').href, j: document.querySelector('#jump').href, e: !!window.Bracify }));
      ok('I-09', r.status() === 404 && g.c === 'rgb(1, 2, 3)' && g.h === base + '/index.html' && g.j === base + x + '#menu' && g.e && !errs.length, { x: pre + x, ...g, errs }); await p.click('#home'); await p.waitForFunction(() => document.title === 'INDEX'); ok('I-09', p.url() === base + '/index.html', p.url());
    } catch (e) { ok('I-09', false, pre + x + e.message); }
  }))); await br.close(); host.close(); host.closeAllConnections();
}
// ---- J（Studio の画面）
async function studioMode(T) {
  const st = T + '/studio', d = T + '/proj', out = T + '/export', P = (t, id) => page(t, `<link data-t-source="b" href="_sys/data/books.json?id=${id}" data-t-required>`, 'MARK');
  fs.cpSync(R + '/studio', st, { recursive: true, filter: (f) => !/studio[\\/]_sys/.test(f) }); await site(d, { files: { 'news.html': P('NEWS', 1), 'mine.html': P('MINE', 1), 'fail.html': P('FAIL', 1) } }); fs.rmSync(d + '/shop/err.html');
  const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }), S = await boot({ root: st, studio: 1 }), br = await chrome(), p = await br.newPage(); p.setDefaultTimeout(15000);
  try {
    ok('J-01', is(await req(S, 'GET', '/missing.html'), 'NF'), 'Studio 自身');
    await p.goto(S.url + '/project.html'); await p.fill('[name=name]', 'T127'); await p.fill('[name=path]', d); await p.fill('[name=port]', String(port)); await p.click('text=Save Project'); await p.waitForSelector('text=T127');
    const id = new URL(await p.locator('a', { hasText: 'Manage' }).first().evaluate((a) => a.href)).searchParams.get('id'); await p.click('button:has-text("Start")'); await p.waitForSelector('button:has-text("Stop")');
    const q = await br.newPage(); let r; for (let i = 0; i < 40 && !r; i++) r = await q.goto(`http://localhost:${port}/nope.html`).catch(() => sleep(250)); ok('J-02', r?.status() === 404 && await q.title() === 'E404', '存在しない URL');
    r = await q.goto(`http://localhost:${port}/book.html?id=999`); ok('J-02', r.status() === 404 && await q.title() === 'E404', '存在しない id'); r = await q.goto(`http://localhost:${port}/book.html?id=1`); ok('J-02', r.status() === 200 && await q.title() === 'BOOK', '存在する id');
    await p.reload(); await p.click('button:has-text("Stop")'); await p.waitForSelector('button:has-text("Start")');
    const exp = async () => { await p.goto(`${S.url}/export.html?project=${id}`); const before = await p.innerText('body'); await p.fill('[name=dir]', out); await Promise.all([p.waitForURL(/exported=/), p.click('button:text-is("Export")')]); return { before, after: await p.innerText('body'), count: +new URL(p.url()).searchParams.get('exported') }; };
    const count = () => fs.readdirSync(out, { recursive: true }).filter((f) => fs.statSync(path.join(out, f)).isFile()).length;
    let x = await exp(); const kind = (f) => x.before.split('\n').filter((l) => l.startsWith(f + ':')).map((l) => (/page address/.test(l) ? 'query' : /saves data/.test(l) ? 'form' : l)).join();
    ok('J-03', kind('news.html') === 'form' && kind('book.html') === 'form,query' && x.count === count() && !/data-t-required/.test(x.after) && fs.existsSync(out + '/404.html') && fs.existsSync(out + '/500.html'), `${x.count} / ${count()} ${kind('news.html')} ${x.after}`);
    write(d, 'news.html', P('NEWS', 999)); write(d, 'mine.html', P('MINE', 999)); write(d, 'fail.html', P('FAIL', 1).replace('_sys/data/', '_sys/date/')); fs.appendFileSync(out + '/mine.html', '<!-- 自分で直した -->'); const first = x.count; x = await exp();
    ok('J-04', x.after.includes('These pages have no data to show (data-t-required), so they were not exported: mine.html, news.html.'), x.after); ok('J-05', !fs.existsSync(out + '/news.html') && read(out, 'mine.html').includes('自分で直した'), 'news・mine');
    ok('J-06', /could not be made[^.]*[^:]*: fail\.html/.test(x.after) && read(out, 'fail.html').includes('MARK'), x.after); ok('J-07', x.count === first - 3, `${first} → ${x.count}`);
  } finally { await br.close(); await S.stop(); }
}
// ---- K（変更前との比較）
async function compatMode(T) {
  const real = fs.realpathSync, used = real(require('module').createRequire(BASE + '/cli/index.js').resolve('@bracify/engine')); ok('K-03', used.startsWith(real(BASE) + path.sep), '変更前の CLI が、変更前の版でないエンジンを読む: ' + used);
  const mk = (n) => site(T + n, { e404: null, e500: null }), [a, b] = [await mk('/new/p'), await mk('/old/p')], pages = ['index.html', 'blog/page.html', 'search.html', 'login.html', 'thanks.html', 'dynadmin.html'];
  for (const d of [a, b]) { fs.rmSync(d + '/_sys/data/bad.json'); for (const f of ['book.html', 'shop/item.html', 'run.html', 'admin.html', 'dynadmin.html', 's1.html']) write(d, f, read(d, f).replaceAll(' data-t-required', '')); fs.rmSync(d + '/shop/err.html'); fs.copyFileSync(R + '/engine/lib/engine.cjs', d + '/bracify.js'); }
  const [N, O, NP, OP] = await Promise.all([boot({ root: a, dev: 1 }), boot({ root: b, dev: 1 }, BASE), boot({ root: a }), boot({ root: b }, BASE)]), norm = (r) => JSON.stringify([r.s, r.b.replace(/v1\.\d+\.[\w-]+/g, 'TS'), r.h['cache-control'], r.h.vary, r.h.location]);
  for (const [n, o, k] of [[N, O, '開発'], [NP, OP, '本番']]) for (const u of [...pages.map((p) => '/' + p), '/', '/search.html?q=%E7%8C%AB', '/book.html?id=1', '/book.html?id=999', '/s1.html?x=1', '/admin.html?id=1', '/style.css', '/mail.pdf', '/_sys/data/books.json', '/%zz']) { const [x, y] = [await req(n, 'GET', u), await req(o, 'GET', u)]; ok('K-01', norm(x) === norm(y), `${k} ${u}: ${brief(x)} / ${brief(y)}`); }
  const json = { 'Content-Type': 'application/json' }, rec = JSON.stringify({ id: 'n1', title: '新' }); // 書き込みは最後に。本番の未ログインは拒否、開発は保存
  for (const [n, o, k] of [[NP, OP, '本番'], [N, O, '開発']]) for (const [t, f] of [['login', (s) => form(s, '/_sys/auth/login', { password: 'wrong' }, '/login.html')], ['POST', (s) => form(s, '/_sys/data/books.json', { id: 'n2', title: '新' }, '/index.html')], ['POST json', (s) => req(s, 'POST', '/_sys/data/books.json', json, rec)], ['PUT json', (s) => req(s, 'PUT', '/_sys/data/books.json?id=1', json, rec.replace('n1', '1'))], ['空の必須項目', async (s) => form(s, '/_sys/data/msgs.json', { ...inputs(dom((await req(s, 'GET', '/index.html')).b).querySelector('#contact')), name: '' }, '/index.html')]]) {
    const [x, y] = [await f(n), await f(o)], z = (r) => norm(r).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replaceAll(String(n.port), 'P').replaceAll(String(o.port), 'P'), why = { login: k === '本番' ? 'Wrong password' : 'No admin password', 空の必須項目: 'name' }[t] || ''; // 意図した理由で拒否されていること
    ok('K-01', z(x) === z(y) && decodeURIComponent(x.h.location || '').replace(/\+/g, ' ').includes(why && 'error=' + why), `${k} ${t}: ${brief(x)} / ${brief(y)}`);
  }
  for (const [m, u] of [['GET', '/missing.html'], ['POST', '/missing.html'], ['GET', '/no.png']]) { const [x, y] = [await req(N, m, u), await req(O, m, u)]; ok('K-02', is(x, 'NF') && y.s === 404 && y.b.includes('Cannot ' + m), `${brief(x)} / ${brief(y)}`); }
  await Promise.all([N, O, NP, OP].map((x) => x.stop())); for (const [e, d] of [[R, a], [BASE, b]]) ok('K-03', cli(d, d + '-out', e).code === 0, '終了コード');
  const z = (h) => h.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T'), list = (d) => fs.readdirSync(d + '-out', { recursive: true }).sort().join(); ok('K-03', list(a) === list(b) && list(a).includes('index.html'), 'ファイルの一覧');
  for (const f of list(a).split(',').filter((x) => /\.(html|css)$/.test(x))) ok('K-03', z(read(a + '-out', f)) === z(read(b + '-out', f)), f);
}
// ---- G-06・G-07（足した自動テスト）
const tests = (root, files, name) => new Promise((done) => { // 成功と失敗のテスト名。describe は数えない
  const k = spawn(process.execPath, ['--test', '--test-reporter=tap', ...(name ? ['--test-name-pattern', name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : []), ...files], { cwd: root }); let t = ''; kids.add(k); k.stdout.on('data', (d) => { t += d; });
  k.on('close', () => { kids.delete(k); const x = { pass: [], fail: [] }; for (const [, no, n, more] of t.matchAll(/^ *(not )?ok \d+ - (.*)\n *---\n([^]*?)\n *\.\.\.$/gm)) if (!/type: 'suite'/.test(more) && !/ # SKIP/.test(n) && !/\.test\.js$/.test(n)) x[no ? 'fail' : 'pass'].push(n); done(x); });
});
const added = () => spawnSync('git', ['-C', R, 'diff', '--name-only', '--diff-filter=A', 'ed3a68d', '--', 'engine/tests'], { encoding: 'utf8' }).stdout.split('\n').filter((f) => /\.test\./.test(f));
async function oldMode() {
  fs.cpSync(R + '/engine/tests', BASE + '/engine/tests', { recursive: true }); const x = await tests(BASE, added()), want = table('S').map((c) => ticks(c[2])[0]);
  for (const t of x.pass) ok('G-06', want.includes(t), '一覧に無いのに成功: ' + t); for (const t of want) ok('G-06', x.pass.filter((p) => p === t).length === 1, '成功しない: ' + t);
  const got = `成功 ${x.pass.length}・失敗 ${x.fail.length}`; ok('G-06', table('G').some((c) => c[1] === 'G-06' && c[3].includes(`「${got}」`)), '表の数と違う（動いていないテストがある）: ' + got); // 読み込みで止まったファイルを見つける
  say(x.pass.map((t) => '✔ ' + t).join('\n') + '\n' + got);
}
async function guardMode(T) { // 今の版の一時コピーで、守っている処理を外す
  const L = 'engine/lib/engine.cjs', S = 'engine/server/index.cjs', before = ['if (isStale()) return false;', ''], cut = [
    ['S-1', L, ['if (onFile || !isSameOrigin(url) ||', 'if (true ||']],
    ['S-2', S, ["return res.status(400).send('Bad Request');\n            }", "return this.notFound(req, res);\n            }"]], ['S-2', S, ["return res.status(403).send('Access Denied');", 'return this.notFound(req, res);']],
    ['S-2', S, ["res.status(st === 413 ? 413 :", 'res.status(st === 413 ? 404 :'], ["if (err && err.type === 'entity.too.large') return res.status(413)", "if (err && err.type === 'entity.too.large') return res.status(404)"]],
    ['S-2', S, ["return res.redirect(303, '/login.html?next='", "return res.redirect(302, '/login.html?next='"]], ['S-2', S, ['res.redirect(303, this.withError(back, message))', 'res.redirect(302, this.withError(back, message))']], ['S-2', S, ["const topName = loc.segments.length === 1 ? loc.segments[0].toLowerCase() : '';", 'const topName = loc.segments.at(-1).toLowerCase();']],
    ['S-3', L, ["return !!h && h.kind === 'file';\n        } catch (e) { return true; }", "return !!h && h.kind === 'file';\n        } catch (e) { return false; }"]],
    ['S-4', L, ['if (!shown) return true;', 'if (!shown) return false;']], ['S-5', L, ['if (isErrorPagePath(path)) return false;', '']],
    ['S-6', L, ['const sources = BracifyLib.rootHandle && !(', 'const sources = !(']],
    ['S-7', L, before, ['if (isStale()) return;\n\n        if (!html) {', 'if (!html) {']], ['S-8', L, before], ['S-9', L, ['if (generation !== navGeneration) return;', '']]];
  for (const d of ['engine', 'cli', 'studio', 'examples', 'package.json']) fs.cpSync(`${R}/${d}`, `${T}/${d}`, { recursive: true, filter: (f) => !/node_modules/.test(f.slice(R.length)) });
  const nm = '/node_modules/'; fs.mkdirSync(T + nm + '@bracify', { recursive: true }); for (const f of fs.readdirSync(R + nm)) if (!/^\.|^@bracify$/.test(f)) fs.symlinkSync(R + nm + f, T + nm + f); for (const f of ['engine', 'cli']) fs.symlinkSync(`${T}/${f}`, `${T}${nm}@bracify/${f}`);
  for (const c of table('S')) {
    const [file, t] = [ticks(c[3])[0], ticks(c[2])[0]], one = async () => { const x = await tests(T, added().filter((f) => f.endsWith(`/${file}.test.js`)), t); return x.fail.includes(t) ? '失敗' : x.pass.includes(t) ? '成功' : '動いていない'; };
    let got = await one(); ok('G-07', got === '成功', `${c[1]} 外す前: ${got}`);
    for (const [, f, ...edits] of cut.filter((x) => x[0] === c[1])) {
      const src = read(R, f); let s = src; for (const [a, b] of edits) { if (!s.includes(a)) throw new Error(`${c[1]}: 外す処理が見つからない: ${a}`); s = s.replaceAll(a, () => b); }
      write(T, f, s); got = await one(); write(T, f, src); ok('G-07', got === '失敗', `${c[1]} 外した後: ${got}: ${edits[0][0]}`);
    }
  }
}
// ----
(async () => {
  if (MODE === 'serve') return serve(JSON.parse(only[0]));
  if (MODE === 'keep') { const s = await boot({ root: await site(W + '/keep', { rows: 1 }), dev: 1 }); say(s.url); return void process.on('SIGINT', () => process.exit()); }
  process.on('SIGTERM', () => process.exit(1)); const T = path.join(W, MODE); fs.rmSync(T, { recursive: true, force: true }); fs.mkdirSync(T);
  await { http: httpMode, table: tableMode, local: localMode, web: webMode, static: staticMode, studio: studioMode, compat: compatMode, old: oldMode, guard: guardMode }[MODE](T);
  await Promise.all([...kids].map((k) => new Promise((r) => { k.on('exit', r); k.kill('SIGTERM'); })));
  say(`${MODE}: ${n - ng} / ${n} ${ng || !n ? 'NG' : 'OK'}`); process.exit(ng || !n ? 1 : 0);
})().catch((e) => { say('ERR ' + e.stack); process.exit(1); });
```

## 3. テスト項目

「手順」が書かれていない節は、2.2 のモードがそのまま手順になる。要求・URL・データソースは表のとおりに送られる。

### 3.1 A: `404.html` を返す範囲（`http`）

本番モード（未ログイン）と開発モードの両方で、直下に `404.html`・`500.html` があるサイトと、どちらも無いサイトに送る。`[...]` は `Accept` ヘッダー、`+200KB` は本文の大きさ。

| ID | 要求 | `404.html` あり | なし |
|---|---|---|---|
| A-01 | `GET /missing.html`<br>`GET /missing`<br>`GET /missing.htm`<br>`GET /missing.HTML`<br>`GET /missing.html?id=1` | `P404` | `NF` |
| A-02 | `GET /blog/`<br>`GET /blog/old.html`<br>`GET /a/b/c` | `P404` | `NF` |
| A-03 | `GET /missing.html [*/*]`<br>`GET /missing.html [application/json]`<br>`GET /missing [*/*]` | `P404` | `NF` |
| A-04 | `GET /no.png`<br>`GET /no.css`<br>`GET /no.js`<br>`GET /no.pdf`<br>`GET /favicon.ico` | `NF` | `NF` |
| A-05 | `GET /no.png [*/*]`<br>`GET /no.pdf [*/*]`<br>`GET /no.png [image/avif,image/webp,*/*;q=0.8]` | `NF` | `NF` |
| A-06 | `GET /no.png [text/html]`<br>`GET /no.pdf [text/html,application/xhtml+xml,*/*;q=0.8]` | `P404` | `NF` |
| A-07 | `HEAD /missing.html`<br>`HEAD /missing`<br>`HEAD /a/b/c`<br>`HEAD /no.pdf [text/html]` | `P404` | `NF` |
| A-08 | `HEAD /no.png`<br>`HEAD /no.pdf [*/*]` | `NF` | `NF` |
| A-09 | `POST /missing.html`<br>`PUT /missing.html`<br>`DELETE /missing.html`<br>`PATCH /missing.html`<br>`OPTIONS /missing.html`<br>`POST /missing.html [text/html]` | `NF` | `NF` |
| A-10 | `GET /%5fparts/layout.html`<br>`GET /%5fparts/none.html` | `P404` | `NF` |
| A-11 | `GET /_parts/layout.html`<br>`GET /_parts/none.html`<br>`GET /_sys/data/books.json`<br>`GET /_sys/settings.json [text/html]` | `403 Access Denied` | `403 Access Denied` |
| A-12 | `GET /%zz` | `400 Bad Request` | `400 Bad Request` |
| A-13 | `POST /missing.html [text/html] +200KB` | `NF` | `NF` |
| A-14 | `GET /_sys/files/AAAAAAAAAAAAAAAAAAAAAA`<br>`GET /_sys/files/AAAAAAAAAAAAAAAAAAAAAA [text/html]` | `NF` | `NF` |
| A-15 | `GET /_sys/feeds.json?href=x` | `404 {"error":"Not Found"}` | `404 {"error":"Not Found"}` |
| A-16 | `GET /404.html`<br>`HEAD /404.html` | `P404` | `NF` |
| A-17 | `GET /500.html` | `200 <title>E500` | `NF` |
| A-18 | `GET /blog/404.html` | `200 <title>BLOG404` | `200 <title>BLOG404` |
| A-19 | `GET /`<br>`GET /index.html` | `200 <title>INDEX` | `200 <title>INDEX` |
| A-20 | `GET /mail.pdf`<br>`GET /bracify.js`<br>`GET /confirm.html`（入力の無い確認ページ） | `200` | `200` |

- A-21: プロジェクトを開いていないサーバーに `GET /missing.html`・`GET /`・`GET /a.png`・`POST /x` を送る → どれも `NF`。サーバーは止まらない。
- A-22: 直下の `404.html` が `_parts/e.html` を指すリンクのとき、`GET /missing.html`・`GET /404.html` → どちらも `NF`。
- A-23・A-24: `404.html`・`500.html` に `{_sys.user.role}`・`{_sys.today}`・`{_sys.now}`・`{?id}` を書き、未ログインとログイン中に、`<` を含む `id` を付けて `/missing.html`（404）・`/shop/err.html`（500）を開く → 役割は空と `admin`、日付と時刻が入り、`id` は送った文字がそのまま表示される（タグにならない）。
- A-25: 詳細ページの、`data-t-redirect` の無い削除フォームを送る（ログイン中）→ 元の詳細ページへ移り、`P404`。
- A-26: 同じく `data-t-redirect="list.html"` のある削除フォーム → `/list.html` へ移り、200。
- A-27（Linux）: `404.html`・`500.html` の代わりに、`404.HTML`・`500.HTML` と、必須のデータが無い `EMPTY.HTML` を置く。`/missing.html`・`/404.HTML`・`/EMPTY.HTML?id=999` → `NF`（大文字のファイルは使われない）。`/EMPTY.HTML?id=1` → 200。例外になるページ → `ISE`。
- A-28（Linux）: 同じサイトで `/500.HTML` を直接開く → `NF`。小文字の `404.html` もあるサイトでは `P404`（どちらも見つからない扱い）。

### 3.2 B: `data-t-required` の判定（`table`・`local`）

1 行が 1 ページ（`B-01.html` など）になる。データソースの書き方: `!b=books?id=1` は `<link data-t-source="b" href="_sys/data/books.json?id=1" data-t-required>`。`!` が無ければ属性なし、`!!` は `data-t-required="false"`、`/` を含む `href` はそのまま、`FEED` は接続できない外部フィード。置く場所は、何も無ければ `<head>`、`@body` は本文、`@part` は部品の中、`@dyn` はデータで決まる部品（`_parts/B-xx-{s.part}.html`）の中、`@list` は `data-t-list="l"` の中、`@if=条件`（`<head>`）・`@bodyif=条件`（本文）は同じ要素の `data-t-if`、`@wrap=条件` は `data-t-if` の付いた親の中。

期待結果:
- サーバー（本番と開発の両方）: `200` は本文にページの印 `MARK`、`404` は `P404`、`500` は `P500`。`404`・`500` のときは、ログに `[Bracify] 404: /B-xx.html...` のように理由が出る。
- 静的（CLI）: 「出す」はページが書かれる。「出さない」は `Skipped (no data for data-t-required): B-xx.html` と表示して書かず、前に出力したファイルも変えない。「失敗」は `Error processing B-xx.html` と表示して書かず、前に出力したファイルが残る。「失敗」があるので終了コードは 1（B-00）。
- ローカル（フォルダ接続中）: 「表示」はページがそのまま出る。「404」は `404.html` の内容に切り替わる。
- B-31 は、ページを何度開いても、同じフィードを別のページで使っても、`data-t-required` が効かないという警告がログに 1 回だけ出る（サーバーは起動中に 1 回、CLI は 1 回の書き出しで 1 回）。
- `-` は確かめない（上の行と同じになるか、その環境では意味が無い）。

| ID | 確かめること | データソース | クエリ | サーバー | 静的 | ローカル |
|---|---|---|---|---|---|---|
| B-01 | データがある | `!b=books?id={?id}&_limit=1` | `id=1` | `200` | 出す | 表示 |
| B-02 | データが無い、`id` が空、クエリなし | `!b=books?id={?id}&_limit=1` | `id=999`<br>`id=`<br>なし | `404` | 出す | 404 |
| B-03 | 決まった条件で 0 件 | `!b=books?id=999` | | `404` | 出さない | 404 |
| B-04 | 値は見ない | `!!b=books?id=999` | | `404` | 出さない | 404 |
| B-05 | データソースでない要素では無視 | `b=books?id=999` `<p data-t-required>x</p>` | | `200` | - | 表示 |
| B-06 | 複数: 1 つが空 | `!a=books?id=1` `!b=books?id=999` | | `404` | 出さない | 404 |
| B-07 | 属性の無いほうが空 | `a=books?id=999` `!b=books?id=1` | | `200` | 出す | 表示 |
| B-08 | `id` 以外の条件が空 | `!b=books?title={?t}` | | `200` | 出す | 表示 |
| B-09 | `id` 以外の条件に合わない | `!b=books?title={?t}` | `t=none` | `404` | 出す | 404 |
| B-10 | 1 件だけのデータ | `!s=site?id={?id}&_limit=1` | `id=999` | `200` | 出す | 表示 |
| B-11 | `{}` だけのファイル | `!s=one?_limit=1` | | `200` | 出す | 表示 |
| B-12 | ページ送りの範囲外 | `!b=books?_limit=2&_offset=50` | | `200` | 出す | 表示 |
| B-13 | `_limit=0` | `!b=books?_limit=0` | | `200` | 出す | 表示 |
| B-14 | 検索が 0 件 | `!b=books?_q=nohit&_q_in=title` | | `404` | 出さない | 404 |
| B-15 | 空のデータ | `!b=empty` | | `404` | 出さない | 404 |
| B-16 | データの名前の間違い | `!b=nofile` | | `404` | 出さない | 表示 |
| B-17 | 壊れたファイル、データなし | `!b=bad` | | `500` | 失敗 | 表示 |
| B-18 | 壊れたファイル、取り込み済みのデータあり | `!b=bad2?id=1` | | `200` | 出す | 表示 |
| B-19 | 同じ。条件に合わない | `!b=bad2?id=999` | | `404` | 出さない | 表示 |
| B-20 | `href` の形の間違い | `!b=_sys/date/books.json` | | `500` | 失敗 | 表示 |
| B-21 | `href` が無い | `!b=` | | `500` | 失敗 | 表示 |
| B-22 | 振り分け先の SQLite を開けない | `!b=rt_dir?id=1` | | `500` | 失敗 | - |
| B-23 | 振り分け先のドライバーが無い | `!b=rt_my?id=1` | | `500` | 失敗 | - |
| B-24 | 開ける振り分け先で 0 件 | `!b=rt_ok?id=1` | | `404` | 出さない | - |
| B-25 | 内蔵の DB の読み取りエラー | `!b=boom?id=1` | | `500` | - | - |
| B-26 | 属性の無いデータだけが失敗 | `a=boom` `c=rt_dir` `d=_sys/date/x.json` `!b=books?id=1` | | `200` | 出す | 表示 |
| B-27 | 属性の無いデータの失敗と連鎖 | `o=boom?_limit=1` `!b=books?id={o.book_id}&_limit=1` | | `500` | - | 表示 |
| B-28 | 同じ。振り分け先を開けない | `o=rt_dir?_limit=1` `!b=books?id={o.book_id}&_limit=1` | | `500` | 失敗 | 表示 |
| B-29 | 同じ。内蔵の DB に残ったデータで代わりに答える場合 | `o=rt_data?_limit=1` `!b=books?id={o.book_id}&_limit=1` | | `500` | 失敗 | - |
| B-30 | 連鎖でない失敗と、空 | `o=_sys/date/x.json` `!b=books?id=999` | | `500` | 失敗 | 表示 |
| B-31 | 外部フィードの失敗 | `!f=FEED` | | `200` | 出す | 表示 |
| B-32 | 部品の中 | `!b=books?id=999 @part` | | `404` | 出さない | 404 |
| B-33 | 本文に直接 | `!b=books?id={?id}&_limit=1 @body` | `id=999` | `404` | 出す | 404 |
| B-34 | データで決まる部品の中 | `s=site?_limit=1` `!b=books?id={?id}&_limit=1 @dyn` | `id=999` | `404` | 出す | 404 |
| B-35 | 本文の連鎖: 両方ある | `!b=books?id={?id}&_limit=1 @body` `!a=authors?id={b.author_id}&_limit=1 @body` | `id=1` | `200` | 出す | 表示 |
| B-36 | 本文の連鎖: 先が無い | `!b=books?id={?id}&_limit=1 @body` `!a=authors?id={b.author_id}&_limit=1 @body` | `id=2` | `404` | 出す | 404 |
| B-37 | `<head>` の連鎖: 両方ある | `!b=books?id={?id}&_limit=1` `!a=authors?id={b.author_id}&_limit=1` | `id=1` | `200` | 出す | 表示 |
| B-38 | `<head>` の連鎖: 先が無い | `!b=books?id={?id}&_limit=1` `!a=authors?id={b.author_id}&_limit=1` | `id=2` | `404` | 出す | 表示 |
| B-39 | 決まった条件の連鎖: 先が無い | `b=books?id=2&_limit=1` `!a=authors?id={b.author_id}&_limit=1` | | `404` | 出さない | 表示 |
| B-40 | `data-t-if` が偽（`<head>`） | `!b=books?id=999 @if=_sys.query.x` | | `200` | 出す | 表示 |
| B-41 | `data-t-if` が真（`<head>`） | `!b=books?id=999 @if=_sys.query.x` | `x=1` | `404` | - | 表示 |
| B-42 | `data-t-if` が偽（本文） | `!b=books?id=999 @bodyif=_sys.query.x` | | `200` | 出す | 表示 |
| B-43 | `data-t-if` が真（本文） | `!b=books?id=999 @bodyif=_sys.query.x` | `x=1` | `404` | - | 404 |
| B-44 | `data-t-if` が偽の親の中 | `!b=books?id=999 @wrap=_sys.query.x` | | `200` | 出す | 表示 |
| B-45 | `data-t-if` で消えた失敗は連鎖の元として数える | `o=boom?_limit=1 @if=_sys.query.x` `!b=books?id={o.book_id}&_limit=1` | | `500` | - | - |
| B-46 | `data-t-list` の中: 1 件が空 | `l=books` `!a=authors?id={l.author_id} @list` | | `404` | 出さない | 404 |
| B-47 | `data-t-list` の中: すべてある | `l=books?author_id=a1` `!a=authors?id={l.author_id} @list` | | `200` | 出す | 表示 |
| B-48 | URL を使う別のデータソースがある | `a=books?id={?id}` `!b=books?id=999` | | `404` | 出す | 404 |
| B-49 | 同じ。失敗がある | `a=books?id={?id}` `!b=rt_dir?id=1` | | `500` | 失敗 | - |
| B-50 | URL を使う必須のデータと、ほかのデータの失敗 | `a=rt_dir` `!b=books?id={?id}&_limit=1` | `id=999` | `500` | 失敗 | 表示 |
| B-51 | `href` が空 | `<link data-t-source="b" href="" data-t-required>` | | `500` | 失敗 | 表示 |
| B-52 | 開けない振り分け先の代わりに、内蔵の DB から見つかる | `!b=rt_data?id=1` | | `200` | 出す | - |

### 3.3 C: `500.html` と、エラーページ自身の失敗（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| C-01 | `GET /shop/err.html?id=T5`（必要なデータが `boom`） | `P500`。レイアウトが付き、`{?id}` は `T5`、`{site.name}` は空（文字のまま残らない） |
| C-02 | C-01 の本文とヘッダー、ログを見る | エラーの文・データソース名・`data-t-source`・サイト名のデータが、本文にもヘッダーにも無い。エラーの文はログにはある |
| C-03 | `GET /500.html` | 200 で `500.html` の内容、`noindex` あり。データベースを 1 度も読まない（トップページを開いたときは、読み取りの記録が出る） |
| C-04 | 描画で例外になるページを GET・HEAD（本番・開発、`500.html` のある・なし） | あれば `P500`、なければ `ISE` |
| C-05 | `/book.html?id=999` と `/shop/err.html` を開き、ログを見る | `[Bracify] 404: /book.html?id=999` とデータソース名 `book`、`[Bracify] 500: /shop/err.html` と `"x" could not be read`。404 は本番・開発の両方で出る |
| C-06 | `404.html` 自身に、空のデータと読めないデータの `data-t-required` がある | 存在しない URL・`/404.html`・データの無いページのどれも、1 回で `P404` |
| C-07 | `404.html` の描画が例外になる | 同じ 3 つの URL が、どれも `NF`（500 にならない） |
| C-08 | `500.html` の描画も例外になる | 例外のページは `ISE`。その後 `/` は 200 で、サーバーは動き続ける |
| C-09 | ページの描画の外で例外になる URL に、`GET` の `.html`、`GET` の `.png`（`Accept` が `text/html` と `*/*`）、`POST` を送る | `.html` と `text/html` の要求は `P500`（`500.html` が無ければ `ISE`）、ほかは `ISE`。エラーの文は本文にもヘッダーにも無い |
| C-10 | `node --test --test-name-pattern='back before the page is finished' engine/tests/server/error_pages.test.js`（振り分け先のデータベースが描画の途中で開けるようになった場合） | テストが 1 件動いて成功する（`pass 1`、`fail 0`）。読んだときに開けなかったのなら、404 ではなく 500 になる |

### 3.4 D: 深い URL（`http`）

| ID | 手順 | 期待結果 |
|---|---|---|
| D-01 | `/missing.html`・`/book.html?id=999`・`/404.html` | `<base>` は無い。`#menu` のリンクとフォームの移動先は書いたまま |
| D-02 | `/blog/old.html`・`/a/b/c`・`/blog/`・`/shop/item.html?id=999`（404）、`/shop/err.html`（500） | `<head>` の最初の要素が `<base href="/" data-t-base>`。1 つだけ |
| D-03 | D-02 の各ページの `<a href="#menu">` | `開いた URL#menu`（例: `/blog/old.html#menu`） |
| D-04 | `/blog/old.html?h=sec&t={?h}` の `<a href="#{?h}">` | `/blog/old.html?h=sec&t=%7B?h%7D#sec`（足した部分の `{`・`}` は `%7B`・`%7D`） |
| D-05 | `/blog/old.html` のフォームの `data-t-redirect`・`data-t-confirm` と、それぞれ同名の `hidden` の値 | `thanks.html`・`./thanks.html`・`../thanks.html` は `/thanks.html` になる。`/thanks.html`・`?done=1`・`#done`・`https://example.com/thanks.html`・`mailto:a@example.com`・空の値は変わらない |
| D-06 | `/blog/old.html` のフッターの公開フォームを送る | `/thanks.html` へ移り、200 |
| D-07 | `404.html` に `data-t-confirm="confirm.html"` のフォームを置き、`/blog/old.html` から送る | `/confirm.html` へ移り、200。入力した値が出る |
| D-08 | `404.html` に `<base href="/top/">` と `robots` の meta を書いて `/a/b/c` を開く。次に `<base target="_top">` だけを書いて開く | 前者: 書いた `<base>` だけで、`#menu` も `robots` も変わらない。後者: `<base href="/" data-t-base>` が入り、書いた `<base target>` も残る |

### 3.5 E: 情報の漏れ（`http`）

「同じ応答」は、ステータス・本文・ヘッダー（`Date`・`ETag` と、送信用の時刻の印を除く）が、URL の文字の違い以外で一致すること。

| ID | 手順 | 期待結果 |
|---|---|---|
| E-01 | 実在するドットファイル・`_parts` のファイル（`/%5fparts/...`）と、同じ長さの実在しない名前に、GET・HEAD・POST・PUT・DELETE・OPTIONS を送る（本番・開発・`404.html` なし） | どのメソッドも 404 で、2 つは同じ応答。中身は出ない |
| E-02 | `/_parts/`・`/_sys/data/` の、ある名前と無い名前を GET | どちらも 403 で同じ応答 |
| E-03 | 管理者専用ページの、データのある `id` と無い `id` を未ログインで開く。ログイン中と開発モードでも開く | 未ログイン: どちらも `login.html` へ 303（`login.html` が無ければ 401 のログイン画面）で同じ応答。ログイン中: ある `id` は 200、無い `id` は `P404`。開発モード: 無い `id` は `P404` |
| E-04 | データで決まる部品の中だけに `bracify-access` を書いたページを、未ログインで開く | ある `id` は 303、無い `id` は `P404`（`auth.md` に注意として書いてある、残る違い） |
| E-05 | `404.html`・`500.html` を管理者専用にする（ページに直接・レイアウト・データか URL で決まる部品の 3 通り）。本番・未ログインで、存在しない URL、`/404.html`、`/500.html`、データの無いページ、例外になるページを開く | 例外のページは `ISE`、ほかはすべて `NF`。ログインへ移らない |
| E-06 | E-05 の 3 通りを、ログイン中と開発モードで開く | 404 で `404.html`、500 で `500.html` の内容が出る。開発モードはログに `404.html` の警告が出る |
| E-07 | `/zzmark.html` を開く | `P404`。本文に要求したパス `zzmark` が無い |
| E-08 | 必須の項目を空にした送信を、`/zzmark.html`（ページが無い）と `/book.html?id=999`（ページはあるがデータが無い）の 404 のページから、それぞれ行う | 送信元へ 303。戻った 404 のページに、入力した値も `_sys.errors` も無い |

`/_sys/files/` の管理者専用のファイルと存在しない ID の応答が同じことは、K-04 の `uploads_flow` のテストで確かめる。

### 3.6 F: ブラウザ（サーバーあり、`web`）

| ID | 手順 | 期待結果 |
|---|---|---|
| F-01 | トップページで、存在しないページへのリンクと、データの無い `book.html?id=999` へのリンクを押す | `E404` の画面。アドレスは押したリンクの URL、そのページの応答は 404、履歴は 1 つだけ増える |
| F-02 | F-01 の後、「戻る」「進む」 | 「戻る」でトップページ、「進む」で同じ URL の `E404` |
| F-03 | `/a/b/c` を開き、「メニュー」（`#menu`）を押す | `style.css` が効いている。アドレスは `/a/b/c#menu` で、画面は `E404` のまま |
| F-04 | F-03 の画面から `blog/page.html` へのリンク、次にそのページの相対リンク `next.html` を押す | `/blog/page.html` に移り `<base>` は残らない。次は `/blog/next.html` |
| F-05 | `/blog/old.html` のフッターのフォームに名前を入れて送る（ページを開いてすぐ） | `/thanks.html` が 200 で出る |
| F-06 | `/search.html?q=x#menu` で、`action` の無い検索フォームを送る | ページを読み込み直さず（SPA のまま）、アドレスは `/search.html?q=猫`、結果も「猫」 |
| F-07 | 同じサイトのリンクを押す | 読み込み直さずに切り替わる |
| F-08 | 未ログインで管理者専用ページへのリンクを押し、「戻る」「進む」 | 読み込み直さずに `login.html` が出る。`history.state.path` は `http://` から始まる URL。「戻る」「進む」で正しいページが出る |
| F-09 | `/gone.html` からトップページへ移った後に `gone.html` を消し、「戻る」「進む」 | 「戻る」で `/gone.html` の `E404`、「進む」でトップページ |

### 3.7 G: 自動テスト（行き先を同じオリジンに限ることと、足したテストの確かめ）

ページの切り替えと部品の読み込み先を同じオリジンに限ることは、リポジトリの自動テストで確かめる（G-01〜G-05）。足したテストが #127 の動きを確かめていることは、G-06・G-07 で確かめる。

```bash
cd $R; T=$(git diff --name-only --diff-filter=A ed3a68d -- engine/tests | grep '\.test\.'); echo "$T"
node --test --test-reporter=spec $T engine/tests/integration/spa_redirect_refusal.test.js engine/tests/integration/spa_back_to_initial.test.js
git diff ed3a68d --stat -- engine/tests/integration/spa_back_to_initial.test.js      # 何も出ない
run old guard; grep -E '✔|^成功' $W/old.log      # 変更前の版で成功したテストの名前と、成功・失敗の数
```

| ID | 確かめること | 期待結果 |
|---|---|---|
| G-01 | 1 行目 | この PR で足したテストのファイルが 4 つ出る（`error_pages`・`error_pages_build`・`error_pages_local`・`spa_same_origin`） |
| G-02 | 2 行目 | `fail 0`、`skipped 0` |
| G-03 | `spa_same_origin` と `spa_redirect_refusal` のテスト名と中身を読む | ページの切り替えと部品の読み込みのすべての経路について、行き先を同じオリジンに限るテストがある |
| G-04 | `error_pages`（サーバーの 404 ページ）と `error_pages_build`（書き出した `404.html`）を読む | 行き先を同じオリジンに限るテストが、それぞれにある |
| G-05 | 3 行目 | `spa_back_to_initial` は変更されていない |
| G-06 | 4 行目（`old`）。足した 4 ファイルを、変更前の版（ed3a68d）で動かす | 「成功 9・失敗 61」（合計 70。少なければ、動いていないテストがある）。成功するのは下の表の 9 件だけで、ほかのテストは失敗する（#127 で新しくできることか、変わる動きを確かめるテスト） |
| G-07 | 4 行目（`guard`）。今の版の一時コピーで、9 件が守っている処理を外す | 外す前は成功し、外すと失敗する |

G-06 で成功してよい 9 件は、変わらない動きだけを確かめるテストなので、変更前でも成功する。ここに無いテストが成功したら、不合格とする（結果に合わせて表に足さない）。

| ID | テスト | ファイル | 守っている動き | G-07 で外す処理 |
|---|---|---|---|---|
| S-1 | `pages of the site stay transitions` | `spa_same_origin` | 同じサイトのページは、読み込み直さずに切り替わる | 同じオリジンなら、ふつうの移動にしない判定 |
| S-2 | `answers that stay as they were` | `error_pages` | 今の 400・403・413・303 の応答と、`blog/404.html` が普通のページであること | 400、403、413、保護されたページとログイン失敗の 303、`blog/404.html` の判定を、1 つずつ壊す |
| S-3 | `a path that cannot be decoded` | `error_pages_local` | 読み取れないリンクでは何も起きない | 読み取れないとき切り替えない処理 |
| S-4 | `a page that is not in the connected folder` | `error_pages_local` | 表示中のページがフォルダに無ければ、何も起きない | 場所が分からないとき切り替えない処理 |
| S-5 | `404.html itself is never judged, opened directly or through a link` | `error_pages_local` | `404.html` は普通に 1 回だけ表示する | `404.html` を判定から除く処理（`showMissingPage`） |
| S-6 | `nothing is judged without a connected folder` | `error_pages_local` | フォルダを選んでいなければ、今の表示のまま | フォルダを選んでいるときだけ判定する条件 |
| S-7 | `a newer navigation wins over the switch to 404.html` | `error_pages_local` | 後から押したリンクのページが出る | 新しい移動が無いかの確認。2 か所（`showMissingPage` と `runNavigation`）の両方。片方だけでは失敗しない |
| S-8 | `a newer navigation wins over the switch to "Not Found"` | `error_pages_local` | 同じ | 同じ確認（`showMissingPage` だけ） |
| S-9 | `a newer navigation wins over that lookup` | `error_pages_local` | 同じ（フォームの送信） | フォームの送信の前の、同じ確認 |

### 3.8 H: ローカルモード（`local`）

3.2 の「ローカル」列に加えて、次を確かめる。フォルダを選んだ状態の `file://` のページを、H-01〜H-10 は `examples/tests/local-helpers.cjs`、H-12〜H-19 は Chromium で動かす。

| ID | 手順 | 期待結果 |
|---|---|---|
| H-01 | トップページで、存在しないページへのリンクを押す | `404.html` の内容（レイアウトとデータも）が出る。履歴が 1 つ増え、`history.state.path` は `nope.html` |
| H-02 | 「戻る」「進む」 | トップページ、`E404` の順に出る |
| H-03 | データの無い `book.html?id=999` へのリンクを押す | `E404`。`history.state.path` は `book.html?id=999` のまま、`_sys.query.id` と `{?id}` は `999` |
| H-04 | 「戻る」「進む」 | トップページ、`E404` の順。`_sys.query.id` は `999` |
| H-05 | データの無いページ（本文にスクリプトがある）へのリンクを押す | `E404`。元のページのスクリプトは動かない |
| H-06 | `404.html` が無いプロジェクトで、存在しないページへのリンクを押す | 何も起きない（画面も履歴もそのまま） |
| H-07 | `404.html` が無いプロジェクトで、データの無いページを開く | タイトルと本文が `Not Found` |
| H-08 | `404.html` 自身に空の `data-t-required` がある。`404.html` を直接開く。データの無いページを開く | どちらも `E404` が 1 回だけ出る（繰り返さない） |
| H-09 | フォルダを選んでいない状態で、データの無いページを開く | 切り替わらない |
| H-10 | 同じ名前のデータソースに `data-t-required` と `data-t-if` があるページから、どちらも無い（データも無い）ページへ移る | 普通に表示される。`<link>` に前のページの 2 つの属性が残らない |
| H-11 | `node --test --test-name-pattern='a newer navigation wins' engine/tests/integration/error_pages_local.test.js`（`404.html` への切り替えの前に、次の遷移が始まった場合） | テストが 1 件以上動いて、すべて成功する（`pass` が 1 以上、`fail 0`） |
| H-12 | `blog/x.html` で、`blog/` から見るとあるページへのリンク `y.html`・`../index.html`・`日本語.html`・`item.html?id=9` を押す。`blog/x.html` を直接開いたとき、トップページからリンクで移ったとき、直接開いて再読み込みした後の 3 通り | `404.html` に切り替わらず、`blog/x.html` のまま |
| H-13 | 同じ 3 通りで、直下から見ても `blog/` から見ても無い `missing.html`・`../none.html` を押す | `E404` に切り替わる |
| H-14 | H-13 の `E404` で「トップ」（`index.html`）を押す | 直下のトップページが開く |
| H-15 | 選んだフォルダの中に無いページを表示しているときに、`missing.html` を押す | 切り替わらない |
| H-16 | `search.html` と `blog/x.html` で、`action` の無い検索フォームに「犬」と入れて送る。直接開いたとき、リンクで移ったとき、再読み込みした後の 3 通り | 同じページが「犬」の値で表示される。`404.html` に切り替わらない |
| H-17 | 同じフォームを、フォルダの読み取りを遅くして、開いた直後（表示中のページの場所が決まる前）に送る | H-16 と同じ |
| H-18 | `blog/x.html` で、文字として読み取れない `%` を含むリンク `%zz.html` を押す | `404.html` に切り替わらず、`blog/x.html` のまま |
| H-19 | `index.html` と、CSS を読み込まない直下のページのそれぞれから、存在しないページへのリンクを押す | `E404` に切り替わり、`404.html` の `style.css` が効いている |

### 3.9 I: 静的書き出し（CLI、`static`）

3.2 の「静的」列に加えて、次を確かめる。

| ID | 手順 | 期待結果 |
|---|---|---|
| I-01 | データの無い `news.html` のあるプロジェクトを、前の `news.html` が残るフォルダへ書き出す | 終了コード 0。`Skipped (no data for data-t-required): news.html` と出る。前の `news.html` は残る。ほかのページとファイルは書かれる |
| I-02 | 出力した `404.html` を見る | データとレイアウトが入り、`noindex` と、`<head>` の中で、CSS やほかのスクリプトを読み込むより前に、短いスクリプトがある。文字コードの指定はファイルの先頭の 1024 バイト以内にある。`<base>` は書かれていない。文字コードの宣言を先頭へ移す規則（宣言が後ろやレイアウトにある場合）は、`node --test --test-name-pattern='the charset comes first' engine/tests/integration/error_pages_build.test.js` が成功する（`fail 0`）ことで確かめる |
| I-03 | 出力した `500.html` を見る | `noindex` あり。データは空で、`data-t-source` も I-02 のスクリプトも無い |
| I-04 | 出力した `blog/404.html` を見る | 普通のページ（`noindex` なし） |
| I-05 | 出力したすべての HTML | `data-t-required` が残っていない |
| I-06 | `404.html`・`500.html` を管理者専用にして書き出す | どちらも書かれない。ほかは書かれる |
| I-07 | `404.html` に `<base href>` と `robots` の meta を書いて書き出す | どちらも書いたまま 1 つずつ。I-02 のスクリプトは入らない |
| I-08 | `mock-data.json` に、開けない DB に振り分けた名前の値（1 件）と、データファイルが壊れている名前の空の値（`"bad":[]`）を置いて書き出す | その値だけで判定する。前者のページは書かれ、後者は `Skipped (no data for data-t-required)`（組み立ての失敗にならない） |
| I-09 | 出力をドメイン直下とサブフォルダ `/repo/` で公開し、それぞれ `/nope.html`・`/a/b/c`・`/blog/old.html` を Chromium で開いて、「トップ」を押す | 404 で、CSS が効き、`bracify.js` が動き、スクリプトのエラーが無い。`#menu` のリンクは開いた URL + `#menu`。「トップ」でそのサイトの `index.html` が出る |
| I-10 | `404.html`・`500.html` に、データの無い `data-t-required` を書いて書き出す | どちらも書かれ、`Skipped` も `Error` も出ない（判定しない） |
| I-11 | （Linux）I-10 と同じ内容を `404.HTML`・`500.HTML` という名前で置いて書き出す | 小文字の名前と同じ扱い（仕様 1 節の、小文字にして比べる規則）。判定せずに書かれ、`noindex` が入り、`500.HTML` にデータが無い |
| I-12 | （Linux）データの無い `NEWS.HTML` と、データのある `OK.HTML` を書き出す | `NEWS.HTML` は `Skipped (no data for data-t-required)` で書かれない。`OK.HTML` は組み立てて書かれ、`data-t-required` が残らない |
| I-13 | （Linux）管理者専用の `404.HTML`・`500.HTML` を書き出す | どちらも書かれない。ほかは書かれる |

### 3.10 J: Studio の画面（`studio`）

| ID | 手順 | 期待結果 |
|---|---|---|
| J-01 | Studio 自身の存在しない URL を開く | `NF` |
| J-02 | 画面でプロジェクトを登録して「Start」を押し、プレビューで、存在しない URL、存在しない `id`、存在する `id` を開く | 404 で `E404`、404 で `E404`、200 で本のページ |
| J-03 | Export の画面を開き、空のフォルダを入れて「Export」を押す | 事前の一覧に、新しい種類の行が無い（`book.html` はフォームと `?id=` の 2 行、`news.html` はフォームの 1 行だけ）。`Exported N files` の N は、フォルダにあるファイルの数と同じ。`404.html`・`500.html` も書かれる |
| J-04 | `news.html`・`mine.html` をデータの無い条件に、`fail.html` を `href` の形の間違いに直し、出力先の `mine.html` を書き換えてから、もう一度書き出す | `These pages have no data to show (data-t-required), so they were not exported: mine.html, news.html.` と出る |
| J-05 | 出力先のフォルダを見る | 書き出したままの `news.html` は消え、書き換えた `mine.html` は残る |
| J-06 | 同じ画面の報告と、出力先の `fail.html` | `These pages could not be made...: fail.html` と出て、前の `fail.html` が残る |
| J-07 | ファイル数 | 1 回目より 3 少ない |

### 3.11 K: 変更前との互換性（`compat` と既存テスト）

| ID | 手順 | 期待結果 |
|---|---|---|
| K-01 | どちらの機能も使わない同じサイトを、変更前と変更後のサーバー（本番と開発）で動かし、ページ・静的ファイル・`/_sys/`・未ログインの `/admin.html`・`/_sys/data/` への `POST` と `PUT`・ログイン・公開フォームの送信を比べる。ログインは、本番ではパスワードを間違え、開発ではパスワードを決めていない状態で送る。フォームは、ページから隠し項目を取り、必須の `name` だけを空にして送る | ステータス・本文・`Cache-Control`・`Vary`・`Location` が同じ。拒否の理由は、本番のログインが `Wrong password`、開発のログインが `No admin password`、フォームが `name` の入力エラー |
| K-02 | `GET`・`POST /missing.html`、`GET /no.png` を両方に送る | どちらも 404。本文は `Cannot GET ...`・`Cannot POST ...` から `Not Found` に変わる（CHANGELOG にある変更） |
| K-03 | 同じサイトを、それぞれの版の CLI で静的に書き出す | 変更前の CLI は、変更前のエンジンを読む（準備の確認）。どちらも終了コード 0。ファイルの一覧と、HTML・CSS の中身が同じ（`bracify.js` を除く） |
| K-04 | `cd $R && npm test` | `fail 0`。Linux では、前からある `Case variant /PAGE.HTML ...` の 1 件だけが `skipped` になる。`cli_build*`・`studio_export`・`spa_*`・`error_disclosure`・`static_*`・`uploads_flow`・`confirm_*`・`feeds` を含む |
| K-05 | `cmp $R/engine/lib/engine.cjs $R/examples/bracify-books/bracify.js` | 何も出ない |
| K-06 | `git -C $R diff ed3a68d --stat -- docs/ja/settings.md studio examples ':!examples/bracify-books/bracify.js'` | 設定一覧・Studio の画面・雛形・例は変わっていない（テストの追加は除く） |

### 3.12 L: 文書（読んで確かめる）

| ID | 確かめること | 期待結果 |
|---|---|---|
| L-01 | `docs/ja` の `README.md`（目次）・`project-structure.md`・`attributes.md`・`local-mode.md`・`deployment.md`・`auth.md`・`security.md`・`data-api.md`。`local-mode.md` は「見つからないページとデータ」と「サブフォルダのページ」の 2 つの節 | 仕様 11 節の内容があり、この仕様書の期待結果と食い違わない。`project-structure.md` の `404.html` の例には、`<head>`（文字コード・タイトル・`style.css`）と、文字コードを書く理由の説明がある。この例を、`_parts/layout.html`（`data-t-content="main-body"` を置く）のあるプロジェクトの直下に写し、サーバーで `/nope.html` と `/a/b/c` を、書き出したサイト（公開先は I-09 と同じ条件。ただし HTML の `Content-Type` は、文字コードを付けない `text/html`）でも同じ URL を開くと、日本語が化けず、`style.css` が効き、「トップページへ戻る」で直下の `index.html` が開く |
| L-02 | `docs/en` の `README.md`（目次）と同じ節 | 同じ内容がある（`404.html` の例の `<head>` と、文字コードの説明も）。`npm run test:examples` のリンクの確認が通る |
| L-03 | `CHANGELOG.md` の Unreleased（日本語・英語） | 機能 2 つ、互換性のない変更（既存の `404.html`・`500.html`、`/404.html` のステータス、`Not Found` の文字）、修正がある |
| L-04 | この PR のコミット・PR の文・docs・CHANGELOG・テスト名・コメント | 「ページの切り替えと部品の読み込み先を、同じオリジンに限る」程度の説明だけで、攻撃の手順や、悪用できる URL の例が無い（試験のコードの中の入力値は除く） |

## 4. 仕様との対応

| 仕様の節 | 項目 |
|---|---|
| 0・1 手順と書式 | A-01、A-16、A-18、A-22、A-27、A-28、I-11、B-01〜B-05、B-21、B-51、J-02 |
| 2 `404.html` を返す範囲と応答 | A 全体、C-07、C-09、D-06、E 全体、J-01、K-01、K-04 |
| 3 `data-t-required` の判定 | B 全体、C-05、C-10、I-05、I-08 |
| 4 エラーページと 500 | A-16、A-17、A-24、C 全体、E-05、E-06、I-02、I-03、I-10 |
| 5.1〜5.3 深い URL | D 全体、F-03〜F-05、G-04、I-02、I-07、I-09 |
| 5.4・6.1 SPA と、同じオリジンに限ること | F 全体、G 全体 |
| 6.2 ローカルモード | B の「ローカル」列、H 全体 |
| 7 静的書き出し | B の「静的」列、I 全体、J-03〜J-07 |
| 8〜10 既存機能・互換性・コンセプト | J-02（HTML と Studio だけの手順）、K 全体、A-16、B-06、F-01、I-02 |
| 11・12 docs と CHANGELOG | L-01〜L-04、A-25、A-26（削除のフォーム） |
| 13 テストの観点 | G-06、G-07（足したテストの確かめ方）、ほかは上の各項目 |

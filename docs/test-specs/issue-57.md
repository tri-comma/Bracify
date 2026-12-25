# テスト仕様書: 逆方向の関連 `authors.books` と、親子 `categories.parent`・`categories.children`（#57）

## 1. 目的と対象

`X.Ys`（逆方向）・`X.parent`・`X.children` が、どの動かし方でも同じ結果になること、今までの表示と埋め込みデータが変わらないこと、間違えたときに作者だけへ理由が知らされることを確かめる。

- 期待結果のもと: この PR の `docs/ja/`（`attributes.md`「データの自動リレーション」、`studio.md`、`system-variables.md`）。細かい決まりは、表の「確かめること」に書く。実装からは作っていない。
- 対象外: 1 対 1 の単数形（`user.profile`）、不規則な複数形（people / person）、複数選択の外部キー（`author_id: [1, 2]`）を結び付けること。どれも、入れないと決めたもの。
- 言葉: **条件なし**は、`href` に `_sort`・`_order` 以外の条件が無いこと。**知らせ**は、作者に理由を伝える文（4 節）。

## 2. 前提と動かし方

Node.js 20 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること（使えなければ、下の `W` を作った後に `cd "$W" && npm i playwright && npx playwright install chromium`）。コマンドは bash。ポートは空いているものを自動で選び、フォルダは動かし方ごとに一時フォルダを作って、終わりに自分の分だけを消すので、同時に動かせる。

```bash
export R=/path/to/Bracify                       # 確かめる版
export MD=$R/docs/test-specs/issue-57.md
BASEREV=f6fca8a                                 # 変更前の版。この PR が取り込んだ main の最後のコミット
W=$(mktemp -d) && export BASE=$W/base && mkdir "$BASE"
git -C "$R" archive $BASEREV | tar x -C "$BASE" && mkdir "$BASE/node_modules" && ln -s "$R"/node_modules/* "$BASE/node_modules/"
rm "$BASE/node_modules/@bracify" && mkdir "$BASE/node_modules/@bracify" && ln -s "$BASE/engine" "$BASE/node_modules/@bracify/engine" # CLI も変更前の engine を使う
awk '/^```js t57.cjs$/{f=1;next} /^```$/{f=0} f' "$MD" > "$W/t57.cjs"
run() { MODE=$1 node "$W/t57.cjs" "$2" ${3:-} > "$W/$1.log" 2>&1 & }
run dev "$R"; run prod "$R"; run cli "$R"; run embed "$R"; run notice "$R"; run base "$BASE" C-; wait
run hyd "$R"; run nav "$R"; run csr "$R"; wait
run local "$R"; run navlocal "$R"; run studio "$R"; run placed "$R"; wait
run speed "$R"; wait                            # 時間を計るので、単独で動かす
tail -qn 1 "$W"/*.log; grep -h -A2 '^NG' "$W"/*.log
```

最後の行が、どれも `dev: 243 / 243 OK` の形で、2 つの数が下の表と同じになること。数が違えば、動いていない行がある。全体で 30 秒ほど。すべて終わったら `rm -rf "$W"`。

| 動かし方 | 確かめるもの | 件数 |
|---|---|---|
| `dev` | SSR。開発モードのサーバーの HTML、ログの知らせ、HTML に知らせと秘密の値が無いこと | 243 |
| `prod` | 同じ。本番モード（未ログイン。`ADMIN` の行は除く） | 238 |
| `hyd` | CSR。開発モードのページを Chromium で開いた後（ハイドレーション後）。コンソールに知らせが無いこと | 241 |
| `csr` | CSR。サーバーの埋め込みが無いときの表示と、コンソールに知らせが無いこと（外部フィードの 2 行と 3.5 節は除く） | 210 |
| `cli` | 静的書き出しの HTML と警告（URL の値を使う行、外部フィード、`ADMIN` の行、Q-09 は除く） | 144 |
| `local` | ローカルモード（Chromium、`file://`）の表示とコンソールの知らせ（外部フィードと 3.5 節は除く） | 358 |
| `nav` | サーバーのページ切り替え（順と逆順。`ADMIN` の行は除く） | 302 |
| `navlocal` | ローカルモードのページ切り替え（順と逆順。外部フィードと 3.5 節は除く） | 267 |
| `embed` | 埋め込みデータと HTML を変更前の版と比べる | 151 |
| `base` | 変更前の版で 3.4 節を動かす（今までの表示であることの確認） | 24 |
| `notice` / `studio` / `speed` / `placed` | 5 節の W・S・T・N-05 | 4 / 12 / 14 / 12 |

1 つだけ調べるときは、ID の先頭を付ける: `MODE=dev node "$W/t57.cjs" "$R" E-23 M-`。

### 2.1 表の読み方

3 節の表は、1 行が 1 ページになる。スクリプトがページを作り、表示された文字を「結果」と、出た知らせを「知らせ」と比べる。

- **読み込み**: `authors` は `<link data-t-source="authors" href="_sys/data/authors.json">`、`author=authors?id=2` は `<link data-t-source="author" href="_sys/data/authors.json?id=2">`。書いた順に `<head>` に置く。`+books` は `<body>` の、使う場所の前に置く。`books+` は使う場所の後に置く。`=FEED` は外部フィード。`←a=1` は、そのページを `?a=1` を付けて開く。`ADMIN` は `<meta name="bracify-access" content="admin">`。
- **書き方**: `a > b > c` は入れ子。`authors` は `data-t-list`、`@author` は `data-t-scope`、`?authors.books` は `data-t-if`、`$mine=…` は行の中の `<link>`、最後は表示する文字（`<` で始まるときは HTML のまま。`<input>` は入った値（`disabled` なら `使えない欄`）、`<a>` は `href` を読む）。`[x×3]` は `xxx`。
- **結果**: ` / ` は一番外の一覧の行の区切り、`・` は中の一覧の区切り。`空` は、要素はあって文字が無い。`×` は、要素が無い。`<br>` で並べたものは、書き方の `<br>` と同じ順。
- **知らせ**: 4 節の記号と、文の中の名前。`-` は、知らせが 1 つも出ないこと。

### 2.2 データ

本 1 は森（編集は林）、本 2・3 は林、本 4 は著者なし。`secret` は、どのページにも表示しない値。
```json data
{"authors":[{"id":1,"name":"森","country":"JP","meta":{"books":""}},{"id":2,"name":"林","country":"FR"},{"id":3,"name":"原","country":"JP"}],
"books":[{"id":1,"title":"灯台","author_id":1,"editor_id":2,"status":"published","secret":"SECRET57"},{"id":2,"title":"台所","author_id":"2","status":"published"},{"id":3,"title":"星","author_id":2,"status":"draft"},{"id":4,"title":"無名","author_id":""}],
"categories":[{"id":1,"name":"本"},{"id":2,"name":"小説","parent_id":1},{"id":3,"name":"詩","parent_id":1}],
"nodes":[{"id":1,"name":"A","parent_id":1},{"id":2,"name":"B","parent_id":3},{"id":3,"name":"C","parent_id":2},{"id":4,"name":"D","parent_id":""},{"id":5,"name":"E","parent_id":9}],
"trees":[{"id":1,"name":"根"},{"id":2,"name":"枝","parentId":"1"}],
"odds":[{"id":"__proto__","name":"P","parent_id":"constructor"},{"id":"constructor","name":"K","parent_id":"__proto__"}],
"drafts":[],"zines":[{"id":1,"author_id":1},{"id":2,"author_id":2},{"id":3,"author_id":2}],
"reviews":[{"id":1,"book_id":2}],"memos":[{"id":1,"authorId":1},{"id":2,"author_id":[1]},{"id":3,"author_id":[1,2]}],
"parents":[{"id":1,"name":"父"},{"id":2,"name":"母"}],"children":[{"id":1,"name":"子","parent_id":2},{"id":2,"name":"孫","parent_id":2}],
"movies":[{"id":1}],"boxes":[{"id":1,"name":"箱"}],"items":[{"id":1,"movie_id":1,"box_id":1,"category_id":2},{"id":2,"movie_id":1},{"id":3,"box_id":1},{"id":4,"box_id":1}],
"stores":[{"id":1,"pens":"多数"},{"id":2},{"id":3,"pens":""}],"pens":[{"id":1,"store_id":1},{"id":2,"store_id":2},{"id":3,"store_id":3}],
"rooms":[{"id":1,"desk_id":""},{"id":2,"desk_id":null},{"id":3,"deskId":""},{"id":4}],"desk":[{"id":1,"name":"机","room_id":1},{"id":2,"name":"台","room_id":2},{"id":3,"name":"椅子","room_id":3},{"id":4,"name":"棚","room_id":4}],
"brands":[{"id":1,"name":"銘柄"}],"products":[{"id":1,"name":"皿","brand_id":1}],
"replies":[{"id":1,"entry_id":"f1"},{"id":2,"entry_id":"f1"}],
"teams":[{"id":1,"name":"赤"}],"members":[{"id":1,"name":"佐藤","team_id":1,"password":"himitsu57"}],"logs":[{"id":1,"member_id":1}],"keys":[{"id":1,"author_id":1,"label":"鍵"}],
"staff":[{"id":1,"name":"甲","password":"himitsu57"},{"id":2,"name":"乙","parent_id":1}],"mails":[{"id":1,"name":"便","team_id":1,"photo":"himitsu57","password":"himitsu57"}]}
```

```html forms.html
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="bracify-access" content="admin"></head><body>
<form method="POST" action="/_sys/data/members.json"><input name="name"><input type="password" name="password"></form>
<form method="POST" action="/_sys/data/keys.json"><input name="label"><input type="password" name="author_id"></form>
<form method="POST" action="/_sys/data/staff.json"><input name="name"><input type="password" name="password"></form>
<form method="POST" enctype="multipart/form-data" action="/_sys/data/mails.json" data-t-notify><input name="name"><input type="file" name="photo"><input type="password" name="password"></form></body></html>
```

### 2.3 スクリプト

```js t57.cjs
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { execFileSync } = require('child_process'), { pathToFileURL } = require('url');
const [, , R, ...only] = process.argv, MODE = process.env.MODE || 'dev', BASE = process.env.BASE, md = fs.readFileSync(process.env.MD, 'utf8');
const say = console.log; console.log = console.warn = console.error = () => {};
const { JSDOM } = require(R + '/node_modules/jsdom'), DATA = JSON.parse(/^```json data\n([\s\S]*?)^```$/m.exec(md)[1]), FORMS = /^```html forms.html\n([\s\S]*?)^```$/m.exec(md)[1];
const TMP = fs.mkdtempSync(os.tmpdir() + '/t57-'), closers = [], esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
let ng = 0, n = 0, feedUrl = '';
const ok = (id, got, want) => { n++; if (got !== want) { ng++; say(`NG ${id}\n   実際 ${got}\n   期待 ${want}`); } };
// 4 節の知らせの文。{1} から順に、表に書いた名前が入る
const TEXT = Object.fromEntries([...md.matchAll(/^\| (K\d\w?) \|.*?\| `(.*)` \|$/gm)].map((m) => [m[1], m[2]]));
const full = (code) => { const [k, ...a] = code.split(' '); return TEXT[k].replace(/\{(\d)\}/g, (_, i) => a[i - 1]); };
const NOTICE = /("[^"]+": (?:no data source for it|every data source that|no record of|only part of|no such field).*|Note: ".*because no record of.*)$/;
const notices = (lines) => lines.flatMap((l) => String(l).split('\n')).map((l) => NOTICE.exec(l)?.[1].trim()).filter(Boolean);
const code = (c) => [...c.matchAll(/`([^`]*)`/g)].map((m) => m[1].replace(/\\\|/g, '|').replace(/\[(.)×(\d+)\]/g, (_, x, k) => x.repeat(k)));
const rows = md.split('\n').map((l) => l.split(/(?<!\\)\|/).map((c) => c.trim())).filter((c) => /^[A-Z]-\d+\w?$/.test(c[1]) && /^`/.test(c[2]) && c.length === 8)
  .filter((c) => !only.length || only.some((p) => c[1].startsWith(p))).map((c) => {
    const src = code(c[2])[0].split(' '), url = (src.find((s) => s[0] === '←') || '').slice(1), admin = src.includes('ADMIN');
    const link = (s) => { const [, name, , href] = /^([^=]+)(=(.*))?$/.exec(s), h = href || name, [e, ...q] = h.split('?'); return `<link data-t-source="${name}" href="${h === 'FEED' ? '@@FEED@@' : esc(`_sys/data/${e}.json${q.length ? '?' + q.join('?') : ''}`)}">`; };
    const srcs = src.filter((s) => s[0] !== '←' && s !== 'ADMIN'), body = code(c[3]).map((x) => {
      const segs = x.split(' > '), last = segs.pop(), top = segs.length && !/^[@?$]/.test(segs[0]) ? segs.shift() : null;
      const inner = segs.reduceRight((h, s) => s[0] === '$' ? link(s.slice(1)) + h : `<span ${s[0] === '@' ? 'data-t-scope' : s[0] === '?' ? 'data-t-if' : 'data-t-list'}="${esc(s.replace(/^[@?]/, ''))}">${h}</span>`, `<i>${last}</i>`);
      return `<section><b${top ? ` data-t-list="${esc(top)}"` : ''}>${inner}</b></section>`; }).join('\n');
    const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${admin ? '<meta name="bracify-access" content="admin">' : ''}<title>${c[1]}</title>${srcs.filter((s) => !/^\+|\+$/.test(s)).map(link).join('')}<script src="bracify.js"></script></head>
<body>${srcs.filter((s) => s[0] === '+').map((s) => link(s.slice(1))).join('')}${body}${srcs.filter((s) => s.endsWith('+')).map((s) => link(s.slice(0, -1))).join('')}<em id="rdy" title="${c[1]}">\\{ok}</em></body></html>`;
    return { id: c[1], file: c[1] + '.html', url, admin, html, feed: srcs.some((s) => s.endsWith('=FEED')), want: c[4].split('<br>').map((s) => s.trim()), note: c[5] === '-' ? [] : code(c[5]) };
  });
const read = (doc) => [...doc.querySelectorAll('section')].map((p) => [...p.querySelectorAll('b')].map((b) => [...b.querySelectorAll('i')].map((i) => { const e = i.querySelector('input:not([type=hidden]), a'); return (!e ? i.textContent : e.hasAttribute('disabled') ? '使えない欄' : e.localName === 'input' ? e.getAttribute('value') || '' : e.getAttribute('href')).trim() || '空'; }).join('・') || '×').join(' / ') || '×');
const check = (r, got) => r.want.forEach((w, i) => ok(`${r.id}${r.want.length > 1 ? ' ' + (i + 1) + ' 番目' : ''}`, got[i], w));
const checkNotes = (id, rs, got) => { const all = rs.flatMap((r) => r.note);
  ok(`${id} の知らせ`, [...new Set(got)].sort().join('\n        '), [...new Set(all.map(full))].sort().join('\n        ')); };
const project = (dir, list, data = DATA) => { for (const [k, v] of Object.entries(data)) write(`${dir}/_sys/data/${k}.json`, JSON.stringify(v));
  write(dir + '/forms.html', FORMS); for (const r of list) write(`${dir}/${r.file}`, r.html.replace('@@FEED@@', feedUrl)); fs.copyFileSync(R + '/engine/lib/engine.cjs', dir + '/bracify.js'); return dir; };
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); closers.push(() => { s.closeAllConnections(); s.close(); }); return `http://127.0.0.1:${s.address().port}/`; };
const server = async (root, dir, dev, log = [], more = {}) => { if (!dev) process.env.BRACIFY_ADMIN_PASSWORD = 'password-1234';
  const s = new (require(root + '/engine/server/index.cjs'))(0, (l) => log.push(l), { sqlite3: require(root + '/node_modules/sqlite3'), dev, now: () => 1.8e12, ...more });
  s.feedOptions = { isAllowedAddress: () => true }; closers.push(() => s.stop()); const port = await s.start(); await s.setCurrentProjectPath(dir); return `http://localhost:${port}/`; };
const at = (r) => r.file + (r.url ? '?' + r.url : ''), text = async (u) => (await fetch(u)).text(), dom = (h) => new JSDOM(h).window.document;
const chrome = async () => { const b = await require('playwright').chromium.launch(); closers.push(() => b.close()); return b; };
const ready = (p, id) => p.waitForFunction((x) => { const e = document.querySelector('#rdy'); return e?.textContent === '{ok}' && e.title === x; }, id, { timeout: 15000 });
const flush = async (p) => { const id = 'flush' + Math.random(), seen = p.waitForEvent('console', (m) => m.text() === id); await p.evaluate((x) => console.log(x), id); await seen; }; // コンソールの行が届き終わるのを待つ
const files = async (dir) => { const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' }; // ファイルを配るだけのサーバー
  return listen(http.createServer((q, s) => { const f = path.join(dir, decodeURIComponent(q.url.split('?')[0])), is = fs.existsSync(f) && fs.statSync(f).isFile(); s.writeHead(is ? 200 : 404, { 'Content-Type': type[path.extname(f)] || 'text/plain' }); s.end(is ? fs.readFileSync(f) : ''); })); };
const checkConsole = async (p, r, log) => { await flush(p); const got = notices(log); checkNotes(r.id, [r], got); ok(r.id + ' の重なり', got.length - new Set(got).size, 0);
  ok(r.id + ' の種類', log.filter((l) => notices([l]).length && !l.startsWith(l.includes('Note: ') ? 'info ' : 'warning ')).join(), ''); };
const localTab = async (b, dir) => { const c = await b.newContext(), p = await c.newPage(); // file:// で開くタブ。フォルダは選んである状態にする
  await c.exposeFunction('__fs', (rel) => { const f = path.join(dir, rel); if (!fs.existsSync(f)) return null; const d = fs.statSync(f).isDirectory(); return { d, t: d ? '' : fs.readFileSync(f, 'utf8') }; });
  await c.addInitScript(() => { const get = async (rel, d) => { const r = await window.__fs(rel); if (!r || r.d !== d) throw new Error('NotFoundError'); return r; }, yes = async () => 'granted';
    const folder = (rel) => ({ kind: 'directory', name: rel.split('/').pop(), queryPermission: yes, requestPermission: yes, getDirectoryHandle: async (n) => { await get(`${rel}/${n}`, true); return folder(`${rel}/${n}`); }, getFileHandle: async (n) => { const r = await get(`${rel}/${n}`, false); return { kind: 'file', name: n, getFile: async () => ({ name: n, text: async () => r.t }) }; } });
    const root = folder(''), ask = (v) => { const r = {}; setTimeout(() => { r.result = v; r.onsuccess?.({ target: r }); }); return r; };
    Object.defineProperty(window, 'indexedDB', { value: { open: () => ask({ objectStoreNames: { contains: () => true }, transaction: () => ({ objectStore: () => ({ get: () => ask(root), put() {}, delete() {} }) }) }) } }); });
  return p; };
const each = async (b, list, open, fn) => { const q = [...list]; await Promise.all([1, 2, 3, 4].map(async () => { const p = await open(b), log = []; p.on('console', (m) => log.push(m.type() + ' ' + m.text())); // 4 つのタブで分担する
  for (let r; (r = q.shift());) { log.length = 0; try { await fn(p, r, log); } catch (e) { ok(r.id, e.message, '開ける'); } } })); };
const goAll = async (p, list) => { for (const r of list) { await p.evaluate((u) => window.Bracify.navigate(u), '/' + at(r)); await ready(p, r.id); check(r, await p.evaluate(`(${read})(document)`)); } };
const run = {
  async dev() { const log = [], u = await server(R, project(TMP + '/a', rows), MODE === 'dev', log), list = rows.filter((r) => MODE === 'dev' || !r.admin);
    for (const r of list) { const h = await text(u + at(r)); check(r, read(dom(h))); ok(r.id + ' のページに知らせ・秘密の値', /no data source|has conditions|no record of|is loaded|himitsu57/.test(r.admin ? '' : h), false); } checkNotes('全ページ', list, notices(log)); ok('ログの秘密の値', log.join().includes('himitsu57'), false); },
  async base() { const u = await server(R, project(TMP + '/a', rows), true); for (const r of rows) check(r, read(dom(await text(u + at(r))))); },
  async cli() { const list = rows.filter((r) => !r.url && !r.feed && !r.admin && !r.html.includes('<form')), dir = project(TMP + '/a', list);
    const log = execFileSync('sh', ['-c', 'exec "$0" "$@" 2>&1', process.execPath, R + '/cli/index.js', dir, TMP + '/out'], { encoding: 'utf8', maxBuffer: 1e9 });
    for (const r of list) check(r, read(dom(fs.readFileSync(`${TMP}/out/${r.file}`, 'utf8')))); checkNotes('書き出し', list, notices([log])); },
  async hyd() { const u = await server(R, project(TMP + '/a', rows), true), b = await chrome();
    await each(b, rows, async () => (await b.newContext()).newPage(), async (p, r, log) => { await p.goto(u + at(r)); await ready(p, r.id); check(r, await p.evaluate(`(${read})(document)`)); await flush(p); ok(r.id + ' のコンソール', notices(log).join(), ''); }); },
  async csr() { const list = rows.filter((r) => !r.feed && r.id[0] !== 'Q'), dir = project(TMP + '/a', list), b = await chrome(), u = await files(dir);
    await each(b, list, async () => (await b.newContext()).newPage(), async (p, r, log) => { await p.goto(u + at(r)); await ready(p, r.id); check(r, await p.evaluate(`(${read})(document)`)); await flush(p); ok(r.id + ' のコンソール', notices(log).join(), ''); }); },
  async local() { const list = rows.filter((r) => !r.feed && r.id[0] !== 'Q'), dir = project(TMP + '/a', list), b = await chrome();
    await each(b, list, () => localTab(b, dir), async (p, r, log) => { await p.goto(pathToFileURL(`${dir}/${r.file}`).href + (r.url ? '?' + r.url : '')); await ready(p, r.id); check(r, await p.evaluate(`(${read})(document)`));
      await checkConsole(p, r, log); }); },
  async nav() { const list = rows.filter((r) => !r.admin), u = await server(R, project(TMP + '/a', list), false), p = await (await (await chrome()).newContext()).newPage(); // 1 つのタブで、全ページを順に、続けて逆順に切り替える
    await p.goto(u + at(list[0])); await ready(p, list[0].id); await p.evaluate(() => { window.__k = 1; }); await goAll(p, [...list.slice(1), ...list.slice(0, -1).reverse()]); ok('再読み込みなし', await p.evaluate(() => window.__k), 1); },
  async navlocal() { const list = rows.filter((r) => !r.feed && r.id[0] !== 'Q'), dir = project(TMP + '/a', list), p = await localTab(await chrome(), dir);
    await p.goto(pathToFileURL(`${dir}/${list[0].file}`).href); await ready(p, list[0].id); await p.evaluate(() => { window.__k = 1; }); await goAll(p, [...list.slice(1), ...list.slice(0, -1).reverse()]); ok('再読み込みなし', await p.evaluate(() => window.__k), 1); },
  async placed() { const pg = (id, head, b) => ({ file: id + '.html', html: `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${head}<script src="bracify.js"></script></head><body>${b}<em id="rdy" title="${id}">\\{ok}</em></body></html>` }), link = (n) => `<link data-t-source="${n}" href="_sys/data/${n}.json">`;
    const b = await chrome(), note = '<p data-t-scope="memo">{text}</p><p data-t-list="authors">{authors.name}:{authors.pages._length}</p>', set = "window.__BRACIFY_DATA__={memo:{text:'手書き'},pages:[{id:1,author_id:1},{id:2,author_id:1}]}", see = (p) => p.$$eval('p', (l) => l.map((e) => e.textContent).join(' '));
    const local = project(TMP + '/a', [pg('one', link('authors') + `<script>${set}</script>`, note), pg('two', link('authors'), note)]), t = await localTab(b, local);
    const mock = project(TMP + '/b', [pg('one', link('authors') + link('pages'), note), pg('two', link('authors') + link('pages'), note)]); write(mock + '/mock-data.json', JSON.stringify({ memo: { text: '手書き' }, pages: [{ id: 1, author_id: 1 }, { id: 2, author_id: 1 }] }));
    execFileSync(process.execPath, [R + '/cli/index.js', mock, TMP + '/out'], { stdio: 'ignore' }); const web = async () => (await b.newContext()).newPage();
    for (const [id, p, first, want] of [['N-05 ローカル', t, pathToFileURL(local + '/one.html').href, '手書き 森: 林: 原:'], ['N-05 ファイルを配るだけ', await web(), await files(local) + 'one.html', '手書き 森: 林: 原:'], ['N-05 mock-data.json', await web(), await files(TMP + '/out') + 'one.html', '手書き 森:2 林:0 原:0']]) {
      await p.goto(first); await ready(p, 'one'); ok(id + ' 最初', await see(p), want); for (const x of ['two', 'one', 'two']) { await p.evaluate((f) => window.Bracify.navigate(f), `/${x}.html`); await ready(p, x); ok(`${id} ${x}`, await see(p), want); } } },
  async embed() { const [a, b] = [await server(BASE, project(TMP + '/a', rows), true), await server(R, project(TMP + '/b', rows), true)], state = (h) => dom(h).querySelector('#__bracify_state__')?.textContent ?? 'なし';
    const port = (h, u) => h.split(u.slice(0, -1)).join(''); ok('埋め込みがある', state(await text(a + rows[0].file)).includes('灯台'), true);
    for (const r of rows) { const [x, y] = [await text(a + at(r)), await text(b + at(r))]; ok(r.id + ' の埋め込み', state(y), state(x)); if (r.id[0] === 'C') ok(r.id + ' の HTML 全体', port(y, b), port(x, a)); if (!/data\/books\.json/.test(r.html)) ok(r.id + ' に本の値', y.includes('灯台'), false); }
    for (const [v, u, o] of [['base', BASE, 'oa'], ['new', R, 'ob']]) execFileSync(process.execPath, [u + '/cli/index.js', BASE + '/examples/bracify-books', `${TMP}/${o}`], { stdio: 'ignore' });
    const files = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => f.endsWith('.html')).sort(); ok('examples の書き出しのファイル', files(TMP + '/ob').join(), files(TMP + '/oa').join());
    for (const f of files(TMP + '/oa')) ok('examples ' + f, fs.readFileSync(`${TMP}/ob/${f}`, 'utf8'), fs.readFileSync(`${TMP}/oa/${f}`, 'utf8')); },
  async notice() { const by = (id) => rows.find((r) => r.id === id), log = [], extra = { id: 'Z-01', file: 'Z-01.html', html: by('E-15').html.replace(/<body>[\s\S]*<\/body>/, `<body><p data-t-list="authors">${Array.from({ length: 1200 }, (_, i) => `<i>{authors.n${i}._length}</i>`).join('')}</p></body>`) };
    const u = await server(R, project(TMP + '/a', [...rows, extra]), true, log), count = (id) => notices(log).filter((t) => t === full(by(id).note[0])).length;
    for (let i = 0; i < 3; i++) await text(u + 'E-12.html'); await text(u + 'E-12b.html'); ok('W-01', count('E-12'), 1);
    for (const f of ['Z-01.html', 'E-15.html', 'E-12.html']) await text(u + f); ok('W-02', [notices(log).length, count('E-15'), count('E-12')].join(), '1000,0,1');
    const log2 = [], dir = project(TMP + '/b', [by('M-11')]), v = await server(R, dir, true, log2); await text(v + 'M-11.html'); const links = notices(log2).map((l) => /<link [^>]*>/.exec(l)?.[0]);
    write(dir + '/fixed.html', by('M-11').html.replace('<script', links.join('') + '<script')); ok('W-05', [links.length, ...read(dom(await text(v + 'fixed.html'))), notices(log2).length].join(), '3,小説 / 空 / 空 / 空,箱 / 空 / 箱 / 箱,1 / 1 / 空 / 空,3');
    ok('W-03', [log.some((l) => /visitor57|SECRET57|灯台/.test(l)), log.some((l) => /^.*("authors\.books").*\n./.test(l))].join(), 'false,false'); },
  async studio() { const li = (s) => `<link data-t-source="${s.split('=')[0]}" href="_sys/data/${s.split('=').pop()}.json">`, pg = (s, b) => ({ html: `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${s.split(' ').map(li).join('')}</head><body>${b}</body></html>` });
    const names = ['authors', 'books', 'categories', 'parents', 'children', 'stores', 'pens', 'zines', 'drafts'], data = Object.fromEntries(names.map((k) => [k, DATA[k]]));
    const dir = project(TMP + '/p', [{ file: 'a.html', ...pg('authors books bookList=books categories', '<p data-t-list="authors">{authors.name}:{authors.books._length}:{authors.nickname}</p><p>{books.author.name} {books.title} {books.editor.name} {authors.bookList._length}</p><p>{categories.parent.name} {categories.children._length}</p>') },
      { file: 'b.html', ...pg('parents children', '<p>{parents.children._length} {children.parent.name}</p>') }, { file: 'c.html', ...pg('stores pens zines', '<p>{stores.pens} {stores.zines} {pens.store.name} {zines.editor} {zines.author}</p><form method="POST" action="/_sys/data/zines.json"><input name="editor"></form>') },
      { file: 'd.html', ...pg('authors drafts', '<p>{authors.drafts._length} {drafts.author.name}</p>') }], data);
    const got = Object.fromEntries(require(R + '/engine/server/schema-scanner.cjs').scan(dir, { records: data }).map((e) => [e.entity, e.fields.map((f) => f.name).sort().join(' ')]));
    for (const [id, k, want] of [['S-01', 'authors', 'country meta name nickname'], ['S-02', 'books', 'author_id editor_id secret status title'], ['S-03', 'categories', 'name parent_id'], ['S-04', 'parents', 'name'], ['S-05', 'children', 'name parent_id'], ['S-06', 'stores', 'pens zines'], ['S-07', 'pens', 'store_id'], ['S-08', 'zines', 'author author_id editor'], ['S-09', 'drafts', 'author']]) ok(`${id} ${k}`, got[k], want);
    fs.cpSync(R + '/studio', TMP + '/studio', { recursive: true, filter: (s) => path.basename(s) !== '_sys' }); fs.rmSync(dir + '/forms.html');
    const u = await server(R, TMP + '/studio', true, [], { manageProjects: true }), b = await chrome(), p = await (await b.newContext()).newPage(); p.setDefaultTimeout(15000);
    const opened = await fetch(u + '_sys/studio/projects/open', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ path: dir }) }), pid = new URL(opened.headers.get('location'), u).searchParams.get('id');
    const posted = (p) => p.waitForResponse((r) => r.request().method() === 'GET' && r.request().redirectedFrom()?.method() === 'POST').then((r) => r.finished()); // 保存が終わって戻るまで
    const url = u + 'data/entity.html?project=' + pid + '&entity=authors', open = async () => { await p.goto(url); await p.waitForSelector('form[action*="records?"] label'); }; await open();
    ok('S-10', (await p.$$eval('form[action*="records?"] label', (l) => l.map((e) => e.textContent.trim()))).sort().join(' '), 'country meta name nickname');
    await p.fill('form[action*="records?"] [name=name]', '新人'); await Promise.all([posted(p), p.click('form[action*="records?"] button[type=submit]')]); await p.waitForFunction(() => document.body.textContent.includes('新人')); await open();
    await p.evaluate(() => { document.querySelectorAll('details').forEach((d) => { d.open = true; }); }); await Promise.all([posted(p), p.click('form[action*="records/update"][action$="id=1"] button[type=submit]')]); await open();
    const saved = JSON.parse(fs.readFileSync(dir + '/_sys/data/authors.json', 'utf8')); ok('S-11', [saved.length, saved.some((r) => r.name === '新人'), saved.some((r) => 'books' in r || 'bookList' in r || 'drafts' in r)].join(), '4,true,false');
    const site = await server(R, dir, true), show = dom(await text(site + 'a.html')).querySelectorAll('p'), list = [...show].map((e) => e.textContent).filter((t) => t.includes(':')).sort().join(' '); ok('S-12', list, ['森:1:', '林:2:', '原:0:', '新人:0:'].sort().join(' ')); },
  async speed() { const { processHTML } = require(R + '/engine/server/renderer.cjs'), N = 1000, reads = {};
    const make = (k) => Array.from({ length: N * 10 }, (_, i) => { const o = { id: i + 1, title: '本' + i, parent_id: i < N ? '' : (i % N) + 1 }; Object.defineProperty(o, 'author_id', { enumerable: true, get() { reads[k] = (reads[k] || 0) + 1; return (i % N) + 1; } }); return o; });
    const authors = Array.from({ length: N }, (_, i) => ({ id: i + 1, name: '著者' + i })), link = (x) => `<link data-t-source="${x}" href="_sys/data/${x}.json">`, body = (s) => `<!DOCTYPE html><html><head>${link('authors')}${link('books')}</head><body><p data-t-list="authors">${s}</p></body></html>`;
    const cases = { base: ['{authors.name}', '著者0'], 'T-01': ['{authors.books._length}', '10'], 'T-02': ['<i data-t-list="authors.books">{authors.books.title}</i>', '本0本1000'], 'T-03': ['{authors.magazines._length},{authors.memo}', ','], 'T-04': ['{authors.books._length}:{authors.books._total}:{authors.name}', '10:10:著者0'] }, ms = {};
    for (const [id, [s, want]] of Object.entries(cases)) { const books = make(id); ms[id] = Infinity; for (let k = 0; k < (id === 'T-02' ? 1 : 3); k++) { const t = performance.now(), h = await processHTML(body(s), { _sys: { query: {}, params: {} } }, async () => null, async (x) => (x.includes('books') ? books : authors)); ms[id] = Math.min(ms[id], performance.now() - t); reads[id + 'n'] = k + 1;
        if (!k && id !== 'base') ok(id + ' の表示', /<p>(.*?)<\/p>/.exec(h)[1].replace(/<[^>]*>/g, '').slice(0, want.length || 9), want); }
      if (id !== 'base') { const per = Math.round((reads[id] || 0) / reads[id + 'n'] / (N * 10)); say(`${id}: 本 1 件あたり author_id を ${per} 回読む。${Math.round(ms[id])} ミリ秒（関連なし ${Math.round(ms.base)}）`); ok(id + ' の回数', per <= 20, true); if (id !== 'T-02') ok(id + ' の時間', ms[id] < ms.base * 5 + 1000, true); } }
    const dir = project(TMP + '/a', [{ file: 'x.html', html: body('{authors.name}').replace('</head>', '<script src="bracify.js"></script></head>') }, { file: 'y.html', html: body('{authors.name}:{authors.books._length}').replace('</head>', '<script src="bracify.js"></script></head>') }], { authors, books: make('z') }), b = await chrome(), t = {};
    for (const f of ['x', 'y', 'x', 'y']) { const p = await localTab(b, dir), s = performance.now(); await p.goto(pathToFileURL(`${dir}/${f}.html`).href); await p.waitForFunction((n) => document.querySelectorAll('p').length === n && !document.body.textContent.includes('{'), N, { timeout: 30000 }); t[f] = Math.min(t[f] || 1e9, performance.now() - s); if (f === 'y') ok('T-05 の表示', await p.$eval('p', (e) => e.textContent), '著者0:10'); await p.context().close(); }
    say(`T-05: ローカルモードで ${Math.round(t.y)} ミリ秒（関連なし ${Math.round(t.x)}）`); ok('T-05 の時間', t.y < t.x * 5 + 1000, true); },
};
run.prod = run.dev;
(async () => {
  if (rows.some((r) => r.feed)) feedUrl = await listen(http.createServer((q, s) => s.end('<?xml version="1.0"?><rss version="2.0"><channel><title>B</title><item><guid>f1</guid><title>知らせ1</title></item><item><guid>f2</guid><title>知らせ2</title></item></channel></rss>'))) + 'feed.xml';
  try { await run[MODE](); } catch (e) { ok('スクリプト', e.stack, '最後まで動く'); }
  for (const c of closers.reverse()) await c(); fs.rmSync(TMP, { recursive: true, force: true });
  say(`${MODE}: ${n - ng} / ${n} OK`); process.exit(ng || !n ? 1 : 0);
})();
```

## 3. 結果の表

### 3.1 逆方向

| ID | 読み込み | 書き方 | 結果 | 知らせ | 確かめること |
|---|---|---|---|---|---|
| E-01 | `authors books` | `authors > {authors.books._length}`<br>`authors > {authors.books._length + 1}`<br>`authors > {authors.books._total}`<br>`authors > <a href="x.html?n={authors.books._length}">x</a>` | 1 / 2 / 0<br>2 / 3 / 1<br>1 / 2 / 0<br>x.html?n=1 / x.html?n=2 / x.html?n=0 | - | 数値と文字列の id、空の外部キー、`_total`、属性の中 |
| E-02 | `authors books` | `authors > authors.books > {authors.books.title}`<br>`authors > authors.books > {authors.books._index + 1}:{authors.books.author.name}` | 灯台 / 台所・星 / ×<br>1:森 / 1:林・2:林 / × | - | 入れ子の一覧、番号、外側の著者 |
| E-03 | `authors books` | `books > {books.author.books._length}` | 1 / 2 / 2 / 空 | - | 連鎖。著者の無い本は 0 でなく空 |
| E-04 | `authors books` | `authors > ?authors.books > {authors.name}`<br>`authors > ?!authors.books._length > {authors.name}`<br>`authors > ?authors.books._length:gte=2 > {authors.name}` | 森 / 林 / ×<br>× / × / 原<br>× / 林 / × | - | `data-t-if` |
| E-05 | `authors books` | `authors > {authors.books.title}` | 灯台 / 空 / 空 | - | 1 件なら項目が出る |
| E-06 | `authors books` | `authors > {authors.books}`<br>`authors > authors.books > {authors.books}`<br>`authors > {authors.books \| default: 'なし'}` | 空 / 空 / 空<br>空 / 空・空 / ×<br>なし / なし / なし | - | `[object Object]` を出さない |
| E-07 | `author=authors?id=2&_limit=1 books` | `{author.books._length}`<br>`@author > {author.books._length}`<br>`@author > {books._length}`<br>`@author > author.books > {author.books.title}` | 2<br>2<br>4<br>台所・星 | - | 1 件の著者。scope の中の短い名前は全体 |
| E-08 | `countryFilter=authors?country={?country} books` | `countryFilter > {countryFilter.books._length}` | 1 / 2 / 0 | - | 行の側は条件つきでよい |
| E-08b | `countryFilter=authors?country={?country} books ←country=JP` | `countryFilter > {countryFilter.name}:{countryFilter.books._length}` | 森:1 / 原:0 | - | URL の値で絞り込む |
| E-09 | `topReviews=reviews authors bookList=books` | `topReviews > {topReviews.book.title}`<br>`authors > {authors.books._length}` | 台所<br>1 / 2 / 0 | - | データ名で探す（正方向・逆方向） |
| E-10 | `authors books newBooks=books?id:gte=3` | `authors > {authors.newBooks._length}`<br>`authors > {authors.books._length}` | 0 / 1 / 0<br>1 / 2 / 0 | - | 条件つきを名前で選ぶ |
| E-11 | `authors books=books?_limit=1 allBooks=books` | `authors > {authors.books._length}` | 1 / 0 / 0 | `K4 authors.books books` | 名前が優先 |
| E-12 | `authors newBooks=books?id:gte=3` | `authors > {authors.books._length}` | 空 / 空 / 空 | `K2 authors.books books` | 絞り込んだものだけ |
| E-12b | `authors newBooks=books?id:gte=3 oldBooks=books?id:lt=3` | `authors > {authors.books._length}`<br>`authors > authors.books > {authors.books.title}` | 空 / 空 / 空<br>× / × / × | `K2 authors.books books` | 2 つあっても使わない |
| E-12c | `authors newBooks=books?status={?s}` | `authors > {authors.books._length}` | 空 / 空 / 空 | `K2 authors.books books` | 値が空の条件も「絞り込み」（URL によって使うソースが変わらない） |
| E-12d | `authors titles=books?_fields=title,author_id` | `authors > {authors.books._length}` | 空 / 空 / 空 | `K2 authors.books books` | `_fields` だけでも「絞り込み」 |
| E-13 | `authors sorted=books?_sort=id&_order=desc` | `authors > authors.books > {authors.books.title}` | 灯台 / 星・台所 / × | - | `_sort`・`_order` だけなら条件なし。元の並びを保つ |
| E-13b | `authors b2=books?_sort=id&_order=desc b1=books?_sort=id` | `authors > authors.books > {authors.books.title}` | 灯台 / 台所・星 / × | - | 2 つあれば、名前の文字順で最初（`b1`） |
| E-14 | `authors drafts` | `authors > {authors.drafts._length}`<br>`authors > ?!authors.drafts._length > {authors.name}` | 0 / 0 / 0<br>森 / 林 / 原 | - | データが 0 件なら 0 |
| E-15 | `authors` | `authors > {authors.books._length}`<br>`authors > authors.books > {authors.books.title}` | 空 / 空 / 空<br>× / × / × | `K5 authors.books books` | 読み込んでいない |
| E-16 | `authors books=books?_fields=title` | `authors > {authors.books._length}` | 空 / 空 / 空 | `K3 authors.books books author_id` | 0 にならない |
| E-17 | `authors editors=authors books` | `editors > {editors.books._length}`<br>`authors > {authors.books._length}`<br>`books > {books.author.name}/{books.editor.name}` | 0 / 1 / 0<br>1 / 2 / 0<br>森/林 / 林/ / 林/ / / | - | 外部キーが 2 つ、同じデータを 2 つの名前で読む |
| E-17b | `editors=authors authors books` | `editors > {editors.books._length}`<br>`authors > {authors.books._length}` | 0 / 1 / 0<br>1 / 2 / 0 | - | 逆の順番で読んでも同じ |
| E-18 | `editors=authors zines` | `editors > {editors.zines._length}` | 1 / 2 / 0 | `K6 editors.zines author_id zines editor_id` | `editor_id` の項目が 1 件も無い |
| E-19 | `book=books?id=2&_limit=1 authors` | `{book.author.name}`<br>`{book.author.books._length}` | 林<br>空 | `K2 book.author.books books` | 1 にならない |
| E-20 | `book=books?id=2&_limit=1 authors books` | `{book.author.name}`<br>`{book.author.books._length}`<br>`book.author.books > {book.author.books.title}` | 林<br>2<br>台所 / 星 | - | 本の全件を足せば、著者の本の件数が出る |
| E-21 | `parents children` | `parents > {parents.children._length}` | 0 / 2 | - | `children` という名前のデータ |
| E-22 | `categories children` | `categories > {categories.children._length}` | 空 / 空 / 空 | `K3 categories.children children category_id` | categories の子は探さない |
| E-23 | `movies boxes categories items` | `{movies.items._length}`<br>`{boxes.items._length}`<br>`categories > {categories.items._length}` | 2<br>3<br>0 / 1 / 0 | - | 単数形（s・es・ies） |
| E-24 | `authors memos` | `authors > {authors.memos._length}` | 1 / 0 / 0 | - | `authorId` は数え、配列は数えない |
| E-25 | `stores pens` | `stores > {stores.pens}`<br>`stores > {stores.pens._length}` | 多数 / 空 / 空<br>2 / 1 / 0 | - | 項目があれば（空文字でも）データが優先で、`_length` は文字数。無いレコードだけ関連 |
| E-26 | `products` | `products > {products.brand.name}` | 空 | `K1 products.brand brands` | 皿と出ない |
| E-27 | `authors +books` | `authors > {authors.books._length}` | 1 / 2 / 0 | - | `<body>` の `<link>` |
| E-27b | `+authors +books` | `authors > authors.books > {authors.books.title}` | 灯台 / 台所・星 / × | - | 両方が `<body>` |
| E-27c | `authors books+` | `authors > {authors.books._length}` | 空 / 空 / 空 | `K5 authors.books books` | 使う場所より後の `<link>` は使わない。CSR でも同じ |
| E-28 | `authors` | `authors > $mine=books?author_id={authors.id} > {authors.mine._length}` | 1 / 2 / 0 | - | 行の中の `<link>` は、その行だけで使う |
| E-29 | `entries=FEED replies` | `entries > {entries.replies._length}` | 2 / 0 | - | 外部フィードの項目 |
| E-29b | `news=FEED replies` | `news > {news.replies._length}` | 空 / 空 | `K3 news.replies replies new_id` | データ名が無いので、ソース名だけで探す |
| E-30 | `authors books` | `authors > authors.books > {authors.books.author}`<br>`authors > authors.books > {authors.books.author \| default: 'なし'}`<br>`authors > authors.books > {authors.books.author.books._length}` | 空 / 空・空 / ×<br>なし / なし・なし / ×<br>1 / 2・2 / × | - | 関連の先の関連も文字にしない。件数へはたどれる |

### 3.2 親子

| ID | 読み込み | 書き方 | 結果 | 知らせ | 確かめること |
|---|---|---|---|---|---|
| P-01 | `categories` | `categories > {categories.parent.name}`<br>`categories > {categories.parent}`<br>`categories > {categories.parent \| default: 'なし'}`<br>`categories > ?categories.parent > {categories.name}`<br>`categories > @categories.parent > {name}` | 空 / 本 / 本<br>空 / 空 / 空<br>なし / なし / なし<br>× / 小説 / 詩<br>空 / 本 / 本 | - | `data-t-if`・`data-t-scope` でも使える |
| P-02 | `categories` | `categories > {categories.children._length}`<br>`categories > categories.children > {categories.children.name}`<br>`categories > categories.children > {categories.children.parent.name}` | 2 / 0 / 0<br>小説・詩 / × / ×<br>本・本 / × / × | - | 子から親へ戻る |
| P-03 | `category=categories?id=2&_limit=1` | `{category.parent.name}`<br>`{category.children._length}` | 空<br>空 | `K2p category.parent categories categories`<br>`K2p category.children categories categories` | 0 にならない |
| P-04 | `category=categories?id=2&_limit=1 categories` | `{category.parent.name}`<br>`{category.children._length}`<br>`@category > {category.parent.name}` | 本<br>0<br>本 | - | カテゴリーの全件を足せば、親と子が出る |
| P-04b | `category=categories?id=1&_limit=1 cats=categories` | `{category.parent.name}`<br>`{category.children._length}` | 空<br>2 | - | 別の名前でもよい |
| P-05 | `categories=categories?id=1` | `categories > {categories.children._length}` | 空 | `K2p categories.children categories all_categories` | 0 にならない |
| P-05b | `categories=categories?_limit=1` | `{categories.children._length}` | 空 | `K2p categories.children categories all_categories` | `_limit` でも同じ |
| P-05c | `categories=categories?id=1 allCategories=categories` | `categories > {categories.children._length}` | 2 | - | 別の名前で全件を読めば出る |
| P-05d | `categories=categories?name:ne=詩` | `categories > {categories.children._length}` | 1 / 0 | - | `id`・`_limit`・`_offset` のほかの条件なら使う |
| P-06 | `nodes` | `nodes > {nodes.parent.parent.parent.name}`<br>`nodes > {nodes.parent.name}`<br>`nodes > {nodes.children._length}`<br>`nodes > nodes.children > {nodes.children.children.name}` | A / C / B / 空 / 空<br>A / C / B / 空 / 空<br>1 / 1 / 1 / 0 / 0<br>A / B / C / × / × | - | 自分自身・互いを指す循環、空の `parent_id`、無い親。書いた段数で終わる |
| P-07 | `trees` | `trees > {trees.parent.name}`<br>`trees > {trees.children._length}` | 空 / 根<br>1 / 0 | - | `parentId` |
| P-08 | `odds` | `odds > {odds.parent.name}`<br>`odds > {odds.children._length}` | K / P<br>1 / 1 | - | id が `__proto__`・`constructor` |
| P-09 | `authors` | `authors > {authors.children._length}`<br>`authors > {authors.parent.name}` | 空 / 空 / 空<br>空 / 空 / 空 | - | `parent_id` を持たないデータでは、ふつうの項目名。知らせも出ない |
| P-10 | `nodes` | `nodes > nodes.children > nodes.children.children > nodes.children.children.children > {nodes.children.children.children.name}` | A / C / B / × / × | - | 循環を一覧の入れ子でたどっても、書いた段数で終わる |

### 3.3 知らせの条件

| ID | 読み込み | 書き方 | 結果 | 知らせ | 確かめること |
|---|---|---|---|---|---|
| M-01 | `authors` | `authors > {authors.nickname}`<br>`authors > {authors.nickname.short}` | 空 / 空 / 空<br>空 / 空 / 空 | - | 項目の書き忘れとは区別できないので、知らせない |
| M-02 | `authors published=books?status=published books=books?status=published` | `authors > {authors.books._length}` | 1 / 1 / 0 | - | `status` のような条件の `books` は知らせない |
| M-03 | `authors ←x=visitor57` | `authors > ?authors.{?x}._length > {authors.name}` | × / × / × | - | 訪問者が決めた名前は知らせない |
| M-04 | `authors ←x=visitor57` | `authors > ?{authors.magazines._length} > {authors.name}` | × / × / × | `K5 authors.magazines magazines` | `data-t-if` の `{ }` の中に作者が書いた名前は知らせる |
| M-05 | `authors ←x=visitor57` | `authors > {authors.books$._length}`<br>`authors > authors.bo<i>ok > {authors.name}` | 空 / 空 / 空<br>× / × / × | - | 記号のある名前は、置き換えずに、知らせない |
| M-06 | `authors 蔵書=books` | `authors > {authors.蔵書._length}`<br>`authors > {authors.雑誌._length}` | 1 / 2 / 0<br>空 / 空 / 空 | `K5 authors.雑誌 雑誌` | 日本語の名前 |
| M-07 | `a=authors` | `a > {a.[x×98]._length}`<br>`a > {a.[y×99]._length}` | 空 / 空 / 空<br>空 / 空 / 空 | `K5 a.[x×98] [x×98]` | パスは 100 文字まで。101 文字は知らせない |
| M-08 | `authors books=books?author_id={?a} ←a=visitor57` | `authors > {authors.books._length}` | 0 / 0 / 0 | - | URL の値で 0 件になっても、知らせに URL の値が入らない |
| M-09 | `authors products=products` | `products > ?products.brand > {products.name}` | × | `K1 products.brand brands` | `data-t-if` でも知らせる |
| M-10 | `news=authors zines=zines?_fields=id` | `news > {news.zines._length}` | 空 / 空 / 空 | `K3 news.zines zines new_id` | 外部キーの候補が 2 つ以上あるときは、最初の候補（ソース名の単数形）を書く |
| M-11 | `items` | `items > {items.category.name}`<br>`items > {items.box.name}`<br>`items > {items.movie.id}` | 空 / 空 / 空 / 空<br>空 / 空 / 空 / 空<br>空 / 空 / 空 / 空 | `K1 items.category categories`<br>`K1 items.box boxes`<br>`K1 items.movie movies` | 自然な複数形を勧める（`y` は `ies`、`x` は `es`） |
| M-12 | `rooms desk` | `rooms > {rooms.desk.name}` | 空 / 空 / 空 / 棚 | - | `desk_id`・`deskId` の項目があれば、空文字・`null` でも正方向とみなして空にし、逆方向（`desk` の `room_id`）へ進まない。項目の無い行だけ逆方向 |

### 3.4 今まで通りの書き方（互換性）

変更前の版でも、すべて OK になる（`MODE=base`）。1 つだけ、変更前と違ってよいものがある: ローカルモードでページを切り替えた後、変更前は前のページだけが読んだデータが残り、C-04 の `{parent.name}` や C-05 の `books` の欄に出ていた。今の版は、直接開いたときと同じ「結果」になる（`navlocal`。直したずれ）。`MODE=embed` では、ページの HTML 全体が変更前と同じことも確かめる。

| ID | 読み込み | 書き方 | 結果 | 知らせ | 確かめること |
|---|---|---|---|---|---|
| C-01 | `authors books reviews` | `books > {books.author.name}`<br>`reviews > {reviews.book.author.name}`<br>`books > @books.author > {name}`<br>`books > ?books.author.country=JP > {books.title}` | 森 / 林 / 林 / 空<br>林<br>森 / 林 / 林 / 空<br>灯台 / × / × / × | - | 正方向と連鎖 |
| C-02 | `authors books` | `authors > books > {books.author.name}`<br>`authors > books > ?books.author > {books.title}` | 森・空・空・空 / 空・林・林・空 / 空・空・空・空<br>灯台 / 台所・星 / × | - | 行の中に全部の本を入れ子にすると、その著者の本だけに出る |
| C-03 | `category=categories?id=2&_limit=1 items` | `@category > {category.name}`<br>`items > {items.category.name}` | 小説<br>小説 / 空 / 空 / 空 | `K3 items.category category item_id` | 名前の 4 番目の候補（`category` そのもの）。`category_id` の項目が無い行は逆方向として探すので、知らせが出る（項目があって空なら出ない。M-12） |
| C-04 | `category=categories?id=2&_limit=1 categories` | `@category > {parent.name}`<br>`@category > <input name="parent">` | 空<br>空 | - | scope の中の短い書き方、フォームの自動入力 |
| C-05 | `author=authors?id=1&_limit=1 bookList=books` | `@author > <input name="books">`<br>`@author > <input name="name">` | 空<br>森 | - | 自動入力は、別の名前で読んだデータの関連をたどらない |
| C-06 | `author=authors?id=1&_limit=1 books` | `@author > <input name="books">` | [object Object],[object Object],[object Object],[object Object] | - | 最上位の `books` に当たる今の動き |
| C-07 | `authors books` | `authors > {authors.meta.books}`<br>`authors > {authors.__proto__}`<br>`authors > {authors.constructor}` | 空 / 空 / 空<br>空 / 空 / 空<br>空 / 空 / 空 | - | ふつうの項目の中と、JavaScript の内部の名前は、関連にならない |
| C-07b | `authors books ←author_id=1` | `{_sys.query.author.name}` | 森 | - | 今と同じ |
| C-08 | `authors books` | `authors > {authors.books}`<br>`authors > {authors.books \| default: 'なし'}`<br>`{authors.name}`<br>`{books._length}` | 空 / 空 / 空<br>なし / なし / なし<br>空<br>4 | - | 関連そのものを書いた表示は、変更前と同じ |
| C-09 | `authors books` | `books > {books.author}` | [object Object] / [object Object] / [object Object] / 空 | - | 名前の合うデータがある正方向は、今のまま |
| C-10 | `book=books?id=2&_limit=1 authors category=categories?id=2&_limit=1 categories` | `@book > <input name="author.name">`<br>`@category > <input name="category.parent.name">` | 空<br>空 | - | フォームの自動入力は、点でつないだ名前でも関連をたどらない |

### 3.5 見せない値（パスワードの項目など）

`type="password"` の項目は、`<meta name="bracify-access" content="admin">` の無いページに渡らないので、関連をたどっても見えない。`himitsu57` がページのソースとログに無いことも見る。ローカルモードと、ファイルを配るだけのサーバーは、パスワードの項目を見分けられない（`docs/ja/local-mode.md`）ので、`csr`・`local`・`navlocal` では動かさない。

| ID | 読み込み | 書き方 | 結果 | 知らせ | 確かめること |
|---|---|---|---|---|---|
| Q-01 | `teams members logs` | `logs > {logs.member.name}:{logs.member.password}`<br>`teams > teams.members > {teams.members.name}:{teams.members.password}`<br>`logs > ?logs.member.password > {logs.id}`<br>`logs > {logs.member.password \| default: 'なし'}` | 佐藤:<br>佐藤:<br>×<br>なし | - | 正方向・逆方向のどちらでも、値も有無も見えない |
| Q-02 | `authors keys` | `authors > {authors.keys._length}`<br>`keys > {keys.label}:{keys.author.name}` | 空 / 空 / 空<br>鍵: | `K3 authors.keys keys author_id` | 外部キーがパスワードの項目なら、0 でも 1 でもなく空。正方向でも結び付かない |
| Q-03 | `teams members authors keys ADMIN` | `teams > teams.members > {teams.members.password}`<br>`authors > {authors.keys._length}` | himitsu57<br>1 / 0 / 0 | - | 管理者だけが見るページには渡る（開発モード） |
| Q-04 | `staff` | `staff > {staff.parent.name}:{staff.parent.password}`<br>`staff > staff.children > {staff.children.parent.name}:{staff.children.parent.password}`<br>`staff > ?staff.parent.password > {staff.name}` | : / 甲:<br>甲: / ×<br>× / × | - | 親子でも、値も有無も見えない |
| Q-05 | `logs teams people=members` | `logs > {logs.member.name}:{logs.member.password}`<br>`teams > teams.members > {teams.members.name}:{teams.members.password}` | 佐藤:<br>佐藤: | - | 別の名前で読み、データ名で探しても同じ |
| Q-06 | `teams mails` | `teams > teams.mails > {teams.mails.name}:{teams.mails.photo}:{teams.mails.password}`<br>`teams > teams.mails > ?teams.mails.photo > {teams.mails.name}` | 便::<br>× | - | 通知するフォーム（`data-t-notify`）のファイルとパスワード |
| Q-07 | `teams mails ADMIN` | `teams > teams.mails > {teams.mails.name}:{teams.mails.photo}:{teams.mails.password}` | 便:: | - | 同じ。管理者だけが見るページ（開発モード） |
| Q-08 | `members logs` | `logs > $hit=staff?name={logs.member.password}&_sort={logs.member.password} > {hit._length}` | 2 | - | 条件と並び替えに使っても空として扱う（絞り込まれない） |
| Q-09 | `members logs` | `logs > <form method="POST" action="_sys/data/logs.json?_method=PUT&id=1"><input name="backup" value="{logs.member.password}"></form>` | 使えない欄 | - | 関連の先のパスワードを入れた欄は使えなくなり、空の値で上書きしない（`cli` では除く。書き出しでは値が空なだけ） |

## 4. 知らせの文

`MODE=dev`・`prod` はサーバーのログ、`cli` は書き出しの警告、`local` はブラウザのコンソール（K6 は `console.info`、ほかは `console.warn`）から集め、3 節の「知らせ」と過不足なく同じかを見る。文の前に、ログの既存の言葉（`[Engine] WARNING: ` など）が付いていてもよい。

| 記号 | 出る場合 | 文（`{1}` は書いたパス、`{2}` から後は表に書いた名前） |
|---|---|---|
| K1 | 外部キーに値があるのに、使えるデータが無い | `"{1}": no data source for it. Add <link data-t-source="{2}" href="_sys/data/{2}.json"> before it.` |
| K2 | 逆方向で、絞り込んだものしか無い | `"{1}": every data source that reads "{2}" has conditions. Name the one to use "{2}", or add <link data-t-source="{2}" href="_sys/data/{2}.json"> (all its records will be in the page source).` |
| K2p | `parent`・`children` で、使えるものが無い | `"{1}": every data source that reads "{2}" has conditions. Add <link data-t-source="{3}" href="_sys/data/{2}.json"> (all its records will be in the page source).` |
| K3 | データはあるが、外部キーの項目が 1 件も無い | `"{1}": no record of "{2}" has {3}.` |
| K4 | 名前で選んだデータが、一部だけ | `"{1}": only part of "{2}" is loaded (id / _limit / _offset), so records may be missing.` |
| K5 | 一覧か件数で、項目もデータも無い | `"{1}": no such field, and no data source "{2}" is loaded.` |
| K6 | ソース名の外部キーが無く、データ名の方を使った | `Note: "{1}" uses {2}, because no record of "{3}" has {4}.` |

## 5. スクリプトが確かめる、表のほかの項目

| ID | 動かし方 | 操作 | 期待結果 |
|---|---|---|---|
| N-01 | `nav` | 本番モードのサーバーの 1 つのタブで、表の全ページを順に、続けて逆順に `Bracify.navigate` で切り替える | どのページも 3 節の「結果」と同じ。`window.__k` が残る（再読み込みしていない） |
| N-02 | `navlocal` | ローカルモード（`file://`。フォルダを選んだ状態）で同じことをする | 同じ。前のページだけが読んだデータを使わない。たとえば `books` を読むページから E-15 へ切り替えても空、`parents` を読む E-21 の後の P-01 でも「父」と出ない |
| N-03 | `hyd` | サーバーのページを開いて、JavaScript が動き終わるのを待つ | 表示はサーバーの HTML と同じ「結果」。ブラウザのコンソールに知らせが 1 つも出ない |
| N-04 | `csr` | ファイルを配るだけのサーバーで開く（埋め込みデータなし。ブラウザが `_sys/data/*.json` を読む） | 3 節の「結果」と同じ。`http` で開くページは訪問者のブラウザになりうるので、コンソールに知らせが 1 つも出ない |
| N-05 | `placed` | 作者が直接置いた値（①② `window.__BRACIFY_DATA__`、③ `mock-data.json`）の `memo` と `pages` を、①ローカルモード ②ファイルを配るだけのサーバー ③静的書き出しで、`one.html` を開いた後に `two` → `one` → `two` と切り替えて見る | どのページでも `{text}` が「手書き」のまま（今まで通り）。`pages` を関連に使えるのは、`<link>` で宣言した③だけ（森 2・林 0・原 0）で、①②は空 |
| W-01 | `notice` | 開発モードで E-12 を 3 回と、同じ文の知らせが出る E-12b を開く | 合わせてログに 1 行だけ（起動中に、同じ文は 1 回） |
| W-02 | `notice` | 続けて、無い名前を 1,200 個書いたページ → E-15 → E-12 を開く | ログの知らせは合わせて 1,000 行で止まる。E-15 の新しい知らせは出ず、E-12 の知らせも 2 回目は出ない |
| W-03 | `dev`・`prod`・`notice` | 全ページの HTML とログを調べる | ページの HTML に知らせの文が無い。ログの知らせに、URL の値（`visitor57`）とレコードの値（灯台など）が無い。ログのどこにも `himitsu57` が無い |
| W-04 | `local` | 1 ページを開くごとに、コンソールの知らせを数える | 同じ文は 1 回だけ。K6 は `info`、ほかは `warning` |
| W-05 | `notice` | M-11 のログの文にある `<link>` を、そのまま 3 つとも足して開き直す | 「小説」「箱」「1」が出る。新しい知らせは出ない |
| V-01 | `embed` | 全ページを、変更前の版と今の版で開き、`#__bracify_state__` を比べる | 1 文字も違わない。`books` を読まないページの HTML に「灯台」が無い |
| V-02 | `embed` | 3.4 節のページの HTML 全体を比べる | 1 文字も違わない（ポート番号を除く） |
| V-03 | `embed` | `examples/bracify-books` を両方の版の CLI で書き出して比べる | HTML のファイル名と中身が、すべて同じ |
| S-01〜S-09 | `studio` | 関連を書いたページのあるプロジェクトを `schema-scanner.cjs` の `scan` で調べる | `authors` に `books`・`bookList`・`drafts`、`books` に `author`・`editor`、`categories` に `parent`・`children`、`parents` に `children`、`children` に `parent`、`pens` に `store` ができない（`{books.author.name}` のように、後ろに続きのある書き方だけで見つかった名前）。続きの無い名前（`{zines.author}`・`{stores.zines}`）は項目のまま。`nickname`（ふつうの項目）、`stores` の `pens`（レコードにある）、`zines` の `editor`（フォームにある）、`drafts` の `author`（`author_id` がどこにも無い）は残る |
| S-10 | `studio` | Studio でそのフォルダを開き、`authors` のデータの画面を見る | 「Create Record」の欄が `country`・`meta`・`name`・`nickname` だけ |
| S-11 | `studio` | 続けて `name` だけ「新人」と入れて保存し、森（id 1）の「Edit」を開いて、何も変えずに「Save」を押す | `authors.json` は 4 件で、どのレコードにも `books`・`bookList`・`drafts` の項目が無い |
| S-12 | `studio` | 続けて、そのプロジェクトのページを開く | 森 1・林 2・原 0・新人 0（保存しても関連が消えない） |
| T-01〜T-04 | `speed` | 著者 1,000 人 × 本 10,000 冊。順に、件数だけ、本の一覧を入れ子（10,000 行）、無い名前（知らせのある場合）、件数を 2 回 | 本 1 件あたり `author_id` を読む回数が 20 回以下。著者ごとに全件を調べると 1,000 回になる。この回数は、機械の速さに左右されない |
| T-05 | `speed` | T-01 と同じページを、ローカルモードの Chromium で開く | 著者 0 が 10 件。時間は下のとおり |

時間は、同じデータを読んで `{authors.name}` だけを出すページを基準にする。T-01〜T-04 は 3 回、T-05 は 2 回測って、最も速い値を使う（T-02 は、出す行の数が基準と違うので、1 回だけ動かして回数だけを見る）。合格は「基準 × 5 + 1 秒」未満。これは固まりを見つけるための広い幅で、比例しているかは、ばらつきの無い「回数」で決める。時間だけが NG のときは、ほかを止めて `MODE=speed` をもう 1 度動かし、2 回続けて NG なら不合格にする。

## 6. 手で行う確認

| ID | 操作 | 期待結果 |
|---|---|---|
| H-01 | `cd "$R" && npm test` | 失敗 0 件。飛ばした数（skipped）が変更前の版と同じ |
| H-02 | `cd "$R/engine" && node --test tests/*.test.js` | 同じ（`npm test` に入らない、直下のテスト） |
| H-03 | `git -C "$R" diff $BASEREV -- engine/tests/core/data_relation.test.js` | 差分が無い（正方向の今までのテストを変えずに通っている） |
| H-04 | `cmp "$R/engine/lib/engine.cjs" "$R/examples/bracify-books/bracify.js"` | 何も出ない（同じ） |
| H-05 | `docs/ja/attributes.md`「データの自動リレーション」の 2 つ目の HTML の例（逆向きと親子）を、例のコメントのデータで動かす | `<h2>` が「森 (1 冊)」、`<li>` が「灯台」。カテゴリーは「本 (親: 、子: 1 件)」「小説 (親: 本、子: 0 件)」 |
| H-06 | 同じ節の「使うときの注意」「別の名前で読み込むとき・外部キーが 2 つあるとき」の文を 1 つずつ、3 節の行と見比べる | 食い違いが無い。少なくとも、条件つきの件数（M-02・E-11）、`_fields`（E-16）、scope（E-07）、空になる場合（E-15・E-16・P-09）、データ名で探す（E-09・E-12）、`book.html`（E-19・E-20）、`parent`・`children` が使わない条件（P-05）、`children` という名前（E-22）、`countryFilter`（E-08）、`newBooks`（E-10）、`editors`（E-17・E-18） |
| H-07 | `git -C "$R" diff $BASEREV --stat -- docs/ja docs/en` を見て、変わったファイルの ja と en を並べて読む | 変わったファイルが ja と en で同じ組。見出し・表の行・箇条書き・HTML の例の数が同じで、片方だけの説明が無い |
| H-08 | `CHANGELOG.md` を読む | 次がすべて、利用者の言葉で書いてある: 空だった書き方に値が出ること、`data-t-if="!authors.books"` の結果が変わりうること、別の名前で読んだデータでも正方向が出ること、`parent`・`children`、項目の無いレコードに関連が出ること、ログの知らせ、Data 画面から関連の名前が消えること |
| H-09 | `git -C "$R" diff $BASEREV -- docs/ja/settings.md studio engine/server/settings.cjs` | 新しい設定が無い（設定を足していないので、`settings.md` の行も要らない） |
| H-10 | E-15 のページを `index.html` という名前で置いたフォルダを用意する。Studio のアプリ（`cd "$R" && npm start`）で「Open project」を押してフォルダを選び、「Start preview」→「Open preview」 | メニューの「Help」→「Show log」のファイルに K5 の文がある。ブラウザのページは、件数のところが空なだけで、文は出ない |
| H-11 | 続けて、`index.html` に `<link data-t-source="books" href="_sys/data/books.json">` を足して保存する。終わったら「Remove from list」で一覧から外す（一覧はホームの `.bracify/studio` に残る） | 開き直さなくても「1 / 2 / 0」になる（知らせのとおりに直すと動く） |
| H-12 | `docs/ja/concept.md` の確認項目 7 つを読み、下と照らす | 7 つとも「はい」。(1)(2) 手順は、HTML に `<link>` を足す → `{authors.books._length}` と書く → Studio のプレビューで見る、だけ（H-10・H-11）。(3) 新しい設定なし（H-09）。(4) 外部サービスなし。(5) 読み忘れ・絞り込みでは空になり、一部だけの件数を黙って出さない（E-12・E-15・E-19・P-03）。(6) 特定の環境の前提なし。(7) SSR と CSR で同じ（N-01〜N-04） |

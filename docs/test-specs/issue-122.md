# テスト仕様書: 作成日時・更新日時の自動記録、`{_sys.now}` / `{_sys.today}`、サイトのタイムゾーン（#122）

## 1. 目的と対象

レコードの作成日時と更新日時（`_created_at`・`_updated_at`。以下「記録の項目」）を Bracify が付け、送る人が偽れないこと、`{_sys.today}` と日付の条件・`date` パイプが、サーバーや閲覧者の端末でなくサイトのタイムゾーンで決まることを確かめる。あわせて、それ以外のデータ・並び順・比較が変わらないことと、仕様どおり残る制限が書いてあるとおりであることを確かめる。

- 期待結果のもと: issue #122、仕様（確定版 v3。以下「仕様」。「節」はその節番号、「16.4-n」は受け入れ条件の番号）、`docs/ja/`と `docs/en/`（コミット 389cd62・51e01e5・fdaaa7b）。加えて、実装の途中で決めたこと（8 節の「追加の決定」）: 100 文字を超える値の `date` パイプは時差を読まず変更前と同じ、長い空白を含む値でも描画が遅くならない。実装からは作っていない。
- 対象: Data API、`data-t-source`・`data-t-if`・`data-t-scope`、確認画面・受信一覧・通知・添付、Studio（データ管理・設定・登録・公開・書き出し）、SSR・ローカルモード・SPA 遷移・静的な書き出し、データのファイルとの同期（#148）、1 件だけのデータ（#149）。
- 対象外: 仕様 16.6 の「範囲外で見つけた問題」の修正、#113（作成者の記録）、#56（ローカルモードの書き込み）。

## 2. 前提

### 2.1 環境

Node.js 20 以上、`npm install` 済み、Playwright（Chromium）。QA 環境では、どのフォルダからでも `require('playwright')` で使える。無い環境では、リポジトリの外の一時フォルダで `npm install playwright && npx playwright install chromium` を実行し、そこに `t122.cjs` を置いて動かす。サーバーのプロジェクトはリポジトリの外の一時フォルダに作られ、終わると消える。

```bash
R=/home/user/bracify-122                       # 確かめる版（npm install 済み）
BASE_SHA=f076b68                               # 土台（#122 の変更の前）
Q=$(mktemp -d); export BASE_REPO=$Q/base       # 土台の写し（P-05 と 17 節で使う）
mkdir -p $BASE_REPO/node_modules/@bracify && git -C $R archive $BASE_SHA | tar x -C $BASE_REPO
for f in $R/node_modules/*; do n=$(basename $f); [ $n = @bracify ] || ln -s $f $BASE_REPO/node_modules/$n; done
ln -s $BASE_REPO/engine $BASE_REPO/node_modules/@bracify/engine
```

### 2.2 動かしかた

2.4 のスクリプトを取り出し、この仕様書を渡すと、3〜18 節の項目をすべて動かして、項目ごとに `OK` / `NG` と、違ったところの実際の値・期待する値を出す。項目はそれぞれ新しいフォルダとサーバーを使い、互いに独立している。

```bash
awk '/^```js t122.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-122.md > $Q/t122.cjs
node $Q/t122.cjs $R $R/docs/test-specs/issue-122.md             # すべて（4 つずつ並べて、1〜2 分）
node $Q/t122.cjs $R $R/docs/test-specs/issue-122.md C- P-01     # ID の先頭で選ぶ
```

`JOBS=1` で 1 つずつ、`KEEP=1` で一時フォルダを残す。確認方法が「目」の項目（D-09・A-02）と 19 節は、表のとおりに手で行う。

### 2.3 時刻とタイムゾーンの変えかた

「今」に左右される項目も、いつ動かしても同じ結果になるよう、3 つを別々に変える。

| 何を | 変えかた |
|---|---|
| サーバー・Studio・CLI ビルドの時計 | `node -r clock.cjs` で `Date` を差し替える（製品の側の仕組みは使わない）。`now` に渡した時刻で止まる。`s.now(...)` で進める。先頭に `+` を付けると、読まれるたびに 1 ミリ秒進む |
| サーバー・Studio・CLI ビルドのタイムゾーン | プロセスの `TZ`（`tz`） |
| 閲覧者の端末 | Chromium は Playwright の `timezoneId` と `clock.setFixedTime`、フォルダを選んだローカルモードはエンジンを動かすプロセスの `TZ` と時計 |
| サイトのタイムゾーン | `_sys/settings.json` の `timeZone`（`settings`） |

特に書かない限り、時計は `2026-12-11T00:30:00.000Z`（東京 12/11 09:30、ニューヨーク 12/10 19:30）、サイトは `Asia/Tokyo`、サーバーの TZ は `UTC`、サーバーは開発モード（`--dev`）。

### 2.4 スクリプト

起動するものは、どれも利用者と同じ入り口である: サーバーは `engine/start.cjs`、CLI ビルドは `cli/index.js`、Studio は `studio/` の写しを `manageProjects: true` で動かしたもの（公開の送信だけ差し替え）、フォルダを選んだローカルモードは `examples/tests/local-helpers.cjs`（実物のエンジンを `file://` の URL で動かす）、フォルダを選ばないローカルモードは Chromium の `file://`。

```js t122.cjs
// t122.cjs: node t122.cjs <確かめる版> <この仕様書.md> [ID の先頭 ...]
const [, , RA, MD, ...only] = process.argv;
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  assert = require('assert'),
  http = require('http');
const { spawn, execFileSync } = require('child_process'),
  { pathToFileURL } = require('url');
const R = path.resolve(RA),
  BASE = process.env.BASE_REPO ? path.resolve(process.env.BASE_REPO) : '';
const { JSDOM } = require(R + '/node_modules/jsdom'),
  sqlite3 = require(R + '/node_modules/sqlite3');
const NOW = '2026-12-11T00:30:00.000Z'; // 既定の時計。東京 12/11 09:30、ニューヨーク 12/10 19:30
const TZS = ['UTC', 'Asia/Tokyo', 'America/New_York'];
const W = fs.mkdtempSync(path.join(os.tmpdir(), 'b122-')),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (f, s) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};
const read = (f) => fs.readFileSync(f, 'utf8');

// プロセスの時計。CLOCK_FILE の中身が ISO なら止まった時計、+ISO なら読まれるたびに 1 ミリ秒進む時計
put(
  W + '/clock.cjs',
  `const fs=require('fs'),D=Date;let n=0,last='';
const now=()=>{const s=fs.readFileSync(process.env.CLOCK_FILE,'utf8').trim();if(s!==last){last=s;n=0}return s[0]==='+'?D.parse(s.slice(1))+(n++):D.parse(s)};
globalThis.Date=new Proxy(D,{construct:(t,a,nt)=>Reflect.construct(t,a.length?a:[now()],nt===globalThis.Date?t:nt),apply:()=>new D(now()).toString(),get:(t,k)=>k==='now'?now:Reflect.get(t,k)});`
);
put(
  W + '/studio.cjs',
  `const [,,repo,dir]=process.argv,fs=require('fs'),path=require('path');
const E=require(repo+'/engine/server/index.cjs'),sqlite3=require(repo+'/node_modules/sqlite3');
(async()=>{const s=new E(0,(m)=>console.log(m),{sqlite3,manageProjects:true});const p=await s.start();await s.setCurrentProjectPath(dir);
s.studioData.publishImpl=async(o)=>{let f='(none)';try{f=fs.readFileSync(path.join(o.projectPath,'_sys/settings.json'),'utf8')}catch(e){}
o.log('SENT '+f.replace(/\\s+/g,''));return{fingerprint:'SHA256:x',appPort:8080,url:'http://srv.example.org:8080/',keyInstalled:true}};
console.log('Server ready at http://localhost:'+p+'/')})();`
);
put(
  W + '/local.cjs',
  `const [,,repo,o]=process.argv,a=JSON.parse(o),fs=require('fs'),pages=[];
if(a.unknownTz){const F=Intl.DateTimeFormat;Intl.DateTimeFormat=new Proxy(F,{construct:(t,x)=>{if(x[1]&&x[1].timeZone===a.unknownTz)throw new RangeError('Invalid time zone');return new t(...x)},apply:(t,s,x)=>{if(x[1]&&x[1].timeZone===a.unknownTz)throw new RangeError('Invalid time zone');return t(...x)}})}
const warns=[];console.warn=(...x)=>warns.push(x.join(' '));
const L=require(repo+'/examples/tests/local-helpers.cjs');
(async()=>{const p=L.bootLocal({root:a.dir,page:a.page,query:a.query||''});await p.ready();for(const s of a.steps||[]){if(s.now)fs.writeFileSync(process.env.CLOCK_FILE,s.now);if(s.zone)fs.writeFileSync(a.dir+'/_sys/settings.json',JSON.stringify({timeZone:s.zone}));if(s.click){await p.click(s.click);pages.push(p.doc.documentElement.outerHTML)}}
const html=p.doc.documentElement.outerHTML;await new Promise(r=>process.stdout.write('\\n@@'+JSON.stringify({html,pages,warns})+'\\n',r));process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});`
);

const page = (head, body, lang = 'ja') =>
  `<!DOCTYPE html><html lang="${lang}"><head><meta charset="UTF-8"><title>t</title><script src="bracify.js"></script>${head}</head><body>${body}</body></html>`;
const src = (name, q = '', entity = name) => `<link data-t-source="${name}" href="_sys/data/${entity}.json${q ? '?' + q : ''}">`;
const dom = (html) => new JSDOM(html).window.document;
const txt = (html, sel) => {
  const e = dom(html).querySelector(sel);
  return e ? e.textContent.trim() : null;
};
const all = (html, sel) => [...dom(html).querySelectorAll(sel)].map((e) => e.textContent.trim());
const attr = (html, sel, n) => {
  const e = dom(html).querySelector(sel);
  return e ? e.getAttribute(n) : null;
};
const state = (html) => JSON.parse(dom(html).getElementById('__bracify_state__').textContent);
// raw = true のときは、保存されている文字のまま
const rowsOf = (file, entity, raw = false) =>
  new Promise((res, rej) => {
    const d = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (e) => {
      if (e) return rej(e);
      d.all('SELECT id, value FROM data_records WHERE entity=? ORDER BY rowid', [entity], (e2, r) => {
        d.close();
        e2 ? rej(e2) : res(raw ? r : r.map((x) => ({ ...JSON.parse(x.value), id: x.id })));
      });
    });
  });
const changedOf = (file, entity) =>
  new Promise((res, rej) => {
    const d = new sqlite3.Database(file, sqlite3.OPEN_READONLY);
    d.get('SELECT value FROM config WHERE name=?', ['seed:' + entity], (e, r) => {
      d.close();
      e ? rej(e) : res(r ? !!JSON.parse(r.value).changed : null);
    });
  });
// docs の ```html のうち、文字列 mark を含むもの
const docsHtml = (rel, mark) => {
  const b = [...read(`${R}/docs/${rel}`).matchAll(/^( *)```html\n([\s\S]*?)^ *```/gm)].map((m) => m[2]).filter((s) => s.includes(mark));
  assert.ok(b.length, `${rel}: ${mark} の例が無い`);
  return b[0];
};

// 日付の条件に使う 10 件。サイトが東京のときの、日・月・年の境目の前後
const DAYS = {
  x: '2025-12-31T14:59:59.999Z',
  y: '2025-12-31T15:00:00.000Z',
  l: '2026-11-30T14:59:59.999Z',
  m: '2026-11-30T15:00:00.000Z',
  p: '2026-12-10T14:59:59.999Z',
  a: '2026-12-10T15:00:00.000Z',
  b: '2026-12-11T14:59:59.999Z',
  c: '2026-12-11T15:00:00.000Z',
  e: '2026-12-31T14:59:59.999Z',
  z: '2026-12-31T15:00:00.000Z'
};
// 送信のボタンを押し、POST の返答と、移った先の画面を待つ
const press = async (p, button) => {
  await Promise.all([p.waitForResponse((r) => r.request().method() === 'POST'), p.waitForEvent('framenavigated'), button.click()]);
  await p.waitForLoadState('networkidle');
};

class Ctx {
  constructor(id) {
    this.id = id;
    this.fails = [];
    this.done = [];
    this.n = 0;
    this.root = path.join(W, id);
    fs.mkdirSync(this.root);
  }
  eq(a, b, m) {
    try {
      assert.deepStrictEqual(a, b);
    } catch (e) {
      this.fails.push(`${m}\n      実際: ${JSON.stringify(a)}\n      期待: ${JSON.stringify(b)}`);
    }
  }
  ok(v, m) {
    if (!v) this.fails.push(m);
  }
  // files: { 'a.html': HTML }、data: { news: [...] }（文字列ならそのまま）、settings: { timeZone } か null
  proj({ files = {}, data = {}, settings = { version: 1, timeZone: 'Asia/Tokyo' } } = {}) {
    const dir = path.join(this.root, 'p' + ++this.n);
    fs.mkdirSync(dir + '/_sys/data', { recursive: true });
    for (const [f, s] of Object.entries({ 'index.html': page('', 'home'), ...files })) put(path.join(dir, f), s);
    for (const [e, v] of Object.entries(data)) put(`${dir}/_sys/data/${e}.json`, typeof v === 'string' ? v : JSON.stringify(v));
    if (settings) put(dir + '/_sys/settings.json', typeof settings === 'string' ? settings : JSON.stringify(settings));
    return dir;
  }
  async spawnServer(args, dir, { tz = 'UTC', now = NOW, env = {} } = {}) {
    const cf = path.join(this.root, 'clock' + ++this.n);
    put(cf, now);
    const e = { ...process.env, TZ: tz, CLOCK_FILE: cf, ...env };
    for (const k of Object.keys(e)) if (/^BRACIFY_/.test(k) && !(k in env)) delete e[k];
    const s = { dir, log: '', now: (iso) => put(cf, iso) };
    const p = spawn(process.execPath, ['-r', W + '/clock.cjs', ...args], { env: e, cwd: this.root });
    p.stdout.on('data', (d) => {
      s.log += d;
    });
    p.stderr.on('data', (d) => {
      s.log += d;
    });
    s.stop = () =>
      new Promise((r) => {
        if (p.exitCode !== null || p.signalCode) return r();
        p.on('exit', r);
        p.kill('SIGTERM');
        setTimeout(() => p.kill('SIGKILL'), 3000).unref();
      });
    this.done.push(s.stop);
    for (let i = 0; i < 400; i++) {
      const m = /Server ready at (http:\/\/localhost:\d+)/.exec(s.log);
      if (m) {
        s.base = m[1];
        break;
      }
      if (p.exitCode !== null) break;
      await sleep(25);
    }
    if (!s.base) throw new Error('起動しない: ' + s.log.slice(-600));
    s.req = async (u, o = {}) => {
      const r = await fetch(s.base + u, { redirect: 'manual', ...o, headers: { Connection: 'close', ...(o.headers || {}) } });
      return {
        status: r.status,
        html: await r.text(),
        loc: decodeURIComponent(r.headers.get('location') || ''),
        etag: r.headers.get('etag'),
        cookie: r.headers
          .getSetCookie()
          .map((c) => c.split(';')[0])
          .join('; ')
      };
    };
    // fetch は If-None-Match に Cache-Control: no-cache を足すので、条件付き GET は http で送る
    s.cond = (u, tag) =>
      new Promise((res, rej) =>
        http
          .get(s.base + u, { agent: false, headers: { 'If-None-Match': tag } }, (r) => {
            r.resume();
            r.on('end', () => res([r.statusCode, r.headers.etag]));
          })
          .on('error', rej)
      );
    s.get = (u, headers) => s.req(u, { headers });
    s.txt = async (u, sel) => txt((await s.get(u)).html, sel);
    s.all = async (u, sel) => all((await s.get(u)).html, sel);
    // fields: 文字列（そのまま送る本文）、オブジェクト。type: form / json / multipart
    s.post = (u, fields = {}, { type = 'form', referer = '', cookie = '' } = {}) => {
      const h = { Origin: s.base, ...(referer ? { Referer: s.base + referer } : {}), ...(cookie ? { Cookie: cookie } : {}) };
      let body;
      if (type === 'json') {
        h['Content-Type'] = 'application/json';
        body = typeof fields === 'string' ? fields : JSON.stringify(fields);
      } else if (type === 'multipart') {
        body = new FormData();
        for (const [k, v] of Object.entries(fields)) Buffer.isBuffer(v) ? body.append(k, new Blob([v], { type: 'image/png' }), 'a.png') : body.append(k, v);
      } else {
        h['Content-Type'] = 'application/x-www-form-urlencoded';
        body = typeof fields === 'string' ? fields : new URLSearchParams(fields).toString();
      }
      return s.req(u, { method: 'POST', headers: h, body });
    };
    return s;
  }
  async serve(dir, o = {}) {
    const repo = o.repo || R,
      s = await this.spawnServer([repo + '/engine/start.cjs', dir, '0', ...(o.prod ? [] : ['--dev'])], dir, o);
    const u = (e, m, qs) => `/_sys/data/${e}.json?${m === 'POST' ? '' : '_method=' + m + '&'}${qs}`;
    s.create = (e, f, o2 = {}) => s.post(u(e, 'POST', o2.qs || ''), f, o2);
    s.update = (e, f, o2 = {}) => s.post(u(e, 'PUT', o2.qs || ''), f, o2);
    s.remove = (e, qs) => s.post(u(e, 'DELETE', qs), '');
    const db = path.join((o.env && o.env.BRACIFY_DATA_DIR) || dir + '/_sys', 'data.db');
    s.rows = (e) => rowsOf(db, e);
    s.row = async (e, id) => (await rowsOf(db, e)).find((r) => r.id === String(id));
    s.changed = (e) => changedOf(db, e);
    return s;
  }
  async studio(o = {}) {
    const dir = path.join(this.root, 'studio' + ++this.n);
    fs.cpSync(R + '/studio', dir, { recursive: true, filter: (f) => path.basename(f) !== '_sys' });
    const s = await this.spawnServer([W + '/studio.cjs', R, dir], dir, { ...o, env: { BRACIFY_STUDIO_HOME: this.root + '/home', ...(o.env || {}) } });
    let k = 0;
    s.register = (id, p) => s.post('/_sys/data/projects.json', { id, name: id, path: p, port: '0', status: 'stopped' });
    s.src = async (href) => {
      const f = `probe${++k}.html`;
      put(`${dir}/${f}`, `<!DOCTYPE html><html><head><link data-t-source="r" href="_sys/studio/${href.replace(/&/g, '&amp;')}"></head><body></body></html>`);
      return state((await s.get('/' + f)).html).data.r;
    };
    s.edit = (entity, id, f) => s.post(`/_sys/studio/records/update?project=p&entity=${entity}&id=${id}`, f);
    s.page = (entity) => `/data/entity.html?project=p&entity=${entity}`;
    s.sync = (entity) => s.src(`sync.json?project=p&entity=${entity}`);
    return s;
  }
  // フォルダを選んだローカルモード（実物のエンジン、file://）。tz は閲覧者の端末
  async local(dir, pg, { tz = 'UTC', now = NOW, ...o } = {}) {
    const cf = path.join(this.root, 'clock' + ++this.n);
    put(cf, now);
    fs.copyFileSync(R + '/engine/lib/engine.cjs', dir + '/bracify.js');
    const out = await this.run(['-r', W + '/clock.cjs', W + '/local.cjs', R, JSON.stringify({ dir, page: pg, ...o })], { TZ: tz, CLOCK_FILE: cf });
    const m = /\n@@(.*)\n/.exec(out.out);
    if (!m) throw new Error('ローカルモードで描画できない: ' + (out.err + out.out).slice(-600));
    return JSON.parse(m[1]);
  }
  run(args, env = {}) {
    return new Promise((res) => {
      const p = spawn(process.execPath, args, { env: { ...process.env, ...env }, cwd: this.root });
      let out = '',
        err = '';
      p.stdout.on('data', (d) => {
        out += d;
      });
      p.stderr.on('data', (d) => {
        err += d;
      });
      p.on('close', (code) => res({ code, out, err }));
    });
  }
  // engine のテスト用の部品を使うスクリプト。return した値が返る
  async node(code, { tz = 'UTC', now = '' } = {}) {
    const f = path.join(this.root, `s${++this.n}.cjs`),
      cf = f + '.clock';
    if (now) put(cf, now);
    put(
      f,
      `const R=${JSON.stringify(R)};const log=console.log;console.log=()=>{};(async()=>{${code}})().then(v=>process.stdout.write('\\n@@'+JSON.stringify(v===undefined?null:v)+'\\n',()=>process.exit(0)),e=>{console.error(e);process.exit(1)});`
    );
    const o = await this.run([...(now ? ['-r', W + '/clock.cjs'] : []), f], { TZ: tz, CLOCK_FILE: cf });
    const m = /\n@@(.*)\n/.exec(o.out);
    if (!m) throw new Error((o.err + o.out).slice(-900));
    return JSON.parse(m[1]);
  }
  async cli(dir, { tz = 'UTC', now = NOW, repo = R } = {}) {
    const out = path.join(this.root, 'out' + ++this.n),
      cf = out + '.clock';
    put(cf, now);
    const r = await this.run(['-r', W + '/clock.cjs', repo + '/cli/index.js', dir, out], { TZ: tz, CLOCK_FILE: cf });
    if (r.code) throw new Error('CLI: ' + r.err + r.out);
    return out;
  }
  // 閲覧者のブラウザ（Chromium）。tz は端末のタイムゾーン、now は端末の時計
  async browser({ tz = 'America/New_York', now = NOW } = {}) {
    const b = await (Ctx.b ||= require('playwright').chromium.launch()),
      c = await b.newContext({ timezoneId: tz });
    await c.clock.setFixedTime(new Date(now));
    this.done.push(() => c.close());
    const p = await c.newPage();
    p.setDefaultTimeout(8000);
    return p;
  }
  // フォルダを選ばないローカルモード。データは、ページに書いた <script src="_sys/data/<名前>.js">（Bracify.mock）から読む
  async noFolder(dir, pg, data, o = {}) {
    fs.copyFileSync(R + '/engine/lib/engine.cjs', dir + '/bracify.js');
    for (const [n, v] of Object.entries(data)) {
      put(`${dir}/_sys/data/${n}.js`, `Bracify.mock(${JSON.stringify(n)}, ${JSON.stringify(v)});`);
      put(path.join(dir, pg), read(path.join(dir, pg)).replace('</head>', `<script src="_sys/data/${n}.js"></script></head>`));
    }
    const p = await this.browser(o);
    await p.goto(pathToFileURL(path.join(dir, pg)).href);
    await p.click('#bracify-btn-skip');
    await p.waitForTimeout(300);
    return p;
  }
}
const items = [];
const T = (id, name, fn) => {
  if (!only.length || only.some((o) => id.startsWith(o))) items.push({ id, name, fn });
};
(async () => {
  const AF = (async () => {}).constructor,
    env = {
      T,
      R,
      BASE,
      W,
      NOW,
      TZS,
      fs,
      path,
      os,
      http,
      sleep,
      put,
      read,
      page,
      src,
      dom,
      txt,
      all,
      attr,
      state,
      rowsOf,
      docsHtml,
      DAYS,
      press,
      execFileSync,
      pathToFileURL,
      JSDOM
    };
  for (const m of read(MD).matchAll(/^```js\n([\s\S]*?)^```/gm)) if (/^T\('/m.test(m[1])) await new AF(...Object.keys(env), m[1])(...Object.values(env));
  const ids = items.map((i) => i.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'ID の重なり');
  let bad = 0;
  const queue = [...items],
    res = new Map();
  const work = async () => {
    for (let it; (it = queue.shift());) {
      const t = new Ctx(it.id);
      try {
        await Promise.race([
          it.fn(t),
          sleep(90000).then(() => {
            throw new Error('90 秒で終わらない');
          })
        ]);
      } catch (e) {
        t.fails.push('例外: ' + (e.stack || e).toString().split('\n').slice(0, 5).join('\n      '));
      }
      for (const d of t.done.reverse()) await Promise.resolve(d()).catch(() => {});
      if (t.fails.length) bad++;
      console.log(`${t.fails.length ? 'NG' : 'OK'}  ${it.id}  ${it.name}${t.fails.map((f) => '\n    - ' + f).join('')}`);
    }
  };
  await Promise.all(Array.from({ length: Number(process.env.JOBS || 4) }, work));
  if (Ctx.b) await (await Ctx.b).close();
  if (!process.env.KEEP) fs.rmSync(W, { recursive: true, force: true });
  console.log(`\n${items.length} 件中 ${items.length - bad} 件合格、${bad} 件不合格`);
  process.exit(bad ? 1 : 0);
})();
```

### 2.5 書き方

| 書き方 | 意味 |
|---|---|
| `s.create(名前, 値)` ／ `s.update` ／ `s.remove(名前, 条件)` | Data API の `POST` ／ `?_method=PUT` ／ `?_method=DELETE`。`type` は `form`（既定）・`json`・`multipart` |
| `s.rows` ／ `s.row` ／ `s.changed` | `data.db` のレコード（保存した順）／ その 1 件 ／ 「ファイルに無い変更」の印 |
| `s.src('...')` | Studio の画面用のデータ（`_sys/studio/...`） |
| `t.local` ／ `t.noFolder` | フォルダを選んだ ／ 選ばないローカルモード。`t.local` の `steps` は、開いたまま順に行うこと（`now` = 時計、`zone` = 設定、`click` = リンクで移る）。移った先は `pages` に入る |
| `press(画面, ボタン)` | ボタンを押し、送信の返答と、移った先の画面を待つ |
| `t.eq(実際, 期待, 説明)` ／ `t.ok(条件, 説明)` | 1 つでも違えばその項目は不合格 |

「確認方法」の欄: **S** = スクリプト、**画** = スクリプトの中の Chromium（「押す」と書いた手順は、本当に画面のボタンを押す）、**自** = 自動テストやコマンド、**目** = 人が読んで確かめる。合否: 期待結果がすべて成り立てば合格。`NG` は、出力の実際の値と一緒に記録する。

## 3. 正常系

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| N-01 | 空の `news`。サーバーの TZ を UTC・東京・ニューヨークの 3 通り | フォーム・JSON・添付付き（multipart）で 1 件ずつ登録する | 3 通りとも、2 つの項目が時計の時刻 `2026-12-11T00:30:00.000Z` で同じ。ほかに増える項目は無い | S | 2・3・16.4-1 |
| N-02 | N-01 の形で登録した 1 件 | 時計を 1 時間進めて `PUT title=二`。さらに 1 時間進めて `data-t-fields=title,_created_at,_updated_at` 付きの `PUT` | `_created_at` は登録の時刻のまま、`_updated_at` は `01:30`、`02:30` と進む。`data-t-fields` に書いても 2 つの項目は消えない | S | 2・16.4-3 |
| N-03 | ファイルの `{id:1,title:旧}`（日時なし） | `PUT id=1`、無い `id` の `PUT id=9`、中身の無い `PUT(JSON) id=8` | 1 は `_updated_at` だけが付く。9 と 8 は両方が付き、同じ値 | S | 2・16.4-4 |
| N-04 | 日時のあるレコード 1 件と、2 件 | `?id=1`（`_limit` なし）のページで `{article._created_at}`、`{article._updated_at \| date: ...}` を表示する | `2026-12-10T15:00:00.000Z` と `2026/12/11 09:00`。`{` が残らない | S | 1・16.4-11 |
| N-05 | 本番モード。`data-t-access="public"` のフォーム | ログインせずにフォームのページを開き、5 秒後に送る | 302。2 つの項目が送った時刻（`00:30:05`） | S | 2 |
| N-06 | 添付の欄があるフォーム | 画像付きで登録 → 同じ文字だけを `PUT` → 別の画像で `PUT` | 登録で両方が付く。文字が同じ `PUT` では `_updated_at` が変わらない。画像を送った `PUT` では進み、`_created_at` は残る | S | 2 |
| N-07 | 空の `news` | JSON の配列 `[{"title":"a"},{"title":"b"}]` を `POST` する | 今と同じく 1 件（`"0"` と `"1"` の項目）として保存され、その 1 件に日時が付く | S | 2・16.6-3 |
| N-08 | 止まった時計（同じミリ秒） | 3 件を続けて登録し、`_sort=_created_at` の昇順・降順で表示する | 昇順は登録した順、降順はその逆 | S | 3・4 |
| N-09 | 通知するフォーム（`data-t-notify`）。**読まれるたびに進む時計** | 1 件登録する → `PUT` する | 登録では `_created_at`・`_updated_at`・`received_at` の 3 つが同じ時刻。更新では `_updated_at` だけが進む | S | 2・16.4-1・16.4-6 |

```js
const form = (a = '') => page('', `<form method="POST" action="/_sys/data/news.json"${a}><input name="title"></form>`),
  fnews = form();
const both = (iso) => ({ _created_at: iso, _updated_at: iso });

T('N-01', '登録で日時が付く（フォーム・JSON・multipart × サーバーの TZ）', async (t) => {
  for (const tz of TZS) {
    const s = await t.serve(t.proj({ files: { 'f.html': fnews } }), { tz });
    for (const type of ['form', 'json', 'multipart']) {
      t.eq((await s.create('news', { id: type, title: 'a' }, { type })).status, 302, `${tz} ${type}: 状態`);
      t.eq(await s.row('news', type), { title: 'a', ...both(NOW), id: type }, `${tz} ${type}: レコード`);
    }
  }
});
T('N-02', '更新で _created_at が残り _updated_at が進む', async (t) => {
  const s = await t.serve(t.proj({ files: { 'f.html': fnews } }));
  await s.create('news', { id: '1', title: '一', on: 'x' });
  s.now('2026-12-11T01:30:00.000Z');
  t.eq((await s.update('news', { id: '1', title: '二' })).status, 302, '状態');
  t.eq(await s.row('news', 1), { title: '二', on: 'x', _created_at: NOW, _updated_at: '2026-12-11T01:30:00.000Z', id: '1' }, '1 回目');
  s.now('2026-12-11T02:30:00.000Z');
  await s.update('news', { id: '1', title: '三', 'data-t-fields': 'title,_created_at,_updated_at' });
  t.eq(await s.row('news', 1), { title: '三', on: 'x', _created_at: NOW, _updated_at: '2026-12-11T02:30:00.000Z', id: '1' }, 'data-t-fields 付き');
});
T('N-03', '日時の無いレコードの更新、無い id の PUT', async (t) => {
  const s = await t.serve(t.proj({ files: { 'f.html': fnews }, data: { news: [{ id: '1', title: '旧' }] } }));
  await s.update('news', { id: '1', title: '新' });
  await s.update('news', { id: '9', title: '九' });
  await s.update('news', { id: '8' }, { type: 'json' });
  t.eq(await s.row('news', 1), { title: '新', _updated_at: NOW, id: '1' }, '日時の無いレコード');
  t.eq(await s.row('news', 9), { title: '九', ...both(NOW), id: '9' }, '無い id');
  t.eq(await s.row('news', 8), { ...both(NOW), id: '8' }, '無い id で中身なし');
});
T('N-04', '?id=... の 1 件で日時が表示される', async (t) => {
  const at = '2026-12-10T15:00:00.000Z',
    body = '<p id="a">{article._created_at}</p><p id="b">{article._updated_at | date: \'yyyy/mm/dd HH:MM\'}</p>';
  const s = await t.serve(
    t.proj({
      files: { 'a.html': page(src('article', 'id={?id}', 'articles'), body), 'l.html': page(src('article', 'id={?id}&_limit=1', 'articles'), body) },
      data: {
        articles: [
          { id: '1', title: 'x', _created_at: at, _updated_at: '2026-12-11T00:00:00.000Z' },
          { id: '2', title: 'y' }
        ]
      }
    })
  );
  for (const p of ['a', 'l']) {
    const h = (await s.get(`/${p}.html?id=1`)).html;
    t.eq([txt(h, '#a'), txt(h, '#b')], [at, '2026/12/11 09:00'], p + '.html');
  }
  const n = (await s.get('/a.html?id=2')).html;
  t.eq([txt(n, '#a'), txt(n, '#b')], ['', ''], '日時の無い記事は空');
});
T('N-05', '本番モードの、誰でも送れるフォーム', async (t) => {
  const s = await t.serve(t.proj({ files: { 'f.html': form(' data-t-access="public"') } }), { prod: true });
  const ts = attr((await s.get('/f.html')).html, '[name="data-t-ts"]', 'value');
  s.now('2026-12-11T00:30:05.000Z');
  t.eq((await s.create('news', { id: '1', title: 'a', _created_at: '1999', 'data-t-ts': ts }, { referer: '/f.html' })).status, 302, '状態');
  t.eq(await s.row('news', 1), { title: 'a', ...both('2026-12-11T00:30:05.000Z'), id: '1' }, 'レコード');
});
T('N-06', '添付ファイル', async (t) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
    m = { type: 'multipart' };
  const f = (q) =>
    `<form method="POST" enctype="multipart/form-data" action="/_sys/data/pics.json${q}"><input name="title"><input type="file" name="photo" accept="image/*"></form>`;
  const s = await t.serve(t.proj({ files: { 'f.html': page('', f('') + f('?_method=PUT')) } }));
  await s.create('pics', { id: '1', title: 'a', photo: png }, m);
  const a = await s.row('pics', 1);
  t.eq([a._created_at, a._updated_at, !!a.photo], [NOW, NOW, true], '登録');
  s.now('2026-12-11T01:30:00.000Z');
  t.eq((await s.update('pics', { id: '1', title: 'a' }, m)).status, 302, '状態');
  t.eq(await s.row('pics', 1), a, '同じ文字だけの PUT');
  s.now('2026-12-11T02:30:00.000Z');
  await s.update('pics', { id: '1', title: 'a', photo: png }, m);
  const c = await s.row('pics', 1);
  t.eq([c._created_at, c._updated_at, c.photo !== a.photo], [NOW, '2026-12-11T02:30:00.000Z', true], '画像を送った PUT');
});
T('N-07', 'JSON の配列の POST', async (t) => {
  const s = await t.serve(t.proj());
  await s.create('news', [{ title: 'a' }, { title: 'b' }], { type: 'json' });
  t.eq(
    (await s.rows('news')).map(({ id, ...r }) => r),
    [{ 0: { title: 'a' }, 1: { title: 'b' }, ...both(NOW) }],
    'レコード'
  );
});
T('N-08', '同じミリ秒の並び', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'l.html': page(
          src('a', '_sort=_created_at', 'news') + src('d', '_sort=_created_at&_order=desc', 'news'),
          '<i class="a" data-t-list="a">{a.title}</i><i class="d" data-t-list="d">{d.title}</i>'
        )
      }
    })
  );
  for (const [id, title] of [
    ['9', 'x'],
    ['10', 'y'],
    ['1', 'z']
  ])
    await s.create('news', { id, title });
  t.eq(await s.all('/l.html', '.a'), ['x', 'y', 'z'], '昇順');
  t.eq(await s.all('/l.html', '.d'), ['z', 'y', 'x'], '降順');
});
T('N-09', '1 回の書き込みで時刻は 1 つ', async (t) => {
  const s = await t.serve(t.proj({ files: { 'f.html': form(' data-t-notify') } }), { now: '+' + NOW });
  await s.create('news', { id: '1', title: 'a' });
  const a = await s.row('news', 1);
  t.ok(/^2026-12-11T00:3/.test(a._created_at), '時刻: ' + a._created_at);
  t.eq([a._updated_at, a.received_at], [a._created_at, a._created_at], '3 つが同じ');
  await s.update('news', { id: '1', title: 'b' });
  const b = await s.row('news', 1);
  t.eq([b._created_at, b.received_at, b._updated_at > a._updated_at], [a._created_at, a._created_at, true], '更新');
});
```

## 4. 内容の変わらない更新

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| S-01 | 手で整えた書式の `news.json`。場合: `id` が数値、文字列、無い（1 件だけのデータ）。すべての項目に値がある | 同じ内容を `PUT` する（項目の順を変えたもの、`_created_at` だけを偽って足したものも送る） | 返答は保存したときと同じ 302 で `data-t-redirect` へ移る。`_updated_at` は付かず、ファイルの中身と更新時刻（mtime）は変わらず、「ファイルに無い変更」の印も付かない | S | 2・5・16.4-5 |
| S-02 | S-01 と同じファイル（数値の `id`） | Studio のエンティティの画面で「Edit」を開き、何も直さずに「Save」→ title を直して「Save」 | 1 回目はレコード・ファイル・mtime が不変で、「Kept in step」のまま。2 回目はファイルの、そのレコードにだけ `_updated_at` が入る | 画 | 2・16.4-5 |
| S-03 | レコードに `author:{id:1}`・`n:5`・`tags:[a,b]` | `author:{id:2}`、`n:"5"`、`tags:[b,a]`、`note:""`（無かった項目）を 1 つずつ `PUT(JSON)` する | 4 つとも**保存され**、`_updated_at` がその時刻になる | S | 2・16.4-5 |
| S-04 | `{title,price}` のレコードと、`note` の欄もあるフォーム | Studio の編集画面で、何も直さずに Save（`note` は空で送られる） | `note:""` が加わり、`_updated_at` が付く（変更として扱う。docs のとおり） | S・画 | 2 |
| S-05 | `{title, meta:{x:1,y:2}}` のレコード | Data API で `data-t-fields=title,meta.x` を付けて `title` だけを `PUT` する | `meta` は `{y:2}` になり、`_updated_at` が付く（入れ子の中だけが消える更新も、変更として保存する） | S | 2・16.4-5 |
| S-06 | `meta.x` の数値の欄があるフォームと、`{title, meta:{x:1,y:2}}` のレコード | Studio の編集の送信で `meta.x` だけを `9` にする → 空にする | `9` になり、次に `x` が消える。`y` は残り、`_updated_at` がどちらの時刻にも進む | S | 2・16.4-5 |

```js
const custom = '[\n   { "id": 1,   "title": "旧",  "n": 5 },\n   {"id": 2, "title": "二", "n": 6}\n]\n';
const form = page('', '<form method="POST" action="/_sys/data/news.json?_method=PUT"><input name="title"><input type="number" name="n"></form>');
const stamp = (dir) => {
  const f = dir + '/_sys/data/news.json';
  return [read(f), fs.statSync(f, { bigint: true }).mtimeNs.toString()];
};

T('S-01', '内容の同じ PUT は何も保存しない', async (t) => {
  for (const [name, data, id] of [
    ['数値の id', custom, 1],
    ['文字列の id', custom.replace('"id": 1', '"id": "1"'), '1'],
    ['1 件だけのデータ', '{ "title": "旧",  "n": 5 }', undefined]
  ]) {
    const d = t.proj({ files: { 'f.html': form }, data: { news: data } }),
      s = await t.serve(d);
    await s.get('/f.html');
    const before = stamp(d),
      rows = await s.rows('news');
    for (const body of [
      { id, title: '旧', n: 5 },
      { n: 5, title: '旧', id },
      { id, title: '旧', _created_at: '1999' }
    ]) {
      const r = await s.update('news', { ...body, 'data-t-redirect': '/f.html' }, { type: 'json' });
      t.eq([r.status, r.loc], [302, '/f.html'], `${name}: 返答`);
    }
    t.eq((await s.update('news', { ...(id ? { id } : {}), title: '旧', n: '5' })).status, 302, `${name}: フォーム`);
    t.eq(await s.rows('news'), rows, `${name}: レコード`);
    t.eq(stamp(d), before, `${name}: ファイル`);
    t.eq(await s.changed('news'), false, `${name}: 印`);
  }
});
T('S-02', 'Studio の内容の同じ Save', async (t) => {
  const d = t.proj({ files: { 'f.html': form }, data: { news: custom } }),
    s = await t.studio(),
    p = await t.browser();
  await s.register('p', d);
  await p.goto(s.base + s.page('news'));
  const before = stamp(d),
    row = p.locator('tbody tr', { has: p.locator('details') }).first();
  await row.locator('summary').click();
  await press(p, row.getByRole('button', { name: 'Save' }));
  t.eq(stamp(d), before, 'ファイル');
  t.ok((await p.textContent('body')).includes('Kept in step with'), '食い違いなし');
  await row.locator('summary').click();
  await row.locator('[name=title]').fill('新');
  await press(p, row.getByRole('button', { name: 'Save' }));
  t.eq(
    JSON.parse(stamp(d)[0]),
    [
      { id: 1, title: '新', n: 5, _updated_at: NOW },
      { id: 2, title: '二', n: 6 }
    ],
    '直した後のファイル'
  );
});
T('S-03', '入れ子の id・型・配列の順・加わる項目は変更として保存する', async (t) => {
  const rec = { id: '1', author: { id: 1 }, n: 5, tags: ['a', 'b'] },
    s = await t.serve(t.proj({ data: { news: [rec] } }));
  let now = 1,
    cur = { ...rec };
  for (const ch of [{ author: { id: 2 } }, { n: '5' }, { tags: ['b', 'a'] }, { note: '' }]) {
    const iso = `2026-12-11T0${++now}:00:00.000Z`;
    s.now(iso);
    cur = { ...cur, ...ch };
    await s.update('news', { id: '1', ...ch }, { type: 'json' });
    t.eq(await s.row('news', 1), { ...cur, _updated_at: iso }, JSON.stringify(ch));
  }
});
T('S-04', 'Studio の画面で、空の欄が加わる Save', async (t) => {
  const d = t.proj({
    files: { 'f.html': page('', '<form method="POST" action="/_sys/data/news.json"><input name="title"><input name="price"><input name="note"></form>') },
    data: { news: [{ id: '1', title: 'a', price: 'b' }] }
  });
  const s = await t.studio();
  await s.register('p', d);
  const p = await t.browser();
  await p.goto(s.base + s.page('news'));
  await p.click('summary');
  await press(p, p.locator('details button[type=submit]'));
  t.eq(JSON.parse(read(d + '/_sys/data/news.json')), [{ id: '1', title: 'a', price: 'b', note: '', _updated_at: NOW }], 'ファイル');
});
const nested = () => ({ news: [{ id: '1', title: 'a', meta: { x: 1, y: 2 } }] });
T('S-05', '入れ子の中だけが消える PUT', async (t) => {
  const s = await t.serve(t.proj({ data: nested() }));
  await s.update('news', { id: '1', title: 'a', 'data-t-fields': 'title,meta.x' });
  t.eq(await s.row('news', 1), { title: 'a', meta: { y: 2 }, _updated_at: NOW, id: '1' }, 'レコード');
});
T('S-06', '入れ子の中だけを変える Studio の編集', async (t) => {
  const d = t.proj({
      files: { 'f.html': page('', '<form method="POST" action="/_sys/data/news.json"><input name="title"><input type="number" name="meta.x"></form>') },
      data: nested()
    }),
    s = await t.studio();
  await s.register('p', d);
  for (const [x, meta, at] of [
    ['9', { x: 9, y: 2 }, '2026-12-11T01:00:00.000Z'],
    ['', { y: 2 }, '2026-12-11T02:00:00.000Z']
  ]) {
    s.now(at);
    await s.edit('news', 1, { title: 'a', 'meta.x': x });
    t.eq(JSON.parse(read(d + '/_sys/data/news.json')), [{ id: '1', title: 'a', meta, _updated_at: at }], `meta.x = "${x}"`);
  }
});
```

## 5. 異常系と偽装（送られた記録の項目）

「変形」は次の名前: `_created_at`、`_updated_at`、`_created_at[]`、`_created_at[x]`、`_created_at.x`、`_CREATED_AT`、`_Created_At`、` _created_at `（前後に空白）、`meta[_created_at]`、`meta._created_at`、`meta[a._created_at]`、`a._created_at`、`a[_updated_at]`。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| F-01 | 空の `c` | すべての変形に `1999` を入れて、フォームと multipart で `POST` する。URL にも `?_created_at=1999` を付ける | 302。レコードは `title` と、サーバーの時刻の 2 項目だけ（`meta` や `a` が増えない） | S | 2・14・16.4-2 |
| F-02 | 日時のあるレコード（`meta:"str"` もある） | 時計を進め、変形をすべて付けて `PUT title=新` | `title` と `_updated_at` だけが変わる。`meta` は `"str"` のまま、`a` は増えない。変形だけの `PUT` では何も変わらない | S | 2・16.4-2 |
| F-03 | 空の `c` | 入れ子と配列の中に入れた JSON を `POST` する。`{}`、`created_at`・`updated_at`・`x_created_at`・`_created` も入れる | 入れ子と配列の中の同名の項目だけが無い。もとから空の `{}` は残り、配列の要素の数と順は変わらない。似た名前の項目はそのまま保存される | S | 1・2・16.4-2 |
| F-04 | 空の `c` | `meta` の中に `__proto__` のある JSON を `POST` し、続けてふつうの登録をする | `meta` は `{"y":1}`。次のレコードに余分な項目が無い。サーバーは動き続ける | S | 2 |
| F-05 | Studio | 登録と編集の送信に、すべての変形を付ける | 登録はサーバーの時刻。編集は `_created_at` が元のまま。余分な項目が無い。ファイルにも `1999` が無い | S | 2・16.4-2 |
| F-06 | 確認画面のあるフォーム（`_created_at` の欄もある） | 変形を付けて入力 → 確認ページを見る → 入力ページに戻って見る → 保存する | 確認ページの `{_sys.form._created_at}` と、戻った入力欄に `1999` が出ない。保存されるのは保存の時刻 | S | 2・16.4-2 |
| F-07 | `<input name="_created_at" required>` と `<input name="_updated_at" type="number">` のあるフォーム（`POST`・`PUT`） | 欄に値を入れて・入れずに送る | どちらも 302 で保存される | S | 2・16.4-7 |
| F-08 | `title` が必須で、`memo` と `_created_at` の欄があるページ | `title` を空にして、`_created_at=1999&memo=m` を送り、戻ったページを見る | `memo` の欄は `m`、`_created_at` の欄に `1999` は入らない。何も保存されない | S | 2 |
| F-09 | 取得元 `a`（日時あり）と、`data-t-scope="a"` のページ | `a._created_at=1999`、`a[_created_at]=1999` をそれぞれ `PUT` する | ページの `{a._created_at}` は、どちらの後も本物の時刻 | S | 2・16.4-2 |
| F-10 | `data-t-scope` の `PUT` のフォームに `_created_at` の欄がある | ページを開く | 欄に本物の時刻が入る（表示は妨げない）。エンジンが加える `data-t-fields` の値は `title` だけ | S | 2 |
| F-11 | `books` の 1 件（日時あり）と、`book_id` で結ぶ `reviews` | `reviews` に `book_id=1&book[_created_at]=1999`、`book._created_at=1999`、JSON の `book:{_created_at}` を 1 件ずつ送り、`{reviews.book._created_at}` を表示する | どれも `books` の本物の時刻。`1999` はページのソースにも無い | S | 2・14 |

```js
const V = [
  '_created_at',
  '_updated_at',
  '_created_at[]',
  '_created_at[x]',
  '_created_at.x',
  '_CREATED_AT',
  '_Created_At',
  ' _created_at ',
  'meta[_created_at]',
  'meta._created_at',
  'meta[a._created_at]',
  'a._created_at',
  'a[_updated_at]'
];
const fake = Object.fromEntries(V.map((k) => [k, '1999'])),
  at = { _created_at: NOW, _updated_at: NOW },
  LATER = '2026-12-11T00:50:00.000Z';

T('F-01', 'POST の偽装（フォーム・multipart・URL）', async (t) => {
  const s = await t.serve(t.proj());
  for (const type of ['form', 'multipart']) {
    t.eq((await s.create('c', { id: type, title: 'a', ...fake }, { type, qs: '_created_at=1999' })).status, 302, type);
    t.eq(await s.row('c', type), { title: 'a', ...at, id: type }, type);
  }
  for (const k of V) {
    const id = 'v' + V.indexOf(k);
    await s.create('c', { id, title: 'a', [k]: '1999' });
    t.eq(await s.row('c', id), { title: 'a', ...at, id }, k);
  }
});
T('F-02', 'PUT の偽装', async (t) => {
  const rec = { id: '1', title: '旧', meta: 'str', _created_at: '2026-01-05T00:00:00.000Z', _updated_at: '2026-01-06T00:00:00.000Z' },
    s = await t.serve(t.proj({ data: { c: [rec] } }));
  for (const type of ['form', 'json', 'multipart']) {
    await s.update('c', { id: '1', ...fake }, { type, qs: '_created_at=1999' });
    t.eq(await s.row('c', 1), rec, `${type}: 偽の値だけ`);
  }
  for (const k of V) {
    await s.update('c', { id: '1', [k]: '1999' });
    t.eq(await s.row('c', 1), rec, k);
  }
  s.now(LATER);
  await s.update('c', { id: '1', title: '新', ...fake });
  t.eq(await s.row('c', 1), { ...rec, title: '新', _updated_at: LATER }, 'title と一緒に');
});
T('F-03', 'JSON の入れ子・配列・似た名前', async (t) => {
  const s = await t.serve(t.proj()),
    X = '1999';
  await s.create(
    'c',
    {
      id: '1',
      _created_at: X,
      meta: { _created_at: X, x: 1 },
      only: { _updated_at: X },
      list: [{ _created_at: X }, { n: 1, _updated_at: X }, 's'],
      deep: { l: [{ q: { _Created_At: X, z: 0 } }] },
      e: {},
      created_at: X,
      updated_at: X,
      x_created_at: X,
      _created: X
    },
    { type: 'json' }
  );
  t.eq(
    await s.row('c', 1),
    { meta: { x: 1 }, list: [{}, { n: 1 }, 's'], deep: { l: [{ q: { z: 0 } }] }, e: {}, created_at: X, updated_at: X, x_created_at: X, _created: X, ...at, id: '1' },
    'レコード'
  );
});
T('F-04', '__proto__ のある JSON', async (t) => {
  const s = await t.serve(t.proj());
  await s.create('c', '{"id":"1","meta":{"__proto__":{"evil":1},"y":1}}', { type: 'json' });
  t.eq(JSON.stringify((await s.row('c', 1)).meta), '{"y":1}', 'meta');
  await s.create('c', { id: '2', title: 'b' });
  t.eq(await s.row('c', 2), { title: 'b', ...at, id: '2' }, '次の登録');
});
T('F-05', 'Studio の登録・編集の偽装', async (t) => {
  const rec = { id: '1', title: '旧', _created_at: '2026-01-05T00:00:00.000Z' },
    d = t.proj({ files: { 'f.html': page('', '<form method="POST" action="/_sys/data/c.json"><input name="title"></form>') }, data: { c: [rec] } });
  const s = await t.studio();
  await s.register('p', d);
  await s.edit('c', 1, { title: '新', ...fake });
  await s.post('/_sys/studio/records?project=p&entity=c', { title: '二', ...fake });
  const f = JSON.parse(read(d + '/_sys/data/c.json'));
  t.eq(f[0], { ...rec, title: '新', _updated_at: NOW }, '編集');
  const { id, ...two } = f[1] || {};
  t.eq(two, { title: '二', ...at }, '登録');
  t.ok(!read(d + '/_sys/data/c.json').includes('1999'), 'ファイルに 1999 が無い');
});
T('F-06', '確認画面の偽装', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'in.html': page(
          '',
          '<form method="POST" action="/_sys/data/c.json" data-t-confirm="ok.html" data-t-redirect="/index.html"><input name="title"><input name="_created_at"></form>'
        ),
        'ok.html': page(
          '',
          '<p id="t">{_sys.form.title}</p><p id="c">{_sys.form._created_at}</p><form method="POST" action="/_sys/data/c.json?_confirm=1"><button>送信</button></form>'
        )
      }
    })
  );
  const r = await s.create('c', { id: '1', title: 'a', ...fake, 'data-t-confirm': 'ok.html', 'data-t-redirect': '/index.html' }, { referer: '/in.html' });
  t.eq([r.status, r.loc], [303, '/ok.html'], '確認ページへ');
  t.eq(await s.rows('c'), [], 'まだ保存しない');
  const c = (await s.get('/ok.html', { Cookie: r.cookie })).html;
  t.eq(txt(c, '#t'), 'a', '確認ページの title');
  t.ok(!c.includes('1999'), '確認ページに 1999 が無い');
  const b = (await s.get('/in.html', { Cookie: r.cookie })).html;
  t.eq(attr(b, '[name=title]', 'value'), 'a', '戻った title');
  t.ok(!b.includes('1999'), '入力ページに 1999 が無い');
  s.now(LATER);
  await s.post('/_sys/data/c.json?_confirm=1', fake, { referer: '/ok.html', cookie: r.cookie });
  t.eq(await s.row('c', 1), { title: 'a', _created_at: LATER, _updated_at: LATER, id: '1' }, '保存');
});
T('F-07', '記録の項目に required や type があるフォーム', async (t) => {
  const f = (q) =>
      `<form method="POST" action="/_sys/data/c.json${q}"><input name="title" required><input name="_created_at" required maxlength="3"><input name="_updated_at" type="number" required></form>`,
    s = await t.serve(t.proj({ files: { 'f.html': page('', f('') + f('?_method=PUT')) } }));
  t.eq((await s.create('c', { id: '1', title: 'a' })).status, 302, '欄なしの登録');
  t.eq((await s.create('c', { id: '2', title: 'a', _created_at: '19999', _updated_at: 'x' })).status, 302, '欄ありの登録');
  t.eq((await s.update('c', { id: '1', title: 'b', _created_at: '', 'data-t-fields': 'title,_created_at,_updated_at' })).status, 302, '更新');
  t.eq(
    await s.rows('c'),
    [
      { title: 'b', ...at, id: '1' },
      { title: 'a', ...at, id: '2' }
    ],
    'レコード'
  );
});
T('F-08', '入力エラーで戻ったとき', async (t) => {
  const s = await t.serve(
    t.proj({ files: { 'f.html': page('', '<form method="POST" action="/_sys/data/c.json"><input name="title" required><input name="memo"><input name="_created_at"></form>') } })
  );
  const r = await s.create('c', { title: '', memo: 'm', _created_at: '1999' }, { referer: '/f.html' });
  t.eq(r.status, 303, '状態');
  const h = (await s.get(encodeURI(r.loc), { Cookie: r.cookie })).html;
  t.eq(attr(h, '[name=memo]', 'value'), 'm', 'memo は戻る');
  t.ok(attr(h, '[name=_created_at]', 'value') !== '1999', '_created_at は戻らない');
  t.eq(await s.rows('c'), [], '保存なし');
});
const scoped = page(
  src('a', 'id=1&_limit=1'),
  '<form data-t-scope="a" method="POST" action="/_sys/data/a.json?_method=PUT"><i id="x">{a._created_at}</i><input name="title"><input name="_created_at"></form>'
);
T('F-09', '取得元と同じ名前の項目で {a._created_at} を偽れない', async (t) => {
  for (const k of ['a._created_at', 'a[_created_at]']) {
    const s = await t.serve(t.proj({ files: { 's.html': scoped }, data: { a: [{ id: '1', title: 'x', _created_at: '2026-01-05T00:00:00.000Z' }] } }));
    await s.update('a', { id: '1', title: 'y', [k]: '1999' });
    t.eq(await s.txt('/s.html', '#x'), '2026-01-05T00:00:00.000Z', k);
    t.ok(!('a' in (await s.row('a', 1))), k + ': a が増えない');
  }
});
T('F-10', 'data-t-scope の _created_at の欄', async (t) => {
  const s = await t.serve(t.proj({ files: { 's.html': scoped }, data: { a: [{ id: '1', title: 'x', _created_at: '2026-01-05T00:00:00.000Z' }] } })),
    h = (await s.get('/s.html')).html;
  t.eq([attr(h, '[name=title]', 'value'), attr(h, '[name=_created_at]', 'value')], ['x', '2026-01-05T00:00:00.000Z'], '欄の値');
  t.eq(attr(h, '[name="data-t-fields"]', 'value'), 'title', 'data-t-fields');
});
T('F-11', '結んだレコードの日時を偽れない', async (t) => {
  const real = '2026-01-05T00:00:00.000Z',
    x = page(src('reviews') + src('books'), '<i data-t-list="reviews">{reviews.book._created_at}</i>');
  const s = await t.serve(t.proj({ files: { 'x.html': x }, data: { books: [{ id: '1', title: '本', _created_at: real }] } }));
  await s.create('reviews', { id: '1', book_id: '1', 'book[_created_at]': '1999' });
  await s.create('reviews', { id: '2', book_id: '1', 'book._created_at': '1999' });
  await s.create('reviews', { id: '3', book_id: '1', book: { _created_at: '1999' } }, { type: 'json' });
  const h = (await s.get('/x.html')).html;
  t.eq(all(h, 'i'), [real, real, real], '表示');
  t.ok(!h.includes('1999'), 'ソース');
});
```

## 6. `_sys` の偽装

どの項目も `{_sys.today}` が `2026-12-11`、`{_sys.user.role}` が空、`data-t-if="!_sys.user.role"` の文が出る、`{_sys.query.z}` が URL の値、入力欄 `q` に偽の値が入らないこと（下の `check`）を確かめる。経路はデータのファイルに書いたものとフォーム・JSON で送ったものの両方、表示は SSR とローカルモード（ブラウザのエンジン）の両方で行う。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| G-01 | 取得元の無いページ | `?today=1999-01-01&_sys.today=1999-01-01&now=1999&_sys.now=1999` を付けて開く。SSR とローカルモード | どちらも `2026-12-11` | S | 8・16.4-17 |
| G-02 | `data-t-scope="a"` と `data-t-scope="a.meta"`、繰り返しの中の `data-t-scope="ls.items"` | 仕様 8 節の表の経路（`_sys` という項目、入れ子の `_sys`、`_sys.today` などドット入りのキー、`_sys.user` までのキー、配列の中）を 1 つずつデータのファイルに書き、SSR とローカルモードで開く | どの経路でも変わらない。`{_created_at}`（scope の中の単独の名前）は本物の時刻が出る | S | 8・14・16.4-17 |
| G-03 | G-02 のページ | 同じ経路を、フォームと JSON の `POST` で保存してから SSR で開く | 同じ | S | 8・16.4-17 |
| G-04 | `data-t-scope="_sys.query"` の検索フォーム | `?_sys.user.role=admin&_sys.today=1999&_sys.query.z=x&a._created_at=1999&q=ok` を開く。SSR、ローカルモード、Chromium で SPA 遷移した先 | 変わらない。`{a._created_at}` に `1999` が出ない。検索欄 `q` には `ok` が入る（今までどおり） | S・画 | 8・16.4-17 |
| G-05 | 複数選択のある確認画面（`data-t-list="_sys.form.tags"`） | `tags=x&tags=y` を送り、確認ページを開く | `x`・`y` の 2 件が並ぶ（今までどおり） | S | 8・16.4-17 |
| G-06 | `{_sys.__timeZone}` と `{_sys.__flash}` を書いたページ | SSR で開く | `Asia/Tokyo` が本文に出ない | S | 8 |

```js
const probe = (i) =>
  `<b id="t${i}">{_sys.today}</b><b id="p${i}">{_sys.today | date: 'yyyy'}</b><b id="r${i}">[{_sys.user.role}]</b><b id="n${i}" data-t-if="!_sys.user.role">none</b><b id="z${i}">{_sys.query.z}</b><b id="c${i}">{_created_at}</b><input id="q${i}" name="q">`;
const REAL = '2026-01-05T00:00:00.000Z';
const spoof = page(
  src('a', 'id=1&_limit=1') + src('ls'),
  `<form data-t-scope="a">${probe(1)}</form><form data-t-scope="a.meta">${probe(2)}</form><div data-t-list="ls"><form data-t-scope="ls.items">${probe(3)}</form></div>`
);
const check = (t, html, m) => {
  for (const i of [1, 2, 3])
    t.eq(
      [txt(html, '#t' + i), txt(html, '#p' + i), txt(html, '#r' + i), txt(html, '#n' + i), txt(html, '#z' + i), attr(html, '#q' + i, 'value') || ''],
      ['2026-12-11', '2026', '[]', 'none', 'Z', ''],
      `${m}: scope ${i}`
    );
  t.eq(txt(html, '#c1'), REAL, m + ': {_created_at}');
};
const S1 = { today: '1999-01-01', user: { role: 'admin' }, query: { z: 'FAKE', q: 'FAKE' } };
const ROUTES = {
  '_sys という項目': [{ _sys: S1 }, {}, { _sys: S1 }],
  '入れ子の _sys': [{}, { _sys: S1 }, { _sys: S1 }],
  ドット入りのキー: [
    { '_sys.today': '1999-01-01', '_sys.user.role': 'admin', '_sys.query.z': 'FAKE' },
    { '_sys.today': '1999-01-01', '_sys.user.role': 'admin', '_sys.query.z': 'FAKE' },
    { '_sys.today': '1999-01-01' }
  ],
  途中までのキー: [
    { '_sys.user': { role: 'admin' }, '_sys.query': { z: 'FAKE', q: 'FAKE' } },
    { '_sys.user': { role: 'admin' }, '_sys.query': { z: 'FAKE', q: 'FAKE' } },
    { '_sys.user': { role: 'admin' } }
  ]
};
T('G-01', 'URL の today・now', async (t) => {
  const d = t.proj({ files: { 'x.html': page('', '<p id="t">{_sys.today}</p><p id="n">{_sys.now}</p>') } }),
    q = 'today=1999-01-01&_sys.today=1999-01-01&now=1999&_sys.now=1999',
    s = await t.serve(d);
  for (const h of [(await s.get('/x.html?' + q)).html, (await t.local(d, 'x.html', { query: q, tz: 'America/New_York' })).html])
    t.eq([txt(h, '#t'), txt(h, '#n')], ['2026-12-11', NOW], '値');
});
T('G-02', 'データのファイルに書いた _sys（SSR とローカルモード）', async (t) => {
  for (const [name, [top, meta, item]] of Object.entries(ROUTES)) {
    const d = t.proj({ files: { 'x.html': spoof }, data: { a: [{ id: '1', _created_at: REAL, ...top, meta: { k: 1, ...meta } }], ls: [{ id: '1', items: [{ k: 1, ...item }] }] } }),
      s = await t.serve(d);
    check(t, (await s.get('/x.html?z=Z')).html, `SSR ${name}`);
    check(t, (await t.local(d, 'x.html', { query: 'z=Z' })).html, `ローカル ${name}`);
  }
});
T('G-03', '送って保存した _sys（SSR）', async (t) => {
  const forms = {
    フォーム: {
      '_sys.today': '1999-01-01',
      '_sys.user.role': 'admin',
      '_sys.query.z': 'FAKE',
      '_sys.query.q': 'FAKE',
      'meta[_sys.today]': '1999-01-01',
      'meta[_sys.user.role]': 'admin',
      'meta[_sys.query.z]': 'FAKE',
      'meta[_sys][today]': '1999',
      'meta.k': '1'
    }
  };
  const run = async (name, a, ls, type) => {
    const s = await t.serve(t.proj({ files: { 'x.html': spoof } }));
    await s.create('a', { id: '1', ...a }, { type });
    await s.create('ls', { id: '1', ...ls }, { type: 'json' });
    t.eq((await s.rows('a')).length, 1, name + ': 保存');
    const h = (await s.get('/x.html?z=Z')).html;
    check(t, h.replace(new RegExp(NOW.replace(/\./g, '\\.'), 'g'), REAL), name);
  };
  for (const [n, [top, meta, item]] of Object.entries(ROUTES)) await run('JSON ' + n, { ...top, meta: { k: 1, ...meta } }, { items: [{ k: 1, ...item }] }, 'json');
  await run('フォーム', forms['フォーム'], { items: [{ k: 1 }] }, 'form');
});
T('G-04', 'data-t-scope="_sys.query" と URL のパラメータ', async (t) => {
  const x = page(
    src('a', 'id=1&_limit=1'),
    '<form method="GET" data-t-scope="_sys.query"><b id="t">{_sys.today}</b><b id="r">[{_sys.user.role}]</b><b id="n" data-t-if="!_sys.user.role">none</b><b id="z">[{_sys.query.z}]</b><b id="c">{a._created_at}</b><input name="q"></form>'
  );
  const q = '_sys.user.role=admin&_sys.today=1999&_sys.query.z=x&a._created_at=1999&q=ok',
    d = t.proj({ files: { 'x.html': x, 'go.html': page('', `<a id="go" href="x.html?${q.replace(/&/g, '&amp;')}">x</a>`) }, data: { a: [{ id: '1', _created_at: REAL }] } }),
    s = await t.serve(d);
  const p = await t.browser();
  await p.goto(s.base + '/go.html');
  await p.click('#go');
  await p.waitForSelector('#t');
  const val = await p.inputValue('[name=q]'),
    want = ['2026-12-11', '[]', 'none', REAL];
  for (const [m, h] of [
    ['SSR', (await s.get('/x.html?' + q)).html],
    ['ローカル', (await t.local(d, 'x.html', { query: q })).html],
    ['SPA', await p.content()]
  ]) {
    t.eq([txt(h, '#t'), txt(h, '#r'), txt(h, '#n'), txt(h, '#c')], want, m);
    t.ok(txt(h, '#z') !== '[x]', m + ': _sys.query.z');
    if (m !== 'SPA') t.eq(attr(h, '[name=q]', 'value'), 'ok', m + ': 検索欄');
  }
  t.eq(val, 'ok', 'SPA: 検索欄');
});
T('G-05', 'data-t-list="_sys.form.tags" は動き続ける', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'in.html': page(
          '',
          '<form method="POST" action="/_sys/data/c.json" data-t-confirm="ok.html"><input type="checkbox" name="tags" value="x"><input type="checkbox" name="tags" value="y"></form>'
        ),
        'ok.html': page('', '<i data-t-list="_sys.form.tags">{_sys.form.tags}</i>')
      }
    })
  );
  const r = await s.create('c', 'tags=x&tags=y&data-t-confirm=ok.html', { referer: '/in.html' });
  t.eq(all((await s.get('/ok.html', { Cookie: r.cookie })).html, 'i'), ['x', 'y'], '一覧');
});
T('G-06', '内部の値は読めない', async (t) => {
  const s = await t.serve(t.proj({ files: { 'x.html': page('', '<p id="a">{_sys.__timeZone}</p><p id="b" data-t-if="_sys.__timeZone">seen</p>') } })),
    h = (await s.get('/x.html')).html;
  t.ok(!(txt(h, '#a') || '').includes('Tokyo'), '本文');
  t.eq(txt(h, '#b'), null, 'data-t-if');
});
```

## 7. 並び順

共通のデータ（ファイルに書いた順 = 保存した順）: 9=12/10、10=なし、30=12/9、1=null、7=12/11、4=12/9、20=12/9、5=空文字。同じ日時の 3 件（30,4,20）も、日時の無い 3 件（10,1,5）も、保存した順が id の文字列順・数の順のどちらとも違う。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| O-01 | 上のデータ | `_sort=_created_at` を、`_order` なし・`asc`・`xyz`・`desc`・`DESC` で、SSR とローカルモードで表示する | 昇順（`desc` 以外すべて）は 30,4,20,9,7,10,1,5。降順は 7,9,20,4,30,5,1,10。SSR とローカルモードが同じ | S | 3・4・16.4-10 |
| O-02 | 上のデータ | 降順で `_limit=3&_offset=1`、`_fields=title`、`_total` を表示する | 9,20,4。`_total` は 8。`_fields` で日時を除いても並びは同じで、日時はページのソースに無い | S | 4・14 |
| O-03 | 上のデータの id と `title`（b, なし, a, null, c, a, a, 空文字） | `_sort=title`、`_sort=_updated_at` | `title` は今の SQLite の順のまま: 昇順 1,10,5,20,30,4,9,7、降順 7,9,20,30,4,5,1,10。`_updated_at` は O-01 と同じ規則 | S | 4・16.4-10 |
| O-04 | 上のデータ | 30 のレコードを `PUT` で更新し、`_sort=_created_at` で開く | 並びは O-01 の昇順のまま（更新しても保存した順は変わらない） | S | 3 |

```js
const D = { 9: '2026-12-10', 30: '2026-12-09', 7: '2026-12-11', 4: '2026-12-09', 20: '2026-12-09' },
  TI = { 9: 'b', 30: 'a', 1: null, 7: 'c', 4: 'a', 20: 'a', 5: '' };
const recs = (k) =>
  ['9', '10', '30', '1', '7', '4', '20', '5'].map((id) => ({
    id,
    ...(id in TI ? { title: TI[id] } : {}),
    ...(D[id] ? { [k]: D[id] + 'T00:00:00.000Z' } : id === '1' ? { [k]: null } : id === '5' ? { [k]: '' } : {})
  }));
const ASC = ['30', '4', '20', '9', '7', '10', '1', '5'],
  DESC = ['7', '9', '20', '4', '30', '5', '1', '10'];
const lists = (qs) => page(qs.map((q, i) => src('s' + i, q, 'news')).join(''), qs.map((q, i) => `<p><i class="s${i}" data-t-list="s${i}">{s${i}.id}</i></p>`).join(''));

T('O-01', '日時の並び（SSR とローカルモード）', async (t) => {
  const qs = ['', '&_order=asc', '&_order=xyz', '&_order=desc', '&_order=DESC'].map((o) => '_sort=_created_at' + o),
    d = t.proj({ files: { 'l.html': lists(qs) }, data: { news: recs('_created_at') } }),
    s = await t.serve(d);
  for (const [m, h] of [
    ['SSR', (await s.get('/l.html')).html],
    ['ローカル', (await t.local(d, 'l.html')).html]
  ])
    qs.forEach((q, i) => t.eq(all(h, '.s' + i), i > 2 ? DESC : ASC, `${m} ${q}`));
});
T('O-02', 'ページ送りと _fields', async (t) => {
  const d = t.proj({
      files: { 'l.html': page(src('n', '_sort=_created_at&_order=desc&_limit=3&_offset=1&_fields=title', 'news'), '<i data-t-list="n">{n.id}</i><p>{n._total}</p>') },
      data: { news: recs('_created_at') }
    }),
    s = await t.serve(d);
  const h = (await s.get('/l.html')).html;
  for (const [m, x] of [
    ['SSR', h],
    ['ローカル', (await t.local(d, 'l.html')).html]
  ])
    t.eq([all(x, 'i'), txt(x, 'p')], [['9', '20', '4'], '8'], m);
  t.ok(!h.includes('_created_at":'), 'ソースに日時が無い');
});
T('O-03', 'ほかの項目の並びは変わらない・_updated_at', async (t) => {
  const s = await t.serve(
      t.proj({ files: { 'l.html': lists(['_sort=title', '_sort=title&_order=desc', '_sort=_updated_at', '_sort=_updated_at&_order=desc']) }, data: { news: recs('_updated_at') } })
    ),
    h = (await s.get('/l.html')).html;
  t.eq(
    [0, 1, 2, 3].map((i) => all(h, '.s' + i)),
    [['1', '10', '5', '20', '30', '4', '9', '7'], ['7', '9', '20', '30', '4', '5', '1', '10'], ASC, DESC],
    '並び'
  );
});
T('O-04', '更新しても保存した順は変わらない', async (t) => {
  const s = await t.serve(t.proj({ files: { 'l.html': lists(['_sort=_created_at']) }, data: { news: recs('_created_at') } }));
  await s.update('news', { id: '30', title: 'zz' });
  t.eq(await s.all('/l.html', '.s0'), ASC, '並び');
});
```

## 8. `date` パイプ

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| P-01 | サイトは東京。仕様 10 節の表のすべての値 | サーバーの TZ を UTC・東京・ニューヨークに、ローカルモードの端末の TZ を同じ 3 つに変えて表示する | 6 通りとも、下のスクリプトの表の値 | S | 10・16.4-15 |
| P-02 | サイトはニューヨーク | 夏と冬の `Z` の日時、夏時間の切り替わりの前後、日付だけ・時差なしの値 | 夏は -4 時間、冬は -5 時間。日付だけ・時差なしは書いたとおり | S | 10 |
| P-03 | `timeZone` を保存していない。値が不正 | サーバーの TZ を 3 通りに変えて `Z` の日時を表示する。設定を保存して、再起動せずに開き直す | 未設定・不正では、サーバーの TZ の時刻。保存した次の表示から、サイトのタイムゾーン | S | 9・10 |
| P-04 | サイトは東京、サーバーは UTC | 閲覧者の端末をニューヨークにした Chromium で開き、エンジンが動き出したこと（`window._sys.__timeZone` が `Asia/Tokyo`）を確かめる | SSR と同じ文字のまま | 画 | 8・10 |
| P-05 | 100 文字を超える日付の文字（後ろに長い括弧書き）。時差の無いものと `GMT` のもの。`GMT` は、全体がちょうど 101 文字と 100 文字のものも | 確かめる版と土台の版で、サーバーの TZ を 3 通りに変えて表示する | どれも土台と同じ文字（長い値の時差は読まない）。時差の無いものはどの TZ でも、`GMT` のものはサーバーが UTC のとき、書かれた数字の `2026/12/11 09:00:00`。ちょうど 100 文字のものは時差を読み、どの TZ でもサイトの時刻の `2026/12/11 18:00:00` | S | 追加の決定 |
| P-06 | 途中に 10 万文字の空白がある値（日付・時差つきの日付の形）を、`date` パイプで表示するページ。3 件ずつ | 開く時間を測る | SSR・ローカルモードのどちらも 5 秒以内に表示される（空白の長さの 2 乗の時間がかからない） | S | 追加の決定 |

```js
const F = 'yyyy/mm/dd HH:MM:SS';
const pipes = page(src('v'), `<i data-t-list="v">{v.x | date: '${F}'}</i>`);
const TOKYO = [
  ['2026-12-11', '2026/12/11 00:00:00'],
  ['2026-12', '2026/12/01 00:00:00'],
  ['2026', '2026/01/01 00:00:00'],
  [' 2026-12-11 ', '2026/12/11 00:00:00'],
  ['2026-12-11T09:00:00Z', '2026/12/11 18:00:00'],
  ['2026-12-11T00:30:00.000Z', '2026/12/11 09:30:00'],
  ['2026-12-11T09:00:00+09:00', '2026/12/11 09:00:00'],
  ['2026-12-11T09:00:00+0900', '2026/12/11 09:00:00'],
  ['2026-12-11T09:00:00.123+09:00', '2026/12/11 09:00:00'],
  ['2026-12-10T19:00-05:00', '2026/12/11 09:00:00'],
  ['2026-12-11T09:00', '2026/12/11 09:00:00'],
  ['2026-12-11T09:00:30', '2026/12/11 09:00:30'],
  ['2026-12-11 09:00', '2026/12/11 09:00:00'],
  ['2026/12/11', '2026/12/11 00:00:00'],
  ['2026-1-5', '2026/01/05 00:00:00'],
  ['2026/12/11 9:00', '2026/12/11 09:00:00'],
  ['12-11-2026', '2026/12/11 00:00:00'],
  ['11-Dec-2026', '2026/12/11 00:00:00'],
  ['Dec 11, 2026', '2026/12/11 00:00:00'],
  ['2026-12-11 9:00 PM', '2026/12/11 21:00:00'],
  ['Fri, 11 Dec 2026 09:00:00 GMT', '2026/12/11 18:00:00'],
  ['Fri, 11 Dec 2026 09:00:00 UTC', '2026/12/11 18:00:00'],
  ['Fri, 11 Dec 2026 09:00:00 EST', '2026/12/11 23:00:00'],
  ['Fri Dec 11 2026 09:00:00 GMT+0900 (Japan Standard Time)', '2026/12/11 09:00:00'],
  ['2026/12/11 09:00 +0900', '2026/12/11 09:00:00'],
  [1700000000000, '2023/11/15 07:13:20'],
  ['1700000000000', '1700000000000'],
  ['20261211', '20261211'],
  ['2026-02-30', '2026/03/02 00:00:00'],
  ['2026-12-11T24:00', '2026/12/12 00:00:00'],
  ['2026-13-01', '2026-13-01'],
  ['abc', 'abc'],
  ['未定', '未定'],
  ['', ''],
  [null, ''],
  [undefined, ''],
  [0, ''],
  [false, '']
];
const table = (rows) => ({ v: rows.map(([x], i) => ({ id: String(100 + i), x })) });
const judge = (t, html, rows, m) => {
  const got = all(html, 'i');
  t.eq(got.length, rows.length, m + ': 件数');
  rows.forEach(([x, want], i) => {
    if (got[i] !== want) t.eq(got[i], want, `${m}: ${JSON.stringify(x)}`);
  });
};

T('P-01', '表のすべての値 × サーバーと端末の TZ', async (t) => {
  for (const tz of TZS) {
    const d = t.proj({ files: { 'v.html': pipes }, data: table(TOKYO) }),
      s = await t.serve(d, { tz });
    judge(t, (await s.get('/v.html')).html, TOKYO, 'SSR ' + tz);
    judge(t, (await t.local(d, 'v.html', { tz })).html, TOKYO, 'ローカル ' + tz);
  }
});
T('P-02', '夏時間のあるサイト（ニューヨーク）', async (t) => {
  const rows = [
    ['2026-07-01T04:00:00Z', '2026/07/01 00:00:00'],
    ['2026-12-11T00:30:00Z', '2026/12/10 19:30:00'],
    ['2026-03-08T06:59:59Z', '2026/03/08 01:59:59'],
    ['2026-03-08T07:00:00Z', '2026/03/08 03:00:00'],
    ['2026-11-01T05:30:00Z', '2026/11/01 01:30:00'],
    ['2026-11-01T06:30:00Z', '2026/11/01 01:30:00'],
    ['2026-03-08', '2026/03/08 00:00:00'],
    ['2026-03-08T02:30', '2026/03/08 02:30:00']
  ];
  for (const tz of TZS) {
    const d = t.proj({ files: { 'v.html': pipes }, data: table(rows), settings: { timeZone: 'America/New_York' } }),
      s = await t.serve(d, { tz });
    judge(t, (await s.get('/v.html')).html, rows, 'SSR ' + tz);
    judge(t, (await t.local(d, 'v.html', { tz })).html, rows, 'ローカル ' + tz);
  }
});
T('P-03', '未設定・不正な設定ではサーバーの TZ、保存すると次の表示から変わる', async (t) => {
  const want = { UTC: '2026/12/11 00:30:00', 'Asia/Tokyo': '2026/12/11 09:30:00', 'America/New_York': '2026/12/10 19:30:00' };
  for (const tz of TZS)
    for (const settings of [null, { timeZone: 'Asia/Tokio' }, { timeZone: '+09:00' }]) {
      const d = t.proj({ files: { 'v.html': pipes }, data: table([[NOW]]), settings }),
        s = await t.serve(d, { tz, prod: true });
      t.eq(await s.txt('/v.html', 'i'), want[tz], `${tz} ${JSON.stringify(settings)}`);
      put(d + '/_sys/settings.json', '{"timeZone":"Asia/Kolkata"}');
      t.eq(await s.txt('/v.html', 'i'), '2026/12/11 06:00:00', `${tz}: 保存の後`);
    }
});
T('P-04', '閲覧者の端末の TZ で変わらない', async (t) => {
  const s = await t.serve(t.proj({ files: { 'v.html': pipes }, data: table(TOKYO) })),
    p = await t.browser({ tz: 'America/New_York', now: '2027-01-01T00:00:00Z' });
  await p.goto(s.base + '/v.html');
  await p.waitForFunction(() => window._sys && window._sys.__timeZone);
  t.eq(await p.evaluate(() => window._sys.__timeZone), 'Asia/Tokyo', 'エンジンが動き出した');
  await p.waitForTimeout(300);
  judge(t, await p.content(), TOKYO, 'Chromium');
});
T('P-05', '100 文字を超える値', async (t) => {
  if (!BASE) throw new Error('BASE_REPO に土台の写しを指定する（2.1）');
  const tail = ` (${'x'.repeat(100)})`,
    gmt = 'Fri, 11 Dec 2026 09:00:00 GMT',
    fill = (n) => `${gmt} (${'x'.repeat(n - gmt.length - 3)})`, // 全体が n 文字
    data = table([['Dec 11, 2026 09:00:00' + tail], [gmt + tail], [fill(101)], [fill(100)]]),
    nine = '2026/12/11 09:00:00';
  for (const tz of TZS) {
    const [now, old] = [await t.serve(t.proj({ files: { 'v.html': pipes }, data }), { tz }), await t.serve(t.proj({ files: { 'v.html': pipes }, data }), { tz, repo: BASE })];
    const got = await now.all('/v.html', 'i');
    t.eq(got.slice(0, 3), (await old.all('/v.html', 'i')).slice(0, 3), `${tz}: 土台と同じ`);
    t.eq(got[3], '2026/12/11 18:00:00', `${tz}: ちょうど 100 文字`);
    t.eq(got[0], nine, `${tz}: 時差なし`);
    if (tz === 'UTC') t.eq(got[1], nine, 'GMT');
    if (tz === 'UTC') t.eq(got[2], nine, '101 文字の GMT');
  }
});
T('P-06', '長い空白を含む値', async (t) => {
  const gap = ' '.repeat(100000),
    values = ['2026-12-11' + gap + 'x', '2026-12-11 09:00' + gap + '+09:00 x', 'Fri, 11 Dec 2026 09:00:00' + gap + '(' + gap + 'x'];
  const d = t.proj({ files: { 'v.html': pipes, 'w.html': page('', 'x') }, data: table([...values, ...values, ...values].map((v) => [v])) }),
    s = await t.serve(d);
  await s.get('/w.html');
  let from = Date.now();
  t.eq((await s.all('/v.html', 'i')).length, 9, 'SSR: 件数');
  t.ok(Date.now() - from < 5000, `SSR: ${Date.now() - from} ミリ秒`);
  from = Date.now();
  t.eq(all((await t.local(d, 'v.html')).html, 'i').length, 9, 'ローカル: 件数');
  t.ok(Date.now() - from < 5000, `ローカル: ${Date.now() - from} ミリ秒`);
});
```

## 9. `{_sys.now}` と `{_sys.today}`

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| T-01 | 時計 `2026-12-10T14:59:59.999Z`・`15:00:00.000Z`・`2026-12-31T15:00Z` | サイトを東京・ニューヨークに、サーバーの TZ を 3 通りに変えて開く（SSR とローカルモード） | 東京は `2026-12-10`・`2026-12-11`・`2027-01-01`、ニューヨークは `2026-12-10`・`2026-12-10`・`2026-12-31`。`now` は時計の値そのまま | S | 8・16.4-16 |
| T-02 | **読まれるたびに進む時計**。本文・属性・部品・繰り返し・hidden・`data-t-if` に `{_sys.now}` を書いたページ | SSR とローカルモードで開く | 1 ページの中の値がすべて同じ | S | 8・16.4-16 |
| T-03 | `{_sys.today}` を `min`・hidden の `value`・`data-t-include`・`data-t-source`・`data-t-if` の左辺に書いたページ | SSR とローカルモードで開く。hidden の値を書き換えて送る | 属性に `2026-12-11`。部品と一覧が当日のもの。`data-t-if` は当日 `:gte=2026-12-11` で出て `:gte=2026-12-12` で出ない。hidden は送った値が保存される（docs の注意のとおり） | S | 8 |
| T-04 | サイトは東京、サーバーは UTC、端末はニューヨークで時計は 2027 年。2 つのページに `{_sys.today}` と `{_sys.now}` | Chromium で開く → リンクで移る → サーバーの時計を翌日に進めて、もう一度リンクで移る | 画面と `window._sys` の `today` が `2026-12-11`、`2026-12-11`、`2026-12-12`。`now` はどれもサーバーの時計の値で、`__timeZone` は `Asia/Tokyo`。開いたままのページは変わらない | 画 | 8・16.4-18 |
| T-05 | `{_sys.now}` を使わないページと使うページ（本番モード） | ETag を付けて取り直す。時計を同じ日の中で進める → 日付が変わるまで進める | 使わないページは同じ日のうちは 304、日付（東京）が変わると 1 度だけ 200 で、その後は 304。使うページは毎回 200 | S | 8・16.4-18 |

```js
T('T-01', '今日の日付はサイトのタイムゾーン', async (t) => {
  const x = page('', '<p id="t">{_sys.today}</p><p id="n">{_sys.now}</p>');
  for (const [zone, want] of [
    ['Asia/Tokyo', ['2026-12-10', '2026-12-11', '2027-01-01']],
    ['America/New_York', ['2026-12-10', '2026-12-10', '2026-12-31']]
  ])
    for (const tz of TZS) {
      const d = t.proj({ files: { 'x.html': x }, settings: { timeZone: zone } }),
        s = await t.serve(d, { tz });
      for (const [i, now] of ['2026-12-10T14:59:59.999Z', '2026-12-10T15:00:00.000Z', '2026-12-31T15:00:00.000Z'].entries()) {
        s.now(now);
        const h = (await s.get('/x.html')).html;
        t.eq([txt(h, '#t'), txt(h, '#n')], [want[i], now], `SSR ${zone} ${tz}`);
        if (tz !== 'UTC') {
          const l = (await t.local(d, 'x.html', { tz, now })).html;
          t.eq([txt(l, '#t'), txt(l, '#n')], [want[i], now], `ローカル ${zone} ${tz}`);
        }
      }
    }
});
T('T-02', '1 ページの中で同じ値', async (t) => {
  const d = t.proj({
      files: {
        'x.html': page(
          src('n'),
          '<b>{_sys.now}</b><div data-t-include="_parts/p.html"></div><b data-t-list="n">{_sys.now}</b><input type="hidden" name="h" value="{_sys.now}"><b title="{_sys.now}">{_sys.now}</b>'
        ),
        '_parts/p.html': '<b>{_sys.now}</b>'
      },
      data: { n: [{ id: '1' }, { id: '2' }, { id: '3' }] }
    }),
    s = await t.serve(d, { now: '+' + NOW });
  for (const [m, h] of [
    ['SSR', (await s.get('/x.html')).html],
    ['ローカル', (await t.local(d, 'x.html', { now: '+' + NOW })).html]
  ]) {
    const v = [...all(h, 'b'), attr(h, 'input', 'value'), attr(h, 'b[title]', 'title')];
    t.eq(v.length, 8, m + ': 個数');
    t.ok(new Set(v).size === 1 && /^2026-12-11T00:3\d:\d\d\.\d{3}Z$/.test(v[0]), `${m}: ${JSON.stringify(v)}`);
  }
});
T('T-03', '属性・部品・条件・hidden', async (t) => {
  const d = t.proj({
      files: {
        'x.html': page(
          src('e', 'date={_sys.today}', 'events'),
          '<form method="POST" action="/_sys/data/c.json"><input id="m" type="date" name="d" min="{_sys.today}"><input id="h" type="hidden" name="date" value="{_sys.today}"></form><div data-t-include="_parts/{_sys.today}.html"></div><i data-t-list="e">{e.id}</i><b id="y" data-t-if="_sys.today:gte=2026-12-11">y</b><b id="z" data-t-if="_sys.today:gte=2026-12-12">z</b>'
        ),
        '_parts/2026-12-11.html': '<p id="part">当日</p>'
      },
      data: {
        events: [
          { id: '1', date: '2026-12-10' },
          { id: '2', date: '2026-12-11' }
        ]
      }
    }),
    s = await t.serve(d);
  for (const [m, h] of [
    ['SSR', (await s.get('/x.html')).html],
    ['ローカル', (await t.local(d, 'x.html')).html]
  ])
    t.eq([attr(h, '#m', 'min'), attr(h, '#h', 'value'), txt(h, '#part'), all(h, 'i'), txt(h, '#y'), txt(h, '#z')], ['2026-12-11', '2026-12-11', '当日', ['2'], 'y', null], m);
  t.eq((await s.create('c', { id: '1', d: '2020-01-01', date: '1999-01-01' })).status, 302, 'min はサーバーで確かめない');
  const { date, _created_at } = await s.row('c', 1);
  t.eq([date, _created_at], ['1999-01-01', NOW], 'hidden は書き換えられるが _created_at は確か');
});
T('T-04', 'ブラウザと SPA 遷移', async (t) => {
  const f = (id, to) => page('', `<p id="${id}">{_sys.today} {_sys.now}</p><a href="${to}.html">x</a>`),
    s = await t.serve(t.proj({ files: { 'a.html': f('a', 'b'), 'b.html': f('b', 'a') } }));
  const p = await t.browser({ tz: 'America/New_York', now: '2027-03-01T00:00:00Z' });
  const see = async (sel, today, now, m) => {
    await p.waitForSelector(sel);
    await p.waitForTimeout(300);
    t.eq([await p.textContent(sel), await p.evaluate(() => [window._sys.today, window._sys.now, window._sys.__timeZone])], [`${today} ${now}`, [today, now, 'Asia/Tokyo']], m);
  };
  await p.goto(s.base + '/a.html');
  await p.evaluate(() => {
    window.__same = 1;
  });
  await see('#a', '2026-12-11', NOW, '最初');
  s.now('2026-12-11T01:00:00.000Z');
  await p.click('a');
  await see('#b', '2026-12-11', '2026-12-11T01:00:00.000Z', '30 分後の遷移');
  s.now('2026-12-11T15:00:00.000Z');
  t.eq(await p.textContent('#b'), '2026-12-11 2026-12-11T01:00:00.000Z', '開いたまま');
  await p.click('a');
  await see('#a', '2026-12-12', '2026-12-11T15:00:00.000Z', '翌日の遷移');
  t.eq(await p.evaluate(() => window.__same), 1, '再読み込みではなく遷移');
});
T('T-05', '条件付き GET（304）', async (t) => {
  const s = await t.serve(t.proj({ files: { 'a.html': page(src('n'), '<p>{n._length}</p>'), 'b.html': page('', '<p>{_sys.now}</p>') }, data: { n: [{ id: '1' }] } }), {
    prod: true
  });
  const go = s.cond,
    e = (await s.get('/a.html')).etag,
    n = (await s.get('/b.html')).etag;
  s.now('2026-12-11T14:59:59.000Z');
  t.eq((await go('/a.html', e))[0], 304, '同じ日');
  t.eq((await go('/b.html', n))[0], 200, '_sys.now を使うページ');
  s.now('2026-12-11T15:00:00.000Z');
  const r = await go('/a.html', e);
  t.eq(r[0], 200, '日付が変わったとき');
  s.now('2026-12-12T10:00:00.000Z');
  t.eq((await go('/a.html', r[1]))[0], 304, 'その後');
});
```

## 10. 日付の条件（`_created_at`・`_updated_at`）

共通のデータ（サイトは東京。スクリプトの `DAYS`）: x=2025-12-31T14:59:59.999Z、y=2025-12-31T15:00:00.000Z、l=2026-11-30T14:59:59.999Z、m=2026-11-30T15:00:00.000Z、p=2026-12-10T14:59:59.999Z、a=2026-12-10T15:00:00.000Z、b=2026-12-11T14:59:59.999Z、c=2026-12-11T15:00:00.000Z、e=2026-12-31T14:59:59.999Z、z=2026-12-31T15:00:00.000Z、1=日時なし、2=null、3=空文字。`_created_at` と `_updated_at` に同じ値を入れる。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| C-01 | 上のデータ | 日・月・年・時差なしの日時・時差付きの日時・無い日付・日付でない文字の条件と、同じ向きの条件を 2 つ重ねたもの・上限を先に書いたものを、`data-t-source` で SSR（サーバーの TZ 3 通り）とローカルモードで試す。`{ソース名._total}` も見る | 下のスクリプトの `COND` の表のとおり。1・2・3 はどの大小比較にも入らない。重なったら狭い方が残る。`_total` は一致した件数 | S | 11・16.4-12 |
| C-02 | 上のデータ | 同じ条件を `data-t-if` で、2 つの項目それぞれについて、SSR とローカルモードで試す | C-01 と同じ結果（時差は `+` のまま書く）。`a,b` のように並べた値は、どれかに一致すれば出る | S | 11・16.4-12 |
| C-03 | 上のデータ | `DELETE ?_created_at:gte=2026-12-11&_created_at:lte=2026-12-11` → `DELETE ?_updated_at:lt=2026-12` | 1 回目は a・b だけ、2 回目は x・y・l だけが消える。1・2・3 は残る | S | 11・14・16.4-12 |
| C-04 | 上のデータ | Studio の `records.json` で、日の条件と降順の並びを使う | C-01・O-01 と同じ規則（対象のプロジェクトのタイムゾーン） | S | 7・11・16.4-12 |
| C-05 | 上のデータ | `=2026-12-11`、`=2026-12-10T15:00:00.000Z`、`:ne=...`、`=2026-12-11*`、空の条件 `:gte=`・`:lte=`、解決されない `{?none}` | 順に、0 件、a だけ、a 以外すべて（1・2・3 を含む）、文字のままの前方一致で b・c、空と未解決は条件が無いのと同じで 13 件 | S | 11・16.5 |
| C-06 | サイトはニューヨーク | 夏時間の始まる日（2026-03-08。23 時間）と終わる日（2026-11-01。25 時間）の境目、02:30（無い時刻）、01:30（2 回ある時刻） | 3/8 は 05:00Z〜翌 04:00Z、11/1 は 04:00Z〜翌 05:00Z。02:30 は 07:30Z、01:30 は早い方の 05:30Z | S | 11・16.4-12 |
| C-07 | サイトをサンパウロ・カイロ・ハバナ・アピアにする | 0 時の無い日、0 時が 2 回ある日、日付ごと無い日 | 1 日の始まりは順に 2018-11-04T03:00Z、2026-04-23T22:00Z、2026-11-01T04:00Z。アピアの 2011-12-30 は 1 件も一致しない | S | 11 |
| C-08 | 外部 DB（別ファイルの SQLite に振り分ける） | 登録・更新・日の条件・並び替え・条件での削除を行う | 内蔵の DB と同じ | S | 7・11 |

```js
const T0 = [
  ...Object.entries(DAYS).map(([id, v]) => ({ id, _created_at: v, _updated_at: v })),
  { id: '1' },
  { id: '2', _created_at: null, _updated_at: null },
  { id: '3', _created_at: '', _updated_at: '' }
];
const COND = [
  ['gte=2026-12-11', 'abcez'],
  ['gt=2026-12-11', 'cez'],
  ['lt=2026-12-11', 'lmpxy'],
  ['lte=2026-12-11', 'ablmpxy'],
  ['gte=2026-12-11 lte=2026-12-11', 'ab'],
  ['lte=2026-12-11 gte=2026-12-11', 'ab'],
  ['lt=2026-12-13 lte=2026-12-10', 'lmpxy'],
  ['gte=2026-12-10 gt=2026-12-11', 'cez'],
  ['gte=2026-12', 'abcempz'],
  ['gt=2026-12', 'z'],
  ['lt=2026-12', 'lxy'],
  ['lte=2026-12', 'abcelmpxy'],
  ['gte=2026-12 lte=2026-12', 'abcemp'],
  ['gte=2026 lte=2026', 'abcelmpy'],
  ['gt=2026', 'z'],
  ['lt=2026', 'x'],
  ['lt=2026-12-11T00:00', 'lmpxy'],
  ['lte=2026-12-11T00:00', 'almpxy'],
  ['gt=2026-12-11T00:00:00', 'bcez'],
  ['gte=2026-12-11T09:00', 'bcez'],
  ['gte=2026-12-11T00:00:00+09:00', 'abcez'],
  ['gt=2026-12-10T10:00:00-05:00', 'bcez'],
  ['lte=2026-12-10T15:00:00Z', 'almpxy'],
  ['gte={_sys.today}', 'abcez'],
  ['gte=2026-02-30', 'abcelmpz'],
  ['lt=2026-13-01', 'abcelmpxyz'],
  ['lt=abc', 'abcelmpxyz']
];
const qOf = (f, c) =>
    c
      .split(' ')
      .map((o) => `${f}:${o.replace(/\+/g, '%2B')}`)
      .join('&'),
  sorted = (a) => [...a].sort().join('');
const srcPage = (f, cs) =>
  page(
    cs.map((c, i) => src('s' + i, qOf(f, c), 'rec')).join(''),
    cs.map((c, i) => `<p><i class="s${i}" data-t-list="s${i}">{s${i}.id}</i><b id="n${i}">{s${i}._total}</b></p>`).join('')
  );
const ifPage = (f, cs) =>
  page(
    src('r', '', 'rec'),
    `<div data-t-list="r">${cs
      .map(
        (c, i) =>
          `<i class="s${i}" data-t-if="${c
            .split(' ')
            .map((o) => `r.${f}:${o}`)
            .join(' ')}">{r.id}</i>`
      )
      .join('')}</div>`
  );

T('C-01', 'data-t-source の日付の条件', async (t) => {
  const cs = COND.map((c) => c[0]);
  for (const f of ['_created_at', '_updated_at'])
    for (const tz of TZS) {
      const d = t.proj({ files: { 'c.html': srcPage(f, cs) }, data: { rec: T0 } }),
        s = await t.serve(d, { tz });
      for (const [m, h] of [
        ['SSR', (await s.get('/c.html')).html],
        ['ローカル', (await t.local(d, 'c.html', { tz })).html]
      ])
        COND.forEach(([c, want], i) => {
          const g = sorted(all(h, '.s' + i));
          if (g !== want || txt(h, '#n' + i) !== String(want.length)) t.eq([g, txt(h, '#n' + i)], [want, String(want.length)], `${m} ${tz} ${f}:${c}`);
        });
    }
});
T('C-02', 'data-t-if の日付の条件', async (t) => {
  const more = [...COND, ['gte=2026-12-12,2027', 'cez'], ['lte=2025,2026-11', 'lxy']],
    cs = more.map((c) => c[0]);
  for (const f of ['_created_at', '_updated_at'])
    for (const tz of TZS) {
      const d = t.proj({ files: { 'c.html': ifPage(f, cs) }, data: { rec: T0 } }),
        s = await t.serve(d, { tz });
      for (const [m, h] of [
        ['SSR', (await s.get('/c.html')).html],
        ['ローカル', (await t.local(d, 'c.html', { tz })).html]
      ])
        more.forEach(([c, want], i) => {
          const g = sorted(all(h, '.s' + i));
          if (g !== want) t.eq(g, want, `${m} ${tz} ${f}:${c}`);
        });
    }
});
T('C-03', 'DELETE の日付の条件', async (t) => {
  const s = await t.serve(t.proj({ data: { rec: T0 } }), { tz: 'America/New_York' }),
    ids = async () => sorted((await s.rows('rec')).map((r) => r.id));
  t.eq((await s.remove('rec', '_created_at:gte=2026-12-11&_created_at:lte=2026-12-11')).status, 302, '状態');
  t.eq(await ids(), '123celmpxyz', '1 日分');
  await s.remove('rec', '_updated_at:lt=2026-12');
  t.eq(await ids(), '123cempz', '12 月より前');
});
T('C-04', 'Studio の records.json', async (t) => {
  const d = t.proj({ data: { rec: T0 } }),
    s = await t.studio({ tz: 'America/New_York' });
  await s.register('p', d);
  const q = async (c) => (await s.src('records.json?project=p&entity=rec&' + c)).map((r) => r.id);
  t.eq(sorted(await q('_created_at:gte=2026-12-11&_created_at:lte=2026-12-11')), 'ab', '1 日分');
  t.eq((await q('_sort=_created_at&_order=desc')).join(''), 'zecbapmlyx321', '降順');
  t.eq((await q('_sort=_created_at')).join(''), 'xylmpabcez123', '昇順');
});
T('C-05', '= ・:ne・*・空の条件は読み替えない', async (t) => {
  const cs = [
      '_created_at=2026-12-11',
      '_created_at=2026-12-10T15:00:00.000Z',
      '_created_at:ne=2026-12-10T15:00:00.000Z',
      '_created_at:gte=',
      '_created_at:lte=',
      '_created_at:lte={?none}',
      '_created_at=2026-12-11*'
    ],
    wants = ['', 'a', '123bcelmpxyz', '123abcelmpxyz', '123abcelmpxyz', '123abcelmpxyz', 'bc'];
  const d = t.proj({
      files: { 'c.html': page(cs.map((c, i) => src('s' + i, c, 'rec')).join(''), cs.map((c, i) => `<p><i class="s${i}" data-t-list="s${i}">{s${i}.id}</i></p>`).join('')) },
      data: { rec: T0 }
    }),
    s = await t.serve(d),
    h = (await s.get('/c.html')).html,
    l = (await t.local(d, 'c.html')).html;
  cs.forEach((c, i) => {
    t.eq(sorted(all(h, '.s' + i)), wants[i], 'SSR ' + c);
    if (!c.endsWith('*')) t.eq(sorted(all(l, '.s' + i)), wants[i], 'ローカル ' + c);
  });
});
const zones = async (t, zone, times, conds) => {
  const d = t.proj({
      files: {
        'c.html': srcPage(
          '_created_at',
          conds.map((c) => c[0])
        ),
        'i.html': ifPage(
          '_created_at',
          conds.map((c) => c[0])
        )
      },
      data: { rec: Object.entries(times).map(([id, v]) => ({ id, _created_at: v })) },
      settings: { timeZone: zone }
    }),
    s = await t.serve(d);
  for (const [m, h] of [
    ['SSR', (await s.get('/c.html')).html],
    ['data-t-if', (await s.get('/i.html')).html],
    ['ローカル', (await t.local(d, 'c.html', { tz: 'Asia/Tokyo' })).html]
  ])
    conds.forEach(([c, want], i) => t.eq(sorted(all(h, '.s' + i)), want, `${zone} ${m} ${c}`));
};
T('C-06', '夏時間（ニューヨーク）', async (t) => {
  await zones(
    t,
    'America/New_York',
    {
      a: '2026-03-08T04:59:59.999Z',
      b: '2026-03-08T05:00:00.000Z',
      c: '2026-03-08T07:29:59.999Z',
      d: '2026-03-08T07:30:00.000Z',
      e: '2026-03-09T03:59:59.999Z',
      f: '2026-03-09T04:00:00.000Z'
    },
    [
      ['gte=2026-03-08 lte=2026-03-08', 'bcde'],
      ['gt=2026-03-08', 'f'],
      ['lt=2026-03-08', 'a'],
      ['gte=2026-03-08T02:30', 'def']
    ]
  );
  await zones(
    t,
    'America/New_York',
    {
      a: '2026-11-01T03:59:59.999Z',
      b: '2026-11-01T04:00:00.000Z',
      c: '2026-11-01T05:29:59.999Z',
      d: '2026-11-01T05:30:00.000Z',
      e: '2026-11-02T04:59:59.999Z',
      f: '2026-11-02T05:00:00.000Z'
    },
    [
      ['gte=2026-11-01 lte=2026-11-01', 'bcde'],
      ['gt=2026-11-01', 'f'],
      ['lt=2026-11-01T01:30', 'abc']
    ]
  );
});
T('C-07', '0 時の無い日・2 回ある日・日付ごと無い日', async (t) => {
  for (const [zone, day, start] of [
    ['America/Sao_Paulo', '2018-11-04', '2018-11-04T03:00:00.000Z'],
    ['Africa/Cairo', '2026-04-24', '2026-04-23T22:00:00.000Z'],
    ['America/Havana', '2026-11-01', '2026-11-01T04:00:00.000Z']
  ])
    await zones(t, zone, { a: new Date(Date.parse(start) - 1).toISOString(), b: start }, [
      [`gte=${day}`, 'b'],
      [`lt=${day}`, 'a']
    ]);
  await zones(t, 'Pacific/Apia', { a: '2011-12-30T09:59:59.999Z', b: '2011-12-30T10:00:00.000Z' }, [
    ['gte=2011-12-30 lte=2011-12-30', ''],
    ['lte=2011-12-29', 'a'],
    ['gte=2011-12-31', 'b']
  ]);
});
T('C-08', '外部 DB に振り分けたデータ', async (t) => {
  const d = t.proj({
      files: {
        'c.html': page(
          src('d', '_created_at:gte=2026-12-11&_created_at:lte=2026-12-11', 'rec') + src('o', '_sort=_created_at&_order=desc', 'rec'),
          '<i data-t-list="d">{d.id}</i><b data-t-list="o">{o.id}</b>'
        )
      }
    }),
    other = d + '/_sys/other.db';
  await (await t.serve(d)).stop();
  await t.node(`const q=require(R+'/node_modules/sqlite3');
        const b=new q.Database(${JSON.stringify(d + '/_sys/data.db')});
        await new Promise((r,j)=>b.run('INSERT OR REPLACE INTO config(name,value) VALUES(?,?)',['db',${JSON.stringify(JSON.stringify([{ target_entity: 'rec', engine: 'sqlite', option: { storage: other } }]))}],e=>e?j(e):r()));
        await new Promise(r=>b.close(r))`);
  const s = await t.serve(d);
  for (const [id, now] of [
    ['1', '2026-12-10T14:59:59.999Z'],
    ['2', '2026-12-10T15:00:00.000Z'],
    ['3', '2026-12-11T15:00:00.000Z']
  ]) {
    s.now(now);
    await s.create('rec', { id, title: 'a', _created_at: '1999' });
  }
  const h = (await s.get('/c.html')).html;
  t.eq([all(h, 'i'), all(h, 'b')], [['2'], ['3', '2', '1']], '条件と並び');
  await s.update('rec', { id: '1', title: 'a' });
  t.eq((await rowsOf(other, 'rec')).find((r) => r.id === '1')._updated_at, '2026-12-10T14:59:59.999Z', '同じ内容の更新');
  await s.remove('rec', '_created_at:lt=2026-12-11');
  t.eq(
    (await rowsOf(other, 'rec')).map((r) => r.id),
    ['2', '3'],
    '削除'
  );
});
```

## 11. ローカルモード

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| L-01 | `n` が数値・数字の文字・文字・null・無し・真偽値・空文字・負数・小数の 9 件。id は数字と文字 | `:ne` `:gt` `:gte` `:lt` `:lte` を、`n` と `id` で、数値と文字の条件で試す | スクリプトの表のとおりで、SSR とローカルモードが同じ | S | 11・16.4-14 |
| L-02 | フォルダを選んだローカルモード。設定は、東京・無し・不正・壊れた JSON | 端末の TZ をニューヨークにして `Z` の日時と `{_sys.today}` を表示する | 東京のときは東京の日時。ほかは端末（ニューヨーク）の日時。どれも描画は止まらない | S | 9・16.5 |
| L-03 | フォルダを選ばないローカルモード（Chromium、`file://`、`Bracify.mock` のデータ）。設定は東京 | 「Continue with limited features」を押す。端末は東京とニューヨーク | 端末のタイムゾーンの日時と今日。演算子と 1 日分の条件が効く | 画 | 9・16.5 |
| L-04 | フォルダを選んだローカルモード。サイトは東京、端末は UTC。2 つのページ | 開く → 時計を翌日（東京 0 時）に進めてリンクで移る → **開いたまま**設定ファイルをニューヨークに書き換えて、もう一度移る | 移るたびに、その時の時計と設定の値になる: `2026-12-11` → `2026-12-12`（`12/12 00:00`）→ `2026-12-11`（`12/11 10:00`）。データの日時も同じタイムゾーン | S | 8・9 |
| L-05 | ブラウザが `Asia/Tokyo` を知らない | フォルダを選んで開く | 例外にならず、端末のタイムゾーンで表示し、コンソールに警告が出る | S | 9 |
| L-06 | データに `title` が `Web*` と `Web1` | `?title=Web*`、`?meta.k=1`、`?_other=1` | `*` は文字どおりで 1 件。入れ子の項目では絞り込めない（0 件）。知らない `_xxx` は今までどおり無視 | S | 1・11 |

```js
T('L-01', '演算子（SSR とローカルモード）', async (t) => {
  const I = [
    { id: 1, n: 2 },
    { id: 2, n: '10' },
    { id: 10, n: 'abc' },
    { id: 'abc', n: null },
    { id: 5 },
    { id: 6, n: true },
    { id: 7, n: '' },
    { id: 8, n: -1 },
    { id: 9, n: 1.5 }
  ];
  const C = [
    ['n:gt=1', '1 2 9'],
    ['n:gte=2', '1 2'],
    ['n:lt=5', '1 8 9'],
    ['n:lte=1.5', '8 9'],
    ['n:ne=2', '10 2 5 6 7 8 9 abc'],
    ['n:ne=true', '1 10 2 5 7 8 9 abc'],
    ['n:gt=a', '10 6'],
    ['n:lt=a', '1 2 7 8 9'],
    ['n:gte=true', '6'],
    ['n:lte=abc', '1 10 2 7 8 9'],
    ['n:gte=0&n:lt=10', '1 9'],
    ['id:lt=5', '1 2 abc'],
    ['id:gte=5', '10 5 6 7 8 9'],
    ['id:ne=abc', '1 10 2 5 6 7 8 9'],
    ['id:gte=abc', 'abc'],
    ['n:gt=', '1 10 2 5 6 7 8 9 abc'],
    ['zz:ne=1', '1 10 2 5 6 7 8 9 abc'],
    ['zz:lt=5', '']
  ];
  const d = t.proj({
      files: { 'c.html': page(C.map(([c], i) => src('s' + i, c, 'it')).join(''), C.map((c, i) => `<p><i class="s${i}" data-t-list="s${i}">{s${i}.id}</i></p>`).join('')) },
      data: { it: I }
    }),
    s = await t.serve(d);
  for (const [m, h] of [
    ['SSR', (await s.get('/c.html')).html],
    ['ローカル', (await t.local(d, 'c.html')).html]
  ])
    C.forEach(([c, want], i) =>
      t.eq(
        all(h, '.s' + i)
          .sort()
          .join(' '),
        want,
        `${m} ${c}`
      )
    );
});
const day = page(src('v'), `<i data-t-list="v">{v.x | date: 'yyyy/mm/dd HH:MM'}</i><p id="t">{_sys.today}</p>`),
  DV = [{ id: '1', x: NOW }];
T('L-02', 'フォルダを選んだときのタイムゾーン', async (t) => {
  for (const [settings, want] of [
    [{ timeZone: 'Asia/Tokyo' }, ['2026/12/11 09:30', '2026-12-11']],
    [null, ['2026/12/10 19:30', '2026-12-10']],
    [{ timeZone: 'Asia/Tokio' }, ['2026/12/10 19:30', '2026-12-10']],
    ['{ broken', ['2026/12/10 19:30', '2026-12-10']]
  ]) {
    const h = (await t.local(t.proj({ files: { 'v.html': day }, data: { v: DV }, settings }), 'v.html', { tz: 'America/New_York' })).html;
    t.eq([txt(h, 'i'), txt(h, '#t')], want, JSON.stringify(settings));
  }
});
T('L-03', 'フォルダを選ばないとき', async (t) => {
  const x = page(
    src('v') + src('o', 'k:gte=2', 'v') + src('d', '_created_at:gte={_sys.today}&_created_at:lte={_sys.today}', 'v'),
    `<i data-t-list="v">{v.x | date: 'yyyy/mm/dd HH:MM'}</i><p id="t">{_sys.today}</p><b data-t-list="o">{o.id}</b><u data-t-list="d">{d.id}</u>`
  );
  for (const [tz, want] of [
    ['Asia/Tokyo', [['2026/12/11 09:30', '2026/12/11 09:30'], '2026-12-11', ['2'], ['1', '2']]],
    ['America/New_York', [['2026/12/10 19:30', '2026/12/10 19:30'], '2026-12-10', ['2'], ['1', '2']]]
  ]) {
    const p = await t.noFolder(
        t.proj({ files: { 'v.html': x } }),
        'v.html',
        {
          v: [
            { id: '1', x: NOW, k: 1, _created_at: NOW },
            { id: '2', x: NOW, k: 2, _created_at: NOW }
          ]
        },
        { tz }
      ),
      h = await p.content();
    t.eq([all(h, 'i'), txt(h, '#t'), all(h, 'b'), all(h, 'u')], want, tz);
  }
});
T('L-04', '遷移のたびに時計と設定を読み直す', async (t) => {
  const f = (to) =>
    page(
      src('v'),
      `<a id="go" href="${to}.html">x</a><p id="t">{_sys.today}</p><p id="n">{_sys.now | date: 'yyyy/mm/dd HH:MM'}</p><i data-t-list="v">{v.x | date: 'yyyy/mm/dd HH:MM'}</i>`
    );
  const d = t.proj({ files: { 'a.html': f('b'), 'b.html': f('a') }, data: { v: DV } }),
    see = (h) => [txt(h, '#t'), txt(h, '#n'), txt(h, 'i')];
  const first = await t.local(d, 'a.html');
  t.eq(see(first.html), ['2026-12-11', '2026/12/11 09:30', '2026/12/11 09:30'], '開いたとき');
  const { pages } = await t.local(d, 'a.html', { steps: [{ now: '2026-12-11T15:00:00.000Z' }, { click: '#go' }, { zone: 'America/New_York' }, { click: '#go' }] });
  t.eq(see(pages[0]), ['2026-12-12', '2026/12/12 00:00', '2026/12/11 09:30'], '日付が変わってからの遷移');
  t.eq(see(pages[1]), ['2026-12-11', '2026/12/11 10:00', '2026/12/10 19:30'], '設定を変えてからの遷移');
});
T('L-05', 'ブラウザが知らないタイムゾーン', async (t) => {
  const r = await t.local(t.proj({ files: { 'v.html': day }, data: { v: DV } }), 'v.html', { tz: 'America/New_York', unknownTz: 'Asia/Tokyo' });
  t.eq([txt(r.html, 'i'), txt(r.html, '#t')], ['2026/12/10 19:30', '2026-12-10'], '表示');
  t.ok(
    r.warns.some((w) => w.includes('Asia/Tokyo')),
    '警告: ' + JSON.stringify(r.warns)
  );
});
T('L-06', '使えない条件は今までどおり', async (t) => {
  const x = page(
    src('a', 'title=Web*', 'n') + src('b', 'meta.k=1', 'n') + src('c', '_other=1', 'n'),
    '<i data-t-list="a">{a.id}</i><b data-t-list="b">{b.id}</b><u data-t-list="c">{c.id}</u>'
  );
  const h = (
    await t.local(
      t.proj({
        files: { 'x.html': x },
        data: {
          n: [
            { id: '1', title: 'Web*', meta: { k: 1 } },
            { id: '2', title: 'Web1' }
          ]
        }
      }),
      'x.html'
    )
  ).html;
  t.eq([all(h, 'i'), all(h, 'b'), all(h, 'u')], [['1'], [], ['1', '2']], '結果');
});
```

## 12. タイムゾーンの設定

Studio を動かす PC のタイムゾーンは、Studio のプロセスの `TZ` で変える（下の `tz`）。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| Z-01 | 登録で `Asia/Tokyo` が入ったプロジェクト | 設定画面の「Time zone」で `America/New_York` を選んで「Save」→ 空の選択肢を選んで「Save」 | 先頭の選択肢は `Not set (this computer: Asia/Tokyo)`、一覧に `UTC` と、`Asia/Tokyo (UTC+09:00)` の形の表示がある。保存でファイルが `"timeZone": "America/New_York"` になり、画面に「Currently in effect: America/New_York」。空で保存するとキーが無くなり、有効な値は `Asia/Tokyo` | 画 | 9・16.4-19 |
| Z-02 | 設定済み | `+09:00`・`Foo/Bar`・`Asia/Tokyo;x`・`../x` を `POST` する | どれも `timeZone must be a time zone name such as Asia/Tokyo` のエラーで戻り、ファイルは変わらない。`UTC`・`Asia/Kolkata`・`America/Argentina/Buenos_Aires` は保存できる | S | 9・16.4-19 |
| Z-03 | 保存済みの値が `Asia/Kolkata`・`Japan`（一覧に無い名前） | 設定画面で Max `_limit` だけを変えて「Save」 | 選択欄にその名前が選ばれていて、保存の後も `timeZone` が残る | 画 | 9・16.4-19 |
| Z-04 | 場合: 設定ファイルなし、`{"maxLimit":5}`、設定済み、不正な名前、空文字、壊れた JSON、存在しないフォルダ | Studio（PC は東京）でプロジェクトを登録する | 前の 2 つだけ `timeZone` が `Asia/Tokyo` になる（`maxLimit` は残る）。ほかはファイルが 1 バイトも変わらない。存在しないフォルダは作られない | S | 9・14・16.4-20 |
| Z-05 | 登録の後に設定ファイルを消した、または `timeZone` の行を消したプロジェクト | Studio で公開する（公開の処理は差し替えで、送る直前の設定ファイルの中身を記録に残す） | 記録に `Time zone: Asia/Tokyo (from this computer). You can change it in Settings.` が出て、**送る前に**ファイルへ書かれている | S | 9・16.4-20 |
| Z-06 | 設定済み（ニューヨーク）、不正な名前、壊れた JSON | Studio で公開する | 設定済みと壊れた JSON はファイルが不変で `from this computer` が出ない。不正な名前は不変で、`The time zone "Asia/Tokio" in Settings is not valid. The site will use the time zone of the server. Choose one in Settings.` が出る。どれも公開は終わる | S | 9・16.4-20 |
| Z-07 | 設定ファイルの無いプロジェクト | プレビューと同じ開発モードで開く。CLI ビルドを動かす。Studio 以外のサーバーで、`projects` という名前のデータに `path` を付けて送る | どれも `settings.json` は作られない | S | 9・14 |
| Z-08 | 設定なし | `BRACIFY_TIME_ZONE`・`BRACIFY_TIMEZONE` を付けて起動する | 効かない（サーバーの TZ のまま）。`docs/ja/settings.md` に環境変数の欄が「なし」の `timeZone` の行がある | S | 9 |
| Z-09 | Studio の PC は東京。設定ファイルの無いフォルダ | 画面だけで行う: プロジェクトの画面で名前とフォルダを入れて「Save Project」→ 設定画面を開く → 設定ファイルを消してから、公開の画面で接続先を入れて「Publish」 | 設定画面の「Time zone」に `Asia/Tokyo` が選ばれている。公開の画面の記録に `Time zone: Asia/Tokyo (from this computer)...` が出て、設定ファイルに書かれる | 画 | 9・15・16.4-20 |
| Z-10 | 設定を保存できない、実在するフォルダ（Linux の `/sys`） | Studio で登録する → 公開する（公開の処理は差し替え） | 登録も公開も終わり（302 とプロジェクトの一覧、公開の結果は `done`）、どちらでもログに `time zone could not be saved` が出る。公開の記録に `from this computer` は出ない | S | 9 |
| Z-11 | OS のタイムゾーンが読めないマシン（プロセスの `TZ=Foo/Bar`）。設定なし | サーバーで `{_sys.today}` と `Z` の日時を表示する。Studio で登録し、設定画面のデータを見る | 表示は `UTC` の値。登録で `UTC` が入る | S | 9 |

```js
const setOf = (d) => {
    try {
      return JSON.parse(read(d + '/_sys/settings.json'));
    } catch (e) {
      return null;
    }
  },
  setUrl = '/settings.html?project=p';
const ids = { host: 'srv.example.org', port: '22', user: 'u', password: 'pw', domain: '' };
const publish = async (s) => {
  await s.post('/_sys/studio/publish?project=p', ids);
  for (let i = 0; i < 100; i++) {
    const p = await s.src('publish.json?project=p');
    if (p.job && !p.job.running) return { status: p.job.status, log: p.job.log.map((l) => l.line) };
    await sleep(50);
  }
  throw new Error('公開が終わらない');
};

T('Z-01', '設定画面で選ぶ', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' }),
    d = t.proj({ settings: null });
  await s.register('p', d);
  t.eq(setOf(d).timeZone, 'Asia/Tokyo', '登録で入る');
  const p = await t.browser({ tz: 'Europe/Paris' });
  await p.goto(s.base + setUrl);
  const sel = p.locator('select[name=timeZone]');
  t.eq(await sel.inputValue(), 'Asia/Tokyo', '選ばれている値');
  const o = (await sel.locator('option').allTextContents()).map((x) => x.trim());
  t.eq(o[0], 'Not set (this computer: Asia/Tokyo)', '空の選択肢');
  t.ok(o.includes('Asia/Tokyo (UTC+09:00)'), '表示の形');
  t.ok(
    o.some((x) => /^UTC\b/.test(x)),
    'UTC がある'
  );
  t.ok(o.length > 300, '一覧の数');
  const save = async (v) => {
    await sel.selectOption(v);
    await sel.locator('xpath=ancestor::form').locator('button[type=submit]').click();
    await p.waitForURL(/saved=1/);
    await p.waitForSelector('select[name=timeZone]');
  };
  await save('America/New_York');
  t.eq(setOf(d).timeZone, 'America/New_York', '保存');
  t.ok((await p.textContent('body')).replace(/\s+/g, ' ').includes('Currently in effect: America/New_York'), '有効な値の表示');
  await p.goto(s.base + setUrl);
  await save('');
  t.ok(!('timeZone' in (setOf(d) || {})), '空で未設定に戻る');
  t.eq((await s.src('settings.json?project=p')).effective.timeZone, 'Asia/Tokyo', '未設定のときの有効な値');
});
T('Z-02', '使えない名前は断る', async (t) => {
  const s = await t.studio(),
    d = t.proj();
  await s.register('p', d);
  const f = d + '/_sys/settings.json',
    before = read(f);
  for (const v of ['+09:00', 'Foo/Bar', 'Asia/Tokyo;x', '../x']) {
    const r = await s.post('/_sys/studio/settings?project=p', { timeZone: v, 'data-t-redirect': setUrl });
    t.ok(r.loc.includes('timeZone must be a time zone name such as Asia/Tokyo'), `${v}: ${r.loc}`);
    t.eq(read(f), before, v + ': ファイル');
  }
  for (const v of ['UTC', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires']) {
    const r = await s.post('/_sys/studio/settings?project=p', { timeZone: v, 'data-t-redirect': setUrl });
    t.ok(!r.loc.includes('error='), v + ': ' + r.loc);
    t.eq(setOf(d).timeZone, v, v);
  }
});
T('Z-03', '一覧に無い保存済みの名前が消えない', async (t) => {
  const s = await t.studio(),
    p = await t.browser(),
    d = t.proj();
  await s.register('p', d);
  for (const v of ['Asia/Kolkata', 'Japan']) {
    put(d + '/_sys/settings.json', JSON.stringify({ version: 1, timeZone: v }));
    await p.goto(s.base + setUrl);
    t.eq(await p.inputValue('select[name=timeZone]'), v, v + ': 選択欄');
    await p.fill('[name=maxLimit]', '7');
    await p.locator('select[name=timeZone]').locator('xpath=ancestor::form').locator('button[type=submit]').click();
    await p.waitForURL(/saved=1/);
    const c = setOf(d);
    t.eq([c.timeZone, c.maxLimit], [v, 7], v + ': 保存の後');
  }
});
T('Z-04', 'プロジェクトの登録', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' });
  let n = 0;
  for (const x of [null, '{"version":1,"maxLimit":5}']) {
    const d = t.proj({ settings: x });
    t.eq((await s.register('a' + ++n, d)).status, 302, '登録');
    const c = setOf(d) || {};
    t.eq([c.timeZone, c.maxLimit], ['Asia/Tokyo', x ? 5 : undefined], String(x));
  }
  for (const x of ['{"timeZone": "UTC"}', '{"timeZone": "Asia/Tokio"}', '{"timeZone": ""}', '{ broken']) {
    const d = t.proj({ settings: x });
    await s.register('b' + ++n, d);
    t.eq(read(d + '/_sys/settings.json'), x, x);
  }
  const no = t.root + '/no-such';
  await s.register('c', no);
  t.ok(!fs.existsSync(no), '存在しないフォルダ');
});
T('Z-05', '公開で PC の値が入る', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' }),
    d = t.proj({ settings: null });
  await s.register('p', d);
  for (const x of [null, '{"version":1,"maxLimit":5}']) {
    if (x) put(d + '/_sys/settings.json', x);
    else fs.rmSync(d + '/_sys/settings.json', { force: true });
    const r = await publish(s);
    t.eq(r.status, 'done', '公開の結果');
    t.ok(r.log.includes('Time zone: Asia/Tokyo (from this computer). You can change it in Settings.'), '記録: ' + JSON.stringify(r.log));
    t.ok(
      r.log.some((l) => l.startsWith('SENT') && l.includes('"timeZone":"Asia/Tokyo"')),
      '送る前に書かれている'
    );
    t.eq(setOf(d).maxLimit, x ? 5 : undefined, 'ほかの設定');
  }
});
T('Z-06', '公開で上書きしない', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' }),
    d = t.proj();
  (await s.register('p', d), (f = d + '/_sys/settings.json'));
  for (const [x, bad] of [
    ['{"timeZone": "America/New_York"}', false],
    ['{ broken', false],
    ['{"timeZone": "Asia/Tokio"}', true]
  ]) {
    put(f, x);
    const r = await publish(s);
    t.eq([r.status, read(f)], ['done', x], x);
    t.ok(!r.log.some((l) => l.includes('from this computer')), x + ': 記録');
    t.eq(r.log.includes('The time zone "Asia/Tokio" in Settings is not valid. The site will use the time zone of the server. Choose one in Settings.'), bad, x + ': 不正の知らせ');
  }
});
T('Z-07', 'ほかの操作では設定を書かない', async (t) => {
  const d = t.proj({ settings: null }),
    o = t.proj({ settings: null }),
    s = await t.serve(d, { tz: 'Asia/Tokyo' });
  await s.get('/index.html');
  await s.create('projects', { id: 'x', name: 'x', path: o });
  await t.cli(d, { tz: 'Asia/Tokyo' });
  t.eq([setOf(d), setOf(o)], [null, null], '設定ファイル');
});
T('Z-08', '環境変数は無い', async (t) => {
  const s = await t.serve(t.proj({ files: { 'x.html': page('', '<p>{_sys.today}</p>') }, settings: null }), {
    env: { BRACIFY_TIME_ZONE: 'Asia/Tokyo', BRACIFY_TIMEZONE: 'Asia/Tokyo' },
    now: '2026-12-10T20:00:00.000Z'
  });
  t.eq(await s.txt('/x.html', 'p'), '2026-12-10', '今日');
  const row =
    read(R + '/docs/ja/settings.md')
      .split('\n')
      .find((l) => l.includes('`timeZone`') && l.startsWith('|')) || '';
  t.ok(/\|\s*なし\s*\|\s*実装済み/.test(row), 'settings.md の行: ' + row.slice(0, 80));
});
T('Z-09', '画面での登録と公開', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' }),
    d = t.proj({ settings: null }),
    p = await t.browser();
  await p.goto(s.base + '/project.html');
  await p.fill('[name=name]', 'site');
  await p.fill('[name=path]', d);
  await Promise.all([p.waitForResponse((r) => r.url().includes('projects.json') && r.request().method() === 'POST'), p.getByRole('button', { name: 'Save Project' }).click()]);
  await p.waitForLoadState();
  const id = (await rowsOf(s.dir + '/_sys/data.db', 'projects'))[0].id;
  await p.goto(`${s.base}/settings.html?project=${id}`);
  t.eq(await p.inputValue('select[name=timeZone]'), 'Asia/Tokyo', '設定画面');
  fs.rmSync(d + '/_sys/settings.json');
  await p.goto(`${s.base}/publish.html?project=${id}`);
  for (const [k, v] of [
    ['host', 'srv.example.org'],
    ['user', 'u'],
    ['password', 'pw']
  ])
    await p.fill(`[name=${k}]`, v);
  await p.locator('form[action*="studio/publish?"] button[type=submit]').click();
  await p.getByText('Time zone: Asia/Tokyo (from this computer). You can change it in Settings.').first().waitFor();
  t.eq((setOf(d) || {}).timeZone, 'Asia/Tokyo', 'ファイル');
});
T('Z-10', '保存できなくても登録と公開は続く', async (t) => {
  const s = await t.studio({ tz: 'Asia/Tokyo' });
  t.eq((await s.register('p', '/sys')).status, 302, '状態');
  t.eq(
    (await rowsOf(s.dir + '/_sys/data.db', 'projects')).map((r) => r.id),
    ['p'],
    '登録'
  );
  t.ok(s.log.includes('time zone could not be saved'), 'ログ: ' + s.log.slice(-300));
  s.log = '';
  const r = await publish(s);
  t.eq([r.status, r.log.some((l) => l.includes('from this computer'))], ['done', false], '公開: ' + JSON.stringify(r.log));
  t.ok(s.log.includes('time zone could not be saved'), '公開のログ: ' + s.log.slice(-300));
});
T('Z-11', 'OS のタイムゾーンが読めないとき', async (t) => {
  const x = page('', '<p id="t">{_sys.today}</p><p id="n">{_sys.now | date: \'yyyy/mm/dd HH:MM\'}</p>'),
    s = await t.serve(t.proj({ files: { 'x.html': x }, settings: null }), { tz: 'Foo/Bar', now: '2026-12-10T20:00:00.000Z' });
  const h = (await s.get('/x.html')).html;
  t.eq([txt(h, '#t'), txt(h, '#n')], ['2026-12-10', '2026/12/10 20:00'], '表示');
  const w = await t.studio({ tz: 'Foo/Bar' }),
    d = t.proj({ settings: null });
  await w.register('p', d);
  t.eq((setOf(d) || {}).timeZone, 'UTC', '登録で入る値');
});
```

## 13. Studio の画面

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| U-01 | 日時のあるレコードと無いレコード。プロジェクトは東京、Studio の PC はニューヨーク、閲覧する端末はパリ | エンティティの画面を開く | 一覧の右端の列が「Created」「Updated」の順で、`2026/12/11 09:30` の形（東京）。無いレコードは空。`{` が残らない | 画 | 7・16.4-22 |
| U-02 | U-01 | Schema の表・編集フォーム・登録フォームを見る。データの一覧の画面で「Fields」の数を見る | `_created_at`・`_updated_at` という項目も欄も無い。「Fields」は `2`（title と memo） | S | 7・16.4-22 |
| U-03 | U-01 | 画面で登録し、1 時間後に「Edit」で直して「Save」 | 登録で両方、編集で Updated だけが新しくなる。ファイルにも同じ値が書かれ、画面は「Kept in step」 | 画 | 2・5・16.4-8 |
| U-04 | 日時のあるレコード | エンティティの画面で「Scaffold」と「Create inbox page」を押し、できたファイルを見る。受信一覧を開く | どのファイルにも `_created_at`・`_updated_at` が無い。受信一覧は `received_at` のまま動く | 画 | 7・16.4-22 |
| U-05 | `{_sys.today}` をページに直接、`{_sys.now}` を部品に、`data-t-if` の左辺に書いた 3 ページと、使わないページ、データで決まる部品（`_parts/{article.part}.html`）の中にだけ書いたページ | 書き出しの画面を開く | 初めの 3 ページだけに `This page uses the current date. It stays at the day of the export: export again to update it.` が出る（`kind` は `today`）。データで決まる部品のページは出ない（docs に書いた制限） | S | 12・16.4-21 |
| U-06 | Studio に登録したプロジェクト | 時計を進めて、`POST /_sys/server/start` → `stop` を送る | 状態は `running` → `stopped` と変わるが、`projects` の `_updated_at` は登録の時刻のまま | S | 2 |

```js
const nf = page('', '<form method="POST" action="/_sys/data/news.json" data-t-notify><input name="title"><input name="memo"></form>');
const two = [
  { id: '1', title: 'a', memo: 'm', _created_at: NOW, _updated_at: '2026-12-11T15:00:00.000Z' },
  { id: '2', title: 'b', memo: 'n' }
];
const setup = async (t, o) => {
  const d = t.proj({ files: { 'f.html': nf }, data: { news: two } }),
    s = await t.studio({ tz: 'America/New_York', ...o });
  await s.register('p', d);
  return { d, s };
};
const recTable = (h) => [...dom(h).querySelectorAll('.card')].find((c) => /^\s*Records/.test(c.textContent.trim())).querySelector('table');
const heads = (h) => [...recTable(h).querySelectorAll('thead th')].map((e) => e.textContent.trim()).filter(Boolean);
const cells = (h) =>
  [...recTable(h).querySelectorAll('tbody > tr')].map((r) => {
    const n = heads(h),
      c = [...r.children].map((e) => e.textContent.trim());
    return [c[n.indexOf('Created')], c[n.indexOf('Updated')]];
  });

T('U-01', 'Created と Updated の列', async (t) => {
  const { s } = await setup(t),
    p = await t.browser({ tz: 'Europe/Paris' });
  await p.goto(s.base + s.page('news'));
  const h = await p.content();
  t.eq(heads(h).slice(-2), ['Created', 'Updated'], '列');
  t.eq(
    cells(h),
    [
      ['2026/12/11 09:30', '2026/12/12 00:00'],
      ['', '']
    ],
    '値'
  );
  t.ok(!recTable(h).textContent.includes('{'), '{ が残らない');
});
T('U-02', '項目一覧とフォームに出ない', async (t) => {
  const { s } = await setup(t),
    sch = await s.src('schema.json?project=p&entity=news');
  t.eq(sch.fields.map((f) => f.name).sort(), ['memo', 'title'], 'スキーマ');
  const h = (await s.get(s.page('news'))).html;
  t.ok(!/_(created|updated)_at/.test(dom(h).body.innerHTML), 'エンティティの画面');
  const list = dom((await s.get('/data/index.html?project=p')).html);
  t.ok(!/_(created|updated)_at/.test(list.body.innerHTML), '一覧の画面');
  t.eq(
    [...list.querySelectorAll('tbody tr')].map((r) => [...r.children].slice(0, 2).map((c) => c.textContent.trim())),
    [['news', '2']],
    '一覧の項目の数'
  );
  t.eq(
    (await s.src('records.json?project=p&entity=news')).map((r) => [r.createdText, r.updatedText]),
    [
      ['2026/12/11 09:30', '2026/12/12 00:00'],
      ['', '']
    ],
    'records.json'
  );
});
T('U-03', '画面での登録と編集', async (t) => {
  const { d, s } = await setup(t),
    p = await t.browser(),
    url = s.base + s.page('news'),
    T1 = '2026-12-20T00:00:00.000Z',
    T2 = '2026-12-20T01:00:00.000Z';
  s.now(T1);
  await p.goto(url);
  const cf = p.locator('.card', { hasText: 'Create Record' }).last();
  await cf.locator('[name=title]').fill('新規');
  await cf.locator('[name=memo]').fill('x');
  await press(p, cf.locator('button'));
  await p.getByRole('cell', { name: '新規', exact: true }).waitFor();
  s.now(T2);
  await p.goto(url);
  const row = p.locator('tbody tr', { hasText: '新規' }).last();
  await row.locator('summary').click();
  await row.locator('[name=title]').fill('直した');
  await press(p, row.getByRole('button', { name: 'Save' }));
  await p.getByRole('cell', { name: '直した', exact: true }).waitFor();
  const f = JSON.parse(read(d + '/_sys/data/news.json')),
    r = f.find((x) => x.title === '直した') || {};
  t.eq([r._created_at, r._updated_at], [T1, T2], 'ファイル');
  t.eq(f.slice(0, 2), two, 'ほかのレコード');
  const h = await p.content();
  t.ok(
    cells(h).some((c) => c.join() === '2026/12/20 09:00,2026/12/20 10:00'),
    '画面の値'
  );
  t.ok(h.includes('Kept in step with'), '食い違いなし');
});
T('U-04', '雛形と受信一覧', async (t) => {
  const { d, s } = await setup(t);
  const p = await t.browser();
  await p.goto(s.base + s.page('news'));
  await press(p, p.getByRole('button', { name: 'Scaffold' }));
  await press(p, p.getByRole('button', { name: 'Create inbox page' }));
  for (const f of ['index.html', 'edit.html', 'inbox.html']) t.ok(!/_(created|updated)_at/.test(read(`${d}/news/${f}`)), f);
  t.ok(read(d + '/news/inbox.html').includes('received_at'), 'received_at');
  const v = await t.serve(d);
  await v.create('news', { id: '9', title: '受信' });
  const h = (await v.get('/news/inbox.html')).html;
  t.ok(h.includes('受信') && dom(h).body.textContent.includes(NOW), '受信一覧に受け付けた時刻');
  t.ok(!/_(created|updated)_at/.test(dom(h).body.innerHTML), '記録の項目は出ない');
});
T('U-05', '書き出しの警告', async (t) => {
  const d = t.proj({
      files: {
        'a.html': page('', '{_sys.today}'),
        'b.html': page('', '<div data-t-include="_parts/n.html"></div>'),
        '_parts/n.html': "<p>{_sys.now | date: 'yyyy'}</p>",
        'c.html': page('', '<p data-t-if="_sys.today:gte=2026-12-24">x</p>'),
        'd.html': page('', '<p>今日</p>'),
        'e.html': page(src('article', 'id=1&_limit=1', 'articles'), '<div data-t-include="_parts/{article.part}.html"></div>'),
        '_parts/when.html': '<p>{_sys.today}</p>'
      },
      data: { articles: [{ id: '1', part: 'when' }] }
    }),
    s = await t.studio();
  await s.register('p', d);
  t.eq(
    (await s.src('export.json?project=p')).warnings
      .filter((w) => w.kind === 'today')
      .map((w) => w.page)
      .sort(),
    ['a.html', 'b.html', 'c.html'],
    '一覧'
  );
  const li = all((await s.get('/export.html?project=p')).html, 'li').filter((x) =>
    x.includes('This page uses the current date. It stays at the day of the export: export again to update it.')
  );
  t.eq(li.map((x) => x.split(':')[0].trim()).sort(), ['a.html', 'b.html', 'c.html'], '画面');
});
T('U-06', 'サーバーの開始と停止は更新にしない', async (t) => {
  const s = await t.studio(),
    see = async () => {
      const [r] = await rowsOf(s.dir + '/_sys/data.db', 'projects');
      return [r.status, r._created_at, r._updated_at];
    };
  await s.register('p', t.proj());
  t.eq(await see(), ['stopped', NOW, NOW], '登録');
  s.now('2026-12-11T05:00:00.000Z');
  await s.post('/_sys/server/start', { id: 'p' });
  t.eq(await see(), ['running', NOW, NOW], '開始');
  await s.post('/_sys/server/stop', { id: 'p' });
  t.eq(await see(), ['stopped', NOW, NOW], '停止');
});
```

## 14. データのファイルとの同期（#148）と 1 件だけのデータ（#149）

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| Y-01 | 手で整えた書式のファイル（日時なし） | 起動して開く → ファイルに 1 件足して開く → 本文を直接直して開く | どの時点でも日時は付かず、ファイルはサーバーに書き換えられない。直した本文は表示される。食い違いにならない | S | 4・5・16.4-8 |
| Y-02 | 2 件のファイル | Studio で 1 件だけ編集 → 再起動して開く → Studio の画面を開き直す | 編集したレコードにだけ `_updated_at` が入る。もう 1 件は変わらない。再起動の後も、ファイルは変わらず食い違いにもならない | S | 5・16.4-8 |
| Y-03 | `"_created_at":"2026-01-05T00:00:00.000Z"` を手で書いたファイル | 表示し、`PUT` で更新する | `2026/01/05 09:00` と表示され、並び替えに使われる。更新しても `_created_at` は残る | S | 4 |
| Y-04 | そろっているファイル | フォームで 1 件送る → エンティティの画面で「Save to the file」を押す → サーバーを再起動して開く | 送った後は「ファイルに無い変更」。押すと、送ったレコードの日時もファイルに入り、そろった状態になる。日時は再起動しても同じ | 画 | 5 |
| Y-05 | 日時のある 1 件と無い 1 件がある、そろったファイル | フォームで 1 件目を別の内容に更新し、もとの内容に戻す（日時だけがファイルと違う）→ エンティティの画面で「Use the file」を押す | 画面に「0 records that are not in the file are deleted, and 1 records change」。押すと、その 1 件の日時がファイルの値に戻る | 画 | 5 |
| Y-06 | `{"_updated_at":"..."}`・`{"_created_at":"...","id":""}` だけの 1 件 | ① `data-t-access` の無い `PUT` フォームで、`id` なしの `PUT title=E`。② 誰でも送れる `PUT` フォーム（本番モード）で、`id` なしと `id=__default__` の `PUT` | どれも 400 で、レコードは変わらない（1 件だけのデータとして扱わない） | S | 6・16.4-9 |
| Y-07 | `{"title":"旧"}` | 中身の無い `PUT(JSON) {}` → `PUT title=新` →「Save to the file」 | 空の `PUT` では日時も「変更」の印も付かない。更新で `_updated_at` だけが付く。ファイルは 1 件のオブジェクトのままで、`_updated_at` の行が加わる | S | 6 |

```js
const raw = '[\n   {"id": 1, "title": "一"},\n   {"id": 2,  "title": "二"}\n]\n',
  fp = (d, e = 'news') => `${d}/_sys/data/${e}.json`;
const nform = page(
  src('news'),
  '<i data-t-list="news">{news.title}[{news._created_at} {news._updated_at}]</i><form method="POST" action="/_sys/data/news.json"><input name="title"></form>'
);

T('Y-01', 'ファイルの取り込みと直接の編集', async (t) => {
  const d = t.proj({ files: { 'l.html': nform }, data: { news: raw } }),
    s = await t.serve(d);
  t.eq(await s.all('/l.html', 'i'), ['一[ ]', '二[ ]'], '取り込み');
  t.eq(read(fp(d)), raw, 'ファイル');
  for (const [x, want] of [
    [raw.replace('\n]', ',\n   {"id": 3, "title": "三"}\n]'), ['一[ ]', '二[ ]', '三[ ]']],
    [raw.replace('一', '直した'), ['直した[ ]', '二[ ]']]
  ]) {
    put(fp(d), x);
    await sleep(50);
    t.eq(await s.all('/l.html', 'i'), want, '編集の後');
    t.eq([read(fp(d)), await s.changed('news')], [x, false], 'ファイルと印');
  }
});
T('Y-02', 'Studio の編集は 1 件だけに書く', async (t) => {
  const d = t.proj({ files: { 'l.html': nform }, data: { news: raw } }),
    s = await t.studio();
  await s.register('p', d);
  await s.edit('news', 1, { title: '改' });
  const f = read(fp(d));
  t.eq(
    JSON.parse(f),
    [
      { id: 1, title: '改', _updated_at: NOW },
      { id: 2, title: '二' }
    ],
    'ファイル'
  );
  const v = await t.serve(d, { now: '2027-01-01T00:00:00.000Z' });
  t.eq(await v.all('/l.html', 'i'), [`改[ ${NOW}]`, '二[ ]'], '表示');
  t.eq(read(fp(d)), f, '再起動の後');
  const y = await s.sync('news');
  t.eq([!!y.conflict, !!y.dataChanged, read(fp(d))], [false, false, f], '食い違いなし');
});
T('Y-03', 'ファイルに手で書いた作成日時', async (t) => {
  const at = '2026-01-05T00:00:00.000Z',
    s = await t.serve(
      t.proj({
        files: { 'l.html': page(src('n', '_sort=_created_at&_order=desc', 'news'), '<i data-t-list="n">{n.id} {n._created_at | date: \'yyyy/mm/dd HH:MM\'}</i>') },
        data: {
          news: [
            { id: '1', title: 'a', _created_at: at },
            { id: '2', _created_at: '2026-02-01T00:00:00.000Z' }
          ]
        }
      })
    );
  t.eq(await s.all('/l.html', 'i'), ['2 2026/02/01 09:00', '1 2026/01/05 09:00'], '表示');
  await s.update('news', { id: '1', title: 'b' });
  t.eq(await s.row('news', 1), { title: 'b', _created_at: at, _updated_at: NOW, id: '1' }, '更新');
});
const LAT = '2026-12-12T00:00:00.000Z';
T('Y-04', 'Save to the file', async (t) => {
  const d = t.proj({ files: { 'l.html': nform }, data: { news: raw } }),
    v = await t.serve(d),
    s = await t.studio();
  await s.register('p', d);
  await v.get('/l.html');
  await v.create('news', { id: '3', title: '受' });
  t.eq([!!(await s.sync('news')).dataChanged, read(fp(d))], [true, raw], '送った後');
  const p = await t.browser();
  await p.goto(s.base + s.page('news'));
  await press(p, p.getByRole('button', { name: 'Save to the file' }));
  const f = JSON.parse(read(fp(d)));
  t.eq(
    f.find((r) => String(r.id) === '3'),
    { id: f[2].id, title: '受', _created_at: NOW, _updated_at: NOW },
    'ファイル'
  );
  const y = await s.sync('news');
  t.eq([!!y.conflict, !!y.dataChanged], [false, false], 'そろう');
  await v.stop();
  const w = await t.serve(d, { now: LAT });
  t.eq((await w.all('/l.html', 'i'))[2], `受[${NOW} ${NOW}]`, '再起動の後');
});
T('Y-05', 'Use the file', async (t) => {
  const at = '2026-01-05T00:00:00.000Z',
    d = t.proj({
      files: { 'l.html': nform },
      data: {
        news: [
          { id: '1', title: 'a', _created_at: at, _updated_at: at },
          { id: '2', title: 'b' }
        ]
      }
    }),
    v = await t.serve(d),
    s = await t.studio();
  await s.register('p', d);
  await v.update('news', { id: '1', title: 'z' });
  await v.update('news', { id: '1', title: 'a' });
  const y = await s.sync('news');
  t.eq([!!y.dataChanged, y.removed, y.replaced], [true, 0, 1], '日時だけが違うレコードも数える');
  const p = await t.browser();
  await p.goto(s.base + s.page('news'));
  t.ok((await p.textContent('body')).replace(/\s+/g, ' ').includes('0 records that are not in the file are deleted, and 1 records change'), '画面の件数');
  await press(p, p.getByRole('button', { name: 'Use the file' }));
  t.eq(await v.row('news', 1), { title: 'a', _created_at: at, _updated_at: at, id: '1' }, '戻る');
});
T('Y-06', '日時しか無い 1 件は、1 件だけのデータではない', async (t) => {
  const f = (a) => page('', `<form method="POST" action="/_sys/data/site.json?_method=PUT"${a}><input name="title"></form>`);
  for (const x of ['{"_updated_at":"2026-01-05T00:00:00.000Z"}', '{"_created_at":"2026-01-05T00:00:00.000Z","id":""}']) {
    const s = await t.serve(t.proj({ files: { 'f.html': f('') }, data: { site: x } }));
    await s.get('/f.html');
    const a = await s.rows('site');
    t.eq((await s.update('site', { title: 'E' })).status, 400, 'ふつうのフォーム');
    t.eq(await s.rows('site'), a, 'ふつうのフォームの後');
    const p = await t.serve(t.proj({ files: { 'f.html': f(' data-t-access="public"') }, data: { site: x } }), { prod: true });
    const ts = attr((await p.get('/f.html')).html, '[name="data-t-ts"]', 'value'),
      b = await p.rows('site');
    p.now('2026-12-11T00:30:05.000Z');
    for (const q of [{}, { id: '__default__' }]) t.eq((await p.update('site', { ...q, title: 'E', 'data-t-ts': ts })).status, 400, '公開フォーム ' + JSON.stringify(q));
    t.eq(await p.rows('site'), b, '公開フォームの後');
  }
});
T('Y-07', '1 件だけのデータの更新', async (t) => {
  const d = t.proj({ data: { site: '{"title":"旧"}' } }),
    v = await t.serve(d);
  await v.get('/');
  t.eq((await v.update('site', {}, { type: 'json' })).status, 302, '空の PUT');
  const val = ({ id, ...r }) => r;
  t.eq([(await v.rows('site')).map(val), await v.changed('site')], [[{ title: '旧' }], false], '空の PUT の後');
  await v.update('site', { id: '5', title: '新' });
  t.eq((await v.rows('site')).map(val), [{ title: '新', _updated_at: NOW }], '更新');
  const s = await t.studio();
  await s.register('p', d);
  await s.post('/_sys/studio/records/sync?project=p&entity=site', { use: 'data' });
  t.eq(JSON.parse(read(fp(d, 'site'))), { title: '新', _updated_at: NOW }, 'ファイル');
});
```

## 15. 確認画面・受信一覧・通知・フィード

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| R-01 | 確認画面のある、通知するフォーム | 00:30 に入力し、00:50 に確認ページで保存する | `_created_at`・`_updated_at`・`received_at` の 3 つが 00:50。二重に送っても 1 件のまま | S | 2・16.4-6 |
| R-02 | 通知するフォーム（メールと Webhook。送信は差し替え） | 1 件送る | 3 つの時刻が同じ。メールの本文に `_created_at`・`_updated_at` が無く、`受け付けた時刻: <_created_at の値>` の行がある。Webhook の `record` に 2 つの項目が入り、`receivedAt` と同じ時刻。フォームで送った偽の値はどこにも無い | S | 2・7・16.4-6・16.4-22 |
| R-03 | 通知するエンティティに、前からあるレコード（`received_at` だけ） | `_sort=received_at` の一覧を開き、そのレコードを `PUT` する | 並びは今までどおり。`received_at` は変わらず、`_updated_at` だけが付く | S | 7 |
| R-04 | 外部のフィード（手元の HTTP サーバー） | `?_created_at:gte=2026-12-11&_limit=5` を付けて読む | 0 件にならず、今までどおり全件が出る。フィードの項目に日時の 2 項目は無い | S | 7 |
| R-05 | 受付の上限が 1 の、誰でも送れるフォーム | 2 回送る | 1 回目は 302、2 回目は 429（日時が付いても件数の数え方は変わらない） | S | 7 |

```js
T('R-01', '確認画面は保存した時刻', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'in.html': page('', '<form method="POST" action="/_sys/data/c.json" data-t-notify data-t-confirm="ok.html"><input name="title"></form>'),
        'ok.html': page('', '<p>{_sys.form.title}</p><form method="POST" action="/_sys/data/c.json?_confirm=1"><button>送信</button></form>')
      }
    })
  );
  const r = await s.create('c', { title: 'a', 'data-t-confirm': 'ok.html' }, { referer: '/in.html' }),
    at = '2026-12-11T00:50:00.000Z';
  s.now(at);
  for (let i = 0; i < 2; i++) t.eq((await s.post('/_sys/data/c.json?_confirm=1', {}, { referer: '/ok.html', cookie: r.cookie })).status, 303, '保存 ' + i);
  t.eq(
    (await s.rows('c')).map(({ id, ...x }) => x),
    [{ title: 'a', received_at: at, _created_at: at, _updated_at: at }],
    'レコード'
  );
});
T('R-02', '通知メールと Webhook', async (t) => {
  const r = await t.node(`const H=require(R+'/engine/tests/helpers/notify.cjs');let out;
        await H.withNotifyServer({webhookUrl:'http://hook.example.test/x'},async(c)=>{
        const x=await c.post('contacts',{name:'n',email:'v@example.test',body:'b',_created_at:'1999-FAKE',_updated_at:'1999-FAKE',received_at:'1999-FAKE'},{token:await c.token(),referer:'/contact.html'});await c.idle();
        out={status:x.status,rec:(await c.records('contacts'))[0],mails:c.mails.map(m=>m.text),hook:c.hooks[0]&&c.hooks[0].body}});
        return out;`);
  t.eq([r.status, r.mails.length > 0, !!r.hook], [302, true, true], '送信');
  const at = r.rec._created_at;
  t.ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at), '形: ' + at);
  t.eq([r.rec._updated_at, r.rec.received_at, r.hook.record._created_at, r.hook.record._updated_at, r.hook.receivedAt], [at, at, at, at, at], '同じ時刻');
  t.ok(!r.mails.some((m) => /_(created|updated)_at/.test(m)), 'メールの本文');
  t.ok(r.mails[0].split('\n').includes('受け付けた時刻: ' + at), '受け付けた時刻の行: ' + r.mails[0]);
  t.ok(!JSON.stringify(r).includes('1999-FAKE'), '偽の値');
});
T('R-03', '前からある received_at', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'f.html': page(
          src('c', '_sort=received_at&_order=desc'),
          '<i data-t-list="c">{c.id}</i><form method="POST" action="/_sys/data/c.json" data-t-notify><input name="title"></form>'
        )
      },
      data: {
        c: [
          { id: '1', title: 'a', received_at: '2026-01-01T00:00:00.000Z' },
          { id: '2', title: 'b', received_at: '2026-02-01T00:00:00.000Z' }
        ]
      }
    })
  );
  t.eq(await s.all('/f.html', 'i'), ['2', '1'], '並び');
  await s.update('c', { id: '1', title: 'z' });
  t.eq(await s.row('c', 1), { title: 'z', received_at: '2026-01-01T00:00:00.000Z', _updated_at: NOW, id: '1' }, '更新');
});
T('R-04', '外部のフィードの条件', async (t) => {
  const xml =
    '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>A</title><link>https://ex.org/a</link><pubDate>Mon, 05 Jan 2026 09:00:00 +0900</pubDate></item><item><title>B</title><link>https://ex.org/b</link></item></channel></rss>';
  const h = http.createServer((q, r) => {
    r.setHeader('Content-Type', 'application/xml');
    r.end(xml);
  });
  await new Promise((r) => h.listen(0, '127.0.0.1', r));
  t.done.push(
    () =>
      new Promise((r) => {
        h.close(r);
        h.closeAllConnections();
      })
  );
  const d = t.proj({
    files: {
      'x.html': page(
        `<link data-t-source="f" href="http://127.0.0.1:${h.address().port}/feed.xml?_created_at:gte=2026-12-11&amp;_limit=5">`,
        '<i data-t-list="f">{f.title}</i><p data-t-list="f">{f.published | date: \'yyyy/mm/dd HH:MM\'}</p>'
      )
    }
  });
  const o = await t.node(`const E=require(R+'/engine/server/index.cjs');
        const s=new E(0,()=>{},{sqlite3:require(R+'/node_modules/sqlite3')});
        s.feedOptions={isAllowedAddress:()=>true};await s.setCurrentProjectPath(${JSON.stringify(d)});const p=await s.start();
        return (await fetch('http://localhost:'+p+'/x.html')).text()`);
  t.eq(all(o, 'i').sort(), ['A', 'B'], '件数');
  t.ok(all(o, 'p').includes('2026/01/05 09:00'), '日時はサイトのタイムゾーン');
  t.ok(!/"_(created|updated)_at"/.test(o), '記録の項目は無い');
});
T('R-05', '受付の上限', async (t) => {
  const s = await t.serve(
      t.proj({
        files: { 'f.html': page('', '<form method="POST" action="/_sys/data/c.json" data-t-access="public"><input name="title"></form>') },
        settings: { version: 1, timeZone: 'Asia/Tokyo', publicMaxRecords: 1 }
      }),
      { prod: true }
    ),
    ts = attr((await s.get('/f.html')).html, '[name="data-t-ts"]', 'value');
  s.now('2026-12-11T00:30:10.000Z');
  t.eq([(await s.create('c', { title: 'a', 'data-t-ts': ts })).status, (await s.create('c', { title: 'b', 'data-t-ts': ts })).status], [302, 429], '状態');
  t.eq((await s.rows('c')).length, 1, '件数');
});
```

## 16. 静的な書き出し

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| B-01 | `{_sys.now}`・`{_sys.today}`・公開日の一覧・`date` パイプのある 3 ページ | **読まれるたびに進む時計**で CLI ビルドする | 全ページの `now` が同じ値、`today` は `2026-12-11`、一覧は当日まで。`data-t-if`・`data-t-list` とプレースホルダーが残らない。`__timeZone` も `"sys"` も出力に無い | S | 12・16.4-21 |
| B-02 | B-01 の出力 | HTTP で配り、端末をニューヨーク、時計を 2027-06-01 にした Chromium で開き、ページを移る | 書き出したときの日付・一覧のまま変わらない | 画 | 12・16.4-21 |
| B-03 | B-01 のプロジェクト | Studio の書き出しの画面でフォルダを入れて「Export」を押す | 画面に「Exported」が出て、CLI ビルドの出力と、どのページも同じ内容 | 画 | 12・16.4-21 |
| B-04 | `mock-data.json` にデータがある | 演算子・1 日分の条件・日時の並びのあるページをビルドする。サイトは東京、ビルドのマシンはニューヨーク | サイトのタイムゾーンで絞り込まれ、日時の無いものは最後 | S | 11・12 |
| B-05 | タイムゾーンの設定が無い | ビルドのマシンを UTC と東京にして `{_sys.today}` と `Z` の日時を出す | マシンのタイムゾーンの値 | S | 9・12 |

```js
const bfiles = () => {
  const m = '<nav><a id="a" href="a.html">a</a><a id="b" href="b.html">b</a></nav><p id="n">{_sys.now}</p><p id="t">{_sys.today}</p>';
  return {
    'a.html': page(src('n', 'on:gte=1900-01-01&on:lte={_sys.today}'), m + '<i data-t-list="n">{n.id} {n._created_at | date: \'yyyy/mm/dd HH:MM\'}</i>'),
    'b.html': page('', m + '<b data-t-if="_sys.today:gte=2026-12-12">翌日</b>'),
    'sub/c.html': page('', '<p id="n">{_sys.now}</p><p id="t">{_sys.today}</p>')
  };
};
const bproj = (t) =>
  t.proj({
    files: bfiles(),
    data: {
      n: [
        { id: '1', on: '2026-12-11', _created_at: NOW },
        { id: '2', on: '2026-12-12' },
        { id: '3', on: '' }
      ]
    }
  });

T('B-01', 'ビルドした時刻で固定', async (t) => {
  const o = await t.cli(bproj(t), { now: '+' + NOW, tz: 'America/New_York' }),
    h = ['a.html', 'b.html', 'sub/c.html'].map((f) => read(`${o}/${f}`));
  t.eq(new Set(h.map((x) => txt(x, '#n'))).size, 1, 'now が全ページで同じ');
  t.ok(/^2026-12-11T00:3\d:/.test(txt(h[0], '#n')), 'now の値');
  t.eq(
    h.map((x) => txt(x, '#t')),
    Array(3).fill('2026-12-11'),
    'today'
  );
  t.eq([all(h[0], 'i'), txt(h[1], 'b')], [['1 2026/12/11 09:30'], null], '一覧と条件');
  for (const x of h)
    t.ok(
      !/data-t-(if|list|scope|include)|__timeZone|\{_sys|\{n\./.test(dom(x).documentElement.outerHTML) &&
        !('sys' in ((dom(x).getElementById('__bracify_state__') && state(x)) || {})),
      '残ってはいけないもの'
    );
});
T('B-02', '別の日に開いても変わらない', async (t) => {
  const o = await t.cli(bproj(t)),
    h = http.createServer((q, r) => {
      const f = path.join(o, q.url.split('?')[0]);
      if (!fs.existsSync(f)) {
        r.statusCode = 404;
        return r.end();
      }
      r.setHeader('Content-Type', f.endsWith('.js') ? 'text/javascript' : 'text/html');
      r.end(fs.readFileSync(f));
    });
  await new Promise((r) => h.listen(0, r));
  t.done.push(
    () =>
      new Promise((r) => {
        h.close(r);
        h.closeAllConnections();
      })
  );
  const p = await t.browser({ tz: 'America/New_York', now: '2027-06-01T00:00:00Z' });
  await p.goto(`http://localhost:${h.address().port}/a.html`);
  await p.waitForTimeout(300);
  const see = async () => {
      const c = await p.content();
      return [txt(c, '#n'), txt(c, '#t'), all(c, 'i')];
    },
    want = [NOW, '2026-12-11', ['1 2026/12/11 09:30']];
  t.eq(await see(), want, '開いたとき');
  await p.click('#b');
  await p.waitForURL(/b\.html/);
  await p.waitForTimeout(300);
  t.eq([...(await see()).slice(0, 2), txt(await p.content(), 'b')], [NOW, '2026-12-11', null], '移った先');
  await p.click('#a');
  await p.waitForURL(/a\.html/);
  await p.waitForTimeout(300);
  t.eq(await see(), want, '戻ったとき');
});
T('B-03', 'Studio の書き出し', async (t) => {
  const d = bproj(t),
    s = await t.studio(),
    p = await t.browser(),
    out = t.root + '/exp';
  await s.register('p', d);
  await p.goto(s.base + '/export.html?project=p');
  await p.fill('[name=dir]', out);
  await press(p, p.getByRole('button', { name: 'Export', exact: true }));
  await p.getByText(/^\s*Exported \d+ files to/).waitFor();
  const o = await t.cli(d);
  for (const f of ['a.html', 'b.html', 'sub/c.html']) t.eq(read(`${out}/${f}`), read(`${o}/${f}`), f);
});
T('B-04', 'mock-data.json の条件', async (t) => {
  const mock = {
    n: [
      { id: '1', k: 1, _created_at: '2026-12-10T14:59:59.999Z' },
      { id: '2', k: 5 },
      { id: '3', k: 9, _created_at: '2026-12-10T15:00:00.000Z' },
      { id: '4', k: 9, _created_at: '2026-12-11T14:59:59.999Z' }
    ]
  };
  const d = t.proj({
      files: {
        'x.html': page(src('a', 'k:gt=1', 'n').replace('data-t-source="a"', 'data-t-source="n"'), '<i data-t-list="n">{n.id}</i>'),
        'y.html': page(src('n', '_created_at:gte=2026-12-11&_created_at:lte=2026-12-11'), '<i data-t-list="n">{n.id}</i>'),
        'z.html': page(src('n', '_sort=_created_at&_order=desc'), '<i data-t-list="n">{n.id}</i>'),
        'mock-data.json': JSON.stringify(mock)
      }
    }),
    o = await t.cli(d, { tz: 'America/New_York' });
  t.eq(
    ['x', 'y', 'z'].map((f) => all(read(`${o}/${f}.html`), 'i').join('')),
    ['234', '34', '4312'],
    '結果'
  );
});
T('B-05', '設定が無いとき', async (t) => {
  for (const [tz, want] of [
    ['UTC', ['2026-12-10', '2026/12/10 20:00']],
    ['Asia/Tokyo', ['2026-12-11', '2026/12/11 05:00']]
  ]) {
    const o = await t.cli(t.proj({ files: { 'x.html': page('', '<p id="t">{_sys.today}</p><p id="n">{_sys.now | date: \'yyyy/mm/dd HH:MM\'}</p>') }, settings: null }), {
        tz,
        now: '2026-12-10T20:00:00.000Z'
      }),
      h = read(o + '/x.html');
    t.eq([txt(h, '#t'), txt(h, '#n')], want, tz);
  }
});
```

## 17. 互換性

`BASE_REPO`（2.1 の土台の写し）と確かめる版を同じ条件で動かして比べる。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| K-01 | `created_at`・`updated_at` を使っているデータとフォーム | フォームで値を送って登録・更新し、`_sort=created_at` で並べる | 送った値がそのまま保存・表示され、並び方も今までどおり | S | 1・11 |
| K-02 | 土台の版でフォームの登録と更新をして作った `data.db` のあるプロジェクト | 確かめる版で開く | 前からのレコードは、`data.db` に保存されている文字が 1 文字も変わらず（印も同じ）、日時は空で表示。新しく登録したものだけに日時が付く | S | 4 |
| K-03 | 日付・日時・数値・空文字・null・無しの項目。記録の項目以外 | `=`・`:ne`・`:gt`〜`:lte`・`*`・`_sort` の条件を、`data-t-source`（SSR）と `data-t-if` で、両方の版で動かす | 結果が土台とすべて同じ。空の日付は `:lte` に一致したまま | S | 11・16.4-13 |
| K-04 | 土台の `examples/bracify-books`（前からあるプロジェクトの代わり）。サーバーは東京、設定なし | 全ページといくつかの検索の URL を、両方の版で開いて文字を比べる | 日付だけの値の時刻（`09:00` → `00:00`）を除いて同じ | S | 9・10 |
| K-05 | ローカルモードの、完全一致・`_sort=title`・`_limit`・空の条件と、`title` の無い項目があるときの `_sort=title` | 両方の版で開く | 同じ（最後の並びは崩れたまま。範囲外の問題 1） | S | 11・16.6-1 |
| K-06 | 取得元 `a` と `b`。`a` のレコードに `b` という項目がある | `data-t-scope="a"` の中で `{b.title}` を、両方の版の SSR とローカルモードで表示する | どれも `a` の中の値（取得元 `b` を隠す動きは変わらない。範囲外の問題 7） | S | 16.6-7 |

```js
const need = (t) => {
  if (!BASE) throw new Error('BASE_REPO に土台の写しを指定する（2.1）');
};
T('K-01', 'created_at は今までどおり', async (t) => {
  const s = await t.serve(
    t.proj({
      files: {
        'l.html': page(
          src('n', '_sort=created_at&_order=desc'),
          '<i data-t-list="n">{n.created_at}</i><form method="POST" action="/_sys/data/n.json"><input name="created_at"><input name="updated_at"></form>'
        )
      }
    })
  );
  await s.create('n', { id: '1', created_at: '2020-01-01', updated_at: 'x' });
  await s.create('n', { id: '2', created_at: '2021-01-01' });
  await s.update('n', { id: '1', created_at: '2022-01-01' });
  const { _created_at, _updated_at, ...r } = await s.row('n', 1);
  t.eq(r, { id: '1', created_at: '2022-01-01', updated_at: 'x' }, 'レコード');
  t.eq(await s.all('/l.html', 'i'), ['2022-01-01', '2021-01-01'], '並び');
});
const nl = () => page(src('n'), '<i data-t-list="n">{n.title}[{n._created_at | date: \'yyyy\'}]</i>');
T('K-02', '前の版の data.db', async (t) => {
  need(t);
  const d = t.proj({ files: { 'l.html': nl() }, data: { n: [{ id: 1, title: 'f' }] }, settings: null }),
    a = await t.serve(d, { repo: BASE });
  await a.create('n', { id: '2', title: 'x', _k: 'v' });
  await a.update('n', { id: '1', title: 'g' });
  const saved = () => rowsOf(d + '/_sys/data.db', 'n', true),
    b = [await saved(), await a.changed('n')];
  await a.stop();
  const s = await t.serve(d);
  t.eq(await s.all('/l.html', 'i'), ['g[]', 'x[]'], '表示');
  t.eq([await saved(), await s.changed('n')], b, 'レコードと印');
  await s.create('n', { id: '3', title: 'y' });
  t.eq(
    (await s.rows('n')).map((r) => r._created_at),
    [undefined, undefined, NOW],
    '新しいものだけ'
  );
});
T('K-03', 'ほかの項目の比較は変わらない', async (t) => {
  need(t);
  const V = ['2026-12-10', '2026-12-11', '2026-12-12', '', null, undefined, '2026-12-11T09:00', '2026-12-10T15:00:00.000Z', '2026', 5, '10', 'draft'],
    ops = [
      ':gte=2026-12-11',
      ':lte=2026-12-11',
      ':gt=2026-12-11',
      ':lt=2026-12-11',
      '=2026-12-11',
      ':ne=2026-12-11',
      ':lte=2026-12',
      ':gte=2026',
      ':lte=2026',
      ':lt=2026-12-11T09:00',
      ':gt=5',
      ':lte={_sys.today}'
    ];
  const d = () =>
    t.proj({
      files: {
        'c.html': page(
          [...ops.map((o) => 'v' + o), 'v=2026-12*', '_sort=v', '_sort=v&_order=desc', 'v:lte=2026-12-11&_sort=v'].map((q, i) => src('s' + i, q, 'n')).join(''),
          [...ops, 1, 2, 3, 4].map((o, i) => `<p class="s">${i}<i data-t-list="s${i}">,{s${i}.id}</i></p>`).join('')
        ),
        'i.html': page(src('n'), `<div class="s" data-t-list="n">{n.id}${ops.map((o, i) => `<i data-t-if="n.v${o}">,${i}</i>`).join('')}</div>`)
      },
      data: { n: V.map((v, i) => ({ id: String(i + 1), v })) }
    });
  const a = await t.serve(d(), { repo: BASE }),
    b = await t.serve(d());
  for (const p of ['c', 'i']) {
    const [x, y] = [await a.all(`/${p}.html`, '.s'), await b.all(`/${p}.html`, '.s')];
    if (p === 'c')
      t.eq(
        y.filter((_, i) => i !== 11),
        x.filter((_, i) => i !== 11),
        'data-t-source'
      );
    else
      t.eq(
        y.map((l) => l.replace(',11', '')),
        x.map((l) => l.replace(',11', '')),
        'data-t-if'
      );
    if (p === 'c') t.ok(y[1].split(',').includes('4'), '空の日付は :lte に一致したまま');
  }
});
T('K-04', 'examples/bracify-books', async (t) => {
  need(t);
  const urls = [
    'index.html',
    'about.html',
    'authors.html',
    'books.html',
    'books.html?q=The*&sort=title&order=desc',
    'books.html?status=read&_offset=3',
    'book.html?id=1',
    'book.html?id=4',
    'author.html?id=1',
    'book-new.html',
    'book-edit.html?id=2',
    'author-new.html',
    'author-edit.html?id=1',
    'login.html',
    'pipes.html'
  ];
  const run = async (repo) => {
    const d = path.join(t.root, repo === R ? 'new' : 'old');
    fs.cpSync(BASE + '/examples/bracify-books', d, { recursive: true, filter: (f) => !/data\.db|session\.key$/.test(f) });
    fs.rmSync(d + '/_sys/settings.json', { force: true });
    const s = await t.serve(d, { repo, tz: 'Asia/Tokyo' }),
      o = {};
    for (const u of urls) {
      const b = dom((await s.get('/' + u)).html);
      b.querySelectorAll('script,link[data-t-source],[name="data-t-ts"]').forEach((e) => e.remove());
      o[u] = b.documentElement.outerHTML.replace(/\s+/g, ' ');
    }
    return o;
  };
  const [x, y] = [await run(BASE), await run(R)];
  for (const u of urls) {
    const m = (h) => h.replace(/(\d{4}\/\d\d\/\d\d) (09|00):00/g, '$1 --:00').replace(/v1\.\d+\.[\w-]+/g, '');
    if (m(x[u]) !== m(y[u])) {
      const i = [...m(x[u])].findIndex((c, k) => c !== m(y[u])[k]);
      t.eq(m(y[u]).slice(Math.max(0, i - 60), i + 60), m(x[u]).slice(Math.max(0, i - 60), i + 60), u);
    }
  }
});
// 同じプロジェクトを、エンジンだけを土台の版にしてローカルモードで開く
const localBase = async (t, dir, pg) => {
  fs.copyFileSync(BASE + '/engine/lib/engine.cjs', dir + '/bracify.js');
  const o = await t.run([W + '/local.cjs', BASE, JSON.stringify({ dir, page: pg })]);
  return JSON.parse(/\n@@(.*)\n/.exec(o.out)[1]).html;
};
T('K-05', 'ローカルモードの今までの動き', async (t) => {
  need(t);
  const qs = ['title=b', '_sort=title', '_sort=title&_order=desc&_limit=2', 'title=', 'n=2'],
    want = ['2', '321', '12', '123', '12', 'b 3'];
  const lack = ['b', undefined, 'a', undefined, 'c', undefined, 'a'].map((title, i) => ({ id: String(i + 1), title }));
  const x = page(
    qs.map((q, i) => src('s' + i, q, 'n')).join('') + src('s5', '_limit=1&_offset=1', 'n') + src('m', '_sort=title', 'lack'),
    qs.map((q, i) => `<p><i data-t-list="s${i}">{s${i}.id}</i></p>`).join('') + '<p>{s5.title} {s5._total}</p><b data-t-list="m">{m.id}</b>'
  );
  const d = t.proj({
    files: { 'x.html': x },
    data: {
      n: [
        { id: '1', title: 'c', n: 2 },
        { id: '2', title: 'b', n: '2' },
        { id: '3', title: 'a', n: 3 }
      ],
      lack
    }
  });
  const now = (await t.local(d, 'x.html')).html,
    old = await localBase(t, d, 'x.html');
  t.eq(all(now, 'p'), want, '確かめる版');
  t.eq(all(old, 'p'), want, '土台');
  t.eq(all(old, 'b').length, 7, 'title の無い項目がある並びの件数');
  t.eq(all(now, 'b'), all(old, 'b'), 'title の無い項目がある並び');
});
T('K-06', '取得元と同じ名前の項目', async (t) => {
  need(t);
  const files = { 'x.html': page(src('a', 'id=1&_limit=1') + src('b', 'id=1&_limit=1'), '<p>{b.title}</p><form data-t-scope="a"><b>{b.title}</b></form>') },
    data = { a: [{ id: '1', b: { title: '項目' } }], b: [{ id: '1', title: '取得元' }] };
  const d = t.proj({ files, data }),
    see = (h) => [txt(h, 'p'), txt(h, 'b')],
    want = ['取得元', '項目'];
  for (const repo of [BASE, R]) t.eq(see((await (await t.serve(t.proj({ files, data }), { repo })).get('/x.html')).html), want, 'SSR ' + (repo === R ? '確かめる版' : '土台'));
  t.eq(see((await t.local(d, 'x.html')).html), want, 'ローカル 確かめる版');
  t.eq(see(await localBase(t, d, 'x.html')), want, 'ローカル 土台');
});
```

## 18. docs の例をそのまま写して動くこと

例は、スクリプトが `docs/ja` と `docs/en` の HTML をファイルから取り出し、**文字を変えずに**ページに置く（`docsHtml`）。どの項目も両方の言語で行う。

| ID | 前提 | 手順（要点） | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|---|
| D-01 | `data-api.md` の「新しい順のお知らせ」。日時の無い 1 件と、日時のある 11 件 | SSR とローカルモードで開く | 新しい順に 10 件、`2026/12/11 見出し` の形 | S | 11・15・16.1 |
| D-02 | `data-api.md` の「今日以降のイベント」 | 日付が昨日・今日・明日・空・無しのイベントで開く。`system-variables.md` の例のページも開く | 今日・明日だけが日付の順に出る。`2026年12月11日 の予定`（en は docs の書式のとおり）。`2026-12-24` の文は 12/11 には出ず、時計を 12/24 にすると出る | S | 8・11 |
| D-03 | `data-api.md` の「公開日が来た記事だけ」（一覧と記事のページ） | 公開日が 空・null・無し・過去・今日・未来 の記事で、UTC のサーバーの時計を東京の 0 時直後（UTC では前日）にして開く。未来の記事の URL を直接開く | 一覧は今日・過去の順の 2 件。未来・空の記事は記事のページでも出ず、**ページのソースにも無い**。docs の「公開されていません」の文が出る。ローカルモードでも同じ | S | 11・16.4-13 |
| D-04 | `data-api.md` の「公開日時」の 2 つの例 | 今（東京 09:30）、09:31、今日 23:59、明日 00:00、空、無しの `datetime-local` の値で開く | 1 つ目は 09:30 まで。2 つ目は今日 23:59 まで。空と無しは出ない | S | 11・16.4-13 |
| D-05 | `attributes.md` の `data-t-if` の例 | 公開日が 空・null・無し・過去・今日・未来 の記事で開く（SSR とローカルモード） | 過去と今日だけに「公開中」が出る | S | 11・16.4-13 |
| D-06 | `data-api.md` の「作成日時・更新日時で絞り込む」の表 | 表の「記述例」を取り出して、10 節のデータに使う | 5 行の結果が、順に `abcez`、`ab`、`cez`、`abcemp`、`almpxy` | S | 11 |
| D-07 | `pipes.md` の `date` の表 | 表の「例」（`値 → 表示`）を取り出して表示する | 5 行とも、書いてあるとおり | S | 10 |
| D-08 | `security.md`・`data-api.md` の「ページのソース」 | `_fields` なし・`_fields=title,body` ・`_fields=title,_created_at` のページのソースを見る | なしのときは 2 項目がソースに入る。書いたものだけに絞られる | S | 14 |
| D-09 | リポジトリ | docs の ja と en を読み比べる（`git diff $BASE_SHA -- docs CHANGELOG.md examples/README.md`）。CHANGELOG を読む | 仕様 16.1 の表のすべての場所に ja・en の同じ内容がある。16.5 の制限がすべて書かれている。CHANGELOG に、`date` パイプと項目名の互換性のない変更、直し方、機能、`_sys` の修正、同じ内容の更新が ja・en である。`settings.md` に行があり、環境変数は増えていない。手順がすべて HTML と Studio だけで終わる | 目 | 15・16.1・16.2・16.5 |

```js
const LANGS = ['ja', 'en'],
  place = (h) => page((h.match(/<link[^>]*>/g) || []).join('\n'), h.replace(/<link[^>]*>/g, ''));
const pair = async (t, d, p, o = {}) => {
  const s = await t.serve(d, o),
    q = o.query || '';
  return [
    ['SSR', (await s.get(`/${p}${q ? '?' + q : ''}`)).html],
    ['ローカル', (await t.local(d, p, { ...o, query: q })).html]
  ];
};

T('D-01', '新しい順のお知らせ', async (t) => {
  const news = [
    { id: '0', title: '日時なし' },
    ...Array.from({ length: 11 }, (_, i) => ({ id: String(i + 1), title: 'n' + (i + 1), _created_at: `2026-12-${String(i + 1).padStart(2, '0')}T00:30:00.000Z` }))
  ];
  for (const l of LANGS)
    for (const [m, h] of await pair(t, t.proj({ files: { 'x.html': place(docsHtml(l + '/data-api.md', '_sort=_created_at&_order=desc&_limit=10')) }, data: { news } }), 'x.html'))
      t.eq(
        all(h, 'li'),
        Array.from({ length: 10 }, (_, i) => `2026/12/${String(11 - i).padStart(2, '0')} n${11 - i}`),
        `${l} ${m}`
      );
});
T('D-02', '今日以降のイベント', async (t) => {
  const events = [{ id: '1', date: '2026-12-12' }, { id: '2', date: '2026-12-10' }, { id: '3', date: '2026-12-11' }, { id: '4', date: '' }, { id: '5' }],
    add = '<i data-t-list="events">{events.id}</i>';
  for (const l of LANGS) {
    const sv = docsHtml(l + '/system-variables.md', '_sys.today:gte=2026-12-24');
    const d = t.proj({ files: { 'x.html': place(docsHtml(l + '/data-api.md', 'events.json?date:gte={_sys.today}') + add), 'y.html': place(sv + add) }, data: { events } });
    for (const p of ['x.html', 'y.html']) for (const [m, h] of await pair(t, d, p)) t.eq(all(h, 'i'), ['3', '1'], `${l} ${p} ${m}`);
    const fmt = /date: '([^']+)'/.exec(sv)[1].replace('yyyy', '2026').replace('mm', '12').replace('dd', '11');
    const s = await t.serve(d),
      a = await s.all('/y.html', 'p');
    t.ok(a.length === 1 && a[0].includes(fmt), `${l}: ${JSON.stringify(a)}`);
    s.now('2026-12-23T15:00:00.000Z');
    t.eq((await s.all('/y.html', 'p')).length, 2, l + ': 12/24 になると出る');
  }
});
const PUB = [
  { id: '1', publish_on: '' },
  { id: '2', publish_on: null },
  { id: '3' },
  { id: '4', publish_on: '2026-01-01' },
  { id: '5', publish_on: '2026-12-11' },
  { id: '6', publish_on: '2026-12-12' }
].map((r) => ({ ...r, title: 'SECRET' + r.id }));
T('D-03', '公開日が来た記事だけ', async (t) => {
  const now = '2026-12-10T15:00:01.000Z';
  for (const l of LANGS) {
    const b = docsHtml(l + '/data-api.md', 'publish_on:gte=1900-01-01&publish_on:lte={_sys.today}&_sort'),
      [li, one] = b.match(/<link[^>]*>/g),
      msg = /<p data-t-if="!article\.id">[^<]*<\/p>/.exec(read(`${R}/docs/${l}/data-api.md`))[0];
    const d = t.proj({
      files: { 'l.html': page(li, '<i data-t-list="articles">{articles.id}</i>'), 'article.html': page(one, '<h1>{article.title}</h1>' + msg) },
      data: { articles: PUB }
    });
    for (const [m, h] of await pair(t, d, 'l.html', { now })) {
      t.eq(all(h, 'i'), ['5', '4'], `${l} ${m} 一覧`);
      if (m === 'SSR') t.ok(!/SECRET[1236]/.test(h), l + ' 一覧のソース');
    }
    for (const id of ['1', '2', '3', '4', '5', '6'])
      for (const [m, h] of await pair(t, d, 'article.html', { now, query: 'id=' + id })) {
        const open = id === '4' || id === '5';
        t.eq([txt(h, 'h1'), all(h, 'p').length], [open ? 'SECRET' + id : '', open ? 0 : 1], `${l} ${m} 記事 ${id}`);
        if (!open) t.ok(!h.includes('SECRET'), `${l} ${m} 記事 ${id} のソース`);
      }
  }
});
T('D-04', '公開日時が来た記事だけ', async (t) => {
  const articles = ['2026-12-11T09:30', '2026-12-11T09:31', '2026-12-11T23:59', '2026-12-12T00:00', '', undefined, '2026-12-01T10:00'].map((v, i) => ({
    id: String(i + 1),
    publish_at: v
  }));
  for (const l of LANGS) {
    const k = docsHtml(l + '/data-api.md', 'publish_at:gte=1900-01-01').match(/<link[^>]*>/g);
    t.eq(k.length, 2, l + ': 例の数');
    for (const [i, want] of [
      [0, ['1', '7']],
      [1, ['1', '2', '3', '7']]
    ])
      for (const [m, h] of await pair(t, t.proj({ files: { 'x.html': page(k[i], '<i data-t-list="articles">{articles.id}</i>') }, data: { articles } }), 'x.html'))
        t.eq(all(h, 'i').sort(), want, `${l} ${m} 例 ${i + 1}`);
  }
});
T('D-05', 'data-t-if の公開中', async (t) => {
  for (const l of LANGS) {
    const sp = /<span data-t-if="article\.publish_on article\.publish_on:lte=\{_sys\.today\}">[^<]*<\/span>/.exec(read(`${R}/docs/${l}/attributes.md`))[0];
    for (const [m, h] of await pair(
      t,
      t.proj({ files: { 'x.html': page(src('article', '', 'articles'), `<p data-t-list="article">{article.id}${sp}</p>`) }, data: { articles: PUB } }),
      'x.html'
    ))
      t.eq(
        [...dom(h).querySelectorAll('p')].filter((p) => p.querySelector('span')).map((p) => p.textContent[0]),
        ['4', '5'],
        `${l} ${m}`
      );
  }
});
T('D-06', '日付の条件の表', async (t) => {
  const want = ['abcez', 'ab', 'cez', 'abcemp', 'almpxy'];
  for (const l of LANGS) {
    const c = [...read(`${R}/docs/${l}/data-api.md`).matchAll(/^\| `\?(_created_at:[^`]+)` \|/gm)].map((m) => m[1]);
    t.eq(c.length, 5, l + ': 行の数');
    const d = t.proj({
      files: { 'x.html': page(c.map((q, i) => src('s' + i, q, 'r')).join(''), c.map((q, i) => `<p><i data-t-list="s${i}">{s${i}.id}</i></p>`).join('')) },
      data: { r: Object.entries(DAYS).map(([id, v]) => ({ id, _created_at: v })) }
    });
    for (const [m, h] of await pair(t, d, 'x.html'))
      t.eq(
        all(h, 'p').map((x) => [...x].sort().join('')),
        want,
        `${l} ${m}`
      );
  }
});
T('D-07', 'date パイプの表', async (t) => {
  for (const l of LANGS) {
    const c = [...read(`${R}/docs/${l}/pipes.md`).matchAll(/^\|.*\| `([^`]+)` → `([^`]+)` \|$/gm)].map((m) => [/^\d{12,}$/.test(m[1]) ? Number(m[1]) : m[1], m[2]]);
    t.eq(c.length, 5, l + ': 行の数');
    for (const [m, h] of await pair(
      t,
      t.proj({ files: { 'x.html': page(src('v'), '<i data-t-list="v">{v.x | date: \'yyyy/mm/dd HH:MM\'}</i>') }, data: { v: c.map(([x], i) => ({ id: String(100 + i), x })) } }),
      'x.html',
      { tz: 'America/New_York' }
    ))
      t.eq(
        all(h, 'i'),
        c.map((x) => x[1]),
        `${l} ${m}`
      );
  }
});
T('D-08', 'ページのソースと _fields', async (t) => {
  const s = await t.serve(
      t.proj({
        files: { 'a.html': page(src('n'), ''), 'b.html': page(src('n', '_fields=title,body'), ''), 'c.html': page(src('n', '_fields=title,_created_at'), '') },
        data: { n: [{ id: '1', title: 't', body: 'b', _created_at: NOW, _updated_at: NOW }] }
      })
    ),
    k = async (u) => Object.keys(state((await s.get(u)).html).data.n[0]).sort();
  t.eq(
    [await k('/a.html'), await k('/b.html'), await k('/c.html')],
    [
      ['_created_at', '_updated_at', 'body', 'id', 'title'],
      ['body', 'id', 'title'],
      ['_created_at', 'id', 'title']
    ],
    '項目'
  );
});
```

## 19. 自動テスト

ほかの項目が終わり、スクリプトのサーバーが止まってから行う。

| ID | 手順 | 期待結果 | 確認方法 | 節 |
|---|---|---|---|---|
| A-01 | `cd $R && npm test`、続けて `cd $R/engine && node --test tests/*.test.js`（`npm test` が `engine/tests` 直下の `*.test.js` を拾わない環境があるため、別に動かす） | どちらも失敗 0。飛ばしたテストは土台と同じ 1 件だけ。テストの数が土台（2719 件）以上 | 自 | 16.4-23 |
| A-02 | `git -C $R diff --stat $BASE_SHA -- engine/tests examples/tests` と、書き換えのある既存のテストの差分を読む | 既存のテストの書き換えは、仕様で決めた変更（`date` パイプの値、設定の一覧に `timeZone` が増えること、保存されるレコードに 2 項目が増えること、書き出しの警告の種類）だけ。確認を緩めたり、消したり、飛ばしたりしていない | 目 | 16.4-23 |
| A-03 | `cd $R && cmp engine/lib/engine.cjs examples/bracify-books/bracify.js && node --test examples/tests/docs_links.test.js` | 差が無く、docs のリンクの失敗 0 | 自 | 16.3・16.4-23 |
| A-04 | `git -C $R status --short` | A-01 の前と同じ（テストが作ったファイルが残らない） | 自 | 16.4-23 |
| A-05 | `node -e "const e=require('$R/engine/lib/engine.cjs');console.log(e.RECORD_META,e.DATE_META,typeof e.isRecordMeta,typeof e.stripRecordMeta,typeof e.sameContent,typeof e.stampCreate,typeof e.stampUpdate)"` | `[ '_created_at', '_updated_at' ]` が 2 つと、`function` が 5 つ（#113 と #56 のための拡張点） | S | 1・2・13 |

## 20. 対応表

### 20.1 仕様の節

| 節 | 内容 | テスト ID |
|---|---|---|
| 0 | 結論の一覧 | 下の各節 |
| 1 | 項目名、`_` の見分け、1 件の配列の展開、一覧を 1 か所に置く | N-04, F-03, L-06, K-01, A-05 |
| 2 | 登録・更新・無い `id`・配列の `POST`・添付、1 回の書き込みで同じ時刻 | N-01〜N-09, R-01, R-02 |
| 2 | 内容の変わらない更新は保存しない、変更として扱うもの | S-01〜S-06, N-06, C-08 |
| 2 | 送られた値を捨てる（形・深さ・空になったオブジェクト・`__proto__`・`data-t-fields`・URL） | F-01〜F-06, F-09, F-11, N-02 |
| 2 | 検証とスキーマ、フォームの欄、入力エラーの復元、確認画面の入力 | F-06, F-07, F-08, F-10 |
| 2 | `DELETE`・Studio のサーバーの開始と停止では付けない | C-03, U-06 |
| 3 | 書式、同じミリ秒の順、更新しても順が変わらない | N-01, N-08, O-04 |
| 4 | 既存のレコード、並び替え、手で書いた日時 | O-01〜O-04, Y-01, Y-03, K-02 |
| 5 | 同期（ファイルに入れる、取り込みで付けない、食い違いにしない、件数） | Y-01〜Y-05, S-01, S-02, U-03 |
| 6 | 1 件だけのデータ | Y-06, Y-07, S-01 |
| 7 | Studio の一覧・項目一覧・フォーム・雛形・受信一覧・`records.json` | U-01〜U-04, C-04 |
| 7 | `received_at`・メール・Webhook・件数の上限・フィード・外部 DB | R-01〜R-05, C-08 |
| 8 | `now`・`today` の値、使える場所、1 回の描画で同じ値 | T-01〜T-03 |
| 8 | 偽れないこと（表のすべての経路と URL） | G-01〜G-06 |
| 8 | ブラウザへの受け渡し、ETag、SPA 遷移、日付をまたいだとき | T-04, T-05, P-04, L-04, G-06 |
| 9 | 検証、既定値、画面、一覧に無い値、環境変数を作らない | Z-01〜Z-03, Z-08, P-03 |
| 9 | 登録と公開での保存、書かない場合、公開の記録 | Z-04〜Z-07, Z-09, Z-10 |
| 9 | OS のタイムゾーンが読めないときの `UTC` | Z-11 |
| 9 | CLI、ローカルモード、ブラウザが知らない名前 | B-05, L-02〜L-05 |
| 10 | `date` パイプの表、判定の順、夏時間 | P-01〜P-04, D-07, K-04 |
| 追加の決定 | 100 文字を超える値、長い空白を含む値 | P-05, P-06 |
| 11 | 日・月・年・日時の読み替え、重なった条件は狭い方、下限、`=`・`:ne`、空の条件 | C-01, C-02, C-05, D-06 |
| 11 | 全経路（SSR・ローカル・`data-t-if`・`DELETE`・Studio・静的ビルド・外部 DB） | C-01〜C-04, C-08, B-04 |
| 11 | 夏時間、0 時の無い日、2 回ある日、日付ごと無い日 | C-06, C-07 |
| 11 | ほかの項目は変えない、公開日の安全な例 | K-03, D-02〜D-05 |
| 11 | ローカルモードの演算子、`id` の規則 | L-01, L-06, K-05 |
| 12 | 書き出した時刻で固定、状態に `sys` を入れない、警告、`mock-data.json` | B-01〜B-04, U-05 |
| 13 | #113・#56 のための拡張点 | A-05 |
| 14 | 偽装、変形した名前、`_sys`、時刻の公開範囲、`DELETE`、`ensureTimeZone` の範囲 | F-01〜F-06, G-01〜G-04, D-08, C-03, Z-04, Z-07 |
| 15 | 利用者の手順と concept の確認 | D-01, D-02, Z-01, D-09 |
| 16.1・16.2 | docs（ja・en）と CHANGELOG | D-01〜D-09 |
| 16.3 | エンジンの写し | A-03 |
| 16.6 | 範囲外の動きは変わらない（1 の JS の並び、2 の `_xxx`、3 の配列、7 の取得元を隠す動き、8 の空の条件） | K-05, L-06, N-07, K-06, C-05 |
| 17 | 決定 1〜4 | K-03, L-01, Z-05, S-01 |

### 20.2 受け入れ条件（仕様 16.4）

| # | テスト ID | # | テスト ID | # | テスト ID |
|---|---|---|---|---|---|
| 1 | N-01, N-05, N-09 | 9 | Y-06 | 17 | G-01〜G-05 |
| 2 | F-01〜F-06, F-09, F-11 | 10 | O-01〜O-03 | 18 | T-04, T-05 |
| 3 | N-02 | 11 | N-04 | 19 | Z-01〜Z-03 |
| 4 | N-03 | 12 | C-01〜C-04, C-06 | 20 | Z-04〜Z-07, Z-09, Z-10 |
| 5 | S-01〜S-03, S-05, S-06 | 13 | K-03, D-03〜D-05 | 21 | B-01〜B-03, U-05 |
| 6 | N-09, R-01, R-02 | 14 | L-01 | 22 | U-01〜U-04, R-02 |
| 7 | F-07 | 15 | P-01, P-02 | 23 | A-01〜A-04 |
| 8 | Y-01, Y-02, U-03 | 16 | T-01, T-02 | | |

### 20.3 制限（仕様 16.5。書いてあるとおりの動きであること）

| 制限 | テスト ID |
|---|---|
| ファイルに直接書いたレコードには日時が付かず、直しても `_updated_at` は変わらない | Y-01 |
| 記録の項目以外では、UTC の日時と日付だけの条件の境目がずれる | K-03（土台と同じ文字の比較） |
| 記録の項目以外では、空の日付が `:lt`・`:lte` に一致する | K-03 |
| `_created_at` の `=`・`:ne`・`*` は文字の一致 | C-05 |
| URL に時差を書くときは `%2B` | C-01 |
| 開いたままのページの `today` は変わらない。静的な書き出しは固定 | T-04, B-02 |
| フォルダを選ばないローカルモードはブラウザのタイムゾーン | L-03 |
| データで決まる部品の中だけの `{_sys.today}` は、書き出し前の一覧に出ない（`deployment.md`） | U-05 |

### 20.4 ここで確かめないこと

| 仕様 | 理由 |
|---|---|
| 7 節の、列を持つ外部 DB（MySQL など） | 同梱のドライバーが無い。`database.md` の記述を D-09 で確かめる |
| `pipes.md` の、時差が途中にある書き方と 1 桁の時差（`+9`） | 「環境によって表示が変わることがある」と書いてあり、決まった期待値が無い。最後の時差（`Z`・`UTC`・`GMT`・`+09:00`・`+0900`）は P-01 で確かめる |
| 実際のサーバーへの SSH での公開 | 公開の処理を差し替えて、記録と送る前の設定ファイルを確かめる（Z-05・Z-06） |

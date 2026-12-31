# テスト仕様書: Studio の公式テンプレート（#111）

## 1. 目的と対象

「新しく作る」の 3 つのテンプレートと「次にすること」が `docs/ja/` のとおりに動き、白紙からの作成と、ほかの機能が変わらないことを確かめる。

- 期待結果のもと: `docs/ja/` の `studio.md`（「新しく作る」・「テンプレート」・「作成の仕組み」・「表示言語」）、`studio-terms.md`・`auth.md`・`files.md`・`notify.md`・`data-api.md`・`deployment.md`。動きが違うときは、期待結果を直さずに報告する。
- 確認方法: **自** = 自動テスト、**画** = Chromium + Playwright、**E** = 実際の Electron（`xvfb-run`）、**H** = curl とファイル、**目** = 見て・読んで確かめる。
- 自動テストで分かることは手で繰り返さない。手で見るのは、見た目と、通しの操作。
- 既知の制限: ローカルモード（`file://`）では、`<title>` の `{…}` が埋まらない（エンジンの以前からの制限）。ログインを断る理由は、日本語のサイトでも英語で出る（以前から）。どちらも不合格にしない。

## 2. 前提と動かし方

Node.js 22.12 以上、`npm install` 済み、`require('playwright')` で Chromium が使えること、`xvfb-run`。コマンドは bash。

```bash
W=$(mktemp -d) && [ -n "$W" ] || exit 1                  # 一時フォルダ
export W R=/path/to/Bracify                              # 確かめる版
git -C $R status --short > $W/before
awk '/^```js t111.cjs$/{f=1;next} /^```$/{f=0} f' $R/docs/test-specs/issue-111.md > $W/t111.cjs
node $W/t111.cjs studio > $W/studio.log 2>&1 &                          # Studio（作る場所の欄には、表示された SITES を入れる）
node $W/t111.cjs site news ja --dev > $W/news.log 2>&1 &                # プレビューと同じサイト（company・news・register、ja・en）
node $W/t111.cjs site news ja pass=himitsu-111 > $W/prod.log 2>&1 &     # 本番モード。pass= が無ければ、パスワードなし
timeout 60 node $W/t111.cjs shots news ja                               # 全ページの画像と確認。最後に long を付けると長い文
timeout 60 node $W/t111.cjs electron news ja                            # 実際の Studio で通しの操作
```

それぞれ自分の一時フォルダと空いているポートを使うので、同時に動かせる。開く場所は、出力の `URL`・`DIR`。`HOME` も一時フォルダにするので、本物の `~/.bracify` には書かない。終わったら `kill $(jobs -p); wait; rm -rf "${W:?}"`。`studio` はブラウザで開くので、「ファイルを表示」が無く、「作る場所を選ぶ」は場所の欄と「作る」になる（この 2 つは `electron` の画像 `1-new`・`2-created` で見る）。サイトの項目は、書いていなければ 1 項目ごとに新しいサイトで始める。

```js t111.cjs
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const R = process.env.R, [mode, id, lang = 'ja', ...opt] = process.argv.slice(2);
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.W, `${mode}-`))), home = path.join(T, 'home'), sites = path.join(T, 'sites');
for (const d of [home, sites]) fs.mkdirSync(d);
Object.assign(process.env, { HOME: home, USERPROFILE: home, BRACIFY_STUDIO_HOME: home, TMPDIR: T });     // 本物の ~/.bracify に触れない
const h = require(R + '/examples/tests/helpers.cjs'), i18n = require(R + '/engine/server/studio-i18n/index.cjs'), ends = [];
const end = async (code) => { for (const f of ends.splice(0).reverse()) await f(); process.exit(code); };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => end(0));
const make = () => {                                                       // Studio が作るものと同じサイト
    i18n.choose(lang);
    const dir = path.join(sites, id), files = new (require(R + '/engine/server/studio-templates.cjs'))(R + '/templates', console.log).files(id);
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
    for (const f of [...files, { rel: 'bracify.js', content: fs.readFileSync(h.ENGINE_LIB) }]) put(f.rel, f.content);
    const pass = (opt.find(o => o.startsWith('pass=')) || '').slice(5);
    put('_sys/settings.json', JSON.stringify({ version: 1, timeZone: 'Asia/Tokyo', ...(pass && { adminPasswordHash: require(R + '/engine/server/auth.cjs').hashPassword(pass) }) }));
    if (id === 'company' && mode === 'shots') put('_sys/data/contacts.json', JSON.stringify([{ id: '1', name: '山田 花子', email: 'hanako@example.com', message: '1 行目\n2 行目', received_at: '2026-04-01T03:00:00.000Z' }]));
    if (opt.includes('long')) for (const f of fs.readdirSync(dir + '/_sys/data')) put('_sys/data/' + f, fs.readFileSync(`${dir}/_sys/data/${f}`, 'utf8').replace(/("(?:name|title|catch|about|price|address|place|category|message|body)": ?"(?:[^"\\]|\\.)*)"/g, `$1 ${'長い文LONGWORD'.repeat(9)}"`));
    return dir;
};
const studio = async () => {                                               // id: テンプレートのフォルダ（空なら R のもの）
    const H = require(R + '/engine/tests/helpers/studio.cjs');
    const s = await H.startStudioServer({ desktop: false, dataDir: home + '/.bracify/studio', templatesDir: id || H.TEMPLATES_SRC, log: (l) => fs.appendFileSync(T + '/log', l + '\n') });
    ends.push(() => s.server.stop());
    console.log(`URL ${s.base}\nSITES ${sites}\nLOG ${T}/log`);
};
const site = async () => {                                                 // --dev が無ければ本番モード
    const dir = make(), s = await h.startServer(dir, opt.includes('--dev') ? ['--dev'] : []);
    ends.push(() => s.stop());
    console.log(`URL ${s.base}\nDIR ${dir}`);
};
const shots = async () => {
    const dir = make(), s = await h.startServer(dir), b = await require('playwright').chromium.launch();
    ends.push(() => s.stop(), () => b.close());
    let bad = 0, n = 0; const ng = (...a) => { bad++; console.log('NG', ...a); };
    const pages = fs.readdirSync(dir).filter(f => f.endsWith('.html')).concat(fs.existsSync(dir + '/edit.html') ? ['edit.html?id=1'] : []);
    const open = async (how, width, page) => {
        const c = await b.newContext({ viewport: { width, height: 800 }, javaScriptEnabled: how !== 'nojs' }), p = await c.newPage(), what = `${page} ${how} ${width}`;
        p.on('pageerror', e => ng(what, e.message));
        p.on('request', q => { if (!/^(data|blob):/.test(q.url()) && !q.url().startsWith(s.base)) ng(what, '外部へ', q.url()); });
        await p.goto(s.base + '/' + page, { waitUntil: 'load' }); await p.waitForTimeout(300);
        const r = { text: (await p.innerText('body')).replace(/\s+/g, ' ').trim(), title: await p.title(), over: await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), broken: await p.evaluate(() => [...document.images].filter(i => !i.naturalWidth).length) };
        if (r.over > 0) ng(what, `横に ${r.over}px はみ出す`);
        if (r.broken) ng(what, '出ない画像');
        if (/[{}]/.test(r.text + r.title) || !r.text) ng(what, '埋まらない', r.title, r.text);
        await p.screenshot({ path: `${T}/${page.replace(/\W+/g, '-')}-${how}-${width}.png`, fullPage: true }); await c.close(); n++;
        return r.text;
    };
    for (const page of pages) {
        const [js, , nojs] = await Promise.all([open('js', 1280, page), open('js', 375, page), open('nojs', 1280, page)]);
        if (js !== nojs) ng(page, 'SSR と CSR が違う', js, nojs);
    }
    console.log(`${bad ? 'NG' : 'OK'} ${n} 画面、画像: ${T}`); await end(bad ? 1 : 0);
};
const electron = async () => {                                             // 実際の Studio で、選ぶ → 作る → プレビュー → パスワード
    const out = T + '/out', name = 'サイト 1', gui = i18n.choose(lang) || i18n.t;
    fs.writeFileSync(out, ''); fs.writeFileSync(T + '/run.cjs', `exports.shown = async ({ window, js, go, press, sleep, say, state }) => {
        const text = () => js('document.body.innerText'), shot = async (f) => { await sleep(300); require('fs').writeFileSync(${JSON.stringify(T)} + '/' + f + '.png', (await window.webContents.capturePage()).toPNG()); };
        const L = ${JSON.stringify(Object.fromEntries(['projects.new', 'new.choosePlace', 'common.startPreview', 'project.openAdmin', 'common.settings', 'common.save'].map(k => [k, gui(k)])))};
        await press(L['projects.new']);
        await js("document.querySelector('[name=name]').value = ${name}; document.querySelector('[name=template][value=${id}]').click(); 1".replace(${JSON.stringify(name)}, ${JSON.stringify(JSON.stringify(name))})); await shot('1-new');
        await press(L['new.choosePlace']); say({ cancelled: await js("document.querySelector('[name=name]').value + ' ' + document.querySelector('[name=template]:checked').value") });
        state.pick = ${JSON.stringify(sites)}; await press(L['new.choosePlace']); say({ created: await text() }); await shot('2-created');
        await press(L['common.startPreview']); await shot('3-preview');
        await js("(a => a && a.click())([...document.querySelectorAll('a')].find(e => e.textContent.trim() === " + JSON.stringify(L['project.openAdmin']) + ")); 1"); await sleep(500);
        await press(L['common.settings']); await js("document.querySelector('[name=adminPassword]').value = 'himitsu-111'; 1");
        await go("document.querySelector('[name=adminPassword]').form.requestSubmit()"); await shot('4-settings'); say({ saved: window.webContents.getURL() }); window.close(); };`);
    const env = { ...process.env, BRACIFY_TEST_RUN: T + '/run.cjs', BRACIFY_TEST_OUT: out, BRACIFY_TEST_LANG: lang }; delete env.ELECTRON_RUN_AS_NODE;
    const args = ['-a', require(R + '/node_modules/electron'), '-r', R + '/engine/tests/helpers/electron_hook.cjs', process.env.APP || R + '/gui', `--user-data-dir=${T}/ud`, '--no-sandbox', '--disable-gpu'];
    const c = spawn('xvfb-run', args, { env, stdio: 'ignore', detached: true }), gone = new Promise(r => c.on('exit', r));
    const kill = () => { try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* ended */ } }; ends.push(kill); setTimeout(kill, 50000).unref();
    await gone; console.log(fs.readFileSync(out, 'utf8') + `DIR ${sites}/${name}\n画像: ${T}`); await end(0);
};
({ studio, site, shots, electron })[mode]().catch(async e => { console.log('NG', e); await end(1); });
```

## 3. 確かめること

「自」の `ST` は `engine/tests/studio/studio_templates.test.js`、`TP` は `examples/tests/templates.test.js`、`TX` は `engine/tests/studio/studio_texts.test.js`。`cd $R && node --test ファイル` で動かし、書いた名前（先頭だけ）のテストが成功していること。

### A. 新しく作る

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| A-01 | `ST: the screen: a blank page first` | 「白紙」が先頭で選ばれていて、続けて 3 種（説明は A-08 で見る）。取り消し・名前の誤りで戻ったとき、名前と選択が残る | 自 |
| A-02 | `ST: create: a blank project is as before` | 白紙は `index.html`・`bracify.js`（と設定）だけ。「次にすること」は出ない | 自 |
| A-03 | `ST: create: a template that is not in the list` | 一覧に無い値は、場所も聞かず、何も作らず、理由を出して戻る | 自 |
| A-04 | `ST: create: what is there already` | 同じ名前のフォルダがあれば作らない。中身は変わらない | 自 |
| A-05 | `ST: create: after a failure partway` | 途中の失敗では、ファイルもフォルダも一覧の行も残らない。消せないものが残れば、場所を知らせる | 自 |
| A-06 | `ST: no templates, and broken ones` | フォルダが無い・空・壊れているとき、使えるものと白紙だけで作れる | 自 |
| A-07 | `electron` を 3 種 × `ja`・`en` で動かし、画像 `1-new`・`2-created` を見る | `cancelled` に名前と選んだ id が残る。`created` に「プロジェクトを作りました」と「次にすること」。`DIR` に、その言語のページと見本のデータがある | E・目 |
| A-08 | Studio の「Language / 言語」で切り替え、`new.html` を 1280・375px で見る。Tab と矢印のキーだけで選ぶ | 日英とも文が切れず、横にはみ出さない。選んだものと、キーの位置が分かる | 画・目 |
| A-09 | `node $W/t111.cjs studio $W/none` の `new.html` を日本語の表示で開き、白紙で作る | 「テンプレートが見つかりません…白紙からは作れます。」が出て、作れる | 画 |
| A-10 | 日本語でテンプレートから作ったあと、表示言語を English にする | 作ったサイトは日本語のまま。次に作るサイトは英語 | 画 |

### B. 次にすること

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| B-01 | `ST: what to do next: until the project` | テンプレートから作ると出る。公開か書き出しをすると消える。フォルダが見つからないときは出ない | 自 |
| B-02 | `ST: what to do next: until the project`・`ST: what to do next: the administrator page` | 「管理者用のページを開く」は、プレビュー中で `admin.html` があるときだけ。押すとログインなしで開く。register には出ない | 自 |
| B-03 | A-07 の `external` と、画像 `3-preview` を見る | company・news では、いつものブラウザで `…/admin.html` が開く（`external` の行）。register では行が無い | E・目 |
| B-04 | Studio で news を作り、「静的サイトとして書き出す」で空のフォルダに書き出してから、プロジェクトの画面へ戻る | 「次にすること」が消えている。ほかの表示は同じ | 画 |
| B-05 | company で「次にすること」の 1〜3 を、画面の文だけを見て行う | 言われたボタンと画面がその名前であり、サイトの名前の変更がプレビューに出て、パスワードを保存できる | 画・目 |

### C. 表示と操作

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| C-01 | `TP: 〈テンプレート〉 (〈言語〉): every page is the same`（6 つ） | どのページも、サーバーと `file://` で同じ。埋まらない `{…}` が無い | 自 |
| C-02 | `shots` を 3 種 × `ja`・`en` で動かす | 最後が `OK`（JavaScript の有無で同じ文、375px でも横にはみ出さない、外部への通信・エラー・出ない画像が無い） | 画 |
| C-03 | C-02 の画像（`js-1280`・`js-375`）をすべて見る | 文字とボタンが重ならず、切れない。見出し・余白・色がそろい、そのまま公開できる見た目。文がその言語だけ | 目 |
| C-04 | C-02 を `long` 付きで動かし、画像を見る | 長い名前・分類・本文でも `OK`。表は、表の中だけが横に動く | 画・目 |
| C-05 | `TP: company: a message is sent`、`TP: company: the messages are shown 50` | お問い合わせが受信一覧に出て、消せる。誤ったメールアドレスは断る。50 件ごとのページ送り | 自 |
| C-06 | company を 375px で開き、トップから順にリンクで進んで送信し（表示から 2 秒以上あと）、`admin.html` を見る。次に、`<a@b>` と改行を含む文を送る | `thanks.html` に着く。一覧は新しい順で、時刻・改行・記号が送ったとおり。「削除」は開いてから押す形で、消したものだけが消える | 画 |
| C-07 | company のフォームを空・誤ったメールアドレスで送る（`form.noValidate = true` にして） | 元のページに、欄の名前の入った理由が日本語（en では英語）で出て、入力した内容が残る | 画 |
| C-08 | `TP: news: a post is written`、`TP: news and register: the form to add` | 書く・公開・直す・消す。下書きは公開のページに出ない。登録と編集の欄が同じ | 自 |
| C-09 | news を開き、`admin.html` から下書きを書く → 公開にする → トップの題名を押す → 直す → 消す | 初めは「下書き」。「保存しました。」「削除しました。」が出る。題名を押すと、その記事の位置が開く。見出しと箇条書きが整う | 画 |
| C-10 | `TP: register: an item with a photo`、`TP: register: the pages of a long list` | 写真付きの登録・検索・変更・削除。画像でないファイルと負の数は断る。ページ送りで検索の条件が残る | 自 |
| C-11 | register を開き、縦長・横長の写真（手元の画像か、自分で作った PNG）を付けて登録 → 言葉と分類で検索 → 写真を選ばずに編集 → 削除。375px でも見る | 写真は小さく、つぶれずに出る。写真は残る。検索の欄に言葉と分類が残る。無いときは「あてはまるものがありません。」 | 画・目 |
| C-12 | `ST: the Data screen knows the fields` | 「データ」に、日付・選択・数などの欄が出て、誤った値は断る | 自 |
| C-13 | Studio で 3 種を作り、プレビューを開いたまま、「データ」で `site`・`menu`・`categories` を直す。`contacts` も開く | 1 件だけのデータは「編集」で直せる。開いているページが自動で変わる。`contacts` を開いてもエラーにならない | 画 |
| C-14 | `ST: publishing again: what was changed` | 「データ」で直した名前とメニューが、もう一度の公開で変わる | 自 |
| C-15 | 本番の news（`pass=`）で `$DIR/_sys/data/articles.json` の題名を直して見る。次に、ログインして記事を 1 つ書き、もう一度直して見る | 1 回目は変わる。フォームで書いたあとは変わらず、サーバーのデータのまま | H・画 |
| C-16 | 本番の register（`pass=`）で、`studio.md` の「誰でも見られるようにするとき」のとおりに `index.html` を直し、`site` を止めてから`node $R/engine/start.cjs $DIR 0` で起動し直す | ログインなしで一覧と検索が見え、`edit.html` へのリンクは無い。`edit.html` はログイン画面へ移り、`POST /_sys/data/items.json` は 401。メモはソースにある（docs の注意のとおり） | H・画 |

### D. 安全

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| D-01 | `TP: 〈テンプレート〉: without a password nobody`（3 つ） | パスワードなしの本番では、管理者用のページは開かず、書き込みもログインもできない（お問い合わせの送信だけは別） | 自 |
| D-02 | `TP: company: what a visitor sends`、`TP: news: the administrator writes`、`TP: register: the administrator adds` | ログイン後は操作できる。受信内容・下書き・登録は、ログインしていない人のソースに出ない | 自 |
| D-03 | 本番の 3 種（`pass=`）で、管理者用のページを直接開く → 誤ったパスワード → 正しいパスワード → 操作 → ログアウト | ログイン画面へ移り、誤りは理由（英語）が出る。正しければ、開こうとしたページへ戻る。「管理」「ログアウト」は、ログイン中だけ出る（register に「管理」は無い）。ログアウト後は開けない | 画 |
| D-04 | 本番の news・register で `curl -s -o /dev/null -w '%{http_code}\n' "$URL/_sys/data/articles.json?status=draft"`（register は `items.json`） | 403 | H |
| D-05 | 本番の register で写真を登録し、その画像の URL を、ログインしていないブラウザで開く | 見える（docs の注意のとおり） | 画 |
| D-06 | `ST: a template never has a setting or a password`、`TP: the pages that show what is not public` | 初めのパスワードも、ほかの設定も無い。管理者だけのページは、docs の表のとおり | 自 |
| D-07 | `TP: nothing from other sites` | 外部の URL・独自のスクリプト・実在しそうな連絡先が無い | 自 |
| D-08 | `ST: the templates are no project`、`ST: the texts go in once` | テンプレートのフォルダは開けず、公開もされない。文はエスケープして入る | 自 |

### E. 静的サイトとしての書き出し

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| E-01 | `TP: company: the public pages`、`TP: news: the published posts` | 管理者用のページ・受信内容・下書きが出ない。公開した記事と、そこへのリンクがある | 自 |
| E-02 | 開発モードの company で `contact.html`・`thanks.html` を消し、`_parts/layout.html` の `contact.html` の行を消して、`node $R/cli/index.js $DIR $W/out-c` | 終了コード 0。`grep -rE 'contact\.html\|thanks\.html' $W/out-c --include='*.html'` は何も出ない。どのページの `href`・`src` にも、行き先のファイルがある（データはページに入るので、`<link data-t-source>` は除く） | H |
| E-03 | E-02 と、news をそのまま書き出したものを、静的なファイルだけを返すサーバー（`python3 -m http.server`）で開き、リンクをすべてたどる | 404 が無い。見た目は公開したものと同じ。管理へのリンクは無い | 画 |
| E-04 | B-04 の書き出しの画面を、押す前に見る。そのあと「データ」で記事を足し、同じフォルダにもう一度書き出す | 押す前に「静的では動かないもの」に管理者だけのページが出る。2 回目で、足した記事が出る。register の書き出しの画面では `index.html`・`edit.html` がそこに出る | 画 |

### F. 日英と docs

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| F-01 | `TP: the texts: the same keys`、`TP: the three templates`、`TP: every link of a page` | 日英の文の数が同じで、すべて使われている。ページは docs の名前のとおり。切れたリンクが無い | 自 |
| F-02 | 3 種の `ja.json` と `en.json` を並べて読む | 意味が同じで、どちらも自然な文。専門の言葉が無い | 目 |
| F-03 | `TX: the names of docs/ja/studio-terms.md`、`TX: every language has the same texts` | 用語の表と画面の名前が、日英とも同じ | 自 |
| F-04 | `studio.md`（日英）の「テンプレート」を、画面と作ったサイトを見ながら上から読む | ボタン・ページ・ファイル・「見られる人」が、すべてそのとおり。日英で手順と注意の数・内容が同じ | 目 |
| F-05 | `cd $R && node --test examples/tests/docs_links.test.js` | 失敗 0 | 自 |

### G. 配布

`npm run package` はコミット済みの内容だけを使い、`dist/package`（Git の対象外）に書く。2 分ほどかかり、インターネット接続が要る。

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| G-01 | `cd $R && npm run package` | `no problems` と `Smoke 6/6` まで出て、終了コード 0（起動した Studio で、入っているテンプレートの数だけ選べることも確かめる） | 自 |
| G-02 | `unzip -q $R/dist/package/*.zip -d $W/zip`、`export APP=$(echo $W/zip/*/resources/app)` のあと、`electron` を 3 種で動かし、`unset APP` | A-07・B-03 と同じ。`diff -r $R/templates $APP/../templates` に差が無い（`unset` の前に行う） | E・H |

### H. 全テスト

| ID | 手順 | 期待する結果 | 方法 |
|---|---|---|---|
| H-01 | `mkdir $W/h; cd $R && HOME=$W/h BRACIFY_STUDIO_HOME=$W/h xvfb-run -a npm test` | 失敗 0 | 自 |
| H-02 | `cd $R/engine && HOME=$W/h node --test tests/*.test.js` | 失敗 0 | 自 |
| H-03 | すべて終わってから `git -C $R status --short \| diff $W/before -` | 差が無い | H |

失敗があれば、`4656504`（この変更の前）でも同じテストを動かし、前からの失敗かどうかを報告に書く。

## 4. 実機で人が見る項目

1. Windows と macOS（配布した zip）: フォルダを選ぶ画面で作る場所を選び、3 種を作る。日本語と空白のある名前。「ファイルを表示」で開いた HTML を直すと、プレビューが変わる。
2. macOS・Windows のブラウザとスマートフォン（公開したサイト）: 見た目、日付の欄、写真の選択と撮影。
3. ローカルモード: Chrome か Edge で `index.html` を直接開いてフォルダを選び、3 種のページが出る（`<title>` は上の制限のとおり）。
4. 実サーバー: 「次にすること」の 1〜4 のとおりに公開し、`admin.html` でログインして記事・登録・写真を扱う。プレビューで送ったお問い合わせは最初の公開で届く。「データ」で名前を直して、もう一度公開すると変わる。
5. 実際のメール: 「設定」の「メール」を入れると、company のお問い合わせが届く。入れなくても、受信一覧には出る。
6. 静的なホスティング: E-02・E-03 の書き出しをアップロードし、リンクと 404 のページを見る。

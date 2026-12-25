# #116 Studio を各 OS 向けの実行モジュールとして配布する — 仕様案

調査日 2026-12-25、対象コミット 0c31a63。「実測」は Linux x64 で実際に動かした結果。

## 1. 決定の一覧

| 項目 | 決定 |
|---|---|
| 配布するもの | Windows x64、macOS Apple シリコン、macOS Intel の zip 3 つと `SHA256SUMS.txt`。Linux は配布しないが、確認用のビルドは必須（2.3） |
| 並び | Electron の `resources/` の下に `app/`（= リポジトリの gui/）・`studio/`・`node_modules/`。エンジンは `node_modules/@bracify/engine` の 1 つだけ。asar なし |
| 道具 | `@electron/packager` 20 + `@electron/rebuild` 4。Electron は 30 → 45（4 章） |
| コマンド | ルートの `npm run package`。スクリプトは `scripts/package/` |
| 混入対策 | リポジトリのファイルは `git archive HEAD` から取る。`node_modules` は lock の依存の木から、実行時に要るものだけを入れる。できた zip を検査し、違反なら失敗 |
| 署名 | 今は証明書なし。macOS はアドホック署名（証明書なしの整合性用の署名）を `.app` 全体に付ける |
| CI | タグ `v*` の push → draft の Release。手動 → 成果物だけ |
| 新しい設定・環境変数 | なし |

## 2. 配布物

### 2.1 名前

- `Bracify-Studio-<版>-windows-x64.zip`
- `Bracify-Studio-<版>-mac-apple-silicon.zip`
- `Bracify-Studio-<版>-mac-intel.zip`
- `SHA256SUMS.txt`

arm64 / x64 は利用者に通じないので、Mac は「Apple シリコン / Intel」で書く。
`<版>` は `gui/package.json` の `version`。タグ `v<版>` と一致しなければビルドは失敗する。

実測の大きさ: zip は約 130〜170MB、展開後は 300〜400MB（不要な依存を除く前の試作。他 OS 向けは Linux 上で作った）。

### 2.2 中身

展開すると `Bracify-Studio-<版>/` フォルダが 1 つできる。アプリの名前（`Bracify Studio`）と区別し、新旧の版を見分けられるようにする。

```
Bracify-Studio-<版>/
  Bracify Studio.exe（Windows） / Bracify Studio.app（macOS）
  LICENSE.txt                 Bracify の MIT
  LICENSE.electron.txt        Electron の LICENSE（名前の衝突を避けて改名）
  LICENSES.chromium.html      Chromium・FFmpeg など（Electron の配布物に入っているもの）
  THIRD-PARTY-NOTICES.txt     npm の依存（2.6）
  （Windows は Electron の DLL など）

resources/（macOS は .app/Contents/Resources/）
  app/            gui/ の中身（gui/node_modules も含む）
  studio/
  node_modules/   実行時の依存。@bracify/engine に tests を除く engine/ を置く
```

**この並びにする理由**

- #129 の前提に合う: studio は `path.join(__dirname,'..','studio')`、エンジンは `@bracify/engine` から解決し、`../engine` や `gui` という名前には依存しない（#129 の担当に確認済み）。
- エンジンを 1 か所にするので、実際に使われないほうだけを検査する間違いが起きない。GUI、子プロセスの `start.cjs`、公開で送るファイルは、すべて同じ `node_modules/@bracify/engine` を使う。
- packager の標準の使い方（`dir` = gui、`studio` と `node_modules` は `extraResource`）で作れる。
- アプリのルートが gui なので、`loadFile('index.html')`（#129 の前）も、`app.getName()` と `userData` も今と同じになる。実測でどちらも `@bracify/gui`、`~/.config/@bracify/gui`。`gui/package.json` に `productName` は足さない。
- ルートに別の package.json を置く案（`resources/app/{gui,…}`）は、`loadFile` の基準が変わり #129 の前の gui が開かないので採らない。

**Studio からの公開**: publisher は自分のいる engine フォルダを読む。`package.json`・`start.cjs`・`lib/`・`server/` が HEAD と過不足なく一致することを検査する。

**アイコン**: #116 の範囲外。Electron の既定のアイコンのままにする。

### 2.3 Linux を配布しない理由

- Ubuntu 23.10 以降は、展開しただけのアプリの sandbox を OS が止める。回避は OS の保護を切るか、管理者権限で AppArmor のプロファイルを置くことで、どちらもターミナルが要る（<https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md>）。`--no-sandbox` で起動させるのは安全でない。
- よって「展開して起動するだけ」にならない。Linux の利用者は今までどおりソースから起動する。
- ただし **Linux x64 のビルド・中身の検査・動作の検査は必須**とする。QA と CI の確認に使い、Release には付けない。実行権限は `zip -y` で残る（実測）。

### 2.4 入れるものの決め方（許可リスト）

1. **リポジトリのファイル**: `git -c core.autocrlf=false archive HEAD` から取る。`gui`・`engine`・`studio` のほか、`package.json`・`package-lock.json`・`LICENSE` も同じ。
   - コミット済みのファイルだけが入る。未追跡の `.env`・`data.db`・手元の変更は入りようがない。
   - gui のファイル名を列挙しないので、#129 の前後どちらでも手直しは要らない。
   - `autocrlf=false` で、Windows でも改行が変わらない。
   - 除くもの: 名前が `test` / `tests` のフォルダ、`*.test.*`、`.` で始まるもの。
2. **`node_modules` のパッケージ**: lock の依存の木を `gui` と `engine` からたどり、**到達できるものだけ**を入れる。大きさを減らし、使わないものを配らないため、次の枝だけを切る。

   | 切る枝 | 実行時に要らないこと |
   |---|---|
   | `gui` → `socket.io` | gui・engine のどこからも読み込まれない |
   | `sqlite3` → `node-addon-api`・`prebuild-install`・`tar`・`node-gyp` | ビルドとインストールのときだけ使う。実行時は `bindings` だけ |
   | `ssh2` → `cpu-features`・`nan` | 任意のネイティブ部品用。配布物には入れない |

   - 切った先でも、ほかから到達できるものは残る。パッケージ名の一覧は手で持たない。
   - 依存が増えたときは自動で入る（足りずに動かない事故を防ぐ）。切る枝が lock に無くなったら、規則が古いのでビルドを失敗させる。任意でない依存が lock に見つからないときも失敗させる。
   - 実測: 172 パッケージ。Studio のデータベースと ssh2 の接続が動き、この 172 個（と cli の `yargs` の依存）だけで既存のテストが全部通った（engine 2,780 件中 失敗 0、examples 148 件中 失敗 0）。
   - 取り出し方: 空の作業フォルダで `npm ci --omit=dev --ignore-scripts --workspace=gui --workspace=engine` を実行し、そこから到達できるパッケージだけを写す。`sqlite3` のビルドは写す前に作業フォルダで行う。
3. **パッケージの中のファイル**: `test` / `tests` / `__tests__` フォルダ、`.bin`、`.` で始まるもの、`*.log`・`*.map`・`*.pem`・`*.key`・`*.ppk` を除く。`ssh2` にはテスト用の鍵のファイルが入っているので必須。`sqlite3` だけは `lib/`・`LICENSE`・`package.json`・`build/Release/node_sqlite3.node` に限る。
4. **ネイティブモジュール**: `sqlite3` だけを各 OS で `@electron/rebuild`（`buildFromSource: true`）により作る。`.node` にビルドした PC のパスを残さない。
   - Windows: ビルドの子プロセスだけに `_LINK_=/PDBALTPATH:%_PDB%` を渡す。リンカーが最後に読む指定で、PDB の記録がファイル名だけになる（<https://learn.microsoft.com/en-us/cpp/build/reference/pdbaltpath-use-alternate-pdb-path>、<https://learn.microsoft.com/en-us/cpp/build/reference/linking>）。利用者の設定ではない。
   - macOS: 署名の前に `strip -S` をかける。
   - Linux: 実測でパスは残らない。

`rules.mjs` に、この規則と切る枝の表を置き、build と check が同じものを使う。

### 2.5 中身の検査（`check.mjs`）

**できた zip を別のフォルダに展開したもの**を調べ、1 つでも違反があれば終了コード 1。

- `app`・`studio`・`node_modules/@bracify/engine` のファイルの一覧と内容が、HEAD から 2.4 の除外を引いたものと一致する（過不足の両方）。
  - 例外は `app/package.json` だけ。packager が `scripts`・`devDependencies` などを削る（実測）。HEAD の内容に packager の `defaultSanitizePackageJson` をかけたものと、JSON として比べる。
- `node_modules` と `app/node_modules` のパッケージが、名前・版・場所とも、2.4 の規則で lock から計算した一覧と一致する。lock に無いもの、余分なもの、足りないものは、どれも 0 件。
- どこにも無い: `.env*`、`.git*`、`.npmrc`、`*.db`・`*.db-*`、`*.log`、`id_*` の鍵、`*.pem`・`*.key`・`*.ppk`、`secrets.json`、`session.key`、`tests/`、外を指すリンク。
- 秘密鍵の本体が無い: `BEGIN … PRIVATE KEY` だけの行、40 文字以上の base64 だけの行、`END … PRIVATE KEY` だけの行がこの順にそろったものを違反とする。
  - 開始行だけなら違反にしない。`studio/publish.html` の入力例と、`ssh2/lib` の 3 ファイルが含むため。
  - 1 行ずつ調べる。1 本の正規表現で全体を調べる書き方は、試作で処理が終わらなくなった。
  - 実測: 除外後の中身は 0 件、除外前は 28 件を検出。例外の登録は今は要らない。要るようになったら、パスと SHA256 の組で固定する。
- ビルドに使ったフォルダとホームの絶対パスが、どのファイル（`.node` を含む）にも無い。`/` 区切り、`\` 区切り、JSON 用の `\\`、UTF-8 と UTF-16LE の全部で、大文字と小文字を区別せずに探す。
- `.node` は `sqlite3/build/Release/node_sqlite3.node` の 1 つだけ。
- ライセンスの 4 ファイルがある。
- Windows: フォルダ内の相対パスが 150 文字以下。長いパスで展開に失敗するのを防ぐ（試作の最長は 107）。
- macOS: `codesign --verify --deep --strict` が通る。

### 2.6 ライセンスの表示（要る）

- 本番の依存は MIT・ISC・BSD・Apache-2.0 などで、どれも著作権表示か許諾文を付けることが条件。Electron と Chromium の分は Electron の配布物に入っているファイルをそのまま置く。
- `THIRD-PARTY-NOTICES.txt` は `notices.mjs` が展開済みの `node_modules` から作る（新しい依存は足さない）。1 件ごとに、名前・版・ライセンス・著者・`LICENSE*` / `COPYING*` / `NOTICE*` の全文。
- 実測で 5 件（`agent-base`、`saxes` など）は本文のファイルが無い。README の License の節を使い、それも無ければ package.json のライセンス名・著者・配布元を書く。
- ライセンスの記載が全く無いもの、許可した一覧（実測で出た種類）に無いものがあれば、ビルドを失敗させて人が判断する。

### 2.7 zip の作り方

各 OS に最初からある道具だけを使う。

- **Windows**: `C:\Windows\System32\tar.exe -a -c -f x.zip Bracify-Studio-<版>`。Git Bash の `tar` は別物なので絶対パスで呼ぶ。
- **macOS**: `ditto -c -k --sequesterRsrc --keepParent`。`.app` の中のリンク（実測 14 個）と実行権限を保つ。
- **Linux（確認用）**: `zip -qry`。

## 3. データの置き場所と、新しい版への入れ替え

- 配布物の中には何も書かない。サイトは利用者が選んだフォルダ、Studio のデータは #129 でホームの `.bracify/studio/data.db`、公開用の鍵は今と同じ `.bracify/studio/`、履歴は `userData`。
- 入れ替えの手順: Studio を終了 → 新しい zip を展開 → 新しい方を起動 → 古い方を消す（Mac は「アプリケーション」の中のものを置き換える）。**サイトのフォルダを `Bracify-Studio-…` フォルダの中に作らない**ことを docs に書く。
- **#129 より前の main には、Studio のデータをホームに置く動作が無い。Release は #129 の後に出す**（7 章）。

## 4. Electron とビルドの道具

| 依存 | 変更 | 理由 |
|---|---|---|
| `electron` | `^30.0.0` → `45.8.2`（固定） | 30 は 2024-10-14 にサポート終了。45 は 2027-04-27 まで（予定） |
| `electron-packager` → `@electron/packager` 20.3.1 | 置き換え | 旧名は npm で deprecated、後継が保守されている |
| `electron-rebuild` → `@electron/rebuild` 4.2.1 | 置き換え | 同上。コマンド名 `electron-rebuild` は同じで `postinstall` はそのまま |

出典: <https://releases.electronjs.org/schedule>、<https://www.electronjs.org/docs/latest/tutorial/electron-timelines>（最新 3 メジャーを支援）、npm の registry。

**Electron を上げる理由**: 更新の通知が無いので、利用者は配った版を長く使う。2 年以上修正の無い Chromium を新しく配るのは安全でない。
**リスクと確認**: 実測で、既存のテスト 141 ファイルのうち 139 が Electron 45 の Node で成功。残る 2 つ（`repro_project_file`・`debug_ssr_output`）は `../studio/project.html` という作業フォルダ次第の相対パスが原因で、Node 22 と Electron 30 でも同じ条件なら失敗し、`engine/` で実行すれば Electron 45 でも成功する。#129 が確かめたのは Electron 30 の Linux だけなので、Electron 45 と新しい画面の組み合わせは #129 の後に確かめる。
**影響**: 対応 OS は Windows 10 以降と macOS 13 以降（Electron の README と、実物の `LSMinimumSystemVersion` = 13.0）。ソースから使うときだけ、次の 2 つが変わる。docs と CHANGELOG に書く。
- Node.js は 22.12 以上が要る。それより古いと `npm install` が失敗することがある（`electron`・`@electron/rebuild`・`@electron/packager` の `engines`。公開先のサーバーの Node 20 以上は変わらない）。
- `electron` 45 には `postinstall` が無く、本体は最初の `npm start` のときにダウンロードされる。初回はネット接続と時間が要る。

**ダウンロードの確認**: packager の `download.checksums` に、lock で固定した `electron` パッケージの `checksums.json` を渡し、違うファイルなら失敗させる。
**引き継ぎ**: メジャーは約 8 週ごとに出る。Release を作る前に、使っているメジャーがサポート中かを見る。

## 5. 子プロセスと `ELECTRON_RUN_AS_NODE`

- 実測（配布物の形）: `ELECTRON_RUN_AS_NODE=1` が無いと、`process.execPath` で起動した子は `start.cjs` を実行せず、**Studio がもう 1 つ起動する**。付ければエンジンも sqlite3 も動く。
- 直すのは #129（`process-manager.cjs`）。#116 では変えない。
- Electron の fuse の `runAsNode` は無効にしない。

## 6. スクリプトと検査

```
scripts/package/
  build.mjs     作業フォルダの用意 → sqlite3 のビルド → packager → 署名 → zip
  rules.mjs     入れる・除く規則（build と check が共に使う）
  notices.mjs   THIRD-PARTY-NOTICES.txt
  sign.mjs      署名（10 章）
  check.mjs     中身の検査
  smoke.mjs     動作の検査
  tests/*.test.mjs
```

- ルートの package.json に `package`（build → check → smoke）と `test:package` を足し、`test` から呼ぶ。`gui/package.json` の `copy-engine`・`package*` は消す。
- 出力先は `dist/package/`（`.gitignore` に追加）。その OS・CPU 向けだけを作る。
- コミットしていない変更があるときは「配布物には入りません」と表示する。

### 動作の検査（`smoke.mjs`）

zip を、リポジトリの外の「空白と日本語を含むフォルダ」に展開し、PATH に Node.js が無い状態で行う。ホームは一時フォルダにする（`HOME`。Windows は `USERPROFILE`・`APPDATA`・`LOCALAPPDATA`・`TEMP` も）。1・2 は試作で確認済み。

1. 配布物の実行ファイルを `ELECTRON_RUN_AS_NODE=1` で使い、`resources/node_modules/@bracify/engine/start.cjs` を一時プロジェクトで起動する。ページに JSON の値が出る。
2. フォームの POST で 1 件保存 → 止める → 起動し直す → 残っている（sqlite3 の読み書き）。
3. `ssh2` で鍵を作れる。publisher が読む engine のファイルが揃っている。静的書き出しが動く。
4. 実行ファイルを `--user-data-dir=<一時フォルダ>` と `--remote-debugging-port=<空きポート>` を付けて起動し、`http://127.0.0.1:<ポート>/json/list` を最長 60 秒くり返し見る。
   - 合格: `type` が `page` で、`url` と `title` が空でないものが 1 つ以上ある。その後 5 秒間も動き続ける。URL とタイトルの中身は決めない。
   - 失敗: 出力に `Uncaught Exception`・`Cannot find module`・`Failed to load URL` がある、途中で終了する、時間切れ。
   - 最後に、自分が起動したプロセスだけを止める。

試作での実測: 正しい配布物ではページが出た。`server.js` を消すと、プロセスは動き続けるがページが無く、`Cannot find module` が出た。`index.html` を消すと `title` はファイル名で埋まるので、`Failed to load URL` も見ないと見逃す。

Linux の CI では `xvfb-run` と `--no-sandbox` を付ける（検査のときだけ）。1〜3 は GUI に依存せず、4 も画面の中身を見ないので、#129 の前後どちらでも使える。

### テスト

- `rules.mjs`: 入る例・除く例。gui のファイルが増減しても通ること。小さな lock の見本で、切った枝の先が消え、ほかから到達できるものは残り、依存が増えれば入り、古い規則は失敗すること。
- `check.mjs`: **今のリポジトリの正しい中身（HEAD と実際の lock）が通ること**。`studio/publish.html` の入力例を違反にしないこと。
- `check.mjs`: `.env`・`data.db`・秘密鍵の本体・余分なパッケージ・足りないパッケージ・engine のファイル欠け・`\` 区切りや UTF-16 の絶対パスを 1 つずつ混ぜると失敗すること。鍵の見本はテストの中で作り、リポジトリに置かない。
- `notices.mjs`: 本文あり・README だけ・記載なし。
- ワークフロー: アクションが 40 桁の SHA で固定、`contents: write` が 1 ジョブだけ、`pull_request` で動かないことを文字列で確かめる。

## 7. CI（`.github/workflows/release.yml`）

```
on: push のタグ v* / workflow_dispatch
permissions: contents: read

test
  ubuntu-24.04: npm ci → npm test → npm run package（Linux x64 の build・check・smoke）

build（needs: test、3 つ並列、fail-fast: false）
  windows-2022 / macos-15 / macos-15-intel
  npm ci → npm run package → upload-artifact（zip）

release（needs: build、if: タグの push のときだけ）
  ubuntu-24.04、permissions: contents: write、env: GH_REPO
  download-artifact → SHA256SUMS.txt を作る → draft の Release に添付
```

- 各ジョブの先頭は checkout（`persist-credentials: false`）と setup-node（Node 24、`package-manager-cache: false`）。release ジョブは checkout せず、`GH_REPO` で対象を渡す。
- **手動実行**: Release は作らない。成果物が Actions の画面に残るだけ（保存 7 日）。証明書や他 OS の確認に使う。
- **Release**: `gh release create "$TAG" --draft --verify-tag`。リポジトリのコードは実行しない。同じタグの draft があれば添付だけ差し替え、**公開済みなら失敗**させる。公開は人がボタンを押す。
- 秘密の値は使わない（既定の `GITHUB_TOKEN` だけ）。タグ名は環境変数で渡し、式を shell に埋め込まない。`concurrency` をタグごとに 1 つにする。キャッシュは使わない。

ランナー名は <https://docs.github.com/en/actions/reference/runners/github-hosted-runners> と <https://github.com/actions/runner-images> で実在を確認。`-latest` は中身が変わるので使わない。`windows-2022` は、`windows-2025` が Visual Studio 2026 のイメージに変わったため、変化の少ない側として選ぶ。

アクションの SHA（`git ls-remote` と、そのタグの clone の `rev-parse` で一致を確認）:

| アクション | 版 | SHA |
|---|---|---|
| actions/checkout | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| actions/setup-node | v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| actions/upload-artifact | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| actions/download-artifact | v8.0.2 | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |

**Release を出す順番**: #129 を入れる → 版を上げて CHANGELOG を確定 → 手動実行で 3 OS を確認 → 実機で起動 → タグ → draft を見て公開。#129 の前にタグを打たない（main の Start Server が失敗するため）。

## 8. SHA256 の一覧

付ける。Release のジョブが 3 つの zip から作る。docs では「上級者向け・任意」と書き、手順には含めない。改ざんの証明にはならず（同じ場所に置くため）、署名の代わりではないことも書く。

## 9. docs の変更

先に docs、次のターンで実装（開発ルール）。

| ファイル | 内容 |
|---|---|
| `docs/ja/install.md`（新規・原本）、`docs/en/install.md` | 下の文面。ダウンロード、起動、入れ替え、消し方、困ったとき |
| `docs/ja|en/README.md` | 目次に 1 行 |
| `docs/ja|en/studio.md` | 冒頭に install.md へのリンクだけ（ほかは #129 が直す） |
| `docs/ja|en/deployment.md` | 「開発フロー」の「配布済みのインストーラーはありません」を直す。ソースからの起動は開発者向けとして残し、Node.js 22.12 以上と、最初の `npm start` で Electron をダウンロードすることを書く |
| `README.md` と en・es・pt・zh・kr | Minimal Setup と Quick Start の 1 |
| `CHANGELOG.md` | Unreleased に英語・日本語。配布物、Electron 45、ソースからは Node.js 22.12 以上、本体は最初の `npm start` でダウンロード |
| `CONTRIBUTING.md` | Node.js の版は「ソースから起動したとき」 |
| `docs/ja/settings.md` | 変更なし（新しい設定が無い） |

### README の書き方（配布物がまだ無い間も正しい文）

> [Releases](https://github.com/tri-comma/Bracify/releases) から、お使いの PC に合う `Bracify-Studio-…zip` をダウンロードし、展開して起動します（Node.js は不要）。手順は[インストールと起動](./docs/ja/install.md)にあります。「Source code」は Studio ではないので選ばないでください。`Bracify-Studio-` で始まる zip がまだ無いときと Linux では、[ソースから起動](./docs/ja/deployment.md#開発フロー)してください。

配布の前後どちらでも事実と合うので、公開に合わせた書き換えが要らない。既存の版には「Source code (zip)」だけがあるので、「zip が無いとき」とは書かない。版を固定したリンクも張らない。英語とほかの言語の README は `docs/en/install.md` へリンクする。

### install.md の文面の骨子

**はじめに**: この配布物には、Apple と Microsoft に開発元を証明する署名がまだありません。そのため初めて起動するときに警告が出ます。Bracify の Releases ページから自分でダウンロードしたものだけを、次の手順で開いてください。別の場所で手に入れたものは開かないでください。心配なときは開かずにお待ちください。

**ダウンロード**
1. [Releases](https://github.com/tri-comma/Bracify/releases) を開き、いちばん新しい版の「Assets」を見る。
2. 自分の PC 用の zip を選ぶ。

   | PC | 選ぶ zip |
   |---|---|
   | Windows | `Bracify-Studio-…-windows-x64.zip` |
   | Mac（「このMacについて」に「チップ」とある） | `Bracify-Studio-…-mac-apple-silicon.zip` |
   | Mac（「このMacについて」に「プロセッサ」とある） | `Bracify-Studio-…-mac-intel.zip` |

3. 「Source code」は Studio ではないので選ばない。`Bracify-Studio-` で始まる zip が無いときは、まだ配布が始まっていない。

画面の表示は、OS の版で少し違うことがある。

**Windows**（Windows 10 以降）
1. zip を右クリックして「すべて抽出」を選ぶ。zip の中から直接起動しない。
2. できた `Bracify-Studio-…` フォルダの `Bracify Studio.exe` をダブルクリックする。
3. 「Windows protected your PC」（Windows が PC を保護した、という意味）の画面が出たら、「詳細情報（More info）」を押し、次に「実行（Run anyway）」を押す。
4. 開けないとき:
   - 会社や学校の PC では、管理者の設定で開けないことがある。管理者に相談する。
   - Windows 11 の「スマート アプリ コントロール」が止めたときは、今はこの PC では使えない。このアプリだけを許可する方法は無い。保護は切らない。

**macOS**（13 以降）
1. zip をダブルクリックして展開し、中の `Bracify Studio` を「アプリケーション」フォルダに移して、ダブルクリックする。警告が出たら閉じる。
2. アップルメニュー → システム設定 → 「プライバシーとセキュリティ」を開き、下の「セキュリティ」までスクロールする。
3. 「このまま開く」を押す。このボタンが出るのは、開こうとしてから約 1 時間。
4. もう一度警告が出たら「開く」を選び、求められたら Mac のログインパスワードを入れる。
5. 次からはダブルクリックで開ける。新しい版に入れ替えたときは、もう一度必要になることがある。
6. 会社や学校が管理している Mac では、この設定を使えないことがある。管理者に相談する。

Apple は、確認していないアプリを開くことを勧めていない。そのことも書き、公式ページへリンクする。

**書かないこと**: ターミナルのコマンド、Gatekeeper・SmartScreen・スマート アプリ コントロールを切る手順。

### 確かめた公式資料

| 内容 | URL |
|---|---|
| macOS「このまま開く」→「開く」、管理された Mac では使えないことがあること | <https://support.apple.com/ja-jp/102445> |
| macOS 約 1 時間・ログインパスワード（macOS 27 の版を確認） | <https://support.apple.com/ja-jp/guide/mac-help/mh40616/mac> |
| Windows 署名なしの警告と Run anyway、会社の設定で止まること | <https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation> |
| Windows「More info」→「Run anyway」 | <https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/publish-first-app> |
| スマート アプリ コントロール（個別の許可は不可） | <https://support.microsoft.com/ja-jp/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003> |
| Mac の種類の見分け方 | <https://support.apple.com/ja-jp/116943> |
| Windows の zip の展開 | <https://support.microsoft.com/ja-jp/windows/zip-and-unzip-files-8d28fa72-f2f9-712f-67df-f80cf89fd4e5> |

## 10. 署名を足す場所

`sign.mjs` の 1 か所に集め、packager の後・zip の前に呼ぶ。

- **今（macOS）**: `codesign --force --deep --sign - "Bracify Studio.app"`、続けて `codesign --verify --deep --strict`。Apple シリコンは署名の壊れたコードを起動しない。packager は `.app` の中身を変えるため、全体に付け直す。hardened runtime は付けない。
- **今（Windows）**: 何もしない。
- **証明書が決まったら（macOS）**: packager の `osxSign`（Developer ID、hardened runtime、`continueOnError: false`）と `osxNotarize`。
- **証明書が決まったら（Windows）**: packager の `windowsSign`。Microsoft によると EV 証明書でも警告は消えず、評判がたまるまで出る。
- 秘密の値は GitHub の Environment に置き、タグの build ジョブだけに渡す。今は枠も空の変数も作らず、`sign.mjs` のコメントに書くだけにする。
- アプリの ID（今の実測は `com.electron.bracify-studio`）は、`com.tri-comma.bracify-studio` を `appBundleId` で指定する。署名後に変えると別のアプリになるため。`userData` は名前で決まるので変わらない。

## 11. 確認項目への答え

1. **HTML と画面だけで使えるか**: はい。ダウンロード・展開・起動だけ。ただし初回の警告の操作が要る。スマート アプリ コントロールが有効な PC では使えないことがある → 署名で解決（ユーザーの判断待ち）。
2. **手順が「できること」に収まるか**: Windows ははい。macOS は、システム設定を開く操作とパスワードが要り、**完全には「はい」と言えない**。公式の手順に沿った案内で補い、署名と公証で解消する。#116 は署名が入るまで「署名なしの第一段階」とする。
3. **設定の行**: 新しい設定は無い。
4. **外部サービスなしで動くか**: はい。
5. **安全な側に倒れるか**: はい。許可リストと検査で、混入すればビルドが失敗。Release は draft。保護を切る案内はしない。
6. **特定の環境が前提でないか**: はい。Windows と macOS に配り、Linux はソースから使える。サイト自体は OS に依存しない。
7. **SSR と CSR で同じか**: 該当しない（エンジンを変えない）。

## 12. 確かめられないこと

- Windows と macOS での起動、sqlite3 のビルド、アドホック署名、zip の展開。この環境は Linux だけなので、CI の手動実行と実機で確かめる。
- 警告画面の、OS の版ごとの正確な文言。特に Windows の日本語のボタン名（公式の英語は More info / Run anyway。日本語の公式ページは機械翻訳で表記がゆれる）と「すべて抽出」。実機で見て docs を直す。
- `/PDBALTPATH` と `strip -S` の効果。効かなければ 2.5 の検査で失敗するので、混入したまま出ることはない。
- #129 の新しい gui（未 push）と Electron 45 の組み合わせ。#129 の後に確かめる。
- 署名の無い版で、入れ替えのたびに macOS の手順が要るか。文面は「ことがある」に留める。

## 13. 範囲外で見つけたこと

- `gui/package.json` の `socket.io` は gui と engine のどこからも使われていない。配布物には入れないが、`gui/package.json` は #129 との衝突を避けて変えない。
- テスト 2 ファイルは、作業フォルダが `engine/` でないと失敗する（4 章）。

## 14. #129 を取り込んだ後の変更（2026-12-25）

上の章と食い違うときは、この章が優先する。

- main に #129 が入った。Launcher は無くなり、起動するとプロジェクトの一覧が Studio のウィンドウに出る。アプリの並び（2.2）はそのままで動く前提（`main.js` は `__dirname/../studio`、エンジンは `@bracify/engine`）。`studio/_sys/data/projects.json` は無くなった。
- Studio のデータは `os.homedir()` の `.bracify/studio`。`history.json` は `userData`（`@bracify/gui`）から取り込むので、アプリの名前は変えない。
- 仕様 6 の動作の検査に 5 を足す: **画面からプレビューを開始する**。一時の `userData` に `history.json`（一時プロジェクトのパス 1 件）を置いて起動し、取り込まれた一覧の画面を DevTools のプロトコルで操作して、プロジェクトを開き「Start preview」を押す。プレビューの URL が JSON の値を返すことと、Studio の終了後にプレビューが残らないことを見る。画面の文言には依存せず、`form` の `action`（`/_sys/server/start`）で探す。フォルダ選択の画面（OS のダイアログ）は自動では操作しない。
- 起動の前後で、展開したフォルダの中身が変わらない（何も書き込まない）ことも検査する。
- 7 章の「#129 の前にタグを打たない」は満たされた。残る条件は、CI の手動実行での 3 OS の確認と、実機での確認。
- release ジョブは、zip がちょうど 3 つでない、公開済み、Release の確認が「無い」以外の理由で失敗、のとき失敗する。

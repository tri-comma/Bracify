# テスト仕様書: Studio を展開して起動するだけの zip で配布する（#116）

## 1. 目的と対象

配布物の zip に要る物だけが入り、Node.js の無い PC で「展開して起動するだけ」で動くこと、余計な物や壊れた Studio がビルドで必ず止まること、Release の流れと案内の文章が安全で正しいことを確かめる。

- 期待結果のもと: 合意済みの仕様（以下「仕様」。節番号は仕様のもの）、#116、`docs/ja/concept.md`。実装からは作っていない。
- 仕様への変更（この仕様書はこちらに合わせる）:
  1. ビルドした PC の絶対パスの検査は、`resources/` の `app`・`studio`・`node_modules` と自作のファイル（`LICENSE.txt`・`THIRD-PARTY-NOTICES.txt`）だけが対象。Electron の配布物のファイルは対象外。
  2. 切る枝が lock に無いときは警告だけ。任意でない依存の欠けは失敗。
  3. 切った名前を gui と engine が直接読み込んでいないことを、自動テストで見る。
  4. `--no-sandbox` は `smoke.mjs` の Linux の分岐だけ。
- **#129 待ち**: main の Launcher で「Start Server」が失敗するのは #129 で直す。この PR の不合格にしない。代わりに #129 が入るまでタグを打たない（M-12）。
- 対象外: 証明書による署名と公証、アイコン、更新の通知、Linux 向けの配布。

合否: 3〜10 節がすべて期待どおりなら、この PR は合格。11 節は Release を公開する前に人が確かめる。

## 2. 前提と手順

Linux x64、Node.js 22.12 以上、`xvfb-run`・`zip`・`unzip`・`python3`（PyYAML）・`jq`・`openssl`・`curl`・ImageMagick（`import`）・日本語フォント（`fc-list :lang=ja` に 1 つ以上）、空き容量 20GB。root でもよい。ネット接続が要る。コマンドは bash の 1 つの端末で行う。`$R`・本物のホーム・本物のキャッシュは消さない。書き込みはすべて `$W` の中（npm と Electron の本物のキャッシュは、使うだけで消さない）。

```bash
export R=/home/user/Bracify WANT=<PR の先頭のコミット>       # 確かめる版
[ "$(git -C $R rev-parse HEAD)" = "$WANT" ] || echo "対象のコミットが違う。ここで止める"
W=$(mktemp -d) || exit; export W TMPDIR="${W:?}/tmp" C="$W/clone" E="$W/empty" H="$W/home" ND="$W/node-home" P=4870 PID=
export S="$W/サイト 1" B=http://localhost:$P NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
mkdir -p "$TMPDIR" "$E" "$ND" "$W/log" "$W/展開 先" "$H/.bracify/studio" "$H/.config/@bracify/gui" "$S/_sys/data"
echo keep > "$H/.bracify/studio/data.db"; echo keep > "$H/.config/@bracify/gui/history.json"    # 「開発者の実データ」の見本
snap() { (cd "$1" 2>/dev/null || { echo なし; exit; }; find . -printf '%y %p %l\n' | sort; find . -type f -exec sha256sum {} + | sort -k2); }
real() { snap ~/.bracify; snap ~/.config/@bracify; git -C $R status --short; }; real > $W/log/real.0

git clone -q $R $C && (cd $C && npm ci) && cp -a $C $W/base        # base は、ビルドする前のきれいな複製
fork() { cp -a "$W/base" "$W/$1" && cd "$W/$1"; }                  # 項目ごとに新しい複製を作って入る。終わったら: cd $W; rm -rf "${W:?}/<名前>"
(cd $C && xvfb-run -a npm run package) 2>&1 | tee $W/log/z01.txt; echo "rc=${PIPESTATUS[0]}"   # Z-01
export Z=$(ls $C/dist/package/*.zip); unzip -q "$Z" -d "$W/展開 先"; export T=$(ls -d "$W/展開 先"/Bracify-Studio-*); export N="$T/resources" EXE="$T/Bracify Studio"
snap "$H" > $W/log/home.0; snap "$T" > $W/log/t.0                  # D 節の記録。S・A より先に取る

chk() { (cd $C && HOME=${CHOME:-$HOME} node scripts/package/check.mjs "$1"); echo "rc=$?"; }   # 中身の検査
smk() { (cd $C && HOME=$H xvfb-run -a node scripts/package/smoke.mjs "$1"); echo "rc=$?"; }    # 動作の検査
mut() { # mut <ID> <変更>: 写しに変更を 1 つ加え、元と同じ名前の zip を作って場所を返す。変更の中では $M（一番上）と $Q（resources）を使う
  local d="${W:?}/mut/$1" m; mkdir -p "$d/in" "$d/out" && cp -a "$T" "$d/in/" || return 1; m="$d/in/$(basename "$T")"
  M="$m" Q="$m/resources" bash -ec "$2" >&2 || return 1
  (cd "$d/in" && zip -qry0 "$d/out/$(basename "$Z")" .) && echo "$d/out/$(basename "$Z")"; }
try() { # try chk|smk <ID> <変更>: 混ぜて検査する。出力は $W/log/<ID>.txt
  local z; if z=$(mut "$2" "$3"); then $1 "$z" > "$W/log/$2.txt" 2>&1; echo "$2 $(tail -1 "$W/log/$2.txt")"; else echo "$2 変更に失敗（やり直す）"; fi; rm -rf "${W:?}/mut/$2"; }
par() { while [ "$(jobs -rp | wc -l)" -ge 4 ]; do sleep 0.5; done; "$@" & }                   # 4 つまで並列

echo '[{"id":"n1","title":"最初"}]' > "$S/_sys/data/memo.json"
cat > "$S/index.html" <<'HTML'
<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>確認</title><link data-t-source="memo" href="_sys/data/memo.json"></head><body><ul><li data-t-list="memo">{memo.title}</li></ul><form method="POST" action="/_sys/data/memo.json"><input name="title" required><button>保存</button></form></body></html>
HTML
busy() { (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null && echo "$1 番は使用中。空けてからやり直す"; }
up() { busy $P && return 1; env -i HOME="$ND" PATH="$E" ELECTRON_RUN_AS_NODE=1 "$EXE" "$N/node_modules/@bracify/engine/start.cjs" "$S" $P --dev > "$W/log/app.txt" 2>&1 & PID=$!
  for i in $(seq 60); do curl -s -o /dev/null $B/ && break; sleep 0.5; done; kill -0 $PID || { echo 起動に失敗; PID=; return 1; }; }
down() { [ -z "$PID" ] || { kill $PID; wait $PID 2>/dev/null; PID=; }; }
list() { curl -s $B/ | grep -o '<li>[^<]*'; }
export -f busy up down list
```

- `check.mjs`・`smoke.mjs` に zip を渡す書き方は仮定。違うときは `chk`・`smk` の中だけを実装の使い方に合わせる。
- **順番**: D-04 → S（1 つずつ）→ D-01・D-02 → A → D-03・D-05 → K（並列）→ 残り。R・W・L・G・T は別の端末や別の人が同時に進めてよい（ビルドは `fork` の中で行う）。全体で 1 時間以内が目安。
- 最後に後片付けをする。

```bash
down; wait; real | diff $W/log/real.0 - && echo 本物のデータとリポジトリは元のまま     # D-06
cd / && rm -rf "${W:?}"
```

## 3. 配布物の中身（Z）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| Z-01 | 2 節のビルドをする | `rc=0`。build → check → smoke の順に動く。`$C/dist/package/` に zip が 1 つ。`git -C $C status --short` に何も出ない | 6 |
| Z-02 | `ls "$X"`、`ls -A "$T"`、`ls "$N"` | 一番上は `Bracify-Studio-<gui の version>/` の 1 つだけ。中に実行ファイルとライセンスの 4 ファイル。`resources` に `app`・`studio`・`node_modules` があり、`app.asar` と `engine` は無い | 2.2 |
| Z-03 | `git -C $C archive HEAD gui engine studio` を展開し、`app`・`studio`・`node_modules/@bracify/engine` と `diff -r` で比べる | 差は、`test`/`tests` フォルダ・`*.test.*`・`.` で始まるもの・`app/node_modules` と、`app/package.json`（`scripts`・`devDependencies` などが無い。`name`・`version`・`main`・`dependencies` は同じ）だけ | 2.4, 2.5 |
| Z-04 | `find "$T" -type d -path '*@bracify/engine'` と `find "$T" -name '*.node'` | どちらも 1 つだけ。`.node` は `node_modules/sqlite3/build/Release/node_sqlite3.node` | 2.2, 2.5 |
| Z-05 | `find "$N"` で `.env*` `.git*` `.npmrc` `.bin` `*.db` `*.db-*` `*.log` `*.map` `id_*` `*.pem` `*.key` `*.ppk` `secrets.json` `session.key` `test` `tests` `__tests__` を探す | 0 件 | 2.4, 2.5 |
| Z-06 | `find "$N/node_modules" "$N/app" -type d` で `socket.io` `node-addon-api` `prebuild-install` `tar` `node-gyp` `cpu-features` `nan` `electron` `yargs` を探す。`bindings`・`ssh2`・`jsdom`・`express` も探す | 前の 9 つは無い。後の 4 つはある | 2.4 |
| Z-07 | 改行の設定・未追跡・変更中をまとめて見る: `git clone -q -c core.autocrlf=true $R $W/z07; cp -a $W/base/node_modules $W/z07/; cd $W/z07`。`echo A=1 > gui/.env; echo x > gui/memo.txt; echo x > studio/data.db; echo '/* x */' >> studio/common.css` → `npm run package`。できた zip を展開し、`app`・`studio`・`node_modules/@bracify/engine` を `$N` と `diff -r`。最後に `cd $W; rm -rf "${W:?}/z07"`（複製ごと捨てるので、戻す作業は無い） | 成功する。「配布物には入りません」と出る。差は 0（足した物が無く、改行も同じ） | 2.4, 6 |
| Z-08 | `grep -rlaiF "$C" "$N" "$T/LICENSE.txt" "$T/THIRD-PARTY-NOTICES.txt"`。`$HOME/` でも同じことをする | 0 件。`$HOME` が `/root` のように短いときは、当たった行を読み、パッケージに元からある文字（偶然の一致）なら合格。検査もそれで失敗しない（K-01） | 2.5、変更 1 |
| Z-09 | `find "$T" -type l -exec readlink -f {} +` と `ls -l "$EXE"` | 外を指すリンクが無い。実行権限がある | 2.3, 2.5 |
| Z-10 | `du -sh "$Z" "$T"` | zip は 170MB 以下、展開後は 400MB 以下 | 2.1 |
| Z-11 | `(cd "$N/node_modules/sqlite3" && find . -type f)` | `lib/` の中・`LICENSE`・`package.json`・`build/Release/node_sqlite3.node` だけ。`deps/`・`src/`・`binding.gyp` は無い | 2.4 |

## 4. 検査が違反を見つけること（K）

「違反」の欄を 1 つずつ `par try chk K-02a 'echo A=1 > "$Q/app/.env"'` の形で実行し、最後に `wait` する（ID は、同じ行の中を a・b・c… と分ける）。**「失敗」は、`rc` が 0 以外で、かつ、混ぜた物のパスか名前が `$W/log/<ID>.txt` にあること。** 別の理由で失敗したものは合格にしない。

| ID | 違反（1 つずつ） | 期待結果 |
|---|---|---|
| K-01 | 何も変えない（変更は `:`）。`CHOME=/root` でも（Linux で root のビルドと同じ） | 通る。`studio/publish.html` の入力例、`ssh2/lib` の開始行、`/root` という文字の偶然の一致を違反にしない |
| K-02 | `echo A=1 > "$Q/app/.env"` ／ 同じ物を `$Q/studio/`・`$Q/node_modules/express/` に | どれも失敗 |
| K-03 | `$Q/studio/data.db` ／ `$Q/app/a.log` ／ `$Q/app/id_rsa` ／ `$Q/studio/session.key` ／ `$Q/app/secrets.json` ／ `$Q/app/.npmrc` を作る | どれも失敗 |
| K-04 | `openssl genpkey -algorithm ed25519 > "$Q/node_modules/express/note.txt"` ／ RSA で同じこと ／ RSA の改行を CRLF にする | どれも失敗（拡張子でなく中身で見つける） |
| K-05 | `cp -r "$Q/node_modules/ms" "$Q/node_modules/extra-pkg"` ／ `rm -r "$Q/node_modules/bindings"` ／ `ms` の `package.json` の `version` を変える ／ `ms` を `$Q/app/node_modules/` へ移す | どれも失敗（余分・不足・版・場所） |
| K-06 | `rm "$Q/node_modules/@bracify/engine/server/auth.cjs"` ／ `$Q/app/main.js` に 1 行足す ／ `$Q/studio/x.html` を足す ／ `$Q/app/package.json` の `main` を変える | どれも失敗（不足・変更・余分） |
| K-07 | `mkdir "$Q/node_modules/ms/tests"` にファイルを 1 つ ／ `ln -s /etc/hosts "$Q/node_modules/ms/x"` | どれも失敗 |
| K-08 | `node_sqlite3.node` を `$Q/node_modules/ms/a.node` にも置く | 失敗 |
| K-09 | `$C` を `$Q/node_modules/ms/index.js` の末尾に足す。a: `printf %s "$C/x"` ／ b: `printf %s "${C//\//\\}"`（`\` 区切り）／ c: `printf %s "${C//\//\\\\}"`（`\\` 区切り）／ d: `printf %s "${C^^}"` ／ e: `iconv -t UTF-16LE <<< "$C/x"` | どれも失敗 |
| K-10 | a: `$C/x` を `node_sqlite3.node` の末尾に ／ b: `$M/THIRD-PARTY-NOTICES.txt` の末尾に ／ c: `CHOME=$H` を付けて、`$H/x` を `$Q/app/main.js` でなく `node_sqlite3.node` の末尾に足す | どれも失敗し、絶対パスの違反として出る |
| K-11 | `$C` の絶対パスを `$M/LICENSES.chromium.html` に足す | 絶対パスの違反にはならない（変更 1） |
| K-12 | ライセンスの 4 ファイルを 1 つずつ消す | どれも失敗 |
| K-13 | a: 違反を 2 つ（K-02 と K-05 の 1 つ目）同時に混ぜる ／ b: `fork k13` で `build.mjs` を `process.exit(0)`、`check.mjs` を `process.exit(1)` だけにして `npm run package` | a: 失敗し、両方の名前が出る ／ b: 0 以外で終わり、smoke に進まない |
| K-14 | a: `head -c 100000000 /dev/zero > "$Q/app/big.txt"; tr '\\0' A < "$Q/app/big.txt" > "$Q/app/a.txt"`（100MB の 1 行）／ b: `yes "$(printf 'A%.0s' {1..64})" > "$Q/app/b.txt"` を `head -n 1000000` で切ったもの | 5 分以内に終わり、余分なファイルとして失敗する（固まらない） |
| K-15 | `$Q/node_modules/sqlite3/` に `src/a.cc` ／ `binding.gyp` ／ `build/Release/x.txt` を足す | どれも失敗 |

## 5. 入れる規則と自動テスト（R）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| R-01 | `npm run test:package` | すべて成功。仕様 6 の「テスト」の項目がすべてある（テスト名を仕様と 1 つずつ照らす） | 6 |
| R-02 | `fork r02` で `npm uninstall socket.io -w gui --package-lock-only --ignore-scripts` → `git commit -am x` → `npm run package` | **警告**に `socket.io` の名前が出て、ビルドは成功する | 変更 2 |
| R-03 | 小さな lock の見本のテストを読み、実行する: 任意でない依存が lock に無い ／ 任意の依存が無い ／ 切った先がほかから到達できる ／ 依存が 1 つ増えた | 失敗 ／ 失敗しない ／ 残る ／ 入る | 2.4、変更 2 |
| R-04 | `fork r04`。`echo "require('socket.io')" >> gui/main.js` → コミット → `npm run test:package` → `git reset -q --hard HEAD~1`。`engine/server/index.cjs` に `require('node-addon-api')`、`import('tar')` でも同じことをする | どれも失敗し、名前が出る。足さなければ通る | 変更 3 |
| R-05 | 鍵の見本を `git -C $R grep -nE 'BEGIN .*PRIVATE KEY' -- scripts` で探す | 鍵の本体はリポジトリに無い（テストの中で作る） | 6 |
| R-06 | `git -C $R grep -n 'no-sandbox' -- . ':!docs/test-specs'` | 実際に使うのは `smoke.mjs` の Linux の分岐の中だけ。`release.yml`・`package.json`・gui・利用者向けの docs に無い | 変更 4 |
| R-07 | `git -C $R diff --stat 0c31a63 -- gui engine cli studio examples docs/ja/settings.md` と `package-lock.json` を見る | 変更は `gui/package.json`（道具と scripts だけ）の 1 つ。実行権限だけの変更も無い。Electron は 1 つの版に固定。利用者向けの新しい設定・環境変数も無い | 1, 4 |
| R-09 | Windows の長さの規則の自動テストを読み、実行する: フォルダ内の相対パスが 150 文字 ／ 151 文字 | 通る ／ 失敗し、そのパスが出る。Linux で実行しても確かめられる | 2.5 |

### #129 の前後どちらの gui でも作れること

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| R-08 | 前: Z-01 が通ること。後: `fork r08` の gui を形の違う見本に変えてコミットし、`npm run package`。見本は、`server.js`・`index.html`・`renderer.js` を消し、`main.js` を「`127.0.0.1` の空きポートで `path.join(__dirname,'..','studio','index.html')` を返し、`loadURL` で開く」10 行ほどにして、`ui/panel.js` を新しく足したもの | `scripts/package/` を直さずに build・check・smoke が通る。`app/ui/panel.js` が入り、消したファイルは無い | 2.2, 2.4, 6 |

## 6. Node.js の無い状態で動くこと（A）

`up` は PATH を空のフォルダにするので、`node` も `npm` も見つからない。

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| A-01 | `env -i PATH="$E" "$(command -v bash)" -c 'command -v node'`。`up` の後 `list` | `node` は無い。`最初` が出る。空白と日本語のフォルダでも動く | 6 smoke 1 |
| A-02 | `curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: text/html' --data-urlencode 'title=二件目' $B/_sys/data/memo.json` | `302` | 6 smoke 2 |
| A-03 | `down` → `up` → `list` → `down` | `二件目` と `最初` が両方ある。`$S/_sys/data.db` ができている | 6 smoke 2 |
| A-04 | `ELECTRON_RUN_AS_NODE=1` の実行ファイルに `-e` で、`$N/node_modules/ssh2` を読み `utils.generateKeyPairSync('ed25519')` を呼ぶ | 鍵ができる（切ったネイティブ部品が無くても動く） | 6 smoke 3 |
| A-05 | 同じ形で `@bracify/engine` の静的書き出しと、publisher が送るファイルの一覧を作る処理を動かす | 書き出した HTML に `最初` がある。送る一覧は HEAD の `package.json`（`ssh2` を除く）・`start.cjs`・`lib/`・`server/` と同じ | 2.2, 6 smoke 3 |
| A-06 | 下の「画面」を実行し、`$W/log/list.json` と `gui.txt` を見る | 「生きている」と出る。`type` が `page` で `url` と `title` のある画面が 1 つ以上。ログに `Uncaught Exception`・`Cannot find module`・`Failed to load URL` が無い | 6 smoke 4 |
| A-07 | `$W/log/gui.png` を見る | Launcher が、文字化けや空白の画面でなく表示される。「Start Server」は押さない（#129 待ち） | 6, 7 |
| A-08 | A-06 の後、`ls -A $W/ud/.config $W/ud/.config/@bracify` | `userData` は今までと同じ `.config/@bracify/gui`。`Bracify Studio` や `Electron` という名前のフォルダは無い | 2.2 |
| A-09 | 下の「ネット接続なし」を実行する | `最初` が出る（起動と表示に、ネット接続も外部のサービスも要らない） | 11 の 4 |

```bash
# 画面（A-06〜A-08）。--user-data-dir は付けない
mkdir -p $W/ud; busy 9333 || xvfb-run -a bash -c 'env -u XDG_CONFIG_HOME HOME="$W/ud" PATH="$E" "$EXE" --no-sandbox --remote-debugging-port=9333 > "$W/log/gui.txt" 2>&1 & p=$!
  sleep 20; kill -0 $p && echo 生きている; curl -s http://127.0.0.1:9333/json/list > "$W/log/list.json"; import -window root "$W/log/gui.png"; kill $p; wait $p'
# ネット接続なし（A-09）。自分の中だけの通信（lo）を動かしてから、起動と表示の両方を中で行う
unshare -rn bash -c 'python3 -c "import fcntl,socket,struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack(\"16sH14x\", b\"lo\", 65))"
  curl -s -m 5 https://github.com > /dev/null && echo "外につながっている（やり直す）"; up && list; down'
```

## 7. 壊れた Studio を smoke が見逃さないこと（S）

`try smk S-02 'rm "$Q/app/server.js"'` の形で 1 つずつ実行する（中身の検査は通さない。並列にしない）。S-02〜S-09 の「失敗」は、`rc` が 0 以外で、**失敗した確認（1〜4 のどれか）と、下の「理由」が出力から分かること**。消したファイルの名前が出る必要は無い。

| ID | 壊し方 | 期待結果 |
|---|---|---|
| S-01 | 何も壊さない（`smk "$Z"`） | `rc=0`。確認 1〜4 がすべて行われたと分かる |
| S-02 | `rm "$Q/app/server.js"`（プロセスは動き続けるが画面が無い） | 4 で失敗。理由: `Cannot find module`、または画面が出ないままの時間切れ |
| S-03 | `rm "$Q/app/index.html"`（画面のタイトルはファイル名で埋まる） | 4 で失敗。理由: `Failed to load URL` |
| S-04 | `app/main.js` の先頭に `throw new Error("x")` ／ 先頭に `process.exit(0)` | 4 で失敗。理由: `Uncaught Exception` か時間切れ ／ 途中終了 |
| S-05 | `app/main.js` を、画面を作らず待つだけの 1 行にする | 4 で失敗。理由: 約 60 秒で時間切れ。固まらない |
| S-06 | `app/main.js` の末尾に、画面が出た 2 秒後に `app.exit(0)` する行を足す | 4 で失敗。理由: 途中終了（表示の後の 5 秒も見ている） |
| S-07 | `rm "$Q/node_modules/sqlite3/build/Release/node_sqlite3.node"` ／ `rm -r "$Q/node_modules/bindings"` | どちらも 1 か 2 で失敗。理由: 保存できない、またはモジュールが読めない |
| S-08 | `rm -r "$Q/node_modules/ssh2"` ／ `rm "$Q/node_modules/@bracify/engine/server/static-build.cjs"` | 失敗。理由: 鍵を作れない（3）／ 起動できない（1）か、書き出せない・ファイルが足りない（3） |
| S-09 | `rm "$Q/node_modules/@bracify/engine/start.cjs"` | 1 で失敗。理由: エンジンが途中終了、または応答が無い |
| S-10 | S-01〜S-09 の前後で `ps -eo pid,args` を比べる。始める前に、関係の無い `sleep 9999 &` と別の Electron を動かしておき、最後に自分でその PID を止める | 自分が起動したものは、失敗のときも残らない。関係の無いプロセスは動いたまま |

## 8. 開発者の実データに触れないこと（D）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| D-01 | S-01 の後に `snap "$H" \| diff $W/log/home.0 -` | 差が無い（見本が同じ内容のまま、ファイルも増えない） | 6 |
| D-02 | S-02・S-05（失敗する場合）の後にも同じことをする | 差が無い | 6 |
| D-03 | A-01〜A-09 の後に `snap "$T" \| diff $W/log/t.0 -` | 差が無い（配布物の中には何も書かない） | 3 |
| D-04 | S-01 の前後で `ls -A $TMPDIR` と `git -C $C status --short` を比べる（ほかの項目を並列に動かさない） | 増えた物が無い。リポジトリに変更が無い | 6 |
| D-05 | 入れ替えの代わりに、`mkdir $W/new; unzip -q "$Z" -d $W/new`。`(T=$(ls -d $W/new/*); N=$T/resources; EXE="$T/Bracify Studio"; up && list; down)` | A-02 で保存した 1 件が残っている | 3 |
| D-06 | 2 節の最後の `real` の比較 | 差が無い（ビルドの中の smoke も、本物のホームに触れない） | 6 |

## 9. ライセンス表示（L）とワークフロー（W）

W は `$R/.github/workflows/release.yml` を読み、`python3` の `yaml.safe_load` でも構造を確かめる（`on` は `True` というキーになる）。

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| L-01 | `cmp "$T/LICENSE.txt" $C/LICENSE`。`ez=$(find ~/.cache/electron -name "electron-v45.8.2-linux-x64.zip" \| head -1)` として、`unzip -p "$ez" LICENSE \| cmp - "$T/LICENSE.electron.txt"`、`unzip -p "$ez" LICENSES.chromium.html \| cmp - "$T/LICENSES.chromium.html"` | どれも同じ内容（比べる相手は、ダウンロードした Electron の zip の中のファイル） | 2.2, 2.6 |
| L-02 | `$N` の全パッケージ（`@bracify/*` を除く）の名前と版を `THIRD-PARTY-NOTICES.txt` と照らす | 過不足が無い。1 件ごとに名前・版・ライセンス・全文がある。著者は package.json にあれば出る。`NOTICE*` があるものはそれも入る | 2.6 |
| L-03 | 本文のファイルが無い `agent-base`・`saxes` の項を見る | README の License の節か、ライセンス名・配布元（と、あれば著者）がある。空欄や `undefined` が無い | 2.6 |
| L-04 | `notices` のテスト: ライセンスの記載が無い ／ 許可した一覧に無い種類 | どちらも失敗し、パッケージ名が出る | 2.6 |
| W-01 | `on` を見る | タグ `v*` の push と `workflow_dispatch` だけ。`pull_request`・`pull_request_target`・ブランチの push が無い | 7 |
| W-02 | `permissions` を見る | 全体は `contents: read`。`contents: write` は release ジョブの 1 か所だけ。`secrets.` は無い（`github.token` だけ） | 7 |
| W-03 | `uses:` をすべて抜き出し、`git ls-remote https://github.com/actions/<名前> 'refs/tags/<版>*'` と比べる | すべて 40 桁の SHA。仕様 7 の表の版の SHA と一致する。版がコメントで読める | 7 |
| W-04 | ジョブを見る | test（`ubuntu-24.04`）→ build（`windows-2022`・`macos-15`・`macos-15-intel`、`fail-fast: false`）→ release。test で `npm test` と `npm run package` の両方。checkout に `persist-credentials: false`。`-latest` とキャッシュが無い。成果物の保存は 7 日 | 7 |
| W-05 | release ジョブを見る | タグの push のときだけ動き、手動では動かない（手動でタグを選んだときも）。checkout せず、リポジトリのコードを実行しない。`concurrency` がタグごと | 7 |
| W-06 | 下の「release ジョブ」で、`GH_STATE` を `none` ／ `draft` ／ `public` ／ `error` にして動かす | `none`（404）: `--draft --verify-tag` 付きの作成が 1 回 ／ `draft`: **作成は 0 回**（draft が二重にできない）で、添付だけ差し替え ／ `public`・`error`（404 以外の失敗）: 0 以外で終わり、作成・添付・変更が 0 回 | 7 |
| W-07 | 同じく `none` で、偽の zip を 3 つ ／ 2 つ ／ 4 つ置く | 3 つ: `SHA256SUMS.txt` に 3 行。同じフォルダで `sha256sum -c` が通り、添付は 4 つ。Linux の zip は付かない ／ 2 つ・4 つ: 0 以外で終わり、作成も添付も 0 回 | 2.1, 7, 8 |
| W-08 | `run:` の中の `${{` を探す。W-06 をタグ名 `v1";touch pwned;"`・`v1$(touch pwned)`・`v1 --latest` で動かす | `run:` に式が無く、タグ名は環境変数で渡り、引用符で囲まれている。`pwned` ができず、引数が増えない | 7 |
| W-09 | `fork w09` で、ワークフローと同じタグの渡し方で `npm run package`: `v9.9.9` ／ `timeout 20` を付けて `v<gui の version>`（ビルドは終わりまで待たない）。タグなしは Z-01 | 版の不一致で、ビルドの前に失敗し、両方の版が出る ／ 20 秒の間に版の不一致で止まらない ／ 成功 | 2.1 |
| W-10 | `fork w10` の `node_modules/electron/checksums.json` で `electron-v45.8.2-linux-x64.zip` の値を 1 文字変え、`mkdir $W/ec; electron_config_cache=$W/ec npm run package`（**本物の `~/.cache/electron` は消さない**）。値を戻してもう一度 | ダウンロードの後、チェックサムの違いで失敗する ／ 戻すと、その段階を通り過ぎる（そこで止めてよい） | 4 |
| W-11 | ワークフローの自動テストを、アクションを `@v7` に変える ／ `contents: write` を 2 か所にする ／ `pull_request` を足す、の 3 通りで動かす | どれも失敗する | 6 |

```bash
# release ジョブ（W-06〜W-08）。偽の gh は呼び出しを記録し、本物と同じく draft のタグ検索（releases/tags/…）に 404 を返す
mkdir -p $W/bin $W/rel; cat > $W/bin/gh <<'GH'
#!/bin/bash
printf '[%s]' "$@" >> "$GH_LOG"; echo >> "$GH_LOG"; a=" $* "; jq=.; t=${TAG_NAME:-v1}
for ((i=1;i<=$#;i++)); do case "${!i}" in --jq|-q) j=$((i+1)); jq=${!j};; esac; done
d=false; [ "$GH_STATE" = draft ] && d=true
r=$(jq -nc --arg t "$t" --argjson d $d '{id:1,tag_name:$t,tagName:$t,draft:$d,isDraft:$d,assets:[]}')
nf() { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
case "$a" in *" release create "*|*" release upload "*|*" release edit "*|*" release delete"*|*" -X "*|*" --method "*) exit 0;; esac
[ "$GH_STATE" = error ] && { echo 'gh: Server Error (HTTP 502)' >&2; exit 1; }
case "$a" in
  *releases/tags/*) [ "$GH_STATE" = public ] || nf; jq -r "$jq" <<< "$r";;
  *" release view "*) [ "$GH_STATE" = none ] && { echo 'release not found' >&2; exit 1; }; jq -r "$jq" <<< "$r";;
  *releases*|*" release list "*) [ "$GH_STATE" = none ] && r=; jq -rs "$jq" <<< "$r";;
esac
GH
chmod +x $W/bin/gh; python3 -c "import yaml,sys; print('\n'.join(s['run'] for s in yaml.safe_load(open(sys.argv[1]))['jobs']['release']['steps'] if 'run' in s))" $R/.github/workflows/release.yml > $W/rel.sh
# $W/rel に、ワークフローの download-artifact と同じ並びで偽の zip を置き、release ジョブの env と同じ名前の変数でタグ（v1）を渡す
(cd $W/rel && GH_STATE=draft GH_LOG=$W/log/gh.txt GH_REPO=x/y TAG=v1 PATH=$W/bin:$PATH bash -eo pipefail $W/rel.sh); echo "rc=$?"; cat $W/log/gh.txt; rm -f $W/log/gh.txt
```

## 10. 署名の場所（G）・docs（T）・既存の流れ（E）

| ID | 手順 | 期待結果 | 仕様 |
|---|---|---|---|
| G-01 | `sign.mjs` と、その呼び出し元を読む | 署名の処理は `sign.mjs` だけにあり、packager の後・zip の前に呼ばれる。Windows と Linux では何もしない | 10 |
| G-02 | macOS の分岐を読む | `.app` 全体へのアドホック署名の後に `codesign --verify --deep --strict`。失敗すればビルドも失敗。`strip -S` は署名の前。アプリの ID は `com.tri-comma.bracify-studio` | 2.4, 10 |
| G-03 | 証明書のための記述を見る | コメントで、足す場所（`osxSign`・`osxNotarize`・`windowsSign`）が分かる。空の変数・秘密の値の枠・ワークフローの入力は無い | 10 |
| T-01 | `docs/ja/install.md` を、仕様 9 の表の公式ページと並べて読む | 操作の順、ボタン名、約 1 時間、ログインパスワード、管理された PC の制限が公式資料と合う。公式ページへのリンクがある | 9 |
| T-02 | install.md（日英）で、署名が無いこと、Releases から自分でダウンロードしたものだけを開くこと、別の場所で手に入れたものは開かないこと、心配なときは無理に開かないこと、Apple が勧めていないことを探す | 前の 4 つは「はじめに」にあり、起動の手順より前。Apple の話は Mac の手順と同じ節にあり、公式ページへのリンクがある | 9 |
| T-03 | README（6 言語）と `docs/` で `xattr`・`spctl`・`Unblock-File`・`ターミナル`・`Terminal`、保護を「オフ・無効・切る」文を探す | 利用者の手順にコマンドが無い。Gatekeeper・SmartScreen・スマート アプリ コントロール・sandbox を切る案内が無い（「切らない」はよい） | 9 |
| T-04 | README（6 言語）と install.md（日英）の「Source code」の注意を見る | どれにも「Studio ではないので選ばない」とある。`Bracify-Studio-` の zip がまだ無いときと Linux は、ソースからの起動へ進める。版を固定した zip へのリンクが無い | 9 |
| T-05 | install.md を「IT に詳しくない利用者」として上から読む | zip の選び方の表が仕様 2.1 の名前と一致する。Windows は「すべて抽出」してから起動。arm64・x64 の知識が要らない。入れ替え・消し方・困ったときがあり、サイトを `Bracify-Studio-…` フォルダの中に作らないとある | 2.1, 3, 9 |
| T-06 | 日英の install.md・deployment.md・studio.md・README の目次を 1 節ずつ比べる | 同じ内容。「配布済みのインストーラーはありません」が残っていない | 9 |
| T-07 | deployment.md・CHANGELOG・CONTRIBUTING を読む | ソースからは Node.js 22.12 以上、公開先のサーバーは 20 以上のまま、最初の `npm start` で Electron をダウンロード、対応 OS は Windows 10・macOS 13 以降。CHANGELOG の Unreleased に日英である。SHA256 の一覧は任意で、署名の代わりではないとある | 4, 8, 9 |
| T-08 | 変えた `.md` のリンクとアンカーをすべて調べる（相対リンクは、ファイルと見出しがあるか。外部は `curl -sIL`） | 切れたリンクが 0 件。英語とほかの言語の README は `docs/en/install.md` へ | 9 |
| E-01 | 2 節の `npm ci` の記録を見る | 成功する。sqlite3 が Electron 用にビルドされる | 4 |
| E-02 | `fork e02; mkdir $W/ec2`。`electron_config_cache=$W/ec2 timeout 120 xvfb-run -a npm start -w gui -- --no-sandbox` を 2 回（root のため。利用者の手順ではない。**本物のキャッシュは消さない**） | 1 回目に Electron を `$W/ec2` へダウンロードし、Launcher のプロセスが動く。2 回目はダウンロードしない | 4 |
| E-03 | `fork e03; npm test` | 失敗 0。engine（2,780 件が目安）・examples（148 件が目安）・`test:package` の 3 つがすべて動く | 6 |
| E-04 | `cd $W/e03/engine && node --test tests/*.test.js`（すぐ下の 12 ファイルだけ） | 失敗 0。この書き方で今までどおり動く | 4 |
| E-05 | `gui/package.json` の `copy-engine`・`package*` と、`electron-packager`・旧 `electron-rebuild` を探す。`dist/` が無視されるかを `git check-ignore dist/package/x` で見る | 残っていない。無視される | 4, 6 |

## 11. この環境でできない確認（M。人が行う）

M-01・M-02 は、ワークフローが main に入った後か、試験用リポジトリ（この版を push した別のリポジトリ）で行う。M-03〜M-09 は、M-11 で試験用リポジトリに作った Release から**ブラウザで**ダウンロードした zip を使う（Actions の成果物は zip の形と警告の出方が違うため）。M-05・M-06・M-10・M-12 は #129 を入れた後に行う。結果（OS の版・日付・画面の画像）を #116 に書く。

| ID | 場所 | 手順 | 期待結果 |
|---|---|---|---|
| M-01 | main に入った後の Actions、または試験用リポジトリ | GitHub の Actions で release を「Run workflow」 | 4 つのビルドがすべて成功し、Windows・Mac 2 種の zip が成果物に残る。**Release は増えない** |
| M-02 | Actions の記録 | 各 OS の記録を読む | sqlite3 をその OS で作り、check と smoke が動いている（飛ばされていない）。パスの検査、Windows の 150 文字、macOS の `codesign` が通る |
| M-03 | Windows 10・11 | 試験用 Release から zip を取り、install.md のとおりに展開・起動 | 書いてあるボタンだけで起動する。日本語のボタン名（「すべて抽出」「詳細情報」「実行」）が文面と同じ。違えば docs を直す |
| M-04 | Mac（Apple シリコン・Intel、macOS 13 と最新） | 試験用 Release から zip を取り、install.md のとおりに | 「壊れているため開けません」が出ず、「このまま開く」で起動する。2 回目はダブルクリックだけで開く |
| M-05 | Node.js の無い **Windows 10、macOS 13（Apple シリコンと Intel の両方）** | サイトを新しく作り、サーバーを起動し、フォームで 1 件保存 → Studio を終了 → 開き直す | 保存した 1 件が残る（対応する最も古い OS で sqlite3 が動く）。**Start Server は #129 の後でだけ合格にできる** |
| M-06 | Windows と Mac | Studio から静的サイトの書き出しと、試験用サーバーへの公開 | どちらも終わりまで動く |
| M-07 | Windows と Mac | 日本語の利用者名の PC、空白と日本語のフォルダに展開 | 起動と保存ができる |
| M-08 | Windows と Mac | 試験用 Release に版の違う 2 つを用意し、古い版を install.md の手順で新しい版に入れ替える | サイト・履歴・Studio のデータが残る。Mac の警告が再び出るかを記録する |
| M-09 | 会社の管理下の PC、スマート アプリ コントロールが有効な Windows 11 | 起動してみる | 開けないとき、install.md の説明で理由が分かる |
| M-10 | #129 の gui と Electron 45（Linux でもよい） | #129 を入れた main で、この仕様書の 3〜8 節をもう一度。新しい画面を一通り操作 | 同じ結果。`scripts/package/` の手直しが要らない |
| M-11 | 試験用の複製リポジトリ | 版の違うタグ ／ 正しいタグ ／ 同じタグの再実行 ／ 公開した後の再実行 | 失敗 ／ draft に zip 3 つと `SHA256SUMS.txt` ／ 添付だけ替わる ／ 失敗し、公開済みの添付は変わらない |
| M-12 | 本番の Release の前 | #129 が main にあること、Electron のメジャーがサポート中か（<https://releases.electronjs.org/schedule>）、版と CHANGELOG を確かめてからタグを打つ | draft ができ、人が中身を見てから公開する |

## 12. concept.md の確認項目との対応

| 項目 | 確かめること | テスト ID |
|---|---|---|
| 1. HTML と画面だけで使えるか | ダウンロード・展開・起動だけで動き、Node.js もターミナルも要らない | A-01〜A-09, T-03, T-05, M-03〜M-05 |
| 2. 手順が「できること」に収まるか | Windows は収まる。**macOS は署名と公証が入るまで完全には「はい」でない**。そのことが #116 と PR に書いてあり、「署名なしの第一段階」と分かる | T-01, T-02, M-03, M-04, M-09 |
| 3. 新しい設定の行 | 新しい設定が無い | R-07 |
| 4. 外部サービスなしで動くか | 起動・保存に、アカウントもネット接続も要らない| A-01〜A-03, A-09, M-05 |
| 5. 安全な側に倒れるか | 混入・欠け・不一致で止まる。draft で止まる。保護を切る案内が無い | K-01〜K-15, W-01〜W-11, T-03 |
| 6. 特定の環境が前提でないか | Windows・macOS に配り、Linux はソースから使える | E-01, E-02, T-04, M-01 |
| 7. SSR と CSR で同じか | エンジンを変えていない | R-07, E-04 |

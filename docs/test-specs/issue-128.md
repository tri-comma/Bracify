# テスト仕様書: Studio の日本語表示と表示言語の切り替え（#128）

## 1. 目的と対象

Studio の画面・メニュー・メッセージが日本語でも英語でも正しく出て、日本語だけで最後まで使えること、利用者のサイトは何も変わらないことを確かめる。一緒に直した 2 点（数字の検証、新しく作る `_sys/.gitignore`）も対象にする。

- **期待結果のもと**: `docs/ja/` の `studio.md`（「表示言語」とデータ管理の決まり）、`settings.md`（「Studio 本体の設定」）、`studio-terms.md`、`data-transfer.md`、`project-structure.md`（「Git に入れないもの」）、`CHANGELOG.md`、issue #128。実装からは作っていない（URL・フォームの名前・ファイル名だけは、操作の入口としてコードで確かめた）。
- **対象外**: 日本語と英語のほかの言語。OS が出すファイル選択の画面と、ブラウザの部品が出す文（PC の言語になると決めたもの）。ログ（おもに英語と決めたもの）。どこからもリンクされない `studio/demo.html`。
- **言葉**: **基点**は、変更前の版（`258441a`）。**用語表**は、`docs/ja/studio-terms.md` の「画面とボタンの名前」。

## 2. 前提と動かし方

Linux、Node.js 20 以上、`npm ci` 済み、`xvfb-run`、`require('playwright')` で Chromium が使えること（使えなければ、`W` を作った後に `cd "$W" && npm i playwright && npx playwright install chromium`。全体に入れてあるなら `export NODE_PATH=$(npm root -g)`）。コマンドは bash。フォルダは動かし方ごとの一時フォルダ、ポートは空いているものを使い、終わりに自分の分だけを消すので、同時に動かせる。

```bash
set -eu
export R=/path/to/Bracify                       # 確かめる版
W=$(mktemp -d); export W BASE=$W/base; mkdir "$BASE"
git -C "$R" archive 258441a | tar x -C "$BASE"; mkdir "$BASE/node_modules"; ln -s "$R"/node_modules/* "$BASE/node_modules/"
rm "$BASE/node_modules/@bracify"; mkdir "$BASE/node_modules/@bracify"; ln -s "$BASE/engine" "$BASE/node_modules/@bracify/engine"   # 基点は、基点の engine を使う
awk '/^```js t128.cjs$/{f=1;next} /^```$/{f=0} f' "$R/docs/test-specs/issue-128.md" > "$W/t128.cjs"
run() { node "$W/t128.cjs" "$R" "$1" "${2:-ja}" > "$W/$1-${2:-ja}.log" 2>&1 & }
run flow ja; run flow en; run value; wait
run screens; run count; run scaffold; run same; wait
run git; run electron ja; wait; run electron en; wait
run number; wait                                # 時間を計るので、単独で動かす
run terms; wait                                 # ほかの動かし方が残した画面の文を使うので、最後に動かす
tail -qn 1 "$W"/*.log; grep -h -A2 '^NG' "$W"/*.log || true
```

どの行も `flow ja: 511 / 511 OK` の形で、2 つの数が同じになり、下の表の件数以上であること（少なければ、動いていない項目がある）。`NG` の行には、項目の ID、実際、期待が出る。全体で 2 分ほど。すべて終わったら `rm -rf "$W"`。

| 動かし方 | 確かめるもの | 3 節 | 件数 |
|---|---|---|---|
| `screens` | 全画面を、日本語と英語、幅 375px・480px・1280px で開く | S | 1932 |
| `flow ja`・`flow en` | 利用者の動線を、用語表の名前だけで押して最後まで | F・K | 511 ずつ |
| `electron ja`・`electron en` | 実際の Studio（`ja`・`en` は PC の言語） | E | 70・75 |
| `count` | 0・1・2・1,234 件の表示 | N | 750 |
| `value` | 値のエスケープ、URL の文、言語の POST の保護 | V・U・P | 450 |
| `scaffold` | 雛形 | C | 29 |
| `same` | サイト・プレビュー・CLI を基点と比べる | B | 137 |
| `number` / `git` | 数字の検証 / `.gitignore` | D / G | 53 / 14 |
| `terms` | 用語表・`docs/ja` と画面の一致 | T | 428 |

見た目を人が確かめるときは、`SHOTS=$W node "$W/t128.cjs" "$R" screens` で全画面の画像を保存する。

### 2.1 どの画面でも行う検査

`screens`・`flow`・`count`・`value` は、開いた**すべての画面**で次を確かめる（項目名の「lang」「{ } の残り」など）。

| ID | 確かめること | 期待結果 |
|---|---|---|
| A-01 | `<html lang>` | 日本語の表示で `ja`、英語の表示で `en` |
| A-02 | もう一方の言語の文 | 日本語の表示に、英単語が 3 つ以上続く文と、用語表の英語の名前（「Save」など、1 語でも）が無い。英語の表示に、かな・漢字が無い。利用者のデータ、パス、外部のプログラムが返した文、「Language / 言語」「日本語」は除く |
| A-03 | `{ }` の残り | 見える文・`placeholder`・`title`・`aria-label` に `{...}` が無い |
| A-04 | 切り替えの入口 | 「Language / 言語」のリンクが、どの画面にも同じ文字で見えている |
| A-05 | 幅 | 横にはみ出す要素（表の中のスクロールは除く）と、途中で切れたボタン・見出しが無い |
| A-06 | 折り返し | 4 文字以上のボタン・見出し・表の文が、1 文字ずつの縦の並びにならない。上部メニューの項目は、日本語の表示ではどれも 1 行に収まり、英語の表示では語の途中で折れない |
| A-07 | スクリプト | 値に入れたスクリプトが動かない |

## 3. 項目

### 3.1 全画面（S）

| ID | 手順 | 期待結果 |
|---|---|---|
| S-01 | 一覧、新しく作る、言語、プロジェクト（ふつう・一覧に無い・フォルダが無い）、一覧から外す、データ管理、種類（1 ページ目・検索 0 件・2 ページ目・パスワードの項目）、バックアップ、復元、フィード、設定、公開、書き出しを、日英・3 つの幅（スマートフォン、アプリの窓の最小、広い窓）で開く | どれも 200 で、A-01〜A-07 |
| S-02 | 特別な状態: ファイルとデータの食い違い、データにだけある変更、そろっている、取り込みの確認（すべて置き換える）、取り込みの誤り、取り込み中、確認の期限切れ、破損したバックアップ、壊れたデータ、開けないデータ | 同じ |
| S-03 | フォルダを選ぶ画面が無いとき（ブラウザで開いたとき）の、一覧・新しく作る・プロジェクト・書き出し | 同じ。パスの欄と「作る」が出る |

### 3.2 利用者の動線（F）

`flow` は、はじめに「Language / 言語」から言語を選び、あとは用語表の名前のボタンとリンクだけを押す。エラーの行は、画面にその言語の文が出ること（`?error=` が URL にあるだけでは足りない）。

| ID | 手順 | 期待結果 |
|---|---|---|
| F-01 | 英語の画面で「Language / 言語」→ 言語のボタン | その場で変わり、変わったことを知らせる |
| F-02 | 「新しく作る」→ 名前 →「作る場所を選ぶ」→ 選ぶのをやめる | 何も作らない |
| F-03 | 名前を `a/b` にする | エラーの文 |
| F-04 | 「店の名前」で作る | フォルダと `index.html` ができて知らせが出る。`index.html` の `lang` と文は表示言語。選ぶ画面の見出しとボタン「ここに作る」も表示言語 |
| F-05 | 「フォルダを開く」でホームを選ぶ | エラーの文。選ぶ画面のボタンは「開く」 |
| F-06 | もう一覧にあるフォルダを開く | 二重に登録せず、知らせが出る |
| F-07 | 「ファイルを表示」 | `index.html` を示す |
| F-08・F-09 | 「プレビューを開始」→「プレビューを開く」→ 一覧 →「プレビューを停止」 | サイトが開く。起動中・停止中の画面が A-01〜A-07 |
| F-10 | 「名前」「ポート」を変えて「保存」 | 知らせが出る |
| F-11〜F-14 | 「データ」→ 種類（0 件）→ 必須を空にして「登録」、小さすぎる数で「登録」→ 正しく「登録」→「編集」→「保存」 | 誤りは 2 つともエラーの文。正しいものは入り、直した値が出る |
| F-15 | 「CSV で書き出す」「JSON で書き出す」 | ファイルが保存され、値が入っている |
| F-16 | 誤りのある CSV、読めない JSON で「ファイルを確認」 | 理由が出て、「取り込む」は出ない |
| F-17・F-18 | 直した CSV →「同じ id のレコードを更新」→「結果を表示し直す」→「取り込む」→「レコードを表示」 | 終わりの知らせが出て、値が変わっている |
| F-19・F-20 | 「削除」→「バックアップ」→「バックアップを作る」 | 0 件になる。一覧に「取り込みの前」があり、作った知らせが出る |
| F-21〜F-23 | 「復元...」→ 種類を選ばずに「復元する」→ 選んで「復元する」→「削除...」→「このバックアップを削除」 | 選ばないときはエラーの文。戻した知らせが出て、データ管理の件数が 1 に戻る |
| F-24 | 「一覧・編集ページを作る」を 2 回、「受信一覧のページを作る」 | 1 回目は作る。2 回目はエラーの文 |
| F-25〜F-27 | 「設定」で、`maxLimit` に -1、短い管理者パスワード、大きすぎるアップロードの上限 → 正しい値で「保存」 | 誤りは 3 つともエラーの文。正しい値は知らせが出て保存される |
| F-28〜F-31 | 「公開」（SSH は `fake-ssh.cjs` の模擬）。パスワード無し → 違うパスワード → 正しいパスワード →「サーバーの記録を消す」 | 前の 2 つはエラーの文。進み具合の行と、終わりの文が表示言語 |
| F-32・F-33 | 「静的サイトとして書き出す」。プロジェクトの中を指す →「選ぶ...」→ 別のフォルダで「書き出す」 | エラーの文 → 書き出した知らせとファイル |
| F-34・F-35 | 「フォルダを変更」→「一覧から外す」→ 確認の画面で「一覧から外す」 | 選ぶ画面のボタンは「このフォルダを使う」。外した知らせが出て、フォルダは残る |

### 3.3 言語の決まり方・保存・切り替え（K・E・P）

| ID | 手順 | 期待結果 |
|---|---|---|
| K-01 | `node --test engine/tests/studio/studio_texts.test.js` の「the language of the computer, and the one that was chosen」 | `ja-JP`・`ja`・`JA_jp` は日本語、`en-GB`・`fr-FR`・空は英語。選んだ言語が PC の言語より先 |
| K-02 | もう一方の言語にしてから、言語の名前だけを見て戻す（`flow`） | 「日本語」「English」がどちらの表示でも同じ文字で出て、戻せる。今の言語に印（`aria-pressed`）が付く |
| K-03 | 知らない値・壊れた値が保存されているとき（`studio_language.test.js`「choosing a language: it is saved …」） | PC の言語になる |
| K-04・K-05 | 言語を選んだあとの、Studio の `data.db`、プロジェクトのフォルダ、公開で送ったもの、書き出したもの（`flow`） | `data.db` だけにある。ほかのどれにも入らない |
| K-06 | `docs/ja/settings.md` の「Studio 本体の設定」を読む | 「Studio の表示言語」の行に、画面・既定値（PC の言語。日英のほかは英語）・環境変数なしが書いてあり、K-01〜K-05 と合う |
| K-07 | 公開した後で言語を変え、公開の画面を開く（`flow`） | 前の公開の進み具合は、公開したときの言語のまま |
| P-01 | ほかのサイトのページと、`Origin` が違うフォームから、言語の POST を送る | 403。言語は変わらない |
| P-02・P-03 | 別の名前の `Host` で送る。GET で開く | 403。GET では変わらない |
| P-04 | `language` が無い・空・`fr`・`JA`・`__proto__` など | 言語の画面に戻り、エラーを出す（送った値は出さない）。変わらない |

`electron` は、実際の Electron を新しいホームで起動する（`engine/tests/helpers/electron_hook.cjs` が、PC の言語とダイアログの答えを差し替える）。

| ID | 手順 | 期待結果 |
|---|---|---|
| E-01 | 壊れた一覧で起動 →「ログを表示」→「新しい一覧で始める」→ 以前の一覧を取り込めない →「取り込まずに始める」→ 新しく作る → プレビュー → もう一方の言語へ → 公開の途中に窓を閉じる →「続ける」→ 閉じる →「終了」 | 最後まで動き、正しく終わる（終わりの番号が 0） |
| E-02 | そのときのダイアログ 5 つ | 文とボタンが、はじめの 3 つは PC の言語、切り替えたあとの 2 つは選んだ言語。ボタンの名前は用語表のとおり |
| E-03 | アプリのメニュー（起動した後と、言語を変えた後） | 用語表の名前。変えるとすぐに変わる。もう一方の言語の項目が残らない |
| E-04 | フォルダを選ぶ画面の見出しとボタン、メニューの「ドキュメント」「ログを表示」 | 表示言語。ドキュメントは、日本語なら `docs/ja`、英語なら `docs/en` を開く |
| E-05 | もう一度起動 →「この PC の言語に合わせる」 | 選んだ言語とプロジェクトの一覧が残っている。押すと PC の言語に戻る |
| E-06 | 合わせたまま、PC の言語を変えて起動（フランス語を含む） | 新しい PC の言語になる。フランス語なら英語 |
| E-07 | データの場所に書けない状態で起動 →「もう一度試す」→「終了」 | PC の言語で理由とボタンを出し、もう一度試すとまた聞く。「新しい一覧で始める」は出ない |
| E-08 | メニューの項目とショートカットを、基点の英語のメニューと比べる | 同じ |

### 3.4 件数と値（N・V・U）

| ID | 手順 | 期待結果 |
|---|---|---|
| N-01 | 0・1・2・1,234 件のデータで、データ管理、種類、食い違い、取り込みの確認（追加・置き換え・誤り）、バックアップ、復元、書き出しを日英で開く | 英語は `1 record`・`0 records`・`2 records` の形で、`1 records`・`file(s)` が無い。日本語は「1 件」「ファイル 1 個」の形で、英語の単位が混ざらない |
| N-02 | 1,234 件の文 | 文の中の件数は `1,234`（日英とも） |
| V-01 | プロジェクトの名前とフォルダ、項目の名前、レコードの値と `id`、取り込むファイルの名前、フィードの中身、検索の言葉に、タグ、`{t.project.start}`、`{project.path}`、`$&`、`{?project}` を入れ、12 の画面を日英で開く | 書いた文字のまま出る。タグにならず、展開もされず、スクリプトも動かない |
| U-01 | 第三者が作った URL: 14 の画面で、`error`（印なし・違う印・2 つ）、`notice`、`scaffolded`、`exported`、`inbox`、`done`、`saved`、`mail`、`entity` に任意の文を入れる | その文が画面のどこにも出ない |
| U-02 | Studio の操作で出たエラーの画面を、再読み込みする | 同じ文が出る |
| U-03 | U-02 の URL の、文だけを差し替える | 出ない |

### 3.5 雛形（C）と、変わらないもの（B）

| ID | 手順 | 期待結果 |
|---|---|---|
| C-01 | 日本語の表示では英語のフォーム、英語の表示では日本語のフォームのプロジェクトで、一覧・編集・受信一覧のページを作る | `lang` は、フォームのページではなく表示言語 |
| C-02 | 言語を変えて、もう一度作る | エラーになり、もうあるページは 1 バイトも変わらない |
| C-03 | プレビューで、作ったページから登録・編集・削除する | 日英とも動く |
| C-04・C-05 | 受信一覧、一覧、編集を幅 375px で開く | 名前は用語表のとおり。もう一方の言語の文と `{ }` が残らない |
| C-06 | 英語のフォームから英語で作った 3 ページを、基点が作ったものと比べる | 同じ |
| B-01 | PC の言語も、保存した表示言語も日本語にして、サイト（`bracify-books` と、日英のフォーム、管理者ページ、壊れたページ）を本番と開発で動かし、基点と比べる: ページ、404、ログイン、`?error=`、フォームと JSON の送信（誤り 7 とおりと、正しいもの）、ログ | 時刻・ポート・使い捨ての印のほかは、すべて同じ。Studio の画面と言語の POST は、サイトには無い |
| B-02 | CLI で書き出す。読めないページがあるときも | 終わりの番号、表示する文、書き出したファイルが、基点と同じ |

### 3.6 数字の検証（D）、`.gitignore`（G）、用語と文書（T）

| ID | 手順 | 期待結果 |
|---|---|---|
| D-01 | 9 種類の文字の、長さ 0〜6 のすべての並び（597,871 とおり）を判定する | 基点と、1 つも違わない |
| D-02 | 数・日付・時刻・日時・月・週・メール・URL・電話・文章の欄に、6 万文字の値を 5 種類ずつ送る | どれも 1 秒より前に返る |
| G-01 | 新しいプロジェクトで、メールのパスワードを保存し、プレビューからファイルを送り、バックアップを作って、`git add -A` | Git に入るのは、ページ、`_sys/.gitignore`、`_sys/settings.json`、`_sys/data/*.json` だけ |
| G-02 | `git check-ignore` で、`data.db`（`-wal`・`-shm`・`-journal` も）、`uploads/`、鍵、パスワード、記録、フィード | すべて除外される |
| G-03 | 以前の内容の `_sys/.gitignore` があるプロジェクトで、G-01 と同じ操作 | `.gitignore` は 1 バイトも変わらない |
| T-01 | 用語表のすべての名前（日英）を、ほかの動かし方で実際に見えた文と比べる | すべて、その言語の画面・ダイアログ・メニューに、同じ文字で出ている |
| T-02 | `docs/ja` が「…」を押す・選ぶ・「設定画面の「…」」と書いた名前 | すべて、日本語の画面に出ている |
| T-03 | `docs/ja` に、英語の画面の名前が残っていないか | 残っていない（用語表は除く） |

### 3.7 自動テストで足りるもの

| ID | 確かめること | テスト |
|---|---|---|
| R-01 | 日英でキー・値の名前・複数形がそろう。画面とコードに直書きの文が無い。使わない文が無い | `engine/tests/studio/studio_texts.test.js` |
| R-02 | 保存できないときのエラー、長い文の切り方、すべてのフォームのエラーが画面に届くこと | `engine/tests/studio/studio_language.test.js` |
| R-03 | フィードと公開先が返した、Bracify 自身の文が表示言語になり、外部の文はそのまま | `studio_texts.test.js`「what a preview, a published site and a server write …」 |
| R-04 | Mac のメニューの中身 | `engine/tests/studio/studio_app.test.js`「Electron: a Japanese computer: …」 |
| R-05 | 数字・`.gitignore` の判定の表 | `number_check.test.js`、`sys_gitignore.test.js`（`engine/tests/server/`） |
| R-06 | 運営者への通知と自動返信のメールの文が、フォームのページの言語のまま | `notify_unit.test.js`、`notify_flow.test.js`（`engine/tests/server/`） |

| ID | 手順 | 期待結果 |
|---|---|---|
| R-10 | リポジトリの直下で `npm test` | 失敗 0 |
| R-11 | `cd engine && node --test tests/*.test.js` | 失敗 0 |
| R-12 | `npm run package`（2 分ほど。`$TMPDIR` が長いと Electron を起動できないので、`TMPDIR=/tmp` で動かす） | 「Smoke test passed」で終わる |
| R-13 | `unzip -l dist/package/*.zip \| grep -E 'studio-i18n\|language.html'` | `en.cjs`・`ja.cjs`・`index.cjs`・`studio/language.html` が入っている |

## 4. リリース前に人が見る項目

Linux では確かめられないもの。Windows 11 と macOS の実機で、配布物の zip から起動する。

| ID | 手順 | 期待結果 |
|---|---|---|
| H-01 | OS の表示言語が日本語・英語・そのほかのとき、それぞれはじめて起動する | 日本語・英語・英語 |
| H-02 | macOS: アプリ名・編集・表示・ウィンドウ・ヘルプのメニューを日英で開き、コピー・貼り付け・終了のショートカットを使う | 選んだ言語の名前。ショートカットが動く。OS が足す項目は PC の言語でよい |
| H-03 | 「作る場所を選ぶ」「フォルダを開く」「選ぶ...」で、OS のフォルダを選ぶ画面を開く | 見出し（macOS は説明文）とボタンが表示言語。ほかの部分は PC の言語でよい |
| H-04 | 日本語の画面を、窓を最小の幅にして見る。Windows の拡大率 100% と 150% | 文字化け・重なり・切れたボタンが無い。日本語の書体が読みやすい |
| H-05 | 起動できないときのダイアログと、公開の途中で閉じたときのダイアログ | 日本語の文とボタンが切れずに出る |
| H-06 | 言語を変えて、Studio を新しい版のフォルダに入れ替えて起動する | 選んだ言語とプロジェクトの一覧が残る |
| H-07 | 日本語の画面を、実際に使う人が F の動線で操作する | 説明を聞かずに、公開か書き出しまで進める |

## 5. スクリプト

```js t128.cjs
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net'), { spawn, spawnSync, execFileSync } = require('child_process');
const [, , R, MODE, L = 'ja'] = process.argv, { W, BASE } = process.env, say = console.log.bind(console), src = (f) => fs.readFileSync(R + '/' + f, 'utf8');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 't128-'))), closers = [() => fs.rmSync(TMP, { recursive: true, force: true })];
let n = 0, ng = 0; const ok = (id, good, got = '') => { n++; if (!good) { ng++; say(`NG ${id}\n   実際 ${String(got).slice(0, 400)}`); } }, same = (id, got, want) => ok(id, got === want, `${got}\n   期待 ${want}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const v = await Promise.resolve().then(f).catch(() => 0); if (v) return v; } throw new Error('時間切れ: ' + f); };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); }, files = (d, b = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name), b) : [path.relative(b, path.join(d, e.name))])).sort();
// 用語表: 日本語の名前 → 英語の名前。T() は、今の言語での名前
const ROWS = src('docs/ja/studio-terms.md').split('## 画面とボタンの名前')[1].split('\n').filter((l) => /^\| (?!日本語の)/.test(l)).flatMap((l) => { const [, a, b] = l.split('|').map((c) => c.trim()); return a === 'Language / 言語' ? [[a, b]] : a.split(' / ').map((x, i) => [x, b.split(' / ')[i]]); });
const TERM = new Map(ROWS.reverse()); let lang = L; const T = (ja) => { if (!TERM.has(ja)) throw new Error('用語表に無い: ' + ja); return lang === 'ja' ? ja : TERM.get(ja); };
const seen = { ja: new Set(), en: new Set() }, OTHER_NAMES = { ja: new Set([...TERM.values()].filter((x) => !TERM.has(x))), en: new Set([...TERM.keys()].filter((x) => ![...TERM.values()].includes(x))) };
// 画面 1 つの共通の検査。visible: 見えている文字。own: 日本語（英語）の表示でも残ってよい、利用者のデータと名前
const OWN = [/Bracify Studio|BEGIN OPENSSH PRIVATE KEY|Language \/ 言語|日本語/g, /[\w./\\:-]*[\\/][^ 「」、。"]*/g, /-----|&?_[a-z]+/g];
const look = async (p, id, own = /$^/g) => {
  await p.waitForLoadState('load'); await p.waitForTimeout(120);
  const v = await p.evaluate(() => { const out = [], w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const e = w.currentNode.parentElement; if (/^(SCRIPT|STYLE)$/.test(e.tagName) || (e.closest('body') && !e.closest('option') && !e.checkVisibility())) continue; const s = w.currentNode.data.replace(/\s+/g, ' ').trim(); if (s) out.push(s); }
    for (const e of document.querySelectorAll('[placeholder],[title],[aria-label],[alt]')) for (const a of ['placeholder', 'title', 'aria-label', 'alt']) if (e.getAttribute(a)) out.push(e.getAttribute(a));
    const wide = [...document.querySelectorAll('body *')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > innerWidth + 1).filter((e) => { for (let x = e; x; x = x.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(x).overflowX)) return false; return true; }).map((e) => e.tagName + ' ' + e.textContent.trim().slice(0, 30));
    const cut = [...document.querySelectorAll('button, .btn-primary, .btn-secondary, nav a, label, th')].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent.trim());
    const tall = [...document.querySelectorAll('button, .btn-primary, .btn-secondary, th, td > span, label')].filter((e) => e.checkVisibility()).map((e) => { const g = document.createRange(); g.selectNodeContents(e); const b = g.getBoundingClientRect(), f = parseFloat(getComputedStyle(e).fontSize); return [e.textContent.trim(), b.width / f, b.height / f]; }).filter(([x, w, h]) => x.length > 3 && w < 2 && h > 5).map(([x]) => x);
    const nav = [...document.querySelectorAll('nav a')].flatMap((e) => [...e.firstChild.data.matchAll(document.documentElement.lang === 'ja' ? /.+/g : /\S+/g)].filter((m) => { const g = document.createRange(); g.setStart(e.firstChild, m.index); g.setEnd(e.firstChild, m.index + m[0].length); return new Set([...g.getClientRects()].map((b) => Math.round(b.top))).size !== 1; }).map((m) => m[0]));
    return { out, wide, cut, tall, nav, lang: document.documentElement.lang, link: [...document.querySelectorAll('a[href="/language.html"]')].some((a) => a.checkVisibility() && a.textContent === 'Language / 言語'), x: window.__x || 0 }; });
  const text = v.out.join('\n'), rest = [own, ...OWN].reduce((s, re) => s.replace(re, '|'), text), at = `${id} ${lang} ${p.viewportSize().width}px`;
  same(`${at} lang`, v.lang, lang); ok(`${at} 切り替えのリンク`, v.link); same(`${at} 実行されたもの`, v.x, 0);
  ok(`${at} { } の残り`, !/\{[^}\n]*\}/.test(text.replace(own, '|')), /.*\{[^}\n]*\}.*/.exec(text));
  const other = lang === 'ja' ? /[A-Za-z']{2,}(?:[,;]? [A-Za-z']{2,}){2,}/.exec(rest) : /.*[ぁ-んァ-ヶ一-龠]{2,}.*/.exec(rest);
  const names = v.out.filter((s) => OTHER_NAMES[lang].has(s)); ok(`${at} もう一方の言語の文`, !other && !names.length, other || names.join(' | ')); ok(`${at} 横のはみ出し`, !v.wide.length, v.wide.slice(0, 4).join(' | ')); ok(`${at} 切れた文字`, !v.cut.length, v.cut.join(' | ')); ok(`${at} 1 文字ずつの折り返し`, !v.tall.length, v.tall.join(' | ')); ok(`${at} 上部メニューの折り返し`, !v.nav.length, v.nav.join(' | '));
  v.out.forEach((s) => seen[lang].add(s)); return text; };
const press = async (p, ja, kind) => { const name = T(ja), hit = (k) => p.getByRole(k, { name, exact: true }).locator('visible=true').first(), b = kind ? hit(kind) : hit('button').or(hit('link')).first(); await b.click({ timeout: 8000 }); await p.waitForLoadState('load'); await p.waitForTimeout(150); };
const error = (p) => p.locator('.message-error, [style*="ef4444"]').locator('visible=true').allInnerTexts().then((a) => a.join('\n'));
const good = (p) => p.locator('.message-ok, [style*="22c55e"]').locator('visible=true').allInnerTexts().then((a) => a.join('\n'));
const jaText = (s) => (lang === 'ja' ? /[ぁ-ん]/.test(s) : /^[^ぁ-ん]*[a-z]{3}/.test(s));
let chromium; const browser = async () => { if (!chromium) { chromium = await require('playwright').chromium.launch(); closers.unshift(() => chromium.close()); } return chromium; };
const tab = async (width = 1280) => { const p = await (await browser()).newPage({ viewport: { width, height: 900 }, acceptDownloads: true }); p.setDefaultTimeout(8000); await p.addInitScript(() => { window.alert = () => { window.__x = 1; }; }); return p; };
const studio = async (root = R) => { const s = await require(root + '/engine/tests/helpers/transfer.cjs').startStudio(); closers.unshift(async () => { await s.stop(); await require(root + '/engine/tests/helpers/studio.cjs').removeTempDirs(); }); return s; };
const choose = async (s, l) => { lang = l; const r = await s.post('/_sys/studio/language', { language: l }); if (r.error) throw new Error(r.error); };
const FORM = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>s</title><link data-t-source="news" href="@@FEED@@"><script src="bracify.js"></script></head><body><form method="POST" action="/_sys/data/items.json"><label for="a">題</label><input id="a" name="title" required maxlength="20"><input name="n" type="number" min="1"><input type="date" name="d"><select name="kind"><option>a</option><option>b</option></select><input type="checkbox" name="on"><textarea name="memo"></textarea><input type="file" name="photo"><button>送る</button></form>
<form method="POST" action="/_sys/data/users.json"><input name="name"><input type="password" name="pw"></form></body></html>`;
const MINE = /getaddrinfo[^\n]*|電話番号|暗証番号|あたらしい|佐藤|店の名前|題|送る|ほかの[^\n]*/g, listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => { closers.unshift(() => { s.closeAllConnections(); s.close(); }); r(s.address().port); }); });
const M = {};

// S: 全画面を、両方の言語と 3 つの幅で開く（480px は、アプリの窓の最小の幅）
M.screens = async () => { const s = await studio(), p = await s.project({ 'index.html': FORM.replace('@@FEED@@', 'https://feeds.example/rss.xml'), 'admin.html': '<html><head><meta name="bracify-access" content="admin"></head><body>x</body></html>', '.htaccess': 'x' }, { items: [{ id: '1', title: 'one', n: 5, 電話番号: '03', 暗証番号: '1' }, { id: '2', title: 'two' }], users: [{ id: '1', name: 'k', pw: 'x' }] });
  write(p.dir + '/_sys/data/pages.json', '[{"id":"a","x":1}]'); await p.own((m) => m.find('pages', {})); await p.own((m) => m.save('pages', 'b', { x: 2 }));
  const [own, used, wrong] = await Promise.all([1, 2, 3].map(() => s.project({ 'index.html': FORM, '_sys/data/pages.json': '[{"id":"a","x":1}]' }, { items: [{ id: '1', title: 'one' }] }))); for (const x of [own, used]) { await x.own((m) => m.find('pages', {})); await x.own((m) => m.save('pages', 'b', { x: 2 })); }
  const kept = await s.project({ '_sys/data/notes.json': '[{"id":"a","x":1}]' }); await kept.own((m) => m.find('notes', {}));
  write(p.dir + '/_sys/protection.json', JSON.stringify({ today: { rate: 1 }, total: { rate: 2, honeypot: 1, tooFast: 1, token: 1, cap: 1, size: 1 }, nearCap: { items: { count: 9, cap: 10 } } }));
  const { name } = await p.backup(); await p.put('items', Array.from({ length: 60 }, (_, i) => ({ id: `x${i}`, title: `t${i}` })));
  const a = await p.check('items', 'id,title,n,d,あたらしい\r\n1,uno,7,2026-01-02,x\r\n9,new,3,,y\r\n', { mode: 'replace' }), e = await wrong.check('items', 'id,title,n\r\n1,,x\r\n1,b,0\r\n', {}), run = await used.check('items', 'id,title\r\n7,z\r\n', {}); s.server.studioData.transfer.waiting.get(run.mark).state = 'running';
  const { expect } = await used.source('sync', '&entity=pages').then((x) => ({ expect: x.dataHash })); await s.post(`/_sys/studio/records/sync?project=${used.id}&entity=pages`, { use: 'file', expect }); const b2 = await used.backup(); fs.writeFileSync(`${used.dir}/_sys/backups/${b2.name}`, 'x'); const shut = await s.project({ 'index.html': FORM }); fs.mkdirSync(shut.dir + '/_sys/data.db', { recursive: true });
  const h = await s.project({ 'index.html': FORM }, { items: [{ id: '1', title: 'a' }] }); await h.backup(); fs.writeFileSync(h.dir + '/_sys/data.db', 'x'.repeat(9000)); const gone = await s.project(); fs.rmSync(gone.dir, { recursive: true }); fs.writeFileSync(p.dir + '/_sys/data/pages.json', '[{"id":"a","x":5}]');
  await s.post(`/_sys/studio/feeds/refresh?project=${p.id}&url=${encodeURIComponent('https://feeds.example/rss.xml')}`); const q = `project=${p.id}`, E = `/data/entity.html?${q}&entity=`;
  const urls = { 一覧: '/index.html', 外した後: '/index.html?notice=removed', 新規: '/new.html', 言語: '/language.html', プロジェクト: `/project.html?id=${p.id}`, 無いプロジェクト: '/project.html?id=none', フォルダ無し: `/project.html?id=${gone.id}`, 外す: `/remove.html?${q}`, データ: `/data/index.html?${q}`, 種類: E + 'items', 検索: E + 'items&q=zzz', 二頁目: E + 'items&page=2', 食い違い: E + 'pages', ファイルに無い変更: `/data/entity.html?project=${own.id}&entity=pages`, 取り込み中: run.address, 使う前と破損: `/data/backups.html?project=${used.id}`, 開けないデータ: `/data/index.html?project=${shut.id}`, 開けない種類: `/data/entity.html?project=${shut.id}&entity=items`, そろう: `/data/entity.html?project=${kept.id}&entity=notes`, パスワード: E + 'users', 取り込み: a.address, 取り込みの誤り: e.address, 期限切れ: `/data/import.html?${q}&entity=items&import=gone`,
    控え: `/data/backups.html?${q}`, 復元: `/data/restore.html?${q}&backup=${name}`, フィード: `/data/feed.html?${q}&url=${encodeURIComponent('https://feeds.example/rss.xml')}`, 設定: `/settings.html?${q}`, 公開: `/publish.html?${q}`, 書き出し: `/export.html?${q}`, 壊れたデータ: `/data/index.html?project=${h.id}`, 壊れた控え: `/data/backups.html?project=${h.id}` }, { chooseFolderHandler } = s.server;
  for (const l of ['ja', 'en']) { await choose(s, l); await Promise.all([375, 480, 1280].map(async (w) => { const t = await tab(w); for (const [id, url] of Object.entries(urls)) { ok(`S ${id} ${l} 応答`, (await t.goto(s.base + url)).ok()); if (id === '種類') await t.locator('summary').first().click(); await look(t, 'S ' + id, MINE); if (process.env.SHOTS) await t.screenshot({ path: `${process.env.SHOTS}/${l}-${w}-${id}.png`, fullPage: true }); } }));
    s.server.setChooseFolderHandler(null); const t = await tab(); for (const u of ['/index.html', '/new.html', `/project.html?id=${p.id}`, `/export.html?${q}`]) { await t.goto(s.base + u); await look(t, 'S ブラウザで開いた ' + u.split('?')[0], MINE); } s.server.setChooseFolderHandler(chooseFolderHandler); } };

// F: 利用者の動線を、用語表の名前だけで押して、最後まで
M.flow = async () => { const s = await studio(), p = await tab(), dir = TMP + '/sites', look1 = (id) => look(p, 'F ' + id, MINE), click = (ja, k) => press(p, ja, k); fs.mkdirSync(dir);
  const { createFakeSsh, createKeyStore } = require(R + '/engine/tests/helpers/fake-ssh.cjs'), fake = createFakeSsh({ password: 'himitsu-128' }), publisher = require(R + '/engine/server/publish/publisher.cjs');
  s.server.studioData.publishImpl = (o) => publisher.publish({ ...o, transport: fake.transport, keyStore: createKeyStore(), enginePath: R + '/engine' });
  await p.goto(s.base); lang = 'en'; await look1('はじめ'); await p.getByRole('link', { name: 'Language / 言語', exact: true }).click(); await p.getByRole('button', { name: L === 'ja' ? '日本語' : 'English', exact: true }).click(); await p.waitForTimeout(300); lang = L; await look1('言語'); ok('F-01 変わった知らせ', jaText(await good(p)), await good(p));
  const fails = async (id) => { const t = await error(p); ok(id + ' エラーの文', t && jaText(t), t || '文が無い'); await look1(id); return t; };
  await click('プロジェクト', 'link'); await click('新しく作る'); s.studio.pick = null; await p.getByLabel(T('プロジェクトの名前')).fill('店の名前'); await click('作る場所を選ぶ'); await look1('F-02 選ぶのをやめた'); same('F-02 何も作らない', files(dir).length, 0); if (!p.url().includes('new.html')) { await click('プロジェクト', 'link'); await click('新しく作る'); }
  s.studio.pick = dir; await p.getByLabel(T('プロジェクトの名前')).fill('a/b'); await click('作る場所を選ぶ'); await fails('F-03 使えない名前'); if (!p.url().includes('new.html')) await click('新しく作る'); await p.getByLabel(T('プロジェクトの名前')).fill('店の名前'); await click('作る場所を選ぶ'); await look1('F-04 作った後'); ok('F-04 知らせ', jaText(await good(p)), await good(p));
  const dlg = s.studio.dialogs.at(-1); same('F-04 選ぶ画面のボタン', dlg.buttonLabel, T('ここに作る')); ok('F-04 選ぶ画面の見出し', dlg.title.includes('店の名前') && jaText(dlg.title.replace('店の名前', '')), dlg.title); const site = dir + '/店の名前', html = fs.readFileSync(site + '/index.html', 'utf8'); ok('F-04 はじめのページ', html.includes(`<html lang="${L}">`) && /[ぁ-ん]/.test(html) === (L === 'ja'), html);
  await click('プロジェクト', 'link'); s.studio.pick = os.homedir(); await click('フォルダを開く'); await fails('F-05 ホームは開けない'); same('F-05 選ぶ画面のボタン', s.studio.dialogs.at(-1).buttonLabel, T('開く')); await click('プロジェクト', 'link'); s.studio.pick = site; await click('フォルダを開く'); await look1('F-06 もうある'); ok('F-06 知らせ', jaText(await good(p)), await good(p));
  await click('ファイルを表示'); same('F-07 表示するもの', s.studio.shown.at(-1), site + '/index.html'); write(site + '/index.html', FORM.replace('@@FEED@@', 'http://127.0.0.1:1/x.xml'));
  await click('プレビューを開始'); await look1('F-08 起動中'); s.studio.pick = null; const [pre] = await Promise.all([p.waitForEvent('popup'), p.getByRole('link', { name: T('プレビューを開く'), exact: true }).click()]); await pre.waitForLoadState(); ok('F-08 プレビュー', (await pre.content()).includes('送る')); await pre.close(); await click('プロジェクト', 'link'); await look1('F-08 一覧'); await p.getByRole('link', { name: '店の名前' }).click(); await click('プレビューを停止'); await look1('F-09 停止');
  await p.getByLabel(T('ポート'), { exact: true }).fill('3000'); await click('保存'); await look1('F-10 名前とポート'); ok('F-10 知らせ', jaText(await good(p)), await good(p));
  await click('データ', 'link'); await look1('F-11 データ管理'); await p.getByRole('link', { name: 'items', exact: true }).click(); await look1('F-11 0 件'); const form = p.locator('form[action*="/records?"]');
  await click('登録'); await fails('F-12 必須が空'); await form.locator('[name=title]').fill('佐藤'); await form.locator('[name=n]').fill('0'); await click('登録'); await fails('F-12 小さすぎる数'); await form.locator('[name=title]').fill('佐藤'); await form.locator('[name=n]').fill('5'); await click('登録'); await look1('F-13 登録'); same('F-13 レコード', await p.locator('table.records tbody tr').count(), 1);
  await p.locator('summary', { hasText: T('編集') }).click(); const edit = p.locator('form[action*="/records/update"]'); await edit.locator('[name=title]').fill('佐藤 2'); await edit.getByRole('button', { name: T('保存') }).click(); await p.waitForTimeout(300); await look1('F-14 編集'); ok('F-14 値', (await p.locator('table.records').innerText()).includes('佐藤 2'));
  const [down] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: T('CSV で書き出す'), exact: true }).click()]), csv = TMP + '/a.csv'; await down.saveAs(csv); ok('F-15 CSV', fs.readFileSync(csv, 'utf8').includes('佐藤 2')); const [json] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: T('JSON で書き出す'), exact: true }).click()]); ok('F-15 JSON', /\.json$/.test(json.suggestedFilename()));
  const send = async (name, text) => { write(TMP + '/' + name, text); await p.locator('#import-file').setInputFiles(TMP + '/' + name); await click('ファイルを確認'); }, back = async () => { await click('キャンセル'); };
  await send('bad.csv', 'id,title,n\r\n1,,x\r\n'); await look1('F-16 直す所がある'); ok('F-16 エラーの文', jaText(await error(p)) && !(await p.getByRole('button', { name: T('取り込む'), exact: true }).count()), await error(p)); await back(); await send('a.json', '{'); await look1('F-16 読めないファイル'); ok('F-16 読めない理由', jaText(await error(p)), await error(p)); await back();
  await send('b.csv', fs.readFileSync(csv, 'utf8').replace('佐藤 2', '佐藤 3').trimEnd() + '\r\n'); await look1('F-17 確かめる'); await p.locator('#mode').selectOption({ label: T('同じ id のレコードを更新') }); await click('結果を表示し直す'); await look1('F-17 更新'); await click('取り込む'); await look1('F-18 取り込んだ'); ok('F-18 知らせ', jaText(await good(p)), await good(p)); await click('レコードを表示'); ok('F-18 値', (await p.locator('table.records').innerText()).includes('佐藤 3'));
  await click('削除'); await look1('F-19 削除'); same('F-19 レコード', await p.locator('table.records tbody tr').count(), 0); await click('← データ管理に戻る'); await click('バックアップ'); ok('F-20 種類', (await look1('F-20 バックアップ')).includes(T('取り込みの前'))); await click('バックアップを作る'); await look1('F-20 作った'); ok('F-20 知らせ', jaText(await good(p)), await good(p));
  await p.getByRole('link', { name: T('復元...'), exact: true }).last().click(); await p.waitForTimeout(300); await look1('F-21 復元の確認'); for (const b of await p.locator('input[name=entity]').all()) await b.uncheck(); await click('復元する'); await fails('F-21 何も選ばない'); await p.locator('input[name=entity]').first().check(); await click('復元する'); await look1('F-21 復元した'); ok('F-21 知らせ', jaText(await good(p)), await good(p)); await p.locator('summary', { hasText: T('削除...') }).first().click(); await look1('F-22 消す確認'); await click('このバックアップを削除'); await look1('F-22 消した');
  await click('← データ管理に戻る'); ok('F-23 件数', /items\s+\d+\s+1\s/.test(await p.locator('table').innerText()), await p.locator('table').innerText()); await p.getByRole('row', { name: /items/ }).getByRole('button', { name: T('一覧・編集ページを作る') }).click(); await p.waitForTimeout(300); await look1('F-24 雛形'); ok('F-24 作ったページ', fs.readFileSync(site + '/items/index.html', 'utf8').includes(T('+ 新しく作る'))); await p.getByRole('row', { name: /items/ }).getByRole('button', { name: T('一覧・編集ページを作る') }).click(); await p.waitForTimeout(300); await fails('F-24 もうある'); await p.getByRole('link', { name: 'items', exact: true }).click(); await click('受信一覧のページを作る'); await look1('F-24 受信一覧'); ok('F-24 受信一覧のページ', fs.readFileSync(site + '/items/inbox.html', 'utf8').includes(T('受信日時')));
  await click('← データ管理に戻る'); await click('← プロジェクトに戻る'); await click('設定', 'link'); await look1('F-25 設定'); for (const [name, v] of [['maxLimit', '-1'], ['adminPassword', 'short'], ['uploadMaxMB', '1000']]) { await p.evaluate(() => document.querySelectorAll('form').forEach((f) => { f.noValidate = true; })); await p.locator(`[name=${name}]`).fill(v); await click('保存'); await fails('F-26 設定の誤り ' + name); await p.locator(`[name=${name}]`).fill(''); }
  await p.locator('[name=maxLimit]').fill('50'); await p.locator('[name=smtpUser]').fill('a@example.com'); await p.locator('[name=smtpPassword]').fill('mail-himitsu'); await click('保存'); await look1('F-27 保存した'); ok('F-27 知らせ', jaText(await good(p)), await good(p)); same('F-27 保存された値', JSON.parse(fs.readFileSync(site + '/_sys/settings.json')).maxLimit, 50);
  await click('← プロジェクトに戻る'); await click('公開', 'link'); await look1('F-28 公開'); const pub = async (host, pw) => { await p.locator('[name=host]').fill(host); await p.locator('[name=user]').fill('u'); await p.locator('[name=password]').fill(pw); await click('公開する'); }; await pub('203.0.113.9', ''); await fails('F-28 パスワードが無い'); await pub('203.0.113.9', 'chigau-pw'); await until(async () => (await p.reload(), !(await p.locator('meta[http-equiv=refresh]').count()))); await fails('F-29 つながらない');
  await pub('203.0.113.9', 'himitsu-128'); await until(async () => (await p.reload(), (await good(p)).includes('203.0.113.9'))); await look1('F-30 公開した'); const log = await p.locator('ul[style*=monospace] li').allInnerTexts(); ok('F-30 進み具合', log.length > 4 && log.every((l) => jaText(l)), log.join('\n')); await choose(s, L === 'ja' ? 'en' : 'ja'); await p.reload(); same('K-07 前の公開の記録', (await p.locator('ul[style*=monospace] li').allInnerTexts()).join('\n'), log.join('\n')); await choose(s, L); await p.reload(); await click('サーバーの記録を消す'); await look1('F-31 記録を消した');
  await click('← プロジェクトに戻る'); await click('静的サイトとして書き出す'); await look1('F-32 書き出し'); await p.locator('[name=dir]').fill(site); await click('書き出す'); await fails('F-32 プロジェクトの中には書き出せない'); s.studio.pick = TMP; await click('選ぶ...'); same('F-32 選ぶ画面のボタン', s.studio.dialogs.at(-1).buttonLabel, T('選ぶ')); await p.locator('[name=dir]').fill(TMP + '/out'); await click('書き出す'); await look1('F-33 書き出した'); ok('F-33 知らせ', jaText(await good(p)) && fs.existsSync(TMP + '/out/index.html'), await good(p));
  // K: 表示言語は、プロジェクト・公開・書き出しのどこにも無い
  const at = (d) => files(d).filter((f) => /studio_language/.test(fs.readFileSync(path.join(d, f), 'latin1'))); same('K-05 プロジェクト', at(site).join(), ''); same('K-05 書き出し', at(TMP + '/out').join(), ''); const puts = fake.puts().filter((x) => /\/sites\//.test(x.remote)); ok('K-05 公開', puts.length > 2 && !fake.texts().some((x) => x.includes('studio_language')) && !puts.some((x) => /studio/i.test(x.remote)), puts.map((x) => x.remote)); ok('K-04 保存先', fs.readFileSync(s.dataDir + '/data.db', 'latin1').includes('studio_language'));
  await click('← プロジェクトに戻る'); fs.mkdirSync(dir + '/b'); write(dir + '/b/index.html', 'x'); s.studio.pick = dir + '/b'; await click('フォルダを変更'); await look1('F-34 フォルダを変更'); same('F-34 選ぶ画面のボタン', s.studio.dialogs.at(-1).buttonLabel, T('このフォルダを使う')); await click('一覧から外す'); await look1('F-35 外す確認'); await click('一覧から外す', 'button'); await look1('F-35 外した'); ok('F-35 知らせとフォルダ', jaText(await good(p)) && fs.existsSync(dir + '/b/index.html') && fs.existsSync(site + '/index.html'), await good(p));
  // どちらの人も戻せる: もう一方の言語にして、言語の名前だけで戻す
  await p.getByRole('link', { name: 'Language / 言語', exact: true }).click(); const names = await p.locator('button[name=language]').allInnerTexts(); ok('K-02 言語の名前', names.includes('日本語') && names.includes('English'), names); await p.getByRole('button', { name: L === 'ja' ? 'English' : '日本語', exact: true }).click(); await p.waitForTimeout(300); lang = L === 'ja' ? 'en' : 'ja'; await look1('K-02 もう一方'); await p.getByRole('button', { name: L === 'ja' ? '日本語' : 'English', exact: true }).click(); await p.waitForTimeout(300); lang = L; for (const d of s.studio.dialogs) seen[L].add(d.buttonLabel); await look1('K-02 戻した'); same('K-02 今の言語の印', await p.locator('button[aria-pressed=true]').innerText(), L === 'ja' ? '日本語' : 'English'); };

// N: 0・1・2・1,234 件
M.count = async () => { const s = await studio(), t = await tab(); for (const c of [0, 1, 2, 1234]) { const rows = (k, m = c) => Array.from({ length: m }, (_, i) => ({ id: `${k}${i}`, title: k })), [p, p2, p3, f] = await Promise.all([1, 2, 3, 0].map((i) => s.project(i ? { 'index.html': FORM } : {}, i ? { items: rows('a') } : {}))); write(f.dir + '/_sys/data/items.json', '[{"id":"s","title":"s"}]'); await f.own((m) => m.find('items', {})); for (const x of rows('a')) await f.own((m) => m.save('items', x.id, x)); write(f.dir + '/_sys/data/items.json', JSON.stringify(rows('b')));
    const { name } = await p.backup(); await p.put('items', rows('c', c || 1)); const add = await p.check('items', 'title\r\n' + 'z\r\n'.repeat(c || 1), {}), rep = await p2.check('items', 'title\r\nz\r\n', { mode: 'replace' }), bad = await p3.check('items', 'title,n\r\n' + 'z,x\r\n'.repeat(c || 1), {}), q = `project=${p.id}`;
    for (const l of ['ja', 'en']) { await choose(s, l); const N = c.toLocaleString('en'), all = {}; for (const [id, u] of Object.entries({ データ: `/data/index.html?${q}`, 種類: `/data/entity.html?${q}&entity=items`, 食い違い: `/data/entity.html?project=${f.id}&entity=items`, 追加: add.address, 置き換え: rep.address, 誤り: bad.address, 控え: `/data/backups.html?${q}`, 復元: `/data/restore.html?${q}&backup=${name}`, 書き出し: `/export.html?${q}&exported=${c}` })) { await t.goto(s.base + u); all[id] = (await look(t, `N ${c} ${id}`, MINE)).replace(/\n/g, ' '); }
      for (const [id, x] of Object.entries(all)) { const y = x.replace(/[\w./-]*\/[\w./-]*/g, ''); if (l === 'en') { const w = /(?<![\d,.])1 (?:records|files|backups|items|problems|fields)\b|(?<![\d,.])(?:0|[2-9]|\d[\d,]*\d) (?:record|file|backup|item|problem|field)\b|\w\(s\)/.exec(y); ok(`N ${c} ${id} 単数と複数`, !w, w); } else { const w = /\d (?:records?|files?|rows?)|[0-9](?:records|つの件)/.exec(y); ok(`N ${c} ${id} 数え方`, !w, w); } if (c === 1234) { const w = /.{12}(?<![\d,-])12[34][0-9] ?(?:件|個|records|files).{5}/.exec(y); ok(`N ${c} ${id} 桁の区切り`, !w, w); } }
      const want = l === 'ja' ? `${N} 件` : `${N} ${c === 1 ? 'record' : 'records'}`; if (c) for (const id of ['食い違い', '復元']) ok(`N ${c} ${id} ${l} に ${want}`, all[id].includes(want), all[id].slice(0, 700)); } } };

// V・U・P: 値、URL の文、言語の POST
M.value = async () => { const odd = '<img src=x onerror=alert(1)>{t.project.start}{project.path}$&{?project}', rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>f</title><item><title>${odd.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title><link>http://a.example/</link></item></channel></rss>`, port = await listen((q, r) => { if (q.url === '/x.xml') { r.setHeader('Content-Type', 'application/rss+xml'); return r.end(rss); } r.setHeader('Content-Type', 'text/html'); r.end(`<form method="POST" action="${q.url.slice(2)}"><input name="language" value="ja"></form><script>document.forms[0].submit()</script>`); });
  const s = await studio(), t = await tab(), dir = path.join(TMP, odd.replace(/[/<>?]/g, '')); s.server.studioData.feedOptions = s.server.feedOptions = { isAllowedAddress: () => true }; write(dir + '/index.html', FORM.replace('@@FEED@@', `http://127.0.0.1:${port}/x.xml`)); const p = await s.project({ 'index.html': FORM.replace('@@FEED@@', `http://127.0.0.1:${port}/x.xml`) }, { items: [{ id: '1', title: odd, [odd]: odd }, { id: odd, title: 'x' }] }); await s.server.studioData.projects.update(p.id, { name: odd, path: dir }); fs.cpSync(p.dir + '/_sys', dir + '/_sys', { recursive: true }); const { name } = await p.backup(); void name; write(dir + '/' + odd.replace(/[/?]/g, '') + '.html', '<form method="POST"></form><p>{_sys.today}</p>'); write(dir + '/.x' + odd.replace(/[/?]/g, ''), 'x');
  const c = await p.check('items', `id,title,"${odd}"\r\n1,"${odd}","${odd}2"\r\n`, { name: odd.replace(/[/]/g, '') + '.csv' }), q = `project=${p.id}`, feed = `url=${encodeURIComponent(`http://127.0.0.1:${port}/x.xml`)}`; await s.post(`/_sys/studio/feeds/refresh?${q}&${feed}`);
  for (const l of ['ja', 'en']) { await choose(s, l); for (const [id, u] of Object.entries({ 一覧: '/index.html', プロジェクト: `/project.html?id=${p.id}`, 外す: `/remove.html?${q}`, データ: `/data/index.html?${q}`, 種類: `/data/entity.html?${q}&entity=items`, 検索: `/data/entity.html?${q}&entity=items&q=${encodeURIComponent('{t.project.start}')}`, 取り込み: c.address, 控え: `/data/backups.html?${q}`, フィード: `/data/feed.html?${q}&${feed}`, 書き出し: `/export.html?${q}`, 公開: `/publish.html?${q}`, 設定: `/settings.html?${q}` })) { await t.goto(s.base + u); const x = await look(t, `V ${id}`, /[^\n]*(?:onerror|\{t\.project\.start\})[^\n]*/g); const all = x.match(/onerror=alert\(1\)[^\n]{0,60}/g) || []; ok(`V ${id} ${l} 値が文字のまま`, all.length && all.every((y) => /^onerror=alert\(1\)>?\{t\.project\.start\}\{project\.path\}\$&\{\??project\}/.test(y)), all.join('\n') || x.slice(0, 300)); same(`V ${id} ${l} img`, await t.locator('img[src="x"]').count(), 0); } }
  // U: 第三者が作った URL の文は出ない。Studio の出した文は、再読み込みしても出る
  const bad = 'a.example に、Studio が作っていない文'; for (const u of ['/index.html?', '/new.html?', '/language.html?', `/project.html?id=${p.id}&`, `/remove.html?${q}&`, `/data/index.html?${q}&`, `/data/entity.html?${q}&entity=items&`, `/data/backups.html?${q}&`, `/data/restore.html?${q}&`, `/data/feed.html?${q}&`, `/data/import.html?${q}&entity=items&`, `/settings.html?${q}&`, `/publish.html?${q}&`, `/export.html?${q}&`]) for (const k of ['error=@', 'error=@&errorKey=' + '0'.repeat(32), 'errorKey=@&error=@', 'error=@&error=@', 'notice=@', 'scaffolded=@', 'exported=@', 'inbox=@', 'done=@', 'saved=@', 'mail=@', 'entity=@']) { await t.goto(s.base + u + k.replace(/@/g, encodeURIComponent(bad))); ok(`U ${u}${k}`, !(await t.locator('body').innerText()).includes('a.example に')); }
  await t.goto(`${s.base}/project.html?id=${p.id}`); s.studio.pick = os.homedir(); await press(t, 'フォルダを変更'); const e = await error(t); ok('U-02 Studio の文', jaText(e), e); await t.reload(); same('U-02 再読み込み', await error(t), e); await t.goto(t.url().replace(/error=[^&]*/, 'error=' + encodeURIComponent(bad))); same('U-03 文だけ差し替えた', await error(t), '');
  // P: 言語の POST
  await choose(s, 'en'); const now = async () => /<html lang="(\w+)"/.exec(await s.page('/index.html'))[1], U = s.base + '/_sys/studio/language'; await t.goto(`http://127.0.0.1:${port}/?${U}`); await t.waitForTimeout(500); same('P-01 ほかのサイトのフォーム', await now(), 'en'); for (const Origin of [`http://127.0.0.1:${port}`, 'http://localhost:3000', 'null', 'https://a.example']) same(`P-01 Origin ${Origin}`, (await s.post('/_sys/studio/language', { language: 'ja' }, { Origin })).status, 403);
  const raw = (head, body = 'language=ja') => new Promise((r) => { const c2 = net.connect(s.port, '127.0.0.1', () => c2.write(`${head}\r\nConnection: close\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n\r\n${body}`)); let d = ''; c2.on('data', (x) => { d += x; }).on('close', () => r(Number(d.split(' ')[1]))); }); same('P-02 別の名前の Host', await raw('POST /_sys/studio/language HTTP/1.1\r\nHost: a.example'), 403); await fetch(U + '?language=ja'); same('P-03 GET では変わらない', await now(), 'en');
  for (const f of [{}, { language: '' }, { language: 'fr' }, { language: 'JA' }, { language: '__proto__' }, { language: 'ja\0' }, { language: bad }]) { const r = await s.post('/_sys/studio/language', f); ok(`P-04 ${JSON.stringify(f)}`, r.status === 303 && r.page === '/language.html' && r.error && !r.error.includes('a.example'), JSON.stringify(r)); } same('P-04 変わらない', await now(), 'en'); };

// C: 雛形。日英で作る → 言語を変えても同じ → プレビューで使う。英語の雛形は基点と同じ
M.scaffold = async () => { const made = {}, build = async (s, l, form = l === 'ja' ? 'en' : 'ja') => { const p = await s.project({ 'index.html': FORM.replace('lang="ja"', `lang="${form}"`) }, { items: [] }), q = `project=${p.id}&entity=items`; for (const x of ['scaffold', 'scaffold/inbox']) await s.post(`/_sys/studio/${x}?${q}`, { 'data-t-redirect': '/index.html' }); made[l] = Object.fromEntries(['index', 'edit', 'inbox'].map((f) => [f, fs.readFileSync(`${p.dir}/items/${f}.html`, 'utf8')])); return p; };
  const s = await studio(), t = await tab(); for (const l of ['ja', 'en']) { await choose(s, l); const p = await build(s, l), before = JSON.stringify(made[l]); for (const h of Object.values(made[l])) ok(`C-01 ${l} lang`, h.includes(`<html lang="${l}">`), h.slice(0, 80)); await choose(s, l === 'ja' ? 'en' : 'ja'); const again = await s.post(`/_sys/studio/scaffold?project=${p.id}&entity=items`, { 'data-t-redirect': '/index.html' }); ok('C-02 上書きしない', again.error); same('C-02 そのまま', JSON.stringify(Object.fromEntries(['index', 'edit', 'inbox'].map((f) => [f, fs.readFileSync(`${p.dir}/items/${f}.html`, 'utf8')]))), before);
    await s.post('/_sys/server/start', { id: p.id }); const { url } = (await s.studio.list()).find((x) => x.id === p.id), go = (f) => t.goto(url + 'items/' + f), body = () => t.locator('body').innerText(); lang = l; await go('index.html'); seen[l].add((await t.locator('a').first().innerText()).trim()); await press(t, '+ 新しく作る'); await t.locator('[name=title]').fill('佐藤'); await press(t, '保存'); await go('index.html'); ok(`C-03 ${l} 登録`, (await body()).includes('佐藤'), await body()); await press(t, '編集'); same(`C-03 ${l} 編集の欄`, await t.locator('[name=title]').inputValue(), '佐藤'); await t.locator('[name=title]').fill('鈴木'); await press(t, '保存'); await go('index.html'); ok(`C-03 ${l} 編集`, (await body()).includes('鈴木'), await body());
    await go('inbox.html'); const x = await body(); for (const y of x.split('\n')) seen[l].add(y.trim()); if (x.includes(T('受信一覧') + ':')) seen[l].add(T('受信一覧')); ok(`C-04 ${l} 受信一覧`, x.split('\n').some((y) => y.startsWith(T('受信一覧') + ':')) && x.includes(T('受信日時')) && x.includes('鈴木'), x); await t.setViewportSize({ width: 375, height: 800 }); for (const f of ['index.html', 'edit.html', 'inbox.html']) { await go(f); const w = (await body()).replace(MINE, ''); ok(`C-05 ${l} ${f} の文`, !(l === 'ja' ? /\b(?:Edit|Delete|Save|Cancel|New|Inbox|Previous|Next|Received|No )/ : /[ぁ-ん]{2,}/).test(w) && !/\{[^}]*\}/.test(w), w); } await t.setViewportSize({ width: 1280, height: 900 }); await go('index.html'); await press(t, '削除'); await go('index.html'); ok(`C-03 ${l} 削除`, !(await body()).includes('鈴木')); await s.post('/_sys/server/stop', { id: p.id }); }
  const en = made.en; await closers.shift()(); if (!chromium) await browser(); const old = await studio(BASE); await build(old, 'old', 'en'); for (const f of ['index', 'edit', 'inbox']) same(`C-06 英語の ${f}.html は基点と同じ`, en[f], made.old[f]); };

// B: 利用者のサイトと CLI を、基点と新しい版で比べる。PC も Studio も日本語にしておく
M.same = async () => { const home = TMP + '/home', env = { ...process.env, HOME: home, BRACIFY_STUDIO_HOME: home, LANG: 'ja_JP.UTF-8', LC_ALL: 'ja_JP.UTF-8', BRACIFY_ADMIN_PASSWORD: 'password-1234' }; fs.mkdirSync(home + '/.bracify/studio', { recursive: true }); const db = new (require(R + '/node_modules/sqlite3').Database)(home + '/.bracify/studio/data.db'); await new Promise((r) => db.exec("CREATE TABLE config (name TEXT PRIMARY KEY, value TEXT); INSERT INTO config VALUES ('studio_language','ja')", r)); await new Promise((r) => db.close(r));
  const make = (d) => { fs.cpSync(R + '/examples/bracify-books', d, { recursive: true }); write(d + '/f/index.html', FORM.replace('@@FEED@@', 'http://127.0.0.1:1/x.xml').replace('</form>', '</form><p>{_sys.query.error}</p><p>{t.lang} {_sys.errors.n}</p><i data-t-list="news">{news.title}</i>')); write(d + '/f/en.html', FORM.replace('lang="ja"', 'lang="en"').replace('@@FEED@@', '_sys/data/x.json')); write(d + '/f/admin.html', '<html lang="ja"><head><meta name="bracify-access" content="admin"></head><body>x</body></html>'); write(d + '/f/bad.html', '<body data-t-include="_parts/none.html"><b data-t-list="none">{none.a}</b></body>'); };
  const gets = ['', 'index.html', 'books.html', 'book.html?id=1', 'authors.html', 'about.html', 'pipes.html', 'login.html', 'f/index.html', 'f/index.html?error=any%20text&errorKey=x', 'f/en.html', 'f/admin.html', 'f/bad.html', 'none.html', '_sys/data/items.json', '_sys/data/books.json', '_sys/studio/language', '_sys/studio/studio.json', 'studio-i18n/ja.cjs', '_sys/data.db'], posts = [{}, { title: 'x', n: 'x' }, { title: 'x', n: '0' }, { title: 'x'.repeat(30) }, { title: 'x', d: '1' }, { title: 'x', kind: 'z' }, { title: 'x', 'a.b.c': '1' }, { title: 'x', n: '5' }];
  const shots = async (root, name) => { const dir = `${TMP}/${name}/site`; make(dir); const all = {}; for (const mode of ['prod', 'dev']) { const free = await new Promise((r) => { const x = net.createServer().listen(0, () => { const { port } = x.address(); x.close(() => r(port)); }); }), k = spawn(process.execPath, [root + '/engine/start.cjs', dir, String(free), ...(mode === 'dev' ? ['--dev'] : [])], { env }); closers.unshift(() => k.kill()); let log = ''; k.stdout.on('data', (d) => { log += d; }); k.stderr.on('data', (d) => { log += d; }); const u = `http://localhost:${free}/`; await until(async () => (await fetch(u)).ok);
      const clean = (x) => x.split(String(free)).join('PORT').split(dir).join('DIR').split(root).join('ROOT').replace(/live="\w+/g, 'live="').replace(/[\w-]{20,}(?:\.[\w-]+)*/g, 'TOKEN').replace(/\d{4}[-/]\d\d[-/]\d\d[T ]?[\d:.]*Z?/g, 'TIME').replace(/\b1[6-9]\d{8,11}\b/g, 'TIME'), get = async (id, url, o = {}) => { const r = await fetch(u + url, { redirect: 'manual', ...o }); all[`${mode} ${id}`] = clean(`${r.status} ${r.headers.get('location') || ''} ${await r.text()}`); };
      for (const g of gets) await get('GET ' + g, g); for (const page of ['f/index.html', 'f/en.html']) for (const [i, b] of posts.entries()) { const o = { method: 'POST', headers: { Origin: u.slice(0, -1), Referer: u + page } }; await get(`POST ${page} ${i}`, '_sys/data/items.json', { ...o, headers: { ...o.headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(b).toString() }); await get(`JSON ${page} ${i}`, '_sys/data/items.json', { ...o, headers: { ...o.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); } await get('LOGIN', '_sys/auth/login', { method: 'POST', headers: { Origin: u.slice(0, -1), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=chigau' }); k.kill(); await new Promise((r) => k.on('exit', r)); all[mode + ' ログ'] = clean(log).split('\n').filter((l) => !/TIME.*ms/.test(l)).sort().join('\n'); }
    for (const [id, prep] of [['書き出し', () => {}], ['読めないページ', () => fs.symlinkSync('loop.html', dir + '/loop.html')]]) { prep(); const out = `${TMP}/${name}/out`, c = spawnSync(process.execPath, [root + '/cli/index.js', dir, out], { env, encoding: 'utf8' }); all[`CLI ${id}`] = (c.status + c.stdout + c.stderr).split(dir).join('DIR').split(out).join('OUT').split(root).join('ROOT').replace(/bracify-build-\w+/g, 'TMP'); if (fs.existsSync(out)) for (const f of files(out)) all[`CLI ${id} ${f}`] = fs.readFileSync(path.join(out, f), 'latin1').replace(/1[6-9]\d{11}|\d{4}-\d\d-\d\dT[\d:.]*Z/g, 'TIME'); } return all; };
  const [a, b] = await Promise.all([shots(BASE, 'base'), shots(R, 'new')]); same('B-00 比べたもの', Object.keys(b).join('\n'), Object.keys(a).join('\n')); for (const k of Object.keys(a)) if (a[k] !== b[k]) { const i = [...a[k]].findIndex((c, j) => c !== b[k]?.[j]); ok(`B ${k}`, false, `${(b[k] || '').slice(Math.max(0, i - 80), i + 120)}\n   期待 ${a[k].slice(Math.max(0, i - 80), i + 120)}`); } else ok(`B ${k}`, true); };

// D: 数字の判定。すべての組み合わせで基点と同じ。長い入力でもすぐ終わる（単独で動かす）
M.number = async () => { const get = (root) => { const s = require(root + '/engine/server/schema-scanner.cjs'), plan = s.buildTypePlan([{ fields: new Map([['n', { name: 'n', type: 'number' }]]) }]); return (v) => s.typeErrors(plan, { n: v }).length === 0; }, a = get(BASE), b = get(R), cs = [...'09.+-eE x']; let all = 0, diff = [], yes = 0; const walk = (v, d) => { all++; const x = b(v); if (x) yes++; if (a(v) !== x) diff.push(v); if (d) for (const c of cs) walk(v + c, d - 1); }; walk('', 6); same('D-01 組み合わせの数', all, 597871); ok('D-01 両方の判定がある', yes > 1000 && yes < all); same('D-01 判定の違い', diff.slice(0, 5).join('|'), '');
  const s = await studio(), types = ['number', 'date', 'time', 'datetime-local', 'month', 'week', 'email', 'url', 'tel', 'text'], p = await s.project({ 'index.html': `<form method="POST" action="/_sys/data/z.json">${types.map((t) => `<input type="${t}" name="${t}">`).join('')}</form>` }); for (const t of types) for (const [c, tail] of [['1', 'x'], [' ', 'x'], ['a', '@'], ['1.', 'x'], ['-', '']]) { const from = performance.now(); const r = await s.post(`/_sys/studio/records?project=${p.id}&entity=z`, { [t]: c.repeat(60000 / c.length) + tail, 'data-t-redirect': '/index.html' }), ms = performance.now() - from; ok(`D-02 ${t} ${JSON.stringify(c)} ${Math.round(ms)}ms`, r.status === 303 && ms < 1000, ms); } };

// G: 新しく作る .gitignore と、もうある .gitignore。鍵・データ・アップロードがそろったプロジェクトで、git add -A する
M.git = async () => { const s = await studio(), run = async (old) => { const p = await s.project({ 'index.html': FORM.replace('<link data-t-source="news" href="@@FEED@@">', ''), ...(old ? { '_sys/.gitignore': old } : {}) }); await s.post(`/_sys/studio/settings?project=${p.id}`, { smtpUser: 'a@example.com', smtpPassword: 'himitsu' }); await s.post('/_sys/server/start', { id: p.id }); const { url } = (await s.studio.list()).find((x) => x.id === p.id), page = await (await fetch(url)).text(), f = new FormData(); for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) f.set(m[1], m[2]); f.set('title', 'x'); f.set('photo', new Blob(['%PDF-1.4']), 'a.pdf'); await wait(3500); const r = await fetch(url + '_sys/data/items.json', { method: 'POST', body: f, redirect: 'manual', headers: { Origin: url.slice(0, -1), Referer: url } }); await s.post('/_sys/server/stop', { id: p.id }); await p.backup(); write(p.dir + '/_sys/data/items.json', '[]'); write(p.dir + '/_sys/data.db-journal', 'x');
    const all = files(p.dir); ok('G-00 用意', r.status < 400 && all.includes('_sys/data.db') && all.some((x) => x.startsWith('_sys/uploads/')) && p.backups().length, `${r.status} ${r.headers.get('location')} ${all}`); execFileSync('git', ['init', '-q', p.dir]); execFileSync('git', ['-C', p.dir, 'add', '-A']); return { text: fs.readFileSync(p.dir + '/_sys/.gitignore', 'utf8'), list: execFileSync('git', ['-C', p.dir, 'ls-files'], { encoding: 'utf8' }).trim().split('\n'), dir: p.dir }; };
  const a = await run(), secret = (x) => /_sys\/(?:data\.db|uploads\/|secrets|session|protection|feeds|backups\/bra)/.test(x); same('G-01 git に入るもの', a.list.join(), ['_sys/.gitignore', '_sys/data/items.json', '_sys/settings.json', 'index.html'].join()); for (const f of ['data.db', 'data.db-wal', 'data.db-shm', 'data.db-journal', 'uploads/a', 'session.key', 'secrets.json', 'protection.json', 'feeds/a.json']) same(`G-02 check-ignore ${f}`, spawnSync('git', ['-C', a.dir, 'check-ignore', '-q', '_sys/' + f]).status, 0); ok('G-01 鍵が無い', !a.list.some(secret), a.list);
  const old = 'session.key\nprotection.json\nsecrets.json\nfeeds/\n# 自分で書いた行\n', b = await run(old); same('G-03 もうある .gitignore', b.text, old); };

// E: 実際の Electron。L は PC の言語
M.electron = async () => { const O = L === 'ja' ? 'en' : 'ja', pc = L === 'ja' ? 'ja-JP' : 'en-US', name = (l) => (l === 'ja' ? '日本語' : 'English'), J = JSON.stringify;
  const run = async (home, tag, answers, body, before = '', root = R) => { const f = `${TMP}/${tag.id}.cjs`, out = f + '.out'; write(out, ''); write(f, `const { Menu, dialog } = require('electron'), M = () => Menu.getApplicationMenu(), flat = (m) => m.items.flatMap((i) => i.submenu ? [i.label, ...flat(i.submenu)] : i.type === 'separator' ? [] : [i.label]), keys = (m) => m.items.flatMap((i) => i.submenu ? keys(i.submenu) : i.type === 'separator' ? [] : [(i.role || i.label) + ' ' + (i.accelerator || '')]);
exports.before = ({ state, say }) => { state.answers = ${J(answers)}; const real = dialog.showOpenDialog; dialog.showOpenDialog = async (...a) => { const o = a[a.length - 1]; say({ open: o.title, button: o.buttonLabel }); return real(...a); }; ${before} };
exports.shown = async ({ window, js, press, go, say, state, sleep }) => { const see = async (k) => say({ [k]: { menu: flat(M()), top: M().items.map((i) => i.label), keys: keys(M()), text: await js('document.body.innerText'), lang: await js('document.documentElement.lang'), title: window.getTitle() } }); ${body} window.close(); };`);
    const c = spawn('xvfb-run', ['-a', require(R + '/node_modules/electron'), '-r', root + '/engine/tests/helpers/electron_hook.cjs', root + '/gui', `--user-data-dir=${home}/ud`, '--no-sandbox', '--disable-gpu'], { env: { ...process.env, HOME: home, BRACIFY_STUDIO_HOME: home, BRACIFY_TEST_RUN: f, BRACIFY_TEST_OUT: out, BRACIFY_TEST_LANG: tag.pc || pc }, stdio: 'ignore', detached: true }); const end = await Promise.race([new Promise((r) => c.on('exit', r)), wait(60000).then(() => '終わらない')]); if (end === '終わらない') try { process.kill(-c.pid, 'SIGKILL'); } catch (e) { /* 終わっている */ } const l = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)); same(`E ${tag.id} 終わり方`, end, 0); ok(`E ${tag.id} 動いた`, !l.some((x) => x.failed), J(l.find((x) => x.failed))); return Object.assign(l, { at: (k) => l.find((x) => k in x)?.[k] || { menu: [], keys: [], top: [], text: '' } }); };
  const home = TMP + '/h1', data = home + '/.bracify/studio', site = home + '/sites'; fs.mkdirSync(site, { recursive: true }); write(data + '/data.db', 'x'.repeat(9000)); const t = (l, ja) => (l === 'ja' ? ja : TERM.get(ja));
  const a = await run(home, { id: 'E-01' }, [t(L, 'ログを表示'), t(L, '新しい一覧で始める'), t(L, '取り込まずに始める'), t(O, '続ける'), t(O, '終了')], `await see('first'); state.pick = ${J(site)}; await press(${J(t(L, '新しく作る'))}); await go("document.querySelector('[name=name]').value = 'みせ'; document.querySelector('form button').click()"); await press(${J(t(L, 'プレビューを開始'))}); await see('running'); await press(${J(t(L, 'ファイルを表示'))}); await press('Language / 言語'); await press(${J(name(O))}); await see('other'); await press(${J(t(O, 'プロジェクト'))}); state.pick = null; await press(${J(t(O, 'フォルダを開く'))}); M().items.flatMap((i) => i.submenu.items).find((i) => i.label === ${J(t(O, 'ドキュメント'))}).click(); M().items.flatMap((i) => i.submenu.items).find((i) => i.label === ${J(t(O, 'ログを表示'))}).click(); require(${J(R)} + '/engine/server/studio-projects.cjs').prototype.busy = () => ({ publishing: true, exporting: false }); window.close(); await sleep(500); say({ kept: window.isVisible() });`,
    `const S = require(${J(R)} + '/gui/server.js').prototype; let once = 0; S.importEarlierLists = async () => ({ failed: once++ ? [] : ['/old/data.db'], late: false }); S.skipSources = async () => {};`), box = a.filter((x) => x.box), f = a.at('first'), o = a.at('other');
  const is = (l, s) => (l === 'ja' ? /[ぁ-ん]/.test(s) : /^[\x00-\x7f]*$/.test(s)); same('E-02 ダイアログの数', box.length, 5); box.forEach((b, i) => { const l = i < 3 ? L : O; ok(`E-02 ${i + 1} つ目の文`, is(l, b.box) && (!b.detail || is(l, b.detail)), b.box + b.detail); }); same('E-02 起動できないときのボタン', box[1]?.buttons.join(), ['もう一度試す', '新しい一覧で始める', 'ログを表示', '終了'].map((x) => t(L, x)).join()); same('E-02 以前の一覧のボタン', box[2]?.buttons.join(), ['もう一度試す', '取り込まずに始める', 'ログを表示', '終了'].map((x) => t(L, x)).join()); same('E-02 公開の途中のボタン', box[3]?.buttons.join(), ['続ける', '終了'].map((x) => t(O, x)).join()); same('E-02 続ける', a.at('kept'), true);
  for (const [id, v, l] of [['E-03 はじめ', f, L], ['E-03 変えた後', o, O]]) { same(id + ' lang', v.lang, l); same(id + ' メニュー', v.top.join(), ['編集', '表示', 'ウィンドウ', 'ヘルプ'].map((x) => t(l, x)).join()); ok(id + ' 項目', v.menu.length > 17 && v.menu.every((x) => (l === 'ja' ? /[ぁ-んァ-ヶ一-龠]/ : /^[A-Z][A-Za-z ]+$/).test(x)), v.menu.join()); for (const x of ['元に戻す', 'やり直す', '切り取り', 'コピー', '貼り付け', 'すべて選択', '再読み込み', '実際のサイズ', '拡大', '縮小', '最小化', '閉じる', '戻る', 'ドキュメント', 'ログを表示']) ok(`${id} ${x}`, v.menu.includes(t(l, x)), v.menu.join()); v.menu.forEach((x) => seen[l].add(x)); } box.forEach((b, i) => b.buttons.forEach((x) => seen[i < 3 ? L : O].add(x)));
  const open = a.filter((x) => x.open); same('E-04 作る場所のボタン', open[0]?.button, t(L, 'ここに作る')); same('E-04 開くボタン', open[1]?.button, t(O, '開く')); [L, O].forEach((l, i) => { const x = (open[i]?.open || '').replace('みせ', ''); ok(`E-04 見出し ${i + 1}`, x && /[ぁ-ん]/.test(x) === (l === 'ja'), x); }); open.forEach((x, i) => seen[i ? O : L].add(x.button)); ok('E-04 プレビュー', a.at('running').text.includes(t(L, 'プレビューを停止'))); ok('E-04 ドキュメントの言語', a.some((x) => (x.external || '').includes(`/docs/${O}/`)), J(a.filter((x) => x.external))); ok('E-04 ファイルとログの表示', a.filter((x) => x.shown).length === 3, J(a.filter((x) => x.shown)));
  const b = await run(home, { id: 'E-05' }, [], `await see('again'); await press('Language / 言語'); await press(${J(t(O, 'この PC の言語に合わせる'))}); await see('auto');`); same('E-05 次の起動', b.at('again').lang, O); same('E-05 次の起動のメニュー', b.at('again').top[0], t(O, '編集')); ok('E-05 一覧が残る', b.at('again').text.includes('みせ')); same('E-05 PC の言語に合わせる', b.at('auto').lang, L); same('E-05 PC の言語のメニュー', b.at('auto').top[0], t(L, '編集'));
  const c = await run(home, { id: 'E-06', pc: L === 'ja' ? 'fr-FR' : 'ja' }, [], `await see('first');`); same('E-06 別の言語の PC', c.at('first').lang, O);
  const w = TMP + '/h2'; fs.mkdirSync(w + '/.bracify/studio/data.db', { recursive: true }); const d = await run(w, { id: 'E-07' }, [t(L, 'もう一度試す'), t(L, '終了')], ''), db = d.filter((x) => x.box); same('E-07 もう一度試すと、また聞く', db.length, 2); same('E-07 ボタン', db[0]?.buttons.join(), ['もう一度試す', 'ログを表示', '終了'].map((x) => t(L, x)).join()); ok('E-07 文', is(L, db[0]?.box) && is(L, db[0]?.detail), J(db[0]));
  if (L === 'en') { const e = await run(TMP + '/h3', { id: 'E-08' }, [], `await see('first');`, '', BASE); const n2 = await run(TMP + '/h4', { id: 'E-08b' }, [], `await see('first');`); same('E-08 メニューの項目とショートカットは基点と同じ', n2.at('first').keys.join('\n').toLowerCase(), e.at('first').keys.join('\n').toLowerCase()); } };

// T: 用語表の名前が、動かした画面（ほかの動かし方の記録）に、その言語で出ている
M.terms = async () => { for (const l of ['ja', 'en']) { const all = new Set(fs.readdirSync(W).filter((f) => f.startsWith(`seen-`) && f.endsWith(`-${l}.json`)).flatMap((f) => JSON.parse(fs.readFileSync(`${W}/${f}`)))); const text = [...all].join('\n'); for (const [ja, en] of ROWS) { const name = l === 'ja' ? ja : en; ok(`T-01 ${l} 「${name}」`, all.has(name) || (/^(Kept in step|ファイルとデータはそろっています)$/.test(name) && text.includes(name)), '画面に無い'); } if (l === 'ja') for (const f of fs.readdirSync(R + '/docs/ja').filter((x) => /\.md$/.test(x))) { const d = src('docs/ja/' + f);
  // T-02: docs/ja が「…」を押す・選ぶ・設定画面の「…」と書いた名前（OTHER は、ほかのアプリと、サイトの画面の名前）。T-03: 英語の画面の名前が残っていない
  const OTHER = /^(送信する|更新する|CSV UTF-8（コンマ区切り）|すべて抽出|システム設定|プライバシーとセキュリティ|このまま開く)$/;
  for (const m of d.matchAll(/「([^「」\n]{1,30})」(?=を(?:押|選|開))|(?:設定画面の|画面の)「([^「」\n]{1,30})」/g)) { const x = m[1] || m[2]; if (!OTHER.test(x)) ok(`T-02 ${f} 「${x}」`, all.has(x) || text.includes(x), '画面に無い'); } const old = f === 'studio-terms.md' ? [] : [...OTHER_NAMES.ja].filter((x) => d.includes(`「${x}」`) || d.includes(`**${x}**`)); same(`T-03 ${f}`, old.join(' | '), ''); } } };

(async () => { try { await M[MODE](); } catch (e) { ng++; say(`NG 途中で止まった\n   ${e.stack.slice(0, 1500)}`); } for (const l of ['ja', 'en']) if (W && seen[l].size) fs.writeFileSync(`${W}/seen-${MODE}-${L}-${l}.json`, JSON.stringify([...seen[l]])); for (const c of closers) try { await c(); } catch (e) { say('片付け: ' + e.message); } say(`${MODE} ${L}: ${n - ng} / ${n} OK`); process.exit(ng ? 1 : 0); })();
```

# Studio の用語

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/studio-terms.md)

[Bracify Studio](./studio.md) の画面とドキュメントで使う言葉の、日本語と英語の対応表です。画面の言語は[切り替えられます](./studio.md#表示言語)。

Studio の文言を直すとき、足すときは、この表の言葉を使います。表の画面の名前と Studio の表示は、いつも同じにします。

## 言葉

| 日本語 | 英語 | 意味 |
|---|---|---|
| プロジェクト | Project | 1 つのサイトのフォルダと、その記録 |
| プレビュー | Preview | この PC の中だけで見る、作りかけのサイト |
| データの種類 | Entity | `articles` のような、同じ形のデータのまとまり。リファレンスでは「エンティティ」とも書きます |
| レコード | Record | データの 1 件。数えるときは「3 件」 |
| 項目 | Field | レコードの中の 1 つの値 |
| 項目の決まり | Schema | フォームから読み取った、項目の型や必須などの決まり。リファレンスでは「スキーマ」とも書きます |
| テンプレート | Template | 新しいプロジェクトのもとになる、見本のサイト |
| 一覧・編集ページの雛形 | Scaffold | データの一覧と編集のページを、はじめの形で作ること |
| 会員 | Member | サイトに登録してログインする人（[会員](./members.md)）。サイトを作って管理する人は「管理者」 |
| 受信一覧 | Inbox | フォームで届いたものを管理者が見るページ |
| フィード | Feed | ほかのサイトの新着情報（RSS / Atom） |
| データのファイル | Data file | `_sys/data/*.json`。データの本体（`_sys/data.db`）とは別のもの |
| バックアップ / 復元 | Backup / Restore | データの控えを作ること / 控えに戻すこと |
| 取り込み / 書き出し | Import / Export | ファイルからデータを入れること / データやサイトをファイルにすること |
| チェック | Check | HTML の書き間違いを、公開する前に見つけること |
| エラー / 注意 | Error / Warning | チェックで見つかったもの。そのままでは動かないところ / 書き間違いか、安全でないかもしれないところ |
| 公開 | Publish | 自分のサーバーに置いて、だれでも見られるようにすること |
| 拒否した送信 | Refused send | スパム対策で受け付けなかったフォームの送信 |
| ログ（記録） | Log | Studio とプレビューの動きの記録 |
| プログラム | Code | プロジェクトに入っている JavaScript（上級者向け。[フックとデータソース](./hooks.md)） |

## 画面とボタンの名前

### すべての画面とアプリのメニュー

| 日本語の表示 | 英語の表示 |
|---|---|
| プロジェクト | Projects |
| ドキュメント | Documentation |
| Language / 言語 | Language / 言語 |
| 保存 | Save |
| キャンセル | Cancel |
| 戻る | Back |
| ← プロジェクトの一覧に戻る | ← Back to Projects |
| ← プロジェクトに戻る | ← Back to Project |
| ← データ管理に戻る | ← Back to Entities |
| ← バックアップに戻る | ← Back to Backups |
| 表示 | View |
| ヘルプ | Help |
| ログを表示 | Show log |
| 編集 / 元に戻す / やり直す | Edit / Undo / Redo |
| 切り取り / コピー / 貼り付け / すべて選択 | Cut / Copy / Paste / Select All |
| 再読み込み / 実際のサイズ / 拡大 / 縮小 | Reload / Actual Size / Zoom In / Zoom Out |
| ウィンドウ / 最小化 / 閉じる | Window / Minimize / Close |
| 終了 | Quit |

### 起動と終了のときの表示

| 日本語の表示 | 英語の表示 |
|---|---|
| もう一度試す | Try again |
| 新しい一覧で始める | Start with a new list |
| 取り込まずに始める | Start without it |
| 続ける | Keep running |

### 表示言語

| 日本語の表示 | 英語の表示 |
|---|---|
| この PC の言語に合わせる | Same as this computer |

### プロジェクトの一覧・新しく作る

| 日本語の表示 | 英語の表示 |
|---|---|
| 新しく作る | New project |
| フォルダを開く | Open project |
| プロジェクトの名前 | Project name |
| テンプレート | Template |
| 白紙 | Blank |
| 作る場所を選ぶ | Choose where to create it |
| 作る | Create |
| 管理 | Manage |
| 起動中 / 停止中 | Running / Stopped |
| フォルダが見つかりません | Folder not found |

### フォルダを選ぶ画面のボタン

| 日本語の表示 | 英語の表示 |
|---|---|
| 開く | Open |
| ここに作る | Create here |
| このフォルダを使う | Use this folder |
| 選ぶ | Choose |

### プロジェクトの画面

| 日本語の表示 | 英語の表示 |
|---|---|
| プレビューを開始 | Start preview |
| プレビューを開く | Open preview |
| プレビューを停止 | Stop preview |
| ファイルを表示 | Show files |
| 次にすること | What to do next |
| 管理者用のページを開く | Open the administrator page |
| フォルダを変更 | Change folder |
| データ | Data |
| 設定 | Settings |
| 会員 | Members |
| チェック | Check |
| 公開 | Publish |
| 静的サイトとして書き出す | Export static site |
| 名前とポート | Name and port |
| 名前 | Name |
| ポート | Port |
| スパム対策 | Protection |
| 一覧から外す | Remove from list |

### プログラム（あるプロジェクトだけ）

| 日本語の表示 | 英語の表示 |
|---|---|
| プログラム | Code |
| このプロジェクトはプログラムを含みます | This project contains code |
| プログラムを確認 | Review code |
| 許可する | Allow |
| 許可を取り消す | Revoke |

### データ管理

| 日本語の表示 | 英語の表示 |
|---|---|
| データ管理 | Data Manager |
| バックアップ | Backups |
| 一覧・編集ページを作る | Scaffold |
| 受信一覧のページを作る | Create inbox page |
| 項目の決まり | Schema |
| レコード | Records |
| 検索 | Search |
| すべて表示 | Show all |
| 作成日時 / 更新日時 | Created / Updated |
| 編集 | Edit |
| 削除 | Delete |
| レコードの登録 | Create Record |
| 登録 | Create |
| 前へ / 次へ | Previous / Next |
| 非表示 | Hidden |
| データのファイル | Data file |
| ファイルの内容を使う | Use the file |
| ファイルに保存 | Save to the file |
| ファイルとデータが食い違っています。 | The file and the data disagree. |
| データにはファイルに無い変更があります。 | The data has changes that are not in the file. |
| ファイルとデータはそろっています | Kept in step |
| フィード | Feed |
| 今すぐ取り直す | Refresh now |

### 書き出しと取り込み

| 日本語の表示 | 英語の表示 |
|---|---|
| 書き出しと取り込み | Export and import |
| CSV で書き出す | Export CSV |
| JSON で書き出す | Export JSON |
| ファイルを確認 | Check the file |
| 追加する / 変わる / 変わらない | Added / Changed / Not changed |
| 飛ばす（同じ id のレコードがもうある） | Skipped (the id is in the data already) |
| 消える | Removed |
| 取り込む | Import |
| 結果を表示し直す | Update the preview |
| 入れる項目 | Goes to the field |
| 結果を表示 | Show the result |
| レコードを表示 | Show the records |
| 新しいレコードを追加 | Add new records |
| 同じ id のレコードを更新 | Update records with the same id |
| すべて置き換える | Replace all records |
| 日付の並び | Date order |
| 年/月/日 | Year/Month/Day |
| 月/日/年 | Month/Day/Year |
| 日/月/年 | Day/Month/Year |
| 文字コード | Text encoding |
| 取り込まない | Do not import |
| 新しい項目 | New field |

### Studio が作る一覧・編集ページ

| 日本語の表示 | 英語の表示 |
|---|---|
| + 新しく作る | + New |
| 編集 | Edit |
| 削除 | Delete |
| 保存 | Save |
| キャンセル | Cancel |
| 受信一覧 | Inbox |
| 受信日時 | Received at |
| 前へ / 次へ | Previous / Next |

### バックアップ

| 日本語の表示 | 英語の表示 |
|---|---|
| バックアップを作る | Create a backup |
| 復元... | Restore... |
| 復元する | Restore |
| 削除... | Delete... |
| このバックアップを削除 | Delete this backup |
| 自分で作成 | Made by you |
| 取り込みの前 | Before an import |
| ファイルを使う前 | Before using the file |
| 復元の前 | Before a restore |
| 破損 | Damaged |
| このプロジェクトのデータを、今は開けません。 | The data of this project cannot be opened right now. |
| このプロジェクトのデータのファイルが壊れています。 | The data file of this project is damaged. |

### プロジェクトの設定

| 日本語の表示 | 英語の表示 |
|---|---|
| タイムゾーン | Time zone |
| 一度に取得する件数の上限（_limit） | Max _limit |
| 1 分あたりの送信の上限 | Public sends per minute |
| 1 日あたりの送信の上限 | Public sends per day |
| 受け付けるレコード数の上限 | Public record cap |
| ファイルの大きさの上限（MB） | Max upload size (MB) |
| フィードを取り直す間隔（分） | Feed cache (minutes) |
| 管理者パスワード | Admin password |
| 管理者パスワードを消す | Remove the admin password |
| メール | Email |
| メールサービス | Mail service |
| SMTP サーバー | SMTP server |
| ポート | Port |
| 暗号化 | Encryption |
| ユーザー名 | User name |
| パスワード | Password |
| メールのパスワードを消す | Remove the mail password |
| 通知の宛先 | Notify to |
| 差出人 | From |
| 自動返信の件名 | Auto-reply subject |
| 自動返信の本文 | Auto-reply text |
| テストのメールを送る | Send a test mail |

### 会員

| 日本語の表示 | 英語の表示 |
|---|---|
| 会員の受け付け | Member registration |
| 使わない | Off |
| 管理者が追加した人だけ | Only people the administrator adds |
| だれでも登録できる | Anyone can register |
| 手元の会員（プレビュー用） | Members on this computer (for the preview) |
| 会員を追加 | Add a member |
| 名前 | Name |
| メールアドレス | Email address |
| はじめのパスワード | First password |
| 登録日時 | Registered |
| 使用中 / 停止中 | Active / Stopped |
| 停止 / 停止をやめる | Stop / Allow again |
| パスワードの再設定 | Reset the password |
| 新しいパスワード | New password |
| 削除... | Delete... |
| この会員を削除 | Delete this member |

公開したサイトの `/_sys/members` でも、「会員の受け付け」のほかは同じ言葉を使います。

### チェック

| 日本語の表示 | 英語の表示 |
|---|---|
| もう一度チェックする | Check again |
| エラー | Error |
| 注意 | Warning |
| 問題は見つかりませんでした | No problems were found |
| すべては調べられませんでした | Not everything could be checked |

### 公開

| 日本語の表示 | 英語の表示 |
|---|---|
| サーバーのアドレス | Server address |
| SSH のポート | SSH port |
| ユーザー名 | User name |
| パスワード | Password |
| または秘密鍵（パスワードの代わり） | Or a private key (instead of the password) |
| ドメイン（HTTPS 用・任意） | Domain (for HTTPS, optional) |
| 公開する | Publish |
| チェックを見る | See the check |
| エラーがあるまま公開する | Publish with these errors |
| サーバーの記録を消す | Forget server |

### 静的サイトの書き出し

| 日本語の表示 | 英語の表示 |
|---|---|
| フォルダ | Folder |
| 選ぶ... | Choose... |
| 書き出す | Export |
| 静的では動かないもの | What does not work on a static host |
| 書き出さないもの | Not exported |
| 前回の書き出し | Last export |

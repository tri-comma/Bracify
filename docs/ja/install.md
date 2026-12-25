# インストールと起動

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/install.md)

Bracify Studio を Windows と Mac で使い始める手順です。zip をダウンロードし、展開して起動します。Node.js は要りません。

## はじめに

この配布物には、開発元を Microsoft や Apple に証明する署名が付いていません。そのため、初めて起動するときに警告が出ます。

- [Bracify の Releases ページ](https://github.com/tri-comma/Bracify/releases)から自分でダウンロードしたものだけを、このページの手順で開いてください。
- 別の場所で手に入れたものは開かないでください。
- 心配なときは、無理に開かないでください。

## ダウンロード

1. [Releases](https://github.com/tri-comma/Bracify/releases) を開き、いちばん新しい版の「Assets」を見ます。
2. お使いの PC に合う zip を選びます（`…` には版の番号が入ります）。

   | PC | 選ぶ zip |
   |---|---|
   | Windows（10 以降） | `Bracify-Studio-…-windows-x64.zip` |
   | Mac（macOS 13 以降）で、「このMacについて」に「チップ」とある | `Bracify-Studio-…-mac-apple-silicon.zip` |
   | Mac（macOS 13 以降）で、「このMacについて」に「プロセッサ」とある | `Bracify-Studio-…-mac-intel.zip` |

   「このMacについて」は、画面の隅のアップルメニューから開けます（[Apple の説明](https://support.apple.com/ja-jp/116943)）。

**「Source code」は選ばないでください。** Studio ではなく、開発者向けのファイルです。`Bracify-Studio-` で始まる zip が無いときは、まだ配布が始まっていません。

Linux 向けの zip はありません。Linux で使う方法（上級者向け）は[ソースからの起動](./deployment.md#開発フロー)にあります。

## 起動する

画面の表示は、Windows や macOS の版によって少し違うことがあります。

### Windows

1. ダウンロードした zip を右クリックし、「すべて抽出」を選んで、画面の指示に従います（[Microsoft の説明](https://support.microsoft.com/ja-jp/windows/zip-and-unzip-files-8d28fa72-f2f9-712f-67df-f80cf89fd4e5)）。zip の中から直接起動しないでください。
2. できた `Bracify-Studio-…` フォルダを開き、`Bracify Studio.exe` をダブルクリックします。
3. Windows が PC を保護したという意味の画面（英語では「Windows protected your PC」）が出たら、「詳細情報」（英語では「More info」）を押し、次に「実行」（英語では「Run anyway」）を押します。

開けないときは、[困ったとき](#困ったとき)を見てください。

### Mac

1. ダウンロードした zip をダブルクリックして展開します。
2. できた `Bracify-Studio-…` フォルダの中の `Bracify Studio` を、「アプリケーション」フォルダに移します。
3. `Bracify Studio` をダブルクリックします。警告が出たら、いったん閉じます。
4. アップルメニューから「システム設定」を開き、「プライバシーとセキュリティ」を選んで、「セキュリティ」のところまで下にスクロールします。
5. 「このまま開く」を押します。このボタンが使えるのは、手順 3 で開こうとしてから約 1 時間です。「このまま開く」の代わりに「開く」があるときは、先にそれを押します。どちらも無いときは、手順 3 からやり直してください。
6. もう一度警告が出たら「開く」を選びます。パスワードを求められたら、Mac にログインするときのパスワードを入れます。

次からは、ダブルクリックだけで開けます。

Apple は、Apple が確認していないアプリをこの方法で開くことを勧めていません。開く前に Apple の説明も読んでください: [Mac でアプリを安全に開く](https://support.apple.com/ja-jp/102445)、[開発元が不明な Mac アプリを開く](https://support.apple.com/ja-jp/guide/mac-help/mh40616/mac)。

## サイトを置く場所

サイトのフォルダは、「書類」や「ドキュメント」など、**`Bracify-Studio-…` フォルダの外**に作ってください。中に作ると、古い版を消すときにサイトも一緒に消えてしまいます。

## 新しい版に入れ替える

自動では更新されません。新しい版を使うときは、次のように入れ替えます。

1. Studio を終了します。
2. 新しい版の zip を[ダウンロード](#ダウンロード)し、展開します。
3. Windows では、新しいフォルダの `Bracify Studio.exe` を起動します。Mac では、「アプリケーション」フォルダの `Bracify Studio` を新しいものに置き換えてから起動します。
4. 起動できたら、古いフォルダを消します。消す前に、中に自分のサイトのフォルダが無いことを確かめてください。

初めて起動したときの警告と手順が、もう一度必要になることがあります。

## 使うのをやめる

1. Studio を終了します。
2. Windows では `Bracify-Studio-…` フォルダを、Mac では「アプリケーション」フォルダの `Bracify Studio` を消します。消す前に、中に自分のサイトのフォルダが無いことを確かめてください。

別の場所に作ったサイトは、そのまま残ります。ホームフォルダの `.bracify` フォルダも残ります。サイトの公開に使う鍵などが入っていることがあるので、Studio をまた使うかもしれないときは消さないでください。

## 困ったとき

| 起きたこと | どうするか |
|---|---|
| `Bracify-Studio-` で始まる zip が見つからない | まだ配布が始まっていません。「Source code」では代わりになりません |
| 会社や学校の PC・Mac で開けない | 管理者の設定で、開けないようになっていることがあります。管理者に相談してください |
| Windows 11 の「スマート アプリ コントロール」に止められた | その PC では、今の配布物を使えません。このアプリだけを許可する方法は[ありません](https://support.microsoft.com/ja-jp/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003)。PC を守る機能なので、切らないでください |
| Mac で、アプリが壊れている、またはコンピュータが破損するという警告が出た | 開かずに消し、Releases ページからダウンロードし直してください。Mac の種類に合う zip かどうかも確かめてください |
| それでも開けない | [Issue](https://github.com/tri-comma/Bracify/issues) で、PC の種類、Windows や macOS の版、出た画面の文を知らせてください |

## ファイルの照合（上級者向け・任意）

zip と同じ場所にある `SHA256SUMS.txt` には、各 zip の SHA-256 の値が書かれています。ダウンロードの途中でファイルが壊れていないかを確かめるためのものです。zip と同じ場所に置いてあるため、改ざんされていない証明にはならず、署名の代わりにもなりません。

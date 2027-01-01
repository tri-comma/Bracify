[English](./README.en.md) | [Español](./README.es.md) | [Português](./README.pt.md) | [简体中文](./README.zh.md) | [한국어](./README.kr.md) | [日本語](./README.md)

<p align="center">
  <img src="./logo.png" alt="Bracify Logo" width="200">
</p>

# Bracify 🚀

> **HTML だけで作る Web フレームワーク。必要なのはマークアップだけ。**
>
> アプリを作るのにターミナルは要りません（GUI の Studio で完結）。CLI は静的ビルド用の任意ツールです。

Bracifyは、HTMLのマークアップだけでWebアプリケーションを構築できるフレームワークです。
プログラミングや複雑な環境構築の壁を減らすことを目指した「HTML-first」な開発体験を提供します。

## Bracifyとは

Bracifyは「マークアップだけでアプリが作れる」というシンプルさを追求しています。

- **React/Vueに疲れたエンジニアへ**: 複雑なビルド設定や重厚なフレームワークの学習から解放されます。
- **マークアップエンジニアへ**: プログラミング不要、あなたのHTMLスキルだけでデータ連携まで、動くWebアプリが作れます。

## Demo

![Demo Animation](./demo.gif)

## Key Concepts

- **HTML Markup Only**: プログラムを書かず、HTMLをマークアップするだけでアプリを作成。
- **Terminal-free Authoring**: ページの作成・プレビュー・データ管理に黒い画面（ターミナル）は不要です。GUI ツール Bracify Studio で完結します。CLI（静的ビルド用）は任意です。
- **Hybrid Rendering**: `file://` (CSR) で開発し、本番はそのままサーバー `https://` (SSR) として公開可能。
- **Minimal Setup**: プロジェクトに設定ファイルやビルド手順は不要です。配布版の Studio に Node.js は不要です（ソースから起動する場合は必要です。下記 Quick Start）。
- **Portable**: プロジェクトはただのHTML。どこへでも持ち運べ、すぐに動かせます。

## Quick Start

まずは簡単なページの作成から始めてみましょう。たったの4ステップで完了します。

### 1. 準備

[Releases](https://github.com/tri-comma/Bracify/releases) から、お使いの PC に合う `Bracify-Studio-…zip` をダウンロードし、展開して起動します（Node.js は不要）。手順は[インストールと起動](./docs/ja/install.md)にあります。「Source code」は Studio ではないので選ばないでください。`Bracify-Studio-` で始まる zip がまだ無いときと Linux では、[ソースから起動](./docs/ja/deployment.md#開発フロー)してください。

Studio が起動したら、「新しく作る」で新しいプロジェクトを作ります（「白紙」を選ぶと、フォルダと `index.html` ができます）。お店の紹介・お知らせ・一覧と登録の[テンプレート](./docs/ja/studio.md#テンプレート)から始めることもできます。画面の詳細は [Studio](./docs/ja/studio.md) を参照してください。

### 2. HTMLの作成

できた `index.html` をいつものエディタで開き（Studio の「ファイルを表示」で場所を表示できます）、以下の内容に書き換えます。

```html
<!DOCTYPE html>
<html>
<head>
  <!-- データソースの指定 -->
  <link data-t-source="info" href="/_sys/data/info.json">
  <script src="bracify.js"></script>
</head>
<body>
  <h1>{info.msg}</h1>
</body>
</html>
```

`<script src="bracify.js"></script>` はクライアント側エンジンの読み込みです（SPA 遷移・ローカル開発モード用。詳細は[プロジェクト構成](./docs/ja/project-structure.md)を参照）。

### 3. データの作成

`/_sys/data/info.json` というファイルを作成し、以下の内容を記述します。

```json
{
  "msg": "Hello Bracify!"
}
```

### 4. 実行

Studio で「プレビューを開始」を押し、「プレビューを開く」を押すと、ブラウザに `Hello Bracify!` と表示されます。
サーバーは起動時に `index.html` と `info.json` を読み込み、メモリ上で SSI（部品結合）を解決してレスポンスを返します。
ファイルを編集して保存すると、OSレベルの監視により、メモリ上のテンプレートも即座に更新されます。

---

## できること

機能ごとに、最小の例を示します。詳しくは[ドキュメント](#ドキュメント)を参照してください。

### データの表示（`data-t-source` とプレースホルダー）

JSON などのデータに名前を付け、`{名前.項目}` でテキストや属性に埋め込みます。URL パラメータは `{?id}` で参照できます。

```html
<link data-t-source="article" href="_sys/data/articles.json?id={?id}">
<h1>{article.title}</h1>
<p>{article.body}</p>
```

### リスト表示（`data-t-list`）

繰り返したい要素に指定すると、データの件数分だけ複製されます。並び替え・件数制限・ページ送りは URL パラメータで指定します。

```html
<link data-t-source="articles" href="_sys/data/articles.json?_sort=id&_order=desc&_limit=5">
<ul>
  <li data-t-list="articles"><a href="article.html?id={articles.id}">{articles.title}</a></li>
</ul>
```

### 条件表示（`data-t-if`）

値の有無、比較（`=` `:gt` など）、AND（スペース）/ OR（カンマ）で要素の表示を切り替えます。

```html
<span data-t-if="status=published">Published</span>
<div data-t-if="price:gte=1000 stock:gt=0">In stock</div>
<div data-t-if="!user.is_login"><a href="login.html">Log in</a></div>
```

### フォームの保存（Data API とサーバー側バリデーション）

標準の `<form>` を Data API に送るだけでデータが保存されます。`required` / `maxlength` / `pattern` などの制約はサーバー側でも検証され、失敗時は `?error=` 付きで元のページに戻ります。

```html
<form method="POST" action="/_sys/data/articles.json" data-t-redirect="articles.html">
  <input type="text" name="title" required maxlength="100">
  <input type="email" name="email" required>
  <button>Save</button>
</form>
<p>{_sys.query.error}</p>
```

### 部品とレイアウト（`data-t-include`）

ヘッダーなどの部品の差し込みと、共通レイアウトへのコンテンツ流し込みができます。

```html
<!-- _parts/layout.html contains <main data-t-content="main-body"></main> -->
<body data-t-include="_parts/layout.html">
  <div data-t-content="main-body"><p>Page content</p></div>
</body>
```

### パイプ（加工フィルタ）

`|` で日付・数値・通貨などの整形や、切り詰め・既定値を適用できます。`date` `number` `currency` `uppercase` `lowercase` `truncate` `default` `ternary` `json` `lines` `markdown` を標準で備えます。

```html
<p>{ article.updated_at | date: 'yyyy/mm/dd HH:MM' }</p>
<span>{ product.price | currency }</span>
<span>{ article.summary | truncate: 10 | uppercase }</span>
```

### SPA ナビゲーション

内部リンクは通常の `<a>` を書くだけで、自動的にページ全体を再読み込みしない遷移になります。JavaScript は不要です。

```html
<a href="book.html?id=1">Book</a>
```

### ローカルモード（`file://`、サーバー不要）

Chrome / Edge で `index.html` をダブルクリックして開き、プロジェクトフォルダを選択するだけで動きます（File System Access API を使用）。ふつうの `<form>` で登録・更新・削除したデータは、手元の `_sys/data/*.json` に保存されます（[フォームの保存](./docs/ja/local-mode.md#フォームの保存)）。各ページに次の 1 行が必要です。

```html
<script src="bracify.js"></script>
```

### Studio のデータ管理と雛形生成

Studio は HTML からエンティティとスキーマを自動で拾い、データの一覧・登録・編集・削除と、一覧・編集ページの雛形の生成を行います。

## 現在の制限

Bracify は開発初期のプロジェクトです。次の点を理解した上でお使いください。

- **ローカルモードでフォームを保存できるのは Chrome / Edge だけ**です。ログイン・パスワード・ファイル・確認画面・通知は使えません（[フォームの保存](./docs/ja/local-mode.md#フォームの保存)）。
- **認証は管理者ログインと会員だけです**。公開したサイト（本番モード）では、データの書き込みは管理者だけに限られ、誰でも送れるフォームは `data-t-access="public"` で開放します（[管理者ログインと書き込みの保護](./docs/ja/auth.md)）。サイトを見る人は[会員](./docs/ja/members.md)として登録・ログインでき、自分が登録したものだけを直す・消す・見るようにもできます。外部サービスでのログインと二段階認証はまだありません。
- **ファイルのアップロードはサーバーモードだけ**です。ローカルモード（`file://`）と静的ビルドは、アップロードしたファイルを扱いません（[ファイルのアップロード](./docs/ja/files.md)）。
- **公開先は、SSH でログインできる Linux サーバーです**。Studio の「公開」で、自分のサーバー（VPS など）に公開・更新できます（[デプロイメント](./docs/ja/deployment.md#studio-から公開する)）。特定のホスティングサービス向けの機能はありません。読み取り専用のサイトなら、静的ビルドを静的ホスティングに置くこともできます。

## ドキュメント

詳しい仕様は `docs/` にあります。

| ファイル | 内容 |
| --- | --- |
| [`docs/ja/README.md`](./docs/ja/README.md) | ドキュメントの目次 |
| [`docs/ja/studio.md`](./docs/ja/studio.md) | Bracify Studio（プロジェクトの一覧、プレビュー、データ管理、公開、表示言語） |
| [`docs/ja/project-structure.md`](./docs/ja/project-structure.md) | プロジェクト構成、レンダリング仕様（SSR / CSR / SPA）、クライアント側エンジンの読み込み |
| [`docs/ja/attributes.md`](./docs/ja/attributes.md) | カスタム属性（`data-t-include` `data-t-source` `data-t-list` `data-t-if` など）、フォームとデータ保存 |
| [`docs/ja/pipes.md`](./docs/ja/pipes.md) | パイプ（加工フィルタ）と標準フィルタ |
| [`docs/ja/data-api.md`](./docs/ja/data-api.md) | Data API（データ操作、サーバー側バリデーション、値の型）とデータ取得の条件指定 |
| [`docs/ja/system-variables.md`](./docs/ja/system-variables.md) | `_sys` 予約変数とシステムプロパティ |
| [`docs/ja/local-mode.md`](./docs/ja/local-mode.md) | ローカル開発モード（`file://`） |
| [`docs/ja/database.md`](./docs/ja/database.md) | データベース設定とルーティングの優先順位 |
| [`docs/ja/deployment.md`](./docs/ja/deployment.md) | ビルド・デプロイと開発フロー |
| [`docs/ja/security.md`](./docs/ja/security.md) | セキュリティ |

## サンプル (Examples)

[`examples/`](./examples/) に、ドキュメントの主要機能を使った実用サンプルアプリ「Bracify Books」（蔵書・読書記録アプリ）があります。サーバーモード（SSR + SQLite）と `file://` のローカル開発モードの両方で、同じファイルのまま動作します。実行方法と「機能 → ファイル」の対応表は [`examples/README.md`](./examples/README.md) を参照してください。

## コントリビューション (Contributing)

本プロジェクトは作者1名で開発を行う方針のため、第三者からの Pull Request は受け付けていません。バグ報告・機能要望・質問などの Issue は歓迎します。詳細は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

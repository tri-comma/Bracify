# 足立塗装 Webサイト（Bracify 版リニューアル）

有限会社 足立塗装（https://www.adachi-tosou.co.jp/）のサイトを、Bracify で全面リニューアルしたプロジェクトです。
HTML とデータ（`_sys/data/*.json` → 起動時に `_sys/data.db` へ取り込み）だけでできており、JavaScript を書かずに運用できます。

- 写真は現行サイトの素材をすべて WebP に変換して使っています（`img/`・`img/works/`。491 枚・約 38MB。元の約 221MB から軽量化）。
- 文章・施工事例・お知らせ・FAQ・資格などは、現行の公開サイトから移しました（2026年12月時点）。

## 1. 更新の設計：どこをデータ（機能）にし、どこを HTML のままにしたか

更新の頻度と、更新する人（IT に詳しくない社員）を基準に分けました。

| 区分 | 内容 | 更新方法 | データ（エンティティ） | 表示するページ |
|---|---|---|---|---|
| **データで更新** | 施工事例（写真・Before/After・仕様・アンケート） | 管理画面「施工事例」 | `works` / `work_photos` / `categories` | トップ（最新6件）、`works.html`（絞り込み・ページ送り）、`work.html?id=`（詳細・前後・関連） |
| **データで更新** | お知らせ | 管理画面「お知らせ」 | `news` | トップ（最新4件）、`news.html`、`news-item.html?id=` |
| **データで更新** | よくある質問 | 管理画面「よくある質問」 | `faqs` | `faq.html`（分類ごと）、`yt.html`（クローンタイル分） |
| **データで更新** | 求人（募集要項） | 管理画面「求人」 | `jobs` | `recruit.html`（`open` が付いたものだけ表示） |
| **データで更新** | 会社情報（電話・FAX・住所・受付時間・LINE・代表者など） | 管理画面「会社情報」 | `site`（1件） | 全ページのヘッダー・フッター・CTA、`company.html` の会社概要 |
| **データで更新** | 保有資格・認定施工店 | Studio の Data 画面 | `licenses` | `company.html`、`service.html`、トップの数字 |
| **データで更新** | 地域貢献の活動 | Studio の Data 画面 | `activities` / `activity_photos` | `community.html` |
| **受け付け（フォーム）** | お問い合わせ（写真・PDF を2点まで添付可） | 誰でも送信 → 管理画面「お問い合わせ」で確認 | `contacts` | `contact.html` → `contact-thanks.html` |
| **受け付け（フォーム）** | Webエントリー（求人応募） | 誰でも送信（入力→確認→完了） → 管理画面「応募」で確認 | `entries` | `recruit.html` → `recruit-confirm.html` → `recruit-thanks.html` |
| HTML のまま | トップのキャッチコピー・強み・流れ、事業内容、YT工法、ドローン、プライバシーポリシー | HTML を直接編集 | — | 各ページ |

HTML のままにしたのは、年に数回も変わらない「会社の考え方・サービスの説明」です。データにすると入力欄が増えて、かえって更新しにくくなるためです。
資格と地域貢献は更新頻度が低いので専用の管理画面は作らず、Studio の Data 画面で編集します。

### 施工事例のデータ項目（`works`）

| 項目 | 内容 |
|---|---|
| `category_id` | 1 市内・戸建て / 2 市外・戸建て / 3 オーナー様・法人様（`categories`） |
| `ward` / `city` / `building` / `customer` / `summary` | カードの見出し（例: 港南区・戸建 A様邸 / 外壁・屋根・附帯物塗装） |
| `scope` / `period` / `spec` / `other_work` / `notes` | 詳細ページの「施工データ」（改行はそのまま表示） |
| `before` / `after` / `survey` | 施工前・施工後・お客様アンケートの画像（管理画面からアップロード） |
| `published` / `featured` | 公開する / おすすめ |
| `sort` | 並び順（大きいほど新しい・上に表示）。新規登録では自動で「最大値+1」が入ります |

施工中の写真は `work_photos`（`work_id` で施工事例とつながる）に1枚ずつ登録します。管理画面の「写真」から追加・並べ替え・削除できます。

## 2. 運用の手順（社員の方向け）

1. **はじめに一度だけ**: Studio でこのフォルダを開き、「Settings」で **管理者パスワード** を設定します。お問い合わせをメールで受け取るときは、同じ画面の「Email」でメールのアカウントを設定し、「Send a test mail」で確認します（設定しなくても、管理画面の受信一覧で確認できます）。
2. **公開**: Studio の「Publish」から、自社のサーバーへ公開します。
3. **更新**: 公開したサイトの `login.html` から管理者パスワードでログインし、管理画面（`admin.html`）で施工事例・お知らせ・FAQ・求人・会社情報を更新します。変更はすぐにサイトへ反映されます。
4. **写真の大きさ**: スマートフォンで撮った写真をそのまま登録できるよう、アップロードの上限を 20MB にしています（Studio の Settings「Max upload size (MB)」で変更できます）。

## 3. デザインの考え方

- **色**: ロゴの三原色（黄・赤・青）を細いラインのアクセントにだけ使い、全体は温かみのある白と深い紺でまとめました。
- **文字**: 見出しは明朝体（Shippori Mincho B1）、本文はゴシック体（Noto Sans JP）、英字の見出しは Cormorant Garamond。
- **動き**: JavaScript を使わず、CSS だけで実現しています（スクロールに合わせた表示、施工事例の Before/After 切り替え、写真の拡大表示、スマートフォンのメニュー、FAQ の開閉）。
- **スマートフォン**: 画面下に「電話・LINE・無料相談」の固定バーを置き、問い合わせまでの距離を短くしました。

## 4. ファイル構成

```
index.html             トップ
works.html / work.html 施工事例 一覧 / 詳細
service.html           事業内容（塗装・防水）
yt.html / drone.html   YT工法 / ドローン点検
company.html           会社案内（概要・資格・沿革・アクセス）
community.html         地域貢献
faq.html               よくある質問
news.html / news-item.html  お知らせ 一覧 / 詳細
recruit*.html          採用情報・Webエントリー
contact*.html          お問い合わせ
privacy.html           プライバシーポリシー
login.html / admin*.html    管理画面（管理者だけが開けます）
_parts/                共通部品（レイアウト・ヘッダー・フッター・CTA・流れ）
css/site.css           サイトのデザイン / css/admin.css 管理画面のデザイン
_sys/data/*.json       初期データ（最初の起動時にデータベースへ取り込み）
_sys/settings.json     プロジェクトの設定（アップロード上限など。Studio の Settings で変更）
img/                   写真（WebP）
bracify.js             ローカルモード（file://）用のエンジンのコピー
```

## 5. 動かし方（開発者向け）

```bash
# リポジトリのルートで（npm install の後）
node engine/start.cjs examples/adachi-tosou 3000 --dev
# http://localhost:3000/
```

Studio を使う場合は、Studio でこのフォルダを開いて「Start Server」を押すだけです。

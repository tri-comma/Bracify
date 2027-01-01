# Bracify ドキュメント

[← トップの README](../../README.md) | 言語: **日本語** | [English](../en/README.md)

Bracify のリファレンスです。日本語版が原本で、英語版は [docs/en/](../en/README.md) にあります。

- [コンセプトと設計原則](./concept.md): 想定する利用者、設計原則、機能を提案するときの確認項目（すべての機能はこれに従います）
- [インストールと起動](./install.md): Bracify Studio のダウンロード、起動、新しい版への入れ替え、困ったとき
- [設定一覧](./settings.md): 利用者が変えられる設定と、その設定方法
- [Bracify Studio](./studio.md): Studio の起動と終了、プロジェクトの一覧、テンプレート、データ管理・設定・会員・チェック・公開・書き出しの画面
- [Studio の用語](./studio-terms.md): Studio の画面の名前と用語の、日本語と英語の対応表
- [プロジェクト構成とレンダリング仕様](./project-structure.md): ディレクトリ構成、エラーページ（`404.html`・`500.html`）、SSR / CSR / SPA ルーティング、クライアント側エンジンの読み込み
- [カスタム属性リファレンス](./attributes.md): `data-t-include` / `data-t-source` / `data-t-required` / プレースホルダー / `data-t-list` / `data-t-if` / `data-t-redirect` / フォーム
- [加工フィルタ（パイプ）](./pipes.md): パイプ構文と標準フィルタ（`date` / `number` / `currency` / `lines` / `markdown` など）
- [Data API](./data-api.md): データ保存（POST / PUT / DELETE）、サーバー側バリデーション、保存される値の型、データ取得の条件指定
- [システム予約変数](./system-variables.md): `_sys`、`{?xxx}` 短縮記法、`_length` などのシステムプロパティ、ソート・ページネーション
- [ローカル開発モード](./local-mode.md): `file://` で動く True Zero Server Mode と、その制限
- [データベース設定](./database.md): `config` テーブルによる接続先の設定とルーティング
- [デプロイメントと開発フロー](./deployment.md): 公開方法（静的ビルド / サーバーモード）と、現時点での開発の進め方
- [セキュリティ](./security.md): 標準の保護機能（エスケープ、URL サニタイズ、アンダースコア・ガード、クロスオリジン保護、書き込みの保護）
- [管理者ログインと書き込みの保護](./auth.md): 管理者パスワード、ログイン・ログアウト、誰でも送れるフォーム（`data-t-access`）、ページの保護、`{_sys.user.role}`
- [会員](./members.md): 登録・ログイン・ログアウト・パスワードの変更、会員だけのページとフォーム、自分が登録したものだけを直す・消す・見る、`{_sys.user}`、会員の管理
- [受信一覧と通知](./notify.md): フォームの送信を受け取る受信一覧、メール通知と自動返信（`data-t-notify`・`data-t-autoreply`）、Webhook
- [ファイルのアップロード](./files.md): `<input type="file">` で画像や書類を保存する、ファイルの検証・配信・見られる人
- [データの書き出し・取り込み・バックアップ](./data-transfer.md): Studio でデータを CSV・JSON に書き出す、Excel などの表を取り込む、バックアップを作って戻す、レコードの検索
- [書き込みフックとカスタムデータソース（上級者向け）](./hooks.md): JavaScript で、保存の前後の処理とデータソースを足す。許可のしくみ

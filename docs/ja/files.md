# ファイルのアップロード

[← ドキュメント一覧](./README.md) | 言語: **日本語** | [English](../en/files.md)

フォームの `<input type="file">` で、画像や書類などのファイルを保存できます。商品の画像・プロフィールの写真・応募書類のように、ファイルをデータと一緒に保存したいときに使います。

サーバーモード（SSR）だけの機能です。ローカルモード（`file://`）には書き込みが無いため、アップロードもできません（[#56](https://github.com/tri-comma/Bracify/issues/56)）。

## ファイルを送るフォーム

フォームに `enctype="multipart/form-data"` を付け、`<input type="file">` を置きます。

```html
<form method="POST" action="/_sys/data/books.json" enctype="multipart/form-data" data-t-redirect="/books.html">
  <label for="title">書名</label>
  <input id="title" name="title" required>
  <label for="cover">表紙の画像</label>
  <input id="cover" type="file" name="cover" accept="image/*" required>
  <button>保存</button>
</form>
```

- `enctype="multipart/form-data"` が無いと、ブラウザはファイルの中身を送りません。その場合は保存せず、「ファイルを送るフォームには enctype="multipart/form-data" が必要です。」というエラーでフォームに戻ります（[入力エラーの表示](./data-api.md#入力エラーの表示フォームに戻る入力内容を残す)）。
- 1 つの欄で送れるファイルは 1 つです（`multiple` は使えません）。1 回の送信で送れるファイルは 5 つまでです。
- JSON の送信では、ファイルの欄の値は無視します（ファイルは JSON では送れません）。
- ファイルを送るフォームでは、[確認画面](./data-api.md#確認画面)（`data-t-confirm`）は使えません（無視して、そのまま保存します）。

## 保存される値

ファイルの欄には、次の形の値が保存されます。

```json
{
  "cover": {
    "url": "/_sys/files/Xq3...k9A",
    "name": "表紙.png",
    "size": 48213,
    "type": "image/png"
  }
}
```

| 項目 | 内容 |
|---|---|
| `url` | ファイルを表示・ダウンロードする URL です。推測できない文字列を含みます。 |
| `name` | 送られたときのファイル名です（フォルダの部分や制御文字は取り除きます）。 |
| `size` | 大きさ（バイト）です。 |
| `type` | ファイルの種類（MIME タイプ）です。Bracify が中身を見て決めます（下の「ファイルの種類の確認」）。 |

ページでは、ほかの値と同じように表示できます。

```html
<img src="{book.cover.url}" alt="{book.title}">
<a href="{book.cover.url}">{book.cover.name}</a>（{book.cover.size} バイト）
```

## 検証

[サーバー側バリデーション](./data-api.md#サーバー側バリデーション)に、ファイルの欄の検証が加わります。違反したときは保存せず、ファイルも残しません。

- **`required`**: ファイルが選ばれていなければ拒否します。
- **`accept`**: `accept="image/*"`・`accept="image/png,image/jpeg"`・`accept=".pdf"` のような指定に合わないファイルは拒否します。拡張子と、Bracify が中身から判断した種類の両方を確かめます（拡張子だけ変えたファイルは通りません）。
- **大きさ**: 1 つのファイルの大きさの上限は、Studio の設定画面の「ファイルの大きさの上限（MB）」で決めます（既定は 5 MB）。超えたファイルは拒否します。誰でも送れるフォームでも同じ上限で受け付け、ファイル以外の部分には[スパム対策](./auth.md#誰でも送れるフォームの保護スパム対策)の本文の大きさの上限（32KB・100 項目）がそのまま働きます。

エラーの文は[入力エラーの表示](./data-api.md#入力エラーの表示フォームに戻る入力内容を残す)の表に加わります。

| 違反 | 日本語 | 英語 |
|---|---|---|
| ファイルが選ばれていない | {label}を選んでください。 | Please choose {label}. |
| `accept` に合わない | {label}の種類が正しくありません。 | {label} is not an allowed file type. |
| 大きすぎる | {label}は{max} MB 以下にしてください。 | {label} must be {max} MB or smaller. |
| `enctype` が無い | ファイルを送るフォームには enctype="multipart/form-data" が必要です。 | A form that sends files needs enctype="multipart/form-data". |

入力エラーでフォームに戻ったとき、選んでいたファイルは残りません（ブラウザの仕組み上、ファイルの欄に値を戻せないためです）。もう一度選んでください。

## ファイルの種類の確認

Bracify は、ファイルの先頭の内容から種類を判断します。

- 画像（PNG・JPEG・GIF・WebP）と PDF は、中身が本当にその形式のときだけ、その種類として扱います。
- それ以外のファイルは `application/octet-stream`（種類を問わないファイル）として扱います。
- SVG と HTML は、中にスクリプトを書けるため、画像やページとしては扱いません（`application/octet-stream` になり、ダウンロードとしてだけ配ります）。

## ファイルの配信と、見られる人

ファイルは `url`（`/_sys/files/<ID>`）で配信します。

- **管理者が保存したファイル**（商品の画像など）: 誰でも見られます。
- **誰でも送れるフォーム（`data-t-access="public"`）と会員だけのフォーム（`data-t-access="user"`）から送られたファイル**（応募書類など）: 管理者としてログインしたときだけ見られます。ほかの人には、送った本人や会員にも、404 を返します。訪問者の個人的な書類が公開されないようにするためです。
- 開発モード（Studio のプレビュー）では、[書き込みの保護](./auth.md#既定の動き)と同じく、ログインしていなくても見られます（ログに警告を出します）。

配信のときの安全のための扱い:

- 画像（PNG・JPEG・GIF・WebP）は、ページの中に表示できるように配信します。
- それ以外（PDF を含む）は、ダウンロードとして配信します（`Content-Disposition: attachment`）。
- どのファイルにも `X-Content-Type-Options: nosniff` を付け、ブラウザが種類を推測しないようにします。

## 更新と削除

- **更新（`PUT`）**: 新しいファイルを送ると置き換え、前のファイルを消します。ファイルを選ばずに送ると、今のファイルが残ります（[部分更新](./data-api.md#部分更新put)）。
- **削除（`DELETE`）**: レコードを消すと、そのレコードのファイルも消します。ただし、Studio の[取り込み・復元](./data-transfer.md#バックアップに入らないもの)で消えたレコードのファイルは、元に戻せるように残します。
- 保存に失敗した送信のファイルは残しません。

## 保存場所と公開

- ファイルは、データと同じフォルダの `uploads` に保存します（プレビューではプロジェクトの `_sys/uploads`）。`_sys` は外から直接読めません（403）。
- Studio から公開するとき、ファイルはデータ（`data.db`）と同じ扱いです。サーバーにまだデータが無い最初の公開でだけ、手元の `_sys/uploads` を送ります。その後はサーバーのファイルが正となり、公開しても上書きしません（[Studio から公開する](./deployment.md#studio-から公開する)）。
- ローカルモードと CLI ビルド（`bracify build`）は、アップロードしたファイルを扱いません。

## Studio

- **設定画面**: 「ファイルの大きさの上限（MB）」で、1 つのファイルの大きさの上限を決めます（1〜100、既定は 5）。
- **データの画面**: ファイルの欄は、ファイル名（`name`）のリンクとして表示します。Studio のデータの画面からはファイルを送れません。ファイルを送るには、プロジェクトのページのフォームを使います。
- **雛形**（「一覧・編集ページを作る」）: スキーマにファイルの欄があると、生成する編集ページのフォームに `enctype="multipart/form-data"` と `<input type="file">`（`accept` 付き）を入れ、一覧ページにはファイルへのリンク（画像の欄は `<img>`）を出します。

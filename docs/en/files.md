# File uploads

[← Documentation index](./README.md) | Language: [日本語](../ja/files.md) | **English**

Forms can save files such as images and documents through `<input type="file">`. Use it when a file belongs with the data: a product image, a profile photo, an application document.

This is a server mode (SSR) feature. In local mode (`file://`), a form sent with a file is refused and nothing is saved ([forms that local mode does not save](./local-mode.md#forms-that-local-mode-does-not-save)).

## Forms that send files

Add `enctype="multipart/form-data"` to the form and put an `<input type="file">` in it.

```html
<form method="POST" action="/_sys/data/books.json" enctype="multipart/form-data" data-t-redirect="/books.html">
  <label for="title">Title</label>
  <input id="title" name="title" required>
  <label for="cover">Cover image</label>
  <input id="cover" type="file" name="cover" accept="image/*" required>
  <button>Save</button>
</form>
```

- Without `enctype="multipart/form-data"` the browser does not send the file's content. Nothing is saved then, and the visitor goes back to the form with the error "A form that sends files needs enctype="multipart/form-data"." ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).
- One field sends one file (`multiple` is not supported). One send carries at most 5 files.
- In a JSON send the value of a file field is ignored (files cannot be sent as JSON).
- Forms that send files cannot use a [confirmation page](./data-api.md#confirmation-page) (`data-t-confirm` is ignored and the send is saved directly).

## Stored values

A file field stores a value of this shape:

```json
{
  "cover": {
    "url": "/_sys/files/Xq3...k9A",
    "name": "cover.png",
    "size": 48213,
    "type": "image/png"
  }
}
```

| Key | Content |
|---|---|
| `url` | The URL that shows or downloads the file. It contains a string that cannot be guessed. |
| `name` | The file name it was sent with (folder parts and control characters removed). |
| `size` | The size in bytes. |
| `type` | The kind of file (MIME type), decided by Bracify from the content (see "How the file type is checked" below). |

Pages show it like any other value:

```html
<img src="{book.cover.url}" alt="{book.title}">
<a href="{book.cover.url}">{book.cover.name}</a> ({book.cover.size} bytes)
```

## Validation

[Server-side validation](./data-api.md#server-side-validation) also checks file fields. A send that breaks a rule is not saved, and its files are not kept.

- **`required`**: refused when no file is chosen.
- **`accept`**: a file that does not match a value such as `accept="image/*"`, `accept="image/png,image/jpeg"` or `accept=".pdf"` is refused. Both the extension and the type Bracify detects from the content are checked (renaming a file does not get it through).
- **Size**: the maximum size of one file is set with "Max upload size (MB)" on the Studio settings screen (default 5 MB). Larger files are refused. Forms anyone can send accept files up to the same limit; everything except the files still falls under the body size limit of the [spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection) (32 KB, 100 fields).

The messages join the table in [showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept):

| Rule | Japanese | English |
|---|---|---|
| No file chosen | {label}を選んでください。 | Please choose {label}. |
| Does not match `accept` | {label}の種類が正しくありません。 | {label} is not an allowed file type. |
| Too large | {label}は{max} MB 以下にしてください。 | {label} must be {max} MB or smaller. |
| No `enctype` | ファイルを送るフォームには enctype="multipart/form-data" が必要です。 | A form that sends files needs enctype="multipart/form-data". |

When an input error sends the visitor back to the form, the chosen files are not kept (browsers do not allow filling a file field back in). The visitor chooses them again.

## How the file type is checked

Bracify decides the type from the start of the file's content.

- Images (PNG, JPEG, GIF, WebP) and PDF get their type only when the content really is that format.
- Any other file is treated as `application/octet-stream` (a file of any kind).
- SVG and HTML can contain scripts, so they are never treated as images or pages: they become `application/octet-stream` and are only offered as downloads.

## Serving files, and who can see them

Files are served at their `url` (`/_sys/files/<ID>`).

- **Files saved by the administrator** (product images and the like): anyone can see them.
- **Files sent through a form anyone can send (`data-t-access="public"`) or a member-only form (`data-t-access="user"`)** (application documents and the like): only the logged-in administrator can see them; everyone else, including the sender and members, gets 404. This keeps visitors' personal documents from becoming public.
- **Files of [data that records its creators](./members.md#change-delete-and-see-only-your-own-records)**: a member can see the files now in the records they created. For other people's files, the two rules above apply.
- **Files of data with `data-t-read`**: only the administrator and, with `data-t-read="owner"`, the member who created the record can see them; everyone else gets 404. The same goes for files the administrator saved, and files saved before `data-t-read` was written. When the forms cannot be read, and for data without a `data-t-read` found [when there is a folder Bracify has no permission to read](./members.md#rules-for-what-can-be-seen-data-t-read), only the administrator can see them.
- In development mode (the Studio preview) they can be seen without logging in, as with [write protection](./auth.md#default-behaviour) (a warning is logged).

For safety, files are served like this:

- Images (PNG, JPEG, GIF, WebP) are served so that pages can show them.
- Everything else, PDF included, is served as a download (`Content-Disposition: attachment`).
- Every file gets `X-Content-Type-Options: nosniff`, so browsers never guess the type.

## Updating and deleting

- **Update (`PUT`)**: sending a new file replaces the old one, which is deleted. Sending without choosing a file keeps the current file ([partial update](./data-api.md#partial-update-put)).
- **Delete (`DELETE`)**: deleting a record deletes its files too. However, the files of records that go away through an [import or a restore](./data-transfer.md#what-is-not-in-a-backup) in Studio stay, so that the records can be brought back.
- Files of a send that could not be saved are not kept.

## Where files are stored, and publishing

- Files are stored in `uploads` in the data folder (in the preview, the project's `_sys/uploads`). `_sys` cannot be read directly from outside (403).
- Publishing from Studio treats files like the data (`data.db`): the local `_sys/uploads` is sent only on the first publish, while the server has no data yet. After that the server's files are the real ones, and publishing never overwrites them ([publishing from Studio](./deployment.md#publishing-from-studio)).
- Local mode and the CLI build (`bracify build`) do not handle uploaded files.

## Studio

- **Settings screen**: "Max upload size (MB)" sets the maximum size of one file (1 to 100; default 5).
- **Data screen**: file fields are shown as a link with the file name (`name`). Files cannot be sent from the Studio Data screen; use the forms on the project's pages.
- **Scaffold**: when the schema has a file field, the generated edit page's form gets `enctype="multipart/form-data"` and an `<input type="file">` (with `accept`), and the list page links to the file (an `<img>` for image fields).

# Exporting, importing and backing up data

[← Documentation index](./README.md) | Language: [日本語](../ja/data-transfer.md) | **English**

On the screens of Bracify Studio, you can export the data of your site to a file that Excel or Google Sheets opens, import a table you already have, and put the data back to an earlier state. No commands or settings are needed.

- [Export](#exporting-data): count inquiries in Excel, hand a list of products to someone
- [Edit an exported table and put it back](#editing-an-exported-table-and-putting-it-back): change many prices at once in Excel
- [Import](#importing-data): register a list of products or members in one go
- [Backups and restore](#backups-and-restore): bring back data deleted by mistake
- [Finding records](#finding-records-search-sorting-and-pages): search, sorting and pages when there are many records

This is about **the data of the project on your computer** (the data Studio and the preview use). Data received by a published site is on its server ([the data of a published site](#the-data-of-a-published-site)).

## Exporting data

1. Open the project in Studio, press "Data", and choose a kind of data (an entity).
2. Under "Export and import", press "Export CSV" or "Export JSON". The file is saved.

| File | Good for |
|---|---|
| **CSV** | Viewing and editing in Excel or Google Sheets |
| **JSON** | Moving to another project, keeping the data as it is. The difference between numbers, true/false values, lists and so on is kept |

All records of the entity are exported, even while you are searching or sorting.

> **Take care with personal information**: the exported file has the names, email addresses and so on of your inquiries as they are. Check the content before you hand it to someone, put it in a shared folder or mail it. Delete it when you no longer need it.

### What is not exported

- **Password fields**: fields that are `type="password"` in a form are in neither the CSV nor the JSON file ([password fields](./data-api.md#password-fields)). A field that has a password input in no form cannot be recognized, so check before you export. When the pages of the project cannot be read, so that it is not known which fields are passwords, nothing is exported and the reason is shown.
- **The creator**: the creator of data where people [change, delete and see only their own records](./members.md#change-delete-and-see-only-your-own-records) is in neither the CSV nor the JSON file, and an import cannot set it (also after the declaration is removed). The creator of a record with the same `id` stays, both when updating and with "Replace all records", and added records get none (only the administrator can edit them). Backups include it, and restoring brings it back.
- **The content of uploaded files**: a file field has only the file name (in JSON, the stored information too). The files are in the `_sys/uploads` folder of the project.

### The CSV file

- The first line has the names of the fields, and the records start on the second line. The file is saved in a form that Excel recognizes (UTF-8 with BOM), so that text is not garbled.
- There are also columns for `id` (the value that tells records apart) and for the created and updated times (`_created_at`, `_updated_at`). They are used when you import the edited table again, so do not delete or change the `id` column.
- A nested field such as `meta.isbn` becomes the column `meta.isbn`.
- Several values (a multiple choice, for example) go into one cell, as `["red","blue"]`.
- A cell without a value is empty. When there is no record at all, the file has only the first line.

#### Cells that start with "'"

The following values are exported with a `'` in front. The import takes this `'` off by itself. Leave it where it is.

- Texts that start with `=`, `+`, `-`, `@` and the like: so that a spreadsheet does not run them as a formula. A text sent through a form may hold a malicious formula.
- Texts that read as a number, a date or a time as a whole (such as `09012345678`, `1.10`, `1-2-3`, `2026-12` or `true`), and numbers longer than 11 characters: so that a spreadsheet does not drop the leading `0`, turn them into another date or round them.

Sentences, addresses, postal codes such as `100-0001`, short numbers such as `42` that stay the same when they are read as a number, and values of number fields such as `-5` do not get it. Neither do the fields that are a date or a time in your forms (`type="date"` and so on), so Excel can sort them as dates.

## Editing an exported table and putting it back

1. Export with "Export CSV", then open the file in Excel or the like and edit it. Do not change the `id` column or the first line.
2. Save it as CSV. In Excel, choose "CSV UTF-8 (Comma delimited)".
3. On the screen of the entity, choose the file and press "Check the file".
4. As the way of importing, choose **"Update records with the same id"** and press "Update the preview". With "Add new records", which is selected at first, existing records do not change.
5. Look at the examples of changed records for changes you did not make, then press "Import".

- Deleting a row in the table does not delete its record. To delete it, use "Delete" on the Data screen.
- Values that seem to have lost a leading `0` are shown as a warning. A number that lost digits (such as `4.90123E+12`), `#####` or `#NAME?`, and a long text that seems to have been cut at Excel's limit for a cell (32,767 characters) are errors. For data with long texts, use JSON.
- When the table has a date field, the check screen shows "Date order". It is "Year/Month/Day" at first. If your Excel saves dates like `12/25/2026`, choose "Month/Day/Year" or "Day/Month/Year" and press "Update the preview". Dates that do not fit the order are errors. A date such as `1/5/2026` can be read both ways, so check in the examples that the month and the day are not swapped.
- A Shift_JIS file, which a Japanese Excel saves as plain "CSV", can be imported too. If the text on the check screen is garbled, choose another "Text encoding". The columns are matched again, but those on "Do not import" stay that way.
- `.xlsx` files cannot be imported. Save the table as CSV.

## Importing data

1. On the screen of the entity, under "Export and import", choose a CSV or JSON file and press "Check the file". **Nothing in the data changes at this point.**
2. The check screen shows the following. After you change the way of importing or the columns, press "Update the preview" to see the result again.
   - The way of importing
   - Which column of the file goes to which field
   - How many records are added, changed, unchanged and removed, with examples
   - Errors and warnings
3. If all is well, press "Import". To stop, press "Cancel".

Importing and restoring do not run [write hooks](./hooks.md) (advanced). For data that has one, the screen says that totals, stock and the like are not calculated.

An import is done **completely or not at all**. If it fails on the way, no part of it stays. Also, a [backup](#backups-and-restore) is made automatically just before the import. If the backup cannot be made, nothing is imported. When an import fails and nothing changed, the backup made for it is removed.

If the data changes while the check screen is open (a form was sent, for example), nothing is imported and the result is shown anew. The check screen stops working after 30 minutes without use, or when you quit Studio. When you choose another file for the same entity, or start a check for a fourth entity, the older check stops working too. Choose the file again.

### Ways of importing

| Choice | What it does |
|---|---|
| **Add new records** (selected at first) | Adds the records of the file. Rows whose `id` is already in the data are skipped (their values are not checked either). Existing records do not change |
| **Update records with the same id** | Updates records that have the same `id` with the content of the file. Fields without a column in the file keep their value. Rows with an empty `id`, or with an `id` that is not in the data, are added. A file without an `id` column, or whose `id`s are all empty, is an error, because every record would be added a second time |
| **Replace all records** | Makes the data exactly what is in the file. **Records that are not in the file are removed.** Values of fields that have no column in the file, or that are set to "Do not import", are removed too |

- A row with an empty `id` gets a new one. The same `id` twice in the file, or an `id` with a space before or after it, is an error, for example.
- **Created and updated times**: the created time of existing records does not change. The updated time becomes the time of the import only for records whose content changed. Added records keep the times in the file, or get the time of the import when there are none.
- A file without any record cannot be imported (so that nothing is wiped by mistake).

### Columns and fields

A column whose name is that of a field, or the label (`<label>`) of an input in your forms, is matched automatically. Otherwise, choose the field on the check screen.

- A column that matches nothing becomes a new field with that name. A new field cannot have a name that starts with `_`. For columns you do not need, choose "Do not import". A column with a name like "password" is on "Do not import" from the start.
- **Fields with a name such as `電話番号` (not in A-Z letters)**: the imported values are shown in the list on the Data screen, but cannot be edited there. To edit them too, make a form on a page before you import, with an English name and your own label: `<label>電話番号 <input name="tel"></label>`. A column whose name is the label then goes to `tel` by itself. If you have imported already, make the form, export a CSV, copy the values of `電話番号` **only into the empty cells** of `tel`, and import it with "Update records with the same id". Copy a leading `'` along with the value. Leave the cells of `tel` that already have a value as they are (the old field `電話番号` stays too).
  - Even with such a name, a page can show the value with `{members.電話番号}`. However, for a form with `<input name="電話番号">` the server does not check `required`, `maxlength` and so on.
- **Password fields cannot be imported.** Such a column is not used, and its values are not shown. The stored passwords of records with the same `id` stay, both when updating and with "Replace all records". The password of a record that is removed because it is not in the file goes with the record. Added records have no password: enter it with a form of your project (the check screen and the result remind you).
- **File fields cannot be imported either.** The files of records with the same `id` stay as they are.

### How values are converted

Everything in a CSV file is text, so values are converted to suit the forms of the project ([stored value types](./data-api.md#stored-value-types)). Fields that are in no form follow the values already in the data.

| Field | What you can write |
|---|---|
| Number | `1200`, `-3.5`, `1,200` |
| Checkbox | `TRUE`, `FALSE`, `1`, `0` |
| Date, time | `2026-12-25`, `2026/12/25`; `09:30`, `9:30`. For an order such as `12/25/2026`, choose the "Date order" |
| Several values | `["red","blue"]`; for a single one, `red` |

- **A cell left as it was exported does not change the value**: for a record with the same `id`, a field whose cell is the same as in an export keeps its current value. If you import an exported CSV as it is with "Update records with the same id", every record is "unchanged".
- **Empty cells**: in an added record, the field is left out. When updating, emptying a cell that has a value now clears the value (a checkbox is unchecked).
- **Checks**: values that do not fit the `required`, `maxlength`, `min`, `max`, choices and so on of your forms are shown as errors with the row number. Emptying a required field is an error too (one that was empty already is not). A decimal with too many digits to be stored as it is is rounded at the end, with a warning. While there is any error, you cannot press "Import". Correct the file and choose it again.
- **An empty field and a field without a value** cannot be told apart in CSV. If the difference matters, or a field mixes numbers and text and you move it to another project, use JSON.

### Size of a file to import

A file can have up to 10 MB, 50,000 records, 200 columns (in JSON, 200 fields per record) and 1,000,000 cells in all (the first line with the names is not counted). Split a larger one and import the parts with "Add new records".

### One-record data (site settings and the like)

For [one-record data](./data-api.md#one-record-data-site-settings-and-the-like) such as site settings, only a file with one record can be imported. It updates that record (the file does not need an `id`). A file with two or more records cannot be imported, because it would split the site settings.

### When there is a data file (`_sys/data/*.json`)

The result of an import is also written to the data file, by the same rules as an edit in Studio. It is not written when the file and the data are not in step, or when the entity has a password field ([data files](./data-api.md#data-files-_sysdatajson)). Before you import personal information such as a list of members, check that the data file is not in Git and is not published.

## Backups and restore

Under "Backups" on the "Data" screen, you can make backups of the data and restore them later.

### Making a backup

Press "Create a backup". All entities as they are at that moment are saved in one file, which is added to the list with its date and time. You can do this while a preview is running.

A backup is also made automatically:

- just before an import ("Before an import")
- just before "Use the file" replaces the data with the content of the file ("Before using the file")
- just before a restore ("Before a restore")

Of the automatic ones, the newest 20 and those of the last 30 days are kept; older ones are deleted. The ones you made stay until you delete them. The list shows the size of each and the total; when they take too much space, open "Delete..." and press "Delete this backup" (automatic ones too). A deleted backup cannot be brought back. No backup is made when the free space on the disk is less than twice the size of the data (`_sys/data.db`).

Editing or deleting single records, and editing a data file (`_sys/data/*.json`) directly, make no automatic backup. Make one yourself before large changes.

### Restoring

1. Press "Restore..." at the date and time you want to go back to.
2. The check screen shows, for each entity, the number of records now and after the restore. Check the entities to restore. For an automatic backup, only the entities which that operation changed are checked at first. Where a restore would remove records added since then, their number is shown (for a backup you made, such entities are unchecked at first).
3. Press "Restore".

- The data of the entities you chose is replaced with what it was when the backup was made. **Anything added or changed since then is gone.** An entity that did not exist then becomes empty. Uncheck the entities you do not want to restore.
- The state just before the restore is backed up automatically. If you restored by mistake, go back with "Before a restore" in the list.
- If the restore fails on the way, the current data stays as it is.
- Data files (`_sys/data/*.json`) are not rewritten. When the restored content differs from the file, you can choose which to use on the screen of the entity. **"Use the file" replaces what you restored with the content of the file.** Do not press it if you want to keep what you restored.

### What is not in a backup

- **Uploaded files**: images and documents are not included. Imports and restores never delete files, so records that went away through them come back with their files. Files that were deleted when you deleted a record with a form or on the Data screen, or when a file was replaced, do not come back. The check screen of a restore shows how many files are missing. To keep them, copy the `_sys/uploads` folder too.
- The files of records that went away through "Replace all records" and the like stay in `_sys/uploads`, and someone who knows the URL may be able to open them (depending on [who can see them](./files.md#serving-files-and-who-can-see-them)). The check screen of the import shows how many stay. For documents that must not be seen, delete the record with "Delete" on the Data screen (its files are deleted too).
- **Pages and settings**: HTML and other files, the content of Settings and the admin password are not included.
- **Members**: [members](./members.md) are not included, and restoring does not change them. To keep a copy, stop the preview and copy the `_sys/members` folder (for a published site, `~/.bracify/sites/<project id>/data/members` on the server).
- **Data in external databases**: entities connected to an [external database](./database.md) are not included.

### Where backups are, and handling them

Backups are in the `_sys/backups` folder of the project. This folder is not on the web, and it is not included in a publish from Studio, a static export or Git.

> **They hold passwords and personal information**: so that everything comes back as it was, a backup has password fields and personal information as they are. Before you hand the project folder to someone, delete `_sys/backups`. The data itself, `_sys/data.db`, holds the same information.

- **They also hold what you deleted**: a backup keeps personal information that you deleted later, and passwords from before they were changed. When someone asks you to delete their information, also delete the backups that hold it, with "Delete...".
- The backups are on the same computer. Against a breakdown or loss, copy the whole project folder to another place.
- To keep the backups out of Git, a `.gitignore` file is made in this folder automatically. When it was changed so that backups could go into Git, no backup is made, imports and restores do not run either, and the reason is shown. Delete `_sys/backups/.gitignore` and try again.
- A backup marked "Damaged" cannot be restored, because its file is broken or its content is not right.

### When the data file cannot be opened

When the data itself, `_sys/data.db`, cannot be opened or is damaged, the Data screen says so. The backups are not the cause: **do not delete any backup**.

First stop the preview, close other programs that have the project open, and open the screen again. If that does not help, it depends on the message.

**"The data of this project cannot be opened right now."**: the data is not necessarily damaged. Do not move or delete the files in `_sys`. Restart the computer, and check that the project folder is connected (if it is a shared folder or an external disk) and that you may write to it. If it still cannot be opened, quit Studio, make a copy of the whole project folder, and try to open that copy with "Open project".

**"The data file of this project is damaged."**: to protect the data that is left, records cannot be added, edited or deleted, and nothing can be imported, backed up or restored, until this is solved. With a usable backup, you can go back with these steps. The message disappears once you begin, so write the steps down first.

1. Entities that show a number of records can still be read. Save them with "Export JSON".
2. Quit Studio. In the `_sys` folder of the project, move `data.db`, and every file whose name starts with `data.db-`, to another folder. Keep them; do not delete them. Do not move the **folder** called `data`.
3. Open Studio. No records are shown yet (entities with a data file, `_sys/data/*.json`, show the content of the file). Before you start the preview, go to "Backups" and press "Restore..." at the newest backup from before the problem. Check every entity, and press "Restore". Restoring does not change the data files. If the file of an entity was newer than the backup, press "Use the file" on the screen of that entity after restoring, to use the content of the file.
4. Import the files of step 1 with "Update records with the same id" to get back the records added after the backup as well (password fields do not come back this way, because they are not in exported files).

- To undo this, quit Studio, move the new `data.db` and the files whose names start with `data.db-` elsewhere, and then put back all the files you moved in step 2, under their original names.
- **Without a usable backup** (those marked "Damaged" or "Before a restore" do not count), do not move or delete any file. Export the entities that can be read, and look for a copy of the project folder. If you have one, then after step 2 and before you open Studio, put the `data.db` of the copy, and any files of the copy whose names start with `data.db-`, into `_sys`.
- You get the data as it was when that backup was made. The connection settings of an [external database](./database.md) are not in it, so set them again if you use one.

## Finding records (search, sorting and pages)

The screen of an entity shows 50 records at a time.

- **Search**: enter words (up to 200 characters) in "Search" to show only the records that contain them. It works like the [keyword search](./data-api.md#keyword-search-_q-_q_in). Password and file fields are not searched.
- **Sorting**: press the name of a column to sort by that field. Press it again for the reverse order. You cannot sort by a password field.
- **Fields that cannot be edited**: fields whose name has characters other than A-Z, a-z, 0-9, `_`, `-` and `.` (such as `電話番号`) are in the list, but not in "Edit". Saving with "Edit" keeps their values. To change them, [edit an exported table and put it back](#editing-an-exported-table-and-putting-it-back). When such a name looks like a password (`暗証番号`, for example), "Hidden" is shown instead of the value, and the field is neither searched nor sorted. When a value has such a name inside it, only that part is shown as "Hidden", and you cannot sort by that column (all of it is in exported files).
- **When the password fields are not known**: when a page of the project cannot be read, so that it is not known which fields are passwords, nothing is searched, and all records and the reason are shown. An import stops with the reason too.
- **Pages**: "Previous" and "Next" go to the pages before and after.

## With an external database (advanced)

Entities routed to an [external database](./database.md) can only be exported. They cannot be imported, backed up or restored, because Studio cannot guarantee that they go back to how they were after a failure. Use the means of that database.

## The data of a published site

These screens cannot export, import or back up the data of a published site. See what a published site received on a page that only the administrator can open, such as the [inbox](./notify.md#inbox), and its members at [`/_sys/members` of the published site](./members.md#members-of-the-published-site-_sysmembers). Importing or restoring on your computer does not change the data on the server by itself. Publishing again does not overwrite data received there by forms and the like either. However, an entity that has a data file (`_sys/data/*.json`) and has not been written to on the server yet takes the content of the new file when you publish ([publishing and data](./deployment.md#what-studio-does)).

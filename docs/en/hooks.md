# Write hooks and custom data sources (advanced)

[← Documentation index](./README.md) | Language: [日本語](../ja/hooks.md) | **English**

**This page is only for people who write JavaScript (Node.js).** Everything in Bracify — making a site, saving data, publishing — works without reading it.

By putting JavaScript files (called "code" on this page) into a project, you can do two things that HTML alone cannot.

| Kind | Where | What it does |
|---|---|---|
| Write hook | `_sys/hooks/<entity>.cjs` | Calculates values or refuses before data is created, updated or deleted, and tells others afterwards |
| Custom data source | `_sys/sources/<name>.cjs` | Gives totals or the result of an external API to `data-t-source` |

- **Code does not run until you allow it.** Opening or previewing a project that somebody gave you never runs its code ([allowing code](#allowing-code)).
- **It runs on the server only**, not in a static export, the CLI build or local mode ([where it does not run](#where-it-does-not-run)).
- **The API may change until Bracify 1.0.** Changes are written in the changelog.
- Nothing changes for a project that has neither kind of file.

## Example: calculating a total and taking from stock

Creating an order (`orders`) calculates the total from the price of the product (`products`) and takes the quantity from its `stock`. Changing or deleting the order puts the stock back.

```html
<!-- order.html -->
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Order</title>
  <link data-t-source="products" href="_sys/data/products.json">
</head>
<body>
  <p data-t-if="_sys.query.error">{_sys.query.error}</p>
  <form method="POST" action="/_sys/data/orders.json" data-t-access="public" data-t-redirect="/order.html">
    <label for="product">Product</label>
    <select id="product" name="product" required>
      <option data-t-list="products" value="{products.id}">{products.name} ({products.stock} left)</option>
    </select>
    <label for="quantity">Quantity</label>
    <input id="quantity" name="quantity" type="number" min="1" step="1" required>
    <button>Order</button>
  </form>
</body>
</html>
```

```json
[
  { "id": "apple", "name": "Apple", "price": 150, "stock": 10 },
  { "id": "orange", "name": "Orange", "price": 80, "stock": 3 }
]
```

The JSON above goes into `_sys/data/products.json`, and the code below into `_sys/hooks/orders.cjs`.

```js
// _sys/hooks/orders.cjs
module.exports = {
  async beforeWrite(record, ctx) {
    // Update and delete: put the earlier quantity back into stock (not when the product is gone, or for an old order without a valid quantity)
    const old = ctx.before;
    if (old && old.product && Number.isInteger(old.quantity) && await ctx.data.get('products', old.product)) {
      ctx.data.add('products', old.product, 'stock', old.quantity);
    }
    if (ctx.action === 'delete') return;

    const product = record.product ? await ctx.data.get('products', record.product) : null;
    if (!product) ctx.reject('The product was not found.', 'product');
    if (!Number.isInteger(record.quantity) || record.quantity < 1) ctx.reject('The quantity must be a whole number of 1 or more.', 'quantity');

    // Take from stock. When it would go below 0, the order is not saved either
    ctx.data.add('products', record.product, 'stock', -record.quantity, { min: 0, message: 'Not enough in stock.' });

    // The price is that of the time of the order: an update that keeps the product keeps the price
    const keepsPrice = old && old.product === record.product && Number.isFinite(old.price);
    record.price = keepsPrice ? old.price : product.price;
    record.total = record.price * record.quantity;
    return record;
  }
};
```

**The stock stays right even when two people order at the same time.** `ctx.data.add` changes nothing at once. When Bracify saves the order, it checks the stock, takes from it and saves the order as one operation that cannot be split.

- When two people order the last one at the same time, one order is saved and the other person sees "Not enough in stock."
- When the order cannot be saved, the stock does not change either.
- So that pressing the button twice does not make two orders, a [confirmation page](./data-api.md#confirmation-page) is recommended.

Reading the stock with `ctx.data.get` and saving a value you subtracted yourself goes wrong when orders arrive together. Always use `ctx.data.add` to change a number.

## Write hooks

Write `beforeWrite`, `afterWrite` or both. Either can be `async`.

### Order of the steps

1. Access rules (administrator, members, own records), spam protection and the check of the input ([Data API](./data-api.md)). A send refused here does not call the hook.
2. **`beforeWrite(record, ctx)`**
3. Saving, together with the changes of `ctx.data.add`. If any of them cannot be made, none is.
4. The answer to the sender.
5. **`afterWrite(record, ctx)`**, after the answer and apart from notification mail ([inbox and notifications](./notify.md)).

With a [confirmation page](./data-api.md#confirmation-page), the hook is not called when the input page is sent, but when the confirmation page is. Values that the hook calculates are therefore not shown on the confirmation page. When it is sent again while the first send is being saved, the second one waits and gets the same result (the hook and the save happen once).

| Write | Hook |
|---|---|
| Create, update and delete by forms or JSON on the site (Data API) | Called |
| Create, edit and delete in "Data" in Studio, imports, restoring a backup | **Not called.** The screen says that totals, stock and the like will not change. Studio never runs the code of a project inside itself |
| Reading data files (`_sys/data/*.json`) | Not called |
| Changes by `ctx.data.add` | The hook of the data that is changed is not called, so hooks never call each other in a loop |

Registering and logging in as a member do not call hooks either.

### `record` and the return value

- `record` is a copy of the record about to be saved. For an update it is the whole record after the update, with the fields that were not sent. For a delete it is the record that goes away.
- What you return is saved. When nothing is returned (`undefined`), what you wrote into `record` is saved. The return value of a delete is not used.
- Return an object with values that JSON can hold, up to 1 MB. `null`, a string, an array and so on, and an object with `NaN` or `Infinity` in it, count as a failure.
- **The input is not checked again after the hook.** The values a hook sets are its author's responsibility.
- Visitors can send fields that are not in your form (except for data that records its creator). Always overwrite fields that you calculate, such as `total` above.

A hook cannot change these. A different value that it returns is ignored.

| Field | In `record` |
|---|---|
| `id` | When it is made automatically, it is not there yet in `beforeWrite` (it is in `afterWrite`) |
| Fields that start with `_` (`_created_at`, `_updated_at`, `_mine`, ...) | In `beforeWrite`, the values of the stored record; absent for a create |
| `_created_by` (the creator) | Left out |
| `received_at` (when data that notifies was received) | Not there yet in `beforeWrite` of a create |
| Password fields (`type="password"` in a form) | Left out. The value that was sent or stored is saved as it is |
| File fields | The stored value. In `beforeWrite`, a newly sent file is only its file name |

### `ctx`

| Name | Content |
|---|---|
| `ctx.action` | `'create'`, `'update'` or `'delete'` |
| `ctx.before` | The record before the change (without the fields left out above); `null` for a create |
| `ctx.user` | Who is logged in: `{ role: 'admin' }` for the administrator, `{ role: 'user', id, name, email }` for a member, otherwise `null` |
| `ctx.reject(message, field)` | Refuses (`beforeWrite` only). See [refusing](#refusing) |
| `ctx.data.get(name, id)` | Reads the one record with that `id`, or `null` |
| `ctx.data.find(name, query)` | Reads the matching records as an array. See [reading data](#reading-data) |
| `ctx.data.add(name, id, field, amount, { min, message })` | Adds to a number (`beforeWrite` only). See [changing a number](#changing-a-number) |

Use `await` with `get` and `find`. `add` and `reject` do not need it.

### Refusing

`ctx.reject('Not enough in stock.')` ends `beforeWrite` there, and nothing is saved (not even when `try`/`catch` catches it). The text appears like an input error ([showing input errors](./data-api.md#showing-input-errors-back-to-the-form-with-the-input-kept)).

- A form goes back to its page with `?error=`, the text is in `{_sys.query.error}`, and the input is kept.
- With a field name as the second argument, the text is also in `{_sys.errors.<field>}`.
- A JSON client gets `400` and `{ "error": "...", "errors": { "quantity": "..." } }`.
- A send from a confirmation page goes back to that page, with the text in `{_sys.query.error}` only. On forms for anyone or for members, sending it again after a refusal counts as a send ([spam protection](./auth.md#protecting-forms-anyone-can-send-spam-protection)).
- The text is up to 200 characters and is treated as plain text, not HTML. The sender sees it, so keep internal information out of it.

### Changing a number

`ctx.data.add('products', 'apple', 'stock', -2, { min: 0, message: 'Not enough in stock.' })`

- Adds `amount` (negative to subtract) to the value as it is at the moment of saving. You can call it many times; the amounts are added in that order.
- When the result is below `min`, or there is no such record, nothing at all is saved and `message` is shown. Without `message`, it is the fixed text "Could not save. ...".
- It changes only a field of one record that holds a number. A value that is not a number (also text such as `"10"`), a missing field, or a field that hooks cannot change counts as a failure.
- `amount` and `min` must be finite numbers, and the record being saved or deleted cannot be changed this way (write into `record` instead). Both count as a failure, and nothing is saved even when `try`/`catch` catches it.
- The `_updated_at` of the changed record changes too.
- It works even when the sender may not write that data.

### When saving is refused

- **The record changed between reading and saving**: nothing is saved, and the message is "Somebody else changed this first. Open the page again and send it once more." (`409` for JSON). A calculation based on the earlier values is never used on newer ones.
- **The `id` of a create already exists**: this is checked again inside the saving operation. If it exists, no number changes either, and the answer is the usual error for a duplicate (`409` for JSON).
- **An update of an `id` that does not exist**: for data with a hook it is refused (`404`) and makes no record.
- **Delete by `id` only.** For data with a hook, a delete without an `id`, or with any other condition, is refused (`400`), however many records it matches. When there is no record with that `id`, it ends without calling the hook.
- The hook is called even for an update that changes nothing. If the content is still the same afterwards and there is no `ctx.data.add`, nothing is saved and `afterWrite` is not called.

### `afterWrite`

`record` is the record that was saved (or deleted). The return value is not used. Saving is over, so it can neither refuse nor use `ctx.data.add`. A failure is not shown to the sender; it is only logged. Work in progress is lost when the server stops.

```js
// _sys/hooks/articles.cjs: tell another service about a new article
module.exports = {
  async afterWrite(record, ctx) {
    if (ctx.action !== 'create') return;
    await fetch('https://example.com/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: record.title }),
      signal: AbortSignal.timeout(4000)
    });
  }
};
```

## Custom data sources

`_sys/sources/<name>.cjs` is read as `_sys/data/<name>.json`. The HTML is the same as for ordinary data.

```html
<!-- product.html?id=apple -->
<link data-t-source="rating" href="_sys/data/rating.json?product={?id}">

<p>Rating {rating.average} ({rating.count} reviews)</p>
```

```js
// _sys/sources/rating.cjs: the average of the reviews
module.exports = async (ctx) => {
  if (!ctx.query.product) return { count: 0, average: 0 };
  const reviews = await ctx.data.find('reviews', { product: ctx.query.product });
  const sum = reviews.reduce((n, r) => n + Number(r.stars || 0), 0);
  return { count: reviews.length, average: reviews.length ? Math.round(sum / reviews.length * 10) / 10 : 0 };
};
```

`ctx` has only `ctx.query`, `ctx.user`, `ctx.data.get` and `ctx.data.find` (`user` and `data` are the same as for hooks).

- **`ctx.query`**: what follows `?` in the `href`. All values are text, and some can be chosen by visitors (`{?id}` and the like). Names that start with `_` and values that were not resolved (`{?}` and the like) are left out.
- **Return value**: an array is a list, an object is one record, and `null` means that there is no data (an empty list; 404 with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required)). Anything else counts as a failure. Only values that JSON can hold (`NaN` and `Infinity` fail), up to 1 MB.
- **Conditions**: Bracify applies `_limit`, `_offset`, `_sort`, `_order`, `_fields`, `_q` and `_q_in` to a returned array as it does to ordinary data (also the cap of `_limit` and `{name._total}`). It does not apply other conditions: look at `ctx.query` and filter yourself.
- **Results are not kept**: the source is called every time a page is shown. Keep the result of slow work yourself. How many times it is called for one page is not fixed, so do not write or send anything in it.
- **Read only**: a form that sends to data of the same name is refused.
- **When there is data of the same name**, the source is always used. Pages cannot see that data (`ctx.data` can read it). Pages never fall back to the data, not even while the code is not allowed.
- **It cannot be opened from outside**: `/_sys/data/<name>.json` in a browser is a 403. But **every value a page loads is in the page source, also fields that are not shown.** SPA navigation uses the same values from the server.

### Return only what may be seen

**[Rules for what can be seen](./members.md#rules-for-what-can-be-seen-data-t-read) (`data-t-read`) and filtering by creator do not apply to what a source returns.** `ctx.data` reads data without limits (except password fields and the creator). Who gets what is the responsibility of the author of the code. [Page protection](./auth.md) (`bracify-access`) protects only that page, not other pages that use the same source. When the result depends on the person, always look at `ctx.user`.

```js
// _sys/sources/my-summary.cjs: the total of the logged-in member's own orders
// (when the form of orders has data-t-read="owner", so that the creator is recorded)
module.exports = async (ctx) => {
  if (!ctx.user || ctx.user.role !== 'user') return null;
  const orders = await ctx.data.find('orders', { _mine: 'true' });
  return { count: orders.length, total: orders.reduce((n, o) => n + Number(o.total || 0), 0) };
};
```

With `data-t-read` on the `<link>` that reads a source, whether `owner` or `admin`, everyone but the administrator gets an empty list.

### Reading an external API

```js
// _sys/sources/weather.cjs: kept for 10 minutes
let cache = { at: 0, value: null };
module.exports = async () => {
  if (Date.now() - cache.at < 10 * 60 * 1000) return cache.value;
  const res = await fetch('https://api.example.com/weather?city=tokyo', { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error('weather API: ' + res.status);
  const { summary, temperature } = await res.json();
  cache = { at: Date.now(), value: { summary, temperature } };
  return cache.value;
};
```

- Pick the fields you use instead of returning everything you received.
- When you put a value from a visitor (`ctx.query`) into a URL, pass it through `encodeURIComponent`, and never let it change the site you connect to.
- An API key written in a file leaks through Git or a folder you hand over. On a server you start yourself, read it from `process.env`.
- Do not keep values that differ from person to person.

## Reading data

For both hooks and sources.

- Write [conditions](./data-api.md#filtering-data) as in `ctx.data.find('orders', { status: 'paid', 'total:gte': 1000, _sort: '_created_at', _order: 'desc', _limit: 20 })`. It always returns an array; without conditions, all records.
- **An empty condition is an error**: a value that is `undefined`, `null` or empty text, or that has both `{` and `}`, throws. Otherwise the condition would be ignored and everything returned.
- `*` is an ordinary character (unlike the [wildcard](./data-api.md#wildcard-) of `data-t-source`). The value of a condition is text, a finite number or a boolean, and the `id` of `get` and `add` is text or a finite number. Anything else throws.
- Password fields and the creator (`_created_by`) are left out and cannot be used as conditions. For data that records its creator, `_mine` says whether the logged-in member made the record, and `{ _mine: 'true' }` filters by it.
- Changing a value you read does not save it.
- `ctx` works only until the hook or source ends. After that, and after a timeout, it throws.

## Rules for the files

- Only `.cjs` and `.json` files **directly** in `_sys/hooks` and `_sys/sources` are used. Folders in them and symbolic links are not (nothing runs when `_sys`, `hooks` or `sources` is a link). At most 200 files and 1 MB in total.
- The file name is that of the entity, **including upper and lower case**: letters, digits, `-` and `_`. Avoid names that Windows cannot use, such as `con`, `nul` and `aux`.
- Files that start with `_` (`_sys/hooks/_tax.cjs`) are neither hooks nor sources. Use them for shared parts.
- `require` takes only what Node.js itself has (`node:crypto` and the like) and files in these two folders, with the extension (`require('./_tax.cjs')`, `require('../hooks/_tax.cjs')`). npm packages (`node_modules`), `import` and TypeScript cannot be used.
- **A name that does not fit is refused, not skipped.** When something has the same name up to its first "." (ignoring case), such as `orders.js`, `Orders.cjs` or a folder `orders`, and there is no `orders.cjs`, a hook was probably intended: saving `orders` is refused (in `sources`, reading it fails). Files that start with "." do not count.
- When `_sys/hooks` or `_sys/sources` cannot be read, nobody knows which data has code: saving any data is refused, and when it is `sources`, reading any data fails too.
- When the forms of the project cannot be read, so that the checks and the password fields are not known, saving data that has a hook is refused, and `get`, `find` and `add` of `ctx.data` and reading a data source fail.
- Hooks work only for data in Bracify's own database (`_sys/data.db`). Saving data that has a hook but is stored in an [external database](./database.md) is refused, because it cannot be one operation. The same goes for `ctx.data.add`. `get` and `find` can read it.
- These files cannot be read from outside, and forms, uploads and imports can neither make nor change them. They are not in a static export.

## Allowing code

**Code that you allow can do on this computer whatever you can**: read or delete files outside the site, and send things over the internet. Allow only code that you understand or that comes from somebody you trust.

### Allowing it in Studio

1. When you open a project that has code, the project screen says "This project contains code". Nothing is shown for other projects.
2. "Review code" shows the names and the content of all the files. Long lines are wrapped, and long runs of spaces or empty lines are marked.
3. Press "Allow". It cannot be pressed for about a second after the screen appears, so that a click meant for something else does not hit it. A running preview is started again.

- **Without allowing it** you can still edit and preview the project and edit its data. In the preview, saving data that has a hook is refused and sources are empty, both with the reason. Nothing is ever saved by skipping a hook.
- **What runs is the very content that was shown and hashed**, also for files that are `require`d later. The limits of `require` prevent mistakes; they are not a security boundary. Allowed code can read anything in other ways.
- **Any change, even one character, needs a new "Allow".** So does adding or deleting a file. When something changes during a preview, the code stops from the next send or page. This is the same when you edit it yourself: check what the screen shows and press "Allow" again. If something changed between opening the screen and pressing the button, it is not allowed, and the new content is shown.
- **Taking it back**: press "Revoke" on the same screen. A running preview is started again. A published site does not change.
- **Where it is stored**: in Studio's own data on this computer ([settings](./settings.md#advanced-settings)), never in the project folder, so it does not travel with the project. It is deleted when you remove the project from the list or change its folder.

### Publishing from Studio

- A project with code can be published only while the code is allowed. Otherwise publishing stops before it connects to the server.
- On the server it runs **only while the content is the same as what you allowed**. This is checked once, when the site starts. After the files are changed on the server, the earlier content keeps running until the site starts again; from then on the code does not run.
- After a change, allow it again and publish again. The site starts again with the new content.

### Starting the server yourself

Code runs only with `--allow-code`. Without it, it does not run in production or development mode (`--dev`), and saving data that has a hook is refused.

```
node engine/start.cjs <project-path> [port] --allow-code
```

- No screen shows the content, and changes do not stop it. Use it only for your own code or projects you trust. Together with `--dev`, you can try changes without allowing each one.
- `--allow-code=<mark>` runs the code only while its content has that mark (a hash). Studio uses it for previews and publishing. The server does not start when the mark is malformed.
- There is no environment variable and no file in the project that does the same, so a project can never allow itself.

### When a change is used

| How it runs | When |
|---|---|
| Preview in Studio | After you allow it again |
| `--dev --allow-code` | From the next send or page |
| `--allow-code` (production mode) | When the server is started again, also after adding or deleting a file |
| A site published from Studio | When you publish again |

Variables outside the functions (`cache` above) start over when the server is started again or the content changes.

### What cannot be prevented

- Allowed code is not isolated. The review does not show whether the code itself reads and runs other files.
- An endless loop (`while (true) {}`) or heavy calculation stops the whole site while it runs. The time limit cannot end it.
- `process.exit()` ends the server.
- After a timeout, the work itself may go on, and requests that were already sent cannot be taken back.
- A data source runs every time a page is shown, without a limit on how often. Heavy work slows the site down when many pages are opened.

## When it fails

A mistake in the code, an exception, a wrong return value and a timeout are all failures. **The time limit is 5 seconds for each call of a hook or a source** (it cannot be changed).

| What failed | Result |
|---|---|
| `beforeWrite` (also when the file cannot be loaded) | Nothing is saved. The sender sees only "Could not save. Please try again later." (`500` for JSON) |
| `afterWrite` | What was saved stays. The sender sees nothing |
| A data source | An empty list; 500 with [`data-t-required`](./attributes.md#answering-404-when-there-is-no-data-data-t-required) |

Nothing is saved when `beforeWrite` goes on after a timeout. The server keeps running after a failure.

**To find the reason**:

- The log of the server ("Help" → "Show log" in Studio) has the file name and the reason. Bracify does not add the values that were sent, but the text of an exception is written as it is: keep sent values and keys out of it.
- In development mode, the reason is also shown after the message of a refused save, and at the bottom of the page for a source. A published site never shows it.
- "[Check](./studio.md#check)" in Studio finds syntax errors, files whose name is never used, code that is not allowed, and data with the same name as a source. It does not run the code, so it cannot find mistakes that appear only when it runs.

## Where it does not run

To avoid silently different results:

| Use | Saving data that has a hook | Data sources |
|---|---|---|
| [Static export](./deployment.md#exporting-a-static-site-from-studio), [CLI build](./deployment.md#cli-build) | No form saves on a static site | Pages that use one are not written out; their names and the reason are shown. If `mock-data.json` has the same name, that is used and the page is written out |
| [Local mode](./local-mode.md) | Nothing is saved; the send is refused | An empty list, with a notice on the screen |

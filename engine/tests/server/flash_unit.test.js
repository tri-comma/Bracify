import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #120: the one-time store of a refused form send (docs/ja/data-api.md 「入力内容を残す」: memory only, once, 5 minutes,
// at most 1000 entries of 64KB). Unit tests of engine/server/flash.cjs (internal design: brief120.md):
//   createFlashStore({ now, max = 1000, ttlMs = 300000, maxBytes = 65536 })
//   put(entry) -> id (16 random bytes, base64url);  take(id) -> the entry once, else null (expired = null)
//   entry: { path, entity, kind, values, errors }; when JSON of the values exceeds maxBytes, values is null and the rest stays.

const require = createRequire(import.meta.url);
const { createFlashStore } = require('../../server/flash.cjs');

const entry = (over = {}) => ({ path: '/ja.html', entity: 'books', kind: 'POST', values: { title: 'Atlas', author: '山田' }, errors: { title: 'too long' }, ...over });
const clock = (start = 1_700_000_000_000) => { const c = { t: start, now: () => c.t, advance: (ms) => { c.t += ms; } }; return c; };

test('put returns a random, long, url-safe id; take returns the entry once and then null', () => {
    const store = createFlashStore({ now: clock().now });
    const e = entry();
    const id = store.put(e);
    assert.strictEqual(typeof id, 'string');
    assert.match(id, /^[A-Za-z0-9_-]{22,}$/, 'base64url of 16 random bytes is at least 22 characters');
    assert.deepStrictEqual(store.take(id), e);
    assert.strictEqual(store.take(id), null, 'second take is empty');
});

test('take of an unknown or malformed id is null (never throws)', () => {
    const store = createFlashStore({ now: clock().now });
    store.put(entry());
    for (const id of ['nope', '', undefined, null, 123, {}, '__proto__', 'constructor', 'toString', 'a'.repeat(5000)]) {
        assert.strictEqual(store.take(id), null, String(id));
    }
});

test('ids are random: 300 puts give 300 different ids, none predictable from the previous one', () => {
    const store = createFlashStore({ now: clock().now });
    const ids = Array.from({ length: 300 }, () => store.put(entry()));
    assert.strictEqual(new Set(ids).size, 300);
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{22,}$/);
    // Not a counter / timestamp: no two neighbours share a long prefix
    for (let i = 1; i < ids.length; i++) assert.notStrictEqual(ids[i].slice(0, 8), ids[i - 1].slice(0, 8), `ids ${i - 1} and ${i} share a prefix`);
});

test('an entry expires after 5 minutes (injected clock): alive just before, gone after', () => {
    const c = clock();
    const store = createFlashStore({ now: c.now });
    const early = store.put(entry({ path: '/early' }));
    const late = store.put(entry({ path: '/late' }));
    c.advance(299_000);
    assert.strictEqual(store.take(early).path, '/early', 'taken at 4 min 59 s');
    c.advance(2_000);
    assert.strictEqual(store.take(late), null, 'expired at 5 min 1 s');
});

test('ttlMs is configurable and counted from put', () => {
    const c = clock();
    const store = createFlashStore({ now: c.now, ttlMs: 1000 });
    const id = store.put(entry());
    c.advance(900);
    const id2 = store.put(entry({ path: '/second' }));
    c.advance(200);
    assert.strictEqual(store.take(id), null);
    assert.strictEqual(store.take(id2).path, '/second');
});

test('an expired entry does not take up room: a full store of expired entries accepts new ones without evicting live ones', () => {
    const c = clock();
    const store = createFlashStore({ now: c.now, max: 3 });
    for (let i = 0; i < 3; i++) store.put(entry({ path: '/old' + i }));
    c.advance(301_000);
    const a = store.put(entry({ path: '/a' }));
    const b = store.put(entry({ path: '/b' }));
    const d = store.put(entry({ path: '/d' }));
    assert.strictEqual(store.take(a).path, '/a');
    assert.strictEqual(store.take(b).path, '/b');
    assert.strictEqual(store.take(d).path, '/d');
});

test('when full, the oldest entry is evicted (max 3)', () => {
    const store = createFlashStore({ now: clock().now, max: 3 });
    const ids = ['/1', '/2', '/3', '/4'].map(p => store.put(entry({ path: p })));
    assert.strictEqual(store.take(ids[0]), null, 'the oldest is gone');
    assert.strictEqual(store.take(ids[1]).path, '/2');
    assert.strictEqual(store.take(ids[2]).path, '/3');
    assert.strictEqual(store.take(ids[3]).path, '/4');
});

test('taking an entry frees a place: the next put evicts the oldest remaining one, not a newer one', () => {
    const store = createFlashStore({ now: clock().now, max: 3 });
    const [a, b, c] = ['/a', '/b', '/c'].map(p => store.put(entry({ path: p })));
    assert.strictEqual(store.take(b).path, '/b');
    const d = store.put(entry({ path: '/d' })); // 3 entries again, nothing evicted
    assert.strictEqual(store.take(a).path, '/a', 'a was not evicted by d');
    const e = store.put(entry({ path: '/e' })); // a taken -> c, d, e
    const f = store.put(entry({ path: '/f' })); // full: evicts c
    assert.strictEqual(store.take(c), null, 'c (the oldest) was evicted');
    assert.strictEqual(store.take(d).path, '/d');
    assert.strictEqual(store.take(e).path, '/e');
    assert.strictEqual(store.take(f).path, '/f');
});

test('default maximum is 1000 entries: the 1001st put evicts the first one only', () => {
    const store = createFlashStore({ now: clock().now });
    const ids = [];
    for (let i = 0; i < 1001; i++) ids.push(store.put(entry({ path: '/p' + i })));
    assert.strictEqual(store.take(ids[0]), null, 'first evicted');
    assert.strictEqual(store.take(ids[1]).path, '/p1', 'second kept');
    assert.strictEqual(store.take(ids[500]).path, '/p500');
    assert.strictEqual(store.take(ids[1000]).path, '/p1000', 'last kept');
});

test('maxBytes: over the limit the values become null, the errors and the rest stay', () => {
    const store = createFlashStore({ now: clock().now, maxBytes: 200 });
    const big = store.put(entry({ values: { title: 'x'.repeat(500) }, errors: { title: 'Title is too long.' } }));
    const got = store.take(big);
    assert.strictEqual(got.values, null);
    assert.deepStrictEqual(got.errors, { title: 'Title is too long.' });
    assert.strictEqual(got.path, '/ja.html');
    assert.strictEqual(got.entity, 'books');
    assert.strictEqual(got.kind, 'POST');
    const small = store.take(store.put(entry({ values: { a: '1' }, errors: {} })));
    assert.deepStrictEqual(small.values, { a: '1' }, 'under the limit the values are kept');
});

test('maxBytes default is 64KB: 70000 bytes of values are dropped, 60000 are kept', () => {
    const store = createFlashStore({ now: clock().now });
    assert.strictEqual(store.take(store.put(entry({ values: { v: 'x'.repeat(70000) } }))).values, null);
    assert.deepStrictEqual(store.take(store.put(entry({ values: { v: 'x'.repeat(60000) } }))).values, { v: 'x'.repeat(60000) });
});

test('maxBytes counts bytes, not characters (Japanese text takes 3 bytes per character)', () => {
    const store = createFlashStore({ now: clock().now });
    // 30000 characters = 90000 bytes in UTF-8
    assert.strictEqual(store.take(store.put(entry({ values: { v: 'あ'.repeat(30000) } }))).values, null);
    assert.deepStrictEqual(store.take(store.put(entry({ values: { v: 'あ'.repeat(10000) } }))).values, { v: 'あ'.repeat(10000) });
});

test('without an injected clock the store uses real time (a fresh entry can be taken)', () => {
    const store = createFlashStore();
    assert.strictEqual(store.take(store.put(entry({ path: '/real' }))).path, '/real');
});

test('two stores are independent', () => {
    const a = createFlashStore({ now: clock().now });
    const b = createFlashStore({ now: clock().now });
    const id = a.put(entry());
    assert.strictEqual(b.take(id), null);
    assert.ok(a.take(id));
});

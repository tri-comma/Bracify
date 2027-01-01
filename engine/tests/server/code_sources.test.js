import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Custom data sources (#109) on a server. Spec: docs/ja/hooks.md ("カスタムデータソース", "失敗したとき")
const require = createRequire(import.meta.url);
const { withSite, page, stateOf, source, dom, write } = require('../helpers/private.cjs');
const members = require('../helpers/members.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { csr } = require('../core/helpers.cjs');
test.after(removeTempDirs);

const ITEMS = '[{ id: "a", n: 2, name: "x" }, { id: "b", n: 10, name: "Foo" }, { id: "c", n: 1, name: "y" }]';
const site = (code, query = 's', attrs = '', more = {}) => ({
    'index.html': page('<i data-t-list="s">[{s.id}]</i><b>{s._total}</b>', source('s', query, attrs)), '_sys/sources/s.cjs': code, ...more
});
const text = (html) => { const { body } = dom(html); for (const el of body.querySelectorAll('script')) el.remove(); return body.textContent; };
const ON = { dev: true, allowCode: true };

test('a list, one object and null; the same name as some data; the query', async () => {
    await withSite(site('module.exports = (ctx) => [{ id: "S", query: ctx.query, keys: Object.keys(ctx), data: Object.keys(ctx.data) }];', 's?a=1&b={?b}&c={?c}&_limit=5&d=&a=2', '', { '_sys/data/s.json': [{ id: 'DATA' }] }), ON, async ({ ask }) => {
        const { body } = await ask('/?b=%7Bx%7D%26_sort%3D1');
        assert.deepStrictEqual(stateOf(body).data.s, [{ id: 'S', query: { a: '2', b: '{x}&_sort=1', d: '' }, keys: ['query', 'user', 'data'], data: ['get', 'find'] }]);
    });
    await withSite(site('module.exports = () => null;', 's', ' data-t-required', { '404.html': page('MISSING') }), ON, async ({ ask }) => {
        const r = await ask('/');
        assert.deepStrictEqual([r.status, text(r.body)], [404, 'MISSING']);
    });
    await withSite(site('module.exports = async () => ({ id: "one" });', 's', ' data-t-required'), ON, async ({ ask }) => {
        const r = await ask('/');
        assert.deepStrictEqual([r.status, stateOf(r.body).data.s], [200, { id: 'one' }]);
    });
});

test('the conditions with "_" are applied to the list, others are not, and maxLimit holds', async () => {
    const cases = [['s?_sort=n&_limit=2', '[c][a]3'], ['s?_sort=n&_order=desc&_offset=1', '[a][c]3'], ['s?_q=foo&_q_in=name', '[b]1'], ['s?name=x', '[a][b][c]3'], ['s?_limit=0', '3'], ['s?_limit={?l}', '[a][b][c]3'], ['s?_limit=99', '[a][b]3'], ['s?_limit=-1', '[a][b]3'], ['s?_limit=1', '[a]1']];
    for (const [query, shown] of cases) await withSite(site(`module.exports = () => ${ITEMS};`, query, '', { '_sys/settings.json': { version: 1, maxLimit: 2 } }), ON, async ({ ask }) => {
        const html = (await ask('/')).body;
        if (query === 's?_limit=1') assert.strictEqual(stateOf(html).data.s.id, 'a');
        else assert.strictEqual(text(html), shown, query);
    });
    await withSite(site(`module.exports = () => ${ITEMS};`, 's?_fields=n'), ON, async ({ ask }) => assert.deepStrictEqual(stateOf((await ask('/')).body).data.s[0], { id: 'a', n: 2 }));
});

test('failures: an empty list, 500 with data-t-required, and the reason only in the log and in dev mode', async () => {
    const bad = ['throw new Error("SECRET {s.id}");', 'return 5;', 'return "a";', 'return undefined;', 'return [NaN];', 'return [() => 1];', 'return "x".repeat(5);', 'return { a: "x".repeat(1100000) };', 'return new Promise(() => {});', 'return ctx.data.find("x", { a: undefined });'];
    for (const dev of [true, false]) for (const code of bad) {
        const files = { ...site(`module.exports = (ctx) => { ${code} };`, 's', '', { '_sys/data/s.json': [{ id: 'DATA' }] }), 'need.html': page('', source('s', 's', ' data-t-required')) };
        await withSite(files, { dev, allowCode: true, codeTimeoutMs: 50 }, async ({ ask, logs }) => {
            const { body, status } = await ask('/');
            assert.deepStrictEqual([status, stateOf(body).data.s, body.includes('data-bracify-code-note')], [200, [], dev], code);
            assert.ok(!body.includes('"DATA"') && (dev || !body.includes('SECRET')));
            if (dev && code.includes('SECRET')) assert.ok(text(body).includes('SECRET ｛s.id｝'));
            assert.strictEqual((await ask('/need.html')).status, 500);
            assert.ok(logs.some(l => l.startsWith('[Code] _sys/sources/s.cjs: the data source failed: ')));
        });
    }
});

test('a name that does not fit is a failure, not the data', () => withSite({ ...site('', 's', '', { '_sys/data/s.json': [{ id: 'DATA' }] }), '_sys/sources/s.js': '' }, ON, async ({ dir, ask }) => {
    require('fs').unlinkSync(dir + '/_sys/sources/s.cjs');
    const { body } = await ask('/');
    assert.ok(stateOf(body).data.s.length === 0 && text(body).includes('_sys/sources/s.cjs'));
}));

test('nothing can be saved to a source', () => withSite(site('module.exports = () => [];'), ON, async ({ json, db }) => {
    for (const [method, query] of [['POST', ''], ['PUT', ''], ['DELETE', '?id=1']]) {
        const r = await json(method, '/_sys/data/s.json' + query, { id: '1' });
        assert.deepStrictEqual([r.status, r.body.includes('custom data source')], [400, true]);
    }
    assert.deepStrictEqual(await db.find('s', {}), []);
}));

test('the value depends on who asks: visitor, member and administrator; data-t-read is for the administrator', () => members.withSite({
    allowCode: true, files: {
        'who.html': members.page('[{s.who}]', { head: '<link data-t-source="s" href="_sys/data/s.json">' }), 'read.html': members.page('<i data-t-list="r">[{r.v}]</i>', { head: '<link data-t-source="r" href="_sys/data/r.json" data-t-read="owner">' }),
        '_sys/sources/s.cjs': 'module.exports = ({ user }) => ({ who: user ? Object.entries(user).filter(([k]) => k !== "id").join(";") : "nobody" });', '_sys/sources/r.cjs': 'module.exports = () => [{ v: "R" }];'
    }
}, async ({ browser }) => {
    const [visitor, member, admin] = [browser(), browser(), browser()];
    await member.register();
    await admin.admin();
    const at = async (b, url) => { const r = await b.go(url); return [text(r.text), r.headers.get('cache-control')]; };
    assert.deepStrictEqual([await at(visitor, '/who.html'), await at(member, '/who.html'), await at(admin, '/who.html')],
        [['[nobody]', null], ['[role,user;name,Taro;email,taro@example.com]', 'private, no-store'], ['[role,admin]', 'private, no-store']]);
    assert.deepStrictEqual([(await at(visitor, '/read.html'))[0], (await at(member, '/read.html'))[0], (await at(admin, '/read.html'))[0]], ['', '', '[R]']);
}));

test('the value of the server stays in the browser, and a page of the SPA gets that of the server too', () => withSite({
    ...site('let n = 0; module.exports = (ctx) => [{ id: "v" + ctx.query.q }];', 's?q={?q}'), '_sys/data/s.json': [{ id: 'DATA' }]
}, ON, async ({ ask, base }) => {
    const { body } = await ask('/?q=1');
    const c = await csr(body, { url: base + '/?q=1' });
    try { assert.strictEqual(c.document.querySelector('i').textContent, '[v1]'); } finally { c.cleanup(); }
    // (a move of the SPA takes the page state of the page that it fetches)
    assert.deepStrictEqual(stateOf((await ask('/?q=2')).body).data.s, [{ id: 'v2' }]);
}));

test('dev mode: a changed source is used for the next page, without a restart', () => withSite(site('module.exports = () => [{ id: 1 }];'), ON, async ({ dir, ask }) => {
    assert.ok(text((await ask('/')).body).startsWith('[1]'));
    write(dir, { '_sys/sources/s.cjs': 'module.exports = () => [{ id: 2 }];' });
    assert.ok(text((await ask('/')).body).startsWith('[2]'));
}));

import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// The examples of docs/<lang>/hooks.md, run exactly as they are written there (#109)
const require = createRequire(import.meta.url);
const { withSite, write, dom, stateOf } = require('../helpers/private.cjs');
const members = require('../helpers/members.cjs');
const { removeTempDirs } = require('../helpers/studio.cjs');
const { docsFiles, until } = require('../helpers/code.cjs');
const { scan, checkSyntax } = require('../../server/project-code.cjs');

const ORDERS = '/_sys/data/orders.json';

test.after(removeTempDirs);

for (const lang of ['ja', 'en']) {
    const files = docsFiles(lang), SHORT = /message: '([^']+)'/.exec(files['_sys/hooks/orders.cjs'])[1];

    test(`${lang}: every program of the docs is written correctly`, () => {
        assert.deepStrictEqual(Object.keys(files).sort(), ['_sys/data/products.json', '_sys/hooks/articles.cjs', '_sys/hooks/orders.cjs', '_sys/sources/my-summary.cjs', '_sys/sources/rating.cjs', '_sys/sources/weather.cjs', 'order.html', 'product.html']);
        for (const [name, text] of Object.entries(files)) if (name.endsWith('.cjs')) assert.strictEqual(checkSyntax({ path: name.slice(5), text }), null, name);
    });

    test(`${lang}: orders compute the total and keep the stock`, () => withSite(files, { dev: true, admin: true, allowCode: true }, async ({ submit, json: send, login, record, db, ask, post: sendForm }) => {
        const admin = await login(), json = (...args) => send(...args, admin), post = (url, fields) => sendForm(url, fields, admin);
        const r = await submit('/order.html', { product: 'apple', quantity: '3' });
        assert.strictEqual(r.headers.get('location'), '/order.html');
        const [order] = await db.find('orders', {});
        assert.deepStrictEqual([order.price, order.total, order.quantity, (await record('products', 'apple')).stock], [150, 450, 3, 7]);

        // What the visitor sends for the total does not count
        await json('POST', ORDERS, { id: 'x', product: 'orange', quantity: 1, total: 1, price: 1 });
        assert.deepStrictEqual([(await record('orders', 'x')).total, (await record('products', 'orange')).stock], [80, 2]);

        // A change gives the old number back and takes the new one; the price stays as it was ordered
        await db.save('products', 'apple', { ...(await record('products', 'apple')), price: 999 });
        await json('PUT', ORDERS, { id: order.id, quantity: 5 });
        assert.deepStrictEqual([(await record('orders', order.id)).total, (await record('products', 'apple')).stock], [750, 5]);
        await json('PUT', ORDERS, { id: order.id, product: 'orange', quantity: 2 });
        assert.deepStrictEqual([(await record('orders', order.id)).total, (await record('products', 'apple')).stock, (await record('products', 'orange')).stock], [160, 10, 0]);

        // Not enough: nothing is saved, and the page says why
        const short = await submit('/order.html', { product: 'orange', quantity: '1' });
        assert.strictEqual(new URL(short.headers.get('location'), 'http://x').searchParams.get('error'), SHORT);
        const shown = await ask(short.headers.get('location'), { headers: { Cookie: short.cookies } });
        assert.ok(dom(shown.body).body.textContent.includes(SHORT));
        assert.strictEqual(dom(shown.body).querySelector('#quantity').getAttribute('value'), '1');
        assert.strictEqual((await db.find('orders', {})).length, 2);

        // Deleting gives it back
        await post(`${ORDERS}?_method=DELETE&id=${order.id}`, {});
        assert.deepStrictEqual([await record('orders', order.id), (await record('products', 'orange')).stock], [undefined, 2]);

        const wrong = await json('POST', ORDERS, { product: 'none', quantity: 1 });
        assert.strictEqual(wrong.status, 400);
        assert.deepStrictEqual(Object.keys(JSON.parse(wrong.body).errors), ['product']);
    }));

    test(`${lang}: of many orders at the same time, only as many as there is stock are saved`, () => withSite(files, { dev: true, admin: true, allowCode: true }, async ({ json: send, login, record, db }) => {
        const admin = await login(), json = (...args) => send(...args, admin);
        const answers = await Promise.all(Array.from({ length: 12 }, () => json('POST', ORDERS, { product: 'orange', quantity: 1 })));
        assert.strictEqual(answers.filter(a => a.status === 302).length, 3);
        assert.ok(answers.filter(a => a.status !== 302).every(a => a.status === 400 && JSON.parse(a.body).error === SHORT));
        assert.deepStrictEqual([(await db.find('orders', {})).length, (await record('products', 'orange')).stock], [3, 0]);
    }));

    test(`${lang}: the average of the reviews`, () => withSite({
        ...files, 'product.html': `<!DOCTYPE html><html><head></head><body>${files['product.html']}</body></html>`,
        '_sys/data/reviews.json': [{ id: 'a', product: 'apple', stars: 5 }, { id: 'b', product: 'apple', stars: 4 }, { id: 'c', product: 'orange', stars: 1 }]
    }, { dev: true, allowCode: true }, async ({ ask }) => {
        assert.deepStrictEqual(stateOf((await ask('/product.html?id=apple')).body).data.rating, { count: 2, average: 4.5 });
        assert.deepStrictEqual(stateOf((await ask('/product.html')).body).data.rating, { count: 0, average: 0 });
        assert.ok(!(await ask('/product.html?id=apple')).body.includes('{rating.'));
    }));

    test(`${lang}: the summary of a member is that of the own orders`, async () => {
        const order = '<form method="POST" action="/_sys/data/orders.json" data-t-access="user" data-t-read="owner"><input name="product"><input name="quantity" type="number"></form>';
        await members.withSite({
            allowCode: true, files: {
                '_sys/data/products.json': files['_sys/data/products.json'], '_sys/hooks/orders.cjs': files['_sys/hooks/orders.cjs'], '_sys/sources/my-summary.cjs': files['_sys/sources/my-summary.cjs'],
                'order.html': members.page(order), 'sum.html': members.page('[{s.count}:{s.total}]', { head: '<link data-t-source="s" href="_sys/data/my-summary.json">' })
            }
        }, async ({ browser }) => {
            const [a, b, visitor] = [browser(), browser(), browser()];
            await a.register();
            await b.register({ email: 'hana@example.com', name: 'Hana' });
            for (const [who, n] of [[a, 1], [a, 2], [b, 4]]) await who.post(ORDERS, { product: 'apple', quantity: n }, { from: '/order.html' });
            assert.ok((await a.go('/sum.html')).text.includes('[2:450]'));
            assert.ok((await b.go('/sum.html')).text.includes('[1:600]'));
            assert.ok((await visitor.go('/sum.html')).text.includes('[:]'));
        });
    });

    test(`${lang}: the programs that use another service`, () => withSite({ ...files, 'w.html': '<html><head><link data-t-source="w" href="_sys/data/weather.json"></head><body>{w.summary}:{w.temperature}</body></html>' }, { dev: true, allowCode: true }, async ({ ask, json }) => {
        const real = globalThis.fetch, calls = [];
        globalThis.fetch = async (url, options) => {
            if (!String(url).includes('example.com')) return real(url, options);
            calls.push([String(url), options.body]);
            return new Response(JSON.stringify({ summary: 'sunny', temperature: 21, secret: 'S' }));
        };
        try {
            for (let i = 0; i < 3; i++) {
                const { body } = await ask('/w.html');
                assert.ok(body.includes('sunny:21') && !body.includes('"S"'));
            }
            assert.strictEqual(calls.length, 1, 'the value is kept for a while');
            await json('POST', '/_sys/data/articles.json', { id: '1', title: 'T' });
            assert.ok(await until(() => calls.length === 2));
            assert.deepStrictEqual(calls[1], ['https://example.com/webhook', '{"title":"T"}']);
            await json('PUT', '/_sys/data/articles.json', { id: '1', title: 'U' });
            await new Promise(r => setTimeout(r, 50));
            assert.strictEqual(calls.length, 2);
        } finally { globalThis.fetch = real; }
    }));
}

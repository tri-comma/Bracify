import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Values inside elements whose content a browser reads as raw text (docs/ja/attributes.md 「スクリプト・スタイル内での展開」):
// text like the end of the element gets a space ("< /xmp>"), everything else stays as it is.

const require = createRequire(import.meta.url);
const { processHTML } = require('../../server/renderer.cjs');

const render = (body, data = {}) => processHTML(`<html><head></head><body>${body}</body></html>`, data, async () => null, async () => null);
// The page as a browser with scripts reads it (the content of <noscript> is text then)
const inBrowser = (html) => new JSDOM(html, { runScripts: 'dangerously' }).window.document;

for (const tag of ['xmp', 'iframe', 'noembed', 'noframes']) {
    test(`<${tag}>: a value with the end tag of the element stays inside it`, async () => {
        for (const end of [`</${tag}>`, `</${tag.toUpperCase()} >`, `</${tag}/`]) {
            const doc = inBrowser(await render(`<${tag}>{v}</${tag}><p id="after">x</p>`, { v: `a${end}<b>b</b>` }));
            assert.strictEqual(doc.querySelector(tag).textContent, `a${end.replace('<', '< ')}<b>b</b>`);
            assert.strictEqual(doc.querySelector('b'), null);
            assert.ok(doc.getElementById('after'));
        }
    });

    test(`<${tag}>: an end tag made of the page's text and a value, or of two values, counts too`, async () => {
        const doc = inBrowser(await render(`<${tag}><{a}</${tag}><${tag}>{b}/{c}</${tag}>`, { a: `/${tag}><b>1</b>`, b: '<', c: `${tag}><b>2</b>` }));
        assert.strictEqual(doc.querySelector('b'), null);
        assert.strictEqual(doc.querySelectorAll(tag)[0].textContent, `< /${tag}><b>1</b>`);
        assert.strictEqual(doc.querySelectorAll(tag)[1].textContent, `< /${tag}><b>2</b>`);
    });
}

test('<xmp>: code without its own end tag is shown as it is', async () => {
    const code = '<div class="a">x &amp; y</div> </xm > a < b </ xmp> {z}';
    const doc = inBrowser(await render('<xmp>{v}</xmp>', { v: code }));
    // (a brace is served escaped, and the engine puts it back in the browser)
    assert.strictEqual(doc.querySelector('xmp').textContent.replace(/\\([{}])/g, '$1'), code);
});

test('<noscript>: attribute values and raw text with its end tag stay inside it', async () => {
    const v = 'a</noscript><b>b</b></NoScript >';
    const html = await render('<noscript><img src="/x.png" alt="{v}"><input name="v" value=""><xmp>{v}</xmp><p>{v}</p></noscript><p id="after">x</p>', { v });
    const doc = inBrowser(html);
    assert.strictEqual(doc.querySelectorAll('noscript').length, 1);
    assert.strictEqual(doc.querySelector('b'), null);
    assert.ok(doc.getElementById('after'));
    // Without scripts the content is elements
    const plain = new JSDOM(html).window.document;
    assert.strictEqual(plain.querySelector('noscript img').getAttribute('alt'), 'a< /noscript><b>b</b>< /NoScript >');
    assert.strictEqual(plain.querySelector('noscript p').textContent, v);
});

test('<noscript>: ordinary images, text and lists stay as they are', async () => {
    const html = await render('<noscript><p data-t-list="rows">{rows.name}: <img src="{rows.src}" alt="{rows.name}"></p></noscript>', { rows: [{ name: 'A < B', src: '/a.png?x=1&y=2' }, { name: 'C', src: '/c.png' }] });
    const images = [...new JSDOM(html).window.document.querySelectorAll('noscript p img')];
    assert.deepStrictEqual(images.map(i => [i.getAttribute('src'), i.getAttribute('alt'), i.parentNode.textContent]), [['/a.png?x=1&y=2', 'A < B', 'A < B: '], ['/c.png', 'C', 'C: ']]);
});

test('outside of these elements a value with such a tag is not changed', async () => {
    const v = 'a</xmp></noscript>';
    const doc = inBrowser(await render('<p title="{v}">{v}</p>', { v }));
    assert.strictEqual(doc.querySelector('p').getAttribute('title'), v);
    assert.strictEqual(doc.querySelector('p').textContent, v);
});

test('<script> and <style> inside <svg> and <math>: { } is not replaced, as in HTML', async () => {
    for (const ns of ['svg', 'math']) {
        const doc = new JSDOM(await render(`<div data-t-list="rows"><${ns}><style>.a{fill:red} .b{v}</style><script>var x = {v};</script></${ns}></div>`, { v: 'VALUE', rows: [{ id: 1 }] })).window.document;
        assert.strictEqual(doc.querySelector(`${ns} style`).textContent, '.a{fill:red} .b{v}');
        assert.strictEqual(doc.querySelector(`${ns} script`).textContent, 'var x = {v};');
    }
});

test('<textarea>: the automatic value is the text itself', async () => {
    for (const v of ['&lt;b&gt;', '<b>x</b>', 'a & b', '</textarea><b>x</b>']) {
        const doc = new JSDOM(await render('<div data-t-scope="r"><textarea name="v"></textarea></div>', { r: { v } })).window.document;
        assert.strictEqual(doc.querySelector('textarea').value, v);
    }
});

test('< and > in an attribute are written as &lt; and &gt;', async () => {
    assert.match(await render('<p title="{v}">x</p>', { v: 'a<b>c' }), /title="a&lt;b&gt;c"/);
});

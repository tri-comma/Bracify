// The lines / markdown pipes (#126). Spec: docs/ja/pipes.md (`lines`, `markdown`, "`lines` と `markdown` に共通のこと").
import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const { ssr, csr } = require('../core/helpers.cjs');
const { resolveValue, evaluateCondition, resolveSourceHref, Engine } = require('../../lib/engine.cjs');

const sys = () => ({ query: {}, params: {} });
// Renders a body with the server renderer; returns the document a browser would parse
const render = async (body, data = {}, head = '') => (await ssr(`<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`, { data: { _sys: sys(), ...data } })).doc;
// innerHTML of #x, with the engine's own \{ \} \\ escapes removed (the client removes them)
const unesc = (s) => s.replace(/\\([\\{}])/g, '$1');
const html = async (body, data) => unesc((await render(body, data)).querySelector('#x').innerHTML);
const linesOf = (m) => html('<p id="x">{ m | lines }</p>', { m });
const md = (m) => html('<div id="x">{ m | markdown }</div>', { m });
const REL = 'rel="nofollow ugc noopener"';

describe('lines', () => {
    test('one line break is one <br>, whatever its kind', async () => {
        for (const m of ['a\nb', 'a\r\nb', 'a\rb']) assert.strictEqual(await linesOf(m), 'a<br>b', JSON.stringify(m));
        assert.strictEqual(await linesOf('a\n\nb'), 'a<br><br>b');
        assert.strictEqual(await linesOf('a\r\n\r\n\r\nb'), 'a<br><br><br>b');
    });

    test('empty lines at both ends are removed, the indentation of the first line stays', async () => {
        assert.strictEqual(await linesOf('\n \n\u3000\n\u3000はじめに\n終わり\n\t\n\n'), '\u3000はじめに<br>終わり');
        assert.strictEqual(await linesOf('\n\n'), '');
    });

    test('no line break is left in the output (it would be shown twice in <pre>)', async () => {
        assert.strictEqual(await html('<pre id="x">{ m | lines }</pre>', { m: 'a\r\n  b\n' }), 'a<br>  b');
    });

    test('markdown is not read', async () => {
        assert.strictEqual(await linesOf('# a\n- **b** [c](d.html)'), '# a<br>- **b** [c](d.html)');
    });
});

describe('markdown', () => {
    test('paragraphs, line breaks and empty lines', async () => {
        assert.strictEqual(await md('a\nb'), '<p>a<br>b</p>');
        assert.strictEqual(await md('a\n\n \n\u3000\nb'), '<p>a</p><p>b</p>');
        assert.strictEqual(await md('\n\n\u3000字下げ\n\n'), '<p>\u3000字下げ</p>');
        assert.strictEqual(await md('\n \n'), '');
    });

    test('headings go down by one level, to h6 at most', async () => {
        assert.strictEqual(await md('# a\n## b\n### c\n#### d\n##### e\n###### f'), '<h2>a</h2><h3>b</h3><h4>c</h4><h5>d</h5><h6>e</h6><h6>f</h6>');
        assert.strictEqual(await md('前\n  #\u3000見出し **太字**  \n後'), '<p>前</p><h2>見出し <strong>太字</strong></h2><p>後</p>');
        for (const m of ['####### x', '#x', '＃ x', '#']) assert.strictEqual(await md(m), `<p>${m}</p>`);
    });

    test('lists: one line is one item, never nested, one <ul> for neighbouring lines', async () => {
        assert.strictEqual(await md('- a\n* b\n    - c\n-\u3000d'), '<ul><li>a</li><li>b</li><li>c</li><li>d</li></ul>');
        assert.strictEqual(await md('前\n- a\n後\n- b\n\n- c'), '<p>前</p><ul><li>a</li></ul><p>後</p><ul><li>b</li></ul><ul><li>c</li></ul>');
        for (const m of ['-a', '-', '- ', '+ x', '1. x']) assert.strictEqual(await md(m), `<p>${m}</p>`);
    });

    test('bold', async () => {
        assert.strictEqual(await md('a **b c** d **e**'), '<p>a <strong>b c</strong> d <strong>e</strong></p>');
        for (const m of ['*x*', '** x**', '**x **', '****', '**x', '**a\nb**', '5*3*2']) assert.strictEqual(await md(m), `<p>${m.replace('\n', '<br>')}</p>`);
    });

    test('links, with bold inside a link and a link inside bold', async () => {
        assert.strictEqual(await md('[会社案内](about.html)'), '<p><a href="about.html">会社案内</a></p>');
        assert.strictEqual(await md('[a **b**](x)'), '<p><a href="x">a <strong>b</strong></a></p>');
        assert.strictEqual(await md('**a [b](x)**'), '<p><strong>a <a href="x">b</a></strong></p>');
        assert.strictEqual(await md('- [a](x)\n# [b](y)'), '<ul><li><a href="x">a</a></li></ul><h2><a href="y">b</a></h2>');
        for (const m of ['[](x)', '[ ](x)', '[a]()', '[a] (x)', '[a](x', '[a\nb](x)', '[a](x "t")']) {
            assert.ok(!(await md(m)).includes('<a'), m);
            assert.strictEqual((await render('<div id="x">{ m | markdown }</div>', { m })).querySelector('#x').textContent, m.replace('\n', ''));
        }
    });

    test('every other sign stays as it was written', async () => {
        for (const m of ['&gt; x', '`x`', '|a|b|', '---', '~~x~~', 'https://example.com/', '\\*\\*x\\*\\*']) assert.strictEqual(await md(m.replace('&gt;', '>')), `<p>${m}</p>`);
    });

    test('an image is never made, nor a link of it', async () => {
        for (const m of ['![x](https://e.com/a.png)', '![x](a.png)']) assert.strictEqual(await md(m), `<p>${m}</p>`);
    });
});

describe('link addresses', () => {
    const link = async (url) => (await render('<div id="x">{ m | markdown }</div>', { m: `[t](${url})` })).querySelector('#x');

    test('allowed ones; rel is on http(s) links only', async () => {
        for (const url of ['about.html', '/x', '#a', '?a', 'mailto:a@example.com', 'tel:+81-3-1234', 'a/b:c']) {
            const a = (await link(url)).querySelector('a');
            assert.deepStrictEqual([a.getAttribute('href'), a.attributes.length], [url, 1], url);
        }
        for (const url of ['https://example.com/a_(b)', 'http://example.com', 'HTTPS://example.com/?a=1&b=2#c']) {
            assert.strictEqual((await link(url)).innerHTML, `<p><a href="${url.replace('&', '&amp;')}" ${REL}>t</a></p>`);
        }
    });

    test('anything else stays as text', async () => {
        for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:x', ' javascript:x', 'data:text/html,x', 'data:image/png;base64,AAAA',
            'vbscript:x', 'file:///c:/x', '//example.com', '///example.com', '/\\example.com', '\\\\example.com', 'https:x', 'https:/x', 'https://', 'https:///x',
            'a b', 'a\u3000b', 'ftp://example.com', 'blob:x', 'a"b', 'a<b', '\u0085x']) {
            const x = await link(url);
            assert.strictEqual(x.querySelector('a'), null, url);
            assert.strictEqual(unesc(x.textContent), `[t](${url})`);
        }
        // Control characters are removed first, and the result is judged
        const x = await link('java\u0001script:x');
        assert.strictEqual(x.innerHTML, '<p>[t](javascript:x)</p>');
    });
});

describe('only the documented elements are made', () => {
    const PIECES = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '</p>', '</div>', '&lt;b&gt;', '&amp;', '<!--', '-->', '<a href="x">', '**', '[', '](', ')', '[t](https://e.com/?a=1&b="2")',
        '[t](a.html)', '![', '# ', '- ', '* ', '\n', '\n\n', '\r\n', ' ', '\u3000', '\t', '{site.name}', '\\{', '}', '\\', '\u0000', '\u0007', '"', "'", '日本', 'x', '<', '>'];
    // A small seeded generator: a failure can be repeated
    let seed = 126;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
    const PLACES = ['<div>@</div>', '<p>@</p>', '<ul><li>@</li></ul>', '<a href="y">@</a>', '<div><a href="y">@</a></div>', '<table><tr><td>@</td></tr></table>', '<pre>@</pre>'];

    test('HTML in the text is shown as text', async () => {
        const m = '<script>x</script><img src=x onerror=x></p>&lt;';
        for (const pipe of ['lines', 'markdown']) {
            const p = (await render(`<p id="x">{ m | ${pipe} }</p>`, { m })).querySelector('#x');
            assert.strictEqual(p.textContent, m);
            assert.strictEqual(p.children.length, 0);
        }
    });

    test('random texts: known elements and attributes only, and parsing the output again gives the same DOM', async () => {
        for (let i = 0; i < 60; i++) {
            const m = Array.from({ length: 2 + rnd(25) }, () => PIECES[rnd(PIECES.length)]).join('');
            const body = PLACES.map(p => `<section>${p.replace('@', 'a { m | markdown } b')}${p.replace('@', '{ m | lines }')}</section>`).join('');
            const data = { m, site: { name: 'SECRET' }, _sys: sys() };
            const live = new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`).window.document;
            await new Engine().processElement(live.body, data);
            const again = new JSDOM(live.documentElement.outerHTML).window.document;
            live.body.normalize();
            assert.ok(again.body.isEqualNode(live.body), JSON.stringify(m));
            assert.ok(!live.body.textContent.includes('SECRET'));
            for (const el of live.querySelectorAll('section *')) {
                const own = el.getAttribute('href') === 'y';
                assert.ok(['BR', 'P', 'H2', 'H3', 'UL', 'LI', 'STRONG', 'A', 'DIV', 'TABLE', 'TBODY', 'TR', 'TD', 'PRE'].includes(el.tagName), el.tagName);
                for (const a of el.attributes) assert.ok(el.tagName === 'A' && ['href', 'rel'].includes(a.name) && (own || a.value !== 'y'), a.name);
            }
        }
    });
});

describe('where the pipe is written', () => {
    const M = '# h\n- i\n\n**b** [t](a.html)\nz';

    test('only inline elements in <p>, headings, <span> and <button>', async () => {
        for (const tag of ['p', 'h1', 'span', 'label', 'pre', 'dt', 'my-part']) {
            assert.strictEqual(await html(`<${tag} id="x">{ m | markdown }</${tag}>`, { m: M }), '# h<br>- i<br><br><strong>b</strong> <a href="a.html">t</a><br>z', tag);
        }
        assert.strictEqual(await html('<button id="x">{ m | markdown }</button>', { m: M }), '# h<br>- i<br><br><strong>b</strong> t<br>z');
    });

    test('blocks in the parents that may hold them; <a> is looked through', async () => {
        const full = '<h2>h</h2><ul><li>i</li></ul><p><strong>b</strong> <a href="a.html">t</a><br>z</p>';
        for (const tag of ['div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'nav', 'li', 'dd', 'blockquote', 'figure', 'figcaption', 'details', 'dialog', 'form', 'fieldset']) {
            assert.strictEqual(await html(`<${tag} id="x">{ m | markdown }</${tag}>`, { m: M }), full, tag);
        }
        assert.strictEqual(await html('<div><a href="/" id="x">{ m | markdown }</a></div>', { m: M }), full.replace('<a href="a.html">t</a>', 't'));
        assert.strictEqual(await html('<p><a href="/" id="x">{ m | markdown }</a></p>', { m: '- a\n[**b**](c)' }), '- a<br><strong>b</strong>');
        assert.strictEqual(await html('<button><div id="x">{ m | markdown }</div></button>', { m: '- a\n\n[b](c)' }), '<ul><li>a</li></ul><p>b</p>');
    });

    test('attributes, conditions, addresses and resolveValue() get the text itself', async () => {
        const m = '# a\n**b**';
        const d = await render('<p id="x" title="{ m | markdown }">.</p><input id="i" value="{ m | lines }"><meta id="me" content="{ m | markdown }">', { m });
        assert.strictEqual(d.getElementById('x').getAttribute('title'), m);
        assert.strictEqual(d.getElementById('i').getAttribute('value'), m);
        assert.strictEqual(d.getElementById('me').getAttribute('content'), m);
        assert.strictEqual(resolveValue('{ m | markdown }', { m }), m);
        assert.strictEqual(resolveValue('a{ m | lines }b', { m }), `a${m}b`);
        assert.strictEqual(evaluateCondition('a={ m | markdown }', { a: '**q**', m: '**q**' }), true);
        assert.strictEqual(resolveSourceHref('_sys/data/x.json?id={ m | markdown }', { m: '**1**&b' }), '_sys/data/x.json?id=**1**%26b');
        const inc = await ssr('<html><body><div data-t-include="{ f | markdown }"></div></body></html>', { data: { _sys: sys(), f: '**p**.html' }, files: { '**p**.html': '<i id="inc">ok</i>' } });
        assert.ok(inc.doc.getElementById('inc'));
    });

    test('text-only places keep the text with its signs and line breaks', async () => {
        const m = '# a\n**b** [c](d) \u0009';
        const body = `<textarea id="x1">{ m | markdown }</textarea><select><option id="x2">{ m | markdown }</option><optgroup label="{ m | lines }" id="g"></optgroup></select>
            <datalist><option id="x3">{ m | lines }</option></datalist><svg><text id="x4">{ m | markdown }</text><foreignObject><div id="fo">{ m | markdown }</div></foreignObject></svg>`;
        const d = await render(body, { m }, '<title>{ m | markdown }</title>');
        for (const id of ['x1', 'x2', 'x3', 'x4']) {
            assert.strictEqual(d.getElementById(id).textContent, m, id);
            assert.strictEqual(d.getElementById(id).children.length, 0, id);
        }
        assert.strictEqual(d.querySelector('title').textContent, m);
        assert.strictEqual(d.getElementById('g').getAttribute('label'), m);
        assert.strictEqual(d.getElementById('fo').children.length, 2, 'HTML inside foreignObject is an ordinary place');
        // By ancestor: an element some parsers keep inside <select> / <datalist>
        const live = new JSDOM('<body></body>').window.document;
        for (const tag of ['select', 'datalist']) {
            const box = live.body.appendChild(live.createElement(tag)).appendChild(live.createElement('div'));
            box.textContent = '{ m | markdown }';
        }
        await new Engine().processElement(live.body, { m, _sys: sys() });
        for (const box of live.querySelectorAll('div')) assert.deepStrictEqual([box.textContent, box.children.length], [m, 0]);
    });

    test('nothing is shown inside elements with raw content, in the text or in an attribute', async () => {
        const m = 'SHOWN **b**\n[c](d)';
        for (const tag of ['noscript', 'iframe', 'xmp', 'noembed', 'noframes', 'plaintext']) {
            for (const pipe of ['lines', 'markdown', 'uppercase | lines']) {
                const live = new JSDOM('<body></body>').window.document;
                const el = live.body.appendChild(live.createElement(tag));
                el.setAttribute('title', `{ m | ${pipe} }`);
                el.append(`a{ m | ${pipe} }b{ later.x | ${pipe} }`);
                const p = el.appendChild(live.createElement('p'));
                p.setAttribute('title', `[{ m | ${pipe} }]`);
                p.textContent = `{ m | ${pipe} }.`;
                await new Engine().processElement(live.body, { m, _sys: sys() });
                assert.strictEqual(el.firstChild.nodeValue, `ab{ later.x | ${pipe} }`, tag);
                assert.deepStrictEqual([p.getAttribute('title'), p.textContent, el.querySelectorAll('*').length], ['[]', '.', 1], tag);
                // An attribute of the element itself is an ordinary attribute
                assert.strictEqual(el.getAttribute('title'), pipe.startsWith('upper') ? m.toUpperCase() : m);
            }
            const out = await ssr(`<!DOCTYPE html><html><body><i>1</i><${tag}><p title="{ m | markdown }">{ m | lines }</p></${tag}></body></html>`, { data: { _sys: sys(), m } });
            assert.ok(!out.html.includes('SHOWN'), tag);
        }
        const head = await ssr('<!DOCTYPE html><html><head><noscript><link href="{ m | lines }"></noscript></head><body></body></html>', { data: { _sys: sys(), m } });
        assert.ok(!head.html.includes('SHOWN'));
    });
});

describe('with other pipes, other values and other text', () => {
    const p = (expr, data) => html(`<p id="x">${expr}</p>`, data);

    test('HTML is made last, wherever the pipe is written', async () => {
        const m = '**bold** and some more text\nx';
        assert.strictEqual(await p('{ m | markdown | truncate: 20 }', { m }), await p('{ m | truncate: 20 | markdown }', { m }));
        assert.strictEqual(await p('{ m | markdown | truncate: 20 }', { m }), '<strong>bold</strong> and some...');
        assert.strictEqual(await p('{ m | lines | uppercase }', { m: 'a\nb' }), 'A<br>B');
        for (const pipe of ['lines | markdown', 'markdown | lines', 'markdown | markdown', 'markdown | nope', "markdown: 'x', 2"]) assert.strictEqual(await p(`{ m | ${pipe} }`, { m: '**a**\nb' }), '<strong>a</strong><br>b', pipe);
        assert.strictEqual(await p('{ o | json | lines }', { o: { a: 1 } }), '{<br>  "a": 1<br>}');
        assert.strictEqual(await p("{ m | default: 'markdown' }", { m: '' }), 'markdown', 'a quoted name is not a pipe');
        for (const v of ['', null, undefined]) assert.strictEqual(await p("{ o.m | lines | default: 'なし' }", { o: { m: v } }), 'なし');
    });

    test('values that are not text', async () => {
        for (const v of [null, undefined, '', [], ['a'], {}, { a: 1 }, { toString: 1 }]) assert.strictEqual(await p('[{ o.v | markdown }{ o.v | lines }]', { o: { v } }), '[]', JSON.stringify(v));
        for (const v of [0, false, 12]) assert.strictEqual(await p('{ o.v | lines }', { o: { v } }), String(v));
        assert.strictEqual(resolveValue('{ v | lines }', { v: { toString: 1 } }), '');
    });

    test('data that is not loaded keeps the placeholder, a later pass turns it into HTML', async () => {
        const live = new JSDOM('<p>{ m | lines } / { later.t | markdown }</p>').window.document;
        const el = live.querySelector('p');
        await new Engine().processElement(live.body, { m: 'a\nb', _sys: sys() });
        assert.strictEqual(el.innerHTML, 'a<br>b / { later.t | markdown }');
        await new Engine().processElement(live.body, { m: 'a\nb', later: { t: '**c**' }, _sys: sys() });
        assert.strictEqual(el.innerHTML, 'a<br>b / <strong>c</strong>');
    });

    test('other text and placeholders around it keep their order', async () => {
        const data = { a: '1\n2', b: 'B<' };
        assert.strictEqual(await p('x { b } { a | lines } y { b }', data), 'x B&lt; 1<br>2 y B&lt;');
        assert.strictEqual(await p('{a | lines}{b}', data), '1<br>2B&lt;');
        assert.strictEqual(await p('{b}{a | lines}', data), 'B&lt;1<br>2');
        assert.strictEqual(await p('{a | lines}{a | markdown}', data), '1<br>21<br>2');
        assert.strictEqual(await p('{n * 2 | lines}{?q | lines}', { n: 2, _sys: { query: { q: 'u\nv' }, params: {} } }), '4u<br>v');
    });

    test('escaped and nested braces', async () => {
        const raw = async (body) => (await render(`<p id="x">${body}</p>`, { a: '1\n2', b: '3\n4' })).querySelector('#x').innerHTML;
        assert.strictEqual(await raw('\\{a | lines}'), '\\{a | lines}');
        assert.strictEqual(await raw('\\{ | {b | lines}'), '\\{ | 3<br>4');
        assert.strictEqual(await raw('\\\\{a | lines}'), '\\\\1<br>2');
        assert.strictEqual(await raw('\\\\\\{a | lines}'), '\\\\\\{a | lines}');
        assert.strictEqual(await raw('{ a {b | lines} }'), '{ a {b | lines} }');
        assert.strictEqual(await raw('{a}{b}'), '1\n2{b}', 'text without these pipes is read as before');
    });

    test('a text that looks like a placeholder or an escape is only text', async () => {
        const m = '{site.name} { m | lines } \\{x\\} \\\\ }{';
        for (const pipe of ['lines', 'markdown']) assert.strictEqual(await p(`{ m | ${pipe} }{ site.name }`, { m, site: { name: 'S' } }), `${m}S`);
    });

    test('the elements made are not processed in the same pass, and hold no empty or split text', async () => {
        const live = new JSDOM('<div>a { m | markdown }{ m | markdown } b<i>{ n }</i></div>').window.document;
        const engine = new Engine();
        const seen = [];
        const original = engine.processElement;
        engine.processElement = function (el, ...rest) { seen.push(el.tagName); return original.call(this, el, ...rest); };
        await engine.processElement(live.body, { m: 'x [**y** z](https://e.com)', n: 1, _sys: sys() });
        assert.deepStrictEqual(seen, ['BODY', 'DIV', 'I']);
        const walk = (n) => {
            for (let c = n.firstChild; c; c = c.nextSibling) {
                if (c.nodeType === 3) assert.ok(c.nodeValue !== '' && !(c.nextSibling && c.nextSibling.nodeType === 3));
                walk(c);
            }
        };
        walk(live.querySelector('div'));
    });

    test('the engine has no lookbehind expression (an older Safari would not load it at all)', () => {
        assert.ok(!/\(\?<[=!]/.test(fs.readFileSync(require.resolve('../../lib/engine.cjs'), 'utf8')));
    });
});

describe('limits', () => {
    const br = (n) => 'a' + '\na'.repeat(n);

    test('2,000 elements are made from one text, 2,001 are not', async () => {
        const count = async (pipe, m) => {
            const el = (await render(`<div id="x">{ m | ${pipe} }</div>`, { m })).querySelector('#x');
            return [el.querySelectorAll('*').length, el.textContent === m];
        };
        assert.deepStrictEqual(await count('lines', br(2000)), [2000, false]);
        assert.deepStrictEqual(await count('lines', br(2001)), [0, true]);
        assert.deepStrictEqual(await count('markdown', br(1999)), [2000, false]);
        assert.deepStrictEqual(await count('markdown', br(2000)), [0, true]);
    });

    test('20,000 in one render, list rows included; a smaller text after one that is too much is still turned into HTML', async () => {
        const live = async (engine) => {
            const doc = new JSDOM('<ul><li data-t-list="rows">{ rows.m | lines }</li></ul><textarea>{ big | lines }</textarea><p>{ m | lines }</p><b>{ m | lines }</b>').window.document;
            await engine.processElement(doc.body, { rows: [...Array(9)].map(() => ({ m: br(2000) })).concat({ m: br(1999) }, { m: br(5) }), big: br(2000), m: br(1), _sys: sys() });
            return doc;
        };
        const engine = new Engine();
        for (let i = 0; i < 2; i++) { // the count is not carried over to the next render
            const doc = await live(engine);
            const rows = [...doc.querySelectorAll('li')].map(li => li.querySelectorAll('br').length);
            assert.deepStrictEqual(rows, [2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 1999, 0]);
            assert.strictEqual(doc.querySelectorAll('li')[10].textContent, br(5));
            assert.strictEqual(doc.querySelectorAll('p br').length, 1);
            assert.strictEqual(doc.querySelectorAll('b br').length, 0);
        }
    });
});

describe('time', () => {
    const timed = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };

    test('a million characters made to be slow take less than a second', async () => {
        const N = 1e6;
        const inputs = { '[': '[', '**': '**', '** ': '** ', '[a](': '[a](', '[a]((': '[a]((', '[a](b)': '[a](b)', '#': '#', newline: '\n', 'a newline': 'a\n', '![': '![', '**a': '**a' };
        const texts = Object.entries(inputs).map(([name, s]) => [name, s.repeat(Math.ceil(N / s.length))]);
        texts.push(['- and spaces', '- ' + ' '.repeat(N) + 'x'], ['spaces', 'a' + ' '.repeat(N) + 'b'], ['# and spaces', '# ' + ' '.repeat(N) + 'x']);
        for (const [name, m] of texts) {
            for (const [tag, pipe] of [['div', 'markdown'], ['button', 'markdown'], ['p', 'lines']]) {
                const live = new JSDOM(`<${tag}>{ m | ${pipe} }</${tag}>`).window.document;
                const ms = await timed(() => new Engine().processElement(live.body, { m, _sys: sys() }));
                assert.ok(ms < 1000, `${name} in <${tag}>: ${ms.toFixed(0)} ms`);
            }
        }
    });

    test('a template with many placeholders that are never closed takes less than a second', async () => {
        const text = '{a | lines '.repeat(3e5);
        const live = new JSDOM('<p></p>').window.document;
        const p = live.querySelector('p');
        p.textContent = text;
        const ms = await timed(() => new Engine().processElement(live.body, { a: 'x', _sys: sys() }));
        assert.strictEqual(p.textContent, text);
        assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
    });

    test('a list of ten texts with 1,990 line breaks renders in two seconds', async () => {
        const rows = [...Array(10)].map(() => ({ m: 'a\n'.repeat(1990) + 'a' }));
        for (const body of ['<div data-t-list="rows">{ rows.m | lines }</div>', '<div data-t-list="rows"><p>{ rows.m | lines }</p></div>']) {
            let out;
            const ms = await timed(async () => { out = await ssr(`<html><body>${body}</body></html>`, { data: { _sys: sys(), rows } }); });
            assert.strictEqual(out.doc.querySelectorAll('br').length, 19900);
            assert.ok(ms < 2000, `${ms.toFixed(0)} ms`);
        }
    });

    test('a served page whose text holds braces and many spaces is read in less than a second', async () => {
        const m = ('{' + ' '.repeat(10000) + '{a | lines}').repeat(5);
        const page = await ssr('<!DOCTYPE html><html><body><p id="t">{ m }</p><p id="u">{ m } {b | lines}</p></body></html>', { data: { _sys: sys(), m } });
        assert.ok(page.html.includes('{b | lines}'));
        const r = await csr(page.html, { hydrated: { b: '1\n2' } });
        try {
            assert.strictEqual(r.document.getElementById('t').textContent, m);
            assert.strictEqual(r.document.getElementById('u').innerHTML, `${m} 1<br>2`);
            const again = new JSDOM(page.html).window.document;
            const ms = await timed(() => new Engine().processElement(again.body, { b: '1\n2', _sys: sys() }));
            assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
        } finally { r.cleanup(); }
    });
});

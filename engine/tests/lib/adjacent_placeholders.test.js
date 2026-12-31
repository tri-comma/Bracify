// Placeholders written one right after another (docs/ja/attributes.md), and that the one search for { } finds what it found before.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { render, cleanupAll } = require('../core/helpers.cjs');
const { resolveValue, evaluateCondition, resolveSourceHref, scanPlaceholders } = require('../../lib/engine.cjs');

afterEach(cleanupAll);
const DATA = { user: { last: 'Yamada', first: 'Hanako' }, a: 'A', b: 'B', c: 'C', n: 3, zero: 0, no: false, nil: null, braces: '{b}', slash: 'x\\', _sys: { query: { q: 'Q', w: 'W' } } };
const same = (cases, ctx, escape) => { for (const [from, to] of cases) assert.strictEqual(resolveValue(from, DATA, ctx, escape), to, from); };

describe('resolveValue', () => {
    test('every placeholder is replaced', () => same([
        ['{user.last}{user.first}', 'YamadaHanako'], ['{a}{b}{c}', 'ABC'], ['-{a}{b}-{c}{a}-', '-AB-CA-'], ['{?q}{?w}', 'QW'],
        ['{ a }{\nb\n}', 'AB'], ['{n}{zero}{no}{nil}', '30false'], ['{n}{n}', '33']
    ]));
    test('backslashes: an even run is text, an odd one keeps the brace', () => same([
        ['{a}\\\\{b}', 'A\\\\B'], ['{a}\\{b}', 'A\\{b}'], ['{a}\\\\\\{b}', 'A\\\\\\{b}'], ['\\{a}{b}', '\\{a}B'], ['{a}\\{b}{c}', 'A\\{b}C']
    ]));
    test('what has no value stays, its neighbours are replaced', () => same([
        ['{x}{a}', '{x}A'], ['{a}{x}{b}', 'A{x}B'], ['{x}{y}', '{x}{y}'], ['{x}\\\\{a}', '{x}\\\\A'], ['{a}{}{b}', 'A{}B'], ['{a}{|x}{b|}{c}', 'A{|x}{b|}C']
    ]));
    test('a placeholder in another one stops the whole text', () => same([['{a{b}}', '{a{b}}'], ['{a}{b{c}}', '{a}{b{c}}']]));
    test('pipes and calculations', () => same([
        ["{a | lowercase}{b|lowercase}", 'ab'], ["{nil | default: 'a, b | c'}{a}", 'a, b | cA'], ["{a | default: '}'}{b}", "A'}B"],
        ['{n + 1}{n * 2}{a}', '46A'], ['{nil | lines}{a}', 'A'], ["{a | ternary: 'y', 'n'}{no | ternary: 'y', 'n'}", 'yn']
    ]));
    test('HTML pipes give no text where they must not', () => same([['{a | lines}{b}', 'B'], ['{a}{b | markdown}{c}', 'AC']], { dropHtmlPipes: true }));
    test('the braces and backslashes of a value are never read as a placeholder', () => {
        same([['{braces}{a}', '{b}A'], ['{a}{braces}', 'A{b}'], ['{slash}{b}', 'x\\B']]);
        same([['{braces}{a}', '\\{b\\}A'], ['{slash}{b}', 'x\\\\B']], undefined, true);
    });
    test('a name alone still gives the value itself, a text with { } a text', () => {
        assert.strictEqual(resolveValue('n', DATA), 3);
        assert.strictEqual(resolveValue('{n}', DATA), '3');
        assert.strictEqual(resolveValue('', DATA), undefined);
        assert.strictEqual(resolveValue(null, DATA), '');
    });
    test('conditions and the href of a source', () => {
        const data = { ...DATA, key: 'AB', t: 'x&y', u: '1' };
        assert.strictEqual(evaluateCondition('key={a}{b}', data), true);
        assert.strictEqual(evaluateCondition('key={b}{a}', data), false);
        assert.strictEqual(resolveSourceHref('_sys/data/{a}{b}.json?t={t}{u}&q={?q}{?w}#{a}{b}', data), '_sys/data/AB.json?t=x%26y1&q=QW#AB');
    });
});

test('the pages of the server and of the browser are the same', async () => {
    const unesc = (s) => s.replace(/\\([\\{}])/g, '$1'); // what the browser does at the end
    const out = {};
    for (const mode of ['ssr', 'csr']) {
        const doc = await render(mode, `<div data-t-scope="user"><p id="t">{user.last}{user.first}{user.none}{user.braces}{user.slash}{user.first}</p>
<p id="h">{user.last}{user.lines | lines}{user.first}</p><p id="i" title="{user.last}{user.first}" class="{?a}{?b}"></p><a id="ok" href="{user.page}{user.query}">x</a>
<a id="bad" href="{user.java}{user.script}">x</a></div><p id="o">{other}{user.last}</p><p id="if" data-t-if="user.last={user.ya}{user.mada}">shown</p><p id="no" data-t-if="user.last={user.mada}{user.ya}">hidden</p>
<div data-t-include="{user.dir}{user.file}"></div>`, {
            head: '<link data-t-source="user" href="_sys/data/user.json">', query: { a: 'on', b: 'e' }, files: { '_parts/one.html': '<b id="part">part</b>' },
            sources: { user: [{ id: 1, last: 'Yamada', first: 'Hanako', braces: '{user.last}', slash: 'x\\', lines: '1\n2', page: 'a.html', query: '?x=1', java: 'java', script: 'script:alert(1)', ya: 'Ya', mada: 'mada', dir: '_parts/', file: 'one.html' }] }
        });
        const el = (id) => doc.getElementById(id);
        out[mode] = [unesc(el('t').textContent), el('o').textContent, el('h').innerHTML, el('i').title, el('i').className, el('ok').getAttribute('href'), /script:/.test(el('bad').getAttribute('href') || ''), !!el('if'), !!el('no'), !!el('part')];
    }
    assert.deepStrictEqual(out.ssr, ['YamadaHanako{user.last}x\\Hanako', '{other}Yamada', 'Yamada1<br>2Hanako', 'YamadaHanako', 'one', 'a.html?x=1', false, true, false, true]);
    assert.deepStrictEqual(out.csr, out.ssr);
});

// The expression used before, with the value of each placeholder asked from resolveValue()
const before = (text, data, ctx, escape) => {
    if (/\{[^{}]*\{/.test(text.replace(/\\[\\{}]/g, ''))) return text;
    return text.replace(/(^|[^\\])((?:\\\\)*)\{\s*([^{}|]+?)\s*(?:\|\s*([^}]+?)\s*)?\}/g, (match, first, slashes, key, pipe) => {
        const one = `{${key}${pipe === undefined ? '' : `|${pipe}`}}`;
        const value = resolveValue(one, data, ctx, escape);
        return value === one ? match : first + slashes + value;
    });
};

test('random texts give what they gave before, but for placeholders without a gap', () => {
    let seed = 20261231;
    const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const PIECES = ['{', '{', '{', '}', '}', '}', '|', '|', '\\', '\\', ' ', '\n', 'a', 'b', 'x', '?q', 'n', 'slash', 'braces', ' + ', '1', "'", ',', ':', 'uppercase', 'lines', "default: 'd'", '{a}', '{b}', '-'];
    const MODES = [[undefined, false], [{ renderOutput: true }, true], [{ encodeOutput: true }, false], [{ renderOutput: true, dropHtmlPipes: true }, true]];
    const GAP = '\u0001';
    let adjacent = 0, replaced = 0;
    for (let i = 0; i < 60000; i++) {
        const text = Array.from({ length: 1 + random(10) }, () => PIECES[random(PIECES.length)]).join('');
        if (!text.includes('{')) continue;
        // A gap before a placeholder that follows another one (or only escaped backslashes after it)
        const parts = scanPlaceholders(text);
        assert.strictEqual(parts.map(p => (typeof p === 'string' ? p : p.match)).join(''), text);
        const isHole = (p) => p !== undefined && typeof p !== 'string';
        const apart = parts.map((p, at) => (isHole(parts[at - 1]) && (isHole(p) || (/^(?:\\\\)+$/.test(p) && isHole(parts[at + 1]))) ? GAP : '') + (typeof p === 'string' ? p : p.match)).join('');
        if (apart !== text) adjacent++;
        const [ctx, escape] = MODES[i % MODES.length];
        const expected = before(apart, DATA, ctx, escape).split(GAP).join('');
        if (expected !== text) replaced++;
        assert.strictEqual(resolveValue(text, DATA, ctx, escape), expected, JSON.stringify(text));
    }
    assert.ok(adjacent > 500 && replaced > 5000, `${adjacent} ${replaced}`);
});

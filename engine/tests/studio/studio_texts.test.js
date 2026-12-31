import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The texts of Studio (#128): engine/server/studio-i18n has all of them, in every language, with the names of docs/*/studio-terms.md.

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const i18n = require('../../server/studio-i18n/index.cjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
const { en, ja } = Object.fromEntries(Object.entries(i18n.LANGUAGES).map(([l, { texts }]) => [l, texts]));
const forms = (text) => (typeof text === 'string' ? { other: text } : text);
const holes = (text) => (text.match(/\{[^{}\s][^{}]*\}/g) || []).sort();
const unique = (list) => Array.from(new Set(list));
const reset = () => { i18n.choose('auto'); i18n.setPcLanguage('en'); };
after(reset);

// The screens; demo.html is an old page for a video, linked from nowhere
const SCREENS = walk('studio').filter(f => f.endsWith('.html') && !f.endsWith('/demo.html'));
// The list of the members (#112), which a published site shows too
SCREENS.push('engine/server/member-part.html', 'engine/server/member-page.html');
// The code that says something on the screens of Studio (studio-migrate.cjs only writes into the log)
const CODE = [...walk('engine/server').filter(f => /\/(?:studio-(?!migrate)[a-z]+|transfer-[a-z]+|process-manager|settings|publish\/(?:publisher|ssh))\.cjs$/.test(f)),
    ...walk('gui').filter(f => /^gui\/[^/]+\.js$/.test(f)), 'engine/server/schema-scanner.cjs', 'engine/server/static-build.cjs', 'engine/server/notify.cjs', 'engine/server/member-routes.cjs', 'engine/server/index.cjs'];

test('every language has the same texts, with the same values and all of its plural forms', () => {
    for (const [language, { texts }] of Object.entries(i18n.LANGUAGES)) {
        assert.deepStrictEqual(Object.keys(texts).sort(), Object.keys(en).sort(), language);
        const { pluralCategories } = new Intl.PluralRules(language).resolvedOptions();
        for (const [key, text] of Object.entries(texts)) {
            const wanted = unique(holes(forms(en[key]).other)).filter(h => h !== '{n}');
            if (typeof text !== 'string') assert.deepStrictEqual(Object.keys(text).sort(), [...pluralCategories].sort(), `${language} ${key}`);
            for (const form of Object.values(forms(text))) {
                assert.ok(form.trim(), `${language} ${key}: empty`);
                assert.deepStrictEqual(unique(holes(form)).filter(h => h !== '{n}'), wanted, `${language} ${key}`);
                assert.ok(!form.includes('}{'), `${language} ${key}: the engine does not replace the second of {a}{b}`);
                // Filled in by studio-check.cjs as a value of a data source, never by page(): it is meant to be shown as text
                if (/^check\.[\w-]+\.(?:text|fix)$/.test(key)) continue;
                assert.deepStrictEqual(form.replace(/<\/?(?:code|strong)>/g, '').match(/<\/?[a-z]/gi), null, `${language} ${key}: a tag that is shown as text`);
            }
            if (typeof en[key] !== 'string') assert.ok(Object.values(forms(text)).every(f => /\{(?:n|lines)\}/.test(f)), `${language} ${key}: {n}`);
        }
    }
});

test('a Japanese text is Japanese', () => {
    // Names, and texts made only of values
    const same = Object.keys(ja).filter(k => !Object.values(forms(ja[k])).every(f => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(f)));
    assert.deepStrictEqual(same.sort(), ['common.documentationUrl', 'export.fileProblem', 'export.lastFiles', 'field.separator', 'gui.app', 'import.at', 'import.cellProblem',
        'import.withValue', 'lang', 'list.separator', 'mail.withDetail', 'publish.stepFailed', 'publish.stepWhy'].sort());
    // Words that the reader does not know (docs/ja/studio-terms.md has the ones to use)
    for (const [key, text] of Object.entries(ja)) for (const form of Object.values(forms(text))) assert.ok(!/エンティティ|スキーマ|キャッシュ|スキャフォールド|レンダリング/.test(form), `${key}: ${form}`);
});

test('there is no space after a Japanese counter', () => {
    // A value that ends with a counter ("2 件"), in the text or in a {hole} that the server fills with such a text
    const counted = /[\d}] ?(?:件|個|行|列|段|文字|つ|回|人)[目中]? +[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
    const filled = (text) => text.replace(/\{[\w.]+Text\}/g, '2 件');
    const bad = Object.entries(ja).flatMap(([key, text]) => Object.values(forms(text)).filter(form => counted.test(filled(form))).map(form => `${key}: ${form}`));
    // {backups.items.createdText} is a date
    assert.deepStrictEqual(bad.filter(b => !b.startsWith('backups.deleteAsk: ')), []);
    assert.ok(ja['sync.conflictAbout'].endsWith('ファイルに {sync.fileText}、データに {sync.dataText}あります。'));
    assert.ok(ja['sync.dataChangedAbout'].endsWith('ファイルに {sync.fileText}、データに {sync.dataText}あります。'));
    // On the screens, a count and a Japanese text side by side: {a.someText} {t.key}
    for (const file of SCREENS) assert.deepStrictEqual(read(file).match(/\{(?!t\.)[\w.]+Text\}\s+(?:\{t\.|[ぁ-んァ-ヶ一-龥])/g), null, file);
});

test('every text is used, and every text that is used is there', () => {
    const code = [...CODE, 'engine/server/studio-i18n/index.cjs'].map(read).join('\n'), html = SCREENS.map(read).join('\n');
    const used = new Set([...code.matchAll(/['"`]([a-z][A-Za-z]*(?:\.[A-Za-z][\w-]*)+)['"`]/g)].map(m => m[1]).filter(k => k in en));
    for (const [, key] of html.matchAll(/\{t\.([\w.-]+)\}/g)) { assert.ok(key in en && !/^check\..*\.(?:text|fix)$/.test(key), `${key} is on a screen`); used.add(key); }
    for (const [, key] of code.matchAll(/\b(?:t|i18n\.t)\('([\w.-]+)'/g)) if (key.includes('.')) assert.ok(key in en, `${key} is in the code`);
    // Keys made from a part: t(`export.fs.${...}`), and translateKnown('remote.')
    const parts = unique([...code.matchAll(/\bt\(`([\w.]+)\$\{/g), ...code.matchAll(/translateKnown\('([\w.]+)'/g), ...code.matchAll(/`((?:export|import|menu|settings|gui|choose)\.[\w.]*)\$\{/g)].map(m => m[1]));
    assert.deepStrictEqual(Object.keys(en).filter(k => !used.has(k) && !parts.some(p => k.startsWith(p))), []);
});

const NAMES = new Set(['Bracify Studio', 'Language / 言語', '| Bracify Studio', 'Language / 言語 | Bracify Studio', 'Gmail', 'iCloud Mail', 'SSL/TLS', 'STARTTLS', 'id']);
test('no text is written in the HTML of a screen', () => {
    const found = [];
    for (const file of SCREENS) {
        const { document, NodeFilter } = new JSDOM(read(file)).window;
        const say = (text, where) => {
            const rest = text.replace(/\{[^{}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
            if (/\p{L}/u.test(rest) && !NAMES.has(rest)) found.push(`${file} ${where}: ${rest}`);
        };
        const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            // <code>: a path or a value. (publicPerDay): the name of the setting in settings.json, for the docs
            if (/^(?:SCRIPT|STYLE|CODE)$/.test(node.parentElement.tagName) || /^\([a-z][A-Za-z]+\)$/.test(node.data.replace(/\{[^{}]*\}/g, '').trim())) continue;
            say(node.data, node.parentElement.tagName.toLowerCase());
        }
        for (const name of ['title', 'alt', 'aria-label', 'placeholder']) for (const el of document.querySelectorAll(`[${name}]`)) {
            if (name === 'placeholder' && /^(?:ubuntu|www\.example\.com|-----BEGIN OPENSSH PRIVATE KEY-----)$/.test(el.getAttribute(name))) continue; // what to type
            say(el.getAttribute(name), name);
        }
        for (const el of document.querySelectorAll('input[type=submit], input[type=button]')) say(el.value, 'value');
    }
    assert.deepStrictEqual(found, []);
});

test('no text is written in the code', () => {
    const found = [];
    // Not shown by Studio: what goes into the log, the mails to the visitors of a site, the pages of a site
    const other = /logger\(|\blog\(`\[|console\.|new Error\(|this\.log|\bwarn\(|assert|envProblem|subjectOf|A new submission|New submission|res\.(?:status|type|send)|throw problem\(|begin\(\(\) => restart|\.exec\(|\.all\(|\.run\(|_all\(|_get\(|_run\(/;
    for (const file of CODE) {
        const lines = read(file).replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' ')).split('\n');
        lines.forEach((line, i) => {
            if (/new UserError\(\s*[`'"]/.test(line)) found.push(`${file}:${i + 1} ${line.trim()}`);
            const code = line.replace(/(^|\s)\/\/ .*$/, '');
            if (other.test(code) || /server\/index\.cjs$/.test(file)) return;
            for (const [text] of code.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
                if (/(?:^.|\s)[A-Za-z']{2,}(?: [A-Za-z']{2,},?){2,}/.test(text) && !/\bSELECT\b|<[a-z]|\$HOME|^.use strict/.test(text)) found.push(`${file}:${i + 1} ${text}`);
            }
        });
    }
    const allowed = [
        /notify\.cjs:\d+ .*(?:We received your message|This is an automatic reply|We will get back|This address is send-only)/, // the auto-reply of a site
        /settings\.cjs:\d+ .*(?:not a JSON object|invalid value for|invalid adminPasswordHash)/, // the log of a site
        /process-manager\.cjs:\d+ 'Server ready at'/ // what the preview says when it is ready
    ];
    assert.deepStrictEqual(found.filter(f => !allowed.some(a => a.test(f))), []);
});

test('the names of docs/ja/studio-terms.md and docs/en/studio-terms.md are the names on the screens', () => {
    const table = (file, title) => read(file).split(`## ${title}\n`)[1].split('\n## ')[0].split('\n').filter(l => /^\| /.test(l) && !/^\|[-| ]+\|$/.test(l)).map(l => l.split('|').slice(1, 3).map(c => c.trim()));
    const rows = table('docs/ja/studio-terms.md', '画面とボタンの名前').filter(([a]) => !a.startsWith('日本語'));
    const pairs = Object.keys(en).map(k => [forms(ja[k]).other, forms(en[k]).other]);
    // One name in English, like a part of a text ("Back" of the menu and "← Back to Projects" are different ones)
    const split = (cell) => (cell === 'Language / 言語' ? [cell] : cell.split(' / '));
    let n = 0;
    for (const [jaCell, enCell] of rows) {
        const a = split(jaCell), b = split(enCell);
        assert.strictEqual(a.length, b.length, jaCell);
        a.forEach((name, i) => {
            n++;
            if (name === 'Language / 言語') return; // the same in every language, written on the screen itself
            const whole = pairs.some(([x, y]) => x === name && y === b[i]);
            assert.ok(whole || (b[i] === 'Kept in step' && pairs.some(([x, y]) => x.startsWith(name) && y.startsWith(b[i]))), `${name} / ${b[i]}`);
        });
    }
    assert.ok(n > 100, String(n));
    const other = fs.existsSync(path.join(ROOT, 'docs/en/studio-terms.md')) && read('docs/en/studio-terms.md');
    for (const [jaCell, enCell] of rows) assert.ok(other.includes(`| ${enCell} | ${jaCell} |`), `docs/en: ${enCell}`);
});

test('what a preview, a published site and a server write in English is known, so that Studio can translate it', () => {
    const feeds = read('engine/server/feeds.cjs');
    const said = [...feeds.matchAll(/(?:FeedError|Error|return|reject\(new \w+)\(?\s*([`'"])((?:The feed|Not an|Only http|A feed)(?:(?!\1).|\\.)*)\1/g)].map(m => m[2]);
    const echoed = [...read('engine/server/publish/scripts.cjs').matchAll(/echo "([A-Z][^\n]*?)" >&2/g)].map(m => m[1]);
    assert.ok(said.length >= 12, String(said.length));
    assert.ok(echoed.length >= 14, String(echoed.length));
    i18n.choose('ja');
    try {
        for (const [prefix, lines] of [['feed.error.', said], ['remote.', echoed]]) for (const line of lines) {
            const shown = line.replace(/\\\$\{[^}]*\}|\$\{[^}]*\}|\$\((?:[^()]|\([^()]*\))*\)|\$[A-Z]+/g, 'x').replace(/\\'/g, "'");
            const text = i18n.translateKnown(prefix, shown);
            assert.ok(text !== shown && /[ぁ-ん]/.test(text), `${prefix} ${shown}`);
        }
        assert.strictEqual(i18n.translateKnown('feed.error.', 'The feed answered 503'), 'エラーの返事がありました（503）');
        assert.strictEqual(i18n.translateKnown('feed.error.', 'getaddrinfo ENOTFOUND x'), 'getaddrinfo ENOTFOUND x');
        assert.strictEqual(i18n.translateKnown('feed.error.', "The feed's host {t.lang} $& is an internal address and is not fetched"), '{t.lang} $& は内部のアドレスなので、取得しません');
    } finally { reset(); }
});

test('t(): the plural forms, the numbers, and values that stay as they are', () => {
    assert.strictEqual(i18n.t('count.records', { n: 1 }), '1 record');
    assert.strictEqual(i18n.t('count.records', { n: 0 }), '0 records');
    assert.strictEqual(i18n.t('count.records', { n: 1200 }), '1,200 records');
    assert.throws(() => i18n.t('no.such.text'), /no\.such\.text/);
    assert.throws(() => i18n.t('constructor'), /constructor/);
    for (const language of ['en', 'ja']) {
        i18n.choose(language);
        const name = '{name} {t.lang} $& $1 <b>';
        assert.ok(i18n.t('folder.inside', { name }).includes(name), language);
        assert.strictEqual(i18n.t('folder.inside', { name }).split(name).length, 2);
    }
    assert.strictEqual(i18n.t('count.records', { n: 1200 }), '1,200 件');
    reset();
});

test('page(): the texts go in once, with only <code> and <strong> as tags', () => {
    const kept = '{project.name} {x} {t.no.such} {t.lang';
    assert.strictEqual(i18n.page(kept), kept);
    i18n.LANGUAGES.en.texts['test.markup'] = '<b>"a" & b</b> <code>{x}</code> <strong onclick="x">{t.lang}</strong>';
    try {
        assert.strictEqual(i18n.page('<p title="{t.test.markup}">'), '<p title="&lt;b&gt;&quot;a&quot; &amp; b&lt;/b&gt; <code>{x}</code> &lt;strong onclick=&quot;x&quot;&gt;{t.lang}</strong>">');
    } finally { delete i18n.LANGUAGES.en.texts['test.markup']; }
});

test('the language of the computer, and the one that was chosen', () => {
    for (const [tag, language] of [['ja-JP', 'ja'], ['ja', 'ja'], ['JA_jp', 'ja'], ['en-GB', 'en'], ['fr-FR', 'en'], ['', 'en'], [undefined, 'en'], ['constructor', 'en']]) assert.strictEqual(i18n.match(tag), language, String(tag));
    let changes = 0;
    i18n.setOnChange(() => { changes++; });
    try {
        i18n.setPcLanguage('ja-JP');
        assert.deepStrictEqual([i18n.current(), changes], ['ja', 1]);
        i18n.choose('ja');
        assert.deepStrictEqual([i18n.current(), changes], ['ja', 1]);
        i18n.setPcLanguage('en-US');
        assert.deepStrictEqual([i18n.current(), changes], ['ja', 1]);
        i18n.choose('toString');
        assert.deepStrictEqual([i18n.current(), changes], ['en', 2]);
        assert.deepStrictEqual(i18n.languages().map(l => [l.value, l.label, l.isSelected]), [['auto', 'Same as this computer', true], ['en', 'English', false], ['ja', '日本語', false]]);
    } finally { i18n.setOnChange(() => { }); reset(); }
});

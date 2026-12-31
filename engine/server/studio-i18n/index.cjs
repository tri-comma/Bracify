// The display language of Studio (#128) and its texts. A text is a string, or { one, other } for one that counts `n`
// (the forms of Intl.PluralRules); {name} in it takes a value. A new language: one more file here and one line in LANGUAGES.
// t() gives the language of the moment it is called, so a text is never kept in a constant. Only Studio sets a language: the
// CLI, a published site and the preview (a process of its own) always have English.
const LANGUAGES = {
    en: { name: 'English', texts: require('./en.cjs') },
    ja: { name: '日本語', texts: require('./ja.cjs') }
};
const CONFIG = 'studio_language'; // in the config table of Studio's own data.db; no row: the language of the computer

let pc = 'en', chosen = 'auto', onChange = () => { };

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// The language for a tag of the system (ja-JP); English when it is not one of ours
const match = (tag) => {
    const l = String(tag || '').toLowerCase().split(/[-_]/)[0];
    return hasOwn(LANGUAGES, l) ? l : 'en';
};
const current = () => (chosen === 'auto' ? pc : chosen);
const isChoice = (value) => typeof value === 'string' && (value === 'auto' || hasOwn(LANGUAGES, value));

const lookup = (key) => {
    const { texts } = LANGUAGES[current()];
    if (hasOwn(texts, key)) return texts[key];
    if (hasOwn(LANGUAGES.en.texts, key)) return LANGUAGES.en.texts[key];
    throw new Error(`Unknown text: ${key}`);
};
// Values go in once, and as they are: a { } or a $& in a value is not expanded
const fill = (text, params) => text.replace(/\{(\w+)\}/g, (m, k) => (hasOwn(params, k) ? String(params[k]) : m));
const number = (n) => n.toLocaleString(current());
// params.n decides the form of a text that counts, and is shown with number()
const t = (key, params = {}) => {
    const text = lookup(key);
    const values = typeof params.n === 'number' ? { ...params, n: number(params.n) } : params;
    if (typeof text === 'string') return fill(text, values);
    const form = new Intl.PluralRules(current()).select(params.n);
    return fill(hasOwn(text, form) ? text[form] : text.other, values);
};

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
// {t.key} in the HTML of a Studio screen, replaced as the file is read, before the engine: the { } that a text has itself is then
// handled (and its value escaped) by the engine like one written in the file. Of the tags, only <code> and <strong> stay tags.
const page = (html) => html.replace(/\{t\.([\w.-]+)\}/g, (m, key) => {
    if (!hasOwn(LANGUAGES.en.texts, key)) return m;
    const text = lookup(key);
    if (typeof text !== 'string') return m;
    return text.replace(/[&<>"]/g, c => ESCAPES[c]).replace(/&lt;(\/?(?:code|strong))&gt;/g, '<$1>');
});

// A line that another process or a server wrote in English from our own texts: in the current language when a whole text of
// that prefix is the line, and as it is otherwise. Such a text has at most one value.
const translateKnown = (prefix, line) => {
    if (current() === 'en' || typeof line !== 'string') return line;
    for (const [key, text] of Object.entries(LANGUAGES.en.texts)) {
        if (!key.startsWith(prefix) || typeof text !== 'string') continue;
        const at = text.match(/\{(\w+)\}/);
        if (!at) { if (line === text) return t(key); continue; }
        const before = text.slice(0, at.index), after = text.slice(at.index + at[0].length);
        if (line.length >= before.length + after.length && line.startsWith(before) && line.endsWith(after)) return t(key, { [at[1]]: line.slice(before.length, line.length - after.length) });
    }
    return line;
};

const languages = () => [{ value: 'auto', label: t('language.auto') }, ...Object.entries(LANGUAGES).map(([value, { name }]) => ({ value, label: name }))]
    .map(l => ({ ...l, isSelected: l.value === chosen }));

const change = (fn) => {
    const before = current();
    fn();
    if (current() !== before) onChange();
};
const setPcLanguage = (tag) => change(() => { pc = match(tag); });
// 'auto' or a language; anything else counts as 'auto'
const choose = (value) => change(() => { chosen = isChoice(value) ? value : 'auto'; });
// fn() with the texts of one language, for a page of a site (#112). fn must not be async: the language is one for the whole process.
const within = (language, fn) => {
    const before = chosen;
    chosen = language;
    try { return fn(); } finally { chosen = before; }
};
const setOnChange = (fn) => { onChange = fn; };

// The saved choice. A failure is thrown: the caller goes on with the language of the computer.
const load = async (db) => {
    const row = await db.transaction(a => a._get('SELECT value FROM config WHERE name = ?', [CONFIG]));
    choose(row ? row.value : 'auto');
};
const save = async (db, value) => {
    await db.transaction(a => (value === 'auto' ? a._run('DELETE FROM config WHERE name = ?', [CONFIG]) : a._run('INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)', [CONFIG, value])));
    choose(value);
};

module.exports = { t, number, page, translateKnown, languages, match, current, isChoice, setPcLanguage, choose, within, setOnChange, load, save, LANGUAGES };

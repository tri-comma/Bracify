// Studio's check of the HTML of a project (#130, docs/ja/studio.md "チェック"): which files are looked at, each page put together by
// the engine itself, and what was found put into one list. Runs in worker.cjs. Reads files only, and only inside the project.
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const parse5 = require('parse5');
const Bracify = require('../../lib/engine.cjs');
const { walkHtml, scanProjectWriteSchema } = require('../schema-scanner.cjs');
const { locate, isMissing } = require('../public-path.cjs');
const { levelOf } = require('../access-meta.cjs');
const settings = require('../settings.cjs');
const ownership = require('../ownership.cjs');
const { scan, namesOf, checkSyntax } = require('../project-code.cjs');
const { AT, INC, ORIGIN, isNear, checkPage } = require('./rules.cjs');

const LIMITS = { files: 1000, bytes: 1024 * 1024, dataBytes: 5 * 1024 * 1024, records: 5000, items: 200, skipped: 20, text: 80 };
const INCLUDES_PER_PAGE = 500, INCLUDE_DEPTH = 32; // of the engine: what is beyond is left out of a page
// In a part, these are only wrong when no page that uses the part has the data: a layout may show a list that only one page loads
const ON_ALL_PAGES = new Set(['list-name', 'scope-name', 'if-name', 'source-order']);

const isElement = (node) => !!node.tagName;
const attrOf = (node, name) => (node.attrs.find(a => a.name === name) || {}).value;
// The elements of a file as they are written, without the content of <template>
const elementsOf = (root) => {
    const out = [], stack = [root];
    while (stack.length) {
        const node = stack.pop();
        if (isElement(node)) out.push(node);
        for (let i = (node.childNodes || []).length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
    return out;
};
const parse = (html, isPart) => parse5[isPart ? 'parseFragment' : 'parse'](html, { sourceCodeLocationInfo: true, scriptingEnabled: false });
// Where the start tag of an element is written; -1 for one that the parser added
const startOf = (html, node) => {
    const at = node.sourceCodeLocation ? node.sourceCodeLocation.startOffset : -1;
    return at >= 0 && html.slice(at, at + 1 + node.tagName.length).toLowerCase() === `<${node.tagName.toLowerCase()}` ? at : -1;
};
// For the screen: no control characters, not too long
const shown = (value) => {
    if (Array.isArray(value)) return value.slice(0, 20).map(shown);
    const chars = Array.from(String(value).slice(0, 400).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')); // eslint-disable-line no-control-regex
    return chars.length > LIMITS.text ? chars.slice(0, LIMITS.text).join('') + '…' : chars.join('');
};

class Project {
    // database: what studio-check.cjs read from data.db: { failed, isRouted, entities: { name: { count, isSingle, isUnreadable, fields } } }
    constructor(root, database, limits) {
        this.root = root;
        this.database = database;
        this.limits = { ...LIMITS, ...limits };
        this.items = new Map(); // key -> what was found
        this.visits = new Map(); // element of a part -> how often a page had it
        this.skipped = new Map();
        this.names = []; // the number of a file in the marks -> its path
        this.numbers = new Map();
        this.reads = new Map();
        this.includes = new Map();
        this.marked = new Map(); // the parts, with their marks
        this.trees = new Map(); // the last files that a line was looked up in
        this.contents = new Map(); // mark of an element with an include -> its data-t-content children
        this.data = new Map();
        this.mock = new Set();
        this.forms = null;
        this.access = null; // the same, for what it says about who may see and change data: also with a folder that cannot be read
        this.code = scan(this.root); // the code of the project (#109): looked at, never run
        this.coded = this.code.hasCode ? namesOf(this.code) : { hooks: [], sources: [] };
        this.usesMembers = !!settings.effective(this.root).members;
        this.isWhole = true; // whether every file and page could be looked at
        if (database.failed) this.skip('database');
    }

    skip(reason, file = '') {
        this.skipped.set(`${reason} ${file}`, { reason, file: shown(file) });
    }
    skipFile(reason, file) {
        this.skip(reason, file);
        this.isWhole = false;
    }

    // --- Reading ---

    // { state: 'ok' | 'missing' | 'refused' | 'size' | 'unread', text, rel }
    read(relPath, { max = this.limits.bytes, isInclude = false } = {}) {
        try {
            if (isInclude && !Bracify.isSafeIncludePath(relPath)) return { state: 'refused' };
            const found = locate(this.root, relPath);
            if (!found) return { state: found === false ? 'refused' : 'missing' };
            if (isInclude && found.segments.some(s => s.toLowerCase() === '_sys')) return { state: 'refused' };
            const rel = found.segments.join('/'), stat = fs.statSync(found.file);
            if (!stat.isFile()) return { state: 'refused', rel }; // a folder, or a pipe that would never end
            if (stat.size > max) return { state: 'size', rel };
            return { state: 'ok', rel, text: fs.readFileSync(found.file, 'utf-8').replace(/^\uFEFF/, '') };
        } catch (e) {
            return { state: isMissing(e) ? 'missing' : 'unread', rel: relPath };
        }
    }

    exists(relPath) {
        try { return !!locate(this.root, relPath); } catch (e) { return true; }
    }

    // A data-t-include: { state, rel, slots: the names of its data-t-content }
    include(value) {
        if (!this.includes.has(value)) {
            const { state, rel, text } = this.read(value, { isInclude: true });
            const part = { state, rel, slots: new Set() };
            if (state === 'ok') {
                const elements = elementsOf(parse(text, true));
                part.slots = new Set(elements.map(n => attrOf(n, 'data-t-content')).filter(v => v !== undefined));
                if (!this.marked.has(rel)) this.marked.set(rel, this.mark(rel, text, elements));
            } else if (state === 'size' || state === 'unread') this.skipFile(state, rel);
            this.includes.set(value, part);
        }
        return this.includes.get(value);
    }

    // The JSON of a data file: { state, value }
    json(rel) {
        const { state, text } = this.read(rel, { max: this.limits.dataBytes });
        if (state === 'missing') return { state };
        try {
            if (state === 'ok') return { state, value: JSON.parse(text) };
        } catch (e) { /* not JSON */ }
        this.skip('data', rel);
        return { state: 'unread' };
    }

    // What is saved for an entity: { isKnown, isSingle, count, fields }
    dataOf(entity) {
        if (!this.data.has(entity)) {
            const file = this.json(`_sys/data/${entity}.json`), stored = Object.hasOwn(this.database.entities, entity) ? this.database.entities[entity] : null;
            const records = file.value === undefined ? [] : [].concat(file.value);
            const fields = new Set(stored ? stored.fields : []);
            if (records.length <= this.limits.records) for (const r of records) if (r && typeof r === 'object') for (const k of Object.keys(r)) fields.add(k);
            this.data.set(entity, {
                isKnown: file.state !== 'unread' && !this.database.failed && !this.database.isRouted && !(stored && stored.isUnreadable),
                isSingle: (file.state === 'ok' && !Array.isArray(file.value)) || !!(stored && stored.isSingle),
                count: Math.max(records.length, stored ? stored.count : 0), fields
            });
        }
        return this.data.get(entity);
    }

    mayBeSingle(entity) {
        const { isKnown, isSingle } = this.dataOf(entity);
        return isSingle || !isKnown;
    }

    // Every field of an entity, in its records and in the forms; null when they are not all known, or there is no record yet
    fieldsOf(entity) {
        // Code may give other fields than those that are saved
        if (this.coded.sources.includes(entity) || this.coded.hooks.includes(entity)) return null;
        const data = this.dataOf(entity);
        if (!this.forms || !data.isKnown || !data.count || data.count > this.limits.records) return null;
        if (!data.all) {
            const names = (this.forms.nameForms.get(entity) || []).flatMap(f => [...f.fields.keys(), ...f.secret, ...(f.secretOutside || []), ...f.entries.choices, ...f.entries.texts, ...f.dynamicParts]);
            data.all = { isWhole: !names.some(n => n.includes('{')), fields: new Set([...data.fields, ...names.map(n => n.split(/[.[]/)[0])]) };
        }
        return data.all.isWhole ? data.all.fields : null;
    }

    // --- The files ---

    // Writes into every start tag where it is, so that an element of the page put together can be found in its file
    mark(rel, html, elements) {
        if (!this.numbers.has(rel)) { this.numbers.set(rel, this.names.length); this.names.push(rel); }
        const places = new Map();
        for (const node of elements) { const at = startOf(html, node); if (at >= 0) places.set(at, node); }
        let out = '', last = 0;
        for (const at of Array.from(places.keys()).sort((a, b) => a - b)) {
            const node = places.get(at), end = at + 1 + node.tagName.length, include = attrOf(node, 'data-t-include');
            out += `${html.slice(last, end)} ${AT}="${this.numbers.get(rel)}:${at}"`;
            if (include && include.trim() && !include.includes('{')) {
                out += ` ${INC}="${include.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
                const contents = node.childNodes.filter(n => isElement(n) && attrOf(n, 'data-t-content') !== undefined);
                if (contents.length) this.contents.set(`${this.numbers.get(rel)}:${at}`, contents.map(n => ({ name: attrOf(n, 'data-t-content'), at: `${this.numbers.get(rel)}:${startOf(html, n)}` })));
            }
            last = end;
        }
        return out + html.slice(last);
    }

    contentsOf(at) { return this.contents.get(at) || []; }
    fileOf(at) { return this.names[at.slice(0, at.indexOf(':'))]; }

    // The files, and which of them are pages
    collect() {
        let unreadFolders = 0;
        const options = { dots: [], htm: [], onError: (e, dir) => { unreadFolders++; this.skipFile('unread', this.relOf(dir) || '.'); } };
        const all = walkHtml(this.root, options).map(f => this.relOf(f)).sort();
        const files = all.slice(0, this.limits.files);
        if (all.length > files.length) { this.skip('files', String(all.length - files.length)); this.isWhole = false; }
        const included = new Set(), pages = [];
        this.openFolders = []; // of the includes with a { }: any file there may be a part of any page
        for (const rel of files) {
            const { state, text } = this.read(rel);
            if (state !== 'ok') { if (state !== 'missing') this.skipFile(state === 'size' ? 'size' : 'unread', rel); continue; }
            const tree = parse(text, false);
            for (const node of elementsOf(tree)) {
                const value = attrOf(node, 'data-t-include');
                if (!value) continue;
                if (value.includes('{')) this.openFolders.push(Bracify.normalizeIncludePath(Bracify.literalFolder(value)));
                else included.add(Bracify.normalizeIncludePath(value)).add(this.include(value).rel);
            }
            const isPage = tree.childNodes.some(n => n.nodeName === '#documentType') || elementsOf(tree).some(n => ['html', 'head', 'body'].includes(n.tagName) && startOf(text, n) >= 0);
            if (isPage && !rel.split('/').some(s => s.startsWith('_'))) pages.push(rel);
        }
        const isLarge = (f) => { try { return fs.statSync(f).size > this.limits.bytes; } catch (e) { return false; } };
        const areSmall = ![...options.dots, ...options.htm].some(isLarge);
        this.canReadForms = this.isWhole && areSmall;
        this.canReadAccess = areSmall && unreadFolders > 0 && this.skipped.size === unreadFolders;
        return pages.filter(rel => !included.has(rel) && !included.has(Bracify.normalizeIncludePath(rel)) && !this.openFolders.some(folder => folder && this.isUnder(rel, folder)));
    }

    relOf(file) { return path.relative(this.root, file).split(path.sep).join('/'); }
    isUnder(rel, folder) { return !folder || Bracify.normalizeIncludePath(rel).startsWith(`${folder}/`); }

    // What the forms of the project say about its data. Without it, the rules that need it are left out.
    async readForms() {
        const resolve = (value) => {
            const { state, text } = this.read(value, { isInclude: true });
            if (state === 'size' || state === 'unread') throw Object.assign(new Error('cannot be read'), { projectFile: value });
            return state === 'ok' ? text : state === 'refused' ? '' : null;
        };
        try {
            if (this.canReadForms) this.forms = await scanProjectWriteSchema(this.root, resolve);
            else this.skip('forms');
            this.access = this.forms || (this.canReadAccess ? await scanProjectWriteSchema(this.root, resolve) : null);
        } catch (e) { this.skip('forms', e.projectFile); }
    }

    // The level that limits the data of an entity (see accessOf in ownership.cjs), '' when that is not known
    readLevel(entity) {
        return this.access ? ownership.accessOf(this.access, entity, { usesMembers: this.usesMembers }).level : '';
    }

    readMock() {
        const { state, value } = this.json('mock-data.json');
        if (value && typeof value === 'object') this.mock = new Set(Object.keys(value));
        this.isMockUnread = state === 'unread';
    }

    // The code (docs/ja/hooks.md): allowed is the fingerprint that the user allowed
    checkCode(allowed) {
        const { hasCode, files, unused, problems, hash } = this.code;
        if (!hasCode) return;
        const add = (rule, level, file, params = {}, line = 1, reason = null) => this.items.set(`${rule}|${file}|${Object.values(params)}`, { rule, level, file, line, pages: new Set(), isPart: false, isHeld: false, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, shown(v)])), reason });
        for (const file of files) {
            const wrong = checkSyntax(file);
            if (wrong) add('code-syntax', 'error', '_sys/' + file.path, { message: wrong.message }, wrong.line || 1);
        }
        for (const folder of ['hooks', 'sources']) if (problems[folder]) add('code-unused', 'warning', '_sys/' + folder, {}, 1, problems[folder]);
        for (const u of unused) add('code-unused', 'warning', '_sys/' + u.path, {}, 1, u.reason);
        if (!problems.hooks && !problems.sources && hash !== allowed) add('code-blocked', 'warning', files.length ? '_sys/' + files[0].path : '_sys/' + unused[0].path);
        for (const name of this.coded.sources) if (this.dataOf(name).count) add('code-data', 'warning', `_sys/sources/${name}.cjs`, { name });
    }

    // --- What was found ---

    // where: { attr } or { text }, what is wrong in the element
    lineOf(at, where) {
        const rel = this.fileOf(at), offset = Number(at.slice(at.indexOf(':') + 1));
        if (!this.trees.has(rel)) {
            const { text = '' } = this.read(rel), starts = [0];
            for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
            const nodes = new Map();
            for (const isPart of [true, false]) for (const n of elementsOf(parse(text, isPart))) nodes.set(startOf(text, n), n);
            if (this.trees.size >= 4) this.trees.delete(this.trees.keys().next().value);
            this.trees.set(rel, { text, starts, nodes });
        }
        const { text, starts, nodes } = this.trees.get(rel), node = nodes.get(offset);
        let from = Math.max(offset, 0);
        if (node) {
            const l = node.sourceCodeLocation, attr = l.attrs && l.attrs[where.attr];
            if (attr) from = attr.startOffset;
            else if (where.text) {
                const found = text.indexOf(where.text, (l.startTag || l).endOffset);
                if (found >= 0 && found < l.endOffset) from = found;
            }
        }
        let low = 0, high = starts.length - 1;
        while (low < high) { const mid = (low + high + 1) >> 1; if (starts[mid] <= from) low = mid; else high = mid - 1; }
        return low + 1;
    }

    add(page, rule, level, at, id, params, where, visit) {
        const key = `${rule}|${at}|${id}`;
        let item = this.items.get(key);
        if (!item) {
            const file = this.fileOf(at), isPart = file !== page.rel;
            item = {
                rule, level, file, visit: null, line: this.lineOf(at, where), pages: new Set(), at, isPart, count: 0, isHeld: isPart && ON_ALL_PAGES.has(rule),
                params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, shown(v)]))
            };
            this.items.set(key, item);
        }
        if (level === 'error') item.level = level;
        item.pages.add(page.rel);
        // Once for each time a page has the element, to compare with this.visits
        if (!visit || item.visit !== visit) item.count++;
        item.visit = visit;
    }

    // Whether what was found in a part is wrong on every page that has the part
    isEverywhere(item) {
        return this.isWhole && item.count === this.visits.get(item.at) && !this.openFolders.some(folder => this.isUnder(item.file, folder));
    }

    // The result up to now. isDone: every page was looked at
    snapshot(isDone) {
        const items = Array.from(this.items.values()).filter(i => !i.isHeld || (isDone && this.isEverywhere(i)));
        const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
        items.sort((a, b) => order(a.level, b.level) || order(a.file, b.file) || a.line - b.line || order(a.rule, b.rule));
        const errorCount = items.filter(i => i.level === 'error').length;
        return {
            isDone, errorCount, warningCount: items.length - errorCount,
            items: items.slice(0, this.limits.items).map(({ rule, level, file, line, params, pages, isPart, reason }) => ({
                ...(reason ? { reason: { key: reason.key, params: reason.params } } : {}),
                rule, level, file: shown(file), line, params, pages: isPart ? Array.from(pages).slice(0, 3).map(shown) : [], pageCount: isPart ? pages.size : 0
            })),
            skipped: Array.from(this.skipped.values()).slice(0, this.limits.skipped), skippedCount: this.skipped.size
        };
    }
}

// A page put together, and what the rules ask about it
class Page {
    constructor(project, rel, doc, isCut) {
        Object.assign(this, { project, rel, doc });
        this.top = (doc.head && doc.head.getAttribute(AT)) || (doc.documentElement.getAttribute(AT)) || `${project.numbers.get(rel)}:0`;
        this.known = new Set(['_sys', ...project.mock]); // the names of data up to the element that is looked at
        this.sources = new Map(); // every name of the page -> its hrefs
        for (const el of doc.querySelectorAll('[data-t-source]')) {
            const name = el.getAttribute('data-t-source');
            if (!this.sources.has(name)) this.sources.set(name, []);
            this.sources.get(name).push(el.getAttribute('href') || '');
        }
        this.entities = new Set(Array.from(this.sources.values()).flat().map(h => (/_sys[\\/]data[\\/]([\w-]+)\.json/.exec(h) || [])[1]));
        this.listNames = new Set();
        this.likes = new Map();
        this.unknownHoles = 0;
        this.unknownLists = 0;
        this.scripts = Array.from(doc.querySelectorAll('script[src]'));
        const inline = Array.from(doc.querySelectorAll('script:not([src])')).filter(s => !/json/i.test(s.getAttribute('type') || ''));
        this.hasOwnScript = inline.some(s => s.textContent.trim()) || this.scripts.some(s => !/(?:^|\/)bracify\.js(?:[?#]|$)/i.test(s.getAttribute('src')));
        // Some of the page is not known: a path that the visitor or the data decides, or an include that is not there
        this.isOpen = isCut || !!doc.querySelector('[data-t-include]') || Array.from(doc.querySelectorAll(`[${INC}]`)).some(el => project.include(el.getAttribute(INC)).state !== 'ok');
        this.isClosed = this.isOpen || project.isMockUnread || inline.some(s => s.textContent.includes('__BRACIFY_DATA__')); // names are not judged
        this.isProtected = Array.from(doc.querySelectorAll('meta[name][content]')).some(m => m.getAttribute('name').trim().toLowerCase() === 'bracify-access' && levelOf(m.getAttribute('content')) === 'admin');
        this.isErrorPage = /^(?:404|500)\.html$/i.test(rel); // shown under any address
        const base = doc.querySelector('base[href]'), own = `${ORIGIN}/${rel.split('/').map(encodeURIComponent).join('/')}`;
        this.hasBase = !!base;
        this.base = base ? this.urlOf(base.getAttribute('href'), own) : new URL(own);
        this.isBaseOpen = !this.base || (this.hasBase && base.getAttribute('href').includes('{'));
        this.outside = Array.from(doc.querySelectorAll('[form]'));
    }

    urlOf(value, base) { try { return new URL(value, base); } catch (e) { return null; } }
    // The path of an address on the same site, null for another one
    resolve(value) {
        const url = this.urlOf(value, this.base);
        if (!url || url.origin !== ORIGIN) return null;
        try { return decodeURIComponent(url.pathname); } catch (e) { return null; }
    }

    isInPart(at) { return this.project.fileOf(at) !== this.rel; }
    visit(at) { if (this.isInPart(at)) this.project.visits.set(at, (this.project.visits.get(at) || 0) + 1); }
    // el: an element, or { at, visit } (the ctx of the walk)
    add(rule, level, el, id, params, where) {
        for (let up = el; !el.at && up; up = up.parentElement) if (up.hasAttribute(AT)) { el = { at: up.getAttribute(AT) }; break; }
        this.project.add(this, rule, level, el.at || this.top, id, params, where, el.visit);
    }

    // A name with dots may itself be the name of a source
    isKnown(name) { return this.has(this.known, name); }
    has(names, name) {
        for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) if (names.has(name.slice(0, dot))) return true;
        return names.has(name);
    }
    missing(name, ctx) {
        const root = name.split('.')[0];
        if (this.isClosed || ctx.inScope || ctx.isGone || this.isKnown(name) || (ctx.muted && ctx.muted.has(root))) return null;
        return { root, later: this.has(this.sources, name), like: this.like(root) };
    }
    like(root) {
        const key = `${root} ${this.listNames.size}`;
        if (!this.likes.has(key)) this.likes.set(key, [...this.sources.keys(), ...this.listNames].find(n => n !== root && isNear(n, root)) || '');
        return this.likes.get(key);
    }

    inputsFor(form) { const id = form.getAttribute('id'); return id ? this.outside.filter(el => el.getAttribute('form') === id) : []; }
    // The names of the text inputs of the forms that search
    searchInputs() {
        if (!this.searches) {
            const forms = Array.from(this.doc.querySelectorAll('form')).filter(f => !/^\s*(?:post|dialog)\s*$/i.test(f.getAttribute('method') || ''));
            const isText = (el) => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(?:|text|search)$/i.test((el.getAttribute('type') || '').trim()));
            this.searches = new Set(forms.flatMap(f => [...f.querySelectorAll('input, textarea'), ...this.inputsFor(f)]).filter(isText).map(el => el.getAttribute('name')));
        }
        return this.searches;
    }
    // What to write for bracify.js in the file of an element
    scriptPath(at) { return this.hasBase || (at && this.isInPart(at)) ? '/bracify.js' : `${'../'.repeat(this.rel.split('/').length - 1)}bracify.js`; }
}

async function checkFile(project, rel) {
    const { state, text } = project.read(rel);
    if (state === 'missing') return;
    if (state !== 'ok') return project.skipFile('unread', rel);
    const dom = new JSDOM(project.mark(rel, text, elementsOf(parse(text, false))), { virtualConsole: new VirtualConsole() });
    try {
        const doc = dom.window.document;
        let count = 0;
        const includeResolver = async (value) => { count++; const part = project.include(value); return part.state === 'ok' ? project.marked.get(part.rel) : null; };
        await new Bracify.Engine({ includeResolver, dataFetcher: async () => null }).processElement(doc.documentElement, {}, { processBindings: false });
        let isCut = count >= INCLUDES_PER_PAGE;
        if (count >= INCLUDE_DEPTH) for (const el of doc.querySelectorAll(`[${INC}]`)) {
            let depth = 0;
            for (let up = el; up; up = up.parentElement) if (up.hasAttribute(INC)) depth++;
            if (depth > INCLUDE_DEPTH) isCut = true;
        }
        checkPage(new Page(project, rel, doc, isCut));
    } finally { dom.window.close(); }
}

// onSnapshot(result): what was found up to now, before each page, unless making these takes more than
// a small part of the time. Resolves the whole result.
async function check(root, { database = { failed: false, entities: {} }, limits = {}, allowed = null, onSnapshot = () => { } } = {}) {
    const project = new Project(path.resolve(root), database, limits);
    const pages = project.collect();
    project.readMock();
    await project.readForms();
    project.checkCode(allowed);
    let next = 0;
    for (const rel of pages) {
        const from = performance.now();
        if (from >= next) { onSnapshot(project.snapshot(false)); next = performance.now() + 10 * (performance.now() - from); }
        try { await checkFile(project, rel); } catch (e) { project.skipFile('page', rel); } // nested too deep, for one
    }
    return project.snapshot(true);
}

module.exports = { check, LIMITS };

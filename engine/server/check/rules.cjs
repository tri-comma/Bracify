// The rules of Studio's check of the HTML (#130, docs/ja/studio.md "チェック"). They look at one page after the engine put its
// includes together, and judge names, conditions and paths the way the engine does. What is not certain is a warning or left out:
// an error in correct HTML is worse than a mistake that is not found.
const Bracify = require('../../lib/engine.cjs');
const { entityFromHref, isValidEntityName, formKind, takesVisitorData, readLevelOf, readTarget } = require('../schema-scanner.cjs');
const { VALID_HREF } = require('../ssr-data.cjs');
const { isFeedHref } = require('../feeds.cjs');
const { levelOf } = require('../access-meta.cjs');
const { isRecorded } = require('../ownership.cjs');

const AT = 'data-check-at'; // on every element: where it is written, "<file>:<position>"
const INC = 'data-check-inc'; // on an element with a fixed data-t-include: its path (the engine takes the attribute itself off)
const ORIGIN = 'http://site.invalid';
const PATH_RE = /^[\p{L}_$][\p{L}\p{N}_$-]*(?:\.[\p{L}\p{N}_$-]+)*$/u;
const NOT_BOUND = new Set(['data-t-if', 'data-t-list', 'data-t-scope', 'data-t-include', 'data-t-content', AT, INC]);
const OPERATORS = [':ne=', ':gte=', ':lte=', ':gt=', ':lt=', '=']; // in the order of the engine
const HOLE = '\u0001'; // a { } in a condition or a path

const hasBrace = (s) => /[{}]/.test(s);
const lower = (el, name) => (el.getAttribute(name) || '').trim().toLowerCase();

// --- Names that look alike ---
const singular = (s) => s.replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
// Whether one is a likely slip of the other: upper / lower case, one and many, or one or two letters (swapped ones count as one)
const isNear = (a, b) => {
    a = a.toLowerCase(); b = b.toLowerCase();
    if (a === b) return true;
    const shorter = Math.min(a.length, b.length);
    if (shorter < 4) return false;
    if (singular(a) === singular(b)) return true;
    const max = shorter < 8 ? 1 : 2;
    if (Math.abs(a.length - b.length) > max || a.length > 60) return false;
    let before = [], row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) {
            next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
        }
        before = row; row = next;
    }
    return row[b.length] <= max;
};

// The { } of a text that the engine replaces: { match, key, pipeExpr }
const holesOf = (text) => (text && text.includes('{') && !Bracify.hasNestedPlaceholder(text) ? Bracify.scanPlaceholders(text).filter(p => typeof p !== 'string') : []);

// --- Names of data. page.missing(path, ctx): null for a name that the page has (or that cannot be judged), else { root, like, later } ---

// A part shows something behind a data-t-if: the pages without the data may be those where it is hidden, which only the visit decides
const mayBeHidden = (page, ctx) => ctx.hasIf && page.isInPart(ctx.at);

// {article.title}: stays on the page as it is written, or is empty inside a list
function name(page, hole, ctx, where) {
    const key = hole.key.trim(), isSum = Bracify.isArithmeticExpression(key);
    if (key.startsWith('?')) return;
    const paths = isSum ? (Bracify.tokenizeArithmetic(key) || []).filter(t => t.type === 'ident').map(t => t.value) : [key];
    for (const path of paths) {
        if (!PATH_RE.test(path)) continue;
        const isSample = ctx.code && !ctx.inList;
        if (!isSample && !ctx.isGone && !ctx.inScope && !page.isKnown(path)) page.unknownHoles++;
        const m = page.missing(path, ctx);
        if (!m || isSample) continue;
        const isWord = !path.includes('.') && !hole.pipeExpr; // {title}: outside of a list it may just be a text
        const isEmpty = ctx.inList && !isSum;
        const isError = (isEmpty || (m.like && !isWord)) && !mayBeHidden(page, ctx);
        const inList = ctx.list && !isSum && !path.includes('.') ? `${ctx.list}.${path}` : ''; // what it should have been
        if (m.later) sourceOrder(page, m, ctx, where);
        else if (isEmpty || m.like || !isWord) page.add('name', isError ? 'error' : 'warning', ctx, m.root, { raw: hole.match, name: m.root, like: m.like, inList }, where);
    }
}

function sourceOrder(page, m, ctx, where, level = 'warning') {
    page.add('source-order', level, ctx, m.root, { name: m.root }, where);
}

function listName(page, value, ctx) {
    const m = !hasBrace(value) && page.missing(value, ctx);
    if (!m) return;
    if (m.later) sourceOrder(page, m, ctx, { attr: 'data-t-list' }, 'error');
    // In a scope without data (a form for a new record) the list may be a field of the record: it is just not shown
    else page.add('list-name', ctx.isScopeMissing ? 'warning' : 'error', ctx, m.root, { attr: 'data-t-list', value, name: m.root, like: m.like }, { attr: 'data-t-list' });
}

// Called after the content: a form for a new record may have a scope without data, which is only wrong when a { } inside needs it.
// A list that needs it is just not shown (onlyLists)
function scopeName(page, value, m, ctx, onlyLists) {
    if (m.later) sourceOrder(page, m, ctx, { attr: 'data-t-scope' });
    else page.add('scope-name', onlyLists || mayBeHidden(page, ctx) ? 'warning' : 'error', ctx, m.root, { attr: 'data-t-scope', value, name: m.root, like: m.like }, { attr: 'data-t-scope' });
}

// The parts of a condition as the engine reads them: { key, op, value }, every { } as HOLE
const conditionsOf = (text) => text.replace(/\{[^{}]*\}/g, HOLE).split(/\s+/).filter(Boolean).map(c => {
    const op = OPERATORS.find(o => c.includes(o));
    return op ? { key: c.slice(0, c.indexOf(op)), op, value: c.slice(c.indexOf(op) + op.length) } : { key: c, op: '', value: '' };
});
// Whether it is always false, or always true, whatever the data
const isBadCondition = ({ key, op, value }) => {
    const not = key.startsWith('!'), field = not ? key.slice(1) : key;
    if (!field || field.endsWith('!') || /[<>&|]/.test(field)) return true;
    if (op === '=' && (/:[a-z]+$/i.test(field) || value.startsWith('='))) return true;
    if (!not || !op) return false;
    return (op === '=' || op === ':ne=') && (value !== '' && !value.split(',').some(v => v === 'true' || v === 'false' || v.includes(HOLE)));
};

function ifFormat(page, text, conditions, ctx) {
    if (!conditions.some(isBadCondition)) return false;
    page.add('if-format', 'error', ctx, '', { value: text }, { attr: 'data-t-if' });
    return true;
}

function ifName(page, text, conditions, ctx) {
    for (const { key } of conditions) {
        const not = key.startsWith('!'), path = not ? key.slice(1) : key;
        const m = PATH_RE.test(path) && page.missing(path, ctx);
        if (!m) continue;
        if (m.later) sourceOrder(page, m, ctx, { attr: 'data-t-if' });
        else if (!not || m.like) page.add('if-name', 'warning', ctx, m.root, { attr: 'data-t-if', value: text, name: m.root, like: m.like }, { attr: 'data-t-if' });
    }
}

// Whether a name without data makes the engine take the element out, so that nothing inside it matters
const isRemoved = (page, conditions, ctx) => !page.isClosed && !ctx.inScope && conditions.some(({ key, op, value }) =>
    PATH_RE.test(key) && op !== ':ne=' && !(op === '=' && value.split(',').includes('')) && !page.isKnown(key));

// A field that no record and no form has. default / ternary: the author expects that it may be missing.
function fieldName(page, hole, ctx, where) {
    const key = hole.key.trim(), [root, field] = key.split('.');
    if (page.isClosed || ctx.inScope || !field || !PATH_RE.test(key) || (ctx.muted && ctx.muted.has(root))) return;
    if (/^_|^\d+$|^(?:length|id|parent|children)$/.test(field)) return;
    if (hole.pipeExpr && Bracify.parsePipes(hole.pipeExpr).some(p => p.name === 'default' || p.name === 'ternary')) return;
    const hrefs = page.sources.get(root);
    if (!hrefs || page.project.mock.has(root)) return;
    const entities = new Set(hrefs.map(h => (isFeedHref(h) ? null : entityFromHref(h))));
    const entity = entities.size === 1 ? Array.from(entities)[0] : null;
    const fields = entity && page.project.fieldsOf(entity);
    if (!fields || fields.has(field) || fields.has(`${field}_id`) || fields.has(`${field}Id`) || page.sources.has(field) || page.entities.has(field)) return;
    page.add('field-name', 'warning', ctx, `${root}.${field}`, { raw: hole.match, field, like: Array.from(fields).find(f => isNear(f, field)) || '' }, where);
}

function pipeName(page, hole, ctx, where) {
    const key = hole.key.trim();
    if (!hole.pipeExpr || !PATH_RE.test(key.replace(/^\?/, '')) || !(key.startsWith('?') || ctx.inScope || page.isKnown(key))) return;
    for (const { name: pipe } of Bracify.parsePipes(hole.pipeExpr)) {
        if (pipe && !Bracify.pipeNames.includes(pipe)) page.add('pipe-name', 'error', ctx, pipe, { raw: hole.match, name: pipe, names: Bracify.pipeNames }, where);
    }
}

// --- Data sources ---

function sourceHref(page, el) {
    const href = el.getAttribute('href') || '';
    if (page.project.mock.has(el.getAttribute('data-t-source'))) return;
    const path = href.split('?')[0], m = VALID_HREF.exec(path);
    const isBad = isFeedHref(href) ? hasBrace(href) : !path.includes('{') && (!m || m[4].startsWith('_'));
    if (isBad) page.add('source-href', 'error', el, '', { value: href }, { attr: 'href' });
}

// ?title={?q} with a text input for q: a * in it matches everything
function searchWildcard(page, el) {
    const query = Bracify.expandAutoBind(el.getAttribute('href') || '').split('?').slice(1).join('?');
    for (const part of query.split('&')) {
        const m = /^([^=:]+)=\{\?([\w-]+)\}$/.exec(part);
        if (!m || m[1] === 'id' || m[1].startsWith('_') || !page.searchInputs().has(m[2])) continue;
        page.add('search-wildcard', 'warning', el, m[1], { value: part, field: m[1], input: m[2] }, { attr: 'href' });
    }
}

// What visitors sent, on a page that is not only for the administrator
function privateList(page, el) {
    const href = el.getAttribute('href') || '', entity = isFeedHref(href) ? null : entityFromHref(href);
    if (!entity || page.isProtected || page.isOpen || page.project.readLevel(entity) || /[?&](?:_fields|id)=/.test(href)) return;
    if (page.project.forms && takesVisitorData(page.project.forms.allForms.get(entity))) page.add('private-list', 'warning', el, entity, { entity }, { attr: 'data-t-source' });
}

// --- Includes: the elements that are left after the engine put the page together ---

function includePath(page, el) {
    const value = el.getAttribute(INC), { state } = page.project.include(value);
    if (state === 'missing' || state === 'refused') page.add(`include-${state}`, 'error', el, value, { value }, { attr: 'data-t-include' });
}

function includeCircular(page, el) {
    const value = el.getAttribute(INC), key = Bracify.normalizeIncludePath(value);
    for (let up = el.parentElement; up; up = up.parentElement) {
        if (up.hasAttribute(INC) && Bracify.normalizeIncludePath(up.getAttribute(INC)) === key) return page.add('include-circular', 'error', el, value, { value }, { attr: 'data-t-include' });
    }
}

function includeVisitor(page, el) {
    const value = el.getAttribute('data-t-include');
    if (/\{\s*(?:\?|_sys\.query\b)/.test(value)) page.add('include-visitor', 'warning', el, value, { value }, { attr: 'data-t-include' });
}

function contentUnmatched(page, el) {
    const value = el.getAttribute(INC), part = page.project.include(value);
    if (part.state !== 'ok' || part.slots.has('') || part.slots.has('default')) return;
    for (const content of page.project.contentsOf(el.getAttribute(AT))) {
        if (!part.slots.has(content.name)) page.add('content-unmatched', 'warning', { at: content.at }, content.name, { name: content.name, file: value, names: Array.from(part.slots) }, { attr: 'data-t-content' });
    }
}

// --- Forms ---

// Where a form that writes data is sent: { value, path }, or null when it is another form or cannot be judged
function dataForm(page, form) {
    const value = form.getAttribute('action') || '', path = value.split(/[?#]/)[0];
    if (!/_sys[\\/]data[\\/]/i.test(value) || path.includes('{') || page.isBaseOpen || lower(form, 'method') === 'dialog') return null;
    const buttons = [...form.querySelectorAll('[formmethod], [formaction]'), ...page.inputsFor(form).filter(el => el.hasAttribute('formmethod') || el.hasAttribute('formaction'))];
    if (buttons.length || (page.isErrorPage && !path.startsWith('/'))) return null;
    const url = page.resolve(path);
    return url && { value, path: url };
}

// Returns the entity when the address is right
function formAction(page, form, target) {
    const m = /^\/_sys\/data\/([^/]*)\.json\/?$/i.exec(target.path);
    if (m && isValidEntityName(m[1])) return m[1];
    if (m) page.add('form-entity', 'error', form, '', { name: m[1] }, { attr: 'action' });
    else page.add('form-action', 'error', form, '', { value: target.value }, { attr: 'action' });
    return null;
}

function formMethod(page, form) {
    if (lower(form, 'method') === 'post') return;
    page.add('form-method', page.hasOwnScript || form.hasAttribute('onsubmit') ? 'warning' : 'error', form, '', {}, { attr: 'method' });
}

function formId(page, form, entity, value) {
    if (formKind(form) !== 'PUT' || /[?&]id=/.test(value) || page.isOpen || page.project.mayBeSingle(entity)) return;
    const names = [...form.querySelectorAll('[name]'), ...page.inputsFor(form)].map(el => el.getAttribute('name') || '');
    if (names.some(n => n === 'id' || n.includes('{'))) return;
    page.add('form-id', page.hasOwnScript || form.hasAttribute('onsubmit') ? 'warning' : 'error', form, '', {}, { attr: 'action' });
}

function publicWrite(page, form, entity) {
    if (lower(form, 'data-t-access') !== 'public' || !['PUT', 'DELETE'].includes(formKind(form))) return;
    // Data with a creator is never open to everyone (#113)
    if (isRecorded(page.project.access, entity)) return page.add('public-closed', 'warning', form, '', { entity }, { attr: 'data-t-access' });
    if ([...form.querySelectorAll('input'), ...page.inputsFor(form)].some(el => lower(el, 'type') === 'password')) return;
    page.add('public-write', 'warning', form, '', { entity }, { attr: 'data-t-access' });
}

// A data-t-access or bracify-access that does nothing here
function accessValue(page, el, attr, isUsable) {
    const value = (el.getAttribute(attr) || '').trim();
    if (!value.includes('{') && !isUsable(value.toLowerCase())) page.add('access-value', 'warning', el, value, { attr, value }, { attr });
}

// --- Who may see data (#113) ---

function readValue(page, el) {
    const value = el.getAttribute('data-t-read').trim(), entity = readTarget(el), where = { attr: 'data-t-read' };
    if (!entity) return page.add('read-place', 'warning', el, '', { value }, where);
    if (readLevelOf(value) !== value.toLowerCase()) page.add('read-value', 'warning', el, '', { value, entity }, where);
    else if (page.project.access && (page.project.access.readValues.get(entity) || new Set()).size > 1) page.add('read-conflict', 'warning', el, '', { entity }, where);
    if (value.toLowerCase() === 'owner') membersClosed(page, el, 'data-t-read');
}

// Limited to the administrator only because some folder or part cannot be read
function readUnread(page, el) {
    const href = el.getAttribute('href') || '', entity = isFeedHref(href) ? null : entityFromHref(href);
    if (entity && page.project.readLevel(entity) && !page.project.access.readAccess.has(entity)) page.add('read-unread', 'warning', el, entity, { entity }, { attr: 'data-t-source' });
}

// Something for members on a site that does not use them
function membersClosed(page, el, attr) {
    if (!page.project.usesMembers) page.add('members-closed', 'warning', el, attr, { attr, value: el.getAttribute(attr).trim() }, { attr });
}

// --- bracify.js ---

function scriptMissing(page) {
    const { doc } = page;
    if (page.isOpen || page.scripts.some(s => /bracify\.js|\{/i.test(s.getAttribute('src')))) return;
    if (doc.querySelector(`[data-t-source], [data-t-list], [data-t-if], [data-t-scope], [${INC}]`)) page.add('script-missing', 'warning', { at: page.top }, '', { path: page.scriptPath(page.top) }, {});
}

function scriptPath(page, el) {
    const src = el.getAttribute('src'), path = src.split(/[?#]/)[0];
    if (!/(?:^|\/)bracify\.js$/i.test(path) || path.includes('{') || page.isBaseOpen || page.isErrorPage) return;
    const url = page.resolve(path);
    if (url && url.toLowerCase() !== '/bracify.js' && !page.project.exists(url)) page.add('script-path', 'error', el, '', { value: src, path: page.scriptPath(el.getAttribute(AT)) }, { attr: 'src' });
}

// --- One page ---

// Goes through the elements in the order of Engine.processNode(). ctx: { at, visit: this time at the element, inList, list: its name, inScope, isGone: inside an element that the
// engine takes out, hasIf: it or an element around it has a data-t-if, code, muted: Set of names }
function walk(page, el, ctx) {
    const at = el.getAttribute(AT) || ctx.at, tag = el.tagName.toUpperCase();
    ctx = { ...ctx, at, visit: {}, code: ctx.code || ['CODE', 'PRE', 'KBD', 'SAMP'].includes(tag) };
    const list = el.getAttribute('data-t-list'), condition = el.getAttribute('data-t-if'), scope = el.getAttribute('data-t-scope');
    const attrs = Array.from(el.attributes).filter(a => a.value.includes('{') && !NOT_BOUND.has(a.name) && !a.name.startsWith('on'))
        .flatMap(a => holesOf(a.value).map(hole => [hole, { attr: a.name }]));
    const texts = [];
    if (tag !== 'SCRIPT' && tag !== 'STYLE') for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) for (const hole of holesOf(n.nodeValue)) texts.push([hole, { text: hole.match }]);
    if (list || condition || scope || attrs.length || texts.length) page.visit(at);

    if (el.hasAttribute('data-t-source')) page.known.add(el.getAttribute('data-t-source'));
    if (list) {
        const isMissing = !hasBrace(list) && !ctx.inScope && !page.isKnown(list);
        if (isMissing && !ctx.isGone) page.unknownLists++;
        listName(page, list, ctx);
        page.listNames.add(list);
        ctx = { ...ctx, inList: true, list: hasBrace(list) ? '' : list, isGone: ctx.isGone || (isMissing && !page.isClosed) };
    }
    if (condition) {
        const conditions = conditionsOf(condition);
        if (!ifFormat(page, condition, conditions, ctx)) ifName(page, condition, conditions, ctx);
        ctx = { ...ctx, hasIf: true, isGone: ctx.isGone || isRemoved(page, conditions, ctx) };
    }
    let scopeMissing = null;
    const before = page.unknownHoles;
    const listsBefore = page.unknownLists;
    if (scope && !hasBrace(scope)) {
        if (ctx.inScope || page.isKnown(scope)) ctx = { ...ctx, inScope: true };
        // In a part, the { } inside say more: they are wrong on this page even when another page has the data
        else if ((scopeMissing = page.missing(scope, ctx)) && !page.isInPart(at)) ctx = { ...ctx, muted: new Set([...(ctx.muted || []), scopeMissing.root]) };
        if (scopeMissing) ctx = { ...ctx, isScopeMissing: true };
    }
    for (const [hole, where] of [...attrs, ...texts]) {
        name(page, hole, ctx, where);
        fieldName(page, hole, ctx, where);
        pipeName(page, hole, ctx, where);
    }
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) walk(page, c, ctx);
    const hasHoles = page.unknownHoles > before;
    if (scopeMissing && (hasHoles || page.unknownLists > listsBefore)) scopeName(page, scope, scopeMissing, ctx, !hasHoles);
}

function checkPage(page) {
    const { doc } = page;
    walk(page, doc.documentElement, { at: page.top, inList: false, list: '', inScope: false, isGone: false, hasIf: false, code: false, muted: null });
    for (const el of doc.querySelectorAll('[data-t-source]')) { sourceHref(page, el); searchWildcard(page, el); privateList(page, el); readUnread(page, el); }
    for (const el of doc.querySelectorAll('[data-t-read]')) readValue(page, el);
    for (const el of doc.querySelectorAll(`[${INC}]`)) { includePath(page, el); includeCircular(page, el); contentUnmatched(page, el); }
    for (const el of doc.querySelectorAll('[data-t-include]')) includeVisitor(page, el);
    for (const el of doc.querySelectorAll('meta[name][content]')) if (lower(el, 'name') === 'bracify-access') accessValue(page, el, 'content', levelOf);
    for (const form of doc.querySelectorAll('form')) {
        const kind = formKind(form), access = lower(form, 'data-t-access');
        const isForMembers = (access === 'user' && kind === 'POST') || (access === 'owner' && ['PUT', 'DELETE'].includes(kind));
        if (form.hasAttribute('data-t-access')) accessValue(page, form, 'data-t-access', (v) => v === 'public' || isForMembers);
        if (isForMembers) membersClosed(page, form, 'data-t-access');
        const target = dataForm(page, form), entity = target && formAction(page, form, target);
        if (!entity) continue;
        formMethod(page, form);
        formId(page, form, entity, target.value);
        publicWrite(page, form, entity);
    }
    scriptMissing(page);
    for (const el of page.scripts) scriptPath(page, el);
}

module.exports = { AT, INC, ORIGIN, isNear, checkPage };

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { isRecordMeta, toText } = require('../lib/engine.cjs');
const { isMissing, pagePath } = require('./public-path.cjs');
const { isEveryField, holeMatcher } = require('./name-patterns.cjs');
const { logText } = require('./log-text.cjs');
const { isOwnerField } = require('./ownership.cjs');
const { t, current } = require('./studio-i18n/index.cjs');

// Studio Data Manager: collect entities / schema info from a project's HTML (Issue #9)

const ENTITY_RE = /^[a-zA-Z0-9_-]+$/;
const isValidEntityName = (name) => typeof name === 'string' && ENTITY_RE.test(name) && !name.startsWith('_');

// Written by the server into public forms (#124): never schema fields
const RESERVED_FIELDS = new Set(['data-t-redirect', 'data-t-confirm', 'data-t-fields', 'data-t-shown', 'data-t-hp', 'data-t-ts']);
// ... nor are the created / updated times (#122), which the server sets
const isReserved = (name) => RESERVED_FIELDS.has(name) || isRecordMeta(name);
// The form of a confirmation page (#121) saves what the input page left pending: it is no write form of the entity
const CONFIRM_ACTION_RE = /[?&]_confirm=1(?:[&#]|$)/;
const isConfirmForm = (form) => CONFIRM_ACTION_RE.test(form.getAttribute('action') || '');
const FIELD_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]/;
const MAX_PATTERN_INPUT = 1000;
const SKIP_DIRS = new Set(['node_modules', '_sys']);

// The HTML files of a project, without the files and folders whose name starts with ".". options.dots: an array that takes the
// HTML files under such names (.git excepted; with options.htm the .htm ones too). options.onError(error, dir): a folder that cannot be read (without it, and
// under such a name, the folder counts as empty). options.htm: an array that takes the .htm files.
const walkHtml = (root, options = {}) => {
    const out = [];
    const walk = (dir, dot) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
            if (options.onError && !dot && !isMissing(e)) options.onError(e, dir);
            return;
        }
        for (const e of entries) {
            const hidden = dot || e.name.startsWith('.');
            if (hidden && !options.dots) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (!SKIP_DIRS.has(e.name) && e.name !== '.git') walk(full, hidden);
            } else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) {
                (hidden ? options.dots : out).push(full);
            } else if (options.htm && e.isFile() && e.name.toLowerCase().endsWith('.htm')) (hidden ? options.dots : options.htm).push(full);
        }
    };
    walk(root, false);
    return out;
};

// "_sys/data/foo.json?x=1" -> "foo" (null when not a data href)
const entityFromHref = (href) => {
    if (!href) return null;
    const m = String(href).trim().match(/_sys[\/\\]data[\/\\]([a-zA-Z0-9_-]+)\.json(?:\?[^#]*)?(?:#.*)?$/);
    return m && isValidEntityName(m[1]) ? m[1] : null;
};

const baseField = (name) => ({
    name, type: 'unknown', required: false,
    maxlength: null, minlength: null, min: null, max: null, pattern: null, options: null, patternSkipped: false
});

const numAttr = (el, attr) => {
    if (!el.hasAttribute(attr)) return null;
    const n = Number(el.getAttribute(attr));
    return Number.isFinite(n) ? n : null;
};

const fieldFromControl = (el) => {
    const tag = el.tagName.toLowerCase();
    const f = baseField(el.getAttribute('name'));
    // multiline (#126): a one-line control would drop the line breaks of the text when it is saved
    if (tag === 'textarea') { f.type = 'text'; f.multiline = true; }
    else if (tag === 'select') {
        f.type = 'enum';
        f.options = Array.from(el.querySelectorAll('option'))
            .map(o => o.hasAttribute('value') ? o.getAttribute('value') : o.textContent.trim())
            .filter(v => v !== '');
    } else {
        f.type = (el.getAttribute('type') || 'text').toLowerCase();
    }
    f.required = el.hasAttribute('required');
    f.maxlength = numAttr(el, 'maxlength');
    f.minlength = numAttr(el, 'minlength');
    f.min = numAttr(el, 'min');
    f.max = numAttr(el, 'max');
    f.pattern = el.getAttribute('pattern') || null;
    f.patternSkipped = !!(f.pattern && NESTED_QUANTIFIER_RE.test(f.pattern));
    // A file control also records its accept attribute (#107); no other control has one
    if (f.type === 'file' && tag === 'input') f.accept = (el.getAttribute('accept') || '').trim() || null;
    return f;
};

// Merge b into a (a wins; only fill missing properties)
const mergeField = (a, b) => {
    if (a.type === 'unknown' && b.type !== 'unknown') { a.type = b.type; if (b.options) a.options = b.options; }
    if (b.required) a.required = true;
    if (b.multiline) a.multiline = true;
    for (const k of ['maxlength', 'minlength', 'min', 'max', 'pattern', 'options', 'accept']) {
        if (a[k] === null || a[k] === undefined) a[k] = b[k];
    }
    return a;
};

// Whether a field is edited in a <textarea>. The types with a control of their own never are.
const OWN_CONTROL = ['enum', 'radio', 'checkbox', 'boolean', 'file', 'password', 'number', 'range', 'color', 'date', 'datetime-local', 'time', 'month', 'week'];
const isMultiline = (f) => (f.multiline === true && !OWN_CONTROL.includes(f.type))
    || (f.type === 'text' && f.maxlength !== null && f.maxlength > 200);

const inferType = (v) => {
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    if (typeof v === 'string') return 'string';
    if (v !== null && typeof v === 'object') return 'object';
    return null;
};

/**
 * Scan a project directory.
 * @param {string} projectPath
 * @param {{records?: Object<string, Array>}} [opts] existing DB records per entity (used for type inference/count)
 * @returns {Array<{entity, files, fields, count}>}
 */
const scan = (projectPath, opts = {}) => {
    const recordsByEntity = opts.records || {};
    // name -> { files:Set, fields:Map, guessed:Set (found only with more behind it: {authors.books._length}), related:Set (also the name of another source),
    // open:Set (a <select> whose options are known only at render time) }
    const entities = new Map();
    const ensure = (name) => {
        if (!entities.has(name)) entities.set(name, { files: new Set(), fields: new Map(), guessed: new Set(), related: new Set(), open: new Set() });
        return entities.get(name);
    };
    const addField = (ent, field) => {
        if (!field.name || isReserved(field.name) || !FIELD_NAME_RE.test(field.name)) return;
        const existing = ent.fields.get(field.name);
        if (existing) mergeField(existing, field); else ent.fields.set(field.name, field);
    };

    const root = path.resolve(projectPath);
    const placeholders = []; // {file, source, field}
    const sourcesByFile = new Map(); // file -> Map(sourceName -> entity)

    for (const file of walkHtml(root)) {
        const rel = path.relative(root, file).split(path.sep).join('/');
        let html;
        try { html = fs.readFileSync(file, 'utf-8'); } catch (e) { continue; }
        let document;
        try { document = new JSDOM(html).window.document; } catch (e) { continue; }

        const fileSources = new Map();
        sourcesByFile.set(rel, fileSources);

        document.querySelectorAll('[data-t-source]').forEach(el => {
            const entity = entityFromHref(el.getAttribute('href'));
            if (!entity) return;
            ensure(entity).files.add(rel);
            const name = el.getAttribute('data-t-source');
            if (name) fileSources.set(name, entity);
        });

        document.querySelectorAll('form').forEach(form => {
            const entity = entityFromHref(form.getAttribute('action'));
            if (!entity || isConfirmForm(form)) return;
            const ent = ensure(entity);
            ent.files.add(rel);
            const checkboxes = new Set();
            form.querySelectorAll('input, select, textarea').forEach(el => {
                const name = el.getAttribute('name');
                if (!name || isReserved(name)) return;
                const type = (el.getAttribute('type') || '').toLowerCase();
                if (['submit', 'button', 'reset', 'image'].includes(type)) return;
                // Several checkboxes with one name in a form are a group (submitted as an array)
                if (type === 'checkbox') {
                    if (checkboxes.has(name) && ent.fields.has(name)) ent.fields.get(name).group = true;
                    checkboxes.add(name);
                }
                const field = fieldFromControl(el);
                if (field.type === 'enum' && staticOptions(field.options) === null) ent.open.add(name);
                addField(ent, field);
                // So is a select with several values
                if (el.tagName === 'SELECT' && el.hasAttribute('multiple') && ent.fields.has(name)) ent.fields.get(name).group = true;
            });
        });

        // Placeholders {source.field} (resolved after all sources of the file are known)
        const re = /\{\s*([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_][a-zA-Z0-9_.-]*)/g;
        let m;
        while ((m = re.exec(html)) !== null) placeholders.push({ file: rel, source: m[1], field: m[2] });
    }

    for (const p of placeholders) {
        const fileSources = sourcesByFile.get(p.file);
        const entity = fileSources.get(p.source);
        if (!entity) continue;
        const parts = p.field.split('.').filter(Boolean);
        // Skip meta properties (_length, _index ...) and relation traversal beyond the first segment
        if (!parts.length || parts[0].startsWith('_')) continue;
        const ent = entities.get(entity);
        // Dotted placeholders may be nested fields or relations; only register the first segment
        const name = parts[0];
        if (!ent.fields.has(name)) { addField(ent, baseField(name)); ent.guessed.add(name); }
        if (parts.length === 1) ent.guessed.delete(name); // {posts.tags}: a relation itself shows nothing, so this is a field
        if (Array.from(fileSources).some(([n, e]) => e !== entity && (n === name || e === name))) ent.related.add(name);
    }

    // Merge DB-only entities and record-based inference
    for (const name of Object.keys(recordsByEntity)) {
        if (isValidEntityName(name)) ensure(name);
    }
    const result = [];
    for (const [entity, ent] of entities) {
        // Offered as options, value="{categories.id}" would be saved as it is written: the value is typed in instead. So is that of a
        // field with fixed options in another form, which are not all of them
        for (const f of ent.fields.values()) {
            if (!ent.open.has(f.name)) continue;
            if (f.type === 'enum') f.type = 'text';
            f.options = null;
        }
        const records = recordsByEntity[entity] || [];
        for (const rec of records) {
            if (!rec || typeof rec !== 'object') continue;
            for (const [k, v] of Object.entries(rec)) {
                if (k === 'id') continue;
                ent.guessed.delete(k);
                // Skip when a dotted form field covers this nested object
                const hasDotted = Array.from(ent.fields.keys()).some(n => n.startsWith(k + '.'));
                const t = inferType(v);
                if (!t) continue;
                const f = ent.fields.get(k);
                if (!f) { if (!hasDotted) addField(ent, { ...baseField(k), type: t }); }
                else if (f.type === 'unknown') f.type = t;
            }
        }
        // A relation ({authors.books._length}, {books.author.name}) is no field (#57): saved empty, it would hide the relation
        const hasKey = (n) => ent.fields.has(n + '_id') || ent.fields.has(n + 'Id');
        for (const k of ent.guessed) {
            if (ent.related.has(k) || hasKey(k) || (k === 'children' && hasKey('parent'))) ent.fields.delete(k);
        }
        result.push({
            entity,
            files: Array.from(ent.files).sort(),
            fields: Array.from(ent.fields.values()),
            count: records.length
        });
    }
    result.sort((a, b) => a.entity.localeCompare(b.entity));
    return result;
};

// ---- Server-side validation against a scanned entity schema ----

const NUMERIC = new Set(['number', 'range']);

// Own properties only: a field named "constructor" must not read the inherited function
const getPath = (obj, name) => name.split('.').reduce((o, k) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)) ? o[k] : undefined, obj);
// A number in a dotted name (members.0.name) is a place in a list; anything else (01, 1e3, an empty part) is a name
const isIndex = (part) => /^(0|[1-9]\d*)$/.test(part);
const isBlank = (x) => x === undefined || x === null || x === '';
// The non-blank values submitted for a field (an array of blanks is "empty")
const submittedItems = (v) => Array.isArray(v) ? v.filter(x => !isBlank(x)) : (isBlank(v) ? [] : [v]);

// Structured validation errors (#120): { field, code, params }. The Data API turns them into localized messages
// (messages.cjs); legacyText() gives the text of Studio and of the server's own errors, in the
// display language of Studio. params.why: which field.* text an 'invalid' one has there.
const verr = (field, code, params) => ({ field, code, params: params || {} });

const LIMIT_CODES = ['maxlength', 'minlength', 'number', 'min', 'max', 'email', 'date', 'pattern', 'required'];
const legacyText = ({ field, code, params = {} }) => (code === 'choice' ? t('field.choice', { field, options: (params.options || []).join(t('list.separator')) })
    : t(`field.${LIMIT_CODES.includes(code) ? code : params.why || 'invalid'}`, { field, limit: params.n }));

// Per-value checks (one element for multi-value fields)
const checkValue = (f, s, errors) => {
    if (f.maxlength !== null && f.maxlength !== undefined && s.length > f.maxlength) errors.push(verr(f.name, 'maxlength', { n: f.maxlength }));
    if (f.minlength !== null && f.minlength !== undefined && s.length < f.minlength) errors.push(verr(f.name, 'minlength', { n: f.minlength }));
    if (NUMERIC.has(f.type) || f.type === 'number') {
        const n = Number(s);
        if (s.trim() === '' || !Number.isFinite(n)) { errors.push(verr(f.name, 'number')); }
        else {
            if (f.min !== null && f.min !== undefined && n < f.min) errors.push(verr(f.name, 'min', { n: f.min }));
            if (f.max !== null && f.max !== undefined && n > f.max) errors.push(verr(f.name, 'max', { n: f.max }));
        }
    } else if (f.type === 'email') {
        // `multiple` email inputs take a comma-separated list
        const parts = f.multiple ? s.split(',').map(x => x.trim()) : [s];
        if (!parts.every(x => /^[^\s@]+@[^\s@]+$/.test(x))) errors.push(verr(f.name, 'email'));
    } else if (f.type === 'date') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) errors.push(verr(f.name, 'date'));
    } else if (f.type === 'enum' && Array.isArray(f.options) && f.options.length) {
        if (!f.options.includes(s)) errors.push(verr(f.name, 'choice', { options: f.options }));
    }
    if (f.pattern && !(f.patternSkipped || NESTED_QUANTIFIER_RE.test(f.pattern))) {
        if (s.length > MAX_PATTERN_INPUT) { errors.push(verr(f.name, 'invalid', { why: 'tooLong', n: MAX_PATTERN_INPUT })); return; }
        let re = null;
        try { re = new RegExp('^(?:' + f.pattern + ')$'); } catch (e) { /* invalid pattern: ignore */ }
        if (re && !re.test(s)) errors.push(verr(f.name, 'pattern'));
    }
};

const validateRecordErrors = (schema, data) => {
    const errors = [];
    for (const f of (schema && schema.fields) || []) {
        if (f.name === 'id') continue;
        const v = getPath(data, f.name);
        // A whitespace-only number counts as empty (it is omitted when stored)
        const items = submittedItems(v).filter(x => !(NUMERIC.has(f.type) && typeof x === 'string' && x.trim() === ''));
        if (!items.length) {
            // Required checkboxes are only enforced when the schema opts in (strictRequired: a single checkbox of a write form)
            if (f.required && (f.type !== 'checkbox' || f.strictRequired)) errors.push(verr(f.name, 'required'));
            continue;
        }
        if (f.type !== 'object') {
            // A scalar field takes one scalar; arrays only for multi-value controls (select[multiple], checkbox groups)
            if (items.some(x => typeof x === 'object') || (Array.isArray(v) && !(f.multiple || f.group))) {
                errors.push(verr(f.name, 'invalid', { why: 'single' }));
                continue;
            }
        }
        const before = errors.length;
        for (const item of items) {
            // Newlines count as one character (like the browser's maxlength on a textarea)
            checkValue(f, toText(item).replace(/\r\n/g, '\n'), errors);
            if (errors.length > before) break;
        }
    }
    return errors;
};
// Old-style strings ("title is required"): Studio and anything that wants a plain message
const validateRecord = (schema, data) => validateRecordErrors(schema, data).map(legacyText);

// ---- Write-form schema for the public Data API (Issue #53) ----
// The Data API trusts the project's own forms as the contract: every WRITE form (method POST/PUT whose action is
// the entity's data href, excluding `_method=DELETE` forms) contributes one field list. Studio keeps using scan().

const isWriteForm = (form) => {
    const method = (form.getAttribute('method') || '').toLowerCase();
    if (method !== 'post' && method !== 'put') return false;
    return !/[?&]_method=delete(?:[&#]|$)/i.test(form.getAttribute('action') || '');
};

// What a form does with its entity: 'POST', 'PUT' or 'DELETE' (from the action's _method, else the method), null for a form that
// does not write
const formKind = (form) => {
    const method = (form.getAttribute('method') || '').toLowerCase();
    const override = ((form.getAttribute('action') || '').match(/[?&]_method=([A-Za-z]+)(?:[&#]|$)/) || [])[1];
    const kind = override ? override.toUpperCase() : '';
    if (isWriteForm(form)) return kind === 'PUT' || (method === 'put' && kind !== 'DELETE') ? 'PUT' : 'POST';
    return method === 'post' && kind === 'DELETE' ? 'DELETE' : null;
};

// The password and file inputs among some controls: { all: [names], passwords: [names] }
const secretInputs = (controls) => {
    const out = { all: [], passwords: [] };
    for (const c of controls) {
        const name = c.getAttribute('name');
        const type = String(c.getAttribute('type') || '').toLowerCase();
        if (!name || c.tagName.toLowerCase() !== 'input' || (type !== 'password' && type !== 'file')) continue;
        out.all.push(name);
        if (type === 'password') out.passwords.push(name);
    }
    return out;
};

// The names of some controls: choices: those a visitor cannot leave empty by clearing them (a <select> may have no empty option);
// texts: the others that are not passwords or files
const CHOICE_TYPES = new Set(['checkbox', 'radio', 'hidden', 'range', 'color']);
const entryNames = (controls) => {
    const out = { choices: [], texts: [] };
    for (const c of controls) {
        const name = c.getAttribute('name'), tag = c.tagName.toLowerCase();
        const type = tag === 'input' ? String(c.getAttribute('type') || '').toLowerCase() : '';
        if (!name || ['password', 'file', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
        (tag === 'select' || CHOICE_TYPES.has(type) ? out.choices : out.texts).push(name);
    }
    return out;
};

// The names of the controls whose values a send of the form has (#113, fieldScope in ownership.cjs), however they are written. Not those
// of a disabled control, nor a name with a "{ }", which the data decides.
const sentNames = (controls) => controls.filter(c => !c.hasAttribute('disabled') && !c.closest('fieldset[disabled]')
    && !['submit', 'button', 'reset', 'image'].includes(String(c.getAttribute('type') || '').trim().toLowerCase()))
    .map(c => c.getAttribute('name') || '').filter(n => n && n !== 'id' && !n.includes('{') && !n.startsWith('data-t-') && !isRecordMeta(n) && !isOwnerField(n));

// Options that are templated (e.g. value="{authors.id}") are only known at render time: no enum check then
const staticOptions = (values) => values.some(v => v.indexOf('{') !== -1) ? null : values;

const normalizeIncludePath = (p) => String(p).replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');

// Fill an include element with its partial like Engine.processElement: the partial's `data-t-content` slots take the
// include element's `:scope > [data-t-content]` children by name; the unnamed / "default" slot takes its whole content.
// Returns true when the partial has slots (it was used as a layout).
const fillInclude = (el, partial) => {
    if (partial.indexOf('data-t-content') === -1) { el.innerHTML = partial; return false; }
    const container = el.ownerDocument.createElement('div');
    container.innerHTML = partial;
    const slots = container.querySelectorAll('[data-t-content]');
    if (!slots.length) { el.innerHTML = partial; return false; }
    const sourceContents = {};
    el.querySelectorAll(':scope > [data-t-content]').forEach(c => { sourceContents[c.getAttribute('data-t-content') || ''] = c.innerHTML; });
    const defaultContent = el.innerHTML;
    slots.forEach(slot => {
        const name = slot.getAttribute('data-t-content') || '';
        if (sourceContents[name] !== undefined) slot.innerHTML = sourceContents[name];
        else if (name === '' || name === 'default') slot.innerHTML = defaultContent;
    });
    el.innerHTML = container.innerHTML;
    return true;
};

// Replace the `data-t-include` elements inside `root` with their partials (slots filled, nested includes too).
// An include is expanded when it sits inside a <form> or when `wanted(path)` says its partial leads to a <form>
// (a layout whose <form> wraps the page's slots); other includes are never read. Cycles and depth are capped.
// `root` itself may carry the include (<body data-t-include>). `onLayout(path)` is told about every partial used as a layout.
const expandIncludes = (root, resolve, wanted, onLayout, depth = 0, stack = []) => {
    if (depth >= 10) return;
    const els = Array.from(root.querySelectorAll('[data-t-include]'));
    if (root.hasAttribute('data-t-include')) els.unshift(root);
    els.forEach(el => {
        if (!root.contains(el)) return; // replaced together with an enclosing include
        const includePath = el.getAttribute('data-t-include');
        if (!includePath || includePath.indexOf('{') !== -1) return; // dynamic path: unknown until render time
        const key = normalizeIncludePath(includePath);
        if (stack.includes(key)) return; // circular include
        if (!el.closest('form') && !wanted(includePath)) return;
        const partial = resolve(includePath);
        if (!partial) return;
        if (fillInclude(el, partial)) onLayout(includePath);
        el.removeAttribute('data-t-include');
        expandIncludes(el, resolve, wanted, onLayout, depth + 1, [...stack, key]);
    });
};

// Text of a <label>: its form controls removed, whitespace collapsed. null when empty or when it holds a placeholder.
const labelText = (label) => {
    const copy = label.cloneNode(true);
    copy.querySelectorAll('input, select, textarea, button').forEach(c => c.remove());
    const t = copy.textContent.replace(/\s+/g, ' ').trim();
    return t && t.indexOf('{') === -1 ? t : null;
};

// The label of a control (#120): <label for> matching its id, else the wrapping <label>; for radio / checkbox groups
// the <legend> of the nearest enclosing <fieldset> (the wrapping labels there name the options, not the field)
const controlLabel = (el, grouped) => {
    if (grouped) {
        const fieldset = el.closest('fieldset');
        const legend = fieldset ? Array.from(fieldset.children).find(c => c.tagName === 'LEGEND') || fieldset.querySelector('legend') : null;
        return legend ? labelText(legend) : null;
    }
    const id = el.getAttribute('id');
    if (id) {
        const forLabel = Array.from(el.ownerDocument.querySelectorAll('label[for]')).find(l => l.getAttribute('for') === id);
        if (forLabel) return labelText(forLabel);
    }
    const wrapping = el.closest('label');
    return wrapping ? labelText(wrapping) : null;
};

// The pathname (decoded) a data-t-confirm value points to, resolved against the page of the form; null for anything
// that is not a same-site path
const resolveConfirmPage = (value, page) => {
    if (/[\x00-\x1f\x7f\\]/.test(value)) return null;
    try {
        const u = new URL(value, 'http://bracify-internal.local' + (String(page).startsWith('/') ? page : '/' + page));
        if (u.host !== 'bracify-internal.local' || u.protocol !== 'http:') return null;
        let p = u.pathname;
        try { p = decodeURIComponent(p); } catch (e) { /* keep */ }
        return pagePath(p);
    } catch (e) { return null; }
};

// The text of each choice of the form (#121): name -> { kind: 'select' | 'radio' | 'checkbox', map: { value: text } }.
// select: the <option> text; radio / checkbox: the <label> (for= or wrapping) of the control; the value when there is none.
const collectChoices = (controls) => {
    const out = Object.create(null);
    for (const el of controls) {
        const name = el.getAttribute('name');
        if (!name || isReserved(name) || !FIELD_NAME_RE.test(name) || el.hasAttribute('disabled') || el.closest('fieldset[disabled]')) continue;
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || '').toLowerCase();
        let kind = null;
        if (tag === 'select') kind = 'select'; else if (tag === 'input' && (type === 'radio' || type === 'checkbox')) kind = type;
        if (!kind) continue;
        const entry = out[name] || (out[name] = { kind, map: Object.create(null) });
        if (kind === 'select') {
            el.querySelectorAll('option').forEach(o => {
                const v = o.hasAttribute('value') ? o.getAttribute('value') : o.textContent.trim();
                const t = o.textContent.replace(/\s+/g, ' ').trim();
                if (!(v in entry.map)) entry.map[v] = t || v;
            });
        } else {
            const v = el.hasAttribute('value') ? el.getAttribute('value') : 'on';
            if (!(v in entry.map)) entry.map[v] = controlLabel(el, false) || v;
        }
    }
    return out;
};

/**
 * Per-form field lists of an HTML document.
 * @param {string} html
 * @param {(includePath: string) => (string|null)} [resolveInclude] expands data-t-include inside the forms
 * @param {(includePath: string) => boolean} [leadsToForm] whether a partial (transitively) contains a <form>; includes
 *   outside forms are expanded (slots filled) only when it says so. Without it only includes inside forms are expanded.
 * @param {(includePath: string) => void} [onLayout] called for each partial that was filled as a layout (it has slots)
 * @param {{includeDelete?: boolean, page?: string}} [options] page: URL path of the page the forms live on (recorded on each form, #120).
 *   includeDelete also lists POST ?_method=DELETE forms (kind 'DELETE'); they are
 *   never validation forms, but data-t-access (#106) can open them. leadsToOutside(path): whether a partial may (transitively)
 *   contain a control with a form="id" attribute (#125); without it such controls are found only in the parts filled anyway.
 *   onDocument(document) is told the document before anything is filled in
 * @returns {Array<{entity: string, fields: Map<string, object>, kind: string, access: string}>} one entry per write form;
 *   kind is POST, PUT or DELETE (see formKind); access is the trimmed, lower-cased data-t-access. secret: the names of the
 *   password / file inputs in the form, secretOutside: those tied to it by form="id", passwords: the password ones of both.
 *   scope: see sentNames, those tied to the form by form="id" too. id: the id of the <form>, or null. dynamicParts: the data-t-include paths with a "{ }" inside the form
 */
const scanWriteForms = (html, resolveInclude, leadsToForm, onLayout, options = {}) => {
    let document;
    try { document = new JSDOM(html).window.document; } catch (e) { return []; }
    if (options.onDocument) options.onDocument(document);
    if (resolveInclude) expandIncludes(document.documentElement, resolveInclude, leadsToForm || (() => false), onLayout || (() => {}));
    // The <html lang> of the composed document, layouts included (#120: the language of the messages)
    const lang = document.documentElement.getAttribute('lang') || '';
    const out = [];
    const byFormId = []; // [the id of a <form>, its entry in out]
    document.querySelectorAll('form').forEach(form => {
        const entity = entityFromHref(form.getAttribute('action'));
        if (!entity || isConfirmForm(form)) return;
        const kind = formKind(form);
        if (!kind || (kind === 'DELETE' && !options.includeDelete)) return;
        const access = String(form.getAttribute('data-t-access') || '').trim().toLowerCase();
        const fields = new Map();
        const labels = Object.create(null), messages = Object.create(null), types = Object.create(null);
        const radios = new Map(); // name -> { field, values }
        const controls = Array.from(form.querySelectorAll('input, select, textarea'));
        const countByName = new Map();
        for (const c of controls) { const n = c.getAttribute('name'); if (n) countByName.set(n, (countByName.get(n) || 0) + 1); }
        // Every named password / file control, whatever its name looks like: its value is never kept (#120)
        const { all: secret, passwords } = secretInputs(controls);
        const dynamicParts = [form, ...form.querySelectorAll('[data-t-include]')].filter(el => (el.getAttribute('data-t-include') || '').includes('{')).map(el => el.getAttribute('data-t-include'));
        controls.forEach(el => {
            const name = el.getAttribute('name');
            if (!name || isReserved(name) || !FIELD_NAME_RE.test(name)) return;
            const type = (el.getAttribute('type') || '').toLowerCase();
            if (['submit', 'button', 'reset', 'image'].includes(type)) return;
            // Disabled controls are never submitted
            if (el.hasAttribute('disabled') || el.closest('fieldset[disabled]')) return;
            // What the refusal of a send needs (#120): the field's label and message, and its type (password / file are never kept)
            if (!Object.prototype.hasOwnProperty.call(types, name)) types[name] = el.tagName.toLowerCase() === 'input' ? (type || 'text') : el.tagName.toLowerCase();
            const grouped = type === 'radio' || (type === 'checkbox' && countByName.get(name) > 1);
            if (!Object.prototype.hasOwnProperty.call(labels, name)) { const l = controlLabel(el, grouped); if (l) labels[name] = l; }
            if (!Object.prototype.hasOwnProperty.call(messages, name) && el.hasAttribute('data-t-message')) {
                const m = el.getAttribute('data-t-message');
                if (m && m.indexOf('{') === -1) messages[name] = m;
            }
            const field = fieldFromControl(el);
            if (type === 'checkbox') field.checkValue = el.hasAttribute('value') ? el.getAttribute('value') : 'on';
            if (type === 'hidden') Object.assign(field, { required: false, maxlength: null, minlength: null, min: null, max: null, pattern: null, patternSkipped: false, options: null });
            if (el.tagName.toLowerCase() === 'select' || type === 'email') field.multiple = el.hasAttribute('multiple');
            // Controls under a data-t-if inside the form may not be rendered: never require them. The same holds for
            // controls repeated by data-t-list, except radios (a data-t-list radio group is still one required choice).
            const cond = el.closest(type === 'radio' ? '[data-t-if]' : '[data-t-if],[data-t-list]');
            if (cond && cond !== form && form.contains(cond)) field.required = false;
            if (field.type === 'enum' && field.options) field.options = staticOptions(field.options);
            if (type === 'checkbox') {
                const prev = fields.get(name);
                if (prev && prev.type === 'checkbox') { prev.group = true; prev.required = false; prev.strictRequired = false; return; }
                field.strictRequired = field.required;
            }
            if (type === 'radio') {
                // A radio group is one enum field: required if any radio of the group is, options are the radio values
                const group = radios.get(name) || { field: { ...field, type: 'enum', required: false }, values: [] };
                group.field.required = group.field.required || field.required;
                group.values.push(el.hasAttribute('value') ? el.getAttribute('value') : 'on');
                radios.set(name, group);
                fields.set(name, group.field);
                group.field.options = staticOptions(group.values);
                return;
            }
            const existing = fields.get(name);
            if (existing) mergeField(existing, field); else fields.set(name, field);
        });
        // Notifications (#108): data-t-notify marks the form; data-t-autoreply counts only together with it. The email controls
        // (first one = where the auto-reply goes, the Reply-To) and the field order (the order of the mail body) in document order.
        const notify = form.hasAttribute('data-t-notify');
        const autoreply = notify && form.hasAttribute('data-t-autoreply');
        const emailFields = [];
        for (const c of controls) {
            const n = c.getAttribute('name');
            if (!n || !FIELD_NAME_RE.test(n) || isReserved(n) || emailFields.includes(n)) continue;
            if (c.tagName.toLowerCase() !== 'input' || String(c.getAttribute('type') || '').toLowerCase() !== 'email') continue;
            if (c.hasAttribute('disabled') || c.closest('fieldset[disabled]')) continue;
            emailFields.push(n);
        }
        // Confirmation page (#121): the page declared by data-t-confirm (resolved against this page) and the text of each choice
        const confirm = String(form.getAttribute('data-t-confirm') || '').trim();
        out.push({
            id: form.getAttribute('id'), entity, fields, kind, access, page: options.page || '', lang, labels, messages, types, secret, passwords, dynamicParts, notify, autoreply, emailFields, order: Array.from(fields.keys()),
            confirm, confirmPage: confirm ? resolveConfirmPage(confirm, options.page || '/') : null, choices: collectChoices(controls), entries: entryNames(controls),
            scope: sentNames(controls.filter(c => !c.hasAttribute('form') || c.getAttribute('form') === form.getAttribute('id')))
        });
        if (form.getAttribute('id')) byFormId.push([form.getAttribute('id'), out[out.length - 1]]);
    });
    // The password / file controls tied to a form by form="id" (secretOutside, #125). They may
    // be in any part, so the includes that lead to one are filled now that the forms have been read.
    if (byFormId.length) {
        if (resolveInclude && options.leadsToOutside) expandIncludes(document.documentElement, resolveInclude, options.leadsToOutside, () => {});
        const outside = Array.from(document.querySelectorAll('input[form][name], select[form][name], textarea[form][name]'));
        for (const [id, entry] of byFormId) {
            const own = outside.filter(c => c.getAttribute('form') === id);
            const { all, passwords } = secretInputs(own);
            const { choices, texts } = entryNames(own);
            entry.entries.choices.push(...choices);
            entry.entries.texts.push(...texts);
            entry.secretOutside = all;
            entry.passwords.push(...passwords);
            entry.scope.push(...sentNames(own));
        }
    }
    return out;
};

/**
 * Validate a record against ALL write forms of one entity so that forms sharing an entity never reject each
 * other's legitimate submissions (the loosest declaration wins):
 *  - a field is required only if every form contains it and marks it required;
 *  - any other constraint rejects a value only if it is violated in every form that declares the field;
 *  - fields declared by no form are not validated.
 * @param {Array<{fields: Map<string, object>}>} forms write forms of one entity (from scanWriteForms)
 * @param {object} data unflattened record
 * @param {{partial?: boolean, listed?: Set<string>}} [opts] partial: only submitted fields and `listed` ones (data-t-fields) are checked
 * @returns {Array<{field: string, code: string, params: object}>} structured errors in field order (empty = valid); [] when there are no write forms
 */
const validateWriteFormsErrors = (forms, data, opts = {}) => {
    if (!forms || !forms.length) return [];
    const names = new Set();
    for (const f of forms) for (const n of f.fields.keys()) names.add(n);
    const errors = [];
    for (const name of names) {
        // Partial update (PUT): a field that is neither submitted nor listed in data-t-fields keeps its stored value, so it is not checked
        if (opts.partial && getPath(data, name) === undefined && !(opts.listed && opts.listed.has(name))) continue;
        const declaring = forms.filter(f => f.fields.has(name));
        // Fast path: when the first declaring form accepts the value, the loosest-wins result is "accepted"
        // whatever the other forms say, so skip validating against all of them.
        const probe = validateRecordErrors({ fields: [declaring[0].fields.get(name)] }, data);
        if (!probe.length) continue;
        const perForm = declaring.map(f => validateRecordErrors({ fields: [f.fields.get(name)] }, data));
        const empty = submittedItems(getPath(data, name)).length === 0;
        // An empty value is only an error when every form requires it (a form without the field never does)
        if (empty && declaring.length < forms.length) continue;
        if (perForm.every(e => e.length)) errors.push(...perForm[0]);
    }
    return errors;
};
const validateWriteForms = (forms, data, opts = {}) => validateWriteFormsErrors(forms, data, opts).map(legacyText);

// ---- Value typing (Issue #52) ----
// Form values arrive as strings. Typing them by the declaring controls keeps `_sort`, comparisons and `data-t-if`
// consistent with JSON seeds: number/range -> number, a single checkbox -> boolean, checkbox group / select[multiple]
// -> array of strings. A field is typed only when every form declaring it agrees on the kind.

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Integers beyond this lose precision as a JS number: refuse them instead of silently rounding
const tooLarge = (n) => Number.isInteger(n) && Math.abs(n) > Number.MAX_SAFE_INTEGER;

const kindOf = (f) => {
    if (NUMERIC.has(f.type)) return 'number';
    if (f.type === 'checkbox' || f.type === 'boolean') return f.group ? 'multi' : 'checkbox';
    if (f.type === 'enum' && f.multiple) return 'multi';
    if (f.type === 'unknown' || f.type === 'object') return null;
    return 'text';
};

/**
 * @param {Array<{fields: Map<string, object>}>} forms the write forms of one entity
 * @returns {Map<string, {kind: ('number'|'checkbox'|'multi'|'text'|null), absentFalse: boolean, required: boolean,
 *   values: string[], allowNumber: boolean}>} one entry per declared field (`id` excepted); kind is null when the forms
 *   disagree. absentFalse: a checkbox that every form contains. required: a checkbox every form requires. values: the
 *   declared `value` attributes of a checkbox. allowNumber: radio/select/hidden fields may carry JSON numbers (ids).
 */
const buildTypePlan = (forms) => {
    const plan = new Map();
    if (!forms || !forms.length) return plan;
    const names = new Set();
    for (const f of forms) for (const n of f.fields.keys()) names.add(n);
    for (const name of names) {
        // Never plan (so never read or write) a path through a prototype-polluting segment
        if (name === 'id' || name.split('.').some(p => PROTO_KEYS.has(p))) continue;
        const declaring = forms.filter(f => f.fields.has(name));
        const kinds = new Set(declaring.map(f => kindOf(f.fields.get(name))));
        const kind = kinds.size === 1 ? Array.from(kinds)[0] : null;
        const all = declaring.length === forms.length;
        const defs = declaring.map(f => f.fields.get(name));
        plan.set(name, {
            kind,
            absentFalse: kind === 'checkbox' && all,
            required: kind === 'checkbox' && all && defs.every(d => d.strictRequired),
            values: kind === 'checkbox' ? defs.map(d => d.checkValue).filter(v => v !== undefined) : [],
            allowNumber: kind === 'text' && defs.every(d => d.type === 'enum' || d.type === 'hidden')
        });
    }
    return plan;
};

/**
 * Type violations of an unflattened record: a declared dotted child whose parent is not an object, and values that
 * cannot become the field's type. Run BEFORE the constraint validation (Number('0x10') would pass it).
 * @param {boolean} [opts.json] the body was JSON (booleans/numbers can occur; a form only submits strings)
 * @returns {string[]}
 */
const typeErrorsStructured = (plan, data, opts = {}) => {
    const errors = new Map();
    const add = (e) => errors.set(e.field + '\0' + e.code + '\0' + ((e.params && e.params.why) || ''), e);
    for (const [name, { kind, required, values, allowNumber }] of plan) {
        if (name.indexOf('.') !== -1) {
            const segs = name.split('.');
            let cur = data;
            for (let i = 0; i < segs.length - 1; i++) {
                if (!hasOwn(cur, segs[i])) break;
                const v = cur[segs[i]];
                if (v === null || typeof v !== 'object' || (Array.isArray(v) && !isIndex(segs[i + 1]))) {
                    add(verr(segs.slice(0, i + 1).join('.'), 'invalid', { why: 'object' }));
                    break;
                }
                cur = v;
            }
        }
        const v = getPath(data, name);
        if (v === undefined || v === null || !kind) continue;
        if (kind === 'number') {
            const ok = typeof v === 'number' ? Number.isFinite(v)
                : typeof v === 'string' && (v.trim() === '' || (NUMBER_RE.test(v.trim()) && Number.isFinite(Number(v))));
            if (!ok) add(verr(name, 'number'));
            else if (tooLarge(typeof v === 'number' ? v : Number(v.trim()))) add(verr(name, 'invalid', { why: 'tooLarge' }));
        } else if (kind === 'checkbox') {
            if (opts.json) {
                const low = typeof v === 'string' ? v.toLowerCase() : v;
                const known = typeof v === 'boolean' || low === '' || low === 'true' || low === 'false' || low === 'on' || (typeof v === 'string' && values.includes(v));
                if (!known) add(verr(name, 'invalid', { why: 'boolean' }));
                // false means "not checked": it does not satisfy a required checkbox
                else if (required && (low === false || low === 'false')) add(verr(name, 'required'));
            }
        } else if (kind === 'multi') {
            if (!(typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) add(verr(name, 'invalid', { why: 'strings' }));
        } else if (typeof v === 'boolean' || (typeof v === 'number' && !(allowNumber && Number.isFinite(v)))) {
            add(verr(name, 'invalid', { why: 'string' }));
        }
    }
    return Array.from(errors.values());
};
const typeErrors = (plan, data, opts = {}) => typeErrorsStructured(plan, data, opts).map(legacyText);


const setPath = (obj, name, value) => {
    const segs = name.split('.');
    let cur = obj;
    // A list takes numbers only
    const fits = (part) => !Array.isArray(cur) || isIndex(part);
    for (let i = 0; i < segs.length - 1; i++) {
        if (!fits(segs[i])) return;
        if (!hasOwn(cur, segs[i])) cur[segs[i]] = isIndex(segs[i + 1]) ? [] : {};
        cur = cur[segs[i]];
        if (cur === null || typeof cur !== 'object') return;
    }
    if (fits(segs[segs.length - 1])) cur[segs[segs.length - 1]] = value;
};
const deletePath = (obj, name) => {
    const segs = name.split('.');
    let cur = obj;
    for (let i = 0; i < segs.length - 1; i++) {
        if (!hasOwn(cur, segs[i]) || cur[segs[i]] === null || typeof cur[segs[i]] !== 'object') return;
        cur = cur[segs[i]];
    }
    delete cur[segs[segs.length - 1]];
};

/**
 * Convert the values of a record (one that passed typeErrors and the validation) to the planned types, in place.
 * Number: numeric string -> number, empty -> omitted. Checkbox: a submitted form value is true (JSON: booleans kept,
 * "false" -> false, "true"/"on"/the declared value -> true, "" counts as absent), absent -> false where absentFalse. Multi: a single value becomes [value].
 */
const coerceRecord = (plan, data, opts = {}) => {
    for (const [name, { kind, absentFalse: planAbsentFalse }] of plan) {
        // opts.partial (PUT): never infer false from absence; the caller applies data-t-fields itself
        const absentFalse = opts.partial ? false : planAbsentFalse;
        if (!kind || kind === 'text') continue;
        const v = getPath(data, name);
        if (kind === 'number') {
            if (v === undefined) continue;
            if (v === null || (typeof v === 'string' && v.trim() === '')) deletePath(data, name);
            else if (typeof v === 'string') { const n = Number(v.trim()); setPath(data, name, n === 0 ? 0 : n); }
        } else if (kind === 'checkbox') {
            if (v === undefined || v === null) { if (absentFalse) setPath(data, name, false); }
            else if (!opts.json) setPath(data, name, true);
            else if (v === '') { if (absentFalse) setPath(data, name, false); else deletePath(data, name); }
            else if (typeof v === 'string') setPath(data, name, v.toLowerCase() !== 'false');
        } else if (kind === 'multi') {
            if (typeof v === 'string') { if (v === '') deletePath(data, name); else setPath(data, name, [v]); }
        }
    }
    return data;
};

// ---- Scaffold ----

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const inputFor = (f, withId) => {
    const attrs = [`name="${esc(f.name)}"`];
    if (f.required) attrs.push('required');
    if (f.maxlength !== null && f.maxlength !== undefined) attrs.push(`maxlength="${f.maxlength}"`);
    if (f.minlength !== null && f.minlength !== undefined) attrs.push(`minlength="${f.minlength}"`);
    if (f.min !== null && f.min !== undefined) attrs.push(`min="${f.min}"`);
    if (f.max !== null && f.max !== undefined) attrs.push(`max="${f.max}"`);
    if (f.pattern) attrs.push(`pattern="${esc(f.pattern)}"`);
    if (f.type === 'enum') {
        const opts = (f.options || []).map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
        return `<select ${withId ? `id="f-${esc(f.name)}" ` : ''}${attrs.join(' ')}>${opts}</select>`;
    }
    // A radio group is a fieldset with a legend (#120): the options are the labels, the legend names the field
    if (f.type === 'radio') {
        const opts = Array.isArray(f.options) && f.options.length ? f.options : null;
        const radios = opts
            ? opts.map(o => `<label><input type="radio" ${attrs.join(' ')} value="${esc(o)}"> ${esc(o)}</label>`).join(' ')
            : `<input type="radio" ${attrs.join(' ')}>`;
        return `<fieldset><legend>${esc(f.name)}</legend> ${radios}</fieldset>`;
    }
    // id / label for are linked so that an error message can name the field (#120)
    const idAttr = withId ? `id="f-${esc(f.name)}" ` : '';
    // A file control: accept and required only (#107)
    if (f.type === 'file') return `<input type="file" ${idAttr}name="${esc(f.name)}"${f.accept ? ` accept="${esc(f.accept)}"` : ''}${f.required ? ' required' : ''}>`;
    if (f.type === 'checkbox' || f.type === 'boolean') return `<input type="checkbox" ${idAttr}${attrs.filter(a => a.startsWith('name=')).join(' ')}>`;
    const typeMap = { string: 'text', unknown: 'text', object: 'text' };
    const type = typeMap[f.type] || f.type;
    if (isMultiline(f)) return `<textarea ${idAttr}${attrs.join(' ')}></textarea>`;
    return `<input type="${esc(type)}" ${idAttr}${attrs.join(' ')}>`;
};

// Whether an entity takes what visitors sent: a new record by a form for anyone or for members, with an email field or data-t-notify.
// forms: those of the entity in allForms of scanProjectWriteSchema(), if any
const takesVisitorData = (forms) => (forms || []).some(f => f.kind === 'POST' && ['public', 'user'].includes(f.access) && (f.notify || f.emailFields.length > 0));

// The level that a data-t-read asks for (#113): a value that is neither of the two is the stronger one
const readLevelOf = (value) => (String(value || '').trim().toLowerCase() === 'owner' ? 'owner' : 'admin');
// The data that an element with a data-t-read is about, null when it stands where it has no effect
const readTarget = (el) => (el.tagName.toLowerCase() === 'form' ? entityFromHref(el.getAttribute('action'))
    : el.hasAttribute('data-t-source') ? entityFromHref(el.getAttribute('href')) : null);

// Generates {'<entity>/index.html': ..., '<entity>/edit.html': ...} using only documented Bracify attributes.
// opts.admin: only the administrator can open them
const scaffoldFiles = (schema, opts = {}) => {
    const access = opts.admin ? '\n    <meta name="bracify-access" content="admin">' : '';
    const e = schema.entity;
    const fields = schema.fields.filter(f => f.name !== 'id' && f.type !== 'object');
    const listed = fields.filter(f => f.type !== 'password'); // the list page does not get a password
    const nameOf = (f) => f.name;
    const hasFile = fields.some(f => f.type === 'file');
    // A file value is { url, name, size, type } (#107): the list page shows an image for an accept that mentions image/, else a link
    const listCell = (f) => {
        if (f.type !== 'file') return `<td>{${e}.${f.name}}</td>`;
        const url = `${e}.${f.name}.url`;
        return /image\//i.test(f.accept || '')
            ? `<td><img data-t-if="${url}" src="{${url}}" alt=""></td>`
            : `<td><a data-t-if="${url}" href="{${url}}">{${e}.${f.name}.name}</a></td>`;
    };
    const head = (title) => `<!DOCTYPE html>
<html lang="${current()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">${access}
    <title>${esc(title)}</title>
    <link data-t-source="${e}" href="_sys/data/${e}.json">
    <script src="../bracify.js"></script>
</head>`;
    const index = `${head(t('scaffold.listTitle', { entity: e }))}
<body>
    <h1>${esc(e)}</h1>
    <p><a href="edit.html">${esc(t('scaffold.new'))}</a></p>
    <table>
        <thead>
            <tr>${listed.map(f => `<th>${esc(f.name)}</th>`).join('')}<th></th></tr>
        </thead>
        <tbody>
            <tr data-t-list="${e}">
                ${listed.map(listCell).join('\n                ')}
                <td>
                    <a href="edit.html?id={${e}.id}">${esc(t('scaffold.edit'))}</a>
                    <form method="POST" action="/_sys/data/${e}.json?id={${e}.id}&_method=DELETE" style="display:inline">
                        <input type="hidden" name="data-t-redirect" value="index.html">
                        <button type="submit">${esc(t('scaffold.delete'))}</button>
                    </form>
                </td>
            </tr>
        </tbody>
    </table>
</body>
</html>
`;
    // Each row: the linked label, the control and the message of that field (_sys.errors.<name>, #120)
    // current: the edit form also shows the file now stored in a file field, as a link (only when there is one)
    const rowsOf = (current) => fields.map(f => {
        const err = `<p data-t-if="_sys.errors.${esc(f.name)}" class="error">{_sys.errors.${esc(f.name)}}</p>`;
        const head = f.type === 'radio' ? '' : `<label for="f-${esc(f.name)}">${esc(nameOf(f))}</label> `;
        const now = current && f.type === 'file' ? ` <span data-t-if="${e}.${f.name}.url"><a href="{${e}.${f.name}.url}">{${e}.${f.name}.name}</a></span>` : '';
        // The edit form never makes a file input required: a PUT without a new file keeps the stored file (#107)
        const control = current && f.type === 'file' ? inputFor({ ...f, required: false }, true) : inputFor(f, true);
        return `        <div>${head}${control}${now} ${err}</div>`;
    }).join('\n');
    const rows = rowsOf(false), editRows = rowsOf(true);
    const enctype = hasFile ? ' enctype="multipart/form-data"' : '';
    const summary = `<p data-t-if="_sys.query.error" class="error">{_sys.query.error}</p>`;
    const edit = `<!DOCTYPE html>
<html lang="${current()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">${access}
    <title>${esc(t('scaffold.editTitle', { entity: e }))}</title>
    <link data-t-source="${e}" href="_sys/data/${e}.json?id={?id}&_limit=1">
    <script src="../bracify.js"></script>
</head>
<body>
    <h1>${esc(e)}</h1>
    <!-- Edit: bound to the record given by ?id= (POST never overwrites; PUT updates the record with the hidden id, rewriting only the submitted fields and those listed in data-t-fields) -->
    <form data-t-if="_sys.query.id" data-t-scope="${e}" method="POST" action="/_sys/data/${e}.json?_method=PUT"${enctype} data-t-redirect="index.html">
        ${summary}
        <input type="hidden" name="id">
${editRows}
        <button type="submit">${esc(t('scaffold.save'))}</button>
        <a href="index.html">${esc(t('scaffold.cancel'))}</a>
    </form>
    <!-- Create: empty form (no ?id=) -->
    <form data-t-if="!_sys.query.id" method="POST" action="/_sys/data/${e}.json"${enctype} data-t-redirect="index.html">
        ${summary}
${rows}
        <button type="submit">${esc(t('scaffold.save'))}</button>
        <a href="index.html">${esc(t('scaffold.cancel'))}</a>
    </form>
</body>
</html>
`;
    return { [`${e}/index.html`]: index, [`${e}/edit.html`]: edit };
};

// The inbox page of an entity (#108): <entity>/inbox.html, only the administrator can open it. Newest first, 50 per page,
// every field with its label, the time received and a delete button. Documented Bracify attributes only.
// opts.labels: { field name: label } of the notify form.
const INBOX_PAGE = 50;
const inboxFile = (schema, opts = {}) => {
    const e = schema.entity;
    const labels = opts.labels && typeof opts.labels === 'object' ? opts.labels : {};
    const shown = schema.fields.filter(f => f.name !== 'id' && f.name !== 'received_at' && f.type !== 'object' && f.type !== 'password');
    // A label is text: markup is escaped and a label holding a placeholder brace is not used (the field name is shown instead)
    const labelOf = (name) => {
        const l = Object.prototype.hasOwnProperty.call(labels, name) ? labels[name] : null;
        return typeof l === 'string' && l.trim() !== '' && !/[{}]/.test(l) ? l.trim() : name;
    };
    // A file field (#107) is a link with the file name, only when a file was sent
    const rows = shown.map(f => f.type === 'file'
        ? `                <dt data-t-if="${e}.${f.name}.url">${esc(labelOf(f.name))}</dt>\n                <dd data-t-if="${e}.${f.name}.url"><a href="{${e}.${f.name}.url}">{${e}.${f.name}.name}</a></dd>`
        : `                <dt>${esc(labelOf(f.name))}</dt>\n                <dd style="white-space: pre-wrap">{${e}.${f.name}}</dd>`).join('\n');
    const title = `${t('scaffold.inbox')}: ${e}`;
    return `<!DOCTYPE html>
<html lang="${current()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="bracify-access" content="admin">
    <title>${esc(title)}</title>
    <link data-t-source="${e}" href="/_sys/data/${e}.json?_sort=received_at&_order=desc&_limit=${INBOX_PAGE}&_offset={_sys.query._offset}">
    <script src="../bracify.js"></script>
</head>
<body>
    <h1>${esc(title)}</h1>
    <p data-t-if="_sys.query.error" class="error">{_sys.query.error}</p>
    <p data-t-if="!${e}">${esc(t('scaffold.none'))}</p>
    <div data-t-list="${e}" class="inbox-item">
        <dl>
            <dt>${esc(t('scaffold.received'))}</dt>
            <dd>{${e}.received_at}</dd>
${rows}
        </dl>
        <form method="POST" action="/_sys/data/${e}.json?_method=DELETE&id={${e}.id}">
            <button type="submit">${esc(t('scaffold.delete'))}</button>
        </form>
        <hr>
    </div>
    <p>
        <a data-t-if="_sys.query._offset:gt=0" href="?_offset={_sys.query._offset - ${INBOX_PAGE}}">${esc(t('scaffold.previous'))}</a>
        <a data-t-if="${e}._total:gt={_sys.query._offset + ${INBOX_PAGE}}" href="?_offset={_sys.query._offset + ${INBOX_PAGE}}">${esc(t('scaffold.next'))}</a>
    </p>
</body>
</html>
`;
};

// An include whose path is known only at render time
const DYNAMIC_INCLUDE_RE = /data-t-include\s*=\s*(?:"[^"]*\{|'[^']*\{|[^\s"'>]*\{)/i;

// The names of some inputs, each once
const nameGroup = () => ({ all: new Set(), passwords: new Set() });
const addNames = (group, names) => {
    for (const n of names.all) group.all.add(n);
    for (const n of names.passwords) group.passwords.add(n);
};

// What an HTML file brings into a page, as names only (nothing of the document is kept): all: its password and file inputs; free:
// those that belong to no form yet; owned: Map(id -> those with form="id"); includes: { path, free: the free ones inside it, inner:
// the paths of the includes inside it }
const partFrom = (document) => {
    const part = { all: nameGroup(), free: nameGroup(), owned: new Map(), includes: [] };
    const free = [];
    for (const el of document.querySelectorAll('input[name]')) {
        const names = secretInputs([el]);
        if (!names.all.length) continue;
        addNames(part.all, names);
        const owner = el.getAttribute('form');
        if (owner !== null) {
            if (!part.owned.has(owner)) part.owned.set(owner, nameGroup());
            addNames(part.owned.get(owner), names);
        } else if (!el.closest('form')) { addNames(part.free, names); free.push([el, names]); }
    }
    for (const el of document.querySelectorAll('[data-t-include]')) {
        const include = { path: el.getAttribute('data-t-include'), free: nameGroup(), inner: [] };
        if (!include.path) continue;
        for (const [input, names] of free) if (el.contains(input)) addNames(include.free, names);
        if (!el.closest('form')) include.inner = Array.from(el.querySelectorAll('[data-t-include]'), e => e.getAttribute('data-t-include')).filter(Boolean);
        part.includes.push(include);
    }
    return part;
};

// Adds the password and file inputs that reach a form through such an include to `secretOutside` and `passwords` of the form (so
// only their names count): those of every file that the path can stand for, and of the parts that those include. Three ways: the
// include is in the form; the form and an input with form="id" are in different files of a page; or the part holds the form and
// the page fills it (a layout). Which file it is depends on the visitor, so all of them count.
//   keys: the files (as normKey gives them); formsOf: Map(key -> the forms found there); parts: Map(key -> partFrom), for the
//   files parsed so far; read(key): the HTML, '' when missing
const addDynamicInputs = async (keys, normKey, formsOf, parts, read) => {
    const memo = (fn, seen = new Map()) => (key) => { if (!seen.has(key)) seen.set(key, fn(key)); return seen.get(key); };
    const isDynamic = (includePath) => includePath.includes('{');
    const EMPTY = partFrom(new JSDOM('').window.document);
    const partOf = memo((key) => {
        const html = read(key);
        return /<input|data-t-include/i.test(html) ? partFrom(new JSDOM(html).window.document) : EMPTY;
    }, parts);
    const targetsOf = (includePath) => {
        if (!isDynamic(includePath)) return [normKey(includePath)];
        return keys.filter(holeMatcher(normKey(includePath.replace(/\{[^{}]*\}/g, '\u0000')).split('\u0000')));
    };
    const byId = (forms) => {
        const map = new Map();
        for (const form of forms) if (form.id) map.has(form.id) ? map.get(form.id).push(form) : map.set(form.id, [form]);
        return map;
    };
    // Everything that an include can bring in, worked out once per path. dynamic: whether a path on the way is known only at render
    // time; filled, pageOwned: the inputs of the pages that use the include, inside it and with form="id"; joined: see below
    const reach = memo((includePath) => {
        const found = new Set(), paths = new Set([includePath]);
        const all = nameGroup(), free = nameGroup(), owned = new Map(), forms = [];
        for (const p of paths) {
            for (const key of targetsOf(p)) {
                if (found.has(key)) continue;
                found.add(key);
                const part = partOf(key);
                addNames(all, part.all);
                addNames(free, part.free);
                for (const [id, names] of part.owned) { if (!owned.has(id)) owned.set(id, nameGroup()); addNames(owned.get(id), names); }
                for (const form of formsOf.get(key) || []) forms.push(form);
                for (const inc of part.includes) paths.add(inc.path);
            }
        }
        return { keys: found, dynamic: Array.from(paths).some(isDynamic), all, free, owned, forms, ids: byId(forms), filled: nameGroup(), pageOwned: new Map(), joined: new Set() };
    });
    const extra = new Map(); // form -> the groups of names to add (shared between forms)
    const add = (form, group) => { if (!extra.has(form)) extra.set(form, new Set()); extra.get(form).add(group); };
    // The forms of one side with the inputs that name them on the other
    const join = (ids, owned) => {
        const [small, large] = ids.size < owned.size ? [ids, owned] : [owned, ids];
        for (const id of small.keys()) if (large.has(id)) for (const form of ids.get(id)) add(form, owned.get(id));
    };

    for (const forms of formsOf.values()) {
        for (const form of forms) for (const p of form.dynamicParts) add(form, reach(p).all);
    }
    const reached = new Set();
    for (const key of keys) {
        const { includes, owned } = partOf(key);
        const used = Array.from(new Set(includes.map(inc => reach(inc.path))));
        if (used.some(r => r.dynamic)) {
            const own = byId(formsOf.get(key) || []);
            for (const r of used) {
                reached.add(r);
                join(own, r.owned);
                // Collected per include, so that a page is not compared with every form behind it
                if (!r.keys.has(key)) for (const [id, names] of owned) if (r.ids.has(id)) { if (!r.pageOwned.has(id)) r.pageOwned.set(id, nameGroup()); addNames(r.pageOwned.get(id), names); }
            }
            const withForms = used.filter(r => r.ids.size), withOwned = used.filter(r => r.owned.size);
            for (const a of withForms) for (const b of withOwned) if (!a.joined.has(b)) { a.joined.add(b); join(a.ids, b.owned); }
            for (const inc of includes) {
                const r = reach(inc.path);
                if (!r.dynamic || !r.forms.length) continue;
                addNames(r.filled, inc.free);
                for (const p of inc.inner) addNames(r.filled, reach(p).free);
            }
        }
        // Yield between files so a large project does not stall request handling
        await new Promise(r => setImmediate(r));
    }
    for (const r of reached) {
        join(r.ids, r.pageOwned);
        if (r.filled.all.size) for (const form of r.forms) add(form, r.filled);
    }
    // Forms behind the same includes get the same groups: these are put together once
    let last = null, names = null;
    for (const [form, groups] of extra) {
        if (!last || last.size !== groups.size || Array.from(groups).some(g => !last.has(g))) {
            names = nameGroup();
            for (const group of groups) addNames(names, group);
            last = groups;
        }
        form.secretOutside = [...(form.secretOutside || []), ...names.all];
        form.passwords = [...form.passwords, ...names.passwords];
    }
};

// Why a scan failed, for the log and the build: the file (from the top of the project) and the kind of the error
const unread = (e, file) => Object.assign(e, { projectFile: file });
const scanFailure = (e) => {
    if (!e || !e.code) return logText(e && e.message);
    const reason = t(`scan.${{ EACCES: 'permission', EPERM: 'permission', EBUSY: 'busy' }[e.code] || 'other'}`);
    return logText(`${e.projectFile ? `${e.projectFile}: ` : ''}${reason} (${e.code})`);
};

// The write forms of a whole project, per entity (the server's getWriteSchema, shared with the CLI build). Map(entity -> forms),
// with `publicAccess`, `userAccess` and `ownerAccess` (Map(entity -> Set of kinds): what data-t-access="public", "user" and "owner" open;
// "user" opens POST only, #112, "owner" PUT and DELETE only, and "public" neither of those for data that has a creator, #113),
// `readAccess` (Map(entity -> 'owner' | 'admin'): what data-t-read says in any file), `readValues` (Map(entity -> Set of the levels
// written)), `hasUnreadPart` (a part that may have a data-t-read cannot be read), `allForms` (every write form, DELETE ones included) and `nameForms` (those,
// and the forms under names that start with ".", in .htm files and of layouts that pages fill: only for the names of the password and file
// fields, see fieldNamesOf in ssr-data.cjs).
// resolveInclude(path) returns a partial's HTML, '' when refused, null when missing, and throws when it cannot be read.
// Throws when a file cannot be read (see scanFailure): the caller must not take the result for complete. A folder without the permission to read
// it is only reported with warn(line) and `hasUnreadFolder`: one folder that has nothing to do with the site must not stop all of its data.
async function scanProjectWriteSchema(root, resolveInclude, { warn = () => { } } = {}) {
    const byEntity = new Map();
    const publicAccess = new Map(), userAccess = new Map(), ownerAccess = new Map();
    // Every write form, DELETE ones included, per entity: where a refusal finds its page, language and labels (#120)
    const allForms = new Map();
    // Includes are resolved only inside the forms and for layouts whose partial holds a <form> (each partial is
    // read once per scan); other files are never parsed. This is far cheaper than a full include/layout
    // render per page.
    const partials = new Map();
    let hasDynamic = false; // whether some include has a path known only at render time
    let inDots = false; // scanning the files under names that start with ".": what cannot be read there counts as missing
    const resolve = (includePath) => {
        if (!partials.has(includePath)) {
            let part = null;
            try { part = resolveInclude(includePath); } catch (e) { if (!inDots && !isMissing(e)) throw unread(e, normalizeIncludePath(includePath)); }
            if (part && DYNAMIC_INCLUDE_RE.test(part)) hasDynamic = true;
            partials.set(includePath, part);
        }
        return partials.get(includePath);
    };
    // Whether a partial matches re, directly or through the parts includesOf(partial) finds in it (memoized per scan)
    const FORM_RE = /<form[\s>]/i;
    const INCLUDE_RE = /data-t-include\s*=\s*["']([^"'{]+)["']/gi;
    const leadsTo = (re, includesOf) => {
        const flags = new Map();
        const leads = (includePath, stack = []) => {
            if (stack.length === 0 && flags.has(includePath)) return flags.get(includePath);
            let found = false;
            const partial = stack.includes(includePath) || stack.length >= 10 ? null : resolve(includePath);
            if (partial) {
                if (re.test(partial)) found = true;
                else {
                    for (const p of includesOf(partial)) {
                        if (leads(p, [...stack, includePath])) { found = true; break; }
                    }
                }
            }
            if (stack.length === 0) flags.set(includePath, found);
            return found;
        };
        return leads;
    };
    const leadsToForm = leadsTo(FORM_RE, (html) => Array.from(html.matchAll(INCLUDE_RE), m => m[1]));
    // A form="id" attribute (#125), however it is written; a match elsewhere only fills a part more. The paths are read
    // in every way an attribute may be written.
    const ANY_INCLUDE_RE = /data-t-include\s*=\s*(?:"([^"{]+)"|'([^'{]+)'|([^\s"'>{]+))/gi;
    const leadsToOutside = leadsTo(/\bform\s*=/i, (html) => Array.from(html.matchAll(ANY_INCLUDE_RE), m => (m[1] || m[2] || m[3]).replace(/&amp;/g, '&')));
    // A file that some scanned page filled as a layout (static include path, partial with slots) is counted
    // through those pages, not on its own; any other file (unused layout, dynamic include paths) is counted as is.
    const rootDir = path.resolve(root);
    const normKey = (p) => {
        const k = path.posix.normalize(String(p).replace(/\\/g, '/').replace(/^(?:\.?\/)+/, ''));
        return process.platform === 'win32' ? k.toLowerCase() : k;
    };
    const usedLayouts = new Set();
    const scanned = []; // { key, forms, namesOnly } per scanned file
    const dots = [], htm = [];
    let hasUnreadFolder = false;
    const relOf = (file) => path.relative(rootDir, file).split(path.sep).join('/');
    const files = walkHtml(rootDir, {
        dots, htm,
        onError: (e, dir) => {
            if (dir === rootDir || !['EACCES', 'EPERM'].includes(e.code)) throw unread(e, relOf(dir) || '.');
            hasUnreadFolder = true;
            warn(`[Bracify] WARNING: the folder ${logText(relOf(dir))} cannot be read (no permission), so password fields that only its forms have are not known`);
        }
    });
    // A file of the project, '' when it is gone (or cannot be read, under a name that starts with ".")
    const readHtml = (file) => {
        try { return fs.readFileSync(file, 'utf-8'); } catch (e) {
            if (inDots || isMissing(e)) return '';
            throw unread(e, relOf(file));
        }
    };
    // Every data-t-read of the project (#113). Each file is read as it is written: a page that is put together has nothing more.
    const readValues = new Map();
    let hasUnreadPart = false;
    const knownFiles = new Set([...files, ...htm, ...dots].map(file => normKey(relOf(file))));
    const findReads = (html, key) => {
        // Parts that the walk does not come to: other extensions, and links
        for (const m of html.matchAll(ANY_INCLUDE_RE)) {
            const includePath = (m[1] || m[2] || m[3]).replace(/&amp;/g, '&'), partKey = normKey(includePath);
            if (knownFiles.has(partKey)) continue;
            knownFiles.add(partKey);
            let part = null;
            try { part = resolveInclude(includePath); } catch (e) { if (!isMissing(e)) hasUnreadPart = true; }
            if (part) findReads(part, partKey);
        }
        if (!/data-t-read/i.test(html)) return;
        const document = new JSDOM(html).window.document;
        for (const el of document.querySelectorAll('[data-t-read]')) {
            const entity = readTarget(el), value = el.getAttribute('data-t-read').trim(), level = readLevelOf(value);
            if (!entity) { warn(`[Access] WARNING: ${logText(key)}: data-t-read="${logText(value)}" has no effect here; write it on a form or a <link data-t-source> of the data`); continue; }
            if (level !== value.toLowerCase()) warn(`[Access] WARNING: ${logText(key)}: data-t-read="${logText(value)}" of "${entity}" is not known, so only the administrator gets this data; write owner or admin`);
            if (!readValues.has(entity)) readValues.set(entity, new Set());
            readValues.get(entity).add(level);
        }
    };
    const parts = new Map(); // key -> partFrom, of the files that are parsed here
    for (const [i, file] of [...files, ...htm, ...dots].entries()) {
        const namesOnly = i >= files.length; // not a form of the project: it opens, checks and changes nothing
        if (file === dots[0]) inDots = true;
        const html = readHtml(file);
        findReads(html, normKey(relOf(file)));
        if (DYNAMIC_INCLUDE_RE.test(html)) hasDynamic = true;
        if (!FORM_RE.test(html)) {
            // No <form> of its own: only a page including a form layout can contribute
            const includes = Array.from(html.matchAll(INCLUDE_RE), m => m[1]);
            if (!includes.some(p => leadsToForm(p))) continue;
        }
        const page = '/' + relOf(file), key = normKey(relOf(file));
        const onDocument = (document) => parts.set(key, partFrom(document));
        const forms = scanWriteForms(html, resolve, leadsToForm, (p) => { if (!namesOnly) usedLayouts.add(normKey(p)); }, { includeDelete: true, page, leadsToOutside, onDocument });
        if (forms.length) scanned.push({ key, forms, namesOnly });
        // Yield between files so a large project does not stall request handling
        await new Promise(r => setImmediate(r));
    }
    if (hasDynamic) {
        inDots = false;
        const paths = new Map([...files, ...htm, ...dots].map(file => [normKey(relOf(file)), file]));
        const formsOf = new Map(scanned.map(s => [s.key, s.forms]));
        await addDynamicInputs(Array.from(paths.keys()), normKey, formsOf, parts, (key) => {
            const file = paths.get(key);
            if (!file) return resolve(key) || '';
            inDots = key.split('/').some(s => s.startsWith('.'));
            try { return readHtml(file); } finally { inDots = false; }
        });
    }
    const nameForms = new Map();
    const everyField = new Map(); // the name of a password input -> isEveryField
    for (const { key, forms, namesOnly } of scanned) {
        for (const form of forms) {
            if (!nameForms.has(form.entity)) nameForms.set(form.entity, []);
            nameForms.get(form.entity).push(form);
            for (const name of form.passwords) {
                if (!everyField.has(name)) everyField.set(name, isEveryField(name));
                if (everyField.get(name)) warn(`[Bracify] WARNING: ${form.entity}: a password input whose name is only "${logText(name)}" may be any field, so pages get only the id and the created / updated times of this data`);
            }
        }
        if (namesOnly || usedLayouts.has(key)) continue;
        for (const form of forms) {
            if (!allForms.has(form.entity)) allForms.set(form.entity, []);
            allForms.get(form.entity).push(form);
            const opened = form.access === 'public' ? publicAccess : form.access === 'user' && form.kind === 'POST' ? userAccess
                : form.access === 'owner' && form.kind !== 'POST' ? ownerAccess : null;
            if (opened) {
                if (!opened.has(form.entity)) opened.set(form.entity, new Set());
                opened.get(form.entity).add(form.kind);
            } else if (form.access === 'user') {
                warn(`[Access] WARNING: ${logText(form.page)}: data-t-access="user" opens new records (POST) only; this ${form.kind} form of "${form.entity}" stays for the administrator`);
            } else if (form.access === 'owner') {
                warn(`[Access] WARNING: ${logText(form.page)}: data-t-access="owner" opens updates and deletes only; this POST form of "${form.entity}" stays for the administrator`);
            } else if (form.access) {
                warn(`[Access] WARNING: ${logText(form.page)}: data-t-access="${logText(form.access)}" opens nothing; write public, user or owner`);
            }
            if (form.kind === 'DELETE') continue;
            if (!byEntity.has(form.entity)) byEntity.set(form.entity, []);
            byEntity.get(form.entity).push(form);
        }
    }
    const readAccess = new Map();
    for (const [entity, levels] of readValues) {
        if (levels.size > 1) warn(`[Access] WARNING: "${entity}" has both data-t-read="owner" and data-t-read="admin", so only the administrator gets this data`);
        readAccess.set(entity, levels.has('admin') ? 'admin' : 'owner');
    }
    // Data with a creator is never changed by everyone
    for (const [entity, kinds] of publicAccess) {
        if (!readAccess.has(entity) && !ownerAccess.has(entity)) continue;
        const closed = ['PUT', 'DELETE'].filter(kind => kinds.delete(kind));
        if (closed.length) warn(`[Access] WARNING: data-t-access="public" does not open ${closed.join(' and ')} of "${entity}", because it has data-t-access="owner" or data-t-read`);
    }
    byEntity.publicAccess = publicAccess;
    byEntity.userAccess = userAccess;
    byEntity.ownerAccess = ownerAccess;
    byEntity.readAccess = readAccess;
    byEntity.readValues = readValues;
    byEntity.hasUnreadPart = hasUnreadPart;
    byEntity.allForms = allForms;
    byEntity.nameForms = nameForms;
    byEntity.hasUnreadFolder = hasUnreadFolder;
    return byEntity;
}

module.exports = { FIELD_NAME_RE, isIndex, scanProjectWriteSchema, scanFailure, inboxFile, scan, isMultiline, validateRecord, validateRecordErrors, scanWriteForms, validateWriteForms, validateWriteFormsErrors, buildTypePlan, typeErrors, typeErrorsStructured, legacyText, coerceRecord, getPath, setPath, deletePath, walkHtml, takesVisitorData, scaffoldFiles, readLevelOf, readTarget, isValidEntityName, entityFromHref, isConfirmForm, formKind };

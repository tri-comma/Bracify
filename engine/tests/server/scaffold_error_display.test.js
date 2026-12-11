import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// Issue #120: the Studio scaffold's edit page shows input errors (docs/ja/studio.md: <label>, the summary
// {_sys.query.error} and the per-field {_sys.errors.<field>}). The generated form is the starting point of a user without
// IT expertise: the messages must name the field (a linked <label>) and appear next to it.
//
// Seams assumed (internal design, brief120.md, "Scaffold"):
//   - in each form of <entity>/edit.html: every control has id="f-<name>" and a <label for="f-<name>"> whose text is the field name
//   - a <p data-t-if="_sys.query.error" class="error">{_sys.query.error}</p> is the first element of each form
//   - after each control a <p data-t-if="_sys.errors.<name>" class="error">{_sys.errors.<name>}</p> (dotted names as they are)
//   - a radio group (if the scaffold generates one) is in <fieldset><legend>

const require = createRequire(import.meta.url);
const scanner = require('../../server/schema-scanner.cjs');

const schema = {
    entity: 'posts',
    fields: [
        { name: 'id', type: 'string' },
        { name: 'title', type: 'string', required: true, maxlength: 80 },
        { name: 'views', type: 'number', min: 0 },
        { name: 'status', type: 'enum', options: ['draft', 'published'] },
        { name: 'featured', type: 'checkbox' },
        { name: 'meta.isbn', type: 'string', maxlength: 17 },
        { name: 'body', type: 'text', maxlength: 500 }
    ]
};
const FIELDS = ['title', 'views', 'status', 'featured', 'meta.isbn', 'body'];

const edit = () => new JSDOM(scanner.scaffoldFiles(schema)['posts/edit.html']).window.document;
const controlOf = (form, name) => form.querySelector(`[name="${name}"]`);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();

test('scaffold edit page: both forms (edit and create) have a linked label for every field', () => {
    const forms = edit().querySelectorAll('form');
    assert.strictEqual(forms.length, 2);
    for (const form of forms) {
        for (const name of FIELDS) {
            const c = controlOf(form, name);
            assert.ok(c, `${name} control`);
            assert.strictEqual(c.getAttribute('id'), `f-${name}`, `${name}: id`);
            const label = form.querySelector(`label[for="f-${name}"]`);
            assert.ok(label, `${name}: <label for="f-${name}">`);
            assert.strictEqual(text(label), name, `${name}: the label text is the field name`);
        }
    }
});

test('scaffold edit page: each form starts with the summary and has a per-field error paragraph', () => {
    for (const form of edit().querySelectorAll('form')) {
        const first = Array.from(form.children).find(el => el.tagName !== 'INPUT' || el.getAttribute('type') !== 'hidden');
        assert.strictEqual(first.tagName, 'P', 'the summary is the first visible element of the form');
        assert.strictEqual(first.getAttribute('data-t-if'), '_sys.query.error');
        assert.strictEqual(first.getAttribute('class'), 'error');
        assert.strictEqual(first.textContent.trim(), '{_sys.query.error}');
        for (const name of FIELDS) {
            const p = form.querySelector(`p[data-t-if="_sys.errors.${name}"]`);
            assert.ok(p, `${name}: error paragraph`);
            assert.strictEqual(p.getAttribute('class'), 'error', `${name}: class`);
            assert.strictEqual(p.textContent.trim(), `{_sys.errors.${name}}`, `${name}: text`);
        }
    }
});

test('scaffold edit page: a field\'s error paragraph comes right after its control', () => {
    for (const form of edit().querySelectorAll('form')) {
        for (const name of FIELDS) {
            const c = controlOf(form, name);
            const sel = `p[data-t-if="_sys.errors.${name}"]`;
            const wrapper = c.parentElement !== form ? c.parentElement : null;
            // Directly after the control, or inside / right after the row that wraps it
            const found = (c.nextElementSibling && c.nextElementSibling.matches(sel))
                || (wrapper && (wrapper.querySelector(sel) || (wrapper.nextElementSibling && wrapper.nextElementSibling.matches(sel))));
            assert.ok(found, `${name}: the paragraph is next to the control`);
        }
    }
});

test('scaffold edit page: radio groups, when generated, are in a fieldset with a legend; no other markup was invented', () => {
    for (const html of Object.values(scanner.scaffoldFiles({ entity: 'posts', fields: [{ name: 'id' }, { name: 'kind', type: 'radio', options: ['a', 'b'] }] }))) {
        const d = new JSDOM(html).window.document;
        for (const r of d.querySelectorAll('input[type="radio"]')) {
            const fs = r.closest('fieldset');
            assert.ok(fs && fs.querySelector('legend'), 'a radio is in a <fieldset> with a <legend>');
        }
    }
    // The generated page stays valid and documented: no script besides the engine tag
    const d = edit();
    assert.deepStrictEqual(Array.from(d.querySelectorAll('script')).map(s => s.getAttribute('src')), ['../bracify.js']);
});

test('scaffold: the list page (delete forms) is unchanged by #120 (no error markup needed)', () => {
    const d = new JSDOM(scanner.scaffoldFiles(schema)['posts/index.html']).window.document;
    assert.ok(d.querySelector('form[action*="_method=DELETE"]'));
});

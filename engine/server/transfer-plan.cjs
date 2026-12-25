// What an import would do (docs/ja/data-transfer.md), worked out from the file and the data before anything is written. No side
// effects. The same function makes the screen that is shown and the records that are written.
const crypto = require('crypto');
const scanner = require('./schema-scanner.cjs');
const uploads = require('./uploads.cjs');
const { RECORD_META, sameContent } = require('../lib/engine.cjs');
const { unguard, inspect, counted } = require('./transfer-format.cjs');
const { cellText, valueAt, isBlank, isPart } = require('./transfer-fields.cjs');

const MODES = [['add', 'Add new records'], ['update', 'Update records with the same id'], ['replace', 'Replace all records']];
const DATE_ORDERS = [['ymd', 'Year/Month/Day'], ['mdy', 'Month/Day/Year'], ['dmy', 'Day/Month/Year']];
const SHOWN = { errors: 50, changes: 10, added: 3, removed: 20, lines: 10 };
const CONTROL = /[\u0000-\u001f\u007f]/;
const EXPONENT = /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i;
const BROKEN = /^(?:#{3,}|#(?:N\/A|NAME\?|REF!|VALUE!|DIV\/0!|NUM!|NULL!|SPILL!|CALC!))$/;
const CELL_MAX = 32767; // characters of a cell in Excel
const NUMBER_MAX = 100; // characters: the check of a number takes a time that grows with the square of its length

// Whether a name looks like that of a password. Full-width letters and half-width kana are the same as the usual ones. An unknown name
// with "pass" counts as one: a value that is hidden for nothing does less harm than a password that is shown.
const PASSWORD = /pass(?:word|wd|code|phrase)|pwd|pw(?![a-z])|パスワード|パスコード|パスフレーズ|暗証|秘密/i;
const ORDINARY = /(?<![a-z])(?:com|encom|by|tres|over|under|sur)pass|pass(?:enger|age|ant|ing|ion|ive|port|over|through|book|e[drs](?![a-z]))/gi;
const looksLikePassword = (name) => {
    const text = name.normalize('NFKC');
    return PASSWORD.test(text.replace(/([a-z0-9])(?=[A-Z])/g, '$1 ')) || PASSWORD.test(text) || /pass/i.test(text.replace(ORDINARY, ' '));
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const toLf = (s) => s.replace(/\r\n?/g, '\n');
const short = (v) => {
    const chars = Array.from(isBlank(v) ? '(empty)' : (typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 220));
    return chars.length > 100 ? chars.slice(0, 100).join('') + '...' : chars.join('');
};
// Names for a sentence, the first 20
const listed = (names) => `${names.slice(0, 20).map(n => short(n)).join(', ')}${names.length > 20 ? ' ...' : ''}`;
const sameValue = (a, b) => (isBlank(a) && isBlank(b)) || sameContent({ v: a }, { v: b });

// --- Dates and times as spreadsheets write them ---
const pad = (n) => String(n).padStart(2, '0');
const DATES = {
    ymd: [/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/, [1, 2, 3]],
    mdy: [/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/, [3, 1, 2]],
    dmy: [/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/, [3, 2, 1]]
};
// YYYY-MM-DD is always read: nothing else can be meant by it
const dateParts = (text, order) => {
    const [shape, places] = DATES[/^\d{4}-\d{2}-\d{2}$/.test(text) ? 'ymd' : order];
    const m = shape.exec(text);
    return m && places.map(i => m[i]);
};
const readDate = (text, order) => {
    const m = dateParts(text, order);
    if (!m) return null;
    const [y, mo, d] = m;
    const real = new Date(Date.UTC(2000, 0, 1));
    real.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
    return real.getUTCMonth() === Number(mo) - 1 && real.getUTCDate() === Number(d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
};
const readTime = (text) => {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([ap]m))?$/i.exec(text);
    if (!m) return null;
    let hour = Number(m[1]);
    if (m[4]) {
        if (hour < 1 || hour > 12) return null;
        hour = (hour % 12) + (/p/i.test(m[4]) ? 12 : 0);
    }
    if (hour > 23 || Number(m[2]) > 59 || Number(m[3] || 0) > 59) return null;
    return `${pad(hour)}:${m[2]}${m[3] && m[3] !== '00' ? ':' + m[3] : ''}`;
};
const READ = {
    date: readDate,
    time: readTime,
    'datetime-local': (text, order) => {
        const m = /^([^T ]{8,10})[T ](.{4,11})$/.exec(text);
        const date = m && readDate(m[1], order), time = m && readTime(m[2]);
        return date && time ? `${date}T${time}` : null;
    },
    month: (text) => (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(text) ? text : null),
    week: (text) => (/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(text) ? text : null)
};
// Whether a text has the chosen order, but no order makes it a day (30 February)
const isNoDay = (text, order) => !!dateParts(text, order) && !Object.keys(DATES).some(o => readDate(text, o));
const NOT_READ = {
    date: 'is not a date in the chosen "Date order"', 'datetime-local': 'is not a date and time in the chosen "Date order"',
    time: 'is not a time (such as 09:30)', month: 'is not a month (such as 2026-12)', week: 'is not a week (such as 2026-W05)'
};

// --- Columns and fields ---
const badName = (name) => name === '' || name.length > 200 || CONTROL.test(name) || !name.split('.').every(isPart) || (name.startsWith('_') && !RECORD_META.includes(name));

// Where each column of a CSV goes: [{ header, name (null: not imported), locked, invalid, candidates }]. chosen: the user's choices
// ({ name }, 'new' or 'skip') by column.
function mapColumns(header, chosen, info) {
    const targets = ['id', ...info.targets.map(t => t.name), ...RECORD_META];
    const plain = (s) => s.trim().toLowerCase();
    const byName = new Map();
    for (const t of targets) byName.set(plain(t), [...(byName.get(plain(t)) || []), t]);
    const barred = (name) => info.passwordNames.has(name) || info.fileNames.has(name);
    const columns = header.map((h, i) => {
        const column = { index: i, header: h, name: null, locked: false, invalid: false, isNew: false };
        const label = Array.from(info.labels.get(h.replace(/\s+/g, ' ').trim().toLowerCase()) || []);
        // A column that may be a password or a file is never read. The name of another field is that field, whatever the labels are.
        const exists = targets.includes(h);
        if (barred(h) || (!exists && label.some(barred))) return { ...column, locked: true, isPassword: info.passwordNames.has(h) || (!info.fileNames.has(h) && label.some(n => info.passwordNames.has(n))) };
        column.invalid = !exists && badName(h);
        // Only what can be chosen on the screen: it must show where a column goes
        const found = exists ? [h] : byName.get(plain(h)) || label.filter(n => targets.includes(n));
        const choice = chosen[i];
        if (choice === 'skip') return column;
        if (choice && choice.name !== undefined && targets.includes(choice.name)) return { ...column, name: choice.name };
        if (choice !== 'new' && found.length === 1) return { ...column, name: found[0] };
        if (column.invalid || (choice !== 'new' && looksLikePassword(h))) return column;
        return { ...column, name: h, isNew: !exists };
    });
    return { columns, targets };
}

// What is wrong with the columns as a whole
function columnErrors(columns, columnOf) {
    const errors = [];
    const headers = new Set(), names = new Map();
    for (const c of columns) {
        if (c.header === '' && !c.name) errors.push(`Column ${c.index + 1} has no name in the first row.`);
        else if (headers.has(c.header)) errors.push(`The column "${short(c.header)}" is in the file twice.`);
        headers.add(c.header);
        if (c.name === null) continue;
        if (names.get(c.name) === c.header) continue; // said above
        if (names.has(c.name)) errors.push(`The columns "${short(names.get(c.name))}" and "${short(c.header)}" both go to "${short(c.name)}". Choose "Do not import" for one of them.`);
        else names.set(c.name, c.header);
    }
    const paths = Array.from(names.keys()).map(name => ({ name, path: columnOf(name).path }));
    const byPath = new Map(paths.map(p => [JSON.stringify(p.path), p.name]));
    for (const { name, path } of paths) {
        for (let i = 1; i < path.length; i++) {
            const parent = byPath.get(JSON.stringify(path.slice(0, i)));
            if (parent !== undefined) errors.push(`"${short(parent)}" and "${short(name)}" cannot both be imported: one is a part of the other. Choose "Do not import" for one of them.`);
        }
    }
    return errors;
}

// --- Values ---
const problem = (text) => ({ error: text });
// A list or a group from the file. stored: the value it replaces (a whole number that was rounded is fine when it is the same)
const checkNested = (value, stored) => {
    const found = inspect(value);
    if (found.unsafe) return `has the name "${found.unsafe}", which cannot be used`;
    if (found.tooDeep) return 'has lists or groups nested too deep';
    if (found.infinite) return 'has a number that is too large';
    const lost = found.large.find(([path, v]) => valueAt(stored, path) !== v);
    return lost ? `has a whole number with too many digits${lost[0].length ? ` ("${short(lost[0].join('.'))}")` : ''}: the last ones would change. Write it as a text, in quotation marks` : null;
};

// One cell of a CSV: { same } (as exported: the stored value stays), { value }, { none } (no value) or { error }
function convertCell(cell, column, stored, info, options) {
    const { kind, format } = column;
    if (stored !== undefined || cell === '') {
        if (toLf(cell) === toLf(cellText(info.shownValue(column.path, stored), column))) return { same: true };
    }
    const text = unguard(cell);
    const isText = kind === 'text' && !(stored !== null && typeof stored === 'object');
    if (cell === '' || (!isText && cell.trim() === '')) {
        if (stored === undefined) return { none: true };
        return kind === 'text' && typeof stored !== 'object' ? { value: '' } : kind === 'checkbox' ? { value: false } : { none: true };
    }
    if (BROKEN.test(cell)) return problem('was broken by the spreadsheet: it shows ##### or an error instead of the value');
    if (cell.length === CELL_MAX) return problem('has 32,767 characters, the most a cell in Excel holds, so its end may be missing. Use a JSON file for long texts');
    const trimmed = text.trim();
    if (isText) {
        if (!format) return { value: text };
        const value = READ[format](trimmed, options.dates);
        if (value !== null) return { value };
        return problem((format === 'date' || format === 'datetime-local') && isNoDay(trimmed.split(/[T ]/)[0], options.dates) ? 'is not a day that exists' : NOT_READ[format]);
    }
    if (kind === 'number') {
        if (trimmed.length > NUMBER_MAX) return problem('must be a number');
        // What Excel writes for a long number: the digits after the first ones are gone
        if (text === cell && EXPONENT.test(trimmed)) return problem('has lost digits in the spreadsheet (such as 4.90123E+12). Export the data again, and leave this column as it is');
        const digits = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(trimmed) ? trimmed.replace(/,/g, '') : trimmed;
        if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(digits)) return problem('must be a number');
        const n = Number(digits);
        if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) return problem('is a number that is too large');
        return { value: n === 0 ? 0 : n, rounded: digitsOf(digits) !== digitsOf(String(n)) };
    }
    if (kind === 'checkbox') {
        const v = { true: true, 1: true, false: false, 0: false }[trimmed.toLowerCase()];
        return v === undefined && !column.inForm ? problem('must be TRUE or FALSE') : { value: v === undefined ? text : v };
    }
    if (kind === 'multi' && trimmed[0] !== '[') return { value: [text] };
    let value;
    try { value = JSON.parse(trimmed); } catch (e) { value = undefined; }
    if (value === null || typeof value !== 'object') return problem(kind === 'multi' ? 'must be one value or a list such as ["red","blue"]' : 'must be a list or a group of values written as JSON');
    const wrong = checkNested(value, stored);
    return wrong ? problem(wrong) : { value };
}

// A decimal number as its digits and the place of its point: 1.50, 0.15e1 and 1.5 are the same
function digitsOf(text) {
    const [, whole, part = '', exp = '0'] = /^[+-]?(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text);
    const all = (whole + part).replace(/^0+/, ''), digits = all.replace(/0+$/, '');
    return digits ? `${digits}e${Number(exp) - part.length + all.length - digits.length}` : '0';
}

// Puts a value at a path; false when something that is not a group is in the way
function putAt(record, path, value) {
    let at = record;
    for (const key of path.slice(0, -1)) {
        const next = hasOwn(at, key) ? at[key] : undefined;
        if (isBlank(next)) at[key] = {};
        else if (!isObj(next)) return false;
        at = at[key];
    }
    at[path[path.length - 1]] = value;
    return true;
}
function removeAt(record, path) {
    const parent = valueAt(record, path.slice(0, -1));
    if (isObj(parent)) delete parent[path[path.length - 1]];
}

// Partial update, as with PUT: groups are merged, everything else is replaced
const merge = (base, patch) => {
    const out = { ...base };
    for (const key of Object.keys(patch)) out[key] = isObj(patch[key]) && isObj(out[key]) ? merge(out[key], patch[key]) : patch[key];
    return out;
};

// Whether a group with a stored password or file in it is null in the new record: that would take them out. shown: `before` without them.
const nullsKept = (kept, record, before, shown, at = '') => {
    const inList = (value, name) => (Array.isArray(value) ? value.some(v => inList(v, name))
        : isObj(value) && Object.keys(value).some(key => kept.kindOf(`${name}.${key}`) === 'parent' && (value[key] === null || inList(value[key], `${name}.${key}`))));
    return Object.keys(record).some(key => {
        const name = at ? `${at}.${key}` : key;
        if (kept.kindOf(name) !== 'parent') return false;
        const now = record[key], was = valueAt(before, [key]), rest = valueAt(shown, [key]);
        if (sameValue(was, rest) || sameValue(now, was) || sameValue(now, rest)) return false;
        return now === null || (Array.isArray(now) ? inList(now, name) : isObj(now) && nullsKept(kept, now, was, rest, name));
    });
};

const isTime = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString() === v;

// The values of a record as { name: value }, groups opened, for showing what changes
const leavesOf = (record) => {
    const out = new Map();
    const visit = (value, name) => {
        if (isObj(value) && Object.keys(value).length && !uploads.idOfValue(value)) for (const key of Object.keys(value)) visit(value[key], name ? `${name}.${key}` : key);
        else if (name && !uploads.idOfValue(value)) out.set(name, value);
    };
    visit(Object.fromEntries(Object.entries(record).filter(([k]) => k !== 'id' && !RECORD_META.includes(k))), '');
    return out;
};

// Lines of the file with the same note: "Rows 3, 7 and 5 more: ..."
class Notes {
    constructor(word) { this.word = word; this.byText = new Map(); }
    add(text, line) {
        if (!this.byText.has(text)) this.byText.set(text, { lines: [], count: 0 });
        const note = this.byText.get(text);
        note.count++;
        if (note.lines.length < SHOWN.lines) note.lines.push(line);
    }
    list() {
        return Array.from(this.byText, ([text, { lines, count }]) => {
            const more = count - lines.length;
            return `${this.word}${count > 1 ? 's' : ''} ${lines.join(', ')}${more ? ` and ${more.toLocaleString('en-US')} more` : ''}: ${text}`;
        });
    }
}

/**
 * file: { type: 'csv', header, rows } or { type: 'json', single, rows } (transfer-format.cjs)
 * info: describeEntity(); stored: Map(id -> { record, json }), in the order of the data; single: whether it is one-record data (#149)
 * options: { mode, dates, mapping }
 * Resolves { columns, targets, counts, errors, errorCount, warnings, changes, added, removedIds, puts, ... }; `puts` go to
 * recordsOf(), the rest is for the screen.
 */
async function planImport(file, info, stored, single, options) {
    const isCsv = file.type === 'csv';
    const mode = single ? 'update' : options.mode;
    const word = isCsv ? 'Row' : 'Record';
    const out = {
        mode, columns: [], targets: [], usesDates: false, counts: { added: 0, updated: 0, unchanged: 0, skipped: 0, removed: 0 },
        errors: [], errorCount: 0, warnings: [], changes: [], added: [], removedIds: [], puts: [], replace: mode === 'replace', canImport: false, allSkipped: false, passwordNotice: ''
    };
    const fail = (text, line) => {
        if (++out.errorCount <= SHOWN.errors) out.errors.push(line === undefined ? text : `${word} ${line}: ${text}`);
    };
    const notes = new Notes(word);

    // --- The file as a whole ---
    if (!file.rows.length) { fail('The file has no records.'); return out; }
    if (single && file.rows.length > 1) { fail('This data holds one record (site settings, for example), so the file must hold one record too.'); return out; }
    if (file.single && !single && stored.size) { fail('The file holds one record without [ ], and this data is a list of records. Put the record in [ ] and give it an id, and choose the file again.'); return out; }

    let columns = [], locked = [];
    if (isCsv) {
        const mapped = mapColumns(file.header, options.mapping, info);
        Object.assign(out, mapped);
        for (const text of columnErrors(mapped.columns, info.columnOf)) fail(text);
        columns = mapped.columns.filter(c => c.name !== null).map(c => ({ ...c, ...(c.name === 'id' || RECORD_META.includes(c.name) ? { path: null } : info.columnOf(c.name)) }));
        out.usesDates = columns.some(c => c.format === 'date' || c.format === 'datetime-local');
        locked = mapped.columns.filter(c => c.locked).map(c => ({ ...c, path: info.columnOf(c.header).path }));
        if (!out.errorCount && !columns.length) fail('No column of the file is imported.');
        if (out.errorCount) return out;
    }
    const idColumn = columns.find(c => c.name === 'id');
    const fields = columns.filter(c => c.path);
    const metaColumns = columns.filter(c => RECORD_META.includes(c.name));
    const rawId = (row) => {
        if (!isCsv) return row.record.id;
        if (!idColumn) return undefined;
        const cell = row.cells[idColumn.index];
        // An id with a broken number would come back as a new record
        const id = unguard(cell);
        return stored.has(id) ? id : stored.has(cell) ? cell : id === cell && EXPONENT.test(cell) ? null : id;
    };
    if (mode === 'update' && !single && !(file.single && !stored.size) && file.rows.every(r => { const id = rawId(r); return id === undefined || id === ''; })) {
        fail(`The file has no id${idColumn || !isCsv ? 's' : ' column'}, so it is not known which records to update. Export the data to get a file with the ids, or choose "Add new records".`);
        return out;
    }

    // --- Each record ---
    const seen = new Map(); // id -> line
    const given = new Set();
    // Values that are not imported, by the names of their fields. A file that is only what an export wrote for the stored one is none.
    const foundPasswords = new Set(), foundFiles = new Set();
    const foundPassword = (name, value) => { if (!isBlank(value)) foundPasswords.add(name); };
    const foundFile = (before) => (name, value, path) => { if (!isBlank(value) && !(before && sameValue(value, valueAt(before, path)))) foundFiles.add(name); };
    let since = Date.now();
    for (const row of file.rows) {
        if (Date.now() - since > 10) { await new Promise(resolve => setImmediate(resolve)); since = Date.now(); }
        const { line } = row;

        // The id
        let id = rawId(row);
        if (id === null || (id !== undefined && !['string', 'number'].includes(typeof id))) { fail('the id cannot be read. A long number may have lost digits in the spreadsheet: export the data again, and leave the id column as it is.', line); continue; }
        id = id === undefined ? '' : String(id);
        if (single) {
            if (id !== '' && id !== '__default__') { fail('this data holds one record without an id. Leave the id empty.', line); continue; }
            id = '__default__';
        } else if (id === '' && file.single) id = '__default__';
        const known = id !== '' && stored.has(id);
        if (id !== '' && !known) {
            const wrong = id.length > 200 ? 'the id is longer than 200 characters.'
                : id !== id.trim() ? 'the id has a space before or after it.'
                    : CONTROL.test(id) || !id.isWellFormed() ? 'the id has a character that cannot be used.'
                        : id.includes('{') && id.includes('}') ? 'the id has { and } in it, which cannot be used.'
                            : BROKEN.test(id) ? 'the id was broken by the spreadsheet.'
                                : id === '__default__' && (stored.size || file.rows.length > 1) ? 'the id "__default__" is only for data that holds one record.' : null;
            if (wrong) { fail(wrong, line); continue; }
        }
        if (id !== '') {
            if (seen.has(id)) { fail(`the id "${short(id)}" is the same as in ${word.toLowerCase()} ${seen.get(id)}. Each record needs an id of its own.`, line); continue; }
            seen.set(id, line);
        }
        if (known && mode === 'add') { out.counts.skipped++; continue; }

        // The record as it will be
        const old = known ? stored.get(id) : null;
        const before = old ? old.record : null;
        const errorsBefore = out.errorCount;
        const times = {};
        let next = before && mode === 'update' ? structuredClone(before) : {};
        if (isCsv) {
            for (const { index, header, isPassword, path } of locked) {
                const cell = row.cells[index];
                if (isPassword) foundPassword(header, cell);
                else if (cell !== '' && toLf(cell) !== toLf(cellText(before ? valueAt(before, path) : undefined, { isFile: true }))) foundFiles.add(header);
            }
            for (const column of fields) {
                const now = before ? valueAt(before, column.path) : undefined;
                const cell = row.cells[column.index];
                const r = convertCell(cell, column, now, info, options);
                if (r.error) { fail(`${short(column.name)} ${r.error}: "${short(cell)}"`, line); continue; }
                if (r.none) { removeAt(next, column.path); continue; }
                if (r.same && now === undefined) continue;
                let value = r.same ? structuredClone(now) : r.value;
                if (!r.same && typeof value === 'object') {
                    value = info.fileNames.takeOut(info.passwordNames.takeOut(value, column.path, foundPassword), column.path, foundFile(before));
                }
                if (!putAt(next, column.path, value)) { fail(`${short(column.name)} cannot be saved: "${short(column.path.slice(0, -1).join('.'))}" is not a group of values in this record.`, line); continue; }
                if (r.same) continue;
                if (typeof value === 'string' && !column.format) {
                    if (typeof now === 'string' && /^0\d+$/.test(now) && value === now.replace(/^0+/, '')) notes.add(`${short(column.name)} may have lost the 0 at its start in the spreadsheet.`, line);
                    else if (unguard(cell) === cell && EXPONENT.test(value) && /e\+/i.test(value)) notes.add(`${short(column.name)} may have lost digits in the spreadsheet (such as 1.23E+11).`, line);
                }
                if (r.rounded) notes.add(`${short(column.name)} has more digits than can be kept, so the last ones change.`, line);
                if (typeof value === 'number' && !column.inForm && /^'?0\d/.test(cell)) notes.add(`${short(column.name)} is a number in this data, so the 0 at its start is not kept.`, line);
            }
            for (const c of metaColumns) times[c.name] = unguard(row.cells[c.index]);
        } else {
            const wrong = checkNested(row.record, before || undefined);
            if (wrong) { fail(`the record ${wrong}.`, line); continue; }
            const { id: _, ...sent } = row.record;
            info.passwordNames.takeOut(sent, [], foundPassword);
            info.fileNames.takeOut(sent, [], foundFile(before));
            for (const key of RECORD_META) { if (hasOwn(sent, key)) times[key] = sent[key]; delete sent[key]; }
            for (const key of Object.keys(sent)) given.add(key);
            next = mode === 'update' && before ? merge(next, sent) : sent;
        }
        if (out.errorCount > errorsBefore) continue;

        if (before) {
            // Passwords and files are never in the file: the stored ones stay
            if (info.passwords.length || info.files.length) {
                next = nullsKept(info.kept, next, before, info.kept.strip(structuredClone(before))) ? null : info.kept.refillLists(before, next, info.choices);
                if (!next) { fail('a stored password or file would be lost, because the list or group it is in changed. Change that field with "Edit" or with a form of the project, and leave it as it is in the file.', line); continue; }
            }
            for (const key of RECORD_META) { if (hasOwn(before, key)) next[key] = before[key]; else delete next[key]; }
            if (hasOwn(before, 'id')) next = { ...next, id: before.id }; // a number in the data file stays one
            if (sameContent(before, next)) { out.counts.unchanged++; out.puts.push({ id, json: old.json, keep: true }); continue; }
        }

        // The rules of the forms, for what changes
        const differs = (name) => {
            if (!before || !sameValue(scanner.getPath(next, name), scanner.getPath(before, name))) return true;
            return name.split('.').slice(0, -1).some((_, i, all) => { const parent = all.slice(0, i + 1).join('.'), v = scanner.getPath(next, parent); return !isBlank(v) && typeof v !== 'object' && !sameValue(v, scanner.getPath(before, parent)); });
        };
        const checked = new Map(Array.from(info.plan).filter(([name]) => info.kept.kindOf(name) !== 'secret' && differs(name)));
        const long = Array.from(checked).filter(([name, p]) => p.kind === 'number' && String(scanner.getPath(next, name)).length > NUMBER_MAX);
        for (const [name] of long) { fail(`${name} must be a number`, line); checked.delete(name); }
        let wrong = scanner.typeErrorsStructured(checked, next, { json: true });
        if (!wrong.length) wrong = scanner.validateWriteFormsErrors(info.forms, next).filter(e => checked.has(e.field));
        for (const e of wrong) {
            const v = scanner.getPath(next, e.field);
            fail(scanner.legacyText(e) + (isBlank(v) || typeof v === 'object' ? '' : `: "${short(v)}"`), line);
        }
        if (out.errorCount > errorsBefore) continue;
        scanner.coerceRecord(checked, next, { json: true, partial: true });
        if (before && sameContent(before, next)) { out.counts.unchanged++; out.puts.push({ id, json: old.json, keep: true }); continue; }

        for (const key of RECORD_META) if (!before && !isBlank(times[key]) && !isTime(times[key])) notes.add(`the time in ${key} cannot be read, so the time of the import is used.`, line);
        out.counts[before ? 'updated' : 'added']++;
        out.puts.push({ id, line, record: next, isNew: !before, times });

        // Examples
        const shown = leavesOf(info.withoutPasswords(next));
        if (before && out.changes.length < SHOWN.changes) {
            const was = leavesOf(info.withoutPasswords(before));
            const names = Array.from(new Set([...was.keys(), ...shown.keys()])).filter(n => !(was.has(n) && shown.has(n) && sameContent({ v: was.get(n) }, { v: shown.get(n) })));
            out.changes.push({ id: short(id), fields: names.map(n => ({ name: short(n), before: short(was.get(n)), after: short(shown.get(n)) })) });
        } else if (!before && out.added.length < SHOWN.added) {
            out.added.push({ id: id === '' ? 'new' : short(id), fields: Array.from(shown, ([n, v]) => ({ name: short(n), value: short(v) })).filter(f => f.value !== '(empty)') });
        }
    }

    // --- What goes, and what to look out for ---
    const { warnings } = out;
    const { added, updated, skipped } = out.counts;
    if (!out.errorCount && added && info.passwords.length) {
        out.passwordNotice = `The new records have no password (${listed(info.passwords)}), because passwords are never imported. After the import, enter them with a form of the project.`;
        warnings.push(out.passwordNotice);
    }
    // With errors, not every line was read: what is missing in the file is not known
    if (out.replace && !out.errorCount) {
        let withPassword = 0, files = 0;
        for (const [id, { record }] of stored) {
            if (seen.has(id)) continue;
            out.counts.removed++;
            if (out.removedIds.length < SHOWN.removed) out.removedIds.push(short(id));
            if (info.passwords.length && !sameContent(record, info.withoutPasswords(record))) withPassword++;
            files += uploads.collectIds(record).size;
        }
        if (withPassword) warnings.push(`The passwords of ${counted(withPassword, 'record')} that ${withPassword === 1 ? 'is' : 'are'} not in the file are removed with ${withPassword === 1 ? 'it' : 'them'}.`);
        if (files) warnings.push(`${counted(files, 'uploaded file')} of the removed records ${files === 1 ? 'stays' : 'stay'} in _sys/uploads, and may still open for those who know the address. For files nobody may see, delete the records with "Delete" on the Data screen instead.`);
        const names = new Set(isCsv ? fields.map(f => f.path[0]) : given);
        const missing = info.columns.filter(c => !c.isFile && (isCsv ? !fields.some(f => f.path.every((key, i) => c.path[i] === key)) : !names.has(c.path[0])));
        const lost = missing.filter(c => Array.from(seen.keys()).some(id => stored.has(id) && !isBlank(valueAt(stored.get(id).record, c.path))));
        if (lost.length) warnings.push(`These fields get no values from the file, so their values are removed from every record: ${listed(lost.map(c => c.name))}`);
    }
    if (foundPasswords.size) warnings.push(`Passwords are not imported: ${listed([...foundPasswords])}. The stored ones stay.`);
    if (foundFiles.size) warnings.push(`Files are not imported: ${listed([...foundFiles])}. The stored ones stay. Add new ones with a form of the project.`);
    const fresh = out.columns.filter(c => c.isNew).map(c => c.name);
    if (fresh.length) warnings.push(`New fields: ${listed(fresh)}. Choose "Do not import" if you do not need them.`);
    const secretLike = isCsv ? fresh.filter(looksLikePassword) : Array.from(given).filter(n => looksLikePassword(n) && !info.tops.includes(n));
    // The Data screen hides the values of the names the forms cannot have (extraFields in studio-data.cjs)
    const isHiddenThere = (name) => !scanner.FIELD_NAME_RE.test(isCsv ? info.columnOf(name).path[0] : name);
    for (const [names, end] of [
        [secretLike.filter(n => !isHiddenThere(n)), 'saved, exported and shown like any other text.'],
        [secretLike.filter(isHiddenThere), 'saved and exported like any other text. The Data screen shows them as "Hidden".']
    ]) if (names.length) warnings.push(`${listed(names)}: no form of the project has a password field with this name, so the values would be ${end}`);
    // The Data screen has no input for a name the forms cannot have
    const isShownOnly = (name) => !scanner.FIELD_NAME_RE.test(name) && !name.startsWith('_') && !looksLikePassword(name) && !info.tops.includes(name);
    const shownOnly = Array.from(new Set(isCsv ? fresh.map(n => info.columnOf(n).path[0]) : given)).filter(isShownOnly);
    if (shownOnly.length) warnings.push(`The Data screen will show ${listed(shownOnly)} but cannot edit them, because their names have characters other than A-Z, a-z, 0-9, "_", "-" and ".". To edit them there, first make a form for this data in which the input has a name such as tel and the label ${short(shownOnly[0])}, then choose this file again.`);
    warnings.push(...notes.list().slice(0, SHOWN.errors));

    out.allSkipped = !out.errorCount && skipped === file.rows.length;
    out.canImport = !out.errorCount && added + updated + out.counts.removed > 0;
    return out;
}

// The records to write, in the order of the file: [{ id, json }]. Those that stay as they are only when everything is replaced.
function recordsOf(plan, now) {
    const time = now.toISOString();
    const puts = [];
    plan.puts.forEach((p, i) => {
        if (p.keep) { if (plan.replace) puts.push({ id: p.id, json: p.json }); return; }
        const { _created_at: created, _updated_at: updated, ...record } = p.record;
        if (p.isNew) {
            record._created_at = isTime(p.times._created_at) ? p.times._created_at : time;
            record._updated_at = isTime(p.times._updated_at) ? p.times._updated_at : time;
        } else {
            if (created !== undefined) record._created_at = created;
            record._updated_at = time;
        }
        // A new id keeps the order of the file (records are listed by id), and cannot repeat among 50,000
        const id = p.id || now.getTime().toString(36) + i.toString(36).padStart(4, '0') + crypto.randomInt(36 ** 6).toString(36).padStart(6, '0');
        puts.push({ id, json: JSON.stringify(record) });
    });
    return puts;
}

module.exports = { MODES, DATE_ORDERS, looksLikePassword, planImport, recordsOf, short, listed };

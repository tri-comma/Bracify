// The files of Studio's export and import (docs/ja/data-transfer.md): CSV and JSON as text, the "'" that protects a cell from the
// spreadsheet, the text encodings. No side effects, and nothing here logs: a file is not trusted, and may hold personal data.
const UserError = require('./user-error.cjs');

// Fixed limits of a file that is imported
const LIMITS = { bytes: 10 * 1024 * 1024, records: 50000, columns: 200, cells: 1000000, depth: 50 };
const count = (n) => n.toLocaleString('en-US');
const TOO_MANY = {
    columns: `The file has more than ${LIMITS.columns} columns.`,
    records: `The file has more than ${count(LIMITS.records)} records. Split it into smaller files.`,
    cells: `The file has more than ${count(LIMITS.cells)} cells. Split it into smaller files.`
};

// --- The protecting "'" ---
// Spreadsheets run a cell that starts with = + - @ as a formula, and rewrite a text that reads as a number, a date, a time or
// true / false (Japanese ones read full-width digits too). Such a cell gets one "'" in front; the same condition takes it off, so
// every text comes back as it was.
const half = (s) => s.replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\uFFE5/g, '\u00A5');
const SAFE_NUMBER = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
const FORMULA = /^\s*[=+\-@]|^[\t\r\n]/;
const NUMBER = /^\(?-?[\u00A5$\u20AC\u00A3]?\s*(?=[.,]?\d)[\d,\s]*(?:\.[\d\s]*)?(?:e\s*[+-]?\s*\d+)?\s*[-%\u00A5$\u20AC\u00A3]*\)?$/i;
const FRACTION = /^\d+\s+\d+\/\d+$/;
const DATE = '(?:\\d{3,4}[-/.]\\d{1,2}(?:[-/.]\\d{1,2})?|\\d{1,2}[-/.]\\d{1,2}(?:[-/.]\\d{1,4})?|\\d{1,2}[-/.]\\d{3,4})';
const TIME = '\\d{1,9}\\s*:\\s*(?:\\d{1,9}(?:\\s*:\\s*\\d{0,9}(?:[.,]\\d*)?)?)?(?:\\s*[ap]m?)?';
const DATETIME = new RegExp(`^(?:${DATE}|${TIME}|${DATE}(?:T|\\s+)${TIME}(?:Z|[+-]\\d{2}:?\\d{2})?|[\\d.]{1,9}\\s*[ap]m?)$`, 'i');
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const MONTH = new RegExp(`^(?:\\d{1,4}[-/ ]*${MON}(?:[-/, ]*\\d{1,4})?|${MON}[-/, ]*\\d{1,4}(?:[-/, ]+\\d{1,4})?)$`, 'i');
const JA = /^(?:(?:明治|大正|昭和|平成|令和|[mtshr])\s*(?:\d{1,2}|元)\s*[年./-]\s*\d{1,2}\s*[月./-]\s*\d{1,2}\s*日?|(?:(?:明治|大正|昭和|平成|令和)?\s*(?:\d{1,4}|元)\s*年\s*)?\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?|(?:午前|午後)?\s*\d{1,2}\s*時\s*\d{1,2}\s*分(?:\s*\d{1,2}\s*秒)?)$/i;
const BOOL = /^(?:true|false)$/i;
const READ_AS_VALUE = [NUMBER, FRACTION, DATETIME, MONTH, JA, BOOL];

const risky = (value) => {
    const core = value.replace(/^'+/, '');
    if (core.length <= 11 && SAFE_NUMBER.test(core)) return false; // 42, 4.5: read as a number, the text stays the same
    const s = half(core);
    // One space for a run of them: the patterns would take a time that grows with the square of the run
    const t = s.trim().replace(/\s+/g, ' ');
    return FORMULA.test(s) || READ_AS_VALUE.some(r => r.test(t));
};
const guard = (text) => (risky(text) ? "'" + text : text);
const unguard = (cell) => (cell[0] === "'" && risky(cell) ? cell.slice(1) : cell);
// Spreadsheets show 11 characters of a number, and save what they show
const guardNumber = (n) => { const s = String(n); return s.length > 11 || /e/i.test(s) ? "'" + s : s; };

// --- CSV ---
const quote = (cell) => (/[",;\t\r\n]|^\s|\s$/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell);
const csvLine = (cells) => cells.map(quote).join(',') + '\r\n';

// The separator: the one used most in the first line, outside quotes
const separatorOf = (text) => {
    const found = { ',': 0, '\t': 0, ';': 0 };
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') quoted = !quoted;
        else if (quoted) continue;
        else if (c === '\n' || c === '\r') break;
        else if (c in found) found[c]++;
    }
    return found['\t'] > found[','] && found['\t'] >= found[';'] ? '\t' : found[';'] > found[','] ? ';' : ',';
};

// { header: [text], rows: [{ line, cells }] }, the cells as they are in the file. line: the row number a spreadsheet shows (the
// header is 1). Rows with nothing in them are left out, and so are the columns after the last one with something in it.
function parseCsv(text) {
    const sep = separatorOf(text);
    const plain = sep === '\t' ? /[^\t\r\n]*/y : sep === ';' ? /[^;\r\n]*/y : /[^,\r\n]*/y;
    const rows = [];
    let at = 0, line = 0, cells = 0, records = 0;
    while (at < text.length) {
        line++;
        const row = [];
        for (;;) {
            let cell;
            if (text[at] === '"') {
                const start = ++at;
                let doubled = false;
                for (;;) {
                    at = text.indexOf('"', at);
                    if (at < 0) throw new UserError(`Row ${line}: a cell starts with a quotation mark (") that is never closed. Save the file again as CSV from your spreadsheet.`);
                    if (text[at + 1] !== '"') break;
                    doubled = true;
                    at += 2;
                }
                cell = text.slice(start, at++);
                if (doubled) cell = cell.replace(/""/g, '"');
                if (at < text.length && ![sep, '\r', '\n'].includes(text[at])) throw new UserError(`Row ${line}: there is text after a closing quotation mark ("). Save the file again as CSV from your spreadsheet.`);
            } else {
                plain.lastIndex = at;
                cell = plain.exec(text)[0];
                at += cell.length;
            }
            row.push(cell);
            if (row.length > LIMITS.cells) throw new UserError(TOO_MANY.columns);
            if (text[at] !== sep) break;
            at++;
        }
        if (text[at] === '\r' && text[at + 1] === '\n') at += 2; else at++;
        if (row.every(c => c === '')) continue;
        if (++records > LIMITS.records + 1) throw new UserError(TOO_MANY.records);
        // The header does not count. Empty cells at the end may belong to no column: they count below, once the columns are known.
        if (records > 1) {
            while (row[row.length - 1] === '') row.pop();
            if ((cells += row.length) > LIMITS.cells) throw new UserError(TOO_MANY.cells);
        }
        rows.push({ line, cells: row });
    }
    if (!rows.length) throw new UserError('The file is empty.');
    const header = rows.shift().cells;
    // Columns after the last name with nothing in them: some spreadsheets write them
    let width = header.length;
    while (width > 0 && header[width - 1] === '' && rows.every(r => !r.cells[width - 1])) width--;
    if (width > LIMITS.columns) throw new UserError(TOO_MANY.columns);
    if (rows.length * width > LIMITS.cells) throw new UserError(TOO_MANY.cells);
    header.length = width;
    for (const r of rows) {
        if (r.cells.length > width) throw new UserError(`Row ${r.line} has more cells than the first row. Check that the first row has a name for every column.`);
        while (r.cells.length < width) r.cells.push('');
    }
    return { header: header.map(unguard), rows };
}

// --- JSON ---
// How deep lists and groups are nested, counted without reading the values
const depthOf = (text) => {
    let depth = 0, deepest = 0, quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (quoted) { if (c === 92) i++; else if (c === 34) quoted = false; }
        else if (c === 34) quoted = true;
        else if (c === 91 || c === 123) { if (++depth > deepest) deepest = depth; }
        else if (c === 93 || c === 125) depth--;
    }
    return deepest;
};

// Names that must never become a key
const UNSAFE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

// What is wrong with a value of a JSON file: { unsafe: a name that cannot be used, tooDeep, infinite, large: [[path, value]] of the
// whole numbers that were rounded when they were read }
function inspect(value) {
    const out = { unsafe: null, tooDeep: false, infinite: false, large: [] };
    const stack = [[value, []]];
    while (stack.length) {
        const [v, at] = stack.pop();
        if (typeof v === 'number') {
            if (!Number.isFinite(v)) out.infinite = true;
            else if (Number.isInteger(v) && !Number.isSafeInteger(v)) out.large.push([at, v]);
        }
        if (v === null || typeof v !== 'object') continue;
        if (at.length >= LIMITS.depth) { out.tooDeep = true; continue; }
        for (const key of Object.keys(v)) {
            if (UNSAFE_NAMES.has(key)) out.unsafe = key;
            // The path is only needed for numbers, and to know the depth
            const inner = v[key];
            if (typeof inner === 'number' || (inner !== null && typeof inner === 'object')) stack.push([inner, [...at, key]]);
        }
    }
    return out;
}

// { single: whether the file holds one record without [ ], rows: [{ line, record }] }
function parseJson(text) {
    if (depthOf(text) > LIMITS.depth) throw new UserError(`The file has lists or groups nested more than ${LIMITS.depth} deep.`);
    let data;
    try { data = JSON.parse(text); } catch (e) {
        // The message of the error holds a piece of the file: only the place is used
        const found = String(e.message).match(/at position (\d+)(?: \(line \d+ column \d+\))?$/);
        const before = found ? text.slice(0, Number(found[1])).split(/\r\n|\r|\n/) : null;
        throw new UserError('The file is not valid JSON' + (before ? ` (near line ${before.length}, column ${before[before.length - 1].length + 1}).` : '.'));
    }
    const single = data !== null && typeof data === 'object' && !Array.isArray(data);
    const list = single ? [data] : data;
    if (!Array.isArray(list)) throw new UserError('The file must hold a list of records.');
    if (list.length > LIMITS.records) throw new UserError(TOO_MANY.records);
    let cells = 0;
    list.forEach((record, i) => {
        if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new UserError(`Record ${i + 1} is not a record (a group of names and values).`);
        const names = Object.keys(record).length;
        if (names > LIMITS.columns) throw new UserError(`Record ${i + 1} has more than ${LIMITS.columns} fields.`);
        cells += names;
    });
    if (cells > LIMITS.cells) throw new UserError(TOO_MANY.cells);
    return { single, rows: list.map((record, i) => ({ line: i + 1, record })) };
}

// --- Text encodings ---
const ENCODINGS = [['auto', 'Detect automatically'], ['utf-8', 'UTF-8'], ['shift_jis', 'Shift_JIS']];
const BOMS = [['utf-8', [0xEF, 0xBB, 0xBF]], ['utf-16le', [0xFF, 0xFE]], ['utf-16be', [0xFE, 0xFF]]];

// { text, encoding: the one it was read with }. wanted: one of ENCODINGS
function decodeText(bytes, wanted = 'auto') {
    if (bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] < 5) throw new UserError('This is an Excel workbook (.xlsx) or a ZIP file. Save it as CSV in Excel, and choose that file.');
    const bom = BOMS.find(([, mark]) => mark.every((b, i) => bytes[i] === b));
    const tries = bom ? [bom[0]] : wanted === 'auto' ? ['utf-8', 'shift_jis'] : [wanted];
    for (const encoding of tries) {
        let text;
        try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch (e) { continue; }
        if (text.includes('\u0000')) break;
        return { text, encoding };
    }
    throw new UserError(wanted === 'auto' || bom ? 'The file could not be read as text. Save it as CSV (UTF-8) or JSON, and choose it again.' : 'The file could not be read with this text encoding. Choose another one.');
}

// A number with its word: "1 record", "1,200 records"
const counted = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

module.exports = { counted, LIMITS, ENCODINGS, UNSAFE_NAMES, risky, guard, unguard, guardNumber, quote, csvLine, parseCsv, parseJson, inspect, decodeText };

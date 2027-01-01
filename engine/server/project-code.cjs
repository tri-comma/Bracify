// The JavaScript of a project (#109, docs/ja/hooks.md): write hooks (_sys/hooks/<entity>.cjs) and data sources
// (_sys/sources/<name>.cjs). Finding the files, their fingerprint, the permission to run them, and running them.
//
// What runs is the text that was read when the fingerprint was made, never the file again. Listing and checking (scan, checkSyntax)
// run nothing: Studio uses only those.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const Module = require('module');
const { logText } = require('./log-text.cjs');

const FOLDERS = ['hooks', 'sources'];
const MAX_FILES = 200, MAX_BYTES = 1024 * 1024, MAX_RESULT = 1024 * 1024, MAX_NESTING = 200, MAX_MESSAGE = 200;
const TIMEOUT_MS = 5000;
const FILE_NAME = /^[A-Za-z0-9_-]+\.(?:cjs|json)$/;
const HASH = /^[0-9a-f]{64}$/;

// Why something of the code was not done: shown in the log (English) and, in dev mode, on the page
const TEXTS = {
    ja: {
        notAllowed: 'このプロジェクトのプログラムは、許可されていないので動いていません。Studio の「プログラムを確認」で許可するか、自分で起動するときは --allow-code を付けてください。',
        name: '{file} は、名前か種類が決まりに合わないため使えません。{expected} という名前のファイルにしてください。',
        unreadable: '{file} を読めません。',
        link: '{file} はシンボリックリンクなので使えません。',
        notFolder: '{file} はフォルダではありません。',
        folderName: 'フォルダの名前が {file} になっています。小文字の {expected} にしてください。',
        tooMany: 'ファイルが多すぎます（200 個まで）。',
        tooLarge: 'ファイルの合計が大きすぎます（1 MB まで）。',
        isSource: '「{name}」はカスタムデータソースなので、保存できません。',
        routed: '外部のデータベースに保存するデータでは、書き込みフックを使えません（{name}）。',
        noForms: 'プロジェクトのフォームを読み取れないため、パスワードの項目などの決まりが分かりません。',
        timeout: '{seconds} 秒以内に終わりませんでした。',
        exportsHook: 'module.exports に、関数の beforeWrite か afterWrite がありません。',
        exportsName: 'module.exports の「{name}」は使えない名前です。beforeWrite か afterWrite と書いてください。',
        exportsSource: 'module.exports が関数ではありません。',
        require: 'require({name}) は使えません。Node.js の標準の機能か、_sys/hooks と _sys/sources のすぐ下のファイル（拡張子まで書きます）だけを読み込めます。',
        result: '返り値が正しくありません（{at}）。JSON にできる値だけを返してください。',
        resultObject: 'beforeWrite の返り値がオブジェクトではありません。',
        resultSource: '返り値が、配列・オブジェクト・null のどれでもありません。',
        resultLarge: '返り値が大きすぎます（1 MB まで）。',
        rows: 'パスワードかファイルの項目がある一覧（{at}）で、どの行が元のどの行か分かりません。元の行のオブジェクトを使ってください。',
        ended: '処理が終わったあとか時間切れのあとなので、ctx は使えません。',
        notInAfter: 'ctx.{name} は afterWrite では使えません。',
        dataName: 'データの名前が正しくありません（{name}）。',
        dataId: 'id には、文字列か有限の数を書いてください。',
        condition: '条件「{name}」の値が空か、使えない値です。',
        conditionName: '条件や並べ替えに「{name}」は使えません。',
        query: '条件はオブジェクトで書いてください。',
        database: '「{name}」の外部のデータベースを開けませんでした。',
        amount: 'ctx.data.add の増減する数と min には、有限の数を書いてください。',
        addSelf: 'いま保存・削除しているレコードは、ctx.data.add では変えられません。record を書き換えてください。',
        addField: 'ctx.data.add で「{name}」は変えられません。',
        addRouted: '外部のデータベースにある「{name}」は、ctx.data.add では変えられません。',
        addNumber: '「{name}」の {field} が数値ではないため、増減できません。'
    },
    en: {
        notAllowed: 'The code of this project does not run, because it is not allowed. Allow it with "Review code" in Studio, or add --allow-code when you start the server yourself.',
        name: '{file} cannot be used because of its name or kind. Use a file named {expected}.',
        unreadable: '{file} cannot be read.',
        link: '{file} is a symbolic link, so it is not used.',
        notFolder: '{file} is not a folder.',
        folderName: 'A folder is named {file}. Name it {expected}, in lower case.',
        tooMany: 'There are too many files (at most 200).',
        tooLarge: 'The files are too large together (at most 1 MB).',
        isSource: '"{name}" is a custom data source, so nothing can be saved to it.',
        routed: 'A write hook cannot be used for data in an external database ({name}).',
        noForms: 'The forms of the project could not be read, so its rules, such as the password fields, are not known.',
        timeout: 'It did not finish within {seconds} seconds.',
        exportsHook: 'module.exports has no function named beforeWrite or afterWrite.',
        exportsName: '"{name}" in module.exports is not a name that is used. Write beforeWrite or afterWrite.',
        exportsSource: 'module.exports is not a function.',
        require: 'require({name}) cannot be used. Only the built-in modules of Node.js and the files directly in _sys/hooks and _sys/sources (with the extension) can be loaded.',
        result: 'The returned value is not valid ({at}). Return only values that JSON can hold.',
        resultObject: 'beforeWrite did not return an object.',
        resultSource: 'The returned value is not an array, an object or null.',
        resultLarge: 'The returned value is too large (at most 1 MB).',
        rows: 'It is not clear which row is which in a list with password or file fields ({at}). Use the row objects that were given.',
        ended: 'ctx cannot be used after the end or the time limit of the function.',
        notInAfter: 'ctx.{name} cannot be used in afterWrite.',
        dataName: 'The name of the data is not valid ({name}).',
        dataId: 'An id must be a string or a finite number.',
        condition: 'The value of the condition "{name}" is empty or cannot be used.',
        conditionName: '"{name}" cannot be used for a condition or the order.',
        query: 'Write the conditions as an object.',
        database: 'The external database of "{name}" could not be opened.',
        amount: 'The amount and min of ctx.data.add must be finite numbers.',
        addSelf: 'ctx.data.add cannot change the record that is being saved or deleted. Change record instead.',
        addField: 'ctx.data.add cannot change "{name}".',
        addRouted: 'ctx.data.add cannot change "{name}", which is in an external database.',
        addNumber: '{field} of "{name}" is not a number, so nothing can be added to it.'
    }
};

class CodeError extends Error {
    constructor(key, params = {}) {
        super(CodeError.text('en', key, params));
        this.key = key;
        this.params = params;
    }

    static text(lang, key, params) {
        return TEXTS[lang === 'ja' ? 'ja' : 'en'][key].replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
    }
}

// What went wrong, in one line: a text of this module, or what the code threw, with the place in the code
function describe(error, lang = 'en') {
    try {
        const at = (/_sys[\\/](?:hooks|sources)[\\/][\w-]+\.(?:cjs|json):\d+/.exec(String(error && error.stack)) || [''])[0];
        const what = error instanceof CodeError ? CodeError.text(lang, error.key, error.params)
            : error && typeof error === 'object' && 'message' in error ? `${error.name || 'Error'}: ${error.message}` : `threw ${String(error)}`;
        return logText(what).slice(0, 500) + (at ? ` (${at})` : '');
    } catch (e) { return 'unknown error'; }
}

// --- Finding the files ---

const baseOf = (name) => name.split('.')[0];
const none = () => ({ files: [], unused: [], names: { hooks: [], sources: [] }, problems: { hooks: null, sources: null }, hash: '', hasCode: false });

// The content of a regular file, never through a link; at most max bytes (null: it is larger)
function readPlain(file, max) {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    const before = fs.lstatSync(file);
    if (!before.isFile()) throw Object.assign(new Error('not a file'), { code: 'ELOOP' });
    const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.ino !== before.ino) throw Object.assign(new Error('replaced'), { code: 'EAGAIN' });
        if (stat.size > max) return null;
        const buffer = Buffer.alloc(max + 1);
        let size = 0, read;
        while (size <= max && (read = fs.readSync(fd, buffer, size, max + 1 - size, null)) > 0) size += read;
        return size > max ? null : Buffer.from(buffer.subarray(0, size));
    } finally { fs.closeSync(fd); }
}

/**
 * The code of a project, read into memory: {
 *   files: [{ path: 'hooks/orders.cjs', text, size }]   what may run (and the .json files that may be loaded),
 *   unused: [{ path, reason: CodeError }]               what is in the two folders and is not used,
 *   names: { hooks, sources }                           every name in the folders, as far as it could stand for an entity,
 *   problems: { hooks, sources }                        a CodeError when a folder cannot be used as a whole,
 *   hash                                                the fingerprint of `files`,
 *   hasCode }
 */
function scan(projectDir) {
    const out = none();
    const sys = path.join(projectDir, '_sys');
    let inSys;
    try { inSys = fs.readdirSync(sys); } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return out;
        for (const folder of FOLDERS) out.problems[folder] = new CodeError('unreadable', { file: '_sys' });
        return Object.assign(out, { hasCode: true });
    }
    const candidates = [];
    for (const folder of FOLDERS) {
        const written = inSys.filter(n => n.toLowerCase() === folder);
        if (!written.length) continue;
        const shown = '_sys/' + folder;
        const other = written.find(n => n !== folder);
        const problem = (key, params = {}) => { out.problems[folder] = new CodeError(key, { file: shown, ...params }); };
        try {
            // An empty folder is none, whatever it is
            const entries = written.flatMap(n => {
                const dir = path.join(sys, n);
                try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
                    if (e.code === 'ENOENT' && !fs.lstatSync(dir, { throwIfNoEntry: false })) return []; // gone meanwhile
                    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return [null]; // a link to nowhere, or a file: told apart below
                    throw e;
                }
            }).filter(e => !e || !e.name.startsWith('.'));
            if (!entries.length) continue;
            if (other) { problem('folderName', { file: '_sys/' + other, expected: shown }); continue; }
            if (fs.lstatSync(sys).isSymbolicLink()) { problem('link', { file: '_sys' }); continue; }
            const stat = fs.lstatSync(path.join(sys, folder));
            if (stat.isSymbolicLink()) { problem('link'); continue; }
            if (!stat.isDirectory()) { problem('notFolder'); continue; }
            for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
                const rel = `${folder}/${e.name}`;
                if (!e.name.startsWith('_')) out.names[folder].push(e.name);
                const isUsed = e.isFile() && FILE_NAME.test(e.name);
                if (isUsed) candidates.push({ folder, rel });
                else if (e.isSymbolicLink()) out.unused.push({ path: rel, reason: new CodeError('link', { file: '_sys/' + rel }) });
                else out.unused.push({ path: rel, reason: new CodeError('name', { file: '_sys/' + rel, expected: `_sys/${folder}/${/^[\w-]+$/.test(baseOf(e.name)) ? baseOf(e.name) : '<name>'}.cjs` }) });
            }
        } catch (e) { problem('unreadable'); }
    }
    const all = (key) => { for (const folder of FOLDERS) if (!out.problems[folder]) out.problems[folder] = new CodeError(key); out.files = []; };
    if (candidates.length > MAX_FILES) all('tooMany');
    else {
        let left = MAX_BYTES;
        for (const { folder, rel } of candidates) {
            try {
                const content = readPlain(path.join(sys, rel), left);
                if (!content) { all('tooLarge'); break; }
                left -= content.length;
                out.files.push({ path: rel, text: content.toString('utf8'), size: content.length, digest: crypto.createHash('sha256').update(content).digest('hex'), content });
            } catch (e) {
                if (!out.problems[folder]) out.problems[folder] = new CodeError('unreadable', { file: '_sys/' + rel });
            }
        }
    }
    out.hasCode = candidates.length > 0 || out.unused.length > 0 || FOLDERS.some(f => out.problems[f]);
    if (out.hasCode) out.hash = crypto.createHash('sha256').update(JSON.stringify(['bracify-code', 1, out.files.map(f => [f.path, f.digest])])).digest('hex');
    return out;
}

// What a name means in one of the folders: null (no code), or { file } (its .cjs), or { refused: CodeError }
function lookup(code, folder, name) {
    if (!code.hasCode) return null;
    if (code.problems[folder]) return { refused: code.problems[folder] };
    const file = code.files.find(f => f.path === `${folder}/${name}.cjs`);
    if (file) return { file };
    const other = code.names[folder].find(n => baseOf(n).toLowerCase() === name.toLowerCase());
    return other ? { refused: new CodeError('name', { file: `_sys/${folder}/${other}`, expected: `_sys/${folder}/${name}.cjs` }) } : null;
}

// The names that have code, for lists and notes: { hooks: [...], sources: [...] }
const namesOf = (code) => Object.fromEntries(FOLDERS.map(folder => [folder, Array.from(new Set(code.names[folder].map(baseOf))).filter(n => /^[A-Za-z0-9][\w-]*$|^-[\w-]*$/.test(n))]));

// --- Running ---

// (compileFunction, so that the text is the body of one function and nothing else)
const PARAMETERS = ['exports', 'require', 'module', '__filename', '__dirname'];
const compile = (file) => vm.compileFunction(file.text.replace(/^\uFEFF/, ''), PARAMETERS, { filename: '_sys/' + file.path });

// A mistake in how a file is written, without running it: { line, message } or null
function checkSyntax(file) {
    try {
        if (file.path.endsWith('.json')) JSON.parse(file.text.replace(/^\uFEFF/, ''));
        else compile(file);
        return null;
    } catch (e) {
        const line = /^_sys\/[^\n:]+:(\d+)/.exec(String(e.stack));
        return { line: line ? Number(line[1]) : 0, message: String(e.message) };
    }
}

// The modules of one version of the code. They keep their variables until the code changes.
class Runtime {
    constructor(projectDir, code) {
        this.projectDir = projectDir;
        this.files = new Map(code.files.map(f => [f.path, f]));
        this.modules = new Map();
    }

    load(rel) {
        if (this.modules.has(rel)) return this.modules.get(rel).exports;
        const file = this.files.get(rel);
        const filename = path.join(this.projectDir, '_sys', ...rel.split('/'));
        const module = { exports: {}, id: filename, filename, loaded: false };
        this.modules.set(rel, module);
        try {
            if (rel.endsWith('.json')) module.exports = JSON.parse(file.text.replace(/^\uFEFF/, ''));
            else compile(file).call(module.exports, module.exports, (id) => this.require(rel, id), module, filename, path.dirname(filename));
            module.loaded = true;
            return module.exports;
        } catch (e) {
            this.modules.delete(rel); // tried again the next time
            throw e;
        }
    }

    require(from, id) {
        if (typeof id === 'string') {
            if (/^\.\.?\//.test(id)) {
                const rel = path.posix.join(path.posix.dirname(from), id);
                if (this.files.has(rel)) return this.load(rel);
            } else if (Module.isBuiltin(id)) return require(id);
        }
        throw new CodeError('require', { name: JSON.stringify(id) });
    }
}

// A copy of what code returned, with only what JSON can hold. Throws a CodeError for anything else.
function jsonCopy(value) {
    const visit = (v, at, depth) => {
        const bad = () => new CodeError('result', { at });
        if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
        if (typeof v === 'number') { if (Number.isFinite(v)) return v; throw bad(); }
        if (typeof v !== 'object' || depth > MAX_NESTING) throw bad();
        if (Array.isArray(v)) return Array.from(v, (item, i) => visit(item, `${at}[${i}]`, depth + 1));
        const proto = Object.getPrototypeOf(v);
        if (proto !== null && proto !== Object.prototype) throw bad();
        const copy = {};
        for (const key of Object.keys(v)) {
            if (key === '__proto__' || v[key] === undefined) continue;
            copy[key] = visit(v[key], at ? `${at}.${key}` : key, depth + 1);
        }
        for (const mark of Object.getOwnPropertySymbols(v)) if (mark === ROW) copy[ROW] = v[ROW];
        return copy;
    };
    const copy = visit(value, '', 0);
    if (copy !== null && Buffer.byteLength(JSON.stringify(copy), 'utf8') > MAX_RESULT) throw new CodeError('resultLarge');
    return copy;
}

// On the rows of a list with fields that the code does not see or cannot change: which row it is (see markRows and keepFields in code-context.cjs).
// Enumerable, so that { ...row } has it too; JSON does not.
const ROW = Symbol('row');

// Mistakes of the code that reach nobody (a promise that nobody waits for, an event) must not end the server
const guarded = new Set();
const onStray = (error) => { for (const logger of guarded) logger(`[Code] An error that nothing took care of: ${describe(error)}`); };
function guard(logger) {
    if (guarded.has(logger)) return;
    if (!guarded.size) { process.on('unhandledRejection', onStray); process.on('uncaughtException', onStray); }
    guarded.add(logger);
}
function unguard(logger) {
    if (!guarded.delete(logger) || guarded.size) return;
    process.off('unhandledRejection', onStray);
    process.off('uncaughtException', onStray);
}

/**
 * The code of the project that a server shows.
 * options: allow (true: whatever the code is; a fingerprint: only this code; else nothing runs), dev (the files are looked at each time;
 * otherwise once, now), logger, timeoutMs (tests only)
 */
class ProjectCode {
    constructor(projectDir, { allow = null, dev = false, logger = () => { }, timeoutMs = TIMEOUT_MS } = {}) {
        this.projectDir = projectDir;
        this.allow = allow;
        this.dev = dev;
        this.log = (line) => logger(line);
        this.timeoutMs = timeoutMs;
        this.runtime = null;
        this.code = scan(projectDir);
        if (this.code.hasCode) this.log(`[Code] This project contains code (_sys/hooks, _sys/sources). ${this.isAllowed(this.code) ? 'It is allowed and runs when it is needed.' : describe(new CodeError('notAllowed'))}`);
    }

    isAllowed(code) {
        return this.allow === true || (typeof this.allow === 'string' && HASH.test(this.allow) && code.hash === this.allow);
    }

    // null when a name has no code; { refused: CodeError } when it has some that must not or cannot run; else { file, runtime }
    // isSame: together with the last question, whose look at the files still counts
    find(folder, name, { isSame = false } = {}) {
        if (this.dev && !isSame) this.code = scan(this.projectDir);
        const found = lookup(this.code, folder, name);
        if (!found || found.refused) return found;
        if (!this.isAllowed(this.code)) return { refused: new CodeError('notAllowed') };
        if (!this.runtime || this.runtime.hash !== this.code.hash) this.runtime = Object.assign(new Runtime(this.projectDir, this.code), { hash: this.code.hash });
        return { file: '_sys/' + found.file.path, rel: found.file.path, runtime: this.runtime };
    }

    // The functions of a hook. Everything that is wrong with the file is an error.
    loadHook(found) {
        guard(this.log);
        const hook = found.runtime.load(found.rel);
        if (!hook || typeof hook !== 'object') throw new CodeError('exportsHook');
        for (const name of Object.keys(hook)) if (/^(before|after)write$/i.test(name) && !['beforeWrite', 'afterWrite'].includes(name)) throw new CodeError('exportsName', { name });
        const { beforeWrite, afterWrite } = hook;
        if ([beforeWrite, afterWrite].some(f => f !== undefined && typeof f !== 'function') || (!beforeWrite && !afterWrite)) throw new CodeError('exportsHook');
        return { beforeWrite, afterWrite };
    }

    loadSource(found) {
        guard(this.log);
        const source = found.runtime.load(found.rel);
        if (typeof source !== 'function') throw new CodeError('exportsSource');
        return source;
    }

    // Calls a function of the code with the time limit. life: { isOver }, set when it ended: its ctx stops working then.
    async run(fn, life) {
        const late = () => new CodeError('timeout', { seconds: this.timeoutMs / 1000 });
        const start = Date.now();
        let timer;
        const work = (async () => fn())();
        work.catch(() => { }); // also when it fails after the time limit
        try {
            const value = await Promise.race([work, new Promise((resolve, reject) => { timer = setTimeout(() => reject(late()), this.timeoutMs); })]);
            // (a loop that kept the server busy: the timer had no chance)
            if (Date.now() - start > this.timeoutMs) throw late();
            return value;
        } finally {
            clearTimeout(timer);
            life.isOver = true;
        }
    }

    failed(file, what, error) {
        this.log(`[Code] ${file}: ${what}: ${describe(error)}`);
    }

    close() {
        unguard(this.log);
        this.runtime = null;
    }
}

module.exports = { FOLDERS, HASH, MAX_MESSAGE, ROW, CodeError, describe, scan, lookup, namesOf, checkSyntax, jsonCopy, ProjectCode };

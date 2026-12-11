const fs = require('fs');
const path = require('path');
const UserError = require('./user-error.cjs');
const auth = require('./auth.cjs');

// Project settings (Issue #118): <project>/_sys/settings.json, edited from the Studio settings screen.
// Priority per setting: valid environment variable > valid value in the file > default.
// The registry below is the single list of user-changeable settings (docs/ja/settings.md).

const parseNonNegativeInt = (v) => {
    if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : undefined;
    if (typeof v === 'string' && /^[0-9]+$/.test(v.trim())) {
        const n = Number(v.trim());
        return Number.isSafeInteger(n) ? n : undefined;
    }
    return undefined;
};

// Whole number within [min, max]; the Studio form sends strings, the file must hold real numbers
const rangedInt = (min, max) => {
    const parse = (v) => {
        const n = parseNonNegativeInt(v);
        return n !== undefined && n >= min && n <= max ? n : undefined;
    };
    return { parse, parseFile: (v) => (typeof v === 'number' ? parse(v) : undefined) };
};

// Spam protection limits for public forms (#124). No environment variables.
const publicSetting = (key, def, max, label) => ({
    key,
    env: '',
    default: def,
    ...rangedInt(1, max),
    message: `${key} must be a whole number from 1 to ${max} (${label})`
});

const REGISTRY = [
    {
        key: 'maxLimit',
        env: 'BRACIFY_MAX_LIMIT',
        default: 1000,
        // File values must really be numbers; env / form values are strings
        parseFile: (v) => (typeof v === 'number' ? parseNonNegativeInt(v) : undefined),
        parse: parseNonNegativeInt,
        message: 'maxLimit must be a whole number of 0 or more (0 = no cap)'
    },
    publicSetting('publicPerMinute', 5, 100000, 'public sends per minute'),
    publicSetting('publicPerDay', 100, 100000, 'public sends per day'),
    publicSetting('publicMaxRecords', 10000, 10000000, 'public record cap')
];

const FILE_REL = path.join('_sys', 'settings.json');
const cache = new Map(); // projectPath -> { mtimeMs, ctimeMs, ino, size, data }

let logger = (m) => console.warn(m);
const setLogger = (fn) => { if (typeof fn === 'function') logger = fn; };

// Parsed file content, cached by path and invalidated when mtimeMs / ctimeMs / ino / size change
const readFile = (projectPath) => {
    const file = path.join(projectPath, FILE_REL);
    let st;
    try { st = fs.statSync(file); } catch (e) { cache.delete(projectPath); return {}; }
    const hit = cache.get(projectPath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs && hit.ino === st.ino && hit.size === st.size) return hit.data;

    let data = {};
    let problem = '';
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
        else problem = 'not a JSON object';
    } catch (e) { problem = 'broken JSON'; }
    if (!problem) {
        const bad = REGISTRY.filter(s => Object.prototype.hasOwnProperty.call(data, s.key) && s.parseFile(data[s.key]) === undefined).map(s => s.key);
        if (bad.length) problem = `invalid value for ${bad.join(', ')}`;
        // adminPasswordHash (#106) is not in the registry: it is never posted in, only written by the Studio route
        if (!problem && Object.prototype.hasOwnProperty.call(data, 'adminPasswordHash') && !auth.isValidHash(data.adminPasswordHash)) {
            problem = 'invalid adminPasswordHash (treated as no admin password)';
        }
    }
    // One warning per change of the file, not per request
    if (problem) logger(`[Bracify] Settings: ${file}: ${problem}; using defaults for the affected settings`);
    cache.set(projectPath, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, size: st.size, data });
    return data;
};

// Valid saved values only
const read = (projectPath) => {
    const out = {};
    if (!projectPath) return out;
    const data = readFile(projectPath);
    for (const s of REGISTRY) {
        if (!Object.prototype.hasOwnProperty.call(data, s.key)) continue;
        const v = s.parseFile(data[s.key]);
        if (v !== undefined) out[s.key] = v;
    }
    return out;
};

// Env var values already warned about (one warning per distinct invalid value, not per request)
const warnedEnv = new Map();
const envValue = (s) => {
    if (!s.env) return undefined;
    const raw = process.env[s.env];
    const v = s.parse(raw);
    if (v !== undefined || raw === undefined || String(raw).trim() === '') {
        warnedEnv.delete(s.env); // valid, unset or empty (= unset): nothing to warn about
        return v;
    }
    if (warnedEnv.get(s.env) !== raw) {
        warnedEnv.set(s.env, raw);
        logger(`[Bracify] Settings: ${s.env}=${JSON.stringify(raw)} is not a whole number of 0 or more; it is ignored and the settings file value or the default is used`);
    }
    return undefined;
};

// Admin password (#106). The saved value is a scrypt hash; BRACIFY_ADMIN_PASSWORD (plain text, at least 8 characters)
// takes precedence. Both are read per request, so changes apply without a restart.
const ADMIN_ENV = 'BRACIFY_ADMIN_PASSWORD';
let warnedAdminEnv;
const adminEnvPassword = () => {
    const raw = process.env[ADMIN_ENV];
    if (raw === undefined || raw === '') { warnedAdminEnv = undefined; return ''; }
    if (raw.length >= auth.MIN_PASSWORD && raw.length <= auth.MAX_PASSWORD) { warnedAdminEnv = undefined; return raw; }
    if (warnedAdminEnv !== raw) {
        warnedAdminEnv = raw;
        logger(`[Bracify] Settings: ${ADMIN_ENV} must be ${auth.MIN_PASSWORD} to ${auth.MAX_PASSWORD} characters; it is ignored`);
    }
    return '';
};
const savedAdminHash = (projectPath) => {
    if (!projectPath) return '';
    const h = readFile(projectPath).adminPasswordHash;
    return auth.isValidHash(h) ? h : '';
};
// { kind: 'env', password } | { kind: 'hash', hash } | null
const adminCredential = (projectPath) => {
    const env = adminEnvPassword();
    if (env) return { kind: 'env', password: env };
    const hash = savedAdminHash(projectPath);
    return hash ? { kind: 'hash', hash } : null;
};

const effective = (projectPath) => {
    const saved = read(projectPath);
    const out = {};
    for (const s of REGISTRY) {
        const e = envValue(s);
        out[s.key] = e !== undefined ? e : (saved[s.key] !== undefined ? saved[s.key] : s.default);
    }
    return out;
};

const describe = (projectPath) => {
    const saved = read(projectPath);
    const defaults = {}, env = {};
    for (const s of REGISTRY) {
        defaults[s.key] = s.default;
        env[s.key] = envValue(s) !== undefined ? s.env : '';
    }
    // Never the hash or the password itself: only whether a saved one exists and whether the env var overrides it (#106)
    env.adminPassword = adminEnvPassword() ? ADMIN_ENV : '';
    return { ...saved, effective: effective(projectPath), defaults, env, adminPasswordSet: !!savedAdminHash(projectPath) };
};

// Throws a UserError for a password that cannot be saved (never echoes it)
const checkAdminPassword = (pw) => {
    if (typeof pw !== 'string') throw new UserError('Invalid admin password');
    if (pw.length < auth.MIN_PASSWORD) throw new UserError(`The admin password must be at least ${auth.MIN_PASSWORD} characters`);
    if (pw.length > auth.MAX_PASSWORD) throw new UserError(`The admin password must be at most ${auth.MAX_PASSWORD} characters`);
};

// input.adminPassword (plain, hashed here synchronously) or input.adminHash (already hashed by the caller, see studio-data)
const save = (projectPath, input) => {
    if (!projectPath) throw new UserError('Project path is required');
    input = input || {};
    const file = path.join(projectPath, FILE_REL);
    let current = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
    } catch (e) { /* missing or broken: start fresh */ }

    const next = { ...current, version: 1 };
    for (const s of REGISTRY) {
        if (!Object.prototype.hasOwnProperty.call(input, s.key)) continue;
        const raw = input[s.key];
        if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) { delete next[s.key]; continue; }
        const v = s.parse(raw);
        if (v === undefined) throw new UserError(s.message);
        next[s.key] = v;
    }

    // Admin password (#106): removal wins over a new password; an empty field keeps the current hash; nothing is written
    // when the new password is too short
    if (Object.prototype.hasOwnProperty.call(input, 'removeAdminPassword')) {
        delete next.adminPasswordHash;
    } else if (input.adminPassword !== undefined && input.adminPassword !== null && input.adminPassword !== '') {
        checkAdminPassword(input.adminPassword);
        next.adminPasswordHash = (typeof input.adminHash === 'string' && auth.isValidHash(input.adminHash)) ? input.adminHash : auth.hashPassword(input.adminPassword);
    }

    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.settings.${process.pid}.${Date.now()}.tmp`);
    try {
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
        throw e;
    }
    cache.delete(projectPath);
    return next;
};

module.exports = { REGISTRY, read, effective, describe, save, setLogger, adminCredential, checkAdminPassword };

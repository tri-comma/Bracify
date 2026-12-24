const fs = require('fs');
const path = require('path');
const UserError = require('./user-error.cjs');
const auth = require('./auth.cjs');
const SYS_GITIGNORE = require('./sys-gitignore.cjs');
const { isValidAddress, missingMailSetting } = require('./notify.cjs');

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

// Text settings (#108). No environment variable unless given; an empty value means "absent". The file must hold a string.
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const stringSetting = (key, { check, message, env = '', envProblem = '', screen = true, normalize = (v) => v.trim() }) => {
    const parse = (v) => {
        if (typeof v !== 'string') return undefined;
        const s = normalize(v);
        return s !== '' && check(s) ? s : undefined;
    };
    return { key, env, default: '', parse, parseFile: parse, message, envProblem, screen };
};
const oneOf = (...list) => (v) => list.includes(v);
const MAIL_PRESETS = {
    gmail: { host: 'smtp.gmail.com', port: 465, security: 'ssl' },
    icloud: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' }
};
const WEBHOOK_ENV = 'BRACIFY_WEBHOOK_URL';
const isWebhookUrl = (v) => {
    if (v.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(v)) return false;
    try { const u = new URL(v); return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname; } catch (e) { return false; }
};

// Site time zone (#122): an IANA name that this runtime knows. An offset such as +09:00 is refused (it has no daylight saving
// time, and old browsers do not know it).
const isTimeZone = (v) => {
    if (!/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(v)) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true; } catch (e) { return false; }
};
// The time zone of the computer this runs on
const machineTimeZone = () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && isTimeZone(tz) ? tz : 'UTC';
};

const REGISTRY = [
    // No environment variable: it belongs to the site, not to the server
    Object.defineProperty(stringSetting('timeZone', { check: isTimeZone, message: 'timeZone must be a time zone name such as Asia/Tokyo' }), 'default', { get: machineTimeZone, enumerable: true }),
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
    publicSetting('publicMaxRecords', 10000, 10000000, 'public record cap'),
    // Largest size of one uploaded file, in MB (#107). No environment variable.
    { key: 'uploadMaxMB', env: '', default: 5, ...rangedInt(1, 100), message: 'uploadMaxMB must be a whole number from 1 to 100 (largest upload in MB)' },
    // How long a fetched external feed is used before it is fetched again, in minutes (#150). No environment variable.
    { key: 'feedCacheMinutes', env: '', default: 30, ...rangedInt(1, 1440), message: 'feedCacheMinutes must be a whole number from 1 to 1440 (minutes before a feed is fetched again)' },
    // Mail account, notification addresses and the auto-reply (#108). The password is not here: see secrets.json below.
    stringSetting('mailService', { check: oneOf('gmail', 'icloud', 'other'), message: 'Mail service must be Gmail, iCloud Mail or Other' }),
    stringSetting('smtpHost', { check: (v) => /^[A-Za-z0-9.-]{1,253}$/.test(v), message: 'SMTP server must be a host name of up to 253 letters, digits, dots and hyphens' }),
    { key: 'smtpPort', env: '', default: '', ...rangedInt(1, 65535), message: 'Port must be a whole number from 1 to 65535' },
    stringSetting('smtpSecurity', { check: oneOf('ssl', 'starttls'), message: 'Encryption must be SSL/TLS or STARTTLS' }),
    stringSetting('smtpUser', { check: (v) => v.length <= 254 && NO_CONTROL.test(v), message: 'User name must be 1 to 254 characters without line breaks' }),
    stringSetting('notifyTo', { check: isValidAddress, message: 'Notify to must be one email address' }),
    stringSetting('mailFrom', { check: isValidAddress, message: 'From must be one email address' }),
    stringSetting('autoreplySubject', { check: (v) => v.length <= 200 && NO_CONTROL.test(v), message: 'Auto-reply subject must be at most 200 characters on one line' }),
    stringSetting('autoreplyText', {
        check: (v) => v.length <= 5000 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v),
        normalize: (v) => v.replace(/\r\n?/g, '\n'),
        message: 'Auto-reply text must be at most 5000 characters'
    }),
    // The webhook has no Studio screen (engineers set it in the file or the environment): a screen save never changes it
    stringSetting('webhookUrl', { env: WEBHOOK_ENV, envProblem: 'is not an http:// or https:// URL of up to 2048 characters', check: isWebhookUrl, message: 'webhookUrl must be an http:// or https:// URL', screen: false })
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
        logger(`[Bracify] Settings: ${s.env}=${JSON.stringify(raw)} ${s.envProblem || 'is not a whole number of 0 or more'}; it is ignored and the settings file value or the default is used`);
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

const effective = (projectPath, registry = REGISTRY) => {
    const saved = read(projectPath);
    const out = {};
    for (const s of registry) {
        const e = envValue(s);
        out[s.key] = e !== undefined ? e : (saved[s.key] !== undefined ? saved[s.key] : s.default);
    }
    return out;
};

// Mail password (#108): _sys/secrets.json { version: 1, smtpPassword }. Kept apart from settings.json, never shown, never
// logged. The mail server needs the password as it is, so unlike the admin password it cannot be a hash.
const SECRETS_REL = path.join('_sys', 'secrets.json');
const readSecrets = (projectPath) => {
    if (!projectPath) return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(projectPath, SECRETS_REL), 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) { return {}; }
};
const savedSmtpPassword = (projectPath) => {
    const p = readSecrets(projectPath).smtpPassword;
    return typeof p === 'string' ? p : '';
};

// The mail account of a project with the presets applied (Gmail and iCloud fill in the server, port and encryption)
const mailConfig = (projectPath) => {
    const saved = read(projectPath);
    const service = saved.mailService || 'other';
    const preset = MAIL_PRESETS[service];
    return {
        service,
        host: preset ? preset.host : (saved.smtpHost || ''),
        port: preset ? preset.port : saved.smtpPort,
        security: preset ? preset.security : (saved.smtpSecurity || ''),
        user: saved.smtpUser || '',
        pass: savedSmtpPassword(projectPath),
        notifyTo: saved.notifyTo || '',
        mailFrom: saved.mailFrom || '',
        autoreplySubject: saved.autoreplySubject || '',
        autoreplyText: saved.autoreplyText || ''
    };
};

// The webhook URL: the environment variable wins over the file; an invalid value of either is ignored ('' = none)
const webhookUrl = (projectPath) => {
    const s = REGISTRY.find(r => r.key === 'webhookUrl');
    const e = envValue(s);
    if (e !== undefined) return e;
    return read(projectPath).webhookUrl || '';
};

// The choices of the settings screen: every time zone with its offset today, and the saved one when the list does not have
// it (Japan, Asia/Kolkata ...), so that saving another setting never drops it
const timeZoneChoices = (saved) => {
    const names = new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]);
    if (saved) names.add(saved);
    const now = new Date();
    return Array.from(names).sort().map(value => {
        const offset = new Intl.DateTimeFormat('en-US', { timeZone: value, timeZoneName: 'longOffset' }).formatToParts(now).find(p => p.type === 'timeZoneName').value.replace('GMT', '');
        return { value, label: `${value} (UTC${offset || '+00:00'})` };
    });
};

const describe = (projectPath) => {
    // Settings that are not on the screen (the webhook URL) are never described: the page state would carry them to the browser
    const shown = REGISTRY.filter(s => s.screen !== false);
    const saved = read(projectPath);
    for (const s of REGISTRY) if (s.screen === false) delete saved[s.key];
    const defaults = {}, env = {};
    for (const s of shown) {
        defaults[s.key] = s.default;
        env[s.key] = envValue(s) !== undefined ? s.env : '';
    }
    // Never the hash or the password itself: only whether a saved one exists and whether the env var overrides it (#106)
    env.adminPassword = adminEnvPassword() ? ADMIN_ENV : '';
    return {
        ...saved,
        effective: effective(projectPath, shown),
        timeZones: timeZoneChoices(saved.timeZone),
        defaults,
        env,
        adminPasswordSet: !!savedAdminHash(projectPath),
        smtpPasswordSet: !!savedSmtpPassword(projectPath),
        mailReady: !missingMailSetting(mailConfig(projectPath))
    };
};

// Throws a UserError for a mail password that cannot be saved (never echoes it)
const checkSmtpPassword = (pw) => {
    if (typeof pw !== 'string' || pw.length < 1 || pw.length > 1024 || /[\u0000-\u001f\u007f]/.test(pw)) {
        throw new UserError('The mail password must be 1 to 1024 characters without line breaks');
    }
};

// Makes sure <_sys>/.gitignore has a secrets.json line: creates the file with the shared content, or appends only that line
// to an existing one (a newline first when it lacks one). Other lines are never rewritten or reordered.
const ignoreSecrets = (sysDir) => {
    const file = path.join(sysDir, '.gitignore');
    try {
        fs.mkdirSync(sysDir, { recursive: true });
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
            if (e.code !== 'ENOENT') return;
            try { fs.writeFileSync(file, SYS_GITIGNORE, { flag: 'wx' }); return; } catch (e2) { if (e2.code !== 'EEXIST') return; text = fs.readFileSync(file, 'utf8'); }
        }
        if (text.split(/\r?\n/).some(l => l.trim() === 'secrets.json')) return;
        fs.appendFileSync(file, (text === '' || /\n$/.test(text) ? '' : '\n') + 'secrets.json\n');
    } catch (e) { /* not writable: the password is still saved */ }
};

// Writes a private file next to its final place and renames it over it
const writeAtomic = (file, content, mode) => {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(file, '.json')}.${process.pid}.${Date.now()}.tmp`);
    try {
        fs.writeFileSync(tmp, content, mode ? { encoding: 'utf8', mode } : 'utf8');
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
        throw e;
    }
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
        if (s.screen === false) continue; // not on the screen: kept as it is, whatever the form sends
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

    // Mail password (#108): removal wins over a new password; an empty field keeps the current one. Checked before anything is written.
    const removeMailPassword = Object.prototype.hasOwnProperty.call(input, 'removeSmtpPassword');
    const newMailPassword = !removeMailPassword && input.smtpPassword !== undefined && input.smtpPassword !== null && input.smtpPassword !== '' ? input.smtpPassword : null;
    if (newMailPassword !== null) checkSmtpPassword(newMailPassword);

    writeAtomic(file, JSON.stringify(next, null, 2) + '\n');
    cache.delete(projectPath);

    const secretsFile = path.join(projectPath, SECRETS_REL);
    if (newMailPassword !== null) {
        // Keep the password out of Git: a .gitignore next to it, but never touch an existing one
        ignoreSecrets(path.dirname(secretsFile));
        writeAtomic(secretsFile, JSON.stringify({ ...readSecrets(projectPath), version: 1, smtpPassword: newMailPassword }, null, 2) + '\n', 0o600);
    } else if (removeMailPassword && savedSmtpPassword(projectPath)) {
        // The file stays (without the password), so that publishing replaces the one on the server
        const rest = { ...readSecrets(projectPath), version: 1 };
        delete rest.smtpPassword;
        writeAtomic(secretsFile, JSON.stringify(rest, null, 2) + '\n', 0o600);
    }
    return next;
};

// settings.json as an object ({} when there is none), or null when it cannot be read as one
const rawSettings = (projectPath) => {
    let text;
    try { text = fs.readFileSync(path.join(projectPath, FILE_REL), 'utf8'); } catch (e) { return e.code === 'ENOENT' ? {} : null; }
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (e) { return null; }
};

// Saves this computer's time zone as the site's when settings.json has no timeZone key at all (#122: Studio, when a project
// is registered or published), and returns it. '' when nothing was written: a value the user wrote, even an invalid one, and
// a broken file are left alone. Never throws.
const ensureTimeZone = (projectPath) => {
    try {
        if (!fs.statSync(projectPath).isDirectory()) return '';
        const current = rawSettings(projectPath);
        if (!current || Object.prototype.hasOwnProperty.call(current, 'timeZone')) return '';
        const timeZone = machineTimeZone();
        writeAtomic(path.join(projectPath, FILE_REL), JSON.stringify({ version: 1, ...current, timeZone }, null, 2) + '\n');
        cache.delete(projectPath);
        return timeZone;
    } catch (e) {
        if (e.code !== 'ENOENT') logger(`[Bracify] Settings: the time zone could not be saved: ${e.message}`);
        return '';
    }
};

// The timeZone written in settings.json when it is not a valid name, else ''
const invalidTimeZone = (projectPath) => {
    const current = rawSettings(projectPath) || {};
    if (!Object.prototype.hasOwnProperty.call(current, 'timeZone')) return '';
    return typeof current.timeZone === 'string' && isTimeZone(current.timeZone.trim()) ? '' : (String(current.timeZone) || '(empty)');
};

module.exports = { ensureTimeZone, invalidTimeZone, REGISTRY, read, effective, describe, save, setLogger, adminCredential, checkAdminPassword, mailConfig, webhookUrl };

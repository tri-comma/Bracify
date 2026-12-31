const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const auth = require('./auth.cjs');
const { isValidAddress } = require('./notify.cjs');

// The members of a site (#112, docs/ja/members.md): accounts and logins in <data folder>/members/accounts.db, apart from the
// data. Knows neither Express nor HTML. Studio and the server of the site both use it, each with a connection of its own.
//
// What cannot be done is a result, never an exception: { errors: [keys of messages.refusal, or 'memberGone'] }. A password or a
// hash is in no result and in no line of the log.

const VERSION = 1;
const SCHEMA = [
    'CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, device_secret TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
    'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
    'CREATE INDEX sessions_member ON sessions (member_id)',
    `PRAGMA user_version = ${VERSION}`
];
const COLUMNS = 'id, email, name, password_hash, device_secret, disabled';
const SESSION_MS = auth.SESSION_SECONDS * 1000;
const MAX_SESSIONS = 20; // logins of one member at the same time
const PAGE = 50; // members on a page of the list
const MAX_PER_SOURCE = 3; // password calculations of one address that run or wait
const MAX_NAME = 50;

const random = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const isEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const textOf = (value) => (typeof value === 'string' ? value : '');
const refusal = (...errors) => Object.assign(new Error(errors.join()), { errors });

// The one form an address is kept and compared in, null when it is not an address
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9.-]+$/;
const normalEmail = (value) => {
    const email = textOf(value).normalize('NFKC').trim().toLowerCase();
    return email.length <= 254 && EMAIL_RE.test(email) && isValidAddress(email) ? email : null;
};

// Control characters, line separators, marks that change the direction of the text, and characters without a width
const BAD_NAME_RE = /[\p{Cc}\p{Cs}\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;
const nameErrors = (name) => {
    const length = Array.from(name).length;
    return [...(length < 1 || length > MAX_NAME ? ['memberNameLength'] : []), ...(BAD_NAME_RE.test(name) ? ['memberNameChars'] : [])];
};
// confirm: undefined when the form has no such field
const passwordErrors = (password, confirm) => [
    ...(typeof password !== 'string' || password.length < auth.MIN_PASSWORD || password.length > auth.MAX_PASSWORD ? ['memberPassword'] : []),
    ...(confirm !== undefined && confirm !== password ? ['memberConfirm'] : [])
];

// The mark of a browser that a member logged in with: v1.<nonce>.<HMAC of it with the member's device_secret>
const DEVICE_RE = /^v1\.([\w-]{22})\.([\w-]{43})$/;
const signDevice = (secret, nonce) => crypto.createHmac('sha256', secret).update(nonce).digest('base64url');
const newDevice = (secret) => { const nonce = random(16); return `v1.${nonce}.${signDevice(secret, nonce)}`; };
// Its nonce, '' when it is not one of this member
const deviceNonce = (value, secret) => {
    const m = DEVICE_RE.exec(textOf(value));
    return m && isEqual(signDevice(secret, m[1]), m[2]) ? m[1] : '';
};

const open = (sqlite3, file) => new Promise((resolve, reject) => {
    const raw = new sqlite3.Database(file, sqlite3.OPEN_READWRITE, (err) => {
        if (err) return reject(err);
        // Studio and the preview write to the same file: one waits for the other
        raw.configure('busyTimeout', 5000);
        const call = (name) => (sql, ...params) => new Promise((ok, fail) => raw[name](sql, params, function (e, out) { if (e) fail(e); else ok(name === 'run' ? this.changes : out); }));
        resolve({ run: call('run'), get: call('get'), all: call('all'), close: () => new Promise(done => raw.close(() => done())) });
    });
});

// All of fn, or nothing of it
const transaction = async (db, fn) => {
    await db.run('BEGIN IMMEDIATE');
    try {
        const out = await fn();
        await db.run('COMMIT');
        return out;
    } catch (e) {
        await db.run('ROLLBACK').catch(() => { });
        throw e;
    }
};

// Why the file cannot be used: 'damaged' | 'version' (of a newer Bracify) | 'closed' (it cannot be opened or written)
const reasonOf = (e) => e.reason || (/^SQLITE_(?:NOTADB|CORRUPT|ERROR|MISMATCH)/.test(String(e.code)) ? 'damaged' : 'closed');

// dir: the data folder. keepOpen: false closes the file after each use (Studio: Windows cannot move a folder with an open file).
// now, hash, verify, maxHashes and maxWaiting are for the tests.
function createMembers({ dir, sqlite3, now = Date.now, maxHashes = 2, maxWaiting = 20, keepOpen = true, logger = () => { }, hash = auth.hashPasswordAsync, verify = auth.verifyPasswordAsync }) {
    const folder = path.join(dir, 'members'), file = path.join(folder, 'accounts.db');

    // --- The file ---

    let handle = null; // { db, ino }
    let problem = ''; // why the last use failed, see reasonOf
    let last = Promise.resolve();

    const inode = () => { try { return fs.statSync(file).ino; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
    const disconnect = async () => { const old = handle; handle = null; if (old) await old.db.close(); };

    // Made under another name first, so that a file named accounts.db is always a whole one, and an existing one is never replaced
    const createFile = async () => {
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        try { fs.writeFileSync(path.join(folder, '.gitignore'), '*\n', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        const temp = path.join(folder, `new-${random(8)}.db`);
        try {
            fs.writeFileSync(temp, '', { flag: 'wx', mode: 0o600 });
            const db = await open(sqlite3, temp);
            try { for (const sql of SCHEMA) await db.run(sql); } finally { await db.close(); }
            // (a disk that has no hard links: renamed)
            try { fs.linkSync(temp, file); } catch (e) { if (e.code !== 'EEXIST' && inode() === null) fs.renameSync(temp, file); }
        } finally { fs.rmSync(temp, { force: true }); }
    };

    // The open file, null when there is none (create: it is made). One that was deleted or replaced meanwhile is opened anew.
    const connect = async (create) => {
        let ino = inode();
        if (handle && handle.ino !== ino) await disconnect();
        if (ino === null) {
            if (!create) return null;
            await createFile();
            ino = inode();
        }
        if (!handle) {
            const db = await open(sqlite3, file);
            try {
                const { user_version: version } = await db.get('PRAGMA user_version');
                if (version !== VERSION) throw Object.assign(new Error(`user_version ${version}`), { reason: version > VERSION ? 'version' : 'damaged' });
                await db.get(`SELECT ${COLUMNS}, created_at, updated_at FROM members LIMIT 1`);
                await db.get('SELECT token_hash, member_id, created_at, expires_at FROM sessions LIMIT 1');
            } catch (e) { await db.close(); throw e; }
            handle = { db, ino };
        }
        return handle.db;
    };

    // Runs fn(db), one use after the other. Without a file: the result is `none`. Never rejects.
    const use = (fn, { create = false, none } = {}) => {
        const work = async () => {
            try {
                const db = await connect(create);
                const out = db ? await fn(db) : none;
                problem = '';
                return out;
            } catch (e) {
                if (e.errors) { problem = ''; return { errors: e.errors }; }
                const reason = reasonOf(e), isNew = reason !== problem;
                problem = reason;
                if (isNew) logger(`[Members] The members cannot be used (${reason}: ${e.code || e.message}). Nobody is logged in as a member, and nothing is changed in members/accounts.db until it can be read.`);
                await disconnect();
                return { errors: ['memberUnavailable'] };
            } finally { if (!keepOpen) await disconnect(); }
        };
        return (last = last.then(work));
    };
    const change = (fn, options) => use((db) => transaction(db, () => fn(db)), options);

    // --- Passwords: few calculations at a time, and few for one address ---

    let running = 0;
    const waiting = [];
    const inFlight = new Map(); // address -> its calculations that run or wait
    const limiter = (maxFailures) => auth.createRateLimiter({ now, maxFailures });
    const bySource = limiter(60); // every calculation, the successful ones too
    const failedSource = limiter(10), failedAccount = limiter(100);
    const failedDevice = limiter(10), failedDevices = limiter(30); // of one marked browser, and of all those of a member
    const failedCurrent = limiter(10); // wrong current passwords, by member

    const calculate = async (job) => {
        if (running >= maxHashes) await new Promise(go => waiting.push(go)); else running++;
        try { return await job(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
    };

    // Runs job (a calculation) unless a limit is reached: { value, undo } or { errors }. counters: [[limiter, key]]: a failure is counted
    // before the job starts, so that parallel tries cannot outrun a limit; undo() takes back that one only. source: null for the administrator.
    // Everything up to the job happens at once, without an await in between.
    const attempt = async (source, counters, job) => {
        const own = inFlight.get(source) || 0;
        if ((running >= maxHashes && waiting.length >= maxWaiting) || (source !== null && own >= MAX_PER_SOURCE)) return { errors: ['memberBusy'] };
        if ((source !== null && bySource.isBlocked(source)) || counters.some(([l, key]) => l.isBlocked(key))) return { errors: ['memberTooMany'] };
        const undos = counters.map(([l, key]) => l.recordFailure(key));
        if (source !== null) { bySource.recordFailure(source); inFlight.set(source, own + 1); }
        try {
            return { value: await calculate(job), undo: () => { for (const undo of undos) undo(); } };
        } finally {
            const left = inFlight.get(source) - 1;
            if (left > 0) inFlight.set(source, left); else inFlight.delete(source);
        }
    };

    // Checks a password as long as any other, also a wrong type, one that is too long, and one of a member that is not there
    const unmatched = { hash: auth.unmatchedHash(), secret: random(32) };
    const matches = async (password, stored) => {
        const given = textOf(password);
        return await verify(given.slice(0, auth.MAX_PASSWORD), stored) && given === password && given.length <= auth.MAX_PASSWORD;
    };

    // --- Logins ---

    const shown = ({ id, name, email }) => ({ id, name, email });
    const isToken = (token) => /^[\w-]{43}$/.test(textOf(token));
    const memberOf = (db, token) => db.get(`SELECT ${COLUMNS.replace(/\w+/g, 'm.$&')} FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.token_hash = ? AND s.expires_at > ? AND m.disabled = 0`, sha256(token), now());

    // A new login: the one this browser had (previous), those that ran out, and the oldest ones over the limit end
    const startSession = async (db, member, previous) => {
        const token = random(32), at = now();
        await db.run('DELETE FROM sessions WHERE token_hash = ? OR expires_at <= ?', sha256(textOf(previous)), at);
        await db.run('INSERT INTO sessions (token_hash, member_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), member.id, at, at + SESSION_MS);
        await db.run('DELETE FROM sessions WHERE member_id = ? AND rowid NOT IN (SELECT rowid FROM sessions WHERE member_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)', member.id, member.id, MAX_SESSIONS);
        return { member: shown(member), token, device: newDevice(member.device_secret) };
    };

    const count = (db) => db.get('SELECT COUNT(*) AS n FROM members').then(row => row.n);
    const time = () => new Date(now()).toISOString();

    // Makes a member. cap: the most members a registration may lead to. previous: see startSession; without it nobody is logged in.
    const create = async ({ email, name, password, confirm }, { source = null, cap = Infinity, previous } = {}) => {
        const member = { id: random(16), email: normalEmail(email), name: textOf(name).trim(), device_secret: random(32) };
        const errors = [...(member.email ? [] : ['memberEmail']), ...nameErrors(member.name), ...passwordErrors(password, confirm)];
        if (errors.length) return { errors };
        const total = await use(count, { none: 0 });
        if (total.errors) return total;
        if (total >= cap) return { errors: ['cap'] };
        const made = await attempt(source, [], () => hash(password));
        if (made.errors) return made;
        return change(async (db) => {
            if (await count(db) >= cap) throw refusal('cap');
            const at = time();
            try {
                await db.run(`INSERT INTO members (${COLUMNS}, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`, member.id, member.email, member.name, made.value, member.device_secret, at, at);
            } catch (e) { throw e.code === 'SQLITE_CONSTRAINT' ? refusal('memberDuplicate') : e; }
            return previous === undefined ? { member: shown(member) } : startSession(db, member, previous);
        }, { create: true });
    };

    // A change of one member by the administrator, which ends the logins of that member
    const changeOne = (sql, id, ...params) => change(async (db) => {
        if (!await db.run(sql, ...params, textOf(id))) throw refusal('memberGone');
        await db.run('DELETE FROM sessions WHERE member_id = ?', textOf(id));
        return {};
    }, { none: { errors: ['memberGone'] } });

    return {
        file,
        get problem() { return problem; },
        // Waits for what is going on, then closes the file
        close: () => (last = last.then(disconnect)),

        // --- For the visitors. source: the address they come from (auth.clientKey) ---

        // { id, name, email } of the member who is logged in with a token, or null
        async current(token) {
            const member = isToken(token) ? await use((db) => memberOf(db, token)) : null;
            return member && !member.errors ? shown(member) : null;
        },

        // { member, token, device } or { errors }
        register: (input, { source, cap, previous = '' }) => create(input, { source, cap, previous }),

        async login({ email, password, device, previous }, source) {
            const address = normalEmail(email);
            const found = await use((db) => db.get(`SELECT ${COLUMNS} FROM members WHERE email = ?`, address || ''));
            if (found && found.errors) return found;
            // A browser this member logged in with is counted apart, so that nobody else can lock the member out
            const nonce = deviceNonce(device, found ? found.device_secret : unmatched.secret);
            const isKnown = !!found && !!nonce && !failedDevices.isBlocked(found.id);
            const counters = isKnown ? [[failedDevice, nonce], [failedDevices, found.id]] : [[failedSource, source], [failedAccount, address || '']];
            const tried = await attempt(source, counters, () => matches(password, found ? found.password_hash : unmatched.hash));
            if (tried.errors) return tried;
            if (!tried.value || !found) return { errors: ['memberWrong'] };
            const session = await change(async (db) => {
                // The password or the state may have been changed during the calculation
                const member = await db.get(`SELECT ${COLUMNS} FROM members WHERE id = ? AND password_hash = ? AND disabled = 0`, found.id, found.password_hash);
                if (!member) throw refusal('memberWrong');
                return startSession(db, member, previous);
            }, { none: { errors: ['memberWrong'] } });
            if (!session.errors) tried.undo();
            return session;
        },

        async logout(token) {
            if (isToken(token)) await use((db) => db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)));
        },

        async rename(token, name) {
            const next = textOf(name).trim(), errors = nameErrors(next);
            if (errors.length) return { errors };
            return change(async (db) => {
                const member = await memberOf(db, textOf(token));
                if (!member) throw refusal('memberNeeded');
                await db.run('UPDATE members SET name = ?, updated_at = ? WHERE id = ?', next, time(), member.id);
                return {};
            }, { none: { errors: ['memberNeeded'] } });
        },

        // Ends the other logins of the member and the marks of all browsers. Returns { device }: the new mark of this one
        async changePassword(token, { current, password, confirm }, source) {
            const errors = passwordErrors(password, confirm);
            if (errors.length) return { errors };
            const member = await use((db) => memberOf(db, textOf(token)));
            if (!member) return { errors: ['memberNeeded'] };
            if (member.errors) return member;
            const tried = await attempt(source, [[failedCurrent, member.id]], async () => (await matches(current, member.password_hash) ? hash(password) : ''));
            if (tried.errors) return tried;
            if (!tried.value) return { errors: ['memberCurrent'] };
            tried.undo();
            const secret = random(32);
            return change(async (db) => {
                // Not when the login ended or the password was changed during the calculation
                const still = await memberOf(db, token);
                if (!still || still.password_hash !== member.password_hash) throw refusal('memberNeeded');
                await db.run('UPDATE members SET password_hash = ?, device_secret = ?, updated_at = ? WHERE id = ?', tried.value, secret, time(), member.id);
                await db.run('DELETE FROM sessions WHERE member_id = ? AND token_hash != ?', member.id, sha256(token));
                return { device: newDevice(secret) };
            }, { none: { errors: ['memberNeeded'] } });
        },

        // --- For the administrator ---

        add: (input) => create(input),
        stop: (id) => changeOne('UPDATE members SET disabled = 1, updated_at = ? WHERE id = ?', id, time()),
        allow: (id) => changeOne('UPDATE members SET disabled = 0, updated_at = ? WHERE id = ?', id, time()),
        remove: (id) => changeOne('DELETE FROM members WHERE id = ?', id),
        async reset(id, password) {
            const errors = passwordErrors(password);
            if (errors.length) return { errors };
            const made = await attempt(null, [], () => hash(password));
            return made.errors ? made : changeOne('UPDATE members SET password_hash = ?, device_secret = ?, updated_at = ? WHERE id = ?', id, made.value, random(32), time());
        },

        // One page of the members, the newest first: { items, total, page, pages } or { errors }. words: a part of the address or the name
        list: ({ words = '', page = 1 } = {}) => use(async (db) => {
            const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
            const where = words ? "WHERE email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\'" : '';
            const params = words ? [like(words.normalize('NFKC').toLowerCase()), like(words)] : [];
            const { n: total } = await db.get(`SELECT COUNT(*) AS n FROM members ${where}`, ...params);
            const pages = Math.max(1, Math.ceil(total / PAGE)), at = Math.min(pages, Math.max(1, page));
            const rows = await db.all(`SELECT id, email, name, disabled, created_at FROM members ${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`, ...params, PAGE, (at - 1) * PAGE);
            return { items: rows.map(({ disabled, created_at: createdAt, ...rest }) => ({ ...rest, isStopped: !!disabled, createdAt })), total, page: at, pages, from: (at - 1) * PAGE + 1 };
        }, { none: { items: [], total: 0, page: 1, pages: 1, from: 1 } })
    };
}

module.exports = { createMembers, normalEmail };

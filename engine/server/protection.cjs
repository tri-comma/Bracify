'use strict';
/**
 * Spam protection for forms anyone can send (#124): a signed time token, a
 * per-client send limiter and a small file of refusal counters for Studio.
 * No dependency on the rest of the server; the caller passes the session key.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REASONS = ['rate', 'honeypot', 'tooFast', 'token', 'cap', 'size'];
const GITIGNORE = require('./sys-gitignore.cjs');
const MAX_KEYS = 10000;
const FLUSH_MS = 1000;
const NEAR_CAP_RATIO = 0.8;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sign = (sessionKey, ms) => b64url(crypto.createHmac('sha256', sessionKey).update('ts.' + ms).digest());

/** Local date as YYYY-MM-DD. */
const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** A token proving when the form was rendered: v1.<ms>.<signature>. */
function issueToken(sessionKey, nowMs) {
  return `v1.${nowMs}.${sign(sessionKey, nowMs)}`;
}

/** 'ok' | 'fast' | 'expired' | 'invalid'. Never throws. */
function checkToken(sessionKey, value, nowMs, { minMs = 2000, maxMs = 86400000 } = {}) {
  try {
    if (typeof value !== 'string' || value.length > 200) return 'invalid';
    const m = /^v1\.(\d{1,15})\.([A-Za-z0-9_-]+)$/.exec(value);
    if (!m) return 'invalid';
    const expected = Buffer.from(sign(sessionKey, m[1]));
    const given = Buffer.from(m[2]);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return 'invalid';
    const age = nowMs - Number(m[1]);
    if (age < 0) return 'invalid';
    if (age > maxMs) return 'expired';
    if (age < minMs) return 'fast';
    return 'ok';
  } catch {
    return 'invalid';
  }
}

/** Fixed-window limiter per key. hit() counts only when it returns 'ok'. */
function createSendLimiter({ now = Date.now } = {}) {
  const map = new Map();
  return {
    // The answer hit() would give, without counting the send
    peek(key, perMinute, perDay) {
      const e = map.get(key);
      if (!e) return 'ok';
      const t = now();
      if (e.minute === Math.floor(t / 60000) && e.perMin >= perMinute) return 'minute';
      if (e.day === localDate(t) && e.perDay >= perDay) return 'day';
      return 'ok';
    },
    hit(key, perMinute, perDay) {
      const t = now();
      const minute = Math.floor(t / 60000);
      const day = localDate(t);
      let e = map.get(key);
      if (!e) {
        if (map.size >= MAX_KEYS) {
          for (const [k, v] of map) if (v.day !== day && v.minute !== minute) map.delete(k);
          if (map.size >= MAX_KEYS) map.delete(map.keys().next().value);
        }
        e = { minute, perMin: 0, day, perDay: 0 };
        map.set(key, e);
      }
      if (e.minute !== minute) { e.minute = minute; e.perMin = 0; }
      if (e.day !== day) { e.day = day; e.perDay = 0; }
      if (e.perMin >= perMinute) return 'minute';
      if (e.perDay >= perDay) return 'day';
      e.perMin++;
      e.perDay++;
      return 'ok';
    },
  };
}

const zeroCounts = () => Object.fromEntries(REASONS.map((r) => [r, 0]));
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Refusal counters persisted to <dir>/protection.json (debounced, atomic). */
function createStats(dir, { now = Date.now } = {}) {
  const file = path.join(dir, 'protection.json');
  let doc = null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(j) && j.version === 1 && isObject(j.total) && isObject(j.today) && isObject(j.nearCap)
      && REASONS.every((r) => typeof j.total[r] === 'number' && typeof j.today[r] === 'number')) doc = j;
  } catch { /* missing or broken: start fresh */ }
  if (!doc) doc = { version: 1, since: new Date(now()).toISOString(), today: { date: localDate(now()), ...zeroCounts() }, total: zeroCounts(), nearCap: {} };

  const rollDay = () => {
    const d = localDate(now());
    if (doc.today.date !== d) doc.today = { date: d, ...zeroCounts() };
  };
  rollDay();

  let timer = null;
  const flush = () => {
    timer = null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      // Keep the counters out of version control, but never touch an existing .gitignore
      try { fs.writeFileSync(path.join(dir, '.gitignore'), GITIGNORE, { flag: 'wx' }); } catch { /* exists or not writable */ }
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc));
      fs.renameSync(tmp, file);
    } catch { /* counters are best effort */ }
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(flush, FLUSH_MS);
    if (timer.unref) timer.unref();
  };

  return {
    refuse(reason) {
      if (!REASONS.includes(reason)) return;
      rollDay();
      doc.today[reason]++;
      doc.total[reason]++;
      schedule();
    },
    nearCap(entity, count, cap) {
      const cur = doc.nearCap[entity];
      if (count > 0 && count >= NEAR_CAP_RATIO * cap) {
        if (cur && cur.count === count && cur.cap === cap) return;
        doc.nearCap[entity] = { count, cap, at: new Date(now()).toISOString() };
      } else if (cur) {
        delete doc.nearCap[entity];
      } else return;
      schedule();
    },
    read() {
      rollDay();
      return JSON.parse(JSON.stringify(doc));
    },
  };
}

module.exports = { REASONS, issueToken, checkToken, createSendLimiter, createStats };

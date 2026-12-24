'use strict';
// Notifications (#108, docs/ja/notify.md): the mail to the owner, the auto-reply to the sender and the webhook.
//
// createNotifier({ logger, now, transport, fetchImpl }) -> { notify(job), sendTestMail(cfg), idle() }
//   notify(job) runs in the background and never throws; idle() resolves when every pending job has settled (tests).
//   transport: async (message) => info, nodemailer message fields as strings (from, to, subject, text, replyTo);
//              the default builds a nodemailer transport per call from the mail configuration.
//   job: { entity, record (as stored), form, autoreplyForm, host, cfg (settings.mailConfig), webhookUrl }
//
// Privacy: the log only ever holds the entity name and the outcome. Submitted values, addresses and the password are
// never logged (#120), error texts are scrubbed of both before they are logged or returned.

const messages = require('./messages.cjs');
const { RECORD_META } = require('../lib/engine.cjs');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAILS_PER_HOUR = 100;
const REPLIES_PER_DAY = 3;
const REPLIES_PER_HOUR = 50; // a budget of its own: auto-replies never use up a notification slot, nor the reverse
const MAX_TRACKED_ADDRESSES = 10000;
const HOOK_TIMEOUT_MS = 5000;
const SMTP_TIMEOUT_MS = 15000;
const MAX_REASON = 300;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
// A header value never carries a line break or any other control character
const clean = (v) => String(v === undefined || v === null ? '' : v).replace(CONTROL, '');

const ADDRESS_RE = /^[^\s@<>()\[\]",;:\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const isValidAddress = (v) => typeof v === 'string' && v.length > 0 && v.length <= 254 && !/[\u0000-\u001f\u007f]/.test(v) && ADDRESS_RE.test(v);

const cleanHost = (host) => {
    const h = String(host === undefined || host === null ? '' : host).replace(/[^A-Za-z0-9.:\-\[\]]/g, '').slice(0, 253);
    return h || 'localhost';
};

// The first thing a mail account still lacks, in words for the settings screen (null = ready)
const missingMailSetting = (cfg) => {
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    if (typeof c.user !== 'string' || !c.user) return 'User name is not set';
    if (typeof c.pass !== 'string' || !c.pass) return 'Password is not set';
    if (typeof c.host !== 'string' || !c.host) return 'SMTP server is not set';
    const port = Number(c.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Port is not set';
    if (c.security !== 'ssl' && c.security !== 'starttls') return 'Encryption is not set';
    return null;
};

const DEFAULT_REPLY = {
    ja: {
        subject: 'お問い合わせを受け付けました',
        text: 'このメールは自動で送っています。お送りいただいた内容を受け付けました。\n必要に応じて、担当者からあらためてご連絡します。\nこのアドレスは送信専用のため、返信いただいてもお答えできません。'
    },
    en: {
        subject: 'We received your message',
        text: 'This is an automatic reply. We have received your message.\nWe will get back to you if needed.\nThis address is send-only, so replies to this mail are not read.'
    }
};

const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const getPath = (obj, dotted) => String(dotted).split('.').reduce((o, k) => (o !== null && typeof o === 'object' && own(o, k)) ? o[k] : undefined, obj);

const defaultSend = async (message, cfg) => {
    const nodemailer = require('nodemailer');
    const transport = nodemailer.createTransport({
        host: cfg.host,
        port: Number(cfg.port),
        secure: cfg.security === 'ssl',
        requireTLS: cfg.security === 'starttls',
        auth: { user: cfg.user, pass: cfg.pass },
        connectionTimeout: SMTP_TIMEOUT_MS,
        greetingTimeout: SMTP_TIMEOUT_MS,
        socketTimeout: SMTP_TIMEOUT_MS,
        disableFileAccess: true,
        disableUrlAccess: true
    });
    try { return await transport.sendMail(message); } finally { try { transport.close(); } catch (e) { /* ignore */ } }
};

const createNotifier = (options = {}) => {
    const logger = typeof options.logger === 'function' ? options.logger : () => { };
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    const send = (message, cfg) => (options.transport ? options.transport(message) : defaultSend(message, cfg));
    const log = (m) => { try { logger(m); } catch (e) { /* a broken logger must not break a notification */ } };

    // Mails sent in the last hour (notifications, auto-replies and test mails together) and auto-replies per address
    const sentTimes = [];
    const replyTimes = [];
    const replies = new Map(); // lowercased address -> timestamps within the last day

    // Two budgets per rolling hour: mails to the owner (notifications and test mails, 100) and auto-replies (50)
    const take = (list, max) => {
        const t = now();
        const live = list.filter(x => x > t - HOUR_MS);
        list.length = 0;
        list.push(...live);
        if (list.length >= max) return false;
        list.push(t);
        return true;
    };
    const takeSlot = () => take(sentTimes, MAILS_PER_HOUR);
    const takeReplySlot = () => take(replyTimes, REPLIES_PER_HOUR);
    const replyAllowed = (addr) => {
        const t = now();
        const list = (replies.get(addr) || []).filter(x => x > t - DAY_MS);
        if (list.length) replies.set(addr, list); else replies.delete(addr);
        return list.length < REPLIES_PER_DAY;
    };
    const noteReply = (addr) => {
        const t = now();
        const list = replies.get(addr);
        if (list) { list.push(t); return; }
        if (replies.size >= MAX_TRACKED_ADDRESSES) {
            for (const [k, v] of replies) { if (!v.some(x => x > t - DAY_MS)) replies.delete(k); }
            // Still full of live entries: drop the oldest one rather than grow without bound
            if (replies.size >= MAX_TRACKED_ADDRESSES) replies.delete(replies.keys().next().value);
        }
        replies.set(addr, [t]);
    };

    // An error text that is safe to log or to show: one line, no addresses, no password, no URL, at most 300 characters
    // mail = true: a plain-English sentence for the common mail failures (what to check), the technical detail in parentheses
    const reasonOf = (e, cfg, extra = [], mail = false) => {
        const first = e && Array.isArray(e.errors) && e.errors.length ? e.errors[0] : null;
        const code = String((e && e.code) || (first && first.code) || '');
        const raw = String((e && e.message) || (first && first.message) || (e !== null && typeof e === 'object' ? '' : e) || '').replace(CONTROL, ' ').trim();
        const where = cfg && cfg.host ? `${cfg.host}${cfg.port ? ':' + cfg.port : ''}` : 'the mail server';
        let sentence = '';
        if (mail) {
            if (code === 'ECONNECTION' || code === 'ECONNREFUSED' || code === 'ECONNRESET') sentence = `The mail server at ${where} did not accept the connection. Check SMTP server and Port.`;
            else if (code === 'ETIMEDOUT' || /timed? ?out|never received/i.test(raw) && !code) sentence = `The mail server at ${where} did not answer in time. Check SMTP server, Port and Encryption.`;
            else if (code === 'EDNS' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') sentence = `The mail server name ${cfg && cfg.host ? cfg.host : ''} was not found. Check SMTP server.`.replace('name  was', 'name was');
            else if (code === 'EAUTH') sentence = 'The mail server refused the user name or password. Gmail needs an app password, iCloud Mail an app-specific password.';
            else if (code === 'ETLS' || (code === 'ESOCKET' && /tls|ssl|certificate|wrong version|handshake/i.test(raw)) || /^ERR_(TLS|SSL)|CERT_|SELF_SIGNED/.test(code)) sentence = 'A secure connection to the mail server could not be made. Check Encryption and Port.';
            else if (code === 'ESOCKET') sentence = `The mail server at ${where} did not accept the connection. Check SMTP server and Port.`;
        }
        // The detail: the server's response or the message; an empty message (AggregateError) falls back to the code
        const detail = (e && e.response && typeof e.response === 'string' ? e.response.replace(CONTROL, ' ').trim() : '') || raw || code;
        let s = sentence ? (detail ? `${sentence} (${detail})` : sentence) : (detail || 'unknown error');
        const secrets = [cfg && cfg.pass, cfg && cfg.user, ...extra].filter(x => typeof x === 'string' && x.length > 0);
        for (const secret of secrets) s = s.split(secret).join('[hidden]');
        s = s.replace(/[^\s<>"',;()]+@[^\s<>"',;()]+/g, '[address]').replace(/\s+/g, ' ').trim();
        return Array.from(s).slice(0, MAX_REASON).join('') || 'unknown error';
    };

    const subjectOf = (lang, host, entity) => (lang === 'ja'
        ? `${host} に新しい送信があります（${entity}）`
        : `New submission on ${host} (${entity})`);

    // "label: value" lines: the form's fields in form order, then every other stored key. Never the id, the time (it has its
    // own line), the values Bracify adds (data-t-*, the created / updated times) or a password / file field of any form of the entity.
    const bodyLines = (record, form) => {
        const labels = form && isObj(form.labels) ? form.labels : {};
        // A file field (form.files) shows only the file name; every other password / file field is left out
        const files = Array.isArray(form && form.files) ? form.files.map(String) : [];
        const secret = (Array.isArray(form && form.secret) ? form.secret.map(String) : []).filter(s => !files.includes(s));
        const hidden = (p) => p === 'id' || p === 'received_at' || RECORD_META.includes(p) || p.split('.')[0].startsWith('data-t-') || secret.some(s => p === s || p.startsWith(s + '.'));
        const lines = [];
        const seen = new Set();
        const text = (v) => Array.isArray(v) ? v.map(x => (x !== null && typeof x === 'object') ? JSON.stringify(x) : String(x)).join(', ') : String(v);
        const walk = (p, v) => {
            if (v === undefined || v === null || hidden(p) || seen.has(p)) return;
            if (files.includes(p)) {
                if (isObj(v) && typeof v.name === 'string' && v.name) { seen.add(p); lines.push(`${own(labels, p) && labels[p] ? labels[p] : p}: ${v.name}`); }
                return;
            }
            if (isObj(v)) { for (const k of Object.keys(v)) walk(`${p}.${k}`, v[k]); return; }
            seen.add(p);
            lines.push(`${own(labels, p) && labels[p] ? labels[p] : p}: ${text(v)}`);
        };
        for (const name of Array.isArray(form && form.order) ? form.order : []) walk(String(name), getPath(record, name));
        for (const k of Object.keys(record)) walk(k, record[k]);
        return lines;
    };

    // The record without the secret fields (the webhook payload)
    const publicRecord = (record, form) => {
        let copy;
        try { copy = JSON.parse(JSON.stringify(record)); } catch (e) { return {}; }
        for (const name of Array.isArray(form && form.secret) ? form.secret : []) {
            const parts = String(name).split('.');
            let o = copy;
            for (let i = 0; i < parts.length - 1 && isObj(o); i++) o = o[parts[i]];
            if (isObj(o)) delete o[parts[parts.length - 1]];
        }
        return copy;
    };

    const mailPart = async (j, ctx) => {
        const { entity, cfg, record, form, autoreplyForm, lang, host } = ctx;
        if (missingMailSetting(cfg)) return;
        const from = clean(cfg.mailFrom || cfg.user);

        // The notification
        const firstEmail = form && Array.isArray(form.emailFields) ? record[form.emailFields[0]] : undefined;
        const text = lang === 'ja'
            ? `${host} の ${entity} に新しい送信がありました。`
            : `A new submission arrived for ${entity} on ${host}.`;
        const fields = bodyLines(record, form);
        const at = typeof record.received_at === 'string' && record.received_at ? record.received_at : new Date(now()).toISOString();
        const body = [text, '', ...(fields.length ? [...fields, ''] : []), `${lang === 'ja' ? '受け付けた時刻' : 'Received at'}: ${at}`].join('\n');
        const message = { from, to: clean(cfg.notifyTo || cfg.user), subject: ctx.subject, text: body };
        if (isValidAddress(firstEmail)) message.replyTo = firstEmail;
        await sendOne(message, cfg, entity, 'notification');

        // The auto-reply: only to a valid address of the auto-reply form's first email field, never with submitted values
        if (!autoreplyForm || !Array.isArray(autoreplyForm.emailFields)) return;
        const to = record[autoreplyForm.emailFields[0]];
        if (!isValidAddress(to)) return;
        const key = to.toLowerCase();
        if (!replyAllowed(key)) { log(`[Notify] ${entity}: skipped: auto-reply limit for one address`); return; }
        const rl = messages.lang(autoreplyForm.lang);
        const reply = {
            from,
            to,
            subject: clean(cfg.autoreplySubject) || DEFAULT_REPLY[rl].subject,
            text: (typeof cfg.autoreplyText === 'string' && cfg.autoreplyText) ? cfg.autoreplyText : DEFAULT_REPLY[rl].text
        };
        if (await sendOne(reply, cfg, entity, 'auto-reply', () => noteReply(key)) === 'limit') return;
    };

    // Sends one mail under the hourly limit. Returns 'sent', 'failed' or 'limit'; never throws.
    const sendOne = async (message, cfg, entity, what, onAttempt) => {
        if (!(onAttempt ? takeReplySlot() : takeSlot())) { log(`[Notify] ${entity}: skipped: hourly limit${onAttempt ? ' of auto-replies' : ''}`); return 'limit'; }
        if (onAttempt) onAttempt();
        try {
            await send(message, cfg);
            log(`[Notify] ${entity}: ${what} sent`);
            return 'sent';
        } catch (e) {
            log(`[Notify] ${entity}: mail failed: ${reasonOf(e, cfg, [message.to], true)}`);
            return 'failed';
        }
    };

    const hookPart = async (ctx) => {
        const { entity, webhookUrl, record, form } = ctx;
        if (typeof webhookUrl !== 'string' || !/^https?:\/\//i.test(webhookUrl) || !fetchImpl) return;
        const controller = new AbortController();
        // A timer that keeps the process alive until it fires or is cleared: the call is never left hanging
        const timer = setTimeout(() => controller.abort(new Error('no answer within 5 seconds')), HOOK_TIMEOUT_MS);
        try {
            const payload = { text: ctx.subject, entity, record: publicRecord(record, form), receivedAt: record.received_at };
            const res = await fetchImpl(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller.signal
            });
            if (res && res.ok) {
                try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => { }); } catch (e) { /* ignore */ }
            } else {
                log(`[Notify] ${entity}: webhook failed: ${res && res.status ? `status ${res.status}` : 'no response'}`);
                try { if (res && res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => { }); } catch (e) { /* ignore */ }
            }
        } catch (e) {
            log(`[Notify] ${entity}: webhook failed: ${reasonOf(e, null, [webhookUrl])}`);
        } finally {
            clearTimeout(timer);
        }
    };

    const run = async (job) => {
        const j = job && typeof job === 'object' ? job : {};
        const entity = typeof j.entity === 'string' ? j.entity : '';
        try {
            const record = isObj(j.record) ? j.record : {};
            const form = isObj(j.form) ? j.form : {};
            const lang = messages.lang(form.lang);
            const host = cleanHost(j.host);
            const ctx = {
                entity, record, form, lang, host,
                cfg: isObj(j.cfg) ? j.cfg : {},
                autoreplyForm: isObj(j.autoreplyForm) ? j.autoreplyForm : null,
                webhookUrl: j.webhookUrl,
                subject: subjectOf(lang, host, entity)
            };
            await Promise.all([
                mailPart(j, ctx).catch(() => log(`[Notify] ${entity}: mail failed: internal error`)),
                hookPart(ctx).catch(() => log(`[Notify] ${entity}: webhook failed: internal error`))
            ]);
        } catch (e) {
            log(`[Notify] ${entity}: internal error`);
        }
    };

    const pending = new Set();
    const notify = (job) => {
        let p;
        try { p = run(job); } catch (e) { return; }
        p = p.catch(() => { }).then(() => { pending.delete(p); });
        pending.add(p);
    };
    const idle = async () => { while (pending.size) await Promise.all(Array.from(pending)); };

    // { ok: true } or { ok: false, error }: the Studio "Send a test mail" button
    const sendTestMail = async (cfg) => {
        const c = isObj(cfg) ? cfg : {};
        const missing = missingMailSetting(c);
        if (missing) return { ok: false, error: missing };
        if (!takeSlot()) return { ok: false, error: 'The hourly limit of 100 mails is reached. Try again later.' };
        try {
            await send({
                from: clean(c.mailFrom || c.user),
                to: clean(c.notifyTo || c.user),
                subject: 'Bracify test mail',
                text: 'This is a test mail from Bracify. Mail notifications are set up.'
            }, c);
            return { ok: true };
        } catch (e) {
            return { ok: false, error: reasonOf(e, c, [c.notifyTo || c.user], true) };
        }
    };

    return { notify, sendTestMail, idle };
};

module.exports = { createNotifier, isValidAddress, missingMailSetting };

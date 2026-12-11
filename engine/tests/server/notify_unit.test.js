import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #108: the notifier (mail to the owner, auto-reply, webhook). Spec: docs/ja/notify.md.
// Unit tests of engine/server/notify.cjs with an injected transport and fetch (no network, no SMTP).
//
// Seams assumed (internal design, brief108.md):
//   createNotifier({ logger, now = Date.now, transport, fetchImpl = fetch }) -> { notify(job), sendTestMail(cfg), idle() }
//   job = { entity, record (as stored), form, autoreplyForm, host, cfg (mailConfig), webhookUrl }
//   transport(message): nodemailer message fields from, to, subject, text, replyTo
//   form = { lang, labels, secret, emailFields, order, notify, autoreply }
//   Webhook: fetchImpl(url, { method: 'POST', headers, body, signal }) with an AbortSignal that fires after 5 s

const require = createRequire(import.meta.url);
const { OWNER, SENDER, headerValues, toOf, lines, deferred } = require('../helpers/notify.cjs');
const notifyModule = () => require('../../server/notify.cjs');

const CFG = { service: 'other', host: 'smtp.example.test', port: 465, security: 'ssl', user: SENDER, pass: 'PW-MARKER-93aa', notifyTo: OWNER, mailFrom: '', autoreplySubject: '', autoreplyText: '' };
const RECEIVED = '2026-12-11T10:20:30.000Z';
const NAME = 'NAME-MARKER-Taro';
const MAIL = 'visitor.marker@visitor.example';
const BODY = 'BODY-MARKER-hello';

const formJa = (over = {}) => ({
    notify: true, autoreply: false, lang: 'ja',
    labels: { name: 'お名前', email: 'メールアドレス', body: 'お問い合わせ内容', 'meta.isbn': 'ISBN' },
    secret: [], types: {}, emailFields: ['email'], order: ['name', 'email', 'body'], ...over
});
const formEn = (over = {}) => formJa({ lang: 'en-US', labels: { name: 'Name', email: 'Email', body: 'Message', 'meta.isbn': 'ISBN' }, ...over });
const rec = (over = {}) => ({ id: 'r1', received_at: RECEIVED, name: NAME, email: MAIL, body: BODY, ...over });

// Builds a notifier with captures. opts: { now (fn), transport (async (m) => info), fetchImpl }
const make = (opts = {}) => {
    const mails = [], logs = [], hooks = [];
    const transport = async (m) => { mails.push(m); return opts.transport ? opts.transport(m) : { messageId: 'x' }; };
    const fetchImpl = async (url, init) => { hooks.push({ url, init }); return opts.fetchImpl ? opts.fetchImpl(url, init) : { ok: true, status: 200 }; };
    const n = notifyModule().createNotifier({ logger: (m) => logs.push(String(m)), now: opts.now || Date.now, transport, fetchImpl });
    const run = async (job) => { n.notify({ entity: 'contacts', record: rec(), form: formJa(), host: 'example.test', cfg: CFG, webhookUrl: '', ...job }); await n.idle(); };
    return { n, mails, logs, hooks, run };
};
const noLeak = (logs, values) => {
    const blob = logs.join('\n');
    for (const v of values) assert.ok(!blob.includes(v), `the log must not hold ${v}`);
};

// ---------------------------------------------------------------------------------------------
// The notification
// ---------------------------------------------------------------------------------------------

test('#108 notification (ja): subject, from, to and the exact body', async () => {
    const { mails, run } = make();
    await run({});
    assert.strictEqual(mails.length, 1);
    const m = mails[0];
    // docs: the subject is <host> に新しい送信があります（<entity>）; the corner brackets in the docs are quotation marks, not part of it
    assert.match(m.subject, /^example\.test に新しい送信があります（contacts）$/);
    assert.strictEqual(toOf(m), OWNER);
    assert.strictEqual(String(m.from), SENDER);
    assert.strictEqual(lines(m.text), [
        'example.test の contacts に新しい送信がありました。',
        '',
        `お名前: ${NAME}`,
        `メールアドレス: ${MAIL}`,
        `お問い合わせ内容: ${BODY}`,
        '',
        `受け付けた時刻: ${RECEIVED}`
    ].join('\n'));
    assert.ok(!('html' in m) || !m.html, 'a text mail');
});

test('#108 notification (en): subject, the English body, the language follows the form page', async () => {
    for (const lang of ['en-US', 'en', '', undefined, 'fr']) {
        const { mails, run } = make();
        await run({ form: formEn({ lang }) });
        assert.strictEqual(mails[0].subject, 'New submission on example.test (contacts)', String(lang));
        assert.strictEqual(lines(mails[0].text), [
            'A new submission arrived for contacts on example.test.',
            '',
            `Name: ${NAME}`,
            `Email: ${MAIL}`,
            `Message: ${BODY}`,
            '',
            `Received at: ${RECEIVED}`
        ].join('\n'), String(lang));
    }
    for (const lang of ['ja', 'ja-JP']) {
        const { mails, run } = make();
        await run({ form: formJa({ lang }) });
        assert.ok(mails[0].subject.includes('に新しい送信があります'), lang);
    }
});

test('#108 notification: From and To come from mailFrom / notifyTo, else from the user name', async () => {
    let t = make();
    await t.run({ cfg: { ...CFG, notifyTo: '', mailFrom: '' } });
    assert.strictEqual(toOf(t.mails[0]), SENDER, 'notifyTo empty -> the user name');
    assert.strictEqual(String(t.mails[0].from), SENDER);
    t = make();
    await t.run({ cfg: { ...CFG, notifyTo: 'boss@example.test', mailFrom: 'noreply@example.test' } });
    assert.strictEqual(toOf(t.mails[0]), 'boss@example.test');
    assert.strictEqual(String(t.mails[0].from), 'noreply@example.test');
});

test('#108 notification body: form order first, then other stored keys; no id, received_at, password, file or data-t-* values', async () => {
    const { mails, run } = make();
    await run({
        form: formJa({ secret: ['pw', 'upload'] }),
        record: rec({ pw: 'PASSWORD-MARKER', upload: 'FILE-MARKER.png', 'data-t-ts': 'TOKEN-MARKER', 'data-t-hp': 'HP-MARKER', extra: 'EXTRA-MARKER', zeta: 'Z-MARKER', body: BODY })
    });
    const text = mails[0].text;
    const bodyLines = lines(text).split('\n').filter(l => /^[^ ].*: /.test(l) && !l.startsWith('example.test') && !l.startsWith('受け付けた時刻'));
    assert.deepStrictEqual(bodyLines, [
        `お名前: ${NAME}`, `メールアドレス: ${MAIL}`, `お問い合わせ内容: ${BODY}`, 'extra: EXTRA-MARKER', 'zeta: Z-MARKER'
    ]);
    for (const hidden of ['PASSWORD-MARKER', 'FILE-MARKER', 'TOKEN-MARKER', 'HP-MARKER']) assert.ok(!text.includes(hidden), hidden);
    assert.ok(!/^id: /m.test(text) && !/r1/.test(text), 'no id');
    assert.ok(!/received_at/.test(text), 'the time is only in the last line');
    assert.strictEqual((text.match(new RegExp(RECEIVED.replace(/\./g, '\\.'), 'g')) || []).length, 1);
});

test('#108 notification body: nested objects use the label of the dotted path or the path, arrays are joined, booleans and numbers are plain', async () => {
    const { mails, run } = make();
    await run({
        form: formJa({ order: ['name', 'meta.isbn'] }),
        record: rec({ meta: { isbn: 'ISBN-1', deep: { x: 1 } }, tags: ['a', 'b', 'c'], agree: true, off: false, qty: 3, ratio: 2.5 })
    });
    const t = lines(mails[0].text);
    assert.ok(t.includes('\nISBN: ISBN-1\n'), t);
    assert.ok(t.includes('\nmeta.deep.x: 1\n'), t);
    assert.ok(t.includes('\ntags: a, b, c\n'), t);
    assert.ok(t.includes('\nagree: true\n'), t);
    assert.ok(t.includes('\noff: false\n'), t);
    assert.ok(t.includes('\nqty: 3\n'), t);
    assert.ok(t.includes('\nratio: 2.5\n'), t);
    assert.ok(!t.includes('[object Object]'), 'objects are never printed as such');
});

test('#108 Reply-To: the first email field when it holds a valid address', async () => {
    let t = make();
    await t.run({});
    assert.strictEqual(String(t.mails[0].replyTo), MAIL);
    t = make();
    await t.run({ form: formJa({ emailFields: ['contact', 'email'] }), record: rec({ contact: 'first@visitor.example', email: 'second@visitor.example' }) });
    assert.strictEqual(String(t.mails[0].replyTo), 'first@visitor.example', 'the first email field');
    for (const bad of ['not an address', 'a@b', '<a@b.example>', 'a@b.example, c@d.example', `a@b.example\r\nBcc: evil@x.example`, '', undefined]) {
        t = make();
        await t.run({ record: rec({ email: bad }) });
        assert.strictEqual(t.mails.length, 1, JSON.stringify(bad));
        assert.ok(!t.mails[0].replyTo, `no Reply-To for ${JSON.stringify(bad)}`);
    }
    t = make();
    await t.run({ form: formJa({ emailFields: [] }) });
    assert.ok(!t.mails[0].replyTo, 'a form without an email field');
});

test('#108 header safety: no CR, LF or control character in any header value', async () => {
    const evil = 'x\r\nBcc: attacker@evil.example\u0000\u0007\u007f';
    const t = make();
    await t.run({
        host: 'evil.example\r\nBcc: attacker@evil.example',
        cfg: { ...CFG, notifyTo: `${OWNER}\r\nBcc: a@evil.example`, mailFrom: `${SENDER}\r\nBcc: b@evil.example`, autoreplySubject: `Hello ${evil}` },
        form: formJa({ autoreply: true }), autoreplyForm: formJa({ autoreply: true })
    });
    assert.ok(t.mails.length >= 1);
    for (const m of t.mails) {
        for (const v of headerValues(m)) assert.ok(!/[\u0000-\u001f\u007f]/.test(v), `control character in header value ${JSON.stringify(v)}`);
    }
    // the body is text: a CR/LF inside a value cannot add a header (there are no headers in a body)
    const injected = make();
    await injected.run({ record: rec({ name: 'a\r\nBcc: attacker@evil.example' }) });
    assert.ok(!headerValues(injected.mails[0]).some(v => /attacker/.test(v)));
});

test('#108 host in the subject: only [A-Za-z0-9.:-[]] is kept, at most 253 characters, localhost when empty', async () => {
    const cases = [
        ['example.test:3000', 'example.test:3000'],
        ['[::1]', '[::1]'],
        ['127.0.0.1', '127.0.0.1'],
        ['a b/c<d>"e\'', 'abcde'],
        ['evil.example\r\nBcc: x@y.example', 'evil.exampleBcc:xy.example'],
        ['ホスト.example', '.example'],
        ['', 'localhost'],
        [undefined, 'localhost'],
        ['\r\n <>', 'localhost'],
        ['a'.repeat(300), 'a'.repeat(253)]
    ];
    for (const [host, expected] of cases) {
        const t = make();
        await t.run({ host, form: formEn() });
        assert.strictEqual(t.mails[0].subject, `New submission on ${expected} (contacts)`, JSON.stringify(host));
    }
});

test('#108 address validation: the auto-reply goes only to a valid address', async () => {
    const valid = ['a@b.example', 'user+tag@sub.example.co', 'first.last@example-host.example', 'a_b@x1.example', 'A@B.EXAMPLE', 'a'.repeat(244) + '@x.example'];
    const invalid = [
        'a@b', 'a b@x.example', 'a@x..example', '<a@x.example>', 'a@x.example,b@y.example', 'a@x.example;b@y.example', 'a"b@x.example',
        'a@-x.example', 'a@x-.example', '@x.example', 'a@', 'a@@x.example', 'a\\b@x.example', 'a(b)@x.example', 'a[b]@x.example',
        'a@x.example\r\nBcc: z@y.example', 'a\u0007@x.example', 'a\u007f@x.example', 'a\tb@x.example', 'a:b@x.example',
        'a'.repeat(245) + '@x.example', ''
    ];
    const t = make();
    const af = formJa({ autoreply: true });
    for (const addr of [...valid, ...invalid]) await t.run({ record: rec({ email: addr }), form: af, autoreplyForm: af });
    const replies = t.mails.filter(m => toOf(m) !== OWNER).map(toOf);
    for (const a of valid) assert.ok(replies.includes(a), `valid, expected an auto-reply: ${a.slice(0, 40)}`);
    for (const a of invalid) assert.ok(!replies.some(r => r === a || r.trim() === a.trim()), `invalid, expected none: ${JSON.stringify(a.slice(0, 40))}`);
    assert.strictEqual(replies.length, valid.length);
});

// ---------------------------------------------------------------------------------------------
// The auto-reply
// ---------------------------------------------------------------------------------------------

const JA_REPLY = 'このメールは自動で送っています。お送りいただいた内容を受け付けました。\n必要に応じて、担当者からあらためてご連絡します。\nこのアドレスは送信専用のため、返信いただいてもお答えできません。';
const EN_REPLY = 'This is an automatic reply. We have received your message.\nWe will get back to you if needed.\nThis address is send-only, so replies to this mail are not read.';

test('#108 auto-reply: the default subject and text follow the language of the form, and hold nothing the visitor sent', async () => {
    for (const [lang, subject, text] of [['ja', 'お問い合わせを受け付けました', JA_REPLY], ['en-US', 'We received your message', EN_REPLY], ['', 'We received your message', EN_REPLY]]) {
        const t = make();
        const f = formJa({ lang, autoreply: true });
        await t.run({ form: f, autoreplyForm: f });
        assert.strictEqual(t.mails.length, 2, 'the notification and the auto-reply');
        const reply = t.mails.find(m => toOf(m) === MAIL);
        assert.ok(reply, 'sent to the email field');
        assert.strictEqual(reply.subject, subject, lang);
        assert.strictEqual(lines(reply.text), text, lang);
        assert.strictEqual(String(reply.from), SENDER);
        const blob = JSON.stringify(reply.subject + reply.text + (reply.html || ''));
        for (const v of [NAME, BODY, 'r1']) assert.ok(!blob.includes(v), `no submitted value: ${v}`);
        // the notification still goes to the owner and is the only mail to him
        assert.strictEqual(t.mails.filter(m => toOf(m) === OWNER).length, 1);
    }
});

test('#108 auto-reply: the settings subject and text replace the defaults, still without values', async () => {
    const t = make();
    const f = formJa({ autoreply: true });
    await t.run({ form: f, autoreplyForm: f, cfg: { ...CFG, autoreplySubject: 'Thanks!', autoreplyText: 'Line one\nLine two' } });
    const reply = t.mails.find(m => toOf(m) === MAIL);
    assert.strictEqual(reply.subject, 'Thanks!');
    assert.strictEqual(lines(reply.text), 'Line one\nLine two');
    assert.ok(!reply.text.includes(NAME) && !reply.text.includes(BODY));
    // a custom subject only: the default text stays
    const t2 = make();
    await t2.run({ form: f, autoreplyForm: f, cfg: { ...CFG, autoreplySubject: 'Only subject' } });
    const r2 = t2.mails.find(m => toOf(m) === MAIL);
    assert.strictEqual(r2.subject, 'Only subject');
    assert.strictEqual(lines(r2.text), JA_REPLY);
});

test('#108 auto-reply: not sent without an auto-reply form, and the notification is unaffected', async () => {
    const t = make();
    await t.run({ form: formJa(), autoreplyForm: null });
    assert.strictEqual(t.mails.length, 1);
    assert.strictEqual(toOf(t.mails[0]), OWNER);
    const t2 = make();
    await t2.run({ form: formJa(), autoreplyForm: undefined });
    assert.strictEqual(t2.mails.length, 1);
    // an auto-reply form without a valid address: only the notification
    const f = formJa({ autoreply: true });
    const t3 = make();
    await t3.run({ record: rec({ email: 'nope' }), form: f, autoreplyForm: f });
    assert.strictEqual(t3.mails.length, 1);
    assert.strictEqual(toOf(t3.mails[0]), OWNER);
});

test('#108 auto-reply: the address is the first email field of the auto-reply form', async () => {
    const f = formJa({ autoreply: true, emailFields: ['contact', 'email'] });
    const t = make();
    await t.run({ form: f, autoreplyForm: f, record: rec({ contact: 'first@visitor.example', email: 'second@visitor.example' }) });
    assert.ok(t.mails.some(m => toOf(m) === 'first@visitor.example'));
    assert.ok(!t.mails.some(m => toOf(m) === 'second@visitor.example'));
});

test('#108 auto-reply: at most 3 a day per address (case-insensitive), rolling', async () => {
    let now = Date.UTC(2026, 11, 11, 0, 0, 0);
    const t = make({ now: () => now });
    const f = formJa({ autoreply: true });
    const send = (email) => t.run({ form: f, autoreplyForm: f, record: rec({ email }) });
    const repliesTo = (addr) => t.mails.filter(m => toOf(m).toLowerCase() === addr).length;
    for (const e of ['Visitor@Example.test', 'visitor@example.test', 'VISITOR@EXAMPLE.TEST', 'visitor@example.test']) { await send(e); now += 60 * 1000; }
    assert.strictEqual(repliesTo('visitor@example.test'), 3, 'the 4th within a day is skipped');
    assert.strictEqual(t.mails.filter(m => toOf(m) === OWNER).length, 4, 'the owner is told every time');
    await send('other@example.test');
    assert.strictEqual(repliesTo('other@example.test'), 1, 'another address is not affected');
    now += 23 * 3600 * 1000;
    await send('visitor@example.test');
    assert.strictEqual(repliesTo('visitor@example.test'), 3, 'still within 24 hours of the first');
    now += 2 * 3600 * 1000;
    await send('visitor@example.test');
    assert.strictEqual(repliesTo('visitor@example.test'), 4, 'a day later it works again');
});

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

test('#108 hourly limit: 100 mails per rolling hour, then skipped and logged; it frees up as time passes', async () => {
    let now = Date.UTC(2026, 11, 11, 0, 0, 0);
    const t = make({ now: () => now });
    const sendN = async (n, label) => { for (let i = 0; i < n; i++) await t.run({ record: rec({ id: label + i }) }); };
    await sendN(50, 'a');
    now += 30 * 60 * 1000;
    await sendN(50, 'b');
    assert.strictEqual(t.mails.length, 100);
    await t.run({ record: rec({ id: 'over' }) });
    assert.strictEqual(t.mails.length, 100, 'the 101st is not sent');
    assert.ok(t.logs.some(l => /\[Notify\]/.test(l) && /contacts/.test(l) && /skipped: hourly limit/.test(l)), t.logs.join('\n'));
    noLeak(t.logs, [NAME, MAIL, BODY, OWNER, SENDER]);
    now += 31 * 60 * 1000; // the first 50 are now more than an hour old
    await sendN(50, 'c');
    assert.strictEqual(t.mails.length, 150, 'the oldest 50 slots are free again');
    await t.run({ record: rec({ id: 'over2' }) });
    assert.strictEqual(t.mails.length, 150, 'and the window is full again');
});

test('#108 hourly limit: notifications and test mails share 100 an hour; auto-replies have their own budget', async () => {
    const now = Date.UTC(2026, 11, 11, 0, 0, 0);
    const t = make({ now: () => now });
    for (let i = 0; i < 99; i++) await t.run({ record: rec({ id: 'n' + i }) });
    const f = formJa({ autoreply: true });
    await t.run({ form: f, autoreplyForm: f, record: rec({ id: 'last' }) });
    assert.strictEqual(t.mails.length, 101, 'the 100th notification and the auto-reply (a budget of its own) are sent');
    await t.run({ record: rec({ id: 'over' }) });
    assert.strictEqual(t.mails.length, 101);
    assert.ok(t.logs.some(l => /skipped: hourly limit/.test(l)));
    const r = await t.n.sendTestMail(CFG);
    assert.strictEqual(r.ok, false, 'a test mail over the limit is not sent');
    assert.strictEqual(t.mails.length, 101);
});

// ---------------------------------------------------------------------------------------------
// Not set up
// ---------------------------------------------------------------------------------------------

test('#108 mail that is not set up is never sent, and the webhook still runs', async () => {
    const notReady = {
        'no user name': { ...CFG, user: '' },
        'no password': { ...CFG, pass: '' },
        'no password at all': { ...CFG, pass: undefined },
        'other without host': { ...CFG, host: '' },
        'other without port': { ...CFG, port: undefined },
        'other without encryption': { ...CFG, security: '' }
    };
    for (const [label, cfg] of Object.entries(notReady)) {
        const t = make();
        const f = formJa({ autoreply: true });
        await t.run({ cfg, form: f, autoreplyForm: f, webhookUrl: 'https://hooks.example.test/x' });
        assert.strictEqual(t.mails.length, 0, label);
        assert.strictEqual(t.hooks.length, 1, `${label}: the webhook is independent of the mail`);
    }
    // presets are ready with a user name and a password only
    for (const service of ['gmail', 'icloud']) {
        const t = make();
        await t.run({ cfg: { ...CFG, service, host: service === 'gmail' ? 'smtp.gmail.com' : 'smtp.mail.me.com', port: service === 'gmail' ? 465 : 587, security: service === 'gmail' ? 'ssl' : 'starttls' } });
        assert.strictEqual(t.mails.length, 1, service);
    }
});

// ---------------------------------------------------------------------------------------------
// Failures and logs
// ---------------------------------------------------------------------------------------------

test('#108 a failing transport never throws, is logged as [Notify] without values, addresses or the password', async () => {
    const t = make({ transport: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:465'); } });
    t.n.notify({ entity: 'contacts', record: rec(), form: formJa({ autoreply: true }), autoreplyForm: formJa({ autoreply: true }), host: 'example.test', cfg: CFG, webhookUrl: '' });
    await t.n.idle();
    const notifyLines = t.logs.filter(l => l.includes('[Notify]'));
    assert.ok(notifyLines.length >= 1, t.logs.join('\n'));
    assert.ok(notifyLines.some(l => /contacts/.test(l) && /mail failed: /.test(l) && /ECONNREFUSED/.test(l)), notifyLines.join('\n'));
    noLeak(t.logs, [NAME, MAIL, BODY, OWNER, SENDER, CFG.pass]);
});

test('#108 the error text in the log has no control characters and at most 300 characters', async () => {
    const t = make({ transport: async () => { throw new Error('first line\r\nsecond line\u0007 ' + 'x'.repeat(1000)); } });
    await t.run({});
    const line = t.logs.find(l => /mail failed: /.test(l));
    assert.ok(line, t.logs.join('\n'));
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f]/.test(line), 'one line, no control characters');
    assert.ok(!/\n/.test(line));
    const reason = line.slice(line.indexOf('mail failed: ') + 'mail failed: '.length);
    assert.ok(reason.length <= 300, `reason has ${reason.length} characters`);
    assert.ok(/first line/.test(reason));
});

test('#108 a successful send is logged by outcome only', async () => {
    const f = formJa({ autoreply: true });
    const t = make();
    await t.run({ form: f, autoreplyForm: f });
    const joined = t.logs.filter(l => l.includes('[Notify]')).join('\n');
    assert.match(joined, /contacts/);
    assert.match(joined, /notification sent/);
    assert.match(joined, /auto-reply sent/);
    noLeak(t.logs, [NAME, MAIL, BODY, OWNER, SENDER, CFG.pass, RECEIVED]);
});

test('#108 notify() returns at once and never throws; idle() waits for the pending jobs', async () => {
    const gate = deferred();
    const t = make({ transport: () => gate.promise });
    assert.doesNotThrow(() => { t.n.notify({ entity: 'contacts', record: rec(), form: formJa(), host: 'example.test', cfg: CFG, webhookUrl: '' }); });
    let idle = false;
    const idlePromise = t.n.idle().then(() => { idle = true; });
    await new Promise(r => setTimeout(r, 60));
    assert.strictEqual(idle, false, 'idle() waits while the transport is busy');
    assert.strictEqual(t.mails.length, 1, 'the transport was called');
    gate.resolve({});
    await idlePromise;
    assert.strictEqual(idle, true);
    // a job with garbage must not throw either
    assert.doesNotThrow(() => t.n.notify({ entity: 'contacts', record: null, form: null, host: 5, cfg: null }));
    assert.doesNotThrow(() => t.n.notify({}));
    await t.n.idle();
    // idle() on an idle notifier resolves
    await t.n.idle();
});

// ---------------------------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------------------------

const HOOK = 'https://hooks.example.test/services/T000';

test('#108 webhook: POST JSON { text, entity, record, receivedAt } with the subject as text; secret fields are left out', async () => {
    const t = make();
    await t.run({
        webhookUrl: HOOK, form: formJa({ secret: ['pw'] }),
        record: rec({ pw: 'PASSWORD-MARKER', meta: { isbn: 'I-1' } })
    });
    assert.strictEqual(t.hooks.length, 1);
    const { url, init } = t.hooks[0];
    assert.strictEqual(url, HOOK);
    assert.strictEqual(init.method, 'POST');
    const ct = Object.entries(init.headers || {}).find(([k]) => k.toLowerCase() === 'content-type');
    assert.ok(ct && /^application\/json/i.test(ct[1]), 'Content-Type: application/json');
    const body = JSON.parse(init.body);
    assert.deepStrictEqual(Object.keys(body).sort(), ['entity', 'receivedAt', 'record', 'text']);
    assert.strictEqual(body.entity, 'contacts');
    assert.strictEqual(body.receivedAt, RECEIVED);
    assert.strictEqual(body.text, t.mails[0].subject, 'the text is the subject of the notification mail');
    assert.strictEqual(body.record.name, NAME);
    assert.strictEqual(body.record.id, 'r1');
    assert.deepStrictEqual(body.record.meta, { isbn: 'I-1' });
    assert.ok(!('pw' in body.record) && !JSON.stringify(body).includes('PASSWORD-MARKER'), 'no password field');
    assert.ok(init.signal && typeof init.signal.aborted === 'boolean', 'an AbortSignal for the timeout');
    assert.strictEqual(init.signal.aborted, false);
});

test('#108 webhook: the text is the subject even when no mail is set up; nothing is sent without a URL', async () => {
    const t = make();
    await t.run({ webhookUrl: HOOK, cfg: { ...CFG, user: '' }, form: formEn() });
    assert.strictEqual(t.mails.length, 0);
    assert.strictEqual(JSON.parse(t.hooks[0].init.body).text, 'New submission on example.test (contacts)');
    const none = make();
    for (const url of ['', undefined, null]) await none.run({ webhookUrl: url });
    assert.strictEqual(none.hooks.length, 0);
});

test('#108 webhook: a non-2xx answer and a thrown error are logged and not retried, the mail is unaffected', async () => {
    for (const impl of [async () => ({ ok: false, status: 500 }), async () => ({ ok: false, status: 404 }), async () => { throw new Error('getaddrinfo ENOTFOUND hooks.example.test'); }]) {
        const t = make({ fetchImpl: impl });
        await t.run({ webhookUrl: HOOK });
        assert.strictEqual(t.hooks.length, 1, 'no retry');
        assert.strictEqual(t.mails.length, 1, 'the mail is sent');
        const line = t.logs.find(l => /\[Notify\]/.test(l) && /webhook failed/.test(l));
        assert.ok(line, t.logs.join('\n'));
        assert.ok(/contacts/.test(line));
        noLeak(t.logs, [NAME, MAIL, BODY, OWNER]);
    }
    const t500 = make({ fetchImpl: async () => ({ ok: false, status: 502 }) });
    await t500.run({ webhookUrl: HOOK });
    assert.ok(t500.logs.some(l => /webhook failed/.test(l) && /502/.test(l)), 'the status is logged');
    const ok = make({ fetchImpl: async () => ({ ok: true, status: 204 }) });
    await ok.run({ webhookUrl: HOOK });
    assert.ok(!ok.logs.some(l => /webhook failed/.test(l)), 'a 2xx answer is fine');
});

test('#108 webhook: no answer within 5 seconds is a failure (the signal aborts)', async () => {
    const t = make({
        fetchImpl: (url, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')));
        })
    });
    const started = Date.now();
    await t.run({ webhookUrl: HOOK });
    const took = Date.now() - started;
    assert.ok(took >= 4500 && took < 9000, `waited ${took} ms`);
    assert.ok(t.logs.some(l => /\[Notify\]/.test(l) && /webhook failed/.test(l)), t.logs.join('\n'));
    assert.strictEqual(t.mails.length, 1, 'the mail does not wait for the webhook');
});

// ---------------------------------------------------------------------------------------------
// Test mail
// ---------------------------------------------------------------------------------------------

test('#108 sendTestMail: fixed subject and text to notifyTo, else to the user name', async () => {
    let t = make();
    let r = await t.n.sendTestMail(CFG);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(t.mails.length, 1);
    assert.strictEqual(t.mails[0].subject, 'Bracify test mail');
    assert.strictEqual(lines(t.mails[0].text), 'This is a test mail from Bracify. Mail notifications are set up.');
    assert.strictEqual(toOf(t.mails[0]), OWNER);
    assert.strictEqual(String(t.mails[0].from), SENDER);
    t = make();
    r = await t.n.sendTestMail({ ...CFG, notifyTo: '', mailFrom: 'noreply@example.test' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(toOf(t.mails[0]), SENDER, 'notifyTo empty -> user name');
    assert.strictEqual(String(t.mails[0].from), 'noreply@example.test');
});

test('#108 sendTestMail: not ready names the missing item; a transport error is returned, not thrown', async () => {
    const cases = [
        [{ ...CFG, user: '' }, /user/i],
        [{ ...CFG, pass: '' }, /password/i],
        [{ ...CFG, host: '' }, /server|host/i],
        [{ ...CFG, port: undefined }, /port/i],
        [{ ...CFG, security: '' }, /encryption|security/i]
    ];
    for (const [cfg, re] of cases) {
        const t = make();
        const r = await t.n.sendTestMail(cfg);
        assert.strictEqual(r.ok, false);
        assert.ok(typeof r.error === 'string' && re.test(r.error), `${re}: ${r.error}`);
        assert.strictEqual(t.mails.length, 0);
    }
    const failing = make({ transport: async () => { throw new Error('535 5.7.8 Authentication failed'); } });
    const r = await failing.n.sendTestMail(CFG);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /535 5\.7\.8 Authentication failed/);
    assert.ok(!r.error.includes(CFG.pass));
    noLeak(failing.logs, [CFG.pass]);
});

test('#108 separate budgets: after 50 auto-replies the 51st is skipped while its notification is still sent', async () => {
    const now = Date.UTC(2026, 11, 11, 0, 0, 0);
    const t = make({ now: () => now });
    const f = formJa({ autoreply: true });
    const job = (i) => t.run({ form: f, autoreplyForm: f, record: rec({ id: 'r' + i, email: `v${i}@visitor.example` }) });
    const replies = () => t.mails.filter(m => toOf(m) !== OWNER).length;
    const owner = () => t.mails.filter(m => toOf(m) === OWNER).length;
    for (let i = 0; i < 50; i++) await job(i);
    assert.strictEqual(replies(), 50);
    await job(50);
    assert.strictEqual(replies(), 50, 'the 51st auto-reply is skipped');
    assert.strictEqual(owner(), 51, 'its notification is sent');
    assert.ok(t.logs.some(l => /skipped: hourly limit of auto-replies/.test(l)));
});

test('#108 separate budgets: notifications stop after 100 an hour while an auto-reply within its own 50 is still sent; both reopen an hour later', async () => {
    let now = Date.UTC(2026, 11, 11, 0, 0, 0);
    const t = make({ now: () => now });
    const f = formJa({ autoreply: true });
    const replies = () => t.mails.filter(m => toOf(m) !== OWNER).length;
    const owner = () => t.mails.filter(m => toOf(m) === OWNER).length;
    for (let i = 0; i < 100; i++) await t.run({ record: rec({ id: 'n' + i }) });
    assert.strictEqual(owner(), 100);
    await t.run({ form: f, autoreplyForm: f, record: rec({ id: 'x', email: 'x@visitor.example' }) });
    assert.strictEqual(owner(), 100, 'the 101st notification is skipped');
    assert.strictEqual(replies(), 1, 'the auto-reply still goes out');
    assert.ok((await t.n.sendTestMail(CFG)).ok === false, 'test mails share the notification budget');
    now += 61 * 60 * 1000;
    await t.run({ form: f, autoreplyForm: f, record: rec({ id: 'y', email: 'y@visitor.example' }) });
    assert.strictEqual(owner(), 101, 'the notification budget reopened');
    assert.strictEqual(replies(), 2, 'and the auto-reply budget too');
    assert.strictEqual((await t.n.sendTestMail(CFG)).ok, true);
});

// ---------------------------------------------------------------------------------------------
// Plain-English failure reasons (test mail and the [Notify] log)
// ---------------------------------------------------------------------------------------------

const withCode = (message, code, extra = {}) => Object.assign(new Error(message), { code }, extra);
const aggregate = (...errors) => Object.assign(new AggregateError(errors, ''), { code: undefined });
const REASONS = [
    ['ECONNECTION', withCode('Connection closed', 'ECONNECTION'), /^The mail server at smtp\.example\.test:465 did not accept the connection\. Check SMTP server and Port\./],
    ['ECONNREFUSED', withCode('connect ECONNREFUSED 127.0.0.1:465', 'ECONNREFUSED'), /^The mail server at smtp\.example\.test:465 did not accept the connection\. Check SMTP server and Port\. \(connect ECONNREFUSED 127\.0\.0\.1:465\)$/],
    ['AggregateError of refusals', aggregate(withCode('connect ECONNREFUSED ::1:465', 'ECONNREFUSED'), withCode('connect ECONNREFUSED 127.0.0.1:465', 'ECONNREFUSED')), /^The mail server at smtp\.example\.test:465 did not accept the connection\. Check SMTP server and Port\. \(connect ECONNREFUSED ::1:465\)$/],
    ['AggregateError without a message', aggregate(withCode('', 'ECONNREFUSED')), /^The mail server at smtp\.example\.test:465 did not accept the connection\. Check SMTP server and Port\. \(ECONNREFUSED\)$/],
    ['ETIMEDOUT', withCode('Greeting never received', 'ETIMEDOUT'), /^The mail server at smtp\.example\.test:465 did not answer in time\. Check SMTP server, Port and Encryption\./],
    ['socket timeout', withCode('Socket timeout', 'ETIMEDOUT'), /did not answer in time\./],
    ['EDNS', withCode('getaddrinfo ENOTFOUND smtp.example.test', 'EDNS'), /^The mail server name smtp\.example\.test was not found\. Check SMTP server\./],
    ['ENOTFOUND', withCode('getaddrinfo ENOTFOUND smtp.example.test', 'ENOTFOUND'), /^The mail server name smtp\.example\.test was not found\./],
    ['EAUTH', withCode('Invalid login: 535 5.7.8 Authentication failed', 'EAUTH', { response: '535 5.7.8 Authentication failed' }), /^The mail server refused the user name or password\. Gmail needs an app password, iCloud Mail an app-specific password\. \(535 5\.7\.8 Authentication failed\)$/],
    ['ETLS', withCode('Unknown protocol', 'ETLS'), /^A secure connection to the mail server could not be made\. Check Encryption and Port\./],
    ['ESOCKET with a certificate problem', withCode('self-signed certificate', 'ESOCKET'), /^A secure connection to the mail server could not be made\./],
    ['ESOCKET with a wrong TLS version', withCode('error:0A00010B:SSL routines::wrong version number', 'ESOCKET'), /^A secure connection to the mail server could not be made\./],
    ['anything else: the message as it is', withCode('550 mailbox unavailable', 'EENVELOPE'), /^550 mailbox unavailable$/]
];

test('#108 failure reasons: common mail failures get a plain sentence for the test mail and the log', async () => {
    for (const [label, err, re] of REASONS) {
        const t = make({ transport: async () => { throw err; } });
        const r = await t.n.sendTestMail(CFG);
        assert.strictEqual(r.ok, false, label);
        assert.match(r.error, re, label);
        assert.ok(r.error.length <= 300 && !/[\u0000-\u001f]/.test(r.error), label);
        assert.ok(!r.error.includes(CFG.pass) && !r.error.includes(OWNER) && !r.error.includes(SENDER), `${label}: masked`);
        const j = make({ transport: async () => { throw err; } });
        await j.run({});
        const line = j.logs.find(l => /mail failed: /.test(l));
        assert.ok(line && re.test(line.slice(line.indexOf('mail failed: ') + 13)), `${label}: the log uses the same wording: ${line}`);
    }
});

test('#108 failure reasons: a long detail is cut at 300 characters and an address in it is masked', async () => {
    const t = make({ transport: async () => { throw withCode(`rejected ${OWNER} ${'x'.repeat(600)}`, 'EAUTH'); } });
    const r = await t.n.sendTestMail(CFG);
    assert.ok(r.error.length <= 300);
    assert.ok(!r.error.includes(OWNER));
});

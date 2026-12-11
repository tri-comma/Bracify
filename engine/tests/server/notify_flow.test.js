import { test, after } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #108: what the Data API does with data-t-notify forms. Spec: docs/ja/notify.md, data-api.md, attributes.md.
// Integration tests against a real in-process EngineServer on a temp project. The mail transport and the webhook fetch
// are injected (EngineServer options `mailTransport` / `webhookFetch`): no network, no SMTP.
//
// Seams assumed (internal design, brief108.md):
//   - `received_at` (ISO string, server time) is stored on every create to an entity that has a data-t-notify form
//   - after the response, `server.notifier.notify(...)`; tests await `server.notifier.idle()`
//   - the form of a notification is the notify form on the page of the same-origin Referer, else the first notify form of the entity
//   - the auto-reply form is the chosen form when it has data-t-autoreply, else the first auto-reply form of the entity
//   - the host in the subject is req.hostname (here 127.0.0.1)

const require = createRequire(import.meta.url);
const db = require('../../server/db/index.cjs');
const auth = require('../../server/auth.cjs');
const H = require('../helpers/notify.cjs');
const { OWNER, SENDER, SMTP_PASSWORD, VISITOR, withNotifyServer, toOf, lines, deferred } = H;

const ENV = 'BRACIFY_WEBHOOK_URL';
const savedEnv = process.env[ENV];
delete process.env[ENV];
after(() => { if (savedEnv === undefined) delete process.env[ENV]; else process.env[ENV] = savedEnv; });

const NAME = 'NAME-MARKER-Hanako';
const BODY = 'BODY-MARKER-question';
const PW = 'PW-FORM-MARKER-zz9';
const HOOK = 'https://hooks.example.test/services/T000';
const JA_SUBJECT = /^127\.0\.0\.1 に新しい送信があります（contacts）$/;
const JA_REPLY_SUBJECT = 'お問い合わせを受け付けました';
const loc = (r) => r.headers.get('location') || '';
const redirected = (r, to = '/thanks.html') => { assert.ok(r.status >= 300 && r.status < 400, `status ${r.status}`); assert.strictEqual(loc(r), to); };
const ownerMails = (mails) => mails.filter(m => toOf(m) === OWNER);
const visitorMails = (mails) => mails.filter(m => toOf(m) === VISITOR);
const FIELDS = { name: NAME, email: VISITOR, body: BODY, 'meta.isbn': 'ISBN-777', pw: PW };
const LEAKS = [NAME, BODY, VISITOR, OWNER, SENDER, SMTP_PASSWORD, PW, 'ISBN-777'];
const noLeak = (logs) => { const blob = logs.join('\n'); for (const v of LEAKS) assert.ok(!blob.includes(v), `the log must not hold ${v}:\n${blob}`); };

test('#108 a public notify form: stored with the server time, then the owner is told and the sender gets an auto-reply', async (t) => {
    await withNotifyServer({}, async (c) => {
        assert.strictEqual(typeof c.server.notifier.idle, 'function', 'server.notifier is exposed');
        const token = await c.token();
        const before = Date.now();
        const r = await c.post('contacts', { ...FIELDS, received_at: '1999-01-01T00:00:00.000Z' }, { referer: '/contact.html', token });
        redirected(r);
        const after = Date.now();
        await c.idle();

        await t.test('received_at is the server time (a sent value is overwritten)', async () => {
            const rows = await c.records('contacts');
            assert.strictEqual(rows.length, 1);
            const at = rows[0].received_at;
            assert.strictEqual(typeof at, 'string');
            assert.strictEqual(new Date(at).toISOString(), at, 'ISO 8601');
            assert.ok(Date.parse(at) >= before - 1000 && Date.parse(at) <= after + 1000, at);
            assert.notStrictEqual(at, '1999-01-01T00:00:00.000Z');
        });

        await t.test('the notification goes to Notify to with the label: value body of the form page (ja)', async () => {
            const owner = ownerMails(c.mails);
            assert.strictEqual(owner.length, 1);
            const m = owner[0];
            assert.match(m.subject, JA_SUBJECT);
            assert.strictEqual(String(m.from), SENDER);
            assert.strictEqual(String(m.replyTo), VISITOR, 'Reply-To is the first email field');
            const text = lines(m.text);
            const head = text.split('\n')[0];
            assert.strictEqual(head, '127.0.0.1 の contacts に新しい送信がありました。');
            const [row] = await c.records('contacts');
            assert.ok(text.includes(`\nお名前: ${NAME}\n`), text);
            assert.ok(text.includes(`\nメールアドレス: ${VISITOR}\n`), text);
            assert.ok(text.includes(`\nお問い合わせ内容: ${BODY}\n`), text);
            assert.ok(text.includes('\nISBN: ISBN-777\n'), 'a dotted name uses the label');
            assert.ok(text.endsWith(`\n\n受け付けた時刻: ${row.received_at}`), text);
            assert.ok(!text.includes(PW), 'a password field is never in the mail');
            assert.ok(!/data-t-|received_at|^id: /m.test(text), 'nothing Bracify added');
            assert.ok(text.indexOf('お名前') < text.indexOf('メールアドレス') && text.indexOf('メールアドレス') < text.indexOf('お問い合わせ内容'), 'form order');
        });

        await t.test('the auto-reply goes to the email field, with the default text and none of the values', async () => {
            const reply = visitorMails(c.mails);
            assert.strictEqual(reply.length, 1);
            assert.strictEqual(reply[0].subject, JA_REPLY_SUBJECT);
            assert.ok(reply[0].text.includes('このメールは自動で送っています。'));
            for (const v of [NAME, BODY, 'ISBN-777', PW]) assert.ok(!reply[0].text.includes(v) && !reply[0].subject.includes(v));
            assert.strictEqual(c.mails.length, 2);
        });

        await t.test('the server log holds [Notify] outcomes and no value, address or password', () => {
            assert.ok(c.logs.some(l => /\[Notify\]/.test(l) && /contacts/.test(l)), c.logs.join('\n'));
            noLeak(c.logs);
        });
    });
});

test('#108 the mail is sent after the record is saved, and the response does not wait for it', async () => {
    const gate = deferred();
    const seen = [];
    await withNotifyServer({
        transport: async (m, ctx) => { seen.push((await db.find('bookings', {})).length); await gate.promise; }
    }, async (c) => {
        const slow = c.post('bookings', { who: 'Alice' });
        const winner = await Promise.race([slow.then(() => 'response'), new Promise(r => setTimeout(() => r('timeout'), 4000))]);
        assert.strictEqual(winner, 'response', 'the response must not wait for the mail transport');
        redirected(await slow);
        gate.resolve();
        await c.idle();
        assert.ok(seen.length >= 1, 'the transport was called');
        assert.ok(seen.every(n => n === 1), `the record already existed when the mail was sent: ${JSON.stringify(seen)}`);
    });
});

test('#108 the form of the Referer page chooses the language and labels; the auto-reply form is the first one of the entity', async (t) => {
    await withNotifyServer({}, async (c) => {
        const token = await c.token('/contact-en.html');
        redirected(await c.post('contacts', FIELDS, { referer: '/contact-en.html', token }));
        await c.idle();
        const owner = ownerMails(c.mails);
        assert.strictEqual(owner.length, 1);
        assert.strictEqual(owner[0].subject, 'New submission on 127.0.0.1 (contacts)');
        const text = lines(owner[0].text);
        assert.strictEqual(text.split('\n')[0], 'A new submission arrived for contacts on 127.0.0.1.');
        assert.ok(text.includes(`\nName: ${NAME}\n`), text);
        assert.ok(text.includes(`\nEmail: ${VISITOR}\n`), text);
        assert.ok(text.includes(`\nMessage: ${BODY}\n`), text);
        assert.ok(/\n\nReceived at: \d{4}-\d\d-\d\dT/.test(text), text);
        // the password field is declared by another form of the entity: still never in the mail
        assert.ok(!text.includes(PW), 'a password field of any form of the entity is left out');
        // this page's form has no data-t-autoreply, the other form of the entity does: its auto-reply is sent
        assert.strictEqual(visitorMails(c.mails).length, 1, 'the auto-reply form of the entity is used');
        assert.strictEqual(visitorMails(c.mails)[0].subject, JA_REPLY_SUBJECT);
    });

    await t.test('orders: notify on page a (en), auto-reply only on page b (ja)', async () => {
        await withNotifyServer({}, async (c) => {
            redirected(await c.post('orders', { item: 'Tea', mail: VISITOR }, { referer: '/orders-a.html' }));
            await c.idle();
            const owner = ownerMails(c.mails);
            assert.strictEqual(owner.length, 1);
            assert.strictEqual(owner[0].subject, 'New submission on 127.0.0.1 (orders)');
            assert.strictEqual(String(owner[0].replyTo), VISITOR, 'the email field of the chosen form');
            const reply = visitorMails(c.mails);
            assert.strictEqual(reply.length, 1);
            assert.strictEqual(reply[0].subject, JA_REPLY_SUBJECT, 'the default text follows the auto-reply form page');
            assert.ok(!reply[0].text.includes('Tea'));

            c.mails.length = 0;
            redirected(await c.post('orders', { item: 'Coffee', mail: 'second@visitor.example' }, { referer: '/orders-b.html' }));
            await c.idle();
            const owner2 = ownerMails(c.mails);
            assert.match(owner2[0].subject, /^127\.0\.0\.1 に新しい送信があります（orders）$/);
            assert.strictEqual(c.mails.filter(m => toOf(m) === 'second@visitor.example').length, 1);
        });
    });
});

test('#108 data-t-notify works per entity: a form without it, a JSON client and a send without Referer all notify', async (t) => {
    await withNotifyServer({}, async (c) => {
        await t.test('a form of the same entity without the attribute', async () => {
            redirected(await c.post('bookings', { who: 'Via-plain-form' }, { referer: '/book-b.html' }));
            await c.idle();
            assert.strictEqual(ownerMails(c.mails).length, 1);
            assert.ok(ownerMails(c.mails)[0].text.includes('Via-plain-form'));
            const [row] = await c.records('bookings', { who: 'Via-plain-form' });
            assert.ok(row.received_at, 'received_at is stored for every create to the entity');
        });
        await t.test('a JSON client without Referer', async () => {
            c.mails.length = 0;
            const r = await c.sendJson('bookings', { who: 'Via-json' });
            assert.ok(r.status >= 200 && r.status < 400, String(r.status));
            await c.idle();
            assert.strictEqual(ownerMails(c.mails).length, 1);
            assert.strictEqual(ownerMails(c.mails)[0].subject, 'New submission on 127.0.0.1 (bookings)');
            const [row] = await c.records('bookings', { who: 'Via-json' });
            assert.match(row.received_at, /^\d{4}-\d\d-\d\dT.*Z$/);
        });
    });
});

test('#108 refused sends, updates, deletes and entities without a notify form send nothing and store no received_at', async (t) => {
    await withNotifyServer({ webhookUrl: HOOK }, async (c) => {
        const quiet = async (label) => {
            await c.idle();
            assert.strictEqual(c.mails.length, 0, `${label}: no mail`);
            assert.strictEqual(c.hooks.length, 0, `${label}: no webhook`);
        };

        await t.test('a validation error', async () => {
            const token = await c.token();
            const r = await c.post('contacts', { email: VISITOR }, { referer: '/contact.html', token });
            assert.strictEqual(r.status, 303);
            assert.ok(/[?&]error=/.test(loc(r)), loc(r));
            assert.strictEqual((await c.records('contacts')).length, 0);
            await quiet('validation');
        });

        await t.test('a missing or broken time token (spam protection)', async () => {
            for (const token of [undefined, 'v1.1.AAAA']) {
                const r = await c.post('contacts', FIELDS, { referer: '/contact.html', token });
                assert.strictEqual(r.status, 303);
                assert.ok(/[?&]error=/.test(loc(r)), loc(r));
            }
            assert.strictEqual((await c.records('contacts')).length, 0);
            await quiet('token');
        });

        await t.test('the honeypot (a fake success)', async () => {
            const token = await c.token();
            const r = await c.post('contacts', { ...FIELDS, 'data-t-hp': 'i am a bot' }, { referer: '/contact.html', token });
            redirected(r);
            assert.strictEqual((await c.records('contacts')).length, 0, 'nothing saved');
            await quiet('honeypot');
        });

        await t.test('an entity without a notify form (and an auto-reply form alone does nothing)', async () => {
            redirected(await c.post('notes', { text: 'plain note', received_at: 'sent' }, { referer: '/plain.html' }));
            redirected(await c.post('ar_only', { email: VISITOR, note: 'x' }, { referer: '/autoonly.html' }));
            for (const entity of ['notes', 'ar_only']) {
                const rows = await c.records(entity);
                assert.strictEqual(rows.length, 1, entity);
                if (entity === 'notes') assert.strictEqual(rows[0].received_at, 'sent', 'the sent value is kept as any other field');
                else assert.ok(!('received_at' in rows[0]), `${entity}: no received_at`);
            }
            await quiet('no notify form');
        });

        await t.test('PUT and DELETE of a record of a notify entity', async () => {
            redirected(await c.post('bookings', { who: 'Original' }));
            await c.idle();
            const [row] = await c.records('bookings');
            c.mails.length = 0; c.hooks.length = 0;
            const put = await c.post('bookings', { id: row.id, who: 'Changed' }, { qs: '?_method=PUT' });
            redirected(put);
            const putJson = await c.sendJson('bookings', { id: row.id, who: 'Changed again' }, { method: 'PUT' });
            assert.ok(putJson.status >= 200 && putJson.status < 400, String(putJson.status));
            const after = (await c.records('bookings'))[0];
            assert.strictEqual(after.received_at, row.received_at, 'received_at is only set by a create');
            await quiet('PUT');
            redirected(await c.post('bookings', {}, { qs: `?id=${encodeURIComponent(row.id)}&_method=DELETE` }));
            assert.strictEqual((await c.records('bookings')).length, 0);
            await quiet('DELETE');
        });
    });
});

test('#108 mail that is not set up: nothing is mailed, the record is saved and the webhook is still sent', async (t) => {
    await t.test('no mail account at all', async () => {
        await withNotifyServer({ mail: false, webhookUrl: HOOK }, async (c) => {
            redirected(await c.post('bookings', { who: 'No-mail' }));
            await c.idle();
            assert.strictEqual(c.mails.length, 0);
            assert.strictEqual(c.hooks.length, 1);
            assert.strictEqual((await c.records('bookings')).length, 1);
            assert.strictEqual(c.hooks[0].url, HOOK);
            assert.strictEqual(c.hooks[0].body.entity, 'bookings');
        });
    });
    await t.test('a user name without a saved password', async () => {
        await withNotifyServer({ secrets: null, webhookUrl: HOOK }, async (c) => {
            redirected(await c.post('bookings', { who: 'No-password' }));
            await c.idle();
            assert.strictEqual(c.mails.length, 0);
            assert.strictEqual(c.hooks.length, 1);
        });
    });
    await t.test('Other without a server', async () => {
        await withNotifyServer({ settings: { smtpHost: undefined } }, async (c) => {
            redirected(await c.post('bookings', { who: 'No-host' }));
            await c.idle();
            assert.strictEqual(c.mails.length, 0);
        });
    });
    await t.test('a preset needs only the user name and the password', async () => {
        await withNotifyServer({ settings: { mailService: 'gmail', smtpHost: undefined, smtpPort: undefined, smtpSecurity: undefined } }, async (c) => {
            redirected(await c.post('bookings', { who: 'Gmail-preset' }));
            await c.idle();
            assert.strictEqual(ownerMails(c.mails).length, 1);
        });
    });
});

test('#108 a failing mail transport: the record is still saved, the failure is logged as [Notify] without values', async () => {
    await withNotifyServer({
        webhookUrl: HOOK,
        transport: async () => { throw new Error('535 5.7.8 Authentication failed'); }
    }, async (c) => {
        const token = await c.token();
        const r = await c.post('contacts', FIELDS, { referer: '/contact.html', token });
        redirected(r);
        await c.idle();
        assert.strictEqual((await c.records('contacts')).length, 1, 'saved');
        assert.ok(c.logs.some(l => /\[Notify\]/.test(l) && /mail failed: /.test(l) && /Authentication failed/.test(l)), c.logs.join('\n'));
        assert.strictEqual(c.hooks.length, 1, 'the webhook does not depend on the mail');
        noLeak(c.logs);
    });
});

test('#108 a failing webhook is logged and never retried; the mail is unaffected', async () => {
    await withNotifyServer({ webhookUrl: HOOK, webhookFetch: async () => ({ ok: false, status: 503 }) }, async (c) => {
        redirected(await c.post('contacts', FIELDS, { referer: '/contact.html', token: await c.token() }));
        await c.idle();
        assert.strictEqual(c.hooks.length, 1);
        assert.strictEqual(ownerMails(c.mails).length, 1);
        assert.ok(c.logs.some(l => /\[Notify\]/.test(l) && /webhook failed/.test(l) && /503/.test(l)), c.logs.join('\n'));
        noLeak(c.logs);
    });
    await withNotifyServer({ webhookUrl: HOOK, webhookFetch: async () => { throw new Error('connect ECONNREFUSED'); } }, async (c) => {
        redirected(await c.post('bookings', { who: 'Hook-down' }));
        await c.idle();
        assert.strictEqual((await c.records('bookings')).length, 1);
        assert.ok(c.logs.some(l => /webhook failed/.test(l)), c.logs.join('\n'));
    });
});

test('#108 webhook: the payload, and the environment variable wins over the settings file', async (t) => {
    await t.test('payload', async () => {
        await withNotifyServer({ webhookUrl: HOOK }, async (c) => {
            redirected(await c.post('contacts', FIELDS, { referer: '/contact.html', token: await c.token() }));
            await c.idle();
            assert.strictEqual(c.hooks.length, 1);
            const h = c.hooks[0];
            assert.strictEqual(h.url, HOOK);
            assert.strictEqual(h.init.method, 'POST');
            assert.ok(Object.entries(h.init.headers || {}).some(([k, v]) => k.toLowerCase() === 'content-type' && /^application\/json/.test(v)));
            const [row] = await c.records('contacts');
            assert.strictEqual(h.body.entity, 'contacts');
            assert.strictEqual(h.body.receivedAt, row.received_at);
            assert.strictEqual(h.body.text, ownerMails(c.mails)[0].subject);
            assert.strictEqual(h.body.record.name, NAME);
            assert.strictEqual(h.body.record.id, row.id);
            assert.strictEqual(h.body.record.received_at, row.received_at);
            assert.ok(!('pw' in h.body.record), 'the password field is left out');
            assert.ok(!JSON.stringify(h.body).includes(PW));
        });
    });
    await t.test('BRACIFY_WEBHOOK_URL beats webhookUrl in the file', async () => {
        process.env[ENV] = 'https://env.example.test/hook';
        try {
            await withNotifyServer({ webhookUrl: 'https://file.example.test/hook' }, async (c) => {
                redirected(await c.post('bookings', { who: 'Env' }));
                await c.idle();
                assert.deepStrictEqual(c.hooks.map(h => h.url), ['https://env.example.test/hook']);
            });
        } finally { delete process.env[ENV]; }
        await withNotifyServer({ webhookUrl: 'https://file.example.test/hook' }, async (c) => {
            redirected(await c.post('bookings', { who: 'File' }));
            await c.idle();
            assert.deepStrictEqual(c.hooks.map(h => h.url), ['https://file.example.test/hook']);
        });
    });
    await t.test('an invalid environment value is ignored (the file value is used)', async () => {
        process.env[ENV] = 'ftp://not-allowed.example.test/x';
        try {
            await withNotifyServer({ webhookUrl: 'https://file.example.test/hook' }, async (c) => {
                redirected(await c.post('bookings', { who: 'Bad-env' }));
                await c.idle();
                assert.deepStrictEqual(c.hooks.map(h => h.url), ['https://file.example.test/hook']);
            });
        } finally { delete process.env[ENV]; }
    });
    await t.test('no URL: no webhook', async () => {
        await withNotifyServer({}, async (c) => {
            redirected(await c.post('bookings', { who: 'No-hook' }));
            await c.idle();
            assert.strictEqual(c.hooks.length, 0);
        });
    });
});

test('#108 production mode: a public notify form notifies too; the log still holds no values', async () => {
    await withNotifyServer({ dev: false, adminHash: auth.hashPassword('correct horse battery') }, async (c) => {
        const token = await c.token();
        redirected(await c.post('contacts', FIELDS, { referer: '/contact.html', token }));
        await c.idle();
        assert.strictEqual(ownerMails(c.mails).length, 1);
        assert.strictEqual(visitorMails(c.mails).length, 1);
        assert.ok((await c.records('contacts'))[0].received_at);
        noLeak(c.logs);
    });
});

test('#108 the project files never carry the mail password into a response', async () => {
    await withNotifyServer({}, async (c) => {
        for (const p of ['/_sys/secrets.json', '/_sys/settings.json', '/_sys/.gitignore']) {
            const r = await c.raw(c.base + p);
            const body = await r.text();
            assert.ok(!body.includes(SMTP_PASSWORD), p);
            assert.strictEqual(r.status, 403, `${p} is not readable from outside`);
        }
    });
});

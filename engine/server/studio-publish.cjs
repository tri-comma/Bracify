const crypto = require('crypto');
const db = require('./db/index.cjs');
const UserError = require('./user-error.cjs');
const settings = require('./settings.cjs');

// Studio side of publishing a project to the user's own server over SSH (Issue #105, part 2).
// Registered by studio-data.cjs, so it exists only on the system server (manageProjects).
//
// - POST /_sys/studio/publish?project=<id>        starts a background job (one per project) and goes to publish.html
// - POST /_sys/studio/publish/forget?project=<id> forgets the recorded server key (after a rebuilt server)
// - data source _sys/studio/publish.json?project=<id>  the target and the last job; never a secret
// The target (host, port, user, domain, fingerprint, app port, url, time) lives in Studio's own `projects` record;
// the password and a pasted private key are used for the connection only and are never stored or logged.

const MAX_LOG_LINES = 500;
const JOB_DEADLINE_MS = 45 * 60 * 1000;

// The refused-sends summary of the last publish for publish.html: sums for the screen, or null when there is nothing to show
const sumReasons = (o) => (o && typeof o === 'object' ? Object.entries(o).reduce((a, [k, v]) => a + (k !== 'date' && typeof v === 'number' && Number.isFinite(v) ? v : 0), 0) : 0);
const summarizeProtection = (p) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const near = p.nearCap && typeof p.nearCap === 'object' && !Array.isArray(p.nearCap)
        ? Object.entries(p.nearCap).filter(([, v]) => v && Number.isFinite(v.count) && Number.isFinite(v.cap)).map(([entity, v]) => ({ entity, count: v.count, cap: v.cap }))
        : [];
    const total = sumReasons(p.total), today = sumReasons(p.today);
    if (!total && !today && !near.length) return null;
    return { ...p, totalSum: total, todaySum: today, nearCapList: near, hasNearCap: near.length > 0 };
};

const str = (v) => (typeof v === 'string' ? v : '');
const pageUrl = (id, extra = '') => `/publish.html?project=${encodeURIComponent(id)}${extra}`;

class StudioPublish {
    constructor(studioData) {
        this.studioData = studioData;
        this.server = studioData.server;
        this.logger = studioData.logger;
        this.jobs = new Map(); // project id -> { id, status, log, url }
        this.queues = new Map(); // host:port -> number of jobs running or waiting for that server
        this.tails = new Map(); // host:port -> promise of the last queued job
        this.deadlineMs = JOB_DEADLINE_MS;
    }

    async findRecord(id) {
        if (!id || typeof id !== 'string') throw new UserError('Project id is required');
        const record = ((await db.find('projects', { id })) || [])[0];
        if (!record) throw new UserError(`Project not found: ${id}`);
        return record;
    }

    // The SSR data source
    async describe(id) {
        const rec = await this.findRecord(id);
        const job = this.jobs.get(rec.id);
        const fp = str(rec.publish_fingerprint);
        let keyPath = '';
        try { keyPath = require('./publish/studio-key.cjs').keyPaths().privatePath; } catch { /* ignore */ }
        return {
            target: {
                host: str(rec.publish_host),
                port: rec.publish_port || 22,
                user: str(rec.publish_user),
                domain: str(rec.publish_domain),
                url: str(rec.publish_url),
                at: str(rec.publish_at),
                hasFingerprint: !!fp,
                fingerprint: fp
            },
            job: job ? {
                id: job.id,
                status: job.status,
                running: job.status === 'running',
                done: job.status === 'done',
                failed: job.status === 'failed',
                log: job.log.map(line => ({ line })),
                url: job.url
            } : null,
            keyPath,
            protection: summarizeProtection(rec.publish_protection)
        };
    }

    // Partial update of Studio's own record
    async saveTarget(id, fields) {
        const rec = await this.findRecord(id);
        await db.save('projects', id, { ...rec, ...fields, id });
    }

    // Before the files are collected (#122): a site without a time zone would run in that of its server
    prepareTimeZone(projectPath, log) {
        const saved = settings.ensureTimeZone(projectPath);
        if (saved) log(`Time zone: ${saved} (from this computer). You can change it in Settings.`);
        const invalid = settings.invalidTimeZone(projectPath);
        if (invalid) log(`The time zone "${invalid}" in Settings is not valid. The site will use the time zone of the server. Choose one in Settings.`);
    }

    // sameServer: the stored fingerprint / port belong to this host, port and user
    start(projectId, projectPath, target, auth, sameServer = true) {
        const job = { id: crypto.randomBytes(4).toString('hex'), status: 'running', log: [], url: '' };
        this.jobs.set(projectId, job);
        const log = (line) => {
            if (job.status !== 'running') return;
            job.log.push(String(line));
            if (job.log.length > MAX_LOG_LINES) job.log.splice(0, job.log.length - MAX_LOG_LINES);
        };
        const impl = this.studioData.publishImpl || ((opts) => require('./publish/publisher.cjs').publish({
            ...opts,
            transport: require('./publish/ssh.cjs'),
            keyStore: require('./publish/studio-key.cjs'),
            enginePath: require('path').resolve(__dirname, '..')
        }));
        const targetFields = { publish_host: target.host, publish_port: target.port, publish_user: target.user, publish_domain: target.domain };
        // A different server: nothing recorded for the previous one applies any more
        const resets = sameServer ? {} : { publish_fingerprint: '', publish_app_port: '', publish_url: '', publish_at: '' };

        const run = async () => {
            const controller = new AbortController();
            let timer;
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    const e = new UserError('Publishing took longer than 45 minutes and was stopped. Check the server and try again.');
                    reject(e);
                }, this.deadlineMs);
            });
            try {
                const work = Promise.resolve().then(() => this.prepareTimeZone(projectPath, log)).then(() => impl({ target, auth, projectPath, projectId, log, signal: controller.signal }));
                work.catch(() => { }); // a late failure after the deadline is ignored
                const result = await Promise.race([work, deadline]);
                job.url = String((result && result.url) || '');
                await this.saveTarget(projectId, {
                    ...targetFields,
                    publish_fingerprint: str(result && result.fingerprint),
                    publish_app_port: result && result.appPort,
                    publish_url: job.url,
                    publish_at: new Date().toISOString(),
                    // Refused sends the server recorded (#124); a server with none clears the old summary
                    publish_protection: result && result.protection && typeof result.protection === 'object' ? result.protection : {}
                });
                job.status = 'done';
            } catch (e) {
                this.logger(`[Studio] publish error: ${e && e.message}`);
                log(e && e.userSafe ? e.message : 'Publishing stopped because of an unexpected error. See the Studio log.');
                // A server that was logged in to keeps its key recorded, so the next publish needs no password
                try {
                    if (e && e.userSafe && e.fingerprint) await this.saveTarget(projectId, { ...targetFields, ...resets, publish_fingerprint: String(e.fingerprint) });
                } catch { /* ignore */ }
                job.status = 'failed';
            } finally {
                clearTimeout(timer);
            }
        };

        // One publish per server at a time: later jobs for the same host:port wait for the earlier ones
        // The key is host:port as typed: an IP address and a host name of the same server are not serialized together.
        const key = `${target.host}:${target.port}`;
        const waiting = this.queues.get(key) || 0;
        this.queues.set(key, waiting + 1);
        if (waiting > 0) job.log.push('Waiting for another publish to the same server to finish');
        const prev = this.tails.get(key) || Promise.resolve();
        const mine = prev.then(run, run).finally(() => {
            const n = (this.queues.get(key) || 1) - 1;
            if (n <= 0) { this.queues.delete(key); this.tails.delete(key); } else this.queues.set(key, n);
        });
        this.tails.set(key, mine);
        return job;
    }

    register(app) {
        const redirectError = (req, res, id, e) => {
            this.logger(`[Studio] publish error: ${e.message}`);
            const message = e.userSafe ? e.message : 'Internal Server Error';
            this.server.redirectBack(req, res, message, () => res.redirect(303, pageUrl(id || '', '&error=' + encodeURIComponent(message.slice(0, 300)))));
        };

        app.post('/_sys/studio/publish', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            try {
                const projectPath = await this.studioData.resolveProjectPath(id);
                const rec = await this.findRecord(id);
                const running = this.jobs.get(id);
                if (running && running.status === 'running') return res.redirect(303, pageUrl(id, `&job=${running.id}`));

                const body = req.body || {};
                const publisher = require('./publish/publisher.cjs');
                const target = publisher.validateInput({ host: str(body.host).trim(), port: str(body.port).trim(), user: str(body.user).trim(), domain: str(body.domain).trim(), projectId: id });
                delete target.projectId;

                // What is stored only applies to the same server
                const sameServer = rec.publish_host === target.host && String(rec.publish_port || 22) === String(target.port) && rec.publish_user === target.user;
                target.fingerprint = sameServer ? str(rec.publish_fingerprint) : '';
                target.appPort = sameServer && rec.publish_app_port ? rec.publish_app_port : '';

                const auth = { password: str(body.password), privateKey: str(body.privateKey), passphrase: str(body.passphrase) };
                if (auth.privateKey.trim()) auth.privateKey = auth.privateKey.replace(/\r\n?/g, '\n').trim() + '\n';
                else auth.privateKey = '';
                if (!target.fingerprint && !auth.password && !auth.privateKey) {
                    throw new UserError('Enter the password (or paste a private key) for this server. It is only needed for the first publish.');
                }

                const job = this.start(id, projectPath, target, auth, sameServer);
                res.redirect(303, pageUrl(id, `&job=${job.id}`));
            } catch (e) {
                redirectError(req, res, id, e);
            }
        });

        app.post('/_sys/studio/publish/forget', async (req, res) => {
            if (!this.server.checkOrigin(req, res)) return;
            const id = (req.query || {}).project;
            try {
                await this.saveTarget(id, { publish_fingerprint: '' });
                this.server.redirectBack(req, res, null);
            } catch (e) {
                redirectError(req, res, id, e);
            }
        });
    }
}

module.exports = StudioPublish;

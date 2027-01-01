const { spawn, execFile, execFileSync } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const UserError = require('./user-error.cjs');
const { t } = require('./studio-i18n/index.cjs');

const START_SCRIPT = path.join(__dirname, '..', 'start.cjs');
const DEFAULT_PORT = 3000;
const READY_TIMEOUT_MS = 30000;
const MAX_PORT = 65535;

/**
 * Manages project servers running as separate child processes
 * (`node engine/start.cjs <project-path> <port>`).
 * The DB layer is a per-process singleton, so one process per project is required.
 */
class ProcessManager {
    constructor(logger, options = {}) {
        this.logger = logger || (() => { });
        this.onUnexpectedExit = options.onUnexpectedExit || null;
        this.starting = new Map(); // id -> promise of the start() in flight
        this.closed = false; // stopAll() was called: a start still looking for a port must not make a process any more
        this.processes = new Map(); // id -> { id, pid, port, path, startedAt, child }
        this.reservedPorts = new Set(); // ports handed out but not yet listening
    }

    // Each address on its own: on macOS and Windows a port that another program uses on one address can still be taken on
    // another one, and the browser could then open that program
    async isPortFree(port) {
        for (const address of ['::', '0.0.0.0', '127.0.0.1', '::1']) {
            const error = await new Promise((resolve) => {
                const srv = net.createServer();
                srv.once('error', resolve);
                srv.once('listening', () => srv.close(() => resolve(null)));
                srv.listen(port, address);
            });
            // Other errors of an IPv6 address: this computer has no IPv6
            if (error && (!address.includes(':') || error.code === 'EADDRINUSE' || error.code === 'EACCES')) return false;
        }
        return true;
    }

    async findFreePort(preferred) {
        let port = parseInt(preferred, 10);
        if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) port = DEFAULT_PORT;
        for (; port <= MAX_PORT; port++) {
            if (this.reservedPorts.has(port)) continue;
            if (this.usedByManaged(port)) continue;
            // Reserve before probing so concurrent starts never pick the same port
            this.reservedPorts.add(port);
            if (await this.isPortFree(port)) return port;
            this.reservedPorts.delete(port);
        }
        throw new Error('No free port available');
    }

    usedByManaged(port) {
        for (const p of this.processes.values()) if (p.port === port) return true;
        return false;
    }

    /**
     * Start a project server. Resolves to { id, pid, port, path, startedAt }.
     * allowCode: the fingerprint of the code of the project that the user allowed (#109), or null: then none runs
     */
    async start(projectId, projectPath, port, { allowCode = null } = {}) {
        if (!projectId && projectId !== 0) throw new UserError(t('error.projectId'));
        projectId = String(projectId);
        // Synchronous guard: check + set before any await
        if (this.processes.has(projectId)) {
            throw new UserError(t('error.previewRunning', { port: this.processes.get(projectId).port }));
        }
        if (this.starting.has(projectId)) {
            throw new UserError(t('error.previewStarting'));
        }
        const job = this.doStart(projectId, projectPath, port, allowCode);
        this.starting.set(projectId, job);
        try {
            return await job;
        } finally {
            this.starting.delete(projectId);
        }
    }

    // Stop a project that may still be starting (between two attempts a starting one has no process to stop)
    async stopWhenStarted(id) {
        const job = this.starting.get(String(id));
        if (job) await job.catch(() => { });
        return this.stop(id);
    }

    async doStart(projectId, projectPath, port, allowCode) {
        if (!projectPath || typeof projectPath !== 'string') throw new UserError(t('error.projectPathRequired'));
        const resolved = path.resolve(projectPath);
        let stat;
        try { stat = fs.statSync(resolved); } catch (e) { stat = null; }
        if (!stat || !stat.isDirectory()) throw new UserError(t('error.projectDirectory'));

        // The probed port can be taken by another process before the child binds it:
        // retry with the next port when the child fails with EADDRINUSE.
        let candidate = port;
        for (let attempt = 0; ; attempt++) {
            const actualPort = await this.findFreePort(candidate); // reserves the port
            try {
                if (this.closed) throw new Error('The server is stopping');
                return await this.spawnChild(projectId, resolved, actualPort, allowCode);
            } catch (e) {
                if (attempt < 5 && e.code === 'EADDRINUSE') { candidate = actualPort + 1; continue; }
                throw e;
            } finally {
                this.reservedPorts.delete(actualPort);
            }
        }
    }

    spawnChild(id, projectPath, port, allowCode = null) {
        return new Promise((resolve, reject) => {
            // Runtime variables of a self-run server (#105) must not leak from Studio's own environment into its
            // preview servers (BRACIFY_DATA_DIR would make every project share one data.db)
            const env = { ...process.env };
            for (const k of ['PORT', 'BRACIFY_DATA_DIR', 'BRACIFY_HOST', 'BRACIFY_TRUST_PROXY']) delete env[k];
            // Inside the desktop app execPath is Electron: without this the child would open as another app
            if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
            // ipc: start.cjs ends when this channel closes, so a crash of Studio leaves no preview behind
            const child = spawn(process.execPath, [START_SCRIPT, projectPath, String(port), '--dev', '--studio-preview', ...(allowCode ? [`--allow-code=${allowCode}`] : [])], {
                env,
                stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
                windowsHide: true
            });
            const info = { id, pid: child.pid, port, path: projectPath, startedAt: new Date().toISOString(), child };
            let settled = false;
            let output = '';

            const finish = (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (err) {
                    this.processes.delete(id);
                    this.killTree(child);
                    reject(err);
                } else {
                    resolve({ id, pid: info.pid, port, path: projectPath, startedAt: info.startedAt });
                }
            };
            const timer = setTimeout(() => finish(new Error('Timed out waiting for project server to start')), READY_TIMEOUT_MS);

            const onData = (buf) => {
                const text = buf.toString();
                output += text;
                if (output.length > 8000) output = output.slice(-8000);
                if (this.logger) this.logger(`[Project:${id}] ${text.trimEnd()}`);
                if (output.includes('Server ready at')) finish();
            };
            child.stdout.on('data', onData);
            child.stderr.on('data', onData);

            child.on('error', (e) => finish(new Error(`Failed to spawn project server: ${e.message}`)));
            child.on('exit', (code) => {
                if (this.processes.get(id) && this.processes.get(id).child === child) {
                    this.processes.delete(id);
                    if (settled && this.onUnexpectedExit) {
                        try { this.onUnexpectedExit(id, code); } catch (e) { /* ignore */ }
                    }
                }
                const lines = output.trim().split('\n');
                const errLine = lines.find(l => /Error/.test(l)) || lines.pop() || '';
                const err = new Error(`Project server exited (code ${code}): ${errLine.trim()}`);
                if (/EADDRINUSE/.test(output)) err.code = 'EADDRINUSE';
                finish(err);
            });

            this.processes.set(id, info);
        });
    }

    killTree(child) {
        if (!child || child.pid === undefined || child.exitCode !== null) return;
        if (process.platform === 'win32') {
            execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { });
        } else {
            try { child.kill('SIGTERM'); } catch (e) { /* already gone */ }
        }
    }

    /**
     * Stop a project server. Resolves true if it was running, false otherwise.
     */
    stop(id) {
        id = String(id);
        const info = this.processes.get(id);
        if (!info) return Promise.resolve(false);
        return new Promise((resolve) => {
            const child = info.child;
            this.processes.delete(id);
            if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
            const fallback = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { } }, 5000);
            child.once('exit', () => { clearTimeout(fallback); resolve(true); });
            this.killTree(child);
        });
    }

    // Synchronous best-effort kill, for process 'exit' handlers
    killAllSync() {
        this.closed = true;
        for (const info of this.processes.values()) {
            const pid = info.child.pid;
            if (pid === undefined) continue;
            try {
                if (process.platform === 'win32') {
                    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
                } else {
                    process.kill(pid, 'SIGKILL');
                }
            } catch (e) { /* already gone */ }
        }
        this.processes.clear();
    }

    get(id) {
        const i = this.processes.get(String(id));
        return i ? { id: i.id, pid: i.pid, port: i.port, path: i.path, startedAt: i.startedAt } : null;
    }

    list() {
        return [...this.processes.values()].map(i => ({ id: i.id, pid: i.pid, port: i.port, path: i.path, startedAt: i.startedAt }));
    }

    async stopAll() {
        this.closed = true;
        await Promise.all([...this.processes.keys()].map(id => this.stop(id)));
    }
}

module.exports = ProcessManager;

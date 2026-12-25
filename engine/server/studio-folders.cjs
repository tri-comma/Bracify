const fs = require('fs');
const os = require('os');
const path = require('path');

// Comparing folders for the project list (Issue #129). Folders are compared by what they are on disk, not by their path:
// a trailing "/", a link, upper / lower case and a short Windows name all lead to the same folder.

const TIMEOUT_MS = 1000;
// All file work of Node, SQLite included, shares four threads, and a stat of a network drive that is gone holds one until the
// system gives up. (UV_THREADPOOL_SIZE has no effect when set inside Electron: the threads are there before main.js runs.)
const LIMIT = 3;
const SLOW_LIMIT = 2; // of these, for folders that may not answer: the ones on this computer must not wait behind them
const jobs = new Map(); // path -> { folder, slow, started, late, answer, done }
const waiting = [];
// On another disk than the home folder, perhaps on the network
const isAway = (folder) => path.parse(folder).root !== path.parse(os.homedir()).root || /^\/(Volumes|mnt|media|net|run\/media)\//.test(folder);
const slow = new Set(); // did not answer in time the last time
let active = 0, activeSlow = 0;

// { key } of a folder, or null: not there, not a folder, or no answer in time (waiting for a thread counts too).
// While a late answer is still awaited no second stat is made for that path.
function statFolder(folder) {
    let job = jobs.get(folder);
    if (job) return job.late ? Promise.resolve(null) : job.answer;
    job = { folder, slow: slow.has(folder) || isAway(folder), started: false, late: false };
    job.answer = new Promise((resolve) => {
        const timer = setTimeout(() => {
            if (job.started) { job.late = true; slow.add(folder); } else { waiting.splice(waiting.indexOf(job), 1); jobs.delete(folder); }
            resolve(null);
        }, TIMEOUT_MS);
        job.done = (stat) => { clearTimeout(timer); resolve(stat); };
    });
    jobs.set(folder, job);
    waiting.push(job);
    startWaiting();
    return job.answer;
}

function startWaiting() {
    for (let i = 0; i < waiting.length && active < LIMIT;) {
        if (waiting[i].slow && activeSlow >= SLOW_LIMIT) i++;
        else run(waiting.splice(i, 1)[0]);
    }
}

async function run(job) {
    job.started = true;
    active++;
    if (job.slow) activeSlow++;
    let stat = null;
    try {
        const st = await fs.promises.stat(job.folder, { bigint: true });
        if (st.isDirectory()) stat = { key: st.ino === 0n ? '' : `${st.dev}:${st.ino}` };
    } catch (e) { /* not there */ }
    active--;
    if (job.slow) activeSlow--;
    jobs.delete(job.folder);
    if (!job.late) slow.delete(job.folder);
    job.done(stat);
    startWaiting();
}

// a and b: { path, stat } (stat from statFolder)
const same = (a, b) => {
    if (a.stat && b.stat && a.stat.key && b.stat.key) return a.stat.key === b.stat.key;
    return !!a.path && !!b.path && path.resolve(a.path) === path.resolve(b.path);
};

const look = async (folder) => {
    const full = path.resolve(folder);
    return { path: full, stat: await statFolder(full) };
};

// The folder itself and every folder it is in, up to the root of the disk
async function lineage(folder) {
    let current = path.resolve(folder);
    try { current = await fs.promises.realpath(current); } catch (e) { /* not there: the path as it is */ }
    const out = [];
    for (;;) {
        out.push(await look(current));
        const up = path.dirname(current);
        if (up === current) return out;
        current = up;
    }
}

const isDisk = (folder) => {
    const full = path.resolve(folder);
    return path.parse(full).root === full || (process.platform === 'darwin' && path.dirname(full) === '/Volumes');
};

module.exports = { statFolder, same, look, lineage, isDisk };

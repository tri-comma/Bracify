const fs = require('fs');
const os = require('os');
const path = require('path');

// Comparing folders for the project list (Issue #129). Folders are compared by what they are on disk, not by their path:
// a trailing "/", a link, upper / lower case and a short Windows name all lead to the same folder.

const TIMEOUT_MS = 1000;
// All file work of Node, SQLite included, shares four threads, and a stat of a network drive that is gone holds one until the
// system gives up. (UV_THREADPOOL_SIZE has no effect when set inside Electron: the threads are there before main.js runs.)
const LIMIT = 3;
const DOUBTFUL_LIMIT = 2; // of these, for folders that may not answer
const jobs = new Map(); // path -> { folder, volume, late, started, answer, done }
const answered = new Map(); // path -> whether it answered in time the last time

// The disk or network share a folder is on, as far as its path tells
const volumeOf = (folder) => {
    const m = /^\/(?:Volumes\/[^/]+|mnt\/[^/]+|net\/[^/]+|(?:run\/)?media\/[^/]+\/[^/]+)/.exec(folder);
    return m ? m[0] : path.parse(folder).root.toLowerCase();
};

// { key } of a folder; null: not there, or not a folder; undefined: no answer in time (waiting for a thread counts too).
// While a late answer is still awaited no second stat is made for that path.
function statFolder(folder) {
    let job = jobs.get(folder);
    if (job) return job.late ? Promise.resolve(undefined) : job.answer;
    job = { folder, volume: volumeOf(folder), started: false, late: false };
    job.answer = new Promise((resolve) => {
        const timer = setTimeout(() => {
            if (job.started) { job.late = true; answered.set(folder, false); } else jobs.delete(folder);
            resolve(undefined);
        }, TIMEOUT_MS);
        job.done = (stat) => { clearTimeout(timer); resolve(stat); };
    });
    jobs.set(folder, job);
    queueMicrotask(startWaiting); // the folders of one list are asked for together: the best order needs all of them
    return job.answer;
}

// Folders that did not answer the last time come last, one at a time. A disk that is gone must not hold more than one thread,
// nor all such disks together the thread that the folders on the home folder's disk need.
function startWaiting() {
    const home = volumeOf(os.homedir());
    const failed = (job) => answered.get(job.folder) === false;
    const doubtful = (job) => failed(job) || (job.volume !== home && !answered.has(job.folder));
    const all = [...jobs.values()];
    const running = all.filter(j => j.started);
    for (const job of all.filter(j => !j.started).sort((a, b) => failed(a) - failed(b))) {
        if (running.length >= LIMIT) return;
        if (job.volume !== home && running.some(r => r.volume === job.volume)) continue;
        if (failed(job) && running.some(failed)) continue;
        if (doubtful(job) && running.filter(doubtful).length >= DOUBTFUL_LIMIT) continue;
        running.push(job);
        run(job);
    }
}

async function run(job) {
    job.started = true;
    let stat = null;
    try {
        const st = await fs.promises.stat(job.folder, { bigint: true });
        if (st.isDirectory()) stat = { key: st.ino === 0n ? '' : `${st.dev}:${st.ino}` };
    } catch (e) { /* not there */ }
    jobs.delete(job.folder);
    if (!job.late) answered.set(job.folder, true);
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

module.exports = { statFolder, volumeOf, same, look, lineage, isDisk };

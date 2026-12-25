const fs = require('fs');
const path = require('path');

// Comparing folders for the project list (Issue #129). Folders are compared by what they are on disk, not by their path:
// a trailing "/", a link, upper / lower case and a short Windows name all lead to the same folder.

const TIMEOUT_MS = 1000;
const running = new Map(); // path -> { late, promise }

// { key } of a folder, or null: not there, not a folder, or no answer in time (a network drive that is gone).
// While a late answer is still awaited no second stat is made for that path: a few of them would block all file work of Node.
async function statFolder(folder) {
    let job = running.get(folder);
    if (job && job.late) return null;
    if (!job) {
        const mine = { late: false };
        mine.promise = fs.promises.stat(folder, { bigint: true }).then(
            (st) => st.isDirectory() ? { key: st.ino === 0n ? '' : `${st.dev}:${st.ino}` } : null,
            () => null
        ).finally(() => running.delete(folder));
        running.set(folder, job = mine);
    }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { job.late = true; resolve(null); }, TIMEOUT_MS); });
    try { return await Promise.race([job.promise, late]); } finally { clearTimeout(timer); }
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

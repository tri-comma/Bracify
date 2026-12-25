const fs = require('fs');
const path = require('path');

// Never reported: dot folders / files and node_modules
const isSkipped = (rel) => rel.split(/[\\/]/).some(part => part.startsWith('.') || part.toLowerCase() === 'node_modules');

// Watches a folder with everything below it (#132). onChange(relPath) for each change; onChange(null) when the system does
// not say which file. onError(error) at most once; the server keeps running without the rest of the watch.
// Windows and macOS watch recursively themselves. Elsewhere each folder gets its own watch: on Linux, Node's recursive
// watch loses a file that was saved by renaming a temporary file over it (vim, Studio's data files, ...).
function watchTree(root, onChange, onError) {
    let closed = false, failed = false;
    const fail = (e) => {
        if (closed || failed) return;
        failed = true;
        onError(e);
    };
    const report = (rel) => { if (!closed && (rel === null || !isSkipped(rel))) onChange(rel); };

    if (process.platform === 'win32' || process.platform === 'darwin') {
        let watcher = null;
        try {
            watcher = fs.watch(root, { recursive: true }, (type, name) => report(name ? String(name) : null));
            watcher.on('error', fail);
        } catch (e) { fail(e); }
        return { close() { closed = true; if (watcher) watcher.close(); } };
    }

    const watchers = new Map(); // folder (relative, '' for the root) -> FSWatcher
    // Whether the folder was watched
    const drop = (rel) => {
        const watched = watchers.has(rel);
        for (const [dir, watcher] of watchers) {
            if (dir !== rel && !dir.startsWith(rel + path.sep)) continue;
            watcher.close();
            watchers.delete(dir);
        }
        return watched;
    };
    const isFolder = (rel) => {
        try { return fs.lstatSync(path.join(root, rel)).isDirectory(); } catch (e) { return false; } // links are not followed
    };
    // announce: a folder that appeared later; its files are reported, as they may be older than its watch
    const add = (rel, announce) => {
        if (closed || watchers.has(rel) || isSkipped(rel)) return;
        const abs = path.join(root, rel);
        try {
            const watcher = fs.watch(abs, (type, name) => {
                if (closed) return;
                if (!name) return report(null);
                const changed = path.join(rel, String(name));
                if (type === 'rename') {
                    if (drop(changed)) report(null); // the files of a folder that was moved away are not reported one by one
                    if (isFolder(changed)) add(changed, true);
                }
                report(changed);
            });
            watcher.on('error', fail);
            watchers.set(rel, watcher);
            for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
                const child = path.join(rel, entry.name);
                if (entry.isDirectory()) add(child, announce);
                else if (announce) report(child);
            }
        } catch (e) {
            if (rel === '' || e.code !== 'ENOENT') fail(e); // ENOENT: the folder is gone again
        }
    };
    add('', false);
    return {
        close() {
            closed = true;
            for (const watcher of watchers.values()) watcher.close();
            watchers.clear();
        }
    };
}

module.exports = { watchTree, isSkipped };

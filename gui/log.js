const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;

// The log of Studio and its previews: studio.log in the first of `folders` that can be written; the previous one is kept as
// studio.log.old. Studio works without a log too. -> { write(line), file } (file is null without one)
function openLog(folders, maxBytes = MAX_BYTES) {
    let fd = null, file = null, size = 0;
    const open = (target) => {
        // Another program may hold the earlier file (Windows): then the log goes on in the same file, emptied when it is full
        let kept = 0;
        try { fs.renameSync(target, target + '.old'); } catch (e) { if (e.code !== 'ENOENT') kept = fs.statSync(target).size; }
        const go = kept > 0 && kept < maxBytes / 2;
        fd = fs.openSync(target, go ? 'a' : 'w', 0o600);
        size = go ? kept : 0;
    };
    for (const folder of folders) {
        try {
            fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
            open(path.join(folder, 'studio.log'));
            file = path.join(folder, 'studio.log');
            break;
        } catch (e) { /* the next one */ }
    }
    return {
        get file() { return file; },
        write(line) {
            if (file === null) return;
            try {
                if (fd === null) open(file);
                const text = Buffer.from(`${new Date().toISOString()} ${line}\n`);
                if (size + text.length > maxBytes && size) { const full = fd; fd = null; fs.closeSync(full); open(file); }
                fs.writeSync(fd, text);
                size += text.length;
            } catch (e) { /* a full disk must not stop Studio */ }
        }
    };
}

module.exports = { openLog };

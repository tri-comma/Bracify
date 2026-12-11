'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// Studio's own SSH key pair (Issue #105, part 2): <home>/.bracify/studio/id_ed25519 (+ .pub).
// It is created on the first publish and used for every later one, so the password is only needed once.
// The home folder is the user's (os.homedir()); BRACIFY_STUDIO_HOME exists for tests only.

const COMMENT = 'bracify-studio';

const homeOf = (home) => home || process.env.BRACIFY_STUDIO_HOME || os.homedir();

const keyPaths = (opts = {}) => {
    const dir = path.join(homeOf(opts.home), '.bracify', 'studio');
    return { dir, privatePath: path.join(dir, 'id_ed25519'), publicPath: path.join(dir, 'id_ed25519.pub') };
};

// The public key line of an OpenSSH private key (used when only the private file is left)
const publicFromPrivate = (privateKey) => {
    const { utils } = require('ssh2');
    const parsed = utils.parseKey(privateKey);
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!key || key instanceof Error) throw new Error('The Studio SSH key could not be read');
    return `${key.type} ${key.getPublicSSH().toString('base64')} ${COMMENT}`;
};

// -> { privateKey, publicKey, privatePath, publicPath }; creates the pair when it does not exist
const ensureKey = (opts = {}) => {
    const { dir, privatePath, publicPath } = keyPaths(opts);
    if (fs.existsSync(privatePath)) {
        const privateKey = fs.readFileSync(privatePath, 'utf8');
        let publicKey;
        if (fs.existsSync(publicPath)) {
            publicKey = fs.readFileSync(publicPath, 'utf8').trim();
        } else {
            publicKey = publicFromPrivate(privateKey);
            fs.writeFileSync(publicPath, publicKey + '\n', { mode: 0o644 });
        }
        return { privateKey, publicKey, privatePath, publicPath };
    }
    const { utils } = require('ssh2');
    const pair = utils.generateKeyPairSync('ed25519', { comment: COMMENT });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // 'wx': never overwrite a key another call created in the meantime. Mode 0600 protects the file on Linux and
    // macOS; on Windows it has no effect and the file relies on the ACL of the user's profile folder.
    try {
        fs.writeFileSync(privatePath, pair.private, { mode: 0o600, flag: 'wx' });
    } catch (e) {
        if (e.code === 'EEXIST') {
            // Another call is creating the key right now: wait (up to 1 s) until the private file is complete
            for (let i = 0; i < 20; i++) {
                let text = '';
                try { text = fs.readFileSync(privatePath, 'utf8'); } catch { /* not readable yet */ }
                if (/-----END OPENSSH PRIVATE KEY-----\s*$/.test(text)) break;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
            }
            return ensureKey(opts);
        }
        throw e;
    }
    const publicKey = String(pair.public).trim();
    fs.writeFileSync(publicPath, publicKey + '\n', { mode: 0o644 });
    return { privateKey: pair.private, publicKey, privatePath, publicPath };
};

module.exports = { ensureKey, keyPaths };

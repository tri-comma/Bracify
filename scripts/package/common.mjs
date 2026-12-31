// Helpers shared by build.mjs, check.mjs and smoke.mjs (Issue #116).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUT_DIR = path.join(ROOT, 'dist', 'package');
export const APP_NAME = 'Bracify Studio';
export const BUILD_TMP_PREFIX = 'bracify-package-';

// Linux is built and checked, but not distributed: an unpacked app cannot use the Chromium sandbox there
// without a change to the system.
const LABELS = { 'win32-x64': 'windows-x64', 'darwin-arm64': 'mac-apple-silicon', 'darwin-x64': 'mac-intel', 'linux-x64': 'linux-x64' };

export function hostTarget(platform = process.platform, arch = process.arch) {
    const label = LABELS[`${platform}-${arch}`];
    if (!label) throw new Error(`No package for ${platform} ${arch}`);
    return { platform, arch, label };
}

export const folderName = (version) => `Bracify-Studio-${version}`;
export const zipName = (version, target) => `${folderName(version)}-${target.label}.zip`;

// Where things are inside the unpacked folder
export function layout(top, target) {
    if (target.platform === 'darwin') {
        const contents = path.join(top, `${APP_NAME}.app`, 'Contents');
        return { resources: path.join(contents, 'Resources'), executable: path.join(contents, 'MacOS', APP_NAME) };
    }
    return { resources: path.join(top, 'resources'), executable: path.join(top, target.platform === 'win32' ? `${APP_NAME}.exe` : 'bracify-studio') };
}

export function run(cmd, args, opts = {}) {
    const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.join(' ')} failed (${r.signal || r.status})${r.stderr ? `\n${r.stderr}` : ''}`);
    return r.stdout;
}

export const git = (...args) => run('git', ['-C', ROOT, ...args], { stdio: 'pipe', encoding: 'utf8', maxBuffer: 1 << 28 });
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const headVersion = () => JSON.parse(git('show', 'HEAD:gui/package.json')).version;

// The real, long path (Windows and macOS hand out aliases of the temp folder)
export const makeTemp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
// Never throws: a folder that stays behind must not hide the error that ended the work, or fail work that is done
export function removeTemp(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.warn(`Warning: ${dir} could not be removed: ${e.message}`); }
}

// Windows has bsdtar here; a plain "tar" may be the one of Git Bash, which cannot write zip files.
// It is started in the folder to work in: its -C cannot enter a folder with Japanese in its name.
const winTar = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

// The committed files the package is made of. Nothing that is not committed can get in.
export function exportHead(dir) {
    const tarFile = path.join(dir, 'head.tar');
    const out = path.join(dir, 'head');
    fs.mkdirSync(out);
    git('-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', tarFile, 'HEAD',
        'gui', 'engine', 'studio', 'templates', 'cli/package.json', 'package.json', 'package-lock.json', 'LICENSE');
    run(process.platform === 'win32' ? winTar() : 'tar', ['-xf', path.join('..', 'head.tar')], { cwd: out });
    fs.rmSync(tarFile);
    return out;
}

export function makeZip(folder, zipFile) {
    const cwd = path.dirname(folder);
    const name = path.basename(folder);
    if (process.platform === 'win32') run(winTar(), ['-a', '-c', '-f', zipFile, name], { cwd });
    else if (process.platform === 'darwin') run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', name, zipFile], { cwd });
    else run('zip', ['-qry', zipFile, name], { cwd });
}

// zipFile: an absolute path
export function unpackZip(zipFile, dir) {
    if (process.platform === 'win32') run(winTar(), ['-xf', zipFile], { cwd: dir });
    else if (process.platform === 'darwin') run('ditto', ['-x', '-k', zipFile, dir]);
    else run('unzip', ['-q', zipFile, '-d', dir]);
}

// The zip to look at: the first argument, or the one build.mjs made for this computer
export function zipToCheck(target, version) {
    const zipFile = process.argv[2] ? path.resolve(process.argv[2]) : path.join(OUT_DIR, zipName(version, target));
    if (!fs.existsSync(zipFile)) throw new Error(`${zipFile} does not exist (run scripts/package/build.mjs first)`);
    return zipFile;
}

// True when the file is the one started with "node <file>", not imported by a test
export const isMain = (url) => !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url));

export async function main(fn) {
    try { await fn(); } catch (e) {
        console.error(e.message);
        process.exitCode = 1;
    }
}

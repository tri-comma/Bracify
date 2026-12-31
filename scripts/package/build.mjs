// Builds the Studio package for this OS and CPU into dist/package (Issue #116).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { packager } from '@electron/packager';
import { APP_NAME, BUILD_TMP_PREFIX, OUT_DIR, ROOT, exportHead, folderName, git, headVersion, hostTarget, isMain, layout, main, makeTemp, makeZip, readJson, removeTemp, run, zipName } from './common.mjs';
import { NATIVE_FILE, keepPackageFile, keepRepoFile, listFiles, resolvePackage, runtimePackages } from './rules.mjs';
import { buildNotices } from './notices.mjs';
import { sign } from './sign.mjs';

const require = createRequire(import.meta.url);

function copyFiles(from, to, keep, skip) {
    for (const { rel, abs, link } of listFiles(from, skip)) {
        if (!keep(rel)) continue;
        if (link) throw new Error(`${abs} is a symbolic link`);
        const dest = path.join(to, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(abs, dest);
    }
}

export function checkTag(version, env = process.env) {
    if (env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_REF_NAME !== `v${version}`) {
        throw new Error(`The tag is ${env.GITHUB_REF_NAME}, but the version in gui/package.json is ${version}`);
    }
}

// The Electron of the lock file, which must also be the installed one: its checksums are used for the download
export function electronVersion(lock) {
    const version = lock.packages[resolvePackage(lock.packages, 'gui', 'electron')]?.version;
    const installed = require('electron/package.json').version;
    if (installed !== version) throw new Error(`Electron ${installed} is installed, but the committed package-lock.json has ${version}: commit it, or run "npm ci"`);
    return version;
}

// npm packages from the lock file, without running their scripts
export function installPackages(head, work) {
    const dir = path.join(work, 'npm');
    for (const f of ['package.json', 'package-lock.json', 'gui/package.json', 'engine/package.json', 'cli/package.json']) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.copyFileSync(path.join(head, f), path.join(dir, f));
    }
    const args = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--workspace=gui', '--workspace=engine'];
    // "npm run" gives the path of npm; npm.cmd on Windows only starts through a shell
    if (process.env.npm_execpath) run(process.execPath, [process.env.npm_execpath, ...args], { cwd: dir });
    else run('npm', args, { cwd: dir, shell: process.platform === 'win32' });
    return dir;
}

export function buildSqlite3(npmDir, version, target) {
    const env = { ...process.env };
    // The linker reads this last: only the file name of the PDB is recorded, not its path on this computer
    if (target.platform === 'win32') env._LINK_ = '/PDBALTPATH:%_PDB%';
    const cli = path.join(ROOT, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js');
    run(process.execPath, [cli, '--force', '--build-from-source', '--only', 'sqlite3', '--version', version, '--arch', target.arch, '--module-dir', path.join(npmDir, 'gui')], { cwd: npmDir, env });
    const file = path.join(npmDir, NATIVE_FILE);
    if (!fs.existsSync(file)) throw new Error(`sqlite3 was not built: ${file}`);
    if (target.platform === 'darwin') run('strip', ['-S', file]);
}

// app/ (gui), studio/, templates/ and node_modules/ (with @bracify/engine), as they are under resources/
export function stageFiles(head, npmDir, packages, work) {
    const stage = path.join(work, 'stage');
    copyFiles(path.join(head, 'gui'), path.join(stage, 'app'), keepRepoFile);
    copyFiles(path.join(head, 'studio'), path.join(stage, 'studio'), keepRepoFile);
    copyFiles(path.join(head, 'templates'), path.join(stage, 'templates'), keepRepoFile);
    copyFiles(path.join(head, 'engine'), path.join(stage, 'node_modules', '@bracify', 'engine'), keepRepoFile);
    for (const p of packages) {
        copyFiles(path.join(npmDir, p.key), path.join(stage, p.path), rel => keepPackageFile(p.name, rel), rel => rel === 'node_modules');
    }
    return stage;
}

// Puts Electron around the staged files; returns the folder that is zipped
export async function packageApp({ head, stage, packages, work, target, version, electron }) {
    const [built] = await packager({
        dir: path.join(stage, 'app'),
        out: path.join(work, 'out'),
        tmpdir: path.join(work, 'tmp'), // the default is a shared folder, which packager empties first
        name: APP_NAME,
        executableName: target.platform === 'linux' ? 'bracify-studio' : undefined,
        platform: target.platform,
        arch: target.arch,
        electronVersion: electron,
        appVersion: version,
        appBundleId: 'com.tri-comma.bracify-studio',
        win32metadata: { CompanyName: 'Bracify Team', FileDescription: APP_NAME, ProductName: APP_NAME },
        asar: false,
        // rules.mjs has already chosen the files
        prune: false,
        junk: false,
        ignore: () => false,
        extraResource: ['studio', 'templates', 'node_modules'].map(name => path.join(stage, name)),
        download: { checksums: require('electron/checksums.json') }
    });
    if (!built) throw new Error('packager made nothing');
    const folder = path.join(work, folderName(version));
    fs.renameSync(built, folder);
    fs.chmodSync(folder, 0o755); // packager leaves it readable only by the user who built it
    fs.rmSync(path.join(folder, 'version'), { force: true });
    fs.renameSync(path.join(folder, 'LICENSE'), path.join(folder, 'LICENSE.electron.txt'));
    fs.copyFileSync(path.join(head, 'LICENSE'), path.join(folder, 'LICENSE.txt'));
    const { resources } = layout(folder, target);
    fs.writeFileSync(path.join(folder, 'THIRD-PARTY-NOTICES.txt'), buildNotices(packages.map(p => path.join(resources, p.path))));
    return folder;
}

async function build() {
    const target = hostTarget();
    const version = headVersion();
    checkTag(version);
    const changed = git('status', '--porcelain', '--', 'gui', 'engine', 'studio', 'templates', 'package.json', 'package-lock.json', 'LICENSE');
    if (changed) console.warn(`Not committed, so NOT in the package:\n${changed}`);

    const work = makeTemp(BUILD_TMP_PREFIX);
    try {
        const head = exportHead(work);
        const lock = readJson(path.join(head, 'package-lock.json'));
        const electron = electronVersion(lock);
        const packages = runtimePackages(lock, target);
        const npmDir = installPackages(head, work);
        buildSqlite3(npmDir, electron, target);
        const stage = stageFiles(head, npmDir, packages, work);
        const folder = await packageApp({ head, stage, packages, work, target, version, electron });
        sign(folder, target);
        fs.mkdirSync(OUT_DIR, { recursive: true });
        const zipFile = path.join(OUT_DIR, zipName(version, target));
        fs.rmSync(zipFile, { force: true });
        makeZip(folder, zipFile);
        console.log(`Built ${zipFile} (${(fs.statSync(zipFile).size / 1e6).toFixed(0)} MB, Electron ${electron}, ${packages.length} npm packages)`);
    } finally {
        removeTemp(work);
    }
}

if (isMain(import.meta.url)) await main(build);

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, hostTarget, makeTemp, removeTemp, zipName } from '../common.mjs';

const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8').replace(/\r\n/g, '\n');
const count = (pattern) => (text.match(pattern) || []).length;
const job = (name) => text.match(new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n)*)`))[1];

// The shell of every "run: |", without its indentation
const scripts = [...text.matchAll(/^( *)run: \|\n((?:\1  .*\n|\n)*)/gm)].map(([, indent, body]) => body.split('\n').map(l => l.slice(indent.length + 2)).join('\n'));

test('starts only for a version tag or by hand', () => {
    assert.strictEqual(text.match(/\non:\n((?: .*\n)*)/)[1], "  push:\n    tags: ['v*']\n  workflow_dispatch:\n");
    assert.doesNotMatch(text, /^ +(pull_request\w*|schedule|workflow_run):/m);
});

test('every action is fixed to a commit, and nothing is cached', () => {
    const uses = [...text.matchAll(/uses: (\S+)(.*)/g)];
    assert.strictEqual(uses.length, 6);
    for (const [, action, note] of uses) {
        assert.match(action, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
        assert.match(note, /^ # v\d+\.\d+\.\d+$/);
    }
    assert.strictEqual(count(/actions\/checkout@/g), count(/persist-credentials: false/g));
    assert.strictEqual(count(/actions\/setup-node@/g), count(/package-manager-cache: false/g));
});

test('only the release job can write, and it runs no code of the repository', () => {
    assert.match(text, /\npermissions:\n  contents: read\n\n/);
    assert.strictEqual(count(/: write\b/g), 1);
    const release = job('release');
    assert.match(release, /contents: write/);
    assert.match(release, /if: github\.event_name == 'push' && github\.ref_type == 'tag'/);
    assert.doesNotMatch(release, /checkout|npm|node /);
    assert.doesNotMatch(text, /secrets\./);
});

test('the tests come before the builds, the builds before the release', () => {
    assert.match(job('test'), /npm ci\n.*npm test\n(.*#.*\n)*.*npm run package/);
    assert.match(job('build'), /needs: test\n/);
    assert.match(job('release'), /needs: build\n/);
    assert.strictEqual(count(/run: npm test/g), 1);
});

test('no expression is put into a shell command', () => {
    assert.strictEqual(scripts.length, 2);
    for (const s of scripts) assert.ok(!s.includes('${{'), s);
    for (const [, line] of text.matchAll(/run: (.*)/g)) assert.ok(!line.includes('${{'), line);
});

test('the builds are the three packages that are distributed', () => {
    const labels = [...text.matchAll(/label: (\S+)/g)].map(m => m[1]).sort();
    assert.deepStrictEqual(labels, [hostTarget('win32', 'x64'), hostTarget('darwin', 'arm64'), hostTarget('darwin', 'x64')].map(t => t.label).sort());
});

// The shell of the release job, with a gh that writes down how it is called. It uses GNU tools, as the runner does.
const GH = `#!/bin/sh
echo "$*" >> "$GH_CALLS"
if [ "$1" = api ]; then
    [ "$GH_API" = fail ] && { echo '{"message":"Bad gateway"}'; echo 'gh: Bad gateway (HTTP 502)' >&2; exit 1; }
    printf '%b' "$GH_API"
    exit 0
fi
exit "\${GH_EXIT:-0}"
`;

test('the shell of the release job', { skip: process.platform !== 'linux' && 'the job runs on Linux' }, async (t) => {
    const work = makeTemp('bracify-test-');
    t.after(() => removeTemp(work));
    fs.writeFileSync(path.join(work, 'gh'), GH, { mode: 0o755 });
    const zips = ['windows-x64', 'mac-apple-silicon', 'mac-intel'].map(l => `Bracify-Studio-9.8.7-${l}.zip`);
    assert.strictEqual(zips[0], zipName('9.8.7', hostTarget('win32', 'x64')));

    const job = (names, api, more = {}) => {
        const files = path.join(work, 'files');
        const calls = path.join(work, 'calls');
        fs.rmSync(files, { recursive: true, force: true });
        fs.mkdirSync(files);
        fs.writeFileSync(calls, '');
        for (const n of names) fs.writeFileSync(path.join(files, n), n);
        const env = { PATH: `${work}:${process.env.PATH}`, TAG: 'v9.8.7', GH_REPO: 'o/r', GH_CALLS: calls, GH_API: api, ...more };
        let r;
        // What "shell: bash" means on a runner
        for (const s of scripts) if (!r || r.status === 0) r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', s], { cwd: files, env, encoding: 'utf8' });
        return { status: r.status, stderr: r.stderr, files, calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) };
    };
    const wrote = (r) => r.calls.filter(c => !c.startsWith('api '));

    await t.test('no release: makes a draft with the three zip files and their SHA256', () => {
        const r = job(zips, '');
        assert.strictEqual(r.status, 0, r.stderr);
        assert.strictEqual(wrote(r).length, 1);
        assert.match(wrote(r)[0], /^release create v9\.8\.7 --draft --verify-tag /);
        for (const f of [...zips, 'SHA256SUMS.txt']) assert.ok(wrote(r)[0].includes(f), f);
        assert.strictEqual(spawnSync('sha256sum', ['--check', '--strict', 'SHA256SUMS.txt'], { cwd: r.files }).status, 0);
        assert.strictEqual(fs.readFileSync(path.join(r.files, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').length, 3);
    });
    await t.test('a draft: only its files are replaced', () => {
        const r = job(zips, 'true\\n');
        assert.strictEqual(r.status, 0, r.stderr);
        assert.strictEqual(wrote(r).length, 1);
        assert.match(wrote(r)[0], /^release upload v9\.8\.7 --clobber /);
        for (const f of [...zips, 'SHA256SUMS.txt']) assert.ok(wrote(r)[0].includes(f), f);
    });
    await t.test('published, more than one, or not known: fails and writes nothing', () => {
        for (const api of ['false\\n', 'true\\ntrue\\n', 'true\\nfalse\\n', 'fail']) {
            const r = job(zips, api);
            assert.notStrictEqual(r.status, 0, api);
            assert.deepStrictEqual(wrote(r), [], api);
        }
    });
    await t.test('gh cannot create or upload: fails', () => {
        for (const api of ['', 'true\\n']) assert.notStrictEqual(job(zips, api, { GH_EXIT: '1' }).status, 0);
    });
    await t.test('not exactly the three zip files: fails before GitHub is asked', () => {
        const wrong = [[], zips.slice(1), [...zips, 'Bracify-Studio-9.8.7-linux-x64.zip'], [...zips, 'x.txt'], [...zips.slice(1), 'Bracify-Studio-9.8.6-windows-x64.zip']];
        for (const names of wrong) {
            const r = job(names, '');
            assert.notStrictEqual(r.status, 0, names.join());
            assert.deepStrictEqual(r.calls, [], names.join());
        }
    });
});

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The Node.js versions Bracify runs on (docs/ja/deployment.md): 20.19 or later 20.x, 22.12 or later 22.x, 24 or later

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { isSupported } = require('../../server/node-version.cjs');

test('the versions that are supported', () => {
    for (const v of ['v20.19.0', '20.20.1', 'v22.12.0', 'v22.24.0', 'v24.0.0', 'v25.1.0', 'v26.0.0']) assert.ok(isSupported(v), v);
    for (const v of ['v20.0.0', 'v20.18.3', 'v21.7.3', 'v22.0.0', 'v22.11.0', 'v23.11.0', 'v18.20.8', 'v8.0.0', '', undefined, 'none']) assert.ok(!isSupported(v), String(v));
});

test('package.json of the engine and the CLI name the same versions', () => {
    for (const dir of ['engine', 'cli']) assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')).engines.node, '^20.19.0 || ^22.12.0 || >=24.0.0', dir);
});

for (const script of ['engine/start.cjs', 'cli/index.js']) {
    // The version is replaced, and loading any module other than the check is reported
    const run = (version) => spawnSync(process.execPath, ['-e', `
        Object.defineProperty(process, 'versions', { value: { ...process.versions, node: ${JSON.stringify(version)} } });
        const Module = require('module'), load = Module._load;
        Module._load = function (name, parent, main) { if (!main && !/node-version/.test(name)) console.log('LOADED ' + name); return load.apply(this, arguments); };
        process.argv = [process.argv[0], ${JSON.stringify(path.join(ROOT, script))}];
        Module._load(process.argv[1], null, true);
    `], { encoding: 'utf8' });

    test(`${script}: an older Node.js gets one line with the versions, before anything else is loaded`, () => {
        const r = run('22.11.0');
        assert.strictEqual(r.status, 1);
        assert.strictEqual(r.stdout, '');
        assert.match(r.stderr, /^Bracify needs Node\.js 20\.19 or later .*22\.12 or later .*24 or later.*22\.11\.0\.\n$/);
    });

    test(`${script}: a supported Node.js goes on`, () => {
        const r = run('22.12.0');
        assert.match(r.stdout + r.stderr, /Usage:/);
        assert.doesNotMatch(r.stderr, /needs Node/);
    });
}

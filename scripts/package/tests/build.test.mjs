import test, { after, before } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeTemp, makeZip, removeTemp, unpackZip } from '../common.mjs';
import { checkTag } from '../build.mjs';
import { buildNotices, licenseOf, noticeOf, readmeLicense } from '../notices.mjs';

let work;
before(() => { work = makeTemp('bracify-test-'); });
after(() => removeTemp(work));

function npmPackage(pkg, files) {
    const dir = path.join(work, pkg.name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', ...pkg }));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    return dir;
}

test('a tag must be the version', () => {
    checkTag('1.2.3', {});
    checkTag('1.2.3', { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' });
    checkTag('1.2.3', { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.2.3' });
    for (const tag of ['v1.2.4', '1.2.3', 'v1.2.3-beta']) assert.throws(() => checkTag('1.2.3', { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: tag }), /The tag is/);
});

const noZip = process.platform === 'linux' && ['zip', 'unzip'].some(c => spawnSync(c, ['-v'], { stdio: 'ignore' }).error);
test('a zip is unpacked into a folder with Japanese and spaces in its name', { skip: noZip && 'zip and unzip are not installed' }, () => {
    const folder = path.join(work, 'Bracify-Studio-1.2.3');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'a.txt'), 'x');
    const zipFile = path.join(work, 'a.zip');
    makeZip(folder, zipFile);
    const to = path.join(work, 'Bracify アプリ test');
    fs.mkdirSync(to);
    unpackZip(zipFile, to);
    assert.strictEqual(fs.readFileSync(path.join(to, 'Bracify-Studio-1.2.3', 'a.txt'), 'utf8'), 'x');
});

test('a temporary folder that cannot be removed is only a warning', (t) => {
    const warn = t.mock.method(console, 'warn', () => { });
    removeTemp('not\0a path');
    assert.strictEqual(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /could not be removed/);
});

test('notices: the license files, or the README, or what package.json says', () => {
    const withFile = npmPackage({ name: 'with-file', license: 'MIT', author: 'Ann <ann@example.com>' }, { LICENSE: 'MIT text of Ann', 'NOTICE.txt': 'A notice', 'README.md': '# License\nfrom the README' });
    const withReadme = npmPackage({ name: 'with-readme', license: 'ISC' }, { 'README.md': '# Name\n\n## License\n\nISC text of Bob\n\n## More\n\nother' });
    const withNothing = npmPackage({ name: 'with-nothing', licenses: [{ type: 'BSD-3-Clause' }], author: { name: 'Cy', url: 'https://example.com' }, repository: { url: 'https://example.com/r' } }, {});

    const first = noticeOf(withFile);
    for (const t of ['with-file 1.0.0', 'License: MIT', 'Author: Ann', 'MIT text of Ann', 'A notice']) assert.ok(first.includes(t), t);
    assert.ok(!first.includes('from the README'));
    const second = noticeOf(withReadme);
    assert.ok(second.includes('ISC text of Bob') && !second.includes('other'));
    const third = noticeOf(withNothing);
    for (const t of ['License: BSD-3-Clause', 'Author: Cy (https://example.com)', 'Source: https://example.com/r']) assert.ok(third.includes(t), t);

    const all = buildNotices([withFile, withReadme, withNothing]);
    for (const t of ['with-file 1.0.0', 'with-readme 1.0.0', 'with-nothing 1.0.0', 'LICENSES.chromium.html']) assert.ok(all.includes(t), t);
});

test('notices: a license that is missing or not known stops the build', () => {
    assert.throws(() => licenseOf({ name: 'a', version: '1' }), /does not say its license/);
    assert.throws(() => licenseOf({ name: 'a', version: '1', license: 'GPL-3.0' }), /not in the list/);
    assert.throws(() => noticeOf(npmPackage({ name: 'unknown' }, { LICENSE: 'text' })), /unknown@1\.0\.0/);
});

test('notices: the license section of a README', () => {
    assert.strictEqual(readmeLicense('Name\n====\n\nLicense\n-------\n\ntext\n\nNext\n----\nx'), 'text');
    assert.strictEqual(readmeLicense('# Name\n\nnothing'), '');
});

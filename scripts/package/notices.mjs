// THIRD-PARTY-NOTICES.txt: the licenses of the npm packages in the package (Issue #116).
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './common.mjs';

// Licenses a person has looked at. Anything else stops the build until someone decides.
const ALLOWED = new Set(['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'Unlicense']);

export function licenseOf(pkg) {
    const list = [].concat(pkg.license || pkg.licenses || []).map(l => (typeof l === 'string' ? l : l?.type)).filter(Boolean);
    if (!list.length) throw new Error(`${pkg.name}@${pkg.version} does not say its license`);
    for (const l of list) if (!ALLOWED.has(l)) throw new Error(`${pkg.name}@${pkg.version} has the license "${l}", which is not in the list of scripts/package/notices.mjs`);
    return list.join(', ');
}

const person = (a) => (typeof a === 'string' ? a : a ? [a.name, a.email && `<${a.email}>`, a.url && `(${a.url})`].filter(Boolean).join(' ') : '');

// The "License" section of a README, up to the next heading
export function readmeLicense(text) {
    const lines = text.split(/\r?\n/);
    const isRule = (l) => /^(=+|-+)\s*$/.test(l || '');
    const start = lines.findIndex((l, i) => /^#+\s*(the )?licen[cs]e\b/i.test(l) || (/^licen[cs]e\s*$/i.test(l) && isRule(lines[i + 1])));
    if (start < 0) return '';
    const from = start + (isRule(lines[start + 1]) ? 2 : 1);
    let end = from;
    while (end < lines.length && !/^#+\s/.test(lines[end]) && !(lines[end].trim() && isRule(lines[end + 1]))) end++;
    return lines.slice(from, end).join('\n').trim();
}

export function noticeOf(dir) {
    const pkg = readJson(path.join(dir, 'package.json'));
    const license = licenseOf(pkg);
    const files = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort();
    const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trim();
    let texts = files.filter(f => /^(licen[cs]e|copying|notice)/i.test(f)).map(read).filter(Boolean);
    if (!texts.length) texts = files.filter(f => /^readme/i.test(f)).map(f => readmeLicense(read(f))).filter(Boolean);
    const author = person(pkg.author) || [].concat(pkg.contributors || []).map(person).filter(Boolean).join(', ');
    const source = pkg.repository?.url || pkg.repository || pkg.homepage || `https://www.npmjs.com/package/${pkg.name}`;
    const head = [`${pkg.name} ${pkg.version}`, `License: ${license}`, author && `Author: ${author}`, `Source: ${source}`].filter(Boolean).join('\n');
    return [head, ...texts].join('\n\n');
}

export function buildNotices(dirs) {
    const rule = '\n\n' + '='.repeat(80) + '\n\n';
    const intro = 'Bracify Studio contains the following npm packages. Electron and Chromium have their own files\n(LICENSE.electron.txt and LICENSES.chromium.html).';
    return [intro, ...dirs.map(noticeOf)].join(rule) + '\n';
}

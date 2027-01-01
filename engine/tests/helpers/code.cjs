'use strict';
// Shared helpers for the tests of write hooks and data sources (#109). Not a test file. Spec: docs/ja/hooks.md
const fs = require('fs');
const path = require('path');

const DOCS = path.resolve(__dirname, '../../../docs');
// The code blocks of docs/<lang>/hooks.md by the file they are for: { 'order.html', '_sys/data/products.json', '_sys/hooks/orders.cjs', ... }
function docsFiles(lang) {
    const text = fs.readFileSync(path.join(DOCS, lang, 'hooks.md'), 'utf8');
    const files = {};
    for (const [, kind, code] of text.matchAll(/```(html|js|json)\n([\s\S]*?)```/g)) {
        if (kind === 'json') files['_sys/data/products.json'] = code;
        const name = (/^(?:\/\/|<!--) (_sys\/[\w/-]+\.cjs|[\w-]+\.html)/.exec(code) || [])[1];
        if (name) files[name] = code;
    }
    return files;
}

// A line for a program that leaves a file behind, to see whether it ran
const mark = (file, text = 'ran') => `require('node:fs').appendFileSync(${JSON.stringify(file)}, ${JSON.stringify(text + '\n')});\n`;
const marks = (file) => { try { return fs.readFileSync(file, 'utf8').trim().split('\n'); } catch (e) { return []; } };

const until = async (check, ms = 3000) => {
    for (const end = Date.now() + ms; ;) {
        const value = await check();
        if (value || Date.now() > end) return value;
        await new Promise(r => setTimeout(r, 20));
    }
};

module.exports = { docsFiles, mark, marks, until };

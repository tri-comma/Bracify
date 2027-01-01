import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Records of a member in local mode (file:// with a connected folder), where nobody is logged in (#113).
// Spec: docs/ja/local-mode.md, docs/ja/members.md ("確かめ方と、まだできないこと").

const require = createRequire(import.meta.url);
const { bootLocal } = require('../../../examples/tests/local-helpers.cjs');

test('local mode: _mine is false, ?_mine=true finds nothing, data-t-read holds nothing back', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-113-local-'));
    const at = '2026-01-01T00:00:00.000Z';
    const files = {
        '_sys/data/posts.json': JSON.stringify([{ id: '1', title: 'A', _created_at: at, _created_by: { member: 'm', _created_at: at } }, { id: '2', title: 'B' }]), '_sys/data/site.json': '{"name":"Shop"}',
        'index.html': `<!DOCTYPE html><html><head><link data-t-source="posts" href="_sys/data/posts.json" data-t-read="owner"><link data-t-source="own" href="_sys/data/posts.json?_mine=true"><link data-t-source="site" href="_sys/data/site.json?_mine=true"></head>
<body><p id="all"><i data-t-list="posts">[{posts.title}:{posts._mine}<b data-t-if="posts._mine">edit</b>]</i></p><p id="own">{own._total}</p><p id="site">{site.name}</p></body></html>`
    };
    for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); }
    const b = bootLocal({ root });
    try {
        await b.ready();
        const text = (id) => b.doc.getElementById(id).textContent;
        assert.deepStrictEqual([text('all'), text('own'), text('site')], ['[A:false][B:false]', '0', '']);
    } finally {
        b.cleanup();
        fs.rmSync(root, { recursive: true, force: true });
    }
});

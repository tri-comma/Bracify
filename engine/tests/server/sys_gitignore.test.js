import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const settings = require('../../server/settings.cjs');
const content = require('../../server/sys-gitignore.cjs');

test('_sys/.gitignore: a new one keeps the database, the uploaded files, the keys and the records out of Git', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-ignore-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    settings.save(dir, { smtpPassword: 'mail password' });
    assert.strictEqual(fs.readFileSync(path.join(dir, '_sys', '.gitignore'), 'utf8'), content);
    assert.deepStrictEqual(content.trim().split('\n'), ['session.key', 'protection.json', 'secrets.json', 'feeds/', 'data.db', 'data.db-wal', 'data.db-shm', 'data.db-journal', 'uploads/']);

    execFileSync('git', ['init', '-q', dir]);
    const ignored = (file) => spawnSync('git', ['-C', dir, 'check-ignore', '-q', file]).status === 0;
    for (const f of ['data.db', 'data.db-wal', 'data.db-shm', 'data.db-journal', 'uploads/AAAA', 'uploads/AAAA.json', 'secrets.json', 'session.key', 'protection.json', 'feeds/a.json']) assert.ok(ignored(`_sys/${f}`), f);
    for (const f of ['_sys/data/books.json', '_sys/settings.json', '_sys/.gitignore', 'index.html', 'uploads/logo.png']) assert.ok(!ignored(f), f);
});

test('_sys/.gitignore: one that is there gets no line for the database or the uploaded files', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bracify-ignore-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, '_sys'));
    const file = path.join(dir, '_sys', '.gitignore');
    const before = 'session.key\nprotection.json\nsecrets.json\nfeeds/\n';
    fs.writeFileSync(file, before);
    settings.save(dir, { smtpPassword: 'mail password' });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});

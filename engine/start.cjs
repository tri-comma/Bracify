#!/usr/bin/env node
require('./server/node-version.cjs').check(); // before any other module
const path = require('path');
const EngineServer = require('./server/index.cjs');

// Try to load sqlite3 (optional dependency for Engine library, required for standalone)
let sqlite3;
try {
    sqlite3 = require('sqlite3');
} catch (e) {
    console.error('Error: "sqlite3" module not found.');
    console.error('To run engine standalone with DB features, please install sqlite3:');
    console.error('  npm install sqlite3');
    // Fallback or exit?
    // EngineServer injection is optional but DB methods will fail.
}

// --studio-preview: Studio's own previews (process-manager.cjs), which open on this computer only. An ipc channel does not
// tell them apart: tools that restart or manage processes give their children one too.
// --dev may appear anywhere; the rest are <project-path> [port]
const rawArgs = process.argv.slice(2);
const dev = rawArgs.includes('--dev');
const preview = rawArgs.includes('--studio-preview');
// --allow-code: the JavaScript of the project may run (#109, docs/ja/hooks.md); --allow-code=<fingerprint>: only the code that Studio
// showed. There is no environment variable and no file for this: the project must not be able to allow itself.
const codeFlags = rawArgs.filter(a => a.startsWith('--allow-code'));
const args = rawArgs.filter(a => a !== '--dev' && a !== '--studio-preview' && !a.startsWith('--allow-code'));
if (args.length === 0) {
    console.log('Usage: node engine/start.js <project-path> [port] [--dev] [--allow-code]');
    process.exit(1);
}
let allowCode = null;
if (codeFlags.length) {
    const [, mark] = /^--allow-code(?:=([0-9a-f]{64}))?$/.exec(codeFlags[0]) || [null, ''];
    if (codeFlags.length > 1 || mark === '') {
        console.error('Error: write --allow-code once, alone or as --allow-code=<64 hexadecimal digits>.');
        process.exit(1);
    }
    allowCode = mark || true;
}

const env = process.env;
const projectPath = path.resolve(args[0]);
// Port: argument, then PORT, then 3000
const port = args[1] || env.PORT || 3000;
const dataDir = env.BRACIFY_DATA_DIR ? path.resolve(env.BRACIFY_DATA_DIR) : null;
const host = preview ? '127.0.0.1' : env.BRACIFY_HOST || null;
const trustProxy = env.BRACIFY_TRUST_PROXY === '1';

console.log(`Starting Engine Server...`);
console.log(`  Project: ${projectPath}`);
console.log(`  Port:    ${port}`);
console.log(`  Mode:    ${dev ? 'development (watching files)' : 'production'}`);

// Production (default) does not watch files; --dev does, and updates the open pages (#132)
const server = new EngineServer(port, console.log, { sqlite3, dev, watch: dev, liveReload: dev, dataDir, host, localOnly: preview, trustProxy, allowCode });

const shutdown = () => {
    server.stop().catch(() => { }).then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A preview ends with the Studio that started it, even one that crashed; a server run by a process manager does not
if (preview && process.connected) process.on('disconnect', () => {
    setTimeout(() => process.exit(0), 3000);
    shutdown();
});

(async () => {
    try {
        const boundPort = await server.start();
        // Immediately load the project
        await server.setCurrentProjectPath(projectPath);
        console.log(`\nServer ready at http://${preview ? host : 'localhost'}:${boundPort}/`);
    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
})();

#!/usr/bin/env node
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

// --dev may appear anywhere; the rest are <project-path> [port]
const rawArgs = process.argv.slice(2);
const dev = rawArgs.includes('--dev');
const args = rawArgs.filter(a => a !== '--dev');
if (args.length === 0) {
    console.log('Usage: node engine/start.js <project-path> [port] [--dev]');
    process.exit(1);
}

const env = process.env;
const projectPath = path.resolve(args[0]);
// Port: argument, then PORT, then 3000
const port = args[1] || env.PORT || 3000;
const dataDir = env.BRACIFY_DATA_DIR ? path.resolve(env.BRACIFY_DATA_DIR) : null;
const host = env.BRACIFY_HOST || null;
const trustProxy = env.BRACIFY_TRUST_PROXY === '1';

console.log(`Starting Engine Server...`);
console.log(`  Project: ${projectPath}`);
console.log(`  Port:    ${port}`);
console.log(`  Mode:    ${dev ? 'development (watching files)' : 'production'}`);

// Production (default) does not watch files; --dev does, and updates the open pages (#132)
const server = new EngineServer(port, console.log, { sqlite3, dev, watch: dev, liveReload: dev, dataDir, host, trustProxy });

const shutdown = () => {
    server.stop().catch(() => { }).then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A preview ends with the Studio that started it, even one that crashed; a server run by a process manager does not
if (dev && process.connected) process.on('disconnect', () => {
    setTimeout(() => process.exit(0), 3000);
    shutdown();
});

(async () => {
    try {
        const boundPort = await server.start();
        // Immediately load the project
        await server.setCurrentProjectPath(projectPath);
        console.log(`\nServer ready at http://localhost:${boundPort}/`);
    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
})();

#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const staticBuild = require('@bracify/engine/server/static-build.cjs');

// Simple args parsing: node index.js <input-dir> <output-dir>
const args = process.argv.slice(2);
if (args.length < 2) {
    console.error("Usage: bracify-cli <input-dir> <output-dir>");
    process.exit(1);
}

const inputDir = path.resolve(args[0]);
const outputDir = path.resolve(args[1]);

console.log(`Building from ${inputDir} to ${outputDir}...`);

// mock-data.json (optional): its names are bound as before, and a data-t-source of the same name uses it instead of the
// project's data, filtered like local mode. It is build input only, never written to the output (#146).
let mockData = {};
const mockPath = path.join(inputDir, 'mock-data.json');
if (fs.existsSync(mockPath)) {
    try { mockData = JSON.parse(fs.readFileSync(mockPath, 'utf-8')); } catch (e) { console.warn(`[Bracify] mock-data.json is not valid JSON: ${e.message}`); }
}

// The same build as the Studio export (#147); the data is the project's (BRACIFY_DATA_DIR, else <input>/_sys)
staticBuild.build({
    inputDir,
    outputDir,
    dataDir: process.env.BRACIFY_DATA_DIR ? path.resolve(process.env.BRACIFY_DATA_DIR) : undefined,
    mockData,
    log: (line) => console.log(line),
    warn: (line) => console.warn(line)
}).then((result) => {
    if (result.errors.length) process.exitCode = 1;
}).catch((e) => {
    console.error('Build failed:', e.message);
    process.exitCode = 1;
});

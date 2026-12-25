#!/usr/bin/env node
require('@bracify/engine/server/node-version.cjs').check(); // before any other module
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

// The same build as the Studio export (#147); the data is the project's (BRACIFY_DATA_DIR, else <input>/_sys).
// mock-data.json (optional): a data-t-source of a name in it uses it instead of the project's data, filtered like local
// mode; the build reads it and never writes it to the output (#146).
staticBuild.build({
    inputDir,
    outputDir,
    dataDir: process.env.BRACIFY_DATA_DIR ? path.resolve(process.env.BRACIFY_DATA_DIR) : undefined,
    log: (line) => console.log(line),
    warn: (line) => console.warn(line)
}).then((result) => {
    if (result.errors.length) process.exitCode = 1;
}).catch((e) => {
    console.error('Build failed:', e.message);
    process.exitCode = 1;
});

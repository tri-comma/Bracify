'use strict';
// The versions of Node.js that Bracify runs on ("engines" in engine/package.json and cli/package.json). parse5 is an ES module,
// which only these can load with require(). Written so that an old Node.js can read this file and say what is needed.

// version: '22.12.0' or 'v22.12.0'
function isSupported(version) {
    var m = /^v?(\d+)\.(\d+)\./.exec(String(version || ''));
    if (!m) return false;
    var major = Number(m[1]), minor = Number(m[2]);
    return major >= 24 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19);
}

// Ends the process with one line when the running Node.js is too old
function check() {
    if (isSupported(process.versions.node)) return;
    console.error('Bracify needs Node.js 20.19 or later (20.x), 22.12 or later (22.x), or 24 or later. This is Node.js ' + process.versions.node + '.');
    process.exit(1);
}

module.exports = { isSupported: isSupported, check: check };

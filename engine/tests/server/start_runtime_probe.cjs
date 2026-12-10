// Test helper for start_runtime.test.js: runs engine/start.cjs in this process with the given argv, captures the
// EngineServer it creates and prints one "PROBE {json}" line describing its configuration once it is ready.
const path = require('path');
const EngineServer = require('../../server/index.cjs');

let instance = null;
const origStart = EngineServer.prototype.start;
EngineServer.prototype.start = function (...a) { instance = this; return origStart.apply(this, a); };

process.argv = [process.argv[0], path.join(__dirname, '../../start.cjs'), ...process.argv.slice(2)];
require('../../start.cjs');

const timer = setInterval(() => {
    if (!instance || !instance.server || !instance.server.listening || !instance.currentProjectPath) return;
    clearInterval(timer);
    const fn = instance.app.get('trust proxy fn');
    const trust = (ip) => (typeof fn === 'function' ? !!fn(ip, 0) : !!fn);
    console.log('PROBE ' + JSON.stringify({
        address: instance.server.address().address,
        trustLoopback: trust('127.0.0.1'),
        trustLoopback6: trust('::1'),
        trustOther: trust('8.8.8.8')
    }));
}, 50);

// Runs the check of studio-check.cjs in a thread of its own: some HTML takes jsdom very long, and only a thread can be ended
const { parentPort, workerData } = require('worker_threads');
const { check } = require('./index.cjs');

// The engine reports the includes that it leaves out; here they are results
for (const name of ['log', 'info', 'warn', 'error']) console[name] = () => { };

const { root, ...options } = workerData;
check(root, { ...options, onSnapshot: (result) => parentPort.postMessage(result) }).then(result => parentPort.postMessage(result));

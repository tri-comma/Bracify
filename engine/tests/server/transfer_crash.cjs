// Child of transfer_import.test.js: imports into a project and ends itself in the middle, as a power failure would.
// node transfer_crash.cjs <project folder> <point>
const path = require('path');
const db = require('../../server/db/index.cjs');
const SQLiteAdapter = require('../../server/db/drivers/sqlite.cjs');
db.setDriver(require('sqlite3'));
const [, , dir, point] = process.argv;
const stop = () => { process.kill(process.pid, 'SIGKILL'); return new Promise(() => { }); };
(async () => {
    const m = await db.openProject(path.resolve(dir));
    const { hash } = await m.rawRecords('items');
    const { _run, _putFile } = SQLiteAdapter.prototype;
    let commits = 0;
    SQLiteAdapter.prototype._run = async function (sql, ...rest) {
        if (sql === 'COMMIT' && ++commits === 1 && point === 'before-commit') return stop();
        const r = await _run.call(this, sql, ...rest);
        if (sql === 'COMMIT' && commits === 1 && point === 'after-commit') return stop();
        return r;
    };
    SQLiteAdapter.prototype._putFile = async function (...args) {
        const r = await _putFile.apply(this, args);
        return point === 'after-file' ? stop() : r;
    };
    await m.importRecords('items', { puts: [{ id: '1', json: '{"title":"new"}' }, { id: '2', json: '{"title":"added"}' }], replace: false }, { expect: hash });
    process.exit(7); // not reached
})();

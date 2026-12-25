import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const scanner = require('../../server/schema-scanner.cjs');

const plan = scanner.buildTypePlan([{ fields: new Map([['n', { name: 'n', type: 'number' }]]) }]);
const accepts = (value) => scanner.typeErrors(plan, { n: value }).length === 0;

test('the check of a number: what is one and what is not', () => {
    for (const ok of ['0', '12', '-12', '+12', '1.5', '1.', '.5', '-.5', '1e3', '1.5E+3', '1.e2', '.5e-2', ' 7 ', '007', '']) assert.ok(accepts(ok), JSON.stringify(ok));
    for (const no of ['.', '-', '+', 'e3', '1e', '1e+', '1.5.2', '1..2', '--1', '1 2', '1,000', '0x10', 'Infinity', 'NaN', '1a', '.e1', '１']) assert.ok(!accepts(no), JSON.stringify(no));
});

test('the check of a number takes a time in proportion to its length', () => {
    const time = (length) => {
        const value = '1'.repeat(length) + 'x';
        const from = process.hrtime.bigint();
        assert.ok(!accepts(value));
        return Number(process.hrtime.bigint() - from) / 1e6;
    };
    time(1000);
    // The limit is far above what a check in proportion to the length takes (well below 10 ms)
    assert.ok(Math.min(time(100000), time(100000)) < 1000);
});

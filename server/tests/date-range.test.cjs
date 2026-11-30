'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hkDateStartUtc, hkDateEndExclusiveUtc, appendHkDateRange } = require('../src/lib/date-range');

test('hkDateStartUtc and hkDateEndExclusiveUtc convert HK calendar dates to exact UTC half-open bounds', () => {
  assert.equal(hkDateStartUtc('2026-11-29'), '2026-11-28 16:00:00.000');
  assert.equal(hkDateEndExclusiveUtc('2026-11-29'), '2026-11-29 16:00:00.000');
  // Year boundary
  assert.equal(hkDateStartUtc('2027-01-01'), '2026-12-31 16:00:00.000');
  assert.equal(hkDateEndExclusiveUtc('2026-12-31'), '2026-12-31 16:00:00.000');
  // Leap year Feb 28 -> Feb 29
  assert.equal(hkDateEndExclusiveUtc('2028-02-28'), '2028-02-28 16:00:00.000');
  assert.equal(hkDateEndExclusiveUtc('2028-02-29'), '2028-02-29 16:00:00.000');
});

test('appendHkDateRange builds SARGable predicates without wrapping the column in functions', () => {
  const conds = [];
  const params = [];
  appendHkDateRange(conds, params, 'p.starts_at', '2026-11-01', '2026-11-30');
  assert.deepEqual(conds, ['p.starts_at >= ?', 'p.starts_at < ?']);
  assert.deepEqual(params, ['2026-10-31 16:00:00.000', '2026-11-30 16:00:00.000']);
});

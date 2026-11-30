'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLevels } = require('../src/services/admin');

const LEVELS = [1, 2, 3];

test('level selection defaults to every level in the venue', () => {
  assert.deepEqual(normalizeLevels(undefined, LEVELS), [1, 2, 3]);
  assert.deepEqual(normalizeLevels(null, LEVELS), [1, 2, 3]);
});

test('level selection accepts a contiguous prefix and removes duplicates', () => {
  assert.deepEqual(normalizeLevels([1], LEVELS), [1]);
  assert.deepEqual(normalizeLevels([2, 1, 2], LEVELS), [1, 2]);
  assert.deepEqual(normalizeLevels(['1', '2', '3'], LEVELS), [1, 2, 3]);
});

test('level selection rejects gaps, missing level 1 and unknown floors', () => {
  assert.throws(() => normalizeLevels([2], LEVELS), /contiguous list starting at level 1/);
  assert.throws(() => normalizeLevels([1, 3], LEVELS), /contiguous list starting at level 1/);
  assert.throws(() => normalizeLevels([1, 2, 4], LEVELS), /level 4 does not exist/);
  assert.throws(() => normalizeLevels([], LEVELS), /non-empty array/);
});

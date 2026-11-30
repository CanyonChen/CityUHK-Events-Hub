'use strict';

const { ApiError } = require('./http');

function bad(field, detail = '') {
  return new ApiError(400, 'VALIDATION_ERROR', `${field}${detail ? ': ' + detail : ' is invalid'}`);
}

function levelNumber(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER) {
    throw bad('levels', `must be an integer between 1 and ${Number.MAX_SAFE_INTEGER}`);
  }
  return n;
}

/**
 * Normalize a requested level list against the levels a venue actually has.
 * Level 1 is mandatory and upper levels must form a contiguous prefix
 * (1, 1+2, 1+2+3), so an upper floor can never be sold on its own.
 */
function normalizeLevels(raw, available) {
  if (raw === undefined || raw === null) return available;
  if (!Array.isArray(raw) || !raw.length) {
    throw bad('levels', 'must be a non-empty array of level numbers');
  }
  const picked = [...new Set(raw.map(levelNumber))].sort((a, b) => a - b);
  const unavailable = picked.find((level) => !available.includes(level));
  if (unavailable !== undefined) throw bad('levels', `level ${unavailable} does not exist in this venue`);
  if (picked[0] !== 1 || picked.some((level, index) => level !== index + 1)) {
    throw bad('levels', 'must be a contiguous list starting at level 1');
  }
  return picked;
}

module.exports = { normalizeLevels };

'use strict';

/**
 * Convert Asia/Hong_Kong (UTC+08:00, no DST) calendar dates (YYYY-MM-DD) into
 * SARGable UTC DATETIME(3) bounds so MariaDB/MySQL can use B-Tree range indexes
 * instead of wrapping indexed columns in DATE(col + INTERVAL 8 HOUR).
 *
 * Equivalence:
 *   DATE(col + INTERVAL 8 HOUR) >= 'YYYY-MM-DD'  <=>  col >= hkDateStartUtc('YYYY-MM-DD')
 *   DATE(col + INTERVAL 8 HOUR) <= 'YYYY-MM-DD'  <=>  col <  hkDateEndExclusiveUtc('YYYY-MM-DD')
 */

const HK_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatUtcSql(ms) {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

function parseDateUtcMidnightMs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) throw new Error(`Invalid HK date string: ${dateStr}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (Number.isNaN(ms)) throw new Error(`Invalid HK date string: ${dateStr}`);
  return ms;
}

function hkDateStartUtc(dateStr) {
  return formatUtcSql(parseDateUtcMidnightMs(dateStr) - HK_OFFSET_MS);
}

function hkDateEndExclusiveUtc(dateStr) {
  return formatUtcSql(parseDateUtcMidnightMs(dateStr) + DAY_MS - HK_OFFSET_MS);
}

function appendHkDateRange(conds, params, columnExpr, dateFrom, dateTo) {
  if (dateFrom) {
    conds.push(`${columnExpr} >= ?`);
    params.push(hkDateStartUtc(dateFrom));
  }
  if (dateTo) {
    conds.push(`${columnExpr} < ?`);
    params.push(hkDateEndExclusiveUtc(dateTo));
  }
}

module.exports = { hkDateStartUtc, hkDateEndExclusiveUtc, appendHkDateRange };

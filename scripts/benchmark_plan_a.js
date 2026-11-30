#!/usr/bin/env node
'use strict';

/**
 * Plan A before/after SQL & concurrency benchmark suite against ticketing_bench.
 *
 * Usage:
 *   DB_PORT=3307 BENCH_BASE_URL=http://127.0.0.1:3100 node scripts/benchmark_plan_a.js before
 *   DB_PORT=3307 BENCH_BASE_URL=http://127.0.0.1:3100 node scripts/benchmark_plan_a.js after
 *
 * Outputs JSON evidence to .cache/benchmarks/plan-a-<phase>.json.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const ROOT = path.join(__dirname, '..');
const serverRequire = createRequire(path.join(ROOT, 'server', 'package.json'));
const mysql = serverRequire('mysql2/promise');

const BASE = process.env.BENCH_BASE_URL || 'http://127.0.0.1:3100';
const DB = process.env.BENCH_DB_NAME || 'ticketing_bench';
const PHASE = process.argv[2] || 'before';
const OUT = path.join(ROOT, '.cache', 'benchmarks');
const CONCURRENCY = Number.parseInt(process.env.BENCH_CONCURRENCY || '25', 10);
const PER_WORKER = Number.parseInt(process.env.BENCH_PER_WORKER || '8', 10);
const WARMUP = Number.parseInt(process.env.BENCH_WARMUP || '10', 10);

fs.mkdirSync(OUT, { recursive: true });

function dbConfig() {
  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number.parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: DB,
    timezone: 'Z',
  };
}

async function withDb(fn) {
  const conn = await mysql.createConnection(dbConfig());
  try {
    await conn.query("SET SESSION time_zone = '+00:00'");
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const avg = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return {
    count: values.length,
    avg_ms: round2(avg),
    p50_ms: round2(percentile(sorted, 50)),
    p95_ms: round2(percentile(sorted, 95)),
    p99_ms: round2(percentile(sorted, 99)),
    min_ms: round2(sorted[0] ?? 0),
    max_ms: round2(sorted[sorted.length - 1] ?? 0),
  };
}

async function api(pathname, { method = 'GET', token = null, body = null, idempotencyKey = null, timeoutMs = 30000 } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: res.status, json, text };
}

async function waitApi() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await api('/health', { timeoutMs: 3000 });
      if (r.status === 200) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API not ready at ${BASE}`);
}

async function login(userName) {
  const r = await api('/auth/login', {
    method: 'POST',
    body: { user_name: userName, password: 'Demo@1234' },
  });
  if (r.status !== 200 || !r.json?.data?.token) {
    throw new Error(`login ${userName} failed: ${r.status} ${r.text.slice(0, 200)}`);
  }
  return r.json.data.token;
}

async function benchEndpoint({ id, label, pathname, token, concurrency = CONCURRENCY, perWorker = PER_WORKER, warmup = WARMUP }) {
  for (let i = 0; i < warmup; i++) {
    await api(pathname, { token });
  }
  const latencies = [];
  let errors = 0;
  const wallStart = process.hrtime.bigint();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let i = 0; i < perWorker; i++) {
      const t0 = process.hrtime.bigint();
      try {
        const r = await api(pathname, { token });
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        latencies.push(ms);
        if (r.status < 200 || r.status >= 300) errors += 1;
      } catch {
        latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
        errors += 1;
      }
    }
  }));
  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
  return {
    id,
    label,
    endpoint: pathname,
    concurrency,
    samples: latencies.length,
    errors,
    wall_ms: round2(wallMs),
    throughput_rps: round2((latencies.length / wallMs) * 1000),
    latency_ms: summarize(latencies),
  };
}

async function benchConcurrentCheckin(adminToken) {
  // Prepare a dedicated performance inside its active check-in window with 20 valid unused tickets.
  const prepared = await withDb(async (conn) => {
    const [perfRows] = await conn.query(
      `SELECT p.performance_id, COUNT(t.ticket_id) AS valid_tickets
         FROM performances p
         JOIN orders o ON o.performance_id = p.performance_id AND o.status = 'PAID'
         JOIN order_items oi ON oi.order_id = o.order_id
         JOIN tickets t ON t.order_item_id = oi.order_item_id AND t.status = 'VALID'
        GROUP BY p.performance_id
       HAVING valid_tickets >= 20
        ORDER BY p.performance_id ASC
        LIMIT 1`
    );
    if (!perfRows.length) throw new Error('No performance with >= 20 VALID tickets found');
    const performanceId = Number(perfRows[0].performance_id);

    // Open check-in window around NOW without violating CHECK (sale_start < sale_end < starts_at, checkin_start < checkin_end).
    await conn.query(
      `UPDATE performances
          SET checkin_start_at = UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE,
              checkin_end_at = UTC_TIMESTAMP(3) + INTERVAL 30 MINUTE
        WHERE performance_id = ?`,
      [performanceId]
    );

    const [tickets] = await conn.query(
      `SELECT t.ticket_id, t.ticket_code_hash
         FROM tickets t
         JOIN order_items oi ON oi.order_item_id = t.order_item_id
         JOIN orders o ON o.order_id = oi.order_id
        WHERE o.performance_id = ? AND o.status = 'PAID' AND t.status = 'VALID'
        ORDER BY t.ticket_id ASC
        LIMIT 20`,
      [performanceId]
    );
    return { performanceId, tickets };
  });

  const latencies = [];
  let ok = 0;
  let errors = 0;
  const wallStart = process.hrtime.bigint();
  await Promise.all(prepared.tickets.map(async (t, idx) => {
    const t0 = process.hrtime.bigint();
    try {
      const r = await api('/admin/checkins', {
        method: 'POST',
        token: adminToken,
        idempotencyKey: `PLANA-CHK-${PHASE}-${prepared.performanceId}-${idx}-${Date.now()}`,
        body: { performance_id: prepared.performanceId, ticket_code: t.ticket_code_hash },
      });
      latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (r.status === 200) ok += 1;
      else errors += 1;
    } catch {
      latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
      errors += 1;
    }
  }));
  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;

  return {
    id: 'C-02',
    label: '20 concurrent distinct-ticket check-ins on same performance',
    performance_id: prepared.performanceId,
    concurrency: prepared.tickets.length,
    succeeded: ok,
    errors,
    wall_ms: round2(wallMs),
    throughput_rps: round2((prepared.tickets.length / wallMs) * 1000),
    latency_ms: summarize(latencies),
  };
}

async function benchConcurrentReservations() {
  const n = 50;
  const tokens = await Promise.all(
    Array.from({ length: n }, (_, i) => login(`bench_load${String(i + 1).padStart(2, '0')}`))
  );
  const seatRes = await api('/performances/1/seats');
  if (seatRes.status !== 200) throw new Error(`seat map failed: ${seatRes.status}`);
  const available = seatRes.json.data.seats.filter((s) => s.status === 'AVAILABLE').slice(0, n);
  if (available.length < n) throw new Error(`only ${available.length} available seats on performance 1`);

  const stamp = crypto.randomBytes(4).toString('hex');
  const latencies = [];
  let ok = 0;
  let errors = 0;
  const wallStart = process.hrtime.bigint();
  await Promise.all(Array.from({ length: n }, async (_, i) => {
    const t0 = process.hrtime.bigint();
    try {
      const r = await api('/orders', {
        method: 'POST',
        token: tokens[i],
        idempotencyKey: `PLANA-${PHASE}-${stamp}-${i + 1}`,
        body: { performance_id: 1, session_seat_ids: [available[i].session_seat_id] },
      });
      latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
      if (r.status === 201) ok += 1;
      else errors += 1;
    } catch {
      latencies.push(Number(process.hrtime.bigint() - t0) / 1e6);
      errors += 1;
    }
  }));
  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
  return {
    id: 'C-01',
    label: '50 concurrent distinct-seat reservations on performance 1',
    concurrency: n,
    succeeded: ok,
    errors,
    wall_ms: round2(wallMs),
    throughput_rps: round2((n / wallMs) * 1000),
    latency_ms: summarize(latencies),
  };
}

async function main() {
  await waitApi();
  const adminToken = await login('bench_admin');
  const buyerToken = await login('bench_buyer01');

  // Derive realistic HK date window from actual ticketing_bench performances.
  const dateRange = await withDb(async (conn) => {
    const [rows] = await conn.query(
      `SELECT DATE_FORMAT(MIN(starts_at + INTERVAL 8 HOUR), '%Y-%m-%d') AS d_min,
              DATE_FORMAT(MAX(starts_at + INTERVAL 8 HOUR), '%Y-%m-%d') AS d_max
         FROM performances`
    );
    const [midRows] = await conn.query(
      `SELECT DATE_FORMAT(starts_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS d_mid
         FROM performances ORDER BY starts_at ASC LIMIT 1 OFFSET 20`
    );
    const [endRows] = await conn.query(
      `SELECT DATE_FORMAT(starts_at + INTERVAL 8 HOUR, '%Y-%m-%d') AS d_end
         FROM performances ORDER BY starts_at ASC LIMIT 1 OFFSET 35`
    );
    const todayHk = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return {
      perfFrom: midRows[0]?.d_mid || rows[0].d_min,
      perfTo: endRows[0]?.d_end || rows[0].d_max,
      todayHk,
    };
  });

  const queries = [
    await benchEndpoint({ id: 'Q-01', label: 'Seat map (200 seats)', pathname: '/performances/1/seats', token: null }),
    await benchEndpoint({ id: 'Q-02', label: 'Admin orders by status (10k orders)', pathname: '/admin/orders?status=PAID&page_size=20', token: adminToken }),
    await benchEndpoint({ id: 'Q-03', label: 'Sales stats (100 performances)', pathname: '/admin/stats', token: adminToken, concurrency: 10, perWorker: 3, warmup: 3 }),
    await benchEndpoint({ id: 'Q-04', label: 'Buyer order list', pathname: '/orders?page_size=20', token: buyerToken }),
    await benchEndpoint({ id: 'Q-05', label: 'Public event list', pathname: '/events?page_size=20', token: null }),
    await benchEndpoint({ id: 'Q-06', label: 'Payment exceptions (9.5k attempts + 8k notices)', pathname: '/admin/payments/exceptions?page=1&page_size=20', token: adminToken, concurrency: 15, perWorker: 5, warmup: 5 }),
    await benchEndpoint({ id: 'Q-07', label: 'Admin performances + HK date range', pathname: `/admin/performances?date_from=${dateRange.perfFrom}&date_to=${dateRange.perfTo}&page_size=20`, token: adminToken, concurrency: 15, perWorker: 5, warmup: 5 }),
    await benchEndpoint({ id: 'Q-08', label: 'Admin orders + HK date range', pathname: `/admin/orders?status=PAID&date_from=${dateRange.perfFrom}&date_to=${dateRange.perfTo}&page_size=20`, token: adminToken, concurrency: 15, perWorker: 5, warmup: 5 }),
    await benchEndpoint({ id: 'Q-09', label: 'Audit logs + HK date range', pathname: `/admin/audit-logs?date_from=${dateRange.todayHk}&date_to=${dateRange.todayHk}&page_size=20`, token: adminToken, concurrency: 15, perWorker: 5, warmup: 5 }),
  ];

  const concurrency = [
    await benchConcurrentReservations(),
    await benchConcurrentCheckin(adminToken),
  ];

  const dbInfo = await withDb(async (conn) => {
    const [v] = await conn.query('SELECT VERSION() AS version, @@innodb_buffer_pool_size AS buffer_pool');
    const [idx] = await conn.query(
      `SELECT TABLE_NAME, INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns, NON_UNIQUE
         FROM information_schema.statistics
        WHERE TABLE_SCHEMA = ?
        GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE
        ORDER BY TABLE_NAME, INDEX_NAME`,
      [DB]
    );
    return { version: v[0].version, buffer_pool: Number(v[0].buffer_pool), index_count: idx.length, indexes: idx };
  });

  const report = {
    phase: PHASE,
    captured_at: new Date().toISOString(),
    db: dbInfo,
    date_range: dateRange,
    queries,
    concurrency,
  };

  const outPath = path.join(OUT, `plan-a-${PHASE}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\n=== Plan A Benchmark [${PHASE}] ===`);
  for (const q of queries) {
    console.log(`  ${q.id} ${q.label}: avg=${q.latency_ms.avg_ms}ms p50=${q.latency_ms.p50_ms}ms p95=${q.latency_ms.p95_ms}ms rps=${q.throughput_rps} err=${q.errors}`);
  }
  for (const c of concurrency) {
    console.log(`  ${c.id} ${c.label}: avg=${c.latency_ms.avg_ms}ms p50=${c.latency_ms.p50_ms}ms p95=${c.latency_ms.p95_ms}ms wall=${c.wall_ms}ms rps=${c.throughput_rps} ok=${c.succeeded}/${c.concurrency} err=${c.errors}`);
  }
  console.log(`Saved: ${outPath}`);
}

main().catch((err) => {
  console.error('[FAIL]', err.stack || err.message);
  process.exit(1);
});

> **Language:** English | [中文版](zh/database-optimization-efficiency_almost.md)

# Database Optimization Summary

This document lists each database optimization by item: the problem observed, the change applied, and the measured result. All changes keep the existing 17 tables and 122 business columns unchanged so existing seed data, scripts, and API contracts remain compatible. See [schema.sql](../database/schema.sql) and [v1.2_to_v1.2.1_plan_a.sql](../database/migrations/v1.2_to_v1.2.1_plan_a.sql).

---

## 1. Prevent Session Seats from Referencing Another Performance's Price Tier

- **Problem**: `session_seats` stores both `performance_id` and `tier_id`. With only a single-column foreign key on `tier_id`, the database verified that the tier existed, not that it belonged to the same performance.
- **Improvement**: Added a composite unique key `(performance_id, tier_id)` on `price_tiers` and a matching composite foreign key on `session_seats`:
  ```sql
  FOREIGN KEY (performance_id, tier_id)
    REFERENCES price_tiers (performance_id, tier_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
  ```
- **Measured Result**: `database/validate_db.py` verifies that inserting a `session_seats` row with a `tier_id` from a different performance is rejected directly by InnoDB (36/36 constraint checks pass).

---

## 2. Enforce At Most One Pending Payment Attempt per Order

- **Problem**: An order may have multiple historical `FAILED` payment attempts, but at most one `PENDING` attempt at a time. A plain `UNIQUE (order_id, result)` index would block multiple `FAILED` retries.
- **Improvement**: Added a stored generated helper column `pending_order_id` with a unique index on `payment_attempts` (excluded from business-column counts by `check_fields.py`):
  ```sql
  pending_order_id BIGINT AS (
    CASE WHEN result = 'PENDING' THEN order_id ELSE NULL END
  ) STORED,
  CONSTRAINT uk_payment_attempts_pending UNIQUE (pending_order_id)
  ```
  `PENDING` rows carry `order_id` and enforce uniqueness; `SUCCEEDED` and `FAILED` rows evaluate to `NULL`, allowing multiple historical rows.
- **Measured Result**: `database/validate_db.py` confirms a second `PENDING` payment attempt for the same order is rejected at the database level, while `database/check_fields.py` still passes with 17 tables / 122 business columns unchanged.

---

## 3. Enable Index Range Scans for Hong Kong Date Filters

- **Problem**: Seven queries filtered by Hong Kong calendar dates using a function expression on the indexed timestamp column:
  ```sql
  WHERE DATE(p.starts_at + INTERVAL 8 HOUR) >= '2026-11-29'
    AND DATE(p.starts_at + INTERVAL 8 HOUR) <= '2026-11-30'
  ```
  Wrapping the column prevented index range lookups.
- **Improvement**: Added `server/src/lib/date-range.js` to convert Hong Kong `YYYY-MM-DD` dates into exact UTC half-open bounds, plus indexes on `performances (starts_at, performance_id)` and `checkins (checked_in_at, checkin_id)`:
  ```sql
  WHERE p.starts_at >= '2026-11-28 16:00:00.000'
    AND p.starts_at <  '2026-11-30 16:00:00.000'
  ```
- **Measured Result**: `EXPLAIN` confirms `type = range` on `idx_performances_starts`. Admin order date-range filtering (`Q-08`) dropped from `33.83ms` avg / `46.06ms` P95 to **`7.49ms` avg / `9.97ms` P95** (~4.5x faster).

---

## 4. Accelerate Paginated Admin Order Search

- **Problem**: Querying `GET /admin/orders?status=PAID&page_size=20` joined five tables (`orders`, `users`, `performances`, `events`, `venues`) before applying `LIMIT 20`. Because `venues` and `events` are tiny, MariaDB started the join from those tables, joined all 6,000 `PAID` orders into a temporary table, and ran a filesort before keeping only 20 rows. `COUNT(*)` also joined all five tables unnecessarily.
- **Improvement**:
  1. Added `idx_orders_status_created (status, created_at, order_id)` on `orders`.
  2. Rewrote `adminOrders` to select only the current page's 20 `order_id`s from `orders` (joining `users` or `performances` only when keyword or date filters require them), then join display columns by primary key for those 20 rows.
  3. Removed redundant joins from the `COUNT(*)` query when no filter references those tables.
- **Measured Result**: `EXPLAIN` shows `Using where; Using index` with no temporary table or filesort on the inner page query. Against 10,000 orders (`ticketing_bench`):
  - 50 concurrency (`scripts/benchmark.js`): avg `526.74ms` → **`26.63ms`**, P95 `590.31ms` → **`33.51ms`** (~19.8x faster).
  - 25 concurrency (`scripts/benchmark_plan_a.js`): throughput `83.5 RPS` → **`1,663.0 RPS`**.

---

## 5. Replace Correlated Subqueries in Per-Performance Sales Statistics

- **Problem**: `GET /admin/stats` executed 9 correlated subqueries per performance (~900 subquery executions across 100 performances, scanning `session_seats` 400 times), performed a full table scan (`type = ALL`) on `tickets` (11,209 rows), and classified late refunds via runtime string `CONCAT`/`LIKE`.
- **Improvement**:
  1. Rewrote `salesStats` into five single-pass grouped derived tables joined once on `performance_id`.
  2. Extended covering indexes: `session_seats (performance_id, session_seat_status, tier_id)`, `orders (performance_id, status, total_amount)`, `tickets (status, order_item_id)`, and `refunds (status, order_id, is_late_refund, amount)`.
  3. Added stored generated column `refunds.is_late_refund` so late/excess refunds are indexed instead of matched with string patterns on every scan.
- **Measured Result**: All five statistical aggregations run with `Using index`. Across 100 performances / 20,000 seats (`Q-03`):
  - 10 concurrency: avg `260.05ms` → **`73.15ms`**, P95 `303.44ms` → **`86.75ms`** (~3.6x faster), throughput `37.4 RPS` → **`102.0 RPS`**.
  - 50 concurrency: avg `1135.01ms` → **`465.72ms`**, P95 `1259.81ms` → **`783.04ms`**.

---

## 6. Push Payment Exceptions Filtering and Pagination into SQL

- **Problem**: `GET /admin/payments/exceptions` loaded every row from `payment_attempts` (9,500 rows) and `payment_notifications` (8,000 rows) into Node.js memory with no `WHERE` clause, then filtered, sorted, and sliced the page in JavaScript.
- **Improvement**:
  1. Added indexes `payment_attempts (handling_category, created_at)`, `payment_attempts (result, created_at)`, and `payment_notifications (processed_result, received_at, notice_id)`.
  2. Rewrote `paymentExceptions` into indexed `UNION ALL` branches with SQL `WHERE`, `ORDER BY ... LIMIT ? OFFSET ?`, and indexed `COUNT(*)`.
- **Measured Result**: Only matching exception rows are scanned. `Q-06` dropped from `215.77ms` avg / `295.59ms` P95 (`65.7 RPS`) to **`17.77ms` avg / `38.19ms` P95 (`734.4 RPS`)** (~12.1x faster).

---

## 7. Reduce Per-Request Authentication and Order Ownership Queries

- **Problem**: Every authenticated request ran two sequential database queries (`users` then `role_assignments`). `getOrderForViewer` also executed five queries to load the full order before verifying whether the caller owned it.
- **Improvement**:
  1. Combined authentication into a single `LEFT JOIN` query backed by `idx_role_assignments_user_active (user_id, revoked_at, role, performance_id)`.
  2. Moved the ownership check in `getOrderForViewer` ahead of `loadOrder`.
- **Measured Result**: Cuts one database round-trip from every authenticated request (`EXPLAIN`: `users PRIMARY` + `role_assignments Using index`), and rejects unauthorized order lookups with a single primary-key check.

---

## 8. Remove Single-Row Write Lock Bottlenecks on Concurrent Reservations and Check-ins

- **Problem**:
  1. Both `createOrder` and `checkin` locked the `performances` row with `FOR UPDATE` (exclusive lock), serializing concurrent buyers reserving *different* seats and concurrent gate checkers verifying *different* tickets for the same performance.
  2. `createOrder` ran a global expired-order sweep before every booking and updated each selected seat in a separate SQL loop.
- **Improvement**:
  1. Downgraded the `performances` read lock in `createOrder` and `checkin` to `LOCK IN SHARE MODE` (compatible across concurrent buyers/checkers, still mutually exclusive with admin `FOR UPDATE` mutations).
  2. Removed the redundant `JOIN performances` inside `checkin`'s `FOR UPDATE` ticket query (preventing `S -> X` lock-upgrade deadlocks under concurrent check-ins), wrapped `checkin` and `createOrder` in `retryTransaction`, and ordered seat locks by `session_seat_id ASC`.
  3. Replaced the global expiry sweep on `createOrder` with `expireTargetedForOrder` (inspecting only the caller's pending order and the requested seats via `orders.expires_at`), and consolidated per-seat updates into one batch conditional `UPDATE` with an `affectedRows` check.
- **Measured Result**:
  - 50 concurrent distinct-seat reservations on performance 1 (`C-01`): P95 `95.88ms` → **`72.63ms`**, wall time `98.93ms` → **`76.48ms`**, throughput `505.4 RPS` → **`653.7 RPS`** (50/50 succeeded).
  - 20 concurrent distinct-ticket check-ins on the same performance (`C-02`): P95 `19.89ms` → **`9.58ms`**, wall time `21.08ms` → **`10.46ms`**, throughput `948.8 RPS` → **`1,912.0 RPS`** (20/20 succeeded, zero deadlocks).
  - `AC-06` (100 concurrent buyers for 1 last seat), `AC-18` (concurrent check-in of the same ticket), `transaction_races.js`, and read-only `inventory_consistency_check.cjs` all pass with zero anomalies.

---

## Summary Table

| Item | Change | Measured Result |
|---|---|---|
| Same-performance price tier | Composite unique key + composite FK on `session_seats` | Cross-performance tier bindings rejected by InnoDB |
| Single `PENDING` payment per order | Stored generated column `pending_order_id` + unique index | Duplicate `PENDING` attempts rejected; 122 business columns unchanged |
| Hong Kong date filters | UTC half-open bounds + `starts_at`/`checked_in_at` indexes | `Q-08` avg latency **-77.9%** (~4.5x faster) |
| Paginated admin orders | Covering index + deferred join + minimal `COUNT(*)` | `Q-02` 50c P95 **-94.3%** (~19.8x faster) |
| Per-performance sales stats | Pre-aggregated derived tables + covering indexes + `is_late_refund` | `Q-03` 10c avg **-71.9%** (~3.6x faster) |
| Payment exceptions list | Indexed SQL `UNION ALL` + SQL `LIMIT`/`COUNT` | `Q-06` avg **-91.8%** (~12.1x faster) |
| Auth & order access check | Single `LEFT JOIN` auth query + authorize-before-load | 1 fewer DB round-trip per authenticated request |
| Concurrent booking & check-in | `LOCK IN SHARE MODE` + deadlock-free ticket lock + batch update | `C-01` P95 **-24.2%**; `C-02` P95 **-51.8%** (+101.5% RPS) |

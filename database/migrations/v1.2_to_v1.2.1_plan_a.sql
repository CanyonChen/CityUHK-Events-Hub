-- ============================================================
-- Migration: v1.2 -> v1.2.1 (Plan A: strict 17-table / 122 business-column compatibility)
-- Target: MySQL 8.0+ / MariaDB 10.4+ (InnoDB)
-- Safe to run on an existing v1.2 database; uses stored procedure guards for idempotency.
-- ============================================================

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

DROP PROCEDURE IF EXISTS _apply_plan_a_v1_2_1;

DELIMITER $$
CREATE PROCEDURE _apply_plan_a_v1_2_1()
BEGIN
  -- 1. performances: SARGable start-time range index
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'performances' AND index_name = 'idx_performances_starts'
  ) THEN
    ALTER TABLE performances ADD INDEX idx_performances_starts (starts_at, performance_id);
  END IF;

  -- 2. role_assignments: covering index for auth & checker authorization
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'role_assignments' AND index_name = 'idx_role_assignments_user_active'
  ) THEN
    ALTER TABLE role_assignments ADD INDEX idx_role_assignments_user_active (user_id, revoked_at, role, performance_id);
  END IF;

  -- 3. price_tiers: composite unique target for session_seats cross-table FK
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'price_tiers' AND index_name = 'uk_price_tiers_perf_tier'
  ) THEN
    ALTER TABLE price_tiers ADD CONSTRAINT uk_price_tiers_perf_tier UNIQUE (performance_id, tier_id);
  END IF;

  -- 4. orders: covering performance-stats index + status-ordered pagination index
  IF EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'orders' AND index_name = 'idx_orders_performance'
     GROUP BY index_name HAVING COUNT(*) < 3
  ) THEN
    ALTER TABLE orders
      DROP INDEX idx_orders_performance,
      ADD INDEX idx_orders_performance (performance_id, status, total_amount);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'orders' AND index_name = 'idx_orders_status_created'
  ) THEN
    ALTER TABLE orders ADD INDEX idx_orders_status_created (status, created_at, order_id);
  END IF;

  -- 5. session_seats: composite FK enforcing same-performance tier + upgraded covering status index
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE() AND table_name = 'session_seats' AND constraint_name = 'fk_session_seats_perf_tier'
  ) THEN
    ALTER TABLE session_seats
      ADD CONSTRAINT fk_session_seats_perf_tier
      FOREIGN KEY (performance_id, tier_id) REFERENCES price_tiers (performance_id, tier_id)
      ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'session_seats' AND index_name = 'idx_session_seats_status'
     GROUP BY index_name HAVING COUNT(*) < 3
  ) THEN
    ALTER TABLE session_seats
      DROP INDEX idx_session_seats_status,
      ADD INDEX idx_session_seats_status (performance_id, session_seat_status, tier_id);
  END IF;

  -- 6. order_items: reverse covering lookup (session_seat_id, order_id)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'order_items' AND index_name = 'idx_order_items_seat_order'
  ) THEN
    ALTER TABLE order_items ADD INDEX idx_order_items_seat_order (session_seat_id, order_id);
  END IF;

  -- 7. payment_attempts: generated column enforcing <=1 PENDING attempt per order + exception indexes
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'payment_attempts' AND column_name = 'pending_order_id'
  ) THEN
    ALTER TABLE payment_attempts
      ADD COLUMN pending_order_id BIGINT AS (CASE WHEN result = 'PENDING' THEN order_id ELSE NULL END) STORED
        COMMENT 'Implementation helper column: ensures at most one PENDING payment attempt per order',
      ADD CONSTRAINT uk_payment_attempts_pending UNIQUE (pending_order_id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'payment_attempts' AND index_name = 'idx_payment_attempts_result'
     GROUP BY index_name HAVING COUNT(*) < 2
  ) THEN
    ALTER TABLE payment_attempts
      DROP INDEX idx_payment_attempts_result,
      ADD INDEX idx_payment_attempts_result (result, created_at);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'payment_attempts' AND index_name = 'idx_payment_attempts_handling'
  ) THEN
    ALTER TABLE payment_attempts ADD INDEX idx_payment_attempts_handling (handling_category, created_at);
  END IF;

  -- 8. payment_notifications: compound result + receive time index
  IF EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'payment_notifications' AND index_name = 'idx_payment_notifications_result'
     GROUP BY index_name HAVING COUNT(*) < 3
  ) THEN
    ALTER TABLE payment_notifications
      DROP INDEX idx_payment_notifications_result,
      ADD INDEX idx_payment_notifications_result (processed_result, received_at, notice_id);
  END IF;

  -- 9. tickets: covering index for salesStats active-ticket aggregation + checkins time index
  IF EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'tickets' AND index_name = 'idx_tickets_status'
     GROUP BY index_name HAVING COUNT(*) < 2
  ) THEN
    ALTER TABLE tickets
      DROP INDEX idx_tickets_status,
      ADD INDEX idx_tickets_status (status, order_item_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'checkins' AND index_name = 'idx_checkins_time'
  ) THEN
    ALTER TABLE checkins ADD INDEX idx_checkins_time (checked_in_at, checkin_id);
  END IF;

  -- 10. refunds: generated column for late/excess refund indexing + composite indexes
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'refunds' AND column_name = 'is_late_refund'
  ) THEN
    ALTER TABLE refunds
      ADD COLUMN is_late_refund TINYINT(1) AS (
        CASE
          WHEN idempotency_key = CONCAT('late-', payment_attempt_id)
            OR idempotency_key LIKE CONCAT('late-', payment_attempt_id, ':retry:%')
          THEN 1 ELSE 0
        END
      ) STORED COMMENT 'Implementation helper column: flags server-generated late/excess payment refunds for indexed reporting';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'refunds' AND index_name = 'idx_refunds_attempt_status'
  ) THEN
    ALTER TABLE refunds ADD INDEX idx_refunds_attempt_status (payment_attempt_id, status, amount);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'refunds' AND index_name = 'idx_refunds_status_order_late'
  ) THEN
    ALTER TABLE refunds ADD INDEX idx_refunds_status_order_late (status, order_id, is_late_refund, amount);
  END IF;

  -- 11. audit_logs: action + log_id index for latest reconciliation run lookup
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'audit_logs' AND index_name = 'idx_audit_action_id'
  ) THEN
    ALTER TABLE audit_logs ADD INDEX idx_audit_action_id (action, log_id);
  END IF;
END$$
DELIMITER ;

CALL _apply_plan_a_v1_2_1();
DROP PROCEDURE IF EXISTS _apply_plan_a_v1_2_1;

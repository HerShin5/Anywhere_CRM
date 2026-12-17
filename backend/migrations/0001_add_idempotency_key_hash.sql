-- 目的：订单创建 / 记回款幂等键落库，进程重启后同键重发仍能认回原记录。
-- 关联：2026-12-17 后端深挖第二批（fix/backend-deep2-20261217）。
--       当前代码先用进程内登记表（backend/src/idempotency-registry.ts），
--       本迁移待后端迁移运行器落地后执行，执行后代码再改读这两列；
--       在此之前不要手工在生产执行后指望代码自动生效。
-- 影响表：orders、payment_records 各加一列 + 一个索引（expand，只加不删）。
-- 回填：不需要，存量行空串 = 没带幂等键。
-- 锁表/耗时：两张业务表行数小，加列+索引秒级；仍按规范先备份再执行。
-- 回滚：forward-fix 新迁移删列，或恢复备份（见 docs/schema-migrations.md 3.4）。
-- 可重入：每步先查 information_schema，失败重跑安全。

SET @db := DATABASE();

SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'idempotency_key_hash');
SET @sql := IF(@exists = 0,
  'ALTER TABLE orders ADD COLUMN idempotency_key_hash VARCHAR(160) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'payment_records' AND COLUMN_NAME = 'idempotency_key_hash');
SET @sql := IF(@exists = 0,
  'ALTER TABLE payment_records ADD COLUMN idempotency_key_hash VARCHAR(160) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exists := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_idempotency');
SET @sql := IF(@exists = 0,
  'ALTER TABLE orders ADD INDEX idx_orders_idempotency (team_id, created_by, idempotency_key_hash)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exists := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'payment_records' AND INDEX_NAME = 'idx_payment_records_idempotency');
SET @sql := IF(@exists = 0,
  'ALTER TABLE payment_records ADD INDEX idx_payment_records_idempotency (team_id, recorded_by, idempotency_key_hash)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

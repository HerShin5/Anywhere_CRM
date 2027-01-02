-- 目的：Exa 联网搜索 Key 页面配置入口，超管在 AI 配置页填存、加密落团队设置。
-- 关联：2027-01-02 Exa Key 页面配置（feat/exa-key-page-config，合并 c0db77c）。
--       生产库已于 c0db77c 部署时加好此列；本文件为正式迁移记录，
--       迁移运行器落地后对未加列的库执行，代码已读此列、部署新版前须先执行本迁移。
-- 影响表：team_system_settings 加一列（expand，只加不删）。
-- 回填：不需要，存量行 NULL = 页面未配 Key（回退服务器环境变量 EXA_API_KEY）。
-- 锁表/耗时：小表加列秒级；仍按规范先备份再执行。
-- 回滚：forward-fix 新迁移删列，或恢复备份（见 docs/schema-migrations.md 3.4）。
-- 可重入：先查 information_schema，失败重跑安全。

SET @db := DATABASE();

SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'team_system_settings' AND COLUMN_NAME = 'exa_api_key_encrypted');
SET @sql := IF(@exists = 0,
  'ALTER TABLE team_system_settings ADD COLUMN exa_api_key_encrypted TEXT',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

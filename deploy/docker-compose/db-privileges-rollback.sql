-- DB 最小权限回滚：恢复到收紧前现状（2026-12-16 安全深挖剩余项）
--
-- 正常路径请用 ./db-privileges.sh rollback，本文件是等价 SQL 版（root 执行）。
-- 回滚后还需：deploy.env 的 CRM_SCHEMA_ENSURE 改回 true 并重启 backend；
-- *-migrate 容器在重新 apply 前会因迁移账号不存在而连不上库
-- （或临时删掉其 mysql_migration_password secret 让入口脚本回落运行时账号）。

REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'anywhere_crm_app'@'%';
GRANT ALL PRIVILEGES ON `anywhere_crm_prod`.* TO 'anywhere_crm_app'@'%';
DROP USER IF EXISTS 'anywhere_crm_migrate'@'%';
FLUSH PRIVILEGES;

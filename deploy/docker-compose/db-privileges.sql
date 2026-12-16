-- DB 账号最小权限：授权清单（2026-12-16 安全深挖剩余项）
--
-- 正常路径请用同目录 db-privileges.sh（自动读 secret、幂等、可回滚），
-- 本文件是同一清单的 SQL 版，供手动执行/审查。执行前把两个密码占位符
-- 换成 $SECRETS_DIR/mysql_password 与 mysql_migration_password 的内容，
-- 用 root 连接执行；不要把换好密码的版本提交回仓库。
--
-- 权限依据（全仓核查）：
--   运行时 DML：SELECT/INSERT/UPDATE/DELETE（业务 + mysqldump 备份 + 导入）。
--   运行时 DDL（第一阶段）：backend 启动 ensure 与备份/导入 ensure 任务表需要
--     CREATE（建表）、ALTER（补列/改列/删索引）、INDEX（建索引）、
--     REFERENCES（建带外键的表）。CREATE TABLE IF NOT EXISTS 即使表已存在
--     也要求 CREATE 权限，所以第一阶段不能去掉。
--   SHOW VIEW：只读元数据，mysqldump 备份识别视图用。
--   不给：DROP（无删表/截断代码，RENAME 只在迁移）、GRANT OPTION、FILE、
--     SUPER、PROCESS、RELOAD、LOCK TABLES（备份 --single-transaction
--     --skip-lock-tables）、TRIGGER/EVENT（应用不建，备份已 --skip-*）、
--     跨库与全局权限。
--   迁移账号多 DROP：RENAME TABLE（旧表改名）与迁移清理需要；
--     密码 secret 只挂 *-migrate 容器。
--
-- 第二阶段（CRM_SCHEMA_ENSURE=false 且迁移账号跑过 backend-migrate 后）：
--   运行时再去掉 CREATE/ALTER/INDEX/REFERENCES，只剩纯 DML + SHOW VIEW，
--   见文件末尾注释段。db-privileges.sh phase2 会做前置检查，优先用脚本。

CREATE USER IF NOT EXISTS 'anywhere_crm_app'@'%' IDENTIFIED BY '__RUNTIME_PASSWORD__';
ALTER USER 'anywhere_crm_app'@'%' IDENTIFIED BY '__RUNTIME_PASSWORD__';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'anywhere_crm_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, SHOW VIEW
  ON `anywhere_crm_prod`.* TO 'anywhere_crm_app'@'%';

CREATE USER IF NOT EXISTS 'anywhere_crm_migrate'@'%' IDENTIFIED BY '__MIGRATION_PASSWORD__';
ALTER USER 'anywhere_crm_migrate'@'%' IDENTIFIED BY '__MIGRATION_PASSWORD__';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'anywhere_crm_migrate'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, DROP, SHOW VIEW
  ON `anywhere_crm_prod`.* TO 'anywhere_crm_migrate'@'%';

FLUSH PRIVILEGES;

-- 第二阶段（手动版，与 db-privileges.sh phase2 等价）：
-- REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'anywhere_crm_app'@'%';
-- GRANT SELECT, INSERT, UPDATE, DELETE, SHOW VIEW
--   ON `anywhere_crm_prod`.* TO 'anywhere_crm_app'@'%';
-- FLUSH PRIVILEGES;

/**
 * 运行时 schema ensure 开关（DB 最小权限双账号的第二阶段）。
 *
 * 默认开启：backend 启动时跑 ensureSchema 等一串 CREATE/ALTER 补齐表结构，
 * 因此运行时 DB 账号需要 CREATE/ALTER/INDEX/REFERENCES（第一阶段收紧版）。
 *
 * 设 CRM_SCHEMA_ENSURE=false 后，运行时不再执行任何 DDL，表结构完全由
 * 部署时的 backend-migrate（迁移账号）负责，运行时账号可收紧到纯 DML
 * （见 deploy/docker-compose/db-privileges.sh phase2）。
 * 前置条件：翻开关前必须先用迁移账号跑过一遍 backend-migrate，
 * 否则缺表/缺列会在业务请求时才报错，而不是启动时。
 */
export function schemaEnsureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.CRM_SCHEMA_ENSURE?.trim().toLowerCase();
  if (!raw) return true;
  return raw !== "false" && raw !== "0" && raw !== "off" && raw !== "no";
}

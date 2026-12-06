import type mysql from "mysql2/promise";

const CORE_TENANT_TABLES = ["customers", "leads", "deals"] as const;

async function columnExists(pool: mysql.Pool, table: string, column: string) {
  const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`, [table, column]);
  return Number((rows as Array<{ count: number }>)[0]?.count || 0) > 0;
}

async function indexExists(pool: mysql.Pool, table: string, index: string) {
  const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`, [table, index]);
  return Number((rows as Array<{ count: number }>)[0]?.count || 0) > 0;
}

export async function ensureIamBusinessTenantProjection(pool: mysql.Pool) {
  for (const table of CORE_TENANT_TABLES) {
    if (!await columnExists(pool, table, "tenant_id")) {
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN tenant_id VARCHAR(64) GENERATED ALWAYS AS (team_id) STORED AFTER team_id`);
    } else {
      const [columnRows] = await pool.query(`SELECT EXTRA FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = 'tenant_id'`, [table]);
      if (!String((columnRows as Array<{ EXTRA: string }>)[0]?.EXTRA || "").includes("STORED GENERATED")) {
        await pool.query(`ALTER TABLE \`${table}\` MODIFY COLUMN tenant_id VARCHAR(64) GENERATED ALWAYS AS (team_id) STORED`);
      }
    }
    if (!await indexExists(pool, table, `idx_${table}_tenant`)) {
      await pool.query(`ALTER TABLE \`${table}\` ADD INDEX \`idx_${table}_tenant\` (tenant_id)`);
    }
    // A generated column keeps the legacy team_id dual-write compatible without
    // requiring SUPER/TRIGGER privileges on managed MySQL services.
    // 单租户自用：owner 的 teamId 是 "all"（种子账号的团队），tenants 表里没有这条记录，
    // 但它是合法的本公司归属，不能算无效——否则后端启动直接 abort（2026-12-07 实测：
    // 用户新建的 1 条客户 team_id=all，重启后整个后端起不来）。只排除 "all"，其他
    // 为空或不在 tenants 表里的归属仍算无效。
    const [invalidRows] = await pool.query(`SELECT COUNT(*) AS count FROM \`${table}\` b LEFT JOIN tenants t ON t.id = b.tenant_id WHERE (b.tenant_id IS NULL OR b.tenant_id = '' OR t.id IS NULL) AND b.tenant_id <> 'all'`);
    const invalid = Number((invalidRows as Array<{ count: number }>)[0]?.count || 0);
    // 单租户自用：无效归属只记日志，不中止启动（2026-12-07：1 条旧客户 team_id 无效导致整个后端起不来，
    // CRM 完全不可用。数据问题事后修，服务不能停）。
    if (invalid) console.warn(`[iam-migration] ${table} 存在 ${invalid} 条无效租户归属，请事后修复（不中止启动）`);
  }
}

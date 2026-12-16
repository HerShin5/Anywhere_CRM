import type { Pool } from "mysql2/promise";
import { createHash } from "node:crypto";

/**
 * 止血修复第 1 件（续）：三个「模块级 Map 存业务数据」的 write-through 落库。
 *
 * ai-steward（执行记录/对话）、auto-search（搜客配置/运行/候选）、
 * file-center（文件分类/版本/关联）此前把业务数据放在模块级 Map 里，
 * 重启全丢。它们的服务函数是同步签名、路由直接调用，改成全异步
 * repository 会波及全部路由；这里用 write-through：
 * - 启动时（createMysqlStore）建表 + 把已落库记录灌回各模块 Map；
 * - 每次内存变更后把该条记录排进串行队列异步 upsert/delete，
 *   不阻塞请求，队列保证同一记录的多次变更按序落库；
 * - 内存模式（无 MySQL）时不注入 pool，行为与以前完全一致。
 *
 * 局限（如实说明）：write-through 是异步的，变更后进程立刻被杀、
 * 队列还没写完的那几条会丢；正常重启（先停流量再停进程）不受影响。
 * ai-steward 的 pendingConfirms（待确认令牌，含登录用户快照）是
 * 安全敏感的临时状态，故意不落库：重启后令牌失效、需重新发起，
 * 这是正确行为，不是数据丢失。
 *
 * 注册表模式避免循环依赖：各服务模块 import 本文件并注册自己的
 * loader，mysql-store 只 import 本文件调 init，不反向 import 服务
 * （ai-steward → server-core → mysql-store，直接 import 会成环）。
 */

export interface ModuleStateQueryExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface ModuleStateRecord {
  collection: string;
  recordId: string;
  teamId: string;
  payload: Record<string, unknown>;
}

type ModuleStateLoader = (
  load: (collection: string) => Promise<ModuleStateRecord[]>
) => Promise<void>;

let poolRef: ModuleStateQueryExecutor | null = null;
const loaders = new Map<string, ModuleStateLoader>();

let writeTail: Promise<unknown> = Promise.resolve();

/**
 * 大修第 3 件：module_state_records 本来就是逐条 write-through，
 * 再加一层未变更跳写——同一记录 payload 没变就不发 SQL。
 * 缓存只记本进程成功排队写入的哈希；重启后缓存为空，首次写入
 * 照常落库。删除时清缓存，删后重建同 id 不会被误跳过。
 */
const lastWrittenHash = new Map<string, string>();

function payloadHash(payloadJson: string): string {
  // SHA-256（2026-12-16 深挖）：djb2 32 位碰撞会让已变更记录被误判未变更
  // 而跳写、静默丢更新；跳写缓存只在本进程内，换算法无需迁移存量。
  return createHash("sha256").update(payloadJson).digest("hex");
}

function enqueueWrite(operation: () => Promise<void>): Promise<void> {
  const current = writeTail.then(operation);
  writeTail = current.catch(() => undefined);
  return current;
}

/** 测试/关停时等队列写完。 */
export function flushModuleStateWrites(): Promise<void> {
  return writeTail.then(() => undefined);
}

export function ensureModuleStateSchema(
  executor: ModuleStateQueryExecutor
): Promise<unknown> {
  return executor.query(`CREATE TABLE IF NOT EXISTS module_state_records (
    collection VARCHAR(64) NOT NULL,
    record_id VARCHAR(128) NOT NULL,
    team_id VARCHAR(128) NOT NULL DEFAULT '',
    payload_json JSON NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (collection, record_id),
    INDEX idx_module_state_collection_team(collection, team_id)
  )`);
}

async function loadCollection(
  collection: string
): Promise<ModuleStateRecord[]> {
  if (!poolRef) return [];
  const result = (await poolRef.query(
    "SELECT collection, record_id, team_id, payload_json FROM module_state_records WHERE collection = ? ORDER BY updated_at ASC, record_id ASC",
    [collection]
  )) as [Array<Record<string, unknown>>, unknown];
  const rows = Array.isArray(result[0]) ? result[0] : [];
  return rows.map((row) => ({
    collection: String(row.collection),
    recordId: String(row.record_id),
    teamId: String(row.team_id || ""),
    payload:
      typeof row.payload_json === "string"
        ? (JSON.parse(row.payload_json) as Record<string, unknown>)
        : { ...((row.payload_json as Record<string, unknown>) || {}) }
  }));
}

/**
 * 服务模块在顶层注册 loader。若 pool 已注入（模块被懒加载），
 * 立即执行一次加载；否则等 initModuleStatePersistence 统一执行。
 */
export function registerModuleStateLoader(
  name: string,
  loader: ModuleStateLoader
): void {
  loaders.set(name, loader);
  if (poolRef) {
    void loader(loadCollection).catch((error) => {
      console.error(`[module-state] ${name} 加载失败:`, error);
    });
  }
}

/** createMysqlStore 启动时调用：建表、注入 pool、灌回各模块 Map。 */
export async function initModuleStatePersistence(
  pool: Pool | ModuleStateQueryExecutor,
  options: { ensureSchema?: boolean } = {}
): Promise<void> {
  // CRM_SCHEMA_ENSURE=false（运行时纯 DML 账号）时跳过建表，只注入 pool + 加载；
  // 表由部署时 backend-migrate（迁移账号）建好。
  if (options.ensureSchema !== false) await ensureModuleStateSchema(pool);
  poolRef = pool;
  for (const [name, loader] of loaders) {
    try {
      await loader(loadCollection);
    } catch (error) {
      // 单个模块加载失败不能拖垮整个 store 启动；该模块退化为
      // 本次运行内存模式并留日志，DB 里的数据不动。
      console.error(`[module-state] ${name} 加载失败，本次运行退化为内存模式:`, error);
    }
  }
}

/** 仅供测试注入假 pool / 复位。 */
export function setModuleStatePoolForTest(
  pool: ModuleStateQueryExecutor | null
): void {
  poolRef = pool;
}

function mysqlNow(): string {
  return new Date().toISOString().slice(0, 23).replace("T", " ");
}

/**
 * write-through 一条记录。stripFields 里的字段不进 payload
 * （如 ai-steward 执行记录的 confirmToken）。
 * 无 pool（内存模式）时直接返回，行为与改造前一致。
 */
export function persistModuleRecord(
  collection: string,
  recordId: string,
  teamId: string,
  payload: Record<string, unknown>,
  stripFields: string[] = []
): void {
  if (!poolRef) return;
  const pool = poolRef;
  const clean: Record<string, unknown> = { ...payload };
  for (const field of stripFields) delete clean[field];
  const payloadJson = JSON.stringify(clean);
  const cacheKey = `${collection}\u0001${recordId}\u0001${teamId}`;
  const hash = payloadHash(payloadJson);
  if (lastWrittenHash.get(cacheKey) === hash) return;
  lastWrittenHash.set(cacheKey, hash);
  void enqueueWrite(async () => {
    await pool.query(
      `INSERT INTO module_state_records (collection, record_id, team_id, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE team_id = VALUES(team_id), payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
      [collection, recordId, teamId, payloadJson, mysqlNow()]
    );
  }).catch((error) => {
    // 写失败清跳写缓存，下次同内容 persist 能重试，不假装已落库。
    if (lastWrittenHash.get(cacheKey) === hash) {
      lastWrittenHash.delete(cacheKey);
    }
    console.error(`[module-state] ${collection}/${recordId} 落库失败:`, error);
  });
}

export function deleteModuleRecord(
  collection: string,
  recordId: string
): void {
  for (const key of [...lastWrittenHash.keys()]) {
    if (key.startsWith(`${collection}\u0001${recordId}\u0001`)) {
      lastWrittenHash.delete(key);
    }
  }
  if (!poolRef) return;
  const pool = poolRef;
  void enqueueWrite(async () => {
    await pool.query(
      "DELETE FROM module_state_records WHERE collection = ? AND record_id = ?",
      [collection, recordId]
    );
  }).catch((error) => {
    console.error(`[module-state] ${collection}/${recordId} 删除落库失败:`, error);
  });
}

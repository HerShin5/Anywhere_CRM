import {
  decryptStoreSecret,
  encryptStoreSecret
} from "./credential-security.js";
import type { IncrementalPersistence } from "./incremental-persistence.js";

/**
 * 止血修复第 1 件：13 类「只存内存、重启就丢」集合的 MySQL 落库。
 *
 * 背景：teams / dailyReportPushConfigs / translationHistory /
 * translationPreferences / mailTemplates / emailClickEvents / mcpApiKeys /
 * mcpToolCallLogs / independentSites / sitePages / siteInquiries /
 * siteVisits / siteOrderSyncs 此前在 MySQL 模式下初始化为 [] 且不在
 * persistAll 覆盖内，进程一重启数据全没（独立站、MCP 密钥、邮件模板、
 * 团队、日报推送配置、翻译历史等）。
 *
 * 落库形态：每类一张专表（id / team_id / owner_id 索引列 + payload_json
 * 整行快照），与 sales_training_runs 的 run_json、独立站超搜的
 * mission_json 先例一致。选 JSON 快照而不是逐字段拆列的原因：
 * - 这 13 类字段多、含大文本（模板正文、页面正文、翻译原文），逐列拆
 *   容易漏字段或被 VARCHAR 长度截断；快照保证重启后字段原样回来。
 * - persistAll 本来就是全表重写语义，快照表同样 DELETE + INSERT，
 *   行为与现有集合完全一致，不引入新的同步模型。
 *
 * 密钥类字段绝不进 payload 明文：
 * - dailyReportPushConfigs.webhookUrl、independentSites.webhookSecret
 *   从 payload 剥出，单独加密存 secret_encrypted 列（AES-256-GCM，
 *   见 credential-security.encryptStoreSecret），加载时解密回填。
 * - mcpApiKeys.keyHash 本来就是 scrypt 哈希、明文永不入库，随 payload
 *   落库不新增风险；independentSites.publicKey 按设计是公开标识。
 */

export interface MemoryCollectionDef {
  /** CrmStore 上的字段名 */
  storeKey: string;
  table: string;
  /** 需要剥出 payload 加密落库的字段名（无则 undefined） */
  secretField?: string;
  /** 加密 AAD 用途标识 */
  secretKind?: string;
}

export const MEMORY_COLLECTIONS: MemoryCollectionDef[] = [
  { storeKey: "teams", table: "teams" },
  {
    storeKey: "dailyReportPushConfigs",
    table: "daily_report_push_configs",
    secretField: "webhookUrl",
    secretKind: "daily-report-webhook"
  },
  { storeKey: "translationHistory", table: "translation_history" },
  // 注意：translation_preferences 是老库已有的异构表（id/auto_translate/...，
  // 现行代码并不读写它），同名会让 CREATE IF NOT EXISTS 跳过建表、随后查
  // team_id 直接崩启动（2026-12-11 部署实测）。新集合表改名避开，老表不动。
  { storeKey: "translationPreferences", table: "translation_preference_records" },
  { storeKey: "mailTemplates", table: "mail_templates" },
  { storeKey: "emailClickEvents", table: "email_click_events" },
  { storeKey: "mcpApiKeys", table: "mcp_api_keys" },
  { storeKey: "mcpToolCallLogs", table: "mcp_tool_call_logs" },
  {
    storeKey: "independentSites",
    table: "independent_sites",
    secretField: "webhookSecret",
    secretKind: "site-webhook-secret"
  },
  { storeKey: "sitePages", table: "site_pages" },
  { storeKey: "siteInquiries", table: "site_inquiries" },
  { storeKey: "siteVisits", table: "site_visits" },
  { storeKey: "siteOrderSyncs", table: "site_order_syncs" }
];

export interface CollectionQueryExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

type AnyRecord = Record<string, unknown>;

function recordId(item: AnyRecord): string {
  return String(item.id || "");
}

function recordTeamId(def: MemoryCollectionDef, item: AnyRecord): string {
  // teams 本身就是团队实体，没有 teamId 字段，团队 id 即归属。
  if (def.storeKey === "teams") return recordId(item);
  return String(item.teamId || "");
}

function recordOwnerId(item: AnyRecord): string {
  return String(item.ownerId || item.userId || item.createdBy || "");
}

function recordUpdatedAt(item: AnyRecord): string {
  const value = item.updatedAt || item.createdAt || item.clickedAt || "";
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  // MySQL DATETIME(3) 不接受 ISO 的 T/Z，统一转成 UTC 墙钟字符串；
  // 解析不了就用当前时间兜底（该列只作排序/排查用，payload 里有原文）。
  const date = Number.isFinite(parsed) ? new Date(parsed) : new Date();
  return date.toISOString().slice(0, 23).replace("T", " ");
}

export interface EncodedCollectionRow {
  id: string;
  teamId: string;
  ownerId: string;
  payloadJson: string;
  secretEncrypted: string;
  updatedAt: string;
}

export function encodeCollectionItem(
  def: MemoryCollectionDef,
  item: AnyRecord
): EncodedCollectionRow {
  const payload: AnyRecord = { ...item };
  let secretEncrypted = "";
  if (def.secretField) {
    const secret = payload[def.secretField];
    delete payload[def.secretField];
    if (typeof secret === "string" && secret) {
      secretEncrypted = encryptStoreSecret(
        {
          id: recordId(item),
          teamId: recordTeamId(def, item),
          kind: def.secretKind || def.storeKey
        },
        secret
      );
    }
  }
  return {
    id: recordId(item),
    teamId: recordTeamId(def, item),
    ownerId: recordOwnerId(item),
    payloadJson: JSON.stringify(payload),
    secretEncrypted,
    updatedAt: recordUpdatedAt(item)
  };
}

export function decodeCollectionRow(
  def: MemoryCollectionDef,
  row: AnyRecord
): AnyRecord {
  const rawPayload = row.payload_json;
  const payload: AnyRecord =
    typeof rawPayload === "string"
      ? (JSON.parse(rawPayload) as AnyRecord)
      : rawPayload && typeof rawPayload === "object"
        ? { ...(rawPayload as AnyRecord) }
        : {};
  if (def.secretField) {
    const secretEncrypted =
      typeof row.secret_encrypted === "string" ? row.secret_encrypted : "";
    payload[def.secretField] = secretEncrypted
      ? decryptStoreSecret(
          {
            id: String(row.id || payload.id || ""),
            teamId: String(row.team_id || payload.teamId || ""),
            kind: def.secretKind || def.storeKey
          },
          secretEncrypted
        )
      : "";
  }
  return payload;
}

export function memoryCollectionCreateTableSql(
  def: MemoryCollectionDef
): string {
  return `CREATE TABLE IF NOT EXISTS ${def.table} (
    id VARCHAR(128) PRIMARY KEY,
    team_id VARCHAR(128) NOT NULL DEFAULT '',
    owner_id VARCHAR(128) NOT NULL DEFAULT '',
    payload_json JSON NOT NULL,
    secret_encrypted TEXT,
    updated_at DATETIME(3) NOT NULL,
    INDEX idx_${def.table}_team(team_id, updated_at)
  )`;
}

export async function ensureMemoryCollectionsSchema(
  executor: CollectionQueryExecutor
): Promise<void> {
  for (const def of MEMORY_COLLECTIONS) {
    await executor.query(memoryCollectionCreateTableSql(def));
  }
}

const INSERT_CHUNK_SIZE = 200;

/**
 * 落库一类集合。调用方负责事务：persistAll 在同一事务里调用本函数。
 * 大修第 3 件：传入增量引擎时走快照 diff，只写变更行（删除只认
 * 基线/显式登记、空集合护栏同 replaceRows）；不传引擎时保持原
 * 全表重写语义（独立调用方/测试兼容）。
 */
const COLLECTION_COLUMNS =
  "(id,team_id,owner_id,payload_json,secret_encrypted,updated_at)";

function encodeCollectionRows(
  def: MemoryCollectionDef,
  items: AnyRecord[]
): unknown[][] {
  return items.map((item) => {
    const row = encodeCollectionItem(def, item);
    return [
      row.id,
      row.teamId,
      row.ownerId,
      row.payloadJson,
      row.secretEncrypted || null,
      row.updatedAt
    ];
  });
}

/**
 * 启动播种：用加载进内存的集合给增量引擎播基线（与 persist 同一套
 * 行编码，保证哈希可比），重启后第一次删除也能落库。
 */
export function seedMemoryCollectionBaseline(
  engine: IncrementalPersistence,
  def: MemoryCollectionDef,
  items: AnyRecord[]
): void {
  engine.seedBaseline(def.table, COLLECTION_COLUMNS, encodeCollectionRows(def, items));
}

export async function persistMemoryCollection(
  executor: CollectionQueryExecutor,
  def: MemoryCollectionDef,
  items: AnyRecord[],
  incremental?: {
    engine: IncrementalPersistence;
    explicitDeletedKeys?: Array<string | string[]>;
  }
): Promise<void> {
  if (incremental) {
    await incremental.engine.syncRows(
      executor,
      def.table,
      COLLECTION_COLUMNS,
      encodeCollectionRows(def, items),
      { explicitDeletedKeys: incremental.explicitDeletedKeys }
    );
    return;
  }
  await executor.query(`DELETE FROM ${def.table}`);
  for (let start = 0; start < items.length; start += INSERT_CHUNK_SIZE) {
    const chunk = items.slice(start, start + INSERT_CHUNK_SIZE);
    const rows = chunk.map((item) => encodeCollectionItem(def, item));
    const placeholders = rows.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
    const params = rows.flatMap((row) => [
      row.id,
      row.teamId,
      row.ownerId,
      row.payloadJson,
      row.secretEncrypted || null,
      row.updatedAt
    ]);
    await executor.query(
      `INSERT INTO ${def.table} (id, team_id, owner_id, payload_json, secret_encrypted, updated_at) VALUES ${placeholders}`,
      params
    );
  }
}

export async function loadMemoryCollection<T = AnyRecord>(
  executor: CollectionQueryExecutor,
  def: MemoryCollectionDef
): Promise<T[]> {
  const result = (await executor.query(
    `SELECT id, team_id, owner_id, payload_json, secret_encrypted, updated_at FROM ${def.table} ORDER BY updated_at ASC, id ASC`
  )) as [AnyRecord[], unknown] | AnyRecord[];
  const rows = (Array.isArray(result) && Array.isArray(result[0])
    ? result[0]
    : result) as AnyRecord[];
  return rows.map((row) => decodeCollectionRow(def, row) as T);
}

export function memoryCollectionDef(storeKey: string): MemoryCollectionDef {
  const def = MEMORY_COLLECTIONS.find((item) => item.storeKey === storeKey);
  if (!def) throw new Error(`未知的内存集合: ${storeKey}`);
  return def;
}

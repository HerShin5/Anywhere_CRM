import type mysql from "mysql2/promise";
import { getAppSetting, setAppSetting } from "./app-settings.js";

// 与 app-settings.ts 同模式：启动时由 mysql-store 把 pool 交进来，路由层不直接碰 pool。
let poolRef: mysql.Pool | null = null;

export function setTelegramPool(pool: mysql.Pool | null): void {
  poolRef = pool;
}

/** 内存模式兜底：没有 MySQL 时 update 先放内存（上限 100 条），不断线。 */
const memoryUpdates: Array<{ id: string; teamId: string; update: Record<string, unknown> }> = [];

// ---------------------------------------------------------------------------
// Telegram 留口子（2026-12-07，大哥要求：不用完整实现，只要留好接口和配置入口，
// 以后接的时候直接能用）。
//
// 已留好的口子：
//   1）配置：app_settings `telegram_config:{teamId}`（botToken / enabled / webhookSecret），
//      GET 接口永不回显 token；
//   2）数据库：telegram_updates 表（收到的原始 update 全量入库，待以后业务处理时消费），
//      customers.telegram_chat_id 字段（发消息要用的 chat id，建/改客户时可填）；
//   3）接口：GET/PUT /api/telegram/config、POST /api/telegram/test、
//      POST /api/telegram/webhook（收 update 入库）；
//   4）服务函数 sendTelegramMessage：现在明确报「尚未接入」，以后实现 Bot API 调用时
//      只改这一个函数，调用方（AI 自动回复、跟进提醒）不用改。
// 完整实现时要做的事（见 sendTelegramMessage 里的注释）：调 Bot API
// https://api.telegram.org/bot<token>/sendMessage，并把 webhook 收到的 update
// 接到消息处理（按 chat id 找客户 → 记跟进 → 需要时调 AI 回复）。
// ---------------------------------------------------------------------------

export interface TelegramConfig {
  /** Bot Token（@BotFather 领的，只存服务端，永不回显） */
  botToken: string;
  enabled: boolean;
  /** Webhook 验签 secret（Telegram 发 update 时带的 X-Telegram-Bot-Api-Secret-Token） */
  webhookSecret: string;
}

function telegramConfigKey(teamId: string): string {
  return `telegram_config:${teamId}`;
}

export async function getTelegramConfig(teamId: string): Promise<TelegramConfig> {
  const raw = await getAppSetting(telegramConfigKey(teamId));
  if (!raw) return { botToken: "", enabled: false, webhookSecret: "" };
  try {
    const parsed = JSON.parse(raw) as Partial<TelegramConfig>;
    return {
      botToken: typeof parsed.botToken === "string" ? parsed.botToken : "",
      enabled: parsed.enabled === true,
      webhookSecret: typeof parsed.webhookSecret === "string" ? parsed.webhookSecret : ""
    };
  } catch {
    return { botToken: "", enabled: false, webhookSecret: "" };
  }
}

export async function saveTelegramConfig(teamId: string, config: TelegramConfig): Promise<void> {
  await setAppSetting(telegramConfigKey(teamId), JSON.stringify(config));
}

/** Telegram 原始 update 入库表（以后业务处理从这里消费）。 */
export async function ensureTelegramSchema(pool: mysql.Pool): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS telegram_updates (
    id VARCHAR(90) PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL DEFAULT '',
    update_id BIGINT NOT NULL DEFAULT 0,
    payload_json JSON NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'received',
    created_at DATETIME(3) NOT NULL,
    INDEX idx_telegram_updates_team(team_id, created_at),
    INDEX idx_telegram_updates_update(update_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

export async function recordTelegramUpdate(
  teamId: string,
  update: Record<string, unknown>
): Promise<{ id: string; stored: "mysql" | "memory" }> {
  const id = `tg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (!poolRef) {
    memoryUpdates.unshift({ id, teamId, update });
    if (memoryUpdates.length > 100) memoryUpdates.pop();
    return { id, stored: "memory" };
  }
  await poolRef.query(
    `INSERT INTO telegram_updates (id, team_id, update_id, payload_json, status, created_at)
     VALUES (?, ?, ?, ?, 'received', NOW(3))`,
    [id, teamId, Number((update as { update_id?: unknown }).update_id || 0), JSON.stringify(update)]
  );
  return { id, stored: "mysql" };
}

/**
 * 发 Telegram 消息（留口子，未实现）。
 * 完整实现：POST https://api.telegram.org/bot<botToken>/sendMessage
 *   {chat_id, text}，10 秒超时，不跟随重定向；chat_id 从客户档案 telegramChatId 取。
 * 现在明确抛错，不假装发出。
 */
export async function sendTelegramMessage(
  _teamId: string,
  _chatId: string,
  _text: string
): Promise<{ ok: boolean; messageId: number }> {
  throw new Error("Telegram Bot 尚未接入：请先在设置里配置 Bot Token，完整实现见 telegram.ts 的注释");
}

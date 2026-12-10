import type { Express } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import {
  getTelegramConfig,
  recordTelegramUpdate,
  saveTelegramConfig,
  sendTelegramMessage,
  type TelegramConfig
} from "../telegram.js";

// ---------------------------------------------------------------------------
// Telegram 留口子路由（2026-12-07，大哥要求：不用完整实现，留好接口和配置入口）。
// - GET/PUT /api/telegram/config：配 Bot Token（永不回显）、开关、webhook secret。
// - POST /api/telegram/test：现在明确返回 501（未接入），接好 Bot API 后改成真发测试消息。
// - POST /api/telegram/webhook：公开端点，Telegram 发来的 update 先原样入库
//   （telegram_updates 表），以后业务处理从这里消费；验签用 webhookSecret
//   （X-Telegram-Bot-Api-Secret-Token 头），配了就必须对上。
// ---------------------------------------------------------------------------

const telegramConfigSchema = z.object({
  botToken: z.string().trim().max(200).default(""),
  enabled: z.boolean().default(false),
  webhookSecret: z.string().trim().max(200).default("")
});

function canManageTelegram(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

export function registerTelegramRoutes(app: Express) {
  app.get("/api/telegram/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageTelegram(req)) {
      res.status(403).json({ message: "无权管理 Telegram 对接" });
      return;
    }
    const config = await getTelegramConfig(req.user!.teamId);
    res.json({
      config: {
        enabled: config.enabled,
        hasBotToken: config.botToken !== "",
        hasWebhookSecret: config.webhookSecret !== ""
      }
    });
  }));

  app.put("/api/telegram/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageTelegram(req)) {
      res.status(403).json({ message: "无权管理 Telegram 对接" });
      return;
    }
    const body = telegramConfigSchema.parse(req.body);
    const previous = await getTelegramConfig(req.user!.teamId);
    const next: TelegramConfig = {
      // token / secret 不传（空串）= 保持原值，不清空。
      botToken: body.botToken || previous.botToken,
      enabled: body.enabled,
      webhookSecret: body.webhookSecret || previous.webhookSecret
    };
    await saveTelegramConfig(req.user!.teamId, next);
    res.json({ ok: true });
  }));

  app.post("/api/telegram/test", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageTelegram(req)) {
      res.status(403).json({ message: "无权管理 Telegram 对接" });
      return;
    }
    res.status(501).json({ message: "Telegram Bot 尚未接入：请先配置 Bot Token，完整实现后这里会发一条测试消息" });
  }));

  // 给客户发 Telegram 消息（留口子：现在明确报未接入，以后只改 sendTelegramMessage）。
  app.post("/api/telegram/customers/:customerId/messages", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageTelegram(req)) {
      res.status(403).json({ message: "无权管理 Telegram 对接" });
      return;
    }
    const body = z.object({ content: z.string().trim().min(1).max(4000) }).parse(req.body);
    try {
      const sent = await sendTelegramMessage(req.user!.teamId, req.params.customerId, body.content);
      res.json({ ok: true, sent });
    } catch (error) {
      res.status(501).json({ message: error instanceof Error ? error.message : "Telegram Bot 尚未接入" });
    }
  }));

  // Telegram Bot webhook：收 update 原样入库，不做业务处理（以后从 telegram_updates 消费）。
  app.post("/api/telegram/webhook", asyncRoute(async (req, res) => {
    const teamId = String(req.query.teamId || "");
    const config = teamId ? await getTelegramConfig(teamId) : null;
    const presentedSecret = String(req.headers["x-telegram-bot-api-secret-token"] || "");
    // fail-closed：未配 webhookSecret（或团队不存在）一律拒绝，不再无验签入库。
    const expected = Buffer.from(config?.webhookSecret || "");
    const presented = Buffer.from(presentedSecret);
    if (!expected.length || presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      res.status(401).json({ message: "Telegram 回调验签失败" });
      return;
    }
    const update = (req.body || {}) as Record<string, unknown>;
    if (!update.update_id) {
      res.status(400).json({ message: "不是有效的 Telegram update" });
      return;
    }
    const stored = await recordTelegramUpdate(teamId, update);
    res.json({ ok: true, id: stored.id, stored: stored.stored });
  }));
}

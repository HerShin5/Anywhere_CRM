import type { Express } from "express";
import { z } from "zod";
import { hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import {
  AGENT_REACH_PLATFORMS,
  AgentReachNotAvailableError,
  checkAgentReachAvailable,
  getAgentReachConfig,
  listAgentReachChannels,
  readAgentReachUrl,
  saveAgentReachConfig,
  searchAgentReach,
  type AgentReachConfig,
  type AgentReachPlatform
} from "../agent-reach.js";
import { isAllowedAgentReachPath } from "../executable-allowlist.js";

// ---------------------------------------------------------------------------
// Agent-Reach 路由（2026-12-07，大哥要求：Agent-Reach 装进 CRM，
// 竞争对手监控直接在 CRM 里搜 Twitter / Reddit / YouTube / B站 / 小红书 / GitHub）。
// - GET /api/agent-reach/status：探活（agent-reach channels 能跑通即已安装）。
// - GET /api/agent-reach/channels：6 个平台 + 各自说明。
// - PUT /api/agent-reach/config：开关 / CLI 路径（integration.manage）。
// - POST /api/agent-reach/search：指定平台搜关键词，返回结构化结果。
// - POST /api/agent-reach/read：按链接读内容（URL 先过 SSRF 校验）。
// 安全：平台白名单（只允许 6 个）；执行走 execFile（不拼 shell 命令）；
// 每团队每分钟最多 5 次搜索。未安装时明确报 501，附安装指引，不假装搜到结果。
// ---------------------------------------------------------------------------

const agentReachConfigSchema = z.object({
  enabled: z.boolean().default(true),
  binaryPath: z.string().trim().refine(isAllowedAgentReachPath, "CLI 路径不在白名单内（仅 agent-reach / /usr/bin/agent-reach / /usr/local/bin/agent-reach）").default("agent-reach")
});

const searchSchema = z.object({
  platform: z.enum(AGENT_REACH_PLATFORMS),
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(30).default(10)
}).strict();

const readSchema = z.object({
  url: z.string().trim().min(1).max(2000)
}).strict();

const searchRateLimit = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 5;

function checkRateLimit(teamId: string): boolean {
  const now = Date.now();
  const valid = (searchRateLimit.get(teamId) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (valid.length >= RATE_LIMIT_MAX) return false;
  valid.push(now);
  searchRateLimit.set(teamId, valid);
  return true;
}

function canManageAgentReach(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

export function registerAgentReachRoutes(app: Express) {
  app.get("/api/agent-reach/status", requireAuth, asyncRoute(async (req, res) => {
    const config = await getAgentReachConfig(req.user!.teamId);
    const available = await checkAgentReachAvailable(config.binaryPath);
    res.json({
      ok: true,
      available,
      enabled: config.enabled,
      platforms: AGENT_REACH_PLATFORMS,
      message: available
        ? "Agent-Reach 可用，可以搜索社交平台"
        : "Agent-Reach 未安装：请按 https://github.com/Panniantong/Agent-Reach/blob/main/docs/install.md 安装"
    });
  }));

  app.get("/api/agent-reach/channels", requireAuth, asyncRoute(async (req, res) => {
    const channels = await listAgentReachChannels(req.user!.teamId);
    res.json({ ok: true, channels });
  }));

  app.put("/api/agent-reach/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageAgentReach(req)) {
      res.status(403).json({ message: "无权管理 Agent-Reach 对接" });
      return;
    }
    const body = agentReachConfigSchema.parse(req.body);
    const next: AgentReachConfig = { enabled: body.enabled, binaryPath: body.binaryPath };
    await saveAgentReachConfig(req.user!.teamId, next);
    res.json({ ok: true });
  }));

  app.post("/api/agent-reach/search", requireAuth, asyncRoute(async (req, res) => {
    if (!checkRateLimit(req.user!.teamId)) {
      res.status(429).json({ ok: false, message: "搜索过于频繁，请 1 分钟后再试（每分钟最多 5 次）" });
      return;
    }
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "搜索参数无效", errors: parsed.error.issues });
      return;
    }
    try {
      const result = await searchAgentReach(
        req.user!.teamId,
        parsed.data.platform as AgentReachPlatform,
        parsed.data.query,
        parsed.data.limit
      );
      res.json({ ok: true, result });
    } catch (error) {
      if (error instanceof AgentReachNotAvailableError) {
        res.status(501).json({ ok: false, message: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : "搜索失败";
      if (message.includes("未启用")) {
        res.status(403).json({ ok: false, message });
        return;
      }
      res.status(502).json({ ok: false, message });
    }
  }));

  app.post("/api/agent-reach/read", requireAuth, asyncRoute(async (req, res) => {
    if (!checkRateLimit(req.user!.teamId)) {
      res.status(429).json({ ok: false, message: "读取过于频繁，请 1 分钟后再试（每分钟最多 5 次）" });
      return;
    }
    const parsed = readSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "读取参数无效", errors: parsed.error.issues });
      return;
    }
    try {
      const result = await readAgentReachUrl(req.user!.teamId, parsed.data.url);
      res.json({ ok: true, result });
    } catch (error) {
      if (error instanceof AgentReachNotAvailableError) {
        res.status(501).json({ ok: false, message: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : "读取失败";
      if (message.includes("未启用")) {
        res.status(403).json({ ok: false, message });
        return;
      }
      res.status(502).json({ ok: false, message });
    }
  }));
}

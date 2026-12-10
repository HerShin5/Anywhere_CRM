import type { Express } from "express";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import { extractJsonObject } from "../ai-model-runtime.js";
import { assertPublicHttpUrl } from "../outbound-security.js";
import {
  AiNotConfiguredError,
  askKnowledgeBase,
  callAiProvider,
  defaultBaseUrl,
  getAiProviderConfig,
  saveAiProviderConfig,
  type AiProviderConfig
} from "../ai-integration.js";

// ---------------------------------------------------------------------------
// AI 接入口子路由（2026-12-07，大哥要求：AI 先不完整实现，但口子要留好）。
// - 配置：Dify / OpenAI 兼容端点，official（Dify 官方账号）与 api_key（第三方/自建）
//   两种登录方式；apiKey 只存服务端，GET 永不回显。
// - 口子：知识库问答 / 话术建议 / 客户分析。未配 Provider 时明确报 501，
//   配好 Key 后同一接口直接走真调用，调用方不用改。
// - 意向分级口子在 routes/leads.ts：POST /api/leads/:id/intent（已实现，
//   AI 以后直接调；意向升为高时自动推飞书）。
// - 客户分类口子在 routes/customers.ts：POST /api/customers/:id/classify。
// - 跟进提醒口子已有：/api/reminders、/api/todos；数据清洗/去重已有：
//   /api/duplicates/check、客户/线索去重在新建时自动做。
// ---------------------------------------------------------------------------

const aiProviderConfigSchema = z.object({
  provider: z.enum(["dify", "openai-compatible"]).default("dify"),
  authMode: z.enum(["official", "api_key"]).default("official"),
  baseUrl: z.string().trim().max(300).default(""),
  apiKey: z.string().trim().max(300).default(""),
  datasetId: z.string().trim().max(120).default(""),
  model: z.string().trim().max(120).default(""),
  enabled: z.boolean().default(false)
});

function canManageAi(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

function aiNotReady(res: { status: (code: number) => { json: (body: unknown) => void } }, error: unknown): boolean {
  if (error instanceof AiNotConfiguredError) {
    res.status(501).json({ message: error.message });
    return true;
  }
  return false;
}

export function registerAiIntegrationRoutes(app: Express) {
  app.get("/api/ai-integration/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageAi(req)) {
      res.status(403).json({ message: "无权管理 AI 对接" });
      return;
    }
    const config = await getAiProviderConfig(req.user!.teamId);
    res.json({
      config: {
        provider: config.provider,
        authMode: config.authMode,
        baseUrl: config.baseUrl,
        datasetId: config.datasetId,
        model: config.model,
        enabled: config.enabled,
        hasApiKey: config.apiKey !== ""
      }
    });
  }));

  app.put("/api/ai-integration/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageAi(req)) {
      res.status(403).json({ message: "无权管理 AI 对接" });
      return;
    }
    const body = aiProviderConfigSchema.parse(req.body);
    const previous = await getAiProviderConfig(req.user!.teamId);
    const next: AiProviderConfig = {
      provider: body.provider,
      authMode: body.authMode,
      baseUrl: body.baseUrl || defaultBaseUrl(body.provider, body.authMode),
      // apiKey 不传（空串）= 保持原值，不清空。
      apiKey: body.apiKey || previous.apiKey,
      datasetId: body.datasetId,
      model: body.model,
      enabled: body.enabled
    };
    // SSRF：保存前校验 baseUrl 为公网地址，内网/本机 AI 端点不再允许配置。
    if (next.baseUrl) {
      try {
        await assertPublicHttpUrl(next.baseUrl);
      } catch (error) {
        res.status(400).json({ message: error instanceof Error ? error.message : "baseUrl 不允许访问内网地址" });
        return;
      }
    }
    await saveAiProviderConfig(req.user!.teamId, next);
    res.json({ ok: true });
  }));

  // 连通性测试：只测 baseUrl 能不能通，不调 AI（不花钱、不耗额度）。
  app.post("/api/ai-integration/test", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageAi(req)) {
      res.status(403).json({ message: "无权管理 AI 对接" });
      return;
    }
    const config = await getAiProviderConfig(req.user!.teamId);
    if (!config.baseUrl) {
      res.status(400).json({ message: "请先配置 baseUrl" });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      await assertPublicHttpUrl(config.baseUrl);
      const response = await fetch(config.baseUrl, { method: "GET", redirect: "manual", signal: controller.signal });
      res.json({ ok: true, reachable: true, status: response.status });
    } catch {
      res.json({ ok: false, reachable: false, status: 0 });
    } finally {
      clearTimeout(timer);
    }
  }));

  // 知识库问答（Dify 数据集检索 + 回答）。
  app.post("/api/ai-integration/kb/ask", requireAuth, asyncRoute(async (req, res) => {
    if (!hasIamPermission(req.user!, "agent.use")) {
      res.status(403).json({ message: "无权使用 AI 助手" });
      return;
    }
    const body = z.object({
      question: z.string().trim().min(1).max(2000),
      datasetId: z.string().trim().max(120).optional()
    }).parse(req.body);
    try {
      const result = await askKnowledgeBase(req.user!.teamId, body.question, body.datasetId);
      res.json({ ok: true, answer: result.answer, segments: result.segments });
    } catch (error) {
      if (aiNotReady(res, error)) return;
      throw error;
    }
  }));

  // 话术建议：帮销售回客户消息（给一条建议回复 + 要点）。
  app.post("/api/ai-integration/reply-suggest", requireAuth, asyncRoute(async (req, res) => {
    if (!hasIamPermission(req.user!, "communication.read")) {
      res.status(403).json({ message: "无权查看客户沟通" });
      return;
    }
    const body = z.object({
      customerId: z.string().trim().max(64).optional(),
      leadId: z.string().trim().max(64).optional(),
      message: z.string().trim().min(1).max(4000),
      channel: z.enum(["whatsapp", "telegram", "wecom", "email"]).default("whatsapp")
    }).parse(req.body);
    const store = getStore();
    const customer = body.customerId
      ? store.customers.find((item) => item.id === body.customerId)
      : undefined;
    const lead = body.leadId ? store.leads.find((item) => item.id === body.leadId) : undefined;
    if (body.customerId && (!customer || !canSeeOwner(req.user!, customer.ownerId, customer.teamId))) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    if (body.leadId && (!lead || !canSeeOwner(req.user!, lead.ownerId, lead.teamId))) {
      res.status(404).json({ message: "线索不存在或无权访问" });
      return;
    }
    const who = customer
      ? `客户 ${customer.company}（${customer.country}，联系人 ${customer.contact}，阶段 ${customer.stage}）`
      : lead
        ? `线索 ${lead.company}（${lead.country}，联系人 ${lead.contact}，意向 ${lead.intent}）`
        : "客户";
    const prompt = [
      `你是外贸销售助手。${who}通过 ${body.channel} 发来消息，请给一条得体的回复建议（中文，带英文对照），`,
      `再列 2 个跟进要点。不要编造价格、交期、库存等没给的信息。`,
      `客户消息：${body.message}`
    ].join("\n");
    try {
      const suggestion = await callAiProvider(req.user!.teamId, prompt, req.user!.id);
      res.json({ ok: true, suggestion });
    } catch (error) {
      if (aiNotReady(res, error)) return;
      throw error;
    }
  }));

  // 客户分析：意向、风险、下一步建议（结构化 JSON，解析失败时回原文）。
  app.get("/api/ai-integration/customers/:id/analysis", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const customer = store.customers.find((item) => item.id === req.params.id);
    if (!customer || !canSeeOwner(req.user!, customer.ownerId, customer.teamId)) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    if (!hasIamPermission(req.user!, "customer.read")) {
      res.status(403).json({ message: "无权查看客户" });
      return;
    }
    const activities = store.customerActivities.filter((item) => item.customerId === customer.id);
    const deals = store.deals.filter((item) => item.customerId === customer.id);
    const prompt = [
      "你是外贸销售分析助手。分析下面客户，给出 JSON：",
      '{"intent":"高/中/低","summary":"一句话总结","risks":["风险1"],"nextAction":"下一步建议"}',
      "不要编造没有的信息。",
      `公司：${customer.company}，国家：${customer.country}，联系人：${customer.contact}，`,
      `阶段：${customer.stage}，金额：${customer.amount}，等级：${customer.grade || "C"}，来源：${customer.source || ""}，`,
      `跟进记录 ${activities.length} 条，最近：${activities[0]?.content?.slice(0, 200) || "无"}，`,
      `关联商机 ${deals.length} 个。`
    ].join("\n");
    try {
      const raw = await callAiProvider(req.user!.teamId, prompt, req.user!.id);
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = extractJsonObject(raw) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed.intent === "string") {
        res.json({ ok: true, analysis: parsed });
        return;
      }
      res.json({ ok: true, analysis: { intent: "未评级", summary: raw, risks: [], nextAction: "" } });
    } catch (error) {
      if (aiNotReady(res, error)) return;
      throw error;
    }
  }));
}

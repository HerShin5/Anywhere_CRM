/**
 * MCP / CLI 集成 · MCP 工具注册表（第四批功能：扩展，2026-12-06）
 *
 * 暴露给 Claude Code、Codex 等 AI 工具的 Service CRM 工具集。
 * 同一份工具定义供三处复用：
 *   1. HTTP JSON-RPC 端点 POST /api/mcp（供远程 AI 工具调用）
 *   2. stdio MCP Server（mcp-server/index.mjs，桥接到 HTTP 端点）
 *   3. CLI（cli/crm.mjs，命令行调用同一端点）
 *
 * 安全（继承已修复漏洞的教训）：
 * - 所有工具强制按调用方 teamId 隔离；teamId 只取自 MCP 密钥，绝不信任入参。
 * - 写操作（创建线索/跟进/待办/发邮件）需要 `crm:write` 权限；发邮件另需 `mail:send`。
 * - 发邮件有每日上限（每 key 50 封/天），防 AI 成本放大攻击（CV-11 教训）。
 * - 所有入参经 zod 校验；字符串长度上限，防提示词注入与超大载荷。
 * - 客户导出类操作不设"全量导出"工具，只给分页查询，避免一键拖库。
 * - 每次调用都写 mcpToolCallLogs 审计日志。
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "./store.js";
import { createLeadFromSource, sendOutboundEmail } from "./server-core.js";
import type { McpApiKeyScope, SessionUser } from "./types.js";
import { shanghaiDateKey, shanghaiToday } from "./local-date.js";

// ============================================================
// 工具定义
// ============================================================

export interface McpToolDefinition {
  name: string;
  description: string;
  /** JSON Schema（MCP tools/list 返回的 inputSchema）。 */
  inputSchema: Record<string, unknown>;
  /** 所需权限；满足任一即可。 */
  scopes: McpApiKeyScope[];
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "crm_search_customers",
    description:
      "搜索本团队的客户。按公司名、联系人、国家或阶段筛选，分页返回。只能看到本团队的客户。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "关键词，匹配公司名或联系人", maxLength: 100 },
        country: { type: "string", description: "国家", maxLength: 60 },
        stage: { type: "string", description: "客户阶段", maxLength: 40 },
        limit: { type: "integer", description: "返回条数，默认 20，最大 50", minimum: 1, maximum: 50 },
      },
    },
    scopes: ["crm:read"],
  },
  {
    name: "crm_get_customer",
    description: "查看单个客户的详情（含最近 5 条跟进记录）。只能查看本团队的客户。",
    inputSchema: {
      type: "object",
      properties: {
        customerId: { type: "string", description: "客户 ID" },
      },
      required: ["customerId"],
    },
    scopes: ["crm:read"],
  },
  {
    name: "crm_create_lead",
    description:
      "创建一条线索。公司名必填；同团队同公司名+国家已存在时会返回已有线索（去重）。",
    inputSchema: {
      type: "object",
      properties: {
        company: { type: "string", description: "公司名", maxLength: 200 },
        contact: { type: "string", description: "联系人", maxLength: 100 },
        country: { type: "string", description: "国家", maxLength: 60 },
        email: { type: "string", description: "邮箱", maxLength: 200 },
        phone: { type: "string", description: "电话", maxLength: 60 },
        source: { type: "string", description: "来源，如 Google Maps / LinkedIn / 展会", maxLength: 100 },
        intent: { type: "string", enum: ["高", "中", "低"], description: "意向等级" },
        estimatedAmount: { type: "number", description: "预估金额", minimum: 0 },
        remark: { type: "string", description: "备注", maxLength: 2000 },
      },
      required: ["company"],
    },
    scopes: ["crm:write"],
  },
  {
    name: "crm_list_leads",
    description: "列出本团队的线索，可按阶段或状态筛选，分页返回。",
    inputSchema: {
      type: "object",
      properties: {
        stage: { type: "string", description: "线索阶段", maxLength: 40 },
        status: { type: "string", enum: ["new", "following", "converted", "invalid"], description: "线索状态" },
        limit: { type: "integer", description: "返回条数，默认 20，最大 50", minimum: 1, maximum: 50 },
      },
    },
    scopes: ["crm:read"],
  },
  {
    name: "crm_list_deals",
    description: "列出本团队的商机，可按阶段筛选（询盘/已联系/已报价/样品/谈判/成交/丢单）。",
    inputSchema: {
      type: "object",
      properties: {
        stage: { type: "string", description: "商机阶段", maxLength: 20 },
        limit: { type: "integer", description: "返回条数，默认 20，最大 50", minimum: 1, maximum: 50 },
      },
    },
    scopes: ["crm:read"],
  },
  {
    name: "crm_get_deal",
    description: "查看单个商机的详情（含跟进事件）。只能查看本团队的商机。",
    inputSchema: {
      type: "object",
      properties: {
        dealId: { type: "string", description: "商机 ID" },
      },
      required: ["dealId"],
    },
    scopes: ["crm:read"],
  },
  {
    name: "crm_add_followup",
    description: "给客户添加一条跟进记录。只能操作本团队的客户。",
    inputSchema: {
      type: "object",
      properties: {
        customerId: { type: "string", description: "客户 ID" },
        content: { type: "string", description: "跟进内容", maxLength: 5000 },
        type: { type: "string", enum: ["call", "email", "whatsapp", "wechat", "meeting", "note"], description: "跟进方式，默认 note" },
        nextReminder: { type: "string", description: "下次提醒时间（ISO 字符串），可选" },
      },
      required: ["customerId", "content"],
    },
    scopes: ["crm:write"],
  },
  {
    name: "crm_create_todo",
    description: "创建一个待办任务，可关联客户或商机。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "任务标题", maxLength: 200 },
        customerId: { type: "string", description: "关联客户 ID，可选" },
        dealId: { type: "string", description: "关联商机 ID，可选" },
        dueAt: { type: "string", description: "截止时间（ISO 字符串），可选" },
        priority: { type: "string", enum: ["high", "medium", "normal"], description: "优先级，默认 normal" },
      },
      required: ["title"],
    },
    scopes: ["crm:write"],
  },
  {
    name: "crm_send_email",
    description:
      "发送一封邮件给客户。需要密钥具备 mail:send 权限；每密钥每天最多 50 封。必须提供 customerId，收件人邮箱须与该客户档案登记的邮箱一致，且客户须属于本团队。",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "收件人邮箱，须与客户档案邮箱一致", maxLength: 200 },
        subject: { type: "string", description: "邮件主题", maxLength: 200 },
        body: { type: "string", description: "邮件正文（纯文本）", maxLength: 20000 },
        customerId: { type: "string", description: "关联客户 ID（必填），用于校验收件人归属" },
      },
      required: ["to", "subject", "body", "customerId"],
    },
    scopes: ["mail:send"],
  },
  {
    name: "crm_team_stats",
    description: "本团队的业务统计：客户数、线索数（按状态）、商机数（按阶段）、今日跟进数。",
    inputSchema: { type: "object", properties: {} },
    scopes: ["crm:read"],
  },
];

// ============================================================
// 入参校验（zod）
// ============================================================

const searchCustomersSchema = z.object({
  query: z.string().max(100).optional().default(""),
  country: z.string().max(60).optional().default(""),
  stage: z.string().max(40).optional().default(""),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const getCustomerSchema = z.object({ customerId: z.string().min(1).max(120) });

const createLeadSchema = z.object({
  company: z.string().trim().min(1).max(200),
  contact: z.string().max(100).optional().default(""),
  country: z.string().max(60).optional().default(""),
  email: z.string().max(200).optional().default(""),
  phone: z.string().max(60).optional().default(""),
  source: z.string().max(100).optional().default("MCP"),
  intent: z.enum(["高", "中", "低"]).optional().default("中"),
  estimatedAmount: z.number().nonnegative().optional().default(0),
  remark: z.string().max(2000).optional().default(""),
});

const listLeadsSchema = z.object({
  stage: z.string().max(40).optional().default(""),
  status: z.enum(["new", "following", "converted", "invalid"]).optional(),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const listDealsSchema = z.object({
  stage: z.string().max(20).optional().default(""),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const getDealSchema = z.object({ dealId: z.string().min(1).max(120) });

const addFollowupSchema = z.object({
  customerId: z.string().min(1).max(120),
  content: z.string().trim().min(1).max(5000),
  type: z.enum(["call", "email", "whatsapp", "wechat", "meeting", "note"]).optional().default("note"),
  nextReminder: z.string().max(60).optional().default(""),
});

const createTodoSchema = z.object({
  title: z.string().trim().min(1).max(200),
  customerId: z.string().max(120).optional().default(""),
  dealId: z.string().max(120).optional().default(""),
  dueAt: z.string().max(60).optional().default(""),
  priority: z.enum(["high", "medium", "normal"]).optional().default("normal"),
});

const sendEmailSchema = z.object({
  to: z.string().trim().min(3).max(200),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20000),
  // P0-7 FIX (2026-12-06)：customerId 改为必填。之前可选，不传时任意收件人
  // 都放行，MCP 密钥可向任意外部邮箱发信（钓鱼/垃圾邮件）。
  customerId: z.string().trim().min(1).max(120),
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 发邮件每日上限（每密钥），防 AI 成本放大攻击。 */
export const MCP_MAIL_DAILY_LIMIT = 50;

/**
 * 每日发信额度台账（2026-12-17 深挖批修竞态）。
 *
 * 旧判定数 mcpToolCallLogs 里今日 ok 的条数，但日志在 executeMcpTool 的
 * finally 里、邮件发完之后才写：并发 N 个发送在任何一个写日志前都通过
 * 检查，日限形同虚设；且日志全局只留最近 1000 条，其他工具调用一多，
 * 今日发信记录被挤掉、计数还会倒退。
 *
 * 现改同步预留：发送前在同一同步段里占一个名额（inflight），成功转
 * 已用（used），失败释放。used 首次按日志初始化（重启后不从零算），
 * 之后只增不减、不受日志截断影响。单实例口径（与现行 Store 约束一致）；
 * 跨天条目顺手清掉，台账不会无限长。
 */
interface McpMailDayLedger { used: number; inflight: number }
const mcpMailLedgers = new Map<string, McpMailDayLedger>();

function mcpMailLedger(keyId: string, today: string): McpMailDayLedger {
  const ledgerKey = `${keyId}\n${today}`;
  let ledger = mcpMailLedgers.get(ledgerKey);
  if (!ledger) {
    for (const key of [...mcpMailLedgers.keys()]) {
      if (!key.endsWith(`\n${today}`)) mcpMailLedgers.delete(key);
    }
    const used = getStore().mcpToolCallLogs.filter(
      (l) => l.keyId === keyId && l.toolName === "crm_send_email" && l.ok && shanghaiDateKey(l.createdAt) === today,
    ).length;
    ledger = { used, inflight: 0 };
    mcpMailLedgers.set(ledgerKey, ledger);
  }
  return ledger;
}

/** 同步占名额：占到返回释放函数（成功传 true 转已用、失败传 false 退回），占不到返回 null。 */
export function reserveMcpMailSlot(keyId: string, today = shanghaiToday()): ((sent: boolean) => void) | null {
  const ledger = mcpMailLedger(keyId, today);
  if (ledger.used + ledger.inflight >= MCP_MAIL_DAILY_LIMIT) return null;
  ledger.inflight += 1;
  let settled = false;
  return (sent: boolean) => {
    if (settled) return;
    settled = true;
    ledger.inflight = Math.max(0, ledger.inflight - 1);
    if (sent) ledger.used += 1;
  };
}

// ============================================================
// 工具执行
// ============================================================

export class McpToolError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function publicCustomer(c: {
  id: string;
  company: string;
  country: string;
  contact: string;
  whatsapp?: string;
  phone?: string;
  email?: string;
  website?: string;
  stage: string;
  amount: number;
  source?: string;
  grade?: string;
  nextReminder: string;
}) {
  return {
    id: c.id,
    company: c.company,
    country: c.country,
    contact: c.contact,
    whatsapp: c.whatsapp ?? "",
    phone: c.phone ?? "",
    email: c.email ?? "",
    website: c.website ?? "",
    stage: c.stage,
    amount: c.amount,
    source: c.source ?? "",
    grade: c.grade ?? "",
    nextReminder: c.nextReminder,
  };
}

function teamCustomers(user: SessionUser) {
  return getStore().customers.filter((c) => c.teamId === user.teamId);
}

/**
 * 执行一个 MCP 工具。
 * @param user 调用方（teamId 取自 MCP 密钥，唯一可信来源）
 * @param keyId 调用所用的密钥 ID（审计用）
 * @param toolName 工具名
 * @param args 入参（未经校验的原始对象）
 */
let mcpLogPersistTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleMcpLogPersist(store: ReturnType<typeof getStore>) {
  if (mcpLogPersistTimer) return;
  mcpLogPersistTimer = setTimeout(() => {
    mcpLogPersistTimer = null;
    void store.persist().catch((err) =>
      console.error("mcp tool call log persist failed:", err)
    );
  }, 2000);
  mcpLogPersistTimer.unref?.();
}

export async function executeMcpTool(
  user: SessionUser,
  keyId: string,
  toolName: string,
  args: unknown,
): Promise<unknown> {
  const startedAt = Date.now();
  const store = getStore();
  let ok = true;
  let error: string | undefined;
  try {
    const result = await runTool(user, keyId, toolName, args);
    return result;
  } catch (err) {
    ok = false;
    error = err instanceof Error ? err.message : "工具执行失败";
    throw err;
  } finally {
    store.mcpToolCallLogs.push({
      id: randomUUID(),
      teamId: user.teamId,
      userId: user.id,
      keyId,
      toolName,
      ok,
      error,
      durationMs: Date.now() - startedAt,
      createdAt: new Date().toISOString(),
    });
    // 日志只保留最近 1000 条，防内存膨胀。
    if (store.mcpToolCallLogs.length > 1000) {
      store.mcpToolCallLogs.splice(0, store.mcpToolCallLogs.length - 1000);
    }
    // 止血第 1 件：调用日志（及密钥 lastUsedAt）要落库才算审计；
    // 防抖合并，避免每次工具调用都触发 persistAll 全表重写。
    scheduleMcpLogPersist(store);
  }
}

/** crm_send_email 的实际发送：先校验收件人归属，真发送前同步预留日限名额。 */
async function sendMcpEmail(
  user: SessionUser,
  keyId: string,
  p: z.infer<typeof sendEmailSchema>,
): Promise<{ sent: boolean; to: string; subject: string }> {
  const store = getStore();
  // P0-7 FIX (2026-12-06)：收件人归属强制校验，不再是"提供时才校验"。
  // customerId 现为必填；客户须属于本团队，且档案须登记邮箱、与收件人一致。
  // 档案无邮箱时拒绝发送（不能用"无邮箱可比对"绕过校验）。
  const customer = teamCustomers(user).find((c) => c.id === p.customerId);
  if (!customer) throw new McpToolError("NOT_FOUND", "关联客户不存在或不属于本团队");
  if (!customer.email) {
    throw new McpToolError("INVALID_PARAMS", "客户档案未登记邮箱，无法发送");
  }
  if (customer.email.toLowerCase() !== p.to.toLowerCase()) {
    throw new McpToolError("INVALID_PARAMS", "收件人与客户档案邮箱不一致");
  }
  // sendOutboundEmail 需要完整的 User 记录（含 SMTP 配置），SessionUser 只有摘要字段。
  const fullUser = store.users.find((u) => u.id === user.id);
  if (!fullUser) throw new McpToolError("NOT_FOUND", "发件人账号不存在");
  // 每密钥每日上限：校验全过后、真正发送前同步占名额，并发占不到直接拒；
  // 校验失败不占名额，发送失败退回，成功转已用（见台账头注）。
  const releaseMailSlot = reserveMcpMailSlot(keyId);
  if (!releaseMailSlot) {
    throw new McpToolError("RATE_LIMITED", `今日发邮件已达上限（${MCP_MAIL_DAILY_LIMIT} 封）`);
  }
  try {
    await sendOutboundEmail(fullUser, { to: p.to, subject: p.subject, body: p.body });
  } catch (err) {
    releaseMailSlot(false);
    throw err;
  }
  releaseMailSlot(true);
  return { sent: true, to: p.to, subject: p.subject };
}

async function runTool(
  user: SessionUser,
  keyId: string,
  toolName: string,
  args: unknown,
): Promise<unknown> {
  const store = getStore();
  const input = (args ?? {}) as Record<string, unknown>;

  switch (toolName) {
    case "crm_search_customers": {
      const p = searchCustomersSchema.parse(input);
      const q = p.query.trim().toLowerCase();
      const matched = teamCustomers(user)
        .filter((c) => {
          if (p.country && c.country !== p.country) return false;
          if (p.stage && c.stage !== p.stage) return false;
          if (!q) return true;
          return (
            c.company.toLowerCase().includes(q) ||
            c.contact.toLowerCase().includes(q)
          );
        })
        .slice(0, p.limit);
      return { total: matched.length, customers: matched.map(publicCustomer) };
    }

    case "crm_get_customer": {
      const p = getCustomerSchema.parse(input);
      const customer = teamCustomers(user).find((c) => c.id === p.customerId);
      if (!customer) throw new McpToolError("NOT_FOUND", "客户不存在或不属于本团队");
      const activities = store.customerActivities
        .filter((a) => a.customerId === customer.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 5)
        .map((a) => ({ id: a.id, type: a.type, content: a.content, createdAt: a.createdAt }));
      return { customer: publicCustomer(customer), recentActivities: activities };
    }

    case "crm_create_lead": {
      const p = createLeadSchema.parse(input);
      const { lead, duplicate } = createLeadFromSource(user, {
        ...p,
        sourceType: "outbound",
        sourceChannel: "mcp",
        sourceCampaign: "",
        externalId: "",
        sourceUrl: "",
        stage: "新线索",
        nextFollowAt: "",
        inquiryContent: "",
        wechat: "",
      });
      await store.persist().catch((err) => console.error("mcp create lead persist failed:", err));
      return {
        leadId: lead.id,
        company: lead.company,
        contact: lead.contact,
        country: lead.country,
        status: lead.status,
        duplicate,
      };
    }

    case "crm_list_leads": {
      const p = listLeadsSchema.parse(input);
      const matched = store.leads
        .filter((l) => {
          if (l.teamId !== user.teamId) return false;
          if (p.stage && l.stage !== p.stage) return false;
          if (p.status && l.status !== p.status) return false;
          return true;
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, p.limit)
        .map((l) => ({
          id: l.id,
          company: l.company,
          contact: l.contact,
          country: l.country,
          email: l.email,
          phone: l.phone,
          stage: l.stage,
          status: l.status,
          intent: l.intent,
          estimatedAmount: l.estimatedAmount,
          createdAt: l.createdAt,
        }));
      return { total: matched.length, leads: matched };
    }

    case "crm_list_deals": {
      const p = listDealsSchema.parse(input);
      const matched = store.deals
        .filter((d) => {
          if (d.teamId !== user.teamId) return false;
          if (p.stage && d.stage !== p.stage) return false;
          return true;
        })
        .sort((a, b) => (a.stageChangedAt < b.stageChangedAt ? 1 : -1))
        .slice(0, p.limit)
        .map((d) => ({
          id: d.id,
          customerId: d.customerId,
          title: d.title,
          stage: d.stage,
          product: d.product,
          quantity: d.quantity,
          unitPrice: d.unitPrice,
          amount: d.amount,
          currency: d.currency,
          nextAction: d.nextAction,
          expectedCloseAt: d.expectedCloseAt,
        }));
      return { total: matched.length, deals: matched };
    }

    case "crm_get_deal": {
      const p = getDealSchema.parse(input);
      const deal = store.deals.find((d) => d.id === p.dealId && d.teamId === user.teamId);
      if (!deal) throw new McpToolError("NOT_FOUND", "商机不存在或不属于本团队");
      const events = store.dealEvents
        .filter((e) => e.dealId === deal.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 10)
        .map((e) => ({ id: e.id, type: e.type, content: e.content, createdAt: e.createdAt }));
      return { deal, recentEvents: events };
    }

    case "crm_add_followup": {
      const p = addFollowupSchema.parse(input);
      const customer = teamCustomers(user).find((c) => c.id === p.customerId);
      if (!customer) throw new McpToolError("NOT_FOUND", "客户不存在或不属于本团队");
      const activity = {
        id: randomUUID(),
        customerId: customer.id,
        type: p.type,
        content: p.content,
        operatorId: user.id,
        nextReminder: p.nextReminder,
        createdAt: new Date().toISOString(),
      };
      store.customerActivities.push(activity);
      await store.persist().catch((err) => console.error("mcp add followup persist failed:", err));
      return { activityId: activity.id, customerId: customer.id, createdAt: activity.createdAt };
    }

    case "crm_create_todo": {
      const p = createTodoSchema.parse(input);
      if (p.customerId) {
        const customer = teamCustomers(user).find((c) => c.id === p.customerId);
        if (!customer) throw new McpToolError("NOT_FOUND", "关联客户不存在或不属于本团队");
      }
      if (p.dealId) {
        const deal = store.deals.find((d) => d.id === p.dealId && d.teamId === user.teamId);
        if (!deal) throw new McpToolError("NOT_FOUND", "关联商机不存在或不属于本团队");
      }
      const todo = {
        id: randomUUID(),
        title: p.title,
        type: "customer" as const,
        priority: p.priority,
        status: "pending" as const,
        dueAt: p.dueAt,
        ownerId: user.id,
        teamId: user.teamId,
        related: p.customerId || p.dealId || "",
        done: false,
        customerId: p.customerId || undefined,
        dealId: p.dealId || undefined,
        createdAt: new Date().toISOString(),
      };
      store.todos.push(todo);
      await store.persist().catch((err) => console.error("mcp create todo persist failed:", err));
      return { todoId: todo.id, title: todo.title, dueAt: todo.dueAt };
    }

    case "crm_send_email": {
      const p = sendEmailSchema.parse(input);
      if (!EMAIL_RE.test(p.to)) throw new McpToolError("INVALID_PARAMS", "收件人邮箱格式无效");
      return sendMcpEmail(user, keyId, p);
    }

    case "crm_team_stats": {
      const customers = teamCustomers(user);
      const leads = store.leads.filter((l) => l.teamId === user.teamId);
      const deals = store.deals.filter((d) => d.teamId === user.teamId);
      const today = shanghaiToday();
      const followupsToday = store.customerActivities.filter(
        (a) => shanghaiDateKey(a.createdAt) === today && customers.some((c) => c.id === a.customerId),
      ).length;
      const leadsByStatus: Record<string, number> = {};
      for (const l of leads) leadsByStatus[l.status] = (leadsByStatus[l.status] ?? 0) + 1;
      const dealsByStage: Record<string, number> = {};
      for (const d of deals) dealsByStage[d.stage] = (dealsByStage[d.stage] ?? 0) + 1;
      return {
        customers: customers.length,
        leads: leads.length,
        leadsByStatus,
        deals: deals.length,
        dealsByStage,
        followupsToday,
      };
    }

    default:
      throw new McpToolError("METHOD_NOT_FOUND", `未知工具：${toolName}`);
  }
}

/** 校验调用方是否拥有某工具所需的权限。 */
export function checkToolScope(
  scopes: McpApiKeyScope[],
  tool: McpToolDefinition,
): boolean {
  return tool.scopes.some((s) => scopes.includes(s));
}

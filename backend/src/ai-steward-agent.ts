/**
 * AI 管家工具循环（Vercel AI SDK）。
 * 模型只负责理解上下文、连续调只读工具、提出写操作；写操作绝不在这里执行，
 * 一律转回既有确认卡（confirmToken）由用户确认后走 executeStewardMutation。
 * 会话历史与工作状态（当前客户/上一轮名单）存 CRM 自己的 module_state，
 * 权限在工具实现（routes/ai-steward.ts）里按角色现查，框架不碰数据。
 */
import { generateText, hasToolCall, stepCountIs, tool, type ModelMessage } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import type { SessionUser } from "./types.js";
import { getAiStewardConfigs } from "./server-core.js";
import {
  executeStewardQuery,
  getStewardPrompt,
  stewardTodayContext,
  stewardSanitizeHistoryDate,
  stewardRiskForIntent,
  type StewardIntent,
  type StewardMessage,
  type StewardParsedIntent,
  type StewardQueryContext,
  type StewardWorkingState,
} from "./ai-steward-service.js";

export interface StewardAgentContext {
  query: StewardQueryContext;
  /** 客户详情：客户+商机+订单+跟进+待办（已按权限收口）。 */
  getCustomerDetail: (idOrName: string) => Promise<unknown>;
  /** WhatsApp 会话原文（最近消息，已按权限收口）；供模型分析意向。 */
  getWhatsApp: (idOrName: string) => Promise<unknown>;
  /** WhatsApp 待回复会话列表（最后一条客户发来/未读，只读不标已读）。 */
  getWhatsAppPending: () => Promise<unknown>;
  /** 联网调研（国家风险/客户背调）；未配 Key 返回未开通说明，不编造。 */
  research?: (query: string, url?: string) => Promise<unknown>;
  /** 获客：找潜在客户/邮箱验证；未配如实标。 */
  prospect?: (query: string) => Promise<unknown>;
  verifyEmail?: (email: string) => Promise<unknown>;
  /** 公司知识库检索（已发布知识）。 */
  searchKnowledge?: (query: string) => Promise<unknown>;
  /** 公司资料（介绍/主营/官网），写话术引用；没填返回提示去哪填。 */
  companyProfile?: () => Promise<unknown>;
}

export type StewardAgentOutcome =
  | { kind: "answer"; summary: string; data: unknown; toolNames: string[]; workingState: StewardWorkingState }
  | { kind: "propose"; parsed: StewardParsedIntent; toolNames: string[]; workingState: StewardWorkingState };

const WRITE_TOOLS = [
  "propose_create_customer", "propose_update_customer", "propose_delete_customer",
  "propose_create_followup", "propose_create_todo", "propose_update_deal_stage",
  "propose_send_email", "propose_send_whatsapp", "propose_create_order",
  "propose_record_payment", "propose_create_shipment", "propose_update_shipment_status",
  "propose_create_document_draft", "propose_create_lead", "propose_create_knowledge_draft",
] as const;

const TOOL_INTENT: Record<string, StewardIntent> = {
  propose_create_customer: "create_customer",
  propose_update_customer: "update_customer",
  propose_delete_customer: "delete_customer",
  propose_create_followup: "create_followup",
  propose_create_todo: "create_todo",
  propose_update_deal_stage: "update_deal_stage",
  propose_send_email: "send_email",
  propose_send_whatsapp: "send_whatsapp",
  propose_create_order: "create_order",
  propose_record_payment: "record_payment",
  propose_create_shipment: "create_shipment",
  propose_update_shipment_status: "update_shipment_status",
  propose_create_document_draft: "create_document_draft",
  propose_create_lead: "create_lead",
  propose_create_knowledge_draft: "create_knowledge_draft",
};

/** 写工具入参 → 既有确认卡意图。纯函数，单测覆盖；这里不执行任何写操作。 */
export function stewardProposalFromTool(toolName: string, input: Record<string, unknown>): StewardParsedIntent | null {
  const intent = TOOL_INTENT[toolName];
  if (!intent) return null;
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || v === null || v === "") continue;
    params[k] = typeof v === "string" ? v.slice(0, 5000) : v;
  }
  // 备注别名归一：客户备注落 contactRemark，待办备注落 remark，确认卡才看得到。
  if (intent === "create_customer" || intent === "update_customer") {
    if (!params["contactRemark"] && (params["remark"] || params["note"])) params["contactRemark"] = params["remark"] ?? params["note"];
    delete params["remark"]; delete params["note"];
  }
  if (intent === "create_todo" && !params["remark"] && (params["note"] || params["contactRemark"])) {
    params["remark"] = params["note"] ?? params["contactRemark"]; delete params["note"]; delete params["contactRemark"];
  }
  const who = String(params["company"] ?? params["customerName"] ?? params["title"] ?? params["to"] ?? "");
  const what: Record<string, string> = {
    create_customer: `新建客户${who ? `「${who}」` : ""}`,
    update_customer: `修改客户${who ? `「${who}」` : ""}的资料`,
    delete_customer: `删除客户${who ? `「${who}」` : ""}`,
    create_followup: `给客户${who ? `「${who}」` : ""}记跟进`,
    create_todo: `新建待办${who ? `「${who}」` : ""}`,
    update_deal_stage: `把商机${who ? `「${who}」` : ""}推进到「${String(params["stage"] ?? "")}」`,
    send_email: `发邮件给 ${who}`,
    send_whatsapp: `发 WhatsApp 给客户${who ? `「${who}」` : ""}`,
    create_order: `新建订单${who ? `（${who}）` : ""}`,
    record_payment: `记回款${params["amount"] ? ` ${String(params["currency"] ?? "")} ${String(params["amount"])}` : ""}`,
    create_shipment: `新建发货单${who ? `（${who}）` : ""}`,
    update_shipment_status: `更新物流状态为「${String(params["status"] ?? "")}」`,
    create_document_draft: `生成${String(params["docType"] ?? "报价单/PI")}草稿${who ? `（${who}）` : ""}`,
    create_lead: `把潜在客户${who ? `「${who}」` : ""}加入线索`,
    create_knowledge_draft: `新建公司知识草稿「${String(params["title"] ?? "")}」（发布需主管审核）`,
  };
  return {
    intent, confidence: 1, params,
    riskLevel: stewardRiskForIntent(intent),
    explanation: what[intent] ?? intent,
  };
}

function trimForModel(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.slice(0, 800);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => trimForModel(v, depth + 1));
  if (value && typeof value === "object" && depth < 4) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/apiKey|password|secret|token|sessionData/i.test(k)) continue;
      out[k] = trimForModel(v, depth + 1);
    }
    return out;
  }
  return value;
}

const AGENT_RULES = `
你现在通过工具干活，规矩（固定，改不掉）：
- 结合完整对话历史和工作状态理解指代：「这个客户/他/他们/这三个/刚才那个」先看工作状态和上文名单，不要反问、不要说看不到上文。用户让你记住的代号/负责人/金额等，要能在后续轮次复述出来。
- 需要 CRM 数据时必须调工具查，不许凭记忆编客户、金额、日期、状态。查不到就如实说查不到。
- 日期只认系统注入的北京时间（见下方「当前日期时间」）：禁止根据工具返回的客户/待办/WhatsApp/订单时间戳、最新一条记录或对话内容推测今天日期；「明天上午9点」这类相对时间按注入日期换算成具体日期再提案。
- 可以连续调多个工具：先查客户，再查他的商机/订单/WhatsApp，综合后再回答。分析类问题（怎么促进成交、客户意向、紧急程度）要基于查到的真实数据给具体建议，不要只罗列名单答非所问。
- 分析 WhatsApp 客户时调 whatsapp_customer 拿会话原文，结论要引原话证据（客户说过什么），分清事实和推断；没会话就如实说没有。问 WhatsApp 待回复/未回复有几位、分别是谁、最后说了什么，必须调 whatsapp_pending，不许说查不到、没有这个能力。
- 写操作（新建/修改/删除客户、记跟进、建待办、推进商机、发邮件/WhatsApp、建订单、记回款、发货、报价单/PI草稿、线索入库、知识草稿）只能调 propose_* 工具提出，系统会弹确认卡给用户，确认前什么都不会执行。提出前先用只读工具把对象查准（拿到 customerId/dealId），不要猜 id。丢单必须问清原因，成交必须有客户确认依据。
- 身份只说自己是 Anywhere_CRM 的 AI 管家；被问模型时不猜、不报具体模型名，只说由超级管理员在 AI 配置里选定。闲聊不编生活经历（如吃饭、昨天做了什么）。
- 查国家最近风险/政策/物流、客户公司背调等外部信息，必须调 web_research 并引用来源链接和日期；工具说未开通就如实转告并指配置入口，绝不凭记忆编外部事实。找新潜在客户调 prospect_search，结果进线索必须 propose_create_lead 确认。公司/政策/流程/卖点问题先调 search_knowledge 和 company_profile，引用真实资料写话术，不留占位符；资料没填就提示去设置→公司资料填。
- 回答简洁说人话，先给结论再给依据；不用英文术语和内部字段名。`;

export async function runStewardAgent(input: {
  instruction: string;
  user: SessionUser;
  history: StewardMessage[];
  workingState?: StewardWorkingState;
  ctx: StewardAgentContext;
}): Promise<StewardAgentOutcome> {
  const configs = getAiStewardConfigs(input.user)
    .filter((c) => c.enabled && c.apiKey && c.baseUrl && c.model);
  if (!configs.length) throw new Error("AI 管家未开通：还没配置 AI 模型。");

  const state: StewardWorkingState = { ...(input.workingState ?? {}) };
  const toolNames: string[] = [];
  let lastData: unknown = null;
  let proposal: StewardParsedIntent | null = null;

  const noteCustomers = (data: unknown) => {
    const list = Array.isArray(data) ? data : [];
    const rows = list.filter((r): r is Record<string, unknown> =>
      Boolean(r) && typeof r === "object" && typeof (r as Record<string, unknown>)["id"] === "string"
      && typeof (r as Record<string, unknown>)["company"] === "string");
    if (rows.length) {
      state.lastCustomerIds = rows.slice(0, 20).map((r) => String(r["id"]));
      state.lastCustomerNames = rows.slice(0, 20).map((r) => String(r["company"]));
      if (rows.length === 1) {
        state.currentCustomerId = String(rows[0]!["id"]);
        state.currentCustomerName = String(rows[0]!["company"]);
      }
    }
  };

  const queryTool = (intent: StewardIntent) => async (params: Record<string, unknown>) => {
    const result = await executeStewardQuery(
      { intent, confidence: 1, params, riskLevel: "safe", explanation: "" }, input.ctx.query);
    lastData = result.data;
    noteCustomers(result.data);
    return trimForModel({ summary: result.summary, data: result.data });
  };
  const proposeTool = (name: string) => async (params: Record<string, unknown>) => {
    proposal = stewardProposalFromTool(name, params);
    return { proposed: true, note: "已提出，等待用户在确认卡上确认，尚未执行。" };
  };

  const tools = {
    search_customers: tool({
      description: "查客户。keyword 按公司/联系人模糊查；urgent=true 查紧急/需优先处理客户；names 用 | 连接查上文名单，check=won 核成交。",
      inputSchema: z.object({
        keyword: z.string().optional(), urgent: z.boolean().optional(),
        names: z.string().optional(), check: z.string().optional(),
      }),
      execute: async (p) => queryTool("query_customers")(p as Record<string, unknown>),
    }),
    customer_detail: tool({
      description: "查单个客户详情：资料、商机、订单、跟进记录、待办。给客户资料后接着分析/操作先调这个。",
      inputSchema: z.object({ customer: z.string().describe("客户 id 或公司名") }),
      execute: async ({ customer }) => {
        const data = await input.ctx.getCustomerDetail(customer);
        lastData = data;
        const c = (data as { customer?: Record<string, unknown> })?.customer;
        if (c?.["id"]) { state.currentCustomerId = String(c["id"]); state.currentCustomerName = String(c["company"] ?? ""); }
        return trimForModel(data);
      },
    }),
    whatsapp_customer: tool({
      description: "拿某客户的 WhatsApp 会话原文（最近消息），用于分析意向、情绪、卡点和下一步话术。",
      inputSchema: z.object({ customer: z.string().describe("客户 id 或公司名") }),
      execute: async ({ customer }) => {
        const data = await input.ctx.getWhatsApp(customer);
        lastData = data;
        return trimForModel(data);
      },
    }),
    whatsapp_pending: tool({
      description: "查 WhatsApp 待回复客户：有几位、分别是谁、未读数、最后一条客户原话。问待回复/未回复/谁还没回必须调这个。",
      inputSchema: z.object({}),
      execute: async () => {
        const data = await input.ctx.getWhatsAppPending();
        lastData = data;
        return trimForModel(data);
      },
    }),
    search_deals: tool({
      description: "查商机，keyword 按标题，stage 按阶段（询盘/已联系/已报价/样品/谈判/成交/丢单）。",
      inputSchema: z.object({ keyword: z.string().optional(), stage: z.string().optional() }),
      execute: async (p) => queryTool("query_deals")(p as Record<string, unknown>),
    }),
    search_products: tool({
      description: "查产品和价格。问产品一共有多少个/有哪些/名单/全部产品时 keyword 留空（不许把整句问题填进 keyword）；问某产品多少钱才填产品名。",
      inputSchema: z.object({ keyword: z.string().optional() }),
      execute: async (p) => queryTool("query_products")(p as Record<string, unknown>),
    }),
    search_leads: tool({
      description: "查线索，keyword 按公司/联系人。",
      inputSchema: z.object({ keyword: z.string().optional() }),
      execute: async (p) => queryTool("query_leads")(p as Record<string, unknown>),
    }),
    search_todos: tool({
      description: "查未完成待办，keyword 可选。",
      inputSchema: z.object({ keyword: z.string().optional() }),
      execute: async (p) => queryTool("query_todos")(p as Record<string, unknown>),
    }),
    search_orders: tool({
      description: "查订单，keyword 按单号/客户名，status 按状态。",
      inputSchema: z.object({ keyword: z.string().optional(), status: z.string().optional() }),
      execute: async (p) => queryTool("query_orders")(p as Record<string, unknown>),
    }),
    query_stats: tool({
      description: "查总盘：客户/线索/商机/成交/订单/待办数。",
      inputSchema: z.object({}),
      execute: async () => queryTool("query_stats")({}),
    }),
    web_research: tool({
      description: "联网调研：国家风险/关税/物流/合规、客户公司背调。返回带来源链接和日期；未配 Key 会明说未开通。给了具体网址可传 url 抓取该页。",
      inputSchema: z.object({ query: z.string(), url: z.string().optional() }),
      execute: async ({ query, url }) => {
        const data = input.ctx.research ? await input.ctx.research(query, url)
          : { notEnabled: true, note: "联网调研未开通" };
        lastData = data; return trimForModel(data);
      },
    }),
    prospect_search: tool({
      description: "获客找潜在客户公司（语义搜索）。结果只是候选，进线索需 propose_create_lead 确认；未配 Key 明说未开通。",
      inputSchema: z.object({ query: z.string().describe("如：德国 轮毂 进口商") }),
      execute: async ({ query }) => {
        const data = input.ctx.prospect ? await input.ctx.prospect(query)
          : { notEnabled: true, note: "获客搜索未开通" };
        lastData = data; return trimForModel(data);
      },
    }),
    verify_email: tool({
      description: "验证邮箱是否可达（safe/risky/invalid/unknown）。",
      inputSchema: z.object({ email: z.string() }),
      execute: async ({ email }) => trimForModel(input.ctx.verifyEmail ? await input.ctx.verifyEmail(email) : { status: "unknown", detail: "未开通" }),
    }),
    search_knowledge: tool({
      description: "查公司知识库（已发布）：公司介绍/品类卖点/案例/政策/流程。写话术、答公司问题先查这个并引用标题。",
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }) => {
        const data = input.ctx.searchKnowledge ? await input.ctx.searchKnowledge(query) : { hits: [] };
        lastData = data; return trimForModel(data);
      },
    }),
    company_profile: tool({
      description: "查公司资料：公司名/主营产品/官网/地址。写开发信/话术先调这个引用真实资料；没填会提示去哪填。",
      inputSchema: z.object({}),
      execute: async () => trimForModel(input.ctx.companyProfile ? await input.ctx.companyProfile() : {}),
    }),
    propose_create_customer: tool({
      description: "提出新建客户（弹确认卡，不直接执行）。company 必填。",
      inputSchema: z.object({
        company: z.string(), contact: z.string().optional(), email: z.string().optional(),
        phone: z.string().optional(), country: z.string().optional(),
        whatsapp: z.string().optional(), website: z.string().optional(),
        contactRemark: z.string().optional().describe("备注，用户说了备注必须填这里"),
        remark: z.string().optional().describe("备注别名"),
      }),
      execute: async (p) => proposeTool("propose_create_customer")(p as Record<string, unknown>),
    }),
    propose_update_customer: tool({
      description: "提出修改客户资料（弹确认卡）。customerId 必须先查准，只改用户明说的字段。",
      inputSchema: z.object({
        customerId: z.string(), customerName: z.string().optional(),
        company: z.string().optional(), contact: z.string().optional(), email: z.string().optional(),
        phone: z.string().optional(), country: z.string().optional(), whatsapp: z.string().optional(),
        website: z.string().optional(), stage: z.string().optional(),
        nextReminder: z.string().optional(), contactRemark: z.string().optional().describe("备注"),
        remark: z.string().optional().describe("备注别名"),
      }),
      execute: async (p) => proposeTool("propose_update_customer")(p as Record<string, unknown>),
    }),
    propose_delete_customer: tool({
      description: "提出删除客户（危险，弹确认卡）。customerId 必须先查准。",
      inputSchema: z.object({ customerId: z.string(), customerName: z.string().optional() }),
      execute: async (p) => proposeTool("propose_delete_customer")(p as Record<string, unknown>),
    }),
    propose_create_followup: tool({
      description: "提出给客户记跟进/提醒（弹确认卡）。customerId 必须先查准；nextReminder 的相对时间按系统注入的北京时间换算成具体日期，不许猜日期。",
      inputSchema: z.object({
        customerId: z.string(), customerName: z.string().optional(),
        content: z.string().optional(), nextReminder: z.string().optional(),
      }),
      execute: async (p) => proposeTool("propose_create_followup")(p as Record<string, unknown>),
    }),
    propose_create_todo: tool({
      description: "提出新建待办（弹确认卡）。title 必填，dueAt 可选；相对时间（如明天上午9点）按系统注入的北京时间换算成 YYYY-MM-DD HH:mm，不许猜日期。",
      inputSchema: z.object({
        title: z.string(), dueAt: z.string().optional(), related: z.string().optional(),
        remark: z.string().optional().describe("备注，用户说了备注必须填这里"),
      }),
      execute: async (p) => proposeTool("propose_create_todo")(p as Record<string, unknown>),
    }),
    propose_update_deal_stage: tool({
      description: "提出推进商机阶段（弹确认卡）。dealId 先查准；丢单带 reason，成交带 wonReason。",
      inputSchema: z.object({
        dealId: z.string().optional(), title: z.string().optional(), stage: z.string(),
        reason: z.string().optional(), wonReason: z.string().optional(),
      }),
      execute: async (p) => proposeTool("propose_update_deal_stage")(p as Record<string, unknown>),
    }),
    propose_send_email: tool({
      description: "提出发邮件（弹确认卡，显示收件人+全文）。收件人必须是本团队客户/线索邮箱。",
      inputSchema: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
      execute: async (p) => proposeTool("propose_send_email")(p as Record<string, unknown>),
    }),
    propose_send_whatsapp: tool({
      description: "提出发 WhatsApp 给客户（弹确认卡，显示客户+全文）。不填号码，号码只从客户档案取；customerId 先查准，body 必填全文。",
      inputSchema: z.object({ customerId: z.string(), customerName: z.string().optional(), body: z.string() }),
      execute: async (p) => proposeTool("propose_send_whatsapp")(p as Record<string, unknown>),
    }),
    propose_create_order: tool({
      description: "提出建订单（弹确认卡）。customerId 先查准；amount/currency/product/quantity/unitPrice/paymentTerm/incoterm 尽量齐全。",
      inputSchema: z.object({ customerId: z.string(), customerName: z.string().optional(), dealId: z.string().optional(),
        product: z.string().optional(), quantity: z.string().optional(), unitPrice: z.string().optional(),
        amount: z.string().optional(), currency: z.string().optional(), paymentTerm: z.string().optional(),
        incoterm: z.string().optional(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_create_order")(p as Record<string, unknown>),
    }),
    propose_record_payment: tool({
      description: "提出记回款（弹确认卡）。orderId 或 orderNo 定位订单，amount 必填，kind=deposit/final/other，receivedAt 到账日期。",
      inputSchema: z.object({ orderId: z.string().optional(), orderNo: z.string().optional(), customerName: z.string().optional(),
        amount: z.string(), currency: z.string().optional(), kind: z.string().optional(),
        receivedAt: z.string().optional(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_record_payment")(p as Record<string, unknown>),
    }),
    propose_create_shipment: tool({
      description: "提出建发货单（弹确认卡）。customerId/orderId 定位，courier/trackingCode/status 尽量齐全。",
      inputSchema: z.object({ customerId: z.string().optional(), customerName: z.string().optional(), orderId: z.string().optional(),
        courier: z.string().optional(), trackingCode: z.string().optional(), status: z.string().optional(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_create_shipment")(p as Record<string, unknown>),
    }),
    propose_update_shipment_status: tool({
      description: "提出更新物流状态（弹确认卡）。shipmentId 或 trackingCode 定位，status 填新状态。",
      inputSchema: z.object({ shipmentId: z.string().optional(), trackingCode: z.string().optional(), status: z.string(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_update_shipment_status")(p as Record<string, unknown>),
    }),
    propose_create_document_draft: tool({
      description: "提出生成报价单/PI 草稿（弹确认卡，草稿可在单据页导出 PDF）。docType=QUOTATION 或 PI，customerId 先查准，产品/数量/单价/币种/付款条款/有效期尽量齐全。",
      inputSchema: z.object({ docType: z.string().optional(), customerId: z.string(), customerName: z.string().optional(),
        dealId: z.string().optional(), product: z.string().optional(), quantity: z.string().optional(),
        unitPrice: z.string().optional(), amount: z.string().optional(), currency: z.string().optional(),
        paymentTerm: z.string().optional(), incoterm: z.string().optional(), validityDate: z.string().optional(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_create_document_draft")(p as Record<string, unknown>),
    }),
    propose_create_lead: tool({
      description: "提出把获客候选加入线索（弹确认卡）。company 必填，带来源 website/email/country。",
      inputSchema: z.object({ company: z.string(), contact: z.string().optional(), email: z.string().optional(),
        phone: z.string().optional(), country: z.string().optional(), website: z.string().optional(), remark: z.string().optional() }),
      execute: async (p) => proposeTool("propose_create_lead")(p as Record<string, unknown>),
    }),
    propose_create_knowledge_draft: tool({
      description: "提出新建公司知识草稿（弹确认卡，只落草稿，发布需主管在知识库审核）。title/summary/content 必填。",
      inputSchema: z.object({ title: z.string(), summary: z.string(), content: z.string(), keywords: z.string().optional() }),
      execute: async (p) => proposeTool("propose_create_knowledge_draft")(p as Record<string, unknown>),
    }),
  };

  const messages: ModelMessage[] = [
    // 历史压到最近 12 轮×800 字：旧版 20×1500 加工具 schema 包裹过大，
    // 上游中转站易回 502；指代所需信息在最近几轮足够。
    ...input.history.slice(-12).map((m): ModelMessage => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: stewardSanitizeHistoryDate(m.content.slice(0, 800)),
    })),
    { role: "user", content: `${input.instruction.slice(0, 2000)}\n（系统日期：${stewardTodayContext().split("。")[0]}。涉及日期以此为准，历史里的旧日期说法作废。）` },
  ];
  const stateText = [
    state.currentCustomerName ? `当前客户：${state.currentCustomerName}（id ${state.currentCustomerId ?? ""}）` : "",
    state.lastCustomerNames?.length ? `上一轮名单：${state.lastCustomerNames.join("、")}` : "",
  ].filter(Boolean).join("；");
  const system = `${stewardTodayContext()}\n${getStewardPrompt(input.user.teamId).prompt}\n${AGENT_RULES}\n再次强调：${stewardTodayContext()}${stateText ? `\n工作状态：${stateText}` : ""}`;

  let lastError: unknown = null;
  for (const config of configs) {
    // 上游 502/503/429 瞬时故障同配置重试一次（还没调过工具/没提案时才重试，
    // 防重复执行）；2027-01-02 实测上游连报 502、旧逻辑一次失败就回退再失败。
    for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const provider = createOpenAICompatible({
        name: "steward", baseURL: config.baseUrl, apiKey: config.apiKey,
      });
      const result = await generateText({
        model: provider(config.model),
        system, messages, tools,
        stopWhen: [stepCountIs(6), hasToolCall(...WRITE_TOOLS)],
        maxOutputTokens: 1200,
        temperature: 0.2,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(120_000),
        onStepFinish: ({ toolCalls }) => {
          for (const c of toolCalls ?? []) toolNames.push(c.toolName);
        },
      });
      state.updatedAt = new Date().toISOString();
      if (proposal) return { kind: "propose", parsed: proposal, toolNames, workingState: state };
      const summary = result.text.trim().slice(0, 5000);
      if (!summary) throw new Error("模型没有返回内容");
      return { kind: "answer", summary, data: lastData, toolNames, workingState: state };
    } catch (error) {
      lastError = error;
      const status = Number((error as { statusCode?: unknown; status?: unknown })?.statusCode
        ?? (error as { status?: unknown })?.status ?? 0)
        || Number(String(error instanceof Error ? error.message : error).match(/\b(429|502|503)\b/)?.[1] ?? 0);
      // 已提出写操作就不再重试，避免重复提案。
      if (proposal) break;
      if (attempt === 0 && [429, 502, 503].includes(status) && toolNames.length === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    }
    }
    if (proposal) break;
  }
  if (proposal) {
    state.updatedAt = new Date().toISOString();
    return { kind: "propose", parsed: proposal, toolNames, workingState: state };
  }
  throw lastError instanceof Error ? lastError : new Error("AI 管家工具循环失败");
}

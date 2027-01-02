/**
 * AI 管家 "大内总管" 服务 (AI Steward Service)
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #28、#27：大内总管上线、AI 管家自然语言操作
 *
 * 功能：
 * - 自然语言操作 CRM："帮我找一下上周联系过的客户"、"给张三发个邮件"
 * - 理解用户意图，执行相应操作
 * - 支持查询、创建、更新、删除客户、线索、商机
 * - 危险操作前确认，操作后反馈结果
 *
 * 安全注意：
 * - 所有操作按 teamId 隔离，跨租户一律拒绝
 * - 删除/批量操作必须经用户二次确认（confirmToken 机制）
 * - AI 提示词注入防护：用户输入经转义后才拼入提示词
 * - 操作审计：所有 AI 执行的操作写入审计日志
 * - 成本控制：单次对话 AI 调用上限，防止成本放大攻击
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "./types.js";
import { callAiModel, withFriendlyAiHttpError } from "./ai-model-runtime.js";
import { getAiStewardConfigs } from "./server-core.js";
import { BUSINESS_TIME_ZONE, shanghaiDateKeyPlusDays, shanghaiToday } from "./local-date.js";
import {
  deleteModuleRecord,
  persistModuleRecord,
  registerModuleStateLoader
} from "./module-state-persistence.js";

// ============================================================
// 类型定义
// ============================================================

export type StewardIntent =
  | "query_customers"      // 查询客户
  | "query_leads"          // 查询线索
  | "query_deals"          // 查询商机
  | "create_customer"      // 创建客户
  | "update_customer"      // 更新客户
  | "delete_customer"      // 删除客户
  | "query_followups"      // 查询跟进记录
  | "create_followup"      // 创建跟进
  | "query_todos"          // 查询待办
  | "create_todo"          // 新建待办
  | "query_orders"         // 查询订单
  | "query_products"       // 查询产品/价格
  | "update_deal_stage"    // 推进商机阶段（含丢单）
  | "send_email"           // 发送邮件
  | "send_whatsapp"        // 发送 WhatsApp（号码只从客户档案取）
  | "create_order"         // 建订单
  | "record_payment"       // 记回款
  | "create_shipment"      // 建发货单
  | "update_shipment_status" // 改物流状态
  | "create_document_draft"  // 报价单/PI 草稿
  | "create_lead"          // 获客结果进线索
  | "create_knowledge_draft" // 公司知识草稿（发布留人）
  | "query_stats"          // 查询统计
  | "chat"                 // 普通聊天/测试连通，直接回复
  | "unknown";             // 无法识别

export type StewardRiskLevel = "safe" | "confirm" | "dangerous";

export interface StewardParsedIntent {
  intent: StewardIntent;
  /** 置信度 0-1 */
  confidence: number;
  /** 提取的参数 */
  params: Record<string, unknown>;
  /** 风险等级 */
  riskLevel: StewardRiskLevel;
  /** 给用户的确认文案（危险操作） */
  confirmMessage?: string;
  /** AI 的内部理解说明（不直接发给用户，chat 尤其不许原样当回复） */
  explanation: string;
  /** chat 意图直接发给用户的回复（与内部 explanation 分开） */
  reply?: string;
}

export interface StewardExecutionResult {
  id: string;
  teamId: string;
  userId: string;
  /** 用户原始指令 */
  instruction: string;
  /** 解析出的意图 */
  intent: StewardIntent;
  /** 是否需要确认 */
  needsConfirm: boolean;
  /** 确认令牌（危险操作） */
  confirmToken?: string;
  /** 执行状态 */
  status: "pending_confirm" | "executed" | "failed" | "cancelled";
  /** 执行结果摘要 */
  resultSummary?: string;
  /** 返回的数据 */
  resultData?: unknown;
  confirmFields?: Array<{label:string;value:string}>;
  /** 错误信息 */
  error?: string;
  createdAt: string;
  executedAt?: string;
}

/** 工作状态：当前客户/上一轮名单，确定事实存自己库，不靠模型模糊记忆猜。 */
export interface StewardWorkingState {
  currentCustomerId?: string;
  currentCustomerName?: string;
  lastCustomerIds?: string[];
  lastCustomerNames?: string[];
  updatedAt?: string;
}

export interface StewardConversation {
  id: string;
  teamId: string;
  userId: string;
  messages: StewardMessage[];
  workingState?: StewardWorkingState;
  createdAt: string;
  updatedAt: string;
}

export interface StewardMessage {
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  executionId?: string;
}

// ============================================================
// 内存存储（后续迁移到 MySQL）
// ============================================================

const executions = new Map<string, StewardExecutionResult>();
const conversations = new Map<string, StewardConversation>();
// P0-3 FIX (2026-12-06): Pending confirms now carry the executionId, so the
// confirm route can update the execution record to executed/failed. Previously
// the confirm handler had no link to the execution and never updated it.
const pendingConfirms = new Map<string, StewardParsedIntent & { instruction: string; user: SessionUser; executionId: string }>();

// 止血第 1 件：执行记录/对话 write-through 落库（module_state_records），
// 重启灌回。pendingConfirms 含确认令牌与用户快照，故意不落库：
// 重启后待确认操作失效、需重新发起。confirmToken 也不进落库 payload。
const STEWARD_EXECUTIONS = "ai_steward_executions";
const STEWARD_CONVERSATIONS = "ai_steward_conversations";

function persistExecution(exec: StewardExecutionResult) {
  persistModuleRecord(
    STEWARD_EXECUTIONS,
    exec.id,
    exec.teamId,
    exec as unknown as Record<string, unknown>,
    ["confirmToken"]
  );
}

function persistConversation(conv: StewardConversation) {
  persistModuleRecord(
    STEWARD_CONVERSATIONS,
    conv.id,
    conv.teamId,
    conv as unknown as Record<string, unknown>
  );
}

registerModuleStateLoader("ai-steward", async (load) => {
  for (const record of await load(STEWARD_EXECUTIONS)) {
    const exec = record.payload as unknown as StewardExecutionResult;
    if (!exec?.id) continue;
    if (exec.status === "pending_confirm") {
      exec.status = "cancelled";
      exec.error = "服务重启，待确认操作已失效，请重新发起";
      persistExecution(exec);
    }
    executions.set(exec.id, exec);
  }
  for (const record of await load(STEWARD_CONVERSATIONS)) {
    const conv = record.payload as unknown as StewardConversation;
    if (conv?.id) conversations.set(conv.id, conv);
  }
});

// ============================================================
// 意图识别提示词
// ============================================================

/** 可编辑提示词默认值（超管可在页面改，存 module_state；见 getStewardPrompt）。 */
export const DEFAULT_STEWARD_PROMPT = `你是 Anywhere_CRM 的 AI 管家，用一句话帮用户查数据、办事情。说话简洁、直接、说人话，不吹捧，不编数据：查不到就说查不到，信息不够就指出缺什么，绝不猜客户、金额、日期或状态。

你能干的（只做这些，做不到的如实说做不到，并指去对应页面手动操作）：
【查】query_customers 查客户（params: name/company/keyword；问紧急/需要优先处理/急需跟进的客户时 params 加 urgent=true，系统按逾期待办、逾期跟进、长期未跟进、商机下一步逾期推断排序，不要说没有「紧急」标记就查不了）；query_leads 查线索（name/company/keyword）；query_deals 查商机（keyword/stage）；query_todos 查待办（keyword）；query_orders 查订单（keyword/status）；query_products 查产品和价格（keyword 填产品名，如轮毂；问多少钱/价格/报价一律查产品库，不要让人去产品页自己看）；query_followups 查跟进提醒；query_stats 查报表统计（客户/线索/商机/订单数、商机金额、成交数、待办数）。查询结果由系统列具体条目，你只负责选对意图和参数。
【办·都要用户确认后才执行】create_customer 新建客户（company 必填，contact/email/phone/country/whatsapp/website 可选）；update_customer 改客户（customerId 必填，只改用户明说的字段）；create_followup 给客户记跟进/提醒（customerId、content、nextReminder）；create_todo 新建待办（title 必填，dueAt 可选，related 可选）；update_deal_stage 推进商机阶段（dealId 或 title 定位商机，stage 填目标阶段：询盘/已联系/已报价/样品/谈判/成交/丢单；丢单必须带 reason 丢单原因，成交必须带 wonReason 成交依据）；send_email 发邮件（to/subject/body，收件人必须是本团队客户或线索邮箱）。
【危险】delete_customer 删除客户（customerId 必填，必须二次确认）。
【聊天】chat 普通聊天、打招呼、问你能干什么，把直接回复写进 reply；unknown 听不懂或超出能力范围。

销售打法（借鉴 sales-skills，写开发信/跟进话术时用）：先讲对方的痛点和收益再讲产品；一封信一个明确下一步（约 15 分钟电话/发样品/发报价）；标题短、带对方公司或产品名；跟进换角度不重复催（新案例/新价格/新交期）；发信前提醒验证邮箱、无效地址不发护域名；不承诺没核实的价格交期。
规矩：
- 结合最近对话理解指代：「这三个客户/他们/刚才那些/上面列的」指最近一轮系统列出的条目，把具体名字放进 params（多个名字用 | 连接放 names；问他们有没有成交/订单时 params 加 check=won），不要反问是哪几个、不要说看不到上文。
- 用户没说清是哪个客户/商机且上文也没有时不要瞎猜 id：params 里放 name/company/title 关键词让系统定位，或选 unknown 并在 reply 里问清是哪一个。
- 写操作一律 riskLevel=confirm（删除 dangerous），explanation 写清将要做什么、对象是谁，让用户确认卡上看得懂。
- 时间说人话转标准：今天/明天/本周/上周/逾期等一律按系统注入的北京时间换算（如「明天上午9点」→ 明天日期 + 09:00 放进 dueAt/nextReminder），不许自己猜今天是几号。
- 回复简洁：能一句说清不说三句；不重复用户原话；不用英文术语和内部字段名对用户说话。`;

/** 固定契约后缀：JSON 格式/风险/防泄漏规则系统写死，超管改提示词也改不掉，防改坏。 */
const STEWARD_PROMPT_CONTRACT = `输出 JSON 格式：
{
  "intent": "操作类型",
  "confidence": 0.0-1.0,
  "params": {"提取的参数，如 name, company, timeRange 等"},
  "riskLevel": "safe|confirm|dangerous",
  "explanation": "内部理解说明，只给系统看，绝不发给用户",
  "reply": "仅 chat 时填：直接对用户说的话，如问候的回应；不要写判断过程"
}

风险等级规则：
- safe: 纯查询操作、普通聊天
- confirm: 创建、更新、创建跟进、新建待办、推进商机阶段、发送邮件（需用户确认）
- dangerous: 删除、批量操作（必须二次确认）

能力补充（固定，自定义提示词也改不掉）：
- 日期只认系统注入的北京时间（见下方「当前日期时间」）：禁止根据客户/待办/WhatsApp/订单等业务数据的时间戳、最新一条记录或对话内容推测今天日期；业务时间戳只表示该记录的发生时间。
- query_products 查产品/价格（params: keyword 产品名）：问某产品多少钱/价格/报价时必须选它查产品库，不许说查不了、不许让人去产品页自己看；产品库没录入由系统如实回报。
- 问紧急/急需/需要优先处理的客户：选 query_customers 且 params.urgent=true，系统按逾期待办、逾期跟进、长期未跟进、商机下一步逾期推断排序；不许以「没有紧急标记」为由拒绝。
- 结合最近对话解析指代：「这几个/这三个客户/他们/刚才那些/上面列的」指最近一轮列出的条目，把具体名字用 | 连接放 params.names；问他们有没有成交/订单时再加 params.check="won"。上文有名单时不许反问是哪几个、不许说看不到。
注意：
- 只输出 JSON，不要输出其他内容
- explanation 是内部判断，禁止写进 reply；reply 里不许出现「用户打招呼/属于普通聊天/判断为/无需操作」这类分析口吻，只说对用户的话
- params 中的值必须是字符串、数字或布尔值，不要嵌套对象
- 时间表达要转换为标准格式，如 "上周" -> {"timeRange": "last_week"}`;

// ============================================================
// 管家提示词（超管页面可改，按团队存，保存即生效）
// ============================================================

const STEWARD_PROMPTS = "ai_steward_prompts";

export interface StewardPromptState {
  prompt: string;
  isCustom: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

const stewardPrompts = new Map<string, { prompt: string; updatedAt: string; updatedBy: string }>();

registerModuleStateLoader("ai-steward-prompt", async (load) => {
  for (const record of await load(STEWARD_PROMPTS)) {
    const payload = record.payload as { prompt?: string; updatedAt?: string; updatedBy?: string };
    if (record.teamId && typeof payload.prompt === "string" && payload.prompt.trim()) {
      stewardPrompts.set(record.teamId, {
        prompt: payload.prompt,
        updatedAt: payload.updatedAt ?? "",
        updatedBy: payload.updatedBy ?? "",
      });
    }
  }
});

export function getStewardPrompt(teamId: string): StewardPromptState {
  const custom = stewardPrompts.get(teamId);
  if (!custom) return { prompt: DEFAULT_STEWARD_PROMPT, isCustom: false };
  return { prompt: custom.prompt, isCustom: true, updatedAt: custom.updatedAt, updatedBy: custom.updatedBy };
}

export function setStewardPrompt(teamId: string, prompt: string, updatedBy: string): StewardPromptState {
  const entry = { prompt: prompt.trim(), updatedAt: new Date().toISOString(), updatedBy };
  stewardPrompts.set(teamId, entry);
  persistModuleRecord(STEWARD_PROMPTS, teamId, teamId, { ...entry });
  return { prompt: entry.prompt, isCustom: true, updatedAt: entry.updatedAt, updatedBy: entry.updatedBy };
}

export function resetStewardPrompt(teamId: string): StewardPromptState {
  stewardPrompts.delete(teamId);
  deleteModuleRecord(STEWARD_PROMPTS, teamId);
  return { prompt: DEFAULT_STEWARD_PROMPT, isCustom: false };
}

/**
 * 系统注入的当前日期时间（北京时间，唯一可信）。
 * 2027-01-02 大哥截图：管家没拿到今天日期，竟拿最新一条待办的创建时间和
 * WhatsApp 最后一条消息时间猜「今天是 2026-12-19」，「明天上午9点」也跟着错。
 * 以后每次调用模型都注入这一段（固定，自定义提示词改不掉），相对时间
 * （今天/明天/后天/本周/本月/逾期/等了多久）一律以此换算。
 * now 只为测试注入固定时钟。
 */
export function stewardTodayContext(now: Date = new Date()): string {
  const today = shanghaiToday(now);
  const tomorrow = shanghaiDateKeyPlusDays(1, now);
  const dayAfter = shanghaiDateKeyPlusDays(2, now);
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: BUSINESS_TIME_ZONE, weekday: "long",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `当前日期时间（系统注入，唯一可信，固定改不掉）：北京时间（${BUSINESS_TIME_ZONE}）${today} ${part("weekday")} ${part("hour")}:${part("minute")}。今天是 ${today}，明天是 ${tomorrow}，后天是 ${dayAfter}。
日期规矩：涉及今天/明天/后天/本周/本月/逾期/等了多久，一律以上面注入的北京时间换算；禁止根据客户/待办/WhatsApp/订单等业务数据的时间戳、最新一条记录或对话内容推测今天日期——业务时间戳只表示该记录的发生时间，不代表今天。用户问今天几号、明天是几号，直接按注入日期回答，不要反问、不要展示推测过程。`;
}

/** 实际发给模型的系统提示词：可编辑部分（自定义或默认）+ 固定契约后缀 + 注入北京时间。 */
export function buildStewardSystemPrompt(teamId: string, now: Date = new Date()): string {
  return `${getStewardPrompt(teamId).prompt}\n\n${STEWARD_PROMPT_CONTRACT}\n\n${stewardTodayContext(now)}`;
}

// ============================================================
// 意图解析
// ============================================================

/** 转义用户输入，防止提示词注入 */
function escapeForPrompt(input: string): string {
  return input
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .slice(0, 2000); // 长度上限
}

/** 风险等级以意图为准，不信模型自报：写操作一律确认、删除一律危险、查询/聊天一律安全。
 *  旧逻辑漏了 create_followup，模型报 safe 时会走到「需要确认」文案却没生成确认令牌，
 *  前端没有确认卡可点（2026-12-23 大哥实测）。 */
export function stewardRiskForIntent(intent: StewardIntent): StewardRiskLevel {
  if (intent === "delete_customer") return "dangerous";
  if (["create_customer", "update_customer", "create_followup", "create_todo", "update_deal_stage", "send_email", "send_whatsapp", "create_order", "record_payment", "create_shipment", "update_shipment_status", "create_document_draft", "create_lead", "create_knowledge_draft"].includes(intent)) return "confirm";
  return "safe";
}

/** 纯问候/道谢/应答走本地固定回复，不经模型：既不泄漏内部判断，也不吃慢模型超时。
 *  2026-12-23 大哥发「哈喽」，模型把 explanation 里的内部判断当回复发了出来。 */
/** 历史里管家曾经猜错的「今天是某日」会污染后续轮次，喂模型前一律改成注入日期。 */
export function stewardSanitizeHistoryDate(text: string, now: Date = new Date()): string {
  const today = shanghaiToday(now);
  return text.replace(/今天是\s*\d{4}-\d{2}-\d{2}/g, `今天是 ${today}`)
    .replace(/当前日期(?:是|为)?\s*\d{4}-\d{2}-\d{2}/g, `当前日期是 ${today}`);
}

/** 日期问句本地直答：提示词注入压不住历史错日期时，确定性答案兜底，不经模型。 */
export function stewardDateReply(instruction: string, now: Date = new Date()): string | null {
  const raw = instruction.trim();
  const today = shanghaiToday(now);
  const tomorrow = shanghaiDateKeyPlusDays(1, now);
  const dayAfter = shanghaiDateKeyPlusDays(2, now);
  const weekday = new Intl.DateTimeFormat("zh-CN", { timeZone: BUSINESS_TIME_ZONE, weekday: "long" }).format(now);
  if (/^(?:今天(?:是)?(?:几月几号|几号|什么日期|哪一天)|今天日期|现在几号|当前日期)[？?。!！\s]*$/u.test(raw))
    return `今天是 ${today}（${weekday}，北京时间）。`;
  if (/^(?:明天(?:是)?(?:几月几号|几号|什么日期|哪一天)|明天日期)[？?。!！\s]*$/u.test(raw))
    return `明天是 ${tomorrow}（北京时间），今天是 ${today}。`;
  const m = raw.match(/(今天|明天|后天)(?:上午|早上)?\s*(\d{1,2})\s*[点:：](\d{2})?/u);
  if (m && /几号|哪天|什么日期|具体时间|对应/.test(raw)) {
    const d = m[1] === "今天" ? today : m[1] === "明天" ? tomorrow : dayAfter;
    return `「${m[1]}${m[2]}点${m[3] ? m[3] + "分" : ""}」是 ${d} ${m[2]!.padStart(2, "0")}:${m[3] ?? "00"}（北京时间）。今天是 ${today}。`;
  }
  return null;
}

export function stewardSmallTalkReply(instruction: string): string | null {
  const raw = instruction.trim();
  const dateReply = stewardDateReply(raw);
  if (dateReply) return dateReply;
  if (/^(?:你(?:是|用的)?(?:什么|啥|哪个)模型|你是谁|你的模型(?:是|叫)?什么|模型身份)[？?。!！\s]*$/u.test(raw)) return "我是 Anywhere_CRM 的 AI 管家。底层模型由超级管理员在 AI 配置里选定，我这边不展示具体模型名；查客户、商机、WhatsApp 和办 CRM 的事直接说就行。";
  if (/^(?:你昨天吃了啥|你昨天吃了什么|你吃了吗)[？?。!！\s]*$/u.test(raw)) return "我不吃饭，也没有昨天的生活记录。想让我查客户、待办或 WhatsApp，直接说就行。";
  const text = raw.replace(/[\s!！。．.,，~～👍🙏😊😀]+$/u, "");
  if (/^(?:谢谢|感谢|多谢|辛苦了|thanks|thank you)$/iu.test(text)) return "不客气，有事直接说就行。";
  if (/^(?:好的|好|嗯|哦|明白了|知道了|收到|ok|okay)$/iu.test(text)) return "好的。";
  if (/^(?:你好|您好|嗨|哈喽|哈啰|hello|hi|hey|早上好|上午好|下午好|晚上好|在吗|在么)$/iu.test(text)) {
    return "你好，我在。想查什么，或想让我在 CRM 里做什么，直接说就行。";
  }
  return null;
}

/** 内部判断口吻（分析用户意图的话）不许发给用户。 */
const STEWARD_META_REPLY = /用户(?:说|发|打|问|想|的|只是|在)|意图|判断为|识别为|解析为|属于(?:普通)?(?:聊天|问候|打招呼)|普通聊天|无需操作|不操作\s*CRM|打招呼|explanation|intent/iu;

export const STEWARD_CHAT_FALLBACK = "你好，我在。想查什么，或想让我在 CRM 里做什么，直接说就行。";

/** chat 回复只认 reply 字段且过内部判断过滤；explanation 永不原样外发。 */
export function stewardChatReply(parsed: StewardParsedIntent): string {
  const reply = (parsed.reply ?? "").trim().slice(0, 500);
  if (reply && !STEWARD_META_REPLY.test(reply)) return reply;
  return STEWARD_CHAT_FALLBACK;
}

/** 从最近一轮系统列出的客户名单里取名字（「找到 N 个客户：1. 公司 · 联系人…」）。 */
export function stewardLastListedCustomers(history: StewardMessage[]): string[] {
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i]!;
    if (msg.role !== "assistant" || !/找到 \d+ 个(?:需要优先处理的)?客户/.test(msg.content)) continue;
    const names = [...msg.content.matchAll(/^\d+\.\s*([^·\n]+?)(?:\s*·|\s*$)/gm)]
      .map((m) => m[1]!.trim()).filter(Boolean);
    if (names.length) return names;
  }
  return [];
}

/** 产品关键词清洗：模型/旧解析把整句问题填进 keyword 时，剥掉问句词只留产品名；
 *  剥完为空 = 查全部（总数/名单问句）。服务端兜底，不靠模型自觉。 */
export function stewardProductKeyword(raw: string): string {
  const cleaned = raw
    .replace(/系统里|系统内|系统|咱们的|咱们|我们的|我们|你们的|你们|产品库里|产品库|一共有多少个|一共多少个|共有多少个|总共有多少|一共|总共|共有|有多少个|有多少|多少钱|多少个|多少款|多少|几个|几款|有哪些|有什么|分别叫什么|叫什么|产品列表|产品名单|产品清单|列表|名单|清单|价格是多少|价格多少|价格表|价格|报价|售价|单价|库存|查一下|帮我查|帮我看看|帮我|给我|查|看看|看一下|列出来|列一下|列出|名称和价格|名称|名字|没有的标出来|没有|没填|未填|标出来|标出|标注|标明|注明|发我|请问|请|现在|目前|录了|卖什么|卖的|全部|所有|都有|信息|产品|一对|一个|一套|一件|一台|呢|吗|啊|呀|的|是|有|都|和|以及|？|\?|。|，|,|；|;|：|:/g, " ")
    .trim().replace(/\s+/g, " ");
  // 剥完仍像整句（长且带空格分段）多半不是产品名，按查全部处理，防「没找到整句」。
  if (cleaned.length > 24) return "";
  return cleaned;
}

/** 明确问法本地直达，不靠模型/自定义提示词猜（2027-01-02 大哥截图三连蠢）：
 *  产品价格查产品库、紧急客户按逾期/未跟进推断、指代上文名单查成交。 */
export function stewardLocalIntent(instruction: string, history: StewardMessage[] = []): StewardParsedIntent | null {
  const text = instruction.trim();
  // 产品总数/名单/价格问句本地直达（复验未过：整句被当产品名搜）。
  // 只认产品域单问；带客户/商机/订单/WhatsApp/新建等跨域或写操作交给工具循环，
  // 但工具循环那边有 stewardProductKeyword 服务端兜底，整句进 keyword 也会被剥空查全部。
  if ((/产品/.test(text) || /(咱们|我们|你们)卖什么/.test(text))
    && /(多少|几个|几款|有哪些|有什么|列表|名单|清单|叫什么|价格|报价|多少钱|查|看看|库存|列出来|发我|信息|卖什么|录了)/.test(text)
    && !/(客户|商机|订单|成交|待办|whatsapp|新建|创建|添加|删除|修改|发报价|做报价|给.+报价|分析|建议|促进|推进|推荐)/iu.test(text)) {
    const clean = stewardProductKeyword(text);
    // 问总数/全部名单时 keyword 必须为空（复验原句「…一共有多少个，列出名称和价格，
    // 没有的标出来」残词曾被当产品名）；问具体产品才带 clean。
    const asksAll = /(一共有多少|一共多少|总共有|有哪些产品|全部产品|所有产品|产品清单|产品名单|产品列表)/.test(text);
    return { intent: "query_products", confidence: 1, params: !asksAll && clean ? { keyword: clean } : {}, riskLevel: "safe", explanation: "" };
  }
  // 复合/分析类问题不走本地快路（2027-01-02 实测：「复述代号+怎么促进成交+
  // 分析WhatsApp待回复」被「刚才+成交」误截成查成交名单，WhatsApp 分析根本没触发；
  // 「这个月成交了多少」被「这+成交」误截）。这类交给工具循环综合查办。
  if (/whatsapp|分析|建议|怎么|如何|复述|代号|记住|负责人是|金额是|下一步|促进|推进|签单|待回复|未回复|意向|话术/iu.test(text)) return null;
  if (text.length > 40) return null;
  // 指代上文名单问成交/订单/商机（只认明确指代名单的说法，不认「这个月」等时间词）
  if (/(这三个|这几个|这些客户|那些客户|他们|她们|上述客户|刚才那几个|上面那几个)/.test(text) && /(成交|订单|商机|赢单|签单)/.test(text)) {
    const names = stewardLastListedCustomers(history);
    if (names.length) {
      return { intent: "query_customers", confidence: 1, params: { names: names.join("|"), check: "won" }, riskLevel: "safe", explanation: "" };
    }
  }
  // 紧急/需要处理客户
  if (/客户/.test(text) && /(紧急|急需|急着|优先处理|需要处理|要处理|需处理|急需解决|需要我.*解决|催办|跟进.*急)/.test(text)
    && !/(新建|创建|添加|删除|修改|编辑)/.test(text)) {
    return { intent: "query_customers", confidence: 1, params: { urgent: true }, riskLevel: "safe", explanation: "" };
  }
  // 产品价格（排除问客户/商机/订单金额的说法）
  if (/(多少钱|价格|售价|报价|单价|产品库|有哪些产品|产品列表|查产品|找产品)/.test(text) && !/(客户|商机|订单|成交|待办|发报价|做报价|给.*报价)/.test(text)) {
    const keyword = stewardProductKeyword(text.replace(/对了|这个|那个|找产品/g, " "));
    return { intent: "query_products", confidence: 1, params: keyword ? { keyword } : {}, riskLevel: "safe", explanation: "" };
  }
  return null;
}

export async function parseStewardIntent(
  instruction: string,
  user: SessionUser,
  history: StewardMessage[] = []
): Promise<StewardParsedIntent> {
  const configs = getAiStewardConfigs(user)
    .filter((item) => item.enabled && item.apiKey && item.baseUrl && item.model);
  if (!configs.length) {
    throw new Error("AI 管家未开通：还没配置 AI 模型，配好后才能用一句话操作 CRM；其他功能不受影响。");
  }

  // 纯问候本地直回（配置检查之后，未开通仍如实报错，不假装能聊）。
  const smallTalk = stewardSmallTalkReply(instruction);
  if (smallTalk) {
    return { intent: "chat", confidence: 1, params: {}, riskLevel: "safe", explanation: "", reply: smallTalk };
  }
  const local = stewardLocalIntent(instruction, history);
  if (local) return local;

  const escaped = escapeForPrompt(instruction);
  // 带最近对话给模型解析指代（旧逻辑只发单句，「这三个客户」必然听不懂）。
  const recent = history.slice(-10)
    .map((m) => `${m.role === "user" ? "用户" : "管家"}：${escapeForPrompt(stewardSanitizeHistoryDate(m.content.slice(0, 600)))}`)
    .join("\n");
  const prompt = `${buildStewardSystemPrompt(user.teamId)}${recent ? `\n\n最近对话（解析「这几个/他们/刚才」等指代用）：\n${recent}` : ""}\n\n用户指令："${escaped}"\n\n请输出 JSON：`;

  // 意图 JSON 很短：限输出长度让慢模型少生成、少超时；后端给满 120 秒，
  // 前端聊天请求同步放宽到 150 秒（旧前端 30 秒先掐断，模型还没回就报超时）。
  // 多份可用配置时逐个试：上游 404/429/5xx（渠道下线、限流、故障）自动换下一份，
  // 全失败才把最后一份的人话报错抛给用户（2026-12-25 中转站全部模型 404 实测）。
  let result = "";
  let lastError: unknown = null;
  for (const config of configs) {
    // 上游 502/503 多为渠道瞬时故障（2027-01-02 实测同一分钟连报 502）：
    // 同配置隔 1.5 秒重试一次，再不行才换下一份/报错。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = await callAiModel(config, prompt, 12_000, undefined, 120_000, 400); // 旧值2000会把系统提示词+历史+用户指令截掉（管家蠢根因之一）
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        const status = Number((error as { httpStatus?: unknown })?.httpStatus || 0);
        if (![404, 429].includes(status) && status < 500) throw withFriendlyAiHttpError(error);
        if (attempt === 0 && status >= 500) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (!lastError) break;
  }
  if (lastError) throw withFriendlyAiHttpError(lastError);
  const text = result.trim();

  // 提取 JSON（可能被 markdown 包裹）
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      intent: "unknown",
      confidence: 0,
      params: {},
      riskLevel: "safe",
      explanation: "无法理解您的指令，请换个说法试试",
    };
  }

  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      intent?: string;
      confidence?: number;
      params?: Record<string, unknown>;
      riskLevel?: string;
      explanation?: string;
      reply?: string;
    };

    const validIntents: StewardIntent[] = [
      "query_customers", "query_leads", "query_deals",
      "create_customer", "update_customer", "delete_customer",
      "query_followups", "create_followup", "query_todos", "create_todo",
      "query_orders", "query_products", "update_deal_stage", "send_email",
      "query_stats", "chat", "unknown",
    ];
    const intent = validIntents.includes(parsed.intent as StewardIntent)
      ? (parsed.intent as StewardIntent)
      : "unknown";

    const finalRisk = stewardRiskForIntent(intent);

    return {
      intent,
      confidence: typeof parsed.confidence === "number" ? Math.min(1, Math.max(0, parsed.confidence)) : 0.5,
      params: parsed.params ?? {},
      riskLevel: finalRisk,
      explanation: parsed.explanation ?? "已理解您的指令",
      reply: typeof parsed.reply === "string" ? parsed.reply : undefined,
    };
  } catch {
    return {
      intent: "unknown",
      confidence: 0,
      params: {},
      riskLevel: "safe",
      explanation: "解析指令时出错，请换个说法试试",
    };
  }
}

// ============================================================
// 执行操作（查询类 - 安全）
// ============================================================

export interface StewardQueryContext {
  getCustomers: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getLeads: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getDeals: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getFollowups: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getTodos: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getOrders: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getProducts: (filters: Record<string, unknown>) => Promise<unknown[] | { total: number; items: unknown[] }>;
  getStats: () => Promise<Record<string, unknown>>;
}

/** 查询回复列具体结果（最多 10 条），不只报个数；字段缺失就跳过，绝不编。 */
function stewardListSummary(label: string, list: Array<Record<string, unknown>>, line: (r: Record<string, unknown>) => string): string {
  if (!list.length) return `没找到${label}。`;
  const lines = list.slice(0, 10).map((r, i) => `${i + 1}. ${line(r)}`);
  const more = list.length > 10 ? `\n…共 ${list.length} 条，只列前 10 条。` : "";
  return `找到 ${list.length} 个${label}：\n${lines.join("\n")}${more}`;
}
const sField = (r: Record<string, unknown>, ...keys: string[]): string => {
  for (const k of keys) { const v = r[k]; if (typeof v === "string" && v.trim()) return v.trim(); if (typeof v === "number") return String(v); }
  return "";
};

export async function executeStewardQuery(
  parsed: StewardParsedIntent,
  ctx: StewardQueryContext
): Promise<{ summary: string; data: unknown }> {
  switch (parsed.intent) {
    case "query_customers": {
      const data = await ctx.getCustomers(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      const line = (r: Record<string, unknown>) => [
        sField(r, "company", "name"), sField(r, "contact"), sField(r, "stage"), sField(r, "country"),
        sField(r, "ownerName") ? `负责人 ${sField(r, "ownerName")}` : "", sField(r, "urgentReason"), sField(r, "wonInfo"),
      ].filter(Boolean).join(" · ");
      if (parsed.params["urgent"]) {
        return {
          summary: list.length
            ? stewardListSummary("需要优先处理的客户（按逾期待办/逾期跟进/长期未跟进推断）", list, line)
            : "没有明显紧急的客户：按逾期待办、逾期跟进、长期未跟进看，都还不急。",
          data: list.slice(0, 20),
        };
      }
      if (parsed.params["check"] === "won") {
        return {
          summary: list.length
            ? stewardListSummary("客户的成交情况", list, line)
            : "上文那几个客户在客户库里没对上，名字可能改过，去客户页核对一下。",
          data: list.slice(0, 20),
        };
      }
      return {
        summary: stewardListSummary("客户", list, line),
        data: list.slice(0, 20),
      };
    }
    case "query_products": {
      // 服务端兜底：工具循环/旧解析把整句问题塞进 keyword 时剥空查全部，
      // 不许再出现「没找到『系统里产品一共有多少个…』」。
      const keyword = stewardProductKeyword(typeof parsed.params["keyword"] === "string" ? parsed.params["keyword"] : "");
      const data = await ctx.getProducts(keyword ? { keyword } : {});
      const wrapped = data as { total?: number; items?: Array<Record<string, unknown>> };
      const list = Array.isArray(data) ? data as Array<Record<string, unknown>> : (wrapped.items ?? []);
      const total = typeof wrapped.total === "number" ? wrapped.total : list.length;
      if (!list.length) {
        return {
          summary: keyword ? `产品库里没找到「${keyword}」，可能还没录入产品库。录入后我就能直接报价格。` : "产品库里现在一共 0 个产品，还没录入。录入后我就能直接报价格。",
          data: [],
        };
      }
      return {
        summary: (!keyword ? `产品库里一共 ${total} 个产品${total > list.length ? `（先列 ${list.length} 个）` : ""}：\n` : total > list.length ? `产品共 ${total} 个（先列 ${list.length} 个）：\n` : "") + stewardListSummary("产品", list, (r) => [
          sField(r, "nameZh", "nameEn"), sField(r, "model"),
          sField(r, "price") ? `${sField(r, "currency")} ${sField(r, "price")}${sField(r, "unit") ? `/${sField(r, "unit")}` : ""}` : "未填价格",
          sField(r, "moq") ? `起订 ${sField(r, "moq")}` : "",
          sField(r, "stock") ? `库存 ${sField(r, "stock")}` : "",
        ].filter(Boolean).join(" · ")),
        data: list.slice(0, 20),
      };
    }
    case "query_leads": {
      const data = await ctx.getLeads(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: stewardListSummary("线索", list, (r) => [sField(r, "company", "name"), sField(r, "contact"), sField(r, "status", "stage")].filter(Boolean).join(" · ")),
        data: list.slice(0, 20),
      };
    }
    case "query_deals": {
      const data = await ctx.getDeals(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: stewardListSummary("商机", list, (r) => [sField(r, "title"), sField(r, "stage"), sField(r, "currency") && sField(r, "amount") ? `${sField(r, "currency")} ${sField(r, "amount")}` : sField(r, "amount")].filter(Boolean).join(" · ")),
        data: list.slice(0, 20),
      };
    }
    case "query_followups": {
      const data = await ctx.getFollowups(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: stewardListSummary("跟进提醒", list, (r) => [sField(r, "company"), sField(r, "nextReminder")].filter(Boolean).join(" · ")),
        data: list.slice(0, 20),
      };
    }
    case "query_todos": {
      const data = await ctx.getTodos(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: stewardListSummary("待办", list, (r) => {
          const due = sField(r, "dueAt").slice(0, 10);
          const overdue = !r["done"] && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < shanghaiToday();
          return [sField(r, "title"), sField(r, "dueAt"), r["done"] ? "已完成" : overdue ? `已逾期（今天 ${shanghaiToday()}）` : "未完成", sField(r, "remark") ? `备注 ${sField(r, "remark")}` : ""].filter(Boolean).join(" · ");
        }),
        data: list.slice(0, 20),
      };
    }
    case "query_orders": {
      const data = await ctx.getOrders(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: stewardListSummary("订单", list, (r) => [sField(r, "orderNo"), sField(r, "customerName"), sField(r, "status"), sField(r, "currency") && sField(r, "amount") ? `${sField(r, "currency")} ${sField(r, "amount")}` : sField(r, "amount")].filter(Boolean).join(" · ")),
        data: list.slice(0, 20),
      };
    }
    case "query_stats": {
      const data = await ctx.getStats();
      const n = (k: string) => (typeof data[k] === "number" ? data[k] : 0);
      return {
        summary: `客户 ${n("totalCustomers")} 个 · 线索 ${n("totalLeads")} 条 · 商机 ${n("totalDeals")} 个（成交 ${n("wonDeals")} 个，商机金额合计 ${n("totalDealAmount")}）· 订单 ${n("totalOrders")} 个 · 未完成待办 ${n("openTodos")} 项。`,
        data,
      };
    }
    case "chat":
      // 只回问候/直接回复，内部 explanation 永不原样外发。
      return { summary: stewardChatReply(parsed), data: null };
    case "unknown":
      // 同样不外发内部 explanation，固定人话引导。
      return { summary: "没听懂这句，换个说法试试，比如「帮我找一下上周联系过的客户」。", data: null };
    default:
      // 写操作不该走到这里（风险归一后必经确认）；真走到也说人话，不再假装有确认卡。
      return { summary: "这句我没法直接执行，换个说法试试，或到对应页面手动操作。", data: null };
  }
}

// ============================================================
// 执行记录管理
// ============================================================

const CONFIRM_FIELD_LABELS: Record<string,string> = {company:"公司",customerName:"客户",contact:"联系人",email:"邮箱",phone:"电话",country:"国家",whatsapp:"WhatsApp",website:"网站",stage:"阶段",content:"跟进内容",nextReminder:"下次提醒",title:"标题",dueAt:"到期时间",related:"关联",reason:"丢单原因",wonReason:"成交依据",to:"收件人",subject:"主题",body:"正文",contactRemark:"备注",remark:"备注",note:"备注",description:"备注",source:"来源",amount:"金额",currency:"币种",product:"产品",quantity:"数量",unitPrice:"单价",orderNo:"订单号",kind:"回款种类",receivedAt:"到账日期",courier:"承运商",trackingCode:"物流单号",status:"状态",docType:"单据类型",paymentTerm:"付款条款",incoterm:"贸易条款",validityDate:"有效期",summary:"摘要",keywords:"关键词"};
export function stewardConfirmFields(parsed: StewardParsedIntent): Array<{label:string;value:string}> {
  const seen = new Set<string>(); const out: Array<{label:string;value:string}> = [];
  for (const [k,v] of Object.entries(parsed.params)) {
    const label = CONFIRM_FIELD_LABELS[k];
    if (!label || v===undefined || v===null || !String(v).trim() || seen.has(label)) continue;
    seen.add(label); out.push({label, value:String(v).slice(0, k==="body"||k==="content" ? 5000 : 500)});
  }
  return out;
}
export function createStewardExecution(
  instruction: string,
  parsed: StewardParsedIntent,
  user: SessionUser
): StewardExecutionResult {
  const id = randomUUID();
  const now = new Date().toISOString();

  const needsConfirm = parsed.riskLevel !== "safe";
  let confirmToken: string | undefined;
  if (needsConfirm) {
    confirmToken = randomUUID();
    pendingConfirms.set(confirmToken, { ...parsed, instruction, user, executionId: id });
    // 10 分钟过期
    setTimeout(() => pendingConfirms.delete(confirmToken!), 10 * 60 * 1000);
  }

  const exec: StewardExecutionResult = {
    id,
    teamId: user.teamId,
    userId: user.id,
    instruction,
    intent: parsed.intent,
    needsConfirm,
    confirmToken,
    status: needsConfirm ? "pending_confirm" : "executed",
    confirmFields: needsConfirm ? stewardConfirmFields(parsed) : undefined,
    createdAt: now,
  };

  // 生成确认文案
  if (parsed.riskLevel === "dangerous") {
    exec.resultSummary = `⚠️ 危险操作：${parsed.explanation}。请确认是否执行？`;
  } else if (parsed.riskLevel === "confirm") {
    exec.resultSummary = `请确认：${parsed.explanation}`;
  }

  executions.set(id, exec);
  persistExecution(exec);
  return exec;
}

export function getStewardExecution(id: string, teamId: string): StewardExecutionResult | undefined {
  const exec = executions.get(id);
  if (!exec || exec.teamId !== teamId) return undefined;
  return exec;
}

export function getPendingConfirm(token: string): (StewardParsedIntent & { instruction: string; user: SessionUser; executionId: string }) | undefined {
  return pendingConfirms.get(token);
}

/** 更新执行记录状态（确认执行后由 confirm 路由调用）。 */
export function updateStewardExecution(
  id: string,
  teamId: string,
  patch: Partial<Pick<StewardExecutionResult, "status" | "resultSummary" | "resultData" | "error" | "executedAt">>,
): StewardExecutionResult | undefined {
  const exec = executions.get(id);
  if (!exec || exec.teamId !== teamId) return undefined;
  Object.assign(exec, patch);
  persistExecution(exec);
  return exec;
}

// ============================================================
// 危险操作执行器（确认后执行）
// ============================================================

/**
 * P0-3 FIX (2026-12-06): Previously POST /api/ai-steward/confirm only
 * returned intent+params and expected the frontend to call business APIs —
 * no executor existed anywhere, so confirmed operations never executed and
 * execution records stayed "pending_confirm" forever. Worse, the confirm
 * token gated nothing: a caller could bypass the frontend and hit the
 * business APIs directly. This executor runs the mutation server-side,
 * inside the confirm call, after the token check.
 *
 * 安全：
 * - 所有写操作由 context 实现，context 必须按 teamId 隔离并校验归属。
 * - 参数只接受字符串/数字/布尔原始值，超长截断；字段白名单制。
 * - send_email 的收件人必须已是本团队客户/线索邮箱（context 校验）。
 */
export interface StewardMutationContext {
  createCustomer(input: {
    company: string;
    contact?: string;
    email?: string;
    phone?: string;
    country?: string;
    whatsapp?: string;
    website?: string;
    contactRemark?: string;
    source?: string;
  }): Promise<{ summary: string; data: unknown }>;
  updateCustomer(
    customerId: string,
    fields: Record<string, string>,
  ): Promise<{ summary: string; data: unknown }>;
  deleteCustomer(customerId: string): Promise<{ summary: string; data: unknown }>;
  createFollowup(input: {
    customerId: string;
    content?: string;
    nextReminder?: string;
  }): Promise<{ summary: string; data: unknown }>;
  createTodo(input: {
    title: string;
    dueAt?: string;
    related?: string;
    remark?: string;
  }): Promise<{ summary: string; data: unknown }>;
  updateDealStage(input: {
    dealId?: string;
    title?: string;
    stage: string;
    reason?: string;
    wonReason?: string;
  }): Promise<{ summary: string; data: unknown }>;
  sendEmail(input: {
    to: string;
    subject: string;
    body: string;
  }): Promise<{ summary: string; data: unknown }>;
  sendWhatsApp?(input: { customerId: string; body: string }): Promise<{ summary: string; data: unknown }>;
  createOrder?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  recordPayment?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  createShipment?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  updateShipmentStatus?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  createDocumentDraft?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  createLead?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
  createKnowledgeDraft?(input: Record<string, string>): Promise<{ summary: string; data: unknown }>;
}

/** AI 参数只取原始值并截断，防止注入与超大输入。 */
function strParam(params: Record<string, unknown>, key: string, maxLen = 200): string {
  const v = params[key];
  if (typeof v === "string") return v.trim().slice(0, maxLen);
  if (typeof v === "number" || typeof v === "boolean") return String(v).slice(0, maxLen);
  return "";
}

const UPDATE_CUSTOMER_FIELDS = [
  "company", "contact", "email", "phone", "country",
  "whatsapp", "website", "stage", "nextReminder", "contactRemark",
] as const;

export async function executeStewardMutation(
  parsed: StewardParsedIntent,
  user: SessionUser,
  ctx: StewardMutationContext,
): Promise<{ summary: string; data: unknown }> {
  switch (parsed.intent) {
    case "create_customer": {
      const company = strParam(parsed.params, "company");
      if (!company) throw new Error("创建客户缺少公司名称");
      return ctx.createCustomer({
        company,
        contact: strParam(parsed.params, "contact") || undefined,
        email: strParam(parsed.params, "email") || undefined,
        phone: strParam(parsed.params, "phone") || undefined,
        country: strParam(parsed.params, "country") || undefined,
        whatsapp: strParam(parsed.params, "whatsapp") || undefined,
        website: strParam(parsed.params, "website") || undefined,
        contactRemark: strParam(parsed.params, "contactRemark", 500) || strParam(parsed.params, "remark", 500) || strParam(parsed.params, "note", 500) || undefined,
        source: "AI 管家",
      });
    }
    case "update_customer": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("更新客户缺少客户 ID，请先说明是哪个客户");
      const fields: Record<string, string> = {};
      for (const key of UPDATE_CUSTOMER_FIELDS) {
        const v = strParam(parsed.params, key, key === "contactRemark" ? 500 : 200)
          || (key === "contactRemark" ? strParam(parsed.params, "remark", 500) || strParam(parsed.params, "note", 500) : "");
        if (v) fields[key] = v;
      }
      if (Object.keys(fields).length === 0) {
        throw new Error("没有可更新的字段，请说明要改什么");
      }
      return ctx.updateCustomer(customerId, fields);
    }
    case "delete_customer": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("删除客户缺少客户 ID，请先说明是哪个客户");
      return ctx.deleteCustomer(customerId);
    }
    case "create_followup": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("创建跟进缺少客户 ID，请先说明是哪个客户");
      return ctx.createFollowup({
        customerId,
        content: strParam(parsed.params, "content", 500) || undefined,
        nextReminder: strParam(parsed.params, "nextReminder") || undefined,
      });
    }
    case "create_todo": {
      const title = strParam(parsed.params, "title", 200);
      if (!title) throw new Error("新建待办缺少标题，请说明要做什么");
      return ctx.createTodo({
        title,
        dueAt: strParam(parsed.params, "dueAt") || undefined,
        related: strParam(parsed.params, "related") || undefined,
        remark: strParam(parsed.params, "remark", 500) || strParam(parsed.params, "note", 500) || strParam(parsed.params, "contactRemark", 500) || undefined,
      });
    }
    case "update_deal_stage": {
      const stage = strParam(parsed.params, "stage", 20);
      if (!stage) throw new Error("推进商机缺少目标阶段");
      const dealId = strParam(parsed.params, "dealId", 100);
      const title = strParam(parsed.params, "title", 200);
      if (!dealId && !title) throw new Error("推进商机请先说明是哪个商机");
      if (stage === "丢单" && !strParam(parsed.params, "reason", 500)) throw new Error("丢单必须说明原因");
      if (stage === "成交" && !strParam(parsed.params, "wonReason", 500)) throw new Error("确认成交必须说明客户确认依据");
      return ctx.updateDealStage({
        dealId: dealId || undefined,
        title: title || undefined,
        stage,
        reason: strParam(parsed.params, "reason", 500) || undefined,
        wonReason: strParam(parsed.params, "wonReason", 500) || undefined,
      });
    }
    case "send_email": {
      const to = strParam(parsed.params, "to");
      const subject = strParam(parsed.params, "subject", 200);
      const body = strParam(parsed.params, "body", 5000);
      if (!to || !subject || !body) throw new Error("发送邮件缺少收件人、主题或正文");
      return ctx.sendEmail({ to, subject, body });
    }
    case "send_whatsapp": {
      const customerId = strParam(parsed.params, "customerId", 100);
      const body = strParam(parsed.params, "body", 4000);
      if (!customerId) throw new Error("发 WhatsApp 请先说明是哪个客户（号码只从客户档案取）");
      if (!body) throw new Error("WhatsApp 正文不能为空");
      if (!ctx.sendWhatsApp) throw new Error("WhatsApp 发送未开通");
      return ctx.sendWhatsApp({ customerId, body });
    }
    case "create_order": case "record_payment": case "create_shipment":
    case "update_shipment_status": case "create_document_draft":
    case "create_lead": case "create_knowledge_draft": {
      const fn = {
        create_order: ctx.createOrder, record_payment: ctx.recordPayment,
        create_shipment: ctx.createShipment, update_shipment_status: ctx.updateShipmentStatus,
        create_document_draft: ctx.createDocumentDraft, create_lead: ctx.createLead,
        create_knowledge_draft: ctx.createKnowledgeDraft,
      }[parsed.intent];
      if (!fn) throw new Error("该操作未开通");
      const input: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.params)) {
        const val = strParam(parsed.params, k, k === "content" || k === "body" ? 8000 : 500);
        if (val) input[k] = val;
      }
      return fn(input);
    }
    default:
      throw new Error(`该操作（${parsed.intent}）不支持确认后执行`);
  }
}

export function consumePendingConfirm(token: string): boolean {
  return pendingConfirms.delete(token);
}

export function listStewardExecutions(teamId: string, limit = 50, userId?: string): StewardExecutionResult[] {
  return [...executions.values()]
    .filter((e) => e.teamId === teamId && (!userId || e.userId === userId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

// ============================================================
// 对话管理
// ============================================================

export function getOrCreateConversation(user: SessionUser): StewardConversation {
  const existing = [...conversations.values()].find(
    (c) => c.userId === user.id && c.teamId === user.teamId
  );
  if (existing) return existing;

  const now = new Date().toISOString();
  const conv: StewardConversation = {
    id: randomUUID(),
    teamId: user.teamId,
    userId: user.id,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  conversations.set(conv.id, conv);
  persistConversation(conv);
  return conv;
}

/** 清空当前用户对话（新建对话同口径）：只清自己的消息与工作状态，执行记录保留可回查。 */
export function clearStewardConversation(user: SessionUser): StewardConversation {
  const conv = getOrCreateConversation(user);
  conv.messages = [];
  conv.workingState = undefined;
  conv.updatedAt = new Date().toISOString();
  persistConversation(conv);
  return conv;
}

export function updateStewardWorkingState(conversationId: string, state: StewardWorkingState): void {
  const conv = conversations.get(conversationId);
  if (!conv) return;
  conv.workingState = { ...state, updatedAt: new Date().toISOString() };
  conv.updatedAt = new Date().toISOString();
  persistConversation(conv);
}

export function addStewardMessage(
  conversationId: string,
  role: "user" | "assistant" | "system",
  content: string,
  executionId?: string
): void {
  const conv = conversations.get(conversationId);
  if (!conv) return;
  conv.messages.push({
    role,
    content: content.slice(0, 5000),
    timestamp: new Date().toISOString(),
    executionId,
  });
  // 最多保留 100 条消息
  if (conv.messages.length > 100) {
    conv.messages = conv.messages.slice(-100);
  }
  conv.updatedAt = new Date().toISOString();
  persistConversation(conv);
}

// ============================================================
// Validation schemas
// ============================================================

export const stewardChatSchema = z.object({
  // 前端曾传 text、后端只认 message，导致永远「指令无效」；两边都认。
  message: z.string().trim().min(1).max(2000).optional(),
  text: z.string().trim().min(1).max(2000).optional(),
  conversationId: z.string().uuid().optional(),
}).transform((v) => ({ message: v.message || v.text || "", conversationId: v.conversationId }))
  .refine((v) => v.message.length > 0, { message: "请先输入指令内容" });

export const stewardConfirmSchema = z.object({
  confirmToken: z.string().uuid(),
  confirmed: z.boolean(),
});

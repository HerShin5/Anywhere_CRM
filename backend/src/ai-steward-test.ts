import assert from "node:assert/strict";
import {
  buildStewardSystemPrompt,
  executeStewardQuery,
  getStewardPrompt,
  resetStewardPrompt,
  setStewardPrompt,
  stewardChatReply,
  stewardRiskForIntent,
  stewardSmallTalkReply,
  DEFAULT_STEWARD_PROMPT,
  STEWARD_CHAT_FALLBACK,
} from "./ai-steward-service.js";
import { getAiStewardConfig, getAiStewardConfigs } from "./server-core.js";
import { getStore } from "./store.js";

// 2026-12-23 大哥实测：模型慢被前端 30 秒掐断；「需要确认」却没有确认卡。
// 风险以意图为准：写操作必确认（必有令牌）、删除必危险、聊天/查询必安全。
assert.equal(stewardRiskForIntent("create_followup"), "confirm");
assert.equal(stewardRiskForIntent("create_customer"), "confirm");
assert.equal(stewardRiskForIntent("update_customer"), "confirm");
assert.equal(stewardRiskForIntent("send_email"), "confirm");
assert.equal(stewardRiskForIntent("delete_customer"), "dangerous");
assert.equal(stewardRiskForIntent("chat"), "safe");
assert.equal(stewardRiskForIntent("unknown"), "safe");
assert.equal(stewardRiskForIntent("query_customers"), "safe");
assert.equal(stewardRiskForIntent("create_todo"), "confirm");
assert.equal(stewardRiskForIntent("update_deal_stage"), "confirm");
assert.equal(stewardRiskForIntent("query_todos"), "safe");
assert.equal(stewardRiskForIntent("query_orders"), "safe");
for (const w of ["query_todos", "query_orders", "create_todo", "update_deal_stage", "不编数据", "丢单必须带 reason"]) {
  assert.ok(DEFAULT_STEWARD_PROMPT.includes(w), `默认提示词须含 ${w}`);
}

const ctx = {
  getCustomers: async () => [],
  getLeads: async () => [],
  getDeals: async () => [],
  getFollowups: async () => [],
  getTodos: async () => [{ title: "跟进安师大", dueAt: "2026-12-24", done: false }],
  getOrders: async () => [{ orderNo: "AW-SO-1", customerName: "安师大", status: "confirmed", currency: "USD", amount: 100 }],
  getStats: async () => ({ totalCustomers: 3, totalLeads: 0, totalDeals: 1, totalDealAmount: 213123, wonDeals: 0, totalOrders: 0, openTodos: 6 }),
};
// 2026-12-23 大哥发「哈喽」：纯问候本地固定回复，不经模型、不回推理。
assert.ok(stewardSmallTalkReply("哈喽")?.startsWith("你好，我在"));
assert.ok(stewardSmallTalkReply("你好！")?.startsWith("你好，我在"));
assert.ok(stewardSmallTalkReply("hello")?.startsWith("你好，我在"));
assert.equal(stewardSmallTalkReply("谢谢"), "不客气，有事直接说就行。");
assert.equal(stewardSmallTalkReply("帮我找一下上周联系过的客户"), null);
assert.equal(stewardSmallTalkReply("你好，帮我查客户"), null, "带业务的句子不许走问候快路");

// chat 只认 reply：explanation 里的内部判断永不外发。
const leaked = await executeStewardQuery(
  {
    intent: "chat", confidence: 1, params: {}, riskLevel: "safe",
    explanation: "用户打招呼，属于普通聊天，无需操作 CRM",
  },
  ctx,
);
assert.equal(leaked.summary, STEWARD_CHAT_FALLBACK);
assert.ok(!/用户|判断|普通聊天/.test(leaked.summary), "内部判断不许泄漏到回复");
const metaReply = stewardChatReply({
  intent: "chat", confidence: 1, params: {}, riskLevel: "safe",
  explanation: "", reply: "判断为普通聊天，用户只是打招呼",
});
assert.equal(metaReply, STEWARD_CHAT_FALLBACK, "reply 带分析口吻也要换固定问候");
const chat = await executeStewardQuery(
  { intent: "chat", confidence: 1, params: {}, riskLevel: "safe", explanation: "内部说明", reply: "正常，我在。" },
  ctx,
);
assert.equal(chat.summary, "正常，我在。");
const unknown = await executeStewardQuery(
  { intent: "unknown", confidence: 0, params: {}, riskLevel: "safe", explanation: "" },
  ctx,
);
assert.ok(!unknown.summary.includes("需要确认"), "未知意图不许假装有确认卡");
// 提示词可改且真生效：自定义进系统提示词，固定契约后缀改不掉；恢复默认回原样。
assert.equal(getStewardPrompt("team-test").prompt, DEFAULT_STEWARD_PROMPT);
setStewardPrompt("team-test", "你是测试管家，只用一句话回复。", "u_admin");
assert.equal(getStewardPrompt("team-test").isCustom, true);
const built = buildStewardSystemPrompt("team-test");
assert.ok(built.startsWith("你是测试管家"), "保存的提示词必须进实际系统提示词");
assert.ok(built.includes('"intent"') && built.includes("explanation 是内部判断"), "固定契约后缀必须保留");
assert.equal(getStewardPrompt("team-other").isCustom, false, "提示词按团队隔离");
resetStewardPrompt("team-test");
assert.equal(getStewardPrompt("team-test").prompt, DEFAULT_STEWARD_PROMPT);
const todos = await executeStewardQuery({ intent: "query_todos", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(todos.summary.includes("跟进安师大"), "查待办须列具体条目");
const orders = await executeStewardQuery({ intent: "query_orders", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(orders.summary.includes("AW-SO-1"), "查订单须列具体条目");
const stats = await executeStewardQuery({ intent: "query_stats", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(stats.summary.includes("客户 3 个") && stats.summary.includes("未完成待办 6 项"), "报表须列具体数字");
// 2026-12-25 大哥截图：超管已配模型，公司管理员仍显未配置。
// AI 管家其他角色自动用超管模型；别团队超管的配置不串过来。
{
  const store = getStore();
  const usersBefore = store.users.length;
  const configsBefore = store.aiModelConfigs.length;
  const mkUser = (id: string, role: never, teamId: string) => ({
    id, name: id, email: `${id}@example.test`, password: "x", role, teamId,
    avatar: "T", status: "active" as const, authVersion: 1,
  });
  const mkConfig = (id: string, ownerId: string, teamId: string, updatedAt: string) => ({
    id, provider: "deepseek", protocol: "openai-compatible" as const, name: id,
    baseUrl: "https://example.test/v1", model: id, apiKey: "test-key", enabled: true,
    temperature: 0.1, useLeadFinder: true, useWebsiteParse: true, useScoring: true,
    useEmailDraft: true, useExam: false, ownerId, teamId, updatedAt,
  });
  store.users.push(
    mkUser("u_super_steward", "super_admin" as never, "team-steward"),
    mkUser("u_super_other_team", "super_admin" as never, "team-other"),
    mkUser("u_admin_steward", "admin" as never, "team-steward"),
  );
  store.aiModelConfigs.push(
    mkConfig("cfg-other-team", "u_super_other_team", "team-other", "2026-12-25T12:00:00.000Z"),
    mkConfig("cfg-super", "u_super_steward", "team-steward", "2026-12-25T11:00:00.000Z"),
    mkConfig("cfg-admin-own", "u_admin_steward", "team-steward", "2026-12-25T13:00:00.000Z"),
  );
  const asSession = (id: string, role: never, teamId: string) => ({
    id, name: id, email: `${id}@example.test`, role, teamId, avatar: "T", authVersion: 1,
  });
  assert.equal(
    getAiStewardConfig(asSession("u_admin_steward", "admin" as never, "team-steward"))?.id,
    "cfg-super",
    "公司管理员应自动用超管模型，不看本人旧配置",
  );
  assert.equal(
    getAiStewardConfig(asSession("u_sales_steward", "sales" as never, "team-steward"))?.id,
    "cfg-super",
    "业务员应自动用超管模型",
  );
  assert.deepEqual(
    getAiStewardConfigs(asSession("u_admin_steward", "admin" as never, "team-steward")).map((item) => item.id),
    ["cfg-super"],
    "管家配置列表只含本团队超管配置，供 404 时逐个兜底",
  );
  assert.equal(
    getAiStewardConfig(asSession("u_sales_nowhere", "sales" as never, "team-nowhere")),
    null,
    "别团队超管模型不许串过来",
  );
  store.users.length = usersBefore;
  store.aiModelConfigs.length = configsBefore;
}
console.log("ai-steward-test ok");

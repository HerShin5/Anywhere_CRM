import assert from "node:assert/strict";
import { executeStewardQuery, stewardRiskForIntent } from "./ai-steward-service.js";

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

const ctx = {
  getCustomers: async () => [],
  getLeads: async () => [],
  getDeals: async () => [],
  getFollowups: async () => [],
  getStats: async () => ({}),
};
const chat = await executeStewardQuery(
  { intent: "chat", confidence: 1, params: {}, riskLevel: "safe", explanation: "正常" },
  ctx,
);
assert.equal(chat.summary, "正常");
const unknown = await executeStewardQuery(
  { intent: "unknown", confidence: 0, params: {}, riskLevel: "safe", explanation: "" },
  ctx,
);
assert.ok(!unknown.summary.includes("需要确认"), "未知意图不许假装有确认卡");
console.log("ai-steward-test ok");

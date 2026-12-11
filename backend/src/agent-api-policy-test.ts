import assert from "node:assert/strict";
import { assertAgentApiToolRisk, classifyAgentApiRequest, deniedAgentApiReason, normalizeAgentApiPath, redactAgentApiData, routeTemplateMatches } from "./agent-api-policy.js";

const denied = [
  "/api/auth/me",
  "/api/accounts",
  "/api/accounts/u1/password",
  "/api/system/database-import/status",
  "/api/system/database-maintenance/status",
  "/api/system/database-backups/jobs",
  "/api/admin/updates/apply",
  "/api/profile",
  "/api/profile/email-binding",
  "/api/tools/ai-config",
  "/api/lead-finder/source-config",
  "/api/internal-messages/recipients",
  "/api/prospect-list/assignees",
  "/api/whatsapp/binding/web-scan/start",
  "/api/integrations/catalog",
  "/api/integrations/tools/tool_a/test",
  "/api/agent/plan",
  "/api/agent/runs/one",
  "/api/agent/api/request",
  "/api/kb/training/runs",
  "/api/kb/training/candidates/publish"
];
denied.forEach((path) => assert.ok(deniedAgentApiReason(path), `${path} 必须被拒绝`));

// 凭据/控制面/公开接口：读写都不向 Agent 开放
["/api/mcp/keys", "/api/public/sites/demo/inquiry", "/api/feishu/config", "/api/wecom/config",
 "/api/telegram/webhook", "/api/ai-integration/config", "/api/scrapling/scrape",
 "/api/agent-reach/search", "/api/ai-steward/confirm", "/api/independent-sites/site1/publish"
].forEach((path) => {
  assert.ok(deniedAgentApiReason(path, "GET"), `${path} GET 必须被拒绝`);
  assert.ok(deniedAgentApiReason(path, "POST"), `${path} POST 必须被拒绝`);
});
// 组织/自动搜客等：写拒绝、读开放
["/api/teams", "/api/auto-search/configs", "/api/google-maps/search", "/api/product-listing/generate"
].forEach((path) => {
  assert.ok(deniedAgentApiReason(path, "POST"), `${path} POST 必须被拒绝`);
  assert.equal(deniedAgentApiReason(path, "GET"), "", `${path} GET 应保持开放`);
  assert.throws(() => classifyAgentApiRequest("POST", path));
  assert.equal(classifyAgentApiRequest("GET", path), "read");
});

// 止血集成口径：这批写接口保持此前不可执行（显式 deny），读不误伤
[["POST", "/api/mail-templates"], ["PUT", "/api/mail-templates/t1"], ["DELETE", "/api/mail-templates/t1"],
 ["POST", "/api/mail-templates/t1/render"], ["POST", "/api/customers/c1/classify"],
 ["POST", "/api/leads/l1/intent"], ["POST", "/api/trade-documents/generate-from-deal"],
 ["POST", "/api/trade-documents/generate-from-order"], ["POST", "/api/orders/o1/payments"],
 ["PATCH", "/api/payments/p1"], ["DELETE", "/api/payments/p1"],
 ["POST", "/api/translation/translate"], ["POST", "/api/translation/detect"],
 ["POST", "/api/translation/sync-to-customer"], ["PUT", "/api/translation/preferences/c1"],
 ["POST", "/api/file-center/categories"], ["DELETE", "/api/file-center/categories/c1"],
 ["POST", "/api/file-center/files/f1/versions"], ["POST", "/api/file-center/files/f1/links"],
 ["DELETE", "/api/file-center/files/f1/links/l1"]
].forEach(([method, path]) => {
  assert.ok(deniedAgentApiReason(path, method), `${method} ${path} 必须保持拒绝`);
  assert.throws(() => classifyAgentApiRequest(method, path));
});
["/api/mail-templates", "/api/translation/history", "/api/file-center/categories"].forEach((path) => {
  assert.equal(deniedAgentApiReason(path, "GET"), "", `${path} GET 不应被误伤`);
});

assert.equal(classifyAgentApiRequest("GET", "/api/customers"), "read");
assert.equal(classifyAgentApiRequest("POST", "/api/customers"), "write");
assert.equal(classifyAgentApiRequest("PATCH", "/api/deals/d1"), "write");
assert.equal(classifyAgentApiRequest("POST", "/api/development-email/send"), "external");
assert.equal(classifyAgentApiRequest("POST", "/api/whatsapp/customers/c1/messages"), "external");
assert.equal(classifyAgentApiRequest("POST", "/api/lead-finder/search"), "external");
assert.equal(classifyAgentApiRequest("POST", "/api/lead-finder/launch"), "external");
assert.equal(classifyAgentApiRequest("POST", "/api/internal-messages"), "external");
assert.throws(() => classifyAgentApiRequest("GET", "/api/accounts"), /账号/u);
assert.throws(() => normalizeAgentApiPath("https://example.com/api/customers"), /站内接口/u);
assert.throws(() => normalizeAgentApiPath("/api/customers?scope=team"), /query/u);
assert.throws(() => normalizeAgentApiPath("/api/../accounts"), /格式无效/u);

assert.equal(assertAgentApiToolRisk("api.read", "GET", "/api/customers"), "read");
assert.equal(assertAgentApiToolRisk("api.write", "POST", "/api/customers"), "write");
assert.equal(assertAgentApiToolRisk("api.external", "POST", "/api/development-email/send"), "external");
assert.throws(() => assertAgentApiToolRisk("api.write", "POST", "/api/development-email/send"), /api.external/u);
assert.throws(() => assertAgentApiToolRisk("api.read", "POST", "/api/customers"), /api.write/u);

assert.equal(routeTemplateMatches("/api/customers/:id/activities", "/api/customers/c1/activities"), true);
assert.equal(routeTemplateMatches("/api/customers/{id}/activities", "/api/customers/c1/activities"), true);
assert.equal(routeTemplateMatches("/api/customers/:id", "/api/customers/c1/activities"), false);
assert.equal(routeTemplateMatches("/api/customers/:id", "/api/accounts/u1"), false);

assert.deepEqual(redactAgentApiData({ customer: { email: "buyer@example.com" }, apiKey: "secret", users: [{ email: "staff@example.com" }], nested: { password: "123" } }), {
  customer: { email: "buyer@example.com" },
  apiKey: "[已保护]",
  users: "[已保护]",
  nested: { password: "[已保护]" }
});

console.log(JSON.stringify({ ok: true, businessReadWriteAllowed: true, externalRiskEnforced: true, accountRoutesDenied: denied.length, routeForgeryBlocked: true, credentialRedaction: true }, null, 2));

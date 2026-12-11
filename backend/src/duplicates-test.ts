// 查重接口回归（治理第 2 批）：routes/duplicates.ts 此前写好未注册，现接上。
// 覆盖：路由已注册（OpenAPI 里有 POST /api/duplicates/check）、只查本人、
// 公司名+国家归一化、excludeId、include 开关、Agent 侧保持 deny。
// 只用内存测试数据，不碰真实记录。
import assert from "node:assert/strict";
import { app } from "./server.js";
import { createOpenApiDocument } from "./swagger.js";
import { ownedDuplicates } from "./entity-duplicates.js";
import { deniedAgentApiReason } from "./agent-api-policy.js";

const document = createOpenApiDocument(app) as {
  paths?: Record<string, Record<string, unknown>>;
};
assert.ok(
  document.paths?.["/api/duplicates/check"]?.post,
  "POST /api/duplicates/check 应已注册"
);

const source = {
  customers: [
    { id: "c1", company: "Acme  GmbH", country: "Germany", ownerId: "me", stage: "跟进中", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "c2", company: "Acme GmbH", country: "Germany", ownerId: "colleague", stage: "跟进中" },
    { id: "c3", company: "Acme GmbH", country: "France", ownerId: "me", stage: "跟进中" }
  ],
  leads: [
    { id: "l1", company: "acme gmbh", country: "germany", ownerId: "me", status: "new" }
  ]
};

// 只查本人：同事同名不算重复；归一化后客户+线索都命中；不同国家不命中。
const matches = ownedDuplicates(source, "me", " Acme GmbH ", "Germany");
assert.deepEqual(matches.map((m) => m.id).sort(), ["c1", "l1"], "应只命中本人同公司同国家记录");

// 编辑场景 excludeId 排除自身。
assert.deepEqual(
  ownedDuplicates(source, "me", "Acme GmbH", "Germany", { excludeId: "c1" }).map((m) => m.id),
  ["l1"]
);

// include 开关。
assert.deepEqual(
  ownedDuplicates(source, "me", "Acme GmbH", "Germany", { includeLeads: false }).map((m) => m.id),
  ["c1"]
);
assert.deepEqual(
  ownedDuplicates(source, "me", "Acme GmbH", "Germany", { includeCustomers: false }).map((m) => m.id),
  ["l1"]
);

// 空公司名 / 无 owner 直接空结果。
assert.deepEqual(ownedDuplicates(source, "me", "  ", "Germany"), []);
assert.deepEqual(ownedDuplicates(source, "", "Acme GmbH", "Germany"), []);

// Agent 侧不因接上路由而开放（POST 仍 deny）。
assert.ok(deniedAgentApiReason("/api/duplicates/check", "POST"), "Agent POST 查重应保持 deny");

console.log("duplicates-test: 路由注册、仅本人查重、归一化、excludeId、Agent deny 全部通过");

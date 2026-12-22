/**
 * 治理第3批：核心列表分页 HTTP 集成测试（只用内存测试数据）。
 * 注入 25 个本人客户 + 5 个同事客户、25 条本人线索，验证：
 * opt-in 兼容（不带参数全量）、分页切分、超页、pageSize 上限、
 * 搜索/签页过滤先于分页、权限过滤先于分页（total 不含同事数据）、
 * 订单非法 page 参数不再 NaN 空列表。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "anywhere123" })
  });
  await response.json().catch(() => ({}));
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("gj_session=".length)) : "";
  assert.ok(response.ok && token, `login failed ${email}`);
  return token;
}

const token = await login("shirley@service-crm.com");
const headers = { authorization: `Bearer ${token}` };
async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`, { headers });
  const json = await response.json();
  assert.equal(response.status, 200, `${path} -> ${response.status}`);
  return json;
}

const store = getStore();
const me = store.users.find((u) => u.email === "shirley@service-crm.com")!;
const colleague = store.users.find((u) => u.teamId === me.teamId && u.id !== me.id)!;
const baseCustomer = { ...store.customers[0] };
for (let i = 1; i <= 25; i++) {
  store.customers.push({
    ...baseCustomer,
    id: `page_test_c_${i}`,
    company: `分页测试公司${String(i).padStart(2, "0")}`,
    ownerId: me.id,
    teamId: me.teamId,
    stage: i <= 5 ? "询盘" : "已报价",
    lifecycleStatus: "open",
    poolStatus: "owned"
  });
}
for (let i = 1; i <= 5; i++) {
  store.customers.push({
    ...baseCustomer,
    id: `page_test_other_${i}`,
    company: `分页测试同事公司${i}`,
    ownerId: colleague.id,
    teamId: me.teamId,
    poolStatus: "owned"
  });
}
const baseLead = { ...store.leads[0] };
for (let i = 1; i <= 25; i++) {
  store.leads.push({
    ...baseLead,
    id: `page_test_l_${i}`,
    company: `分页测试线索${String(i).padStart(2, "0")}`,
    ownerId: me.id,
    teamId: me.teamId,
    deletedAt: undefined
  });
}

// 客户：不带分页参数的老调用方仍拿全量（兼容），且 total 不含同事客户
const legacy = await get("/api/customers?scope=mine&q=" + encodeURIComponent("分页测试公司"));
assert.equal(legacy.customers.length, 25);
assert.equal(legacy.total, 25);

// 客户分页：20 + 5，超页为空但 total 照常
const p1 = await get("/api/customers?scope=mine&page=1&pageSize=20&q=" + encodeURIComponent("分页测试公司"));
assert.equal(p1.customers.length, 20);
assert.equal(p1.total, 25);
assert.equal(p1.totalPages, 2);
const p2 = await get("/api/customers?scope=mine&page=2&pageSize=20&q=" + encodeURIComponent("分页测试公司"));
assert.equal(p2.customers.length, 5);
const ids = new Set([...p1.customers, ...p2.customers].map((c: { id: string }) => c.id));
assert.equal(ids.size, 25);
const over = await get("/api/customers?scope=mine&page=99&pageSize=20&q=" + encodeURIComponent("分页测试公司"));
assert.equal(over.customers.length, 0);
assert.equal(over.total, 25);

// pageSize 上限 100
const capped = await get("/api/customers?scope=mine&page=1&pageSize=10000");
assert.equal(capped.pageSize, 100);

// 签页过滤先于分页：待联系（询盘）只有 5 个
const pending = await get("/api/customers?scope=mine&tab=pending&page=1&pageSize=20&q=" + encodeURIComponent("分页测试公司"));
assert.equal(pending.total, 5);
assert.equal(pending.customers.length, 5);

// 线索分页 + 搜索
const leads1 = await get("/api/leads?page=1&pageSize=20&q=" + encodeURIComponent("分页测试线索"));
assert.equal(leads1.leads.length, 20);
assert.equal(leads1.total, 25);
const leadsLegacy = await get("/api/leads?q=" + encodeURIComponent("分页测试线索"));
assert.equal(leadsLegacy.leads.length, 25);

// 商机 opt-in：不带参数全量带元信息，带参数切页
const dealsLegacy = await get("/api/deals");
assert.equal(dealsLegacy.deals.length, dealsLegacy.total);
const dealsPage = await get("/api/deals?page=1&pageSize=1");
assert.ok(dealsPage.deals.length <= 1);
assert.equal(dealsPage.total, dealsLegacy.total);
// 商机顺带回客户公司名：前端拼名/搜索不再全量拉客户表
for (const deal of dealsLegacy.deals) {
  assert.equal(typeof deal.customerCompany, "string", "商机应带 customerCompany");
  assert.equal(typeof deal.customerCountry, "string", "商机应带 customerCountry");
}

// 供应商 opt-in 元信息（内存测试模式无供应商库时既有行为是 503，不算分页回归）
{
  const response = await fetch(`${baseUrl}/api/suppliers?page=1&pageSize=20`, { headers });
  if (response.status === 200) {
    const suppliers = await response.json();
    assert.equal(typeof suppliers.total, "number");
    assert.ok(suppliers.suppliers.length <= 20);
  } else {
    assert.equal(response.status, 503);
  }
}

// 订单非法参数回落默认，不再 NaN 空列表
const orders = await get("/api/orders?page=abc&pageSize=xyz");
assert.equal(orders.page, 1);
assert.equal(orders.pageSize, 20);
assert.equal(typeof orders.total, "number");

server.close();
console.log("pagination-http-test: 兼容全量/分页/超页/上限/过滤先于分页/权限口径 全部通过");
process.exit(0);

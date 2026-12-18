import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { PRODUCT_ROW_COLUMNS, productRowValues } from "./mysql-store.js";

// 2026-12-14 巡检遗留专项：
// ① products moq/stock 落库行映射（列与值对齐、未填为 NULL）；
// ② 订单 customerName 统一 billingName || companyFullName || company
//   （手工建单落库、存量订单列表展示、成交未建单提示三处同口径）；
// ③ 客户 scope 真过滤：mine=ownerId 本人、team=canSeeOwner 范围，
//   customerPoolCounts 的 mine/team 真实不同，公池不进 mine/team。
// 只用内存种子 + 测试数据，不连真实数据库。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start inspection-1214 leftover test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const json = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, json };
}

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "anywhere123" })
  });
  const cookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const found = cookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return found ? decodeURIComponent(found.split(";")[0].slice(name.length + 1)) : "";
  };
  const token = pick("gj_session");
  assert.ok(response.ok && token, `login failed: ${email}`);
  return { token, csrf: pick("gj_csrf") };
}

const auth = (session: { token: string; csrf: string }) => ({
  cookie: `gj_session=${encodeURIComponent(session.token)}; gj_csrf=${encodeURIComponent(session.csrf)}`,
  "x-csrf-token": session.csrf
});

// --- ① moq/stock 行映射：列序与值序对齐，未填落 NULL（读回 undefined）---
{
  const columns = PRODUCT_ROW_COLUMNS.slice(1, -1).split(",");
  const base = {
    id: "prod_1214", nameZh: "测试品", nameEn: "Widget", model: "W-1", category: "类",
    unit: "pcs", price: 10, currency: "USD", hsCode: "1234", descriptionZh: "",
    descriptionEn: "", tags: ["a"], imageUrl: "", ownerId: "u1", teamId: "europe",
    updatedAt: "2026-12-14T00:00:00.000Z"
  };
  const filled = productRowValues({ ...base, moq: 100, stock: 42 } as never);
  assert.equal(filled.length, columns.length, "products 行值个数必须与列数一致");
  assert.equal(filled[columns.indexOf("moq")], 100);
  assert.equal(filled[columns.indexOf("stock")], 42);
  const empty = productRowValues({ ...base } as never);
  assert.equal(empty[columns.indexOf("moq")], null, "moq 未填应落 NULL");
  assert.equal(empty[columns.indexOf("stock")], null, "stock 未填应落 NULL");
  const zero = productRowValues({ ...base, moq: 0, stock: 0 } as never);
  assert.equal(zero[columns.indexOf("moq")], 0, "moq=0 是真值，不能落 NULL");
  assert.equal(zero[columns.indexOf("stock")], 0, "stock=0 是真值，不能落 NULL");
}

try {
  const store = getStore();
  const manager = await login("alex@service-crm.com"); // manager, europe
  const shirley = await login("shirley@service-crm.com"); // sales, europe

  const customerBase = {
    country: "德国", contact: "Buyer", stage: "跟进中", amount: 0, health: 50, grade: "B",
    nextReminder: "", wecomBound: false, billingAddress: "",
    documentContact: "", defaultPortDischarge: "", defaultIncoterm: "", defaultPaymentTerm: ""
  };
  store.customers.push(
    // 主管本人名下 1 个：mine 应只含它（种子客户都在 shirley/mia 名下）
    { ...customerBase, id: "c_1214_alex", company: "Zz1214 Alex GmbH", billingName: "Zz1214 Alex GmbH", ownerId: "u_manager_alex", teamId: "europe" } as never,
    // 公池客户：mine/team 都不该出现，只在 public
    { ...customerBase, id: "c_1214_public", company: "Zz1214 Public GmbH", billingName: "", ownerId: "u_sales_shirley", teamId: "europe", poolStatus: "public" } as never,
    // 跨团队客户：team 也不该出现
    { ...customerBase, id: "c_1214_other_team", company: "Zz1214 Other GmbH", billingName: "", ownerId: "u_manager_alex", teamId: "americas" } as never
  );

  // --- ③ 主管 mine != team，计数真实不同 ---
  const mine = await request("/api/customers?scope=mine", { headers: auth(manager) });
  assert.equal(mine.response.status, 200, JSON.stringify(mine.json));
  assert.ok(mine.json.customers.every((c: any) => c.ownerId === "u_manager_alex"), "mine 只能是本人名下客户");
  assert.ok(mine.json.customers.some((c: any) => c.id === "c_1214_alex"));
  assert.ok(!mine.json.customers.some((c: any) => c.id === "c_1214_public"), "公池不进 mine");
  assert.ok(!mine.json.customers.some((c: any) => c.id === "c_1214_other_team"), "跨团队不进 mine");

  const team = await request("/api/customers?scope=team", { headers: auth(manager) });
  assert.equal(team.response.status, 200, JSON.stringify(team.json));
  const teamIds = team.json.customers.map((c: any) => c.id);
  assert.ok(teamIds.includes("c1") && teamIds.includes("c3"), "team 应含下属（shirley/mia）客户");
  assert.ok(!teamIds.includes("c_1214_public"), "公池不进 team");
  assert.ok(!teamIds.includes("c_1214_other_team"), "跨团队不进 team");
  assert.ok(team.json.teamCount > team.json.mineCount, `mine/team 计数应真实不同: mine=${team.json.mineCount} team=${team.json.teamCount}`);
  assert.equal(team.json.mineCount, mine.json.customers.length, "mineCount 与 mine 列表同源");
  assert.equal(team.json.scopeCounts.mine, team.json.mineCount);
  assert.equal(team.json.scopeCounts.team, team.json.teamCount);
  assert.equal(team.json.tabCounts.mine.all, team.json.mineCount);
  assert.equal(team.json.tabCounts.team.all, team.json.teamCount);

  const pub = await request("/api/customers?scope=public", { headers: auth(manager) });
  assert.ok(pub.json.customers.some((c: any) => c.id === "c_1214_public"), "公池客户应在 public 范围");
  assert.ok(pub.json.publicCount >= 1);
  assert.equal(pub.json.scopeCounts.public, pub.json.publicCount, "公共池范围计数同源");
  assert.equal(pub.json.tabCounts.public.all, pub.json.publicCount, "公共池页签全部应等于公共池数，不能借团队数");

  // --- ③ 销售 mine=team=本人（canSeeOwner 本来就只给本人，不放大）---
  const salesMine = await request("/api/customers?scope=mine", { headers: auth(shirley) });
  const salesTeam = await request("/api/customers?scope=team", { headers: auth(shirley) });
  assert.ok(salesMine.json.customers.every((c: any) => c.ownerId === "u_sales_shirley"));
  assert.ok(salesTeam.json.customers.every((c: any) => c.ownerId === "u_sales_shirley"), "销售 team 不能看到同事客户");
  assert.equal(salesMine.json.mineCount, salesTeam.json.teamCount);

  // --- ② 手工建单落库名 = billingName（c3 简称 Kanto Retail / 账单名 Kanto Retail Co., Ltd.）---
  const created = await request("/api/orders", {
    method: "POST",
    headers: auth(manager),
    body: JSON.stringify({
      customerId: "c3",
      items: [{ product: "工业组件 IC-300", qty: 1, unit: "pcs", unitPrice: 600 }]
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.order.customerName, "Kanto Retail Co., Ltd.", "建单 customerName 应取 billingName");
  assert.equal(
    store.orders.find((o) => o.id === created.json.order.id)?.customerName,
    "Kanto Retail Co., Ltd.",
    "落库的 customerName 也应是 billingName"
  );

  // --- ② 存量订单（落库是旧简称）列表展示统一现算 billingName ---
  store.orders.push({
    id: "order_1214_legacy", orderNo: "GJ-SO-1214-0001", companyOrderNo: "ZZ1214-001",
    dealId: "", splitSeq: 1, customerId: "c4", customerName: "Al Noor Trading",
    status: "pending", currency: "USD", amount: 18000, incoterm: "", paymentTerm: "",
    portLoading: "", portDischarge: "", buyerPoNo: "", productionRequired: false,
    expectedShipAt: "", confirmedAt: "", shippedAt: "", deliveredAt: "", completedAt: "",
    cancelledAt: "", cancelReason: "", erpOrderNo: "", erpSyncStatus: "none",
    source: "manual", ownerId: "u_sales_mia", teamId: "europe", remark: "",
    createdBy: "u_sales_mia", createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
    milestoneIndex: 0
  } as never);
  const orders = await request("/api/orders?q=ZZ1214-001", { headers: auth(manager) });
  assert.equal(orders.response.status, 200, JSON.stringify(orders.json));
  assert.equal(orders.json.orders[0]?.customerName, "Al Noor Trading LLC", "存量订单展示应统一 billingName");

  // --- ② 成交未建单提示名同口径 ---
  store.deals.push({
    id: "deal_1214_won", customerId: "c4", title: "Zz1214 成交商机", stage: "成交",
    product: "温度控制器 TC-90", quantity: 30, unitPrice: 600, amount: 18000, currency: "USD",
    amountType: "won", ownerId: "u_sales_mia", teamId: "europe", nextAction: "建单",
    nextActionAt: "2026-12-15", expectedCloseAt: "2026-12-14",
    stageChangedAt: "2026-12-14T00:00:00.000Z", closedAt: "2026-12-14T00:00:00.000Z"
  } as never);
  const orders2 = await request("/api/orders", { headers: auth(manager) });
  const missing = (orders2.json.missingOrders || []).find((m: any) => m.dealId === "deal_1214_won");
  assert.ok(missing, "成交未建单应出现在 missingOrders");
  assert.equal(missing.customerName, "Al Noor Trading LLC", "未建单提示 customerName 应取 billingName");

  console.log("inspection-1214-leftover-test: 客户 scope 真过滤 + 订单客户名统一口径 全过");
} finally {
  server.close();
}

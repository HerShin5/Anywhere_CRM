import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { clearSavedViewsForTest } from "./routes/customer-detail.js";
import {
  flushModuleStateWrites,
  initModuleStatePersistence,
  setModuleStatePoolForTest,
  type ModuleStateQueryExecutor
} from "./module-state-persistence.js";

// 优化第二批后端专项：客户详情聚合权限/timeline、保存视图隔离+落库往返、
// 全局搜索权限过滤。只用内存测试数据 + 假 pool，不连真实数据库。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start customer detail test server");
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
    body: JSON.stringify({ email, password: "goodjob123" })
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

try {
  const store = getStore();
  // 种子里没有 finance、本团队 super：克隆 admin 测试账号改角色（同测试密码哈希）。
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push(
    { ...adminSeed, id: "u_finance_detail", name: "Finance Detail", email: "finance-detail@service-crm.com", role: "finance" as never },
    { ...adminSeed, id: "u_super_detail", name: "Super Detail", email: "super-detail@service-crm.com", role: "super_admin" as never }
  );

  const customerBase = {
    country: "德国", contact: "Buyer", stage: "跟进中", amount: 0, health: 50, grade: "B",
    nextReminder: "", wecomBound: false, billingName: "", billingAddress: "",
    documentContact: "", defaultPortDischarge: "", defaultIncoterm: "", defaultPaymentTerm: ""
  };
  store.customers.push(
    { ...customerBase, id: "c_detail_shirley", company: "Zzdetail Shirley GmbH", ownerId: "u_sales_shirley", teamId: "europe" } as never,
    { ...customerBase, id: "c_detail_mia", company: "Zzdetail Mia GmbH", ownerId: "u_sales_mia", teamId: "europe" } as never
  );
  store.customerActivities.push({
    id: "act_detail_1", customerId: "c_detail_shirley", type: "call", content: "电话确认规格",
    operatorId: "u_sales_shirley", nextReminder: "", createdAt: "2026-12-01T09:00:00.000Z"
  } as never);
  store.outboundEmailLogs.push({
    id: "mail_detail_1", teamId: "europe", ownerId: "u_sales_shirley", messageId: "<detail-1@test>",
    entityType: "customer", entityId: "c_detail_shirley", to: "buyer@zzdetail.example",
    subject: "Quotation Zzdetail", source: "manual", sentAt: "2026-12-03T09:00:00.000Z",
    createdAt: "2026-12-03T09:00:00.000Z"
  } as never);
  store.whatsappMessages.push({
    id: "wa_detail_1", customerId: "c_detail_shirley", direction: "inbound",
    content: "WhatsApp secret content", contentTranslated: "", mediaUrl: "", status: "received",
    waMessageId: "wa1", createdAt: "2026-12-05T09:00:00.000Z"
  } as never);
  store.deals.push({
    id: "deal_detail_1", customerId: "c_detail_shirley", title: "Zzdetail Deal", stage: "已报价",
    product: "Widget", quantity: 10, unitPrice: 100, amount: 1000, currency: "USD", amountType: "quoted",
    ownerId: "u_sales_shirley", teamId: "europe", nextAction: "跟进报价", nextActionAt: "2026-12-20",
    expectedCloseAt: "2026-12-31", stageChangedAt: "2026-12-04T09:00:00.000Z"
  } as never);
  store.dealEvents.push({
    id: "dealev_detail_1", dealId: "deal_detail_1", type: "stage", content: "推进到已报价",
    operatorId: "u_sales_shirley", fromStage: "已联系", toStage: "已报价",
    createdAt: "2026-12-04T09:00:00.000Z"
  } as never);
  store.orders.push({
    id: "order_detail_1", orderNo: "GJ-SO-2612-0001", companyOrderNo: "ZZDETAIL-001",
    dealId: "deal_detail_1", splitSeq: 1, customerId: "c_detail_shirley",
    customerName: "Zzdetail Shirley GmbH", status: "in_production", currency: "USD", amount: 1000,
    incoterm: "", paymentTerm: "", portLoading: "", portDischarge: "", buyerPoNo: "",
    productionRequired: true, expectedShipAt: "2027-01-10", confirmedAt: "", shippedAt: "",
    deliveredAt: "", completedAt: "", cancelledAt: "", cancelReason: "", erpOrderNo: "",
    erpSyncStatus: "none", source: "manual", ownerId: "u_sales_shirley", teamId: "europe",
    remark: "", createdBy: "u_sales_shirley",
    createdAt: "2026-12-06T09:00:00.000Z", updatedAt: "2026-12-06T09:00:00.000Z"
  } as never);
  store.orderEvents.push({
    id: "orderev_detail_1", orderId: "order_detail_1", type: "status", content: "进入生产",
    operatorId: "u_sales_shirley", toStatus: "in_production", createdAt: "2026-12-07T09:00:00.000Z"
  } as never);
  store.paymentRecords.push({
    id: "pay_detail_1", orderId: "order_detail_1", customerId: "c_detail_shirley", amount: 300,
    currency: "USD", receivedAt: "2026-12-08", kind: "deposit", note: "订金",
    recordedBy: "u_finance_detail", teamId: "europe", createdAt: "2026-12-08T09:00:00.000Z"
  } as never);
  const commissionBase = {
    month: "2026-12", teamId: "europe", dealId: "", productId: "", productName: "Widget",
    quantity: 10, unitPrice: 100, salesAmount: 1000, currency: "USD", exchangeRate: 1,
    exchangeRateDate: "", exchangeRateSource: "manual", settlementCurrency: "USD",
    settlementAmount: 1000, basisType: "deal_amount", dealArchivedAt: "", sourceType: "manual",
    status: "confirmed", edited: false, editNote: "", lastEditedBy: "", lastEditedAt: "",
    createdAt: "2026-12-09T09:00:00.000Z", updatedAt: "2026-12-09T09:00:00.000Z"
  };
  store.monthlySalesRecords.push(
    { ...commissionBase, id: "comm_detail_1", ownerId: "u_sales_shirley", customerId: "c_detail_shirley", customerName: "Zzdetail Shirley GmbH", basisDate: "2026-12-09" } as never,
    // 老记录只有客户名、无 customerId：按公司名匹配
    { ...commissionBase, id: "comm_detail_2", ownerId: "u_sales_shirley", customerId: "", customerName: "Zzdetail Shirley GmbH", basisDate: "2026-12-02", salesAmount: 500, settlementAmount: 500 } as never,
    // 同客户但他人名下：sales 不应看到，finance/manager 可见
    { ...commissionBase, id: "comm_detail_3", ownerId: "u_sales_mia", customerId: "c_detail_shirley", customerName: "Zzdetail Shirley GmbH", basisDate: "2026-12-02", salesAmount: 700, settlementAmount: 700 } as never
  );
  store.leads.push(
    { id: "lead_detail_shirley", company: "Zzdetail Lead Shirley", contact: "A", country: "德国", email: "", phone: "", wechat: "", source: "", intent: "高", stage: "新线索", status: "new", ownerId: "u_sales_shirley", teamId: "europe", estimatedAmount: 0, nextFollowAt: "", lastActivityAt: "", remark: "", convertedCustomerId: "", convertedDealId: "", sourceType: "manual", sourceChannel: "", sourceCampaign: "", externalId: "", sourceUrl: "", createdAt: "2026-12-01T00:00:00.000Z" } as never,
    { id: "lead_detail_mia", company: "Zzdetail Lead Mia", contact: "B", country: "德国", email: "", phone: "", wechat: "", source: "", intent: "高", stage: "新线索", status: "new", ownerId: "u_sales_mia", teamId: "europe", estimatedAmount: 0, nextFollowAt: "", lastActivityAt: "", remark: "", convertedCustomerId: "", convertedDealId: "", sourceType: "manual", sourceChannel: "", sourceCampaign: "", externalId: "", sourceUrl: "", createdAt: "2026-12-01T00:00:00.000Z" } as never
  );

  const shirley = await login("shirley@service-crm.com");
  const mia = await login("mia@service-crm.com");
  const manager = await login("alex@service-crm.com");
  const finance = await login("finance-detail@service-crm.com");
  const superAdmin = await login("super-detail@service-crm.com");

  // ---- detail：负责人本人，timeline 全类型合并倒序 ----
  const own = await request("/api/customers/c_detail_shirley/detail", { headers: auth(shirley) });
  assert.equal(own.response.status, 200, JSON.stringify(own.json));
  assert.equal(own.json.customer.id, "c_detail_shirley");
  assert.deepEqual(
    own.json.timeline.map((item: any) => item.type),
    ["commission", "payment", "order", "whatsapp", "deal", "email", "commission", "activity"],
    "timeline 应按时间倒序合并跟进/邮件/WhatsApp/商机/订单/回款/提成（sales 只见自己提成）"
  );
  assert.equal(own.json.meta.whatsappIncluded, true);
  assert.equal(own.json.meta.whatsappSource, "stored");
  assert.equal(own.json.deals.summary.activeCount, 1);
  assert.equal(own.json.orders.summary.count, 1);
  assert.equal(own.json.commission.summary.count, 2, "sales 提成含 customerId 命中 + 客户名匹配，不含他人名下");
  assert.equal(own.json.commission.summary.salesAmountByCurrency.USD, 1500);

  // ---- detail：sales 看他人客户 404 不泄露 ----
  const other = await request("/api/customers/c_detail_mia/detail", { headers: auth(shirley) });
  assert.equal(other.response.status, 404);
  const missing = await request("/api/customers/c_detail_nope/detail", { headers: auth(shirley) });
  assert.equal(missing.response.status, 404);
  assert.equal(other.json.message, missing.json.message, "无权与不存在同口径");

  // ---- detail：manager 团队可看，但 WhatsApp 仍只给负责人 ----
  const mgr = await request("/api/customers/c_detail_shirley/detail", { headers: auth(manager) });
  assert.equal(mgr.response.status, 200);
  assert.equal(mgr.json.meta.whatsappIncluded, false, "WhatsApp 沿用负责人独占口径，主管不放宽");
  assert.ok(!JSON.stringify(mgr.json).includes("WhatsApp secret content"));
  assert.ok(mgr.json.timeline.some((item: any) => item.type === "email"), "主管 timeline 含团队邮件");
  assert.equal(mgr.json.commission.summary.count, 3, "主管看团队提成");

  // ---- detail：finance 只看客户/订单/提成，timeline 无跟进/邮件/WhatsApp/商机 ----
  const fin = await request("/api/customers/c_detail_shirley/detail", { headers: auth(finance) });
  assert.equal(fin.response.status, 200, JSON.stringify(fin.json));
  assert.equal(fin.json.meta.financeView, true);
  assert.equal(fin.json.meta.whatsappIncluded, false);
  assert.deepEqual(
    [...new Set(fin.json.timeline.map((item: any) => item.type))].sort(),
    ["commission", "order", "payment"],
    "finance timeline 只含订单/回款/提成"
  );
  assert.ok(!JSON.stringify(fin.json).includes("WhatsApp secret content"));
  assert.ok(!JSON.stringify(fin.json).includes("Quotation Zzdetail"), "finance 不见邮件主题");
  assert.ok(!JSON.stringify(fin.json).includes("电话确认规格"), "finance 不见跟进内容");
  assert.equal(fin.json.deals.items.length, 0, "finance 无商机摘要");
  assert.equal(fin.json.customer.activities, undefined, "finance 的 customer 剥掉 activities");
  assert.equal(fin.json.orders.summary.count, 1);
  assert.equal(fin.json.commission.summary.count, 3);

  // ---- detail：super_admin 本团队全部可看（WhatsApp 仍负责人独占） ----
  const sup = await request("/api/customers/c_detail_mia/detail", { headers: auth(superAdmin) });
  assert.equal(sup.response.status, 200);
  const supShirley = await request("/api/customers/c_detail_shirley/detail", { headers: auth(superAdmin) });
  assert.equal(supShirley.response.status, 200);
  assert.ok(!JSON.stringify(supShirley.json).includes("WhatsApp secret content"));

  // ---- 保存视图：CRUD + 用户隔离 + 校验 ----
  const created = await request("/api/saved-views", {
    method: "POST", headers: auth(shirley),
    body: JSON.stringify({ name: "德国跟进中", scope: "customers", filters: { tab: "following", keyword: "GmbH", tags: ["VIP"] } })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.json));
  const viewId = created.json.view.id;
  assert.ok(viewId && created.json.view.createdAt);
  assert.equal(created.json.view.userId, undefined, "响应不带 userId");

  const dup = await request("/api/saved-views", {
    method: "POST", headers: auth(shirley),
    body: JSON.stringify({ name: "德国跟进中", scope: "customers", filters: {} })
  });
  assert.equal(dup.response.status, 409, "同用户同 scope 重名 409");

  const badFilter = await request("/api/saved-views", {
    method: "POST", headers: auth(shirley),
    body: JSON.stringify({ name: "坏视图", scope: "customers", filters: { evil: { nested: true } } })
  });
  assert.equal(badFilter.response.status, 400, "filters 白名单外字段拒绝");
  const bigFilter = await request("/api/saved-views", {
    method: "POST", headers: auth(shirley),
    body: JSON.stringify({ name: "大视图", scope: "customers", filters: { keyword: "x".repeat(101) } })
  });
  assert.equal(bigFilter.response.status, 400, "filters 字符串限长");

  const mineList = await request("/api/saved-views?scope=customers", { headers: auth(shirley) });
  assert.equal(mineList.json.views.length, 1);
  const miaList = await request("/api/saved-views?scope=customers", { headers: auth(mia) });
  assert.equal(miaList.json.views.length, 0, "保存视图按用户隔离");
  const miaDelete = await request(`/api/saved-views/${viewId}`, { method: "DELETE", headers: auth(mia) });
  assert.equal(miaDelete.response.status, 404, "删别人的视图 404");

  const financeLeads = await request("/api/saved-views", {
    method: "POST", headers: auth(finance),
    body: JSON.stringify({ name: "财务线索视图", scope: "leads", filters: {} })
  });
  assert.equal(financeLeads.response.status, 403, "finance 无 lead.read，不能建 leads 视图");
  const financeCustomers = await request("/api/saved-views", {
    method: "POST", headers: auth(finance),
    body: JSON.stringify({ name: "财务客户视图", scope: "customers", filters: { tab: "won" } })
  });
  assert.equal(financeCustomers.response.status, 201);

  // 上限：leads scope 建满 20 个后第 21 个 409
  for (let i = 0; i < 20; i += 1) {
    const res = await request("/api/saved-views", {
      method: "POST", headers: auth(shirley),
      body: JSON.stringify({ name: `线索视图${i}`, scope: "leads", filters: { keyword: `k${i}` } })
    });
    assert.equal(res.response.status, 201, `第 ${i + 1} 个视图应成功`);
  }
  const overLimit = await request("/api/saved-views", {
    method: "POST", headers: auth(shirley),
    body: JSON.stringify({ name: "线索视图超限", scope: "leads", filters: {} })
  });
  assert.equal(overLimit.response.status, 409, "每用户每 scope 上限 20");

  // ---- 保存视图落库往返（假 pool） ----
  const fakeRows = new Map<string, { collection: string; record_id: string; team_id: string; payload_json: string }>();
  const fakePool: ModuleStateQueryExecutor = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.startsWith("CREATE TABLE")) return [[], []];
      if (sql.startsWith("SELECT")) {
        const collection = String(params[0]);
        return [[...fakeRows.values()].filter((row) => row.collection === collection), []];
      }
      if (sql.startsWith("INSERT")) {
        const [collection, recordId, teamId, payloadJson] = params as string[];
        fakeRows.set(`${collection}:${recordId}`, {
          collection, record_id: recordId, team_id: teamId, payload_json: payloadJson
        });
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith("DELETE")) {
        fakeRows.delete(`${params[0]}:${params[1]}`);
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }
  };
  setModuleStatePoolForTest(fakePool);
  const persisted = await request("/api/saved-views", {
    method: "POST", headers: auth(mia),
    body: JSON.stringify({ name: "落库视图", scope: "customers", filters: { tab: "all" } })
  });
  assert.equal(persisted.response.status, 201);
  await flushModuleStateWrites();
  assert.ok(fakeRows.has(`saved_views:${persisted.json.view.id}`), "write-through 应落 module_state_records");

  // 模拟重启：清内存 -> init 灌回 -> 仍能列出
  clearSavedViewsForTest();
  const afterClear = await request("/api/saved-views?scope=customers", { headers: auth(mia) });
  assert.equal(afterClear.json.views.length, 0);
  await initModuleStatePersistence(fakePool);
  const afterReload = await request("/api/saved-views?scope=customers", { headers: auth(mia) });
  assert.equal(afterReload.json.views.length, 1, "重启灌回后视图仍在");
  assert.equal(afterReload.json.views[0].name, "落库视图");

  const deleted = await request(`/api/saved-views/${persisted.json.view.id}`, {
    method: "DELETE", headers: auth(mia)
  });
  assert.equal(deleted.response.status, 200);
  await flushModuleStateWrites();
  assert.ok(!fakeRows.has(`saved_views:${persisted.json.view.id}`), "删除应同步删落库行");
  setModuleStatePoolForTest(null);
  clearSavedViewsForTest();

  // ---- 全局搜索权限过滤 ----
  const salesSearch = await request("/api/global-search?q=Zzdetail", { headers: auth(shirley) });
  assert.equal(salesSearch.response.status, 200, JSON.stringify(salesSearch.json));
  assert.deepEqual(salesSearch.json.customers.map((i: any) => i.id), ["c_detail_shirley"], "sales 搜不到他人客户");
  assert.deepEqual(salesSearch.json.leads.map((i: any) => i.id), ["lead_detail_shirley"]);
  assert.deepEqual(salesSearch.json.deals.map((i: any) => i.id), ["deal_detail_1"]);
  assert.deepEqual(salesSearch.json.orders.map((i: any) => i.id), ["order_detail_1"]);
  assert.equal(salesSearch.json.customers[0].path, "/customers?id=c_detail_shirley");
  assert.ok(Array.isArray(salesSearch.json.files));

  const financeSearch = await request("/api/global-search?q=Zzdetail", { headers: auth(finance) });
  assert.deepEqual(financeSearch.json.leads, [], "finance 搜不到 leads");
  assert.deepEqual(financeSearch.json.deals, [], "finance 搜不到 deals");
  assert.equal(financeSearch.json.customers.length, 2, "finance 客户查单范围全公司");
  assert.equal(financeSearch.json.orders.length, 1);

  const managerSearch = await request("/api/global-search?q=Zzdetail", { headers: auth(manager) });
  assert.equal(managerSearch.json.customers.length, 2, "manager 团队范围");
  assert.equal(managerSearch.json.leads.length, 2);

  const emptySearch = await request("/api/global-search?q=", { headers: auth(shirley) });
  assert.deepEqual(
    [emptySearch.json.customers, emptySearch.json.leads, emptySearch.json.deals, emptySearch.json.orders, emptySearch.json.files],
    [[], [], [], [], []]
  );
  const longSearch = await request(`/api/global-search?q=${"x".repeat(200)}`, { headers: auth(shirley) });
  assert.equal(longSearch.response.status, 200);
  assert.equal(longSearch.json.q.length, 60, "q 限长 60");

  console.log("customer-detail-test: all assertions passed");
} finally {
  setModuleStatePoolForTest(null);
  server.close();
}

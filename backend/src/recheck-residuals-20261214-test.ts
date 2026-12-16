import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";

// 2026-12-14 复查残留专项：
// ① CSV 导入阶段「待联系」映射库内「询盘」，待联系签页/计数命中，不误显跟进中；
// ② 客户编辑 PATCH stage 别名同样归一（编辑表单阶段字段的后端面）；
// ③ 文件分类顶部计数：新增空分类后 stats.categoryCount 立刻包含它。
// 只用内存种子 + 测试数据，不连真实数据库。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start recheck residuals test server");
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

try {
  const manager = await login("alex@service-crm.com");
  const store = getStore();

  // ① 导入「待联系」→ 库内「询盘」，且待联系签页能筛到
  const imported = await request("/api/import-export/customers/import", {
    method: "POST",
    headers: auth(manager),
    body: JSON.stringify({
      fileName: "复查残留测试",
      rows: [{ company: "Zz1214 Pending GmbH", country: "德国", contact: "Buyer", stage: "待联系", grade: "C" }]
    })
  });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.json));
  const pendingCustomer = imported.json.imported?.[0];
  assert.equal(pendingCustomer?.stage, "询盘", "CSV 待联系应映射为询盘");
  assert.equal(store.customers.find((c) => c.id === pendingCustomer.id)?.stage, "询盘");

  const pendingTab = await request("/api/customers?scope=mine&tab=pending", { headers: auth(manager) });
  assert.ok(pendingTab.json.customers.some((c: any) => c.id === pendingCustomer.id), "待联系签页应含导入客户");
  const followingTab = await request("/api/customers?scope=mine&tab=following", { headers: auth(manager) });
  assert.ok(!followingTab.json.customers.some((c: any) => c.id === pendingCustomer.id), "待联系客户不应进跟进中签页");

  // 存量自由文本「待联系」（旧导入原样落库）读时也按待联系筛
  store.customers.push({
    id: "c_1214_legacy_pending", company: "Zz1214 Legacy Pending GmbH", billingName: "",
    country: "德国", contact: "Buyer", stage: "待联系", amount: 0, health: 50, grade: "C",
    nextReminder: "", wecomBound: false, billingAddress: "", documentContact: "",
    defaultPortDischarge: "", defaultIncoterm: "", defaultPaymentTerm: "",
    ownerId: "u_manager_alex", teamId: "europe"
  } as never);
  const pendingTab2 = await request("/api/customers?scope=mine&tab=pending", { headers: auth(manager) });
  assert.ok(pendingTab2.json.customers.some((c: any) => c.id === "c_1214_legacy_pending"), "存量待联系应进待联系签页");

  // ② 编辑阶段：PATCH 别名归一，canonical 原样
  const patched = await request(`/api/customers/${pendingCustomer.id}`, {
    method: "PATCH",
    headers: auth(manager),
    body: JSON.stringify({ stage: "报价中" })
  });
  assert.equal(patched.response.status, 200, JSON.stringify(patched.json));
  assert.equal(patched.json.customer.stage, "已报价", "编辑报价中应映射为已报价");
  const patchedBack = await request(`/api/customers/${pendingCustomer.id}`, {
    method: "PATCH",
    headers: auth(manager),
    body: JSON.stringify({ stage: "询盘" })
  });
  assert.equal(patchedBack.json.customer.stage, "询盘");

  // ③ 文件空分类进顶部计数
  const before = await request("/api/file-center/stats", { headers: auth(manager) });
  assert.equal(before.response.status, 200, JSON.stringify(before.json));
  const beforeCount = Number(before.json.categoryCount);
  assert.ok(Number.isFinite(beforeCount), "stats 应带 categoryCount");
  const created = await request("/api/file-center/categories", {
    method: "POST",
    headers: auth(manager),
    body: JSON.stringify({ name: "Zz1214 复查分类", category: "other" })
  });
  assert.ok(created.response.status === 200 || created.response.status === 201, JSON.stringify(created.json));
  const after = await request("/api/file-center/stats", { headers: auth(manager) });
  assert.equal(Number(after.json.categoryCount), beforeCount + 1, "新增空分类后顶部计数应 +1");

  console.log("recheck-residuals-20261214-test: CSV待联系映射 + 编辑阶段归一 + 文件空分类计数 全过");
} finally {
  server.close();
}

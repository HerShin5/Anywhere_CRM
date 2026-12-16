import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { maskPhoneNumbersInText } from "./routes/workspace.js";

// 顶栏+铃铛改造（2026-12-12）后端行为测试：只用内存演示数据。
// 发站内信/全团队系统通知/收件人目录仅超级管理员；普通用户 403；
// scope=self 自发系统通知（自动化契约）不变；通知手机号打码。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start topbar notifications test server");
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
  const store = getStore();
  const adminUser = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({
    id: "u_super_topbar", name: "Super Topbar", email: "super-topbar@service-crm.com",
    password: adminUser.password, role: "super_admin", teamId: "europe",
    avatar: "ST", status: "active", authVersion: 1
  } as never);

  const sales = await login("shirley@service-crm.com");
  const manager = await login("alex@service-crm.com");
  const admin = await login("admin@service-crm.com");
  const superAdmin = await login("super-topbar@service-crm.com");

  // 未登录 401
  assert.equal((await request("/api/internal-messages/unread-count")).response.status, 401);

  // 普通用户（销售/主管/管理员）发站内信一律 403
  for (const [label, session] of [["sales", sales], ["manager", manager], ["admin", admin]] as const) {
    const r = await request("/api/internal-messages", {
      method: "POST", headers: auth(session),
      body: JSON.stringify({ recipientId: "u_sales_mia", subject: "不该发出", content: "普通用户发信应被拒" })
    });
    assert.equal(r.response.status, 403, `${label} must not send internal messages`);
    const broadcast = await request("/api/internal-messages/system", {
      method: "POST", headers: auth(session),
      body: JSON.stringify({ subject: "不该群发", content: "普通用户群发应被拒", scope: "team" })
    });
    assert.equal(broadcast.response.status, 403, `${label} must not broadcast`);
    const recipients = await request("/api/internal-messages/recipients", { headers: auth(session) });
    assert.equal(recipients.response.status, 403, `${label} must not list recipients`);
  }

  // 超级管理员可以发（含手机号，收件人看到打码版）
  const sent = await request("/api/internal-messages", {
    method: "POST", headers: auth(superAdmin),
    body: JSON.stringify({
      recipientId: "u_sales_mia",
      subject: "客户电话 13812345678 请回电",
      content: "联系人 +86 139-8765-4321，金额 138.00 元，日期 2026-12-12"
    })
  });
  assert.equal(sent.response.status, 201, `super_admin send must succeed: ${JSON.stringify(sent.json)}`);
  assert.ok(!JSON.stringify(sent.json).includes("13812345678"), "send response must mask phone");
  assert.ok(JSON.stringify(sent.json).includes("138****5678"), "masked phone keeps head/tail");

  const mia = await login("mia@service-crm.com");
  const inbox = await request("/api/internal-messages", { headers: auth(mia) });
  const received = (inbox.json.messages as any[]).find((m) => m.id === sent.json.message.id);
  assert.ok(received, "recipient inbox must contain the message");
  assert.ok(!received.subject.includes("13812345678") && received.subject.includes("138****5678"));
  assert.ok(!received.content.includes("13987654321") && !received.content.includes("139-8765-4321"));
  assert.ok(received.content.includes("138.00"), "amount must not be masked");
  assert.ok(received.content.includes("2026-12-12"), "date must not be masked");

  // 超级管理员全团队系统通知
  const broadcast = await request("/api/internal-messages/system", {
    method: "POST", headers: auth(superAdmin),
    body: JSON.stringify({ subject: "顶栏测试广播", content: "全团队可见", scope: "team", idempotencyKey: "topbar-broadcast-1" })
  });
  assert.equal(broadcast.response.status, 201, `super broadcast must succeed: ${JSON.stringify(broadcast.json)}`);
  assert.ok(broadcast.json.recipientCount >= 1);

  // scope=self 自发通知契约不变（销售自动化仍可用，只进自己收件箱）
  const selfOnly = await request("/api/internal-messages/system", {
    method: "POST", headers: auth(sales),
    body: JSON.stringify({ subject: "顶栏自发通知", content: "只进自己收件箱" })
  });
  assert.equal(selfOnly.response.status, 201);
  assert.equal(selfOnly.json.recipientCount, 1);

  // 打码纯函数
  assert.equal(maskPhoneNumbersInText("电话13812345678"), "电话138****5678");
  assert.equal(maskPhoneNumbersInText("+8613812345678"), "138****5678");
  assert.equal(maskPhoneNumbersInText("订单 20261212 金额 138.00"), "订单 20261212 金额 138.00");

  console.log(JSON.stringify({ ok: true, superAdminOnlySend: true, phoneMasked: true, selfScopeKept: true }, null, 2));
} finally {
  server.close();
}

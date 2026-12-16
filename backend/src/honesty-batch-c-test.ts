import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { createPlatformOperationsService } from "./iam/platform-operations-service.js";

// 审计修复批次 C（7/9/10）后端行为测试：只用内存演示数据。
// 7b 系统通知 scope=team 真广播 + 权限；7c 已终止/过期支持会话不报已开启；
// 10 开发信已发但落库失败明确报错（不假成功）。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start honesty batch C test server");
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
  const salesToken = await login("shirley@service-crm.com");
  const managerToken = await login("alex@service-crm.com");
  // 发站内信收紧（2026-12-12）：全团队广播仅超级管理员，补一个本团队超管账号。
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({
    id: "u_super_honesty_c", name: "Super HonestyC", email: "super-honesty-c@service-crm.com",
    password: adminSeed.password, role: "super_admin", teamId: "europe",
    avatar: "SH", status: "active", authVersion: 1
  } as never);
  const superToken = await login("super-honesty-c@service-crm.com");

  // --- 7b: 销售不能群发系统通知 ---
  const salesBroadcast = await request("/api/internal-messages/system", {
    method: "POST",
    headers: auth(salesToken),
    body: JSON.stringify({ subject: "批次C测试广播", content: "销售不应能群发", scope: "team" })
  });
  assert.equal(salesBroadcast.response.status, 403, "sales must not broadcast system notifications");

  // --- 7b: 主管也不能群发（2026-12-12 收紧为仅超级管理员） ---
  const managerBroadcast = await request("/api/internal-messages/system", {
    method: "POST",
    headers: auth(managerToken),
    body: JSON.stringify({ subject: "批次C主管广播", content: "主管不应能群发", scope: "team" })
  });
  assert.equal(managerBroadcast.response.status, 403, "manager must not broadcast system notifications");

  // --- 7b: 超级管理员 scope=team 真发给本团队全体 active 成员 ---
  const europeActive = store.users.filter((u) => u.status === "active" && u.teamId === "europe");
  const broadcast = await request("/api/internal-messages/system", {
    method: "POST",
    headers: auth(superToken),
    body: JSON.stringify({ subject: "批次C测试广播", content: "全团队可见", scope: "team", idempotencyKey: "honesty-c-broadcast-1" })
  });
  assert.equal(broadcast.response.status, 201, `broadcast must succeed: ${JSON.stringify(broadcast.json)}`);
  assert.equal(broadcast.json.scope, "team");
  assert.equal(broadcast.json.recipientCount, europeActive.length, "recipientCount must equal active team members");
  for (const member of europeActive) {
    assert.ok(
      store.internalMessages.some((m) => m.recipientId === member.id && m.subject === "批次C测试广播"),
      `team member ${member.id} must receive the broadcast`
    );
  }
  // 幂等重发不重复投递
  const again = await request("/api/internal-messages/system", {
    method: "POST",
    headers: auth(superToken),
    body: JSON.stringify({ subject: "批次C测试广播", content: "全团队可见", scope: "team", idempotencyKey: "honesty-c-broadcast-1" })
  });
  assert.equal(again.json.deduplicated, true, "broadcast retry with same key must deduplicate");
  assert.equal(
    store.internalMessages.filter((m) => m.subject === "批次C测试广播").length,
    europeActive.length,
    "deduplicated broadcast must not create extra messages"
  );

  // --- 7b: 默认 scope=self 仍只发自己（自动化契约不变） ---
  const selfOnly = await request("/api/internal-messages/system", {
    method: "POST",
    headers: auth(salesToken),
    body: JSON.stringify({ subject: "批次C自发通知", content: "只进自己收件箱" })
  });
  assert.equal(selfOnly.response.status, 201);
  assert.equal(selfOnly.json.recipientCount, 1);
  assert.equal(selfOnly.json.message.recipientId, "u_sales_shirley");

  // --- 10: 开发信已发、落库失败 -> 500 明示已发勿重发 ---
  const shirley = store.users.find((u) => u.id === "u_sales_shirley")!;
  Object.assign(shirley, {
    outboundEmail: "shirley@service-crm.com",
    smtpHost: "smtp.example.com",
    smtpUser: "shirley@service-crm.com",
    smtpPassword: "test-only",
    smtpPort: 465,
    smtpSecure: true
  });
  store.customers.push({
    id: "c_honesty_c", company: "Honesty C Test Co", country: "德国", contact: "Tester",
    ownerId: "u_sales_shirley", teamId: "europe", stage: "新客户", amount: 0, health: 50,
    grade: "C", nextReminder: "", wecomBound: false, email: "buyer@honesty-c.example"
  } as never);

  const originalPersist = store.persist.bind(store);
  let persistCalls = 0;
  // dispatch 内两次 persist（pending 落台账、sent 落台账）放行，
  // 路由层第三次（触点/活动落库）注入失败。
  store.persist = async () => {
    persistCalls += 1;
    if (persistCalls >= 3) throw new Error("injected persist failure");
    return originalPersist();
  };
  try {
    const sent = await request("/api/outreach-journey/send", {
      method: "POST",
      headers: auth(salesToken),
      body: JSON.stringify({
        entityType: "customer", entityId: "c_honesty_c",
        requestId: "honesty-c-send-1", to: "buyer@honesty-c.example",
        subject: "Hello from test", body: "Test body, simulated in test env."
      })
    });
    assert.equal(sent.response.status, 500, `persist failure after send must not fake success: ${JSON.stringify(sent.json)}`);
    assert.equal(sent.json.code, "EMAIL_SENT_PERSIST_FAILED");
    assert.match(String(sent.json.message), /已发出.*不要重发/u);
    assert.equal(sent.json.sent.requestId, "honesty-c-send-1");
    assert.ok(sent.json.sent.messageId, "response must carry messageId for tracing");
    const log = store.outboundEmailLogs.find((l) => l.requestId === "honesty-c-send-1");
    assert.equal(log?.dispatchStatus, "sent", "email log must show the mail really went out");
  } finally {
    store.persist = originalPersist;
  }

  // --- 7c: 已终止/已过期支持会话 start 必须 409，active 才复用 ---
  function fakeService(session: Record<string, unknown>) {
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => {
        if (sql.includes("platform_operators")) return [[{ operator_id: "op_1" }]];
        if (sql.includes("FROM support_access_requests")) {
          return [[{ id: "req_1", status: "approved", requested_by: "op_1", tenant_id: "t_1", reason: "test", requested_minutes: 15, permission_codes_json: "[]" }]];
        }
        if (sql.includes("FROM support_sessions")) return [[session]];
        return [[]];
      }
    };
    return createPlatformOperationsService({ getConnection: async () => connection } as never);
  }
  const actor = { id: "u_platform_test" } as never;
  const future = new Date(Date.now() + 600_000);
  const past = new Date(Date.now() - 600_000);

  await assert.rejects(
    () => fakeService({ id: "ssn_dead", status: "terminated", expires_at: future }).startSupportSession(actor, "req_1"),
    (error: any) => error.status === 409 && /已终止/u.test(error.message),
    "terminated session must not report started"
  );
  await assert.rejects(
    () => fakeService({ id: "ssn_old", status: "active", expires_at: past }).startSupportSession(actor, "req_1"),
    (error: any) => error.status === 409 && /已过期/u.test(error.message),
    "expired session must not report started"
  );
  const reused = await fakeService({ id: "ssn_live", status: "active", expires_at: future }).startSupportSession(actor, "req_1");
  assert.equal(reused.status, "active");
  assert.equal(reused.reused, true);

  console.log("honesty batch C tests passed");
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * 全站巡检 A 严重批专项测试（2026-12-11）。
 * 覆盖：审计日志采集+查询（登录/权限变更落库可查、密钥脱敏）、
 * 禁止停用/删除自己与最后一个管理员、super_admin 报表与 WhatsApp 团队范围、
 * 提成接口已删除。只用内存测试数据，不连真实数据库。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { appendAuditLog, redactAuditText } from "./audit-log.js";
import { isLastActiveAdmin } from "./routes/iam.js";

/* ---- 单元：最后管理员口径 + 日志脱敏 ---- */
{
  const users = [
    { id: "a1", role: "admin", teamId: "t1", status: "active" },
    { id: "s1", role: "sales", teamId: "t1", status: "active" },
    { id: "a2", role: "admin", teamId: "t2", status: "active" },
    { id: "sup", role: "super_admin", teamId: "all", status: "active" }
  ];
  assert.equal(isLastActiveAdmin(users, users[0]), true, "同团队唯一 admin 是最后管理员");
  assert.equal(isLastActiveAdmin(users, users[1]), false, "sales 不是管理员");
  assert.equal(isLastActiveAdmin(users, users[3]), true, "全系统唯一 super_admin 是最后管理员");
  const withSecond = [...users, { id: "a3", role: "admin", teamId: "t1", status: "active" }];
  assert.equal(isLastActiveAdmin(withSecond, withSecond[0]), false, "有第二个 admin 时不是最后管理员");
  assert.ok(!redactAuditText("password=hunter2 token: abc123").includes("hunter2"), "日志必须脱敏密码");
  assert.ok(!redactAuditText("password=hunter2 token: abc123").includes("abc123"), "日志必须脱敏令牌");
}

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start inspection-a test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const json = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, json };
}

async function login(email: string, password = "anywhere123") {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  const cookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const found = cookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return found ? decodeURIComponent(found.split(";")[0].slice(name.length + 1)) : "";
  };
  return { response, token: pick("gj_session"), csrf: pick("gj_csrf") };
}

const auth = (session: { token: string; csrf: string }) => ({
  cookie: `gj_session=${encodeURIComponent(session.token)}; gj_csrf=${encodeURIComponent(session.csrf)}`,
  "x-csrf-token": session.csrf
});

try {
  const store = getStore();
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  // 本团队 super_admin（owner teamId 隔离口径）+ 孤团队唯一管理员
  store.users.push(
    { ...adminSeed, id: "u_super_a", name: "Super A", email: "super-a@service-crm.com", role: "super_admin" as never, teamId: "europe" },
    { ...adminSeed, id: "u_lone_admin", name: "Lone Admin", email: "lone-admin@service-crm.com", role: "admin" as never, teamId: "lone-team" },
    { ...adminSeed, id: "u_lone_manager", name: "Lone Manager", email: "lone-manager@service-crm.com", role: "manager" as never, teamId: "lone-team" }
  );

  /* ---- 审计日志：登录成功/失败落库，super_admin 可查 ---- */
  const superA = await login("super-a@service-crm.com");
  assert.ok(superA.response.ok && superA.token, "super_admin 登录应成功");
  const badLogin = await login("super-a@service-crm.com", "wrong-password-123");
  assert.equal(badLogin.response.status, 401, "错误密码应 401");
  const logs = await request("/api/tools/logs?limit=200", { headers: auth(superA) });
  assert.equal(logs.response.status, 200, JSON.stringify(logs.json));
  const actions = (logs.json.logs as Array<Record<string, any>>).map((l) => l.action);
  assert.ok(actions.includes("login"), "登录成功应进系统日志");
  assert.ok(actions.includes("login_failed"), "登录失败应进系统日志");
  assert.ok(!JSON.stringify(logs.json).includes("wrong-password-123"), "日志不得记录密码");

  // appendAuditLog 直接落库可查 + 脱敏
  await appendAuditLog(store as never, {
    level: "info", category: "system", action: "inspection_a_probe",
    message: "探针 password=should-not-appear", actorId: "u_super_a", actorName: "Super A", teamId: "europe"
  });
  const probe = await request("/api/tools/logs?keyword=inspection_a_probe", { headers: auth(superA) });
  assert.equal(probe.json.logs.length, 1, "审计探针应落库可查");
  assert.ok(!JSON.stringify(probe.json).includes("should-not-appear"), "审计消息必须脱敏");

  /* ---- 报表：super_admin 全通 ---- */
  const report = await request("/api/reports/executive", { headers: auth(superA) });
  assert.equal(report.response.status, 200, `super_admin 报表应 200，实际 ${report.response.status} ${JSON.stringify(report.json)}`);
  assert.ok(report.json.metrics, "报表应有 metrics");

  /* ---- WhatsApp：super_admin 看本团队他人客户会话 ---- */
  store.customers.push({
    id: "c_wa_a", company: "Zzwa A GmbH", country: "德国", contact: "Buyer", stage: "跟进中",
    amount: 0, health: 50, grade: "B", nextReminder: "", wecomBound: false,
    billingName: "", billingAddress: "", documentContact: "", defaultPortDischarge: "",
    defaultIncoterm: "", defaultPaymentTerm: "", ownerId: "u_sales_shirley", teamId: "europe"
  } as never);
  store.whatsappMessages.push({
    id: "wa_a_1", customerId: "c_wa_a", direction: "inbound", content: "hello from buyer",
    contentTranslated: "", mediaUrl: "", status: "received", waMessageId: "wa-a-1",
    createdAt: "2026-12-11T10:00:00.000Z"
  } as never);
  const threads = await request("/api/whatsapp/threads", { headers: auth(superA) });
  assert.equal(threads.response.status, 200, JSON.stringify(threads.json));
  assert.ok(
    (threads.json.threads as Array<Record<string, any>>).some((t) => t.customerId === "c_wa_a"),
    "super_admin 会话列表应含本团队他人客户"
  );
  const detail = await request("/api/whatsapp/customers/c_wa_a/messages", { headers: auth(superA) });
  assert.equal(detail.response.status, 200, `super_admin 看 WhatsApp 详情应 200，实际 ${detail.response.status}`);
  assert.equal(detail.json.canManage, true, "super_admin 本团队可管理 WhatsApp");
  assert.ok(JSON.stringify(detail.json).includes("hello from buyer"), "详情应含消息");

  /* ---- 提成接口已删除 ---- */
  for (const path of ["/api/commission/products", "/api/commission/calculations", "/api/commission/export"]) {
    const gone = await request(path, { headers: auth(superA) });
    assert.equal(gone.response.status, 404, `${path} 应已删除（404），实际 ${gone.response.status}`);
  }

  /* ---- 最后管理员 / 自己：前后端同口径后端拦截 ---- */
  const lone = await login("lone-admin@service-crm.com");
  assert.ok(lone.response.ok && lone.token, "孤团队管理员登录应成功");
  // 停用自己
  const disableSelf = await request("/api/accounts/u_lone_admin", {
    method: "PATCH", headers: auth(lone), body: JSON.stringify({ status: "disabled" })
  });
  assert.ok(disableSelf.response.status >= 400, "不能停用自己");
  // 删除自己
  const deleteSelf = await request("/api/accounts/u_lone_admin", { method: "DELETE", headers: auth(lone) });
  assert.ok(deleteSelf.response.status >= 400, "不能删除自己");
  // 降级自己：自改角色守卫先拦（403），比最后管理员 409 更严、更靠前。
  const demoteSelf = await request("/api/accounts/u_lone_admin", {
    method: "PATCH", headers: auth(lone), body: JSON.stringify({ role: "sales" })
  });
  assert.equal(demoteSelf.response.status, 403, "不能修改自己账号的角色");
  assert.equal(store.users.find((u) => u.id === "u_lone_admin")?.role, "admin", "降级自己被拦后角色不变");
  // 层级闸：主管管不了管理员（停用/删除都按不存在处理，不泄露），
  // 最后管理员 409 因此是纵深防御，口径由上方 isLastActiveAdmin 单元断言覆盖。
  const loneManager = await login("lone-manager@service-crm.com");
  assert.ok(loneManager.response.ok && loneManager.token, "孤团队主管登录应成功");
  const disableLast = await request("/api/accounts/u_lone_admin/disable", {
    method: "PATCH", headers: auth(loneManager), body: "{}"
  });
  assert.equal(disableLast.response.status, 404, `主管停用管理员应被层级闸拦（404），实际 ${disableLast.response.status} ${JSON.stringify(disableLast.json)}`);
  const deleteLast = await request("/api/accounts/u_lone_admin", { method: "DELETE", headers: auth(loneManager) });
  assert.equal(deleteLast.response.status, 404, "主管删除管理员应被层级闸拦（404）");
  assert.equal(store.users.find((u) => u.id === "u_lone_admin")?.status, "active", "最后管理员仍在用");
  // 对照组：层级内可正常停用——主管停用同团队销售应成功，证明不是全线误拦。
  store.users.push({ ...adminSeed, id: "u_lone_sales", name: "Lone Sales", email: "lone-sales@service-crm.com", role: "sales" as never, teamId: "lone-team" });
  const disableOk = await request("/api/accounts/u_lone_sales/disable", {
    method: "PATCH", headers: auth(loneManager), body: "{}"
  });
  assert.equal(disableOk.response.status, 200, `主管停用同团队销售应成功，实际 ${disableOk.response.status} ${JSON.stringify(disableOk.json)}`);

  /* ---- 权限变更进日志 ---- */
  const actionsAfter = (store.logs as Array<Record<string, any>>).map((l) => l.action);
  assert.ok(
    actionsAfter.includes("member_permission_change") || actionsAfter.includes("member_disable"),
    "成员停用/权限变更应进系统日志"
  );

  console.log(JSON.stringify({
    ok: true,
    auditLogsQueryable: true,
    superAdminReport: true,
    superAdminWhatsApp: true,
    commissionRemoved: true,
    lastAdminProtected: true
  }, null, 2));
} finally {
  server.close();
}

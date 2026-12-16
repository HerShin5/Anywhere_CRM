/**
 * 大修第2件 B批接口验证（集成中心 + MFA + AI智能体深水）。
 * 只用内存演示数据：MFA 无 MySQL 时应明确 available=false；
 * 集成服务未启用时应明确报错；Agent 记忆/触发器/序列/治理/检查点走真实接口。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { createPlatformMfaService, platformMfaTestHelpers } from "./iam/platform-mfa.js";
import type { SessionUser } from "./types.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, token = "", options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(token ? { cookie: `gj_session=${encodeURIComponent(token)}` } : {}),
      ...(options.headers || {}),
    },
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { status: response.status, json, headers: response.headers };
}

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "anywhere123" }),
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  assert.equal(json.mfaRequired, undefined, "未绑定 MFA 的演示账号不应被第二步拦住");
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("gj_session=".length)) : "";
  assert.ok(response.ok && token, `login failed ${email}`);
  // CSRF: 写操作带 gj_csrf cookie + header
  const csrfCookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_csrf=")) ?? "";
  const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split(";")[0].slice("gj_csrf=".length)) : "";
  return { token, csrf };
}

try {
  const { token, csrf } = await login("admin@service-crm.com");
  const write = (path: string, method: string, body: unknown = {}) =>
    request(path, token, { method, body: JSON.stringify(body), headers: { cookie: `gj_session=${encodeURIComponent(token)}; gj_csrf=${encodeURIComponent(csrf)}`, "x-csrf-token": csrf } });

  // MFA：内存模式无 platformMfa 服务 → 状态明确不可用；绑定入口先验密码
  const mfaStatus = await request("/api/auth/mfa/status", token);
  assert.equal(mfaStatus.status, 200);
  assert.equal(mfaStatus.json.available, false);
  assert.ok(String(mfaStatus.json.reason).length > 0);
  const badSetup = await write("/api/auth/mfa/setup", "POST", { password: "wrong-password" });
  assert.equal(badSetup.status, 401);
  const setup = await write("/api/auth/mfa/setup", "POST", { password: "anywhere123" });
  assert.equal(setup.status, 503, "无 MFA 服务时明确 503，不假装能绑");
  const badDisable = await write("/api/auth/mfa/disable", "POST", { password: "wrong-password", code: "123456" });
  assert.equal(badDisable.status, 401);

  // 集成中心：服务未启用/无权限时明确报错，不返回假数据
  const catalog = await request("/api/integrations/catalog", token);
  assert.ok([403, 503].includes(catalog.status), `catalog 应明确不可用，实际 ${catalog.status}`);
  const runners = await request("/api/integrations/local-runners", token);
  assert.ok([403, 503].includes(runners.status), `local-runners 应明确不可用，实际 ${runners.status}`);

  // Agent 记忆：建 → 启用 → 改 → 归档 → 删（测试数据）
  const created = await write("/api/agent/memories", "POST", {
    type: "user_preference", scope: "personal", title: "B批测试记忆",
    content: "深水 B 批验证用，测完即删", sourceType: "manual", confidence: 80,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const memoryId = String((created.json.memory as Record<string, unknown>).id);
  const activated = await write(`/api/agent/memories/${memoryId}/activate`, "POST");
  assert.equal((activated.json.memory as Record<string, unknown>).status, "active");
  const patched = await write(`/api/agent/memories/${memoryId}`, "PATCH", { title: "B批测试记忆（改）" });
  assert.equal((patched.json.memory as Record<string, unknown>).title, "B批测试记忆（改）");
  const archived = await write(`/api/agent/memories/${memoryId}/archive`, "POST");
  assert.equal((archived.json.memory as Record<string, unknown>).status, "archived");
  const deleted = await write(`/api/agent/memories/${memoryId}`, "DELETE");
  assert.equal(deleted.json.deleted, memoryId);

  // Agent 触发器：建 → 暂停 → 恢复 → 立即运行 → 删
  const trigger = await write("/api/agent/triggers", "POST", {
    name: "B批测试触发器", eventType: "lead_overdue", mode: "notify",
    intervalMinutes: 60, thresholdDays: 3, healthBelow: 60, maxPerScan: 5,
  });
  assert.equal(trigger.status, 201, JSON.stringify(trigger.json));
  const triggerId = String((trigger.json.rule as Record<string, unknown>).id);
  const paused = await write(`/api/agent/triggers/${triggerId}/pause`, "POST");
  assert.equal((paused.json.rule as Record<string, unknown>).status, "paused");
  const resumed = await write(`/api/agent/triggers/${triggerId}/resume`, "POST");
  assert.equal((resumed.json.rule as Record<string, unknown>).status, "active");
  const ran = await write(`/api/agent/triggers/${triggerId}/run`, "POST");
  assert.equal(ran.status, 200, JSON.stringify(ran.json));
  const triggerDeleted = await write(`/api/agent/triggers/${triggerId}`, "DELETE");
  assert.equal(triggerDeleted.json.deleted, triggerId);

  // 外联序列 / 治理 / 检查点（不存在的任务应明确报错）
  const sequences = await request("/api/agent/outreach-sequences?limit=5", token);
  assert.equal(sequences.status, 200);
  assert.ok(Array.isArray(sequences.json.sequences));
  const governance = await request("/api/agent/governance", token);
  assert.equal(governance.status, 200);
  assert.ok(governance.json.last24Hours && governance.json.budgets);
  const checkpoints = await request("/api/agent/missions/not-exist/checkpoints", token);
  assert.ok(checkpoints.status >= 400, "不存在的任务查检查点应报错");


  // MFA 解绑逻辑（假 pool，不碰真实库）：强制开关开且被要求启用时拒绝、错码拒绝、对码才删
  // （2026-12-16 策略：开关关时被要求账号也可凭密码+验证码解绑，防超管绑后锁死）
  process.env.PLATFORM_MFA_ENCRYPTION_KEY = "deep-batch-b-test-key-at-least-32-characters";
  const secret = "JBSWY3DPEHPK3PXP";
  const actor = { id: "u_test", email: "test@example.com", role: "admin", teamId: "t1" } as unknown as SessionUser;
  const makePool = (required: boolean, deleted: string[]) => ({
    query: async (sql: string) => {
      if (sql.startsWith("DELETE")) { deleted.push(sql); return [{ affectedRows: 1 }]; }
      if (sql.includes("FROM platform_operators")) return [[{ id: "op1", mfa_required: required, status: "active" }]];
      if (sql.includes("FROM platform_operator_mfa")) return [[{ secret_encrypted: platformMfaTestHelpers.protect(secret), last_used_step: null, enabled: true }]];
      if (sql.includes("FROM platform_mfa_recovery_codes") && sql.startsWith("SELECT")) return [[]];
      return [[]];
    },
  });
  const deletedRequired: string[] = [];
  process.env.PLATFORM_MFA_ENFORCED = "true";
  await assert.rejects(
    () => createPlatformMfaService(makePool(true, deletedRequired) as never).disable(actor, "123456"),
    /不能自助解绑/,
  );
  delete process.env.PLATFORM_MFA_ENFORCED;
  assert.equal(deletedRequired.length, 0);
  const deletedWrong: string[] = [];
  await assert.rejects(
    () => createPlatformMfaService(makePool(false, deletedWrong) as never).disable(actor, "000000"),
    /验证码错误/,
  );
  assert.equal(deletedWrong.length, 0);
  const deletedOk: string[] = [];
  const goodCode = platformMfaTestHelpers.totp(secret);
  await createPlatformMfaService(makePool(false, deletedOk) as never).disable(actor, goodCode);
  assert.equal(deletedOk.length, 3, "恢复码/挑战/MFA 记录三处都删");

  console.log("deep-batch-b-test: all assertions passed");
} finally {
  server.close();
}

/**
 * MFA 强制覆盖补齐专项测试（2026-12-16 安全深挖）。
 * 覆盖此前核查出的绕过口子：
 * 1. 销售/财务有 MFA 登记时登录不再绕过第二步（登录闸覆盖全部角色）；
 * 2. admin/manager 懒登记开 MFA 通道（此前只有 super_admin 能绑）；
 * 3. 已绑定账号的旧令牌（没过第二步）在 requireAuth 被拦；
 * 4. 绑定/解绑 bump authVersion，旧令牌立即失效；
 * 5. 插件客户端完成第二步拿到插件令牌；账号过期 verify 不发会话；
 * 6. 确认绑定错码限次锁定；强制开关关时可自助解绑、开时不可。
 * 只用内存演示数据 + 假 pool，不碰真实库。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { publicUser, signMfaSetupToken, signToken } from "./auth.js";
import {
  createPlatformMfaService,
  isMfaRequiredForRole,
  mfaRequiredRoles,
  platformMfaTestHelpers,
  PLATFORM_OPERATOR_NOT_FOUND
} from "./iam/platform-mfa.js";
import type { SessionUser } from "./types.js";

process.env.PLATFORM_MFA_ENCRYPTION_KEY = "mfa-enforcement-test-key-at-least-32-chars";

// ---------- 策略默认值 ----------
delete process.env.MFA_REQUIRED_ROLES;
assert.deepEqual(mfaRequiredRoles(), ["super_admin", "admin"], "默认强制名单只有超管+管理员");
assert.equal(isMfaRequiredForRole("sales"), false, "销售默认不强制");
assert.equal(isMfaRequiredForRole("manager"), false, "主管默认不强制");
process.env.MFA_REQUIRED_ROLES = "super_admin,admin,manager";
assert.equal(isMfaRequiredForRole("manager"), true, "名单可配置加入主管");
delete process.env.MFA_REQUIRED_ROLES;

// ---------- 服务层：假 pool ----------
interface OperatorRow { id: string; user_id: string; mfa_required: boolean; status: string }
interface MfaRow { secret_encrypted: string; enabled: boolean; failed_attempts: number; locked_until: string | null; last_used_step: number | null }

function makeFakePool() {
  const operators = new Map<string, OperatorRow>();
  const mfaRows = new Map<string, MfaRow>();
  const inserted: string[] = [];
  const pool = {
    async query(sql: string, params: unknown[] = []) {
      const text = sql.replace(/\s+/gu, " ");
      if (text.includes("FROM platform_operators WHERE user_id = ?")) {
        const row = operators.get(String(params[0]));
        return [row ? [{ id: row.id, mfa_required: row.mfa_required, status: row.status }] : []];
      }
      if (text.startsWith("INSERT INTO platform_operators")) {
        const userId = String(params[0]);
        inserted.push(userId);
        if (!operators.has(userId)) {
          operators.set(userId, { id: `pop_${userId}`, user_id: userId, mfa_required: Boolean(params[2]), status: "active" });
        }
        return [{ affectedRows: 1 }];
      }
      if (text.includes("SELECT enabled FROM platform_operator_mfa")) {
        const row = mfaRows.get(String(params[0]));
        return [row ? [{ enabled: row.enabled }] : []];
      }
      if (text.startsWith("INSERT INTO platform_operator_mfa")) {
        mfaRows.set(String(params[0]), { secret_encrypted: String(params[1]), enabled: false, failed_attempts: 0, locked_until: null, last_used_step: null });
        return [{ affectedRows: 1 }];
      }
      if (text.includes("SELECT secret_encrypted, failed_attempts, locked_until")) {
        const row = mfaRows.get(String(params[0]));
        return [row ? [{ secret_encrypted: row.secret_encrypted, failed_attempts: row.failed_attempts, locked_until: row.locked_until }] : []];
      }
      if (text.includes("SELECT secret_encrypted, last_used_step, enabled")) {
        const row = mfaRows.get(String(params[0]));
        return [row ? [{ secret_encrypted: row.secret_encrypted, last_used_step: row.last_used_step, enabled: row.enabled }] : []];
      }
      if (text.startsWith("UPDATE platform_operator_mfa SET failed_attempts = ?, locked_until")) {
        const row = mfaRows.get(String(params[1]))!;
        row.failed_attempts = Number(params[0]);
        row.locked_until = new Date(Date.now() + 10 * 60_000).toISOString();
        return [{ affectedRows: 1 }];
      }
      if (text.startsWith("UPDATE platform_operator_mfa SET failed_attempts = ?")) {
        mfaRows.get(String(params[1]))!.failed_attempts = Number(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (text.startsWith("UPDATE platform_operator_mfa SET enabled = TRUE")) {
        const row = mfaRows.get(String(params[1]))!;
        row.enabled = true;
        row.last_used_step = Number(params[0]);
        row.failed_attempts = 0;
        row.locked_until = null;
        return [{ affectedRows: 1 }];
      }
      if (text.includes("FROM platform_mfa_recovery_codes")) return [[]];
      if (text.startsWith("DELETE FROM platform_mfa_recovery_codes")) return [{ affectedRows: 0 }];
      if (text.startsWith("DELETE FROM platform_mfa_challenges")) return [{ affectedRows: 0 }];
      if (text.startsWith("DELETE FROM platform_operator_mfa")) {
        mfaRows.delete(String(params[0]));
        return [{ affectedRows: 1 }];
      }
      if (text.startsWith("INSERT INTO platform_mfa_recovery_codes")) return [{ affectedRows: 1 }];
      throw new Error(`fake pool 未模拟的 SQL: ${text.slice(0, 120)}`);
    }
  };
  return { pool, operators, mfaRows, inserted };
}

function actor(id: string, role: string): SessionUser {
  return { id, name: id, email: `${id}@example.com`, role, teamId: "europe", authVersion: 1 } as SessionUser;
}

{
  const { pool, operators, inserted } = makeFakePool();
  const service = createPlatformMfaService(pool as never);

  // admin 懒登记：首次查状态自动补登记行，且 required 按默认名单为真
  const adminStatus = await service.status(actor("u_admin_x", "admin"));
  assert.equal(adminStatus.required, true, "admin 在默认强制名单内");
  assert.equal(adminStatus.configured, false);
  assert.deepEqual(inserted, ["u_admin_x"], "admin 首次查状态懒登记一次");
  await service.status(actor("u_admin_x", "admin"));
  assert.deepEqual(inserted, ["u_admin_x"], "已有登记不重复插入");

  // manager 懒登记但默认不强制
  const managerStatus = await service.status(actor("u_manager_x", "manager"));
  assert.equal(managerStatus.required, false, "manager 默认不强制");
  assert.ok(operators.has("u_manager_x"), "manager 有 MFA 通道可自愿绑定");

  // sales 不登记、抛专用码（登录闸据此放行，绝不锁普通账号）
  await assert.rejects(
    () => service.status(actor("u_sales_x", "sales")),
    (error: unknown) => (error as { code?: string }).code === PLATFORM_OPERATOR_NOT_FOUND,
    "sales 无 MFA 登记抛专用码"
  );
  assert.equal(operators.has("u_sales_x"), false, "sales 不被懒登记");

  // 确认绑定错码限次：错 5 次后锁定，对码也被拒
  const enrollment = await service.enroll(actor("u_admin_x", "admin"));
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() => service.confirmEnrollment(actor("u_admin_x", "admin"), "000000"), /验证码错误/u);
  }
  const goodCode = platformMfaTestHelpers.totp(enrollment.secret);
  await assert.rejects(() => service.confirmEnrollment(actor("u_admin_x", "admin"), goodCode), /暂时锁定/u, "错 5 次后锁定");

  // 解绑策略：强制开关关 → 被要求账号也可凭码解绑；开关开 → 拒绝
  const { pool: pool2 } = makeFakePool();
  const service2 = createPlatformMfaService(pool2 as never);
  const enr2 = await service2.enroll(actor("u_super_x", "super_admin"));
  await service2.confirmEnrollment(actor("u_super_x", "super_admin"), platformMfaTestHelpers.totp(enr2.secret));
  delete process.env.PLATFORM_MFA_ENFORCED;
  process.env.PLATFORM_MFA_ENFORCED = "true";
  await assert.rejects(
    () => service2.disable(actor("u_super_x", "super_admin"), platformMfaTestHelpers.totp(enr2.secret, Math.floor(Date.now() / 30_000) + 1)),
    /不能自助解绑/u,
    "强制开关开时被要求账号不能自助解绑"
  );
  delete process.env.PLATFORM_MFA_ENFORCED;
  await service2.disable(actor("u_super_x", "super_admin"), platformMfaTestHelpers.totp(enr2.secret, Math.floor(Date.now() / 30_000) + 1));
  assert.equal((await service2.status(actor("u_super_x", "super_admin"))).configured, false, "开关关时可解绑，不锁死超管");
}

// ---------- HTTP 层：假 platformMfa 注入内存 store ----------
interface FakeMfaState { required: boolean; configured: boolean }
const fakeStates = new Map<string, FakeMfaState>();
getStore().platformMfa = {
  async status(user) {
    const state = fakeStates.get(user.id);
    if (!state) throw Object.assign(new Error("当前账号不是平台运维账号"), { status: 403, code: PLATFORM_OPERATOR_NOT_FOUND });
    return { ...state };
  },
  async createChallenge() {
    return { challengeId: "mfac_test_challenge_0001", expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
  },
  async enroll() {
    return { secret: "JBSWY3DPEHPK3PXP", otpauthUrl: "otpauth://totp/test", recoveryCodes: ["AAAA1111"] };
  },
  async confirmEnrollment(user, code) {
    if (code !== "123456") throw Object.assign(new Error("MFA 验证码错误"), { status: 401 });
    const state = fakeStates.get(user.id) ?? { required: false, configured: false };
    state.configured = true;
    fakeStates.set(user.id, state);
  },
  async verifyChallenge(_user, _challengeId, code) {
    if (code !== "123456") throw Object.assign(new Error("MFA 验证码错误"), { status: 401 });
  },
  async disable(user, code) {
    if (code !== "123456") throw Object.assign(new Error("MFA 验证码错误，未解绑"), { status: 401 });
    const state = fakeStates.get(user.id);
    if (state) state.configured = false;
  }
};

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function call(path: string, options: { method?: string; body?: unknown; token?: string; csrf?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.token) headers.cookie = `gj_session=${encodeURIComponent(options.token)}${options.csrf ? `; gj_csrf=${encodeURIComponent(options.csrf)}` : ""}`;
  if (options.csrf) headers["x-csrf-token"] = options.csrf;
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  const setCookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const found = setCookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return found ? decodeURIComponent(found.split(";")[0].slice(name.length + 1)) : "";
  };
  return { status: response.status, json, token: pick("gj_session"), csrf: pick("gj_csrf") };
}

const login = (email: string, extra: Record<string, unknown> = {}) =>
  call("/api/auth/login", { method: "POST", body: { email, password: "anywhere123", ...extra } });

try {
  delete process.env.PLATFORM_MFA_ENFORCED;

  // 1. 销售已绑定 MFA：登录必须过第二步（此前角色白名单外直接放行）
  fakeStates.set("u_sales_shirley", { required: false, configured: true });
  const salesLogin = await login("shirley@service-crm.com");
  assert.equal(salesLogin.status, 202, "销售已绑定 MFA 登录被第二步拦住");
  assert.equal(salesLogin.json.mfaRequired, true);
  assert.ok(salesLogin.json.challengeId, "返回挑战");
  assert.equal(salesLogin.token, "", "未过第二步不发会话 cookie");
  fakeStates.delete("u_sales_shirley");

  // 2. 管理员被要求但未绑定：开关关 → 正常登录；开关开 → 先绑定
  fakeStates.set("u_admin", { required: true, configured: false });
  const adminOff = await login("admin@service-crm.com");
  assert.equal(adminOff.status, 200, "强制开关关时管理员不被锁");
  assert.ok(adminOff.token);
  process.env.PLATFORM_MFA_ENFORCED = "true";
  const adminOn = await login("admin@service-crm.com");
  assert.equal(adminOn.status, 202, "强制开关开时未绑定管理员先走绑定");
  assert.equal(adminOn.json.mfaSetupRequired, true);
  assert.ok(adminOn.json.setupToken, "返回绑定凭证");
  delete process.env.PLATFORM_MFA_ENFORCED;

  // 3. 已绑定管理员的旧令牌（mfa=false）访问业务接口被拦，状态/本人信息例外
  fakeStates.set("u_admin", { required: true, configured: true });
  const adminUser = getStore().users.find((item) => item.id === "u_admin")!;
  const staleToken = signToken(publicUser(adminUser), { mfaVerified: false });
  const blocked = await call("/api/profile", { token: staleToken });
  assert.equal(blocked.status, 401, "没过第二步的旧令牌被 requireAuth 拦");
  assert.equal(blocked.json.code, "MFA_REQUIRED");
  const me = await call("/api/auth/me", { token: staleToken });
  assert.equal(me.status, 200, "本人信息只读口例外");
  const status = await call("/api/auth/mfa/status", { token: staleToken });
  assert.equal(status.status, 200, "MFA 状态只读口例外");
  assert.equal(status.json.configured, true);
  const freshToken = signToken(publicUser(adminUser), { mfaVerified: true });
  const allowed = await call("/api/profile", { token: freshToken });
  assert.equal(allowed.status, 200, "过第二步的令牌正常访问");

  // 4. 插件完成第二步拿到插件令牌（此前误发网页 cookie、插件走不通）
  const pluginVerify = await call("/api/auth/mfa/verify", {
    method: "POST",
    body: { email: "admin@service-crm.com", challengeId: "mfac_test_challenge_0001", code: "123456", client: "plugin" }
  });
  assert.equal(pluginVerify.status, 200);
  assert.equal(pluginVerify.json.client, "plugin");
  assert.ok(typeof pluginVerify.json.token === "string" && pluginVerify.json.token.length > 20, "返回插件令牌");
  assert.equal(pluginVerify.token, "", "插件不种网页 cookie");

  // 5. 账号过期：verify 不发会话
  const mia = getStore().users.find((item) => item.id === "u_sales_mia")! as { expiresAt?: string };
  mia.expiresAt = new Date(Date.now() - 60_000).toISOString();
  const expiredVerify = await call("/api/auth/mfa/verify", {
    method: "POST",
    body: { email: "mia@service-crm.com", challengeId: "mfac_test_challenge_0001", code: "123456" }
  });
  assert.equal(expiredVerify.status, 403, "过期账号 verify 被拒");
  mia.expiresAt = undefined;

  // 6. 绑定成功作废旧令牌：confirm 前的会话 confirm 后失效
  fakeStates.set("u_manager_alex", { required: false, configured: false });
  const managerLogin = await login("alex@service-crm.com");
  assert.equal(managerLogin.status, 200);
  const managerUser = getStore().users.find((item) => item.id === "u_manager_alex")!;
  const setupToken = signMfaSetupToken(publicUser(managerUser));
  const confirm = await call("/api/auth/mfa/confirm", { method: "POST", body: { setupToken, code: "123456" } });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.json.requiresRelogin, true);
  const afterConfirm = await call("/api/auth/me", { token: managerLogin.token });
  assert.equal(afterConfirm.status, 401, "绑定后旧会话立即失效");
  // 绑定后登录要过第二步
  const managerRelogin = await login("alex@service-crm.com");
  assert.equal(managerRelogin.status, 202, "绑定后主管登录也要过第二步");

  // 7. 解绑作废旧令牌
  fakeStates.set("u_admin", { required: true, configured: true });
  const adminFresh = signToken(publicUser(adminUser), { mfaVerified: true });
  const adminCsrfLogin = await call("/api/auth/mfa/verify", {
    method: "POST",
    body: { email: "admin@service-crm.com", challengeId: "mfac_test_challenge_0001", code: "123456" }
  });
  assert.equal(adminCsrfLogin.status, 200);
  const disable = await call("/api/auth/mfa/disable", {
    method: "POST",
    token: adminCsrfLogin.token,
    csrf: adminCsrfLogin.csrf,
    body: { password: "anywhere123", code: "123456" }
  });
  assert.equal(disable.status, 200, `解绑成功: ${JSON.stringify(disable.json)}`);
  assert.equal(disable.json.requiresRelogin, true);
  const afterDisable = await call("/api/auth/me", { token: adminFresh });
  assert.equal(afterDisable.status, 401, "解绑后旧令牌立即失效");
} finally {
  server.close();
  delete process.env.PLATFORM_MFA_ENFORCED;
  getStore().platformMfa = undefined;
}

console.log(JSON.stringify({
  ok: true,
  salesConfiguredChallenged: true,
  adminForcedEnrollmentWhenEnforced: true,
  staleTokenBlocked: true,
  pluginVerifyToken: true,
  expiredVerifyRejected: true,
  confirmRevokesOldSessions: true,
  disableRevokesOldSessions: true,
  lazyProvisionAdminManager: true,
  confirmAttemptLockout: true
}, null, 2));

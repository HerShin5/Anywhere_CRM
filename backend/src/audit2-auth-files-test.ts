/**
 * 审计批次B（#4 MFA fail-closed / #6 文件跨租户 / #8 文件中心权限与 fileId）专项测试。
 * 只用内存演示数据与假 platformMfa，不碰真实库；注入的桩测完还原。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { PLATFORM_OPERATOR_NOT_FOUND, isPlatformOperatorNotFound, type PlatformMfaService } from "./iam/platform-mfa.js";
import { fileIdSchema, fileLinkSchema, linkFileToEntity, listFileLinks, unlinkFile } from "./file-center-service.js";
import type { SessionUser } from "./types.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "goodjob123" }),
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("gj_session=".length)) : "";
  const csrfCookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_csrf=")) ?? "";
  const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split(";")[0].slice("gj_csrf=".length)) : "";
  return { status: response.status, json, token, csrf };
}

function mfaStub(status: PlatformMfaService["status"]): PlatformMfaService {
  const unused = async (): Promise<never> => { throw new Error("stub: not used"); };
  return {
    status,
    createChallenge: async () => ({ challengeId: "mfac_test_challenge_123456", expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    enroll: unused,
    confirmEnrollment: unused,
    verifyChallenge: unused,
    disable: unused,
  } as unknown as PlatformMfaService;
}

const store = getStore();
const originalMfa = store.platformMfa;
try {
  // #4a 非运维账号（专用错误码）→ 正常发会话，不锁普通管理员
  store.platformMfa = mfaStub(async () => {
    throw Object.assign(new Error("当前账号不是平台运维账号"), { status: 403, code: PLATFORM_OPERATOR_NOT_FOUND });
  });
  const nonOperator = await login("admin@service-crm.com");
  assert.equal(nonOperator.status, 200, `非运维账号应正常登录，实际 ${nonOperator.status}`);
  assert.ok(nonOperator.token, "非运维账号应拿到会话 cookie");

  // #4b DB 故障（无专用码）→ fail-closed 503，不发会话
  store.platformMfa = mfaStub(async () => { throw new Error("ER_CON_COUNT_ERROR: too many connections"); });
  const dbDown = await login("admin@service-crm.com");
  assert.equal(dbDown.status, 503, `MFA 状态查询故障应 fail-closed，实际 ${dbDown.status}`);
  assert.equal(dbDown.token, "", "故障时绝不能发会话 cookie");
  assert.equal(dbDown.json.mfaRequired, undefined);

  // #4c 运维账号停用（403 但无专用码）→ 同样 fail-closed
  store.platformMfa = mfaStub(async () => {
    throw Object.assign(new Error("平台运维账号已停用"), { status: 403 });
  });
  const disabled = await login("admin@service-crm.com");
  assert.equal(disabled.status, 503, `运维账号停用应 fail-closed，实际 ${disabled.status}`);
  assert.equal(disabled.token, "");

  // #4d 已绑定 → 仍走第二步（202），不发会话
  store.platformMfa = mfaStub(async () => ({ required: true, configured: true }));
  const configured = await login("admin@service-crm.com");
  assert.equal(configured.status, 202);
  assert.equal(configured.json.mfaRequired, true);
  assert.equal(configured.token, "");

  // 错误码判定函数本身
  assert.equal(isPlatformOperatorNotFound(Object.assign(new Error("x"), { code: PLATFORM_OPERATOR_NOT_FOUND })), true);
  assert.equal(isPlatformOperatorNotFound(new Error("db down")), false);
  assert.equal(isPlatformOperatorNotFound(null), false);
} finally {
  store.platformMfa = originalMfa;
}

// #8a fileId 真实格式 file_<24位hex> 可建关联，uuid 兼容，垃圾格式拒绝
const realFileId = "file_0123456789abcdef01234567";
assert.equal(fileIdSchema.safeParse(realFileId).success, true, "真实 fileId 应通过校验");
assert.equal(fileIdSchema.safeParse("123e4567-e89b-12d3-a456-426614174000").success, true, "历史 uuid 应兼容");
assert.equal(fileIdSchema.safeParse("file_short").success, false);
assert.equal(fileIdSchema.safeParse("../../etc/passwd").success, false);
const parsedLink = fileLinkSchema.safeParse({ fileId: realFileId, linkType: "customer", linkId: "c_test_audit2" });
assert.equal(parsedLink.success, true, "真实 fileId 建关联参数应通过");
const actor = { id: "u_test_audit2", name: "Audit2 Test", teamId: "team_audit2" } as unknown as SessionUser;
const link = linkFileToEntity(parsedLink.data!, actor);
assert.equal(link.fileId, realFileId);
assert.equal(listFileLinks(realFileId, "team_audit2").length, 1, "关联应可查到");
assert.equal(listFileLinks(realFileId, "other_team").length, 0, "关联按团队隔离");
assert.equal(unlinkFile(realFileId, link.id, "team_audit2"), true, "测完清理关联");

// #8b 文件中心 IAM 闸：sales 有 training.read 可读；临时改 finance（无 training.read）应 403
const sales = await login("shirley@service-crm.com");
assert.equal(sales.status, 200);
const salesUser = store.users.find((user) => user.email === "shirley@service-crm.com")!;
const originalRole = salesUser.role;
try {
  const ok = await fetch(`${baseUrl}/api/file-center/categories`, {
    headers: { cookie: `gj_session=${encodeURIComponent(sales.token)}` },
  });
  assert.equal(ok.status, 200, `sales 读文件中心应 200，实际 ${ok.status}`);
  salesUser.role = "finance";
  const denied = await fetch(`${baseUrl}/api/file-center/categories`, {
    headers: { cookie: `gj_session=${encodeURIComponent(sales.token)}` },
  });
  assert.equal(denied.status, 403, `无 training.read 应被 IAM 闸拦下，实际 ${denied.status}`);
  const deniedJson = await denied.json() as Record<string, unknown>;
  assert.equal(deniedJson.permissionCode, "training.read");
} finally {
  salesUser.role = originalRole;
}

// #8c 真实 fileId 经 HTTP 建关联（admin 有 document.manage），测完删
const admin = await login("admin@service-crm.com");
assert.equal(admin.status, 200);
const writeHeaders = {
  "content-type": "application/json",
  cookie: `gj_session=${encodeURIComponent(admin.token)}; gj_csrf=${encodeURIComponent(admin.csrf)}`,
  "x-csrf-token": admin.csrf,
};
const created = await fetch(`${baseUrl}/api/file-center/files/${realFileId}/links`, {
  method: "POST",
  headers: writeHeaders,
  body: JSON.stringify({ linkType: "customer", linkId: "c_test_audit2_http" }),
});
assert.equal(created.status, 201, `真实 fileId HTTP 建关联应 201，实际 ${created.status}`);
const createdJson = await created.json() as { link: { id: string; fileId: string } };
assert.equal(createdJson.link.fileId, realFileId);
const removed = await fetch(`${baseUrl}/api/file-center/files/${realFileId}/links/${createdJson.link.id}`, {
  method: "DELETE",
  headers: writeHeaders,
});
assert.equal(removed.status, 200, "测完清理 HTTP 关联");

// #6 仓储层 SQL 口径（无 MySQL 时以源码断言锁住 team_id 过滤，防回归）
const fileStorageSource = readFileSync(new URL("./file-storage.ts", import.meta.url), "utf8");
assert.ok(
  fileStorageSource.includes("WHERE owner_id = ? AND team_id = ?"),
  "transferOwner 必须按 team_id 过滤"
);
assert.ok(
  !fileStorageSource.includes("UPDATE files SET owner_id = ?, team_id = ?"),
  "transferOwner 不得再改写 team_id 把文件搬到别的租户"
);
assert.ok(
  fileStorageSource.includes("WHERE status='active' AND team_id = ? AND id > ?"),
  "sampleForVerify 必须按 team_id 过滤"
);
const filesRouteSource = readFileSync(new URL("./routes/files.ts", import.meta.url), "utf8");
assert.ok(filesRouteSource.includes("target.teamId !== req.user!.teamId"), "转移路由必须校验接收人同团队");
assert.ok(filesRouteSource.includes("teamId: req.user!.teamId"), "巡检路由必须传本团队 teamId");

// #5 入口兜底已注册（import server.js 即注册），且 void 调用点带 catch
assert.ok(process.listenerCount("unhandledRejection") >= 1, "入口应注册 unhandledRejection 兜底");
const aiAgentSource = readFileSync(new URL("./ai-agent.ts", import.meta.url), "utf8");
assert.ok(aiAgentSource.includes("void this.synchronize().catch("), "ai-agent 定时 synchronize 应带 catch");
const inboundSource = readFileSync(new URL("./inbound-mail-watcher.ts", import.meta.url), "utf8");
assert.ok(inboundSource.includes("void this.synchronize().catch("), "inbound-mail-watcher synchronize 应带 catch");

server.close();
console.log("audit2-auth-files-test: all assertions passed");

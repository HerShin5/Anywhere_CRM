/**
 * 权限全面收紧专项测试（2026-12-11）：
 * 1) 每角色矩阵断言（sales/manager/finance/admin 并集关系与禁区）；
 * 2) 权限天花板：DB 快照/自定义角色/临时授权超出矩阵不生效、范围不能放大；
 * 3) 中央接口闸映射表 403/放行（含公开接口豁免）；
 * 4) 前端 router.tsx 每路由显式 allowedRoles 且与角色口径一致。
 * 只用测试数据，不连数据库。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasIamPermission, hasIamScope } from "./auth.js";
import { authorize, resolveDataScope } from "./authorization.js";
import {
  IAM_PERMISSION_CATALOG,
  clampPermissionsToRoleCeiling,
  isWithinRoleCeiling,
  legacyPermissionScope,
  rolePermissionCodes,
  type LegacyRole
} from "./iam/iam-foundation.js";
import { evaluateRoleGate, isRoleGatePublicPath } from "./role-gate.js";
import type { SessionUser } from "./types.js";

const ROLES: LegacyRole[] = ["sales", "manager", "finance", "admin"];
const codes = Object.fromEntries(ROLES.map((role) => [role, new Set(rolePermissionCodes(role))])) as Record<LegacyRole, Set<string>>;

// ---- 1) 矩阵关系 ----
for (const code of codes.sales) assert.ok(codes.manager.has(code), `manager 应包含 sales 的 ${code}`);
for (const code of [...codes.sales, ...codes.manager, ...codes.finance]) {
  assert.ok(codes.admin.has(code), `admin 应为三者并集，缺 ${code}`);
}
for (const code of codes.admin) {
  assert.ok(codes.sales.has(code) || codes.manager.has(code) || codes.finance.has(code), `admin 不应有并集外权限 ${code}`);
}
// 禁区：获客/集成/Agent 管理/审批流程/组织/角色/权限/审计/系统/数据库仅 super_admin
const SUPER_ONLY = [
  "prospect.read", "prospect.execute",
  "integration.read", "integration.connect", "integration.execute",
  "integration.approval.act", "integration.manage",
  "agent.manage", "approval.workflow.manage",
  "org.read", "org.manage", "role.read", "role.manage", "permission.assign",
  "audit.read", "system.settings.manage", "database.maintain"
];
for (const role of ROLES) {
  for (const code of SUPER_ONLY) assert.ok(!codes[role].has(code), `${role} 不应有 ${code}`);
}
// sales 本职与边界
for (const code of ["lead.read", "customer.read", "deal.read", "communication.send", "agent.use", "document.manage", "approval.read"]) {
  assert.ok(codes.sales.has(code), `sales 应有 ${code}`);
}
for (const code of ["member.manage", "member.read", "document.approve", "approval.task.act", "report.export", "training.manage", "product.manage"]) {
  assert.ok(!codes.sales.has(code), `sales 不应有 ${code}`);
  assert.ok(codes.manager.has(code), `manager 应有 ${code}`);
}
// finance 只管钱 + 三方审批（2026-12-25 收紧：只看订单/单据/报表+记回款+投票）
for (const code of ["order.read", "document.read", "document.approve", "report.read", "approval.read", "approval.task.act", "message.read", "message.send", "customer.read"]) {
  assert.ok(codes.finance.has(code), `finance 应有 ${code}`);
}
for (const code of ["lead.read", "deal.read", "customer.create", "customer.update", "customer.export", "order.manage", "document.manage", "report.export", "shipment.manage", "communication.send", "daily_report.create", "training.read", "agent.use", "member.read"]) {
  assert.ok(!codes.finance.has(code), `finance 不应有 ${code}`);
}
// 范围：sales 本人、manager 团队、finance/admin 全公司
assert.equal(legacyPermissionScope("sales", "customer.read"), "self");
assert.equal(legacyPermissionScope("manager", "customer.read"), "org_subtree");
assert.equal(legacyPermissionScope("finance", "customer.read"), "tenant");
assert.equal(legacyPermissionScope("admin", "customer.read"), "tenant");
assert.equal(legacyPermissionScope("finance", "approval.task.act"), "self");
assert.equal(legacyPermissionScope("sales", "customer.pool.claim"), "public_pool");
// lead.assign：销售指派自己名下（self），主管指派团队（org_subtree）
assert.equal(legacyPermissionScope("sales", "lead.assign"), "self");
assert.equal(legacyPermissionScope("manager", "lead.assign"), "org_subtree");
// 矩阵内权限都必须在目录里
const catalog = new Set(IAM_PERMISSION_CATALOG.map((item) => item.code));
for (const role of ROLES) for (const code of codes[role]) assert.ok(catalog.has(code), `${role} 矩阵含目录外权限 ${code}`);

// ---- 2) 天花板 ----
function actor(role: SessionUser["role"], iamPermissions?: SessionUser["iamPermissions"]): SessionUser {
  return {
    id: `u_${role}`, name: role, email: `${role}@example.test`, role,
    teamId: "team_a", avatar: "T", authVersion: 1,
    ...(iamPermissions ? { iamSource: "iam" as const, iamPermissions } : {})
  };
}
// 自定义角色给 sales 塞主管/集成权限：不生效
const inflatedSales = actor("sales", {
  "customer.read": ["tenant"], "member.manage": ["tenant"],
  "integration.manage": ["tenant"], "prospect.execute": ["tenant"]
});
assert.equal(hasIamPermission(inflatedSales, "member.manage"), false);
assert.equal(hasIamPermission(inflatedSales, "integration.manage"), false);
assert.equal(hasIamPermission(inflatedSales, "prospect.execute"), false);
assert.equal(hasIamPermission(inflatedSales, "commission.manage"), false, "提成权限已删除，任何角色都不应再有");
assert.equal(hasIamPermission(inflatedSales, "customer.read"), true);
// 范围放大不生效：sales customer.read 只有 self
assert.equal(hasIamScope(inflatedSales, "customer.read", ["tenant"]), false);
assert.equal(hasIamScope(inflatedSales, "customer.read", ["self"]), true);
// admin 塞系统类权限：不生效；并集内生效
const inflatedAdmin = actor("admin", { "system.settings.manage": ["tenant"], "role.manage": ["tenant"], "customer.read": ["tenant"] });
assert.equal(hasIamPermission(inflatedAdmin, "system.settings.manage"), false);
assert.equal(hasIamPermission(inflatedAdmin, "role.manage"), false);
assert.equal(hasIamPermission(inflatedAdmin, "customer.read"), true);
// super_admin 不受天花板
assert.equal(hasIamPermission(actor("super_admin", {}), "system.settings.manage"), true);
assert.equal(isWithinRoleCeiling("sales", "prospect.read"), false);
// 快照裁剪
assert.deepEqual(
  clampPermissionsToRoleCeiling("sales", { "customer.read": ["tenant", "self"], "prospect.read": ["tenant"] }),
  { "customer.read": ["self"] }
);
// authorization.ts 同天花板：集成资源对非 super 全拒，owner super 可用
assert.throws(() => authorize({ actor: actor("manager"), resource: "integration.connection", action: "read" }), /没有执行/u);
assert.throws(() => authorize({ actor: inflatedSales, resource: "integration.tool", action: "manage" }), /没有执行/u);
assert.deepEqual(
  authorize({ actor: actor("super_admin"), resource: "integration.connection", action: "read" }).scope,
  { type: "team", teamId: "team_a" }
);
assert.throws(() => resolveDataScope(actor("sales"), { type: "team", teamId: "team_a" }, "customer.read"), /不能扩大/u);

// ---- 2b) 2026-12-11 待定项落实 ----
for (const code of ["customer.export", "customer.delete", "deal.delete"]) {
  assert.ok(!codes.sales.has(code), `sales 不应有 ${code}`);
  assert.ok(codes.manager.has(code), `manager 应有 ${code}`);
  assert.ok(codes.admin.has(code), `admin 应有 ${code}`);
  assert.ok(!codes.finance.has(code), `finance 不应有 ${code}`);
}
assert.ok(codes.sales.has("lead.delete"), "sales 线索软删除保留（进垃圾箱）");
for (const [role, set] of Object.entries(codes)) assert.ok(!set.has("commission.read") && !set.has("commission.manage"), `${role} 不应再有提成权限（功能已删除）`);

// ---- 3) 中央接口闸 ----
const gate = (method: string, pathName: string, role: string) => evaluateRoleGate(method, pathName, role).allowed;
// 搜客/集成/AI 智能体/系统类仅 super
for (const pathName of [
  "/api/lead-finder/search", "/api/prospect-list", "/api/prospect-runs", "/api/auto-search/configs",
  "/api/lead-ads/settings", "/api/integrations/connections", "/api/ai-integration/config",
  "/api/independent-sites", "/api/scrapling/status", "/api/agent-reach/status",
  "/api/system/database-maintenance/status", "/api/admin/updates/check", "/api/platform/v1/overview",
  "/api/access-control/overview", "/api/v1/members", "/api/v1/organization-units", "/api/v1/roles",
  "/api/tools/logs", "/api/exchange/endpoints", "/api/teams"
]) {
  for (const role of ["sales", "manager", "finance", "admin"]) {
    assert.equal(gate("GET", pathName, role), false, `${role} 不应直达 ${pathName}`);
  }
  assert.equal(gate("GET", pathName, "super_admin"), true, `super_admin 应可达 ${pathName}`);
}
// 财务边界：线索/商机全禁，客户只读，订单/单据/报表可达
assert.equal(gate("GET", "/api/leads", "finance"), false);
assert.equal(gate("GET", "/api/deals", "finance"), false);
assert.equal(gate("GET", "/api/customers", "finance"), true);
assert.equal(gate("POST", "/api/customers", "finance"), false);
assert.equal(gate("PATCH", "/api/customers/123", "finance"), false);
assert.equal(gate("GET", "/api/orders", "finance"), true);
assert.equal(gate("POST", "/api/orders", "finance"), false, "财务不能新建订单");
assert.equal(gate("PATCH", "/api/orders/123", "finance"), false, "财务不能编辑订单");
assert.equal(gate("POST", "/api/orders/123/status", "finance"), false, "财务不能确认订单");
assert.equal(gate("POST", "/api/orders/123/payments", "finance"), true, "财务能记回款");
assert.equal(gate("GET", "/api/orders/export", "finance"), false, "财务不能导出订单");
assert.equal(gate("POST", "/api/import-export/customers/export", "finance"), false, "财务不能导出客户");
assert.equal(gate("POST", "/api/import-export/customers/import", "finance"), false, "财务不能导入客户");
assert.equal(gate("GET", "/api/import-export/jobs", "finance"), false, "财务不进导入导出");
assert.equal(gate("GET", "/api/reports/executive/export", "finance"), false, "财务不能导出报表");
assert.equal(gate("GET", "/api/reports/executive/export", "manager"), true, "主管能导出报表");
assert.equal(gate("POST", "/api/trade-documents", "finance"), false, "财务不能新建单据");
assert.equal(gate("PATCH", "/api/trade-documents/123", "finance"), false, "财务不能编辑单据");
assert.equal(gate("POST", "/api/trade-documents/123/submit-approval", "finance"), false, "财务不能送审");
assert.equal(gate("POST", "/api/trade-documents/123/approve", "finance"), true, "财务能投审批票");
assert.equal(gate("POST", "/api/trade-documents/123/reject", "finance"), true, "财务能驳回");
assert.equal(gate("POST", "/api/trade-documents/123/approve", "sales"), false, "销售不能投三方票");
assert.equal(gate("POST", "/api/trade-documents/123/export-xlsx", "finance"), false, "财务不能导出单据");
assert.equal(gate("POST", "/api/trade-document-imports/analyze", "finance"), false, "财务不能导入识别单据");
assert.equal(gate("POST", "/api/tools/shipments", "finance"), false, "财务不能建发货单");
assert.equal(gate("POST", "/api/tools/shipments/sync-all", "finance"), false, "财务不能同步物流");
assert.equal(gate("GET", "/api/tools/shipments", "finance"), true, "财务发货只读");
assert.equal(gate("POST", "/api/files", "finance"), false, "财务不能上传文件");
assert.equal(gate("DELETE", "/api/files/123", "finance"), false, "财务不能删文件");
assert.equal(gate("GET", "/api/files", "finance"), true, "财务文件只读下载");
assert.equal(evaluateRoleGate("GET", "/api/commission/calculations", "finance").rule, undefined, "提成接口已删除，不应再有角色闸规则");
assert.equal(gate("GET", "/api/trade-documents", "finance"), true);
assert.equal(gate("GET", "/api/reports/executive", "finance"), true);
assert.equal(gate("GET", "/api/dashboard/summary", "finance"), true);
assert.equal(gate("GET", "/api/files", "finance"), true);
assert.equal(gate("GET", "/api/v1/approval-tasks", "finance"), true);
assert.equal(gate("GET", "/api/mail-center/messages", "finance"), false);
assert.equal(gate("GET", "/api/accounts", "finance"), false);
// 销售线
assert.equal(gate("GET", "/api/leads", "sales"), true);
assert.equal(gate("POST", "/api/customers", "sales"), true);
assert.equal(gate("GET", "/api/accounts", "sales"), false);
assert.equal(gate("GET", "/api/accounts", "manager"), true);
assert.equal(gate("GET", "/api/ai-steward/conversation", "sales"), true);
assert.equal(gate("POST", "/api/ai-integration/kb/ask", "sales"), true);
assert.equal(gate("POST", "/api/agent/plan", "sales"), true);
// admin = 三者并集，但系统类仍禁
assert.equal(gate("GET", "/api/leads", "admin"), true);
assert.equal(gate("GET", "/api/accounts", "admin"), true);
assert.equal(gate("PUT", "/api/system-settings", "admin"), false);
assert.equal(gate("GET", "/api/system-settings", "admin"), true);
assert.equal(gate("POST", "/api/v1/approval-workflows", "admin"), false);
assert.equal(gate("GET", "/api/v1/approval-workflows", "admin"), true);
assert.equal(gate("POST", "/api/v1/approval-workflows/resolve", "finance"), true);
// 排行榜销售团队可见、财务不进；竞争对手/案例销售只读、写仅超管
for (const role of ["sales", "manager", "admin", "super_admin"]) {
  assert.equal(gate("GET", "/api/dashboard/leaderboard", role), true, `${role} 应看排行榜`);
  assert.equal(gate("GET", "/api/competitors", role), true, `${role} 应只读竞争对手`);
  assert.equal(gate("GET", "/api/case-studies", role), true, `${role} 应只读案例`);
}
assert.equal(gate("GET", "/api/dashboard/leaderboard", "finance"), false);
assert.equal(gate("GET", "/api/competitors", "finance"), false);
for (const role of ["sales", "manager", "admin", "finance"]) {
  assert.equal(gate("POST", "/api/competitors", role), false, `${role} 不应写竞争对手`);
  assert.equal(gate("PATCH", "/api/case-studies/x/publish", role), false, `${role} 不应发布案例`);
}
assert.equal(gate("POST", "/api/competitors", "super_admin"), true);
// 公开/机器通道豁免（无角色也放行给各自的签名校验）
for (const pathName of [
  "/api/health", "/api/auth/login", "/api/public/sites/x/inquiry", "/api/share/abc",
  "/api/website-leads", "/api/lead-ads/webhook", "/api/exchange/in/key123",
  "/api/feishu/webhook", "/api/telegram/webhook", "/api/whatsapp/webhook/twilio",
  "/api/wecom/commands/cb1", "/api/email/track/open/tok",
  "/api/integrations/webhooks/google/conn1", "/api/integrations/oauth/callback/google",
  "/api/integrations/runner-agent/heartbeat", "/api/mcp", "/api/mcp/tools"
]) {
  assert.equal(isRoleGatePublicPath(pathName), true, `${pathName} 应豁免`);
  assert.equal(evaluateRoleGate("POST", pathName, undefined).allowed, true, `${pathName} 无会话不应被角色闸拦`);
}
assert.equal(isRoleGatePublicPath("/api/mcp/keys"), false);
assert.equal(gate("POST", "/api/mcp/keys", "sales"), false);
assert.equal(gate("GET", "/api/mcp/keys", "sales"), true);
// 段边界：前缀不误伤相似路径
assert.equal(evaluateRoleGate("GET", "/api/leads-x", "finance").rule, undefined);

// ---- 4) 前端路由表一致性 ----
const here = path.dirname(fileURLToPath(import.meta.url));
const routerSource = readFileSync(path.join(here, "../../frontend/src/app/router.tsx"), "utf8");
assert.ok(!routerSource.includes("adminOnly"), "router 不应再有 adminOnly 缺省口径");
const routeEntries = [...routerSource.matchAll(/\{ name: "([^"]+)", path: "[^"]+", label: "[^"]+", icon: "[^"]+", allowedRoles: \[([^\]]*)\]/gu)]
  .map((match) => ({ name: match[1], roles: [...match[2].matchAll(/"([^"]+)"/gu)].map((item) => item[1]) }));
assert.equal(routeEntries.length, 59, `前端路由应 59 条全显式（55 页+4 隐藏页，提成路由已删，含自动流获客），实际 ${routeEntries.length}`);
const byName = new Map(routeEntries.map((entry) => [entry.name, entry.roles]));
assert.ok(!byName.has("commission"), "提成路由应已删除");
for (const name of ["platform-ops", "maintenance-center", "ui-access", "logs", "db-maintenance", "member-auth", "org", "lead-finder", "integration-center", "ai-agent", "roles", "permission-audit", "approval-workflows", "ai-config", "exchange"]) {
  assert.deepEqual(byName.get(name), ["super_admin"], `${name} 应仅 super_admin`);
}
for (const name of ["dashboard", "todo", "approvals", "files", "settings", "profile", "module-config", "orders", "documents", "reports"]) {
  assert.ok(byName.get(name)?.includes("finance"), `${name} 财务应可见`);
}
for (const name of ["leads", "deals", "pool", "mail", "ai", "daily-reports", "reminders"]) {
  assert.ok(!byName.get(name)?.includes("finance"), `${name} 财务不应可见`);
  assert.ok(byName.get(name)?.includes("sales"), `${name} 销售应可见`);
}
assert.deepEqual(byName.get("members"), ["super_admin", "admin", "manager"]);
for (const name of ["leaderboard", "competitors", "cases"]) {
  assert.deepEqual(byName.get(name), ["super_admin", "admin", "manager", "sales"], `${name} 应销售团队可见、财务不进`);
}

// 验收缺陷 B（2026-12-30）：预设角色超上限保存必须被拦，不报假成功。
{
  const { assertProtectedRoleCeiling } = await import("./iam/iam-management-service.js");
  assert.throws(
    () => assertProtectedRoleCeiling("legacy_sales", [{ permissionCode: "training.manage", scopeMode: "org_subtree" }], []),
    /管理资料与训练.*超出了“业务员”的预设上限.*没有保存/u,
  );
  assert.throws(
    () => assertProtectedRoleCeiling("legacy_sales", [{ permissionCode: "customer.read", scopeMode: "tenant" }], []),
    /预设上限/u,
  );
  // 存量超限项保留/缩小不拦，免得无关保存被历史数据卡死。
  assertProtectedRoleCeiling("legacy_sales", [{ permissionCode: "training.manage", scopeMode: "org_subtree" }], [{ permissionCode: "training.manage", scopeMode: "org_subtree" }]);
  assertProtectedRoleCeiling("legacy_manager", [{ permissionCode: "training.manage", scopeMode: "org_subtree" }], []);
  assertProtectedRoleCeiling("custom_role_x", [{ permissionCode: "training.manage", scopeMode: "tenant" }], []);
}

console.log(JSON.stringify({
  ok: true,
  roleMatrix: Object.fromEntries(ROLES.map((role) => [role, codes[role].size])),
  ceiling: true,
  roleGate: true,
  frontendRoutes: routeEntries.length
}, null, 2));

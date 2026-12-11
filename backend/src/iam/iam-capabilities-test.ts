import assert from "node:assert/strict";
import { buildLegacyCapabilitySnapshot } from "./iam-capabilities.js";
import type { SessionUser } from "../types.js";

const actor = (role: SessionUser["role"]): SessionUser => ({
  id: `user_${role}`,
  name: role,
  email: `${role}@example.test`,
  role,
  teamId: role === "super_admin" ? "all" : "tenant_a",
  avatar: "T",
  authVersion: 1
});

const sales = buildLegacyCapabilitySnapshot(actor("sales"));
assert.ok(sales.permissions["customer.read"]?.includes("self"));
assert.equal(sales.permissions["customer.export"], undefined); // 销售导出收掉
assert.ok(sales.permissions["customer.pool.claim"]?.includes("public_pool"));
assert.equal(sales.permissions["prospect.read"], undefined);
assert.equal(sales.permissions["integration.read"], undefined);

const manager = buildLegacyCapabilitySnapshot(actor("manager"));
assert.ok(manager.permissions["customer.export"]?.includes("org_subtree"));
assert.equal(manager.permissions["role.manage"], undefined);

const admin = buildLegacyCapabilitySnapshot(actor("admin"));
assert.equal(admin.permissions["role.manage"], undefined);
assert.ok(admin.permissions["customer.read"]?.includes("tenant"));
assert.equal(admin.permissions["commission.manage"], undefined, "提成权限已删除");
assert.equal(admin.permissions["prospect.read"], undefined);
assert.equal(admin.permissions["integration.read"], undefined);

const finance = buildLegacyCapabilitySnapshot(actor("finance"));
assert.ok(finance.permissions["approval.task.act"]?.includes("self"));
assert.ok(finance.permissions["document.approve"]?.includes("tenant"));
assert.equal(finance.permissions["lead.read"], undefined);

const platform = buildLegacyCapabilitySnapshot(actor("super_admin"));
assert.equal(platform.source, "platform");
assert.equal(platform.permissions["audit.read"], undefined);
assert.ok(platform.permissions["platform.audit.read"]?.includes("tenant"));

console.log(JSON.stringify({ ok: true, capabilitySnapshot: true, roleNamesIgnoredByUi: true }, null, 2));

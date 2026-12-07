// 为 Service CRM 创建测试账号/客户/线索（测试数据）。
// 在 backend 容器内运行：node /tmp/seed-test-data.mjs
// 用容器自身的 DATABASE_URL 连库（entrypoint 已配好），密码只留在进程内存里，绝不打印。
// 密码用后端同款 scrypt 格式：scrypt$<salt>$<derived>，salt 16 字节、derived 64 字节。
import mysql from "mysql2/promise";
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb);
const id = (prefix) => `${prefix}_${randomBytes(16).toString("hex")}`;
async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

const TEST_PASSWORD = "Test1234!Abc"; // 测试密码，12 位，含大小写/数字/特殊字符

const users = [
  { username: "test-manager", name: "测试主管", roleCode: "manager", team: "销售", email: "manager@test.local" },
  { username: "test-admin", name: "测试管理员", roleCode: "admin", team: "管理层", email: "admin@test.local" },
];
// 注意：users 表没有 username 列，登录用 name 或 email；这里把 username 记在 name 字段外，
// 实际登录用邮箱。CRM 的用户名是 users.name（显示名），登录可用邮箱或用户名（name）。
// 为让“test-manager”能当登录名用，我们把 name 设为 test-manager 还是显示名？
// 按 member.create 的做法：name 是姓名，email 是登录邮箱。登录支持邮箱或用户名（name）。
// 这里 name 用“测试主管”这类中文名，登录时用邮箱 manager@test.local。

const customers = [
  { company: "Outback 4x4 Accessories", country: "澳大利亚", contact: "Jack Morrison", whatsapp: "+61412345678", email: "sales@outback4x4.com.au" },
  { company: "Rocky Mountain Off-Road", country: "美国", contact: "Mike Carter", whatsapp: "+13035550142", email: "mike@rockymtn-offroad.com" },
  { company: "Desert Falcon Auto Accessories", country: "阿联酋", contact: "Ahmed Al Mansouri", whatsapp: "+971501234567", email: "ahmed@desertfalcon.ae" },
  { company: "Alpen Offroad GmbH", country: "德国", contact: "Stefan Weber", whatsapp: "+491512345678", email: "stefan@alpen-offroad.de" },
];

const leads = [
  { company: "Safari Offroad Ltd", country: "肯尼亚", source: "Scrapling 抓取", intent: "高" },
  { company: "Andes 4x4 Parts", country: "智利", source: "手动录入", intent: "中" },
  { company: "Nordic Overland AB", country: "瑞典", source: "Scrapling 抓取", intent: "低" },
  { company: "Cape Trail Outfitters", country: "南非", source: "手动录入", intent: "高" },
];

const dbPassword = readFileSync("/run/secrets/mysql_password", "utf8").trim();
const conn = await mysql.createConnection({
  host: process.env.DB_HOST || "mysql",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "goodjob_crm_app",
  password: dbPassword,
  database: process.env.DB_NAME || "goodjob_crm_prod",
  multipleStatements: false,
});
try {
  // 租户：取第一个 tenant（种子 tenant 为 all）
  const [tenants] = await conn.query("SELECT id FROM tenants LIMIT 1");
  const tenantId = tenants[0]?.id || "all";
  // 超管（作为 granted_by / owner）
  const [admins] = await conn.query("SELECT id FROM users WHERE role = 'super_admin' LIMIT 1");
  const adminId = admins[0]?.id || null;
  // 角色 id
  const [roles] = await conn.query("SELECT id, code FROM roles WHERE code IN ('manager','admin') AND status = 'active'");
  const roleByCode = Object.fromEntries(roles.map((r) => [r.code, r.id]));
  // 根组织单元
  const [orgs] = await conn.query("SELECT id FROM organization_units WHERE tenant_id = ? AND unit_type = 'company' LIMIT 1", [tenantId]);
  const rootOrgId = orgs[0]?.id || null;
  // 现有客户/线索的 stage、status、health 样本（照抄合法值）
  const [custSample] = await conn.query("SELECT stage, health FROM customers LIMIT 1");
  const custStage = custSample[0]?.stage || "跟进中";
  const custHealth = custSample[0]?.health ?? null;
  const [leadSample] = await conn.query("SELECT stage, status FROM leads LIMIT 1");
  const leadStage = leadSample[0]?.stage || "新线索";
  const leadStatus = leadSample[0]?.status || "active";

  const createdUsers = [];
  for (const u of users) {
    const [existing] = await conn.query("SELECT id FROM users WHERE email = ? LIMIT 1", [u.email]);
    if (existing.length) { createdUsers.push({ email: u.email, note: "已存在，跳过" }); continue; }
    const userId = id("user");
    const membershipId = id("mem");
    const passwordHash = await hashPassword(TEST_PASSWORD);
    await conn.beginTransaction();
    try {
      await conn.query(
        "INSERT INTO users (id, name, username, email, password_hash, role, team_id, avatar, status, auth_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1)",
        [userId, u.name, u.username, u.email, passwordHash, u.roleCode, tenantId, u.name.slice(0, 2).toUpperCase()]
      );
      await conn.query(
        "INSERT INTO tenant_memberships (id, tenant_id, user_id, status, primary_org_unit_id, membership_auth_version, joined_at, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, 1, NOW(3), NOW(3), NOW(3))",
        [membershipId, tenantId, userId, rootOrgId]
      );
      if (rootOrgId) {
        await conn.query(
          "INSERT INTO organization_memberships (id, tenant_id, membership_id, org_unit_id, relation_type, created_by, created_at) VALUES (?, ?, ?, ?, 'primary', ?, NOW(3))",
          [id("om"), tenantId, membershipId, rootOrgId, adminId]
        );
      }
      const roleId = roleByCode[u.roleCode];
      if (roleId) {
        await conn.query(
          "INSERT INTO member_role_assignments (id, tenant_id, membership_id, role_id, status, reason, granted_by, created_at) VALUES (?, ?, ?, ?, 'active', ?, ?, NOW(3))",
          [id("mra"), tenantId, membershipId, roleId, "测试账号", adminId]
        );
      }
      await conn.commit();
      createdUsers.push({ email: u.email, name: u.name, role: u.roleCode });
    } catch (e) {
      await conn.rollback();
      createdUsers.push({ email: u.email, note: "失败：" + (e.message || e) });
    }
  }

  const createdCustomers = [];
  for (const c of customers) {
    const [existing] = await conn.query("SELECT id FROM customers WHERE company = ? LIMIT 1", [c.company]);
    if (existing.length) { createdCustomers.push({ company: c.company, note: "已存在，跳过" }); continue; }
    const cid = id("customer");
    await conn.query(
      "INSERT INTO customers (id, company, country, contact, whatsapp, owner_id, team_id, stage, amount, health, next_reminder, wecom_bound, billing_name, billing_address, document_contact, default_port_discharge, default_incoterm, default_payment_term) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [cid, c.company, c.country, c.contact, c.whatsapp, adminId, tenantId, custStage, 0, custHealth, null, 0, "", "", "", "", "", ""]
    );
    createdCustomers.push({ company: c.company, country: c.country });
  }

  const createdLeads = [];
  for (const l of leads) {
    const [existing] = await conn.query("SELECT id FROM leads WHERE company = ? LIMIT 1", [l.company]);
    if (existing.length) { createdLeads.push({ company: l.company, note: "已存在，跳过" }); continue; }
    const lid = id("lead");
    await conn.query(
      "INSERT INTO leads (id, company, contact, country, email, phone, wechat, source, source_type, source_channel, source_campaign, external_id, source_url, intent, stage, status, owner_id, team_id, estimated_amount, next_follow_at, last_activity_at, remark, converted_customer_id, converted_deal_id, deleted_at, deleted_reason, deleted_by, purge_at, status_before_delete, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(3))",
      [lid, l.company, "", l.country, "", "", "", l.source, "", "scrapling", "", null, "", l.intent, leadStage, leadStatus, adminId, tenantId, 0, null, null, "", null, null, null, null, null, null, null]
    );
    createdLeads.push({ company: l.company, country: l.country, intent: l.intent });
  }

  console.log(JSON.stringify({ tenantId, createdUsers, createdCustomers, createdLeads }, null, 2));
} finally {
  await conn.end();
}

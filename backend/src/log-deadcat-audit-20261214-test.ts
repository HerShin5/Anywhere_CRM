/**
 * 系统日志死分类 + 审批流程/Skill 审计专项测试（2026-12-14）。
 * 覆盖：
 * 1) 每个业务分类都有真实写入方的动作样本（死分类守卫；system 是兜底类除外）；
 * 2) 串类回归：外联批次放行、线索转化带商机、导入任务、新建租户、AI 背调、
 *    含 API 的对接文案不被 PI 误判成单据；
 * 3) 审批流程新建/编辑/停用触发/启用触发/发布/校验失败/发布失败进日志，
 *    含变更前后、敏感标记、定位审批设置页、响应 auditLogged；
 * 4) Skill 新建/编辑/发布上架/领取下载链接/下架停用/重新启用/删除进日志，
 *    下载链接与提取码不进日志；
 * 5) 发货单新建/删除进日志（救活「发货物流」死分类）；
 * 6) 审计落库失败返回 false 不抛错、不假成功。
 * 只用内存虚拟数据，不连真实数据库、不打外网。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { appendAuditLog, auditOpLogged, BUSINESS_CATEGORY_LABEL, enrichLog, type BusinessCategory } from "./audit-log.js";
import type { LogEntry } from "./types.js";

const mk = (action: string, message: string, meta: Record<string, unknown> = {}): LogEntry => ({
  id: "log_test", level: "info", category: "system", action, message,
  actorId: "u1", actorName: "测试", meta, createdAt: new Date().toISOString(),
  ownerId: "u1", teamId: "europe"
} as LogEntry);

/* ---- 1) 死分类守卫：每个分类至少一个真实动作样本能落进去 ---- */
{
  const samples: Array<[BusinessCategory, string, string]> = [
    ["auth", "login", "张三 登录成功"],
    ["permission", "member_create", "管理员 新增了成员 李四（sales，待审核）"],
    ["customer", "新建客户", "新建客户「甲公司」"],
    ["deal", "商机阶段变更", "商机「照明订单」inquiry → quoted"],
    ["document", "单据审批投票", "单据 PI-20261214-001 财务票批准"],
    ["approval", "发布审批流程", "发布审批流程「报价审批」"],
    ["shipment", "新建发货单", "新建发货单「SHP-001」（草稿）"],
    ["backup", "backup_create", "管理员 创建了数据库备份任务"],
    ["integration", "新建对接方", "新建对接方「飞书」（outbound）"],
    ["file", "上传文件", "上传文件「合同.pdf」（1024 字节）"],
    ["export", "导出客户", "导出客户清单 10 条（含联系方式）"],
    ["prospect", "启动搜客", "启动搜客项目「德国照明」（标准搜客）"],
    ["skill", "发布 Skill（上架）", "发布 Skill（上架）「开发信技能」：草稿 → 已发布（上架）"]
    // system 是兜底分类（未匹配动作的去处），不要求专属写入方。
  ];
  for (const [expected, action, message] of samples) {
    const enriched = enrichLog(mk(action, message));
    assert.equal(enriched.businessCategory, expected,
      `分类 ${BUSINESS_CATEGORY_LABEL[expected]} 应有数据入口：${action} 实际落到 ${enriched.businessCategory}`);
    assert.equal(enriched.businessCategoryLabel, BUSINESS_CATEGORY_LABEL[expected]);
  }
  // 前端筛选与后端分类表必须同集：后端每个分类都有中文标签。
  assert.equal(Object.keys(BUSINESS_CATEGORY_LABEL).length, 14, "业务分类应为 14 类（含新增智能体技能与兜底系统其他）");
}

/* ---- 2) 串类回归 ---- */
{
  assert.equal(enrichLog(mk("prospect_outreach_batch_approved", "发信批次已冻结放行：12 封（哈希 abc…）")).businessCategory,
    "prospect", "外联批次放行不应落进系统其他");
  assert.equal(enrichLog(mk("prospect_outreach_batch_approved", "发信批次已冻结放行：12 封")).sensitive, true, "冻结放行应标敏感");
  assert.equal(enrichLog(mk("线索转化", "线索「甲公司」转化为客户「甲公司」并创建商机「首单」")).businessCategory,
    "customer", "线索转化带商机仍归客户与线索");
  assert.equal(enrichLog(mk("创建导入任务", "导入任务「客户表」（100 行）")).businessCategory, "customer", "导入任务与客户导入同去处");
  assert.equal(enrichLog(mk("搜客导入待清洗结果", "手动导入搜客待清洗结果：处理 5 条")).businessCategory, "prospect", "搜客导入仍归搜客");
  assert.equal(enrichLog(mk("新建租户", "新建租户「乙公司」（yi）")).businessCategory, "permission", "新建租户归权限与成员");
  assert.equal(enrichLog(mk("ai_background_research", "甲公司 联网背调完成：3 条同主体证据（四路角度）")).businessCategory,
    "customer", "AI 背调归客户与线索");
  assert.equal(enrichLog(mk("新建对接方", "新建对接方「n8n API」（outbound）")).businessCategory,
    "integration", "含 API 的文案不应被 PI 子串误判成单据");
  assert.equal(enrichLog(mk("单据发送登记", "单据 CI-20261214-002 登记发送（email）")).businessCategory, "document");
  assert.equal(enrichLog(mk("工具审批通过", "批准一个集成工具上线")).businessCategory, "approval", "工具审批归审批流程");
  assert.equal(enrichLog(mk("导出订单", "导出订单 5 条")).businessCategory, "export", "导出优先于订单");
}

/* ---- 敏感标记 + 对象定位 + 变更前后 ---- */
{
  for (const [action, message] of [
    ["发布审批流程", "发布审批流程「报价审批」"],
    ["停用审批流程触发", "停用审批流程触发「报价审批」：新申请不再按此流程触发"],
    ["审批流程校验失败", "审批流程「报价审批」校验失败（1 处问题）"],
    ["下架 Skill（停用）", "下架 Skill（停用）「开发信技能」"],
    ["删除发货单", "删除发货单「SHP-001」（已发货）"]
  ] as const) {
    assert.equal(enrichLog(mk(action, message)).sensitive, true, `${action} 应标敏感`);
  }
  // 存量审批流程日志（无 objectHref）也要定位到审批设置页，不是审批待办页。
  assert.equal(enrichLog(mk("发布审批流程", "发布审批流程「报价审批」")).object.href, "#/approval-workflows");
  assert.equal(enrichLog(mk("发布 Skill（上架）", "发布 Skill（上架）「开发信技能」")).object.href, "#/agent-skills");
  const withChanges = enrichLog(mk("编辑 Skill", "编辑 Skill「开发信技能」", {
    objectLabel: "开发信技能", objectHref: "#/agent-skills",
    before: { 版本: "1.0.0", 状态: "草稿" }, after: { 版本: "1.1.0", 状态: "草稿" }
  }));
  assert.deepEqual(withChanges.changes, [{ field: "版本", before: "1.0.0", after: "1.1.0" }], "变更前后应只列变化字段");
}

/* ---- 6) 审计落库失败：返回 false、不抛错、不假成功 ---- */
{
  const failingStore = {
    logs: [] as LogEntry[],
    persistLogs: async () => { throw new Error("模拟落库失败"); }
  };
  const ok = await appendAuditLog(failingStore, {
    category: "system", action: "测试动作", message: "测试", actorId: "u1", actorName: "测试", teamId: "europe"
  });
  assert.equal(ok, false, "落库失败必须返回 false，不能假成功");
  const ok2 = await auditOpLogged(failingStore, { id: "u1", name: "测试", teamId: "europe" }, "测试动作", "测试");
  assert.equal(ok2, false, "auditOpLogged 落库失败必须返回 false");
}

/* ---- HTTP：审批流程 / Skill / 发货单真实动作进日志 ---- */
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start log-deadcat test server");
const baseUrl = `http://127.0.0.1:${address.port}`;
const suffix = `${Date.now()}`;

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
  await response.json().catch(() => ({}));
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("gj_session=".length)) : "";
  assert.ok(response.ok && token, `login failed ${email}`);
  return token;
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const store = getStore();
const findLog = (action: string, needle = "") =>
  store.logs.find((l) => l.action === action && (!needle || l.message.includes(needle)));

try {
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({ ...adminSeed, id: "u_super_deadcat", name: "Super Deadcat", email: "super-deadcat@service-crm.com", role: "super_admin" as never, teamId: "europe" });
  const superToken = await login("super-deadcat@service-crm.com");
  const salesToken = await login("shirley@service-crm.com");

  /* ---- 审批流程：新建 → 停用触发 → 启用触发 → 发布 ---- */
  const wfName = `死分类审计审批-${suffix}`;
  const created = await request("/api/v1/approval-workflows", {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({ code: `deadcat_${suffix}`, name: wfName, businessType: "quote", nodes: [{ name: "经理审批" }] })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.auditLogged, true, "新建审批流程响应应明说审计已落库");
  const workflowId = created.json.workflow.id as string;
  const createLog = findLog("新建审批流程", wfName);
  assert.ok(createLog, "新建审批流程应进系统日志");
  assert.equal(enrichLog(createLog).businessCategory, "approval");
  assert.equal(enrichLog(createLog).object.href, "#/approval-workflows", "审批流程日志应定位审批设置页");
  assert.equal(createLog.actorName, "Super Deadcat", "日志应含操作人");

  const disabled = await request(`/api/v1/approval-workflows/${workflowId}`, {
    method: "PUT", headers: auth(superToken),
    body: JSON.stringify({
      code: `deadcat_${suffix}`, name: wfName, businessType: "quote",
      triggerConfig: { enabled: false }, nodes: [{ name: "经理审批" }]
    })
  });
  assert.equal(disabled.response.status, 200, JSON.stringify(disabled.json));
  assert.equal(disabled.json.auditLogged, true);
  const disableLog = findLog("停用审批流程触发", wfName);
  assert.ok(disableLog, "编辑停用触发应单列停用审计");
  assert.equal(enrichLog(disableLog).sensitive, true, "停用审批流程应标敏感");
  assert.ok(enrichLog(disableLog).changes.some((c) => c.field === "触发" && c.after.includes("停用")),
    "停用日志应含触发变更前后");

  const enabled = await request(`/api/v1/approval-workflows/${workflowId}`, {
    method: "PUT", headers: auth(superToken),
    body: JSON.stringify({
      code: `deadcat_${suffix}`, name: wfName, businessType: "quote",
      triggerConfig: { enabled: true }, nodes: [{ name: "经理审批" }]
    })
  });
  assert.equal(enabled.response.status, 200, JSON.stringify(enabled.json));
  assert.ok(findLog("启用审批流程触发", wfName), "重新启用触发应进日志");

  const published = await request(`/api/v1/approval-workflows/${workflowId}/publish`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(published.response.status, 200, JSON.stringify(published.json));
  assert.equal(published.json.auditLogged, true);
  const publishLog = findLog("发布审批流程", wfName);
  assert.ok(publishLog, "发布审批流程应进日志");
  assert.equal(enrichLog(publishLog).sensitive, true, "发布审批流程应标敏感");
  assert.ok(enrichLog(publishLog).changes.length > 0, "发布日志应含状态变更前后");

  /* ---- 审批流程：校验失败 + 发布失败留痕，校验通过不刷屏 ---- */
  const badName = `死分类坏流程-${suffix}`;
  const bad = await request("/api/v1/approval-workflows", {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({ code: `deadcat_bad_${suffix}`, name: badName, businessType: "custom", nodes: [{ type: "cc", name: "只抄送" }] })
  });
  assert.equal(bad.response.status, 201, JSON.stringify(bad.json));
  const badId = bad.json.workflow.id as string;
  const validated = await request(`/api/v1/approval-workflows/${badId}/validate`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(validated.response.status, 200, JSON.stringify(validated.json));
  assert.equal(validated.json.valid, false, "只有抄送节点的流程应校验失败");
  assert.equal(validated.json.auditLogged, true);
  const validateLog = findLog("审批流程校验失败", badName);
  assert.ok(validateLog, "校验失败应进日志");
  assert.equal(enrichLog(validateLog).sensitive, true);
  assert.equal(enrichLog(validateLog).businessCategory, "approval");

  const publishFail = await request(`/api/v1/approval-workflows/${badId}/publish`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(publishFail.response.status, 409, `坏流程发布应 409，实际 ${publishFail.response.status}`);
  assert.ok(findLog("审批流程发布校验失败", badName), "发布失败应进日志且原始错误不被吞");

  const validateOkBefore = store.logs.filter((l) => l.action === "审批流程校验失败").length;
  const validatedOk = await request(`/api/v1/approval-workflows/${workflowId}/validate`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(validatedOk.response.status, 200, JSON.stringify(validatedOk.json));
  assert.equal(store.logs.filter((l) => l.action === "审批流程校验失败").length, validateOkBefore,
    "校验通过是只读检查，不应新增失败日志");

  /* ---- Skill：新建 → 编辑 → 发布 → 领取 → 下架 → 启用 → 删除 ---- */
  const skillName = `死分类审计技能-${suffix}`;
  const secretCode = `SECRET-${suffix}`;
  const skillCreated = await request("/api/agent/skill-resources", {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({
      name: skillName, category: "业务效率", version: "1.0.0", summary: "审计测试技能",
      downloadUrl: "https://example.com/skill.zip", extractionCode: secretCode
    })
  });
  assert.equal(skillCreated.response.status, 201, JSON.stringify(skillCreated.json));
  assert.equal(skillCreated.json.auditLogged, true);
  const skillId = skillCreated.json.resource.id as string;
  const skillCreateLog = findLog("新建 Skill", skillName);
  assert.ok(skillCreateLog, "新建 Skill 应进日志");
  assert.equal(enrichLog(skillCreateLog).businessCategory, "skill");
  assert.equal(enrichLog(skillCreateLog).object.href, "#/agent-skills", "Skill 日志应定位智能体技能页");

  const skillEdited = await request(`/api/agent/skill-resources/${skillId}`, {
    method: "PATCH", headers: auth(superToken),
    body: JSON.stringify({ version: "1.1.0", extractionCode: `${secretCode}-NEW` })
  });
  assert.equal(skillEdited.response.status, 200, JSON.stringify(skillEdited.json));
  const skillEditLog = findLog("编辑 Skill", skillName);
  assert.ok(skillEditLog, "编辑 Skill 应进日志");
  assert.ok(enrichLog(skillEditLog).changes.some((c) => c.field === "版本" && c.before === "1.0.0" && c.after === "1.1.0"),
    "编辑 Skill 日志应含版本变更前后");

  const skillPublished = await request(`/api/agent/skill-resources/${skillId}/status`, {
    method: "PATCH", headers: auth(superToken), body: JSON.stringify({ status: "published" })
  });
  assert.equal(skillPublished.response.status, 200, JSON.stringify(skillPublished.json));
  const skillPublishLog = findLog("发布 Skill（上架）", skillName);
  assert.ok(skillPublishLog, "发布上架 Skill 应进日志");
  assert.equal(enrichLog(skillPublishLog).sensitive, true, "发布 Skill 应标敏感");

  const skillAccess = await request(`/api/agent/skill-resources/${skillId}/access`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(skillAccess.response.status, 200, JSON.stringify(skillAccess.json));
  assert.ok(findLog("领取 Skill 下载链接", skillName), "领取 Skill 下载链接应进日志");

  const skillArchived = await request(`/api/agent/skill-resources/${skillId}/status`, {
    method: "PATCH", headers: auth(superToken), body: JSON.stringify({ status: "archived" })
  });
  assert.equal(skillArchived.response.status, 200, JSON.stringify(skillArchived.json));
  const skillArchiveLog = findLog("下架 Skill（停用）", skillName);
  assert.ok(skillArchiveLog, "下架停用 Skill 应进日志");
  assert.equal(enrichLog(skillArchiveLog).sensitive, true, "下架 Skill 应标敏感");

  const skillRepublished = await request(`/api/agent/skill-resources/${skillId}/status`, {
    method: "PATCH", headers: auth(superToken), body: JSON.stringify({ status: "published" })
  });
  assert.equal(skillRepublished.response.status, 200, JSON.stringify(skillRepublished.json));
  assert.ok(findLog("启用 Skill（重新上架）", skillName), "重新启用 Skill 应进日志");

  const skillDeleted = await request(`/api/agent/skill-resources/${skillId}`, {
    method: "DELETE", headers: auth(superToken)
  });
  assert.equal(skillDeleted.response.status, 200, JSON.stringify(skillDeleted.json));
  assert.ok(findLog("删除 Skill", skillName), "删除 Skill 应进日志");

  // 铁律：下载链接与提取码绝不进任何日志。
  for (const log of store.logs) {
    const blob = `${log.message} ${JSON.stringify(log.meta || {})}`;
    assert.ok(!blob.includes(secretCode), `日志不得含提取码：${log.action}`);
    assert.ok(!blob.includes("example.com/skill.zip"), `日志不得含下载链接：${log.action}`);
  }

  /* ---- 发货单：新建/删除救活发货物流分类 ---- */
  const shipmentNo = `SHP-DEADCAT-${suffix}`;
  const shipmentCreated = await request("/api/tools/shipments", {
    method: "POST", headers: auth(salesToken),
    body: JSON.stringify({ shipmentNo, customerName: "审计测试客户", status: "draft" })
  });
  assert.equal(shipmentCreated.response.status, 200, JSON.stringify(shipmentCreated.json));
  const shipmentId = shipmentCreated.json.shipment.id as string;
  const shipmentLog = findLog("新建发货单", shipmentNo);
  assert.ok(shipmentLog, "新建发货单应进日志（发货物流分类不再是死分类）");
  assert.equal(enrichLog(shipmentLog).businessCategory, "shipment");
  assert.equal(enrichLog(shipmentLog).object.href, "#/shipments");

  const shipmentDeleted = await request(`/api/tools/shipments/${shipmentId}`, {
    method: "DELETE", headers: auth(salesToken)
  });
  assert.equal(shipmentDeleted.response.status, 200, JSON.stringify(shipmentDeleted.json));
  const shipmentDeleteLog = findLog("删除发货单", shipmentNo);
  assert.ok(shipmentDeleteLog, "删除发货单应进日志");
  assert.equal(enrichLog(shipmentDeleteLog).sensitive, true, "删除发货单应标敏感");

  /* ---- 日志接口：按新分类可查 ---- */
  for (const [category, action] of [["skill", "发布 Skill（上架）"], ["shipment", "新建发货单"], ["approval", "停用审批流程触发"]] as const) {
    const res = await request(`/api/tools/logs?businessCategory=${category}&limit=200`, { headers: auth(superToken) });
    assert.equal(res.response.status, 200, JSON.stringify(res.json));
    const actions = (res.json.logs as Array<Record<string, any>>).map((l) => l.action);
    assert.ok(actions.includes(action), `日志接口按 ${category} 分类应查到 ${action}`);
  }

  console.log(JSON.stringify({
    ok: true,
    deadCategoriesGuarded: true, misroutedFixed: true,
    approvalWorkflowAudit: true, skillAudit: true, shipmentAudit: true,
    auditFailureNotFakeSuccess: true, secretsNotLogged: true
  }, null, 2));
} finally {
  server.close();
}

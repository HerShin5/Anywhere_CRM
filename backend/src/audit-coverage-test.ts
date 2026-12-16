/**
 * 系统日志覆盖专项测试（2026-12-14）。
 * 覆盖：文件 / 导出 / 公池 / 审批 / 搜客五类动作成功后进系统日志，
 * 业务分类与敏感标记正确，失败动作不记，日志接口可按分类查。
 * 只用内存测试数据，不连真实数据库、不打外网。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { enrichLog } from "./audit-log.js";
import type { LogEntry } from "./types.js";

/* ---- 单元：新动作的业务分类 / 敏感标记 ---- */
{
  const mk = (action: string, message: string): LogEntry => ({
    id: "log_test", level: "info", category: "system", action, message,
    actorId: "u1", actorName: "测试", meta: {}, createdAt: new Date().toISOString(),
    ownerId: "u1", teamId: "europe"
  } as LogEntry);
  assert.equal(enrichLog(mk("上传文件", "上传文件「合同.pdf」")).businessCategory, "file");
  assert.equal(enrichLog(mk("创建文件分享", "创建文件「合同.pdf」分享链接")).sensitive, true, "分享应标敏感");
  assert.equal(enrichLog(mk("导出客户", "导出客户清单 10 条")).businessCategory, "export", "导出优先于客户分类");
  assert.equal(enrichLog(mk("导出客户", "导出客户清单 10 条")).sensitive, true, "导出应标敏感");
  assert.equal(enrichLog(mk("客户释放到公池", "客户「甲公司」释放到公池：无暇跟进")).businessCategory, "customer");
  assert.equal(enrichLog(mk("领取公池客户", "从公池领取客户「甲公司」")).sensitive, true, "公池流转应标敏感");
  assert.equal(enrichLog(mk("审批任务通过", "审批「报价申请」通过")).businessCategory, "approval");
  assert.equal(enrichLog(mk("单据审批投票", "单据 PI-1 财务票批准")).businessCategory, "document", "单据审批仍归单据");
  assert.equal(enrichLog(mk("启动搜客", "启动搜客项目「德国照明」")).businessCategory, "prospect");
  assert.equal(enrichLog(mk("保存搜客数据源配置", "更新搜客数据源「Apollo」配置")).sensitive, true, "数据源配置应标敏感");
  assert.equal(enrichLog(mk("外联批次审批通过", "批准外联发信批次")).businessCategory, "prospect");
}

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start audit-coverage test server");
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
const logActions = () => store.logs.map((l) => l.action);
const countAction = (action: string) => logActions().filter((a) => a === action).length;

try {
  const superToken = await login("super@service-crm.com");
  // 搜客只给 super_admin，但平台超管 teamId=all 建不了获客项目；
  // 造一个本团队超管（同 inspection-a 口径）跑搜客动作。
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({ ...adminSeed, id: "u_super_audit", name: "Super Audit", email: "super-audit@service-crm.com", role: "super_admin" as never, teamId: "europe" });
  const teamSuperToken = await login("super-audit@service-crm.com");
  const managerToken = await login("alex@service-crm.com");
  const salesToken = await login("shirley@service-crm.com");

  /* ---- 文件：文件中心分类新建/删除进日志 ---- */
  const cat = await request("/api/file-center/categories", {
    method: "POST", headers: auth(managerToken),
    body: JSON.stringify({ name: `审计测试分类-${suffix}`, category: "contract" })
  });
  assert.equal(cat.response.status, 201, JSON.stringify(cat.json));
  assert.ok(logActions().includes("新建文件分类"), "新建文件分类应进系统日志");
  const catDelete = await request(`/api/file-center/categories/${cat.json.category.id}`, {
    method: "DELETE", headers: auth(managerToken)
  });
  assert.equal(catDelete.response.status, 200, JSON.stringify(catDelete.json));
  assert.ok(logActions().includes("删除文件分类"), "删除文件分类应进系统日志");

  /* ---- 导出：客户/订单/报表/题库；失败不记 ---- */
  const exportBefore = countAction("导出客户");
  const salesExport = await request("/api/import-export/customers/export", {
    method: "POST", headers: auth(salesToken)
  });
  assert.equal(salesExport.response.status, 403, "销售导出客户应 403");
  assert.equal(countAction("导出客户"), exportBefore, "失败的导出不应记日志");
  const customerExport = await request("/api/import-export/customers/export", {
    method: "POST", headers: auth(managerToken)
  });
  assert.equal(customerExport.response.status, 200, JSON.stringify(customerExport.json));
  assert.equal(countAction("导出客户"), exportBefore + 1, "客户导出成功应记一条");

  for (const [path, action] of [
    ["/api/orders/export", "导出订单"],
    ["/api/reports/executive/export", "导出经营报表"],
    ["/api/exam-questions/export", "导出题库"]
  ] as const) {
    const before = countAction(action);
    const res = await fetch(`${baseUrl}${path}`, { headers: auth(managerToken) });
    await res.arrayBuffer();
    assert.equal(res.status, 200, `${path} 应 200，实际 ${res.status}`);
    assert.equal(countAction(action), before + 1, `${action} 应记一条`);
  }

  /* ---- 公池：释放 + 领取 ---- */
  const created = await request("/api/customers", {
    method: "POST", headers: auth(salesToken),
    body: JSON.stringify({ company: `Audit Pool Co ${suffix}`, country: "德国", contact: "Buyer" })
  });
  assert.ok(created.response.ok, JSON.stringify(created.json));
  const customerId = created.json.customer.id as string;
  const released = await request(`/api/customers/${customerId}/release`, {
    method: "POST", headers: auth(salesToken),
    body: JSON.stringify({ reason: "审计测试释放" })
  });
  assert.equal(released.response.status, 200, JSON.stringify(released.json));
  assert.ok(logActions().includes("客户释放到公池"), "释放到公池应进系统日志");
  const claimed = await request(`/api/customers/${customerId}/claim`, {
    method: "POST", headers: auth(managerToken), body: JSON.stringify({})
  });
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.json));
  assert.ok(logActions().includes("领取公池客户"), "领取公池客户应进系统日志");

  /* ---- 审批：通用审批流建/发布/提交/通过 ---- */
  const workflow = await request("/api/v1/approval-workflows", {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({
      code: `audit_quote_${suffix}`, name: `审计报价审批-${suffix}`, businessType: "quote",
      nodes: [{ name: "经理审批" }]
    })
  });
  assert.equal(workflow.response.status, 201, JSON.stringify(workflow.json));
  assert.ok(logActions().includes("新建审批流程"), "新建审批流程应进系统日志");
  const workflowId = workflow.json.workflow.id as string;
  const published = await request(`/api/v1/approval-workflows/${workflowId}/publish`, {
    method: "POST", headers: auth(superToken), body: JSON.stringify({})
  });
  assert.equal(published.response.status, 200, JSON.stringify(published.json));
  assert.ok(logActions().includes("发布审批流程"), "发布审批流程应进系统日志");
  const instance = await request("/api/v1/approval-instances", {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({
      workflowId, title: `审计审批申请-${suffix}`,
      idempotencyKey: `audit-instance-${suffix}`
    })
  });
  assert.equal(instance.response.status, 201, JSON.stringify(instance.json));
  assert.ok(logActions().includes("提交审批申请"), "提交审批申请应进系统日志");
  const taskId = instance.json.tasks[0].id as string;
  const decided = await request(`/api/v1/approval-tasks/${taskId}/approve`, {
    method: "POST", headers: auth(superToken),
    body: JSON.stringify({ comment: "同意", idempotencyKey: `audit-approve-${suffix}` })
  });
  assert.equal(decided.response.status, 200, JSON.stringify(decided.json));
  assert.ok(logActions().includes("审批任务通过"), "审批通过应进系统日志");

  /* ---- 搜客：获客项目 + 自动搜客配置 ---- */
  const campaign = await request("/api/prospect-campaigns", {
    method: "POST", headers: auth(teamSuperToken),
    body: JSON.stringify({ name: `审计搜客项目-${suffix}` })
  });
  assert.equal(campaign.response.status, 201, JSON.stringify(campaign.json));
  assert.ok(logActions().includes("新建搜客项目"), "新建搜客项目应进系统日志");

  const autoConfig = await request("/api/auto-search/configs", {
    method: "POST", headers: auth(teamSuperToken),
    body: JSON.stringify({
      name: `审计自动搜客-${suffix}`, industry: "lighting", regions: ["Germany"],
      keywords: ["LED"], sources: ["ai_web_search"]
    })
  });
  assert.equal(autoConfig.response.status, 201, JSON.stringify(autoConfig.json));
  assert.ok(logActions().includes("新建自动搜客配置"), "新建自动搜客配置应进系统日志");
  const autoDelete = await request(`/api/auto-search/configs/${autoConfig.json.config.id}`, {
    method: "DELETE", headers: auth(teamSuperToken)
  });
  assert.equal(autoDelete.response.status, 200, JSON.stringify(autoDelete.json));
  assert.ok(logActions().includes("删除自动搜客配置"), "删除自动搜客配置应进系统日志");

  /* ---- 日志接口：按新分类可查、敏感标记在 ---- */
  const exportLogs = await request("/api/tools/logs?businessCategory=export&limit=200", {
    headers: auth(teamSuperToken)
  });
  assert.equal(exportLogs.response.status, 200, JSON.stringify(exportLogs.json));
  const exportActions = (exportLogs.json.logs as Array<Record<string, any>>).map((l) => l.action);
  assert.ok(exportActions.includes("导出客户"), "日志接口按导出分类应查到客户导出");
  const exportRow = (exportLogs.json.logs as Array<Record<string, any>>).find((l) => l.action === "导出客户");
  assert.equal(exportRow?.sensitive, true, "导出日志应标敏感");
  assert.equal(exportRow?.businessCategoryLabel, "数据导出");

  const prospectLogs = await request("/api/tools/logs?businessCategory=prospect&limit=200", {
    headers: auth(teamSuperToken)
  });
  const prospectActions = (prospectLogs.json.logs as Array<Record<string, any>>).map((l) => l.action);
  assert.ok(prospectActions.includes("新建搜客项目"), "日志接口按搜客分类应查到搜客项目");

  console.log(JSON.stringify({
    ok: true,
    file: true, export: true, publicPool: true, approval: true, prospect: true,
    failedExportNotLogged: true, logQueryByCategory: true
  }, null, 2));
} finally {
  server.close();
}

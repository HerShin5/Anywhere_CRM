/**
 * 大修第2件 C批接口验证（提成/单据/文件/系统/平台/零散深水）。
 * 只用内存演示数据 + 本测试新建的测试记录；文件存储/平台服务无 MySQL 时
 * 应明确 503；在线更新与数据库导入只验证权限/状态拒绝，绝不真触发。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

type Json = Record<string, unknown>;
async function request(path: string, token = "", options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(token ? { cookie: `gj_session=${encodeURIComponent(token)}` } : {}),
      ...(options.headers || {}),
    },
  });
  const json = await response.json().catch(() => ({})) as Json;
  return { status: response.status, json, headers: response.headers };
}

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "goodjob123" }),
  });
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("gj_session=".length)) : "";
  assert.ok(response.ok && token, `login failed ${email}`);
  const csrfCookie = response.headers.getSetCookie().find((v) => v.startsWith("gj_csrf=")) ?? "";
  const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split(";")[0].slice("gj_csrf=".length)) : "";
  return { token, csrf };
}

try {
  const { token, csrf } = await login("admin@service-crm.com");
  // 三方审批需要财务/主管/老板三个账号：补一个测试财务账号（密码哈希抄 admin 种子）。
  if (!getStore().users.some((item) => item.id === "u_finance_deepc")) {
    const adminUser = getStore().users.find((item) => item.id === "u_admin")!;
    getStore().users.push({ id: "u_finance_deepc", name: "Finance DeepC", email: "finance-deepc@service-crm.com", password: adminUser.password, role: "finance", teamId: "europe", avatar: "FD", status: "active", authVersion: 1 });
  }
  const writeAs = async (email: string, path: string, body: unknown = {}) => {
    const session = await login(email);
    return request(path, session.token, {
      method: "POST", body: JSON.stringify(body),
      headers: { cookie: `gj_session=${encodeURIComponent(session.token)}; gj_csrf=${encodeURIComponent(session.csrf)}`, "x-csrf-token": session.csrf },
    });
  };
  const write = (path: string, method: string, body: unknown = {}) =>
    request(path, token, {
      method, body: JSON.stringify(body),
      headers: { cookie: `gj_session=${encodeURIComponent(token)}; gj_csrf=${encodeURIComponent(csrf)}`, "x-csrf-token": csrf },
    });
  const month = new Date().toISOString().slice(0, 7);

  /* ---- 1. 提成：产品/规则/销售记录/确认/审计/计算锁定解锁/导出 ---- */
  const productRes = await write("/api/commission/products", "POST", {
    name: "C批测试产品", currency: "CNY", defaultPrice: 100, costPrice: 60, status: "active",
  });
  assert.equal(productRes.status, 200, JSON.stringify(productRes.json));
  const productId = String((productRes.json.product as Json).id);
  const ruleRes = await write(`/api/commission/products/${productId}/rules`, "POST", {
    ruleType: "rate", rate: 0.05, effectiveFrom: month, enabled: true,
  });
  assert.equal(ruleRes.status, 200, JSON.stringify(ruleRes.json));

  const products = await request("/api/commission/products", token);
  const owners = products.json.owners as Json[];
  assert.ok(owners.length > 0, "应有可选业务员");
  const ownerId = String(owners[0].id);

  const recordRes = await write("/api/commission/sales-records", "POST", {
    ownerId, month, customerName: "C批测试客户", productId, productName: "C批测试产品",
    quantity: 10, unitPrice: 100, currency: "CNY", exchangeRate: 1,
    exchangeRateSource: "finance", basisType: "receipt", basisDate: `${month}-15`, status: "draft",
  });
  assert.equal(recordRes.status, 200, JSON.stringify(recordRes.json));
  const recordId = String((recordRes.json.record as Json).id);

  const patchRes = await write(`/api/commission/sales-records/${recordId}`, "PATCH", {
    unitPrice: 110, editNote: "C批测试修正单价",
  });
  assert.equal(patchRes.status, 200, JSON.stringify(patchRes.json));
  const audits = await request(`/api/commission/sales-records/${recordId}/audits`, token);
  assert.ok((audits.json.audits as Json[]).length >= 1, "编辑应留审计");

  const confirmRes = await write(`/api/commission/sales-records/${recordId}/confirm`, "POST");
  assert.equal(confirmRes.status, 200, JSON.stringify(confirmRes.json));
  assert.equal((confirmRes.json.record as Json).status, "confirmed");

  const recalc = await write("/api/commission/calculations/recalculate", "POST", { month });
  assert.equal(recalc.status, 200, JSON.stringify(recalc.json));
  const calcs = await request(`/api/commission/calculations?month=${month}`, token);
  const calc = (calcs.json.calculations as Json[]).find((c) => c.ownerId === ownerId);
  assert.ok(calc, "应生成该业务员计算单");
  const calcId = String(calc.id);
  // 三方审批：admin 不能顶票，财务+主管+老板集齐才 reviewed。
  assert.equal((await write(`/api/commission/calculations/${calcId}/review`, "POST")).status, 403);
  assert.equal((await writeAs("finance-deepc@service-crm.com", `/api/commission/calculations/${calcId}/review`)).status, 200);
  assert.equal((await writeAs("alex@service-crm.com", `/api/commission/calculations/${calcId}/review`)).status, 200);
  const bossVote = await writeAs("super@service-crm.com", `/api/commission/calculations/${calcId}/review`);
  assert.equal((bossVote.json.calculation as Json).status, "reviewed");
  assert.equal((await write(`/api/commission/calculations/${calcId}/lock`, "POST")).status, 200);
  const unlockNoReason = await write(`/api/commission/calculations/${calcId}/unlock`, "POST", {});
  assert.ok(unlockNoReason.status >= 400, "解锁无原因应被拒绝");
  const unlock = await write(`/api/commission/calculations/${calcId}/unlock`, "POST", { reason: "C批测试解锁验证" });
  assert.equal(unlock.status, 200, JSON.stringify(unlock.json));

  const exportJson = await write("/api/commission/export", "POST", { month, scopeType: "all", fileType: "xlsx", download: false });
  assert.equal(exportJson.status, 200);
  assert.ok(Array.isArray(exportJson.json.rows));
  const exportFile = await fetch(`${baseUrl}/api/commission/export`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `gj_session=${encodeURIComponent(token)}; gj_csrf=${encodeURIComponent(csrf)}`,
      "x-csrf-token": csrf,
    },
    body: JSON.stringify({ month, scopeType: "all", fileType: "xlsx", download: true }),
  });
  assert.equal(exportFile.status, 200);
  assert.match(exportFile.headers.get("content-type") || "", /spreadsheetml/);
  assert.ok((await exportFile.arrayBuffer()).byteLength > 1000, "导出应是真 xlsx");

  /* ---- 2. 单据：建单/审批/发送/转换/修订/导出/素材/默认/导入 ---- */
  const defaults = await request("/api/document-defaults", token);
  assert.equal(defaults.status, 200);
  const putDefaults = await write("/api/document-defaults", "PUT", {
    seller: "C批测试卖方公司", currency: "USD", incoterm: "DAP",
    paymentTerm: "T/T 100% in advance", shippingMethod: "Sea freight", language: "EN", templateStyle: "rose",
  });
  assert.equal(putDefaults.status, 200, JSON.stringify(putDefaults.json));

  const docRes = await write("/api/trade-documents", "POST", {
    type: "PI", title: "C批测试形式发票", number: `PI-C-${Date.now()}`,
    issueDate: `${month}-15`, buyer: "C批测试买方", currency: "USD",
    items: [{ product: "C批测试产品", quantity: 10, unitPrice: 100 }],
  });
  assert.ok([200, 201].includes(docRes.status), JSON.stringify(docRes.json));
  const docId = String((docRes.json.document as Json).id);

  assert.equal((await write(`/api/trade-documents/${docId}/submit-approval`, "POST", { note: "C批测试提交" })).status, 200);
  const rejectNoNote = await write(`/api/trade-documents/${docId}/reject`, "POST", {});
  assert.ok(rejectNoNote.status >= 400, "驳回无原因应被拒绝");
  // 三方审批：提交人是 admin（制单+提交），财务+主管+老板三票集齐才 approved。
  assert.equal((await writeAs("finance-deepc@service-crm.com", `/api/trade-documents/${docId}/approve`, { note: "财务票" })).status, 200);
  assert.equal((await writeAs("alex@service-crm.com", `/api/trade-documents/${docId}/approve`, { note: "主管票" })).status, 200);
  const docBossVote = await writeAs("super@service-crm.com", `/api/trade-documents/${docId}/approve`, { note: "C批测试通过" });
  assert.equal(docBossVote.status, 200, JSON.stringify(docBossVote.json));
  assert.equal((docBossVote.json.document as Json).status, "approved");
  const send = await write(`/api/trade-documents/${docId}/send`, "POST", {
    channel: "manual", recipient: "C批测试买方", message: "测试登记",
  });
  assert.equal(send.status, 200, JSON.stringify(send.json));
  const exportPdf = await write(`/api/trade-documents/${docId}/export`, "POST");
  assert.equal(exportPdf.status, 200, JSON.stringify(exportPdf.json));

  const templates = await request("/api/trade-document-templates", token);
  assert.equal(templates.status, 200);
  const templateList = templates.json.templates as Json[];
  assert.ok(templateList.length > 0, "应有 Excel 模板");
  let xlsxOk = false;
  for (const t of templateList) {
    const res = await fetch(`${baseUrl}/api/trade-documents/${docId}/export-xlsx`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `gj_session=${encodeURIComponent(token)}; gj_csrf=${encodeURIComponent(csrf)}`,
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({ templateId: t.id }),
    });
    if (res.status === 200) {
      assert.match(res.headers.get("content-type") || "", /spreadsheetml/);
      xlsxOk = true;
      break;
    }
  }
  assert.ok(xlsxOk, "至少一个 Excel 模板应能导出 PI");

  const convert = await write(`/api/trade-documents/${docId}/convert`, "POST", { targetType: "CI" });
  assert.equal(convert.status, 200, JSON.stringify(convert.json));
  assert.equal((convert.json.document as Json).type, "CI");
  const revision = await write(`/api/trade-documents/${docId}/revision`, "POST");
  assert.equal(revision.status, 200, JSON.stringify(revision.json));

  // 素材：1x1 PNG 上传 → 建印章 → 删除
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const upload = await write("/api/document-assets/upload", "POST", {
    image: `data:image/png;base64,${pngBase64}`, mime: "image/png", kind: "stamp",
  });
  assert.equal(upload.status, 200, JSON.stringify(upload.json));
  const stamp = await write("/api/document-assets/stamps", "POST", {
    name: "C批测试印章", imageUrl: upload.json.imageUrl, isDefault: false, enabled: true,
  });
  assert.equal(stamp.status, 200, JSON.stringify(stamp.json));
  const stampId = String((stamp.json.asset as Json).id);
  const assets = await request("/api/document-assets", token);
  assert.ok((assets.json.stamps as Json[]).some((a) => a.id === stampId));
  assert.equal((await write(`/api/document-assets/stamps/${stampId}`, "DELETE")).status, 200);

  // 导入：OCR 非法图片明确 400；导入列表可读；历史/报价可读
  const badOcr = await write("/api/trade-document-imports/analyze-ocr", "POST", {
    image: "data:image/png;base64,AAAA", mime: "image/png", fileName: "bad.png",
  });
  assert.ok(badOcr.status >= 400, "非法 OCR 图片应明确拒绝");
  assert.equal((await request("/api/trade-document-imports", token)).status, 200);
  assert.equal((await request("/api/trade-documents/history", token)).status, 200);
  assert.equal((await request("/api/quote-history", token)).status, 200);

  /* ---- 3. 文件：无 MySQL 时明确 503，不假装可用 ---- */
  const files = await request("/api/files?status=active&page=1&pageSize=5", token);
  assert.ok([200, 503].includes(files.status), `files 应 200 或明确 503，实际 ${files.status}`);
  if (files.status === 503) {
    const uploadSession = await write("/api/files/uploads", "POST", {
      fileName: "c-test.txt", size: 10, clientToken: "c-batch-test-token", kind: "other",
    });
    assert.equal(uploadSession.status, 503, "无文件存储时分片会话应明确 503");
  }
  const categories = await request("/api/file-center/categories", token);
  assert.equal(categories.status, 200);
  const cat = await write("/api/file-center/categories", "POST", {
    name: "C批测试分类", category: "other", description: "测完即删",
  });
  assert.equal(cat.status, 201, JSON.stringify(cat.json));
  const catId = String((cat.json.category as Json).id);
  assert.equal((await write(`/api/file-center/categories/${catId}`, "DELETE")).status, 200);

  /* ---- 4. 系统：更新权限/导入状态/客户导入导出/站内信/设置 ---- */
  const updateCheck = await request("/api/admin/updates/check", token);
  assert.ok([200, 403].includes(updateCheck.status), "更新检查应成功或明确无平台发布权限");
  // 绝不真触发 apply；只验证无确认时后端权限门（普通管理员应 403）
  if (updateCheck.status === 403) {
    const apply = await write("/api/admin/updates/apply", "POST");
    assert.equal(apply.status, 403, "无平台发布权限应用更新应 403");
  }
  const importStatus = await request("/api/system/database-import/status", token);
  assert.equal(importStatus.status, 200);
  assert.equal(importStatus.json.store, "memory");
  const importSchema = await request("/api/system/database-import/schema", token);
  assert.ok(importSchema.status >= 400, "内存模式数据库导入 schema 应明确拒绝，绝不真导入");

  const customerImport = await write("/api/import-export/customers/import", "POST", {
    rows: [{ company: "C批测试导入客户", country: "美国", contact: "Tester", email: "tester@example.com" }],
    fileName: "C批测试",
  });
  assert.equal(customerImport.status, 200, JSON.stringify(customerImport.json));
  assert.equal((customerImport.json.result as Json).total, 1);
  const customerExport = await write("/api/import-export/customers/export", "POST");
  assert.equal(customerExport.status, 200);
  assert.ok((customerExport.json.customers as Json[]).some((c) => c.company === "C批测试导入客户"));
  assert.equal((await request("/api/import-export/jobs", token)).status, 200);

  const recipients = await request("/api/internal-messages/recipients", token);
  assert.equal(recipients.status, 200);
  const recipient = (recipients.json.recipients as Json[])[0];
  // 演示数据同团队可能只有管理员一人：有收件人走站内信，没有走系统通知到自己收件箱。
  const sent = recipient
    ? await write("/api/internal-messages", "POST", {
        recipientId: recipient.id, subject: "C批测试站内信", content: "深水 C 批验证（内存演示数据）",
      })
    : await write("/api/internal-messages/system", "POST", {
        subject: "C批测试系统通知", content: "深水 C 批验证（内存演示数据）",
      });
  assert.equal(sent.status, 201, JSON.stringify(sent.json));
  assert.equal((await request("/api/internal-messages", token)).status, 200);
  assert.equal((await request("/api/internal-messages/unread-count", token)).status, 200);
  assert.equal((await write("/api/internal-messages/read-all", "POST")).status, 200);

  const sysSettings = await request("/api/system-settings", token);
  assert.equal(sysSettings.status, 200);
  assert.ok("ocr" in sysSettings.json, "系统设置应含 OCR 配置状态");
  const badOcrConfig = await write("/api/system-settings/ocr", "PUT", {
    provider: "baidu", enabled: true, apiKey: "", secretKey: "",
  });
  assert.ok(badOcrConfig.status >= 400, "百度 OCR 无密钥启用应被拒绝");
  const company = await request("/api/company-profile", token);
  assert.equal(company.status, 200);

  /* ---- 5. 平台：普通管理员不可见数据 ---- */
  const platformOverview = await request("/api/platform/v1/overview", token);
  assert.ok([403, 503].includes(platformOverview.status), `平台概览对普通管理员应拒绝，实际 ${platformOverview.status}`);
  const caps = await request("/api/iam/capabilities", token);
  assert.ok([200, 503].includes(caps.status));
  if (caps.status === 200) {
    assert.notEqual((caps.json.snapshot as Json).source, "platform", "普通管理员不是平台身份");
  }

  /* ---- 6. 零散：名片/网站/关系/归档/智能推荐 ---- */
  const ocrBatch = await write("/api/tools/ocr/batches", "POST", {
    files: [{ name: "c-card.png", size: 100, mime: "image/png" }],
  });
  assert.equal(ocrBatch.status, 201, JSON.stringify(ocrBatch.json));
  const jobId = String((ocrBatch.json.jobs as Json[])[0].id);
  const manual = await write(`/api/tools/ocr/jobs/${jobId}/recognize`, "POST", {
    company: "C批名片测试公司", contact: "Tester", email: "card@example.com", country: "美国",
  });
  assert.equal(manual.status, 200, JSON.stringify(manual.json));
  const syncLead = await write(`/api/tools/ocr/jobs/${jobId}/sync-lead`, "POST");
  assert.equal(syncLead.status, 200, JSON.stringify(syncLead.json));
  assert.equal((await write(`/api/tools/ocr/batches/${ocrBatch.json.batchId}`, "DELETE")).status, 200);

  const website = await write("/api/tools/website-scrape/preview", "POST", {
    urls: ["https://example.com"], useAi: false,
  });
  assert.equal(website.status, 200, JSON.stringify(website.json));
  assert.equal((await request("/api/tools/website-opportunities", token)).status, 200);

  assert.equal((await request("/api/organization-identity-conflicts", token)).status, 200);
  const badRelation = await write("/api/organization-relations", "POST", {
    sourceOrganizationId: "org-a", targetOrganizationId: "org-b", relationType: "affiliate",
  });
  assert.ok(badRelation.status >= 400, "关系登记无证据出处应被拒绝");

  assert.equal((await request("/api/deals/closed?status=all", token)).status, 200);
  const badArchive = await write("/api/deals/not-exist/archive", "POST");
  assert.equal(badArchive.status, 404);
  const badIntel = await write("/api/customer-intelligence/not-exist/reject", "POST", { reason: "测试" });
  assert.ok(badIntel.status >= 400, "不存在的智能推荐应明确拒绝");

  console.log("deep-batch-c-test: all assertions passed");
} finally {
  server.close();
}

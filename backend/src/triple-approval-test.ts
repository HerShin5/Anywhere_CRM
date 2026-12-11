/**
 * 三方审批专项测试（提成计算单 + 外贸单据）。
 * 口径：财务+销售主管+老板三票集齐（三个不同账号）才通过；缺票不通过；
 * 自批拒绝、同人顶票拒绝、admin 顶票拒绝、错角色拒绝；任一票驳回即驳回。
 * 只用内存演示数据 + 本测试新建的测试账号/记录。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { castTripleApprovalVote, tripleApprovalComplete } from "./triple-approval.js";

/* ---- 单元层：同人顶票 / 伪造票据凑不齐 ---- */
{
  const first = castTripleApprovalVote({
    votes: [], voter: { id: "u_x", name: "X", role: "finance" }, submitterIds: ["u_owner"], decision: "approve"
  });
  assert.ok(first.ok);
  const topVote = castTripleApprovalVote({
    votes: first.votes, voter: { id: "u_x", name: "X", role: "manager" }, submitterIds: ["u_owner"], decision: "approve"
  });
  assert.equal(topVote.ok, false, "同一账号换角色顶第二票应拒绝");
  if (!topVote.ok) assert.equal(topVote.status, 409);
  const forged = (["finance", "manager", "super_admin"] as const).map((role) => ({
    role, userId: "u_x", userName: "X", decision: "approve" as const, note: "", votedAt: ""
  }));
  assert.equal(tripleApprovalComplete(forged), false, "同人三票（伪造 JSON）不能算集齐");
  const adminVote = castTripleApprovalVote({
    votes: [], voter: { id: "u_admin", name: "Admin", role: "admin" }, submitterIds: [], decision: "approve"
  });
  assert.equal(adminVote.ok, false, "admin 不能顶替任何一票");
}

const store = getStore();
for (const user of [
  { id: "u_finance_test", name: "Finance Test", email: "finance-test@service-crm.com", role: "finance" as const },
  { id: "u_manager2_test", name: "Manager Two", email: "manager2-test@service-crm.com", role: "manager" as const }
]) {
  if (!store.users.some((item) => item.id === user.id)) {
    store.users.push({ ...user, password: "scrypt$qBkXF_3Dda2viCjmiuV6og$hVsTbSuELh2yNlqtFW8RR2JFHKsT06jz7wcLISPJ-N5WX9WMObIyDqjXeFsXxFWcNFCQwL1dgxfXpEKVhFm1kA", teamId: "europe", avatar: "TT", status: "active", authVersion: 1 });
  }
}

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

type Json = Record<string, any>;
async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "goodjob123" })
  });
  const cookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const raw = cookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return raw ? decodeURIComponent(raw.split(";")[0].slice(name.length + 1)) : "";
  };
  const token = pick("gj_session"); const csrf = pick("gj_csrf");
  assert.ok(response.ok && token, `login failed ${email}`);
  return async (path: string, method = "GET", body: unknown = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        cookie: `gj_session=${encodeURIComponent(token)}; gj_csrf=${encodeURIComponent(csrf)}`,
        "x-csrf-token": csrf
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) })
    });
    return { status: res.status, json: await res.json().catch(() => ({})) as Json };
  };
}

try {
  const admin = await login("admin@service-crm.com");
  const sales = await login("shirley@service-crm.com");
  const manager = await login("alex@service-crm.com");
  const manager2 = await login("manager2-test@service-crm.com");
  const finance = await login("finance-test@service-crm.com");
  const boss = await login("super@service-crm.com");
  const month = "2026-12";

  /* ================= 提成 ================= */
  const product = await admin("/api/commission/products", "POST", { name: "三方审批测试产品", currency: "CNY", defaultPrice: 100, costPrice: 60, status: "active" });
  assert.equal(product.status, 200, JSON.stringify(product.json));
  const productId = product.json.product.id;
  assert.equal((await admin(`/api/commission/products/${productId}/rules`, "POST", { ruleType: "rate", rate: 0.05, effectiveFrom: month, enabled: true })).status, 200);

  async function makeCalculation(ownerId: string, calcMonth: string) {
    const record = await admin("/api/commission/sales-records", "POST", {
      ownerId, month: calcMonth, customerName: "三方审批测试客户", productId, productName: "三方审批测试产品",
      quantity: 10, unitPrice: 100, currency: "CNY", exchangeRate: 1, exchangeRateSource: "finance",
      basisType: "receipt", basisDate: `${calcMonth}-15`, status: "confirmed"
    });
    assert.equal(record.status, 200, JSON.stringify(record.json));
    assert.equal(record.json.record.status, "draft", "新建销售记录不能直达 confirmed（旁路）");
    const recordId = record.json.record.id;
    const patchBypass = await admin(`/api/commission/sales-records/${recordId}`, "PATCH", { status: "confirmed", editNote: "试图绕过确认校验" });
    assert.equal(patchBypass.status, 400, "PATCH 改 status 绕 confirm 应被拒绝");
    assert.equal((await admin(`/api/commission/sales-records/${recordId}/confirm`, "POST")).status, 200);
    assert.equal((await admin("/api/commission/calculations/recalculate", "POST", { month: calcMonth, ownerId })).status, 200);
    const calcs = await admin(`/api/commission/calculations?month=${calcMonth}&ownerId=${ownerId}`);
    const calc = calcs.json.calculations.find((c: Json) => c.ownerId === ownerId);
    assert.ok(calc, "应生成计算单");
    assert.equal(calc.status, "calculated");
    return calc.id as string;
  }

  // 主路径：缺票不通过，集齐三票才 reviewed
  const calcId = await makeCalculation("u_sales_shirley", month);
  assert.equal((await admin(`/api/commission/calculations/${calcId}/review`, "POST")).status, 403, "admin 顶票应拒绝");
  assert.equal((await sales(`/api/commission/calculations/${calcId}/review`, "POST")).status, 403, "sales 错角色应拒绝");
  let vote = await finance(`/api/commission/calculations/${calcId}/review`, "POST", { note: "财务核对无误" });
  assert.equal(vote.status, 200, JSON.stringify(vote.json));
  assert.equal(vote.json.calculation.status, "calculated", "只有财务一票不能通过");
  assert.equal(vote.json.approval.complete, false);
  assert.equal((await finance(`/api/commission/calculations/${calcId}/review`, "POST")).status, 409, "财务票重复投应拒绝");
  vote = await manager(`/api/commission/calculations/${calcId}/review`, "POST");
  assert.equal(vote.json.calculation.status, "calculated", "两票仍不能通过");
  assert.equal((await admin(`/api/commission/calculations/${calcId}/lock`, "POST")).status, 400, "缺老板票不能锁定结算");
  vote = await boss(`/api/commission/calculations/${calcId}/review`, "POST", { note: "同意" });
  assert.equal(vote.status, 200, JSON.stringify(vote.json));
  assert.equal(vote.json.calculation.status, "reviewed", "三票集齐才通过");
  assert.equal(vote.json.approval.complete, true);
  assert.equal(vote.json.calculation.approvalVotes.length, 3);
  assert.equal(new Set(vote.json.calculation.approvalVotes.map((v: Json) => v.userId)).size, 3, "三票须三个不同账号");
  assert.equal((await admin(`/api/commission/calculations/${calcId}/manual-item`, "POST", { itemType: "bonus", manualAmount: 100, remark: "通过后改金额" })).status, 400, "已通过单不能再调整金额绕过三票");
  assert.equal((await admin(`/api/commission/calculations/${calcId}/lock`, "POST")).status, 200, "三票通过后可锁定");

  // 自批：受益人是主管本人，主管不能投自己的单，换另一主管投
  const selfCalcId = await makeCalculation("u_manager_alex", "2026-10");
  assert.equal((await manager(`/api/commission/calculations/${selfCalcId}/review`, "POST")).status, 403, "受益人自批应拒绝");
  assert.equal((await finance(`/api/commission/calculations/${selfCalcId}/review`, "POST")).status, 200);
  assert.equal((await manager2(`/api/commission/calculations/${selfCalcId}/review`, "POST")).status, 200);
  vote = await boss(`/api/commission/calculations/${selfCalcId}/review`, "POST");
  assert.equal(vote.json.calculation.status, "reviewed");

  // 驳回：任一票驳回即 rejected；无原因拒绝；重算清票后可重新集票
  const rejectCalcId = await makeCalculation("u_sales_mia", "2026-11");
  assert.equal((await finance(`/api/commission/calculations/${rejectCalcId}/review`, "POST")).status, 200);
  assert.ok((await manager(`/api/commission/calculations/${rejectCalcId}/reject`, "POST", {})).status >= 400, "驳回无原因应拒绝");
  vote = await manager(`/api/commission/calculations/${rejectCalcId}/reject`, "POST", { note: "金额与回款对不上" });
  assert.equal(vote.json.calculation.status, "rejected", "一票驳回即整体驳回");
  assert.equal((await boss(`/api/commission/calculations/${rejectCalcId}/review`, "POST")).status, 400, "已驳回不能继续投票");
  assert.equal((await admin("/api/commission/calculations/recalculate", "POST", { month: "2026-11", ownerId: "u_sales_mia" })).status, 200);
  const recalced = await admin(`/api/commission/calculations?month=2026-11&ownerId=u_sales_mia`);
  const recalcedCalc = recalced.json.calculations.find((c: Json) => c.id === rejectCalcId);
  assert.equal(recalcedCalc.status, "calculated", "重算后回到待审批");
  assert.deepEqual(recalcedCalc.approvalVotes, [], "重算清票重投");
  await finance(`/api/commission/calculations/${rejectCalcId}/review`, "POST");
  await manager(`/api/commission/calculations/${rejectCalcId}/review`, "POST");
  vote = await boss(`/api/commission/calculations/${rejectCalcId}/review`, "POST");
  assert.equal(vote.json.calculation.status, "reviewed", "驳回修正重投三票可通过");

  /* ================= 单据 ================= */
  async function makeDocument(who: Awaited<ReturnType<typeof login>>, number: string) {
    const doc = await who("/api/trade-documents", "POST", {
      type: "PI", title: "三方审批测试单据", number, issueDate: "2026-12-11",
      buyer: "测试买方", seller: "测试卖方", currency: "USD", status: "approved",
      items: [{ product: "测试产品", quantity: 1, unitPrice: 100 }]
    });
    assert.equal(doc.status, 200, JSON.stringify(doc.json));
    assert.equal(doc.json.document.status, "draft", "新建单据不能直达 approved（旁路）");
    return doc.json.document.id as string;
  }

  const docId = await makeDocument(sales, `PI-TRIPLE-${Date.now()}`);
  assert.equal((await sales(`/api/trade-documents/${docId}/submit-approval`, "POST", { note: "请审批" })).status, 200);
  assert.equal((await admin(`/api/trade-documents/${docId}/approve`, "POST")).status, 403, "admin 顶票应拒绝");
  assert.equal((await sales(`/api/trade-documents/${docId}/approve`, "POST")).status, 403, "提交人/错角色自批应拒绝");
  let docVote = await finance(`/api/trade-documents/${docId}/approve`, "POST", { note: "财务同意" });
  assert.equal(docVote.json.document.status, "pending_approval", "一票不能通过");
  assert.equal((await finance(`/api/trade-documents/${docId}/approve`, "POST")).status, 409, "同角色重复票应拒绝");
  docVote = await manager(`/api/trade-documents/${docId}/approve`, "POST");
  assert.equal(docVote.json.document.status, "pending_approval", "两票不能通过");
  assert.equal((await sales(`/api/trade-documents/${docId}/send`, "POST", { channel: "manual", recipient: "测试买方" })).status, 409, "未集齐三票不能发送");
  docVote = await boss(`/api/trade-documents/${docId}/approve`, "POST");
  assert.equal(docVote.json.document.status, "approved", "三票集齐才 approved");
  assert.equal(docVote.json.document.approvalVotes.length, 3);

  // 待审中改内容 -> 已投票作废
  const editDocId = await makeDocument(sales, `PI-TRIPLE-EDIT-${Date.now()}`);
  await sales(`/api/trade-documents/${editDocId}/submit-approval`, "POST", {});
  await finance(`/api/trade-documents/${editDocId}/approve`, "POST");
  const patched = await sales(`/api/trade-documents/${editDocId}`, "PATCH", {
    type: "PI", title: "改过的标题", number: `PI-TRIPLE-EDIT-${Date.now()}`, issueDate: "2026-12-11",
    buyer: "测试买方", seller: "测试卖方", currency: "USD", status: "approved",
    items: [{ product: "测试产品", quantity: 2, unitPrice: 100 }]
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.equal(patched.json.document.status, "pending_approval", "PATCH 不能把状态改成 approved");
  assert.deepEqual(patched.json.document.approvalVotes, [], "待审中改内容应清票");

  // 驳回 + 重提
  const rejectDocId = await makeDocument(sales, `PI-TRIPLE-REJ-${Date.now()}`);
  await sales(`/api/trade-documents/${rejectDocId}/submit-approval`, "POST", {});
  await finance(`/api/trade-documents/${rejectDocId}/approve`, "POST");
  assert.equal((await manager(`/api/trade-documents/${rejectDocId}/reject`, "POST", {})).status, 400, "驳回无原因应拒绝");
  docVote = await manager(`/api/trade-documents/${rejectDocId}/reject`, "POST", { note: "单价不对" });
  assert.equal(docVote.json.document.status, "rejected", "一票驳回即 rejected");
  assert.equal((await boss(`/api/trade-documents/${rejectDocId}/approve`, "POST")).status, 400, "已驳回不能继续投票");
  const resubmitted = await sales(`/api/trade-documents/${rejectDocId}/submit-approval`, "POST", { note: "已修正" });
  assert.equal(resubmitted.json.document.status, "pending_approval");
  assert.deepEqual(resubmitted.json.document.approvalVotes, [], "重提清票");
  await finance(`/api/trade-documents/${rejectDocId}/approve`, "POST");
  await manager(`/api/trade-documents/${rejectDocId}/approve`, "POST");
  docVote = await boss(`/api/trade-documents/${rejectDocId}/approve`, "POST");
  assert.equal(docVote.json.document.status, "approved", "驳回重提三票可通过");

  // 自批：主管制单+提交，主管票须换人
  const selfDocId = await makeDocument(manager, `PI-TRIPLE-SELF-${Date.now()}`);
  await manager(`/api/trade-documents/${selfDocId}/submit-approval`, "POST", {});
  assert.equal((await manager(`/api/trade-documents/${selfDocId}/approve`, "POST")).status, 403, "提交人自批应拒绝");
  await finance(`/api/trade-documents/${selfDocId}/approve`, "POST");
  await boss(`/api/trade-documents/${selfDocId}/approve`, "POST");
  docVote = await manager2(`/api/trade-documents/${selfDocId}/approve`, "POST");
  assert.equal(docVote.json.document.status, "approved");

  console.log("triple-approval-test: all assertions passed");
} finally {
  server.close();
}

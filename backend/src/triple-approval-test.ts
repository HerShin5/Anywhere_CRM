/**
 * 三方审批专项测试（外贸单据；提成已删除）。
 * 口径：财务+销售主管+老板三票集齐（三个不同账号）才通过；缺票不通过；
 * 自批拒绝、同人顶票拒绝、admin 顶票拒绝、错角色拒绝；任一票驳回即驳回。
 * 只用内存演示数据 + 本测试新建的测试账号/记录。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { castTripleApprovalVote, tripleApprovalComplete } from "./triple-approval.js";
import { hashPassword } from "./auth.js";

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
// 现场生成哈希，不写死：写死的旧哈希与现行校验对不上时登录直接挂（夹具过期）。
const testPasswordHash = await hashPassword("anywhere123");
for (const user of [
  { id: "u_finance_test", name: "Finance Test", email: "finance-test@service-crm.com", role: "finance" as const },
  { id: "u_manager2_test", name: "Manager Two", email: "manager2-test@service-crm.com", role: "manager" as const }
]) {
  if (!store.users.some((item) => item.id === user.id)) {
    store.users.push({ ...user, password: testPasswordHash, teamId: "europe", avatar: "TT", status: "active", authVersion: 1 });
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
    body: JSON.stringify({ email, password: "anywhere123" })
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

  /* 提成接口已删除：应 404（单据三方审批保留） */
  assert.equal((await admin("/api/commission/products")).status, 404, "提成接口应已删除");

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
  // 审批中心口径：财务按 status=pending_approval 拉待审，必须看得到销售送审的单据
  // （2026-12-25 财务复验报审批 0，本地真跑核实此口径；生产当时无待审单据）。
  const financePending = await finance("/api/trade-documents?status=pending_approval&page=1&pageSize=200");
  assert.equal(financePending.status, 200);
  assert.ok(financePending.json.documents.some((d: any) => d.id === docId), "财务待审列表应含销售送审单据");
  assert.ok(financePending.json.total >= 1, "财务待审 total 不应为 0");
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

/**
 * 2026-12-17 后端深挖第二批专项：
 *  1. SSRF IPv6 口径统一（展开写法/NAT64/6to4/组播/文档段不再绕过）；
 *  2. 分享解锁 cookie 服务端过期（旧确定性格式失效、篡改/未来值拒绝）；
 *  3. MCP 每日发信同步预留（并发占满后拒、失败退回、日志初始化计数）；
 *  4. 订单创建 / 记回款幂等（同键重放返回原记录、同键异载荷 409、
 *     不带键行为不变）。
 * 分享预览图片改缩略派生件需 MySQL 文件仓，内存模式下仓为 null，
 * 本文件只验 cookie 单元口径，预览路径靠代码审查 + 部署后真点。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { isForbiddenNetworkHostname, isPrivateNetworkAddress } from "./provider-network-security.js";
import { normalizeWebsiteReference } from "./prospect-verification.js";
import { hashSharePassword, shareCookieMatches, shareCookieValue } from "./file-share.js";
import type { ShareLinkRecord } from "./file-storage.js";
import { MCP_MAIL_DAILY_LIMIT, reserveMcpMailSlot } from "./mcp-tools.js";
import { shanghaiToday } from "./local-date.js";

// ---- 1. SSRF IPv6 ----
const privateAddresses = [
  "127.0.0.1", "10.0.0.8", "169.254.169.254", "100.64.1.1", "192.0.0.9",
  "::1", "0:0:0:0:0:0:0:1", "::", "fe80::1", "fd00::1", "fc00::1",
  "ff02::1", "2001:db8::1", "2001::1", "100::1", "fec0::1",
  "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1",
  "0:0:0:0:0:ffff:169.254.169.254",
  "64:ff9b::a9fe:a9fe", "64:ff9b:1::a9fe:a9fe",
  "2002:7f00:1::", "2002:a9fe:a9fe::"
];
for (const address of privateAddresses) {
  assert.equal(isPrivateNetworkAddress(address), true, `${address} 应判私网`);
  assert.equal(isForbiddenNetworkHostname(address), true, `${address} 应判禁访主机`);
}
const publicAddresses = [
  "8.8.8.8", "1.1.1.1", "192.0.1.9", "2606:4700:4700::1111",
  "2001:4860:4860::8888", "::ffff:8.8.8.8", "2002:0808:0808::"
];
for (const address of publicAddresses) {
  assert.equal(isPrivateNetworkAddress(address), false, `${address} 应判公网`);
}
// 官网链接入口（prospect-verification）同口径：字面 IP 不走 DNS
for (const url of ["http://[0:0:0:0:0:ffff:7f00:1]/", "http://[64:ff9b::a9fe:a9fe]/", "http://[2002:7f00:1::]/"]) {
  await assert.rejects(() => normalizeWebsiteReference(url), /内网|回环/u, `${url} 应拒绝`);
}
assert.ok((await normalizeWebsiteReference("http://[2606:4700:4700::1111]/")).startsWith("http://"));

// ---- 2. 分享 cookie ----
const share: ShareLinkRecord = {
  id: "shr_deep2", token: "t".repeat(43), fileId: "file_deep2",
  createdBy: "u_1", teamId: "t_1", mode: "preview",
  passwordHash: hashSharePassword("pw-deep2"), expiresAt: "",
  maxViews: 0, viewCount: 0, watermarkText: "", revokedAt: "",
  createdAt: new Date().toISOString()
};
const now = new Date("2026-12-17T12:00:00.000Z");
const cookie = shareCookieValue(share, now);
assert.equal(shareCookieMatches(share, cookie, now), true, "新鲜 cookie 应通过");
assert.equal(
  shareCookieMatches(share, cookie, new Date(now.getTime() + 7201_000)), false,
  "超过 2 小时服务端应拒绝（旧版可无限重放）"
);
assert.equal(shareCookieMatches(share, "a".repeat(32), now), false, "旧确定性格式应失效");
const [expiry, signature] = cookie.split(".");
assert.equal(shareCookieMatches(share, `${Number(expiry) + 86_400_000}.${signature}`, now), false, "篡改过期时刻应拒绝");
assert.equal(shareCookieMatches(share, `${expiry}.${"0".repeat(32)}`, now), false, "伪造签名应拒绝");
assert.equal(
  shareCookieMatches({ ...share, passwordHash: hashSharePassword("other") }, cookie, now), false,
  "改密码后旧 cookie 应失效"
);

// ---- 3. MCP 日限预留 ----
{
  const keyId = `key_deep2_${Date.now()}`;
  const releases: Array<(sent: boolean) => void> = [];
  for (let i = 0; i < MCP_MAIL_DAILY_LIMIT; i += 1) {
    const release = reserveMcpMailSlot(keyId);
    assert.ok(release, `第 ${i + 1} 个并发名额应占到`);
    releases.push(release);
  }
  assert.equal(reserveMcpMailSlot(keyId), null, "并发占满后第 51 个应被拒（旧版全过）");
  releases[0](false); // 发送失败退回
  const retry = reserveMcpMailSlot(keyId);
  assert.ok(retry, "失败退回后应能再占");
  retry(true);
  for (const release of releases.slice(1)) release(true);
  assert.equal(reserveMcpMailSlot(keyId), null, "全部转已用后应达上限");
}
{
  // 重启后按今日日志初始化：已有 49 封 ok 日志，只剩 1 个名额
  const store = getStore();
  const keyId = `key_deep2_logs_${Date.now()}`;
  for (let i = 0; i < MCP_MAIL_DAILY_LIMIT - 1; i += 1) {
    store.mcpToolCallLogs.push({
      id: `log_deep2_${i}`, teamId: "europe", userId: "u_admin", keyId,
      toolName: "crm_send_email", ok: true, durationMs: 1,
      createdAt: new Date().toISOString()
    } as never);
  }
  assert.equal(shanghaiToday().length, 10);
  const last = reserveMcpMailSlot(keyId);
  assert.ok(last, "日志 49 封时应剩 1 个名额");
  assert.equal(reserveMcpMailSlot(keyId), null, "占掉最后一个后应被拒");
  last(false);
}

// ---- 4. 订单 / 回款幂等（真 HTTP） ----
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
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
  const cookieHeader = response.headers.getSetCookie().find((v) => v.startsWith("gj_session=")) ?? "";
  const token = cookieHeader ? decodeURIComponent(cookieHeader.split(";")[0].slice("gj_session=".length)) : "";
  assert.ok(response.ok && token, `login failed ${email}`);
  return token;
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

try {
  const store = getStore();
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({
    ...adminSeed, id: "u_finance_deep2", name: "Finance Deep2",
    email: "finance-deep2@service-crm.com", role: "finance" as never, teamId: "europe"
  });
  const salesToken = await login("shirley@service-crm.com");
  const financeToken = await login("finance-deep2@service-crm.com");

  const orderBody = {
    customerId: "c1", currency: "USD",
    items: [{ product: `深挖幂等产品-${suffix}`, qty: 2, unit: "pcs", unitPrice: 10 }]
  };
  const orderKey = `order-key-${suffix}`;
  const first = await request("/api/orders", {
    method: "POST",
    headers: { ...auth(salesToken), "idempotency-key": orderKey },
    body: JSON.stringify(orderBody)
  });
  assert.equal(first.response.status, 201, JSON.stringify(first.json));
  const orderId = first.json.order.id;
  const replay = await request("/api/orders", {
    method: "POST",
    headers: { ...auth(salesToken), "idempotency-key": orderKey },
    body: JSON.stringify(orderBody)
  });
  assert.equal(replay.response.status, 200, JSON.stringify(replay.json));
  assert.equal(replay.json.order.id, orderId, "同键重发应返回同一张单");
  assert.equal(replay.json.idempotentReplay, true);
  assert.equal(store.orders.filter((o) => o.id === orderId).length, 1);
  const conflict = await request("/api/orders", {
    method: "POST",
    headers: { ...auth(salesToken), "idempotency-key": orderKey },
    body: JSON.stringify({ ...orderBody, items: [{ product: "别的产品", qty: 1, unitPrice: 1 }] })
  });
  assert.equal(conflict.response.status, 409, "同键异载荷应 409");
  // 不带键：行为不变，两次建两张
  const noKey1 = await request("/api/orders", { method: "POST", headers: auth(salesToken), body: JSON.stringify(orderBody) });
  const noKey2 = await request("/api/orders", { method: "POST", headers: auth(salesToken), body: JSON.stringify(orderBody) });
  assert.equal(noKey1.response.status, 201);
  assert.equal(noKey2.response.status, 201);
  assert.notEqual(noKey1.json.order.id, noKey2.json.order.id);

  const paymentBody = { amount: 6, currency: "USD", receivedAt: "2026-12-17", kind: "deposit", note: `深挖幂等回款-${suffix}` };
  const paymentKey = `payment-key-${suffix}`;
  const payFirst = await request(`/api/orders/${orderId}/payments`, {
    method: "POST",
    headers: { ...auth(financeToken), "idempotency-key": paymentKey },
    body: JSON.stringify(paymentBody)
  });
  assert.equal(payFirst.response.status, 201, JSON.stringify(payFirst.json));
  const payReplay = await request(`/api/orders/${orderId}/payments`, {
    method: "POST",
    headers: auth(financeToken),
    body: JSON.stringify({ ...paymentBody, idempotencyKey: paymentKey })
  });
  assert.equal(payReplay.response.status, 200, JSON.stringify(payReplay.json));
  assert.equal(payReplay.json.payment.id, payFirst.json.payment.id, "同键重发应返回同一笔回款");
  assert.equal(
    store.paymentRecords.filter((p) => p.note === paymentBody.note).length, 1,
    "回款只能记一笔"
  );
  const payConflict = await request(`/api/orders/${orderId}/payments`, {
    method: "POST",
    headers: { ...auth(financeToken), "idempotency-key": paymentKey },
    body: JSON.stringify({ ...paymentBody, amount: 7 })
  });
  assert.equal(payConflict.response.status, 409, "同键异金额应 409");
} finally {
  server.close();
}

console.log(JSON.stringify({
  ok: true,
  ssrfIpv6Unified: true,
  shareCookieServerExpiry: true,
  mcpMailDailyReservation: true,
  orderPaymentIdempotency: true
}, null, 2));

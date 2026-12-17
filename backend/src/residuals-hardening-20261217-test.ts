/**
 * 2026-12-17 遗留复核批专项：
 *  1. safeUnzip 三道闸（中央目录预检/流式累计/条目数），含撒谎头炸弹；
 *  2. webhook nonce 防重放（原样重试放行、换事件头/换内容拒绝）；
 *  3. 限流在请求体解析前、邮件中心大包解析前先验登录、解析器只挂 /api。
 */
import assert from "node:assert/strict";
import { strFromU8, strToU8, zipSync } from "fflate";
import { safeUnzipSync, SafeUnzipError } from "./safe-unzip.js";
import { WebhookNonceRegistry } from "./integrations/integration-webhook.js";
import { app } from "./server.js";

// ---- 1. safeUnzip ----
// 正常包：deflate + stored + 目录条目，内容逐字一致
const normal = zipSync({
  "a.txt": strToU8("hello ".repeat(1000)),
  "dir/": new Uint8Array(0),
  "dir/b.bin": [new Uint8Array([1, 2, 3, 4]), { level: 0 }]
});
const unpacked = safeUnzipSync(normal);
assert.equal(strFromU8(unpacked["a.txt"]!), "hello ".repeat(1000));
assert.deepEqual([...unpacked["dir/b.bin"]!], [1, 2, 3, 4]);

// 诚实标注的炸弹：中央目录声明展开超限，inflate 前就拒
const honestBomb = zipSync({ "big.txt": strToU8("A".repeat(2 * 1024 * 1024)) });
assert.throws(
  () => safeUnzipSync(honestBomb, { maxFileSize: 1024 * 1024 }),
  (error: unknown) => error instanceof SafeUnzipError && /声明展开/u.test(error.message)
);
// 总大小声明超限
const twoFiles = zipSync({
  "x.txt": strToU8("B".repeat(600 * 1024)),
  "y.txt": strToU8("C".repeat(600 * 1024))
});
assert.throws(
  () => safeUnzipSync(twoFiles, { maxFileSize: 1024 * 1024, maxTotalSize: 1024 * 1024 }),
  /总大小过大/u
);
// 撒谎头炸弹：本地头+中央目录都把展开大小改小，流式累计必须兜住
const lying = Buffer.from(zipSync({ "lie.txt": strToU8("D".repeat(2 * 1024 * 1024)) }));
lying.writeUInt32LE(10, 22); // 本地头 uncompressed size
const cdPos = lying.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
assert.ok(cdPos > 0);
lying.writeUInt32LE(10, cdPos + 24); // 中央目录 uncompressed size
assert.throws(
  () => safeUnzipSync(new Uint8Array(lying), { maxFileSize: 1024 * 1024 }),
  (error: unknown) => error instanceof SafeUnzipError && /解压炸弹|过大/u.test(error.message)
);
// 条目数上限
const manyEntries = zipSync(Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => [`f${i}.txt`, strToU8("x")])
));
assert.throws(() => safeUnzipSync(manyEntries, { maxEntries: 10 }), /条目过多/u);
// 坏包仍报 SafeUnzipError 人话，不漏内部错误
assert.throws(
  () => safeUnzipSync(strToU8("not a zip at all")),
  (error: unknown) => error instanceof SafeUnzipError
);

// ---- 2. webhook nonce 防重放 ----
const registry = new WebhookNonceRegistry(60_000);
const base = {
  scope: "conn_1",
  nonceHash: "nonce-hash-1",
  payloadHash: "payload-1",
  eventKeys: ["evt_1\ncustomer.updated"],
  nowMs: 1_000_000
};
registry.checkAndRecord(base);
registry.checkAndRecord(base); // 原样重试放行（靠事件唯一键去重）
assert.throws(
  () => registry.checkAndRecord({ ...base, eventKeys: ["evt_2\ncustomer.updated"] }),
  /重放/u,
  "同 nonce 改事件 ID 头必须拒绝"
);
assert.throws(
  () => registry.checkAndRecord({ ...base, payloadHash: "payload-2" }),
  /重放/u,
  "同 nonce 换内容必须拒绝"
);
registry.checkAndRecord({ ...base, scope: "conn_2", eventKeys: ["evt_9\nx"] }); // 不同连接互不影响
registry.checkAndRecord({ ...base, nowMs: 1_000_000 + 61_000, eventKeys: ["evt_3\ny"] }); // 过期后可复用

// ---- 3. 中间件顺序（真 HTTP） ----
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;
try {
  // 未登录打邮件中心发信口 + 坏 JSON：先验登录 401，而不是先解析 400
  const mailUnauth = await fetch(`${baseUrl}/api/mail-center/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json"
  });
  assert.equal(mailUnauth.status, 401, `mail-center unauth -> ${mailUnauth.status}`);
  // 普通 /api 坏 JSON 仍走解析报错（解析器没被关掉）
  const badJson = await fetch(`${baseUrl}/api/customers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json"
  });
  assert.equal(badJson.status, 400, `bad json -> ${badJson.status}`);
  // 非 /api 路径不进解析器：坏 JSON 也只是 404，不报解析错
  const nonApi = await fetch(`${baseUrl}/no-such-page`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json"
  });
  assert.equal(nonApi.status, 404, `non-api -> ${nonApi.status}`);
  // 登录链路照常（解析->路由没断）
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "shirley@service-crm.com", password: "anywhere123" })
  });
  assert.equal(login.status, 200, `login -> ${login.status}`);
} finally {
  server.close();
}

console.log(JSON.stringify({
  ok: true,
  safeUnzipNormal: true,
  honestBombPrechecked: true,
  lyingHeaderCaughtByStreaming: true,
  entryCap: true,
  nonceReplayBlocked: true,
  nonceRetryAllowed: true,
  mailAuthBeforeParse: true,
  parserScopedToApi: true
}, null, 2));

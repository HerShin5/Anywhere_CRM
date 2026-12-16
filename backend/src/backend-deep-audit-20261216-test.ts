import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { isPluginTokenAllowedPath, isRestApiKeyAllowedPath, verifySessionToken } from "./auth.js";
import { LoginLockout } from "./login-lockout.js";
import { isAllowedAgentReachPath, isAllowedPythonPath, safeAgentReachPath, safePythonPath } from "./executable-allowlist.js";

// ---------------------------------------------------------------------------
// 后端高优先级深挖批专项（2026-12-16）：登录永久锁死、插件长令牌黑名单漏
// 配置面（scrapling pythonPath RCE）、REST key 高危面、WS 弱于 HTTP、
// 导入查重/全量响应、单据静默截断、日志全量 enrich、知识资产泄露链接。
// 断言实际 HTTP 响应 + 纯函数边界。运行需 JWT_SECRET/PLUGIN_TOKEN_SECRET
// 两个不同的 ≥32 字符值（见 package.json test 链）。
// ---------------------------------------------------------------------------

// 1) 登录锁定：锁过期清零、时间窗过期清零、成功清零。
{
  const lock = new LoginLockout({ maxFailures: 5, lockoutMs: 900_000 });
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i += 1) lock.recordFailure("u", t0 + i);
  assert.equal(lock.isLocked("u", t0 + 10), true, "locked after 5 failures");
  assert.equal(lock.isLocked("u", t0 + 900_000 + 10), false, "lock expires");
  assert.equal(lock.failureCount("u", t0 + 900_000 + 10), 0, "count resets after lock expiry (was permanent lockout)");
  // 过期后一次失败只计 1，不再立刻锁死。
  lock.recordFailure("u", t0 + 900_000 + 20);
  assert.equal(lock.failureCount("u", t0 + 900_000 + 20), 1);
  assert.equal(lock.isLocked("u", t0 + 900_000 + 20), false);
  // 窗口外旧失败不累计。
  const windowed = new LoginLockout({ maxFailures: 5, lockoutMs: 900_000 });
  for (let i = 0; i < 4; i += 1) windowed.recordFailure("v", t0 + i);
  windowed.recordFailure("v", t0 + 900_001);
  assert.equal(windowed.failureCount("v", t0 + 900_001), 1, "stale failures fall out of window");
  windowed.clear("v");
  assert.equal(windowed.failureCount("v", t0 + 900_001), 0);
}

// 2) 插件长令牌严格白名单（含连字符/大小写/编码/.. 绕过）。
{
  for (const [method, path] of [
    ["GET", "/api/customers"], ["GET", "/api/customers/c1/detail"],
    ["POST", "/api/customers/c1/activities"], ["GET", "/api/todos"],
    ["POST", "/api/todos"], ["PATCH", "/api/todos/t1"], ["POST", "/api/todos/t1/complete"],
    ["GET", "/api/whatsapp/threads"], ["GET", "/api/whatsapp/customers/c1/messages"],
    ["POST", "/api/whatsapp/customers/c1/read"], ["GET", "/api/internal-messages"],
    ["POST", "/api/internal-messages/read-all"], ["GET", "/api/auth/me"],
    ["GET", "/api/quote-history"], ["POST", "/api/agent/resources/recommend"]
  ] as const) assert.equal(isPluginTokenAllowedPath(method, path), true, `plugin allow ${method} ${path}`);
  for (const [method, path] of [
    ["PUT", "/api/scrapling/config"], ["POST", "/api/scrapling/scrape"],
    ["PUT", "/api/agent-reach/config"], ["GET", "/api/organization-relations"],
    ["GET", "/api/organization-identity-conflicts"], ["GET", "/API/SCRAPLING/CONFIG"],
    ["GET", "/api/%73crapling/config"], ["GET", "/api/customers/../scrapling/config"],
    ["POST", "/api/customers"], ["DELETE", "/api/customers/c1"],
    ["GET", "/api/trade-documents"], ["POST", "/api/trade-documents/d1/approve"],
    ["GET", "/api/tools/ai-config"], ["GET", "/api/files"], ["GET", "/api/import-export/jobs"],
    ["POST", "/api/whatsapp/customers/c1/messages"], ["DELETE", "/api/whatsapp/messages/m1"],
    ["GET", "/api/agent/resourcesXYZ"], ["GET", "/api/customersXYZ"]
  ] as const) assert.equal(isPluginTokenAllowedPath(method, path), false, `plugin deny ${method} ${path}`);
}

// 3) REST API key 高危面收口，只读业务面保留。
{
  for (const path of ["/api/customers", "/api/customers/c1", "/api/deals", "/api/trade-documents", "/api/knowledge/assets", "/api/todos"]) {
    assert.equal(isRestApiKeyAllowedPath("GET", path), true, `rest key allow GET ${path}`);
  }
  for (const [method, path] of [
    ["PUT", "/api/scrapling/config"], ["POST", "/api/scrapling/scrape"],
    ["PUT", "/api/agent-reach/config"], ["POST", "/api/agent/resources/recommend"],
    ["GET", "/api/files"], ["GET", "/api/file-center/items"], ["GET", "/api/storage/settings"],
    ["POST", "/api/import-export/customers/export"], ["POST", "/api/import-export/customers/import"],
    ["POST", "/api/trade-documents/d1/send"], ["POST", "/api/trade-documents/d1/export-xlsx"],
    ["POST", "/api/trade-documents/d1/approve"], ["GET", "/API/SCRAPLING/CONFIG"],
    ["GET", "/api/customers/../scrapling/config"]
  ] as const) assert.equal(isRestApiKeyAllowedPath(method, path), false, `rest key deny ${method} ${path}`);
}

// 4) 可执行路径白名单。
{
  assert.equal(isAllowedPythonPath("python3"), true);
  assert.equal(isAllowedPythonPath("/usr/bin/python3.12"), true);
  assert.equal(isAllowedPythonPath("/tmp/evil"), false);
  assert.equal(isAllowedPythonPath("python3; rm -rf /"), false);
  assert.equal(safePythonPath("/bin/sh"), "python3");
  assert.equal(isAllowedAgentReachPath("agent-reach"), true);
  assert.equal(isAllowedAgentReachPath("/usr/local/bin/agent-reach"), true);
  assert.equal(isAllowedAgentReachPath("/tmp/agent-reach"), false);
  assert.equal(safeAgentReachPath("../../bin/sh"), "agent-reach");
}

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start deep audit test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const json = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, json };
}

try {
  const store = getStore();
  const pluginLogin = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@service-crm.com", password: "anywhere123", client: "plugin" })
  });
  assert.equal(pluginLogin.response.status, 200, "plugin login");
  const pluginToken = pluginLogin.json.token as string;
  const adminId = pluginLogin.json.user.id as string;
  const bearer = { authorization: `Bearer ${pluginToken}` };

  // 插件令牌：白名单读口通，配置面/RCE 面 403。
  assert.equal((await request("/api/customers", { headers: bearer })).response.status, 200);
  assert.equal((await request("/api/auth/me", { headers: bearer })).response.status, 200);
  for (const [method, path, body] of [
    ["PUT", "/api/scrapling/config", JSON.stringify({ enabled: true, pythonPath: "/tmp/evil" })],
    ["PUT", "/api/agent-reach/config", JSON.stringify({ enabled: true, binaryPath: "/tmp/evil" })],
    ["GET", "/api/organization-relations", undefined],
    ["GET", "/api/trade-documents", undefined]
  ] as const) {
    const denied = await request(path, { method, headers: bearer, body });
    assert.equal(denied.response.status, 403, `plugin token ${method} ${path} must be 403, got ${denied.response.status}`);
  }

  // WS verifySessionToken：plugin scope 可、未知 scope/purpose 拒。
  assert.ok(await verifySessionToken(pluginToken), "WS accepts plugin scope");
  const secret = process.env.JWT_SECRET!.trim();
  const sign = (claims: Record<string, unknown>) => jwt.sign(claims, secret, {
    subject: adminId, issuer: "anywhere-crm", audience: "anywhere-crm-web", expiresIn: "8h", algorithm: "HS256"
  });
  const admin = store.users.find((u) => u.id === adminId)!;
  assert.ok(await verifySessionToken(sign({ ver: admin.authVersion || 1 })), "WS accepts web session");
  assert.equal(await verifySessionToken(sign({ ver: admin.authVersion || 1, scope: "admin" })), null, "WS rejects unknown scope");
  assert.equal(await verifySessionToken(sign({ ver: admin.authVersion || 1, purpose: "platform_mfa_setup" })), null, "WS rejects purpose token");
  assert.equal(await verifySessionToken(sign({ ver: (admin.authVersion || 1) + 99 })), null, "WS rejects stale authVersion");

  // 网页会话（cookie+CSRF）做后续写操作。
  const webLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@service-crm.com", password: "anywhere123" })
  });
  const webJson = await webLogin.json() as Record<string, any>;
  const cookie = webLogin.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
  const webHeaders = { cookie, "x-csrf-token": webJson.csrfToken as string };

  // pythonPath/binaryPath 白名单：网页超管也不能改成任意路径（配置面超管专属）。
  const superLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "super@service-crm.com", password: "anywhere123" })
  });
  const superJson = await superLogin.json() as Record<string, any>;
  const superHeaders = {
    cookie: superLogin.headers.getSetCookie().map((v) => v.split(";")[0]).join("; "),
    "x-csrf-token": superJson.csrfToken as string
  };
  const badPython = await request("/api/scrapling/config", {
    method: "PUT", headers: superHeaders, body: JSON.stringify({ enabled: true, pythonPath: "/tmp/evil" })
  });
  assert.equal(badPython.response.status, 400, `pythonPath allowlist, got ${badPython.response.status}`);
  const badBinary = await request("/api/agent-reach/config", {
    method: "PUT", headers: superHeaders, body: JSON.stringify({ enabled: true, binaryPath: "/bin/sh" })
  });
  assert.equal(badBinary.response.status, 400, `binaryPath allowlist, got ${badBinary.response.status}`);

  // 单据：分页 + 服务端关键词 + total，不再静默截断 100。
  const teamId = admin.teamId;
  for (let i = 0; i < 105; i += 1) {
    store.tradeDocuments.push({
      id: `doc_deep_${i}`, ownerId: adminId, teamId, type: "PI", title: `Deep ${i}`,
      number: `PI-DEEP-${String(i).padStart(3, "0")}`, buyer: i === 104 ? "Needle Buyer" : "Buyer",
      seller: "Seller", status: "draft", items: [], updatedAt: `2026-12-16T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
      createdAt: "2026-12-16T00:00:00.000Z"
    } as never);
  }
  const allDocs = await request("/api/trade-documents", { headers: webHeaders });
  assert.equal(allDocs.response.status, 200);
  assert.ok(allDocs.json.total >= 105, `documents total ${allDocs.json.total}`);
  assert.equal(allDocs.json.documents.length, allDocs.json.total, "no silent 100 truncation without pagination params");
  const page2 = await request("/api/trade-documents?page=2&pageSize=50", { headers: webHeaders });
  assert.equal(page2.json.documents.length, 50);
  assert.equal(page2.json.page, 2);
  const needle = await request("/api/trade-documents?q=Needle%20Buyer", { headers: webHeaders });
  assert.equal(needle.json.total, 1, "server keyword search finds doc beyond first 100");
  assert.equal(needle.json.documents[0].number, "PI-DEEP-104");

  // 日志 offset 翻页（切片在 enrich 前，口径不变）。
  for (let i = 0; i < 5; i += 1) {
    store.logs.push({
      id: `log_deep_${i}`, level: "info", category: "system", action: "deep_audit_probe",
      message: `deep audit probe ${i}`, actorId: superJson.user.id, actorName: "Super Admin", teamId: "all",
      ownerId: superJson.user.id, meta: {}, createdAt: `2026-12-16T01:00:0${i}.000Z`
    } as never);
  }
  const logsPage1 = await request("/api/tools/logs?keyword=deep%20audit%20probe&limit=2&offset=0", { headers: superHeaders });
  const logsPage2 = await request("/api/tools/logs?keyword=deep%20audit%20probe&limit=2&offset=2", { headers: superHeaders });
  assert.equal(logsPage1.response.status, 200, JSON.stringify(logsPage1.json));
  assert.equal(logsPage1.json.total, 5);
  assert.equal(logsPage1.json.logs.length, 2);
  assert.equal(logsPage2.json.logs.length, 2);
  assert.notEqual(logsPage1.json.logs[0].id, logsPage2.json.logs[0].id, "offset pages differ");
  assert.ok("businessCategory" in logsPage1.json.logs[0], "enriched fields still present");

  // 知识资产列表不泄露 sourceUrl/shareCode，access 才发放。
  store.knowledgeAssets.push({
    id: "ka_deep_1", ownerId: adminId, teamId, title: "Deep Asset", category: "产品知识",
    version: "v1", sourceUrl: "https://pan.baidu.com/s/deepsecret", shareCode: "abcd",
    sourceType: "baidu_share", fileType: "archive", description: "", tags: [],
    status: "published", accessCount: 0, createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z"
  } as never);
  const assets = await request("/api/knowledge/assets", { headers: webHeaders });
  const listed = (assets.json.assets as any[]).find((a) => a.id === "ka_deep_1");
  assert.ok(listed, "asset listed");
  assert.equal(listed.sourceUrl, undefined, "list must not leak sourceUrl");
  assert.equal(listed.shareCode, undefined, "list must not leak shareCode");
  assert.equal(listed.sourceConfigured, true);
  const access = await request("/api/knowledge/assets/ka_deep_1/access", { method: "POST", headers: webHeaders, body: "{}" });
  assert.equal(access.response.status, 200, JSON.stringify(access.json));
  assert.equal(access.json.access.url, "https://pan.baidu.com/s/deepsecret");
  assert.equal(access.json.access.shareCode, "abcd");
  assert.equal(access.json.asset.sourceUrl, undefined, "access asset view also stripped");

  // 客户导入：查重合并 + 响应不回全量。
  const imported = await request("/api/import-export/customers/import", {
    method: "POST", headers: webHeaders,
    body: JSON.stringify({ fileName: "deep.csv", rows: [
      { company: "Deep Import Co", country: "德国", contact: "A" },
      { company: "Deep Import Co", country: "德国", contact: "B" }
    ] })
  });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.json));
  assert.equal(imported.json.result.created, 1);
  assert.equal(imported.json.result.updated, 1);
  assert.equal(imported.json.customers, undefined, "import response must not return all customers");
  assert.equal(imported.json.imported.length, 2);

  // 同行（竞争）导入：批内去重 + 响应只回本批。
  const peers = await request("/api/peers/import", {
    method: "POST", headers: superHeaders,
    body: JSON.stringify({ peers: [
      { company: "Deep Peer Co", country: "法国" },
      { company: "Deep Peer Co", country: "法国" }
    ] })
  });
  assert.equal(peers.response.status, 200, JSON.stringify(peers.json));
  assert.equal(peers.json.created, 1);
  assert.equal(peers.json.peers.length, 1);

  console.log("backend deep audit 20261216 test: all checks passed");
} finally {
  server.close();
}

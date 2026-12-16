import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { isPluginServiceAllowedPath, pluginTokenSecret } from "./auth.js";

// ---------------------------------------------------------------------------
// WhatsApp 插件独立服务密钥专项（2026-12-16）。
// 背景：communication 此前持有主 JWT_SECRET，能自签任意用户网页会话。
// 现在插件只持有 PLUGIN_TOKEN_SECRET：入站只认 aud=whatsapp-plugin 令牌，
// 出站自签 aud=anywhere-crm-plugin-service 服务令牌，后端只在白名单路径接受。
// 本测试断言实际 HTTP 响应：白名单能过、白名单外/伪造/过期/purpose/财务全拒，
// 且插件密钥签不出能用的网页会话。运行需 env：JWT_SECRET 与 PLUGIN_TOKEN_SECRET
// 为两个不同的 ≥32 字符值（见 backend/package.json 的 test 链）。
// ---------------------------------------------------------------------------

const pluginSecret = process.env.PLUGIN_TOKEN_SECRET?.trim() || "";
assert.ok(pluginSecret.length >= 32, "test requires PLUGIN_TOKEN_SECRET env");
assert.notEqual(pluginSecret, process.env.JWT_SECRET?.trim(), "plugin secret must differ from JWT_SECRET");

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start plugin service token test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const json = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, json };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

function serviceToken(userId: string, overrides: Record<string, unknown> = {}, secret = pluginSecret) {
  return jwt.sign(
    { ver: 1, scope: "whatsapp-plugin-service", ...overrides },
    secret,
    { subject: userId, issuer: "anywhere-crm", audience: "anywhere-crm-plugin-service", expiresIn: "10m", algorithm: "HS256" }
  );
}

try {
  const store = getStore();
  const adminSeed = store.users.find((u) => u.id === "u_admin")!;
  store.users.push(
    { ...adminSeed, id: "u_finance_plugin", name: "Finance Plugin", email: "finance-plugin@service-crm.com", role: "finance" as never }
  );

  // 1) 扩展登录：token（CRM API）+ pluginToken（插件服务）两枚，aud/scope 分开。
  const login = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@service-crm.com", password: "anywhere123", client: "plugin" })
  });
  assert.equal(login.response.status, 200, "plugin login");
  const adminId = login.json.user.id as string;
  assert.equal(claimsOf(login.json.token).aud, "anywhere-crm-web");
  assert.equal(claimsOf(login.json.token).scope, "plugin");
  assert.ok(login.json.pluginToken, "plugin login must return pluginToken");
  assert.equal(claimsOf(login.json.pluginToken).aud, "whatsapp-plugin");
  assert.equal(claimsOf(login.json.pluginToken).scope, "whatsapp-plugin");
  assert.equal(claimsOf(login.json.pluginToken).sub, adminId);

  // pluginToken 不能拿来调 CRM API（aud/密钥都不是网页会话那一档）。
  const meWithPluginToken = await request("/api/auth/me", { headers: bearer(login.json.pluginToken) });
  assert.equal(meWithPluginToken.response.status, 401, "pluginToken must not call CRM API");
  const customersWithPluginToken = await request("/api/customers", { headers: bearer(login.json.pluginToken) });
  assert.equal(customersWithPluginToken.response.status, 401, "pluginToken must not read customers");

  // 2) 插件服务令牌：白名单路径按 owner 身份能过。
  const svc = serviceToken(adminId);
  const customers = await request("/api/customers", { headers: bearer(svc) });
  assert.equal(customers.response.status, 200, `service token customers: ${customers.response.status}`);
  const todos = await request("/api/todos", { headers: bearer(svc) });
  assert.equal(todos.response.status, 200, `service token todos: ${todos.response.status}`);
  // 服务令牌免 authVersion：用户改密码递增 authVersion 后插件写死 ver=1
  // 不能全线 401（2026-12-16 生产实证：建 CRM 客户被登录失效拦下）。
  const svcOldVer = serviceToken(adminId, { ver: 999 });
  const customersOldVer = await request("/api/customers", { headers: bearer(svcOldVer) });
  assert.equal(customersOldVer.response.status, 200, `service token authVersion exempt: ${customersOldVer.response.status}`);

  // 3) 白名单外一律 403：账号/成员不行。POST /api/customers 已放行
  // （WhatsApp 联系人真建客户），空 body 应是 400 校验错而不是 403。
  const createCustomer = await request("/api/customers", { method: "POST", headers: bearer(svc), body: "{}" });
  assert.equal(createCustomer.response.status, 400, `service token POST /api/customers allowed: ${createCustomer.response.status}`);
  for (const [method, path] of [
    ["GET", "/api/auth/me"],
    ["GET", "/api/v1/members"],
    ["DELETE", "/api/todos"],
    ["GET", "/api/exchange/endpoints"]
  ] as const) {
    const denied = await request(path, { method, headers: bearer(svc), body: method === "GET" ? undefined : "{}" });
    assert.equal(denied.response.status, 403, `service token ${method} ${path} must be 403, got ${denied.response.status}`);
  }

  // 4) 伪造/过期/purpose 服务令牌 401。
  const forged = await request("/api/customers", { headers: bearer(serviceToken(adminId, {}, "forged-secret-at-least-32-characters-xx")) });
  assert.equal(forged.response.status, 401, "forged service token");
  const expired = jwt.sign(
    { ver: 1, scope: "whatsapp-plugin-service" }, pluginSecret,
    { subject: adminId, issuer: "anywhere-crm", audience: "anywhere-crm-plugin-service", expiresIn: "-60s", algorithm: "HS256" }
  );
  assert.equal((await request("/api/customers", { headers: bearer(expired) })).response.status, 401, "expired service token");
  const purpose = await request("/api/customers", { headers: bearer(serviceToken(adminId, { purpose: "platform_mfa_setup" })) });
  assert.equal(purpose.response.status, 401, "purpose service token");

  // 5) 插件密钥伪造不了网页会话：用 PLUGIN_TOKEN_SECRET 签 aud=web 的令牌调 API 必须 401。
  const forgedWeb = jwt.sign(
    { ver: 1 }, pluginSecret,
    { subject: adminId, issuer: "anywhere-crm", audience: "anywhere-crm-web", expiresIn: "8h", algorithm: "HS256" }
  );
  assert.equal((await request("/api/customers", { headers: bearer(forgedWeb) })).response.status, 401, "plugin secret cannot forge web session");
  assert.equal((await request("/api/auth/me", { headers: bearer(forgedWeb) })).response.status, 401, "plugin secret cannot forge web session (me)");

  // 6) 财务角色：服务令牌替他调被拒；扩展登录不发 pluginToken。
  const financeSvc = await request("/api/customers", { headers: bearer(serviceToken("u_finance_plugin")) });
  assert.equal(financeSvc.response.status, 403, "finance service token must be rejected");
  const financeLogin = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "finance-plugin@service-crm.com", password: "anywhere123", client: "plugin" })
  });
  assert.equal(financeLogin.response.status, 200, "finance plugin login");
  assert.equal(financeLogin.json.pluginToken, undefined, "finance must not receive pluginToken");

  // 7) 白名单归一化与边界（单元级）。
  assert.equal(isPluginServiceAllowedPath("GET", "/api/customers?scope=mine"), true);
  assert.equal(isPluginServiceAllowedPath("POST", "/api/whatsapp/followup-sync"), true);
  assert.equal(isPluginServiceAllowedPath("POST", "/api/customers"), true, "WhatsApp 联系人真建 CRM 客户");
  assert.equal(isPluginServiceAllowedPath("DELETE", "/api/customers"), false);
  assert.equal(isPluginServiceAllowedPath("POST", "/api/agent/resources/recommend"), true);
  assert.equal(isPluginServiceAllowedPath("GET", "/api/agent/resourcesXYZ"), false);
  assert.equal(isPluginServiceAllowedPath("POST", "/api/customers/intake/files"), false);
  assert.equal(isPluginServiceAllowedPath("GET", "/api/auth/me"), false);

  // 8) 密钥守卫：与 JWT_SECRET 同值拒绝。
  const saved = process.env.PLUGIN_TOKEN_SECRET;
  process.env.PLUGIN_TOKEN_SECRET = process.env.JWT_SECRET;
  assert.throws(() => pluginTokenSecret(), /不得与 JWT_SECRET 相同/u);
  process.env.PLUGIN_TOKEN_SECRET = saved;

  console.log("plugin service token test: all checks passed");
} finally {
  server.close();
}

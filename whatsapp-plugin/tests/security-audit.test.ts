import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppRuntime, validateMediaUpload, type AppRuntime } from "../src/server/app";
import { loadConfig } from "../src/server/config";
import { isLoopbackAddress, requireCrmAuth, verifyCrmToken } from "../src/server/crm-auth";
import { CLI_DISALLOWED_TOOLS, cliProcessEnvironment } from "../src/server/services/cli-engine";
import { inMemoryDatabasePaths } from "./helpers/test-database";

const secret = "security-audit-test-secret-at-least-32-chars";

/** 后端用 PLUGIN_TOKEN_SECRET 签发的插件专用令牌（aud=whatsapp-plugin）。 */
function token(userId: string): string {
  return signClaims(secret, {
    sub: userId,
    ver: 1,
    iss: "anywhere-crm",
    aud: "whatsapp-plugin",
    scope: "whatsapp-plugin",
    exp: Math.floor(Date.now() / 1000) + 3600
  });
}

function signClaims(signingSecret: string, claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode(claims);
  const signature = createHmac("sha256", signingSecret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function purposeToken(userId: string, purpose: string): string {
  return signClaims(secret, {
    sub: userId,
    ver: 1,
    purpose,
    iss: "anywhere-crm",
    aud: "whatsapp-plugin",
    scope: "whatsapp-plugin",
    exp: Math.floor(Date.now() / 1000) + 3600
  });
}

describe("test-auth bypass gates", () => {
  it("rejects purpose-bearing MFA setup tokens as CRM sessions", () => {
    expect(verifyCrmToken(secret, token("user-normal"))?.userId).toBe("user-normal");
    expect(verifyCrmToken(secret, purposeToken("user-mfa", "platform_mfa_setup"))).toBeNull();
  });

  // 独立服务密钥（2026-12-16）：插件只认 aud=whatsapp-plugin 的专用令牌。
  it("accepts only plugin-audience tokens; web JWTs and service tokens are rejected", () => {
    const now = Math.floor(Date.now() / 1000);
    // 普通网页会话 JWT：哪怕用插件密钥签（aud 不对）也拒；用主 JWT 密钥签更拒。
    const webAud = { sub: "user-web", ver: 1, iss: "anywhere-crm", aud: "anywhere-crm-web", exp: now + 3600 };
    expect(verifyCrmToken(secret, signClaims(secret, webAud))).toBeNull();
    expect(verifyCrmToken(secret, signClaims("main-jwt-secret-at-least-32-characters-long", webAud))).toBeNull();
    // 扩展的 CRM 作用域令牌（scope=plugin、aud=web）直连插件也拒，必须用 pluginToken。
    expect(verifyCrmToken(secret, signClaims(secret, { ...webAud, scope: "plugin" }))).toBeNull();
    // 插件自签的服务令牌（aud=anywhere-crm-plugin-service）不能冒充入站令牌。
    expect(verifyCrmToken(secret, signClaims(secret, {
      sub: "user-svc", ver: 1, iss: "anywhere-crm", aud: "anywhere-crm-plugin-service",
      scope: "whatsapp-plugin-service", exp: now + 3600
    }))).toBeNull();
    // 缺 scope 的插件 aud 令牌拒。
    expect(verifyCrmToken(secret, signClaims(secret, {
      sub: "user-noscope", ver: 1, iss: "anywhere-crm", aud: "whatsapp-plugin", exp: now + 3600
    }))).toBeNull();
  });

  it("rejects forged, expired and wrong-secret plugin tokens", () => {
    const now = Math.floor(Date.now() / 1000);
    const good = token("user-good");
    expect(verifyCrmToken(secret, `${good}x`)).toBeNull();
    expect(verifyCrmToken("another-secret-at-least-32-characters-xx", good)).toBeNull();
    expect(verifyCrmToken(secret, signClaims(secret, {
      sub: "user-expired", ver: 1, iss: "anywhere-crm", aud: "whatsapp-plugin",
      scope: "whatsapp-plugin", exp: now - 60
    }))).toBeNull();
    expect(verifyCrmToken(undefined, good)).toBeNull();
  });

  it("config reads PLUGIN_TOKEN_SECRET only, never JWT_SECRET", () => {
    expect(loadConfig({ PLUGIN_TOKEN_SECRET: secret }).pluginTokenSecret).toBe(secret);
    expect(loadConfig({ JWT_SECRET: secret }).pluginTokenSecret).toBeUndefined();
    expect(loadConfig({ PLUGIN_TOKEN_SECRET: "should-not-pass" }).pluginTokenSecret).toBe("should-not-pass");
  });

  const run = (remoteAddress: string, allowTestAuth: boolean) => {
    let status = 0;
    let nextCalled = false;
    const req = {
      header: () => undefined,
      socket: { remoteAddress }
    } as never;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      }
    } as never;
    requireCrmAuth(undefined, { allowTestAuth })(req, res, () => {
      nextCalled = true;
    });
    return { status, nextCalled };
  };

  it("only allows loopback peers with the explicit switch", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.10")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
    // vitest.config sets WHATSAPP_ALLOW_TEST_AUTH=1 and NODE_ENV=test.
    expect(run("127.0.0.1", true).nextCalled).toBe(true);
    expect(run("192.168.1.10", true)).toEqual({ status: 503, nextCalled: false });
    expect(run("127.0.0.1", false)).toEqual({ status: 503, nextCalled: false });
  });

  it("rejects the switch outside NODE_ENV=test and parses trust-proxy hops", () => {
    expect(() => loadConfig({ WHATSAPP_ALLOW_TEST_AUTH: "1" })).toThrow(/NODE_ENV=test/u);
    expect(loadConfig({ NODE_ENV: "test", WHATSAPP_ALLOW_TEST_AUTH: "1" }).allowTestAuth).toBe(true);
    expect(loadConfig({}).trustProxyHops).toBe(0);
    expect(loadConfig({ TRUST_PROXY_HOPS: "2" }).trustProxyHops).toBe(2);
    expect(() => loadConfig({ TRUST_PROXY_HOPS: "99" })).toThrow(/TRUST_PROXY_HOPS/u);
  });
});

describe("CLI subprocess environment whitelist", () => {
  it("drops secrets and host session variables, keeps PATH/HOME/LANG", () => {
    const environment = cliProcessEnvironment({
      PATH: "/usr/bin",
      HOME: "/home/someone",
      LANG: "zh_CN.UTF-8",
      DATABASE_URL: "mysql://example.invalid/db",
      PLUGIN_TOKEN_SECRET: "should-not-pass",
      JWT_SECRET: "should-not-pass",
      SESSION_MASTER_KEY: "should-not-pass",
      SERVER__HOST: "127.0.0.1",
      CODEBUDDY_CONFIG_DIR: "/tmp/host",
      SOME_API_KEY: "should-not-pass"
    });
    expect(environment).toMatchObject({ PATH: "/usr/bin", HOME: "/home/someone", LANG: "zh_CN.UTF-8" });
    for (const key of ["DATABASE_URL", "PLUGIN_TOKEN_SECRET", "JWT_SECRET", "SESSION_MASTER_KEY", "SERVER__HOST", "CODEBUDDY_CONFIG_DIR", "SOME_API_KEY"]) {
      expect(environment[key], key).toBeUndefined();
    }
    expect(CLI_DISALLOWED_TOOLS).toContain("Bash");
    expect(CLI_DISALLOWED_TOOLS).toContain("Read");
  });
});

describe("media magic-number validation", () => {
  const base = { accountId: "00000000-0000-4000-8000-000000000000", clientMessageId: "12345678", caption: "" };
  it("accepts matching signatures and rejects spoofed content", () => {
    expect(() =>
      validateMediaUpload(
        { ...base, kind: "image", fileName: "a.png", mimeType: "image/png" },
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      )
    ).not.toThrow();
    expect(() =>
      validateMediaUpload(
        { ...base, kind: "image", fileName: "a.png", mimeType: "image/png" },
        Buffer.from("<html>not a png</html>")
      )
    ).toThrow(/不匹配/u);
    expect(() =>
      validateMediaUpload(
        { ...base, kind: "file", fileName: "a.pdf", mimeType: "application/pdf" },
        Buffer.from("plain text posing as pdf")
      )
    ).toThrow(/不匹配/u);
    expect(() =>
      validateMediaUpload(
        { ...base, kind: "file", fileName: "a.txt", mimeType: "text/plain" },
        Buffer.from([0x41, 0x00, 0x42])
      )
    ).toThrow(/不匹配/u);
    // Extension/MIME pairing: a real PDF named .png is still rejected.
    expect(() =>
      validateMediaUpload(
        { ...base, kind: "file", fileName: "a.png", mimeType: "application/pdf" },
        Buffer.from("%PDF-1.7")
      )
    ).toThrow(/不匹配/u);
  });
});

describe("role gates, provider IDOR, health, verify-token length", () => {
  let runtime: AppRuntime;
  const sales = { authorization: `Bearer ${token("user-sales")}` };
  const manager = { authorization: `Bearer ${token("user-manager")}` };
  const admin = { authorization: `Bearer ${token("user-admin")}` };
  const superAdmin = { authorization: `Bearer ${token("user-super")}` };

  beforeAll(async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "wa-security-audit-"));
    runtime = await createAppRuntime({
      nodeEnv: "test",
      port: 0,
      webOrigin: "http://localhost:5173",
      databaseClient: "pglite",
      ...inMemoryDatabasePaths(directory),
      sessionMasterKey: randomBytes(32).toString("base64"),
      seedDemo: false,
      allowPrivateAiEndpoints: false,
      pluginTokenSecret: secret
    });
    await runtime.database.query("CREATE TABLE users (id text PRIMARY KEY, role text)");
    await runtime.database.query(
      "INSERT INTO users(id, role) VALUES ('user-sales','sales'),('user-manager','manager'),('user-admin','admin'),('user-super','super_admin')"
    );
  }, 30_000);

  afterAll(async () => runtime.close());

  it("health returns status only", async () => {
    const health = await request(runtime.app).get("/api/health").expect(200);
    expect(health.body).toEqual({ status: "ok", ready: true });
    const live = await request(runtime.app).get("/api/health/live").expect(200);
    expect(live.body).toEqual({ status: "ok", live: true });
  });

  it("sales can manage own account but cannot call management routes", async () => {
    const salesAccount = await request(runtime.app)
      .post("/api/v1/accounts")
      .set(sales)
      .send({ name: "Sales WhatsApp", provider: "baileys", riskAccepted: true })
      .expect(201);
    await request(runtime.app).delete(`/api/v1/accounts/${salesAccount.body.id}`).set(sales).expect(204);
    const created = await request(runtime.app)
      .post("/api/v1/accounts")
      .set(manager)
      .send({ name: "Manager WhatsApp", provider: "baileys", riskAccepted: true })
      .expect(201);
    await request(runtime.app).delete(`/api/v1/accounts/${created.body.id}`).set(sales).expect(404);
    await request(runtime.app).delete(`/api/v1/accounts/${created.body.id}`).set(manager).expect(204);

    await request(runtime.app).post("/api/v1/training/export").set(sales).send({}).expect(403);
    await request(runtime.app).get("/api/v1/training/library/export.md").set(sales).expect(403);
    await request(runtime.app).get("/api/v1/training/library/export.md").set(manager).expect(200);
    await request(runtime.app).post("/api/v1/automation/run").set(sales).send({}).expect(403);

    // Meta configuration is owner-scoped (both channels for sales/manager/admin/super_admin since 2026-12-25).
    await request(runtime.app)
      .post("/api/v1/meta/apps")
      .set(manager)
      .send({ name: "Meta", appId: "1234567891", appSecret: "app-secret-value", verifyToken: "verify-token-16chars" })
      .expect(201);
    await request(runtime.app).get("/api/v1/commercial-readiness").set(manager).expect(403);
  });

  it("verify token must be at least 16 characters for new Meta apps", async () => {
    await request(runtime.app)
      .post("/api/v1/meta/apps")
      .set(superAdmin)
      .send({ name: "Meta", appId: "1234567890", appSecret: "app-secret-value", verifyToken: "too-short-15ch" })
      .expect(400);
    await request(runtime.app)
      .post("/api/v1/meta/apps")
      .set(superAdmin)
      .send({ name: "Meta", appId: "1234567890", appSecret: "app-secret-value", verifyToken: "verify-token-16chars" })
      .expect(201);
  });

  it("AI translation config is super_admin only; others use the super default", async () => {
    const profile = await runtime.repository.createAiProfile({
      name: "Super mock",
      kind: "mock",
      model: "mock",
      ownerUserId: "user-super"
    });
    // 配置接口：sales/manager/admin 全 403，只有超管能看能测。
    for (const headers of [sales, manager, admin]) {
      await request(runtime.app).get("/api/v1/ai/providers").set(headers).expect(403);
      await request(runtime.app).post(`/api/v1/ai/providers/${profile.id}/test`).set(headers).send({}).expect(403);
      await request(runtime.app).put("/api/v1/translation/preferences").set(headers).send({ autoTranslate: true }).expect(403);
    }
    const own = await request(runtime.app).post(`/api/v1/ai/providers/${profile.id}/test`).set(superAdmin).send({}).expect(200);
    expect(own.body.ok).toBe(true);
    // 超管设默认翻译后，其他角色读到的是生效状态（能用翻译），自动建档仍是本人开关。
    await request(runtime.app).put("/api/v1/translation/preferences").set(superAdmin)
      .send({ autoTranslate: true, targetLanguage: "en", providerId: profile.id }).expect(200);
    const salesPreference = await request(runtime.app).get("/api/v1/translation/preferences").set(sales).expect(200);
    expect(salesPreference.body).toMatchObject({ autoTranslate: true, targetLanguage: "en", providerId: profile.id });
    await request(runtime.app).put("/api/v1/translation/preferences").set(sales).send({ crmAutoCreate: true }).expect(200);
    const after = await request(runtime.app).get("/api/v1/translation/preferences").set(sales).expect(200);
    expect(after.body.crmAutoCreate).toBe(true);
    expect(after.body.providerId).toBe(profile.id);
  });
});

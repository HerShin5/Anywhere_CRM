import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAppRuntime, type AppRuntime } from "../src/server/app";
import { inMemoryDatabasePaths } from "./helpers/test-database";

/**
 * Baileys 多账号回归（2026-12-16 开通生产 Baileys）：
 * 同一用户创建多个 Baileys 账号、并发连接/扫码不串号、同一手机号重复活跃被拦。
 * Baileys 本体与加密 AuthState 全部 mock，不用真实账号、不出网。
 */

interface MockSocket {
  accountId: string;
  handlers: Map<string, (update: { connection?: string; qr?: string }) => void>;
  ev: { on: (event: string, handler: (update: { connection?: string; qr?: string }) => void) => void };
  end: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
  onWhatsApp: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  user?: { id: string };
}

const mocks = vi.hoisted(() => ({
  sockets: [] as MockSocket[],
  authStateAccountIds: [] as string[]
}));

vi.mock("@whiskeysockets/baileys", () => ({
  Browsers: { macOS: vi.fn(() => ["CRM Plugin", "macOS", "1.0"]) },
  DisconnectReason: { loggedOut: 401 },
  downloadMediaMessage: vi.fn(),
  fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1], isLatest: true })),
  getContentType: vi.fn(),
  jidNormalizedUser: vi.fn((jid: string) => jid),
  makeWASocket: vi.fn((options: { auth: { accountId: string } }) => {
    const socket: MockSocket = {
      accountId: options.auth.accountId,
      handlers: new Map(),
      ev: {
        on: (event, handler) => {
          socket.handlers.set(event, handler);
        }
      },
      end: vi.fn(),
      logout: vi.fn(async () => undefined),
      onWhatsApp: vi.fn(async () => []),
      sendMessage: vi.fn(async () => ({ key: { id: "mock-message" } })),
      user: undefined
    };
    mocks.sockets.push(socket);
    return socket;
  }),
  normalizeMessageContent: vi.fn()
}));

vi.mock("../src/server/providers/baileys-auth-store.js", () => ({
  createEncryptedAuthState: vi.fn(async (accountId: string) => {
    mocks.authStateAccountIds.push(accountId);
    return { state: { accountId }, saveCreds: vi.fn(async () => undefined) };
  })
}));

const socketFor = (accountId: string): MockSocket => {
  const socket = mocks.sockets.filter((item) => item.accountId === accountId).at(-1);
  if (!socket) throw new Error(`no mock socket for account ${accountId}`);
  return socket;
};

const emitConnection = (accountId: string, update: { connection?: string; qr?: string }): void => {
  const handler = socketFor(accountId).handlers.get("connection.update");
  if (!handler) throw new Error(`no connection.update handler for account ${accountId}`);
  handler(update);
};

describe("Baileys multi-account (officialOnly explicitly disabled)", () => {
  let runtime: AppRuntime;

  beforeAll(async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "wa-crm-baileys-multi-"));
    runtime = await createAppRuntime({
      nodeEnv: "test",
      port: 0,
      webOrigin: "http://localhost:5173",
      databaseClient: "pglite",
      ...inMemoryDatabasePaths(directory),
      sessionMasterKey: randomBytes(32).toString("base64"),
      seedDemo: false,
      enableDemoProvider: false,
      autoMigrate: true,
      // 与生产显式 WHATSAPP_OFFICIAL_ONLY=false 解析出的配置一致；
      // 生产 env 解析与启动边界由 config.test.ts 覆盖。
      officialOnly: false,
      allowPrivateAiEndpoints: false
    });
  }, 30_000);

  afterAll(async () => {
    await runtime.close();
  });

  const createBaileysAccount = async (name: string) => {
    const response = await request(runtime.app)
      .post("/api/v1/accounts")
      .send({ name, provider: "baileys", riskAccepted: true })
      .expect(201);
    return response.body as { id: string; name: string; ownerUserId: string | null; status: string };
  };

  it("reports Baileys as available and lets one user create multiple accounts", async () => {
    const capabilities = await request(runtime.app).get("/api/v1/capabilities").expect(200);
    expect(capabilities.body).toMatchObject({ officialOnly: false, providers: { baileys: true, meta: true } });

    const first = await createBaileysAccount("多账号甲");
    const second = await createBaileysAccount("多账号乙");
    expect(first.id).not.toBe(second.id);
    expect(first.ownerUserId).toBe(second.ownerUserId);

    const accounts = await request(runtime.app).get("/api/v1/accounts").expect(200);
    const ids = (accounts.body as Array<{ id: string }>).map((account) => account.id);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);
  });

  it("connects two accounts concurrently without crossing QR codes or phone numbers", async () => {
    const first = await createBaileysAccount("并发甲");
    const second = await createBaileysAccount("并发乙");

    const [firstConnect, secondConnect] = await Promise.all([
      request(runtime.app).post(`/api/v1/accounts/${first.id}/connect`),
      request(runtime.app).post(`/api/v1/accounts/${second.id}/connect`)
    ]);
    expect(firstConnect.status).toBe(202);
    expect(secondConnect.status).toBe(202);

    // 每个账号一份独立 socket + 一份按 accountId 分区的 AuthState。
    expect(socketFor(first.id)).not.toBe(socketFor(second.id));
    expect(mocks.authStateAccountIds).toContain(first.id);
    expect(mocks.authStateAccountIds).toContain(second.id);

    emitConnection(first.id, { qr: "qr-for-first-account" });
    emitConnection(second.id, { qr: "qr-for-second-account" });
    await vi.waitFor(async () => {
      expect((await runtime.repository.getAccount(first.id))?.status).toBe("waiting_qr");
      expect((await runtime.repository.getAccount(second.id))?.status).toBe("waiting_qr");
    });
    const firstWaiting = await runtime.repository.getAccount(first.id);
    const secondWaiting = await runtime.repository.getAccount(second.id);
    expect(firstWaiting?.qrDataUrl).toBeTruthy();
    expect(secondWaiting?.qrDataUrl).toBeTruthy();
    expect(firstWaiting?.qrDataUrl).not.toBe(secondWaiting?.qrDataUrl);

    socketFor(first.id).user = { id: "12025550101:1@s.whatsapp.net" };
    socketFor(second.id).user = { id: "12025550102:1@s.whatsapp.net" };
    emitConnection(first.id, { connection: "open" });
    emitConnection(second.id, { connection: "open" });
    await vi.waitFor(async () => {
      expect((await runtime.repository.getAccount(first.id))?.status).toBe("connected");
      expect((await runtime.repository.getAccount(second.id))?.status).toBe("connected");
    });
    expect((await runtime.repository.getAccount(first.id))?.phone).toBe("+12025550101");
    expect((await runtime.repository.getAccount(second.id))?.phone).toBe("+12025550102");
    expect(runtime.providers.baileys.activeConnectionCount()).toBeGreaterThanOrEqual(2);
  });

  it("blocks the same phone number from going active on a second account, in Chinese", async () => {
    const accounts = await runtime.repository.listAccounts();
    const connected = accounts.find((account) => account.phone === "+12025550101" && account.status === "connected");
    expect(connected).toBeTruthy();

    const duplicate = await createBaileysAccount("同号重复");
    await request(runtime.app).post(`/api/v1/accounts/${duplicate.id}/connect`).expect(202);
    socketFor(duplicate.id).user = { id: "12025550101:2@s.whatsapp.net" };
    emitConnection(duplicate.id, { connection: "open" });

    await vi.waitFor(async () => {
      expect((await runtime.repository.getAccount(duplicate.id))?.status).toBe("degraded");
    });
    const blocked = await runtime.repository.getAccount(duplicate.id);
    expect(blocked?.lastError).toContain("已经在账号");
    expect(blocked?.lastError).toContain("不能两个账号同时用同一个号");
    expect(socketFor(duplicate.id).end).toHaveBeenCalled();
    // 先登录的账号不受影响，仍在线。
    expect((await runtime.repository.getAccount(connected!.id))?.status).toBe("connected");
  });

  it("serializes simultaneous same-phone logins so exactly one wins", async () => {
    const first = await createBaileysAccount("同号竞态甲");
    const second = await createBaileysAccount("同号竞态乙");
    await Promise.all([
      request(runtime.app).post(`/api/v1/accounts/${first.id}/connect`).expect(202),
      request(runtime.app).post(`/api/v1/accounts/${second.id}/connect`).expect(202)
    ]);
    socketFor(first.id).user = { id: "12025550103:1@s.whatsapp.net" };
    socketFor(second.id).user = { id: "12025550103:2@s.whatsapp.net" };
    // 同一 tick 里两个都报 open：没有同号串行锁时两个都会查不到对方、一起上线。
    emitConnection(first.id, { connection: "open" });
    emitConnection(second.id, { connection: "open" });

    await vi.waitFor(async () => {
      const statuses = [
        (await runtime.repository.getAccount(first.id))?.status,
        (await runtime.repository.getAccount(second.id))?.status
      ];
      expect(statuses.sort()).toEqual(["connected", "degraded"]);
    });
    const loserId = (await runtime.repository.getAccount(first.id))?.status === "degraded" ? first.id : second.id;
    expect((await runtime.repository.getAccount(loserId))?.lastError).toContain("不能两个账号同时用同一个号");
  });
});

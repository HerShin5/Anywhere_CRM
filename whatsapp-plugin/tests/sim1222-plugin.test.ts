import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChannelAccount, Contact, RoutingRule } from "../src/shared/types";
import { createAppRuntime, type AppRuntime } from "../src/server/app";
import { inMemoryDatabasePaths } from "./helpers/test-database";

interface Paged<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  linkedTotal?: number;
}

/**
 * 2026-12-22 全站模拟整批（插件）专项：
 * ③ 页眉已关联数与列表徽标同口径（linkedTotal）+ 来源筛选走服务端；
 * ④ 删除联系人连带会话/消息、账号不动、删不存在的 404；
 * ⑥ 线索路由真分页/搜索，旧无参数数组口径不变。
 */
describe("sim1222 plugin fixes", () => {
  let runtime: AppRuntime;
  let account: ChannelAccount;
  const now = new Date().toISOString();
  const linkedPhones = ["+8613800009001", "+8613800009002", "+8613800009003"];

  beforeAll(async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "wa-sim1222-test-"));
    runtime = await createAppRuntime({
      nodeEnv: "test",
      port: 0,
      webOrigin: "http://localhost:5173",
      databaseClient: "pglite",
      ...inMemoryDatabasePaths(directory),
      sessionMasterKey: randomBytes(32).toString("base64"),
      seedDemo: true,
      allowPrivateAiEndpoints: false
    } as const);
    account = ((await request(runtime.app).get("/api/v1/accounts").expect(200)).body as ChannelAccount[])[0];

    // 3 个已关联（crm_contacts source=anywhere_crm）+ 2 个未关联，来源各异。
    const rows = [
      ...linkedPhones.map((phone, index) => ({ name: `已关联客户${index + 1}`, phone, origin: "manual" })),
      { name: "未关联甲", phone: "+8613800009011", origin: "whatsapp_sync" },
      { name: "未关联乙", phone: "+8613800009012", origin: "inbound_message" }
    ];
    for (const row of rows) {
      await runtime.database.query(
        "INSERT INTO contacts(id,account_id,provider_contact_id,display_name,phone,source,origin,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'demo',$6,$7,$7)",
        [randomUUID(), account.id, `sim1222:${row.phone}`, row.name, row.phone, row.origin, now]
      );
    }
    for (const [index, phone] of linkedPhones.entries()) {
      await runtime.database.query(
        "INSERT INTO crm_contacts(id,phone,name,source,source_contact_id,created_at) VALUES($1,$2,$3,'anywhere_crm',$4,$5)",
        [randomUUID(), phone, `已关联客户${index + 1}`, `crm-${index + 1}`, now]
      );
    }
    // 120 条路由规则验分页（模拟千条停用规则的量级下限）。
    for (let index = 0; index < 120; index += 1) {
      await runtime.database.query(
        "INSERT INTO routing_rules(id,name,lead_type,region,preferred_account_id,fallback_account_id,priority,enabled,owner_user_id,created_at,updated_at) VALUES($1,$2,$3,$4,$5,NULL,$6,0,$7,$8,$8)",
        [
          randomUUID(),
          index === 119 ? "压测路由-深海针" : `压测路由${String(index).padStart(3, "0")}`,
          "批发",
          "欧洲",
          account.id,
          100 + index,
          account.ownerUserId,
          now
        ]
      );
    }
  }, 60_000);

  afterAll(async () => {
    await runtime.close();
  });

  it("reports linkedTotal in the same口径 as the list badge, unaffected by search", async () => {
    const page = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(page.linkedTotal).toBe(3);
    expect(page.items.filter((item) => item.crmContactSource === "anywhere_crm")).toHaveLength(3);

    const searched = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("未关联")}&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(searched.total).toBe(2);
    expect(searched.linkedTotal).toBe(3);
  });

  it("filters contacts by origin on the server", async () => {
    const manual = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=&origin=manual&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(manual.total).toBe(3);
    expect(manual.items.every((item) => item.origin === "manual")).toBe(true);
  });

  it("deletes a contact with its conversation and messages, keeping the account", async () => {
    const contactId = randomUUID();
    const conversationId = randomUUID();
    await runtime.database.query(
      "INSERT INTO contacts(id,account_id,provider_contact_id,display_name,phone,source,origin,created_at,updated_at) VALUES($1,$2,$3,'待删除联系人','+8613800009021','demo','manual',$4,$4)",
      [contactId, account.id, "sim1222:delete-me", now]
    );
    await runtime.database.query(
      "INSERT INTO conversations(id,account_id,contact_id,provider_conversation_id,unread_count,last_message_at,created_at,updated_at) VALUES($1,$2,$3,'sim1222:delete-me',0,$4,$4,$4)",
      [conversationId, account.id, contactId, now]
    );
    await runtime.database.query(
      "INSERT INTO messages(id,account_id,conversation_id,provider_message_id,direction,message_type,body,status,occurred_at,created_at) VALUES($1,$2,$3,'sim1222-msg-1','inbound','text','你好','read',$4,$4)",
      [randomUUID(), account.id, conversationId, now]
    );

    const deleted = await request(runtime.app).delete(`/api/v1/contacts/${contactId}`).expect(200);
    expect(deleted.body).toMatchObject({ deleted: true, deletedConversations: 1, deletedMessages: 1 });

    const page = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("待删除")}&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(page.total).toBe(0);
    const conversations = await runtime.database.query<{ total: number }>(
      "SELECT COUNT(*)::int AS total FROM conversations WHERE contact_id=$1",
      [contactId]
    );
    expect(Number(conversations.rows[0].total)).toBe(0);
    // 已登录账号不动。
    const accounts = (await request(runtime.app).get("/api/v1/accounts").expect(200)).body as ChannelAccount[];
    expect(accounts.some((item) => item.id === account.id)).toBe(true);
    // 再删一次 404，不假成功。
    await request(runtime.app).delete(`/api/v1/contacts/${contactId}`).expect(404);
  });

  it("pages and searches routing rules, keeping the legacy array response", async () => {
    const legacy = (await request(runtime.app).get("/api/v1/routing/rules").expect(200)).body as RoutingRule[];
    expect(Array.isArray(legacy)).toBe(true);
    expect(legacy.length).toBeGreaterThanOrEqual(120);

    const first = (await request(runtime.app)
      .get("/api/v1/routing/rules?q=&page=1&pageSize=50")
      .expect(200)).body as Paged<RoutingRule>;
    expect(first.items).toHaveLength(50);
    expect(first.total).toBe(legacy.length);
    expect(first.hasMore).toBe(true);

    const found = (await request(runtime.app)
      .get(`/api/v1/routing/rules?q=${encodeURIComponent("深海针")}&page=1&pageSize=50`)
      .expect(200)).body as Paged<RoutingRule>;
    expect(found.total).toBe(1);
    expect(found.items[0].name).toContain("深海针");
  });
});

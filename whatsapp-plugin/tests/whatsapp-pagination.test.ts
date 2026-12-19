import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChannelAccount, Contact, Conversation } from "../src/shared/types";
import { createAppRuntime, type AppRuntime } from "../src/server/app";
import { inMemoryDatabasePaths } from "./helpers/test-database";

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

const TOTAL = 1005;
const TARGET_INDEX = 1004;

describe("WhatsApp conversations/contacts server pagination search", () => {
  let runtime: AppRuntime;
  let account: ChannelAccount;

  beforeAll(async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "wa-pagination-test-"));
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

    const baseTime = Date.UTC(2026, 0, 1);
    const contacts = Array.from({ length: TOTAL }, (_, index) => ({
      id: randomUUID(),
      name: index === TARGET_INDEX ? `分页客户${index}-深海针` : `分页客户${String(index).padStart(4, "0")}`,
      phone: `+861380000${String(index).padStart(4, "0")}`,
      // 越靠前越新：目标会话排在最后，旧版 LIMIT 200 必然搜不到。
      at: new Date(baseTime + (TOTAL - index) * 60_000).toISOString()
    }));

    for (let start = 0; start < contacts.length; start += 200) {
      const batch = contacts.slice(start, start + 200);
      const contactValues = batch.map((_, i) => {
        const b = i * 9;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
      }).join(",");
      await runtime.database.query(
        `INSERT INTO contacts(id,account_id,provider_contact_id,display_name,phone,source,origin,created_at,updated_at) VALUES ${contactValues}`,
        batch.flatMap((contact) => [
          contact.id, account.id, `pagination:${contact.phone}`, contact.name, contact.phone,
          "demo", "manual", contact.at, contact.at
        ])
      );
      const conversationValues = batch.map((_, i) => {
        const b = i * 8;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
      }).join(",");
      await runtime.database.query(
        `INSERT INTO conversations(id,account_id,contact_id,provider_conversation_id,unread_count,last_message_at,created_at,updated_at) VALUES ${conversationValues}`,
        batch.flatMap((contact) => [
          randomUUID(), account.id, contact.id, `pagination:${contact.phone}`, 0, contact.at, contact.at, contact.at
        ])
      );
    }

    const target = contacts[TARGET_INDEX];
    const targetConversation = await runtime.database.query<{ id: string }>(
      "SELECT id FROM conversations WHERE contact_id=$1",
      [target.id]
    );
    await runtime.database.query(
      `INSERT INTO messages(id,account_id,conversation_id,provider_message_id,direction,message_type,body,status,occurred_at,created_at)
       VALUES($1,$2,$3,$4,'inbound','text','深海针消息关键词','read',$5,$5)`,
      [randomUUID(), account.id, targetConversation.rows[0].id, `pagination-msg-${TARGET_INDEX}`, target.at]
    );
  }, 60_000);

  afterAll(async () => {
    await runtime.close();
  });

  it("keeps the legacy array response without pagination params", async () => {
    const contacts = (await request(runtime.app).get(`/api/v1/contacts?accountId=${account.id}`).expect(200)).body as Contact[];
    const conversations = (await request(runtime.app).get(`/api/v1/conversations?accountId=${account.id}`).expect(200)).body as Conversation[];
    expect(Array.isArray(contacts)).toBe(true);
    expect(contacts).toHaveLength(200);
    expect(Array.isArray(conversations)).toBe(true);
    expect(conversations).toHaveLength(200);
  });

  it("searches contacts beyond the first 200 and returns total", async () => {
    const byName = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("深海针")}&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(byName.total).toBe(1);
    expect(byName.items[0].displayName).toContain("深海针");

    const byPhone = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("+86 138-0000-1004")}&page=1&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(byPhone.total).toBe(1);
    expect(byPhone.items[0].phone).toBe("+8613800001004");

    const lastPage = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("分页客户")}&page=21&pageSize=50`)
      .expect(200)).body as Paged<Contact>;
    expect(lastPage.total).toBe(TOTAL);
    expect(lastPage.offset).toBe(1000);
    expect(lastPage.items).toHaveLength(5);
    expect(lastPage.items.at(-1)?.displayName).toContain("深海针");
    expect(lastPage.hasMore).toBe(false);

    const byLimitOffset = (await request(runtime.app)
      .get(`/api/v1/contacts?accountId=${account.id}&q=${encodeURIComponent("分页客户")}&limit=5&offset=1000`)
      .expect(200)).body as Paged<Contact>;
    expect(byLimitOffset).toMatchObject({ total: TOTAL, limit: 5, offset: 1000, page: 201, pageSize: 5 });
    expect(byLimitOffset.items.map((item) => item.id)).toEqual(lastPage.items.map((item) => item.id));
  });

  it("searches conversations beyond the first 200 by name, phone and message body", async () => {
    for (const q of ["深海针", "+8613800001004", "深海针消息关键词"]) {
      const result = (await request(runtime.app)
        .get(`/api/v1/conversations?accountId=${account.id}&q=${encodeURIComponent(q)}&page=1&pageSize=50`)
        .expect(200)).body as Paged<Conversation>;
      expect(result.total).toBe(1);
      expect(result.items[0].contactName).toContain("深海针");
    }

    const lastPage = (await request(runtime.app)
      .get(`/api/v1/conversations?accountId=${account.id}&q=${encodeURIComponent("分页客户")}&limit=50&offset=1000`)
      .expect(200)).body as Paged<Conversation>;
    expect(lastPage.total).toBe(TOTAL);
    expect(lastPage.items).toHaveLength(5);
    expect(lastPage.hasMore).toBe(false);
  });

  it("returns total 0 for no match and escapes LIKE wildcards", async () => {
    for (const pathName of ["contacts", "conversations"]) {
      const none = (await request(runtime.app)
        .get(`/api/v1/${pathName}?accountId=${account.id}&q=${encodeURIComponent("不存在的关键词xyz")}&page=1&pageSize=50`)
        .expect(200)).body as Paged<unknown>;
      expect(none).toMatchObject({ total: 0, items: [], hasMore: false });

      const wildcard = (await request(runtime.app)
        .get(`/api/v1/${pathName}?accountId=${account.id}&q=${encodeURIComponent("%")}&page=1&pageSize=50`)
        .expect(200)).body as Paged<unknown>;
      expect(wildcard.total).toBe(0);
    }
  });
});

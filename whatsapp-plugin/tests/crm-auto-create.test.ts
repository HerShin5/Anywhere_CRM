import { describe, expect, it, vi } from "vitest";
import { CrmAutoCreateService } from "../src/server/services/crm-auto-create";
import { CrmClient } from "../src/server/services/crm-client";
import type { Contact } from "../src/shared/types";

/**
 * 入站自动建档回测：必须真建 CRM 客户，不许再只写沙盒表假成功。
 * 覆盖：开关开真建+写 anywhere_crm 关联、重复入站不重复建、
 * 旧沙盒残留不挡真建档、开关关不建、CRM 失败不假装且下条重试。
 */

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    id: "contact-1",
    accountId: "account-1",
    providerContactId: "491234567890@s.whatsapp.net",
    displayName: "Ann Weber",
    phone: "+491234567890",
    avatarUrl: null,
    source: "baileys",
    origin: "inbound_message",
    lastSeenAt: null,
    crmContactId: null,
    crmContactSource: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    ...overrides
  };
}

function makeHarness(options: { autoCreate?: boolean; sandboxRow?: boolean; crmFailsFirst?: boolean } = {}) {
  const crmRows: Array<{ id: string; phone: string; name: string; source: string; sourceContactId: string; createdAt: string }> =
    options.sandboxRow
      ? [{ id: "sandbox-1", phone: "+491234567890", name: "Ann Weber", source: "baileys", sourceContactId: "contact-1", createdAt: "2026-12-16T00:00:00.000Z" }]
      : [];
  const audits: Array<{ action: string; result: string }> = [];
  const repository = {
    getAccount: vi.fn(async () => ({ id: "account-1", ownerUserId: "owner-1" })),
    getTranslationPreference: vi.fn(async () => ({ crmAutoCreate: options.autoCreate ?? true })),
    listCrmContacts: vi.fn(async () => [...crmRows]),
    upsertExternalCrmContact: vi.fn(async (contactId: string, input: { id: string; name: string; phone: string }) => {
      const row = { id: "crm-row-1", phone: input.phone, name: input.name, source: "anywhere_crm", sourceContactId: input.id, createdAt: "2026-12-17T00:00:00.000Z" };
      const index = crmRows.findIndex((item) => item.phone === input.phone);
      if (index >= 0) crmRows[index] = row; else crmRows.push(row);
      return row;
    }),
    audit: vi.fn(async (action: string, _t: string, _id: string, result: string) => { audits.push({ action, result }); })
  };
  const customers: Array<{ id: string; company: string; whatsapp: string }> = [];
  let failNext = options.crmFailsFirst ?? false;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (failNext) { failNext = false; throw new Error("ECONNREFUSED"); }
    const url = new URL(String(input));
    if (url.pathname === "/api/customers" && (!init?.method || init.method === "GET")) {
      return new Response(JSON.stringify({ customers }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/api/customers" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { company: string; whatsapp: string };
      const customer = { id: `cust-${customers.length + 1}`, company: body.company, whatsapp: body.whatsapp };
      customers.push(customer);
      return new Response(JSON.stringify({ customer }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const crmClient = new CrmClient({ baseUrl: "http://crm.local", pluginTokenSecret: "test-secret", fetchImpl });
  const published: Array<{ event: string }> = [];
  const realtime = { publish: (event: string) => { published.push({ event }); } };
  const service = new CrmAutoCreateService(repository as never, crmClient, realtime as never);
  return { service, repository, customers, crmRows, audits, published };
}

describe("入站自动建档真建 CRM 客户", () => {
  it("开关开：新号码入站真建客户并写 anywhere_crm 关联，重复入站不重复建", async () => {
    const h = makeHarness();
    await h.service.handleInbound("account-1", makeContact());
    expect(h.customers).toHaveLength(1);
    expect(h.customers[0]).toMatchObject({ company: "Ann Weber", whatsapp: "+491234567890" });
    expect(h.crmRows).toEqual([expect.objectContaining({ source: "anywhere_crm", sourceContactId: "cust-1" })]);
    expect(h.audits).toContainEqual({ action: "crm.auto_create", result: "success" });

    await h.service.handleInbound("account-1", makeContact());
    expect(h.customers).toHaveLength(1);
    expect(h.repository.upsertExternalCrmContact).toHaveBeenCalledTimes(1);
  });

  it("旧沙盒残留不挡真建档，升级为 anywhere_crm", async () => {
    const h = makeHarness({ sandboxRow: true });
    await h.service.handleInbound("account-1", makeContact({ crmContactId: "sandbox-1", crmContactSource: "baileys" }));
    expect(h.customers).toHaveLength(1);
    expect(h.crmRows[0].source).toBe("anywhere_crm");
  });

  it("开关关：不建客户", async () => {
    const h = makeHarness({ autoCreate: false });
    await h.service.handleInbound("account-1", makeContact());
    expect(h.customers).toHaveLength(0);
    expect(h.crmRows).toHaveLength(0);
  });

  it("CRM 失败：不写关联不假装成功，下一条入站重试成功", async () => {
    const h = makeHarness({ crmFailsFirst: true });
    await h.service.handleInbound("account-1", makeContact());
    expect(h.customers).toHaveLength(0);
    expect(h.crmRows).toHaveLength(0);
    expect(h.audits).toContainEqual({ action: "crm.auto_create", result: "failed" });
    expect(h.published.map((item) => item.event)).toContain("provider.event.failed");

    await h.service.handleInbound("account-1", makeContact());
    expect(h.customers).toHaveLength(1);
    expect(h.crmRows[0].source).toBe("anywhere_crm");
  });

  it("并发同号码入站只建一次", async () => {
    const h = makeHarness();
    await Promise.all([
      h.service.handleInbound("account-1", makeContact()),
      h.service.handleInbound("account-1", makeContact({ id: "contact-2", accountId: "account-2" }))
    ]);
    expect(h.customers).toHaveLength(1);
  });
});

/**
 * 止血第 1 件回归：13 类原只存内存集合 + 三个 Map 模块的落库往返。
 *
 * 用假 DB（内存 Map 模拟表）验证 persist -> load 后数据原样回来，
 * 不连任何真实数据库。覆盖：
 * 1) 13 类逐类往返（含大文本、数组、嵌套对象）；
 * 2) webhookUrl / webhookSecret 不进 payload 明文、加密列可解密回填；
 * 3) 建表 SQL 幂等（IF NOT EXISTS，可重复执行）；
 * 4) 全表重写语义：删掉一条再 persist，load 后确实没了；
 * 5) module_state_records：启动灌回、write-through、删除同步。
 */
import assert from "node:assert/strict";
import {
  MEMORY_COLLECTIONS,
  ensureMemoryCollectionsSchema,
  loadMemoryCollection,
  memoryCollectionDef,
  persistMemoryCollection
} from "./memory-collections-persistence.js";
import {
  flushModuleStateWrites,
  initModuleStatePersistence
} from "./module-state-persistence.js";
import {
  createAutoSearchConfig,
  deleteAutoSearchConfig,
  listAutoSearchConfigs
} from "./auto-search-service.js";
import {
  createFileCategory,
  deleteFileCategory,
  listFileCategories
} from "./file-center-service.js";
import type { SessionUser } from "./types.js";

// ── 假 DB ──────────────────────────────────────────────────────────
type Row = Record<string, unknown>;

class FakeDb {
  tables = new Map<string, Map<string, Row>>();
  createdTables: string[] = [];

  private table(name: string): Map<string, Row> {
    let existing = this.tables.get(name);
    if (!existing) {
      existing = new Map();
      this.tables.set(name, existing);
    }
    return existing;
  }

  async query(sql: string, params: unknown[] = []): Promise<unknown> {
    const normalized = sql.replace(/\s+/g, " ").trim();
    let match = normalized.match(/^CREATE TABLE IF NOT EXISTS (\w+)/);
    if (match) {
      this.createdTables.push(match[1]);
      this.table(match[1]);
      return [[], []];
    }
    match = normalized.match(/^DELETE FROM (\w+)$/);
    if (match) {
      this.table(match[1]).clear();
      return [[], []];
    }
    match = normalized.match(
      /^DELETE FROM module_state_records WHERE collection = \? AND record_id = \?$/
    );
    if (match) {
      this.table("module_state_records").delete(
        `${params[0]}|${params[1]}`
      );
      return [[], []];
    }
    match = normalized.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES (.+)$/);
    if (match && match[1] !== "module_state_records") {
      const [, tableName, columnsRaw, valuesRaw] = match;
      const columns = columnsRaw.split(",").map((c) => c.trim());
      const rowCount = (valuesRaw.match(/\(\?/g) || []).length;
      for (let i = 0; i < rowCount; i += 1) {
        const row: Row = {};
        columns.forEach((column, index) => {
          row[column] = params[i * columns.length + index];
        });
        this.table(tableName).set(String(row.id), row);
      }
      return [[], []];
    }
    if (normalized.startsWith("INSERT INTO module_state_records")) {
      const [collection, recordId, teamId, payloadJson, updatedAt] = params;
      this.table("module_state_records").set(`${collection}|${recordId}`, {
        collection,
        record_id: recordId,
        team_id: teamId,
        payload_json: payloadJson,
        updated_at: updatedAt
      });
      return [[], []];
    }
    match = normalized.match(
      /^SELECT .* FROM module_state_records WHERE collection = \?/
    );
    if (match) {
      const rows = [...this.table("module_state_records").values()].filter(
        (row) => row.collection === params[0]
      );
      return [rows, []];
    }
    match = normalized.match(/^SELECT .* FROM (\w+) ORDER BY/);
    if (match) {
      return [[...this.table(match[1]).values()], []];
    }
    throw new Error(`FakeDb 不认识的 SQL: ${normalized.slice(0, 120)}`);
  }
}

const now = "2026-12-11T06:00:00.000Z";
const samples: Record<string, Array<Record<string, unknown>>> = {
  teams: [
    {
      id: "team_test_1",
      name: "测试团队",
      description: "止血测试",
      leaderId: "u_1",
      status: "active",
      createdBy: "u_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  dailyReportPushConfigs: [
    {
      id: "pushcfg_test_1",
      teamId: "team_test_1",
      channel: "feishu",
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/SECRET-TOKEN-123",
      enabled: true,
      pushTime: "18:30",
      createdBy: "u_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  translationHistory: [
    {
      id: "tr_1",
      teamId: "team_test_1",
      ownerId: "u_1",
      channel: "whatsapp",
      customerId: "c_1",
      originalText: "你好，请问价格多少？".repeat(50),
      translatedText: "Hello, what is the price?".repeat(50),
      sourceLanguage: "zh",
      targetLanguage: "en",
      syncedToCustomer: true,
      createdAt: now
    }
  ],
  translationPreferences: [
    {
      id: "tp_1",
      teamId: "team_test_1",
      customerId: "c_1",
      preferredLanguage: "es",
      autoTranslate: true,
      updatedAt: now,
      updatedBy: "u_1"
    }
  ],
  mailTemplates: [
    {
      id: "mt_1",
      name: "开发信模板",
      category: "development",
      language: "EN",
      subject: "Hello {{company}}",
      body: "Dear {{contact}},\n".repeat(100),
      variables: ["company", "contact"],
      usageCount: 3,
      ownerId: "u_1",
      teamId: "team_test_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  emailClickEvents: [
    {
      id: "click_1",
      messageId: "msg_1",
      teamId: "team_test_1",
      ownerId: "u_1",
      clickedAt: now,
      targetUrl: "https://example.com/product",
      userAgent: "Mozilla/5.0",
      deviceType: "desktop",
      deviceName: "Windows PC",
      browser: "Chrome",
      mailClient: "Gmail",
      ipAddress: "203.0.113.10"
    }
  ],
  mcpApiKeys: [
    {
      id: "key_1",
      teamId: "team_test_1",
      userId: "u_1",
      name: "Codex CLI",
      keyHash: "scrypt$16384$8$1$c2FsdA==$aGFzaA==",
      keyPrefix: "gj_mcp_abcde",
      scopes: ["crm:read"],
      createdAt: now,
      authVersion: 2
    }
  ],
  mcpToolCallLogs: [
    {
      id: "log_1",
      teamId: "team_test_1",
      userId: "u_1",
      keyId: "key_1",
      toolName: "search_customers",
      ok: true,
      durationMs: 42,
      createdAt: now
    }
  ],
  independentSites: [
    {
      id: "site_1",
      name: "测试独立站",
      slug: "test-site",
      customDomain: "",
      template: "modern",
      language: "EN",
      description: "desc",
      contactEmail: "a@example.com",
      whatsapp: "+86 13800000000",
      status: "published",
      productIds: ["p_1", "p_2"],
      publicKey: "pub_test",
      webhookSecret: "whsec_TEST_SECRET_456",
      inquiryEnabled: true,
      analyticsEnabled: true,
      ownerId: "u_1",
      teamId: "team_test_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  sitePages: [
    {
      id: "page_1",
      siteId: "site_1",
      productId: "p_1",
      kind: "product",
      title: "Product",
      seoTitle: "SEO",
      seoDescription: "desc",
      bodyText: "正文".repeat(500),
      keywords: ["a", "b"],
      teamId: "team_test_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  siteInquiries: [
    {
      id: "inq_1",
      siteId: "site_1",
      name: "Buyer",
      company: "Buyer Co",
      email: "buyer@example.com",
      phone: "",
      country: "US",
      productId: "p_1",
      message: "Please quote",
      quantity: 100,
      status: "new",
      convertedLeadId: "",
      visitorHash: "hash1",
      teamId: "team_test_1",
      createdAt: now,
      updatedAt: now
    }
  ],
  siteVisits: [
    {
      id: "visit_1",
      siteId: "site_1",
      action: "page_view",
      productId: "",
      path: "/",
      visitorHash: "hash1",
      country: "US",
      inquiryId: "",
      teamId: "team_test_1",
      createdAt: now
    }
  ],
  siteOrderSyncs: [
    {
      id: "sync_1",
      siteId: "site_1",
      externalOrderId: "EXT-1",
      orderId: "order_1",
      buyerCompany: "Buyer Co",
      buyerEmail: "buyer@example.com",
      amount: 1234.5,
      currency: "USD",
      status: "synced",
      errorMessage: "",
      teamId: "team_test_1",
      createdAt: now,
      updatedAt: now
    }
  ]
};

async function main() {
  assert.equal(MEMORY_COLLECTIONS.length, 13, "必须是 13 类集合");
  const db = new FakeDb();

  // 建表幂等：跑两遍不报错、表齐全
  await ensureMemoryCollectionsSchema(db);
  await ensureMemoryCollectionsSchema(db);
  for (const def of MEMORY_COLLECTIONS) {
    assert.ok(db.tables.has(def.table), `缺表 ${def.table}`);
  }

  // 逐类 persist -> load 往返
  for (const def of MEMORY_COLLECTIONS) {
    const items = samples[def.storeKey];
    assert.ok(items, `缺样本 ${def.storeKey}`);
    await persistMemoryCollection(db, def, items);
    const loaded = await loadMemoryCollection(db, def);
    assert.deepEqual(
      loaded,
      items,
      `${def.storeKey} 往返后数据不一致（重启会丢/变形）`
    );
  }

  // 密钥不进 payload 明文
  const pushRow = [...db.tables.get("daily_report_push_configs")!.values()][0];
  assert.ok(
    !String(pushRow.payload_json).includes("SECRET-TOKEN-123"),
    "webhookUrl 明文进了 payload_json"
  );
  assert.ok(
    String(pushRow.secret_encrypted).startsWith("store-secret-v1."),
    "webhookUrl 应加密存 secret_encrypted"
  );
  const siteRow = [...db.tables.get("independent_sites")!.values()][0];
  assert.ok(
    !String(siteRow.payload_json).includes("whsec_TEST_SECRET_456"),
    "webhookSecret 明文进了 payload_json"
  );
  assert.ok(
    String(siteRow.secret_encrypted).startsWith("store-secret-v1."),
    "webhookSecret 应加密存 secret_encrypted"
  );

  // 删除同步：全表重写后删掉的记录 load 不回来
  const teamsDef = memoryCollectionDef("teams");
  await persistMemoryCollection(db, teamsDef, []);
  assert.deepEqual(await loadMemoryCollection(db, teamsDef), []);

  // ── module_state_records：启动灌回 + write-through + 删除 ──────
  const moduleDb = new FakeDb();
  // 预置一条"上次运行"留下的搜客配置，模拟重启灌回
  moduleDb.tables.set(
    "module_state_records",
    new Map([
      [
        "auto_search_configs|asc_seeded",
        {
          collection: "auto_search_configs",
          record_id: "asc_seeded",
          team_id: "team_test_1",
          payload_json: JSON.stringify({
            id: "asc_seeded",
            teamId: "team_test_1",
            ownerId: "u_1",
            name: "重启前配置",
            industry: "auto_parts",
            regions: ["Dubai"],
            keywords: ["distributor"],
            sources: ["google_maps"],
            limitPerRun: 20,
            intervalHours: 24,
            autoSyncToCrm: true,
            status: "active",
            createdAt: now,
            updatedAt: now
          }),
          updated_at: now
        }
      ]
    ])
  );
  await initModuleStatePersistence(moduleDb);
  const seeded = listAutoSearchConfigs("team_test_1");
  assert.ok(
    seeded.some((config) => config.id === "asc_seeded"),
    "重启后搜客配置没有灌回 Map"
  );

  const user = {
    id: "u_1",
    name: "测试用户",
    email: "u1@example.com",
    role: "admin",
    teamId: "team_test_1",
    authVersion: 1
  } as SessionUser;

  const config = createAutoSearchConfig(
    {
      name: "新配置",
      industry: "machinery",
      regions: ["India"],
      keywords: ["importer"],
      sources: ["ai_web_search"],
      limitPerRun: 10,
      intervalHours: 12,
      autoSyncToCrm: false
    },
    user
  );
  const category = createFileCategory(
    { name: "合同", category: "contract" },
    user
  );
  await flushModuleStateWrites();
  const moduleRows = moduleDb.tables.get("module_state_records")!;
  assert.ok(
    moduleRows.has(`auto_search_configs|${config.id}`),
    "搜客配置没有 write-through 落库"
  );
  assert.ok(
    moduleRows.has(`file_center_categories|${category.id}`),
    "文件分类没有 write-through 落库"
  );
  assert.ok(
    listFileCategories("team_test_1").some((item) => item.id === category.id)
  );

  assert.equal(deleteAutoSearchConfig(config.id, "team_test_1"), true);
  assert.equal(deleteFileCategory(category.id, "team_test_1"), true);
  await flushModuleStateWrites();
  assert.ok(
    !moduleRows.has(`auto_search_configs|${config.id}`),
    "搜客配置删除没有同步 DB（重启会复活）"
  );
  assert.ok(
    !moduleRows.has(`file_center_categories|${category.id}`),
    "文件分类删除没有同步 DB（重启会复活）"
  );

  console.log(
    "memory-collections-persistence-test: 13 类往返 + 密钥加密 + 删除同步 + module_state 灌回/write-through 全过"
  );
}

await main();

import assert from "node:assert/strict";
import { aiGenerateLeads } from "./ai-model-runtime.js";
import { publicUser, signToken } from "./auth.js";
import { LEAD_PROVIDERS } from "./lead-providers.js";
import { defineProvider, type LeadProvider } from "./provider-contract.js";
import {
  filterCountryMismatched,
  filterIrrelevant,
  judgeRelevance,
  normalizeCountryCode
} from "./prospect-search-accuracy.js";
import { getStore } from "./store.js";
import type { AiModelConfig, ProviderCatalogItem, User } from "./types.js";

// --- 国家归一化：旧别名表缺泰国/阿联酋等，目标与 ISO 代码对不上会误杀 ---
assert.equal(normalizeCountryCode("泰国"), "TH");
assert.equal(normalizeCountryCode("Thailand"), "TH");
assert.equal(normalizeCountryCode("TH"), "TH");
assert.equal(normalizeCountryCode("阿联酋"), "AE");
assert.equal(normalizeCountryCode("United Arab Emirates"), "AE");
assert.equal(normalizeCountryCode("us_de"), "US");
assert.equal(normalizeCountryCode("ca_bc"), "CA");
assert.equal(normalizeCountryCode("Korea, Republic of"), "KR");
assert.equal(normalizeCountryCode("Viet Nam"), "VN");
assert.equal(normalizeCountryCode("Russian Federation"), "RU");
assert.equal(normalizeCountryCode("德国"), "DE");
assert.equal(normalizeCountryCode("未知"), "");
assert.equal(normalizeCountryCode("待核实"), "");
assert.equal(normalizeCountryCode(""), "");

// --- 国家过滤 ---
{
  const items = [
    { company: "Thai Pump", country: "TH" },
    { company: "German Pump", country: "Germany" },
    { company: "Unknown Pump", country: "未知" }
  ];
  const filtered = filterCountryMismatched(items, "泰国");
  assert.deepEqual(filtered.opportunities.map((item) => item.company), ["Thai Pump", "Unknown Pump"]);
  assert.equal(filtered.skipped.length, 1);
  // 目标填城市名认不出国家时不限制，不能把候选全误杀
  assert.equal(filterCountryMismatched(items, "曼谷").opportunities.length, 3);
  assert.equal(filterCountryMismatched(items, "Global").opportunities.length, 3);
  assert.equal(filterCountryMismatched(items, "").opportunities.length, 3);
}

// --- 相关性过滤 ---
const pumpQuery = {
  productKeywords: "industrial pump",
  industry: "water treatment",
  excludeKeywords: "rental"
};
assert.equal(judgeRelevance(
  { company: "Berlin Pump GmbH", business: "Industrial pump distributor" },
  pumpQuery
).relevant, true);
assert.equal(judgeRelevance(
  { company: "Berlin Bakery GmbH", business: "法人实体 / 待核实业务", description: "GLEIF 公开法人实体" },
  pumpQuery
).relevant, false, "注册库无关实体必须被过滤");
// business 是查询回声不算证据
assert.equal(judgeRelevance(
  { company: "Random Holdings", business: "industrial pump", description: "公开实体" },
  pumpQuery
).relevant, false, "查询回声不能冒充相关业务");
// 排除词命中即剔，即使产品相关
assert.equal(judgeRelevance(
  { company: "Pump Rental Co", business: "industrial pump rental" },
  pumpQuery
).relevant, false);
// 复数/词形变化
assert.equal(judgeRelevance(
  { company: "Pumps World", business: "water pumps" },
  { productKeywords: "pump" }
).relevant, true);
// 跨语言无法判断不误杀
assert.equal(judgeRelevance(
  { company: "Berlin Auto Parts", business: "auto parts distributor" },
  { productKeywords: "汽车配件" }
).relevant, true);
// 精确标识命中放行
assert.equal(judgeRelevance(
  { company: "Some Entity", business: "法人实体", providerRecordId: "5493006KMX84FGW5LR10" },
  { productKeywords: "5493006KMX84FGW5LR10" }
).relevant, true);
// 非企业实体
assert.equal(judgeRelevance(
  { company: "Pump Village", description: "village in Poland" },
  { productKeywords: "lighting" }
).relevant, false);
// 排除域名
assert.equal(judgeRelevance(
  { company: "Pump Co", business: "industrial pump", website: "https://spam.example.com" },
  { productKeywords: "pump", exclusionDomains: ["example.com"] }
).relevant, false);
{
  const filtered = filterIrrelevant([
    { company: "Pump A", business: "industrial pump" },
    { company: "Bakery B", business: "bread" }
  ], pumpQuery);
  assert.equal(filtered.opportunities.length, 1);
  assert.equal(filtered.skipped.length, 1);
}

// --- AI 搜客国家/业务来源：没给就标未知，不能拿目标国家/查询词冒充 ---
{
  const config: AiModelConfig = {
    id: "accuracy_ai",
    provider: "compatible",
    protocol: "openai-compatible",
    name: "Test",
    baseUrl: "https://model.example/v1/chat/completions",
    model: "custom",
    apiKey: "test-only",
    enabled: true,
    temperature: 0.1,
    useLeadFinder: true,
    useWebsiteParse: true,
    useScoring: true,
    useEmailDraft: true,
    useExam: false,
    ownerId: "owner",
    teamId: "team",
    updatedAt: "2026-12-14T00:00:00.000Z"
  };
  const leads = await aiGenerateLeads({
    goal: "find pump distributors",
    productKeywords: "industrial pump",
    countries: "Germany",
    industry: "water treatment",
    customerType: "distributor",
    excludeKeywords: "",
    limit: 5
  }, config, async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          companies: [
            { company: "No Country Pump", website: "", country: "", business: "", description: "pump distributor" },
            { company: "Thai Pump", website: "", country: "Thailand", business: "pump distributor", description: "" }
          ]
        })
      }
    }]
  }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(leads[0]?.country, "未知", "AI 没给国家不能填目标国家 Germany");
  assert.equal(leads[0]?.business, "待核实业务", "AI 没给业务不能填查询词");
  assert.ok(!leads[0]?.matchedFields?.includes("country"));
  assert.equal(leads[1]?.country, "Thailand");
}

// --- 端到端：/api/lead-finder/search 相关性+国家+计数对账 ---
const store = getStore();
const teamId = "prospect-accuracy-team";
const ownerId = "prospect-accuracy-owner";
const providerId = "accuracy_fixture";
const now = "2026-12-14T00:00:00.000Z";
const user: User = {
  id: ownerId,
  name: "Accuracy Owner",
  email: "accuracy@example.test",
  password: "test-only",
  role: "super_admin",
  teamId,
  avatar: "AC",
  status: "active",
  authVersion: 1
};
const fixtureRecords = [
  { company: "Relevant Pump GmbH", country: "DE", business: "Industrial pump distributor", website: "https://relevant-pump.example" },
  { company: "Irrelevant Bakery GmbH", country: "DE", business: "Bread and pastry", website: "https://bakery.example" },
  { company: "Thai Pump Co", country: "TH", business: "Industrial pump distributor", website: "https://thai-pump.example" },
  { company: "Pump Rental GmbH", country: "Germany", business: "Industrial pump rental", website: "https://pump-rental.example" }
];
const provider: LeadProvider = defineProvider({
  id: providerId,
  name: "Accuracy Fixture",
  tier: "free",
  category: "web",
  requiresKey: false,
  capabilities: ["web"],
  docsUrl: "",
  keyHint: "",
  defaultBaseUrl: "https://fixture.example",
  costNote: "test only",
  networkPolicy: { allowedHosts: ["fixture.example"], allowedPathPrefixes: ["/"], allowedMethods: ["GET"] },
  async search() {
    return {
      records: fixtureRecords.map((record, index) => ({
        company: record.company,
        country: record.country,
        business: record.business,
        officialWebsite: record.website,
        sourceUrl: `https://fixture.example/${index}`,
        contact: "待维护",
        contactInfo: "",
        description: record.business,
        confidence: 70,
        providerRecordId: `accuracy-${index}`,
        recordType: "discovery_page" as const,
        evidenceSummary: record.business,
        matchedFields: ["company", "officialWebsite", "country", "business"]
      })),
      rawCount: fixtureRecords.length,
      exhausted: true
    };
  },
  async health() {
    return { ok: true, message: "ok" };
  }
});
const catalog: ProviderCatalogItem = {
  id: `provider_${providerId}`,
  code: providerId,
  name: provider.name,
  category: "web",
  sourceLevel: "public_web",
  accessMode: "api",
  baseUrl: provider.defaultBaseUrl || "",
  officialDocsUrl: "",
  capabilities: ["web"],
  allowedFields: [
    "company", "officialWebsite", "country", "business", "contact",
    "contactInfo", "description", "providerRecordId", "sourceUrl",
    "recordType", "evidenceSummary", "matchedFields"
  ],
  fieldAuthority: { company: "discovery", officialWebsite: "discovery", country: "discovery" },
  licensePolicy: { tier: "free", requiresKey: false },
  defaultRatePolicy: {},
  retentionPolicy: { mode: "provider_terms" },
  status: "active",
  version: "accuracy-test-v1",
  reviewedAt: now,
  createdAt: now,
  updatedAt: now
};
const snapshots = {
  users: structuredClone(store.users),
  opportunities: structuredClone(store.websiteOpportunities),
  catalog: structuredClone(store.providerCatalog)
};
const originalPersist = store.persist;
const originalPersistProspectCandidates = store.persistProspectCandidates;
const providerStartIndex = LEAD_PROVIDERS.length;
try {
  store.persist = async () => undefined;
  store.persistProspectCandidates = async () => undefined;
  store.users.push(user);
  store.providerCatalog.push(catalog);
  LEAD_PROVIDERS.push(provider);
  const { app } = await import("./server.js");
  const server = app.listen(0);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot start accuracy test server");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/lead-finder/search`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${signToken(publicUser(user))}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        goal: "Find German pump distributors",
        productKeywords: "industrial pump",
        countries: "Germany",
        customerType: "Distributor",
        excludeKeywords: "rental",
        sources: [providerId],
        limit: 10
      })
    });
    const json = await response.json() as Record<string, any>;
    assert.equal(response.status, 200, JSON.stringify(json));
    assert.deepEqual(
      (json.opportunities || []).map((item: any) => item.company),
      ["Relevant Pump GmbH"],
      JSON.stringify(json)
    );
    const stats = json.incrementalStats;
    assert.equal(stats.rawCount, 4);
    assert.equal(stats.returnedCount, 1);
    assert.equal(stats.countryFilteredCount, 1, "泰国候选国家不符");
    assert.equal(stats.relevanceFilteredCount, 2, "面包房不相关 + 租赁命中排除词");
    assert.equal(stats.existingFilteredCount, 0);
    assert.equal(stats.truncatedCount, 0);
    assert.equal(
      stats.rawCount,
      stats.returnedCount + stats.deduplicatedCount + stats.countryFilteredCount
        + stats.relevanceFilteredCount + stats.existingFilteredCount
        + stats.truncatedCount + stats.poolMergedCount,
      "计数必须对账"
    );
    const stat = (json.sourceStats || []).find((item: any) => item.id === providerId);
    assert.equal(stat.count, 4, "sourceStats.count 是原始返回数");
    assert.equal(stat.retainedCount, 1, "retainedCount 是实际入池数");
    assert.deepEqual(json.providersUsed, [providerId]);
  } finally {
    server.close();
  }
} finally {
  store.persist = originalPersist;
  store.persistProspectCandidates = originalPersistProspectCandidates;
  store.users.splice(0, store.users.length, ...snapshots.users);
  store.websiteOpportunities.splice(0, store.websiteOpportunities.length, ...snapshots.opportunities);
  store.providerCatalog.splice(0, store.providerCatalog.length, ...snapshots.catalog);
  LEAD_PROVIDERS.splice(providerStartIndex);
}

console.log(JSON.stringify({ ok: true, scope: "prospect-search-accuracy" }, null, 2));

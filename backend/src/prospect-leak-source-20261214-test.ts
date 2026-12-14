import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { publicUser, signToken } from "./auth.js";
import { LEAD_PROVIDERS, getProvider } from "./lead-providers.js";
import { ProspectCandidatePipeline } from "./prospect-candidate-pipeline.js";
import {
  filterIrrelevant,
  judgeRelevance
} from "./prospect-search-accuracy.js";
import {
  PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
  appendProspectSourceRawBatch,
  prospectProviderRawArtifactHash,
  type ProspectProviderSourceRecordInput
} from "./prospect-source-raw.js";
import { defineProvider, type LeadProvider } from "./provider-contract.js";
import { getStore } from "./store.js";
import type { ProviderCatalogItem, User } from "./types.js";

// ---------------------------------------------------------------------------
// 真因回归：搜德国越野车改装件经销商，Taiwan 贸协 / Instagram / Scribd
// 此前因「跨语言一刀切放行 + 平台无拦截」漏放。虚拟数据，不碰真实记录。
// ---------------------------------------------------------------------------
const zhOffroadQuery = { productKeywords: "越野车改装件", customerTypes: "经销商" };
const enOffroadQuery = { productKeywords: "off-road accessories", customerTypes: "distributor" };

for (const query of [zhOffroadQuery, enOffroadQuery]) {
  assert.equal(judgeRelevance(
    { company: "Instagram", business: "Photo sharing", website: "https://www.instagram.com/somepage" },
    query
  ).relevant, false, "Instagram 平台页不能当候选公司");
  assert.equal(judgeRelevance(
    { company: "Scribd", business: "Off-road accessories catalog document", website: "https://www.scribd.com/document/123" },
    query
  ).relevant, false, "Scribd 文档站即使标题含产品词也不能当候选公司");
  assert.equal(judgeRelevance(
    { company: "Taiwan External Trade Development Council", business: "Trade promotion", website: "https://www.taitra.org.tw" },
    query
  ).relevant, false, "Taiwan 贸协是贸促机构不是买家");
  assert.equal(judgeRelevance(
    { company: "台湾外贸协会", business: "贸易推广", website: "https://www.taiwantrade.com" },
    query
  ).relevant, false, "中文贸协名同样拦截");
}

// 跨语言真实公司不误杀：德文/英文/中文业务描述都能对上。
assert.equal(judgeRelevance(
  { company: "Müller GmbH", business: "Geländewagen Zubehör Händler", website: "https://mueller-offroad.example" },
  zhOffroadQuery
).relevant, true, "德文越野配件商家不能被中文查询误杀");
assert.equal(judgeRelevance(
  { company: "Berlin Offroad GmbH", business: "Off-road accessories distributor" },
  zhOffroadQuery
).relevant, true, "英文越野配件经销商不能被中文查询误杀");
assert.equal(judgeRelevance(
  { company: "深圳越野改装配件有限公司", business: "越野改装配件批发" },
  enOffroadQuery
).relevant, true, "中文越野配件公司不能被英文查询误杀");
assert.equal(judgeRelevance(
  { company: "Berlin Bakery GmbH", business: "Bread and pastry" },
  { productKeywords: "汽车配件" }
).relevant, false, "中文查询下英文面包房必须剔除，不再整片放行");
// 词表覆盖不到的脚本不误杀。
assert.equal(judgeRelevance(
  { company: "東京自動車部品株式会社", business: "自動車部品の卸売" },
  zhOffroadQuery
).relevant, true, "日文候选无法判断时不误杀");

// 无网址 + 标题无关拦截：文章标题蹭摘要查询词不能入池（复查漏放原样）。
assert.equal(judgeRelevance(
  {
    company: "双路并行各显其能",
    description: "本文介绍 auto accessories 行业的双路并行策略，off-road accessories 市场观察"
  },
  { productKeywords: "auto accessories" }
).relevant, false, "无网址且标题无关、仅摘要蹭词必须拦截");
assert.equal(judgeRelevance(
  {
    company: "双路并行各显其能",
    business: "auto accessories",
    description: "off-road accessories 市场观察与渠道分析报告全文"
  },
  enOffroadQuery
).relevant, false, "business 是查询回声时同样拦截");
// 不误杀：无网址但标题含产品词 / business 是真实业务描述含强词。
assert.equal(judgeRelevance(
  { company: "Offroad Accessories LLC", description: "Wholesale catalog" },
  enOffroadQuery
).relevant, true, "无网址但标题含产品词不误杀");
assert.equal(judgeRelevance(
  {
    company: "ABC Trading LLC",
    business: "Importer of off-road accessories and 4x4 parts since 2009"
  },
  enOffroadQuery
).relevant, true, "无网址但 business 真实描述含强词不误杀");
assert.equal(judgeRelevance(
  {
    company: "双路并行各显其能",
    description: "off-road accessories 市场观察",
    website: "https://example-auto.example/article"
  },
  enOffroadQuery
).relevant, true, "有网址时不走无网址标题拦截（靠域名/平台规则另行判断）");
// business 是文章摘要的复制（与 description/evidence 同文）不算业务证明，
// 哪怕摘要里有真实业务句式和强词；结构化 business 与摘要不同才算。
assert.equal(judgeRelevance(
  {
    company: "双路并行各显其能",
    business: "Importer of auto accessories and 4x4 parts since 2009, market analysis",
    description: "Importer of auto accessories and 4x4 parts since 2009, market analysis and channel report",
    evidenceSummary: "Importer of auto accessories and 4x4 parts since 2009, market analysis"
  },
  { productKeywords: "auto accessories" }
).relevant, false, "business 与摘要同文时不算业务证明");

// 真实字段专项：web 搜索源（AnySearch/Serper 共用 webResultToLead）
// 返回的文章摘要只能进 description/evidenceSummary，business 必须是
// 「待核实业务」，matchedFields 不得谎报 business。
{
  const articleSnippet = "Importer of auto accessories and 4x4 parts since 2009, dual-channel market analysis.";
  const query = {
    goal: "寻找汽车配件经销商",
    productKeywords: ["auto accessories"],
    countries: ["Germany"],
    industries: ["auto parts"],
    customerTypes: ["distributor"],
    excludeKeywords: [] as string[],
    limit: 10
  };
  const anysearch = getProvider("anysearch");
  assert.ok(anysearch?.search, "AnySearch provider must be registered");
  const anyPage = await anysearch.search(
    { query, cursor: "" },
    { apiKey: "test-key" },
    {
      http: {
        async fetch() {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              results: [{
                title: "双路并行各显其能",
                url: "https://example-media.example/article/dual-channel",
                snippet: articleSnippet,
                score: 0.7
              }],
              metadata: { total_results: 1 }
            }
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    }
  );
  assert.equal(anyPage.records.length, 1);
  const anyRecord = anyPage.records[0]!;
  assert.equal(anyRecord.business, "待核实业务", "AnySearch 摘要不能填进 business");
  assert.match(anyRecord.description || "", /Importer of auto accessories/u, "摘要保留在 description 供核实");
  assert.match(anyRecord.evidenceSummary || "", /Importer of auto accessories/u);
  assert.ok(!(anyRecord.matchedFields || []).includes("business"), "matchedFields 不得谎报 business");
  // 下游若无官网域名佐证，这条文章记录靠摘要蹭词不能入池。
  assert.equal(judgeRelevance(
    {
      company: anyRecord.company,
      business: anyRecord.business,
      description: anyRecord.description,
      evidenceSummary: anyRecord.evidenceSummary
    },
    { productKeywords: "auto accessories" }
  ).relevant, false, "文章摘要不算业务证明，无网址标题无关必须拦截");

  const serper = getProvider("serper");
  assert.ok(serper?.search, "Serper provider must be registered");
  const serperPage = await serper.search(
    { query, cursor: "" },
    { apiKey: "test-key" },
    {
      http: {
        async fetch() {
          return new Response(JSON.stringify({
            organic: [{
              title: "Berlin Auto Accessories GmbH - Wholesale",
              link: "https://berlin-auto.example/products",
              snippet: "Wholesale auto accessories distributor in Berlin since 2009."
            }]
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    }
  );
  assert.equal(serperPage.records.length, 1);
  assert.equal(serperPage.records[0]?.business, "待核实业务", "Serper 摘要同样不能填进 business");
  assert.match(serperPage.records[0]?.description || "", /Wholesale auto accessories/u);
}

// 只填目标描述也要过滤（此前 terms 为空全部放行）。
assert.equal(judgeRelevance(
  { company: "Berlin Bakery GmbH", business: "Bread and pastry" },
  { goal: "寻找德国越野车改装件经销商" }
).relevant, false, "只填 goal 时无关候选也要剔除");
assert.equal(judgeRelevance(
  { company: "Berlin Offroad GmbH", business: "Off-road accessories" },
  { goal: "寻找德国越野车改装件经销商" }
).relevant, true);

// 查询回声变体：行业词用「、」拼接、AI 复述查询，都不算证据。
assert.equal(judgeRelevance(
  { company: "Random Holdings", business: "越野车改装件、汽车配件", description: "地图企业候选" },
  { ...zhOffroadQuery, industry: "汽车配件" }
).relevant, false, "行业词拼接回声不能冒充业务");
assert.equal(judgeRelevance(
  {
    company: "Random Holdings",
    business: "off-road accessories distributor",
    description: "Off-road accessories distributor in Germany（AI 生成，待核实）"
  },
  enOffroadQuery
).relevant, false, "AI 复述查询词不能冒充相关业务");

// 单个泛词命中不足以相关。
assert.equal(judgeRelevance(
  { company: "Road Safety Authority", business: "Road safety campaigns" },
  enOffroadQuery
).relevant, false, "只命中 road 泛词不算相关");

// 用户明确搜平台/协会本身时不拦。
assert.equal(judgeRelevance(
  { company: "Instagram", business: "Social media platform", website: "https://www.instagram.com" },
  { productKeywords: "instagram marketing" }
).relevant, true, "明确搜 Instagram 本身时不拦截");
assert.equal(judgeRelevance(
  { company: "台湾外贸协会", business: "贸易推广机构，协助企业参展", website: "https://www.taiwantrade.com" },
  { productKeywords: "贸易推广", customerTypes: "协会" }
).relevant, true, "明确找协会时不拦截贸协");

// skipped 带来源与类别（分源原因）。
{
  const filtered = filterIrrelevant([
    { company: "Instagram", website: "https://instagram.com/x", source: "anysearch" },
    { company: "Berlin Offroad", business: "Off-road accessories", source: "gleif" }
  ], enOffroadQuery);
  assert.equal(filtered.opportunities.length, 1);
  assert.equal(filtered.skipped[0]?.source, "anysearch");
  assert.equal(filtered.skipped[0]?.category, "relevance");
  assert.match(filtered.skipped[0]?.reason || "", /平台/);
}

// ---------------------------------------------------------------------------
// 端到端：主搜索双源分源账对账
// ---------------------------------------------------------------------------
const store = getStore();
const teamId = "prospect-leak-team";
const ownerId = "prospect-leak-owner";
const now = "2026-12-14T00:00:00.000Z";
const user: User = {
  id: ownerId,
  name: "Leak Owner",
  email: "leak@example.test",
  password: "test-password",
  role: "super_admin",
  teamId,
  avatar: "LK",
  status: "active",
  authVersion: 1
};

function fixtureProvider(
  id: string,
  records: Array<{ company: string; country: string; business: string; website: string }>
): LeadProvider {
  return defineProvider({
    id,
    name: id,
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
        records: records.map((record, index) => ({
          company: record.company,
          country: record.country,
          business: record.business,
          officialWebsite: record.website,
          sourceUrl: `https://fixture.example/${id}/${index}`,
          contact: "待维护",
          contactInfo: "",
          description: record.business,
          confidence: 70,
          providerRecordId: `${id}-${index}`,
          recordType: "discovery_page" as const,
          evidenceSummary: record.business,
          matchedFields: ["company", "officialWebsite", "country", "business"]
        })),
        rawCount: records.length,
        exhausted: true
      };
    },
    async health() {
      return { ok: true, message: "ok" };
    }
  });
}

function fixtureCatalog(provider: LeadProvider): ProviderCatalogItem {
  return {
    id: `provider_${provider.id}`,
    code: provider.id,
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
    version: "leak-test-v1",
    reviewedAt: now,
    createdAt: now,
    updatedAt: now
  };
}

const providerA = fixtureProvider("leak_fixture_a", [
  { company: "Berlin Offroad GmbH", country: "DE", business: "Off-road accessories distributor", website: "https://berlin-offroad.example" },
  { company: "Berlin Bakery GmbH", country: "DE", business: "Bread and pastry", website: "https://bakery.example" },
  { company: "Taipei Offroad Co", country: "TW", business: "Off-road accessories distributor", website: "https://taipei-offroad.example" }
]);
const providerB = fixtureProvider("leak_fixture_b", [
  // 与 A 同域名同国家：合并去重记在 B 头上
  { company: "Berlin Offroad GmbH", country: "Germany", business: "Geländewagen Zubehör", website: "https://berlin-offroad.example" },
  { company: "Instagram", country: "DE", business: "Off-road accessories photos", website: "https://www.instagram.com/offroad" },
  { company: "Scribd", country: "DE", business: "Off-road accessories catalog", website: "https://www.scribd.com/doc/1" }
]);

const snapshots = {
  users: structuredClone(store.users),
  opportunities: structuredClone(store.websiteOpportunities),
  catalog: structuredClone(store.providerCatalog),
  batches: structuredClone(store.prospectSourceRawBatches),
  records: structuredClone(store.prospectSourceRawRecords),
  hits: structuredClone(store.prospectSourceRawHits),
  processing: structuredClone(store.prospectCandidateProcessingStates || []),
  runs: structuredClone(store.prospectSearchRuns || [])
};
const originalPersist = store.persist;
const originalPersistProspectCandidates = store.persistProspectCandidates;
const originalPersistCandidateMutation = store.persistProspectCandidateMutation;
const providerStartIndex = LEAD_PROVIDERS.length;

try {
  store.persist = async () => undefined;
  store.persistProspectCandidates = async () => undefined;
  store.users.push(user);
  store.providerCatalog.push(fixtureCatalog(providerA), fixtureCatalog(providerB));
  LEAD_PROVIDERS.push(providerA, providerB);
  const { app } = await import("./server.js");
  const server = app.listen(0);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot start leak test server");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/lead-finder/search`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${signToken(publicUser(user))}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        goal: "寻找德国越野车改装件经销商",
        productKeywords: "越野车改装件",
        countries: "Germany",
        customerType: "经销商",
        sources: [providerA.id, providerB.id],
        limit: 10
      })
    });
    const json = await response.json() as Record<string, any>;
    assert.equal(response.status, 200, JSON.stringify(json));
    assert.deepEqual(
      (json.opportunities || []).map((item: any) => item.company),
      ["Berlin Offroad GmbH"],
      `平台/面包房/台湾候选都不能入池：${JSON.stringify(json.opportunities)}`
    );
    const statA = (json.sourceStats || []).find((item: any) => item.id === providerA.id);
    const statB = (json.sourceStats || []).find((item: any) => item.id === providerB.id);
    assert.ok(statA && statB, JSON.stringify(json.sourceStats));
    // A：原始3 = 入池1 + 相关性1（面包房）+ 国家1（台湾）
    assert.equal(statA.count, 3);
    assert.equal(statA.retainedCount, 1);
    assert.equal(statA.relevanceFilteredCount, 1);
    assert.equal(statA.countryFilteredCount, 1);
    // B：原始3 = 入池0 + 去重1（同域名合并）+ 相关性2（Instagram/Scribd）
    assert.equal(statB.count, 3);
    assert.equal(statB.retainedCount, 0);
    assert.equal(statB.deduplicatedCount, 1);
    assert.equal(statB.relevanceFilteredCount, 2);
    for (const stat of [statA, statB]) {
      assert.equal(
        stat.count,
        stat.retainedCount + stat.deduplicatedCount + stat.countryFilteredCount
          + stat.relevanceFilteredCount + stat.existingFilteredCount
          + stat.truncatedCount + stat.invalidCount,
        `分源账必须对账：${JSON.stringify(stat)}`
      );
      assert.ok(stat.skippedReasons.length >= 1, "每源要有被剔示例原因");
    }
    assert.ok(
      statB.skippedReasons.some((item: any) => item.company === "Instagram" && /平台/.test(item.reason)),
      JSON.stringify(statB.skippedReasons)
    );
  } finally {
    server.close();
  }

  // -------------------------------------------------------------------------
  // 正式任务管道：分源拆分 + 平台拦截（resolvedQuery 中文产品词）
  // -------------------------------------------------------------------------
  store.persistCandidateMutation = async (mutation) => mutation().value;
  const envelopeSecret = "leak-pipeline-envelope-secret-at-least-32-characters";
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const runId = "leak-pipeline-run";
  store.prospectSearchRuns = store.prospectSearchRuns || [];
  store.prospectSearchRuns.push({
    id: runId,
    teamId,
    ownerId,
    executionSnapshot: {
      resolvedQuery: {
        countries: ["Germany"],
        positiveKeywords: ["越野车改装件"],
        industryTerms: [],
        synonyms: [],
        customerTypes: ["经销商"],
        exclusionKeywords: [],
        exclusionDomains: []
      }
    }
  } as never);

  const pipelineRecords: Array<{
    providerCode: string;
    company: string;
    country: string;
    business: string;
    website: string;
  }> = [
    { providerCode: "leak_pipe_a", company: "München Offroad GmbH", country: "DE", business: "Geländewagen Zubehör Händler", website: "https://muenchen-offroad.example" },
    { providerCode: "leak_pipe_a", company: "Instagram", country: "DE", business: "Off-road photos", website: "https://www.instagram.com/x" },
    { providerCode: "leak_pipe_b", company: "Taipei Offroad Co", country: "TW", business: "Off-road accessories", website: "https://taipei-offroad2.example" },
    { providerCode: "leak_pipe_b", company: "Berlin Bakery GmbH", country: "DE", business: "Bread and pastry", website: "https://bakery2.example" }
  ];
  for (const [index, record] of pipelineRecords.entries()) {
    if (!store.providerCatalog.some((item) => item.code === record.providerCode)) {
      store.providerCatalog.push({
        ...fixtureCatalog(providerA),
        id: `provider_${record.providerCode}`,
        code: record.providerCode,
        name: record.providerCode
      });
    }
    const fetchedAt = `2026-12-14T00:0${index}:00.000Z`;
    const providerRecordId = `leak-pipe-${index}`;
    const sourceRecords: ProspectProviderSourceRecordInput[] = [{
      providerRecordId,
      sourceUrl: `${record.website}/company`,
      fetchedAt,
      payload: {
        company: record.company,
        officialWebsite: record.website,
        website: record.website,
        country: record.country,
        business: record.business,
        contact: "",
        contactInfo: "",
        description: record.business,
        providerRecordId,
        sourceUrl: `${record.website}/company`,
        recordType: "company",
        fetchedAt,
        payloadHash: hash(providerRecordId),
        evidenceSummary: record.business,
        matchedFields: ["company", "officialWebsite", "country", "business"],
        adapterVersion: "leak-test-v1",
        catalogPolicyVersion: "leak-test-v1",
        sourceLevel: "public_web",
        retentionPolicyRef: "test"
      }
    }];
    appendProspectSourceRawBatch(store, {
      teamId,
      ownerId,
      runId,
      shardId: `leak-shard-${index}`,
      jobId: `leak-job-${index}`,
      attemptId: `leak-attempt-${index}`,
      ledgerId: `leak-ledger-${index}`,
      pageId: `leak-page-${index}`,
      providerCode: record.providerCode,
      connectionId: `${record.providerCode}:default`,
      endpointCode: "company-search",
      adapterVersion: "leak-test-v1",
      responseSchemaVersion: PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
      responseHash: hash(`response-${index}`),
      settlementHash: hash(`settlement-${index}`),
      rawArtifactHash: prospectProviderRawArtifactHash(sourceRecords),
      sourceRecords,
      policy: { licensePolicy: "test", retentionPolicy: "test", retentionDays: 30 },
      envelopeSecret,
      identitySecret: "leak-pipeline-identity-secret-at-least-32-characters",
      createdAt: fetchedAt
    });
  }
  const pipeline = new ProspectCandidatePipeline({
    store,
    rawEnvelopeSecret: envelopeSecret,
    identitySecret: "leak-pipeline-identity-secret-at-least-32-characters",
    coverageSecret: "leak-pipeline-coverage-secret-at-least-32-characters"
  });
  const result = await pipeline.processPending({ teamId, ownerId, runId });
  assert.equal(result.created, 1, JSON.stringify(result));
  assert.equal(result.skipped, 3, JSON.stringify(result));
  const pipeA = result.sourceBreakdown.find((item) => item.providerCode === "leak_pipe_a");
  const pipeB = result.sourceBreakdown.find((item) => item.providerCode === "leak_pipe_b");
  assert.ok(pipeA && pipeB, JSON.stringify(result.sourceBreakdown));
  assert.equal(pipeA.attempted, 2);
  assert.equal(pipeA.created, 1);
  assert.equal(pipeA.relevanceFilteredCount, 1, "Instagram 平台拦截记相关性剔除");
  assert.equal(pipeB.attempted, 2);
  assert.equal(pipeB.countryFilteredCount, 1, "台湾候选记国家剔除");
  assert.equal(pipeB.relevanceFilteredCount, 1, "面包房记相关性剔除");
  assert.ok(pipeA.skippedReasons.some((item) => item.company === "Instagram"));
} finally {
  store.persist = originalPersist;
  store.persistProspectCandidates = originalPersistProspectCandidates;
  store.persistProspectCandidateMutation = originalPersistCandidateMutation;
  store.users.splice(0, store.users.length, ...snapshots.users);
  store.websiteOpportunities.splice(0, store.websiteOpportunities.length, ...snapshots.opportunities);
  store.providerCatalog.splice(0, store.providerCatalog.length, ...snapshots.catalog);
  store.prospectSourceRawBatches.splice(0, store.prospectSourceRawBatches.length, ...snapshots.batches);
  store.prospectSourceRawRecords.splice(0, store.prospectSourceRawRecords.length, ...snapshots.records);
  store.prospectSourceRawHits.splice(0, store.prospectSourceRawHits.length, ...snapshots.hits);
  if (store.prospectCandidateProcessingStates) {
    store.prospectCandidateProcessingStates.splice(
      0, store.prospectCandidateProcessingStates.length, ...snapshots.processing
    );
  }
  if (store.prospectSearchRuns) {
    store.prospectSearchRuns.splice(0, store.prospectSearchRuns.length, ...snapshots.runs);
  }
  LEAD_PROVIDERS.splice(providerStartIndex);
}

console.log(JSON.stringify({ ok: true, scope: "prospect-leak-source-20261214" }, null, 2));

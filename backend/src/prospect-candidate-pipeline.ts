import { createHash } from "node:crypto";
import {
  ORGANIZATION_STRONG_IDENTITY_CONTRACT,
  resolveOrganizationStrongIdentity,
  type ResolveOrganizationStrongIdentityPersistedInput,
  type ResolveOrganizationStrongIdentityResult
} from "./organization-strong-identity.js";
import {
  prospectOfficialIdentityMatch,
  type ProspectOfficialIdentityMatch
} from "./prospect-identity-authority-profiles.js";
import {
  PROSPECT_COVERAGE_MEMORY_CONTRACT,
  recordProspectCoverage,
  type RecordProspectCoveragePersistedInput,
  type RecordProspectCoverageResult
} from "./prospect-coverage-memory.js";
import {
  ProspectSourceRawError,
  readProspectSourceRawRecord
} from "./prospect-source-raw.js";
import { withProspectVerificationReport } from "./prospect-verification.js";
import { filterCountryMismatched, judgeRelevance, normalizeCountryCode } from "./prospect-search-accuracy.js";
import type { ProviderRecord } from "./provider-contract.js";
import type { CrmStore } from "./store.js";
import type {
  ProspectSourceRawHit,
  ProviderEvidenceSnapshot,
  WebsiteOpportunity
} from "./types.js";

const CANDIDATE_PIPELINE_VERSION = "prospect-candidate-pipeline-v1";
export interface ProspectCandidatePipelineOptions {
  store: CrmStore;
  rawEnvelopeSecret: string;
  identitySecret: string;
  coverageSecret: string;
}

export interface ProspectCandidatePipelineFilter {
  teamId?: string;
  ownerId?: string;
  runId?: string;
  ledgerId?: string;
  hitIds?: string[];
}

export interface ProspectPendingCandidatePreview {
  hitId: string;
  runId: string;
  providerCode: string;
  company: string;
  country: string;
  business: string;
  website: string;
  contact: string;
  contactInfo: string;
  evidenceSummary: string;
  sourceUrl: string;
  fetchedAt: string;
  previewError: string;
}

export interface ProspectCandidatePipelineFailure {
  hitId: string;
  runId: string;
  ledgerId: string;
  code: string;
}

export interface ProspectCandidateSourceBreakdown {
  providerCode: string;
  attempted: number;
  created: number;
  updated: number;
  suppressed: number;
  skipped: number;
  countryFilteredCount: number;
  relevanceFilteredCount: number;
  excludedFilteredCount: number;
  invalidCount: number;
  failureCount: number;
  skippedReasons: Array<{ company: string; reason: string; category: string }>;
}

export interface ProspectCandidatePipelineResult {
  attempted: number;
  processed: number;
  created: number;
  updated: number;
  suppressed: number;
  trustedIdentityResolved: number;
  coverageRecorded: number;
  skipped: number;
  failures: ProspectCandidatePipelineFailure[];
  /** 分源原因：每个数据源原始/入池/国家剔除/相关性剔除/无效/失败 */
  sourceBreakdown: ProspectCandidateSourceBreakdown[];
}

interface ProspectCandidateMergeResult {
  created: boolean;
  updated: boolean;
  suppressed: boolean;
  candidateId?: string;
  failureCode?: string;
  alreadyProcessed?: boolean;
}

interface ProspectCandidateProcessingPreview {
  sourceRecordId: string;
  sourceCompany: string;
  sourceCountry: string;
  sourceDomain: string;
}

class ProspectCandidatePipelineError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ProspectCandidatePipelineError";
  }
}

function sha256(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

function text(value: unknown, max: number) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

function normalizeWebsite(value: string) {
  const normalized = value.trim();
  if (!normalized) return "";
  return (/^https?:\/\//iu.test(normalized)
    ? normalized
    : `https://${normalized}`).slice(0, 255);
}

function websiteDomain(value: string) {
  if (!value) return "";
  try {
    return new URL(normalizeWebsite(value))
      .hostname
      .replace(/^www\./iu, "")
      .toLocaleLowerCase("en-US");
  } catch {
    return "";
  }
}

export function webDiscoveryWebsite(
  catalogCategory: string | undefined,
  sourceUrl: string
) {
  if (catalogCategory !== "web" || !sourceUrl) return "";
  try {
    const url = new URL(sourceUrl);
    if (!["http:", "https:"].includes(url.protocol)
      || url.username
      || url.password
      || !url.hostname.includes(".")) return "";
    return `https://${url.hostname.toLocaleLowerCase("en-US")}`;
  } catch {
    return "";
  }
}

function candidateProcessingPreview(record: Partial<ProviderRecord>): ProspectCandidateProcessingPreview {
  return {
    sourceRecordId: text(record.providerRecordId, 255),
    sourceCompany: text(record.company, 200),
    sourceCountry: text(record.country, 120),
    sourceDomain: websiteDomain(text(record.officialWebsite || record.website || record.sourceUrl, 1_000))
  };
}

function normalizeCountry(value: string) {
  return normalizeCountryCode(value);
}

function providerRecord(payload: unknown): ProviderRecord {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ProspectCandidatePipelineError(
      "CANDIDATE_PAYLOAD_INVALID",
      "Provider 原始结果不是公司候选记录"
    );
  }
  const record = payload as Partial<ProviderRecord>;
  if (!text(record.company, 200)
    || !text(record.providerRecordId, 255)
    || !text(record.payloadHash, 64)
    || !text(record.fetchedAt, 100)
    || !Array.isArray(record.matchedFields)) {
    throw new ProspectCandidatePipelineError(
      "CANDIDATE_PAYLOAD_INVALID",
      "Provider 原始结果缺少候选必需字段"
    );
  }
  if (!Number.isFinite(new Date(record.fetchedAt!).getTime())
    || !/^[a-f0-9]{64}$/iu.test(record.payloadHash!)) {
    throw new ProspectCandidatePipelineError(
      "CANDIDATE_PAYLOAD_INVALID",
      "Provider 原始结果时间或摘要无效"
    );
  }
  return record as ProviderRecord;
}

function evidenceSnapshot(
  store: CrmStore,
  providerCode: string,
  record: ProviderRecord
): ProviderEvidenceSnapshot {
  const catalog = store.providerCatalog.find((item) => item.code === providerCode);
  return {
    providerId: providerCode,
    providerRecordId: text(record.providerRecordId, 255),
    officialWebsite: normalizeWebsite(
      text(record.officialWebsite || record.website, 255)
    ),
    sourceUrl: text(record.sourceUrl, 1_000),
    recordType: text(record.recordType, 100),
    fetchedAt: new Date(record.fetchedAt).toISOString(),
    payloadHash: text(record.payloadHash, 64).toLocaleLowerCase("en-US"),
    evidenceSummary: text(record.evidenceSummary, 1_000),
    matchedFields: record.matchedFields
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.slice(0, 100)),
    adapterVersion: text(record.adapterVersion, 100),
    catalogPolicyVersion: text(record.catalogPolicyVersion, 100),
    sourceLevel: text(record.sourceLevel, 100),
    fieldAuthority: Object.fromEntries(
      [...new Set([
        ...record.matchedFields,
        ...(record.providerRecordId ? ["providerRecordId"] : []),
        ...(record.officialWebsite ? ["officialWebsite"] : [])
      ])]
        .filter((item): item is string => typeof item === "string")
        .map((field) => [field, catalog?.fieldAuthority?.[field] || "discovery"])
    ),
    retentionPolicyRef: text(record.retentionPolicyRef, 100)
  };
}

function evidenceKey(item: ProviderEvidenceSnapshot) {
  return [
    item.providerId,
    item.providerRecordId || item.payloadHash,
    item.payloadHash
  ].join(":");
}

function mergeEvidence(
  current: ProviderEvidenceSnapshot[] = [],
  incoming: ProviderEvidenceSnapshot[] = []
) {
  const merged = new Map<string, ProviderEvidenceSnapshot>();
  for (const item of [...current, ...incoming]) {
    merged.set(evidenceKey(item), item);
  }
  return [...merged.values()];
}

function evidenceRecordKeys(evidence: ProviderEvidenceSnapshot[] = []) {
  return new Set(evidence
    .filter((item) => item.providerId && item.providerRecordId)
    .map((item) => `${item.providerId}:${item.providerRecordId}`));
}

const EMPTY_CANDIDATE_VALUES = new Set([
  "", "unknown", "未知", "待维护", "待人工核实", "n/a", "na"
]);

function meaningfulCandidateValue(value: string | undefined) {
  return !EMPTY_CANDIDATE_VALUES.has(
    String(value || "").trim().toLocaleLowerCase("en-US")
  );
}

function normalizedCandidateValue(value: string | undefined) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/\s+/gu, " ");
}

function hasNewTrustedEvidence(
  existing: WebsiteOpportunity,
  incoming: WebsiteOpportunity
) {
  const existingKeys = new Set((existing.sourceEvidence || []).map(evidenceKey));
  return (incoming.sourceEvidence || []).some((item) => {
    if (existingKeys.has(evidenceKey(item))) return false;
    return Object.values(item.fieldAuthority || {}).some((authority) =>
      authority === "official" || authority === "corroborated"
    );
  });
}

function candidateMaterialChanges(
  existing: WebsiteOpportunity,
  incoming: WebsiteOpportunity
) {
  const changes: string[] = [];
  const existingDomain = websiteDomain(existing.website);
  const incomingDomain = websiteDomain(incoming.website);
  if (incomingDomain && incomingDomain !== existingDomain) changes.push("website");
  for (const field of ["contact", "contactInfo"] as const) {
    if (meaningfulCandidateValue(incoming[field])
      && normalizedCandidateValue(incoming[field]) !== normalizedCandidateValue(existing[field])) {
      changes.push(field);
    }
  }
  if (hasNewTrustedEvidence(existing, incoming)) changes.push("trusted_evidence");
  return changes;
}

function preferCandidateValue(existing: string, incoming: string, max: number) {
  if (!meaningfulCandidateValue(incoming)) return existing;
  if (!meaningfulCandidateValue(existing)) return incoming.slice(0, max);
  return existing;
}

function sameCandidate(
  existing: WebsiteOpportunity,
  incoming: WebsiteOpportunity
) {
  if (existing.teamId !== incoming.teamId
    || existing.ownerId !== incoming.ownerId) {
    return false;
  }
  const incomingKeys = evidenceRecordKeys(incoming.sourceEvidence);
  if ([...evidenceRecordKeys(existing.sourceEvidence)]
    .some((key) => incomingKeys.has(key))) {
    return true;
  }
  const existingDomain = websiteDomain(existing.website);
  const incomingDomain = websiteDomain(incoming.website);
  const existingCountry = normalizeCountry(existing.country);
  const incomingCountry = normalizeCountry(incoming.country);
  return Boolean(
    existingDomain
    && incomingDomain
    && existingDomain === incomingDomain
    && existingCountry
    && incomingCountry
    && existingCountry === incomingCountry
  );
}

function hasManualState(opportunity: WebsiteOpportunity) {
  return Boolean(
    opportunity.statusChangedAt
    || opportunity.verifiedAt
    || opportunity.status !== "preview"
    || opportunity.customerId
    || opportunity.dealId
    || opportunity.leadId
    || opportunity.lastDevelopmentEmailAt
    || opportunity.lastDevelopmentEmailSubject
    || opportunity.lastDevelopmentEmailTo
    || opportunity.excludedReason
    || opportunity.shortlistedAt
  );
}

function candidateId(input: {
  teamId: string;
  ownerId: string;
  providerCode: string;
  providerRecordId: string;
  payloadHash: string;
}) {
  return `web_auto_${sha256({
    version: "provider-candidate-id-v1",
    ...input
  }).slice(0, 40)}`;
}

function candidateFromRecord(
  store: CrmStore,
  hit: ProspectSourceRawHit,
  providerCode: string,
  record: ProviderRecord
): WebsiteOpportunity {
  const catalog = store.providerCatalog.find((item) =>
    item.code === providerCode
  );
  const website = normalizeWebsite(
    text(record.officialWebsite || record.website, 255)
    || webDiscoveryWebsite(catalog?.category, text(record.sourceUrl, 1_000))
  );
  return withProspectVerificationReport({
    id: candidateId({
      teamId: hit.teamId,
      ownerId: hit.ownerId,
      providerCode,
      providerRecordId: record.providerRecordId,
      payloadHash: record.payloadHash
    }),
    company: text(record.company, 200),
    business: text(record.business, 255) || "待维护",
    country: text(record.country, 80) || "未知",
    website,
    contact: text(record.contact, 120) || "待维护",
    contactInfo: text(record.contactInfo, 255),
    description: text(
      record.description
        || record.evidenceSummary
        || "公开来源候选，待业务员核实。",
      4_000
    ),
    ownerId: hit.ownerId,
    teamId: hit.teamId,
    status: "preview",
    createdAt: hit.createdAt,
    parseMode: "rule",
    source: providerCode.slice(0, 40),
    sourceLabel: text(catalog?.name || providerCode, 80),
    sourceEvidence: [evidenceSnapshot(store, providerCode, record)],
    confidence: typeof record.confidence === "number"
      ? Math.max(0, Math.min(100, Math.round(record.confidence)))
      : undefined
  }, hit.createdAt);
}

function mergeCandidate(
  store: CrmStore,
  incoming: WebsiteOpportunity
) {
  const existing = store.websiteOpportunities.find((item) =>
    sameCandidate(item, incoming)
    || Boolean(
      incoming.organizationId
      && item.organizationId === incoming.organizationId
      && item.teamId === incoming.teamId
      && item.ownerId === incoming.ownerId
    )
  );
  if (!existing) {
    if (store.websiteOpportunities.some((item) =>
      item.id === incoming.id
    )) {
      throw new ProspectCandidatePipelineError(
        "CANDIDATE_ID_CONFLICT",
        "候选确定性标识已被其它记录占用"
      );
    }
    store.websiteOpportunities.unshift(incoming);
    return { candidate: incoming, created: true, materialChanges: ["new_candidate"], evidenceAdded: true };
  }
  const materialChanges = candidateMaterialChanges(existing, incoming);
  const previousEvidenceCount = existing.sourceEvidence?.length || 0;
  const sourceEvidence = mergeEvidence(
    existing.sourceEvidence,
    incoming.sourceEvidence
  );
  const confidence = Math.max(
    existing.confidence || 0,
    incoming.confidence || 0
  );
  if (hasManualState(existing)) {
    existing.sourceEvidence = sourceEvidence;
    existing.confidence = confidence;
    existing.tenantProspectId = existing.tenantProspectId
      || incoming.tenantProspectId;
    existing.organizationId = existing.organizationId
      || incoming.organizationId;
    existing.coverageClassification = existing.coverageClassification
      || incoming.coverageClassification;
    existing.coverageQueueState = existing.coverageQueueState
      || incoming.coverageQueueState;
    existing.coverageReasonCode = existing.coverageReasonCode
      || incoming.coverageReasonCode;
    existing.company = preferCandidateValue(existing.company, incoming.company, 200);
    existing.business = preferCandidateValue(existing.business, incoming.business, 255);
    existing.country = preferCandidateValue(existing.country, incoming.country, 80);
    existing.website = preferCandidateValue(existing.website, incoming.website, 255);
    existing.contact = preferCandidateValue(existing.contact, incoming.contact, 120);
    existing.contactInfo = preferCandidateValue(existing.contactInfo, incoming.contactInfo, 255);
    existing.description = preferCandidateValue(existing.description, incoming.description, 4_000);
    if (!existing.extractedContacts?.length && incoming.extractedContacts?.length) {
      existing.extractedContacts = incoming.extractedContacts;
    }
    if (!existing.searchReport && incoming.searchReport) {
      existing.searchReport = incoming.searchReport;
    }
    withProspectVerificationReport(existing);
    return { candidate: existing, created: false, materialChanges, evidenceAdded: sourceEvidence.length > previousEvidenceCount };
  }
  // 只补空不覆盖非空：清单里已有的公司名/业务/国家/描述/来源等，
  // 不被后续来源的报告改名或冲掉，只补原来空着（或占位值）的字段。
  Object.assign(existing, {
    company: preferCandidateValue(existing.company, incoming.company, 200),
    business: preferCandidateValue(existing.business, incoming.business, 255),
    country: preferCandidateValue(existing.country, incoming.country, 80),
    website: preferCandidateValue(existing.website, incoming.website, 255),
    contact: preferCandidateValue(existing.contact, incoming.contact, 120),
    contactInfo: preferCandidateValue(existing.contactInfo, incoming.contactInfo, 255),
    description: preferCandidateValue(existing.description, incoming.description, 4_000),
    source: preferCandidateValue(existing.source || "", incoming.source || "", 40) || existing.source,
    sourceLabel: preferCandidateValue(existing.sourceLabel || "", incoming.sourceLabel || "", 80)
      || existing.sourceLabel,
    parseMode: existing.parseMode || incoming.parseMode,
    tenantProspectId: existing.tenantProspectId || incoming.tenantProspectId,
    organizationId: existing.organizationId || incoming.organizationId,
    coverageClassification: existing.coverageClassification || incoming.coverageClassification,
    coverageQueueState: existing.coverageQueueState || incoming.coverageQueueState,
    coverageReasonCode: existing.coverageReasonCode || incoming.coverageReasonCode,
    extractedContacts: existing.extractedContacts?.length
      ? existing.extractedContacts
      : incoming.extractedContacts,
    searchReport: existing.searchReport || incoming.searchReport,
    sourceEvidence,
    confidence
  });
  withProspectVerificationReport(existing);
  return { candidate: existing, created: false, materialChanges, evidenceAdded: sourceEvidence.length > previousEvidenceCount };
}

function existingCandidate(
  store: CrmStore,
  incoming: WebsiteOpportunity
) {
  return store.websiteOpportunities.find((item) =>
    sameCandidate(item, incoming)
    || Boolean(
      incoming.organizationId
      && item.organizationId === incoming.organizationId
      && item.teamId === incoming.teamId
      && item.ownerId === incoming.ownerId
    )
  );
}

function applyCoverageState(
  candidate: WebsiteOpportunity,
  coverage: RecordProspectCoverageResult
) {
  candidate.tenantProspectId = coverage.prospect.id;
  candidate.organizationId = coverage.prospect.organizationId;
  candidate.coverageClassification = coverage.classification;
  candidate.coverageQueueState = coverage.prospect.queueState;
  candidate.coverageReasonCode = coverage.event.reasonCode;
  if (coverage.prospect.status === "excluded"
    || coverage.prospect.status === "do_not_contact") {
    candidate.status = "excluded";
    candidate.excludedReason = coverage.prospect.exclusionReasonCode
      || coverage.event.reasonCode
      || "团队覆盖规则已排除";
    candidate.statusChangedAt = coverage.prospect.updatedAt;
  } else if (coverage.prospect.status === "converted") {
    candidate.status = "synced";
    candidate.leadId = coverage.prospect.leadId || candidate.leadId;
    candidate.customerId =
      coverage.prospect.customerId || candidate.customerId;
    candidate.dealId = coverage.prospect.dealId || candidate.dealId;
    candidate.statusChangedAt = coverage.prospect.updatedAt;
  }
  withProspectVerificationReport(
    candidate,
    coverage.prospect.updatedAt
  );
}

function failureCode(error: unknown) {
  if (error instanceof ProspectSourceRawError
    || error instanceof ProspectCandidatePipelineError) {
    return error.code;
  }
  if (typeof error === "object"
    && error !== null
    && "code" in error) {
    return String((error as { code?: unknown }).code || "UNCLASSIFIED");
  }
  return "UNCLASSIFIED";
}

function candidateMutation<T>(
  store: CrmStore,
  operation: () => T
) {
  const processingStates = store.prospectCandidateProcessingStates ||= [];
  const previousCandidates = structuredClone(store.websiteOpportunities);
  const previousProcessingStates = structuredClone(processingStates);
  const rollback = () => {
    store.websiteOpportunities.splice(
      0,
      store.websiteOpportunities.length,
      ...structuredClone(previousCandidates)
    );
    processingStates.splice(
      0,
      processingStates.length,
      ...structuredClone(previousProcessingStates)
    );
  };
  try {
    return {
      value: operation(),
      rollback
    };
  } catch (error) {
    rollback();
    throw error;
  }
}

export class ProspectCandidatePipeline {
  private readonly store: CrmStore;
  private readonly rawEnvelopeSecret: string;
  private readonly identitySecret: string;
  private readonly coverageSecret: string;
  constructor(options: ProspectCandidatePipelineOptions) {
    this.store = options.store;
    this.rawEnvelopeSecret = options.rawEnvelopeSecret;
    this.identitySecret = options.identitySecret;
    this.coverageSecret = options.coverageSecret;
  }

  async processPending(
    filter: ProspectCandidatePipelineFilter = {}
  ): Promise<ProspectCandidatePipelineResult> {
    const terminalHitIds = new Set(
      (this.store.prospectCandidateProcessingStates || [])
        .map((item) => item.hitId)
    );
    const hits = this.store.prospectSourceRawHits
      .filter((hit) =>
        !terminalHitIds.has(hit.id)
        && (!filter.teamId || hit.teamId === filter.teamId)
        && (!filter.ownerId || hit.ownerId === filter.ownerId)
        && (!filter.runId || hit.runId === filter.runId)
        && (!filter.ledgerId || hit.ledgerId === filter.ledgerId)
        && (!filter.hitIds?.length || filter.hitIds.includes(hit.id))
      )
      .sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt)
        || left.ordinal - right.ordinal
      );
    const result: ProspectCandidatePipelineResult = {
      attempted: hits.length,
      processed: 0,
      created: 0,
      updated: 0,
      suppressed: 0,
      trustedIdentityResolved: 0,
      coverageRecorded: 0,
      skipped: 0,
      failures: [],
      sourceBreakdown: []
    };
    const breakdownByProvider = new Map<string, ProspectCandidateSourceBreakdown>();
    const breakdownFor = (providerCode: string) => {
      const code = providerCode || "unknown";
      let item = breakdownByProvider.get(code);
      if (!item) {
        item = {
          providerCode: code,
          attempted: 0,
          created: 0,
          updated: 0,
          suppressed: 0,
          skipped: 0,
          countryFilteredCount: 0,
          relevanceFilteredCount: 0,
          excludedFilteredCount: 0,
          invalidCount: 0,
          failureCount: 0,
          skippedReasons: []
        };
        breakdownByProvider.set(code, item);
        result.sourceBreakdown.push(item);
      }
      return item;
    };
    for (const hit of hits) {
      try {
        const outcome = await this.processHit(hit);
        const breakdown = breakdownFor(outcome.providerCode);
        breakdown.attempted += 1;
        if (outcome.alreadyProcessed || outcome.skipped) {
          result.skipped += 1;
          breakdown.skipped += 1;
          if (outcome.rejectCode === "COUNTRY_MISMATCH") breakdown.countryFilteredCount += 1;
          else if (outcome.rejectCode === "EXCLUDED_MATCH") breakdown.excludedFilteredCount += 1;
          else if (outcome.rejectCode === "RELEVANCE_MISMATCH") breakdown.relevanceFilteredCount += 1;
          if (outcome.rejectCode && breakdown.skippedReasons.length < 8) {
            breakdown.skippedReasons.push({
              company: outcome.company || "未命名候选",
              reason: outcome.rejectReason || outcome.rejectCode,
              category: outcome.rejectCode === "COUNTRY_MISMATCH"
                ? "country"
                : outcome.rejectCode === "EXCLUDED_MATCH" ? "excluded" : "relevance"
            });
          }
          continue;
        }
        result.processed += 1;
        result.created += outcome.created ? 1 : 0;
        result.updated += outcome.updated ? 1 : 0;
        result.suppressed += outcome.suppressed ? 1 : 0;
        breakdown.created += outcome.created ? 1 : 0;
        breakdown.updated += outcome.updated ? 1 : 0;
        breakdown.suppressed += outcome.suppressed ? 1 : 0;
        result.trustedIdentityResolved += outcome.trustedIdentityResolved
          ? 1
          : 0;
        result.coverageRecorded += outcome.coverageRecorded ? 1 : 0;
      } catch (error) {
        const code = failureCode(error);
        if (code === "PROSPECT_SOURCE_RAW_ENVELOPE_INVALID"
          || code === "CANDIDATE_PAYLOAD_INVALID") {
          try {
            await this.persistCandidateTerminal(
              hit,
              "rejected",
              code,
              () => ({
                created: false,
                updated: false,
                suppressed: false
              }),
              this.safeCandidateProcessingPreview(hit)
            );
            result.skipped += 1;
            const invalidBreakdown = breakdownFor("unknown");
            invalidBreakdown.attempted += 1;
            invalidBreakdown.skipped += 1;
            invalidBreakdown.invalidCount += 1;
            if (invalidBreakdown.skippedReasons.length < 8) {
              invalidBreakdown.skippedReasons.push({
                company: "原始记录",
                reason: `原始记录无效（${code}），不入池`,
                category: "invalid"
              });
            }
            // 已写终态 rejected 并计 skipped，不能再计 failures，
            // 否则 attempted != processed + skipped + failures 对不上账。
            continue;
          } catch (persistError) {
            const failureBreakdown = breakdownFor("unknown");
            failureBreakdown.attempted += 1;
            failureBreakdown.failureCount += 1;
            result.failures.push({
              hitId: hit.id,
              runId: hit.runId,
              ledgerId: hit.ledgerId,
              code: failureCode(persistError)
            });
            continue;
          }
        }
        const failureBreakdown = breakdownFor("unknown");
        failureBreakdown.attempted += 1;
        failureBreakdown.failureCount += 1;
        result.failures.push({
          hitId: hit.id,
          runId: hit.runId,
          ledgerId: hit.ledgerId,
          code
        });
      }
    }
    return result;
  }

  pendingCandidates(
    filter: ProspectCandidatePipelineFilter = {}
  ): ProspectPendingCandidatePreview[] {
    const terminalHitIds = new Set(
      (this.store.prospectCandidateProcessingStates || [])
        .map((item) => item.hitId)
    );
    const selectedHitIds = filter.hitIds?.length
      ? new Set(filter.hitIds)
      : null;
    return this.store.prospectSourceRawHits
      .filter((hit) =>
        !terminalHitIds.has(hit.id)
        && (!filter.teamId || hit.teamId === filter.teamId)
        && (!filter.ownerId || hit.ownerId === filter.ownerId)
        && (!filter.runId || hit.runId === filter.runId)
        && (!filter.ledgerId || hit.ledgerId === filter.ledgerId)
        && (!selectedHitIds || selectedHitIds.has(hit.id))
      )
      .sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt)
        || left.ordinal - right.ordinal
      )
      .slice(0, 200)
      .map((hit) => {
        try {
          const raw = readProspectSourceRawRecord(this.store, {
            teamId: hit.teamId,
            ownerId: hit.ownerId,
            recordId: hit.recordId,
            envelopeSecret: this.rawEnvelopeSecret
          });
          const record = providerRecord(raw.plaintext.payload);
          return {
            hitId: hit.id,
            runId: hit.runId,
            providerCode: raw.record.providerCode,
            company: record.company || "",
            country: record.country || "",
            // 预览同样不拿 description 摘要冒充 business，避免误读为已核实业务。
            business: record.business || "",
            website: record.officialWebsite || record.website || "",
            contact: record.contact || "",
            contactInfo: record.contactInfo || "",
            evidenceSummary: record.evidenceSummary || "",
            sourceUrl: record.sourceUrl || "",
            fetchedAt: hit.fetchedAt,
            previewError: ""
          };
        } catch {
          return {
            hitId: hit.id,
            runId: hit.runId,
            providerCode: "unknown",
            company: "原始记录待修复",
            country: "",
            business: "",
            website: "",
            contact: "",
            contactInfo: "",
            evidenceSummary: "",
            sourceUrl: "",
            fetchedAt: hit.fetchedAt,
            previewError: "原始记录无法安全预览，导入时会保留失败原因"
          };
        }
      });
  }

  private async processHit(hit: ProspectSourceRawHit) {
    const raw = readProspectSourceRawRecord(this.store, {
      teamId: hit.teamId,
      ownerId: hit.ownerId,
      recordId: hit.recordId,
      envelopeSecret: this.rawEnvelopeSecret
    });
    const record = providerRecord(raw.plaintext.payload);
    const providerCode = raw.record.providerCode;
    const incoming = candidateFromRecord(
      this.store,
      hit,
      providerCode,
      record
    );
    // 落库前国家过滤：run 的目标市场明确、候选国家明确且不符 → 剔除计 skipped，
    // 并写终态避免下次重复处理；国家未知不剔除。run 不在 store 里（老数据/测试）
    // 时没有目标口径，不限制。
    const run = (this.store.prospectSearchRuns || []).find((item) =>
      item.id === hit.runId && item.teamId === hit.teamId
    );
    const resolvedQuery = run?.executionSnapshot?.resolvedQuery;
    const targetCountries = resolvedQuery?.countries || [];
    const countryFilter = filterCountryMismatched([incoming], targetCountries);
    // run/resolvedQuery 缺失（老数据）时也不能整片放行：至少平台/贸促
    // 拦截照常生效；有 resolvedQuery 时按产品/行业/同义词/排除词判断。
    const relevanceVerdict = judgeRelevance({
      company: incoming.company,
      business: incoming.business,
      description: incoming.description,
      evidenceSummary: record.evidenceSummary || "",
      officialWebsite: incoming.website,
      providerRecordId: record.providerRecordId || "",
      source: providerCode
    }, resolvedQuery ? {
      productKeywords: resolvedQuery.positiveKeywords || [],
      industry: resolvedQuery.industryTerms || [],
      synonyms: resolvedQuery.synonyms || [],
      customerTypes: resolvedQuery.customerTypes || [],
      excludeKeywords: resolvedQuery.exclusionKeywords || [],
      exclusionDomains: resolvedQuery.exclusionDomains || []
    } : {});
    const rejectCode = countryFilter.skipped.length
      ? "COUNTRY_MISMATCH"
      : !relevanceVerdict.relevant
        ? (relevanceVerdict.reason.startsWith("命中排除") ? "EXCLUDED_MATCH" : "RELEVANCE_MISMATCH")
        : "";
    if (rejectCode) {
      const terminal = await this.persistCandidateTerminal(
        hit,
        "rejected",
        rejectCode,
        () => ({
          created: false,
          updated: false,
          suppressed: false,
          failureCode: rejectCode
        }),
        candidateProcessingPreview(record)
      );
      return {
        created: false,
        updated: false,
        suppressed: false,
        trustedIdentityResolved: false,
        coverageRecorded: false,
        skipped: true,
        alreadyProcessed: Boolean(terminal.alreadyProcessed),
        providerCode,
        company: incoming.company,
        rejectCode,
        rejectReason: rejectCode === "COUNTRY_MISMATCH"
          ? countryFilter.skipped[0]?.reason || "国家不符"
          : !relevanceVerdict.relevant ? relevanceVerdict.reason : rejectCode
      };
    }
    let trustedIdentityResolved = false;
    let coverageRecorded = false;
    let created = false;
    let updated = false;
    let suppressed = false;
    const officialIdentity = prospectOfficialIdentityMatch(
      providerCode,
      raw.record.endpointCode,
      record
    );
    if (officialIdentity) {
      const identity = await this.resolveOfficialIdentity(
        hit,
        raw.record.id,
        record,
        officialIdentity
      );
      trustedIdentityResolved = true;
      const coverage = await this.recordCoverage(hit, identity, record);
      coverageRecorded = true;
      incoming.tenantProspectId = coverage.prospect.id;
      incoming.organizationId = coverage.prospect.organizationId;
      incoming.coverageClassification = coverage.classification;
      incoming.coverageQueueState = coverage.prospect.queueState;
      incoming.coverageReasonCode = coverage.event.reasonCode;
      const merged = await this.persistCandidateMerge(hit, () => {
        const existing = existingCandidate(this.store, incoming);
        if (coverage.queueAction !== "enqueue" && !existing) {
          return {
            created: false,
            updated: false,
            suppressed: true,
            candidateId: undefined
          };
        }
        const outcome = mergeCandidate(this.store, incoming);
        applyCoverageState(outcome.candidate, coverage);
        const visibleInCurrentRun = coverage.queueAction === "enqueue";
        return {
          created: outcome.created,
          updated: !outcome.created && (outcome.materialChanges.length > 0 || outcome.evidenceAdded),
          suppressed: !visibleInCurrentRun,
          candidateId: visibleInCurrentRun ? outcome.candidate.id : undefined,
          failureCode: visibleInCurrentRun ? "" : coverage.event.reasonCode || "NO_MATERIAL_CHANGE"
        };
      }, candidateProcessingPreview(record));
      if (merged.alreadyProcessed) {
        return {
          ...merged,
          trustedIdentityResolved: false,
          coverageRecorded: false,
          skipped: false,
          providerCode,
          company: incoming.company,
          rejectCode: "",
          rejectReason: ""
        };
      }
      created = merged.created;
      updated = merged.updated;
      suppressed = merged.suppressed;
    } else {
      const merged = await this.persistCandidateMerge(hit, () => {
        const existing = existingCandidate(this.store, incoming);
        const materialChanges = existing ? candidateMaterialChanges(existing, incoming) : ["new_candidate"];
        const outcome = mergeCandidate(this.store, incoming);
        const visibleInCurrentRun = outcome.created || materialChanges.length > 0;
        return {
          created: outcome.created,
          updated: !outcome.created && (outcome.materialChanges.length > 0 || outcome.evidenceAdded),
          suppressed: !visibleInCurrentRun,
          candidateId: visibleInCurrentRun ? outcome.candidate.id : undefined,
          failureCode: visibleInCurrentRun ? "" : "HISTORICAL_DUPLICATE_NO_CHANGE"
        };
      }, candidateProcessingPreview(record));
      if (merged.alreadyProcessed) {
        return {
          ...merged,
          trustedIdentityResolved: false,
          coverageRecorded: false,
          skipped: false,
          providerCode,
          company: incoming.company,
          rejectCode: "",
          rejectReason: ""
        };
      }
      created = merged.created;
      updated = merged.updated;
      suppressed = merged.suppressed;
    }
    return {
      created,
      updated,
      suppressed,
      trustedIdentityResolved,
      coverageRecorded,
      skipped: false,
      alreadyProcessed: false,
      providerCode,
      company: incoming.company,
      rejectCode: "",
      rejectReason: ""
    };
  }

  private async persistCandidateMerge(
    hit: ProspectSourceRawHit,
    operation: () => ProspectCandidateMergeResult,
    preview: ProspectCandidateProcessingPreview
  ) {
    return this.persistCandidateTerminal(
      hit,
      "completed",
      "",
      operation,
      preview
    );
  }

  private safeCandidateProcessingPreview(hit: ProspectSourceRawHit): ProspectCandidateProcessingPreview {
    try {
      const raw = readProspectSourceRawRecord(this.store, {
        teamId: hit.teamId,
        ownerId: hit.ownerId,
        recordId: hit.recordId,
        envelopeSecret: this.rawEnvelopeSecret
      });
      const payload = raw.plaintext.payload && typeof raw.plaintext.payload === "object" && !Array.isArray(raw.plaintext.payload)
        ? raw.plaintext.payload as Partial<ProviderRecord>
        : {};
      return {
        ...candidateProcessingPreview(payload),
        sourceRecordId: text(payload.providerRecordId, 255) || text(raw.plaintext.providerRecordId, 255),
        sourceDomain: websiteDomain(text(payload.officialWebsite || payload.website || payload.sourceUrl || raw.plaintext.sourceUrl, 1_000))
      };
    } catch {
      return { sourceRecordId: hit.recordId, sourceCompany: "", sourceCountry: "", sourceDomain: "" };
    }
  }

  private async persistCandidateTerminal(
    hit: ProspectSourceRawHit,
    status: "completed" | "rejected",
    failure: string,
    operation: () => ProspectCandidateMergeResult,
    preview: ProspectCandidateProcessingPreview
  ) {
    const mutation = () => candidateMutation(this.store, () => {
      const processingStates =
        this.store.prospectCandidateProcessingStates ||= [];
      const existing = processingStates.find((item) =>
        item.hitId === hit.id
      );
      if (existing) {
        if (existing.teamId !== hit.teamId
          || existing.ownerId !== hit.ownerId
          || existing.runId !== hit.runId
          || existing.ledgerId !== hit.ledgerId) {
          throw new ProspectCandidatePipelineError(
            "CANDIDATE_PROCESSING_SCOPE_CONFLICT",
            "候选处理状态与原始命中隔离范围冲突"
          );
        }
        return {
          created: false,
          updated: false,
          suppressed: false,
          candidateId: existing.candidateId,
          alreadyProcessed: true
        };
      }
      const outcome = operation();
      const processedAt = new Date().toISOString();
      processingStates.push({
        hitId: hit.id,
        teamId: hit.teamId,
        ownerId: hit.ownerId,
        runId: hit.runId,
        ledgerId: hit.ledgerId,
        status,
        failureCode: outcome.failureCode || failure,
        candidateId: outcome.candidateId,
        sourceRecordId: preview.sourceRecordId,
        sourceCompany: preview.sourceCompany,
        sourceCountry: preview.sourceCountry,
        sourceDomain: preview.sourceDomain,
        processedAt,
        updatedAt: processedAt
      });
      return outcome;
    });
    if (this.store.persistProspectCandidateMutation) {
      return this.store.persistProspectCandidateMutation(mutation);
    }
    const applied = mutation();
    try {
      await this.store.persist();
      return applied.value;
    } catch (error) {
      applied.rollback();
      throw error;
    }
  }

  private async resolveOfficialIdentity(
    hit: ProspectSourceRawHit,
    rawRecordId: string,
    record: ProviderRecord,
    match: ProspectOfficialIdentityMatch
  ) {
    const observedAt = new Date(record.fetchedAt).toISOString();
    const persistedInput: ResolveOrganizationStrongIdentityPersistedInput = {
      teamId: hit.teamId,
      ownerId: hit.ownerId,
      rawRecordId,
      resolverVersion: ORGANIZATION_STRONG_IDENTITY_CONTRACT,
      parserVersion: CANDIDATE_PIPELINE_VERSION,
      normalizerVersion: CANDIDATE_PIPELINE_VERSION,
      resolvedAt: observedAt,
      authorityProfileCode: match.profile.profileCode,
      authorityProfileVersion: match.profile.profileVersion,
      claims: [{
        kind: "legal_name" as const,
        value: record.company,
        entityType: "legal_entity" as const,
        subjectRef: match.subjectRef,
        normalizerVersion: `${match.profile.providerCode}-legal-name-normalizer-v1`,
        validatorVersion: `${match.profile.providerCode}-legal-name-present-v1`,
        observedAt
      }, match.identifierClaim]
    };
    if (this.store.resolveOrganizationStrongIdentity) {
      return this.store.resolveOrganizationStrongIdentity(persistedInput);
    }
    return resolveOrganizationStrongIdentity(this.store, {
      ...persistedInput,
      envelopeSecret: this.rawEnvelopeSecret,
      identitySecret: this.identitySecret,
      authorityProfile: match.profile
    });
  }

  private async recordCoverage(
    hit: ProspectSourceRawHit,
    identity: ResolveOrganizationStrongIdentityResult,
    record: ProviderRecord
  ) {
    const coveredAt = new Date(record.fetchedAt).toISOString();
    const input: RecordProspectCoveragePersistedInput = {
      teamId: hit.teamId,
      ownerId: hit.ownerId,
      resolutionId: identity.resolution.id,
      sourceHitId: hit.id,
      contractVersion: PROSPECT_COVERAGE_MEMORY_CONTRACT,
      evidenceVersion: "material-evidence-v1" as const,
      coveredAt,
      evidence: [{
        kind: "strong_identifier" as const,
        factHash: sha256({
          version: "official-identifier-evidence-v1",
          authorityProfileCode: identity.resolution.authorityProfileCode,
          providerRecordId: record.providerRecordId.trim()
        }),
        observedAt: coveredAt
      }]
    };
    if (this.store.recordProspectCoverage) {
      return this.store.recordProspectCoverage(input);
    }
    return recordProspectCoverage(this.store, {
      ...input,
      coverageSecret: this.coverageSecret
    });
  }
}

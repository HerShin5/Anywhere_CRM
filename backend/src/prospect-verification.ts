import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type {
  ProspectVerificationCheck,
  ProspectVerificationReport,
  ProviderEvidenceSnapshot,
  WebsiteOpportunity
} from "./types.js";

const PENDING_VALUES = new Set([
  "",
  "unknown",
  "未知",
  "待维护",
  "待人工核实",
  "n/a",
  "na"
]);

function normalized(value: unknown) {
  return String(value || "").trim().toLocaleLowerCase();
}

function hasValue(value: unknown) {
  return !PENDING_VALUES.has(normalized(value));
}

function websiteDomain(value: string) {
  if (!value) return "";
  try {
    return new URL(/^https?:\/\//iu.test(value) ? value : `https://${value}`)
      .hostname
      .replace(/^www\./iu, "")
      .toLocaleLowerCase();
  } catch {
    return "";
  }
}

function evidenceTime(evidence: ProviderEvidenceSnapshot[], fallback: string) {
  return evidence
    .map((item) => item.fetchedAt)
    .filter(Boolean)
    .sort()
    .at(-1) || fallback;
}

function fieldAuthorityRank(value: string | undefined) {
  return ({ assisted: 0, discovery: 1, corroborated: 2, official: 3 } as Record<string, number>)[value || ""] ?? -1;
}

function fieldHasAuthority(
  item: ProviderEvidenceSnapshot,
  field: string,
  minimum: "corroborated" | "official"
) {
  return fieldAuthorityRank(item.fieldAuthority?.[field]) >= fieldAuthorityRank(minimum);
}

function isIdentityEvidence(item: ProviderEvidenceSnapshot) {
  return fieldHasAuthority(item, "company", "official")
    && fieldHasAuthority(item, "providerRecordId", "official");
}

function check(
  code: string,
  label: string,
  status: ProspectVerificationCheck["status"],
  summary: string,
  source: string,
  checkedAt: string
): ProspectVerificationCheck {
  return { code, label, status, summary, source, checkedAt };
}

export function buildProspectVerificationReport(
  opportunity: Pick<
    WebsiteOpportunity,
    | "website"
    | "contact"
    | "contactInfo"
    | "status"
    | "createdAt"
    | "verifiedAt"
    | "sourceEvidence"
    | "sourceLabel"
    | "source"
    | "lastReplyClassification"
    | "outreachState"
    | "websiteProbeAttempts"
  >,
  generatedAt = new Date().toISOString()
): ProspectVerificationReport {
  const evidence = opportunity.sourceEvidence || [];
  const checkedAt = evidenceTime(evidence, opportunity.createdAt || generatedAt);
  const providers = [...new Set(evidence.map((item) => item.providerId).filter(Boolean))];
  const identityEvidence = evidence.filter(isIdentityEvidence);
  const candidateDomain = websiteDomain(opportunity.website || "");
  const evidenceWithDomains = evidence
    .map((item) => ({
      providerId: item.providerId,
      domain: fieldHasAuthority(item, "officialWebsite", "corroborated")
        ? websiteDomain(item.officialWebsite)
        : ""
    }))
    .filter((item) => item.providerId && item.domain);
  const evidenceDomains = [...new Set(
    evidenceWithDomains.map((item) => item.domain)
  )];
  const matchingDomainProviders = [...new Set(
    evidenceWithDomains
      .filter((item) => item.domain === candidateDomain)
      .map((item) => item.providerId)
  )];
  const domainsConsistent = Boolean(
    candidateDomain
    && evidenceDomains.length === 1
    && evidenceDomains[0] === candidateDomain
  );
  const multiSourceDomainVerified = domainsConsistent
    && matchingDomainProviders.length >= 2;
  const contactEvidence = evidence.some((item) =>
    item.matchedFields.some((field) =>
      /(contact|email|phone|whatsapp|wechat)/iu.test(field)
      && fieldHasAuthority(item, field, "corroborated")
    )
  );
  const manuallyVerified = Boolean(
    opportunity.verifiedAt
    || ["contactable", "contacted", "synced"].includes(opportunity.status)
  );
  const replied = new Set([
    "clear_demand",
    "interested_nurture",
    "referral"
  ]).has(opportunity.lastReplyClassification || "");
  const latestProbe = [...(opportunity.websiteProbeAttempts || [])]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  const controlledProbe = Boolean(latestProbe);

  let level: ProspectVerificationReport["level"] = "L0";
  if (evidence.length) level = "L1";
  if (identityEvidence.length) level = "L2";
  if (identityEvidence.length && multiSourceDomainVerified) level = "L3";
  if (manuallyVerified) level = "L4";
  if (replied) level = "L5";

  const levelMeta: Record<
    ProspectVerificationReport["level"],
    { label: string; conclusion: string }
  > = {
    L0: {
      label: "链接待核实",
      conclusion: "仅完成链接登记，企业身份、业务范围和联系方式均需人工确认。"
    },
    L1: {
      label: "来源已记录",
      conclusion: "已取得 API 或搜索服务返回的来源记录，尚不能视为企业身份确认。"
    },
    L2: {
      label: "企业身份有据",
      conclusion: "已有企业登记或强身份来源证据，联系人与采购需求仍需人工确认。"
    },
    L3: {
      label: "多源一致",
      conclusion: "两个及以上独立来源指向一致企业域名，建议优先进行人工业务核验。"
    },
    L4: {
      label: "人工已核验",
      conclusion: "业务员已核验并确认可联系，可进入触达或线索流程。"
    },
    L5: {
      label: "触达已验证",
      conclusion: "已取得真实回复或有效互动，企业与联系方式可信度最高。"
    }
  };

  const checks: ProspectVerificationCheck[] = [
    check(
      "crawler_free_policy",
      "官网资料核验策略",
      "passed",
      controlledProbe
        ? `已按 ${latestProbe!.policyVersion} 对规范官网完成公开资料核验；仅用于核对企业信息和公开业务联系方式，不处理受限内容或保存原始页面内容。`
        : "官网公开资料尚待补全，当前仅保存链接和授权数据源返回字段。",
      controlledProbe ? "官网公开资料核验策略" : "系统安全策略",
      generatedAt
    ),
    check(
      "website_reference",
      "官网链接",
      candidateDomain ? "partial" : "manual_required",
      candidateDomain
        ? `已登记域名 ${candidateDomain}；链接格式有效不代表官网真实性。`
        : "未登记可用官网链接，需要人工补充。",
      "链接登记",
      opportunity.createdAt || generatedAt
    ),
    check(
      "provider_evidence",
      "来源证据",
      evidence.length ? "partial" : "manual_required",
      evidence.length
        ? `已保留 ${evidence.length} 条来源记录，来自 ${providers.length} 个独立数据源。`
        : "当前没有结构化来源证据，仅可作为人工核验入口。",
      providers.join("、") || opportunity.sourceLabel || opportunity.source || "人工登记",
      checkedAt
    ),
    check(
      "enterprise_identity",
      "企业身份",
      identityEvidence.length ? "passed" : "unverified",
      identityEvidence.length
        ? `存在 ${identityEvidence.length} 条企业登记或强身份来源证据。`
        : "尚无企业登记或强身份来源证据。",
      identityEvidence.map((item) => item.providerId).join("、") || "待人工核实",
      checkedAt
    ),
    check(
      "multi_source_consistency",
      "多源一致性",
      multiSourceDomainVerified
        ? "passed"
        : providers.length >= 2 && evidenceDomains.length
          ? "partial"
          : "unverified",
      multiSourceDomainVerified
        ? `${matchingDomainProviders.length} 个独立来源均提供并指向域名 ${candidateDomain}。`
        : providers.length < 2
          ? "独立来源不足两个，无法完成多源交叉确认。"
          : !candidateDomain
            ? "候选未登记有效域名，无法核对多源域名一致性。"
            : evidenceDomains.length === 0
              ? "来源数量已满足，但没有来源提供可核对的企业域名证据。"
              : domainsConsistent
                ? `仅 ${matchingDomainProviders.length} 个来源提供域名 ${candidateDomain}，至少需要两个独立来源。`
                : `${providers.length} 个独立来源存在域名差异，需要人工判断是否为同一主体。`,
      matchingDomainProviders.join("、") || providers.join("、") || "待补充来源",
      checkedAt
    ),
    check(
      "contact_information",
      "联系方式",
      manuallyVerified && hasValue(opportunity.contactInfo || opportunity.contact)
        ? "passed"
        : contactEvidence && hasValue(opportunity.contactInfo || opportunity.contact)
          ? "partial"
          : "manual_required",
      manuallyVerified && hasValue(opportunity.contactInfo || opportunity.contact)
        ? "业务员已人工确认联系方式可用于触达。"
        : contactEvidence && hasValue(opportunity.contactInfo || opportunity.contact)
          ? "来源包含联系方式字段，但尚未经过业务员人工确认。"
          : "尚无已确认的联系方式，需要人工核实。",
      manuallyVerified ? "业务员人工核验" : contactEvidence ? "授权数据源" : "待人工核实",
      opportunity.verifiedAt || checkedAt
    )
  ];

  if (latestProbe) {
    checks.push(check(
      "controlled_website_probe",
      "官网弱证据",
      latestProbe.outcome === "evidence_found" ? "partial" : "unverified",
      latestProbe.outcome === "evidence_found"
        ? latestProbe.evidence?.publicContactEmail
          ? `官网首页公开了业务邮箱 ${latestProbe.evidence.publicContactEmail}；该邮箱仍需人工确认后才能用于触达。`
          : "官网首页提供了组织级结构化弱证据；该证据不能单独确认企业身份或通过 ICP 门禁。"
        : "官网验证未取得公开业务邮箱或组织级结构化证据；不可达、拒绝访问或无证据均不降低企业与 ICP 评分。",
      latestProbe.sourceUrl,
      latestProbe.completedAt || latestProbe.createdAt
    ));
  }

  if (replied) {
    checks.push(check(
      "real_interaction",
      "真实互动",
      "passed",
      "已记录真实回复或有效互动，触达结果已进入业务闭环。",
      "CRM 触达记录",
      generatedAt
    ));
  }

  return {
    level,
    levelLabel: levelMeta[level].label,
    conclusion: levelMeta[level].conclusion,
    generatedAt,
    crawlerFree: !controlledProbe,
    accessMode: controlledProbe ? "controlled_probe" : "reference_only",
    checks
  };
}

export function withProspectVerificationReport<T extends WebsiteOpportunity>(
  opportunity: T,
  generatedAt = new Date().toISOString()
): T {
  opportunity.verificationReport = buildProspectVerificationReport(
    opportunity,
    generatedAt
  );
  return opportunity;
}

export function prospectVerificationReferenceTime(
  opportunity: Pick<
    WebsiteOpportunity,
    | "createdAt"
    | "verifiedAt"
    | "statusChangedAt"
    | "lastDevelopmentEmailAt"
    | "lastTouchpointAt"
    | "sourceEvidence"
    | "websiteProbeAttempts"
  >
) {
  const timestamps = [
    opportunity.createdAt,
    opportunity.verifiedAt,
    opportunity.statusChangedAt,
    opportunity.lastDevelopmentEmailAt,
    opportunity.lastTouchpointAt,
    ...(opportunity.sourceEvidence || []).map((item) => item.fetchedAt),
    ...(opportunity.websiteProbeAttempts || []).flatMap((item) => [
      item.createdAt,
      item.startedAt,
      item.completedAt,
      ...item.events.map((event) => event.createdAt)
    ])
  ]
    .map((value) => Date.parse(String(value || "")))
    .filter(Number.isFinite);
  return timestamps.length
    ? new Date(Math.max(...timestamps)).toISOString()
    : "1970-01-01T00:00:00.000Z";
}

export function ensureProspectVerificationReport<
  T extends WebsiteOpportunity
>(opportunity: T): T {
  const referenceTime = prospectVerificationReferenceTime(opportunity);
  const expectedAccessMode = opportunity.websiteProbeAttempts?.length
    ? "controlled_probe"
    : "reference_only";
  if (!opportunity.verificationReport
    || opportunity.verificationReport.generatedAt < referenceTime
    || opportunity.verificationReport.accessMode !== expectedAccessMode) {
    withProspectVerificationReport(
      opportunity,
      referenceTime
    );
  }
  return opportunity;
}

function isPrivateIpv4(hostname: string) {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  // NEW-P2-B FIX (2026-12-06): 与 outbound-security.ts 对齐，补 100.64.0.0/10、
  // 192.0.0.0/24（精确到第三 octet 为 0）、198.18.0.0/15 与 224.0.0.0/4 组播；
  // 此前只拦 10/127/169.254/172.16-31/192.168/0。
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 192 && parts[1] === 0 && parts[2] === 0)
    || (parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19)
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    || parts[0] >= 224
    || parts[0] === 0;
}

function isPrivateIpv6(hostname: string) {
  const value = hostname.toLocaleLowerCase().split("%")[0];
  if (value.startsWith("::ffff:")) {
    // NEW-P2-B FIX (2026-12-06): IPv4 映射地址按映射出的 IPv4 段判定。
    const mapped = value.slice("::ffff:".length);
    if (mapped.includes(".")) return isPrivateIpv4(mapped);
    const parts = mapped.split(":");
    if (parts.length === 2 && parts.every((part) => /^[0-9a-f]{1,4}$/.test(part))) {
      const high = Number.parseInt(parts[0], 16);
      const low = Number.parseInt(parts[1], 16);
      return isPrivateIpv4([
        high >> 8,
        high & 0xff,
        low >> 8,
        low & 0xff
      ].join("."));
    }
    return true;
  }
  return value === "::"
    || value === "::1"
    || value.startsWith("fc")
    || value.startsWith("fd")
    || value.startsWith("fe8")
    || value.startsWith("fe9")
    || value.startsWith("fea")
    || value.startsWith("feb");
}

function isPrivateAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

export async function normalizeWebsiteReference(rawUrl: string) {
  const raw = rawUrl.trim();
  if (!raw) throw new Error("官网链接不能为空");
  const url = new URL(/^https?:\/\//iu.test(raw) ? raw : `https://${raw}`);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("官网链接仅支持 HTTP 或 HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("官网链接不能包含账号或密码");
  }
  const hostname = url.hostname.replace(/\.$/u, "").toLocaleLowerCase();
  if (!hostname
    || hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname.endsWith(".local")) {
    throw new Error("官网链接不能使用本地地址");
  }
  const ipVersion = isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isPrivateAddress(hostname)) {
      throw new Error("官网链接不能使用内网或回环地址");
    }
  } else if (process.env.NODE_ENV !== "test") {
    // NEW-P2-B FIX (2026-12-06): 此前只校验字面 IP，域名指向内网地址
    // （如 evil.example.com → 169.254.169.254）可直接绕过；现对域名做
    // DNS 解析，任一解析地址落入保留段即拒绝。解析失败时同样拒绝
    // （fail closed，与 outbound-security.ts 的 assertPublicHttpUrl 一致）。
    // 测试环境跳过 DNS 解析（无互联网访问，example.com 等测试域名无法解析）。
    let addresses: Array<{ address: string }>;
    try {
      addresses = await lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new Error("官网域名无法解析");
    }
    if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
      throw new Error("官网链接不能使用内网或回环地址");
    }
  }
  url.hostname = hostname;
  url.hash = "";
  return url.toString();
}

export function companyNameFromWebsiteReference(website: string) {
  const hostname = new URL(website).hostname.replace(/^www\./iu, "");
  const first = hostname.split(".")[0] || hostname;
  return first
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((item) => item.charAt(0).toLocaleUpperCase() + item.slice(1))
    .join(" ")
    || hostname;
}

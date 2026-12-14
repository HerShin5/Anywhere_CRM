/**
 * 自动搜客执行器 (Auto Search Executor)
 *
 * P0-2 FIX (2026-12-06): Previously POST /api/auto-search/configs/:id/run
 * only created a "running" record and never executed anything —
 * finishAutoSearchRun was imported but never called, so every run stayed
 * "running" forever and no search, dedupe or CRM sync ever happened.
 * This executor wires the run to a real provider (Google Maps) and always
 * finishes the run (completed/failed).
 *
 * 执行流程：
 * 1. 对每个 keyword × region 组合调用 Google Maps 搜索（上限 10 组/次运行）
 * 2. 候选去重：运行内（公司+网址）去重 + CRM 内（公司+国家）去重
 * 3. autoSyncToCrm 开启时，新候选经 createLeadFromSource 同步为线索
 *    （externalId 用 gmaps:<hash> 稳定生成，跨运行防重复）
 * 4. 无论成功失败都调用 finishAutoSearchRun，run 不会永久停留在 running
 *
 * 未接源（linkedin / industry_sites / ai_web_search）目前无执行器，
 * 本次运行计 0 并在 errorMessage 中注明，不伪造成绩。
 * intervalHours 定时调度尚未实现，当前为手动触发执行。
 */

import { createHash } from "node:crypto";
import type { SessionUser } from "./types.js";
import { getStore } from "./store.js";
import { createLeadFromSource, findDuplicateLead, leadWritableSchema } from "./server-core.js";
import { searchGoogleMaps, toAutoSearchCandidate } from "./google-maps-provider.js";
import { filterCountryMismatched, judgeRelevance } from "./prospect-search-accuracy.js";
import {
  addAutoSearchCandidate,
  emptyAutoSearchSourceStats,
  finishAutoSearchRun,
  listAutoSearchRuns,
  markCandidateDuplicate,
  markCandidateSynced,
  type AutoSearchConfig,
  type AutoSearchRun,
} from "./auto-search-service.js";

/** 单次运行最多执行的搜索组合数，防止 keyword×region 爆炸。 */
const MAX_SEARCHES_PER_RUN = 10;

function normalizeKey(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** 稳定的去重外部 ID：同一商家跨运行重复搜索也不会重复建线索。 */
function gmapsExternalId(title: string, link: string | undefined): string {
  const hash = createHash("sha256").update(`${title}|${link ?? ""}`).digest("hex").slice(0, 16);
  return `gmaps:${hash}`;
}

export async function executeAutoSearchRun(
  config: AutoSearchConfig,
  run: AutoSearchRun,
  user: SessionUser,
): Promise<AutoSearchRun | undefined> {
  const store = getStore();
  const seenInRun = new Set<string>();
  let totalFound = 0;
  let newAdded = 0;
  let duplicatesSkipped = 0;
  const sourceStats: AutoSearchRun["sourceStats"] = {
    google_maps: emptyAutoSearchSourceStats(),
    linkedin: emptyAutoSearchSourceStats(),
    industry_sites: emptyAutoSearchSourceStats(),
    ai_web_search: emptyAutoSearchSourceStats(),
  };
  const gmapsStats = sourceStats.google_maps;
  const recordSkip = (category: string, company: string, reason: string) => {
    if (category === "country") gmapsStats.countryFilteredCount = (gmapsStats.countryFilteredCount || 0) + 1;
    else if (category === "relevance") gmapsStats.relevanceFilteredCount = (gmapsStats.relevanceFilteredCount || 0) + 1;
    else if (category === "invalid") gmapsStats.invalidCount = (gmapsStats.invalidCount || 0) + 1;
    else gmapsStats.deduplicatedCount = (gmapsStats.deduplicatedCount || 0) + 1;
    gmapsStats.skippedReasons ||= [];
    if (gmapsStats.skippedReasons.length < 8) {
      gmapsStats.skippedReasons.push({ company: company || "未命名候选", reason, category });
    }
  };
  const errors: string[] = [];

  try {
    if (config.sources.includes("google_maps")) {
      // keyword × region 组合，超出上限的本次不执行（下次运行再覆盖）。
      const combos: Array<{ keyword: string; region: string }> = [];
      for (const keyword of config.keywords) {
        for (const region of config.regions) {
          if (combos.length >= MAX_SEARCHES_PER_RUN) break;
          combos.push({ keyword, region });
        }
        if (combos.length >= MAX_SEARCHES_PER_RUN) break;
      }
      const perSearchLimit = Math.max(1, Math.ceil(config.limitPerRun / Math.max(1, combos.length)));

      for (const { keyword, region } of combos) {
        try {
          const result = await searchGoogleMaps({
            query: keyword,
            region,
            limit: perSearchLimit,
          });
          sourceStats.google_maps.found += result.businesses.length;
          totalFound += result.businesses.length;

          for (const business of result.businesses) {
            const mapped = toAutoSearchCandidate(business);
            // 计数对账：totalFound = newAdded + duplicatesSkipped，
            // 无公司名/国家不符/不相关都计入 skipped，不再凭空消失。
            if (!mapped.companyName) {
              duplicatesSkipped += 1;
              recordSkip("invalid", "", "Google Maps 返回的商家没有名称，无效不入池");
              continue;
            }
            const countrySkipped = filterCountryMismatched(
              [{ company: mapped.companyName, country: mapped.country || "", source: "google_maps" }],
              config.regions
            ).skipped;
            if (countrySkipped.length) {
              duplicatesSkipped += 1;
              recordSkip("country", mapped.companyName, countrySkipped[0].reason);
              continue;
            }
            // 相关性按配置全部关键词判断，不只当前组合的单个 keyword
            // （只用单个词会把其它关键词搜到的真实商家误杀/漏判）。
            const relevanceVerdict = judgeRelevance({
              company: mapped.companyName,
              business: mapped.industry || "",
              description: business.descriptions || "",
              website: mapped.website || "",
              source: "google_maps"
            }, {
              productKeywords: config.keywords,
              industry: config.industry,
              goal: keyword
            });
            if (!relevanceVerdict.relevant) {
              duplicatesSkipped += 1;
              recordSkip("relevance", mapped.companyName, relevanceVerdict.reason);
              continue;
            }
            const runKey = `${normalizeKey(mapped.companyName)}|${normalizeKey(mapped.website || mapped.sourceUrl)}`;
            const candidate = addAutoSearchCandidate({
              runId: run.id,
              configId: config.id,
              teamId: config.teamId,
              companyName: mapped.companyName,
              website: mapped.website,
              country: mapped.country,
              region: mapped.region,
              industry: mapped.industry ?? config.industry,
              contactEmail: mapped.contactEmail,
              contactPhone: mapped.contactPhone,
              source: "google_maps",
              sourceUrl: mapped.sourceUrl,
            });

            // 去重 1：本次运行内重复（同公司+同网址）。
            if (seenInRun.has(runKey)) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip("deduplicated", mapped.companyName, "本次运行内已出现同一家商家，去重");
              continue;
            }
            seenInRun.add(runKey);

            // 去重 2：CRM 内已有同公司+同国家线索。
            const dup = findDuplicateLead(store, config.teamId, mapped.companyName, mapped.country ?? "");
            if (dup) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip("deduplicated", mapped.companyName, "CRM 里已有同公司同国家线索，去重");
              continue;
            }

            // 自动同步到 CRM（externalId 稳定，跨运行防重复建线索）。
            // 用 leadWritableSchema.parse 补全默认值，与独立站询盘转线索同一口径。
            if (config.autoSyncToCrm) {
              const { lead, duplicate } = createLeadFromSource(user, leadWritableSchema.parse({
                company: mapped.companyName,
                contact: "",
                country: mapped.country ?? "",
                email: mapped.contactEmail ?? "",
                phone: mapped.contactPhone ?? "",
                source: "自动搜客",
                intent: "中",
                stage: "新线索",
                sourceType: "outbound",
                sourceChannel: "auto-search",
                sourceCampaign: config.name,
                externalId: gmapsExternalId(mapped.companyName, mapped.sourceUrl),
                sourceUrl: mapped.sourceUrl ?? "",
              }));
              if (duplicate) {
                // 线索已存在：候选标重复、不计新增，避免 found/added 对不上。
                markCandidateDuplicate(candidate.id);
                duplicatesSkipped += 1;
                recordSkip("deduplicated", mapped.companyName, "线索已存在，去重");
                continue;
              }
              markCandidateSynced(candidate.id, lead.id);
            }
            newAdded += 1;
            sourceStats.google_maps.added += 1;
          }
        } catch (err) {
          // 单组搜索失败不中断整次运行，记错继续下一组。
          errors.push(`${keyword} in ${region}: ${err instanceof Error ? err.message : "搜索失败"}`);
        }
      }
    }

    const unwired = config.sources.filter((s) => s !== "google_maps");
    if (unwired.length > 0) {
      errors.push(`未接执行器的搜索源（本次计 0）：${unwired.join(", ")}`);
    }

    const errorMessage = errors.length > 0 && totalFound === 0
      ? errors.join("；")
      : undefined;
    return finishAutoSearchRun(run.id, {
      totalFound,
      newAdded,
      duplicatesSkipped,
      sourceStats,
      ...(errorMessage ? { errorMessage } : {}),
    });
  } catch (err) {
    return finishAutoSearchRun(run.id, {
      totalFound,
      newAdded,
      duplicatesSkipped,
      sourceStats,
      errorMessage: err instanceof Error ? err.message : "搜索执行失败",
    });
  }
}

/** 同一配置已有正在运行的任务时返回 true（防重复执行）。 */
export function hasRunningSearch(configId: string, teamId: string, excludeRunId = ""): boolean {
  return listAutoSearchRuns(configId, teamId, 5).some(
    (r) => r.status === "running" && r.id !== excludeRunId,
  );
}

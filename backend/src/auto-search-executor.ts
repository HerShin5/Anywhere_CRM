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
 *
 * 2026-12-24（大哥批准）：网页抓取爬虫关联自动流——规则可选 web_scraper 源
 * （目标网址/国家地区/CSS 选择器/隐身模式），执行时复用 scrapling 抓取 +
 * candidatesFromScrape 抽公司，候选入池、公司+国家去重，autoSyncToCrm
 * 开启时同步为线索（sourceChannel=scrapling、externalId 与搜客页手动抓取
 * 同口径，跨入口防重复）。同时接通定时调度：scheduleEnabled 的规则按
 * intervalHours 自动跑（startAutoSearchScheduler），旧规则未勾选不定时。
 */

import { createHash } from "node:crypto";
import type { SessionUser } from "./types.js";
import { getStore } from "./store.js";
import { createLeadFromSource, exaApiKeyForTeam, findDuplicateLead, leadWritableSchema } from "./server-core.js";
import { searchGoogleMaps, toAutoSearchCandidate } from "./google-maps-provider.js";
import { filterCountryMismatched, judgeRelevance } from "./prospect-search-accuracy.js";
import { candidatesFromScrape, scrapeUrl, scraplingExternalId } from "./scrapling.js";
import { crawl4aiScrape, exaSearchCompanies, verifyEmail } from "./lead-tools.js";
import {
  addAutoSearchCandidate,
  createAutoSearchRun,
  emptyAutoSearchRunSourceStats,
  finishAutoSearchRun,
  listAllAutoSearchConfigs,
  listAutoSearchRuns,
  markCandidateDuplicate,
  markCandidateEmailStatus,
  markCandidateSynced,
  setAutoSearchNextRunAt,
  type AutoSearchConfig,
  type AutoSearchRun,
  type AutoSearchSourceStats,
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
  // 测试注入假抓取（不真抓外网）；生产走 scrapling scrapeUrl。
  deps: { scrape?: typeof scrapeUrl; verify?: typeof verifyEmail; exa?: typeof exaSearchCompanies; crawl4ai?: typeof crawl4aiScrape } = {},
): Promise<AutoSearchRun | undefined> {
  const store = getStore();
  const seenInRun = new Set<string>();
  let totalFound = 0;
  let newAdded = 0;
  let duplicatesSkipped = 0;
  const sourceStats: AutoSearchRun["sourceStats"] = emptyAutoSearchRunSourceStats();
  const gmapsStats = sourceStats.google_maps;
  const recordSkip = (stats: AutoSearchSourceStats, category: string, company: string, reason: string) => {
    if (category === "country") stats.countryFilteredCount = (stats.countryFilteredCount || 0) + 1;
    else if (category === "relevance") stats.relevanceFilteredCount = (stats.relevanceFilteredCount || 0) + 1;
    else if (category === "invalid") stats.invalidCount = (stats.invalidCount || 0) + 1;
    else stats.deduplicatedCount = (stats.deduplicatedCount || 0) + 1;
    stats.skippedReasons ||= [];
    if (stats.skippedReasons.length < 8) {
      stats.skippedReasons.push({ company: company || "未命名候选", reason, category });
    }
  };
  const errors: string[] = [];
  // 邮箱验证闸（reacher）：勾了 verifyEmails 且候选有邮箱才验；
  // invalid 返回 false 挡同步进线索（候选仍留池并标状态），unknown 不误杀。
  const emailGate = async (email: string | undefined): Promise<{ ok: boolean; status?: string }> => {
    if (!config.verifyEmails || !email) return { ok: true };
    const r = await (deps.verify ?? verifyEmail)(email);
    return { ok: r.status !== "invalid", status: r.status };
  };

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
              recordSkip(gmapsStats, "invalid", "", "Google Maps 返回的商家没有名称，无效不入池");
              continue;
            }
            const countrySkipped = filterCountryMismatched(
              [{ company: mapped.companyName, country: mapped.country || "", source: "google_maps" }],
              config.regions
            ).skipped;
            if (countrySkipped.length) {
              duplicatesSkipped += 1;
              recordSkip(gmapsStats, "country", mapped.companyName, countrySkipped[0].reason);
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
              recordSkip(gmapsStats, "relevance", mapped.companyName, relevanceVerdict.reason);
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
              recordSkip(gmapsStats, "deduplicated", mapped.companyName, "本次运行内已出现同一家商家，去重");
              continue;
            }
            seenInRun.add(runKey);

            // 去重 2：CRM 内已有同公司+同国家线索。
            const dup = findDuplicateLead(store, config.teamId, mapped.companyName, mapped.country ?? "");
            if (dup) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip(gmapsStats, "deduplicated", mapped.companyName, "CRM 里已有同公司同国家线索，去重");
              continue;
            }

            const gate = await emailGate(mapped.contactEmail);
            if (gate.status) markCandidateEmailStatus(candidate.id, gate.status);
            if (!gate.ok) {
              duplicatesSkipped += 1;
              recordSkip(gmapsStats, "invalid", mapped.companyName, "邮箱验证 invalid，不进线索");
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
                recordSkip(gmapsStats, "deduplicated", mapped.companyName, "线索已存在，去重");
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

    if (config.sources.includes("web_scraper")) {
      const scraperStats = sourceStats.web_scraper;
      const scraper = config.scraper;
      if (!scraper?.url?.trim()) {
        errors.push("网页抓取爬虫：规则里没填目标网址，本次没抓");
      } else {
        try {
          const country = scraper.country?.trim() || "";
          const result = scraper.engine === "crawl4ai"
            ? await (deps.crawl4ai ?? crawl4aiScrape)(scraper.url.trim(), config.limitPerRun)
            : await (deps.scrape ?? scrapeUrl)(config.teamId, {
                url: scraper.url.trim(),
                selectors: scraper.selectors ?? [],
                useStealth: scraper.useStealth,
                limit: config.limitPerRun,
              });
          const scraped = candidatesFromScrape(result, country).slice(0, config.limitPerRun);
          scraperStats.found += scraped.length;
          totalFound += scraped.length;
          for (const item of scraped) {
            const candidate = addAutoSearchCandidate({
              runId: run.id,
              configId: config.id,
              teamId: config.teamId,
              companyName: item.company,
              website: item.website,
              country,
              region: country,
              industry: config.industry || undefined,
              contactEmail: item.email || undefined,
              contactPhone: item.phone || undefined,
              source: "web_scraper",
              sourceUrl: scraper.url.trim(),
            });
            // 去重 1：本次运行内同公司+同国家（与其它源共用 seenInRun，跨源也去重）。
            const runKey = `scraper|${normalizeKey(item.company)}|${normalizeKey(country)}`;
            if (seenInRun.has(runKey)) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip(scraperStats, "deduplicated", item.company, "本次运行内已出现同一家公司，去重");
              continue;
            }
            seenInRun.add(runKey);
            // 去重 2：CRM 内已有同公司+同国家线索。
            if (findDuplicateLead(store, config.teamId, item.company, country)) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip(scraperStats, "deduplicated", item.company, "CRM 里已有同公司同国家线索，去重");
              continue;
            }
            const gate = await emailGate(item.email || undefined);
            if (gate.status) markCandidateEmailStatus(candidate.id, gate.status);
            if (!gate.ok) {
              duplicatesSkipped += 1;
              recordSkip(scraperStats, "invalid", item.company, "邮箱验证 invalid，不进线索");
              continue;
            }
            if (config.autoSyncToCrm) {
              const { lead, duplicate } = createLeadFromSource(user, leadWritableSchema.parse({
                company: item.company,
                contact: item.contact || "",
                country,
                email: item.email || "",
                phone: item.phone || "",
                source: "网页抓取爬虫",
                intent: "中",
                stage: "新线索",
                sourceType: "outbound",
                // 与搜客页手动抓取同一 channel/externalId 口径，同一页面两边抓不重复建。
                sourceChannel: "scrapling",
                sourceCampaign: config.name,
                externalId: scraplingExternalId(scraper.url.trim(), item.company),
                sourceUrl: scraper.url.trim().slice(0, 500),
              }));
              if (duplicate) {
                markCandidateDuplicate(candidate.id);
                duplicatesSkipped += 1;
                recordSkip(scraperStats, "deduplicated", item.company, "线索已存在，去重");
                continue;
              }
              markCandidateSynced(candidate.id, lead.id);
            }
            newAdded += 1;
            scraperStats.added += 1;
          }
          if (scraped.length === 0) {
            errors.push("网页抓取爬虫：页面抓到了，但没抽出公司（检查 CSS 选择器）");
          }
        } catch (err) {
          errors.push(`网页抓取爬虫：${err instanceof Error ? err.message : "抓取失败"}`);
        }
      }
    }

    if (config.sources.includes("exa")) {
      const exaStats = sourceStats.exa;
      try {
        const query = `${config.keywords.join(" ")} ${config.industry} companies in ${config.regions.join(", ")}`;
        const companies = await (deps.exa ?? exaSearchCompanies)(query, config.limitPerRun, exaApiKeyForTeam(config.teamId));
        exaStats.found += companies.length;
        totalFound += companies.length;
        for (const co of companies) {
          const name = co.title.split(/[|\-–—·]/)[0].trim().slice(0, 120);
          if (!name) { duplicatesSkipped += 1; recordSkip(exaStats, "invalid", "", "Exa 结果无公司名"); continue; }
          const candidate = addAutoSearchCandidate({
            runId: run.id, configId: config.id, teamId: config.teamId,
            companyName: name, website: co.url, country: config.regions[0],
            region: config.regions[0], industry: config.industry || undefined,
            source: "exa", sourceUrl: co.url,
          });
          const runKey = `exa|${normalizeKey(name)}|${normalizeKey(co.url)}`;
          if (seenInRun.has(runKey) || findDuplicateLead(store, config.teamId, name, config.regions[0] ?? "")) {
            markCandidateDuplicate(candidate.id);
            duplicatesSkipped += 1;
            recordSkip(exaStats, "deduplicated", name, "已存在，去重");
            continue;
          }
          seenInRun.add(runKey);
          if (config.autoSyncToCrm) {
            const { lead, duplicate } = createLeadFromSource(user, leadWritableSchema.parse({
              company: name, contact: "", country: config.regions[0] ?? "", email: "", phone: "",
              source: "Exa 找客户", intent: "中", stage: "新线索", sourceType: "outbound",
              sourceChannel: "exa", sourceCampaign: config.name,
              externalId: `exa:${createHash("sha256").update(co.url).digest("hex").slice(0, 16)}`,
              sourceUrl: co.url.slice(0, 500),
            }));
            if (duplicate) {
              markCandidateDuplicate(candidate.id);
              duplicatesSkipped += 1;
              recordSkip(exaStats, "deduplicated", name, "线索已存在，去重");
              continue;
            }
            markCandidateSynced(candidate.id, lead.id);
          }
          newAdded += 1;
          exaStats.added += 1;
        }
      } catch (err) {
        errors.push(`Exa：${err instanceof Error ? err.message : "搜索失败"}`);
      }
    }

    const unwired = config.sources.filter((s) => s !== "google_maps" && s !== "web_scraper" && s !== "exa");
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

/**
 * 定时调度判定（纯函数，可测）：只有明确勾选 scheduleEnabled 的启用规则
 * 才定时跑；nextRunAt 缺失（旧数据/异常）时不立刻跑，由 tick 先补一个
 * 间隔后的时间，避免上线调度瞬间把存量规则全跑一遍。
 */
export function isAutoSearchConfigDue(config: AutoSearchConfig, nowMs: number): boolean {
  if (config.status !== "active" || !config.scheduleEnabled) return false;
  if (!config.nextRunAt) return false;
  const dueMs = Date.parse(config.nextRunAt);
  return Number.isFinite(dueMs) && dueMs <= nowMs;
}

/** 规则主人账号 → 执行用的 SessionUser（只取必要字段，不带密码等敏感字段）。 */
function ownerSessionUser(config: AutoSearchConfig): SessionUser | null {
  const owner = getStore().users.find(
    (u) => u.id === config.ownerId && u.teamId === config.teamId && u.status === "active"
  );
  if (!owner) return null;
  return {
    id: owner.id,
    name: owner.name,
    email: owner.email,
    role: owner.role,
    teamId: owner.teamId,
    avatar: owner.avatar,
    authVersion: owner.authVersion ?? 1,
  };
}

/** 跑一轮调度：到期规则逐个触发（同规则已有运行中任务则跳过本轮）。返回本轮触发数。 */
export async function tickAutoSearchScheduler(nowMs = Date.now()): Promise<number> {
  let triggered = 0;
  for (const config of listAllAutoSearchConfigs()) {
    if (config.status !== "active" || !config.scheduleEnabled) continue;
    if (!config.nextRunAt) {
      // 勾了定时但没有下次时间：从现在起算一个间隔，不立刻跑。
      setAutoSearchNextRunAt(config.id, new Date(nowMs + config.intervalHours * 3_600_000).toISOString());
      continue;
    }
    if (!isAutoSearchConfigDue(config, nowMs)) continue;
    if (hasRunningSearch(config.id, config.teamId)) continue;
    const user = ownerSessionUser(config);
    if (!user) {
      // 主人账号已停用/删除：不跑，顺延一个间隔，避免每分钟刷日志。
      console.warn(`[auto-search] 规则「${config.name}」主人账号不可用，本次定时跳过`);
      setAutoSearchNextRunAt(config.id, new Date(nowMs + config.intervalHours * 3_600_000).toISOString());
      continue;
    }
    const run = createAutoSearchRun(config.id, config.teamId);
    triggered += 1;
    void executeAutoSearchRun(config, run, user).catch((error) => {
      console.error(`[auto-search] 定时运行「${config.name}」失败:`, error);
    });
  }
  return triggered;
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

/** 启动定时调度（幂等）。server.ts 在非 test 环境调用；首轮延迟 20 秒等模块状态灌回。 */
export function startAutoSearchScheduler(): void {
  if (schedulerTimer) return;
  if (process.env.AUTO_SEARCH_SCHEDULER_ENABLED === "false") return;
  const pollMs = Math.max(10_000, Number(process.env.AUTO_SEARCH_SCHEDULER_POLL_MS || 60_000));
  const first = setTimeout(() => {
    void tickAutoSearchScheduler().catch((error) => console.error("[auto-search] 调度 tick 失败:", error));
  }, 20_000);
  first.unref?.();
  schedulerTimer = setInterval(() => {
    void tickAutoSearchScheduler().catch((error) => console.error("[auto-search] 调度 tick 失败:", error));
  }, pollMs);
  schedulerTimer.unref?.();
}

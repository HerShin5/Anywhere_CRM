/**
 * 自动搜客服务 (Auto Search Service)
 *
 * 第二批功能 - 获客核心 (Batch 2)
 * 参考 Kevin 视频 #33、#26、#30：自动搜客优化、后台搜客
 *
 * 功能：
 * - 后台自动搜索潜在客户（Google Maps、LinkedIn、行业网站）
 * - 搜索结果自动同步到 CRM 客户列表
 * - 搜索条件可配置：行业、地区、规模、关键词
 * - 搜索结果去重（复用 prospect-dedupe）
 * - 记录搜索历史和结果统计
 *
 * 安全注意：
 * - 所有搜索任务按 teamId 隔离
 * - 搜索配置只能由本团队管理员修改
 * - 搜索结果写入 CRM 前必须去重校验
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "./types.js";
import {
  deleteModuleRecord,
  persistModuleRecord,
  registerModuleStateLoader
} from "./module-state-persistence.js";

// ============================================================
// 类型定义
// ============================================================

export type AutoSearchSource = "google_maps" | "linkedin" | "industry_sites" | "ai_web_search" | "web_scraper" | "exa";

/** 网页抓取爬虫源配置（2026-12-24 大哥批准关联自动流）：目标网址 + 国家/地区（去重用）+ CSS 选择器 + 隐身模式。 */
export interface AutoSearchScraperConfig {
  url: string;
  country: string;
  selectors: Array<{ name: string; css: string }>;
  useStealth: boolean;
  /** 抓取引擎：scrapling（CSS 选择器）| crawl4ai（JS 渲染转 markdown 抽公司） */
  engine?: "scrapling" | "crawl4ai";
}

export type AutoSearchStatus = "active" | "paused" | "completed" | "failed";

export interface AutoSearchConfig {
  id: string;
  teamId: string;
  ownerId: string;
  name: string;
  /** 行业，如：auto_parts, electronics, machinery */
  industry: string;
  /** 地区，如：Dubai, India, Pakistan */
  regions: string[];
  /** 关键词，如：auto parts distributor, car accessories wholesaler */
  keywords: string[];
  /** 公司规模：small | medium | large */
  companySize?: "small" | "medium" | "large";
  /** 搜索源 */
  sources: AutoSearchSource[];
  /** 每次搜索数量上限 */
  limitPerRun: number;
  /** 搜索间隔（小时） */
  intervalHours: number;
  /**
   * 是否按 intervalHours 定时自动运行（2026-12-24 接通调度）。
   * 旧规则没有这个字段 = 不定时，只手动触发，避免上线调度后
   * 存量规则被突然自动跑一遍；要定时须在规则里明确勾选。
   */
  scheduleEnabled?: boolean;
  /** 下次定时运行时间（scheduleEnabled 时维护；手动运行也会顺延） */
  nextRunAt?: string;
  /** 网页抓取爬虫源配置（sources 含 web_scraper 时必填） */
  scraper?: AutoSearchScraperConfig;
  /** 是否自动同步到 CRM */
  autoSyncToCrm: boolean;
  /** 同步前用 reacher 验证候选邮箱，invalid 不进线索（2026-12-24） */
  verifyEmails?: boolean;
  status: AutoSearchStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AutoSearchSourceStats {
  found: number;
  added: number;
  deduplicatedCount?: number;
  countryFilteredCount?: number;
  relevanceFilteredCount?: number;
  invalidCount?: number;
  skippedReasons?: Array<{ company: string; reason: string; category: string }>;
}

export function emptyAutoSearchSourceStats(): AutoSearchSourceStats {
  return {
    found: 0,
    added: 0,
    deduplicatedCount: 0,
    countryFilteredCount: 0,
    relevanceFilteredCount: 0,
    invalidCount: 0,
    skippedReasons: []
  };
}

/** 一次运行的全部分源账（新源只在这里加一处，各构造点共用，避免漏 web_scraper）。 */
export function emptyAutoSearchRunSourceStats(): Record<AutoSearchSource, AutoSearchSourceStats> {
  return {
    google_maps: emptyAutoSearchSourceStats(),
    linkedin: emptyAutoSearchSourceStats(),
    industry_sites: emptyAutoSearchSourceStats(),
    ai_web_search: emptyAutoSearchSourceStats(),
    web_scraper: emptyAutoSearchSourceStats(),
    exa: emptyAutoSearchSourceStats()
  };
}

export interface AutoSearchRun {
  id: string;
  configId: string;
  teamId: string;
  status: "running" | "completed" | "failed";
  /** 本次搜索到的原始数量 */
  totalFound: number;
  /** 去重后新增数量 */
  newAdded: number;
  /** 重复跳过数量 */
  duplicatesSkipped: number;
  /** 各来源统计（含分源剔除原因计数：found = added + 各类剔除） */
  sourceStats: Record<AutoSearchSource, AutoSearchSourceStats>;
  errorMessage?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AutoSearchCandidate {
  id: string;
  runId: string;
  configId: string;
  teamId: string;
  companyName: string;
  website?: string;
  country?: string;
  region?: string;
  industry?: string;
  contactEmail?: string;
  /** reacher 邮箱验证结果 safe|risky|invalid|unknown */
  emailStatus?: string;
  contactPhone?: string;
  source: AutoSearchSource;
  sourceUrl?: string;
  /** 去重状态 */
  dedupeStatus: "new" | "duplicate" | "pending";
  /** 是否已同步到 CRM */
  syncedToCrm: boolean;
  crmCustomerId?: string;
  discoveredAt: string;
}

// ============================================================
// 配置校验 Schema
// ============================================================

const scraperSelectorSchema = z.object({
  name: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, "选择器名称只允许字母数字 _ -"),
  css: z.string().trim().min(1).max(200).refine((v) => !/[\r\n;]/.test(v), "选择器 CSS 不含换行与分号")
}).strict();

export const autoSearchScraperSchema = z.object({
  url: z.string().trim().max(2000).default(""),
  country: z.string().trim().max(100).default(""),
  selectors: z.array(scraperSelectorSchema).max(10).default([]),
  useStealth: z.boolean().default(false),
  engine: z.enum(["scrapling", "crawl4ai"]).default("scrapling")
}).strict();

const autoSearchConfigBaseSchema = z.object({
  name: z.string().trim().min(1).max(100),
  // 行业/地区/关键词只在选了搜索类源时必填（纯爬虫规则不用填假数据），
  // 必填口径见 autoSearchConfigProblem。
  industry: z.string().trim().max(100).default(""),
  regions: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  keywords: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  companySize: z.enum(["small", "medium", "large"]).optional(),
  sources: z.array(z.enum(["google_maps", "linkedin", "industry_sites", "ai_web_search", "web_scraper", "exa"])).min(1).max(6),
  scraper: autoSearchScraperSchema.nullable().optional(),
  limitPerRun: z.number().int().min(1).max(100).default(20),
  intervalHours: z.number().int().min(1).max(168).default(24),
  scheduleEnabled: z.boolean().default(false),
  autoSyncToCrm: z.boolean().default(true),
  verifyEmails: z.boolean().default(false)
}).strict();

/**
 * 规则完整性口径（创建 schema 与编辑合并后共用）：
 * - 选了搜索类源（非爬虫）必须有行业+地区+关键词；
 * - 选了网页抓取爬虫必须有目标网址（http/https）+ 国家/地区（公司+国家去重用）。
 * 返回人话问题，null 表示没问题。
 */
export function autoSearchConfigProblem(input: {
  industry?: string;
  regions?: string[];
  keywords?: string[];
  sources: AutoSearchSource[];
  scraper?: AutoSearchScraperConfig | null;
}): string | null {
  if (input.sources.some((s) => s !== "web_scraper")) {
    if (!input.industry?.trim()) return "选了搜索源时必须填行业";
    if (!input.regions?.length) return "选了搜索源时必须填地区";
    if (!input.keywords?.length) return "选了搜索源时必须填关键词";
  }
  if (input.sources.includes("web_scraper")) {
    const url = input.scraper?.url?.trim() || "";
    if (!url) return "选了网页抓取爬虫时必须填目标网址";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return "爬虫目标网址格式不对，请填完整网址（https://…）";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "爬虫目标网址只允许 http/https";
    }
    if (!input.scraper?.country?.trim()) return "选了网页抓取爬虫时必须填国家/地区（去重用）";
  }
  return null;
}

export const autoSearchConfigSchema = autoSearchConfigBaseSchema.superRefine((value, ctx) => {
  const problem = autoSearchConfigProblem(value);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

export const autoSearchConfigUpdateSchema = autoSearchConfigBaseSchema.partial()
  .extend({
    status: z.enum(["active", "paused"]).optional(),
    // 编辑时允许传 null 清掉爬虫配置（取消勾选爬虫源）
    scraper: autoSearchScraperSchema.nullable().optional()
  }).strict();

export type CreateAutoSearchConfigInput = z.infer<typeof autoSearchConfigSchema>;
export type UpdateAutoSearchConfigInput = z.infer<typeof autoSearchConfigUpdateSchema>;

// ============================================================
// 搜索配置管理（内存存储，后续可迁移到 MySQL）
// ============================================================

const autoSearchConfigs = new Map<string, AutoSearchConfig>();
const autoSearchRuns = new Map<string, AutoSearchRun>();
const autoSearchCandidates = new Map<string, AutoSearchCandidate>();

// 止血第 1 件：配置/运行/候选 write-through 落库，重启灌回。
// 重启时仍是 running 的运行记录标记 failed（执行进程已不在）。
const AUTO_SEARCH_CONFIGS = "auto_search_configs";
const AUTO_SEARCH_RUNS = "auto_search_runs";
const AUTO_SEARCH_CANDIDATES = "auto_search_candidates";

function persistConfig(config: AutoSearchConfig) {
  persistModuleRecord(AUTO_SEARCH_CONFIGS, config.id, config.teamId,
    config as unknown as Record<string, unknown>);
}
function persistRun(run: AutoSearchRun) {
  persistModuleRecord(AUTO_SEARCH_RUNS, run.id, run.teamId,
    run as unknown as Record<string, unknown>);
}
function persistCandidate(candidate: AutoSearchCandidate) {
  persistModuleRecord(AUTO_SEARCH_CANDIDATES, candidate.id, candidate.teamId,
    candidate as unknown as Record<string, unknown>);
}

registerModuleStateLoader("auto-search", async (load) => {
  for (const record of await load(AUTO_SEARCH_CONFIGS)) {
    const config = record.payload as unknown as AutoSearchConfig;
    if (config?.id) autoSearchConfigs.set(config.id, config);
  }
  for (const record of await load(AUTO_SEARCH_RUNS)) {
    const run = record.payload as unknown as AutoSearchRun;
    if (!run?.id) continue;
    if (run.status === "running") {
      run.status = "failed";
      run.errorMessage = run.errorMessage || "服务重启，搜索运行中断";
      run.finishedAt = run.finishedAt || new Date().toISOString();
      persistRun(run);
    }
    autoSearchRuns.set(run.id, run);
  }
  for (const record of await load(AUTO_SEARCH_CANDIDATES)) {
    const candidate = record.payload as unknown as AutoSearchCandidate;
    if (candidate?.id) autoSearchCandidates.set(candidate.id, candidate);
  }
});

export function createAutoSearchConfig(
  input: CreateAutoSearchConfigInput,
  user: SessionUser
): AutoSearchConfig {
  const now = new Date().toISOString();
  const config: AutoSearchConfig = {
    id: `asc_${randomUUID()}`,
    teamId: user.teamId,
    ownerId: user.id,
    name: input.name,
    industry: input.industry,
    regions: input.regions,
    keywords: input.keywords,
    companySize: input.companySize,
    sources: input.sources,
    scraper: input.scraper ?? undefined,
    limitPerRun: input.limitPerRun,
    intervalHours: input.intervalHours,
    scheduleEnabled: input.scheduleEnabled,
    // 定时从创建时刻起算一个间隔后首跑，不创建完立刻自动跑。
    nextRunAt: input.scheduleEnabled
      ? new Date(Date.now() + input.intervalHours * 3_600_000).toISOString()
      : undefined,
    autoSyncToCrm: input.autoSyncToCrm,
    verifyEmails: input.verifyEmails,
    status: "active",
    createdAt: now,
    updatedAt: now
  };
  autoSearchConfigs.set(config.id, config);
  persistConfig(config);
  return config;
}

export function getAutoSearchConfig(id: string, teamId: string): AutoSearchConfig | undefined {
  const config = autoSearchConfigs.get(id);
  if (!config) return undefined;
  // 租户隔离：只能访问本团队的配置
  if (config.teamId !== teamId) return undefined;
  return config;
}

export interface AutoSearchConfigListItem extends AutoSearchConfig {
  lastRunAt?: string;
  lastRunStatus?: string;
  lastFound?: number;
  /** 最近一次运行新增候选数 / 失败原因（列表直接露面，别让失败只躺在运行记录里） */
  lastRunNewAdded?: number;
  lastRunError?: string;
  /** 最近一次运行的分源账（原始/入池/各类剔除+原因） */
  lastRunSourceStats?: AutoSearchRun["sourceStats"];
  totalFound: number;
  candidateCount: number;
}

export function listAutoSearchConfigs(teamId: string): AutoSearchConfigListItem[] {
  return [...autoSearchConfigs.values()]
    .filter((c) => c.teamId === teamId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((c) => {
      const runs = [...autoSearchRuns.values()]
        .filter((r) => r.configId === c.id && r.teamId === teamId)
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
      const last = runs[0];
      return {
        ...c,
        lastRunAt: last?.finishedAt || last?.startedAt,
        lastRunStatus: last?.status,
        lastFound: last?.totalFound,
        lastRunNewAdded: last?.newAdded,
        lastRunError: last?.errorMessage,
        lastRunSourceStats: last?.sourceStats,
        totalFound: runs.reduce((sum, r) => sum + (r.totalFound || 0), 0),
        candidateCount: [...autoSearchCandidates.values()]
          .filter((x) => x.configId === c.id && x.teamId === teamId).length,
      };
    });
}

export function updateAutoSearchConfig(
  id: string,
  input: UpdateAutoSearchConfigInput,
  teamId: string
): AutoSearchConfig | undefined {
  const config = getAutoSearchConfig(id, teamId);
  if (!config) return undefined;
  const { scraper, ...rest } = input;
  const updated: AutoSearchConfig = {
    ...config,
    ...rest,
    // scraper 传 null = 清掉爬虫配置；不传 = 保持原样
    ...(scraper === undefined ? {} : { scraper: scraper ?? undefined }),
    updatedAt: new Date().toISOString()
  };
  // 定时开关/间隔变了就从现在起重新算下次运行，避免改完立刻被调度跑一遍；
  // 关掉定时则清掉下次时间。只改 status（停用/启用）不动 nextRunAt：
  // 停用期间到期的，启用后下一轮调度会补跑一次（只跑一次，不连环补）。
  const scheduleTouched = input.scheduleEnabled !== undefined || input.intervalHours !== undefined;
  if (scheduleTouched) {
    updated.nextRunAt = updated.scheduleEnabled
      ? new Date(Date.now() + updated.intervalHours * 3_600_000).toISOString()
      : undefined;
  }
  autoSearchConfigs.set(id, updated);
  persistConfig(updated);
  return updated;
}

/** 调度器用：全部团队的规则（执行时仍按规则自己的 teamId/ownerId 落数据）。 */
export function listAllAutoSearchConfigs(): AutoSearchConfig[] {
  return [...autoSearchConfigs.values()];
}

/** 调度器维护 nextRunAt（不改 updatedAt，避免把规则顶到列表最前）。 */
export function setAutoSearchNextRunAt(id: string, nextRunAt: string | undefined): void {
  const config = autoSearchConfigs.get(id);
  if (!config) return;
  const updated = { ...config, nextRunAt };
  autoSearchConfigs.set(id, updated);
  persistConfig(updated);
}

export function deleteAutoSearchConfig(id: string, teamId: string): boolean {
  const config = getAutoSearchConfig(id, teamId);
  if (!config) return false;
  autoSearchConfigs.delete(id);
  deleteModuleRecord(AUTO_SEARCH_CONFIGS, id);
  return true;
}

// ============================================================
// 搜索运行记录
// ============================================================

export function createAutoSearchRun(configId: string, teamId: string): AutoSearchRun {
  const run: AutoSearchRun = {
    id: `asr_${randomUUID()}`,
    configId,
    teamId,
    status: "running",
    totalFound: 0,
    newAdded: 0,
    duplicatesSkipped: 0,
    sourceStats: emptyAutoSearchRunSourceStats(),
    startedAt: new Date().toISOString()
  };
  autoSearchRuns.set(run.id, run);
  persistRun(run);
  // 手动/定时只要跑了一次，定时下次就顺延一个间隔，避免手动跑完紧接着定时又跑。
  const config = autoSearchConfigs.get(configId);
  if (config?.scheduleEnabled) {
    setAutoSearchNextRunAt(
      configId,
      new Date(Date.parse(run.startedAt) + config.intervalHours * 3_600_000).toISOString()
    );
  }
  return run;
}

export function finishAutoSearchRun(
  runId: string,
  result: Pick<AutoSearchRun, "totalFound" | "newAdded" | "duplicatesSkipped" | "sourceStats"> & { errorMessage?: string }
): AutoSearchRun | undefined {
  const run = autoSearchRuns.get(runId);
  if (!run) return undefined;
  const finished: AutoSearchRun = {
    ...run,
    ...result,
    status: result.errorMessage ? "failed" : "completed",
    finishedAt: new Date().toISOString()
  };
  autoSearchRuns.set(runId, finished);
  persistRun(finished);
  return finished;
}

export function listAutoSearchRuns(configId: string, teamId: string, limit = 20): AutoSearchRun[] {
  return [...autoSearchRuns.values()]
    .filter((r) => r.configId === configId && r.teamId === teamId)
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .slice(0, limit);
}

export function getAutoSearchRunStats(teamId: string): {
  totalRuns: number;
  totalFound: number;
  totalAdded: number;
  totalDuplicates: number;
  /** 候选池里真实条数 */
  totalCandidates: number;
  /** 真正同步进线索的条数（候选 syncedToCrm），流水线「已进线索」用这个，
   *  不能用 totalAdded 冒充：没勾自动同步时新增的只是候选、没进线索。 */
  totalSynced: number;
  activeConfigs: number;
} {
  const runs = [...autoSearchRuns.values()].filter((r) => r.teamId === teamId);
  const configs = [...autoSearchConfigs.values()].filter((c) => c.teamId === teamId && c.status === "active");
  const candidates = [...autoSearchCandidates.values()].filter((c) => c.teamId === teamId);
  return {
    totalRuns: runs.length,
    totalFound: runs.reduce((sum, r) => sum + r.totalFound, 0),
    totalAdded: runs.reduce((sum, r) => sum + r.newAdded, 0),
    totalDuplicates: runs.reduce((sum, r) => sum + r.duplicatesSkipped, 0),
    totalCandidates: candidates.length,
    totalSynced: candidates.filter((c) => c.syncedToCrm).length,
    activeConfigs: configs.length
  };
}

// ============================================================
// 搜索候选管理
// ============================================================

export function addAutoSearchCandidate(
  candidate: Omit<AutoSearchCandidate, "id" | "discoveredAt" | "dedupeStatus" | "syncedToCrm">
): AutoSearchCandidate {
  const full: AutoSearchCandidate = {
    ...candidate,
    id: `asc_${randomUUID()}`,
    dedupeStatus: "pending",
    syncedToCrm: false,
    discoveredAt: new Date().toISOString()
  };
  autoSearchCandidates.set(full.id, full);
  persistCandidate(full);
  return full;
}

export function listAutoSearchCandidates(
  configId: string,
  teamId: string,
  limit = 50
): AutoSearchCandidate[] {
  return [...autoSearchCandidates.values()]
    .filter((c) => c.configId === configId && c.teamId === teamId)
    .sort((a, b) => (a.discoveredAt < b.discoveredAt ? 1 : -1))
    .slice(0, limit);
}

export function markCandidateSynced(candidateId: string, crmCustomerId: string): void {
  const candidate = autoSearchCandidates.get(candidateId);
  if (!candidate) return;
  const updated: AutoSearchCandidate = {
    ...candidate,
    syncedToCrm: true,
    crmCustomerId,
    dedupeStatus: "new"
  };
  autoSearchCandidates.set(candidateId, updated);
  persistCandidate(updated);
}

export function markCandidateDuplicate(candidateId: string): void {
  const candidate = autoSearchCandidates.get(candidateId);
  if (!candidate) return;
  const updated: AutoSearchCandidate = {
    ...candidate,
    dedupeStatus: "duplicate"
  };
  autoSearchCandidates.set(candidateId, updated);
  persistCandidate(updated);
}

export function markCandidateEmailStatus(candidateId: string, emailStatus: string): void {
  const candidate = autoSearchCandidates.get(candidateId);
  if (!candidate) return;
  const updated = { ...candidate, emailStatus };
  autoSearchCandidates.set(candidateId, updated);
  persistCandidate(updated);
}

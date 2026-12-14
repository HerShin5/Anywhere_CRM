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

export type AutoSearchSource = "google_maps" | "linkedin" | "industry_sites" | "ai_web_search";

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
  /** 是否自动同步到 CRM */
  autoSyncToCrm: boolean;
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

export const autoSearchConfigSchema = z.object({
  name: z.string().trim().min(1).max(100),
  industry: z.string().trim().min(1).max(100),
  regions: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  companySize: z.enum(["small", "medium", "large"]).optional(),
  sources: z.array(z.enum(["google_maps", "linkedin", "industry_sites", "ai_web_search"])).min(1).max(4),
  limitPerRun: z.number().int().min(1).max(100).default(20),
  intervalHours: z.number().int().min(1).max(168).default(24),
  autoSyncToCrm: z.boolean().default(true)
}).strict();

export const autoSearchConfigUpdateSchema = autoSearchConfigSchema.partial()
  .extend({ status: z.enum(["active", "paused"]).optional() }).strict();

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
    limitPerRun: input.limitPerRun,
    intervalHours: input.intervalHours,
    autoSyncToCrm: input.autoSyncToCrm,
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
  const updated: AutoSearchConfig = {
    ...config,
    ...input,
    updatedAt: new Date().toISOString()
  };
  autoSearchConfigs.set(id, updated);
  persistConfig(updated);
  return updated;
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
    sourceStats: {
      google_maps: emptyAutoSearchSourceStats(),
      linkedin: emptyAutoSearchSourceStats(),
      industry_sites: emptyAutoSearchSourceStats(),
      ai_web_search: emptyAutoSearchSourceStats()
    },
    startedAt: new Date().toISOString()
  };
  autoSearchRuns.set(run.id, run);
  persistRun(run);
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
  activeConfigs: number;
} {
  const runs = [...autoSearchRuns.values()].filter((r) => r.teamId === teamId);
  const configs = [...autoSearchConfigs.values()].filter((c) => c.teamId === teamId && c.status === "active");
  return {
    totalRuns: runs.length,
    totalFound: runs.reduce((sum, r) => sum + r.totalFound, 0),
    totalAdded: runs.reduce((sum, r) => sum + r.newAdded, 0),
    totalDuplicates: runs.reduce((sum, r) => sum + r.duplicatesSkipped, 0),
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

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
export const autoSearchConfigUpdateSchema = autoSearchConfigSchema.partial().strict();
// ============================================================
// 搜索配置管理（内存存储，后续可迁移到 MySQL）
// ============================================================
const autoSearchConfigs = new Map();
const autoSearchRuns = new Map();
const autoSearchCandidates = new Map();
export function createAutoSearchConfig(input, user) {
    const now = new Date().toISOString();
    const config = {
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
    return config;
}
export function getAutoSearchConfig(id, teamId) {
    const config = autoSearchConfigs.get(id);
    if (!config)
        return undefined;
    // 租户隔离：只能访问本团队的配置
    if (config.teamId !== teamId)
        return undefined;
    return config;
}
export function listAutoSearchConfigs(teamId) {
    return [...autoSearchConfigs.values()]
        .filter((c) => c.teamId === teamId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export function updateAutoSearchConfig(id, input, teamId) {
    const config = getAutoSearchConfig(id, teamId);
    if (!config)
        return undefined;
    const updated = {
        ...config,
        ...input,
        updatedAt: new Date().toISOString()
    };
    autoSearchConfigs.set(id, updated);
    return updated;
}
export function deleteAutoSearchConfig(id, teamId) {
    const config = getAutoSearchConfig(id, teamId);
    if (!config)
        return false;
    autoSearchConfigs.delete(id);
    return true;
}
// ============================================================
// 搜索运行记录
// ============================================================
export function createAutoSearchRun(configId, teamId) {
    const run = {
        id: `asr_${randomUUID()}`,
        configId,
        teamId,
        status: "running",
        totalFound: 0,
        newAdded: 0,
        duplicatesSkipped: 0,
        sourceStats: {
            google_maps: { found: 0, added: 0 },
            linkedin: { found: 0, added: 0 },
            industry_sites: { found: 0, added: 0 },
            ai_web_search: { found: 0, added: 0 }
        },
        startedAt: new Date().toISOString()
    };
    autoSearchRuns.set(run.id, run);
    return run;
}
export function finishAutoSearchRun(runId, result) {
    const run = autoSearchRuns.get(runId);
    if (!run)
        return undefined;
    const finished = {
        ...run,
        ...result,
        status: result.errorMessage ? "failed" : "completed",
        finishedAt: new Date().toISOString()
    };
    autoSearchRuns.set(runId, finished);
    return finished;
}
export function listAutoSearchRuns(configId, teamId, limit = 20) {
    return [...autoSearchRuns.values()]
        .filter((r) => r.configId === configId && r.teamId === teamId)
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
        .slice(0, limit);
}
export function getAutoSearchRunStats(teamId) {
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
export function addAutoSearchCandidate(candidate) {
    const full = {
        ...candidate,
        id: `asc_${randomUUID()}`,
        dedupeStatus: "pending",
        syncedToCrm: false,
        discoveredAt: new Date().toISOString()
    };
    autoSearchCandidates.set(full.id, full);
    return full;
}
export function listAutoSearchCandidates(configId, teamId, limit = 50) {
    return [...autoSearchCandidates.values()]
        .filter((c) => c.configId === configId && c.teamId === teamId)
        .sort((a, b) => (a.discoveredAt < b.discoveredAt ? 1 : -1))
        .slice(0, limit);
}
export function markCandidateSynced(candidateId, crmCustomerId) {
    const candidate = autoSearchCandidates.get(candidateId);
    if (!candidate)
        return;
    autoSearchCandidates.set(candidateId, {
        ...candidate,
        syncedToCrm: true,
        crmCustomerId,
        dedupeStatus: "new"
    });
}
export function markCandidateDuplicate(candidateId) {
    const candidate = autoSearchCandidates.get(candidateId);
    if (!candidate)
        return;
    autoSearchCandidates.set(candidateId, {
        ...candidate,
        dedupeStatus: "duplicate"
    });
}

/**
 * Google Maps 获客 API 路由
 *
 * 集成 gosom/google-maps-scraper (8,640 Stars, MIT)
 * GitHub: https://github.com/gosom/google-maps-scraper
 *
 * API：
 * - POST /api/google-maps/search - 搜索商家（关键词 + 地区）
 * - GET /api/google-maps/status - 检查 Docker 是否可用
 * - POST /api/google-maps/search-and-sync - 搜索并同步到 CRM 候选列表
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离（搜索结果写入候选时带 teamId）
 * - 输入严格校验，防止命令注入
 * - 搜索频率限制：同一团队 1 分钟内最多 5 次搜索
 */
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute, createLeadFromSource, findDuplicateLead, leadWritableSchema } from "../server-core.js";
import { entityDuplicateKey } from "../entity-duplicates.js";
import { getStore } from "../store.js";
import { checkDockerAvailable, searchGoogleMaps, toAutoSearchCandidate } from "../google-maps-provider.js";
import { addAutoSearchCandidate, createAutoSearchRun, finishAutoSearchRun, getAutoSearchConfig, listAutoSearchCandidates, markCandidateDuplicate, markCandidateSynced } from "../auto-search-service.js";
// ============================================================
// 请求校验 Schema
// ============================================================
const googleMapsSearchSchema = z.object({
    query: z.string().trim().min(1).max(200),
    region: z.string().trim().min(1).max(100),
    limit: z.number().int().min(1).max(100).default(20),
    extractEmail: z.boolean().default(false),
    lang: z.string().trim().min(2).max(5).default("en")
}).strict();
const searchAndSyncSchema = googleMapsSearchSchema.extend({
    configId: z.string().trim().min(1).max(100)
}).strict();
// ============================================================
// 搜索频率限制（内存，简单实现）
// ============================================================
const searchRateLimit = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 分钟
const RATE_LIMIT_MAX = 5; // 1 分钟最多 5 次
function checkRateLimit(teamId) {
    const now = Date.now();
    const timestamps = searchRateLimit.get(teamId) || [];
    // 清理过期记录
    const valid = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (valid.length >= RATE_LIMIT_MAX) {
        return false;
    }
    valid.push(now);
    searchRateLimit.set(teamId, valid);
    return true;
}
// ============================================================
// 路由注册
// ============================================================
export function registerGoogleMapsRoutes(app) {
    // 检查 Docker 是否可用
    app.get("/api/google-maps/status", requireAuth, asyncRoute(async (req, res) => {
        const available = await checkDockerAvailable();
        res.json({
            ok: true,
            dockerAvailable: available,
            message: available ? "Docker 可用，可以使用 Google Maps 搜索" : "Docker 不可用，请先安装 Docker"
        });
    }));
    // 搜索商家（不保存，仅返回结果）
    app.post("/api/google-maps/search", requireAuth, asyncRoute(async (req, res) => {
        // 频率限制
        if (!checkRateLimit(req.user.teamId)) {
            res.status(429).json({
                ok: false,
                message: "搜索过于频繁，请 1 分钟后再试（每分钟最多 5 次）"
            });
            return;
        }
        const parsed = googleMapsSearchSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "搜索参数无效", errors: parsed.error.issues });
            return;
        }
        const input = {
            query: parsed.data.query,
            region: parsed.data.region,
            limit: parsed.data.limit,
            extractEmail: parsed.data.extractEmail,
            lang: parsed.data.lang
        };
        try {
            const result = await searchGoogleMaps(input);
            res.json({
                ok: true,
                businesses: result.businesses,
                total: result.total,
                query: result.query,
                durationMs: result.durationMs
            });
        }
        catch (err) {
            const message = err instanceof Error ? err.message : "搜索失败";
            res.status(500).json({ ok: false, message });
        }
    }));
    // 搜索并同步到 CRM 候选列表（关联到自动搜客配置）
    app.post("/api/google-maps/search-and-sync", requireAuth, asyncRoute(async (req, res) => {
        // 频率限制
        if (!checkRateLimit(req.user.teamId)) {
            res.status(429).json({
                ok: false,
                message: "搜索过于频繁，请 1 分钟后再试（每分钟最多 5 次）"
            });
            return;
        }
        const parsed = searchAndSyncSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "搜索参数无效", errors: parsed.error.issues });
            return;
        }
        // 验证配置存在且属于本团队
        const config = getAutoSearchConfig(parsed.data.configId, req.user.teamId);
        if (!config) {
            res.status(404).json({ ok: false, message: "搜索配置不存在" });
            return;
        }
        const input = {
            query: parsed.data.query,
            region: parsed.data.region,
            limit: parsed.data.limit,
            extractEmail: parsed.data.extractEmail,
            lang: parsed.data.lang
        };
        // P0-6 FIX (2026-12-06)：之前 runId 是现场拼的假 id（`gmaps_${Date.now()}`），
        // 且循环里无条件添加候选：不去重（skippedCount 恒为 0、dedupeStatus 永远 pending），
        // 也不进 CRM。现在：建真实 run → 逐条去重 → 按配置同步进 CRM → 关闭 run。
        const run = createAutoSearchRun(config.id, req.user.teamId);
        try {
            const result = await searchGoogleMaps(input);
            // 已有候选（本配置 + 本团队）按「公司名 + 国家」建索引，用于去重。
            const seenKeys = new Set(listAutoSearchCandidates(config.id, req.user.teamId, 1000)
                .map((c) => entityDuplicateKey(c.companyName, c.country || "")));
            const store = getStore();
            let syncedCount = 0;
            let skippedCount = 0;
            let crmSyncedCount = 0;
            for (const business of result.businesses) {
                const candidateData = toAutoSearchCandidate(business);
                const companyName = candidateData.companyName.trim();
                const country = candidateData.country || "";
                if (!companyName) {
                    skippedCount++;
                    continue;
                }
                const key = entityDuplicateKey(companyName, country);
                // 去重三层：本次已见 / 本配置已有候选 / CRM 已有线索或客户。
                const duplicateInRun = seenKeys.has(key);
                const duplicateInCrm = !!findDuplicateLead(store, req.user.teamId, companyName, country)
                    || store.customers.some((c) => c.teamId === req.user.teamId
                        && entityDuplicateKey(c.company, c.country) === key);
                if (duplicateInRun || duplicateInCrm) {
                    const dupCandidate = addAutoSearchCandidate({
                        runId: run.id,
                        configId: config.id,
                        teamId: req.user.teamId,
                        companyName,
                        website: candidateData.website,
                        country,
                        region: candidateData.region,
                        industry: candidateData.industry,
                        contactEmail: candidateData.contactEmail,
                        contactPhone: candidateData.contactPhone,
                        source: "google_maps",
                        sourceUrl: candidateData.sourceUrl
                    });
                    markCandidateDuplicate(dupCandidate.id);
                    skippedCount++;
                    continue;
                }
                seenKeys.add(key);
                const candidate = addAutoSearchCandidate({
                    runId: run.id,
                    configId: config.id,
                    teamId: req.user.teamId,
                    companyName,
                    website: candidateData.website,
                    country,
                    region: candidateData.region,
                    industry: candidateData.industry,
                    contactEmail: candidateData.contactEmail,
                    contactPhone: candidateData.contactPhone,
                    source: "google_maps",
                    sourceUrl: candidateData.sourceUrl
                });
                syncedCount++;
                // 按配置同步进 CRM：建线索（createLeadFromSource 内含公司名 + 国家去重，
                // P0-4；若返回 duplicate 说明并发/重复，计入跳过）。
                if (config.autoSyncToCrm) {
                    const { lead, duplicate } = createLeadFromSource(req.user, leadWritableSchema.parse({
                        company: companyName,
                        contact: "",
                        country,
                        email: candidateData.contactEmail || "",
                        phone: candidateData.contactPhone || "",
                        source: "Google Maps 搜索",
                        intent: "中",
                        stage: "新线索",
                        inquiryContent: "",
                        sourceType: "outbound",
                        sourceChannel: "google_maps",
                        sourceCampaign: config.name,
                        externalId: "",
                        sourceUrl: candidateData.sourceUrl || ""
                    }));
                    if (duplicate) {
                        markCandidateDuplicate(candidate.id);
                        skippedCount++;
                        syncedCount--;
                    }
                    else {
                        markCandidateSynced(candidate.id, lead.id);
                        crmSyncedCount++;
                    }
                }
            }
            await store.persist().catch((err) => console.error("google-maps sync persist failed:", err));
            finishAutoSearchRun(run.id, {
                totalFound: result.total,
                newAdded: syncedCount,
                duplicatesSkipped: skippedCount,
                sourceStats: {
                    google_maps: { found: result.total, added: syncedCount },
                    linkedin: { found: 0, added: 0 },
                    industry_sites: { found: 0, added: 0 },
                    ai_web_search: { found: 0, added: 0 }
                }
            });
            res.json({
                ok: true,
                businesses: result.businesses,
                total: result.total,
                runId: run.id,
                syncedCount,
                skippedCount,
                crmSyncedCount,
                query: result.query,
                durationMs: result.durationMs,
                message: `搜索到 ${result.total} 个商家，新增 ${syncedCount} 个候选，跳过重复 ${skippedCount} 个，同步进 CRM ${crmSyncedCount} 个`
            });
        }
        catch (err) {
            const message = err instanceof Error ? err.message : "搜索失败";
            finishAutoSearchRun(run.id, {
                totalFound: 0,
                newAdded: 0,
                duplicatesSkipped: 0,
                sourceStats: {
                    google_maps: { found: 0, added: 0 },
                    linkedin: { found: 0, added: 0 },
                    industry_sites: { found: 0, added: 0 },
                    ai_web_search: { found: 0, added: 0 }
                },
                errorMessage: message
            });
            res.status(500).json({ ok: false, message });
        }
    }));
}

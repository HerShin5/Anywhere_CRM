/**
 * 自动搜客 API 路由
 *
 * 第二批功能 - 获客核心 (Batch 2)
 * 参考 Kevin 视频 #33、#26、#30：自动搜客优化、后台搜客
 *
 * API：
 * - POST /api/auto-search/configs - 创建搜索配置
 * - GET /api/auto-search/configs - 列出本团队搜索配置
 * - GET /api/auto-search/configs/:id - 获取单个配置
 * - PATCH /api/auto-search/configs/:id - 更新配置
 * - DELETE /api/auto-search/configs/:id - 删除配置
 * - POST /api/auto-search/configs/:id/run - 手动触发一次搜索
 * - GET /api/auto-search/configs/:id/runs - 搜索历史
 * - GET /api/auto-search/configs/:id/candidates - 搜索候选列表
 * - GET /api/auto-search/stats - 搜索统计
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离
 */

import type { Express } from "express";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import {
  autoSearchConfigProblem,
  autoSearchConfigSchema,
  autoSearchConfigUpdateSchema,
  createAutoSearchConfig,
  createAutoSearchRun,
  getAutoSearchConfig,
  getAutoSearchRunStats,
  listAutoSearchCandidates,
  listAutoSearchConfigs,
  listAutoSearchRuns,
  updateAutoSearchConfig,
  deleteAutoSearchConfig
} from "../auto-search-service.js";
import { executeAutoSearchRun, hasRunningSearch } from "../auto-search-executor.js";
import { auditOp } from "../audit-log.js";
import { getStore } from "../store.js";

export function registerAutoSearchRoutes(app: Express): void {
  // 创建搜索配置
  app.post("/api/auto-search/configs", requireAuth, asyncRoute(async (req, res) => {
    const parsed = autoSearchConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: parsed.error.issues[0]?.message || "搜索配置无效", errors: parsed.error.issues });
      return;
    }
    const config = createAutoSearchConfig(parsed.data, req.user!);
    auditOp(getStore(), req.user!, "新建自动搜客配置", `新建自动搜客配置「${config.name}」`, { objectLabel: config.name, objectHref: "#/lead-finder" });
    res.status(201).json({ ok: true, config });
  }));

  // 列出本团队搜索配置
  app.get("/api/auto-search/configs", requireAuth, asyncRoute(async (req, res) => {
    const configs = listAutoSearchConfigs(req.user!.teamId);
    res.json({ ok: true, configs });
  }));

  // 获取单个配置
  app.get("/api/auto-search/configs/:id", requireAuth, asyncRoute(async (req, res) => {
    const config = getAutoSearchConfig(req.params.id, req.user!.teamId);
    if (!config) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    res.json({ ok: true, config });
  }));

  // 更新配置
  app.patch("/api/auto-search/configs/:id", requireAuth, asyncRoute(async (req, res) => {
    const parsed = autoSearchConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: parsed.error.issues[0]?.message || "搜索配置无效", errors: parsed.error.issues });
      return;
    }
    // 编辑是 partial：合并旧规则后按创建同一口径校验（防只改 sources 选爬虫却没网址）。
    const existing = getAutoSearchConfig(req.params.id, req.user!.teamId);
    if (existing) {
      const problem = autoSearchConfigProblem({
        industry: parsed.data.industry ?? existing.industry,
        regions: parsed.data.regions ?? existing.regions,
        keywords: parsed.data.keywords ?? existing.keywords,
        sources: parsed.data.sources ?? existing.sources,
        scraper: parsed.data.scraper === undefined
          ? existing.scraper
          : (parsed.data.scraper ?? undefined)
      });
      if (problem) {
        res.status(400).json({ ok: false, message: problem });
        return;
      }
    }
    const config = updateAutoSearchConfig(req.params.id, parsed.data, req.user!.teamId);
    if (!config) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    auditOp(getStore(), req.user!, "更新自动搜客配置", `更新自动搜客配置「${config.name}」`, { objectLabel: config.name, objectHref: "#/lead-finder" });
    res.json({ ok: true, config });
  }));

  // 删除配置
  app.delete("/api/auto-search/configs/:id", requireAuth, asyncRoute(async (req, res) => {
    const existing = getAutoSearchConfig(req.params.id, req.user!.teamId);
    const ok = deleteAutoSearchConfig(req.params.id, req.user!.teamId);
    if (!ok) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    auditOp(getStore(), req.user!, "删除自动搜客配置", `删除自动搜客配置「${existing?.name || req.params.id}」`, { objectLabel: existing?.name || req.params.id, objectHref: "#/lead-finder" });
    res.json({ ok: true });
  }));

  // 手动触发一次搜索
  // P0-2 FIX (2026-12-06): Previously this only created a "running" record
  // and never executed anything (finishAutoSearchRun was never called, so
  // runs stayed "running" forever). Now it fires the real executor in the
  // background (Google Maps provider) and always finishes the run.
  // 定时调度由 startAutoSearchScheduler 按 scheduleEnabled+intervalHours 触发（见 executor）。
  app.post("/api/auto-search/configs/:id/run", requireAuth, asyncRoute(async (req, res) => {
    const config = getAutoSearchConfig(req.params.id, req.user!.teamId);
    if (!config) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    if (config.status !== "active") {
      res.status(400).json({ ok: false, message: "搜索配置未激活" });
      return;
    }
    // 防重复执行：同一配置已有正在运行的任务时拒绝。
    if (hasRunningSearch(config.id, req.user!.teamId)) {
      res.status(409).json({ ok: false, message: "该配置已有正在运行的搜索任务，请稍后再试" });
      return;
    }
    const run = createAutoSearchRun(config.id, req.user!.teamId);
    auditOp(getStore(), req.user!, "运行自动搜客", `手动运行自动搜客「${config.name}」`, { objectLabel: config.name, objectHref: "#/lead-finder" });
    // 后台执行（不阻塞响应）；执行器在 finally 中必定 finish run。
    void executeAutoSearchRun(config, run, req.user!).catch(() => {
      // 执行器内部已 finish run，此处仅防未处理 rejection。
    });
    res.status(202).json({
      ok: true,
      run,
      message: "搜索任务已启动，后台执行中，可通过搜索历史查看结果"
    });
  }));

  // 搜索历史
  app.get("/api/auto-search/configs/:id/runs", requireAuth, asyncRoute(async (req, res) => {
    const config = getAutoSearchConfig(req.params.id, req.user!.teamId);
    if (!config) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const runs = listAutoSearchRuns(config.id, req.user!.teamId, limit);
    res.json({ ok: true, runs });
  }));

  // 搜索候选列表
  app.get("/api/auto-search/configs/:id/candidates", requireAuth, asyncRoute(async (req, res) => {
    const config = getAutoSearchConfig(req.params.id, req.user!.teamId);
    if (!config) {
      res.status(404).json({ ok: false, message: "搜索配置不存在" });
      return;
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const candidates = listAutoSearchCandidates(config.id, req.user!.teamId, limit);
    res.json({ ok: true, candidates });
  }));

  // 搜索统计
  app.get("/api/auto-search/stats", requireAuth, asyncRoute(async (req, res) => {
    const stats = getAutoSearchRunStats(req.user!.teamId);
    res.json({ ok: true, stats });
  }));
}

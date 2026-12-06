/**
 * 多团队管理 + 日报自动汇总/推送 + 站内信公告/提醒 API 路由
 *
 * 第三批功能 - CRM 完善 (Batch 3, 2026-12-06)
 * 参考 Kevin 视频 #30：多团队管理、日报、站内信。
 *
 * 注意：手工日报与站内信收发已在 workspace.ts（/api/daily-reports、
 * /api/internal-messages）；本文件只补缺失的三块：
 * 1. 团队管理：创建/改名/成员列表/调动/业绩统计。
 * 2. 日报自动汇总（按日期实时汇总原始记录）与飞书/企微推送配置。
 * 3. 站内信公告广播、商机提醒（客户分配通知已接入认领接口）。
 *
 * 安全：
 * - 所有接口 requireAuth；全部按 teamId 隔离，跨团队一律 403。
 * - 团队管理与推送配置只允许本团队 admin / manager / super_admin。
 * - 推送 Webhook 地址创建/更新时经 assertPublicHttpUrl 校验，
 *   发送时不跟随重定向；列表接口只返回掩码地址。
 */
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import { createPushConfig, deletePushConfig, listPushConfigs, pushConfigCreateSchema, pushConfigUpdateSchema, updatePushConfig, buildTeamDailySummary, pushDailySummary, DailyReportAutoError } from "../daily-report-auto.js";
import { createTeam, getTeamById, getTeamStats, listTeamMembers, listTeams, teamCreateSchema, teamUpdateSchema, transferTeamMember, updateTeam, TeamManagementError } from "../team-management.js";
import { broadcastAnnouncement, notifyDealReminder } from "../team-notifications.js";
function sendTeamError(res, error) {
    if (error instanceof TeamManagementError || error instanceof DailyReportAutoError) {
        res.status(error.status).json({ ok: false, message: error.message });
        return true;
    }
    return false;
}
function dateRangeQuery(req) {
    return z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).parse(req.query);
}
export function registerTeamManagementRoutes(app) {
    // ---- 团队管理 ----
    app.get("/api/teams", requireAuth, (req, res) => {
        res.json({ ok: true, teams: listTeams(req.user) });
    });
    app.post("/api/teams", requireAuth, asyncRoute(async (req, res) => {
        const parsed = teamCreateSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "团队信息无效", errors: parsed.error.issues });
            return;
        }
        try {
            const team = createTeam(parsed.data, req.user);
            await getStore().persist();
            res.status(201).json({ ok: true, team });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.get("/api/teams/:id", requireAuth, (req, res) => {
        const team = getTeamById(req.params.id);
        if (!team || team.id !== req.user.teamId) {
            res.status(404).json({ ok: false, message: "团队不存在" });
            return;
        }
        res.json({ ok: true, team });
    });
    app.patch("/api/teams/:id", requireAuth, asyncRoute(async (req, res) => {
        const parsed = teamUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "团队信息无效", errors: parsed.error.issues });
            return;
        }
        try {
            const team = updateTeam(req.params.id, parsed.data, req.user);
            await getStore().persist();
            res.json({ ok: true, team });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.get("/api/teams/:id/members", requireAuth, (req, res) => {
        try {
            res.json({ ok: true, members: listTeamMembers(req.params.id, req.user) });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    });
    app.post("/api/teams/:id/members/transfer", requireAuth, asyncRoute(async (req, res) => {
        const parsed = z.object({ userId: z.string().min(1) }).safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "成员信息无效" });
            return;
        }
        try {
            const result = transferTeamMember(req.params.id, parsed.data.userId, req.user);
            await getStore().persist();
            res.json({ ok: true, ...result });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.get("/api/teams/:id/stats", requireAuth, (req, res) => {
        try {
            const query = dateRangeQuery(req);
            const today = new Date().toISOString().slice(0, 10);
            const from = query.from || today;
            const to = query.to || today;
            res.json({ ok: true, stats: getTeamStats(req.params.id, req.user, from, to) });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    });
    // ---- 日报自动汇总 ----
    app.get("/api/teams/:id/daily-summary", requireAuth, (req, res) => {
        try {
            const query = z.object({
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
            }).parse(req.query);
            const date = query.date || new Date().toISOString().slice(0, 10);
            res.json({ ok: true, summary: buildTeamDailySummary(req.params.id, date, req.user) });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    });
    // ---- 日报推送配置 ----
    app.get("/api/teams/:id/push-configs", requireAuth, (req, res) => {
        try {
            res.json({ ok: true, configs: listPushConfigs(req.params.id, req.user) });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    });
    app.post("/api/teams/:id/push-configs", requireAuth, asyncRoute(async (req, res) => {
        const parsed = pushConfigCreateSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "推送配置无效", errors: parsed.error.issues });
            return;
        }
        try {
            const config = createPushConfig(req.params.id, parsed.data, req.user);
            await getStore().persist();
            res.status(201).json({ ok: true, config });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.patch("/api/teams/:id/push-configs/:configId", requireAuth, asyncRoute(async (req, res) => {
        const parsed = pushConfigUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "推送配置无效", errors: parsed.error.issues });
            return;
        }
        try {
            const config = updatePushConfig(req.params.id, req.params.configId, parsed.data, req.user);
            await getStore().persist();
            res.json({ ok: true, config });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.delete("/api/teams/:id/push-configs/:configId", requireAuth, asyncRoute(async (req, res) => {
        try {
            deletePushConfig(req.params.id, req.params.configId, req.user);
            await getStore().persist();
            res.json({ ok: true });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    app.post("/api/teams/:id/daily-summary/push", requireAuth, asyncRoute(async (req, res) => {
        try {
            const query = z.object({
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
            }).parse(req.query);
            const date = query.date || new Date().toISOString().slice(0, 10);
            const result = await pushDailySummary(req.params.id, date, req.user);
            if (!result.ok) {
                res.status(502).json({ ok: false, message: `推送失败，机器人接口返回 ${result.status}`, result });
                return;
            }
            res.json({ ok: true, result });
        }
        catch (error) {
            if (!sendTeamError(res, error))
                throw error;
        }
    }));
    // ---- 站内信：公告广播 ----
    app.post("/api/teams/:id/announcements", requireAuth, asyncRoute(async (req, res) => {
        const parsed = z.object({
            subject: z.string().trim().min(1, "请填写公告主题").max(180),
            content: z.string().trim().min(1, "请填写公告内容").max(5000)
        }).safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "公告内容无效", errors: parsed.error.issues });
            return;
        }
        try {
            const result = broadcastAnnouncement(req.params.id, req.user, parsed.data.subject, parsed.data.content);
            await getStore().persist();
            res.status(201).json({ ok: true, ...result });
        }
        catch (error) {
            if (error instanceof Error) {
                res.status(403).json({ ok: false, message: error.message });
                return;
            }
            throw error;
        }
    }));
    // ---- 站内信：商机提醒 ----
    app.post("/api/teams/deals/:dealId/remind", requireAuth, asyncRoute(async (req, res) => {
        const parsed = z.object({
            reason: z.string().trim().max(1000).default("")
        }).safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "提醒内容无效" });
            return;
        }
        const store = getStore();
        const deal = store.deals.find((item) => item.id === req.params.dealId);
        if (!deal || deal.teamId !== req.user.teamId) {
            res.status(404).json({ ok: false, message: "商机不存在" });
            return;
        }
        const sent = notifyDealReminder(deal, req.user, parsed.data.reason);
        if (!sent) {
            res.status(400).json({ ok: false, message: "无法发送提醒（请检查权限与负责人状态）" });
            return;
        }
        await store.persist();
        res.json({ ok: true, dealId: deal.id, ownerId: deal.ownerId });
    }));
}

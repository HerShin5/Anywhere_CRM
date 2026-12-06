/**
* 日报自动生成与推送服务
*
* 第三批功能 - CRM 完善 (Batch 3, 2026-12-06)
* 参考 Kevin 视频 #30：日报。
*
* 现状：workspace.ts 已有手工日报（员工每天手填提交）。
* 本服务补上缺失的两块：
* 1. 自动汇总：按日期从客户/线索/跟进/商机/待办原始记录实时汇总
* 成团队日报（派生数据，不单独落表；历史查询同样按日期重算）。
* 2. 推送：按团队配置的飞书 / 企业微信机器人 Webhook，把汇总推出去。
*
* 注意：
* - Customer 没有 createdAt，新增客户数以当日认领事件
* （customerOwnershipEvents action=claimed）为准。
* - 日期比较用 ISO 字符串前 10 位（UTC 日期），与日报 reportDate
* 的 YYYY-MM-DD 口径一致。
*
* 安全：
* - 推送只允许管理员配置；webhook URL 创建/更新时必须通过
* assertPublicHttpUrl（拦截内网 IP、localhost、云元数据），
* 发送时 fetch 用 redirect: "manual"（N3 教训：跟随重定向
* 会绕过初始 URL 校验），10 秒超时。
* - 列表接口只返回掩码后的 webhook 地址。
*/
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assertPublicHttpUrl } from "./outbound-security.js";
import { getStore } from "./store.js";
export const pushConfigCreateSchema = z.object({
    channel: z.enum(["feishu", "wecom"]),
    webhookUrl: z.string().trim().min(1, "请填写 Webhook 地址").max(500),
    enabled: z.boolean().default(true),
    pushTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "推送时间格式应为 HH:mm").default("18:00")
});
export const pushConfigUpdateSchema = z.object({
    channel: z.enum(["feishu", "wecom"]).optional(),
    webhookUrl: z.string().trim().min(1).max(500).optional(),
    enabled: z.boolean().optional(),
    pushTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "推送时间格式应为 HH:mm").optional()
});
export class DailyReportAutoError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function isTeamManager(actor, teamId) {
    if (actor.teamId !== teamId)
        return false;
    return actor.role === "admin" || actor.role === "manager" || actor.role === "super_admin";
}
function requireTeamManager(actor, teamId) {
    if (!isTeamManager(actor, teamId)) {
        throw new DailyReportAutoError(403, "只有本团队管理员可以配置日报推送");
    }
}
/** 掩码 Webhook 地址：只保留协议 + 域名，路径全部打码。 */
export function maskWebhookUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        return `${parsed.protocol}//${parsed.host}/***`;
    }
    catch {
        return "***";
    }
}
export function publicPushConfig(config) {
    return { ...config, webhookUrl: maskWebhookUrl(config.webhookUrl) };
}
export function listPushConfigs(teamId, actor) {
    if (actor.teamId !== teamId) {
        throw new DailyReportAutoError(403, "只能查看本团队推送配置");
    }
    return getStore().dailyReportPushConfigs
        .filter((item) => item.teamId === teamId)
        .map(publicPushConfig);
}
export function createPushConfig(teamId, input, actor) {
    requireTeamManager(actor, teamId);
    const store = getStore();
    const existing = store.dailyReportPushConfigs.find((item) => item.teamId === teamId);
    if (existing) {
        throw new DailyReportAutoError(409, "本团队已配置日报推送，请修改现有配置");
    }
    const now = new Date().toISOString();
    const config = {
        id: `pushcfg_${randomUUID()}`,
        teamId,
        ...input,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now
    };
    store.dailyReportPushConfigs.push(config);
    return publicPushConfig(config);
}
export function updatePushConfig(teamId, configId, input, actor) {
    requireTeamManager(actor, teamId);
    const store = getStore();
    const config = store.dailyReportPushConfigs.find((item) => item.id === configId && item.teamId === teamId);
    if (!config)
        throw new DailyReportAutoError(404, "推送配置不存在");
    Object.assign(config, input, { updatedAt: new Date().toISOString() });
    return publicPushConfig(config);
}
export function deletePushConfig(teamId, configId, actor) {
    requireTeamManager(actor, teamId);
    const store = getStore();
    const index = store.dailyReportPushConfigs.findIndex((item) => item.id === configId && item.teamId === teamId);
    if (index < 0)
        throw new DailyReportAutoError(404, "推送配置不存在");
    store.dailyReportPushConfigs.splice(index, 1);
}
function inDay(iso, date) {
    return Boolean(iso && iso.slice(0, 10) === date);
}
export function buildTeamDailySummary(teamId, date, actor) {
    if (actor.teamId !== teamId) {
        throw new DailyReportAutoError(403, "只能查看本团队日报汇总");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new DailyReportAutoError(400, "日期格式应为 YYYY-MM-DD");
    }
    const store = getStore();
    const members = store.users.filter((user) => user.teamId === teamId && user.status === "active");
    const memberIds = new Set(members.map((user) => user.id));
    const memberName = new Map(members.map((user) => [user.id, user.name]));
    // 新增客户：Customer 无 createdAt，以当日认领事件为准（去重）。
    const claimed = store.customerOwnershipEvents.filter((event) => event.teamId === teamId && event.action === "claimed" && inDay(event.createdAt, date));
    const claimedCustomerIds = new Set(claimed.map((event) => event.customerId));
    const newLeads = store.leads.filter((item) => item.teamId === teamId && inDay(item.createdAt, date));
    const followups = store.customerActivities.filter((item) => inDay(item.createdAt, date) && memberIds.has(item.operatorId));
    const dealEvents = store.dealEvents.filter((item) => inDay(item.createdAt, date));
    const dealsById = new Map(store.deals.map((deal) => [deal.id, deal]));
    const teamDealEvents = dealEvents.filter((event) => {
        const deal = dealsById.get(event.dealId);
        return deal?.teamId === teamId;
    });
    const dealsAdvanced = teamDealEvents.filter((event) => event.type === "stage").length;
    const dealsWonEvents = teamDealEvents.filter((event) => event.type === "won");
    const dealsLostEvents = teamDealEvents.filter((event) => event.type === "lost");
    const wonDeals = store.deals.filter((deal) => deal.teamId === teamId && deal.stage === "成交" && inDay(deal.stageChangedAt, date));
    const todosCompleted = store.todos.filter((item) => item.teamId === teamId && item.done && inDay(item.completedAt, date)).length;
    const perMember = members.map((member) => {
        const memberWon = wonDeals.filter((deal) => deal.ownerId === member.id);
        return {
            userId: member.id,
            name: member.name,
            newCustomers: claimed.filter((event) => event.operatorId === member.id).length,
            newLeads: newLeads.filter((item) => item.ownerId === member.id).length,
            followups: followups.filter((item) => item.operatorId === member.id).length,
            dealsWon: memberWon.length
        };
    }).sort((a, b) => b.followups - a.followups || b.newCustomers - a.newCustomers);
    return {
        date,
        teamId,
        newCustomers: claimedCustomerIds.size,
        newLeads: newLeads.length,
        followupCount: followups.length,
        dealsAdvanced,
        dealsWon: dealsWonEvents.length,
        dealsLost: dealsLostEvents.length,
        wonAmount: wonDeals.reduce((sum, deal) => sum + (deal.amount || 0), 0),
        todosCompleted,
        activeMembers: members.length,
        perMember
    };
}
export function formatDailySummaryText(summary, teamName) {
    const lines = [
        `${summary.date} 日报汇总`,
        `新增客户 ${summary.newCustomers} · 新增线索 ${summary.newLeads} · 跟进 ${summary.followupCount} 次`,
        `商机推进 ${summary.dealsAdvanced} 次 · 成交 ${summary.dealsWon} 单 · 丢单 ${summary.dealsLost} 单`,
        `成交金额 ${summary.wonAmount.toLocaleString("zh-CN")} · 完成待办 ${summary.todosCompleted} 项 · 在职 ${summary.activeMembers} 人`
    ];
    const top = summary.perMember.filter((member) => member.followups > 0 || member.newCustomers > 0).slice(0, 5);
    if (top.length) {
        lines.push("成员表现：");
        for (const member of top) {
            lines.push(`- ${member.name}：跟进 ${member.followups} 次，新增客户 ${member.newCustomers}，新增线索 ${member.newLeads}，成交 ${member.dealsWon} 单`);
        }
    }
    return lines.join("\n");
}
/**
* 推送当日团队日报汇总到飞书 / 企业微信机器人。
* 校验顺序：配置存在且启用 → URL 通过公网校验 → fetch（不跟随重定向）。
*/
export async function pushDailySummary(teamId, date, actor) {
    requireTeamManager(actor, teamId);
    const store = getStore();
    const config = store.dailyReportPushConfigs.find((item) => item.teamId === teamId);
    if (!config) {
        throw new DailyReportAutoError(404, "本团队未配置日报推送，请先添加飞书或企业微信机器人 Webhook");
    }
    if (!config.enabled) {
        throw new DailyReportAutoError(400, "日报推送已停用，请先启用");
    }
    // SSRF 防护：先校验 URL 是公网地址，再发送。
    await assertPublicHttpUrl(config.webhookUrl);
    const summary = buildTeamDailySummary(teamId, date, actor);
    const team = store.teams.find((item) => item.id === teamId);
    const text = formatDailySummaryText(summary, team?.name || `团队 ${teamId}`);
    const payload = config.channel === "feishu"
        ? { msg_type: "text", content: { text } }
        : { msgtype: "text", text: { content: text } };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
        const response = await fetch(config.webhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            // N3 教训：不跟随重定向，302 到内网地址直接按失败处理。
            redirect: "manual",
            signal: controller.signal
        });
        return { ok: response.ok, channel: config.channel, status: response.status, summaryDate: date };
    }
    finally {
        clearTimeout(timer);
    }
}

import type { Express} from "express";
import { z} from "zod";
import { hasIamPermission, publicUser, requireAuth} from "../auth.js";
import { asyncRoute} from "../server-core.js";
import { getStore} from "../store.js";
import {
getFeishuConfig,
notifyFeishuEvent,
saveFeishuConfig,
sendFeishuText,
verifyFeishuWebhookToken,
type FeishuConfig,
type FeishuEventKind
} from "../feishu.js";

// ---------------------------------------------------------------------------
// 飞书对接路由（2026-12-07）。
// - 配置/测试：网页端配置机器人 Webhook（integration.manage 权限，密钥永不回显）。
// - 出站：新建客户 / 新建线索 / 意向升为高时自动推飞书（触发点在
// routes/customers.ts、routes/leads.ts，调 notifyFeishuEvent）。
// - 入站：POST /api/feishu/webhook（公开端点，token 验签）。
// 飞书事件订阅需先过 url_verification（回 challenge）；审批事件按下面约定的
// 字段回写 CRM：event.instanceId（CRM 审批实例 id）+ event.decision
// （approve/reject）+ event.operatorName（CRM 成员姓名，须能唯一对应到成员，
// 对不上时返回 400，不静默通过）。回写走审批服务 decideTask，与网页审批同口径。
// ---------------------------------------------------------------------------

const feishuConfigSchema = z.object({
webhookUrl: z.string().trim().max(500),
enabled: z.boolean().default(false),
events: z.object({
new_customer: z.boolean().default(true),
new_lead: z.boolean().default(true),
high_intent: z.boolean().default(true)
}).default({ new_customer: true, new_lead: true, high_intent: true}),
verificationToken: z.string().trim().max(200).default("")
});

function canManageFeishu(req: { user?: { role?: string} | null}): boolean {
const user = (req as { user?: Parameters<typeof hasIamPermission>[0]}).user;
if (!user) return false;
return hasIamPermission(user, "integration.manage");
}

export function registerFeishuRoutes(app: Express) {
app.get("/api/feishu/config", requireAuth, asyncRoute(async (req, res) => {
if (!canManageFeishu(req)) {
res.status(403).json({ message: "无权管理飞书对接"});
return;
}
const config = await getFeishuConfig(req.user!.teamId);
// 密钥类字段永不回显：只告诉前端配没配。
res.json({
config: {
webhookUrl: config.webhookUrl,
enabled: config.enabled,
events: config.events,
hasVerificationToken: config.verificationToken!== ""
}
});
}));

app.put("/api/feishu/config", requireAuth, asyncRoute(async (req, res) => {
if (!canManageFeishu(req)) {
res.status(403).json({ message: "无权管理飞书对接"});
return;
}
const body = feishuConfigSchema.parse(req.body);
const previous = await getFeishuConfig(req.user!.teamId);
const next: FeishuConfig = {
webhookUrl: body.webhookUrl,
enabled: body.enabled,
events: body.events,
// token 不传（空串）= 保持原值，不清空；要清空需显式传 null 以外的哨兵？这里约定：空串保持原值。
verificationToken: body.verificationToken || previous.verificationToken
};
if (next.enabled && next.webhookUrl) {
// 保存前先校验 URL 是公网地址，SSRF 拦截在配置时就拦，不等到推送时。
const { assertPublicHttpUrl} = await import("../outbound-security.js");
await assertPublicHttpUrl(next.webhookUrl);
}
await saveFeishuConfig(req.user!.teamId, next);
res.json({ ok: true});
}));

app.post("/api/feishu/test", requireAuth, asyncRoute(async (req, res) => {
if (!canManageFeishu(req)) {
res.status(403).json({ message: "无权管理飞书对接"});
return;
}
const config = await getFeishuConfig(req.user!.teamId);
if (!config.webhookUrl) {
res.status(400).json({ message: "请先配置飞书机器人 Webhook 地址"});
return;
}
const result = await sendFeishuText(
config.webhookUrl,
"飞书推送测试：连接正常。"
);
res.json({ ok: result.ok, status: result.status});
}));

app.post("/api/feishu/notify", requireAuth, asyncRoute(async (req, res) => {
if (!canManageFeishu(req)) {
res.status(403).json({ message: "无权管理飞书对接"});
return;
}
const body = z.object({
kind: z.enum(["new_customer", "new_lead", "high_intent"]),
company: z.string().trim().max(200).optional(),
country: z.string().trim().max(80).optional(),
contact: z.string().trim().max(100).optional(),
note: z.string().trim().max(1000).optional()
}).parse(req.body);
const kind = body.kind as FeishuEventKind;
const result = await notifyFeishuEvent(req.user!.teamId, kind, {
company: body.company,
country: body.country,
contact: body.contact,
ownerName: req.user!.name,
note: body.note
});
res.json(result);
}));

// 飞书事件订阅回调（公开端点，不走 requireAuth，靠 verificationToken 验签）。
app.post("/api/feishu/webhook", asyncRoute(async (req, res) => {
const body = (req.body || {}) as Record<string, unknown>;
// 1）飞书首次订阅校验：原样回 challenge。
if (body.type === "url_verification" && typeof body.challenge === "string") {
res.json({ challenge: body.challenge});
return;
}
const event = (body.event || body) as Record<string, unknown>;
const teamId = typeof event.teamId === "string"? event.teamId: "";
const presentedToken =
(typeof (req.headers["x-feishu-token"] as string | undefined) === "string"
? (req.headers["x-feishu-token"] as string)
: "") ||
(typeof event.token === "string"? event.token: "") ||
(typeof body.token === "string"? body.token: "");
// 验签需要知道是哪个团队的配置：payload 带 teamId 时用该团队，否则用默认团队配置。
// 单租户部署下团队只有一个，teamId 缺省时用第一个已配置团队的 token 校验。
const configTeamId = teamId || (await findConfiguredFeishuTeamId());
if (!configTeamId) {
res.status(400).json({ message: "飞书尚未配置"});
return;
}
const config = await getFeishuConfig(configTeamId);
if (!verifyFeishuWebhookToken(presentedToken, config)) {
res.status(401).json({ message: "飞书回调验签失败"});
return;
}
const eventType = String(event.type || event.event_type || "");
if (eventType === "approval_decision" || eventType === "approval") {
const outcome = await applyFeishuApprovalDecision(event, configTeamId);
res.json(outcome);
return;
}
// 其他事件先收下记日志，不报错（飞书重发机制下，未知事件返回 200 即可）。
console.info(`[feishu] 收到未处理事件：${eventType || "未知"}`);
res.json({ ok: true, ignored: true});
}));
}

/** 找到第一个配了飞书 webhook 的团队（单租户部署下即本公司团队）。 */
async function findConfiguredFeishuTeamId(): Promise<string> {
const store = getStore();
for (const user of store.users) {
if (!user.teamId) continue;
const config = await getFeishuConfig(user.teamId);
if (config.webhookUrl) return user.teamId;
}
return "";
}

/**
* 飞书审批回写：event 需带 instanceId（CRM 审批实例 id）、decision（approve/reject）、
* operatorName（CRM 成员姓名，须在团队内唯一对应到一名成员）。
* 回写走审批服务 decideTask，与网页端审批同一校验（只能由任务的审批人本人操作）。
*/
async function applyFeishuApprovalDecision(
event: Record<string, unknown>,
teamId: string
): Promise<Record<string, unknown>> {
const instanceId = String(event.instanceId || event.approval_instance_id || event.instance_id || "");
const rawDecision = String(event.decision || event.status || "").toLowerCase();
const decision = rawDecision === "approve" || rawDecision === "approved"? "approve"
: rawDecision === "reject" || rawDecision === "rejected"? "reject"
: "";
const operatorName = String(event.operatorName || event.operator_name || event.user_name || "").trim();
const comment = String(event.comment || "").slice(0, 1000);
if (!instanceId) return { ok: false, message: "审批回调缺少 instanceId"};
if (!decision) return { ok: false, message: "审批回调缺少 decision（approve/reject）"};
if (!operatorName) return { ok: false, message: "审批回调缺少 operatorName，无法对应到 CRM 成员"};
const store = getStore();
const candidates = store.users.filter(
(item) => item.teamId === teamId && item.status === "active" && item.name === operatorName
);
if (candidates.length === 0) {
return { ok: false, message: `审批人「${operatorName}」在 CRM 中不存在，无法回写`};
}
if (candidates.length > 1) {
return { ok: false, message: `审批人「${operatorName}」对应到多名成员，请在回调里改用 operatorUserId`};
}
const operator = publicUser(candidates[0]);
const service = store.approvalOperations;
if (!service) return { ok: false, message: "审批服务尚未就绪"};
const taskList = (await service.listTasks(operator, "pending")) as {
tasks?: Array<{ id: string; instanceId?: string; instance_id?: string}>;
};
const tasks = (taskList.tasks || []).filter(
(task) => task.instanceId === instanceId || task.instance_id === instanceId
);
if (!tasks.length) {
return { ok: false, message: "该审批实例下没有待处理的任务（可能已处理或审批人不对）"};
}
const results = [];
for (const task of tasks) {
const done = await service.decideTask(operator, task.id, decision as "approve" | "reject", {
comment,
idempotencyKey: `feishu:${instanceId}:${task.id}:${Date.now()}`
});
results.push({ taskId: task.id, done: Boolean(done)});
}
return { ok: true, instanceId, decision, tasks: results};
}

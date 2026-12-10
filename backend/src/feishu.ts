import { timingSafeEqual} from "node:crypto";
import { getAppSetting, setAppSetting} from "./app-settings.js";
import { assertPublicHttpUrl} from "./outbound-security.js";

// ---------------------------------------------------------------------------
// 飞书对接（2026-12-07，大哥要求：新客户 / 新线索 / 高意向客户自动推飞书；
// 飞书审批回写 CRM；至少有 webhook 接收端 + 消息推送接口）。
//
// 出站：走飞书「自定义机器人」Webhook（群机器人 incoming webhook），按团队配置，
// 与日报推送（daily-report-auto.ts）同口径：SSRF 校验 + 10 秒超时 + 不跟随重定向。
// 入站：POST /api/feishu/webhook，飞书事件订阅回调（url_verification + 审批事件），
// 用 verificationToken 验签（飞书事件订阅不加密时的 token 校验）。
// 配置存在 app_settings（KV），密钥类字段只存服务端，GET 接口永不回显。
// 通知一律 fire-and-forget：飞书挂了也不影响 CRM 主流程，只记日志。
// 本模块只导出纯服务函数（不依赖 Express），以后 AI 服务要推飞书可直接 import 调用。
// ---------------------------------------------------------------------------

export type FeishuEventKind = "new_customer" | "new_lead" | "high_intent";

export interface FeishuConfig {
/** 飞书自定义机器人 Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/…） */
webhookUrl: string;
enabled: boolean;
events: Record<FeishuEventKind, boolean>;
/** 入站 webhook 验签 token（飞书事件订阅里配的 verification token，可空） */
verificationToken: string;
}

export const FEISHU_EVENT_LABELS: Record<FeishuEventKind, string> = {
new_customer: "新客户",
new_lead: "新线索",
high_intent: "高意向客户"
};

function feishuConfigKey(teamId: string): string {
return `feishu_config:${teamId}`;
}

function emptyConfig(): FeishuConfig {
return {
webhookUrl: "",
enabled: false,
events: { new_customer: true, new_lead: true, high_intent: true},
verificationToken: ""
};
}

export async function getFeishuConfig(teamId: string): Promise<FeishuConfig> {
const raw = await getAppSetting(feishuConfigKey(teamId));
if (!raw) return emptyConfig();
try {
const parsed = JSON.parse(raw) as Partial<FeishuConfig>;
return {
webhookUrl: typeof parsed.webhookUrl === "string"? parsed.webhookUrl: "",
enabled: parsed.enabled === true,
events: {
new_customer: parsed.events?.new_customer!== false,
new_lead: parsed.events?.new_lead!== false,
high_intent: parsed.events?.high_intent!== false
},
verificationToken: typeof parsed.verificationToken === "string"? parsed.verificationToken: ""
};
} catch {
return emptyConfig();
}
}

export async function saveFeishuConfig(teamId: string, config: FeishuConfig): Promise<void> {
await setAppSetting(feishuConfigKey(teamId), JSON.stringify(config));
}

/** 飞书自定义机器人发文本消息；URL 必须先过公网 SSRF 校验。 */
export async function sendFeishuText(
webhookUrl: string,
text: string
): Promise<{ ok: boolean; status: number}> {
await assertPublicHttpUrl(webhookUrl);
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 10_000);
try {
const response = await fetch(webhookUrl, {
method: "POST",
headers: { "Content-Type": "application/json"},
body: JSON.stringify({ msg_type: "text", content: { text}}),
redirect: "manual",
signal: controller.signal
});
return { ok: response.ok, status: response.status};
} finally {
clearTimeout(timer);
}
}

export interface FeishuEventData {
company?: string;
country?: string;
contact?: string;
ownerName?: string;
source?: string;
amount?: number;
intent?: string;
note?: string;
}

export function formatFeishuEventMessage(kind: FeishuEventKind, data: FeishuEventData): string {
const lines = [`${FEISHU_EVENT_LABELS[kind]}`];
if (data.company) lines.push(`公司：${data.company}`);
if (data.country) lines.push(`国家：${data.country}`);
if (data.contact) lines.push(`联系人：${data.contact}`);
if (data.ownerName) lines.push(`负责人：${data.ownerName}`);
if (data.source) lines.push(`来源：${data.source}`);
if (typeof data.amount === "number") lines.push(`金额：${data.amount}`);
if (data.intent) lines.push(`意向：${data.intent}`);
if (data.note) lines.push(data.note);
return lines.join("\n");
}

/**
* 业务事件推飞书（fire-and-forget，永不抛错到调用方）。
* 调用点：新建客户 / 新建线索 / 意向升为高（见 routes/customers.ts、routes/leads.ts）。
* 以后 AI 服务（意向分级、自动回复）要推飞书，直接调这个函数即可。
*/
export async function notifyFeishuEvent(
teamId: string,
kind: FeishuEventKind,
data: FeishuEventData
): Promise<{ sent: boolean; reason?: string}> {
try {
const config = await getFeishuConfig(teamId);
if (!config.enabled ||!config.webhookUrl) return { sent: false, reason: "未配置飞书推送"};
if (!config.events[kind]) return { sent: false, reason: `事件 ${kind} 未启用`};
const result = await sendFeishuText(config.webhookUrl, formatFeishuEventMessage(kind, data));
if (!result.ok) return { sent: false, reason: `飞书返回 HTTP ${result.status}`};
return { sent: true};
} catch (error) {
console.warn(`[feishu] ${kind} 推送失败：`, error instanceof Error? error.message: "未知错误");
return { sent: false, reason: "推送异常"};
}
}

/**
 * 入站 webhook token 校验（fail-closed）：未配 verificationToken 时一律拒绝入站，
 * 不再放行空 token 请求——否则任何人都能伪造审批回写。配了则恒定时间比对。
 */
export function verifyFeishuWebhookToken(
presented: string,
config: FeishuConfig
): boolean {
if (!config.verificationToken || !presented) return false;
const expected = Buffer.from(config.verificationToken);
const actual = Buffer.from(presented);
return actual.length === expected.length && timingSafeEqual(actual, expected);
}

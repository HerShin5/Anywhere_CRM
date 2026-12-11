import { getAppSetting, setAppSetting } from "./app-settings.js";
import { randomIdSuffix } from "./ids.js";
import { getStore } from "./store.js";

// ---------------------------------------------------------------------------
// 企业微信对接（2026-12-07，大哥要求完整对接：CRM 里收发企微消息、同步客户）。
//
// 注意与现有「企微指令」流的区别：routes/communication.ts 里的回调收的是公司内部
// 成员发来的指令（查待办/查客户/查商机）；这里补的是「客户联系」流：
//   出站：给外部联系人（客户）发消息；入站：客户发来的消息进 CRM（wecom_messages）；
//   同步：拉取外部联系人，建/更新客户档案（按外部 userid + 公司+国家去重）。
// 配置存在 app_settings（KV），secret 只存服务端，GET 接口永不回显。
// 企微 API 域名固定为 qyapi.weixin.qq.com（非用户输入，无 SSRF 面）；
// 每次调用 10 秒超时，不跟随重定向。
// 本模块只导出纯服务函数（不依赖 Express），以后 AI 服务要发企微可直接 import 调用。
// ---------------------------------------------------------------------------

export interface WeComConfig {
  /** 企业 corpId */
  corpId: string;
  /** 自建应用 agentId */
  agentId: string;
  /** 应用 secret（只存服务端，永不回显） */
  secret: string;
  enabled: boolean;
}

export interface WeComExternalContact {
  externalUserid: string;
  name: string;
  position: string;
  corpName: string;
  corpFullName: string;
}

function wecomConfigKey(teamId: string): string {
  return `wecom_config:${teamId}`;
}

export async function getWeComConfig(teamId: string): Promise<WeComConfig> {
  const raw = await getAppSetting(wecomConfigKey(teamId));
  if (!raw) return { corpId: "", agentId: "", secret: "", enabled: false };
  try {
    const parsed = JSON.parse(raw) as Partial<WeComConfig>;
    return {
      corpId: typeof parsed.corpId === "string" ? parsed.corpId : "",
      agentId: typeof parsed.agentId === "string" ? parsed.agentId : "",
      secret: typeof parsed.secret === "string" ? parsed.secret : "",
      enabled: parsed.enabled === true
    };
  } catch {
    return { corpId: "", agentId: "", secret: "", enabled: false };
  }
}

export async function saveWeComConfig(teamId: string, config: WeComConfig): Promise<void> {
  await setAppSetting(wecomConfigKey(teamId), JSON.stringify(config));
}

const WECOM_API_BASE = "https://qyapi.weixin.qq.com";

interface TokenCacheEntry {
  token: string;
  expiresAt: number;
}
const tokenCache = new Map<string, TokenCacheEntry>();

async function wecomFetch(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${WECOM_API_BASE}${path}`, {
      ...init,
      redirect: "manual",
      signal: controller.signal
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || Number(data.errcode || 0) !== 0) {
      throw new Error(`企业微信接口失败（${path}）：${String(data.errmsg || response.status)}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** 取 access_token（内存缓存，提前 60 秒过期；失败直接抛错，调用方给明确提示）。 */
export async function getWeComAccessToken(teamId: string): Promise<string> {
  const cached = tokenCache.get(teamId);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const config = await getWeComConfig(teamId);
  if (!config.corpId || !config.secret) {
    throw new Error("企业微信未配置：请先在设置里填写 corpId 与应用 secret");
  }
  const data = await wecomFetch(
    `/cgi-bin/gettoken?corpid=${encodeURIComponent(config.corpId)}&corpsecret=${encodeURIComponent(config.secret)}`
  );
  const token = String(data.access_token || "");
  if (!token) throw new Error("企业微信 gettoken 未返回 access_token");
  tokenCache.set(teamId, { token, expiresAt: Date.now() + 110 * 60 * 1000 });
  return token;
}

/** 拉取全部外部联系人 userid（客户联系权限需要已开通）。 */
export async function listWeComExternalContacts(teamId: string): Promise<string[]> {
  const token = await getWeComAccessToken(teamId);
  const data = await wecomFetch(`/cgi-bin/externalcontact/list?access_token=${token}`);
  const ids = data.external_userid;
  return Array.isArray(ids) ? ids.map(String) : [];
}

/** 取单个外部联系人详情（姓名/职位/公司）。 */
export async function getWeComExternalContact(
  teamId: string,
  externalUserid: string
): Promise<WeComExternalContact> {
  const token = await getWeComAccessToken(teamId);
  const data = await wecomFetch(
    `/cgi-bin/externalcontact/get?access_token=${token}&external_userid=${encodeURIComponent(externalUserid)}`
  );
  const contact = (data.external_contact || {}) as Record<string, unknown>;
  const follow = (data.follow_user || []) as Record<string, unknown>[];
  const remark = String((follow[0] as Record<string, unknown> | undefined)?.remark || "");
  return {
    externalUserid,
    name: String(contact.name || remark || externalUserid),
    position: String(contact.position || ""),
    corpName: String(contact.corp_name || ""),
    corpFullName: String(contact.corp_full_name || "")
  };
}

/** 给外部联系人（客户）发文本消息。 */
export async function sendWeComExternalTextMessage(
  teamId: string,
  externalUserid: string,
  content: string
): Promise<{ ok: boolean; msgid: string }> {
  const config = await getWeComConfig(teamId);
  if (!config.enabled) throw new Error("企业微信推送未启用");
  if (!config.agentId) throw new Error("企业微信未配置 agentId");
  const token = await getWeComAccessToken(teamId);
  const data = await wecomFetch(`/cgi-bin/externalcontact/message/send?access_token=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      touser: externalUserid,
      msgtype: "text",
      agentid: Number(config.agentId),
      text: { content }
    })
  });
  return { ok: true, msgid: String(data.msgid || "") };
}

/**
 * 入站外部客户消息落库（供企微回调调用）。
 * 外部联系人 userid 以 "wo" 开头；按 teamId + 外部 userid 找到客户后记一条
 * wecom_messages（status pending，待客服处理）；找不到客户时返回 false，
 * 调用方回通用提示，不静默丢消息、不报错给企微（避免企微反复重推）。
 */
export async function recordWeComExternalCustomerMessage(
  teamId: string,
  externalUserid: string,
  content: string
): Promise<boolean> {
  const store = getStore();
  const customer = store.customers.find(
    (item) => item.teamId === teamId && item.wecomExternalUserId === externalUserid
  );
  if (!customer) return false;
  store.wecomMessages.unshift({
    id: `wm_${Date.now()}_${randomIdSuffix()}`,
    customerId: customer.id,
    summary: content.slice(0, 500),
    ownerId: customer.ownerId,
    teamId,
    status: "pending"
  });
  await store.persist();
  return true;
}

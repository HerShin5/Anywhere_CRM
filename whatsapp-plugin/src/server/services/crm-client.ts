import jwt from "jsonwebtoken";

/**
 * 插件读 CRM 数据的唯一通道。
 *
 * 为什么是「自签 token」而不是让用户配一个 Key：插件持有**独立服务密钥**
 * （`PLUGIN_TOKEN_SECRET`，2026-12-16 起与主 JWT_SECRET 分离），也**共用同一个库**。
 * 插件替某个 owner 签一枚 aud=anywhere-crm-plugin-service 的短时效服务令牌，
 * 后端 requireAuth 只在白名单路径上接受、仍按**那个人的身份与权限**读 CRM 数据 ——
 * 这也是「按手机号把 WhatsApp 会话关联到 CRM 客户」能成立的原因
 * （`GET /api/customers` 只返回这个人自己的客户，且只有 owner 本人能看到 `whatsapp` 号码字段）。
 * 这把钥匙伪造不了网页会话（aud/密钥都不同），泄露的影响面锁死在白名单接口。
 *
 * 这段原本长在 `automation-rhythm.ts` 里。抽出来是因为它一旦分叉就很坑：issuer / audience / TTL
 * 三处必须与 CRM 的 `auth.ts` 逐字一致，两处各签一份时表现是「一条通道能用、另一条 401」。
 */
export function crmIdentityToken(secret: string, userId: string): string {
  return jwt.sign({ ver: 1, scope: "whatsapp-plugin-service" }, secret, {
    subject: userId,
    issuer: "anywhere-crm",
    audience: "anywhere-crm-plugin-service",
    expiresIn: "10m",
    algorithm: "HS256"
  });
}

/** CRM 库里存的是 `+491234567890`；WhatsApp 页面上可能是 `+49 1234 567890` 或 `491234567890`。 */
export function normalizePhone(value: string | null | undefined): string {
  const digits = String(value ?? "").replace(/\D/gu, "");
  return digits ? `+${digits}` : "";
}

/** 调用 CRM 失败。**刻意不细化**原因：调用方只需要知道"这块依据拿不到"，然后降级继续。 */
export class CrmUnavailableError extends Error {
  status?: number;
  body?: unknown;
  constructor(message: string, status?: number, body?: unknown) {
    super(message);
    this.name = "CrmUnavailableError";
    this.status = status;
    this.body = body;
  }
}

export interface CrmClientOptions {
  baseUrl: string;
  /** 缺省 = 不能自签，任何请求都直接判不可用（而不是抛一个难懂的错误）。 */
  pluginTokenSecret?: string;
  /** 单次请求上限。CRM 是本机进程，超过这个数基本就是它卡住了 —— 不许拖着回复链路一起等。 */
  timeoutMs?: number;
  /** 回测注入用。 */
  fetchImpl?: typeof fetch;
}

/** 解析后的连接参数。`CrmClient` 与 `ResourceHubClient` 共用同一份，避免两边超时/鉴权行为分叉。 */
export interface CrmTransport {
  baseUrl: string;
  pluginTokenSecret: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}

export function resolveCrmTransport(options: CrmClientOptions): CrmTransport {
  return {
    baseUrl: String(options.baseUrl || "").replace(/\/+$/u, ""),
    pluginTokenSecret: options.pluginTokenSecret?.trim() ?? "",
    timeoutMs: Math.max(500, options.timeoutMs ?? 6_000),
    // 包一层而不是直接存引用：以方法形式调用 globalThis.fetch 时，某些实现会因 this 不对而抛错。
    fetchImpl: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  };
}

export function crmTransportUnavailableReason(transport: CrmTransport): string {
  if (!transport.pluginTokenSecret) return "插件服务密钥未配置（PLUGIN_TOKEN_SECRET）";
  if (!transport.baseUrl) return "CRM 地址未配置（CRM_BASE_URL）";
  return "";
}

/**
 * 唯一的 CRM HTTP 出口（GET/POST）。自签 token 的签发口径只在这里一处。
 *
 * 注意：`CrmClient` 对外仍然**只有 getJson** —— 插件对 CRM 的写操作（待办、站内信）走的是
 * `automation-rhythm.ts` 那条既有链路。这个函数之所以支持 POST，是因为资源中心的
 * recommend / reveal / feedback 三个接口本身是按 POST 设计的（长对话载荷 + 有副作用并留审计），
 * 它们由 `crm-resources.ts` 单独使用，不改变 `CrmClient` 的公开面。
 */
export async function crmRequestJson<T = unknown>(
  transport: CrmTransport,
  userId: string,
  path: string,
  options: {
    method?: "GET" | "POST";
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const reason = crmTransportUnavailableReason(transport);
  if (reason) throw new CrmUnavailableError(reason);
  const method = options.method ?? "GET";
  const url = new URL(`${transport.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  const timeout = Math.max(500, options.timeoutMs ?? transport.timeoutMs);
  let response: Response;
  try {
    response = await transport.fetchImpl(url.toString(), {
      method,
      headers: {
        authorization: `Bearer ${crmIdentityToken(transport.pluginTokenSecret, userId)}`,
        accept: "application/json",
        ...(method === "POST" ? { "content-type": "application/json" } : {})
      },
      ...(method === "POST" ? { body: JSON.stringify(options.body ?? {}) } : {}),
      signal: AbortSignal.timeout(timeout)
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CrmUnavailableError(`CRM 请求失败（${path}）：${detail}`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new CrmUnavailableError(body?.message ? `${body.message}（HTTP ${response.status}）` : `CRM 返回 HTTP ${response.status}（${path}）`, response.status, body);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new CrmUnavailableError(`CRM 返回的不是 JSON（${path}）`);
  }
}

/**
 * CRM 客户端。读走 getJson；写只开一个明确口子 createCustomer ——
 * 用户在插件里点「创建并关联 CRM 客户」时真建客户。此前那条链路只写插件
 * 自己的 crm_contacts 沙盒表，CRM 客户/公池里根本找不到，属于假关联。
 */
export class CrmClient {
  private readonly transport: CrmTransport;

  constructor(options: CrmClientOptions) {
    this.transport = resolveCrmTransport(options);
  }

  get configured(): boolean {
    return Boolean(this.transport.baseUrl && this.transport.pluginTokenSecret);
  }

  /** 不可用时说明原因，界面与提示词都用它解释「为什么这次没有 CRM 依据」。 */
  unavailableReason(): string {
    return crmTransportUnavailableReason(this.transport);
  }

  async getJson<T = unknown>(
    userId: string,
    path: string,
    options: { query?: Record<string, string | number | undefined>; timeoutMs?: number } = {}
  ): Promise<T> {
    return crmRequestJson<T>(this.transport, userId, path, { ...options, method: "GET" });
  }

  async createCustomer(
    userId: string,
    input: { company: string; contact: string; whatsapp: string; source: string }
  ): Promise<{ id: string; company: string; whatsapp?: string }> {
    const payload = await crmRequestJson<{ customer?: { id: string; company: string; whatsapp?: string } }>(
      this.transport, userId, "/api/customers", { method: "POST", body: input }
    );
    if (!payload.customer?.id) throw new CrmUnavailableError("CRM 没有返回新建客户，关联未完成");
    return payload.customer;
  }
}

export interface EnsuredCrmCustomer {
  customer: { id: string; company: string; whatsapp?: string };
  created: boolean;
}

/**
 * 按 WhatsApp 号码找已有 CRM 客户，没有就真建一个（owner=触发人）。
 * 后端按公司名+国家查重，409 带 existingId：只有那个客户的 WhatsApp
 * 与本号码一致（或还没填号码）才认领；同名不同号是另一个号码的客户，
 * 不能误认领到旧客户头上（客户列表按号码找不到就是这么来的），
 * 改用「名字 号码」消歧再建一次。
 */
export async function ensureCrmCustomerForWhatsAppContact(
  client: CrmClient,
  userId: string,
  contact: { displayName: string; phone: string }
): Promise<EnsuredCrmCustomer> {
  const phone = normalizePhone(contact.phone);
  const payload = await client.getJson<{ customers?: Array<{ id: string; company: string; whatsapp?: string }> }>(
    userId, "/api/customers", { query: { scope: "mine" } }
  );
  const existing = (payload.customers ?? []).find(
    (item) => item.whatsapp && normalizePhone(item.whatsapp) === phone
  );
  if (existing) return { customer: existing, created: false };
  const company = contact.displayName.trim() || phone;
  const candidates = company === phone ? [company] : [company, `${company} ${phone}`];
  for (const [index, candidate] of candidates.entries()) {
    try {
      const customer = await client.createCustomer(userId, {
        company: candidate,
        contact: company,
        whatsapp: phone,
        source: "WhatsApp"
      });
      return { customer, created: true };
    } catch (error) {
      const existingId = error instanceof CrmUnavailableError
        ? (error.body as { existingId?: string } | null)?.existingId
        : undefined;
      if (!existingId) throw error;
      const duplicate = (payload.customers ?? []).find((item) => item.id === existingId);
      const duplicatePhone = normalizePhone(duplicate?.whatsapp);
      if (duplicate && (!duplicatePhone || duplicatePhone === phone)) {
        return { customer: duplicate, created: false };
      }
      if (index === candidates.length - 1) {
        return { customer: { id: existingId, company: candidate, whatsapp: phone }, created: false };
      }
    }
  }
  throw new CrmUnavailableError("CRM 客户创建失败，关联未完成");
}

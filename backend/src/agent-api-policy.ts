import { z } from "zod";
import type { AgentRisk } from "./ai-agent.js";

export const agentApiRequestSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().trim().min(5).max(300),
  query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number(), z.boolean()]))])).optional().default({}),
  headers: z.record(z.string(), z.string().trim().min(1).max(2048)).optional().default({}).superRefine((headers, context) => {
    const unsupported = Object.keys(headers).find((key) => !["if-match", "idempotency-key"].includes(key.toLowerCase()));
    if (unsupported) context.addIssue({ code: z.ZodIssueCode.custom, message: `Agent 不允许设置请求头 ${unsupported}` });
  }),
  body: z.unknown().optional()
});

// writeOnly = 只拒绝写操作（POST/PUT/PATCH/DELETE），GET 读仍开放。
// 这类接口此前没有 Agent 契约、本就不可执行；显式登记是把「隐式挡住」变成
// 「明说不开放」，避免以后有人为了让契约测试变绿而盲目给敏感面补契约。
const deniedPatterns: Array<{ pattern: RegExp; reason: string; writeOnly?: boolean }> = [
  { pattern: /^\/api\/auth(?:\/|$)/u, reason: "登录与会话接口不向 Agent 开放" },
  { pattern: /^\/api\/accounts(?:\/|$)/u, reason: "用户账号管理接口不向 Agent 开放" },
  { pattern: /^\/api\/system\/database-import(?:\/|$)/u, reason: "数据库迁移只允许人工管理员使用服务器授权码执行" },
  { pattern: /^\/api\/system\/database-maintenance(?:\/|$)/u, reason: "数据库维护控制面不向 Agent 开放" },
  { pattern: /^\/api\/system\/database-backups(?:\/|$)/u, reason: "数据库备份只允许人工管理员使用服务器授权码执行" },
  { pattern: /^\/api\/admin\/updates(?:\/|$)/u, reason: "软件更新控制面只允许人工管理员操作" },
  { pattern: /^\/api\/profile(?:\/|$)/u, reason: "个人账号资料与邮箱凭据接口不向 Agent 开放" },
  { pattern: /^\/api\/tools\/ai-config(?:\/|$)/u, reason: "个人模型密钥配置不向 Agent 开放" },
  { pattern: /^\/api\/lead-finder\/source-config(?:\/|$)/u, reason: "个人数据源密钥配置不向 Agent 开放" },
  { pattern: /^\/api\/internal-messages\/recipients$/u, reason: "账号收件人目录不向 Agent 开放" },
  { pattern: /^\/api\/prospect-list\/assignees$/u, reason: "账号分配目录不向 Agent 开放" },
  { pattern: /^\/api\/whatsapp\/binding(?:\/|$)/u, reason: "个人 Communication 账号绑定配置不向 Agent 开放" },
  { pattern: /^\/api\/whatsapp\/webhook(?:\/|$)/u, reason: "外部 webhook 接收接口不向 Agent 开放" },
  { pattern: /^\/api\/website-leads(?:\/|$)/u, reason: "官网询盘 webhook 靠签名校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/lead-ads(?:\/|$)/u, reason: "广告表单 webhook 靠令牌校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/exchange(?:\/|$)/u, reason: "对接控制面持有对接方密钥并可直接向第三方推送报文，必须经过专用执行网关，不向 Agent 开放" },
  { pattern: /^\/api\/kb(?:\/|$)/u, reason: "知识库训练会改写自动回复语料并直接发布到运行端，属治理控制面，必须由人工确认后发布" },
  { pattern: /^\/api\/tools\/logs(?:\/|$)/u, reason: "系统审计日志不能由 Agent 直接读取或伪造" },
  { pattern: /^\/api\/integrations(?:\/|$)/u, reason: "集成控制面和远程工具调用必须经过专用执行网关" },
  { pattern: /^\/api\/docs(?:\/|$)/u, reason: "部署调试文档不属于业务接口" },
  { pattern: /^\/api\/agent\/(?:plan|execute|runs|conversations|missions)(?:\/|$)/u, reason: "Agent 不能递归调用自身控制面" },
  { pattern: /^\/api\/agent\/api(?:\/|$)/u, reason: "Agent 不能递归调用通用 API 网关" },
  { pattern: /^\/api\/v1\//u, reason: "IAM、组织和审批控制面只能由人工用户配置和确认" },
  { pattern: /^\/api\/platform\/v1\//u, reason: "平台运维和支持访问控制面不向租户 Agent 开放" },
  { pattern: /^\/api\/mcp(?:\/|$)/u, reason: "MCP 密钥的创建与吊销是凭据控制面，不向 Agent 开放" },
  { pattern: /^\/api\/public(?:\/|$)/u, reason: "公开询盘/订单同步接口靠签名校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/feishu(?:\/|$)/u, reason: "飞书渠道配置、webhook 与推送不向 Agent 开放" },
  { pattern: /^\/api\/wecom(?:\/|$)/u, reason: "企业微信渠道配置与消息发送不向 Agent 开放" },
  { pattern: /^\/api\/telegram(?:\/|$)/u, reason: "Telegram 渠道配置、webhook 与消息发送不向 Agent 开放" },
  { pattern: /^\/api\/ai-integration(?:\/|$)/u, reason: "AI 集成配置持有模型密钥，不向 Agent 开放" },
  { pattern: /^\/api\/scrapling(?:\/|$)/u, reason: "抓取配置与抓取执行是外部采集控制面，不向 Agent 开放" },
  { pattern: /^\/api\/agent-reach(?:\/|$)/u, reason: "外部渠道搜索/读取配置不向 Agent 开放" },
  { pattern: /^\/api\/ai-steward(?:\/|$)/u, reason: "Agent 不能递归调用 AI 管家控制面（含动作确认）" },
  { pattern: /^\/api\/independent-sites(?:\/|$)/u, reason: "独立站发布与 webhook 密钥是站点控制面，不向 Agent 开放" },
  { pattern: /^\/api\/teams(?:\/|$)/u, reason: "团队组织管理写操作只能由人工用户执行", writeOnly: true },
  { pattern: /^\/api\/auto-search(?:\/|$)/u, reason: "自动搜客的配置与触发只能由人工用户执行", writeOnly: true },
  { pattern: /^\/api\/google-maps(?:\/|$)/u, reason: "Google Maps 搜索与同步入库只能由人工用户触发", writeOnly: true },
  { pattern: /^\/api\/product-listing(?:\/|$)/u, reason: "产品上架内容生成只能由人工用户触发", writeOnly: true },
  // 止血集成口径（2026-12-11）：下面这批写接口此前没有 Agent 契约、本就不可执行。
  // 第5件修测试链时曾给它们补业务契约，等于新开放一批写接口给 Agent，超出止血范围；
  // 集成时改为显式 deny，保持此前不可执行状态。开放与否须大哥单独批准，不随修测试顺带放行。
  { pattern: /^\/api\/mail-templates(?:\/|$)/u, reason: "邮件模板写操作此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/customers\/[^/]+\/classify$/u, reason: "客户定级写操作此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/leads\/[^/]+\/intent$/u, reason: "线索意向写操作此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/trade-documents\/generate-from-(?:deal|order)$/u, reason: "从商机/订单生成单据此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/orders\/[^/]+\/payments$/u, reason: "回款记账此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/payments(?:\/|$)/u, reason: "回款改账/删账此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/translation(?:\/|$)/u, reason: "翻译写操作此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  { pattern: /^\/api\/file-center(?:\/|$)/u, reason: "文件中心写操作此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  // 治理第 2 批：查重接口此前未注册、本就不可执行；接上人工/API Key 入口时
  // 不顺带向 Agent 开放，开放须单独批准。
  { pattern: /^\/api\/duplicates(?:\/|$)/u, reason: "查重接口此前未向 Agent 开放，保持不可执行，待单独批准", writeOnly: true },
  // 优化第二批：保存视图是个人界面偏好，写操作不向 Agent 开放（读仍开放）。
  { pattern: /^\/api\/saved-views(?:\/|$)/u, reason: "保存视图是个人界面偏好，写操作不向 Agent 开放", writeOnly: true }
];

const externalPatterns = [
  /^\/api\/internal-messages$/u,
  /^\/api\/prospect-list\/[^/]+\/send-development-email$/u,
  /^\/api\/development-email\/send$/u,
  /^\/api\/outreach-journey\/send$/u,
  /^\/api\/mail-center\/send$/u,
  /^\/api\/leads\/[^/]+\/send-email$/u,
  /^\/api\/whatsapp\/customers\/[^/]+\/messages$/u,
  /^\/api\/trade-documents\/[^/]+\/send$/u,
  /^\/api\/ai-background-research$/u,
  /^\/api\/ai-engine\/acquire$/u,
  /^\/api\/customers\/[^/]+\/meeting-notes$/u,
  /^\/api\/lead-finder\/parse-goal$/u,
  /^\/api\/lead-finder\/launch$/u,
  /^\/api\/lead-finder\/(?:free-search|search)$/u,
  /^\/api\/lead-finder\/source-config\/test$/u,
  /^\/api\/tools\/website-scrape\/preview$/u,
  /^\/api\/tools\/shipments\/ocr$/u,
  /^\/api\/tools\/shipments\/[^/]+\/sync$/u,
  /^\/api\/tools\/shipments\/sync-all$/u,
  /^\/api\/prospect-list\/[^/]+\/identity-bootstrap$/u,
  /^\/api\/prospect-strategies\/[^/]+\/runs$/u,
  /^\/api\/prospect-campaigns\/[^/]+\/market-analysis-runs$/u
];

const readOnlyPostPatterns = [
  /^\/api\/agent\/tuning\/inspect$/u,
  // 「测试连接」只做 SMTP verify + IMAP 只读登录，不发信、不写库
  /^\/api\/mail-center\/test-connection$/u
];

export function normalizeAgentApiPath(rawPath: string) {
  const path = rawPath.trim();
  if (!path.startsWith("/api/")) throw new Error("Agent 只能调用 /api/ 下的站内接口");
  if (path.includes("..") || path.includes("://") || path.includes("?") || path.includes("#") || /[\u0000-\u001f]/u.test(path)) {
    throw new Error("API 路径格式无效；查询参数必须放在 query 字段");
  }
  return path.replace(/\/{2,}/gu, "/").replace(/\/$/u, "") || "/";
}

export function deniedAgentApiReason(path: string, method?: string) {
  const upper = method?.toUpperCase();
  return deniedPatterns.find((item) =>
    item.pattern.test(path) && (!item.writeOnly || (upper !== undefined && upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS"))
  )?.reason || "";
}

export function classifyAgentApiRequest(method: string, rawPath: string): AgentRisk {
  const path = normalizeAgentApiPath(rawPath);
  const denied = deniedAgentApiReason(path, method);
  if (denied) throw new Error(denied);
  if (method.toUpperCase() === "GET") return "read";
  if (readOnlyPostPatterns.some((pattern) => pattern.test(path))) return "read";
  if (externalPatterns.some((pattern) => pattern.test(path))) return "external";
  return "write";
}

export function assertAgentApiToolRisk(tool: string, method: string, path: string) {
  const actual = classifyAgentApiRequest(method, path);
  const expected: AgentRisk | undefined = tool === "api.read" ? "read" : tool === "api.write" ? "write" : tool === "api.external" ? "external" : undefined;
  if (!expected || actual !== expected) {
    throw new Error(`接口风险等级为 ${actual}，必须使用 ${actual === "read" ? "api.read" : actual === "write" ? "api.write" : "api.external"}`);
  }
  return actual;
}

export function routeTemplateMatches(template: string, actualPath: string) {
  const templateParts = normalizeAgentApiPath(template).split("/").filter(Boolean);
  const actualParts = normalizeAgentApiPath(actualPath).split("/").filter(Boolean);
  if (templateParts.length !== actualParts.length) return false;
  return templateParts.every((part, index) => part.startsWith(":") || /^\{[^{}]+\}$/u.test(part) || part === actualParts[index]);
}

export function redactAgentApiData(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[内容过深，已省略]";
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactAgentApiData(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "string" && value.length > 20_000 ? `${value.slice(0, 20_000)}…` : value;
  const blockedKeys = /^(password|passwordHash|authVersion|apiKey|token|accessToken|refreshToken|smtpPassword|sessionData|credential|credentialRef|configurationEncrypted|secret|privateKey|users|accounts|assignees|recipients)$/iu;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, blockedKeys.test(key) ? "[已保护]" : redactAgentApiData(item, depth + 1)]));
}

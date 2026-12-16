import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { getStore } from "./store.js";
import type { McpApiKey, SessionUser } from "./types.js";
import { clampScopesToRoleCeiling, isWithinRoleCeiling, legacyPermissionScope } from "./iam/iam-foundation.js";
import { isPlatformOperatorNotFound, MFA_ENROLLABLE_ROLES, mfaEnforced } from "./iam/platform-mfa.js";

export {
  assertObjectScope,
  authorize,
  rejectClientScopeSelectors,
  resolveDataScope
} from "./authorization.js";

const scrypt = promisify(scryptCallback);
const TOKEN_ISSUER = "anywhere-crm";
const TOKEN_AUDIENCE = "anywhere-crm-web";
const TOKEN_TTL_SECONDS = 8 * 60 * 60;

/** 网页端勾选「记住我 30 天」时的会话时长；不勾仍是上面的 8 小时。 */
export const REMEMBER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * 插件（WhatsApp 扩展 / 本机插件控制台）专用令牌时长：一个月。
 *
 * 为什么单独开一档、而不是把上面那档直接改成一个月：网页端是**共享电脑上的长期会话**，
 * 8 小时是它的合理边界；而扩展只在你自己的浏览器里、替你把消息读出来交给本机插件，
 * 一天里断一次就得重输密码 —— 用户上线当天就撞了两次 401。
 *
 * 长令牌不等于「不可撤销」：`requireAuth` 每次请求都会比对账号状态与 `authVersion`
 * （见 auth.ts 的 requireAuth），插件侧 `verifyCrmToken` 也校验 `exp`，
 * 所以停用账号 / 改密 / 提权后，旧令牌会随 `authVersion` 变化立即失效。
 */
// P2-3 FIX (2026-12-06): Reduced plugin token TTL from 30 days to 7 days.
// A 30-day token gives attackers a long window if stolen. 7 days is sufficient
// for plugin operations while limiting exposure. Tokens can be refreshed.
export const PLUGIN_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * WhatsApp 插件独立服务密钥（2026-12-16 安全深挖剩余项）。
 *
 * 此前 communication 容器持有与主后端相同的 JWT_SECRET：它既能验用户令牌，
 * 也能自签任意用户（含 super_admin）的网页会话令牌 —— 插件被攻陷 = 全站沦陷。
 * 现在插件只持有独立的 PLUGIN_TOKEN_SECRET，两个方向用不同 audience 区分：
 * - 后端 → 插件：aud=whatsapp-plugin 的短期令牌（signPluginToken），插件只认它；
 *   普通网页 JWT / MFA purpose 令牌直连插件一律被拒。
 * - 插件 → 后端：aud=anywhere-crm-plugin-service 的服务令牌，requireAuth 只在
 *   白名单路径上接受（见 isPluginServiceAllowedPath），且仍按 owner 本人权限走。
 * 插件密钥泄露的影响面被锁死在「WhatsApp 功能 + 白名单接口以 owner 身份调用」，
 * 伪造不了网页会话、改不了账号/密钥/系统设置。
 */
export const PLUGIN_TOKEN_AUDIENCE = "whatsapp-plugin";
export const PLUGIN_SERVICE_AUDIENCE = "anywhere-crm-plugin-service";
/** 后端代理/内网调用插件时的令牌时长：一次请求一枚，10 分钟足够覆盖长操作。 */
export const PLUGIN_ACCESS_TOKEN_TTL_SECONDS = 10 * 60;
const EPHEMERAL_DEVELOPMENT_SECRET = randomBytes(48).toString("base64url");
export const AUTH_COOKIE_NAME = "gj_session";
export const CSRF_COOKIE_NAME = "gj_csrf";

export type IamActor = Pick<SessionUser, "id" | "teamId" | "role"> & Partial<Pick<SessionUser,
  "iamPermissions" | "iamRoleNames" | "iamSource" | "iamDataScope">>;

function jwtSecret() {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= 32) return configured;
  if (configured) {
    throw new Error("JWT_SECRET 必须至少包含 32 个字符");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置至少 32 个字符的 JWT_SECRET");
  }
  return EPHEMERAL_DEVELOPMENT_SECRET;
}

/** 账号是否已过有效期（expiresAt 为空 = 永久有效） */
export function userExpired(user: { expiresAt?: string }) {
  const raw = (user.expiresAt || "").trim();
  if (!raw) return false;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) && ts <= Date.now();
}

/**
 * 插件独立密钥。生产环境必须显式配置 PLUGIN_TOKEN_SECRET（≥32 字符、且不得与
 * JWT_SECRET 同值），缺失即拒绝启动（fail-closed，避免部署时漏配又悄悄退回共享密钥）。
 * 非生产未配置时由 JWT_SECRET 域分离派生（HMAC 单向，插件拿到派生值也反推不出
 * JWT_SECRET），保证本地单进程与测试不用额外配一把钥匙。
 */
export function pluginTokenSecret(): string {
  const configured = process.env.PLUGIN_TOKEN_SECRET?.trim();
  if (configured) {
    if (configured.length < 32) {
      throw new Error("PLUGIN_TOKEN_SECRET 必须至少包含 32 个字符");
    }
    if (configured === process.env.JWT_SECRET?.trim()) {
      throw new Error("PLUGIN_TOKEN_SECRET 不得与 JWT_SECRET 相同（插件密钥必须独立）");
    }
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置至少 32 个字符的 PLUGIN_TOKEN_SECRET（WhatsApp 插件独立服务密钥）");
  }
  return createHmac("sha256", jwtSecret()).update("anywhere-crm/whatsapp-plugin-token/v1").digest("hex");
}

export function validateAuthSecurity() {
  jwtSecret();
  pluginTokenSecret();
  if (process.env.NODE_ENV === "production" && (process.env.PLATFORM_MFA_ENCRYPTION_KEY?.trim().length || 0) < 32) {
    throw new Error("生产环境必须配置至少 32 个字符的 PLATFORM_MFA_ENCRYPTION_KEY");
  }
}

function secureCookies() {
  if (process.env.SESSION_COOKIE_SECURE === "false") return false;
  if (process.env.SESSION_COOKIE_SECURE === "true") return true;
  return process.env.NODE_ENV === "production";
}

interface TokenClaims {
  sub: string;
  ver: number;
  jti?: string;
  purpose?: string;
  mfa?: boolean;
  /** "plugin" = WhatsApp 扩展长令牌，作用域受限（见 requireAuth 拒绝清单） */
  scope?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export function publicUser(user: ReturnType<typeof getStore>["users"][number]): SessionUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username || "",
    managerId: user.managerId || "",
    department: user.department || "",
    role: user.role,
    teamId: user.teamId,
    avatar: user.avatar,
    authVersion: user.authVersion || 1,
    outboundEmail: user.outboundEmail || "",
    emailSenderName: user.emailSenderName ?? "",
    emailSignature: user.emailSignature || "",
    smtpHost: user.smtpHost || "",
    smtpPort: user.smtpPort || 465,
    smtpSecure: user.smtpSecure ?? true,
    smtpUser: user.smtpUser || "",
    hasSmtpPassword: Boolean(user.smtpPassword),
    imapHost: user.imapHost || "",
    imapPort: user.imapPort || 993,
    imapSecure: user.imapSecure ?? true,
    imapUser: user.imapUser || "",
    hasImapPassword: Boolean(user.imapPassword),
    dkimDomain: user.dkimDomain || "",
    dkimSelector: user.dkimSelector || "",
    hasDkimPrivateKey: Boolean(user.dkimPrivateKey),
    inboundSyncEnabled: Boolean(user.inboundSyncEnabled),
    lastInboundSyncAt: user.lastInboundSyncAt || "",
    lastInboundSyncStatus: user.lastInboundSyncStatus || undefined,
    lastInboundSyncError: user.lastInboundSyncError || "",
    lastInboundUid: user.lastInboundUid || 0,
    inboundUidValidity: user.inboundUidValidity || "",
    lastDevelopmentEmailAt: user.lastDevelopmentEmailAt || "",
    lastDevelopmentEmailTo: user.lastDevelopmentEmailTo || "",
    lastDevelopmentEmailSubject: user.lastDevelopmentEmailSubject || "",
    theme: user.theme || ""
  };
}

export function signToken(user: SessionUser, context: { mfaVerified?: boolean; ttlSeconds?: number; scope?: string } = {}): string {
  return jwt.sign(
    { ver: user.authVersion, mfa: context.mfaVerified === true, ...(context.scope ? { scope: context.scope } : {}) },
    jwtSecret(),
    {
      subject: user.id,
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      expiresIn: context.ttlSeconds ?? TOKEN_TTL_SECONDS,
      jwtid: randomBytes(16).toString("hex"),
      algorithm: "HS256"
    }
  );
}

export function signMfaSetupToken(user: SessionUser): string {
  return jwt.sign(
    { ver: user.authVersion, purpose: "platform_mfa_setup" },
    jwtSecret(),
    { subject: user.id, issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE, expiresIn: 10 * 60, algorithm: "HS256" }
  );
}

export function verifyMfaSetupToken(token: string) {
  try {
    const claims = jwt.verify(token, jwtSecret(), { issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE, algorithms: ["HS256"] }) as TokenClaims;
    if (claims.purpose !== "platform_mfa_setup" || !claims.sub) return null;
    return { userId: claims.sub, authVersion: Number(claims.ver || 1) };
  } catch { return null; }
}

/**
 * 签发「后端 → WhatsApp 插件」令牌：独立密钥 + aud=whatsapp-plugin。
 * 插件侧 verifyCrmToken 只认这一档；网页会话 JWT（aud=anywhere-crm-web）
 * 无论签名多真，插件都拒绝。ttlSeconds 缺省 10 分钟（代理/内网调用）；
 * 扩展登录时传 PLUGIN_TOKEN_TTL_SECONDS（7 天，与扩展的 CRM 令牌同寿命）。
 */
export function signPluginToken(user: SessionUser, ttlSeconds: number = PLUGIN_ACCESS_TOKEN_TTL_SECONDS): string {
  return jwt.sign(
    { ver: user.authVersion, scope: "whatsapp-plugin" },
    pluginTokenSecret(),
    {
      subject: user.id,
      issuer: TOKEN_ISSUER,
      audience: PLUGIN_TOKEN_AUDIENCE,
      expiresIn: ttlSeconds,
      jwtid: randomBytes(16).toString("hex"),
      algorithm: "HS256"
    }
  );
}

/**
 * 校验「插件 → 后端」服务令牌（插件用 PLUGIN_TOKEN_SECRET 自签，aud 与入站档不同，
 * 两档令牌不能互相冒用）。返回 owner 身份；签名/aud/scope/purpose/过期任一不对返回 null。
 * 账号状态、authVersion、财务角色与路径白名单由 requireAuth 继续把关。
 */
export function verifyPluginServiceToken(token: string): { userId: string; authVersion: number } | null {
  try {
    const claims = jwt.verify(token, pluginTokenSecret(), {
      issuer: TOKEN_ISSUER,
      audience: PLUGIN_SERVICE_AUDIENCE,
      algorithms: ["HS256"]
    }) as TokenClaims;
    if (claims.purpose || claims.scope !== "whatsapp-plugin-service" || !claims.sub) return null;
    return { userId: claims.sub, authVersion: Number(claims.ver || 1) };
  } catch {
    return null;
  }
}

/**
 * 插件服务令牌可调用的后端路径白名单（方法 + 路径，逐项对应插件现有出站调用）：
 * 读客户/报价历史/知识、资源推荐、待办读写、站内信、跟进同步。
 * 白名单外一律 403 —— 插件密钥泄露也摸不到账号、密钥、导出、审批、系统设置。
 * 路径先归一化（解码/小写/合并斜杠）再比对，防 /API/Customers、%63ustomers 绕过。
 */
export function isPluginServiceAllowedPath(method: string, rawPath: string): boolean {
  let path = rawPath.split("?")[0];
  try { path = decodeURIComponent(path); } catch { /* 非法编码按原文比对 */ }
  path = path.toLowerCase().replace(/\/{2,}/gu, "/").replace(/\/+$/u, "") || "/";
  const verb = method.toUpperCase();
  const read = verb === "GET" || verb === "HEAD";
  if (read && (path === "/api/customers" || path === "/api/quote-history"
    || path === "/api/agent/knowledge/search" || path === "/api/todos")) return true;
  if (verb === "POST" && (path === "/api/todos" || path === "/api/internal-messages/system"
    || path === "/api/whatsapp/followup-sync" || path === "/api/whatsapp/followup-sync/preview")) return true;
  // 资源中心：列表/统计/目录只读，recommend/feedback/reveal 是 POST。
  if (path === "/api/agent/resources" || path.startsWith("/api/agent/resources/")) {
    return read || verb === "POST";
  }
  return false;
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    const key = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    try {
      return [key, decodeURIComponent(rawValue)];
    } catch {
      return [key, ""];
    }
  }).filter(([key]) => key));
}

function requestToken(req: Request) {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return { token: header.slice(7), source: "bearer" as const };
  const token = parseCookies(req.headers.cookie)[AUTH_COOKIE_NAME];
  return { token, source: "cookie" as const };
}

// ============================================================
// REST API 密钥认证（2026-12-06，大哥要求 n8n 能直接调 REST API 读写数据，不用网页登录）
// ============================================================

/**
 * REST API 与 MCP 共用同一套 API 密钥（gj_mcp_ 开头，见 mcp-api-key.ts）。
 * 密钥在创建时选 scope：crm:read（只读）、crm:write（读写）；mail:send 只对 MCP
 * 工具生效，REST 一律不能用密钥发邮件 / 发 WhatsApp（仍需网页登录）。
 *
 * 安全边界：
 * - 密钥 = 机器凭证，等同于密钥主人本人：下游的 enforceIamTenantPermission /
 *   hasIamPermission 照常校验，主人的权限是多少，密钥就是多少，不多给。
 * - 只开放业务数据白名单路径；登录、改密、密钥管理、IAM / 成员管理、系统设置、
 *   对外发消息等一律不接受密钥，必须网页会话。
 * - 密钥不走 CSRF（Authorization 头，不是 Cookie）与交互式 MFA（与 MCP 同口径）；
 *   账号停用 / 过期仍会拒绝；每密钥每分钟 300 次，超限 429。
 * - 与 mcp-api-key.ts 是循环引用（它 import auth.ts 的 hash / verify），所以这里
 *   用动态 import 拿 verifyMcpApiKey，避免静态循环；前缀常量本地定义一份。
 */

declare global {
  namespace Express {
    interface Request {
      mcpKey?: McpApiKey;
    }
  }
}

/** 与 mcp-api-key.ts 的 MCP_API_KEY_PREFIX 同值；改格式时两边一起改。 */
const REST_API_KEY_PREFIX = "gj_mcp_";

/** 每密钥每分钟调用上限（与 MCP 同口径）。 */
const REST_API_KEY_RATE_LIMIT_PER_MINUTE = 300;

interface RestApiKeyRateBucket {
  windowStart: number;
  count: number;
}
const restApiKeyRateBuckets = new Map<string, RestApiKeyRateBucket>();

function checkRestApiKeyRateLimit(keyId: string): boolean {
  const now = Date.now();
  const bucket = restApiKeyRateBuckets.get(keyId);
  if (!bucket || now - bucket.windowStart >= 60_000) {
    restApiKeyRateBuckets.set(keyId, { windowStart: now, count: 1 });
    return true;
  }
  if (bucket.count >= REST_API_KEY_RATE_LIMIT_PER_MINUTE) return false;
  bucket.count += 1;
  return true;
}

/**
 * API 密钥可调用的 REST 路径白名单（业务数据读写）。
 * 不在白名单里的路径（如 /api/auth、/api/iam、/api/mcp/keys、发消息、系统设置）
 * 一律拒绝密钥，必须用网页登录。
 */
const REST_API_KEY_ALLOWED_PREFIXES = [
  "/api/customers",
  "/api/leads",
  "/api/deals",
  "/api/deal-recommendations",
  "/api/suppliers",
  "/api/dashboard",
  "/api/reports",
  "/api/daily-reports",
  "/api/problems",
  "/api/competitors",
  "/api/case-studies",
  "/api/memos",
  "/api/plan-tasks",
  "/api/plan-templates",
  "/api/peers",
  "/api/trade-documents",
  "/api/trade-document-imports",
  "/api/trade-document-templates",
  "/api/trade-document-recognition-templates",
  "/api/document-assets",
  "/api/document-defaults",
  "/api/quote-history",
  "/api/tools/products",
  "/api/tools/product-categories",
  "/api/tools/website-scrape",
  "/api/tools/website-opportunities",
  "/api/tools/ocr",
  "/api/reminders",
  // n8n 跟进待办：创建/完成待办是跟进流程的一部分，API 密钥可调（仍受 crm:write + 本人权限约束）。
  "/api/todos",
  "/api/prospect-list",
  "/api/prospect-runs",
  "/api/prospect-super-search",
  "/api/prospect-schedules",
  "/api/prospect-campaigns",
  "/api/prospect-strategies",
  "/api/prospect-agent-jobs",
  "/api/prospects",
  "/api/prospect-performance",
  "/api/prospect-strategy-suggestions",
  "/api/lead-finder",
  "/api/lead-ads",
  "/api/scrapling",
  "/api/agent-reach",
  "/api/organization-relations",
  "/api/organization-identity-conflicts",
  "/api/organizations",
  "/api/agent",
  "/api/knowledge",
  "/api/exams",
  "/api/exam-questions",
  "/api/exam-attempts",
  "/api/kb",
  "/api/products",
  "/api/shipments",
  "/api/orders",
  "/api/files",
  "/api/file-center",
  "/api/storage",
  "/api/import-export",
  "/api/customs-documents",
  "/api/v1/approval-workflows",
  "/api/v1/approval-instances",
  "/api/v1/approval-tasks",
  "/api/ai-background-research",
  "/api/auto-search",
  "/api/duplicates",
  "/api/product-listing",
  "/api/independent-sites",
];

function isRestApiKeyAllowedPath(pathName: string): boolean {
  return REST_API_KEY_ALLOWED_PREFIXES.some(
    (prefix) => pathName === prefix || pathName.startsWith(`${prefix}/`),
  );
}

/** 提取调用方出示的 API 密钥；返回 null 表示调用方没出示密钥（走正常 JWT 流程）。 */
function extractApiKeyCredential(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  const bearerMatch = /^Bearer\s+(\S+)$/.exec(header);
  if (bearerMatch?.[1]?.startsWith(REST_API_KEY_PREFIX)) return bearerMatch[1];
  const xApiKey = req.headers["x-api-key"];
  const xValue = typeof xApiKey === "string" ? xApiKey : Array.isArray(xApiKey) ? xApiKey[0] : undefined;
  if (xValue) return xValue;
  return null;
}

type ApiKeyAuthResult =
  | { ok: true; user: SessionUser; key: McpApiKey }
  | { ok: false; status: number; message: string };

/** 校验 API 密钥并按密钥主人的身份完成认证（不通过返回统一错误，不区分原因细节）。 */
async function authenticateApiKey(req: Request, credential: string): Promise<ApiKeyAuthResult> {
  const { verifyMcpApiKey } = await import("./mcp-api-key.js");
  const verified = await verifyMcpApiKey(credential);
  if (!verified) return { ok: false, status: 401, message: "API 密钥无效" };
  if (!checkRestApiKeyRateLimit(verified.key.id)) {
    return { ok: false, status: 429, message: "API 密钥调用过于频繁，请稍后再试" };
  }
  // 账号状态与 JWT 流程同口径：停用 / 过期账号的密钥一并失效。
  const rawUser = getStore().users.find((item) => item.id === verified.user.id);
  if (!rawUser || rawUser.status !== "active") {
    return { ok: false, status: 401, message: "登录状态已失效，请重新登录" };
  }
  if (userExpired(rawUser)) {
    return { ok: false, status: 401, message: "账号已过有效期，请联系管理员续期" };
  }
  const pathName = req.originalUrl.split("?")[0];
  if (!isRestApiKeyAllowedPath(pathName)) {
    return { ok: false, status: 403, message: "该接口不支持 API 密钥调用，请使用网页登录" };
  }
  const isRead = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  const requiredScope = isRead ? "crm:read" : "crm:write";
  if (!verified.key.scopes.includes(requiredScope)) {
    return { ok: false, status: 403, message: `API 密钥缺少 ${requiredScope} 权限` };
  }
  const user: SessionUser = { ...verified.user };
  try {
    const iamSession = await getStore().validateIamSession?.(user);
    if (iamSession && !iamSession.valid) {
      return { ok: false, status: 403, message: iamSession.message || "当前成员身份已失效" };
    }
    const snapshot = await getStore().getIamCapabilitySnapshot?.(user);
    if (snapshot) {
      user.iamPermissions = snapshot.permissions;
      user.iamRoleNames = snapshot.roleNames;
      user.iamSource = snapshot.source;
    }
  } catch {
    return { ok: false, status: 503, message: "身份状态校验暂不可用，请稍后重试" };
  }
  return { ok: true, user, key: verified.key };
}

/** 只读 JWT 载荷里的 aud 用于分流（不验签、不信任）；格式不对返回空串。 */
function peekTokenAudience(token: string): string {
  try {
    const payload = token.split(".")[1];
    if (!payload) return "";
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { aud?: unknown };
    return typeof claims.aud === "string" ? claims.aud : "";
  } catch {
    return "";
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  // API 密钥优先：出示 gj_mcp_ 密钥的请求走密钥认证，不走 JWT。
  const apiKeyCredential = extractApiKeyCredential(req);
  if (apiKeyCredential !== null) {
    const authed = await authenticateApiKey(req, apiKeyCredential);
    if (!authed.ok) {
      res.status(authed.status).json({ message: authed.message });
      return;
    }
    req.user = authed.user;
    req.mcpKey = authed.key;
    next();
    return;
  }
  const { token, source } = requestToken(req);
  if (!token) {
    res.status(401).json({ message: "未登录" });
    return;
  }
  let claims: TokenClaims;
  // WhatsApp 插件服务令牌（独立密钥、aud=anywhere-crm-plugin-service）：
  // 先只读载荷里的 aud 分流（不信任内容，验签在 verifyPluginServiceToken 内完成），
  // 验过后仍要过路径白名单 + 下面的账号状态/authVersion/IAM 全套校验；
  // 财务角色在账号查出后单独拒绝（财务无 WhatsApp 权限，插件也不能替他调）。
  let pluginService = false;
  const peekedAudience = source === "bearer" ? peekTokenAudience(token) : "";
  if (peekedAudience === PLUGIN_SERVICE_AUDIENCE) {
    const verified = verifyPluginServiceToken(token);
    if (!verified) {
      res.status(401).json({ message: "插件服务令牌无效" });
      return;
    }
    if (!isPluginServiceAllowedPath(req.method, req.originalUrl || req.path || "")) {
      res.status(403).json({ message: "插件服务令牌无权访问此接口" });
      return;
    }
    pluginService = true;
    claims = { sub: verified.userId, ver: verified.authVersion, scope: "whatsapp-plugin-service" };
  } else {
    try {
      claims = jwt.verify(token, jwtSecret(), {
        issuer: TOKEN_ISSUER,
        audience: TOKEN_AUDIENCE,
        algorithms: ["HS256"]
      }) as TokenClaims;
    } catch {
      res.status(401).json({ message: "登录已过期" });
      return;
    }
  }
  if (claims.purpose) {
    res.status(401).json({ message: "该临时凭证不能用于访问系统" });
    return;
  }
  // 插件长令牌（7 天）作用域：扩展只需要读客户/待办/WhatsApp 相关接口，
  // 账号管理、系统设置、对接密钥、备份、改密等敏感面一律拒绝，
  // 令牌被盗也不能拿去改账号或导出全库。
  if (claims.scope === "plugin") {
    // Express 路由大小写不敏感、且会解码 %XX：拒绝清单必须按归一化后的路径比，
    // 否则 /API/ACCOUNTS、/api/%61ccounts、//api/accounts 能绕过清单直达路由。
    // 子路由挂载后 req.path 会剥掉前缀（如 /api/integrations），必须用 originalUrl 全路径。
    let path = (req.originalUrl || req.path || "").split("?")[0];
    try { path = decodeURIComponent(path); } catch { /* 非法编码按原文比对 */ }
    path = path.toLowerCase().replace(/\/{2,}/gu, "/").replace(/\/+$/u, "") || "/";
    const denied = [
      "/api/iam", "/api/v1/iam", "/api/v1/members", "/api/v1/roles", "/api/v1/access", "/api/v1/organization-units", "/api/v1/member-temporary-grants", "/api/access-control", "/api/admin", "/api/platform",
      "/api/system", "/api/exchange", "/api/mcp", "/api/integrations",
      "/api/database", "/api/backup", "/api/import-export", "/api/accounts",
      "/api/organizations", "/api/organization-", "/api/profile/password",
      "/api/auth/password", "/api/auth/mfa", "/api/ai-integration", "/api/email-tracking",
      // 密钥/配置/导出/审批类敏感面：插件令牌被盗也不能改 AI 密钥、搜客密钥、
      // 分享文件、批单据、看日志或进 API 文档。
      "/api/tools", "/api/lead-finder", "/api/files", "/api/docs", "/api/settings",
      "/api/audit", "/api/logs", "/api/maintenance", "/api/ui-access", "/api/provider",
      "/api/ai-agent", "/api/ai-background-research", "/api/prospect", "/api/mail",
      "/api/email", "/api/share", "/api/export", "/api/import"
    ];
    const deniedSuffix = ["/approve", "/reject"];
    if (denied.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
      || (path.startsWith("/api/trade-documents/") && deniedSuffix.some((suffix) => path.endsWith(suffix)))) {
      res.status(403).json({ message: "插件令牌无权访问此接口" });
      return;
    }
  }
  const user = getStore().users.find((item) => item.id === claims.sub);
  if (!user || user.status !== "active" || Number(user.authVersion || 1) !== Number(claims.ver || 1)) {
    res.status(401).json({ message: "登录状态已失效，请重新登录" });
    return;
  }
  if (userExpired(user)) {
    res.status(401).json({ message: "账号已过有效期，请联系管理员续期" });
    return;
  }
  if (pluginService && user.role === "finance") {
    res.status(403).json({ message: "当前账号角色无权访问该功能" });
    return;
  }
  const resolvedDataScope = req.user?.id === user.id ? req.user.iamDataScope : undefined;
  req.user = publicUser(user);
  req.user.iamDataScope = resolvedDataScope;
  try {
    const iamSession = await getStore().validateIamSession?.(req.user);
    if (iamSession && !iamSession.valid) {
      res.status(403).json({ message: iamSession.message || "当前成员身份已失效" });
      return;
    }
    const snapshot = await getStore().getIamCapabilitySnapshot?.(req.user);
    if (snapshot) {
      req.user.iamPermissions = snapshot.permissions;
      req.user.iamRoleNames = snapshot.roleNames;
      req.user.iamSource = snapshot.source;
    }
    // MFA 会话闸（2026-12-16 补齐）：特权角色（超管/管理员/主管）的令牌若没过
    // 第二步（claims.mfa !== true），且账号已绑定 MFA、或强制开关已开且该账号
    // 被要求绑定，一律拒绝。此前只查「平台身份 + 开关已开 + 被要求」，
    // 已绑定但开关关着时，绑定前签发的旧令牌（记住我 30 天 / 插件 7 天）能
    // 一直绕过第二步；现在绑定/解绑还会 bump authVersion 双保险。
    // 例外只留 MFA 状态与本人信息两个只读口，让前端能显示状态、引导重新登录
    // 完成绑定；其余接口（含改密、成员管理、备份、密钥）都拦。
    // 无 MFA 登记（普通账号）带专用码放行；其余异常走外层 catch 503 fail-closed。
    if ((MFA_ENROLLABLE_ROLES as readonly string[]).includes(req.user.role)
      && getStore().platformMfa && claims.mfa !== true) {
      const path = (req.originalUrl || req.path || "").split("?")[0].toLowerCase().replace(/\/+$/u, "");
      if (path !== "/api/auth/mfa/status" && path !== "/api/auth/me") {
        let mfa: { required: boolean; configured: boolean } | null = null;
        try {
          mfa = await getStore().platformMfa!.status(req.user);
        } catch (error) {
          if (!isPlatformOperatorNotFound(error)) throw error;
        }
        if (mfa && (mfa.configured || (mfaEnforced() && mfa.required))) {
          res.status(401).json({ message: "该账号已启用两步验证，请重新登录并完成 MFA 验证", code: "MFA_REQUIRED" });
          return;
        }
      }
    }
  } catch {
    res.status(503).json({ message: "身份状态校验暂不可用，请稍后重试" });
    return;
  }
  if (source === "cookie" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const cookies = parseCookies(req.headers.cookie);
    const csrfCookie = cookies[CSRF_COOKIE_NAME] || "";
    const csrfHeader = String(req.headers["x-csrf-token"] || "");
    if (!csrfCookie || !csrfHeader || csrfCookie.length !== csrfHeader.length
      || !timingSafeEqual(Buffer.from(csrfCookie), Buffer.from(csrfHeader))) {
      res.status(403).json({ message: "安全校验失败，请刷新页面后重试" });
      return;
    }
  }
  next();
}

/**
 * P3-10b FIX (2026-12-06): Verify a CRM session token outside Express middleware.
 * Used by the raw WebSocket upgrade handler for the WhatsApp plugin proxy, where
 * requireAuth (req/res/next) cannot run. Mirrors the core identity checks of
 * requireAuth (JWT validity, active user, authVersion, expiry) without the
 * IAM/CSRF steps, which do not apply to an upgrade handshake. The plugin
 * re-verifies the token itself; this is defense in depth at the CRM edge.
 */
export async function verifySessionToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  let claims: TokenClaims;
  try {
    claims = jwt.verify(token, jwtSecret(), {
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      algorithms: ["HS256"]
    }) as TokenClaims;
  } catch {
    return null;
  }
  if (claims.purpose) return null;
  const user = getStore().users.find((item) => item.id === claims.sub);
  if (!user || user.status !== "active" || Number(user.authVersion || 1) !== Number(claims.ver || 1)) return null;
  if (userExpired(user)) return null;
  return publicUser(user);
}

export function hasIamPermission(user: IamActor | undefined, permissionCode: string) {
  if (!user) return false;
  // super_admin 永远有所有权限（单租户自用，owner 就是 super_admin）。
  // 必须放最前面：用户可能有空的 iamPermissions 对象，之前的代码先查 iamPermissions
  // 直接 return false，导致 super_admin 零权限，仪表盘/客户全看不了。
  if (user.role === "super_admin") return true;
  // 权限天花板（2026-12-11）：DB 绑定/自定义角色/临时授权超出角色矩阵的部分不生效。
  if (!isWithinRoleCeiling(user.role, permissionCode)) return false;
  if (user.iamPermissions) return Boolean(user.iamPermissions[permissionCode]?.length);
  return Boolean(legacyPermissionScope(user.role as "sales" | "manager" | "admin" | "finance", permissionCode));
}

export function hasIamScope(
  user: IamActor | undefined,
  permissionCode: string,
  acceptedScopes: Array<"self" | "org_unit" | "org_subtree" | "tenant" | "public_pool">
) {
  if (!user) return false;
  // 单租户自用：owner super_admin 永远有所有权限范围（与 hasIamPermission 同口径）。
  // 必须放最前面：平台快照里没有业务权限码，iamPermissions 是平台码集合，
  // 否则下面的 `user.iamPermissions || super_admin → false` 会让 owner 连指派线索、
  // 跨阶段推进商机等操作全被拒绝。只放行有 teamId 的 owner，不管 iamSource。
  if (user.role === "super_admin" && user.teamId) return true;
  if (user.role !== "super_admin" && !isWithinRoleCeiling(user.role, permissionCode)) return false;
  const rawScopes = user.iamPermissions?.[permissionCode];
  if (rawScopes) {
    const scopes = clampScopesToRoleCeiling(user.role, permissionCode, rawScopes);
    return scopes.some((scope) => acceptedScopes.includes(scope));
  }
  if (user.iamPermissions || user.role === "super_admin") return false;
  const legacyScope = legacyPermissionScope(user.role, permissionCode);
  return Boolean(legacyScope && acceptedScopes.includes(legacyScope));
}

export function isPlatformIdentity(user: IamActor | undefined) {
  return user?.iamSource === "platform" || (!user?.iamSource && user?.role === "super_admin");
}

export function createCsrfToken() {
  return randomBytes(32).toString("base64url");
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(stored: string, supplied: string) {
  // P1-2 FIX (2026-12-06): Removed plaintext/SHA-256 password fallback.
  // Previously, passwords not in scrypt format were verified with SHA-256,
  // meaning legacy plaintext passwords could be used. If a password is not
  // in scrypt format, it must be rejected and the admin must reset it.
  if (!stored.startsWith("scrypt$")) {
    return { valid: false, needsUpgrade: true };
  }
  const [, saltValue, hashValue] = stored.split("$");
  if (!saltValue || !hashValue) return { valid: false, needsUpgrade: false };
  const expected = Buffer.from(hashValue, "base64url");
  const actual = await scrypt(supplied, Buffer.from(saltValue, "base64url"), expected.length) as Buffer;
  return {
    valid: actual.length === expected.length && timingSafeEqual(actual, expected),
    needsUpgrade: false
  };
}

// P3-1 FIX (2026-12-06): Timing-oracle guard for login.
// Previously the login route skipped scrypt entirely when the email did not
// exist, so a non-existent email answered much faster than a wrong password
// for a real account — an attacker could enumerate registered emails by
// response time. This runs one scrypt with the same cost (default params,
// 64-byte output) against a fixed dummy salt and always fails, so both
// paths cost the same.
const DUMMY_PASSWORD_SALT = Buffer.from("anywhere-dummy-salt-v1", "utf8");
export async function dummyPasswordCheck(password: string): Promise<{ valid: false; needsUpgrade: false }> {
  await scrypt(password, DUMMY_PASSWORD_SALT, 64);
  return { valid: false, needsUpgrade: false };
}

// P3-2 FIX (2026-12-06)；2026-12-07 晚大哥放宽：密码只要求至少 8 位，
// 大小写/数字/特殊字符不强制（可以有，但不是必须）。所有设密码的
// 路由（auth + iam）和初始管理员 env 检查都用这一个函数。
export function passwordStrengthError(password: string): string | null {
  if (password.length < 8) return "密码至少 8 位";
  return null;
}

export const strongPasswordSchema = z.string().max(128, "密码最多 128 位").superRefine((value, ctx) => {
  const error = passwordStrengthError(value);
  if (error) ctx.addIssue({ code: "custom", message: error });
});

export function sessionCookieOptions(ttlSeconds: number = TOKEN_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: "strict" as const,
    maxAge: ttlSeconds * 1000,
    path: "/"
  };
}

export function csrfCookieOptions(ttlSeconds: number = TOKEN_TTL_SECONDS) {
  return {
    httpOnly: false,
    secure: secureCookies(),
    sameSite: "strict" as const,
    maxAge: ttlSeconds * 1000,
    path: "/"
  };
}

export function canSeeOwner(user: IamActor, ownerId: string, teamId: string) {
  // 单租户自用：owner super_admin 永远能看本团队的全部业务数据（与 hasIamPermission 同口径）。
  // 必须放最前面：平台快照里没有业务权限码，iamDataScope 会是空的
  // （tenantWide false、ownerIds 空），否则客户/线索/商机列表永远为空。
  // 只放行本团队（teamId 必须相等），不跨团队——P3-4 的多租户隔离仍在。
  if (user.role === "super_admin" && user.teamId) return teamId === user.teamId;
  if (user.iamDataScope) {
    return teamId === user.teamId
      && (user.iamDataScope.tenantWide || user.iamDataScope.ownerIds.includes(ownerId));
  }
  // 单租户自用：只有「无团队的纯平台运维」才拒绝；有 teamId 的 owner super_admin
  // 按下面的 teamId 检查走（与 admin/manager 同级），否则 owner 连成员列表都看不到。
  if (isPlatformIdentity(user) && !user.teamId) return false;
  if (user.iamPermissions) return false;
  // P3-4 FIX (2026-12-06): Deleted unconditional `if (user.role === "super_admin") return true`.
  // A tenant-scoped super_admin (iamSource set, not platform) could previously see
  // records in EVERY team. Now super_admin goes through the same teamId check as
  // admin/manager. Platform super_admins (no iamSource / iamSource "platform")
  // are already rejected by isPlatformIdentity above.
  if (user.role === "super_admin" || user.role === "admin" || user.role === "manager") return user.teamId === teamId;
  return user.id === ownerId;
}

// NEW-P2-A FIX (2026-12-06): 已删除 canSeeTeam——它与 canSeeOwner 的 P3-4
// 修复犯同样错误（super_admin 无条件 return true），且全仓无调用者
// （routes/outreach.ts:136 是同名局部变量，不是它），属死代码。
export function canSeePersonalData(user: SessionUser, ownerId: string) {
  return user.id === ownerId;
}

export function canManageAccounts(user?: SessionUser) {
  return hasIamPermission(user, "member.manage");
}

export function canManageRole(operator: SessionUser, targetRole: string) {
  if (!hasIamPermission(operator, "member.manage")) return false;
  // 纯平台运维（无团队）不能在任何公司里建账号；有 teamId 的 owner 可以。
  if (isPlatformIdentity(operator) && !operator.teamId) return false;
  // owner（super_admin）还可以建一名公司管理员；其他管理员只能建销售/主管。
  if (operator.role === "super_admin" && operator.teamId) return ["sales", "manager", "admin", "finance"].includes(targetRole);
  return ["sales", "manager", "finance"].includes(targetRole);
}

export function canManageAccount(operator: SessionUser, target: SessionUser) {
  if (!hasIamPermission(operator, "member.manage")) return false;
  if (isPlatformIdentity(operator) && !operator.teamId) return false;
  if (target.teamId !== operator.teamId) return false;
  if (operator.id === target.id) return true;
  // 层级闸：只能管比自己低一级的账号。主管此前能重置管理员密码/停用管理员
  // 直接接管公司，管理员也能动同级；现在主管只管销售/财务，管理员管主管及以下，
  // 超管管管理员及以下，超管账号本身谁都不能经此通道动。
  const rank: Record<string, number> = { sales: 1, finance: 1, manager: 2, admin: 3, super_admin: 4 };
  return (rank[operator.role] || 0) > (rank[target.role] || 99);
}

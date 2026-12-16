import dotenv from "dotenv";
import path from "node:path";

dotenv.config();

export type NodeEnvironment = "development" | "test" | "production";

export interface AppConfig {
  nodeEnv: NodeEnvironment;
  host?: string;
  port: number;
  webOrigin: string;
  databaseClient: "pglite" | "postgres" | "mysql";
  pglitePath: string;
  databaseUrl?: string;
  sessionMasterKey?: string;
  seedDemo: boolean;
  enableDemoProvider?: boolean;
  autoMigrate?: boolean;
  /**
   * true=只允许 Meta 官方通道（Baileys 扫码通道未开通）。
   * 生产未显式设置时默认 true（fail-closed，不会无意开启非官方通道）；
   * 显式 WHATSAPP_OFFICIAL_ONLY=false 则生产也开通 Baileys（2026-12-16 大哥拍板），
   * 同一用户可登录多个不同 WhatsApp 账号。
   */
  officialOnly?: boolean;
  allowPrivateAiEndpoints: boolean;
  baileysProxyUrl?: string;
  metaProxyUrl?: string;
  mediaStoragePath?: string;
  metaGraphBaseUrl?: string;
  /**
   * WhatsApp 插件独立服务密钥（PLUGIN_TOKEN_SECRET，2026-12-16）。
   * 只用于验后端签发的 aud=whatsapp-plugin 令牌 + 自签 aud=anywhere-crm-plugin-service
   * 服务令牌回调用后端白名单接口。刻意不再读 JWT_SECRET/CRM_JWT_SECRET：
   * 插件持有主 JWT 密钥就能伪造任意用户网页会话，这是本次要消除的风险。
   */
  pluginTokenSecret?: string;
  crmBaseUrl?: string;
  /**
   * 读 CRM 的单次请求上限（毫秒）。
   * 自动回复要等它：CRM 卡住时不该把整条回复链一起拖死，所以这里比 CRM 的常规超时短得多。
   */
  crmTimeoutMs?: number;
  /**
   * 自动回复的本机 CLI 引擎（WorkBuddy CLI / CodeBuddy）。
   * CLI 二进制路径，默认自动解析（独立版优先，桌面内置版兜底）。
   */
  cliBinary?: string;
  /** 单次 CLI 生成的超时秒数。 */
  cliTimeoutSeconds?: number;
  /** CLI 的工作目录（刻意用一个空目录，别让它去探索仓库）。 */
  cliWorkspacePath?: string;
  /** CLI 技能扫描目录；空/未设时按 cli-engine 的规则解析（插件自带 skills/ 优先）。 */
  cliSkillsDirs?: string;
  /**
   * 常驻预热池。开一次省掉每次约 4 秒的 CLI 冷启动。
   * 测试环境默认关闭：用例里没有真的登录态，预热只会白起进程。
   */
  cliWarm?: boolean;
  /**
   * 「同一句客户消息」的成品缓存（2 分钟）。测试环境默认关闭：
   * 用例之间会换着 mock CRM/CLI，缓存会把上一个用例的结果喂给下一个。
   */
  autoChatCache?: boolean;
  /**
   * 自动聊兜底扫描（每分钟补扫漏掉的入站消息）。
   * 测试环境默认关闭，否则定时器会在用例中途插入草稿，让断言变得不确定。
   */
  autoChatSweep?: boolean;
  /** Explicit test-only auth bypass; see crm-auth.ts. Never valid in production. */
  allowTestAuth?: boolean;
  /**
   * Number of trusted reverse-proxy hops for rate-limit client IPs.
   * Production topology is gateway nginx -> plugin (1 hop); set
   * TRUST_PROXY_HOPS=2 only if another trusted proxy sits in front of the
   * gateway. Never trust an unbounded X-Forwarded-For chain.
   */
  trustProxyHops?: number;
}

function parseEnum<const Values extends readonly string[]>(
  name: string,
  value: string | undefined,
  values: Values,
  fallback: Values[number]
): Values[number] {
  const candidate = value?.trim() || fallback;
  if (!values.includes(candidate)) {
    throw new Error(`${name} must be one of: ${values.join(", ")}`);
  }
  return candidate as Values[number];
}

export function parseBoolean(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const candidate = value.trim().toLowerCase();
  if (candidate === "true") return true;
  if (candidate === "false") return false;
  throw new Error(`${name} must be either true or false`);
}

/** 有界的整型环境变量；空值或用例外的值一律回落默认，不让一个手滑的 env 让服务起不来。 */
export function parseInteger(name: string, value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const candidate = value?.trim();
  if (!candidate) return fallback;
  if (!/^-?\d+$/u.test(candidate)) throw new Error(`${name} must be an integer`);
  const parsed = Number(candidate);
  if (parsed < minimum || parsed > maximum) throw new Error(`${name} must be between ${minimum} and ${maximum}`);
  return parsed;
}

export function parseAllowTestAuth(value: string | undefined): boolean {
  const candidate = value?.trim();
  if (!candidate || candidate === "0" || candidate.toLowerCase() === "false") return false;
  if (candidate === "1") return true;
  throw new Error("WHATSAPP_ALLOW_TEST_AUTH must be 1, 0, or unset");
}

export function parsePort(value: string | undefined): number {
  const candidate = value?.trim() || "3100";
  if (!/^\d+$/u.test(candidate)) throw new Error("PORT must be an integer between 1 and 65535");
  const port = Number(candidate);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return port;
}

export function parseWebOrigin(value: string | undefined): string {
  const candidate = value?.trim() || "http://127.0.0.1:5173";
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("WEB_ORIGIN must be a valid HTTP(S) origin");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("WEB_ORIGIN must contain only an HTTP(S) scheme, host, and optional port");
  }
  return url.origin;
}

function parseSessionMasterKey(value: string | undefined): string | undefined {
  const candidate = value?.trim();
  if (!candidate) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(candidate)) {
    throw new Error("SESSION_MASTER_KEY must be valid base64 encoding exactly 32 bytes");
  }
  const decoded = Buffer.from(candidate, "base64");
  const canonical = decoded.toString("base64").replace(/=+$/u, "");
  if (decoded.length !== 32 || canonical !== candidate.replace(/=+$/u, "")) {
    throw new Error("SESSION_MASTER_KEY must be valid base64 encoding exactly 32 bytes");
  }
  return candidate;
}

function parseMetaGraphBaseUrl(value: string | undefined): string | undefined {
  const candidate = value?.trim();
  if (!candidate) return undefined;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("META_GRAPH_BASE_URL must be a valid HTTP(S) URL");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new Error("META_GRAPH_BASE_URL must be a valid HTTP(S) URL without credentials, query, or fragment");
  }
  return url.toString().replace(/\/+$/u, "");
}

export function parseProxyUrl(name: string, value: string | undefined): string | undefined {
  const candidate = value?.trim();
  if (!candidate) return undefined;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use the http or https protocol`);
  }
  return url.toString();
}

export function parseBaileysProxyUrl(value: string | undefined): string | undefined {
  return parseProxyUrl("BAILEYS_PROXY_URL", value);
}

export function parseMetaProxyUrl(value: string | undefined): string | undefined {
  return parseProxyUrl("META_PROXY_URL", value);
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = parseEnum("NODE_ENV", environment.NODE_ENV, ["development", "test", "production"] as const, "development");
  const databaseClient = parseEnum(
    "DATABASE_CLIENT",
    environment.DATABASE_CLIENT,
    ["pglite", "postgres", "mysql"] as const,
    "pglite"
  );
  const databaseUrl = environment.DATABASE_URL?.trim() || undefined;
  const sessionMasterKey = parseSessionMasterKey(environment.SESSION_MASTER_KEY);
  const seedDemo = parseBoolean("SEED_DEMO", environment.SEED_DEMO, false);
  const enableDemoProvider = parseBoolean("ALLOW_DEMO_PROVIDER", environment.ALLOW_DEMO_PROVIDER, false);
  const autoMigrate = parseBoolean("AUTO_MIGRATE", environment.AUTO_MIGRATE, nodeEnv !== "production");
  const officialOnly = parseBoolean(
    "WHATSAPP_OFFICIAL_ONLY",
    environment.WHATSAPP_OFFICIAL_ONLY,
    nodeEnv === "production"
  );
  const metaGraphBaseUrl = parseMetaGraphBaseUrl(environment.META_GRAPH_BASE_URL);
  const allowTestAuth = parseAllowTestAuth(environment.WHATSAPP_ALLOW_TEST_AUTH);
  if (allowTestAuth && nodeEnv !== "test") {
    throw new Error("WHATSAPP_ALLOW_TEST_AUTH=1 is only allowed when NODE_ENV=test");
  }
  const trustProxyHops = parseInteger(
    "TRUST_PROXY_HOPS",
    environment.TRUST_PROXY_HOPS,
    nodeEnv === "production" ? 1 : 0,
    0,
    5
  );

  if ((databaseClient === "postgres" || databaseClient === "mysql") && !databaseUrl) {
    throw new Error(`DATABASE_URL is required when DATABASE_CLIENT=${databaseClient}`);
  }
  if (seedDemo && !enableDemoProvider) {
    throw new Error("SEED_DEMO requires ALLOW_DEMO_PROVIDER=true");
  }
  if (nodeEnv === "production") {
    if (databaseClient !== "mysql") throw new Error("DATABASE_CLIENT must be mysql in production");
    if (!sessionMasterKey) throw new Error("SESSION_MASTER_KEY is required in production");
    if (seedDemo) throw new Error("SEED_DEMO must be false in production");
    if (enableDemoProvider) throw new Error("ALLOW_DEMO_PROVIDER must be false in production");
    if (autoMigrate) throw new Error("AUTO_MIGRATE must be false in production");
    // WHATSAPP_OFFICIAL_ONLY 未设置时上面已默认 true（fail-closed）；
    // 显式 false 是运维主动开通 Baileys，生产允许，不再拒绝启动。
    if ((environment.PLUGIN_TOKEN_SECRET?.trim().length || 0) < 32) {
      throw new Error("PLUGIN_TOKEN_SECRET (at least 32 characters) is required in production");
    }
    if (metaGraphBaseUrl && metaGraphBaseUrl !== "https://graph.facebook.com") {
      throw new Error("META_GRAPH_BASE_URL must use https://graph.facebook.com in production");
    }
  }

  const host = environment.HOST?.trim() || "127.0.0.1";
  if (/\s/u.test(host)) throw new Error("HOST must not contain whitespace");

  return {
    nodeEnv,
    host,
    port: parsePort(environment.PORT),
    webOrigin: parseWebOrigin(environment.WEB_ORIGIN),
    databaseClient,
    pglitePath: path.resolve(process.cwd(), environment.PGLITE_PATH?.trim() || ".data/pgdata"),
    databaseUrl,
    sessionMasterKey,
    seedDemo,
    enableDemoProvider,
    autoMigrate,
    officialOnly,
    allowPrivateAiEndpoints: parseBoolean(
      "ALLOW_PRIVATE_AI_ENDPOINTS",
      environment.ALLOW_PRIVATE_AI_ENDPOINTS,
      false
    ),
    baileysProxyUrl: parseBaileysProxyUrl(environment.BAILEYS_PROXY_URL),
    metaProxyUrl: parseMetaProxyUrl(environment.META_PROXY_URL),
    mediaStoragePath: path.resolve(process.cwd(), environment.MEDIA_STORAGE_PATH?.trim() || ".data/media"),
    metaGraphBaseUrl,
    pluginTokenSecret: environment.PLUGIN_TOKEN_SECRET?.trim() || undefined,
    crmBaseUrl: (environment.CRM_BASE_URL?.trim() || "http://127.0.0.1:4188").replace(/\/+$/u, ""),
    crmTimeoutMs: parseInteger("CRM_TIMEOUT_MS", environment.CRM_TIMEOUT_MS, 6_000, 500, 60_000),
    cliBinary: environment.SERVICE_CRM_WORKBUDDY_BIN?.trim() || undefined,
    cliTimeoutSeconds: parseInteger("SERVICE_CRM_CLI_TIMEOUT_SECONDS", environment.SERVICE_CRM_CLI_TIMEOUT_SECONDS, 90, 5, 600),
    cliWorkspacePath: path.resolve(process.cwd(), environment.SERVICE_CRM_CLI_WORKSPACE?.trim() || ".data/cli-workspace"),
    // 与 Runner 侧同名：一处配置就能同时管住「CRM 任务用的技能目录」和「插件自动回复用的技能目录」。
    cliSkillsDirs: environment.SERVICE_CRM_SKILLS_DIRS?.trim() || undefined,
    cliWarm: parseBoolean("SERVICE_CRM_CLI_WARM", environment.SERVICE_CRM_CLI_WARM, nodeEnv !== "test"),
    autoChatCache: parseBoolean("AUTO_CHAT_CACHE", environment.AUTO_CHAT_CACHE, nodeEnv !== "test"),
    autoChatSweep: parseBoolean("AUTO_CHAT_SWEEP", environment.AUTO_CHAT_SWEEP, nodeEnv !== "test"),
    allowTestAuth,
    trustProxyHops
  };
}

/**
 * 运行时生产边界（app.ts 启动时调用，与 loadConfig 的 env 校验同口径）。
 * 抽出来是为了能单测：生产显式 officialOnly=false（开通 Baileys）必须能启动，
 * 而 officialOnly 未设置时由调用方先按 nodeEnv 默认成 true（fail-closed）。
 */
export function assertProductionRuntimeBoundaries(
  config: AppConfig,
  resolved: { demoProviderEnabled: boolean; autoMigrate: boolean }
): void {
  if (config.nodeEnv !== "production") return;
  if (config.databaseClient !== "mysql") throw new Error("DATABASE_CLIENT must be mysql in production");
  if (!config.sessionMasterKey || Buffer.from(config.sessionMasterKey, "base64").length !== 32) {
    throw new Error("SESSION_MASTER_KEY must decode to exactly 32 bytes in production");
  }
  if (config.seedDemo || resolved.demoProviderEnabled) throw new Error("Demo features must be disabled in production");
  if (resolved.autoMigrate) throw new Error("AUTO_MIGRATE must be false in production");
  // officialOnly=false 是显式开通 Baileys，生产允许；未设置时已在调用方默认 true。
  const graphBaseUrl = config.metaGraphBaseUrl?.replace(/\/+$/u, "");
  if (graphBaseUrl && graphBaseUrl !== "https://graph.facebook.com") {
    throw new Error("META_GRAPH_BASE_URL must use https://graph.facebook.com in production");
  }
}

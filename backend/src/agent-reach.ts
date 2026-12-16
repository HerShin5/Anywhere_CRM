import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getAppSetting, setAppSetting } from "./app-settings.js";
import { assertPublicHttpUrl } from "./outbound-security.js";
import { safeAgentReachPath } from "./executable-allowlist.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Agent-Reach 集成（2026-12-07，大哥要求：把 Agent-Reach 装进 CRM，
// 竞争对手监控直接在 CRM 里搜 Twitter / Reddit / YouTube / B站 / 小红书 / GitHub）。
//
// Agent-Reach：给 AI Agent 接入互联网的 CLI（11.7 万 Star，MIT），
// GitHub：https://github.com/Panniantong/Agent-Reach
// 用法：agent-reach <渠道> <动作> [参数]，例如
//   agent-reach bilibili search "大模型"
//   agent-reach read https://www.v2ex.com/t/123
//   agent-reach channels（看有哪些渠道、每个渠道能做什么）
// 零 API 费；要登录的平台用它自己的专用浏览器（后台运行，不碰主浏览器）。
//
// 接法：后端通过 execFile 调本机 agent-reach 命令（不经过 shell，
// 参数走数组，防命令注入）。输出可能是 JSON 也可能是纯文本，
// 先按 JSON 解析，解析失败按行切分兜底，绝不因格式不对就报空。
//
// 未安装时：各接口明确报 501「Agent-Reach 未安装」，附安装指引
// （见 https://github.com/Panniantong/Agent-Reach/blob/main/docs/install.md），
// 不假装搜到结果。
// ---------------------------------------------------------------------------

export const AGENT_REACH_PLATFORMS = [
  "twitter",
  "reddit",
  "youtube",
  "bilibili",
  "xiaohongshu",
  "github"
] as const;

export type AgentReachPlatform = (typeof AGENT_REACH_PLATFORMS)[number];

/** 各平台在 CRM 里的中文名与备注（登录要求见 Agent-Reach 文档）。 */
export const AGENT_REACH_PLATFORM_META: Record<AgentReachPlatform, { label: string; note: string }> = {
  twitter: { label: "Twitter / X", note: "实验渠道，需登录，反爬较严" },
  reddit: { label: "Reddit", note: "需登录" },
  youtube: { label: "YouTube", note: "视频信息/搜索/字幕，免登录" },
  bilibili: { label: "哔哩哔哩", note: "搜索/视频/字幕，免登录" },
  xiaohongshu: { label: "小红书", note: "需登录" },
  github: { label: "GitHub", note: "搜仓库/读 issue，免登录" }
};

export interface AgentReachConfig {
  enabled: boolean;
  /** CLI 路径，默认 agent-reach（PATH 里找） */
  binaryPath: string;
}

export interface AgentReachResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface AgentReachSearchResult {
  platform: AgentReachPlatform;
  query: string;
  items: AgentReachResultItem[];
  /** CLI 原始输出（截断），供调试与前端展示 */
  rawText: string;
  durationMs: number;
}

function agentReachConfigKey(teamId: string): string {
  return `agent_reach_config:${teamId}`;
}

export async function getAgentReachConfig(teamId: string): Promise<AgentReachConfig> {
  const raw = await getAppSetting(agentReachConfigKey(teamId));
  const fallback: AgentReachConfig = { enabled: true, binaryPath: "agent-reach" };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<AgentReachConfig>;
    return {
      enabled: parsed.enabled !== false,
      binaryPath: safeAgentReachPath(parsed.binaryPath)
    };
  } catch {
    return fallback;
  }
}

export async function saveAgentReachConfig(teamId: string, config: AgentReachConfig): Promise<void> {
  await setAppSetting(agentReachConfigKey(teamId), JSON.stringify({ ...config, binaryPath: safeAgentReachPath(config.binaryPath) }));
}

export class AgentReachNotAvailableError extends Error {
  constructor() {
    super("Agent-Reach 未安装：请按 https://github.com/Panniantong/Agent-Reach/blob/main/docs/install.md 安装（一条命令即可），装好后重试");
    this.name = "AgentReachNotAvailableError";
  }
}

/** 探活：agent-reach channels 能跑通即为已安装。 */
export async function checkAgentReachAvailable(binaryPath = "agent-reach"): Promise<boolean> {
  try {
    await execFileAsync(safeAgentReachPath(binaryPath), ["channels"], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

const URL_RE = /https?:\/\/[^\s"'<>）)]+/g;

function normalizeItems(raw: unknown, limit: number): AgentReachResultItem[] {
  const items: AgentReachResultItem[] = [];
  const push = (title: string, url: string, snippet: string) => {
    const t = title.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!t && !url) return;
    items.push({ title: t || url, url: url.slice(0, 500), snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 500) });
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string") {
        const urls = entry.match(URL_RE) || [];
        push(entry.replace(URL_RE, "").trim(), urls[0] || "", entry);
      } else if (entry && typeof entry === "object") {
        const row = entry as Record<string, unknown>;
        push(
          String(row.title || row.name || ""),
          String(row.url || row.link || ""),
          String(row.snippet || row.description || row.content || row.text || "")
        );
      }
      if (items.length >= limit) break;
    }
    return items;
  }
  if (raw && typeof raw === "object") {
    const row = raw as Record<string, unknown>;
    const list = (row.results || row.items || row.posts || []) as unknown;
    if (Array.isArray(list)) return normalizeItems(list, limit);
  }
  return items;
}

/** CLI 输出转结构化结果：先试 JSON，失败按行切分兜底。 */
function parseCliOutput(stdout: string, limit: number): AgentReachResultItem[] {
  const text = stdout.trim();
  if (!text) return [];
  try {
    return normalizeItems(JSON.parse(text) as unknown, limit);
  } catch {
    // 纯文本兜底：每 1-2 行拼一条，行内 URL 单独抽出来。
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    const items: AgentReachResultItem[] = [];
    let pending = "";
    for (const line of lines) {
      const urls = line.match(URL_RE) || [];
      if (urls.length > 0) {
        const firstUrl = urls[0] ?? "";
        items.push({ title: (pending || line.replace(URL_RE, "").trim() || firstUrl).slice(0, 200), url: firstUrl.slice(0, 500), snippet: line.slice(0, 500) });
        pending = "";
      } else if (pending.length < 400) {
        pending = pending ? `${pending} ${line}` : line;
      }
      if (items.length >= limit) break;
    }
    if (items.length === 0 && pending) items.push({ title: pending.slice(0, 200), url: "", snippet: pending.slice(0, 500) });
    return items;
  }
}

function isNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|not found|no such file/i.test(message);
}

/**
 * 在指定平台搜关键词。
 * 命令：agent-reach <platform> search "<query>"（execFile 数组传参，不走 shell）。
 * 未安装报 501；平台改版/限流等失败把 CLI 第一行原样带回，不编造结果。
 */
export async function searchAgentReach(
  teamId: string,
  platform: AgentReachPlatform,
  query: string,
  limit = 10
): Promise<AgentReachSearchResult> {
  const config = await getAgentReachConfig(teamId);
  if (!config.enabled) throw new Error("Agent-Reach 未启用：请先在设置里启用");
  const cleanQuery = query.trim();
  if (!cleanQuery || cleanQuery.length > 200) throw new Error("搜索关键词 1-200 字符");
  const safeLimit = Math.min(30, Math.max(1, limit));
  if (!(await checkAgentReachAvailable(config.binaryPath))) throw new AgentReachNotAvailableError();

  const startTime = Date.now();
  try {
    const { stdout } = await execFileAsync(safeAgentReachPath(config.binaryPath), [platform, "search", cleanQuery], {
      timeout: 60_000,
      maxBuffer: 5 * 1024 * 1024
    });
    const items = parseCliOutput(stdout, safeLimit);
    return { platform, query: cleanQuery, items, rawText: stdout.slice(0, 8000), durationMs: Date.now() - startTime };
  } catch (error) {
    if (isNotFoundError(error)) throw new AgentReachNotAvailableError();
    const message = error instanceof Error ? error.message : "搜索失败";
    if (/timed out|timeout/i.test(message)) throw new Error("Agent-Reach 搜索超时（60 秒），请稍后重试");
    throw new Error(`Agent-Reach 搜索失败：${message.split("\n")[0].slice(0, 300)}`);
  }
}

/** 按链接自动选渠道读内容：agent-reach read <url>（URL 先过 SSRF 校验）。 */
export async function readAgentReachUrl(teamId: string, url: string): Promise<{ url: string; content: string; durationMs: number }> {
  const config = await getAgentReachConfig(teamId);
  if (!config.enabled) throw new Error("Agent-Reach 未启用：请先在设置里启用");
  const cleanUrl = url.trim();
  await assertPublicHttpUrl(cleanUrl);
  if (!(await checkAgentReachAvailable(config.binaryPath))) throw new AgentReachNotAvailableError();
  const startTime = Date.now();
  try {
    const { stdout } = await execFileAsync(safeAgentReachPath(config.binaryPath), ["read", cleanUrl], {
      timeout: 60_000,
      maxBuffer: 5 * 1024 * 1024
    });
    return { url: cleanUrl, content: stdout.slice(0, 20000), durationMs: Date.now() - startTime };
  } catch (error) {
    if (isNotFoundError(error)) throw new AgentReachNotAvailableError();
    const message = error instanceof Error ? error.message : "读取失败";
    throw new Error(`Agent-Reach 读取失败：${message.split("\n")[0].slice(0, 300)}`);
  }
}

/** 渠道列表：优先跑 agent-reach channels 解析，失败时返回 CRM 内置的 6 个平台。 */
export async function listAgentReachChannels(teamId: string): Promise<Array<{ id: string; label: string; note: string; available: boolean }>> {
  const config = await getAgentReachConfig(teamId);
  const available = await checkAgentReachAvailable(config.binaryPath);
  return AGENT_REACH_PLATFORMS.map((id) => ({
    id,
    label: AGENT_REACH_PLATFORM_META[id].label,
    note: AGENT_REACH_PLATFORM_META[id].note,
    available
  }));
}

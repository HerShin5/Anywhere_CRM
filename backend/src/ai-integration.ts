import { getAppSetting, setAppSetting } from "./app-settings.js";
import { assertPublicHttpUrl } from "./outbound-security.js";

// ---------------------------------------------------------------------------
// AI 接入口子（2026-12-07，大哥要求：AI 先不完整实现，但口子要留好，
// 以后接的时候直接能用）。
//
// 留好的口子：
//   1）Provider 配置：Dify 知识库 + AI Agent，两种登录方式——
//      official（Dify 官方账号，baseUrl 默认 https://api.dify.ai/v1，
//      用 Dify 账号里领的 API Key）与 api_key（第三方/自建 Dify 或
//      OpenAI 兼容端点，自填 baseUrl + Key）。配置存在 app_settings，
//      apiKey 只存服务端，GET 接口永不回显。
//   2）知识库问答：askKnowledgeBase（Dify 数据集检索 /v1/datasets/:id/retrieve）。
//   3）通用对话：callAiProvider（Dify /v1/chat-messages 或 OpenAI 兼容
//      /chat/completions），话术建议与客户分析都走它。
//   4）HTTP 口子（见 routes/ai-integration.ts）：
//      POST /api/ai-integration/kb/ask（知识库问答）、
//      POST /api/ai-integration/reply-suggest（帮销售回客户消息、给话术建议）、
//      GET /api/ai-integration/customers/:id/analysis（客户分析）、
//      POST /api/leads/:id/intent（意向分级 高/中/低，已实现，AI 以后直接调）。
// 未配置 Provider 时各口子明确报 501「AI 未接入」，不假装出结果；
// 配好 Key 后同一接口直接走真调用，不用改调用方。
// ---------------------------------------------------------------------------

export type AiProviderKind = "dify" | "openai-compatible";
export type AiAuthMode = "official" | "api_key";

export interface AiProviderConfig {
  provider: AiProviderKind;
  /** official = Dify 官方账号；api_key = 第三方/自建端点 */
  authMode: AiAuthMode;
  /** Dify 官方默认 https://api.dify.ai/v1；第三方自填 */
  baseUrl: string;
  /** API Key（只存服务端，永不回显） */
  apiKey: string;
  /** Dify 知识库数据集 id（知识库问答用） */
  datasetId: string;
  /** OpenAI 兼容端点的模型名 */
  model: string;
  enabled: boolean;
}

function aiProviderConfigKey(teamId: string): string {
  return `ai_provider_config:${teamId}`;
}

export function defaultBaseUrl(provider: AiProviderKind, authMode: AiAuthMode): string {
  if (provider === "dify" && authMode === "official") return "https://api.dify.ai/v1";
  return "";
}

export async function getAiProviderConfig(teamId: string): Promise<AiProviderConfig> {
  const raw = await getAppSetting(aiProviderConfigKey(teamId));
  if (!raw) {
    return { provider: "dify", authMode: "official", baseUrl: defaultBaseUrl("dify", "official"), apiKey: "", datasetId: "", model: "", enabled: false };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AiProviderConfig>;
    const provider: AiProviderKind = parsed.provider === "openai-compatible" ? "openai-compatible" : "dify";
    const authMode: AiAuthMode = parsed.authMode === "api_key" ? "api_key" : "official";
    return {
      provider,
      authMode,
      baseUrl: typeof parsed.baseUrl === "string" && parsed.baseUrl
        ? parsed.baseUrl
        : defaultBaseUrl(provider, authMode),
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      datasetId: typeof parsed.datasetId === "string" ? parsed.datasetId : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      enabled: parsed.enabled === true
    };
  } catch {
    return { provider: "dify", authMode: "official", baseUrl: defaultBaseUrl("dify", "official"), apiKey: "", datasetId: "", model: "", enabled: false };
  }
}

export async function saveAiProviderConfig(teamId: string, config: AiProviderConfig): Promise<void> {
  await setAppSetting(aiProviderConfigKey(teamId), JSON.stringify(config));
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super("AI 未接入：请先在设置里配置 AI Provider（Dify 或 OpenAI 兼容端点）");
    this.name = "AiNotConfiguredError";
  }
}

function requireConfigured(config: AiProviderConfig): void {
  if (!config.enabled || !config.apiKey || !config.baseUrl) throw new AiNotConfiguredError();
}

async function aiFetch(url: string, apiKey: string, body: unknown, timeoutMs = 30_000): Promise<Record<string, unknown>> {
  // SSRF：调用前校验目标为公网 HTTP/HTTPS（保存时也校验，这里兜住历史已存的内网 baseUrl）。
  await assertPublicHttpUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: controller.signal
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw new Error(`AI Provider 返回 HTTP ${response.status}：${String((data as { message?: unknown }).message || (data as { error?: unknown }).error || "")}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** 通用对话（Dify 应用对话 / OpenAI 兼容 chat completions），返回纯文本回答。 */
export async function callAiProvider(
  teamId: string,
  prompt: string,
  user = "crm"
): Promise<string> {
  const config = await getAiProviderConfig(teamId);
  requireConfigured(config);
  const base = config.baseUrl.replace(/\/$/, "");
  if (config.provider === "dify") {
    const data = await aiFetch(`${base}/chat-messages`, config.apiKey, {
      inputs: {},
      query: prompt,
      response_mode: "blocking",
      user
    });
    return String(data.answer || "");
  }
  const data = await aiFetch(`${base}/chat/completions`, config.apiKey, {
    model: config.model || "gpt-4o-mini",
    messages: [{ role: "user", content: prompt }]
  });
  const choices = (data.choices || []) as Array<{ message?: { content?: string } }>;
  return String(choices[0]?.message?.content || "");
}

export interface KbSegment {
  content: string;
  score: number;
  source: string;
}

/** 知识库问答：Dify 数据集检索，返回命中的片段（附来源与分数）。 */
export async function askKnowledgeBase(
  teamId: string,
  question: string,
  datasetId?: string
): Promise<{ answer: string; segments: KbSegment[] }> {
  const config = await getAiProviderConfig(teamId);
  requireConfigured(config);
  if (config.provider !== "dify") {
    throw new Error("知识库问答目前只支持 Dify 数据集，OpenAI 兼容端点请先在 Dify 里建知识库");
  }
  const dataset = datasetId || config.datasetId;
  if (!dataset) throw new Error("知识库问答需要配置 Dify 数据集 id");
  const base = config.baseUrl.replace(/\/$/, "");
  const data = await aiFetch(`${base}/datasets/${encodeURIComponent(dataset)}/retrieve`, config.apiKey, {
    query: question,
    retrieval_model: { search_method: "hybrid_search", reranking_enable: false, top_k: 5, score_threshold_enabled: false }
  });
  const records = (data.records || []) as Array<Record<string, unknown>>;
  const segments: KbSegment[] = records.map((record) => {
    const segment = (record.segment || {}) as Record<string, unknown>;
    return {
      content: String(segment.content || ""),
      score: Number(record.score || 0),
      source: String((segment as { document?: { name?: string } }).document?.name || "")
    };
  });
  const context = segments.map((item) => item.content).join("\n---\n");
  const answer = context
    ? await callAiProvider(teamId, `只根据下面资料回答问题，不要编造。资料：\n${context}\n\n问题：${question}`)
    : "知识库里没有找到相关资料。";
  return { answer, segments };
}

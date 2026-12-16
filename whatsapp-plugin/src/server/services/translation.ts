import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import type { ChatMessage, Translation } from "../../shared/types.js";
import type { AppConfig } from "../config.js";
import { Repository } from "../db/repository.js";
import { DomainError } from "../errors.js";
import { RealtimeHub } from "../realtime.js";
import { EncryptionService } from "../security/encryption.js";

/**
 * 翻译用的系统提示词。
 *
 * **与扩展侧 `whatsapp-web-translator/src/provider.js` 的 `TRANSLATOR_SYSTEM_PROMPT`
 * 逐字相同** —— `whatsapp-web-translator/tests/parity.test.mjs` 会把两份抠出来比对，
 * 改一处必须同步另一处，否则 CRM 里的翻译和浏览器里的翻译会出两套译风。
 *
 * ⚠️ 每一句都是踩坑换来的，别删：
 * - `Output the translation only … no original text` —— 少了它，部分模型会回
 *   「Here is the translation: …」，而这句会**原样显示在界面上**。
 * - `Do not think step by step` —— 翻译不需要推理。推理型模型（gpt-5.x / o 系列）
 *   会把绝大部分时间花在内部推理上，这正是「翻译超时」的头号原因。
 * - 保住数字/型号/换行 —— 外贸场景里错一个字就是事故。
 */
export const TRANSLATOR_SYSTEM_PROMPT = [
  "You are a professional B2B trade translator. Translate the user's text into the target language.",
  "Output the translation only: no preamble, no explanation, no notes, no quotes, no original text.",
  "Do not think step by step, do not deliberate, do not restate the request. Translate directly.",
  "Keep names, numbers, currencies, dates, model numbers, URLs and line breaks exactly as they are, and keep the original tone."
].join("\n");

/**
 * 剥掉模型带进译文的提示前缀（与 backend/src/translation-plugin.ts
 * cleanTranslatedText 同口径，插件独立打包只能各留一份）：
 * 系统提示回显、「Translate from …:」复述、「译文：/ Translation: /
 * Here is the translation:」开场白、整段代码块包裹。只剥开头，正文不动。
 */
const TRANSLATION_PREFIX_PATTERNS: RegExp[] = [
  /^You are a professional B2B trade translator[^\n]*\n?/iu,
  /^Output the translation only[^\n]*\n?/iu,
  /^Do not think step by step[^\n]*\n?/iu,
  /^Keep names, numbers, currencies[^\n]*\n?/iu,
  /^Translate from [A-Za-z-]{2,20} to [A-Za-z-]{2,20}\s*[:：]\s*/iu,
  /^Translate the following(?: text)?(?: into [A-Za-z ]+)?\s*[:：]\s*/iu,
  /^(?:Sure[,!]?\s*)?(?:Here(?:'s| is) (?:the )?translation)\s*[:：]\s*/iu,
  /^The translation (?:is|of the (?:above|following)(?: text)? is)\s*[:：]?\s*/iu,
  /^(?:Translated text|Translation|Translated)\s*[:：]\s*/iu,
  /^(?:以下是|下面是)?(?:中文|英文|英语)?(?:译文|翻译结果|翻译)(?:如下\s*[:：]?|\s*[:：])\s*/u,
  /^(?:译文|翻译结果|Translation|Translated text)\s*\n/iu
];

export function cleanTranslatedText(raw: string): string {
  let text = String(raw || "").replace(/\r\n/g, "\n").trim();
  const fenced = text.match(/^```[A-Za-z-]*\n([\s\S]*?)\n?```$/u);
  if (fenced) text = fenced[1].trim();
  for (let round = 0; round < 8; round += 1) {
    const before = text;
    for (const pattern of TRANSLATION_PREFIX_PATTERNS) {
      text = text.replace(pattern, "").trimStart();
    }
    if (text === before) break;
  }
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === "\"" && last === "\"") || (first === "'" && last === "'")
      || (first === "“" && last === "”") || (first === "「" && last === "」")) {
      text = text.slice(1, -1).trim();
    }
  }
  return text;
}

const mockTranslations = new Map<string, string>([
  ["Hola, nos interesan 500 unidades. ¿Podrían compartir el precio FOB?", "您好，我们对 500 件产品感兴趣。可以提供 FOB 报价吗？"],
  ["Necesitamos muestras antes de confirmar el pedido.", "我们需要先收到样品，再确认订单。"],
  ["Could you confirm the lead time for the custom packaging?", "可以确认定制包装的交货周期吗？"],
  ["Can you send the latest catalog?", "可以发送最新的产品目录吗？"],
  ["¿Cuál es la cantidad mínima de pedido?", "最小起订量是多少？"]
]);

function normalizeLanguage(language: string): string {
  return language.toLowerCase().split("-")[0];
}

export function detectLanguage(text: string): string {
  if (/[一-鿿]/u.test(text)) return "zh";
  if (/[а-яё]/iu.test(text)) return "ru";
  if (/\b(hola|gracias|pedido|precio|muestras|necesitamos|cuál|pueden|podrían)\b/iu.test(text)) return "es";
  if (/\b(olá|obrigado|preço|pedido|amostras|vocês)\b/iu.test(text)) return "pt";
  if (/\b(bonjour|merci|prix|commande|échantillon)\b/iu.test(text)) return "fr";
  return "en";
}

function isTranslatable(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^\d+([.,]\d+)?$/u.test(trimmed)) return false;
  if (/^(https?:\/\/|www\.)\S+$/iu.test(trimmed)) return false;
  if (/^[\p{Emoji}\p{Emoji_Presentation}\s]+$/u.test(trimmed)) return false;
  return /\p{L}/u.test(trimmed);
}

// NEW-P2-B FIX (2026-12-06): 与 backend/src/outbound-security.ts 对齐的完整
// 黑名单。此前只拦 10/127/192.168/169.254/172.16-31 与 fc/fd，漏了
// 100.64.0.0/10、192.0.0.0/24、198.18.0.0/15、0.0.0.0/8、224.0.0.0/4
// 组播、fe80::/10 链路本地与 ::ffff: IPv4 映射地址，AI 端点 DNS 解析到
// 这些地址即可绕过 validateEndpoint 的内网校验。
function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 198 && b >= 18 && b <= 19)
    || (a === 100 && b >= 64 && b <= 127)
    || a >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0];
  if (normalized.startsWith("::ffff:")) {
    // IPv4 映射地址按映射出的 IPv4 段判定，覆盖 127/10/192.168/100.64/
    // 192.0.0/198.18/172.16-31/169.254/0/224+ 全部保留段。
    const mapped = normalized.slice("::ffff:".length);
    if (mapped.includes(".")) return isPrivateIpv4(mapped);
    return true;
  }
  return normalized === "::"
    || normalized === "::1"
    || normalized.startsWith("fc")
    || normalized.startsWith("fd")
    || normalized.startsWith("fe8")
    || normalized.startsWith("fe9")
    || normalized.startsWith("fea")
    || normalized.startsWith("feb");
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}


/**
 * 占位示例域名（RFC 2606 保留：example.com/org/net、*.example、*.test、
 * *.invalid、*.localhost）永远解析不到真实服务。存量测试配置把
 * https://example.invalid/v1 当翻译模型启用后，每次翻译都抛原始
 * `getaddrinfo ENOTFOUND example.invalid` 给用户看——既看不懂，也像系统坏了。
 * 保存时直接拦、翻译/测试时翻成人话，明确说还没配真实模型，不假装可用。
 */
export function isPlaceholderAiHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/u, "").replace(/^\[(.*)\]$/u, "$1");
  return host === "example.com" || host.endsWith(".example.com")
    || host === "example.org" || host.endsWith(".example.org")
    || host === "example.net" || host.endsWith(".example.net")
    || host === "example" || host.endsWith(".example")
    || host.endsWith(".test") || host.endsWith(".invalid") || host.endsWith(".localhost");
}

export function placeholderAiBaseUrlMessage(hostname: string): string {
  return `翻译模型地址还是占位示例（${hostname}），还没配置真实模型。请到「AI 翻译」设置里填真实 Base URL 和 API Key 后再翻译。`;
}

/** 保存 Provider 前的同步校验：格式、协议、占位域名。DNS/内网在调用时再验。 */
export function assertAiProviderBaseUrlUsable(baseUrl: string, allowPrivateAiEndpoints = false): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new DomainError("AI_BASE_URL_INVALID", 400, "Base URL 格式不对，请填完整的模型服务地址，例如 https://你的中转站域名/v1");
  }
  if (isPlaceholderAiHostname(url.hostname)) {
    throw new DomainError("AI_BASE_URL_PLACEHOLDER", 400, placeholderAiBaseUrlMessage(url.hostname));
  }
  if (url.protocol !== "https:" && !(allowPrivateAiEndpoints && url.protocol === "http:")) {
    throw new DomainError("AI_BASE_URL_INVALID", 400, "Base URL 必须使用 HTTPS，请检查模型服务地址");
  }
}

/** 把底层网络/配置报错翻成人话，原始 getaddrinfo/ENOTFOUND 不再上界面。 */
export function humanizeAiProviderError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/占位示例|还没配置真实模型/u.test(raw)) return raw;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/iu.test(raw)) {
    return "翻译模型地址解析不到，域名可能写错或还没配置真实模型。请到「AI 翻译」设置里检查 Base URL。";
  }
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network/iu.test(raw)) {
    return "连不上翻译模型服务，请检查 Base URL 是否正确、服务是否在线，稍后再试。";
  }
  if (/abort|timeout|timed out/iu.test(raw)) {
    return "翻译模型响应超时，请稍后再试，或检查模型服务是否正常。";
  }
  return raw || "翻译失败，请检查「AI 翻译」设置里的模型配置。";
}

export class TranslationService {
  constructor(
    private readonly repository: Repository,
    private readonly encryption: EncryptionService,
    private readonly realtime: RealtimeHub,
    private readonly config: AppConfig
  ) {}

  async processIncoming(message: ChatMessage): Promise<Translation | null> {
    const ownerUserId = await this.repository.getMessageOwnerUserId(message.id);
    const preference = await this.repository.getTranslationPreference(ownerUserId ?? undefined);
    if (!preference.autoTranslate) return null;
    return this.translate(message.id, "automatic");
  }

  async translate(messageId: string, trigger: "automatic" | "manual"): Promise<Translation | null> {
    const message = await this.repository.getMessage(messageId);
    if (!message || !isTranslatable(message.body)) return null;

    const ownerUserId = await this.repository.getMessageOwnerUserId(message.id);
    const preference = await this.repository.getTranslationPreference(ownerUserId ?? undefined);
    const sourceLanguage = message.sourceLanguage ?? detectLanguage(message.body);
    if (normalizeLanguage(sourceLanguage) === normalizeLanguage(preference.targetLanguage)) return null;
    if (trigger === "automatic" && !preference.autoTranslate) return null;
    if (!preference.providerId) {
      if (trigger === "automatic") return null;
      throw new DomainError("AI_PROVIDER_NOT_CONFIGURED", 409, "还没配置翻译模型，请先到「AI 翻译」设置里添加真实模型（Base URL + API Key）。");
    }

    const profile = await this.repository.getAiProfile(preference.providerId, ownerUserId ?? undefined);
    if (!profile || !profile.enabled) {
      if (trigger === "automatic") return null;
      throw new DomainError("AI_PROVIDER_UNAVAILABLE", 409, "当前翻译模型不可用（可能已被停用或删除），请到「AI 翻译」设置里重新选择或添加真实模型。");
    }
    // 自动翻译遇到占位示例地址直接跳过，不给每条新消息刷一条失败记录；
    // 手动翻译走下面的失败记录，把人话原因显示在气泡里。
    if (trigger === "automatic" && profile.kind !== "mock" && profile.baseUrl) {
      try {
        if (isPlaceholderAiHostname(new URL(profile.baseUrl).hostname)) return null;
      } catch {
        return null;
      }
    }

    const pending = await this.repository.createPendingTranslation({
      messageId: message.id,
      sourceLanguage,
      targetLanguage: preference.targetLanguage,
      profileId: profile.id,
      model: profile.model,
      trigger
    });
    if (pending.status === "translated") return pending;

    this.realtime.publish("translation.started", message.accountId, pending);
    try {
      const result =
        profile.kind === "mock"
          ? this.mockTranslate(message.body, preference.targetLanguage)
          : await this.openAiTranslate(
              profile.baseUrl,
              profile.apiKeyCipher,
              profile.model,
              message.body,
              sourceLanguage,
              preference.targetLanguage
            );
      const completed = await this.repository.completeTranslation(pending.id, result.text, result.tokenUsage);
      this.realtime.publish("translation.completed", message.accountId, completed);
      return completed;
    } catch (error) {
      const reason = humanizeAiProviderError(error);
      const failed = await this.repository.failTranslation(pending.id, reason);
      this.realtime.publish("translation.failed", message.accountId, failed);
      return failed;
    }
  }

  async testProvider(profileId: string, ownerUserId: string): Promise<{ ok: boolean; text?: string; error?: string }> {
    const profile = await this.repository.getAiProfile(profileId, ownerUserId);
    if (!profile) throw new DomainError("AI_PROVIDER_NOT_FOUND", 404, "找不到这个翻译模型配置，可能已被删除。");
    try {
      const result =
        profile.kind === "mock"
          ? this.mockTranslate("Can you send the latest catalog?", "zh-CN")
          : await this.openAiTranslate(profile.baseUrl, profile.apiKeyCipher, profile.model, "Hello", "en", "zh-CN");
      await this.repository.updateAiProfileTest(profile.id, "success", null, ownerUserId);
      return { ok: true, text: result.text };
    } catch (error) {
      const reason = humanizeAiProviderError(error);
      await this.repository.updateAiProfileTest(profile.id, "failed", reason, ownerUserId);
      return { ok: false, error: reason };
    }
  }

  async completeStructuredJson(profileId: string, ownerUserId: string, system: string, user: string): Promise<{ content: string; model: string; tokenUsage: number }> {
    const profile = await this.repository.getAiProfile(profileId, ownerUserId);
    if (!profile || !profile.enabled) throw new Error("当前 AI 模型不可用（可能已被停用或删除），请检查模型配置。");
    if (profile.kind !== "openai") throw new Error("模拟模型不能用于客户分析，请配置真实模型。");
    const result = await this.openAiChat(profile.baseUrl, profile.apiKeyCipher, profile.model, [
      { role: "system", content: system },
      { role: "user", content: user }
    ]);
    return { ...result, model: profile.model };
  }

  private mockTranslate(text: string, targetLanguage: string): { text: string; tokenUsage: number } {
    const translated = mockTranslations.get(text) ?? `[${targetLanguage} 模拟译文] ${text}`;
    return { text: translated, tokenUsage: Math.ceil((text.length + translated.length) / 3) };
  }

  private async openAiTranslate(
    baseUrl: string | null,
    apiKeyCipher: string | null,
    model: string,
    text: string,
    sourceLanguage: string,
    targetLanguage: string
  ): Promise<{ text: string; tokenUsage: number }> {
    const result = await this.openAiChat(baseUrl, apiKeyCipher, model, [
      {
        role: "system",
        content: TRANSLATOR_SYSTEM_PROMPT
      },
      {
        role: "user",
        content: `Translate from ${sourceLanguage} to ${targetLanguage}:\n\n${text}`
      }
    ]);
    return { text: cleanTranslatedText(result.content), tokenUsage: result.tokenUsage };
  }

  private async openAiChat(
    baseUrl: string | null,
    apiKeyCipher: string | null,
    model: string,
    messages: Array<{ role: "system" | "user"; content: string }>
  ): Promise<{ content: string; tokenUsage: number }> {
    if (!baseUrl) throw new Error("还没配置翻译模型地址（Base URL），请到「AI 翻译」设置里填写真实地址。");
    if (!apiKeyCipher) throw new Error("还没配置翻译模型 API Key，请到「AI 翻译」设置里填写。");
    const endpoint = await this.validateEndpoint(baseUrl);
    const apiKey = this.encryption.decrypt(apiKeyCipher);
    // NEW-P2-1 FIX (2026-12-06): Set redirect to manual to prevent SSRF via
    // redirect. validateEndpoint() above only checks the configured URL, but
    // fetch followed redirects automatically, so a compromised/malicious AI
    // endpoint could 302 to http://169.254.169.254/ (or another internal
    // address) and the Bearer token would be sent there. Same pattern as
    // the N3 fix in backend/src/routes/exchange.ts.
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages
        }),
        signal: AbortSignal.timeout(20_000),
        redirect: "manual"
      });
    } catch (error) {
      throw new Error(humanizeAiProviderError(error));
    }
    // If response is a redirect, treat it as failed - do not follow to avoid SSRF.
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`翻译模型地址发生了跳转（HTTP ${response.status}），请检查 Base URL 是否填写正确。`);
    }
    if (!response.ok) {
      const safeBody = (await response.text()).slice(0, 300);
      throw new Error(response.status === 401 || response.status === 403
        ? `翻译模型拒绝了请求（HTTP ${response.status}），API Key 可能不正确或已失效，请到「AI 翻译」设置里检查。`
        : `翻译模型请求失败（HTTP ${response.status}）：${safeBody}`);
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { total_tokens?: number };
    };
    const content = payload.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("翻译模型没有返回译文，请检查模型名称是否正确，或稍后再试。");
    return { content, tokenUsage: payload.usage?.total_tokens ?? 0 };
  }

  private async validateEndpoint(baseUrl: string): Promise<string> {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new Error("翻译模型地址格式不对，请到「AI 翻译」设置里填完整的真实 Base URL。");
    }
    if (isPlaceholderAiHostname(url.hostname)) {
      throw new Error(placeholderAiBaseUrlMessage(url.hostname));
    }
    if (url.protocol !== "https:" && !(this.config.allowPrivateAiEndpoints && url.protocol === "http:")) {
      throw new Error("翻译模型地址必须使用 HTTPS，请检查 Base URL。");
    }
    let addresses: Array<{ address: string }>;
    try {
      addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
    } catch (error) {
      throw new Error(humanizeAiProviderError(error));
    }
    if (!this.config.allowPrivateAiEndpoints && addresses.some((item) => isPrivateAddress(item.address))) {
      throw new Error("翻译模型地址指向内网/本机，已拦截。请填公网可达的真实模型地址。");
    }
    const normalized = url.toString().replace(/\/$/u, "");
    if (normalized.endsWith("/chat/completions")) return normalized;
    return normalized.endsWith("/v1") ? `${normalized}/chat/completions` : `${normalized}/v1/chat/completions`;
  }
}

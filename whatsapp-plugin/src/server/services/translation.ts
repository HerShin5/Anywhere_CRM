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
      throw new DomainError("AI_PROVIDER_NOT_CONFIGURED", 409, "Configure an AI Provider before translating messages");
    }

    const profile = await this.repository.getAiProfile(preference.providerId, ownerUserId ?? undefined);
    if (!profile || !profile.enabled) throw new Error("AI Provider is unavailable");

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
      const reason = error instanceof Error ? error.message : "Unknown translation error";
      const failed = await this.repository.failTranslation(pending.id, reason);
      this.realtime.publish("translation.failed", message.accountId, failed);
      return failed;
    }
  }

  async testProvider(profileId: string, ownerUserId: string): Promise<{ ok: boolean; text?: string; error?: string }> {
    const profile = await this.repository.getAiProfile(profileId, ownerUserId);
    if (!profile) throw new DomainError("AI_PROVIDER_NOT_FOUND", 404, "AI Provider not found");
    try {
      const result =
        profile.kind === "mock"
          ? this.mockTranslate("Can you send the latest catalog?", "zh-CN")
          : await this.openAiTranslate(profile.baseUrl, profile.apiKeyCipher, profile.model, "Hello", "en", "zh-CN");
      await this.repository.updateAiProfileTest(profile.id, "success", null, ownerUserId);
      return { ok: true, text: result.text };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unknown provider error";
      await this.repository.updateAiProfileTest(profile.id, "failed", reason, ownerUserId);
      return { ok: false, error: reason };
    }
  }

  async completeStructuredJson(profileId: string, ownerUserId: string, system: string, user: string): Promise<{ content: string; model: string; tokenUsage: number }> {
    const profile = await this.repository.getAiProfile(profileId, ownerUserId);
    if (!profile || !profile.enabled) throw new Error("AI Provider is unavailable");
    if (profile.kind !== "openai") throw new Error("Mock Provider cannot run commercial customer analysis");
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
    if (!baseUrl) throw new Error("AI Base URL is not configured");
    if (!apiKeyCipher) throw new Error("AI API Key is not configured");
    const endpoint = await this.validateEndpoint(baseUrl);
    const apiKey = this.encryption.decrypt(apiKeyCipher);
    // NEW-P2-1 FIX (2026-12-06): Set redirect to manual to prevent SSRF via
    // redirect. validateEndpoint() above only checks the configured URL, but
    // fetch followed redirects automatically, so a compromised/malicious AI
    // endpoint could 302 to http://169.254.169.254/ (or another internal
    // address) and the Bearer token would be sent there. Same pattern as
    // the N3 fix in backend/src/routes/exchange.ts.
    const response = await fetch(endpoint, {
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
    // If response is a redirect, treat it as failed - do not follow to avoid SSRF.
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`AI request rejected redirect (HTTP ${response.status})`);
    }
    if (!response.ok) {
      const safeBody = (await response.text()).slice(0, 300);
      throw new Error(`AI request failed (${response.status}): ${safeBody}`);
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { total_tokens?: number };
    };
    const content = payload.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("AI response did not contain message content");
    return { content, tokenUsage: payload.usage?.total_tokens ?? 0 };
  }

  private async validateEndpoint(baseUrl: string): Promise<string> {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && !(this.config.allowPrivateAiEndpoints && url.protocol === "http:")) {
      throw new Error("AI Base URL must use HTTPS");
    }
    const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
    if (!this.config.allowPrivateAiEndpoints && addresses.some((item) => isPrivateAddress(item.address))) {
      throw new Error("Private AI endpoints are disabled");
    }
    const normalized = url.toString().replace(/\/$/u, "");
    if (normalized.endsWith("/chat/completions")) return normalized;
    return normalized.endsWith("/v1") ? `${normalized}/chat/completions` : `${normalized}/v1/chat/completions`;
  }
}

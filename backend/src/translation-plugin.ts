/**
 * 翻译插件 · CRM 侧核心服务（2026-12-06，第二批功能：获客核心）。
 *
 * 来源：Kevin 视频 #34（翻译插件大更新）、#12（网页端对话翻译插件）、
 * #23（翻译 SKILL 制作思考）。功能对标 Kevin 的翻译插件：
 * 网页端对话实时翻译、自动检测对方语言、自动跟随语言、翻译记录同步到 CRM。
 *
 * 与 WhatsApp 插件 `whatsapp-plugin/src/server/services/translation.ts` 的关系：
 * - WhatsApp 插件的翻译只服务 WhatsApp 会话，提示词 TRANSLATOR_SYSTEM_PROMPT
 *   两边保持一致（外贸场景：保住数字/型号/换行、只输出译文、不推理）。
 * - 本插件服务 CRM 侧全渠道：WhatsApp、邮件、网页聊天，翻译记录统一存 CRM，
 *   并可同步写入客户跟进记录（customerActivities）。
 *
 * 安全注意（不要破坏已修复漏洞）：
 * - 所有翻译记录按 teamId 隔离查询，跨租户不可见（P0-2 / N2 教训）。
 * - 翻译走 `callAiModel`，其内部 `createAiHttpClient` 已做 SSRF 防护
 *   （DNS 解析校验 + 内网段拦截），不要自己写 fetch 调 AI。
 * - 翻译文本长度上限 4000 字符，防止 AI 成本放大攻击（CV-11 教训）。
 */

import { callAiModel } from "./ai-model-runtime.js";
import { getAiConfig } from "./server-core.js";
import type { SessionUser } from "./types.js";

/**
 * 翻译系统提示词，与 WhatsApp 插件侧逐字对齐。
 * 每一句都是踩坑换来的：只输出译文、不推理、保住数字/型号/换行。
 */
export const TRANSLATOR_SYSTEM_PROMPT = [
  "You are a professional B2B trade translator. Translate the user's text into the target language.",
  "Output the translation only: no preamble, no explanation, no notes, no quotes, no original text.",
  "Do not think step by step, do not deliberate, do not restate the request. Translate directly.",
  "Keep names, numbers, currencies, dates, model numbers, URLs and line breaks exactly as they are, and keep the original tone."
].join("\n");

/** 支持的语言代码（BCP 47 主语言部分）。 */
export const SUPPORTED_LANGUAGES = [
  "zh", "en", "es", "pt", "fr", "ru", "ar", "de", "ja", "ko", "it", "nl", "tr", "vi", "th", "id"
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<string, string> = {
  zh: "中文", en: "英语", es: "西班牙语", pt: "葡萄牙语", fr: "法语",
  ru: "俄语", ar: "阿拉伯语", de: "德语", ja: "日语", ko: "韩语",
  it: "意大利语", nl: "荷兰语", tr: "土耳其语", vi: "越南语",
  th: "泰语", id: "印尼语"
};

/** 单次翻译文本上限，防止 AI 成本放大攻击。 */
export const MAX_TRANSLATE_CHARS = 4000;

export function normalizeLanguage(language: string): string {
  return language.toLowerCase().split("-")[0];
}

export function isSupportedLanguage(language: string): boolean {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(normalizeLanguage(language));
}

/**
 * 语言自动检测（规则式，与 WhatsApp 插件侧 detectLanguage 对齐并扩展）。
 * 覆盖中文、俄语、西语、葡语、法语、阿拉伯语、日语、韩语、德语；其余默认英语。
 */
export function detectLanguage(text: string): string {
  if (/[一-鿿]/u.test(text)) return "zh";
  if (/[а-яё]/iu.test(text)) return "ru";
  if (/[؀-ۿ]/u.test(text)) return "ar";
  if (/[ぁ-んァ-ン]/u.test(text)) return "ja";
  if (/[가-힯]/u.test(text)) return "ko";
  if (/\b(hola|gracias|pedido|precio|muestras|necesitamos|cuál|pueden|podrían|usted)\b/iu.test(text)) return "es";
  if (/\b(olá|obrigado|preço|pedido|amostras|vocês|favor)\b/iu.test(text)) return "pt";
  if (/\b(bonjour|merci|prix|commande|échantillon|veuillez|s'il vous plaît)\b/iu.test(text)) return "fr";
  if (/\b(der|die|das|und|mit|für|können|bitte|angebot)\b/iu.test(text)) return "de";
  return "en";
}

/** 判断文本是否值得翻译：空、纯数字、纯链接、纯表情不翻译。 */
export function isTranslatable(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^\d+([.,]\d+)?$/u.test(trimmed)) return false;
  if (/^(https?:\/\/|www\.)\S+$/iu.test(trimmed)) return false;
  if (/^[\p{Emoji}\p{Emoji_Presentation}\s]+$/u.test(trimmed)) return false;
  return /\p{L}/u.test(trimmed);
}

export interface TranslateOptions {
  /** 来源渠道：whatsapp / email / webchat / manual（手动输入）。 */
  channel: string;
  /** 关联客户 ID（可选，有则可同步跟进记录）。 */
  customerId?: string;
  /** 关联线索 ID（可选）。 */
  leadId?: string;
  /** 目标语言留空时自动跟随：对方语言→中文，中文→英文。 */
  targetLanguage?: string;
  /** 是否自动检测源语言（默认 true）。 */
  autoDetect?: boolean;
}

export interface TranslateResult {
  originalText: string;
  translatedText: string;
  sourceLanguage: string;
  targetLanguage: string;
  /** true = 本次走了 AI；false = 无需翻译（同语言）或未配置模型。 */
  translated: boolean;
  /** 未翻译时的原因：same_language / no_model / not_translatable。 */
  reason?: string;
}

/**
 * 翻译一段文本。
 *
 * 自动跟随规则（Kevin 插件核心行为）：
 * - 对方发外语 → 翻译成中文（业务员看得懂）。
 * - 业务员发中文 → 翻译成对方语言（由客户偏好语言决定，默认英文）。
 * - 源语言与目标语言相同 → 不调用 AI，直接返回原文。
 */
/**
 * 把长文本切成小块：优先在换行处断开，单行超长时硬切。
 * 切块时换行符留在块尾，译文用 "" 拼接即可还原原文换行。
 */
export function splitTextIntoChunks(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const lastBreak = text.lastIndexOf("\n", end - 1);
      if (lastBreak > start) end = lastBreak + 1; // 在换行后断开
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * 剥掉模型带进译文的提示前缀（2026-12-14 复查残留）。
 *
 * 提示词已写明「只输出译文」，但部分模型仍会回显系统提示、复述
 * 「Translate from en to zh:」，或加「译文：/ Translation: /
 * Here is the translation:」之类开场白，这些会原样显示在界面上、
 * 还会被同步进客户跟进记录。这里只剥开头确属提示/标签的部分，
 * 循环剥多层（如系统提示回显后又跟一个「译文：」），正文不动；
 * 剥完为空时返回空，不把提示本身当译文。
 */
const TRANSLATION_PREFIX_PATTERNS: RegExp[] = [
  // 系统提示整段或逐行回显
  /^You are a professional B2B trade translator[^\n]*\n?/iu,
  /^Output the translation only[^\n]*\n?/iu,
  /^Do not think step by step[^\n]*\n?/iu,
  /^Keep names, numbers, currencies[^\n]*\n?/iu,
  // 中文翻译提示回显（WhatsApp 客户消息翻译那条链路的提示词）
  /^你是专业外贸翻译[。．.]?\s*请把下面这段客户消息翻译成简体中文[^\n]*\n?/u,
  // 指令复述：Translate from en to zh: / Translate the following …:
  /^Translate from [A-Za-z-]{2,20} to [A-Za-z-]{2,20}\s*[:：]\s*/iu,
  /^Translate the following(?: text)?(?: into [A-Za-z ]+)?\s*[:：]\s*/iu,
  // 英文开场白
  /^(?:Sure[,!]?\s*)?(?:Here(?:'s| is) (?:the )?translation)\s*[:：]\s*/iu,
  /^The translation (?:is|of the (?:above|following)(?: text)? is)\s*[:：]?\s*/iu,
  /^(?:Translated text|Translation|Translated)\s*[:：]\s*/iu,
  // 中文标签
  /^(?:以下是|下面是)?(?:中文|英文|英语)?(?:译文|翻译结果|翻译)(?:如下\s*[:：]?|\s*[:：])\s*/u,
  /^(?:译文|翻译结果|Translation|Translated text)\s*\n/iu
];

export function cleanTranslatedText(raw: string): string {
  let text = String(raw || "").replace(/\r\n/g, "\n").trim();
  // 整段被代码块包住时先拆壳，再剥标签
  const fenced = text.match(/^```[A-Za-z-]*\n([\s\S]*?)\n?```$/u);
  if (fenced) text = fenced[1].trim();
  for (let round = 0; round < 8; round += 1) {
    const before = text;
    for (const pattern of TRANSLATION_PREFIX_PATTERNS) {
      text = text.replace(pattern, "").trimStart();
    }
    if (text === before) break;
  }
  // 只剥成对包裹的引号；单边引号可能是正文本身，不动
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

/** 单块上限：提示词约 420 字符，块 1000 字符时整条 prompt 约 1420 字符，远低于 4000 上限。 */
const TRANSLATE_CHUNK_CHARS = 1000;
/** 单块输出上限：1000 字符中文译文约 1000-1500 token，4000 足够且留有余量。 */
const TRANSLATE_MAX_OUTPUT_TOKENS = 4000;

export async function translateText(
  user: SessionUser,
  text: string,
  options: TranslateOptions
): Promise<TranslateResult> {
  const trimmed = text.trim();
  // P0-5 顺带修复：autoDetect: false 时源语言曾被写成 "auto"，拼出的提示词
  // "Translate from auto to zh" 是无效指令；检测是纯规则式、零成本，一律检测。
  const sourceLanguage = detectLanguage(trimmed);

  // 目标语言：显式指定 > 自动跟随（外语→中文，中文→英文）。
  const targetLanguage = options.targetLanguage
    ? normalizeLanguage(options.targetLanguage)
    : (sourceLanguage === "zh" ? "en" : "zh");

  const base: Omit<TranslateResult, "translatedText" | "translated"> = {
    originalText: trimmed,
    sourceLanguage,
    targetLanguage
  };

  if (!isTranslatable(trimmed)) {
    return { ...base, translatedText: trimmed, translated: false, reason: "not_translatable" };
  }
  if (normalizeLanguage(sourceLanguage) === normalizeLanguage(targetLanguage)) {
    return { ...base, translatedText: trimmed, translated: false, reason: "same_language" };
  }

  const config = getAiConfig(user);
  if (!config?.enabled || !config.apiKey) {
    return { ...base, translatedText: "", translated: false, reason: "no_model" };
  }

  // P0-5 FIX (2026-12-06)：长文本分块翻译，不再整段截断。
  // 之前整段 prompt 被 callAiModel 按 4000 字符切片，系统提示词占约 420 字符，
  // 用户文本尾部约 400 字符被直接切掉；且 Anthropic 分支 max_tokens 写死 800，
  // 4000 字符的译文输出还会被拦腰截断。改为每块 1000 字符逐块翻译、拼接，
  // 每块 prompt 约 1420 字符、输出上限 4000 token，两头都不截断。
  const chunks = splitTextIntoChunks(trimmed, TRANSLATE_CHUNK_CHARS);
  const translatedParts: string[] = [];
  for (const chunk of chunks) {
    const prompt = `${TRANSLATOR_SYSTEM_PROMPT}\n\nTranslate from ${sourceLanguage} to ${targetLanguage}:\n\n${chunk}`;
    const result = await callAiModel(config, prompt, 4000, undefined, undefined, TRANSLATE_MAX_OUTPUT_TOKENS);
    translatedParts.push(cleanTranslatedText(result));
  }
  return { ...base, translatedText: translatedParts.join(""), translated: true };
}

import { describe, expect, it } from "vitest";
import { assertAiProviderBaseUrlUsable, cleanTranslatedText, humanizeAiProviderError, isPlaceholderAiHostname, TRANSLATOR_SYSTEM_PROMPT } from "../src/server/services/translation";

/**
 * 翻译提示前缀（2026-12-14）：模型回显系统提示/指令或加
 * 「译文：/ Here is the translation:」开场白时剥掉，正文不动。
 * 与 backend/src/translation-plugin.ts cleanTranslatedText 同口径。
 */
describe("cleanTranslatedText", () => {
  it("剥中文标签与英文开场白", () => {
    expect(cleanTranslatedText("译文：您好，价格是 100 美元。")).toBe("您好，价格是 100 美元。");
    expect(cleanTranslatedText("Here is the translation: Hello")).toBe("Hello");
    expect(cleanTranslatedText("Translation: Hello")).toBe("Hello");
    expect(cleanTranslatedText("译文如下\n您好")).toBe("您好");
    expect(cleanTranslatedText("Translation\nHello")).toBe("Hello");
  });

  it("剥系统提示整段回显与指令复述", () => {
    expect(
      cleanTranslatedText(`${TRANSLATOR_SYSTEM_PROMPT}\n\nTranslate from en to zh:\n\n您好，交期 15 天。`)
    ).toBe("您好，交期 15 天。");
  });

  it("拆代码块与成对引号", () => {
    expect(cleanTranslatedText("```\nHello world\n```")).toBe("Hello world");
    expect(cleanTranslatedText("\"Hello world\"")).toBe("Hello world");
  });

  it("正文不误伤", () => {
    expect(cleanTranslatedText("翻译结果显示价格上涨")).toBe("翻译结果显示价格上涨");
    expect(cleanTranslatedText("价格：100 美元")).toBe("价格：100 美元");
    expect(cleanTranslatedText("'Hello")).toBe("'Hello");
  });
});

describe("占位示例地址校验（2026-12-16）", () => {
  it("识别 RFC 2606 保留域名，不误伤真实域名", () => {
    for (const host of ["example.invalid", "api.example.com", "example.org", "ai.example.test", "x.example", "foo.localhost"]) {
      expect(isPlaceholderAiHostname(host), host).toBe(true);
    }
    for (const host of ["api.openai.com", "kiroforge.cloud", "ai.translation-provider.cn"]) {
      expect(isPlaceholderAiHostname(host), host).toBe(false);
    }
  });

  it("保存占位地址直接拦下并说人话", () => {
    expect(() => assertAiProviderBaseUrlUsable("https://example.invalid/v1")).toThrow(/占位示例.*还没配置真实模型/);
    expect(() => assertAiProviderBaseUrlUsable("https://api.example.com/v1")).toThrow(/占位示例/);
    expect(() => assertAiProviderBaseUrlUsable("not a url")).toThrow(/格式不对/);
    expect(() => assertAiProviderBaseUrlUsable("https://kiroforge.cloud/v1")).not.toThrow();
  });

  it("原始 DNS 报错翻成人话，不上界面", () => {
    const human = humanizeAiProviderError(new Error("getaddrinfo ENOTFOUND example.invalid"));
    expect(human).not.toMatch(/getaddrinfo|ENOTFOUND/);
    expect(human).toMatch(/解析不到/);
  });
});

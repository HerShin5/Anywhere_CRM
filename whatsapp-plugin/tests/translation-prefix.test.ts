import { describe, expect, it } from "vitest";
import { cleanTranslatedText, TRANSLATOR_SYSTEM_PROMPT } from "../src/server/services/translation";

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

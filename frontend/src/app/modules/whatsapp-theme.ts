/**
 * WhatsApp 插件 iframe 主题同步（宿主侧）。
 * 原在旧版 frontend/src/modules/customers.ts，旧版退役时搬到新版，
 * 常量名与插件侧 whatsapp-plugin/src/web/theme.ts 的 HOST_THEME_MESSAGE 必须一致，
 * 改名会断插件换肤。CSS 自定义属性不穿 iframe 边界，所以把宿主算好的
 * 最终取值显式送进去：首次装载走 URL 参数，装载后换肤走 postMessage。
 */
export const WHATSAPP_THEME_MESSAGE = "anywhere:theme";

export function readHostThemeTokens(): Record<string, string> {
  const computed = getComputedStyle(document.documentElement);
  const pick = (name: string) => computed.getPropertyValue(name).trim();
  return {
    brand: pick("--brand"),
    brandStrong: pick("--brand-strong"),
    brandTint: pick("--brand-tint"),
    brandRing: pick("--brand-ring"),
    // 日出日落/深浅色同步：插件跟宿主同一明暗与表面色，不再 iframe 里还是浅色。
    scheme: document.documentElement.dataset.colorScheme ?? "light",
    canvas: pick("--sun-bg-bottom") || pick("--bg"),
    surface: pick("--surface"),
    surfaceSubtle: pick("--surface-2"),
    ink: pick("--ink"),
    muted: pick("--muted"),
    faint: pick("--faint"),
    border: pick("--line"),
    borderStrong: pick("--line-strong")
  };
}

export function appendHostThemeParams(params: URLSearchParams): void {
  for (const [key, value] of Object.entries(readHostThemeTokens())) {
    if (value) params.set(key, value);
  }
}

export function syncWhatsAppFrameTheme(frame: HTMLIFrameElement | null): void {
  if (!frame?.contentWindow) return;
  frame.contentWindow.postMessage(
    { type: WHATSAPP_THEME_MESSAGE, tokens: readHostThemeTokens() },
    window.location.origin
  );
}

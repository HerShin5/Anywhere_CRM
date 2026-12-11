import { useEffect, useMemo, useRef } from "react";
import { appendHostThemeParams, syncWhatsAppFrameTheme } from "../modules/whatsapp-theme";

export function WhatsAppPlugin() {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // 首次装载把宿主主题令牌带在 URL 上，装载后换肤再 postMessage 同步，
  // 否则外层换了主题、iframe 里还是插件默认色（见 modules/whatsapp-theme.ts）。
  const src = useMemo(() => {
    const params = new URLSearchParams();
    appendHostThemeParams(params);
    const query = params.toString();
    return query ? `/whatsapp-plugin/?${query}` : "/whatsapp-plugin/";
  }, []);

  useEffect(() => {
    const observer = new MutationObserver(() => syncWhatsAppFrameTheme(frameRef.current));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class", "data-palette", "data-color-scheme", "data-color-mode"]
    });
    return () => observer.disconnect();
  }, []);

  return <div className="page page-plugin-embed">
    <iframe
      ref={frameRef}
      title="WhatsApp 插件"
      src={src}
      className="plugin-embed-frame"
      onLoad={() => syncWhatsAppFrameTheme(frameRef.current)}
    />
  </div>;
}

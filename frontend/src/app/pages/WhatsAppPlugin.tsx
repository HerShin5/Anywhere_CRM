import { useEffect, useMemo, useRef, useState } from "react";
import { appendHostThemeParams, syncWhatsAppFrameTheme } from "../modules/whatsapp-theme";
import { Button, EmptyState, Spinner } from "../components/ui";

export function WhatsAppPlugin() {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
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

  // 整页空白补状态（2026-12-12）：加载中给转圈+说明，8 秒没加载出来
  // 明确提示可能未配置/服务未启动并给重试，不再白屏让人猜。
  useEffect(() => {
    setLoaded(false);
    setTimedOut(false);
    const timer = window.setTimeout(() => setTimedOut(true), 8000);
    // iframe 加载了但内容是空白（插件未配置/未启动时常见）也要提示：
    // 同源可读时检查正文，8 秒内有真实内容才算加载成功。
    const checker = window.setInterval(() => {
      try {
        const doc = frameRef.current?.contentDocument;
        const text = doc?.body?.innerText?.trim() ?? "";
        const els = doc?.body?.querySelectorAll("button, input, a, [role=button]").length ?? 0;
        if (text.length > 0 || els > 0) {
          setLoaded(true);
          window.clearInterval(checker);
          window.clearTimeout(timer);
        }
      } catch {
        // 跨域读不到就按已加载处理，不误报。
        setLoaded(true);
        window.clearInterval(checker);
        window.clearTimeout(timer);
      }
    }, 1000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(checker);
    };
  }, [reloadKey]);

  return (
    <div className="page page-plugin-embed" style={{ position: "relative" }}>
      {!loaded && (
        <div
          style={{
            position: "absolute", inset: 0, zIndex: 2, background: "var(--surface)", display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: 12, padding: 24, textAlign: "center",
          }}
          role="status"
        >
          {timedOut ? (
            <>
              <EmptyState
                title="WhatsApp 还没加载出来"
                hint="可能是 WhatsApp 插件服务未启动或未配置（未扫码绑定/未开通）。先点重试；还不行请联系管理员检查插件服务，绑定账号后再回来。"
              />
              <Button variant="subtle" onClick={() => setReloadKey((k) => k + 1)}>重试加载</Button>
            </>
          ) : (
            <>
              <div className="skeleton-wrap" aria-hidden="true">
                <div className="skeleton skeleton-row" style={{ width: "38%" }} />
                <div className="skeleton skeleton-row" style={{ width: "72%" }} />
                <div className="skeleton skeleton-row" style={{ width: "56%" }} />
                <div className="skeleton skeleton-row" style={{ width: "64%" }} />
              </div>
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>正在加载 WhatsApp…</p>
            </>
          )}
        </div>
      )}
      <iframe
        key={reloadKey}
        ref={frameRef}
        title="WhatsApp 插件"
        src={src}
        className="plugin-embed-frame"
        style={loaded || timedOut ? undefined : { visibility: "hidden" }}
        onLoad={() => syncWhatsAppFrameTheme(frameRef.current)}
      />
    </div>
  );
}

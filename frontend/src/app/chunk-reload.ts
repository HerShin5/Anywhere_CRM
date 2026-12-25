/**
 * 部署后旧页面自愈：开着的旧标签页还记着上一版的 chunk 文件名，
 * 新版部署删掉旧 chunk 后，点没打开过的页面就会
 * "Failed to fetch dynamically imported module"，点重试也没用
 * （React lazy 把失败的 promise 缓存住了）。
 * 解法：认出这类错误就整页刷新一次，拿到新版 index 和新 chunk 名。
 * 防循环：sessionStorage 记上次自愈刷新时间，60 秒内不重复刷；
 * 真是网络断了时刷新也救不回来，就停在错误页给手动刷新按钮。
 */

const MARKER_KEY = "anywhere-chunk-reload-at";
const COOLDOWN_MS = 20_000;

export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /ChunkLoadError/i.test(message) ||
    /Loading chunk [\w-]+ failed/i.test(message)
  );
}

/** 距上次自愈刷新是否还在冷却期（冷却期内不再自动刷，防死循环）。 */
export function chunkReloadOnCooldown(now = Date.now()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(MARKER_KEY) || 0);
    return last > 0 && now - last < COOLDOWN_MS;
  } catch {
    return false;
  }
}

/**
 * chunk 加载失败时整页刷新一次自愈。返回 true 表示已触发刷新。
 * 非 chunk 错误、或冷却期内，返回 false 交给错误边界正常展示。
 */
export function reloadOnceForChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error) || chunkReloadOnCooldown()) return false;
  try {
    window.sessionStorage.setItem(MARKER_KEY, String(Date.now()));
  } catch {
    /* sessionStorage 不可用也照样刷新，冷却只是防循环的保险 */
  }
  window.location.reload();
  return true;
}

/**
 * Vite 预加载失败事件（动态 import 的依赖 chunk 404 时先于
 * ErrorBoundary 触发）：同样整页刷新自愈，别让用户看到报错页。
 */
/** 从 index.html 文本里取入口包文件名（assets/index-<hash>.js）。 */
export function entryBundleName(html: string): string {
  return html.match(/assets\/(index-[\w-]+\.js)/)?.[1] ?? "";
}

/** 当前页面实际加载的入口包文件名。 */
function loadedEntryBundleName(): string {
  const script = document.querySelector<HTMLScriptElement>(
    'script[src*="/assets/index-"]',
  );
  return script?.src.match(/assets\/(index-[\w-]+\.js)/)?.[1] ?? "";
}

/**
 * 入口包版本自检：index.html 已是 no-store，但旧标签页/bfcache 里
 * 的旧文档可能压根不重新请求服务器（2026-12-16 实测：部署后硬刷新
 * 仍显示旧版坐标标签，服务器日志里只有 API 请求、没有文档请求）。
 * 启动时主动拉一次 index.html 对入口包名，对不上就整页刷新一次；
 * 只在启动时查，不打断正在填的表单。冷却防循环同上。
 */
export async function reloadIfStaleEntryBundle(): Promise<boolean> {
  const loaded = loadedEntryBundleName();
  if (!loaded || chunkReloadOnCooldown()) return false;
  try {
    // 带时间戳绕中间缓存：no-store 有些代理不认，旧 index 会让自检误判同版。
    const response = await fetch(`/index.html?v=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return false;
    const served = entryBundleName(await response.text());
    if (!served || served === loaded) return false;
  } catch {
    return false;
  }
  try {
    window.sessionStorage.setItem(MARKER_KEY, String(Date.now()));
  } catch {
    /* 同上 */
  }
  window.location.reload();
  return true;
}

export function installChunkReloadGuard(): void {
  void reloadIfStaleEntryBundle();
  // bfcache 恢复的旧文档不会重跑启动逻辑，pageshow 时再查一次。
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void reloadIfStaleEntryBundle();
  });
  // 开着的标签页跨部署不会重跑启动自检（2026-12-25 财务复验实测：部署后
  // 网关日志只有 API、没有文档/JS 请求，整轮复验跑的是旧包，三处已修仍报
  // 未修复；硬刷新若被 bfcache/中间缓存吞掉同样如此）。15 秒一查 + 回到
  // 前台 + 每次切页（hashchange，SPA 导航的安全点）再对一次入口包；
  // 有弹窗开着（可能正在填表单）先不刷，等下一轮弹窗关了再刷。
  const checkStale = () => {
    if (document.visibilityState !== "visible") return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    void reloadIfStaleEntryBundle();
  };
  window.setInterval(checkStale, 15_000);
  document.addEventListener("visibilitychange", checkStale);
  window.addEventListener("focus", checkStale);
  window.addEventListener("hashchange", checkStale);
  window.addEventListener("vite:preloadError", (event) => {
    if (chunkReloadOnCooldown()) return;
    event.preventDefault();
    try {
      window.sessionStorage.setItem(MARKER_KEY, String(Date.now()));
    } catch {
      /* 同上 */
    }
    window.location.reload();
  });
}

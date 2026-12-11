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
const COOLDOWN_MS = 60_000;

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
export function installChunkReloadGuard(): void {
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

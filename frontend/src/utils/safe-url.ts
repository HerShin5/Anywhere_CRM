/**
 * URL 协议白名单工具。
 *
 * 用户/外部数据里的链接直接进 href/src 时，`javascript:`、`data:` 等协议
 * 能在点击（或图片加载）时执行脚本/伪造内容；escapeHtml 只转义引号，
 * 挡不住协议本身。这里统一用 URL 解析后只放行 http/https。
 */

/**
 * 只放行 http/https 的绝对链接；其它协议（javascript:/data:/vbscript: 等）
 * 与无法解析的值一律返回 fallback（默认 "#"，即点了不动）。
 * 返回 URL 解析后的 href，顺带规范化掉混入的 tab/换行等控制字符。
 */
export function safeUrl(value: unknown, fallback = "#"): string {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return fallback;
    return url.href;
  } catch {
    return fallback;
  }
}

/**
 * 图片 src 专用：只放行同源地址（含相对路径）与 https 外链。
 * 相对路径按当前源解析后再校验，避免 `//evil.example/x` 这类
 * 协议相对地址在 http 页面上降级成 http 外链；https 协议相对地址
 * 解析后是 https，仍放行。无效/其它协议返回 ""（调用方不渲染图片）。
 */
export function safeImageUrl(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin === window.location.origin || url.protocol === "https:") return url.href;
    return "";
  } catch {
    return "";
  }
}

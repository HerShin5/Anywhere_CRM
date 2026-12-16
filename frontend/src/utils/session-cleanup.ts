/**
 * 登出 / 401 时统一清理本机敏感缓存。
 *
 * 现有键名清单（grep localStorage 全量核对，2026-12-11）：
 * - gj_user / gj-user / gj_token：登录用户与旧 token
 * - gj_dashboard_cache：仪表盘缓存（含客户/待办摘要）
 * - gj_mc_compose_draft、gj_mc_reply_draft:<id>：邮件草稿
 * - gj_mc_recent_tools：邮件工具最近使用
 * - gj.autoflow.v2：自动流程状态与产物
 * - gj_cli_acquire_jobs_v1：CLI 获客在途任务
 * - gj_agent_conversation_<userId>：Agent 会话 id
 * - gj_workspace_view（sessionStorage 按账号记页签，键带 :<userId> 后缀）
 * - anywhere:memo-draft:<userId>:<memoId>：备忘草稿
 *
 * 因此按前缀清 gj_ / gj- / gj. 与 anywhere:memo-draft:，新加的 gj_* 键
 * 自动覆盖。仅保留纯偏好键 gj-theme（主题，不含账号数据），
 * anywhere-*（布局/模块配置/侧边栏）同理不在清理范围。
 */

const PRESERVED_KEYS = new Set(["gj-theme"]);

function isSensitiveKey(key: string): boolean {
  if (PRESERVED_KEYS.has(key)) return false;
  return (
    key.startsWith("gj_") ||
    key.startsWith("gj-") ||
    key.startsWith("gj.") ||
    key.startsWith("anywhere:memo-draft:")
  );
}

/** 清掉 localStorage 里的账号相关缓存/草稿，并清 sessionStorage 的页签记忆。 */
export function clearSensitiveLocalStorage(): void {
  try {
    Object.keys(localStorage)
      .filter(isSensitiveKey)
      .forEach((key) => localStorage.removeItem(key));
  } catch {
    // localStorage 不可用（隐私模式等）时静默忽略，不阻断登出流程
  }
  try {
    Object.keys(sessionStorage)
      .filter(isSensitiveKey)
      .forEach((key) => sessionStorage.removeItem(key));
  } catch {
    // 同上
  }
}

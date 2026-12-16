/**
 * 可执行文件路径严格白名单（2026-12-16 深挖）。
 *
 * scrapling 的 pythonPath / agent-reach 的 binaryPath 此前可经网页/API
 * 任意改写，随后 execFile 执行 —— 配置面即 RCE 面（插件长令牌/REST 写
 * 密钥曾可达）。现在两层都收口：
 * - 路由层 zod 校验只接受白名单形态，非法值 400；
 * - 配置读取/执行层再校验，存量 DB 里已被改坏的值回落默认值、不执行。
 * 需要非常规解释器路径时改服务器环境/部署，不走网页配置。
 */
const PYTHON_PATH_RE = /^(?:python3(?:\.\d{1,2})?|\/usr\/bin\/python3(?:\.\d{1,2})?|\/usr\/local\/bin\/python3(?:\.\d{1,2})?)$/u;
const AGENT_REACH_PATH_RE = /^(?:agent-reach|\/usr\/bin\/agent-reach|\/usr\/local\/bin\/agent-reach)$/u;

export function isAllowedPythonPath(value: unknown): value is string {
  return typeof value === "string" && PYTHON_PATH_RE.test(value.trim());
}

export function isAllowedAgentReachPath(value: unknown): value is string {
  return typeof value === "string" && AGENT_REACH_PATH_RE.test(value.trim());
}

/** 白名单外一律回落默认解释器，绝不执行存量配置里的任意路径。 */
export function safePythonPath(value: unknown): string {
  return isAllowedPythonPath(value) ? value.trim() : "python3";
}

export function safeAgentReachPath(value: unknown): string {
  return isAllowedAgentReachPath(value) ? value.trim() : "agent-reach";
}

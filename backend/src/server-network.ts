const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);
const CONTAINER_HOSTS = new Set(["0.0.0.0", "::"]);

export function resolveBackendHost(env: NodeJS.ProcessEnv = process.env) {
  const host = (env.BACKEND_HOST || "127.0.0.1").trim();
  if (!host) throw new Error("BACKEND_HOST 不能为空");
  const containerBindAllowed = env.CONTAINER_NETWORK_BIND === "true"
    && CONTAINER_HOSTS.has(host);
  if (env.NODE_ENV === "production" && !LOOPBACK_HOSTS.has(host) && !containerBindAllowed) {
    throw new Error("生产环境后端只能监听回环地址；容器内监听需显式设置 CONTAINER_NETWORK_BIND=true");
  }
  return host;
}

/**
 * Express trust-proxy setting for rate-limit/audit client IPs.
 *
 * Production topology is outer TLS nginx -> gateway nginx -> backend, so
 * TRUST_PROXY_HOPS=2 is required there: with only 1 hop Express resolves
 * req.ip to the outer proxy's loopback hop for every client, collapsing all
 * per-IP rate limits into one global bucket (one attacker can exhaust the
 * login/API allowance for everyone). Unset keeps the safe loopback default;
 * values are bounded so a typo cannot trust an unbounded X-Forwarded-For
 * chain (which would let clients spoof their rate-limit identity).
 */
export function resolveTrustProxy(env: NodeJS.ProcessEnv = process.env): number | "loopback" {
  const raw = (env.TRUST_PROXY_HOPS || "").trim();
  if (!raw) return "loopback";
  if (!/^[0-5]$/u.test(raw)) {
    throw new Error("TRUST_PROXY_HOPS 必须是 0-5 的整数");
  }
  return Number(raw);
}

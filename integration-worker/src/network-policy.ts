import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface EndpointPolicy {
  allowedHosts: readonly string[];
  allowedPorts: readonly number[];
  allowInsecureLoopback?: boolean;
  maxRedirects?: number;
}

function blockedIpv4(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((item) => !Number.isInteger(item))) return true;
  const [a, b, c] = octets;
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    // P3-8 FIX (2026-12-06): 192.0.0.0/24 (IANA 特殊用途，含 192.0.0.170/171 NAT64 well-known prefix
    // 与 192.0.0.8/9/10) 与 198.18.0.0/15 (CGNAT 基准测试网段) 此前遗漏，
    // 攻击者可让集成端点解析到这些保留地址，绕过内网拦截。
    // 注意 192.0.0.0/24 必须精确到第三个 octet 为 0：192.0.1.x 不属于该段。
    || (a === 192 && b === 0 && c === 0)
    || (a === 198 && b >= 18 && b <= 19)
    || (a === 100 && b >= 64 && b <= 127)
    || a >= 224;
}

function ipv6Bytes(address: string): number[] | null {
  let normalized = address.toLowerCase().split("%")[0];
  // IPv4 尾巴先转成两个 hextet，统一按字节判定，堵 ::ffff:7f00:1 这类十六进制写法绕过。
  const v4 = normalized.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const parts = v4[1].split(".").map(Number);
    if (parts.some((part) => part > 255)) return null;
    normalized = `${normalized.slice(0, -v4[1].length)}${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => part === "" ? [] : part.split(":").map((h) => Number.parseInt(h, 16));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const groups = halves.length === 2
    ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill(0), ...tail]
    : head;
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups.flatMap((g) => [g >> 8, g & 0xff]);
}

function blockedIpv6(address: string) {
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;
  const embeddedV4 = (offset: number) => blockedIpv4(bytes.slice(offset, offset + 4).join("."));
  // IPv4-mapped / NAT64 well-known / 6to4：内嵌 IPv4 是私网就拦。
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return embeddedV4(12);
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    // 64:ff9b::/96 公共 NAT64 与 64:ff9b:1::/48 本地 NAT64 都不许直连。
    return true;
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return embeddedV4(2); // 6to4
  // 只放行全球单播 2000::/3，其余（loopback/ULA/link-local/组播/未指定/丢弃段）全拦；
  // 段内再排除文档、Teredo、基准、ORCHID 等特殊用途。
  if ((bytes[0] & 0xe0) !== 0x20) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 文档段
    if (bytes[2] === 0x00 && bytes[3] === 0x00) return true; // Teredo
    if (bytes[2] === 0x00 && bytes[3] === 0x02) return true; // 基准
    if ((bytes[2] & 0xf0) === 0x10) return true; // ORCHID
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && (bytes[3] & 0xfe) === 0x00) return true;
  return false;
}

function isLoopbackHost(hostname: string) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export async function validateMcpEndpoint(rawUrl: string | URL, policy: EndpointPolicy) {
  const url = rawUrl instanceof URL ? new URL(rawUrl) : new URL(rawUrl);
  if (url.username || url.password || url.hash) throw new Error("INTEGRATION_ENDPOINT_BLOCKED: endpoint 不能包含账号、密码或 fragment");
  const insecureLoopback = url.protocol === "http:"
    && Boolean(policy.allowInsecureLoopback)
    && isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !insecureLoopback) {
    throw new Error("INTEGRATION_ENDPOINT_BLOCKED: MCP endpoint 必须使用 HTTPS");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (!policy.allowedHosts.map((item) => item.toLowerCase()).includes(hostname)) {
    throw new Error("INTEGRATION_ENDPOINT_BLOCKED: endpoint 主机不在连接器白名单");
  }
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (!policy.allowedPorts.includes(port)) {
    throw new Error("INTEGRATION_ENDPOINT_BLOCKED: endpoint 端口未获批准");
  }
  if (insecureLoopback) return url;

  const addresses = isIP(hostname)
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length) throw new Error("INTEGRATION_ENDPOINT_BLOCKED: endpoint DNS 无可用地址");
  for (const entry of addresses) {
    const family = isIP(entry.address);
    if ((family === 4 && blockedIpv4(entry.address)) || (family === 6 && blockedIpv6(entry.address))) {
      throw new Error("INTEGRATION_ENDPOINT_BLOCKED: endpoint 解析到私网或保留地址");
    }
  }
  return url;
}

export function createValidatedFetch(policy: EndpointPolicy): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    let request = new Request(input, init);
    const maxRedirects = Math.max(0, Math.min(5, policy.maxRedirects ?? 2));
    for (let attempt = 0; attempt <= maxRedirects; attempt += 1) {
      await validateMcpEndpoint(request.url, policy);
      const response = await fetch(request, { redirect: "manual" });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location || attempt === maxRedirects) throw new Error("INTEGRATION_ENDPOINT_BLOCKED: MCP 重定向不完整或次数超限");
      const nextUrl = new URL(location, request.url);
      await validateMcpEndpoint(nextUrl, policy);
      const preserveBody = response.status === 307 || response.status === 308;
      const headers = new Headers(request.headers);
      if (new URL(request.url).origin !== nextUrl.origin) {
        headers.delete("authorization");
        headers.delete("cookie");
      }
      request = new Request(nextUrl, {
        method: preserveBody ? request.method : "GET",
        headers,
        body: preserveBody ? await request.clone().arrayBuffer() : undefined,
        signal: request.signal
      });
    }
    throw new Error("INTEGRATION_ENDPOINT_BLOCKED: MCP 重定向次数超限");
  };
}

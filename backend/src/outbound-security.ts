import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_REDIRECTS = 3;

function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    // P3-8 FIX (2026-12-06): 与 integration-worker/network-policy.ts 同样的遗漏——
    // 192.0.0.0/24 (IANA 特殊用途) 与 198.18.0.0/15 (CGNAT 基准测试网段) 此前未拦截。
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

function isPrivateIpv6(address: string) {
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;
  const embeddedV4 = (offset: number) => isPrivateIpv4(bytes.slice(offset, offset + 4).join("."));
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

function isPrivateAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

/**
 * 校验一个裸主机名（SMTP/IMAP 等非 HTTP 出站目标）解析后全部为公网地址。
 * 与 assertPublicHttpUrl 同口径：localhost/.local/私网/保留段一律拒绝。
 * 注意 DNS rebinding 的 TOCTOU 残余风险：校验与实际连接之间解析结果可能变化，
 * 调用方还应配合端口白名单等约束（见 routes/mail.ts 测试连接）。
 */
/** RFC 2606 保留的占位示例域名，永远解析不到真实服务。 */
export function isPlaceholderHostname(hostname: string): boolean {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  return host === "example.com" || host.endsWith(".example.com")
    || host === "example.org" || host.endsWith(".example.org")
    || host === "example.net" || host.endsWith(".example.net")
    || host === "example" || host.endsWith(".example")
    || host.endsWith(".test") || host.endsWith(".invalid") || host.endsWith(".localhost");
}

export async function assertPublicHost(rawHost: string) {
  const hostname = String(rawHost || "").trim().toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  if (isPlaceholderHostname(hostname)) {
    throw new Error(`这是占位示例地址（${hostname}），不是真实服务地址，请填真实地址后再保存`);
  }
  if (!hostname || /[\s\/?#@\\]/.test(hostname)
    || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("不允许访问本机或内网地址");
  }
  const addresses = isIP(hostname)
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true, verbatim: true }).catch(() => {
        throw new Error("主机名解析失败，请检查填写是否正确");
      });
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw new Error("不允许访问本机或内网地址");
  }
  return hostname;
}

export async function assertPublicHttpUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL 格式不正确");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("只允许不含账号密码的 HTTP/HTTPS 公网地址");
  }
  await assertPublicHost(url.hostname);
  return url;
}

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";

export interface PinnedResponse {
  status: number;
  ok: boolean;
  headers: { entries(): IterableIterator<[string, string]>; get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/**
 * DNS rebinding 防护版 fetch：解析只做一次，校验全部解析结果为公网地址，
 * 然后把连接钉在校验过的 IP 上（自定义 lookup 返回同一批地址），
 * TLS SNI/证书校验仍用原主机名。校验与连接之间不再有第二次解析，
 * 攻击者无法用 TTL=0 把第二次解析切到内网。
 * 不跟随重定向（3xx 原样返回，调用方按失败处理）。
 */
export async function fetchPublicPinned(
  rawUrl: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}
): Promise<PinnedResponse> {
  const url = await assertPublicHttpUrl(rawUrl);
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const pinnedLookup: LookupFunction = (host, options, callback) => {
    const done = (err: NodeJS.ErrnoException | null, addresses?: Array<{ address: string; family: number }>) => {
      if (err || !addresses?.length) {
        callback(err || new Error("主机名解析失败"), "", 0);
        return;
      }
      if (addresses.some((item) => isPrivateAddress(item.address))) {
        callback(new Error("不允许访问本机或内网地址"), "", 0);
        return;
      }
      if (options.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    };
    if (isIP(host)) {
      done(null, [{ address: host, family: isIP(host) }]);
      return;
    }
    lookup(host, { all: true, verbatim: true })
      .then((addresses) => done(null, addresses.map((a) => ({ address: a.address, family: a.family }))))
      .catch((err) => done(err as NodeJS.ErrnoException));
  };
  const isHttps = url.protocol === "https:";
  const doRequest = isHttps ? httpsRequest : httpRequest;
  return new Promise<PinnedResponse>((resolve, reject) => {
    const req = doRequest(
      {
        protocol: url.protocol,
        hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: init.method || "GET",
        headers: init.headers || {},
        lookup: pinnedLookup,
        servername: isHttps && !isIP(hostname) ? hostname : undefined,
        timeout: init.timeoutMs ?? 30_000
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 5_000_000) chunks.push(chunk);
        });
        res.on("end", () => {
          const bodyText = Buffer.concat(chunks).toString("utf8");
          const headerMap = new Map<string, string>();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value !== undefined) headerMap.set(name.toLowerCase(), Array.isArray(value) ? value.join(", ") : value);
          }
          resolve({
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            headers: {
              entries: () => headerMap.entries(),
              get: (name: string) => headerMap.get(name.toLowerCase()) ?? null
            },
            text: async () => bodyText,
            json: async () => JSON.parse(bodyText || "{}")
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("出站请求超时")));
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

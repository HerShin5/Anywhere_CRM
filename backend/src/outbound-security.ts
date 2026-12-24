import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateNetworkAddress } from "./provider-network-security.js";

const MAX_REDIRECTS = 3;

// 私网判定与 provider-network-security 共用唯一口径（见该文件头注）。
const isPrivateAddress = isPrivateNetworkAddress;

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

export async function assertPublicHost(rawHost: string, options: { allowPlaceholder?: boolean } = {}) {
  const hostname = String(rawHost || "").trim().toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  // allowPlaceholder 只给公开网页抓取用：example.com 等保留域名有真实公网页面，
  // 抓它验证爬虫通不通是正当用途（仍走下面的公网解析校验，私网照样拒绝）。
  // SMTP/模型等服务地址配置不传此项，占位地址照样拦截，防把假地址存进配置。
  if (!options.allowPlaceholder && isPlaceholderHostname(hostname)) {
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

export async function assertPublicHttpUrl(rawUrl: string, options: { allowPlaceholder?: boolean } = {}) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL 格式不正确");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("只允许不含账号密码的 HTTP/HTTPS 公网地址");
  }
  await assertPublicHost(url.hostname, options);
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

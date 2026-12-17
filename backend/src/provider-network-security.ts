import { isIP } from "node:net";

/**
 * SSRF 私网判定唯一口径（2026-12-17 深挖批统一）：此前 outbound-security 是
 * 字节级严格版，本文件与 prospect-verification 是字符串前缀弱版——展开写法
 * （0:0:0:0:0:ffff:7f00:1、0:0:0:0:0:0:0:1）、NAT64（64:ff9b::a9fe:a9fe
 * 内嵌 169.254.169.254）、6to4（2002:7f00:1:: 内嵌 127.0.0.1）、组播
 * ff02::1、文档段 2001:db8::1 都能绕过弱版。现三处共用这里的字节级判定。
 */

export function normalizeNetworkHostname(hostname: string) {
  return hostname.toLocaleLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
}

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
    // NEW-P2-B FIX (2026-12-06): 补与 outbound-security.ts 一致的两个保留段——
    // 192.0.0.0/24（精确到第三 octet 为 0）与 198.18.0.0/15；::ffff: 映射
    // 形式由下方 isPrivateIpv6 委托本函数判定，同步覆盖。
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

export function isPrivateNetworkAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

export function isForbiddenNetworkHostname(hostname: string) {
  const normalized = normalizeNetworkHostname(hostname);
  if (!normalized) return true;
  if (isIP(normalized)) return isPrivateNetworkAddress(normalized);
  return normalized === "localhost"
    || normalized.endsWith(".localhost")
    || normalized.endsWith(".local")
    || normalized.endsWith(".internal")
    || normalized.endsWith(".home.arpa");
}

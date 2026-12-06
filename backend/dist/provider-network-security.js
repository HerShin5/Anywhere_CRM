import { isIP } from "node:net";
export function normalizeNetworkHostname(hostname) {
    return hostname.toLocaleLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
}
function isPrivateIpv4(address) {
    const parts = address.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
        return true;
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
function isPrivateIpv6(address) {
    const normalized = address.toLowerCase().split("%")[0];
    if (normalized.startsWith("::ffff:")) {
        const mapped = normalized.slice("::ffff:".length);
        if (mapped.includes("."))
            return isPrivateIpv4(mapped);
        const parts = mapped.split(":");
        if (parts.length === 2 && parts.every((part) => /^[0-9a-f]{1,4}$/.test(part))) {
            const high = Number.parseInt(parts[0], 16);
            const low = Number.parseInt(parts[1], 16);
            return isPrivateIpv4([
                high >> 8,
                high & 0xff,
                low >> 8,
                low & 0xff
            ].join("."));
        }
        return true;
    }
    return normalized === "::"
        || normalized === "::1"
        || normalized.startsWith("fc")
        || normalized.startsWith("fd")
        || normalized.startsWith("fe8")
        || normalized.startsWith("fe9")
        || normalized.startsWith("fea")
        || normalized.startsWith("feb");
}
export function isPrivateNetworkAddress(address) {
    const family = isIP(address);
    if (family === 4)
        return isPrivateIpv4(address);
    if (family === 6)
        return isPrivateIpv6(address);
    return true;
}
export function isForbiddenNetworkHostname(hostname) {
    const normalized = normalizeNetworkHostname(hostname);
    if (!normalized)
        return true;
    if (isIP(normalized))
        return isPrivateNetworkAddress(normalized);
    return normalized === "localhost"
        || normalized.endsWith(".localhost")
        || normalized.endsWith(".local")
        || normalized.endsWith(".internal")
        || normalized.endsWith(".home.arpa");
}

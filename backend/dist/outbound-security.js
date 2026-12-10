import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
const MAX_REDIRECTS = 3;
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
        // P3-8 FIX (2026-12-06): 与 integration-worker/network-policy.ts 同样的遗漏——
        // 192.0.0.0/24 (IANA 特殊用途) 与 198.18.0.0/15 (CGNAT 基准测试网段) 此前未拦截。
        // 注意 192.0.0.0/24 必须精确到第三个 octet 为 0：192.0.1.x 不属于该段。
        || (a === 192 && b === 0 && c === 0)
        || (a === 198 && b >= 18 && b <= 19)
        || (a === 100 && b >= 64 && b <= 127)
        || a >= 224;
}
function isPrivateIpv6(address) {
    const normalized = address.toLowerCase().split("%")[0];
    return normalized === "::"
        || normalized === "::1"
        || normalized.startsWith("fc")
        || normalized.startsWith("fd")
        || normalized.startsWith("fe8")
        || normalized.startsWith("fe9")
        || normalized.startsWith("fea")
        || normalized.startsWith("feb")
        || normalized.startsWith("::ffff:127.")
        || normalized.startsWith("::ffff:10.")
        || normalized.startsWith("::ffff:192.168.")
        // P3-8 FIX (2026-12-06): 上面新增的两个保留段对应的 IPv4 映射形式也要拦截。
        || normalized.startsWith("::ffff:192.0.0.")
        || /^::ffff:198\.(18|19)\./.test(normalized)
        || /^::ffff:172\.(1[6-9]|2\d|3[01])\./.test(normalized);
}
function isPrivateAddress(address) {
    const family = isIP(address);
    if (family === 4)
        return isPrivateIpv4(address);
    if (family === 6)
        return isPrivateIpv6(address);
    return true;
}
/**
 * 校验一个裸主机名（SMTP/IMAP 等非 HTTP 出站目标）解析后全部为公网地址。
 * 与 assertPublicHttpUrl 同口径：localhost/.local/私网/保留段一律拒绝。
 * 注意 DNS rebinding 的 TOCTOU 残余风险：校验与实际连接之间解析结果可能变化，
 * 调用方还应配合端口白名单等约束（见 routes/mail.ts 测试连接）。
 */
export async function assertPublicHost(rawHost) {
    const hostname = String(rawHost || "").trim().toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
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
export async function assertPublicHttpUrl(rawUrl) {
    let url;
    try {
        url = new URL(rawUrl);
    }
    catch {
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
/**
 * DNS rebinding 防护版 fetch：解析只做一次，校验全部解析结果为公网地址，
 * 然后把连接钉在校验过的 IP 上（自定义 lookup 返回同一批地址），
 * TLS SNI/证书校验仍用原主机名。校验与连接之间不再有第二次解析，
 * 攻击者无法用 TTL=0 把第二次解析切到内网。
 * 不跟随重定向（3xx 原样返回，调用方按失败处理）。
 */
export async function fetchPublicPinned(rawUrl, init = {}) {
    const url = await assertPublicHttpUrl(rawUrl);
    const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
    const pinnedLookup = (host, options, callback) => {
        const done = (err, addresses) => {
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
            }
            else {
                callback(null, addresses[0].address, addresses[0].family);
            }
        };
        if (isIP(host)) {
            done(null, [{ address: host, family: isIP(host) }]);
            return;
        }
        lookup(host, { all: true, verbatim: true })
            .then((addresses) => done(null, addresses.map((a) => ({ address: a.address, family: a.family }))))
            .catch((err) => done(err));
    };
    const isHttps = url.protocol === "https:";
    const doRequest = isHttps ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
        const req = doRequest({
            protocol: url.protocol,
            hostname,
            port: url.port ? Number(url.port) : isHttps ? 443 : 80,
            path: `${url.pathname}${url.search}`,
            method: init.method || "GET",
            headers: init.headers || {},
            lookup: pinnedLookup,
            servername: isHttps && !isIP(hostname) ? hostname : undefined,
            timeout: init.timeoutMs ?? 30_000
        }, (res) => {
            const chunks = [];
            let total = 0;
            res.on("data", (chunk) => {
                total += chunk.length;
                if (total <= 5_000_000)
                    chunks.push(chunk);
            });
            res.on("end", () => {
                const bodyText = Buffer.concat(chunks).toString("utf8");
                const headerMap = new Map();
                for (const [name, value] of Object.entries(res.headers)) {
                    if (value !== undefined)
                        headerMap.set(name.toLowerCase(), Array.isArray(value) ? value.join(", ") : value);
                }
                resolve({
                    status: res.statusCode || 0,
                    ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
                    headers: {
                        entries: () => headerMap.entries(),
                        get: (name) => headerMap.get(name.toLowerCase()) ?? null
                    },
                    text: async () => bodyText,
                    json: async () => JSON.parse(bodyText || "{}")
                });
            });
        });
        req.on("timeout", () => req.destroy(new Error("出站请求超时")));
        req.on("error", reject);
        if (init.body)
            req.write(init.body);
        req.end();
    });
}

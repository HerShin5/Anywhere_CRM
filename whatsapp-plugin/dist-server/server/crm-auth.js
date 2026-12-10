import { createHmac, timingSafeEqual } from "node:crypto";
function decodePart(value) {
    try {
        return Buffer.from(value, "base64url").toString("utf8");
    }
    catch {
        return null;
    }
}
function readCookie(header, name) {
    for (const part of (header || "").split(";")) {
        const index = part.indexOf("=");
        if (index < 0 || part.slice(0, index).trim() !== name)
            continue;
        return decodeURIComponent(part.slice(index + 1).trim());
    }
    return "";
}
export function verifyCrmToken(secret, token) {
    if (!secret)
        return null;
    const parts = token.split(".");
    if (parts.length !== 3)
        return null;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodePart(encodedHeader);
    const payload = decodePart(encodedPayload);
    if (!header || !payload)
        return null;
    try {
        const parsedHeader = JSON.parse(header);
        const claims = JSON.parse(payload);
        const now = Math.floor(Date.now() / 1000);
        if (parsedHeader.alg !== "HS256" || claims.iss !== "goodjob-crm" || claims.aud !== "goodjob-crm-web"
            || !claims.sub || !Number.isFinite(claims.exp) || claims.exp <= now
            || (claims.nbf !== undefined && claims.nbf > now))
            return null;
        const expected = createHmac("sha256", secret).update(`${encodedHeader}.${encodedPayload}`).digest();
        const actual = Buffer.from(encodedSignature, "base64url");
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
            return null;
        return { userId: claims.sub, authVersion: Number(claims.ver || 1) };
    }
    catch {
        return null;
    }
}
export function isLoopbackAddress(address) {
    if (!address)
        return false;
    const normalized = address.toLowerCase().replace(/^::ffff:/u, "");
    return normalized === "::1" || normalized === "127.0.0.1" || normalized.startsWith("127.");
}
/** Verify the CRM's HS256 session token without trusting a browser-supplied user id. */
export function requireCrmAuth(secret, options = {}) {
    return (request, response, next) => {
        if (options.allowTestAuth === true
            && process.env.NODE_ENV === "test"
            && process.env.WHATSAPP_ALLOW_TEST_AUTH === "1"
            && !secret
            && !request.header("authorization")
            && !request.header("cookie")
            && isLoopbackAddress(request.socket?.remoteAddress)) {
            request.crmIdentity = { userId: "test-user", authVersion: 1 };
            next();
            return;
        }
        if (!secret) {
            response.status(503).json({ error: "CRM session integration is not configured", code: "CRM_AUTH_NOT_CONFIGURED" });
            return;
        }
        const authorization = request.header("authorization");
        const token = authorization?.startsWith("Bearer ")
            ? authorization.slice("Bearer ".length).trim()
            : readCookie(request.header("cookie"), "gj_session");
        const identity = verifyCrmToken(secret, token);
        if (!identity) {
            response.status(401).json({ error: "CRM login required", code: "CRM_AUTH_REQUIRED" });
            return;
        }
        request.crmIdentity = identity;
        next();
    };
}
//# sourceMappingURL=crm-auth.js.map
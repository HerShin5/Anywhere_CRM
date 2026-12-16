import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export interface CrmIdentity {
  userId: string;
  authVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      crmIdentity?: CrmIdentity;
    }
  }
}

function decodePart(value: string): string | null {
  try {
    return Buffer.from(value, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

export function verifyCrmToken(secret: string | undefined, token: string): CrmIdentity | null {
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodePart(encodedHeader);
  const payload = decodePart(encodedPayload);
  if (!header || !payload) return null;
  try {
    const parsedHeader = JSON.parse(header) as { alg?: string };
    const claims = JSON.parse(payload) as { sub?: string; ver?: number; iss?: string; aud?: string; exp?: number; nbf?: number; purpose?: string; scope?: string };
    const now = Math.floor(Date.now() / 1000);
    // 独立服务密钥（2026-12-16）：插件只认后端用 PLUGIN_TOKEN_SECRET 签发的
    // aud=whatsapp-plugin + scope=whatsapp-plugin 令牌。普通网页 JWT
    // （aud=anywhere-crm-web）、扩展的 CRM 作用域令牌（scope=plugin）、
    // 插件自签的服务令牌（aud=anywhere-crm-plugin-service）直连插件一律拒绝，
    // 没有兼容开关 —— 旧令牌在部署后需重新登录/走后端代理换新令牌。
    if (parsedHeader.alg !== "HS256" || claims.iss !== "anywhere-crm" || claims.aud !== "whatsapp-plugin"
      || claims.scope !== "whatsapp-plugin"
      || !claims.sub || !Number.isFinite(claims.exp) || (claims.exp as number) <= now
      || (claims.nbf !== undefined && claims.nbf > now)) return null;
    // MFA setup/challenge tokens are not CRM sessions. The backend rejects them
    // too; enforce the same boundary in the plugin and in Socket.IO handshakes,
    // where verifyCrmToken is also used.
    if (claims.purpose) return null;
    const expected = createHmac("sha256", secret).update(`${encodedHeader}.${encodedPayload}`).digest();
    const actual = Buffer.from(encodedSignature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    return { userId: claims.sub, authVersion: Number(claims.ver || 1) };
  } catch {
    return null;
  }
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/u, "");
  return normalized === "::1" || normalized === "127.0.0.1" || normalized.startsWith("127.");
}

export interface CrmAuthOptions {
  /**
   * Explicit test-harness bypass (WHATSAPP_ALLOW_TEST_AUTH=1). Even when set it
   * only applies under NODE_ENV=test, with no configured secret, no credentials
   * presented, and a loopback peer — never via a reverse proxy.
   */
  allowTestAuth?: boolean;
}

/** Verify the backend-issued plugin token (aud=whatsapp-plugin) without trusting a browser-supplied user id. */
export function requireCrmAuth(secret: string | undefined, options: CrmAuthOptions = {}) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (
      options.allowTestAuth === true
      && process.env.NODE_ENV === "test"
      && process.env.WHATSAPP_ALLOW_TEST_AUTH === "1"
      && !secret
      && !request.header("authorization")
      && !request.header("cookie")
      && isLoopbackAddress(request.socket?.remoteAddress)
    ) {
      request.crmIdentity = { userId: "test-user", authVersion: 1 };
      next();
      return;
    }
    if (!secret) {
      response.status(503).json({ error: "CRM session integration is not configured", code: "CRM_AUTH_NOT_CONFIGURED" });
      return;
    }
    // 只认 Bearer 插件令牌：网页 gj_session cookie 由后端代理验完后换成
    // aud=whatsapp-plugin 令牌注入，cookie 本身不再直达插件（也验不过）。
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length).trim()
      : "";
    const identity = verifyCrmToken(secret, token);
    if (!identity) {
      response.status(401).json({ error: "CRM login required", code: "CRM_AUTH_REQUIRED" });
      return;
    }
    request.crmIdentity = identity;
    next();
  };
}

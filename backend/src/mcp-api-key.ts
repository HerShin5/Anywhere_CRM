/**
 * MCP / CLI 集成 · MCP API 密钥管理（第四批功能：扩展，2026-12-06）
 *
 * 供 Claude Code、Codex 等 AI 工具调用 Service CRM 的 MCP Server / CLI 使用。
 *
 * 安全（继承已修复漏洞的教训）：
 * - 明文只在创建时返回一次，库里只存 scrypt 哈希（与登录密码同一算法，
 *   复用 auth.ts 的 hashPassword / verifyPassword，拒绝明文比对分支）。
 * - 密钥格式 `gj_mcp_<32 字节随机 base64url>`，前缀可凭前 12 字符定位记录。
 * - 每个密钥绑定一个 teamId；所有 MCP 工具调用强制按该 teamId 隔离，
 *   跨租户一律拒绝（P0-2 / N1 教训：绝不信任调用方传入的 teamId）。
 * - `mail:send` 是独立权限，默认不开；发邮件必须建 key 时显式勾选。
 * - 密钥可随时吊销；吊销后立即失效。
 * - 内存模式；MySQL 表持久化待后续迁移（与 Batch 2/3 同口径）。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { hashPassword, userExpired, verifyPassword } from "./auth.js";
import { getStore } from "./store.js";
import type { McpApiKey, McpApiKeyScope, SessionUser } from "./types.js";

export const MCP_API_KEY_PREFIX = "gj_mcp_";

/** 创建密钥时的入参校验。 */
export const createMcpKeySchema = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z
    .array(z.enum(["crm:read", "crm:write", "mail:send"]))
    .min(1)
    .max(3)
    .default(["crm:read", "crm:write"]),
});

/** 可展示的密钥摘要（永不含哈希与明文）。 */
export interface McpApiKeyPublic {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: McpApiKeyScope[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export function toPublicMcpKey(key: McpApiKey): McpApiKeyPublic {
  return {
    id: key.id,
    name: key.name,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt,
    revokedAt: key.revokedAt,
  };
}

/**
 * 生成一枚 MCP API 密钥。
 * 返回 { record, plaintext }，plaintext 只应返回给创建者一次，调用方必须当场保存。
 */
export async function generateMcpApiKey(
  user: SessionUser,
  input: z.infer<typeof createMcpKeySchema>,
): Promise<{ record: McpApiKey; plaintext: string }> {
  const store = getStore();
  const plaintext = `${MCP_API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const record: McpApiKey = {
    id: randomUUID(),
    teamId: user.teamId,
    userId: user.id,
    name: input.name,
    keyHash: await hashPassword(plaintext),
    keyPrefix: plaintext.slice(0, 12),
    scopes: input.scopes,
    createdAt: new Date().toISOString(),
    authVersion: Number(user.authVersion || 1),
  };
  store.mcpApiKeys.push(record);
  await store.persist().catch((err) => console.error("mcp api keys persist failed:", err));
  return { record, plaintext };
}

/** 列出本团队的密钥（已吊销的也在内，供审计）；传 ownerId 时只列本人的。 */
export function listMcpApiKeys(teamId: string, ownerId?: string): McpApiKeyPublic[] {
  const store = getStore();
  return store.mcpApiKeys
    .filter((k) => k.teamId === teamId && (!ownerId || k.userId === ownerId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map(toPublicMcpKey);
}

/** 吊销一枚密钥。只能吊销本团队的；传 ownerId 时还必须是本人创建的（管理员吊销他人时不传）。 */
export async function revokeMcpApiKey(teamId: string, keyId: string, ownerId?: string): Promise<boolean> {
  const store = getStore();
  const key = store.mcpApiKeys.find(
    (k) => k.id === keyId && k.teamId === teamId && (!ownerId || k.userId === ownerId)
  );
  if (!key || key.revokedAt) return false;
  key.revokedAt = new Date().toISOString();
  await store.persist().catch((err) => console.error("mcp api keys persist failed:", err));
  return true;
}

export interface VerifiedMcpKey {
  key: McpApiKey;
  user: SessionUser;
}

/**
 * 校验一枚 MCP API 密钥明文。
 * 先凭前缀定位候选记录，再逐个 scrypt 比对（恒定时间比对在 verifyPassword 内）。
 * 返回 null 表示无效 / 已吊销 / 用户不存在。
 */
export async function verifyMcpApiKey(plaintext: string): Promise<VerifiedMcpKey | null> {
  if (typeof plaintext !== "string" || !plaintext.startsWith(MCP_API_KEY_PREFIX)) return null;
  const store = getStore();
  const prefix = plaintext.slice(0, 12);
  const candidates = store.mcpApiKeys.filter(
    (k) => k.keyPrefix === prefix && !k.revokedAt,
  );
  for (const key of candidates) {
    const check = await verifyPassword(key.keyHash, plaintext);
    if (!check.valid) continue;
    const user = store.users.find((u) => u.id === key.userId);
    if (!user) return null;
    // 与网页会话同口径：停用/待审批/已过期账号的密钥一并失效；
    // authVersion 快照对不上（改密、提权、停用后恢复等）也失效。无快照的旧钥 fail-closed，需重建。
    if (user.status !== "active" || userExpired(user)) return null;
    if (key.authVersion === undefined || Number(key.authVersion) !== Number(user.authVersion || 1)) return null;
    if (user.teamId !== key.teamId) return null;
    // 密钥的 teamId 是唯一可信的租户归属；即使用户换过团队，也以密钥为准。
    key.lastUsedAt = new Date().toISOString();
    const sessionUser: SessionUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      teamId: key.teamId,
      authVersion: Number(user.authVersion || 1),
      avatar: user.avatar ?? "",
    };
    return { key, user: sessionUser };
  }
  return null;
}

/**
 * MCP / CLI 集成 · MCP HTTP 传输与密钥管理 API（第四批功能：扩展，2026-12-06）
 *
 * 端点：
 * - POST /api/mcp            MCP JSON-RPC 2.0 端点（Bearer MCP API 密钥认证）
 * - GET  /api/mcp/tools      列出可用工具（Bearer MCP API 密钥认证）
 * - POST /api/mcp/keys       创建 MCP API 密钥（网页登录会话认证）
 * - GET  /api/mcp/keys       列出本团队密钥（网页登录会话认证）
 * - DELETE /api/mcp/keys/:id 吊销密钥（网页登录会话认证）
 *
 * MCP 协议（JSON-RPC 2.0，兼容 MCP 2024-11-05）：
 * - initialize            → 握手，返回协议版本与能力
 * - notifications/initialized → 通知，无响应
 * - tools/list            → 返回工具定义
 * - tools/call            → 执行工具 { name, arguments }
 * - ping                  → 空响应
 *
 * 安全：
 * - MCP 端点只认 `Authorization: Bearer gj_mcp_...`，不认网页会话 Cookie，
 *   两类凭证严格分开（会话被盗 ≠ MCP 密钥被盗）。
 * - 密钥明文永不记录日志；失败只返回统一的 401，不区分"密钥不存在/已吊销"。
 * - 每密钥每分钟最多 300 次调用，超限 429。
 * - 工具调用强制 teamId 隔离（见 mcp-tools.ts）。
 */

import type { NextFunction, Request, Response } from "express";
import type { Express } from "express";
import { hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import {
  createMcpKeySchema,
  generateMcpApiKey,
  listMcpApiKeys,
  revokeMcpApiKey,
  verifyMcpApiKey,
} from "../mcp-api-key.js";
import {
  MCP_TOOLS,
  checkToolScope,
  executeMcpTool,
  McpToolError,
} from "../mcp-tools.js";
import type { McpApiKey } from "../types.js";
import { auditOp } from "../audit-log.js";
import { getStore } from "../store.js";

declare global {
  namespace Express {
    interface Request {
      mcpKey?: McpApiKey;
    }
  }
}

const MCP_PROTOCOL_VERSION = "2024-11-05";
const MCP_SERVER_NAME = "service-crm";
const MCP_SERVER_VERSION = "1.0.0";

/** 每密钥每分钟调用上限。 */
const MCP_RATE_LIMIT_PER_MINUTE = 300;

interface RateBucket {
  windowStart: number;
  count: number;
}
const rateBuckets = new Map<string, RateBucket>();

function checkMcpRateLimit(keyId: string, cost = 1): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(keyId);
  if (!bucket || now - bucket.windowStart >= 60_000) {
    if (cost > MCP_RATE_LIMIT_PER_MINUTE) return false;
    rateBuckets.set(keyId, { windowStart: now, count: cost });
    return true;
  }
  if (bucket.count + cost > MCP_RATE_LIMIT_PER_MINUTE) return false;
  bucket.count += cost;
  return true;
}

/** 批量 JSON-RPC 单请求条数上限，防一条 HTTP 绕过每分钟调用限额。 */
const MCP_BATCH_MAX_ITEMS = 50;

/** 建钥/看全团队密钥/吊销他人密钥要 integration.manage（主管及以上）。 */
function canManageMcpKeys(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

/** MCP Bearer 密钥认证中间件。 */
async function requireMcpKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(\S+)$/.exec(header);
  if (!match) {
    res.status(401).json({ ok: false, message: "需要 MCP API 密钥" });
    return;
  }
  const verified = await verifyMcpApiKey(match[1]);
  if (!verified) {
    // 统一 401，不区分"不存在 / 已吊销 / 用户已删"，防枚举。
    res.status(401).json({ ok: false, message: "MCP API 密钥无效" });
    return;
  }
  if (!checkMcpRateLimit(verified.key.id)) {
    res.status(429).json({ ok: false, message: "调用过于频繁，请稍后再试" });
    return;
  }
  req.user = verified.user;
  req.mcpKey = verified.key;
  next();
}

// ============================================================
// JSON-RPC 2.0
// ============================================================

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcError(id: string | number | null, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function rpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

/** 处理一条 JSON-RPC 请求；通知（无 id）返回 null 表示不回包。 */
async function handleJsonRpc(req: Request, body: unknown): Promise<Record<string, unknown> | null> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return rpcError(null, -32600, "请求无效");
  }
  const { jsonrpc, id, method, params } = body as JsonRpcRequest;
  const hasId = id !== undefined && id !== null;
  const rpcId: string | number | null = hasId ? (id as string | number) : null;
  if (jsonrpc !== "2.0" || typeof method !== "string") {
    return rpcError(rpcId, -32600, "请求无效");
  }

  // 通知：只处理 initialized，其余直接丢弃且不回包。
  if (!hasId) {
    return null;
  }

  const user = req.user!;
  const key = req.mcpKey!;

  switch (method) {
    case "initialize": {
      const clientVersion =
        typeof params?.protocolVersion === "string" ? params.protocolVersion : MCP_PROTOCOL_VERSION;
      return rpcResult(rpcId, {
        protocolVersion: clientVersion,
        capabilities: { tools: {} },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      });
    }
    case "ping":
      return rpcResult(rpcId, {});
    case "tools/list":
      return rpcResult(rpcId, {
        tools: MCP_TOOLS.filter((t) => checkToolScope(key.scopes, t)).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case "tools/call": {
      const name = params?.name;
      const args = (params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof name !== "string") {
        return rpcError(rpcId, -32602, "缺少工具名");
      }
      const tool = MCP_TOOLS.find((t) => t.name === name);
      if (!tool) {
        return rpcError(rpcId, -32601, `未知工具：${name}`);
      }
      if (!checkToolScope(key.scopes, tool)) {
        return rpcError(rpcId, -32602, `密钥缺少该工具所需的权限：${tool.scopes.join(" / ")}`);
      }
      try {
        const data = await executeMcpTool(user, key.id, name, args);
        return rpcResult(rpcId, {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: false,
        });
      } catch (err) {
        if (err instanceof McpToolError) {
          return rpcResult(rpcId, {
            content: [{ type: "text", text: `错误 [${err.code}]：${err.message}` }],
            isError: true,
          });
        }
        return rpcError(rpcId, -32603, err instanceof Error ? err.message : "工具执行失败");
      }
    }
    default:
      return rpcError(rpcId, -32601, `未知方法：${method}`);
  }
}

export function registerMcpRoutes(app: Express): void {
  // MCP JSON-RPC 端点（Bearer MCP API 密钥）。
  app.post("/api/mcp", requireMcpKey, asyncRoute(async (req, res) => {
    const body: unknown = req.body;
    // 批量请求：逐条处理并打包回包。条数封顶，且每条都计入每分钟限额
    // （requireMcpKey 已计 1，这里补计其余条数）。
    if (Array.isArray(body)) {
      if (body.length > MCP_BATCH_MAX_ITEMS) {
        res.status(400).json(rpcError(null, -32600, `批量请求最多 ${MCP_BATCH_MAX_ITEMS} 条`));
        return;
      }
      if (body.length > 1 && !checkMcpRateLimit(req.mcpKey!.id, body.length - 1)) {
        res.status(429).json({ ok: false, message: "调用过于频繁，请稍后再试" });
        return;
      }
      const results: Record<string, unknown>[] = [];
      for (const item of body) {
        const r = await handleJsonRpc(req, item);
        if (r) results.push(r);
      }
      res.json(results);
      return;
    }
    const result = await handleJsonRpc(req, body);
    if (!result) {
      // 纯通知：204 无内容。
      res.status(204).end();
      return;
    }
    res.json(result);
  }));

  // 列出可用工具（与 tools/list 同口径，供 CLI / 调试使用）。
  app.get("/api/mcp/tools", requireMcpKey, asyncRoute(async (req, res) => {
    const key = req.mcpKey!;
    res.json({
      ok: true,
      server: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, protocolVersion: MCP_PROTOCOL_VERSION },
      tools: MCP_TOOLS.filter((t) => checkToolScope(key.scopes, t)),
    });
  }));

  // ---- 密钥管理（网页登录会话认证，仅本团队） ----

  app.post("/api/mcp/keys", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageMcpKeys(req)) {
      res.status(403).json({ ok: false, message: "无权创建 MCP API 密钥" });
      return;
    }
    const parsed = createMcpKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
      return;
    }
    const { record, plaintext } = await generateMcpApiKey(req.user!, parsed.data);
    auditOp(getStore(), req.user!, "新建API密钥", `新建 API 密钥「${record.name}」（${record.keyPrefix}…）`, { objectLabel: record.name });
    // 明文只返回这一次；前端必须当场展示并提醒用户保存。
    res.status(201).json({
      ok: true,
      key: {
        id: record.id,
        name: record.name,
        keyPrefix: record.keyPrefix,
        scopes: record.scopes,
        createdAt: record.createdAt,
      },
      plaintext,
      warning: "密钥明文只显示一次，请立即保存；丢失后只能重新创建。",
    });
  }));

  app.get("/api/mcp/keys", requireAuth, asyncRoute(async (req, res) => {
    // 管理员看全团队，普通成员只看自己的。
    const keys = canManageMcpKeys(req)
      ? listMcpApiKeys(req.user!.teamId)
      : listMcpApiKeys(req.user!.teamId, req.user!.id);
    res.json({ ok: true, keys });
  }));

  app.delete("/api/mcp/keys/:id", requireAuth, asyncRoute(async (req, res) => {
    // 吊销限本人或管理员（integration.manage）。
    const target = listMcpApiKeys(req.user!.teamId).find((k) => k.id === req.params.id);
    const ok = canManageMcpKeys(req)
      ? await revokeMcpApiKey(req.user!.teamId, req.params.id)
      : await revokeMcpApiKey(req.user!.teamId, req.params.id, req.user!.id);
    if (!ok) {
      res.status(404).json({ ok: false, message: "密钥不存在或已吊销" });
      return;
    }
    auditOp(getStore(), req.user!, "吊销API密钥", `吊销 API 密钥「${target?.name || req.params.id}」`, { objectLabel: target?.name || "API 密钥" });
    res.json({ ok: true });
  }));
}

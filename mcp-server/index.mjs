#!/usr/bin/env node
/**
 * Service CRM · MCP Server（stdio 桥接版）
 *
 * 第四批功能：扩展（2026-12-06）
 * 参考：gosom/google-maps-scraper 的 MCP 设计、Kevin 视频 #19/#24（MCP 接入 CRM）。
 *
 * 作用：
 *   让 Claude Code、Codex 等 AI 工具直接调用 Service CRM。
 *   本文件是 stdio ↔ HTTP 桥接：AI 工具通过 stdin/stdout 说 MCP 协议（JSON-RPC 2.0），
 *   本脚本把请求转发到 Service CRM 后端的 POST /api/mcp，再把响应写回 stdout。
 *   工具的真正实现在后端（backend/src/mcp-tools.ts），这里不含任何业务逻辑，
 *   因此权限、租户隔离、审计都由后端统一保证。
 *
 * 依赖：零依赖（只用 Node 18+ 内置 fetch 与 readline）。
 *
 * 环境变量：
 *   SERVICE_CRM_API_URL      后端地址，默认 http://127.0.0.1:5188
 *   SERVICE_CRM_MCP_API_KEY  MCP API 密钥（必填，格式 gj_mcp_...，在 CRM 网页端「设置 → MCP 密钥」创建）
 *
 * Claude Code 接入（项目根目录 .mcp.json）：
 *   {
 *     "mcpServers": {
 *       "service-crm": {
 *         "command": "node",
 *         "args": ["/path/to/Service-CRM/mcp-server/index.mjs"],
 *         "env": {
 *           "SERVICE_CRM_API_URL": "http://127.0.0.1:5188",
 *           "SERVICE_CRM_MCP_API_KEY": "gj_mcp_..."
 *         }
 *       }
 *     }
 *   }
 *
 * Codex 接入（~/.codex/config.toml）：
 *   [mcp_servers.service-crm]
 *   command = "node"
 *   args = ["/path/to/Service-CRM/mcp-server/index.mjs"]
 *   env = { SERVICE_CRM_API_URL = "http://127.0.0.1:5188", SERVICE_CRM_MCP_API_KEY = "gj_mcp_..." }
 *
 * 安全：
 * - 密钥只从环境变量读取，绝不写进代码或打印到日志。
 * - 每次请求都带 Authorization: Bearer；后端按密钥 teamId 隔离。
 */

import readline from "node:readline";

const API_URL = (process.env.SERVICE_CRM_API_URL || "http://127.0.0.1:5188").replace(/\/$/, "");
const API_KEY = process.env.SERVICE_CRM_MCP_API_KEY || "";

if (!API_KEY) {
  console.error("[service-crm-mcp] 缺少环境变量 SERVICE_CRM_MCP_API_KEY，请先在 CRM 网页端创建 MCP 密钥。");
  process.exit(1);
}

const MCP_ENDPOINT = `${API_URL}/api/mcp`;
const SERVER_INFO = { name: "service-crm", version: "1.0.0" };

/** 把一条 JSON-RPC 请求转发到后端，返回后端的响应对象。 */
async function forward(request) {
  const res = await fetch(MCP_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify(request),
  });
  if (res.status === 204) return null;
  return res.json();
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

// 待处理的转发计数：stdin 到达 EOF 时必须等它们全部回包后才能退出，
// 否则管道输入的最后几条请求会在 fetch 完成前被 process.exit() 丢掉。
let pending = 0;
let stdinClosed = false;

function maybeExit() {
  if (stdinClosed && pending === 0) process.exit(0);
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let request;
  try {
    request = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 解析失败" } });
    return;
  }

  pending++;
  (async () => {
    try {
      // 通知（无 id）：按 MCP 规范不回包；直接转发，后端同样不回包。
      if (request.id === undefined || request.id === null) {
        try {
          await forward(request);
        } catch (err) {
          console.error(`[service-crm-mcp] 通知转发失败：${err.message}`);
        }
        return;
      }
      const response = await forward(request);
      if (response) send(response);
    } catch (err) {
      if (request.id !== undefined && request.id !== null) {
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32603, message: `无法连接 Service CRM 后端（${MCP_ENDPOINT}）：${err.message}` },
        });
      }
    } finally {
      pending--;
      maybeExit();
    }
  })();
});

rl.on("close", () => {
  stdinClosed = true;
  maybeExit();
});

// 启动时自检一次连接，失败立即报错退出，避免 AI 工具连上一个坏的 Server。
try {
  const res = await fetch(`${API_URL}/api/mcp/tools`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
  if (!res.ok) {
    console.error(`[service-crm-mcp] 连接后端失败：HTTP ${res.status}，请检查 SERVICE_CRM_API_URL 与 SERVICE_CRM_MCP_API_KEY 是否正确。`);
    process.exit(1);
  }
  const data = await res.json();
  console.error(
    `[service-crm-mcp] 已连接 ${API_URL}，可用工具 ${data.tools?.length ?? 0} 个：${(data.tools ?? []).map((t) => t.name).join(", ")}`,
  );
} catch (err) {
  console.error(`[service-crm-mcp] 无法连接 Service CRM 后端（${API_URL}）：${err.message}`);
  process.exit(1);
}

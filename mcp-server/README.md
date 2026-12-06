# Service CRM · MCP Server

让 Claude Code、Codex 等 AI 工具直接操作 Service CRM 的 MCP Server（stdio 桥接版）。

## 原理

```
Claude Code / Codex ──(stdio, MCP/JSON-RPC 2.0)──▶ mcp-server/index.mjs
                                                        │ HTTP POST /api/mcp
                                                        ▼
                                              Service CRM 后端（工具真正实现处）
```

- 工具实现在后端 `backend/src/mcp-tools.ts`，桥接脚本不含业务逻辑。
- 权限、租户隔离、审计、限流全部由后端保证。

## 准备

1. 启动 Service CRM 后端（默认 `http://127.0.0.1:5188`）。
2. 在 CRM 网页端创建 MCP API 密钥（设置 → MCP 密钥）：
   - 名称如 `Claude Code`，权限按需勾选（`crm:read` / `crm:write`，发邮件另需 `mail:send`）。
   - **明文只显示一次，立即保存**，丢失只能重新创建。
3. 设置环境变量：

```bash
export SERVICE_CRM_API_URL="http://127.0.0.1:5188"
export SERVICE_CRM_MCP_API_KEY="gj_mcp_..."
```

## Claude Code 接入

项目根目录 `.mcp.json`：

```json
{
  "mcpServers": {
    "service-crm": {
      "command": "node",
      "args": ["/path/to/Service-CRM/mcp-server/index.mjs"],
      "env": {
        "SERVICE_CRM_API_URL": "http://127.0.0.1:5188",
        "SERVICE_CRM_MCP_API_KEY": "gj_mcp_..."
      }
    }
  }
}
```

## Codex 接入

`~/.codex/config.toml`：

```toml
[mcp_servers.service-crm]
command = "node"
args = ["/path/to/Service-CRM/mcp-server/index.mjs"]
env = { SERVICE_CRM_API_URL = "http://127.0.0.1:5188", SERVICE_CRM_MCP_API_KEY = "gj_mcp_..." }
```

## 可用工具

| 工具 | 权限 | 说明 |
|------|------|------|
| `crm_search_customers` | crm:read | 搜索客户（公司名/联系人/国家/阶段） |
| `crm_get_customer` | crm:read | 客户详情 + 最近 5 条跟进 |
| `crm_create_lead` | crm:write | 创建线索（同公司名+国家自动去重） |
| `crm_list_leads` | crm:read | 线索列表（阶段/状态筛选） |
| `crm_list_deals` | crm:read | 商机列表（阶段筛选） |
| `crm_get_deal` | crm:read | 商机详情 + 跟进事件 |
| `crm_add_followup` | crm:write | 给客户加跟进记录 |
| `crm_create_todo` | crm:write | 创建待办任务（可关联客户/商机） |
| `crm_send_email` | mail:send | 发邮件（每密钥每天 50 封上限） |
| `crm_team_stats` | crm:read | 团队统计（客户/线索/商机/今日跟进） |

## 测试

```bash
# 手动握手测试（输入一行 JSON-RPC，观察输出）
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  | SERVICE_CRM_API_URL=http://127.0.0.1:5188 SERVICE_CRM_MCP_API_KEY=gj_mcp_... node index.mjs
```

## 安全

- 密钥只从环境变量读取，绝不写进代码、配置提交记录或日志。
- 所有调用强制按密钥的 teamId 隔离，跨租户不可见。
- 每次调用都写审计日志（后端 `mcpToolCallLogs`）。
- 发邮件需 `mail:send` 权限且每日上限 50 封。

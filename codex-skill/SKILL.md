# Service CRM 操作技能（Codex / Claude Code 用）

> 给 Codex（象成 🐘）与 Claude Code（静言 🍃）用的操作手册：如何用 MCP / CLI 操作 Service CRM。
> 本 Skill 不写代码，只说明"怎么调 CRM"；CRM 本身的安全规则（租户隔离、审计、权限）由后端强制执行。

## 一、这是什么

Service CRM 是外贸获客 CRM（基于 Service CRM 二次开发，见仓库根目录 AGENTS.md）。
你可以用它查客户、建线索、看商机、写跟进、发邮件、建待办——不用打开网页。

## 二、两种操作方式（二选一）

### 方式 A：MCP Server（推荐，AI 工具直接调）

MCP Server 地址在 `mcp-server/`，stdio 桥接，后端地址与密钥走环境变量：

```bash
SERVICE_CRM_API_URL=http://127.0.0.1:5188
SERVICE_CRM_MCP_API_KEY=gj_mcp_...   # 在 CRM 网页端「设置 → MCP 密钥」创建
```

- Claude Code：项目根目录 `.mcp.json` 配 `service-crm`（见 `mcp-server/README.md`）。
- Codex：`~/.codex/config.toml` 配 `[mcp_servers.service-crm]`（见 `mcp-server/README.md`）。
- 配好后直接用工具名调用，不用记 HTTP 细节。

### 方式 B：CLI（终端里跑，适合脚本与 Codex CLI）

```bash
export SERVICE_CRM_API_URL=http://127.0.0.1:5188
export SERVICE_CRM_MCP_API_KEY=gj_mcp_...
crm customers search "迪拜" --limit 10
crm leads create --company "ABC Trading" --contact "Ahmed" --country "UAE" --intent 高
crm followup add --customer <客户ID> --content "..." --type whatsapp
```

完整命令见 `cli/README.md`；加 `--json` 输出机器可读 JSON。

## 三、可用工具（MCP 工具名 = CLI 背后的调用）

| 工具 | 用途 | 权限 |
|------|------|------|
| `crm_search_customers` | 搜客户 | crm:read |
| `crm_get_customer` | 客户详情 + 最近 5 条跟进 | crm:read |
| `crm_create_lead` | 建线索（同公司+国家自动去重） | crm:write |
| `crm_list_leads` | 线索列表 | crm:read |
| `crm_list_deals` / `crm_get_deal` | 商机列表 / 详情 | crm:read |
| `crm_add_followup` | 给客户写跟进 | crm:write |
| `crm_create_todo` | 建待办（可关联客户/商机） | crm:write |
| `crm_send_email` | 发邮件（每天 50 封上限） | mail:send |
| `crm_team_stats` | 团队统计 | crm:read |

## 四、操作铁律（必须遵守）

1. **只读优先**：先查（search / list / get），确认目标正确再写。
2. **不猜 ID**：客户/商机 ID 必须从查询结果里拿，不许编造。
3. **发邮件要确认**：`crm_send_email` 发出去就收不回；先向用户复述收件人、主题、正文，等用户点头再发。
4. **不删数据**：MCP/CLI 没有删除工具；要删请走网页端人工操作。
5. **不跨团队**：你只能看到当前密钥所属团队的数据；查不到就是没有，不要换办法绕。
6. **密钥保密**：绝不把 `gj_mcp_...` 明文写进代码、聊天记录、文件或提交；只从环境变量读。
7. **批量操作要分批**：一次创建超过 20 条线索/待办，先向用户确认数量与去重规则。

## 五、常用流程示例

**新客户询盘进来了：**

```
1. crm leads create --company ... --contact ... --country ... --intent 高
2. crm followup add --customer <新客户ID> --content "收到询盘，已回报价" --type whatsapp
3. crm todo create --title "三天后跟进报价反馈" --customer <新客户ID> --due <日期>
```

**每天开工先看数：**

```
crm stats
crm leads list --status new --limit 20
crm deals list --stage 谈判
```

**客户要报价：**

```
1. crm customers get <客户ID>          # 核对客户档案与历史跟进
2. crm deals get <商机ID>              # 核对商机阶段与金额
3. 把报价草稿给用户过目，用户点头后再发邮件
```

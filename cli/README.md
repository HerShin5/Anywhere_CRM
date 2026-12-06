# Service CRM · CLI（crm）

命令行操作 Service CRM，供人直接用，也供 Codex CLI 等 AI 工具在终端里调用。

## 安装

零依赖，只需 Node 18+：

```bash
chmod +x cli/crm.mjs
ln -s /path/to/Service-CRM/cli/crm.mjs /usr/local/bin/crm   # 可选：全局可用
```

## 配置

```bash
export SERVICE_CRM_API_URL="http://127.0.0.1:5188"   # 后端地址
export SERVICE_CRM_MCP_API_KEY="gj_mcp_..."           # 在 CRM 网页端「设置 → MCP 密钥」创建
```

## 用法

```bash
crm customers search "迪拜" --limit 10
crm customers get <客户ID>
crm leads list --status new --limit 20
crm leads create --company "ABC Trading" --contact "Ahmed" --country "UAE" --intent 高
crm deals list --stage 谈判
crm deals get <商机ID>
crm followup add --customer <客户ID> --content "客户确认下周看样品" --type whatsapp
crm todo create --title "跟进迪拜客户报价" --customer <客户ID> --due 2026-12-10
crm mail send --to a@b.com --subject "Quotation" --body "..."
crm stats
crm tools
```

任意命令后加 `--json` 输出原始 JSON（供脚本 / AI 工具解析）。

## Codex CLI 里用

```bash
# 让 Codex 用 CLI 查客户再写跟进
codex "用 crm CLI 查一下迪拜的客户，然后给其中意向最高的客户加一条跟进"
```

Codex 可直接在终端里跑 `crm ...` 命令；操作规范见 `codex-skill/SKILL.md`。

## 安全

- 密钥只从环境变量读取，绝不写进命令行（不要用 `--key` 传密钥，会进 shell 历史）。
- 所有操作走后端 MCP 端点，强制 teamId 隔离并记审计日志。

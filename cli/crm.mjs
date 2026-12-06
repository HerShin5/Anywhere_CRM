#!/usr/bin/env node
/**
 * Service CRM · CLI（crm）
 *
 * 第四批功能：扩展（2026-12-06）
 * 参考：Kevin 视频 #13（智能体 CLI 托管）、#19/#24（MCP 接入 CRM）。
 *
 * 作用：
 *   命令行操作 Service CRM，供人直接用，也供 Codex CLI 等 AI 工具在终端里调用。
 *   本 CLI 是 MCP HTTP 端点（POST /api/mcp）的薄壳：所有业务逻辑、权限、
 *   租户隔离、审计都在后端（backend/src/mcp-tools.ts），这里只做参数解析与展示。
 *
 * 依赖：零依赖（只用 Node 18+ 内置 fetch）。
 *
 * 环境变量：
 *   SERVICE_CRM_API_URL      后端地址，默认 http://127.0.0.1:5188
 *   SERVICE_CRM_MCP_API_KEY  MCP API 密钥（必填，格式 gj_mcp_...，在 CRM 网页端「设置 → MCP 密钥」创建）
 *
 * 用法示例：
 *   crm customers search "迪拜" --limit 10
 *   crm customers get <客户ID>
 *   crm leads list --status new --limit 20
 *   crm leads create --company "ABC Trading" --contact "Ahmed" --country "UAE" --intent 高
 *   crm deals list --stage 谈判
 *   crm followup add --customer <客户ID> --content "客户确认下周看样品" --type whatsapp
 *   crm todo create --title "跟进迪拜客户报价" --customer <客户ID> --due 2026-12-10
 *   crm mail send --to a@b.com --subject "Quotation" --body "..."
 *   crm stats
 *   crm tools
 *   任意命令后加 --json 输出原始 JSON（供脚本 / AI 工具解析）。
 *
 * 安全：
 * - 密钥只从环境变量读取，绝不写进代码、命令行历史或日志（不要用 --key 传密钥）。
 * - 发邮件、写操作都会在后端记审计日志（mcpToolCallLogs）。
 */

const API_URL = (process.env.SERVICE_CRM_API_URL || "http://127.0.0.1:5188").replace(/\/$/, "");
const API_KEY = process.env.SERVICE_CRM_MCP_API_KEY || "";

const VERSION = "1.0.0";

function usage() {
  console.log(`Service CRM CLI v${VERSION}
用法：crm <命令> [参数] [--json]

命令：
  customers search [关键词] [--country 国家] [--stage 阶段] [--limit N]
  customers get <客户ID>
  leads list [--stage 阶段] [--status new|following|converted|invalid] [--limit N]
  leads create --company 公司名 [--contact 联系人] [--country 国家] [--email 邮箱]
               [--phone 电话] [--intent 高|中|低] [--source 来源] [--remark 备注]
  deals list [--stage 阶段] [--limit N]
  deals get <商机ID>
  followup add --customer <客户ID> --content 内容 [--type call|email|whatsapp|wechat|meeting|note]
  todo create --title 标题 [--customer 客户ID] [--deal 商机ID] [--due 截止时间] [--priority high|medium|normal]
  mail send --to 邮箱 --subject 主题 --body 正文 [--customer 客户ID]
  stats
  tools

环境变量：
  SERVICE_CRM_API_URL      后端地址（默认 http://127.0.0.1:5188）
  SERVICE_CRM_MCP_API_KEY  MCP API 密钥（必填）
`);
}

/** 解析 --key value 与位置参数。 */
function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      opts.json = true;
    } else if (a.startsWith("--")) {
      const key = a.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        opts[key] = true;
      } else {
        opts[key] = value;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, opts };
}

function need(key, opts, name) {
  if (opts[key] === undefined || opts[key] === true) {
    console.error(`缺少必填参数 --${key}（${name}）`);
    process.exit(2);
  }
  return String(opts[key]);
}

/** 调用后端 MCP JSON-RPC tools/call。 */
async function callTool(name, args) {
  if (!API_KEY) {
    console.error("缺少环境变量 SERVICE_CRM_MCP_API_KEY，请先在 CRM 网页端创建 MCP 密钥并 export。");
    process.exit(1);
  }
  const res = await fetch(`${API_URL}/api/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (!res.ok) {
    console.error(`后端请求失败：HTTP ${res.status}（${API_URL}，请检查地址与密钥）`);
    process.exit(1);
  }
  const body = await res.json();
  if (body.error) {
    console.error(`调用失败 [${body.error.code}]：${body.error.message}`);
    process.exit(1);
  }
  const result = body.result;
  if (result?.isError) {
    console.error(result.content?.[0]?.text ?? "工具执行失败");
    process.exit(1);
  }
  return result?.structuredContent ?? null;
}

function print(data, asJson) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (data === null || data === undefined) {
    console.log("(空)");
    return;
  }
  if (typeof data !== "object") {
    console.log(String(data));
    return;
  }
  // 列表类结果：打印成简表。
  const listKey = ["customers", "leads", "deals"].find((k) => Array.isArray(data[k]));
  if (listKey) {
    const rows = data[listKey];
    console.log(`共 ${data.total ?? rows.length} 条`);
    for (const r of rows) {
      if (listKey === "customers") {
        console.log(`- ${r.id} | ${r.company} | ${r.contact} | ${r.country} | ${r.stage} | ${r.email || ""}`);
      } else if (listKey === "leads") {
        console.log(`- ${r.id} | ${r.company} | ${r.contact} | ${r.country} | ${r.stage} | ${r.status} | 意向${r.intent}`);
      } else {
        console.log(`- ${r.id} | ${r.title} | ${r.stage} | ${r.product} | ${r.amount}${r.currency}`);
      }
    }
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

async function main() {
  const [cmd, sub, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    usage();
    return;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(VERSION);
    return;
  }

  const { positional, opts } = parseArgs(rest);
  const asJson = Boolean(opts.json);

  if (cmd === "tools") {
    const res = await fetch(`${API_URL}/api/mcp/tools`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    if (!res.ok) {
      console.error(`后端请求失败：HTTP ${res.status}`);
      process.exit(1);
    }
    const data = await res.json();
    if (asJson) {
      console.log(JSON.stringify(data.tools, null, 2));
    } else {
      for (const t of data.tools ?? []) {
        console.log(`- ${t.name}: ${t.description}`);
      }
    }
    return;
  }

  if (cmd === "stats") {
    print(await callTool("crm_team_stats", {}), asJson);
    return;
  }

  if (cmd === "customers") {
    if (sub === "search") {
      const query = positional[0] ?? "";
      print(
        await callTool("crm_search_customers", {
          query,
          country: opts.country ?? "",
          stage: opts.stage ?? "",
          limit: opts.limit ? Number(opts.limit) : 20,
        }),
        asJson,
      );
      return;
    }
    if (sub === "get") {
      const id = positional[0];
      if (!id) {
        console.error("用法：crm customers get <客户ID>");
        process.exit(2);
      }
      print(await callTool("crm_get_customer", { customerId: id }), asJson);
      return;
    }
  }

  if (cmd === "leads") {
    if (sub === "list") {
      print(
        await callTool("crm_list_leads", {
          stage: opts.stage ?? "",
          ...(opts.status ? { status: opts.status } : {}),
          limit: opts.limit ? Number(opts.limit) : 20,
        }),
        asJson,
      );
      return;
    }
    if (sub === "create") {
      print(
        await callTool("crm_create_lead", {
          company: need("company", opts, "公司名"),
          contact: opts.contact ?? "",
          country: opts.country ?? "",
          email: opts.email ?? "",
          phone: opts.phone ?? "",
          source: opts.source ?? "CLI",
          intent: opts.intent ?? "中",
          remark: opts.remark ?? "",
        }),
        asJson,
      );
      return;
    }
  }

  if (cmd === "deals") {
    if (sub === "list") {
      print(
        await callTool("crm_list_deals", {
          stage: opts.stage ?? "",
          limit: opts.limit ? Number(opts.limit) : 20,
        }),
        asJson,
      );
      return;
    }
    if (sub === "get") {
      const id = positional[0];
      if (!id) {
        console.error("用法：crm deals get <商机ID>");
        process.exit(2);
      }
      print(await callTool("crm_get_deal", { dealId: id }), asJson);
      return;
    }
  }

  if (cmd === "followup" && sub === "add") {
    print(
      await callTool("crm_add_followup", {
        customerId: need("customer", opts, "客户 ID"),
        content: need("content", opts, "跟进内容"),
        type: opts.type ?? "note",
        ...(opts.remind ? { nextReminder: opts.remind } : {}),
      }),
      asJson,
    );
    return;
  }

  if (cmd === "todo" && sub === "create") {
    print(
      await callTool("crm_create_todo", {
        title: need("title", opts, "任务标题"),
        ...(opts.customer ? { customerId: opts.customer } : {}),
        ...(opts.deal ? { dealId: opts.deal } : {}),
        ...(opts.due ? { dueAt: opts.due } : {}),
        priority: opts.priority ?? "normal",
      }),
      asJson,
    );
    return;
  }

  if (cmd === "mail" && sub === "send") {
    print(
      await callTool("crm_send_email", {
        to: need("to", opts, "收件人邮箱"),
        subject: need("subject", opts, "邮件主题"),
        body: need("body", opts, "邮件正文"),
        // P0-7 FIX (2026-12-06)：customerId 必填，收件人须与客户档案邮箱一致。
        customerId: need("customer", opts, "客户 ID"),
      }),
      asJson,
    );
    return;
  }

  console.error(`未知命令：${cmd} ${sub ?? ""}`);
  usage();
  process.exit(2);
}

main().catch((err) => {
  console.error(`执行失败：${err.message}`);
  process.exit(1);
});

/**
 * 中央接口角色闸（2026-12-11 权限全面收紧）。
 *
 * 背景：菜单隐藏不等于接口不可达。此前不少前缀只有 requireAuth 或靠
 * iamPermissions 快照判定，DB 旧绑定/自定义角色能绕过角色矩阵直达接口。
 * 本闸按 API 前缀映射允许角色，菜单看不到的接口直达一律 403；
 * 与 iam-foundation 的权限矩阵天花板、server-core 的权限码闸叠加使用，
 * 本闸只做角色层收紧，不放宽任何既有校验。
 *
 * 角色口径（大哥定版）：sales 只做销售；manager=销售+主管；finance 只做财务；
 * admin=销售+主管+财务；super_admin 全部。平台运营/维护中心/界面开通/
 * 系统日志/数据库维护/成员授权/组织架构/搜客/集成中心/AI 智能体仅 super_admin。
 *
 * 公开接口（登录、分享、webhook、插件/机器凭证通道）一律豁免本闸，
 * 它们各自有签名/令牌校验，误拦会断外部回调。
 */
import type { NextFunction, Request, Response } from "express";
import { requireAuth } from "./auth.js";

export type GateRole = "super_admin" | "admin" | "manager" | "sales" | "finance";

const SUPER: GateRole[] = ["super_admin"];
const MANAGER_UP: GateRole[] = ["super_admin", "admin", "manager"];
const SALES_TEAM: GateRole[] = ["super_admin", "admin", "manager", "sales"];
const ALL_ROLES: GateRole[] = ["super_admin", "admin", "manager", "sales", "finance"];
const TRIPLE_APPROVERS: GateRole[] = ["super_admin", "manager", "finance"];

export interface RoleGateRule {
  /** 路径前缀（段边界匹配：/api/leads 命中 /api/leads 与 /api/leads/:id，不命中 /api/leads-x） */
  prefix: string;
  /** 路径后缀（如 /payments、/approve）：与 prefix 同时命中才生效 */
  suffix?: string;
  roles: GateRole[];
  /** 只对这些方法生效；缺省全部方法 */
  methods?: string[];
  /** 只对这些方法以外生效（如只读放行、写收紧） */
  exceptMethods?: string[];
  note: string;
}

const READ = ["GET", "HEAD"];

/**
 * 映射表：按顺序首个命中生效，具体前缀必须排在宽泛前缀前面
 * （如 /api/dashboard/leaderboard 在 /api/dashboard 前）。
 */
export const ROLE_GATE_RULES: RoleGateRule[] = [
  // ---- 仅 super_admin：获客 / 集成 / AI 智能体 / 系统控制面 ----
  { prefix: "/api/lead-finder", roles: SUPER, note: "搜客" },
  { prefix: "/api/prospect-list", roles: SUPER, note: "搜客清单" },
  { prefix: "/api/prospect-runs", roles: SUPER, note: "搜客运行" },
  { prefix: "/api/prospect-super-search", roles: SUPER, note: "超级搜客" },
  { prefix: "/api/prospect-schedules", roles: SUPER, note: "定时搜客" },
  { prefix: "/api/prospect-campaigns", roles: SUPER, note: "获客项目" },
  { prefix: "/api/prospect-strategies", roles: SUPER, note: "获客策略" },
  { prefix: "/api/prospect-agent-jobs", roles: SUPER, note: "获客 Agent 任务" },
  { prefix: "/api/prospects", roles: SUPER, note: "获客候选" },
  { prefix: "/api/prospect-performance", roles: SUPER, note: "获客绩效" },
  { prefix: "/api/prospect-strategy-suggestions", roles: SUPER, note: "获客策略建议" },
  { prefix: "/api/prospect-outreach-batches", roles: SUPER, note: "获客触达批次" },
  { prefix: "/api/auto-search", roles: SUPER, note: "自动流获客" },
  { prefix: "/api/lead-ads", roles: SUPER, note: "表单线索设置（webhook 豁免）" },
  { prefix: "/api/outreach-plans", roles: SUPER, note: "获客触达计划" },
  { prefix: "/api/outreach-journey", roles: SALES_TEAM, note: "邮件触达旅程（销售面，prospect 实体由可见性收口）" },
  { prefix: "/api/google-maps", roles: SUPER, note: "地图搜客" },
  { prefix: "/api/tools/website-scrape", roles: SUPER, note: "网站抓取获客" },
  { prefix: "/api/tools/website-opportunities", roles: SUPER, note: "网站机会获客" },
  { prefix: "/api/organization-relations", roles: SUPER, note: "获客组织关系" },
  { prefix: "/api/organization-identity-conflicts", roles: SUPER, note: "获客身份冲突" },
  { prefix: "/api/organizations", roles: SUPER, note: "获客组织画像" },
  { prefix: "/api/integrations", roles: SUPER, note: "集成中心（webhook/oauth/runner 豁免）" },
  { prefix: "/api/independent-sites", roles: SUPER, note: "独立站" },
  { prefix: "/api/product-listing", roles: SUPER, note: "产品上架" },
  { prefix: "/api/scrapling", roles: SUPER, note: "抓取集成" },
  { prefix: "/api/agent-reach", roles: SUPER, note: "外部渠道集成" },
  { prefix: "/api/exchange", roles: SUPER, note: "对接中心（入站报文豁免）" },
  { prefix: "/api/feishu", roles: SUPER, note: "飞书集成（webhook 豁免）" },
  { prefix: "/api/wecom-command", roles: SUPER, note: "企微指令集成（回调豁免）" },
  { prefix: "/api/wecom/config", roles: SUPER, note: "企业微信配置" },
  { prefix: "/api/wecom/test", roles: SUPER, note: "企业微信配置" },
  { prefix: "/api/wecom/sync", roles: SUPER, note: "企业微信同步" },
  { prefix: "/api/telegram/config", roles: SUPER, note: "Telegram 配置" },
  { prefix: "/api/telegram/test", roles: SUPER, note: "Telegram 配置" },
  { prefix: "/api/ai-integration/config", roles: SUPER, note: "AI 对接配置" },
  { prefix: "/api/ai-integration/test", roles: SUPER, note: "AI 对接配置" },
  { prefix: "/api/ai-engine/settings", roles: SUPER, note: "AI 引擎配置" },
  { prefix: "/api/ai-engine/acquire", roles: SUPER, note: "AI 获客" },
  { prefix: "/api/ai-engine/acquire-history", roles: SUPER, note: "AI 获客" },
  { prefix: "/api/tender-daily", roles: SUPER, note: "竞标获客" },
  { prefix: "/api/tools/logs", roles: SUPER, note: "系统日志" },
  // 知识只读是 AI 管家/资源中心的销售面；写（草稿/发布）仍仅 super
  { prefix: "/api/agent/knowledge/documents", roles: SALES_TEAM, methods: READ, note: "AI 知识只读" },
  { prefix: "/api/agent/knowledge/search", roles: SALES_TEAM, methods: READ, note: "AI 知识检索" },
  { prefix: "/api/agent/knowledge", roles: SUPER, note: "AI 智能体知识管理" },
  { prefix: "/api/agent/triggers", roles: SUPER, note: "AI 智能体触发器" },
  { prefix: "/api/agent/governance", roles: SUPER, note: "AI 智能体治理" },
  // 销售技能中心（路由对销售团队开放）要看内置目录 + 已发布自建 Skill：
  // 只读放行销售团队（自建未发布对非维护人由路由层过滤，下载链接/提取码
  // 非维护人不下发）；上架/编辑/发布/下架等写操作仍仅 super_admin。
  { prefix: "/api/agent/skills", roles: SALES_TEAM, methods: READ, note: "销售技能中心只读目录" },
  { prefix: "/api/agent/skills", roles: SUPER, exceptMethods: READ, note: "智能体技能" },
  { prefix: "/api/agent/skill-resources", roles: SALES_TEAM, methods: READ, note: "自建 Skill 只读（已发布）" },
  { prefix: "/api/agent/skill-resources", roles: SUPER, exceptMethods: READ, note: "智能体技能资源" },
  { prefix: "/api/agent/evaluations", roles: SUPER, note: "AI 智能体评估" },
  { prefix: "/api/agent/missions", roles: SUPER, note: "AI 智能体任务" },
  { prefix: "/api/agent/outreach-sequences", roles: SUPER, note: "获客触达序列" },
  { prefix: "/api/system", roles: SUPER, note: "系统/数据库维护" },
  { prefix: "/api/admin", roles: SUPER, note: "平台维护" },
  { prefix: "/api/platform", roles: SUPER, note: "平台运营" },
  { prefix: "/api/access-control", roles: SUPER, note: "成员授权/界面开通" },
  { prefix: "/api/v1/members", roles: SUPER, note: "成员授权" },
  { prefix: "/api/v1/organization-units", roles: SUPER, note: "组织架构" },
  { prefix: "/api/v1/roles", roles: SUPER, note: "角色管理" },
  { prefix: "/api/v1/member-temporary-grants", roles: SUPER, note: "临时授权" },
  { prefix: "/api/v1/access-audit-events", roles: SUPER, note: "权限审计" },
  { prefix: "/api/v1/access", roles: SUPER, note: "权限评估" },
  { prefix: "/api/teams", roles: SUPER, note: "团队组织管理" },
  { prefix: "/api/dashboard/leaderboard", roles: SALES_TEAM, note: "排行（销售团队可见，财务不进）" },
  { prefix: "/api/competitors", roles: SALES_TEAM, methods: READ, note: "竞争公司只读（销售团队）" },
  { prefix: "/api/competitors", roles: SUPER, exceptMethods: READ, note: "竞争公司写入仅超管" },
  { prefix: "/api/case-studies", roles: SALES_TEAM, methods: READ, note: "成功案例只读（销售团队）" },
  { prefix: "/api/case-studies", roles: SUPER, exceptMethods: READ, note: "成功案例写入仅超管" },
  { prefix: "/api/problems", roles: SUPER, note: "问题清单（归属待大哥定，暂与菜单一致）" },
  { prefix: "/api/peers", roles: SUPER, note: "同行管理（归属待大哥定，暂与菜单一致）" },
  { prefix: "/api/docs", roles: SUPER, note: "接口文档" },
  { prefix: "/api/mcp/keys", roles: SUPER, methods: ["POST"], note: "创建 MCP 密钥" },
  { prefix: "/api/system-settings", roles: SUPER, exceptMethods: READ, note: "系统设置写入" },
  { prefix: "/api/company-profile", roles: SUPER, exceptMethods: READ, note: "公司资料写入" },
  { prefix: "/api/storage", roles: SUPER, exceptMethods: READ, note: "存储设置写入" },
  { prefix: "/api/v1/approval-workflows", roles: SUPER, exceptMethods: [...READ, "POST_RESOLVE"], note: "审批流程配置" },

  // ---- 主管及以上 ----
  { prefix: "/api/accounts", roles: MANAGER_UP, note: "成员管理" },
  { prefix: "/api/kb", roles: MANAGER_UP, exceptMethods: READ, note: "知识库训练写入" },

  // ---- 销售线（finance 不进）----
  { prefix: "/api/leads", roles: SALES_TEAM, note: "线索" },
  { prefix: "/api/deals", roles: SALES_TEAM, note: "商机" },
  { prefix: "/api/deal-recommendations", roles: SALES_TEAM, note: "商机推荐" },
  { prefix: "/api/customers", roles: SALES_TEAM, exceptMethods: READ, note: "客户写入（财务只读查单）" },
  { prefix: "/api/customer-intelligence", roles: SALES_TEAM, note: "客户情报" },
  { prefix: "/api/suppliers", roles: SALES_TEAM, exceptMethods: READ, note: "供应商写入（财务只读）" },
  { prefix: "/api/shipments", roles: SALES_TEAM, exceptMethods: READ, note: "发货写入（财务只读）" },
  { prefix: "/api/tools/shipments", roles: SALES_TEAM, exceptMethods: READ, note: "发货写入（财务只读）" },
  { prefix: "/api/products", roles: MANAGER_UP, exceptMethods: READ, note: "产品维护（主管及以上）" },
  { prefix: "/api/tools/products", roles: MANAGER_UP, exceptMethods: READ, note: "产品维护（主管及以上）" },
  { prefix: "/api/tools/product-categories", roles: MANAGER_UP, exceptMethods: READ, note: "产品分类维护" },
  { prefix: "/api/daily-reports", roles: SALES_TEAM, note: "日报" },
  { prefix: "/api/memos", roles: SALES_TEAM, note: "备忘录" },
  { prefix: "/api/plan-tasks", roles: MANAGER_UP, note: "计划任务（主管及以上，业务员隐藏）" },
  { prefix: "/api/plan-templates", roles: MANAGER_UP, note: "计划模板（主管及以上）" },
  { prefix: "/api/reminders", roles: SALES_TEAM, note: "跟进提醒" },
  { prefix: "/api/mail-center", roles: SALES_TEAM, note: "邮件中心" },
  { prefix: "/api/sender-mailboxes", roles: SALES_TEAM, note: "发件邮箱" },
  { prefix: "/api/mail-templates", roles: SALES_TEAM, note: "邮件模板" },
  { prefix: "/api/outbound-emails", roles: SALES_TEAM, note: "外发邮件" },
  { prefix: "/api/development-email", roles: SALES_TEAM, note: "开发信" },
  { prefix: "/api/email-tracking", roles: SALES_TEAM, note: "邮件追踪配置" },
  { prefix: "/api/whatsapp", roles: SALES_TEAM, note: "WhatsApp 沟通（webhook 豁免）" },
  { prefix: "/api/wecom", roles: MANAGER_UP, note: "企业微信（主管及以上，业务员隐藏）" },
  { prefix: "/api/telegram/customers", roles: SALES_TEAM, note: "Telegram 沟通" },
  { prefix: "/api/ai-steward", roles: SALES_TEAM, note: "AI 管家" },
  { prefix: "/api/tools/ai-config", roles: SALES_TEAM, note: "个人 AI 模型配置（团队引擎设置在 ai-engine/settings，仅 super）" },
  { prefix: "/api/ai-integration", roles: SALES_TEAM, note: "AI 辅助（问答/回复建议/客户分析）" },
  { prefix: "/api/ai-background-research", roles: SALES_TEAM, note: "客户背调（获客实体另有权限码闸）" },
  { prefix: "/api/ai-engine/jobs", roles: SALES_TEAM, note: "AI 引擎任务" },
  { prefix: "/api/agent", roles: SALES_TEAM, note: "AI 管家/Agent 使用（管理子路径已在上方收紧）" },
  { prefix: "/api/knowledge", roles: MANAGER_UP, note: "资料维护（主管及以上，业务员隐藏）" },
  { prefix: "/api/exams", roles: SALES_TEAM, note: "在线考试" },
  { prefix: "/api/exam-questions", roles: SALES_TEAM, note: "考试题库" },
  { prefix: "/api/exam-attempts", roles: SALES_TEAM, note: "考试作答" },
  { prefix: "/api/kb", roles: SALES_TEAM, note: "知识库训练读取" },
  { prefix: "/api/duplicates", roles: SALES_TEAM, note: "查重" },
  { prefix: "/api/customs-documents", roles: SALES_TEAM, note: "报关单据生成" },
  { prefix: "/api/profile/send-development-email", roles: SALES_TEAM, note: "个人发开发信" },
  { prefix: "/api/profile/test-email", roles: SALES_TEAM, note: "个人邮箱测试" },
  { prefix: "/api/profile/inbound-mail", roles: SALES_TEAM, note: "个人收件同步" },
  { prefix: "/api/profile/email-binding", roles: SALES_TEAM, note: "个人邮箱绑定" },
  { prefix: "/api/profile/email-domain-authentication", roles: SALES_TEAM, note: "个人邮箱域名认证" },

  // ---- 全角色（财务相关与通用；写权限再由权限码闸细分）----
  { prefix: "/api/dashboard", roles: ALL_ROLES, note: "仪表盘" },
  { prefix: "/api/saved-views", roles: ALL_ROLES, note: "保存视图（个人隔离，leads 范围路由内另查 lead.read，财务不进）" },
  { prefix: "/api/global-search", roles: ALL_ROLES, note: "全局搜索（逐组按权限码数据范围过滤，财务无线索/商机）" },
  { prefix: "/api/customers", roles: ALL_ROLES, methods: READ, note: "客户只读（财务查单）" },
  { prefix: "/api/suppliers", roles: ALL_ROLES, methods: READ, note: "供应商只读" },
  { prefix: "/api/products", roles: ALL_ROLES, methods: READ, note: "产品只读" },
  { prefix: "/api/tools/products", roles: ALL_ROLES, methods: READ, note: "产品只读" },
  { prefix: "/api/tools/product-categories", roles: ALL_ROLES, methods: READ, note: "产品分类只读" },
  { prefix: "/api/shipments", roles: ALL_ROLES, methods: READ, note: "发货只读" },
  { prefix: "/api/tools/shipments", roles: ALL_ROLES, methods: READ, note: "发货只读" },
  // 财务收紧（2026-12-25 大哥定）：只看订单/单据/报表+记回款+审批投票，
  // 客户只读查单；新建/编辑/导出/导入/发货/上传等写入口一律不进。
  { prefix: "/api/orders/export", roles: SALES_TEAM, note: "订单导出（财务不导出）" },
  { prefix: "/api/orders", suffix: "/payments", roles: ALL_ROLES, methods: ["POST"], note: "记回款（路由内只认财务）" },
  { prefix: "/api/orders", roles: SALES_TEAM, exceptMethods: READ, note: "订单写入（财务只读+记回款）" },
  { prefix: "/api/orders", roles: ALL_ROLES, methods: READ, note: "订单只读" },
  { prefix: "/api/payments", roles: ALL_ROLES, note: "回款" },
  { prefix: "/api/collections", roles: ALL_ROLES, note: "应收汇总" },
  { prefix: "/api/reports/executive/export", roles: MANAGER_UP, note: "报表导出（财务/销售不导出）" },
  { prefix: "/api/reports", roles: ALL_ROLES, note: "报表（财务只读，备注路由内拦财务）" },
  { prefix: "/api/trade-documents", suffix: "/approve", roles: TRIPLE_APPROVERS, methods: ["POST"], note: "单据三方审批投票" },
  { prefix: "/api/trade-documents", suffix: "/reject", roles: TRIPLE_APPROVERS, methods: ["POST"], note: "单据三方审批驳回" },
  { prefix: "/api/trade-documents", roles: SALES_TEAM, exceptMethods: READ, note: "单据写入（财务只读+投票）" },
  { prefix: "/api/trade-documents", roles: ALL_ROLES, methods: READ, note: "单据只读" },
  { prefix: "/api/trade-document-imports", roles: SALES_TEAM, note: "单据导入识别（财务不进）" },
  { prefix: "/api/trade-document-templates", roles: SALES_TEAM, exceptMethods: READ, note: "单据模板写入" },
  { prefix: "/api/trade-document-templates", roles: ALL_ROLES, methods: READ, note: "单据模板只读" },
  { prefix: "/api/trade-document-recognition-templates", roles: SALES_TEAM, exceptMethods: READ, note: "单据识别模板写入" },
  { prefix: "/api/trade-document-recognition-templates", roles: ALL_ROLES, methods: READ, note: "单据识别模板只读" },
  { prefix: "/api/document-assets", roles: SALES_TEAM, exceptMethods: READ, note: "单据素材写入（另有系统权限闸）" },
  { prefix: "/api/document-assets", roles: ALL_ROLES, methods: READ, note: "单据素材只读" },
  { prefix: "/api/document-defaults", roles: SALES_TEAM, exceptMethods: READ, note: "单据默认值写入（另有系统权限闸）" },
  { prefix: "/api/document-defaults", roles: ALL_ROLES, methods: READ, note: "单据默认值只读" },
  { prefix: "/api/quote-history", roles: ALL_ROLES, methods: READ, note: "报价历史只读" },
  { prefix: "/api/quote-history", roles: SALES_TEAM, exceptMethods: READ, note: "报价历史写入" },
  { prefix: "/api/tools/ocr", roles: SALES_TEAM, note: "单据 OCR（财务不进）" },
  { prefix: "/api/files", roles: SALES_TEAM, exceptMethods: READ, note: "文件写入（财务只读下载）" },
  { prefix: "/api/files", roles: ALL_ROLES, methods: READ, note: "文件只读" },
  { prefix: "/api/file-center", roles: SALES_TEAM, exceptMethods: READ, note: "文件中心写入（财务只读）" },
  { prefix: "/api/file-center", roles: ALL_ROLES, methods: READ, note: "文件中心只读" },
  { prefix: "/api/storage", roles: ALL_ROLES, methods: READ, note: "存储概览只读" },
  { prefix: "/api/shares", roles: SALES_TEAM, exceptMethods: READ, note: "分享写入（财务不分享）" },
  { prefix: "/api/shares", roles: ALL_ROLES, methods: READ, note: "我的分享只读" },
  { prefix: "/api/share-links", roles: SALES_TEAM, exceptMethods: READ, note: "分享链接写入（财务不分享）" },
  { prefix: "/api/share-links", roles: ALL_ROLES, methods: READ, note: "分享链接只读" },
  { prefix: "/api/todos", roles: ALL_ROLES, note: "待办" },
  { prefix: "/api/internal-messages", roles: ALL_ROLES, note: "站内消息" },
  { prefix: "/api/v1/approval-workflows", roles: ALL_ROLES, methods: READ, note: "审批流程只读" },
  { prefix: "/api/v1/approval-instances", roles: ALL_ROLES, note: "审批实例" },
  { prefix: "/api/v1/approval-tasks", roles: ALL_ROLES, note: "审批任务（处理要 approval.task.act）" },
  { prefix: "/api/import-export", roles: SALES_TEAM, note: "导入导出（财务不进，权限码闸细分）" },
  { prefix: "/api/translation", roles: ALL_ROLES, note: "翻译小工具" },
  { prefix: "/api/exchange-rates", roles: ALL_ROLES, note: "汇率" },
  { prefix: "/api/system-settings", roles: ALL_ROLES, methods: READ, note: "系统设置只读" },
  { prefix: "/api/company-profile", roles: ALL_ROLES, methods: READ, note: "公司资料只读" },
  { prefix: "/api/iam/capabilities", roles: ALL_ROLES, note: "自身权限能力" },
  { prefix: "/api/mcp/keys", roles: ALL_ROLES, exceptMethods: ["POST"], note: "查看/吊销自己的 MCP 密钥" },
  { prefix: "/api/profile", roles: ALL_ROLES, note: "个人主页/设置" },
  { prefix: "/api/auth", roles: ALL_ROLES, note: "登录会话（公开部分在豁免表）" }
];

/**
 * 公开/机器通道豁免：这些路径靠签名、令牌或独立凭证校验，
 * 角色闸绝不能误拦（外部回调没有登录会话）。
 */
export const ROLE_GATE_PUBLIC_PREFIXES: string[] = [
  "/api/health",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/mfa",
  "/api/public",
  "/api/share",
  "/api/website-leads",
  "/api/lead-ads/webhook",
  "/api/exchange/in",
  "/api/feishu/webhook",
  "/api/telegram/webhook",
  "/api/whatsapp/webhook",
  "/api/wecom/commands",
  "/api/email/track",
  "/api/integrations/webhooks",
  "/api/integrations/oauth/callback",
  "/api/integrations/runner-agent",
  "/api/mcp",
  "/api/mcp/tools"
];

function prefixMatches(pathName: string, prefix: string): boolean {
  return pathName === prefix || pathName.startsWith(`${prefix}/`);
}

export function isRoleGatePublicPath(pathName: string): boolean {
  const normalized = pathName.toLowerCase();
  // /api/mcp/keys 是网页会话接口，不在豁免内（/api/mcp 协议端点才豁免）
  if (prefixMatches(normalized, "/api/mcp/keys")) return false;
  return ROLE_GATE_PUBLIC_PREFIXES.some((prefix) => prefixMatches(normalized, prefix));
}

export interface RoleGateDecision {
  allowed: boolean;
  /** 命中的规则；无规则命中 = 本闸不拦（仍有 requireAuth 与权限码闸） */
  rule?: RoleGateRule;
  publicPath: boolean;
}

/** 纯函数判定，供专项测试直接断言映射表。 */
export function evaluateRoleGate(method: string, rawPath: string, role: string | undefined): RoleGateDecision {
  const pathName = rawPath.split("?")[0].toLowerCase().replace(/\/+$/u, "") || "/";
  if (!pathName.startsWith("/api/") && pathName !== "/api") {
    return { allowed: true, publicPath: true };
  }
  if (isRoleGatePublicPath(pathName)) return { allowed: true, publicPath: true };
  const upperMethod = method.toUpperCase();
  // 审批流程 resolve 是只读式 POST（查该走哪条流程），与 GET 同口径
  const effectiveMethod = upperMethod === "POST" && pathName === "/api/v1/approval-workflows/resolve"
    ? "POST_RESOLVE"
    : upperMethod;
  const rule = ROLE_GATE_RULES.find((candidate) =>
    prefixMatches(pathName, candidate.prefix)
    && (!candidate.suffix || pathName.endsWith(candidate.suffix))
    && (!candidate.methods || candidate.methods.includes(effectiveMethod))
    && (!candidate.exceptMethods || !candidate.exceptMethods.includes(effectiveMethod)));
  if (!rule) return { allowed: true, publicPath: false };
  return { allowed: Boolean(role && rule.roles.includes(role as GateRole)), rule, publicPath: false };
}

/**
 * Express 中间件：在 server.ts 路由注册前挂载。
 * 命中规则时先 requireAuth 拿到真实角色（API 密钥/插件令牌同样按主人角色判定），
 * 角色不在名单内直接 403；公开路径与无规则路径直接放行给后续守卫。
 */
export function roleGateMiddleware(req: Request, res: Response, next: NextFunction) {
  const decision = evaluateRoleGate(req.method, req.originalUrl || req.url || "", req.user?.role);
  if (decision.publicPath || !decision.rule) {
    next();
    return;
  }
  if (req.user) {
    if (decision.allowed) { next(); return; }
    res.status(403).json({ message: "当前账号角色无权访问该功能", roleGate: decision.rule.note });
    return;
  }
  void requireAuth(req, res, () => {
    const checked = evaluateRoleGate(req.method, req.originalUrl || req.url || "", req.user?.role);
    if (checked.allowed) { next(); return; }
    res.status(403).json({ message: "当前账号角色无权访问该功能", roleGate: decision.rule?.note });
  });
}

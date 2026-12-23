/**
 * 系统日志（操作审计）统一写入入口。
 *
 * 背景（2026-12-11 全站巡检）：系统日志页长期 0 条——store.logs 只有
 * AI 背调、获客批次和 POST /api/tools/logs 三个写入方，登录、备份、
 * 权限变更这些关键操作从来没写过。以后关键操作一律走这里：
 * 登录成功/失败、备份创建/下载/删除、成员与权限变更。
 * 2026-12-14 补齐覆盖：文件（上传/下载/删除/分享/版本/归属）、导出
 * （客户/订单/报表/单据/报关/题库）、客户公池（释放/领取）、审批
 * （通用审批流/集成审批/外联批次/资质审核，单据三方审批原已覆盖）、
 * 搜客（项目/策略/运行/超级搜索/数据源配置/自动搜客）。只记成功动作，
 * 不记预览/列表等高频只读，避免刷屏把关键动作淹没。
 *
 * 铁律：日志不记密钥/密码/令牌。message 与 meta 入库前统一脱敏，
 * 调用方也不要把凭证传进来。
 */
import { randomIdSuffix } from "./ids.js";
import type { LogCategory, LogEntry, LogLevel } from "./types.js";

export interface AuditLogStore {
  logs: LogEntry[];
  persistLogs(): Promise<void>;
}

const MAX_LOG_ENTRIES = 10_000;

const SECRET_PATTERN = /((?:password|passwd|pwd|token|secret|api[-_]?key|authorization|cookie|credential)\s*[:=]\s*)\S+/giu;

export function redactAuditText(value: string, max = 800): string {
  return value.replace(SECRET_PATTERN, "$1[已脱敏]").slice(0, max);
}

function redactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (/password|passwd|pwd|token|secret|api[-_]?key|authorization|cookie|credential/iu.test(key)) {
      out[key] = "[已脱敏]";
    } else if (typeof value === "string") {
      out[key] = redactAuditText(value);
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else if ((key === "before" || key === "after") && value && typeof value === "object" && !Array.isArray(value)) {
      const inner: Record<string, unknown> = {};
      for (const [k2, v2] of Object.entries(value as Record<string, unknown>).slice(0, 20)) {
        // 权限加减清单可能很长，给足长度，别把关键信息截没。
        inner[k2] = /password|token|secret|credential/iu.test(k2) ? "[已脱敏]"
          : typeof v2 === "string" ? redactAuditText(v2, 4000) : (typeof v2 === "number" || typeof v2 === "boolean" || v2 === null ? v2 : "[略]");
      }
      out[key] = inner;
    } else {
      // 复杂对象不进审计日志，避免把业务原文/凭证整包带进来。
      out[key] = "[略]";
    }
  }
  return out;
}

export interface AuditLogInput {
  level?: LogLevel;
  category: LogCategory;
  action: string;
  message: string;
  actorId: string;
  actorName: string;
  teamId: string;
  meta?: Record<string, unknown>;
}

/**
 * 写一条审计日志并落库。落库失败只记服务端日志、不抛给调用方：
 * 审计写失败不能把登录/备份等主操作打挂，但也不能假装写成功——
 * 返回是否落库成功，测试用它验证「落库可查」。
 */
export async function appendAuditLog(store: AuditLogStore, input: AuditLogInput): Promise<boolean> {
  const entry: LogEntry = {
    id: `log_${Date.now()}_${randomIdSuffix()}`,
    level: input.level || "info",
    category: input.category,
    action: input.action.slice(0, 60),
    message: redactAuditText(input.message),
    actorId: input.actorId,
    actorName: input.actorName,
    meta: redactMeta(input.meta || {}),
    createdAt: new Date().toISOString(),
    ownerId: input.actorId,
    teamId: input.teamId
  };
  store.logs.unshift(entry);
  if (store.logs.length > MAX_LOG_ENTRIES) store.logs.length = MAX_LOG_ENTRIES;
  try {
    await store.persistLogs();
    return true;
  } catch (error) {
    console.error("[audit-log] 日志落库失败:", error);
    return false;
  }
}

/** 主要业务操作留痕（商机阶段/单据审批/客户线索增删/对接配置等）。
 *  fire-and-forget：不阻塞主操作，脱敏由 appendAuditLog 统一做。 */
export function auditOp(
  store: AuditLogStore,
  user: { id: string; name: string; teamId: string },
  action: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  void appendAuditLog(store, {
    category: "system", action, message, meta,
    actorId: user.id, actorName: user.name, teamId: user.teamId,
  }).catch(() => undefined);
}

/**
 * 可等待版审计写入（审批流程 / Skill 等配置类动作，2026-12-14）。
 * 口径：主操作已经落库成功后才记审计；审计落库失败不回滚主操作、
 * 不把成功响应改成报错（否则调用方重试会重复执行），但绝不假成功——
 * 返回是否落库，接口把 auditLogged 带回响应，失败同时记服务端日志
 * （appendAuditLog 内 console.error），管理员可据此发现审计缺口。
 */
export async function auditOpLogged(
  store: AuditLogStore,
  user: { id: string; name: string; teamId: string },
  action: string,
  message: string,
  meta?: Record<string, unknown>,
  level?: LogLevel,
): Promise<boolean> {
  return appendAuditLog(store, {
    level, category: "system", action, message, meta,
    actorId: user.id, actorName: user.name, teamId: user.teamId,
  });
}

/** 系统日志详情推导：业务分类/敏感动作/对象链接/变更前后/原因建议。
 *  存量日志只有 action+message+meta，读时推导，不改历史数据。 */
export type BusinessCategory = "auth" | "permission" | "customer" | "deal" | "document" | "approval" | "shipment" | "backup" | "integration" | "file" | "export" | "prospect" | "skill" | "system";
export const BUSINESS_CATEGORY_LABEL: Record<BusinessCategory, string> = {
  auth: "账号与登录", permission: "权限与成员", customer: "客户与线索", deal: "商机与订单",
  document: "单据与审批", approval: "审批流程", shipment: "发货物流", backup: "数据备份", integration: "对接集成",
  file: "文件与分享", export: "数据导出", prospect: "搜客获客", skill: "智能体技能", system: "系统其他",
};
const SENSITIVE_RE = /delete|删除|disable|停用|backup_download|下载备份|login_failed|登录失败|permission|权限|iam_|member_reject|驳回|export|导出|restore|恢复|reset|重置|分享|share|公池|领取|释放|claim|release|下载|download|转移归属|合规保留|数据源配置|存储设置|发布|上架|下架|归档|校验失败|冻结放行/iu;
/**
 * 业务分类推导（2026-12-14 死分类核对）：每个分类都必须有真实写入方，
 * 顺序即优先级，改顺序前先想清串类。核对结论：
 * - shipment 此前零写入方（发货单新建/删除/同步从不记日志）= 死分类，
 *   已在 routes/tools.ts 发货单动作补审计救活，不删筛选入口。
 * - prospect_outreach_batch_approved 的文案「发信批次已冻结放行」不含
 *   搜客字样，此前落进 system；prospect 判定补 发信批次/外联。
 * - 线索转化带商机时文案含「商机」，此前串到 deal；转化先于商机判定。
 * - 创建导入任务此前落 system、客户导入落 customer，同类动作两个去处；
 *   导入统一归 customer（搜客导入含「搜客」仍先归 prospect）。
 * - 新建租户此前落 system，归 permission；AI 背调归 customer。
 * - 单据判定旧写法 /PI|CI/ 无词界，含 api 的文案会被误判成单据；
 *   改为单据号形态 \b(PI|CI|PL)-。
 * - skill 为新增分类：智能体技能此前完全没审计，补写入后单列一类，
 *   不塞进 system 让筛选查不到。
 * 新增审计动作时：文案里带上所属分类关键词，或在这里补判定，
 * 并在 log-deadcat-audit-20261214-test.ts 的分类表里加一行。
 */
export function businessCategoryOf(e: LogEntry): BusinessCategory {
  const a = `${e.action} ${e.message}`;
  if (/backup|备份/iu.test(a)) return "backup";
  // Skill 先于导出/文件：领取 Skill 下载链接不该被下载/文件类抢走。
  if (/skill|技能/iu.test(a)) return "skill";
  if (/member_|iam_|权限|成员|角色|租户/iu.test(a)) return "permission";
  if (/login|登录|mfa|二次验证/iu.test(a) || e.category === "auth") return "auth";
  // 导出先于客户/订单/单据判定：导出了什么比导的是哪类数据更关键。
  if (/导出|export/iu.test(a)) return "export";
  if (/搜客|获客|超级搜索|数据源|自动搜客|候选转|资质审核|外联|发信批次|prospect_outreach/iu.test(a)) return "prospect";
  if (/文件|分享|存储|回收站/iu.test(a)) return "file";
  if (/审批流程|审批申请|审批任务|集成审批|工具审批|审批加签/iu.test(a)) return "approval";
  if (/单据|审批|\b(?:PI|CI|PL)-/iu.test(a)) return "document";
  if (/发货|物流|运单/iu.test(a) || e.category === "shipment") return "shipment";
  // 线索转化即使顺带建了商机，本质仍是客户与线索流转。
  if (/线索转化|转化为客户/iu.test(a)) return "customer";
  if (/商机|订单|成交|产品/iu.test(a)) return "deal";
  if (/客户|线索|竞争公司|供应商|考试|题目|导入|背调|ai_background_research/iu.test(a)) return "customer";
  if (/对接|集成|exchange|api|密钥/iu.test(a)) return "integration";
  if (e.category === "product") return "deal";
  return "system";
}
const OBJECT_ROUTE: Record<BusinessCategory, string> = {
  auth: "#/members", permission: "#/ui-access", customer: "#/customers", deal: "#/deals",
  document: "#/documents", approval: "#/approvals", shipment: "#/shipments", backup: "#/db-maintenance", integration: "#/exchange",
  file: "#/files", export: "#/logs", prospect: "#/lead-finder", skill: "#/agent-skills", system: "#/logs",
};
/** 敏感动作判定（enrich 前的廉价过滤与 enrichLog 共用同一口径）。 */
export function isSensitiveLog(e: LogEntry): boolean {
  return SENSITIVE_RE.test(`${e.action} ${e.message}`) || e.level === "error";
}

export function enrichLog(e: LogEntry) {
  const meta = (e.meta || {}) as Record<string, unknown>;
  const bc = businessCategoryOf(e);
  const sensitive = isSensitiveLog(e);
  const quoted = /「([^」]+)」/u.exec(e.message || "")?.[1] || "";
  // 存量 iam_* 日志对象不能露技术名，给人话（新日志带 objectLabel=角色/成员名）。
  const IAM_ACTION_LABEL: Record<string, string> = {
    iam_role_permissions_replace: "角色权限", iam_role_update: "角色资料", iam_role_create: "新建角色",
    iam_role_clone: "复制角色", iam_role_disable: "停用角色", iam_role_delete: "删除角色", iam_member_roles_replace: "成员角色",
    iam_member_grants_create: "成员临时授权", iam_member_grants_revoke: "撤销临时授权",
    iam_member_create: "新建成员", iam_member_update: "成员资料", iam_member_delete: "删除成员",
    iam_organization_create: "组织节点", iam_organization_update: "组织节点", iam_organization_assign: "成员组织归属",
  };
  // 存量日志没带 objectHref/objectLabel：从内容解析对象标识生成 ?q= 定位链接，
  // 目标页接参预填筛选+高亮（客户名「…」/单据号 PI-/CI-/PL-…），不再只跳列表页。
  const docNumber = bc === "document"
    ? /\b((?:PI|CI|PL)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\b/iu.exec(e.message || "")?.[1]?.toUpperCase() || ""
    : "";
  const stockQuery = docNumber || quoted;
  const stockRoute = /审批流程/u.test(`${e.action} ${e.message}`) ? "#/approval-workflows"
    : /线索/u.test(`${e.action} ${e.message}`) ? "#/leads"
    : /竞争公司/u.test(`${e.action} ${e.message}`) ? "#/competitors"
    : /商机/u.test(`${e.action} ${e.message}`) ? "#/deals"
    : /对接/u.test(`${e.action} ${e.message}`) ? "#/exchange"
    : OBJECT_ROUTE[bc];
  const objLabel = String(meta.objectLabel || docNumber || quoted || IAM_ACTION_LABEL[e.action] || e.action || "—");
  const objHref = typeof meta.objectHref === "string" && meta.objectHref.startsWith("#/")
    ? meta.objectHref
    : stockQuery && ["customer", "deal", "document", "integration"].includes(bc)
      ? `${stockRoute}?q=${encodeURIComponent(stockQuery)}`
      // 审批流程的配置在审批设置页，不在审批待办页；存量日志也要定位对。
      : /审批流程/u.test(`${e.action} ${e.message}`) ? "#/approval-workflows"
      : OBJECT_ROUTE[bc];
  const changes: Array<{ field: string; before: string; after: string }> = [];
  const before = meta.before, after = meta.after;
  if ((before && typeof before === "object") || (after && typeof after === "object")) {
    const bObj = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
    const aObj = (after && typeof after === "object" ? after : {}) as Record<string, unknown>;
    for (const k of new Set([...Object.keys(bObj), ...Object.keys(aObj)])) {
      const b = String(bObj[k] ?? "—"), a2 = String(aObj[k] ?? "—");
      if (b !== a2) changes.push({ field: k, before: b, after: a2 });
    }
  } else if (meta.from !== undefined || meta.to !== undefined) {
    changes.push({ field: String(meta.field || "状态"), before: String(meta.from ?? "—"), after: String(meta.to ?? "—") });
  } else {
    const m = /([^\s「」→]+)\s*→\s*([^\s，。]+)/u.exec(e.message || "");
    if (m) changes.push({ field: "状态/阶段", before: m[1], after: m[2] });
  }
  const reason = String(meta.reason || meta.note || (/[:：](.+)$/u.exec(e.message || "")?.[1] || "")).trim();
  const suggestion = sensitive
    ? (bc === "auth" ? "核对是否本人操作；不是本人请立即改密码并检查成员列表。"
      : bc === "backup" ? "确认备份文件去向，下载后妥善保管，不要外传。"
      : bc === "permission" ? "确认变更符合预期，必要时在成员授权里复核生效范围。"
      : bc === "export" ? "确认导出范围与去向，导出文件含客户/订单数据，不要外传。"
      : bc === "file" ? "确认文件去向；分享链接可在文件中心撤销，误删可在回收站/备份中恢复。"
      : bc === "customer" ? "确认公池流转符合预期；领取后客户归领取人跟进。"
      : bc === "skill" ? "确认 Skill 上架/下架符合预期；下架后团队成员将看不到该技能，下载链接与提取码不要外传。"
      : bc === "approval" ? "确认审批流程发布/停用符合预期；发布后新申请将按新流程走，校验失败请到审批设置修正节点。"
      : bc === "shipment" ? "确认发货单变更符合预期；删除发货单会回退关联订单的发货进度。"
      : "确认是本人有意操作；误删可在回收站/备份中恢复。")
    : "无需处理，留痕备查。";
  return { ...e, businessCategory: bc, businessCategoryLabel: BUSINESS_CATEGORY_LABEL[bc], sensitive,
    sensitiveReason: sensitive ? "涉及删除/权限/备份/导出/分享/公池/发布/下架/登录失败等敏感动作" : "",
    object: { label: objLabel, href: objHref }, changes, reason, suggestion };
}

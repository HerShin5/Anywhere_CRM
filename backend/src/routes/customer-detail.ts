/**
 * 优化第二批·后端：客户详情聚合 / 保存视图 / 全局搜索（2026-12-11）。
 *
 * 权限口径（不新造宽松口径，全部复用既有判定）：
 * - 客户可见性 = customer.read 数据范围（与 GET /api/customers 同闸：
 *   sales 本人、manager 团队、finance/admin 全公司、super_admin 本团队全部），
 *   无权一律 404 不泄露存在性；公池客户详情同样 404（先领取再看，
 *   避免前负责人的跟进/通信随公池暴露）。
 * - 子资源各按自己的权限码数据范围过滤：商机 deal.read（finance 无此码，
 *   商机摘要与商机动态为空）、订单 order.read、邮件 communication.read。
 * - WhatsApp 落库消息沿用既有 findWhatsAppCustomer 口径：只有客户负责人
 *   本人能看（主管/管理员/超管也不放宽，号码本身在 customerWithPipeline
 *   里同样只给负责人）；响应 meta.whatsappIncluded 明示是否包含，
 *   插件实时消息前端另调 GET /api/whatsapp/customers/:id/messages 合并。
 * - finance 的 timeline 只给订单/回款/提成动态，不含跟进/邮件/WhatsApp/
 *   商机；customer 对象里也剥掉 activities/pendingIntelligence。
 * - 提成记录沿用 commission.ts 的 visibleSalesRecords 口径：
 *   sales 只看自己名下，manager/finance/admin/super 看本团队。
 * - 保存视图按 userId 隔离，只能看/删自己的；落库走
 *   module_state_records collection='saved_views' write-through。
 * - 全局搜索逐组按上述口径过滤；files 复用文件中心 queryFiles 的
 *   scope（本人+团队可见，管理员本团队全部），与 GET /api/files 一致。
 */
import type { Express } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, hasIamScope, requireAuth } from "../auth.js";
import { clampScopesToRoleCeiling } from "../iam/iam-foundation.js";
import { isPublicCustomer } from "../customer-public-pool.js";
import { getFileRepository } from "../file-storage.js";
import {
  deleteModuleRecord,
  persistModuleRecord,
  registerModuleStateLoader
} from "../module-state-persistence.js";
import { getStore } from "../store.js";
import type { SessionUser } from "../types.js";
import { asyncRoute, customerWithPipeline, fileIsAdmin } from "../server-core.js";

type OwnerChecker = (ownerId: string, teamId: string) => boolean;

/**
 * 按权限码解析数据范围，返回 canSeeOwner 判定函数。
 * 解析方式与 server-core 的 enforceIamTenantPermission 完全一致：
 * MySQL 档走 resolveIamDataScope（组织子树等真实范围），内存档按
 * iamPermissions 快照裁剪到角色天花板后展开（org 范围 = 本团队 active 成员）。
 * 没有该权限码直接全拒（finance 的 lead.read/deal.read 即如此）。
 */
async function scopeChecker(user: SessionUser, permissionCode: string): Promise<OwnerChecker> {
  if (!hasIamPermission(user, permissionCode)) return () => false;
  if (user.role === "super_admin" && user.teamId) {
    return (ownerId, teamId) => canSeeOwner(user, ownerId, teamId);
  }
  const store = getStore();
  let dataScope: { tenantWide: boolean; ownerIds: string[] };
  if (store.resolveIamDataScope) {
    dataScope = await store.resolveIamDataScope(user, permissionCode);
  } else {
    const scopes = clampScopesToRoleCeiling(user.role, permissionCode, user.iamPermissions?.[permissionCode] || []);
    const organizationWide = scopes.includes("org_unit") || scopes.includes("org_subtree");
    dataScope = {
      tenantWide: scopes.includes("tenant"),
      ownerIds: organizationWide
        ? store.users.filter((item) => item.teamId === user.teamId && item.status === "active").map((item) => item.id)
        : scopes.includes("self") ? [user.id] : []
    };
  }
  const scopedUser: SessionUser = { ...user, iamDataScope: { permissionCode, ...dataScope } };
  return (ownerId, teamId) => canSeeOwner(scopedUser, ownerId, teamId);
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function sumByCurrency<T>(
  rows: T[],
  pick: (row: T) => { amount: number; currency: string }
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) {
    const { amount, currency } = pick(row);
    const key = currency || "USD";
    result[key] = round2((result[key] || 0) + (Number(amount) || 0));
  }
  return result;
}

interface TimelineItem {
  id: string;
  type: "activity" | "email" | "whatsapp" | "deal" | "order" | "payment" | "commission";
  title: string;
  content: string;
  at: string;
  direction?: "inbound" | "outbound";
  meta?: Record<string, unknown>;
}

const ACTIVITY_LABELS: Record<string, string> = {
  call: "电话跟进",
  email: "邮件跟进",
  whatsapp: "WhatsApp 跟进",
  wechat: "微信跟进",
  meeting: "会议跟进",
  note: "跟进备注"
};

// ---------------------------------------------------------------------------
// 保存视图（module_state_records: saved_views）
// ---------------------------------------------------------------------------

export interface SavedView {
  id: string;
  userId: string;
  teamId: string;
  name: string;
  scope: "customers" | "leads";
  filters: Record<string, string | boolean | string[]>;
  createdAt: string;
}

const SAVED_VIEWS_COLLECTION = "saved_views";
const SAVED_VIEWS_LIMIT_PER_SCOPE = 20;
const savedViews = new Map<string, SavedView>();

registerModuleStateLoader("saved-views", async (load) => {
  for (const record of await load(SAVED_VIEWS_COLLECTION)) {
    const view = record.payload as unknown as SavedView;
    if (!view?.id || !view.userId || (view.scope !== "customers" && view.scope !== "leads")) continue;
    savedViews.set(view.id, {
      id: view.id,
      userId: view.userId,
      teamId: view.teamId || record.teamId || "",
      name: String(view.name || ""),
      scope: view.scope,
      filters: (view.filters && typeof view.filters === "object" && !Array.isArray(view.filters))
        ? view.filters as SavedView["filters"]
        : {},
      createdAt: String(view.createdAt || "")
    });
  }
});

/** 测试用：清空内存中的保存视图（落库往返测试靠假 pool 重新灌回）。 */
export function clearSavedViewsForTest(): void {
  savedViews.clear();
}

function publicSavedView(view: SavedView) {
  return {
    id: view.id,
    name: view.name,
    scope: view.scope,
    filters: view.filters,
    createdAt: view.createdAt
  };
}

/**
 * filters 白名单：只收列表页真实用到的筛选字段，字符串限长 100，
 * 字符串数组（tags 等）最多 20 项、每项限长 50，布尔只收真布尔。
 * 未知字段/嵌套对象/超限一律 400，不存任意大对象。
 */
const SAVED_VIEW_FILTER_KEYS = new Set([
  "scope", "tab", "keyword", "status", "stage", "grade", "country",
  "source", "ownerId", "sort", "lifecycleStatus", "tags", "onlyMine"
]);

const savedViewFiltersSchema = z.record(
  z.string(),
  z.union([
    z.string().max(100),
    z.boolean(),
    z.array(z.string().max(50)).max(20)
  ])
).superRefine((filters, context) => {
  for (const key of Object.keys(filters)) {
    if (!SAVED_VIEW_FILTER_KEYS.has(key)) {
      context.addIssue({ code: "custom", message: `filters 不支持字段 ${key}` });
    }
  }
});

const savedViewCreateSchema = z.object({
  name: z.string().trim().min(1).max(40),
  scope: z.enum(["customers", "leads"]),
  filters: savedViewFiltersSchema.default({})
});

function savedViewScopePermission(scope: "customers" | "leads"): string {
  return scope === "leads" ? "lead.read" : "customer.read";
}

// ---------------------------------------------------------------------------
// 路由注册
// ---------------------------------------------------------------------------

export function registerCustomerDetailRoutes(app: Express) {
  // ---- 1) 客户详情聚合 ----
  app.get("/api/customers/:id/detail", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const customer = store.customers.find((item) => item.id === req.params.id);
    const canSeeCustomer = await scopeChecker(user, "customer.read");
    if (!customer || isPublicCustomer(customer) || !canSeeCustomer(customer.ownerId, customer.teamId)) {
      res.status(404).json({ message: "客户不存在" });
      return;
    }
    const isFinance = user.role === "finance";
    const [canSeeDeal, canSeeOrder, canSeeCommunication] = await Promise.all([
      scopeChecker(user, "deal.read"),
      scopeChecker(user, "order.read"),
      scopeChecker(user, "communication.read")
    ]);

    // 商机（finance 无 deal.read -> 空）
    const deals = store.deals
      .filter((deal) => deal.customerId === customer.id && canSeeDeal(deal.ownerId, deal.teamId))
      .sort((a, b) => String(b.stageChangedAt || "").localeCompare(String(a.stageChangedAt || "")));
    const activeDeals = deals.filter((deal) => !deal.archivedAt && deal.stage !== "成交" && deal.stage !== "丢单");
    const wonDeals = deals.filter((deal) => deal.stage === "成交");

    // 订单
    const orders = store.orders
      .filter((order) => order.customerId === customer.id && canSeeOrder(order.ownerId, order.teamId))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    const visibleOrderIds = new Set(orders.map((order) => order.id));

    // 提成：customerId 命中，或老记录只有客户名时按公司名/全名匹配（同团队内）；
    // 归属可见性沿用 commission.ts 口径（sales 本人、其余本团队）。
    const canReviewCommission = hasIamScope(user, "commission.read", ["org_subtree", "tenant"])
      || hasIamPermission(user, "commission.manage");
    const customerNames = new Set([customer.company, customer.companyFullName || ""].filter(Boolean));
    const commissionRecords = store.monthlySalesRecords
      .filter((record) => {
        if (record.teamId !== customer.teamId || record.teamId !== user.teamId) return false;
        const matched = record.customerId
          ? record.customerId === customer.id
          : customerNames.has(record.customerName);
        if (!matched) return false;
        return canReviewCommission
          ? store.users.some((item) => item.id === record.ownerId && item.teamId === user.teamId)
          : record.ownerId === user.id;
      })
      .sort((a, b) => String(b.basisDate || b.createdAt || "").localeCompare(String(a.basisDate || a.createdAt || "")));

    // ---- timeline ----
    const timeline: TimelineItem[] = [];
    const whatsappIncluded = !isFinance && customer.ownerId === user.id;

    if (!isFinance) {
      for (const activity of store.customerActivities) {
        if (activity.customerId !== customer.id) continue;
        timeline.push({
          id: `activity:${activity.id}`,
          type: "activity",
          title: ACTIVITY_LABELS[activity.type] || "跟进记录",
          content: activity.content || "",
          at: activity.createdAt,
          meta: {
            activityId: activity.id,
            activityType: activity.type,
            operatorId: activity.operatorId,
            operatorName: store.users.find((item) => item.id === activity.operatorId)?.name || "",
            nextReminder: activity.nextReminder || ""
          }
        });
      }
      for (const log of store.outboundEmailLogs) {
        if (log.entityType !== "customer" || log.entityId !== customer.id) continue;
        if (!canSeeCommunication(log.ownerId, log.teamId)) continue;
        timeline.push({
          id: `email:${log.id}`,
          type: "email",
          title: log.subject || "（无主题邮件）",
          content: `发送至 ${log.to || ""}`,
          at: log.sentAt || log.createdAt,
          direction: "outbound",
          meta: {
            messageId: log.messageId || "",
            to: log.to || "",
            dispatchStatus: log.dispatchStatus || "",
            openCount: log.openCount || 0,
            clickCount: log.clickCount || 0,
            repliedAt: log.repliedAt || ""
          }
        });
      }
      if (whatsappIncluded) {
        for (const message of store.whatsappMessages) {
          if (message.customerId !== customer.id) continue;
          timeline.push({
            id: `whatsapp:${message.id}`,
            type: "whatsapp",
            title: message.direction === "inbound" ? "WhatsApp 收到" : "WhatsApp 发出",
            content: message.contentTranslated || message.content || "",
            at: message.createdAt,
            direction: message.direction,
            meta: { status: message.status || "", hasMedia: Boolean(message.mediaUrl) }
          });
        }
      }
      const visibleDealIds = new Set(deals.map((deal) => deal.id));
      for (const event of store.dealEvents) {
        if (!visibleDealIds.has(event.dealId)) continue;
        const deal = deals.find((item) => item.id === event.dealId);
        timeline.push({
          id: `deal:${event.id}`,
          type: "deal",
          title: `商机动态 · ${deal?.title || ""}`,
          content: event.content || "",
          at: event.createdAt,
          meta: {
            dealId: event.dealId,
            eventType: event.type,
            fromStage: event.fromStage || "",
            toStage: event.toStage || ""
          }
        });
      }
    }

    // 订单/回款/提成动态：finance 也可见（其 timeline 只有这三类）
    for (const event of store.orderEvents) {
      if (!visibleOrderIds.has(event.orderId)) continue;
      const order = orders.find((item) => item.id === event.orderId);
      timeline.push({
        id: `order:${event.id}`,
        type: "order",
        title: `订单动态 · ${order?.orderNo || ""}`,
        content: event.content || "",
        at: event.createdAt,
        meta: { orderId: event.orderId, eventType: event.type, toStatus: event.toStatus || "" }
      });
    }
    for (const payment of store.paymentRecords) {
      if (!visibleOrderIds.has(payment.orderId)) continue;
      const order = orders.find((item) => item.id === payment.orderId);
      timeline.push({
        id: `payment:${payment.id}`,
        type: "payment",
        title: `回款 · ${order?.orderNo || ""}`,
        content: `${payment.amount} ${payment.currency}${payment.note ? ` · ${payment.note}` : ""}`,
        at: payment.receivedAt || payment.createdAt,
        direction: "inbound",
        meta: { orderId: payment.orderId, kind: payment.kind, amount: payment.amount, currency: payment.currency }
      });
    }
    for (const record of commissionRecords) {
      timeline.push({
        id: `commission:${record.id}`,
        type: "commission",
        title: `提成记录 · ${record.month}`,
        content: `${record.productName || ""} 销售额 ${record.salesAmount} ${record.currency}（${record.status}）`,
        at: record.basisDate || record.createdAt,
        meta: { recordId: record.id, status: record.status, ownerId: record.ownerId }
      });
    }

    timeline.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    const timelineLimit = Math.min(200, Math.max(1, Number(req.query.timelineLimit) || 100));

    const customerView = customerWithPipeline(customer, user) as Record<string, unknown>;
    if (isFinance) {
      // 财务只查单：跟进记录与客户情报不随详情暴露（timeline 同口径）。
      delete customerView.activities;
      delete customerView.pendingIntelligence;
      delete customerView.pendingIntelligenceCount;
    }

    res.json({
      customer: customerView,
      timeline: timeline.slice(0, timelineLimit),
      deals: {
        items: deals.map((deal) => ({
          id: deal.id,
          title: deal.title,
          stage: deal.stage,
          amount: deal.amount,
          currency: deal.currency,
          product: deal.product,
          nextAction: deal.nextAction,
          nextActionAt: deal.nextActionAt,
          expectedCloseAt: deal.expectedCloseAt,
          archivedAt: deal.archivedAt || "",
          orderId: deal.orderId || ""
        })),
        summary: {
          count: deals.length,
          activeCount: activeDeals.length,
          wonCount: wonDeals.length,
          activeAmountByCurrency: sumByCurrency(activeDeals, (deal) => deal),
          wonAmountByCurrency: sumByCurrency(wonDeals, (deal) => deal)
        }
      },
      orders: {
        items: orders.map((order) => ({
          id: order.id,
          orderNo: order.orderNo,
          companyOrderNo: order.companyOrderNo,
          status: order.status,
          amount: order.amount,
          currency: order.currency,
          createdAt: order.createdAt,
          expectedShipAt: order.expectedShipAt,
          shippedAt: order.shippedAt,
          completedAt: order.completedAt
        })),
        summary: {
          count: orders.length,
          activeCount: orders.filter((order) => !["completed", "cancelled", "delivered"].includes(order.status)).length,
          amountByCurrency: sumByCurrency(orders.filter((order) => order.status !== "cancelled"), (order) => order)
        }
      },
      commission: {
        items: commissionRecords.map((record) => ({
          id: record.id,
          month: record.month,
          ownerId: record.ownerId,
          ownerName: store.users.find((item) => item.id === record.ownerId)?.name || "",
          customerName: record.customerName,
          productName: record.productName,
          salesAmount: record.salesAmount,
          currency: record.currency,
          settlementAmount: record.settlementAmount,
          settlementCurrency: record.settlementCurrency,
          status: record.status,
          basisDate: record.basisDate
        })),
        summary: {
          count: commissionRecords.length,
          salesAmountByCurrency: sumByCurrency(commissionRecords, (record) => ({
            amount: record.salesAmount,
            currency: record.currency
          })),
          settlementAmountByCurrency: sumByCurrency(commissionRecords, (record) => ({
            amount: record.settlementAmount,
            currency: record.settlementCurrency
          })),
          byStatus: commissionRecords.reduce<Record<string, number>>((acc, record) => {
            acc[record.status] = (acc[record.status] || 0) + 1;
            return acc;
          }, {})
        }
      },
      meta: {
        // WhatsApp 只含已落库消息；插件实时消息前端另调
        // GET /api/whatsapp/customers/:customerId/messages 合并（仅负责人）。
        whatsappIncluded,
        whatsappSource: "stored",
        timelineTotal: timeline.length,
        timelineLimit,
        financeView: isFinance
      }
    });
  }));

  // ---- 2) 保存视图 CRUD（按 userId 隔离） ----
  app.get("/api/saved-views", requireAuth, (req, res) => {
    const scopeParam = String(req.query.scope || "");
    if (scopeParam && scopeParam !== "customers" && scopeParam !== "leads") {
      res.status(400).json({ message: "scope 只能是 customers 或 leads" });
      return;
    }
    if (scopeParam && !hasIamPermission(req.user, savedViewScopePermission(scopeParam as "customers" | "leads"))) {
      res.status(403).json({ message: "当前账号没有该范围的查看权限" });
      return;
    }
    const views = [...savedViews.values()]
      .filter((view) => view.userId === req.user!.id && (!scopeParam || view.scope === scopeParam))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(publicSavedView);
    res.json({ views });
  });

  app.post("/api/saved-views", requireAuth, (req, res) => {
    const parsed = savedViewCreateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ message: "保存视图参数不合法", issues: parsed.error.issues });
      return;
    }
    const { name, scope, filters } = parsed.data;
    if (!hasIamPermission(req.user, savedViewScopePermission(scope))) {
      res.status(403).json({ message: "当前账号没有该范围的查看权限" });
      return;
    }
    const mine = [...savedViews.values()].filter(
      (view) => view.userId === req.user!.id && view.scope === scope
    );
    if (mine.some((view) => view.name.toLowerCase() === name.toLowerCase())) {
      res.status(409).json({ message: "同名保存视图已存在，请换个名字" });
      return;
    }
    if (mine.length >= SAVED_VIEWS_LIMIT_PER_SCOPE) {
      res.status(409).json({ message: `每个范围最多保存 ${SAVED_VIEWS_LIMIT_PER_SCOPE} 个视图，请先删除不用的` });
      return;
    }
    const view: SavedView = {
      id: `sv_${randomUUID()}`,
      userId: req.user!.id,
      teamId: req.user!.teamId,
      name,
      scope,
      filters,
      createdAt: new Date().toISOString()
    };
    savedViews.set(view.id, view);
    persistModuleRecord(SAVED_VIEWS_COLLECTION, view.id, view.teamId,
      view as unknown as Record<string, unknown>);
    res.status(201).json({ view: publicSavedView(view) });
  });

  app.delete("/api/saved-views/:id", requireAuth, (req, res) => {
    const view = savedViews.get(req.params.id);
    // 别人的视图与不存在同口径 404，不泄露存在性。
    if (!view || view.userId !== req.user!.id) {
      res.status(404).json({ message: "保存视图不存在" });
      return;
    }
    savedViews.delete(view.id);
    deleteModuleRecord(SAVED_VIEWS_COLLECTION, view.id);
    res.json({ ok: true, id: view.id, deleted: true });
  });

  // ---- 3) 全局搜索 ----
  app.get("/api/global-search", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const q = String(req.query.q || "").trim().slice(0, 60);
    const empty = { q, customers: [], leads: [], deals: [], orders: [], files: [] };
    if (!q) {
      res.json(empty);
      return;
    }
    const needle = q.toLowerCase();
    const matches = (...fields: Array<string | undefined>) =>
      fields.some((field) => (field || "").toLowerCase().includes(needle));
    const rank = (title: string, subtitle: string) => {
      const t = title.toLowerCase();
      if (t === needle) return 0;
      if (t.startsWith(needle)) return 1;
      if (t.includes(needle)) return 2;
      if (subtitle.toLowerCase().includes(needle)) return 3;
      return 4;
    };
    interface SearchItem { id: string; title: string; subtitle: string; path: string }
    const finish = (items: SearchItem[]) => items
      .sort((a, b) => rank(a.title, a.subtitle) - rank(b.title, b.subtitle) || a.title.localeCompare(b.title))
      .slice(0, 8);

    const [canSeeCustomer, canSeeLead, canSeeDeal, canSeeOrder] = await Promise.all([
      scopeChecker(user, "customer.read"),
      scopeChecker(user, "lead.read"),
      scopeChecker(user, "deal.read"),
      scopeChecker(user, "order.read")
    ]);

    const customers = finish(store.customers
      .filter((customer) => !isPublicCustomer(customer)
        && canSeeCustomer(customer.ownerId, customer.teamId)
        && matches(customer.company, customer.companyFullName, customer.contact, customer.customerNumber, customer.country, customer.email, customer.phone))
      .map((customer) => ({
        id: customer.id,
        title: customer.company,
        subtitle: [customer.contact, customer.country, customer.customerNumber].filter(Boolean).join(" · "),
        path: `/customers?id=${encodeURIComponent(customer.id)}`
      })));

    const leads = finish(store.leads
      .filter((lead) => !lead.deletedAt
        && canSeeLead(lead.ownerId, lead.teamId)
        && matches(lead.company, lead.contact, lead.country, lead.email, lead.phone))
      .map((lead) => ({
        id: lead.id,
        title: lead.company,
        subtitle: [lead.contact, lead.country, lead.stage].filter(Boolean).join(" · "),
        path: "/leads"
      })));

    const customerNameById = new Map(store.customers.map((customer) => [customer.id, customer.company]));
    const deals = finish(store.deals
      .filter((deal) => canSeeDeal(deal.ownerId, deal.teamId)
        && matches(deal.title, deal.product, customerNameById.get(deal.customerId)))
      .map((deal) => ({
        id: deal.id,
        title: deal.title,
        subtitle: [customerNameById.get(deal.customerId) || "", deal.stage, `${deal.amount} ${deal.currency}`]
          .filter(Boolean).join(" · "),
        path: "/deals"
      })));

    const orders = finish(store.orders
      .filter((order) => canSeeOrder(order.ownerId, order.teamId)
        && matches(order.orderNo, order.companyOrderNo, order.customerName, order.buyerPoNo, order.erpOrderNo))
      .map((order) => ({
        id: order.id,
        title: order.companyOrderNo || order.orderNo,
        subtitle: [order.customerName, order.orderNo, order.status].filter(Boolean).join(" · "),
        path: "/orders"
      })));

    let files: SearchItem[] = [];
    const repository = getFileRepository();
    if (repository) {
      try {
        const page = await repository.queryFiles({
          scope: { userId: user.id, teamId: user.teamId, isAdmin: fileIsAdmin(user) },
          status: "active",
          q,
          limit: 8,
          offset: 0
        });
        files = page.items.map((file) => ({
          id: file.id,
          title: file.originalName,
          subtitle: [file.mime, store.users.find((item) => item.id === file.ownerId)?.name || ""]
            .filter(Boolean).join(" · "),
          path: "/files"
        }));
      } catch (error) {
        // 文件仓储不可用不拖垮整组搜索；其余分组照常返回，日志留痕。
        console.error("[global-search] 文件搜索失败:", error);
      }
    }

    res.json({ q, customers, leads, deals, orders, files });
  }));
}

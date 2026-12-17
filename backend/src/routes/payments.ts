/**
 * 回款路由（4B-1 回款，2026-12-08，方案 B：新建 payment_records 表）。
 *
 * 口径（大哥已拍板，不许自己改）：
 * - 订金不是固定 30%，每单都不一样：金额与种类（订金 deposit / 尾款 final /
 *   其他 other）由记账人手填，不写死比例。
 * - 多币种分币种各列一行，不硬折成一种货币。
 * - 待收款不包括已取消的订单；已完成但还没结清的订单算在内。
 * - 只有财务能记回款、改、删（写操作只认 role === "finance"，admin /
 *   super_admin 也不写）；销售只能看自己单子的回款。
 * - 汇总接口只允许 finance / admin / super_admin 调用。
 * - 回款日期按银行到账日 received_at，不是登记日 created_at。
 * - 待收款 = 订单总额 − 该订单累计已回款（同币种才能相减；不同币种的
 *   回款只计入“本月已回款”，不冲减待收款——没有汇率，不能硬折）。
 *
 * 权限细节：
 * - 读单条订单的回款：orderVisible（销售只看自己名下的单）+ 财务/
 *   管理员/超管按 teamId 通读（canSeeOwner 对 finance 只认 owner，
 *   所以 finance 要单独按 teamId 放行，否则财务看不到别人的单）。
 * - 全部接口 requireAuth + teamId 隔离。
 */
import type { Express } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { type Order, type PaymentKind, type PaymentRecord, type SessionUser } from "../types.js";
import { getStore } from "../store.js";
import { asyncRoute, orderVisible } from "../server-core.js";
import { checkIdempotency, idempotencyFingerprint, readIdempotencyKey, recordIdempotency } from "../idempotency-registry.js";

const KIND_LABEL: Record<PaymentKind, string> = {
  deposit: "订金",
  final: "尾款",
  other: "其他"
};

/** 写操作（记、改、删）只允许财务。 */
function isFinance(req: { user?: { role?: string } }): boolean {
  return req.user?.role === "finance";
}

/** 汇总接口只允许财务 / 管理员 / 超管。 */
function canReadSummary(req: { user?: { role?: string } }): boolean {
  return ["finance", "admin", "super_admin"].includes(req.user?.role || "");
}

/** 这笔订单的回款记录当前用户能不能读。 */
function canReadOrderPayments(user: SessionUser, order: Order): boolean {
  if (order.teamId !== user.teamId) return false;
  if (orderVisible(user, order)) return true;
  // finance 在 canSeeOwner 里只认 owner（自己名下的单），但财务要能看全团队
  // 的单才能记账/对账，所以按 teamId 单独放行。
  return ["finance", "admin", "super_admin"].includes(user.role);
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** 金额按币种求和（多币种各列一行，不硬折）。 */
function sumByCurrency<T extends { amount: number; currency: string }>(rows: T[]): Record<string, number> {
  const result: Record<string, number> = {};
  rows.forEach((row) => {
    const key = row.currency || "USD";
    result[key] = round2((result[key] || 0) + (Number(row.amount) || 0));
  });
  return result;
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function isValidMonth(value: string): boolean {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const paymentInputSchema = z.object({
  amount: z.coerce.number().positive().max(100000000),
  currency: z.string().trim().max(12).optional(),
  receivedAt: z.string().trim().max(20),
  kind: z.enum(["deposit", "final", "other"]),
  note: z.string().trim().max(500).optional().default(""),
  /** 可选幂等键（也可走 Idempotency-Key 头）：同键重发返回第一次那笔，不重复记账。 */
  idempotencyKey: z.string().trim().max(200).optional()
});

export function registerPaymentRoutes(app: Express) {
  /** 记一笔回款：只财务。 */
  app.post("/api/orders/:id/payments", requireAuth, asyncRoute(async (req, res) => {
    if (!isFinance(req)) {
      res.status(403).json({ message: "只有财务能记回款" });
      return;
    }
    const parsed = paymentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: "回款参数不合法", issues: parsed.error.issues });
      return;
    }
    const body = parsed.data;
    if (!isValidDate(body.receivedAt)) {
      res.status(400).json({ message: "到账日期格式应为 YYYY-MM-DD" });
      return;
    }
    const store = getStore();
    const order = store.orders.find((item) => item.id === req.params.id);
    if (!order || order.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "订单不存在或无权查看" });
      return;
    }
    // 幂等：同键同载荷重发返回第一次那笔（哪怕订单之后被取消也认账，
    // 不能让重试变成报错或第二笔）；同键不同载荷 409。check→建→record
    // 全在同步段，中间不 await，并发重发不会双记。
    const idempotencyKey = readIdempotencyKey(req);
    const fingerprint = idempotencyFingerprint({
      orderId: order.id, amount: round2(body.amount),
      currency: body.currency || order.currency || "USD",
      receivedAt: body.receivedAt, kind: body.kind, note: body.note
    });
    const idempotency = checkIdempotency("payment.create", req.user!.teamId, req.user!.id, idempotencyKey, fingerprint);
    if (idempotency.state === "conflict") {
      res.status(409).json({ message: "Idempotency-Key 已用于另一笔不同的回款，请换一个键" });
      return;
    }
    if (idempotency.state === "replay") {
      const existing = store.paymentRecords.find((item) => item.id === idempotency.resultId);
      if (existing) {
        res.status(200).json({ payment: existing, idempotentReplay: true });
        return;
      }
    }
    if (order.status === "cancelled") {
      res.status(400).json({ message: "已取消的订单不能记回款" });
      return;
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const recordId = `pay_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`;
    const record: PaymentRecord = {
      id: recordId,
      orderId: order.id,
      customerId: order.customerId,
      amount: round2(body.amount),
      currency: body.currency || order.currency || "USD",
      receivedAt: body.receivedAt,
      kind: body.kind,
      note: body.note,
      recordedBy: req.user!.id,
      teamId: order.teamId,
      createdAt: nowIso
    };
    store.paymentRecords.push(record);
    recordIdempotency("payment.create", req.user!.teamId, req.user!.id, idempotencyKey, fingerprint, record.id);
    store.orderEvents.push({
      id: `orde_${recordId}_payment`,
      orderId: order.id,
      type: "payment",
      content: `记回款 ${record.currency} ${record.amount}（${KIND_LABEL[record.kind]}，到账 ${record.receivedAt}）`,
      operatorId: req.user!.id,
      createdAt: nowIso
    });
    await store.persist();
    res.status(201).json({ payment: record });
  }));

  /** 改一笔回款（改错账用）：只财务，不许改 orderId。 */
  app.patch("/api/payments/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!isFinance(req)) {
      res.status(403).json({ message: "只有财务能改回款" });
      return;
    }
    const parsed = paymentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: "回款参数不合法", issues: parsed.error.issues });
      return;
    }
    const body = parsed.data;
    if (!isValidDate(body.receivedAt)) {
      res.status(400).json({ message: "到账日期格式应为 YYYY-MM-DD" });
      return;
    }
    const store = getStore();
    const record = store.paymentRecords.find((item) => item.id === req.params.id);
    if (!record || record.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "回款记录不存在或无权查看" });
      return;
    }
    record.amount = round2(body.amount);
    record.currency = body.currency || record.currency;
    record.receivedAt = body.receivedAt;
    record.kind = body.kind;
    record.note = body.note;
    await store.persist();
    res.json({ payment: record });
  }));

  /** 删一笔回款（删错账用）：只财务。 */
  app.delete("/api/payments/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!isFinance(req)) {
      res.status(403).json({ message: "只有财务能删回款" });
      return;
    }
    const store = getStore();
    const index = store.paymentRecords.findIndex((item) => item.id === req.params.id);
    if (index < 0 || store.paymentRecords[index]!.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "回款记录不存在或无权查看" });
      return;
    }
    const [removed] = store.paymentRecords.splice(index, 1);
    await store.persist();
    res.json({ removed });
  }));

  /** 按订单列回款记录：销售只能看自己单子的（orderVisible），财务/管理员/超管按团队通读。 */
  app.get("/api/orders/:id/payments", requireAuth, (req, res) => {
    const store = getStore();
    const order = store.orders.find((item) => item.id === req.params.id);
    if (!order || !canReadOrderPayments(req.user!, order)) {
      res.status(404).json({ message: "订单不存在或无权查看" });
      return;
    }
    const payments = store.paymentRecords
      .filter((item) => item.orderId === order.id)
      .sort((a, b) =>
        String(b.receivedAt).localeCompare(String(a.receivedAt))
        || String(b.createdAt).localeCompare(String(a.createdAt)));
    const recordedByName = (id: string) => store.users.find((user) => user.id === id)?.name || id;
    res.json({
      order: {
        id: order.id,
        orderNo: order.orderNo,
        companyOrderNo: order.companyOrderNo,
        customerName: order.customerName,
        currency: order.currency,
        amount: order.amount,
        status: order.status
      },
      payments: payments.map((item) => ({ ...item, recordedByName: recordedByName(item.recordedBy) })),
      receivedByCurrency: sumByCurrency(payments)
    });
  });

  /**
   * 本月已回款 + 待收款汇总（仪表盘 month-collections 模块用）。
   * month 缺省默认本月；只允许 finance / admin / super_admin。
   * - 本月已回款 = received_at 落在本月的记录，按币种求和。
   * - 待收款 = 未取消订单的（订单总额 − 该订单累计已回款）求和，按币种分列；
   *   已完成但还没结清的订单算在内；已结清（待收款 ≤ 0）的订单不计入。
   */
  app.get("/api/collections/summary", requireAuth, (req, res) => {
    if (!canReadSummary(req)) {
      res.status(403).json({ message: "只有财务、管理员与超级管理员能看回款汇总" });
      return;
    }
    const month = String(req.query.month || currentMonth());
    if (!isValidMonth(month)) {
      res.status(400).json({ message: "month 格式应为 YYYY-MM" });
      return;
    }
    const store = getStore();
    const teamId = req.user!.teamId;
    const teamOrders = store.orders.filter((order) => order.teamId === teamId);
    const teamPayments = store.paymentRecords.filter((item) => item.teamId === teamId);
    const receivedByOrder = new Map<string, PaymentRecord[]>();
    teamPayments.forEach((item) => {
      const list = receivedByOrder.get(item.orderId) || [];
      list.push(item);
      receivedByOrder.set(item.orderId, list);
    });

    const collectedThisMonth = teamPayments.filter(
      (item) => String(item.receivedAt || "").slice(0, 7) === month
    );
    const outstandingByCurrency: Record<string, number> = {};
    let outstandingOrderCount = 0;
    teamOrders
      .filter((order) => order.status !== "cancelled")
      .forEach((order) => {
        const currency = order.currency || "USD";
        const received = (receivedByOrder.get(order.id) || [])
          .filter((item) => (item.currency || "USD") === currency)
          .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
        const outstanding = round2((Number(order.amount) || 0) - received);
        if (outstanding > 0) {
          outstandingByCurrency[currency] = round2((outstandingByCurrency[currency] || 0) + outstanding);
          outstandingOrderCount += 1;
        }
      });

    const recordedByName = (id: string) => store.users.find((user) => user.id === id)?.name || id;
    const orderOf = (orderId: string) => store.orders.find((order) => order.id === orderId);
    const recentPayments = [...teamPayments]
      .sort((a, b) =>
        String(b.receivedAt).localeCompare(String(a.receivedAt))
        || String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 5)
      .map((item) => {
        const order = orderOf(item.orderId);
        return {
          ...item,
          orderNo: order?.orderNo || "",
          companyOrderNo: order?.companyOrderNo || "",
          customerName: order?.customerName || "",
          recordedByName: recordedByName(item.recordedBy)
        };
      });

    res.json({
      month,
      collectedByCurrency: sumByCurrency(collectedThisMonth),
      collectedCount: collectedThisMonth.length,
      outstandingByCurrency,
      outstandingOrderCount,
      /** 回款记录总数（不限本月）：模块“还有 N 笔”用它算，前 5 行之外还有多少笔。 */
      totalPaymentCount: teamPayments.length,
      recentPayments
    });
  });
}

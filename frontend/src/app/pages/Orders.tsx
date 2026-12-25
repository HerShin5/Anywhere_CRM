/**
 * 订单履约：成交商机转来的订单，按状态筛选、按订单号/客户搜索。
 * 后端：GET /api/orders?status=&q=&pageSize=、POST /api/orders、PATCH /api/orders/:id
 * （backend/src/routes/orders.ts）。
 * 回款（4B-1）：POST /api/orders/:id/payments、GET /api/orders/:id/payments、
 * PATCH / DELETE /api/payments/:id（backend/src/routes/payments.ts）；只有财务
 * 能记/改/删，行内「记回款」按钮只对财务显示（销售只能看自己单子的回款）。
 * BACKEND GAP：后端没有 DELETE /api/orders/:id，订单删不掉——页内只放「作废删除」，
 * 点开先说清删不了，不让用户先确认删除、最后才被告知。
 * 注意：已发货及之后的订单只能改单号与备注（后端 PATCH 会 409 拦截条款类字段）。
 */
import { useEffect, useState } from "react";
import { api, apiClient } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, invalidateRelated, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, useDebouncedValue, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { useRoute } from "../router";
import { DatePicker } from "../components/DatePicker";
import { shanghaiDateKey, shanghaiToday } from "../local-date";
import { formatMoney } from "../currency";

export type OrderStatus =
  | "pending"
  | "confirmed"
  | "in_production"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "completed"
  | "cancelled";

export interface Order {
  id: string;
  orderNo: string;
  companyOrderNo: string;
  customerId?: string;
  customerName: string;
  amount: number;
  currency: string;
  status: OrderStatus;
  /** 交付里程碑进度 0-7：0 未开始，7 全部完成。 */
  milestoneIndex?: number;
  incoterm?: string;
  paymentTerm?: string;
  portLoading?: string;
  portDischarge?: string;
  buyerPoNo?: string;
  erpOrderNo?: string;
  expectedShipAt?: string;
  remark?: string;
  createdAt: string;
}

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "进行中" },
  { value: "pending", label: "待确认" },
  { value: "confirmed", label: "已确认" },
  { value: "in_production", label: "生产中" },
  { value: "ready_to_ship", label: "待发货" },
  { value: "shipped", label: "已发货" },
  { value: "delivered", label: "已签收" },
  { value: "completed", label: "已完成" },
  { value: "cancelled", label: "已取消" },
  { value: "overdue", label: "已逾期" },
];

const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: "待确认",
  confirmed: "已确认",
  in_production: "生产中",
  ready_to_ship: "待发货",
  shipped: "已发货",
  delivered: "已签收",
  completed: "已完成",
  cancelled: "已取消",
};

const STATUS_TONE: Record<OrderStatus, "muted" | "green" | "amber" | "info"> = {
  pending: "muted",
  confirmed: "amber",
  in_production: "info",
  ready_to_ship: "amber",
  shipped: "info",
  delivered: "green",
  completed: "green",
  cancelled: "muted",
};

/** 交付里程碑：7 步固定流程。milestoneIndex 表示“已完成几步”，0 未开始，7 全部完成。 */
export const ORDER_MILESTONES = ["合同签订", "30% 订金到账", "生产开始", "生产完成", "质检通过", "发货", "尾款到账"] as const;

/** 下一步要完成的那步名字（done=已完成几步，下一步下标就是 done）。 */
function nextMilestoneName(done: number): string {
  return done >= ORDER_MILESTONES.length ? "全部完成" : ORDER_MILESTONES[done];
}

function MilestoneBar({ index }: { index: number }) {
  const done = Math.min(7, Math.max(0, index || 0));
  return (
    <span className="order-milestone">
      <span className="num" style={{ fontWeight: 600 }}>{done}/7</span>
      <span className="order-milestone-track" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={7} aria-label={`交付里程碑 ${done}/7`}>
        <span className="order-milestone-fill" style={{ width: `${(done / 7) * 100}%` }} />
      </span>
    </span>
  );
}

function formatDate(value: string): string {
  return value ? shanghaiDateKey(value) || value.slice(0, 10) : "—";
}

/** 回款种类：订金 / 尾款 / 其他（记账人手填，订金比例每单不一样，不写死）。 */
export type PaymentKind = "deposit" | "final" | "other";

export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = {
  deposit: "订金",
  final: "尾款",
  other: "其他",
};

export interface PaymentRecord {
  id: string;
  orderId: string;
  amount: number;
  currency: string;
  /** 银行到账日期 YYYY-MM-DD（本月归属按它算，不是登记日）。 */
  receivedAt: string;
  kind: PaymentKind;
  note: string;
  recordedBy: string;
  recordedByName: string;
  createdAt: string;
}

/** 订单的回款记录列表（编辑弹窗内，财务可见）：删错账用。 */
function OrderPaymentsSection({ orderId }: { orderId: string }) {
  const toast = useToast();
  const q = useQuery(`order-payments-${orderId}`, () =>
    apiClient<{ payments: PaymentRecord[]; receivedByCurrency: Record<string, number> }>(
      `/api/orders/${encodeURIComponent(orderId)}/payments`,
    ),
  );
  const removePayment = async (p: PaymentRecord) => {
    if (!await confirmDialog(`要删除这笔回款吗？${p.currency} ${Number(p.amount || 0).toLocaleString()}（${PAYMENT_KIND_LABEL[p.kind]}，到账 ${(p.receivedAt || "").slice(0, 10)}）`, { danger: true })) return;
    try {
      await apiClient(`/api/payments/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      invalidateQueries("order-payments");
      invalidateQueries("collections");
      toast.success("已删除这笔回款。");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };
  if (q.loading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const payments = q.data?.payments ?? [];
  if (payments.length === 0) return <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>还没有回款记录。</p>;
  return (
    <div style={{ display: "grid", gap: 6 }}>
      {payments.map((p) => (
        <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <span className="num" style={{ fontWeight: 600 }}>{p.currency} {Number(p.amount || 0).toLocaleString()}</span>
          <Badge tone={p.kind === "deposit" ? "amber" : p.kind === "final" ? "green" : "muted"} dot>{PAYMENT_KIND_LABEL[p.kind]}</Badge>
          <span style={{ color: "var(--muted)" }}>到账 {(p.receivedAt || "").slice(0, 10)}</span>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--muted)" }}>
            {p.note || p.recordedByName}
          </span>
          <button className="btn btn-ghost" onClick={() => void removePayment(p)}>删除</button>
        </div>
      ))}
      {q.data && Object.keys(q.data.receivedByCurrency).length > 0 && (
        <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--muted)" }}>
          累计已回款：{Object.entries(q.data.receivedByCurrency).map(([c, v]) => `${c} ${Number(v || 0).toLocaleString()}`).join(" / ")}
        </p>
      )}
    </div>
  );
}

interface CreateForm {
  customerId: string;
  companyOrderNo: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  product: string;
  qty: string;
  unitPrice: string;
}

const EMPTY_CREATE: CreateForm = {
  customerId: "",
  companyOrderNo: "",
  currency: "USD",
  incoterm: "",
  paymentTerm: "",
  product: "",
  qty: "1",
  unitPrice: "",
};

interface EditForm {
  companyOrderNo: string;
  buyerPoNo: string;
  erpOrderNo: string;
  incoterm: string;
  paymentTerm: string;
  portLoading: string;
  portDischarge: string;
  expectedShipAt: string;
  remark: string;
}

const EMPTY_EDIT: EditForm = {
  companyOrderNo: "",
  buyerPoNo: "",
  erpOrderNo: "",
  incoterm: "",
  paymentTerm: "",
  portLoading: "",
  portDischarge: "",
  expectedShipAt: "",
  remark: "",
};

/** 记回款表单：金额与种类由记账人手填（订金比例每单不一样）；币种默认取订单币种，记账人可改；到账日期默认今天（银行到账日）。 */
interface PaymentForm {
  amount: string;
  currency: string;
  receivedAt: string;
  kind: PaymentKind;
  note: string;
}


const EMPTY_PAYMENT: PaymentForm = {
  amount: "",
  currency: "USD",
  receivedAt: shanghaiToday(),
  kind: "deposit",
  note: "",
};

export function Orders() {
  const route = useRoute();
  const toast = useToast();
  const { user } = useAuth();
  /** 只有财务能记回款、改、删（大哥已拍板；admin / super_admin 也不写）。 */
  const isFinance = user?.role === "finance";
  // 财务收紧（2026-12-25 大哥定）：只看订单+记回款，新建/确认/编辑/里程碑隐藏。
  const canWriteOrder = ["sales", "manager", "admin", "super_admin"].includes(user?.role || "");
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Order | null>(null);
  const [createForm, setCreateForm] = useState<CreateForm>(EMPTY_CREATE);
  const [editForm, setEditForm] = useState<EditForm>(EMPTY_EDIT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  /** 记回款弹窗：paying 是正在记账的订单，null 表示没打开。 */
  const [paying, setPaying] = useState<Order | null>(null);
  const [payForm, setPayForm] = useState<PaymentForm>(EMPTY_PAYMENT);
  const [createBaseline, setCreateBaseline] = useState<string | null>(null);
  const [editBaseline, setEditBaseline] = useState<string | null>(null);
  const [payBaseline, setPayBaseline] = useState<string | null>(null);

  /** 推进到下一步里程碑：milestoneIndex +1，上限 7。 */
  const advanceMilestone = async (o: Order) => {
    const current = Math.min(7, Math.max(0, o.milestoneIndex || 0));
    if (current >= 7) return;
    setAdvancing(true);
    try {
      await apiClient(`/api/orders/${encodeURIComponent(o.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ milestoneIndex: current + 1 }),
      });
      // 弹窗本地的 editing 也同步 +1，不然弹窗还显示旧数、表格却已是新数；
      // 保存（saveEdit）不发 milestoneIndex，不会把推进结果覆盖回去。
      setEditing((prev) => (prev && prev.id === o.id ? { ...prev, milestoneIndex: current + 1 } : prev));
      await refresh();
      const no = o.companyOrderNo || o.orderNo;
      toast.success(
        current + 1 >= ORDER_MILESTONES.length
          ? `「${no}」交付已满 7/7，状态已自动同步为「已完成」。`
          : `「${no}」已完成「${ORDER_MILESTONES[current]}」（${current + 1}/7），状态已自动同步。`,
        {
          label: "撤销",
          onClick: () => {
            void apiClient(`/api/orders/${encodeURIComponent(o.id)}`, {
              method: "PATCH",
              body: JSON.stringify({ milestoneIndex: current }),
            }).then(() => refresh()).catch((err) => toast.error(err instanceof Error ? err.message : "撤销失败"));
          },
        },
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "推进失败");
    } finally {
      setAdvancing(false);
    }
  };
  /** 存量修复：交付已满 7/7 但状态没跟上，一键标记完成（后端自动同步状态+留痕）。 */
  const completeOrder = async (o: Order) => {
    const no = o.companyOrderNo || o.orderNo;
    if (!await confirmDialog(`「${no}」交付进度已满 7/7（尾款到账），标记为「已完成」吗？`)) return;
    try {
      await apiClient(`/api/orders/${encodeURIComponent(o.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ milestoneIndex: 7 }),
      });
      await refresh();
      toast.success(`「${no}」已标记完成。`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "标记完成失败");
    }
  };
  /** 确认订单入口：待确认订单行内直接确认（后端校验条款/明细/金额）。 */
  const confirmOrder = async (o: Order) => {
    if (!o.incoterm?.trim() || !o.paymentTerm?.trim()) {
      toast.error("确认前先点「编辑」补全贸易术语（如 FOB）和付款条件（如 30% 订金、70% 尾款）。");
      openEdit(o);
      return;
    }
    if (!await confirmDialog(`确认订单「${o.companyOrderNo || o.orderNo}」吗？确认后才能关联发货单。`)) return;
    try {
      await apiClient(`/api/orders/${encodeURIComponent(o.id)}/status`, {
        method: "POST",
        body: JSON.stringify({ toStatus: "confirmed", expectedStatus: o.status }),
      });
      patchRow(o.id, { status: "confirmed" });
      invalidateRelated("orders");
      toast.success(`「${o.companyOrderNo || o.orderNo}」已确认，可以建发货单关联了。`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "确认失败");
    }
  };
  const [page, setPage] = useState(1);
  // 刚新建的订单高亮：保存后清筛选回第一页并选中该行，不让它沉到后面找不到。
  const [highlightId, setHighlightId] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [sort, setSort] = useState<{key:string|null;dir:1|-1}>({key:null,dir:-1});
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [status, debouncedKeyword]);
  // 治理第3批：此前固定 pageSize=100 无翻页，超 100 笔静默看不到；现服务端分页+搜索。
  const q = useQuery(`orders-${status}-${debouncedKeyword}-${page}-${sort.key}-${sort.dir}-${reloadNonce}`, () =>
    apiClient<{ orders: Order[]; total: number }>(
      `/api/orders?status=${encodeURIComponent(status)}&page=${page}&pageSize=20${sort.key?`&sort=${sort.key}&dir=${sort.dir===1?"asc":"desc"}`:""}${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
    // 进页自动刷新：客户改名后切回来不能停在缓存旧客户名（60 秒内也不例外）。
    { refetchOnMount: true },
  );
  const total = q.data?.total ?? 0;
  // 建单要选客户：团队客户列表。
  const customersQ = useQuery("customers-team", () => api.customers.list("team"), { refetchOnMount: true });
  const customers: Customer[] = customersQ.data?.customers ?? [];
  const rows = q.data?.orders ?? [];

  const openCreate = () => {
    setCreateForm(EMPTY_CREATE);
    setCreateBaseline(formSnapshot(EMPTY_CREATE));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (o: Order) => {
    const initialForm: EditForm = {
      companyOrderNo: o.companyOrderNo || "",
      buyerPoNo: o.buyerPoNo || "",
      erpOrderNo: o.erpOrderNo || "",
      incoterm: o.incoterm || "",
      paymentTerm: o.paymentTerm || "",
      portLoading: o.portLoading || "",
      portDischarge: o.portDischarge || "",
      expectedShipAt: (o.expectedShipAt || "").slice(0, 10),
      remark: o.remark || "",
    };
    setEditForm(initialForm);
    setEditBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setEditing(o);
  };

  const refresh = async () => {
    invalidateRelated("orders");
    await q.refetch();
  };
  // 作废/删除/确认后先把结果并进当前列表再失效重取：只靠失效+refetch 时
  // 两轮请求竞态会把新状态判旧，列表停在作废前、要手动刷新才显示已作废。
  const patchRow = (id: string, patch: Partial<Order>) =>
    q.setData((prev) => prev ? { ...prev, orders: prev.orders.map((r) => r.id === id ? { ...r, ...patch } : r) } : prev);
  const dropRow = (id: string) =>
    q.setData((prev) => prev ? { ...prev, total: Math.max(0, prev.total - 1), orders: prev.orders.filter((r) => r.id !== id) } : prev);

  const saveCreate = async () => {
    if (!createForm.customerId) {
      setSaveError("请先选一个客户。");
      document.getElementById("order-create-customer")?.focus();
      return;
    }
    if (!createForm.product.trim()) {
      setSaveError("至少填一项产品（产品名必填）。");
      return;
    }
    const qty = Number(createForm.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setSaveError("数量必须是大于 0 的数字。");
      return;
    }
    const unitPrice = Number(createForm.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      setSaveError("单价必须是大于 0 的数字。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const created = await apiClient<{ order?: { id: string; companyOrderNo?: string; orderNo?: string } }>("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          customerId: createForm.customerId,
          companyOrderNo: createForm.companyOrderNo.trim(),
          currency: createForm.currency,
          incoterm: createForm.incoterm.trim(),
          paymentTerm: createForm.paymentTerm.trim(),
          items: [
            {
              product: createForm.product.trim(),
              qty,
              unitPrice,
            },
          ],
        }),
      });
      // 新建置顶第一页：清掉搜索/状态/手动排序并回第一页（后端默认序今日新建置顶），
      // 高亮刚建的那一行；只失效缓存让新查询键自己取数，不 refetch 旧页。
      setKeyword("");
      setStatus("all");
      setSort({ key: null, dir: -1 });
      setPage(1);
      setHighlightId(created.order?.id || "");
      invalidateRelated("orders");
      setReloadNonce((n) => n + 1);
      setShowCreate(false);
      setCreateForm(EMPTY_CREATE);
      toast.success(`订单「${created.order?.companyOrderNo || created.order?.orderNo || ""}」已新建，在第一页顶部。`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient(`/api/orders/${encodeURIComponent(editing.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          companyOrderNo: editForm.companyOrderNo.trim(),
          buyerPoNo: editForm.buyerPoNo.trim(),
          erpOrderNo: editForm.erpOrderNo.trim(),
          incoterm: editForm.incoterm.trim(),
          paymentTerm: editForm.paymentTerm.trim(),
          portLoading: editForm.portLoading.trim(),
          portDischarge: editForm.portDischarge.trim(),
          expectedShipAt: editForm.expectedShipAt.trim(),
          remark: editForm.remark.trim(),
        }),
      });
      await refresh();
      setEditing(null);
      setEditForm(EMPTY_EDIT);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // BACKEND GAP：后端没有 DELETE /api/orders/:id。按钮就叫「作废删除」，
  // 点开立刻说清删不了，不先弹删除确认骗用户点完才知道。
  const voidOrder = async (o: Order) => {
    if (!await confirmDialog(`作废订单「${o.companyOrderNo || o.orderNo}」吗？作废后不能记回款、不能推进交付，记录保留可查。`, { danger: true })) return;
    try {
      await apiClient(`/api/orders/${encodeURIComponent(o.id)}/status`, { method: "POST", body: JSON.stringify({ toStatus: "cancelled", expectedStatus: o.status, reason: "管理员作废" }) });
      patchRow(o.id, { status: "cancelled" });
      invalidateRelated("orders"); toast.success("订单已作废。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "作废失败"); }
  };
  const deleteOrder = async (o: Order) => {
    if (!await confirmDialog(`确定删除已作废订单「${o.companyOrderNo || o.orderNo}」吗？有回款/发货/单据关联时后端会拦。`, { danger: true })) return;
    try {
      await apiClient(`/api/orders/${encodeURIComponent(o.id)}`, { method: "DELETE" });
      dropRow(o.id);
      invalidateRelated("orders"); toast.success("订单已删除。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "删除失败"); }
  };

  /** 打开记回款弹窗：币种默认取订单币种（记账人可改），到账日期默认今天。 */
  const openPay = (o: Order) => {
    const initialForm: PaymentForm = { amount: "", currency: o.currency || "USD", receivedAt: shanghaiToday(), kind: "deposit", note: "" };
    setPayForm(initialForm);
    setPayBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setPaying(o);
  };

  const savePayment = async () => {
    if (!paying) return;
    const amount = Number(payForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setSaveError("回款金额必须是大于 0 的数字。");
      return;
    }
    if (!payForm.receivedAt) {
      setSaveError("请填银行到账日期。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient(`/api/orders/${encodeURIComponent(paying.id)}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amount,
          currency: payForm.currency.trim() || paying.currency || "USD",
          receivedAt: payForm.receivedAt,
          kind: payForm.kind,
          note: payForm.note.trim(),
        }),
      });
      invalidateQueries("collections");
      invalidateQueries("order-payments");
      await refresh();
      const done = paying;
      setPaying(null);
      setPayForm(EMPTY_PAYMENT);
      toast.success(`已记回款 ${payForm.currency.trim() || done.currency} ${amount}（${PAYMENT_KIND_LABEL[payForm.kind]}，到账 ${payForm.receivedAt}）。`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>订单</h1>
          <p>{q.data ? `${total} 笔订单` : "加载中"} · 成交商机转来的订单履约进度</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          {canWriteOrder && <Button magnetic onClick={openCreate}>新建订单</Button>}
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索订单号、客户…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 160 }}>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>

      <Card title={<>订单 <span className="count-pill">{q.data ? total : "—"}</span></>}>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="订单" keyword={keyword} onClear={() => setKeyword("")} title="还没有订单" hint={canWriteOrder ? "商机成交后建单，订单会出现在这里；也可以手工建单。" : "订单由销售建单后会出现在这里，财务在这里记回款。"} action={canWriteOrder ? <Button variant="subtle" onClick={openCreate}>新建订单</Button> : undefined} />
        ) : (
          <Table<Order>
            columns={[
              {
                key: "orderNo",
                label: "订单号",
                render: (r) => <span className="cell-primary">{r.companyOrderNo || r.orderNo}</span>,
              },
              { key: "customerName", label: "客户", render: (r) => r.customerName || "—" },
              { key: "amount", label: "金额", sortable: true, numeric: true, render: (r) => formatMoney(r.currency || "USD", Number(r.amount || 0), 2) },
              {
                key: "status",
                label: "状态",
                // 交付 7/7 还挂旧状态是状态没跟上进度：说清并给一键修复（操作列），
                // 新推进到 7/7 的后端会自动标完成，不会再出现这一态。
                render: (r) =>
                  (r.milestoneIndex || 0) >= 7 && r.status !== "completed" && r.status !== "cancelled" ? (
                    <Badge tone="amber" dot>
                      交付已完成，状态待同步
                    </Badge>
                  ) : (
                    <Badge tone={STATUS_TONE[r.status] || "muted"} dot>
                      {STATUS_LABEL[r.status] || ((r.status as string) === "active" ? "进行中" : r.status || "待确认")}
                    </Badge>
                  ),
              },
              {
                key: "milestone",
                label: "交付进度",
                render: (r) => <MilestoneBar index={r.milestoneIndex || 0} />,
              },
              { key: "createdAt", label: "下单时间", sortable: true, render: (r) => formatDate(r.createdAt) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {canWriteOrder && r.status === "pending" && (
                      <button className="btn btn-subtle" onClick={() => void confirmOrder(r)}>确认订单</button>
                    )}
                    {canWriteOrder && (r.milestoneIndex || 0) < 7 && r.status !== "cancelled" && r.status !== "completed" && (
                      <button className="btn btn-subtle" disabled={advancing} onClick={() => void advanceMilestone(r)} title={`点一下表示这步已完成，推进后可撤销`}>
                        ✓ {nextMilestoneName(Math.min(7, Math.max(0, r.milestoneIndex || 0)))} {(r.milestoneIndex || 0)}/7
                      </button>
                    )}
                    {canWriteOrder && (r.milestoneIndex || 0) >= 7 && r.status !== "completed" && r.status !== "cancelled" && (
                      <button className="btn btn-ghost" onClick={() => void completeOrder(r)}>一键标记完成</button>
                    )}
                    {canWriteOrder && <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>}
                    {isFinance && <button className="btn btn-ghost" onClick={() => openEdit(r)}>回款记录</button>}
                    {/* 4B-1 回款：只有财务能记回款；已取消的订单不能记。 */}
                    {isFinance && r.status !== "cancelled" && (
                      <button className="btn btn-ghost" onClick={() => openPay(r)}>记回款</button>
                    )}
                    {canWriteOrder && r.status !== "cancelled" && r.status !== "completed" && <button className="btn btn-ghost" onClick={() => void voidOrder(r)}>作废</button>}
                    {canWriteOrder && r.status === "cancelled" && <button className="btn btn-ghost" onClick={() => void deleteOrder(r)}>删除</button>}
                  </span>
                ),
              },
            ]}
            rows={rows}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }} serverSort={{key:sort.key,dir:sort.dir,onChange:(key,dir)=>{setSort({key,dir});setPage(1);}}}
            selectedRowId={highlightId || route.query.get("id") || undefined}
          />
        )}
      </Card>

      {showCreate && (
        <Modal title="新建订单" onClose={() => setShowCreate(false)} dirty={isFormDirty(createForm, createBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              客户 *
              <Select id="order-create-customer" aria-invalid={!createForm.customerId && Boolean(saveError)} value={createForm.customerId} onChange={(e) => { setCreateForm({ ...createForm, customerId: e.target.value }); if (e.target.value) setSaveError(null); }}>
                <option value="">— 请选择客户 —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.company}（{c.country}）
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              公司订单号（可留空，系统会自动编流水号）
              <Input value={createForm.companyOrderNo} onChange={(e) => setCreateForm({ ...createForm, companyOrderNo: e.target.value })} placeholder="例如：ORD-2026-001" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                币种
                <CurrencyInput value={createForm.currency} onChange={(e) => setCreateForm({ ...createForm, currency: e.target.value })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                贸易术语
                <Input value={createForm.incoterm} onChange={(e) => setCreateForm({ ...createForm, incoterm: e.target.value })} placeholder="例如：FOB" />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              付款条件
              <Input value={createForm.paymentTerm} onChange={(e) => setCreateForm({ ...createForm, paymentTerm: e.target.value })} placeholder="例如：30% TT in advance" />
            </label>
            <div style={{ fontSize: 13, fontWeight: 600 }}>订单明细（先填一项，更多明细可在编辑里补）</div>
            <div className="order-detail-row" style={{ display: "flex", gap: 8 }}>
              <label className="order-detail-product" style={{ display: "grid", gap: 4, fontSize: 13, flex: 2 }}>
                产品 *
                <Input value={createForm.product} onChange={(e) => setCreateForm({ ...createForm, product: e.target.value })} placeholder="产品名" />
              </label>
              <label className="order-detail-qty" style={{ display: "grid", gap: 4, fontSize: 13, width: 80 }}>
                数量
                <Input value={createForm.qty} onChange={(e) => setCreateForm({ ...createForm, qty: e.target.value })} inputMode="decimal" />
              </label>
              <label className="order-detail-price" style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                单价
                <Input value={createForm.unitPrice} onChange={(e) => setCreateForm({ ...createForm, unitPrice: e.target.value })} inputMode="decimal" />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={saveCreate} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}

      {editing && (
        <Modal title={isFinance ? `回款记录：${editing.companyOrderNo || editing.orderNo}` : `编辑订单：${editing.companyOrderNo || editing.orderNo}`} onClose={() => setEditing(null)} dirty={!isFinance && isFormDirty(editForm, editBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              {isFinance ? `状态：${STATUS_LABEL[editing.status] || editing.status}。订单本身只读，这里只看回款、记回款、删错账。` : `状态：${STATUS_LABEL[editing.status] || editing.status}。已发货及之后的订单只能改单号与备注，条款类字段后端会拒绝。`}
            </p>
            {!isFinance && (<>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              公司订单号
              <Input value={editForm.companyOrderNo} onChange={(e) => setEditForm({ ...editForm, companyOrderNo: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                客户 PO 号
                <Input value={editForm.buyerPoNo} onChange={(e) => setEditForm({ ...editForm, buyerPoNo: e.target.value })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                ERP 单号
                <Input value={editForm.erpOrderNo} onChange={(e) => setEditForm({ ...editForm, erpOrderNo: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                贸易术语
                <Input value={editForm.incoterm} onChange={(e) => setEditForm({ ...editForm, incoterm: e.target.value })} placeholder="例如：FOB" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                付款条件
                <Input value={editForm.paymentTerm} onChange={(e) => setEditForm({ ...editForm, paymentTerm: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                装运港
                <Input value={editForm.portLoading} onChange={(e) => setEditForm({ ...editForm, portLoading: e.target.value })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                目的港
                <Input value={editForm.portDischarge} onChange={(e) => setEditForm({ ...editForm, portDischarge: e.target.value })} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              预计发货日
              <DatePicker value={editForm.expectedShipAt} onChange={(v) => setEditForm({ ...editForm, expectedShipAt: v })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注
              <Input value={editForm.remark} onChange={(e) => setEditForm({ ...editForm, remark: e.target.value })} />
            </label>
            <div style={{ border: "1px solid var(--line)", borderRadius: "var(--r-card)", padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                  交付里程碑：
                  {/* 计数显示只用 MilestoneBar（跟表格同一组件），两边永远是同一个数 */}
                  <MilestoneBar index={editing.milestoneIndex || 0} />
                </div>
                <Button
                  variant="subtle"
                  disabled={advancing || (editing.milestoneIndex || 0) >= 7}
                  onClick={() => void advanceMilestone(editing)}
                >
                  {advancing ? "推进中…" : (editing.milestoneIndex || 0) >= 7 ? "已全部完成" : `推进到下一步：${nextMilestoneName(Math.min(7, Math.max(0, editing.milestoneIndex || 0)))}`}
                </Button>
              </div>
              <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                {ORDER_MILESTONES.map((name, i) => {
                  const done = Math.min(7, Math.max(0, editing.milestoneIndex || 0));
                  const isDone = i < done;
                  const isCurrent = i === done && done < 7;
                  return (
                    <div key={name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                      <span
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: "50%",
                          flex: "none",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 13,
                          fontWeight: 700,
                          background: isDone ? "var(--green-tint)" : isCurrent ? "var(--brand-tint)" : "var(--surface-muted)",
                          color: isDone ? "var(--green)" : isCurrent ? "var(--brand-strong)" : "var(--muted)",
                        }}
                      >
                        {isDone ? "✓" : i + 1}
                      </span>
                      <span style={{ color: isDone ? "var(--ink)" : isCurrent ? "var(--brand-strong)" : "var(--muted)", fontWeight: isCurrent ? 600 : 400 }}>
                        {name}
                        {isCurrent ? "（当前）" : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            </>)}
            {/* 4B-1 回款：这单的回款记录（财务可见）；记回款走行内按钮或下面这个按钮。 */}
            {isFinance && (
              <div style={{ border: "1px solid var(--line)", borderRadius: "var(--r-card)", padding: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>回款记录</div>
                  <Button
                    variant="subtle"
                    disabled={editing.status === "cancelled"}
                    onClick={() => { const o = editing; setEditing(null); openPay(o); }}
                  >
                    记回款
                  </Button>
                </div>
                <div style={{ marginTop: 10 }}>
                  <OrderPaymentsSection orderId={editing.id} />
                </div>
              </div>
            )}
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              {!isFinance && <Button onClick={saveEdit} disabled={saving || !isFormDirty(editForm, editBaseline)}>{saving ? "保存中…" : "保存"}</Button>}
            </div>
          </div>
        </Modal>
      )}

      {/* 4B-1 回款：记一笔回款（只财务能打开）。金额与种类手填，订金比例不写死； */}
      {/* 币种默认取订单币种、可改；到账日期是银行到账日（不是登记日）。 */}
      {paying && (
        <Modal title={`记回款：${paying.companyOrderNo || paying.orderNo}`} onClose={() => setPaying(null)} dirty={isFormDirty(payForm, payBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              订单总额 {paying.currency} {Number(paying.amount || 0).toLocaleString()} · 客户 {paying.customerName}。订金不是固定 30%，每单不一样，金额与种类按实际到账手填。
            </p>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                回款金额 *
                <Input value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} inputMode="decimal" placeholder="例如：3000" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                币种
                <CurrencyInput value={payForm.currency} onChange={(e) => setPayForm({ ...payForm, currency: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                种类 *
                <Select value={payForm.kind} onChange={(e) => setPayForm({ ...payForm, kind: e.target.value as PaymentKind })}>
                  <option value="deposit">订金</option>
                  <option value="final">尾款</option>
                  <option value="other">其他</option>
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                银行到账日期 *
                <DatePicker value={payForm.receivedAt} onChange={(v) => setPayForm({ ...payForm, receivedAt: v })} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注
              <Input value={payForm.note} onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} placeholder="例如：TT 到账，水单号…" />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={savePayment} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

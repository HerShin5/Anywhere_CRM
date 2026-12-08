/**
 * 订单履约：成交商机转来的订单，按状态筛选、按订单号/客户搜索。
 * 后端：GET /api/orders?status=&q=&pageSize=、POST /api/orders、PATCH /api/orders/:id
 * （backend/src/routes/orders.ts）。
 * BACKEND GAP：后端没有 DELETE /api/orders/:id，订单删不掉——页内「删除」按钮会明说这一点，
 * 等后端补了删除接口再接线，不要静默失败。
 * 注意：已发货及之后的订单只能改单号与备注（后端 PATCH 会 409 拦截条款类字段）。
 */
import { useMemo, useState } from "react";
import { api, apiClient } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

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

/** 推进后将成为“当前”步的名字；推满 7 步时返回“全部完成”。 */
function nextMilestoneName(done: number): string {
  return done + 1 >= ORDER_MILESTONES.length ? "全部完成" : ORDER_MILESTONES[done + 1];
}

function MilestoneBar({ index }: { index: number }) {
  const done = Math.min(7, Math.max(0, index || 0));
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <span className="num" style={{ fontWeight: 600 }}>{done}/7</span>
      <span style={{ width: 64, height: 6, borderRadius: 3, background: "var(--surface-muted)", overflow: "hidden", display: "inline-block" }}>
        <span style={{ display: "block", width: `${(done / 7) * 100}%`, height: "100%", background: "var(--brand)" }} />
      </span>
    </span>
  );
}

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "—";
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

export function Orders() {
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Order | null>(null);
  const [createForm, setCreateForm] = useState<CreateForm>(EMPTY_CREATE);
  const [editForm, setEditForm] = useState<EditForm>(EMPTY_EDIT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);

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
          ? `「${no}」已全部完成。`
          : `「${no}」已推进到「${ORDER_MILESTONES[current + 1]}」。`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "推进失败");
    } finally {
      setAdvancing(false);
    }
  };
  const q = useQuery(`orders-${status}`, () =>
    apiClient<{ orders: Order[]; total: number }>(`/api/orders?status=${encodeURIComponent(status)}&pageSize=100`),
  );
  // 建单要选客户：团队客户列表。
  const customersQ = useQuery("customers-team", () => api.customers.list("team"));
  const customers: Customer[] = customersQ.data?.customers ?? [];
  const rows = useMemo(() => {
    const list = q.data?.orders ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((o) =>
      [o.orderNo, o.companyOrderNo, o.customerName].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  const openCreate = () => {
    setCreateForm(EMPTY_CREATE);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (o: Order) => {
    setEditForm({
      companyOrderNo: o.companyOrderNo || "",
      buyerPoNo: o.buyerPoNo || "",
      erpOrderNo: o.erpOrderNo || "",
      incoterm: o.incoterm || "",
      paymentTerm: o.paymentTerm || "",
      portLoading: o.portLoading || "",
      portDischarge: o.portDischarge || "",
      expectedShipAt: (o.expectedShipAt || "").slice(0, 10),
      remark: o.remark || "",
    });
    setSaveError(null);
    setEditing(o);
  };

  const refresh = async () => {
    invalidateQueries("orders");
    await q.refetch();
  };

  const saveCreate = async () => {
    if (!createForm.customerId) {
      setSaveError("请先选一个客户。");
      return;
    }
    if (!createForm.product.trim()) {
      setSaveError("至少填一项产品（产品名必填）。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient("/api/orders", {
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
              qty: Number(createForm.qty) || 0,
              unitPrice: Number(createForm.unitPrice) || 0,
            },
          ],
        }),
      });
      await refresh();
      setShowCreate(false);
      setCreateForm(EMPTY_CREATE);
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

  // BACKEND GAP：后端没有 DELETE /api/orders/:id。按钮保留、但点开就明说缺接口，
  // 而不是假装删了或静默失败。
  const remove = async (o: Order) => {
    if (!await confirmDialog(`要删除订单「${o.companyOrderNo || o.orderNo}」吗？`, { danger: true })) return;
    toast.error("删不了：后端暂无删除订单接口。如需删除，请联系后端补齐接口，或先把订单状态改为「已取消」。");
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>订单</h1>
          <p>{q.data ? `${rows.length} 笔订单` : "加载中"} · 成交商机转来的订单履约进度</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("orders");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建订单</Button>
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

      <Card title={<>订单 <span className="count-pill">{rows.length}</span></>}>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有订单" hint="商机成交后建单，订单会出现在这里；也可以点右上角「新建订单」手工建单。" />
        ) : (
          <Table<Order>
            columns={[
              {
                key: "orderNo",
                label: "订单号",
                render: (r) => <span className="cell-primary">{r.companyOrderNo || r.orderNo}</span>,
              },
              { key: "customerName", label: "客户", render: (r) => r.customerName || "—" },
              { key: "amount", label: "金额", sortable: true, numeric: true, render: (r) => `${r.currency || "USD"} ${Number(r.amount || 0).toLocaleString()}` },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status] || "muted"} dot>{STATUS_LABEL[r.status] || r.status}</Badge>,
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
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={rows}
            pageSize={20}
            stagger
          />
        )}
      </Card>

      {showCreate && (
        <Modal title="新建订单" onClose={() => setShowCreate(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              客户 *
              <Select value={createForm.customerId} onChange={(e) => setCreateForm({ ...createForm, customerId: e.target.value })}>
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
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 2 }}>
                产品 *
                <Input value={createForm.product} onChange={(e) => setCreateForm({ ...createForm, product: e.target.value })} placeholder="产品名" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 80 }}>
                数量
                <Input value={createForm.qty} onChange={(e) => setCreateForm({ ...createForm, qty: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                单价
                <Input value={createForm.unitPrice} onChange={(e) => setCreateForm({ ...createForm, unitPrice: e.target.value })} inputMode="decimal" />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setShowCreate(false)}>取消</Button>
              <Button magnetic onClick={saveCreate} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}

      {editing && (
        <Modal title={`编辑订单：${editing.companyOrderNo || editing.orderNo}`} onClose={() => setEditing(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
              状态：{STATUS_LABEL[editing.status] || editing.status}。已发货及之后的订单只能改单号与备注，条款类字段后端会拒绝。
            </p>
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
              <Input type="date" value={editForm.expectedShipAt} onChange={(e) => setEditForm({ ...editForm, expectedShipAt: e.target.value })} />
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
                          fontSize: 11,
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
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setEditing(null)}>取消</Button>
              <Button magnetic onClick={saveEdit} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * 发货跟踪：发货单列表 + 承运商物流状态同步 + 新建 / 编辑 / 删除发货单。
 * 数据来自 GET /api/tools/shipments（后端 routes/tools.ts，
 * 注意：不是 /api/shipments——该路径只有权限中间件，没有列表路由）。
 * 同步走 POST /api/tools/shipments/sync-all。
 * 新建/编辑走 POST /api/tools/shipments（传 id 即按 id 更新），删除走 DELETE /api/tools/shipments/:id。
 * 注意：后端没有单独的 PATCH /api/tools/shipments/:id，编辑走 POST 带 id 的 upsert。
 * 注意：关联订单时订单须已确认（pending / 已取消 / 已完成的订单后端会 409 拒绝建发货单）。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, invalidateRelated, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, useDebouncedValue, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { DatePicker } from "../components/DatePicker";
import { formatMoney } from "../currency";
import { shanghaiDateKey } from "../local-date";

type ShipmentStatus = "draft" | "shipped" | "in_transit" | "delivered" | "exception";

interface Shipment {
  id: string;
  shipmentNo: string;
  dealId: string;
  dealTitle: string;
  customerName: string;
  courier: string;
  trackingCode: string;
  status: ShipmentStatus;
  shippedAt: string;
  estimatedArrival: string;
  orderId?: string;
  orderNo?: string;
  destinationCountry?: string;
  destinationPort?: string;
  destinationAddress?: string;
  note?: string;
  companyOrderNo?: string;
  updatedAt: string;
}

const STATUS_LABEL: Record<ShipmentStatus, string> = {
  draft: "草稿",
  shipped: "已发货",
  in_transit: "运输中",
  delivered: "已签收",
  exception: "异常",
};

const STATUS_TONE: Record<ShipmentStatus, "muted" | "info" | "amber" | "green" | "rose"> = {
  draft: "muted",
  shipped: "info",
  in_transit: "amber",
  delivered: "green",
  exception: "rose",
};

interface FormState {
  trackingCode: string;
  shipmentNo: string;
  orderId: string;
  customerName: string;
  courier: string;
  status: ShipmentStatus;
  shippedAt: string;
  estimatedArrival: string;
  destinationCountry: string;
  destinationPort: string;
  note: string;
}

const EMPTY_FORM: FormState = {
  trackingCode: "",
  shipmentNo: "",
  orderId: "",
  customerName: "",
  courier: "",
  status: "draft",
  shippedAt: "",
  estimatedArrival: "",
  destinationCountry: "",
  destinationPort: "",
  note: "",
};

export function Shipments() {
  const { user } = useAuth();
  // 财务收紧（2026-12-25）：发货只读，新建/编辑/删除/同步物流隐藏。
  const canWrite = ["sales", "manager", "admin", "super_admin"].includes(user?.role || "");
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Shipment | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  // 服务端分页+搜索：客户/发货单变多时不全量拉到前端过滤渲染。
  const [page, setPage] = useState(1);
  // 删除乐观移除：确认后立刻消失，不等后端落库+重取；失败恢复。
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const [deletingId, setDeletingId] = useState("");
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [debouncedKeyword]);
  const q = useQuery(`shipments-${debouncedKeyword}-${page}`, () =>
    apiClient<{ shipments: Shipment[]; total: number }>(
      `/api/tools/shipments?page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const rows = (q.data?.shipments ?? []).filter((r) => !removedIds.has(r.id));
  const total = Math.max(0, (q.data?.total ?? 0) - removedIds.size);
  useEffect(() => {
    if (!q.data || q.stale || removedIds.size === 0) return;
    const present = new Set((q.data.shipments ?? []).map((r) => r.id));
    if ([...removedIds].some((id) => !present.has(id))) {
      setRemovedIds((prev) => new Set([...prev].filter((id) => present.has(id))));
    }
  }, [q.data, q.stale, removedIds]);
  // 关联订单/客户都下拉选，不再手填订单 id / 客户名。
  const ordersQ = useQuery("shipments-orders", () =>
    apiClient<{ orders: Array<{ id: string; orderNo: string; companyOrderNo?: string; customerName: string; status: string; amount: number; currency: string }> }>("/api/orders?page=1&pageSize=100"),
  );
  const customersQ = useQuery("shipments-customers", () =>
    apiClient<{ customers: Array<{ id: string; company: string; billingName?: string; companyFullName?: string; country?: string }> }>("/api/customers?scope=team&page=1&pageSize=100"),
  );
  const orderOptions = ordersQ.data?.orders ?? [];
  const customerOptions = customersQ.data?.customers ?? [];
  // 客户名统一优先级：开票名 > 公司全称 > 简称，与单据/订单一致。
  const customerDisplayName = (c: { company: string; billingName?: string; companyFullName?: string }) =>
    c.billingName || c.companyFullName || c.company;
  const ORDER_STATUS_LABEL: Record<string, string> = {
    pending: "待确认（不能关联，先去订单页确认）", confirmed: "已确认", in_production: "生产中",
    ready_to_ship: "待发货", shipped: "已发货", delivered: "已签收", completed: "已完成（不能关联）", cancelled: "已取消（不能关联）",
  };

  async function syncAll() {
    setSyncing(true);
    setSyncNote("");
    try {
      const result = await apiClient<{ updated: number; total: number }>("/api/tools/shipments/sync-all", {
        method: "POST",
        timeoutMs: 120_000,
      });
      setSyncNote(`已同步 ${result.updated} / ${result.total} 单`);
      invalidateRelated("shipments");
      await q.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "同步失败，请重试");
    } finally {
      setSyncing(false);
    }
  }

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (s: Shipment) => {
    const initialForm: FormState = {
      trackingCode: s.trackingCode || "",
      shipmentNo: s.shipmentNo || "",
      orderId: s.orderId || "",
      customerName: s.customerName || "",
      courier: s.courier || "",
      status: s.status,
      shippedAt: shanghaiDateKey(s.shippedAt || ""),
      estimatedArrival: shanghaiDateKey(s.estimatedArrival || ""),
      destinationCountry: s.destinationCountry || "",
      destinationPort: s.destinationPort || "",
      note: s.note || "",
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setEditing(s);
  };

  const save = async () => {
    if (!form.trackingCode.trim() && !form.shipmentNo.trim()) {
      setSaveError("运单号和发货单号至少填一个。");
      return;
    }
    if (form.status !== "draft" && !form.shippedAt.trim()) {
      setSaveError("物流状态不是草稿时，发货时间必填。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient("/api/tools/shipments", {
        method: "POST",
        body: JSON.stringify({
          ...(editing ? { id: editing.id } : {}),
          trackingCode: form.trackingCode.trim(),
          shipmentNo: form.shipmentNo.trim(),
          orderId: form.orderId.trim(),
          customerName: form.customerName.trim(),
          courier: form.courier.trim(),
          status: form.status,
          shippedAt: form.shippedAt.trim(),
          estimatedArrival: form.estimatedArrival.trim(),
          destinationCountry: form.destinationCountry.trim(),
          destinationPort: form.destinationPort.trim(),
          note: form.note.trim(),
        }),
      });
      invalidateRelated("shipments");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (s: Shipment) => {
    if (deletingId) return;
    if (!await confirmDialog(`确定删除发货单「${s.trackingCode || s.shipmentNo || s.id}」吗？`, { danger: true })) return;
    setDeletingId(s.id);
    setRemovedIds((prev) => new Set(prev).add(s.id));
    try {
      await apiClient(`/api/tools/shipments/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      invalidateRelated("shipments");
      // 删掉本页最后一条且不在第一页：回上一页，别停在空页上。
      if (rows.length <= 1 && page > 1) setPage((p) => p - 1);
      else await q.refetch();
      toast.success("发货单已删除。");
    } catch (err) {
      setRemovedIds((prev) => { const next = new Set(prev); next.delete(s.id); return next; });
      toast.error(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingId("");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>发货跟踪</h1>
          <p>
            {q.data ? `${total} 张发货单` : "加载中"}
            {syncNote ? ` · ${syncNote}` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { invalidateRelated("shipments"); await q.refetch(); }} />
          {canWrite && (<>
            <Button magnetic onClick={syncAll} disabled={syncing}>
              {syncing ? "同步中…" : "同步全部物流"}
            </Button>
            <Button magnetic onClick={openCreate}>新建发货单</Button>
          </>)}
        </div>
      </div>

      <div className="toolbar">
        <Input
          placeholder="搜索运单号、客户、承运商…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 && total === 0 ? (
          <ListEmptyState noun="发货单" keyword={keyword} onClear={() => setKeyword("")} title="还没有发货单" hint={canWrite ? "订单发货后，在这里跟踪承运商物流状态；也可以手工建。" : "发货单由销售建立后会出现在这里。"} action={canWrite ? <Button variant="subtle" onClick={openCreate}>新建发货单</Button> : undefined} />
        ) : (
          <Table<Shipment>
            columns={[
              {
                key: "trackingCode",
                label: "运单号",
                render: (r) => <span className="cell-primary">{r.trackingCode || r.shipmentNo || "未填单号"}</span>,
              },
              { key: "orderId", label: "订单号", render: (r) => { const o = orderOptions.find((x) => x.id === r.orderId); return r.companyOrderNo || o?.companyOrderNo || r.orderNo || o?.orderNo || r.dealTitle || (r.shipmentNo ? `独立发货单 ${r.shipmentNo}` : "未关联订单"); } },
              { key: "shipmentNo", label: "发货单号", render: (r) => r.shipmentNo || "—" },
              { key: "customerName", label: "客户", render: (r) => r.customerName || "未填客户" },
              {
                key: "status",
                label: "物流状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]} dot>{STATUS_LABEL[r.status]}</Badge>,
              },
              { key: "courier", label: "承运商", render: (r) => r.courier || "—" },
              { key: "destinationCountry", label: "目的地", render: (r) => [r.destinationCountry, r.destinationPort].filter(Boolean).join(" / ") || "—" },
              { key: "estimatedArrival", label: "预计到达", render: (r) => shanghaiDateKey(r.estimatedArrival || "") || "—" },
              { key: "shippedAt", label: "发货时间", render: (r) => shanghaiDateKey(r.shippedAt || "") || "—" },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {canWrite ? (<>
                      <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                      <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
                    </>) : <span style={{ color: "var(--muted)", fontSize: 13 }}>只读</span>}
                  </span>
                ),
              },
            ]}
            rows={rows}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建发货单" : `编辑发货单：${editing?.trackingCode || editing?.shipmentNo}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              运单号（承运商单号）*
              <Input value={form.trackingCode} onChange={(e) => setForm({ ...form, trackingCode: e.target.value })} placeholder="例如：SF1234567890" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              发货单号（内部编号，可留空）
              <Input value={form.shipmentNo} onChange={(e) => setForm({ ...form, shipmentNo: e.target.value })} placeholder="例如：SHIP-2026-001" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              关联订单（下拉选择，可留空；订单须已确认才能关联）
              <Select
                value={form.orderId}
                onChange={(e) => {
                  const order = orderOptions.find((o) => o.id === e.target.value);
                  // 已填客户名不被选订单无条件覆盖；只有客户名为空时才用订单客户带入。
                  setForm({ ...form, orderId: e.target.value, customerName: form.customerName.trim() ? form.customerName : (order?.customerName || "") });
                }}
              >
                <option value="">{ordersQ.loading ? "订单加载中…" : "不关联订单（独立发货单）"}</option>
                {form.orderId && !orderOptions.some((o) => o.id === form.orderId) && <option value={form.orderId}>当前关联订单（不在前100条）</option>}
                {orderOptions.map((o) => (
                  <option key={o.id} value={o.id} disabled={["pending", "cancelled", "completed"].includes(o.status)}>
                    {o.companyOrderNo || o.orderNo} · {o.customerName} · {ORDER_STATUS_LABEL[o.status] || o.status} · {formatMoney(o.currency || "USD", Number(o.amount || 0))}
                  </option>
                ))}
              </Select>
              {orderOptions.some((o) => o.status === "pending") && (
                <span style={{ fontSize: 13, color: "var(--muted)" }}>灰色的待确认订单不能关联：先去「订单」页点行内「确认订单」。</span>
              )}
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              客户（下拉选择）
              <Select value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })}>
                <option value="">{customersQ.loading ? "客户加载中…" : "请选择客户"}</option>
                {form.customerName && !customerOptions.some((c) => customerDisplayName(c) === form.customerName) && (
                  <option value={form.customerName}>{form.customerName}（当前值）</option>
                )}
                {customerOptions.map((c) => (
                  <option key={c.id} value={customerDisplayName(c)}>{customerDisplayName(c)}{c.country ? `（${c.country}）` : ""}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              承运商
              <Input value={form.courier} onChange={(e) => setForm({ ...form, courier: e.target.value })} placeholder="例如：DHL / FedEx / 顺丰" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>目的国家<Input value={form.destinationCountry} onChange={(e) => setForm({ ...form, destinationCountry: e.target.value })} /></label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>目的港<Input value={form.destinationPort} onChange={(e) => setForm({ ...form, destinationPort: e.target.value })} /></label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>备注<Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              物流状态
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ShipmentStatus })}>
                {(Object.keys(STATUS_LABEL) as ShipmentStatus[]).map((s) => (
                  <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                ))}
              </Select>
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                发货时间{form.status !== "draft" ? " *" : "（草稿可空）"}
                <DatePicker value={form.shippedAt} onChange={(v) => setForm({ ...form, shippedAt: v })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                预计到达
                <DatePicker value={form.estimatedArrival} onChange={(v) => setForm({ ...form, estimatedArrival: v })} />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving || (Boolean(editing) && !isFormDirty(form, formBaseline))}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

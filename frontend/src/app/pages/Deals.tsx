/**
 * 商机：看板视图（学 Twenty 的 Kanban）+ 新建 / 编辑 / 删除。
 * 七个阶段：询盘 → 已联系 → 已报价 → 样品 → 谈判 → 成交 / 丢单。
 * 卡片可拖拽到目标阶段列改阶段，下拉保留作键盘/触屏兜底；顶部可搜索筛选。
 * 后端：GET /api/deals、POST /api/deals、PATCH /api/deals/:id、PATCH /api/deals/:id/stage、
 * DELETE /api/deals/:id（backend/src/routes/deals.ts）。
 * 注意：新建/编辑时客户、标题、产品、数量、单价、下一步、下一步时间都是后端必填；
 * 删除有关联单据的商机时后端会 400 拒绝，须先处理单据。
 */
import { useEffect, useMemo, useState } from "react";
import { DEAL_STAGES, api, apiClient } from "../api";
import type { Customer, Deal, DealStage } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Button, Card, CurrencyInput, EmptyState, ErrorState, Input, Modal, Select, Spinner } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { DatePicker } from "../components/DatePicker";
import { confirmDialog } from "../components/Confirm";
import { useRoute } from "../router";

interface FormState {
  customerId: string;
  title: string;
  product: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
}

const EMPTY_FORM: FormState = {
  customerId: "",
  title: "",
  product: "",
  quantity: "1",
  unitPrice: "",
  currency: "USD",
  nextAction: "",
  nextActionAt: "",
  expectedCloseAt: "",
};

export function Deals() {
  const route = useRoute();
  const highlightId = route.query.get("id") || "";
  useEffect(() => {
    if (!highlightId) return;
    const t = window.setTimeout(() => {
      document.querySelector(`[data-deal-id="${CSS.escape(highlightId)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 300);
    return () => window.clearTimeout(t);
  }, [highlightId]);
  const { user } = useAuth();
  const canDeleteDeal = ["manager", "admin", "super_admin"].includes(user?.role || "");
  const toast = useToast();
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Deal | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [stageChangingId, setStageChangingId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [dragDealId, setDragDealId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const q = useQuery("deals", () => api.deals.list());
  // 新建/编辑商机要选客户：团队客户列表。
  const customersQ = useQuery("customers-team", () => api.customers.list("team"));
  const customers: Customer[] = customersQ.data?.customers ?? [];
  const allDeals = q.data?.deals ?? [];
  const companyById = useMemo(() => new Map(customers.map((c) => [c.id, c.company])), [customers]);
  const deals = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return allDeals;
    return allDeals.filter((d) =>
      [d.title, d.product, d.nextAction, companyById.get(d.customerId)].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [allDeals, keyword, companyById]);
  const byStage = (stage: string) => deals.filter((d) => d.stage === stage);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (d: Deal) => {
    setForm({
      customerId: d.customerId,
      title: d.title,
      product: d.product || "",
      quantity: String(d.quantity ?? 1),
      unitPrice: String(d.unitPrice ?? ""),
      currency: d.currency || "USD",
      nextAction: d.nextAction || "",
      nextActionAt: (d.nextActionAt || "").slice(0, 10),
      expectedCloseAt: (d.expectedCloseAt || "").slice(0, 10),
    });
    setSaveError(null);
    setEditing(d);
  };

  const refresh = async () => {
    invalidateQueries("deals");
    await q.refetch();
  };

  const save = async () => {
    if (!form.customerId) {
      setSaveError("请先选一个客户。");
      return;
    }
    if (!form.title.trim()) {
      setSaveError("商机标题必填。");
      return;
    }
    if (!form.product.trim()) {
      setSaveError("产品必填。");
      return;
    }
    if (!form.nextAction.trim() || !form.nextActionAt.trim()) {
      setSaveError("下一步动作和下一步时间必填（后端要求）。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        customerId: form.customerId,
        title: form.title.trim(),
        product: form.product.trim(),
        quantity: Number(form.quantity) || 0,
        unitPrice: Number(form.unitPrice) || 0,
        currency: form.currency,
        nextAction: form.nextAction.trim(),
        nextActionAt: form.nextActionAt.trim(),
        expectedCloseAt: form.expectedCloseAt.trim(),
      };
      if (showCreate) {
        await apiClient("/api/deals", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/deals/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      await refresh();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const changeStage = async (d: Deal, stage: DealStage) => {
    if (stage === d.stage) return;
    setStageChangingId(d.id);
    try {
      await apiClient(`/api/deals/${encodeURIComponent(d.id)}/stage`, {
        method: "PATCH",
        body: JSON.stringify({ stage }),
      });
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "改阶段失败");
    } finally {
      setStageChangingId(null);
    }
  };

  const remove = async (d: Deal) => {
    if (!await confirmDialog(`确定删除商机「${d.title}」吗？它的跟进事件和待办会一起删掉；有关联单据时删不了。`, { danger: true })) return;
    try {
      await apiClient(`/api/deals/${encodeURIComponent(d.id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>商机</h1>
          <p>{q.data ? `${deals.length} / ${allDeals.length} 个商机` : "加载中"} · 按阶段看板，可拖拽卡片改阶段</p>
        </div>
        <Button magnetic onClick={openCreate}>新建商机</Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索商机、产品、客户、下一步…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 300 }} />
        {keyword.trim() && deals.length === 0 && !q.loading && <span style={{ color: "var(--muted)", fontSize: 13 }}>没有匹配的商机</span>}
      </div>

      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : allDeals.length === 0 ? (
        <Card>
          <EmptyState compact title="没有商机" hint="客户推进到报价阶段后，会自动出现在这里；也可以点右上角「新建商机」手工建。" />
        </Card>
      ) : (
        <div className="kanban">
          {DEAL_STAGES.map((stage) => {
            const list = byStage(stage);
            const total = list.reduce((s, d) => s + d.amount, 0);
            return (
              <div
                key={stage}
                className="kanban-col"
                onDragOver={(e) => { e.preventDefault(); setDragOverStage(stage); }}
                onDragLeave={() => setDragOverStage((v) => (v === stage ? null : v))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverStage(null);
                  const id = e.dataTransfer.getData("text/plain") || dragDealId;
                  const deal = allDeals.find((d) => d.id === id);
                  setDragDealId(null);
                  if (deal) void changeStage(deal, stage as DealStage);
                }}
                style={dragOverStage === stage ? { outline: "2px dashed var(--accent, #d97706)", outlineOffset: -2 } : undefined}
              >
                <div className="kanban-col-head">
                  <span className="kanban-col-title">{stage}</span>
                  <span className="kanban-col-count">
                    {list.length} · ¥{total.toLocaleString()}
                  </span>
                </div>
                {list.length === 0 && <div className="kanban-col-empty">暂无商机</div>}
                {list.map((d: Deal, i: number) => (
                  <div
                    key={d.id}
                    data-deal-id={d.id}
                    className={`kanban-card kanban-card-enter${d.id === highlightId ? " is-highlight" : ""}`}
                    style={{ "--i": i, cursor: "grab", opacity: dragDealId === d.id ? 0.5 : 1 } as React.CSSProperties}
                    draggable={stageChangingId !== d.id}
                    onDragStart={(e) => { setDragDealId(d.id); e.dataTransfer.setData("text/plain", d.id); e.dataTransfer.effectAllowed = "move"; }}
                    onDragEnd={() => { setDragDealId(null); setDragOverStage(null); }}
                  >
                    <div className="kanban-card-title">{d.title}<SampleBadge name={d.title} /></div>
                    <div className="kanban-card-meta">
                      {d.product || "—"} · {d.quantity} × ¥{d.unitPrice.toLocaleString()}
                    </div>
                    <div className="kanban-card-meta num">¥{d.amount.toLocaleString()} {d.currency || ""}</div>
                    {d.nextAction && <div className="kanban-card-meta">下一步：{d.nextAction}</div>}
                    <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center" }}>
                      <Select
                        value={d.stage}
                        disabled={stageChangingId === d.id}
                        onChange={(e) => changeStage(d, e.target.value as DealStage)}
                        style={{ flex: 1, fontSize: 12 }}
                        aria-label="改阶段"
                      >
                        {DEAL_STAGES.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </Select>
                      <button className="btn btn-ghost" onClick={() => openEdit(d)}>编辑</button>
                      {canDeleteDeal && <button className="btn btn-ghost" onClick={() => remove(d)}>删除</button>}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建商机" : `编辑商机：${editing?.title}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              客户 *
              <Select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
                <option value="">— 请选择客户 —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.company}（{c.country}）
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              商机标题 *
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：阿联酋经销商首批订单" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              产品 *
              <Input value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} placeholder="产品名" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                数量
                <Input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单价
                <Input value={form.unitPrice} onChange={(e) => setForm({ ...form, unitPrice: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 100 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              下一步动作 *
              <Input value={form.nextAction} onChange={(e) => setForm({ ...form, nextAction: e.target.value })} placeholder="例如：发报价单" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                下一步时间 *
                <DatePicker value={form.nextActionAt} onChange={(v) => setForm({ ...form, nextActionAt: v })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                预计成交日
                <DatePicker value={form.expectedCloseAt} onChange={(v) => setForm({ ...form, expectedCloseAt: v })} />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

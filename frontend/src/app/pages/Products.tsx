/**
 * 产品维护：产品档案列表 + 新增 / 编辑 / 删除产品。
 * 后端：GET /api/tools/products、POST /api/tools/products（新建；传 id 即按 id 更新）、
 * DELETE /api/tools/products/:id（backend/src/routes/tools.ts）。
 * 注意：产品档案没有库存字段，「库存/状态」列暂无数据可填，显示为 —。
 * 注意：后端没有单独的 PATCH /api/tools/products/:id，编辑走 POST 带 id 的 upsert。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

export interface Product {
  id: string;
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  price: number;
  currency: string;
  hsCode?: string;
  updatedAt: string;
}

interface FormState {
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  price: string;
  currency: string;
  hsCode: string;
}

const EMPTY_FORM: FormState = {
  nameZh: "",
  nameEn: "",
  model: "",
  category: "",
  price: "",
  currency: "USD",
  hsCode: "",
};

export function Products() {
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const q = useQuery("products", () => apiClient<{ products: Product[]; categories: string[] }>("/api/tools/products"));
  const rows = useMemo(() => {
    const list = q.data?.products ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((p) =>
      [p.nameZh, p.nameEn, p.model, p.category].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (p: Product) => {
    setForm({
      nameZh: p.nameZh,
      nameEn: p.nameEn || "",
      model: p.model || "",
      category: p.category || "",
      price: String(p.price ?? ""),
      currency: p.currency || "USD",
      hsCode: p.hsCode || "",
    });
    setSaveError(null);
    setEditing(p);
  };

  async function save() {
    if (!form.nameZh.trim()) {
      setSaveError("请填写产品名称");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient("/api/tools/products", {
        method: "POST",
        body: JSON.stringify({
          ...(editing ? { id: editing.id } : {}),
          nameZh: form.nameZh.trim(),
          nameEn: form.nameEn.trim(),
          model: form.model.trim(),
          category: form.category.trim(),
          price: Number(form.price) || 0,
          currency: form.currency.trim() || "USD",
          hsCode: form.hsCode.trim(),
        }),
      });
      invalidateQueries("products");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  const remove = async (p: Product) => {
    if (!await confirmDialog(`确定删除产品「${p.nameZh}」吗？删除后报价、商机里引用它的地方将只剩名称。`, { danger: true })) return;
    try {
      await apiClient(`/api/tools/products/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      invalidateQueries("products");
      await q.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>产品</h1>
          <p>{q.data ? `${rows.length} 个产品` : "加载中"} · 产品档案，用于报价、商机与独立站上架</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("products");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新增产品</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索产品名称、型号、类别…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有产品" hint="点右上角「新增产品」录入第一个产品档案。" />
        ) : (
          <Table<Product>
            columns={[
              {
                key: "nameZh",
                label: "产品名称",
                render: (r) => (
                  <span className="cell-primary">
                    {r.nameZh}
                    {r.nameEn ? <span style={{ color: "var(--muted)", fontSize: 12 }}> · {r.nameEn}</span> : null}
                  </span>
                ),
              },
              { key: "model", label: "SKU / 型号", render: (r) => r.model || "—" },
              { key: "category", label: "类别", render: (r) => (r.category ? <Badge tone="muted">{r.category}</Badge> : "—") },
              { key: "price", label: "单价", render: (r) => `${r.currency || "USD"} ${Number(r.price || 0).toLocaleString()}` },
              { key: "stock", label: "库存 / 状态", render: () => "—" },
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
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新增产品" : `编辑产品：${editing?.nameZh}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              产品名称（中文）*
              <Input value={form.nameZh} onChange={(e) => setForm({ ...form, nameZh: e.target.value })} placeholder="例如：越野车顶行李架" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              英文名称
              <Input value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} placeholder="例如：Roof Rack" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              SKU / 型号
              <Input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="例如：RR-2026-A" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              类别
              <Input
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="例如：车顶装备"
                list="product-categories"
              />
              <datalist id="product-categories">
                {(q.data?.categories ?? []).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单价
                <Input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} inputMode="decimal" placeholder="0" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                币种
                <Select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                  <option value="USD">USD</option>
                  <option value="CNY">CNY</option>
                  <option value="EUR">EUR</option>
                  <option value="AED">AED</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              HS 编码
              <Input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} placeholder="报关用 HS 编码，可留空" />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button magnetic onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * 产品维护：产品档案列表 + 新增 / 编辑 / 删除产品。
 * 后端：GET /api/tools/products、POST /api/tools/products（新建；传 id 即按 id 更新）、
 * DELETE /api/tools/products/:id（backend/src/routes/tools.ts）。
 * MOQ / 库存与其它字段一样可编辑，列表直接显示真实值，没填显示 —。
 * 注意：后端没有单独的 PATCH /api/tools/products/:id，编辑走 POST 带 id 的 upsert。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, invalidateRelated, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, useDebouncedValue, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

export interface Product {
  id: string;
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  price: number;
  currency: string;
  moq?: number;
  stock?: number;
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
  moq: string;
  stock: string;
  hsCode: string;
}

const EMPTY_FORM: FormState = {
  nameZh: "",
  nameEn: "",
  model: "",
  category: "",
  price: "",
  currency: "USD",
  moq: "",
  stock: "",
  hsCode: "",
};

export function Products() {
  const toast = useToast();
  const { user } = useAuth();
  const canWrite = ["super_admin","admin","manager"].includes(user?.role || "");
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"nameZh" | "price" | "moq" | "stock", string>>>({});
  // 服务端分页+搜索（同发货页口径）。
  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [debouncedKeyword]);
  const q = useQuery(`products-${debouncedKeyword}-${page}`, () =>
    apiClient<{ products: Product[]; categories: string[]; total: number }>(
      `/api/tools/products?page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const rows = q.data?.products ?? [];
  const total = q.data?.total ?? 0;

  const numberError = (label: string, raw: string) => {
    const trimmed = raw.trim().replace(/[,，\s]/g, "");
    if (!trimmed) return undefined;
    const value = Number(trimmed);
    return Number.isFinite(value) && value >= 0 ? undefined : `${label}不能小于 0，请填大于等于 0 的数字。`;
  };
  const updateField = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (key === "nameZh") next.nameZh = value.trim() ? undefined : "请填写产品名称。";
      if (key === "price") next.price = numberError("单价", value);
      if (key === "moq") next.moq = numberError("MOQ（最小起订量）", value);
      if (key === "stock") next.stock = numberError("库存", value);
      return next;
    });
  };

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setFieldErrors({});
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
      moq: p.moq === undefined || p.moq === null ? "" : String(p.moq),
      stock: p.stock === undefined || p.stock === null ? "" : String(p.stock),
      hsCode: p.hsCode || "",
    });
    setSaveError(null);
    setFieldErrors({});
    setEditing(p);
  };

  async function save() {
    const errors = {
      nameZh: form.nameZh.trim() ? undefined : "请填写产品名称。",
      price: numberError("单价", form.price),
      moq: numberError("MOQ（最小起订量）", form.moq),
      stock: numberError("库存", form.stock),
    };
    setFieldErrors(errors);
    const messages = Object.values(errors).filter(Boolean);
    if (messages.length) {
      setSaveError(messages.join(" "));
      return;
    }
    const parseOptionalNumber = (raw: string): number | undefined => {
      const trimmed = raw.trim().replace(/[,，\s]/g, "");
      return trimmed ? Number(trimmed) : undefined;
    };
    const price = parseOptionalNumber(form.price);
    const moq = parseOptionalNumber(form.moq);
    const stock = parseOptionalNumber(form.stock);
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
          ...(price !== undefined ? { price } : {}),
          currency: form.currency.trim() || "USD",
          // 编辑时留空传 null 清空原值；新建留空不传。
          ...(moq !== undefined ? { moq } : editing ? { moq: null } : {}),
          ...(stock !== undefined ? { stock } : editing ? { stock: null } : {}),
          hsCode: form.hsCode.trim(),
        }),
      });
      invalidateRelated("products");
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
      invalidateRelated("products");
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
          <p>{q.data ? `${total} 个产品` : "加载中"} · 产品档案，用于报价、商机与独立站上架</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          {canWrite && <Button magnetic onClick={openCreate}>新增产品</Button>}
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
          <ListEmptyState noun="产品" keyword={keyword} onClear={() => setKeyword("")} title="还没有产品" hint={canWrite ? "录入第一个产品档案。" : "产品由主管录入后会出现在这里，财务只读。"} action={canWrite ? <Button variant="subtle" onClick={openCreate}>新增产品</Button> : undefined} />
        ) : (
          <Table<Product>
            columns={[
              {
                key: "nameZh",
                label: "产品名称",
                render: (r) => (
                  <span className="cell-primary">
                    {r.nameZh}
                    {r.nameEn ? <span style={{ color: "var(--muted)", fontSize: 13 }}> · {r.nameEn}</span> : null}
                  </span>
                ),
              },
              { key: "model", label: "SKU / 型号", render: (r) => r.model || "—" },
              { key: "category", label: "类别", render: (r) => (r.category ? <Badge tone="muted">{r.category}</Badge> : "—") },
              { key: "price", label: "单价", render: (r) => `${r.currency || "USD"} ${Number(r.price || 0).toLocaleString()}` },
              { key: "moq", label: "MOQ", render: (r) => (r.moq === undefined || r.moq === null ? "—" : Number(r.moq).toLocaleString()) },
              { key: "stock", label: "库存", render: (r) => (r.stock === undefined || r.stock === null ? "—" : Number(r.stock).toLocaleString()) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {canWrite ? <><button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button></> : <span style={{color:"var(--muted)",fontSize:13}}>只读</span>}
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
        <Modal title={showCreate ? "新增产品" : `编辑产品：${editing?.nameZh}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div className="form-grid-2" style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              产品名称（中文）*
              <Input value={form.nameZh} onChange={(e) => updateField("nameZh", e.target.value)} placeholder="例如：越野车顶行李架" aria-invalid={Boolean(fieldErrors.nameZh)} />
              {fieldErrors.nameZh && <span className="field-error">{fieldErrors.nameZh}</span>}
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
            <div className="product-price-row" style={{ display: "flex", gap: 12 }}>
              <label className="product-price-field" style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单价
                <Input value={form.price} onChange={(e) => updateField("price", e.target.value)} inputMode="decimal" placeholder="0" aria-invalid={Boolean(fieldErrors.price)} />
                {fieldErrors.price && <span className="field-error">{fieldErrors.price}</span>}
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                MOQ（最小起订量）
                <Input value={form.moq} onChange={(e) => updateField("moq", e.target.value)} inputMode="decimal" placeholder="例如：100" aria-invalid={Boolean(fieldErrors.moq)} />
                {fieldErrors.moq && <span className="field-error">{fieldErrors.moq}</span>}
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                库存
                <Input value={form.stock} onChange={(e) => updateField("stock", e.target.value)} inputMode="decimal" placeholder="例如：500" aria-invalid={Boolean(fieldErrors.stock)} />
                {fieldErrors.stock && <span className="field-error">{fieldErrors.stock}</span>}
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              HS 编码
              <Input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} placeholder="报关用 HS 编码，可留空" />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

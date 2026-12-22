/**
 * 产品维护：产品档案列表 + 新增 / 编辑 / 删除产品。
 * 后端：GET /api/tools/products、POST /api/tools/products（新建；传 id 即按 id 更新）、
 * DELETE /api/tools/products/:id（backend/src/routes/tools.ts）。
 * MOQ / 库存与其它字段一样可编辑，列表直接显示真实值，没填显示 —。
 * 注意：后端没有单独的 PATCH /api/tools/products/:id，编辑走 POST 带 id 的 upsert。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, invalidateRelated, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, useDebouncedValue, RefreshButton } from "../components/ui";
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
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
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
      moq: p.moq === undefined || p.moq === null ? "" : String(p.moq),
      stock: p.stock === undefined || p.stock === null ? "" : String(p.stock),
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
    // 数字字段解析失败明确报错，不静默存成 0；MOQ/库存留空表示没填（编辑保存会清空原值）。
    const parseOptionalNumber = (label: string, raw: string): number | undefined | null => {
      const trimmed = raw.trim().replace(/[,，\s]/g, "");
      if (!trimmed) return undefined;
      const value = Number(trimmed);
      if (!Number.isFinite(value) || value < 0) {
        setSaveError(`${label}「${raw}」不是大于等于 0 的数字，请改好再保存。`);
        return null;
      }
      return value;
    };
    const price = parseOptionalNumber("单价", form.price);
    if (price === null) return;
    const moq = parseOptionalNumber("MOQ（最小起订量）", form.moq);
    if (moq === null) return;
    const stock = parseOptionalNumber("库存", form.stock);
    if (stock === null) return;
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
          <ListEmptyState noun="产品" keyword={keyword} onClear={() => setKeyword("")} title="还没有产品" hint="录入第一个产品档案。" action={<Button variant="subtle" onClick={openCreate}>新增产品</Button>} />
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
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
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
            <div className="product-price-row" style={{ display: "flex", gap: 12 }}>
              <label className="product-price-field" style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单价
                <Input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} inputMode="decimal" placeholder="0" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                MOQ（最小起订量）
                <Input value={form.moq} onChange={(e) => setForm({ ...form, moq: e.target.value })} inputMode="decimal" placeholder="例如：100" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                库存
                <Input value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} inputMode="decimal" placeholder="例如：500" />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              HS 编码
              <Input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} placeholder="报关用 HS 编码，可留空" />
            </label>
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

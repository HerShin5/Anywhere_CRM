/**
 * 产品维护：产品档案列表 + 新增产品。
 * 后端：GET /api/tools/products、POST /api/tools/products（backend/src/routes/tools.ts）。
 * 注意：产品档案没有库存字段，「库存/状态」列暂无数据可填，显示为 —。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

export interface Product {
  id: string;
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  price: number;
  currency: string;
  updatedAt: string;
}

export function Products() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  const [price, setPrice] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const q = useQuery("products", () => apiClient<{ products: Product[]; categories: string[] }>("/api/tools/products"));
  const rows = useMemo(() => {
    const list = q.data?.products ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((p) =>
      [p.nameZh, p.nameEn, p.model, p.category].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function submit() {
    if (!name.trim()) {
      setFormError("请填写产品名称");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await apiClient("/api/tools/products", {
        method: "POST",
        body: JSON.stringify({ nameZh: name.trim(), model: sku.trim(), price: Number(price) || 0 }),
      });
      setName("");
      setSku("");
      setPrice("");
      setShowForm(false);
      invalidateQueries("products");
      await q.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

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
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "取消" : "新增产品"}</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Input placeholder="产品名称（必填）" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 220 }} />
            <Input placeholder="SKU / 型号" value={sku} onChange={(e) => setSku(e.target.value)} style={{ width: 180 }} />
            <Input placeholder="单价（USD）" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" style={{ width: 140 }} />
            <Button disabled={saving} onClick={submit}>
              {saving ? "保存中…" : "保存"}
            </Button>
            {formError && <span style={{ color: "var(--danger, #be123c)", fontSize: 13 }}>{formError}</span>}
          </div>
        </Card>
      )}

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
                    {r.nameEn ? <span style={{ color: "var(--muted, #888)", fontSize: 12 }}> · {r.nameEn}</span> : null}
                  </span>
                ),
              },
              { key: "model", label: "SKU / 型号", render: (r) => r.model || "—" },
              { key: "category", label: "类别", render: (r) => (r.category ? <Badge tone="muted">{r.category}</Badge> : "—") },
              { key: "price", label: "单价", render: (r) => `${r.currency || "USD"} ${Number(r.price || 0).toLocaleString()}` },
              { key: "stock", label: "库存 / 状态", render: () => "—" },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

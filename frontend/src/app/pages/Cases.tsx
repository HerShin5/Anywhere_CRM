/**
 * 成功案例：案例列表 + 新建 + 发布。
 * 后端：GET/POST /api/case-studies，PATCH /api/case-studies/:id/publish
 * （backend/src/routes/workspace.ts）。后端没有案例全量编辑/删除接口，
 * 已建案例只能发布（草稿 → 已发布）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, TableSkeleton, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface CaseStudy {
  id: string;
  title: string;
  customer: string;
  country: string;
  product: string;
  industry: string;
  result: string;
  story: string;
  reusablePoints: string;
  status: "draft" | "published";
  updatedAt: string;
}

const emptyForm = { title: "", customer: "", country: "", product: "", industry: "", result: "", story: "", reusablePoints: "" };

export function Cases() {
  const { user } = useAuth();
  const [serverCanWrite, setServerCanWrite] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<CaseStudy | null>(null);
  const [form, setForm] = useState(emptyForm);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const q = useQuery("cases", async () => {
    const data = await apiClient<{ caseStudies: CaseStudy[]; canWrite?: boolean }>("/api/case-studies");
    setServerCanWrite(data.canWrite === true);
    return data;
  });
  // 本地角色与服务端 canWrite 双守：任一不是超管，新建入口/弹窗都不露。
  const canWrite = user?.role === "super_admin" && serverCanWrite;
  const rows = useMemo(() => {
    // 非超管只看已发布：后端已过滤，前端再守一道防缓存/旧数据露草稿。
    const list = (q.data?.caseStudies ?? []).filter((c) => canWrite || c.status === "published");
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) =>
      [c.title, c.customer, c.country, c.product, c.industry, c.result].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword, canWrite]);

  async function refresh() {
    invalidateQueries("cases");
    await q.refetch();
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(c: CaseStudy) {
    setEditing(c);
    setForm({ title: c.title, customer: c.customer || "", country: c.country || "", product: c.product || "", industry: c.industry || "", result: c.result || "", story: c.story || "", reusablePoints: c.reusablePoints || "" });
    setFormError("");
    setShowCreate(true);
  }

  async function remove(c: CaseStudy) {
    if (!await confirmDialog(`确定删除成功案例「${c.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(c.id);
    try {
      await apiClient(`/api/case-studies/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally { setBusyId(""); }
  }

  async function create() {
    if (!form.title.trim()) {
      setFormError("请填写案例标题");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      if (editing) {
        await apiClient(`/api/case-studies/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      } else {
        await apiClient("/api/case-studies", {
          method: "POST",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      }
      setForm(emptyForm);
      closeModal();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    } finally {
      setSaving(false);
    }
  }

  async function publish(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/case-studies/${encodeURIComponent(id)}/publish`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>成功案例</h1>
          <p>{q.data ? keyword.trim() ? `筛选后 ${rows.length} 个 · 共 ${(q.data.caseStudies ?? []).length} 个案例` : `${rows.length} 个案例` : "加载中"} · 可复用的成交故事与打法</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          {canWrite && <Button magnetic onClick={openCreate}>新建案例</Button>}
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索标题、客户、产品…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <TableSkeleton fill />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="成功案例" keyword={keyword} onClear={() => setKeyword("")} title="还没有成功案例" hint={canWrite ? "把成交故事记录下来，谈新客户时能用。" : "已发布的成交故事会出现在这里。"} action={canWrite ? <Button variant="subtle" onClick={openCreate}>新建案例</Button> : undefined} />
        ) : (
          <Table<CaseStudy>
            key={keyword}
            pageSize={20}
            columns={[
              { key: "title", label: "标题", render: (c) => <span className="cell-primary">{c.title}</span> },
              { key: "customer", label: "客户", render: (c) => c.customer || "—" },
              { key: "country", label: "国家", render: (c) => c.country || "—" },
              { key: "product", label: "产品", render: (c) => c.product || "—" },
              { key: "result", label: "成果", render: (c) => (c.result || "").slice(0, 40) || "—" },
              ...(canWrite ? [{ key: "status", label: "状态", render: (c: CaseStudy) => (c.status === "published" ? <Badge tone="green" dot>已发布</Badge> : <Badge tone="muted" dot>草稿</Badge>) }] : []),
              ...(canWrite ? [{
                key: "action",
                label: "操作",
                render: (c: CaseStudy) => (
                  <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                    {c.status !== "published" && canWrite && (
                      <Button variant="subtle" disabled={busyId === c.id} onClick={() => publish(c.id)}>发布</Button>
                    )}
                    {canWrite && <Button variant="subtle" disabled={busyId === c.id} onClick={() => openEdit(c)}>编辑</Button>}
                    {canWrite && <Button variant="danger" disabled={busyId === c.id} onClick={() => void remove(c)}>删除</Button>}
                  </span>
                ),
              }] : []),
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}


      {canWrite && showCreate && (
        <Modal title={editing ? `编辑成功案例：${editing.title}` : "新建成功案例"} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              案例标题 *
              <Input placeholder="案例标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                客户
                <Input value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })} style={{ width: 200 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                国家
                <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} style={{ width: 140 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                产品
                <Input value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} style={{ width: 200 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                行业
                <Input value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} style={{ width: 160 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              成果
              <Input placeholder="如：首单 $12,000，复购 3 次…" value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              经过
              <textarea className="input" rows={4} placeholder="客户怎么来的、怎么谈成的…" value={form.story} onChange={(e) => setForm({ ...form, story: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              可复用点
              <textarea className="input" rows={3} placeholder="下次遇到同类客户可以直接复用的打法…" value={form.reusablePoints} onChange={(e) => setForm({ ...form, reusablePoints: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={create} disabled={saving || !form.title.trim() || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

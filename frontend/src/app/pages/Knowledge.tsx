/**
 * 资料维护：知识库资料列表 + 新建/编辑 + 发布 + 删除。
 * 后端：GET/POST/PATCH/DELETE /api/knowledge/assets，PATCH /api/knowledge/assets/:id/publish
 * （backend/src/routes/knowledge-exams.ts）。
 * 注意：新建时类目必须已在受控词表内，否则后端 400 并给出近似建议；链接只接受 HTTPS。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface KnowledgeAsset {
  id: string;
  title: string;
  category: string;
  status: string;
  version: string;
  sourceType?: string;
  sourceUrl?: string;
  shareCode?: string;
  fileType?: string;
  description?: string;
  tags?: string[];
  accessCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

const FILE_TYPES = ["pdf", "word", "excel", "image", "video", "archive", "link", "other"] as const;

function statusBadge(status: string) {
  if (status === "published") return <Badge tone="green">已发布</Badge>;
  if (status === "review") return <Badge tone="amber">待审核</Badge>;
  return <Badge tone="muted">草稿</Badge>;
}

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("zh-CN");
}

const emptyForm = { title: "", category: "产品知识", sourceUrl: "", shareCode: "", fileType: "link", description: "", tags: "" };

export function Knowledge() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const q = useQuery("knowledge", () => apiClient<{ assets: KnowledgeAsset[] }>("/api/knowledge/assets"));
  const rows = useMemo(() => {
    const list = q.data?.assets ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((a) =>
      [a.title, a.category, a.description, (a.tags || []).join(" "), a.sourceUrl].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("knowledge");
    await q.refetch();
  }

  function startEdit(a: KnowledgeAsset) {
    setEditingId(a.id);
    setForm({
      title: a.title,
      category: a.category || "产品知识",
      sourceUrl: a.sourceUrl || "",
      shareCode: a.shareCode || "",
      fileType: a.fileType || "link",
      description: a.description || "",
      tags: (a.tags || []).join("，"),
    });
    setFormError("");
    setShowForm(true);
  }

  function startCreate() {
    setEditingId("");
    setForm(emptyForm);
    setFormError("");
    setShowForm(true);
  }

  async function save() {
    const title = form.title.trim();
    const sourceUrl = form.sourceUrl.trim();
    if (!title || !sourceUrl) {
      setFormError("请填写标题和资料链接");
      return;
    }
    setFormError("");
    const payload = {
      title,
      category: form.category.trim() || "产品知识",
      sourceUrl,
      shareCode: form.shareCode.trim(),
      fileType: form.fileType,
      description: form.description.trim(),
      tags: form.tags.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean),
    };
    try {
      if (editingId) {
        await apiClient(`/api/knowledge/assets/${encodeURIComponent(editingId)}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await apiClient("/api/knowledge/assets", { method: "POST", body: JSON.stringify(payload) });
      }
      setShowForm(false);
      setEditingId("");
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function publish(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(id)}/publish`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>资料维护</h1>
          <p>{q.data ? `${rows.length} 份资料` : "加载中"} · 知识库文章、产品资料与外部链接</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>刷新</Button>
          <Button onClick={() => (showForm && !editingId ? setShowForm(false) : startCreate())}>{showForm && !editingId ? "收起" : "新建资料"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title={editingId ? "编辑资料" : "新建资料"}>
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              标题
              <Input placeholder="资料标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>
                类目
                <Input placeholder="如：产品知识" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 180, marginTop: 4 }} />
              </label>
              <label>
                文件类型
                <Select value={form.fileType} onChange={(e) => setForm({ ...form, fileType: e.target.value })} style={{ width: 140, marginTop: 4 }}>
                  {FILE_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </Select>
              </label>
              <label>
                版本
                <Input value="v1" disabled style={{ width: 90, marginTop: 4 }} />
              </label>
            </div>
            <label>
              资料链接（HTTPS）
              <Input placeholder="https://…" value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              百度网盘提取码（仅百度分享链接填写）
              <Input placeholder="提取码…" value={form.shareCode} onChange={(e) => setForm({ ...form, shareCode: e.target.value })} style={{ width: 200, marginTop: 4 }} />
            </label>
            <label>
              标签（逗号分隔）
              <Input placeholder="标签1，标签2…" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              简介
              <textarea className="input" rows={3} placeholder="资料简介…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={save} disabled={!form.title.trim() || !form.sourceUrl.trim()}>保存资料</Button>
              <Button variant="subtle" onClick={() => { setShowForm(false); setEditingId(""); }}>取消</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索标题、类目、标签…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有资料" hint="点右上角“新建资料”，添加第一份知识库资料。" />
        ) : (
          <Table<KnowledgeAsset>
            columns={[
              { key: "title", label: "标题", render: (a) => <span className="cell-primary">{a.title}</span> },
              { key: "category", label: "类目", render: (a) => <Badge tone="muted">{a.category || "未分类"}</Badge> },
              { key: "fileType", label: "类型", render: (a) => a.fileType || "—" },
              { key: "status", label: "状态", render: (a) => statusBadge(a.status) },
              { key: "accessCount", label: "访问", render: (a) => `${a.accessCount || 0} 次` },
              { key: "updatedAt", label: "更新时间", render: (a) => fmt(a.updatedAt || a.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (a) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => startEdit(a)}>编辑</Button>
                    {a.status !== "published" && (
                      <Button variant="subtle" disabled={busyId === a.id} onClick={() => publish(a.id)}>发布</Button>
                    )}
                    <Button variant="danger" disabled={busyId === a.id} onClick={() => remove(a.id)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && !showForm && <ErrorState error={new Error(formError)} />}
    </div>
  );
}

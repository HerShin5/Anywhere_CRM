/**
 * 备忘录：个人备忘列表 + 新建 + 删除（移入回收站，可在旧版恢复）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

interface Memo {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string;
  pinned: boolean;
  updatedAt: string;
}

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function Memos() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newCategory, setNewCategory] = useState("客户备忘");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const q = useQuery("memos", () => apiClient<{ memos: Memo[] }>("/api/memos"));
  const rows = useMemo(() => {
    const list = q.data?.memos ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((m) => [m.title, m.content, m.category, m.tags].some((v) => (v || "").toLowerCase().includes(kw)));
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("memos");
    await q.refetch();
  }

  async function create() {
    const title = newTitle.trim();
    if (!title) {
      setFormError("请填写标题");
      return;
    }
    setFormError("");
    try {
      await apiClient("/api/memos", {
        method: "POST",
        body: JSON.stringify({ title, content: newContent.trim(), category: newCategory.trim() || "客户备忘" }),
      });
      setNewTitle("");
      setNewContent("");
      setShowForm(false);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    }
  }

  async function remove(id: string) {
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/memos/${encodeURIComponent(id)}`, { method: "DELETE" });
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
          <h1>备忘录</h1>
          <p>{q.data ? `${rows.length} 条备忘` : "加载中"} · 随手记的客户要点、待查事项</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "新建备忘"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title="新建备忘">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              标题
              <Input placeholder="备忘标题…" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              分类
              <Input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} style={{ width: 200, marginTop: 4 }} />
            </label>
            <label>
              内容
              <textarea
                className="input"
                rows={4}
                placeholder="备忘内容…"
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div>
              <Button onClick={create} disabled={!newTitle.trim()}>
                保存备忘
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索标题、内容、分类…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有备忘录" hint="点右上角“新建备忘”，记下第一条备忘。" />
        ) : (
          <Table<Memo>
            columns={[
              {
                key: "title",
                label: "标题",
                render: (m) => (
                  <span className="cell-primary">
                    {m.pinned ? "📌 " : ""}
                    {m.title}
                  </span>
                ),
              },
              {
                key: "content",
                label: "内容",
                render: (m) => {
                  const t = (m.content || "").trim();
                  return t.length > 60 ? `${t.slice(0, 60)}…` : t || "—";
                },
              },
              { key: "category", label: "分类", render: (m) => <Badge tone="muted">{m.category}</Badge> },
              { key: "updatedAt", label: "更新时间", render: (m) => fmt(m.updatedAt) },
              {
                key: "action",
                label: "操作",
                render: (m) => (
                  <Button variant="danger" disabled={busyId === m.id} onClick={() => remove(m.id)}>
                    删除
                  </Button>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

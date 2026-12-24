/**
 * 备忘录：个人备忘列表 + 新建 + 编辑 + 删除（移入回收站，可恢复）。
 * 新建 POST /api/memos，编辑 PATCH /api/memos/:id，删除 DELETE /api/memos/:id，
 * 恢复 POST /api/memos/:id/restore（后端 routes/workspace.ts）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateRelated, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

export interface Memo {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string;
  pinned: boolean;
  updatedAt: string;
}

const CATEGORIES = ["客户备忘", "跟进提醒", "产品资料", "待查事项", "其他"];

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

interface FormState {
  title: string;
  content: string;
  category: string;
  tags: string;
  pinned: boolean;
}

const EMPTY_FORM: FormState = { title: "", content: "", category: "客户备忘", tags: "", pinned: false };

export function Memos() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Memo | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [saving, setSaving] = useState(false);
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
    invalidateRelated("memos");
    await q.refetch();
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(m: Memo) {
    setForm({
      title: m.title,
      content: m.content || "",
      category: m.category || "客户备忘",
      tags: m.tags || "",
      pinned: m.pinned,
    });
    setFormError("");
    setEditing(m);
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  }

  async function save() {
    const title = form.title.trim();
    if (!title) {
      setFormError("请填写标题");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const payload = {
        title,
        content: form.content.trim(),
        category: form.category.trim() || "客户备忘",
        tags: form.tags.trim(),
        pinned: form.pinned,
      };
      if (showCreate) {
        await apiClient("/api/memos", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/memos/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      closeModal();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function remove(m: Memo) {
    if (!await confirmDialog(`确定删除备忘「${m.title}」吗？删除后会移入回收站。`, { danger: true })) return;
    setBusyId(m.id);
    setFormError("");
    try {
      await apiClient(`/api/memos/${encodeURIComponent(m.id)}`, { method: "DELETE" });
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
          <p>{q.data ? (keyword.trim() ? `当前筛选 ${rows.length} 条 · 共 ${q.data.memos.length} 条备忘` : `共 ${q.data.memos.length} 条备忘`) : "加载中"} · 随手记的客户要点、待查事项</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建备忘</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}

      <div className="toolbar">
        <Input placeholder="搜索标题、内容、分类…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="备忘" keyword={keyword} onClear={() => setKeyword("")} title="还没有备忘" hint="记下客户偏好、报价口径等，方便下次跟进。" action={<Button variant="subtle" onClick={openCreate}>新建备忘</Button>} />
        ) : (
          <Table<Memo>
            columns={[
              {
                key: "title",
                label: "标题",
                render: (m) => (
                  <span className="cell-primary">
                    {m.title}
                    {m.pinned ? (
                      <>
                        {" "}
                        <Badge tone="amber">置顶</Badge>
                      </>
                    ) : null}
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
              { key: "tags", label: "标签", render: (m) => m.tags || "—" },
              { key: "updatedAt", label: "更新时间", render: (m) => fmt(m.updatedAt) },
              {
                key: "action",
                label: "操作",
                render: (m) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" disabled={busyId === m.id} onClick={() => openEdit(m)}>
                      编辑
                    </button>
                    <button className="btn btn-ghost" disabled={busyId === m.id} onClick={() => remove(m)}>
                      删除
                    </button>
                  </span>
                ),
              },
            ]}
            rows={rows} pageSize={20}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建备忘" : `编辑备忘：${editing?.title}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标题 *
              <Input placeholder="备忘标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              分类
              <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标签（用逗号分隔）
              <Input placeholder="例如：报价,跟进" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              内容
              <textarea
                className="input"
                rows={4}
                placeholder="备忘内容…"
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={form.pinned}
                onChange={(e) => setForm({ ...form, pinned: e.target.checked })}
              />
              置顶
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !form.title.trim() || !formDirty}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

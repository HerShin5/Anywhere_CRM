/**
 * 待办中心：个人待办列表 + 新建 + 编辑 + 删除 + 勾选完成。
 * 新建 POST /api/todos，编辑 PATCH /api/todos/:id，删除 DELETE /api/todos/:id，
 * 完成 POST /api/todos/:id/complete（后端 routes/workspace.ts）。
 * 提醒规则生成的待办完成时后端要求填写跟进结果，勾选失败会在列表上方提示原因。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";

interface Todo {
  id: string;
  title: string;
  type: "customer" | "knowledge" | "exam" | "ocr" | "other";
  priority: "high" | "medium" | "normal";
  dueAt: string;
  related: string;
  done: boolean;
  reminderRuleId?: string;
  createdAt?: string;
}

const PRIORITY_LABELS: Record<string, string> = { high: "高", medium: "中", normal: "普通" };
const PRIORITY_TONES = { high: "rose", medium: "amber", normal: "muted" } as const;
const TYPE_LABELS: Record<Todo["type"], string> = {
  customer: "客户跟进",
  knowledge: "知识学习",
  exam: "考试",
  ocr: "单据识别",
  other: "其他",
};

interface FormState {
  title: string;
  type: Todo["type"];
  priority: Todo["priority"];
  dueAt: string;
  related: string;
}

const EMPTY_FORM: FormState = { title: "", type: "other", priority: "normal", dueAt: "", related: "" };

export function Todo() {
  const [keyword, setKeyword] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Todo | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const q = useQuery("todos", () => apiClient<{ todos: Todo[] }>("/api/todos"));
  const rows = useMemo(() => {
    const list = q.data?.todos ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((t) => (showDone || !t.done) && (!kw || [t.title, t.related].some((v) => (v || "").toLowerCase().includes(kw))));
  }, [q.data, keyword, showDone]);
  const pendingCount = (q.data?.todos ?? []).filter((t) => !t.done).length;

  async function refresh() {
    invalidateQueries("todos");
    await q.refetch();
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setActionError("");
    setShowCreate(true);
  }

  function openEdit(t: Todo) {
    setForm({
      title: t.title,
      type: t.type,
      priority: t.priority,
      dueAt: t.dueAt || "",
      related: t.related || "",
    });
    setActionError("");
    setEditing(t);
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  }

  async function save() {
    const title = form.title.trim();
    if (!title) {
      setActionError("请填写待办标题");
      return;
    }
    setSaving(true);
    setActionError("");
    try {
      const payload = {
        title,
        type: form.type,
        priority: form.priority,
        dueAt: form.dueAt,
        related: form.related.trim(),
      };
      if (showCreate) {
        await apiClient("/api/todos", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/todos/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      closeModal();
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function remove(t: Todo) {
    if (!window.confirm(`确定删除待办「${t.title}」吗？`)) return;
    setBusyId(t.id);
    setActionError("");
    try {
      await apiClient(`/api/todos/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function setDone(todo: Todo, done: boolean) {
    setBusyId(todo.id);
    setActionError("");
    try {
      if (done) {
        await apiClient(`/api/todos/${encodeURIComponent(todo.id)}/complete`, { method: "POST", body: JSON.stringify({}) });
      } else {
        await apiClient(`/api/todos/${encodeURIComponent(todo.id)}`, { method: "PATCH", body: JSON.stringify({ done: false }) });
      }
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>待办</h1>
          <p>{q.data ? `${pendingCount} 项待处理` : "加载中"} · 提醒规则命中的跟进任务也会出现在这里</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button onClick={openCreate}>新建待办</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索标题、关联内容…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 220 }} />
        <Button variant={showDone ? "primary" : "subtle"} onClick={() => setShowDone((v) => !v)}>
          {showDone ? "隐藏已完成" : "显示已完成"}
        </Button>
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={showDone ? "没有待办" : "没有待处理的待办"} hint="新建一条待办，或等提醒规则自动生成跟进任务。" />
        ) : (
          <Table<Todo>
            columns={[
              {
                key: "done",
                label: "完成",
                render: (t) => (
                  <input
                    type="checkbox"
                    checked={t.done}
                    disabled={busyId === t.id}
                    onChange={() => setDone(t, !t.done)}
                    aria-label={t.done ? "撤回未完成" : "标记完成"}
                  />
                ),
              },
              {
                key: "title",
                label: "待办事项",
                render: (t) => (
                  <span className="cell-primary" style={t.done ? { textDecoration: "line-through", opacity: 0.6 } : undefined}>
                    {t.title}
                    {t.reminderRuleId ? "（提醒生成）" : ""}
                  </span>
                ),
              },
              { key: "type", label: "类型", render: (t) => TYPE_LABELS[t.type] || t.type },
              { key: "related", label: "关联内容", render: (t) => t.related || "—" },
              { key: "dueAt", label: "截止时间", render: (t) => t.dueAt || "—" },
              {
                key: "priority",
                label: "优先级",
                render: (t) => <Badge tone={PRIORITY_TONES[t.priority]}>{PRIORITY_LABELS[t.priority]}</Badge>,
              },
              {
                key: "actions",
                label: "操作",
                render: (t) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" disabled={busyId === t.id} onClick={() => openEdit(t)}>
                      编辑
                    </button>
                    <button className="btn btn-ghost" disabled={busyId === t.id} onClick={() => remove(t)}>
                      删除
                    </button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建待办" : `编辑待办：${editing?.title}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              待办标题 *
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="待办标题…" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              类型
              <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as Todo["type"] })}>
                {(Object.keys(TYPE_LABELS) as Todo["type"][]).map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优先级
              <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as Todo["priority"] })}>
                {(Object.keys(PRIORITY_LABELS) as Todo["priority"][]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              截止时间
              <Input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              关联内容
              <Input value={form.related} onChange={(e) => setForm({ ...form, related: e.target.value })} placeholder="关联的客户、商机等…" />
            </label>
            {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !form.title.trim()}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

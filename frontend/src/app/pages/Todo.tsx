/**
 * 待办中心：个人待办列表 + 新建 + 勾选完成。
 * 提醒规则生成的待办完成时后端要求填写跟进结果，勾选失败会在列表上方提示原因。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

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

export function Todo() {
  const [keyword, setKeyword] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDueAt, setNewDueAt] = useState("");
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

  async function create() {
    const title = newTitle.trim();
    if (!title) return;
    setActionError("");
    try {
      await apiClient("/api/todos", {
        method: "POST",
        body: JSON.stringify({ title, type: "other", priority: "normal", dueAt: newDueAt, related: "" }),
      });
      setNewTitle("");
      setNewDueAt("");
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "新建失败");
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
        <Button variant="subtle" onClick={() => refresh()}>
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="新建待办标题…" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} style={{ width: 280 }} />
        <Input type="date" value={newDueAt} onChange={(e) => setNewDueAt(e.target.value)} style={{ width: 160 }} />
        <Button onClick={create} disabled={!newTitle.trim()}>
          添加待办
        </Button>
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
              { key: "related", label: "关联内容", render: (t) => t.related || "—" },
              { key: "dueAt", label: "截止时间", render: (t) => t.dueAt || "—" },
              {
                key: "priority",
                label: "优先级",
                render: (t) => <Badge tone={PRIORITY_TONES[t.priority]}>{PRIORITY_LABELS[t.priority]}</Badge>,
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

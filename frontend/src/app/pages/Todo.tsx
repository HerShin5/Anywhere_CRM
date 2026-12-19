/**
 * 待办中心：个人待办列表 + 新建 + 编辑 + 删除 + 勾选完成。
 * 新建 POST /api/todos，编辑 PATCH /api/todos/:id，删除 DELETE /api/todos/:id，
 * 完成 POST /api/todos/:id/complete（后端 routes/workspace.ts）。
 * 提醒规则生成的待办完成时后端要求填写跟进结果，勾选失败会在列表上方提示原因。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { DatePicker } from "../components/DatePicker";

export interface Todo {
  id: string;
  title: string;
  type: "customer" | "knowledge" | "exam" | "ocr" | "other";
  /** 跟进方式：电话 / 会议 / 邮件 / 微信 / WhatsApp / 拜访 / 备注。 */
  followUpType?: "call" | "meeting" | "email" | "wechat" | "whatsapp" | "visit" | "note";
  priority: "high" | "medium" | "normal";
  dueAt: string;
  related: string;
  done: boolean;
  reminderRuleId?: string;
  createdAt?: string;
}

export const FOLLOW_UP_TYPE_LABELS: Record<NonNullable<Todo["followUpType"]>, string> = {
  call: "电话",
  meeting: "会议",
  email: "邮件",
  wechat: "微信",
  whatsapp: "WhatsApp",
  visit: "拜访",
  note: "备注",
};

/** 是否逾期：有截止日期、还没完成、截止日已过（按日期算，不过当天）。 */
export function isOverdue(t: Todo, now: Date): boolean {
  if (t.done || !t.dueAt) return false;
  const d = new Date(t.dueAt);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return d < today;
}

export const PRIORITY_LABELS: Record<string, string> = { high: "高", medium: "中", normal: "中", low: "低" };
/** 截止时间统一展示：ISO/带时分/纯日期都转上海时间人话，不原样甩 T...Z。 */
export function formatTodoDueAt(value: string): string {
  const raw = (value || "").trim();
  if (!raw) return "—";
  if (/^(昨天|今天|明天)/.test(raw)) return raw;
  const d = new Date(raw.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return raw;
  const parts = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: /T|\d{2}:\d{2}/.test(raw) ? "2-digit" : undefined, minute: /T|\d{2}:\d{2}/.test(raw) ? "2-digit" : undefined, hour12: false }).format(d);
  return parts;
}
export const PRIORITY_TONES = { high: "rose", medium: "amber", normal: "muted" } as const;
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
  followUpType: NonNullable<Todo["followUpType"]>;
  priority: Todo["priority"];
  dueAt: string;
  related: string;
}

const EMPTY_FORM: FormState = { title: "", type: "other", followUpType: "call", priority: "normal", dueAt: "", related: "" };

export function Todo() {
  const [keyword, setKeyword] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [followUpFilter, setFollowUpFilter] = useState<"all" | NonNullable<Todo["followUpType"]>>("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Todo | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const q = useQuery("todos", () => apiClient<{ todos: Todo[] }>("/api/todos"));
  const now = useMemo(() => new Date(), []);
  const rows = useMemo(() => {
    const list = q.data?.todos ?? [];
    const kw = keyword.trim().toLowerCase();
    return [...list].sort((a,b)=>Number(isOverdue(b,now))-Number(isOverdue(a,now))||String(b.createdAt||"").localeCompare(String(a.createdAt||""))||String(b.id).localeCompare(String(a.id))).filter(
      (t) =>
        (showDone || !t.done) &&
        (followUpFilter === "all" || t.followUpType === followUpFilter) &&
        (!kw || [t.title, t.related].some((v) => (v || "").toLowerCase().includes(kw))),
    );
  }, [q.data, keyword, showDone, followUpFilter]);
  const pendingCount = (q.data?.todos ?? []).filter((t) => !t.done).length;
  const overdueCount = (q.data?.todos ?? []).filter((t) => isOverdue(t, now)).length;

  async function refresh() {
    invalidateQueries("todos");
    await q.refetch();
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setActionError("");
    setShowCreate(true);
  }

  function openEdit(t: Todo) {
    const initialForm: FormState = {
      title: t.title,
      type: t.type,
      followUpType: t.followUpType || "call",
      priority: t.priority,
      dueAt: (t.dueAt || "").slice(0, 10),
      related: t.related || "",
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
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
        followUpType: form.followUpType,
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
    if (!await confirmDialog(`确定删除待办「${t.title}」吗？`, { danger: true })) return;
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
          <p>
            {q.data ? `${pendingCount} 项待处理 · 当前筛选 ${rows.length} 项` : "加载中"} · 提醒规则命中的跟进任务也会出现在这里
            {overdueCount > 0 && <span style={{ color: "var(--rose)", fontWeight: 600 }}> · {overdueCount} 项已逾期</span>}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建待办</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索标题、关联内容…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 220 }} />
        <Select value={followUpFilter} onChange={(e) => setFollowUpFilter(e.target.value as typeof followUpFilter)} style={{ width: 140 }} aria-label="按跟进方式筛选">
          <option value="all">全部方式</option>
          {(Object.keys(FOLLOW_UP_TYPE_LABELS) as NonNullable<Todo["followUpType"]>[]).map((t) => (
            <option key={t} value={t}>{FOLLOW_UP_TYPE_LABELS[t]}</option>
          ))}
        </Select>
        <Button variant={showDone ? "primary" : "subtle"} onClick={() => setShowDone((v) => !v)}>
          {showDone ? "隐藏已完成" : "显示已完成"}
        </Button>
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      <Card>
        {q.loading ? (
          <Spinner fill />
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
              {
                key: "followUpType",
                label: "跟进方式",
                render: (t) => (t.followUpType ? <Badge tone="muted">{FOLLOW_UP_TYPE_LABELS[t.followUpType]}</Badge> : "—"),
              },
              { key: "related", label: "关联内容", render: (t) => t.related || "—" },
              {
                key: "dueAt",
                label: "截止时间",
                render: (t) =>
                  isOverdue(t, now) ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span style={{ color: "var(--rose)" }}>{formatTodoDueAt(t.dueAt)}</span>
                      <Badge tone="rose" dot>逾期</Badge>
                    </span>
                  ) : (
                    formatTodoDueAt(t.dueAt)
                  ),
              },
              {
                key: "priority",
                label: "优先级",
                render: (t) => <Badge tone={PRIORITY_TONES[t.priority]} dot>{PRIORITY_LABELS[t.priority]}</Badge>,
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
            rows={rows} pageSize={20}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建待办" : `编辑待办：${editing?.title}`} onClose={closeModal} dirty={isFormDirty(form, formBaseline)} busy={saving}>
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
              跟进方式
              <Select value={form.followUpType} onChange={(e) => setForm({ ...form, followUpType: e.target.value as FormState["followUpType"] })}>
                {(Object.keys(FOLLOW_UP_TYPE_LABELS) as FormState["followUpType"][]).map((t) => (
                  <option key={t} value={t}>
                    {FOLLOW_UP_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优先级
              <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as Todo["priority"] })}>
                {(["high", "medium", "low"] as unknown as Todo["priority"][]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABELS[p]}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              截止时间
              <DatePicker value={form.dueAt} onChange={(v) => setForm({ ...form, dueAt: v })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              关联内容
              <Input value={form.related} onChange={(e) => setForm({ ...form, related: e.target.value })} placeholder="关联的客户、商机等…" />
            </label>
            {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <ModalCancelButton disabled={saving} />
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

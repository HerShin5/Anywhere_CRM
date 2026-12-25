/**
 * 计划任务：执行计划任务列表 + 新建/编辑 + 完成/取消/改期/删除。
 * 后端：GET/POST/PATCH/DELETE /api/plan-tasks，POST /api/plan-tasks/:id/complete
 * （需填实际结果）、POST /:id/cancel（需填原因）、POST /:id/reschedule
 * （新计划时间，格式 YYYY-MM-DDTHH:mm）（backend/src/routes/workspace.ts）。
 * 注意：新建时线索不能与客户或商机同时关联；已完成/已取消的任务不可改期。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, TableSkeleton, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { DateTimePicker } from "../components/DatePicker";

interface PlanTask {
  id: string;
  title: string;
  phase: string;
  category: string;
  priority: "high" | "medium" | "normal";
  status: "planned" | "active" | "done" | "cancelled";
  dueAt: string;
  target: string;
  description: string;
  customerId?: string;
  leadId?: string;
  dealId?: string;
  completionResult?: string;
  cancellationReason?: string;
  updatedAt: string;
}

const STATUS_LABEL: Record<string, string> = { planned: "已计划", active: "进行中", done: "已完成", cancelled: "已取消" };
const PRIORITY_LABEL: Record<string, string> = { high: "高", medium: "中", normal: "普通" };

function statusBadge(s: string) {
  if (s === "done") return <Badge tone="green" dot>已完成</Badge>;
  if (s === "cancelled") return <Badge tone="muted" dot>已取消</Badge>;
  if (s === "active") return <Badge tone="info" dot>进行中</Badge>;
  return <Badge tone="amber" dot>已计划</Badge>;
}

function priorityBadge(p: string) {
  if (p === "high") return <Badge tone="rose" dot>高</Badge>;
  if (p === "medium") return <Badge tone="amber" dot>中</Badge>;
  return <Badge tone="muted" dot>普通</Badge>;
}

function fmtDue(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

const emptyForm = { title: "", phase: "计划任务", category: "客户开发", priority: "normal", status: "planned", dueAt: "", target: "", description: "" };

export function PlanTasks() {
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<PlanTask | null>(null);
  const [form, setForm] = useState(emptyForm);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  // 行内操作：完成 / 取消 / 改期共用一块面板
  const [actionId, setActionId] = useState("");
  const [actionKind, setActionKind] = useState<"complete" | "cancel" | "reschedule" | "">("");
  const [actionText, setActionText] = useState("");
  const [actionDue, setActionDue] = useState("");
  const q = useQuery("plan-tasks", () => apiClient<{ tasks: PlanTask[] }>("/api/plan-tasks"));
  const rows = useMemo(() => {
    let list = q.data?.tasks ?? [];
    if (statusFilter !== "all") list = list.filter((t) => t.status === statusFilter);
    const kw = keyword.trim().toLowerCase();
    if (kw) list = list.filter((t) => [t.title, t.phase, t.category, t.target, t.description].some((v) => (v || "").toLowerCase().includes(kw)));
    return list;
  }, [q.data, keyword, statusFilter]);
  const activeTask = rows.find((t) => t.id === actionId);
  const pendingCount = (q.data?.tasks ?? []).filter((t) => t.status === "planned" || t.status === "active").length;

  async function refresh() {
    invalidateQueries("plan-tasks");
    await q.refetch();
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(t: PlanTask) {
    setEditing(t);
    setForm({
      title: t.title,
      phase: t.phase || "计划任务",
      category: t.category || "客户开发",
      priority: t.priority || "normal",
      status: t.status || "planned",
      dueAt: t.dueAt || "",
      target: t.target || "",
      description: t.description || "",
    });
    setFormError("");
    setShowCreate(false);
  }

  async function save() {
    if (!form.title.trim()) {
      setFormError("请填写任务标题");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      let saved: { task: PlanTask };
      if (editing) {
        saved = await apiClient(`/api/plan-tasks/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      } else {
        saved = await apiClient("/api/plan-tasks", {
          method: "POST",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      }
      closeModal();
      setForm(emptyForm);
      setKeyword(""); setStatusFilter("all");
      if (saved.task) q.setData((prev) => prev ? { tasks: [saved.task, ...prev.tasks.filter((t) => t.id !== saved.task.id)] } : prev);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  function openAction(id: string, kind: "complete" | "cancel" | "reschedule") {
    setActionId(id);
    setActionKind(kind);
    setActionText("");
    setActionDue("");
    setFormError("");
  }

  async function runAction() {
    if (!activeTask || !actionKind) return;
    if (actionKind === "complete" && !actionText.trim()) {
      setFormError("请填写实际完成结果");
      return;
    }
    if (actionKind === "cancel" && !actionText.trim()) {
      setFormError("请填写取消原因");
      return;
    }
    if (actionKind === "reschedule" && !actionDue) {
      setFormError("请选择新的计划时间");
      return;
    }
    setFormError("");
    setBusyId(activeTask.id);
    try {
      if (actionKind === "complete") {
        await apiClient(`/api/plan-tasks/${encodeURIComponent(activeTask.id)}/complete`, { method: "POST", body: JSON.stringify({ result: actionText.trim() }) });
      } else if (actionKind === "cancel") {
        await apiClient(`/api/plan-tasks/${encodeURIComponent(activeTask.id)}/cancel`, { method: "POST", body: JSON.stringify({ reason: actionText.trim() }) });
      } else {
        await apiClient(`/api/plan-tasks/${encodeURIComponent(activeTask.id)}/reschedule`, {
          method: "POST",
          body: JSON.stringify({ dueAt: actionDue, reason: actionText.trim() }),
        });
      }
      setActionId("");
      setActionKind("");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(t: PlanTask) {
    if (!await confirmDialog(`确定删除计划任务「${t.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(t.id);
    try {
      await apiClient(`/api/plan-tasks/${encodeURIComponent(t.id)}`, { method: "DELETE" });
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
          <h1>计划任务</h1>
          <p>{q.data ? `${rows.length} 个任务 · ${pendingCount} 个待执行` : "加载中"} · 个人计划：自己排的执行任务（不是系统定时任务）</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建计划任务</Button>
        </div>
      </div>

      {activeTask && actionKind && (
        <Card title={`${actionKind === "complete" ? "完成任务" : actionKind === "cancel" ? "取消任务" : "改期"}：${activeTask.title}`}>
          <div style={{ display: "grid", gap: 12 }}>
            {actionKind === "reschedule" && (
              <label>
                新的计划时间
                <span style={{ display: "block", width: 220, marginTop: 4 }}><DateTimePicker value={actionDue} onChange={setActionDue} /></span>
              </label>
            )}
            <label>
              {actionKind === "complete" ? "实际结果" : actionKind === "cancel" ? "取消原因" : "改期原因（可选）"}
              <Input
                placeholder={actionKind === "complete" ? "实际完成了什么…" : actionKind === "cancel" ? "为什么取消…" : "为什么改期…"}
                value={actionText}
                onChange={(e) => setActionText(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div style={{ display: "flex", gap: 8 }}>
              <Button disabled={busyId === activeTask.id} onClick={runAction}>确认</Button>
              <Button variant="subtle" onClick={() => { setActionId(""); setActionKind(""); }}>取消</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar" style={{ display: "flex", gap: 8 }}>
        <Input placeholder="搜索标题、阶段、目标…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 140 }}>
          <option value="all">全部状态</option>
          <option value="planned">已计划</option>
          <option value="active">进行中</option>
          <option value="done">已完成</option>
          <option value="cancelled">已取消</option>
        </Select>
      </div>

      <Card>
        {q.loading ? (
          <TableSkeleton fill />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="计划任务" keyword={keyword} onClear={() => setKeyword("")} title="还没有计划任务" hint="安排第一个执行任务，到点自动跑。" action={<Button variant="subtle" onClick={openCreate}>新建计划任务</Button>} />
        ) : (
          <Table<PlanTask>
            key={`${keyword}|${statusFilter}`}
            pageSize={20}
            columns={[
              { key: "title", label: "任务", render: (t) => <span className="cell-primary">{t.title}</span> },
              { key: "phase", label: "阶段", render: (t) => <Badge tone="muted">{t.phase}</Badge> },
              { key: "category", label: "分类", render: (t) => t.category || "—" },
              { key: "priority", label: "优先级", render: (t) => priorityBadge(t.priority) },
              { key: "status", label: "状态", render: (t) => statusBadge(t.status) },
              { key: "dueAt", label: "计划时间", render: (t) => fmtDue(t.dueAt) },
              { key: "target", label: "目标", render: (t) => (t.target || "").slice(0, 30) || "—" },
              {
                key: "action",
                label: "操作",
                render: (t) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => openEdit(t)}>编辑</Button>
                    {t.status !== "done" && t.status !== "cancelled" && (
                      <>
                        <Button variant="subtle" disabled={busyId === t.id} onClick={() => openAction(t.id, "complete")}>完成</Button>
                        <Button variant="subtle" disabled={busyId === t.id} onClick={() => openAction(t.id, "reschedule")}>改期</Button>
                        <Button variant="subtle" disabled={busyId === t.id} onClick={() => openAction(t.id, "cancel")}>取消</Button>
                      </>
                    )}
                    <Button variant="danger" disabled={busyId === t.id} onClick={() => remove(t)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && !showCreate && !editing && !actionKind && <ErrorState error={new Error(formError)} />}
      <p style={{ color: "var(--muted)", fontSize: 13 }}>
        状态：{Object.entries(STATUS_LABEL).map(([, v]) => v).join(" / ")}；优先级：{Object.entries(PRIORITY_LABEL).map(([, v]) => v).join(" / ")}
      </p>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建计划任务" : `编辑计划任务：${editing?.title}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              任务标题 *
              <Input placeholder="任务标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                阶段
                <Input value={form.phase} onChange={(e) => setForm({ ...form, phase: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                分类
                <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                优先级
                <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} style={{ width: 120 }}>
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="normal">普通</option>
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                计划时间
                <span style={{ display: "block", width: 200 }}><DateTimePicker value={form.dueAt} onChange={(v) => setForm({ ...form, dueAt: v })} /></span>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              目标
              <Input placeholder="如：本周联系 20 家经销商…" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              说明
              <textarea className="input" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !form.title.trim() || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

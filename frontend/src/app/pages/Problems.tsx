/**
 * 问题清单：业务问题列表 + 新建/编辑 + 状态流转 + 删除。
 * 后端：GET/POST/PATCH /api/problems，PATCH /api/problems/:id/status，
 * DELETE /api/problems/:id（backend/src/routes/workspace.ts）。
 * 状态：open 待处理 / solving 处理中 / resolved 已解决。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { DatePicker } from "../components/DatePicker";

interface Problem {
  id: string;
  title: string;
  category: string;
  severity: "high" | "medium" | "low";
  status: "open" | "solving" | "resolved";
  relatedCustomer: string;
  rootCause: string;
  solution: string;
  nextAction: string;
  dueAt: string;
  createdAt: string;
  resolvedAt?: string;
}

const SEVERITY_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };
const STATUS_LABEL: Record<string, string> = { open: "待处理", solving: "处理中", resolved: "已解决" };

function severityBadge(s: string) {
  if (s === "high") return <Badge tone="rose" dot>高</Badge>;
  if (s === "low") return <Badge tone="green" dot>低</Badge>;
  return <Badge tone="amber" dot>中</Badge>;
}

function statusBadge(s: string) {
  if (s === "resolved") return <Badge tone="green" dot>已解决</Badge>;
  if (s === "solving") return <Badge tone="amber" dot>处理中</Badge>;
  return <Badge tone="muted" dot>待处理</Badge>;
}

const emptyForm = { title: "", category: "其它", severity: "medium", relatedCustomer: "", rootCause: "", solution: "", nextAction: "", dueAt: "" };

export function Problems() {
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Problem | null>(null);
  const [form, setForm] = useState(emptyForm);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const q = useQuery("problems", () => apiClient<{ problems: Problem[] }>("/api/problems"));
  const rows = useMemo(() => {
    let list = q.data?.problems ?? [];
    if (statusFilter !== "all") list = list.filter((p) => p.status === statusFilter);
    const kw = keyword.trim().toLowerCase();
    if (kw) list = list.filter((p) => [p.title, p.category, p.relatedCustomer, p.rootCause, p.nextAction].some((v) => (v || "").toLowerCase().includes(kw)));
    return list;
  }, [q.data, keyword, statusFilter]);
  const openCount = (q.data?.problems ?? []).filter((p) => p.status !== "resolved").length;

  async function refresh() {
    invalidateQueries("problems");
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

  function openEdit(p: Problem) {
    setEditing(p);
    setForm({
      title: p.title,
      category: p.category || "其它",
      severity: p.severity || "medium",
      relatedCustomer: p.relatedCustomer || "",
      rootCause: p.rootCause || "",
      solution: p.solution || "",
      nextAction: p.nextAction || "",
      dueAt: p.dueAt || "",
    });
    setFormError("");
    setShowCreate(false);
  }

  async function save() {
    if (!form.title.trim()) {
      setFormError("请填写问题标题");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      if (editing) {
        await apiClient(`/api/problems/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      } else {
        await apiClient("/api/problems", {
          method: "POST",
          body: JSON.stringify({ ...form, title: form.title.trim() }),
        });
      }
      closeModal();
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(id: string, status: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/problems/${encodeURIComponent(id)}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "更新状态失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(p: Problem) {
    if (!await confirmDialog(`确定删除问题「${p.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(p.id);
    try {
      await apiClient(`/api/problems/${encodeURIComponent(p.id)}`, { method: "DELETE" });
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
          <h1>问题清单</h1>
          <p>{q.data ? keyword.trim() ? `筛选后 ${rows.length} 条 · 共 ${(q.data.problems ?? []).length} 条问题 · ${openCount} 条未解决` : `${rows.length} 条问题 · ${openCount} 条未解决` : "加载中"} · 跟踪业务问题的原因与下一步</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建问题</Button>
        </div>
      </div>

      <div className="toolbar" style={{ display: "flex", gap: 8 }}>
        <Input placeholder="搜索标题、客户、原因…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 140 }}>
          <option value="all">全部状态</option>
          <option value="open">待处理</option>
          <option value="solving">处理中</option>
          <option value="resolved">已解决</option>
        </Select>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="问题" keyword={keyword} onClear={() => setKeyword("")} title="还没有记录的问题" hint="把客户常问的问题和标准答复记下来。" action={<Button variant="subtle" onClick={openCreate}>新建问题</Button>} />
        ) : (
          <Table<Problem>
            key={`${keyword}|${statusFilter}`}
            pageSize={20}
            columns={[
              { key: "title", label: "问题", render: (p) => <span className="cell-primary">{p.title}</span> },
              { key: "category", label: "分类", render: (p) => <Badge tone="muted">{p.category}</Badge> },
              { key: "severity", label: "严重程度", render: (p) => severityBadge(p.severity) },
              { key: "status", label: "状态", render: (p) => statusBadge(p.status) },
              { key: "nextAction", label: "下一步", render: (p) => (p.nextAction || "").slice(0, 30) || "—" },
              { key: "dueAt", label: "截止", render: (p) => p.dueAt || "—" },
              {
                key: "action",
                label: "操作",
                render: (p) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => openEdit(p)}>编辑</Button>
                    {p.status !== "solving" && p.status !== "resolved" && (
                      <Button variant="subtle" disabled={busyId === p.id} onClick={() => setStatus(p.id, "solving")}>开始处理</Button>
                    )}
                    {p.status !== "resolved" && (
                      <Button variant="subtle" disabled={busyId === p.id} onClick={() => setStatus(p.id, "resolved")}>标为已解决</Button>
                    )}
                    {p.status === "resolved" && (
                      <Button variant="subtle" disabled={busyId === p.id} onClick={() => setStatus(p.id, "open")}>重新打开</Button>
                    )}
                    <Button variant="danger" disabled={busyId === p.id} onClick={() => remove(p)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}
      <p style={{ color: "var(--muted)", fontSize: 13 }}>
        严重程度：{Object.entries(SEVERITY_LABEL).map(([k, v]) => `${v}`).join(" / ")}；状态：{Object.values(STATUS_LABEL).join(" / ")}
      </p>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建问题" : `编辑问题：${editing?.title}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              问题标题 *
              <Input placeholder="问题标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                分类
                <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                严重程度
                <Select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })} style={{ width: 120 }}>
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                关联客户
                <Input value={form.relatedCustomer} onChange={(e) => setForm({ ...form, relatedCustomer: e.target.value })} style={{ width: 200 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                截止日期
                <div style={{ width: 170 }}>
                  <DatePicker value={form.dueAt} onChange={(v) => setForm({ ...form, dueAt: v })} />
                </div>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              原因
              <textarea className="input" rows={2} value={form.rootCause} onChange={(e) => setForm({ ...form, rootCause: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              解决方案
              <textarea className="input" rows={2} value={form.solution} onChange={(e) => setForm({ ...form, solution: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              下一步行动
              <Input placeholder="下一步做什么…" value={form.nextAction} onChange={(e) => setForm({ ...form, nextAction: e.target.value })} />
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

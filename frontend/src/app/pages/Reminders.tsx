/**
 * 跟进提醒：提醒规则列表 + 新建/编辑/启用/停用。
 * 后端是“规则”不是单条提醒：每条规则按条件匹配客户，命中后在待办中心生成待办。
 * 后端：GET/POST /api/reminders、PATCH /api/reminders/:id、
 * POST /api/reminders/:id/toggle（注册在 backend/src/routes/workspace.ts）。
 * 注意：后端暂无删除提醒规则的接口，所以页面不放删除按钮；不用了就点「停用」，随时可再启用。
 */
import { useMemo, useState } from "react";
import { confirmDialog } from "../components/Confirm";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";

export interface Reminder {
  id: string;
  title: string;
  rule: string;
  dueAt: string;
  ruleType?: "quote_no_reply" | "sample_feedback" | "inactive_customer" | "high_value_revisit" | "custom_due";
  targetStage?: string;
  days?: number;
  timeUnit?: "minute" | "day" | "hour" | "week";
  targetCustomerIds?: string[];
  generateTodo?: boolean;
  priority?: "high" | "medium" | "normal";
  enabled?: boolean;
  status: "enabled" | "disabled";
  generatedCount?: number;
  lastRunAt?: string;
  lastCreatedCount?: number;
}

const RULE_TYPE_LABELS: Record<string, string> = {
  quote_no_reply: "已报价阶段停滞",
  sample_feedback: "样品阶段待确认",
  inactive_customer: "长期未产生客户活动",
  high_value_revisit: "高价值复访",
  custom_due: "商机下一动作到期",
};

const PRIORITY_LABELS: Record<string, string> = { high: "高优先级", medium: "中优先级", normal: "普通" };

const TIME_UNIT_LABELS: Record<string, string> = {
  minute: "分钟",
  hour: "小时",
  day: "天",
  week: "周",
};

interface FormState {
  title: string;
  ruleType: NonNullable<Reminder["ruleType"]>;
  targetStage: string;
  days: string;
  timeUnit: NonNullable<Reminder["timeUnit"]>;
  dueAt: string;
  priority: NonNullable<Reminder["priority"]>;
  generateTodo: boolean;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  title: "",
  ruleType: "quote_no_reply",
  targetStage: "已报价",
  days: "3",
  timeUnit: "day",
  dueAt: "今天 17:00",
  priority: "medium",
  generateTodo: false,
  enabled: true,
};

export function Reminders() {
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Reminder | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const q = useQuery("reminders", () => apiClient<{ reminders: Reminder[] }>("/api/reminders"));
  const rows = useMemo(() => {
    const list = q.data?.reminders ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((r) =>
      [r.title, r.rule, RULE_TYPE_LABELS[r.ruleType || ""] || ""].some((v) => v.toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("reminders");
    await q.refetch();
  }

  async function toggle(id: string) {
    setBusyId(id);
    setActionError("");
    try {
      await apiClient(`/api/reminders/${encodeURIComponent(id)}/toggle`, { method: "POST" });
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(r: Reminder) {
    if (!await confirmDialog(`确定删除提醒规则「${r.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(r.id);
    try { await apiClient(`/api/reminders/${encodeURIComponent(r.id)}`, { method: "DELETE" }); await refresh(); }
    catch (err) { setActionError(err instanceof Error ? err.message : "删除失败"); }
    finally { setBusyId(""); }
  }

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (r: Reminder) => {
    const initialForm: FormState = {
      title: r.title,
      ruleType: r.ruleType || "quote_no_reply",
      targetStage: r.targetStage || "已报价",
      days: String(r.days ?? 3),
      timeUnit: r.timeUnit || "day",
      dueAt: r.dueAt || "今天 17:00",
      priority: r.priority || "medium",
      generateTodo: r.generateTodo || false,
      enabled: r.enabled !== false && r.status !== "disabled",
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setEditing(r);
  };

  const save = async () => {
    const days = Number(form.days);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      setSaveError("天数须为 0-365 的整数。");
      return;
    }
    if (!form.dueAt.trim()) {
      setSaveError("提醒时间必填。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        title: form.title.trim(),
        ruleType: form.ruleType,
        targetStage: form.targetStage.trim(),
        days,
        timeUnit: form.timeUnit,
        dueAt: form.dueAt.trim(),
        priority: form.priority,
        generateTodo: form.generateTodo,
        enabled: form.enabled,
      };
      if (showCreate) {
        await apiClient("/api/reminders", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/reminders/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      await refresh();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>跟进提醒</h1>
          <p>{q.data ? `${rows.length} 条提醒规则` : "加载中"} · 规则命中客户后自动在待办中心生成跟进任务</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          <Button magnetic onClick={openCreate}>新建提醒</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索提醒标题、规则…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="跟进提醒" keyword={keyword} onClear={() => setKeyword("")} title="还没有提醒规则" hint="给客户或线索设个跟进时间，先加一条规则试试。" action={<Button variant="subtle" onClick={openCreate}>新建提醒</Button>} />
        ) : (
          <Table<Reminder>
            columns={[
              { key: "title", label: "提醒内容", render: (r) => <span className="cell-primary">{r.title}</span> },
              { key: "rule", label: "规则", render: (r) => r.rule || RULE_TYPE_LABELS[r.ruleType || ""] || "—" },
              {
                key: "customers",
                label: "关联客户",
                render: (r) =>
                  !r.targetCustomerIds || r.targetCustomerIds.length === 0
                    ? "全部客户（按规则匹配）"
                    : `${r.targetCustomerIds.length} 个指定客户`,
              },
              { key: "dueAt", label: "提醒时间", render: (r) => r.dueAt || "—" },
              { key: "generatedCount", label: "命中客户", render: (r) => String(r.generatedCount ?? 0) },
              {
                key: "status",
                label: "状态",
                render: (r) =>
                  r.enabled === false || r.status === "disabled" ? (
                    <Badge tone="muted" dot>已停用</Badge>
                  ) : (
                    <Badge tone="green" dot>启用中</Badge>
                  ),
              },
              {
                key: "priority",
                label: "优先级",
                render: (r) => (r.priority ? PRIORITY_LABELS[r.priority] || r.priority : "—"),
              },
              {
                key: "action",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => toggle(r.id)}>
                      {r.enabled === false || r.status === "disabled" ? "启用" : "停用"}
                    </button>
                    <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => void remove(r)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建提醒规则" : `编辑提醒：${editing?.title}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              提醒标题（留空按规则自动生成）
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：已报价 3 天未回复提醒" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              触发条件 *
              <Select value={form.ruleType} onChange={(e) => setForm({ ...form, ruleType: e.target.value as FormState["ruleType"] })}>
                <option value="quote_no_reply">已报价阶段停滞</option>
                <option value="sample_feedback">样品阶段待确认</option>
                <option value="inactive_customer">长期未产生客户活动</option>
                <option value="high_value_revisit">高价值复访</option>
                <option value="custom_due">商机下一动作到期</option>
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              目标阶段
              <Input value={form.targetStage} onChange={(e) => setForm({ ...form, targetStage: e.target.value })} placeholder="例如：已报价" />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                停滞时长
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={form.days}
                  onChange={(e) => setForm({ ...form, days: e.target.value })}
                  placeholder="例如：3"
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                时间单位
                <Select value={form.timeUnit} onChange={(e) => setForm({ ...form, timeUnit: e.target.value as FormState["timeUnit"] })}>
                  <option value="minute">分钟</option>
                  <option value="hour">小时</option>
                  <option value="day">天</option>
                  <option value="week">周</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              提醒时间 *
              <Input value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} placeholder="例如：今天 17:00" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优先级
              <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as FormState["priority"] })}>
                <option value="high">高优先级</option>
                <option value="medium">中优先级</option>
                <option value="normal">普通</option>
              </Select>
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={form.generateTodo}
                onChange={(e) => setForm({ ...form, generateTodo: e.target.checked })}
              />
              命中客户时在待办中心生成跟进任务
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              启用该规则
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving || (Boolean(editing) && !isFormDirty(form, formBaseline))}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

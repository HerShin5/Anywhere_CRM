/**
 * 团队日报：日报列表 + 写日报 + 编辑自己的日报。
 * 提交 POST /api/daily-reports（后端 routes/workspace.ts）；
 * 同一天重复提交会更新当天的日报（后端按 ownerId + reportDate 去重），
 * 因此编辑自己的日报就是用同一天日期重新提交一次。
 * 注意：后端没有删除日报的接口（只有 GET /api/daily-reports/:id 与
 * POST /api/daily-reports/:id/comments），本页不提供删除操作；
 * 如需删除，需后端补 DELETE /api/daily-reports/:id。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { confirmDialog } from "../components/Confirm";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, TableSkeleton, Table, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { DatePicker } from "../components/DatePicker";
import { shanghaiToday } from "../local-date";
import { useToast } from "../components/Toast";

interface DailyReport {
  id: string;
  reportDate: string;
  completedWork: string;
  customerProgress: string;
  results: string;
  risks: string;
  nextPlan: string;
  supportNeeded: string;
  submittedAt: string;
  updatedAt: string;
  owner: { id: string; name: string };
  commentCount: number;
}


function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

function snippet(text: string): string {
  const t = (text || "").trim();
  return t.length > 60 ? `${t.slice(0, 60)}…` : t || "—";
}

interface FormState {
  reportDate: string;
  completedWork: string;
  customerProgress: string;
  results: string;
  risks: string;
  nextPlan: string;
  supportNeeded: string;
}

const EMPTY_FORM: FormState = {
  reportDate: shanghaiToday(),
  completedWork: "",
  customerProgress: "",
  results: "",
  risks: "",
  nextPlan: "",
  supportNeeded: "",
};

export function DailyReports() {
  const { user } = useAuth();
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<DailyReport | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const q = useQuery("daily-reports", () =>
    apiClient<{ reports: DailyReport[]; owners: { id: string; name: string }[]; canViewTeam: boolean }>("/api/daily-reports"),
  );
  const totalReports = q.data?.reports.length ?? 0;
  // 本人所选日期是否已有日报：有则这次提交是覆盖更新、总数不会增加，提前说清。
  const existingSameDay = (q.data?.reports ?? []).some(
    (r) => r.owner.id === user?.id && r.reportDate === form.reportDate,
  );
  const rows = useMemo(() => {
    const list = q.data?.reports ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((r) =>
      [r.owner.name, r.reportDate, r.completedWork, r.nextPlan].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  function openCreate() {
    const initial = { ...EMPTY_FORM, reportDate: shanghaiToday() };
    setForm(initial);
    setFormBaseline(formSnapshot(initial));
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(r: DailyReport) {
    const initial = {
      reportDate: r.reportDate,
      completedWork: r.completedWork || "",
      customerProgress: r.customerProgress || "",
      results: r.results || "",
      risks: r.risks || "",
      nextPlan: r.nextPlan || "",
      supportNeeded: r.supportNeeded || "",
    };
    setForm(initial);
    setFormBaseline(formSnapshot(initial));
    setFormError("");
    setEditing(r);
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  }

  async function submit() {
    if (!form.completedWork.trim()) {
      setFormError("请填写今日完成工作");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const result = await apiClient<{ created?: boolean; report: DailyReport }>("/api/daily-reports", {
        method: "POST",
        body: JSON.stringify({
          reportDate: form.reportDate,
          completedWork: form.completedWork.trim(),
          customerProgress: form.customerProgress.trim(),
          results: form.results.trim(),
          risks: form.risks.trim(),
          nextPlan: form.nextPlan.trim(),
          supportNeeded: form.supportNeeded.trim(),
        }),
      });
      closeModal();
      setKeyword("");
      // 保存后先把后端返回的这篇并进列表再重取：只靠失效重取时
      // 在途旧请求可能把新列表判旧，界面停在保存前（管理员实测）。
      if (result.report) q.setData((prev) => prev ? { ...prev, reports: [result.report, ...prev.reports.filter((r) => r.id !== result.report.id)].sort((a,b)=>b.reportDate.localeCompare(a.reportDate)||String(b.updatedAt||"").localeCompare(String(a.updatedAt||""))) } : prev);
      invalidateQueries("daily-reports");
      await q.refetch();
      // 后端按「本人+日期」去重：同日再交是更新当天那篇，总数不变——明说，别让人以为没存上。
      toast.success(result.created
        ? `日报已提交（${form.reportDate}）。`
        : `${form.reportDate} 已有你的日报，这次已更新当天那篇，总数不变（每人每天一篇）。`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSaving(false);
    }
  }

  async function remove(r: DailyReport) {
    if (!await confirmDialog(`确定删除 ${r.reportDate} 的日报吗？删除后无法恢复。`, { danger: true })) return;
    try {
      await apiClient(`/api/daily-reports/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      q.setData((prev) => prev ? { ...prev, reports: prev.reports.filter((x) => x.id !== r.id) } : prev);
      invalidateQueries("daily-reports");
      await q.refetch();
      toast.success("日报已删除。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "删除失败"); }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>日报</h1>
          <p>{q.data ? (keyword.trim() ? `当前筛选 ${rows.length} 篇 · 共 ${totalReports} 篇日报` : `共 ${totalReports} 篇日报`) : "加载中"} · 每人每天一篇，同日再交会更新当天那篇、总数不变</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          <Button magnetic onClick={openCreate}>写日报</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索汇报人、日期、工作内容…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <TableSkeleton fill />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="日报" keyword={keyword} onClear={() => setKeyword("")} title="还没有日报" hint="写下今天跟进了哪些客户，提交第一篇日报。" action={<Button variant="subtle" onClick={openCreate}>写日报</Button>} />
        ) : (
          <Table<DailyReport>
            columns={[
              { key: "owner", label: "汇报人", render: (r) => <span className="cell-primary">{r.owner.name}</span> },
              { key: "reportDate", label: "日期" },
              { key: "completedWork", label: "今日工作", render: (r) => snippet(r.completedWork) },
              { key: "nextPlan", label: "明日计划", render: (r) => snippet(r.nextPlan) },
              { key: "submittedAt", label: "提交时间", render: (r) => fmt(r.submittedAt) },
              {
                key: "commentCount",
                label: "评论",
                render: (r) => (r.commentCount > 0 ? <Badge tone="muted">{r.commentCount} 条</Badge> : "—"),
              },
              {
                key: "actions",
                label: "操作",
                render: (r) =>
                  r.owner.id === user?.id || user?.role === "admin" || user?.role === "super_admin" ? (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      {r.owner.id === user?.id && <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>}
                      <button className="btn btn-ghost" onClick={() => void remove(r)}>删除</button>
                    </span>
                  ) : (
                    "—"
                  ),
              },
            ]}
            rows={rows} pageSize={20} key={`${keyword}|${rows[0]?.id || ""}|${totalReports}`}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "写日报" : `编辑日报：${editing?.reportDate}`} onClose={closeModal} dirty={isFormDirty(form, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              日期 *
              <div style={{ width: 180 }}>
                <DatePicker value={form.reportDate} onChange={(v) => setForm({ ...form, reportDate: v })} />
              </div>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              今日完成工作 *
              <textarea
                className="input"
                rows={4}
                placeholder="今天完成了哪些工作…"
                value={form.completedWork}
                onChange={(e) => setForm({ ...form, completedWork: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              客户进展
              <textarea
                className="input"
                rows={2}
                placeholder="客户跟进有什么进展…"
                value={form.customerProgress}
                onChange={(e) => setForm({ ...form, customerProgress: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              成果
              <textarea
                className="input"
                rows={2}
                placeholder="今天取得了哪些成果…"
                value={form.results}
                onChange={(e) => setForm({ ...form, results: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              风险
              <textarea
                className="input"
                rows={2}
                placeholder="遇到了哪些风险或阻碍…"
                value={form.risks}
                onChange={(e) => setForm({ ...form, risks: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              明日计划
              <textarea
                className="input"
                rows={3}
                placeholder="明天计划做什么…"
                value={form.nextPlan}
                onChange={(e) => setForm({ ...form, nextPlan: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              需要的支持
              <textarea
                className="input"
                rows={2}
                placeholder="需要团队或主管提供什么支持…"
                value={form.supportNeeded}
                onChange={(e) => setForm({ ...form, supportNeeded: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <p style={{ color: existingSameDay ? "var(--amber)" : "var(--muted)", fontSize: 13, margin: 0 }}>
              {existingSameDay
                ? `${form.reportDate} 已有你的日报：这次提交会更新当天那篇，总数不会增加（每人每天一篇）。`
                : "每人每天一篇：同一天重复提交会更新当天的日报，总数不会增加。"}
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={submit} disabled={saving || !form.completedWork.trim() || (Boolean(editing) && !isFormDirty(form, formBaseline))}>
                {saving ? "提交中…" : "提交日报"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

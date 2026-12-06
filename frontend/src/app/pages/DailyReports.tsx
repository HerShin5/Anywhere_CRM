/**
 * 团队日报：日报列表 + 写日报。
 * 同一天重复提交会更新当天的日报（后端按 ownerId + reportDate 去重）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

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

function today(): string {
  return new Date().toISOString().slice(0, 10);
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

export function DailyReports() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [reportDate, setReportDate] = useState(today());
  const [completedWork, setCompletedWork] = useState("");
  const [nextPlan, setNextPlan] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const q = useQuery("daily-reports", () =>
    apiClient<{ reports: DailyReport[]; owners: { id: string; name: string }[]; canViewTeam: boolean }>("/api/daily-reports"),
  );
  const rows = useMemo(() => {
    const list = q.data?.reports ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((r) =>
      [r.owner.name, r.reportDate, r.completedWork, r.nextPlan].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function submit() {
    if (!completedWork.trim()) {
      setFormError("请填写今日完成工作");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await apiClient("/api/daily-reports", {
        method: "POST",
        body: JSON.stringify({ reportDate, completedWork: completedWork.trim(), nextPlan: nextPlan.trim() }),
      });
      setCompletedWork("");
      setNextPlan("");
      setShowForm(false);
      invalidateQueries("daily-reports");
      await q.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>日报</h1>
          <p>{q.data ? `${rows.length} 篇日报` : "加载中"} · 每天一篇，写给团队看的今日工作与明日计划</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("daily-reports");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "写日报"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title="写日报">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              日期
              <Input type="date" value={reportDate} onChange={(e) => setReportDate(e.target.value)} style={{ width: 180, marginTop: 4 }} />
            </label>
            <label>
              今日工作
              <textarea
                className="input"
                rows={4}
                placeholder="今天完成了哪些工作…"
                value={completedWork}
                onChange={(e) => setCompletedWork(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <label>
              明日计划
              <textarea
                className="input"
                rows={3}
                placeholder="明天计划做什么…"
                value={nextPlan}
                onChange={(e) => setNextPlan(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div>
              <Button onClick={submit} disabled={saving || !completedWork.trim()}>
                {saving ? "提交中…" : "提交日报"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索汇报人、日期、工作内容…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有日报" hint="点右上角“写日报”，提交今天的第一篇日报。" />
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
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

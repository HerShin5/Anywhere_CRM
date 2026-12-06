/**
 * 跟进提醒：提醒规则列表 + 启用/停用。
 * 后端是“规则”不是单条提醒：每条规则按条件匹配客户，命中后在待办中心生成待办。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

interface Reminder {
  id: string;
  title: string;
  rule: string;
  dueAt: string;
  ruleType?: "quote_no_reply" | "sample_feedback" | "inactive_customer" | "high_value_revisit" | "custom_due";
  targetCustomerIds?: string[];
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

export function Reminders() {
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const q = useQuery("reminders", () => apiClient<{ reminders: Reminder[] }>("/api/reminders"));
  const rows = useMemo(() => {
    const list = q.data?.reminders ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((r) =>
      [r.title, r.rule, RULE_TYPE_LABELS[r.ruleType || ""] || ""].some((v) => v.toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function toggle(id: string) {
    setBusyId(id);
    setActionError("");
    try {
      await apiClient(`/api/reminders/${encodeURIComponent(id)}/toggle`, { method: "POST" });
      invalidateQueries("reminders");
      await q.refetch();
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
          <h1>跟进提醒</h1>
          <p>{q.data ? `${rows.length} 条提醒规则` : "加载中"} · 规则命中客户后自动在待办中心生成跟进任务</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("reminders");
            q.refetch();
          }}
        >
          刷新
        </Button>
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
          <EmptyState title="没有提醒规则" hint="在旧版工作台新建提醒规则后，会出现在这里。" />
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
                    <Badge tone="muted">已停用</Badge>
                  ) : (
                    <Badge tone="green">启用中</Badge>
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
                  <Button variant="subtle" disabled={busyId === r.id} onClick={() => toggle(r.id)}>
                    {r.enabled === false || r.status === "disabled" ? "启用" : "停用"}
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

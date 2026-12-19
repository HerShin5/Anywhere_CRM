/**
 * 本月新线索（仪表盘模块，B 批）。
 * 数据复用仪表盘已有的线索缓存：useQuery("dashboard-leads-v3")，不另发请求。
 * 范围是本月新增线索（createdAt 在本月内，口径与 Dashboard.tsx 的 leadsThisMonth 一致），
 * 按 app/modules/lead-score.ts 的 calcLeadScore 算分取前 5 条；点一行跳线索页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import { calcLeadScore } from "../modules/lead-score";

const MAX_ROWS = 5;

/** 本月起止（本地时区），与 Dashboard.tsx 的 monthRange 同口径。 */
function inCurrentMonth(iso: string | undefined, now: Date): boolean {
  if (!iso) return false;
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= start && t < end;
}

function scoreTone(score: number): "brand" | "amber" | "muted" {
  if (score >= 80) return "brand";
  if (score >= 60) return "amber";
  return "muted";
}

export function MonthLeads({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("dashboard-leads-v3", () => api.leads.list());
  const now = useMemo(() => new Date(), []);

  const { rows, monthCount } = useMemo(() => {
    const list = q.data?.leads ?? [];
    const monthLeads = list.filter((l) => inCurrentMonth(l.createdAt, now));
    const rows = monthLeads
      .map((l) => ({ lead: l, score: calcLeadScore(l).total }))
      .sort((a, b) => b.score - a.score || (a.lead.company || "").localeCompare(b.lead.company || ""))
      .slice(0, MAX_ROWS);
    return { rows, monthCount: monthLeads.length };
  }, [q.data, now]);

  return (
    <Card
      dragHandle={dragHandle}
      title="本月新线索"
      sub={q.data ? (rows.length > 0 ? `本月新增 ${monthCount} 条 · 按智能评分取前 ${rows.length} 条` : "本月暂无新增线索") : "本月新增线索，按智能评分排序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/leads")}>
          查看全部
        </Button>
        </>
      }
    >
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="本月暂无新线索" hint="新建线索后，这里会按智能评分列出本月最值得跟进的线索。" />
      ) : (
        <div>
          {rows.map(({ lead, score }) => (
            <button
              key={lead.id}
              type="button"
              className="feed-item"
              style={{
                width: "100%",
                background: "none",
                borderWidth: "0 0 1px",
                borderStyle: "solid",
                borderColor: "var(--line-soft)",
                textAlign: "left",
                cursor: "pointer",
                font: "inherit",
                color: "inherit",
                alignItems: "center",
              }}
              onClick={() => navigate("/leads")}
              title={lead.company}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {lead.company}
                {lead.country ? (
                  <span style={{ color: "var(--muted)", fontSize: 13 }}> · {lead.country}</span>
                ) : null}
              </span>
              <Badge tone={scoreTone(score)}>{score} 分</Badge>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

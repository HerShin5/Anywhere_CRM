/**
 * 今日新增线索（仪表盘模块，H2 批）。
 * 数据复用仪表盘已有的线索缓存：useQuery("dashboard-leads-v3")，不另发请求。
 * 口径：createdAt 是今天的线索（MonthLeads.tsx 的本月写法改成今天），
 * 按 createdAt 倒序取 5 条；每行公司名 + 国家 + 分数徽章（复用 MonthLeads
 * 的 calcLeadScore 与评分色：≥80 brand / ≥60 amber / 其余 muted）；
 * 点行跳线索页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import { calcLeadScore } from "../modules/lead-score";

const MAX_ROWS = 5;

/** 创建时间写成 HH:mm（本地时间，与「今天」口径一致）。 */
function fmtCreatedTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** createdAt 是不是今天（本地日期）。 */
function isToday(iso: string | undefined, now: Date): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function scoreTone(score: number): "brand" | "amber" | "muted" {
  if (score >= 80) return "brand";
  if (score >= 60) return "amber";
  return "muted";
}

export function TodayLeads({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("dashboard-leads-v3", () => api.leads.list());
  const now = useMemo(() => new Date(), []);

  const { rows, todayCount } = useMemo(() => {
    const list = q.data?.leads ?? [];
    const todayLeads = list.filter((l) => isToday(l.createdAt, now));
    const rows = todayLeads
      .map((l) => ({ lead: l, score: calcLeadScore(l).total }))
      .sort((a, b) => {
        const ta = new Date(a.lead.createdAt || "").getTime();
        const tb = new Date(b.lead.createdAt || "").getTime();
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
    return { rows, todayCount: todayLeads.length };
  }, [q.data, now]);

  return (
    <Card
      dragHandle={dragHandle}
      title="今日新增线索"
      sub={q.data ? (rows.length > 0 ? `按创建时间算，今天新增 ${todayCount} 条 · 按创建时间倒序列最新 ${rows.length} 条` : "按创建时间算，今天暂无新增线索") : "按创建时间算的今日新增线索，最新在前"}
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
        <EmptyState title="今天暂无新增线索" hint="按创建时间算；新建线索后，这里会按创建时间倒序列出今天新增的线索。" />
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
              {fmtCreatedTime(lead.createdAt) && (
                <span style={{ fontSize: 13, color: "var(--muted)", flex: "0 0 auto" }}>创建 {fmtCreatedTime(lead.createdAt)}</span>
              )}
              <Badge tone={scoreTone(score)}>{score} 分</Badge>
            </button>
          ))}
          {todayCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {todayCount - MAX_ROWS} 条今日新增未列出，
              <button
                type="button"
                onClick={() => navigate("/leads")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
              >
                去线索页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

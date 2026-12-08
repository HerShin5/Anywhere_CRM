/**
 * 今日日报（仪表盘模块，H3 批）。
 * 数据与日报页共用同一份缓存：useQuery("daily-reports")，调
 * GET /api/daily-reports（DailyReports.tsx 同写法），不另发请求。
 * 口径：reportDate 是今天的日报，按提交时间（submittedAt）倒序取 5 条；
 * “今天”与日报页的 today() 同写法（toISOString 取 UTC 日期），与页内
 * 新建日报时写的 reportDate 是同一口径，不会两边对不上。
 * 每行提交人 + 提交时间 + 摘要（今日完成工作前 60 字，DailyReports.tsx
 * 的 snippet 同写法）；点行跳日报页；空态“今天还没有人交日报”。
 * DailyReport 只在 DailyReports.tsx 里定义（未导出），这里按同一形状
 * 本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

interface DailyReport {
  id: string;
  reportDate: string;
  completedWork: string;
  submittedAt: string;
  owner: { id: string; name: string };
}

/** 今天 YYYY-MM-DD（DailyReports.tsx 的 today() 同写法）。 */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** 提交时间写成 HH:mm（今天的日报，日期不用重复写）。 */
function fmtTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 摘要：前 60 字，超了加 …（DailyReports.tsx 的 snippet 同写法）。 */
function snippet(text: string): string {
  const t = (text || "").trim();
  return t.length > 60 ? `${t.slice(0, 60)}…` : t || "—";
}

export function TodayReports({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("daily-reports", () =>
    apiClient<{ reports: DailyReport[] }>("/api/daily-reports"),
  );
  const todayStr = useMemo(() => today(), []);

  const { rows, todayCount } = useMemo(() => {
    const todays = (q.data?.reports ?? []).filter((r) => r.reportDate === todayStr);
    const rows = [...todays]
      .sort((a, b) => {
        const ta = new Date(a.submittedAt || "").getTime();
        const tb = new Date(b.submittedAt || "").getTime();
        return (Number.isNaN(tb) ? -1 : tb) - (Number.isNaN(ta) ? -1 : ta);
      })
      .slice(0, MAX_ROWS);
    return { rows, todayCount: todays.length };
  }, [q.data, todayStr]);

  return (
    <Card
      dragHandle={dragHandle}
      title="今日日报"
      sub={q.data ? (rows.length > 0 ? `今天已交 ${todayCount} 篇日报` : "今天还没有人交日报") : "今天提交的日报，按提交时间倒序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/daily-reports")}>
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
        <div>
          <EmptyState title="今天还没有人交日报" hint="团队成员提交日报后，这里会按提交时间列出今天的日报。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/daily-reports")}>
              去日报页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {rows.map((r) => (
            <button
              key={r.id}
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
              onClick={() => navigate("/daily-reports")}
              title={`${r.owner.name} · ${snippet(r.completedWork)}`}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.owner.name}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · {snippet(r.completedWork)}</span>
              </span>
              <span style={{ color: "var(--muted)", fontSize: 12, whiteSpace: "nowrap" }}>
                {fmtTime(r.submittedAt)}
              </span>
            </button>
          ))}
          {todayCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {todayCount - MAX_ROWS} 篇，
              <button
                type="button"
                onClick={() => navigate("/daily-reports")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去日报页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 本月业绩排行（仪表盘模块，H3 批；提成下线后改接排行接口）。
 * 数据：GET /api/dashboard/leaderboard?period=month（近 30 天成交金额），
 * 与排行页共用缓存键 leaderboard-month。口径：按成交金额倒序前 5 名；
 * 点行跳排行页；空态“近 30 天暂无业绩记录”。
 */
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

interface LeaderboardEntry {
  userId: string;
  userName: string;
  wonAmount: number;
  wonCount: number;
  userStatus?: string;
}

function money(value: number): string {
  return `¥${Math.round(Number(value || 0)).toLocaleString("zh-CN")}`;
}

function rankTone(rank: number): "brand" | "amber" | "muted" {
  if (rank === 1) return "brand";
  if (rank <= 3) return "amber";
  return "muted";
}

export function PerfRanking({ dragHandle, editExtra }: { dragHandle?: ReactNode; editExtra?: ReactNode }) {
  const q = useQuery("leaderboard-month", () =>
    apiClient<{ entries: LeaderboardEntry[] }>("/api/dashboard/leaderboard?period=month"),
  );
  const ranked = (q.data?.entries ?? [])
    .filter((e) => (!e.userStatus || e.userStatus === "active") && e.wonAmount > 0)
    .sort((a, b) => b.wonAmount - a.wonAmount);
  const rows = ranked.slice(0, MAX_ROWS);
  const totalSales = ranked.reduce((s, r) => s + r.wonAmount, 0);

  return (
    <Card
      dragHandle={dragHandle}
      title="本月业绩排行"
      sub={q.data ? (rows.length > 0 ? `近 30 天 · ${ranked.length} 人有成交 · 成交额 ${money(totalSales)}` : "近 30 天暂无业绩记录") : "近 30 天各业务员的成交额排行"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/leaderboard")}>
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
          <EmptyState compact title="近 30 天暂无业绩记录" hint="商机成交后，这里会按成交金额列出业绩前 5 名。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/leaderboard")}>
              去排行页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {rows.map((r, i) => (
            <button
              key={r.userId}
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
              onClick={() => navigate("/leaderboard")}
              title={`${r.userName} · 成交额 ${money(r.wonAmount)}`}
            >
              <Badge tone={rankTone(i + 1)}>第 {i + 1} 名</Badge>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.userName}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · {r.wonCount} 单</span>
              </span>
              <span className="num" style={{ fontWeight: 600 }}>{money(r.wonAmount)}</span>
            </button>
          ))}
          {ranked.length > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {ranked.length - MAX_ROWS} 人，
              <button
                type="button"
                onClick={() => navigate("/leaderboard")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去排行页看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 本月我的业绩（仪表盘模块，H2 批；提成下线后改接排行接口）。
 * 数据：GET /api/dashboard/leaderboard?period=month，取本人一行：
 * 近 30 天成交额 + 成交单数 + 名次。点卡片跳排行页。
 */
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

interface LeaderboardEntry {
  userId: string;
  userName: string;
  rank: number;
  wonAmount: number;
  wonCount: number;
  followUps: number;
}

function money(value: number): string {
  return `¥${Math.round(Number(value || 0)).toLocaleString("zh-CN")}`;
}

export function MyPerformance({ dragHandle, editExtra }: { dragHandle?: ReactNode; editExtra?: ReactNode }) {
  const { user } = useAuth();
  const q = useQuery("leaderboard-month", () =>
    apiClient<{ entries: LeaderboardEntry[] }>("/api/dashboard/leaderboard?period=month"),
  );
  const mine = user ? (q.data?.entries ?? []).find((e) => e.userId === user.id) : undefined;
  const hasRecord = Boolean(mine && (mine.wonAmount > 0 || mine.wonCount > 0));

  return (
    <Card
      dragHandle={dragHandle}
      title="本月我的业绩"
      sub={q.data ? (hasRecord ? `近 30 天 · 第 ${mine!.rank} 名` : "近 30 天暂无业绩记录") : "近 30 天我名下的成交"}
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
      ) : !hasRecord ? (
        <div>
          <EmptyState compact title="近 30 天暂无业绩记录" hint="商机成交后，这里会显示我的成交金额与名次。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/leaderboard")}>
              去排行页
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => navigate("/leaderboard")}
          title="去排行页"
          style={{
            width: "100%",
            background: "none",
            border: 0,
            padding: 0,
            textAlign: "left",
            cursor: "pointer",
            font: "inherit",
            color: "inherit",
          }}
        >
          <div style={{ display: "flex", gap: 12, alignItems: "stretch" }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>近 30 天成交额</div>
              <div className="num" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                {money(mine!.wonAmount)}
              </div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>成交单数</div>
              <div className="num" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                {mine!.wonCount} 单
              </div>
            </div>
            <div style={{ alignSelf: "flex-start" }}>
              <Badge tone="brand" dot>
                第 {mine!.rank} 名
              </Badge>
            </div>
          </div>
          <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
            点卡片去排行页查看明细
          </p>
        </button>
      )}
    </Card>
  );
}

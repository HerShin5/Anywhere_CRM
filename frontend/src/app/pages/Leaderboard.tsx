/**
 * 排行：销售业绩排行榜（按成交金额排序）。
 * 后端：GET /api/dashboard/leaderboard?period=week|month|quarter|year
 * （backend/src/routes/reports.ts）。口径：周期内成交金额 / 成交单数 /
 * 新增客户（线索转化）/ 转化率 / 跟进次数 / 综合评分；scope 为“仅本人”
 * 时只返回当前用户一行。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Select, Spinner, StatCard, Table, RefreshButton } from "../components/ui";
import { AccordionSection } from "../components/Accordion";
import { formatMoney } from "../currency";

interface LeaderboardEntry {
  id: string;
  userId: string;
  userName: string;
  rank: number;
  wonAmount: number;
  wonCount: number;
  newCustomers: number;
  conversionRate: number;
  followUps: number;
  score: number;
  userStatus?: string;
  prevWonAmount: number;
}

interface LeaderboardResponse {
  scope: string;
  period: string;
  entries: Omit<LeaderboardEntry, "id">[];
}

function money(n: number): string {
  // 成交金额全站 USD 口径：显示 $ 不是 ¥（与订单/商机/仪表盘一致，走统一币种工具）。
  return formatMoney("USD", Math.round(n));
}

export function Leaderboard() {
  const [period, setPeriod] = useState("week");
  const q = useQuery(`leaderboard-${period}`, () =>
    apiClient<LeaderboardResponse>(`/api/dashboard/leaderboard?period=${encodeURIComponent(period)}`),
  );
  // 待审核（pending）/已停用成员不进排行：后端只取 active，前端再过滤一遍并重排名次。
  const rows = useMemo(
    () =>
      (q.data?.entries ?? [])
        .filter((e) => !e.userStatus || e.userStatus === "active")
        .map((e, i) => ({ ...e, id: e.userId, rank: i + 1 })),
    [q.data],
  );
  const top = rows[0];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>排行</h1>
          <p>{q.data ? `${q.data.period} · ${q.data.scope} · ${rows.length} 人上榜` : "加载中"} · 按周期内成交金额排序</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Select value={period} onChange={(e) => setPeriod(e.target.value)} style={{ width: 140 }} aria-label="统计周期">
            <option value="week">近 7 天</option>
            <option value="month">近 30 天</option>
            <option value="quarter">近 90 天</option>
            <option value="year">近 365 天</option>
          </Select>
          <RefreshButton onRefresh={() => q.refetch()} />
        </div>
      </div>

      {top && (
        <div className="card-equal-row" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          <StatCard label="第一名" value={top.userName} sub={`${money(top.wonAmount)} · ${top.wonCount} 单`} />
          <StatCard label="第一名新增客户" value={`${top.newCustomers} 个`} sub={`转化率 ${top.conversionRate}%`} />
          <StatCard label="第一名跟进" value={`${top.followUps} 次`} sub={`综合评分 ${top.score}`} />
        </div>
      )}

      <AccordionSection title="分数怎么算" summary="综合评分与名次口径"><p className="tab-guide" style={{margin:0}}>
        分数怎么算：综合评分 = 成交金额÷1000 + 成交单数×200 + 新增客户×500 + 跟进次数×20（周期内统计，名次先按成交金额排）。
        待审核、已停用的成员不进排行；转化率 = 历史成交商机 ÷ 未丢单商机。
      </p></AccordionSection>
      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState compact title="暂无排行数据" hint="该周期内还没有成交记录。" />
        ) : (
          <Table<LeaderboardEntry>
            columns={[
              { key: "rank", label: "名次", render: (e) => <span className="cell-primary">{e.rank}</span> },
              { key: "userName", label: "成员", render: (e) => <span className="cell-primary">{e.userName}</span> },
              { key: "wonAmount", label: "成交金额", render: (e) => money(e.wonAmount) },
              { key: "wonCount", label: "成交单数", render: (e) => `${e.wonCount} 单` },
              { key: "newCustomers", label: "新增客户", render: (e) => `${e.newCustomers} 个` },
              { key: "conversionRate", label: "转化率", render: (e) => `${e.conversionRate}%` },
              { key: "followUps", label: "跟进次数", render: (e) => `${e.followUps} 次` },
              { key: "score", label: "综合评分", render: (e) => String(e.score) },
              {
                key: "trend",
                label: "较上周期",
                render: (e) => {
                  const diff = e.wonAmount - (e.prevWonAmount || 0);
                  if (diff > 0) return <Badge tone="green">↑ {money(diff)}</Badge>;
                  if (diff < 0) return <Badge tone="rose">↓ {money(-diff)}</Badge>;
                  return <Badge tone="muted">持平</Badge>;
                },
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

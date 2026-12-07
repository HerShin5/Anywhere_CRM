/**
 * 仪表盘：概览数字 + 商机阶段分布 + 最近动态。
 * 数字全部来自三个列表接口的客户端聚合（与架构文档 §5 一致）。
 */
import { useMemo } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Badge, Card, EmptyState, ErrorState, Skeleton, StatCard, TableSkeleton } from "../components/ui";
import { WorldClock } from "../components/WorldClock";
import { ICONS } from "../components/icons";

const STAGE_ORDER = ["询盘", "已联系", "已报价", "样品", "谈判", "成交", "丢单"];

export function Dashboard() {
  const customers = useQuery("dashboard-customers", () => api.customers.list("team"));
  const leads = useQuery("dashboard-leads", () => api.leads.list());
  const deals = useQuery("dashboard-deals", () => api.deals.list());

  const loading = customers.loading || leads.loading || deals.loading;
  const error = customers.error || leads.error || deals.error;
  const stats = useMemo(() => {
    const cs = customers.data?.customers ?? [];
    const ls = leads.data?.leads ?? [];
    const ds = deals.data?.deals ?? [];
    const won = ds.filter((d) => d.stage === "成交");
    const pipeline = ds
      .filter((d) => d.stage !== "成交" && d.stage !== "丢单")
      .reduce((sum, d) => sum + d.amount, 0);
    const byStage = STAGE_ORDER.map((stage) => ({
      stage,
      count: ds.filter((d) => d.stage === stage).length,
      amount: ds.filter((d) => d.stage === stage).reduce((s, d) => s + d.amount, 0),
    }));
    const maxStage = Math.max(1, ...byStage.map((b) => b.count));
    return { customers: cs.length, leads: ls.length, deals: ds.length, won: won.length, pipeline, byStage, maxStage };
  }, [customers.data, leads.data, deals.data]);

  /* 视频2 细节1：加载时先给骨架屏（形状与真实布局对应），不要中间一个转圈、完事啪一下全弹出来 */
  if (loading)
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>仪表盘</h1>
            <p>今日业务一览 · 数据来自客户、线索与商机</p>
          </div>
        </div>
        <div className="stats-row">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="stat-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Skeleton width="45%" height={13} />
              <Skeleton width="60%" height={28} />
              <Skeleton width="35%" height={12} />
            </div>
          ))}
        </div>
        <Card title="世界时间">
          <Skeleton width="100%" height={64} />
        </Card>
        <Card title="商机阶段分布">
          <TableSkeleton rows={5} />
        </Card>
      </div>
    );
  if (error) return <ErrorState error={error} onRetry={() => { customers.refetch(); leads.refetch(); deals.refetch(); }} />;

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>仪表盘</h1>
          <p>今日业务一览 · 数据来自客户、线索与商机</p>
        </div>
      </div>

      <div className="stats-row">
        <StatCard label="客户总数" value={String(stats.customers)} countTo={stats.customers} sub="团队范围" icon={ICONS.customers ? <ICONS.customers /> : undefined} />
        <StatCard label="线索总数" value={String(stats.leads)} countTo={stats.leads} sub="未删除" icon={ICONS.leads ? <ICONS.leads /> : undefined} />
        <StatCard label="进行中商机" value={String(stats.deals - stats.won)} countTo={stats.deals - stats.won} sub={`${stats.won} 个已成交`} icon={ICONS.briefcase ? <ICONS.briefcase /> : undefined} />
        <StatCard label="在途金额" value={`¥${stats.pipeline.toLocaleString()}`} countTo={stats.pipeline} format={(n) => `¥${Math.round(n).toLocaleString()}`} sub="未成交商机合计" icon={ICONS.money ? <ICONS.money /> : undefined} />
      </div>

      <Card title="世界时间" className="clock-card">
        <p className="clock-hint">
          海外客户在不同时区，约电话、发邮件前先对一下当地时间。
        </p>
        <WorldClock dark />
      </Card>

      <Card title="商机阶段分布">
        {stats.deals === 0 ? (
          <EmptyState title="暂无商机" hint="新建客户并推进到商机后，这里会显示各阶段分布。" />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {stats.byStage.map((row) => (
              <div key={row.stage} style={{ display: "grid", gridTemplateColumns: "64px 1fr 120px", gap: 12, alignItems: "center" }}>
                <span style={{ fontSize: 12, color: "var(--text)" }}>{row.stage}</span>
                <div style={{ height: 8, borderRadius: 4, background: "var(--line-soft)", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.round((row.count / stats.maxStage) * 100)}%`,
                      height: "100%",
                      background: row.stage === "成交" ? "var(--green)" : row.stage === "丢单" ? "var(--faint)" : "var(--brand)",
                      borderRadius: 4,
                    }}
                  />
                </div>
                <span className="num" style={{ fontSize: 12, color: "var(--muted)", textAlign: "right" }}>
                  {row.count} 个 · ¥{row.amount.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="最近商机动态">
        {(() => {
          const events = (deals.data?.events ?? []).slice(0, 8) as { id: string; title?: string; content?: string; createdAt?: string; operatorName?: string }[];
          if (events.length === 0) return <EmptyState title="暂无动态" hint="商机阶段变化、跟进记录会显示在这里。" />;
          return (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {events.map((e) => (
                <div key={e.id} style={{ display: "flex", gap: 12, padding: "10px 0", borderBottom: "1px solid var(--line-soft)" }}>
                  <Badge tone="muted">{e.operatorName || "系统"}</Badge>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, color: "var(--ink)" }}>{e.title || e.content || "商机更新"}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>{e.createdAt || ""}</div>
                  </div>
                </div>
              ))}
            </div>
          );
        })()}
      </Card>
    </div>
  );
}

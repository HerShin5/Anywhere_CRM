/**
 * 经营报表：本月经营快照（KPI + 商机漏斗 + 风险商机）。
 * 数据来自 GET /api/reports/executive（后端 reports.ts），
 * 客户总数来自 GET /api/customers?scope=team。
 * 金额按原币分列，不跨币种合计（与后端口径一致）。
 */
import { useMemo } from "react";
import { apiClient } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner, StatCard, Table } from "../components/ui";

interface MoneyRow {
  currency: string;
  amount: number;
}

interface FunnelRow {
  stage: string;
  count: number;
  amounts: MoneyRow[];
  riskCount: number;
  weight: number;
  width?: number;
}

interface RiskRow {
  id: string;
  customer: string;
  owner: string;
  stage: string;
  amount: number;
  currency: string;
  riskReasons: string[];
  nextAction: string;
  expectedCloseAt: string;
}

interface ExecutiveReport {
  title: string;
  period: { label: string };
  headline: string;
  dataStatus: string;
  metrics: {
    activeDealCount: number;
    activePipeline: MoneyRow[];
    weightedForecast: MoneyRow[];
    expectedThisMonth: MoneyRow[];
    wonThisMonth: MoneyRow[];
    riskAmounts: MoneyRow[];
    riskDealCount: number;
    winRate: number | null;
    closedCount: number;
  };
  funnel: FunnelRow[];
  riskRows: RiskRow[];
}

function moneyRows(rows: MoneyRow[]): string {
  if (!rows || rows.length === 0) return "—";
  return rows.map((r) => `${r.currency} ${Math.round(r.amount).toLocaleString("en-US")}`).join("、");
}

export function Reports() {
  const report = useQuery("reports-executive", () => apiClient<ExecutiveReport>("/api/reports/executive"));
  const customers = useQuery("reports-customers", () => apiClient<{ customers: Customer[] }>("/api/customers?scope=team"));

  const loading = report.loading || customers.loading;
  const error = report.error || customers.error;
  const funnelRows = useMemo(
    () =>
      (report.data?.funnel ?? []).map((row) => ({
        id: row.stage,
        stage: row.stage,
        count: row.count,
        amounts: row.amounts,
        riskCount: row.riskCount,
      })),
    [report.data],
  );

  function refresh() {
    invalidateQueries("reports-");
    void report.refetch();
    void customers.refetch();
  }

  if (loading) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>经营报表</h1>
            <p>加载中</p>
          </div>
        </div>
        <Spinner />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>经营报表</h1>
            <p>报表加载失败</p>
          </div>
        </div>
        <ErrorState error={error} onRetry={refresh} />
      </div>
    );
  }

  const m = report.data?.metrics;
  const winRate = m?.winRate === null || m?.winRate === undefined ? "—" : `${m.winRate}%`;

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>经营报表</h1>
          <p>
            {report.data ? `${report.data.period.label} · ${report.data.dataStatus}` : "暂无报表数据"}
            {report.data?.headline ? ` · ${report.data.headline}` : ""}
          </p>
        </div>
        <Button variant="subtle" onClick={refresh}>
          刷新
        </Button>
      </div>

      <div className="stats-row">
        <StatCard label="客户总数" value={String(customers.data?.customers.length ?? 0)} sub="团队范围" />
        <StatCard label="活跃商机" value={String(m?.activeDealCount ?? 0)} sub="未成交、未丢单" />
        <StatCard label="本月成交金额" value={moneyRows(m?.wonThisMonth ?? [])} sub={`${m?.closedCount ?? 0} 个本月已关闭商机`} />
        <StatCard label="本月赢单率" value={winRate} sub={`风险商机 ${m?.riskDealCount ?? 0} 个`} />
      </div>

      <Card title="商机漏斗">
        {funnelRows.length === 0 ? (
          <EmptyState title="暂无漏斗数据" hint="新增或同步商机后，系统将自动生成漏斗快照。" />
        ) : (
          <Table
            columns={[
              { key: "stage", label: "阶段", render: (r) => <span className="cell-primary">{r.stage}</span> },
              { key: "count", label: "商机数", render: (r) => <span className="num">{r.count}</span> },
              { key: "amounts", label: "金额（原币）", render: (r) => moneyRows(r.amounts) },
              {
                key: "riskCount",
                label: "风险数",
                render: (r) =>
                  r.riskCount > 0 ? <Badge tone="amber">{r.riskCount} 个风险</Badge> : <span style={{ color: "var(--muted)" }}>无</span>,
              },
            ]}
            rows={funnelRows}
          />
        )}
      </Card>

      <Card title="加权预测">
        <p style={{ fontSize: 13, color: "var(--muted)", margin: 0 }}>
          阶段加权预测（询盘 5%、已联系 10%、已报价 30%、样品 50%、谈判 70%）：{moneyRows(m?.weightedForecast ?? [])}
          <br />
          本月预计成交：{moneyRows(m?.expectedThisMonth ?? [])} · 活跃管道：{moneyRows(m?.activePipeline ?? [])}
          <br />
          金额未应用汇率，所有金额按原币分别展示。
        </p>
      </Card>
    </div>
  );
}

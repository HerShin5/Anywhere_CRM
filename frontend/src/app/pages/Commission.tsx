/**
 * 提成对账：按月查看每位业务员的提成计算单。
 * 数据来自 GET /api/commission/calculations（后端 commission.ts）。
 * 提成比例 = 最终提成 ÷ 成交额（后端不直接返回比例，页面现算）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

type CalculationStatus = "pending" | "calculated" | "reviewed" | "locked";

interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  salesAmount: number;
  autoCommission: number;
  manualAdjustment: number;
  finalCommission: number;
  status: CalculationStatus;
}

interface CommissionOwner {
  id: string;
  name: string;
  email: string;
  role: string;
  teamId: string;
}

interface CalculationsResponse {
  calculations: CommissionCalculation[];
  owners: CommissionOwner[];
  canReview: boolean;
  canSelectOwner: boolean;
  selectedOwnerId: string;
}

const STATUS_LABEL: Record<CalculationStatus, string> = {
  pending: "待计算",
  calculated: "已计算",
  reviewed: "已复核",
  locked: "已锁定",
};

const STATUS_TONE: Record<CalculationStatus, "muted" | "amber" | "green" | "brand"> = {
  pending: "muted",
  calculated: "amber",
  reviewed: "brand",
  locked: "green",
};

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function money(value: number): string {
  return `¥${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function Commission() {
  const [month, setMonth] = useState(currentMonth());
  const [keyword, setKeyword] = useState("");
  const [recalculating, setRecalculating] = useState(false);
  const q = useQuery(`commission-${month}`, () =>
    apiClient<CalculationsResponse>(`/api/commission/calculations?month=${encodeURIComponent(month)}`),
  );

  const ownerName = useMemo(() => {
    const map = new Map<string, string>();
    (q.data?.owners ?? []).forEach((o) => map.set(o.id, o.name));
    return map;
  }, [q.data]);

  const rows = useMemo(() => {
    const list = q.data?.calculations ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) => (ownerName.get(c.ownerId) || c.ownerId).toLowerCase().includes(kw));
  }, [q.data, keyword, ownerName]);

  const totals = useMemo(() => {
    const list = q.data?.calculations ?? [];
    return {
      sales: list.reduce((s, c) => s + Number(c.salesAmount || 0), 0),
      commission: list.reduce((s, c) => s + Number(c.finalCommission || 0), 0),
    };
  }, [q.data]);

  async function recalculate() {
    setRecalculating(true);
    try {
      await apiClient("/api/commission/calculations/recalculate", {
        method: "POST",
        body: JSON.stringify({ month }),
      });
      invalidateQueries("commission");
      await q.refetch();
    } finally {
      setRecalculating(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>提成对账</h1>
          <p>
            {q.data
              ? `${month} · ${rows.length} 张提成单 · 成交额 ${money(totals.sales)} · 提成合计 ${money(totals.commission)}`
              : "加载中"}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => { invalidateQueries("commission"); q.refetch(); }}>
            刷新
          </Button>
          <Button onClick={recalculate} disabled={recalculating}>
            {recalculating ? "计算中…" : "重新计算"}
          </Button>
        </div>
      </div>

      <div className="toolbar">
        <Input
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value || currentMonth())}
          style={{ width: 160 }}
        />
        <Input placeholder="搜索业务员…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 220 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="本月暂无提成单" hint="成交商机同步为销售记录并确认后，点“重新计算”生成提成单。" />
        ) : (
          <Table<CommissionCalculation>
            columns={[
              { key: "ownerId", label: "业务员", render: (r) => <span className="cell-primary">{ownerName.get(r.ownerId) || r.ownerId}</span> },
              { key: "month", label: "周期" },
              { key: "salesAmount", label: "成交额", render: (r) => <span className="num">{money(r.salesAmount)}</span> },
              {
                key: "rate",
                label: "提成比例",
                render: (r) =>
                  r.salesAmount > 0 ? (
                    <span className="num">{((Number(r.finalCommission || 0) / Number(r.salesAmount)) * 100).toFixed(2)}%</span>
                  ) : (
                    "—"
                  ),
              },
              { key: "finalCommission", label: "提成金额", render: (r) => <span className="num">{money(r.finalCommission)}</span> },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>,
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

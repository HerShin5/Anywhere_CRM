/**
 * 本月业绩排行（仪表盘模块，H3 批）。
 * 数据与提成页共用同一份缓存：useQuery(`commission-${month}`)，调
 * GET /api/commission/calculations?month=本月（Commission.tsx 同写法），
 * 不另发请求。
 * 口径：按 ownerId 汇总本月成交额（salesAmount）倒序排前 5 名；提成
 * （finalCommission）只作行内次要信息展示，不参与排序——成交额是
 * 原始成交额，提成是按后端提成规则派生的，排业绩按成交额更稳。
 * 每行名次 + 人名 + 成交额；点行跳提成页；空态“本月暂无业绩记录”。
 * CommissionCalculation / CalculationStatus 只在 Commission.tsx 里定义
 * （未导出），这里按同一形状本地定义最小子集；owners 同页返回的
 * CommissionOwner 列表（id → name）同样本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

type CalculationStatus = "pending" | "calculated" | "reviewed" | "locked";

interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  salesAmount: number;
  finalCommission: number;
  status: CalculationStatus;
}

interface CommissionOwner {
  id: string;
  name: string;
}

interface CalculationsResponse {
  calculations: CommissionCalculation[];
  owners: CommissionOwner[];
}

/** 本月 YYYY-MM（Commission.tsx 的 currentMonth 同写法）。 */
function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** 金额写成 ¥ + 两位小数（Commission.tsx 的 money 同写法）。 */
function money(value: number): string {
  return `¥${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function rankTone(rank: number): "brand" | "amber" | "muted" {
  if (rank === 1) return "brand";
  if (rank <= 3) return "amber";
  return "muted";
}

export function PerfRanking({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const month = useMemo(() => currentMonth(), []);
  const q = useQuery(`commission-${month}`, () =>
    apiClient<CalculationsResponse>(`/api/commission/calculations?month=${encodeURIComponent(month)}`),
  );

  const { rows, totalSales, personCount } = useMemo(() => {
    const byOwner = new Map<string, { sales: number; commission: number }>();
    for (const c of q.data?.calculations ?? []) {
      const cur = byOwner.get(c.ownerId) ?? { sales: 0, commission: 0 };
      cur.sales += Number(c.salesAmount || 0);
      cur.commission += Number(c.finalCommission || 0);
      byOwner.set(c.ownerId, cur);
    }
    const nameOf = new Map((q.data?.owners ?? []).map((o) => [o.id, o.name]));
    const ranked = [...byOwner.entries()]
      .map(([ownerId, v]) => ({ ownerId, name: nameOf.get(ownerId) || ownerId, sales: v.sales, commission: v.commission }))
      .sort((a, b) => b.sales - a.sales);
    return {
      rows: ranked.slice(0, MAX_ROWS),
      totalSales: ranked.reduce((s, r) => s + r.sales, 0),
      personCount: ranked.length,
    };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="本月业绩排行"
      sub={q.data ? (rows.length > 0 ? `${month} · ${personCount} 人有业绩 · 成交额 ${money(totalSales)}` : "本月暂无业绩记录") : "本月各业务员的成交额排行"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/commission")}>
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
          <EmptyState title="本月暂无业绩记录" hint="本月成交产生提成单后，这里会按成交额列出业绩前 5 名。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/commission")}>
              去提成页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {rows.map((r, i) => (
            <button
              key={r.ownerId}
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
              onClick={() => navigate("/commission")}
              title={`${r.name} · 成交额 ${money(r.sales)}`}
            >
              <Badge tone={rankTone(i + 1)}>第 {i + 1} 名</Badge>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.name}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · 提成 {money(r.commission)}</span>
              </span>
              <span className="num" style={{ fontWeight: 600 }}>{money(r.sales)}</span>
            </button>
          ))}
          {personCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {personCount - MAX_ROWS} 人，
              <button
                type="button"
                onClick={() => navigate("/commission")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去提成页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 佣金待结算（仪表盘模块，H4 批）。
 * 数据与提成页共用同一份缓存：useQuery(`commission-${month}`)，调
 * GET /api/commission/calculations?month=本月（Commission.tsx 同写法），
 * 不另发请求。
 * 口径：“待结算”= 未锁定，即 status 不是 "locked"（pending 待计算 /
 * calculated 已计算 / reviewed 已复核三档都算待结算；Commission.tsx
 * 第 15 行的 STATUS_LABEL 里 locked = “已锁定”，只有已锁定才算结清）。
 * 按提成金额（finalCommission）倒序取 5 条；每行业务员 + 提成 + 状态
 * 徽章；点行跳提成页；空态“没有待结算佣金”。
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

const STATUS_LABEL: Record<CalculationStatus, string> = {
  pending: "待计算",
  calculated: "已计算",
  reviewed: "已复核",
  locked: "已锁定",
};

const STATUS_TONE: Record<CalculationStatus, "muted" | "amber" | "green"> = {
  pending: "muted",
  calculated: "amber",
  reviewed: "green",
  locked: "green",
};

/** 本月 YYYY-MM（Commission.tsx 的 currentMonth 同写法）。 */
function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** 金额写成 ¥ + 两位小数（Commission.tsx 的 money 同写法）。 */
function money(value: number): string {
  return `¥${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function CommissionPending({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const month = useMemo(() => currentMonth(), []);
  const q = useQuery(`commission-${month}`, () =>
    apiClient<CalculationsResponse>(`/api/commission/calculations?month=${encodeURIComponent(month)}`),
  );

  const { rows, totalCount, totalCommission } = useMemo(() => {
    // 待结算 = 未锁定（pending / calculated / reviewed），按提成金额倒序。
    const pending = (q.data?.calculations ?? []).filter((c) => c.status !== "locked");
    const nameOf = new Map((q.data?.owners ?? []).map((o) => [o.id, o.name]));
    const sorted = [...pending]
      .map((c) => ({ ...c, name: nameOf.get(c.ownerId) || c.ownerId }))
      .sort((a, b) => Number(b.finalCommission || 0) - Number(a.finalCommission || 0));
    return {
      rows: sorted.slice(0, MAX_ROWS),
      totalCount: sorted.length,
      totalCommission: sorted.reduce((s, c) => s + Number(c.finalCommission || 0), 0),
    };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="佣金待结算"
      sub={q.data ? (totalCount > 0 ? `${month} · ${totalCount} 张待结算 · 合计 ${money(totalCommission)}` : "没有待结算佣金") : "本月未锁定的提成单，按提成金额倒序"}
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
          <EmptyState title="没有待结算佣金" hint="本月提成单全部已锁定，或本月还没有提成单。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/commission")}>
              去提成页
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
              onClick={() => navigate("/commission")}
              title={`${r.name} · 提成 ${money(r.finalCommission)} · ${STATUS_LABEL[r.status]}`}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.name}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · 成交额 {money(r.salesAmount)}</span>
              </span>
              <span className="num" style={{ fontWeight: 600 }}>{money(r.finalCommission)}</span>
              <Badge tone={STATUS_TONE[r.status]} dot>{STATUS_LABEL[r.status]}</Badge>
            </button>
          ))}
          {totalCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {totalCount - MAX_ROWS} 张，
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

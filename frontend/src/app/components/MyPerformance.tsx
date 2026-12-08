/**
 * 本月我的业绩（仪表盘模块，H2 批）。
 * 数据与提成页共用同一份缓存：useQuery(`commission-${month}`)，调
 * GET /api/commission/calculations?month=本月（Commission.tsx 同写法），
 * 不另发请求。
 * 口径：取 calculations 里 ownerId === 当前登录用户 id 的那张提成单，
 * 显示本月成交额（salesAmount）+ 提成（finalCommission）+ 提成单状态；
 * 没有提成单时空态“本月暂无业绩记录”；点卡片（内容区）或“查看全部”跳提成页。
 * CommissionCalculation / CalculationStatus 只在 Commission.tsx 里定义
 * （未导出），这里按同一形状本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

type CalculationStatus = "pending" | "calculated" | "reviewed" | "locked";

interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  salesAmount: number;
  finalCommission: number;
  status: CalculationStatus;
}

interface CalculationsResponse {
  calculations: CommissionCalculation[];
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

export function MyPerformance({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const { user } = useAuth();
  const month = useMemo(() => currentMonth(), []);
  const q = useQuery(`commission-${month}`, () =>
    apiClient<CalculationsResponse>(`/api/commission/calculations?month=${encodeURIComponent(month)}`),
  );

  const mine = useMemo(() => {
    if (!user) return undefined;
    return (q.data?.calculations ?? []).find((c) => c.ownerId === user.id);
  }, [q.data, user]);

  return (
    <Card
      dragHandle={dragHandle}
      title="本月我的业绩"
      sub={q.data ? (mine ? `${month} · ${STATUS_LABEL[mine.status]}` : "本月暂无业绩记录") : "本月我名下的提成单"}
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
      ) : !mine ? (
        <div>
          <EmptyState title="本月暂无业绩记录" hint="本月成交产生提成单后，这里会显示我的成交额与提成。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/commission")}>
              去提成页
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => navigate("/commission")}
          title="去提成页"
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
              <div style={{ fontSize: 12, color: "var(--muted)" }}>本月成交额</div>
              <div className="num" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                {money(mine.salesAmount)}
              </div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>本月提成</div>
              <div className="num" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                {money(mine.finalCommission)}
              </div>
            </div>
            <div style={{ alignSelf: "flex-start" }}>
              <Badge tone={STATUS_TONE[mine.status]} dot>
                {STATUS_LABEL[mine.status]}
              </Badge>
            </div>
          </div>
          <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
            点卡片去提成页查看明细
          </p>
        </button>
      )}
    </Card>
  );
}

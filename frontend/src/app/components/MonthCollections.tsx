/**
 * 本月回款 / 待收款（仪表盘模块，4B-1 批）。
 * 数据：GET /api/collections/summary?month=本月（只 finance / admin /
 * super_admin 能调，后端会 403 拦住其他角色；模块本身也在 MODULES 里
 * 只对这三个角色可见）。
 * 口径（大哥已拍板）：
 * - 本月已回款 = received_at（银行到账日，不是登记日）落在本月的记录，
 *   按币种求和；多币种分币种各列一行，不硬折。
 * - 待收款 = 未取消订单的（订单总额 − 该订单累计已回款）求和；已完成但
 *   还没结清的订单算在内，已结清的不计入。
 * - 每行挂：金额、到账日期、对应订单（单号 + 客户名）、种类（订金/尾款/
 *   其他）、记账人。点行跳订单页（本应用没有独立的订单详情路由，订单
 *   详情就是 Orders 页的编辑弹窗，与 PendingShipments 的跳法一致）。
 * 最多 5 行 +“查看全部”（去订单页）。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

type PaymentKind = "deposit" | "final" | "other";

interface CollectionPaymentRow {
  id: string;
  orderId: string;
  amount: number;
  currency: string;
  receivedAt: string;
  kind: PaymentKind;
  note: string;
  recordedBy: string;
  recordedByName: string;
  orderNo: string;
  companyOrderNo: string;
  customerName: string;
}

interface CollectionsSummaryResponse {
  month: string;
  collectedByCurrency: Record<string, number>;
  collectedCount: number;
  outstandingByCurrency: Record<string, number>;
  outstandingOrderCount: number;
  totalPaymentCount: number;
  recentPayments: CollectionPaymentRow[];
}

const KIND_LABEL: Record<PaymentKind, string> = {
  deposit: "订金",
  final: "尾款",
  other: "其他",
};

const KIND_TONE: Record<PaymentKind, "amber" | "green" | "muted"> = {
  deposit: "amber",
  final: "green",
  other: "muted",
};

/** 本月 YYYY-MM（Commission.tsx 的 currentMonth 同写法）。 */
function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** 金额按币种写：USD 1,234.56（多币种不硬折成一种货币）。 */
function money(currency: string, value: number): string {
  return `${currency || "USD"} ${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** { USD: 100, CNY: 200 } 写成 “USD 100.00 / CNY 200.00”，空对象写 “—”。 */
function moneyByCurrency(values: Record<string, number>): string {
  const entries = Object.entries(values || {}).filter(([, v]) => Number(v || 0) !== 0);
  if (entries.length === 0) return "—";
  return entries.map(([currency, value]) => money(currency, value)).join(" / ");
}

export function MonthCollections({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const month = useMemo(() => currentMonth(), []);
  const q = useQuery(`collections-${month}`, () =>
    apiClient<CollectionsSummaryResponse>(`/api/collections/summary?month=${encodeURIComponent(month)}`),
  );

  const rows = useMemo(() => {
    const list = q.data?.recentPayments ?? [];
    return [...list]
      .sort((a, b) =>
        String(b.receivedAt).localeCompare(String(a.receivedAt))
        || String(b.id).localeCompare(String(a.id)))
      .slice(0, MAX_ROWS);
  }, [q.data]);

  const totalCount = q.data?.totalPaymentCount ?? 0;

  return (
    <Card
      dragHandle={dragHandle}
      title="本月回款 / 待收款"
      sub={
        q.data
          ? `${month} · 已回款 ${moneyByCurrency(q.data.collectedByCurrency)} · 待收款 ${moneyByCurrency(q.data.outstandingByCurrency)}`
          : "本月银行到账的回款，与未取消订单的待收款（按币种分列）"
      }
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/orders")}>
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
          <EmptyState title="还没有回款记录" hint="财务在订单页点「记回款」录入后，这里会按银行到账日归属显示。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/orders")}>
              去订单页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {q.data && (
            <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--muted)" }}>
              待收款 {moneyByCurrency(q.data.outstandingByCurrency)}
              {q.data.outstandingOrderCount > 0 ? ` · ${q.data.outstandingOrderCount} 单未结清` : " · 全部结清"}
            </p>
          )}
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
              onClick={() => navigate("/orders")}
              title={`${r.companyOrderNo || r.orderNo} · ${r.customerName} · ${money(r.currency, r.amount)} · ${KIND_LABEL[r.kind]} · 到账 ${r.receivedAt} · 记账人 ${r.recordedByName}`}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.companyOrderNo || r.orderNo}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · {r.customerName || "—"}</span>
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · 到账 {(r.receivedAt || "").slice(0, 10)}</span>
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · {r.recordedByName}</span>
              </span>
              <span className="num" style={{ fontWeight: 600 }}>{money(r.currency, r.amount)}</span>
              <Badge tone={KIND_TONE[r.kind]} dot>{KIND_LABEL[r.kind]}</Badge>
            </button>
          ))}
          {totalCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {totalCount - MAX_ROWS} 笔，
              <button
                type="button"
                onClick={() => navigate("/orders")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去订单页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

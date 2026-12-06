/**
 * 订单履约：成交商机转来的订单，按状态筛选、按订单号/客户搜索。
 * 后端：GET /api/orders?status=&q=&pageSize=（backend/src/routes/orders.ts）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

export type OrderStatus =
  | "pending"
  | "confirmed"
  | "in_production"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "completed"
  | "cancelled";

export interface Order {
  id: string;
  orderNo: string;
  companyOrderNo: string;
  customerName: string;
  amount: number;
  currency: string;
  status: OrderStatus;
  createdAt: string;
}

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "进行中" },
  { value: "pending", label: "待确认" },
  { value: "confirmed", label: "已确认" },
  { value: "in_production", label: "生产中" },
  { value: "ready_to_ship", label: "待发货" },
  { value: "shipped", label: "已发货" },
  { value: "delivered", label: "已签收" },
  { value: "completed", label: "已完成" },
  { value: "cancelled", label: "已取消" },
  { value: "overdue", label: "已逾期" },
];

const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: "待确认",
  confirmed: "已确认",
  in_production: "生产中",
  ready_to_ship: "待发货",
  shipped: "已发货",
  delivered: "已签收",
  completed: "已完成",
  cancelled: "已取消",
};

const STATUS_TONE: Record<OrderStatus, "muted" | "green" | "amber" | "brand"> = {
  pending: "amber",
  confirmed: "brand",
  in_production: "brand",
  ready_to_ship: "amber",
  shipped: "brand",
  delivered: "green",
  completed: "green",
  cancelled: "muted",
};

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "—";
}

export function Orders() {
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("all");
  const q = useQuery(`orders-${status}`, () =>
    apiClient<{ orders: Order[]; total: number }>(`/api/orders?status=${encodeURIComponent(status)}&pageSize=100`),
  );
  const rows = useMemo(() => {
    const list = q.data?.orders ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((o) =>
      [o.orderNo, o.companyOrderNo, o.customerName].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>订单</h1>
          <p>{q.data ? `${rows.length} 笔订单` : "加载中"} · 成交商机转来的订单履约进度</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("orders");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索订单号、客户…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 160 }}>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有订单" hint="商机成交后建单，订单会出现在这里。" />
        ) : (
          <Table<Order>
            columns={[
              {
                key: "orderNo",
                label: "订单号",
                render: (r) => <span className="cell-primary">{r.companyOrderNo || r.orderNo}</span>,
              },
              { key: "customerName", label: "客户", render: (r) => r.customerName || "—" },
              { key: "amount", label: "金额", render: (r) => `${r.currency || "USD"} ${Number(r.amount || 0).toLocaleString()}` },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status] || "muted"}>{STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "createdAt", label: "下单时间", render: (r) => formatDate(r.createdAt) },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

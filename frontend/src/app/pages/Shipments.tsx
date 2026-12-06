/**
 * 发货跟踪：发货单列表 + 承运商物流状态同步。
 * 数据来自 GET /api/tools/shipments（后端 routes/tools.ts，
 * 注意：不是 /api/shipments——该路径只有权限中间件，没有列表路由）。
 * 同步走 POST /api/tools/shipments/sync-all。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

type ShipmentStatus = "draft" | "shipped" | "in_transit" | "delivered" | "exception";

interface Shipment {
  id: string;
  shipmentNo: string;
  dealId: string;
  dealTitle: string;
  customerName: string;
  courier: string;
  trackingCode: string;
  status: ShipmentStatus;
  shippedAt: string;
  estimatedArrival: string;
  orderId?: string;
  updatedAt: string;
}

const STATUS_LABEL: Record<ShipmentStatus, string> = {
  draft: "草稿",
  shipped: "已发货",
  in_transit: "运输中",
  delivered: "已签收",
  exception: "异常",
};

const STATUS_TONE: Record<ShipmentStatus, "muted" | "brand" | "amber" | "green" | "rose"> = {
  draft: "muted",
  shipped: "brand",
  in_transit: "amber",
  delivered: "green",
  exception: "rose",
};

export function Shipments() {
  const [keyword, setKeyword] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const q = useQuery("shipments", () => apiClient<{ shipments: Shipment[] }>("/api/tools/shipments"));

  const rows = useMemo(() => {
    const list = q.data?.shipments ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((s) =>
      [s.trackingCode, s.shipmentNo, s.customerName, s.courier, s.dealTitle, s.orderId].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [q.data, keyword]);

  async function syncAll() {
    setSyncing(true);
    setSyncNote("");
    try {
      const result = await apiClient<{ updated: number; total: number }>("/api/tools/shipments/sync-all", {
        method: "POST",
      });
      setSyncNote(`已同步 ${result.updated} / ${result.total} 单`);
      invalidateQueries("shipments");
      await q.refetch();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>发货跟踪</h1>
          <p>
            {q.data ? `${rows.length} 张发货单` : "加载中"}
            {syncNote ? ` · ${syncNote}` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => { invalidateQueries("shipments"); q.refetch(); }}>
            刷新
          </Button>
          <Button onClick={syncAll} disabled={syncing}>
            {syncing ? "同步中…" : "同步全部物流"}
          </Button>
        </div>
      </div>

      <div className="toolbar">
        <Input
          placeholder="搜索运单号、客户、承运商…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="暂无发货单" hint="订单发货后，在这里跟踪承运商物流状态。" />
        ) : (
          <Table<Shipment>
            columns={[
              {
                key: "trackingCode",
                label: "运单号",
                render: (r) => <span className="cell-primary">{r.trackingCode || r.shipmentNo || "未填单号"}</span>,
              },
              { key: "orderId", label: "订单号", render: (r) => r.orderId || r.dealTitle || "—" },
              { key: "customerName", label: "客户" },
              {
                key: "status",
                label: "物流状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>,
              },
              { key: "shippedAt", label: "发货时间", render: (r) => (r.shippedAt || "").slice(0, 10) || "—" },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

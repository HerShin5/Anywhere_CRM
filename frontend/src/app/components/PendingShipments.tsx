/**
 * 待发货订单（仪表盘模块，H2 批）。
 * 数据与订单页共用同一份缓存：useQuery("orders-all")（Orders.tsx 默认
 * status="all" 时的键），不另发请求。
 *
 * 口径（H2，2026-12-08）：待发货 = 里程碑未到发货步，且未取消、未完成。
 * - 里程碑：Orders.tsx 的 ORDER_MILESTONES 7 步固定流程
 *   ["合同签订", "30% 订金到账", "生产开始", "生产完成", "质检通过", "发货", "尾款到账"]，
 *   milestoneIndex 是“已完成几步”（0 未开始，7 全部完成）；“发货”是第 6 步
 *   （ORDER_MILESTONES[5]），完成该步时 milestoneIndex = 6，所以未到发货步
 *   就是 (milestoneIndex ?? 0) < 6。
 * - 状态排除：status === "cancelled"（已取消）或 "completed"（已完成）的不列。
 * 排序：按预计发货日 expectedShipAt 升序（没填的排最后），再按创建时间倒序；
 * 最多 5 条；每行单号 + 客户 + 当前里程碑（n/7 · 当前步）；点行跳订单页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import { ORDER_MILESTONES } from "../pages/Orders";
import type { Order } from "../pages/Orders";

const MAX_ROWS = 5;

/** 发货步完成时的 milestoneIndex：“发货”是第 6 步，已完成 6 步即已发货。 */
const SHIPPED_MILESTONE_INDEX = 6;

function doneSteps(o: Order): number {
  return Math.min(7, Math.max(0, o.milestoneIndex || 0));
}

/** 当前步名字：已完成 done 步，正在做的是第 done+1 步；推满 7 步为全部完成。 */
function currentStepName(done: number): string {
  return done >= ORDER_MILESTONES.length ? "全部完成" : ORDER_MILESTONES[done];
}

export function PendingShipments({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("orders-all", () =>
    apiClient<{ orders: Order[]; total: number }>("/api/orders?status=all&pageSize=100"),
  );

  const rows = useMemo(() => {
    const list = q.data?.orders ?? [];
    return list
      .filter(
        (o) =>
          o.status !== "cancelled" &&
          o.status !== "completed" &&
          (o.milestoneIndex ?? 0) < SHIPPED_MILESTONE_INDEX,
      )
      .sort((a, b) => {
        const ta = a.expectedShipAt ? new Date(a.expectedShipAt).getTime() : Number.POSITIVE_INFINITY;
        const tb = b.expectedShipAt ? new Date(b.expectedShipAt).getTime() : Number.POSITIVE_INFINITY;
        if (ta !== tb) return ta - tb;
        const ca = new Date(a.createdAt).getTime();
        const cb = new Date(b.createdAt).getTime();
        return cb - ca;
      })
      .slice(0, MAX_ROWS);
  }, [q.data]);

  const pendingCount = useMemo(() => {
    const list = q.data?.orders ?? [];
    return list.filter(
      (o) =>
        o.status !== "cancelled" &&
        o.status !== "completed" &&
        (o.milestoneIndex ?? 0) < SHIPPED_MILESTONE_INDEX,
    ).length;
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="待发货订单"
      sub={q.data ? (rows.length > 0 ? `${pendingCount} 个订单待发货` : "没有待发货订单") : "里程碑未到发货步的订单"}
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
        <EmptyState title="没有待发货订单" hint="里程碑未到发货步、且未取消未完成的订单会列在这里。" />
      ) : (
        <div>
          {rows.map((o) => {
            const done = doneSteps(o);
            return (
              <button
                key={o.id}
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
                title={o.orderNo}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {o.orderNo}
                  {o.customerName ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}> · {o.customerName}</span>
                  ) : null}
                </span>
                <span style={{ fontSize: 12, color: "var(--muted)", flex: "0 0 auto" }}>
                  {done}/7 · {currentStepName(done)}
                  {o.expectedShipAt ? ` · ${o.expectedShipAt.slice(0, 10)}` : ""}
                </span>
                <Badge tone="amber">待发货</Badge>
              </button>
            );
          })}
          {pendingCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {pendingCount - MAX_ROWS} 个，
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

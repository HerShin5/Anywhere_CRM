/**
 * 我的进行中商机（仪表盘模块，H2 批）。
 * 数据复用仪表盘已有的商机与客户缓存：useQuery("dashboard-deals-v2") 与
 * useQuery("dashboard-customers-v2")，不另发请求。
 * 口径：ownerId === 当前登录用户 id，且 stage 不在（成交、丢单）为进行中；
 * 按金额倒序取 5 条；每行商机标题 + 客户公司名 + 金额 + 阶段；点行跳商机页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import { formatMoney, formatMoneyByCurrency } from "../currency";

const MAX_ROWS = 5;

export function MyDeals({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const { user } = useAuth();
  const dealsQ = useQuery("dashboard-deals-v2", () => api.deals.list());
  const customersQ = useQuery("dashboard-customers-v2", () => api.customers.list("team"));

  const customerName = useMemo(() => {
    const map = new Map<string, string>();
    (customersQ.data?.customers ?? []).forEach((c) => map.set(c.id, c.company));
    return map;
  }, [customersQ.data]);

  const rows = useMemo(() => {
    if (!user) return [];
    const list = dealsQ.data?.deals ?? [];
    return list
      .filter((d) => d.ownerId === user.id && d.stage !== "成交" && d.stage !== "丢单")
      .sort((a, b) => b.amount - a.amount)
      .slice(0, MAX_ROWS);
  }, [dealsQ.data, user]);

  const activeCount = useMemo(() => {
    if (!user) return 0;
    return (dealsQ.data?.deals ?? []).filter(
      (d) => d.ownerId === user.id && d.stage !== "成交" && d.stage !== "丢单",
    ).length;
  }, [dealsQ.data, user]);
  const pipelineText = formatMoneyByCurrency(rows.map((d) => ({ currency: d.currency || "USD", amount: Number(d.amount || 0) })));

  const loading = dealsQ.loading || customersQ.loading;
  const error = dealsQ.error || customersQ.error;
  const refetch = () => {
    dealsQ.refetch();
    customersQ.refetch();
  };

  return (
    <Card
      dragHandle={dragHandle}
      title="我的进行中商机"
      sub={dealsQ.data ? (rows.length > 0 ? `进行中 ${activeCount} 个 · 前 ${rows.length} 个合计 ${pipelineText}` : "没有进行中的商机") : "我名下未成交未丢单的商机"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/deals")}>
          查看全部
        </Button>
        </>
      }
    >
      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : rows.length === 0 ? (
        <EmptyState title="没有进行中的商机" hint="新建商机并推进后，这里会按金额列出我名下进行中的商机。" />
      ) : (
        <div>
          {rows.map((d) => (
            <button
              key={d.id}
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
              onClick={() => navigate("/deals")}
              title={d.title}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {d.title}
                {customerName.get(d.customerId) ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}> · {customerName.get(d.customerId)}</span>
                ) : null}
              </span>
              <span style={{ fontSize: 12, color: "var(--muted)", flex: "0 0 auto" }}>
                {formatMoney(d.currency || "USD", Number(d.amount || 0))}
              </span>
              <Badge tone="muted">{d.stage}</Badge>
            </button>
          ))}
          {activeCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {activeCount - MAX_ROWS} 个，
              <button
                type="button"
                onClick={() => navigate("/deals")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去商机页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

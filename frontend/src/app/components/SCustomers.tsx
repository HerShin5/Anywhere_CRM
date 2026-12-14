/**
 * S 级客户（仪表盘模块，H3 批）。
 * 数据复用仪表盘已有的客户缓存：useQuery("dashboard-customers-v2")，不另发请求。
 * 口径：Customer.grade === "S"（等级字段就是 grade，前端 api.ts 与后端
 * types.ts 的 CustomerGrade 都是 "S" | "A" | "B" | "C" | "D"，不用猜）；
 * 按最近更新时间（updatedAt，缺失的排最后）倒序取 5 条。
 * 每行客户名 + S 级徽章 + 国家；点行跳客户页；空态“暂无 S 级客户”。
 * Customer 没有“行业”字段，行内只显示国家。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

export function SCustomers({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("dashboard-customers-v2", () => api.customers.list("team"));

  const { rows, total } = useMemo(() => {
    const sList = (q.data?.customers ?? []).filter((c) => c.grade === "S");
    const rows = [...sList]
      .sort((a, b) => {
        const ta = new Date(a.updatedAt || "").getTime();
        const tb = new Date(b.updatedAt || "").getTime();
        return (Number.isNaN(tb) ? -1 : tb) - (Number.isNaN(ta) ? -1 : ta);
      })
      .slice(0, MAX_ROWS);
    return { rows, total: sList.length };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="S 级客户"
      sub={q.data ? (rows.length > 0 ? `共 ${total} 位 S 级客户` : "暂无 S 级客户") : "最高等级的客户，按最近更新倒序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/customers")}>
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
          <EmptyState title="暂无 S 级客户" hint="把客户等级设为 S 后，这里会按最近更新列出 S 级客户。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/customers")}>
              去客户页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {rows.map((c) => (
            <button
              key={c.id}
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
              onClick={() => navigate("/customers")}
              title={c.company}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {c.company}
                {c.country ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}> · {c.country}</span>
                ) : null}
              </span>
              <Badge tone="brand">S 级</Badge>
            </button>
          ))}
          {total > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {total - MAX_ROWS} 位，
              <button
                type="button"
                onClick={() => navigate("/customers")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去客户页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 公池待认领（仪表盘模块，H3 批）。
 * 数据与客户公池页共用同一份缓存：useQuery("pool")，调
 * GET /api/customers?scope=public（CustomerPool.tsx 同写法），不另发请求。
 * 口径：scope=public 返回的本来就是待认领的公池客户（poolStatus=public），
 * 总数取响应里的 publicCount；按进入公池时间（releasedAt，后端释放进
 * 公池时写）倒序取 5 条；releasedAt 缺失的老数据排在最后、时间显示“—”。
 * 每行客户名 + 进入公池时间；点行跳公池页；空态“公池暂无待认领客户”。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import type { Customer } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

/** 时间写成 MM-DD HH:mm（Dashboard.tsx 的 fmtFeedTime 同写法）。 */
function fmtPoolTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function PoolPending({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("pool", () =>
    apiClient<{ customers: Customer[]; publicCount: number }>("/api/customers?scope=public"),
  );

  const { rows, total } = useMemo(() => {
    const list = q.data?.customers ?? [];
    const rows = [...list]
      .sort((a, b) => {
        const ta = new Date(a.releasedAt || "").getTime();
        const tb = new Date(b.releasedAt || "").getTime();
        // 缺 releasedAt 的排最后（NaN 当成最小）。
        return (Number.isNaN(tb) ? -1 : tb) - (Number.isNaN(ta) ? -1 : ta);
      })
      .slice(0, MAX_ROWS);
    return { rows, total: q.data?.publicCount ?? list.length };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="公池待认领"
      sub={q.data ? `公池待认领 ${total} 个` : "同团队无人认领的客户都在公池里"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/pool")}>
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
          <EmptyState title="公池暂无待认领客户" hint="客户释放回公池后会出现在这里。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/pool")}>
              去公池页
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
              onClick={() => navigate("/pool")}
              title={c.company}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {c.company}
                {c.country ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}> · {c.country}</span>
                ) : null}
              </span>
              <span style={{ color: "var(--muted)", fontSize: 12, whiteSpace: "nowrap" }}>
                {fmtPoolTime(c.releasedAt)}
              </span>
            </button>
          ))}
          {total > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {total - MAX_ROWS} 个，
              <button
                type="button"
                onClick={() => navigate("/pool")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去公池页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

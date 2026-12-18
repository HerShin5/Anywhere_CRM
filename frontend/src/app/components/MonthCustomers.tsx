/**
 * 本月新增客户（仪表盘模块，H3 批）。
 * 数据复用仪表盘已有的客户缓存：useQuery("dashboard-customers-v2")，不另发请求。
 * 口径（注意：Customer 没有 createdAt，任务书写的 createdAt 在本月内
 * 无法实现）：按 claimedAt（最近一次从公池认领的时间）在本月内的客户
 * 倒序取 5 条。这是后端自己的约定——backend/src/types.ts 里
 * TeamDailySummary 的注释写明“Customer 没有 createdAt，新增客户数
 * 以当日认领（customerOwnershipEvents action=claimed）为准”。
 * 缺口如实写在这里：直接手动新建、从未进过公池的客户没有 claimedAt，
 * 不会出现在本月新增里；要全量“本月新建客户”，需后端给 Customer
 * 补 createdAt 字段（不在 H3 范围内）。
 * 每行客户名 + 国家 + 新增日期（认领日期）；点行跳客户页；
 * 空态“本月暂无新增客户”。Customer 没有“行业”字段，行内只显示国家。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

/** 当月起止（本地时区，Dashboard.tsx 的 monthRange 同写法）。 */
function monthRange(now: Date): { start: number; end: number } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  return { start, end };
}

function inMonth(iso: string | undefined, range: { start: number; end: number }): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= range.start && t < range.end;
}

/** 日期写成 MM-DD。 */
function fmtDate(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function MonthCustomers({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("dashboard-customers-v2", () => api.customers.list("team"));
  const now = useMemo(() => new Date(), []);

  const { rows, monthCount } = useMemo(() => {
    const range = monthRange(now);
    const inMonthCustomers = (q.data?.customers ?? []).filter((c) => inMonth(c.claimedAt, range));
    const rows = [...inMonthCustomers]
      .sort((a, b) => {
        const ta = new Date(a.claimedAt || "").getTime();
        const tb = new Date(b.claimedAt || "").getTime();
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
    return { rows, monthCount: inMonthCustomers.length };
  }, [q.data, now]);

  return (
    <Card
      dragHandle={dragHandle}
      title="本月新增客户"
      sub={q.data ? (rows.length > 0 ? `本月新增 ${monthCount} 位客户（以认领时间为准）` : "本月暂无新增客户") : "本月新认领的客户，按认领时间倒序"}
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
          <EmptyState title="本月暂无新增客户" hint="本月从公池认领或新建客户后，这里会按认领时间列出本月新增的客户。" />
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
                  <span style={{ color: "var(--muted)", fontSize: 13 }}> · {c.country}</span>
                ) : null}
              </span>
              <span style={{ color: "var(--muted)", fontSize: 13, whiteSpace: "nowrap" }}>
                {fmtDate(c.claimedAt)}
              </span>
            </button>
          ))}
          {monthCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {monthCount - MAX_ROWS} 位，
              <button
                type="button"
                onClick={() => navigate("/customers")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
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

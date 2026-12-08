/**
 * 搜客新线索（仪表盘模块，H2 批）。
 * 数据与搜客清单页共用同一份缓存：useQuery("prospect-list")，调
 * GET /api/tools/website-opportunities（ProspectList.tsx 同写法），
 * 不另发请求。
 * 口径：createdAt 在本月内的搜客条目，按创建时间倒序取 5 条；每行公司名 +
 * 国家 + 状态徽章（状态文案与色调复用 ProspectList.tsx 的 STATUS_LABEL /
 * STATUS_TONE：preview 待核验、contactable 可联系、contacted 已联系、
 * synced 已转线索、excluded 已排除）；点行跳搜客清单页。
 * Opportunity / STATUS_LABEL / STATUS_TONE 只在 ProspectList.tsx 里定义
 * （未导出），这里按同一形状本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

interface Opportunity {
  id: string;
  company: string;
  country: string;
  status: "preview" | "contactable" | "contacted" | "synced" | "excluded";
  createdAt: string;
}

const STATUS_LABEL: Record<string, string> = {
  preview: "待核验",
  contactable: "可联系",
  contacted: "已联系",
  synced: "已转线索",
  excluded: "已排除",
};

const STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose"> = {
  preview: "muted",
  contactable: "green",
  contacted: "amber",
  synced: "green",
  excluded: "rose",
};

const MAX_ROWS = 5;

/** createdAt 在本月内（本地时区，MonthLeads.tsx 的 inCurrentMonth 同口径）。 */
function inCurrentMonth(iso: string | undefined, now: Date): boolean {
  if (!iso) return false;
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= start && t < end;
}

export function FinderLeads({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("prospect-list", () =>
    apiClient<{ opportunities: Opportunity[] }>("/api/tools/website-opportunities"),
  );
  const now = useMemo(() => new Date(), []);

  const { rows, monthCount } = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    const monthItems = list.filter((o) => inCurrentMonth(o.createdAt, now));
    const rows = [...monthItems]
      .sort((a, b) => {
        const ta = new Date(a.createdAt).getTime();
        const tb = new Date(b.createdAt).getTime();
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
    return { rows, monthCount: monthItems.length };
  }, [q.data, now]);

  return (
    <Card
      dragHandle={dragHandle}
      title="搜客新线索"
      sub={q.data ? (rows.length > 0 ? `本月搜客发现 ${monthCount} 条` : "最近没有搜客新线索") : "本月搜客发现的新线索"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/prospect-list")}>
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
        <EmptyState title="最近没有搜客新线索" hint="搜客发现新公司后，这里会按发现时间列出本月的新线索。" />
      ) : (
        <div>
          {rows.map((o) => (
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
              onClick={() => navigate("/prospect-list")}
              title={o.company}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {o.company}
                {o.country ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}> · {o.country}</span>
                ) : null}
              </span>
              <Badge tone={STATUS_TONE[o.status] || "muted"} dot>
                {STATUS_LABEL[o.status] || o.status}
              </Badge>
            </button>
          ))}
          {monthCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {monthCount - MAX_ROWS} 条，
              <button
                type="button"
                onClick={() => navigate("/prospect-list")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去搜客清单页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 备忘录（仪表盘模块，B 批“一起做”）。
 * 数据与备忘录页共用同一份缓存：useQuery("memos")，不另发请求。
 * 列最近 5 条：置顶优先，再按 updatedAt 倒序（Memos.tsx 页内没有现成排序，
 * 按任务要求这样排）；点一行跳备忘录页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import type { Memo } from "../pages/Memos";

const MAX_ROWS = 5;

/** 与 Memos.tsx 的 fmt 同写法：ISO 时间写成本地时间，解析不了的原样显示。 */
function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** 内容摘要：与 Memos.tsx 同写法，超 60 字截断。 */
function snippet(content: string): string {
  const t = (content || "").trim();
  return t.length > 60 ? `${t.slice(0, 60)}…` : t || "—";
}

export function MemosModule({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("memos", () => apiClient<{ memos: Memo[] }>("/api/memos"));

  const rows = useMemo(() => {
    const list = q.data?.memos ?? [];
    return [...list]
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const ta = new Date(a.updatedAt).getTime();
        const tb = new Date(b.updatedAt).getTime();
        if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
        if (Number.isNaN(ta)) return 1;
        if (Number.isNaN(tb)) return -1;
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="备忘录"
      sub={q.data ? (rows.length > 0 ? `最近 ${rows.length} 条备忘` : "还没有备忘") : "最近的备忘，置顶优先"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/memos")}>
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
        <EmptyState title="暂无备忘录" hint="去备忘录页记下第一条备忘。" action={<Button variant="subtle" onClick={() => navigate("/memos")}>去记备忘</Button>} />
      ) : (
        <div>
          {rows.map((m) => (
            <button
              key={m.id}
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
              onClick={() => navigate("/memos")}
              title={m.title}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {m.title}
                {m.pinned ? (
                  <>
                    {" "}
                    <Badge tone="amber">置顶</Badge>
                  </>
                ) : null}
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · {snippet(m.content)}</span>
              </span>
              <span style={{ fontSize: 12, color: "var(--muted)", flex: "0 0 auto" }}>{fmt(m.updatedAt)}</span>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

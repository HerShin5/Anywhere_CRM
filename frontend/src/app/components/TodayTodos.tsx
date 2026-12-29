/**
 * 今日待办（仪表盘模块，B 批）。
 * 数据与待办页共用同一份缓存：useQuery("todos")，不另发请求。
 * 只列未完成、且截止日在今天或已逾期的，按 dueAt 升序；点一行跳待办页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import {
  FOLLOW_UP_TYPE_LABELS,
  PRIORITY_LABELS,
  PRIORITY_TONES,
  compareTodoDueAt,
  formatTodoDueAt,
  isOverdue,
} from "../pages/Todo";
import type { Todo } from "../pages/Todo";

/** 截止日是不是今天（按本地日期算；isOverdue 只算已过期的，今天要另外算）。 */
function isDueToday(t: Todo, now: Date): boolean {
  if (t.done || !t.dueAt) return false;
  const d = new Date(t.dueAt);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

const MAX_ROWS = 5;

export function TodayTodos({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("todos", () => apiClient<{ todos: Todo[] }>("/api/todos"));
  const now = useMemo(() => new Date(), []);

  const rows = useMemo(() => {
    const list = q.data?.todos ?? [];
    return list
      .filter((t) => !t.done && !t.historyAt && t.dueAt && (isOverdue(t, now) || isDueToday(t, now)))
      .sort(compareTodoDueAt);
  }, [q.data, now]);

  const overdueCount = rows.filter((t) => isOverdue(t, now)).length;
  const dueTodayCount = rows.length - overdueCount;
  const shown = rows.slice(0, MAX_ROWS);

  return (
    <Card
      dragHandle={dragHandle}
      title="今日待办"
      sub={q.data ? (rows.length > 0 ? `共 ${rows.length} 项（已逾期 ${overdueCount} · 今日到期 ${dueTodayCount}）· 按截止时间列最靠前 ${shown.length} 项` : "已逾期与今日到期的待办都处理完了") : "已逾期与今日到期的未完成待办"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/todo")}>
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
          <EmptyState title="没有已逾期或今日到期的待办" hint="未来到期的待办不在这里列；新建一条待办，或等提醒规则自动生成跟进任务。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/todo")}>
              新建待办
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {shown.map((t) => {
            const overdue = isOverdue(t, now);
            return (
              <button
                key={t.id}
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
                onClick={() => navigate("/todo")}
                title={t.title}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.title}
                </span>
                <span style={{ fontSize: 13, color: overdue ? "var(--rose)" : "var(--muted)", flex: "0 0 auto" }}>
                  截止 {formatTodoDueAt(t.dueAt)}
                </span>
                {t.followUpType && <Badge tone="muted">{FOLLOW_UP_TYPE_LABELS[t.followUpType]}</Badge>}
                <Badge tone={PRIORITY_TONES[t.priority]} dot>
                  {PRIORITY_LABELS[t.priority]}
                </Badge>
                {overdue ? (
                  <Badge tone="rose" dot>
                    已逾期
                  </Badge>
                ) : (
                  <Badge tone="green" dot>
                    今日到期
                  </Badge>
                )}
              </button>
            );
          })}
          {rows.length > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {rows.length - MAX_ROWS} 项已逾期/今日到期未列出，
              <button
                type="button"
                onClick={() => navigate("/todo")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
              >
                去待办页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 跟进提醒（仪表盘模块，B 批“一起做”）。
 * 数据与跟进提醒页共用同一份缓存：useQuery("reminders")，不另发请求。
 * 只列启用中、且到期日在今天或已逾期的提醒，按到期日升序，最多 5 行；点一行跳跟进提醒页。
 *
 * 注意（数据形状，见 pages/Reminders.tsx 与后端种子数据）：
 * - Reminder 没有 done 字段：提醒是“规则”，不是单条跟进。“未完成”在这里就是
 *   启用中（enabled !== false 且 status !== "disabled"），停用的规则不再列。
 * - Reminder.dueAt 是自由文本（种子里是“今天 09:45”“本周五”这类写法），不是
 *   待办那种可解析日期。所以照 Todo.tsx 的 isOverdue 写法只能用在能解析成
 *   日期的值上：能解析 → 过期只算过期（日期 < 今天 0 点），今天另算同一天；
 *   以“今天”开头的文本 → 算今天到期；其余写法（“本周五”“明天 10:00”……）
 *   无法确定是不是今天/已逾期，不猜，直接不列。逾期徽章只给真正解析出
 *   已过期日期的那几行。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import type { Reminder } from "../pages/Reminders";
import { formatTodoDueAt } from "../pages/Todo";

const MAX_ROWS = 5;

/** 今天 0 点（本地时区），与 Todo.tsx 的 isOverdue 同口径。 */
function startOfToday(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 能解析成日期的 dueAt 才返回时间戳，否则 NaN。 */
function parsedDueAt(dueAt: string): number {
  if (!dueAt) return Number.NaN;
  return new Date(dueAt).getTime();
}

/** dueAt 是不是今天：能解析的按同一天算；“今天 HH:mm”这类文本也算今天。 */
function isDueToday(r: Reminder, now: Date): boolean {
  const t = parsedDueAt(r.dueAt);
  if (!Number.isNaN(t)) {
    const d = new Date(t);
    return (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    );
  }
  return r.dueAt.trim().startsWith("今天");
}

/** 是不是已逾期：只算能解析成日期、且日期已过今天 0 点的（照 Todo.tsx 的 isOverdue）。 */
function isOverdueReminder(r: Reminder, now: Date): boolean {
  const t = parsedDueAt(r.dueAt);
  if (Number.isNaN(t)) return false;
  return t < startOfToday(now).getTime();
}

/** 排序用的时间戳：能解析的用解析值；“今天 HH:mm”用今天 + 该时刻；其余今天 0 点。 */
function sortKey(r: Reminder, now: Date): number {
  const t = parsedDueAt(r.dueAt);
  if (!Number.isNaN(t)) return t;
  const m = r.dueAt.trim().match(/^今天\s*(\d{1,2}):(\d{2})/);
  if (m) {
    const base = startOfToday(now);
    base.setHours(Number(m[1]), Number(m[2]), 0, 0);
    return base.getTime();
  }
  return startOfToday(now).getTime();
}

export function FollowupReminders({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("reminders", () => apiClient<{ reminders: Reminder[] }>("/api/reminders"));
  const now = useMemo(() => new Date(), []);

  const rows = useMemo(() => {
    const list = q.data?.reminders ?? [];
    return list
      .filter(
        (r) =>
          r.enabled !== false &&
          r.status !== "disabled" &&
          r.dueAt &&
          (isOverdueReminder(r, now) || isDueToday(r, now)),
      )
      .sort((a, b) => sortKey(a, now) - sortKey(b, now));
  }, [q.data, now]);

  const overdueCount = rows.filter((r) => isOverdueReminder(r, now)).length;
  const shown = rows.slice(0, MAX_ROWS);

  return (
    <Card
      dragHandle={dragHandle}
      title="跟进提醒"
      sub={q.data ? (rows.length > 0 ? `${rows.length} 条提醒到期${overdueCount > 0 ? ` · ${overdueCount} 条已逾期` : ""}` : "没有到期的跟进提醒") : "今天到期与逾期的跟进提醒"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/reminders")}>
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
        <div className="dash-reminder-empty">
          <EmptyState title="没有到期的跟进" hint="今天到期或已逾期的跟进提醒会列在这里。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/reminders")}>
              去跟进提醒页
            </Button>
          </div>
        </div>
      ) : (
        <div className="dash-reminder-list">
          {shown.map((r) => {
            const overdue = isOverdueReminder(r, now);
            return (
              <button
                key={r.id}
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
                  alignItems: "flex-start",
                }}
                onClick={() => navigate("/reminders")}
                title={r.title}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {r.title}
                </span>
                <span style={{ fontSize: 13, color: overdue ? "var(--rose)" : "var(--muted)", flex: "0 0 auto" }}>
                  {formatTodoDueAt(r.dueAt)}
                </span>
                {overdue && (
                  <Badge tone="rose" dot>
                    逾期
                  </Badge>
                )}
              </button>
            );
          })}
          {rows.length > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {rows.length - MAX_ROWS} 条，
              <button
                type="button"
                onClick={() => navigate("/reminders")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
              >
                去跟进提醒页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

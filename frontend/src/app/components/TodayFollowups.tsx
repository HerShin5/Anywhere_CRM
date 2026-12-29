/**
 * 今日待跟进（仪表盘模块，H2 批）。
 * 数据与跟进提醒页、待办页共用同一份缓存：useQuery("reminders") 与
 * useQuery("todos")，不另发请求。
 *
 * 口径（H2，2026-12-08；与 followups 模块的区别：followups 是提醒规则，
 * 这里是“今天要做的跟进动作”）：
 * - 提醒侧：照 FollowupReminders.tsx 的判断——启用中（enabled !== false 且
 *   status !== "disabled"），dueAt 在今天或已逾期。
 * - 待办侧：照 TodayTodos.tsx 的判断——未完成、dueAt 在今天或已逾期，
 *   且只取跟进类的（Todo.type === "customer"，客户跟进；知识学习/考试/
 *   单据识别/其他不是跟进动作，不列）。
 * - 去重：规则跑起来会按规则生成待办，生成的待办带 reminderRuleId（后端
 *   server-core.ts runReminderRuleNow 写 reminderRuleId: reminder.id）。
 *   同一条动作两边都有时只留待办那行（待办是具体动作、可点去完成，
 *   提醒只是规则），提醒侧那行去掉。去重只在两边都已入选（都到期）的
 *   行之间做：待办还没到期时提醒行照常列，不提前合并。
 * - 两边按各自到期日升序排，合并后统一按到期时间戳升序，最多 5 行。
 *
 * 范围：/api/todos 与 /api/reminders 后端已按登录人可见范围过滤
 * （workspace.ts：todos 走 canSeePersonalData、reminders 走 canSeeOwner），
 * 与 TodayTodos / FollowupReminders 两个现有模块同范围，这里不再另做
 * ownerId 过滤（前端 Todo / Reminder 类型里也没有 ownerId 字段）。
 * 点一行跳对应页（提醒行 → 跟进提醒页，待办行 → 待办页）。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";
import { formatTodoDueAt, isOverdue } from "../pages/Todo";
import type { Todo } from "../pages/Todo";
import type { Reminder } from "../pages/Reminders";

const MAX_ROWS = 5;

/** 今天 0 点（本地时区），与 Todo.tsx 的 isOverdue 同口径。 */
function startOfToday(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 待办的 dueAt 是不是今天（TodayTodos.tsx 的 isDueToday 同写法）。 */
function isTodoDueToday(t: Todo, now: Date): boolean {
  if (t.done || !t.dueAt) return false;
  const d = new Date(t.dueAt);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/** 提醒的 dueAt 能解析成日期时才返回时间戳，否则 NaN（FollowupReminders.tsx 同写法）。 */
function parsedDueAt(dueAt: string): number {
  if (!dueAt) return Number.NaN;
  return new Date(dueAt).getTime();
}

/** 提醒的 dueAt 是不是今天：能解析的按同一天算；“今天 HH:mm”这类文本也算今天。 */
function isReminderDueToday(r: Reminder, now: Date): boolean {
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

/** 提醒是不是已逾期：只算能解析成日期、且日期已过今天 0 点的（照 Todo.tsx 的 isOverdue）。 */
function isOverdueReminder(r: Reminder, now: Date): boolean {
  const t = parsedDueAt(r.dueAt);
  if (Number.isNaN(t)) return false;
  return t < startOfToday(now).getTime();
}

/** 提醒排序用的时间戳：能解析的用解析值；“今天 HH:mm”用今天 + 该时刻；其余今天 0 点。 */
function reminderSortKey(r: Reminder, now: Date): number {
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

interface FollowupRow {
  key: string;
  title: string;
  dueLabel: string;
  dueTs: number;
  overdue: boolean;
  source: "提醒" | "待办";
  target: "/reminders" | "/todo";
}

export function TodayFollowups({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const remindersQ = useQuery("reminders", () => apiClient<{ reminders: Reminder[] }>("/api/reminders"));
  const todosQ = useQuery("todos", () => apiClient<{ todos: Todo[] }>("/api/todos"));
  const now = useMemo(() => new Date(), []);

  const rows = useMemo(() => {
    const reminderRows: FollowupRow[] = (remindersQ.data?.reminders ?? [])
      .filter(
        (r) =>
          r.enabled !== false &&
          r.status !== "disabled" &&
          r.dueAt &&
          (isOverdueReminder(r, now) || isReminderDueToday(r, now)),
      )
      .map((r) => ({
        key: `r-${r.id}`,
        title: r.title,
        dueLabel: formatTodoDueAt(r.dueAt),
        dueTs: reminderSortKey(r, now),
        overdue: isOverdueReminder(r, now),
        source: "提醒" as const,
        target: "/reminders" as const,
      }));
    const dueTodos = (todosQ.data?.todos ?? []).filter(
      (t) =>
        !t.done &&
        !t.historyAt &&
        t.type === "customer" &&
        t.dueAt &&
        (isOverdue(t, now) || isTodoDueToday(t, now)),
    );
    const todoRows: FollowupRow[] = dueTodos.map((t) => ({
        key: `t-${t.id}`,
        title: t.title,
        dueLabel: formatTodoDueAt(t.dueAt),
        dueTs: new Date(t.dueAt).getTime(),
        overdue: isOverdue(t, now),
        source: "待办" as const,
        target: "/todo" as const,
      }));
    // 去重：待办的 reminderRuleId 命中已入选的提醒时，去掉提醒侧那行，留待办。
    // 只看已入选（到期）的待办：待办还没到期时，提醒行照常列，不提前合并。
    const generatedRuleIds = new Set(
      dueTodos.filter((t) => t.reminderRuleId).map((t) => t.reminderRuleId as string),
    );
    const dedupedReminders = reminderRows.filter(
      (r) => !generatedRuleIds.has(r.key.slice(2)),
    );
    return [...dedupedReminders, ...todoRows].sort((a, b) => a.dueTs - b.dueTs);
  }, [remindersQ.data, todosQ.data, now]);

  const overdueCount = rows.filter((r) => r.overdue).length;
  const shown = rows.slice(0, MAX_ROWS);
  const loading = remindersQ.loading || todosQ.loading;
  const error = remindersQ.error || todosQ.error;
  const refetch = () => {
    remindersQ.refetch();
    todosQ.refetch();
  };

  return (
    <Card
      dragHandle={dragHandle}
      title="今日待跟进"
      sub={remindersQ.data && todosQ.data ? (rows.length > 0 ? `${rows.length} 项待跟进${overdueCount > 0 ? ` · ${overdueCount} 项已逾期` : ""}` : "今天的跟进都处理完了") : "今天到期与逾期的跟进动作"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/todo")}>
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
        <div>
          <EmptyState title="今天没有待跟进" hint="今天到期或已逾期的跟进提醒与待办会列在这里。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/todo")}>
              去待办页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {shown.map((r) => (
            <button
              key={r.key}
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
              onClick={() => navigate(r.target)}
              title={r.title}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.title}
              </span>
              <span style={{ fontSize: 13, color: r.overdue ? "var(--rose)" : "var(--muted)", flex: "0 0 auto" }}>
                {r.dueLabel}
              </span>
              <Badge tone="muted">{r.source}</Badge>
              {r.overdue && (
                <Badge tone="rose" dot>
                  逾期
                </Badge>
              )}
            </button>
          ))}
          {rows.length > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {rows.length - MAX_ROWS} 项，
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

/**
 * 审批待办（仪表盘模块，H3 批）。
 * 数据与审批中心页共用同一份缓存：useQuery("approvals")，调
 * GET /api/v1/approval-instances（Approvals.tsx 同写法），不另发请求。
 * 口径：审批实例里 status === "running" 的就是待审批（Approvals.tsx 的
 * STATUS_LABEL 里 running = "待审批"；任务接口 approval-tasks 只返回
 * 待我审批的任务，不代表全部待办，这里要的是全团队待审批事项，
 * 所以用实例列表而不是任务列表），按提交时间（submittedAt）倒序取 5 条。
 * 每行标题 + 申请人 + 提交时间；点行跳审批页；空态“没有待审批事项”。
 * ApprovalInstance 只在 Approvals.tsx 里定义（未导出），这里按同一
 * 形状本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

interface ApprovalInstance {
  id: string;
  title: string;
  status: string;
  applicantName?: string;
  submittedAt?: string;
}

/** 时间写成 MM-DD HH:mm（Dashboard.tsx 的 fmtFeedTime 同写法）。 */
function fmtTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ApprovalTasks({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("approvals", () =>
    apiClient<{ instances: ApprovalInstance[] }>("/api/v1/approval-instances"),
  );
  const dq = useQuery("approvals-documents", () =>
    apiClient<{ documents: Array<{ id: string; number: string; title?: string; submittedByName?: string; submittedAt?: string }>; total?: number }>(
      "/api/trade-documents?status=pending_approval&page=1&pageSize=200"),
  );
  const pendingDocs = dq.data?.documents ?? [];

  const { rows, pendingCount } = useMemo(() => {
    const pending = (q.data?.instances ?? []).filter((i) => i.status === "running");
    const rows = [...pending]
      .sort((a, b) => {
        const ta = new Date(a.submittedAt || "").getTime();
        const tb = new Date(b.submittedAt || "").getTime();
        return (Number.isNaN(tb) ? -1 : tb) - (Number.isNaN(ta) ? -1 : ta);
      })
      .slice(0, MAX_ROWS);
    return { rows, pendingCount: pending.length };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="审批待办"
      sub={q.data ? (pendingCount + pendingDocs.length > 0 ? `待审批 ${pendingCount + pendingDocs.length} 项${pendingDocs.length ? `（含单据三方 ${pendingDocs.length} 张）` : ""}` : "没有待审批事项") : "待审批的事项，按提交时间倒序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/approvals")}>
            查看全部
          </Button>
        </>
      }
    >
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 && pendingDocs.length === 0 ? (
        <div>
          <EmptyState title="没有待审批事项" hint="有人发起审批（报价、折扣、客户转移等）后，会出现在这里。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/approvals")}>
              去审批页
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {pendingDocs.slice(0, MAX_ROWS).map((d) => (
            <button key={d.id} type="button" className="feed-item" style={{ width: "100%", background: "none", borderWidth: "0 0 1px", borderStyle: "solid", borderColor: "var(--line-soft)", textAlign: "left", cursor: "pointer", font: "inherit", color: "inherit", alignItems: "center" }} onClick={() => navigate("/approvals")} title={d.title || d.number}>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                单据三方审批 · {d.number}{d.title ? ` ${d.title}` : ""}
                <span style={{ color: "var(--muted)", fontSize: 13 }}> · {d.submittedByName || "—"}</span>
              </span>
              <span style={{ color: "var(--muted)", fontSize: 13, whiteSpace: "nowrap" }}>{fmtTime(d.submittedAt)}</span>
            </button>
          ))}
          {rows.map((i) => (
            <button
              key={i.id}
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
              onClick={() => navigate("/approvals")}
              title={i.title}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {i.title}
                <span style={{ color: "var(--muted)", fontSize: 13 }}> · {i.applicantName || "—"}</span>
              </span>
              <span style={{ color: "var(--muted)", fontSize: 13, whiteSpace: "nowrap" }}>
                {fmtTime(i.submittedAt)}
              </span>
            </button>
          ))}
          {pendingCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {pendingCount - MAX_ROWS} 项，
              <button
                type="button"
                onClick={() => navigate("/approvals")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
              >
                去审批页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 待审核成员（仪表盘模块，4B-2 批）。
 * 数据与成员管理页共用同一份缓存：useQuery("members")，调
 * GET /api/accounts（Members.tsx 同写法），不另发请求。
 * 口径：status=pending 的成员；申请时间没有单独字段，后端建成员时
 * unshift 到列表最前面（routes/iam.ts），所以接口返回的顺序本身就是
 * 申请时间倒序，这里直接取前 5 条，不再重排。
 * 每行姓名 + 角色；点行跳成员管理页（待审核分类）；空态“暂无待审核成员”。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

const MAX_ROWS = 5;

const ROLE_LABEL: Record<string, string> = {
  super_admin: "超级管理员",
  admin: "公司管理员",
  manager: "销售主管",
  sales: "业务员",
  finance: "财务",
};

export function PendingMembers({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("members", () => api.members.list());

  const { rows, total } = useMemo(() => {
    const list = (q.data?.accounts ?? []).filter((m) => m.status === "pending");
    return { rows: list.slice(0, MAX_ROWS), total: list.length };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="待审核成员"
      sub={q.data ? `待审核 ${total} 名` : "新成员默认待审核，批准后才能登录"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/members")}>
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
          <EmptyState title="暂无待审核成员" hint="新建成员默认进入待审核，批准后才能登录。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/members")}>
              去成员管理
            </Button>
          </div>
        </div>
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
              onClick={() => navigate("/members")}
              title={m.name}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {m.name}
                {m.username ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}> · {m.username}</span>
                ) : null}
              </span>
              <span style={{ color: "var(--muted)", fontSize: 12, whiteSpace: "nowrap" }}>
                {ROLE_LABEL[m.role] || m.role}
              </span>
            </button>
          ))}
          {total > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {total - MAX_ROWS} 名，
              <button
                type="button"
                onClick={() => navigate("/members")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去成员管理查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

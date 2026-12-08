/**
 * 表单线索（仪表盘模块，H2 批）。
 * 数据与表单线索页共用同一份缓存：useQuery("lead-ads-leads")，调
 * GET /api/lead-ads/leads（LeadAds.tsx 同写法），不另发请求。
 * 口径：按创建时间 createdAt 倒序取 5 条；条目字段（LeadAds.tsx 的 FormLead）：
 * 公司 company、联系人 contact、邮箱 email、电话 phone、国家 country、
 * 提交时间 createdAt；每行公司名（没填公司时显示联系人）+ 联系人/国家 +
 * 提交时间；点行跳表单线索页。
 * FormLead 只在 LeadAds.tsx 里定义（未导出），这里按同一形状本地定义最小子集。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

interface FormLead {
  id: string;
  company: string;
  contact?: string;
  email?: string;
  phone?: string;
  country: string;
  createdAt: string;
}

const MAX_ROWS = 5;

/** 提交时间写成 MM-DD HH:mm（Dashboard.tsx 的 fmtFeedTime 同写法）。 */
function fmtTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function FormLeads({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("lead-ads-leads", () =>
    apiClient<{ leads: FormLead[] }>("/api/lead-ads/leads"),
  );

  const { rows, total } = useMemo(() => {
    const list = q.data?.leads ?? [];
    const rows = [...list]
      .sort((a, b) => {
        const ta = new Date(a.createdAt).getTime();
        const tb = new Date(b.createdAt).getTime();
        if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
        if (Number.isNaN(ta)) return 1;
        if (Number.isNaN(tb)) return -1;
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
    return { rows, total: list.length };
  }, [q.data]);

  return (
    <Card
      dragHandle={dragHandle}
      title="表单线索"
      sub={q.data ? (rows.length > 0 ? `共 ${total} 条表单线索` : "暂无表单线索") : "表单提交的线索，按提交时间倒序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/lead-ads")}>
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
        <EmptyState title="暂无表单线索" hint="客户通过表单留资后，这里会按提交时间列出线索。" />
      ) : (
        <div>
          {rows.map((l) => {
            const title = l.company || l.contact || "未留公司名";
            const contact = l.company && l.contact ? l.contact : "";
            return (
              <button
                key={l.id}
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
                onClick={() => navigate("/lead-ads")}
                title={title}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {title}
                  {contact || l.country ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>
                      {" · "}
                      {[contact, l.country].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </span>
                <span style={{ fontSize: 12, color: "var(--muted)", flex: "0 0 auto" }}>{fmtTime(l.createdAt)}</span>
              </button>
            );
          })}
          {total > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
              还有 {total - MAX_ROWS} 条，
              <button
                type="button"
                onClick={() => navigate("/lead-ads")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 12, color: "var(--brand)", cursor: "pointer" }}
              >
                去表单线索页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * 商机：看板视图（学 Twenty 的 Kanban）。
 * 七个阶段：询盘 → 已联系 → 已报价 → 样品 → 谈判 → 成交 / 丢单。
 * 第一版用下拉改阶段（拖拽后续再加）。
 */
import { DEAL_STAGES, api } from "../api";
import type { Deal } from "../api";
import { useQuery } from "../store";
import { Card, EmptyState, ErrorState, Spinner } from "../components/ui";

export function Deals() {
  const q = useQuery("deals", () => api.deals.list());
  const deals = q.data?.deals ?? [];
  const byStage = (stage: string) => deals.filter((d) => d.stage === stage);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>商机</h1>
          <p>{q.data ? `${deals.length} 个商机` : "加载中"} · 按阶段看板，金额为在途合计</p>
        </div>
      </div>

      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : deals.length === 0 ? (
        <Card>
          <EmptyState title="没有商机" hint="客户推进到报价阶段后，会自动出现在这里。" />
        </Card>
      ) : (
        <div className="kanban">
          {DEAL_STAGES.map((stage) => {
            const list = byStage(stage);
            const total = list.reduce((s, d) => s + d.amount, 0);
            return (
              <div key={stage} className="kanban-col">
                <div className="kanban-col-head">
                  <span className="kanban-col-title">{stage}</span>
                  <span className="kanban-col-count">
                    {list.length} · ¥{total.toLocaleString()}
                  </span>
                </div>
                {list.map((d: Deal) => (
                  <div key={d.id} className="kanban-card">
                    <div className="kanban-card-title">{d.title}</div>
                    <div className="kanban-card-meta">
                      {d.product || "—"} · {d.quantity} × ¥{d.unitPrice.toLocaleString()}
                    </div>
                    <div className="kanban-card-meta num">¥{d.amount.toLocaleString()} {d.currency || ""}</div>
                    {d.nextAction && <div className="kanban-card-meta">下一步：{d.nextAction}</div>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

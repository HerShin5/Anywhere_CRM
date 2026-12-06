/**
 * 客户公池：同团队无人认领的客户都在这里，点「领取」归到自己名下。
 * 后端：GET /api/customers?scope=public，POST /api/customers/:id/claim。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

export function CustomerPool() {
  const [keyword, setKeyword] = useState("");
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimError, setClaimError] = useState("");
  const q = useQuery("pool", () => apiClient<{ customers: Customer[]; publicCount: number }>("/api/customers?scope=public"));
  const rows = useMemo(() => {
    const list = q.data?.customers ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) =>
      [c.company, c.contact, c.country, c.source].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function claim(id: string) {
    setClaimingId(id);
    setClaimError("");
    try {
      await apiClient(`/api/customers/${encodeURIComponent(id)}/claim`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      invalidateQueries("pool");
      await q.refetch();
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : "领取失败");
    } finally {
      setClaimingId(null);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>客户公池</h1>
          <p>{q.data ? `${rows.length} 位待领取客户` : "加载中"} · 同团队可领取，领取后归到自己名下</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("pool");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索公司、联系人、国家…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        {claimError && <span style={{ color: "var(--danger, #be123c)", fontSize: 13 }}>{claimError}</span>}
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="公池是空的" hint="客户释放回公池后会出现在这里。" />
        ) : (
          <Table<Customer>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家/地区" },
              { key: "contact", label: "联系人" },
              { key: "source", label: "来源", render: (r) => <Badge tone="muted">{r.source}</Badge> },
              {
                key: "claim",
                label: "操作",
                render: (r) => (
                  <Button variant="subtle" disabled={claimingId === r.id} onClick={() => claim(r.id)}>
                    {claimingId === r.id ? "领取中…" : "领取"}
                  </Button>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

/**
 * 线索：表格视图 + 分配。去重后的线索都在这里。
 */
import { useMemo, useState } from "react";
import { api } from "../api";
import type { Lead } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

export function Leads() {
  const [keyword, setKeyword] = useState("");
  const q = useQuery("leads", () => api.leads.list());
  const rows = useMemo(() => {
    const list = q.data?.leads ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((l) =>
      [l.company, l.contact, l.country, l.email, l.source].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>线索</h1>
          <p>{q.data ? `${rows.length} 条线索` : "加载中"} · 自动搜客与 Google Maps 同步的线索先到这里</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("leads");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索公司、联系人、邮箱…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有线索" hint="自动搜客跑起来后，线索会自动出现在这里。" />
        ) : (
          <Table<Lead>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家" },
              { key: "contact", label: "联系人" },
              { key: "email", label: "邮箱" },
              { key: "source", label: "来源", render: (r) => <Badge tone="muted">{r.source}</Badge> },
              { key: "status", label: "状态", render: (r) => <span>{r.status || "待跟进"}</span> },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

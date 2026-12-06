/**
 * 供应商：团队共用的供应商库（按 teamId 取全量）。
 * 后端：GET /api/suppliers（注册在 backend/src/routes/customers.ts）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

export interface Supplier {
  id: string;
  company: string;
  country: string;
  category: string;
  status: "active" | "evaluating" | "paused";
  createdAt: string;
}

const STATUS_LABEL: Record<Supplier["status"], string> = {
  active: "合作中",
  evaluating: "考察中",
  paused: "已停用",
};

const STATUS_TONE: Record<Supplier["status"], "green" | "amber" | "muted"> = {
  active: "green",
  evaluating: "amber",
  paused: "muted",
};

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "—";
}

export function Suppliers() {
  const [keyword, setKeyword] = useState("");
  const q = useQuery("suppliers", () => apiClient<{ suppliers: Supplier[] }>("/api/suppliers"));
  const rows = useMemo(() => {
    const list = q.data?.suppliers ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((s) =>
      [s.company, s.country, s.category].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>供应商</h1>
          <p>{q.data ? `${rows.length} 家供应商` : "加载中"} · 团队共用的供应商库</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("suppliers");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索名称、国家、主营产品…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有供应商" hint="供应商由旧版前端录入，或在供应商库不可用时这里是空的。" />
        ) : (
          <Table<Supplier>
            columns={[
              { key: "company", label: "名称", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家/地区", render: (r) => r.country || "—" },
              { key: "category", label: "主营产品", render: (r) => r.category || "—" },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status] || "muted"}>{STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "createdAt", label: "合作时间", render: (r) => formatDate(r.createdAt) },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

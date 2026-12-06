/**
 * 单据平台：PI / CI / 报价单等外贸单据列表。
 * 数据来自 GET /api/trade-documents（后端 trade-documents.ts）。
 * 注意：该接口不传 orderId 时只返回最近 9 条单据。
 * 单据金额由明细行 quantity × unitPrice 汇总（后端不直接返回总金额）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

type DocumentType = "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING";
type DocumentStatus = "draft" | "ready" | "pending_approval" | "approved" | "rejected" | "exported";

interface TradeDocumentItem {
  quantity: number;
  unitPrice: number;
}

interface TradeDocument {
  id: string;
  number: string;
  type: DocumentType;
  buyer: string;
  currency: string;
  status: DocumentStatus;
  issueDate: string;
  updatedAt: string;
  items: TradeDocumentItem[];
}

const TYPE_LABEL: Record<DocumentType, string> = {
  PI: "PI 形式发票",
  CI: "CI 商业发票",
  PO: "PO 采购订单",
  CUSTOMS: "报关单",
  PL: "装箱单",
  CONTRACT: "合同",
  QUOTATION: "报价单",
  COO: "原产地证",
  SHIPPING: "运输单据",
};

const STATUS_LABEL: Record<DocumentStatus, string> = {
  draft: "草稿",
  ready: "待提交",
  pending_approval: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  exported: "已导出",
};

const STATUS_TONE: Record<DocumentStatus, "muted" | "amber" | "brand" | "green" | "rose"> = {
  draft: "muted",
  ready: "amber",
  pending_approval: "amber",
  approved: "green",
  rejected: "rose",
  exported: "brand",
};

function totalAmount(doc: TradeDocument): number {
  return (doc.items ?? []).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
}

export function Documents() {
  const [keyword, setKeyword] = useState("");
  const q = useQuery("trade-documents", () => apiClient<{ documents: TradeDocument[] }>("/api/trade-documents"));

  const rows = useMemo(() => {
    const list = q.data?.documents ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((d) =>
      [d.number, d.buyer, TYPE_LABEL[d.type], d.type].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>单据平台</h1>
          <p>{q.data ? `${rows.length} 张单据 · PI / CI / 报价单等外贸单据` : "加载中"}</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("trade-documents");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索单据号、客户…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="暂无单据" hint="从商机或订单一键生成 PI / CI 后，单据会出现在这里。" />
        ) : (
          <Table<TradeDocument>
            columns={[
              { key: "number", label: "单据号", render: (r) => <span className="cell-primary">{r.number}</span> },
              { key: "type", label: "类型", render: (r) => <Badge tone="muted">{TYPE_LABEL[r.type]}</Badge> },
              { key: "buyer", label: "客户" },
              {
                key: "amount",
                label: "金额",
                render: (r) => (
                  <span className="num">
                    {r.currency} {totalAmount(r).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                ),
              },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>,
              },
              { key: "issueDate", label: "创建时间", render: (r) => (r.issueDate || r.updatedAt || "").slice(0, 10) },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

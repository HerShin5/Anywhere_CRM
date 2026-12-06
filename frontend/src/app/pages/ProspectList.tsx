/**
 * 搜客清单：搜索后沉淀下来的候选客户池。
 * 旧版：frontend/src/modules/prospecting.ts（候选来自 state.websiteOpportunities）
 * 后端：GET /api/tools/website-opportunities（候选列表）、
 *       POST /api/prospects/:id/convert-to-lead（认领为线索，需 Idempotency-Key）、
 *       PATCH /api/prospect-list/batch（批量排除 / 恢复）。
 * 注意：后端没有 GET /api/prospect-list 列表接口，清单统一走
 * /api/tools/website-opportunities；单条详情、背调等操作仍在旧版。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface Opportunity {
  id: string;
  company: string;
  business?: string;
  country: string;
  website: string;
  contact?: string;
  contactInfo?: string;
  description?: string;
  status: "preview" | "contactable" | "contacted" | "synced" | "excluded";
  sourceLabel?: string;
  confidence?: number;
  createdAt: string;
}

const STATUS_LABEL: Record<string, string> = {
  preview: "待核验",
  contactable: "可联系",
  contacted: "已联系",
  synced: "已转线索",
  excluded: "已排除",
};

const STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose" | "brand"> = {
  preview: "muted",
  contactable: "brand",
  contacted: "amber",
  synced: "green",
  excluded: "rose",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function ProspectList() {
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");

  const q = useQuery("prospect-list", () =>
    apiClient<{ opportunities: Opportunity[] }>("/api/tools/website-opportunities"),
  );

  const rows = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((o) => {
      if (statusFilter !== "all" && o.status !== statusFilter) return false;
      if (!kw) return true;
      return [o.company, o.country, o.website, o.contact, o.contactInfo, o.sourceLabel]
        .some((v) => (v || "").toLowerCase().includes(kw));
    });
  }, [q.data, keyword, statusFilter]);

  const counts = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    const c: Record<string, number> = { all: list.length };
    for (const o of list) c[o.status] = (c[o.status] || 0) + 1;
    return c;
  }, [q.data]);

  async function refresh() {
    invalidateQueries("prospect-list");
    await q.refetch();
  }

  async function convertToLead(id: string) {
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      await apiClient(`/api/prospects/${encodeURIComponent(id)}/convert-to-lead`, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({}),
      });
      setNotice("已认领为线索，可在「线索」页查看。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "认领失败");
    } finally {
      setBusyId("");
    }
  }

  async function batchAction(id: string, action: "exclude" | "restore") {
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      await apiClient("/api/prospect-list/batch", {
        method: "PATCH",
        body: JSON.stringify({
          ids: [id],
          action,
          reason: "",
          requestId: crypto.randomUUID(),
          effectiveAt: new Date().toISOString(),
        }),
      });
      setNotice(action === "exclude" ? "已排除该候选。" : "已恢复为待核验。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>搜客清单</h1>
          <p>
            {q.data ? `${rows.length} / ${counts.all || 0} 条候选` : "加载中"} · 搜索沉淀下来的候选客户，认领后进入线索
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
        </div>
      </div>

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <div className="toolbar" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Input
          placeholder="搜索公司、国家、网址、联系方式…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 160 }}>
          <option value="all">全部状态（{counts.all || 0}）</option>
          <option value="preview">待核验（{counts.preview || 0}）</option>
          <option value="contactable">可联系（{counts.contactable || 0}）</option>
          <option value="contacted">已联系（{counts.contacted || 0}）</option>
          <option value="synced">已转线索（{counts.synced || 0}）</option>
          <option value="excluded">已排除（{counts.excluded || 0}）</option>
        </Select>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有候选" hint="先去「搜客」页搜索，或等自动搜客跑出候选。" />
        ) : (
          <Table<Opportunity>
            columns={[
              {
                key: "company",
                label: "公司",
                render: (o) => (
                  <span className="cell-primary">
                    {o.company}
                    {o.website ? (
                      <span style={{ display: "block", fontWeight: 400, color: "var(--hatch-widget-muted)" }}>
                        {o.website}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              { key: "country", label: "国家", render: (o) => o.country || "—" },
              {
                key: "contact",
                label: "联系方式",
                render: (o) => o.contactInfo || o.contact || "—",
              },
              {
                key: "sourceLabel",
                label: "来源",
                render: (o) => <Badge tone="muted">{o.sourceLabel || o.business || "公开来源"}</Badge>,
              },
              {
                key: "status",
                label: "状态",
                render: (o) => <Badge tone={STATUS_TONE[o.status] || "muted"}>{STATUS_LABEL[o.status] || o.status}</Badge>,
              },
              { key: "createdAt", label: "发现时间", render: (o) => fmt(o.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (o) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    {o.status === "excluded" ? (
                      <Button variant="subtle" disabled={busyId === o.id} onClick={() => batchAction(o.id, "restore")}>
                        恢复
                      </Button>
                    ) : (
                      <>
                        <Button
                          disabled={busyId === o.id || o.status === "synced"}
                          onClick={() => convertToLead(o.id)}
                        >
                          {o.status === "synced" ? "已转线索" : "认领为线索"}
                        </Button>
                        <Button variant="subtle" disabled={busyId === o.id || o.status === "synced"} onClick={() => batchAction(o.id, "exclude")}>
                          排除
                        </Button>
                      </>
                    )}
                  </span>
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

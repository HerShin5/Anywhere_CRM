/**
 * 竞争公司：竞品档案列表 + 新建 + 威胁等级调整。
 * 后端：GET/POST /api/competitors，PATCH /api/competitors/:id/threat
 * （backend/src/routes/workspace.ts）。后端没有竞品全量编辑/删除接口，
 * 档案详情只能新建时填全，威胁等级可随时调整。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";

interface Competitor {
  id: string;
  company: string;
  country: string;
  segment: string;
  threatLevel: "high" | "medium" | "low";
  website: string;
  strengths: string;
  weaknesses: string;
  competingProducts: string;
  ourStrategy: string;
  updatedAt: string;
}

const THREAT_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };

function threatBadge(level: string) {
  if (level === "high") return <Badge tone="rose">高威胁</Badge>;
  if (level === "low") return <Badge tone="green">低威胁</Badge>;
  return <Badge tone="amber">中威胁</Badge>;
}

const emptyForm = { company: "", country: "", segment: "", threatLevel: "medium", website: "", strengths: "", weaknesses: "", competingProducts: "", ourStrategy: "" };

export function Competitors() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const q = useQuery("competitors", () => apiClient<{ competitors: Competitor[] }>("/api/competitors"));
  const rows = useMemo(() => {
    const list = q.data?.competitors ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) => [c.company, c.country, c.segment, c.competingProducts].some((v) => (v || "").toLowerCase().includes(kw)));
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("competitors");
    await q.refetch();
  }

  function closeModal() {
    setShowCreate(false);
    setFormError("");
  }

  function openCreate() {
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  async function create() {
    if (!form.company.trim()) {
      setFormError("请填写公司名称");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await apiClient("/api/competitors", {
        method: "POST",
        body: JSON.stringify({ ...form, company: form.company.trim() }),
      });
      setForm(emptyForm);
      closeModal();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    } finally {
      setSaving(false);
    }
  }

  async function setThreat(id: string, threatLevel: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/competitors/${encodeURIComponent(id)}/threat`, {
        method: "PATCH",
        body: JSON.stringify({ threatLevel }),
      });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "调整威胁等级失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>竞争公司</h1>
          <p>{q.data ? `${rows.length} 家竞争公司` : "加载中"} · 只记录有依据的竞品信息</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>刷新</Button>
          <Button onClick={openCreate}>新建竞争公司</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索公司、国家、细分市场…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有竞争公司" hint="点右上角“新建竞争公司”，记录第一家竞品。" />
        ) : (
          <Table<Competitor>
            columns={[
              { key: "company", label: "公司", render: (c) => <span className="cell-primary">{c.company}</span> },
              { key: "country", label: "国家", render: (c) => c.country || "—" },
              { key: "segment", label: "细分市场", render: (c) => c.segment || "—" },
              { key: "threatLevel", label: "威胁等级", render: (c) => threatBadge(c.threatLevel) },
              { key: "competingProducts", label: "竞争产品", render: (c) => c.competingProducts || "—" },
              { key: "ourStrategy", label: "我方策略", render: (c) => (c.ourStrategy || "").slice(0, 40) || "—" },
              {
                key: "action",
                label: "调整威胁",
                render: (c) => (
                  <Select
                    value={c.threatLevel}
                    disabled={busyId === c.id}
                    onChange={(e) => setThreat(c.id, e.target.value)}
                    style={{ width: 100 }}
                    aria-label={`调整 ${c.company} 威胁等级`}
                  >
                    {(["high", "medium", "low"] as const).map((v) => (
                      <option key={v} value={v}>{THREAT_LABEL[v]}</option>
                    ))}
                  </Select>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}
      <p style={{ color: "var(--hatch-widget-muted)", fontSize: 12 }}>
        档案建好后暂不支持修改与删除（后端未提供编辑 / 删除接口），威胁等级可随时调整。
      </p>

      {showCreate && (
        <Modal title="新建竞争公司" onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                公司名称 *
                <Input placeholder="公司名…" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} style={{ width: 240 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                国家
                <Input placeholder="国家…" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} style={{ width: 140 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                细分市场
                <Input placeholder="如：越野改装件" value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                威胁等级
                <Select value={form.threatLevel} onChange={(e) => setForm({ ...form, threatLevel: e.target.value })} style={{ width: 120 }}>
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              官网
              <Input placeholder="https://…" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              竞争产品
              <Input placeholder="对方主推产品…" value={form.competingProducts} onChange={(e) => setForm({ ...form, competingProducts: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优势
              <textarea className="input" rows={2} value={form.strengths} onChange={(e) => setForm({ ...form, strengths: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              弱点
              <textarea className="input" rows={2} value={form.weaknesses} onChange={(e) => setForm({ ...form, weaknesses: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              我方策略
              <textarea className="input" rows={2} value={form.ourStrategy} onChange={(e) => setForm({ ...form, ourStrategy: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "#be123c", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={create} disabled={saving || !form.company.trim()}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

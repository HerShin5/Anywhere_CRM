/**
 * 同行管理：同行（友商/渠道商）列表 + 新建/编辑 + 删除。
 * 后端：GET/POST/PATCH/DELETE /api/peers（backend/src/routes/workspace.ts）。
 * 注意：同公司+同国家重复会被后端 409 拒绝；只有归属人可以修改/删除。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

type PeerRelation = "互补" | "竞争" | "互相推荐";
const RELATIONS: PeerRelation[] = ["互补", "竞争", "互相推荐"];

interface Peer {
  id: string;
  company: string;
  country: string;
  industry: string;
  relations: PeerRelation[];
  contact: string;
  phone: string;
  email: string;
  wechat: string;
  website: string;
  remark: string;
  source: string;
  createdAt: string;
}

const emptyForm = { company: "", country: "", industry: "", relations: [] as PeerRelation[], contact: "", phone: "", email: "", wechat: "", website: "", remark: "" };

export function Peers() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const q = useQuery("peers", () => apiClient<{ peers: Peer[] }>("/api/peers"));
  const rows = useMemo(() => {
    const list = q.data?.peers ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((p) => [p.company, p.country, p.industry, p.contact, p.email].some((v) => (v || "").toLowerCase().includes(kw)));
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("peers");
    await q.refetch();
  }

  function startEdit(p: Peer) {
    setEditingId(p.id);
    setForm({ company: p.company, country: p.country || "", industry: p.industry || "", relations: p.relations || [], contact: p.contact || "", phone: p.phone || "", email: p.email || "", wechat: p.wechat || "", website: p.website || "", remark: p.remark || "" });
    setFormError("");
    setShowForm(true);
  }

  function startCreate() {
    setEditingId("");
    setForm(emptyForm);
    setFormError("");
    setShowForm(true);
  }

  function toggleRelation(r: PeerRelation) {
    setForm((f) => ({ ...f, relations: f.relations.includes(r) ? f.relations.filter((x) => x !== r) : [...f.relations, r] }));
  }

  async function save() {
    if (!form.company.trim()) {
      setFormError("请填写公司名称");
      return;
    }
    setFormError("");
    try {
      if (editingId) {
        await apiClient(`/api/peers/${encodeURIComponent(editingId)}`, { method: "PATCH", body: JSON.stringify(form) });
      } else {
        await apiClient("/api/peers", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false);
      setEditingId("");
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function remove(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/peers/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>同行管理</h1>
          <p>{q.data ? `${rows.length} 家同行` : "加载中"} · 友商与渠道商资料，同公司+同国家不可重复</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>刷新</Button>
          <Button onClick={() => (showForm && !editingId ? setShowForm(false) : startCreate())}>{showForm && !editingId ? "收起" : "新建同行"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title={editingId ? "编辑同行" : "新建同行"}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>
                公司名称
                <Input placeholder="公司名…" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} style={{ width: 240, marginTop: 4 }} />
              </label>
              <label>
                国家
                <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} style={{ width: 140, marginTop: 4 }} />
              </label>
              <label>
                联系人
                <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} style={{ width: 160, marginTop: 4 }} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>
                电话
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} style={{ width: 180, marginTop: 4 }} />
              </label>
              <label>
                邮箱
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ width: 220, marginTop: 4 }} />
              </label>
              <label>
                微信
                <Input value={form.wechat} onChange={(e) => setForm({ ...form, wechat: e.target.value })} style={{ width: 160, marginTop: 4 }} />
              </label>
              <label>
                官网
                <Input placeholder="https://…" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} style={{ width: 220, marginTop: 4 }} />
              </label>
            </div>
            <label>
              行业介绍
              <Input placeholder="主营业务、产品线、规模…" value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <div>
              与我方关系
              <div style={{ display: "flex", gap: 16, marginTop: 6 }}>
                {RELATIONS.map((r) => (
                  <label key={r} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <input type="checkbox" checked={form.relations.includes(r)} onChange={() => toggleRelation(r)} />
                    {r}
                  </label>
                ))}
              </div>
            </div>
            <label>
              备注
              <textarea className="input" rows={2} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} style={{ width: "100%", marginTop: 4 }} />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={save} disabled={!form.company.trim()}>保存同行</Button>
              <Button variant="subtle" onClick={() => { setShowForm(false); setEditingId(""); }}>取消</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索公司、国家、联系人…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有同行" hint="点右上角“新建同行”，记录第一家友商或渠道商。" />
        ) : (
          <Table<Peer>
            columns={[
              { key: "company", label: "公司", render: (p) => <span className="cell-primary">{p.company}</span> },
              { key: "country", label: "国家", render: (p) => p.country || "—" },
              { key: "relations", label: "关系", render: (p) => (p.relations || []).map((r) => <Badge key={r} tone="muted">{r}</Badge>).length ? <span style={{ display: "flex", gap: 4 }}>{(p.relations || []).map((r) => <Badge key={r} tone="muted">{r}</Badge>)}</span> : "—" },
              { key: "contact", label: "联系人", render: (p) => p.contact || "—" },
              { key: "phone", label: "电话", render: (p) => p.phone || "—" },
              { key: "email", label: "邮箱", render: (p) => p.email || "—" },
              { key: "industry", label: "行业介绍", render: (p) => (p.industry || "").slice(0, 30) || "—" },
              {
                key: "action",
                label: "操作",
                render: (p) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => startEdit(p)}>编辑</Button>
                    <Button variant="danger" disabled={busyId === p.id} onClick={() => remove(p.id)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && !showForm && <ErrorState error={new Error(formError)} />}
    </div>
  );
}

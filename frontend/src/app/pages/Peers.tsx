/**
 * 同行管理：同行（友商/渠道商）列表 + 新建/编辑 + 删除。
 * 后端：GET/POST/PATCH/DELETE /api/peers（backend/src/routes/workspace.ts）。
 * 注意：同公司+同国家重复会被后端 409 拒绝；只有归属人可以修改/删除。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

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
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Peer | null>(null);
  const [form, setForm] = useState(emptyForm);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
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

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(p: Peer) {
    setEditing(p);
    setForm({ company: p.company, country: p.country || "", industry: p.industry || "", relations: p.relations || [], contact: p.contact || "", phone: p.phone || "", email: p.email || "", wechat: p.wechat || "", website: p.website || "", remark: p.remark || "" });
    setFormError("");
    setShowCreate(false);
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
    setSaving(true);
    try {
      if (editing) {
        await apiClient(`/api/peers/${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify(form) });
      } else {
        await apiClient("/api/peers", { method: "POST", body: JSON.stringify(form) });
      }
      closeModal();
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function remove(p: Peer) {
    if (!await confirmDialog(`确定删除同行「${p.company}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(p.id);
    try {
      await apiClient(`/api/peers/${encodeURIComponent(p.id)}`, { method: "DELETE" });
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
          <p>{q.data ? keyword.trim() ? `筛选后 ${rows.length} 家 · 共 ${(q.data.peers ?? []).length} 家同行` : `${rows.length} 家同行` : "加载中"} · 友商与渠道商资料，同公司+同国家不可重复</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建同行</Button>
        </div>
      </div>

      <PageRelationNotice links={[{ label: "竞争公司", path: "/competitors" }]}>
        本页记友商/渠道商同行；抢单的竞争对手档案和威胁等级去「竞争公司」。两页数据不互通，别重复录。
      </PageRelationNotice>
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
              { key: "relations", label: "关系", render: (p) => (p.relations || []).map((r) => <span key={r} className="chip">{r}</span>).length ? <span style={{ display: "flex", gap: 4 }}>{(p.relations || []).map((r) => <span key={r} className="chip">{r}</span>)}</span> : "—" },
              { key: "contact", label: "联系人", render: (p) => p.contact || "—" },
              { key: "phone", label: "电话", render: (p) => p.phone || "—" },
              { key: "email", label: "邮箱", render: (p) => p.email || "—" },
              { key: "industry", label: "行业介绍", render: (p) => (p.industry || "").slice(0, 30) || "—" },
              {
                key: "action",
                label: "操作",
                render: (p) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => openEdit(p)}>编辑</Button>
                    <Button variant="danger" disabled={busyId === p.id} onClick={() => remove(p)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建同行" : `编辑同行：${editing?.company}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                公司名称 *
                <Input placeholder="公司名…" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} style={{ width: 240 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                国家
                <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} style={{ width: 140 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                联系人
                <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} style={{ width: 160 }} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                电话
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                邮箱
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ width: 220 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                微信
                <Input value={form.wechat} onChange={(e) => setForm({ ...form, wechat: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                官网
                <Input placeholder="https://…" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} style={{ width: 220 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              行业介绍
              <Input placeholder="主营业务、产品线、规模…" value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} />
            </label>
            <div style={{ fontSize: 13 }}>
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
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注
              <textarea className="input" rows={2} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !form.company.trim() || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

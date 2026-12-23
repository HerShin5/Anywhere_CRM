/**
 * 搜客清单：搜索后沉淀下来的候选客户池。
 * 旧版：frontend/src/modules/prospecting.ts（候选来自 state.websiteOpportunities）
 * 后端：GET /api/tools/website-opportunities（候选列表）、
 *       POST /api/prospects/:id/convert-to-lead（认领为线索，需 Idempotency-Key）、
 *       PATCH /api/prospect-list/batch（批量排除 / 恢复）、
 *       PATCH /api/prospect-list/:id/details（编辑候选资料，仅归属人可改，
 *       已转线索的候选请在线索中心维护）。
 * 注意：后端没有 GET /api/prospect-list 列表接口，清单统一走
 * /api/tools/website-opportunities；也没有手动新建候选与删除候选的接口
 * （候选来自搜索沉淀，排除即下架）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery, safeRandomUUID} from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { SampleBadge, maskContactInfo } from "../components/SampleTag";
import { OutreachBatches, ProspectDeepPanel } from "./deep/ProspectDeep";
import { AccordionGroup, AccordionSection } from "../components/Accordion";
import { assessProspectQuality } from "./prospect-quality";
import { confirmDialog } from "../components/Confirm";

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
  ownerId?: string;
  ownerName?: string;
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

const STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose"> = {
  preview: "muted",
  contactable: "green",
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
  const [qualityFilter, setQualityFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const assigneesQ = useQuery("prospect-assignees", () => apiClient<{ assignees: { id: string; name: string; role: string }[] }>("/api/prospect-list/assignees"));
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [editing, setEditing] = useState<Opportunity | null>(null);
  const [editForm, setEditForm] = useState({ company: "", business: "", country: "", website: "", contact: "", contactInfo: "", description: "", ownerId: "" });
  const formDirty = useEditDirty(editing?.id ?? null, editForm);
  const [saving, setSaving] = useState(false);
  const [deep, setDeep] = useState<Opportunity | null>(null);

  const q = useQuery("prospect-list", () =>
    apiClient<{ opportunities: Opportunity[] }>("/api/tools/website-opportunities"),
  );

  const rows = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((o) => {
      if (statusFilter !== "all" && o.status !== statusFilter) return false;
      if (ownerFilter !== "all" && o.ownerId !== ownerFilter) return false;
      if (qualityFilter !== "all") {
        const quality = assessProspectQuality(o);
        if (qualityFilter === "contactable" && !quality.contactable) return false;
        if (qualityFilter === "incomplete" && quality.issues.length === 0) return false;
        if (qualityFilter === "article" && !quality.articleLike) return false;
      }
      if (!kw) return true;
      return [o.company, o.country, o.website, o.contact, o.contactInfo, o.sourceLabel]
        .some((v) => (v || "").toLowerCase().includes(kw));
    });
  }, [q.data, keyword, statusFilter, qualityFilter, ownerFilter]);

  const counts = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    const c: Record<string, number> = { all: list.length };
    for (const o of list) c[o.status] = (c[o.status] || 0) + 1;
    return c;
  }, [q.data]);

  const qualityCounts = useMemo(() => {
    const list = q.data?.opportunities ?? [];
    let contactable = 0, incomplete = 0, article = 0;
    for (const o of list) {
      const quality = assessProspectQuality(o);
      if (quality.contactable) contactable += 1;
      if (quality.issues.length) incomplete += 1;
      if (quality.articleLike) article += 1;
    }
    return { contactable, incomplete, article };
  }, [q.data]);

  async function refresh() {
    invalidateQueries("prospect-list");
    await q.refetch();
  }

  function openEdit(o: Opportunity) {
    setEditing(o);
    setEditForm({
      company: o.company,
      business: o.business || "",
      country: o.country || "",
      website: o.website || "",
      contact: o.contact || "",
      contactInfo: o.contactInfo || "",
      description: o.description || "",
      ownerId: o.ownerId || "",
    });
    setFormError("");
    setNotice("");
  }

  async function saveEdit() {
    if (!editing) return;
    if (!editForm.company.trim() || editForm.website.trim().length < 3) {
      setFormError("请填写公司名称和网址（网址至少 3 个字符）");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await apiClient(`/api/prospect-list/${encodeURIComponent(editing.id)}/details`, {
        method: "PATCH",
        body: JSON.stringify({
          company: editForm.company.trim(),
          business: editForm.business.trim(),
          country: editForm.country.trim(),
          website: editForm.website.trim(),
          contact: editForm.contact.trim(),
          contactInfo: editForm.contactInfo.trim(),
          description: editForm.description.trim(),
          requestId: safeRandomUUID(),
        }),
      });
      if (editForm.ownerId && editForm.ownerId !== editing.ownerId) {
        await apiClient("/api/prospect-list/batch", { method: "PATCH", body: JSON.stringify({ ids: [editing.id], action: "assign", ownerId: editForm.ownerId, reason: "", requestId: safeRandomUUID(), effectiveAt: new Date().toISOString() }) });
      }
      setNotice("候选资料已更新。");
      setEditing(null);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function convertToLead(id: string) {
    // 低质量候选认领前先说清问题：文章标题/无联系方式转成线索也是废线索，
    // 让业务员确认是真要，而不是点完才发现线索中心多一条没法跟的。
    const target = (q.data?.opportunities ?? []).find((o) => o.id === id);
    if (target) {
      const quality = assessProspectQuality(target);
      if (quality.articleLike || quality.noContact) {
        const ok = await confirmDialog(
          `这条候选${quality.issues.length ? `有问题：${quality.issues.join("、")}` : "信息不完整"}。认领后会进入线索中心，仍要认领吗？建议先点「编辑」补公司名/联系方式，或「排除」。`,
          { title: "候选质量待核实", confirmLabel: "仍要认领", cancelLabel: "先不认领" },
        );
        if (!ok) return;
      }
    }
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      await apiClient(`/api/prospects/${encodeURIComponent(id)}/convert-to-lead`, {
        method: "POST",
        headers: { "Idempotency-Key": safeRandomUUID() },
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
          requestId: safeRandomUUID(),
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
          <RefreshButton onRefresh={async () => { await refresh(); }} />
        </div>
      </div>

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <AccordionGroup label="搜客清单分区">
      <AccordionSection title="候选清单" summary={q.data ? `${rows.length} / ${counts.all || 0} 条候选，认领后进入线索` : "加载中…"} defaultOpen forceOpen={keyword.trim() ? true : undefined}>
      <div className="toolbar" style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16, alignItems: "center" }}>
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
        <Select value={qualityFilter} onChange={(e) => setQualityFilter(e.target.value)} style={{ width: 190 }} aria-label="按质量筛选">
          <option value="all">全部质量</option>
          <option value="contactable">可直接联系（{qualityCounts.contactable}）</option>
          <option value="incomplete">待补信息（{qualityCounts.incomplete}）</option>
          <option value="article">疑似文章标题（{qualityCounts.article}）</option>
        </Select>
        <Select value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)} style={{ width: 170 }} aria-label="按负责人筛选">
          <option value="all">全部负责人</option>
          {(assigneesQ.data?.assignees ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          {[...new Map((q.data?.opportunities ?? []).filter((o) => o.ownerId && !(assigneesQ.data?.assignees ?? []).some((a) => a.id === o.ownerId)).map((o) => [o.ownerId, o])).values()].map((o) => <option key={o.ownerId} value={o.ownerId}>{o.ownerName || o.ownerId}</option>)}
        </Select>
        {qualityCounts.incomplete > 0 && (
          <span style={{ fontSize: 13, color: "var(--muted)" }}>
            其中 {qualityCounts.incomplete} 条待补信息{qualityCounts.article ? `、${qualityCounts.article} 条疑似文章标题` : ""}，已逐条标注，不自动删除
          </span>
        )}
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState compact noun="搜客记录" keyword={keyword} onClear={() => { setKeyword(""); setQualityFilter("all"); }} title="没有候选" hint={(counts.all || 0) > 0 ? "当前筛选下没有候选，换个状态/质量筛选看看（候选没有被删除）。" : "先去「搜客」页搜索，或等自动搜客跑出候选。"} />
        ) : (
          <Table<Opportunity>
            key={`${keyword}|${statusFilter}|${qualityFilter}|${ownerFilter}`}
            pageSize={20}
            columns={[
              {
                key: "company",
                label: "公司",
                render: (o) => (
                  <span className="cell-primary">
                    {o.company}<SampleBadge name={o.company} />
                    {assessProspectQuality(o).issues.map((issue) => (
                      <Badge key={issue} tone={issue === "疑似文章标题" ? "rose" : "amber"}>{issue}</Badge>
                    ))}
                    {o.website ? (
                      <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>
                        {o.website}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              { key: "country", label: "国家", render: (o) => assessProspectQuality(o).countryUnknown ? <span style={{ color: "var(--muted)" }}>未知</span> : o.country },
              {
                key: "contact",
                label: "联系方式",
                render: (o) => assessProspectQuality(o).noContact ? <span style={{ color: "var(--muted)" }}>无</span> : maskContactInfo(o.contactInfo || o.contact),
              },
              {
                key: "sourceLabel",
                label: "来源",
                render: (o) => <Badge tone="muted">{o.sourceLabel || o.business || "公开来源"}</Badge>,
              },
              { key: "ownerName", label: "负责人", render: (o) => o.ownerName || o.ownerId || "—" },
              {
                key: "status",
                label: "状态",
                render: (o) => <Badge tone={STATUS_TONE[o.status] || "muted"} dot>{STATUS_LABEL[o.status] || o.status}</Badge>,
              },
              { key: "createdAt", label: "发现时间", render: (o) => fmt(o.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (o) => (
                  <span className="btn-row" style={{ gap: 6 }}>
                    {o.status === "excluded" ? (
                      <>
                        <Button variant="subtle" onClick={() => setDeep(deep?.id === o.id ? null : o)}>
                          {deep?.id === o.id ? "收起深挖" : "深挖"}
                        </Button>
                        <Button variant="subtle" disabled={busyId === o.id} onClick={() => batchAction(o.id, "restore")}>
                          恢复
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="subtle" onClick={() => setDeep(deep?.id === o.id ? null : o)}>
                          {deep?.id === o.id ? "收起深挖" : "深挖"}
                        </Button>
                        <Button magnetic
                          disabled={busyId === o.id || o.status === "synced"}
                          onClick={() => convertToLead(o.id)}
                        >
                          {o.status === "synced" ? "已转线索" : "认领为线索"}
                        </Button>
                        <Button variant="subtle" disabled={busyId === o.id || o.status === "synced"} onClick={() => openEdit(o)}>
                          编辑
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

      {deep && (
        <ProspectDeepPanel
          key={deep.id}
          candidate={deep}
          onChanged={() => { void refresh(); }}
        />
      )}
      </AccordionSection>

      <AccordionSection title="外联批次" summary="勾选候选建批次，批准后按窗口自动发送" hideCardHead>
        <OutreachBatches candidates={rows} />
      </AccordionSection>
      </AccordionGroup>

      {editing && (
        <Modal title={`编辑候选：${editing.company}`} onClose={() => setEditing(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
              只有候选归属业务员可以修改；已转线索的候选请在线索中心维护。
            </p>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                公司名称 *
                <Input value={editForm.company} onChange={(e) => setEditForm({ ...editForm, company: e.target.value })} style={{ width: 240 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                国家
                <Input value={editForm.country} onChange={(e) => setEditForm({ ...editForm, country: e.target.value })} style={{ width: 140 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              网址 *
              <Input value={editForm.website} onChange={(e) => setEditForm({ ...editForm, website: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              主营业务
              <Input value={editForm.business} onChange={(e) => setEditForm({ ...editForm, business: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                联系人
                <Input value={editForm.contact} onChange={(e) => setEditForm({ ...editForm, contact: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                联系方式
                <Input value={editForm.contactInfo} onChange={(e) => setEditForm({ ...editForm, contactInfo: e.target.value })} style={{ width: 220 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              负责人
              {(assigneesQ.data?.assignees ?? []).length ? (
                <Select value={editForm.ownerId} onChange={(e) => setEditForm({ ...editForm, ownerId: e.target.value })}>
                  {(assigneesQ.data?.assignees ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}（{a.role}）</option>)}
                </Select>
              ) : <span>{editing.ownerName || editing.ownerId || "—"}（当前账号不能改派）</span>}
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注
              <textarea className="input" rows={3} value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={() => setEditing(null)}>取消</Button>
              <Button onClick={saveEdit} disabled={saving || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

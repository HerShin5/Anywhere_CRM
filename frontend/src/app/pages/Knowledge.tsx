/**
 * 资料维护：知识库资料列表 + 新建/编辑 + 发布 + 删除。
 * 后端：GET/POST/PATCH/DELETE /api/knowledge/assets，PATCH /api/knowledge/assets/:id/publish
 * （backend/src/routes/knowledge-exams.ts）。
 * 列表不回 sourceUrl/shareCode（访问凭证，只经 POST /:id/access 发放，
 * 列表只带 sourceConfigured）：编辑时链接/提取码留空 = 不改原值（PATCH
 * 省略两字段后端保留），填了新链接才连提取码一起更新，绝不逼重填或清码。
 * 类目是受控词表：下拉从 GET /api/knowledge/vocabulary?type=category 拉；
 * 资料维护人（主管/管理员/超级管理员）可走「新建类目」录新类目，保存时后端自动扩词表；
 * 普通成员只能选已有类目。链接只接受 HTTPS。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

interface KnowledgeAsset {
  id: string;
  title: string;
  category: string;
  status: string;
  version: string;
  sourceType?: string;
  /** 列表已剔除链接/提取码本身，只告诉前端「有没有配置链接」。 */
  sourceConfigured?: boolean;
  fileType?: string;
  description?: string;
  tags?: string[];
  accessCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

const FILE_TYPES = ["pdf", "word", "excel", "image", "video", "archive", "link", "other"] as const;

function statusBadge(status: string) {
  if (status === "published") return <Badge tone="green" dot>已发布</Badge>;
  if (status === "review") return <Badge tone="amber" dot>待审核</Badge>;
  if (status === "archived") return <Badge tone="muted" dot>已归档</Badge>;
  return <Badge tone="muted" dot>草稿</Badge>;
}
const FILE_TYPE_LABEL: Record<string, string> = { pdf: "PDF", word: "Word 文档", excel: "Excel 表格", image: "图片", video: "视频", archive: "压缩包", link: "链接", other: "其他" };

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai" });
}

const emptyForm = { title: "", category: "产品知识", sourceUrl: "", shareCode: "", fileType: "link", description: "", tags: "" };

interface VocabularyEntry {
  id: string;
  value: string;
  enabled: boolean;
}

export function Knowledge() {
  const toast = useToast();
  const { user } = useAuth();
  // 与后端 canManageTraining 同口径的近似：主管/管理员/超级管理员是资料维护人，可新建类目。
  const isMaintainer = Boolean(user && ["manager", "admin", "super_admin"].includes(user.role));
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<KnowledgeAsset | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [newCategoryMode, setNewCategoryMode] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const q = useQuery("knowledge", () => apiClient<{ assets: KnowledgeAsset[] }>("/api/knowledge/assets"));
  const vocabQ = useQuery("knowledge-vocabulary", () =>
    apiClient<{ entries: VocabularyEntry[] }>("/api/knowledge/vocabulary?type=category").catch(() => ({ entries: [] as VocabularyEntry[] })),
  );
  const categories = useMemo(() => {
    const fromVocab = (vocabQ.data?.entries ?? []).filter((e) => e.enabled).map((e) => e.value);
    // 词表还没种子化（为空）时才用存量资料的类目兜底下拉；
    // 词表非空时不混入存量类目——里面可能有已停用的，选了会被后端拒。
    if (fromVocab.length) return [...new Set(fromVocab)];
    return [...new Set((q.data?.assets ?? []).map((a) => a.category).filter(Boolean))];
  }, [vocabQ.data, q.data]);
  const rows = useMemo(() => {
    const list = q.data?.assets ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((a) =>
      [a.title, a.category, a.description, (a.tags || []).join(" ")].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function refresh() {
    await Promise.all([q.refetch(), vocabQ.refetch()]);
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setNewCategoryMode(false);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    // 默认类目优先选词表里已有的，避免默认「产品知识」不在词表时普通成员一保存就被拦
    const initialForm = { ...emptyForm, category: categories.includes(emptyForm.category) ? emptyForm.category : categories[0] || emptyForm.category };
    setForm(initialForm);
    setFormBaseline(formSnapshot({ form: initialForm, newCategoryMode: false }));
    setNewCategoryMode(false);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(a: KnowledgeAsset) {
    setEditing(a);
    setNewCategoryMode(false);
    // 链接/提取码列表不回（凭证）：编辑框留空表示不改，不预填也不逼重填。
    const initialForm = {
      title: a.title,
      category: a.category || "产品知识",
      sourceUrl: "",
      shareCode: "",
      fileType: a.fileType || "link",
      description: a.description || "",
      tags: (a.tags || []).join("，"),
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot({ form: initialForm, newCategoryMode: false }));
    setFormError("");
    setShowCreate(false);
  }

  async function save() {
    const title = form.title.trim();
    const sourceUrl = form.sourceUrl.trim();
    const category = form.category.trim();
    if (!title) { setFormError("请填写「标题」。"); return; }
    if (!category) { setFormError(newCategoryMode ? "请填写新类目名称，或切回选择已有类目。" : "请选择类目。"); return; }
    if (newCategoryMode && !isMaintainer) { setFormError("只有资料维护人（主管/管理员）能新建类目，请选择已有类目。"); return; }
    // 新建必须填链接；编辑且已有链接时留空 = 不改原链接/提取码。
    const keepExistingSource = Boolean(editing?.sourceConfigured && !sourceUrl);
    if (!sourceUrl && !keepExistingSource) { setFormError("请填写「资料链接（HTTPS）」：保存需要链接，没有链接的资料先存到网盘再贴链接。"); return; }
    if (sourceUrl && !/^https:\/\//i.test(sourceUrl)) { setFormError("「资料链接」须以 https:// 开头。"); return; }
    if (keepExistingSource && form.shareCode.trim()) { setFormError("只改提取码请连新链接一起填：留空链接时提取码保持原样，不会单独更新。"); return; }
    setFormError("");
    setSaving(true);
    const payload: Record<string, unknown> = {
      title,
      // 留空保留时省略 sourceUrl/shareCode，后端 PATCH 省略即保留原值；
      // 以前无条件发空 shareCode 会把百度提取码清掉。
      ...(keepExistingSource ? {} : { sourceUrl, shareCode: form.shareCode.trim() }),
      fileType: form.fileType,
      description: form.description.trim(),
      tags: form.tags.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean),
    };
    // 编辑且类目没改就不重发类目：存量类目可能已不在词表，
    // 重发会让普通成员改个标题都被词表拦死。
    if (!editing || category !== (editing.category || "")) payload.category = category;
    try {
      const res = editing
        ? await apiClient<{ warnings?: string[] }>(`/api/knowledge/assets/${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify(payload) })
        : await apiClient<{ warnings?: string[] }>("/api/knowledge/assets", { method: "POST", body: JSON.stringify(payload) });
      closeModal();
      setForm(emptyForm);
      await refresh();
      for (const warning of res.warnings || []) toast.success(warning);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function publish(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(id)}/publish`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  async function archive(a: KnowledgeAsset) {
    if (!await confirmDialog(`归档资料「${a.title}」吗？归档后不再对外展示，可在列表里看到已归档状态。`)) return;
    setBusyId(a.id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(a.id)}/archive`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "归档失败");
    } finally { setBusyId(""); }
  }

  async function remove(a: KnowledgeAsset) {
    if (!await confirmDialog(`确定删除资料「${a.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(a.id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(a.id)}`, { method: "DELETE", body: "{}" });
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
          <h1>资料维护</h1>
          <p>{q.data ? keyword.trim() ? `筛选后 ${rows.length} 份 · 共 ${(q.data.assets ?? []).length} 份资料` : `${rows.length} 份资料` : "加载中"} · 知识库文章、产品资料与外部链接</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={openCreate}>新建资料</Button>
        </div>
      </div>

      <PageRelationNotice links={[{ label: "知识库训练", path: "/kb-training" }]}>
        本页管资料本身（文章/产品资料/链接的新建编辑发布）；把资料喂给 AI 训练去「知识库训练」。
        先在这里把资料维护好，再去训练。
      </PageRelationNotice>
      <div className="toolbar">
        <Input placeholder="搜索标题、类目、标签…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="资料" keyword={keyword} onClear={() => setKeyword("")} title="暂无资料" hint="上传产品手册、报价单等，添加第一份知识库资料。" action={<Button variant="subtle" onClick={openCreate}>新建资料</Button>} />
        ) : (
          <Table<KnowledgeAsset>
            key={keyword}
            pageSize={20}
            columns={[
              { key: "title", label: "标题", render: (a) => <span className="cell-primary">{a.title}</span> },
              { key: "category", label: "类目", render: (a) => <Badge tone="muted">{a.category || "未分类"}</Badge> },
              { key: "fileType", label: "类型", render: (a) => FILE_TYPE_LABEL[a.fileType || ""] || a.fileType || "—" },
              { key: "status", label: "状态", render: (a) => statusBadge(a.status) },
              { key: "accessCount", label: "访问", render: (a) => `${a.accessCount || 0} 次` },
              { key: "updatedAt", label: "更新时间", render: (a) => fmt(a.updatedAt || a.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (a) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => openEdit(a)}>编辑</Button>
                    {a.status !== "published" && a.status !== "archived" && (
                      <Button variant="subtle" disabled={busyId === a.id} onClick={() => publish(a.id)}>发布</Button>
                    )}
                    {a.status === "archived" ? (
                      <span style={{ color: "var(--muted)", fontSize: 13 }}>已归档，不能再发布/归档</span>
                    ) : (
                      <Button variant="subtle" disabled={busyId === a.id} onClick={() => archive(a)}>归档</Button>
                    )}
                    <Button variant="danger" disabled={busyId === a.id} onClick={() => remove(a)}>删除</Button>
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
        <Modal title={showCreate ? "新建资料" : `编辑资料：${editing?.title}`} onClose={closeModal} dirty={isFormDirty({ form, newCategoryMode }, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标题 *
              <Input placeholder="资料标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <div style={{ display: "grid", gap: 4, fontSize: 13 }}>
                <span>类目</span>
                {newCategoryMode ? (
                  <>
                    <Input placeholder="新类目名称，如：售后政策" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 200 }} autoFocus />
                    <span style={{ fontSize: 13, color: "var(--muted)" }}>
                      保存时新类目自动加入词表。
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setNewCategoryMode(false); setForm({ ...form, category: categories[0] || "" }); }}>
                        改选已有类目
                      </button>
                    </span>
                  </>
                ) : (
                  <>
                    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 180 }}>
                        {!form.category && <option value="">请选择类目</option>}
                        {form.category && !categories.includes(form.category) && (
                          <option value={form.category}>{form.category}（当前，不在词表）</option>
                        )}
                        {categories.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </Select>
                      {isMaintainer && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setNewCategoryMode(true); setForm({ ...form, category: "" }); }}>
                          新建类目
                        </button>
                      )}
                    </span>
                    {categories.length === 0 && (
                      <span style={{ fontSize: 13, color: "var(--muted)" }}>
                        {isMaintainer ? "词表还是空的，点「新建类目」建第一个。" : "词表还是空的，请先让资料维护人（主管/管理员）新建类目。"}
                      </span>
                    )}
                  </>
                )}
              </div>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                文件类型
                <Select value={form.fileType} onChange={(e) => setForm({ ...form, fileType: e.target.value })} style={{ width: 140 }}>
                  {FILE_TYPES.map((t) => (
                    <option key={t} value={t}>{FILE_TYPE_LABEL[t]}</option>
                  ))}
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                版本
                <Input value="v1" disabled style={{ width: 90 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              {editing?.sourceConfigured ? "资料链接（HTTPS，留空不改原链接）" : "资料链接（HTTPS）*"}
              <Input placeholder={editing?.sourceConfigured ? "已配置链接，留空保持不变；填新链接才替换" : "https://…"} value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              百度网盘提取码（仅百度分享链接填写{editing?.sourceConfigured ? "；留空链接时不改原提取码" : ""}）
              <Input placeholder={editing?.sourceConfigured ? "换链接时再填新提取码" : "提取码…"} value={form.shareCode} onChange={(e) => setForm({ ...form, shareCode: e.target.value })} style={{ width: 200 }} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标签（逗号分隔）
              <Input placeholder="标签1，标签2…" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              简介
              <textarea className="input" rows={3} placeholder="资料简介…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving || (Boolean(editing) && !isFormDirty({ form, newCategoryMode }, formBaseline))}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

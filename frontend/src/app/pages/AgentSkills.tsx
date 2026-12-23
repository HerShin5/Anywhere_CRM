/**
 * 智能体技能：内置技能目录 + 团队上架的 Skill 资源。
 *
 * - GET /api/agent/skills —— 内置技能目录（名称 / 版本 / 分类 / 状态 / 说明）
 * - GET /api/agent/skill-resources —— 团队上架的 Skill（可发布 / 归档，即启用 / 停用）
 * - POST /api/agent/skill-resources —— 上架新 Skill（需要上架权限，否则 403）
 * - PATCH /api/agent/skill-resources/:id —— 编辑已上架的 Skill
 * - PATCH /api/agent/skill-resources/:id/status —— 发布 / 归档
 * - DELETE /api/agent/skill-resources/:id —— 下架
 * 启用 / 停用只针对团队上架的 Skill 资源；内置技能由系统维护，不可改状态。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

type SkillStatus = "active" | "published" | "draft" | "archived";

interface AgentSkill {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  status: SkillStatus;
  sourceType: string;
  author: string;
}

interface SkillResource {
  id: string;
  name: string;
  category: string;
  version: string;
  summary: string;
  downloadUrl: string;
  extractionCode: string;
  tags: string[];
  author: string;
  license: string;
  status: "draft" | "published" | "archived";
  accessCount: number;
  createdAt: string;
}

const SKILL_STATUS_LABEL: Record<SkillStatus, string> = {
  active: "启用中",
  published: "已发布",
  draft: "草稿",
  archived: "已归档",
};

function statusTone(status: SkillStatus): "muted" | "green" | "amber" {
  if (status === "active" || status === "published") return "green";
  if (status === "draft") return "amber";
  return "muted";
}

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

interface SkillForm {
  name: string;
  category: string;
  version: string;
  summary: string;
  downloadUrl: string;
  extractionCode: string;
  tags: string;
  author: string;
  license: string;
}

const EMPTY_SKILL_FORM: SkillForm = {
  name: "",
  category: "业务效率",
  version: "1.0.0",
  summary: "",
  downloadUrl: "",
  extractionCode: "",
  tags: "",
  author: "",
  license: "内部使用",
};

export function AgentSkills() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<SkillResource | null>(null);
  const [form, setForm] = useState<SkillForm>(EMPTY_SKILL_FORM);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  // 缓存 key 与销售技能中心同前缀、不同后缀（维护口径含草稿，销售口径
  // 只已发布）：共用同一 key 会在 60 秒内切页时串口径。写操作后
  // invalidateQueries("agent-skill-resources") 前缀同时失效两边，
  // 销售中心订阅失效即时重取，启用出现、下架消失不用手动刷新。
  const skills = useQuery("agent-skills-manage", () =>
    apiClient<{ directory: string; skills: AgentSkill[] }>("/api/agent/skills"),
  );
  const resources = useQuery("agent-skill-resources-manage", () =>
    apiClient<{ resources: SkillResource[]; canManage: boolean }>("/api/agent/skill-resources"),
  );

  const builtin = useMemo(() => {
    const list = skills.data?.skills ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((s) =>
      [s.name, s.category, s.description, s.version].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [skills.data, keyword]);

  const teamResources = useMemo(() => {
    const list = resources.data?.resources ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((r) =>
      [r.name, r.category, r.summary, (r.tags || []).join(" ")].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [resources.data, keyword]);

  const canManage = resources.data?.canManage ?? false;

  // 自动刷新与销售技能中心/待办角标同口径：本页写操作靠
  // invalidate+refetch 即时更新；别的账号/标签页上架、发布、停用
  // 时本页收不到失效通知，靠 60 秒轮询对齐，切回标签页可见时
  // 立刻重取，不用手动刷新才看到新状态。
  const refetchAllRef = useRef<() => void>(() => {});
  refetchAllRef.current = () => {
    void skills.refetch();
    void resources.refetch();
  };
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refetchAllRef.current();
    }, 60_000);
    function onVisible() {
      if (document.visibilityState === "visible") refetchAllRef.current();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  async function refresh() {
    invalidateQueries("agent-skills");
    invalidateQueries("agent-skill-resources");
    await Promise.all([skills.refetch(), resources.refetch()]);
  }

  function openCreate() {
    setForm(EMPTY_SKILL_FORM);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(r: SkillResource) {
    setForm({
      name: r.name,
      category: r.category || "业务效率",
      version: r.version || "1.0.0",
      summary: r.summary || "",
      downloadUrl: r.downloadUrl || "",
      extractionCode: r.extractionCode || "",
      tags: (r.tags || []).join("，"),
      author: r.author || "",
      license: r.license || "内部使用",
    });
    setFormError("");
    setEditing(r);
  }

  function closeForm() {
    setShowCreate(false);
    setEditing(null);
    setForm(EMPTY_SKILL_FORM);
  }

  async function save() {
    if (!form.name.trim() || !form.summary.trim() || !form.downloadUrl.trim()) {
      setFormError("请填写名称、简介和下载链接");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      const body = {
        name: form.name.trim(),
        category: form.category.trim() || "业务效率",
        version: form.version.trim() || "1.0.0",
        summary: form.summary.trim(),
        downloadUrl: form.downloadUrl.trim(),
        extractionCode: form.extractionCode.trim(),
        tags: form.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        author: form.author.trim(),
        license: form.license.trim() || "内部使用",
      };
      if (showCreate) {
        await apiClient("/api/agent/skill-resources", {
          method: "POST",
          body: JSON.stringify(body),
        });
      } else if (editing) {
        await apiClient(`/api/agent/skill-resources/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
      }
      closeForm();
      invalidateQueries("agent-skill-resources");
      await resources.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(r: SkillResource) {
    const next = r.status === "published" ? "archived" : "published";
    setBusyId(r.id);
    setFormError("");
    try {
      await apiClient(`/api/agent/skill-resources/${encodeURIComponent(r.id)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      invalidateQueries("agent-skill-resources");
      await resources.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "切换状态失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(r: SkillResource) {
    if (!await confirmDialog(`确定下架 Skill「${r.name}」吗？下架后团队成员将无法取用。`)) return;
    setBusyId(r.id);
    setFormError("");
    try {
      await apiClient(`/api/agent/skill-resources/${encodeURIComponent(r.id)}`, {
        method: "DELETE",
        body: "{}",
      });
      invalidateQueries("agent-skill-resources");
      await resources.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "下架失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>智能体技能</h1>
          <p>
            {skills.data
              ? `${builtin.length} 个内置技能 · ${teamResources.length} 个团队上架`
              : "加载中"}
            · 内置技能供 Agent 调用，团队上架的 Skill 可发布启用或归档停用
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          {canManage && (
            <Button magnetic onClick={openCreate}>上架 Skill</Button>
          )}
        </div>
      </div>

      <PageRelationNotice links={[{ label: "销售技能中心", path: "/sales-skill-center" }]}>
        本页是管理员维护智能体技能的地方（上架/发布/归档）；销售看技能、跑训练去「销售技能中心」。
      </PageRelationNotice>
      <div className="toolbar">
        <Input
          placeholder="搜索技能名、分类、简介…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
      </div>

      <Card title="团队上架的 Skill">
        {resources.loading ? (
          <Spinner />
        ) : resources.error ? (
          <ErrorState error={resources.error} onRetry={() => resources.refetch()} />
        ) : teamResources.length === 0 ? (
          <ListEmptyState noun="Skill" keyword={keyword} onClear={() => setKeyword("")} title="团队还没有上架 Skill" hint={canManage ? "把团队沉淀的能力交给 Agent，上架后会出现在这里。" : "需要上架权限的账号才能添加 Skill。"} action={canManage ? <Button variant="subtle" onClick={openCreate}>上架 Skill</Button> : undefined} />
        ) : (
          <Table<SkillResource>
            columns={[
              { key: "name", label: "名称", render: (r) => <span className="cell-primary">{r.name}</span> },
              { key: "category", label: "分类", render: (r) => <Badge tone="muted">{r.category}</Badge> },
              { key: "version", label: "版本", render: (r) => r.version || "—" },
              { key: "summary", label: "简介", render: (r) => ((r.summary || "").length > 50 ? `${r.summary.slice(0, 50)}…` : r.summary || "—") },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={statusTone(r.status)} dot>{SKILL_STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "accessCount", label: "取用次数", render: (r) => String(r.accessCount ?? 0) },
              { key: "createdAt", label: "上架时间", render: (r) => fmt(r.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (r) =>
                  canManage ? (
                    <div style={{ display: "flex", gap: 8 }}>
                      <Button variant="subtle" disabled={busyId === r.id} onClick={() => openEdit(r)}>
                        编辑
                      </Button>
                      <Button
                        variant="subtle"
                        disabled={busyId === r.id}
                        onClick={() => toggleStatus(r)}
                      >
                        {r.status === "published" ? "停用" : "启用"}
                      </Button>
                      <Button variant="danger" disabled={busyId === r.id} onClick={() => remove(r)}>
                        下架
                      </Button>
                    </div>
                  ) : (
                    "—"
                  ),
              },
            ]}
            rows={teamResources}
          />
        )}
      </Card>

      {formError && <ErrorState error={new Error(formError)} />}

      <Card title="内置技能目录">
        {skills.loading ? (
          <Spinner />
        ) : skills.error ? (
          <ErrorState error={skills.error} onRetry={() => skills.refetch()} />
        ) : builtin.length === 0 ? (
          <ListEmptyState noun="技能" keyword={keyword} onClear={() => setKeyword("")} title="技能目录为空" hint="内置技能暂未返回，稍后刷新再看。" />
        ) : (
          <Table<AgentSkill>
            columns={[
              { key: "name", label: "技能", render: (s) => <span className="cell-primary">{s.name}</span> },
              { key: "version", label: "版本", render: (s) => s.version || "—" },
              { key: "category", label: "分类", render: (s) => <Badge tone="muted">{s.category}</Badge> },
              { key: "description", label: "说明", render: (s) => ((s.description || "").length > 60 ? `${s.description.slice(0, 60)}…` : s.description || "—") },
              {
                key: "status",
                label: "状态",
                render: (s) => <Badge tone={statusTone(s.status)} dot>{SKILL_STATUS_LABEL[s.status] || s.status}</Badge>,
              },
            ]}
            rows={builtin}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "上架 Skill" : `编辑 Skill：${editing?.name}`} onClose={closeForm}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              名称 *
              <Input placeholder="Skill 名称…" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                分类
                <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                版本
                <Input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} style={{ width: 120 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              简介 *
              <textarea
                className="input"
                rows={3}
                placeholder="这个 Skill 能帮 Agent 做什么…"
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              下载链接 *
              <Input placeholder="https://… 或网盘链接" value={form.downloadUrl} onChange={(e) => setForm({ ...form, downloadUrl: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                提取码
                <Input value={form.extractionCode} onChange={(e) => setForm({ ...form, extractionCode: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                作者
                <Input value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} style={{ width: "100%" }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标签（用逗号分隔）
              <Input placeholder="例如：跟进，话术，报价" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              许可
              <Input value={form.license} onChange={(e) => setForm({ ...form, license: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={closeForm}>取消</Button>
              <Button onClick={save} disabled={saving || !formDirty}>{saving ? "保存中…" : showCreate ? "保存并上架（草稿）" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

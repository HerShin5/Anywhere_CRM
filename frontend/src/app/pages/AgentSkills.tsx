/**
 * 智能体技能：内置技能目录 + 团队上架的 Skill 资源。
 *
 * - GET /api/agent/skills —— 内置技能目录（名称 / 版本 / 分类 / 状态 / 说明）
 * - GET /api/agent/skill-resources —— 团队上架的 Skill（可发布 / 归档，即启用 / 停用）
 * - POST /api/agent/skill-resources —— 上架新 Skill（需要上架权限，否则 403）
 * - PATCH /api/agent/skill-resources/:id/status —— 发布 / 归档
 * - DELETE /api/agent/skill-resources/:id —— 下架
 * 启用 / 停用只针对团队上架的 Skill 资源；内置技能由系统维护，不可改状态。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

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

export function AgentSkills() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("业务效率");
  const [newVersion, setNewVersion] = useState("1.0.0");
  const [newSummary, setNewSummary] = useState("");
  const [newDownloadUrl, setNewDownloadUrl] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const skills = useQuery("agent-skills", () =>
    apiClient<{ directory: string; skills: AgentSkill[] }>("/api/agent/skills"),
  );
  const resources = useQuery("agent-skill-resources", () =>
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

  async function refresh() {
    invalidateQueries("agent-skills");
    invalidateQueries("agent-skill-resources");
    await Promise.all([skills.refetch(), resources.refetch()]);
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

  async function remove(id: string) {
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/agent/skill-resources/${encodeURIComponent(id)}`, {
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

  async function create() {
    if (!newName.trim() || !newSummary.trim() || !newDownloadUrl.trim()) {
      setFormError("请填写名称、简介和下载链接");
      return;
    }
    setFormError("");
    try {
      await apiClient("/api/agent/skill-resources", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          category: newCategory.trim() || "业务效率",
          version: newVersion.trim() || "1.0.0",
          summary: newSummary.trim(),
          downloadUrl: newDownloadUrl.trim(),
        }),
      });
      setNewName("");
      setNewSummary("");
      setNewDownloadUrl("");
      setShowForm(false);
      invalidateQueries("agent-skill-resources");
      await resources.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "上架失败");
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
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          {canManage && (
            <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "上架 Skill"}</Button>
          )}
        </div>
      </div>

      {showForm && canManage && (
        <Card title="上架 Skill">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              名称
              <Input placeholder="Skill 名称…" value={newName} onChange={(e) => setNewName(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label>
                分类
                <Input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} style={{ width: 180, marginTop: 4 }} />
              </label>
              <label>
                版本
                <Input value={newVersion} onChange={(e) => setNewVersion(e.target.value)} style={{ width: 120, marginTop: 4 }} />
              </label>
            </div>
            <label>
              简介
              <textarea
                className="input"
                rows={3}
                placeholder="这个 Skill 能帮 Agent 做什么…"
                value={newSummary}
                onChange={(e) => setNewSummary(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <label>
              下载链接
              <Input placeholder="https://… 或网盘链接" value={newDownloadUrl} onChange={(e) => setNewDownloadUrl(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            {formError && <ErrorState error={new Error(formError)} />}
            <div>
              <Button onClick={create} disabled={!newName.trim() || !newSummary.trim() || !newDownloadUrl.trim()}>
                保存并上架（草稿）
              </Button>
            </div>
          </div>
        </Card>
      )}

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
          <EmptyState
            title="团队还没有上架 Skill"
            hint={canManage ? "点右上角“上架 Skill”，把团队沉淀的能力交给 Agent。" : "需要上架权限的账号才能添加 Skill。"}
          />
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
                render: (r) => <Badge tone={statusTone(r.status)}>{SKILL_STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "accessCount", label: "取用次数", render: (r) => String(r.accessCount ?? 0) },
              { key: "createdAt", label: "上架时间", render: (r) => fmt(r.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (r) =>
                  canManage ? (
                    <div style={{ display: "flex", gap: 8 }}>
                      <Button
                        variant="subtle"
                        disabled={busyId === r.id}
                        onClick={() => toggleStatus(r)}
                      >
                        {r.status === "published" ? "停用" : "启用"}
                      </Button>
                      <Button variant="danger" disabled={busyId === r.id} onClick={() => remove(r.id)}>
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
          <EmptyState title="没有匹配的技能" hint="换个关键词试试。" />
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
                render: (s) => <Badge tone={statusTone(s.status)}>{SKILL_STATUS_LABEL[s.status] || s.status}</Badge>,
              },
            ]}
            rows={builtin}
          />
        )}
      </Card>
    </div>
  );
}

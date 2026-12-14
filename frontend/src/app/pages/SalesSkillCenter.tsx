/**
 * 销售技能中心：内置技能 + 自建 Skill 目录 + 销售训练批次。
 * 内置技能来自 GET /api/agent/skills，自建 Skill（团队上架）来自
 * GET /api/agent/skill-resources（routes/agent.ts）；两者合并成一张目录表，
 * 来源徽标区分「内置 / 自建」。非维护人只看得到已发布的自建 Skill，
 * 维护人还能看到草稿/已归档（后端按 canManage 过滤）。
 * 训练批次来自 GET /api/agent/sales-training，新建走 POST /api/agent/sales-training（来源成员 + 归拢天数），
 * 批次操作走 POST /:id/:action（pause / resume / cancel / retrain / publish）。
 * 技能上架/编辑在「智能体技能」页，本页只看目录、不可新建 / 编辑技能。
 */
import { useMemo, useState } from "react";
import { statusLabel } from "../labels";
import { api } from "../api";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

interface AgentSkill {
  id: string;
  name: string;
  description?: string;
  version?: string;
  category?: string;
  status?: string;
  triggers?: string[];
  toolRefs?: string[];
}

/** 自建 Skill（团队上架的 Skill 资源，与智能体技能页同一接口） */
interface SkillResource {
  id: string;
  name: string;
  summary?: string;
  version?: string;
  category?: string;
  status?: string;
  tags?: string[];
  author?: string;
}

/** 目录统一行：内置与自建合并展示 */
interface SkillRow {
  id: string;
  name: string;
  description: string;
  category: string;
  version: string;
  status: string;
  source: "builtin" | "custom";
  toolCount: number | null;
  searchText: string;
}

interface TrainingRun {
  id: string;
  status?: string;
  sourceUserId?: string;
  sourceUserName?: string;
  periodDays?: number;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

const RUN_STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose" | "info"> = {
  running: "info",
  completed: "green",
  published: "green",
  paused: "amber",
  cancelled: "muted",
  failed: "rose",
};

export function SalesSkillCenter() {
  const [tab, setTab] = useState<"skills" | "training">("skills");
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [sourceUserId, setSourceUserId] = useState("");
  const [periodDays, setPeriodDays] = useState("90");
  const [creating, setCreating] = useState(false);
  // 缓存 key 与智能体技能页共用：那边上架/发布/下架后 invalidate，
  // 本页目录即时刷新，自建 Skill 不用手动刷新才出现。
  const skillsQ = useQuery("agent-skills", () =>
    apiClient<{ skills: AgentSkill[] }>("/api/agent/skills"),
  );
  const resourcesQ = useQuery("agent-skill-resources", () =>
    apiClient<{ resources: SkillResource[]; canManage: boolean }>("/api/agent/skill-resources"),
  );
  const runsQ = useQuery("sales-training-runs", () =>
    apiClient<{ runs: TrainingRun[] }>("/api/agent/sales-training"),
  );
  const membersQ = useQuery("members", () => api.members.list());
  const skills = useMemo<SkillRow[]>(() => {
    const custom: SkillRow[] = (resourcesQ.data?.resources ?? []).map((r) => ({
      id: `custom-${r.id}`,
      name: r.name,
      description: r.summary || "",
      category: r.category || "",
      version: r.version || "",
      status: r.status || "",
      source: "custom",
      toolCount: null,
      searchText: [r.name, r.summary, r.category, r.author, ...(r.tags ?? [])].join(" ").toLowerCase(),
    }));
    const builtin: SkillRow[] = (skillsQ.data?.skills ?? []).map((s) => ({
      id: `builtin-${s.id}`,
      name: s.name,
      description: s.description || "",
      category: s.category || "",
      version: s.version || "",
      status: s.status || "",
      source: "builtin",
      toolCount: (s.toolRefs || []).length,
      searchText: [s.name, s.description, s.category].join(" ").toLowerCase(),
    }));
    // 自建在前：团队自己沉淀的 Skill 先被看到，内置目录随后
    const list = [...custom, ...builtin];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((s) => s.searchText.includes(kw));
  }, [skillsQ.data, resourcesQ.data, keyword]);
  const customCount = resourcesQ.data?.resources?.length ?? 0;
  const builtinCount = skillsQ.data?.skills?.length ?? 0;
  const runs = runsQ.data?.runs ?? [];
  const members = membersQ.data?.accounts ?? [];

  async function createTraining() {
    const days = Number(periodDays);
    if (!sourceUserId) {
      setFormError("请选择要归拢话术的来源成员");
      return;
    }
    if (!Number.isInteger(days) || days < 7 || days > 365) {
      setFormError("归拢天数必须是 7-365 之间的整数");
      return;
    }
    setFormError("");
    setFormMsg("");
    setCreating(true);
    try {
      await apiClient("/api/agent/sales-training", {
        method: "POST",
        body: JSON.stringify({ sourceUserId, periodDays: days }),
      });
      setFormMsg("销售训练已创建，开始归拢该成员的成交话术");
      setShowCreate(false);
      setSourceUserId("");
      setPeriodDays("90");
      invalidateQueries("sales-training-runs");
      await runsQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建训练失败");
    } finally {
      setCreating(false);
    }
  }

  async function runAction(id: string, action: "pause" | "resume" | "cancel" | "retrain" | "publish") {
    if (action === "cancel") {
      const run = runs.find((r) => r.id === id);
      if (!await confirmDialog(`确定取消训练批次「${run?.sourceUserName || id}」吗？取消后该批次不再继续归拢。`)) return;
    }
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/agent/sales-training/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        body: "{}",
      });
      setFormMsg(`训练批次已${action === "pause" ? "暂停" : action === "resume" ? "恢复" : action === "cancel" ? "取消" : action === "retrain" ? "重新训练" : "发布"}`);
      invalidateQueries("sales-training-runs");
      await runsQ.refetch();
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
          <h1>销售技能中心</h1>
          <p>内置技能与自建 Skill 目录（自建 {customCount} 个 · 内置 {builtinCount} 个），加超级销售归拢训练</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return (await Promise.all([skillsQ.refetch(), resourcesQ.refetch(), runsQ.refetch()])).every((v) => v !== false); }} />
          <Button magnetic onClick={() => { setFormError(""); setFormMsg(""); setShowCreate(true); }}>新建训练</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <PageRelationNotice links={[{ label: "智能体技能", path: "/agent-skills" }, { label: "销售训练", path: "/sales-distillation" }]}>
        本页给销售看内置技能、自建 Skill（已发布的）和训练批次；自建 Skill 上架维护（管理员）去「智能体技能」，发布后会出现在这里，蒸馏打法去「销售训练」。
      </PageRelationNotice>
      <div className="toolbar" style={{ display: "flex", gap: 8 }}>
        <Button variant={tab === "skills" ? "primary" : "subtle"} onClick={() => setTab("skills")}>
          技能目录
        </Button>
        <Button variant={tab === "training" ? "primary" : "subtle"} onClick={() => setTab("training")}>
          销售训练
        </Button>
      </div>

      {tab === "skills" && (
        <>
          <div className="toolbar">
            <Input placeholder="搜索技能名称、描述、分类…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
          </div>
          <Card>
            {(skillsQ.loading || resourcesQ.loading) && skills.length === 0 ? (
              <Spinner />
            ) : skills.length === 0 && (skillsQ.error || resourcesQ.error) ? (
              <ErrorState
                error={(resourcesQ.error || skillsQ.error) as Error}
                onRetry={() => { void skillsQ.refetch(); void resourcesQ.refetch(); }}
              />
            ) : skills.length === 0 ? (
              <EmptyState
                title={keyword.trim() ? "没有匹配的技能" : "技能目录为空"}
                hint={keyword.trim()
                  ? "换个关键词试试，内置技能和自建 Skill 都在搜索范围内。"
                  : "暂无可用技能；自建 Skill 在「智能体技能」上架并发布后会出现在这里。"}
              />
            ) : (
              <>
                {(skillsQ.error || resourcesQ.error) && (
                  <p role="alert" style={{ margin: "0 0 10px", fontSize: 13, color: "var(--rose)" }}>
                    {resourcesQ.error && !skillsQ.error
                      ? "自建 Skill 没加载出来，下面只显示内置技能；点右上角刷新再试。"
                      : "内置技能没加载出来，下面只显示自建 Skill；点右上角刷新再试。"}
                  </p>
                )}
                <Table<SkillRow>
                  columns={[
                    {
                      key: "name",
                      label: "技能",
                      render: (s) => (
                        <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span className="cell-primary">{s.name}</span>
                          <Badge tone={s.source === "custom" ? "info" : "muted"}>
                            {s.source === "custom" ? "自建" : "内置"}
                          </Badge>
                        </span>
                      ),
                    },
                    {
                      key: "description",
                      label: "说明",
                      render: (s) => {
                        const t = (s.description || "").trim();
                        return t.length > 60 ? `${t.slice(0, 60)}…` : t || "—";
                      },
                    },
                    { key: "category", label: "分类", render: (s) => s.category || "—" },
                    { key: "version", label: "版本", render: (s) => (s.version ? `V${s.version}` : "—") },
                    {
                      key: "status",
                      label: "状态",
                      render: (s) => (
                        <Badge
                          tone={s.status === "active" || s.status === "published" ? "green" : s.status === "draft" ? "amber" : "muted"}
                          dot
                        >
                          {statusLabel(s.status, "—")}
                        </Badge>
                      ),
                    },
                    { key: "toolCount", label: "依赖工具", render: (s) => (s.toolCount === null ? "—" : String(s.toolCount)) },
                  ]}
                  rows={skills}
                />
              </>
            )}
          </Card>
        </>
      )}

      {tab === "training" && (
        <Card title="销售训练批次">
          {runsQ.loading ? (
            <Spinner />
          ) : runsQ.error ? (
            <ErrorState error={runsQ.error} onRetry={() => runsQ.refetch()} />
          ) : runs.length === 0 ? (
            <EmptyState title="没有训练批次" hint="点右上角“新建训练”，选择一名成员与归拢天数，发起第一次话术归拢。" />
          ) : (
            <Table<TrainingRun>
              columns={[
                { key: "id", label: "批次", render: (r) => r.id },
                {
                  key: "status",
                  label: "状态",
                  render: (r) => (
                    <Badge tone={RUN_STATUS_TONE[r.status || ""] || "muted"} dot>{statusLabel(r.status, "—")}</Badge>
                  ),
                },
                { key: "sourceUserName", label: "来源成员", render: (r) => r.sourceUserName || r.sourceUserId || "—" },
                { key: "periodDays", label: "归拢天数", render: (r) => (r.periodDays ? `${r.periodDays} 天` : "—") },
                {
                  key: "createdAt",
                  label: "创建时间",
                  render: (r) => {
                    const d = r.createdAt ? new Date(r.createdAt) : null;
                    return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("zh-CN", { hour12: false }) : "—";
                  },
                },
                {
                  key: "action",
                  label: "操作",
                  render: (r) => (
                    <span style={{ display: "flex", gap: 8 }}>
                      {r.status === "running" && (
                        <Button variant="subtle" disabled={busyId === r.id} onClick={() => runAction(r.id, "pause")}>
                          暂停
                        </Button>
                      )}
                      {r.status === "paused" && (
                        <Button variant="subtle" disabled={busyId === r.id} onClick={() => runAction(r.id, "resume")}>
                          恢复
                        </Button>
                      )}
                      <Button variant="subtle" disabled={busyId === r.id} onClick={() => runAction(r.id, "retrain")}>
                        重新训练
                      </Button>
                      <Button magnetic disabled={busyId === r.id} onClick={() => runAction(r.id, "publish")}>
                        发布
                      </Button>
                      {(r.status === "running" || r.status === "paused") && (
                        <Button variant="danger" disabled={busyId === r.id} onClick={() => runAction(r.id, "cancel")}>
                          取消
                        </Button>
                      )}
                    </span>
                  ),
                },
              ]}
              rows={runs}
            />
          )}
        </Card>
      )}

      {showCreate && (
        <Modal title="新建销售训练" onClose={() => setShowCreate(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              来源成员 *
              <Select value={sourceUserId} onChange={(e) => setSourceUserId(e.target.value)}>
                <option value="">请选择成员…</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.department ? `（${m.department}）` : ""}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              归拢天数（7-365 天，默认 90 天）
              <Input value={periodDays} onChange={(e) => setPeriodDays(e.target.value)} inputMode="numeric" style={{ width: 160 }} />
            </label>
            <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
              训练会归拢该成员在所选时间段内的成交话术，沉淀为团队可复用的销售打法；只有销售主管 / 管理员可以发起。
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setShowCreate(false)}>取消</Button>
              <Button magnetic onClick={createTraining} disabled={creating || !sourceUserId}>
                {creating ? "创建中…" : "开始训练"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

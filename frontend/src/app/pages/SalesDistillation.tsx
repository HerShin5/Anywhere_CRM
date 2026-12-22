/**
 * 销售训练：训练任务 + 蒸馏出的团队打法。
 *
 * - GET /api/agent/sales-distillation/sources —— 可训练的业务员
 * - GET /api/agent/sales-training —— 训练任务列表
 * - POST /api/agent/sales-training —— 新建训练任务（业务员 + 近 N 天）
 * - POST /api/agent/sales-training/:id/pause|resume|cancel|retrain|publish —— 任务控制
 * - PATCH /api/agent/sales-training/:id/samples/:sampleId —— 样本复核（正向/负向/中性、纳入/剔除）
 * - GET /api/agent/sales-distillation —— 已蒸馏的能力 + 打法应用状态
 * - POST /api/agent/sales-distillation/:id/publish|activate —— 发布 / 应用打法
 * - POST /api/agent/sales-distillation/activations/:id/pause —— 停用打法
 * 有进行中的任务时每 5 秒自动刷新一次进度。
 */
import { useEffect, useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { AccordionGroup, AccordionSection } from "../components/Accordion";

type TrainingStatus =
  | "queued"
  | "collecting"
  | "cleaning"
  | "labeling"
  | "training"
  | "evaluating"
  | "awaiting_review"
  | "published"
  | "paused"
  | "failed"
  | "cancelled";

type Maturity = "observation" | "trial" | "production" | "stable";
type SampleLabel = "positive" | "negative" | "neutral";

interface TrainingRun {
  id: string;
  sourceUserId: string;
  sourceUserName: string;
  version: number;
  periodDays: number;
  status: TrainingStatus;
  progress: number;
  currentAction: string;
  maturity: Maturity;
  modelLabel: string;
  sampleStats: { valid: number; rejected: number; positive: number; negative: number; holdout: number };
  samples: Array<{ id: string; title: string; summary: string; label: SampleLabel; included: boolean }>;
  rounds: Array<{ index: number; name: string; status: string; summary: string }>;
  events: Array<{ id: string; stage: TrainingStatus; message: string; createdAt: string }>;
  evaluation: { coverage: number; balance: number; traceability: number; strategy: number; safety: number; overall: number; passed: boolean; blockers: string[] };
  error: string;
  createdAt: string;
}

interface Distillation {
  id: string;
  sourceUserId: string;
  sourceUserName: string;
  status: "draft" | "published";
  version?: number;
  maturity?: Maturity;
  sampleCount?: number;
  evaluationScore?: number;
  modelLabel: string;
  createdAt: string;
  metrics: { customerCount: number; leadCount: number; activeDealCount: number; wonDealCount: number; wonAmount: number; followupCount: number; completedTodoCount: number };
  patterns: string[];
  playbook: Array<{ stage: string; action: string; evidence: string }>;
  coachingActions: string[];
}

interface Activation {
  id: string;
  distillationId: string;
  status: "active" | "paused";
  applicationCount: number;
  taskCount: number;
  lastUsedAt: string;
}

interface DistillationSource {
  id: string;
  name: string;
  role: string;
  teamId: string;
}

const STATUS_LABEL: Record<TrainingStatus, string> = {
  queued: "等待训练",
  collecting: "采集样本",
  cleaning: "清洗证据",
  labeling: "结果标注",
  training: "策略训练",
  evaluating: "离线评测",
  awaiting_review: "等待审核",
  published: "已发布",
  paused: "已暂停",
  failed: "训练失败",
  cancelled: "已取消",
};

const MATURITY_LABEL: Record<Maturity, string> = {
  observation: "观察级",
  trial: "试用级",
  production: "生产级",
  stable: "稳定级",
};

const ROLE_LABEL: Record<string, string> = {
  sales: "业务员",
  manager: "销售主管",
  admin: "公司管理员",
  super_admin: "所有者",
};

const ACTIVE_STATUSES: TrainingStatus[] = ["queued", "collecting", "cleaning", "labeling", "training", "evaluating"];

function statusTone(status: TrainingStatus): "muted" | "green" | "amber" | "rose" | "info" {
  if (status === "published") return "green";
  if (status === "failed") return "rose";
  if (ACTIVE_STATUSES.includes(status)) return "info";
  if (status === "awaiting_review") return "amber";
  return "muted";
}

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

function fmtMoney(n: number): string {
  return `¥${Number(n || 0).toLocaleString("zh-CN")}`;
}

export function SalesDistillation() {
  const [selectedRunId, setSelectedRunId] = useState("");
  const [sourceUserId, setSourceUserId] = useState("");
  const [periodDays, setPeriodDays] = useState("90");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formOk, setFormOk] = useState("");

  const sources = useQuery("distill-sources", () =>
    apiClient<{ sources: DistillationSource[] }>("/api/agent/sales-distillation/sources"),
  );
  const distillations = useQuery("distillations", () =>
    apiClient<{ distillations: Distillation[]; activations: Activation[] }>("/api/agent/sales-distillation"),
  );
  const training = useQuery("sales-training", () =>
    apiClient<{ runs: TrainingRun[] }>("/api/agent/sales-training"),
  );

  const runs = training.data?.runs ?? [];
  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) || runs[0],
    [runs, selectedRunId],
  );
  const hasActive = runs.some((r) => ACTIVE_STATUSES.includes(r.status));
  const published = (distillations.data?.distillations ?? []).filter((d) => d.status === "published");
  const activations = distillations.data?.activations ?? [];

  // 有进行中的任务时，定时刷新进度
  useEffect(() => {
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      void training.refetch();
    }, 5000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActive]);

  async function refreshAll() {
    invalidateQueries("distill-sources");
    invalidateQueries("distillations");
    invalidateQueries("sales-training");
    await Promise.all([sources.refetch(), distillations.refetch(), training.refetch()]);
  }

  async function createRun() {
    const source = sourceUserId || sources.data?.sources[0]?.id || "";
    if (!source) {
      setFormError("当前没有可训练的业务员");
      return;
    }
    setFormError("");
    setFormOk("");
    try {
      const result = await apiClient<{ run: TrainingRun }>("/api/agent/sales-training", {
        method: "POST",
        body: JSON.stringify({ sourceUserId: source, periodDays: Number(periodDays) || 90 }),
      });
      setSelectedRunId(result.run.id);
      setFormOk(`${result.run.sourceUserName} 的训练任务已启动`);
      invalidateQueries("sales-training");
      await training.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建训练任务失败");
    }
  }

  async function controlRun(run: TrainingRun, action: "pause" | "resume" | "cancel" | "retrain" | "publish") {
    if (action === "cancel" && !await confirmDialog(`确定取消「${run.sourceUserName}」第 ${run.version} 版训练任务吗？取消后不可恢复。`)) return;
    setBusyId(run.id);
    setFormError("");
    try {
      const result = await apiClient<{ run: TrainingRun; distillation?: Distillation }>(
        `/api/agent/sales-training/${encodeURIComponent(run.id)}/${action}`,
        { method: "POST" },
      );
      if (action === "retrain") setSelectedRunId(result.run.id);
      setFormOk(
        action === "pause"
          ? "训练已暂停"
          : action === "resume"
            ? "训练已继续"
            : action === "cancel"
              ? "训练已取消"
              : action === "publish"
                ? `${result.run.sourceUserName} 的第 ${result.run.version} 版能力已发布`
                : `第 ${result.run.version} 版训练已启动`,
      );
      invalidateQueries("sales-training");
      invalidateQueries("distillations");
      await Promise.all([training.refetch(), distillations.refetch()]);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "训练控制失败");
    } finally {
      setBusyId("");
    }
  }

  async function updateSample(run: TrainingRun, sampleId: string, body: { label?: SampleLabel; included?: boolean }) {
    try {
      await apiClient(`/api/agent/sales-training/${encodeURIComponent(run.id)}/samples/${encodeURIComponent(sampleId)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      invalidateQueries("sales-training");
      await training.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "样本复核失败");
    }
  }

  async function publishDistillation(id: string) {
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/agent/sales-distillation/${encodeURIComponent(id)}/publish`, { method: "POST" });
      setFormOk("已发布为团队可复用打法");
      invalidateQueries("distillations");
      await distillations.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  async function activateDistillation(id: string) {
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/agent/sales-distillation/${encodeURIComponent(id)}/activate`, { method: "POST" });
      setFormOk("已应用到你的 Agent 和客户守护");
      invalidateQueries("distillations");
      await distillations.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "应用打法失败");
    } finally {
      setBusyId("");
    }
  }

  async function pauseActivation(id: string) {
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/agent/sales-distillation/activations/${encodeURIComponent(id)}/pause`, { method: "POST" });
      setFormOk("当前蒸馏打法已停用");
      invalidateQueries("distillations");
      await distillations.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "停用打法失败");
    } finally {
      setBusyId("");
    }
  }

  const canReviewSamples = selectedRun && ["awaiting_review", "paused", "failed"].includes(selectedRun.status);
  const stageNames = ["样本采集", "证据清洗", "结果标注", "策略训练", "离线评测"];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>销售训练</h1>
          <p>
            {runs.length ? `${runs.length} 个训练任务 · ${published.length} 个已发布能力` : "加载中"}
            · 从优秀业务员的真实成交里提炼可复制的打法
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refreshAll(); }} />
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formOk && <p style={{ margin: 0, color: "green" }}>{formOk}</p>}

      <AccordionSection title="开始训练" summary="选一位业务员，从他的成交记录里提炼打法" hideCardHead><Card title="开始训练">
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label>
            训练对象
            <Select
              value={sourceUserId}
              onChange={(e) => setSourceUserId(e.target.value)}
              style={{ width: 220, marginTop: 4, display: "block" }}
            >
              <option value="">默认（第一个业务员）</option>
              {(sources.data?.sources ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {ROLE_LABEL[s.role] || s.role}
                </option>
              ))}
            </Select>
          </label>
          <label>
            回看天数
            <Select value={periodDays} onChange={(e) => setPeriodDays(e.target.value)} style={{ width: 120, marginTop: 4, display: "block" }}>
              <option value="30">近 30 天</option>
              <option value="90">近 90 天</option>
              <option value="180">近 180 天</option>
              <option value="365">近 365 天</option>
            </Select>
          </label>
          <Button magnetic onClick={createRun}>开始训练</Button>
        </div>
      </Card></AccordionSection>

      <AccordionSection title="训练任务" summary="任务收行，点查看详情展开" defaultOpen hideCardHead><Card title="训练任务">
        {training.loading ? (
          <Spinner />
        ) : training.error ? (
          <ErrorState error={training.error} onRetry={() => training.refetch()} />
        ) : runs.length === 0 ? (
          <EmptyState title="暂无训练任务" hint="选一位业务员、点“开始训练”，从他的成交记录里提炼打法。" />
        ) : (
          <Table<TrainingRun>
            columns={[
              {
                key: "sourceUserName",
                label: "训练对象",
                render: (r) => (
                  <span className="cell-primary">
                    {r.sourceUserName} · V{r.version}
                  </span>
                ),
              },
              { key: "status", label: "状态", render: (r) => <Badge tone={statusTone(r.status)} dot>{STATUS_LABEL[r.status] || r.status}</Badge> },
              { key: "progress", label: "进度", render: (r) => `${r.progress}%${r.currentAction ? ` · ${r.currentAction}` : ""}` },
              { key: "periodDays", label: "回看", render: (r) => `近 ${r.periodDays} 天` },
              { key: "createdAt", label: "创建时间", render: (r) => fmt(r.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (r) => (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Button variant="subtle" onClick={() => setSelectedRunId(r.id)}>
                      查看详情
                    </Button>
                    {ACTIVE_STATUSES.includes(r.status) && (
                      <>
                        <Button variant="subtle" disabled={busyId === r.id} onClick={() => controlRun(r, "pause")}>
                          暂停
                        </Button>
                        <Button variant="danger" disabled={busyId === r.id} onClick={() => controlRun(r, "cancel")}>
                          取消
                        </Button>
                      </>
                    )}
                    {["paused", "failed"].includes(r.status) && (
                      <Button variant="subtle" disabled={busyId === r.id} onClick={() => controlRun(r, "resume")}>
                        继续训练
                      </Button>
                    )}
                    {["awaiting_review", "published", "failed", "cancelled"].includes(r.status) && (
                      <Button variant="subtle" disabled={busyId === r.id} onClick={() => controlRun(r, "retrain")}>
                        下一版本
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
            rows={runs}
          />
        )}
      </Card></AccordionSection>
      <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
        训练任务暂不支持彻底删除（后端未提供删除训练任务的接口）；不需要的任务请用“取消”结束，记录会保留在列表中。
      </p>

      {selectedRun && (
        <Card title={`${selectedRun.sourceUserName} 销售能力训练 · 第 ${selectedRun.version} 版`}>
          <div style={{ display: "grid", gap: 16 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                <span>{selectedRun.currentAction || STATUS_LABEL[selectedRun.status]}</span>
                <strong>
                  {selectedRun.sampleStats.valid === 0 ? "无样本，未训练" : `${selectedRun.progress}%`}
                </strong>
              </div>
              <div style={{ height: 8, borderRadius: 4, background: "var(--surface-2)", marginTop: 6 }}>
                <div style={{ width: `${selectedRun.sampleStats.valid === 0 ? 0 : Math.max(0, Math.min(100, selectedRun.progress))}%`, height: "100%", borderRadius: 4, background: "var(--brand)" }} />
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--muted)" }}>
                {selectedRun.modelLabel} · 近 {selectedRun.periodDays} 天 · 成熟度 {MATURITY_LABEL[selectedRun.maturity] || selectedRun.maturity}
                {selectedRun.error ? ` · 失败原因：${selectedRun.error}` : ""}
              </p>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {stageNames.map((name, i) => {
                const round = selectedRun.rounds.find((x) => x.index === i + 1);
                const st = round?.status || "pending";
                return (
                  <Badge key={name} tone={st === "completed" ? "green" : st === "running" ? "info" : st === "failed" ? "rose" : "muted"} dot>
                    {name} · {st === "completed" ? "完成" : st === "running" ? "进行中" : st === "failed" ? "失败" : "待开始"}
                  </Badge>
                );
              })}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12 }}>
              <div><div style={{ color: "var(--muted)", fontSize: 13 }}>有效样本</div><b>{selectedRun.sampleStats.valid}</b></div>
              <div><div style={{ color: "var(--muted)", fontSize: 13 }}>淘汰样本</div><b>{selectedRun.sampleStats.rejected}</b></div>
              <div><div style={{ color: "var(--muted)", fontSize: 13 }}>正向 / 负向</div><b>{selectedRun.sampleStats.positive} / {selectedRun.sampleStats.negative}</b></div>
              <div><div style={{ color: "var(--muted)", fontSize: 13 }}>留出评测</div><b>{selectedRun.sampleStats.holdout}</b></div>
              <div><div style={{ color: "var(--muted)", fontSize: 13 }}>离线评测</div><b>{selectedRun.sampleStats.valid === 0 ? "无样本，不评分" : `${selectedRun.evaluation.overall} 分${selectedRun.evaluation.passed ? " · 通过" : " · 未通过"}`}</b></div>
            </div>

            {selectedRun.evaluation.blockers.length > 0 && (
              <div>
                {selectedRun.evaluation.blockers.map((b) => (
                  <p key={b} style={{ margin: "4px 0", color: "var(--rose)", fontSize: 13 }}>
                    {b}
                  </p>
                ))}
              </div>
            )}

            {selectedRun.status === "awaiting_review" && selectedRun.evaluation.passed && (
              <div>
                <Button magnetic disabled={busyId === selectedRun.id} onClick={() => controlRun(selectedRun, "publish")}>
                  审核并发布能力
                </Button>
              </div>
            )}

            <div>
              <h3 style={{ fontSize: 14, margin: "0 0 8px" }}>训练动态（最近 10 条）</h3>
              {selectedRun.events.length === 0 ? (
                <p style={{ color: "var(--muted)", fontSize: 13 }}>暂无动态</p>
              ) : (
                [...selectedRun.events].reverse().slice(0, 10).map((e) => (
                  <p key={e.id} style={{ margin: "4px 0", fontSize: 13 }}>
                    <b>{STATUS_LABEL[e.stage] || e.stage}</b> · {e.message}{" "}
                    <span style={{ color: "var(--muted)" }}>{fmt(e.createdAt)}</span>
                  </p>
                ))
              )}
            </div>

            <div>
              <h3 style={{ fontSize: 14, margin: "0 0 8px" }}>
                训练样本（有效 {selectedRun.sampleStats.valid} · 淘汰 {selectedRun.sampleStats.rejected}）
              </h3>
              {selectedRun.samples.length === 0 ? (
                <p style={{ color: "var(--muted)", fontSize: 13 }}>暂无训练样本：选一位业务员开始训练后，成交记录会作为样本出现在这里。</p>
              ) : (
                <Table<{ id: string; title: string; summary: string; label: SampleLabel; included: boolean }>
                  columns={[
                    { key: "title", label: "样本", render: (s) => <span className="cell-primary">{s.title}</span> },
                    { key: "summary", label: "摘要", render: (s) => ((s.summary || "").length > 50 ? `${s.summary.slice(0, 50)}…` : s.summary || "—") },
                    {
                      key: "label",
                      label: "标注",
                      render: (s) => (
                        <Select
                          value={s.label}
                          disabled={!canReviewSamples}
                          onChange={(e) => updateSample(selectedRun, s.id, { label: e.target.value as SampleLabel })}
                        >
                          <option value="positive">正向</option>
                          <option value="negative">负向</option>
                          <option value="neutral">中性</option>
                        </Select>
                      ),
                    },
                    {
                      key: "included",
                      label: "纳入",
                      render: (s) => (
                        <input
                          type="checkbox"
                          checked={s.included}
                          disabled={!canReviewSamples}
                          onChange={(e) => updateSample(selectedRun, s.id, { included: e.target.checked })}
                        />
                      ),
                    },
                  ]}
                  rows={selectedRun.samples.slice(0, 12)}
                />
              )}
            </div>
          </div>
        </Card>
      )}

      <AccordionSection title="已发布能力（团队打法）" summary="已发布的团队打法能力" hideCardHead><Card title="已发布能力（团队打法）">
        {distillations.loading ? (
          <Spinner />
        ) : distillations.error ? (
          <ErrorState error={distillations.error} onRetry={() => distillations.refetch()} />
        ) : published.length === 0 ? (
          <EmptyState title="暂无已发布能力" hint="训练任务审核通过并发布后，打法会出现在这里，可一键应用到智能体。" />
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {published.map((d) => {
              const activation = activations.find((a) => a.distillationId === d.id);
              const active = activation?.status === "active";
              return (
                <Card key={d.id} title={`${d.sourceUserName} · 能力 V${d.version ?? "—"}`}>
                  <div style={{ display: "grid", gap: 12 }}>
                    <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                      {MATURITY_LABEL[d.maturity || "observation"]} · {d.sampleCount || 0} 个样本 · 评测 {(d.sampleCount || 0) === 0 ? "无样本，不评分" : (d.evaluationScore ?? "—")} · {d.modelLabel} · {fmt(d.createdAt)}
                    </p>
                    <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
                      <span>客户 {d.metrics.customerCount}</span>
                      <span>线索 {d.metrics.leadCount}</span>
                      <span>进行中商机 {d.metrics.activeDealCount}</span>
                      <span>成交 {d.metrics.wonDealCount}</span>
                      <span>成交额 {fmtMoney(d.metrics.wonAmount)}</span>
                      <span>跟进 {d.metrics.followupCount}</span>
                      <span>完成待办 {d.metrics.completedTodoCount}</span>
                    </div>
                    {d.patterns.length > 0 && (
                      <div>
                        <b style={{ fontSize: 13 }}>优势模式</b>
                        <ul style={{ margin: "4px 0", fontSize: 13 }}>
                          {d.patterns.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {d.playbook.length > 0 && (
                      <div>
                        <b style={{ fontSize: 13 }}>可复制打法</b>
                        <ul style={{ margin: "4px 0", fontSize: 13 }}>
                          {d.playbook.map((s, i) => (
                            <li key={`${s.stage}-${i}`}>
                              <b>{s.stage}</b>：{s.action}
                              <span style={{ color: "var(--muted)" }}>（依据：{s.evidence}）</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {d.coachingActions.length > 0 && (
                      <div>
                        <b style={{ fontSize: 13 }}>下一步训练</b>
                        <ol style={{ margin: "4px 0", fontSize: 13 }}>
                          {d.coachingActions.map((a) => (
                            <li key={a}>{a}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      {activation && (
                        <span style={{ fontSize: 13 }}>
                          {active ? "正在应用" : "已停用"} · 应用 {activation.applicationCount} 次 · 生成待办 {activation.taskCount} 个
                          {activation.lastUsedAt ? ` · 最近 ${fmt(activation.lastUsedAt)}` : ""}
                        </span>
                      )}
                      {active && activation ? (
                        <Button variant="subtle" disabled={busyId === activation.id} onClick={() => pauseActivation(activation.id)}>
                          停用当前打法
                        </Button>
                      ) : (
                        <Button magnetic disabled={busyId === d.id} onClick={() => activateDistillation(d.id)}>
                          应用到我的智能体
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </Card></AccordionSection>

      {(distillations.data?.distillations ?? []).filter((d) => d.status === "draft").length > 0 && (
        <AccordionSection title="未发布的能力（草稿）" summary="还没发布的草稿能力" hideCardHead><Card title="未发布的能力（草稿）">
          <Table<Distillation>
            columns={[
              { key: "sourceUserName", label: "来源", render: (d) => <span className="cell-primary">{d.sourceUserName}</span> },
              { key: "version", label: "版本", render: (d) => `V${d.version ?? "—"}` },
              { key: "createdAt", label: "创建时间", render: (d) => fmt(d.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (d) => (
                  <Button magnetic disabled={busyId === d.id} onClick={() => publishDistillation(d.id)}>
                    发布团队打法
                  </Button>
                ),
              },
            ]}
            rows={(distillations.data?.distillations ?? []).filter((d) => d.status === "draft")}
          />
        </Card></AccordionSection>
      )}
    </div>
  );
}

/**
 * AI 智能体：Agent 工具目录 + 最近运行记录 + 下发任务。
 *
 * 后端没有“智能体 CRUD”接口，真实能力面是：
 * - GET /api/agent/catalog —— Agent 可调用的工具目录（工具名 / 风险等级 / 说明）
 * - GET /api/agent/runs —— 最近的 Agent 运行记录（目标 / 状态 / 进度）
 * - POST /api/agent/plan —— 下发一个自然语言任务，创建一次运行
 * 与“AI 管家”（AiSteward.tsx，自然语言对话操作 CRM）不同，这里是 Agent 本身的管理视图。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table, RefreshButton } from "../components/ui";
import { AgentDeep } from "./deep/AgentDeep";
import { AccordionGroup, AccordionSection } from "../components/Accordion";
import { NotEnabledNotice } from "../components/StatusNotice";
import { navigate } from "../router";

type AgentRisk = "read" | "draft" | "write" | "external";

interface AgentTool {
  tool: string;
  risk: AgentRisk;
  description: string;
}

type AgentRunStatus =
  | "planning"
  | "awaiting_confirmation"
  | "running"
  | "paused"
  | "waiting_user"
  | "completed"
  | "failed"
  | "cancelled";

interface AgentRun {
  id: string;
  goal: string;
  summary: string;
  status: AgentRunStatus;
  progress: number;
  currentAction: string;
  createdAt: string;
}

const RISK_LABEL: Record<AgentRisk, string> = {
  read: "只读",
  draft: "起草",
  write: "写入",
  external: "对外操作",
};

function riskTone(risk: AgentRisk): "muted" | "green" | "amber" | "rose" {
  if (risk === "read") return "muted";
  if (risk === "draft") return "green";
  if (risk === "write") return "amber";
  return "rose";
}

const RUN_STATUS_LABEL: Record<AgentRunStatus, string> = {
  planning: "规划中",
  awaiting_confirmation: "待确认",
  running: "运行中",
  paused: "已暂停",
  waiting_user: "未开通/等用户",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function runTone(status: AgentRunStatus): "muted" | "green" | "amber" | "rose" | "info" {
  if (status === "completed") return "green";
  if (status === "failed") return "rose";
  if (status === "running" || status === "planning") return "info";
  if (status === "awaiting_confirmation" || status === "waiting_user") return "amber";
  return "muted";
}

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** 工具名前缀（第一个 . 或 _ 之前）作为分组，如 customer.list -> customer。 */
function toolPrefix(tool: string): string {
  const m = tool.split(/[._]/)[0];
  return m || "其他";
}

export function AiAgent() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [goal, setGoal] = useState("");
  const [formError, setFormError] = useState("");
  const [formOk, setFormOk] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const catalog = useQuery("agent-catalog", () =>
    apiClient<{ tools: AgentTool[] }>("/api/agent/catalog"),
  );
  const runs = useQuery("agent-runs", () =>
    apiClient<{ runs: AgentRun[] }>("/api/agent/runs?limit=20"),
  );
  const modelStatus = useQuery("ai-steward-status", () => apiClient<{ configured: boolean }>("/api/ai-steward/status"), { refetchOnMount: true });
  const modelConfigured = modelStatus.data?.configured === true;

  const tools = useMemo(() => {
    const list = catalog.data?.tools ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((t) =>
      [t.tool, t.description, RISK_LABEL[t.risk] || t.risk].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [catalog.data, keyword]);

  async function refresh() {
    invalidateQueries("agent-catalog");
    invalidateQueries("agent-runs");
    await Promise.all([catalog.refetch(), runs.refetch()]);
  }

  async function runTask() {
    const text = goal.trim();
    if (text.length < 2) {
      setFormError("请填写任务目标（至少 2 个字）");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setFormError("");
    setFormOk("");
    try {
      const result = await apiClient<{ run: AgentRun }>("/api/agent/plan", {
        method: "POST",
        body: JSON.stringify({ goal: text }),
      });
      setGoal("");
      setShowForm(false);
      setFormOk(result.run?.status === "waiting_user"
        ? (result.run.summary || "任务还没有执行：请先配好 AI 模型。")
        : result.run?.status === "completed"
          ? `任务已完成：${result.run.summary || ""}`
          : `任务已下发，运行 ${result.run?.id || ""} 开始规划`);
      invalidateQueries("agent-runs");
      await runs.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "下发任务失败");
    } finally { setSubmitting(false); }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>AI 智能体</h1>
          <p>
            {catalog.data
              ? `${tools.length} 个可用工具 · ${runs.data?.runs.length ?? 0} 条最近运行`
              : "加载中"}
            · 工具目录与运行记录，任务下发后由 Agent 自行规划执行
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic disabled={!modelConfigured} title={modelConfigured ? undefined : "AI 模型未配置，先去 AI 配置页开通"} onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : modelConfigured ? "下发任务" : "未配置模型"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title="下发任务给 Agent">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              任务目标
              <textarea
                className="input"
                rows={3}
                placeholder="例如：找出 7 天没跟进的 A 级客户，逐个生成跟进待办…"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
              Agent 会先理解目标、拆解步骤再执行；涉及写操作或对外发送时需要人工确认。
            </p>
            {formError && <ErrorState error={new Error(formError)} />}
            {formOk && <p style={{ margin: 0, color: "green" }}>{formOk}</p>}
            <div>
              <Button magnetic onClick={runTask} disabled={submitting || goal.trim().length < 2} title={goal.trim().length < 2 ? "先填写任务目标（至少 2 个字）" : undefined}>
                {submitting ? "提交中…" : "开始执行"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {modelStatus.data && !modelConfigured && (
        <NotEnabledNotice title="AI 模型未配置，智能体未开通，任务还没执行。" badge="未配置">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/ai-config")}>去配置 AI 模型</button>
        </NotEnabledNotice>
      )}
      <AccordionGroup label="AI 智能体分区">
      <AccordionSection title="运行记录" summary={runs.data ? `最近 ${runs.data.runs.length} 条运行` : "加载中…"} defaultOpen>
        {runs.loading ? (
          <Spinner />
        ) : runs.error ? (
          <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
        ) : (runs.data?.runs.length ?? 0) === 0 ? (
          <EmptyState compact title="暂无运行记录" hint="点右上角“下发任务”，让 Agent 跑第一次任务。" />
        ) : (
          <Table<AgentRun>
            columns={[
              {
                key: "goal",
                label: "任务目标",
                render: (r) => (
                  <span className="cell-primary">
                    {(r.goal || "").length > 60 ? `${r.goal.slice(0, 60)}…` : r.goal || "—"}
                  </span>
                ),
              },
              { key: "status", label: "状态", render: (r) => <Badge tone={runTone(r.status)} dot>{r.status === "waiting_user" && /未开通/.test(r.summary || "") ? "未开通·未执行" : RUN_STATUS_LABEL[r.status] || r.status}</Badge> },
              {
                key: "progress",
                label: "进度",
                render: (r) => `${r.progress ?? 0}%${r.currentAction ? ` · ${r.currentAction}` : ""}`,
              },
              { key: "createdAt", label: "创建时间", render: (r) => fmt(r.createdAt) },
            ]}
            rows={runs.data?.runs ?? []}
          />
        )}
      </AccordionSection>

      <AccordionSection title="治理与深水" summary="检查点恢复、记忆、触发器、外联序列、治理与评估" hideCardHead>
        <AgentDeep />
      </AccordionSection>

      <AccordionSection title="工具目录" summary={catalog.data ? `${tools.length} 个可用工具，按前缀分组` : "加载中…"} forceOpen={keyword.trim() ? true : undefined}>
      <div className="toolbar">
        <Input
          placeholder="搜索工具名、说明…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
      </div>

        {catalog.loading ? (
          <Spinner />
        ) : catalog.error ? (
          <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />
        ) : tools.length === 0 ? (
          <EmptyState compact title="没有匹配的工具" hint="换个关键词试试，或检查后端工具目录是否为空。" />
        ) : (
          <AccordionGroup label="工具按前缀分组">
            {[...new Set(tools.map((t) => toolPrefix(t.tool)))].sort().map((prefix) => (
              <AccordionSection key={prefix} title={prefix} count={`${tools.filter((t) => toolPrefix(t.tool) === prefix).length} 个工具`} forceOpen={keyword.trim() ? true : undefined}>
                <Table<{ id: string; tool: string; risk: AgentRisk; description: string }>
                  columns={[
                    { key: "tool", label: "工具", render: (t) => <span className="cell-primary">{t.tool}</span> },
                    { key: "risk", label: "风险等级", render: (t) => <Badge tone={riskTone(t.risk)} dot>{RISK_LABEL[t.risk] || t.risk}</Badge> },
                    { key: "description", label: "说明", render: (t) => t.description || "—" },
                  ]}
                  rows={tools.filter((t) => toolPrefix(t.tool) === prefix).map((t) => ({ id: t.tool, ...t }))}
                />
              </AccordionSection>
            ))}
          </AccordionGroup>
        )}
      </AccordionSection>
      </AccordionGroup>
    </div>
  );
}

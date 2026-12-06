/**
 * 知识库训练：训练批次列表 + 知识库列表 + 新建训练 + 取消批次。
 * 批次来自 GET /api/kb/training/runs（routes/kb.ts）；
 * 知识库来自 GET /api/kb/training/knowledge-bases；
 * 新建 POST /api/kb/training/runs（语料来自知识资产，sources.text.items[].assetId）；
 * 取消 POST /api/kb/training/runs/:id/cancel。
 * 训练服务未启用时后端返回 503，本页如实展示错误。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

type KbRunStatus = "running" | "succeeded" | "partial" | "failed" | "cancelled";

interface KbTrainingRun {
  id: string;
  status: KbRunStatus;
  engine?: string;
  model?: string;
  kbId?: string;
  stats?: { segments?: number; candidates?: number; duplicates?: number; skipped?: number } | null;
  progress?: { totalSegments?: number; processedSegments?: number; stage?: string } | null;
  pendingCount?: number;
  errorMessage?: string;
  createdAt?: string;
  finishedAt?: string;
}

interface KbKnowledgeBase {
  id: string;
  name: string;
  visibility?: "owner" | "team";
  ownerName?: string;
  isOwner?: boolean;
  enabled?: boolean;
}

interface KnowledgeAsset {
  id: string;
  title?: string;
  name?: string;
  type?: string;
  status?: string;
}

const RUN_STATUS_TONE: Record<KbRunStatus, "brand" | "green" | "amber" | "rose" | "muted"> = {
  running: "brand",
  succeeded: "green",
  partial: "amber",
  failed: "rose",
  cancelled: "muted",
};
const RUN_STATUS_LABEL: Record<KbRunStatus, string> = {
  running: "运行中",
  succeeded: "成功",
  partial: "部分成功",
  failed: "失败",
  cancelled: "已取消",
};

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function KbTraining() {
  const [showForm, setShowForm] = useState(false);
  const [kbName, setKbName] = useState("");
  const [selectedAssets, setSelectedAssets] = useState<string[]>([]);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const runsQ = useQuery("kb-training-runs", () =>
    apiClient<{ runs: KbTrainingRun[] }>("/api/kb/training/runs?limit=30"),
  );
  const kbQ = useQuery("kb-training-bases", () =>
    apiClient<{ items: KbKnowledgeBase[]; enabledIds: string[] }>("/api/kb/training/knowledge-bases"),
  );
  const assetsQ = useQuery("kb-training-assets", () =>
    apiClient<{ assets: KnowledgeAsset[] }>("/api/knowledge/assets"),
  );
  const runs = runsQ.data?.runs ?? [];
  const bases = useMemo(() => kbQ.data?.items ?? [], [kbQ.data]);
  const assets = assetsQ.data?.assets ?? [];

  async function refresh() {
    invalidateQueries("kb-training");
    await Promise.all([runsQ.refetch(), kbQ.refetch()]);
  }

  async function createRun() {
    if (selectedAssets.length === 0) {
      setFormError("请至少勾选一份知识资产作为训练语料");
      return;
    }
    setFormError("");
    setFormMsg("");
    setBusyId("new");
    try {
      const result = await apiClient<{ run: KbTrainingRun }>("/api/kb/training/runs", {
        method: "POST",
        body: JSON.stringify({
          sources: { text: { items: selectedAssets.map((assetId) => ({ assetId })) } },
          ...(kbName.trim() ? { kbName: kbName.trim() } : {}),
        }),
      });
      setSelectedAssets([]);
      setKbName("");
      setShowForm(false);
      setFormMsg(`训练批次已创建：${result.run?.id || ""}`);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建训练失败");
    } finally {
      setBusyId("");
    }
  }

  async function cancelRun(id: string) {
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/kb/training/runs/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setFormMsg("训练批次已取消");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "取消失败");
    } finally {
      setBusyId("");
    }
  }

  function toggleAsset(id: string) {
    setSelectedAssets((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>知识库训练</h1>
          <p>{runsQ.data ? `${runs.length} 个训练批次` : "加载中"} · 从知识资产提炼问答，沉淀到知识库</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "新建训练"}</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      {showForm && (
        <Card title="新建训练批次">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              新知识库名称（留空则按首份语料标题新建）
              <Input placeholder="如：产品知识库" value={kbName} onChange={(e) => setKbName(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <div>
              <h4 style={{ margin: "0 0 8px" }}>选择训练语料（知识资产）</h4>
              {assetsQ.loading ? (
                <Spinner />
              ) : assetsQ.error ? (
                <ErrorState error={assetsQ.error} onRetry={() => assetsQ.refetch()} />
              ) : assets.length === 0 ? (
                <EmptyState title="没有知识资产" hint="请先在知识库上传资料，再回来新建训练。" />
              ) : (
                <div style={{ display: "grid", gap: 6, maxHeight: 240, overflow: "auto" }}>
                  {assets.map((a) => (
                    <label key={a.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                      <input type="checkbox" checked={selectedAssets.includes(a.id)} onChange={() => toggleAsset(a.id)} />
                      <span>{a.title || a.name || a.id}</span>
                      <span style={{ color: "var(--hatch-widget-muted)" }}>
                        {a.type || ""} {a.status || ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div>
              <Button onClick={createRun} disabled={busyId === "new" || selectedAssets.length === 0}>
                开始训练（{selectedAssets.length} 份语料）
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Card title="训练批次">
        {runsQ.loading ? (
          <Spinner />
        ) : runsQ.error ? (
          <ErrorState error={runsQ.error} onRetry={() => runsQ.refetch()} />
        ) : runs.length === 0 ? (
          <EmptyState title="没有训练批次" hint="点右上角“新建训练”，用知识资产发起第一次提炼。" />
        ) : (
          <Table<KbTrainingRun>
            columns={[
              { key: "id", label: "批次", render: (r) => r.id },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={RUN_STATUS_TONE[r.status] || "muted"}>{RUN_STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "model", label: "模型", render: (r) => `${r.engine || ""} ${r.model || ""}`.trim() || "—" },
              {
                key: "progress",
                label: "进度",
                render: (r) =>
                  r.progress && r.progress.totalSegments
                    ? `${r.progress.processedSegments ?? 0}/${r.progress.totalSegments} 段`
                    : r.stats
                      ? `${r.stats.candidates ?? 0} 条候选`
                      : "—",
              },
              { key: "pendingCount", label: "待确认", render: (r) => String(r.pendingCount ?? 0) },
              { key: "errorMessage", label: "备注", render: (r) => r.errorMessage || "—" },
              { key: "createdAt", label: "创建时间", render: (r) => fmt(r.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (r) =>
                  r.status === "running" ? (
                    <Button variant="danger" disabled={busyId === r.id} onClick={() => cancelRun(r.id)}>
                      取消
                    </Button>
                  ) : (
                    "—"
                  ),
              },
            ]}
            rows={runs}
          />
        )}
      </Card>

      <Card title="知识库">
        {kbQ.loading ? (
          <Spinner />
        ) : kbQ.error ? (
          <ErrorState error={kbQ.error} onRetry={() => kbQ.refetch()} />
        ) : bases.length === 0 ? (
          <EmptyState title="没有知识库" hint="训练完成后，提炼成果会沉淀为知识库。" />
        ) : (
          <Table<KbKnowledgeBase>
            columns={[
              { key: "name", label: "知识库", render: (b) => <span className="cell-primary">{b.name}</span> },
              { key: "visibility", label: "可见范围", render: (b) => (b.visibility === "team" ? "团队" : "仅自己") },
              { key: "ownerName", label: "所有者", render: (b) => b.ownerName || "—" },
              {
                key: "enabled",
                label: "出稿启用",
                render: (b) => <Badge tone={b.enabled ? "green" : "muted"}>{b.enabled ? "已启用" : "未启用"}</Badge>,
              },
            ]}
            rows={bases}
          />
        )}
      </Card>
    </div>
  );
}

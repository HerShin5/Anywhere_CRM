/**
 * 知识库训练：训练批次列表 + 知识库列表 + 新建训练 + 取消批次 + 知识库改名 / 可见范围 / 启用出稿 / 删除。
 * 批次来自 GET /api/kb/training/runs（routes/kb.ts）；
 * 知识库来自 GET /api/kb/training/knowledge-bases；
 * 新建 POST /api/kb/training/runs（语料来自知识资产，sources.text.items[].assetId）；
 * 取消 POST /api/kb/training/runs/:id/cancel；
 * 知识库改名 / 改可见范围 PATCH /api/kb/training/knowledge-bases/:id，
 * 删除 DELETE 同接口，出稿启用 PUT /api/kb/training/knowledge-bases/defaults；
 * 注意：训练批次没有删除接口（批次是任务历史记录，取消即终止），不要给批次加删除按钮。
 * 训练服务未启用时后端返回 503，本页如实展示错误。
 */
import { useMemo, useState } from "react";
import { statusLabel } from "../labels";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { confirmDialog } from "../components/Confirm";

type KbRunStatus = "running" | "succeeded" | "partial" | "failed" | "cancelled";

interface KbTrainingRun {
  id: string;
  status: KbRunStatus;
  engine?: string;
  model?: string;
  kbId?: string;
  ownerId?: string;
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

const RUN_STATUS_TONE: Record<KbRunStatus, "info" | "green" | "amber" | "rose" | "muted"> = {
  running: "info",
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
  const { user } = useAuth();
  const [showForm, setShowForm] = useState(false);
  const [kbName, setKbName] = useState("");
  const [selectedAssets, setSelectedAssets] = useState<string[]>([]);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const [editingKb, setEditingKb] = useState<KbKnowledgeBase | null>(null);
  const [kbFormName, setKbFormName] = useState("");
  const [kbFormVisibility, setKbFormVisibility] = useState<"owner" | "team">("owner");
  const kbFormDirty = useEditDirty(editingKb?.id ?? null, { kbFormName, kbFormVisibility });
  const [kbSaving, setKbSaving] = useState(false);
  // 语料千条时复选框只渲染前 50 条，搜索/只看已选过滤后再加载更多；已选独立保存不丢。
  const [assetKeyword, setAssetKeyword] = useState("");
  const [assetVisible, setAssetVisible] = useState(50);
  const [assetSelectedOnly, setAssetSelectedOnly] = useState(false);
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
  const runLabel = (r: KbTrainingRun) => {
    const idx = runs.findIndex((x) => x.id === r.id);
    const when = r.createdAt ? new Date(r.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
    return `第 ${runs.length - idx} 批${when ? ` · ${when}` : ""}`;
  };
  const bases = useMemo(() => kbQ.data?.items ?? [], [kbQ.data]);
  const enabledIds = useMemo(() => kbQ.data?.enabledIds ?? [], [kbQ.data]);
  const assets = assetsQ.data?.assets ?? [];
  const filteredAssets = useMemo(() => {
    const kw = assetKeyword.trim().toLowerCase();
    return assets.filter((a) => {
      if (assetSelectedOnly && !selectedAssets.includes(a.id)) return false;
      if (!kw) return true;
      return [a.title, a.name, a.type, a.status].some((v) => (v || "").toLowerCase().includes(kw));
    });
    // assets 每次渲染是新引用（data?.assets ?? []），用 assetsQ.data 做依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetsQ.data, assetKeyword, assetSelectedOnly, selectedAssets]);

  async function refresh() {
    invalidateQueries("kb-training");
    await Promise.all([runsQ.refetch(), kbQ.refetch()]);
  }

  // 出稿启用 = 默认知识库清单：PUT 全量 kbIds，后端保存后同步推送给插件。
  async function toggleKbEnabled(b: KbKnowledgeBase) {
    const nextIds = enabledIds.includes(b.id)
      ? enabledIds.filter((id) => id !== b.id)
      : [...enabledIds, b.id];
    setBusyId(b.id);
    setFormError("");
    setFormMsg("");
    try {
      const result = await apiClient<{ pluginPushed?: boolean }>("/api/kb/training/knowledge-bases/defaults", {
        method: "PUT",
        body: JSON.stringify({ kbIds: nextIds }),
      });
      setFormMsg(
        enabledIds.includes(b.id)
          ? "知识库已停用出稿"
          : result.pluginPushed === false
            ? "知识库已启用出稿（CRM 侧已保存，插件同步未成功）"
            : "知识库已启用出稿",
      );
      invalidateQueries("kb-training-bases");
      await kbQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "切换启用状态失败");
    } finally {
      setBusyId("");
    }
  }

  function openKbEdit(b: KbKnowledgeBase) {
    setKbFormName(b.name);
    setKbFormVisibility(b.visibility === "team" ? "team" : "owner");
    setFormError("");
    setFormMsg("");
    setEditingKb(b);
  }

  async function saveKb() {
    if (!editingKb) return;
    if (!kbFormName.trim()) {
      setFormError("知识库名称不能为空");
      return;
    }
    setKbSaving(true);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/kb/training/knowledge-bases/${encodeURIComponent(editingKb.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name: kbFormName.trim(), visibility: kbFormVisibility }),
      });
      setFormMsg("知识库已更新");
      setEditingKb(null);
      invalidateQueries("kb-training-bases");
      await kbQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setKbSaving(false);
    }
  }

  async function removeKb(b: KbKnowledgeBase) {
    if (!await confirmDialog(`确定删除知识库「${b.name}」吗？库内已发布的问答将一并下线，删除后无法恢复。`, { danger: true })) return;
    setBusyId(b.id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/kb/training/knowledge-bases/${encodeURIComponent(b.id)}`, {
        method: "DELETE",
      });
      setFormMsg("知识库已删除");
      invalidateQueries("kb-training-bases");
      await kbQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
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
      setFormMsg("训练批次已创建，正在下方列表里跑。"); void result;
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
          <RefreshButton onRefresh={async () => { await refresh(); }} />
          <Button magnetic onClick={() => { if (!showForm) { setAssetKeyword(""); setAssetVisible(50); setAssetSelectedOnly(false); } setShowForm((v) => !v); }}>{showForm ? "收起" : "新建训练"}</Button>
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
              <h4 style={{ margin: "0 0 8px" }}>选择训练语料（知识资产，已选 {selectedAssets.length} 份）</h4>
              {assetsQ.loading ? (
                <Spinner />
              ) : assetsQ.error ? (
                <ErrorState error={assetsQ.error} onRetry={() => assetsQ.refetch()} />
              ) : assets.length === 0 ? (
                <EmptyState compact title="没有知识资产" hint="请先在知识库上传资料，再回来新建训练。" />
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                    <Input placeholder="搜索语料标题…" value={assetKeyword} onChange={(e) => { setAssetKeyword(e.target.value); setAssetVisible(50); }} style={{ width: 240 }} />
                    <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                      <input type="checkbox" checked={assetSelectedOnly} onChange={(e) => { setAssetSelectedOnly(e.target.checked); setAssetVisible(50); }} />
                      只看已选
                    </label>
                    <span style={{ fontSize: 13, color: "var(--muted)" }}>匹配 {filteredAssets.length} 份，已显示 {Math.min(assetVisible, filteredAssets.length)} 份（共 {assets.length} 份）</span>
                  </div>
                  {filteredAssets.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>{assetSelectedOnly && !assetKeyword.trim() ? "还没有勾选语料，取消「只看已选」后勾选。" : "没有匹配的语料，换个关键词试试（已选的语料不会丢）。"}</p>
                  ) : (
                    <div style={{ display: "grid", gap: 6, maxHeight: 240, overflow: "auto" }}>
                      {filteredAssets.slice(0, assetVisible).map((a) => (
                        <label key={a.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, minHeight: 36, cursor: "pointer" }}>
                          <input type="checkbox" checked={selectedAssets.includes(a.id)} onChange={() => toggleAsset(a.id)} />
                          <span>{a.title || a.name || a.id}</span>
                          <span style={{ color: "var(--muted)" }}>
                            {statusLabel(a.type, "")} {statusLabel(a.status, "")}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                  {filteredAssets.length > assetVisible && (
                    <button type="button" className="kanban-col-more" onClick={() => setAssetVisible((v) => v + 50)}>加载更多（已显示 {Math.min(assetVisible, filteredAssets.length)} / 共 {filteredAssets.length} 份，还剩 {filteredAssets.length - assetVisible} 份）</button>
                  )}
                </div>
              )}
            </div>
            <div>
              <Button magnetic onClick={createRun} disabled={busyId === "new" || selectedAssets.length === 0}>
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
          <EmptyState compact title="没有训练批次" hint="点右上角“新建训练”，用知识资产发起第一次提炼；训练完成后下方会出现知识库。" />
        ) : (
          <Table<KbTrainingRun>
            pageSize={20}
            columns={[
              { key: "id", label: "批次", render: (r) => <span title={`批次编号 ${r.id}`}>{runLabel(r)}</span> },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={RUN_STATUS_TONE[r.status] || "muted"} dot>{RUN_STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "model", label: "模型", render: (r) => { const m = [r.engine, r.model].filter((v) => v && v !== "none").join(" "); return m || "未配置模型"; } },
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
                  r.status === "running" && (user?.role === "admin" || user?.role === "super_admin" || r.ownerId === user?.id) ? (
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
          <div className="empty-inline">还没有知识库——完成一次训练后，提炼成果会沉淀到这里。</div>
        ) : (
          <Table<KbKnowledgeBase>
            pageSize={20}
            columns={[
              { key: "name", label: "知识库", render: (b) => <span className="cell-primary">{b.name}<SampleBadge name={b.name} /></span> },
              { key: "visibility", label: "可见范围", render: (b) => (b.visibility === "team" ? "团队" : "仅自己") },
              { key: "ownerName", label: "所有者", render: (b) => b.ownerName || "—" },
              {
                key: "enabled",
                label: "出稿启用",
                render: (b) => {
                  const on = enabledIds.includes(b.id) || b.enabled === true;
                  return <Badge tone={on ? "green" : "muted"} dot>{on ? "已启用" : "未启用"}</Badge>;
                },
              },
              {
                key: "action",
                label: "操作",
                render: (b) => {
                  const on = enabledIds.includes(b.id) || b.enabled === true;
                  return (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      <button className="btn btn-ghost" disabled={busyId === b.id} onClick={() => toggleKbEnabled(b)}>
                        {on ? "停用" : "启用"}
                      </button>
                      {b.isOwner && <button className="btn btn-ghost" disabled={busyId === b.id} onClick={() => openKbEdit(b)}>编辑</button>}
                      {b.isOwner && <button className="btn btn-ghost" disabled={busyId === b.id} onClick={() => removeKb(b)}>删除</button>}
                    </span>
                  );
                },
              },
            ]}
            rows={bases}
          />
        )}
      </Card>

      {editingKb && (
        <Modal title={`编辑知识库：${editingKb.name}`} onClose={() => setEditingKb(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              知识库名称 *
              <Input value={kbFormName} onChange={(e) => setKbFormName(e.target.value)} placeholder="例如：产品知识库" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              可见范围
              <Select value={kbFormVisibility} onChange={(e) => setKbFormVisibility(e.target.value as "owner" | "team")}>
                <option value="owner">仅自己</option>
                <option value="team">团队</option>
              </Select>
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setEditingKb(null)}>取消</Button>
              <Button onClick={saveKb} disabled={kbSaving || !kbFormDirty}>{kbSaving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

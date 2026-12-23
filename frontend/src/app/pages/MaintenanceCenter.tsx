/**
 * 维护中心：系统状态 + 客户自动维护（守护策略）。
 *
 * 系统部分（后端 backend/src/routes/system.ts）：
 * - GET /api/health —— 服务健康 + 队列状态（无需登录）
 * - GET /api/system/database-maintenance/status —— 存储模式 / 迁移与备份开关 / 最近任务（仅管理员）
 * - GET /api/system/database-maintenance/jobs —— 备份与迁移任务列表（仅管理员）
 * - POST /api/system/database-backups/jobs —— 立即备份（仅管理员）
 * 注意：后端没有缓存清理、队列管理接口，系统卡片只展示真实有的健康 / 备份 / 任务三项。
 *
 * 客户维护部分（守护策略）：
 * - GET /api/agent/customer-maintenance —— 守护策略列表
 * - POST /api/agent/customer-maintenance/:id/run|pause|resume|cancel —— 巡检 / 暂停 / 继续 / 取消
 * - GET /api/agent/customer-maintenance/:id/findings —— 查看命中
 * - POST /api/agent/customer-maintenance —— 新建守护策略
 */
import { useMemo, useState } from "react";
import { statusLabel } from "../labels";
import { apiClient, ApiError } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Spinner, StatCard, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { SystemDeep } from "./deep/SystemDeep";

interface Health {
  ok: boolean;
  store: string;
  prospectQueue?: { mode: string; running: boolean; degraded: boolean };
}

interface MaintStatus {
  store: string;
  migration: { enabled: boolean };
  backup: { enabled: boolean; retentionDays: number; reason: string };
  dailyBackup?: {
    configured: boolean;
    completedAt: string | null;
    fileName: string | null;
    fileSize: number | null;
    retentionDays: number | null;
    schedule: string | null;
    error: string;
  };
  latest: { id: string; type: string; status?: string; createdAt?: string } | null;
}

interface MaintJob {
  id: string;
  type: "backup" | "migration";
  status?: string;
  createdAt?: string;
  fileName?: string;
  errorMessage?: string;
}

interface MaintenanceWatch {
  id: string;
  name: string;
  status: "active" | "paused" | "cancelled" | "error";
  rules: {
    intervalHours: number;
    inactivityDays: number;
    healthBelow: number;
    grades: string[];
    maxTodosPerRun: number;
  };
  nextRunAt: string;
  lastRunAt: string;
  lastMatchedCount: number;
  lastCreatedCount: number;
  lastSkippedCount: number;
  totalCreatedCount: number;
  lastError: string;
}

interface MaintenanceFinding {
  priority: string;
  customerName: string;
  reason: string;
  reasonCodes: string[];
  playbookName?: string;
  playbookAction?: string;
  triggerKey?: string;
}

interface FindingsView {
  watchId: string;
  name: string;
  findings: MaintenanceFinding[];
  todos: Array<{ triggerKey?: string; done?: boolean }>;
}

const WATCH_STATUS_LABEL: Record<MaintenanceWatch["status"], string> = {
  active: "运行中",
  paused: "已暂停",
  cancelled: "已取消",
  error: "受阻",
};

function watchTone(status: MaintenanceWatch["status"]): "muted" | "green" | "amber" | "rose" {
  if (status === "active") return "green";
  if (status === "paused") return "amber";
  if (status === "error") return "rose";
  return "muted";
}

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

function isForbidden(err: Error | null): boolean {
  return err instanceof ApiError && err.status === 403;
}

export function MaintenanceCenter() {
  const [activeWatchId, setActiveWatchId] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [intervalHours, setIntervalHours] = useState("24");
  const [inactivityDays, setInactivityDays] = useState("7");
  const [healthBelow, setHealthBelow] = useState("60");
  const [grades, setGrades] = useState<string[]>(["A", "B"]);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formOk, setFormOk] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);

  const health = useQuery("maint-health", () => apiClient<Health>("/api/health"));
  const maintStatus = useQuery("db-maintenance-status", () =>
    apiClient<MaintStatus>("/api/system/database-maintenance/status"),
  );
  const maintJobs = useQuery("db-maintenance-jobs", () =>
    apiClient<{ jobs: MaintJob[] }>("/api/system/database-maintenance/jobs?limit=20"),
  );
  const watches = useQuery("maint-watches", () =>
    apiClient<{ watches: MaintenanceWatch[] }>("/api/agent/customer-maintenance?limit=100"),
  );
  const findings = useQuery(
    `maint-findings-${activeWatchId || "none"}`,
    () =>
      !activeWatchId
        ? Promise.resolve({ watchId: "", name: "", findings: [], todos: [] } as FindingsView)
        : apiClient<FindingsView>(
            `/api/agent/customer-maintenance/${encodeURIComponent(activeWatchId)}/findings?limit=50`,
          ),
  );

  const allWatches = watches.data?.watches ?? [];
  const watchList = showCancelled ? allWatches : allWatches.filter((w) => w.status !== "cancelled");
  const cancelledCount = allWatches.filter((w) => w.status === "cancelled").length;
  const latestAppBackup = (maintJobs.data?.jobs ?? []).filter((j) => j.type === "backup" && j.createdAt).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const dailyBackup = maintStatus.data?.dailyBackup;
  const backupCandidates = [
    latestAppBackup?.createdAt ? { at: latestAppBackup.createdAt, source: "应用内备份" } : null,
    dailyBackup?.completedAt ? { at: dailyBackup.completedAt, source: "每日自动备份" } : null,
  ].filter((item): item is { at: string; source: string } => Boolean(item))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const latestBackup = backupCandidates[0];
  const backupAgeDays = latestBackup ? Math.floor((Date.now() - new Date(latestBackup.at).getTime()) / 86400000) : null;
  const activeWatch = useMemo(
    () => watchList.find((w) => w.id === activeWatchId),
    [watchList, activeWatchId],
  );

  async function refreshAll() {
    invalidateQueries("maint-health");
    invalidateQueries("maint-db-status");
    invalidateQueries("maint-db-jobs");
    invalidateQueries("maint-watches");
    await Promise.all([health.refetch(), maintStatus.refetch(), maintJobs.refetch(), watches.refetch()]);
  }

  async function backupNow() {
    setFormError("");
    setFormOk("");
    try {
      const result = await apiClient<{ job: { id: string } }>("/api/system/database-backups/jobs", {
        method: "POST",
        body: "{}",
      });
      setFormOk(`备份任务已创建：${result.job?.id || ""}`);
      invalidateQueries("db-maintenance");
      await Promise.all([maintJobs.refetch(), maintStatus.refetch()]);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建备份失败");
    }
  }

  async function watchAction(watch: MaintenanceWatch, action: "run" | "pause" | "resume" | "cancel") {
    if (action === "cancel" && !await confirmDialog(`确定取消守护策略「${watch.name}」吗？取消后它不再巡检客户。`, { danger: true })) return;
    setBusyId(watch.id);
    setFormError("");
    try {
      if (action === "run") {
        const result = await apiClient<{
          findings: unknown[];
          created: unknown[];
          skippedCount: number;
        }>(`/api/agent/customer-maintenance/${encodeURIComponent(watch.id)}/run`, { method: "POST" });
        setFormOk(`巡检完成：命中 ${result.findings.length} 项，创建 ${result.created.length} 个待办，跳过 ${result.skippedCount} 项`);
      } else {
        await apiClient(`/api/agent/customer-maintenance/${encodeURIComponent(watch.id)}/${action}`, {
          method: "POST",
        });
        setFormOk(
          action === "pause" ? "守护策略已暂停" : action === "resume" ? "守护策略已继续" : "守护策略已取消",
        );
      }
      invalidateQueries("maint-watches");
      await watches.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function createWatch() {
    if (!newName.trim()) {
      setFormError("请填写守护策略名称");
      return;
    }
    setFormError("");
    setFormOk("");
    try {
      await apiClient("/api/agent/customer-maintenance", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          rules: {
            intervalHours: Number(intervalHours) || 24,
            inactivityDays: Number(inactivityDays) || 7,
            healthBelow: healthBelow.trim() === "" ? 60 : Math.max(0, Math.min(100, Number(healthBelow) || 0)),
            includeOverdueReminder: true,
            includeMissingNextAction: true,
            grades: grades.length ? grades : ["A", "B", "C", "D"],
            maxTodosPerRun: 10,
          },
        }),
      });
      setNewName("");
      setShowForm(false);
      setFormOk("守护策略已创建");
      invalidateQueries("maint-watches");
      await watches.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建失败");
    }
  }

  function toggleGrade(g: string) {
    setGrades((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  }

  const runningCount = watchList.filter((w) => w.status === "active").length;
  const lastMatched = watchList.reduce((s, w) => s + (w.lastMatchedCount || 0), 0);
  const lastCreated = watchList.reduce((s, w) => s + (w.lastCreatedCount || 0), 0);

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>维护中心</h1>
          <p>系统健康、数据库备份与客户自动维护守护策略</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refreshAll(); }} />
          <Button magnetic onClick={() => { setFormError(""); setShowForm(true); }}>新建守护策略</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formOk && <p style={{ margin: 0, color: "green" }}>{formOk}</p>}

      {/* —— 系统状态 —— */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
        <StatCard
          label="服务健康"
          value={health.loading ? "…" : health.error ? "异常" : health.data?.ok ? "正常" : "异常"}
          sub={health.data ? `存储模式：${health.data.store}` : undefined}
        />
        <StatCard
          label="获客队列"
          value={
            health.loading
              ? "…"
              : health.data?.prospectQueue
                ? health.data.prospectQueue.running
                  ? "运行中"
                  : "空闲"
                : "—"
          }
          sub={
            health.data?.prospectQueue
              ? `模式：${health.data.prospectQueue.mode}${health.data.prospectQueue.degraded ? " · 已降级" : ""}`
              : undefined
          }
        />
        <StatCard
          label="数据库备份"
          value={
            maintStatus.loading
              ? "…"
              : isForbidden(maintStatus.error)
                ? "仅管理员可见"
                : maintStatus.data?.backup.enabled
                  ? "已开启"
                  : "未开启"
          }
          sub={
            dailyBackup?.completedAt
              ? `每日自动备份 · 最近 ${fmt(dailyBackup.completedAt)} · 保留 ${dailyBackup.retentionDays ?? maintStatus.data?.backup.retentionDays ?? 7} 天`
              : maintStatus.data?.backup.enabled
                ? `保留 ${maintStatus.data.backup.retentionDays} 天`
                : maintStatus.data?.backup.reason || undefined
          }
        />
        <StatCard label="运行中的守护策略" value={String(runningCount)} sub={`上次命中 ${lastMatched} · 建待办 ${lastCreated}`} />
      </div>

      {maintStatus.data && !isForbidden(maintStatus.error) && (Boolean(dailyBackup?.error) || backupAgeDays === null || backupAgeDays >= 2) && (
        <p role="alert" style={{ margin: 0, padding: "10px 14px", borderRadius: 10, background: "var(--amber-tint, rgba(217,119,6,.12))", color: "var(--amber, #b45309)", fontSize: 13 }}>
          {dailyBackup?.error
            ? `${dailyBackup.error}，请检查每日自动备份。`
            : backupAgeDays === null
              ? "还没有成功的数据库备份记录，建议立即备份一次。"
              : `最近一次数据库备份已是 ${backupAgeDays} 天前，建议立即备份。`}
        </p>
      )}
      <PageRelationNotice links={[{ label: "数据库维护", path: "/db-maintenance" }]}>
        本页是总览：系统健康、备份状态和客户自动维护策略；备份/迁移/导入等数据库操作去「数据库维护」。
        侧边栏只留本页入口，数据库维护从这里进，路由和功能都保留。
      </PageRelationNotice>
      <Card
        title="数据库维护"
        extra={
          <Button variant="subtle" onClick={backupNow} disabled={!maintStatus.data?.backup.enabled}>
            立即备份
          </Button>
        }
      >
        {maintStatus.loading || maintJobs.loading ? (
          <Spinner />
        ) : isForbidden(maintStatus.error) || isForbidden(maintJobs.error) ? (
          <EmptyState title="仅管理员可见" hint="数据库维护状态与任务列表需要管理员权限。" />
        ) : maintStatus.error ? (
          <ErrorState error={maintStatus.error} onRetry={() => maintStatus.refetch()} />
        ) : maintJobs.error ? (
          <ErrorState error={maintJobs.error} onRetry={() => maintJobs.refetch()} />
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13 }}>
              存储模式：{maintStatus.data?.store || "—"} · 每日自动备份：
              {dailyBackup?.completedAt
                ? `${dailyBackup.schedule || "每天 03:00"}，最近 ${fmt(dailyBackup.completedAt)}${dailyBackup.fileSize ? `（${(dailyBackup.fileSize / 1024 / 1024).toFixed(1)} MB）` : ""}`
                : dailyBackup?.configured
                  ? "已配置，暂无成功记录"
                  : "未配置"}
              {" "}· 迁移导入：
              {maintStatus.data?.migration.enabled ? "已开启" : "未开启"} · 最近任务：
              {maintStatus.data?.latest
                ? `${maintStatus.data.latest.type === "backup" ? "备份" : "迁移"} · ${statusLabel(maintStatus.data.latest.status, "")} · ${fmt(maintStatus.data.latest.createdAt)}`
                : "无"}
            </p>
            {(maintJobs.data?.jobs.length ?? 0) === 0 ? (
              <EmptyState title="暂无维护任务" hint={maintStatus.data?.backup.enabled ? "点右上角“立即备份”创建一次数据库备份。" : maintStatus.data?.backup.reason || "当前环境未开启备份。"} />
            ) : (
              <Table<MaintJob>
                columns={[
                  { key: "type", label: "类型", render: (j) => <Badge tone="muted">{j.type === "backup" ? "备份" : "迁移"}</Badge> },
                  { key: "status", label: "状态", render: (j) => statusLabel(j.status, "—") },
                  { key: "fileName", label: "文件", render: (j) => j.fileName || j.id },
                  { key: "createdAt", label: "创建时间", render: (j) => fmt(j.createdAt) },
                  { key: "errorMessage", label: "备注", render: (j) => j.errorMessage || "—" },
                ]}
                rows={maintJobs.data?.jobs ?? []}
              />
            )}
          </div>
        )}
      </Card>

      {/* —— 新建守护策略（弹窗） —— */}
      {showForm && (
        <Modal title="新建守护策略" onClose={() => setShowForm(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              名称 *
              <Input placeholder="例如：A 级客户守护" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                巡检间隔（小时，1–168）
                <Input type="number" min={1} max={168} value={intervalHours} onChange={(e) => setIntervalHours(e.target.value)} style={{ width: 120 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                未跟进天数（1–365）
                <Input type="number" min={1} max={365} value={inactivityDays} onChange={(e) => setInactivityDays(e.target.value)} style={{ width: 120 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                健康度低于（0–100）
                <Input type="number" min={0} max={100} value={healthBelow} onChange={(e) => setHealthBelow(e.target.value)} style={{ width: 120 }} />
              </label>
            </div>
            <div>
              <span style={{ fontSize: 13 }}>覆盖等级：</span>
              {["A", "B", "C", "D"].map((g) => (
                <label key={g} style={{ marginLeft: 12, fontSize: 13 }}>
                  <input type="checkbox" checked={grades.includes(g)} onChange={() => toggleGrade(g)} /> {g} 级
                </label>
              ))}
            </div>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setShowForm(false)}>取消</Button>
              <Button magnetic onClick={createWatch} disabled={!newName.trim()}>
                创建守护策略
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* —— 守护策略列表 —— */}
      {cancelledCount > 0 && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
          显示已取消的守护策略（{cancelledCount} 条）
        </label>
      )}
      <Card title="客户守护策略">
        {watches.loading ? (
          <Spinner />
        ) : watches.error ? (
          <ErrorState error={watches.error} onRetry={() => watches.refetch()} />
        ) : watchList.length === 0 ? (
          <EmptyState title="还没有守护策略" hint="点右上角“新建守护策略”，让系统定时巡检长期未跟进的客户。" />
        ) : (
          <Table<MaintenanceWatch>
            columns={[
              {
                key: "name",
                label: "策略",
                render: (w) => (
                  <span className="cell-primary">
                    {w.name}
                    {w.lastError ? <span style={{ color: "var(--rose)" }}> · {w.lastError}</span> : ""}
                  </span>
                ),
              },
              {
                key: "rules",
                label: "巡检条件",
                render: (w) =>
                  `每 ${w.rules.intervalHours} 小时 · ${w.rules.inactivityDays} 天未跟进 · 健康度 < ${w.rules.healthBelow} · ${(w.rules.grades || []).join("/") || "全部等级"}`,
              },
              { key: "status", label: "状态", render: (w) => <Badge tone={watchTone(w.status)} dot>{WATCH_STATUS_LABEL[w.status] || w.status}</Badge> },
              { key: "lastMatchedCount", label: "上次命中", render: (w) => String(w.lastMatchedCount ?? 0) },
              { key: "lastCreatedCount", label: "建待办", render: (w) => String(w.lastCreatedCount ?? 0) },
              { key: "lastRunAt", label: "上次巡检", render: (w) => fmt(w.lastRunAt) },
              {
                key: "action",
                label: "操作",
                render: (w) => (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => setActiveWatchId(w.id)}>
                      查看命中
                    </Button>
                    {w.status === "active" && (
                      <Button variant="subtle" disabled={busyId === w.id} onClick={() => watchAction(w, "run")}>立即巡检</Button>
                    )}
                    {w.status === "active" ? (
                      <Button variant="subtle" disabled={busyId === w.id} onClick={() => watchAction(w, "pause")}>
                        暂停
                      </Button>
                    ) : w.status === "paused" ? (
                      <Button variant="subtle" disabled={busyId === w.id} onClick={() => watchAction(w, "resume")}>
                        继续
                      </Button>
                    ) : null}
                    {w.status !== "cancelled" && (
                      <Button variant="danger" disabled={busyId === w.id} onClick={() => watchAction(w, "cancel")}>
                        取消
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
            rows={watchList}
          />
        )}
      </Card>
      {/* 发站内信：系统管理区，仅超级管理员（本页路由+后端接口双重限制） */}
      <SystemDeep section="send" />

      <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
        守护策略创建后暂不支持修改（后端未提供修改接口）；如需调整巡检条件，请取消该策略后重新新建。取消即本页的删除操作，已取消的策略保留在列表中，不再巡检。
      </p>

      {/* —— 命中明细 —— */}
      {activeWatchId && activeWatch && (
        <Card title={`命中明细 · ${activeWatch.name}`}>
          {findings.loading ? (
            <Spinner />
          ) : findings.error ? (
            <ErrorState error={findings.error} onRetry={() => findings.refetch()} />
          ) : (findings.data?.findings.length ?? 0) === 0 ? (
            <EmptyState title="最近一次巡检没有命中客户" hint="点“立即巡检”重新扫描一次。" />
          ) : (
            <Table<MaintenanceFinding & { id: string }>
              columns={[
                { key: "priority", label: "优先级", render: (f) => f.priority },
                { key: "customerName", label: "客户", render: (f) => <span className="cell-primary">{f.customerName}</span> },
                {
                  key: "reason",
                  label: "命中原因",
                  render: (f) => (
                    <span>
                      {f.reason}
                      {(f.reasonCodes || []).length ? <span style={{ color: "var(--muted)" }}> · {f.reasonCodes.join(" · ")}</span> : ""}
                    </span>
                  ),
                },
                {
                  key: "playbookAction",
                  label: "建议动作",
                  render: (f) => (f.playbookAction ? `${f.playbookName ? `${f.playbookName}：` : ""}${f.playbookAction}` : "未匹配到打法 · 仅记录"),
                },
                {
                  key: "todo",
                  label: "状态",
                  render: (f) => {
                    const todo = (findings.data?.todos || []).find((t) => t.triggerKey && t.triggerKey === f.triggerKey);
                    return todo ? (todo.done ? "待办已完成" : "已建待办") : "已跳过";
                  },
                },
              ]}
              rows={(findings.data?.findings ?? []).map((f, i) => ({ id: f.triggerKey || `f-${i}`, ...f }))}
            />
          )}
        </Card>
      )}
    </div>
  );
}

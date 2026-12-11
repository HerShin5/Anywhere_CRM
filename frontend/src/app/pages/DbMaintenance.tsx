/**
 * 数据库维护：备份 / 迁移任务状态与最近任务。
 * 数据来自 GET /api/system/database-maintenance/status 与 /jobs（routes/system.ts）。
 * 备份创建走 POST /api/system/database-backups/jobs；仅 MySQL 模式可用。
 * 备份任务的操作：排队中 / 运行中可取消（POST /:id/cancel），已完成的可以下载（GET /:id/download），
 * 终态任务可以删除（DELETE /:id）；迁移任务没有取消 / 删除接口，本页不提供这些操作。
 * 任务记录本身是系统作业历史，没有“新建 / 编辑”任务的概念。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { SystemDeep } from "./deep/SystemDeep";
import { formatShanghaiDateTime } from "../local-date";

interface MaintenanceStatus {
  store: string;
  migration: { enabled: boolean; sourceStoredOnServer?: boolean; acceptedExtensions?: string[]; maxFileSize?: number; maxBatchRows?: number };
  backup: { enabled: boolean; retentionDays?: number; reason?: string; encryption?: { configured: boolean; recipientFingerprint?: string; error?: string } };
  latest: MaintenanceJob | null;
}

interface MaintenanceJob {
  id: string;
  type: "migration" | "backup";
  status?: string;
  createdAt?: string;
  fileName?: string;
  fileSize?: number;
  encrypted?: boolean;
  encryptionRecipient?: string;
  errorMessage?: string;
  [key: string]: unknown;
}

const JOB_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  canceled: "已取消",
};

function fmtSize(bytes?: number): string {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const JOB_TYPE_LABEL: Record<string, string> = { migration: "数据迁移", backup: "数据库备份" };

export function DbMaintenance() {
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionMsg, setActionMsg] = useState("");
  const statusQ = useQuery("db-maintenance-status", () =>
    apiClient<MaintenanceStatus>("/api/system/database-maintenance/status"),
  );
  const jobsQ = useQuery("db-maintenance-jobs", () =>
    apiClient<{ jobs: MaintenanceJob[] }>("/api/system/database-maintenance/jobs?limit=40"),
  );
  const jobs = useMemo(
    () =>
      (jobsQ.data?.jobs ?? []).map((j, i) => ({
        ...j,
        id: j.id || `${j.type || "job"}-${j.createdAt || i}`,
      })),
    [jobsQ.data],
  );
  const status = statusQ.data;
  const loading = statusQ.loading || jobsQ.loading;
  const error = statusQ.error || jobsQ.error;

  async function refresh() {
    invalidateQueries("db-maintenance");
    await Promise.all([statusQ.refetch(), jobsQ.refetch()]);
  }

  async function createBackup() {
    setBusy(true);
    setActionError("");
    setActionMsg("");
    try {
      await apiClient("/api/system/database-backups/jobs", { method: "POST", body: JSON.stringify({}) });
      setActionMsg("备份任务已创建");
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "创建备份失败");
    } finally {
      setBusy(false);
    }
  }

  // 备份任务：排队中 / 运行中可以取消；已完成 / 失败 / 已取消的可以删除文件记录；
  // 已完成的备份可以直接下载。迁移任务没有取消 / 删除接口，本页不提供。
  async function cancelBackup(job: MaintenanceJob) {
    setBusyId(job.id);
    setActionError("");
    setActionMsg("");
    try {
      await apiClient(`/api/system/database-backups/jobs/${encodeURIComponent(job.id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setActionMsg("备份任务已取消");
      invalidateQueries("db-maintenance-jobs");
      await jobsQ.refetch();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "取消备份失败");
    } finally {
      setBusyId("");
    }
  }

  async function downloadBackup(job: MaintenanceJob) {
    if (!await confirmDialog(`确定下载备份「${job.fileName || job.id}」吗？备份里包含整库数据，请妥善保管，不要外发。`, { danger: true })) return;
    window.location.assign(`/api/system/database-backups/jobs/${encodeURIComponent(job.id)}/download`);
  }

  async function removeBackup(job: MaintenanceJob) {
    if (!await confirmDialog(`确定删除备份「${job.fileName || job.id}」吗？备份文件将一并删除，删除后无法恢复。`, { danger: true })) return;
    setBusyId(job.id);
    setActionError("");
    setActionMsg("");
    try {
      await apiClient(`/api/system/database-backups/jobs/${encodeURIComponent(job.id)}`, {
        method: "DELETE",
      });
      setActionMsg("备份已删除");
      invalidateQueries("db-maintenance-jobs");
      await jobsQ.refetch();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "删除备份失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>数据库维护</h1>
          <p>
            {status ? `存储模式：${status.store === "mysql" ? "MySQL" : status.store}` : "加载中"} · 备份与迁移任务状态
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={createBackup} disabled={busy || !status?.backup.enabled}>
            新建备份
          </Button>
        </div>
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}
      {actionMsg && (
        <Card>
          <span>{actionMsg}</span>
        </Card>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        <Card title="备份">
          {statusQ.loading ? (
            <Spinner />
          ) : (
            <>
              <p>
                <Badge tone={status?.backup.enabled ? "green" : "muted"} dot>
                  {status?.backup.enabled ? "已启用" : "未启用"}
                </Badge>
              </p>
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                {status?.backup.enabled
                  ? `保留 ${status.backup.retentionDays ?? "—"} 天`
                  : status?.backup.reason || "当前模式不支持本地备份"}
              </p>
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                {status?.backup.encryption?.error
                  ? `加密公钥配置错误，备份会失败（不退明文）：${status.backup.encryption.error}`
                  : status?.backup.encryption?.configured
                    ? `新备份 GPG 加密（.sql.gz.gpg），指纹 ${status.backup.encryption.recipientFingerprint || "—"}`
                    : "新备份未加密（明文 .sql.gz），未配置备份加密公钥"}
              </p>
            </>
          )}
        </Card>
        <Card title="数据迁移">
          {statusQ.loading ? (
            <Spinner />
          ) : (
            <>
              <p>
                <Badge tone={status?.migration.enabled ? "green" : "muted"} dot>
                  {status?.migration.enabled ? "已启用" : "未启用"}
                </Badge>
              </p>
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                仅支持 {(status?.migration.acceptedExtensions || []).join("、") || "—"} 文件
                {status?.migration.maxFileSize ? `，单文件上限 ${fmtSize(status.migration.maxFileSize)}` : ""}
              </p>
            </>
          )}
        </Card>
        <Card title="最近任务">
          {statusQ.loading ? (
            <Spinner />
          ) : status?.latest ? (
            <>
              <p>
                <Badge tone="muted">{JOB_TYPE_LABEL[status.latest.type] || status.latest.type}</Badge>{" "}
                {JOB_STATUS_LABEL[status.latest.status || ""] || status.latest.status || "—"}
              </p>
              <p style={{ color: "var(--muted)", fontSize: 13 }}>{formatShanghaiDateTime(status.latest.createdAt)}（上海时间）</p>
            </>
          ) : (
            <p style={{ color: "var(--muted)", fontSize: 13 }}>暂无任务</p>
          )}
        </Card>
      </div>

      {!status?.backup.enabled && !status?.migration.enabled && status && (
        <Card>
          <EmptyState
            title="当前不是 MySQL 持久化模式"
            hint="备份与迁移只在 MySQL 模式下可用；内存模式下任务列表为空是正常现象。"
          />
        </Card>
      )}

      <Card title="任务记录">
        {loading ? (
          <Spinner />
        ) : error ? (
          <ErrorState error={error} onRetry={() => refresh()} />
        ) : jobs.length === 0 ? (
          <EmptyState title="没有维护任务" hint={status?.backup.enabled ? "点右上角“新建备份”创建一次数据库备份。" : status?.backup.reason || "当前环境未开启备份。"} />
        ) : (
          <Table<MaintenanceJob>
            columns={[
              { key: "type", label: "类型", render: (j) => <Badge tone="muted">{JOB_TYPE_LABEL[j.type] || j.type}</Badge> },
              { key: "status", label: "状态", render: (j) => JOB_STATUS_LABEL[j.status || ""] || j.status || "—" },
              { key: "fileName", label: "文件", render: (j) => j.fileName || "—" },
              { key: "fileSize", label: "大小", render: (j) => fmtSize(j.fileSize) },
              { key: "encrypted", label: "加密", render: (j) => j.type !== "backup" ? "—" : j.encrypted ? <Badge tone="green">GPG 加密</Badge> : <Badge tone="amber">未加密</Badge> },
              { key: "createdAt", label: "创建时间（上海）", render: (j) => formatShanghaiDateTime(j.createdAt) },
              { key: "errorMessage", label: "备注", render: (j) => j.errorMessage || "—" },
              {
                key: "action",
                label: "操作",
                render: (j) => {
                  if (j.type !== "backup") return "—";
                  const cancellable = j.status === "queued" || j.status === "running";
                  return (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      {j.status === "completed" && (
                        <button className="btn btn-ghost" onClick={() => downloadBackup(j)}>
                          下载
                        </button>
                      )}
                      {cancellable && (
                        <button className="btn btn-ghost" disabled={busyId === j.id} onClick={() => cancelBackup(j)}>
                          取消
                        </button>
                      )}
                      {!cancellable && (
                        <button className="btn btn-ghost" disabled={busyId === j.id} onClick={() => removeBackup(j)}>
                          删除
                        </button>
                      )}
                    </span>
                  );
                },
              },
            ]}
            rows={jobs}
          />
        )}
      </Card>
      <SystemDeep section="updates" />
      <SystemDeep section="db-import" />
    </div>
  );
}

/**
 * 数据库维护：备份 / 迁移任务状态与最近任务。
 * 数据来自 GET /api/system/database-maintenance/status 与 /jobs（routes/system.ts）。
 * 备份创建走 POST /api/system/database-backups/jobs；仅 MySQL 模式可用。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner, Table } from "../components/ui";

interface MaintenanceStatus {
  store: string;
  migration: { enabled: boolean; sourceStoredOnServer?: boolean; acceptedExtensions?: string[]; maxFileSize?: number; maxBatchRows?: number };
  backup: { enabled: boolean; retentionDays?: number; reason?: string };
  latest: MaintenanceJob | null;
}

interface MaintenanceJob {
  id: string;
  type: "migration" | "backup";
  status?: string;
  createdAt?: string;
  fileName?: string;
  fileSize?: number;
  errorMessage?: string;
  [key: string]: unknown;
}

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

function fmtSize(bytes?: number): string {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const JOB_TYPE_LABEL: Record<string, string> = { migration: "数据迁移", backup: "数据库备份" };

export function DbMaintenance() {
  const [busy, setBusy] = useState(false);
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
          <Button onClick={createBackup} disabled={busy || !status?.backup.enabled}>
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
                <Badge tone={status?.backup.enabled ? "green" : "muted"}>
                  {status?.backup.enabled ? "已启用" : "未启用"}
                </Badge>
              </p>
              <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>
                {status?.backup.enabled
                  ? `保留 ${status.backup.retentionDays ?? "—"} 天`
                  : status?.backup.reason || "当前模式不支持本地备份"}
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
                <Badge tone={status?.migration.enabled ? "green" : "muted"}>
                  {status?.migration.enabled ? "已启用" : "未启用"}
                </Badge>
              </p>
              <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>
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
                <Badge tone="brand">{JOB_TYPE_LABEL[status.latest.type] || status.latest.type}</Badge>{" "}
                {status.latest.status || "—"}
              </p>
              <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>{fmt(status.latest.createdAt)}</p>
            </>
          ) : (
            <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>暂无任务</p>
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
          <EmptyState title="没有维护任务" hint="点右上角“新建备份”创建一次数据库备份。" />
        ) : (
          <Table<MaintenanceJob>
            columns={[
              { key: "type", label: "类型", render: (j) => <Badge tone="muted">{JOB_TYPE_LABEL[j.type] || j.type}</Badge> },
              { key: "status", label: "状态", render: (j) => j.status || "—" },
              { key: "fileName", label: "文件", render: (j) => j.fileName || "—" },
              { key: "fileSize", label: "大小", render: (j) => fmtSize(j.fileSize) },
              { key: "createdAt", label: "创建时间", render: (j) => fmt(j.createdAt) },
              { key: "errorMessage", label: "备注", render: (j) => j.errorMessage || "—" },
            ]}
            rows={jobs}
          />
        )}
      </Card>
    </div>
  );
}

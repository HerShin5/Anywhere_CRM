/**
 * 权限审计：权限变更审计事件列表 + 角色权限矩阵总览。
 * 审计事件来自 GET /api/v1/access-audit-events（routes/iam.ts）；
 * 矩阵来自 GET /api/access-control/overview（roles / permissions）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

interface AuditEvent {
  id: string;
  actorName?: string;
  actorId?: string;
  action?: string;
  targetType?: string;
  targetName?: string;
  targetId?: string;
  reason?: string;
  createdAt?: string;
  [key: string]: unknown;
}

interface OverviewRole {
  id: string;
  name: string;
  code?: string;
  memberCount?: number;
  permissionCount?: number;
  moduleCount?: number;
}

interface OverviewPermission {
  code: string;
  name: string;
  module: string;
  grants: Record<string, string>;
}

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function PermissionAudit() {
  const [keyword, setKeyword] = useState("");
  const auditQ = useQuery("permission-audit-events", () =>
    apiClient<{ events: AuditEvent[] }>("/api/v1/access-audit-events?limit=100"),
  );
  const overviewQ = useQuery("permission-audit-overview", () =>
    apiClient<{ roles: OverviewRole[]; permissions: OverviewPermission[] }>("/api/access-control/overview"),
  );
  const events = useMemo(() => {
    const list = auditQ.data?.events ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((e) =>
      [e.actorName, e.action, e.targetType, e.targetName, e.reason]
        .some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [auditQ.data, keyword]);
  const roles = overviewQ.data?.roles ?? [];
  const permissions = overviewQ.data?.permissions ?? [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>权限审计</h1>
          <p>
            {auditQ.data ? `${events.length} 条审计事件` : "加载中"} · 权限变更留痕与角色权限矩阵
          </p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            auditQ.refetch();
            overviewQ.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <Card title="角色权限矩阵">
        {overviewQ.loading ? (
          <Spinner />
        ) : overviewQ.error ? (
          <ErrorState error={overviewQ.error} onRetry={() => overviewQ.refetch()} />
        ) : roles.length === 0 ? (
          <EmptyState title="没有角色数据" hint="权限总览接口暂无返回。" />
        ) : (
          <Table<OverviewRole>
            columns={[
              { key: "name", label: "角色", render: (r) => <span className="cell-primary">{r.name}</span> },
              { key: "code", label: "编码", render: (r) => r.code || "—" },
              { key: "memberCount", label: "成员", render: (r) => String(r.memberCount ?? 0) },
              { key: "permissionCount", label: "已授权", render: (r) => String(r.permissionCount ?? 0) },
              { key: "moduleCount", label: "业务模块", render: (r) => String(r.moduleCount ?? 0) },
              {
                key: "coverage",
                label: "覆盖",
                render: (r) => {
                  const total = permissions.length || 1;
                  const granted = permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none").length;
                  return (
                    <Badge tone={granted === 0 ? "muted" : granted === total ? "green" : "amber"}>
                      {granted}/{total} 项
                    </Badge>
                  );
                },
              },
            ]}
            rows={roles}
          />
        )}
      </Card>

      <div className="toolbar">
        <Input placeholder="搜索操作人、动作、对象…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card title="审计事件">
        {auditQ.loading ? (
          <Spinner />
        ) : auditQ.error ? (
          <ErrorState error={auditQ.error} onRetry={() => auditQ.refetch()} />
        ) : events.length === 0 ? (
          <EmptyState title="没有审计事件" hint="暂无权限变更记录。" />
        ) : (
          <Table<AuditEvent>
            columns={[
              { key: "actorName", label: "操作人", render: (e) => e.actorName || e.actorId || "—" },
              { key: "action", label: "动作", render: (e) => e.action || "—" },
              { key: "targetType", label: "对象类型", render: (e) => e.targetType || "—" },
              { key: "targetName", label: "对象", render: (e) => e.targetName || e.targetId || "—" },
              { key: "reason", label: "原因", render: (e) => e.reason || "—" },
              { key: "createdAt", label: "时间", render: (e) => fmt(e.createdAt) },
            ]}
            rows={events}
          />
        )}
      </Card>
    </div>
  );
}

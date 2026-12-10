/**
 * 界面开通：按角色查看各业务模块的开通状态，一键开通 / 关闭模块。
 * 数据来自 GET /api/access-control/overview（routes/iam.ts）；
 * 开通与关闭走 PUT /api/v1/roles/:id/permissions（bindings + reason，与旧前端 access-control.ts 同源）。
 * 说明：开通 = 该模块全部权限按租户范围授权；关闭 = 全部收回为未授权。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Select, Spinner } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface OverviewRole {
  id: string;
  code?: string;
  name: string;
  description?: string;
  summary?: string;
  memberCount?: number;
  permissionCount?: number;
  moduleCount?: number;
  is_protected?: boolean;
}

interface OverviewPermission {
  code: string;
  name: string;
  module: string;
  scopeModes?: string[];
  grants: Record<string, string>;
}

interface AccessOverview {
  roles: OverviewRole[];
  permissions: OverviewPermission[];
  company?: { id: string };
}

const SCOPE_LABEL: Record<string, string> = {
  none: "未授权",
  self: "仅本人",
  org_unit: "本部门",
  org_subtree: "部门及下级",
  tenant: "全公司",
  public_pool: "公池",
};

function moduleStatus(perms: OverviewPermission[], roleId: string): "open" | "partial" | "closed" {
  if (perms.length === 0) return "closed";
  const granted = perms.filter((p) => (p.grants?.[roleId] || "none") !== "none").length;
  if (granted === 0) return "closed";
  if (granted === perms.length) return "open";
  return "partial";
}

const STATUS_LABEL: Record<string, string> = { open: "已开通", partial: "部分开通", closed: "未开通" };
const STATUS_TONE: Record<string, "green" | "amber" | "muted"> = { open: "green", partial: "amber", closed: "muted" };

export function UiAccess() {
  const [roleId, setRoleId] = useState("");
  const [busyModule, setBusyModule] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const q = useQuery("ui-access-overview", () => apiClient<AccessOverview>("/api/access-control/overview"));
  const roles = q.data?.roles ?? [];
  const permissions = q.data?.permissions ?? [];
  const selected = useMemo(
    () => roles.find((r) => r.id === roleId) || roles[0],
    [roles, roleId],
  );
  const grouped = useMemo(() => {
    const map = new Map<string, OverviewPermission[]>();
    for (const p of permissions) {
      map.set(p.module, [...(map.get(p.module) || []), p]);
    }
    return [...map.entries()];
  }, [permissions]);

  async function refresh() {
    invalidateQueries("ui-access-overview");
    await q.refetch();
  }

  async function setModule(moduleName: string, open: boolean) {
    if (!selected) return;
    const perms = grouped.find(([m]) => m === moduleName)?.[1] ?? [];
    if (!open && !await confirmDialog(`确定关闭「${moduleName}」模块吗？角色「${selected.name}」下该模块的 ${perms.length} 项权限将全部收回。`)) return;
    setBusyModule(moduleName);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/v1/roles/${encodeURIComponent(selected.id)}/permissions`, {
        method: "PUT",
        body: JSON.stringify({
          bindings: perms.map((p) => ({ permissionCode: p.code, scopeMode: open ? "tenant" : "none" })),
          reason: open ? `开通模块：${moduleName}` : `关闭模块：${moduleName}`,
        }),
      });
      setFormMsg(`${moduleName} 已${open ? "开通" : "关闭"}`);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyModule("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>界面开通</h1>
          <p>按角色开通或关闭业务模块 · 菜单显示取决于查看权限</p>
        </div>
        <Button variant="subtle" onClick={() => refresh()}>
          刷新
        </Button>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <div className="toolbar" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={{ color: "var(--muted)", fontSize: 13 }}>选择角色</span>
        <Select value={selected?.id || ""} onChange={(e) => setRoleId(e.target.value)} style={{ width: 240 }}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.is_protected ? "（系统预设）" : ""}
            </option>
          ))}
        </Select>
        {selected && (
          <span style={{ color: "var(--muted)", fontSize: 13 }}>
            {selected.memberCount ?? 0} 名成员 · {selected.permissionCount ?? 0} 项权限 · {selected.moduleCount ?? 0} 个业务模块
          </span>
        )}
      </div>

      {selected?.is_protected && (
        <Card>
          <span style={{ fontSize: 13, color: "var(--muted)" }}>
            系统预设角色的基础权限不能取消；需要完全自定义时，请先在角色管理里复制角色。
          </span>
        </Card>
      )}

      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : grouped.length === 0 ? (
        <Card>
          <EmptyState title="没有可配置的模块" hint="权限目录为空，请联系系统管理员。" />
        </Card>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12, alignItems: "start" }}>
        {grouped.map(([moduleName, perms]) => {
          const st = selected ? moduleStatus(perms, selected.id) : "closed";
          const granted = selected ? perms.filter((p) => (p.grants?.[selected.id] || "none") !== "none").length : 0;
          return (
            <Card
              key={moduleName}
              title={moduleName}
              extra={<Badge tone={STATUS_TONE[st]} dot>{STATUS_LABEL[st]}</Badge>}
            >
              <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 0 }}>
                {granted} / {perms.length} 项权限已授权
              </p>
              <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: 13 }}>
                {perms.slice(0, 5).map((p) => (
                  <li key={p.code}>
                    {p.name}{" "}
                    <span style={{ color: "var(--muted)" }}>
                      {selected ? SCOPE_LABEL[p.grants?.[selected.id] || "none"] || p.grants?.[selected.id] : "—"}
                    </span>
                  </li>
                ))}
                {perms.length > 5 && <li>还有 {perms.length - 5} 项权限…</li>}
              </ul>
              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  disabled={!selected || st === "open" || busyModule === moduleName}
                  onClick={() => setModule(moduleName, true)}
                >
                  开通模块
                </Button>
                <Button
                  variant="danger"
                  disabled={!selected || st === "closed" || busyModule === moduleName || Boolean(selected?.is_protected)}
                  onClick={() => setModule(moduleName, false)}
                >
                  关闭模块
                </Button>
              </div>
            </Card>
          );
        })}
        </div>
      )}
    </div>
  );
}

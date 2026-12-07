/**
 * 角色管理：角色列表、各角色成员数与权限数 + 新建/编辑/停用自定义角色。
 * 数据来自权限总览接口（旧前端 access-control 模块的角色页同源）。
 * 后端：GET /api/access-control/overview?page=roles（列表 + 权限目录）、
 * POST /api/v1/roles（新建）、PATCH /api/v1/roles/:id（改名/改描述）、
 * PUT /api/v1/roles/:id/permissions（替换权限绑定）、
 * POST /api/v1/roles/:id/disable（停用）。
 * 注意：后端暂无真正删除角色的接口，「删除」改为停用角色（见 remove）；
 * 角色写入接口只在 MySQL 持久化模式可用，内存模式下后端返回 503；
 * 系统预设角色（id 以 legacy_ 开头）不可编辑/删除，只能在界面开通页调整权限。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface RoleOverview {
  id: string;
  code?: string;
  name: string;
  summary?: string;
  description?: string;
  memberCount?: number;
  permissionCount?: number;
  moduleCount?: number;
  status?: string;
  source?: string;
}

interface OverviewPermission {
  code: string;
  module: string;
  name: string;
  grants?: Record<string, string>;
}

interface FormState {
  name: string;
  code: string;
  description: string;
  permissions: string[];
}

const EMPTY_FORM: FormState = {
  name: "",
  code: "",
  description: "",
  permissions: [],
};

const isLegacyRole = (r: RoleOverview) => r.id.startsWith("legacy_") || r.source === "legacy_policy";

export function Roles() {
  const toast = useToast();
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<RoleOverview | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const q = useQuery("roles", () =>
    apiClient<{ roles: RoleOverview[]; permissions: OverviewPermission[] }>("/api/access-control/overview?page=roles"),
  );
  const roles = q.data?.roles ?? [];
  const permissions = q.data?.permissions ?? [];
  const groupedPermissions = useMemo(() => {
    const map = new Map<string, OverviewPermission[]>();
    for (const p of permissions) {
      map.set(p.module, [...(map.get(p.module) || []), p]);
    }
    return [...map.entries()];
  }, [permissions]);
  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return roles;
    return roles.filter((r) =>
      [r.name, r.code, r.summary, r.description].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [roles, keyword]);

  const isAdmin = user && ["admin", "super_admin"].includes(user.role);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (r: RoleOverview) => {
    const granted = permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none").map((p) => p.code);
    setForm({
      name: r.name,
      code: r.code || "",
      description: r.description || r.summary || "",
      permissions: granted,
    });
    setSaveError(null);
    setEditing(r);
  };

  const togglePermission = (code: string) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(code)
        ? prev.permissions.filter((c) => c !== code)
        : [...prev.permissions, code],
    }));
  };

  async function applyPermissions(roleId: string, codes: string[]) {
    await apiClient(`/api/v1/roles/${encodeURIComponent(roleId)}/permissions`, {
      method: "PUT",
      body: JSON.stringify({
        bindings: codes.map((permissionCode) => ({ permissionCode, scopeMode: "tenant" })),
        reason: editing ? `编辑角色权限：${form.name}` : `新建角色权限：${form.name}`,
      }),
    });
  }

  // 新建角色接口的返回体不保证带 id：先从返回里找，找不到就刷新列表按名字找，
  // 还找不到就如实提示用户去界面开通页配权限，而不是假装配好了。
  async function findCreatedRoleId(name: string): Promise<string | null> {
    await q.refetch();
    const found = (q.data?.roles ?? []).find((r) => r.name === name && !isLegacyRole(r));
    return found?.id || null;
  }

  const save = async () => {
    if (!form.name.trim()) {
      setSaveError("角色名必填。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (showCreate) {
        const result = await apiClient<{ role?: { id?: string }; data?: { id?: string }; id?: string }>(
          "/api/v1/roles",
          {
            method: "POST",
            body: JSON.stringify({
              name: form.name.trim(),
              code: form.code.trim() || undefined,
              description: form.description.trim(),
            }),
          },
        );
        const createdId = result?.role?.id || result?.data?.id || result?.id || (await findCreatedRoleId(form.name.trim()));
        if (form.permissions.length > 0) {
          if (createdId) {
            await applyPermissions(createdId, form.permissions);
          } else {
            setSaveError("角色已创建，但没拿到新角色的 id，未能自动配权限——请到「界面开通」页为该角色配置权限。");
            invalidateQueries("roles");
            await q.refetch();
            return;
          }
        }
      } else if (editing) {
        await apiClient(`/api/v1/roles/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ name: form.name.trim(), description: form.description.trim() }),
        });
        await applyPermissions(editing.id, form.permissions);
      }
      invalidateQueries("roles");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // 后端暂无 DELETE /api/v1/roles/:id：删除改为停用角色，并明确告诉用户。
  const remove = async (r: RoleOverview) => {
    if (r.memberCount && r.memberCount > 0) {
      toast.error(`角色「${r.name}」下还有 ${r.memberCount} 名成员，请先把成员移到其他角色再停用。`);
      return;
    }
    if (!await confirmDialog(`后端暂无删除角色的接口，确定停用角色「${r.name}」吗？停用后该角色不再可分配给新成员。`, { danger: true })) return;
    setBusyId(r.id);
    setActionError("");
    try {
      await apiClient(`/api/v1/roles/${encodeURIComponent(r.id)}/disable`, {
        method: "POST",
        body: JSON.stringify({ reason: `停用角色：${r.name}` }),
      });
      invalidateQueries("roles");
      await q.refetch();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "停用失败");
    } finally {
      setBusyId("");
    }
  };

  if (!isAdmin) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>角色管理</h1>
            <p>角色与权限配置</p>
          </div>
        </div>
        <Card>
          <EmptyState title="只有管理员可以查看角色管理" hint="请联系公司管理员。" />
        </Card>
      </div>
    );
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>角色管理</h1>
          <p>{q.data ? `${rows.length} 个角色` : "加载中"} · 角色决定成员能看、能改哪些数据</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("roles");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button onClick={openCreate}>新建角色</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索角色名…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有角色" hint="点右上角「新建角色」，先建一个自定义角色试试。" />
        ) : (
          <Table<RoleOverview>
            columns={[
              { key: "name", label: "角色名", render: (r) => <span className="cell-primary">{r.name}</span> },
              { key: "code", label: "角色代码", render: (r) => r.code || "—" },
              { key: "memberCount", label: "成员数", render: (r) => `${r.memberCount ?? 0} 人` },
              {
                key: "permissionCount",
                label: "权限数",
                render: (r) => `${r.permissionCount ?? 0} 项${r.moduleCount ? ` · ${r.moduleCount} 个模块` : ""}`,
              },
              { key: "summary", label: "权限摘要", render: (r) => r.summary || r.description || "—" },
              {
                key: "status",
                label: "状态",
                render: (r) =>
                  r.status ? (
                    <Badge tone={r.status === "active" ? "green" : "muted"}>
                      {r.status === "active" ? "启用" : r.status}
                    </Badge>
                  ) : (
                    <Badge tone="green">启用</Badge>
                  ),
              },
              {
                key: "actions",
                label: "操作",
                render: (r) =>
                  isLegacyRole(r) ? (
                    <span style={{ fontSize: 12, color: "var(--muted)" }} title="系统预设角色不可编辑/删除，权限请到界面开通页调整">
                      系统预设
                    </span>
                  ) : (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => openEdit(r)}>编辑</button>
                      <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => remove(r)}>删除</button>
                    </span>
                  ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建角色" : `编辑角色：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              角色名 *
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：客服专员" />
            </label>
            {showCreate && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                角色代码（选填，留空自动生成）
                <Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="例如：support" />
              </label>
            )}
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              描述
              <Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="这个角色是干什么的…" />
            </label>
            <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
              <span style={{ fontWeight: 600 }}>权限（勾选后按全公司范围授权）</span>
              {groupedPermissions.length === 0 ? (
                <span style={{ color: "var(--muted)" }}>权限目录尚未加载，角色可先建好，权限稍后到「界面开通」页配置。</span>
              ) : (
                groupedPermissions.map(([moduleName, perms]) => (
                  <div key={moduleName} style={{ display: "grid", gap: 4 }}>
                    <span style={{ fontSize: 12, color: "var(--muted)" }}>{moduleName}</span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                      {perms.map((p) => (
                        <label key={p.code} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={form.permissions.includes(p.code)}
                            onChange={() => togglePermission(p.code)}
                          />
                          {p.name || p.code}
                        </label>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

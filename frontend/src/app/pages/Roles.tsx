/**
 * 角色管理：角色列表、各角色成员数与权限数 + 新建/编辑/停用自定义角色。
 * 数据来自权限总览接口（旧前端 access-control 模块的角色页同源）。
 * 后端：GET /api/access-control/overview?page=roles（列表 + 权限目录）、
 * POST /api/v1/roles（新建）、PATCH /api/v1/roles/:id（改名/改描述）、
 * PUT /api/v1/roles/:id/permissions（替换权限绑定）、
 * POST /api/v1/roles/:id/disable（停用）。
 * 注意：后端暂无真正删除角色的接口，按钮就叫「停用角色」，不写删除；
 * 角色写入接口只在 MySQL 持久化模式可用，内存模式下后端返回 503；
 * 系统预设角色（id 以 legacy_ 开头）不可编辑/停用，只能在界面开通页调整权限。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Spinner, Table, RefreshButton, formSnapshot, isFormDirty } from "../components/ui";
import { PermissionModule } from "../components/PermissionModule";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { roleLabel, roleScopeLabel, statusLabel } from "../labels";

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
  /** 该权限允许的数据范围（后端总览 scopeModes）；配权限时只能从这里选，乱给 tenant 会被后端整单拒绝。 */
  scopeModes?: string[];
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
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  // 权限嵌套折叠（改版 V2 第 5 批）：21 个模块默认收起，点模块头展开/收起；
  // 打开编辑弹窗时含已选权限的模块自动展开，新建时全收起。
  const [openModules, setOpenModules] = useState<Set<string>>(new Set());
  const [permSearch, setPermSearch] = useState("");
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
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setSaveError(null);
    setOpenModules(new Set());
    setPermSearch("");
    setShowCreate(true);
  };

  const openEdit = (r: RoleOverview) => {
    const granted = permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none").map((p) => p.code);
    const initialForm: FormState = {
      name: r.name,
      code: r.code || "",
      description: r.description || r.summary || "",
      permissions: granted,
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    // 含已选权限的模块自动展开，否则已选了什么都看不见
    setOpenModules(new Set(permissions.filter((p) => granted.includes(p.code)).map((p) => p.module)));
    setPermSearch("");
    setEditing(r);
  };

  const toggleModule = (moduleName: string) => {
    setOpenModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleName)) next.delete(moduleName);
      else next.add(moduleName);
      return next;
    });
  };

  // 模块头全选框：全选了就全不选，否则把该模块缺的权限全补上
  const toggleModuleAll = (perms: OverviewPermission[]) => {
    const codes = perms.map((p) => p.code);
    const allSelected = codes.length > 0 && codes.every((c) => form.permissions.includes(c));
    setForm((prev) => ({
      ...prev,
      permissions: allSelected
        ? prev.permissions.filter((c) => !codes.includes(c))
        : [...prev.permissions, ...codes.filter((c) => !prev.permissions.includes(c))],
    }));
  };

  const expandAllModules = () => setOpenModules(new Set(groupedPermissions.map(([m]) => m)));
  const collapseAllModules = () => setOpenModules(new Set());

  // 权限搜索：按权限名（兼顾权限代码）过滤；有搜索词时含匹配项的模块自动展开
  const permKw = permSearch.trim().toLowerCase();
  const visiblePermissions = useMemo(() => {
    if (!permKw) return groupedPermissions;
    return groupedPermissions
      .map(
        ([moduleName, perms]) =>
          [
            moduleName,
            perms.filter(
              (p) => (p.name || "").toLowerCase().includes(permKw) || p.code.toLowerCase().includes(permKw),
            ),
          ] as [string, OverviewPermission[]],
      )
      .filter(([, perms]) => perms.length > 0);
  }, [groupedPermissions, permKw]);

  const togglePermission = (code: string) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(code)
        ? prev.permissions.filter((c) => c !== code)
        : [...prev.permissions, code],
    }));
  };

  // 后端 PUT permissions 逐条校验 scopeMode 必须是该权限 scopeModes 里的合法范围，
  // 有一条不合法整单拒绝 —— 此前一律给 tenant，不支持全公司范围的权限会让整批配不上。
  // 组装口径：优先 tenant（全公司）；不支持 tenant 的，编辑时保留原有合法范围
  // （免得首个合法范围比原来小、保存一次反而降权），新建用首个合法范围。
  const LEGAL_SCOPE_MODES = ["self", "org_unit", "org_subtree", "tenant", "public_pool"];
  async function applyPermissions(roleId: string, codes: string[]) {
    const byCode = new Map(permissions.map((p) => [p.code, p]));
    const bindings = codes.map((permissionCode) => {
      const perm = byCode.get(permissionCode);
      const legal = (perm?.scopeModes || []).filter((m) => LEGAL_SCOPE_MODES.includes(m));
      if (!legal.length) {
        throw new Error(`权限「${perm?.name || permissionCode}」没有可用的数据范围（总览未返回 scopeModes），未能配权限——请刷新后重试，或到「界面开通」页配置。`);
      }
      const existing = editing && editing.id === roleId ? perm?.grants?.[roleId] : undefined;
      const scopeMode = legal.includes("tenant") ? "tenant" : existing && legal.includes(existing) ? existing : legal[0];
      return { permissionCode, scopeMode };
    });
    await apiClient(`/api/v1/roles/${encodeURIComponent(roleId)}/permissions`, {
      method: "PUT",
      body: JSON.stringify({
        bindings,
        reason: editing ? `编辑角色权限：${form.name}` : `新建角色权限：${form.name}`,
      }),
    });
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
        // 后端建角色返回 data.id（新角色 id）；只认这个 id 配权限，
        // 不再刷新列表按名字猜——同名角色会把权限配到别人头上。
        const result = await apiClient<{ data?: { id?: string } }>("/api/v1/roles", {
          method: "POST",
          body: JSON.stringify({
            name: form.name.trim(),
            code: form.code.trim() || undefined,
            description: form.description.trim(),
          }),
        });
        const createdId = result?.data?.id || "";
        if (form.permissions.length > 0) {
          if (!createdId) {
            setSaveError("角色已创建，但后端没返回新角色的 id，未能自动配权限——请到「界面开通」页为该角色配置权限，不要重复新建。");
            invalidateQueries("roles");
            await q.refetch();
            return;
          }
          try {
            await applyPermissions(createdId, form.permissions);
          } catch (e) {
            setSaveError(`角色已创建，但权限没配上：${e instanceof Error ? e.message : "配权限失败"}——请到「界面开通」页为该角色补配，不要重复新建。`);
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

  // 后端暂无 DELETE /api/v1/roles/:id：这里只停用，不删除，按钮和确认框都说停用。
  const disableRole = async (r: RoleOverview) => {
    if (r.memberCount && r.memberCount > 0) {
      toast.error(`角色「${r.name}」下还有 ${r.memberCount} 名成员，请先把成员移到其他角色再停用。`);
      return;
    }
    if (!await confirmDialog(`确定停用角色「${r.name}」吗？停用后不能再分配给新成员；这不是删除，角色记录还在。`, { danger: true, confirmLabel: "停用角色" })) return;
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

  const enableRole = async (r: RoleOverview) => {
    setBusyId(r.id); setActionError("");
    try {
      await apiClient(`/api/v1/roles/${encodeURIComponent(r.id)}`, { method: "PATCH", body: JSON.stringify({ status: "active", reason: `重新启用角色：${r.name}` }) });
      toast.success(`角色「${r.name}」已重新启用`);
      invalidateQueries("roles"); await q.refetch();
    } catch (e) { setActionError(e instanceof Error ? e.message : "重新启用失败"); }
    finally { setBusyId(""); }
  };
  const deleteRole = async (r: RoleOverview) => {
    if (r.memberCount && r.memberCount > 0) { toast.error(`角色「${r.name}」下还有 ${r.memberCount} 名成员，不能删除。`); return; }
    if (!await confirmDialog(`彻底删除角色「${r.name}」？权限绑定会一起删掉，不能恢复。`, { danger: true, confirmLabel: "删除角色" })) return;
    setBusyId(r.id); setActionError("");
    try {
      await apiClient(`/api/v1/roles/${encodeURIComponent(r.id)}`, { method: "DELETE", body: JSON.stringify({ reason: `删除角色：${r.name}` }) });
      toast.success(`角色「${r.name}」已删除`);
      invalidateQueries("roles"); await q.refetch();
    } catch (e) { setActionError(e instanceof Error ? e.message : "删除失败"); }
    finally { setBusyId(""); }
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
          <p>{q.data ? (keyword.trim() ? `筛选后 ${rows.length} 个 · 共 ${roles.length} 个角色` : `${rows.length} 个角色`) : "加载中"} · 角色决定成员能看、能改哪些数据</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          <Button onClick={openCreate}>新建角色</Button>
        </div>
      </div>

      <PageRelationNotice links={[{ label: "成员授权", path: "/member-auth" }, { label: "组织架构", path: "/org" }, { label: "成员管理", path: "/members" }]}>
        本页管「角色本身有哪些权限」；给具体成员换角色去「成员授权」，看部门和上级经理去「组织架构」，
        新建/停用账号去「成员管理」。四页数据同源，不用重复维护。
      </PageRelationNotice>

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
          <ListEmptyState noun="角色" keyword={keyword} onClear={() => setKeyword("")} title="还没有角色" hint="先建一个自定义角色，再给它开功能。" action={<Button variant="subtle" onClick={openCreate}>新建角色</Button>} />
        ) : (
          <Table<RoleOverview>
            pageSize={20}
            columns={[
              { key: "name", label: "角色名", render: (r) => <span className="cell-primary">{roleLabel(r.code || r.id, r.name)}</span> },
              { key: "kind", label: "类型", render: (r) => (isLegacyRole(r) ? "系统预设" : "自定义") },
              { key: "memberCount", label: "成员数", render: (r) => `${r.memberCount ?? 0} 人` },
              {
                key: "permissionCount",
                label: "权限数（同源）",
                // 与权限审计页同源：从同一份权限目录数授权项，不用后端绑定行数
                render: (r) => {
                  const granted = permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none");
                  const modules = new Set(granted.map((p) => p.module)).size;
                  return `${granted.length}/${permissions.length} 项 · ${modules} 个模块`;
                },
              },
              { key: "summary", label: "说明", render: (r) => r.description || r.summary || roleScopeLabel(r.code || r.id) },
              {
                key: "status",
                label: "状态",
                render: (r) =>
                  r.status ? (
                    <Badge tone={r.status === "active" ? "green" : "muted"}>
                      {statusLabel(r.status)}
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
                    <span style={{ fontSize: 13, color: "var(--muted)" }} title="系统预设角色不可编辑/停用，权限请到界面开通页调整">
                      系统预设
                    </span>
                  ) : (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => openEdit(r)}>编辑</button>
                      {r.status && r.status !== "active" ? (<>
                        <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => void enableRole(r)}>重新启用</button>
                        <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => void deleteRole(r)}>删除</button>
                      </>) : (
                        <button className="btn btn-ghost" disabled={busyId === r.id} onClick={() => void disableRole(r)}>停用角色</button>
                      )}
                    </span>
                  ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建角色" : `编辑角色：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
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
              <span style={{ fontWeight: 600 }}>权限（勾选后优先按全公司范围授权，不支持全公司的按其允许范围）</span>
              {groupedPermissions.length === 0 ? (
                <span style={{ color: "var(--muted)" }}>权限目录尚未加载，角色可先建好，权限稍后到「界面开通」页配置。</span>
              ) : (
                <>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <Input
                      placeholder="搜索权限名…"
                      value={permSearch}
                      onChange={(e) => setPermSearch(e.target.value)}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={expandAllModules}>
                      全部展开
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={collapseAllModules}>
                      全部收起
                    </button>
                  </div>
                  {visiblePermissions.length === 0 ? (
                    <span style={{ color: "var(--muted)" }}>无匹配权限</span>
                  ) : (
                    visiblePermissions.map(([moduleName, perms]) => {
                      const allPerms = groupedPermissions.find(([m]) => m === moduleName)?.[1] ?? perms;
                      // 有搜索词时含匹配项的模块自动展开；无搜索词时按模块头的展开状态
                      const open = permKw ? true : openModules.has(moduleName);
                      return (
                        <PermissionModule
                          key={moduleName}
                          moduleName={moduleName}
                          perms={perms}
                          allPerms={allPerms}
                          selected={form.permissions}
                          open={open}
                          onToggle={() => toggleModule(moduleName)}
                          onToggleAll={() => toggleModuleAll(allPerms)}
                          onTogglePermission={togglePermission}
                        />
                      );
                    })
                  )}
                </>
              )}
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving || (Boolean(editing) && !isFormDirty(form, formBaseline))}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

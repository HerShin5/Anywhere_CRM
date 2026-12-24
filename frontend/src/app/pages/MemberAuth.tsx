/**
 * 成员授权：成员的角色与权限范围一览，行内可直接改角色。
 * 数据来自权限总览接口（成员 + 角色，含自定义角色）；
 * 改角色：先 PATCH /api/accounts/:id 同步基础角色（自定义角色落到业务员，
 * 免得旧角色的入口权限还留着），再 PUT /api/v1/members/:membershipId/role-assignments
 * 指派总览里的角色（自定义角色只能走这条，accounts 接口不认）。
 */
import { useMemo, useState } from "react";
import { MEMBER_ROLES, apiClient, assignMemberRole, baseRoleCode, isCustomOverviewRole } from "../api";
import type { OverviewRoleOption } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { roleLabel, roleScopeLabel, statusLabel } from "../labels";
import { AccordionGroup, AccordionSection } from "../components/Accordion";

interface OverviewMember {
  id: string;
  membershipId?: string;
  name: string;
  email: string;
  status: string;
  roleId?: string;
  roleIds?: string[];
  roleCode?: string;
  roleName?: string;
  legacyRole?: string;
  organizationUnitId?: string;
  organizationUnitName?: string;
  department?: string;
  managerId?: string;
  managerName?: string;
}

const ROLE_LABEL: Record<string, string> = {
  super_admin: "超级管理员",
  admin: "公司管理员",
  manager: "销售主管",
  sales: "业务员",
  finance: "财务",
};

/** IAM 角色代码（legacy_sales 等）归一到基础角色（api.ts baseRoleCode），自定义角色返回原代码。 */
function baseRole(code?: string): string {
  return baseRoleCode(code) || "sales";
}

const ROLE_TONE: Record<string, "green" | "amber" | "muted" | "rose" | "info"> = {
  super_admin: "rose",
  admin: "info",
  manager: "amber",
  sales: "muted",
  finance: "green",
};

/** 角色对应的数据权限范围（与后端 legacy 权限表一致）。 */
const ROLE_SCOPE: Record<string, string> = {
  super_admin: "全公司数据",
  admin: "全公司数据",
  manager: "本团队数据",
  sales: "本人数据",
  finance: "财务数据",
};

export function MemberAuth() {
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const q = useQuery("member-auth", () =>
    apiClient<{ members: OverviewMember[]; roles: OverviewRoleOption[] }>("/api/access-control/overview?page=authorization"),
  );
  const members = q.data?.members ?? [];
  // 下拉动态含自定义角色；停用的角色不给新选（当前正用着的停用角色在行内补 option 显示，不空白）。
  // 按管理线（与后端 canManageRole 同口径）：主管只指派业务员，
  // 管理员指派主管/业务员/财务，超管指派管理员及以下。
  const manageableBase = ({ manager: ["sales"], admin: ["manager", "sales", "finance"], super_admin: ["admin", "manager", "sales", "finance"] } as Record<string, string[]>)[user?.role || ""] || [];
  const roleOptions = (q.data?.roles ?? []).filter(
    (r) => r.id !== "legacy_super_admin" && baseRoleCode(r.code) !== "super_admin" && (!r.status || r.status === "active")
      && (isCustomOverviewRole(r) ? user?.role === "super_admin" : manageableBase.includes(baseRoleCode(r.code))),
  );
  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return members;
    return members.filter((m) =>
      [m.name, m.email, m.roleName, m.roleCode, m.organizationUnitName].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [members, keyword]);

  // 下拉值 = 总览角色 id（基础角色与自定义角色同列）；总览没给角色时退回基础角色清单。
  const selectedRoleId = (m: OverviewMember): string => {
    if (m.roleId) return m.roleId;
    const base = baseRole(m.roleCode);
    return roleOptions.find((r) => baseRoleCode(r.code) === base)?.id || base;
  };

  const changeRole = async (m: OverviewMember, roleId: string) => {
    if (roleId === selectedRoleId(m)) return;
    const target = roleOptions.find((r) => r.id === roleId);
    const targetLabel = target ? target.name : ROLE_LABEL[roleId] || roleId;
    const custom = target ? isCustomOverviewRole(target) : false;
    if (custom && !m.membershipId) {
      setSaveError(`「${m.name}」拿不到组织成员编号，无法指派自定义角色「${targetLabel}」——当前模式可能不支持自定义角色指派，未做任何修改。`);
      return;
    }
    const multiNote = (m.roleIds?.length || 0) > 1 ? `（他现在有 ${m.roleIds!.length} 个角色，将替换为这一个）` : "";
    if (!await confirmDialog(`把「${m.name}」的角色改为「${targetLabel}」吗？${multiNote}`)) return;
    setSavingId(m.id);
    setSaveError(null);
    // 基础角色同步值：选基础角色就同步成它；选自定义角色落到业务员，
    // 否则旧的基础角色入口权限（如管理员）还留着，自定义角色等于没生效。
    const legacyRole = custom ? "sales" : baseRole(target?.code || roleId);
    try {
      if (MEMBER_ROLES.some((r) => r.value === legacyRole) && legacyRole !== (m.legacyRole || baseRole(m.roleCode))) {
        await apiClient(`/api/accounts/${m.id}`, {
          method: "PATCH",
          body: JSON.stringify({ role: legacyRole }),
        });
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "修改角色失败");
      setSavingId(null);
      return;
    }
    try {
      // 有 membershipId 才走指派接口；内存兼容模式总览没有 membershipId/自定义角色，
      // 上面的基础角色同步即全部生效，不假装指派过。
      if (m.membershipId && target) {
        await assignMemberRole(m.membershipId, target.id, `成员授权页改角色：${m.name} → ${targetLabel}`);
      } else if (custom) {
        throw new Error("当前模式不支持自定义角色指派");
      }
      invalidateQueries("member-auth");
      invalidateQueries("members");
      invalidateQueries("org-accounts");
      invalidateQueries("profile-members");
      invalidateQueries("roles");
      await q.refetch();
    } catch (e) {
      invalidateQueries("member-auth");
      invalidateQueries("members");
      invalidateQueries("org-accounts");
      setSaveError(`基础角色已同步，但角色指派失败：${e instanceof Error ? e.message : "指派失败"}——请刷新确认「${m.name}」现在的角色，不要当已改好。`);
    } finally {
      setSavingId(null);
    }
  };

  const isAdmin = user && ["admin", "super_admin"].includes(user.role);
  if (!isAdmin) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>成员授权</h1>
            <p>成员角色与权限范围</p>
          </div>
        </div>
        <Card>
          <EmptyState title="只有管理员可以管理成员授权" hint="请联系公司管理员。" />
        </Card>
      </div>
    );
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>成员授权</h1>
          <p>
            {q.data ? keyword.trim() ? `筛选后 ${rows.length} 名 · 共 ${members.length} 名成员` : `${rows.length} 名成员` : "加载中"}
            {q.data ? ` · 待审核 ${members.filter((m) => m.status === "pending").length} 名（与成员管理/组织架构同源）` : ""}
            {" "}· 行内下拉框可直接改角色
          </p>
        </div>
        <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
      </div>

      <PageRelationNotice links={[{ label: "角色管理", path: "/roles" }, { label: "组织架构", path: "/org" }, { label: "成员管理", path: "/members" }]}>
        本页管「每个成员是什么角色、能看多大范围」；角色本身的权限去「角色管理」，
        部门和上级经理去「组织架构」设置，账号新建/批准去「成员管理」。
      </PageRelationNotice>

      <div className="toolbar">
        <Input placeholder="搜索姓名、邮箱、角色、团队…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="成员" keyword={keyword} onClear={() => setKeyword("")} title="还没有成员数据" hint="权限总览接口尚未返回成员数据；账号新建去「成员管理」。" />
        ) : (
          <AccordionGroup label="成员列表">
            {rows.map((m) => (
              <AccordionSection
                key={m.id}
                title={m.name}
                summary={`${roleLabel(m.roleCode, m.roleName)} · ${m.department || (m.organizationUnitName && m.organizationUnitName !== "未分配组织" ? m.organizationUnitName : "未设置团队（部门）")} · ${m.status === "pending" ? "待审核" : statusLabel(m.status)}`}
                forceOpen={keyword.trim() ? true : undefined}
              >
                <div style={{ display: "grid", gap: 10, padding: "4px 2px" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <Badge tone={ROLE_TONE[baseRole(m.roleCode)] || "muted"}>{roleLabel(m.roleCode, m.roleName)}</Badge>
                    <Badge tone={m.status === "active" ? "green" : m.status === "pending" ? "amber" : "muted"} dot>
                      {m.status === "pending" ? "待审核" : statusLabel(m.status)}
                    </Badge>
                    <span style={{ fontSize: 13, color: "var(--muted)" }}>
                      {ROLE_SCOPE[baseRole(m.roleCode)] || (m.roleName ? "按自定义角色权限（见「角色管理」）" : roleScopeLabel(m.roleCode))}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--muted)" }}>
                    团队（部门）：{m.department || (m.organizationUnitName && m.organizationUnitName !== "未分配组织" ? m.organizationUnitName : "未设置（去「组织架构」编辑成员设置）")}
                    {" · "}上级经理：{m.managerName || "未设置（去「组织架构」编辑成员设置）"}
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 13 }}>改角色</span>
                    <Select
                      aria-label={`改 ${m.name} 的角色`}
                      value={baseRole(m.roleCode) === "super_admin" ? "super_admin" : selectedRoleId(m)}
                      disabled={savingId === m.id || baseRole(m.roleCode) === "super_admin"}
                      onChange={(e) => void changeRole(m, e.target.value)}
                      style={{ width: 200 }}
                    >
                      {baseRole(m.roleCode) === "super_admin" && <option value="super_admin">超级管理员</option>}
                      {/* 当前角色不在可选清单（已停用的自定义角色等）时补 option 显示，不空白 */}
                      {baseRole(m.roleCode) !== "super_admin" && !roleOptions.some((r) => r.id === selectedRoleId(m)) && (
                        <option value={selectedRoleId(m)}>{roleLabel(m.roleCode, m.roleName)}（当前）</option>
                      )}
                      {roleOptions.length > 0
                        ? roleOptions.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}{isCustomOverviewRole(r) ? "（自定义）" : ""}
                            </option>
                          ))
                        : MEMBER_ROLES.filter((r) => manageableBase.includes(r.value)).map((r) => (<option key={r.value} value={r.value}>{r.label}</option>))}
                    </Select>
                    {baseRole(m.roleCode) === "super_admin" && (
                      <span style={{ color: "var(--muted)", fontSize: 13 }}>超级管理员不在此降级</span>
                    )}
                  </div>
                </div>
              </AccordionSection>
            ))}
          </AccordionGroup>
        )}
      </Card>
    </div>
  );
}

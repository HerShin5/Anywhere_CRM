/**
 * 成员授权：成员的角色与权限范围一览，行内可直接改角色。
 * 数据来自权限总览接口；改角色走现成的 PATCH /api/accounts/:id
 *（旧前端 access-control 模块的成员授权页同源）。
 */
import { useMemo, useState } from "react";
import { MEMBER_ROLES, apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { roleLabel, roleScopeLabel, statusLabel } from "../labels";
import { AccordionGroup, AccordionSection } from "../components/Accordion";

interface OverviewMember {
  id: string;
  name: string;
  email: string;
  status: string;
  roleId?: string;
  roleCode?: string;
  roleName?: string;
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

/** IAM 角色代码（legacy_sales 等）归一到可改的基础角色，否则下拉会消失只剩纯文本。 */
function baseRole(code?: string): string {
  const map: Record<string, string> = {
    legacy_admin: "admin", company_admin: "admin",
    legacy_manager: "manager", sales_manager: "manager",
    legacy_sales: "sales", sales_rep: "sales",
    legacy_finance: "finance", finance_rep: "finance",
    legacy_super_admin: "super_admin", owner: "super_admin",
  };
  return map[code || ""] || code || "sales";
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
    apiClient<{ members: OverviewMember[] }>("/api/access-control/overview?page=authorization"),
  );
  const members = q.data?.members ?? [];
  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return members;
    return members.filter((m) =>
      [m.name, m.email, m.roleName, m.roleCode, m.organizationUnitName].some((v) =>
        (v || "").toLowerCase().includes(kw),
      ),
    );
  }, [members, keyword]);

  const changeRole = async (m: OverviewMember, role: string) => {
    if (role === baseRole(m.roleCode)) return;
    if (!await confirmDialog(`把「${m.name}」的角色改为「${ROLE_LABEL[role] || role}」吗？`)) return;
    setSavingId(m.id);
    setSaveError(null);
    try {
      await apiClient(`/api/accounts/${m.id}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      invalidateQueries("member-auth");
      invalidateQueries("members");
      invalidateQueries("org-accounts");
      invalidateQueries("profile-members");
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "修改角色失败");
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
            {q.data ? `${rows.length} 名成员` : "加载中"}
            {q.data ? ` · 待审核 ${members.filter((m) => m.status === "pending").length} 名（与成员管理/组织架构同源）` : ""}
            {" "}· 行内下拉框可直接改角色
          </p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("member-auth");
            q.refetch();
          }}
        >
          刷新
        </Button>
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
          <EmptyState title="没有成员" hint="权限总览接口尚未返回成员数据。" />
        ) : (
          <AccordionGroup label="成员列表">
            {rows.map((m) => (
              <AccordionSection
                key={m.id}
                title={m.name}
                summary={`${roleLabel(m.roleCode, m.roleName)} · ${m.department || "未设置团队"} · ${m.status === "pending" ? "待审核" : statusLabel(m.status)}`}
                forceOpen={keyword.trim() ? true : undefined}
              >
                <div style={{ display: "grid", gap: 10, padding: "4px 2px" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <Badge tone={ROLE_TONE[m.roleCode || ""] || "muted"}>{roleLabel(m.roleCode, m.roleName)}</Badge>
                    <Badge tone={m.status === "active" ? "green" : m.status === "pending" ? "amber" : "muted"} dot>
                      {m.status === "pending" ? "待审核" : statusLabel(m.status)}
                    </Badge>
                    <span style={{ fontSize: 13, color: "var(--muted)" }}>{ROLE_SCOPE[m.roleCode || ""] || roleScopeLabel(m.roleCode)}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--muted)" }}>
                    团队（部门）：{m.department || (m.organizationUnitName && m.organizationUnitName !== "未分配组织" ? m.organizationUnitName : "未设置（去「组织架构」编辑成员设置）")}
                    {" · "}上级经理：{m.managerName || "未设置（去「组织架构」编辑成员设置）"}
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 13 }}>改角色</span>
                    <Select
                      aria-label={`改 ${m.name} 的角色`}
                      value={baseRole(m.roleCode)}
                      disabled={savingId === m.id || baseRole(m.roleCode) === "super_admin"}
                      onChange={(e) => void changeRole(m, e.target.value)}
                      style={{ width: 160 }}
                    >
                      {baseRole(m.roleCode) === "super_admin" && <option value="super_admin">超级管理员</option>}
                      {!MEMBER_ROLES.some((r) => r.value === baseRole(m.roleCode)) && baseRole(m.roleCode) !== "super_admin" && (
                        <option value={baseRole(m.roleCode)}>{roleLabel(m.roleCode, m.roleName)}</option>
                      )}
                      {MEMBER_ROLES.map((r) => (<option key={r.value} value={r.value}>{r.label}</option>))}
                    </Select>
                    {baseRole(m.roleCode) === "super_admin" && (
                      <span style={{ color: "var(--muted)", fontSize: 12 }}>超级管理员不在此降级</span>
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

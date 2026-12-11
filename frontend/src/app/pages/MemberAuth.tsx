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
  super_admin: "最高所有者",
  admin: "公司管理员",
  manager: "销售主管",
  sales: "业务员",
  finance: "财务",
};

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
    if (role === m.roleCode) return;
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
          <Table<OverviewMember>
            columns={[
              { key: "name", label: "成员姓名", render: (m) => <span className="cell-primary">{m.name}</span> },
              {
                key: "roleName",
                label: "角色",
                render: (m) => (
                  <Badge tone={ROLE_TONE[m.roleCode || ""] || "muted"}>{roleLabel(m.roleCode, m.roleName)}</Badge>
                ),
              },
              {
                key: "team",
                label: "团队（部门）",
                render: (m) =>
                  m.department || (m.organizationUnitName && m.organizationUnitName !== "未分配组织" ? m.organizationUnitName : "未设置（去「组织架构」编辑成员设置）"),
              },
              {
                key: "manager",
                label: "上级经理",
                render: (m) => m.managerName || "未设置（去「组织架构」编辑成员设置）",
              },
              { key: "scope", label: "权限范围", render: (m) => ROLE_SCOPE[m.roleCode || ""] || roleScopeLabel(m.roleCode) },
              {
                key: "status",
                label: "账号状态",
                render: (m) => (
                  <Badge tone={m.status === "active" ? "green" : m.status === "pending" ? "amber" : "muted"} dot>
                    {m.status === "pending" ? "待审核" : statusLabel(m.status)}
                  </Badge>
                ),
              },
              {
                key: "actions",
                label: "改角色",
                render: (m) =>
                  m.roleCode === "super_admin" || !MEMBER_ROLES.some((r) => r.value === m.roleCode) ? (
                    // 未知/自定义角色不兜底成“业务员”，避免误判误改。
                    <span style={{ color: "var(--muted)", fontSize: 13 }}>{roleLabel(m.roleCode, m.roleName)}</span>
                  ) : (
                    <Select
                      value={m.roleCode}
                      disabled={savingId === m.id}
                      onChange={(e) => void changeRole(m, e.target.value)}
                      style={{ width: 140 }}
                    >
                      {MEMBER_ROLES.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                  ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

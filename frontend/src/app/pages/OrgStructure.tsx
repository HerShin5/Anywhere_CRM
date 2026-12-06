/**
 * 组织架构：按部门分组的成员一览，含上级经理。
 * 数据来自 GET /api/accounts，前端按部门分组
 *（旧前端 access-control 模块的组织页同源）。
 */
import { useMemo, useState } from "react";
import { DEPARTMENTS, apiClient } from "../api";
import type { Member } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

const ROLE_LABEL: Record<string, string> = {
  super_admin: "最高所有者",
  admin: "公司管理员",
  manager: "销售主管",
  sales: "业务员",
};

const ROLE_TONE: Record<string, "green" | "amber" | "muted" | "rose" | "brand"> = {
  super_admin: "rose",
  admin: "brand",
  manager: "amber",
  sales: "muted",
};

export function OrgStructure() {
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const q = useQuery("org-accounts", () => apiClient<{ accounts: Member[] }>("/api/accounts"));
  const members = q.data?.accounts ?? [];
  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) map.set(m.id, m.name);
    return map;
  }, [members]);
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return members;
    return members.filter((m) =>
      [m.name, m.username, m.email, m.department].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [members, keyword]);
  const groups = useMemo(() => {
    const order = [...DEPARTMENTS, "未分配"];
    return order
      .map((dept) => ({
        dept,
        members: filtered.filter((m) => (m.department || "未分配") === dept),
      }))
      .filter((g) => g.members.length > 0);
  }, [filtered]);

  const isAdmin = user && ["admin", "super_admin"].includes(user.role);
  if (!isAdmin) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>组织架构</h1>
            <p>部门与成员、上下级关系</p>
          </div>
        </div>
        <Card>
          <EmptyState title="只有管理员可以查看组织架构" hint="请联系公司管理员。" />
        </Card>
      </div>
    );
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>组织架构</h1>
          <p>{q.data ? `${filtered.length} 名成员` : "加载中"} · 按部门分组，上级经理一目了然</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("org-accounts");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索姓名、用户名、邮箱、部门…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {q.loading ? (
        <Card>
          <Spinner />
        </Card>
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : groups.length === 0 ? (
        <Card>
          <EmptyState title="还没有成员" hint="成员管理里新增成员并填好部门后，这里会按部门显示。" />
        </Card>
      ) : (
        groups.map((g) => (
          <Card key={g.dept} title={`${g.dept} · ${g.members.length} 人`}>
            <Table<Member>
              columns={[
                { key: "name", label: "姓名", render: (m) => <span className="cell-primary">{m.name}</span> },
                {
                  key: "role",
                  label: "角色",
                  render: (m) => <Badge tone={ROLE_TONE[m.role] || "muted"}>{ROLE_LABEL[m.role] || m.role}</Badge>,
                },
                {
                  key: "managerId",
                  label: "上级经理",
                  render: (m) => (m.managerId ? nameById.get(m.managerId) || "—" : "—"),
                },
                {
                  key: "status",
                  label: "状态",
                  render: (m) => (
                    <Badge tone={m.status === "active" ? "green" : "muted"}>{m.status === "active" ? "在用" : "已停用"}</Badge>
                  ),
                },
              ]}
              rows={g.members}
            />
          </Card>
        ))
      )}
    </div>
  );
}

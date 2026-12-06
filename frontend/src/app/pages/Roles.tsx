/**
 * 角色管理：角色列表、各角色成员数与权限数。
 * 数据来自权限总览接口（旧前端 access-control 模块的角色页同源）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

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
}

export function Roles() {
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const q = useQuery("roles", () =>
    apiClient<{ roles: RoleOverview[] }>("/api/access-control/overview?page=roles"),
  );
  const roles = q.data?.roles ?? [];
  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return roles;
    return roles.filter((r) =>
      [r.name, r.code, r.summary, r.description].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [roles, keyword]);

  const isAdmin = user && ["admin", "super_admin"].includes(user.role);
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
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("roles");
            q.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索角色名…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有角色" hint="权限总览接口尚未返回角色数据。" />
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
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}

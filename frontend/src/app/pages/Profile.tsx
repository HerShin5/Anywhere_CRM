/**
 * 个人主页：当前登录账号的档案。
 *
 * 数据来自 GET /api/auth/me（姓名 / 用户名 / 邮箱 / 角色 / 部门 / 上级 / 团队），
 * 上级姓名通过 GET /api/accounts 按 managerId 查出来。
 * 本页只做查看；改姓名、改密码、设用户名都在“设置 → 我的账号”里做。
 */
import { useMemo } from "react";
import { api, type Member, type User } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, ErrorState, Spinner } from "../components/ui";

const ROLE_LABEL: Record<string, string> = {
  sales: "业务员",
  manager: "销售主管",
  admin: "公司管理员",
  super_admin: "所有者",
};

export function Profile() {
  const me = useQuery("profile-me", () => api.auth.me());
  const members = useQuery("profile-members", () => api.members.list());

  const user: User | null = me.data?.user ?? null;
  const accounts: Member[] = members.data?.accounts ?? [];
  const manager = useMemo(
    () => accounts.find((m) => m.id === user?.managerId),
    [accounts, user],
  );
  const self = useMemo(
    () => accounts.find((m) => m.id === user?.id),
    [accounts, user],
  );

  const loading = me.loading || members.loading;
  const error = me.error || members.error;

  const rows: Array<[string, string]> = user
    ? [
        ["姓名", user.name || "—"],
        ["用户名", user.username || "未设置"],
        ["邮箱", user.email || "—"],
        ["角色", ROLE_LABEL[user.role] || user.role || "—"],
        ["部门", user.department || "—"],
        ["上级经理", manager ? `${manager.name}${manager.username ? `（${manager.username}）` : ""}` : user.managerId ? "—" : "无上级"],
        ["团队", user.teamId === "all" ? "全局团队" : `${user.teamId} 组`],
        ["账号编号", user.id],
        ["账号状态", self ? (self.status === "active" ? "正常" : "已停用") : "—"],
      ]
    : [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>个人主页</h1>
          <p>当前登录账号的档案 · 改姓名、改密码请去设置页</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => { void me.refetch(); void members.refetch(); }}>
            刷新
          </Button>
          <a href="#/settings" style={{ textDecoration: "none" }}>
            <Button>去设置页编辑</Button>
          </a>
        </div>
      </div>

      <Card>
        {loading ? (
          <Spinner />
        ) : error ? (
          <ErrorState error={error} onRetry={() => { void me.refetch(); void members.refetch(); }} />
        ) : !user ? (
          <ErrorState error={new Error("未取到当前账号信息")} onRetry={() => { void me.refetch(); }} />
        ) : (
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
              <span
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: "50%",
                  background: "#be123c",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 24,
                }}
              >
                {(user.name || "?").slice(0, 1)}
              </span>
              <div>
                <div style={{ fontSize: 20, fontWeight: 600 }}>{user.name}</div>
                <div style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>
                  {ROLE_LABEL[user.role] || user.role}
                  {user.department ? ` · ${user.department}` : ""}
                  {user.teamId ? ` · ${user.teamId === "all" ? "全局团队" : `${user.teamId} 组`}` : ""}
                </div>
              </div>
              <Badge tone={self?.status === "disabled" ? "rose" : "green"}>
                {self?.status === "disabled" ? "已停用" : "账号正常"}
              </Badge>
            </div>
            <dl style={{ display: "grid", gridTemplateColumns: "120px 1fr", rowGap: 10, margin: 0 }}>
              {rows.map(([label, value]) => (
                <div key={label} style={{ display: "contents" }}>
                  <dt style={{ color: "var(--hatch-widget-muted)" }}>{label}</dt>
                  <dd style={{ margin: 0 }}>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </Card>
    </div>
  );
}

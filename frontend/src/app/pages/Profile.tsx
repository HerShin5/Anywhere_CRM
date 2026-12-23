/**
 * 个人主页：当前登录账号的档案。
 *
 * 数据来自 GET /api/auth/me（姓名 / 用户名 / 邮箱 / 角色 / 上级 / 团队），
 * 账号编号、部门不显示（2026-12-07 大哥让藏起来：编号是内部 ID，部门这页用不上）。
 * 上级姓名通过 GET /api/accounts 按 managerId 查出来。
 * 本页可直接改姓名；用户名只能在未设置时首次设置（已设置即锁定，见 PATCH /api/profile）；
 * 改密码仍在“设置 → 我的账号”里做（PATCH /api/profile/password，需验证当前密码）。
 */
import { useMemo, useState } from "react";
import { api, apiClient, type Member, type User } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, ErrorState, Input, Modal, Spinner, RefreshButton } from "../components/ui";
import { useToast } from "../components/Toast";

const ROLE_LABEL: Record<string, string> = {
  sales: "业务员",
  manager: "销售主管",
  admin: "公司管理员",
  finance: "财务",
  super_admin: "所有者",
};

export function Profile() {
  const toast = useToast();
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

  // 个人主页只依赖自己的档案（/api/auth/me）；成员列表只用来查上级姓名和
  // 账号状态，拿不到也不该整页报错（销售/财务本来就看不到成员列表）。
  const loading = me.loading;
  const error = me.error;

  // —— 编辑姓名（用户名仅在未设置时可首次设置）——
  const [showEdit, setShowEdit] = useState(false);
  const [editName, setEditName] = useState("");
  const [editUsername, setEditUsername] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const openEdit = () => {
    if (!user) return;
    setEditName(user.name || "");
    setEditUsername(user.username || "");
    setSaveError(null);
    setShowEdit(true);
  };

  const saveProfile = async () => {
    if (!user) return;
    const name = editName.trim();
    if (!name) {
      setSaveError("姓名不能为空。");
      return;
    }
    const username = editUsername.trim();
    if (!user.username && username && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(username)) {
      setSaveError("用户名 3-80 字符，只能用字母、数字、. _ -，开头须为字母或数字。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const body: { name: string; username?: string } = { name };
      if (!user.username && username) body.username = username;
      await apiClient("/api/profile", { method: "PATCH", body: JSON.stringify(body) });
      invalidateQueries("profile-me");
      toast.success("个人资料已保存");
      await me.refetch();
      setShowEdit(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const rows: Array<[string, string]> = user
    ? [
        ["姓名", user.name || "—"],
        ["用户名", user.username || "未设置"],
        ["邮箱", user.email || "—"],
        ["角色", ROLE_LABEL[user.role] || user.role || "—"],
        ["上级经理", manager ? `${manager.name}${manager.username ? `（${manager.username}）` : ""}` : user.managerId ? "—" : "无上级"],
        ["团队", user.teamId === "all" ? "全局团队" : `${user.teamId} 组`],
        // 能登录进来就说明账号是正常的；成员列表拿不到时也按正常显示。
        ["账号状态", self ? (self.status === "active" ? "正常" : "已停用") : "正常"],
      ]
    : [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>个人主页</h1>
          <p>当前登录账号的档案 · 可直接改姓名，改密码请去设置页</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await Promise.all([me.refetch(), members.refetch()]); }} />
          <Button magnetic onClick={openEdit} disabled={!user}>编辑姓名</Button>
          <a href="#/settings" style={{ textDecoration: "none" }}>
            <Button variant="subtle">去设置页改密码</Button>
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
                  background: "var(--brand)",
                  color: "var(--on-brand)",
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
                <div style={{ color: "var(--muted)", fontSize: 13 }}>
                  {ROLE_LABEL[user.role] || user.role}
                  {user.teamId ? ` · ${user.teamId === "all" ? "全局团队" : `${user.teamId} 组`}` : ""}
                </div>
              </div>
              <Badge tone={self?.status === "disabled" ? "rose" : "green"} dot>
                {self?.status === "disabled" ? "已停用" : "账号正常"}
              </Badge>
            </div>
            <dl style={{ display: "grid", gridTemplateColumns: "120px 1fr", rowGap: 10, margin: 0 }}>
              {rows.map(([label, value]) => (
                <div key={label} style={{ display: "contents" }}>
                  <dt style={{ color: "var(--muted)" }}>{label}</dt>
                  <dd style={{ margin: 0 }}>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </Card>

      {showEdit && user && (
        <Modal title="编辑个人资料" onClose={() => setShowEdit(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              姓名 *
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="真实姓名" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              用户名（登录账号）
              <Input
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
                placeholder={user.username ? "用户名一旦注册即锁定，不可修改" : "未设置，可首次设置"}
                disabled={Boolean(user.username)}
              />
              {user.username ? (
                <span style={{ fontSize: 13, color: "var(--muted)" }}>用户名一旦注册即锁定，不可修改。</span>
              ) : (
                <span style={{ fontSize: 13, color: "var(--muted)" }}>未设置用户名时可填一次，保存后即锁定；留空则不设置。</span>
              )}
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setShowEdit(false)}>取消</Button>
              <Button onClick={saveProfile} disabled={saving || (editName.trim() === (user?.name || "") && editUsername.trim() === (user?.username || ""))}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

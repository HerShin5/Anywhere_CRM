/**
 * 成员管理：新增 / 编辑销售与管理员。
 * 字段：姓名（真实姓名）、用户名（登录用，独立于姓名）、邮箱、密码（默认不显示）、
 * 角色（业务员 / 销售主管 / 公司管理员）、部门（销售 / 运营 / 财务 / 人事 / 管理层）、
 * 上级经理（主管可查看同团队成员的沟通记录）。
 * 密码只在新建/重置时输入，列表与接口永不回显明文。
 */
import { useMemo, useState } from "react";
import { DEPARTMENTS, MEMBER_ROLES, api } from "../api";
import type { Member } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

const ROLE_LABEL: Record<string, string> = {
  super_admin: "超级管理员",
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

interface FormState {
  name: string;
  username: string;
  email: string;
  password: string;
  role: string;
  department: string;
  managerId: string;
  status: "active" | "disabled" | "pending";
}

const EMPTY_FORM: FormState = {
  name: "",
  username: "",
  email: "",
  password: "",
  role: "sales",
  department: "销售",
  managerId: "",
  status: "active",
};

export function Members() {
  const toast = useToast();
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const q = useQuery("members", () => api.members.list());
  const members = q.data?.accounts ?? [];
  // 4B-2 成员审批（2026-12-08）：待审核成员单独一个分类，默认建完就是 pending。
  const [tab, setTab] = useState<"all" | "pending">("all");
  const pendingMembers = useMemo(() => members.filter((m) => m.status === "pending"), [members]);
  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) map.set(m.id, m.name);
    return map;
  }, [members]);
  // 上级经理候选：主管及以上（业务员不能当别人的上级）。
  const managers = members.filter((m) => ["manager", "admin", "super_admin"].includes(m.role) && m.status === "active");

  const rows = useMemo(() => {
    const base = tab === "pending" ? pendingMembers : members;
    const kw = keyword.trim().toLowerCase();
    if (!kw) return base;
    return base.filter((m) =>
      [m.name, m.username, m.email, m.department].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [members, pendingMembers, tab, keyword]);

  // 二开改动 2026-12-07：只有 super_admin / admin / 销售主管可以管理成员（内部添加账号），
  // 销售等其他角色看不到成员管理内容；外部人员无法注册，只能内部添加。
  const canManageMembers = user && ["super_admin", "admin", "manager"].includes(user.role);

  // 防锁死（与后端 isLastActiveAdmin 同口径）：不能停用/删除自己，
  // 也不能停用/删除/降级最后一个在用的管理员（admin/super_admin）。
  const isLastAdmin = (m: Member) =>
    m.status === "active" && (m.role === "admin" || m.role === "super_admin") &&
    !members.some((o) => o.id !== m.id && o.teamId === m.teamId && o.status === "active" && (o.role === "admin" || o.role === "super_admin"));
  const protectReason = (m: Member) =>
    m.id === user?.id ? "不能停用/删除自己" : isLastAdmin(m) ? "这是最后一个在用的管理员，不能停用/删除/降级" : "";

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (m: Member) => {
    setForm({
      name: m.name,
      username: m.username || "",
      email: m.email,
      password: "",
      role: m.role,
      department: m.department || "销售",
      managerId: m.managerId || "",
      status: m.status,
    });
    setSaveError(null);
    setEditing(m);
  };

  // 密码规则必须与后端 passwordStrengthError 一致（2026-12-07 晚放宽：只要求至少 8 位，
  // 大小写/数字/特殊字符不强制），否则前端放行、后端拒绝，用户只看到笼统的「参数格式错误」。
  const passwordError = (pw: string): string | null => {
    if (pw.length < 8) return "密码至少 8 位";
    return null;
  };

  const validate = (isCreate: boolean): string | null => {
    if (!form.name.trim()) return "姓名必填（真实姓名）。";
    if (!form.username.trim()) return "用户名必填（登录时用的账号）。";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(form.username.trim())) return "用户名 3-80 字符，只能用字母、数字、. _ -，开头须为字母或数字。";
    // 二开改动 2026-12-07：邮箱选填，填了才校验格式。
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return "邮箱格式不对。";
    if (isCreate) {
      const pwErr = passwordError(form.password);
      if (pwErr) return pwErr;
    } else if (form.password) {
      const pwErr = passwordError(form.password);
      if (pwErr) return `新密码：${pwErr}`;
    }
    return null;
  };

  const save = async () => {
    const isCreate = showCreate;
    const err = validate(isCreate);
    if (err) {
      setSaveError(err);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        name: form.name.trim(),
        username: form.username.trim(),
        email: form.email.trim(),
        role: form.role,
        managerId: form.managerId || "",
        department: form.department || "",
      };
      if (isCreate) {
        await api.members.create({ ...payload, password: form.password });
      } else if (editing) {
        await api.members.update(editing.id, { ...payload, status: form.status });
        if (form.password) await api.members.setPassword(editing.id, form.password);
      }
      invalidateQueries("members");
      // 组织架构、成员授权、个人主页用的也是成员列表（org-accounts / member-auth / profile-members），一起清掉。
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // 4B-2 成员审批（2026-12-08）：批准 pending → active；驳回直接删除账号。
  // 审批权在后端卡：super_admin 批全部，admin 只能批销售/主管（批待审核的 admin 会 403）。
  const approve = async (m: Member) => {
    try {
      await api.members.approve(m.id);
      invalidateQueries("members");
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
      toast.success(`已批准「${m.name}」，该账号现在可以登录。`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "批准失败");
    }
  };

  const reject = async (m: Member) => {
    if (!await confirmDialog(`确定驳回成员「${m.name}」吗？驳回后该账号直接删除。`, { danger: true })) return;
    try {
      await api.members.reject(m.id);
      invalidateQueries("members");
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
      toast.success(`已驳回并删除「${m.name}」。`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "驳回失败");
    }
  };

  const toggleStatus = async (m: Member) => {
    if (m.status === "active" && protectReason(m)) {
      toast.error(protectReason(m));
      return;
    }
    if (m.status === "active" && !await confirmDialog(`确定停用成员「${m.name}」吗？停用后该账号无法登录。`, { danger: true })) return;
    try {
      await api.members.update(m.id, { status: m.status === "active" ? "disabled" : "active" });
      invalidateQueries("members");
      // 组织架构、成员授权、个人主页用的也是成员列表（org-accounts / member-auth / profile-members），一起清掉。
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    }
  };

  const remove = async (m: Member) => {
    if (protectReason(m)) {
      toast.error(protectReason(m));
      return;
    }
    if (!await confirmDialog(`确定删除成员「${m.name}」吗？删除后该账号无法登录。`, { danger: true })) return;
    try {
      await api.members.remove(m.id);
      invalidateQueries("members");
      // 组织架构、成员授权、个人主页用的也是成员列表（org-accounts / member-auth / profile-members），一起清掉。
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  if (!canManageMembers) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>成员管理</h1>
            <p>新增销售、分配角色与上级经理</p>
          </div>
        </div>
        <Card>
          <EmptyState title="只有管理员和销售主管可以管理成员" hint="请联系公司管理员或销售主管添加账号；外部人员无法自行注册。" />
        </Card>
      </div>
    );
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>成员管理</h1>
          <p>{q.data ? `${rows.length} 名成员` : "加载中"} · 姓名是真实姓名，用户名是登录账号</p>
        </div>
        <Button magnetic onClick={openCreate}>新增成员</Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索姓名、用户名、邮箱、部门…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <span style={{ display: "inline-flex", gap: 8 }}>
          <button type="button" className={`btn ${tab === "all" ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab("all")}>
            全部成员（{members.length}）
          </button>
          <button type="button" className={`btn ${tab === "pending" ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab("pending")}>
            待审核（{pendingMembers.length}）
          </button>
        </span>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            title={tab === "pending" ? "暂无待审核成员" : "还没有成员"}
            hint={tab === "pending" ? "新建成员默认进入待审核，批准后才能登录。" : "点右上角「新增成员」，先加一名销售试试。"}
          />
        ) : (
          <Table
            columns={[
              { key: "name", label: "姓名" },
              { key: "username", label: "用户名", render: (m) => m.username || "—" },
              { key: "email", label: "邮箱" },
              {
                key: "role",
                label: "角色",
                render: (m) => <Badge tone={ROLE_TONE[m.role] || "muted"}>{ROLE_LABEL[m.role] || m.role}</Badge>,
              },
              { key: "department", label: "团队", render: (m) => m.department || "—" },
              {
                key: "managerId",
                label: "上级经理",
                render: (m) => (m.managerId ? nameById.get(m.managerId) || "—" : "—"),
              },
              {
                key: "status",
                label: "状态",
                render: (m) => (
                  <Badge tone={m.status === "active" ? "green" : m.status === "pending" ? "amber" : "muted"} dot>
                    {m.status === "active" ? "在用" : m.status === "pending" ? "待审核" : "已停用"}
                  </Badge>
                ),
              },
              {
                key: "actions",
                label: "操作",
                render: (m) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {m.status === "pending" ? (
                      <>
                        <button className="btn btn-ghost" onClick={() => approve(m)}>批准</button>
                        <button className="btn btn-ghost" onClick={() => reject(m)}>驳回</button>
                      </>
                    ) : (
                      <button
                        className="btn btn-ghost"
                        onClick={() => toggleStatus(m)}
                        disabled={m.status === "active" && Boolean(protectReason(m))}
                        title={m.status === "active" ? protectReason(m) || undefined : undefined}
                      >
                        {m.status === "active" ? "停用" : "启用"}
                      </button>
                    )}
                    <button className="btn btn-ghost" onClick={() => openEdit(m)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(m)} disabled={Boolean(protectReason(m))} title={protectReason(m) || undefined}>
                      删除
                    </button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新增成员" : `编辑成员：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              姓名（真实姓名）*
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：张三" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              用户名（登录账号）*
              <Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="例如：zhangsan，只能用字母、数字、. _ -" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              邮箱（选填）
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="例如：zhangsan@company.com，可不填" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              密码 {showCreate ? "*" : "（留空不改）"}
              <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={showCreate ? "至少 8 位" : "留空则保持原密码"} autoComplete="new-password" />
              {showCreate && <span style={{ fontSize: 12, color: "var(--muted)" }}>密码要求：至少 8 位。</span>}
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              角色 *
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} disabled={editing?.role === "super_admin" || (editing ? isLastAdmin(editing) : false)}>
                {MEMBER_ROLES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              团队（部门）
              <Select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              上级经理
              <Select value={form.managerId} onChange={(e) => setForm({ ...form, managerId: e.target.value })}>
                <option value="">无上级</option>
                {managers
                  .filter((m) => m.id !== editing?.id)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}（{ROLE_LABEL[m.role] || m.role}）
                    </option>
                  ))}
              </Select>
            </label>
            {editing && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                状态
                {editing.status === "pending" ? (
                  // 4B-2：待审核成员的状态不能在这里改——批准走列表里的「批准」按钮，
                  // 驳回走「驳回」（直接删除）；PATCH 也拒绝 pending → active，防绕过审批权。
                  <span style={{ fontSize: 13, color: "var(--amber, #b45309)" }}>待审核（需在列表里批准或驳回）</span>
                ) : (
                  <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as FormState["status"] })} disabled={editing ? Boolean(protectReason(editing)) && editing.status === "active" : false}>
                    <option value="active">在用</option>
                    <option value="disabled">已停用</option>
                  </Select>
                )}
              </label>
            )}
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

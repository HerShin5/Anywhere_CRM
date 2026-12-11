/**
 * 组织架构：按部门分组的成员一览，含上级经理。
 * 数据来自 GET /api/accounts，前端按部门分组
 *（旧前端 access-control 模块的组织页同源）。
 * 新建 / 编辑 / 删除走成员接口：POST /api/accounts、
 * PATCH /api/accounts/:id、DELETE /api/accounts/:id。
 */
import { useMemo, useState } from "react";
import { DEPARTMENTS, MEMBER_ROLES, api } from "../api";
import type { Member } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { roleLabel } from "../labels";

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

interface FormState {
  name: string;
  username: string;
  email: string;
  password: string;
  role: string;
  department: string;
  managerId: string;
  status: "active" | "disabled" | "pending"; // 4B-2：Member.status 加 pending 后同步放宽，否则 tsc 报错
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

export function OrgStructure() {
  const toast = useToast();
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const q = useQuery("org-accounts", () => api.members.list());
  const members = q.data?.accounts ?? [];
  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) map.set(m.id, m.name);
    return map;
  }, [members]);
  const managers = members.filter((m) => ["manager", "admin", "super_admin"].includes(m.role) && m.status === "active");
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return members;
    return members.filter((m) =>
      [m.name, m.username, m.email, m.department].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [members, keyword]);
  const groups = useMemo(() => {
    const order = [...DEPARTMENTS, "未设置部门"];
    return order
      .map((dept) => ({
        dept,
        members: filtered.filter((m) => (m.department || "未设置部门") === dept),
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

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (m: Member) => {
    setForm({
      name: m.name,
      username: m.username || "",
      email: m.email || "",
      password: "",
      role: m.role,
      department: m.department || "销售",
      managerId: m.managerId || "",
      status: m.status,
    });
    setSaveError(null);
    setEditing(m);
  };

  // 密码规则与后端 passwordStrengthError 一致（2026-12-07 晚放宽：只要求至少 8 位），
  // 与 Members.tsx 保持一致。
  const passwordError = (pw: string): string | null => {
    if (pw.length < 8) return "密码至少 8 位";
    return null;
  };

  const validate = (isCreate: boolean): string | null => {
    if (!form.name.trim()) return "姓名必填（真实姓名）。";
    if (!form.username.trim()) return "用户名必填（登录时用的账号）。";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(form.username.trim())) return "用户名 3-80 字符，只能用字母、数字、. _ -，开头须为字母或数字。";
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
      invalidateQueries("org-accounts");
      invalidateQueries("members");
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

  const remove = async (m: Member) => {
    if (m.id === user?.id) {
      toast.error("不能删除当前登录账号。");
      return;
    }
    if (!await confirmDialog(`确定删除成员「${m.name}」吗？删除后该账号无法登录。`, { danger: true })) return;
    try {
      await api.members.remove(m.id);
      invalidateQueries("org-accounts");
      invalidateQueries("members");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const closeModal = () => {
    setShowCreate(false);
    setEditing(null);
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>组织架构</h1>
          <p>
            {q.data ? `${filtered.length} 名成员` : "加载中"}
            {q.data ? ` · 待审核 ${members.filter((m) => m.status === "pending").length} 名（与成员管理/成员授权同源）` : ""}
            {" "}· 按部门分组，上级经理一目了然
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("org-accounts");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建成员</Button>
        </div>
      </div>

      <PageRelationNotice links={[{ label: "成员管理", path: "/members" }, { label: "成员授权", path: "/member-auth" }, { label: "角色管理", path: "/roles" }]}>
        本页管「部门分组和上级经理」；账号新建/批准/停用去「成员管理」，给成员换角色去「成员授权」，
        角色权限去「角色管理」。团队或上级显示「未设置」时，点该行「编辑」在这里补。
      </PageRelationNotice>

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
          <EmptyState title="还没有成员" hint="点右上角「新建成员」，先加一名成员并填好部门。" />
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
                  render: (m) => <Badge tone={ROLE_TONE[m.role] || "muted"}>{roleLabel(m.role)}</Badge>,
                },
                {
                  key: "managerId",
                  label: "上级经理",
                  render: (m) =>
                    m.managerId
                      ? nameById.get(m.managerId) || "上级已不存在（点编辑重设）"
                      : "未设置（点编辑设置上级经理）",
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
                      <button className="btn btn-ghost" onClick={() => openEdit(m)}>编辑</button>
                      <button className="btn btn-ghost" onClick={() => remove(m)} disabled={m.id === user?.id}>
                        删除
                      </button>
                    </span>
                  ),
                },
              ]}
              rows={g.members}
            />
          </Card>
        ))
      )}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建成员" : `编辑成员：${editing?.name}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              姓名（真实姓名）*
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：张三" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              用户名（登录账号）*
              <Input
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="例如：zhangsan，只能用字母、数字、. _ -"
                disabled={!!editing && !!editing.username}
              />
              {editing && editing.username && <span style={{ fontSize: 12, color: "var(--muted)" }}>用户名一旦注册即锁定，不可修改。</span>}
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
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} disabled={editing?.role === "super_admin"}>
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
                      {m.name}（{roleLabel(m.role)}）
                    </option>
                  ))}
              </Select>
            </label>
            {editing && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                状态
                {editing.status === "pending" ? (
                  // 4B-2：待审核成员的状态不能在这里改——批准走成员管理页的「批准」按钮；
                  // PATCH 也拒绝 pending → active，防绕过审批权。
                  <span style={{ fontSize: 13, color: "var(--amber, #b45309)" }}>待审核（需在成员管理页批准或驳回）</span>
                ) : (
                  <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as FormState["status"] })}>
                    <option value="active">在用</option>
                    <option value="disabled">已停用</option>
                  </Select>
                )}
              </label>
            )}
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

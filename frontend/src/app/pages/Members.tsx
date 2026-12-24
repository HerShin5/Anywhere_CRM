/**
 * 成员管理：新增 / 编辑销售与管理员。
 * 字段：姓名（真实姓名）、用户名（登录用，独立于姓名）、邮箱、密码（默认不显示）、
 * 角色（业务员 / 销售主管 / 公司管理员）、部门（销售 / 运营 / 财务 / 人事 / 管理层）、
 * 上级经理（主管可查看同团队成员的沟通记录）。
 * 密码只在新建/重置时输入，列表与接口永不回显明文。
 */
import { useMemo, useState } from "react";
import { DEPARTMENTS, MEMBER_ROLES, api, assignMemberRole, baseRoleCode, fetchRoleOverview, isCustomOverviewRole } from "../api";
import type { Member } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, formSnapshot, isFormDirty } from "../components/ui";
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
  const [formBaseline, setFormBaseline] = useState<string | null>(null);

  const q = useQuery("members", () => api.members.list());
  // 无权限直接隐藏：按管理线看成员——主管只看自己+业务员（财务不在
  // 销售线，整行不露），管理员看自己+主管/业务员/财务，同级/上级不显示。
  const manageableRoles: Record<string, string[]> = {
    manager: ["sales"],
    admin: ["manager", "sales", "finance"],
    super_admin: ["admin", "manager", "sales", "finance"],
  };
  const members = (q.data?.accounts ?? []).filter(
    (m) => !user || user.role === "super_admin" || m.id === user.id || (manageableRoles[user.role] || []).includes(m.role),
  );
  // 自定义角色动态并入下拉：总览只有管理员/超级管理员能拉（主管拉不到，
  // 就只显示基础角色 + 当前值补位，不空白、不假装能指派自定义角色）。
  const canSeeOverview = Boolean(user && ["admin", "super_admin"].includes(user.role));
  const rolesQ = useQuery("members-role-overview", () =>
    canSeeOverview ? fetchRoleOverview().catch(() => null) : Promise.resolve(null),
  );
  const overviewRoles = rolesQ.data?.roles ?? [];
  const customRoles = overviewRoles.filter((r) => isCustomOverviewRole(r) && (!r.status || r.status === "active"));
  const overviewMemberById = useMemo(
    () => new Map((rolesQ.data?.members ?? []).map((m) => [m.id, m])),
    [rolesQ.data],
  );
  /** 成员当前指派的自定义角色（总览口径）；没有则 null。 */
  const currentCustomRole = (memberId: string) => {
    const ov = overviewMemberById.get(memberId);
    if (!ov?.roleId) return null;
    const role = overviewRoles.find((r) => r.id === ov.roleId);
    return role && isCustomOverviewRole(role) ? role : null;
  };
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
  // 与后端 canManageAccount/canManageRole 管理线同口径。
  const canManageTarget = (m: Member) => Boolean(user && (m.id === user.id || (manageableRoles[user.role] || []).includes(m.role)));
  // 本地管理线与服务端下发取交集：主管只剩业务员，主管/财务不进下拉。
  const serverAssignable = q.data?.assignableRoles;
  const assignableRoles = MEMBER_ROLES.filter((r) =>
    (manageableRoles[user?.role || ""] || []).includes(r.value)
    && (!serverAssignable || serverAssignable.includes(r.value)));

  // 防锁死（与后端 isLastActiveAdmin 同口径）：不能停用/删除自己，
  // 也不能停用/删除/降级最后一个在用的管理员（admin/super_admin）。
  const isLastAdmin = (m: Member) =>
    m.status === "active" && (m.role === "admin" || m.role === "super_admin") &&
    !members.some((o) => o.id !== m.id && o.teamId === m.teamId && o.status === "active" && (o.role === "admin" || o.role === "super_admin"));
  const protectReason = (m: Member) =>
    m.id === user?.id ? "不能停用/删除自己" : isLastAdmin(m) ? "这是最后一个在用的管理员，不能停用/删除/降级" : "";

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (m: Member) => {
    const custom = currentCustomRole(m.id);
    const initialForm: FormState = {
      name: m.name,
      username: m.username || "",
      email: m.email,
      password: "",
      // 当前是自定义角色就选中它（custom:<roleId>），否则下拉只剩基础角色、显示与实际不符
      role: custom ? `custom:${custom.id}` : m.role,
      department: m.department || "销售",
      managerId: m.managerId || "",
      status: m.status,
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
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
    const invalidateAll = () => {
      invalidateQueries("members");
      // 组织架构、成员授权、个人主页用的也是成员列表（org-accounts / member-auth / profile-members），一起清掉。
      invalidateQueries("org-accounts");
      invalidateQueries("member-auth");
      invalidateQueries("profile-members");
      invalidateQueries("members-role-overview");
      invalidateQueries("org-role-overview");
      invalidateQueries("roles");
    };
    try {
      // 自定义角色 accounts 接口不认：基础角色先落业务员，建好/改好后再走指派接口。
      const customRoleId = form.role.startsWith("custom:") ? form.role.slice("custom:".length) : "";
      const legacyRole = customRoleId ? "sales" : form.role;
      if (customRoleId && !customRoles.some((r) => r.id === customRoleId) && !(editing && currentCustomRole(editing.id)?.id === customRoleId)) {
        setSaveError("选中的自定义角色已停用或不存在，未保存——请重新选择角色。");
        return;
      }
      if (!isCreate && editing && customRoleId && !overviewMemberById.get(editing.id)?.membershipId) {
        setSaveError("拿不到该成员的组织成员编号，无法指派自定义角色，未保存——请到「成员授权」页指派。");
        return;
      }
      const payload = {
        name: form.name.trim(),
        username: form.username.trim(),
        email: form.email.trim(),
        // 编辑超级管理员时不发 role：accounts 接口的 role 枚举不含 super_admin，
        // 发了整单被拒（下拉禁用只是界面挡，后端不认这个值）。
        role: !isCreate && editing?.role === "super_admin" ? undefined : legacyRole,
        managerId: form.managerId || "",
        department: form.department || "",
      };
      if (isCreate) {
        const created = await api.members.create({ ...payload, role: legacyRole, password: form.password });
        if (customRoleId) {
          try {
            const overview = await fetchRoleOverview();
            const membershipId = overview.members.find((m) => m.id === created.account.id)?.membershipId;
            if (!membershipId) throw new Error("新建成员还没出现在权限总览里");
            await assignMemberRole(membershipId, customRoleId, `新增成员指派自定义角色：${form.name.trim()}`);
          } catch (e) {
            invalidateAll();
            setSaveError(`成员已创建（待审核），但自定义角色指派失败：${e instanceof Error ? e.message : "指派失败"}——请批准后到「成员授权」页补指派，不要重复新建。`);
            return;
          }
        }
      } else if (editing) {
        await api.members.update(editing.id, { ...payload, status: form.status });
        // 角色指派同步：选自定义就指派它；选基础角色且总览里有对应预设角色就指派预设，
        // 把旧的自定义指派清掉，否则界面改了、总览还是旧角色（假成功）。
        const membershipId = overviewMemberById.get(editing.id)?.membershipId;
        const targetRoleId = customRoleId
          || overviewRoles.find((r) => !isCustomOverviewRole(r) && baseRoleCode(r.code) === legacyRole)?.id
          || "";
        if (editing.role !== "super_admin" && membershipId && targetRoleId && overviewMemberById.get(editing.id)?.roleId !== targetRoleId) {
          try {
            await assignMemberRole(membershipId, targetRoleId, `成员管理改角色：${form.name.trim()}`);
          } catch (e) {
            invalidateAll();
            setSaveError(`成员资料已保存，但角色指派失败：${e instanceof Error ? e.message : "指派失败"}——请到「成员授权」页确认该成员现在的角色。`);
            return;
          }
        } else if (!customRoleId && currentCustomRole(editing.id) && !targetRoleId) {
          invalidateAll();
          setSaveError("成员资料已保存，但总览里找不到对应的基础角色、旧的自定义指派没清掉——请到「成员授权」页改角色确认。");
          return;
        }
        if (form.password) await api.members.setPassword(editing.id, form.password);
      }
      invalidateAll();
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
          <p>{q.data ? keyword.trim() ? `筛选后 ${rows.length} 名 · 共 ${members.length} 名成员` : `${rows.length} 名成员` : "加载中"} · 姓名是真实姓名，用户名是登录账号</p>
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
          <ListEmptyState noun="成员" keyword={keyword} onClear={() => setKeyword("")} title={tab === "pending" ? "暂无待审核成员" : "还没有成员"} hint={tab === "pending" ? "新建成员默认进入待审核，批准后才能登录。" : "先加一名销售试试。"} action={<Button variant="subtle" onClick={openCreate}>新增成员</Button>} />
        ) : (
          <Table
            pageSize={20}
            columns={[
              { key: "name", label: "姓名" },
              { key: "username", label: "用户名", render: (m) => m.username || "—" },
              { key: "email", label: "邮箱" },
              {
                key: "role",
                label: "角色",
                render: (m) => {
                  const custom = currentCustomRole(m.id);
                  return custom
                    ? <Badge tone="info">{custom.name}（自定义）</Badge>
                    : <Badge tone={ROLE_TONE[m.role] || "muted"}>{ROLE_LABEL[m.role] || m.role}</Badge>;
                },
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
                render: (m) => !canManageTarget(m) ? null : (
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
        <Modal title={showCreate ? "新增成员" : `编辑成员：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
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
              {form.password && (() => { const pw = form.password; const score = (pw.length >= 8 ? 1 : 0) + (pw.length >= 12 ? 1 : 0) + (/[A-Z]/.test(pw) && /[a-z]/.test(pw) ? 1 : 0) + (/\d/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
                const label = pw.length < 8 ? "太短，至少 8 位" : score <= 2 ? "强度：弱，建议加数字/大小写/符号" : score <= 3 ? "强度：中" : "强度：强";
                return <span style={{ fontSize: 13, color: pw.length < 8 ? "var(--rose)" : "var(--muted)" }}>{label}（要求：至少 8 位）</span>; })()}
            </label>
            {/* 角色改不了时整块隐藏：编辑自己/超管/最后管理员，或当前角色不在
                可指派清单（主管编辑主管/财务等）——不露「主管/财务（当前）」补位选项 */}
            {(showCreate || (editing && editing.id !== user?.id && editing.role !== "super_admin" && !isLastAdmin(editing)
              && (assignableRoles.some((r) => r.value === form.role) || customRoles.some((r) => `custom:${r.id}` === form.role)))) && (
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              角色 *
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {/* 当前角色不在选项里（超级管理员/已停用自定义/总览未加载）时补 option 显示，不空白 */}
                {!assignableRoles.some((r) => r.value === form.role) && !customRoles.some((r) => `custom:${r.id}` === form.role) && (
                  <option value={form.role}>
                    {form.role.startsWith("custom:")
                      ? `${(editing && currentCustomRole(editing.id)?.name) || "当前自定义角色"}（当前）`
                      : `${ROLE_LABEL[form.role] || form.role}（当前）`}
                  </option>
                )}
                {assignableRoles.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
                {customRoles.map((r) => (
                  <option key={r.id} value={`custom:${r.id}`}>{r.name}（自定义）</option>
                ))}
              </Select>
              {form.role.startsWith("custom:") && (
                <span style={{ fontSize: 13, color: "var(--muted)" }}>自定义角色保存时走角色指派；基础角色按业务员落账，权限以自定义角色为准。</span>
              )}
              {!canSeeOverview && (
                <span style={{ fontSize: 13, color: "var(--muted)" }}>自定义角色只有管理员能指派（去「成员授权」页），这里只能选基础角色。</span>
              )}
            </label>
            )}
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              团队（部门）
              <Select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
                {form.department && !(DEPARTMENTS as readonly string[]).includes(form.department) && (
                  <option value={form.department}>{form.department}（当前）</option>
                )}
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              上级经理
              <Select value={form.managerId} onChange={(e) => setForm({ ...form, managerId: e.target.value })}>
                <option value="">无上级</option>
                {/* 当前上级不在可选清单（已停用/已降级/已删除）时补 option 显示，不空白 */}
                {form.managerId && !managers.some((m) => m.id === form.managerId && m.id !== editing?.id) && (
                  <option value={form.managerId}>
                    {nameById.get(form.managerId) ? `${nameById.get(form.managerId)}（当前上级，不在可选列表）` : "当前上级（已不存在，保存前请重选）"}
                  </option>
                )}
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
                  <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as FormState["status"] })} disabled={editing?.id === user?.id || (editing ? Boolean(protectReason(editing)) && editing.status === "active" : false)}>
                    <option value="active">在用</option>
                    <option value="disabled">已停用</option>
                  </Select>
                )}
              </label>
            )}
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

/**
 * 界面开通（2026-12-11 重做，2026-12-12 改一级/二级手风琴）：给某个角色开/关功能模块。
 * 一级是 5 个分组菜单（默认全收起），点开才显示二级模块，模块再展开细项权限。
 * 参考：Twenty 权限页（按对象分组、展开改细项、角色与成员分配分开）、
 * EspoCRM 角色（每项权限带 own/team/all 范围分级）、shadcn Switch/Accordion 形态。
 *
 * 数据：GET /api/access-control/overview?page=ui（roles / permissions，含
 * riskLevel、scopeModes、grants、protectedScopes）。
 * 写入：PUT /api/v1/roles/:id/permissions 是「全量替换」语义（后端先删该角色
 * 全部绑定再写入），所以每次保存都必须带上该角色当前全部已授权项，只改目标项，
 * 绝不能只发单个模块（旧版只发单模块，会把其他模块权限冲掉）。
 *
 * 系统预设角色：后端只拦「取消/缩小基础权限」（protectedScopes），允许往上加；
 * 角色管理页也写明预设角色权限到本页调整，所以本页不做整页只读，而是：
 * 基础权限开关锁定、整包开/关先弹窗列清每一项、超出预设定位的项明确警告
 * 可能被系统上限拦住不生效。
 */
import { useEffect, useMemo, useState } from "react";
import { apiClient } from "../api";
import { useAuth, useQuery } from "../store";
import { Badge, Button, EmptyState, Input, Modal, Select, Skeleton, RefreshButton } from "../components/ui";
import { navigate } from "../router";
import "./UiAccess.css";

interface OverviewRole {
  id: string;
  code?: string;
  name: string;
  description?: string;
  memberCount?: number;
  is_protected?: boolean;
}

interface OverviewPermission {
  code: string;
  name: string;
  module: string;
  riskLevel?: string;
  scopeModes?: string[];
  grants: Record<string, string>;
  effectiveGrants?: Record<string, string>;
  protectedScopes?: Record<string, string>;
}

interface AccessOverview {
  roles: OverviewRole[];
  permissions: OverviewPermission[];
}

type ModuleStatus = "open" | "partial" | "closed";
type StatusFilter = "all" | ModuleStatus;

const SCOPE_LABEL: Record<string, string> = {
  none: "未授权",
  self: "仅本人",
  org_unit: "本部门",
  org_subtree: "部门及下级",
  tenant: "全公司",
  public_pool: "公池",
};

const SCOPE_HELP: Array<[string, string]> = [
  ["仅本人", "只能看和处理自己负责的数据"],
  ["本部门", "能看本部门成员的数据"],
  ["部门及下级", "能看本部门和下级部门的数据"],
  ["全公司", "能看全公司所有人的数据"],
  ["公池", "只能碰没人认领的公池客户"],
  ["未授权", "这个功能对该角色关闭"],
];

/** 范围宽窄（公池是特殊范围，只和自己比）。 */
const SCOPE_RANK: Record<string, number> = { self: 1, org_unit: 2, org_subtree: 3, tenant: 4 };
/** 新开通一项时默认给最窄的可用范围，不一上来就全公司。 */
const SCOPE_NARROW_FIRST = ["self", "org_unit", "org_subtree", "tenant", "public_pool"];

function scopeCovers(scope: string, floor: string): boolean {
  if (scope === floor) return true;
  if (scope === "public_pool" || floor === "public_pool") return false;
  return (SCOPE_RANK[scope] || 0) >= (SCOPE_RANK[floor] || 0);
}

function defaultScope(p: OverviewPermission): string {
  const modes = p.scopeModes?.length ? p.scopeModes : ["tenant"];
  return SCOPE_NARROW_FIRST.find((s) => modes.includes(s)) || modes[0];
}

function isDanger(p: OverviewPermission): boolean {
  if (p.riskLevel === "high" || p.riskLevel === "critical") return true;
  return /删除|导出|分配|审核|数据库|授予/.test(p.name);
}

function riskBadge(p: OverviewPermission) {
  if (p.riskLevel === "critical") return <Badge tone="rose">高危</Badge>;
  if (isDanger(p)) return <Badge tone="rose">危险</Badge>;
  if (p.riskLevel === "sensitive") return <Badge tone="amber">敏感</Badge>;
  return null;
}

/** 分组与模块顺序固定，不按接口返回顺序乱排（旧版 Agent 排第一）。 */
const GROUPS: Array<{ name: string; modules: string[] }> = [
  { name: "客户销售", modules: ["线索", "客户", "商机", "供应商", "产品", "订单", "发货"] },
  { name: "办公协作", modules: ["工作台", "协作", "通信", "培训", "审批"] },
  { name: "经营", modules: ["经营", "单据"] },
  { name: "获客与 AI", modules: ["获客", "Agent", "集成"] },
  { name: "管理", modules: ["组织", "权限", "系统"] },
];
const ADMIN_MODULES = new Set(GROUPS[GROUPS.length - 1].modules);

const MODULE_DESC: Record<string, string> = {
  线索: "询盘线索的跟进与分配",
  客户: "客户档案、公池领取与分配",
  商机: "商机管道、阶段推进与报价",
  供应商: "供应商资料维护",
  产品: "产品资料维护",
  订单: "订单查看与状态维护",
  发货: "发货信息查看与维护",
  工作台: "经营概览与待办入口",
  协作: "日报、跟进提醒与站内消息",
  通信: "客户沟通记录查看与发送",
  培训: "培训资料与训练内容",
  审批: "审批任务处理与流程配置",
  经营: "经营报表查看与导出",
  单据: "外贸单据维护与审核",
  获客: "搜客任务与候选客户",
  Agent: "业务 Agent 使用与管理",
  集成: "外部工具连接、调用与审批",
  组织: "成员与组织架构管理",
  权限: "角色、授权与权限审计",
  系统: "公司设置与数据库维护",
};

const LAST_ROLE_KEY = "ui-access-last-role-id";

interface ModuleView {
  name: string;
  group: string;
  perms: OverviewPermission[];
  granted: number;
  status: ModuleStatus;
}

interface PendingConfirm {
  title: string;
  /** 将新增（开通）或将失去（关闭）的每一项 */
  items: OverviewPermission[];
  kind: "grant" | "revoke";
  /** 关闭时因预设基础权限保留下来的项 */
  retained: OverviewPermission[];
  /** 新增项各自选定的范围（可在弹窗里改） */
  scopes: Record<string, string>;
  reason: string;
  successMsg: string;
}

function Switch({
  state,
  small,
  disabled,
  locked,
  label,
  title,
  onClick,
}: {
  state: "on" | "partial" | "off";
  small?: boolean;
  disabled?: boolean;
  /** 预设基础权限锁定：保持状态色可辨，只用锁标+不可点表达禁用，不整体发白。 */
  locked?: boolean;
  label: string;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={state === "partial" ? "mixed" : state === "on"}
      aria-label={label}
      title={title}
      disabled={disabled}
      className={`ua-switch${small ? " ua-small" : ""}${state === "on" ? " is-on" : state === "partial" ? " is-partial" : ""}${locked ? " is-locked" : ""}`}
      onClick={onClick}
    >
      <span className="ua-on" aria-hidden="true">开</span><span className="ua-off" aria-hidden="true">关</span><span className="ua-knob" aria-hidden="true" />
    </button>
  );
}

export function UiAccess() {
  const { user } = useAuth();
  const [roleId, setRoleId] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // 一级菜单（分组）展开状态：默认全部收起，一屏只看 5 行分组。
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  // 搜索/筛选时命中分组自动展开；这里记用户在筛选态手动收起的分组。
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const q = useQuery("ui-access-overview", () =>
    apiClient<AccessOverview>("/api/access-control/overview?page=ui"),
  );
  const roles = useMemo(() => q.data?.roles ?? [], [q.data]);
  // 提成功能已彻底删除（2026-12-11 大哥拍板）：本页不展示提成模块/权限，
  // 保存 payload 也不再带提成绑定。
  const allPermissions = useMemo(() => q.data?.permissions ?? [], [q.data]);
  const permissions = useMemo(
    () => allPermissions.filter((p) => p.module !== "提成" && !p.code.startsWith("commission.")),
    [allPermissions],
  );

  // 默认角色：上次选择 → 当前登录者对应角色 → 第一个自定义角色 → 公司管理员。
  // 不再默认排第一的业务员，避免误以为在改自己的权限。
  const selected = useMemo<OverviewRole | undefined>(() => {
    if (!roles.length) return undefined;
    const byId = roles.find((r) => r.id === roleId);
    if (byId) return byId;
    let last = "";
    try {
      last = localStorage.getItem(LAST_ROLE_KEY) || "";
    } catch {
      last = "";
    }
    const mine = roles.find((r) => r.code === `legacy_${user?.role}` || r.code === user?.role);
    const lastRole = roles.find((r) => r.id === last && !/test|tinglan|验证/i.test(`${r.id} ${r.code || ""} ${r.name || ""}`));
    return (
      mine ||
      roles.find((r) => r.code === "legacy_admin" || r.code === "company_admin") ||
      lastRole ||
      roles.find((r) => !r.is_protected) ||
      roles[0]
    );
  }, [roles, roleId, user?.role]);

  function pickRole(id: string) {
    setRoleId(id);
    setOpenGroups(new Set());
    setClosedGroups(new Set());
    setExpanded(new Set());
    setFormError("");
    setFormMsg("");
    try {
      localStorage.setItem(LAST_ROLE_KEY, id);
    } catch {
      /* 隐私模式下存不了，不影响使用 */
    }
  }

  const grantOf = (p: OverviewPermission) => (selected ? p.grants?.[selected.id] || "none" : "none");
  const effectiveOf = (p: OverviewPermission) => (selected ? p.effectiveGrants?.[selected.id] ?? grantOf(p) : "none");
  const baselineOf = (p: OverviewPermission) =>
    selected ? p.protectedScopes?.[selected.id] : undefined;
  // 预设角色天花板（验收缺陷 B）：protectedScopes 同时是上限，
  // 没有基础范围的项超出了预设定位，开了保存也不生效（如业务员的
  // 「管理资料与训练」）。这类项锁住不让开，明说去复制自定义角色，
  // 不再报假成功、聚合数也不动。存量已保存的超限项仍可关掉。
  const isPresetRole = Boolean(selected?.is_protected && selected?.code !== "super_admin");
  const beyondPreset = (p: OverviewPermission) => isPresetRole && !baselineOf(p);
  const beyondPresetMsg = (names: string[]) =>
    `「${names.join("、")}」超出了「${selected?.name}」的预设上限，开了也不会生效，所以没有保存。真要给这类权限，请把成员改成更高角色（如销售主管），或调整这个预设角色的权限矩阵。`;

  const modules = useMemo<ModuleView[]>(() => {
    const byModule = new Map<string, OverviewPermission[]>();
    for (const p of permissions) byModule.set(p.module, [...(byModule.get(p.module) || []), p]);
    const ordered: Array<{ name: string; group: string }> = [];
    for (const g of GROUPS) {
      for (const m of g.modules) if (byModule.has(m)) ordered.push({ name: m, group: g.name });
    }
    for (const m of byModule.keys()) {
      if (!ordered.some((o) => o.name === m)) ordered.push({ name: m, group: "其他" });
    }
    return ordered.map(({ name, group }) => {
      const perms = byModule.get(name) || [];
      const granted = selected
        ? perms.filter((p) => (p.effectiveGrants?.[selected.id] ?? p.grants?.[selected.id] ?? "none") !== "none").length
        : 0;
      const status: ModuleStatus =
        granted === 0 ? "closed" : granted === perms.length ? "open" : "partial";
      return { name, group, perms, granted, status };
    });
  }, [permissions, selected]);

  const groupNames = useMemo(
    () => ["全部", ...GROUPS.map((g) => g.name).filter((n) => modules.some((m) => m.group === n)),
      ...(modules.some((m) => m.group === "其他") ? ["其他"] : [])],
    [modules],
  );

  const matchesQuery = (m: ModuleView) => {
    const kw = query.trim().toLowerCase();
    if (!kw) return true;
    if (m.name.toLowerCase().includes(kw)) return true;
    if ((MODULE_DESC[m.name] || "").toLowerCase().includes(kw)) return true;
    return m.perms.some(
      (p) => p.name.toLowerCase().includes(kw) || p.code.toLowerCase().includes(kw),
    );
  };
  const visibleModules = modules.filter(
    (m) => (statusFilter === "all" || m.status === statusFilter) && matchesQuery(m),
  );
  const filtering = Boolean(query.trim()) || statusFilter !== "all";
  const isGroupOpen = (group: string) =>
    filtering ? !closedGroups.has(group) : openGroups.has(group);
  function toggleGroup(group: string) {
    const setter = filtering ? setClosedGroups : setOpenGroups;
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }
  const statusCounts = useMemo(() => {
    const base = modules.filter(matchesQuery);
    return {
      all: base.length,
      open: base.filter((m) => m.status === "open").length,
      partial: base.filter((m) => m.status === "partial").length,
      closed: base.filter((m) => m.status === "closed").length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modules, query]);

  // 搜索/筛选变化时，命中分组重新自动展开（清掉手动收起记录）。
  useEffect(() => {
    setClosedGroups(new Set());
  }, [query, statusFilter]);

  // 搜权限名（如「导出」）时自动展开命中的模块，不用逐个点开找。
  useEffect(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return;
    setExpanded(
      new Set(
        modules
          .filter((m) => m.perms.some((p) => p.name.toLowerCase().includes(kw)))
          .map((m) => m.name),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const totalGranted = selected
    ? permissions.filter((p) => (p.effectiveGrants?.[selected.id] ?? p.grants?.[selected.id] ?? "none") !== "none").length
    : 0;
  const moduleCounts = {
    open: modules.filter((m) => m.status === "open").length,
    partial: modules.filter((m) => m.status === "partial").length,
    closed: modules.filter((m) => m.status === "closed").length,
  };
  const businessCount = modules.filter((m) => !ADMIN_MODULES.has(m.name)).length;
  const adminCount = modules.length - businessCount;

  async function refresh() {
    // 不先 invalidate 清缓存：清了计数会闪孤立 0/0 再跳回。refetch 保留旧数据直达新数据。
    await q.refetch();
  }

  /**
   * 保存一组变更。接口是全量替换：带上当前全部已授权项 + 本次变更，
   * 其他模块原样保留（范围也不动）。
   */
  async function applyChanges(
    changes: Map<string, string>,
    reason: string,
    successMsg: string,
    busyKey: string,
  ): Promise<boolean> {
    if (!selected) return false;
    const bindings: Array<{ permissionCode: string; scopeMode: string }> = [];
    for (const p of permissions) {
      const next = changes.has(p.code) ? changes.get(p.code)! : grantOf(p);
      if (next !== "none") bindings.push({ permissionCode: p.code, scopeMode: next });
    }
    setBusy(busyKey);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/v1/roles/${encodeURIComponent(selected.id)}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ bindings, reason }),
      });
      setFormMsg(successMsg);
      await refresh();
      return true;
    } catch (err) {
      setFormError(
        `没保存成功：${err instanceof Error ? err.message : "网络或服务器出错"}。这次改动没有生效，页面显示的还是保存前的状态。`,
      );
      await refresh();
      return false;
    } finally {
      setBusy("");
    }
  }

  /** 模块开关：未全开 → 整包开通（弹窗确认）；已全开 → 整包关闭（弹窗确认）。 */
  function onModuleSwitch(m: ModuleView) {
    if (!selected || busy) return;
    if (m.status === "open") {
      const retained = m.perms.filter((p) => baselineOf(p));
      const items = m.perms.filter((p) => !baselineOf(p) && grantOf(p) !== "none");
      if (!items.length) return;
      setPending({
        title: `关闭「${m.name}」模块`,
        kind: "revoke",
        items,
        retained,
        scopes: {},
        reason: `界面开通：关闭模块 ${m.name}`,
        successMsg: `「${m.name}」已关闭，角色「${selected.name}」失去 ${items.length} 项权限。`,
      });
    } else {
      const missing = m.perms.filter((p) => grantOf(p) === "none");
      const items = missing.filter((p) => !beyondPreset(p));
      if (!items.length) {
        if (missing.length) { setFormMsg(""); setFormError(beyondPresetMsg(missing.map((p) => p.name))); }
        return;
      }
      setPending({
        // 部分开通时讲清：不是从零开通，是把没开的补齐；已开的保持不动。
        title:
          m.status === "partial"
            ? `补齐「${m.name}」模块（现在只开了 ${m.granted}/${m.perms.length} 项）`
            : `开通「${m.name}」模块`,
        kind: "grant",
        items,
        retained: [],
        scopes: Object.fromEntries(items.map((p) => [p.code, baselineOf(p) || defaultScope(p)])),
        reason: `界面开通：开通模块 ${m.name}`,
        successMsg: `「${m.name}」已开通，角色「${selected.name}」新增 ${items.length} 项权限。`,
      });
    }
  }

  /**
   * 分组标题行全选框：与展开按钮分离（点框不展开/收起）。
   * 未全开 → 整组补齐未开项；已全开 → 整组关闭可关项（基础权限保留）。
   * 两条路都先弹窗列清每一项，与模块开关同口径，不直接落库。
   */
  function onGroupToggle(group: string, groupModules: ModuleView[]) {
    if (!selected || busy) return;
    const perms = groupModules.flatMap((m) => m.perms);
    const missingAll = perms.filter((p) => grantOf(p) === "none");
    const missing = missingAll.filter((p) => !beyondPreset(p));
    if (!missing.length && missingAll.length) {
      setFormMsg("");
      setFormError(beyondPresetMsg(missingAll.slice(0, 4).map((p) => p.name)));
      return;
    }
    if (missing.length) {
      setPending({
        title: `全选开通「${group}」分组（新增 ${missing.length} 项）`,
        kind: "grant",
        items: missing,
        retained: [],
        scopes: Object.fromEntries(missing.map((p) => [p.code, baselineOf(p) || defaultScope(p)])),
        reason: `界面开通：全选开通分组 ${group}`,
        successMsg: `「${group}」分组已全选开通，角色「${selected.name}」新增 ${missing.length} 项权限。`,
      });
      return;
    }
    const retained = perms.filter((p) => baselineOf(p));
    const items = perms.filter((p) => !baselineOf(p) && grantOf(p) !== "none");
    if (!items.length) return;
    setPending({
      title: `取消全选「${group}」分组（关闭 ${items.length} 项）`,
      kind: "revoke",
      items,
      retained,
      scopes: {},
      reason: `界面开通：取消全选分组 ${group}`,
      successMsg: `「${group}」分组已取消全选，角色「${selected.name}」失去 ${items.length} 项权限。`,
    });
  }

  /** 细项开关：危险项开通先弹窗确认；关闭直接生效；基础权限锁定。 */
  function onPermSwitch(m: ModuleView, p: OverviewPermission) {
    if (!selected || busy || baselineOf(p)) return;
    if (beyondPreset(p) && grantOf(p) === "none") {
      setFormMsg("");
      setFormError(beyondPresetMsg([p.name]));
      return;
    }
    if (grantOf(p) !== "none") {
      void applyChanges(
        new Map([[p.code, "none"]]),
        `界面开通：关闭权限 ${p.name}`,
        `已关闭「${p.name}」。`,
        p.code,
      );
    } else if (isDanger(p)) {
      setPending({
        title: `开通「${p.name}」`,
        kind: "grant",
        items: [p],
        retained: [],
        scopes: { [p.code]: defaultScope(p) },
        reason: `界面开通：开通权限 ${p.name}`,
        successMsg: `已开通「${p.name}」。`,
      });
    } else {
      void applyChanges(
        new Map([[p.code, defaultScope(p)]]),
        `界面开通：开通权限 ${p.name}`,
        `已开通「${p.name}」（${SCOPE_LABEL[defaultScope(p)]}），范围可在右侧调整。`,
        p.code,
      );
    }
    void m;
  }

  function onScopeChange(p: OverviewPermission, scope: string) {
    if (!selected || busy || grantOf(p) === scope) return;
    const floor = baselineOf(p);
    if (floor && !scopeCovers(scope, floor)) return;
    void applyChanges(
      new Map([[p.code, scope]]),
      `界面开通：调整范围 ${p.name} 为 ${SCOPE_LABEL[scope] || "其他范围"}`,
      `「${p.name}」范围已改为${SCOPE_LABEL[scope] || "其他范围"}。`,
      p.code,
    );
  }

  async function confirmPending() {
    if (!pending || !selected) return;
    const changes = new Map<string, string>();
    for (const p of pending.items) {
      changes.set(p.code, pending.kind === "grant" ? pending.scopes[p.code] || defaultScope(p) : "none");
    }
    const ok = await applyChanges(changes, pending.reason, pending.successMsg, "confirm");
    if (ok) setPending(null);
  }

  const presetRoles = roles.filter((r) => r.is_protected);
  const customRoles = roles.filter((r) => !r.is_protected);
  const pendingDanger = pending?.items.filter(isDanger) ?? [];
  const pendingBeyondPreset =
    pending?.kind === "grant" && selected?.is_protected
      ? pending.items.filter((p) => !baselineOf(p))
      : [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>界面开通</h1>
          <p>
            给角色开或关功能模块 · {q.data && permissions.length ? `${businessCount} 个业务 + ${adminCount} 个管理模块 · ${permissions.length} 项权限` : "正在读取模块清单…"} ·{" "}
            <button type="button" className="ua-textlink" onClick={() => navigate("/roles")}>1 角色管理</button>
            {" → "}<b>2 界面开通</b>{" → "}
            <button type="button" className="ua-textlink" onClick={() => navigate("/member-auth")}>3 成员授权</button>
          </p>
        </div>
        <RefreshButton onRefresh={async () => { await refresh(); }} />
      </div>


      {formError && (
        <div className="ua-banner is-err" role="alert">
          <span>{formError}</span>
          <Button variant="subtle" onClick={() => setFormError("")}>
            知道了
          </Button>
        </div>
      )}
      {formMsg && (
        <div className="ua-banner is-ok" role="status">
          {formMsg}
        </div>
      )}

      {q.loading && !q.data ? (
        <div className="ua-list" role="status" aria-label="正在读取角色和权限">
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="ua-skeleton-row" key={i}>
              <Skeleton width={120} height={14} />
              <Skeleton width={220} height={12} />
            </div>
          ))}
          <p style={{ padding: "10px 16px", margin: 0, color: "var(--muted)", fontSize: 13 }}>
            正在读取角色和权限清单…
          </p>
        </div>
      ) : q.error && !q.data ? (
        <div className="ua-panel" role="alert">
          <p style={{ margin: "0 0 4px", color: "var(--ink)", fontWeight: 600 }}>
            没能读到权限清单
          </p>
          <p style={{ margin: "0 0 12px", color: "var(--muted)", fontSize: 13 }}>
            {q.error.message}。这不影响现有权限，只是这页暂时打不开。
          </p>
          <Button variant="subtle" onClick={() => void q.refetch()}>
            重试
          </Button>
        </div>
      ) : roles.length === 0 ? (
        <div className="ua-panel">
          <EmptyState title="还没有角色" hint="先去角色管理建一个角色，再回来给它开功能。" />
          <div style={{ textAlign: "center", paddingBottom: 16 }}>
            <Button onClick={() => navigate("/roles")}>去角色管理</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="ua-panel">
            <div className="ua-rolebar">
              <label htmlFor="ua-role-select">正在配置的角色</label>
              <Select
                id="ua-role-select"
                value={selected?.id || ""}
                onChange={(e) => pickRole(e.target.value)}
                style={{ width: 260 }}
              >
                {presetRoles.length > 0 && (
                  <optgroup label="系统预设角色">
                    {presetRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}（系统预设）
                      </option>
                    ))}
                  </optgroup>
                )}
                {customRoles.length > 0 && (
                  <optgroup label="自定义角色">
                    {customRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
              {selected && (
                <span className="ua-role-meta" data-testid="ua-role-meta">
                  {(selected.memberCount ?? 0) > 0 ? `${selected.memberCount} 名成员，改动影响全部 · ` : ""}
                  模块全开 {moduleCounts.open} 个 · 部分开通 {moduleCounts.partial} 个 · 未开 {moduleCounts.closed} 个 · 已开通权限 {totalGranted}/{permissions.length} 项
                </span>
              )}
            {selected?.code === "super_admin" ? (
              <details className="ua-preset-note" open>
                <summary><b>超级管理员</b>：全部权限固定全开，开关不能关</summary>
                <p>
                超级管理员默认拥有全部权限，这里的开关全部锁定、改不了，也不用改。
                要限制某个人能做什么，请到成员授权把他改成其他角色，再回来给那个角色开关。</p>
              </details>
            ) : selected?.is_protected ? (
              <details className="ua-preset-note">
                <summary><b>系统预设角色</b>：基础权限不能关，超出预设的项开不了</summary>
                <p>
                带「基础权限」的项是这个角色的底子，不能关、也不能改范围；带「超出预设」的项
                超出了这个角色的定位（比如给业务员开「管理资料与训练」），开关锁住、开了也不会生效。
                真要给这类权限，请把成员改成更高角色（如销售主管），或调整这个预设角色的权限矩阵。</p>
              </details>
            ) : null}
            </div>
          </div>

          <div className="ua-sticky">
          <div className="ua-toolbar">
            <Input
              className="ua-search"
              type="search"
              placeholder="搜模块或权限，比如「客户」或「导出」"
              aria-label="搜索模块或权限"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="ua-seg" role="group" aria-label="按开通状态筛选">
              {(
                [
                  ["all", "全部"],
                  ["open", "全开"],
                  ["partial", "部分"],
                  ["closed", "未开"],
                ] as Array<[StatusFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={statusFilter === key ? "is-on" : ""}
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                >
                  <span className="ua-seg-label">{label}</span>
                  <span className="ua-count" aria-label={`${label} ${statusCounts[key]} 个模块`}>{statusCounts[key]} 个</span>
                </button>
              ))}
            </div>

          <details className="ua-scope-help">
            <summary>范围说明</summary>
            <ul>
              {SCOPE_HELP.map(([label, help]) => (
                <li key={label}>
                  <b>{label}</b>：{help}
                </li>
              ))}
            </ul>
          </details>
          </div>
          </div>

          {visibleModules.length === 0 ? (
            <div className="ua-panel">
              <EmptyState
                title="没有符合条件的模块"
                hint={
                  query.trim()
                    ? `没搜到「${query.trim()}」。换个词试试，或清掉搜索和筛选看全部。`
                    : "当前分组和状态下没有模块，换个筛选试试。"
                }
              />
              <div style={{ textAlign: "center", paddingBottom: 16 }}>
                <Button
                  variant="subtle"
                  onClick={() => {
                    setQuery("");
                    setStatusFilter("all");
                  }}
                >
                  清掉搜索和筛选
                </Button>
              </div>
            </div>
          ) : (
            <div className="ua-accordion">
            {groupNames
              .filter((g) => g !== "全部")
              .map((group) => {
                const rows = visibleModules.filter((m) => m.group === group);
                if (!rows.length) return null;
                const allRows = modules.filter((m) => m.group === group);
                const groupPerms = allRows.flatMap((m) => m.perms);
                const groupGranted = groupPerms.filter((p) => grantOf(p) !== "none").length;
                const groupAll = groupPerms.length > 0 && groupGranted === groupPerms.length;
                const groupSome = groupGranted > 0 && !groupAll;
                const groupRemovable = groupPerms.some((p) => !baselineOf(p) && grantOf(p) !== "none");
                const groupOpen = isGroupOpen(group);
                const panelId = `ua-group-panel-${group}`;
                return (
                  <section key={group} className="ua-group" aria-label={`${group}分组`}>
                    <h2 className="ua-group-title">
                      <label
                        className="ua-group-check"
                        title={
                          groupAll
                            ? groupRemovable
                              ? `取消全选「${group}」分组（先弹窗确认，基础权限保留）`
                              : `「${group}」分组全是预设基础权限，不能整组关闭`
                            : `全选开通「${group}」分组全部 ${groupPerms.length} 项权限（先弹窗确认）`
                        }
                      >
                        <input
                          type="checkbox"
                          checked={groupAll}
                          ref={(el) => {
                            if (el) el.indeterminate = groupSome;
                          }}
                          disabled={!selected || Boolean(busy) || (groupAll && !groupRemovable)}
                          aria-label={`全选「${group}」分组权限`}
                          onChange={() => onGroupToggle(group, allRows)}
                        />
                      </label>
                      <button
                        type="button"
                        className="ua-group-head"
                        aria-expanded={groupOpen}
                        aria-controls={panelId}
                        onClick={() => toggleGroup(group)}
                      >
                        <span className="ua-chev" aria-hidden="true">›</span>
                        <span className="ua-group-name">{group}</span>
                        <span className="ua-group-preview">
                          {allRows.map((m) => m.name).join(" · ")}
                        </span>
                        <span className="ua-group-counts">
                          全开 {allRows.filter((m) => m.status === "open").length} 个 · 部分开通{" "}
                          {allRows.filter((m) => m.status === "partial").length} 个 · 未开{" "}
                          {allRows.filter((m) => m.status === "closed").length} 个
                          {filtering && rows.length !== allRows.length
                            ? ` · 命中 ${rows.length} 个`
                            : ""}
                        </span>
                      </button>
                    </h2>
                    <div
                      id={panelId}
                      role="region"
                      aria-label={`${group}的模块`}
                      className={`ua-group-body${groupOpen ? " is-open" : ""}`}
                    >
                      <div className="ua-group-body-inner">
                    <div className="ua-list">
                      {rows.map((m) => {
                        const isOpen = expanded.has(m.name);
                        const removable =
                          m.status !== "open" ||
                          m.perms.some((p) => !baselineOf(p) && grantOf(p) !== "none");
                        return (
                          <div className="ua-module" key={m.name}>
                            <div className="ua-module-row">
                              <button
                                type="button"
                                className="ua-chevron"
                                aria-expanded={isOpen}
                                aria-label={`${isOpen ? "收起" : "展开"}「${m.name}」的权限细项`}
                                onClick={() =>
                                  setExpanded((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(m.name)) next.delete(m.name);
                                    else next.add(m.name);
                                    return next;
                                  })
                                }
                              >
                                <span className="ua-chev" aria-hidden="true">
                                  ›
                                </span>
                              </button>
                              <button
                                type="button"
                                className="ua-module-main"
                                aria-expanded={isOpen}
                                aria-label={`${isOpen ? "收起" : "展开"}「${m.name}」的权限细项`}
                                onClick={() =>
                                  setExpanded((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(m.name)) next.delete(m.name);
                                    else next.add(m.name);
                                    return next;
                                  })
                                }
                              >
                                <span className="ua-module-name">{m.name}</span>
                                <span className="ua-module-desc">
                                  {MODULE_DESC[m.name] || "该模块的权限项"}
                                </span>
                              </button>
                              {!removable && <span className="ua-lock-note">🔒 基础锁定</span>}
                              {m.status === "partial" && (
                                <span
                                  className="ua-partial-note"
                                  title={`这个模块只开了 ${m.granted}/${m.perms.length} 项权限，所以开关停在中间。点开关可以把剩下的补齐（先弹窗确认），或展开模块逐项开关。`}
                                >
                                  部分开通
                                </span>
                              )}
                              <span className="ua-module-count">
                                <b>{m.granted}</b>/{m.perms.length} 项
                              </span>
                              <Switch
                                state={
                                  m.status === "open"
                                    ? "on"
                                    : m.status === "partial"
                                      ? "partial"
                                      : "off"
                                }
                                disabled={!selected || Boolean(busy) || !removable}
                                locked={!removable}
                                label={
                                  m.status === "partial"
                                    ? `「${m.name}」部分开通（${m.granted}/${m.perms.length} 项），补齐全部权限`
                                    : `${m.status === "open" ? "关闭" : "开通"}「${m.name}」模块`
                                }
                                title={
                                  !removable
                                    ? "这个模块全是预设基础权限，不能整包关闭"
                                    : m.status === "open"
                                      ? "已全部开通。点开关关闭整个模块（先弹窗确认）"
                                      : m.status === "partial"
                                        ? `部分开通：只开了 ${m.granted}/${m.perms.length} 项，开关停在中间。点开关把剩下的补齐（先弹窗确认，已开的不动）；想逐项改就展开模块。`
                                        : "未开通。点开关开通整个模块（先弹窗确认每一项）"
                                }
                                onClick={() => onModuleSwitch(m)}
                              />
                            </div>
                            {isOpen && (
                              <div className="ua-perms">
                                {m.perms.map((p) => {
                                  const grant = grantOf(p);
                                  const floor = baselineOf(p);
                                  const danger = isDanger(p);
                                  const beyond = beyondPreset(p);
                                  // 预设角色范围上限就是基础范围：下拉只留这一档
                                  // （存量保存了更宽范围时多留当前档，可改回上限）。
                                  const scopeOptions = isPresetRole
                                    ? [...new Set([floor, grant].filter((s): s is string => Boolean(s) && s !== "none"))]
                                    : (p.scopeModes?.length ? p.scopeModes : ["tenant"]).filter(
                                        (s) => !floor || scopeCovers(s, floor),
                                      );
                                  return (
                                    <div className="ua-perm" key={p.code}>
                                      <span className={`ua-perm-name${danger ? " is-danger" : ""}`}>
                                        {p.name}
                                      </span>
                                      {riskBadge(p)}
                                      {floor && (
                                        <span
                                          className="ua-perm-lock"
                                          title={`系统预设基础权限，范围固定${SCOPE_LABEL[floor] || "其他范围"}，不能关`}
                                        >
                                          基础权限
                                        </span>
                                      )}
                                      {beyond && (
                                        <span
                                          className="ua-perm-lock"
                                          title={`超出了「${selected?.name}」的预设上限，开了也不会生效；真要给请把成员改成更高角色，或调整预设矩阵`}
                                        >
                                          超出预设
                                        </span>
                                      )}
                                      <span className="ua-perm-scope">
                                        {grant !== "none" ? (
                                          <Select
                                            aria-label={`「${p.name}」的数据范围`}
                                            value={grant}
                                            disabled={Boolean(busy) || beyond || scopeOptions.length <= 1}
                                            onChange={(e) => onScopeChange(p, e.target.value)}
                                          >
                                            {scopeOptions.map((s) => (
                                              <option key={s} value={s}>
                                                {SCOPE_LABEL[s] || "其他范围"}
                                              </option>
                                            ))}
                                            {!scopeOptions.includes(grant) && (
                                              <option value={grant}>
                                                {SCOPE_LABEL[grant] || "其他范围"}
                                              </option>
                                            )}
                                          </Select>
                                        ) : (
                                          <span className="ua-perm-off">未授权</span>
                                        )}
                                        {grant !== effectiveOf(p) && (
                                          <span className="ua-perm-off" title="已保存范围超过该角色上限，实际生效以右侧为准">已保存但不生效，实际：{SCOPE_LABEL[effectiveOf(p)] || "未授权"}</span>
                                        )}
                                      </span>
                                      <Switch
                                        small
                                        state={grant !== "none" ? "on" : "off"}
                                        disabled={!selected || Boolean(busy) || Boolean(floor) || (beyond && grant === "none")}
                                        locked={Boolean(floor) || (beyond && grant === "none")}
                                        label={`${grant !== "none" ? "关闭" : "开通"}「${p.name}」`}
                                        title={
                                          floor
                                            ? "系统预设基础权限，不能关"
                                            : beyond && grant === "none"
                                              ? `超出了「${selected?.name}」的预设上限，开了也不会生效；真要给请把成员改成更高角色，或调整预设矩阵`
                                              : grant !== "none"
                                              ? "关闭这一项"
                                              : danger
                                                ? "危险权限，开通前先确认"
                                                : `开通这一项（默认${SCOPE_LABEL[defaultScope(p)]}）`
                                        }
                                        onClick={() => onPermSwitch(m, p)}
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {pending && selected && (
        <Modal title={pending.title} onClose={() => !busy && setPending(null)}>
          <p style={{ margin: "0 0 4px", fontSize: 14, lineHeight: 1.6 }}>
            角色「<b>{selected.name}</b>」
            {selected.is_protected ? "（系统预设）" : ""}里有 {selected.memberCount ?? 0}{" "}
            名成员，
            {pending.kind === "grant"
              ? `确认后他们将新增下面 ${pending.items.length} 项权限：`
              : `确认后他们将失去下面 ${pending.items.length} 项权限：`}
          </p>
          {pending.kind === "grant" && (
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              范围默认给最窄的可用档，需要放大可以在每一项右侧改。
            </p>
          )}
          <div className="ua-confirm-list">
            {pending.items.map((p) => (
              <div className="ua-confirm-item" key={p.code}>
                <span className={`ua-perm-name${isDanger(p) ? " is-danger" : ""}`}>
                  {p.module} · {p.name}
                </span>
                {riskBadge(p)}
                {pending.kind === "grant" ? (
                  <Select
                    aria-label={`「${p.name}」开通后的数据范围`}
                    value={pending.scopes[p.code] || defaultScope(p)}
                    disabled={Boolean(busy) || (isPresetRole && Boolean(baselineOf(p)))}
                    onChange={(e) =>
                      setPending((prev) =>
                        prev
                          ? { ...prev, scopes: { ...prev.scopes, [p.code]: e.target.value } }
                          : prev,
                      )
                    }
                  >
                    {(isPresetRole && baselineOf(p)
                      ? [baselineOf(p)!]
                      : p.scopeModes?.length
                        ? p.scopeModes
                        : ["tenant"]
                    ).map((s) => (
                      <option key={s} value={s}>
                        {SCOPE_LABEL[s] || "其他范围"}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span style={{ color: "var(--muted)", flex: "none" }}>
                    现在是{SCOPE_LABEL[grantOf(p)] || "其他范围"}
                  </span>
                )}
              </div>
            ))}
          </div>
          {pending.retained.length > 0 && (
            <p style={{ margin: "0 0 4px", fontSize: 13, color: "var(--muted)", lineHeight: 1.6 }}>
              下面 {pending.retained.length} 项是系统预设基础权限，关不掉、会保留：
              {pending.retained.map((p) => p.name).join("、")}。
            </p>
          )}
          {pendingDanger.length > 0 && pending.kind === "grant" && (
            <div className="ua-warn">
              <b>注意：</b>其中 {pendingDanger.length} 项是危险权限（
              {pendingDanger.map((p) => p.name).join("、")}
              ），开通后该角色成员就能做这些事。拿不准就先取消，展开模块只开需要的细项。
            </div>
          )}
          {pendingBeyondPreset.length > 0 && (
            <div className="ua-warn">
              <b>预设角色提醒：</b>这 {pendingBeyondPreset.length}{" "}
              项超出了「{selected.name}」的预设定位，系统上限可能会拦住、开通了也可能不生效。
              真要给这类权限，请把成员改成更高角色，或调整预设矩阵。
            </div>
          )}
          {formError && (
            <div className="ua-banner is-err" role="alert" style={{ marginTop: 10 }}>
              <span>{formError}</span>
            </div>
          )}
          <div className="modal-actions ua-confirm-actions">
            <Button variant="subtle" disabled={Boolean(busy)} onClick={() => setPending(null)}>
              取消
            </Button>
            <Button
              variant={pending.kind === "revoke" ? "danger" : "primary"}
              disabled={Boolean(busy)}
              onClick={() => void confirmPending()}
            >
              {busy
                ? "保存中…"
                : pending.kind === "grant"
                  ? `确认开通 ${pending.items.length} 项`
                  : `确认关闭 ${pending.items.length} 项`}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * 应用布局（仿 Ant Design Pro：侧边导航 + 顶栏 + 内容区）。
 *
 * 侧边栏是二级分组菜单（2026-12-07 改版，大哥反馈旧的 56 项平铺太长）：
 * 10 个一级分组可折叠，当前页所在分组在加载和跳转时自动展开；
 * 导航区自己独立滚动，再长的菜单也不会把整页顶出滚动条。
 * 路由切换时内容区自动回顶（之前点底部菜单进页面后停在页面底部，
 * 得手动滑上去，就是内容区 scrollTop 没复位）。
 */
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ROUTES, navigate, useRoute } from "../router";
import type { RouteName } from "../router";
import { subscribeCacheInvalidated, useAuth } from "../store";
import { apiClient } from "../api";
import { clearSensitiveLocalStorage } from "../../utils/session-cleanup";
import { ICONS } from "./icons";
import { GlobalSearch } from "./GlobalSearch";
import { useModuleConfig } from "../modules/useModuleConfig";
import { applyModuleConfig, loadModuleConfig, saveModuleConfig } from "../modules/themes";
import { TopbarActions } from "./TopbarActions";
import type { ColorMode, PaletteId } from "../modules/themes";

const FloatingTooltip = lazy(() => import("./FloatingTooltip").then((m) => ({ default: m.FloatingTooltip })));

/** 侧栏收起态悬浮提示（floating-ui，贴边自动翻面；展开态不挂、也不下载 chunk）。 */
function SidebarTip({ label, enabled, children }: { label: string; enabled: boolean; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return (
    <Suspense fallback={<>{children}</>}>
      <FloatingTooltip label={label}>{children as never}</FloatingTooltip>
    </Suspense>
  );
}

/**
 * 导航预取：鼠标悬停/键盘聚焦到菜单项时提前下载该页 chunk，
 * 点下去不用再等下载（慢网下页面 chunk 曾经要等几秒才出内容）。
 * 只预取高频核心页，避免一悬停就把全部页面都拉下来。
 */
const PREFETCH: Partial<Record<RouteName, () => Promise<unknown>>> = {
  dashboard: () => import("../pages/Dashboard"),
  customers: () => import("../pages/Customers"),
  leads: () => import("../pages/Leads"),
  deals: () => import("../pages/Deals"),
  orders: () => import("../pages/Orders"),
  shipments: () => import("../pages/Shipments"),
  products: () => import("../pages/Products"),
  documents: () => import("../pages/Documents"),
  reports: () => import("../pages/Reports"),
  pool: () => import("../pages/CustomerPool"),
  todo: () => import("../pages/Todo"),
  mail: () => import("../pages/Mail"),
};
const prefetched = new Set<RouteName>();
function prefetchRoute(name: RouteName) {
  if (prefetched.has(name) || !PREFETCH[name]) return;
  prefetched.add(name);
  void PREFETCH[name]!().catch(() => prefetched.delete(name));
}

interface NavGroup {
  key: string;
  label: string;
  icon: string;
  items: RouteName[];
}

// 一级分组（巡检 C 批导航去重）：与同组页面高度重复的入口不再占侧边栏——
 // 组织架构（成员管理/成员授权已覆盖）、同行管理（竞争公司页互链）、对接中心
 //（集成中心互链）、数据库维护（维护中心互链）只保留路由与页首互链，不删功能；
 // 新增路由没进表会落到“其他”兜底组，NAV_HIDDEN 里的不会。
const NAV_HIDDEN = new Set<RouteName>(["org", "peers", "exchange", "db-maintenance"]);
const NAV_GROUPS: NavGroup[] = [
  { key: "overview", label: "概览", icon: "dashboard", items: ["dashboard"] },
  {
    key: "customers",
    label: "客户管理",
    icon: "customers",
    items: ["customers", "leads", "deals", "pool", "suppliers"],
  },
  {
    key: "sales",
    label: "销售管理",
    icon: "deals",
    items: ["products", "orders", "reports", "documents", "shipments"],
  },
  {
    key: "org",
    label: "组织管理",
    icon: "users",
    items: ["roles", "member-auth", "members", "approvals", "approval-workflows", "permission-audit"],
  },
  {
    key: "office",
    label: "日常办公",
    icon: "files",
    items: ["notifications", "reminders", "todo", "daily-reports", "memos", "mail", "files"],
  },
  {
    key: "acquisition",
    label: "获客中心",
    icon: "leads",
    items: ["lead-finder", "prospect-list", "auto-flow", "lead-ads", "independent-sites", "whatsapp-plugin", "global-map"],
  },
  {
    key: "intel",
    label: "竞争情报",
    icon: "customers",
    items: ["competitors", "cases", "problems", "leaderboard"],
  },
  {
    key: "ai",
    label: "AI 助手",
    icon: "ai",
    items: ["ai", "ai-config", "ai-agent", "agent-skills", "sales-skill-center", "kb-training", "exams", "sales-distillation"],
  },
  {
    key: "integrations",
    label: "集成设置",
    icon: "settings",
    items: ["integration-center", "wecom", "knowledge", "settings"],
  },
  {
    key: "system",
    label: "系统管理",
    icon: "wrench",
    items: ["plan-tasks", "logs", "ui-access", "maintenance-center", "profile", "tools", "module-config", "platform-ops"],
  },
];

function groupOfRoute(name: RouteName): NavGroup | undefined {
  return NAV_GROUPS.find((g) => g.items.includes(name));
}

export function Layout({ children }: { children: ReactNode }) {
  const route = useRoute();
  const moduleConfig = useModuleConfig();
  function changeColorMode(colorMode: ColorMode) {
    const next = { ...loadModuleConfig(), colorMode };
    applyModuleConfig(next);
    saveModuleConfig(next);
  }
  function changePalette(palette: PaletteId) {
    const next = { ...loadModuleConfig(), palette };
    applyModuleConfig(next);
    saveModuleConfig(next);
  }
  function changeWeatherBg(weatherBg: boolean) {
    const next = { ...loadModuleConfig(), weatherBg };
    applyModuleConfig(next);
    saveModuleConfig(next);
  }
  const { user, loading } = useAuth();
  // 平台运营入口仅平台账号可见：探活权限能力，source=platform 才显示，
  // 普通账号（含公司管理员）侧边栏不暴露该入口。探活失败一律隐藏。
  const [isPlatform, setIsPlatform] = useState(false);
  const [navBadges, setNavBadges] = useState<Partial<Record<RouteName, number>>>({});
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () => {
      void Promise.allSettled([
        apiClient<{ unreadCount?: number }>("/api/internal-messages/unread-count"),
        apiClient<{ tasks?: unknown[] }>("/api/v1/approval-tasks?status=pending"),
        // 单据三方审批不在通用审批任务里：角标须把待审单据也算上，
        // 否则财务有单据待投票、侧栏审批角标仍是 0。
        apiClient<{ documents?: Array<{ status: string; submittedBy?: string; ownerId?: string; approvalVotes?: Array<{ userId?: string; role?: string }> }>; total?: number }>("/api/trade-documents?status=pending_approval&page=1&pageSize=200"),
        apiClient<{ todos?: Array<{ done?: boolean; historyAt?: string }> }>("/api/todos"),
      ]).then(([n, a, d, t]) => {
        if (cancelled) return;
        setNavBadges({
          notifications: n.status === "fulfilled" ? Math.max(0, Number(n.value.unreadCount) || 0) : 0,
          approvals: (a.status === "fulfilled" ? (a.value.tasks?.length ?? 0) : 0)
            + (d.status === "fulfilled"
              ? (d.value.documents ?? []).filter((doc) =>
                  ["finance", "manager", "admin", "super_admin"].includes(user.role)
                  && doc.submittedBy !== user.id && doc.ownerId !== user.id
                  && !(doc.approvalVotes ?? []).some((v) => v.userId === user.id)).length
              : 0),
          todo: t.status === "fulfilled" ? (t.value.todos ?? []).filter((x) => !x.done && !x.historyAt).length : 0,
        });
      });
    };
    load();
    const id = window.setInterval(load, 60000);
    // 即时同步：待办/审批/通知在本页增删改后会 invalidate 对应缓存，
    // 角标立刻重取，不再等 60 秒轮询（1214 复查残留）。防抖合并连发失效。
    let debounce: number | undefined;
    const unsubscribe = subscribeCacheInvalidated((prefix) => {
      const prefixes = prefix === undefined ? [] : Array.isArray(prefix) ? prefix : [prefix];
      if (prefixes.length && !prefixes.some((item) => /^(todos|approvals|approval-tasks|notifications|internal-messages)/.test(item))) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(load, 150);
    });
    return () => { cancelled = true; window.clearInterval(id); window.clearTimeout(debounce); unsubscribe(); };
  }, [user?.id]);
  useEffect(() => {
    if (!user || user.role !== "super_admin") { setIsPlatform(false); return; }
    let cancelled = false;
    apiClient<{ snapshot?: { source?: string } }>("/api/iam/capabilities")
      .then((r) => { if (!cancelled) setIsPlatform(r.snapshot?.source === "platform"); })
      .catch(() => { if (!cancelled) setIsPlatform(false); });
    return () => { cancelled = true; };
  }, [user?.id, user?.role]);
  // 导航按路由 allowedRoles 放行（每个路由都显式声明，见 router.tsx 角色口径）。
  const visibleRoutes = ROUTES.filter(
    (r) => (!r.platformOnly || isPlatform)
      && Boolean(user && r.allowedRoles.includes(user.role)),
  );
  const byName = new Map(visibleRoutes.map((r) => [r.name, r]));

  // 分组只保留至少有一个可见页面的；空分组直接不渲染。
  const groups = NAV_GROUPS.map((g) => ({
    ...g,
    routes: g.items
      .map((n) => byName.get(n))
      .filter((r): r is (typeof ROUTES)[number] => Boolean(r)),
  })).filter((g) => g.routes.length > 0);

  // 兜底：将来 router 新增页面但没进分组表，也要能点到，不丢功能。
  const groupedNames = new Set(NAV_GROUPS.flatMap((g) => g.items));
  const ungrouped = visibleRoutes.filter((r) => !groupedNames.has(r.name) && !NAV_HIDDEN.has(r.name));

  // 默认只展开当前页所在分组，其余收起，侧边栏一屏能看到全部 10 个分组。
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const g = groupOfRoute(route.name);
    return new Set(g ? [g.key] : []);
  });

  // 视频动效 Blur-to-clear：侧边栏 logo 图加载时 700ms 从 blur(14px) 到清晰
  const [logoLoaded, setLogoLoaded] = useState(false);

  // 手机版：侧边栏收起为抽屉，点汉堡按钮滑进来
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // 桌面版：侧边栏收成图标栏（费纸张第 9 集方法 1），状态记 localStorage，刷新后还在
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("anywhere-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  function toggleCollapsed() {
    setCollapsed((v) => {
      const next = !v;
      try {
        window.localStorage.setItem("anywhere-sidebar-collapsed", next ? "1" : "0");
      } catch {
        // 记不住也不影响使用
      }
      return next;
    });
  }

  const navRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);

  // 路由切换（只看页面名，查询串变化如开抽屉不触发）：
  // 1) 内容区回顶——之前点底部菜单后页面停在底部，就是这里没复位；
  //    再加 window.scrollTo 兜底，防整页滚动条残留。
  // 2) 当前页所在分组自动展开。
  // 3) 等一帧（分组展开渲染完）再把当前项滚到侧边栏可见位置。
  // 4) 手机版：切页面后把侧边栏抽屉收起来。
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    window.scrollTo(0, 0);
    setSidebarOpen(false);
    const g = groupOfRoute(route.name);
    if (g) {
      setOpenGroups((prev) => (prev.has(g.key) ? prev : new Set(prev).add(g.key)));
    }
    // 分组展开动画 480ms，一帧时位置还没定，底部当前项会被收起条裁半截；
    // 动画结束后再滚，且留出底部间距。
    const timer = window.setTimeout(() => {
      navRef.current?.querySelector(".nav-item.active")?.scrollIntoView({ block: "nearest" });
    }, 520);
    return () => window.clearTimeout(timer);
  }, [route.name]);

  // Esc 收起：桌面图标栏 / 手机抽屉都收（输入框里按 Esc 不抢，留给表单取消）
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      // Esc 分层：弹窗/下拉/确认框开着时先关它们，侧栏不抢（否则一按全收）
      if (document.querySelector(".modal-backdrop, .topbar-dropdown, .stage-select-menu, [role='dialog'], [role='alertdialog']")) return;
      // Esc 只关手机抽屉；桌面侧栏收起是布局偏好，不绑取消键（免界面自己变了还持久化）
      setSidebarOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function toggleGroup(key: string) {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // 费纸张第 9 集：收起态下二级项是藏起来的，点分组头先把侧边栏展开
  // （再点一次才折叠分组），不展开就点不到二级项。
  function handleGroupClick(key: string) {
    if (collapsed) {
      setCollapsed(false);
      try {
        window.localStorage.setItem("anywhere-sidebar-collapsed", "0");
      } catch {
        // 记不住也不影响使用
      }
      setOpenGroups((prev) => new Set(prev).add(key));
    } else {
      toggleGroup(key);
    }
  }

  async function logout() {
    try {
      await apiClient("/api/auth/logout", { method: "POST" });
    } catch {
      // 忽略登出错误，直接回登录页
    }
    clearSensitiveLocalStorage();
    window.location.hash = "#/login";
    window.location.reload();
  }
  return (
    <div className="app-shell">
      {sidebarOpen && <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar${sidebarOpen ? " open" : ""}${collapsed ? " collapsed" : ""}`}>
        <div className="brand">
          <img
            className={`brand-mark${logoLoaded ? " logo-clear" : " logo-blur"}`}
            src="/assets/anywhere-logo-256.webp"
            alt="Anywhere_CRM"
            onLoad={() => setLogoLoaded(true)}
            ref={(el) => {
              if (el && el.complete) setLogoLoaded(true);
            }}
          />
          <div className="brand-text">
            <div className="brand-name">Anywhere_CRM</div>
            <div className="brand-sub">外贸获客 CRM</div>
          </div>
        </div>
        <nav className="nav" ref={navRef}>
          {groups.map((g) => {
            const Icon = ICONS[g.icon];
            const open = openGroups.has(g.key);
            const active = g.routes.some((r) => r.name === route.name);
            // 分组角标汇总：组收起/侧栏收起时子项角标看不见，分组头显总和；
            // 组展开时子项各自显，分组头不重复。
            const groupBadge = g.routes.reduce((sum, r) => sum + (navBadges[r.name] ?? 0), 0);
            return (
              <div className="nav-group" key={g.key}>
                <SidebarTip label={g.label} enabled={collapsed}>
                <button
                  type="button"
                  className={`nav-group-header ${active ? "active-group" : ""}`}
                  aria-expanded={collapsed ? false : open}
                  aria-label={g.label}
                  onClick={() => handleGroupClick(g.key)}
                >
                  <span className="nav-icon">{Icon ? <Icon /> : null}</span>
                  <span className="nav-group-label">{g.label}</span>
                  {groupBadge > 0 && (collapsed || !open) && (
                    <span className="nav-count nav-count-group" aria-label={`${g.label}共 ${groupBadge} 项待处理`}>
                      {groupBadge > 99 ? "99+" : groupBadge}
                    </span>
                  )}
                  <span className={`nav-chevron ${open ? "open" : ""}`} aria-hidden="true" />
                </button>
                </SidebarTip>
                <div className={`nav-sub-wrap${open ? " is-open" : ""}`} aria-hidden={!open}>
                  <div className="nav-sub">
                    {g.routes.map((r, i) => {
                      const SubIcon = ICONS[r.icon];
                      return (
                        <button
                          key={r.name}
                          className={`nav-item ${route.name === r.name ? "active" : ""}`}
                          /* 费纸张第 7 集：选中高亮的 view-transition-name 按分组取，
                             同组同名＝滑动，跨组不同名＝淡入淡出 */
                          style={{ "--i": i } as CSSProperties}
                          onMouseEnter={() => prefetchRoute(r.name)}
                          onFocus={() => prefetchRoute(r.name)}
                          onClick={() => navigate(r.path)}
                          tabIndex={open ? undefined : -1}
                        >
                          <span className="nav-icon">{SubIcon ? <SubIcon /> : null}</span>
                          <span className="nav-item-label">{r.label}</span>
                          {(navBadges[r.name] ?? 0) > 0 && (
                            <span className="nav-count" aria-label={`${navBadges[r.name]} 项待处理`}>
                              {(navBadges[r.name] ?? 0) > 99 ? "99+" : navBadges[r.name]}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
          {ungrouped.length > 0 && (
            <div className="nav-group" key="other">
              <div className="nav-group-header active-group">
                <span className="nav-icon">{ICONS.files ? <ICONS.files /> : null}</span>
                <span className="nav-group-label">其他</span>
              </div>
              <div className="nav-sub">
                {ungrouped.map((r) => {
                  const SubIcon = ICONS[r.icon];
                  return (
                    <button
                      key={r.name}
                      className={`nav-item ${route.name === r.name ? "active" : ""}`}

                      onMouseEnter={() => prefetchRoute(r.name)}
                      onFocus={() => prefetchRoute(r.name)}
                      onClick={() => navigate(r.path)}
                    >
                      <span className="nav-icon">{SubIcon ? <SubIcon /> : null}</span>
                      <span className="nav-item-label">{r.label}</span>
                      {(navBadges[r.name] ?? 0) > 0 && (
                        <span className="nav-count" aria-label={`${navBadges[r.name]} 项待处理`}>
                          {(navBadges[r.name] ?? 0) > 99 ? "99+" : navBadges[r.name]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="nav-end-spacer" aria-hidden="true" />
        </nav>
        <div className="sidebar-foot">
          {/* 旧版已全部移植到新版，入口已去掉（2026-12-07，大哥确认只用新版） */}
          {/* 费纸张第 9 集：侧边栏收起开关在底部，收起态下只剩图标；
              图标收起时双箭头向左，展开时水平翻转（CSS scaleX），手机上隐藏。 */}
          <SidebarTip label="展开侧边栏" enabled={collapsed}>
          <button
            type="button"
            className="sidebar-collapse-btn"
            aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}
          >
            <span className="nav-icon" style={collapsed ? { transform: "scaleX(-1)" } : undefined}>
              {ICONS.collapse ? <ICONS.collapse /> : null}
            </span>
            <span className="collapse-label">{collapsed ? "展开侧边栏" : "收起侧边栏"}</span>
          </button>
          </SidebarTip>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="menu-btn"
            aria-label="打开菜单"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            {ICONS.menu ? <ICONS.menu /> : null}
          </button>
          <div className="topbar-title">
            {route.name === "not-found" ? "页面不存在" : ROUTES.find((r) => r.name === route.name)?.label ?? "仪表盘"}
          </div>
          <div style={{ flex: 1 }} />
          <GlobalSearch />
          {/* 顶栏三件套：主题单图标按钮 / 铃铛（紧挨头像）/ 头像菜单（姓名角色+个人主页+退出） */}
          {loading ? (
            <span className="topbar-user-name">加载中…</span>
          ) : (
            <TopbarActions
              user={user ? { name: user.name, role: user.role } : null}
              colorMode={moduleConfig.colorMode}
              onColorMode={changeColorMode}
              weatherBg={moduleConfig.weatherBg !== false}
              palette={moduleConfig.palette}
              onPalette={changePalette}
              onWeatherBg={changeWeatherBg}
              onLogout={() => void logout()}
            />
          )}
        </header>
        <main className="content" ref={contentRef}>{children}</main>
      </div>
    </div>
  );
}

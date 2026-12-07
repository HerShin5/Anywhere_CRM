/**
 * 应用布局（仿 Ant Design Pro：侧边导航 + 顶栏 + 内容区）。
 *
 * 侧边栏是二级分组菜单（2026-12-07 改版，大哥反馈旧的 56 项平铺太长）：
 * 10 个一级分组可折叠，当前页所在分组在加载和跳转时自动展开；
 * 导航区自己独立滚动，再长的菜单也不会把整页顶出滚动条。
 * 路由切换时内容区自动回顶（之前点底部菜单进页面后停在页面底部，
 * 得手动滑上去，就是内容区 scrollTop 没复位）。
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ROUTES, navigate, useRoute } from "../router";
import type { RouteName } from "../router";
import { useAuth } from "../store";
import { apiClient } from "../api";
import { ICONS } from "./icons";

interface NavGroup {
  key: string;
  label: string;
  icon: string;
  items: RouteName[];
}

// 一级分组：全部 56 个路由都在这里，一个不少（新增路由没进表会落到“其他”兜底组）。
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
    items: ["products", "orders", "commission", "reports", "documents", "shipments"],
  },
  {
    key: "org",
    label: "组织管理",
    icon: "users",
    items: ["roles", "member-auth", "org", "members", "approvals", "approval-workflows", "permission-audit"],
  },
  {
    key: "office",
    label: "日常办公",
    icon: "files",
    items: ["reminders", "todo", "daily-reports", "memos", "mail", "files"],
  },
  {
    key: "acquisition",
    label: "获客中心",
    icon: "leads",
    items: ["lead-finder", "prospect-list", "auto-flow", "lead-ads", "whatsapp-plugin", "global-map"],
  },
  {
    key: "intel",
    label: "竞争情报",
    icon: "customers",
    items: ["competitors", "cases", "problems", "peers", "leaderboard"],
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
    items: ["exchange", "integration-center", "wecom", "knowledge", "settings"],
  },
  {
    key: "system",
    label: "系统管理",
    icon: "wrench",
    items: ["plan-tasks", "db-maintenance", "logs", "ui-access", "maintenance-center", "profile", "tools"],
  },
];

function groupOfRoute(name: RouteName): NavGroup | undefined {
  return NAV_GROUPS.find((g) => g.items.includes(name));
}

export function Layout({ children }: { children: ReactNode }) {
  const route = useRoute();
  const { user, loading } = useAuth();
  // 仅管理员可见的导航（如成员管理）对普通成员隐藏；带 allowedRoles 的路由按名单放行
  // （成员管理：super_admin / admin / 销售主管可见，销售不可见）。
  const visibleRoutes = ROUTES.filter(
    (r) => !r.adminOnly || (user && (r.allowedRoles ?? ["admin", "super_admin"]).includes(user.role)),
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
  const ungrouped = visibleRoutes.filter((r) => !groupedNames.has(r.name));

  // 默认只展开当前页所在分组，其余收起，侧边栏一屏能看到全部 10 个分组。
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const g = groupOfRoute(route.name);
    return new Set(g ? [g.key] : []);
  });

  const navRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);

  // 路由切换（只看页面名，查询串变化如开抽屉不触发）：
  // 1) 内容区回顶——之前点底部菜单后页面停在底部，就是这里没复位；
  //    再加 window.scrollTo 兜底，防整页滚动条残留。
  // 2) 当前页所在分组自动展开。
  // 3) 等一帧（分组展开渲染完）再把当前项滚到侧边栏可见位置。
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    window.scrollTo(0, 0);
    const g = groupOfRoute(route.name);
    if (g) {
      setOpenGroups((prev) => (prev.has(g.key) ? prev : new Set(prev).add(g.key)));
    }
    const raf = requestAnimationFrame(() => {
      navRef.current?.querySelector(".nav-item.active")?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [route.name]);

  function toggleGroup(key: string) {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function logout() {
    try {
      await apiClient("/api/auth/logout", { method: "POST" });
    } catch {
      // 忽略登出错误，直接回登录页
    }
    localStorage.removeItem("gj-user");
    window.location.hash = "#/login";
    window.location.reload();
  }
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-mark" src="/assets/anywhere-logo.webp" alt="Anywhere" />
          <span className="brand-name">Anywhere</span>
        </div>
        <nav className="nav" ref={navRef}>
          {groups.map((g) => {
            const Icon = ICONS[g.icon];
            const open = openGroups.has(g.key);
            const active = g.routes.some((r) => r.name === route.name);
            return (
              <div className="nav-group" key={g.key}>
                <button
                  type="button"
                  className={`nav-group-header ${active ? "active-group" : ""}`}
                  aria-expanded={open}
                  onClick={() => toggleGroup(g.key)}
                >
                  <span className="nav-icon">{Icon ? <Icon /> : null}</span>
                  <span className="nav-group-label">{g.label}</span>
                  <span className={`nav-chevron ${open ? "open" : ""}`} aria-hidden="true" />
                </button>
                {open && (
                  <div className="nav-sub">
                    {g.routes.map((r) => {
                      const SubIcon = ICONS[r.icon];
                      return (
                        <button
                          key={r.name}
                          className={`nav-item ${route.name === r.name ? "active" : ""}`}
                          onClick={() => navigate(r.path)}
                        >
                          <span className="nav-icon">{SubIcon ? <SubIcon /> : null}</span>
                          {r.label}
                        </button>
                      );
                    })}
                  </div>
                )}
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
                      onClick={() => navigate(r.path)}
                    >
                      <span className="nav-icon">{SubIcon ? <SubIcon /> : null}</span>
                      {r.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </nav>
        <div className="sidebar-foot">
          {/* 旧版已全部移植到新版，入口已去掉（2026-12-07，大哥确认只用新版） */}
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="topbar-title">
            {ROUTES.find((r) => r.name === route.name)?.label ?? "仪表盘"}
          </div>
          <div className="topbar-user">
            {loading ? "加载中…" : user ? `${user.name} · ${user.role}` : "未登录"}
            {user && (
              <button type="button" onClick={logout} className="btn btn-subtle btn-sm" style={{ marginLeft: 12 }}>
                退出
              </button>
            )}
          </div>
        </header>
        <main className="content" ref={contentRef}>{children}</main>
      </div>
    </div>
  );
}

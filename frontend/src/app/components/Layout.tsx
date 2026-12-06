/**
 * 应用布局（仿 Ant Design Pro：侧边导航 + 顶栏 + 内容区）。
 */
import type { ReactNode } from "react";
import { ROUTES, navigate, useRoute } from "../router";
import { useAuth } from "../store";
import { apiClient } from "../api";
import { ICONS } from "./icons";

export function Layout({ children }: { children: ReactNode }) {
  const route = useRoute();
  const { user, loading } = useAuth();
  // 仅管理员可见的导航（如成员管理）对普通成员隐藏；带 allowedRoles 的路由按名单放行
  // （成员管理：super_admin / admin / 销售主管可见，销售不可见）。
  const visibleRoutes = ROUTES.filter(
    (r) => !r.adminOnly || (user && (r.allowedRoles ?? ["admin", "super_admin"]).includes(user.role)),
  );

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
          <span className="brand-mark">S</span>
          <span className="brand-name">Service CRM</span>
        </div>
        <nav className="nav">
          {visibleRoutes.map((r) => {
            const Icon = ICONS[r.icon];
            return (
              <button
                key={r.name}
                className={`nav-item ${route.name === r.name ? "active" : ""}`}
                onClick={() => navigate(r.path)}
              >
                <span className="nav-icon">{Icon ? <Icon /> : null}</span>
                {r.label}
              </button>
            );
          })}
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
              <button
                type="button"
                onClick={logout}
                style={{ marginLeft: 12, height: 30, padding: "0 12px", border: "1px solid #d6d3d1", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13 }}
              >
                退出
              </button>
            )}
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}

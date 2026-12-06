/**
 * 应用布局（仿 Ant Design Pro：侧边导航 + 顶栏 + 内容区）。
 */
import type { ReactNode } from "react";
import { ROUTES, navigate, useRoute } from "../router";
import { useAuth } from "../store";
import { ICONS } from "./icons";

export function Layout({ children }: { children: ReactNode }) {
  const route = useRoute();
  const { user, loading } = useAuth();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span className="brand-name">Service CRM</span>
        </div>
        <nav className="nav">
          {ROUTES.map((r) => {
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
          <a href="/" className="legacy-link">
            ← 回旧版界面
          </a>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="topbar-title">
            {ROUTES.find((r) => r.name === route.name)?.label ?? "仪表盘"}
          </div>
          <div className="topbar-user">
            {loading ? "加载中…" : user ? `${user.name} · ${user.role}` : "未登录"}
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}

/**
 * 极简 hash 路由：零依赖，仿 React Router 的 useLocation / navigate 体验。
 * 路由形如 #/customers、#/deals、#/customers?id=xxx（详情用查询串开抽屉）。
 */
import { useEffect, useState } from "react";

export type RouteName =
  | "dashboard"
  | "customers"
  | "leads"
  | "deals"
  | "pool"
  | "suppliers"
  | "products"
  | "orders"
  | "commission"
  | "reports"
  | "documents"
  | "shipments"
  | "roles"
  | "member-auth"
  | "org"
  | "approvals"
  | "reminders"
  | "todo"
  | "daily-reports"
  | "memos"
  | "mail"
  | "files"
  | "ai"
  | "members"
  | "settings"
  | "login";

export const ROUTES: { name: RouteName; path: string; label: string; icon: string; adminOnly?: boolean }[] = [
  { name: "dashboard", path: "/dashboard", label: "仪表盘", icon: "dashboard" },
  { name: "customers", path: "/customers", label: "客户", icon: "customers" },
  { name: "leads", path: "/leads", label: "线索", icon: "leads" },
  { name: "deals", path: "/deals", label: "商机", icon: "deals" },
  { name: "pool", path: "/pool", label: "客户公池", icon: "customers" },
  { name: "suppliers", path: "/suppliers", label: "供应商", icon: "files" },
  { name: "products", path: "/products", label: "产品", icon: "files" },
  { name: "orders", path: "/orders", label: "订单", icon: "dashboard" },
  { name: "commission", path: "/commission", label: "提成", icon: "dashboard", adminOnly: true },
  { name: "reports", path: "/reports", label: "报表", icon: "dashboard" },
  { name: "documents", path: "/documents", label: "单据", icon: "files" },
  { name: "shipments", path: "/shipments", label: "发货", icon: "files" },
  { name: "roles", path: "/roles", label: "角色管理", icon: "users", adminOnly: true },
  { name: "member-auth", path: "/member-auth", label: "成员授权", icon: "users", adminOnly: true },
  { name: "org", path: "/org", label: "组织架构", icon: "users", adminOnly: true },
  { name: "approvals", path: "/approvals", label: "审批", icon: "dashboard" },
  { name: "reminders", path: "/reminders", label: "跟进提醒", icon: "leads" },
  { name: "todo", path: "/todo", label: "待办", icon: "dashboard" },
  { name: "daily-reports", path: "/daily-reports", label: "日报", icon: "files" },
  { name: "memos", path: "/memos", label: "备忘录", icon: "files" },
  { name: "mail", path: "/mail", label: "邮件中心", icon: "mail" },
  { name: "files", path: "/files", label: "文件中心", icon: "files" },
  { name: "ai", path: "/ai", label: "AI 管家", icon: "ai" },
  { name: "members", path: "/members", label: "成员管理", icon: "users", adminOnly: true },
  { name: "settings", path: "/settings", label: "设置", icon: "settings" },
];

// 登录页不进侧边栏，只用于路由解析
const ALL_ROUTES: { name: RouteName; path: string }[] = [
  ...ROUTES,
  { name: "login", path: "/login" },
];

export interface Route {
  name: RouteName;
  query: URLSearchParams;
}

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, "") || "/dashboard";
  const [path, queryString] = raw.split("?");
  const found = ALL_ROUTES.find((r) => r.path === path);
  return { name: (found?.name ?? "dashboard") as RouteName, query: new URLSearchParams(queryString || "") };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function navigate(path: string) {
  window.location.hash = `#${path}`;
}

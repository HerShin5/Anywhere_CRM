/**
 * 极简 hash 路由：零依赖，仿 React Router 的 useLocation / navigate 体验。
 * 路由形如 #/customers、#/deals、#/customers?id=xxx（详情用查询串开抽屉）。
 */
import { useEffect, useRef, useState } from "react";

export type RouteName =
  | "dashboard"
  | "customers"
  | "leads"
  | "deals"
  | "pool"
  | "suppliers"
  | "products"
  | "orders"
  | "reports"
  | "documents"
  | "shipments"
  | "roles"
  | "member-auth"
  | "org"
  | "approvals"
  | "reminders"
  | "notifications"
  | "todo"
  | "daily-reports"
  | "memos"
  | "mail"
  | "files"
  | "ai"
  | "members"
  | "settings"
  | "login"
  | "lead-finder"
  | "prospect-list"
  | "auto-flow"
  | "lead-ads"
  | "independent-sites"
  | "whatsapp-plugin"
  | "exchange"
  | "integration-center"
  | "knowledge"
  | "competitors"
  | "cases"
  | "problems"
  | "peers"
  | "leaderboard"
  | "plan-tasks"
  | "db-maintenance"
  | "logs"
  | "ui-access"
  | "permission-audit"
  | "approval-workflows"
  | "ai-config"
  | "sales-skill-center"
  | "kb-training"
  | "exams"
  | "wecom"
  | "tools"
  | "global-map"
  | "ai-agent"
  | "agent-skills"
  | "profile"
  | "maintenance-center"
  | "sales-distillation"
  | "module-config"
  | "platform-ops"
  | "not-found";

// 角色口径（2026-12-11 权限收紧）：每个路由必须显式写 allowedRoles，不许缺省。
// sales 只做销售；manager=销售+主管；finance 只做财务+通用；admin=销售+主管+财务；
// super_admin 全部。平台运营/维护中心/界面开通/系统日志/数据库维护/成员授权/
// 组织架构/搜客/集成中心/AI 智能体仅 super_admin。后端中央接口闸（role-gate.ts）同口径兜底。
export const ROUTES: { name: RouteName; path: string; label: string; icon: string; allowedRoles: string[]; platformOnly?: boolean }[] = [
  { name: "dashboard", path: "/dashboard", label: "仪表盘", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "customers", path: "/customers", label: "客户", icon: "customers", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "leads", path: "/leads", label: "线索", icon: "leads", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "deals", path: "/deals", label: "商机", icon: "deals", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "pool", path: "/pool", label: "客户公池", icon: "customers", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "suppliers", path: "/suppliers", label: "供应商", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "products", path: "/products", label: "产品", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "orders", path: "/orders", label: "订单", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "reports", path: "/reports", label: "报表", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "documents", path: "/documents", label: "单据", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "shipments", path: "/shipments", label: "发货", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "roles", path: "/roles", label: "角色管理", icon: "users", allowedRoles: ["super_admin"] },
  { name: "member-auth", path: "/member-auth", label: "成员授权", icon: "users", allowedRoles: ["super_admin"] },
  { name: "org", path: "/org", label: "组织架构", icon: "users", allowedRoles: ["super_admin"] },
  { name: "approvals", path: "/approvals", label: "审批", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "reminders", path: "/reminders", label: "跟进提醒", icon: "leads", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "notifications", path: "/notifications", label: "站内通知", icon: "bell", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "todo", path: "/todo", label: "待办", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "daily-reports", path: "/daily-reports", label: "日报", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "memos", path: "/memos", label: "备忘录", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "mail", path: "/mail", label: "邮件中心", icon: "mail", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "files", path: "/files", label: "文件中心", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "ai", path: "/ai", label: "AI 管家", icon: "ai", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "members", path: "/members", label: "成员管理", icon: "users", allowedRoles: ["super_admin", "admin", "manager"] },
  { name: "settings", path: "/settings", label: "设置", icon: "settings", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "lead-finder", path: "/lead-finder", label: "搜客", icon: "leads", allowedRoles: ["super_admin"] },
  { name: "prospect-list", path: "/prospect-list", label: "搜客清单", icon: "leads", allowedRoles: ["super_admin"] },
  { name: "auto-flow", path: "/auto-flow", label: "自动流获客", icon: "ai", allowedRoles: ["super_admin"] },
  { name: "lead-ads", path: "/lead-ads", label: "表单线索", icon: "mail", allowedRoles: ["super_admin"] },
  { name: "independent-sites", path: "/independent-sites", label: "独立站询盘", icon: "leads", allowedRoles: ["super_admin"] },
  { name: "whatsapp-plugin", path: "/whatsapp-plugin-embedded", label: "WhatsApp", icon: "mail", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "exchange", path: "/exchange", label: "对接中心", icon: "settings", allowedRoles: ["super_admin"] },
  { name: "integration-center", path: "/integration-center", label: "集成中心", icon: "settings", allowedRoles: ["super_admin"] },
  { name: "knowledge", path: "/knowledge", label: "资料维护", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "competitors", path: "/competitors", label: "竞争公司", icon: "users", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "cases", path: "/cases", label: "成功案例", icon: "files", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "problems", path: "/problems", label: "问题清单", icon: "dashboard", allowedRoles: ["super_admin"] },
  { name: "peers", path: "/peers", label: "同行管理", icon: "users", allowedRoles: ["super_admin"] },
  { name: "leaderboard", path: "/leaderboard", label: "排行", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "plan-tasks", path: "/plan-tasks", label: "计划任务", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "db-maintenance", path: "/db-maintenance", label: "数据库维护", icon: "settings", allowedRoles: ["super_admin"] },
  { name: "logs", path: "/logs", label: "系统日志", icon: "dashboard", allowedRoles: ["super_admin"] },
  { name: "ui-access", path: "/ui-access", label: "界面开通", icon: "users", allowedRoles: ["super_admin"] },
  { name: "permission-audit", path: "/permission-audit", label: "权限审计", icon: "users", allowedRoles: ["super_admin"] },
  { name: "approval-workflows", path: "/approval-workflows", label: "审批设置", icon: "settings", allowedRoles: ["super_admin"] },
  { name: "ai-config", path: "/ai-config", label: "AI 配置", icon: "ai", allowedRoles: ["super_admin"] },
  { name: "sales-skill-center", path: "/sales-skill-center", label: "销售技能中心", icon: "ai", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "kb-training", path: "/kb-training", label: "知识库训练", icon: "ai", allowedRoles: ["super_admin", "admin", "manager"] },
  { name: "exams", path: "/exams", label: "在线考试", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "wecom", path: "/wecom", label: "企业微信", icon: "mail", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "tools", path: "/tools", label: "小工具", icon: "settings", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "global-map", path: "/global-map", label: "地图搜商家", icon: "leads", allowedRoles: ["super_admin"] },
  { name: "ai-agent", path: "/ai-agent", label: "AI 智能体", icon: "ai", allowedRoles: ["super_admin"] },
  { name: "agent-skills", path: "/agent-skills", label: "智能体技能", icon: "ai", allowedRoles: ["super_admin"] },
  { name: "profile", path: "/profile", label: "个人主页", icon: "users", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  { name: "maintenance-center", path: "/maintenance-center", label: "维护中心", icon: "settings", allowedRoles: ["super_admin"] },
  { name: "sales-distillation", path: "/sales-distillation", label: "销售训练", icon: "dashboard", allowedRoles: ["super_admin", "admin", "manager", "sales"] },
  { name: "module-config", path: "/module-config", label: "模块化配置", icon: "wrench", allowedRoles: ["super_admin", "admin", "manager", "sales", "finance"] },
  // 平台运营：仅平台账号可见，Layout 探活 /api/iam/capabilities 后才显示入口
  { name: "platform-ops", path: "/platform-ops", label: "平台运营", icon: "settings", allowedRoles: ["super_admin"], platformOnly: true },
];

// 登录页不进侧边栏，只用于路由解析
const ALL_ROUTES: { name: RouteName; path: string }[] = [
  ...ROUTES,
  { name: "login", path: "/login" },
];

export interface Route {
  name: RouteName;
  query: URLSearchParams;
  /** 原始 hash 路径（未知路由提示页展示用户实际打开的地址用）。 */
  path: string;
}

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, "") || "/dashboard";
  const [path, queryString] = raw.split("?");
  const found = ALL_ROUTES.find((r) => r.path === path);
  // 未知地址不再静默回仪表盘（用户会以为自己点错/页面丢了）：明确报页面不存在。
  return { name: (found?.name ?? "not-found") as RouteName, query: new URLSearchParams(queryString || ""), path };
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (update: () => void) => void;
};

/**
 * 费纸张第 7 集：侧边栏选中高亮“组内滑动、跨组淡入淡出”，用 View Transitions 实现。
 * 路由切换时把状态更新包在 document.startViewTransition 里，浏览器拍新旧两帧：
 * 同名 pill（同组）做位置插值＝滑动，不同名（跨组）各自淡入淡出。
 * 降级：浏览器不支持 startViewTransition、或用户开了减动效，直接普通切换；
 * 只在页面名变化时用过渡，开抽屉这种只改查询串的切换不用（避免整页闪一下）。
 */
function supportsViewTransition(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof (document as DocumentWithViewTransition).startViewTransition === "function" &&
    typeof window !== "undefined" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseHash);
  const nameRef = useRef<RouteName>(route.name);
  useEffect(() => {
    const onChange = () => {
      const next = parseHash();
      const nameChanged = next.name !== nameRef.current;
      nameRef.current = next.name;
      if (!nameChanged) {
        setRoute(next);
        return;
      }
      // 不包 View Transition：nav 无 view-transition-name，包了只会等全页快照、高亮滞后。
      setRoute(next);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function navigate(path: string) {
  window.location.hash = `#${path}`;
}

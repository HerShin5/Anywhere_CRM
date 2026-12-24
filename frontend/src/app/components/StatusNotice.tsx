/**
 * 未开通 / 分工说明提示条（巡检 C 批统一口径）：
 * - NotEnabledNotice：功能没接通就明说「未开通/建设中」，不假装能用；
 * - PageRelationNotice：重复页页首讲清分工并互链，路由都保留。
 * 样式只用现有 CSS 变量，扁平细边框、无阴影（与全站视觉口径一致）。
 */
import type { ReactNode } from "react";
import { Badge } from "./ui";
import { ROUTES, navigate } from "../router";
import { useAuth } from "../store";

const boxStyle = {
  display: "flex",
  gap: 10,
  alignItems: "flex-start",
  flexWrap: "wrap" as const,
  border: "1px solid var(--line)",
  borderRadius: 10,
  padding: "10px 14px",
  background: "var(--surface-muted, var(--surface))",
  fontSize: 13,
  color: "var(--muted)",
  margin: 0,
};

export function NotEnabledNotice({
  title,
  children,
  badge = "未开通",
}: {
  title: string;
  children?: ReactNode;
  badge?: "未开通" | "建设中" | "未配置";
}) {
  return (
    <div role="note" data-not-enabled="true" style={boxStyle}>
      <Badge tone="amber" dot>
        {badge}
      </Badge>
      <span style={{ flex: 1, minWidth: 220 }}>
        <strong style={{ color: "var(--text)" }}>{title}</strong>
        {children ? <span> {children}</span> : null}
      </span>
    </div>
  );
}

export function PageRelationNotice({
  children,
  links = [],
}: {
  children: ReactNode;
  links?: { label: string; path: string }[];
}) {
  const { user } = useAuth();
  const visibleLinks = links.filter((l) => {
    const route = ROUTES.find((r) => r.path === l.path);
    return Boolean(user && route?.allowedRoles.includes(user.role));
  });
  return (
    <div role="note" data-page-relation="true" style={boxStyle}>
      <Badge tone="muted">分工说明</Badge>
      <span style={{ flex: 1, minWidth: 220 }}>{children}</span>
      {visibleLinks.map((l) => (
        <button
          key={l.path}
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => navigate(l.path)}
        >
          去「{l.label}」
        </button>
      ))}
    </div>
  );
}

/**
 * 三方审批进度（提成/单据共用）：财务 + 销售主管 + 老板三票，
 * 显示各自已批/驳回/待批与投票人。判定口径与后端 triple-approval.ts 一致，
 * 这里只管显示与按钮可见性，后端仍做最终校验。
 */
export type TripleApprovalRole = "finance" | "manager" | "super_admin";

export interface TripleApprovalVote {
  role: TripleApprovalRole;
  userId: string;
  userName: string;
  decision: "approve" | "reject";
  note?: string;
  votedAt?: string;
}

export const TRIPLE_APPROVAL_ROLES: Array<{ role: TripleApprovalRole; label: string }> = [
  { role: "finance", label: "财务" },
  { role: "manager", label: "销售主管" },
  { role: "super_admin", label: "老板" },
];

export function tripleRoleLabel(role: string): string {
  return TRIPLE_APPROVAL_ROLES.find((item) => item.role === role)?.label || role;
}

/** 当前用户此刻能不能投自己那一票（角色对、没投过、不是提交人/受益人）。 */
export function canCastTripleVote(
  user: { id: string; role: string } | null | undefined,
  votes: TripleApprovalVote[] | undefined,
  submitterIds: Array<string | undefined>,
): boolean {
  if (!user) return false;
  if (!TRIPLE_APPROVAL_ROLES.some((item) => item.role === user.role)) return false;
  if (submitterIds.filter(Boolean).includes(user.id)) return false;
  return !(votes || []).some((vote) => vote.role === user.role || vote.userId === user.id);
}

export function TripleApprovalProgress({ votes }: { votes?: TripleApprovalVote[] }) {
  const list = votes || [];
  return (
    <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
      {TRIPLE_APPROVAL_ROLES.map(({ role, label }) => {
        const vote = list.find((item) => item.role === role);
        const text = !vote
          ? `${label} 待批`
          : vote.decision === "approve"
            ? `${label} 已批 · ${vote.userName || vote.userId}`
            : `${label} 已驳回 · ${vote.userName || vote.userId}`;
        const color = !vote ? "var(--muted)" : vote.decision === "approve" ? "var(--green, #15803d)" : "var(--rose)";
        return (
          <span
            key={role}
            title={vote?.note ? `意见：${vote.note}` : undefined}
            style={{
              fontSize: 12,
              color,
              border: "1px solid var(--border, #e5e7eb)",
              borderRadius: 999,
              padding: "1px 8px",
              whiteSpace: "nowrap",
            }}
          >
            {text}
          </span>
        );
      })}
    </span>
  );
}

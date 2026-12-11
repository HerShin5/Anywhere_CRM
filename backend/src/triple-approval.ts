/**
 * 三方审批投票（提成计算单 / 外贸单据共用）。
 *
 * 大哥口径（2026-12-11）：财务(finance) + 销售主管(manager) + 老板(super_admin)
 * 三票必须集齐、且是三个不同账号各对应角色，才算通过，缺一不可；
 * 提交人不能批自己那一票；admin 不顶替任何一票（sales 同样无票）。
 * 任一票驳回即整体驳回（驳回必须写原因，由调用方校验）。
 *
 * 判定只看账号 role 字段，不依赖 IAM 权限矩阵（矩阵另一路在改，避免耦合）。
 * 票据以 JSON 数组存在业务行上（approval_votes_json 增量列），内存模式同结构，
 * 不走 iam/approval-service 的 MySQL 工作流引擎（那套内存模式不可用、且需配流程）。
 */
import type { Role, TripleApprovalRole, TripleApprovalVote } from "./types.js";

export const TRIPLE_APPROVAL_ROLES: TripleApprovalRole[] = ["finance", "manager", "super_admin"];

export const TRIPLE_APPROVAL_ROLE_LABELS: Record<TripleApprovalRole, string> = {
  finance: "财务",
  manager: "销售主管",
  super_admin: "老板"
};

export interface TripleApprovalVoter {
  id: string;
  name: string;
  role: Role;
}

export type CastVoteResult =
  | { ok: true; votes: TripleApprovalVote[]; complete: boolean; vote: TripleApprovalVote }
  | { ok: false; status: number; message: string };

/** 只保留结构合法的票，防历史脏数据/手工改库把进度算错。 */
export function sanitizeTripleApprovalVotes(raw: unknown): TripleApprovalVote[] {
  const list = typeof raw === "string" ? safeParse(raw) : raw;
  if (!Array.isArray(list)) return [];
  const votes: TripleApprovalVote[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const v = item as Record<string, unknown>;
    if (!TRIPLE_APPROVAL_ROLES.includes(v.role as TripleApprovalRole)) continue;
    if (v.decision !== "approve" && v.decision !== "reject") continue;
    if (typeof v.userId !== "string" || !v.userId) continue;
    votes.push({
      role: v.role as TripleApprovalRole,
      userId: v.userId,
      userName: typeof v.userName === "string" ? v.userName : "",
      decision: v.decision,
      note: typeof v.note === "string" ? v.note : "",
      votedAt: typeof v.votedAt === "string" ? v.votedAt : ""
    });
  }
  return votes;
}

function safeParse(text: string): unknown {
  try { return JSON.parse(text || "[]"); } catch { return []; }
}

/**
 * 三票是否集齐通过：三角色各有一张 approve 票，且三个账号互不相同。
 * 即使票据 JSON 被手工改过，同人三票也凑不齐。
 */
export function tripleApprovalComplete(votes: TripleApprovalVote[]): boolean {
  const approves = votes.filter((vote) => vote.decision === "approve");
  const roles = new Set(approves.map((vote) => vote.role));
  const users = new Set(approves.map((vote) => vote.userId));
  return TRIPLE_APPROVAL_ROLES.every((role) => roles.has(role)) && users.size >= 3;
}

export function tripleApprovalProgress(votes: TripleApprovalVote[]) {
  return TRIPLE_APPROVAL_ROLES.map((role) => ({
    role,
    label: TRIPLE_APPROVAL_ROLE_LABELS[role],
    vote: votes.find((vote) => vote.role === role) || null
  }));
}

/**
 * 投一票。submitterIds = 不能自批的账号（提交人/受益人/制单人，由调用方定）。
 * 不修改入参 votes，返回新数组；失败返回 HTTP 状态与中文原因。
 */
export function castTripleApprovalVote(input: {
  votes: TripleApprovalVote[];
  voter: TripleApprovalVoter;
  submitterIds: string[];
  decision: "approve" | "reject";
  note?: string;
  now?: string;
}): CastVoteResult {
  const { voter, decision } = input;
  const votes = sanitizeTripleApprovalVotes(input.votes);
  if (!TRIPLE_APPROVAL_ROLES.includes(voter.role as TripleApprovalRole)) {
    return {
      ok: false,
      status: 403,
      message: voter.role === "admin"
        ? "管理员不顶替三方审批的任何一票，需财务、销售主管、老板本人账号分别批准"
        : "只有财务、销售主管、老板可以参与三方审批"
    };
  }
  if (input.submitterIds.filter(Boolean).includes(voter.id)) {
    return { ok: false, status: 403, message: "提交人不能批准自己提交的单据/提成单" };
  }
  const role = voter.role as TripleApprovalRole;
  const sameRole = votes.find((vote) => vote.role === role);
  if (sameRole) {
    return {
      ok: false,
      status: 409,
      message: `${TRIPLE_APPROVAL_ROLE_LABELS[role]}票已由 ${sameRole.userName || sameRole.userId} 投出（${sameRole.decision === "approve" ? "批准" : "驳回"}），不能重复投票`
    };
  }
  const sameUser = votes.find((vote) => vote.userId === voter.id);
  if (sameUser) {
    return {
      ok: false,
      status: 409,
      message: `同一账号不能顶替两票：你已投过${TRIPLE_APPROVAL_ROLE_LABELS[sameUser.role]}票，三票必须是三个不同账号`
    };
  }
  const vote: TripleApprovalVote = {
    role,
    userId: voter.id,
    userName: voter.name,
    decision,
    note: String(input.note || "").trim().slice(0, 500),
    votedAt: input.now || new Date().toISOString()
  };
  const next = [...votes, vote];
  return { ok: true, votes: next, complete: decision === "approve" && tripleApprovalComplete(next), vote };
}

/** 投票人团队校验：财务/主管必须与单据同团队；老板(super_admin)同团队或平台账号(teamId=all)可投。 */
export function tripleApprovalTeamAllowed(voter: { role: Role; teamId: string }, entityTeamId: string): boolean {
  if (voter.teamId === entityTeamId) return true;
  return voter.role === "super_admin" && voter.teamId === "all";
}

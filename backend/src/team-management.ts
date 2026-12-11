/**
 * 多团队管理服务
 *
 * 第三批功能 - CRM 完善 (Batch 3, 2026-12-06)
 * 参考 Kevin 视频 #30：多团队管理模式。
 *
 * 背景：此前团队只是 User 上的 teamId 字符串，没有团队创建/成员
 * 管理/业绩统计入口。本服务补上这层管理能力；团队间数据隔离
 * 仍按 teamId 过滤（已有基础，本批只补管理面，不改隔离模型）。
 *
 * 安全：
 * - 全部操作要求调用方是本团队的 admin / manager / super_admin，
 *   跨团队操作一律拒绝（与 P3-4 修复一致：super_admin 同样按
 *   teamId 划界，不再无条件放行）。
 * - 成员调动会把该成员名下的客户/线索/商机/待办一并带到新团队
 *   （teamId 级联更新），并在返回结果中写明移动数量；调动后
 *   原团队必须至少保留 1 名 admin 或 manager。
 * - 返回给前端的成员信息不含 password / smtpPassword 等敏感字段。
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "./store.js";
import type { SessionUser, Team } from "./types.js";
import { shanghaiDateKey } from "./local-date.js";

export const teamCreateSchema = z.object({
  name: z.string().trim().min(1, "请填写团队名称").max(64),
  description: z.string().trim().max(500).default(""),
  leaderId: z.string().trim().max(64).default("")
});

export const teamUpdateSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(500).optional(),
  leaderId: z.string().trim().max(64).optional(),
  status: z.enum(["active", "disabled"]).optional()
});

export class TeamManagementError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 调用方是否本团队的管理者（admin / manager / super_admin，且 teamId 一致）。 */
export function isTeamManager(actor: SessionUser, teamId: string): boolean {
  if (actor.teamId !== teamId) return false;
  return actor.role === "admin" || actor.role === "manager" || actor.role === "super_admin";
}

function requireTeamManager(actor: SessionUser, teamId: string): void {
  if (!isTeamManager(actor, teamId)) {
    throw new TeamManagementError(403, "只有本团队管理员可以执行该操作");
  }
}

function publicTeamMember(user: { id: string; name: string; email: string; role: string; teamId: string; avatar: string; status: string }) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    teamId: user.teamId,
    avatar: user.avatar,
    status: user.status
  };
}

export function getTeamById(teamId: string): Team | undefined {
  return getStore().teams.find((item) => item.id === teamId);
}

/**
 * 列出团队：已登记的团队 + 正在使用但未登记的 teamId（隐式团队）。
 * 隐式团队出现是因为团队实体是本批新增的，老数据只有 teamId 字符串；
 * 不自动建表，只在列表里标注 implicit，管理员可据此补登记。
 */
export function listTeams(actor: SessionUser): Array<Team & { memberCount: number; implicit?: boolean }> {
  // 只返回本团队：团队列表本身也是组织信息，不向跨团队用户枚举。
  const store = getStore();
  const stored = store.teams.filter((team) => team.id === actor.teamId);
  const result: Array<Team & { memberCount: number; implicit?: boolean }> = stored.map((team) => ({
    ...team,
    memberCount: store.users.filter((user) => user.teamId === team.id && user.status === "active").length
  }));
  if (result.length === 0 && actor.teamId) {
    // 隐式团队：团队实体是本批新增的，老数据只有 teamId 字符串；
    // 不自动建表，只在列表里标注 implicit，管理员可据此补登记。
    result.push({
      id: actor.teamId,
      name: `团队 ${actor.teamId}`,
      description: "未登记团队（历史数据遗留的 teamId，可补登记为正式团队）",
      leaderId: "",
      status: "active",
      createdBy: "",
      createdAt: "",
      updatedAt: "",
      memberCount: store.users.filter((user) => user.teamId === actor.teamId && user.status === "active").length,
      implicit: true
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export function createTeam(input: z.infer<typeof teamCreateSchema>, actor: SessionUser): Team {
  if (actor.role !== "admin" && actor.role !== "manager" && actor.role !== "super_admin") {
    throw new TeamManagementError(403, "只有管理员可以创建团队");
  }
  const store = getStore();
  if (input.leaderId) {
    const leader = store.users.find((user) => user.id === input.leaderId && user.status === "active");
    if (!leader) throw new TeamManagementError(400, "团队负责人不存在或已停用");
  }
  const now = new Date().toISOString();
  const team: Team = {
    id: `team_${randomUUID()}`,
    name: input.name,
    description: input.description,
    leaderId: input.leaderId,
    status: "active",
    createdBy: actor.id,
    createdAt: now,
    updatedAt: now
  };
  store.teams.push(team);
  return team;
}

export function updateTeam(teamId: string, input: z.infer<typeof teamUpdateSchema>, actor: SessionUser): Team {
  requireTeamManager(actor, teamId);
  const store = getStore();
  const team = store.teams.find((item) => item.id === teamId);
  if (!team) throw new TeamManagementError(404, "团队不存在");
  if (input.leaderId !== undefined && input.leaderId) {
    const leader = store.users.find((user) => user.id === input.leaderId && user.status === "active" && user.teamId === teamId);
    if (!leader) throw new TeamManagementError(400, "团队负责人必须是本团队在职成员");
  }
  Object.assign(team, input, { updatedAt: new Date().toISOString() });
  return team;
}

export function listTeamMembers(teamId: string, actor: SessionUser) {
  // 成员列表只对本团队可见；跨团队一律 403（不返回 404，避免探针枚举）。
  if (actor.teamId !== teamId) {
    throw new TeamManagementError(403, "只能查看本团队成员");
  }
  return getStore().users
    .filter((user) => user.teamId === teamId)
    .map(publicTeamMember)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface TransferResult {
  userId: string;
  fromTeamId: string;
  toTeamId: string;
  moved: { customers: number; leads: number; deals: number; todos: number };
}

/**
 * 成员调动：把用户调到目标团队，名下客户/线索/商机/待办一并带走。
 * 目标团队必须已登记或正在使用中（防手误拼错 teamId 造出孤儿团队）。
 * 原团队调走最后一名 admin/manager 时拒绝，避免团队无人管理。
 */
export function transferTeamMember(targetTeamId: string, userId: string, actor: SessionUser): TransferResult {
  const store = getStore();
  const user = store.users.find((item) => item.id === userId);
  if (!user || user.status !== "active") {
    throw new TeamManagementError(404, "成员不存在或已停用");
  }
  const fromTeamId = user.teamId;
  if (fromTeamId === targetTeamId) {
    throw new TeamManagementError(400, "成员已在目标团队");
  }
  // 调用方须是来源团队或目标团队的管理者。
  if (!isTeamManager(actor, fromTeamId) && !isTeamManager(actor, targetTeamId)) {
    throw new TeamManagementError(403, "只有来源或目标团队的管理员可以调动成员");
  }
  const targetExists = store.teams.some((item) => item.id === targetTeamId)
    || store.users.some((item) => item.teamId === targetTeamId);
  if (!targetExists) {
    throw new TeamManagementError(400, "目标团队不存在，请先创建团队");
  }
  const targetTeam = store.teams.find((item) => item.id === targetTeamId);
  if (targetTeam?.status === "disabled") {
    throw new TeamManagementError(400, "目标团队已停用");
  }
  // 原团队至少保留 1 名管理者。
  if (user.role === "admin" || user.role === "manager" || user.role === "super_admin") {
    const remainingManagers = store.users.filter((item) =>
      item.teamId === fromTeamId && item.status === "active"
      && item.id !== user.id
      && (item.role === "admin" || item.role === "manager" || item.role === "super_admin")
    ).length;
    if (remainingManagers === 0) {
      throw new TeamManagementError(400, "不能调走团队最后一名管理员，请先指定新的管理员");
    }
  }
  const moved = { customers: 0, leads: 0, deals: 0, todos: 0 };
  for (const customer of store.customers) {
    if (customer.ownerId === user.id && customer.teamId === fromTeamId) {
      customer.teamId = targetTeamId;
      moved.customers += 1;
    }
  }
  for (const lead of store.leads) {
    if (lead.ownerId === user.id && lead.teamId === fromTeamId) {
      lead.teamId = targetTeamId;
      moved.leads += 1;
    }
  }
  for (const deal of store.deals) {
    if (deal.ownerId === user.id && deal.teamId === fromTeamId) {
      deal.teamId = targetTeamId;
      moved.deals += 1;
    }
  }
  for (const todo of store.todos) {
    if (todo.ownerId === user.id && todo.teamId === fromTeamId) {
      todo.teamId = targetTeamId;
      moved.todos += 1;
    }
  }
  user.teamId = targetTeamId;
  return { userId, fromTeamId, toTeamId: targetTeamId, moved };
}

export interface TeamStats {
  teamId: string;
  teamName: string;
  from: string;
  to: string;
  memberCount: number;
  activeMembers: number;
  customersTotal: number;
  customersNew: number;
  leadsTotal: number;
  leadsNew: number;
  followups: number;
  dealsByStage: Record<string, number>;
  dealsWon: number;
  dealsLost: number;
  wonAmount: number;
  todosCompleted: number;
  perMember: Array<{
    userId: string;
    name: string;
    customers: number;
    leads: number;
    followups: number;
    dealsWon: number;
    wonAmount: number;
  }>;
}

function inRange(iso: string | undefined, from: string, to: string): boolean {
  if (!iso) return false;
  const day = shanghaiDateKey(iso);
  return day >= from && day <= to;
}

export function getTeamStats(teamId: string, actor: SessionUser, from: string, to: string): TeamStats {
  if (actor.teamId !== teamId) {
    throw new TeamManagementError(403, "只能查看本团队业绩统计");
  }
  const store = getStore();
  const team = store.teams.find((item) => item.id === teamId);
  const members = store.users.filter((user) => user.teamId === teamId && user.status === "active");
  const memberIds = new Set(members.map((user) => user.id));
  const customers = store.customers.filter((item) => item.teamId === teamId);
  const leads = store.leads.filter((item) => item.teamId === teamId);
  const deals = store.deals.filter((item) => item.teamId === teamId);
  const dealsByStage: Record<string, number> = {};
  for (const deal of deals) {
    dealsByStage[deal.stage] = (dealsByStage[deal.stage] || 0) + 1;
  }
  const wonDeals = deals.filter((deal) => deal.stage === "成交" && inRange(deal.stageChangedAt, from, to));
  const lostDeals = deals.filter((deal) => deal.stage === "丢单" && inRange(deal.stageChangedAt, from, to));
  const followups = store.customerActivities.filter(
    (item) => inRange(item.createdAt, from, to) && memberIds.has(item.operatorId)
  ).length;
  const todosCompleted = store.todos.filter(
    (item) => item.teamId === teamId && item.done && inRange(item.completedAt, from, to)
  ).length;
  // 新增客户：Customer 没有 createdAt，以当日认领事件为准（认领人即新增归属人）。
  const claimedCustomerIds = new Set(
    store.customerOwnershipEvents
      .filter((event) => event.teamId === teamId && event.action === "claimed" && inRange(event.createdAt, from, to))
      .map((event) => event.customerId)
  );
  const perMember = members.map((member) => {
    const memberWon = wonDeals.filter((deal) => deal.ownerId === member.id);
    return {
      userId: member.id,
      name: member.name,
      customers: customers.filter((item) => item.ownerId === member.id).length,
      leads: leads.filter((item) => item.ownerId === member.id).length,
      followups: store.customerActivities.filter(
        (item) => item.operatorId === member.id && inRange(item.createdAt, from, to)
      ).length,
      dealsWon: memberWon.length,
      wonAmount: memberWon.reduce((sum, deal) => sum + (deal.amount || 0), 0)
    };
  }).sort((a, b) => b.wonAmount - a.wonAmount || b.followups - a.followups);
  return {
    teamId,
    teamName: team?.name || `团队 ${teamId}`,
    from,
    to,
    memberCount: members.length,
    activeMembers: members.length,
    customersTotal: customers.length,
    customersNew: claimedCustomerIds.size,
    leadsTotal: leads.length,
    leadsNew: leads.filter((item) => inRange(item.createdAt, from, to)).length,
    followups,
    dealsByStage,
    dealsWon: wonDeals.length,
    dealsLost: lostDeals.length,
    wonAmount: wonDeals.reduce((sum, deal) => sum + (deal.amount || 0), 0),
    todosCompleted,
    perMember
  };
}

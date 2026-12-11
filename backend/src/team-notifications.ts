/**
 * 团队站内信通知服务
 *
 * 第三批功能 - CRM 完善 (Batch 3, 2026-12-06)
 * 参考 Kevin 视频 #30：站内信。
 *
 * 现状：workspace.ts 已有站内信收发、未读数、标记已读；
 * server-core.createInternalNotification 已有新线索等系统通知。
 * 本服务补上缺失的三类通知：
 * 1. 客户分配通知：公池认领后通知本团队管理者。
 * 2. 商机提醒：管理者点对点提醒商机负责人跟进。
 * 3. 系统公告：管理者向全团队广播（一条 threadId，便于归组）。
 *
 * 安全：
 * - 全部只发给本团队成员，跨团队收件人一律跳过。
 * - 公告只允许本团队 admin / manager / super_admin 发起。
 * - 全部走 createInternalNotification（带 idempotencyKey 去重）。
 */

import { randomUUID } from "node:crypto";
import { createInternalNotification } from "./server-core.js";
import { getStore } from "./store.js";
import type { Customer, Deal, SessionUser } from "./types.js";
import { shanghaiToday } from "./local-date.js";

function teamManagers(teamId: string, excludeId?: string) {
  return getStore().users.filter((user) =>
    user.teamId === teamId
    && user.status === "active"
    && user.id !== excludeId
    && (user.role === "admin" || user.role === "manager" || user.role === "super_admin")
  );
}

/**
 * 客户认领通知：认领成功后通知本团队管理者（认领人本人除外）。
 * 由 customers.ts 认领接口调用；通知失败不影响认领结果
 * （createInternalNotification 是同步内存写入，不抛错）。
 */
export function notifyCustomerClaimed(customer: Customer, claimer: SessionUser): number {
  const managers = teamManagers(customer.teamId, claimer.id);
  let sent = 0;
  for (const manager of managers) {
    const message = createInternalNotification({
      senderId: claimer.id,
      recipientId: manager.id,
      teamId: manager.teamId,
      subject: `${claimer.name}认领了客户 ${customer.company}`,
      content: `${customer.company}（${customer.country || "国家未知"}，联系人 ${customer.contact || "未知"}）已由 ${claimer.name} 从公池认领。`,
      relatedType: "customer_assignment",
      relatedId: customer.id,
      idempotencyKey: `customer-claimed:${customer.id}:${claimer.id}:${manager.id}`
    });
    if (message) sent += 1;
  }
  return sent;
}

/**
 * 客户分配通知：管理者把客户指派给指定成员时调用。
 * 直接通知被指派人；若指派人与调用方是同一人则不发（防自发自收）。
 */
export function notifyCustomerAssigned(customer: Customer, assigneeId: string, assigner: SessionUser): boolean {
  if (assigneeId === assigner.id) return false;
  const assignee = getStore().users.find((user) => user.id === assigneeId && user.status === "active");
  if (!assignee || assignee.teamId !== customer.teamId) return false;
  const message = createInternalNotification({
    senderId: assigner.id,
    recipientId: assignee.id,
    teamId: assignee.teamId,
    subject: `${assigner.name}把客户 ${customer.company} 分配给你`,
    content: `${customer.company}（${customer.country || "国家未知"}，联系人 ${customer.contact || "未知"}）已分配给你，请及时跟进。`,
    relatedType: "customer_assignment",
    relatedId: customer.id,
    idempotencyKey: `customer-assigned:${customer.id}:${assignee.id}`
  });
  return Boolean(message);
}

/**
 * 商机提醒：管理者提醒商机负责人跟进某商机。
 * 只能提醒本团队的商机负责人；跨团队一律拒绝。
 */
export function notifyDealReminder(deal: Deal, actor: SessionUser, reason: string): boolean {
  if (actor.teamId !== deal.teamId) return false;
  if (actor.role !== "admin" && actor.role !== "manager" && actor.role !== "super_admin") return false;
  if (deal.ownerId === actor.id) return false;
  const owner = getStore().users.find((user) => user.id === deal.ownerId && user.status === "active");
  if (!owner) return false;
  const message = createInternalNotification({
    senderId: actor.id,
    recipientId: owner.id,
    teamId: owner.teamId,
    subject: `${actor.name}提醒你跟进商机 ${deal.title}`,
    content: reason.trim() || `商机 ${deal.title}（${deal.stage}，金额 ${deal.amount}）需要跟进，请尽快处理。`,
    relatedType: "deal_reminder",
    relatedId: deal.id,
    idempotencyKey: `deal-reminder:${deal.id}:${actor.id}:${shanghaiToday()}`
  });
  return Boolean(message);
}

export interface BroadcastResult {
  sent: number;
  recipients: number;
  threadId: string;
}

/**
 * 系统公告：向全团队在职成员广播（发起人除外）。
 * 同一条公告共用一个 threadId，便于前端归组展示。
 */
export function broadcastAnnouncement(teamId: string, sender: SessionUser, subject: string, content: string): BroadcastResult {
  if (sender.teamId !== teamId) {
    throw new Error("只能向本团队发送公告");
  }
  if (sender.role !== "admin" && sender.role !== "manager" && sender.role !== "super_admin") {
    throw new Error("只有本团队管理员可以发送公告");
  }
  const store = getStore();
  const recipients = store.users.filter((user) =>
    user.teamId === teamId && user.status === "active" && user.id !== sender.id
  );
  const threadId = `announcement_${randomUUID()}`;
  let sent = 0;
  for (const recipient of recipients) {
    const message = createInternalNotification({
      senderId: sender.id,
      recipientId: recipient.id,
      teamId: recipient.teamId,
      subject,
      content,
      relatedType: "announcement",
      relatedId: "",
      threadId,
      idempotencyKey: `announcement:${threadId}:${recipient.id}`
    });
    if (message) sent += 1;
  }
  return { sent, recipients: recipients.length, threadId };
}

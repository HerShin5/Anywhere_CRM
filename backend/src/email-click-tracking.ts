/**
 * 开发信链接点击追踪
 *
 * 背景：已有邮件打开追踪，但 Apple MPP（邮件隐私保护）会导致打开率虚高。
 * 链接点击追踪更准确——只有真人主动点击链接才会被记录，机器人预取不会触发。
 *
 * 功能：
 * - 记录每次点击的时间、目标链接、IP、设备、浏览器
 * - 按链接分别统计（哪个链接被点得最多）
 * - 结合打开 + 点击 + 回复，判断客户意向等级
 *
 * 意向等级：
 * - 高意向：打开 + 点击 + 回复
 * - 中意向：打开 + 点击（未回复）
 * - 低意向：只打开，没点击
 * - 无意向：未打开
 */

import { parseDeviceName, parseDeviceType, parseMailClient } from "./email-open-tracking.js";

export interface ClickRecord {
  id: string;
  messageId: string;
  teamId: string;
  ownerId: string;
  clickedAt: string;
  targetUrl: string;
  userAgent: string;
  deviceType: "desktop" | "mobile" | "tablet" | "unknown";
  deviceName: string;
  browser: string;
  mailClient: string;
  ipAddress: string;
}

export interface ClickStats {
  messageId: string;
  totalClicks: number;
  uniqueUrls: number;
  firstClickedAt: string | null;
  lastClickedAt: string | null;
  clicksByUrl: Array<{
    url: string;
    count: number;
    firstClickedAt: string;
    lastClickedAt: string;
  }>;
  clicksByDevice: Array<{
    deviceType: string;
    count: number;
  }>;
  clicks: ClickRecord[];
}

export type IntentLevel = "high" | "medium" | "low" | "none";

export interface EngagementSummary {
  messageId: string;
  opened: boolean;
  openCount: number;
  clicked: boolean;
  clickCount: number;
  replied: boolean;
  intentLevel: IntentLevel;
  intentLabel: string;
  intentReason: string;
}

/**
 * 从 User-Agent 解析浏览器
 */
export function parseBrowser(userAgent: string): string {
  const ua = userAgent || "";
  if (/edg/i.test(ua)) return "Edge";
  if (/chrome/i.test(ua) && !/edg/i.test(ua)) return "Chrome";
  if (/firefox/i.test(ua)) return "Firefox";
  if (/safari/i.test(ua) && !/chrome/i.test(ua)) return "Safari";
  if (/opera|opr/i.test(ua)) return "Opera";
  if (/msie|trident/i.test(ua)) return "IE";
  // 邮件客户端内嵌浏览器
  if (/googleimageproxy/i.test(ua)) return "Gmail 图片代理";
  if (/outlook/i.test(ua)) return "Outlook";
  return "未知浏览器";
}

/**
 * 构建一条点击记录
 */
export function buildClickRecord(
  messageId: string,
  teamId: string,
  ownerId: string,
  targetUrl: string,
  userAgent: string,
  ipAddress: string
): ClickRecord {
  return {
    id: `click_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    messageId,
    teamId,
    ownerId,
    clickedAt: new Date().toISOString(),
    targetUrl: targetUrl.slice(0, 900),
    userAgent: (userAgent || "").slice(0, 500),
    deviceType: parseDeviceType(userAgent),
    deviceName: parseDeviceName(userAgent),
    browser: parseBrowser(userAgent),
    mailClient: parseMailClient(userAgent),
    ipAddress: (ipAddress || "").slice(0, 45)
  };
}

/**
 * 计算点击率
 */
export function calculateClickRate(clickedCount: number, sentCount: number): number {
  if (sentCount <= 0) return 0;
  return Math.round((clickedCount / sentCount) * 100 * 100) / 100;
}

/**
 * 计算点击打开率（点击数 / 打开数）
 * 衡量邮件内容吸引力：打开了的人里，有多少人点了链接
 */
export function calculateClickToOpenRate(clickCount: number, openCount: number): number {
  if (openCount <= 0) return 0;
  return Math.round((clickCount / openCount) * 100 * 100) / 100;
}

/**
 * 按链接聚合点击统计
 */
export function aggregateClicksByUrl(clicks: ClickRecord[]): ClickStats["clicksByUrl"] {
  const map = new Map<string, { count: number; firstClickedAt: string; lastClickedAt: string }>();
  for (const click of clicks) {
    const existing = map.get(click.targetUrl);
    if (existing) {
      existing.count += 1;
      if (click.clickedAt < existing.firstClickedAt) existing.firstClickedAt = click.clickedAt;
      if (click.clickedAt > existing.lastClickedAt) existing.lastClickedAt = click.clickedAt;
    } else {
      map.set(click.targetUrl, {
        count: 1,
        firstClickedAt: click.clickedAt,
        lastClickedAt: click.clickedAt
      });
    }
  }
  return Array.from(map.entries())
    .map(([url, stats]) => ({ url, ...stats }))
    .sort((a, b) => b.count - a.count);
}

/**
 * 按设备聚合点击统计
 */
export function aggregateClicksByDevice(clicks: ClickRecord[]): ClickStats["clicksByDevice"] {
  const map = new Map<string, number>();
  for (const click of clicks) {
    map.set(click.deviceType, (map.get(click.deviceType) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([deviceType, count]) => ({ deviceType, count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * 构建一封邮件的完整点击统计
 */
export function buildClickStats(messageId: string, clicks: ClickRecord[]): ClickStats {
  const sorted = [...clicks].sort((a, b) => a.clickedAt.localeCompare(b.clickedAt));
  return {
    messageId,
    totalClicks: clicks.length,
    uniqueUrls: new Set(clicks.map((c) => c.targetUrl)).size,
    firstClickedAt: sorted.length > 0 ? sorted[0].clickedAt : null,
    lastClickedAt: sorted.length > 0 ? sorted[sorted.length - 1].clickedAt : null,
    clicksByUrl: aggregateClicksByUrl(clicks),
    clicksByDevice: aggregateClicksByDevice(clicks),
    clicks: sorted
  };
}

/**
 * 结合打开 + 点击 + 回复，判断客户意向等级
 *
 * - 高意向：打开 + 点击 + 回复（客户主动回了，肯定有兴趣）
 * - 中意向：打开 + 点击（点了链接看产品/报价，但还没回）
 * - 低意向：只打开，没点击（可能扫了一眼就关了）
 * - 无意向：未打开
 */
export function calculateIntentLevel(
  openCount: number,
  clickCount: number,
  replied: boolean
): EngagementSummary {
  const opened = openCount > 0;
  const clicked = clickCount > 0;
  let intentLevel: IntentLevel;
  let intentLabel: string;
  let intentReason: string;

  if (replied && opened) {
    intentLevel = "high";
    intentLabel = "高意向";
    intentReason = "客户已回复邮件，有明确沟通意愿";
  } else if (clicked && opened) {
    intentLevel = "medium";
    intentLabel = "中意向";
    intentReason = `客户打开邮件并点击了 ${clickCount} 次链接，正在了解产品`;
  } else if (opened) {
    intentLevel = "low";
    intentLabel = "低意向";
    intentReason = `客户打开了邮件 ${openCount} 次，但未点击任何链接`;
  } else {
    intentLevel = "none";
    intentLabel = "无意向";
    intentReason = "客户尚未打开邮件";
  }

  return {
    messageId: "",
    opened,
    openCount,
    clicked,
    clickCount,
    replied,
    intentLevel,
    intentLabel,
    intentReason
  };
}

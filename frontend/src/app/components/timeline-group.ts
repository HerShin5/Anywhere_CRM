/**
 * 客户详情时间线降噪（2026-12-11 大哥截图指出：18 条同一订单
 * 「更新订单条款/明细」刷屏、中栏无限拉长）。
 * 学 HubSpot 活动流的同类动态聚合：连续出现的同类系统动态
 * （订单/商机/回款/提成，标题+内容完全相同）折叠成一条带次数，
 * 可展开看每条；跟进/邮件/WhatsApp 是重要动态，永不折叠。
 */
import type { TimelineItem, TimelineType } from "../api";

/** 可折叠的系统动态类型；activity/email/whatsapp 不在此列。 */
export const FOLDABLE_TYPES: TimelineType[] = ["order", "deal", "payment", "commission"];

export interface TimelineGroup {
  /** 组内第一条（最新）的 id，作渲染 key 与展开状态键。 */
  key: string;
  /** 代表条目（最新一条），标题/类型/内容取它。 */
  head: TimelineItem;
  /** 组内全部条目，倒序（新→旧）；单条组长度为 1。 */
  items: TimelineItem[];
}

function foldKey(t: TimelineItem): string | null {
  if (!FOLDABLE_TYPES.includes(t.type)) return null;
  return `${t.type}|${t.title.trim()}|${(t.content || "").trim()}`;
}

/**
 * 把倒序时间线分组：仅折叠「连续」且同标题同内容的系统动态，
 * 中间插了重要动态就断组（不跨组吞并，顺序不乱）。
 * 连续 2 条起折叠；单条原样。
 */
export function groupTimelineItems(items: TimelineItem[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (const item of items) {
    const key = foldKey(item);
    const last = groups[groups.length - 1];
    if (key && last && last.items.length >= 1 && foldKey(last.head) === key) {
      last.items.push(item);
    } else {
      groups.push({ key: item.id, head: item, items: [item] });
    }
  }
  return groups;
}

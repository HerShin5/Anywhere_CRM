/**
 * 站内通知共享小工具：手机号打码 + 时间/角色文案。
 * 铃铛下拉、通知全页、设置页收件箱都走这里，保证全站打码口径一致。
 */

/**
 * 打码文本里的手机号：大陆 11 位（可带 +86、空格、连字符）显示 138****5678；
 * 国际长号码（+ 开头 10 位以上数字）只留头尾。日期、金额、短数字不动。
 */
export function maskPhoneNumbers(text?: string | null): string {
  const value = text || "";
  if (!value) return "";
  return value
    .replace(/(?:\+?86[\s-]?)?1[3-9](?:[\s-]?\d){9}(?!\d)/g, (m) => {
      const digits = m.replace(/\D/g, "").replace(/^86(?=1[3-9]\d{9}$)/, "");
      return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
    })
    .replace(/\+\d[\d\s-]{9,}\d/g, (m) => {
      const digits = m.replace(/\D/g, "");
      if (digits.length < 10) return m;
      return `+${digits.slice(0, 2)} ****${digits.slice(-2)}`;
    });
}

export interface InternalMessage {
  id: string;
  subject: string;
  content: string;
  senderId?: string;
  senderName?: string;
  sender?: { id?: string; name?: string; role?: string };
  readAt?: string;
  isRead?: boolean;
  createdAt?: string;
  relatedId?: string;
  dupCount?: number;
}

export function isUnread(m: InternalMessage): boolean {
  return !m.readAt && m.isRead !== true;
}

export function senderLabel(m: InternalMessage): string {
  return maskPhoneNumbers(m.sender?.name || m.senderName || "") || "系统";
}

/** 通知时间：今天只显时分，今年显月日时分，往年带年份（上海时区由浏览器本地时区决定）。 */
export function fmtNotificationTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}年${md} ${hm}`;
}

export const ROLE_LABELS: Record<string, string> = {
  super_admin: "超级管理员",
  admin: "管理员",
  manager: "销售主管",
  sales: "销售",
  finance: "财务",
};

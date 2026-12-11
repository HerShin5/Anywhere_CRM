/**
 * 业务“今天”的唯一口径：Asia/Shanghai（成都）本地日期，YYYY-MM-DD。
 *
 * 为什么单独一份：此前多处用 `new Date().toISOString().slice(0, 10)`，
 * 那是 UTC 日期，上海凌晨 0–8 点会比本地少一天，日报、单据日期、
 * 每日配额都会错位一天。以后凡是“今天 / 某时刻属于哪一天”的业务
 * 判断都走这里，不要再手写 toISOString 切片。
 *
 * 不要用在这里的：时间戳本身（createdAt 等仍存 UTC ISO）、日志、
 * 协议字段、纯日历运算的中间值——那些保持 UTC 不变。
 *
 * 前端有一份同实现：frontend/src/app/local-date.ts，改语义时两边同步。
 */

export const BUSINESS_TIME_ZONE = "Asia/Shanghai";

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

/**
 * 某个时刻在上海属于哪一天（YYYY-MM-DD）；无效输入返回 ""。
 * - 带时区的时间戳（Z / ±hh:mm）按上海时区换算；
 * - 纯日期（YYYY-MM-DD）与无时区的本地时间字符串按字面日期取，
 *   不依赖运行机器的时区设置。
 */
export function shanghaiDateKey(value: Date | string | number = new Date()): string {
  if (typeof value === "string") {
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
      return text.slice(0, 10);
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = formatter.formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** 上海今天（YYYY-MM-DD）。now 只为测试注入固定时钟。 */
export function shanghaiToday(now: Date = new Date()): string {
  return shanghaiDateKey(now);
}

/** 日期键加减天数（纯日历运算，跨月/跨年/闰年正确）；无效键返回 ""。 */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

/** 上海今天加减天数后的日期键（如“两天后到期”）。 */
export function shanghaiDateKeyPlusDays(days: number, now: Date = new Date()): string {
  return addDaysToDateKey(shanghaiToday(now), days);
}

/** 日期键所在月的最后一天（如月报 periodEnd）；无效键返回 ""。 */
export function monthEndDateKey(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(dateKey);
  if (!match) return "";
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).toISOString().slice(0, 10);
}

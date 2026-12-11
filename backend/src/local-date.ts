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

/**
 * MySQL `NOW(3)` 写进 DATETIME 的值 → UTC ISO。
 *
 * 根因（2026-12-11 巡检，备份/平台运营/维护中心时间多 8 小时）：
 * MySQL 容器 TZ=Asia/Shanghai，NOW() 存的是上海墙钟（21:58）；
 * DATETIME 本身不带时区，mysql2 按 Node 进程时区解析，后端容器
 * 没设 TZ（UTC），于是墙钟被当成 UTC 时刻（21:58Z），前端再按
 * 上海显示就 +8 小时变成次日 05:58——换算了两次。
 *
 * 只用于「确定由 NOW() 写入」的列（备份/导入任务、平台租户/审计等）。
 * JS Date 写入的列存的是 UTC 墙钟，不要用这个函数。
 *
 * 实现不依赖 Node 时区：mysql2 把墙钟按进程本地时区解析成 Date，
 * 所以 Date 的本地字段就是原始墙钟；把墙钟字段取出来减 8 小时
 * 即真实时刻。字符串入参只接受无时区的墙钟文本；带 Z/偏移的
 * 已是真实时刻，原样归一化。
 */
export function shanghaiWallDateTimeToIso(value: Date | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  let wall: { y: number; mo: number; d: number; h: number; mi: number; s: number; ms: number } | null = null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    wall = {
      y: value.getFullYear(), mo: value.getMonth() + 1, d: value.getDate(),
      h: value.getHours(), mi: value.getMinutes(), s: value.getSeconds(), ms: value.getMilliseconds()
    };
  } else {
    const text = String(value).trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/u.exec(text);
    if (match) {
      wall = {
        y: Number(match[1]), mo: Number(match[2]), d: Number(match[3]),
        h: Number(match[4]), mi: Number(match[5]), s: Number(match[6] || 0),
        ms: Number((match[7] || "0").padEnd(3, "0"))
      };
    } else {
      const date = new Date(text);
      return Number.isNaN(date.getTime()) ? "" : date.toISOString();
    }
  }
  // 上海 = UTC+8（无夏令时）：墙钟减 8 小时得真实时刻。
  return new Date(Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h - 8, wall.mi, wall.s, wall.ms)).toISOString();
}

/** 日期键所在月的最后一天（如月报 periodEnd）；无效键返回 ""。 */
export function monthEndDateKey(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(dateKey);
  if (!match) return "";
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).toISOString().slice(0, 10);
}

/**
 * 世界时间组件：同时显示上海、香港、东京、迪拜、伦敦、纽约 6 地时间，每秒刷新，带与上海的时差。
 * 仪表盘和小工具页共用这一个组件（不要复制两份）。
 * 2026-12-08 从 Tools.tsx 抽出，大哥要求放仪表盘。
 */
import { useEffect, useState } from "react";

const WORLD_CITIES = [
  { name: "上海", tz: "Asia/Shanghai" },
  { name: "香港", tz: "Asia/Hong_Kong" },
  { name: "东京", tz: "Asia/Tokyo" },
  { name: "迪拜", tz: "Asia/Dubai" },
  { name: "伦敦", tz: "Europe/London" },
  { name: "纽约", tz: "America/New_York" },
] as const;

function cityOffsetHours(tz: string, now: Date): number {
  // 用 Intl 的 timeZoneName 拿不到数值时差，用“同一时刻在两地是几点”来算：
  // 把 now 按目标时区格式化成“年-月-日 时:分”，再当成本地时间解析，相减即时差。
  const parts = (timeZone: string): { y: number; m: number; d: number; h: number; min: number } => {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const p: Record<string, string> = {};
    for (const part of fmt.formatToParts(now)) p[part.type] = part.value;
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, min: Number(p.minute) };
  };
  const a = parts(tz);
  const b = parts("Asia/Shanghai");
  const msA = Date.UTC(a.y, a.m - 1, a.d, a.h, a.min);
  const msB = Date.UTC(b.y, b.m - 1, b.d, b.h, b.min);
  return Math.round((msA - msB) / 3600000);
}

function formatClockDate(tz: string, now: Date): string {
  // 方向 2 样张写法：“12 月 8 日 周二”
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: tz,
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).formatToParts(now);
  const p: Record<string, string> = {};
  for (const part of parts) p[part.type] = part.value;
  return `${p.month} 月 ${p.day} 日 ${p.weekday}`;
}

export function WorldClock({ dark = false }: { dark?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  // 深色卡（方向 2 样张）：行布局——城市名 + 时差 + 右侧时间/日期，行间 #3F3F3F 细线
  if (dark) {
    return (
      <div className="clock-rows">
        {WORLD_CITIES.map((city) => {
          const time = new Intl.DateTimeFormat("zh-CN", {
            timeZone: city.tz,
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          }).format(now);
          const diff = cityOffsetHours(city.tz, now);
          return (
            <div key={city.tz} className="clock-row">
              <span className="clock-city">{city.name}</span>
              <span className="clock-diff">{diff > 0 ? `+${diff}` : diff < 0 ? `−${-diff}` : "+0"}</span>
              <span className="clock-time-wrap">
                <span className="clock-time num">{time}</span>
                <span className="clock-date">{formatClockDate(city.tz, now)}</span>
              </span>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
      {WORLD_CITIES.map((city) => {
        const time = new Intl.DateTimeFormat("zh-CN", {
          timeZone: city.tz,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(now);
        const date = new Intl.DateTimeFormat("zh-CN", {
          timeZone: city.tz,
          month: "2-digit",
          day: "2-digit",
          weekday: "short",
        }).format(now);
        const diff = cityOffsetHours(city.tz, now);
        return (
          <div key={city.tz} style={{ border: dark ? "1px solid rgba(255,255,255,0.14)" : "1px solid var(--line)", borderRadius: "var(--r-card)", padding: 12 }}>
            <div style={{ fontSize: "var(--fs-body)", fontWeight: 600, color: dark ? "#c7d6e8" : "var(--ink)" }}>{city.name}</div>
            <div className="num" style={{ fontSize: 22, fontWeight: 600, color: dark ? "#ffffff" : "var(--ink)", letterSpacing: "-0.01em", marginTop: 4 }}>
              {time}
            </div>
            <div style={{ fontSize: "var(--fs-meta)", color: dark ? "#7e93ad" : "var(--muted)", marginTop: 2 }}>
              {date}
              {diff === 0 ? " · 与上海同时" : ` · 比上海${diff > 0 ? `快 ${diff} 小时` : `慢 ${-diff} 小时`}`}
            </div>
          </div>
        );
      })}
    </div>
  );
}

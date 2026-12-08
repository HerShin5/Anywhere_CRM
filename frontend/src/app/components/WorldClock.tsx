/**
 * 世界时间组件：一个卡片一种样式，四种样式共用同一份时间核心。
 * 样式（时钟样式设计 §2）：digital（数字时钟，加强版：12/24 小时制 +
 * 显示/隐藏秒）、analog-tick（石英钟：跳秒 + 素面表盘）、analog-sweep
 * （机械表：扫秒 + 表圈 + 3 点位日历窗）、flip（翻页钟：只显示时和分）。
 * 时间核心：useState(new Date()) + setInterval 1000 的 tick 不动；
 * partsFor(tz, now) 用 Intl.DateTimeFormat 一次取出某时区的时、分、秒、
 * 日期，四种样式共用；时差算法 cityOffsetHours 不动（基准仍是上海）。
 * 浅色分支已删（只有 Dashboard 用 <WorldClock dark />，固定深色卡）。
 * 只渲染 zones 的前 visibleCount 个；其余不渲染，溢出提示
 * “另有 N 个地区未显示 · 放大卡片查看”由 Dashboard 卡底渲染（复用
 * .clock-hint 位置），这里不重复渲染。
 * 只传 dark 时用默认配置：digital、24 小时、不显示秒、默认 6 地区、
 * visibleCount 按默认 4×3 卡片算。
 */
import { useEffect, useState } from "react";
import {
  DEFAULT_CLOCK_ZONES,
  clockCapacity,
  type ClockStyleId,
  type ClockZone,
} from "../modules/clock-capacity";
import { AnalogDial } from "./AnalogDial";
import { FlipClock } from "./FlipClock";

export interface WorldClockProps {
  /** 保留兼容：时钟卡固定深色面，浅色分支已删，传不传都渲染深色卡。 */
  dark?: boolean;
  /** 样式，一个卡片一种样式；默认 "digital"。 */
  style?: ClockStyleId;
  /** 数字样式 12/24 小时制；默认 false（24 小时）。 */
  hour12?: boolean;
  /** 数字样式显示秒；默认 false。 */
  showSeconds?: boolean;
  /** 地区列表；默认 6 个（上海 / 香港 / 迪拜 / 伦敦 / 纽约 / 洛杉矶）。 */
  zones?: ClockZone[];
  /** 最多显示几个地区；默认按 4×3 卡片查容量表。 */
  visibleCount?: number;
}

export interface ClockParts {
  h: number;
  m: number;
  s: number;
  day: number;
}

/** 用 Intl 一次取出某时区的时、分、秒、日期，四种样式共用。 */
export function partsFor(tz: string, now: Date): ClockParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    day: "2-digit",
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(now)) p[part.type] = part.value;
  // 午夜时部分环境返回 "24"，归一化到 0。
  return {
    h: Number(p.hour) % 24,
    m: Number(p.minute),
    s: Number(p.second),
    day: Number(p.day),
  };
}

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

/** 数字时间：24 小时制 "15:04"（可带秒）；12 小时制 "下午 3:04"。 */
function formatDigitalTime(parts: ClockParts, hour12: boolean, showSeconds: boolean): string {
  const hh = hour12 ? ((parts.h + 11) % 12) + 1 : parts.h;
  const time = `${hour12 ? hh : String(hh).padStart(2, "0")}:${String(parts.m).padStart(2, "0")}${
    showSeconds ? `:${String(parts.s).padStart(2, "0")}` : ""
  }`;
  return hour12 ? `${parts.h < 12 ? "上午" : "下午"} ${time}` : time;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export function WorldClock({
  dark = true,
  style = "digital",
  hour12 = false,
  showSeconds = false,
  zones = DEFAULT_CLOCK_ZONES,
  visibleCount,
}: WorldClockProps) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const reducedMotion = usePrefersReducedMotion();
  // dark 只保留兼容：时钟卡固定深色面（--clock-bg: #262626），浅色分支已删。
  void dark;

  const count = visibleCount ?? clockCapacity(style, 4, 3);
  const visible = zones.slice(0, Math.max(0, count));

  if (zones.length === 0) {
    return <p className="clock-hint clock-overflow-hint">暂未选择地区，请在配置中添加。</p>;
  }

  // 溢出提示归 Dashboard 卡底管（它知道 hidden 数），这里不重复渲染。

  // 数字时钟（加强版）：城市名 + 时差 + 大号数字时间 + 日期星期。
  if (style === "digital") {
    return (
      <div>
        <div className="clock-rows">
          {visible.map((zone, i) => {
            const parts = partsFor(zone.tz, now);
            const diff = cityOffsetHours(zone.tz, now);
            return (
              <div key={`${zone.tz}-${i}`} className="clock-row">
                <span className="clock-city">{zone.name}</span>
                <span className="clock-diff">{diff > 0 ? `+${diff}` : diff < 0 ? `−${-diff}` : "+0"}</span>
                <span className="clock-time-wrap">
                  <span className="clock-time num">{formatDigitalTime(parts, hour12, showSeconds)}</span>
                  <span className="clock-date">{formatClockDate(zone.tz, now)}</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 表盘：石英钟（跳秒 + 素面）与机械表（扫秒 + 表圈 + 日历窗）共用 AnalogDial。
  if (style === "analog-tick" || style === "analog-sweep") {
    const secondHand = style === "analog-sweep" ? "sweep" : "tick";
    const face = style === "analog-sweep" ? "watch" : "simple";
    return (
      <div>
        <div className="clock-dials">
          {visible.map((zone, i) => {
            const parts = partsFor(zone.tz, now);
            return (
              <div
                key={`${zone.tz}-${i}`}
                className="clock-dial-cell"
                title={`${zone.name} ${formatDigitalTime(parts, false, true)}`}
              >
                <AnalogDial
                  h={parts.h}
                  m={parts.m}
                  s={parts.s}
                  day={parts.day}
                  secondHand={secondHand}
                  face={face}
                  reducedMotion={reducedMotion}
                />
                <div className="clock-dial-name">{zone.name}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 翻页钟：只显示时和分。
  return (
    <div>
      <div className="clock-flips">
        {visible.map((zone, i) => {
          const parts = partsFor(zone.tz, now);
          return (
            <FlipClock
              key={`${zone.tz}-${i}`}
              name={zone.name}
              h={parts.h}
              m={parts.m}
              hour12={hour12}
              reducedMotion={reducedMotion}
            />
          );
        })}
      </div>
    </div>
  );
}

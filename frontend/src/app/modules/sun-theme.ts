/**
 * 日出日落自动深浅色（2026-12-22，大哥批准预览效果）。
 * 纯前端 NOAA 近似算法，不引库：按成都经纬度算真实日出/日落，
 * 以 Asia/Shanghai 墙钟判断当前阶段，黎明/黄昏给渐变背景色。
 * 日出后浅色、日落后深色；渐变只管页面背景，卡片/文字/边框
 * 走 app.css 的 data-color-scheme token 一起切换。
 */

/** 成都（大哥所在地）经纬度。 */
export const SUN_LAT = 30.5728;
export const SUN_LNG = 104.0668;

export type SunPhase = "night" | "dawn" | "day" | "dusk";

export interface SunThemeState {
  scheme: "light" | "dark";
  phase: SunPhase;
  /** 上海墙钟分钟数（0-1439）。 */
  sunriseMin: number;
  sunsetMin: number;
  nowMin: number;
  /** 页面背景渐变两端（rgb 字面值，写进 --sun-bg-top/bottom）。 */
  bgTop: string;
  bgBottom: string;
  label: string;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * 某日成都日出/日落（上海墙钟分钟数）。
 * NOAA 太阳位置近似：分数年 → 时差方程 + 太阳赤纬 → 日出时角。
 * 精度约 ±2 分钟，足够主题切换用。
 */
export function sunTimesShanghai(year: number, month: number, day: number): { sunriseMin: number; sunsetMin: number } {
  const start = Date.UTC(year, 0, 0);
  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - start) / 86400000);
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + 0.5);
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const latRad = rad(SUN_LAT);
  const cosHa =
    Math.cos(rad(90.833)) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl);
  const haDeg = (Math.acos(Math.min(1, Math.max(-1, cosHa))) * 180) / Math.PI;
  // UTC 分钟 → 上海墙钟（UTC+8）。
  const sunriseUtc = 720 - 4 * (SUN_LNG + haDeg) - eqtime;
  const sunsetUtc = 720 - 4 * (SUN_LNG - haDeg) - eqtime;
  return { sunriseMin: sunriseUtc + 480, sunsetMin: sunsetUtc + 480 };
}

/** 上海墙钟当前日期与分钟数（不依赖设备时区）。 */
export function shanghaiNowParts(now = new Date()): { year: number; month: number; day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    minutes: get("hour") * 60 + get("minute"),
  };
}

type Rgb = [number, number, number];
const mix = (a: Rgb, b: Rgb, k: number): string =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(", ")})`;

/** 渐变关键帧：[相对分钟, bgTop, bgBottom]，相对日出/日落锚定，照预览配色。 */
function gradientAt(nowMin: number, sunriseMin: number, sunsetMin: number): { bgTop: string; bgBottom: string } {
  const stops: { at: number; top: Rgb; bottom: Rgb }[] = [
    { at: 0, top: [8, 10, 24], bottom: [18, 20, 42] },
    { at: sunriseMin - 70, top: [16, 18, 38], bottom: [34, 32, 56] },
    { at: sunriseMin - 25, top: [66, 58, 92], bottom: [150, 98, 96] },
    { at: sunriseMin + 25, top: [255, 214, 170], bottom: [255, 240, 220] },
    { at: sunriseMin + 110, top: [245, 245, 247], bottom: [238, 242, 248] },
    { at: sunsetMin - 110, top: [245, 245, 247], bottom: [240, 238, 244] },
    { at: sunsetMin - 25, top: [255, 205, 160], bottom: [250, 226, 205] },
    { at: sunsetMin + 35, top: [92, 66, 92], bottom: [120, 78, 92] },
    { at: sunsetMin + 90, top: [24, 24, 48], bottom: [44, 38, 66] },
    { at: 1439, top: [8, 10, 24], bottom: [18, 20, 42] },
  ];
  let a = stops[0];
  let b = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i += 1) {
    if (nowMin >= stops[i].at && nowMin <= stops[i + 1].at) {
      a = stops[i];
      b = stops[i + 1];
      break;
    }
  }
  const k = Math.min(1, Math.max(0, (nowMin - a.at) / Math.max(1, b.at - a.at)));
  return { bgTop: mix(a.top, b.top, k), bgBottom: mix(a.bottom, b.bottom, k) };
}

/** 给定上海墙钟分钟数与当日日出日落，解析主题状态（纯函数，可测）。 */
export function resolveSunThemeAt(nowMin: number, sunriseMin: number, sunsetMin: number): SunThemeState {
  const isDay = nowMin >= sunriseMin && nowMin < sunsetMin;
  const phase: SunPhase =
    nowMin >= sunriseMin - 70 && nowMin < sunriseMin + 45
      ? "dawn"
      : nowMin >= sunsetMin - 60 && nowMin < sunsetMin + 60
        ? "dusk"
        : isDay
          ? "day"
          : "night";
  const label =
    phase === "dawn" ? "黎明 · 日出渐变" : phase === "dusk" ? "黄昏 · 日落渐变" : isDay ? "白天 · 浅色" : "夜晚 · 深色";
  return {
    scheme: isDay ? "light" : "dark",
    phase,
    sunriseMin,
    sunsetMin,
    nowMin,
    ...gradientAt(nowMin, sunriseMin, sunsetMin),
    label,
  };
}

/** 当前时刻（上海墙钟）的日出日落主题状态。 */
export function resolveSunTheme(now = new Date()): SunThemeState {
  const parts = shanghaiNowParts(now);
  const { sunriseMin, sunsetMin } = sunTimesShanghai(parts.year, parts.month, parts.day);
  return resolveSunThemeAt(parts.minutes, sunriseMin, sunsetMin);
}

export function formatSunMinutes(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

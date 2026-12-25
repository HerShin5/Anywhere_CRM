/**
 * 模块化配置 · 主题系统核心（A 批）
 * ---------------------------------------------------------------
 * 唯一的主题事实来源：配色 / 卡片样式 / 预设 / 趋势图样式的 id、
 * 默认值、元数据（给配置页用）与 localStorage 读写 + 开机应用都定在这里。
 * B 批（配置页）与 C 批（图表组件）按这里的 id 与函数名来，不许擅自改名。
 *
 * localStorage 键名固定 "anywhere-module-config"。
 * 开机应用见 main.tsx：createRoot 之前同步执行一次
 * applyModuleConfig(loadModuleConfig())，避免刷新后先闪默认再跳配置。
 * 时钟配置（ClockConfig）也存在这个键里，类型与默认值见
 * ./clock-capacity（时钟样式设计 §3.6），这里只接字段、不重复定义。
 */
import { DEFAULT_CLOCK_CONFIG, normalizeClockConfig } from "./clock-capacity";
import type { ClockConfig } from "./clock-capacity";
import { formatSunMinutes, resolveSunTheme } from "./sun-theme";
import { applyWeatherBackground } from "./weather-bg";

/* ============ id 类型 ============ */
export type PaletteId = "graphite-amber" | "deep-sea" | "warm-paper" | "route-blue" | "tokyo-midnight" | "hongkong-1962" | "nordic-winter";
/** 电影配色（2026-12-24）：顶栏外观菜单人人可换、可切回默认；语义色不动。 */
export type FilmPaletteId = "tokyo-midnight" | "hongkong-1962" | "nordic-winter";
export const FILM_PALETTES: { id: FilmPaletteId; label: string; hint: string; swatches: string[] }[] = [
  { id: "tokyo-midnight", label: "东京午夜", hint: "暖纸 · 琥珀光 · 青绿", swatches: ["#F4E6D2", "#E59654", "#1F6E6A", "#0A1114"] },
  { id: "hongkong-1962", label: "香港1962", hint: "旧纸 · 朱红 · 墨绿", swatches: ["#F7DFC2", "#B23532", "#265952", "#120A0A"] },
  { id: "nordic-winter", label: "北欧冬日", hint: "雪原 · 雾蓝 · 深海松", swatches: ["#EFF4F6", "#9CB8C6", "#335B5E", "#0D171C"] },
];
export type CardStyleId = "hairline" | "flat" | "strong" | "large-radius";
export type PresetId = "command" | "paper-desk" | "route-map";
export type LineStyleId = "smooth-area" | "line-dots" | "step" | "thin";
export type BarStyleId = "rounded" | "flat" | "horizontal" | "gradient";
export type TrendKind = "bar" | "line";
export type ColorMode = "auto" | "light" | "dark" | "system";

export interface ModuleConfig {
  /** 全局明暗：自动日出日落（默认）/ 始终浅 / 始终深 / 跟随系统。 */
  colorMode: ColorMode;
  /** 天气背景：成都实时天气叠加日出日落（默认开，顶栏外观菜单可关）。 */
  weatherBg: boolean;
  palette: PaletteId;
  cardStyle: CardStyleId;
  preset: PresetId | "custom";
  trendKind: TrendKind;
  barStyle: BarStyleId;
  lineStyle: LineStyleId;
  /** 世界时间配置（样式 / 12-24 小时 / 秒 / 地区列表，个人设置，见 clock-capacity.ts）。 */
  clock: ClockConfig;
}

export const DEFAULT_CONFIG: ModuleConfig = {
  colorMode: "auto",
  weatherBg: true,
  palette: "graphite-amber",
  cardStyle: "hairline",
  preset: "command",
  trendKind: "bar",
  barStyle: "rounded",
  lineStyle: "smooth-area",
  clock: { ...DEFAULT_CLOCK_CONFIG, zones: DEFAULT_CLOCK_CONFIG.zones.map((z) => ({ ...z })) },
};

/* ============ 预设 ============ */
/**
 * 各预设都从 DEFAULT_CONFIG 展开再覆盖自己的项：clock 字段随默认走，
 * 不用逐个写（时钟是个人偏好，不属于整套风格预设）。
 */
export const PRESETS: Record<PresetId, ModuleConfig> = {
  command: { ...DEFAULT_CONFIG },
  "paper-desk": {
    ...DEFAULT_CONFIG,
    palette: "warm-paper",
    cardStyle: "flat",
    preset: "paper-desk",
    trendKind: "bar",
    barStyle: "flat",
    lineStyle: "thin",
  },
  "route-map": {
    ...DEFAULT_CONFIG,
    palette: "route-blue",
    cardStyle: "hairline",
    preset: "route-map",
    trendKind: "bar",
    barStyle: "gradient",
    lineStyle: "line-dots",
  },
};

/* ============ 元数据（给配置页用） ============ */
export interface PaletteMeta {
  label: string;
  hint: string;
  /** 色板条预览：[brand, side, bg] */
  swatches: string[];
}

export const PALETTES: Record<PaletteId, PaletteMeta> = {
  "graphite-amber": {
    label: "石墨琥珀",
    hint: "V2 默认：石墨侧边栏 + 暖琥珀强调",
    swatches: ["#B45309", "#262626", "#F5F5F4"],
  },
  "deep-sea": {
    label: "深海蓝",
    hint: "蓝色品牌 + 深 slate 灰侧边栏",
    swatches: ["#2563EB", "#1F2937", "#F8FAFC"],
  },
  "warm-paper": {
    label: "纸面暖调",
    hint: "近白侧边栏 + 青绿品牌，纸面质感",
    swatches: ["#0F766E", "#FDFCFA", "#F7F5F2"],
  },
  "tokyo-midnight": {
    label: "东京午夜",
    hint: "电影配色：暖纸底 + 琥珀光 + 青绿主色",
    swatches: ["#1F6E6A", "#0A1114", "#F4E6D2"],
  },
  "hongkong-1962": {
    label: "香港1962",
    hint: "电影配色：旧纸底 + 朱红主色 + 墨绿侧栏",
    swatches: ["#B23532", "#265952", "#F7DFC2"],
  },
  "nordic-winter": {
    label: "北欧冬日",
    hint: "电影配色：雪原底 + 雾蓝 + 深海松主色",
    swatches: ["#335B5E", "#0D171C", "#EFF4F6"],
  },
  "route-blue": {
    label: "航线蓝",
    hint: "宝蓝侧边栏 + 航线蓝品牌",
    swatches: ["#1D4ED8", "#1D4ED8", "#F5F8FF"],
  },
};

export const COLOR_MODES: { id: ColorMode; label: string; hint: string }[] = [
  { id: "auto", label: "自动", hint: "日出至日落" },
  { id: "light", label: "白天", hint: "始终浅色" },
  { id: "dark", label: "黑天", hint: "始终深色" },
  { id: "system", label: "系统", hint: "跟随电脑" },
];

export interface StyleOption<Id extends string> {
  id: Id;
  label: string;
  hint: string;
}

export const CARD_STYLES: StyleOption<CardStyleId>[] = [
  { id: "hairline", label: "发丝线白卡", hint: "白底 + 1px 发丝线 + 柔和阴影（默认）" },
  { id: "flat", label: "扁平无边框", hint: "白底 + 无边框 + 无阴影" },
  { id: "strong", label: "强描边", hint: "白底 + 2px 强描边 + 无阴影" },
  { id: "large-radius", label: "圆角大卡", hint: "白底 + 发丝线 + 20px 大圆角" },
];

export const LINE_STYLES: StyleOption<LineStyleId>[] = [
  { id: "smooth-area", label: "平滑面积", hint: "平滑曲线 + 面积填充" },
  { id: "line-dots", label: "折线圆点", hint: "折线 + 圆点标记" },
  { id: "step", label: "阶梯线", hint: "阶梯折线，无平滑" },
  { id: "thin", label: "细线无填充", hint: "细线 + 无面积填充" },
];

export const BAR_STYLES: StyleOption<BarStyleId>[] = [
  { id: "rounded", label: "圆角竖条", hint: "竖条顶部圆角" },
  { id: "flat", label: "直角扁平", hint: "竖条直角无圆角" },
  { id: "horizontal", label: "横向条形", hint: "横向条形图" },
  { id: "gradient", label: "渐变填充", hint: "竖条渐变填充" },
];

/* ============ 读写 + 应用 ============ */
const STORAGE_KEY = "anywhere-module-config";
const SUN_MIGRATION_KEY = "anywhere-sun-theme-v1";

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

const COLOR_MODE_IDS: readonly ColorMode[] = ["auto", "light", "dark", "system"];
const PALETTE_IDS: readonly PaletteId[] = ["graphite-amber", "deep-sea", "warm-paper", "route-blue", "tokyo-midnight", "hongkong-1962", "nordic-winter"];
const CARD_STYLE_IDS: readonly CardStyleId[] = ["hairline", "flat", "strong", "large-radius"];
const PRESET_IDS: readonly PresetId[] = ["command", "paper-desk", "route-map"];
const TREND_KINDS: readonly TrendKind[] = ["bar", "line"];
const BAR_STYLE_IDS: readonly BarStyleId[] = ["rounded", "flat", "horizontal", "gradient"];
const LINE_STYLE_IDS: readonly LineStyleId[] = ["smooth-area", "line-dots", "step", "thin"];

/**
 * 读配置：读不到 / JSON 坏了 / 某个 id 不合法时按项回落到默认值，不抛错。
 * （localStorage 不可用时同样回落默认值。）
 */
export function loadModuleConfig(): ModuleConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return { ...DEFAULT_CONFIG };
    const p = parsed as Partial<Record<keyof ModuleConfig, unknown>>;
    // 一次性迁移（2026-12-22 日出日落上线）：旧默认是 system，
    // 存量配置多半没主动选过，首次升级转 auto；之后用户再选 system 不受影响。
    let colorMode: ColorMode = isOneOf(p.colorMode, COLOR_MODE_IDS) ? p.colorMode : DEFAULT_CONFIG.colorMode;
    try {
      if (!localStorage.getItem(SUN_MIGRATION_KEY)) {
        localStorage.setItem(SUN_MIGRATION_KEY, "1");
        if (colorMode === "system") colorMode = "auto";
      }
    } catch { /* 存储不可用时跳过迁移 */ }
    return {
      colorMode,
      weatherBg: typeof p.weatherBg === "boolean" ? p.weatherBg : DEFAULT_CONFIG.weatherBg,
      palette: isOneOf(p.palette, PALETTE_IDS) ? p.palette : DEFAULT_CONFIG.palette,
      cardStyle: isOneOf(p.cardStyle, CARD_STYLE_IDS) ? p.cardStyle : DEFAULT_CONFIG.cardStyle,
      preset:
        p.preset === "custom" || isOneOf(p.preset, PRESET_IDS)
          ? (p.preset as PresetId | "custom")
          : DEFAULT_CONFIG.preset,
      trendKind: isOneOf(p.trendKind, TREND_KINDS) ? p.trendKind : DEFAULT_CONFIG.trendKind,
      barStyle: isOneOf(p.barStyle, BAR_STYLE_IDS) ? p.barStyle : DEFAULT_CONFIG.barStyle,
      lineStyle: isOneOf(p.lineStyle, LINE_STYLE_IDS) ? p.lineStyle : DEFAULT_CONFIG.lineStyle,
      // 时钟配置按项归一化（样式 / 开关 / 地区列表，见 clock-capacity.ts）。
      clock: normalizeClockConfig(p.clock),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveModuleConfig(config: ModuleConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 存储不可用（如隐私模式）时静默失败，不阻塞页面。
  }
}

/**
 * 应用配置：往 document.documentElement 的 dataset 写五个 data 属性，
 * app.css 里 `:root[data-*], [data-*]` 的并列选择器据此切换变量。
 */
let systemColorListenerBound = false;
let sunThemeTimerBound = false;

/** 自动模式定时检查：每分钟看一次日出/日落到了没，页面重新可见时也立刻校准。 */
function bindSunThemeTimer(): void {
  if (sunThemeTimerBound) return;
  sunThemeTimerBound = true;
  const tick = () => {
    const current = loadModuleConfig();
    if (current.colorMode === "auto") applyModuleConfig(current);
  };
  window.setInterval(tick, 60000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tick();
  });
}

function resolveColorScheme(mode: ColorMode): "light" | "dark" {
  if (mode === "auto") return resolveSunTheme().scheme;
  if (mode !== "system") return mode;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyModuleConfig(config: ModuleConfig): void {
  const root = document.documentElement;
  const scheme = resolveColorScheme(config.colorMode);
  root.dataset.colorMode = config.colorMode;
  root.dataset.colorScheme = scheme;
  // 自动模式：写日出日落阶段 + 渐变背景变量，app.css 据此给 body 上渐变；
  // 非自动模式清掉，回到配色自己的 --bg。
  if (config.colorMode === "auto") {
    const sun = resolveSunTheme();
    root.dataset.sunPhase = sun.phase;
    root.dataset.sunrise = formatSunMinutes(sun.sunriseMin);
    root.dataset.sunset = formatSunMinutes(sun.sunsetMin);
    root.style.setProperty("--sun-bg-top", sun.bgTop);
    root.style.setProperty("--sun-bg-bottom", sun.bgBottom);
  } else {
    delete root.dataset.sunPhase;
    root.style.removeProperty("--sun-bg-top");
    root.style.removeProperty("--sun-bg-bottom");
  }
  root.classList.toggle("dark", scheme === "dark");
  root.style.colorScheme = scheme;
  root.dataset.palette = config.palette;
  root.dataset.cardStyle = config.cardStyle;
  root.dataset.trendKind = config.trendKind;
  root.dataset.barStyle = config.barStyle;
  root.dataset.lineStyle = config.lineStyle;
  if (!systemColorListenerBound) {
    systemColorListenerBound = true;
    try {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        const current = loadModuleConfig();
        if (current.colorMode === "system") applyModuleConfig(current);
      });
    } catch {
      // 老浏览器不支持监听时，刷新后仍会按系统重新解析。
    }
  }
  bindSunThemeTimer();
  applyWeatherBackground(config.weatherBg !== false);
  window.dispatchEvent(new CustomEvent("anywhere-module-config-changed", { detail: config }));
}

/** 恢复 DEFAULT_CONFIG 并 apply + save，返回恢复后的配置。 */
export function resetModuleConfig(): ModuleConfig {
  const config: ModuleConfig = { ...DEFAULT_CONFIG, clock: { ...DEFAULT_CONFIG.clock, zones: DEFAULT_CONFIG.clock.zones.map((z) => ({ ...z })), hidden: [...DEFAULT_CONFIG.clock.hidden] } };
  applyModuleConfig(config);
  saveModuleConfig(config);
  return config;
}

/**
 * 匹配预设：palette / cardStyle / trendKind / barStyle / lineStyle 五项
 * 与某个预设全等才算该预设，否则 "custom"。
 * clock 不参与匹配——时钟是个人偏好，改样式 / 改地区都不把整套风格打成 custom。
 */
export function matchPreset(config: ModuleConfig): PresetId | "custom" {
  const keys: (keyof ModuleConfig)[] = ["palette", "cardStyle", "trendKind", "barStyle", "lineStyle"];
  for (const [id, preset] of Object.entries(PRESETS) as [PresetId, ModuleConfig][]) {
    if (keys.every((key) => config[key] === preset[key])) return id;
  }
  return "custom";
}

/** 按预设拼出完整 config，apply + save 后返回。预设只换整套风格
 * （配色 / 卡片 / 图表），时钟是个人偏好，沿用当前值、不随预设重置，
 * 否则点一下“纸面工作台”就会丢掉用户自己选的地区。 */
export function applyPreset(id: PresetId): ModuleConfig {
  const current = loadModuleConfig();
  const config: ModuleConfig = { ...PRESETS[id], colorMode: current.colorMode, weatherBg: current.weatherBg, clock: current.clock };
  applyModuleConfig(config);
  saveModuleConfig(config);
  return config;
}

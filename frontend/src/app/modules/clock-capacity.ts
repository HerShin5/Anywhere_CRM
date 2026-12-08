/**
 * 世界时间 · 时钟容量与配置类型（时钟样式设计 §3.4 / §3.6 / §4.1）
 * ---------------------------------------------------------------
 * 类型（ClockStyleId / ClockZone / ClockConfig / 默认地区）与容量函数
 * clockCapacity(style, w, h) 只定在这里一处：配置页（ModuleConfig.tsx）
 * 与仪表盘（Dashboard.tsx）共用同一份，不要两处各写一份。
 * 渲染组件（WorldClock.tsx / AnalogDial / FlipClock）只读这里的类型，
 * 不在这里定义。
 *
 * 容量口径（设计文档 §3.4 实算表，1920px 宽屏、侧边栏展开）：
 * 容量 = 完整显示、无需滚动、卡片不撑出网格行高能放的地区个数。
 * 数字行实算 62px/行；表盘 150px 宽、单元高约 176px；翻页 230px 宽、
 * 单元高约 100px。卡内可用高按卡高 − 106 算（卡头 40 + 卡体上下 32
 * + 卡底“另有 N 个地区未显示”提示行 34px；有隐藏地区时这行一定出现，
 * 见 WorldClock.tsx 的 clock-overflow-hint）。
 * h=1 时严格容量是 0，表中是“允许卡片撑高一档内容”的实用值。
 * 实算与文档表的差异见 clockCapacity 上的注释（以实算为准）。
 *
 * 2026-12-09（卡内设置 + 容量按实宽算）：ClockConfig 加 hidden 字段
 * （卡内取消勾选的地区时区，只隐藏、不删 zones、不改顺序）；
 * clockCapacity 加第 4 个可选参数 innerWidthPx——传了合法正数就拿它
 * 当卡体内宽 innerW（仪表盘 ClockCard 用 ResizeObserver 量 .clock-body
 * 的实宽传进来），不传 / 不合法时回落 1920 模型（w 格卡片宽
 * w×136.7 − 16，再减卡体内边距 40）。高度 / 行数公式一字不动；
 * 数字样式只按高度算，不受 innerWidthPx 影响。
 */

/* ============ 配置类型（设计文档 §3.6） ============ */

/** 时钟样式：数字时钟 / 石英钟（跳秒表盘）/ 机械表（扫秒表盘）/ 翻页钟。 */
export type ClockStyleId = "digital" | "analog-tick" | "analog-sweep" | "flip";

export interface ClockZone {
  /** 显示名（中文标签，可自定义，如“美西”）。 */
  name: string;
  /** IANA 时区值，如 "America/Los_Angeles"。 */
  tz: string;
}

export interface ClockConfig {
  /** 样式，默认 "digital"。一个卡片一种样式。 */
  style: ClockStyleId;
  /** 数字样式 12/24 小时制，默认 false（24 小时）。 */
  hour12: boolean;
  /** 数字样式显示秒，默认 false。 */
  showSeconds: boolean;
  /** 已选地区，列表本身不设上限；默认 6 个（见下）。 */
  zones: ClockZone[];
  /**
   * 卡内设置里取消勾选的地区时区（2026-12-09）：只隐藏、不删 zones、
   * 不改顺序；visibleClockZones() 过滤掉它们。默认 []（全部显示）。
   */
  hidden: string[];
}

/** 默认地区（已定，设计文档 §3.2 / §3.8）：上海 / 香港 / 迪拜 / 伦敦 / 纽约 / 洛杉矶。 */
export const DEFAULT_CLOCK_ZONES: ClockZone[] = [
  { name: "上海", tz: "Asia/Shanghai" },
  { name: "香港", tz: "Asia/Hong_Kong" },
  { name: "迪拜", tz: "Asia/Dubai" },
  { name: "伦敦", tz: "Europe/London" },
  { name: "纽约", tz: "America/New_York" },
  { name: "洛杉矶", tz: "America/Los_Angeles" },
];

export const DEFAULT_CLOCK_CONFIG: ClockConfig = {
  style: "digital",
  hour12: false,
  showSeconds: false,
  zones: DEFAULT_CLOCK_ZONES.map((z) => ({ ...z })),
  hidden: [],
};

/** 样式元数据（给配置页用）：id / 中文名 / 说明。 */
export const CLOCK_STYLES: { id: ClockStyleId; label: string; hint: string }[] = [
  { id: "digital", label: "数字时钟", hint: "城市名 + 大号数字时间 + 日期星期，信息密度最高" },
  { id: "analog-tick", label: "石英钟", hint: "圆形表盘 + 跳秒，每秒“咔哒”跳一格" },
  { id: "analog-sweep", label: "机械表", hint: "表圈 + 日历窗表盘，秒针平滑扫过" },
  { id: "flip", label: "翻页钟", hint: "复古翻牌数字，只显示时和分，适合 1–2 个地区" },
];

/**
 * 预设城市（配置页“添加地区”点选，外贸高频城市）：
 * 默认 6 个 + 东京 / 新加坡 / 巴黎 / 柏林 / 莫斯科 / 孟买 / 悉尼 /
 * 圣保罗 / 多伦多 / 芝加哥 / 温哥华 / 墨西哥城。
 * 北京与上海同一时区，不单列（基准沿用上海）。
 */
export const PRESET_CLOCK_ZONES: ClockZone[] = [
  ...DEFAULT_CLOCK_ZONES,
  { name: "东京", tz: "Asia/Tokyo" },
  { name: "新加坡", tz: "Asia/Singapore" },
  { name: "首尔", tz: "Asia/Seoul" },
  { name: "曼谷", tz: "Asia/Bangkok" },
  { name: "孟买", tz: "Asia/Kolkata" },
  { name: "巴黎", tz: "Europe/Paris" },
  { name: "柏林", tz: "Europe/Berlin" },
  { name: "莫斯科", tz: "Europe/Moscow" },
  { name: "悉尼", tz: "Australia/Sydney" },
  { name: "圣保罗", tz: "America/Sao_Paulo" },
  { name: "多伦多", tz: "America/Toronto" },
  { name: "芝加哥", tz: "America/Chicago" },
  { name: "温哥华", tz: "America/Vancouver" },
  { name: "墨西哥城", tz: "America/Mexico_City" },
];

const CLOCK_STYLE_IDS: readonly ClockStyleId[] = ["digital", "analog-tick", "analog-sweep", "flip"];

function isClockStyleId(value: unknown): value is ClockStyleId {
  return typeof value === "string" && (CLOCK_STYLE_IDS as readonly string[]).includes(value);
}

function isClockZone(value: unknown): value is ClockZone {
  if (typeof value !== "object" || value === null) return false;
  const z = value as Partial<ClockZone>;
  return typeof z.name === "string" && z.name.trim().length > 0 && typeof z.tz === "string" && z.tz.trim().length > 0;
}

/**
 * 归一化时钟配置（读 localStorage 用）：存里没有 clock / 字段不合法时
 * 按项回落默认值，不抛错。zones 不是数组时回落默认 6 个；是数组时
 * 只过滤掉不合法的项（空数组是合法状态——用户可以删光地区）。
 */
export function normalizeClockConfig(value: unknown): ClockConfig {
  const fallback: ClockConfig = {
    ...DEFAULT_CLOCK_CONFIG,
    zones: DEFAULT_CLOCK_ZONES.map((z) => ({ ...z })),
    hidden: [],
  };
  if (typeof value !== "object" || value === null) return fallback;
  const c = value as Partial<ClockConfig>;
  return {
    style: isClockStyleId(c.style) ? c.style : fallback.style,
    hour12: typeof c.hour12 === "boolean" ? c.hour12 : fallback.hour12,
    showSeconds: typeof c.showSeconds === "boolean" ? c.showSeconds : fallback.showSeconds,
    zones: Array.isArray(c.zones)
      ? c.zones.filter(isClockZone).map((z) => ({ name: z.name.trim(), tz: z.tz.trim() }))
      : fallback.zones,
    // hidden 是字符串数组：去空、去重；不是数组时回落 []。
    hidden: Array.isArray(c.hidden)
      ? [...new Set(c.hidden.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean))]
      : fallback.hidden,
  };
}

/**
 * 有效地区：zones 里去掉 hidden 含有的时区，顺序不变。
 * 容量与渲染都按这个列表算，不按 zones 全量算。
 */
export function visibleClockZones(config: ClockConfig): ClockZone[] {
  const hidden = new Set(config.hidden);
  return config.zones.filter((z) => !hidden.has(z.tz));
}

/* ============ 容量函数（设计文档 §3.4 / §4.1） ============ */

/**
 * 卡片在 w×h 格下该样式能完整显示几个地区。
 * 几何依据（设计文档 §3.3，对照 app.css 实测复核，1920px 宽屏、侧边栏展开）：
 * 一列宽约 136.7px（含一条 16px 缝），卡内可用宽 = 卡宽 − 40（卡体左右
 * 内边距各 20px）；卡高 = 136h − 16；卡头 40 + 卡体上下 32 = 72px 固定
 * 铬；卡底“另有 N 个地区未显示”提示行占 34px（.clock-hint：13px 字、
 * 22px 行高、下边距 12px）——有隐藏地区时这行一定出现，所以地区区
 * 可用高按卡高 − 106 算（只在全部地区都显示、无提示行时才多出 34px）。
 * w / h 非法时按最小值处理；表盘 / 翻页在 w=1 时一行放不下仍返回 0。
 *
 * 实算与文档表的差异（以实算为准）：
 * 1. 数字行实算 62px/行，不是文档估的 60px（.clock-row 上下内边距
 *    各 9px + 两行文字行高各 22px，--lh-body 继承；行间 1px 细线另计）。
 *    因此 h=4 数字是 6 个（7×62=434 > 可用 422），不是文档表的 7 个；
 *    h=4 时默认 6 个地区正好全部显示。h=2 / h=3 / h=5 仍与文档表一致
 *    （2 / 4 / 9 个）。
 * 2. 翻页行数不用文档“h 每加 1 多一行”的线性规则，改按公式
 *    floor((可用高 + 12) / 112) 算：h=5 是 5 行（5×100 + 4×12 = 548
 *    ≤ 558），h=6 是 6 行，线性规则低估了 1 行。h≤4 与文档表一致。
 * 3. 表盘行数按公式 floor((可用高 + 12) / 188) 算：h≤5 与文档表一致
 *    （h=4：2 行）；h=6 是 3 行（4 行要 740px > 可用 694px），线性
 *    规则会多算 1 行。
 * h=1 时严格容量是 0，表中是“允许卡片撑高一档内容”的实用值。
 *
 * innerWidthPx（2026-12-09）：卡体内宽实测值（px）。传了合法正数就
 * 拿它当 innerW——仪表盘 ClockCard 用 ResizeObserver 量 .clock-body
 * 的实宽传进来，宽屏下 4 个表盘（4×150+3×12=636px）放得下时不再被
 * 写死的 1920 模型（w=4 时 innerW=490.8px，每行只算 3 个）错算成 3 个。
 * 不传 / 不是有限正数时回落 1920 模型（配置页 ModuleConfig 没有渲染
 * 出来的卡片可量，继续走这条回落；它的状态行数字在宽屏下可能与仪表盘
 * 差 1 个，以仪表盘实测为准）。数字样式只按高度算，不受 innerW 影响。
 */
export function clockCapacity(style: ClockStyleId, w: number, h: number, innerWidthPx?: number): number {
  const cols = Math.max(1, Math.floor(w) || 1);
  const rows = Math.max(1, Math.floor(h) || 1);
  // 卡内可用宽（px）：有实测内宽就用实测值，否则按 1920 模型算——
  // w 格卡片宽 w×136.7 − 16，再减卡体内边距 40。
  const innerW =
    typeof innerWidthPx === "number" && Number.isFinite(innerWidthPx) && innerWidthPx > 0
      ? innerWidthPx
      : cols * 136.7 - 16 - 40;
  // 地区区可用高（px）：卡高 136h − 16，减固定铬 72，再减卡底提示行 34。
  const availH = rows * 136 - 16 - 72 - 34;

  if (style === "digital") {
    // 纵向排队，一行一个地区，宽度不影响个数；h=1 时撑高一档放 1 个。
    if (rows <= 1) return 1;
    return Math.max(0, Math.floor(availH / 62));
  }

  if (style === "flip") {
    // 横向排队，单个单元约 230px 宽、100px 高，并排时间距 12px；
    // 行数按公式算（见上），h=1 时撑高放 1 行。
    const perRow = Math.max(0, Math.floor((innerW + 12) / 242));
    const rowCount = Math.max(1, Math.floor((availH + 12) / 112));
    return perRow * rowCount;
  }

  // 表盘（石英钟 / 机械表共用同一容量）：单个单元 150px 宽、约 176px 高，并排时间距 12px。
  const perRow = Math.max(0, Math.floor((innerW + 12) / 162));
  // 行数按公式算（见上）；h=1、h=2 时公式不足 1 行，撑高放 1 行。
  const rowCount = Math.max(1, Math.floor((availH + 12) / 188));
  return perRow * rowCount;
}

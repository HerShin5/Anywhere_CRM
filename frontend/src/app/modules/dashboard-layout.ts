/**
 * 仪表盘布局 · 模块注册表（A 批）
 * ---------------------------------------------------------------
 * 仪表盘有哪些模块、每个模块默认开不开、默认放哪一列、中文名和说明，
 * 以及 localStorage 读写 + 实时跟随事件，都定在这里。
 * B 批（配置页）与 C 批（待办 / 线索模块内容）按这里的 id 与函数名来，不许擅自改名。
 *
 * 布局模型（2026-12-08 两列瀑布）：每个模块归属一列，col = "full"（占整行）
 * | "left"（左列，宽约 2/3）| "right"（右列，窄约 1/3）。左列和右列各自往下摞
 * 自己的模块，卡短了下面那张直接顶上去，不再按行对齐——上一轮 12 栏行网格
 * 是按行排，一行里最长那张卡定行高，短的卡下面就空一大块。
 * 渲染见 Dashboard.tsx（.dash-columns / .dash-pair / .dash-col），样式见 app.css。
 *
 * 旧宽度迁移（只影响已存的老布局）：localStorage 里还存着旧 width 字段时，
 * full→full，two-thirds→left，third→right，half→按存的顺序在左右轮流
 * （默认布局下 funnel→左、feed→右、todos→左、leads→右，与旧默认排法一致）。
 *
 * 左右列宽比例（D2 批）：layout 再多一个 ratio 字段（"1:1" | "3:2" | "2:1" | "3:1"，
 * 左:右，默认 "2:1"）。老用户存里没有 ratio 时按默认 "2:1" 读，不报错；
 * 比例只影响 .dash-pair 左右两列的宽窄（Dashboard.tsx 行内样式 gridTemplateColumns，
 * 值只从这里来），KPI 整行不受影响。
 *
 * 写法复用 modules/themes.ts 的配置机制与持久化思路（读不到 / JSON 坏了 /
 * 某个 id 或宽度不合法时按项回落默认值，不抛错；localStorage 不可用时同样回落），
 * 但键名与事件名另起，不与 "anywhere-module-config" 打架。
 *
 * localStorage 键名固定 "anywhere-dashboard-layout"。
 * 事件名固定 "anywhere-dashboard-layout-changed"（applyDashboardLayout 发出，
 * useDashboardLayout.ts 订阅；storage 事件负责跨标签页同步）。
 * 开机不需要额外应用：Dashboard 挂载时 useDashboardLayout 初始值就是 loadDashboardLayout()。
 */

/* ============ id 类型 ============ */
export type DashboardModuleId = "kpi" | "trend" | "clock" | "funnel" | "feed" | "todos" | "leads" | "followups" | "memos";

/** 列归属：full 占整行 / left 左列（宽约 2/3）/ right 右列（窄约 1/3）。 */
export type DashboardColumn = "full" | "left" | "right";

export interface DashboardModuleEntry {
  id: DashboardModuleId;
  enabled: boolean;
  col: DashboardColumn;
}

/** 左右列宽比例（左:右）。默认 "2:1"（左列约 2/3、右列约 1/3，与 V2 原样一致）。 */
export type ColumnRatio = "1:1" | "3:2" | "2:1" | "3:1";

export const COLUMN_RATIOS: readonly ColumnRatio[] = ["1:1", "3:2", "2:1", "3:1"];

export const DEFAULT_COLUMN_RATIO: ColumnRatio = "2:1";

export interface DashboardLayout {
  modules: DashboardModuleEntry[];
  /** 左右列宽比例（D2 批新增；老布局没有此字段时读默认 "2:1"）。 */
  ratio: ColumnRatio;
}

function cloneDefaultLayout(): DashboardLayout {
  return {
    ratio: DEFAULT_DASHBOARD_LAYOUT.ratio,
    modules: DEFAULT_DASHBOARD_LAYOUT.modules.map((m) => ({ ...m })),
  };
}

/* ============ 模块元数据（给配置页用） ============ */
export interface DashboardModuleMeta {
  id: DashboardModuleId;
  label: string;
  hint: string;
}

export const MODULES: DashboardModuleMeta[] = [
  { id: "kpi", label: "KPI 概览", hint: "客户总数 / 线索总数 / 进行中商机 / 在途金额四张瓦片" },
  { id: "trend", label: "新增线索趋势", hint: "近 6 个月每月新增线索数，柱状 / 曲线样式走模块化配置" },
  { id: "clock", label: "世界时间", hint: "上海 / 香港 / 东京 / 迪拜 / 伦敦 / 纽约 6 个城市时间" },
  { id: "funnel", label: "本月获客漏斗", hint: "本月流量 5 步：线索 → 已联系 → 报价中 → 谈判 → 成交" },
  { id: "feed", label: "最新动态", hint: "商机阶段变化与跟进记录，超过 5 条时每 5 秒轮换一条" },
  { id: "todos", label: "今日待办", hint: "今天到期或已逾期的待办，按截止日排序，最多 5 行" },
  { id: "leads", label: "最新线索", hint: "本月新线索按智能评分取前 5 条，公司名 + 分数" },
  { id: "followups", label: "跟进提醒", hint: "今天到期或已逾期的跟进提醒，按到期日排序，最多 5 行" },
  { id: "memos", label: "备忘录", hint: "最近的备忘，置顶优先，再按更新时间倒序，最多 5 条" },
];

/* ============ 默认布局（= 现在 V2 的样子，左右比例默认 2:1） ============ */
export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  ratio: DEFAULT_COLUMN_RATIO,
  modules: [
    { id: "kpi", enabled: true, col: "full" },
    { id: "trend", enabled: true, col: "left" },
    { id: "clock", enabled: true, col: "right" },
    { id: "funnel", enabled: true, col: "left" },
    { id: "feed", enabled: true, col: "right" },
    { id: "todos", enabled: false, col: "left" },
    { id: "leads", enabled: false, col: "right" },
    { id: "followups", enabled: false, col: "left" },
    { id: "memos", enabled: false, col: "right" },
  ],
};

/* ============ 读写 + 应用 ============ */
export const DASHBOARD_LAYOUT_STORAGE_KEY = "anywhere-dashboard-layout";
export const DASHBOARD_LAYOUT_CHANGED_EVENT = "anywhere-dashboard-layout-changed";

const MODULE_IDS: readonly DashboardModuleId[] = ["kpi", "trend", "clock", "funnel", "feed", "todos", "leads", "followups", "memos"];
const COLUMNS: readonly DashboardColumn[] = ["full", "left", "right"];

function isModuleId(value: unknown): value is DashboardModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}

function isColumn(value: unknown): value is DashboardColumn {
  return typeof value === "string" && (COLUMNS as readonly string[]).includes(value);
}

function isColumnRatio(value: unknown): value is ColumnRatio {
  return typeof value === "string" && (COLUMN_RATIOS as readonly string[]).includes(value);
}

/** 旧宽度值（2026-12-08 之前的 12 栏行网格）到列归属的映射。 */
type LegacyWidth = "full" | "two-thirds" | "half" | "third";

function isLegacyWidth(value: unknown): value is LegacyWidth {
  return (
    typeof value === "string" &&
    (["full", "two-thirds", "half", "third"] as readonly string[]).includes(value)
  );
}

/**
 * 旧 width 映射成 col：full→full，two-thirds→left，third→right；
 * half 按存的顺序在左右轮流（调用方传进来的 nextHalfCol 是这次该给的，
 * 调完再翻到另一边；默认布局下 funnel→左、feed→右、todos→左、leads→右）。
 */
function migrateLegacyWidth(width: LegacyWidth, nextHalfCol: DashboardColumn): DashboardColumn {
  if (width === "full") return "full";
  if (width === "two-thirds") return "left";
  if (width === "third") return "right";
  return nextHalfCol;
}

/**
 * 读布局：读不到 / JSON 坏了 / modules 不是数组时回落整份默认值；
 * 某个模块的 id 不合法、列归属不合法或 enabled 不是布尔值时，该项回落默认值，
 * 其余项照常用；顺序按存的顺序走（存里没有的模块按默认顺序补在后面），
 * 未知 id 直接丢弃，不抛错。（localStorage 不可用时同样回落默认值。）
 * 旧布局只有 width 没有 col 时按 migrateLegacyWidth 映射，不丢用户的老排法。
 * 比例（D2 批）：存里没有 ratio 或值不在四档里时按默认 "2:1" 读，不报错。
 */
export function loadDashboardLayout(): DashboardLayout {
  try {
    const raw = localStorage.getItem(DASHBOARD_LAYOUT_STORAGE_KEY);
    if (!raw) return cloneDefaultLayout();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return cloneDefaultLayout();
    const stored = (parsed as Partial<DashboardLayout>).modules;
    if (!Array.isArray(stored)) return cloneDefaultLayout();
    const ratio = isColumnRatio((parsed as Partial<DashboardLayout>).ratio)
      ? (parsed as DashboardLayout).ratio
      : DEFAULT_COLUMN_RATIO;

    const defaults = new Map(DEFAULT_DASHBOARD_LAYOUT.modules.map((m) => [m.id, m]));
    // 存里的合法项（同 id 只取第一次出现），顺序即用户排的顺序。
    const seen = new Map<DashboardModuleId, DashboardModuleEntry>();
    // 旧 half 宽度轮流分左右的游标：第一个 half 给左列，下一个给右列，依此类推。
    let nextHalfCol: DashboardColumn = "left";
    for (const item of stored) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Partial<DashboardModuleEntry> & { width?: unknown };
      if (!isModuleId(entry.id) || seen.has(entry.id)) continue;
      const fallback = defaults.get(entry.id) as DashboardModuleEntry;
      let col: DashboardColumn;
      if (isColumn(entry.col)) {
        col = entry.col;
      } else if (isLegacyWidth(entry.width)) {
        col = migrateLegacyWidth(entry.width, nextHalfCol);
        if (entry.width === "half") nextHalfCol = nextHalfCol === "left" ? "right" : "left";
      } else {
        col = fallback.col;
      }
      seen.set(entry.id, {
        id: entry.id,
        enabled: typeof entry.enabled === "boolean" ? entry.enabled : fallback.enabled,
        col,
      });
    }
    // 存里没有的模块按默认顺序补在后面，保证 9 个模块一个不少。
    const modules = [...seen.values()];
    for (const fallback of DEFAULT_DASHBOARD_LAYOUT.modules) {
      if (!seen.has(fallback.id)) modules.push({ ...fallback });
    }
    return { modules, ratio };
  } catch {
    return cloneDefaultLayout();
  }
}

export function saveDashboardLayout(layout: DashboardLayout): void {
  try {
    localStorage.setItem(DASHBOARD_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // 存储不可用（如隐私模式）时静默失败，不阻塞页面。
  }
}

/**
 * 应用布局：发自定义事件让页面实时跟随（Dashboard 经 useDashboardLayout 订阅）。
 * 只发事件，不写 localStorage；持久化由 saveDashboardLayout 负责。
 */
export function applyDashboardLayout(layout: DashboardLayout): void {
  window.dispatchEvent(new CustomEvent(DASHBOARD_LAYOUT_CHANGED_EVENT, { detail: layout }));
}

/** 恢复 DEFAULT_DASHBOARD_LAYOUT 并 apply + save，返回恢复后的布局。 */
export function resetDashboardLayout(): DashboardLayout {
  const layout: DashboardLayout = cloneDefaultLayout();
  applyDashboardLayout(layout);
  saveDashboardLayout(layout);
  return layout;
}

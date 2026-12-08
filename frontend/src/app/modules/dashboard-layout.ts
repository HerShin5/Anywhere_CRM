/**
 * 仪表盘布局 · 模块注册表（A 批）
 * ---------------------------------------------------------------
 * 仪表盘有哪些模块、每个模块默认开不开、默认占几栏、中文名和说明，
 * 以及 localStorage 读写 + 实时跟随事件，都定在这里。
 * B 批（配置页）与 C 批（待办 / 线索模块内容）按这里的 id 与函数名来，不许擅自改名。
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
export type DashboardModuleId = "kpi" | "trend" | "clock" | "funnel" | "feed" | "todos" | "leads";

/** 宽度对应 12 栏网格的栏数：full 12 / two-thirds 8 / half 6 / third 4。 */
export type DashboardWidth = "full" | "two-thirds" | "half" | "third";

export interface DashboardModuleEntry {
  id: DashboardModuleId;
  enabled: boolean;
  width: DashboardWidth;
}

export interface DashboardLayout {
  modules: DashboardModuleEntry[];
}

function cloneDefaultLayout(): DashboardLayout {
  return { modules: DEFAULT_DASHBOARD_LAYOUT.modules.map((m) => ({ ...m })) };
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
];

/* ============ 默认布局（= 现在 V2 的样子） ============ */
export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  modules: [
    { id: "kpi", enabled: true, width: "full" },
    { id: "trend", enabled: true, width: "two-thirds" },
    { id: "clock", enabled: true, width: "third" },
    { id: "funnel", enabled: true, width: "half" },
    { id: "feed", enabled: true, width: "half" },
    { id: "todos", enabled: false, width: "half" },
    { id: "leads", enabled: false, width: "half" },
  ],
};

/* ============ 读写 + 应用 ============ */
export const DASHBOARD_LAYOUT_STORAGE_KEY = "anywhere-dashboard-layout";
export const DASHBOARD_LAYOUT_CHANGED_EVENT = "anywhere-dashboard-layout-changed";

const MODULE_IDS: readonly DashboardModuleId[] = ["kpi", "trend", "clock", "funnel", "feed", "todos", "leads"];
const WIDTHS: readonly DashboardWidth[] = ["full", "two-thirds", "half", "third"];

function isModuleId(value: unknown): value is DashboardModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}

function isWidth(value: unknown): value is DashboardWidth {
  return typeof value === "string" && (WIDTHS as readonly string[]).includes(value);
}

/**
 * 读布局：读不到 / JSON 坏了 / modules 不是数组时回落整份默认值；
 * 某个模块的 id 不合法、宽度不合法或 enabled 不是布尔值时，该项回落默认值，
 * 其余项照常用；顺序按存的顺序走（存里没有的模块按默认顺序补在后面），
 * 未知 id 直接丢弃，不抛错。（localStorage 不可用时同样回落默认值。）
 */
export function loadDashboardLayout(): DashboardLayout {
  try {
    const raw = localStorage.getItem(DASHBOARD_LAYOUT_STORAGE_KEY);
    if (!raw) return cloneDefaultLayout();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return cloneDefaultLayout();
    const stored = (parsed as Partial<DashboardLayout>).modules;
    if (!Array.isArray(stored)) return cloneDefaultLayout();

    const defaults = new Map(DEFAULT_DASHBOARD_LAYOUT.modules.map((m) => [m.id, m]));
    // 存里的合法项（同 id 只取第一次出现），顺序即用户排的顺序。
    const seen = new Map<DashboardModuleId, DashboardModuleEntry>();
    for (const item of stored) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Partial<DashboardModuleEntry>;
      if (!isModuleId(entry.id) || seen.has(entry.id)) continue;
      const fallback = defaults.get(entry.id) as DashboardModuleEntry;
      seen.set(entry.id, {
        id: entry.id,
        enabled: typeof entry.enabled === "boolean" ? entry.enabled : fallback.enabled,
        width: isWidth(entry.width) ? entry.width : fallback.width,
      });
    }
    // 存里没有的模块按默认顺序补在后面，保证 7 个模块一个不少。
    const modules = [...seen.values()];
    for (const fallback of DEFAULT_DASHBOARD_LAYOUT.modules) {
      if (!seen.has(fallback.id)) modules.push({ ...fallback });
    }
    return { modules };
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

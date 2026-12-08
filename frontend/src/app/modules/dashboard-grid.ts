/**
 * 仪表盘网格纯逻辑（F1，2026-12-08）
 * ---------------------------------------------------------------
 * 12 列画布上的格子运算，不含 React、不碰 localStorage、不碰 DOM，
 * 方便用 tsx 直接实测（见 /tmp 的实测脚本，不提交）。
 * 布局类型与默认值见 dashboard-layout.ts；这里只做格子层面的计算。
 */
import { DEFAULT_DASHBOARD_LAYOUT, getModuleMinW, isValidRect } from "./dashboard-layout";
import type { DashboardModuleEntry, DashboardModuleId, GridRect } from "./dashboard-layout";

/** 两个格子是否重叠（AABB：x / y 区间都相交才算重叠，边贴边不算）。 */
export function overlaps(a: GridRect, b: GridRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** rect 位置是否空闲（与已放的格子都不重叠；ignoreId 的那项不参与判断，挪格子时用）。 */
export function isFree(items: readonly DashboardModuleEntry[], rect: GridRect, ignoreId?: DashboardModuleId): boolean {
  return items.every((m) => m.id === ignoreId || !overlaps(m.rect, rect));
}

/**
 * 从左上起按行扫描，找第一个能放下 w × h 的空位（先扫第 0 行从左到右，
 * 再下一行……）。w / h 先夹到 1..12；画布纵向无上限，总能找到空位。
 */
export function findFirstFree(items: readonly DashboardModuleEntry[], w: number, h: number): GridRect {
  const cw = Math.min(12, Math.max(1, Math.floor(w) || 1));
  const ch = Math.min(12, Math.max(1, Math.floor(h) || 1));
  for (let y = 0; ; y++) {
    for (let x = 0; x + cw <= 12; x++) {
      const rect = { x, y, w: cw, h: ch };
      if (isFree(items, rect)) return rect;
    }
  }
}

/** rect 夹到画布内：w / h 夹到 1..12，x 夹到 0..12 - w，y 不小于 0。 */
export function clampRect(rect: GridRect): GridRect {
  const w = Math.min(12, Math.max(1, Math.floor(rect.w) || 1));
  const h = Math.min(12, Math.max(1, Math.floor(rect.h) || 1));
  const x = Math.min(12 - w, Math.max(0, Math.floor(rect.x) || 0));
  const y = Math.max(0, Math.floor(rect.y) || 0);
  return { x, y, w, h };
}

/**
 * 归一化一份布局（返回新数组，不改传入的项）：
 * - 去重 id（同 id 只留第一次出现）、丢弃未知 id；
 * - 缺失模块按默认顺序补齐（默认开关 + 默认 rect）；
 * - 非法 rect 回落该模块默认 rect；
 * - 已开启模块的窄 rect（w < minW）先按 minW 夹宽（x 超出时左挪到 12 - minW），
 *   再走下面的重叠判断——夹宽后放不下由 findFirstFree 移去空位，不留窄条；
 *   未开启模块不动（加回时由 addModuleToLayout 夹宽）；
 * - 解重叠：按顺序保留先占的，后占的移去最近空位（findFirstFree，从左上起扫）。
 * 默认布局、迁移后的布局本身无重叠时，原样返回（只换新对象）。
 */
export function normalizeLayout(items: readonly DashboardModuleEntry[]): DashboardModuleEntry[] {
  const defaults = new Map(DEFAULT_DASHBOARD_LAYOUT.items.map((m) => [m.id, m]));
  const placed: DashboardModuleEntry[] = [];
  const seen = new Set<DashboardModuleId>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (!defaults.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    const fallback = defaults.get(item.id) as DashboardModuleEntry;
    const rect = isValidRect(item.rect) ? { ...item.rect } : { ...fallback.rect };
    const enabled = typeof item.enabled === "boolean" ? item.enabled : fallback.enabled;
    // G2：已开启的窄卡先夹宽到 minW，再走重叠判断（见上面注释）。
    if (enabled) {
      const minW = getModuleMinW(item.id);
      if (rect.w < minW) {
        rect.w = minW;
        rect.x = Math.min(rect.x, 12 - minW);
      }
    }
    const entry: DashboardModuleEntry = {
      id: item.id,
      enabled,
      rect,
    };
    if (!isFree(placed, entry.rect)) {
      entry.rect = findFirstFree(placed, entry.rect.w, entry.rect.h);
    }
    placed.push(entry);
  }
  for (const fallback of DEFAULT_DASHBOARD_LAYOUT.items) {
    if (seen.has(fallback.id)) continue;
    const entry: DashboardModuleEntry = {
      id: fallback.id,
      enabled: fallback.enabled,
      rect: { ...fallback.rect },
    };
    if (!isFree(placed, entry.rect)) {
      entry.rect = findFirstFree(placed, entry.rect.w, entry.rect.h);
    }
    placed.push(entry);
  }
  return placed;
}

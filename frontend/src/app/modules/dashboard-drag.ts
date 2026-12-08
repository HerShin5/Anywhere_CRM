/**
 * 仪表盘拖拽换位置（D1 批）· 纯逻辑：落点命中 + 布局重排。
 * ---------------------------------------------------------------
 * 不碰 React、不碰 DOM 事件，只做三件事：
 * 1) captureDropGeometry：从已渲染的 .dash-columns 里量出各段 / 各列 / 各卡的位置
 *    （文档坐标；被拖的卡不参与量取，落点按“拖走它之后”的样子算，占位框插进来
 *    也不会让量取结果来回跳）；
 * 2) hitTestDropTarget：按指针位置命中最近的放置间隙；
 * 3) applyDropToLayout：按落点重排 layout.modules（KPI 永远第一个且 col 恒为 full）。
 * 事件接线与拖拽会话在 useDashboardDrag.ts；落点与重排都以“拖走被拖模块后剩下
 * 的段结构”（RestSegment）为准，快照里被拖的整行段直接不存在，被拖的列内卡
 * 从所在列的列表里去掉，段合并 / 段消失都不会错位。
 */
import type { DashboardColumn, DashboardLayout, DashboardModuleEntry, DashboardModuleId } from "./dashboard-layout";

/** 落点：插进某列的第 index 个间隙，或作为整行插在第 index 个段之前（index === 段数时放末尾）。 */
export type DropTarget =
  | { kind: "col"; segment: number; col: "left" | "right"; index: number }
  | { kind: "full"; index: number };

/** 拖走被拖模块后剩下的段结构（落点计算与重排都以它为准）。 */
export type RestSegment =
  | { kind: "full"; id: DashboardModuleId }
  | { kind: "pair"; left: DashboardModuleId[]; right: DashboardModuleId[] };

/** 桌面拖拽开启条件：细指针（鼠标）且宽度 > 1024px；触屏 / 窄屏不启用。 */
export function isDesktopDragCapable(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(pointer: fine)").matches && window.innerWidth > 1024;
}

/* ============ 几何快照 ============ */

export interface DropColumnGeometry {
  left: number;
  right: number;
  items: Array<{ id: DashboardModuleId; top: number; bottom: number }>;
}

export type DropSegmentGeometry =
  | { kind: "full"; id: DashboardModuleId; top: number; bottom: number }
  | {
      kind: "pair";
      top: number;
      bottom: number;
      gutterMid: number;
      left: DropColumnGeometry;
      right: DropColumnGeometry;
    };

export interface DropGeometry {
  segments: DropSegmentGeometry[];
}

/**
 * 量取落点几何：根节点是 .dash-columns（Dashboard.tsx 里挂 ref）。
 * 段由 data-dash-segment / data-dash-kind 标识，列由 data-dash-col 标识，
 * 卡片由 data-dash-module 标识；被拖的卡（draggedId）不参与量取，
 * 被拖的整行段整个跳过（拖走后它就不存在了）。
 * 坐标是文档坐标（rect + scroll），指针命中时用 client + scroll 对齐，
 * 拖动中滚动页面时由调用方重新量取。
 */
export function captureDropGeometry(root: HTMLElement, draggedId: DashboardModuleId): DropGeometry {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const rect = (el: Element): { top: number; bottom: number; left: number; right: number } => {
    const r = el.getBoundingClientRect();
    return { top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left + scrollX, right: r.right + scrollX };
  };
  const segments: DropSegmentGeometry[] = [];
  for (const segEl of Array.from(root.children)) {
    if (!(segEl instanceof HTMLElement)) continue;
    if (segEl.dataset.dashSegment === undefined) continue;
    const sr = rect(segEl);
    const kind = segEl.dataset.dashKind;
    if (kind === "full") {
      const id = segEl.dataset.dashModule as DashboardModuleId | undefined;
      if (!id || id === draggedId) continue;
      segments.push({ kind: "full", id, top: sr.top, bottom: sr.bottom });
    } else if (kind === "pair") {
      const readCol = (col: "left" | "right"): DropColumnGeometry | null => {
        for (const child of Array.from(segEl.children)) {
          if (!(child instanceof HTMLElement)) continue;
          if (child.dataset.dashCol !== col) continue;
          const cr = rect(child);
          const items: Array<{ id: DashboardModuleId; top: number; bottom: number }> = [];
          for (const itemEl of Array.from(child.children)) {
            if (!(itemEl instanceof HTMLElement)) continue;
            const id = itemEl.dataset.dashModule as DashboardModuleId | undefined;
            if (!id || id === draggedId) continue;
            const ir = rect(itemEl);
            items.push({ id, top: ir.top, bottom: ir.bottom });
          }
          return { left: cr.left, right: cr.right, items };
        }
        return null;
      };
      const left = readCol("left");
      const right = readCol("right");
      if (!left || !right) continue;
      segments.push({
        kind: "pair",
        top: sr.top,
        bottom: sr.bottom,
        gutterMid: (left.right + right.left) / 2,
        left,
        right,
      });
    }
  }
  return { segments };
}

/** 几何快照 → 剩下的段结构（id 顺序与快照一致，供重排用）。 */
export function restSegmentsFromGeometry(geo: DropGeometry): RestSegment[] {
  return geo.segments.map((s) =>
    s.kind === "full"
      ? { kind: "full", id: s.id }
      : { kind: "pair", left: s.left.items.map((it) => it.id), right: s.right.items.map((it) => it.id) },
  );
}

/* ============ 落点命中 ============ */

/**
 * 按指针位置（文档坐标）命中最近的放置间隙。
 * - 段：y 落在段上下各半个 gap（8px，--s4 的一半）内算该段，否则取最近的段；
 * - 一对左右列：x 在左右列分界线（两列间 gutter 中点）左 → 左列，右 → 右列，
 *   再按 y 与各卡中点的比较定列内间隙（空列只有一个间隙，index 0）；
 * - 整行段：y 在中点上 → 插到该段前，下 → 插到该段后；
 * - 不许插到 KPI 前面（KPI 永远第一个）：落点算到 0 时改成 1。
 */
export function hitTestDropTarget(geo: DropGeometry, x: number, y: number): DropTarget | null {
  const { segments } = geo;
  if (segments.length === 0) return null;
  let segIdx = -1;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (y >= s.top - 8 && y <= s.bottom + 8) {
      segIdx = i;
      break;
    }
  }
  if (segIdx === -1) {
    // y 没落在任何一段上下半个 gap 内：取最近的段（段间 gap 的归属按最近算）。
    let bestDist = Number.POSITIVE_INFINITY;
    segments.forEach((s, i) => {
      const d = y < s.top ? s.top - y : y - s.bottom;
      if (d < bestDist) {
        bestDist = d;
        segIdx = i;
      }
    });
  }
  const seg = segments[segIdx];
  if (seg.kind === "pair") {
    const col = x <= seg.gutterMid ? "left" : "right";
    const items = seg[col].items;
    let index = items.length;
    for (let i = 0; i < items.length; i++) {
      if (y < (items[i].top + items[i].bottom) / 2) {
        index = i;
        break;
      }
    }
    return { kind: "col", segment: segIdx, col, index };
  }
  let index = y < (seg.top + seg.bottom) / 2 ? segIdx : segIdx + 1;
  if (index === 0 && segments[0].kind === "full" && segments[0].id === "kpi") index = 1;
  return { kind: "full", index };
}

/**
 * 快照空间的落点 → 渲染空间的落点（Dashboard.tsx 渲染占位框用）。
 * 快照里没有被拖的整行段：落点位于它之后时，渲染下标要 +1；
 * 被拖模块在列里时段结构不变，不用换算（draggedFullSegmentIndex 传 -1 即原样返回）。
 */
export function toRenderedTarget(target: DropTarget, draggedFullSegmentIndex: number): DropTarget {
  if (draggedFullSegmentIndex === -1) return target;
  if (target.kind === "col") {
    return {
      ...target,
      segment: target.segment >= draggedFullSegmentIndex ? target.segment + 1 : target.segment,
    };
  }
  return { ...target, index: target.index > draggedFullSegmentIndex ? target.index + 1 : target.index };
}

/* ============ 布局重排 ============ */

/**
 * 按落点重排：先把剩下的段展平成线性顺序（对内左列在前、右列在后——
 * 渲染只认每列内部的顺序，这样展平与原排法渲染结果完全一致），再把被拖模块
 * 插到落点对应的线性下标并改 col；KPI 强制回第一个且 col 为 full。
 * 写回全量数组时：已启用槽位按新顺序替换，未启用模块原位不动，
 * 所以拖拽不会打乱还没开启的模块以后开启时的位置。
 */
export function applyDropToLayout(
  layout: DashboardLayout,
  draggedId: DashboardModuleId,
  target: DropTarget,
  restSegments: RestSegment[],
): DashboardLayout {
  if (draggedId === "kpi") return layout;
  const dragged = layout.modules.find((m) => m.id === draggedId);
  if (!dragged || !dragged.enabled) return layout;
  const byId = new Map(layout.modules.map((m) => [m.id, m]));
  const ordered: DashboardModuleEntry[] = [];
  for (const seg of restSegments) {
    if (seg.kind === "full") {
      const e = byId.get(seg.id);
      if (e) ordered.push(e);
    } else {
      for (const id of [...seg.left, ...seg.right]) {
        const e = byId.get(id);
        if (e) ordered.push(e);
      }
    }
  }
  // 段结构里丢了的已启用模块（理论上不应发生）补回末尾，防丢模块。
  const seen = new Set(ordered.map((m) => m.id));
  for (const m of layout.modules) {
    if (m.enabled && m.id !== draggedId && !seen.has(m.id)) ordered.push(m);
  }
  const countBefore = (n: number): number =>
    restSegments
      .slice(0, n)
      .reduce((sum, s) => sum + (s.kind === "full" ? 1 : s.left.length + s.right.length), 0);
  let insertAt: number;
  let newCol: DashboardColumn;
  if (target.kind === "full") {
    newCol = "full";
    const idx = Math.max(0, Math.min(restSegments.length, target.index));
    insertAt = countBefore(idx);
  } else {
    newCol = target.col;
    const seg = restSegments[target.segment];
    if (!seg || seg.kind !== "pair") return layout;
    const colList = target.col === "left" ? seg.left : seg.right;
    const j = Math.max(0, Math.min(colList.length, target.index));
    insertAt = countBefore(target.segment) + (target.col === "left" ? j : seg.left.length + j);
  }
  const moved: DashboardModuleEntry = { ...dragged, col: newCol };
  const nextEnabled = [...ordered.slice(0, insertAt), moved, ...ordered.slice(insertAt)];
  // KPI 永远第一个且 col 恒为 full（双保险：命中时已拦，这里再强制一次）。
  const kpiIdx = nextEnabled.findIndex((m) => m.id === "kpi");
  if (kpiIdx > 0) {
    const [kpi] = nextEnabled.splice(kpiIdx, 1);
    nextEnabled.unshift({ ...kpi, col: "full" });
  } else if (kpiIdx === 0) {
    nextEnabled[0] = { ...nextEnabled[0], col: "full" };
  }
  let ei = 0;
  const modules = layout.modules.map((m) => (m.enabled ? nextEnabled[ei++] : m));
  // D2 批：比例字段原样保留（只重排模块，不动 ratio）。
  return { ...layout, modules };
}

/** 两份布局是否完全相同（落位没变时不重复写 localStorage、不重复发事件）。 */
export function sameLayout(a: DashboardLayout, b: DashboardLayout): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

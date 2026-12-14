/**
 * useDashboardGridDrag：仪表盘网格拖拽换位 + 拖右下角改大小（F2，2026-12-08；
 * 拖拽模型 2026-12-14 按 react-grid-layout 重做）
 * ---------------------------------------------------------------
 * Pointer Events 原生实现，零新依赖；纯逻辑在 dashboard-grid-drag.ts
 * （previewMoveModule 碰撞推移），这里只做指针会话与几何快照。
 *
 * 拖拽（2026-12-14，大哥亲拖证伪旧版后重做）：
 * - 旧版只找最近空位、其他卡不让位：占位跳空洞、向上拖弹回、卡拖不回。
 *   新版学 react-grid-layout：被拖卡落指针指向的目标格（占位 = 目标格），
 *   被撞卡在 previewItems 里交换 / 向下级联推移，拖动中就按 preview 渲染
 *   让位；每次预览从拖拽开始的原始布局重算，不振荡；松手提交同一份
 *   preview，落点与占位一致、不弹回。
 * - 边缘自动滚动（学 dnd-kit AutoScroller）：指针进滚动容器上下边缘区时
 *   rAF 滚动实际滚动容器（.content 祖先，找不到才滚 window），速度随
 *   贴边程度加快；滚动中按上次指针位置重算目标。
 * - delta 补偿 scrollDelta：卡片位移 = 指针位移 + 容器滚动量，页面滚了
 *   卡仍粘在指针下，不脱钩（旧版只算 client 差，滚动后脱钩）。
 * - Esc / pointercancel 取消回原位并走 onDragBlocked 提示；推移失败
 *   （preview 为 null）松手同样提示，不假装成功。
 *
 * 其余约定不变：
 * - 只认拖动手柄（gripProps）与右下角改大小手柄（resizeHandleProps）。
 * - 4px 位移阈值：点一下手柄不算拖。
 * - 落位 / 改大小后走调用方 onCommit（Dashboard 写回整个 layout 对象）。
 * - Esc 归属：拖动 / 改大小进行中 Esc 只取消本次操作；不在操作中时
 *   Esc 交给 onRequestExitEdit 退出编辑模式。一次 Esc 只做一件事。
 * - 只在桌面开启（pointer: fine 且宽 > 1024px）。
 * - prefers-reduced-motion 下无补间动画（Dashboard 的 FLIP 自行判断）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { DashboardLayout, DashboardModuleEntry, DashboardModuleId, GridRect } from "./dashboard-layout";
import {
  GRID_COLUMNS,
  MAX_RESIZE_HEIGHT,
  previewMoveModule,
  resizeModule,
} from "./dashboard-grid-drag";
import type { DragPreview } from "./dashboard-grid-drag";
import { getModuleMinW } from "./dashboard-layout";

/** 开始拖拽前要移动的最小距离（点一下手柄不算拖）。 */
const DRAG_THRESHOLD_PX = 4;
/** 边缘自动滚动触发区（距滚动容器上下沿的 px）。 */
const AUTO_SCROLL_EDGE_PX = 72;
/** 边缘自动滚动最大速度（px/帧，指针贴到边时；速度按贴边程度平方加速，
    刚进边缘区慢慢滚、贴死边才快，不会一碰就飞出去）。 */
const AUTO_SCROLL_MAX_PX = 14;

/** 网格几何快照（拖拽开始时量取；left/top 随滚动刷新，行几何保持原始布局的）。 */
interface DragGeometry {
  /** 网格左沿（视口坐标 px）。 */
  left: number;
  /** 网格顶沿（视口坐标 px）。 */
  top: number;
  /** 网格宽（px，12 列 + 11 条缝）。 */
  width: number;
  /** 列缝 / 行缝（px，grid gap）。 */
  gap: number;
  /** 单行高兜底（px）：被拖卡实高 / 跨行数，超出已有行时外推用。 */
  rowHeight: number;
  /** 原始布局每行的顶边（相对网格顶，px）：目标行按最近行顶吸附，
      preview 让位改了行高也不反馈进映射，拖动中不跳格。 */
  rowTops: number[];
  /** 原始布局每行的行高（px），占位框高度按目标行实高算。 */
  rowHeights: number[];
}

export interface GridDragState {
  id: DashboardModuleId;
  origin: GridRect;
  /** 目标格（指针指向的格子，占位框就画这里；被撞卡已在 previewItems 里让位）。 */
  target: GridRect;
  /** 预览布局：拖动中其他卡按这里的 rect 渲染让位，松手提交的就是它。 */
  previewItems: DashboardModuleEntry[];
  /** 被拖卡片跟随指针的位移（px，已补偿滚动量，卡粘指针不脱钩）。 */
  deltaX: number;
  deltaY: number;
  /** 占位框像素位置（相对网格左上角）：等于目标格的像素范围，
      不进网格排布，空行不会把占位框撑高。 */
  targetPx: { left: number; top: number; width: number; height: number };
}

export interface GridResizeState {
  id: DashboardModuleId;
  origin: GridRect;
  /** 目标尺寸虚影格（指针位置换算的格数，已夹取）。 */
  ghost: GridRect;
  /** 虚影框像素位置（相对网格左上角），同占位框不进网格排布。 */
  ghostPx: { left: number; top: number; width: number; height: number };
}

export interface DashboardGridDrag {
  /** 桌面拖拽是否开启（pointer: fine 且宽度 > 1024px）。 */
  enabled: boolean;
  /** 进行中的拖拽（null = 没在拖）。 */
  drag: GridDragState | null;
  /** 拖动中的预览布局（null = 没在拖）；其他卡按它渲染让位。 */
  previewItems: DashboardModuleEntry[] | null;
  /** 进行中的改大小（null = 没在改）。 */
  resize: GridResizeState | null;
  /** 是否正在拖拽或改大小（Dashboard 的 Esc 靠它判断这次 Esc 该不该退出编辑模式）。 */
  interacting: boolean;
  /** 挂到 .dash-grid 上，供量取网格几何用。 */
  gridRef: RefObject<HTMLDivElement | null>;
  /** 传给拖动手柄的 props：onPointerDown 启动拖拽。 */
  gripProps: (id: DashboardModuleId) => {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  };
  /** 传给右下角改大小手柄的 props：onPointerDown 启动改大小。 */
  resizeHandleProps: (id: DashboardModuleId) => {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  };
}

interface DragSession {
  kind: "drag" | "resize";
  id: DashboardModuleId;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  origin: GridRect;
  /** 拖拽开始的原始布局：每次预览都从它重算，不累积漂移。 */
  originItems: DashboardModuleEntry[];
  /** 拖拽：当前预览（目标格 + 让位布局）；改大小不用。 */
  preview: DragPreview | null;
  /** 改大小：当前目标尺寸虚影格。 */
  target: GridRect;
  geom: DragGeometry | null;
  /** 被改卡片的格子元素（改大小时重取它的位置）。 */
  cellEl: HTMLElement | null;
  /** 指针在卡片内的抓取偏移（px）：落点按卡片左上角吸附，不按指针所在格。 */
  grabOffsetX: number;
  grabOffsetY: number;
  /** 卡片实测像素宽高（几何兜底用）。 */
  cellWidth: number;
  cellHeight: number;
  /** 实际滚动容器（.content 祖先）；null = 滚 window。 */
  scrollEl: HTMLElement | null;
  /** 会话开始时的滚动量，delta 补偿与自动滚动都以它为基准。 */
  startScrollLeft: number;
  startScrollTop: number;
  /** 边缘自动滚动的 rAF id（0 = 没在滚）。 */
  autoScrollRaf: number;
}

function isDesktopDragCapable(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(pointer: fine)").matches && window.innerWidth > 1024;
}

/** 找实际滚动容器：从网格往上找 overflow 可滚且内容真溢出的祖先；找不到滚 window。 */
function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && node !== document.body) {
    const cs = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function scrollPos(el: HTMLElement | null): { left: number; top: number } {
  return el ? { left: el.scrollLeft, top: el.scrollTop } : { left: window.scrollX, top: window.scrollY };
}

export function useDashboardGridDrag(
  layout: DashboardLayout,
  opts: {
    editing: boolean;
    onCommit: (items: DashboardModuleEntry[]) => void;
    onRequestExitEdit: () => void;
    /** 拖拽改大小时 fitResize 在 minW 下原位放不下、布局原样不动（G1，2026-12-08）：调用方 toast“空间不够，先挪开旁边的卡”。 */
    /** 当前角色看得见的模块 id：看不见的已开启卡不渲染、不作拖拽/压实障碍。 */
    visibleIds?: readonly DashboardModuleId[];
    onResizeBlocked?: () => void;
    /** 拖拽被取消（Esc / pointercancel）或推移失败松手：调用方 toast 明说回原位，不假装成功。 */
    onDragBlocked?: (reason: "cancelled" | "blocked") => void;
  },
): DashboardGridDrag {
  const [enabled, setEnabled] = useState<boolean>(() => isDesktopDragCapable());
  const [drag, setDrag] = useState<GridDragState | null>(null);
  const [resize, setResize] = useState<GridResizeState | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const sessionRef = useRef<DragSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // 指针类型 / 宽度变化时重算是否开启桌面拖拽。
  useEffect(() => {
    const onChange = () => setEnabled(isDesktopDragCapable());
    window.addEventListener("resize", onChange);
    window.matchMedia("(pointer: fine)").addEventListener("change", onChange);
    return () => {
      window.removeEventListener("resize", onChange);
      window.matchMedia("(pointer: fine)").removeEventListener("change", onChange);
    };
  }, []);

  // 会话结束时清监听、停自动滚动、清 body 标记（组件卸载时也清，避免残留）。
  const endSession = useCallback(() => {
    const s = sessionRef.current;
    if (s && s.autoScrollRaf) cancelAnimationFrame(s.autoScrollRaf);
    cleanupRef.current?.();
    cleanupRef.current = null;
    sessionRef.current = null;
    document.body.classList.remove("dash-grid-dragging");
    document.body.classList.remove("dash-grid-resizing");
    setDrag(null);
    setResize(null);
  }, []);
  useEffect(() => () => endSession(), [endSession]);

  /** 量取网格几何：列宽由网格宽 + gap 现算；行顶/行高读 computed gridTemplateRows
      （原始布局的真实行几何，行高不齐也对得上）；读不到时退回被拖卡实高均分。 */
  const snapshotGeometry = useCallback((cellEl: HTMLElement | null, spanH: number): DragGeometry | null => {
    const grid = gridRef.current;
    if (!grid) return null;
    const r = grid.getBoundingClientRect();
    const cs = window.getComputedStyle(grid);
    const gap = parseFloat(cs.columnGap) || 0;
    let rowHeight = 120;
    if (cellEl && spanH > 0) {
      // 卡片高 = h * 行高 + (h - 1) * 缝 → 行高 = (高 - (h-1) * 缝) / h。
      rowHeight = Math.max(1, (cellEl.getBoundingClientRect().height - (spanH - 1) * gap) / spanH);
    }
    const rowHeights = (cs.gridTemplateRows || "")
      .split(/\s+/)
      .map((v) => parseFloat(v))
      .filter((v) => Number.isFinite(v) && v > 0);
    const rowTops: number[] = [];
    let acc = 0;
    for (const h of rowHeights) {
      rowTops.push(acc);
      acc += h + gap;
    }
    return { left: r.left, top: r.top, width: r.width, gap, rowHeight, rowTops, rowHeights };
  }, []);

  /** 第 y 行的顶边（相对网格顶）：已有行用快照，超出按最后一行高 + 缝外推。 */
  const rowTopPx = useCallback((geom: DragGeometry, y: number): number => {
    const n = geom.rowTops.length;
    if (n === 0) return y * (geom.rowHeight + geom.gap);
    if (y < n) return geom.rowTops[y];
    const pitch = (geom.rowHeights[n - 1] || geom.rowHeight) + geom.gap;
    return geom.rowTops[n - 1] + (y - (n - 1)) * pitch;
  }, []);

  /** 卡片顶边像素（相对网格顶）吸附到最近的行：过半行才换行，落点跟手不跳。 */
  const nearestRow = useCallback(
    (geom: DragGeometry, topPx: number): number => {
      if (topPx <= 0) return 0;
      // 先按外推步距估个上界，再在附近找最近行顶（行数不多，直接扫）。
      let best = 0;
      let bestDist = Math.abs(rowTopPx(geom, 0) - topPx);
      for (let y = 1; ; y++) {
        const top = rowTopPx(geom, y);
        const dist = Math.abs(top - topPx);
        if (dist < bestDist) {
          best = y;
          bestDist = dist;
        }
        if (top > topPx + bestDist) break;
      }
      return best;
    },
    [rowTopPx],
  );

  /** 拖拽预览：指针 → 目标格（卡片左上角吸附）→ previewMoveModule 碰撞推移。
      始终从原始布局重算；推移失败返回 null（调用方保留上一帧并在松手提示）。 */
  const computePreview = useCallback(
    (s: DragSession, clientX: number, clientY: number): DragPreview | null => {
      if (!s.geom) return null;
      const colPitch = (s.geom.width + s.geom.gap) / GRID_COLUMNS;
      const gx = Math.round((clientX - s.grabOffsetX - s.geom.left) / colPitch);
      const gy = nearestRow(s.geom, clientY - s.grabOffsetY - s.geom.top);
      return previewMoveModule(
        s.originItems,
        s.id,
        { x: gx, y: gy, w: s.origin.w, h: s.origin.h },
        optsRef.current.visibleIds,
      );
    },
    [nearestRow],
  );

  /** 占位/虚影像素框：等于目标格的像素范围（行高按原始布局快照）。 */
  const rectToPx = useCallback(
    (s: DragSession, rect: GridRect) => {
      if (!s.geom) return { left: 0, top: 0, width: s.cellWidth, height: s.cellHeight };
      const colPitch = (s.geom.width + s.geom.gap) / GRID_COLUMNS;
      const top = rowTopPx(s.geom, rect.y);
      const bottom = rowTopPx(s.geom, rect.y + rect.h) - s.geom.gap;
      return {
        left: rect.x * colPitch,
        top,
        width: rect.w * colPitch - s.geom.gap,
        height: Math.max(1, bottom - top),
      };
    },
    [rowTopPx],
  );

  /** 改大小目标：指针位置换算格数，w 夹 minW..12、h 夹 1..6，x + w ≤ 12。
      虚影绝不比 minW 窄（G1，2026-12-08）：卡片贴着右沿、minW 塞不下时往左挪 x。 */
  const computeResizeGhost = useCallback((s: DragSession, clientX: number, clientY: number): GridRect => {
    if (!s.geom || !s.cellEl) return { ...s.origin };
    const cellRect = s.cellEl.getBoundingClientRect();
    const colPitch = (s.geom.width + s.geom.gap) / GRID_COLUMNS;
    const rowPitch = s.geom.rowHeight + s.geom.gap;
    const minW = getModuleMinW(s.id);
    let w = Math.round((clientX - cellRect.left + s.geom.gap / 2) / colPitch);
    w = Math.min(GRID_COLUMNS, Math.max(minW, w));
    const x = Math.min(s.origin.x, GRID_COLUMNS - w);
    let h = Math.round((clientY - cellRect.top + s.geom.gap / 2) / rowPitch);
    h = Math.min(MAX_RESIZE_HEIGHT, Math.max(1, h));
    return { x, y: s.origin.y, w, h };
  }, []);

  /** 刷新几何的视口位置（滚动后网格顶/左变了，行几何快照不变）。 */
  const refreshGeomOrigin = useCallback((s: DragSession) => {
    const grid = gridRef.current;
    if (!grid || !s.geom) return;
    const r = grid.getBoundingClientRect();
    s.geom.left = r.left;
    s.geom.top = r.top;
    s.geom.width = r.width;
  }, []);

  /** 按当前指针位置重算并发布拖拽 / 改大小状态（move、滚动、自动滚动共用）。 */
  const publish = useCallback(
    (s: DragSession) => {
      refreshGeomOrigin(s);
      if (s.kind === "drag") {
        const preview = computePreview(s, s.lastX, s.lastY);
        if (preview) s.preview = preview;
        if (!s.preview) return;
        const scroll = scrollPos(s.scrollEl);
        setDrag({
          id: s.id,
          origin: s.origin,
          target: s.preview.target,
          previewItems: s.preview.items,
          // delta 补偿滚动量：页面滚多少，卡就多走多少，始终粘在指针下。
          deltaX: s.lastX - s.startX + (scroll.left - s.startScrollLeft),
          deltaY: s.lastY - s.startY + (scroll.top - s.startScrollTop),
          targetPx: rectToPx(s, s.preview.target),
        });
      } else {
        s.target = computeResizeGhost(s, s.lastX, s.lastY);
        setResize({ id: s.id, origin: s.origin, ghost: s.target, ghostPx: rectToPx(s, s.target) });
      }
    },
    [computePreview, computeResizeGhost, rectToPx, refreshGeomOrigin],
  );

  /** 边缘自动滚动速度（px/帧，带方向）：指针进上下边缘区才有，越贴边越快。 */
  const autoScrollVelocity = useCallback((s: DragSession): number => {
    const rect = s.scrollEl
      ? s.scrollEl.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };
    const fromTop = s.lastY - rect.top;
    const fromBottom = rect.bottom - s.lastY;
    if (fromTop < AUTO_SCROLL_EDGE_PX) {
      const t = Math.min(1, Math.max(0, 1 - fromTop / AUTO_SCROLL_EDGE_PX));
      return -(2 + (AUTO_SCROLL_MAX_PX - 2) * t * t);
    }
    if (fromBottom < AUTO_SCROLL_EDGE_PX) {
      const t = Math.min(1, Math.max(0, 1 - fromBottom / AUTO_SCROLL_EDGE_PX));
      return 2 + (AUTO_SCROLL_MAX_PX - 2) * t * t;
    }
    return 0;
  }, []);

  /** 启动 / 停止边缘自动滚动 rAF：滚动中每帧重算目标，指针离开边缘区自动停。 */
  const syncAutoScroll = useCallback(
    (s: DragSession) => {
      if (!s.active || autoScrollVelocity(s) === 0) {
        if (s.autoScrollRaf) cancelAnimationFrame(s.autoScrollRaf);
        s.autoScrollRaf = 0;
        return;
      }
      if (s.autoScrollRaf) return;
      const tick = () => {
        s.autoScrollRaf = 0;
        if (sessionRef.current !== s || !s.active) return;
        const v = autoScrollVelocity(s);
        if (v === 0) return;
        if (s.scrollEl) s.scrollEl.scrollTop += v;
        else window.scrollBy(0, v);
        publish(s);
        s.autoScrollRaf = requestAnimationFrame(tick);
      };
      s.autoScrollRaf = requestAnimationFrame(tick);
    },
    [autoScrollVelocity, publish],
  );

  /** 启动一次指针会话（拖拽或改大小共用）：挂 window 级 move/up/cancel + Esc + 滚动重算。 */
  const startSession = useCallback(
    (kind: "drag" | "resize", id: DashboardModuleId, e: React.PointerEvent<HTMLElement>) => {
      if (!optsRef.current.editing || !isDesktopDragCapable() || sessionRef.current) return;
      const entry = layoutRef.current.items.find((m) => m.id === id);
      if (!entry || !entry.enabled) return;
      if (kind === "resize" && id === "kpi") return; // KPI 不参与改大小。
      e.preventDefault();
      e.stopPropagation();
      const cellEl = e.currentTarget.closest<HTMLElement>("[data-dash-module]");
      const cellRect = cellEl?.getBoundingClientRect();
      const origin: GridRect = { ...entry.rect };
      const scrollEl = findScrollContainer(gridRef.current);
      const scroll = scrollPos(scrollEl);
      const session: DragSession = {
        kind,
        id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        active: false,
        origin,
        originItems: layoutRef.current.items,
        preview: null,
        target: { ...origin },
        geom: snapshotGeometry(cellEl, origin.h),
        cellEl,
        grabOffsetX: cellRect ? e.clientX - cellRect.left : 0,
        grabOffsetY: cellRect ? e.clientY - cellRect.top : 0,
        cellWidth: cellRect?.width ?? 0,
        cellHeight: cellRect?.height ?? 0,
        scrollEl,
        startScrollLeft: scroll.left,
        startScrollTop: scroll.top,
        autoScrollRaf: 0,
      };
      sessionRef.current = session;

      const onMove = (ev: PointerEvent) => {
        const s = sessionRef.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        s.lastX = ev.clientX;
        s.lastY = ev.clientY;
        if (!s.active) {
          if (Math.hypot(ev.clientX - s.startX, ev.clientY - s.startY) < DRAG_THRESHOLD_PX) return;
          s.active = true;
          document.body.classList.add(kind === "drag" ? "dash-grid-dragging" : "dash-grid-resizing");
        }
        publish(s);
        syncAutoScroll(s);
      };

      // 松手：拖拽提交拖动中的同一份 preview（落点 = 占位，不弹回）；
      // 没挪窝（拖回原位）不写回；preview 为空说明推移失败，明说提示。
      // 改大小按虚影格写回，放不下回原尺寸并提示。
      const onUp = (ev: PointerEvent) => {
        const s = sessionRef.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        const wasActive = s.active;
        const skind = s.kind;
        const sid = s.id;
        const origin = s.origin;
        const preview = s.preview;
        const target = s.target;
        endSession();
        if (!wasActive) return;
        if (skind === "drag") {
          if (!preview) {
            optsRef.current.onDragBlocked?.("blocked");
          } else if (preview.movedIds.length > 0) {
            optsRef.current.onCommit(preview.items);
          }
          return;
        }
        const next = resizeModule(layoutRef.current.items, sid, target.w, target.h, optsRef.current.visibleIds);
        const changed = next.find((m) => m.id === sid);
        const rectChanged =
          changed &&
          (changed.rect.x !== origin.x ||
            changed.rect.y !== origin.y ||
            changed.rect.w !== origin.w ||
            changed.rect.h !== origin.h);
        if (rectChanged) {
          optsRef.current.onCommit(next);
        } else if (target.w !== origin.w || target.h !== origin.h) {
          optsRef.current.onResizeBlocked?.();
        }
      };

      const cancel = () => {
        const s = sessionRef.current;
        const wasActive = s?.active && s.kind === "drag";
        endSession(); // 取消：回原位，不写回。
        if (wasActive) optsRef.current.onDragBlocked?.("cancelled");
      };

      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === session.pointerId) cancel();
      };

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        if (!sessionRef.current) return;
        // 会话存在（已按下手柄，无论拖没拖起来）时 Esc 只取消本次操作，
        // 不退出编辑模式：一次 Esc 只做一件事。
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      };

      // 拖动中滚动页面（手动滚轮 / 自动滚动）：重算落点与 delta 补偿。
      const onScroll = () => {
        const s = sessionRef.current;
        if (!s || !s.active) return;
        publish(s);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("scroll", onScroll, true);
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("scroll", onScroll, true);
      };
    },
    [endSession, publish, snapshotGeometry, syncAutoScroll],
  );

  // 不在拖拽 / 改大小时，Esc 退出编辑模式（Dashboard 传 onRequestExitEdit）。
  useEffect(() => {
    if (!opts.editing) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" && ev.key !== "Esc") return;
      if (sessionRef.current?.active) return; // 进行中那次 Esc 由会话自己的监听处理。
      opts.onRequestExitEdit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [opts.editing, opts.onRequestExitEdit]);

  const gripProps = useCallback(
    (id: DashboardModuleId) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => startSession("drag", id, e),
    }),
    [startSession],
  );

  const resizeHandleProps = useCallback(
    (id: DashboardModuleId) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => startSession("resize", id, e),
    }),
    [startSession],
  );

  return {
    enabled,
    drag,
    previewItems: drag?.previewItems ?? null,
    resize,
    interacting: drag !== null || resize !== null,
    gridRef,
    gripProps,
    resizeHandleProps,
  };
}

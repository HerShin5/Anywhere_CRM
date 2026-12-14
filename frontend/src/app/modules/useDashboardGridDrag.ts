/**
 * useDashboardGridDrag：仪表盘网格拖拽换位 + 拖右下角改大小（F2，2026-12-08）
 * ---------------------------------------------------------------
 * Pointer Events 原生实现，零新依赖；纯逻辑在 dashboard-grid-drag.ts，
 * 这里只做指针会话（开始 / 移动 / 松手 / Esc 取消）与几何快照。
 *
 * - 只认拖动手柄拖拽（gripProps）与右下角改大小手柄（resizeHandleProps），
 *   卡片内“查看全部”等按钮与链接的点击一律不受影响。
 * - 4px 位移阈值：点一下手柄不算拖；Esc 取消（回原位，不写回）。
 * - 拖动中滚动页面时重取几何快照（scroll 捕获监听 + 每次 move 用最新 cell 位置）。
 * - 落位 / 改大小后走调用方 onCommit（Dashboard 里是 { version: 2, items } +
 *   applyDashboardLayout + saveDashboardLayout 写回整个 layout 对象），
 *   配置页订阅同一事件自动同步。
 * - Esc 的归属：拖动 / 改大小进行中时 Esc 只取消本次操作；不在操作中时
 *   Esc 交给 onRequestExitEdit（Dashboard 用来退出编辑模式）。这样两处
 *   Esc 不会抢：一次 Esc 只做一件事。
 * - 只在桌面开启（pointer: fine 且宽 > 1024px）；手机 / 触屏上 hook
 *   的 enabled 为 false，Dashboard 不渲染编辑入口与手柄。
 * - prefers-reduced-motion 下拖动无动画、直接落位：本 hook 本来就没有
 *   补间动画（位置直接 setState），过渡由 app.css 的媒体查询关掉。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { DashboardLayout, DashboardModuleEntry, DashboardModuleId, GridRect } from "./dashboard-layout";
import {
  GRID_COLUMNS,
  MAX_RESIZE_HEIGHT,
  moveModuleTo,
  nearestFreeKpiY,
  nearestFreeRect,
  resizeModule,
} from "./dashboard-grid-drag";
import { getModuleMinW } from "./dashboard-layout";
import type { GridGeometry } from "./dashboard-grid-drag";

/** 开始拖拽前要移动的最小距离（点一下手柄不算拖）。 */
const DRAG_THRESHOLD_PX = 4;

export interface GridDragState {
  id: DashboardModuleId;
  origin: GridRect;
  /** 落点预览格（已吸到最近空位，大小等于被拖卡片）。 */
  target: GridRect;
  /** 被拖卡片跟随指针的位移（相对起点，px）。 */
  deltaX: number;
  deltaY: number;
  /** 占位框像素位置（相对网格左上角）：宽高等于被拖卡片实测像素，
      不进网格排布，空行不会把占位框撑高（2026-12-14 大哥反馈橙色大空白）。 */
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
  /** 拖拽：当前落点预览格；改大小：当前目标尺寸虚影格。 */
  target: GridRect;
  geom: GridGeometry | null;
  /** 被改卡片的格子元素（滚动时重取它的位置）。 */
  cellEl: HTMLElement | null;
  /** 指针在卡片内的抓取偏移（px）：落点按卡片左上角吸附，
      不按指针所在格——抓手在右上角时落点不再跳格（2026-12-14）。 */
  grabOffsetX: number;
  grabOffsetY: number;
  /** 卡片实测像素宽高（占位框同尺寸用）。 */
  cellWidth: number;
  cellHeight: number;
}

function isDesktopDragCapable(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(pointer: fine)").matches && window.innerWidth > 1024;
}

export function useDashboardGridDrag(
  layout: DashboardLayout,
  opts: {
    editing: boolean;
    onCommit: (items: DashboardModuleEntry[]) => void;
    onRequestExitEdit: () => void;
    /** 拖拽改大小时 fitResize 在 minW 下原位放不下、布局原样不动（G1，2026-12-08）：调用方 toast“空间不够，先挪开旁边的卡”。 */
    onResizeBlocked?: () => void;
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

  // 会话结束时清监听与 body 标记（组件卸载时也清，避免残留）。
  const endSession = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    sessionRef.current = null;
    document.body.classList.remove("dash-grid-dragging");
    document.body.classList.remove("dash-grid-resizing");
    setDrag(null);
    setResize(null);
  }, []);
  useEffect(() => () => endSession(), [endSession]);

  /** 量取网格几何：列宽由网格宽 + gap 现算；行高由被拖卡片实高 / 跨行数现算。 */
  const snapshotGeometry = useCallback((cellEl: HTMLElement | null, spanH: number): GridGeometry | null => {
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
    return { left: r.left, top: r.top, width: r.width, gap, rowHeight };
  }, []);

  /** 拖拽落点：指针 → 格子 → 最近空位（KPI 只换 y，x 恒 0、w 恒 12、h 恒 1）。 */
  const computeDragTarget = useCallback((s: DragSession, clientX: number, clientY: number): GridRect => {
    const items = layoutRef.current.items;
    if (!s.geom) return { ...s.origin };
    // 网格吸附：按卡片左上角（指针减抓取偏移）四舍五入到最近格，
    // 过半格才换格，落点跟手不跳。
    const colPitch = (s.geom.width + s.geom.gap) / GRID_COLUMNS;
    const rowPitch = s.geom.rowHeight + s.geom.gap;
    const gx = Math.round((clientX - s.grabOffsetX - s.geom.left) / colPitch);
    const gy = Math.round((clientY - s.grabOffsetY - s.geom.top) / rowPitch);
    if (s.id === "kpi") {
      const y = nearestFreeKpiY(items, Math.max(0, gy));
      return { x: 0, y: y ?? s.origin.y, w: 12, h: 1 };
    }
    const desired: GridRect = {
      x: Math.min(Math.max(0, gx), GRID_COLUMNS - s.origin.w),
      y: Math.max(0, gy),
      w: s.origin.w,
      h: s.origin.h,
    };
    return nearestFreeRect(items, desired, s.id) ?? { ...s.origin };
  }, []);

  /** 占位/虚影像素框：左上角按目标格吸附位置，宽高用实测像素（拖拽）或格数换算（改大小）。 */
  const rectToPx = useCallback(
    (s: DragSession, rect: GridRect, useCellSize: boolean) => {
      if (!s.geom) return { left: 0, top: 0, width: s.cellWidth, height: s.cellHeight };
      const colPitch = (s.geom.width + s.geom.gap) / GRID_COLUMNS;
      const rowPitch = s.geom.rowHeight + s.geom.gap;
      return {
        left: rect.x * colPitch,
        top: rect.y * rowPitch,
        width: useCellSize ? s.cellWidth : rect.w * colPitch - s.geom.gap,
        height: useCellSize ? s.cellHeight : rect.h * rowPitch - s.geom.gap,
      };
    },
    [],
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

  /** 启动一次指针会话（拖拽或改大小共用）：挂 window 级 move/up/cancel + Esc + 滚动重取快照。 */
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
        target: { ...origin },
        geom: snapshotGeometry(cellEl, origin.h),
        cellEl,
        grabOffsetX: cellRect ? e.clientX - cellRect.left : 0,
        grabOffsetY: cellRect ? e.clientY - cellRect.top : 0,
        cellWidth: cellRect?.width ?? 0,
        cellHeight: cellRect?.height ?? 0,
      };
      sessionRef.current = session;

      const onMove = (ev: PointerEvent) => {
        const s = sessionRef.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        s.lastX = ev.clientX;
        s.lastY = ev.clientY;
        const dx = ev.clientX - s.startX;
        const dy = ev.clientY - s.startY;
        if (!s.active) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          s.active = true;
          document.body.classList.add(kind === "drag" ? "dash-grid-dragging" : "dash-grid-resizing");
        }
        if (s.kind === "drag") {
          s.target = computeDragTarget(s, ev.clientX, ev.clientY);
          setDrag({ id: s.id, origin: s.origin, target: s.target, deltaX: dx, deltaY: dy, targetPx: rectToPx(s, s.target, true) });
        } else {
          s.target = computeResizeGhost(s, ev.clientX, ev.clientY);
          setResize({ id: s.id, origin: s.origin, ghost: s.target, ghostPx: rectToPx(s, s.target, false) });
        }
      };

      // 松手：拖拽按预览格写回（moveModuleTo 再算一次最近空位，预览格本身已空闲，
      // 所以落点就是预览格）；改大小按虚影格写回（fitResize 只在 minW 以上缩，
      // 实在放不下回原尺寸）。没动过（点一下）不写回。
      const onUp = (ev: PointerEvent) => {
        const s = sessionRef.current;
        if (!s || ev.pointerId !== s.pointerId) return;
        const wasActive = s.active;
        const target = s.target;
        const sid = s.id;
        const skind = s.kind;
        const origin = s.origin;
        endSession();
        if (!wasActive) return;
        const items = layoutRef.current.items;
        const next =
          skind === "drag"
            ? moveModuleTo(items, sid, target)
            : resizeModule(items, sid, target.w, target.h);
        // 只有 rect 真变了才写回（move/resize 没挪窝时返回等值新数组，不制造无意义写回）。
        const changed = next.find((m) => m.id === sid);
        const rectChanged =
          changed &&
          (changed.rect.x !== origin.x ||
            changed.rect.y !== origin.y ||
            changed.rect.w !== origin.w ||
            changed.rect.h !== origin.h);
        if (rectChanged) {
          optsRef.current.onCommit(next);
        } else if (skind === "resize" && (target.w !== origin.w || target.h !== origin.h)) {
          // 拖着改了尺寸却一格都没动：fitResize 在 minW 下原位放不下，原样回原尺寸，
          // 布局不动，告诉调用方 toast“空间不够”（点一下没拖动时 target 就是 origin，不 toast）。
          optsRef.current.onResizeBlocked?.();
        }
      };

      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === session.pointerId) endSession(); // 取消：回原位，不写回。
      };

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        const s = sessionRef.current;
        if (!s) return;
        // 会话存在（已按下手柄，无论拖没拖起来）时 Esc 只取消本次操作，
        // 不退出编辑模式：一次 Esc 只做一件事。
        ev.preventDefault();
        ev.stopPropagation();
        endSession();
      };

      // 拖动中滚动页面：重取网格与卡片几何，再按上次指针位置重算落点 / 虚影。
      const onScroll = () => {
        const s = sessionRef.current;
        if (!s) return;
        s.geom = snapshotGeometry(s.cellEl, s.origin.h);
        if (!s.active) return;
        if (s.kind === "drag") {
          s.target = computeDragTarget(s, s.lastX, s.lastY);
          setDrag({
            id: s.id,
            origin: s.origin,
            target: s.target,
            deltaX: s.lastX - s.startX,
            deltaY: s.lastY - s.startY,
            targetPx: rectToPx(s, s.target, true),
          });
        } else {
          s.target = computeResizeGhost(s, s.lastX, s.lastY);
          setResize({ id: s.id, origin: s.origin, ghost: s.target, ghostPx: rectToPx(s, s.target, false) });
        }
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
    [computeDragTarget, computeResizeGhost, endSession, rectToPx, snapshotGeometry],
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
    resize,
    interacting: drag !== null || resize !== null,
    gridRef,
    gripProps,
    resizeHandleProps,
  };
}

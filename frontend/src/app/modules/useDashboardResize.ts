/**
 * useDashboardResize：仪表盘拖动改大小（D2 批）的 React hook。
 * ---------------------------------------------------------------
 * 两处拖拽，Pointer Events 原生实现，不引新依赖，只在桌面开启
 * （pointer: fine 且宽度 > 1024px，与 D1 的 isDesktopDragCapable 同条件，
 * resize / 指针类型变化时重算；手机 / 触屏不渲染手柄，单列照旧）。
 *
 * ① 卡片右边沿（.dash-resize-handle，在 .dash-item / .dash-full 里）：
 *    4px 位移阈值（点一下不算拖），拖动时按指针 x 吸附到最近的右沿锚点
 *    （dashboard-resize.ts 的 snapEdgeTarget：右列宽 / 左列宽 / 整行宽），
 *    虚影框（琥珀虚线，.dash-resize-ghost）实时显示目标大小与落位，
 *    松手改该模块的 col（三档：占整行 / 放左列 / 放右列），走现成的
 *    applyDashboardLayout + saveDashboardLayout 写回，配置页按钮自动同步。
 *    KPI 没有边沿手柄、不可改大小；只改宽度、不改高度，不提供纵向拖拽。
 * ② 两列中间的缝（.dash-gutter，在 .dash-pair 里）：
 *    拖动时按指针在 pair 里的横向位置吸附到最近的一档比例
 *    （1:1 / 3:2 / 2:1 / 3:1），拖动中 previewRatio 实时预览
 *    （Dashboard 用它覆盖 layout.ratio 画所有 pair），松手才
 *    apply + save 写回 layout.ratio；Esc 取消（预览收回，不写回）。
 *    比例是全局的（存在 layout 里），KPI 整行不受影响。
 *
 * 与 D1 共存：改大小的手柄在卡片右边沿，D1 的抓柄在标题栏，两处互不干扰；
 * 任一拖拽进行中另一方拒绝启动（body 上的 dash-dragging-active /
 * dash-resizing-active 互查），指针事件都用 Pointer Events。
 * 减动效（prefers-reduced-motion）下没有拖动动画：虚影与落位都是直接出现，
 * 过渡由 app.css 的媒体查询关掉，这里不做额外处理。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { applyDashboardLayout, saveDashboardLayout } from "./dashboard-layout";
import type { ColumnRatio, DashboardColumn, DashboardLayout, DashboardModuleId } from "./dashboard-layout";
import { isDesktopDragCapable, sameLayout } from "./dashboard-drag";
import { ratioLeftFraction, snapEdgeTarget, snapRatioFromFraction } from "./dashboard-resize";
import type { EdgeAnchors } from "./dashboard-resize";

/** 开始拖拽前要移动的最小距离（点一下手柄不算拖，与 D1 同值）。 */
const RESIZE_THRESHOLD_PX = 4;
/** 两列缝宽：--s4（16px）。量不到真实缝宽时（整行模块周围没有 pair）的回落值。 */
const GUTTER_GAP_FALLBACK_PX = 16;

/** 虚影框：相对 .dash-columns 的坐标（.dash-columns 挂 position: relative）。 */
export interface ResizeGhost {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DashboardResizeState {
  id: DashboardModuleId;
  target: DashboardColumn;
  ghost: ResizeGhost;
}

export interface DashboardResize {
  /** 桌面改大小是否开启（pointer: fine 且宽度 > 1024px）。 */
  enabled: boolean;
  /** 进行中的边沿拖拽（null = 没在拖）。 */
  resize: DashboardResizeState | null;
  /** 缝拖动中的预览比例（null = 没在拖缝）；Dashboard 用它覆盖 layout.ratio 实时预览。 */
  previewRatio: ColumnRatio | null;
  /** 挂到 .dash-columns 上（与 D1 的 columnsRef 是同一个 div，两边合写 ref 回调）。 */
  columnsRef: RefObject<HTMLDivElement | null>;
  /** 传给卡片右边沿手柄的 props：onPointerDown 启动边沿拖拽。 */
  edgeProps: (id: DashboardModuleId) => {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  };
  /** 传给两列中间缝的 props：onPointerDown 启动缝拖拽。 */
  gutterProps: {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  };
}

/** 边沿拖拽的几何快照（client 坐标锚点 + 相对容器的虚影位置）。 */
interface EdgeGeometry {
  anchors: EdgeAnchors;
  top: number;
  height: number;
  containerLeft: number;
  pairLeft: number;
  leftWidth: number;
  rightWidth: number;
  gap: number;
  pairWidth: number;
}

interface EdgeSession {
  kind: "edge";
  id: DashboardModuleId;
  currentCol: DashboardColumn;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  active: boolean;
  target: DashboardColumn;
  geometry: EdgeGeometry | null;
  /** 虚影是否已挂上过（首次激活时即使目标列没变也要 setResize 画出来）。 */
  shown: boolean;
}

interface GutterSession {
  kind: "gutter";
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  active: boolean;
  ratio: ColumnRatio;
  pairLeft: number;
  pairWidth: number;
}

type ResizeSession = EdgeSession | GutterSession;

export function useDashboardResize(layout: DashboardLayout): DashboardResize {
  const [enabled, setEnabled] = useState<boolean>(() => isDesktopDragCapable());
  const [resize, setResize] = useState<DashboardResizeState | null>(null);
  const [previewRatio, setPreviewRatio] = useState<ColumnRatio | null>(null);
  const columnsRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const sessionRef = useRef<ResizeSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // 指针类型 / 宽度变化时重算是否开启桌面改大小。
  useEffect(() => {
    const onChange = () => setEnabled(isDesktopDragCapable());
    window.addEventListener("resize", onChange);
    const mq = window.matchMedia("(pointer: fine)");
    mq.addEventListener("change", onChange);
    return () => {
      window.removeEventListener("resize", onChange);
      mq.removeEventListener("change", onChange);
    };
  }, []);

  // 组件卸载时若正拖着，收尾（清 body class 与监听）。
  useEffect(() => () => cleanupRef.current?.(), []);

  /**
   * 量取边沿拖拽的几何：手柄所在的段（.dash-pair，或整行模块的 .dash-full）、
   * 卡片本身（高与顶）、容器（虚影的相对坐标原点）。
   * 列宽不直接读 DOM：按当前比例从 pair 宽与缝宽算出来，与锚点同一口径，
   * 整行模块周围没有 pair 时也能量（pair 宽取容器宽、缝宽取 16px 回落）。
   */
  const captureEdgeGeometry = useCallback((handle: HTMLElement): EdgeGeometry | null => {
    const root = columnsRef.current;
    if (!root) return null;
    const segEl = handle.closest("[data-dash-segment]") as HTMLElement | null;
    const cardEl = handle.closest("[data-dash-module]") as HTMLElement | null;
    if (!segEl || !cardEl) return null;
    const containerRect = root.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    let pairRect: DOMRect;
    let gap = GUTTER_GAP_FALLBACK_PX;
    if (segEl.dataset.dashKind === "pair") {
      pairRect = segEl.getBoundingClientRect();
      const leftCol = segEl.querySelector('[data-dash-col="left"]') as HTMLElement | null;
      const rightCol = segEl.querySelector('[data-dash-col="right"]') as HTMLElement | null;
      if (leftCol && rightCol) {
        const measured = rightCol.getBoundingClientRect().left - leftCol.getBoundingClientRect().right;
        if (Number.isFinite(measured) && measured > 0) gap = measured;
      }
    } else {
      // 整行模块：没有 pair，pair 宽取容器宽（整行占满容器宽）。
      pairRect = containerRect;
    }
    const ratio = layoutRef.current.ratio;
    const leftFraction = ratioLeftFraction(ratio);
    const leftWidth = (pairRect.width - gap) * leftFraction;
    const rightWidth = (pairRect.width - gap) * (1 - leftFraction);
    return {
      anchors: {
        right: pairRect.left + rightWidth,
        left: pairRect.left + leftWidth,
        full: pairRect.right,
      },
      top: cardRect.top - containerRect.top,
      height: cardRect.height,
      containerLeft: containerRect.left,
      pairLeft: pairRect.left,
      leftWidth,
      rightWidth,
      gap,
      pairWidth: pairRect.width,
    };
  }, []);

  /** 目标列 → 虚影框（相对 .dash-columns，宽与 x 按目标列的真实位置）。 */
  const ghostFor = useCallback((geo: EdgeGeometry, target: DashboardColumn): ResizeGhost => {
    if (target === "full") {
      return { left: geo.pairLeft - geo.containerLeft, top: geo.top, width: geo.pairWidth, height: geo.height };
    }
    if (target === "left") {
      return { left: geo.pairLeft - geo.containerLeft, top: geo.top, width: geo.leftWidth, height: geo.height };
    }
    return {
      left: geo.pairLeft + geo.leftWidth + geo.gap - geo.containerLeft,
      top: geo.top,
      width: geo.rightWidth,
      height: geo.height,
    };
  }, []);

  const edgeProps = useCallback(
    (id: DashboardModuleId) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (!enabledRef.current) return;
        if (e.button !== 0) return;
        if (id === "kpi") return;
        if (sessionRef.current) return;
        if (document.body.classList.contains("dash-dragging-active")) return;
        e.preventDefault();
        e.stopPropagation();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 指针已失效时不阻塞拖拽，window 监听仍能收到移动事件。
        }
        const currentCol =
          layoutRef.current.modules.find((m) => m.id === id)?.col ?? "left";
        // 手柄元素要在 pointerdown 当场取出来：React 合成事件结束后
        // e.currentTarget 会被清空，滚动重取几何时不能再靠它（D1 同样做法）。
        const handleEl = e.currentTarget as HTMLElement;
        const session: EdgeSession = {
          kind: "edge",
          id,
          currentCol,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          active: false,
          target: currentCol,
          geometry: null,
          shown: false,
        };
        sessionRef.current = session;

        const capture = () => {
          session.geometry = captureEdgeGeometry(handleEl);
        };
        const updateTarget = () => {
          if (!session.geometry) return;
          const target = snapEdgeTarget(session.lastX, session.geometry.anchors, session.currentCol);
          const ghost = ghostFor(session.geometry, target);
          if (session.shown && session.target === target) return;
          session.target = target;
          session.shown = true;
          setResize({ id, target, ghost });
        };
        const cleanup = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          window.removeEventListener("scroll", onScroll, true);
          window.removeEventListener("keydown", onKey);
          document.body.classList.remove("dash-resizing-active");
          cleanupRef.current = null;
        };
        const finish = (commit: boolean) => {
          const wasActive = session.active;
          const target = session.target;
          cleanup();
          sessionRef.current = null;
          setResize(null);
          if (!commit || !wasActive || target === session.currentCol) return;
          const next: DashboardLayout = {
            ...layoutRef.current,
            modules: layoutRef.current.modules.map((m) => (m.id === id ? { ...m, col: target } : m)),
          };
          if (sameLayout(layoutRef.current, next)) return;
          applyDashboardLayout(next);
          saveDashboardLayout(next);
        };
        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== session.pointerId) return;
          session.lastX = ev.clientX;
          if (!session.active) {
            if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) < RESIZE_THRESHOLD_PX) return;
            session.active = true;
            capture();
            document.body.classList.add("dash-resizing-active");
            updateTarget();
            return;
          }
          updateTarget();
        };
        const onUp = (ev: PointerEvent) => {
          if (ev.pointerId !== session.pointerId) return;
          finish(true);
        };
        const onScroll = () => {
          if (!session.active) return;
          capture();
          updateTarget();
        };
        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === "Escape") finish(false);
        };
        cleanupRef.current = cleanup;
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("keydown", onKey);
      },
    }),
    [captureEdgeGeometry, ghostFor],
  );

  /**
   * 缝的 props（普通对象，不用 useCallback 包——它不是函数）。
   * Dashboard 直接 {...resize.gutterProps} 铺到 .dash-gutter 上。
   */
  const gutterProps: DashboardResize["gutterProps"] = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (!enabledRef.current) return;
      if (e.button !== 0) return;
      if (sessionRef.current) return;
      if (document.body.classList.contains("dash-dragging-active")) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 指针已失效时不阻塞拖拽，window 监听仍能收到移动事件。
      }
      // 缝元素当场取出来（同边沿手柄，滚动重取时不能再读 e.currentTarget）。
      const gutterEl = e.currentTarget as HTMLElement;
      const pairRect = gutterEl.closest("[data-dash-segment]")?.getBoundingClientRect();
      const session: GutterSession = {
        kind: "gutter",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        active: false,
        ratio: layoutRef.current.ratio,
        pairLeft: pairRect?.left ?? 0,
        pairWidth: pairRect?.width ?? 1,
      };
      sessionRef.current = session;

      const capture = () => {
        const el = gutterEl.closest("[data-dash-segment]") as HTMLElement | null;
        const r = el?.getBoundingClientRect();
        if (!r) return;
        session.pairLeft = r.left;
        session.pairWidth = r.width;
      };
      const updateRatio = () => {
        const fraction = Math.max(
          0,
          Math.min(1, (session.lastX - session.pairLeft) / session.pairWidth),
        );
        const ratio = snapRatioFromFraction(fraction);
        if (ratio === session.ratio) return;
        session.ratio = ratio;
        setPreviewRatio(ratio);
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("keydown", onKey);
        document.body.classList.remove("dash-resizing-active");
        document.body.classList.remove("dash-resizing-gutter");
        cleanupRef.current = null;
      };
      const finish = (commit: boolean) => {
        const wasActive = session.active;
        const ratio = session.ratio;
        cleanup();
        sessionRef.current = null;
        setPreviewRatio(null);
        if (!commit || !wasActive || ratio === layoutRef.current.ratio) return;
        const next: DashboardLayout = { ...layoutRef.current, ratio };
        if (sameLayout(layoutRef.current, next)) return;
        applyDashboardLayout(next);
        saveDashboardLayout(next);
      };
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        session.lastX = ev.clientX;
        if (!session.active) {
          if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) < RESIZE_THRESHOLD_PX) return;
          session.active = true;
          capture();
          document.body.classList.add("dash-resizing-active");
          document.body.classList.add("dash-resizing-gutter");
          updateRatio();
          return;
        }
        updateRatio();
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        finish(true);
      };
      const onScroll = () => {
        if (!session.active) return;
        capture();
        updateRatio();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") finish(false);
      };
      cleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("keydown", onKey);
    },
  };

  return { enabled, resize, previewRatio, columnsRef, edgeProps, gutterProps };
}

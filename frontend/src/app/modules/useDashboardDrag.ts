/**
 * useDashboardDrag：仪表盘拖拽换位置（D1 批）的 React hook。
 * ---------------------------------------------------------------
 * 只认标题栏抓柄的拖拽（卡片内链接、按钮的点击一律不受影响），Pointer Events
 * 原生实现，不引新依赖。只在桌面开启（pointer: fine 且宽度 > 1024px，
 * 由 dashboard-drag.ts 的 isDesktopDragCapable 判断，resize / 指针类型变化时重算）。
 *
 * 流程：抓柄 pointerdown → 移动超过 4px 才算拖（点一下手柄不算拖）→
 * 量取落点几何快照 → 指针移动时按快照命中最近间隙，Dashboard 按落点渲染
 * 琥珀虚线占位框 → 松手按命中位置重排（applyDropToLayout），走现成的
 * applyDashboardLayout + saveDashboardLayout 写回 anywhere-dashboard-layout，
 * 配置页用同一份 layout 状态，自动同步。Esc 取消；拖动中滚动页面时重取快照。
 * 减动效（prefers-reduced-motion）下没有拖动动画：占位框与卡片状态都是直接
 * 出现 / 直接落位，过渡由 app.css 的媒体查询关掉，这里不做额外处理。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { applyDashboardLayout, saveDashboardLayout } from "./dashboard-layout";
import type { DashboardLayout, DashboardModuleId } from "./dashboard-layout";
import {
  applyDropToLayout,
  captureDropGeometry,
  hitTestDropTarget,
  isDesktopDragCapable,
  restSegmentsFromGeometry,
  sameLayout,
} from "./dashboard-drag";
import type { DropGeometry, DropTarget, RestSegment } from "./dashboard-drag";

/** 开始拖拽前要移动的最小距离（点一下手柄不算拖）。 */
const DRAG_THRESHOLD_PX = 4;

export interface DashboardDragState {
  id: DashboardModuleId;
  target: DropTarget | null;
  /** 占位框高度：取被拖卡片的实际高度，让出地方的大小与卡片一致。 */
  height: number;
}

export interface DashboardDrag {
  /** 桌面拖拽是否开启（pointer: fine 且宽度 > 1024px）。 */
  enabled: boolean;
  /** 进行中的拖拽（null = 没在拖）。 */
  drag: DashboardDragState | null;
  /** 挂到 .dash-columns 上，供量取落点几何用。 */
  columnsRef: RefObject<HTMLDivElement | null>;
  /** 传给抓柄的 props：onPointerDown 启动拖拽。 */
  gripProps: (id: DashboardModuleId) => {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  };
}

interface DragSession {
  id: DashboardModuleId;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  height: number;
  target: DropTarget | null;
  geometry: DropGeometry | null;
  restSegments: RestSegment[];
}

export function useDashboardDrag(layout: DashboardLayout): DashboardDrag {
  const [enabled, setEnabled] = useState<boolean>(() => isDesktopDragCapable());
  const [drag, setDrag] = useState<DashboardDragState | null>(null);
  const columnsRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const sessionRef = useRef<DragSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // 指针类型 / 宽度变化时重算是否开启桌面拖拽。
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

  const gripProps = useCallback(
    (id: DashboardModuleId) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (!enabledRef.current) return;
        if (e.button !== 0) return;
        if (id === "kpi") return;
        if (sessionRef.current) return;
        // D2 批互斥：改大小拖拽进行中时不启动换位置拖拽（反之亦然，见 useDashboardResize）。
        if (document.body.classList.contains("dash-resizing-active")) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 指针已失效时不阻塞拖拽，window 监听仍能收到移动事件。
        }
        const wrapper = e.currentTarget.closest("[data-dash-module]") as HTMLElement | null;
        const rawHeight = wrapper?.getBoundingClientRect().height ?? 120;
        const session: DragSession = {
          id,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          active: false,
          height: Math.min(320, Math.max(72, Math.round(rawHeight))),
          target: null,
          geometry: null,
          restSegments: [],
        };
        sessionRef.current = session;

        const capture = () => {
          const root = columnsRef.current;
          if (!root) return;
          session.geometry = captureDropGeometry(root, id);
          session.restSegments = restSegmentsFromGeometry(session.geometry);
        };
        const updateTarget = () => {
          if (!session.geometry) return;
          const target = hitTestDropTarget(
            session.geometry,
            session.lastX + window.scrollX,
            session.lastY + window.scrollY,
          );
          session.target = target;
          setDrag((prev) => {
            if (JSON.stringify(prev?.target ?? null) === JSON.stringify(target)) return prev;
            return { id, target, height: session.height };
          });
        };
        const cleanup = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          window.removeEventListener("scroll", onScroll, true);
          window.removeEventListener("keydown", onKey);
          document.body.classList.remove("dash-dragging-active");
          cleanupRef.current = null;
        };
        const finish = (commit: boolean) => {
          const wasActive = session.active;
          const target = session.target;
          const restSegments = session.restSegments;
          cleanup();
          sessionRef.current = null;
          setDrag(null);
          if (!commit || !wasActive || !target) return;
          const next = applyDropToLayout(layoutRef.current, id, target, restSegments);
          if (sameLayout(layoutRef.current, next)) return;
          applyDashboardLayout(next);
          saveDashboardLayout(next);
        };
        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== session.pointerId) return;
          session.lastX = ev.clientX;
          session.lastY = ev.clientY;
          if (!session.active) {
            if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) < DRAG_THRESHOLD_PX) return;
            session.active = true;
            capture();
            document.body.classList.add("dash-dragging-active");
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
    [],
  );

  return { enabled, drag, columnsRef, gripProps };
}

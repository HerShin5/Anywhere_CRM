/**
 * 悬浮提示（@floating-ui/react 0.27.20 锁版本）：贴边自动翻面/平移不溢出，
 * 悬停+键盘聚焦都出，Esc 关。替代侧栏收起态的 CSS ::after 提示（贴边会溢出）。
 * 只在侧栏收起时以 React.lazy 引入，不进主包。
 */
import { cloneElement, useState } from "react";
import type { ReactElement } from "react";
import {
  FloatingPortal, autoUpdate, flip, offset, shift, useDismiss, useFloating, useFocus, useHover, useInteractions, useRole,
} from "@floating-ui/react";

export function FloatingTooltip({ label, children }: { label: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "right",
    middleware: [offset(10), flip({ fallbackAxisSideDirection: "start" }), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const hover = useHover(context, { delay: { open: 150, close: 0 }, move: false });
  const focus = useFocus(context);
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "tooltip" });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role]);
  return (
    <>
      {cloneElement(children, { ref: refs.setReference, ...getReferenceProps() } as Record<string, unknown>)}
      {open && (
        <FloatingPortal>
          <div ref={refs.setFloating} style={floatingStyles} className="floating-tooltip" {...getFloatingProps()}>
            {label}
          </div>
        </FloatingPortal>
      )}
    </>
  );
}

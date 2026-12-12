/**
 * 全站统一手风琴（2026-12-12 全站手风琴改造）：复用界面开通页已验收的样式口径——
 * 一级整行可点、箭头旋转、aria-expanded/aria-controls、展开 grid 过渡、扁平无立体阴影。
 * 收起时子内容保持挂载（只视觉折叠），表单填了一半收起再展开不丢状态，功能不减。
 * forceOpen：搜索命中时自动展开（调用方传 true），用户仍可手动收起后以手动为准需调用方处理。
 */
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

export function AccordionGroup({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="acc-group-wrap" role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function AccordionSection({
  title,
  summary,
  count,
  defaultOpen = false,
  forceOpen,
  hideCardHead = false,
  children,
}: {
  title: ReactNode;
  /** 收起时的一行状态摘要（状态/数量/关键信息），让收起不等于看不见。 */
  summary?: ReactNode;
  count?: ReactNode;
  defaultOpen?: boolean;
  /** 搜索/筛选命中时传 true 自动展开；undefined 表示不干预。 */
  forceOpen?: boolean;
  /** 内层 Card 标题与本行重复时隐藏卡头（无 extra 按钮时用）。 */
  hideCardHead?: boolean;
  children: ReactNode;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? forceOpen ?? defaultOpen;
  const panelId = useId();
  const headRef = useRef<HTMLButtonElement>(null);
  return (
    <section className="acc-section">
      <h2 className="acc-title">
        <button
          ref={headRef}
          type="button"
          className="acc-head"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setManualOpen(!open)}
        >
          <span className="acc-chev" aria-hidden="true">›</span>
          <span className="acc-name">{title}</span>
          {summary ? <span className="acc-summary">{summary}</span> : <span className="acc-summary" />}
          {count ? <span className="acc-count">{count}</span> : null}
        </button>
      </h2>
      <div
        id={panelId}
        role="region"
        aria-label={typeof title === "string" ? title : undefined}
        className={`acc-body${open ? " is-open" : ""}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            e.preventDefault(); e.stopPropagation();
            setManualOpen(false);
            headRef.current?.focus();
          }
        }}
        aria-hidden={!open}
        // @ts-expect-error inert 是标准属性，React 类型未收录时兜底
        inert={!open ? "" : undefined}
      >
        <div className="acc-body-inner">
          <div className={`acc-body-pad${hideCardHead ? " acc-hide-card-head" : ""}`}>{children}</div>
        </div>
      </div>
    </section>
  );
}

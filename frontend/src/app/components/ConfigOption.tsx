/**
 * 模块化配置 · 可复用架子（C 批）。
 * 以后加“表格样式、按钮样式、侧边栏深浅”这些新类目时直接复用这两个组件，
 * 不重写：一个分类区块 + 一个带活预览的选项卡片。
 * 样式全在 pages/ModuleConfig.css（mc- 前缀），不碰 app.css。
 */
import type { ReactNode } from "react";
import { isImeComposing, isPlainEnter } from "./ui";

/** 一个分类区块：标题 + 说明 + 内容区（一般是一组 ConfigOptionCard）。 */
export function ConfigSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mc-section">
      <div className="mc-section-head">
        <h2>{title}</h2>
        {hint ? <p>{hint}</p> : null}
      </div>
      <div className="mc-options">{children}</div>
    </section>
  );
}

/**
 * 一个选项卡片：标题 + 说明 + 活预览区（children）。
 * selected 时显示“使用中”徽章 + 选中态描边；整卡可点击（鼠标 / 回车 / 空格）。
 */
export function ConfigOptionCard({
  title,
  hint,
  selected,
  onSelect,
  children,
}: {
  title: string;
  hint?: string;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={`mc-option${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (isPlainEnter(e) || (e.key === " " && !isImeComposing(e))) {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <div className="mc-option-head">
        <div className="mc-option-titles">
          <div className="mc-option-title">{title}</div>
          {hint ? <div className="mc-option-hint">{hint}</div> : null}
        </div>
        {selected ? <span className="mc-badge">使用中</span> : null}
      </div>
      <div className="mc-option-preview">{children}</div>
    </div>
  );
}

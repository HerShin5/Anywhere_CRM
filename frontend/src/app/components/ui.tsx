/**
 * 基础组件库（仿 Twenty 的 twenty-ui 定位：全应用共用的小组件）。
 * 样式只用 app.css 里的 CSS 变量，与旧主题 token 一致。
 */
import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref, SelectHTMLAttributes } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as SelectPrimitive from "@radix-ui/react-select";

/** 中文输入法组词中按回车是选词，不是发送/搜索/跳转。
 * React 事件看 nativeEvent.isComposing；keyCode 229 是老浏览器/部分输入法的组词标记，一并挡住。 */
export interface ImeKeyboardEventLike {
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}
export function isImeComposing(event: ImeKeyboardEventLike | null | undefined): boolean {
  return Boolean(
    event?.isComposing ||
    event?.nativeEvent?.isComposing ||
    event?.keyCode === 229 ||
    event?.nativeEvent?.keyCode === 229,
  );
}
/** 只有非组词状态的回车才算用户真的要提交/发送/打开。 */
export function isPlainEnter(event: ImeKeyboardEventLike | null | undefined): boolean {
  return event?.key === "Enter" && !isImeComposing(event);
}

/** 长表单 dirty 判断：打开弹窗时存一份快照，当前值与快照不同就是改过没保存。
 * 只用于普通表单对象（字符串/数字/布尔/数组），不存函数和循环引用。 */
function canonicalFormValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    // 标签/权限这类集合只看选了什么，不看勾选顺序：取消再勾回不应误报未保存。
    return value
      .map(canonicalFormValue)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalFormValue(v)]),
    );
  }
  return value;
}
export function formSnapshot(value: unknown): string {
  return JSON.stringify(canonicalFormValue(value)) ?? "";
}
export function isFormDirty(current: unknown, initialSnapshot: string | null | undefined): boolean {
  return initialSnapshot !== null && initialSnapshot !== undefined && formSnapshot(current) !== initialSnapshot;
}
/** 编辑表单「没改动禁用保存」：key 为正在编辑记录的 id（新建传 null）。
 * 打开编辑那一帧记下表单快照，之后与快照不同才算改过；新建恒为 true 不挡保存。
 * key 变化时在渲染期重置快照（React 官方「prop 变化调整 state」模式），
 * 前提是打开编辑时表单与 editing 同批 setState——全站 openEdit 都是这个写法。 */
export function useEditDirty(key: string | null | undefined, current: unknown): boolean {
  const [snap, setSnap] = useState<{ key: string | null; snapshot: string }>({ key: null, snapshot: "" });
  const normalizedKey = key ?? null;
  if (snap.key !== normalizedKey) {
    setSnap({ key: normalizedKey, snapshot: normalizedKey ? formSnapshot(current) : "" });
  }
  if (!normalizedKey) return true;
  return formSnapshot(current) !== snap.snapshot;
}
export function shouldConfirmModalClose(dirty: boolean | undefined, confirmClose = true): boolean {
  return Boolean(dirty && confirmClose);
}

/** 视频1 原则：系统开了减动效时，所有数字动画/打字机直接出最终结果。 */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 菜单键盘导航（2026-12-17 借 Radix DropdownMenu / shadcn 的行为口径，不引新包）：
 * 菜单/listbox 打开后 ↑↓ 循环移动、Home/End 跳首尾；焦点不在菜单项上时
 * ↓ 进第一项、↑ 进最后一项。只认这四个键，其余返回 null 交回默认行为
 * （Tab 仍能离开菜单、Enter/空格仍由按钮原生触发、Esc 由各菜单自己关并还焦点）。
 */
export function nextMenuIndex(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return current < 0 ? 0 : (current + 1) % count;
  if (key === "ArrowUp") return current < 0 ? count - 1 : (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** 把 nextMenuIndex 接到菜单容器 onKeyDown 上：只在 menuitem/menuitemradio/option 间移动。 */
export function handleMenuKeyDown(e: ReactKeyboardEvent<HTMLElement>): void {
  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemradio'], [role='option']"),
  ).filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
  const next = nextMenuIndex(items.indexOf(document.activeElement as HTMLElement), items.length, e.key);
  if (next === null) return;
  e.preventDefault();
  items[next].focus();
}

/**
 * 浮层定位（2026-12-17 借 Floating UI 的 flip+shift 口径，不引新包）：
 * 默认贴锚点下方；下方放不下且上方放得下就翻到上方；上下都放不下（矮窗口）
 * 时把 top 夹回视口内，不让面板顶/底溢出屏幕点不到；left 同样夹边。
 * 纯函数：日期面板、商机阶段菜单共用，改定位规则只改这一处。
 */
export function floatingPanelPosition(
  anchor: { left: number; top: number; bottom: number },
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
  gap = 6,
): { top: number; left: number; placement: "bottom" | "top" } {
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - panel.height;
  const placement = below + panel.height > viewport.height - margin && above >= margin ? "top" : "bottom";
  const rawTop = placement === "top" ? above : below;
  const top = Math.max(margin, Math.min(rawTop, Math.max(margin, viewport.height - panel.height - margin)));
  const left = Math.max(margin, Math.min(anchor.left, Math.max(margin, viewport.width - panel.width - margin)));
  return { top, left, placement };
}

/**
 * Toast 自动消失时长（2026-12-17 借 Sonner 口径）：成功/信息 4 秒；
 * 带动作按钮（撤销/下一步）留 8 秒给人看清再点；错误留 12 秒自动消失
 * （原不自动消失会跨页长期停留遮挡表单）。悬停/聚焦暂停由 Toast.tsx 接。
 */
export function toastAutoDismissMs(kind: "success" | "error" | "info", hasAction: boolean): number {
  if (kind === "error") return hasAction ? 16000 : 12000;
  return hasAction ? 8000 : 4000;
}

/** 搜索防抖：输入停 300ms 才触发服务端查询，避免每敲一个字发一次请求。 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/** A 数字滚动（大哥 2027-01-02 选定，借 Motion Primitives 思路 CSS/RAF 重做）：
 * 首挂从 0 滚到真值、之后从旧值滚到新值，900ms easeOutCubic；
 * aria-label 始终真值，减动效直接真值。 */
function useCountUp(target: number | undefined): number | null {
  const [v, setV] = useState(0);
  const prevRef = useRef(0);
  useEffect(() => {
    if (target === undefined) return;
    const from = prevRef.current;
    prevRef.current = target;
    if (prefersReducedMotion() || from === target) { setV(target); return; }
    let raf = 0; const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 900);
      const e = 1 - Math.pow(1 - p, 3);
      setV(from + (target - from) * e);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return target === undefined ? null : v;
}

/** 烁说AI细节1：刷新旋转→对勾→恢复；失败保留原数据、按钮变重试。
 * onRefresh 返回 false 或抛错视为失败（原数据由 useQuery 保留不清）。 */
export function RefreshButton({ onRefresh, label = "刷新", small, disabled }: { onRefresh: () => Promise<unknown>; label?: string; small?: boolean; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "spinning" | "done" | "failed">("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function click() {
    if (state === "spinning" || disabled) return;
    setState("spinning");
    try {
      const r = await onRefresh();
      if (r === false) throw new Error("refresh failed");
      setState("done");
    } catch {
      setState("failed");
    }
    timer.current = window.setTimeout(() => setState("idle"), 1400);
  }
  return (
    <Button variant="subtle" disabled={disabled} onClick={click} aria-live="polite" className={`refresh-btn${small ? " refresh-btn-small" : ""} is-${state}`}>
      <span className="refresh-icon" key={`icon-${state}`} aria-hidden="true">{state === "done"
        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
        : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7M21 3v6h-6" /></svg>}</span>
      <span className="refresh-label" key={state}>{state === "done" ? "已刷新" : state === "failed" ? "失败，点重试" : label}</span>
    </Button>
  );
}

/** 忙碌按钮只留一处三点（2026-12-25 大哥截图「••• 保存中…」前后重复）：
 * 调用方文案自带省略号，Button 再自动加跳动三点就重复。统一由 Button
 * 把文案尾巴的省略号剥掉，文案后只渲染一处会跳的三点，让人一眼看出进行中。 */
function buttonText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(buttonText).join("");
  if (isValidElement(node)) return buttonText((node.props as { children?: ReactNode }).children);
  return "";
}
function stripBusyEllipsis(node: ReactNode): ReactNode {
  if (typeof node === "string") return node.replace(/(?:…|\.\.\.)\s*$/, "");
  if (Array.isArray(node)) return Children.map(node, stripBusyEllipsis);
  if (isValidElement(node)) {
    const children = (node.props as { children?: ReactNode }).children;
    if (children === undefined) return node;
    return cloneElement(node, undefined, stripBusyEllipsis(children));
  }
  return node;
}

export function Button({
  variant,
  magnetic,
  onMouseMove,
  onMouseLeave,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger" | "subtle";
  /** 第 3 批 Magnetic Button：朝鼠标方向微移（压在 4px 以内），减动效时不吸；只在客户页主按钮上用。 */
  magnetic?: boolean;
}) {
  // 取消/保存区分：没显式指定样式时，「取消」自动降为次要按钮，
  // 不再和橙色「保存」长得一模一样；显式 variant 的调用方不受影响。
  const label = buttonText(props.children).trim();
  const busy = /(?:中|正在[^…]*)(?:…|\.\.\.)$/.test(label) || /^(?:保存中|提交中|处理中|上传中|发送中|生成中|加载中|删除中|确认中|识别中|分析中|导入中|读取中|同步中)$/.test(label);
  const danger = /^(删除|彻底删除|永久删除|清空|停用并删除)/.test(label);
  const resolvedVariant = variant ?? (label === "取消" ? "subtle" : danger ? "danger" : "primary");
  // Uiverse B2 箭头滑入（大哥 2026-12-30 选定）：只给新建/进入/下一步前进动作，保存不加。
  const arrow = !busy && resolvedVariant === "primary" && /^(新建|进入|下一步)/.test(label);
  // 保存中定宽不变形（2026-12-24 大哥截图新增成员保存按钮变宽）：文案变长+三点
  // 会把按钮撑宽，记住空闲时宽度、忙碌时锁死同一宽度；忙碌内边距收紧见 app.css。
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const idleWidthRef = useRef(0);
  useLayoutEffect(() => {
    if (!busy && btnRef.current) idleWidthRef.current = btnRef.current.offsetWidth;
  });
  const [ripples, setRipples] = useState<Array<{ id: number; x: number; y: number; d: number }>>([]);
  return (
    <button
      {...props}
      ref={btnRef}
      style={busy && idleWidthRef.current ? { ...props.style, width: idleWidthRef.current, flex: "none" } : props.style}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      title={props.title || (props.disabled && !busy ? "当前不可用：请先补齐必填项或等待当前操作完成" : undefined)}
      onClick={(e) => {
        // C 水波纹（大哥选定）：只主按钮、减动效不播，不改点击目标位置
        if ((resolvedVariant === "primary" || (props.className || "").includes("refresh-btn")) && !busy && !prefersReducedMotion()) {
          const r = e.currentTarget.getBoundingClientRect();
          const d = Math.max(r.width, r.height);
          const id = Date.now() + Math.random();
          setRipples((v) => [...v, { id, x: e.clientX - r.left - d / 2, y: e.clientY - r.top - d / 2, d }]);
          window.setTimeout(() => setRipples((v) => v.filter((x) => x.id !== id)), 600);
        }
        onClick?.(e);
      }}
      onMouseMove={onMouseMove} /* 磁吸已砍：点击目标不许动（2026-12-13 巡检） */
      onMouseLeave={onMouseLeave}
      className={`btn btn-${resolvedVariant}${busy ? " is-busy" : ""}${arrow ? " btn-arrow" : ""} ${props.className || ""}`}
    >
      {arrow ? <span className="btn-arrow-label">{props.children}</span> : busy ? stripBusyEllipsis(props.children) : props.children}
      {arrow ? <span className="btn-arrow-icon" aria-hidden="true">→</span> : null}
      {busy ? <span className="btn-spinner" aria-hidden="true"><i /><i /><i /></span> : null}
      {ripples.map((r) => <span key={r.id} className="btn-ripple" aria-hidden="true" style={{ left: r.x, top: r.y, width: r.d, height: r.d }} />)}
    </button>
  );
}

/** 第 3 批 Magnetic Button：按钮朝鼠标方向微移，位移压在 4px 以内（系数 0.15，边缘处才顶满 4px）；减动效时不吸。 */
function handleMagneticMouseMove(e: React.MouseEvent<HTMLButtonElement>) {
  if (prefersReducedMotion()) return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  const dx = Math.max(-4, Math.min(4, (e.clientX - (r.left + r.width / 2)) * 0.15));
  const dy = Math.max(-4, Math.min(4, (e.clientY - (r.top + r.height / 2)) * 0.15));
  el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
}
function clearMagnetic(e: React.MouseEvent<HTMLButtonElement>) {
  e.currentTarget.style.transform = "";
}

/** 视频动效 Spotlight：鼠标跟随的柔和聚光高亮，hover 才有（--mx/--my 由 mousemove 写；CSS 的 .spotlight::before 负责画）。
 * 第 2 批只在 StatCard（KPI 瓦片）上用；第 3 批抽成通用做法，Card 传 spotlight 也能用。减动效时不动。 */
function handleSpotlightMouseMove(e: React.MouseEvent<HTMLElement>) {
  if (prefersReducedMotion()) return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(1)}px`);
  el.style.setProperty("--my", `${(e.clientY - r.top).toFixed(1)}px`);
}

/** 视频动效 Spotlight + 3D Tilt：KPI 瓦片鼠标跟随聚光 + 轻微倾斜（最大 3.5°）；减动效时不动。 */
function handleKpiMouseMove(e: React.MouseEvent<HTMLDivElement>) {
  handleSpotlightMouseMove(e);
  if (prefersReducedMotion()) return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  const px = r.width > 0 ? (e.clientX - r.left) / r.width - 0.5 : 0;
  const py = r.height > 0 ? (e.clientY - r.top) / r.height - 0.5 : 0;
  el.style.setProperty("--ry", `${(px * 7).toFixed(2)}deg`);
  el.style.setProperty("--rx", `${(-py * 7).toFixed(2)}deg`);
}
function clearKpiTilt(e: React.MouseEvent<HTMLDivElement>) {
  const el = e.currentTarget;
  el.style.setProperty("--rx", "0deg");
  el.style.setProperty("--ry", "0deg");
}

/** C 标签滑块：白 pill 在灰槽里滑动（260ms），选中字变深。 */
export function SlidingTabs<T extends string>({ items, value, onChange, ariaLabel }: { items: Array<{ key: T; label: string }>; value: T; onChange: (k: T) => void; ariaLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLButtonElement>(`[data-key="${value}"]`);
    if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
  }, [value, items]);
  return (
    <div className="seg seg-slider" role="tablist" aria-label={ariaLabel} ref={ref}>
      {pill && <span className="seg-pill" aria-hidden="true" style={{ left: pill.left, width: pill.width }} />}
      {items.map((t) => (
        <button key={t.key} data-key={t.key} type="button" role="tab" aria-selected={value === t.key} className={value === t.key ? "on" : undefined} onClick={() => onChange(t.key)}>{t.label}</button>
      ))}
    </div>
  );
}

export function Card({ title, sub, extra, dragHandle, children, className, spotlight }: { title?: ReactNode; sub?: ReactNode; extra?: ReactNode; /** D1 批：仪表盘拖拽抓柄（⋮⋮），传了才渲染在标题栏最右端；不传时 extra 原样渲染，其他页面不受影响 */ dragHandle?: ReactNode; children: ReactNode; className?: string; /** 第 3 批：传了就在卡片上加通用 Spotlight（hover 才有的柔和聚光，复用第 2 批的机制） */ spotlight?: boolean }) {
  return (
    <section
      className={`card${spotlight ? " spotlight" : ""}${className ? ` ${className}` : ""}`}
      onMouseMove={spotlight ? handleSpotlightMouseMove : undefined}
    >
      {(title || extra || dragHandle) && (
        <header className="card-head">
          <div className="card-head-titles">
            <h3>{title}</h3>
            {sub && <div className="card-sub">{sub}</div>}
          </div>
          {dragHandle ? (
            <div className="card-head-actions">
              {extra}
              {dragHandle}
            </div>
          ) : (
            extra
          )}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function StatCard({
  label,
  value,
  sub,
  icon,
  countTo,
  format,
  delta,
  progress,
  target,
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: ReactNode;
  /** 传了就用 Count Up 从 0 递增到这个数（视频1），format 控制显示格式 */
  countTo?: number;
  format?: (n: number) => string;
  /** 方向 2 KPI 瓦片：delta 行（12px）。传了 delta/progress/target 任一，即按 KPI 瓦片样式渲染 */
  delta?: ReactNode;
  /** 方向 2 KPI 瓦片：底部进度条 0–100（不传不渲染） */
  progress?: number;
  /** 方向 2 KPI 瓦片：进度条下的目标行（11px） */
  target?: string;
}) {
  const animated = useCountUp(countTo);
  const display = animated !== null ? (format ?? ((n: number) => String(Math.round(n))))(animated) : value;
  // 数字先准：不再随机 scramble，避免截图/瞥见误读真实值。
  const isKpi = delta !== undefined || progress !== undefined || target !== undefined;
  const pct = progress === undefined ? undefined : Math.max(0, Math.min(100, Math.round(progress)));
  return (
    <div
      className={`stat-card${isKpi ? " stat-card-kpi spotlight" : ""}`}
      onMouseMove={isKpi ? handleKpiMouseMove : undefined}
      onMouseLeave={isKpi ? clearKpiTilt : undefined}
    >
      <div className="kpi-top">
        <div className="stat-label">{label}</div>
        {icon && <span className="kpi-ico" aria-hidden="true">{icon}</span>}
      </div>
      <div className="stat-value" aria-label={countTo !== undefined ? (format ?? ((n: number) => String(Math.round(n))))(countTo) : undefined}>{display}</div>
      {isKpi ? (
        <>
          {delta !== undefined && <div className="kpi-delta">{delta}</div>}
          {pct !== undefined && (
            <>
              <div className="kpi-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="kpi-fill" style={{ width: `${pct}%` }} />
              </div>
              {target && <div className="kpi-target">{target}</div>}
            </>
          )}
        </>
      ) : (
        sub && <div className="stat-sub">{sub}</div>
      )}
    </div>
  );
}

export function Badge({ tone = "muted", dot, children }: { tone?: "muted" | "green" | "amber" | "rose" | "brand" | "info"; /** 第 3 批：传了在文字前加一个圆点（方向 3 的 .badge + .dot，颜色跟文字走 currentColor） */ dot?: boolean; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot && <span className="dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input {...props} className={`input ${props.className || ""}`} />;
}

/** 统一下拉（2026-12-18 C 折中版）：内部换 Radix Select，全站 149 处用法不变。
 * 仍收原生 <option> 子节点与 onChange(e.target.value)，调用方零改动；
 * 键盘上下/Home/End/Esc、贴边翻转由 Radix 接管；Tab 关闭移焦见 focusAdjacentToSelect，扁平无阴影感。
 * Radix 不许选项值为空串，空值选项用哨兵映射，进出组件时互转，对外仍是 ""。 */
const SELECT_EMPTY = "__anywhere_empty__";
/** 下拉遮罩残留兜底：Radix 模态层（Dialog/Select）卸载时偶发把
 * body 的 pointer-events:none / 滚动锁留在页面上，表现为一层看不见的
 * 遮罩挡住点击。浮层全关后清掉这些残留；还有弹窗/下拉开着时不动。 */
export function clearRadixOverlayResidue() {
  // 两个下拉/弹窗同时开时，先关的那个清理会被仍开着的层否决；
  // 只试一次就会把 body 锁残留到最后。分段重试到浮层全关为止，
  // 还有层开着时绝不清（那是模态正常锁），全关后才清残留。
  for (const delay of [0, 80, 250, 600, 1200]) {
    window.setTimeout(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"], .select-content, .topbar-dropdown, .dp-panel, .gs-backdrop, .modal-backdrop')) return;
      if (document.body.style.pointerEvents === "none") document.body.style.pointerEvents = "";
      document.body.removeAttribute("data-scroll-locked");
      if (document.body.style.overflow === "hidden") document.body.style.overflow = "";
    }, delay);
  }
}
/** 下拉单开注册表：普通下拉 Portal 挂 body、长搜索下拉挂弹窗内，
 * 两层不在同一 DismissableLayer，弹窗内先开普通再开长下拉会两个同时打开
 * （本地 harness 实测 selects=2、scroll-locked=3），Esc 还关不干净。
 * 开一个先关掉其他所有下拉，只留一个。 */
const openSelectClosers = new Set<() => void>();
/** Radix Select 默认模态：Content 对 Tab 直接 preventDefault（源码如此设计），
 * 焦点困在下拉里，与原生 select 的 Tab 关闭并移到下一控件不一致。
 * 全站统一口径：Tab/Shift+Tab 关闭下拉、不改值（不触发 onValueChange），
 * 焦点移到触发按钮相邻的下一个/上一个可聚焦控件；弹窗内只在弹窗里找并循环。 */
function focusAdjacentToSelect(trigger: HTMLElement | null, backwards: boolean) {
  if (!trigger) return;
  const dialog = trigger.closest<HTMLElement>('[role="dialog"]');
  const scope: ParentNode = dialog ?? document.body;
  const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const items = Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter((el) => {
    if (el.closest('[role="listbox"], [role="option"], [data-radix-select-viewport]')) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  const index = items.indexOf(trigger);
  let target = index >= 0 ? items[index + (backwards ? -1 : 1)] : undefined;
  if (!target && dialog && items.length) target = backwards ? items[items.length - 1] : items[0];
  const destination = target ?? trigger;
  // Radix 关闭卸载时还会把焦点还给触发按钮（实测晚于两帧），分几次落位；
  // 只在焦点仍停在触发按钮/页面时才抢，用户已自己移走就不打扰。
  const land = () => {
    if (document.activeElement === trigger || document.activeElement === document.body) destination.focus();
  };
  requestAnimationFrame(() => requestAnimationFrame(land));
  window.setTimeout(land, 80);
  window.setTimeout(land, 200);
}

type SelectOption = { value: string; label: ReactNode; disabled?: boolean; group?: string };
function collectSelectOptions(children: ReactNode, group?: string, out: SelectOption[] = []): SelectOption[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as { value?: unknown; label?: string; disabled?: boolean; children?: ReactNode };
    if (child.type === "optgroup") collectSelectOptions(props.children, props.label, out);
    else if (child.type === "option") out.push({ value: String(props.value ?? ""), label: props.children, disabled: props.disabled, group });
    else if (props.children) collectSelectOptions(props.children, group, out);
  });
  return out;
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { children, value, defaultValue, onChange, className, style, id, name, disabled, required, title } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [innerValue, setInnerValue] = useState<string>(value !== undefined ? String(value ?? "") : String(defaultValue ?? ""));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const options = useMemo(() => collectSelectOptions(children), [children]);
  const toRadix = (v: unknown) => (v === "" || v === undefined || v === null ? SELECT_EMPTY : String(v));
  const hasEmptyOption = options.some((o) => o.value === "");
  const current = value !== undefined ? toRadix(value) : undefined;
  const matched = options.some((o) => toRadix(o.value) === current);
  const emptyLabel = options.find((o) => o.value === "")?.label;
  const placeholder = matched ? emptyLabel : value ? String(value) : emptyLabel ?? "请选择";
  const searchable = options.length > 12;
  const closeSelf = useCallback(() => { setOpen(false); setQuery(""); clearRadixOverlayResidue(); }, []);
  useEffect(() => {
    if (!open) return;
    openSelectClosers.add(closeSelf);
    return () => { openSelectClosers.delete(closeSelf); };
  }, [open, closeSelf]);
  useEffect(() => () => clearRadixOverlayResidue(), []);
  useEffect(() => {
    if (!open || !searchable) return;
    const focusSearch = () => document.querySelector<HTMLInputElement>(".select-search")?.focus();
    const t1 = window.setTimeout(focusSearch, 0);
    const t2 = window.setTimeout(focusSearch, 60);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [open, searchable]);
  const visibleOptions = searchable && query.trim()
    ? options.filter((o) => String(o.label ?? "").toLowerCase().includes(query.trim().toLowerCase()) || o.value.toLowerCase().includes(query.trim().toLowerCase()))
    : options;
  const groups: Array<{ group?: string; items: SelectOption[] }> = [];
  for (const o of visibleOptions) {
    const last = groups[groups.length - 1];
    if (last && last.group === o.group) last.items.push(o);
    else groups.push({ group: o.group, items: [o] });
  }
  return (
    <SelectPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        // 弹窗内下拉：Portal 默认挂 body，在 Radix Dialog 模态层之外，
        // Dialog 的焦点陷阱/指针禁用会把搜索框焦点拉回触发按钮、键入只走首字母定位。
        // 挂进弹窗容器内才与弹窗同层，搜索框可聚焦输入（弹窗外仍挂 body）。
        // 只有带搜索框的长下拉才挂进弹窗（焦点陷阱会抢搜索框焦点）；
        // 普通下拉挂 body，弹窗关闭卸载时不把下拉浮层/遮罩残留在弹窗里。
        if (next) {
          for (const closeOther of Array.from(openSelectClosers)) if (closeOther !== closeSelf) closeOther();
          setPortalContainer(searchable ? triggerRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null : null);
        }
        setOpen(next); if (!next) { setQuery(""); clearRadixOverlayResidue(); }
      }}
      value={current}
      defaultValue={value === undefined && defaultValue !== undefined ? toRadix(defaultValue) : undefined}
      disabled={disabled}
      required={required}
      onValueChange={(next) => {
        const real = next === SELECT_EMPTY ? "" : next;
        setInnerValue(real);
        onChange?.({ target: { value: real }, currentTarget: { value: real } } as never);
      }}
    >
      <SelectPrimitive.Trigger
        ref={triggerRef}
        id={id}
        title={title}
        aria-label={props["aria-label"]}
        aria-invalid={props["aria-invalid"]}
        className={`input select-trigger ${className || ""}`}
        style={style}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon className="select-icon" aria-hidden="true">▾</SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      {name ? <input type="hidden" name={name} value={value !== undefined ? String(value ?? "") : innerValue} /> : null}
      <SelectPrimitive.Portal container={portalContainer ?? undefined}>
        <SelectPrimitive.Content className="select-content" position="popper" sideOffset={4} collisionPadding={8}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              closeSelf();
              focusAdjacentToSelect(triggerRef.current, e.shiftKey);
              return;
            }
            if (e.key !== "Home" && e.key !== "End") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])'));
            (e.key === "Home" ? items[0] : items[items.length - 1])?.focus();
          }}>
          {searchable && (
            <div className="select-search-wrap">
              {/* 不要 onKeyDownCapture stopPropagation：会连自己的 onKeyDown(回车/Esc/Tab)一起杀掉；
                  onKeyDown 里 stopPropagation 已足够挡 Radix 首字母定位 */}
              <input className="select-search" placeholder="搜索选项…" value={query} autoFocus onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") { e.preventDefault(); closeSelf(); triggerRef.current?.focus(); }
                  if (e.key === "Tab") { e.preventDefault(); closeSelf(); focusAdjacentToSelect(triggerRef.current, e.shiftKey); }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const first = visibleOptions.find((o) => !o.disabled);
                    if (first) { const real = first.value; setInnerValue(real); onChange?.({ target: { value: real }, currentTarget: { value: real } } as never); closeSelf(); }
                  }
                  if (e.key === "ArrowDown") { e.preventDefault(); e.currentTarget.closest('[role="listbox"]')?.querySelector<HTMLElement>('[role="option"]:not([data-disabled])')?.focus(); }
                }} />
            </div>
          )}
          <SelectPrimitive.Viewport className="select-viewport">
            {searchable && visibleOptions.length === 0 && <div className="select-empty">没有匹配的选项</div>}
            {!hasEmptyOption && value === "" ? (
              <SelectPrimitive.Item value={SELECT_EMPTY} className="select-item">
                <SelectPrimitive.ItemText>请选择</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ) : null}
            {groups.map((g, gi) => (
              <SelectPrimitive.Group key={gi}>
                {g.group ? <SelectPrimitive.Label className="select-group-label">{g.group}</SelectPrimitive.Label> : null}
                {g.items.map((o) => (
                  <SelectPrimitive.Item key={toRadix(o.value)} value={toRadix(o.value)} disabled={o.disabled} className="select-item">
                    <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                    <SelectPrimitive.ItemIndicator className="select-check">✓</SelectPrimitive.ItemIndicator>
                  </SelectPrimitive.Item>
                ))}
              </SelectPrimitive.Group>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

/** 币种真下拉（2026-12-22 大哥截图指 datalist 只露 USD）：旧实现框里预填 USD，
 * 浏览器 datalist 按现有文字过滤候选，点开只剩 USD，看着像只有一种币种。
 * 现换全站统一 Radix Select：常用四种带中文名点开全显直接选；
 * 手输任意三位代码的能力不砍——选「其他币种」后下方出输入框；
 * 已有非常用币种（如 GBP）打开编辑自动进其他模式、值不丢。
 * 对外接口不变：仍收 value + onChange(e.target.value)，五处调用方零改动。 */
export const CURRENCY_OPTIONS = [
  { code: "USD", label: "USD 美元" },
  { code: "CNY", label: "CNY 人民币" },
  { code: "EUR", label: "EUR 欧元" },
  { code: "AED", label: "AED 迪拜迪拉姆" },
] as const;
export const CURRENCY_SUGGESTIONS = CURRENCY_OPTIONS.map((o) => o.code);
const CURRENCY_OTHER = "__anywhere_currency_other__";
export function isCommonCurrency(value: string | null | undefined): boolean {
  return CURRENCY_OPTIONS.some((o) => o.code === String(value ?? "").trim().toUpperCase());
}
export function CurrencyInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const value = String(props.value ?? "").trim().toUpperCase();
  const common = isCommonCurrency(value);
  const [custom, setCustom] = useState(() => Boolean(value) && !common);
  const [draft, setDraft] = useState(() => (common ? "" : value));
  const customInputRef = useRef<HTMLInputElement>(null);
  const prevValueRef = useRef(value);
  // 外部把值改成常用币种（换一条记录编辑/表单重置）时退出其他模式；
  // 刚选「其他」时 value 没变，不会被这条误关。非常用值进来则同步进输入框不丢。
  useEffect(() => {
    if (value === prevValueRef.current) return;
    prevValueRef.current = value;
    if (common) { setCustom(false); setDraft(""); }
    else if (value) { setCustom(true); setDraft(value); }
  }, [value, common]);
  const emit = (next: string) => {
    prevValueRef.current = next;
    props.onChange?.({ target: { value: next }, currentTarget: { value: next } } as never);
  };
  return (
    <div className="currency-input" style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", minWidth: 0, maxWidth: "100%" }}>
      <Select
        id={props.id}
        aria-label={props["aria-label"] ?? "币种"}
        disabled={props.disabled}
        className={props.className}
        style={{ width: "100%", minWidth: 0, maxWidth: "100%", whiteSpace: "nowrap", overflow: "hidden", ...props.style }}
        value={custom ? CURRENCY_OTHER : value}
        onChange={(e) => {
          const next = e.target.value;
          if (next === CURRENCY_OTHER) {
            setCustom(true);
            setDraft(common ? "" : value);
            window.setTimeout(() => customInputRef.current?.focus(), 60);
          } else {
            setCustom(false);
            setDraft("");
            emit(next);
          }
        }}
      >
        {value === "" && !custom ? <option value="">请选择币种</option> : null}
        {CURRENCY_OPTIONS.map((o) => (
          <option key={o.code} value={o.code}>{o.label}</option>
        ))}
        <option value={CURRENCY_OTHER}>其他币种</option>
      </Select>
      {custom ? (
        <Input
          ref={customInputRef}
          aria-label="其他币种代码"
          placeholder="如 GBP"
          maxLength={3}
          autoCapitalize="characters"
          disabled={props.disabled}
          style={{ width: "100%", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", textTransform: "uppercase" }}
          value={draft}
          onChange={(e) => {
            const next = e.target.value.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 3);
            setDraft(next);
            emit(next);
          }}
          onBlur={(e) => {
            // 选了其他又没填就离开：回到原常用币种显示，不留一个空框误导。
            if (!draft && common) setCustom(false);
            props.onBlur?.(e);
          }}
        />
      ) : null}
    </div>
  );
}

/** Uiverse 借鉴 L2 波浪条（大哥 2026-12-30 选定）：单色慢波浪，只用于全局/区块加载；列表仍用骨架屏，保存中三点不动。 */
export function WaveLoader({ label = "加载中" }: { label?: string } = {}) {
  return (
    <span className="wave-loader" role="status" aria-label={label}>
      <span className="wave-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
      <span>{label}</span>
    </span>
  );
}

export function Spinner({ fill = false }: { fill?: boolean } = {}) {
  // 转超过 3.5 秒给一句人话：是网络慢而不是页面死了（读请求 8 秒超时会自动重试/报错）。
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), 3500);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div role="status" aria-label="加载中" style={{ display: "grid", justifyItems: "center", gap: 8, padding: "8px 16px" }}>
      <WaveLoader />
      <div className={`skeleton-wrap skeleton-list${fill ? " skeleton-list-fill" : ""}`} aria-hidden="true" style={{ width: "100%" }}>
        {Array.from({ length: fill ? 12 : 8 }, (_, i) => (
          <div key={i} className="skeleton-list-row">
            <div className="skeleton" style={{ width: "82%", height: 18 }} />
            <div className="skeleton" style={{ width: "68%", height: 18 }} />
            <div className="skeleton" style={{ width: "68%", height: 18 }} />
            <div className="skeleton" style={{ width: "68%", height: 18 }} />
          </div>
        ))}
      </div>
      {slow && (
        <span style={{ color: "var(--muted)", fontSize: 13 }}>
          加载有点久，可能是网络慢；再等几秒会自动重试，还不行就点页面上的刷新。
        </span>
      )}
    </div>
  );
}

/** 视频2 细节1：骨架屏占位块——宽/高按真实布局给，扫光在 CSS 里（2600ms 循环）。 */
export function Skeleton({ width, height, style }: { width?: number | string; height?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" aria-hidden="true" style={{ width, height, ...style }} />;
}

/** 视频2 细节1：表格骨架——行数、列宽与真实表格对应，加载时先看到表的形状。 */
export function TableSkeleton({ rows = 8, fill = false }: { rows?: number; fill?: boolean }) {
  const cols = ["22%", "10%", "14%", "10%", "8%", "12%"];
  return (
    <div role="status" aria-label="加载中" className={`table-skeleton${fill ? " table-skeleton-fill" : ""}`}>
      <div className="table-skeleton-thead" aria-hidden="true"><Skeleton width="100%" height={14} /></div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="table-skeleton-row">
          {cols.map((w, j) => (
            <Skeleton key={j} width={j === 0 ? "82%" : "68%"} height={18} style={{ maxWidth: w }} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** 视频2 细节2：平滑进度条——真实进度，宽度变化 600ms Ease（CSS），不跳变。 */
export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <div className="progress" style={{ flex: 1 }} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
        <div className="progress-bar" style={{ width: `${v}%` }} />
      </div>
      <span style={{ fontSize: 13, color: "var(--muted)", minWidth: 36, textAlign: "right" }}>{label ?? `${v}%`}</span>
    </div>
  );
}

/** 视频1 Typewriter：仅 AI 助手对话用——助手回复逐字打出（400–1200ms），减动效时直接显示全文。 */
export function Typewriter({ text }: { text: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    if (prefersReducedMotion()) {
      setShown(text);
      return;
    }
    const total = Math.min(1200, Math.max(400, 300 + text.length * 4));
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / total);
      setShown(text.slice(0, Math.floor(p * text.length)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text]);
  return <span>{shown}</span>;
}

export function EmptyState({ title, hint, compact, action }: { title: string; hint?: string; compact?: boolean; action?: ReactNode }) {
  return (
    <div className={compact ? "empty empty-compact" : "empty"}>
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action && <div style={{ marginTop: 10 }}>{action}</div>}
    </div>
  );
}

/**
 * 列表空状态统一口径（2026-12-22 空状态审计）：
 * 搜索无果 ≠ 真空。keyword 非空时说「没有匹配的X」并给「清除搜索」按钮
 * （真清词、恢复全部列表）；无搜索词才是真空，显示调用方给的来源说明与新建入口。
 */
export function ListEmptyState({ noun, keyword, onClear, title, hint, action, compact }: {
  noun: string;
  keyword?: string;
  onClear?: () => void;
  title: string;
  hint?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  const kw = (keyword || "").trim();
  if (kw) {
    return (
      <EmptyState
        compact={compact}
        title={`没有匹配的${noun}`}
        hint={`当前搜索「${kw}」下没有结果，清除搜索可查看全部${noun}。`}
        action={onClear ? <Button variant="subtle" onClick={onClear}>清除搜索</Button> : undefined}
      />
    );
  }
  return <EmptyState compact={compact} title={title} hint={hint} action={action} />;
}

/**
 * 错误横幅文案：只有加载类错误才标「加载失败」。
 * 带重试按钮的是列表/详情加载失败，默认加前缀（消息里已有「加载失败」不重复加）；
 * 保存/发布/校验等操作类错误没有重试按钮，原样显示后端人话，
 * 不能误标成「加载失败：流程校验未通过…」。特殊情况传 label 覆盖，传 "" 不加前缀。
 */
export function errorStateText(message: string, hasRetry: boolean, label?: string): string {
  const text = message || "未知错误";
  const prefix = label ?? (hasRetry && !text.includes("加载失败") ? "加载失败" : "");
  return prefix ? `${prefix}：${text}` : text;
}

export function ErrorState({ error, onRetry, label }: { error: Error; onRetry?: () => void; label?: string }) {
  return (
    <div className="error-state" role="alert">
      <div>{errorStateText(error.message, Boolean(onRetry), label)}</div>
      {onRetry && (
        <Button variant="subtle" onClick={onRetry}>
          重试
        </Button>
      )}
    </div>
  );
}

/**
 * Modal（Radix Dialog 行为层，2026-12-17 扩用；dirty/busy/离场口径不变）：
 * - 按 Esc 关闭；Tab 焦点锁在弹窗内，不跑到弹窗后面的页面上；
 * - role="dialog" + aria-modal + aria-labelledby；打开时焦点进弹窗，关闭后焦点还原到打开前的位置；
 * - 离场：点关闭/Esc/遮罩先加 is-closing 跑 150ms 离场动画，再调 onClose 让调用方卸载；
 *   减动效时 0ms 直接关；快速连点只认第一次，卸载时清定时器。
 * - dirty=true 时，遮罩/Esc/✕/弹窗内「取消」（ModalCancelButton）都不直接关，
 *   先在弹窗底部问「放弃未保存修改吗」；选继续编辑就留在表单里，内容不丢。
 * - busy=true（保存中）时不许关：请求已经发出，关掉会让人以为放弃了、其实可能已保存。
 * 没传 dirty/busy 的旧调用点行为不变。
 */
const ModalCloseContext = createContext<(() => void) | null>(null);

/** 弹窗内自定义按钮想走同一套 dirty 守卫时用；普通取消按钮直接用 ModalCancelButton。 */
export function useModalRequestClose(): (() => void) | null {
  return useContext(ModalCloseContext);
}

/** 长表单的「取消」按钮：和遮罩/Esc/✕ 走同一条守卫，改过没保存会先确认放弃。 */
export function ModalCancelButton({
  children = "取消",
  disabled,
}: {
  children?: ReactNode;
  disabled?: boolean;
}) {
  const requestClose = useModalRequestClose();
  return (
    <Button variant="subtle" disabled={disabled} onClick={() => requestClose?.()}>
      {children}
    </Button>
  );
}

export function Modal({
  title,
  onClose,
  children,
  dirty = false,
  confirmClose = true,
  confirmCloseMessage = "有未保存的修改，确定放弃吗？放弃后刚才填的内容会丢掉。",
  busy = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** 表单改过还没保存：关弹窗前先确认放弃。 */
  dirty?: boolean;
  /** dirty 时是否确认；默认确认，特殊只读弹窗可关。 */
  confirmClose?: boolean;
  confirmCloseMessage?: string;
  /** 保存中：暂时不许关，避免「以为放弃、其实已保存」。 */
  busy?: boolean;
}) {
  const [closing, setClosing] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const closingRef = useRef(false);
  const confirmingDiscardRef = useRef(false);
  const closeTimer = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const continueButtonRef = useRef<HTMLButtonElement>(null);
  const focusBeforeDiscardRef = useRef<HTMLElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const confirmCloseRef = useRef(confirmClose);
  confirmCloseRef.current = confirmClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const discardTitleId = useId();
  const discardDescId = useId();

  const forceClose = useCallback(() => {
    if (closingRef.current) return;
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => onCloseRef.current(), 150);
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current || confirmingDiscardRef.current || busyRef.current) return;
    if (shouldConfirmModalClose(dirtyRef.current, confirmCloseRef.current)) {
      focusBeforeDiscardRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      confirmingDiscardRef.current = true;
      setConfirmingDiscard(true);
      return;
    }
    forceClose();
  }, [forceClose]);

  const cancelDiscard = useCallback(() => {
    confirmingDiscardRef.current = false;
    setConfirmingDiscard(false);
    const prev = focusBeforeDiscardRef.current;
    if (prev && document.contains(prev)) prev.focus();
  }, []);

  useEffect(() => {
    if (confirmingDiscard) continueButtonRef.current?.focus();
  }, [confirmingDiscard]);

  // 保存开始后把「放弃确认」收起：这时已经不能放弃了，留着会误导。
  useEffect(() => {
    if (busy && confirmingDiscardRef.current) {
      confirmingDiscardRef.current = false;
      setConfirmingDiscard(false);
    }
  }, [busy]);

  // 焦点还原目标在 Radix 抢焦点前记下；卸载时清离场定时器。
  useEffect(() => {
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      clearRadixOverlayResidue();
    };
  }, []);

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={`modal-backdrop${closing ? " is-closing" : ""}`} />
        <DialogPrimitive.Content
          ref={dialogRef}
          className={`modal${closing ? " is-closing" : ""}`}
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            // 日历/下拉浮层开着时 Esc 只关浮层，不关弹窗、不丢已填内容
            if (document.querySelector(".dp-panel, .select-content")) return;
            // 输入法组词中按 Esc 是取消选词，不是关弹窗。
            if (isImeComposing(e as unknown as ImeKeyboardEventLike)) return;
            if (confirmingDiscardRef.current) cancelDiscard();
            else requestClose();
          }}
          onPointerDownOutside={(e) => { e.preventDefault(); requestClose(); }}
          onInteractOutside={(e) => e.preventDefault()}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const dialog = dialogRef.current;
            if (!dialog) return;
            // 初始焦点给第一个输入框，没有输入框给取消按钮，绝不给右上 ✕（回车误关）
            const firstInput = dialog.querySelector<HTMLElement>("input:not(.dp-input), select, textarea") ?? dialog.querySelector<HTMLElement>("input, select, textarea");
            const cancelBtn = Array.from(dialog.querySelectorAll<HTMLElement>("button")).find((b) => /取消|知道了|关闭/.test(b.textContent || "") && b.getAttribute("aria-label") !== "关闭");
            (firstInput ?? cancelBtn ?? dialog).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const prev = previouslyFocusedRef.current;
            if (prev && document.contains(prev)) prev.focus();
          }}
        >
          <header className="modal-head">
            <DialogPrimitive.Title asChild>
              <h3>{title}</h3>
            </DialogPrimitive.Title>
            <button
              className="btn btn-ghost"
              onClick={requestClose}
              disabled={busy}
              aria-label="关闭"
              title={busy ? "保存中，暂时不能关闭" : undefined}
            >
              ✕
            </button>
          </header>
          <ModalCloseContext.Provider value={requestClose}>
            <div className="modal-body">{children}</div>
          </ModalCloseContext.Provider>
          {confirmingDiscard && (
            <div
              className="modal-discard"
              role="alertdialog"
              aria-labelledby={discardTitleId}
              aria-describedby={discardDescId}
            >
              <div className="modal-discard-text">
                <strong id={discardTitleId}>放弃未保存的修改吗？</strong>
                <span id={discardDescId}>{confirmCloseMessage}</span>
              </div>
              <div className="modal-discard-actions">
                <button
                  ref={continueButtonRef}
                  type="button"
                  className="btn btn-subtle"
                  onClick={cancelDiscard}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    confirmingDiscardRef.current = false;
                    setConfirmingDiscard(false);
                    forceClose();
                  }}
                >
                  放弃修改
                </button>
              </div>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface TableColumn<T> {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  /** 可排序：点列头切换升/降序（数字列默认先降序，看最大的在前） */
  sortable?: boolean;
  /** 数字列：右对齐 + 等宽数字 */
  numeric?: boolean;
  /** 排序用的值（渲染值是算出来的时用，比如线索智能评分） */
  sortValue?: (row: T) => string | number;
  /** 列宽（%）：给了就走 colgroup + fixed 布局，防 auto 布局把剩余宽全塞给某一列（如标签列） */
  width?: string;
}

export function Table<T extends { id: string }>({
  columns,
  rows,
  onRowClick,
  pageSize,
  serverPagination,
  stagger,
  selectedRowId,
  tintedHead,
  serverSort,
}: {
  columns: TableColumn<T>[];
  rows: T[];
  onRowClick?: (row: T) => void;
  /** 传了才分页（每页条数），不传显示全部——老页面不受影响 */
  pageSize?: number;
  /** 服务端分页（治理第3批）：rows 已是本页数据，翻页回调父组件重新请求；
   *  总数用后端 total。列头排序只排当前页。传了它就不要再传 pageSize。 */
  serverPagination?: { total: number; page: number; pageSize: number; onPageChange: (page: number) => void };
  /** 视频3 细节3：错开入场——行依次淡入上浮，间隔 100ms */
  stagger?: boolean;
  /** 第 3 批：当前选中行的 id（客户页是打开抽屉的那一行），那一行加淡底；不传不影响任何页面 */
  selectedRowId?: string;
  /** 第 3 批：表头行淡底（方向 3 做法，info-tint 底 + info 字）；不传时表头保持原样，老页面不受影响 */
  tintedHead?: boolean;
  serverSort?: { key: string | null; dir: 1 | -1; onChange: (key: string | null, dir: 1 | -1) => void };
}) {
  const [localSortKey, setLocalSortKey] = useState<string | null>(null);
  const sortKey = serverSort ? serverSort.key : localSortKey;
  const [localSortDir, setLocalSortDir] = useState<1 | -1>(1);
  const sortDir = serverSort ? serverSort.dir : localSortDir;
  const [page, setPage] = useState(1);

  const sorted = useMemo(() => {
    if (!sortKey || serverSort) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return rows;
    const val = (r: T): string | number =>
      col.sortValue ? col.sortValue(r) : ((r as unknown as Record<string, unknown>)[sortKey] as string | number) ?? "";
    const cmp = (a: string | number, b: string | number): number => {
      const na = typeof a === "number" ? a : Number(a);
      const nb = typeof b === "number" ? b : Number(b);
      if (a !== "" && b !== "" && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return String(a).localeCompare(String(b), "zh-CN");
    };
    return [...rows].sort((x, y) => cmp(val(x), val(y)) * sortDir || String(y.id).localeCompare(String(x.id)));
  }, [rows, columns, sortKey, sortDir]);

  const effectivePageSize = serverPagination ? serverPagination.pageSize : pageSize;
  const totalRows = serverPagination ? serverPagination.total : sorted.length;
  const pageCount = effectivePageSize ? Math.max(1, Math.ceil(totalRows / effectivePageSize)) : 1;
  const safePage = serverPagination ? Math.min(serverPagination.page, pageCount) : Math.min(page, pageCount);
  const goPage = (next: number) => {
    if (serverPagination) serverPagination.onPageChange(next);
    else setPage(next);
    document.querySelector('.content')?.scrollTo({ top: 0 });
  };
  const pageRows = serverPagination ? sorted : pageSize ? sorted.slice((safePage - 1) * pageSize, safePage * pageSize) : sorted;
  // 第 3 批：分页脚按方向 3 写「第 A–B 条，共 N 条」（0 条时只写「共 0 条」）
  const pageStart = totalRows === 0 || !effectivePageSize ? 0 : (safePage - 1) * effectivePageSize + 1;
  const pageEnd = effectivePageSize ? Math.min(safePage * effectivePageSize, totalRows) : totalRows;

  function toggleSort(key: string) {
    if (serverSort) {
      if (sortKey !== key) serverSort.onChange(key, -1);
      else if (sortDir === -1) serverSort.onChange(key, 1);
      else serverSort.onChange(null, -1);
    } else if (sortKey === key) setLocalSortDir((d) => (d === 1 ? -1 : 1));
    else { setLocalSortKey(key); setLocalSortDir(-1); }
    setPage(1);
  }

  // 页码按钮：总页少全列出，多了只留当前页前后各 1 页，其余用 … 省略
  const pageNums: (number | "…")[] = [];
  if (pageCount <= 7) {
    for (let i = 1; i <= pageCount; i++) pageNums.push(i);
  } else {
    pageNums.push(1);
    if (safePage > 3) pageNums.push("…");
    for (let i = Math.max(2, safePage - 1); i <= Math.min(pageCount - 1, safePage + 1); i++) pageNums.push(i);
    if (safePage < pageCount - 2) pageNums.push("…");
    pageNums.push(pageCount);
  }

  return (
    <div>
      <table className={`table${tintedHead ? " table-tint-head" : ""}${columns.some((c) => c.width) ? " table-fixed" : ""}`}>
        {columns.some((c) => c.width) && (<colgroup>{columns.map((c) => <col key={c.key} style={c.width ? { width: c.width } : undefined} />)}</colgroup>)}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} data-col={c.key} className={c.numeric ? "num-r" : undefined} aria-sort={sortKey === c.key ? (sortDir === 1 ? "ascending" : "descending") : undefined}>
                {c.sortable ? (
                  <button type="button" className="th-sort" onClick={() => toggleSort(c.key)} aria-label={`按${c.label}排序`}>
                    {c.label}
                    <span aria-hidden="true">{sortKey === c.key ? (sortDir === 1 ? " ↑" : " ↓") : " ↕"}</span>
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pageRows.map((row, i) => (
            <tr
              key={row.id}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`${onRowClick ? "clickable" : ""}${stagger ? " row-enter" : ""}${row.id === selectedRowId ? " selected" : ""}`}
              style={stagger ? ({ "--i": i } as React.CSSProperties) : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} data-col={c.key} className={c.numeric ? "num-r" : undefined}>
                  {c.render ? c.render(row) : String((row as unknown as Record<string, unknown>)[c.key] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {effectivePageSize && (
        <div className="pager">
          <span>{totalRows === 0 ? "共 0 条" : `第 ${pageStart}–${pageEnd} 条，共 ${totalRows} 条`}</span>
          {pageCount > 1 && (
            <span className="pager-btns">
              <button type="button" disabled={safePage <= 1} onClick={() => goPage(safePage - 1)}>
                上一页
              </button>
              {pageNums.map((n, i) =>
                n === "…" ? (
                  <span key={`e${i}`} style={{ padding: "0 4px", color: "var(--faint)" }}>…</span>
                ) : (
                  <button key={n} type="button" className="pg-num" aria-current={n === safePage ? "page" : undefined} onClick={() => goPage(n)}>
                    {n}
                  </button>
                ),
              )}
              <button type="button" disabled={safePage >= pageCount} onClick={() => goPage(safePage + 1)}>
                下一页
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

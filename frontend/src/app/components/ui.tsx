/**
 * 基础组件库（仿 Twenty 的 twenty-ui 定位：全应用共用的小组件）。
 * 样式只用 app.css 里的 CSS 变量，与旧主题 token 一致。
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";

/** 视频1 原则：系统开了减动效时，所有数字动画/打字机直接出最终结果。 */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

/** 视频1 Count Up：数字从 0 递增到目标值，700ms easeOut。 */
function useCountUp(target: number | undefined): number | null {
  // 烁说AI细节3：数字先准——首帧直接准确值，之后变化从旧值过渡，不从零重数。
  const [v, setV] = useState(target ?? 0);
  const prevRef = useRef(target);
  useEffect(() => {
    if (target === undefined) return;
    const from = prevRef.current ?? target;
    prevRef.current = target;
    if (prefersReducedMotion() || from === target) {
      setV(target);
      return;
    }
    const start = performance.now();
    const dur = 500;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setV(from + (target - from) * eased);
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
      <span className="refresh-icon" aria-hidden="true">{state === "done" ? "✓" : state === "failed" ? "↻" : "↻"}</span>
      {state === "done" ? "已刷新" : state === "failed" ? "失败，点重试" : label}
    </Button>
  );
}

export function Button({
  variant,
  magnetic,
  onMouseMove,
  onMouseLeave,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger" | "subtle";
  /** 第 3 批 Magnetic Button：朝鼠标方向微移（压在 4px 以内），减动效时不吸；只在客户页主按钮上用。 */
  magnetic?: boolean;
}) {
  // 取消/保存区分：没显式指定样式时，「取消」自动降为次要按钮，
  // 不再和橙色「保存」长得一模一样；显式 variant 的调用方不受影响。
  const label = typeof props.children === "string" ? props.children : "";
  const busy = /保存中|提交中|处理中|上传中|发送中|生成中|加载中|删除中|确认中|识别中|分析中|导入中|读取中|同步中/.test(label);
  const danger = /^(删除|彻底删除|永久删除|清空|停用并删除)/.test(label);
  const resolvedVariant = variant ?? (label === "取消" ? "subtle" : danger ? "danger" : "primary");
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      title={props.title || (props.disabled && !busy ? "当前不可用：请先补齐必填项或等待当前操作完成" : undefined)}
      onMouseMove={magnetic ? (e) => { handleMagneticMouseMove(e); onMouseMove?.(e); } : onMouseMove}
      onMouseLeave={magnetic ? (e) => { clearMagnetic(e); onMouseLeave?.(e); } : onMouseLeave}
      className={`btn btn-${resolvedVariant}${magnetic ? " btn-magnetic" : ""}${busy ? " is-busy" : ""} ${props.className || ""}`}
    >
      {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
      {props.children}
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

/** 视频动效 Text Scramble：数字加载/更新时先用 300ms 随机数字过渡，再显示真实数字；减动效时直接显示最终数字。 */
function useScramble(display: string, target: number | undefined): string | null {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (target === undefined || prefersReducedMotion()) {
      setTick(0);
      return;
    }
    setTick(1);
    const id = window.setInterval(() => {
      setTick((t) => {
        if (t >= 6) {
          window.clearInterval(id);
          return 0;
        }
        return t + 1;
      });
    }, 50);
    return () => window.clearInterval(id);
  }, [target]);
  if (tick === 0 || target === undefined) return null;
  // 把 display 里的每个数字换成伪随机数字（由 tick 和位置决定，渲染结果确定）
  let i = 0;
  return display.replace(/[0-9]/g, (d) => {
    const r = (tick * 7 + i * 13 + Number(d)) % 10;
    i += 1;
    return String(r);
  });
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
  const scrambled = useScramble(display, countTo);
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
      <div className="stat-value">{scrambled ?? display}</div>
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

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className || ""}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input ${props.className || ""}`} />;
}

/** 币种自由输入（2026-12-08 桌面反馈第 3a 项）：可手输任意币种代码，不做校验拦截；
 * 常用四种 USD/CNY/EUR/AED 只做 datalist 候选提示。datalist id 用 useId 生成，
 * 同一页多个币种框也不会撞 id。用法与 Input 完全一致，直接替换原来的四选一 Select。
 * 失焦时只做无损归一化（转大写、去空格），不拦截、不报错。 */
export const CURRENCY_SUGGESTIONS = ["USD", "CNY", "EUR", "AED"] as const;
export function CurrencyInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const listId = useId();
  return (
    <>
      <Input
        {...props}
        list={listId}
        placeholder={props.placeholder ?? "USD"}
        onBlur={(e) => {
          // 失焦归一化：转大写、去空格；只做无损格式整理，不做校验拦截（2026-12-08 已定）。
          const normalized = e.currentTarget.value.toUpperCase().replace(/\s+/g, "");
          if (normalized !== e.currentTarget.value) {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
            setter?.call(e.currentTarget, normalized);
            e.currentTarget.dispatchEvent(new Event("input", { bubbles: true }));
          }
          props.onBlur?.(e);
        }}
      />
      <datalist id={listId}>
        {CURRENCY_SUGGESTIONS.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </>
  );
}

export function Spinner() {
  // 转超过 3.5 秒给一句人话：是网络慢而不是页面死了（读请求 8 秒超时会自动重试/报错）。
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), 3500);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div role="status" aria-label="加载中" style={{ display: "grid", justifyItems: "center", gap: 10, padding: 16 }}>
      <div className="spinner" aria-hidden="true" />
      {slow && (
        <span style={{ color: "var(--muted)", fontSize: 13 }}>
          加载有点久，可能是网络慢；再等几秒会自动重试，还不行就点页面上的刷新。
        </span>
      )}
    </div>
  );
}

/** 视频2 细节1：骨架屏占位块——宽/高按真实布局给，扫光在 CSS 里（1500ms 循环）。 */
export function Skeleton({ width, height, style }: { width?: number | string; height?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" aria-hidden="true" style={{ width, height, ...style }} />;
}

/** 视频2 细节1：表格骨架——行数、列宽与真实表格对应，加载时先看到表的形状。 */
export function TableSkeleton({ rows = 8 }: { rows?: number }) {
  const widths = ["22%", "12%", "16%", "10%", "8%", "14%"];
  return (
    <div role="status" aria-label="加载中">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          {widths.map((w, j) => (
            <Skeleton key={j} width={w} height={14} />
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
      <span style={{ fontSize: 12, color: "var(--muted)", minWidth: 36, textAlign: "right" }}>{label ?? `${v}%`}</span>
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

export function ErrorState({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="error-state">
      <div>加载失败：{error.message}</div>
      {onRetry && (
        <Button variant="subtle" onClick={onRetry}>
          重试
        </Button>
      )}
    </div>
  );
}

/** 焦点陷阱用的可聚焦元素选择器（弹窗自身的 tabIndex=-1 不在其中）。 */
const FOCUSABLE_SELECTOR = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

/**
 * Modal（无障碍行为层，2026-12-09 补齐）：
 * - 按 Esc 关闭；Tab 焦点锁在弹窗内，不跑到弹窗后面的页面上；
 * - role="dialog" + aria-modal + aria-labelledby；打开时焦点进弹窗，关闭后焦点还原到打开前的位置；
 * - 离场：点关闭/Esc/遮罩先加 is-closing 跑 150ms 离场动画，再调 onClose 让调用方卸载；
 *   减动效时 0ms 直接关；快速连点只认第一次，卸载时清定时器。
 * 调用方 API 不变（title/onClose/children），47 处调用点一个都不动。
 */
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimer = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => onCloseRef.current(), 150);
  }, []);

  useEffect(() => {
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog) {
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? dialog).focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0,
      );
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      const prev = previouslyFocusedRef.current;
      if (prev && document.contains(prev)) prev.focus();
    };
  }, [requestClose]);

  return (
    <div className={`modal-backdrop${closing ? " is-closing" : ""}`} onClick={requestClose}>
      <div
        ref={dialogRef}
        className={`modal${closing ? " is-closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <h3 id={titleId}>{title}</h3>
          <button className="btn btn-ghost" onClick={requestClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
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
}) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const [page, setPage] = useState(1);

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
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
    return [...rows].sort((x, y) => cmp(val(x), val(y)) * sortDir);
  }, [rows, columns, sortKey, sortDir]);

  const effectivePageSize = serverPagination ? serverPagination.pageSize : pageSize;
  const totalRows = serverPagination ? serverPagination.total : sorted.length;
  const pageCount = effectivePageSize ? Math.max(1, Math.ceil(totalRows / effectivePageSize)) : 1;
  const safePage = serverPagination ? Math.min(serverPagination.page, pageCount) : Math.min(page, pageCount);
  const goPage = (next: number) => {
    if (serverPagination) serverPagination.onPageChange(next);
    else setPage(next);
  };
  const pageRows = serverPagination ? sorted : pageSize ? sorted.slice((safePage - 1) * pageSize, safePage * pageSize) : sorted;
  // 第 3 批：分页脚按方向 3 写「第 A–B 条，共 N 条」（0 条时只写「共 0 条」）
  const pageStart = totalRows === 0 || !effectivePageSize ? 0 : (safePage - 1) * effectivePageSize + 1;
  const pageEnd = effectivePageSize ? Math.min(safePage * effectivePageSize, totalRows) : totalRows;

  function toggleSort(key: string) {
    if (sortKey === key) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(key);
      setSortDir(-1);
    }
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
      <table className={`table${tintedHead ? " table-tint-head" : ""}`}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.numeric ? "num-r" : undefined} aria-sort={sortKey === c.key ? (sortDir === 1 ? "ascending" : "descending") : undefined}>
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
                <td key={c.key} className={c.numeric ? "num-r" : undefined}>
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

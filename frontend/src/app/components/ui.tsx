/**
 * 基础组件库（仿 Twenty 的 twenty-ui 定位：全应用共用的小组件）。
 * 样式只用 app.css 里的 CSS 变量，与旧主题 token 一致。
 */
import { useEffect, useMemo, useState } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";

/** 视频1 原则：系统开了减动效时，所有数字动画/打字机直接出最终结果。 */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 视频1 Count Up：数字从 0 递增到目标值，700ms easeOut。 */
function useCountUp(target: number | undefined): number | null {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (target === undefined) return;
    if (prefersReducedMotion()) {
      setV(target);
      return;
    }
    const start = performance.now();
    const dur = 700;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setV(target * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return target === undefined ? null : v;
}

export function Button({
  variant = "primary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" | "subtle" }) {
  return <button {...props} className={`btn btn-${variant} ${props.className || ""}`} />;
}

export function Card({ title, extra, children, className }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card${className ? ` ${className}` : ""}`}>
      {(title || extra) && (
        <header className="card-head">
          <h3>{title}</h3>
          {extra}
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
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: ReactNode;
  /** 传了就用 Count Up 从 0 递增到这个数（视频1），format 控制显示格式 */
  countTo?: number;
  format?: (n: number) => string;
}) {
  const animated = useCountUp(countTo);
  const display = animated !== null ? (format ?? ((n: number) => String(Math.round(n))))(animated) : value;
  return (
    <div className="stat-card">
      <div className="kpi-top">
        <div className="stat-label">{label}</div>
        {icon && <span className="kpi-ico" aria-hidden="true">{icon}</span>}
      </div>
      <div className="stat-value">{display}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function Badge({ tone = "muted", children }: { tone?: "muted" | "green" | "amber" | "rose" | "brand"; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className || ""}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input ${props.className || ""}`} />;
}

export function Spinner() {
  return <div className="spinner" aria-label="加载中" />;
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

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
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

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>{title}</h3>
          <button className="btn btn-ghost" onClick={onClose} aria-label="关闭">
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
  stagger,
}: {
  columns: TableColumn<T>[];
  rows: T[];
  onRowClick?: (row: T) => void;
  /** 传了才分页（每页条数），不传显示全部——老页面不受影响 */
  pageSize?: number;
  /** 视频3 细节3：错开入场——行依次淡入上浮，间隔 100ms */
  stagger?: boolean;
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

  const pageCount = pageSize ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const safePage = Math.min(page, pageCount);
  const pageRows = pageSize ? sorted.slice((safePage - 1) * pageSize, safePage * pageSize) : sorted;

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
      <table className="table">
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
              className={`${onRowClick ? "clickable" : ""}${stagger ? " row-enter" : ""}`}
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
      {pageSize && (
        <div className="pager">
          <span>共 {sorted.length} 条{sorted.length > pageSize ? `，第 ${safePage}/${pageCount} 页` : ""}</span>
          {pageCount > 1 && (
            <span className="pager-btns">
              <button type="button" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                上一页
              </button>
              {pageNums.map((n, i) =>
                n === "…" ? (
                  <span key={`e${i}`} style={{ padding: "0 4px", color: "var(--faint)" }}>…</span>
                ) : (
                  <button key={n} type="button" className="pg-num" aria-current={n === safePage ? "page" : undefined} onClick={() => setPage(n)}>
                    {n}
                  </button>
                ),
              )}
              <button type="button" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>
                下一页
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

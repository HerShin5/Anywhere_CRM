/**
 * DatePicker：独立日期选择组件（2026-12-08 桌面反馈第 3b 项）。
 * 自定义日历浮层，替代原生 <input type="date">——浏览器默认蓝色日历跟全站风格不搭。
 * 值格式 yyyy-MM-dd；琥珀色标今天/选中日；中文星期头（一二三四五六日）；带 今天/清除。
 * 不依赖任何页面：商机弹窗先用，以后订单、待办等页面要用直接引它。
 * 浮层用 position: fixed + 翻转（下方空间不够就弹到输入框上方），不怕被弹窗的滚动区裁掉。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./DatePicker.css";

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const PANEL_WIDTH = 288;
const PANEL_HEIGHT = 332;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDate(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 只认 yyyy-MM-dd；非法值返回 null（视图回退到今天）。 */
function parseValue(value: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

export function DatePicker({ value, onChange, placeholder = "年/月/日", disabled }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const parsed = parseValue(value);
  const now = new Date();
  const [view, setView] = useState({ y: parsed?.y ?? now.getFullYear(), m: parsed?.m ?? now.getMonth() + 1 });
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const updatePosition = () => {
    const el = inputRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    let top = rect.bottom + 6;
    // 下方放不下、且上方放得下时，翻到输入框上方
    if (top + PANEL_HEIGHT > window.innerHeight - margin && rect.top - 6 - PANEL_HEIGHT > margin) {
      top = rect.top - 6 - PANEL_HEIGHT;
    }
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - margin));
    setPos({ top, left });
  };

  const openPicker = () => {
    if (disabled) return;
    if (parsed) setView({ y: parsed.y, m: parsed.m });
    setOpen(true);
  };

  // 打开后定位；滚动/改尺寸时跟着输入框走（弹窗滚动不会把浮层顶丢）
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, view.y, view.m]);

  // 点外面 / 按 Esc 关掉
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);

  const shiftMonth = (delta: number) => {
    setView((v) => {
      const m = v.m + delta;
      if (m < 1) return { y: v.y - 1, m: 12 };
      if (m > 12) return { y: v.y + 1, m: 1 };
      return { y: v.y, m };
    });
  };

  const pick = (y: number, m: number, d: number) => {
    onChange(formatDate(y, m, d));
    setOpen(false);
  };

  // 当月日历格：周一起始，固定 6 行 × 7 列，面板高度不抖
  const first = new Date(view.y, view.m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(view.y, view.m, 0).getDate();
  const daysInPrevMonth = new Date(view.y, view.m - 1, 0).getDate();
  const cells: { y: number; m: number; d: number; other: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const dayNum = i - startOffset + 1;
    if (dayNum < 1) {
      cells.push({
        y: view.m === 1 ? view.y - 1 : view.y,
        m: view.m === 1 ? 12 : view.m - 1,
        d: daysInPrevMonth + dayNum,
        other: true,
      });
    } else if (dayNum > daysInMonth) {
      cells.push({
        y: view.m === 12 ? view.y + 1 : view.y,
        m: view.m === 12 ? 1 : view.m + 1,
        d: dayNum - daysInMonth,
        other: true,
      });
    } else {
      cells.push({ y: view.y, m: view.m, d: dayNum, other: false });
    }
  }

  return (
    <div className="dp-wrap" ref={wrapRef}>
      <input
        ref={inputRef}
        className="input dp-input"
        type="text"
        readOnly
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onClick={openPicker}
        onFocus={openPicker}
        aria-label="选择日期"
      />
      <span className="dp-icon" aria-hidden="true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="4" width="18" height="17" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="16" y1="2" x2="16" y2="6" />
        </svg>
      </span>
      {open && (
        <div className="dp-panel" role="dialog" aria-label="选择日期" style={{ top: pos.top, left: pos.left }}>
          <div className="dp-head">
            <button type="button" className="dp-nav" onClick={() => shiftMonth(-1)} aria-label="上个月">
              ‹
            </button>
            <span className="dp-title">
              {view.y}年{view.m}月
            </span>
            <button type="button" className="dp-nav" onClick={() => shiftMonth(1)} aria-label="下个月">
              ›
            </button>
          </div>
          <div className="dp-week">
            {WEEKDAYS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div className="dp-grid">
            {cells.map((c, i) => {
              const isToday =
                c.y === now.getFullYear() && c.m === now.getMonth() + 1 && c.d === now.getDate();
              const isSelected =
                !!parsed && c.y === parsed.y && c.m === parsed.m && c.d === parsed.d;
              return (
                <button
                  key={i}
                  type="button"
                  className={`dp-day${c.other ? " other" : ""}${isToday ? " today" : ""}${isSelected ? " selected" : ""}`}
                  onClick={() => pick(c.y, c.m, c.d)}
                >
                  {c.d}
                </button>
              );
            })}
          </div>
          <div className="dp-foot">
            <button
              type="button"
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              清除
            </button>
            <button
              type="button"
              onClick={() => pick(now.getFullYear(), now.getMonth() + 1, now.getDate())}
            >
              今天
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

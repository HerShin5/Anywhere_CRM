/**
 * DatePicker / DateTimePicker：全站统一日期选择器（2026-12-12 按大哥截图样式自研）。
 * 顶部「2026年12月」居中、左右翻月箭头；星期行一二三四五六日；
 * 选中日品牌橙圆角方块白字、非本月浅灰、今天品牌描边；
 * 底部「清除」左、「今天」右品牌色文字按钮；白底圆角细边框、扁平无重阴影。
 * 不再依赖 react-day-picker/date-fns（原 chunk 79KB）。
 * 值：DatePicker yyyy-MM-dd；DateTimePicker yyyy-MM-ddTHH:mm（同原生格式）。
 * 「今天」按上海时区，全程年月日数字运算，不差一天。
 * 键盘：方向键移日、PageUp/PageDown 翻月、Enter 选定、Esc 关闭不改值。浮层 fixed+翻转。
 * 单日版选日/今天/清除后自动关闭并回焦输入框（回焦不重开）；带时分版选日保留面板调时间，确定/今天/清除后关闭。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./DatePicker.css";
import { clearRadixOverlayResidue, floatingPanelPosition, isPlainEnter } from "./ui";

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}

const PANEL_WIDTH = 288;
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const pad = (n: number) => String(n).padStart(2, "0");
const fmt = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function shanghaiToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}
function shanghaiNowTime(): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date());
}
function parseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { y, m, d } : null;
}
function addDays(y: number, m: number, d: number, delta: number) {
  const t = new Date(Date.UTC(y, m - 1, d + delta));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
function addMonths(y: number, m: number, delta: number) {
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 };
}

function Calendar({ view, selected, focusDate, onViewChange, onPick, onFocusDate }: {
  view: { y: number; m: number };
  selected: string;
  focusDate: string;
  onViewChange: (v: { y: number; m: number }) => void;
  onPick: (date: string) => void;
  onFocusDate: (date: string) => void;
}) {
  const today = shanghaiToday();
  const firstDow = (new Date(Date.UTC(view.y, view.m - 1, 1)).getUTCDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => addDays(view.y, view.m, 1, i - firstDow));
  function onKeyDown(e: React.KeyboardEvent) {
    const cur = parseDate(focusDate) || parseDate(today)!;
    const move = (delta: number) => {
      e.preventDefault();
      const next = addDays(cur.y, cur.m, cur.d, delta);
      onFocusDate(fmt(next.y, next.m, next.d));
      if (next.y !== view.y || next.m !== view.m) onViewChange({ y: next.y, m: next.m });
    };
    if (e.key === "ArrowLeft") move(-1);
    else if (e.key === "ArrowRight") move(1);
    else if (e.key === "ArrowUp") move(-7);
    else if (e.key === "ArrowDown") move(7);
    else if (e.key === "PageUp") { e.preventDefault(); onViewChange(addMonths(view.y, view.m, -1)); }
    else if (e.key === "PageDown") { e.preventDefault(); onViewChange(addMonths(view.y, view.m, 1)); }
  }
  return (
    <div>
      <div className="dp-head">
        <button type="button" className="dp-nav" aria-label="上个月" onClick={() => onViewChange(addMonths(view.y, view.m, -1))}>‹</button>
        <span className="dp-title" aria-live="polite">{view.y}年{view.m}月</span>
        <button type="button" className="dp-nav" aria-label="下个月" onClick={() => onViewChange(addMonths(view.y, view.m, 1))}>›</button>
      </div>
      <div className="dp-week" aria-hidden="true">
        {WEEKDAYS.map((w) => <span key={w}>{w}</span>)}
      </div>
      <div className="dp-grid" role="grid" aria-label={`${view.y}年${view.m}月`} onKeyDown={onKeyDown}>
        {cells.map((c) => {
          const dateStr = fmt(c.y, c.m, c.d);
          const cls = ["dp-day-btn", c.m !== view.m ? "other" : "", dateStr === today ? "today" : "", dateStr === selected ? "selected" : ""].filter(Boolean).join(" ");
          return (
            <button
              key={dateStr}
              type="button"
              role="gridcell"
              aria-selected={dateStr === selected}
              aria-label={`${c.y}年${c.m}月${c.d}日${dateStr === today ? "（今天）" : ""}`}
              tabIndex={dateStr === focusDate ? 0 : -1}
              ref={(el) => {
                if (el && dateStr === focusDate && document.activeElement?.closest(".dp-grid")) el.focus();
              }}
              className={cls}
              onClick={() => onPick(dateStr)}
              onFocus={() => onFocusDate(dateStr)}
            >
              {c.d}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function usePanel(open: boolean, panelHeight: number) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const el = inputRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      // Floating UI flip+shift 口径：下方放不下翻上方；矮窗口上下都放不下时
      // 夹回视口内（旧写法 top 会溢出屏幕底，底部「今天/确定」点不到）。
      setPos(floatingPanelPosition(
        { left: rect.left, top: rect.top, bottom: rect.bottom },
        { width: PANEL_WIDTH, height: panelHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ));
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, panelHeight]);
  return { wrapRef, inputRef, pos };
}

function useCloseOnOutside(open: boolean, wrapRef: React.RefObject<HTMLDivElement | null>, close: () => void, onEscape: () => void = close) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    // Esc 只关日历：捕获阶段先于弹窗（Radix Dialog）处理并截断，避免连弹窗一起关。
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); onEscape(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, wrapRef, close, onEscape]);
}

/**
 * 关闭面板并回焦输入框。输入框 onFocus 会打开面板，回焦前置抑制标记，
 * 否则选完日期面板刚关就被回焦的 focus 事件重新打开（看着像没关）。
 */
function useCloseAndRefocus(setOpen: (open: boolean) => void, inputRef: React.RefObject<HTMLInputElement | null>) {
  const suppressFocusOpen = useRef(false);
  const closeAndRefocus = () => {
    setOpen(false);
    clearRadixOverlayResidue();
    suppressFocusOpen.current = true;
    inputRef.current?.focus();
    window.setTimeout(() => { suppressFocusOpen.current = false; }, 0);
  };
  const onInputFocus = (openPicker: () => void) => {
    if (suppressFocusOpen.current) { suppressFocusOpen.current = false; return; }
    openPicker();
  };
  return { closeAndRefocus, onInputFocus };
}

const CalendarIcon = (
  <span className="dp-icon" aria-hidden="true">
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="4" width="18" height="17" rx="2" />
      <line x1="3" y1="9" x2="21" y2="9" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="16" y1="2" x2="16" y2="6" />
    </svg>
  </span>
);

export function DatePicker({ value, onChange, placeholder = "年/月/日", disabled }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const parsed = parseDate(value);
  const today = shanghaiToday();
  const initial = parsed || parseDate(today)!;
  const [view, setView] = useState({ y: initial.y, m: initial.m });
  const [focusDate, setFocusDate] = useState(value || today);
  const { wrapRef, inputRef, pos } = usePanel(open, 332);
  const { closeAndRefocus, onInputFocus } = useCloseAndRefocus(setOpen, inputRef);
  useCloseOnOutside(open, wrapRef, () => { setOpen(false); clearRadixOverlayResidue(); }, closeAndRefocus);
  const openPicker = () => {
    if (disabled) return;
    const base = parsed || parseDate(today)!;
    setView({ y: base.y, m: base.m });
    setFocusDate(value || today);
    setOpen(true);
  };
  const pick = (date: string) => { onChange(date); closeAndRefocus(); };
  return (
    <div className="dp-wrap" ref={wrapRef}>
      <input
        ref={inputRef} className="input dp-input" type="text" readOnly
        value={value} placeholder={placeholder} disabled={disabled}
        onClick={openPicker} onFocus={() => onInputFocus(openPicker)}
        aria-label="选择日期" aria-haspopup="dialog" aria-expanded={open}
      />
      {CalendarIcon}
      {open && (
        <div className="dp-panel" role="dialog" aria-label="选择日期" style={{ top: pos.top, left: pos.left }}>
          <Calendar view={view} selected={value} focusDate={focusDate} onViewChange={setView} onPick={pick} onFocusDate={setFocusDate} />
          <div className="dp-foot">
            <button type="button" onClick={() => { onChange(""); closeAndRefocus(); }}>清除</button>
            <button type="button" onClick={() => pick(today)}>今天</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 带时分：值 yyyy-MM-ddTHH:mm，选日不关面板，改时间后点确定。 */
export function DateTimePicker({ value, onChange, placeholder = "年/月/日 时:分", disabled }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const datePart = value.slice(0, 10);
  const timePart = /T(\d{2}:\d{2})/.exec(value)?.[1] || "";
  const [draftDate, setDraftDate] = useState(datePart);
  const [draftTime, setDraftTime] = useState(timePart || "09:00");
  const today = shanghaiToday();
  const base = parseDate(datePart) || parseDate(today)!;
  const [view, setView] = useState({ y: base.y, m: base.m });
  const [focusDate, setFocusDate] = useState(datePart || today);
  const { wrapRef, inputRef, pos } = usePanel(open, 384);
  const { closeAndRefocus, onInputFocus } = useCloseAndRefocus(setOpen, inputRef);
  useCloseOnOutside(open, wrapRef, () => { setOpen(false); clearRadixOverlayResidue(); }, closeAndRefocus);
  const openPicker = () => {
    if (disabled) return;
    const b = parseDate(datePart) || parseDate(today)!;
    setView({ y: b.y, m: b.m });
    setDraftDate(datePart || today);
    setDraftTime(timePart || "09:00");
    setFocusDate(datePart || today);
    setOpen(true);
  };
  const confirm = (date: string, time: string) => {
    onChange(`${date}T${time}`);
    closeAndRefocus();
  };
  return (
    <div className="dp-wrap" ref={wrapRef}>
      <input
        ref={inputRef} className="input dp-input" type="text" readOnly
        value={value ? value.replace("T", " ") : ""} placeholder={placeholder} disabled={disabled}
        onClick={openPicker} onFocus={() => onInputFocus(openPicker)}
        aria-label="选择日期和时间" aria-haspopup="dialog" aria-expanded={open}
      />
      {CalendarIcon}
      {open && (
        <div className="dp-panel" role="dialog" aria-label="选择日期和时间" style={{ top: pos.top, left: pos.left }}>
          <Calendar
            view={view} selected={draftDate} focusDate={focusDate} onViewChange={setView}
            onPick={(d) => { setDraftDate(d); setFocusDate(d); }}
            onFocusDate={setFocusDate}
          />
          <div className="dp-time-row">
            <label>
              时间
              <input
                type="time" className="input dp-time" value={draftTime}
                onChange={(e) => setDraftTime(e.target.value || "09:00")} aria-label="时间"
                onKeyDown={(e) => { if (isPlainEnter(e)) { e.preventDefault(); confirm(draftDate || today, draftTime); } }}
              />
            </label>
          </div>
          <div className="dp-foot">
            <button type="button" onClick={() => { onChange(""); closeAndRefocus(); }}>清除</button>
            <span className="dp-foot-right">
              <button type="button" onClick={() => confirm(today, shanghaiNowTime())}>今天</button>
              <button type="button" className="dp-confirm" onClick={() => confirm(draftDate || today, draftTime)}>确定</button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

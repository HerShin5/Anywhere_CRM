/**
 * 日期范围选择（试点）：react-day-picker range 模式，懒加载独立 chunk，
 * 只在点开时下载。值仍是 yyyy-MM-dd 字符串，与原两个 DatePicker 口径一致。
 */
import { useEffect, useRef, useState } from "react";
import { DayPicker, type DateRange } from "react-day-picker";
import { zhCN } from "date-fns/locale/zh-CN";
import "react-day-picker/style.css";
import "./DateRangePicker.css";
import { clearRadixOverlayResidue } from "./ui";

function parse(v: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const [y, m, d] = v.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function fmt(d?: Date): string {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function DateRangePicker({ from, to, onChange }: {
  from: string; to: string;
  onChange: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // 一次打开连选两端：第一下只记开始（不关、不生效），第二下才定范围并关闭。
  // 不信 day-picker range 的 onSelect（首点会给 from=to 同一天导致误关），自己记草稿。
  const [draftFrom, setDraftFrom] = useState<Date | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); clearRadixOverlayResidue(); };
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open ]);
  const selected: DateRange | undefined = draftFrom ? { from: draftFrom, to: undefined }
    : from || to ? { from: parse(from), to: parse(to) } : undefined;
  const label = from && to ? `${from} 至 ${to}` : from ? `${from} 起` : to ? `至 ${to}` : "选择日期范围";
  return (
    <div className="date-range" ref={wrapRef}>
      <button type="button" className="date-range-trigger" aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { setDraftFrom(undefined); setOpen((v) => !v); }}>
        <span className={from || to ? "" : "date-range-placeholder"}>{label}</span>
        <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="date-range-panel" role="dialog" aria-label="选择日期范围">
          <DayPicker
            mode="range"
            locale={zhCN}
            selected={selected}
            defaultMonth={parse(from) ?? parse(to)}
            onSelect={() => undefined}
            onDayClick={(day) => {
              if (!draftFrom) { setDraftFrom(day); return; }
              const [a, b] = draftFrom <= day ? [draftFrom, day] : [day, draftFrom];
              onChange(fmt(a), fmt(b));
              setDraftFrom(undefined);
              close();
            }}
          />
          <div className="date-range-foot">
            <button type="button" className="date-range-clear"
              onClick={() => { onChange("", ""); setDraftFrom(undefined); close(); }}>清除日期</button>
            <span className="date-range-hint">{draftFrom ? `已选开始 ${fmt(draftFrom)}，再点结束日期` : "点开始日期，再点结束日期"}</span>
            <button type="button" className="date-range-done" onClick={() => {
              if (draftFrom) { onChange(fmt(draftFrom), fmt(draftFrom)); setDraftFrom(undefined); }
              close();
            }}>完成</button>
          </div>
        </div>
      )}
    </div>
  );
}

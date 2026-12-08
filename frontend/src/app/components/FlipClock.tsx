/**
 * 翻页钟（时钟样式设计 §2.4）：复古翻牌数字，只显示时和分。
 * 每位数字一张卡片：上半片 / 下半片各显示当前数字的一半；数字变化时，
 * 一片写着旧数字的上半片以 rotateX 从 0° 翻到 -90° 落下，露出新数字。
 * 每位数字的状态由 FlipDigit 自己管理（当前值 + 翻页中的旧值）。
 * prefers-reduced-motion 时翻页退化成直接换数字（设计文档 §4.3）。
 */
import { useEffect, useState } from "react";

export interface FlipClockProps {
  name: string;
  h: number;
  m: number;
  hour12?: boolean;
  reducedMotion?: boolean;
}

function FlipDigit({ value, reducedMotion }: { value: string; reducedMotion?: boolean }) {
  const [display, setDisplay] = useState(value);
  const [prev, setPrev] = useState<string | null>(null);

  useEffect(() => {
    if (value === display) return;
    if (reducedMotion) {
      setDisplay(value);
      setPrev(null);
      return;
    }
    setPrev(display);
    setDisplay(value);
    const id = window.setTimeout(() => setPrev(null), 600);
    return () => window.clearTimeout(id);
    // display 只在 value 变化那一刻读旧值，不列入依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reducedMotion]);

  return (
    <div className="flip-digit" aria-hidden="true">
      <div className="flip-half flip-top">
        <span>{display}</span>
      </div>
      <div className="flip-half flip-bottom">
        <span>{display}</span>
      </div>
      {prev !== null && (
        <div className="flip-flap">
          <span>{prev}</span>
        </div>
      )}
    </div>
  );
}

export function FlipClock({ name, h, m, hour12 = false, reducedMotion = false }: FlipClockProps) {
  const hh = hour12 ? ((h + 11) % 12) + 1 : h;
  const digits = `${String(hh).padStart(2, "0")}${String(m).padStart(2, "0")}`.split("");
  const label = `${name} ${String(hh).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return (
    <div className="flip-unit" role="timer" aria-label={label}>
      <div className="flip-digits">
        <FlipDigit value={digits[0]} reducedMotion={reducedMotion} />
        <FlipDigit value={digits[1]} reducedMotion={reducedMotion} />
        <span className="flip-colon" aria-hidden="true">
          :
        </span>
        <FlipDigit value={digits[2]} reducedMotion={reducedMotion} />
        <FlipDigit value={digits[3]} reducedMotion={reducedMotion} />
      </div>
      <div className="flip-name">{name}</div>
    </div>
  );
}

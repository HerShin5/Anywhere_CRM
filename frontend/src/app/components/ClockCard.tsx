/**
 * 时钟卡（2026-12-09）：把 Dashboard 里 case "clock" 的整段渲染抽出来。
 * 卡体内宽用 ResizeObserver 量 .clock-body 的实宽（即容量公式要的
 * innerW），传给 clockCapacity；量不到时（初次渲染前）传 undefined，
 * 容量回落 1920 模型。标题栏齿轮（ClockSettings）+ 编辑模式控件
 * （editControls）由调用方传进来；样式（.clock-body / .clock-content）
 * 由 app.css 写，这里只挂类名。
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Card } from "./ui";
import { WorldClock } from "./WorldClock";
import { ClockSettings } from "./ClockSettings";
import { useModuleConfig } from "../modules/useModuleConfig";
import { clockCapacity, visibleClockZones } from "../modules/clock-capacity";

export interface ClockCardProps {
  /** 卡片网格尺寸（w×h 格）。 */
  rect: { w: number; h: number };
  /** 拖动手柄（编辑模式下 Dashboard 传 gripFor("clock")，平时不传）。 */
  dragHandle?: ReactNode;
  /** 编辑模式标题栏控件（Dashboard 传 editTitleControls("clock")，平时不传）。 */
  editControls?: ReactNode;
}

export function ClockCard({ rect, dragHandle, editControls }: ClockCardProps) {
  const config = useModuleConfig();
  const clock = config.clock;
  const bodyRef = useRef<HTMLDivElement>(null);
  // .clock-body 实宽（px，四舍五入取整）；量不到时 undefined，走 1920 模型。
  const [innerW, setInnerW] = useState<number | undefined>(undefined);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      // 值不变时不 setState，防 ResizeObserver 回调循环。
      setInnerW((prev) => (prev === w ? prev : w));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const effectiveZones = visibleClockZones(clock);
  const visibleCount = clockCapacity(clock.style, rect.w, rect.h, innerW);
  const hiddenCount = Math.max(0, effectiveZones.length - visibleCount);

  return (
    <Card
      title="世界时间"
      className="clock-card"
      dragHandle={dragHandle}
      extra={
        <>
          <ClockSettings rect={rect} innerWidthPx={innerW} />
          {editControls}
        </>
      }
    >
      <div className="clock-body" ref={bodyRef}>
        <div className="clock-content">
          <WorldClock
            dark
            style={clock.style}
            hour12={clock.hour12}
            showSeconds={clock.showSeconds}
            zones={effectiveZones}
            visibleCount={visibleCount}
          />
          {hiddenCount > 0 && <p className="clock-hint">另有 {hiddenCount} 个地区未显示 · 放大卡片查看</p>}
        </div>
      </div>
    </Card>
  );
}

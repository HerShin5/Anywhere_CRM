/**
 * 网页配色轮播（embla-carousel-react 8.6.0 锁版本）：配色卡横向滑动，
 * 上一张/下一张 + 圆点定位，拖动/触摸滑动都行；点卡仍是原来的点选换配色。
 * 只被 ModuleConfig 配色区以 React.lazy 引入，不进主包。
 */
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import useEmblaCarousel from "embla-carousel-react";

export function PaletteCarousel({ children, label, compact, initialIndex }: { children: ReactNode[]; label: string; compact?: boolean; initialIndex?: number }) {
  const [emblaRef, emblaApi] = useEmblaCarousel({ align: "start", containScroll: "trimSnaps", dragFree: false, startIndex: initialIndex ?? 0 });
  const [selected, setSelected] = useState(0);
  const [snaps, setSnaps] = useState<number[]>([]);

  const onSelect = useCallback(() => {
    if (!emblaApi) return;
    setSelected(emblaApi.selectedScrollSnap());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    setSnaps(emblaApi.scrollSnapList());
    onSelect();
    emblaApi.on("select", onSelect).on("reInit", onSelect);
    return () => { emblaApi.off("select", onSelect).off("reInit", onSelect); };
  }, [emblaApi, onSelect]);

  return (
    <div className={`palette-carousel${compact ? " is-compact" : ""}`} role="region" aria-roledescription="轮播" aria-label={label}>
      <div className="palette-carousel-viewport" ref={emblaRef}>
        <div className="palette-carousel-track">
          {children.map((child, i) => (
            <div className="palette-carousel-slide" key={i}>{child}</div>
          ))}
        </div>
      </div>
      <div className="palette-carousel-bar">
        <button type="button" className="btn btn-ghost" onClick={() => emblaApi?.scrollPrev()} disabled={selected <= 0} aria-label="上一组配色">{compact ? "‹" : "‹ 上一组"}</button>
        <span className="palette-carousel-dots">
          {snaps.map((_, i) => (
            <button
              key={i}
              type="button"
              className={`palette-carousel-dot${i === selected ? " on" : ""}`}
              onClick={() => emblaApi?.scrollTo(i)}
              aria-label={`第 ${i + 1} 组配色`}
              aria-current={i === selected || undefined}
            />
          ))}
        </span>
        <button type="button" className="btn btn-ghost" onClick={() => emblaApi?.scrollNext()} disabled={selected >= snaps.length - 1} aria-label="下一组配色">{compact ? "›" : "下一组 ›"}</button>
      </div>
    </div>
  );
}

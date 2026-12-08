/**
 * 表盘组件（时钟样式设计 §2.2 / §2.3 / §2.5）：石英钟、机械表共用一个
 * AnalogDial，区别只在两个设置——
 *   secondHand: "tick"（跳秒，每秒跳 6°，复用 1 秒 tick）
 *             / "sweep"（扫秒，平滑扫过）
 *   face: "simple"（素面）/ "watch"（表圈刻度 + 分钟轨 + 3 点位日历窗）
 * 手写 SVG，零依赖。深色卡（--clock-bg: #262626）上先画一个浅色圆盘，
 * 指针刻度用深色，秒针用品牌琥珀色。
 * 扫秒不用 rAF 全速：100ms 间隔只动秒针 <g> 的 transform: rotate()，
 * 不触发重排；prefers-reduced-motion 时扫秒退化成跳秒。
 */
import { useEffect, useRef } from "react";

export type AnalogSecondHand = "tick" | "sweep";
export type AnalogFace = "simple" | "watch";

export interface AnalogDialProps {
  h: number;
  m: number;
  s: number;
  /** 当日日期数字（watch 面的 3 点位日历窗用）。 */
  day: number;
  secondHand: AnalogSecondHand;
  face: AnalogFace;
  reducedMotion?: boolean;
}

const CX = 50;
const CY = 50;

function polar(angleDeg: number, r: number): [number, number] {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

export function AnalogDial({ h, m, s, day, secondHand, face, reducedMotion = false }: AnalogDialProps) {
  const secondRef = useRef<SVGGElement | null>(null);
  // 减动效时扫秒退化成跳秒（设计文档 §4.3）。
  const sweep = secondHand === "sweep" && !reducedMotion;

  useEffect(() => {
    if (!sweep) return;
    const el = secondRef.current;
    if (!el) return;
    const update = () => {
      const d = new Date();
      el.setAttribute("transform", `rotate(${(d.getSeconds() + d.getMilliseconds() / 1000) * 6} ${CX} ${CY})`);
    };
    update();
    const id = window.setInterval(update, 100);
    return () => window.clearInterval(id);
  }, [sweep]);

  const hourAngle = ((h % 12) + m / 60) * 30;
  const minAngle = (m + s / 60) * 6;
  // sweep 时秒针角度由上面的 interval 直接写 DOM，不经 React（父级每秒
  // 重渲染也不会覆盖它，因为 transform 不是 React 传的属性）；tick 时走 React。
  const secondTransform = sweep ? undefined : `rotate(${s * 6} ${CX} ${CY})`;

  const hourTicks = Array.from({ length: 12 }, (_, i) => i * 30);
  const minuteTicks = Array.from({ length: 60 }, (_, i) => i * 6);

  return (
    <svg
      className="analog-dial"
      viewBox="-1 -1 102 102"
      role="img"
      aria-label={`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`}
    >
      {/* 表盘：浅色圆盘压在深色卡上 */}
      <circle cx={CX} cy={CY} r={47} fill="#f5f5f4" />
      {face === "watch" ? (
        <circle cx={CX} cy={CY} r={48.5} fill="none" stroke="#d6d3d1" strokeWidth={1.5} />
      ) : (
        <circle cx={CX} cy={CY} r={47} fill="none" stroke="#171717" strokeWidth={1} />
      )}
      {/* 表圈（watch 面）：表冠小凸起 */}
      {face === "watch" && <rect x={96} y={47} width={4} height={6} rx={1.5} fill="#a8a29e" stroke="#57534e" strokeWidth={0.5} />}
      {/* 分钟轨（watch 面）：60 格细刻度 */}
      {face === "watch" &&
        minuteTicks.map((a) => {
          const [x1, y1] = polar(a, 42.5);
          const [x2, y2] = polar(a, 44.5);
          return <line key={`min-${a}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#a8a29e" strokeWidth={0.6} />;
        })}
      {/* 时刻度 */}
      {hourTicks.map((a) => {
        const [x1, y1] = polar(a, 40);
        const [x2, y2] = polar(a, 44);
        return <line key={`hour-${a}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#262626" strokeWidth={1.6} strokeLinecap="round" />;
      })}
      {/* 夜光圆点（watch 面）：整点位置的小圆点 */}
      {face === "watch" &&
        hourTicks.map((a) => {
          const [x, y] = polar(a, 35);
          return <circle key={`dot-${a}`} cx={x} cy={y} r={1.6} fill="#57534e" />;
        })}
      {/* 3 点位日历窗（watch 面）：显示当日日期数字 */}
      {face === "watch" && (
        <g>
          <rect x={70} y={45} width={14} height={10} rx={1.5} fill="#ffffff" stroke="#262626" strokeWidth={0.8} />
          <text x={77} y={53} textAnchor="middle" fontSize={8} fontWeight={700} fill="#1c1917">
            {day}
          </text>
        </g>
      )}
      {/* 时针 */}
      <g transform={`rotate(${hourAngle} ${CX} ${CY})`}>
        <line x1={CX} y1={CY + 5} x2={CX} y2={CY - 25} stroke="#1c1917" strokeWidth={3.4} strokeLinecap="round" />
      </g>
      {/* 分针 */}
      <g transform={`rotate(${minAngle} ${CX} ${CY})`}>
        <line x1={CX} y1={CY + 5} x2={CX} y2={CY - 36} stroke="#1c1917" strokeWidth={2.4} strokeLinecap="round" />
      </g>
      {/* 秒针 */}
      <g ref={secondRef} transform={secondTransform} className="analog-second">
        <line
          x1={CX}
          y1={CY + 8}
          x2={CX}
          y2={CY - 40}
          style={{ stroke: "var(--brand, #d97706)" }}
          strokeWidth={1.2}
          strokeLinecap="round"
        />
        <circle cx={CX} cy={CY + 8} r={1.8} style={{ fill: "var(--brand, #d97706)" }} />
      </g>
      {/* 轴心 */}
      <circle cx={CX} cy={CY} r={2.4} fill="#1c1917" />
    </svg>
  );
}

/**
 * TrendChart：独立趋势图组件（B 批）。
 * 不依赖任何页面，只用 app.css 的 --chart-* token，不写死色值，静态渲染无动画。
 * kind="bar" 画柱状（4 种 barStyle），kind="line" 用 SVG 画曲线（4 种 lineStyle）。
 */
import "./TrendChart.css";
import type { BarStyleId, LineStyleId, TrendKind } from "../modules/themes";

export interface TrendPoint {
  label: string;
  value: number;
}

export interface TrendChartProps {
  data: TrendPoint[];
  kind: TrendKind;
  barStyle: BarStyleId;
  lineStyle: LineStyleId;
}

/** 给配置页预览用的固定样例数据：6 个月。 */
export const SAMPLE_TREND: TrendPoint[] = [
  { label: "7月", value: 2 },
  { label: "8月", value: 4 },
  { label: "9月", value: 3 },
  { label: "10月", value: 6 },
  { label: "11月", value: 5 },
  { label: "12月", value: 8 },
];

/* ================= 柱状 ================= */

function BarChart({ data, barStyle }: { data: TrendPoint[]; barStyle: BarStyleId }) {
  const max = Math.max(0, ...data.map((d) => d.value));
  const maxIdx = data.findIndex((d) => d.value === max);

  if (barStyle === "horizontal") {
    return (
      <div className="trend-hbars" role="img" aria-label="横向条形趋势图">
        {data.map((d, i) => (
          <div key={d.label} className="trend-hbar-row">
            <span className="trend-hbar-label">{d.label}</span>
            <div className="trend-hbar-track">
              <div
                className={`trend-hbar-fill${i === maxIdx ? " is-max" : ""}`}
                style={{ width: `${max > 0 ? Math.round((d.value / max) * 100) : 0}%` }}
              />
            </div>
            <span className="trend-hbar-val num">{d.value}</span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="trend-bars" role="img" aria-label="柱状趋势图">
      {data.map((d, i) => (
        <div key={d.label} className="trend-bar-col">
          <span className="trend-bar-val num">{d.value}</span>
          <div
            className={`trend-bar trend-bar--${barStyle}${i === maxIdx ? " is-max" : ""}`}
            style={{ height: `${max > 0 ? Math.round((d.value / max) * 100) : 0}%` }}
          />
          <span className="trend-bar-label">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

/* ================= 曲线（SVG） ================= */

const SVG_W = 560;
const SVG_H = 200;
const PAD_L = 24;
const PAD_R = 24;
const PAD_T = 26;
const PAD_B = 26;

function points(data: TrendPoint[]): { x: number; y: number; value: number; label: string }[] {
  const max = Math.max(0, ...data.map((d) => d.value));
  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;
  const baseY = PAD_T + plotH;
  return data.map((d, i) => {
    const x = data.length > 1 ? PAD_L + (i * plotW) / (data.length - 1) : PAD_L + plotW / 2;
    // 全 0 数据：max 为 0，不除零，所有点贴底成一条平线。
    const y = max > 0 ? baseY - (d.value / max) * plotH : baseY;
    return { x, y, value: d.value, label: d.label };
  });
}

/** Catmull-Rom 转贝塞尔：平滑曲线路径。 */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

function straightPath(pts: { x: number; y: number }[]): string {
  return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

function stepPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` H ${pts[i].x} V ${pts[i].y}`;
  }
  return d;
}

function LineChart({ data, lineStyle }: { data: TrendPoint[]; lineStyle: LineStyleId }) {
  const pts = points(data);
  const baseY = PAD_T + (SVG_H - PAD_T - PAD_B);
  const linePath =
    lineStyle === "smooth-area"
      ? smoothPath(pts)
      : lineStyle === "step"
        ? stepPath(pts)
        : straightPath(pts);
  const areaPath =
    lineStyle === "smooth-area" && pts.length > 0
      ? `${linePath} L ${pts[pts.length - 1].x} ${baseY} L ${pts[0].x} ${baseY} Z`
      : "";
  const showDots = lineStyle !== "thin";
  const strokeWidth = lineStyle === "thin" ? 1.5 : 2;

  return (
    <svg
      className="trend-line-svg"
      viewBox={`0 0 ${SVG_W} ${SVG_H}`}
      role="img"
      aria-label="曲线趋势图"
      preserveAspectRatio="none"
    >
      {areaPath ? <path d={areaPath} className="trend-area" /> : null}
      <line x1={PAD_L} y1={baseY} x2={SVG_W - PAD_R} y2={baseY} className="trend-axis" />
      <path d={linePath} className="trend-line" strokeWidth={strokeWidth} />
      {pts.map((p) => (
        <g key={p.label}>
          <text x={p.x} y={p.y - 9} textAnchor="middle" className="trend-point-val">
            {p.value}
          </text>
          {showDots ? <circle cx={p.x} cy={p.y} r={4} className="trend-dot" /> : null}
          <text x={p.x} y={SVG_H - 6} textAnchor="middle" className="trend-point-label">
            {p.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

/* ================= 入口 ================= */

export function TrendChart({ data, kind, barStyle, lineStyle }: TrendChartProps) {
  if (data.length === 0) return null;
  return (
    <div className="trend-chart">
      {kind === "bar" ? (
        <BarChart data={data} barStyle={barStyle} />
      ) : (
        <LineChart data={data} lineStyle={lineStyle} />
      )}
    </div>
  );
}

/**
 * 仪表盘拖动改大小（D2 批）· 纯逻辑：吸附计算。
 * ---------------------------------------------------------------
 * 不碰 React、不碰 DOM 事件，只做三件事：
 * 1) ratioToFr / ratioLeftFraction：比例 → CSS 宽（.dash-pair 的
 *    grid-template-columns 只从 layout.ratio 来，不再写死 2fr 1fr）；
 * 2) snapEdgeTarget：卡片右边沿拖动时，指针 x 吸附到最近的三个右沿锚点
 *    （右列宽 / 左列宽 / 整行宽），落位后改该模块的 col（三档：占整行 /
 *    放左列 / 放右列，与配置页按钮是同一个改动）；
 * 3) snapRatioFromFraction：两列中间缝拖动时，指针在 pair 里的横向位置
 *    吸附到最近的一档比例（1:1 / 3:2 / 2:1 / 3:1）。
 * 事件接线与拖拽会话在 useDashboardResize.ts；几何量取（锚点 x 坐标、
 * 缝位置）也在那里，量出来传进来算。
 *
 * 边沿吸附的锚点定义（pair 内的 x 坐标，左 → 右）：
 * - right：pair 左沿 + 右列宽（卡片改放右列后右沿落的位置）；
 * - left：左列右沿（卡片改放左列后右沿落的位置）；
 * - full：pair 右沿（卡片占整行后右沿落的位置）。
 * 三个锚点按“离指针最近”取，边界平分（正好在两锚中点时取更宽的那档）。
 * 唯一歧义：右列卡的右沿本来就在整行右沿（full 锚点 = 当前位置），
 * 所以指针锚到 full 时，当前已在右列就留在右列（不动），否则占整行。
 * 1:1 时 right/left 两锚只差一条缝宽（16px），中点落在缝正中：
 * 指针在缝左半 → 放右列，在缝右半 → 放左列，仍可区分。
 */
import { COLUMN_RATIOS } from "./dashboard-layout";
import type { ColumnRatio, DashboardColumn } from "./dashboard-layout";

/** 比例 → grid-template-columns（"2:1" → "2fr 1fr"）。 */
export function ratioToFr(ratio: ColumnRatio): string {
  const [a, b] = ratio.split(":").map(Number);
  return `${a}fr ${b}fr`;
}

/** 比例 → 左列占一对列总宽的理想比例（不含缝宽，供吸附与缝位置用）。 */
export function ratioLeftFraction(ratio: ColumnRatio): number {
  const [a, b] = ratio.split(":").map(Number);
  return a / (a + b);
}

/* ============ 边沿拖动：吸附到三档列归属 ============ */

/** 边沿拖动的吸附锚点：卡片右沿可落的三个 x 位置（同一坐标系，如 clientX）。 */
export interface EdgeAnchors {
  /** pair 左沿 + 右列宽（改放右列后右沿的位置）。 */
  right: number;
  /** 左列右沿（改放左列后右沿的位置）。 */
  left: number;
  /** pair 右沿（占整行后右沿的位置）。 */
  full: number;
}

/**
 * 指针 x 吸附到最近的锚点，解出目标列归属。
 * 边界平分：正好在两锚中点时取更宽的那档（right/left 中点取 left，left/full 中点取 full）。
 */
export function snapEdgeTarget(
  pointerX: number,
  anchors: EdgeAnchors,
  currentCol: DashboardColumn,
): DashboardColumn {
  const dRight = Math.abs(pointerX - anchors.right);
  const dLeft = Math.abs(pointerX - anchors.left);
  const dFull = Math.abs(pointerX - anchors.full);
  if (dFull <= dLeft && dFull <= dRight) return currentCol === "right" ? "right" : "full";
  if (dLeft <= dRight) return "left";
  return "right";
}

/* ============ 中间缝拖动：吸附到四档比例 ============ */

/** 各档比例的左列占比（缝拖动的吸附目标）。 */
const RATIO_FRACTIONS: { ratio: ColumnRatio; fraction: number }[] = COLUMN_RATIOS.map((ratio) => ({
  ratio,
  fraction: ratioLeftFraction(ratio),
}));

/**
 * 缝拖动：按指针在 pair 里的横向位置（0 = pair 左沿，1 = pair 右沿）
 * 吸附到最近的一档比例；严格平局时（浮点下极少正好撞上）取先出现的那档。
 */
export function snapRatioFromFraction(fraction: number): ColumnRatio {
  let best = RATIO_FRACTIONS[0];
  for (const cand of RATIO_FRACTIONS) {
    if (Math.abs(fraction - cand.fraction) < Math.abs(fraction - best.fraction)) best = cand;
  }
  return best.ratio;
}
